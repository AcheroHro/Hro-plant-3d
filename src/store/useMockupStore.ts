import { create } from 'zustand';
import { Mockup, parseMockup } from '../core/drawings/mockup';
import { getActiveProjectId, getProject, MockupRecord, saveProjectItems } from '../persistence/indexedDbStorage';

interface MockupState {
  projectId: string | null;
  record: MockupRecord | null;
  mockup: Mockup | null;
  loadForActiveProject: () => Promise<void>;
  /** Guarda el archivo en el proyecto. Lanza el error si no se puede leer */
  setFile: (name: string, text: string, off: (m: Mockup) => string[]) => Mockup;
  toggle: (id: string) => void;
  remove: () => void;
}

const read = (rec: MockupRecord | null | undefined): Mockup | null => {
  try {
    return rec ? parseMockup(rec.text) : null;
  } catch {
    return null;
  }
};

/** Equipos y estructura de la maqueta 3D, por proyecto: solo se dibujan en los planos 2D */
export const useMockupStore = create<MockupState>((set, get) => ({
  projectId: null,
  record: null,
  mockup: null,

  loadForActiveProject: async () => {
    const id = getActiveProjectId();
    if (id === get().projectId) return;
    set({ projectId: id, record: null, mockup: null });
    if (!id) return;
    const rec = (await getProject(id))?.mockup ?? null;
    if (get().projectId === id) set({ record: rec, mockup: read(rec) });
  },

  setFile: (name, text, off) => {
    const mockup = parseMockup(text);
    const record: MockupRecord = { name, text, off: off(mockup) };
    set({ projectId: getActiveProjectId(), record, mockup });
    saveProjectItems({ mockup: record });
    return mockup;
  },

  toggle: (id) => {
    const cur = get().record;
    if (!cur) return;
    const record = { ...cur, off: cur.off.includes(id) ? cur.off.filter((x) => x !== id) : [...cur.off, id] };
    set({ record });
    saveProjectItems({ mockup: record });
  },

  remove: () => {
    set({ record: null, mockup: null });
    saveProjectItems({ mockup: undefined });
  }
}));
