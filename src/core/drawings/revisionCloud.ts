import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { diffStates } from '../field/changeLog';
import { matchPieces } from '../revision/compareRevision';
import { Component, SerializedComponent, SerializedGraphState } from '../../types/piping';
import { convexHull } from './orthoSheet';
import { add, clamp, len, mul, norm, perp, sub } from './paperGeometry';
import { fitText, Pt } from './sheet';
import { SheetBuilder } from './sheetBuilder';

export interface RevisionCluster {
  /** Piezas actuales modificadas agrupadas en la misma zona */
  componentIds: string[];
  /** Puntos de piezas borradas cercanas a este plano (mm en 3D) */
  deletedPoints: THREE.Vector3[];
}

function alignBaselineIds(baseline: SerializedGraphState, current: SerializedGraphState): SerializedGraphState {
  const curComps = Object.values(current.components);
  const baseComps = Object.values(baseline.components);
  if (!curComps.length || !baseComps.length) return baseline;
  const anyShared = curComps.some((c) => baseline.components[c.id] !== undefined);
  if (anyShared) return baseline;

  // Sin IDs compartidos (ej. PCF re-importado): emparejar geométricamente con matchPieces
  const newToOld = matchPieces(baseComps, curComps);
  if (!newToOld.size) return baseline;
  const oldToNew = new Map<string, string>();
  for (const [newId, oldId] of newToOld) oldToNew.set(oldId, newId);

  const mappedComps: Record<string, SerializedComponent> = {};
  for (const [oldId, comp] of Object.entries(baseline.components)) {
    const newId = oldToNew.get(oldId) ?? oldId;
    mappedComps[newId] = { ...comp, id: newId };
  }
  return { ...baseline, components: mappedComps };
}

/**
 * Calcula zonas de revisión (clusters conectados) entre el modelo actual y la línea base `baseline`.
 */
