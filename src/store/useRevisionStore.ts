import { create } from 'zustand';
import { compareRevision, RevisionComparison } from '../core/revision/compareRevision';
import type { PipingGraph } from '../core/graph/PipingGraph';
import type { WeldRecord } from '../core/welds/weldLog';
import { Isolation, isolatedIds, usePipingStore } from './usePipingStore';

/** Revisión nueva cargada para comparar con el modelo actual (no se guarda con el proyecto) */
interface RevisionState {
  files: { name: string; content: string }[];
  next: PipingGraph | null;
  isOpen: boolean;
  /** Pintar los cambios en el 3D */
  painted: boolean;
  /** Antes: el modelo actual. Después: como queda con la revisión, con lo borrado en rojo */
  view: 'before' | 'after';
  close: () => void;
}

export const useRevisionStore = create<RevisionState>((set) => ({
  files: [],
  next: null,
  isOpen: false,
  painted: true,
  view: 'after',
  close: () => set({ files: [], next: null, isOpen: false })
}));

let cache: { graph: PipingGraph; version: number; next: PipingGraph; weldLog: WeldRecord[]; result: RevisionComparison } | null = null;
let weldLogOf: () => WeldRecord[] = () => [];
/** El registro de soldaduras vive en el proyecto; lo informa él para no importarse mutuamente */
export const provideWeldLog = (read: () => WeldRecord[]) => {
  weldLogOf = read;
};

/** Diferencias con la revisión cargada; se rehacen solo si cambió el modelo */
export function currentComparison(): RevisionComparison | null {
  const { next } = useRevisionStore.getState();
  if (!next) return (cache = null);
  const { graph, version } = usePipingStore.getState();
  const weldLog = weldLogOf();
  if (!cache || cache.graph !== graph || cache.version !== version || cache.next !== next || cache.weldLog !== weldLog) {
    cache = { graph, version, next, weldLog, result: compareRevision(graph, next, weldLog) };
  }
  return cache.result;
}

/** La comparación, solo si se está pintando en el 3D */
export const activeRevision = (): RevisionComparison | null => (useRevisionStore.getState().painted ? currentComparison() : null);

/** Piezas del modelo que se dibujan; en "Después", de las líneas comparadas solo quedan las borradas */
export function shownIds(graph: PipingGraph, isolation: Isolation | null, hiddenLines?: ReadonlySet<string> | null): Set<string> | null {
  const base = isolatedIds(graph, isolation, hiddenLines);
  const revision = useRevisionStore.getState().view === 'after' ? activeRevision() : null;
  if (!revision) return base;
  return new Set([...(base ?? graph.components.keys())].filter((id) => !revision.scope.has(id) || revision.currentKinds.get(id) === 'deleted'));
}
