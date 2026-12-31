import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildOrthoSheets } from '../orthoSheet';
import { sheetsToDxf, sheetsToDxfBytes } from '../dxfWriter';
import { sheetsToPdf } from '../pdfWriter';
import { Prim, Sheet, textWidth } from '../sheet';

/** Errores que aparecieron al sacar los planos del skid de soda de la obra AES (31/12/2026) */

type Line = Extract<Prim, { k: 'line' }>;
type Text = Extract<Prim, { k: 'text' }>;
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const texts = (s: Sheet, layer?: string) => s.prims.filter((p): p is Text => p.k === 'text' && (!layer || p.layer === layer));

async function straight(points: number[]) {
  const spec = await loadSpec('AES-CS150-A53');
  const g = new PipingGraph('AES-CS150-A53', 2);
  g.activeLineNumber = 'L-1';
  const pipe = g.addPipe(v(0, 0, 0), v(3000, 0, 0), spec.findPipe(2)!);
  for (const p of points) g.addSupport(pipe.id, p, 'APOYO');
  return g;
}

/** Rótulos de línea de una hoja y si llevan guía hasta su caño */
function labels(s: Sheet) {
  const guides = s.prims.filter((p): p is Line => p.k === 'line' && p.layer === 'TEXT');
  return texts(s, 'TEXT')
    .filter((t) => t.bold && / · \d/.test(t.s))
    .map((t) => {
      const w = textWidth(t.s, t.size, true) / 2 + 0.7;
      const guide = guides.find((l) => Math.abs(l.a[0] - t.p[0]) <= w && l.a[1] >= t.p[1] - 1 && l.a[1] <= t.p[1] + t.size + 1 && l.w === 0.14);
      return { text: t.s, guide };
    });
}

describe('Cotas de las vistas 2D', () => {
  it('acota dos centros que quedan a 7 mm en el papel', async () => {
    const [s] = buildOrthoSheets(await straight([1500, 1640]), { views: ['PLANTA'], paper: 'A3', fixedScale: 20 });
    const dims = texts(s, 'DIM').map((t) => t.s);
    expect(dims).toEqual(expect.arrayContaining(['1500', '140', '1360', '3000']));
    expect(texts(s).some((t) => /sin cota/.test(t.s))).toBe(false);
  });

  it('lo que no entra en la primera cadena va en una segunda', async () => {
    const [s] = buildOrthoSheets(await straight([1500, 1560]), { views: ['PLANTA'], paper: 'A3', fixedScale: 20 });
    expect(texts(s, 'DIM').map((t) => t.s).sort()).toEqual(['1440', '1500', '1500', '1560', '3000']);
    expect(texts(s).some((t) => /sin cota/.test(t.s))).toBe(false);
  });

  it('si tampoco entra en la segunda, la hoja lo avisa', async () => {
    const [s] = buildOrthoSheets(await straight([1500, 1530, 1560]), { views: ['PLANTA'], paper: 'A3', fixedScale: 20 });
    expect(texts(s).some((t) => /sin cota por falta de lugar: vista 3 \(1\)/.test(t.s))).toBe(true);
  });
});

describe('Rótulos de línea', () => {
  it('una línea tapada se rotula donde se ve; si no se ve en ningún lado, la hoja lo dice en sus notas', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const p = spec.findPipe(1.5)!;
    const build = (backLength: number) => {
      const g = new PipingGraph('AES-CS150-A53', 1.5);
      g.addPipe(v(0, 0, 0), v(1500, 0, 0), p).parameters.lineNumber = 'L-1';
      g.addPipe(v(0, 400, 0), v(backLength, 400, 0), p).parameters.lineNumber = 'L-2';
      return buildOrthoSheets(g, { views: ['ALZADO'], paper: 'A3', fixedScale: 20 })[0];
    };
    const names = (s: Sheet) => labels(s).map((l) => l.text).sort();
    expect(names(build(2600))).toEqual(['L-1 · 1-1/2"', 'L-2 · 1-1/2"']);
    expect(names(build(1500))).toEqual(['L-1 · 1-1/2"']);
    expect(texts(build(1500)).some((t) => /Detrás de otras piezas, sin nombre en este plano: L-2\./.test(t.s))).toBe(true);
    expect(texts(build(2600)).some((t) => /Detrás de otras/.test(t.s))).toBe(false);
    // El nombre (o su guía) cae pasando el final de la línea de adelante, a los 1500 mm: 75 mm de papel
    const s = build(2600);
    const x = (line: string) => {
      const l = labels(s).find((q) => q.text.startsWith(line))!;
      return l.guide ? l.guide.b[0] : texts(s, 'TEXT').find((t) => t.s === l.text)!.p[0];
    };
    expect(x('L-2') - x('L-1')).toBeGreaterThan(37.5);
  });

  it('skid real: en el corte de la fila de atrás, cada rótulo junto a otro caño lleva guía', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const files = listFixtures('pcf/acido', '.pcf').map((name) => ({ name, content: readFixtureText('pcf/acido', name) }));
    const g = PcfImporter.importBatch(files, { specReader: spec, activeSpec: 'AES-CS150-A53' }).graph;
    const [s] = buildOrthoSheets(g, { views: ['ALZADO'], docKind: 'section', paper: 'A3', cuts: { ALZADO: 0 }, showBop: true });
    // L09 y L13 quedaban sin guía al lado de la bajada de otra línea
    const found = labels(s).filter((l) => /L09|L13/.test(l.text));
    expect(found).toHaveLength(2);
    for (const l of found) expect(l.guide, l.text).toBeDefined();
  });
});

