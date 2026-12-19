import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readFixtureText } from '../../../__tests__/fixtures';
import { PcfImporter } from '../PcfImporter';
import { PcfExporter } from '../../exporters/PcfExporter';
import { diffStates } from '../../field/changeLog';
import { usePipingStore } from '../../../store/usePipingStore';
import { useProjectStore } from '../../../store/useProjectStore';

const l01 = () => ({ name: 'L01.pcf', content: readFixtureText('pcf/acido', 'L01.pcf') });
const l02 = () => ({ name: 'L02.pcf', content: readFixtureText('pcf/acido', 'L02.pcf') });
const l03 = () => ({ name: 'L03.pcf', content: readFixtureText('pcf/acido', 'L03.pcf') });
const l01Hrl = () => ({ name: 'L01-HRL.pcf', content: readFixtureText('pcf/acido', 'L01-HRL.pcf') });

describe('Importación PCF por lote e integración', () => {
  beforeEach(() => {
    usePipingStore.getState().loadGraphState(null);
    useProjectStore.setState({
      projectId: 'prj-test',
      projectName: 'Proyecto Activo',
      sourceName: undefined,
      baseline: null,
      baselineAt: undefined,
      pendingPcfImport: null,
      isProjectsOpen: false
    });
  });

  it('carga varios archivos PCF juntos en un único grafo sin pisarse', () => {
    const f1 = l01();
    const f2 = l02();
    const f3 = l01Hrl();

    const c1 = PcfImporter.importFromPcf(f1.content).componentCount;
    const c2 = PcfImporter.importFromPcf(f2.content).componentCount;
    const c3 = PcfImporter.importFromPcf(f3.content).componentCount;

    const batch = PcfImporter.importBatch([f1, f2, f3]);
    expect(batch.importedFiles).toHaveLength(3);
    expect(batch.duplicateSkippedCount).toBe(0);
    expect(batch.totalComponentsAdded).toBe(c1 + c2 + c3);
    expect(batch.graph.components.size).toBe(c1 + c2 + c3);

    const lines = new Set(Array.from(batch.graph.components.values(), (c) => c.parameters.lineNumber));
    expect(lines).toEqual(new Set(['SKA-L01', 'SKA-L02', 'SKA-L01-HRL']));

    // Nombre sugerido tomado del PROJECT-IDENTIFIER común
    expect(PcfImporter.extractSuggestedProjectName([f1, f2, f3])).toBe('70730 SKIDS REGENERACION - SKID ACIDO');
  });

  it('exportByLine preserva la cabecera original de cada línea al combinar varios PCF', () => {
    const batch = PcfImporter.importBatch([l01(), l02(), l01Hrl()]);
    const exported = PcfExporter.exportByLine(batch.graph);

    expect(exported).toHaveLength(3);
    const outL01 = exported.find((e) => e.lineNumber === 'SKA-L01')!;
    const outHrl = exported.find((e) => e.lineNumber === 'SKA-L01-HRL')!;

    expect(outL01.content).toContain('ATTRIBUTE1 AGUA DEMI - CABEZAL HASTA TD-1041');
    expect(outL01.content).toContain('PIPING-SPEC AES-CS150-A53');
    expect(outHrl.content).toContain('ATTRIBUTE1 ACIDO DILUIDO 2,5-4% - TRAMO EBONITADO');
    expect(outHrl.content).toContain('PIPING-SPEC AES-CS150-HRL');
  });

  it('integra nuevas líneas sobre un proyecto con caño manual y mantiene baseline limpia', () => {
    const base = PcfImporter.importFromPcf(l01().content, null, 'CS150', { sourceName: 'L01.pcf' });
    const g = base.graph;
    g.activeLineNumber = '100-CS150-2"';
    const manualPipe = g.addPipe(new THREE.Vector3(0, 5000, 1000), new THREE.Vector3(2000, 5000, 1000), {
      pnpid: 99,
      partType: 'PIPE',
      specCode: 'CS150',
      shortDescription: 'Pipe 2"',
      nominalDiameter: 2,
      outerDiameter: 60.3,
      wallThickness: 3.91,
      schedule: 'SCH 40',
      endType: 'BW'
    });
    // Simular caño trazado a mano sin lineNumber propio
    manualPipe.parameters.lineNumber = undefined;

    const oldBaseline = g.serialize();
    const f2 = l02();
    const f3 = l03();
    const batch = PcfImporter.importBatch([f2, f3], { baseGraph: g });

    expect(batch.graph.components.get(manualPipe.id)?.parameters.lineNumber).toBe('100-CS150-2"');
    expect(batch.graph.components.size).toBe(
      g.components.size +
        PcfImporter.importFromPcf(f2.content).componentCount +
        PcfImporter.importFromPcf(f3.content).componentCount
    );

    const mergedBaseline = {
      ...oldBaseline,
      components: { ...oldBaseline.components, ...batch.addedState.components },
      joints: { ...oldBaseline.joints, ...batch.addedState.joints }
    };
    const changes = diffStates(mergedBaseline, batch.graph.serialize());
    // Ninguna pieza recién integrada de L02/L03 debe aparecer como "agregada en campo"
    expect(changes.filter((c) => c.kind === 'added')).toHaveLength(0);
  });

  it('omite duplicados exactos al re-integrar archivos que ya estaban en el proyecto', () => {
    const f1 = l01();
    const f2 = l02();
    const first = PcfImporter.importBatch([f1]);
    const second = PcfImporter.importBatch([f1, f2], { baseGraph: first.graph });

    expect(second.duplicateSkippedCount).toBe(first.totalComponentsAdded);
    expect(second.totalComponentsAdded).toBe(PcfImporter.importFromPcf(f2.content).componentCount);
    expect(second.graph.components.size).toBe(first.totalComponentsAdded + second.totalComponentsAdded);
  });

  it('useProjectStore.importFiles abre confirmación sin pisar el modelo hasta elegir', async () => {
    const f1 = l01();
    const f2 = l02();
    const c1 = PcfImporter.importFromPcf(f1.content).componentCount;
    const c2 = PcfImporter.importFromPcf(f2.content).componentCount;

    await useProjectStore.getState().importFiles([
      { name: f1.name, text: f1.content },
      { name: f2.name, text: f2.content }
    ]);

    const pending = useProjectStore.getState().pendingPcfImport;
    expect(pending).not.toBeNull();
    expect(pending?.files).toHaveLength(2);
    // Mientras no confirme, el modelo activo no fue pisado
    expect(usePipingStore.getState().graph.components.size).toBe(0);

    await useProjectStore.getState().confirmPendingPcfImport('new', 'Skid Acido Completo');
    expect(useProjectStore.getState().pendingPcfImport).toBeNull();
    expect(useProjectStore.getState().projectName).toBe('Skid Acido Completo');
    expect(usePipingStore.getState().graph.components.size).toBe(c1 + c2);

    // Ahora integrar L03 al proyecto recién creado
    const f3 = l03();
    const c3 = PcfImporter.importFromPcf(f3.content).componentCount;
    await useProjectStore.getState().importFiles([{ name: f3.name, text: f3.content }]);
    expect(useProjectStore.getState().pendingPcfImport?.lines[0].lineRef).toBe('SKA-L03');

    await useProjectStore.getState().confirmPendingPcfImport('integrate');
    expect(useProjectStore.getState().projectName).toBe('Skid Acido Completo');
    expect(usePipingStore.getState().graph.components.size).toBe(c1 + c2 + c3);
    expect(usePipingStore.getState().canUndo).toBe(true);
  });
});
