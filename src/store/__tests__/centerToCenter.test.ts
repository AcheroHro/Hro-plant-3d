import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadSpec } from '../../__tests__/fixtures';
import { centerToCenterLength, fittingCenter } from '../../core/graph/fittingCenter';
import { validateModel } from '../../core/validation/validateModel';
import { usePipingStore } from '../usePipingStore';

const S = () => usePipingStore.getState();
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const X = v(1, 0, 0);
const Y = v(0, 1, 0);
const Z = v(0, 0, 1);
const trace = (dir: THREE.Vector3, mm: number) => {
  usePipingStore.setState({ activeDirection: dir, numpadValue: String(mm) });
  S().applyRouting();
};
const all = () => [...S().graph.components.values()];
const of = (t: string) => all().filter((c) => c.type === t);
const len = (c: { ports: { position: THREE.Vector3 }[] }) => c.ports[0].position.distanceTo(c.ports[1].position);
const tip = () => S().graph.ports.get(S().selectedPortId!)!.position;
const near = (a: THREE.Vector3, b: THREE.Vector3) => expect(a.distanceTo(b), `${a.toArray()} vs ${b.toArray()}`).toBeLessThan(0.01);

/** Centro a cara de los codos de 90° de CS150 */
const TAKE = { 2: 38.1, 4: 152.4 } as Record<number, number>;

