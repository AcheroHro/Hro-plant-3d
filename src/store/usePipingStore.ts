import { create } from 'zustand';
import * as THREE from 'three';
import { PipingGraph, isFaceEnd, SupportPatch } from '../core/graph/PipingGraph';
import { resizeRun } from '../core/graph/resizeRun';
import { SpecDatabaseReader } from '../core/specs/SpecDatabaseReader';
import { PartCategory } from '../core/specs/catalogTypes';
import { valveKindFrom } from '../core/specs/valveKind';
import { aPiece, pieceName, pieceNameLower } from '../core/pieceNames';
import {
  LoadedSpec,
  loadBundledSpec,
  loadCachedSpec,
  loadInstrumentSpecs,
  loadPreferredFamilies,
  loadSpecByName,
  loadSpecFromFiles,
  savePreferredFamilies
} from '../core/specs/specLoader';
import { advanceAlong, fittingCenter, legReference } from '../core/graph/fittingCenter';
import { DEFAULT_SPEC } from '../core/specs/builtInSpecs';
import { instrumentProblem, instrumentSources, mountableInstruments } from '../core/specs/instruments';
import { saveGraphToIndexedDb, loadActiveProject, getActiveProjectId, ProjectRecord } from '../persistence/indexedDbStorage';
import { detectPipingCollisions } from '../viewport/collision/collisionDetector';
import { obstacleClashes } from '../core/validation/obstacleClash';
import { calculateElbowPlacement } from '../core/math/elbowSolver';
import { SerializedGraphState, FieldWeldKind, Component, ComponentType, NippleEndFinish, NozzleConnectionInfo, Port, SpecFitting, SupportMark } from '../types/piping';
import { PcfBatchImportResult, PcfImporter } from '../core/importers/PcfImporter';
import { moveSupportTo } from '../core/graph/supportDimensions';
import { SUPPORT_SHAPES, supportLabel } from '../core/supports/supportTypes';
import { autoSnapSupportsToStructure, findStructuralSupportTarget, numberSupports, placeSupport, reattachSupport, releaseSupportPoint, repeatSupport, setSupportPoint, shapeName, SupportTemplate } from '../core/supports/supportEdit';
import { applyElevation, planElevation } from '../core/graph/elevation';
import { RoutePlan, planConnectionRoutes } from '../core/routing/connectRoutes';
import { applySlope, centerlineForElevation, deflect, elbowForBend, planOffset, trimmedTakeOff } from '../core/routing/routeMath';
import { EquipmentRecord, equipmentWorldBounds } from '../core/equipment/equipmentCatalog';
import { StructuralElement, structureWorldBounds } from '../core/structure/structureCatalog';
import { registerEquipmentSync, useEquipmentStore } from './useEquipmentStore';
import { registerStructureSync, useStructureStore } from './useStructureStore';

/** Barra comercial: al seguir derecho, el caño se estira hasta este largo antes de agregar otro */
const STOCK_PIPE_MM = 6000;
/** Número con que arranca un modelo: mientras el usuario no ponga el suyo, lo trazado no es de una línea */
const DEFAULT_LINE = '100-CS150-2"';
/** Un caño más corto no se puede cortar */
const MIN_PIPE_MM = 10;

const missingSpec = (wanted: string, current: string) =>
  ` ⚠ El proyecto usa la spec ${wanted}, que no está en este equipo: cargala antes de seguir trazando. Está activa ${current}.`;

/** Choques entre piezas y contra equipos y estructuras */
function detectClashes(graph: PipingGraph): { collidingComponentIds: Set<string> } {
  const { collidingComponentIds } = detectPipingCollisions(graph);
  for (const id of obstacleClashes(graph, useEquipmentStore.getState().items, useStructureStore.getState().items).keys()) collidingComponentIds.add(id);
  return { collidingComponentIds };
}

/** Un paso del historial: piezas, equipos y estructuras juntos (sin los que todavía no se cargaron) */
interface HistoryStep {
  graph: SerializedGraphState;
  equipment?: EquipmentRecord[];
  structures?: StructuralElement[];
}

export type CameraMode = 'INSPECT_MODE' | 'ROUTE_MODE';

export interface ConnectTargetNozzle {
  equipmentId: string;
  equipmentTag: string;
  nozzleId: string;
  nozzleTag: string;
  nominalDiameter: number;
  pressureClass?: string;
  position: [number, number, number];
  direction: [number, number, number];
}

/** Qué se muestra cuando se aísla: una línea por su número, o un tramo conectado */
export type Isolation = { kind: 'line'; line: string } | { kind: 'run'; ids: string[] };

/** Caja de corte del modelo, en mm */
export interface SectionBox {
  min: [number, number, number];
  max: [number, number, number];
}

/** Número de línea de una pieza: el suyo o, si no tiene, el de la línea activa */
export interface LiftMark {
  position: THREE.Vector3;
  title: string;
  lines: string[];
}

export function lineOf(graph: PipingGraph, comp: { parameters: { lineNumber?: string } }): string {
  return comp.parameters.lineNumber || graph.activeLineNumber || '';
}

/** Piezas visibles con el aislamiento actual y las líneas ocultas; null = se ve todo */
export function isolatedIds(
  graph: PipingGraph,
  isolation: Isolation | null,
  hiddenLines?: ReadonlySet<string> | null
): Set<string> | null {
  const hasHidden = Boolean(hiddenLines && hiddenLines.size > 0);
  if (!isolation && !hasHidden) return null;
  let base: Set<string> | null = null;
  if (isolation) {
    if (isolation.kind === 'run') {
      base = new Set(isolation.ids);
    } else {
      base = new Set<string>();
      for (const comp of graph.components.values()) if (lineOf(graph, comp) === isolation.line) base.add(comp.id);
    }
  }
  if (!hasHidden) return base;
  const ids = new Set<string>();
  for (const comp of graph.components.values()) {
    if (base && !base.has(comp.id)) continue;
    if (hiddenLines!.has(lineOf(graph, comp))) continue;
    ids.add(comp.id);
  }
  return ids;
}

export interface PieceMenuState {
  x: number;
  y: number;
  componentId: string;
  /** En caños: distancia del punto tocado al inicio del caño (mm) */
  offsetMm?: number;
  /** Abrir ya desplegada una opción (desde la barra de abajo del teléfono) */
  section?: 'branch' | 'support' | 'size';
}

export interface PipingState {
  graph: PipingGraph;
  specReader: SpecDatabaseReader | null;
  cameraMode: CameraMode;
  activeDirection: THREE.Vector3;
  nominalDiameter: number;
  schedule: string;
  specCode: string;
  lineNumber: string;
  numpadValue: string;
  selectedPortId: string | null;
  selectedComponentId: string | null;
  snappedPortId: string | null;
  collidingComponentIds: Set<string>;
  statusMessage: string;
  isBomOpen: boolean;
  isExportOpen: boolean;
  isToolPaletteOpen: boolean;
  canUndo: boolean;
  canRedo: boolean;
  version: number;
  triggerFrameAll: number;
  /** Pedido de encuadrar una pieza (la lista de avisos); seq cambia en cada pedido */
  focusRequest: { id: string; seq: number; ids?: string[]; points?: THREE.Vector3[] } | null;
  cameraViewPreset: { azimuth: number; polar: number; seq: number } | null;
  /** Familia de Plant fijada por el usuario para cada tipo de pieza (PartFamilyId) */
  preferredFamilies: Record<string, string>;
  /** Avisos de la última carga de spec */
  specNotes: string[];
  /** Specs de instrumentos integradas: se ofrecen con cualquier spec de cañería */
  instrumentReaders: SpecDatabaseReader[];
  loadInstruments: () => Promise<void>;
  /** Colorear el modelo por spool */
  spoolView: boolean;
  isSpoolsOpen: boolean;
  /** Conectar a otra boca: esperando que se toque la boca de destino */
  connectPicking: boolean;
  connectTargetId: string | null;
  connectTargetNozzle: ConnectTargetNozzle | null;
  /** Recorridos posibles hasta la boca de destino; el elegido se ve en el modelo */
  connectRoutes: RoutePlan[];
  connectIndex: number;
  /** Vista: solo se dibuja una línea o un tramo conectado */
  isolation: Isolation | null;
  /** Líneas ocultas manualmente desde el Gestor de Líneas (como capas) */
  hiddenLines: Set<string>;
  /** Medir: puntos tocados en el modelo (dos hacen una medida) */
  measureActive: boolean;
  measurePoints: THREE.Vector3[];
  /** Centro de gravedad marcado en el modelo, con los renglones de su cartel */
  liftMark: LiftMark | null;
  sectionBox: SectionBox | null;
  /** Giro libre: grados que se desvía la línea al tocar un eje; null = sale derecho por el eje */
  turnAngleDeg: number | null;
  /** Pendiente de los tramos horizontales en % (positiva sube, negativa baja; 0 = a nivel) */
  slopePct: number;
  /** Último eje tocado y la dirección que resultó (para resaltarlo aunque el trazado salga inclinado) */
  routeAxis: { axis: THREE.Vector3; result: THREE.Vector3 } | null;
  /** Menú de la pieza que se mantuvo apretada (posición en pantalla y punto tocado del caño) */
  pieceMenu: PieceMenuState | null;
  /** Selección múltiple: los toques suman o quitan piezas en vez de elegir una sola */
  multiMode: boolean;
  multiSelect: string[];

  // Acciones
  openPieceMenu: (menu: PieceMenuState) => void;
  closePieceMenu: () => void;
  /** Cambia el largo de un caño dejando quieto el extremo `anchor` */
  stretchPipe: (componentId: string, newLengthMm: number, anchor: 'start' | 'end') => void;
  /** Sustituye en el lugar el codo o la válvula elegidos por otra familia (y otro ángulo en codos) */
  substituteSelected: (familyId?: string, angle?: number) => void;
  /** Cambia a mano el cara a cara de la válvula elegida; sin valor vuelve al de la spec */
  setSelectedValveFaceToFace: (mm?: number) => void;
  /** Sube o baja la pieza elegida hasta la elevación de eje `z`: los caños verticales se estiran */
  setSelectedElevation: (z: number) => void;
  toggleMultiMode: (on?: boolean) => void;
  toggleMultiComponent: (componentId: string) => void;
  selectConnectedRun: () => void;
  deleteMulti: () => void;
  moveMulti: (delta: THREE.Vector3, copy: boolean) => void;
  startConnectPicking: () => void;
  pickConnectTarget: (portId: string) => void;
  pickConnectTargetNozzle: (target: ConnectTargetNozzle) => void;
  focusEquipment: (equipmentId: string) => void;
  focusStructure: (structureId: string) => void;
  autoSnapAllSupports: () => void;
  cycleConnectRoute: (delta: number) => void;
  confirmConnect: () => void;
  setTurnAngle: (deg: number | null) => void;
  isolateLine: (line: string) => void;
  /** Aísla todo lo que está conectado a una pieza */
  isolateRun: (componentId: string) => void;
  clearIsolation: () => void;
  /** Oculta o vuelve a mostrar una línea (como capas en Plant 3D) */
  toggleLineHidden: (line: string) => void;
  /** Vuelve a mostrar todas las líneas ocultas y quita el aislamiento */
  showAllLines: () => void;
  toggleMeasure: (on?: boolean) => void;
  addMeasurePoint: (point: THREE.Vector3) => void;
  /** Caja de corte alrededor de la pieza elegida (o de la boca activa, o de todo el modelo) */
  setSectionAround: (marginMm: number) => void;
  /** Fija directamente la caja del Cubo Ortho (o null para apagarla) */
  setSectionBox: (box: SectionBox | null, label?: string) => void;
  /** Corre una cara de la caja de corte */
  nudgeSection: (axis: 0 | 1 | 2, side: 'min' | 'max', deltaMm: number) => void;
  clearSection: () => void;
  setSlope: (pct: number) => void;
  /** Desvío simple o rodado: dos codos y un diagonal para correr la línea `offset` y seguir derecho */
  applyOffset: (offset: THREE.Vector3, angleDeg: number, tailMm?: number) => void;
  /** Prepara el tramo vertical para llegar a una elevación por eje, fondo (BOP) o lomo (TOP) */
  goToElevation: (target: number, ref: 'CL' | 'BOP' | 'TOP') => void;
  /** Derivación sobre un caño sin cortarlo: olet de la spec o injerto directo */
  addBranchOnPipe: (componentId: string, offsetMm: number, dir: THREE.Vector3, branchNd: number) => void;
  /** Colocando soportes: cada toque en un caño pone uno igual a la plantilla */
  supportPlacing: { template: SupportTemplate; count: number; lastId: string | null } | null;
  isSupportPickerOpen: boolean;
  startSupportPlacing: (template: SupportTemplate) => void;
  stopSupportPlacing: () => void;
  placeSupportOn: (componentId: string, offsetMm: number, template: SupportTemplate) => void;
  /** Repite el soporte a lo largo de su tramo recto */
  repeatSupport: (supportId: string, stepMm: number) => void;
  /** Fija el punto de apoyo a una elevación; null lo suelta */
  setSupportPoint: (supportId: string, z: number | null) => void;
  reattachSupport: (supportId: string) => void;
  numberSupports: () => void;
  focusSupport: (supportId: string) => void;
  removeSupport: (supportId: string) => void;
  /** Soporte elegido para editar (tipo y tag de Plant, altura, giro) */
  selectedSupportId: string | null;
  setSelectedSupportId: (supportId: string | null) => void;
  updateSupport: (
    supportId: string,
    patch: SupportPatch
  ) => void;
  /** Corre el soporte sobre su tramo para dejarlo a `mm` de lo que tiene del lado `side` */
  moveSupport: (supportId: string, side: 'back' | 'ahead', mm: number) => void;
  cancelConnect: () => void;
  /** Carga la spec y el proyecto activo; devuelve el proyecto abierto */
  initialize: () => Promise<ProjectRecord | null>;
  /** Reemplaza el modelo (al abrir otro proyecto): limpia deshacer y encuadra */
  loadGraphState: (state: SerializedGraphState | null, message?: string) => void;
  setCameraMode: (mode: CameraMode) => void;
  setCameraViewPreset: (preset: 'ISO' | 'TOP' | 'FRONT' | 'RIGHT') => void;
  setActiveDirection: (dir: THREE.Vector3) => void;
  setNominalDiameter: (nd: number) => void;
  /** Cambia la línea activa, la de los tramos nuevos: lo ya trazado queda con el número que tenía */
  setLineNumber: (tag: string) => void;
  /** Activa la spec de un proyecto; devuelve un aviso si no está en este equipo */
  ensureSpec: (specName: string | undefined) => Promise<string>;
  appendNumpadDigit: (digit: string) => void;
  backspaceNumpad: () => void;
  quickAddNumpad: (amount: number) => void;
  clearNumpad: () => void;
  setSelectedPortId: (portId: string | null) => void;
  setSelectedComponentId: (compId: string | null) => void;
  selectPortAndAlign: (portId: string) => void;
  cycleOpenPort: () => void;
  rotateSelectedComponent: (angleDeg?: number) => void;
  /** Da vuelta la pieza elegida: cara de la brida, sentido de la válvula o plano de la excéntrica */
  flipSelectedComponent: () => void;
  /** Cambia el diámetro de todo el tramo de la pieza elegida, sin mover los ejes */
  changeRunDiameter: (newNd: number) => void;
  /** Purga (hacia abajo), venteo o manómetro (hacia arriba) de un toque: olet + niple + válvula + cierre o manómetro */
  addDrainOrVent: (componentId: string, offsetMm: number, kind: 'purga' | 'venteo' | 'manometro') => void;
  /** Largo hasta alinear: esperando que se toque la boca o la pieza de referencia */
  alignPicking: boolean;
  startAlignPicking: () => void;
  pickAlignTarget: (point: THREE.Vector3) => void;
  /** Traza los tramos a 90° que llevan la boca activa hasta una coordenada del modelo */
  goToCoordinate: (target: THREE.Vector3) => void;
  updateSelectedPipeLength: (newLengthMm: number) => void;
  updatePipeEndFinishes: (componentId: string, endFinish1: NippleEndFinish, endFinish2: NippleEndFinish) => void;
  setFieldWeld: (jointId: string, kind: FieldWeldKind | null, allowanceMm?: number) => void;
  toggleSpoolView: () => void;
  toggleSpools: () => void;
  /** Cambia los datos de varias piezas en un solo paso de Deshacer */
  bulkUpdateMetadata: (changes: { id: string; metadata: { nippleTag?: string; lineNumber?: string; description?: string; weightKg?: number | null } }[]) => void;
  updateComponentMetadata: (
    componentId: string,
    metadata: { nippleTag?: string; lineNumber?: string; description?: string }
  ) => void;
  splitSelectedPipeWithFitting: (
    fittingType: 'TEE' | 'VALVE' | 'FLANGE' | 'INSTRUMENT',
    offsetMm?: number,
    branchDir?: THREE.Vector3
  ) => void;
  deleteSelectedComponent: () => void;
  setNumpadValue: (val: string) => void;
  setSnappedPortId: (portId: string | null) => void;
  /** Traza el tramo escrito. La medida es de centro a centro; con 'boca' se cuenta desde la boca (recorridos ya calculados) */
  applyRouting: (from?: 'centro' | 'boca') => void;
  /** Inicia un tramo de cañería directamente desde una boquilla de equipo */
  startFromNozzle: (position: THREE.Vector3, direction: THREE.Vector3, nominalDiameter: number, label: string, nozzleInfo?: NozzleConnectionInfo) => void;
  insertFitting: (
    type: ComponentType,
    options?: {
      angle?: number;
      branchDir?: THREE.Vector3;
      targetNd?: number;
      continueOnBranch?: boolean;
      /** Brida: armar la unión completa (brida + junta + brida) */
      pair?: boolean;
      /** Brida ciega */
      blind?: boolean;
      /** Familia de la spec elegida en la paleta */
      familyId?: string;
      /** Instrumento: spec de donde sale, si no es la activa */
      fromSpec?: string;
      eccentric?: boolean;
      /** Reducción excéntrica: lado de la generatriz recta */
      flat?: 'abajo' | 'arriba';
      /** Te reducida: diámetro del ramal */
      branchNd?: number;
    }
  ) => void;
  undo: () => void;
  redo: () => void;
  frameAll: () => void;
  /** Elige una pieza y lleva la cámara a ella, aunque estuviera oculta por un aislamiento o un corte */
  /** Encuadra un lugar del modelo sin elegir nada */
  focusPoints: (points: THREE.Vector3[]) => void;
  focusComponent: (compId: string, together?: string[]) => void;
  toggleBom: () => void;
  toggleExport: () => void;
  toggleToolPalette: () => void;
  resetGraph: () => Promise<void>;
  loadPspcFile: (buffer: ArrayBuffer, fileName: string) => Promise<void>;
  loadSpecFiles: (files: File[]) => Promise<void>;
  setPreferredFamily: (category: PartCategory, familyId: string | null) => void;
  loadBuiltInSpec: (specName: string) => Promise<void>;
  /** Importa uno o varios PCF juntos: reemplazando el modelo o integrándolos al proyecto activo */
  importPcfBatch: (files: { name: string; content: string }[], mode: 'replace' | 'integrate') => PcfBatchImportResult | null;
  /** Aplica al visor el resultado ya procesado de PcfImporter.importBatch (evita parsear dos veces) */
  applyPcfBatchResult: (batch: PcfBatchImportResult, mode: 'replace' | 'integrate') => void;
  /** Importa un PCF en el modelo; devuelve el estado importado (el guardado lo hace el proyecto) */
  importPcfFile: (content: string, fileName: string) => SerializedGraphState | null;
}

/** Mientras se arma un recorrido de conexión, los cambios de boca activa son parte de la operación */
let connectExecuting = false;

