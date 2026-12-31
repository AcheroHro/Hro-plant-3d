import { create } from 'zustand';
import { usePipingStore } from './usePipingStore';
import {
  FieldNote,
  ProjectMeta,
  ProjectRecord,
  createProject,
  deletePhoto,
  deleteProject,
  exportProjectBundle,
  flushPendingSave,
  getActiveProjectId,
  getProject,
  importProjectBundle,
  isProjectBundle,
  listProjects,
  markProjectOpened,
  newId,
  registerStorageHooks,
  saveGraphToIndexedDb,
  savePhoto,
  setActiveProjectId,
  updateProject
} from '../persistence/indexedDbStorage';
import { SerializedGraphState } from '../types/piping';
import { IncomingFile } from '../pwa/pwa';
import { RawFile, readIncoming } from '../utils/incomingFiles';
import { compressPhoto } from '../utils/photos';
import { componentLabel } from '../core/field/changeLog';
import { downloadBlob, downloadFile } from '../utils/fileDownloader';
import { buildBackup, getLastBackupAt, isBackup, restoreBackup, RestoreResult, setLastBackupAt } from '../persistence/projectBackup';
import { PcfImporter } from '../core/importers/PcfImporter';
import { computeSpools } from '../core/spools/spoolEngine';
import { PipingGraph } from '../core/graph/PipingGraph';
import { applyWeldPatch, WeldData, WeldRecord, WeldRow } from '../core/welds/weldLog';
import { applySpoolQaPatch, QaStage, QA_STAGE_LABEL, SpoolQaRecord } from '../core/qa/spoolQa';
import { buildRevisionState } from '../core/revision/compareRevision';
import { currentComparison, provideWeldLog, useRevisionStore } from './useRevisionStore';

export interface PendingPcfImport {
  files: IncomingFile[];
  suggestedName: string;
  lines: { fileName: string; lineRef: string; lineRefs: string[] }[];
}

/**
 * Proyectos de campo guardados en el teléfono. Al cargar uno o varios PCF el usuario elige si
 * crear un proyecto nuevo con todos juntos o integrarlos al proyecto activo; los cambios se
 * comparan contra la línea base guardada.
 */
interface ProjectState {
  projectId: string | null;
  projectName: string;
  sourceName?: string;
  baseline: SerializedGraphState | null;
  baselineAt?: number;
  notes: FieldNote[];
  weldLog: WeldRecord[];
  /** Avance QA/QC por spool (Cortado → Soldado → RX → Montado) */
  spoolQa: SpoolQaRecord[];
  /** Colorear el visor 3D según la etapa QA/QC de cada spool */
  qaView: boolean;
  /** Modal del escáner QR con cámara */
  isQrScannerOpen: boolean;
  /** Spool que pidió abrir un código QR (lo consume la ventana de spools) */
  spoolRequest: string | null;
  projects: ProjectMeta[];
  isProjectsOpen: boolean;
  isFieldOpen: boolean;
  /** Pestaña con la que tiene que abrirse el panel de campo (se consume al abrir) */
  fieldTabRequest?: 'CAMBIOS' | 'NOTAS' | 'INFORME';
  /** Colorear en el visor lo que cambió en campo */
  fieldView: boolean;
  /** Archivos PCF esperando confirmación del usuario: proyecto nuevo vs. integrar al activo */
  pendingPcfImport: PendingPcfImport | null;
  /** Por qué no se pudo guardar lo último; null si está todo guardado */
  saveError: string | null;

