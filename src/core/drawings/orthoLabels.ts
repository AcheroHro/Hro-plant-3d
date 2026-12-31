import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { Body } from './orthoSolids';
import { fmtNd } from './isoTables';
import { Pt } from './sheet';
import type { Component } from '../../types/piping';

/** Nombre de la línea: lo que identifica a un rótulo */
export const lineName = (graph: PipingGraph, c: Component): string => String(c.parameters.lineNumber || graph.activeLineNumber || 'S/N');

/** Separación entre los puntos que se prueban a lo largo de un caño, en mm de papel */
const STEP = 1.2;
/** Un tramo a la vista más corto que esto (mm de papel) no alcanza para señalar la línea */
const MIN_RUN = 1.5;

export interface LineTag {
  /** Nombre de la línea */
  key: string;
  text: string;
  /** Medio del tramo más largo a la vista */
  at: Pt;
  /** Otros puntos a la vista de la misma línea, por si la guía desde el primero tapa un número */
  anchors: Pt[];
  /** Largo del tramo que señala, en mm de papel */
  len: number;
  /** Otra pieza la tapa entera en esta vista */
  hidden: boolean;
}

/**
 * Una etiqueta por línea, con sus diámetros, en el medio del tramo más largo que se ve en esta vista. Con `covered`
 * solo cuentan los puntos que ninguna otra pieza tapa; si no queda ninguno sale con `hidden`.
 */
export function lineTags(
  graph: PipingGraph,
  bodies: Body[],
  P: (p: THREE.Vector3) => Pt,
  opts?: { showBop?: boolean; covered?: (p: THREE.Vector3, key: string) => boolean }
): LineTag[] {
  type Run = { nd: number; len: number; pts: Pt[]; bop?: number };
  const lines = new Map<string, { seen: Run[]; back: Run[] }>();
  for (const b of bodies) {
    const c = b.axis && graph.components.get(b.id);
    if (!c || !b.axis) continue;
    const axis = b.axis;
    const key = lineName(graph, c);
    const cur = lines.get(key) ?? { seen: [], back: [] };
    lines.set(key, cur);
    const [a, z] = [P(axis.a), P(axis.b)];
    const len = Math.hypot(z[0] - a[0], z[1] - a[1]);
    const bop = Math.abs(axis.a.z - axis.b.z) < 2 ? Math.round((axis.a.z + axis.b.z) / 2 - axis.r) : undefined;
    const run = (from: number, to: number, n: number): Run => ({
      nd: c.parameters.nominalDiameter,
      len: (len * (to - from + 1)) / n,
      pts: [0.5, 0.3, 0.7, 0.12, 0.88].map((t) => {
        const q = (from + 0.5 + (to - from) * t) / n;
        return [a[0] + (z[0] - a[0]) * q, a[1] + (z[1] - a[1]) * q] as Pt;
      }),
      bop
    });
    const n = Math.max(1, Math.ceil(len / STEP));
    let start = -1;
    for (let i = 0; i <= n; i++) {
      const free = i < n && !opts?.covered?.(axis.a.clone().lerp(axis.b, (i + 0.5) / n), key);
      if (free && start < 0) start = i;
      if (!free && start >= 0) {
        cur.seen.push(run(start, i - 1, n));
        start = -1;
      }
    }
    cur.back.push(run(0, n - 1, n));
  }
  return [...lines]
    .map(([key, { seen, back }]) => {
      // De punta (una bajada en la planta) se ve un círculo: vale si no hay otra cosa
      const long = seen.filter((r) => r.len >= MIN_RUN);
      const runs = (long.length ? long : seen.length ? seen : back).sort((x, y) => y.len - x.len);
      const nds = [...new Set(runs.map((r) => r.nd))].map(fmtNd).join(', ');
      const bop = runs.find((r) => r.bop !== undefined)?.bop;
      const text = `${key} · ${nds}`;
      return {
        key,
        text: opts?.showBop && bop !== undefined ? `${text} · BOP EL. ${bop >= 0 ? '+' : ''}${bop}` : text,
        at: runs[0].pts[0],
        anchors: [...runs[0].pts.slice(1), ...runs.slice(1, 4).flatMap((r) => r.pts.slice(0, 3))],
        len: runs[0].len,
        hidden: !!opts?.covered && !seen.length
      };
    })
    .sort((x, y) => y.len - x.len);
}
