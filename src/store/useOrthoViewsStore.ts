import { create } from 'zustand';
import type { OrthoDocKind, OrthoPipeStyle, OrthoTableId, OrthoView } from '../core/drawings/orthoSheet';
import type { OrthoDims } from '../core/drawings/orthoDims';
import type { ClipBox } from '../core/drawings/orthoSolids';
import type { PaperSize } from '../core/drawings/sheet';
import { getActiveProjectId, getProject, updateProject } from '../persistence/indexedDbStorage';

export interface SavedOrthoView {
  id: string;
  name: string;
  views: OrthoView[];
  separate: boolean;
  box: ClipBox | null;
  cuts: { PLANTA?: number; ALZADO?: number; PERFIL?: number };
  pipeStyle: OrthoPipeStyle;
  showBop: boolean;
  fixedScale: number | null;
  docKind?: OrthoDocKind;
  paper?: PaperSize;
  showGrid?: boolean;
  /** Vistas guardadas antes de poder elegir las tablas */
  showBom?: boolean;
  hiddenTables?: OrthoTableId[];
  detailZoom?: number;
  drawingNumber?: string;
  /** Cotas elegidas; las vistas guardadas antes de poder elegirlas salen con todas, como se guardaron */
  dims?: OrthoDims;
  showLineLabels?: boolean;
  createdAt: number;
}

export type SavedOrthoViewPatch = Partial<Omit<SavedOrthoView, 'id' | 'createdAt'>>;

interface OrthoViewsState {
  projectId: string | null;
  items: SavedOrthoView[];
  activePresetId: string | null;
  /** Cotas de la lámina en pantalla: arranca sin ninguna */
  dims: OrthoDims;
  /** Cambia las cotas de la lámina y, si hay una vista guardada abierta, también las de esa vista */
  setDims: (dims: OrthoDims) => void;
  loadForActiveProject: () => Promise<void>;
  saveOrthoView: (data: Omit<SavedOrthoView, 'id' | 'createdAt'>) => SavedOrthoView;
  updateOrthoView: (id: string, patch: SavedOrthoViewPatch) => void;
  removeOrthoView: (id: string) => void;
  setActivePresetId: (id: string | null) => void;
  clearAll: () => void;
}

const copyDims = (dims: OrthoDims): OrthoDims => (Array.isArray(dims) ? dims.map((d) => ({ ...d })) : dims);

const makeId = () => `ov-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const persist = (items: SavedOrthoView[]) => {
  const id = getActiveProjectId();
  if (id) void updateProject(id, { orthoViews: items });
};

/** Vistas ortogonales y Cubos Ortho guardados por proyecto (sin importar usePipingStore para evitar ciclos) */
export const useOrthoViewsStore = create<OrthoViewsState>((set, get) => ({
  projectId: null,
  items: [],
  activePresetId: null,
  dims: [],

  setDims: (dims) => {
    set({ dims });
    const active = get().activePresetId;
    if (active) get().updateOrthoView(active, { dims });
  },

  loadForActiveProject: async () => {
    const id = getActiveProjectId();
    if (id === get().projectId) return;
    set({ projectId: id, items: [], activePresetId: null, dims: [] });
    if (!id) return;
    const rec = await getProject(id);
    if (get().projectId === id) {
      set({ items: Array.isArray(rec?.orthoViews) ? rec.orthoViews : [] });
    }
  },

  saveOrthoView: (data) => {
    const entry: SavedOrthoView = {
      ...data,
      name: data.name.trim() || `Vista ${get().items.length + 1}`,
      views: [...data.views],
      box: data.box ? { min: [...data.box.min], max: [...data.box.max] } : null,
      cuts: { ...data.cuts },
      ...(data.dims ? { dims: copyDims(data.dims) } : {}),
      id: makeId(),
      createdAt: Date.now()
    };
    const next = [...get().items, entry];
    set({ projectId: getActiveProjectId(), items: next, activePresetId: entry.id });
    persist(next);
    return entry;
  },

  updateOrthoView: (id, patch) => {
    const next = get().items.map((item) => {
      if (item.id !== id) return item;
      return {
        ...item,
        ...patch,
        ...(patch.views ? { views: [...patch.views] } : {}),
        ...(patch.box !== undefined
          ? {
              box: patch.box
                ? {
                    min: [...patch.box.min] as [number, number, number],
                    max: [...patch.box.max] as [number, number, number]
                  }
                : null
            }
          : {}),
        ...(patch.cuts ? { cuts: { ...patch.cuts } } : {}),
        ...(patch.dims ? { dims: copyDims(patch.dims) } : {})
      };
    });
    set({ items: next });
    persist(next);
  },

  removeOrthoView: (id) => {
    const next = get().items.filter((item) => item.id !== id);
    const activePresetId = get().activePresetId === id ? null : get().activePresetId;
    set({ items: next, activePresetId });
    persist(next);
  },

  setActivePresetId: (id) => {
    const view = id ? get().items.find((item) => item.id === id) : undefined;
    set({ activePresetId: id, ...(view ? { dims: copyDims(view.dims ?? 'all') } : {}) });
  },

  clearAll: () => {
    set({ items: [], activePresetId: null, dims: [] });
    persist([]);
  }
}));
