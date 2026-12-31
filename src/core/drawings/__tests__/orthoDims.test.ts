import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { useOrthoViewsStore } from '../../../store/useOrthoViewsStore';
import { buildOrthoSheets, orthoColumnWidth, type OrthoOptions } from '../orthoSheet';
import { addDims, axisBetween, dimId, DimPick, DimTargets, hitDim, lineDims, packDims, toggleDim } from '../orthoDims';
import { sheetsToDxf } from '../dxfWriter';
import { sheetsToPdf } from '../pdfWriter';
import { Prim, Sheet } from '../sheet';
import { countOverlaps } from './overlapAudit';

type Text = Extract<Prim, { k: 'text' }>;
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const texts = (s: Sheet) => s.prims.filter((p): p is Text => p.k === 'text').map((t) => t.s);
const numbers = (s: Sheet) => s.prims.filter((p): p is Text => p.k === 'text' && p.layer === 'DIM').map((t) => t.s);
const targets = (s: Sheet, view: string): DimTargets => s.dimTargets!.find((t) => t.view === view)!;

async function straight(points: number[]) {
  const spec = await loadSpec('AES-CS150-A53');
  const g = new PipingGraph('AES-CS150-A53', 2);
  g.activeLineNumber = 'L-1';
  const pipe = g.addPipe(v(0, 0, 500), v(3000, 0, 500), spec.findPipe(2)!);
  for (const p of points) g.addSupport(pipe.id, p, 'APOYO');
  return { g, pipe };
}

async function skid() {
  const spec = await loadSpec('AES-CS150-A53');
  const files = listFixtures('pcf/acido', '.pcf').slice(0, 5);
  expect(files.length).toBeGreaterThan(1);
  return PcfImporter.importBatch(files.map((name) => ({ name, content: readFixtureText(`pcf/acido/${name}`) })), { specReader: spec, activeSpec: 'AES-CS150-A53' }).graph;
}

const opts: OrthoOptions = { views: ['PLANTA'], paper: 'A3', fixedScale: 20 };

