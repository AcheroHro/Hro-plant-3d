import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildIsoSheets } from '../../drawings/isoSheet';
import { spoolUrl } from '../../drawings/qrSymbol';
import { Sheet } from '../../drawings/sheet';
import { buildXlsx } from '../../export/xlsx';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { applyWeldPatch, matchWelds } from '../../welds/weldLog';
import { usePipingStore } from '../../../store/usePipingStore';
import { useProjectStore } from '../../../store/useProjectStore';
import { useUiConfigStore } from '../../../store/useUiConfigStore';
import { deviceOrientationToCameraAngles } from '../arOrientation';
import {
  applySpoolQaPatch,
  computeQaSummary,
  decodeQrFromRgba,
  parseSpoolQrPayload,
  QA_STAGE_ORDER,
  QA_STAGE_WEIGHT,
  resolveSpoolQa,
  spoolCentroid,
  spoolQaSheet,
  SpoolQaRecord
} from '../spoolQa';

const PX = 8;

/** Rasteriza los módulos cuadrados del QR dibujado en la hoja para probar la lectura real con jsQR */
function rasterizeSheetQr(sheet: Sheet): { data: Uint8ClampedArray; w: number; h: number } | null {
  const w = Math.ceil(sheet.width * PX);
  const h = Math.ceil(sheet.height * PX);
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  let cells = 0;
  for (const p of sheet.prims) {
    if (p.k !== 'poly' || !p.fill || p.layer !== 'TEXT' || p.pts.length !== 4) continue;
    cells++;
    const xs = p.pts.map((q) => q[0] * PX);
    const ys = p.pts.map((q) => h - q[1] * PX);
    for (let y = Math.round(Math.min(...ys)); y < Math.round(Math.max(...ys)); y++) {
      for (let x = Math.round(Math.min(...xs)); x < Math.round(Math.max(...xs)); x++) {
        data.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
      }
    }
  }
  return cells ? { data, w, h } : null;
}

