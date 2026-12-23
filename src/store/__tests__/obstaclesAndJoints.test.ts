import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { listFixtures, loadSpec, readFixtureText } from '../../__tests__/fixtures';
import { PipingGraph } from '../../core/graph/PipingGraph';
import { validateModel } from '../../core/validation/validateModel';
import { PcfImporter } from '../../core/importers/PcfImporter';
import { createEquipmentFromPreset, EQUIPMENT_PRESETS, EquipmentKind, nozzleWorldPose } from '../../core/equipment/equipmentCatalog';
import { createPortalFrameElements, createStructureFromPreset } from '../../core/structure/structureCatalog';
import { freeEquipmentSpot, obstacleClashes } from '../../core/validation/obstacleClash';
import { useEquipmentStore } from '../useEquipmentStore';
import { useStructureStore } from '../useStructureStore';
import { usePipingStore } from '../usePipingStore';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const S = () => usePipingStore.getState();
const EQ = () => useEquipmentStore.getState();
const ST = () => useStructureStore.getState();
const codes = () => validateModel(S().graph).map((i) => i.code);
const trace = (dir: THREE.Vector3, mm: number) => {
  usePipingStore.setState({ activeDirection: dir, numpadValue: String(mm) });
  S().applyRouting();
};
const startNozzle = (index: number) => {
  const eq = EQ().items[0];
  const n = eq.nozzles[index];
  const w = nozzleWorldPose(eq, n);
  S().startFromNozzle(w.position, w.direction, n.nominalDiameter, `${eq.tag} · ${n.tag}`, { equipmentId: eq.id, equipmentTag: eq.tag, nozzleId: n.id, nozzleTag: n.tag, pressureClass: n.pressureClass ?? '150' });
};

beforeEach(async () => {
  useEquipmentStore.setState({ items: [], projectId: null });
  useStructureStore.setState({ items: [], projectId: null });
  usePipingStore.setState({ specReader: await loadSpec('RCI1'), specCode: 'RCI1', nominalDiameter: 2 });
  S().loadGraphState(null);
});

describe('Uniones que Plant no puede armar', () => {
  it('la revisión marca una brida SO contra un codo SW', () => {
    trace(v(1, 0, 0), 1000);
    S().insertFitting('VALVE');
    const spec = S().specReader!;
    const elbow = spec.findElbow(2, 90, 'RCI1')!;
    const port = S().graph.ports.get(S().selectedPortId!)!;
    expect([port.plantEndType, elbow.plantEndTypes![0]]).toEqual(['SO', 'SW']);
    const cpl = S().graph.addCoupling(port, { ...elbow, faceToFace: 60 });
    expect(cpl).toBeDefined();
    expect(codes()).toContain('JOINT_ENDS');
  });

  it('al girar después de la válvula entra un niple entre la brida y el codo, y el tramo mide lo pedido', () => {
    trace(v(1, 0, 0), 1000);
    S().insertFitting('VALVE');
    trace(v(0, 1, 0), 1000);
    expect(S().statusMessage).toContain('niple');
    expect(codes()).not.toContain('JOINT_ENDS');
    expect(S().graph.ports.get(S().selectedPortId!)!.position.y).toBeCloseTo(1000, 3);
  });

  it('dos codos SW seguidos desde la paleta también llevan niple', () => {
    trace(v(1, 0, 0), 1000);
    S().insertFitting('ELBOW');
    S().insertFitting('ELBOW');
    const types = [...S().graph.components.values()].map((c) => c.type);
    expect(types).toEqual(['PIPE', 'ELBOW', 'PIPE', 'ELBOW']);
    expect(codes()).not.toContain('JOINT_ENDS');
  });

  it('no marca errores en los PCF reales que Plant aceptó', () => {
    for (const f of listFixtures('pcf/acido', '.pcf')) {
      const { graph } = PcfImporter.importFromPcf(readFixtureText('pcf/acido', f));
      expect({ f, bad: validateModel(graph).filter((i) => i.code === 'JOINT_ENDS' && i.severity === 'error').map((i) => `${i.title} ${i.detail}`) }).toEqual({ f, bad: [] });
    }
  });
});

