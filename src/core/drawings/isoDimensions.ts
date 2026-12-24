import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { isFaceEnd } from '../graph/PipingGraph';
import { fittingCenter } from '../graph/fittingCenter';
import { Component, ComponentType, Port, SupportMark } from '../../types/piping';
import { Obb, add, len, mul, norm, obb, obbOverlap, perp, segmentInObb, sub } from './paperGeometry';
import { Pt, textWidth } from './sheet';
import { SheetBuilder } from './sheetBuilder';
import { filledArrow, instrumentBubble } from './isoSymbols';
import { reducerShape } from './reducerShape';

/**
 * Cotas del isométrico. Todas las parciales de un tramo van sobre la misma línea y la total va
 * por afuera; las líneas de referencia salen por otro eje isométrico, como en Plant 3D. El lado y
 * la distancia se eligen mirando lo que ya está dibujado. Ninguna cota se omite.
 */

/**
 * Puntos de cota de una pieza, con el mismo criterio que la medida al trazar: centro de codos, tes,
 * derivaciones, válvulas, instrumentos y cuplas; cara de las bridas; final de las reducciones. Lo que
 * ocupa cada pieza ya está descontado en la lista de cortes.
 * `dir`: sentido del tramo. `onSheet`: si esa pieza está en la hoja (contra una que no está se acota la boca).
 */
function dimPoints(graph: PipingGraph, c: Component, dir: THREE.Vector3, onSheet: (id: string) => boolean): THREE.Vector3[] {
  const mateOf = (p: Port): Component | undefined => {
    const j = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
    const other = j ? graph.ports.get(j.portAId === p.id ? j.portBId : j.portAId) : undefined;
    const mate = other ? graph.components.get(other.componentId) : undefined;
    return mate && onSheet(mate.id) ? mate : undefined;
  };
  /** Bocas libres o que siguen en otra hoja: ahí termina lo que se ve */
  const ends = () => c.ports.filter((p) => !mateOf(p)).map((p) => p.position);
  switch (c.type) {
    case 'ELBOW':
    case 'TEE':
    case 'CROSS': {
      const center = fittingCenter(c);
      return center ? [center] : [];
    }
    case 'OLET':
    case 'VALVE':
    case 'INSTRUMENT':
    case 'COUPLING': {
      const center = fittingCenter(c);
      return center ? [center, ...ends()] : c.ports.map((p) => p.position);
    }
    case 'REDUCER':
      return c.ports[1] ? [c.ports[1].position, ...ends()] : c.ports.map((p) => p.position);
    case 'FLANGE':
      return c.ports
        .filter((p) => {
          if (!isFaceEnd(p)) return !p.connectedJointId;
          const mate = mateOf(p);
          // La brida de una válvula no lleva cota: el tramo llega al centro de la válvula
          if (fittingCenter(mate)) return false;
          // Dos bridas enfrentadas: una sola cota, en la primera cara (la junta queda en el tramo que sigue)
          return mate?.type !== 'FLANGE' || p.direction.dot(dir) > 0;
        })
        .map((p) => p.position);
    case 'PIPE':
      return c.ports.filter((p) => !p.connectedJointId || !!graph.joints.get(p.connectedJointId)?.fieldWeld).map((p) => p.position);
    default:
      return c.ports.map((p) => p.position);
  }
}

/** Piezas que van en línea recta (sus dos bocas sobre el mismo eje) */
const INLINE = new Set<ComponentType>(['PIPE', 'VALVE', 'FLANGE', 'REDUCER', 'COUPLING', 'INSTRUMENT', 'CAP', 'MISC']);

