import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { PcfImporter } from '../importers/PcfImporter';
import { Component, Port } from '../../types/piping';
import { reducerShape } from './reducerShape';

/**
 * Isometría "sin escala" como la de Isogen: cada tramo recto se dibuja con un largo que
 * crece despacio con el largo real (logaritmo), así una pieza de 6 mm se ve y un caño de
 * 3 m no se come la hoja. Las direcciones se respetan; las cotas muestran el valor real.
 */

const key = (v: THREE.Vector3) => `${Math.round(v.x * 2) / 2},${Math.round(v.y * 2) / 2},${Math.round(v.z * 2) / 2}`;

/** Largo dibujado para un largo real (mm de modelo) */
export function drawnLength(l: number): number {
  if (l < 0.5) return l;
  return Math.max(30, 150 * Math.log(1 + l / 150));
}

interface Edge {
  a: THREE.Vector3;
  b: THREE.Vector3;
  /** false para las uniones (la junta entre bridas no se agranda) */
  compress: boolean;
  /** Largo dibujado fijo opcional (ej. bridas Slip-On / Socket-Weld compactas vs Weld Neck) */
  fixedLen?: number;
  /** Dirección a dibujar cuando no es la de `a` a `b` */
  along?: THREE.Vector3;
}

function isCompactFlange(c: Component): boolean {
  if (c.type !== 'FLANGE' || c.ports.length < 2) return false;
  const sk = (c.parameters.skey ?? '').toUpperCase();
  if (sk === 'FLSO' || sk === 'FLSW' || sk === 'FLSI' || sk === 'FLSC') return true;
  if (c.ports.some((p) => p.plantEndType === 'SO' || p.plantEndType === 'SW' || p.endType === 'SW' || p.endType === 'THD')) return true;
  return c.ports[0].position.distanceTo(c.ports[1].position) < 15;
}

function skeleton(graph: PipingGraph, c: Component, oletCentres: THREE.Vector3[]): Edge[] {
  const p = c.ports.map((q) => q.position);
  const e = (a: THREE.Vector3, b: THREE.Vector3, fixedLen?: number): Edge => ({ a, b, compress: true, fixedLen });
  switch (c.type) {
    case 'PIPE': {
      if (p.length < 2) return [];
      // Los olets parten el caño en el punto donde se sueldan
      const d = p[1].clone().sub(p[0]);
      const L = d.length();
      if (L < 1e-6) return [e(p[0], p[1])];
      const on = oletCentres
        .map((o) => ({ o, t: o.clone().sub(p[0]).dot(d) / (L * L) }))
        .filter(({ o, t }) => t > 0 && t < 1 && p[0].clone().addScaledVector(d, t).distanceTo(o) < c.parameters.outerDiameter / 2 + 2)
        .sort((x, y) => x.t - y.t)
        .map(({ o }) => o);
      const chain = [p[0], ...on, p[1]];
      return chain.slice(1).map((b, i) => e(chain[i], b));
    }
    case 'ELBOW': {
      if (p.length < 2) return [];
      const v = PcfImporter.elbowVertex(c.ports[0], c.ports[1]);
      return [e(p[0], v), e(v, p[1])];
    }
    case 'TEE':
    case 'CROSS': {
      const ctr = c.centerline[1];
      return ctr ? p.map((q) => e(q, ctr)) : [];
    }
    case 'OLET':
      return c.centerline[0] && p[0] ? [e(c.centerline[0], p[0])] : [];
    case 'CAP':
    case 'INSTRUMENT':
      if (p.length >= 2) return [e(p[0], p[1])];
      return c.centerline[1] && p[0] ? [e(p[0], c.centerline[1])] : [];
    case 'FLANGE':
      return p.length >= 2 ? [e(p[0], p[1], isCompactFlange(c) ? 16 : undefined)] : [];
    case 'VALVE':
      // Siempre del mismo largo: el símbolo queda proporcionado y no se estira
      return p.length >= 2 ? [e(p[0], p[1], 48)] : [];
    case 'REDUCER': {
      // La excéntrica se dibuja sobre el eje del caño, sin el corrimiento: la línea no hace zigzag
      const shape = reducerShape(graph, c);
      return shape ? [{ ...e(p[0], p[1], 48), along: shape.axis }] : [];
    }
    default:
      return p.length >= 2 ? [e(p[0], p[1])] : [];
  }
}

/**
 * Tramos rectos de cañería, de cambio de dirección a cambio de dirección: van del centro del codo (o
 * de la tee, si es un ramal) al centro del siguiente, o al extremo libre. Las soldaduras, bridas y
 * válvulas en línea no los cortan.
 */
