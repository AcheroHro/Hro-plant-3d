import { create } from 'zustand';
import {
  PortalFrameOptions,
  StructuralElement,
  StructuralKind,
  createFootingUnderColumn,
  createPortalFrameElements,
  createStructureFromPreset,
  makeStructureId,
  nextStructureTag
} from '../core/structure/structureCatalog';
import { getActiveProjectId, getProject, saveProjectItems } from '../persistence/indexedDbStorage';

export interface StructureSyncHooks {
  /** Antes de cada cambio que se puede deshacer. Con la misma `key` seguida (varios +100) es un solo paso */
  onBeforeChange?: (key?: string) => void;
  onSelectStructure?: (id: string | null) => void;
}

let syncHooks: StructureSyncHooks = {};

/** Registra callbacks desde usePipingStore para evitar dependencias circulares entre stores */
export function registerStructureSync(hooks: StructureSyncHooks): void {
  syncHooks = { ...syncHooks, ...hooks };
}

export type StructurePatch = Partial<
  Pick<
    StructuralElement,
    'tag' | 'position' | 'rotationDeg' | 'profileId' | 'lengthMm' | 'widthMm' | 'heightMm' | 'hasBasePlate' | 'braceStyle' | 'steelCap'
  >
>;

interface StructureState {
  projectId: string | null;
  items: StructuralElement[];
  selectedStructureId: string | null;
  /** Falta leer los del proyecto: `items` todavía no vale */
  loading: boolean;
  loadForActiveProject: () => Promise<void>;
  setSelectedStructureId: (id: string | null) => void;
  addStructure: (kind: StructuralKind, overrides?: Partial<StructuralElement>) => StructuralElement;
  addPortalFrame: (opts?: PortalFrameOptions) => StructuralElement[];
  addFootingForColumn: (columnId: string) => StructuralElement | null;
  repeatStructure: (id: string, count: number, stepMm: number, axis: 'X' | 'Y') => StructuralElement[];
  duplicateStructure: (id: string) => StructuralElement | null;
  updateStructure: (id: string, patch: StructurePatch) => void;
  rotateStructure: (id: string, deltaDeg?: number) => void;
  toggleVisible: (id: string) => void;
  removeStructure: (id: string) => void;
  clearAll: () => void;
  /** Los deja como estaban en otro paso del historial; lo que está oculto ahora sigue oculto */
  restore: (items: StructuralElement[]) => void;
}

const persist = (items: StructuralElement[]) => saveProjectItems({ structures: items });

