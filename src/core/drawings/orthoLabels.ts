import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { Body } from './orthoSolids';
import { fmtNd } from './isoTables';
import { Pt } from './sheet';

/** Una etiqueta por línea y diámetro, en el medio de su tramo más largo en esta vista */
export function lineTags(
  graph: PipingGraph,
  bodies: Body[],
  P: (p: THREE.Vector3) => Pt,
  opts?: { showBop?: boolean }
): { key: string; text: string; at: Pt; len: number }[] {
  const best = new Map<string, { len: number; at: Pt; horizLen: number; bop?: number }>();
  for (const b of bodies) {
    const c = b.axis && graph.components.get(b.id);
    if (!c || !b.axis) continue;
    const a = P(b.axis.a);
    const z = P(b.axis.b);
    const len = Math.hypot(z[0] - a[0], z[1] - a[1]);
    const key = `${c.parameters.lineNumber || graph.activeLineNumber || 'S/N'} · ${fmtNd(c.parameters.nominalDiameter)}`;
    const isHoriz = Math.abs(b.axis.a.z - b.axis.b.z) < 2;
    const bopVal = isHoriz ? Math.round((b.axis.a.z + b.axis.b.z) / 2 - b.axis.r) : undefined;
    const cur = best.get(key) ?? { len: -1, at: [0, 0] as Pt, horizLen: -1, bop: undefined };
    if (len > cur.len) {
      cur.len = len;
      cur.at = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
    }
    if (bopVal !== undefined && len > cur.horizLen) {
      cur.horizLen = len;
      cur.bop = bopVal;
    }
    best.set(key, cur);
  }
  return [...best]
    .sort((x, y) => y[1].len - x[1].len)
    .map(([key, { at, len, bop }]) => ({
      key,
      text: opts?.showBop && bop !== undefined ? `${key} · BOP EL. ${bop >= 0 ? '+' : ''}${bop}` : key,
      at,
      len
    }));
}
