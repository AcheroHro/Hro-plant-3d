import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { useMockupStore } from '../../../store/useMockupStore';
import { meshOutline } from '../meshOutline';
import { mockupItems, parseMockup, sidesWithPiping } from '../mockup';
import { clipConvex } from '../orthoSolids';
import { buildOrthoSheets, orthoColumnWidth } from '../orthoSheet';
import type { DimPick } from '../orthoDims';
import { Prim, Sheet } from '../sheet';
import { countOverlaps } from './overlapAudit';

/** Recorte del archivo que baja la maqueta de la obra AES: TK-02, bomba P-1057A, larguero y columnas del skid de soda */
const text = readFixtureText('maqueta/equipos-soda-recorte.json');
type Text = Extract<Prim, { k: 'text' }>;
const texts = (s: Sheet, layer?: string) => s.prims.filter((p): p is Text => p.k === 'text' && (!layer || p.layer === layer)).map((t) => t.s);

/** Un caño que corre junto al skid de soda, o en el origen de un proyecto cualquiera */
async function pipe(at: [number, number, number]) {
  const spec = await loadSpec('AES-CS150-A53');
  const g = new PipingGraph('AES-CS150-A53', 2);
  g.activeLineNumber = 'L-1';
  const [x, y, z] = at;
  g.addPipe(new THREE.Vector3(x, y, z), new THREE.Vector3(x, y - 3000, z), spec.findPipe(2)!);
  return g;
}

describe('Equipos de la maqueta en los planos 2D', () => {
  it('salen a escala, con su nombre, y se acota de centro a centro', async () => {
    const reference = mockupItems(parseMockup(text), []);
    const g = await pipe([5400, -2500, 600]);
    const base = { views: ['PERFIL' as const], paper: 'A2' as const, reference };
    const [empty] = buildOrthoSheets(g, { ...base, dims: [] });
    expect(texts(empty)).toEqual(expect.arrayContaining(['TK-02', 'P-1057A']));
    const den = Number(/1:(\d+)/.exec(texts(empty).find((t) => /^ESC\. 1:/.test(t))!)![1]);
    // El cuerpo del tanque en el papel: Ø1300 × 1700
    const boxes = empty.prims
      .filter((p): p is Extract<Prim, { k: 'poly' }> => p.k === 'poly' && p.layer === 'SUPPORT' && p.closed)
      .map((p) => [Math.max(...p.pts.map((q) => q[0])) - Math.min(...p.pts.map((q) => q[0])), Math.max(...p.pts.map((q) => q[1])) - Math.min(...p.pts.map((q) => q[1]))].map((x) => x * den));
    expect(boxes.some(([w, h]) => Math.abs(w - 1300) < 0.5 && Math.abs(h - 1700) < 0.5)).toBe(true);

    const pick: DimPick = { kind: 'between', view: 'PERFIL', a: 'r:TK-02', b: 'r:P-1057A', axis: 'h' };
    const [s] = buildOrthoSheets(g, { ...base, dims: [pick] });
    // Del centro del tanque (N -850) al centro de la bomba (N -3047,5)
    expect(texts(s, 'DIM')).toEqual(['2198']);
    expect(countOverlaps(s, orthoColumnWidth('A2')).onText).toBe(0);
  });

  it('se apagan por clase y por lado, y la cota elegida avisa que no sale', async () => {
    const m = parseMockup(text);
    expect(mockupItems(m, ['A', 'S']).length).toBe(0);
    expect(mockupItems(m, ['S']).some((x) => x.tag)).toBe(false);
    const noTank = mockupItems(m, ['tanque']);
    expect(noTank.length).toBeGreaterThan(0);
    expect(noTank.some((x) => x.tag === 'TK-02')).toBe(false);
    const g = await pipe([5400, -2500, 600]);
    const [s] = buildOrthoSheets(g, { views: ['PERFIL'], reference: noTank, dims: [{ kind: 'between', view: 'PERFIL', a: 'r:TK-02', b: 'r:P-1057A', axis: 'h' }] });
    expect(texts(s, 'DIM')).toEqual([]);
    expect(texts(s).some((t) => /1 cotas elegidas no salen/.test(t))).toBe(true);
  });

  it('reconoce de qué lado está la cañería, y si no está en coordenadas de planta', async () => {
    const m = parseMockup(text);
    expect(sidesWithPiping(m, await pipe([5400, -2500, 600]))).toEqual(['S']);
    expect(sidesWithPiping(m, await pipe([0, 60000, 0]))).toEqual([]);
  });

  it('un archivo que no es, o dañado, no entra', () => {
    expect(() => parseMockup('{"formato":')).toThrow(/cortado/);
    expect(() => parseMockup('{"a":1}')).toThrow(/no es el de equipos/);
    expect(() => parseMockup(text.replace('"version":1', '"version":2'))).toThrow(/más nueva/);
    const broken = JSON.parse(text);
    broken.piezas[1].s[0][0] = 999999;
    expect(() => parseMockup(JSON.stringify(broken))).toThrow(/dañado/);
  });
});