export const usePipingStore = create<PipingState>((set, get) => {
  // Historial de snapshots para Undo / Redo 100% fiable
  let undoSnapshots: HistoryStep[] = [];
  let redoSnapshots: HistoryStep[] = [];

  const historyStep = (): HistoryStep => {
    const eq = useEquipmentStore.getState();
    const st = useStructureStore.getState();
    return {
      graph: get().graph.serialize(),
      equipment: eq.loading ? undefined : eq.items,
      structures: st.loading ? undefined : st.items
    };
  };
  const applyHistoryStep = (step: HistoryStep) => {
    get().graph.deserialize(step.graph);
    if (step.equipment && step.equipment !== useEquipmentStore.getState().items) useEquipmentStore.getState().restore(step.equipment);
    if (step.structures && step.structures !== useStructureStore.getState().items) useStructureStore.getState().restore(step.structures);
    set({ lineNumber: get().graph.activeLineNumber });
    saveGraphToIndexedDb(get().graph.serialize());
  };

  // Varios toques seguidos en la misma medida (+100, +100…) son un solo paso
  let lastItemEdit: { key: string; at: number } | null = null;
  const beforeItemChange = (key?: string) => {
    const now = Date.now();
    if (!key || lastItemEdit?.key !== key || now - lastItemEdit.at > 1500) pushUndoSnapshot();
    lastItemEdit = key ? { key, at: now } : null;
  };
  registerEquipmentSync({ onBeforeChange: beforeItemChange });
  registerStructureSync({ onBeforeChange: beforeItemChange });

  /** Acciones en curso, una dentro de otra */
  let depth = 0;
  /** Se guardan 50 pasos. En medio de una acción no se recorta: los armados cuentan cuántos anotaron */
  const trimHistory = () => {
    if (depth === 0 && undoSnapshots.length > 50) undoSnapshots.splice(0, undoSnapshots.length - 50);
  };
  let lastPushed: HistoryStep | null = null;
  /** Primer paso anotado por la acción en curso */
  let firstPushed: HistoryStep | null = null;
  const pushUndoSnapshot = () => {
    lastItemEdit = null;
    lastPushed = historyStep();
    firstPushed ??= lastPushed;
    undoSnapshots.push(lastPushed);
    trimHistory();
    redoSnapshots = [];
    set({ canUndo: true, canRedo: false });
  };

  /**
   * Toda acción se hace entera o no se hace. Si anotó un paso de deshacer y al final no cambió nada
   * (la spec no tiene la pieza, un error a mitad de camino), el modelo, el deshacer y el rehacer
   * quedan como estaban. Un cambio terminado siempre sube `version`.
   */
  const wholeOrNothing =
    <A extends unknown[], R>(action: (...args: A) => R) =>
    (...args: A): R => {
      const before = { undo: [...undoSnapshots], redo: [...redoSnapshots], version: get().version, pushed: lastPushed, graph: get().graph };
      const settle = (failed: boolean) => {
        if (lastPushed === before.pushed) return;
        const kept = undoSnapshots.length > 0 && !before.undo.includes(undoSnapshots[undoSnapshots.length - 1]);
        if (!failed && kept && get().version !== before.version) return;
        // Hasta acá nadie más tocó el modelo: el primer paso anotado es como estaba al empezar
        const { graph } = before;
        const start = firstPushed!;
        if (get().graph === graph && JSON.stringify(graph.serialize()) !== JSON.stringify(start.graph)) {
          graph.deserialize(start.graph);
          saveGraphToIndexedDb(graph.serialize());
        }
        undoSnapshots = before.undo;
        redoSnapshots = before.redo;
        set({ canUndo: undoSnapshots.length > 0, canRedo: redoSnapshots.length > 0 });
      };
      const outerFirst = firstPushed;
      firstPushed = null;
      depth++;
      try {
        const result = action(...args);
        settle(false);
        return result;
      } catch (err) {
        settle(true);
        set({ statusMessage: `No se pudo hacer el cambio: ${(err as Error).message}` });
        throw err;
      } finally {
        depth--;
        trimHistory();
        firstPushed = outerFirst ?? firstPushed;
      }
    };

  /** Cambio de soportes con deshacer y guardado; si `change` falla, muestra por qué y no queda nada hecho */
  const editSupports = (change: (graph: PipingGraph) => string): boolean => {
    const { graph } = get();
    pushUndoSnapshot();
    try {
      const statusMessage = change(graph);
      saveGraphToIndexedDb(graph.serialize());
      set({ version: get().version + 1, statusMessage });
      return true;
    } catch (e) {
      undoSnapshots.pop();
      set({ canUndo: undoSnapshots.length > 0, statusMessage: (e as Error).message });
      return false;
    }
  };

  /** Codo para un giro de `bendDeg`: de catálogo si da, o recortado si la spec es para soldar a tope */
  const elbowForTurn = (
    nd: number,
    bendDeg: number,
    port?: Port | null
  ): { spec: SpecFitting; takeOff: number; trimmedFrom?: number } | { error: string } => {
    const { specReader, specCode } = get();
    if (!specReader) return { error: 'No hay spec cargada.' };
    const has45 = !!specReader.findElbow(nd, 45, specCode, findOpts(port));
    const choice = elbowForBend(bendDeg, has45);
    if (!choice) return { error: `Giro de ${bendDeg.toFixed(0)}°: un codo no gira más de 90°. Hacelo en dos tramos.` };
    const spec = specReader.findElbow(nd, choice.baseAngle, specCode, findOpts(port));
    if (!spec) return { error: `La spec no tiene codo de ${choice.baseAngle}° en ${formatSize(nd)}.` };
    const rad = THREE.MathUtils.degToRad(bendDeg);
    const catalogTakeOff = spec.takeOff || (spec.radius ? spec.radius * Math.tan(rad / 2) : 76.2);
    if (!choice.trimmed) return { spec, takeOff: catalogTakeOff };
    const end = spec.plantEndTypes?.[0];
    const buttWeld = end ? end.toUpperCase() === 'BV' : spec.endType === 'BW';
    if (!buttWeld) {
      return { error: `Giro de ${bendDeg.toFixed(1)}°: los codos de esta spec (${end || spec.endType}) no se pueden recortar. Usá 45° o 90°.` };
    }
    const radius = spec.radius || catalogTakeOff / Math.tan(THREE.MathUtils.degToRad(choice.baseAngle) / 2);
    return { spec, takeOff: trimmedTakeOff(radius, bendDeg), trimmedFrom: choice.baseAngle };
  };

  /** Dirección de trazado que resulta de tocar un eje, según el giro libre y la pendiente activos */
  const routeDirectionFor = (axis: THREE.Vector3): THREE.Vector3 => {
    const { graph, selectedPortId, turnAngleDeg, slopePct } = get();
    const port = selectedPortId ? graph.ports.get(selectedPortId) : null;
    const a = axis.clone().normalize();
    if (turnAngleDeg !== null && port && !port.connectedJointId) return deflect(port.direction, a, turnAngleDeg);
    return applySlope(a, slopePct);
  };

  /**
   * Traza varios tramos seguidos como un solo paso de deshacer. Si uno falla deja el modelo como estaba
   * y devuelve el motivo; si sale bien devuelve null.
   */
  const traceLegs = (legs: { dir: THREE.Vector3; length: number }[]): string | null => {
    const undoBefore = undoSnapshots.length;
    const keepNumpad = get().numpadValue;
    connectExecuting = true;
    try {
      for (const leg of legs) {
        // La versión cambia solo si el tramo se trazó (la boca activa puede ser la misma si el caño se estiró)
        const before = get().version;
        set({ activeDirection: leg.dir.clone(), numpadValue: String(Math.round(leg.length * 100) / 100) });
        get().applyRouting('boca');
        if (get().version === before) {
          const why = get().statusMessage;
          if (undoSnapshots.length > undoBefore) {
            undoSnapshots.length = undoBefore + 1;
            get().undo();
            redoSnapshots.pop();
          }
          set({ numpadValue: keepNumpad, canRedo: redoSnapshots.length > 0 });
          return why;
        }
      }
      undoSnapshots.length = undoBefore + 1;
      set({ numpadValue: keepNumpad });
      return null;
    } finally {
      connectExecuting = false;
    }
  };

  /** Opciones de selección según el puerto donde se conecta (extremo y clase de Plant) */
  const findOpts = (port?: Port | null) => ({
    connectToEndType: port?.plantEndType,
    pressureClass: port?.pressureClass
  });

  const formatSize = (nd: number) => get().specReader?.catalog.sizeLabel(nd) ?? `${nd}"`;

  /** Dirección dicha en palabras: "hacia +X" o "en diagonal" */
  const dirName = (d: THREE.Vector3) => {
    const n = d.clone().normalize();
    const i = [0, 1, 2].find((k) => Math.abs(n.getComponent(k)) > 0.99);
    return i === undefined ? 'en diagonal' : `hacia ${n.getComponent(i) > 0 ? '+' : '−'}${'XYZ'[i]}`;
  };

  /**
   * Reducciones de la spec para pasar de un diámetro a otro: la directa o, si no existe, dos
   * encadenadas por un diámetro intermedio. Se prefiere la concéntrica.
   */
  const reducerSteps = (from: number, to: number, port?: Port | null): { from: number; to: number; spec: SpecFitting }[] => {
    const { specReader, specCode } = get();
    if (!specReader) return [];
    const find = (a: number, b: number) => {
      const spec = specReader.findReducer(a, b, specCode, findOpts(port));
      return spec && spec.faceToFace ? spec : null;
    };
    const direct = find(from, to);
    if (direct) return [{ from, to, spec: direct }];
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    const middles = specReader
      .getAvailableNominalDiameters()
      .filter((m) => m > lo + 1e-6 && m < hi - 1e-6)
      .sort((a, b) => Math.abs(a - to) - Math.abs(b - to));
    for (const mid of middles) {
      const first = find(from, mid);
      const second = first ? find(mid, to) : null;
      if (first && second) return [{ from, to: mid, spec: first }, { from: mid, to, spec: second }];
    }
    return [];
  };

  /** Aviso cuando la ubicación de puertos de la pieza no está verificada contra Plant */
  const geomWarn = (spec?: SpecFitting | null) =>
    spec?.geometryConfidence === 'approximate'
      ? ` ⚠ Geometría aproximada (${spec.geometryNote || 'plantilla sin verificar'}): revisar al importar en Plant.`
      : '';

  /**
   * Si el puerto es una cara de brida, inserta antes la brida de la spec (como AutoFlange de
   * Plant 3D) y devuelve su lado caño. Si no, devuelve el mismo puerto.
   */
  const flangeOffFaceIfNeeded = (port: Port): { port: Port; note: string } => {
    const { graph, specReader, specCode } = get();
    if (!specReader || !isFaceEnd(port)) return { port, note: '' };
    const nd = port.nominalDiameter;
    const flg = specReader.findFlange(nd, specCode, findOpts(port));
    if (!flg) return { port, note: ' ⚠ La spec no tiene brida para salir de esta cara.' };
    const gasket = specReader.findGasket(nd, specCode, { pressureClass: port.pressureClass || flg.pressureClass });
    const bolts = specReader.findBoltSet(nd, specCode, { pressureClass: port.pressureClass || flg.pressureClass });
    const added = graph.addFlange(port, flg, gasket, bolts);
    return { port: added.ports[1], note: ` + ${flg.familyDescription || 'brida'} automática con junta.` };
  };

  /**
   * Largo que le queda a un caño si el centro de un accesorio va en su punta libre (la medida es de
   * centro a centro). null si no se puede acortar: no es un caño, no alcanza o hay una derivación ahí.
   */
  const trimmedLength = (port: Port, takeOff: number): { net: number } | { net: null; pipeMm: number; olet: boolean } => {
    const { graph } = get();
    const pipe = graph.components.get(port.componentId);
    const far = pipe?.type === 'PIPE' ? pipe.ports.find((p) => p.id !== port.id) : undefined;
    if (!pipe || !far) return { net: null, pipeMm: 0, olet: false };
    const pipeMm = far.position.distanceTo(port.position);
    if (pipeMm - takeOff <= MIN_PIPE_MM) return { net: null, pipeMm, olet: false };
    // Una derivación apoyada en la punta quedaría en el aire
    const olet = graph.oletsOn(pipe).some((o) => o.centerline[0].distanceTo(port.position) < takeOff + (o.parameters.reducedOuterDiameter ?? 0) / 2);
    return olet ? { net: null, pipeMm, olet } : { net: pipeMm - takeOff };
  };

  /** Acorta el caño de la boca para que el centro del accesorio que se va a poner quede en la punta */
  const centerOnTip = (port: Port, takeOff: number): string => {
    const { graph } = get();
    const pipe = graph.components.get(port.componentId);
    const fit = trimmedLength(port, takeOff);
    if (!pipe || pipe.type !== 'PIPE') return '';
    if (fit.net === null) {
      return ` El caño queda en ${Math.round(fit.pipeMm)} mm: ${fit.olet ? 'tiene una derivación en la punta' : 'es muy corto para descontarle el accesorio'}.`;
    }
    graph.updatePipeLength(pipe.id, fit.net, port.id === pipe.ports[0].id ? 'end' : 'start');
    return ` El caño quedó en ${Math.round(fit.net)} mm: se le descontaron ${Math.round(takeOff)} mm hasta el centro.`;
  };

  /**
   * Corre la pieza recién puesta en la punta de un caño, acortándolo, para que `ref` (el centro de una
   * válvula, la cara de una brida, el final de una reducción) quede donde estaba la punta.
   */
  const seatOnTip = (tip: Port, tipAt: THREE.Vector3, ref: THREE.Vector3 | null | undefined, what: string): string => {
    const { graph } = get();
    const pipe = graph.components.get(tip.componentId);
    // Los armados automáticos (purga, venteo, manómetro) piden los niples ya cortados
    if (connectExecuting || !ref || pipe?.type !== 'PIPE') return '';
    const advance = ref.clone().sub(tipAt).dot(tip.direction.clone().normalize());
    if (advance < 0.01) return '';
    const fit = trimmedLength(tip, advance);
    if (fit.net === null) {
      return ` El caño queda en ${Math.round(fit.pipeMm)} mm: ${fit.olet ? 'tiene una derivación en la punta' : 'es muy corto para descontarle la pieza'}.`;
    }
    graph.updatePipeLength(pipe.id, fit.net, tip.id === pipe.ports[0].id ? 'end' : 'start');
    return ` El caño quedó en ${Math.round(fit.net)} mm: se le descontaron ${Math.round(advance)} mm hasta ${what}.`;
  };

  /** Extremo del lado caño de una pieza de spec (en una brida, el que no es la cara) */
  const pipeEnd = (spec?: SpecFitting | null) => spec?.plantEndTypes?.find((e) => !isFaceEnd({ plantEndType: e, endType: spec.endType }));

  /**
   * Si la pieza no se puede unir directo a la boca (dos enchufes SW, o una brida SO con un codo SW),
   * pone antes un niple del largo mínimo, como hace Plant 3D. Si no hace falta, devuelve la misma boca.
   */
  const nippleIfNeeded = (port: Port, plantEndType?: string): { port: Port; note: string } => {
    const { graph, specReader, specCode } = get();
    if (!specReader || !graph.endsIncompatible(port, { plantEndType })) return { port, note: '' };
    const pipe = specReader.findPipe(port.nominalDiameter, specCode);
    const [inEnd, outEnd] = [pipe?.plantEndTypes?.[0], pipe?.plantEndTypes?.[1] ?? pipe?.plantEndTypes?.[0]];
    if (
      !pipe ||
      graph.endsIncompatible(port, { plantEndType: inEnd }) ||
      graph.endsIncompatible({ plantEndType: outEnd }, { plantEndType })
    ) {
      return { port, note: ` ⚠ Los extremos ${port.plantEndType} y ${plantEndType} no se pueden unir: revisalo.` };
    }
    const mm = Math.ceil(Math.max(50, 2 * pipe.outerDiameter));
    const nipple = graph.addPipe(port.position, port.position.clone().addScaledVector(port.direction, mm), pipe, mm);
    graph.connectPorts(port.id, nipple.ports[0].id);
    return { port: nipple.ports[1], note: ` Con un niple de ${mm} mm antes, porque los extremos no se unen directo.` };
  };

  /** Instrumento en línea para intercalar en un caño: el que ofrece primero la paleta */
  const inlineInstrument = (nd: number): SpecFitting | null => {
    const { specReader, instrumentReaders, graph } = get();
    if (!specReader) return null;
    const list = mountableInstruments(specReader, instrumentReaders, nd, { plantEndType: 'PL' }, graph.connectionRules).filter((o) => o.inline);
    const best = list.find((o) => o.kind === 'flow') ?? list[0];
    return best ? best.reader.catalog.toFitting(best.part) : null;
  };

  /** Aplica una spec recién cargada al store y al grafo */
  const applyLoadedSpec = (loaded: LoadedSpec, origin: string) => {
    const reader = loaded.reader;
    const specName = reader.specName;
    const families = loadPreferredFamilies(specName);
    for (const [cat, fam] of Object.entries(families)) reader.setPreferredFamily(cat as PartCategory, fam);
    const graph = get().graph;
    graph.connectionRules = loaded.rules;
    graph.activeSpec = specName;
    const available = reader.getAvailableNominalDiameters();
    const current = get().nominalDiameter;
    const newND = available.includes(current) ? current : available.includes(2) ? 2 : available[0] || 2;
    graph.currentNominalDiameter = newND;
    const kind = reader.isNativePlant3D ? (reader.catalog.data.kind === 'catalog' ? 'Catálogo' : 'Spec') : 'Catálogo demo';
    const prios = reader.catalog.preferences?.priorities.length ?? 0;
    set({
      specReader: reader,
      specCode: specName,
      nominalDiameter: newND,
      preferredFamilies: families,
      specNotes: loaded.notes,
      version: get().version + 1,
      statusMessage: `${kind} '${specName}' ${origin}: ${reader.catalog.data.parts.length} piezas, ${available.length} diámetros${
        prios ? `, ${prios} prioridades de Plant` : ''
      }.${loaded.notes.length ? ` ⚠ ${loaded.notes[0]}` : ''}`
    });
  };

  const state: PipingState = {
    graph: new PipingGraph('CS150', 2, 'SCH 40'),
    specReader: null,
    cameraMode: 'INSPECT_MODE',
    activeDirection: new THREE.Vector3(1, 0, 0), // Por defecto hacia +X (Este)
    nominalDiameter: 2,
    schedule: 'SCH 40',
    specCode: 'CS150',
    lineNumber: DEFAULT_LINE,
    numpadValue: '1000', // 1000 mm de longitud inicial
    selectedPortId: null,
    selectedComponentId: null,
    selectedSupportId: null,
    snappedPortId: null,
    collidingComponentIds: new Set<string>(),
    statusMessage: 'Listo para trazar.',
    isBomOpen: false,
    spoolView: false,
    isSpoolsOpen: false,
    connectPicking: false,
    connectTargetId: null,
    connectTargetNozzle: null,
    connectRoutes: [],
    connectIndex: 0,
    isolation: null,
    hiddenLines: new Set<string>(),
    measureActive: false,
    measurePoints: [],
    liftMark: null,
    sectionBox: null,
    turnAngleDeg: null,
    slopePct: 0,
    alignPicking: false,
    routeAxis: null,
    pieceMenu: null,
    multiMode: false,
    multiSelect: [],
    supportPlacing: null,
    isSupportPickerOpen: false,
    isExportOpen: false,
    isToolPaletteOpen: false,
    canUndo: false,
    canRedo: false,
    version: 0,
    triggerFrameAll: 0,
    focusRequest: null,
    cameraViewPreset: null,
    preferredFamilies: {},
    specNotes: [],
    instrumentReaders: [],

    loadInstruments: async () => {
      if (get().instrumentReaders.length) return;
      const readers = await loadInstrumentSpecs();
      if (readers.length) set({ instrumentReaders: readers });
    },

    initialize: async () => {
      let project: ProjectRecord | null = null;
      try {
        // 1) Última spec usada (IndexedDB, sirve sin conexión) 2) spec integrada 3) catálogo demo
        let loaded: LoadedSpec | null = null;
        try {
          loaded = await loadCachedSpec();
        } catch {
          loaded = null;
        }
        let origin = 'restaurada';
        if (!loaded) {
          try {
            loaded = await loadBundledSpec(DEFAULT_SPEC);
            origin = 'integrada';
          } catch {
            loaded = null;
          }
        }
        if (!loaded) {
          const demo = await SpecDatabaseReader.createDefault('CS150');
          loaded = { reader: demo, rules: get().graph.connectionRules, notes: demo.warnings };
          origin = 'cargado';
        }
        // El proyecto se abre con su spec, aunque la última usada haya sido otra
        project = await loadActiveProject();
        const wanted = project?.state.activeSpec;
        let specWarning = '';
        if (wanted && wanted.toUpperCase() !== loaded.reader.specName.toUpperCase()) {
          const own = await loadSpecByName(wanted).catch(() => null);
          if (own) loaded = own;
          else specWarning = missingSpec(wanted, loaded.reader.specName);
        }
        const reader = loaded.reader;
        const specName = reader.specName || 'CS150';
        const initialGraph = new PipingGraph(specName, 2, 'SCH 40');
        initialGraph.connectionRules = loaded.rules;

        // Cargar persistencia si existe
        const savedState = project?.state;
        if (savedState && Object.keys(savedState.components).length > 0) {
          initialGraph.deserialize(savedState);
          if (savedState.activeLineNumber) set({ lineNumber: savedState.activeLineNumber });
          const openPorts = initialGraph.getOpenPorts();
          if (openPorts.length > 0) {
            set({ selectedPortId: openPorts[openPorts.length - 1].id });
          }
        } else {
          // Tramo inicial de demostración con piezas de la spec
          const sizes = reader.getAvailableNominalDiameters();
          const nd = sizes.includes(2) ? 2 : sizes[0];
          const pipeSpec = nd ? reader.findPipe(nd, specName) : null;
          const elbowSpec = nd ? reader.findElbow(nd, 90, specName) : null;
          if (pipeSpec && elbowSpec) {
            try {
              initialGraph.routeTurnWithElbow(
                new THREE.Vector3(0, 0, 0),
                new THREE.Vector3(1000, 0, 0),
                new THREE.Vector3(1000, 1000, 0),
                pipeSpec,
                elbowSpec
              );
            } catch {
              // spec sin codo utilizable para la demo
            }
            const open = initialGraph.getOpenPorts();
            if (open.length > 0) {
              set({ selectedPortId: open[open.length - 1].id });
            }
          }
        }

        const collisions = detectClashes(initialGraph);
        set({ graph: initialGraph, collidingComponentIds: collisions.collidingComponentIds });
        applyLoadedSpec(loaded, origin);
        if (project) set({ statusMessage: `Proyecto "${project.name}" abierto. ${get().statusMessage}${specWarning}` });
      } catch (err) {
        console.error('Error inicializando estado de piping:', err);
        set({ statusMessage: 'No se pudo abrir la spec incluida en la app.' });
      }
      return project;
    },

    ensureSpec: async (specName) => {
      const current = get().specCode;
      if (!specName || (get().specReader && specName.toUpperCase() === current.toUpperCase())) return '';
      set({ statusMessage: `Abriendo la spec ${specName}…` });
      const loaded = await loadSpecByName(specName).catch(() => null);
      if (!loaded) return missingSpec(specName, current);
      applyLoadedSpec(loaded, 'activada');
      return '';
    },

    loadGraphState: (state, message) => {
      const { specCode, nominalDiameter } = get();
      const g = new PipingGraph(specCode, nominalDiameter, 'SCH 40');
      g.connectionRules = get().graph.connectionRules;
      if (state) {
        g.deserialize(state);
        g.activeSpec = specCode;
      }
      undoSnapshots = [];
      redoSnapshots = [];
      useEquipmentStore.getState().setSelectedEquipmentId(null);
      useStructureStore.getState().setSelectedStructureId(null);
      const open = g.getOpenPorts();
      const last = open.length ? open[open.length - 1] : null;
      set({
        graph: g,
        lineNumber: g.activeLineNumber,
        nominalDiameter: last?.nominalDiameter ?? nominalDiameter,
        selectedPortId: last?.id ?? null,
        selectedComponentId: null,
        selectedSupportId: null,
        snappedPortId: null,
        connectPicking: false,
        connectTargetId: null,
        connectTargetNozzle: null,
        connectRoutes: [],
        connectIndex: 0,
        activeDirection: last ? last.direction.clone().normalize() : new THREE.Vector3(1, 0, 0),
        collidingComponentIds: detectClashes(g).collidingComponentIds,
        canUndo: false,
        canRedo: false,
        version: get().version + 1,
        triggerFrameAll: get().triggerFrameAll + 1,
        statusMessage: message ?? get().statusMessage
      });
    },

    loadSpecFiles: async (files: File[]) => {
      try {
        set({ statusMessage: `Leyendo ${files.map((f) => f.name).join(', ')}...` });
        const loaded = await loadSpecFromFiles(files);
        applyLoadedSpec(loaded, 'cargada');
      } catch (err) {
        console.error('Error cargando spec:', err);
        set({ statusMessage: `No se pudo cargar la spec: ${(err as Error).message}` });
      }
    },

    loadPspcFile: async (buffer: ArrayBuffer, fileName: string) => {
      await get().loadSpecFiles([new File([buffer], fileName)]);
    },

    loadBuiltInSpec: async (targetSpecName: string) => {
      try {
        const loaded = await loadBundledSpec(targetSpecName);
        applyLoadedSpec(loaded, 'activada');
      } catch (err) {
        // Nunca un catálogo demo con el nombre de la spec pedida: las medidas no serían las suyas
        console.error('Error abriendo spec integrada:', err);
        set({ statusMessage: `No se pudo abrir ${targetSpecName}: ${(err as Error).message} Sigue activa ${get().specCode}.` });
      }
    },

    setPreferredFamily: (category, familyId) => {
      const { specReader, preferredFamilies } = get();
      if (!specReader) return;
      specReader.setPreferredFamily(category, familyId);
      const next = { ...preferredFamilies };
      if (familyId) next[category] = familyId;
      else delete next[category];
      savePreferredFamilies(specReader.specName, next);
      const fam = familyId
        ? specReader.catalog.data.parts.find((p) => p.familyId === familyId)?.familyDesc
        : undefined;
      set({
        preferredFamilies: next,
        version: get().version + 1,
        statusMessage: fam ? `${pieceName(category)}: se usa siempre ${fam}.` : `${pieceName(category)}: vuelve a elegir la spec.`
      });
    },

    setCameraMode: (mode) => set({ cameraMode: mode }),

    setActiveDirection: (dir) => {
      const result = routeDirectionFor(dir);
      const { turnAngleDeg, slopePct } = get();
      const plain = result.distanceTo(dir.clone().normalize()) < 1e-6;
      const how = plain ? '' : turnAngleDeg !== null ? ` con giro de ${turnAngleDeg}°` : ` con pendiente de ${slopePct}%`;
      set({
        activeDirection: result,
        routeAxis: { axis: dir.clone().normalize(), result: result.clone() },
        statusMessage: `Trazado ${dirName(dir)}${how}`
      });
    },

    isolateLine: (line) => {
      const count = isolatedIds(get().graph, { kind: 'line', line })?.size ?? 0;
      if (!count) return set({ statusMessage: `No hay piezas en la línea ${line}.` });
      const hidden = new Set(get().hiddenLines);
      hidden.delete(line);
      set({
        isolation: { kind: 'line', line },
        hiddenLines: hidden,
        triggerFrameAll: get().triggerFrameAll + 1,
        statusMessage: `Aislada la línea ${line}: ${count} pieza${count === 1 ? '' : 's'}. El resto del modelo queda oculto.`
      });
    },

    isolateRun: (componentId) => {
      const { graph } = get();
      if (!graph.components.has(componentId)) return;
      const ids = graph.connectedRun(componentId);
      set({
        isolation: { kind: 'run', ids },
        triggerFrameAll: get().triggerFrameAll + 1,
        statusMessage: `Aislado el tramo conectado: ${ids.length} pieza${ids.length === 1 ? '' : 's'}. El resto del modelo queda oculto.`
      });
    },

    clearIsolation: () => {
      if (!get().isolation) return;
      set({ isolation: null, triggerFrameAll: get().triggerFrameAll + 1, statusMessage: 'Se muestra todo el modelo.' });
    },

    toggleLineHidden: (line) => {
      const next = new Set(get().hiddenLines);
      const hiding = !next.has(line);
      if (hiding) next.add(line);
      else next.delete(line);
      const iso = get().isolation;
      const clearIso = hiding && iso?.kind === 'line' && iso.line === line;
      set({
        hiddenLines: next,
        ...(clearIso ? { isolation: null } : {}),
        statusMessage: hiding ? `Línea ${line} ocultada.` : `Línea ${line} visible.`
      });
    },

    showAllLines: () => {
      if (!get().isolation && get().hiddenLines.size === 0) return;
      set({
        isolation: null,
        hiddenLines: new Set<string>(),
        triggerFrameAll: get().triggerFrameAll + 1,
        statusMessage: 'Se muestran todas las líneas del modelo.'
      });
    },

    toggleMeasure: (on) => {
      const next = on ?? !get().measureActive;
      set({
        measureActive: next,
        measurePoints: [],
        statusMessage: next ? 'Medir: tocá el primer punto sobre una pieza (se pega a bocas y ejes).' : 'Medir terminado.'
      });
    },

    addMeasurePoint: (point) => {
      const prev = get().measurePoints;
      // Con una medida completa, el toque siguiente empieza otra
      const points = prev.length >= 2 ? [point.clone()] : [...prev, point.clone()];
      if (points.length < 2) return set({ measurePoints: points, statusMessage: 'Medir: tocá el segundo punto.' });
      const d = points[1].clone().sub(points[0]);
      set({
        measurePoints: points,
        statusMessage: `Distancia ${Math.round(d.length())} mm • ΔX ${Math.round(Math.abs(d.x))} • ΔY ${Math.round(Math.abs(d.y))} • ΔZ ${Math.round(Math.abs(d.z))}`
      });
    },

    setSectionAround: (marginMm) => {
      const { graph, selectedComponentId, selectedPortId } = get();
      const box = new THREE.Box3();
      const comp = selectedComponentId ? graph.components.get(selectedComponentId) : null;
      const port = selectedPortId ? graph.ports.get(selectedPortId) : null;
      const eqState = useEquipmentStore.getState();
      const stState = useStructureStore.getState();
      const selEq = eqState.selectedEquipmentId ? eqState.items.find((e) => e.id === eqState.selectedEquipmentId) : null;
      const selSt = stState.selectedStructureId ? stState.items.find((s) => s.id === stState.selectedStructureId) : null;
      let around = 'todo el modelo';
      if (comp) {
        for (const p of comp.ports) box.expandByPoint(p.position);
        for (const pt of comp.centerline) box.expandByPoint(pt);
        around = 'la pieza elegida';
      } else if (port) {
        box.expandByPoint(port.position);
        around = 'la boca activa';
      } else if (selEq) {
        for (const p of equipmentWorldBounds(selEq)) box.expandByPoint(p);
        around = `el equipo ${selEq.tag}`;
      } else if (selSt) {
        for (const p of structureWorldBounds(selSt)) box.expandByPoint(p);
        around = `la estructura ${selSt.tag}`;
      } else {
        for (const c of graph.components.values()) for (const p of c.ports) box.expandByPoint(p.position);
        for (const eq of eqState.items) if (eq.visible) for (const p of equipmentWorldBounds(eq)) box.expandByPoint(p);
        for (const st of stState.items) if (st.visible) for (const p of structureWorldBounds(st)) box.expandByPoint(p);
      }
      if (box.isEmpty()) return set({ statusMessage: 'Caja de corte: no hay modelo para cortar.' });
      box.expandByScalar(Math.max(100, marginMm));
      set({
        sectionBox: { min: box.min.toArray() as [number, number, number], max: box.max.toArray() as [number, number, number] },
        statusMessage: `Cubo Ortho a ${Math.round(marginMm)} mm alrededor de ${around}.`
      });
    },

    setSectionBox: (box, label) => {
      if (!box) {
        set({ sectionBox: null, statusMessage: 'Cubo Ortho apagado.' });
        return;
      }
      set({
        sectionBox: { min: [...box.min], max: [...box.max] },
        statusMessage: label ? `Cubo Ortho activo: ${label}.` : 'Cubo Ortho aplicado.'
      });
    },

    nudgeSection: (axis, side, deltaMm) => {
      const box = get().sectionBox;
      if (!box) return;
      const next: SectionBox = { min: [...box.min], max: [...box.max] };
      next[side][axis] += deltaMm;
      // La caja no se da vuelta: queda al menos de 100 mm
      if (next.max[axis] - next.min[axis] < 100) return;
      set({ sectionBox: next });
    },

    clearSection: () => {
      if (!get().sectionBox) return;
      set({ sectionBox: null, statusMessage: 'Caja de corte apagada.' });
    },

    setTurnAngle: (deg) => {
      const angle = deg !== null && deg > 0 && deg < 90 ? deg : null;
      set({ turnAngleDeg: angle });
      const last = get().routeAxis;
      if (last) get().setActiveDirection(last.axis);
      set({
        statusMessage:
          angle === null
            ? 'Giro a eje: la línea sale derecho por el eje que toques.'
            : `Giro libre de ${angle}°: tocá el eje hacia donde se desvía la línea.`
      });
    },

    setSlope: (pct) => {
      const slope = Number.isFinite(pct) ? THREE.MathUtils.clamp(pct, -8, 8) : 0;
      set({ slopePct: slope });
      const last = get().routeAxis;
      if (last) get().setActiveDirection(last.axis);
      set({
        statusMessage:
          slope === 0
            ? 'Pendiente apagada: los tramos horizontales salen a nivel.'
            : `Pendiente de ${Math.abs(slope)}% ${slope > 0 ? 'subiendo' : 'bajando'} en los tramos horizontales (${Math.abs(slope) * 10} mm por metro).`
      });
    },

    applyOffset: (offset, angleDeg, tailMm) => {
      const { graph, specReader, selectedPortId, specCode } = get();
      const port = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!specReader || !port || port.connectedJointId) {
        set({ statusMessage: 'Desvío: primero tocá la boca libre desde la que sale la línea.' });
        return;
      }
      const nd = port.nominalDiameter;
      const pipeSpec = specReader.findPipe(nd, specCode);
      if (!pipeSpec) return set({ statusMessage: `Desvío: la spec no tiene caño de ${nd}".` });
      const elbow = elbowForTurn(nd, angleDeg, port);
      if ('error' in elbow) return set({ statusMessage: `Desvío: ${elbow.error}` });
      const minNipple = Math.max(50, 2 * pipeSpec.outerDiameter);
      const dir = port.direction.clone().normalize();
      const plan = planOffset(dir, offset, angleDeg, elbow.takeOff, minNipple);
      if ('error' in plan) return set({ statusMessage: `Desvío: ${plan.error}` });
      const tail = tailMm && tailMm > 0 ? tailMm : Math.ceil((elbow.takeOff + minNipple) / 10) * 10;
      set({ nominalDiameter: nd });
      const failed = traceLegs([
        { dir: plan.travelDir, length: plan.travelLength },
        { dir, length: tail }
      ]);
      if (failed) return set({ statusMessage: `Desvío: no se pudo armar. ${failed}` });
      set({
        routeAxis: null,
        statusMessage: `Desvío de ${Math.round(plan.offset)} mm con dos codos de ${angleDeg}°: diagonal de ${Math.round(plan.travelLength)} mm entre vértices, avanza ${Math.round(plan.advance)} mm.`
      });
    },

    goToElevation: (target, ref) => {
      const { graph, selectedPortId } = get();
      const port = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!port || port.connectedJointId || !Number.isFinite(target)) {
        set({ statusMessage: 'Elevación: primero tocá la boca libre desde la que sale la línea.' });
        return;
      }
      const targetCl = centerlineForElevation(target, ref, port.outerDiameter);
      // El tramo vertical se mide desde el vértice del codo: si el caño anterior no se puede recortar,
      // el vértice queda un centro a cara más adelante (importa cuando la línea viene con pendiente)
      let fromZ = port.position.z;
      const vertical = Math.abs(port.direction.z) > 0.99;
      if (!vertical && Math.abs(port.direction.z) > 1e-6) {
        const up0 = new THREE.Vector3(0, 0, targetCl > fromZ ? 1 : -1);
        const bend = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(port.direction.dot(up0), -1, 1)));
        const elbow = elbowForTurn(port.nominalDiameter, bend, port);
        const prev = graph.components.get(port.componentId);
        if (!('error' in elbow)) {
          if (prev?.type !== 'PIPE' || trimmedLength(port, elbow.takeOff).net === null) fromZ += port.direction.z * elbow.takeOff;
        }
      }
      const delta = targetCl - fromZ;
      const name = ref === 'CL' ? 'el eje' : ref === 'BOP' ? 'el fondo de caño (BOP)' : 'el lomo de caño (TOP)';
      if (Math.abs(delta) < 1) return set({ statusMessage: `Elevación: ${name} ya está en ${Math.round(target)} mm.` });
      const up = delta > 0;
      if (vertical && port.direction.z > 0 !== up) {
        set({ statusMessage: `Elevación: la boca mira hacia ${up ? 'abajo' : 'arriba'} y hay que ${up ? 'subir' : 'bajar'}. Salí primero en horizontal.` });
        return;
      }
      const dir = new THREE.Vector3(0, 0, up ? 1 : -1);
      set({
        activeDirection: dir,
        routeAxis: { axis: dir.clone(), result: dir.clone() },
        numpadValue: String(Math.round((Math.abs(delta) + advanceAlong(graph, port, dir)) * 10) / 10),
        statusMessage: `Elevación: ${up ? 'subí' : 'bajá'} ${Math.round(Math.abs(delta))} mm para dejar ${name} en ${Math.round(target)} mm. Tocá TRAZAR.`
      });
    },

    addBranchOnPipe: (componentId, offsetMm, dir, branchNd) => {
      const { graph, specReader, specCode } = get();
      const pipe = graph.components.get(componentId);
      if (!specReader || !pipe || pipe.type !== 'PIPE') return;
      const headerNd = pipe.parameters.nominalDiameter;
      const branchSpec = specReader.findPipe(branchNd, specCode);
      if (!branchSpec) return set({ statusMessage: `Derivación: la spec no tiene caño de ${branchNd}".` });
      const oletSpec =
        branchNd < headerNd ? specReader.findFitting({ partType: 'OLET', nominalDiameter: headerNd, reducedNominalDiameter: branchNd }) : null;
      pushUndoSnapshot();
      try {
        const comp = graph.addBranchOnPipe(componentId, offsetMm, dir, branchSpec, oletSpec);
        const port = comp.ports[0];
        saveGraphToIndexedDb(graph.serialize());
        set({
          selectedPortId: port.id,
          selectedComponentId: comp.id,
          activeDirection: port.direction.clone().normalize(),
          routeAxis: null,
          nominalDiameter: branchNd,
          collidingComponentIds: detectClashes(graph).collidingComponentIds,
          version: get().version + 1,
          statusMessage: oletSpec
            ? `Derivación con ${oletSpec.shortDescription}. Seguí trazando el ramal de ${branchNd}".`
            : `Injerto directo (stub-in) de ${branchNd}" sobre ${headerNd}": la spec no tiene olet para esa medida. Seguí trazando el ramal.`
        });
      } catch (e) {
        undoSnapshots.pop();
        set({ canUndo: undoSnapshots.length > 0, statusMessage: `Derivación: ${(e as Error).message}` });
      }
    },

    changeRunDiameter: (newNd) => {
      const { graph, specReader, selectedComponentId, selectedPortId } = get();
      const comp = selectedComponentId ? graph.components.get(selectedComponentId) : null;
      if (!specReader || !comp) return set({ statusMessage: 'Cambiar diámetro: elegí primero una pieza del tramo.' });
      pushUndoSnapshot();
      try {
        const res = resizeRun(graph, specReader, comp.id, newNd);
        saveGraphToIndexedDb(graph.serialize());
        const active = selectedPortId ? graph.ports.get(selectedPortId) : null;
        set({
          nominalDiameter: active ? active.nominalDiameter : get().nominalDiameter,
          collidingComponentIds: detectClashes(graph).collidingComponentIds,
          version: get().version + 1,
          statusMessage:
            `Tramo pasado de ${formatSize(res.from)} a ${formatSize(res.to)}: ${res.changed} pieza${res.changed > 1 ? 's' : ''} cambiada${res.changed > 1 ? 's' : ''}; los ejes no se movieron.` +
            (res.notes.length ? ` ⚠ ${res.notes.join(' ')}` : '')
        });
      } catch (e) {
        // El cambio se calcula entero antes de tocar el modelo; por las dudas se vuelve al estado anterior
        get().undo();
        redoSnapshots.pop();
        set({ canRedo: redoSnapshots.length > 0, statusMessage: `Cambiar diámetro: ${(e as Error).message}` });
      }
    },

    addDrainOrVent: (componentId, offsetMm, kind) => {
      const { graph, specReader } = get();
      const pipe = graph.components.get(componentId);
      if (!specReader || !pipe || pipe.type !== 'PIPE' || pipe.ports.length < 2) return;
      const label = kind === 'purga' ? 'Purga' : kind === 'venteo' ? 'Venteo' : 'Manómetro';
      const headerNd = pipe.parameters.nominalDiameter;
      const sizes = specReader.getAvailableNominalDiameters().filter((n) => n < headerNd - 1e-6);
      const hasOlet = (n: number) => !!specReader.findFitting({ partType: 'OLET', nominalDiameter: headerNd, reducedNominalDiameter: n });
      const preferred = [0.75, 1, 0.5, 1.5, 2].filter((n) => sizes.some((s) => Math.abs(s - n) < 1e-6));
      const branchNd = preferred.find(hasOlet) ?? preferred[0] ?? sizes[0];
      if (branchNd === undefined) {
        set({ statusMessage: `${label}: la spec no tiene un diámetro más chico que ${formatSize(headerNd)} para el ramal.` });
        return;
      }
      const axis = pipe.ports[1].position.clone().sub(pipe.ports[0].position).normalize();
      const vertical = Math.abs(axis.z) > 0.9;
      const dir = vertical ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, kind === 'purga' ? -1 : 1);

      const undoBefore = undoSnapshots.length;
      const keepNumpad = get().numpadValue;
      const keepNd = get().nominalDiameter;
      const count = () => get().graph.components.size;
      const rollback = (why: string) => {
        if (undoSnapshots.length > undoBefore) {
          undoSnapshots.length = undoBefore + 1;
          get().undo();
          redoSnapshots.pop();
        }
        set({ canRedo: redoSnapshots.length > 0, numpadValue: keepNumpad, nominalDiameter: keepNd, statusMessage: `${label}: no se pudo armar. ${why}` });
      };
      /** Un paso del armado; devuelve false si no agregó nada */
      const step = (fn: () => void) => {
        const before = count();
        fn();
        return count() > before;
      };
      const nipple = (mm: number) =>
        step(() => {
          set({ numpadValue: String(mm) });
          get().insertFitting('PIPE');
        });

      connectExecuting = true;
      try {
        if (!step(() => get().addBranchOnPipe(componentId, offsetMm, dir, branchNd))) return;
        if (!nipple(100)) return rollback(get().statusMessage);

        // Válvula que entre directo en el niple (socket o a tope); si no hay, la que elija la spec
        const nipplePort = get().selectedPortId ? get().graph.ports.get(get().selectedPortId!) : null;
        const families = specReader.listFamilies('VALVE', branchNd);
        const score = (fam: (typeof families)[number]) => {
          const end = (fam.endTypes[0] || '').toUpperCase();
          const kindOrder = ['gate', 'ball', 'globe', 'plug'].indexOf(valveKindFrom(fam.familyDesc));
          const face = ['FL', 'LFL', 'WF', 'LUG'].includes(end);
          const fits =
            nipplePort && end
              ? get().graph.resolveJoint({ ...nipplePort, plantEndType: end, endType: nipplePort.endType } as Port, nipplePort).problems.length === 0
              : true;
          return (face ? 50 : 0) + (fits ? 0 : 100) + (end === 'SW' ? 0 : 5) + (kindOrder < 0 ? 9 : kindOrder);
        };
        const family = [...families].sort((a, b) => score(a) - score(b))[0];
        if (!step(() => get().insertFitting('VALVE', family ? { familyId: family.familyId } : undefined))) return rollback(get().statusMessage);

        // Cierre: brida ciega si quedó una cara, o niple con tapa
        const out = get().selectedPortId ? get().graph.ports.get(get().selectedPortId!) : null;
        let closed: string;
        if (kind === 'manometro') {
          const gauge = out && mountableInstruments(specReader, get().instrumentReaders, branchNd, out, get().graph.connectionRules).find((o) => o.kind === 'pressure' && !o.inline);
          if (!gauge) return rollback(`No hay un manómetro de ${formatSize(branchNd)} que se una a la válvula.`);
          if (!step(() => get().insertFitting('INSTRUMENT', { familyId: gauge.part.familyId, fromSpec: gauge.reader.specName }))) return rollback(get().statusMessage);
          closed = 'manómetro';
        } else if (out && isFaceEnd(out)) {
          closed = step(() => get().insertFitting('FLANGE', { blind: true })) ? 'brida ciega' : '';
        } else {
          closed = nipple(75) && step(() => get().insertFitting('CAP')) ? 'niple con tapa' : '';
        }

        undoSnapshots.length = undoBefore + 1;
        const where = vertical ? 'hacia +X (el caño es vertical)' : kind === 'purga' ? 'hacia abajo' : 'hacia arriba';
        set({
          numpadValue: keepNumpad,
          nominalDiameter: keepNd,
          canUndo: true,
          selectedPortId: closed ? null : get().selectedPortId,
          statusMessage: closed
            ? `${label} de ${formatSize(branchNd)} ${where}: derivación, niple, válvula y ${closed}.`
            : `${label} de ${formatSize(branchNd)} ${where}: derivación, niple y válvula. ⚠ La spec no tiene con qué cerrarla: quedó la boca abierta.`
        });
      } finally {
        connectExecuting = false;
      }
    },

    startAlignPicking: () => {
      const { graph, selectedPortId, alignPicking } = get();
      if (alignPicking) return set({ alignPicking: false, statusMessage: 'Alinear: cancelado.' });
      const port = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!port || port.connectedJointId) {
        set({ statusMessage: 'Alinear: primero tocá la boca libre desde la que sale la línea.' });
        return;
      }
      if (get().connectPicking || get().connectRoutes.length) get().cancelConnect();
      set({ alignPicking: true, statusMessage: 'Alinear: tocá la boca o la pieza con la que tiene que quedar alineado el tramo.' });
    },

    pickAlignTarget: (point) => {
      const { graph, selectedPortId, activeDirection } = get();
      const port = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!port || port.connectedJointId) return set({ alignPicking: false, statusMessage: 'Alinear: no hay una boca activa libre.' });
      const dir = activeDirection.clone().normalize();
      const dist = point.clone().sub(port.position).dot(dir);
      const axisName = (['X', 'Y', 'Z'] as const).find((_, i) => Math.abs(dir.getComponent(i)) > 0.99);
      const along = axisName ? `${dir.getComponent(['X', 'Y', 'Z'].indexOf(axisName)) > 0 ? '+' : '−'}${axisName}` : 'la dirección elegida';
      if (dist < 1) {
        set({
          alignPicking: false,
          statusMessage:
            dist > -1
              ? `Alinear: la boca ya está alineada con esa referencia en ${along}.`
              : `Alinear: esa referencia queda ${Math.round(-dist)} mm hacia atrás en ${along}. Elegí la otra dirección y probá de nuevo.`
        });
        return;
      }
      set({
        alignPicking: false,
        numpadValue: String(Math.round((dist + advanceAlong(graph, port, dir)) * 10) / 10),
        statusMessage: `Alinear: ${Math.round(dist)} mm en ${along} para quedar alineado con la referencia. Tocá TRAZAR.`
      });
    },

    goToCoordinate: (target) => {
      const { graph, selectedPortId } = get();
      const port = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!port || port.connectedJointId) {
        set({ statusMessage: 'Ir a coordenada: primero tocá la boca libre desde la que sale la línea.' });
        return;
      }
      if (![target.x, target.y, target.z].every(Number.isFinite)) return set({ statusMessage: 'Ir a coordenada: faltan valores de X, Y o Z.' });
      const delta = target.clone().sub(port.position);
      if (delta.length() < 1) return set({ statusMessage: 'Ir a coordenada: la boca ya está en ese punto.' });
      const names = ['X', 'Y', 'Z'];
      const own = [0, 1, 2].find((i) => Math.abs(port.direction.getComponent(i)) > 0.999);
      if (own === undefined) {
        set({ statusMessage: 'Ir a coordenada: la boca sale en diagonal o con pendiente. Trazá primero un tramo sobre un eje.' });
        return;
      }
      const sign = Math.sign(port.direction.getComponent(own));
      const ahead = delta.getComponent(own) * sign;
      if (ahead < -1) {
        set({
          statusMessage: `Ir a coordenada: el punto queda ${Math.round(-ahead)} mm hacia atrás de la boca en ${names[own]}. Salí primero hacia un costado.`
        });
        return;
      }
      const unit = (i: number, s: number) => new THREE.Vector3(i === 0 ? s : 0, i === 1 ? s : 0, i === 2 ? s : 0);
      const legs: { dir: THREE.Vector3; length: number }[] = [];
      if (ahead >= 1) legs.push({ dir: unit(own, sign), length: ahead });
      [0, 1, 2]
        .filter((i) => i !== own && Math.abs(delta.getComponent(i)) >= 1)
        .sort((a, b) => Math.abs(delta.getComponent(b)) - Math.abs(delta.getComponent(a)))
        .forEach((i) => legs.push({ dir: unit(i, Math.sign(delta.getComponent(i))), length: Math.abs(delta.getComponent(i)) }));
      set({ nominalDiameter: port.nominalDiameter });
      const failed = traceLegs(legs);
      if (failed) return set({ statusMessage: `Ir a coordenada: no se pudo armar. ${failed}` });
      const end = get().selectedPortId ? get().graph.ports.get(get().selectedPortId!) : null;
      const miss = end ? end.position.distanceTo(target) : 0;
      if (miss > 2) {
        // No se llega exacto: no dejar una línea que termina en otro lado
        get().undo();
        redoSnapshots.pop();
        set({
          canRedo: redoSnapshots.length > 0,
          statusMessage: `Ir a coordenada: desde esta boca no se llega exacto (quedaría a ${Math.round(miss)} mm, por el codo de salida). Trazá antes un tramo recto y probá de nuevo.`
        });
        return;
      }
      set({
        routeAxis: null,
        statusMessage: `Línea llevada a X ${Math.round(target.x)} · Y ${Math.round(target.y)} · Z ${Math.round(target.z)} en ${legs.length} tramo${legs.length > 1 ? 's' : ''}.`
      });
    },

    startSupportPlacing: (template) => {
      set({
        supportPlacing: { template, count: 0, lastId: null },
        isSupportPickerOpen: false,
        selectedComponentId: null,
        selectedSupportId: null,
        statusMessage: `${SUPPORT_SHAPES[template.shape].name}: tocá el caño${template.shape === 'DUMMY_LEG' ? ' o el codo' : ''} donde va.`
      });
    },

    stopSupportPlacing: () => {
      const placing = get().supportPlacing;
      if (!placing) return;
      set({ supportPlacing: null });
      // El último queda elegido para ajustarle las medidas
      if (placing.lastId && get().graph.supports.has(placing.lastId)) get().setSelectedSupportId(placing.lastId);
    },

    placeSupportOn: (componentId, offsetMm, template) => {
      let mark: SupportMark | null = null;
      const ok = editSupports((graph) => {
        const host = graph.components.get(componentId);
        if (!host) throw new Error('Esa pieza ya no está en el modelo.');
        mark = placeSupport(graph, host, offsetMm, template);
        if (template.pointZ === undefined) {
          const target = findStructuralSupportTarget(
            graph,
            mark,
            useEquipmentStore.getState().items,
            useStructureStore.getState().items
          );
          if (target && target.offMm <= 80) {
            try {
              setSupportPoint(graph, mark, target.z);
              return `${shapeName(mark)} ${mark.tag} apoyado automáticamente en ${target.tag} (${target.kindLabel}, EL ${Math.round(target.z)} mm).`;
            } catch {
              // No entra en esa cota: queda con altura típica
            }
          }
        }
        return `${shapeName(mark)} ${mark.tag} en EL ${Math.round(mark.position.z)} mm de eje.`;
      });
      if (!ok || !mark) return;
      const placed = mark as SupportMark;
      const placing = get().supportPlacing;
      if (placing) set({ supportPlacing: { ...placing, count: placing.count + 1, lastId: placed.id } });
      else {
        if (useEquipmentStore.getState().selectedEquipmentId) useEquipmentStore.getState().setSelectedEquipmentId(null);
        if (useStructureStore.getState().selectedStructureId) useStructureStore.getState().setSelectedStructureId(null);
        set({ selectedSupportId: placed.id, selectedComponentId: null });
      }
    },

    repeatSupport: (supportId, stepMm) => {
      editSupports((graph) => {
        const mark = graph.supports.get(supportId);
        if (!mark) throw new Error('Ese soporte ya no está en el modelo.');
        const added = repeatSupport(graph, mark, stepMm);
        const tags = added.length === 1 ? added[0].tag : `${added[0].tag} a ${added[added.length - 1].tag}`;
        return `${added.length} soporte${added.length === 1 ? '' : 's'} más cada ${Math.round(stepMm)} mm: ${tags}.`;
      });
    },

    setSupportPoint: (supportId, z) => {
      editSupports((graph) => {
        const mark = graph.supports.get(supportId);
        if (!mark) throw new Error('Ese soporte ya no está en el modelo.');
        if (z === null) {
          releaseSupportPoint(graph, mark);
          return 'Punto de apoyo suelto: el soporte conserva su altura si se mueve el caño.';
        }
        setSupportPoint(graph, mark, z);
        return `Punto de apoyo fijo en EL ${Math.round(z)} mm.`;
      });
    },

    reattachSupport: (supportId) => {
      editSupports((graph) => {
        const mark = graph.supports.get(supportId);
        const moved = mark ? reattachSupport(graph, mark) : null;
        if (moved === null) throw new Error('No hay ningún caño a menos de 2 m de ese soporte.');
        return `Soporte llevado al caño más cercano, a ${Math.round(moved)} mm de donde estaba.`;
      });
    },

    numberSupports: () => {
      editSupports((graph) => {
        const n = numberSupports(graph);
        if (!n) throw new Error('Todos los soportes ya tienen tag.');
        return `${n} soporte${n === 1 ? ' numerado' : 's numerados'}.`;
      });
    },

    focusSupport: (supportId) => {
      const { graph } = get();
      const mark = graph.supports.get(supportId);
      if (!mark) return;
      set({ isolation: null, hiddenLines: new Set(), sectionBox: null });
      get().setSelectedSupportId(supportId);
      const p = mark.position;
      get().focusPoints([p.clone().subScalar(600), p.clone().addScalar(600)]);
    },

    removeSupport: (supportId) => {
      const { graph } = get();
      if (!graph.supports.has(supportId)) return;
      pushUndoSnapshot();
      graph.removeSupport(supportId);
      saveGraphToIndexedDb(graph.serialize());
      set({
        version: get().version + 1,
        selectedSupportId: get().selectedSupportId === supportId ? null : get().selectedSupportId,
        statusMessage: 'Soporte quitado.'
      });
    },

    setSelectedSupportId: (supportId) => {
      const mark = supportId ? get().graph.supports.get(supportId) : undefined;
      if (!mark) return set({ selectedSupportId: null });
      if (useEquipmentStore.getState().selectedEquipmentId) useEquipmentStore.getState().setSelectedEquipmentId(null);
      if (useStructureStore.getState().selectedStructureId) useStructureStore.getState().setSelectedStructureId(null);
      set({
        selectedSupportId: mark.id,
        selectedComponentId: null,
        statusMessage: `Elegido: soporte ${supportLabel(mark)}.`
      });
    },

    updateSupport: (supportId, patch) => {
      const { graph } = get();
      if (!graph.supports.has(supportId)) return;
      pushUndoSnapshot();
      try {
        const mark = graph.updateSupport(supportId, patch);
        saveGraphToIndexedDb(graph.serialize());
        set({ version: get().version + 1, statusMessage: `Soporte ${supportLabel(mark)} actualizado.` });
      } catch (e) {
        undoSnapshots.pop();
        set({ canUndo: undoSnapshots.length > 0, statusMessage: (e as Error).message });
      }
    },

    moveSupport: (supportId, side, mm) => {
      const { graph } = get();
      const mark = graph.supports.get(supportId);
      if (!mark) return;
      const before = mark.position.clone();
      pushUndoSnapshot();
      const problem = moveSupportTo(graph, mark, side, mm);
      if (problem || before.distanceTo(mark.position) < 0.01) {
        undoSnapshots.pop();
        return set({ canUndo: undoSnapshots.length > 0, statusMessage: problem ?? 'El soporte ya está a esa medida.' });
      }
      saveGraphToIndexedDb(graph.serialize());
      set({ version: get().version + 1, statusMessage: `Soporte corrido ${Math.round(before.distanceTo(mark.position))} mm sobre el caño.` });
    },

    setNominalDiameter: (nd) => {
      const { graph, specReader, selectedPortId } = get();
      if (!specReader) return;

      if (selectedPortId) {
        const port = graph.ports.get(selectedPortId);
        // Cambio de diámetro en ruta: reducción (o ampliación) de la spec en la boca activa
        const portNd = port?.nominalDiameter ?? nd;
        if (port && !port.connectedJointId && Math.abs(nd - portNd) > 1e-6) {
          const steps = reducerSteps(portNd, nd, port);
          if (steps.length) {
            pushUndoSnapshot();
            const start = flangeOffFaceIfNeeded(port);
            let current = start.port;
            let last: Component | null = null;
            const notes: string[] = [];
            for (const step of steps) {
              const ends = step.spec.plantEndTypes;
              const nip = nippleIfNeeded(current, step.to > step.from ? ends?.[1] : ends?.[0]);
              start.note += nip.note;
              last = graph.addReducer(nip.port, step.spec, step.to > step.from);
              current = last.ports[1];
              const eccentric = (step.spec.lateralOffset ?? 0) > 0.01;
              notes.push(
                `${formatSize(step.from)} a ${formatSize(step.to)}${eccentric ? ' excéntrica (la spec no tiene concéntrica en esa medida)' : ''}`
              );
            }
            saveGraphToIndexedDb(graph.serialize());
            set({
              selectedPortId: current.id,
              selectedComponentId: last!.id,
              activeDirection: current.direction.clone().normalize(),
              nominalDiameter: nd,
              collidingComponentIds: detectClashes(graph).collidingComponentIds,
              version: get().version + 1,
              statusMessage: `${steps.length > 1 ? 'Reducciones' : nd > portNd ? 'Ampliación' : 'Reducción'} ${notes.join(' y ')}.${start.note}${geomWarn(steps[0].spec)}`
            });
            return;
          }
          set({
            nominalDiameter: nd,
            statusMessage: `La spec no tiene reducción entre ${formatSize(portNd)} y ${formatSize(nd)}: la boca activa sigue en ${formatSize(portNd)}.`
          });
          return;
        }
      }

      set({ nominalDiameter: nd, statusMessage: `Diámetro activo: ${formatSize(nd)}.` });
    },

    setNumpadValue: (val) => set({ numpadValue: val }),

    appendNumpadDigit: (digit) => {
      const current = get().numpadValue;
      if (digit === '.' && current.includes('.')) return;
      if (current === '0' && digit !== '.') {
        set({ numpadValue: digit });
      } else {
        set({ numpadValue: current + digit });
      }
    },

    backspaceNumpad: () => {
      const current = get().numpadValue;
      if (current.length <= 1) {
        set({ numpadValue: '0' });
      } else {
        set({ numpadValue: current.slice(0, -1) });
      }
    },

    quickAddNumpad: (amount) => {
      const currentNum = parseFloat(get().numpadValue) || 0;
      const newNum = Math.max(0, currentNum + amount);
      set({ numpadValue: newNum.toString() });
    },

    clearNumpad: () => set({ numpadValue: '0' }),

    setSelectedPortId: (portId) => {
      if (!portId) {
        set({ selectedPortId: null });
        return;
      }
      if (useEquipmentStore.getState().selectedEquipmentId) useEquipmentStore.getState().setSelectedEquipmentId(null);
      if (useStructureStore.getState().selectedStructureId) useStructureStore.getState().setSelectedStructureId(null);
      const port = get().graph.ports.get(portId);
      if (port) {
        set({
          selectedPortId: port.id,
          selectedComponentId: port.componentId,
          activeDirection: port.direction.clone().normalize(),
          nominalDiameter: port.connectedJointId ? get().nominalDiameter : port.nominalDiameter || get().nominalDiameter,
          statusMessage: `Boca activa: ${port.index === 3 ? 'ramal' : 'línea'} de ${formatSize(port.nominalDiameter)}, sale ${dirName(port.direction)}.`
        });
      } else {
        set({ selectedPortId: portId });
      }
    },

    setSelectedComponentId: (compId) => {
      if (!compId) {
        set({ selectedComponentId: null, selectedSupportId: null });
        return;
      }
      if (get().selectedSupportId) set({ selectedSupportId: null });
      if (useEquipmentStore.getState().selectedEquipmentId) useEquipmentStore.getState().setSelectedEquipmentId(null);
      if (useStructureStore.getState().selectedStructureId) useStructureStore.getState().setSelectedStructureId(null);
      const comp = get().graph.components.get(compId);
      if (!comp) {
        set({ selectedComponentId: null });
        return;
      }
      // Si el componente tiene algún puerto libre, seleccionarlo automáticamente como puerto activo
      const openPort = comp.ports.find((p) => !p.connectedJointId && !p.nozzleConnection);
      if (openPort) {
        set({
          selectedComponentId: comp.id,
          selectedPortId: openPort.id,
          activeDirection: openPort.direction.clone().normalize(),
          nominalDiameter: openPort.nominalDiameter || get().nominalDiameter,
          statusMessage: `Elegido: ${comp.parameters.description || pieceName(comp.type)}. Su boca libre quedó activa.`
        });
      } else {
        set({
          selectedComponentId: comp.id,
          statusMessage: `Elegido: ${comp.parameters.description || pieceName(comp.type)}.`
        });
      }
    },

    selectPortAndAlign: (portId) => {
      const port = get().graph.ports.get(portId);
      if (!port) return;
      if (useEquipmentStore.getState().selectedEquipmentId) useEquipmentStore.getState().setSelectedEquipmentId(null);
      if (useStructureStore.getState().selectedStructureId) useStructureStore.getState().setSelectedStructureId(null);
      set({
        selectedPortId: port.id,
        selectedComponentId: port.componentId,
        activeDirection: port.direction.clone().normalize(),
        nominalDiameter: port.nominalDiameter || get().nominalDiameter,
        statusMessage: `Boca activa: ${port.index === 3 ? 'ramal' : 'línea'} de ${formatSize(port.nominalDiameter)}, sale ${dirName(port.direction)}.`
      });
    },

    cycleOpenPort: () => {
      const { graph, selectedPortId } = get();
      const openPorts = graph.getOpenPorts();
      if (openPorts.length === 0) {
        set({ statusMessage: 'No hay bocas libres en el modelo.' });
        return;
      }
      const currentIndex = openPorts.findIndex((p) => p.id === selectedPortId);
      const nextPort = openPorts[(currentIndex + 1) % openPorts.length];
      set({
        selectedPortId: nextPort.id,
        selectedComponentId: nextPort.componentId,
        activeDirection: nextPort.direction.clone().normalize(),
        nominalDiameter: nextPort.nominalDiameter || get().nominalDiameter,
        statusMessage: `Boca ${((currentIndex + 1) % openPorts.length) + 1} de ${openPorts.length}: ${nextPort.index === 3 ? 'ramal' : 'línea'} de ${formatSize(nextPort.nominalDiameter)}.`
      });
    },

    rotateSelectedComponent: (angleDeg = 90) => {
      const { graph, selectedComponentId, selectedPortId } = get();
      const targetId =
        selectedComponentId || (selectedPortId ? graph.ports.get(selectedPortId)?.componentId || null : null);
      if (!targetId) {
        set({ statusMessage: 'Elegí una te, un codo o una válvula para girar.' });
        return;
      }
      try {
        pushUndoSnapshot();
        const updated = graph.rotateComponentAroundRun(targetId, angleDeg);
        if (!updated) {
          undoSnapshots.pop();
          set({ canUndo: undoSnapshots.length > 0, statusMessage: 'Esta pieza no se puede girar sobre el caño.' });
          return;
        }
        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        const activePort = selectedPortId ? graph.ports.get(selectedPortId) : null;
        set({
          activeDirection: activePort ? activePort.direction.clone().normalize() : get().activeDirection,
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage:
            updated.type === 'VALVE' || updated.type === 'INSTRUMENT'
              ? `${updated.type === 'VALVE' ? 'Volante' : 'Cabezal'} girado ${angleDeg}°: ahora queda a ${Math.round(updated.parameters.stemAngle ?? 0)}° de la vertical.`
              : `${updated.type === 'TEE' ? 'Ramal de te' : 'Codo'} girado ${angleDeg}° alrededor del caño.`
        });
      } catch (e: unknown) {
        set({ statusMessage: (e as Error).message });
      }
    },

    flipSelectedComponent: () => {
      const { graph, selectedComponentId, selectedPortId } = get();
      const comp = selectedComponentId ? graph.components.get(selectedComponentId) : null;
      const kind = comp ? graph.flipKind(comp.id) : null;
      if (!comp || !kind) {
        set({ statusMessage: 'Se pueden dar vuelta bridas, válvulas y reducciones excéntricas.' });
        return;
      }
      if (kind === 'reducer' && graph.closesLoopThrough(comp.id, comp.ports[1].id)) {
        set({ statusMessage: 'No se puede dar vuelta: la línea cierra un circuito y la salida de la reducción se corre.' });
        return;
      }
      pushUndoSnapshot();
      const res = graph.flipComponent(comp.id);
      if (!res) return;
      saveGraphToIndexedDb(graph.serialize());
      const active = selectedPortId ? graph.ports.get(selectedPortId) : null;
      const warn = res.problems.length ? ` ⚠ ${res.problems[0]}` : '';
      const message =
        kind === 'flange'
          ? 'Brida dada vuelta: la cara quedó del otro lado.'
          : kind === 'valve'
            ? 'Válvula invertida: cambió el sentido de flujo.'
            : `Excéntrica con el plano hacia ${graph.reducerFlatSide(comp.id) ?? 'el otro lado'}; lo conectado a la salida se corrió.`;
      set({
        activeDirection: active ? active.direction.clone().normalize() : get().activeDirection,
        collidingComponentIds: detectClashes(graph).collidingComponentIds,
        version: get().version + 1,
        statusMessage: message + warn
      });
    },

    updateSelectedPipeLength: (newLengthMm: number) => {
      const { graph, selectedComponentId, selectedPortId } = get();
      const targetId =
        selectedComponentId || (selectedPortId ? graph.ports.get(selectedPortId)?.componentId || null : null);
      if (!targetId || isNaN(newLengthMm) || newLengthMm <= 10) return;

      if (graph.components.get(targetId)?.type !== 'PIPE') {
        set({ statusMessage: 'Elegí un caño para cambiarle el largo.' });
        return;
      }
      get().stretchPipe(targetId, newLengthMm, 'start');
    },

    updatePipeEndFinishes: (componentId, endFinish1, endFinish2) => {
      const { graph } = get();
      pushUndoSnapshot();
      const updated = graph.updatePipeEndFinishes(componentId, endFinish1, endFinish2);
      if (!updated) return;
      saveGraphToIndexedDb(graph.serialize());
      set({
        version: get().version + 1,
        statusMessage: `Extremos del caño: ${endFinish1} / ${endFinish2}.`
      });
    },

    setFieldWeld: (jointId, kind, allowanceMm) => {
      const { graph } = get();
      pushUndoSnapshot();
      const joint = graph.setFieldWeld(jointId, kind, allowanceMm);
      if (!joint) return;
      saveGraphToIndexedDb(graph.serialize());
      set({
        version: get().version + 1,
        statusMessage: kind
          ? `Soldadura de campo ${kind}${kind === 'FFW' ? ` (sobrelargo ${joint.fieldAllowanceMm} mm)` : ''}: corta el spool.`
          : 'Soldadura de taller: las dos piezas quedan en el mismo spool.'
      });
    },

    toggleSpoolView: () => set((st) => ({ spoolView: !st.spoolView, version: st.version + 1 })),
    toggleSpools: () => set((st) => ({ isSpoolsOpen: !st.isSpoolsOpen })),

    bulkUpdateMetadata: (changes) => {
      const { graph } = get();
      const valid = changes.filter((c) => graph.components.has(c.id));
      if (!valid.length) return;
      pushUndoSnapshot();
      for (const c of valid) graph.updateComponentMetadata(c.id, c.metadata);
      saveGraphToIndexedDb(graph.serialize());
      set({ version: get().version + 1, statusMessage: `Datos guardados en ${valid.length} pieza${valid.length === 1 ? '' : 's'}.` });
    },

    updateComponentMetadata: (componentId, metadata) => {
      const { graph } = get();
      pushUndoSnapshot();
      const updated = graph.updateComponentMetadata(componentId, metadata);
      if (!updated) return;
      saveGraphToIndexedDb(graph.serialize());
      set({
        version: get().version + 1,
        statusMessage: `Datos guardados: ${pieceNameLower(updated.type)}${metadata.nippleTag || metadata.lineNumber ? ` ${metadata.nippleTag || metadata.lineNumber}` : ''}.`
      });
    },

    splitSelectedPipeWithFitting: (fittingType, offsetMm, branchDir) => {
      const { graph, specReader, selectedComponentId, specCode, activeDirection } = get();
      if (!specReader || !selectedComponentId) {
        set({ statusMessage: 'Elegí primero un caño para partirlo.' });
        return;
      }
      const pipeComp = graph.components.get(selectedComponentId);
      if (!pipeComp || pipeComp.type !== 'PIPE') {
        set({ statusMessage: 'La pieza elegida no es un caño.' });
        return;
      }

      const nd = pipeComp.parameters.nominalDiameter || get().nominalDiameter;
      const pipeSpec = specReader.findPipe(nd, specCode);
      const fitSpec =
        fittingType === 'TEE'
          ? specReader.findTee(nd, specCode)
          : fittingType === 'VALVE'
          ? specReader.findValve(nd, specCode)
          : fittingType === 'INSTRUMENT'
          ? inlineInstrument(nd)
          : specReader.findFlange(nd, specCode);

      if (!pipeSpec || !fitSpec) {
        set({
          statusMessage:
            fittingType === 'INSTRUMENT'
              ? `No hay un instrumento en línea de ${formatSize(nd)} que se pueda bridar con ${specCode}.`
              : `La spec no tiene ${pieceNameLower(fittingType)} de ${formatSize(nd)}.`
        });
        return;
      }

      const cls = fitSpec.pressureClass;
      const gasketSpec = specReader.findGasket(nd, specCode, { pressureClass: cls });
      const boltSetSpec = specReader.findBoltSet(nd, specCode, { pressureClass: cls });
      const flangeSpec = fittingType === 'TEE' ? null : specReader.findFlange(nd, specCode, { connectToEndType: 'PL', pressureClass: cls });

      try {
        pushUndoSnapshot();
        const result = graph.splitPipeWithFitting(pipeComp.id, fitSpec, pipeSpec, {
          offsetMm,
          branchDir: branchDir || activeDirection,
          gasketSpec,
          boltSetSpec,
          flangeSpec
        });
        if (!result) return;

        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        const nextPort =
          result.fitting.type === 'TEE' && result.fitting.ports[2]
            ? result.fitting.ports[2]
            : result.pipe2.ports[1];

        set({
          selectedComponentId: result.fitting.id,
          selectedPortId: nextPort.id,
          activeDirection: nextPort.direction.clone().normalize(),
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: `Caño partido en dos (${Math.round(result.pipe1.parameters.cutLength || 0)} mm y ${Math.round(result.pipe2.parameters.cutLength || 0)} mm) con ${aPiece(fittingType)} en el medio.`
        });
      } catch (e: unknown) {
        set({ statusMessage: (e as Error).message });
      }
    },

    setLineNumber: (tag) => {
      const { graph } = get();
      const next = tag.trim();
      const old = graph.activeLineNumber;
      if (!next || next === old) return set({ lineNumber: old });
      // Lo trazado hasta acá se queda con su número; con el número de arranque todavía no tenía uno
      const loose = [...graph.components.values()].filter((c) => !c.parameters.lineNumber);
      const keeps = loose.length > 0 && old !== DEFAULT_LINE;
      if (keeps) for (const c of loose) c.parameters.lineNumber = old;
      graph.activeLineNumber = next;
      if (graph.components.size) saveGraphToIndexedDb(graph.serialize());
      set({
        lineNumber: next,
        version: get().version + 1,
        statusMessage: keeps
          ? `Línea activa: ${next}, para los tramos nuevos. Lo ya trazado, y lo que lo continúe, sigue en ${old}: se cambia en Piezas y cortes.`
          : `Línea activa: ${next}`
      });
    },

    applyPcfBatchResult: (batch, mode) => {
      const importedGraph = batch.graph;
      const openPorts = importedGraph.getOpenPorts();
      const lastPort = openPorts.length > 0 ? openPorts[openPorts.length - 1] : null;
      const collisions = detectClashes(importedGraph);
      const importedLines = new Set(batch.importedFiles.flatMap((f) => f.lineReferences));

      if (mode === 'integrate') {
        if (batch.totalComponentsAdded > 0) pushUndoSnapshot();
        saveGraphToIndexedDb(importedGraph.serialize());
      } else {
        undoSnapshots = [];
        redoSnapshots = [];
      }

      const nextHidden = new Set(get().hiddenLines);
      if (mode === 'replace') nextHidden.clear();
      else {
        for (const l of importedLines) nextHidden.delete(l);
      }

      const fileCount = batch.importedFiles.length;
      const lineList = [...importedLines].filter(Boolean);
      const lineSummary =
        lineList.length === 1
          ? `línea ${lineList[0]}`
          : lineList.length > 1
            ? `${lineList.length} líneas (${lineList.slice(0, 4).join(', ')}${lineList.length > 4 ? '…' : ''})`
            : '';
      const dupMsg =
        batch.duplicateSkippedCount > 0
          ? ` ${batch.duplicateSkippedCount} pieza${batch.duplicateSkippedCount > 1 ? 's' : ''} repetida${batch.duplicateSkippedCount > 1 ? 's' : ''} omitida${batch.duplicateSkippedCount > 1 ? 's' : ''}.`
          : '';
      const skippedMsg = Object.keys(batch.skipped).length
        ? ` Omitidos (Plant los regenera): ${Object.entries(batch.skipped).map(([k, n]) => `${n} ${k}`).join(', ')}.`
        : '';
      const warnMsg = batch.warnings.length ? ` Avisos: ${batch.warnings.slice(0, 3).join(' ')}${batch.warnings.length > 3 ? '…' : ''}` : '';

      const statusMessage =
        mode === 'integrate'
          ? `Integrados ${fileCount} PCF (+${batch.totalComponentsAdded} piezas, ${batch.totalPipesAdded} caños${lineSummary ? `, ${lineSummary}` : ''}).${dupMsg}${skippedMsg}${warnMsg}`
          : fileCount === 1
            ? `"${batch.importedFiles[0].name}" cargado (${batch.totalComponentsAdded} piezas, ${batch.totalPipesAdded} caños${lineSummary ? `, ${lineSummary}` : ''}, ${openPorts.length} bocas libres).${skippedMsg}${warnMsg}`
            : `${fileCount} PCF cargados juntos (${batch.totalComponentsAdded} piezas, ${batch.totalPipesAdded} caños${lineSummary ? `, ${lineSummary}` : ''}, ${openPorts.length} bocas libres).${dupMsg}${skippedMsg}${warnMsg}`;

      set({
        graph: importedGraph,
        lineNumber: importedGraph.activeLineNumber || get().lineNumber,
        selectedPortId: lastPort ? lastPort.id : null,
        nominalDiameter: lastPort ? lastPort.nominalDiameter : get().nominalDiameter,
        selectedComponentId: lastPort ? lastPort.componentId : null,
        selectedSupportId: null,
        activeDirection: lastPort ? lastPort.direction.clone().normalize() : new THREE.Vector3(1, 0, 0),
        collidingComponentIds: collisions.collidingComponentIds,
        isolation: null,
        hiddenLines: nextHidden,
        sectionBox: null,
        version: get().version + 1,
        triggerFrameAll: get().triggerFrameAll + 1,
        statusMessage,
        ...(mode === 'replace' ? { canUndo: false, canRedo: false } : {})
      });
    },

    importPcfBatch: (files, mode) => {
      try {
        const { specReader, specCode, graph } = get();
        const batch = PcfImporter.importBatch(files, {
          baseGraph: mode === 'integrate' ? graph : null,
          specReader,
          activeSpec: specCode,
          connectionRules: graph.connectionRules
        });
        if (batch.totalComponentsAdded === 0 && batch.duplicateSkippedCount === 0) {
          const msg =
            files.length === 1
              ? `"${files[0].name}" no tiene piezas de PCF que se puedan leer.`
              : 'Los archivos seleccionados no tienen piezas de PCF que se puedan leer.';
          set({ statusMessage: msg });
          return null;
        }
        get().applyPcfBatchResult(batch, mode);
        return batch;
      } catch (e: unknown) {
        set({ statusMessage: `No se pudo importar el PCF: ${(e as Error).message}` });
        return null;
      }
    },

    importPcfFile: (content, fileName) => {
      const batch = get().importPcfBatch([{ name: fileName, content }], 'replace');
      return batch ? batch.graph.serialize() : null;
    },

    deleteSelectedComponent: () => {
      const { graph, selectedComponentId, selectedPortId } = get();
      const targetId =
        selectedComponentId || (selectedPortId ? graph.ports.get(selectedPortId)?.componentId || null : null);
      if (!targetId) {
        set({ statusMessage: 'Elegí una pieza para borrarla.' });
        return;
      }
      pushUndoSnapshot();
      const removed = graph.removeComponent(targetId);
      saveGraphToIndexedDb(graph.serialize());
      const openPorts = graph.getOpenPorts();
      const nextPort = openPorts.length > 0 ? openPorts[openPorts.length - 1] : null;
      const collisions = detectClashes(graph);
      set({
        selectedComponentId: nextPort ? nextPort.componentId : null,
        selectedPortId: nextPort ? nextPort.id : null,
        activeDirection: nextPort ? nextPort.direction.clone().normalize() : get().activeDirection,
        collidingComponentIds: collisions.collidingComponentIds,
        version: get().version + 1,
        statusMessage: removed
          ? `${pieceName(removed.type)} de ${formatSize(removed.parameters.nominalDiameter)} borrada del modelo.`
          : 'Pieza borrada.'
      });
    },

    setCameraViewPreset: (preset) => {
      const seq = (get().cameraViewPreset?.seq || 0) + 1;
      switch (preset) {
        case 'TOP':
          set({ cameraViewPreset: { azimuth: Math.PI, polar: 0.02, seq } });
          break;
        case 'FRONT':
          set({ cameraViewPreset: { azimuth: Math.PI, polar: Math.PI / 2 - 0.02, seq } });
          break;
        case 'RIGHT':
          set({ cameraViewPreset: { azimuth: Math.PI / 2, polar: Math.PI / 2 - 0.02, seq } });
          break;
        case 'ISO':
        default:
          set({ cameraViewPreset: { azimuth: -Math.PI / 4, polar: Math.PI / 3, seq } });
          break;
      }
    },

    setSnappedPortId: (portId) => set({ snappedPortId: portId }),

    startFromNozzle: (position, direction, nominalDiameter, label, nozzleInfo) => {
      const { graph, specReader, specCode } = get();
      if (!specReader) return;

      const start = position.clone();
      const dir = direction.clone().normalize();
      if (useEquipmentStore.getState().selectedEquipmentId) useEquipmentStore.getState().setSelectedEquipmentId(null);
      if (useStructureStore.getState().selectedStructureId) useStructureStore.getState().setSelectedStructureId(null);

      // Si ya hay un puerto vinculado o pegado a esa boquilla, continuamos desde la boca libre de ese tramo
      const existing = graph.findPortAtNozzle(nozzleInfo?.equipmentId, nozzleInfo?.nozzleId, start);
      if (existing) {
        if (!existing.connectedJointId && !existing.nozzleConnection) {
          set({
            selectedPortId: existing.id,
            selectedComponentId: existing.componentId,
            activeDirection: existing.direction.clone().normalize(),
            nominalDiameter: existing.nominalDiameter || nominalDiameter,
            statusMessage: `Boca activa en ${label} (${formatSize(existing.nominalDiameter)}).`
          });
          return;
        }
        const runIds = new Set(graph.connectedRun(existing.componentId));
        const openInRun = graph.getOpenPorts().filter((p) => runIds.has(p.componentId));
        if (openInRun.length > 0) {
          const next = openInRun[openInRun.length - 1];
          set({
            selectedPortId: next.id,
            selectedComponentId: next.componentId,
            activeDirection: next.direction.clone().normalize(),
            nominalDiameter: next.nominalDiameter || nominalDiameter,
            statusMessage: `Boquilla ${label} ya conectada. Boca libre del tramo activada (${formatSize(next.nominalDiameter)}).`
          });
          return;
        }
        set({
          selectedComponentId: existing.componentId,
          statusMessage: `La boquilla ${label} ya está conectada.`
        });
        return;
      }

      const pipeSpec =
        specReader.findPipe(nominalDiameter, specCode) ??
        specReader.findPipe(get().nominalDiameter, specCode);
      if (!pipeSpec) {
        set({ statusMessage: `La spec no tiene caño de ${formatSize(nominalDiameter)} para ${label}.` });
        return;
      }

      const nd = pipeSpec.nominalDiameter;
      const flangeSpec = specReader.findFlange(nd, specCode, {
        pressureClass: nozzleInfo?.pressureClass
      });
      const gasketSpec = flangeSpec
        ? specReader.findGasket(nd, specCode, { pressureClass: nozzleInfo?.pressureClass || flangeSpec.pressureClass })
        : null;
      const boltSetSpec = flangeSpec
        ? specReader.findBoltSet(nd, specCode, { pressureClass: nozzleInfo?.pressureClass || flangeSpec.pressureClass })
        : null;

      const initLen = Math.max(400, Math.round(pipeSpec.outerDiameter * 4));
      pushUndoSnapshot();
      let pipe: Component;
      let note = '';
      if (flangeSpec) {
        const flg = graph.addNozzleMatingFlange(start, dir, flangeSpec, gasketSpec, boltSetSpec, nozzleInfo);
        const pipeStart = flg.ports[1].position.clone();
        const pipeEnd = pipeStart.clone().addScaledVector(dir, initLen);
        pipe = graph.addPipe(pipeStart, pipeEnd, pipeSpec, initLen);
        graph.connectPorts(flg.ports[1].id, pipe.ports[0].id);
        note = ` (con contrabrida${gasketSpec ? ', junta y bulones' : ''})`;
      } else {
        const end = start.clone().addScaledVector(dir, initLen);
        pipe = graph.addPipe(start, end, pipeSpec, initLen);
        if (nozzleInfo) pipe.ports[0].nozzleConnection = { ...nozzleInfo };
      }

      saveGraphToIndexedDb(graph.serialize());
      const collisions = detectClashes(graph);
      set({
        selectedPortId: pipe.ports[1].id,
        selectedComponentId: pipe.id,
        activeDirection: dir.clone(),
        nominalDiameter: pipeSpec.nominalDiameter,
        collidingComponentIds: collisions.collidingComponentIds,
        canUndo: true,
        version: get().version + 1,
        statusMessage: `Tramo de ${initLen} mm iniciado desde boquilla ${label} (${formatSize(pipeSpec.nominalDiameter)})${note}.`
      });
    },

    applyRouting: (from = 'centro') => {
      const {
        graph,
        specReader,
        numpadValue,
        activeDirection,
        nominalDiameter,
        selectedPortId,
        specCode
      } = get();

      if (!specReader) return;

      const lengthMm = parseFloat(numpadValue);
      if (isNaN(lengthMm) || lengthMm <= 0) {
        set({ statusMessage: 'Largo inválido: escribí un valor mayor a cero, en milímetros.' });
        return;
      }

      const pipeSpec = specReader.findPipe(nominalDiameter, specCode);
      if (!pipeSpec) {
        set({ statusMessage: `La spec no tiene caño de ${formatSize(nominalDiameter)}.` });
        return;
      }

      // Niple recomendado: por debajo de max(50 mm, 2 * OD) se avisa
      const minNipple = Math.max(50, 2 * pipeSpec.outerDiameter);

      // Sin boca activa (se tocó el fondo) no se elige una por el usuario
      if (!selectedPortId && graph.components.size > 0) {
        set({ statusMessage: 'Tocá una boca libre para seguir trazando desde ahí.' });
        return;
      }

      // Determinar puerto de inicio (prioridad estricta al puerto activo seleccionado)
      let connectingPort = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!connectingPort || connectingPort.connectedJointId) {
        const openPorts = graph.getOpenPorts();
        if (openPorts.length > 0) {
          connectingPort = openPorts[openPorts.length - 1];
        } else {
          connectingPort = null;
        }
      }

      const dir = activeDirection.clone().normalize();
      // De centro a centro: siguiendo derecho desde un accesorio, el largo se cuenta desde su centro
      const legStart = connectingPort?.position.clone();
      const legFrom = connectingPort ? legReference(graph, connectingPort)?.name ?? 'la boca' : 'la boca';
      const advance = connectingPort && from === 'centro' ? advanceAlong(graph, connectingPort, dir) : 0;
      if (advance > 0 && lengthMm - advance <= MIN_PIPE_MM) {
        set({
          statusMessage: `${Math.round(lengthMm)} mm no alcanza: de ${legFrom} a la boca ya hay ${Math.round(advance)} mm.`
        });
        return;
      }

      // Saliendo de una cara de brida: primero la brida de la spec (AutoFlange de Plant)
      let snapshotTaken = false;
      const snap = () => {
        if (!snapshotTaken) {
          pushUndoSnapshot();
          snapshotTaken = true;
        }
      };
      let autoNote = '';
      if (connectingPort && isFaceEnd(connectingPort)) {
        snap();
        const res = flangeOffFaceIfNeeded(connectingPort);
        connectingPort = res.port;
        autoNote = res.note;
      }

      // CASO 1: Tramo inicial desde el origen si no hay caños
      if (!connectingPort) {
        snap();
        const startPoint = new THREE.Vector3(0, 0, 0);
        const endPoint = startPoint.clone().add(dir.clone().multiplyScalar(lengthMm));
        const pipe = graph.addPipe(startPoint, endPoint, pipeSpec, lengthMm);
        
        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        set({
          selectedPortId: pipe.ports[1].id,
          selectedComponentId: pipe.id,
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: `Primer tramo de ${lengthMm} mm trazado.`
        });
        return;
      }

      // CASO 2: Conexión a un puerto existente
      const startPoint = connectingPort.position.clone();
      const incomingDirection = connectingPort.direction.clone();
      const prevComponent = graph.components.get(connectingPort.componentId);

      const dot = incomingDirection.dot(dir);
      // Hasta 5° la unión absorbe el quiebre (pendientes); con más hace falta un codo
      const isStraight = dot > Math.cos(THREE.MathUtils.degToRad(5));
      const isOpposed = dot < -0.99;

      if (isOpposed) {
        set({
          statusMessage: 'No se puede volver hacia atrás (180°). Elegí otra dirección.'
        });
        return;
      }

      if (isStraight) {
        // Continuación recta: el mismo caño se estira mientras entre en una barra, sin inventar una soldadura
        if (prevComponent?.type === 'PIPE' && prevComponent.catalogId === String(pipeSpec.pnpid) && prevComponent.specCode === pipeSpec.specCode && dot > 0.99999) {
          const total = prevComponent.ports[0].position.distanceTo(prevComponent.ports[1].position) + lengthMm;
          if (total <= STOCK_PIPE_MM) {
            snap();
            graph.updatePipeLength(prevComponent.id, total, connectingPort.id === prevComponent.ports[0].id ? 'end' : 'start');
            saveGraphToIndexedDb(graph.serialize());
            set({
              selectedPortId: connectingPort.id,
              selectedComponentId: prevComponent.id,
              collidingComponentIds: detectClashes(graph).collidingComponentIds,
              version: get().version + 1,
              statusMessage: `Caño estirado ${Math.round(lengthMm)} mm: ahora mide ${Math.round(total)} mm.`
            });
            return;
          }
        }
        // Lo que ya ocupan el accesorio y, si entró, la brida automática
        const used = legStart ? advance + Math.max(0, startPoint.clone().sub(legStart).dot(dir)) : 0;
        const net = lengthMm - used;
        if (net <= MIN_PIPE_MM) {
          if (snapshotTaken) {
            get().undo();
            redoSnapshots.pop();
          }
          set({ canRedo: redoSnapshots.length > 0, statusMessage: `${Math.round(lengthMm)} mm no alcanza: hasta donde empieza el caño ya hay ${Math.round(used)} mm.` });
          return;
        }
        snap();
        const endPoint = startPoint.clone().add(dir.clone().multiplyScalar(net));
        const pipe = graph.addPipe(startPoint, endPoint, pipeSpec, net);
        graph.connectPorts(connectingPort.id, pipe.ports[0].id);

        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        set({
          selectedPortId: pipe.ports[1].id,
          selectedComponentId: pipe.id,
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage:
            used > 0.5
              ? `Caño de ${Math.round(net)} mm: ${Math.round(lengthMm)} mm desde ${legFrom}, menos ${Math.round(used)} mm de avance.${autoNote}`
              : `Caño de ${lengthMm} mm agregado.${autoNote}`
        });
        return;
      }

      // CASO 3: Giro angular (de eje a eje - vértice V)
      // Calcular ángulo de deflexión entre la dirección entrante (uIn) y saliente (dir)
      const uIn = incomingDirection.clone().normalize();
      const uOut = dir.clone().normalize();
      const bendAngleRad = Math.acos(THREE.MathUtils.clamp(uIn.dot(uOut), -1, 1));
      const bendAngleDeg = THREE.MathUtils.radToDeg(bendAngleRad);

      // Codo de catálogo si el giro da 45° o 90° (con tolerancia); si no, recortado al ángulo
      const turn = elbowForTurn(nominalDiameter, bendAngleDeg, connectingPort);
      if ('error' in turn) {
        set({ statusMessage: turn.error });
        return;
      }
      const elbowSpec = turn.spec;
      const takeOff = turn.takeOff;
      const addElbow = (placement: Parameters<typeof graph.addElbow>[0]) => {
        const elbow = graph.addElbow(placement, elbowSpec);
        if (turn.trimmedFrom) {
          elbow.parameters.trimmedFrom = turn.trimmedFrom;
          elbow.parameters.takeOff = takeOff;
          elbow.parameters.description = `${elbowSpec.shortDescription} · recortado a ${bendAngleDeg.toFixed(1)}°`;
        }
        return elbow;
      };

      let pStart = startPoint.clone();
      let vertex = startPoint.clone();
      let canCutPreviousPipe = false;
      const prevPipeComp = prevComponent;

      // El caño anterior se acorta para que el vértice quede en su punta. La boca activa puede ser
      // cualquiera de las dos: el extremo que queda quieto es el otro
      const farPort = prevPipeComp?.type === 'PIPE' ? prevPipeComp.ports.find((p) => p.id !== connectingPort!.id) : undefined;
      const prevLength = farPort ? farPort.position.distanceTo(startPoint) : 0;
      const fit = trimmedLength(connectingPort, takeOff);
      if (farPort && fit.net !== null) {
        canCutPreviousPipe = true;
        pStart = farPort.position.clone();
        if (fit.net < minNipple) autoNote += ` ⚠ Niple de ${Math.round(fit.net)} mm: corto para soldar.`;
      } else if (farPort && fit.net === null) {
        if (!fit.olet && !snapshotTaken) {
          // Correr el codo hacia adelante cambiaría la medida de centro a centro del tramo anterior
          set({
            statusMessage: `El caño anterior mide ${Math.round(prevLength)} mm y el codo ocupa ${Math.round(takeOff)} mm hasta su centro: alargalo a más de ${Math.ceil(takeOff + MIN_PIPE_MM)} mm.`
          });
          return;
        }
        if (fit.olet) autoNote += ` El codo va después del caño, que tiene una derivación en la punta: ese tramo queda ${Math.round(takeOff)} mm más largo.`;
      }

      if (!canCutPreviousPipe) {
        vertex = startPoint.clone().add(uIn.clone().multiplyScalar(takeOff));
        pStart = startPoint.clone();
      }

      if (lengthMm - takeOff <= MIN_PIPE_MM) {
        set({
          statusMessage: `${Math.round(lengthMm)} mm no alcanza: el codo ocupa ${Math.round(takeOff)} mm desde su centro.`
        });
        return;
      }

      let pNext = vertex.clone().add(uOut.clone().multiplyScalar(lengthMm));

      try {
        snap();

        if (!canCutPreviousPipe) {
          const nip = nippleIfNeeded(connectingPort, elbowSpec.plantEndTypes?.[0]);
          autoNote += nip.note;
          if (nip.port !== connectingPort) {
            connectingPort = nip.port;
            pStart = nip.port.position.clone();
            vertex = pStart.clone().addScaledVector(uIn, takeOff);
            pNext = vertex.clone().addScaledVector(uOut, lengthMm);
          }
        }

        if (canCutPreviousPipe && prevPipeComp) {
          const netIncoming = prevLength - takeOff;
          const placement = calculateElbowPlacement(pStart, vertex, pNext, takeOff, elbowSpec.radius);
          graph.updatePipeLength(prevPipeComp.id, netIncoming, connectingPort.id === prevPipeComp.ports[0].id ? 'end' : 'start');
          const elbow = addElbow(placement);
          graph.connectPorts(connectingPort.id, elbow.ports[0].id);

          const netOutgoing = placement.netLengthOutgoing;
          const pipeOut = graph.addPipe(placement.cutPoint2, pNext, pipeSpec, netOutgoing);
          graph.connectPorts(elbow.ports[1].id, pipeOut.ports[0].id);

          saveGraphToIndexedDb(graph.serialize());
          const collisions = detectClashes(graph);
          set({
            selectedPortId: pipeOut.ports[1].id,
            selectedComponentId: pipeOut.id,
            collidingComponentIds: collisions.collidingComponentIds,
            version: get().version + 1,
            statusMessage: `${elbowSpec.shortDescription}: el caño anterior quedó en ${Math.round(netIncoming)} mm y el nuevo en ${Math.round(netOutgoing)} mm.${autoNote}${geomWarn(elbowSpec)}`
          });
        } else {
          const placement = calculateElbowPlacement(pStart, vertex, pNext, takeOff, elbowSpec.radius);
          const elbow = addElbow(placement);
          graph.connectPorts(connectingPort.id, elbow.ports[0].id);

          const netOutgoing = placement.netLengthOutgoing;
          const pipeOut = graph.addPipe(placement.cutPoint2, pNext, pipeSpec, netOutgoing);
          graph.connectPorts(elbow.ports[1].id, pipeOut.ports[0].id);

          saveGraphToIndexedDb(graph.serialize());
          const collisions = detectClashes(graph);
          set({
            selectedPortId: pipeOut.ports[1].id,
            selectedComponentId: pipeOut.id,
            collidingComponentIds: collisions.collidingComponentIds,
            version: get().version + 1,
            statusMessage: `${elbowSpec.shortDescription}: caño nuevo de ${Math.round(netOutgoing)} mm.${autoNote}${geomWarn(elbowSpec)}`
          });
        }
      } catch (e: unknown) {
        const err = e as Error;
        set({ statusMessage: `No se pudo calcular el codo: ${err.message}` });
      }
    },

    startConnectPicking: () => {
      const { graph, selectedPortId, connectPicking } = get();
      if (connectPicking) {
        get().cancelConnect();
        return;
      }
      const start = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!start || start.connectedJointId || start.nozzleConnection) {
        set({ statusMessage: 'Conectar: primero tocá la boca libre desde la que querés salir.' });
        return;
      }
      const freeNozzles = useEquipmentStore
        .getState()
        .items.filter((eq) => eq.visible)
        .reduce(
          (sum, eq) => sum + eq.nozzles.filter((n) => !graph.findPortAtNozzle(eq.id, n.id)).length,
          0
        );
      if (graph.getOpenPorts().length - 1 + freeNozzles < 1) {
        set({ statusMessage: 'Conectar: no hay otra boca libre ni boquilla disponible a la que llegar.' });
        return;
      }
      set({
        connectPicking: true,
        connectTargetId: null,
        connectTargetNozzle: null,
        connectRoutes: [],
        connectIndex: 0,
        statusMessage: 'Conectar: tocá en el modelo la boca libre o boquilla de equipo de destino.'
      });
    },

    pickConnectTarget: (portId) => {
      const { graph, specReader, selectedPortId, specCode } = get();
      const start = selectedPortId ? graph.ports.get(selectedPortId) : null;
      const target = graph.ports.get(portId);
      const fail = (statusMessage: string) => set({ connectTargetId: null, connectTargetNozzle: null, connectRoutes: [], connectIndex: 0, statusMessage });
      if (!specReader || !start || start.connectedJointId || start.nozzleConnection) return fail('Conectar: no hay una boca activa libre.');
      if (!target || target.connectedJointId || target.nozzleConnection) return fail('Conectar: esa boca ya está unida.');
      if (target.id === start.id || target.componentId === start.componentId) {
        return fail('Conectar: elegí una boca de otra pieza.');
      }
      if (isFaceEnd(start) || isFaceEnd(target)) {
        return fail('Conectar: una de las bocas es una cara de brida. Poné antes su contrabrida o un caño y volvé a intentar.');
      }
      const nd = start.nominalDiameter;
      if (target.nominalDiameter !== nd) {
        return fail(`Conectar: las bocas son de distinto diámetro (${nd}" y ${target.nominalDiameter}"). Poné antes una reducción.`);
      }
      const pipeSpec = specReader.findPipe(nd, specCode);
      const elbowSpec = specReader.findElbow(nd, 90, specCode, findOpts(start));
      if (!pipeSpec || !elbowSpec) return fail(`Conectar: la spec no tiene caño o codo de 90° en ${nd}".`);
      const takeOff = elbowSpec.takeOff || elbowSpec.radius || 76.2;
      const minNipple = Math.max(50, 2 * pipeSpec.outerDiameter);
      const routes = planConnectionRoutes(start.position, start.direction, target.position, target.direction, { takeOff, minNipple });
      if (routes.length === 0) {
        return fail('Conectar: no hay un recorrido a 90° entre esas bocas (están muy cerca, en ángulo o de espaldas). Trazá a mano.');
      }
      set({
        connectPicking: false,
        connectTargetId: target.id,
        connectTargetNozzle: null,
        connectRoutes: routes,
        connectIndex: 0,
        statusMessage: `Conectar: ${routes.length} recorrido${routes.length > 1 ? 's' : ''} posible${routes.length > 1 ? 's' : ''}. Elegí uno y confirmá.`
      });
    },

    pickConnectTargetNozzle: (target) => {
      const { graph, specReader, selectedPortId, specCode } = get();
      const start = selectedPortId ? graph.ports.get(selectedPortId) : null;
      const fail = (statusMessage: string) => set({ connectTargetId: null, connectTargetNozzle: null, connectRoutes: [], connectIndex: 0, statusMessage });
      if (!specReader || !start || start.connectedJointId || start.nozzleConnection) {
        return fail('Conectar: primero tocá la boca libre desde la que querés salir.');
      }
      if (isFaceEnd(start)) {
        return fail('Conectar: la boca activa es una cara de brida. Poné antes su contrabrida o un caño y volvé a intentar.');
      }
      const nozzlePos = new THREE.Vector3(...target.position);
      const nozzleDir = new THREE.Vector3(...target.direction).normalize();
      if (graph.findPortAtNozzle(target.equipmentId, target.nozzleId, nozzlePos)) {
        return fail(`Conectar: la boquilla ${target.equipmentTag} · ${target.nozzleTag} ya está conectada.`);
      }
      const nd = start.nominalDiameter;
      if (Math.abs(target.nominalDiameter - nd) > 1e-6) {
        return fail(`Conectar: la boca activa es ${nd}" y ${target.equipmentTag} · ${target.nozzleTag} es ${target.nominalDiameter}". Poné antes una reducción.`);
      }
      const pipeSpec = specReader.findPipe(nd, specCode);
      const elbowSpec = specReader.findElbow(nd, 90, specCode, findOpts(start));
      if (!pipeSpec || !elbowSpec) return fail(`Conectar: la spec no tiene caño o codo de 90° en ${nd}".`);
      const flangeSpec = specReader.findFlange(nd, specCode, { pressureClass: target.pressureClass });
      const gasketSpec = flangeSpec
        ? specReader.findGasket(nd, specCode, { pressureClass: target.pressureClass || flangeSpec.pressureClass })
        : null;
      const gap = flangeSpec ? gasketSpec?.gasketThicknessMm ?? 0 : 0;
      const span = flangeSpec ? flangeSpec.faceToFace || 63.5 : 0;
      const arrivalPos = nozzlePos.clone().addScaledVector(nozzleDir, gap + span);

      const takeOff = elbowSpec.takeOff || elbowSpec.radius || 76.2;
      const minNipple = Math.max(50, 2 * pipeSpec.outerDiameter);
      const routes = planConnectionRoutes(start.position, start.direction, arrivalPos, nozzleDir, { takeOff, minNipple });
      if (routes.length === 0) {
        return fail(`Conectar: no hay un recorrido a 90° hasta ${target.equipmentTag} · ${target.nozzleTag} (está muy cerca, en ángulo o de espaldas).`);
      }
      if (useEquipmentStore.getState().selectedEquipmentId) useEquipmentStore.getState().setSelectedEquipmentId(null);
      if (useStructureStore.getState().selectedStructureId) useStructureStore.getState().setSelectedStructureId(null);
      set({
        connectPicking: false,
        connectTargetId: null,
        connectTargetNozzle: target,
        connectRoutes: routes,
        connectIndex: 0,
        statusMessage: `Conectar a ${target.equipmentTag} · ${target.nozzleTag}: ${routes.length} recorrido${routes.length > 1 ? 's' : ''} posible${routes.length > 1 ? 's' : ''}. Elegí uno y confirmá.`
      });
    },

    focusEquipment: (equipmentId) => {
      const eq = useEquipmentStore.getState().items.find((item) => item.id === equipmentId);
      if (!eq) return;
      const points = equipmentWorldBounds(eq);
      set({
        focusRequest: { id: eq.id, seq: (get().focusRequest?.seq ?? 0) + 1, points }
      });
    },

    focusStructure: (structureId) => {
      const st = useStructureStore.getState().items.find((item) => item.id === structureId);
      if (!st) return;
      const points = structureWorldBounds(st);
      set({
        focusRequest: { id: st.id, seq: (get().focusRequest?.seq ?? 0) + 1, points }
      });
    },

    autoSnapAllSupports: () => {
      const equipment = useEquipmentStore.getState().items;
      const structures = useStructureStore.getState().items;
      editSupports((graph) => {
        const count = autoSnapSupportsToStructure(graph, equipment, structures);
        if (!count) {
          throw new Error('No hay soportes alineados sobre/bajo vigas, racks, sleepers o bases para ajustar.');
        }
        return `${count} soporte${count === 1 ? '' : 's'} ajustado${count === 1 ? '' : 's'} automáticamente al acero u hormigón.`;
      });
    },

    cycleConnectRoute: (delta) => {
      const n = get().connectRoutes.length;
      if (n) set({ connectIndex: (get().connectIndex + delta + n) % n });
    },

    cancelConnect: () => {
      if (!get().connectPicking && !get().connectRoutes.length) return;
      set({ connectPicking: false, connectTargetId: null, connectTargetNozzle: null, connectRoutes: [], connectIndex: 0, statusMessage: 'Conectar cancelado.' });
    },

    confirmConnect: () => {
      const { graph, specReader, specCode, connectRoutes, connectIndex, connectTargetId, connectTargetNozzle, selectedPortId, numpadValue } = get();
      const route = connectRoutes[connectIndex];
      const start = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!route || (!connectTargetId && !connectTargetNozzle) || !start) return;
      const undoBefore = undoSnapshots.length;
      const clear = { connectPicking: false, connectTargetId: null, connectTargetNozzle: null, connectRoutes: [], connectIndex: 0, numpadValue };
      // Todo el recorrido es un solo paso de deshacer; si un tramo falla no queda nada a medias
      const rollback = (why: string) => {
        if (undoSnapshots.length > undoBefore) {
          undoSnapshots.length = undoBefore + 1;
          get().undo();
          redoSnapshots.pop();
        }
        set({ ...clear, canRedo: redoSnapshots.length > 0, statusMessage: `Conectar: no se pudo armar el recorrido. ${why}` });
      };

      connectExecuting = true;
      try {
        set({ nominalDiameter: start.nominalDiameter });
        for (const leg of route.legs) {
          const before = get().version;
          set({ activeDirection: leg.dir.clone(), numpadValue: String(Math.round(leg.length * 100) / 100) });
          get().applyRouting('boca');
          if (get().version === before) return rollback(get().statusMessage);
        }
        const lastId = get().selectedPortId;
        let successMsg = `Bocas conectadas con ${route.legs.length} tramo${route.legs.length > 1 ? 's' : ''} y ${route.bends} codo${route.bends === 1 ? '' : 's'} (${Math.round(route.totalLength)} mm de eje a eje).`;
        try {
          if (!lastId) throw new Error('No quedó una boca para unir.');
          if (connectTargetNozzle) {
            if (undoSnapshots.length === undoBefore) pushUndoSnapshot();
            const nd = start.nominalDiameter;
            const nozzlePos = new THREE.Vector3(...connectTargetNozzle.position);
            const nozzleDir = new THREE.Vector3(...connectTargetNozzle.direction).normalize();
            const nozzleInfo: NozzleConnectionInfo = {
              equipmentId: connectTargetNozzle.equipmentId,
              equipmentTag: connectTargetNozzle.equipmentTag,
              nozzleId: connectTargetNozzle.nozzleId,
              nozzleTag: connectTargetNozzle.nozzleTag,
              pressureClass: connectTargetNozzle.pressureClass
            };
            const flangeSpec = specReader?.findFlange(nd, specCode, { pressureClass: connectTargetNozzle.pressureClass });
            if (flangeSpec) {
              const gasketSpec = specReader?.findGasket(nd, specCode, { pressureClass: connectTargetNozzle.pressureClass || flangeSpec.pressureClass });
              const boltSetSpec = specReader?.findBoltSet(nd, specCode, { pressureClass: connectTargetNozzle.pressureClass || flangeSpec.pressureClass });
              const flg = graph.addNozzleMatingFlange(nozzlePos, nozzleDir, flangeSpec, gasketSpec, boltSetSpec, nozzleInfo);
              graph.connectPorts(lastId, flg.ports[1].id);
              successMsg = `Conectado a ${connectTargetNozzle.equipmentTag} · ${connectTargetNozzle.nozzleTag} con contrabrida, ${route.legs.length} tramo${route.legs.length > 1 ? 's' : ''} y ${route.bends} codo${route.bends === 1 ? '' : 's'}.`;
            } else {
              const lastPort = graph.ports.get(lastId);
              if (!lastPort) throw new Error('No quedó una boca para unir.');
              lastPort.nozzleConnection = nozzleInfo;
              successMsg = `Conectado a ${connectTargetNozzle.equipmentTag} · ${connectTargetNozzle.nozzleTag} con ${route.legs.length} tramo${route.legs.length > 1 ? 's' : ''} y ${route.bends} codo${route.bends === 1 ? '' : 's'}.`;
            }
          } else {
            graph.connectPorts(lastId, connectTargetId!);
          }
        } catch (e) {
          return rollback((e as Error).message);
        }
        undoSnapshots.length = undoBefore + 1;
        saveGraphToIndexedDb(graph.serialize());
        const open = graph.getOpenPorts();
        const next = open.length ? open[open.length - 1] : null;
        set({
          ...clear,
          selectedPortId: next ? next.id : null,
          selectedComponentId: get().selectedComponentId,
          activeDirection: next ? next.direction.clone().normalize() : get().activeDirection,
          collidingComponentIds: detectClashes(graph).collidingComponentIds,
          version: get().version + 1,
          canUndo: true,
          statusMessage: successMsg
        });
      } finally {
        connectExecuting = false;
      }
    },

    openPieceMenu: (menu) => set({ pieceMenu: menu }),
    closePieceMenu: () => set({ pieceMenu: null }),

    stretchPipe: (componentId, newLengthMm, anchor) => {
      const { graph } = get();
      const comp = graph.components.get(componentId);
      if (!comp || comp.type !== 'PIPE' || !(newLengthMm > 10)) return;
      const moving = anchor === 'start' ? comp.ports[1] : comp.ports[0];
      if (graph.closesLoopThrough(comp.id, moving.id)) {
        set({ statusMessage: 'No se puede estirar: la línea cierra un circuito. Cortala primero borrando una pieza.' });
        return;
      }
      pushUndoSnapshot();
      graph.updatePipeLength(comp.id, newLengthMm, anchor);
      saveGraphToIndexedDb(graph.serialize());
      set({
        collidingComponentIds: detectClashes(graph).collidingComponentIds,
        version: get().version + 1,
        statusMessage: `Largo del caño: ${Math.round(newLengthMm)} mm${moving.connectedJointId ? ' (lo conectado a ese extremo se corrió con él)' : ''}.`
      });
    },

    substituteSelected: (familyId, angle) => {
      const { graph, specReader, selectedComponentId, specCode } = get();
      const comp = selectedComponentId ? graph.components.get(selectedComponentId) : null;
      if (!specReader || !comp) return;
      const nd = comp.ports[0]?.nominalDiameter || comp.parameters.nominalDiameter;
      const out = comp.ports[1];
      if (comp.type !== 'FLANGE' && out && graph.closesLoopThrough(comp.id, out.id)) {
        set({ statusMessage: 'No se puede sustituir: la línea cierra un circuito y la pieza nueva no mide lo mismo.' });
        return;
      }
      try {
        let updated = null;
        let name = '';
        if (comp.type === 'ELBOW') {
          const target = angle ?? (Math.abs((comp.parameters.angle || 90) - 45) < 15 ? 45 : 90);
          const spec = specReader.findElbow(nd, target, specCode, { familyId });
          if (!spec) return set({ statusMessage: `La spec no tiene ese codo de ${target}° en ${nd}".` });
          pushUndoSnapshot();
          updated = graph.swapElbow(comp.id, spec, target);
          name = spec.shortDescription;
        } else if (comp.type === 'VALVE') {
          const spec = specReader.findValve(nd, specCode, { familyId });
          if (!spec) return set({ statusMessage: `La spec no tiene esa válvula en ${nd}".` });
          pushUndoSnapshot();
          updated = graph.swapValve(comp.id, spec);
          name = spec.shortDescription;
        } else if (comp.type === 'FLANGE') {
          const spec = specReader.findFlange(nd, specCode, { familyId, pressureClass: comp.parameters.pressureClass });
          if (!spec) return set({ statusMessage: `La spec no tiene esa brida en ${nd}".` });
          pushUndoSnapshot();
          try {
            updated = graph.swapFlange(comp.id, spec);
          } catch (e) {
            get().undo();
            redoSnapshots.pop();
            return set({ canRedo: redoSnapshots.length > 0, statusMessage: `No se pudo sustituir la brida: ${(e as Error).message}` });
          }
          name = spec.shortDescription;
        } else {
          return set({ statusMessage: 'Se pueden sustituir en el lugar codos, válvulas y bridas.' });
        }
        if (!updated) {
          get().undo();
          redoSnapshots.pop();
          return set({ canRedo: redoSnapshots.length > 0, statusMessage: 'No se pudo sustituir esta pieza en el lugar.' });
        }
        saveGraphToIndexedDb(graph.serialize());
        const active = get().selectedPortId ? graph.ports.get(get().selectedPortId!) : null;
        set({
          activeDirection: active ? active.direction.clone().normalize() : get().activeDirection,
          collidingComponentIds: detectClashes(graph).collidingComponentIds,
          version: get().version + 1,
          statusMessage: `Pieza sustituida por ${name}. ${comp.type === 'ELBOW' ? 'Lo conectado a su salida se acomodó.' : 'El caño que sigue se ajustó al largo nuevo.'}`
        });
      } catch (e) {
        set({ statusMessage: `No se pudo sustituir: ${(e as Error).message}` });
      }
    },

    setSelectedElevation: (z) => {
      const { graph, selectedComponentId } = get();
      if (!selectedComponentId) return;
      const plan = planElevation(graph, selectedComponentId, z);
      if (typeof plan === 'string') return set({ statusMessage: `Elevación: ${plan}` });
      if (Math.abs(plan.toZ - plan.fromZ) < 0.5) return set({ statusMessage: `Elevación: la pieza ya está en ${Math.round(z)} mm.` });
      pushUndoSnapshot();
      applyElevation(graph, plan);
      saveGraphToIndexedDb(graph.serialize());
      const dz = Math.round(plan.toZ - plan.fromZ);
      const n = plan.moveIds.size;
      const st = plan.stretch.length;
      set({
        collidingComponentIds: detectClashes(graph).collidingComponentIds,
        version: get().version + 1,
        statusMessage: `Elevación de eje ${Math.round(plan.toZ)} mm (${dz > 0 ? 'subió' : 'bajó'} ${Math.abs(dz)} mm): se ${n === 1 ? 'movió 1 pieza' : `movieron ${n} piezas`}${st ? ` y ${st === 1 ? 'se ajustó 1 caño vertical' : `se ajustaron ${st} caños verticales`}` : ''}.`
      });
    },

    setSelectedValveFaceToFace: (mm) => {
      const { graph, selectedComponentId } = get();
      const comp = selectedComponentId ? graph.components.get(selectedComponentId) : null;
      if (!comp || comp.type !== 'VALVE') return;
      pushUndoSnapshot();
      try {
        graph.setValveFaceToFace(comp.id, mm);
      } catch (e) {
        get().undo();
        redoSnapshots.pop();
        return set({ canRedo: redoSnapshots.length > 0, statusMessage: `No se cambió el cara a cara: ${(e as Error).message}` });
      }
      saveGraphToIndexedDb(graph.serialize());
      const ftf = Math.round((comp.parameters.faceToFace ?? 0) * 10) / 10;
      const spec = comp.parameters.specFaceToFace;
      set({
        collidingComponentIds: detectClashes(graph).collidingComponentIds,
        version: get().version + 1,
        statusMessage:
          spec !== undefined
            ? `Cara a cara de la válvula: ${ftf} mm (la spec dice ${Math.round(spec * 10) / 10} mm). Plant la va a traer con el largo de su spec.`
            : `Cara a cara de la válvula: ${ftf} mm, el de la spec.`
      });
    },

    toggleMultiMode: (on) => {
      const next = on ?? !get().multiMode;
      const { selectedComponentId, multiSelect } = get();
      set({
        multiMode: next,
        supportPlacing: null,
        // Al entrar, la pieza que ya estaba elegida es la primera de la selección
        multiSelect: next ? (multiSelect.length ? multiSelect : selectedComponentId ? [selectedComponentId] : []) : [],
        version: get().version + 1,
        statusMessage: next ? 'Selección múltiple: tocá las piezas que querés mover, copiar o borrar.' : 'Selección múltiple terminada.'
      });
    },

    toggleMultiComponent: (componentId) => {
      const current = get().multiSelect;
      const next = current.includes(componentId) ? current.filter((id) => id !== componentId) : [...current, componentId];
      set({ multiSelect: next, version: get().version + 1, statusMessage: `${next.length} pieza${next.length === 1 ? '' : 's'} en la selección.` });
    },

    selectConnectedRun: () => {
      const { graph, multiSelect, selectedComponentId } = get();
      const seeds = multiSelect.length ? multiSelect : selectedComponentId ? [selectedComponentId] : [];
      const all = new Set<string>();
      for (const id of seeds) for (const other of graph.connectedRun(id)) all.add(other);
      set({ multiMode: true, multiSelect: [...all], version: get().version + 1, statusMessage: `${all.size} piezas: toda la línea conectada.` });
    },

    deleteMulti: () => {
      const { graph } = get();
      const ids = get().multiSelect.filter((id) => graph.components.has(id));
      if (!ids.length) return;
      pushUndoSnapshot();
      for (const id of ids) graph.removeComponent(id);
      saveGraphToIndexedDb(graph.serialize());
      const open = graph.getOpenPorts();
      const next = open.length ? open[open.length - 1] : null;
      set({
        multiMode: false,
        multiSelect: [],
        selectedComponentId: next ? next.componentId : null,
        selectedPortId: next ? next.id : null,
        activeDirection: next ? next.direction.clone().normalize() : get().activeDirection,
        collidingComponentIds: detectClashes(graph).collidingComponentIds,
        version: get().version + 1,
        statusMessage: `${ids.length} pieza${ids.length === 1 ? '' : 's'} borrada${ids.length === 1 ? '' : 's'}.`
      });
    },

    moveMulti: (delta, copy) => {
      const { graph } = get();
      const ids = get().multiSelect.filter((id) => graph.components.has(id));
      if (!ids.length || delta.lengthSq() < 1e-6) return;
      pushUndoSnapshot();
      let message: string;
      let selection = ids;
      if (copy) {
        selection = graph.duplicateComponents(ids, delta);
        message = `${ids.length} pieza${ids.length === 1 ? '' : 's'} copiada${ids.length === 1 ? '' : 's'} a ${Math.round(delta.length())} mm. La copia quedó seleccionada.`;
      } else {
        const detached = graph.translateComponents(ids, delta);
        message = `${ids.length} pieza${ids.length === 1 ? '' : 's'} movida${ids.length === 1 ? '' : 's'} ${Math.round(delta.length())} mm.${
          detached ? ` Se soltaron ${detached} unión${detached === 1 ? '' : 'es'} con el resto del modelo.` : ''
        }`;
      }
      saveGraphToIndexedDb(graph.serialize());
      const selectedPort = get().selectedPortId ? graph.ports.get(get().selectedPortId!) : null;
      set({
        multiSelect: selection,
        selectedPortId: selectedPort && !selectedPort.connectedJointId ? selectedPort.id : null,
        collidingComponentIds: detectClashes(graph).collidingComponentIds,
        version: get().version + 1,
        statusMessage: message
      });
    },

    undo: () => {
      if (undoSnapshots.length === 0) {
        set({ canUndo: false });
        return;
      }
      const { graph } = get();
      redoSnapshots.push(historyStep());
      lastItemEdit = null;
      applyHistoryStep(undoSnapshots.pop()!);

      const openPorts = graph.getOpenPorts();
      const lastPort = openPorts.length > 0 ? openPorts[openPorts.length - 1] : null;
      const collisions = detectClashes(graph);

      set({
        selectedPortId: lastPort ? lastPort.id : null,
        nominalDiameter: lastPort ? lastPort.nominalDiameter : get().nominalDiameter,
        selectedComponentId: lastPort ? lastPort.componentId : null,
        activeDirection: lastPort ? lastPort.direction.clone().normalize() : new THREE.Vector3(1, 0, 0),
        version: get().version + 1,
        collidingComponentIds: collisions.collidingComponentIds,
        canUndo: undoSnapshots.length > 0,
        canRedo: true,
        statusMessage: 'Deshecho.'
      });
    },

    redo: () => {
      if (redoSnapshots.length === 0) {
        set({ canRedo: false });
        return;
      }
      const { graph } = get();
      undoSnapshots.push(historyStep());
      lastItemEdit = null;
      applyHistoryStep(redoSnapshots.pop()!);

      const openPorts = graph.getOpenPorts();
      const lastPort = openPorts.length > 0 ? openPorts[openPorts.length - 1] : null;
      const collisions = detectClashes(graph);

      set({
        selectedPortId: lastPort ? lastPort.id : null,
        nominalDiameter: lastPort ? lastPort.nominalDiameter : get().nominalDiameter,
        selectedComponentId: lastPort ? lastPort.componentId : null,
        activeDirection: lastPort ? lastPort.direction.clone().normalize() : new THREE.Vector3(1, 0, 0),
        version: get().version + 1,
        collidingComponentIds: collisions.collidingComponentIds,
        canUndo: true,
        canRedo: redoSnapshots.length > 0,
        statusMessage: 'Rehecho.'
      });
    },

    frameAll: () => {
      set({ triggerFrameAll: get().triggerFrameAll + 1 });
    },

    focusComponent: (compId, together) => {
      const { graph, isolation, hiddenLines } = get();
      const comp = graph.components.get(compId);
      if (!comp) return;
      const visible = isolatedIds(graph, isolation, hiddenLines);
      if (visible && !visible.has(compId)) {
        const nextHidden = new Set(hiddenLines);
        nextHidden.delete(lineOf(graph, comp));
        set({ isolation: null, hiddenLines: nextHidden });
      }
      if (get().sectionBox) set({ sectionBox: null });
      get().setSelectedComponentId(compId);
      set({ focusRequest: { id: compId, ids: together, seq: (get().focusRequest?.seq ?? 0) + 1 } });
    },

    focusPoints: (points) => set({ focusRequest: { id: '', points, seq: (get().focusRequest?.seq ?? 0) + 1 } }),

    toggleBom: () => set((state) => ({ isBomOpen: !state.isBomOpen })),

    toggleExport: () => set((state) => ({ isExportOpen: !state.isExportOpen })),

    toggleToolPalette: () => set((state) => ({ isToolPaletteOpen: !state.isToolPaletteOpen })),

    insertFitting: (type, options) => {
      const { graph, specReader, selectedPortId, nominalDiameter, specCode, activeDirection, numpadValue } = get();
      if (!specReader) return;

      // Sin boca activa (se tocó el fondo) no se elige una por el usuario
      if (!selectedPortId && graph.components.size > 0) {
        set({ statusMessage: 'Tocá una boca libre para poner la pieza ahí.' });
        return;
      }

      // Determinar puerto de conexión activo
      if (type === 'OLET') {
        set({ statusMessage: 'El olet va sobre un caño: mantené apretado el caño (o clic derecho) y elegí Derivar.' });
        return;
      }

      let port = selectedPortId ? graph.ports.get(selectedPortId) : null;
      if (!port || port.connectedJointId) {
        const openPorts = graph.getOpenPorts();
        if (openPorts.length > 0) {
          port = openPorts[openPorts.length - 1];
        } else {
          set({ statusMessage: 'No hay bocas libres donde poner la pieza.' });
          return;
        }
      }

      pushUndoSnapshot();

      // Caños y accesorios soldados no se atornillan a una cara: primero la brida de la spec
      let autoNote = '';
      // Familia elegida en la paleta: manda sobre las prioridades de la spec
      const joinable = (end?: string) => {
        const res = nippleIfNeeded(port!, end);
        port = res.port;
        autoNote += res.note;
        return res.port;
      };
      const pick = (p: Port) => ({ ...findOpts(p), familyId: options?.familyId });
      const fail = (message: string) => {
        undoSnapshots.pop();
        set({ canUndo: undoSnapshots.length > 0, statusMessage: message });
      };

      // Punta del caño donde va la pieza: bridas, válvulas y reducciones se descuentan de ese largo
      const tip = port;
      const tipAt = port.position.clone();
      const fromPiece = { at: port.position.clone(), advance: advanceAlong(graph, port, port.direction) };
      if (type === 'PIPE' || type === 'ELBOW' || type === 'TEE' || type === 'REDUCER' || type === 'CAP' || type === 'COUPLING') {
        const res = flangeOffFaceIfNeeded(port);
        port = res.port;
        autoNote = res.note;
      }

      if (type === 'PIPE') {
        const lengthMm = parseFloat(numpadValue) || 500;
        const pipeSpec = specReader.findPipe(nominalDiameter, specCode);
        if (!pipeSpec) {
          set({ statusMessage: `La spec no tiene caño de ${formatSize(nominalDiameter)}.` });
          return;
        }
        // Igual que al trazar: desde el centro del accesorio. Los armados automáticos piden el niple ya cortado
        const net = lengthMm - (connectExecuting ? 0 : fromPiece.advance + port.position.clone().sub(fromPiece.at).dot(port.direction));
        if (net <= MIN_PIPE_MM) {
          get().undo();
          redoSnapshots.pop();
          set({ canRedo: redoSnapshots.length > 0, statusMessage: `${Math.round(lengthMm)} mm no alcanza: la pieza anterior ya ocupa ${Math.round(lengthMm - net)} mm.` });
          return;
        }
        const endPoint = port.position.clone().add(port.direction.clone().multiplyScalar(net));
        const newPipe = graph.addPipe(port.position, endPoint, pipeSpec, net);
        graph.connectPorts(port.id, newPipe.ports[0].id);
        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        set({
          selectedPortId: newPipe.ports[1].id,
          selectedComponentId: newPipe.id,
          activeDirection: newPipe.ports[1].direction.clone().normalize(),
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: `Caño de ${Math.round(net)} mm agregado${net < lengthMm - 0.5 ? `: ${Math.round(lengthMm)} mm menos lo que ocupa la pieza anterior` : ''}.${autoNote}`
        });
        return;
      }

      if (type === 'ELBOW') {
        const angle = options?.angle || 90;
        const elbowSpec = specReader.findElbow(port.nominalDiameter || nominalDiameter, angle, specCode, pick(port));
        if (!elbowSpec) {
          set({ statusMessage: `La spec no tiene codo de ${angle}° en ${formatSize(port.nominalDiameter || nominalDiameter)}.` });
          return;
        }
        const takeOff = elbowSpec.takeOff || (elbowSpec.radius ? elbowSpec.radius * Math.tan((angle * Math.PI) / 360) : 76.2);
        autoNote += centerOnTip(port, takeOff);
        port = joinable(elbowSpec.plantEndTypes?.[0]);
        const uIn = port.direction.clone().normalize();
        let uOut = activeDirection.clone().normalize();

        if (angle === 45) {
          let rotAxis = new THREE.Vector3().crossVectors(uIn, activeDirection).normalize();
          if (rotAxis.length() < 0.1) {
            rotAxis = Math.abs(uIn.z) < 0.8
              ? new THREE.Vector3(0, 0, 1).cross(uIn).normalize()
              : new THREE.Vector3(0, 1, 0).cross(uIn).normalize();
          }
          uOut = uIn.clone().applyAxisAngle(rotAxis, Math.PI / 4).normalize();
        } else {
          if (Math.abs(uIn.dot(uOut)) > 0.95) {
            uOut = Math.abs(uIn.y) > 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
          } else {
            uOut = uOut.clone().addScaledVector(uIn, -uOut.dot(uIn)).normalize();
          }
        }

        const pStart = port.position.clone();
        const vertex = pStart.clone().add(uIn.clone().multiplyScalar(takeOff));
        const pNext = vertex.clone().add(uOut.clone().multiplyScalar(takeOff * 2));
        const placement = calculateElbowPlacement(pStart, vertex, pNext, takeOff, elbowSpec.radius);
        const elbow = graph.addElbow(placement, elbowSpec);
        graph.connectPorts(port.id, elbow.ports[0].id);

        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        set({
          selectedPortId: elbow.ports[1].id,
          selectedComponentId: elbow.id,
          activeDirection: uOut.clone().normalize(),
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: `${elbowSpec.shortDescription}.${autoNote} Para orientar la salida, mantené apretado el codo y elegí Girar 90°.${geomWarn(elbowSpec)}`
        });
        return;
      }

      if (type === 'FLANGE') {
        const nd = port.nominalDiameter || nominalDiameter;
        if (options?.blind) {
          const blindSpec = specReader.catalog.find({
            category: 'FLANGE_BLIND',
            nominalDiameter: nd,
            familyId: options.familyId,
            pressureClass: port.pressureClass
          });
          if (!blindSpec) return fail(`La spec no tiene brida ciega de ${formatSize(nd)}.`);
          const cls = port.pressureClass || blindSpec.pressureClass;
          const mate = isFaceEnd(port) ? null : specReader.findFlange(nd, specCode, { ...findOpts(port), pressureClass: cls });
          if (!isFaceEnd(port) && !mate) return fail(`La brida ciega va contra una brida y la spec no tiene brida de ${formatSize(nd)}.`);
          if (mate) port = joinable(pipeEnd(mate));
          const gasket = specReader.findGasket(nd, specCode, { pressureClass: cls });
          const bolts = specReader.findBoltSet(nd, specCode, { pressureClass: cls });
          const res = graph.addBlindFlange(port, blindSpec, { flangeSpec: mate, gasketSpec: gasket, boltSetSpec: bolts });
          autoNote += seatOnTip(tip, tipAt, res.flange?.ports[1].position, 'la cara de la brida');
          saveGraphToIndexedDb(graph.serialize());
          const open = graph.getOpenPorts();
          const nextPort = open.length > 0 ? open[open.length - 1] : null;
          set({
            selectedPortId: nextPort ? nextPort.id : null,
            selectedComponentId: res.blind.id,
            activeDirection: nextPort ? nextPort.direction.clone().normalize() : get().activeDirection,
            collidingComponentIds: detectClashes(graph).collidingComponentIds,
            version: get().version + 1,
            statusMessage: `${blindSpec.shortDescription}${res.flange ? `, con ${mate?.familyDescription || 'su brida'} y junta` : ' con junta'}. La línea quedó cerrada.${autoNote}`
          });
          return;
        }
        const flgSpec = specReader.findFlange(nd, specCode, pick(port));
        if (!flgSpec) return fail(`La spec no tiene brida de ${formatSize(nd)}.`);
        if (!isFaceEnd(port)) port = joinable(pipeEnd(flgSpec));
        const gasketSpec = specReader.findGasket(nd, specCode, { pressureClass: port.pressureClass || flgSpec.pressureClass });
        const boltSetSpec = specReader.findBoltSet(nd, specCode, { pressureClass: port.pressureClass || flgSpec.pressureClass });
        const flg = graph.addFlange(port, flgSpec, gasketSpec, boltSetSpec);
        // Par de bridas: la segunda va cara con cara, con junta y bulones
        let outPort = flg.ports[1];
        let pairNote = '';
        if (options?.pair && isFaceEnd(outPort)) {
          // La segunda es de la misma familia que la primera
          outPort = graph.addFlange(outPort, flgSpec, gasketSpec, boltSetSpec).ports[1];
          pairNote = ` + ${gasketSpec?.shortDescription || 'junta'} + segunda brida`;
        }
        autoNote += seatOnTip(tip, tipAt, flg.ports.find((p) => isFaceEnd(p))?.position, 'la cara de la brida');
        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        set({
          selectedPortId: outPort.id,
          selectedComponentId: flg.id,
          activeDirection: outPort.direction.clone().normalize(),
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: `${flgSpec.shortDescription}${isFaceEnd(port) ? ` + ${gasketSpec?.shortDescription || 'junta'}` : ''}${pairNote}.${autoNote}${geomWarn(flgSpec)}`
        });
        return;
      }

      let instrumentSpec: SpecFitting | null = null;
      if (type === 'INSTRUMENT') {
        const nd = port.nominalDiameter || nominalDiameter;
        const source = instrumentSources(specReader, get().instrumentReaders).find((r) => r.specName === (options?.fromSpec ?? specReader.specName));
        const part = source?.catalog
          .partsOf('INSTRUMENT')
          .find((p) => (p.familyId || p.familyDesc) === options?.familyId && p.ports[0] && Math.abs(p.ports[0].nominalDiameter - nd) < 1e-3);
        if (!source || !part) return fail(`Ese instrumento no viene en ${formatSize(nd)}.`);
        const problem = instrumentProblem(part, specReader, nd, port, graph.connectionRules);
        if (problem) return fail(`${part.familyDesc}: ${problem}`);
        instrumentSpec = source.catalog.toFitting(part);

        if (part.ports.length === 1) {
          const cls = instrumentSpec.pressureClass;
          const flanged = isFaceEnd({ plantEndType: instrumentSpec.plantEndTypes?.[0], endType: instrumentSpec.endType });
          const mate = flanged && !isFaceEnd(port) ? specReader.findFlange(nd, specCode, { ...findOpts(port), pressureClass: cls }) : null;
          if (!flanged && isFaceEnd(port)) {
            const res = flangeOffFaceIfNeeded(port);
            port = res.port;
            autoNote = res.note;
          }
          if (!flanged || mate) port = joinable(mate ? pipeEnd(mate) : instrumentSpec.plantEndTypes?.[0]);
          const { instrument, flange } = graph.addEndInstrument(port, instrumentSpec, {
            flangeSpec: mate,
            gasketSpec: flanged ? specReader.findGasket(nd, specCode, { pressureClass: cls }) : null,
            boltSetSpec: flanged ? specReader.findBoltSet(nd, specCode, { pressureClass: cls }) : null
          });
          autoNote += seatOnTip(tip, tipAt, flange?.ports[1].position, 'la cara de la brida');
          saveGraphToIndexedDb(graph.serialize());
          const open = graph.getOpenPorts();
          const nextPort = open.length > 0 ? open[open.length - 1] : null;
          set({
            selectedPortId: nextPort ? nextPort.id : null,
            selectedComponentId: instrument.id,
            activeDirection: nextPort ? nextPort.direction.clone().normalize() : get().activeDirection,
            collidingComponentIds: detectClashes(graph).collidingComponentIds,
            version: get().version + 1,
            statusMessage: `${instrumentSpec.shortDescription}${flange ? ', con su brida y junta' : flanged ? ', con junta' : ''}. La punta quedó cerrada.${autoNote}`
          });
          return;
        }
      }

      // Un instrumento en línea se monta como una válvula: con sus bridas y juntas
      if (type === 'VALVE' || instrumentSpec) {
        const nd = port.nominalDiameter || nominalDiameter;
        const valveSpec = instrumentSpec ?? specReader.findValve(nd, specCode, pick(port));
        if (!valveSpec) return fail(`La spec no tiene válvula de ${formatSize(nd)}.`);
        const gasketSpec = specReader.findGasket(nd, specCode, { pressureClass: valveSpec.pressureClass });
        const boltSetSpec = specReader.findBoltSet(nd, specCode, { pressureClass: valveSpec.pressureClass });
        // Válvula de caras (bridada, wafer, lug): entra con sus bridas y juntas, como el AutoFlange de Plant
        const valveIsFlanged = isFaceEnd({ plantEndType: valveSpec.plantEndTypes?.[0], endType: valveSpec.endType });
        const mateFlange = valveIsFlanged
          ? specReader.findFlange(nd, specCode, {
              connectToEndType: isFaceEnd(port) ? 'PL' : port.plantEndType ?? 'PL',
              pressureClass: valveSpec.pressureClass
            })
          : null;
        if (!isFaceEnd(port)) port = joinable(valveIsFlanged ? pipeEnd(mateFlange) : valveSpec.plantEndTypes?.[0]);
        const nippleNote = autoNote;
        const assembly = graph.addValveAssembly(port, valveSpec, { flangeSpec: mateFlange, gasketSpec, boltSetSpec });
        if (assembly.flanges.length) {
          autoNote = ` Con ${assembly.flanges.length === 2 ? 'sus dos bridas' : 'su brida'} (${mateFlange?.familyDescription || 'brida'}) y juntas.`;
        } else if (valveIsFlanged) {
          autoNote = ' ⚠ La spec no tiene brida para esta pieza: quedó sin bridas.';
        }
        const vlv = assembly.valve;
        const seatNote = seatOnTip(tip, tipAt, fittingCenter(vlv), instrumentSpec ? 'el centro del instrumento' : 'el centro de la válvula');
        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        set({
          selectedPortId: assembly.outPort.id,
          selectedComponentId: vlv.id,
          activeDirection: assembly.outPort.direction.clone().normalize(),
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: `${valveSpec.shortDescription}.${nippleNote}${nippleNote === autoNote ? '' : autoNote}${seatNote}${geomWarn(valveSpec)}`
        });
        return;
      }

      if (type === 'TEE') {
        const teeSpec = specReader.findTee(port.nominalDiameter || nominalDiameter, specCode, { ...pick(port), branchDiameter: options?.branchNd });
        if (!teeSpec) {
          return fail(
            `La spec no tiene te${options?.branchNd ? ` con ramal de ${formatSize(options.branchNd)}` : ''} en ${formatSize(port.nominalDiameter || nominalDiameter)}.`
          );
        }
        const uIn = port.direction.clone().normalize();
        let branchDir = options?.branchDir ? options.branchDir.clone() : activeDirection.clone().normalize();
        // Si la dirección activa es paralela al tramo entrante, elegir un vector ortogonal por defecto (+Y o +Z)
        if (Math.abs(uIn.dot(branchDir)) > 0.92) {
          branchDir = Math.abs(uIn.y) < 0.8 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
        } else {
          branchDir = branchDir.addScaledVector(uIn, -branchDir.dot(uIn)).normalize();
        }

        autoNote += centerOnTip(port, teeSpec.runTakeOff || 63.5);
        port = joinable(teeSpec.plantEndTypes?.[0]);
        const tee = graph.addTee(port, branchDir, teeSpec);
        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);

        const targetPort = options?.continueOnBranch ? tee.ports[2] : tee.ports[1];
        set({
          selectedPortId: targetPort.id,
          selectedComponentId: tee.id,
          activeDirection: targetPort.direction.clone().normalize(),
          nominalDiameter: targetPort.nominalDiameter || get().nominalDiameter,
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: options?.continueOnBranch
            ? `${teeSpec.shortDescription}. Continuando por el ramal.${autoNote}${geomWarn(teeSpec)}`
            : `${teeSpec.shortDescription}. Tocá la boca por la que querés seguir: la línea o el ramal.${autoNote}${geomWarn(teeSpec)}`
        });
        return;
      }

      if (type === 'REDUCER') {
        const nd = port.nominalDiameter || nominalDiameter;
        const smaller = specReader.catalog
          .families('REDUCER', nd)
          .flatMap((f) => f.secondarySizes)
          .sort((a, b) => b - a);
        const targetND = options?.targetNd || smaller[0];
        const found = targetND
          ? specReader.findReducer(nd, targetND, specCode, { ...pick(port), eccentric: options?.eccentric })
          : null;
        // La pieza tiene que ser de esos dos diámetros (la búsqueda por familia no lo asegura)
        const redSpec =
          found &&
          Math.abs(found.nominalDiameter - Math.max(nd, targetND)) < 1e-6 &&
          Math.abs((found.reducedNominalDiameter ?? 0) - Math.min(nd, targetND)) < 1e-6
            ? found
            : null;
        if (!redSpec) return fail(`La spec no tiene reducción de ${formatSize(nd)}${targetND ? ` a ${formatSize(targetND)}` : ''}.`);
        port = joinable(targetND > nd ? redSpec.plantEndTypes?.[1] : redSpec.plantEndTypes?.[0]);
        const red = graph.addReducer(port, redSpec, targetND > nd, options?.flat === 'arriba');
        autoNote += seatOnTip(tip, tipAt, red.ports[1].position, 'el final de la reducción');
        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        set({
          selectedPortId: red.ports[1].id,
          selectedComponentId: red.id,
          activeDirection: red.ports[1].direction.clone().normalize(),
          nominalDiameter: targetND,
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: `${targetND > nd ? 'Ampliación' : 'Reducción'}: ${redSpec.shortDescription}${
            (redSpec.lateralOffset ?? 0) > 0.01 ? ` (plano ${options?.flat === 'arriba' ? 'arriba' : 'abajo'})` : ''
          }. La línea sigue en ${formatSize(targetND)}.${autoNote}${geomWarn(redSpec)}`
        });
        return;
      }

      if (type === 'COUPLING') {
        const nd = port.nominalDiameter || nominalDiameter;
        const cplSpec = specReader.catalog.find({
          category: 'COUPLING',
          nominalDiameter: nd,
          familyId: options?.familyId,
          connectToEndType: port.plantEndType
        });
        if (!cplSpec) return fail(`La spec no tiene cupla de ${formatSize(nd)}.`);
        port = joinable(cplSpec.plantEndTypes?.[0]);
        const cpl = graph.addCoupling(port, cplSpec);
        autoNote += seatOnTip(tip, tipAt, fittingCenter(cpl), 'el centro de la cupla');
        saveGraphToIndexedDb(graph.serialize());
        set({
          selectedPortId: cpl.ports[1].id,
          selectedComponentId: cpl.id,
          activeDirection: cpl.ports[1].direction.clone().normalize(),
          collidingComponentIds: detectClashes(graph).collidingComponentIds,
          version: get().version + 1,
          statusMessage: `${cplSpec.shortDescription}.${autoNote}${geomWarn(cplSpec)}`
        });
        return;
      }

      if (type === 'CAP') {
        const capSpec = specReader.findCap(port.nominalDiameter || nominalDiameter, specCode, pick(port));
        if (!capSpec) {
          set({ statusMessage: `La spec no tiene tapa en ${formatSize(port.nominalDiameter || nominalDiameter)}.` });
          return;
        }
        port = joinable(capSpec.plantEndTypes?.[0]);
        const cap = graph.addCap(port, capSpec);
        saveGraphToIndexedDb(graph.serialize());
        const collisions = detectClashes(graph);
        const open = graph.getOpenPorts();
        const nextPort = open.length > 0 ? open[open.length - 1] : null;
        set({
          selectedPortId: nextPort ? nextPort.id : null,
          selectedComponentId: cap.id,
          activeDirection: nextPort ? nextPort.direction.clone().normalize() : get().activeDirection,
          collidingComponentIds: collisions.collidingComponentIds,
          version: get().version + 1,
          statusMessage: `${capSpec.shortDescription}. La línea quedó cerrada.${autoNote}${geomWarn(capSpec)}`
        });
        return;
      }
    },

    resetGraph: async () => {
      pushUndoSnapshot();
      useEquipmentStore.getState().setSelectedEquipmentId(null);
      useStructureStore.getState().setSelectedStructureId(null);
      const specName = get().specCode || 'CS150';
      const newGraph = new PipingGraph(specName, get().nominalDiameter, 'SCH 40');
      newGraph.connectionRules = get().graph.connectionRules;
      newGraph.activeLineNumber = get().lineNumber;
      saveGraphToIndexedDb(newGraph.serialize());
      set({
        graph: newGraph,
        selectedPortId: null,
        selectedComponentId: null,
        selectedSupportId: null,
        snappedPortId: null,
        connectPicking: false,
        connectTargetId: null,
        connectTargetNozzle: null,
        connectRoutes: [],
        connectIndex: 0,
        collidingComponentIds: new Set(),
        version: get().version + 1,
        statusMessage: 'Modelo vaciado.'
      });
    }
  };
  for (const [key, value] of Object.entries(state)) {
    if (typeof value === 'function') Object.assign(state, { [key]: wholeOrNothing(value as (...args: unknown[]) => unknown) });
  }
  return state;
});

