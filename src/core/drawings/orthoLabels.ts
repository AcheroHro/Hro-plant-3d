import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { Body } from './orthoSolids';
import { fmtNd } from './isoTables';
import { Pt } from './sheet';

/** Una etiqueta por línea y diámetro, en el medio de su tramo más largo en esta vista */
export function lineTags(graph: PipingGraph, bodies: Body[], P: (p: THREE.Vector3) => Pt): { text: string; at: Pt; len: number }[] {
  const best = new Map<string, { len: number; at: Pt }>();
  for (const b of bodies) {
    const c = b.axis && graph.components.get(b.id);
    if (!c || !b.axis) continue;
    const a = P(b.axis.a);
    const z = P(b.axis.b);
    const len = Math.hypot(z[0] - a[0], z[1] - a[1]);
    const text = `${c.parameters.lineNumber || graph.activeLineNumber || 'S/N'} · ${fmtNd(c.parameters.nominalDiameter)}`;
    const cur = best.get(text);
    if (!cur || len > cur.len) best.set(text, { len, at: [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2] });
  }
  return [...best].sort((x, y) => y[1].len - x[1].len).map(([text, { at, len }]) => ({ text, at, len }));
}
