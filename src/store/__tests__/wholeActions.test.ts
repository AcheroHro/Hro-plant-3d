import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { listFixtures, loadSpec, readFixtureText } from '../../__tests__/fixtures';
import { PcfExporter } from '../../core/exporters/PcfExporter';
import { diffStates } from '../../core/field/changeLog';
import { PcfImporter } from '../../core/importers/PcfImporter';
import { computeSpools } from '../../core/spools/spoolEngine';
import { validateModel } from '../../core/validation/validateModel';
import { detectPipingCollisions } from '../../viewport/collision/collisionDetector';
import { usePipingStore } from '../usePipingStore';

const S = () => usePipingStore.getState();
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const [X, Y, Z] = [v(1, 0, 0), v(0, 1, 0), v(0, 0, 1)];
const trace = (dir: THREE.Vector3, mm: number) => {
  usePipingStore.setState({ activeDirection: dir, numpadValue: String(mm) });
  S().applyRouting();
};
const model = () => JSON.stringify(S().graph.serialize());
const start = async (nd = 2) => {
  usePipingStore.setState({ specReader: await loadSpec('CS150'), specCode: 'CS150', nominalDiameter: nd, turnAngleDeg: null, slopePct: 0 });
  S().loadGraphState(null);
};
const ofType = (t: string) => [...S().graph.components.values()].filter((c) => c.type === t);
beforeEach(() => start());

describe('Una acción se hace entera o no se hace', () => {
  it.each([
    ['te', () => S().insertFitting('TEE', { branchNd: 1.77 })],
    ['codo', () => S().insertFitting('ELBOW', { angle: 30 })],
    ['caño', () => (usePipingStore.setState({ nominalDiameter: 1.77 }), S().insertFitting('PIPE'))]
  ])('%s que no está en la spec, saliendo de una cara de brida: no deja la brida automática', (_n, act) => {
    trace(X, 1000);
    S().insertFitting('FLANGE');
    const before = model();
    act();
    expect(S().statusMessage).toContain('La spec no tiene');
    expect(model()).toBe(before);
    S().undo();
    expect(ofType('FLANGE')).toHaveLength(0);
  });

  it('una acción que falla no gasta un deshacer ni borra el rehacer', () => {
    trace(X, 1000);
    trace(Y, 1000);
    const full = model();
    S().undo();
    S().insertFitting('TEE', { branchNd: 1.77 });
    usePipingStore.setState({ selectedComponentId: ofType('PIPE')[0].id });
    S().rotateSelectedComponent(90);
    expect(S().canRedo).toBe(true);
    S().redo();
    expect(model()).toBe(full);
    S().undo();
    S().undo();
    expect(S().graph.components.size).toBe(0);
    expect(S().canUndo).toBe(false);
  });

  it('con 50 pasos en el historial, un armado que falla tampoco deja nada', () => {
    trace(X, 1000);
    for (let i = 0; i < 55; i++) S().updateComponentMetadata(ofType('PIPE')[0].id, { nippleTag: `N-${i}` });
    const before = model();
    S().insertFitting('TEE', { branchNd: 1.77 });
    expect(model()).toBe(before);
    let steps = 0;
    while (S().canUndo) S().undo(), steps++;
    expect(steps).toBe(50);
  });

  it('no abre un circuito cerrado al cambiar el largo desde Propiedades', () => {
    trace(X, 1000);
    trace(Y, 1000);
    trace(v(-1, 0, 0), 1000);
    const open = S().graph.getOpenPorts();
    usePipingStore.setState({ selectedPortId: open[1].id });
    S().startConnectPicking();
    S().pickConnectTarget(open[0].id);
    S().confirmConnect();
    expect(S().graph.getOpenPorts()).toHaveLength(0);
    const before = model();
    usePipingStore.setState({ selectedComponentId: ofType('PIPE')[0].id });
    S().updateSelectedPipeLength(1500);
    expect(S().statusMessage).toContain('cierra un circuito');
    expect(model()).toBe(before);
  });
});

describe('Número de línea', () => {
  it('lo trazado conserva su línea al empezar otra, y salen dos PCF', () => {
    S().setLineNumber('L-A');
    trace(X, 1000);
    const base = S().graph.serialize();
    S().setLineNumber('L-B');
    S().startFromNozzle(v(0, 5000, 0), X, 2, 'TK-101 N1');
    const second = ofType('PIPE')[1];
    // Seguir la primera línea no la cambia, aunque la activa sea otra
    S().setSelectedPortId(ofType('PIPE')[0].ports[1].id);
    trace(Y, 1000);
    const files = PcfExporter.exportByLine(S().graph);
    expect(files.map((l) => l.lineNumber)).toEqual(['L-A', 'L-B']);
    expect(files[0].componentCount).toBe(3);
    expect(second.parameters.lineNumber ?? S().graph.activeLineNumber).toBe('L-B');
    expect(diffStates(base, S().graph.serialize()).filter((c) => c.kind === 'edited')).toEqual([]);
    while (S().canUndo) S().undo();
    expect(S().lineNumber).toBe('L-A');
    expect(S().graph.activeLineNumber).toBe('L-A');
  });

  it('el primer número que pone el usuario vale para lo que ya trazó', () => {
    trace(X, 1000);
    S().setLineNumber('L-A');
    expect(PcfExporter.exportByLine(S().graph).map((l) => l.lineNumber)).toEqual(['L-A']);
  });
});