  /** Vuelve a guardar el modelo que está en pantalla */
  retrySave: () => Promise<void>;
  attach: (rec: ProjectRecord | null) => void;
  refreshList: () => Promise<void>;
  openProject: (id: string) => Promise<void>;
  newProject: (name?: string) => Promise<void>;
  renameProject: (id: string, name: string) => Promise<void>;
  removeProject: (id: string) => Promise<void>;
  exportBundle: (id: string) => Promise<void>;
  /** Fecha del último respaldo hecho en este equipo */
  lastBackupAt: number | null;
  backupBusy: boolean;
  /** Resultado del último respaldo o recuperación, para la ventana de proyectos */
  backupMessage: { text: string; error: boolean } | null;
  /** Descarga todos los proyectos en un solo archivo */
  backupAll: () => Promise<void>;
  importFiles: (files: IncomingFile[]) => Promise<void>;
  /** Igual, desde los archivos sin leer: abre también los PCF que vienen en un ZIP */
  openFiles: (raw: RawFile[]) => Promise<void>;
  cancelPendingPcfImport: () => void;
  /** Compara los PCF elegidos con el modelo actual, sin cambiarlo */
  comparePendingPcf: () => void;
  /** Crea un proyecto aparte con la revisión comparada; el actual queda como está */
  createRevisionProject: (name: string) => Promise<boolean>;
  confirmPendingPcfImport: (mode: 'new' | 'integrate', customProjectName?: string) => Promise<void>;
  addNote: (text: string, photos: File[]) => Promise<void>;
  updateNote: (id: string, text: string) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  /** Carga los mismos datos en una o varias soldaduras; un campo vacío se borra */
  saveWelds: (rows: WeldRow[], patch: { [K in keyof WeldData]?: WeldData[K] | '' | null }) => Promise<void>;
  /** Marca la etapa QA/QC de uno o varios spools */
  setSpoolQaStage: (spoolIds: string | string[], stage: QaStage, meta?: { inspector?: string; notes?: string }) => Promise<void>;
  toggleQaView: (force?: boolean) => void;
  setQrScannerOpen: (open: boolean) => void;
  /** Abre el spool de un código QR, buscándolo en los proyectos guardados si no está en el activo */
  openSpool: (spoolId: string, openModal?: boolean) => Promise<boolean>;
  /** Toma el modelo actual como nueva base (después de mandar los cambios a la oficina) */
  acceptBaseline: () => Promise<void>;
  toggleProjects: () => void;
  toggleField: () => void;
  toggleFieldView: () => void;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const restoreSummary = (r: RestoreResult): { text: string; error: boolean } => {
  const parts = [
    r.added.length && `${count(r.added.length, 'proyecto recuperado', 'proyectos recuperados')}.`,
    r.copied.length && `${count(r.copied.length, 'ya estaba con otros cambios: quedó', 'ya estaban con otros cambios: quedaron')} como copia aparte (${r.copied.join(', ')}).`,
    r.same && `${count(r.same, 'ya estaba igual', 'ya estaban iguales')}.`,
    r.failed.length && `No se pudo recuperar: ${r.failed.join(', ')}.`,
    r.missing && `El archivo está incompleto: ${r.missing === 1 ? 'falta 1 proyecto' : `faltan ${r.missing} proyectos`}.`
  ].filter(Boolean);
  return { text: parts.join(' ') || 'El respaldo no tiene proyectos.', error: r.failed.length + r.missing > 0 };
};

const status = (msg: string) => usePipingStore.setState({ statusMessage: msg });

/** Guarda lo pendiente antes de cambiar de proyecto; si no se puede, avisa y no se cambia */
const savedBeforeLeaving = async (): Promise<boolean> => {
  if (await flushPendingSave()) return true;
  status('No se cambió de proyecto: lo último de este no se pudo guardar y se perdería.');
  return false;
};

/** Proyecto donde guardar lo que no es del modelo (notas, soldaduras, QA); si todavía no hay, lo crea */
const ensureProject = async (): Promise<string> => {
  const current = () => useProjectStore.getState().projectId;
  const open = current();
  if (open) return open;
  // Si hay un modelo por guardar, el guardado ya lo crea
  await flushPendingSave();
  const created = current();
  if (created) return created;
  const state = usePipingStore.getState().graph.serialize();
  const rec = await createProject({ name: state.activeLineNumber || 'Proyecto', state });
  useProjectStore.getState().attach(rec);
  return rec.id;
};

export const useProjectStore = create<ProjectState>((set, get) => ({
  projectId: null,
  projectName: 'Proyecto',
  baseline: null,
  notes: [],
  weldLog: [],
  spoolQa: [],
  qaView: false,
  isQrScannerOpen: false,
  spoolRequest: null,
  projects: [],
  isProjectsOpen: false,
  isFieldOpen: false,
  fieldView: false,
  pendingPcfImport: null,
  saveError: null,
  lastBackupAt: getLastBackupAt(),
  backupBusy: false,
  backupMessage: null,

  retrySave: async () => {
    void saveGraphToIndexedDb(usePipingStore.getState().graph.serialize());
    const { projectId, notes, weldLog, spoolQa } = get();
    const saved = await flushPendingSave();
    if (saved && projectId && getActiveProjectId() === projectId) await updateProject(projectId, { notes, weldLog, spoolQa });
    if (!get().saveError) status('Guardado.');
  },

  attach: (rec) => {
    if (!rec) {
      set({
        projectId: null,
        projectName: 'Proyecto',
        baseline: null,
        baselineAt: undefined,
        notes: [],
        weldLog: [],
        spoolQa: [],
        sourceName: undefined
      });
      return;
    }
    setActiveProjectId(rec.id);
    markProjectOpened(rec);
    set({
      projectId: rec.id,
      projectName: rec.name,
      sourceName: rec.sourceName,
      baseline: rec.baseline,
      baselineAt: rec.baselineAt,
      notes: rec.notes,
      weldLog: Array.isArray(rec.weldLog) ? rec.weldLog : [],
      spoolQa: Array.isArray(rec.spoolQa) ? rec.spoolQa : []
    });
  },

  refreshList: async () => set({ projects: await listProjects() }),

  openProject: async (id) => {
    if (!(await savedBeforeLeaving())) return;
    const found = await getProject(id);
    if (!found) {
      status('No se encontró el proyecto.');
      return;
    }
    // Primero su spec: así el modelo nunca queda abierto con las piezas de otra
    const specWarning = await usePipingStore.getState().ensureSpec(found.state.activeSpec);
    if (!(await savedBeforeLeaving())) return;
    const rec = (await getProject(id)) ?? found;
    get().attach(rec);
    usePipingStore
      .getState()
      .loadGraphState(rec.state, `Proyecto "${rec.name}" abierto (${Object.keys(rec.state.components).length} piezas), spec ${usePipingStore.getState().specCode}.${specWarning}`);
    set({ isProjectsOpen: false });
  },

  newProject: async (name) => {
    if (!(await savedBeforeLeaving())) return;
    const pipe = usePipingStore.getState();
    const empty = new PipingGraph(pipe.specCode, pipe.nominalDiameter, 'SCH 40');
    empty.activeLineNumber = pipe.lineNumber;
    const n = (await listProjects()).length + 1;
    const rec = await createProject({ name: name || `Proyecto ${n}`, state: empty.serialize() });
    get().attach(rec);
    usePipingStore.getState().loadGraphState(rec.state);
    set({ isProjectsOpen: false });
    status(`Proyecto nuevo "${rec.name}": modelo vacío. Trazá desde cero o abrí un PCF.`);
  },

  renameProject: async (id, name) => {
    const clean = name.trim();
    if (!clean) return;
    await updateProject(id, { name: clean });
    if (id === get().projectId) set({ projectName: clean });
    await get().refreshList();
  },

  removeProject: async (id) => {
    await deleteProject(id);
    if (id === get().projectId) {
      const rest = await listProjects();
      if (rest.length) await get().openProject(rest[0].id);
      else await get().newProject();
    }
    await get().refreshList();
  },

  exportBundle: async (id) => {
    await flushPendingSave();
    const json = await exportProjectBundle(id);
    if (!json) return;
    const rec = await getProject(id);
    const name = (rec?.name || 'proyecto').replace(/[^a-zA-Z0-9_-]+/g, '_');
    downloadFile(`${name}.achero`, json, 'application/json');
    status(`Copia del proyecto guardada: ${name}.achero (modelo, equipos, base, notas, fotos y soldaduras). Abrila en otro equipo con "Abrir".`);
  },

  backupAll: async () => {
    if (get().backupBusy) return;
    set({ backupBusy: true, backupMessage: null });
    try {
      const saved = await flushPendingSave();
      const now = Date.now();
      const { blob, count: n, missingPhotos } = await buildBackup(now);
      if (!n) return set({ backupMessage: { text: 'Todavía no hay proyectos para respaldar.', error: true } });
      const d = new Date(now);
      const two = (x: number) => String(x).padStart(2, '0');
      const name = `Respaldo_Plant3D_${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}.achero`;
      downloadBlob(name, blob);
      const size = blob.size < 1048576 ? `${Math.max(1, Math.round(blob.size / 1024))} KB` : `${(blob.size / 1048576).toFixed(1)} MB`;
      const text = `${name}: ${count(n, 'proyecto', 'proyectos')}, ${size}. Está en Descargas: guardalo fuera de este equipo (Drive, correo o PC).`;
      const warnings = [
        !saved && 'Los últimos cambios del proyecto abierto no se pudieron guardar y no están en el respaldo.',
        missingPhotos && `${count(missingPhotos, 'foto', 'fotos')} de las notas ya no estaban en el equipo.`
      ].filter(Boolean);
      if (saved) {
        setLastBackupAt(now);
        set({ lastBackupAt: now });
      }
      set({ backupMessage: { text: [text, ...warnings].join(' '), error: warnings.length > 0 } });
      status(`Respaldo descargado: ${count(n, 'proyecto', 'proyectos')}.`);
    } catch (err) {
      set({ backupMessage: { text: `No se pudo hacer el respaldo: ${(err as Error)?.message || 'error al leer los proyectos'}`, error: true } });
    } finally {
      set({ backupBusy: false });
    }
  },

  openFiles: async (raw) => {
    const { files, problems } = await readIncoming(raw);
    if (files.length) await get().importFiles(files);
    if (!problems.length) return;
    const text = problems.join(' ');
    status(text);
    // La barra de estado queda tapada por la ventana de proyectos: ahí se avisa adentro
    if (get().isProjectsOpen) set({ backupMessage: { text, error: true } });
  },

  importFiles: async (files) => {
    let lastBundle: ProjectRecord | null = null;
    const bundleNames: string[] = [];
    const pcfFiles: IncomingFile[] = [];

    for (const f of files) {
      try {
        if (isBackup(f.text)) {
          await flushPendingSave();
          const message = restoreSummary(await restoreBackup(f.text));
          await get().refreshList();
          set({ isProjectsOpen: true, backupMessage: message });
          continue;
        }
        if (isProjectBundle(f.text)) {
          await flushPendingSave();
          lastBundle = await importProjectBundle(f.text);
          bundleNames.push(lastBundle.name);
          continue;
        }
        if (!/\.pcf$/i.test(f.name) && !/^\s*(PIPELINE-REFERENCE|END-POINT)\b/m.test(f.text)) {
          status(`"${f.name}" no parece un PCF.`);
          continue;
        }
        pcfFiles.push(f);
      } catch (err) {
        const text = `No se pudo abrir "${f.name}": ${(err as Error).message}`;
        status(text);
        if (isBackup(f.text)) set({ isProjectsOpen: true, backupMessage: { text, error: true } });
      }
    }

    if (lastBundle) {
      await get().openProject(lastBundle.id);
      if (bundleNames.length > 1) {
        status(`${bundleNames.length} proyectos abiertos: ${bundleNames.join(', ')}. Elegí cuál ver en Proyectos.`);
      }
      await get().refreshList();
    }

    if (pcfFiles.length > 0) {
      const batchPreview = pcfFiles.map((f) => ({ name: f.name, content: f.text }));
      set({
        pendingPcfImport: {
          files: pcfFiles,
          suggestedName: PcfImporter.extractSuggestedProjectName(batchPreview),
          lines: PcfImporter.extractLinePreview(batchPreview)
        }
      });
    }
  },

  cancelPendingPcfImport: () => set({ pendingPcfImport: null }),

  comparePendingPcf: () => {
    const pending = get().pendingPcfImport;
    if (!pending) return;
    const pipe = usePipingStore.getState();
    const files = pending.files.map((f) => ({ name: f.name, content: f.text }));
    try {
      const batch = PcfImporter.importBatch(files, { baseGraph: null, specReader: pipe.specReader, activeSpec: pipe.specCode, connectionRules: pipe.graph.connectionRules });
      if (batch.totalComponentsAdded === 0) return status('Los archivos elegidos no tienen piezas de PCF que se puedan leer.');
      pipe.setSelectedComponentId(null);
      useRevisionStore.setState({ files, next: batch.graph, isOpen: true, painted: true, view: 'after' });
      set({ pendingPcfImport: null });
    } catch (err) {
      status(`No se pudo leer el PCF: ${(err as Error).message}`);
    }
  },

  createRevisionProject: async (name) => {
    const { files } = useRevisionStore.getState();
    const comparison = currentComparison();
    const { projectId } = get();
    if (!comparison || !files.length) return false;
    if (!(await savedBeforeLeaving())) return false;
    const pipe = usePipingStore.getState();
    try {
      const state = buildRevisionState(pipe.graph, comparison.scope, (baseGraph) =>
        PcfImporter.importBatch(files, { baseGraph, specReader: pipe.specReader, activeSpec: pipe.specCode, connectionRules: pipe.graph.connectionRules })
      );
      const old = projectId ? await getProject(projectId) : undefined;
      const rec = await createProject({ name: name.trim() || `${get().projectName} rev.`, state, baseline: state, sourceName: files.map((f) => f.name).join(', ') }, true);
      await updateProject(rec.id, { weldLog: get().weldLog, reference: old?.reference, equipment: old?.equipment });
      useRevisionStore.getState().close();
      await get().openProject(rec.id);
      await get().refreshList();
      status(`Proyecto "${rec.name}" creado con la revisión nueva. El anterior quedó igual, en Proyectos.`);
      return true;
    } catch (err) {
      status(`No se pudo crear el proyecto: ${(err as Error).message}`);
      return false;
    }
  },

  confirmPendingPcfImport: async (mode, customProjectName) => {
    const pending = get().pendingPcfImport;
    if (!pending) return;
    // El diálogo queda a la vista (en "Cargando") hasta que el modelo está listo
    const done = () => set({ pendingPcfImport: null });

    if (mode === 'integrate') await flushPendingSave();
    else if (!(await savedBeforeLeaving())) return done();
    const pipe = usePipingStore.getState();
    const batchFiles = pending.files.map((f) => ({ name: f.name, content: f.text }));
    const sourceLabel =
      pending.files.length === 1
        ? pending.files[0].name
        : `${pending.files.length} PCF (${pending.files.slice(0, 3).map((f) => f.name).join(', ')}${pending.files.length > 3 ? '…' : ''})`;

    if (mode === 'new') {
      let previewBatch;
      try {
        previewBatch = PcfImporter.importBatch(batchFiles, {
          baseGraph: null,
          specReader: pipe.specReader,
          activeSpec: pipe.specCode,
          connectionRules: pipe.graph.connectionRules
        });
      } catch (err) {
        done();
        status(`No se pudo importar el PCF: ${(err as Error).message}`);
        return;
      }
      done();
      if (previewBatch.totalComponentsAdded === 0) {
        status(
          pending.files.length === 1
            ? `"${pending.files[0].name}" no tiene piezas de PCF que se puedan leer.`
            : 'Los archivos seleccionados no tienen piezas de PCF que se puedan leer.'
        );
        return;
      }
      const name = customProjectName?.trim() || pending.suggestedName || 'Proyecto PCF';
      const state = previewBatch.graph.serialize();
      const rec = await createProject({ name, state, baseline: state, sourceName: sourceLabel });
      // Attach antes de cambiar graph: así CanvasViewer carga DXF y equipos del proyecto nuevo
      get().attach(rec);
      set({ isProjectsOpen: false });
      usePipingStore.getState().applyPcfBatchResult(previewBatch, 'replace');
      const msg = usePipingStore.getState().statusMessage;
      status(`Proyecto "${rec.name}" creado. ${msg}`);
      await get().refreshList();
      return;
    }

    // mode === 'integrate'
    const wasEmpty = pipe.graph.components.size === 0;
    const oldBaseline = get().baseline;
    const oldSource = get().sourceName;
    const batch = pipe.importPcfBatch(batchFiles, 'integrate');
    done();
    if (!batch) return;

    await flushPendingSave();
    const state = batch.graph.serialize();
    const now = Date.now();
    let projectId = get().projectId;

    if (!projectId) {
      const name = customProjectName?.trim() || pending.suggestedName || 'Proyecto PCF';
      const rec = await createProject({ name, state, baseline: wasEmpty ? state : null, sourceName: sourceLabel });
      get().attach(rec);
      projectId = rec.id;
      set({ isProjectsOpen: false });
      await get().refreshList();
      return;
    }

    let nextBaseline: SerializedGraphState | null = oldBaseline;
    let nextBaselineAt = get().baselineAt;
    if (wasEmpty && !oldBaseline) {
      nextBaseline = state;
      nextBaselineAt = now;
    } else if (oldBaseline) {
      nextBaseline = {
        ...oldBaseline,
        components: { ...oldBaseline.components, ...batch.addedState.components },
        joints: { ...oldBaseline.joints, ...batch.addedState.joints }
      };
      nextBaselineAt = nextBaselineAt ?? now;
    }

    const nextSource = oldSource ? `${oldSource} + ${sourceLabel}` : sourceLabel;
    await updateProject(projectId, {
      state,
      specName: state.activeSpec,
      baseline: nextBaseline,
      baselineAt: nextBaselineAt,
      sourceName: nextSource
    });
    set({
      baseline: nextBaseline,
      baselineAt: nextBaselineAt,
      sourceName: nextSource,
      isProjectsOpen: false
    });
    await get().refreshList();
  },

  addNote: async (text, photos) => {
    const projectId = await ensureProject();
    const pipe = usePipingStore.getState();
    const comp = pipe.selectedComponentId ? pipe.graph.components.get(pipe.selectedComponentId) : undefined;
    const photoIds: string[] = [];
    for (const file of photos) {
      try {
        const ph = await compressPhoto(file);
        photoIds.push(await savePhoto(projectId, ph.blob, ph.width, ph.height));
      } catch (err) {
        status(`No se pudo guardar la foto ${file.name}: ${(err as Error).message}`);
      }
    }
    const note: FieldNote = {
      id: newId('nota'),
      componentId: comp?.id,
      componentLabel: comp ? componentLabel(pipe.graph.serialize().components[comp.id]) : undefined,
      text: text.trim(),
      createdAt: Date.now(),
      photoIds
    };
    const notes = [...get().notes, note];
    set({ notes });
    if (!(await updateProject(projectId, { notes }))) {
      set({ notes: get().notes.filter((n) => n.id !== note.id) });
      throw new Error('No se pudo guardar la nota en este equipo. Probá de nuevo antes de cerrar.');
    }
    status(`Nota guardada${note.componentLabel ? ` en ${note.componentLabel}` : ''}${photoIds.length ? ` con ${photoIds.length} foto${photoIds.length > 1 ? 's' : ''}` : ''}.`);
  },

  updateNote: async (id, text) => {
    const { projectId } = get();
    if (!projectId) return;
    const notes = get().notes.map((n) => (n.id === id ? { ...n, text } : n));
    set({ notes });
    await updateProject(projectId, { notes });
  },

  deleteNote: async (id) => {
    const { projectId } = get();
    if (!projectId) return;
    const note = get().notes.find((n) => n.id === id);
    for (const ph of note?.photoIds ?? []) await deletePhoto(ph);
    const notes = get().notes.filter((n) => n.id !== id);
    set({ notes });
    await updateProject(projectId, { notes });
  },

  saveWelds: async (rows, patch) => {
    if (!rows.length) return;
    const projectId = await ensureProject();
    const weldLog = applyWeldPatch(get().weldLog, rows, patch);
    set({ weldLog });
    const saved = await updateProject(projectId, { weldLog });
    status(
      saved
        ? `Registro guardado: ${rows.length === 1 ? rows[0].weld.number : `${rows.length} soldaduras`}.`
        : 'No se pudo guardar el registro de soldaduras en este equipo. Probá de nuevo antes de cerrar.'
    );
  },

  setSpoolQaStage: async (spoolIds, stage, meta) => {
    const ids = Array.isArray(spoolIds) ? spoolIds : [spoolIds];
    if (!ids.length) return;
    const projectId = await ensureProject();
    const graph = usePipingStore.getState().graph;
    const res = computeSpools(graph);
    const spoolQa = applySpoolQaPatch(graph, res, get().spoolQa, ids, stage, meta);
    set({ spoolQa });
    const saved = await updateProject(projectId, { spoolQa });
    if (get().qaView) usePipingStore.setState((s) => ({ version: s.version + 1 }));
    if (!saved) return status('No se pudo guardar el avance QA en este equipo. Probá de nuevo antes de cerrar.');
    status(
      ids.length === 1
        ? `QA ${ids[0]}: ${QA_STAGE_LABEL[stage]}.`
        : `QA actualizado en ${ids.length} spools: ${QA_STAGE_LABEL[stage]}.`
    );
  },

  toggleQaView: (force) => {
    const next = force !== undefined ? force : !get().qaView;
    set(next ? { qaView: true, fieldView: false } : { qaView: false });
    if (next && usePipingStore.getState().spoolView) {
      usePipingStore.setState({ spoolView: false });
    }
    usePipingStore.setState((s) => ({ version: s.version + 1 }));
  },

  setQrScannerOpen: (open) => set({ isQrScannerOpen: open }),

  openSpool: async (spoolId, openModal = true) => {
    const show = () => {
      if (openModal) {
        set({ spoolRequest: spoolId, isProjectsOpen: false });
        usePipingStore.setState({ isSpoolsOpen: true });
      }
      return true;
    };
    if (computeSpools(usePipingStore.getState().graph).spools.some((s) => s.id === spoolId)) return show();
    for (const meta of await listProjects()) {
      if (meta.id === get().projectId) continue;
      const rec = await getProject(meta.id);
      // El número de spool empieza con el de la línea: así se saltean rápido los demás proyectos
      if (!rec || !JSON.stringify(rec.state).includes(JSON.stringify(spoolId.replace(/-SP\d+$/, '')).slice(1, -1))) continue;
      const graph = new PipingGraph(rec.state.activeSpec);
      graph.deserialize(rec.state);
      if (!computeSpools(graph).spools.some((s) => s.id === spoolId)) continue;
      await get().openProject(rec.id);
      return show();
    }
    status(`El spool ${spoolId} no está en los proyectos de este equipo. Abrí la copia .achero del proyecto y volvé a escanear.`);
    return false;
  },

  acceptBaseline: async () => {
    const projectId = await ensureProject();
    const state = usePipingStore.getState().graph.serialize();
    const now = Date.now();
    set({ baseline: state, baselineAt: now });
    if (!(await updateProject(projectId, { state, baseline: state, baselineAt: now }))) return;
    status('El modelo actual quedó como nueva base: los próximos cambios se registran desde acá.');
  },

  toggleProjects: () => {
    const open = !get().isProjectsOpen;
    set({ isProjectsOpen: open, backupMessage: null });
    if (open) void get().refreshList();
  },
  toggleField: () => set((s) => ({ isFieldOpen: !s.isFieldOpen })),
  toggleFieldView: () => {
    const next = !get().fieldView;
    set(next ? { fieldView: true, qaView: false } : { fieldView: false });
    usePipingStore.setState((s) => ({ version: s.version + 1 }));
  }
}));

registerStorageHooks({
  onSaveResult: (error) => {
    if (useProjectStore.getState().saveError !== error) useProjectStore.setState({ saveError: error });
  },
  onProjectCreated: (rec, reason) => {
    useProjectStore.getState().attach(rec);
    if (reason === 'nuevo') return;
    // La copia sale de lo que dejó la otra ventana: el modelo que vale acá es el de la pantalla
    void saveGraphToIndexedDb(usePipingStore.getState().graph.serialize());
    status(`Este proyecto se cambió en otra ventana: para no pisarlo, lo de esta quedó en "${rec.name}".`);
  }
});

// La comparación es del proyecto abierto: al pasar a otro se cierra
useProjectStore.subscribe((s, prev) => {
  if (s.projectId !== prev.projectId && prev.projectId) useRevisionStore.getState().close();
});

provideWeldLog(() => useProjectStore.getState().weldLog);

usePipingStore.subscribe((s, prev) => {
  if (s.spoolView && !prev.spoolView && useProjectStore.getState().qaView) {
    useProjectStore.setState({ qaView: false });
  }
});
