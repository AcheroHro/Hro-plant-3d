import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { Body } from './orthoSolids';
import { fmtNd } from './isoTables';
import { Pt } from './sheet';
import type { Component } from '../../types/piping';

/** Línea y diámetro: lo que identifica a un rótulo */
export const lineKey = (graph: PipingGraph, c: Component): string =>
  `${c.parameters.lineNumber || graph.activeLineNumber || 'S/N'} · ${fmtNd(c.parameters.nominalDiameter)}`;

/** Puntos de un tramo donde se puede apoyar el rótulo: el medio primero */
const SPOTS = [0.5, 0.35, 0.65, 0.2, 0.8, 0.08, 0.92];

/**
 * Una etiqueta por línea y diámetro, en el medio de su tramo más largo en esta vista. Con `covered`, el punto
 * se busca donde el caño se ve; si otra línea lo tapa entero sale con `hidden`.
 */
export function lineTags(
  graph: PipingGraph,
  bodies: Body[],
  P: (p: THREE.Vector3) => Pt,
  opts?: { showBop?: boolean; covered?: (p: THREE.Vector3, key: string) => boolean }
): { key: string; text: string; at: Pt; anchors: Pt[]; len: number; hidden: boolean }[] {
  const best = new Map<string, { len: number; at: Pt; horizLen: number; bop?: number; seenLen: number; seen: Pt[]; all: Pt[] }>();
  for (const b of bodies) {
    const c = b.axis && graph.components.get(b.id);
    if (!c || !b.axis) continue;
    const a = P(b.axis.a);
    const z = P(b.axis.b);
    const len = Math.hypot(z[0] - a[0], z[1] - a[1]);
    const key = lineKey(graph, c);
    const isHoriz = Math.abs(b.axis.a.z - b.axis.b.z) < 2;
    const bopVal = isHoriz ? Math.round((b.axis.a.z + b.axis.b.z) / 2 - b.axis.r) : undefined;
    const cur = best.get(key) ?? { len: -1, at: [0, 0] as Pt, horizLen: -1, bop: undefined, seenLen: -1, seen: [], all: [] };
    if (len > cur.len) {
      cur.len = len;
      cur.at = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
      cur.all = SPOTS.map((t) => [a[0] + (z[0] - a[0]) * t, a[1] + (z[1] - a[1]) * t] as Pt);
    }
    if (opts?.covered && len > cur.seenLen) {
      const axis = b.axis;
      const seen = SPOTS.map((t) => axis.a.clone().lerp(axis.b, t)).filter((p) => !opts.covered!(p, key));
      if (seen.length) {
        cur.seenLen = len;
        cur.seen = seen.map(P);
      }
    }
    if (bopVal !== undefined && len > cur.horizLen) {
      cur.horizLen = len;
      cur.bop = bopVal;
    }
    best.set(key, cur);
  }
  return [...best]
    .sort((x, y) => y[1].len - x[1].len)
    .map(([key, { at, len, bop, seen, all }]) => ({
      key,
      text: opts?.showBop && bop !== undefined ? `${key} · BOP EL. ${bop >= 0 ? '+' : ''}${bop}` : key,
      at: seen[0] ?? at,
      // Otros puntos del mismo tramo, por si la guía desde el primero tapa un número
      anchors: (seen.length ? seen : all).slice(1),
      len,
      hidden: !!opts?.covered && !seen.length
    }));
}