export function computeRevisionClusters(
  graph: PipingGraph,
  baseline: SerializedGraphState,
  mainIds: ReadonlySet<string>
): RevisionCluster[] {
  const current = graph.serialize();
  const alignedBase = alignBaselineIds(baseline, current);
  const changes = diffStates(alignedBase, current);
  if (!changes.length) return [];

  const changedIds = new Set<string>();
  const deletedPoints: THREE.Vector3[] = [];

  for (const ch of changes) {
    if (ch.kind === 'deleted') {
      const oldComp = alignedBase.components[ch.componentId];
      if (!oldComp) continue;
      const pts = oldComp.ports.length ? oldComp.ports.map((p) => p.position) : oldComp.centerline;
      for (const [x, y, z] of pts) {
        const v = new THREE.Vector3(x, y, z);
        const touchesMain = [...mainIds].some((id) => {
          const c = graph.components.get(id);
          return c?.ports.some((p) => p.position.distanceTo(v) <= 5);
        });
        if (touchesMain) {
          deletedPoints.push(v);
          break;
        }
      }
      continue;
    }
    const ids = ch.componentIds?.length ? ch.componentIds : ch.componentId ? [ch.componentId] : [];
    for (const id of ids) {
      if (mainIds.has(id)) changedIds.add(id);
    }
  }

  // Adyacencia entre piezas cambiadas conectadas por juntas
  const adj = new Map<string, Set<string>>();
  for (const id of changedIds) adj.set(id, new Set());
  for (const j of graph.joints.values()) {
    const a = graph.ports.get(j.portAId)?.componentId;
    const b = graph.ports.get(j.portBId)?.componentId;
    if (a && b && changedIds.has(a) && changedIds.has(b)) {
      adj.get(a)!.add(b);
      adj.get(b)!.add(a);
    }
  }

  const visited = new Set<string>();
  const clusters: RevisionCluster[] = [];
  for (const id of changedIds) {
    if (visited.has(id)) continue;
    const queue = [id];
    const group: string[] = [];
    visited.add(id);
    while (queue.length) {
      const cur = queue.shift()!;
      group.push(cur);
      for (const next of adj.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    clusters.push({ componentIds: group, deletedPoints: [] });
  }

  if (deletedPoints.length) {
    if (clusters.length) clusters[0].deletedPoints.push(...deletedPoints);
    else clusters.push({ componentIds: [], deletedPoints });
  }

  return clusters;
}

function expandHull(hull: Pt[], pad: number, b: SheetBuilder): Pt[] {
  const cx = hull.reduce((s, p) => s + p[0], 0) / hull.length;
  const cy = hull.reduce((s, p) => s + p[1], 0) / hull.length;
  const minX = b.area.x0 + 1.2;
  const maxX = b.area.x1 - 1.2;
  const minY = b.area.y0 + 1.2;
  const maxY = b.area.y1 - 1.2;
  return hull.map(([x, y]) => {
    const vx = x - cx;
    const vy = y - cy;
    const l = Math.hypot(vx, vy) || 1;
    return [clamp(x + (vx / l) * pad, minX, maxX), clamp(y + (vy / l) * pad, minY, maxY)];
  });
}

function scallopedCloud(hull: Pt[], chord = 3.4, bulge = 1.35): Pt[] {
  if (hull.length < 3) return hull;
  const cx = hull.reduce((s, p) => s + p[0], 0) / hull.length;
  const cy = hull.reduce((s, p) => s + p[1], 0) / hull.length;
  const out: Pt[] = [];

  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const z = hull[(i + 1) % hull.length];
    const edge = sub(z, a);
    const L = len(edge);
    if (L < 0.3) continue;
    const arcs = Math.max(1, Math.round(L / chord));
    const d = norm(edge);
    const pLeft = perp(d);
    const mid: Pt = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
    const nOutward = pLeft[0] * (cx - mid[0]) + pLeft[1] * (cy - mid[1]) < 0 ? pLeft : mul(pLeft, -1);

    for (let k = 0; k < arcs; k++) {
      const p0 = add(a, mul(edge, k / arcs));
      const p1 = add(a, mul(edge, (k + 1) / arcs));
      const samples = 4;
      for (let s = 0; s < samples; s++) {
        const t = s / samples;
        const base: Pt = [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
        const lift = Math.sin(t * Math.PI) * bulge;
        out.push(add(base, mul(nOutward, lift)));
      }
    }
  }
  return out;
}

function collectClusterPoints(graph: PipingGraph, cluster: RevisionCluster, P: (v: THREE.Vector3) => Pt): Pt[] {
  const pts: Pt[] = [];
  const pushComp = (c: Component) => {
    for (const p of c.ports) pts.push(P(p.position));
    for (const p of c.centerline) pts.push(P(p));
  };
  for (const id of cluster.componentIds) {
    const c = graph.components.get(id);
    if (c) pushComp(c);
  }
  for (const v of cluster.deletedPoints) pts.push(P(v));
  return pts;
}

/**
 * Dibuja nubes de revisión festoneadas en capa `REVISION` y su triángulo equilátero con código de revisión.
 * Usa `b.place` para garantizar 0 solapamientos con textos y cotas.
 */
export function drawRevisionClouds(
  b: SheetBuilder,
  graph: PipingGraph,
  clusters: RevisionCluster[],
  P: (v: THREE.Vector3) => Pt,
  revisionCode: string
): number {
  const code = fitText((revisionCode || 'A').trim().toUpperCase(), 1.85, 3.0, true);
  let drawn = 0;

  for (const cluster of clusters) {
    const raw = collectClusterPoints(graph, cluster, P);
    if (!raw.length) continue;

    let hull = convexHull(raw);
    if (hull.length < 3) {
      const xs = raw.map((p) => p[0]);
      const ys = raw.map((p) => p[1]);
      const x0 = Math.min(...xs) - 2.5;
      const x1 = Math.max(...xs) + 2.5;
      const y0 = Math.min(...ys) - 2.5;
      const y1 = Math.max(...ys) + 2.5;
      hull = [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1]
      ];
    }

    const padded = expandHull(hull, 3.2, b);
    const cloud = scallopedCloud(padded, 3.4, 1.35);
    if (cloud.length >= 3) {
      b.poly(cloud, true, 0.32, 'REVISION');
    }

    // Punto ancla: vértice superior derecho del contorno expandido
    const anchor = padded.reduce((best, p) => (p[0] + p[1] > best[0] + best[1] ? p : best), padded[0]);
    const { c, edge, leader } = b.place(anchor, 2.7, 2.7, {
      gaps: [1.5, 3.5, 6, 9, 13, 18],
      leaderFrom: 4.5,
      prefer: [45, 135, -45, -135]
    });
    if (leader) b.line(edge, anchor, 0.16, 'REVISION');

    const r = 2.4;
    const tri: Pt[] = [
      [c[0], c[1] + r],
      [c[0] - r * 0.866, c[1] - r * 0.5],
      [c[0] + r * 0.866, c[1] - r * 0.5]
    ];
    b.poly(tri, true, 0.32, 'REVISION');
    b.text([c[0], c[1] - 0.65], code, 1.85, 'REVISION', { align: 'c', bold: true });
    drawn++;
  }

  return drawn;
}
