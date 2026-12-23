import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { buildOrthoSheets } from '../orthoSheet';
import { buildIsoSheets } from '../isoSheet';
import { sheetsToDxf } from '../dxfWriter';
import { Sheet } from '../sheet';
import { countOverlaps } from './overlapAudit';
import { createStructureFromPreset } from '../../structure/structureCatalog';
import { createEquipmentFromPreset } from '../../equipment/equipmentCatalog';
import { useOrthoViewsStore } from '../../../store/useOrthoViewsStore';
import { useEquipmentStore } from '../../../store/useEquipmentStore';
import { useStructureStore } from '../../../store/useStructureStore';
import { usePipingStore } from '../../../store/usePipingStore';
import { loadSpec } from '../../../__tests__/fixtures';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const texts = (s: Sheet, layer?: string) =>
  s.prims.flatMap((p) => (p.k === 'text' && (!layer || p.layer === layer) ? [p.s] : []));

describe('Etapa 3: Cubo Ortho, ortos avanzados (unifilar/BOP/DXF) y mejoras ISO EPC', () => {
  beforeEach(() => {
    useOrthoViewsStore.getState().clearAll();
    useEquipmentStore.getState().clearAll();
    useStructureStore.getState().clearAll();
  });

  it('ortogonales: estilos double/single/mixed, escala fija 1:50 y tabla ESTRUCTURAS', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = new PipingGraph('AES-CS150-A53', 4);
    const p4 = spec.findPipe(4)!;
    const p2 = spec.findPipe(2)!;
    g.addPipe(v(0, 0, 1000), v(3000, 0, 1000), p4);
    g.addPipe(v(0, 1200, 1000), v(3000, 1200, 1000), p2);

    const col = createStructureFromPreset('column', 0, { tag: 'COL-101', position: [0, 0, 200] });
    const beam = createStructureFromPreset('beam', 0, { tag: 'BM-101', position: [1500, 0, 3000] });

    const [dbl] = buildOrthoSheets(g, { views: ['ALZADO'], pipeStyle: 'double', structures: [col, beam] });
    const [sgl] = buildOrthoSheets(g, { views: ['ALZADO'], pipeStyle: 'single', structures: [col, beam] });
    const [mix] = buildOrthoSheets(g, { views: ['ALZADO'], pipeStyle: 'mixed', fixedScale: 50, structures: [col, beam] });

    const pipePolys = (s: Sheet) => s.prims.filter((p) => p.k === 'poly' && p.layer === 'PIPE');
    // En double cada caño genera polígono cerrado (contorno); en single son líneas abiertas al eje
    expect(pipePolys(dbl).every((p) => p.k === 'poly' && p.closed)).toBe(true);
    expect(pipePolys(sgl).every((p) => p.k === 'poly' && !p.closed)).toBe(true);
    // En mixed (≤2" unifilar, >2" doble línea) conviven trazos abiertos y cerrados
    expect(pipePolys(mix).some((p) => p.k === 'poly' && !p.closed)).toBe(true);
    expect(pipePolys(mix).some((p) => p.k === 'poly' && p.closed)).toBe(true);

    // Escala fija 1:50 aplicada y tabla ESTRUCTURAS presente
    expect(texts(mix)).toContain('1:50');
    expect(texts(mix)).toContain('ESTRUCTURAS');
    expect(texts(mix)).toContain('COL-101');
    expect(texts(mix)).toContain('BM-101');
  });

  it('ortogonales: cotas BOP EL. (fondo de caño) en PLANTA y ALZADO sin solapamiento de texto', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = new PipingGraph('AES-CS150-A53', 4);
    g.activeLineNumber = 'L-BOP';
    const p4 = spec.findPipe(4)!; // OD 114.3 -> BOP = 1000 - 57.15 = 943
    g.routeTurnWithElbow(v(0, 0, 1000), v(3000, 0, 1000), v(3000, 0, 2600), p4, spec.findElbow(4, 90)!);

    const [sheet] = buildOrthoSheets(g, { views: ['PLANTA', 'ALZADO'], showBop: true });
    const allTexts = texts(sheet);
    expect(allTexts.some((t) => t.includes('BOP EL. +943'))).toBe(true);
    expect(countOverlaps(sheet, 110).onText).toBe(0);
  });

  it('useOrthoViewsStore CRUD y Cubo Ortho en usePipingStore (equipos y estructuras)', async () => {
    await usePipingStore.getState().resetGraph();
    const st = useStructureStore.getState().addStructure('column', { tag: 'COL-201', position: [1000, 2000, 0], heightMm: 3000 });
    useStructureStore.getState().setSelectedStructureId(st.id);
    usePipingStore.getState().setSectionAround(500);
    const box = usePipingStore.getState().sectionBox;
    expect(box).not.toBeNull();
    expect(box!.min[0]).toBeLessThan(1000);
    expect(box!.max[0]).toBeGreaterThan(1000);
    expect(box!.max[2]).toBeGreaterThanOrEqual(3500);

    // También incluye equipo seleccionado
    useStructureStore.getState().setSelectedStructureId(null);
    const eq = useEquipmentStore.getState().addEquipment('vertical_tank', [5000, 0, 0]);
    useEquipmentStore.getState().setSelectedEquipmentId(eq.id);
    usePipingStore.getState().setSectionAround(300);
    expect(usePipingStore.getState().sectionBox!.max[0]).toBeGreaterThan(5500);

    const ovStore = useOrthoViewsStore.getState();
    const saved = ovStore.saveOrthoView({
      name: 'Zona Rack',
      views: ['PLANTA', 'ALZADO'],
      separate: false,
      box,
      cuts: { PLANTA: 2500 },
      pipeStyle: 'mixed',
      showBop: true,
      fixedScale: 50
    });
    expect(useOrthoViewsStore.getState().items).toHaveLength(1);
    expect(useOrthoViewsStore.getState().activePresetId).toBe(saved.id);

    useOrthoViewsStore.getState().updateOrthoView(saved.id, { name: 'Zona Rack Rev B', fixedScale: 25 });
    expect(useOrthoViewsStore.getState().items[0].name).toBe('Zona Rack Rev B');
    expect(useOrthoViewsStore.getState().items[0].fixedScale).toBe(25);

    usePipingStore.getState().setSectionBox(null);
    expect(usePipingStore.getState().sectionBox).toBeNull();
    usePipingStore.getState().setSectionBox(box, saved.name);
    expect(usePipingStore.getState().sectionBox).toEqual(box);

    useOrthoViewsStore.getState().removeOrthoView(saved.id);
    expect(useOrthoViewsStore.getState().items).toHaveLength(0);
    expect(useOrthoViewsStore.getState().activePresetId).toBeNull();

    // Preservar sin uso accidental: verificar equipo de referencia para lint
    expect(createEquipmentFromPreset('vertical_tank', 0).tag).toBe('TK-101');
  });

  it('sheetsToDxf exporta DXF AC1009 multi-hoja en mm con 13 capas y sin MASK', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = new PipingGraph('AES-CS150-A53', 4);
    const p4 = spec.findPipe(4)!;
    const p1 = g.addPipe(v(0, 0, 0), v(2000, 0, 0), p4);
    const baseline = g.serialize();
    g.addPipe(p1.ports[1].position.clone(), v(2000, 1200, 0), p4);

    const ortho = buildOrthoSheets(g, { views: ['PLANTA', 'ALZADO'], separate: true });
    const iso = buildIsoSheets(g, { spoolIds: [], baseline, revision: 'A' });
    const dxf = sheetsToDxf([...ortho, ...iso]);

    expect(dxf).toContain('AC1009');
    expect(dxf).toContain('$INSUNITS');
    expect(dxf).toContain('\n70\n4\n');
    for (const layer of ['FRAME', 'PIPE', 'SYMBOL', 'DIM', 'TEXT', 'WELD', 'FIELD', 'SUPPORT', 'HATCH', 'TABLE', 'TABLE_TEXT', 'FADED', 'REVISION']) {
      expect(dxf).toContain(`\n${layer}\n`);
    }
    expect(dxf).not.toContain('\nMASK\n');
    expect(dxf).toContain('EOF');
  });

  it('isométrico EPC: prisma skew 3D con dE/dN/dEL, TABLA DE SOPORTES y nubes de revisión vs baseline', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = new PipingGraph('AES-CS150-A53', 4);
    g.activeLineNumber = 'L-EPC';
    const p4 = spec.findPipe(4)!;

    // Línea base: tramo horizontal de 2500 mm con soporte apoyado en EL +3000
    const main = g.addPipe(v(0, 0, 3300), v(2500, 0, 3300), p4);
    const sup = g.addSupport(main.id, 1200, 'APOYO', 'SHOE');
    sup.tag = 'PS-101';
    sup.pointZ = 3000;
    const baseline = g.serialize();

    // Cambio posterior a baseline: agregar tramo inclinado 3D (skew)
    g.addPipe(v(2500, 0, 3300), v(3400, 700, 3900), p4);

    const [sheet] = buildIsoSheets(g, {
      spoolIds: [],
      baseline,
      revision: 'A',
      showRevisionClouds: true
    });

    const allTexts = texts(sheet);
    // Etiquetas de catetos del prisma 3D skew
    expect(allTexts.some((t) => t === 'dE 900')).toBe(true);
    expect(allTexts.some((t) => t === 'dN 700')).toBe(true);
    expect(allTexts.some((t) => t === 'dEL +600')).toBe(true);
    expect(sheet.prims.some((p) => p.layer === 'HATCH')).toBe(true);

    // Tabla de soportes con cota de apoyo +3000
    expect(allTexts).toContain('TABLA DE SOPORTES');
    expect(allTexts).toContain('PS-101');
    expect(allTexts).toContain('+3000');

    // Nubes y triángulo de revisión en capa REVISION
    const revPrims = sheet.prims.filter((p) => p.layer === 'REVISION');
    expect(revPrims.length).toBeGreaterThanOrEqual(2);
    expect(texts(sheet, 'REVISION')).toContain('A');
    expect(countOverlaps(sheet, 148).onText).toBe(0);
  });
});