export function straightRuns(graph: PipingGraph, comps: Component[]): { a: THREE.Vector3; b: THREE.Vector3; dir: THREE.Vector3 }[] {
  const inScope = new Set(comps.map((c) => c.id));
  const seen = new Set<string>();
  /** Sigue derecho desde una boca hasta donde la línea dobla o termina */
  const follow = (from: Port, dir: THREE.Vector3): THREE.Vector3 => {
    let port = from;
    for (;;) {
      const joint = port.connectedJointId ? graph.joints.get(port.connectedJointId) : undefined;
      const next = joint && graph.ports.get(joint.portAId === port.id ? joint.portBId : joint.portAId);
      const comp = next && graph.components.get(next.componentId);
      if (!next || !comp || seen.has(comp.id)) return port.position;
      if (comp.type === 'ELBOW' && comp.ports.length >= 2) return PcfImporter.elbowVertex(comp.ports[0], comp.ports[1]);
      const out = comp.ports.find((p) => p !== next && p.direction.dot(dir) > 0.9995);
      if (!out) {
        const centre = comp.type === 'TEE' || comp.type === 'CROSS' ? comp.centerline[1] : comp.type === 'OLET' ? comp.centerline[0] : null;
        return centre ?? port.position;
      }
      if (!inScope.has(comp.id)) return port.position;
      if (comp.type === 'PIPE') seen.add(comp.id);
      port = out;
    }
  };
  const runs: { a: THREE.Vector3; b: THREE.Vector3; dir: THREE.Vector3 }[] = [];
  for (const c of comps) {
    if (c.type !== 'PIPE' || c.ports.length < 2 || seen.has(c.id)) continue;
    const dir = c.ports[1].position.clone().sub(c.ports[0].position);
    if (dir.length() < 0.5) continue;
    dir.normalize();
    seen.add(c.id);
    runs.push({ a: follow(c.ports[0], dir.clone().negate()), b: follow(c.ports[1], dir), dir });
  }
  return runs;
}

export interface IsoLayout {
  /** Punto del modelo → punto deformado (sigue en mm de modelo, antes de proyectar) */
  map: (v: THREE.Vector3) => THREE.Vector3;
  nodes: THREE.Vector3[];
}

/** `branches`: olets de otras líneas soldados a caños de esta hoja; también parten el caño */
export function buildLayout(graph: PipingGraph, comps: Component[], branches: Component[] = []): IsoLayout {
  const ids = new Set(comps.map((c) => c.id));
  const oletCentres = [...new Set([...comps, ...branches])].filter((c) => c.type === 'OLET' && c.centerline[0]).map((c) => c.centerline[0]);
  const edges: Edge[] = [];
  for (const c of comps) edges.push(...skeleton(graph, c, oletCentres));
  for (const j of graph.joints.values()) {
    const a = graph.ports.get(j.portAId);
    const b = graph.ports.get(j.portBId);
    if (a && b && ids.has(a.componentId) && ids.has(b.componentId)) edges.push({ a: a.position, b: b.position, compress: false });
  }

  const orig = new Map<string, THREE.Vector3>();
  const adj = new Map<string, { to: string; vec: THREE.Vector3; compress: boolean; fixedLen?: number; along?: THREE.Vector3 }[]>();
  const link = (a: THREE.Vector3, b: THREE.Vector3, compress: boolean, fixedLen?: number, along?: THREE.Vector3) => {
    const ka = key(a);
    const kb = key(b);
    orig.set(ka, a);
    orig.set(kb, b);
    if (ka === kb) return;
    (adj.get(ka) ?? adj.set(ka, []).get(ka)!).push({ to: kb, vec: b.clone().sub(a), compress, fixedLen, along });
    (adj.get(kb) ?? adj.set(kb, []).get(kb)!).push({ to: ka, vec: a.clone().sub(b), compress, fixedLen, along: along?.clone().negate() });
  };
  edges.forEach((ed) => link(ed.a, ed.b, ed.compress, ed.fixedLen, ed.along));

  // Recorrido desde un extremo libre: cada tramo se ubica a partir del anterior
  const placed = new Map<string, THREE.Vector3>();
  const starts = [...orig.keys()].sort((x, y) => (adj.get(x)?.length ?? 0) - (adj.get(y)?.length ?? 0));
  for (const s of starts) {
    if (placed.has(s)) continue;
    placed.set(s, orig.get(s)!.clone());
    const queue = [s];
    while (queue.length) {
      const k = queue.shift()!;
      const from = placed.get(k)!;
      for (const { to, vec, compress, fixedLen, along } of adj.get(k) ?? []) {
        if (placed.has(to)) continue;
        const l = vec.length();
        const targetLen = fixedLen ?? drawnLength(l);
        const step = along ? along.clone().multiplyScalar(targetLen) : compress && l > 1e-6 ? vec.clone().multiplyScalar(targetLen / l) : vec.clone();
        placed.set(to, from.clone().add(step));
        queue.push(to);
      }
    }
  }

  const map = (v: THREE.Vector3): THREE.Vector3 => {
    const hit = placed.get(key(v));
    if (hit) return hit;
    // Punto sobre un tramo (soldadura entre bridas, punto medio): se interpola
    for (const ed of edges) {
      const d = ed.b.clone().sub(ed.a);
      const L2 = d.lengthSq();
      if (L2 < 1e-9) continue;
      const t = v.clone().sub(ed.a).dot(d) / L2;
      if (t < -1e-6 || t > 1 + 1e-6) continue;
      if (ed.a.clone().addScaledVector(d, t).distanceTo(v) > 1) continue;
      const A = placed.get(key(ed.a));
      const B = placed.get(key(ed.b));
      if (A && B) return A.clone().lerp(B, t);
    }
    // Lo más cercano ya ubicado, corrido lo mismo que en el modelo
    let best: { k: string; d: number } | null = null;
    for (const [k, o] of orig) {
      const d = o.distanceTo(v);
      if (!best || d < best.d) best = { k, d };
    }
    if (!best) return v.clone();
    return placed.get(best.k)!.clone().add(v.clone().sub(orig.get(best.k)!).multiplyScalar(0.3));
  };

  return { map, nodes: [...placed.values()] };
}