describe('Equipos', () => {
  it('un tanque puesto sobre un caño choca y la revisión lo nombra; al correrlo deja de chocar', () => {
    trace(v(1, 0, 0), 3000);
    const eq = EQ().addEquipment('vertical_tank', [1500, 0, 0]);
    expect(S().collidingComponentIds.size).toBe(1);
    const issues = validateModel(S().graph, { collidingIds: S().collidingComponentIds, obstacleClashes: obstacleClashes(S().graph, EQ().items) });
    expect(issues.filter((i) => i.code === 'COLLISION').map((i) => i.title)).toEqual(['Caño 2" se choca con TK-101']);
    EQ().updateEquipment(eq.id, { position: [1500, 5000, 0] });
    expect(S().collidingComponentIds.size).toBe(0);
    const spot = freeEquipmentSpot('vertical_tank', S().graph, 0);
    expect(obstacleClashes(S().graph, [{ ...eq, position: spot }]).size).toBe(0);
  });

  it('un caño apoyado en la viga del rack no choca; uno que la atraviesa, sí', async () => {
    const pipe = (await loadSpec('RCI1')).findPipe(4)!;
    const rack = createEquipmentFromPreset('pipe_rack', 0);
    const at = (z: number) => {
      const g = new PipingGraph('RCI1', 4);
      g.addPipe(v(-4000, 300, z), v(4000, 300, z), pipe);
      return obstacleClashes(g, [rack]).size;
    };
    expect(at(3000 + pipe.outerDiameter / 2)).toBe(0);
    expect(at(2950)).toBe(1);
  });

  it('el equipo girado se compara girado', async () => {
    const pipe = (await loadSpec('RCI1')).findPipe(2)!;
    const g = new PipingGraph('RCI1', 2);
    g.addPipe(v(-300, 1200, 1150), v(300, 1200, 1150), pipe);
    const vessel = createEquipmentFromPreset('horizontal_vessel', 0);
    expect(obstacleClashes(g, [vessel]).size).toBe(0);
    expect(obstacleClashes(g, [{ ...vessel, rotationDeg: 90 }]).size).toBe(1);
  });

  it('deshacer y rehacer incluyen los equipos; varios toques en la misma medida son un solo paso', () => {
    trace(v(1, 0, 0), 1000);
    const eq = EQ().addEquipment('vertical_tank', [0, 5000, 0]);
    for (const x of [100, 200, 300]) EQ().updateEquipment(eq.id, { position: [x, 5000, 0] });
    S().undo();
    expect(EQ().items[0].position[0]).toBe(0);
    S().undo();
    expect([EQ().items.length, S().graph.components.size]).toEqual([0, 1]);
    S().redo();
    S().redo();
    expect(EQ().items[0].position[0]).toBe(300);
  });

  it('en un proyecto recién creado, que los equipos no conocen, deshacer también saca el tanque', () => {
    trace(v(1, 0, 0), 1000);
    useEquipmentStore.setState({ projectId: 'otro' });
    EQ().addEquipment('vertical_tank', [0, 5000, 0]);
    S().undo();
    expect(EQ().items).toEqual([]);
  });

  it('lo que se oculta sigue oculto al deshacer otra cosa', () => {
    const eq = EQ().addEquipment('vertical_tank', [0, 5000, 0]);
    trace(v(1, 0, 0), 1000);
    EQ().toggleVisible(eq.id);
    S().undo();
    expect([S().graph.components.size, EQ().items[0].visible]).toEqual([0, false]);
  });

  it('una línea que arranca en cualquier boquilla no choca con su equipo', () => {
    for (const kind of Object.keys(EQUIPMENT_PRESETS) as EquipmentKind[]) {
      EQUIPMENT_PRESETS[kind].nozzles.forEach((_, i) => {
        useEquipmentStore.setState({ items: [] });
        S().loadGraphState(null);
        EQ().addEquipment(kind, [0, 0, 0]);
        startNozzle(i);
        const label = `${kind} ${i} ${S().statusMessage}`;
        expect(S().graph.components.size, label).toBeGreaterThan(0);
        expect([...S().collidingComponentIds], label).toEqual([]);
        expect(codes(), label).not.toContain('JOINT_ENDS');
      });
    }
  });
});

describe('Estructuras', () => {
  it('un pórtico entero se deshace de una vez y se puede rehacer', () => {
    trace(v(1, 0, 0), 1000);
    const n = ST().addPortalFrame({ origin: [0, 9000, 0] }).length;
    expect(n).toBeGreaterThan(5);
    S().undo();
    expect([ST().items.length, S().graph.components.size]).toEqual([0, 1]);
    S().redo();
    expect(ST().items.length).toBe(n);
  });

  it('un caño apoyado en la viga no choca, uno que cruza la columna sí, y por el hueco de la cruz pasa', async () => {
    const pipe = (await loadSpec('RCI1')).findPipe(2)!;
    const od = pipe.outerDiameter;
    const hits = (a: THREE.Vector3, b: THREE.Vector3, item: ReturnType<typeof createStructureFromPreset>) => {
      const g = new PipingGraph('RCI1', 2);
      g.addPipe(a, b, pipe);
      return [...obstacleClashes(g, [], [item]).values()];
    };
    const beam = createStructureFromPreset('beam', 0, { position: [0, 0, 3000], tag: 'V-1' });
    expect(hits(v(0, -2000, 3000 + od / 2), v(0, 2000, 3000 + od / 2), beam)).toEqual([]);
    expect(hits(v(0, -2000, 2950), v(0, 2000, 2950), beam)).toEqual(['V-1']);
    const col = createStructureFromPreset('column', 0, { position: [0, 0, 0], tag: 'C-1' });
    expect(hits(v(-1000, 0, 1000), v(1000, 0, 1000), col)).toEqual(['C-1']);
    const brace = createStructureFromPreset('brace', 0, { position: [0, 0, 0], tag: 'AR-1', lengthMm: 3000, heightMm: 3000 });
    expect(hits(v(1100, -1000, 1500), v(1100, 1000, 1500), brace)).toEqual([]);
    expect(hits(v(0, -1000, 1500), v(0, 1000, 1500), brace)).toEqual(['AR-1']);
  });

  it('un caño que pasa por adentro del pórtico sin tocarlo no choca', async () => {
    const pipe = (await loadSpec('RCI1')).findPipe(2)!;
    const frame = createPortalFrameElements([], { origin: [0, 0, 0] });
    const xs = frame.filter((i) => i.kind === 'column').map((i) => i.position);
    const mid = xs.reduce((s, p) => s.add(v(...p)), v(0, 0, 0)).divideScalar(xs.length);
    const g = new PipingGraph('RCI1', 2);
    g.addPipe(v(mid.x, mid.y - 200, 1000), v(mid.x, mid.y + 200, 1000), pipe);
    expect(obstacleClashes(g, [], frame).size).toBe(0);
  });
});
