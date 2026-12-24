import { blobToBase64, done, openDb, PHOTOS, PhotoRecord, PROJECTS, ProjectBundle, ProjectMeta, ProjectRecord, req } from './indexedDbStorage';

/**
 * Respaldo de todos los proyectos en un solo archivo .achero. Va una línea con el encabezado y una por
 * proyecto (la misma copia que baja "Copia .achero"): si el archivo se corta, lo que llegó se recupera igual.
 */

interface BackupHeader {
  format: 'achero-backup';
  version: 1;
  createdAt: number;
  count: number;
}

const DAY = 86400000;
const LAST_KEY = 'achero.lastBackup';
const SNOOZE_KEY = 'achero.backupSnooze';

const readTime = (key: string): number | null => {
  try {
    return Number(localStorage.getItem(key)) || null;
  } catch {
    return null;
  }
};
const writeTime = (key: string, t: number) => {
  try {
    localStorage.setItem(key, String(t));
  } catch {
    // sin almacenamiento
  }
};

export const getLastBackupAt = () => readTime(LAST_KEY);
export const setLastBackupAt = (t: number) => writeTime(LAST_KEY, t);
/** Posponer el aviso tres días */
export const snoozeBackup = (now = Date.now()) => writeTime(SNOOZE_KEY, now + 3 * DAY);
export const backupSnoozed = (now = Date.now()) => (readTime(SNOOZE_KEY) ?? 0) > now;

/** Dos semanas sin respaldo y con cambios desde el último; sin ninguno, se cuenta desde el proyecto más viejo */
export function backupDue(projects: ProjectMeta[], last: number | null, now = Date.now()): boolean {
  const used = projects.filter((p) => p.componentCount > 0 || p.noteCount > 0);
  if (!used.length) return false;
  const since = last ?? Math.min(...used.map((p) => p.createdAt));
  return now - since >= 14 * DAY && used.some((p) => p.updatedAt > (last ?? 0));
}

export interface BackupResult {
  blob: Blob;
  count: number;
  /** Fotos anotadas que ya no están en el equipo */
  missingPhotos: number;
}

/** Arma el respaldo. Si algo no se puede leer lanza el error: un respaldo incompleto no puede pasar por bueno */
export async function buildBackup(now = Date.now()): Promise<BackupResult> {
  const db = await openDb();
  const ids = await req(db.transaction(PROJECTS).objectStore(PROJECTS).getAllKeys());
  const parts: Blob[] = [];
  let missingPhotos = 0;
  for (const id of ids) {
    const project = (await req(db.transaction(PROJECTS).objectStore(PROJECTS).get(id))) as ProjectRecord | undefined;
    if (!project) continue;
    const photos: ProjectBundle['photos'] = [];
    for (const pid of new Set(project.notes.flatMap((n) => n.photoIds))) {
      const ph = (await req(db.transaction(PHOTOS).objectStore(PHOTOS).get(pid))) as PhotoRecord | undefined;
      if (ph) photos.push({ id: ph.id, width: ph.width, height: ph.height, createdAt: ph.createdAt, type: ph.blob.type, data: await blobToBase64(ph.blob) });
      else missingPhotos++;
    }
    const bundle: ProjectBundle = { format: 'achero-project', version: 1, project, photos };
    // De a un proyecto: con muchas fotos, un solo texto con todo puede no entrar en la memoria del teléfono
    parts.push(new Blob([JSON.stringify(bundle), '\n']));
  }
  const header: BackupHeader = { format: 'achero-backup', version: 1, createdAt: now, count: parts.length };
  return { blob: new Blob([JSON.stringify(header), '\n', ...parts], { type: 'application/json' }), count: parts.length, missingPhotos };
}

export function isBackup(text: string): boolean {
  return /^\s*\{\s*"format"\s*:\s*"achero-backup"/.test(text.slice(0, 200));
}

export interface RestoreResult {
  /** Proyectos que no estaban */
  added: string[];
  /** Ya estaban con otros cambios: el del respaldo entró como copia aparte */
  copied: string[];
  /** Ya estaban iguales */
  same: number;
  /** No se pudieron leer o guardar */
  failed: string[];
  /** Proyectos que el archivo dice tener y no trae */
  missing: number;
}

/** Recupera un respaldo sin pisar ni borrar nada de lo que hay en el equipo */
export async function restoreBackup(text: string): Promise<RestoreResult> {
  const result: RestoreResult = { added: [], copied: [], same: 0, failed: [], missing: 0 };
  let header: BackupHeader | null = null;
  let read = 0;
  for (let from = 0; from < text.length; ) {
    const end = text.indexOf('\n', from);
    const line = text.slice(from, end < 0 ? text.length : end).trim();
    from = end < 0 ? text.length : end + 1;
    if (!line) continue;
    if (!header) {
      header = JSON.parse(line) as BackupHeader;
      if (header.version !== 1) throw new Error('El respaldo es de una versión más nueva de la app. Actualizala y volvé a probar.');
      continue;
    }
    let bundle: ProjectBundle;
    try {
      bundle = JSON.parse(line) as ProjectBundle;
      if (bundle.format !== 'achero-project' || !bundle.project?.id || !bundle.project.state) continue;
    } catch {
      continue; // línea cortada: queda contada en `missing`
    }
    read++;
    try {
      const outcome = await restoreProject(bundle, header.createdAt);
      if (outcome === 'same') result.same++;
      else result[outcome].push(bundle.project.name);
    } catch (err) {
      const e = err as { name?: string; message?: string } | null;
      result.failed.push(`${bundle.project.name} (${e?.name === 'QuotaExceededError' ? 'no queda espacio' : e?.message || 'no se pudo guardar'})`);
    }
  }
  result.missing = Math.max(0, (header?.count ?? 0) - read);
  return result;
}

async function restoreProject({ project, photos }: ProjectBundle, backupAt: number): Promise<'added' | 'copied' | 'same'> {
  const db = await openDb();
  const find = async (id: string) => (await req(db.transaction(PROJECTS).objectStore(PROJECTS).get(id))) as ProjectRecord | undefined;
  const current = await find(project.id);
  const unchanged = current && current.updatedAt === project.updatedAt && (current.rev ?? 0) === (project.rev ?? 0);
  if (unchanged) return 'same';
  // El id de la copia sale del contenido: recuperar dos veces el mismo respaldo no la repite
  const suffix = current ? `-r${project.updatedAt.toString(36)}` : '';
  const id = project.id + suffix;
  if (current && (await find(id))) return 'same';
  const day = new Date(backupAt).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const rec: ProjectRecord = {
    ...project,
    id,
    name: current ? `${project.name} (respaldo ${day})` : project.name,
    notes: project.notes.map((n) => ({ ...n, photoIds: n.photoIds.map((p) => p + suffix) }))
  };
  const pictures: PhotoRecord[] = photos.map((ph) => ({
    id: ph.id + suffix,
    projectId: id,
    blob: new Blob([Uint8Array.from(atob(ph.data), (c) => c.charCodeAt(0))], { type: ph.type || 'image/jpeg' }),
    width: ph.width,
    height: ph.height,
    createdAt: ph.createdAt
  }));
  // Proyecto y fotos entran juntos o no entra ninguno
  const tx = db.transaction([PROJECTS, PHOTOS], 'readwrite');
  const saved = done(tx);
  tx.objectStore(PROJECTS).put(rec);
  for (const p of pictures) tx.objectStore(PHOTOS).put(p);
  await saved;
  return current ? 'copied' : 'added';
}
