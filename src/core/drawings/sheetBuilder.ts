import type { DimTargets } from './orthoDims';
import { Layer, Prim, Pt } from './sheet';
import { Obb, add, len, mul, norm, obb, obbCorners, obbOverlap, segmentHitsObb, segmentsCross, sub } from './paperGeometry';

export interface DrawArea {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Cuánto molesta un texto encima de cada capa: tapar un caño es peor que cruzar una línea de cota */
const TEXT_OVER: Partial<Record<Layer, number>> = {
  PIPE: 130,
  SYMBOL: 120,
  WELD: 70,
  FIELD: 80,
  SUPPORT: 60,
  SIMULADO: 130,
  DIM: 85,
  TEXT: 45,
  CIVIL: 30,
  FADED: 14,
  HATCH: 5,
  REVISION: 40
};
/** Cuánto molesta una línea (guía o cota) que cruza cada capa */
const LINE_OVER: Partial<Record<Layer, number>> = {
  PIPE: 9,
  SYMBOL: 7,
  WELD: 6,
  FIELD: 7,
  SUPPORT: 5,
  SIMULADO: 9,
  DIM: 3,
  TEXT: 5,
  CIVIL: 2,
  FADED: 1,
  HATCH: 0.5,
  REVISION: 4
};
/** Texto sobre texto: solo si no queda ningún otro lugar */
const TEXT_ON_TEXT = 2000;
const LINE_ON_TEXT = 140;

/** Lado de cada zona del índice de obstáculos, en mm de papel */
const CELL = 3;

interface Obstacle {
  a: Pt;
  b: Pt;
  layer: Layer;
  /** Última búsqueda que ya lo contó; infinito = quedó tapado y no se ve */
  seen: number;
}

/** Molestia desde la que un rótulo opcional ya no se lee */
const CROWDED = 1000;

export interface Placed {
  c: Pt;
  edge: Pt;
  leader: boolean;
  /** Punto de la pieza al que señala */
  from: Pt;
}

export interface PlaceOptions {
  /** Distancias a probar, del punto al borde de la caja (mm) */
  gaps?: number[];
  /** Dibujar línea guía cuando queda más lejos que esto (mm) */
  leaderFrom?: number;
  /** Otros puntos de la pieza desde donde también se la puede señalar */
  anchors?: Pt[];
  /** Probar `anchors` solo si desde el punto principal la guía o el texto tapan otro texto */
  anchorsLast?: boolean;
  /** Ángulos preferidos primero (grados) */
  prefer?: number[];
  /** Cuánto molesta que la guía tache otro rótulo, si no es lo de siempre */
  lineOnText?: number;
}

/** Hoja en construcción: guarda el dibujo y lo que ya está ocupado (textos y líneas) */
export class SheetBuilder {
  prims: Prim[] = [];
  boxes: Obb[] = [];
  /** Lugares donde no va texto, pero que una guía puede cruzar */
  private noText: Obb[] = [];
  /** Líneas cuyo rótulo no entró sin tapar otra cosa: la hoja las nombra en sus notas */
  omitted: string[] = [];
  /** Por vista, centros de codos, tes, válvulas, soportes y equipos cuya cota no entró: también se avisa */
  omittedDims = new Map<string, number>();
  /** Puntos y cotas elegibles de cada ventana */
  dimTargets: DimTargets[] = [];
  private cells = new Map<number, Obstacle[]>();
  private query = 0;
  constructor(public width: number, public height: number, public area: DrawArea) {}

  private block(a: Pt, b: Pt, layer: Layer) {
    if (TEXT_OVER[layer] !== undefined) this.index({ a, b, layer, seen: 0 });
  }

  /** `weight`: capa que da cuánto molesta un texto encima, si no es la misma (una línea de referencia tapa menos que una cota) */
  line(a: Pt, b: Pt, w: number, layer: Layer, dash = false, weight: Layer = layer) {
    this.prims.push({ k: 'line', a, b, w, layer, dash });
    this.block(a, b, weight);
  }
  poly(pts: Pt[], closed: boolean, w: number, layer: Layer, fill = false, dash = false) {
    this.prims.push({ k: 'poly', pts, closed, w, layer, fill, ...(dash ? { dash } : {}) });
    const n = pts.length;
    for (let i = 0; i < (closed ? n : n - 1); i++) this.block(pts[i], pts[(i + 1) % n], layer);
  }
  circle(c: Pt, r: number, w: number, layer: Layer, fill = false) {
    this.prims.push({ k: 'circle', c, r, w, layer, fill });
    // Los puntitos de las guías no estorban; los símbolos sí
    if (r < 0.7 && layer === 'TEXT') return;
    this.block([c[0] - r, c[1]], [c[0] + r, c[1]], layer);
    this.block([c[0], c[1] - r], [c[0], c[1] + r], layer);
  }
  text(p: Pt, s: string, size: number, layer: Layer, opts: { angle?: number; align?: 'l' | 'c' | 'r'; bold?: boolean } = {}) {
    if (!s) return;
    this.prims.push({ k: 'text', p, s, size, layer, ...opts });
  }
  rect(x: number, y: number, w: number, h: number, lw: number, layer: Layer = 'TABLE') {
    this.poly(
      [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h]
      ],
      true,
      lw,
      layer
    );
  }