describe('Etapa 4: QR, QA/QC por spool y modo AR', () => {
  const initialProject = useProjectStore.getState();
  const initialPiping = usePipingStore.getState();
  const initialUi = useUiConfigStore.getState();

  beforeEach(() => {
    useProjectStore.setState({
      projectId: null,
      spoolQa: [],
      weldLog: [],
      qaView: false,
      fieldView: false,
      isQrScannerOpen: false
    });
    usePipingStore.setState({
      spoolView: false
    });
    useUiConfigStore.setState({
      cameraProjection: 'perspective',
      arMode: false,
      arOpacity: 0.82,
      arShowGrid: false,
      arLocked: false,
      arGyroEnabled: false
    });
  });

  afterEach(() => {
    useProjectStore.setState({
      projectId: initialProject.projectId,
      spoolQa: initialProject.spoolQa,
      weldLog: initialProject.weldLog,
      qaView: initialProject.qaView,
      fieldView: initialProject.fieldView,
      isQrScannerOpen: initialProject.isQrScannerOpen,
      statusMessage: undefined
    } as Partial<ReturnType<typeof useProjectStore.getState>>);
    usePipingStore.setState({
      graph: initialPiping.graph,
      spoolView: initialPiping.spoolView,
      version: initialPiping.version,
      statusMessage: initialPiping.statusMessage
    });
    useUiConfigStore.setState({
      cameraProjection: initialUi.cameraProjection,
      arMode: initialUi.arMode,
      arOpacity: initialUi.arOpacity,
      arShowGrid: initialUi.arShowGrid,
      arLocked: initialUi.arLocked,
      arGyroEnabled: initialUi.arGyroEnabled
    });
  });

  it('decodifica el QR real de una hoja de spool y resuelve todos los formatos de payload', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const { graph } = PcfImporter.importBatch(
      [{ name: 'L01.pcf', content: readFixtureText('pcf/acido', 'L01.pcf') }],
      { specReader: spec, activeSpec: 'AES-CS150-A53' }
    );
    const res = computeSpools(graph);
    const knownIds = res.spools.map((s) => s.id);
    const sheets = buildIsoSheets(graph, { qrOrigin: 'https://achero.app', paper: 'A4' });
    const spoolSheet = sheets.find((s) => /SP\d+/.test(s.name));
    expect(spoolSheet).toBeDefined();

    const img = rasterizeSheetQr(spoolSheet!);
    expect(img).not.toBeNull();
    const decoded = decodeQrFromRgba(img!.data, img!.w, img!.h);
    expect(decoded).toMatch(/^https:\/\/achero\.app\/\?spool=/);

    const parsed = parseSpoolQrPayload(decoded!, knownIds);
    expect(parsed).not.toBeNull();
    expect(knownIds).toContain(parsed);

    const quotedUrl = spoolUrl('https://achero.app/', '2" AC-01/A-SP01');
    expect(parseSpoolQrPayload(quotedUrl)).toBe('2" AC-01/A-SP01');
    expect(parseSpoolQrPayload('achero://spool/L01-SP01')).toBe('L01-SP01');
    expect(parseSpoolQrPayload('{"spool":"SP01"}', ['L01-SP01', 'L01-SP02'])).toBe('L01-SP01');
    expect(parseSpoolQrPayload('SP01', ['L01-SP01', 'L01-SP02'])).toBe('L01-SP01');
    expect(parseSpoolQrPayload('LINEA-99-SP04')).toBe('LINEA-99-SP04');
    expect(parseSpoolQrPayload('hola mundo')).toBeNull();
  });

  it('infiere QA desde weldLog, calcula porcentajes, preserva centroide, exporta XLSX y respeta exclusividad 3D', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const { graph } = PcfImporter.importBatch(
      [{ name: 'L01.pcf', content: readFixtureText('pcf/acido', 'L01.pcf') }],
      { specReader: spec, activeSpec: 'AES-CS150-A53' }
    );
    const res = computeSpools(graph);
    expect(res.spools.length).toBeGreaterThan(0);

    // 1) Sin registros: todo PENDIENTE (0 %)
    const emptyResolved = resolveSpoolQa(graph, res, [], []);
    expect(computeQaSummary(res, emptyResolved).percent).toBe(0);
    for (const sp of res.spools) {
      expect(emptyResolved.get(sp.id)?.stage).toBe('PENDIENTE');
    }

    // 2) Inferencia desde weldLog (SOLDADO -> RX)
    const targetSpool = res.spools.find((s) => s.shopWelds.length > 0)!;
    expect(targetSpool).toBeDefined();
    const weldKeySet = new Set(targetSpool.shopWelds.map((w) => w.jointId ?? `olet:${w.componentIds[0]}`));
    const shopRows = matchWelds(res, []).rows.filter((r) => weldKeySet.has(r.key));
    expect(shopRows.length).toBe(targetSpool.shopWelds.length);

    const weldedLog = applyWeldPatch([], shopRows, { welder: 'W-01', date: '2026-12-22' });
    const weldedResolved = resolveSpoolQa(graph, res, [], weldedLog);
    expect(weldedResolved.get(targetSpool.id)?.stage).toBe('SOLDADO');
    expect(weldedResolved.get(targetSpool.id)?.autoFromWelds).toBe(true);

    const rxLog = applyWeldPatch(weldedLog, matchWelds(res, weldedLog).rows.filter((r) => weldKeySet.has(r.key)), {
      visual: 'OK',
      ndtMethod: 'RT',
      ndtResult: 'OK'
    });
    const rxResolved = resolveSpoolQa(graph, res, [], rxLog);
    expect(rxResolved.get(targetSpool.id)?.stage).toBe('RX');
    expect(rxResolved.get(targetSpool.id)?.autoFromWelds).toBe(true);

    // 3) Progresión manual ponderada (0% -> 25% -> 55% -> 80% -> 100%)
    const allIds = res.spools.map((s) => s.id);
    let recs: SpoolQaRecord[] = [];
    for (const stage of QA_STAGE_ORDER) {
      recs = applySpoolQaPatch(graph, res, recs, allIds, stage, { inspector: 'QA-1' });
      const resolved = resolveSpoolQa(graph, res, recs, []);
      expect(computeQaSummary(res, resolved).percent).toBe(Math.round(QA_STAGE_WEIGHT[stage] * 100));
    }

    // 4) Preservación por centroide (<= 60 mm) al cambiar el ID del spool
    const center = spoolCentroid(graph, targetSpool)!;
    expect(center).toBeDefined();
    const renamedRecords: SpoolQaRecord[] = [
      {
        spoolId: 'OLD-RENAMED-SP99',
        stage: 'MONTADO',
        center: [center[0] + 15, center[1] - 10, center[2] + 5],
        inspector: 'Inspector Obra',
        updatedAt: Date.now()
      }
    ];
    const resolvedByCenter = resolveSpoolQa(graph, res, renamedRecords, []);
    expect(resolvedByCenter.get(targetSpool.id)?.stage).toBe('MONTADO');
    expect(resolvedByCenter.get(targetSpool.id)?.autoFromWelds).toBe(false);

    // 5) Exportación XLSX no vacía
    const xlsxSheets = spoolQaSheet(res, resolvedByCenter);
    expect(xlsxSheets[0].rows.length).toBe(res.spools.length);
    const xlsxBytes = buildXlsx(xlsxSheets);
    expect(xlsxBytes.byteLength).toBeGreaterThan(100);

    // 6) Exclusividad mutua en stores y setSpoolQaStage
    usePipingStore.setState({ graph, spoolView: true });
    useProjectStore.setState({ fieldView: true, qaView: false });

    useProjectStore.getState().toggleQaView(true);
    expect(useProjectStore.getState().qaView).toBe(true);
    expect(useProjectStore.getState().fieldView).toBe(false);
    expect(usePipingStore.getState().spoolView).toBe(false);

    await useProjectStore.getState().setSpoolQaStage(targetSpool.id, 'CORTADO', { inspector: 'Ana' });
    expect(useProjectStore.getState().spoolQa.some((r) => r.spoolId === targetSpool.id && r.stage === 'CORTADO')).toBe(true);

    useProjectStore.getState().toggleFieldView();
    expect(useProjectStore.getState().fieldView).toBe(true);
    expect(useProjectStore.getState().qaView).toBe(false);

    useProjectStore.getState().toggleQaView(true);
    expect(useProjectStore.getState().qaView).toBe(true);
    usePipingStore.getState().toggleSpoolView();
    expect(usePipingStore.getState().spoolView).toBe(true);
    expect(useProjectStore.getState().qaView).toBe(false);
  });

  it('convierte orientación de dispositivo a ángulos Z-up sin bloqueo cardánico y gestiona estado AR', () => {
    // Plano boca arriba sobre mesa: offset apunta arriba (+Z) => polar ≈ 0.06
    const flat = deviceOrientationToCameraAngles(0, 0, 0);
    expect(flat.polar).toBeCloseTo(0.06, 2);

    // Vertical mirando al Norte (+Y): cámara queda al Sur (-Y) => azimuth ≈ -π/2, polar ≈ π/2
    const north = deviceOrientationToCameraAngles(0, 90, 0);
    expect(north.polar).toBeCloseTo(Math.PI / 2, 2);
    expect(north.azimuth).toBeCloseTo(-Math.PI / 2, 2);

    // Giro de rumbo alpha = 90° => cambia azimuth en +π/2 manteniendo polar ≈ π/2
    const yaw = deviceOrientationToCameraAngles(90, 90, 0);
    expect(yaw.polar).toBeCloseTo(Math.PI / 2, 2);
    expect(yaw.azimuth).toBeCloseTo(0, 2);

    // Inclinado hacia arriba (beta = 120°) => polar > π/2
    const up = deviceOrientationToCameraAngles(0, 120, 0);
    expect(up.polar).toBeGreaterThan(Math.PI / 2);

    // Modo apaisado (90°) + offset de acimut: valores finitos y normalizados en [-π, π]
    const landscape = deviceOrientationToCameraAngles(45, 90, 15, 90, Math.PI * 1.4);
    expect(Number.isFinite(landscape.azimuth)).toBe(true);
    expect(Number.isFinite(landscape.polar)).toBe(true);
    expect(landscape.azimuth).toBeGreaterThanOrEqual(-Math.PI);
    expect(landscape.azimuth).toBeLessThanOrEqual(Math.PI);

    // Estado AR en useUiConfigStore
    useUiConfigStore.setState({ cameraProjection: 'orthographic', arMode: false, arLocked: false, arGyroEnabled: false });
    useUiConfigStore.getState().setArMode(true);
    expect(useUiConfigStore.getState().arMode).toBe(true);
    expect(useUiConfigStore.getState().cameraProjection).toBe('perspective');

    useUiConfigStore.getState().setArOpacity(0.1);
    expect(useUiConfigStore.getState().arOpacity).toBe(0.25);
    useUiConfigStore.getState().setArOpacity(2);
    expect(useUiConfigStore.getState().arOpacity).toBe(1);

    useUiConfigStore.getState().toggleArLocked();
    expect(useUiConfigStore.getState().arLocked).toBe(true);
    useUiConfigStore.getState().setArGyroEnabled(true);
    expect(useUiConfigStore.getState().arGyroEnabled).toBe(true);

    useUiConfigStore.getState().setArMode(false);
    expect(useUiConfigStore.getState().arMode).toBe(false);
    expect(useUiConfigStore.getState().arLocked).toBe(false);
    expect(useUiConfigStore.getState().arGyroEnabled).toBe(false);
  });
});
