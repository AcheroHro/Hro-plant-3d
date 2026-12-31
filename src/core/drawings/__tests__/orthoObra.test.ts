import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildOrthoSheets } from '../orthoSheet';
import { sheetsToDxf, sheetsToDxfBytes } from '../dxfWriter';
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
  it('una línea tapada se rotula donde se ve; si no se ve en ningún lado, dice que está detrás', async () => {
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
    expect(names(build(1500))).toEqual(['L-1 · 1-1/2"', 'L-2 · 1-1/2" (detrás)']);
    // La guía cae pasando el final de la línea de adelante
    const s = build(2600);
    const guide = labels(s).find((l) => l.text.startsWith('L-2'))!.guide!;
    const front = labels(s).find((l) => l.text.startsWith('L-1'))!.guide;
    if (front) expect(guide.b[0]).toBeGreaterThan(front.b[0]);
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

describe('Letras del DXF', () => {
  it('el archivo sale en la página de códigos que declara, sin bytes UTF-8', () => {
    const sheet: Sheet = { name: 'x', width: 100, height: 50, prims: [{ k: 'text', p: [1, 1], s: 'L-2 · 2" CAÑERÍA → Nº 3', size: 2, layer: 'TEXT' }] };
    const bytes = sheetsToDxfBytes([sheet]);
    expect(sheetsToDxf([sheet])).toContain('$DWGCODEPAGE\n3\nANSI_1252\n');
    expect(bytes.includes(0xc2)).toBe(false);
    expect(new TextDecoder('windows-1252').decode(bytes)).toContain('L-2 · 2" CAÑERÍA -> Nº 3');
  });
});