describe('Bateas de la maqueta', () => {
  /** TK-02 y las dos bateas; el otro recorte es de antes de que la maqueta las bajara */
  const withBateas = readFixtureText('maqueta/bateas-recorte.json');
  const m = parseMockup(withBateas);
  const civil = (s: Sheet) => s.prims.filter((p): p is Extract<Prim, { k: 'poly' }> => p.k === 'poly' && p.layer === 'CIVIL');

  it('se acotan contra el tanque, dan sus niveles reales y quedan detrás de la cañería', async () => {
    const g = await pipe([5400, -2500, 600]);
    const b = (id: string) => `b:S:${id}`;
    const base = { paper: 'A1' as const, reference: mockupItems(m, ['A']) };
    const dims: DimPick[] = [
      { kind: 'between', view: 'PLANTA', a: b('int3'), b: b('int4'), axis: 'h' },
      { kind: 'between', view: 'PLANTA', a: b('int3'), b: 'r:TK-02', axis: 'v' },
      { kind: 'between', view: 'PERFIL', a: b('int1'), b: b('int3'), axis: 'h' }
    ];
    const [s] = buildOrthoSheets(g, { ...base, dims });
    expect(texts(s, 'DIM').sort()).toEqual(['2840', '8050', '850']);
    expect(texts(s)).toContain('BATEA SODA');
    expect(texts(s)).not.toContain('BATEA ÁCIDO');
    const first = (l: string) => s.prims.findIndex((p) => p.layer === l && p.k === 'poly');
    expect(first('CIVIL')).toBeLessThan(first('PIPE'));

    // Corona a +400 en las dos; piso terminado de +400 a +360 en soda y de +120 a +80 en ácido
    const levels = async (side: 'A' | 'S') => {
      const [one] = buildOrthoSheets(g, {
        views: ['ALZADO'],
        reference: mockupItems(m, [side === 'A' ? 'S' : 'A']),
        dims: ['int1', 'piso1', 'piso2'].map((id): DimPick => ({ kind: 'level', view: 'ALZADO', a: `b:${side}:${id}` }))
      });
      return [...new Set(texts(one).filter((t) => /^EL /.test(t)))].sort();
    };
    expect(await levels('S')).toEqual(['EL +360', 'EL +400']);
    expect(await levels('A')).toEqual(['EL +120', 'EL +400', 'EL +80']);
  });

  it('no cambian las cotas totales ni las automáticas, y se apagan', async () => {
    const g = await pipe([5400, -2500, 600]);
    const off = mockupItems(m, ['A', 'batea']);
    expect(off.some((x) => x.kind === 'civil')).toBe(false);
    for (const dims of ['all' as const, [{ kind: 'total' as const, view: 'PERFIL' as const, axis: 'h' as const }]]) {
      const numbers = (reference: typeof off) => texts(buildOrthoSheets(g, { views: ['PERFIL'], reference, dims })[0], 'DIM');
      expect(numbers(mockupItems(m, ['A']))).toEqual(numbers(off));
    }
  });

  it('un detalle las recorta a la ventana en vez de achicarse', async () => {
    const g = await pipe([5400, -2500, 600]);
    const box = { min: [5000, -4500, 0] as [number, number, number], max: [5800, -3500, 900] as [number, number, number] };
    const [s] = buildOrthoSheets(g, { views: ['PLANTA'], box, reference: mockupItems(m, ['A', 'tanque']), dims: [] });
    const den = Number(/1:(\d+)/.exec(texts(s).find((t) => /^ESC\. 1:/.test(t))!)![1]);
    const ys = civil(s).flatMap((p) => p.pts.map((q) => q[1]));
    expect((Math.max(...ys) - Math.min(...ys)) * den).toBeCloseTo(1000, 0);
  });

  it('un archivo de antes abre sin bateas; uno dañado no entra', () => {
    expect(parseMockup(text).bateas).toEqual([]);
    const broken = JSON.parse(withBateas);
    broken.bateas[0].partes.pop();
    expect(() => parseMockup(JSON.stringify(broken))).toThrow(/dañado en las bateas/);
  });

  it('el recorte de un cubo da el cubo recortado', () => {
    const cube = [0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].map((z) => new THREE.Vector3(x, y, z))));
    const inf = Infinity;
    const cut = clipConvex(cube, { min: [0.25, -inf, -inf], max: [inf, 0.5, inf] })!;
    const bb = new THREE.Box3().setFromPoints(cut);
    expect([bb.min.toArray(), bb.max.toArray()]).toEqual([[0.25, 0, 0], [1, 0.5, 1]]);
    expect(clipConvex(cube, { min: [2, -inf, -inf], max: [inf, inf, inf] })).toBeNull();
  });
});

