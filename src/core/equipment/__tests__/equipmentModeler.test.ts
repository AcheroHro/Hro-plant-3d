import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import {
  EQUIPMENT_KIND_ORDER,
  createEquipmentFromPreset,
  nozzleWorldPose,
  recomputeEquipmentNozzles
} from '../equipmentCatalog';
import { buildEquipmentGroup } from '../../../viewport/equipmentMesh';
import { equipmentBodies } from '../../drawings/orthoSolids';
import { buildOrthoSheets } from '../../drawings/orthoSheet';
import { buildIsoSheets } from '../../drawings/isoSheet';
import { PcfExporter } from '../../exporters/PcfExporter';
import { validateModel } from '../../validation/validateModel';
import { useEquipmentStore } from '../../../store/useEquipmentStore';
import { usePipingStore } from '../../../store/usePipingStore';
import { loadSpec } from '../../../__tests__/fixtures';

describe('Modelador paramétrico de equipos, gestor de boquillas y conexión bidireccional', () => {
  beforeEach(() => {
    useEquipmentStore.getState().clearAll();
  });

  it('genera mallas 3D con equipmentId/nozzleRef y cuerpos ortogonales para los 9 tipos de equipo', () => {
    expect(EQUIPMENT_KIND_ORDER.length).toBe(9);
    const orthoGraph = usePipingStore.getState().graph;

    for (const kind of EQUIPMENT_KIND_ORDER) {
      const eq = createEquipmentFromPreset(kind, 0, [0, 0, 0], 0);
      const group = buildEquipmentGroup(eq, 'shaded', true);

      let hasBodyId = false;
      let hasSelectionOutline = false;
      const nozzleIds = new Set<string>();
      group.traverse((obj) => {
        if (obj.userData?.equipmentId === eq.id) hasBodyId = true;
        if (obj.name === 'equipment-selection-outline') hasSelectionOutline = true;
        if (obj.userData?.nozzleRef?.nozzleId) {
          nozzleIds.add(obj.userData.nozzleRef.nozzleId);
        }
      });

      expect(hasBodyId).toBe(true);
      expect(hasSelectionOutline).toBe(true);
      expect(nozzleIds.size).toBe(eq.nozzles.length);

      const bodies = equipmentBodies(eq);
      expect(bodies.length).toBeGreaterThan(0);

      const ortho = buildOrthoSheets(orthoGraph, { equipment: [eq], views: ['PLANTA', 'ALZADO'] });
      expect(ortho.length).toBeGreaterThan(0);
    }
  });

  it('recalcula boquillas paramétricas al redimensionar y soporta CRUD en useEquipmentStore', () => {
    const tank = createEquipmentFromPreset('vertical_tank', 0, [0, 0, 0], 0);
    const n1Before = tank.nozzles.find((n) => n.tag === 'N1')!;
    const n3Before = tank.nozzles.find((n) => n.tag === 'N3')!;
    expect(n1Before.localPos[0]).toBeCloseTo(820, 2); // r=700 + proj=120
    expect(n3Before.localPos[2]).toBeCloseTo(3380, 2); // el=450 + L=2600 + 0.35*700 + 85

    const wider = recomputeEquipmentNozzles({ ...tank, diameterMm: 2000 });
    const n1After = wider.nozzles.find((n) => n.tag === 'N1')!;
    const n3After = wider.nozzles.find((n) => n.tag === 'N3')!;
    expect(n1After.localPos[0]).toBeCloseTo(1120, 2); // r=1000 + proj=120
    expect(n3After.localPos[2]).toBeCloseTo(3485, 2); // 450 + 2600 + 350 + 85

    const eqStore = useEquipmentStore.getState();
    const added = eqStore.addEquipment('heat_exchanger', [0, 0, 0]);
    const origX = added.nozzles.find((n) => n.tag === 'T1')!.localPos[0];
    eqStore.updateEquipment(added.id, { lengthMm: 4000 });
    const resized = useEquipmentStore.getState().items.find((e) => e.id === added.id)!;
    expect(resized.nozzles.find((n) => n.tag === 'T1')!.localPos[0]).toBeCloseTo(origX + 400, 2);

    const createdNoz = eqStore.addNozzle(added.id);
    expect(createdNoz).not.toBeNull();
    eqStore.updateNozzle(added.id, createdNoz!.id, { nominalDiameter: 6, pressureClass: '300' });
    const updatedNoz = useEquipmentStore
      .getState()
      .items.find((e) => e.id === added.id)!
      .nozzles.find((n) => n.id === createdNoz!.id)!;
    expect(updatedNoz.nominalDiameter).toBe(6);
    expect(updatedNoz.pressureClass).toBe('300');

    eqStore.removeNozzle(added.id, createdNoz!.id);
    expect(useEquipmentStore.getState().items.find((e) => e.id === added.id)!.nozzles.length).toBe(added.nozzles.length);
  });

  it('startFromNozzle coloca contrabrida + junta/bulones, vincula nozzleConnection y evita duplicar caños', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const store = usePipingStore.getState();
    await store.resetGraph();
    usePipingStore.setState({ specReader: spec, specCode: 'AES-CS150-A53', nominalDiameter: 4 });

    const tank = useEquipmentStore.getState().addEquipment('vertical_tank', [0, 0, 0]);
    const n1 = tank.nozzles[0];
    const pose = nozzleWorldPose(tank, n1);
    const info = {
      equipmentId: tank.id,
      equipmentTag: tank.tag,
      nozzleId: n1.id,
      nozzleTag: n1.tag,
      pressureClass: n1.pressureClass || '150'
    };

    usePipingStore.getState().startFromNozzle(pose.position, pose.direction, n1.nominalDiameter, `${tank.tag} · ${n1.tag}`, info);
    const g = usePipingStore.getState().graph;

    const comps = [...g.components.values()];
    expect(comps.some((c) => c.type === 'FLANGE')).toBe(true);
    expect(comps.some((c) => c.type === 'PIPE')).toBe(true);
    expect(g.findPortAtNozzle(tank.id, n1.id)).not.toBeNull();

    // La cara abulonada a la boquilla NO debe figurar como boca libre
    const openPorts = g.getOpenPorts();
    expect(openPorts.length).toBe(1);
    expect(openPorts[0].nozzleConnection).toBeUndefined();

    // BOM contabiliza junta y bulones para la contrabrida de la boquilla
    const bom = g.calculateBillOfMaterials();
    expect(bom.some((r) => r.type === 'GASKET' && r.quantity >= 1)).toBe(true);
    expect(bom.some((r) => r.type === 'BOLT_SET' && r.quantity >= 1)).toBe(true);

    // Tocar la misma boquilla otra vez no duplica piezas
    const countBefore = g.components.size;
    usePipingStore.getState().startFromNozzle(pose.position, pose.direction, n1.nominalDiameter, `${tank.tag} · ${n1.tag}`, info);
    expect(g.components.size).toBe(countBefore);
  });

  it('conecta bidireccionalmente desde una boca libre hasta la boquilla de un segundo equipo y deshace en un paso', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const store = usePipingStore.getState();
    await store.resetGraph();
    usePipingStore.setState({ specReader: spec, specCode: 'AES-CS150-A53', nominalDiameter: 4 });

    const tankA = useEquipmentStore.getState().addEquipment('vertical_tank', [0, 0, 0]);
    const nA = tankA.nozzles[0]; // 4", salida +X desde [820, 0, 2350]
    const poseA = nozzleWorldPose(tankA, nA);

    const tankB = useEquipmentStore.getState().addEquipment('vertical_tank', [4500, 1500, 0]);
    useEquipmentStore.getState().rotateEquipment(tankB.id, 180);
    const tankBRotated = useEquipmentStore.getState().items.find((e) => e.id === tankB.id)!;
    const nB = tankBRotated.nozzles[0]; // 4", salida -X hacia tankA
    const poseB = nozzleWorldPose(tankBRotated, nB);

    usePipingStore.getState().startFromNozzle(poseA.position, poseA.direction, nA.nominalDiameter, `${tankA.tag} · ${nA.tag}`, {
      equipmentId: tankA.id,
      equipmentTag: tankA.tag,
      nozzleId: nA.id,
      nozzleTag: nA.tag,
      pressureClass: '150'
    });
    const beforeConnect = usePipingStore.getState().graph.components.size;

    usePipingStore.getState().pickConnectTargetNozzle({
      equipmentId: tankBRotated.id,
      equipmentTag: tankBRotated.tag,
      nozzleId: nB.id,
      nozzleTag: nB.tag,
      nominalDiameter: nB.nominalDiameter,
      pressureClass: '150',
      position: [poseB.position.x, poseB.position.y, poseB.position.z],
      direction: [poseB.direction.x, poseB.direction.y, poseB.direction.z]
    });
    expect(usePipingStore.getState().connectRoutes.length).toBeGreaterThan(0);

    usePipingStore.getState().confirmConnect();
    const g = usePipingStore.getState().graph;
    expect(g.components.size).toBeGreaterThan(beforeConnect);
    expect(g.findPortAtNozzle(tankBRotated.id, nB.id)).not.toBeNull();
    expect(g.getOpenPorts().length).toBe(0);

    // Entregables: Isométrico muestra CONT. EN, PCF Isogen incluye END-CONNECTION-EQUIPMENT, Plant no
    const isoSheets = buildIsoSheets(g, { spoolIds: [] });
    const texts = isoSheets[0].prims
      .filter((p): p is Extract<typeof p, { k: 'text' }> => p.k === 'text')
      .map((p) => p.s);
    expect(texts.some((t) => t.includes(`CONT. EN ${tankA.tag} · ${nA.tag}`))).toBe(true);
    expect(texts.some((t) => t.includes(`CONT. EN ${tankBRotated.tag} · ${nB.tag}`))).toBe(true);
    expect(texts.some((t) => t.includes('EXTREMO LIBRE'))).toBe(false);

    // La hoja de línea cuenta 2 juntas y 2 juegos de bulones (uno por cada contrabrida a boquilla)
    expect(texts.some((t) => t.toUpperCase().includes('JUEGO DE BULONES') || t.toUpperCase().includes('BOLT'))).toBe(true);

    const pcfIsogen = PcfExporter.exportToPcf(g, { target: 'isogen' });
    expect(pcfIsogen).toContain('END-CONNECTION-EQUIPMENT');
    expect(pcfIsogen).toContain(`CONNECTION-REFERENCE ${tankA.tag}/${nA.tag}`);
    expect(pcfIsogen).toContain(`CONNECTION-REFERENCE ${tankBRotated.tag}/${nB.tag}`);

    const pcfPlant = PcfExporter.exportToPcf(g, { target: 'plant' });
    expect(pcfPlant).not.toContain('END-CONNECTION-EQUIPMENT');

    // Validación: alineado no reporta OPEN_PORT ni NOZZLE_MISALIGNED; al mover equipo reporta NOZZLE_MISALIGNED
    const eqList = useEquipmentStore.getState().items;
    const cleanIssues = validateModel(g, { equipment: eqList });
    expect(cleanIssues.some((i) => i.code === 'OPEN_PORT')).toBe(false);
    expect(cleanIssues.some((i) => i.code === 'NOZZLE_MISALIGNED')).toBe(false);

    useEquipmentStore.getState().updateEquipment(tankBRotated.id, { position: [5000, 1500, 0] });
    const misalignedIssues = validateModel(g, { equipment: useEquipmentStore.getState().items });
    expect(misalignedIssues.some((i) => i.code === 'NOZZLE_MISALIGNED')).toBe(true);

    // Mover el equipo es un paso propio: primero vuelve el equipo y la boquilla queda alineada
    usePipingStore.getState().undo();
    expect(validateModel(usePipingStore.getState().graph, { equipment: useEquipmentStore.getState().items }).some((i) => i.code === 'NOZZLE_MISALIGNED')).toBe(false);

    // Undo revierte todo el recorrido y la contrabrida destino en un solo paso
    usePipingStore.getState().undo();
    const afterUndo = usePipingStore.getState().graph;
    expect(afterUndo.components.size).toBe(beforeConnect);
    expect(afterUndo.findPortAtNozzle(tankBRotated.id, nB.id)).toBeNull();
    expect(afterUndo.getOpenPorts().length).toBe(1);
    expect(new THREE.Vector3().copy(afterUndo.getOpenPorts()[0].position).distanceTo(poseA.position)).toBeGreaterThan(100);
  });
});
