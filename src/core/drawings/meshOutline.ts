import type * as THREE from 'three';
import type { Pt } from './sheet';

/**
 * Contorno de una malla de triángulos en el papel. Una bomba trae miles: dibujarlos uno por uno da lo mismo que
 * dibujar el borde de lo que se ve, pero la hoja pesa veinte veces más y el teléfono no la mueve.
 */

type Tri = [number, number, number];

const cross = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** ¿El borde se cruza a sí mismo? Entonces no sirve como relleno */
function selfCrosses(loop: Pt[]): boolean {
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const [a, b] = [loop[i], loop[(i + 1) % n]];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [c, d] = [loop[j], loop[(j + 1) % n]];
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0])) continue;
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
    }
  }
  return false;
}

/** Con más tramos que esto, buscar cruces tarda más que dibujar los triángulos */
const MAX_LOOP = 600;

/** Borde de una zona de triángulos que miran para el mismo lado; null si no es un solo contorno simple */
function patchOutline(tris: Tri[], pts: Pt[]): Pt[] | null {
  const open = new Set<string>();
  for (const t of tris) for (let k = 0; k < 3; k++) open.add(`${t[k]},${t[(k + 1) % 3]}`);
  const next = new Map<number, number>();
  for (const e of open) {
    const [a, b] = e.split(',').map(Number);
    if (open.has(`${b},${a}`)) continue;
    if (next.has(a)) return null;
    next.set(a, b);
  }
  const start = next.keys().next().value;
  if (start === undefined || next.size > MAX_LOOP) return null;
  const loop: Pt[] = [];
  let at = start;
  do {
    loop.push(pts[at]);
    const to = next.get(at);
    if (to === undefined) return null;
    at = to;
  } while (at !== start && loop.length <= next.size);
  // Sobran tramos: la zona tiene un agujero y rellenar el borde de afuera lo taparía
  if (loop.length !== next.size || selfCrosses(loop)) return null;
  return loop;
}

/** Polígonos cuya unión es la sombra de la malla. Los triángulos vecinos tienen que compartir sus puntos (el mismo objeto) */
export function meshOutline(solids: THREE.Vector3[][], P: (p: THREE.Vector3) => Pt): Pt[][] {
  const index = new Map<THREE.Vector3, number>();
  const pts: Pt[] = [];
  const id = (v: THREE.Vector3) => {
    let i = index.get(v);
    if (i === undefined) {
      i = pts.length;
      index.set(v, i);
      pts.push(P(v));
    }
    return i;
  };
  const tris = solids.map((s) => s.map(id) as Tri);
  const edge = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const byEdge = new Map<string, number[]>();
  tris.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      const e = edge(t[k], t[(k + 1) % 3]);
      const list = byEdge.get(e);
      if (list) list.push(i);
      else byEdge.set(e, [i]);
    }
  });
  const area = tris.map((t) => cross(pts[t[0]], pts[t[1]], pts[t[2]]));
  const side = area.map((a) => (Math.abs(a) < 1e-9 ? 0 : Math.sign(a)));

  /** Partes que se tocan, pasando solo por los vecinos que `same` acepta */
  const groups = (list: number[], same: (a: number, b: number) => boolean): number[][] => {
    const left = new Set(list);
    const out: number[][] = [];
    for (const first of list) {
      if (!left.delete(first)) continue;
      const group = [first];
      for (let i = 0; i < group.length; i++) {
        const t = tris[group[i]];
        for (let k = 0; k < 3; k++) {
          for (const j of byEdge.get(edge(t[k], t[(k + 1) % 3]))!) if (left.has(j) && same(group[i], j) && left.delete(j)) group.push(j);
        }
      }
      out.push(group);
    }
    return out;
  };

  const out: Pt[][] = [];
  for (const part of groups(tris.map((_, i) => i), () => true)) {
    const closed = part.every((i) => [0, 1, 2].every((k) => byEdge.get(edge(tris[i][k], tris[i][(k + 1) % 3]))!.length === 2));
    const shadow = (s: number): Pt[][] =>
      groups(part.filter((i) => side[i] === s), (a, b) => side[a] === side[b]).flatMap((patch) => {
        const list = patch.map((i): Tri => (s > 0 ? tris[i] : [tris[i][0], tris[i][2], tris[i][1]]));
        const loop = patchOutline(list, pts);
        return loop ? [loop] : list.map((t) => t.map((k) => pts[k]));
      });
    const front = shadow(1);
    const back = shadow(-1);
    // En un cuerpo cerrado los dos lados dan la misma sombra: alcanza con el más liviano
    const size = (x: Pt[][]) => x.reduce((n, l) => n + l.length, 0);
    if (closed && front.length && back.length) out.push(...(size(front) <= size(back) ? front : back));
    else out.push(...front, ...back);
    // Una chapa de canto no tiene sombra, pero se ve como una línea
    if (!front.length && !back.length) out.push(...part.map((i) => tris[i].map((k) => pts[k])));
  }
  return out;
}