describe('Nombres del skid real, una hoja por vista', () => {
  const skid = async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const files = listFixtures('pcf/acido', '.pcf').map((name) => ({ name, content: readFixtureText('pcf/acido', name) }));
    return PcfImporter.importBatch(files, { specReader: spec, activeSpec: 'AES-CS150-A53' }).graph;
  };
  const named = (s: Sheet) => labels(s).map((l) => l.text.split(' · ')[0]);

  it('cada línea sale una sola vez por vista, o la hoja dice que está tapada y en cuál verla', async () => {
    const g = await skid();
    const lines = new Set([...g.components.values()].map((c) => c.parameters.lineNumber!));
    const sheets = buildOrthoSheets(g, { views: ['ALZADO', 'PERFIL', 'PLANTA'], separate: true, dims: [] }).filter((s) => !/ [B-Z]$/.test(s.name));
    const find = (view: string) => sheets.find((s) => s.name.toLowerCase().startsWith(view))!;
    let behind = 0;
    for (const s of sheets) {
      expect(new Set(named(s)).size, s.name).toBe(named(s).length);
      const notes = texts(s, 'TEXT').filter((t) => !t.bold).sort((p, q) => q.p[1] - p.p[1]).map((t) => t.s.trim()).join(' ');
      for (const line of lines) {
        if (named(s).includes(line)) continue;
        behind++;
        const note = [...notes.matchAll(/Detrás de otras piezas, sin nombre \(ver (\w+)\): ([^.]+)\./g)].find((m) => m[2].split(', ').includes(line));
        expect(note, `${line} en ${s.name}`).toBeTruthy();
        expect(named(find(note![1])), `${line} en ${note![1]}`).toContain(line);
      }
    }
    expect(behind).toBeGreaterThan(3);
  });

  it('un trazado simulado sale de trazos en su capa, con su nombre, su nota y sus materiales aparte', async () => {
    const g = await skid();
    const line = 'SKA-L03';
    const trial = new Set([...g.components.values()].filter((c) => c.parameters.lineNumber === line).map((c) => c.id));
    expect(trial.size).toBeGreaterThan(0);
    const cells = (sheets: Sheet[], layer?: string) => sheets.flatMap((s) => texts(s, layer).map((t) => t.s));
    const o = { views: ['PERFIL' as const], dims: [], showBom: true };
    const [normal, mixed] = [buildOrthoSheets(g, o), buildOrthoSheets(g, { ...o, trial })];
    expect(normal.some((s) => s.prims.some((p) => p.layer === 'SIMULADO'))).toBe(false);
    const drawn = mixed[0].prims.filter((p) => p.layer === 'SIMULADO');
    expect(drawn.some((p) => p.k === 'poly' && p.dash)).toBe(true);
    expect(cells(mixed).some((t) => t.startsWith(`${line} · `) && t.endsWith('(simulado)'))).toBe(true);
    expect(cells(mixed).some((t) => /trazado simulado, no está en la obra: SKA-L03/.test(t))).toBe(true);
    expect(cells(mixed)).toContain('MATERIALES DEL TRAZADO SIMULADO');
    const dxf = sheetsToDxf(mixed);
    expect(dxf).toMatch(/\n8\nSIMULADO\n6\nDASHED\n/);
  });
});

describe('Máscaras en el PDF', () => {
  it('se rellenan sin borde: con la hoja chica en el teléfono, un borde de ancho 0 borra el contorno de la pieza', () => {
    const pts: [number, number][] = [[10, 10], [40, 10], [40, 20], [10, 20]];
    const sheet: Sheet = { name: 'x', width: 100, height: 50, prims: [{ k: 'poly', pts, closed: true, w: 0, layer: 'MASK', fill: true }, { k: 'poly', pts, closed: true, w: 0.3, layer: 'PIPE', fill: true }] };
    const pdf = new TextDecoder('latin1').decode(sheetsToPdf([sheet]));
    const ops = [...pdf.matchAll(/ 0 d .*? l (\w)\n/g)].map((m) => m[1]);
    expect(ops).toEqual(['f', 'b']);
  });
});

describe('Letras del DXF', () => {
  it('el archivo sale en la página de códigos que declara, sin bytes UTF-8', () => {
    const sheet: Sheet = { name: 'x', width: 100, height: 50, prims: [{ k: 'text', p: [1, 1], s: 'L-2 · 2" CAÑERÍA → Nº 3', size: 2, layer: 'TEXT' }] };
    const bytes = sheetsToDxfBytes([sheet]);
    expect(sheetsToDxf([sheet])).toContain('$DWGCODEPAGE\n3\nANSI_1252\n');
    expect(bytes.includes(0xc2)).toBe(false);
    expect(new TextDecoder('windows-1252').decode(bytes)).toContain('L-2 · 2" CAÑERÍA -> Nº 3');
  });
});
