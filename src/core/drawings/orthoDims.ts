import type { Pt } from './sheet';

/**
 * Cotas elegidas a mano en los planos 2D. Cada una guarda las piezas que une y no la medida: si el modelo
 * cambia, la cota mide lo nuevo. No depende del visor ni de la pantalla.
 */

/** Ventana de la lámina: la vista, o el detalle ampliado */
export type DimWindow = 'PLANTA' | 'ALZADO' | 'PERFIL' | 'D1';
/** Medida horizontal o vertical en el papel */
export type DimAxis = 'h' | 'v';

export type DimPick =
  /** Entre dos puntos (`c:pieza` su centro, `p:pieza:boca`, `s:soporte`, `q:equipo`) */
  | { kind: 'between'; view: DimWindow; a: string; b: string; axis: DimAxis }
  /** De punta a punta de la vista */
  | { kind: 'total'; view: DimWindow; axis: DimAxis }
  /** Nivel (EL) de un punto */
  | { kind: 'level'; view: DimWindow; a: string };

/** 'all' = todas las que entren, como salían siempre */
export type OrthoDims = 'all' | DimPick[];

/** Punto que se puede acotar, con su lugar en el papel */
export interface DimPoint {
  key: string;
  at: Pt;
  /** Coordenadas en la vista, en mm */
  u: number;
  v: number;
  line?: string;
}

/** Cota ya dibujada: `a`-`b` es su línea en el papel */
export interface DrawnDim {
  id: string;
  a: Pt;
  b: Pt;
}

/** Lo que se puede tocar en una lámina */
export interface DimTargets {
  view: DimWindow;
  points: DimPoint[];
  drawn: DrawnDim[];
  /** Elegidas cuya pieza no está en esta vista */
  lost: string[];
  /** Elegidas que no entran al costado de la vista */
  crowded: string[];
}

export const dimId = (d: DimPick): string => {
  if (d.kind === 'total') return `t|${d.view}|${d.axis}`;
  if (d.kind === 'level') return `l|${d.view}|${d.a}`;
  const [a, b] = [d.a, d.b].sort();
  return `b|${d.view}|${d.axis}|${a}|${b}`;
};

/** La agrega o, si ya estaba, la saca */
export function toggleDim(list: DimPick[], d: DimPick): DimPick[] {
  const id = dimId(d);
  return list.some((x) => dimId(x) === id) ? list.filter((x) => dimId(x) !== id) : [...list, d];
}

/** Agrega las que faltan sin repetir */
export function addDims(list: DimPick[], more: DimPick[]): DimPick[] {
  const ids = new Set(list.map(dimId));
  return [...list, ...more.filter((d) => !ids.has(dimId(d)) && ids.add(dimId(d)))];
}

/** Dos centros a menos de esto son el mismo */
const SAME = 2;

/**
 * Hacia dónde se acota entre dos puntos: si están alineados, la única medida que hay; si no, la más larga
 * (la otra se pide aparte). null si en esta vista son el mismo punto.
 */
export function axisBetween(a: DimPoint, b: DimPoint): { axis: DimAxis; other: boolean } | null {
  const du = Math.abs(a.u - b.u);
  const dv = Math.abs(a.v - b.v);
  if (du < SAME && dv < SAME) return null;
  return { axis: du >= dv ? 'h' : 'v', other: Math.min(du, dv) >= SAME };
}

/** Cotas de centro a centro de una línea, en la vista donde se la ve más grande */
export function lineDims(targets: DimTargets[], line: string): DimPick[] {
  const span = (list: DimPoint[], k: 'u' | 'v') => (list.length ? Math.max(...list.map((p) => p[k])) - Math.min(...list.map((p) => p[k])) : 0);
  const best = targets
    .map((t) => ({ t, points: t.points.filter((p) => p.line === line) }))
    .map((x) => ({ ...x, size: span(x.points, 'u') + span(x.points, 'v') }))
    .sort((p, q) => q.size - p.size)[0];
  if (!best || best.size < SAME) return [];
  return (['h', 'v'] as const).flatMap((axis) => {
    const k = axis === 'h' ? 'u' : 'v';
    const sorted = [...best.points].sort((p, q) => p[k] - q[k]);
    const chain = sorted.filter((p, i) => i === 0 || p[k] - sorted[i - 1][k] >= SAME);
    return chain.slice(1).map((p, i): DimPick => ({ kind: 'between', view: best.t.view, a: chain[i].key, b: p.key, axis }));
  });
}

const segDist = (p: Pt, a: Pt, b: Pt): number => {
  const d: Pt = [b[0] - a[0], b[1] - a[1]];
  const l2 = d[0] * d[0] + d[1] * d[1];
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - d[0] * t, p[1] - a[1] - d[1] * t);
};

/** Qué se tocó en el papel: un punto o una cota, el que quede más cerca (hasta `tol` mm) */
export function hitDim(
  targets: DimTargets[],
  at: Pt,
  tol: number
): { kind: 'point'; view: DimWindow; point: DimPoint } | { kind: 'dim'; id: string } | null {
  let best = tol;
  let hit: ReturnType<typeof hitDim> = null;
  for (const t of targets) {
    for (const point of t.points) {
      const d = Math.hypot(point.at[0] - at[0], point.at[1] - at[1]);
      if (d < best) [best, hit] = [d, { kind: 'point', view: t.view, point }];
    }
    for (const x of t.drawn) {
      const d = segDist(at, x.a, x.b);
      if (d < best) [best, hit] = [d, { kind: 'dim', id: x.id }];
    }
  }
  return hit;
}

export interface DimSpan {
  id: string;
  /** Extremos en mm de papel sobre el eje de la cota, de menor a mayor */
  from: number;
  to: number;
  /** Medio ancho de su número en el papel */
  half: number;
}

/** Reparte las cotas en filas sin pisarse: las cortas quedan más cerca del dibujo. Fila -1 = no entró */
export function packDims(spans: DimSpan[], rows: number): Map<string, number> {
  const taken: [number, number][][] = Array.from({ length: rows }, () => []);
  const out = new Map<string, number>();
  for (const s of [...spans].sort((x, y) => x.to - x.from - (y.to - y.from) || x.from - y.from)) {
    const mid = (s.from + s.to) / 2;
    const lo = Math.min(s.from, mid - s.half) + 0.05;
    const hi = Math.max(s.to, mid + s.half) - 0.05;
    // Una más larga va siempre por afuera de las cortas que abarca
    const inside = spans.filter((x) => out.has(x.id) && x.from >= s.from - 0.05 && x.to <= s.to + 0.05).map((x) => out.get(x.id)!);
    const first = inside.length ? Math.max(...inside) + 1 : 0;
    const row = taken.findIndex((list, i) => i >= first && list.every(([a, b]) => hi <= a || lo >= b));
    out.set(s.id, row);
    if (row >= 0) taken[row].push([lo, hi]);
  }
  return out;
}