describe('Cotas elegidas en los planos 2D', () => {
  it('sin elegir ninguna no sale ni una cota ni un nivel, y la hoja lo dice', async () => {
    const { g } = await straight([1500]);
    const sheets = buildOrthoSheets(g, { paper: 'A3', dims: [] });
    for (const s of sheets) {
      expect(numbers(s)).toEqual([]);
      expect(texts(s).filter((t) => /^(BOP )?EL\.? [+-]?\d/.test(t))).toEqual([]);
      expect(s.prims.some((p) => p.layer === 'DIM')).toBe(false);
    }
    expect(texts(sheets[0]).some((t) => /Plano sin cotas/.test(t))).toBe(true);
    // Los rótulos quedan, y se pueden apagar
    expect(texts(sheets[0]).some((t) => /^L-1 · 2"/.test(t))).toBe(true);
    expect(texts(buildOrthoSheets(g, { paper: 'A3', dims: [], showLineLabels: false })[0]).some((t) => /^L-1 · 2"/.test(t))).toBe(false);
  });

  it('sale solo la elegida, mide de centro a centro y es la misma en PDF y DXF', async () => {
    const { g } = await straight([700, 1500]);
    const [empty] = buildOrthoSheets(g, { ...opts, dims: [] });
    const [a, b] = targets(empty, 'PLANTA').points.filter((p) => p.key.startsWith('s:')).sort((p, q) => p.u - q.u);
    const pick: DimPick = { kind: 'between', view: 'PLANTA', a: a.key, b: b.key, axis: 'h' };
    const sheets = buildOrthoSheets(g, { ...opts, dims: [pick] });
    expect(numbers(sheets[0])).toEqual(['800']);
    expect(sheetsToDxf(sheets)).toMatch(/\n1\r?\n800\r?\n/);
    expect(sheetsToPdf(sheets, { title: 'x' } as never).length).toBeGreaterThan(1000);
    const [drawn] = targets(sheets[0], 'PLANTA').drawn;
    expect((drawn.b[0] - drawn.a[0]) * 20).toBeCloseTo(800, 3);
    // Tocar la línea de cota la encuentra, y volver a tocarla la saca
    expect(hitDim(sheets[0].dimTargets!, [(drawn.a[0] + drawn.b[0]) / 2, drawn.a[1]], 2)).toEqual({ kind: 'dim', id: dimId(pick) });
    expect(toggleDim([pick], { ...pick, a: pick.b, b: pick.a })).toEqual([]);
  });

  it('si la pieza se mueve la cota mide lo nuevo; si se borra, la hoja avisa', async () => {
    const { g, pipe } = await straight([700, 1500]);
    const [s1, s2] = g.liveSupports();
    const dims: DimPick[] = [{ kind: 'between', view: 'PLANTA', a: `s:${s1.id}`, b: `s:${s2.id}`, axis: 'h' }];
    s2.position.x += 100;
    const moved = Number(numbers(buildOrthoSheets(g, { ...opts, dims })[0])[0]);
    expect(moved).toBe(Math.round(Math.abs(s2.position.x - s1.position.x)));
    expect(pipe.ports).toHaveLength(2);
    const [gone] = buildOrthoSheets(g, { ...opts, dims: [{ kind: 'between', view: 'PLANTA', a: 's:borrado', b: `s:${s1.id}`, axis: 'h' }] });
    expect(numbers(gone)).toEqual([]);
    expect(targets(gone, 'PLANTA').lost).toHaveLength(1);
    expect(texts(gone).some((t) => /1 cotas elegidas no salen/.test(t))).toBe(true);
  });

  it('niveles: solo el elegido, y nunca en la planta', async () => {
    const { g } = await straight([]);
    const [s] = buildOrthoSheets(g, { paper: 'A3', views: ['ALZADO', 'PLANTA'], dims: [] });
    const key = targets(s, 'ALZADO').points[0].key;
    const [one] = buildOrthoSheets(g, { paper: 'A3', views: ['ALZADO', 'PLANTA'], dims: [{ kind: 'level', view: 'ALZADO', a: key }] });
    expect(texts(one).filter((t) => /^EL [+-]/.test(t))).toEqual(['EL +500']);
    expect(numbers(one)).toEqual([]);
  });

  it('lo que no entra al costado se avisa en la hoja', async () => {
    const many = Array.from({ length: 9 }, (_, i) => 1500 + i * 12);
    const { g } = await straight(many);
    const list = g.liveSupports().sort((a, b) => a.position.x - b.position.x);
    const dims: DimPick[] = list.slice(1).map((m, i) => ({ kind: 'between', view: 'PLANTA', a: `s:${list[i].id}`, b: `s:${m.id}`, axis: 'h' }));
    const [s] = buildOrthoSheets(g, { ...opts, dims });
    const t = targets(s, 'PLANTA');
    expect(t.crowded.length).toBeGreaterThan(0);
    expect(t.crowded.length + t.drawn.length).toBe(dims.length);
    expect(texts(s).some((x) => x.includes(`${t.crowded.length} cotas elegidas no salen por falta de lugar`))).toBe(true);
  });

  it('con piezas reales: línea entera y totales, sin textos encimados y con las medidas del modelo', async () => {
    const g = await skid();
    for (const paper of ['A3', 'A1'] as const) {
      for (const docKind of ['ga', 'section', 'detail'] as const) {
        const [empty] = buildOrthoSheets(g, { paper, docKind, dims: [] });
        const line = empty.dimTargets![0].points.find((p) => p.line)!.line!;
        const totals = empty.dimTargets!.flatMap((t) => (['h', 'v'] as const).map((axis): DimPick => ({ kind: 'total', view: t.view, axis })));
        const dims = addDims(lineDims(empty.dimTargets!, line), totals);
        const [s] = buildOrthoSheets(g, { paper, docKind, dims });
        expect(countOverlaps(s, orthoColumnWidth(paper)).onText, `${paper} ${docKind}`).toBe(0);
        const all = s.dimTargets!.flatMap((t) => [...t.drawn.map((d) => d.id), ...t.lost, ...t.crowded]);
        expect(all.sort()).toEqual(dims.map(dimId).sort());
        const at = new Map(s.dimTargets!.flatMap((t) => t.points.map((p) => [`${t.view}|${p.key}`, p] as const)));
        const shown = new Set(numbers(s));
        const drawn = new Set(s.dimTargets!.flatMap((t) => t.drawn.map((d) => d.id)));
        for (const d of dims) {
          if (d.kind !== 'between' || !drawn.has(dimId(d))) continue;
          const [a, b] = [at.get(`${d.view}|${d.a}`)!, at.get(`${d.view}|${d.b}`)!];
          expect(shown.has(String(Math.round(Math.abs(d.axis === 'h' ? a.u - b.u : a.v - b.v))))).toBe(true);
        }
      }
    }
  });

  it('elige hacia dónde acotar', () => {
    const p = (u: number, w: number) => ({ key: 'x', at: [0, 0] as [number, number], u, v: w });
    expect(axisBetween(p(0, 0), p(500, 0))).toEqual({ axis: 'h', other: false });
    expect(axisBetween(p(0, 0), p(200, 900))).toEqual({ axis: 'v', other: true });
    expect(axisBetween(p(0, 0), p(1, 1))).toBeNull();
  });

  it('las filas no se pisan y la larga va por afuera', () => {
    const rows = packDims(
      [
        { id: 'total', from: 0, to: 100, half: 3 },
        { id: 'a', from: 0, to: 40, half: 3 },
        { id: 'b', from: 40, to: 100, half: 3 },
        { id: 'cruza', from: 20, to: 60, half: 3 }
      ],
      4
    );
    expect(new Set([rows.get('a'), rows.get('b'), rows.get('cruza')]).size).toBe(2);
    expect(rows.get('cruza')).not.toBe(rows.get('b'));
    expect(rows.get('total')!).toBeGreaterThan(Math.max(rows.get('a')!, rows.get('b')!));
  });
});

describe('Cotas en las vistas guardadas', () => {
  beforeEach(() => useOrthoViewsStore.getState().clearAll());
  const base = { views: ['PLANTA' as const], separate: false, box: null, cuts: {}, pipeStyle: 'double' as const, showBop: false, fixedScale: null };
  const total: DimPick = { kind: 'total', view: 'PLANTA', axis: 'h' };

  it('se guardan con la vista y vuelven al abrirla; cambiarlas con la vista abierta la actualiza', () => {
    const s = () => useOrthoViewsStore.getState();
    expect(s().dims).toEqual([]);
    s().setDims([total]);
    const one = s().saveOrthoView({ ...base, name: 'Bombas', dims: s().dims });
    s().setActivePresetId(null);
    s().setDims([]);
    expect(s().items[0].dims).toEqual([total]);
    s().setActivePresetId(one.id);
    expect(s().dims).toEqual([total]);
    s().setDims([]);
    expect(s().items[0].dims).toEqual([]);
  });

  it('una vista de antes, sin ese dato, abre con todas las cotas como estaba', () => {
    const old = useOrthoViewsStore.getState().saveOrthoView({ ...base, name: 'Vieja' });
    expect('dims' in old).toBe(false);
    useOrthoViewsStore.getState().setActivePresetId(null);
    useOrthoViewsStore.getState().setActivePresetId(old.id);
    expect(useOrthoViewsStore.getState().dims).toBe('all');
    expect('dims' in useOrthoViewsStore.getState().items[0]).toBe(false);
  });
});