  inArea(box: Obb): boolean {
    const { x0, y0, x1, y1 } = this.area;
    return obbCorners(box).every(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
  }
  reserve(box: Obb) {
    this.boxes.push(box);
  }

  keepTextOff(box: Obb) {
    this.noText.push(box);
  }

  private index(o: Obstacle) {
    // Un tramo largo en diagonal se anota solo en las zonas por las que pasa
    const n = Math.max(1, Math.ceil(len(sub(o.b, o.a)) / CELL));
    let last = '';
    for (let i = 0; i <= n; i++) {
      const p = add(o.a, mul(sub(o.b, o.a), i / n));
      const cx = Math.floor(p[0] / CELL);
      const cy = Math.floor(p[1] / CELL);
      const key = `${cx},${cy}`;
      if (key === last) continue;
      last = key;
      const cell = this.cells.get(cx * 4096 + cy);
      if (cell) cell.push(o);
      else this.cells.set(cx * 4096 + cy, [o]);
    }
  }

  /** Lo que ya se dibujó debajo de un relleno convexo (antihorario) no se ve: un rótulo lo puede pisar */
  hideUnder(hull: Pt[]) {
    if (hull.length < 3) return;
    const xs = hull.map((p) => p[0]);
    const ys = hull.map((p) => p[1]);
    const cut: { o: Obstacle; t0: number; t1: number }[] = [];
    this.near(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (o) => {
      const d = sub(o.b, o.a);
      let t0 = 0;
      let t1 = 1;
      for (let i = 0; i < hull.length && t0 < t1; i++) {
        const p = hull[i];
        const e = sub(hull[(i + 1) % hull.length], p);
        // Adentro: num + t·den > 0. El propio borde del relleno sí se ve
        const num = e[0] * (o.a[1] - p[1]) - e[1] * (o.a[0] - p[0]) - 1e-3 * len(e);
        const den = e[0] * d[1] - e[1] * d[0];
        if (Math.abs(den) < 1e-12) {
          if (num <= 0) t1 = t0;
        } else if (den > 0) t0 = Math.max(t0, -num / den);
        else t1 = Math.min(t1, -num / den);
      }
      if (t1 - t0 > 1e-6) cut.push({ o, t0, t1 });
      return false;
    });
    for (const { o, t0, t1 } of cut) {
      o.seen = Infinity;
      const at = (t: number): Pt => add(o.a, mul(sub(o.b, o.a), t));
      if (t0 > 1e-6) this.index({ a: o.a, b: at(t0), layer: o.layer, seen: 0 });
      if (t1 < 1 - 1e-6) this.index({ a: at(t1), b: o.b, layer: o.layer, seen: 0 });
    }
  }

  /** Obstáculos cerca de un rectángulo, sin repetir. Corta cuando `visit` devuelve `true` */
  private near(x0: number, y0: number, x1: number, y1: number, visit: (o: Obstacle) => boolean) {
    const stamp = ++this.query;
    // Una zona de margen: el anotado por muestras puede saltear una esquina
    for (let cx = Math.floor(x0 / CELL) - 1; cx <= Math.floor(x1 / CELL) + 1; cx++) {
      for (let cy = Math.floor(y0 / CELL) - 1; cy <= Math.floor(y1 / CELL) + 1; cy++) {
        const cell = this.cells.get(cx * 4096 + cy);
        if (!cell) continue;
        for (const o of cell) {
          if (o.seen >= stamp) continue;
          o.seen = stamp;
          if (Math.max(o.a[0], o.b[0]) < x0 || Math.min(o.a[0], o.b[0]) > x1 || Math.max(o.a[1], o.b[1]) < y0 || Math.min(o.a[1], o.b[1]) > y1) continue;
          if (visit(o)) return;
        }
      }
    }
  }

  /**
   * Cuánto molesta un texto en ese lugar (0 = libre; infinito = fuera del área de dibujo).
   * Deja de contar al llegar a `limit`: un lugar que ya perdió no necesita la cuenta exacta.
   */
  textCost(box: Obb, limit = Infinity): number {
    if (!this.inArea(box)) return Infinity;
    let cost = 0;
    for (const other of this.boxes) {
      if (obbOverlap(other, box)) cost += TEXT_ON_TEXT;
      if (cost >= limit) return cost;
    }
    if (this.noText.some((other) => obbOverlap(other, box))) cost += TEXT_ON_TEXT;
    if (cost >= limit) return cost;
    const r = Math.hypot(box.hw, box.hh);
    this.near(box.c[0] - r, box.c[1] - r, box.c[0] + r, box.c[1] + r, (o) => {
      if (segmentHitsObb(o.a, o.b, box)) cost += TEXT_OVER[o.layer]!;
      return cost >= limit;
    });
    return cost;
  }

  /** Cuánto molesta una línea a-b: textos que tapa y dibujo que cruza. Corta al llegar a `limit` */
  lineCost(a: Pt, b: Pt, factor = 1, limit = Infinity, onText = LINE_ON_TEXT): number {
    let cost = 0;
    for (const box of this.boxes) {
      if (segmentHitsObb(a, b, box)) cost += onText;
      if (cost >= limit) return cost;
    }
    this.near(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), (o) => {
      if (segmentsCross(a, b, o.a, o.b)) cost += LINE_OVER[o.layer]! * factor;
      return cost >= limit;
    });
    return cost;
  }