export function drawDimensions(
  b: SheetBuilder,
  graph: PipingGraph,
  comps: Component[],
  supports: SupportMark[],
  /** Derivaciones que salen de cada caño, también las de otra línea: hay que saber dónde perforar */
  oletsOf: Map<string, Component[]>,
  P: (v: THREE.Vector3) => Pt,
  iso: (v: THREE.Vector3) => Pt
) {
  const legs: { o: THREE.Vector3; d: THREE.Vector3; ids: Set<string>; shifts: THREE.Vector3[] }[] = [];
  const legOf = new Map<string, number>();
  // Después de una excéntrica el eje sigue paralelo, corrido: es el mismo tramo y se acota seguido
  const lateralOf = (c: Component) => reducerShape(graph, c)?.lateral ?? new THREE.Vector3();
  const axisOf = (c: Component) => {
    const shape = reducerShape(graph, c);
    if (shape) return { o: c.ports[0].position, d: shape.axis.clone().multiplyScalar(c.ports[1].position.distanceTo(c.ports[0].position)) };
    if (c.ports.length >= 2) return { o: c.ports[0].position, d: c.ports[1].position.clone().sub(c.ports[0].position) };
    if (c.centerline.length >= 2) return { o: c.centerline[0], d: c.centerline[1].clone().sub(c.centerline[0]) };
    return null;
  };
  const onLine = (o: THREE.Vector3, d: THREE.Vector3, p: THREE.Vector3) => {
    const v = p.clone().sub(o);
    return v.clone().sub(d.clone().multiplyScalar(v.dot(d))).length() < 1.0;
  };
  const onLeg = (leg: { o: THREE.Vector3; d: THREE.Vector3; shifts: THREE.Vector3[] }, p: THREE.Vector3) =>
    leg.shifts.some((s) => onLine(leg.o, leg.d, p.clone().sub(s)));
  for (const c of comps) {
    if (!INLINE.has(c.type) || legOf.has(c.id)) continue;
    const ax = axisOf(c);
    if (!ax || ax.d.length() < 0.5) continue;
    const d = ax.d.clone().normalize();
    const leg = { o: ax.o.clone(), d, ids: new Set([c.id]), shifts: [new THREE.Vector3()] };
    const idx = legs.length;
    legs.push(leg);
    legOf.set(c.id, idx);
    // `shift`: corrimiento del eje en la boca por la que se entró a la pieza
    const queue = [{ c, entry: c.ports[0], shift: new THREE.Vector3() }];
    while (queue.length) {
      const { c: cur, entry, shift } = queue.shift()!;
      for (const p of cur.ports) {
        const here = p === entry ? shift : shift.clone().addScaledVector(lateralOf(cur), entry === cur.ports[0] ? 1 : -1);
        if (!leg.shifts.some((s) => s.distanceTo(here) < 0.01)) leg.shifts.push(here);
        const j = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
        if (!j) continue;
        const op = graph.ports.get(j.portAId === p.id ? j.portBId : j.portAId);
        const oc = op ? graph.components.get(op.componentId) : undefined;
        if (!op || !oc || legOf.has(oc.id) || !INLINE.has(oc.type) || !comps.includes(oc)) continue;
        const oax = axisOf(oc);
        if (!oax || oax.d.length() < 0.5) continue;
        if (Math.abs(Math.abs(oax.d.clone().normalize().dot(d)) - 1) > 1e-3 || !onLine(leg.o, d, op.position.clone().sub(here))) continue;
        legOf.set(oc.id, idx);
        leg.ids.add(oc.id);
        queue.push({ c: oc, entry: op, shift: here });
      }
    }
  }

  const sheetIds = new Set(comps.map((c) => c.id));
  const onSheet = (id: string) => sheetIds.has(id);
  const chains = legs.map((leg) => {
    const pts: { p: THREE.Vector3; clear: number }[] = [];
    const candidates = new Set<Component>();
    for (const id of leg.ids) {
      const c = graph.components.get(id)!;
      candidates.add(c);
      for (const p of c.ports) {
        const j = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
        const op = j ? graph.ports.get(j.portAId === p.id ? j.portBId : j.portAId) : undefined;
        const oc = op ? graph.components.get(op.componentId) : undefined;
        if (oc && !INLINE.has(oc.type)) candidates.add(oc);
      }
    }
    for (const id of leg.ids) for (const o of oletsOf.get(id) ?? []) candidates.add(o);
    for (const c of candidates) {
      // La referencia sale del borde del círculo de un instrumento, sin tachar sus letras
      const center = c.type === 'INSTRUMENT' ? fittingCenter(c) : null;
      for (const p of dimPoints(graph, c, leg.d, onSheet)) {
        if (onLeg(leg, p)) pts.push({ p, clear: center && center.distanceTo(p) < 0.5 ? instrumentBubble(c, P).r + 0.5 : REF_GAP });
      }
    }
    // Incluir posiciones de soportes sobre el tramo
    for (const sup of supports) {
      const host = graph.supportHost(sup);
      if (host && leg.ids.has(host.id) && onLeg(leg, sup.position)) pts.push({ p: sup.position, clear: REF_GAP });
    }
    const sorted = pts
      .map(({ p, clear }) => ({ p, clear, t: p.clone().sub(leg.o).dot(leg.d) }))
      .sort((a, z) => a.t - z.t);
    const uniq: { p: THREE.Vector3; t: number; clear: number }[] = [];
    for (const q of sorted) {
      const prev = uniq[uniq.length - 1];
      if (!prev || q.t - prev.t > 0.5) uniq.push(q);
      else prev.clear = Math.max(prev.clear, q.clear);
    }

    return { leg, uniq, paper: uniq.map((q) => P(q.p)) };
  });
  // Primero los tramos más largos: son los que tienen menos lugares posibles
  chains
    .filter((c) => c.uniq.length >= 2)
    .sort((x, y) => len(sub(y.paper[y.paper.length - 1], y.paper[0])) - len(sub(x.paper[x.paper.length - 1], x.paper[0])))
    .forEach(({ leg, uniq, paper }) => dimensionChain(b, leg.d, paper, uniq.map((q) => q.t), uniq.map((q) => q.clear), iso));
}