/** Estructuras metálicas (W/IPE/HEB/UPN), bases H°A° y durmientes (sleepers) por proyecto */
export const useStructureStore = create<StructureState>((set, get) => ({
  projectId: null,
  items: [],
  selectedStructureId: null,
  loading: false,

  loadForActiveProject: async () => {
    const id = getActiveProjectId();
    if (id === get().projectId) return;
    set({ projectId: id, items: [], selectedStructureId: null, loading: !!id });
    if (!id) return;
    const rec = await getProject(id);
    if (get().projectId === id) {
      set({ items: Array.isArray(rec?.structures) ? rec.structures : [], loading: false });
    }
  },

  setSelectedStructureId: (id) => {
    set({ selectedStructureId: id });
    if (id) syncHooks.onSelectStructure?.(id);
  },

  addStructure: (kind, overrides) => {
    const current = get().items;
    const tag = overrides?.tag ?? nextStructureTag(current, kind);
    const sameKindCount = current.filter((i) => i.kind === kind).length;
    const defaultPos: [number, number, number] | undefined = overrides?.position
      ? undefined
      : (() => {
          const offset = sameKindCount * 1800;
          if (kind === 'beam') return [offset, 0, 3200] as [number, number, number];
          if (kind === 'sleeper') return [offset, 0, 350] as [number, number, number];
          return [offset, 0, 200] as [number, number, number];
        })();
    const created = createStructureFromPreset(kind, sameKindCount, {
      ...overrides,
      tag,
      ...(defaultPos ? { position: defaultPos } : {})
    });
    const next = [...current, created];
    syncHooks.onBeforeChange?.();
    set({ projectId: getActiveProjectId(), items: next });
    persist(next);
    return created;
  },

  addPortalFrame: (opts) => {
    const current = get().items;
    const existingFrames = current.filter((i) => i.kind === 'column').length;
    const origin: [number, number, number] = opts?.origin ?? [Math.floor(existingFrames / 4) * 5000, 0, 0];
    const created = createPortalFrameElements(current, { ...opts, origin });
    const next = [...current, ...created];
    syncHooks.onBeforeChange?.();
    set({ projectId: getActiveProjectId(), items: next });
    persist(next);
    return created;
  },

  addFootingForColumn: (columnId) => {
    const current = get().items;
    const col = current.find((i) => i.id === columnId && i.kind === 'column');
    if (!col) return null;
    const footing = createFootingUnderColumn(col, current.filter((i) => i.kind === 'footing').length);
    footing.tag = nextStructureTag(current, 'footing');
    const next = [...current, footing];
    syncHooks.onBeforeChange?.();
    set({ items: next });
    persist(next);
    return footing;
  },

  repeatStructure: (id, count, stepMm, axis) => {
    const current = get().items;
    const src = current.find((i) => i.id === id);
    if (!src || count < 1 || !Number.isFinite(stepMm) || Math.abs(stepMm) < 50) return [];
    const safeCount = Math.min(20, Math.floor(count));
    const working = [...current];
    const created: StructuralElement[] = [];
    for (let i = 1; i <= safeCount; i++) {
      const pos: [number, number, number] = [...src.position];
      pos[axis === 'X' ? 0 : 1] += stepMm * i;
      const copy: StructuralElement = {
        ...src,
        id: makeStructureId(),
        tag: nextStructureTag(working, src.kind),
        position: pos
      };
      working.push(copy);
      created.push(copy);
    }
    syncHooks.onBeforeChange?.();
    set({ items: working });
    persist(working);
    return created;
  },

  duplicateStructure: (id) => {
    const created = get().repeatStructure(id, 1, 2000, 'X');
    if (!created.length) return null;
    const copy = created[0];
    set({ selectedStructureId: copy.id });
    syncHooks.onSelectStructure?.(copy.id);
    return copy;
  },

  updateStructure: (id, patch) => {
    syncHooks.onBeforeChange?.(`${id}:${Object.keys(patch).join()}`);
    const next = get().items.map((item) => (item.id === id ? { ...item, ...patch } : item));
    set({ items: next });
    persist(next);
  },

  rotateStructure: (id, deltaDeg = 90) => {
    syncHooks.onBeforeChange?.();
    const next = get().items.map((item) =>
      item.id === id ? { ...item, rotationDeg: ((item.rotationDeg + deltaDeg) % 360 + 360) % 360 } : item
    );
    set({ items: next });
    persist(next);
  },

  toggleVisible: (id) => {
    const next = get().items.map((item) => (item.id === id ? { ...item, visible: !item.visible } : item));
    set({ items: next });
    persist(next);
  },

  removeStructure: (id) => {
    syncHooks.onBeforeChange?.();
    const next = get().items.filter((item) => item.id !== id);
    const sel = get().selectedStructureId === id ? null : get().selectedStructureId;
    set({ items: next, selectedStructureId: sel });
    persist(next);
  },

  clearAll: () => {
    syncHooks.onBeforeChange?.();
    set({ items: [], selectedStructureId: null });
    persist([]);
  },

  restore: (items) => {
    const visible = new Map(get().items.map((i) => [i.id, i.visible]));
    const next = items.map((i) => ({ ...i, visible: visible.get(i.id) ?? i.visible }));
    const sel = get().selectedStructureId;
    set({ items: next, selectedStructureId: next.some((i) => i.id === sel) ? sel : null });
    persist(next);
  }
}));