// Equipos o estructuras cargados, movidos, borrados o repuestos: se recalculan los choques
const onObstaclesChanged = (state: { items: readonly unknown[] }, prev: { items: readonly unknown[] }) => {
  if (state.items === prev.items) return;
  const { graph } = usePipingStore.getState();
  // Primer cambio de un proyecto nuevo: guardar el modelo lo crea, y equipos y estructuras entran con él
  if (!getActiveProjectId() && state.items.length) void saveGraphToIndexedDb(graph.serialize());
  usePipingStore.setState({ collidingComponentIds: detectClashes(graph).collidingComponentIds });
};
useEquipmentStore.subscribe(onObstaclesChanged);
useStructureStore.subscribe(onObstaclesChanged);

usePipingStore.subscribe((state, prev) => {
  // Si el modelo cambia, el centro de gravedad marcado ya no vale
  if (state.liftMark && state.liftMark === prev.liftMark && (state.graph !== prev.graph || state.version !== prev.version)) {
    usePipingStore.setState({ liftMark: null });
    return;
  }
  // Modelo nuevo: las ayudas de vista del anterior ya no valen
  if (state.graph !== prev.graph && (state.isolation || state.hiddenLines.size > 0 || state.sectionBox || state.measurePoints.length)) {
    usePipingStore.setState({ isolation: null, hiddenLines: new Set<string>(), sectionBox: null, measurePoints: [] });
    return;
  }
  // Tramo aislado: sigue a las piezas que se agregan o se rehacen al trazar
  if (state.version !== prev.version && state.isolation?.kind === 'run') {
    const alive = state.isolation.ids.filter((id) => state.graph.components.has(id));
    if (!alive.length) {
      usePipingStore.setState({ isolation: null });
    } else {
      const ids = new Set<string>();
      for (const id of alive) if (!ids.has(id)) for (const other of state.graph.connectedRun(id)) ids.add(other);
      const same = ids.size === state.isolation.ids.length && state.isolation.ids.every((id) => ids.has(id));
      if (!same) usePipingStore.setState({ isolation: { kind: 'run', ids: [...ids] } });
    }
  }
  if (connectExecuting) return;
  const pending = state.connectPicking || state.connectRoutes.length > 0;
  if (pending && (state.selectedPortId !== prev.selectedPortId || state.version !== prev.version || state.graph !== prev.graph)) {
    usePipingStore.setState({ connectPicking: false, connectTargetId: null, connectTargetNozzle: null, connectRoutes: [], connectIndex: 0 });
  }
});