interface DimText {
  box: Obb;
  label: string;
  size: number;
  bold: boolean;
}

const TOTAL_GAP = 6.5;
/** Aire entre la pieza y el arranque de la línea de referencia */
const REF_GAP = 1.2;

/** Cadena de cotas de un tramo: parciales alineadas y total por afuera */
function dimensionChain(b: SheetBuilder, axis: THREE.Vector3, pts: Pt[], t: number[], clear: number[], iso: (v: THREE.Vector3) => Pt) {
  const a = pts[0];
  const z = pts[pts.length - 1];
  if (len(sub(z, a)) < 0.4) return;
  const d = norm(sub(z, a));
  const n0 = perp(d);
  let ang = Math.atan2(d[1], d[0]);
  if (ang > Math.PI / 2 + 1e-6) ang -= Math.PI;
  if (ang <= -Math.PI / 2 + 1e-6) ang += Math.PI;

  // Direcciones para sacar la cota: los otros ejes isométricos y, si no conviene, perpendicular
  const dirs: { u: Pt; extra: number }[] = [];
  for (const ax of [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0)]) {
    if (Math.abs(ax.dot(axis)) > 0.9) continue;
    const u = norm(iso(ax));
    if (Math.abs(u[0] * n0[0] + u[1] * n0[1]) < 0.5) continue;
    dirs.push({ u, extra: 0 }, { u: mul(u, -1), extra: 2 });
  }
  dirs.push({ u: n0, extra: 8 }, { u: mul(n0, -1), extra: 8 });

  const hasTotal = pts.length >= 3 && t[t.length - 1] - t[0] > 5;
  const layoutTexts = (u: Pt, off: number): { texts: DimText[]; cost: number } => {
    const out = mul(n0, Math.sign(u[0] * n0[0] + u[1] * n0[1]) || 1);
    const texts: DimText[] = [];
    let cost = 0;
    const s1 = mul(u, off);
    const put = (p: Pt, q: Pt, value: number, bold: boolean, shift: Pt) => {
      const label = String(Math.round(value));
      const size = bold ? 2.2 : 2.05;
      const hw = textWidth(label, size, bold) / 2 + 0.45;
      const hh = size / 2 + 0.25;
      const mid = add(mul(add(p, q), 0.5), shift);
      const fits = hw * 2 <= len(sub(q, p)) + 0.6;
      // Sobre la línea de cota; si el tramo es más corto que el número, se escalona hacia afuera
      const lifts = fits ? [0.35, 3.1, -(2 * hh + 0.35)] : [0.35, 1.7, 2.9, 4.2, 5.4, 7.9, -(2 * hh + 0.35), -(2 * hh + 2.6)];
      const slides = fits ? [0, 0.2, -0.2] : [0, hw * 0.6, -hw * 0.6, hw + 0.6, -hw - 0.6, 2 * hw, -2 * hw];
      const opts = lifts.flatMap((lift, i) => slides.map((sl, k) => ({ lift, slide: fits ? sl * len(sub(q, p)) : sl, extra: i * 3 + k * 0.8 })));
      let best: { box: Obb; cost: number } | null = null;
      opts.forEach(({ lift, slide, extra }) => {
        const box = obb(add(add(mid, mul(out, lift + hh)), mul(d, slide)), hw, hh, ang);
        let c = b.textCost(box) + extra;
        // Las líneas de referencia y de cota de la misma cadena todavía no están dibujadas
        pts.forEach((x, i) => {
          const end = i === 0 || i === pts.length - 1;
          if (segmentInObb(x, add(x, mul(u, off + (end && hasTotal ? TOTAL_GAP * 2 : 1.3))), box) > 0) c += 45;
        });
        if (segmentInObb(add(a, s1), add(z, s1), box) > 0) c += 45;
        for (const other of texts) if (obbOverlap(other.box, box)) c += 2000;
        if (!best || c < best.cost) best = { box, cost: c };
      });
      const got = best as { box: Obb; cost: number } | null;
      cost += got!.cost;
      texts.push({ box: got!.box, label, size, bold });
    };
    for (let i = 0; i + 1 < pts.length; i++) put(pts[i], pts[i + 1], t[i + 1] - t[i], false, s1);
    if (hasTotal) put(a, z, t[t.length - 1] - t[0], true, mul(u, off + totalGap(texts, a, s1, out, u)));
    return { texts, cost };
  };

  let best: { u: Pt; off: number; texts: DimText[]; cost: number } | null = null;
  for (const { u, extra } of dirs) {
    for (const off of [8, 10.5, 13, 16, 20, 25, 31, 38]) {
      let cost = extra + off * 1.1;
      if (best && cost >= best.cost) break;
      const s = mul(u, off);
      cost += b.lineCost(add(a, s), add(z, s));
      pts.forEach((p) => (cost += b.lineCost(add(p, mul(u, 1.4)), add(p, mul(u, off + 1.3)), 0.35)));
      if (best && cost >= best.cost) continue;
      const { texts, cost: tc } = layoutTexts(u, off);
      cost += tc;
      if (!best || cost < best.cost) best = { u, off, texts, cost };
    }
  }
  if (!best || !Number.isFinite(best.cost)) {
    // Tramo pegado al marco: perpendicular y a la distancia normal
    best = { u: n0, off: 8, texts: layoutTexts(n0, 8).texts, cost: 0 };
  }

  const { u, off, texts } = best;
  const s = mul(u, off);
  const out = mul(n0, Math.sign(u[0] * n0[0] + u[1] * n0[1]) || 1);
  const offTotal = off + (hasTotal ? totalGap(texts.slice(0, -1), a, s, out, u) : 0);
  pts.forEach((p, i) => {
    const far = hasTotal && (i === 0 || i === pts.length - 1) ? offTotal : off;
    b.line(add(p, mul(u, clear[i])), add(p, mul(u, far + 1.3)), 0.13, 'DIM');
  });
  for (let i = 0; i + 1 < pts.length; i++) drawDimLine(b, add(pts[i], s), add(pts[i + 1], s), u, 0.17);
  if (hasTotal) drawDimLine(b, add(a, mul(u, offTotal)), add(z, mul(u, offTotal)), u, 0.2);
  for (const tx of texts) {
    b.reserve(tx.box);
    // El texto se escribe desde la línea de base: se baja medio cuerpo en su propio eje
    const down = tx.size * 0.36;
    b.text([tx.box.c[0] + Math.sin(ang) * down, tx.box.c[1] - Math.cos(ang) * down], tx.label, tx.size, 'DIM', {
      align: 'c',
      angle: (ang * 180) / Math.PI,
      bold: tx.bold
    });
  }
}

