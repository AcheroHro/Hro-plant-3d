import type { PipingGraph } from '../core/graph/PipingGraph';

/**
 * Devuelve las piezas visibles ordenadas en secuencia física punta-a-punta a través de las juntas.
 * En un spool Caño 10 m → Codo → Caño 10 m permite caminar pieza por pieza con ◀ / ▶.
 */
export function orderedSpoolComponents(
  graph: PipingGraph,
  visibleIds?: Set<string> | null
): string[] {
  const ids = Array.from(graph.components.keys()).filter((id) => !visibleIds || visibleIds.has(id));
  if (ids.length <= 1) return ids;

  const idSet = new Set(ids);
  const neighbors = new Map<string, string[]>();
  for (const id of ids) {
    const comp = graph.components.get(id);
    if (!comp) continue;
    const ports = [...comp.ports].sort((a, b) => a.index - b.index);
    const list: string[] = [];
    for (const p of ports) {
      if (!p.connectedJointId) continue;
      const joint = graph.joints.get(p.connectedJointId);
      if (!joint) continue;
      const otherPortId = joint.portAId === p.id ? joint.portBId : joint.portAId;
      const otherPort = graph.ports.get(otherPortId);
      if (!otherPort || !idSet.has(otherPort.componentId) || otherPort.componentId === id) continue;
      if (!list.includes(otherPort.componentId)) list.push(otherPort.componentId);
    }
    neighbors.set(id, list);
  }

  const visited = new Set<string>();
  const ordered: string[] = [];

  const dfs = (start: string) => {
    const stack = [start];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (visited.has(current)) continue;
      visited.add(current);
      ordered.push(current);
      const nexts = neighbors.get(current) ?? [];
      for (let i = nexts.length - 1; i >= 0; i--) {
        if (!visited.has(nexts[i])) stack.push(nexts[i]);
      }
    }
  };

  // Arrancar primero desde extremos terminales (grado <= 1) para recorrer cada línea de punta a punta
  for (const id of ids) {
    if (!visited.has(id) && (neighbors.get(id)?.length ?? 0) <= 1) dfs(id);
  }
  // Circuitos cerrados restantes
  for (const id of ids) {
    if (!visited.has(id)) dfs(id);
  }

  return ordered;
}

/** Devuelve la pieza anterior (`delta = -1`) o siguiente (`delta = 1`) del spool con wrap-around */
export function stepSpoolComponent(
  graph: PipingGraph,
  currentComponentId: string | null,
  selectedPortId: string | null,
  delta: -1 | 1,
  visibleIds?: Set<string> | null
): string | null {
  const ordered = orderedSpoolComponents(graph, visibleIds);
  if (!ordered.length) return null;

  const current =
    currentComponentId && ordered.includes(currentComponentId)
      ? currentComponentId
      : selectedPortId
        ? graph.ports.get(selectedPortId)?.componentId ?? null
        : null;

  if (!current) return delta === 1 ? ordered[0] : ordered[ordered.length - 1];
  const idx = ordered.indexOf(current);
  if (idx === -1) return delta === 1 ? ordered[0] : ordered[ordered.length - 1];
  return ordered[(idx + delta + ordered.length) % ordered.length];
}
