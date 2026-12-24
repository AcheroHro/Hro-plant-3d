import { Pt } from './sheet';

/** Cuentas de vectores en el papel (mm) y cajas de texto giradas, para ubicar etiquetas sin encimarlas */
export const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
export const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];
export const mul = (a: Pt, k: number): Pt => [a[0] * k, a[1] * k];
export const len = (a: Pt) => Math.hypot(a[0], a[1]);
export const norm = (a: Pt): Pt => {
  const l = len(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l] : [1, 0];
};
export const perp = (a: Pt): Pt => [-a[1], a[0]];
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Caja de texto girada: centro, medio ancho, medio alto y ángulo en radianes */
export interface Obb {
  c: Pt;
  hw: number;
  hh: number;
  ang: number;
}

export const obb = (c: Pt, hw: number, hh: number, ang = 0): Obb => ({ c, hw, hh, ang });

export function obbCorners(o: Obb): Pt[] {
  const u: Pt = [Math.cos(o.ang), Math.sin(o.ang)];
  const v = perp(u);
  return ([[1, 1], [-1, 1], [-1, -1], [1, -1]] as Pt[]).map(([i, j]) => add(o.c, add(mul(u, o.hw * i), mul(v, o.hh * j))));
}

/** ¿Se pisan dos cajas giradas? (ejes separadores) */
export function obbOverlap(a: Obb, b: Obb): boolean {
  // Descarte rápido: casi todas las cajas de una hoja están lejos entre sí
  if (Math.abs(b.c[0] - a.c[0]) > a.hw + a.hh + b.hw + b.hh || Math.abs(b.c[1] - a.c[1]) > a.hw + a.hh + b.hw + b.hh) return false;
  const d = sub(b.c, a.c);
  if (Math.hypot(a.hw, a.hh) + Math.hypot(b.hw, b.hh) < len(d)) return false;
  for (const ang of [a.ang, a.ang + Math.PI / 2, b.ang, b.ang + Math.PI / 2]) {
    const x: Pt = [Math.cos(ang), Math.sin(ang)];
    const reach = (o: Obb) => o.hw * Math.abs(Math.cos(o.ang - ang)) + o.hh * Math.abs(Math.sin(o.ang - ang));
    if (Math.abs(d[0] * x[0] + d[1] * x[1]) >= reach(a) + reach(b)) return false;
  }
  return true;
}

/** Largo del segmento p-q que queda adentro de la caja (0 si no la toca) */
export function segmentInObb(p: Pt, q: Pt, o: Obb): number {
  const cos = Math.cos(o.ang);
  const sin = Math.sin(o.ang);
  const local = (v: Pt): Pt => {
    const d = sub(v, o.c);
    return [d[0] * cos + d[1] * sin, -d[0] * sin + d[1] * cos];
  };
  const a = local(p);
  const d = sub(local(q), a);
  let t0 = 0;
  let t1 = 1;
  for (const [s, v, h] of [
    [a[0], d[0], o.hw],
    [a[1], d[1], o.hh]
  ]) {
    if (Math.abs(v) < 1e-9) {
      if (Math.abs(s) > h) return 0;
      continue;
    }
    const x = (-h - s) / v;
    const y = (h - s) / v;
    t0 = Math.max(t0, Math.min(x, y));
    t1 = Math.min(t1, Math.max(x, y));
    if (t0 >= t1) return 0;
  }
  return Math.max((t1 - t0) * len(d), 1e-3);
}

/** ¿El segmento p-q toca la caja? Igual que `segmentInObb(...) > 0`, sin crear puntos: se llama miles de veces por hoja */
export function segmentHitsObb(p: Pt, q: Pt, o: Obb): boolean {
  const cos = Math.cos(o.ang);
  const sin = Math.sin(o.ang);
  const px = p[0] - o.c[0];
  const py = p[1] - o.c[1];
  const qx = q[0] - o.c[0];
  const qy = q[1] - o.c[1];
  let t0 = 0;
  let t1 = 1;
  for (let axis = 0; axis < 2; axis++) {
    const s = axis ? -px * sin + py * cos : px * cos + py * sin;
    const v = (axis ? -qx * sin + qy * cos : qx * cos + qy * sin) - s;
    const h = axis ? o.hh : o.hw;
    if (Math.abs(v) < 1e-9) {
      if (Math.abs(s) > h) return false;
      continue;
    }
    const x = (-h - s) / v;
    const y = (h - s) / v;
    t0 = Math.max(t0, Math.min(x, y));
    t1 = Math.min(t1, Math.max(x, y));
    if (t0 >= t1) return false;
  }
  return true;
}

/** ¿Se cruzan los segmentos a-b y c-d? */
export function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const side = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) * side(a, b, d) < -1e-9 && side(c, d, a) * side(c, d, b) < -1e-9;
}