describe.each([2, 4])('Medidas de centro a centro, caño de %s"', (nd) => {
  beforeEach(async () => {
    usePipingStore.setState({ specReader: await loadSpec('CS150'), specCode: 'CS150', nominalDiameter: nd, turnAngleDeg: null });
    S().loadGraphState(null);
    usePipingStore.setState({ nominalDiameter: nd });
  });

  it('trazando con giros: los centros quedan a lo escrito y al niple se le descuentan los dos codos', () => {
    trace(X, 1000);
    trace(Y, 800);
    trace(Z, 600);
    const [a, b] = of('ELBOW').map((e) => fittingCenter(e)!);
    near(a, v(1000, 0, 0));
    near(b, v(1000, 800, 0));
    near(tip(), v(1000, 800, 600));
    const cuts = of('PIPE').map(len);
    expect(cuts[0]).toBeCloseTo(1000 - TAKE[nd], 1);
    expect(cuts[1]).toBeCloseTo(800 - 2 * TAKE[nd], 1);
    expect(cuts[2]).toBeCloseTo(600 - TAKE[nd], 1);
    expect(of('PIPE').map((p) => Math.round(centerToCenterLength(S().graph, p)))).toEqual([1000, 800, 600]);
  });

  it('un tramo corto también conserva la medida', () => {
    const short = TAKE[nd] + 60;
    trace(X, short);
    trace(Y, 1000);
    near(fittingCenter(of('ELBOW')[0])!, v(short, 0, 0));
    expect(len(of('PIPE')[0])).toBeCloseTo(60, 1);
  });

  it('si el codo no entra, lo dice y no toca nada', () => {
    trace(X, TAKE[nd]);
    trace(Y, 1000);
    expect(S().statusMessage).toContain('alargalo');
    expect(all().map((c) => c.type)).toEqual(['PIPE']);
    expect(len(of('PIPE')[0])).toBeCloseTo(TAKE[nd], 3);
  });

  it('codo puesto desde Piezas: igual que girando al trazar, y se deshace entero', () => {
    trace(X, 1000);
    usePipingStore.setState({ activeDirection: Y });
    S().insertFitting('ELBOW');
    near(fittingCenter(of('ELBOW')[0])!, v(1000, 0, 0));
    trace(Y, 800);
    near(tip(), v(1000, 800, 0));
    expect(len(of('PIPE')[1])).toBeCloseTo(800 - TAKE[nd], 1);
    S().undo();
    S().undo();
    expect(of('PIPE').map(len)).toEqual([1000]);
  });

  it('te desde Piezas: la línea y el ramal salen de su centro', () => {
    trace(X, 1000);
    usePipingStore.setState({ activeDirection: Y });
    S().insertFitting('TEE');
    const tee = of('TEE')[0];
    near(fittingCenter(tee)!, v(1000, 0, 0));
    trace(X, 700);
    near(tip(), v(1700, 0, 0));
    S().setSelectedPortId(tee.ports[2].id);
    trace(Y, 500);
    near(tip(), v(1000, 500, 0));
    expect(validateModel(S().graph).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('una derivación se mide desde el eje del caño principal', () => {
    trace(X, 2000);
    S().addBranchOnPipe(of('PIPE')[0].id, 1000, Z, 1);
    trace(Z, 500);
    near(tip(), v(1000, 0, 500));
  });

  it('desde un accesorio, un largo que no alcanza se rechaza', () => {
    trace(X, 1000);
    S().insertFitting('ELBOW');
    const n = all().length;
    trace(S().activeDirection.clone(), 20);
    expect(S().statusMessage).toContain('no alcanza');
    expect(all()).toHaveLength(n);
  });

  it('Alinear e Ir a coordenada llegan al punto saliendo de un codo', () => {
    trace(X, 1000);
    usePipingStore.setState({ activeDirection: Y });
    S().insertFitting('ELBOW');
    S().pickAlignTarget(v(0, 900, 0));
    S().applyRouting();
    near(tip(), v(1000, 900, 0));
    S().undo();
    S().setSelectedPortId(of('ELBOW')[0].ports[1].id);
    S().goToCoordinate(v(1000, 1500, 700));
    near(tip(), v(1000, 1500, 700));
  });
});

describe.each([2, 4])('Bridas, válvulas y reducciones se descuentan, caño de %s"', (nd) => {
  beforeEach(async () => {
    usePipingStore.setState({ specReader: await loadSpec('CS150'), specCode: 'CS150', turnAngleDeg: null });
    S().loadGraphState(null);
    usePipingStore.setState({ nominalDiameter: nd });
    trace(X, 1000);
  });
  const errors = () => validateModel(S().graph).filter((i) => i.severity === 'error');
  const gap = () => Math.max(...[...S().graph.joints.values()].map((j) => S().graph.ports.get(j.portAId)!.position.distanceTo(S().graph.ports.get(j.portBId)!.position)));

  it('brida: la cara queda en la medida, y el tramo siguiente se cuenta desde esa cara', () => {
    S().insertFitting('FLANGE');
    const [flange] = of('FLANGE');
    near(flange.ports[1].position, v(1000, 0, 0));
    const own = flange.ports[0].position.distanceTo(flange.ports[1].position);
    expect(own).toBeGreaterThan(1);
    expect(len(of('PIPE')[0])).toBeCloseTo(1000 - own, 2);
    expect(centerToCenterLength(S().graph, of('PIPE')[0])).toBeCloseTo(1000, 2);
    trace(X, 1000);
    expect(of('FLANGE')).toHaveLength(2);
    near(tip(), v(2000, 0, 0));
    expect(errors()).toEqual([]);
  });

  it('par de bridas y brida ciega: la primera cara queda en la medida', () => {
    S().insertFitting('FLANGE', { pair: true });
    near(of('FLANGE')[0].ports[1].position, v(1000, 0, 0));
    S().undo();
    S().insertFitting('FLANGE', { blind: true });
    const mate = of('FLANGE').find((f) => f.ports.length === 2)!;
    near(mate.ports[1].position, v(1000, 0, 0));
    expect(errors()).toEqual([]);
  });

  it('válvula: su centro queda en la medida y desde ahí se cuenta lo que sigue', () => {
    S().insertFitting('VALVE');
    near(fittingCenter(of('VALVE')[0])!, v(1000, 0, 0));
    expect(centerToCenterLength(S().graph, of('PIPE')[0])).toBeCloseTo(1000, 2);
    trace(X, 800);
    near(tip(), v(1800, 0, 0));
    trace(Y, 500);
    near(fittingCenter(of('ELBOW')[0])!, v(1800, 0, 0));
    near(tip(), v(1800, 500, 0));
    expect(gap()).toBeLessThan(5);
    expect(errors()).toEqual([]);
  });

  // CS150 no reduce de 2" para abajo: ahí se prueba la ampliación
  it.each([false, true])('reducción (excéntrica: %s): entra completa en la medida', (eccentric) => {
    S().insertFitting('REDUCER', { targetNd: 3, eccentric });
    const [red] = of('REDUCER');
    expect(red.ports[1].position.x).toBeCloseTo(1000, 2);
    expect(len(of('PIPE')[0])).toBeLessThan(1000);
    trace(X, 500);
    expect(tip().x).toBeCloseTo(1500, 2);
    expect(errors()).toEqual([]);
  });

  it('se deshace de un paso, y en un caño muy corto la pieza se agrega sin romperlo', () => {
    S().insertFitting('VALVE');
    S().undo();
    expect(of('PIPE').map(len)).toEqual([1000]);
    S().loadGraphState(null);
    usePipingStore.setState({ nominalDiameter: nd });
    trace(X, 40);
    S().insertFitting('VALVE');
    expect(S().statusMessage).toContain('muy corto');
    expect(len(of('PIPE')[0])).toBeCloseTo(40, 3);
    expect(of('VALVE')).toHaveLength(1);
  });
});