/** Separación de la cota total: pasa por afuera del número parcial más alejado */
function totalGap(texts: DimText[], a: Pt, shift: Pt, out: Pt, u: Pt): number {
  const base = add(a, shift);
  const reach = Math.max(0, ...texts.map((x) => (x.box.c[0] - base[0]) * out[0] + (x.box.c[1] - base[1]) * out[1] + x.box.hh));
  const k = Math.max(0.5, Math.abs(u[0] * out[0] + u[1] * out[1]));
  return Math.max(TOTAL_GAP, (reach + 1) / k);
}

export function drawDimLine(b: SheetBuilder, a: Pt, z: Pt, u: Pt, w: number) {
  const paperLen = len(sub(z, a));
  if (paperLen < 0.2) return;
  const d = norm(sub(z, a));
  b.line(a, z, w, 'DIM');
  if (paperLen >= 3.2) {
    const l = Math.min(2.1, paperLen * 0.35);
    const hw = Math.min(0.55, l * 0.28);
    filledArrow(b, a, mul(d, -1), l, hw, 'DIM');
    filledArrow(b, z, d, l, hw, 'DIM');
  } else {
    // Cota muy corta: marcas oblicuas para no empastar
    const t = mul(norm(add(d, u)), 0.9);
    b.line(sub(a, t), add(a, t), 0.25, 'DIM');
    b.line(sub(z, t), add(z, t), 0.25, 'DIM');
  }
}