describe('Archivo de equipos en el proyecto', () => {
  beforeEach(() => useMockupStore.getState().remove());

  it('guarda qué está apagado; un archivo malo no pisa el que había', () => {
    const s = () => useMockupStore.getState();
    s().setFile('equipos.json', text, () => ['A']);
    s().toggle('bomba');
    expect(s().record?.off).toEqual(['A', 'bomba']);
    expect(() => s().setFile('otro.json', 'nada', () => [])).toThrow();
    expect(s().record?.name).toBe('equipos.json');
    s().toggle('bomba');
    expect(s().record?.off).toEqual(['A']);
    s().remove();
    expect(s().mockup).toBeNull();
  });
});

describe('Contorno de una malla', () => {
  const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z);
  const P = (p: THREE.Vector3): [number, number] => [p.x, p.y];
  const area = (l: [number, number][]) => Math.abs(l.reduce((s, a, i) => s + a[0] * l[(i + 1) % l.length][1] - l[(i + 1) % l.length][0] * a[1], 0)) / 2;

  it('una L cerrada sale como un solo contorno, sin rellenar el hueco', () => {
    const base = [V(0, 0), V(4, 0), V(4, 1), V(1, 1), V(1, 4), V(0, 4)];
    const top = base.map((p) => V(p.x, p.y, 2));
    const flat = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]];
    const tris = [
      ...flat.map(([a, b, c]) => [base[a], base[c], base[b]]),
      ...flat.map(([a, b, c]) => [top[a], top[b], top[c]]),
      ...base.flatMap((p, i) => {
        const j = (i + 1) % base.length;
        return [
          [p, base[j], top[j]],
          [p, top[j], top[i]]
        ];
      })
    ];
    const out = meshOutline(tris, P);
    expect(out).toHaveLength(1);
    expect(area(out[0])).toBeCloseTo(7);
  });

  it('un marco con agujero no lo tapa: sale por triángulos', () => {
    const o = [V(0, 0), V(4, 0), V(4, 4), V(0, 4)];
    const i = [V(1, 1), V(3, 1), V(3, 3), V(1, 3)];
    const tris = o.flatMap((p, k) => {
      const n = (k + 1) % 4;
      return [
        [p, o[n], i[n]],
        [p, i[n], i[k]]
      ];
    });
    const out = meshOutline(tris, P);
    expect(out.reduce((s, l) => s + area(l), 0)).toBeCloseTo(12);
  });

  it('una chapa vista de canto se dibuja como línea', () => {
    expect(meshOutline([[V(0, 0, 0), V(5, 0, 0), V(5, 0, 3)]], P)).toHaveLength(1);
  });
});
