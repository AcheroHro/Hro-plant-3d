import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  PROFILE_FAMILIES,
  STEEL_PROFILES,
  getSteelProfile
} from '../steelProfiles';
import {
  STRUCTURE_KIND_ORDER,
  createStructureFromPreset,
  footingDimensions,
  structureWeightKg
} from '../structureCatalog';
import {
  buildProfileBarGroup,
  buildStructureGroup
} from '../../../viewport/structureMesh';
import { structureBodies } from '../../drawings/orthoSolids';
import { buildOrthoSheets } from '../../drawings/orthoSheet';
import {
  autoSnapSupportsToStructure,
  rackElevation
} from '../../supports/supportEdit';
import { createEquipmentFromPreset } from '../../equipment/equipmentCatalog';
import { useEquipmentStore } from '../../../store/useEquipmentStore';
import { useStructureStore } from '../../../store/useStructureStore';
import { usePipingStore } from '../../../store/usePipingStore';
import { loadSpec } from '../../../__tests__/fixtures';

describe('Etapa 2: perfiles metálicos, bases H°A°, sleepers y auto-snap de soportes', () => {
  beforeEach(() => {
    useStructureStore.getState().clearAll();
    useEquipmentStore.getState().clearAll();
  });

  it('catálogo de perfiles W/IPE/HEB/UPN, fallback y cálculo de pesos en acero y hormigón', () => {
    expect(PROFILE_FAMILIES).toEqual(expect.arrayContaining(['W', 'IPE', 'HEB', 'UPN']));
    expect(STEEL_PROFILES.length).toBe(15);

    const w8 = getSteelProfile('W8x31');
    expect(w8.family).toBe('W');
    expect(w8.depthMm).toBe(203);
    expect(w8.weightKgPerM).toBe(46.1);

    const fallback = getSteelProfile('NO_EXISTE');
    expect(fallback.id).toBe('IPE200');

    const col = createStructureFromPreset('column', 0, {
      profileId: 'HEB200',
      heightMm: 3000,
      hasBasePlate: true
    });
    expect(structureWeightKg(col)).toBeCloseTo(3 * 61.3 + 12, 1);

    const beam = createStructureFromPreset('beam', 0, {
      profileId: 'IPE200',
      lengthMm: 4000
    });
    expect(structureWeightKg(beam)).toBeCloseTo(4 * 22.4, 1);

    const singleBrace = createStructureFromPreset('brace', 0, {
      profileId: 'UPN140',
      lengthMm: 3000,
      heightMm: 4000,
      braceStyle: 'single'
    });
    const xBrace = createStructureFromPreset('brace', 0, {
      profileId: 'UPN140',
      lengthMm: 3000,
      heightMm: 4000,
      braceStyle: 'x_brace'
    });
    expect(structureWeightKg(singleBrace)).toBeCloseTo(5 * 16.0, 1);
    expect(structureWeightKg(xBrace)).toBeCloseTo(structureWeightKg(singleBrace) * 2, 1);

    const footing = createStructureFromPreset('footing', 0, {
      lengthMm: 1000,
      widthMm: 1000,
      heightMm: 700
    });
    const fd = footingDimensions(footing);
    const expectedFootingVol = (1000 * 1000 * fd.slabH + fd.pedL * fd.pedW * fd.pedH) / 1e9;
    expect(structureWeightKg(footing)).toBe(Math.round(expectedFootingVol * 2400));

    const sleeperNoCap = createStructureFromPreset('sleeper', 0, {
      lengthMm: 2000,
      widthMm: 400,
      heightMm: 300,
      steelCap: false
    });
    expect(structureWeightKg(sleeperNoCap)).toBe(Math.round(((2000 * 400 * 300) / 1e9) * 2400));
  });

  it('mallas 3D: alma centrada (IPE) vs desplazada (UPN), TOS en vigas, userData y selección', () => {
    const mat = new THREE.MeshStandardMaterial();
    const ipeGroup = buildProfileBarGroup(1000, getSteelProfile('IPE200'), mat);
    const upnGroup = buildProfileBarGroup(1000, getSteelProfile('UPN140'), mat);

    const ipeWeb = ipeGroup.children[2] as THREE.Mesh;
    const upnWeb = upnGroup.children[2] as THREE.Mesh;
    expect(ipeWeb.position.y).toBe(0);
    expect(upnWeb.position.y).toBeLessThan(0);

    for (const kind of STRUCTURE_KIND_ORDER) {
      const item = createStructureFromPreset(kind, 0, {
        position: kind === 'beam' ? [0, 0, 3000] : [0, 0, 200]
      });
      const group = buildStructureGroup(item, 'shaded', true);

      let meshCount = 0;
      let allTagged = true;
      let hasOutline = false;
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          meshCount++;
          if (obj.userData?.structureId !== item.id) allTagged = false;
        }
        if (obj.name === 'structure-selection-outline') hasOutline = true;
      });

      expect(meshCount).toBeGreaterThan(0);
      expect(allTagged).toBe(true);
      expect(hasOutline).toBe(true);

      if (kind === 'beam') {
        const prof = getSteelProfile(item.profileId);
        group.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(group);
        // Quitar la caja de selección (outline tiene pad=45) midiendo solo mallas del perfil
        const meshBox = new THREE.Box3();
        group.traverse((obj) => {
          if (obj instanceof THREE.Mesh) meshBox.expandByObject(obj);
        });
        expect(meshBox.max.z).toBeCloseTo(3000, 1);
        expect(meshBox.min.z).toBeCloseTo(3000 - prof.depthMm, 1);
        expect(box.max.z).toBeGreaterThan(meshBox.max.z);
      }
    }
  });

  it('sólidos ortogonales structureBodies y rótulos en buildOrthoSheets', () => {
    const structures = STRUCTURE_KIND_ORDER.map((kind, i) =>
      createStructureFromPreset(kind, 0, {
        tag: `${kind === 'column' ? 'COL' : kind === 'beam' ? 'BM' : kind === 'brace' ? 'BR' : kind === 'footing' ? 'FND' : 'SLP'}-101`,
        position: [i * 3500, 0, kind === 'beam' ? 3200 : kind === 'sleeper' ? 350 : 200]
      })
    );

    for (const st of structures) {
      const bodies = structureBodies(st);
      expect(bodies.length).toBeGreaterThan(0);
      expect(bodies.every((b) => b.kind === 'steel')).toBe(true);
    }

    const graph = usePipingStore.getState().graph;
    const sheets = buildOrthoSheets(graph, {
      structures,
      views: ['PLANTA', 'ALZADO']
    });
    expect(sheets.length).toBeGreaterThan(0);

    const texts = sheets.flatMap((sh) => sh.prims.filter((p) => p.k === 'text').map((p) => p.s));
    expect(texts).toContain('COL-101');
    expect(texts).toContain('BM-101');
    expect(texts).toContain('SLP-101');
  });

  it('useStructureStore: pórtico completo (14 piezas), base bajo columna y serie de sleepers', () => {
    const store = useStructureStore.getState();

    const frame = store.addPortalFrame({
      origin: [0, 0, 0],
      tosMm: 3500,
      pedestalTopMm: 250
    });
    expect(frame.length).toBe(14);

    const footings = frame.filter((i) => i.kind === 'footing');
    const columns = frame.filter((i) => i.kind === 'column');
    const beams = frame.filter((i) => i.kind === 'beam');
    const braces = frame.filter((i) => i.kind === 'brace');

    expect(footings.length).toBe(4);
    expect(columns.length).toBe(4);
    expect(beams.length).toBe(4);
    expect(braces.length).toBe(2);
    expect(footings.every((f) => f.position[2] === 250)).toBe(true);
    expect(columns.every((c) => c.position[2] === 250 && c.heightMm === 3250)).toBe(true);
    expect(beams.every((b) => b.position[2] === 3500)).toBe(true);

    const extraCol = store.addStructure('column', { position: [9000, 1000, 300] });
    const underFooting = store.addFootingForColumn(extraCol.id);
    expect(underFooting).not.toBeNull();
    expect(underFooting!.position).toEqual([9000, 1000, 300]);
    expect(underFooting!.tag.startsWith('FND-')).toBe(true);

    const sleeper = store.addStructure('sleeper', { tag: 'SLP-101', position: [0, 5000, 350] });
    const copies = store.repeatStructure(sleeper.id, 3, 3000, 'X');
    expect(copies.length).toBe(3);
    expect(copies.map((c) => c.tag)).toEqual(['SLP-102', 'SLP-103', 'SLP-104']);
    expect(copies.map((c) => c.position[0])).toEqual([3000, 6000, 9000]);
  });

  it('auto-snap de soportes: SHOE a TOS, ROD_HANGER a BOS, sleepers masivo y compatibilidad rackElevation', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const pipeStore = usePipingStore.getState();
    await pipeStore.resetGraph();
    usePipingStore.setState({ specReader: spec, specCode: 'AES-CS150-A53', nominalDiameter: 4 });

    const pipeSpec = spec.findPipe(4, 'AES-CS150-A53')!;
    const stStore = useStructureStore.getState();

    // 1) Apoyo SHOE sobre viga IPE200 (TOS = 3000)
    stStore.addStructure('beam', {
      profileId: 'IPE200',
      position: [1500, 0, 3000],
      rotationDeg: 90,
      lengthMm: 2400
    });
    const highPipe = usePipingStore
      .getState()
      .graph.addPipe(new THREE.Vector3(0, 0, 3300), new THREE.Vector3(3000, 0, 3300), pipeSpec, 3000);
    usePipingStore.getState().placeSupportOn(highPipe.id, 1500, { kind: 'APOYO', shape: 'SHOE' });
    const shoe = [...usePipingStore.getState().graph.supports.values()].find((s) => s.shape === 'SHOE');
    expect(shoe?.pointZ).toBe(3000);

    // 2) Colgante ROD_HANGER bajo viga IPE300 (TOS = 3500, BOS = 3200)
    await usePipingStore.getState().resetGraph();
    stStore.clearAll();
    usePipingStore.setState({ specReader: spec, specCode: 'AES-CS150-A53', nominalDiameter: 4 });
    stStore.addStructure('beam', {
      profileId: 'IPE300',
      position: [1500, 0, 3500],
      rotationDeg: 90,
      lengthMm: 2400
    });
    const lowPipe = usePipingStore
      .getState()
      .graph.addPipe(new THREE.Vector3(0, 0, 2400), new THREE.Vector3(3000, 0, 2400), pipeSpec, 3000);
    usePipingStore.getState().placeSupportOn(lowPipe.id, 1500, { kind: 'COLGANTE', shape: 'ROD_HANGER' });
    const hanger = [...usePipingStore.getState().graph.supports.values()].find((s) => s.shape === 'ROD_HANGER');
    expect(hanger?.pointZ).toBe(3200);

    // 3) Auto-snap masivo sobre sleepers dejando intacto un soporte lejano
    await usePipingStore.getState().resetGraph();
    stStore.clearAll();
    usePipingStore.setState({ specReader: spec, specCode: 'AES-CS150-A53', nominalDiameter: 4 });
    const slp1 = stStore.addStructure('sleeper', { position: [2000, 0, 350], rotationDeg: 90, lengthMm: 2400 });
    const slp2 = stStore.addStructure('sleeper', { position: [5000, 0, 350], rotationDeg: 90, lengthMm: 2400 });
    const longPipe = usePipingStore
      .getState()
      .graph.addPipe(new THREE.Vector3(0, 0, 600), new THREE.Vector3(9000, 0, 600), pipeSpec, 9000);
    const s1 = usePipingStore.getState().graph.addSupport(longPipe.id, 2000, 'APOYO', 'SHOE');
    const s2 = usePipingStore.getState().graph.addSupport(longPipe.id, 5000, 'APOYO', 'SHOE');
    const sFar = usePipingStore.getState().graph.addSupport(longPipe.id, 8500, 'APOYO', 'SHOE');

    usePipingStore.getState().autoSnapAllSupports();
    expect(s1.pointZ).toBe(350);
    expect(s2.pointZ).toBe(350);
    expect(sFar.pointZ).toBeUndefined();

    // Llamada directa a autoSnapSupportsToStructure devuelve 2 ajustes
    s1.pointZ = undefined;
    s2.pointZ = undefined;
    expect(autoSnapSupportsToStructure(usePipingStore.getState().graph, [], [slp1, slp2])).toBe(2);
    expect(s1.pointZ).toBe(350);
    expect(s2.pointZ).toBe(350);
    expect(sFar.pointZ).toBeUndefined();

    // 4) Compatibilidad de rackElevation con pipe_rack
    const rack = createEquipmentFromPreset('pipe_rack', 0, [0, 0, 0], 0);
    const graph = usePipingStore.getState().graph;
    const rackPipe = graph.addPipe(new THREE.Vector3(-1000, 0, 3400), new THREE.Vector3(1000, 0, 3400), pipeSpec, 2000);
    const rackMark = graph.addSupport(rackPipe.id, 1000, 'APOYO', 'SHOE');
    const hit = rackElevation(graph, rackMark, [rack]);
    expect(hit).not.toBeNull();
    expect(hit!.tag).toBe(rack.tag);
    expect(hit!.z).toBe(3000);
  });
});
