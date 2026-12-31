import { SerializedGraphState } from '../types/piping';
import { SpecCatalogData } from '../core/specs/catalogTypes';
import { BUILT_IN_SPECS } from '../core/specs/builtInSpecs';
import { EquipmentRecord } from '../core/equipment/equipmentCatalog';
import { StructuralElement } from '../core/structure/structureCatalog';
import type { SavedOrthoView } from '../store/useOrthoViewsStore';
import type { SpoolQaRecord } from '../core/qa/spoolQa';
import { WeldRecord } from '../core/welds/weldLog';

/**
 * Todo lo que la app guarda en el teléfono (IndexedDB): proyectos de campo con su modelo, la
 * línea base contra la que se registran los cambios, las notas y las fotos; y la última spec.
 */

const DB_NAME = 'AcheroPlant3D_DB';
const DB_VERSION = 3;
const LEGACY_STORE = 'workspace_state';
const LEGACY_KEY = 'active_piping_graph';
const SPEC_STORE = 'spec_cache';
const SPEC_KEY = 'active_spec';
export const PROJECTS = 'projects';
export const PHOTOS = 'photos';
const ACTIVE_KEY = 'achero.activeProject';

export interface FieldNote {
  id: string;
  /** Pieza a la que se refiere (si se tomó con una pieza seleccionada) */
  componentId?: string;
  /** Descripción de la pieza al momento de la nota (por si después se borra) */
  componentLabel?: string;
  text: string;
  createdAt: number;
  photoIds: string[];
}

/** Referencia de obra: líneas de un DXF dibujadas de fondo */
export interface ReferenceRecord {
  name: string;
  /** Segmentos en unidades del dibujo: x1, y1, z1, x2, y2, z2, ... */
  segments: number[];
  /** Milímetros por unidad del dibujo */
  scale: number;
  visible: boolean;
}

/** Equipos y estructura bajados de la maqueta 3D, para los planos 2D */
export interface MockupRecord {
  name: string;
  /** El archivo tal como vino: guardado como texto no demora cada guardado del proyecto */
  text: string;
  /** Clases y lados que no se dibujan */
  off: string[];
}

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** Archivo PCF de origen */
  sourceName?: string;
  specName?: string;
  state: SerializedGraphState;
  /** Modelo tal como llegó de Plant: los cambios de campo se miden contra esto */
  baseline: SerializedGraphState | null;
  baselineAt?: number;
  notes: FieldNote[];
  reference?: ReferenceRecord;
  equipment?: EquipmentRecord[];
  structures?: StructuralElement[];
  orthoViews?: SavedOrthoView[];
  mockup?: MockupRecord;
  spoolQa?: SpoolQaRecord[];
  /** Registro de soldaduras de obra */
  weldLog?: WeldRecord[];
  /** Sube con cada guardado: así una ventana se entera de que otra cambió el proyecto */
  rev?: number;
}

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  sourceName?: string;
  lineNumber?: string;
  componentCount: number;
  noteCount: number;
  hasBaseline: boolean;
}

export interface PhotoRecord {
  id: string;
  projectId: string;
  blob: Blob;
  width: number;
  height: number;
  createdAt: number;
}

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no está disponible en este entorno.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LEGACY_STORE)) db.createObjectStore(LEGACY_STORE);
      if (!db.objectStoreNames.contains(SPEC_STORE)) db.createObjectStore(SPEC_STORE);
      if (!db.objectStoreNames.contains(PROJECTS)) db.createObjectStore(PROJECTS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(PHOTOS)) {
        const photos = db.createObjectStore(PHOTOS, { keyPath: 'id' });
        photos.createIndex('projectId', 'projectId');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });
  return dbPromise;
}

export function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Una escritura vale recién cuando termina la transacción: sin espacio, falla ahí y no en el `put` */
export function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Se cortó el guardado.'));
    tx.onerror = () => reject(tx.error);
  });
}

async function store(name: string, mode: IDBTransactionMode = 'readonly'): Promise<IDBObjectStore> {
  const db = await openDb();
  return db.transaction(name, mode).objectStore(name);
}

/**
 * Pide que el navegador no borre los proyectos cuando el teléfono se queda sin espacio.
 * Chrome lo decide solo (con la app instalada dice que sí); no molesta con una pregunta.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Proyecto activo

/**
 * Proyecto abierto en esta ventana. Cada ventana tiene el suyo: `localStorage` es común a todas y
 * solo dice cuál abrir en una ventana nueva; `sessionStorage` lo recuerda si esta se recarga.
 */
