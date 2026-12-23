import { create } from 'zustand';
import {
  EQUIPMENT_PRESETS,
  EquipmentKind,
  EquipmentNozzle,
  EquipmentRecord,
  computeNozzleLocalPose,
  createDefaultNozzle,
  createEquipmentFromPreset,
  recomputeEquipmentNozzles
} from '../core/equipment/equipmentCatalog';
import { getActiveProjectId, getProject, saveProjectItems } from '../persistence/indexedDbStorage';

export interface EquipmentSyncHooks {
  /** Antes de cada cambio que se puede deshacer. Con la misma `key` seguida (varios +100) es un solo paso */
  onBeforeChange?: (key?: string) => void;
  onSelectEquipment?: (id: string | null) => void;
  onRenameEquipment?: (equipmentId: string, newEquipmentTag: string, nozzleTags?: Record<string, string>) => void;
}

let syncHooks: EquipmentSyncHooks = {};

/** Registra callbacks desde usePipingStore para evitar dependencias circulares entre stores */
export function registerEquipmentSync(hooks: EquipmentSyncHooks): void {
  syncHooks = { ...syncHooks, ...hooks };
}

export type EquipmentPatch = Partial<
  Pick<
    EquipmentRecord,
    'tag' | 'position' | 'rotationDeg' | 'diameterMm' | 'lengthMm' | 'elevationMm' | 'heightMm' | 'beamLevelsMm'
  >
>;

interface EquipmentState {
  projectId: string | null;
  items: EquipmentRecord[];
  selectedEquipmentId: string | null;
  /** Falta leer los del proyecto: `items` todavía no vale */
  loading: boolean;
  loadForActiveProject: () => Promise<void>;
  setSelectedEquipmentId: (id: string | null) => void;
  addEquipment: (kind: EquipmentKind, position?: [number, number, number]) => EquipmentRecord;
  duplicateEquipment: (id: string) => EquipmentRecord | null;
  updateEquipment: (id: string, patch: EquipmentPatch) => void;
  rotateEquipment: (id: string, deltaDeg?: number) => void;
  toggleVisible: (id: string) => void;
  removeEquipment: (id: string) => void;
  addNozzle: (equipmentId: string, partial?: Partial<EquipmentNozzle>) => EquipmentNozzle | null;
  updateNozzle: (equipmentId: string, nozzleId: string, patch: Partial<EquipmentNozzle>) => void;
  removeNozzle: (equipmentId: string, nozzleId: string) => void;
  clearAll: () => void;
  /** Los deja como estaban en otro paso del historial; lo que está oculto ahora sigue oculto */
  restore: (items: EquipmentRecord[]) => void;
}

const persist = (items: EquipmentRecord[]) => saveProjectItems({ equipment: items });