describe('Unidades del PCF', () => {
  const l06 = () => readFixtureText('pcf/acido', 'L06.pcf');

  it('coordenadas en pulgadas: se pasan a mm y se exportan en mm', () => {
    const inch = l06()
      .replace('UNITS-CO-ORDS MM', 'UNITS-CO-ORDS INCH')
      .replace(/^(\s+[A-Z0-9-]*-POINT) (\S+) (\S+) (\S+)/gm, (_m, k, ...p) => `${k} ${p.slice(0, 3).map((n: string) => (Number(n) / 25.4).toFixed(6)).join(' ')}`);
    const mm = PcfImporter.importFromPcf(l06()).graph;
    const got = PcfImporter.importFromPcf(inch);
    const lengths = (g: typeof mm) => [...g.components.values()].filter((c) => c.type === 'PIPE').map((c) => c.parameters.cutLength!);
    lengths(got.graph).forEach((len, i) => expect(len).toBeCloseTo(lengths(mm)[i], 2));
    expect(got.graph.joints.size).toBe(mm.joints.size);
    expect(got.warnings.join()).toContain('se pasaron a mm');
    const out = PcfExporter.exportToPcf(got.graph);
    expect(out).toContain('UNITS-CO-ORDS MM');
    const back = PcfImporter.importFromPcf(out).graph;
    lengths(back).forEach((len, i) => expect(len).toBeCloseTo(lengths(mm)[i], 2));
  });

  it('una pieza que pasa a una línea en otras unidades lleva su diámetro convertido', () => {
    const lmm = l06().replace('UNITS-BORE INCH', 'UNITS-BORE MM').replace(/ 1\.5(\r?\n)/g, ' 40$1').replace('SKA-L06', 'LMM');
    const { graph } = PcfImporter.importBatch([
      { name: 'a.pcf', content: readFixtureText('pcf/acido', 'L02.pcf') },
      { name: 'b.pcf', content: lmm }
    ]);
    const moved = [...graph.components.values()].filter((c) => c.parameters.lineNumber === 'LMM');
    const only = new Set(moved.map((c) => c.id));
    expect(PcfExporter.exportToPcf(graph, { pipelineReference: 'LMM', componentIds: only })).toMatch(/END-POINT .* 40\r\n/);
    for (const c of moved) graph.updateComponentMetadata(c.id, { lineNumber: 'SKA-L02' });
    const out = PcfExporter.exportToPcf(graph, { pipelineReference: 'SKA-L02', componentIds: only });
    expect(out).toContain('UNITS-BORE INCH');
    expect(out).not.toMatch(/-POINT .* 40\r\n/);
    expect(out).toMatch(/END-POINT .* 1\.5\r\n/);
  });
});

describe('Olets y choques', () => {
  it('la soldadura del olet cuenta con el diámetro del ramal, y el olet no choca con su caño', async () => {
    await start(4);
    trace(X, 2000);
    S().addBranchOnPipe(ofType('PIPE')[0].id, 1000, Z, 1);
    trace(Z, 500);
    expect(computeSpools(S().graph).welds.find((w) => w.type === 'OLET')!.nominalDiameter).toBe(1);
    expect([...S().collidingComponentIds]).toEqual([]);
  });

  it.each(['VALVE', 'TEE', 'ELBOW', 'FLANGE'] as const)('un caño que atraviesa %s es un choque', async (type) => {
    await start(4);
    trace(X, 1000);
    S().insertFitting(type);
    const c = ofType(type)[0];
    expect(detectPipingCollisions(S().graph).hasCollision).toBe(false);
    const at = type === 'TEE' || type === 'ELBOW' ? c.centerline[1] : c.centerline[0].clone().lerp(c.centerline[c.centerline.length - 1], 0.5);
    const side = type === 'TEE' || type === 'ELBOW' ? Z : Y;
    S().graph.addPipe(at.clone().addScaledVector(side, -500), at.clone().addScaledVector(side, 500), S().specReader!.findPipe(4)!);
    expect(detectPipingCollisions(S().graph).collidingComponentIds.has(c.id)).toBe(true);
  });

  it('los PCF reales no dan choques que no existen', () => {
    for (const f of listFixtures('pcf/acido', '.pcf')) {
      const g = PcfImporter.importFromPcf(readFixtureText('pcf/acido', f)).graph;
      const { details } = detectPipingCollisions(g);
      const what = details.map((d) => [d.componentAId, d.componentBId].map((id) => g.components.get(id)!.type).join('/') + ` ${d.distanceMm.toFixed(1)}<${d.minRequiredDistanceMm.toFixed(1)}`);
      expect([f, what]).toEqual([f, []]);
    }
  });

  it.each(['CS150', 'SS150', 'AES-CPVC80', 'AES-THD3000'])('un armado corrido en %s no choca consigo mismo', async (spec) => {
    const reader = await loadSpec(spec);
    for (const nd of reader.getAvailableNominalDiameters().filter((n) => [0.5, 1, 2, 4, 8].includes(n))) {
      usePipingStore.setState({ specReader: reader, specCode: spec, nominalDiameter: nd });
      S().loadGraphState(null);
      usePipingStore.setState({ nominalDiameter: nd });
      trace(X, 3000);
      for (const t of ['VALVE', 'ELBOW', 'ELBOW', 'TEE', 'FLANGE', 'VALVE', 'REDUCER', 'CAP'] as const) S().insertFitting(t);
      const g = S().graph;
      const { details } = detectPipingCollisions(g);
      const what = details.map((d) => [d.componentAId, d.componentBId].map((id) => g.components.get(id)!.type).join('/') + ` ${d.distanceMm.toFixed(1)}<${d.minRequiredDistanceMm.toFixed(1)}`);
      expect([nd, what]).toEqual([nd, []]);
      expect(validateModel(g).filter((i) => i.code === 'COLLISION')).toEqual([]);
    }
  });
});
