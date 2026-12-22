import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { Component, ComponentType, Port } from '../../../types/piping';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { centerDistances, computeWeights, densityOf, pieceWeight, weightGroups, weightLabel } from '../weights';

const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z);

function piece(type: ComponentType, ends: [THREE.Vector3, THREE.Vector3][], params: Partial<Component['parameters']>, endType: Port['endType'] = 'BW'): Component {
  const id = `${type}-${Math.random()}`;
  const parameters = { nominalDiameter: 6, outerDiameter: 168.3, wallThickness: 7.11, schedule: 'SCH 40', ...params } as Component['parameters'];
  return {
    id,
    type,
    specCode: 'CS150',
    catalogId: 'x',
    parameters,
    centerline: ends.map((e) => e[0]),
    ports: ends.map(([position, direction], index) => ({
      id: `${id}_p${index}`, componentId: id, index, position, direction, nominalDiameter: parameters.nominalDiameter, outerDiameter: parameters.outerDiameter, wallThickness: parameters.wallThickness, schedule: 'SCH 40', endType
    }))
  } as Component;
}

describe('Pesos', () => {
  const g = new PipingGraph('CS150', 6);

  it('caño: 6" SCH 40 pesa 28,26 kg/m y lleva 18,6 l/m de agua', () => {
    const w = pieceWeight(g, piece('PIPE', [[V(0, 0), V(-1, 0)], [V(1000, 0), V(1, 0)]], { cutLength: 1000 }));
    expect(w.kg).toBeCloseTo(28.26, 1);
    expect(w.waterKg).toBeCloseTo(18.64, 1);
    expect(w.source).toBe('calculado');
    expect(w.center.x).toBeCloseTo(500);
  });

  it('codo a tope: coincide con el catálogo y su centro cae sobre el arco', () => {
    const r = 228.6;
    const elbow = piece('ELBOW', [[V(0, 0), V(-1, 0)], [V(r, r), V(0, 1)]], { angle: 90 });
    const w = pieceWeight(g, elbow);
    expect(Math.abs(w.kg! - 22.48 * 0.4536) / 10.2).toBeLessThan(0.03);
    // Centro de curvatura (0, r); el centro de masa del arco está a 2·√2·r/π, a 45°
    const d = (2 * r) / Math.PI;
    expect(w.center.x).toBeCloseTo(d, 3);
    expect(w.center.y).toBeCloseTo(r - d, 3);
  });

  it('reconoce el material y no confunde una válvula de acero en línea plástica', () => {
    const at = (type: ComponentType, description: string, specCode: string) => ({ ...piece(type, [[V(0, 0), V(1, 0)]], { description }), specCode });
    expect(densityOf(at('PIPE', 'CAÑO A53 GR.B', 'CS150')).density).toBe(7.85);
    expect(densityOf(at('PIPE', 'CAÑO 1-1/2" CPVC SCH80', '')).density).toBe(1.55);
    expect(densityOf(at('PIPE', 'PIPE ASTM A312 TP316L', '')).density).toBe(8);
    expect(densityOf(at('PIPE', '', 'AES-CPVC80')).plastic).toBe(true);
    expect(densityOf(at('VALVE', 'VALV. DIAFRAGMA CL150', 'AES-CPVC80')).density).toBe(7.85);
  });

  it('manda el peso cargado a mano, después el del PCF y después el de la spec', () => {
    const c = piece('FLANGE', [[V(0, 0), V(-1, 0)], [V(89, 0), V(1, 0)]], { skey: 'FLWN', specWeightKg: 11.8 });
    expect(pieceWeight(g, c)).toMatchObject({ kg: 11.8, source: 'spec' });
    c.parameters.pcf = { type: 'FLANGE', lines: [{ raw: '    WEIGHT  12.5', key: 'WEIGHT' }] } as never;
    expect(pieceWeight(g, c)).toMatchObject({ kg: 12.5, source: 'pcf' });
    c.parameters.weightKg = 13;
    expect(pieceWeight(g, c)).toMatchObject({ kg: 13, source: 'manual' });
  });

  it('centro de gravedad: la pieza pesada lo corre hacia su lado', () => {
    const m = new PipingGraph('CS150', 6);
    const pipe = piece('PIPE', [[V(0, 0), V(-1, 0)], [V(1000, 0), V(1, 0)]], { cutLength: 1000 });
    const flange = piece('FLANGE', [[V(1000, 0), V(-1, 0)], [V(1100, 0), V(1, 0)]], { weightKg: 28.26 });
    m.addComponent(pipe);
    m.addComponent(flange);
    m.connectPorts(pipe.ports[1].id, flange.ports[0].id);
    const sp = computeSpools(m);
    const w = computeWeights(m, sp).spools.get(sp.spools[0].id)!;
    expect(w.center!.x).toBeCloseTo((500 + 1050) / 2, 0);
    expect(centerDistances(w)).toEqual(['775 mm desde el extremo Oeste (de 1100)']);
  });

  it('los PCF reales: lo que no se puede pesar se avisa y nunca se suma callado', () => {
    for (const f of listFixtures('pcf/acido', '.pcf')) {
      const { graph } = PcfImporter.importFromPcf(readFixtureText('pcf/acido', f));
      const sp = computeSpools(graph);
      const r = computeWeights(graph, sp);
      expect(r.pieces.size).toBe([...graph.components.values()].filter((c) => c.type !== 'GASKET' && c.type !== 'BOLT_SET').length);
      for (const w of r.pieces.values()) {
        if (w.kg === null) expect(w.source).toBe('sin dato');
        else expect(Number.isFinite(w.kg) && w.kg >= 0, f).toBe(true);
        expect(w.waterKg, f).toBeGreaterThanOrEqual(0);
      }
      expect(r.total.missing.length).toBe([...r.pieces.values()].filter((w) => w.kg === null).length);
      if (r.total.missing.length) expect(weightLabel(r.total)).toContain('sin dato');
      expect(weightGroups(graph, r).reduce((n, x) => n + x.ids.length, 0)).toBe([...r.pieces.keys()].filter((id) => graph.components.get(id)!.type !== 'PIPE').length);
    }
  });

  it('las piezas nuevas toman el peso de la spec y coincide con el calculado', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const flange = spec.findFlange(6)!;
    expect(flange.weightKg).toBeGreaterThan(5);
    const elbow = spec.findElbow(6, 90)!;
    expect(elbow.weightKg).toBeCloseTo(22.48 * 0.4536, 1);
    expect(new PipingGraph('x').specParameters(elbow).specWeightKg).toBe(elbow.weightKg);
  });
});
