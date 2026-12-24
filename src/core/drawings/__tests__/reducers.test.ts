import fs from 'fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildIsoSheets } from '../isoSheet';
import { buildLayout } from '../isoLayout';
import { buildOrthoSheets } from '../orthoSheet';
import { pipingBodies } from '../orthoSolids';
import { reducerShape } from '../reducerShape';
import { sheetToSvg } from '../svgWriter';
import { countOverlaps } from './overlapAudit';
import type { Sheet } from '../sheet';

const texts = (s: Sheet) => s.prims.flatMap((p) => (p.k === 'text' ? [p.s] : []));

/** 3" → 2" → 3" → 2" con excéntricas y caños entre medio, como lo arma la app */
async function line(dir: THREE.Vector3, flatUp: boolean) {
  const spec = await loadSpec('RCI1');
  const ecc = spec.findReducer(3, 2, undefined, { eccentric: true })!;
  expect(ecc.lateralOffset).toBeGreaterThan(5);
  const g = new PipingGraph('RCI1', 3);
  const end = dir.clone().multiplyScalar(1000);
  const pipe = g.addPipe(new THREE.Vector3(), end, spec.findPipe(3)!);
  let open = pipe.ports[1];
  const reds = [false, true, false].map((reversed) => {
    const r = g.addReducer(open, ecc, reversed, flatUp);
    open = r.ports[1];
    return r;
  });
  const last = g.addPipe(open.position.clone(), open.position.clone().addScaledVector(dir, 800), spec.findPipe(ecc.reducedNominalDiameter!)!);
  g.connectPorts(open.id, last.ports[0].id);
  return { g, reds, L: ecc.faceToFace! };
}

describe('Reducciones excéntricas en el isométrico', () => {
  it.each([
    ['X', new THREE.Vector3(1, 0, 0), false, 'PLANO ABAJO'],
    ['X', new THREE.Vector3(1, 0, 0), true, 'PLANO ARRIBA'],
    ['Y', new THREE.Vector3(0, 1, 0), false, 'PLANO ABAJO'],
    ['Z', new THREE.Vector3(0, 0, 1), false, 'PLANO AL OESTE']
  ] as const)('en %s la línea queda recta, se acota de corrido y dice bien el lado plano', async (axis, dir, flatUp, label) => {
    const { g, reds, L } = await line(dir, flatUp);
    const comps = [...g.components.values()];
    const { map } = buildLayout(g, comps);
    const o = map(comps[0].ports[0].position);
    for (const p of comps.flatMap((c) => c.ports)) {
      const v = map(p.position).clone().sub(o);
      expect(v.addScaledVector(dir, -v.dot(dir)).length()).toBeLessThan(1e-6);
    }
    const [sheet] = buildIsoSheets(g, { spoolIds: [] });
    const t = texts(sheet);
    expect(t.filter((x) => x === label)).toHaveLength(3);
    // Se acota al final de cada pieza (la primera entra en la medida del caño), sobre el eje y no en
    // diagonal entre bocas, y con una sola cota total
    expect(t.filter((x) => x === String(Math.round(L)))).toHaveLength(2);
    expect(t).toContain(String(Math.round(1000 + L)));
    expect(t).toContain(String(Math.round(1800 + 3 * L)));
    const n = countOverlaps(sheet, 148);
    expect([n.onText, n.onPipe, n.onDim]).toEqual([0, 0, 0]);
    // El lado recto es el mismo en las tres, también en la que se recorre al revés
    const flats = reds.map((r) => reducerShape(g, r)!.flat!);
    flats.forEach((f) => expect(f.dot(flats[0])).toBeCloseTo(1, 6));
    expect(reds.map((r) => reducerShape(g, r)!.smallLast)).toEqual([true, false, true]);
    if (process.env.OUT) fs.writeFileSync(`${process.env.OUT}/RED-${axis}-${flatUp}.svg`, sheetToSvg(sheet));
  });

  it('en la vista a escala las caras van a escuadra y los niveles cercanos no se enciman', async () => {
    const { g, reds } = await line(new THREE.Vector3(1, 0, 0), false);
    for (const body of pipingBodies(g, new Set(reds.map((r) => r.id)), null)) {
      const xs = new Set(body.solids[0].map((p) => Math.round(p.x * 100)));
      expect(xs.size).toBe(2);
      // Fondo recto: las dos caras apoyan en el mismo nivel
      const [x0, x1] = [...xs];
      const bottom = (x: number) => Math.min(...body.solids[0].filter((p) => Math.round(p.x * 100) === x).map((p) => p.z));
      expect(Math.abs(bottom(x0) - bottom(x1))).toBeLessThan(0.5);
    }
    const [sheet] = buildOrthoSheets(g, {});
    expect(texts(sheet)).toEqual(expect.arrayContaining(['EL +0', 'EL -14']));
    expect(countOverlaps(sheet, 148).onText).toBe(0);
  });

  it('las de los PCF reales también se reconocen', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = PcfImporter.importFromPcf(readFixtureText('pcf/acido', 'L02.pcf'), spec).graph;
    const reds = [...g.components.values()].filter((c) => c.type === 'REDUCER');
    const ecc = reds.filter((c) => reducerShape(g, c)?.flat);
    expect(ecc.length).toBeGreaterThan(0);
  });
});