  /**
   * Busca el mejor lugar alrededor de `p` para una caja de medio ancho `hw` y medio alto `hh`:
   * prueba en círculos cada vez más grandes y se queda con el que menos molesta. Siempre ubica
   * la etiqueta (nunca la omite) y reserva su lugar.
   */
  place(at: Pt, hw: number, hh: number, opts: PlaceOptions = {}): Placed {
    return this.search(at, hw, hh, opts, Infinity)!;
  }

  /** Como `place`, pero devuelve `null` si el mejor lugar molesta `maxCost` o más: un rótulo repetido en tablas se puede omitir */
  placeIfFits(at: Pt, hw: number, hh: number, opts: PlaceOptions = {}, maxCost = CROWDED): Placed | null {
    return this.search(at, hw, hh, opts, maxCost);
  }

  private search(at: Pt, hw: number, hh: number, opts: PlaceOptions, maxCost: number): Placed | null {
    const gaps = opts.gaps ?? [2, 4, 7, 10, 14, 19, 25, 32, 40];
    const leaderFrom = opts.leaderFrom ?? 3;
    const prefer = opts.prefer ?? [];
    const angles = [...prefer, ...Array.from({ length: 24 }, (_, i) => i * 15).filter((a) => !prefer.includes(a))];
    const edgeOf = (c: Pt, p: Pt): Pt => [Math.max(c[0] - hw, Math.min(c[0] + hw, p[0])), Math.max(c[1] - hh, Math.min(c[1] + hh, p[1]))];
    type Spot = Placed & { cost: number };
    let best: Spot | undefined;
    const points = [at, ...(opts.anchors ?? [])];
    const tries = gaps.flatMap((gap) => points.map((p, k) => ({ gap, p, k, base: gap * 1.2 + k * 1.5 })));
    if (opts.anchorsLast) tries.sort((x, y) => Number(x.k > 0) - Number(y.k > 0));
    for (const { gap, p, k, base } of tries) {
      if (opts.anchorsLast && k > 0 && best && best.cost < LINE_ON_TEXT) break;
      if (best && best.cost <= gap * 1.2) break;
      for (const [i, deg] of angles.entries()) {
        const u: Pt = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
        // Del centro al borde de la caja en esa dirección, más la separación
        const reach = Math.min(hw / Math.max(Math.abs(u[0]), 1e-6), hh / Math.max(Math.abs(u[1]), 1e-6));
        const c = add(p, mul(u, reach + gap));
        let cost = base + (prefer.length && i >= prefer.length ? 1.5 : 0);
        const limit = best ? best.cost : maxCost;
        if (cost >= limit) continue;
        cost += this.textCost(obb(c, hw + 0.35, hh + 0.35), limit - cost);
        if (cost >= limit) continue;
        const edge = edgeOf(c, p);
        const leader = gap >= leaderFrom;
        if (leader) {
          // La guía sale de la pieza: ahí no cuenta cruzarla
          const d = norm(sub(edge, p));
          const start = add(p, mul(d, Math.min(1.5, len(sub(edge, p)) / 2)));
          cost += this.lineCost(start, edge, 1, limit - cost, opts.lineOnText);
        }
        if (cost < limit) best = { c, edge, leader, from: p, cost };
      }
    }
    if (!best) {
      if (maxCost !== Infinity) return null;
      // Punto pegado al marco: adentro del área, lo más cerca posible
      const { x0, y0, x1, y1 } = this.area;
      const c: Pt = [Math.max(x0 + hw, Math.min(x1 - hw, at[0])), Math.max(y0 + hh, Math.min(y1 - hh, at[1]))];
      best = { c, edge: edgeOf(c, at), leader: false, from: at, cost: 0 };
    }
    this.reserve(obb(best.c, hw + 0.35, hh + 0.35));
    return best;
  }
}
