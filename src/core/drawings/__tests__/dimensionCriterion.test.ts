import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { usePipingStore } from '../../../store/usePipingStore';
import type { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { buildIsoSheets } from '../isoSheet';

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