/** Equipos de proceso (tanques, recipientes, bombas, intercambiadores, columnas...) y estructuras (pipe racks) por proyecto */
export const useEquipmentStore = create<EquipmentState>((set, get) => ({
  projectId: null,
  items: [],
  selectedEquipmentId: null,
  loading: false,

  loadForActiveProject: async () => {
    const id = getActiveProjectId();
    if (id === get().projectId) return;
    set({ projectId: id, items: [], selectedEquipmentId: null, loading: !!id });
    if (!id) return;
    const rec = await getProject(id);
    if (get().projectId === id) {
      set({ items: Array.isArray(rec?.equipment) ? rec.equipment : [], loading: false });
    }
  },

  setSelectedEquipmentId: (id) => {
    set({ selectedEquipmentId: id });
    if (id) syncHooks.onSelectEquipment?.(id);
  },

  addEquipment: (kind, position) => {
    const current = get().items;
    const sameKindCount = current.filter((e) => e.kind === kind).length;
    // Si no se indica posición, escalonar en X para que no se encimen los equipos
    const defaultPos: [number, number, number] = position ?? [current.length * 2600, 0, 0];
    const created = createEquipmentFromPreset(kind, sameKindCount, defaultPos, 0);
    const next = [...current, created];
    syncHooks.onBeforeChange?.();
    set({ projectId: getActiveProjectId(), items: next });
    persist(next);
    return created;
  },

  duplicateEquipment: (id) => {
    const current = get().items;
    const src = current.find((e) => e.id === id);
    if (!src) return null;
    const prefix = EQUIPMENT_PRESETS[src.kind]?.tagPrefix ?? 'EQ';
    const seq = 101 + current.filter((e) => e.kind === src.kind).length;
    const newId = `eq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const copy: EquipmentRecord = {
      ...src,
      id: newId,
      tag: `${prefix}-${seq}`,
      position: [src.position[0] + 2600, src.position[1], src.position[2]],
      beamLevelsMm: src.beamLevelsMm ? [...src.beamLevelsMm] : undefined,
      nozzles: src.nozzles.map((n, idx) => ({
        ...n,
        id: `${newId}-n${idx + 1}`,
        localPos: [...n.localPos],
        localDir: [...n.localDir],
        placement: n.placement ? { ...n.placement } : undefined
      }))
    };
    const next = [...current, copy];
    syncHooks.onBeforeChange?.();
    set({ items: next, selectedEquipmentId: copy.id });
    syncHooks.onSelectEquipment?.(copy.id);
    persist(next);
    return copy;
  },

  updateEquipment: (id, patch) => {
    const resized =
      patch.diameterMm !== undefined ||
      patch.lengthMm !== undefined ||
      patch.elevationMm !== undefined ||
      patch.heightMm !== undefined;
    let renamedTag: string | null = null;
    const next = get().items.map((item) => {
      if (item.id !== id) return item;
      const updated: EquipmentRecord = { ...item, ...patch };
      if (patch.tag !== undefined && patch.tag !== item.tag) renamedTag = patch.tag;
      return resized ? recomputeEquipmentNozzles(updated) : updated;
    });
    syncHooks.onBeforeChange?.(`${id}:${Object.keys(patch).join()}`);
    set({ items: next });
    if (renamedTag !== null) syncHooks.onRenameEquipment?.(id, renamedTag);
    persist(next);
  },

  rotateEquipment: (id, deltaDeg = 90) => {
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

  removeEquipment: (id) => {
    syncHooks.onBeforeChange?.();
    const next = get().items.filter((item) => item.id !== id);
    const sel = get().selectedEquipmentId === id ? null : get().selectedEquipmentId;
    set({ items: next, selectedEquipmentId: sel });
    persist(next);
  },

  addNozzle: (equipmentId, partial) => {
    let created: EquipmentNozzle | null = null;
    const next = get().items.map((item) => {
      if (item.id !== equipmentId) return item;
      const base = createDefaultNozzle(item);
      const merged: EquipmentNozzle = { ...base, ...partial, id: partial?.id || base.id };
      if (merged.placement && merged.placement.kind !== 'custom') {
        const pose = computeNozzleLocalPose(item, merged.placement);
        merged.localPos = pose.localPos;
        merged.localDir = pose.localDir;
        merged.projectionMm = pose.projectionMm;
      }
      created = merged;
      return { ...item, nozzles: [...item.nozzles, merged] };
    });
    if (created) {
      syncHooks.onBeforeChange?.();
      set({ items: next });
      persist(next);
    }
    return created;
  },

  updateNozzle: (equipmentId, nozzleId, patch) => {
    let renamed: { eqTag: string; nozTag: string } | null = null;
    const next = get().items.map((item) => {
      if (item.id !== equipmentId) return item;
      const nozzles = item.nozzles.map((n) => {
        if (n.id !== nozzleId) return n;
        const merged: EquipmentNozzle = { ...n, ...patch };
        if (patch.placement) {
          merged.placement = { ...patch.placement };
          if (merged.placement.kind !== 'custom') {
            const pose = computeNozzleLocalPose(item, merged.placement);
            merged.localPos = pose.localPos;
            merged.localDir = pose.localDir;
            merged.projectionMm = pose.projectionMm;
          }
        } else if (patch.projectionMm !== undefined && merged.placement && merged.placement.kind !== 'custom') {
          merged.placement = { ...merged.placement, projectionMm: patch.projectionMm };
          const pose = computeNozzleLocalPose(item, merged.placement);
          merged.localPos = pose.localPos;
          merged.localDir = pose.localDir;
          merged.projectionMm = pose.projectionMm;
        }
        if (patch.tag !== undefined && patch.tag !== n.tag) {
          renamed = { eqTag: item.tag, nozTag: patch.tag };
        }
        return merged;
      });
      return { ...item, nozzles };
    });
    syncHooks.onBeforeChange?.(`${nozzleId}:${Object.keys(patch).join()}`);
    set({ items: next });
    if (renamed) {
      const r = renamed as { eqTag: string; nozTag: string };
      syncHooks.onRenameEquipment?.(equipmentId, r.eqTag, { [nozzleId]: r.nozTag });
    }
    persist(next);
  },

  removeNozzle: (equipmentId, nozzleId) => {
    syncHooks.onBeforeChange?.();
    const next = get().items.map((item) =>
      item.id === equipmentId ? { ...item, nozzles: item.nozzles.filter((n) => n.id !== nozzleId) } : item
    );
    set({ items: next });
    persist(next);
  },

  clearAll: () => {
    syncHooks.onBeforeChange?.();
    set({ items: [], selectedEquipmentId: null });
    persist([]);
  },

  restore: (items) => {
    const visible = new Map(get().items.map((i) => [i.id, i.visible]));
    const next = items.map((i) => ({ ...i, visible: visible.get(i.id) ?? i.visible }));
    const sel = get().selectedEquipmentId;
    set({ items: next, selectedEquipmentId: next.some((i) => i.id === sel) ? sel : null });
    persist(next);
  }
}));
