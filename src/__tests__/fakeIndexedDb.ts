/**
 * IndexedDB mínima en memoria para las pruebas: lo que usa `indexedDbStorage`. Con `failWrites`, las
 * transacciones de escritura fallan al terminar, como cuando el equipo se queda sin espacio.
 */
export class FakeIndexedDb {
  stores = new Map<string, Map<string, unknown>>();
  failWrites = false;

  open() {
    const request: Record<string, unknown> = {};
    setTimeout(() => {
      const db = {
        objectStoreNames: { contains: (n: string) => this.stores.has(n) },
        createObjectStore: (n: string) => {
          this.stores.set(n, new Map());
          return { createIndex: () => undefined };
        },
        transaction: (_names: unknown, mode: string) => this.transaction(mode)
      };
      request.result = db;
      if (!this.stores.size) (request.onupgradeneeded as () => void)?.();
      (request.onsuccess as () => void)?.();
    });
    return request;
  }

  private transaction(mode: string) {
    const undo: (() => void)[] = [];
    let open = 0;
    const tx: Record<string, unknown> = { error: null };
    const finish = () =>
      setTimeout(() => {
        if (open) return;
        if (this.failWrites && mode === 'readwrite' && undo.length) {
          undo.reverse().forEach((u) => u());
          tx.error = new DOMException('lleno', 'QuotaExceededError');
          (tx.onabort as () => void)?.();
        } else (tx.oncomplete as () => void)?.();
      });
    const run = (fn: () => unknown) => {
      const r: Record<string, unknown> = {};
      open++;
      setTimeout(() => {
        r.result = fn();
        open--;
        (r.onsuccess as () => void)?.();
        finish();
      });
      return r;
    };
    tx.objectStore = (name: string) => {
      const data = this.stores.get(name)!;
      const set = (k: string, v: unknown) => {
        const had = data.has(k);
        const old = data.get(k);
        undo.push(() => (had ? data.set(k, old) : data.delete(k)));
        if (v === undefined) data.delete(k);
        else data.set(k, structuredClone(v));
      };
      return {
        transaction: tx,
        get: (k: string) => run(() => structuredClone(data.get(k))),
        getAll: () => run(() => structuredClone([...data.values()])),
        getAllKeys: () => run(() => [...data.keys()]),
        put: (v: { id: string }, k?: string) => run(() => set(k ?? v.id, v)),
        delete: (k: string) => run(() => set(k, undefined)),
        index: () => ({ getAllKeys: (id: string) => run(() => [...data].filter(([, v]) => (v as { projectId: string }).projectId === id).map(([k]) => k)) })
      };
    };
    return tx;
  }
}

export class FakeStorage {
  private data = new Map<string, string>();
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
  removeItem = (k: string) => void this.data.delete(k);
}
