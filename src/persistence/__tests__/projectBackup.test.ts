import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeIndexedDb, FakeStorage } from '../../__tests__/fakeIndexedDb';
import type { ProjectMeta, ProjectRecord } from '../indexedDbStorage';

let db: FakeIndexedDb;
const PIXELS = new Uint8Array([1, 2, 250]);

/** La app en un equipo, con su propia base */
async function phone(records: Partial<ProjectRecord>[] = []) {
  vi.resetModules();
  db = new FakeIndexedDb();
  vi.stubGlobal('indexedDB', db);
  vi.stubGlobal('localStorage', new FakeStorage());
  vi.stubGlobal('sessionStorage', new FakeStorage());
  const storage = await import('../indexedDbStorage');
  const backup = await import('../projectBackup');
  await storage.listProjects();
  for (const r of records) await storage.putProject(record(r));
  return { storage, backup, db };
}
const record = (r: Partial<ProjectRecord>): ProjectRecord => ({
  id: 'a',
  name: 'Skid',
  createdAt: 1,
  updatedAt: 10,
  rev: 3,
  state: { components: {} } as ProjectRecord['state'],
  baseline: null,
  notes: [],
  ...r
});
const saved = (d: FakeIndexedDb) => [...d.stores.get('projects')!.values()] as ProjectRecord[];

beforeEach(() => {
  // Node no trae FileReader
  vi.stubGlobal(
    'FileReader',
    class {
      result = '';
      onload = () => undefined;
      readAsDataURL(b: Blob) {
        void b.arrayBuffer().then((x) => {
          this.result = `data:;base64,${Buffer.from(x).toString('base64')}`;
          this.onload();
        });
      }
    }
  );
});

describe('Respaldo de todos los proyectos', () => {
  const note = { id: 'n', text: 'Interferencia', createdAt: 5, photoIds: ['f1'] };
  const photo = { id: 'f1', projectId: 'a', blob: new Blob([PIXELS], { type: 'image/jpeg' }), width: 2, height: 1, createdAt: 5 };
  const source = async () => {
    const p = await phone([{ notes: [note], weldLog: [{ key: 'SW-1' }] as never }, { id: 'b', name: 'Línea 2' }]);
    p.db.stores.get('photos')!.set('f1', photo);
    const { blob, count, missingPhotos } = await p.backup.buildBackup(1000);
    return { p, text: await blob.text(), count, missingPhotos };
  };

  it('en un equipo nuevo vuelven todos iguales, con notas y fotos', async () => {
    const { p, text, count, missingPhotos } = await source();
    expect([count, missingPhotos]).toEqual([2, 0]);
    const before = saved(p.db);
    const q = await phone();
    expect(q.backup.isBackup(text)).toBe(true);
    expect(q.storage.isProjectBundle(text)).toBe(false);
    expect(await q.backup.restoreBackup(text)).toEqual({ added: ['Skid', 'Línea 2'], copied: [], same: 0, failed: [], missing: 0 });
    expect(saved(q.db)).toEqual(before);
    const ph = (await q.storage.getPhoto('f1'))!;
    expect(new Uint8Array(await ph.blob.arrayBuffer())).toEqual(PIXELS);
    expect(ph.projectId).toBe('a');
    expect(await q.backup.restoreBackup(text)).toMatchObject({ added: [], same: 2 });
  });

  it('no pisa un proyecto que cambió: entra una copia, una sola vez', async () => {
    const { text } = await source();
    const q = await phone([{ name: 'Skid corregido', updatedAt: 99, rev: 8 }]);
    expect(await q.backup.restoreBackup(text)).toMatchObject({ added: ['Línea 2'], copied: ['Skid'] });
    await q.backup.restoreBackup(text);
    expect(saved(q.db)).toHaveLength(3);
    expect(saved(q.db)[0]).toMatchObject({ id: 'a', name: 'Skid corregido', rev: 8 });
    const copy = saved(q.db).find((x) => x.name.startsWith('Skid (respaldo'))!;
    // Con sus propias fotos: borrar un proyecto no deja al otro sin las suyas
    expect((await q.storage.getPhoto(copy.notes[0].photoIds[0]))!.projectId).toBe(copy.id);
  });

  it('archivo cortado: recupera lo que llegó y avisa lo que falta', async () => {
    const { text } = await source();
    const q = await phone();
    expect(await q.backup.restoreBackup(text.slice(0, -30))).toMatchObject({ added: ['Skid'], missing: 1 });
  });

  it('sin espacio: dice cuáles no entraron y no los deja a medias', async () => {
    const { text } = await source();
    const q = await phone();
    q.db.failWrites = true;
    const r = await q.backup.restoreBackup(text);
    expect(r.failed).toEqual(['Skid (no queda espacio)', 'Línea 2 (no queda espacio)']);
    expect(saved(q.db)).toHaveLength(0);
    expect(q.db.stores.get('photos')!.size).toBe(0);
  });

  it('avisa a las dos semanas, y solo si hubo cambios', async () => {
    const { backup } = await phone();
    const day = 86400000;
    const p = { componentCount: 5, noteCount: 0, createdAt: 0, updatedAt: 3 * day } as ProjectMeta;
    expect(backup.backupDue([p], null, 13 * day)).toBe(false);
    expect(backup.backupDue([p], null, 15 * day)).toBe(true);
    expect(backup.backupDue([p], 2 * day, 17 * day)).toBe(true);
    expect(backup.backupDue([p], 4 * day, 30 * day)).toBe(false);
    expect(backup.backupDue([{ ...p, componentCount: 0 }], null, 30 * day)).toBe(false);
  });
});