// Sincroniza selección y renombre de tags desde useEquipmentStore sin importaciones circulares
registerEquipmentSync({
  onSelectEquipment: (id) => {
    if (!id) return;
    if (useStructureStore.getState().selectedStructureId) useStructureStore.getState().setSelectedStructureId(null);
    const eq = useEquipmentStore.getState().items.find((e) => e.id === id);
    usePipingStore.setState({
      selectedComponentId: null,
      selectedSupportId: null,
      ...(eq ? { statusMessage: `Equipo elegido: ${eq.tag} (${eq.nozzles.length} boquilla${eq.nozzles.length === 1 ? '' : 's'}).` } : {})
    });
  },
  onRenameEquipment: (equipmentId, newEquipmentTag, nozzleTags) => {
    const { graph, version } = usePipingStore.getState();
    let changed = false;
    for (const port of graph.ports.values()) {
      const nc = port.nozzleConnection;
      if (!nc || nc.equipmentId !== equipmentId) continue;
      if (nc.equipmentTag !== newEquipmentTag || (nozzleTags && nozzleTags[nc.nozzleId] !== undefined && nozzleTags[nc.nozzleId] !== nc.nozzleTag)) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    graph.syncEquipmentTags(equipmentId, newEquipmentTag, nozzleTags);
    saveGraphToIndexedDb(graph.serialize());
    usePipingStore.setState({ version: version + 1 });
  }
});

// Sincroniza selección desde useStructureStore sin importaciones circulares
registerStructureSync({
  onSelectStructure: (id) => {
    if (!id) return;
    if (useEquipmentStore.getState().selectedEquipmentId) useEquipmentStore.getState().setSelectedEquipmentId(null);
    const st = useStructureStore.getState().items.find((s) => s.id === id);
    usePipingStore.setState({
      selectedComponentId: null,
      selectedSupportId: null,
      ...(st ? { statusMessage: `Estructura elegida: ${st.tag}.` } : {})
    });
  }
});
