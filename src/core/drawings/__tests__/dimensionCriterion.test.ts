import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { usePipingStore } from '../../../store/usePipingStore';
import type { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { buildIsoSheets } from '../isoSheet';
import { valveRows, VALVE_TITLE } from '../isoTables';
import { buildOrthoSheets, SUPPORT_TITLE } from '../orthoSheet';
import type { Sheet } from '../sheet';

/** El isométrico acota con el mismo criterio que la medida al trazar, y el corte trae los descuentos */
const S = () => usePipingStore.getState();
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const trace = (dir: THREE.Vector3, mm: number) => {
  usePipingStore.setState({ activeDirection: dir, numpadValue: String(mm) });
  S().applyRouting();
};
const dims = () => {
  const [line] = buildIsoSheets(S().graph);
  return line.prims.flatMap((p) => (p.k === 'text' && p.layer === 'DIM' ? [Number(p.s)] : [])).sort((a, b) => a - b);
};
const expectDims = (...mm: number[]) => expect(dims()).toEqual(mm.sort((a, b) => a - b));
/** Corte de la lista contra el caño del modelo */
const cutErrors = (g: PipingGraph) =>
  computeSpools(g)
    .spools.flatMap((s) => s.cuts)
    .filter((c) => {
      const [a, b] = g.components.get(c.componentId)!.ports;
      return Math.abs(a.position.distanceTo(b.position) - (c.cutLengthMm - c.allowanceMm)) > 0.05;
    });

beforeEach(async () => {
  usePipingStore.setState({ specReader: await loadSpec('CS150'), specCode: 'CS150', turnAngleDeg: null });
  S().loadGraphState(null);
  usePipingStore.setState({ nominalDiameter: 4 });
});

describe('Cotas del isométrico: lo mismo que se escribió al trazar', () => {
  it('codos, válvula y reducción', () => {
    trace(X, 1500);
    S().insertFitting('VALVE');
    trace(X, 1000);
    S().insertFitting('REDUCER', { targetNd: 3 });
    trace(X, 800);
    trace(Y, 900);
    expectDims(1500, 1000, 800, 3300, 900);
    expect(cutErrors(S().graph)).toEqual([]);
  });

  it('bridas enfrentadas: una sola cota por unión, sin la junta suelta', () => {
    trace(X, 1000);
    S().insertFitting('FLANGE');
    trace(X, 1000);
    trace(Z, 700);
    expectDims(1000, 1000, 2000, 700);
    expect(cutErrors(S().graph)).toEqual([]);
  });

  it('derivación: del eje del caño principal al centro del codo', () => {
    trace(X, 2000);
    S().addBranchOnPipe([...S().graph.components.values()][0].id, 1200, Z, 1);
    trace(Z, 500);
    trace(Y, 400);
    expectDims(1200, 800, 2000, 500, 400);
    expect(cutErrors(S().graph)).toEqual([]);
  });

  it('partir un caño con una válvula la acota al centro y no cambia el total', () => {
    trace(X, 2000);
    usePipingStore.setState({ selectedComponentId: [...S().graph.components.values()][0].id });
    S().splitSelectedPipeWithFitting('VALVE', 700);
    expectDims(700, 1300, 2000);
    expect(cutErrors(S().graph)).toEqual([]);
  });

  it('en los PCF reales, cada corte es el largo del caño del modelo', () => {
    for (const f of listFixtures('pcf/acido', '.pcf')) {
      expect({ f, bad: cutErrors(PcfImporter.importFromPcf(readFixtureText('pcf/acido', f)).graph) }).toEqual({ f, bad: [] });
    }
  });
});

describe('Vistas 2D: mismo criterio que el isométrico', () => {
  const texts = (s: Sheet, layer?: string) => s.prims.flatMap((p) => (p.k === 'text' && (!layer || p.layer === layer) ? [p.s] : []));
  const plan = () => {
    const [s] = buildOrthoSheets(S().graph, { views: ['PLANTA'] });
    return texts(s, 'DIM').map(Number).sort((a, b) => a - b);
  };

  it('la planta acota la válvula al centro y la reducción a su final', () => {
    trace(X, 1500);
    S().insertFitting('VALVE');
    trace(X, 1000);
    S().insertFitting('REDUCER', { targetNd: 3 });
    trace(X, 800);
    trace(Y, 900);
    expect(plan()).toEqual([800, 900, 1000, 1500, 3300]);
  });

  it('bridas enfrentadas: una sola cota por unión', () => {
    trace(X, 1000);
    S().insertFitting('FLANGE');
    trace(X, 1200);
    trace(Y, 700);
    expect(plan()).toEqual([700, 1000, 1200, 2200]);
  });

  it('los soportes se acotan sobre el eje del caño, y con el corte solo los que se ven', () => {
    trace(X, 3000);
    const pipe = [...S().graph.components.values()][0];
    S().graph.addSupport(pipe.id, 500, 'APOYO');
    S().graph.addSupport(pipe.id, 2000, 'GUIA');
    expect(plan()).toEqual([500, 1000, 1500, 3000]);
    const [alzado] = buildOrthoSheets(S().graph, { views: ['ALZADO'] });
    expect(texts(alzado, 'DIM')).toEqual(expect.arrayContaining(['500', '1500', '1000', '3000']));
    const box = { min: [0, -500, -500], max: [1200, 500, 500] } as const;
    const [cut] = buildOrthoSheets(S().graph, { views: ['PLANTA'], box } as never);
    expect(texts(cut, 'DIM')).not.toContain('1500');
  });

  it('la tabla de soportes trae marca, tipo y coordenadas, y la marca va también en el dibujo', () => {
    trace(X, 3000);
    const pipe = [...S().graph.components.values()][0];
    S().graph.addSupport(pipe.id, 2000, 'GUIA');
    S().graph.addSupport(pipe.id, 500, 'APOYO');
    const tagged = S().graph.addSupport(pipe.id, 1200, 'APOYO');
    S().graph.updateSupport(tagged.id, { tag: 'S1' });
    const [sheet] = buildOrthoSheets(S().graph, { views: ['PLANTA'] });
    expect(texts(sheet)).toContain(SUPPORT_TITLE);
    const cells = texts(sheet, 'TABLE_TEXT');
    // Sin tag se numeran de oeste a este, sin repetir un tag que ya existe
    for (const [mark, e] of [['S2', '500'], ['S1', '1200'], ['S3', '2000']]) {
      const i = cells.indexOf(mark);
      expect(cells.slice(i + 2, i + 5)).toEqual([e, '0', '0']);
      expect(texts(sheet, 'SUPPORT')).toContain(mark);
    }
  });

  it('el largo de la válvula va en su tabla, en el isométrico y en las vistas 2D', () => {
    trace(X, 1500);
    S().insertFitting('VALVE');
    trace(X, 1000);
    const valve = [...S().graph.components.values()].find((c) => c.type === 'VALVE')!;
    const mm = String(Math.round(valve.ports[0].position.distanceTo(valve.ports[1].position)));
    expect(valveRows([valve])).toMatchObject([{ qty: 1, nd: '4"', length: mm }]);
    for (const s of [buildIsoSheets(S().graph)[0], buildOrthoSheets(S().graph)[0]]) {
      expect(texts(s)).toContain(VALVE_TITLE);
      expect(texts(s, 'TABLE_TEXT')).toContain(mm);
    }
  });
});
