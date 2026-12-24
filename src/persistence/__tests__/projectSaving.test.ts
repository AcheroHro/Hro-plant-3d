import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { FakeIndexedDb, FakeStorage } from '../../__tests__/fakeIndexedDb';
import { loadSpec } from '../../__tests__/fixtures';
import type { ProjectRecord } from '../indexedDbStorage';

let db: FakeIndexedDb;
let shared: FakeStorage;

/** Una ventana de la app: sus propios módulos y su sessionStorage; la base y localStorage son comunes */
async function openWindow() {
  vi.resetModules();
  const session = new FakeStorage();
  const focus = () => vi.stubGlobal('sessionStorage', session);
  focus();
  const three = await import('three');
  const pipe = (await import('../../store/usePipingStore')).usePipingStore;
  const project = (await import('../../store/useProjectStore')).useProjectStore;
  const storage = await import('../indexedDbStorage');
  pipe.setState({ specReader: await loadSpec('CS150'), specCode: 'CS150' });
  const trace = async (dir: [number, number, number], mm: number) => {
    focus();
    pipe.setState({ activeDirection: new three.Vector3(...dir) as THREE.Vector3, numpadValue: String(mm) });
    pipe.getState().applyRouting();
    await storage.flushPendingSave();
  };
  return { pipe, project, storage, trace, focus };
}

const projects = () => [...(db.stores.get('projects')?.values() ?? [])] as ProjectRecord[];
const count = (p: ProjectRecord) => Object.keys(p.state.components).length;

beforeEach(() => {
  db = new FakeIndexedDb();
  shared = new FakeStorage();
  vi.stubGlobal('indexedDB', db);
  vi.stubGlobal('localStorage', shared);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('Guardado de proyectos', () => {
  it('el primer trazado crea el proyecto y la pantalla queda en él: la nota se guarda', async () => {
    const w = await openWindow();
    await w.trace([1, 0, 0], 1000);
    expect(projects()).toHaveLength(1);
    expect(w.project.getState().projectId).toBe(projects()[0].id);
    await w.project.getState().addNote('Interferencia con viga', []);
    expect(projects()[0].notes.map((n) => n.text)).toEqual(['Interferencia con viga']);
  });

  it('una nota antes de trazar nada también se guarda', async () => {
    const w = await openWindow();
    await w.project.getState().addNote('Falta acceso', []);
    expect(projects()).toHaveLength(1);
    expect(projects()[0].notes).toHaveLength(1);
  });

  it('dos ventanas con proyectos distintos no se pisan', async () => {
    const a = await openWindow();
    await a.trace([1, 0, 0], 1000);
    const b = await openWindow();
    await b.project.getState().newProject('Otro');
    await a.trace([0, 1, 0], 1000);
    expect(projects().map(count)).toEqual([3, 0]);
  });

  it('dos ventanas con el mismo proyecto: la segunda sigue en una copia y no se pierde nada', async () => {
    const a = await openWindow();
    await a.trace([1, 0, 0], 1000);
    const id = projects()[0].id;
    const b = await openWindow();
    await b.project.getState().openProject(id);
    await a.trace([0, 1, 0], 1000);
    await a.project.getState().addNote('de A', []);
    await b.trace([0, 0, 1], 500);
    await b.storage.flushPendingSave();
    expect(projects()).toHaveLength(2);
    const [original, copy] = projects();
    expect(original.state).toEqual(a.pipe.getState().graph.serialize());
    expect(original.notes).toHaveLength(1);
    expect(copy.state).toEqual(b.pipe.getState().graph.serialize());
    expect(b.project.getState().projectId).toBe(copy.id);
    // Las dos siguen guardando cada una en el suyo
    await a.trace([1, 0, 0], 700);
    await b.trace([1, 0, 0], 700);
    expect(projects()).toHaveLength(2);
    expect(projects()[1].state).toEqual(b.pipe.getState().graph.serialize());
  });

  it('sin espacio: avisa, no cambia de proyecto y al reintentar guarda todo', async () => {
    const w = await openWindow();
    await w.trace([1, 0, 0], 1000);
    db.failWrites = true;
    await w.trace([0, 1, 0], 1000);
    expect(w.project.getState().saveError).toContain('espacio');
    expect(count(projects()[0])).toBe(1);
    await expect(w.project.getState().addNote('x', [])).rejects.toThrow('No se pudo guardar la nota');
    const id = w.project.getState().projectId;
    await w.project.getState().newProject();
    expect(w.project.getState().projectId).toBe(id);
    expect(w.pipe.getState().graph.components.size).toBe(3);

    db.failWrites = false;
    await w.project.getState().retrySave();
    expect(w.project.getState().saveError).toBeNull();
    expect(projects()).toHaveLength(1);
    expect(count(projects()[0])).toBe(3);
  });

  it('sin espacio desde el primer trazado: al reintentar entra un solo proyecto', async () => {
    const w = await openWindow();
    await w.storage.loadActiveProject();
    db.failWrites = true;
    await w.trace([1, 0, 0], 1000);
    await w.trace([0, 1, 0], 1000);
    expect(projects()).toHaveLength(0);
    expect(w.project.getState().saveError).toBeTruthy();
    db.failWrites = false;
    await w.project.getState().retrySave();
    expect(projects().map(count)).toEqual([3]);
    expect(w.project.getState().projectId).toBe(projects()[0].id);
  });

  it('el proyecto se abre con la spec que cargó el usuario, y avisa si no está', async () => {
    const w = await openWindow();
    const data = structuredClone((await loadSpec('AES-CPVC80')).catalog.data);
    data.specName = 'MI-CPVC';
    // Como la dejaba la versión anterior: solo como última usada, y después se activó otra
    await w.storage.loadSpecCache();
    db.stores.get('spec_cache')!.set('active_spec', { data, savedAt: 1 });
    await w.storage.saveSpecCache({ data: (await loadSpec('CS150')).catalog.data, savedAt: 2 });
    await w.trace([1, 0, 0], 1000);
    const [p] = projects();
    const store = db.stores.get('projects')!;
    store.set('propia', { ...p, id: 'propia', state: { ...p.state, activeSpec: 'MI-CPVC' } });
    store.set('falta', { ...p, id: 'falta', state: { ...p.state, activeSpec: 'NO-ESTA' } });
    await w.project.getState().openProject('propia');
    expect(w.pipe.getState().specCode).toBe('MI-CPVC');
    expect(w.pipe.getState().graph.activeSpec).toBe('MI-CPVC');
    await w.project.getState().openProject('falta');
    expect(w.pipe.getState().statusMessage).toContain('NO-ESTA, que no está en este equipo');
  });
});