let activeId: string | null | undefined;

export function getActiveProjectId(): string | null {
  if (activeId === undefined) {
    try {
      activeId = sessionStorage.getItem(ACTIVE_KEY) ?? localStorage.getItem(ACTIVE_KEY);
    } catch {
      activeId = null;
    }
  }
  return activeId ?? null;
}

export function setActiveProjectId(id: string | null): void {
  activeId = id;
  for (const area of ['sessionStorage', 'localStorage'] as const) {
    try {
      if (id) globalThis[area].setItem(ACTIVE_KEY, id);
      else globalThis[area].removeItem(ACTIVE_KEY);
    } catch {
      // sin almacenamiento
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Avisos del guardado

export interface StorageHooks {
  /** Se guardó (null) o no se pudo guardar (motivo) */
  onSaveResult?: (error: string | null) => void;
  /** El guardado creó un proyecto: porque no había, o ('otra-ventana') para no pisar el que cambió otra */
  onProjectCreated?: (rec: ProjectRecord, reason: 'nuevo' | 'otra-ventana') => void;
}

let hooks: StorageHooks = {};

export function registerStorageHooks(next: StorageHooks): void {
  hooks = { ...hooks, ...next };
}

function saveFailed(err: unknown): void {
  console.warn('No se pudo guardar:', err);
  const e = err as { name?: string; message?: string } | null;
  hooks.onSaveResult?.(e?.name === 'QuotaExceededError' ? 'no queda espacio en este equipo' : e?.message || 'el navegador no dejó guardar');
}

/** Última revisión de cada proyecto que esta ventana leyó o escribió */
const knownRev = new Map<string, number>();
/** Proyectos que esta ventana pasó a una copia: lo que faltaba guardar va a la copia */
const forkedTo = new Map<string, string>();

/** Esta ventana abre el proyecto: desde acá, un guardado ajeno se detecta */
export function markProjectOpened(rec: ProjectRecord): void {
  knownRev.set(rec.id, rec.rev ?? 0);
  forkedTo.delete(rec.id);
}

// ---------------------------------------------------------------------------------------------
// Proyectos

export async function getProject(id: string): Promise<ProjectRecord | null> {
  try {
    return ((await req((await store(PROJECTS)).get(id))) as ProjectRecord) || null;
  } catch {
    return null;
  }
}

export async function putProject(rec: ProjectRecord): Promise<void> {
  const s = await store(PROJECTS, 'readwrite');
  const saved = done(s.transaction);
  await Promise.all([req(s.put(rec)), saved]);
}

export async function listProjects(): Promise<ProjectMeta[]> {
  try {
    const all = (await req((await store(PROJECTS)).getAll())) as ProjectRecord[];
    return all
      .map((p) => ({
        id: p.id,
        name: p.name,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        sourceName: p.sourceName,
        lineNumber: p.state.activeLineNumber,
        componentCount: Object.keys(p.state.components).length,
        noteCount: p.notes.length,
        hasBaseline: Boolean(p.baseline)
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

/** Proyecto abierto que todavía no entró en la base (sin espacio): el próximo guardado lo escribe entero */
let unsaved: ProjectRecord | null = null;

/**
 * Crea el proyecto y lo deja activo. Si no se puede guardar, se trabaja igual con él en memoria, con el
 * aviso a la vista; con `required`, en cambio, lanza el error y sigue activo el anterior.
 */
export async function createProject(init: {
  name: string;
  state: SerializedGraphState;
  baseline?: SerializedGraphState | null;
  sourceName?: string;
  notes?: FieldNote[];
}, required = false): Promise<ProjectRecord> {
  const now = Date.now();
  const rec: ProjectRecord = {
    id: newId('prj'),
    name: init.name,
    createdAt: now,
    updatedAt: now,
    sourceName: init.sourceName,
    specName: init.state.activeSpec,
    state: init.state,
    baseline: init.baseline ?? null,
    baselineAt: init.baseline ? now : undefined,
    notes: init.notes ?? [],
    rev: 1
  };
  try {
    await putProject(rec);
    unsaved = null;
    hooks.onSaveResult?.(null);
  } catch (err) {
    if (required) throw err;
    unsaved = rec;
    saveFailed(err);
  }
  markProjectOpened(rec);
  setActiveProjectId(rec.id);
  return rec;
}

type ProjectPatch = Partial<Omit<ProjectRecord, 'id' | 'rev'>>;

let writing: Promise<unknown> = Promise.resolve();

/** Escribe los cambios, de a uno; null si el proyecto ya no existe. Si no se pudo guardar, lanza el error */
function writeProject(id: string, patch: ProjectPatch): Promise<ProjectRecord | null> {
  const turn = writing.then(() => writeOnce(forkedTo.get(id) ?? id, patch));
  writing = turn.catch(() => undefined);
  return turn;
}

async function writeOnce(id: string, patch: ProjectPatch): Promise<ProjectRecord | null> {
  const s = await store(PROJECTS, 'readwrite');
  const saved = done(s.transaction);
  // Si algo falla antes, la transacción también termina en error: que no quede sin atender
  saved.catch(() => undefined);
  const cur = ((await req(s.get(id))) as ProjectRecord | undefined) ?? (unsaved?.id === id ? unsaved : undefined);
  if (!cur) return null;
  const known = knownRev.get(id);
  if (known !== undefined && (cur.rev ?? 0) !== known) return forkProject(cur, patch);
  const next: ProjectRecord = { ...cur, ...patch, updatedAt: Date.now(), rev: (cur.rev ?? 0) + 1 };
  await req(s.put(next));
  await saved;
  if (known !== undefined) knownRev.set(id, next.rev!);
  if (unsaved?.id === id) unsaved = null;
  return next;
}

/** Otra ventana cambió este proyecto: lo de esta va a una copia y no se pierde nada de ninguna de las dos */
async function forkProject(cur: ProjectRecord, patch: ProjectPatch): Promise<ProjectRecord> {
  const merged = { ...cur, ...patch };
  const id = newId('prj');
  const notes: FieldNote[] = [];
  for (const n of merged.notes) {
    const photoIds: string[] = [];
    for (const pid of n.photoIds) {
      const ph = await getPhoto(pid);
      if (ph) photoIds.push(await savePhoto(id, ph.blob, ph.width, ph.height));
    }
    notes.push({ ...n, photoIds });
  }
  const now = Date.now();
  const rec: ProjectRecord = { ...merged, id, name: `${cur.name} (otra ventana)`, notes, createdAt: now, updatedAt: now, rev: 1 };
  await putProject(rec);
  markProjectOpened(rec);
  forkedTo.set(cur.id, id);
  setActiveProjectId(id);
  hooks.onProjectCreated?.(rec, 'otra-ventana');
  return rec;
}

/** Guarda cambios del proyecto; null si no se pudo (el aviso sale por `onSaveResult`) */
export async function updateProject(id: string, patch: ProjectPatch): Promise<ProjectRecord | null> {
  try {
    const rec = await writeProject(id, patch);
    if (rec) hooks.onSaveResult?.(null);
    return rec;
  } catch (err) {
    saveFailed(err);
    return null;
  }
}

export async function deleteProject(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([PROJECTS, PHOTOS], 'readwrite');
  tx.objectStore(PROJECTS).delete(id);
  const keys = await req(tx.objectStore(PHOTOS).index('projectId').getAllKeys(id));
  for (const k of keys) tx.objectStore(PHOTOS).delete(k);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  knownRev.delete(id);
  if (unsaved?.id === id) unsaved = null;
  if (getActiveProjectId() === id) {
    // Lo que quedaba por guardar era de este proyecto: no tiene que volver a crearlo
    pendingState = null;
    setActiveProjectId(null);
  }
}

// ---------------------------------------------------------------------------------------------
// Modelo del proyecto activo (lo que llaman las acciones de edición)

type ProjectItems = Pick<ProjectRecord, 'equipment' | 'structures' | 'mockup'>;

/** Equipos y estructuras puestos cuando el proyecto todavía no existe: entran en él apenas se crea */
let itemsWaiting: ProjectItems = {};

/** Guarda los equipos o las estructuras en el proyecto activo */
export function saveProjectItems(items: ProjectItems): void {
  const id = getActiveProjectId();
  if (id) void updateProject(id, items);
  else itemsWaiting = { ...itemsWaiting, ...items };
}

let pendingState: SerializedGraphState | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

let flushing: Promise<void> = Promise.resolve();

/** Un guardado por vez: dos juntos podían crear dos proyectos */
function flushState(): Promise<void> {
  flushing = flushing.then(flushOnce);
  return flushing;
}

async function flushOnce(): Promise<void> {
  const state = pendingState;
  pendingState = null;
  saveTimer = null;
  if (!state) return;
  try {
    const id = getActiveProjectId();
    if (id && (await writeProject(id, { state, specName: state.activeSpec }))) {
      hooks.onSaveResult?.(null);
      return;
    }
    let rec = await createProject({ name: state.activeLineNumber || 'Proyecto', state });
    const items = itemsWaiting;
    itemsWaiting = {};
    if (unsaved) {
      // No entró: el modelo queda pendiente y el resto va con el proyecto en memoria
      Object.assign(unsaved, items);
      pendingState ??= state;
    } else if (Object.keys(items).length) rec = (await updateProject(rec.id, items)) ?? rec;
    hooks.onProjectCreated?.(rec, 'nuevo');
  } catch (err) {
    // Queda pendiente: se vuelve a probar con el próximo cambio, con Reintentar o al salir
    pendingState ??= state;
    saveFailed(err);
  }
}

/** Guarda el modelo en el proyecto activo (agrupa las escrituras seguidas) */
export function saveGraphToIndexedDb(state: SerializedGraphState): Promise<void> {
  pendingState = state;
  if (saveTimer) clearTimeout(saveTimer);
  return new Promise((resolve) => {
    saveTimer = setTimeout(() => flushState().finally(resolve), 250);
  });
}

/** Escribe ya lo pendiente (antes de cambiar de proyecto o cerrar la app); false si algo quedó sin guardar */
export async function flushPendingSave(): Promise<boolean> {
  if (saveTimer) clearTimeout(saveTimer);
  await flushState();
  // Sin base de datos (ventana privada en algunos navegadores) no hay nada que esperar: el aviso ya está a la vista
  return pendingState === null || typeof indexedDB === 'undefined';
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => void flushPendingSave());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushPendingSave();
  });
}

/**
 * Proyecto activo al abrir la app. Si viene de una versión sin proyectos, pasa el modelo que
 * estaba guardado a un proyecto nuevo.
 */
let loading: Promise<ProjectRecord | null> | null = null;

export function loadActiveProject(): Promise<ProjectRecord | null> {
  // Una sola carga a la vez: si la app arranca dos veces seguidas no migra el modelo dos veces
  loading ??= loadActiveProjectOnce().finally(() => {
    loading = null;
  });
  return loading;
}

async function loadActiveProjectOnce(): Promise<ProjectRecord | null> {
  try {
    const id = getActiveProjectId();
    if (id) {
      const p = await getProject(id);
      if (p) {
        // En una ventana nueva el activo viene de la anterior: desde acá es también el de esta
        setActiveProjectId(p.id);
        markProjectOpened(p);
        return p;
      }
    }
    const metas = await listProjects();
    if (metas.length) {
      const p = await getProject(metas[0].id);
      if (p) {
        setActiveProjectId(p.id);
        markProjectOpened(p);
        return p;
      }
    }
    const legacy = (await req((await store(LEGACY_STORE)).get(LEGACY_KEY))) as SerializedGraphState | undefined;
    if (legacy && Object.keys(legacy.components).length) {
      const rec = await createProject({ name: legacy.activeLineNumber || 'Proyecto 1', state: legacy, sourceName: legacy.pcf?.sourceName });
      await req((await store(LEGACY_STORE, 'readwrite')).delete(LEGACY_KEY));
      return rec;
    }
  } catch (err) {
    console.warn('No se pudo recuperar el proyecto:', err);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Fotos

export async function savePhoto(projectId: string, blob: Blob, width: number, height: number): Promise<string> {
  const rec: PhotoRecord = { id: newId('foto'), projectId, blob, width, height, createdAt: Date.now() };
  await req((await store(PHOTOS, 'readwrite')).put(rec));
  return rec.id;
}

export async function getPhoto(id: string): Promise<PhotoRecord | null> {
  try {
    return ((await req((await store(PHOTOS)).get(id))) as PhotoRecord) || null;
  } catch {
    return null;
  }
}

export async function deletePhoto(id: string): Promise<void> {
  try {
    await req((await store(PHOTOS, 'readwrite')).delete(id));
  } catch {
    // ya no está
  }
}

// ---------------------------------------------------------------------------------------------
// Copia de un proyecto en un archivo (.achero) para pasarlo entre el teléfono y la PC

export interface ProjectBundle {
  format: 'achero-project';
  version: 1;
  project: ProjectRecord;
  photos: { id: string; width: number; height: number; createdAt: number; type: string; data: string }[];
}

export const blobToBase64 = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });

export async function exportProjectBundle(id: string): Promise<string | null> {
  const project = await getProject(id);
  if (!project) return null;
  const ids = new Set(project.notes.flatMap((n) => n.photoIds));
  const photos: ProjectBundle['photos'] = [];
  for (const pid of ids) {
    const ph = await getPhoto(pid);
    if (ph) photos.push({ id: ph.id, width: ph.width, height: ph.height, createdAt: ph.createdAt, type: ph.blob.type, data: await blobToBase64(ph.blob) });
  }
  const bundle: ProjectBundle = { format: 'achero-project', version: 1, project, photos };
  return JSON.stringify(bundle);
}

export function isProjectBundle(text: string): boolean {
  return /^\s*\{\s*"format"\s*:\s*"achero-project"/.test(text);
}

/** Importa una copia como proyecto nuevo (no pisa el original si ya existe) */
export async function importProjectBundle(text: string): Promise<ProjectRecord> {
  const bundle = JSON.parse(text) as ProjectBundle;
  if (bundle.format !== 'achero-project') throw new Error('El archivo no es un proyecto de Achero Plant 3D.');
  const src = bundle.project;
  const rec = await createProject({
    name: src.name,
    state: src.state,
    baseline: src.baseline,
    sourceName: src.sourceName,
    notes: []
  }, true);
  const idMap = new Map<string, string>();
  for (const ph of bundle.photos) {
    const bytes = Uint8Array.from(atob(ph.data), (c) => c.charCodeAt(0));
    idMap.set(ph.id, await savePhoto(rec.id, new Blob([bytes], { type: ph.type || 'image/jpeg' }), ph.width, ph.height));
  }
  const notes = src.notes.map((n) => ({ ...n, photoIds: n.photoIds.map((p) => idMap.get(p)).filter((p): p is string => Boolean(p)) }));
  return (
    (await updateProject(rec.id, {
      notes,
      baselineAt: src.baselineAt,
      createdAt: src.createdAt,
      reference: src.reference,
      equipment: src.equipment,
      structures: src.structures,
      orthoViews: src.orthoViews,
      mockup: src.mockup,
      spoolQa: src.spoolQa,
      weldLog: src.weldLog
    })) ?? rec
  );
}

// ---------------------------------------------------------------------------------------------
// Spec activa ya parseada (JSON), para abrir la app sin conexión y sin volver a leer SQLite

export interface CachedSpecEntry {
  data: SpecCatalogData;
  connectorsXml?: string;
  savedAt: number;
}

const ownSpecKey = (name: string) => `spec:${name.toUpperCase()}`;

/**
 * Guarda la spec como la última usada. Las que cargó el usuario (`own`) quedan además por nombre,
 * para volver a abrirlas con el proyecto que las usa; si elige la integrada del mismo nombre, manda esa.
 */
export async function saveSpecCache(entry: CachedSpecEntry, own = false): Promise<void> {
  try {
    const s = await store(SPEC_STORE, 'readwrite');
    const key = ownSpecKey(entry.data.specName);
    const saved = done(s.transaction);
    saved.catch(() => undefined);
    // Una spec propia guardada por una versión anterior solo está como "última usada": no perderla
    const last = (await req(s.get(SPEC_KEY))) as CachedSpecEntry | undefined;
    if (last && !BUILT_IN_SPECS.includes(last.data.specName)) s.put(last, ownSpecKey(last.data.specName));
    s.put(entry, SPEC_KEY);
    if (own) s.put(entry, key);
    else s.delete(key);
    await saved;
  } catch (err) {
    console.warn('Advertencia: No se pudo guardar la spec en IndexedDB:', err);
  }
}

/** Última spec usada o, con `name`, la que cargó el usuario con ese nombre */
export async function loadSpecCache(name?: string): Promise<CachedSpecEntry | null> {
  try {
    return ((await req((await store(SPEC_STORE)).get(name ? ownSpecKey(name) : SPEC_KEY))) as CachedSpecEntry) || null;
  } catch (err) {
    console.warn('Advertencia: No se pudo leer la spec guardada:', err);
    return null;
  }
}
