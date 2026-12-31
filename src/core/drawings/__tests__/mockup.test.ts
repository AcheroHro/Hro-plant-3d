import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { useMockupStore } from '../../../store/useMockupStore';
import { meshOutline } from '../meshOutline';
import { mockupItems, parseMockup, sidesWithPiping } from '../mockup';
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
