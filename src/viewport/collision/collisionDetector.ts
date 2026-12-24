import * as THREE from 'three';
import { Component } from '../../types/piping';
import { PipingGraph } from '../../core/graph/PipingGraph';
import { GridBox, overlappingPairs } from '../../core/spatial/spatialGrid';

export interface CollisionResult {
  hasCollision: boolean;
  collidingComponentIds: Set<string>;
  details: {
    componentAId: string;
    componentBId: string;
    distanceMm: number;
    minRequiredDistanceMm: number;
  }[];
}

/**
 * Calcula la distancia mínima euclídea entre dos segmentos 3D finitos [A1, B1] y [A2, B2].
 * Algoritmo exacto de distancia entre segmentos en el espacio tridimensional.
 */
export function distanceBetweenSegments(
  a1: THREE.Vector3,
  b1: THREE.Vector3,
  a2: THREE.Vector3,
  b2: THREE.Vector3
): number {
  const u = new THREE.Vector3().subVectors(b1, a1);
  const v = new THREE.Vector3().subVectors(b2, a2);
  const w = new THREE.Vector3().subVectors(a1, a2);

  const a = u.dot(u);
  const b = u.dot(v);
  const c = v.dot(v);
  const d = u.dot(w);
  const e = v.dot(w);
  const D = a * c - b * b;

  let sc: number;
  let sN: number;
  let sD = D;
  let tc: number;
  let tN: number;
  let tD = D;

  const EPSILON = 1e-6;

  if (D < EPSILON) {
    // Segmentos casi paralelos
    sN = 0.0;
    sD = 1.0;
    tN = e;
    tD = c;
  } else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0.0) {
      sN = 0.0;
      tN = e;
      tD = c;
    } else if (sN > sD) {
      sN = sD;
      tN = e + b;
      tD = c;
    }
  }

  if (tN < 0.0) {
    tN = 0.0;
    if (-d < 0.0) {
      sN = 0.0;
    } else if (-d > a) {
      sN = sD;
    } else {
      sN = -d;
      sD = a;
    }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0.0) {
      sN = 0.0;
    } else if (-d + b > a) {
      sN = sD;
    } else {
      sN = -d + b;
      sD = a;
    }
  }

  sc = Math.abs(sN) < EPSILON ? 0.0 : sN / sD;
  tc = Math.abs(tN) < EPSILON ? 0.0 : tN / tD;

  const dP = new THREE.Vector3()
    .copy(w)
    .addScaledVector(u, sc)
    .addScaledVector(v, -tc);

  return dP.length();
}

/** Contacto admitido entre una pieza y otra, en mm */
const CONTACT_MM = 2;

interface Body {
  comp: Component;
  line: THREE.Vector3[];
  radius: number;
}

/**
 * Lugar que ocupa una pieza: su eje, engordado. Un caño va entero. En un accesorio las puntas se
 * recortan (termina plano, no en media esfera) y el radio no pasa del tramo más corto: así un codo
 * con su niple, o una brida al lado de otra pieza, no dan un choque que no existe.
 */
function bodyOf(comp: Component): Body | null {
  if (comp.type === 'GASKET' || comp.type === 'BOLT_SET' || comp.centerline.length < 2) return null;
  const outer = Math.max(comp.parameters.outerDiameter || 0, comp.ports[0]?.outerDiameter || 0) / 2;
  if (comp.type === 'PIPE') {
    return { comp, line: [comp.centerline[0], comp.centerline[comp.centerline.length - 1]], radius: (comp.parameters.outerDiameter || 0) / 2 };
  }
  // Te y cruz: el centro es el segundo punto y cada boca sale de ahí
  const legs: [THREE.Vector3, THREE.Vector3][] =
    comp.type === 'TEE' || comp.type === 'CROSS'
      ? comp.ports.map((p) => [comp.centerline[1], p.position])
      : comp.centerline.slice(1).map((p, i) => [comp.centerline[i], p]);
  const real = legs.filter(([p, q]) => p.distanceTo(q) > 1e-3);
  if (!real.length) return null;
  const single = real.length === 1;
  const radius = Math.min(outer, ...real.map(([p, q]) => p.distanceTo(q) / (single ? 2 : 1)));
  const ends = comp.ports.map((p) => p.position);
  const line: THREE.Vector3[] = [];
  const pull = (p: THREE.Vector3, q: THREE.Vector3) =>
    single || ends.some((e) => e.distanceTo(p) < 1e-3) ? p.clone().lerp(q, Math.min(1, radius / p.distanceTo(q))) : p.clone();
  for (const [p, q] of real) line.push(pull(p, q), pull(q, p));
  return { comp, line, radius };
}

/** Distancia entre los ejes de dos piezas. En `line` van los tramos de a pares de puntos */
function axisDistance(a: Body, b: Body): number {
  let best = Infinity;
  for (let i = 0; i + 1 < a.line.length; i += 2)
    for (let j = 0; j + 1 < b.line.length; j += 2)
      best = Math.min(best, distanceBetweenSegments(a.line[i], a.line[i + 1], b.line[j], b.line[j + 1]));
  return best;
}

/** El olet va apoyado sobre el caño principal: no hay una unión entre los dos, y no chocan */
function isOletOnHeader(a: Component, b: Component): boolean {
  const [olet, header] = a.type === 'OLET' ? [a, b] : [b, a];
  if (olet.type !== 'OLET' || header.centerline.length < 2) return false;
  const c = olet.centerline[0];
  const reach = (header.parameters.outerDiameter || 0) / 2 + 1;
  return distanceBetweenSegments(c, c, header.centerline[0], header.centerline[header.centerline.length - 1]) <= reach;
}

/**
 * Detecta las piezas no unidas entre sí que ocupan el mismo lugar: caños, válvulas y accesorios.
 * Retorna las IDs de los componentes en colisión para destacarlos en color rojo.
 */
export function detectPipingCollisions(graph: PipingGraph): CollisionResult {
  const bodies = Array.from(graph.components.values()).map(bodyOf).filter((b): b is Body => b !== null);

  const collidingIds = new Set<string>();
  const details: CollisionResult['details'] = [];

  // Solo se comparan las piezas cuyas cajas (eje engordado por el radio) se tocan: grilla espacial
  const boxes: GridBox[] = bodies.map(({ comp, line, radius }) => {
    const box = new THREE.Box3().setFromPoints(line).expandByScalar(radius);
    return { id: comp.id, min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] };
  });

  for (const [i, j] of overlappingPairs(boxes)) {
    const a = bodies[i];
    const b = bodies[j];
    const pipes = a.comp.type === 'PIPE' && b.comp.type === 'PIPE';
    const minDistance = a.radius + b.radius - (pipes ? 0 : CONTACT_MM);
    const dist = axisDistance(a, b);
    if (dist >= minDistance - 1e-3) continue;

    // Dos piezas unidas, o con solo accesorios en el medio (codo SW corto, te, par de bridas SO,
    // válvula con sus bridas), se acercan por la geometría del armado: no chocan
    if (joinedThroughFittings(a.comp, b.comp, graph) || isOletOnHeader(a.comp, b.comp)) continue;

    collidingIds.add(a.comp.id);
    collidingIds.add(b.comp.id);
    details.push({
      componentAId: a.comp.id,
      componentBId: b.comp.id,
      distanceMm: dist,
      minRequiredDistanceMm: minDistance
    });
  }

  return {
    hasCollision: collidingIds.size > 0,
    collidingComponentIds: collidingIds,
    details
  };
}

function connectedComponentIds(comp: Component, graph: PipingGraph): Set<string> {
  const ids = new Set<string>();
  for (const port of comp.ports) {
    const joint = port.connectedJointId ? graph.joints.get(port.connectedJointId) : undefined;
    if (!joint) continue;
    const otherPort = graph.ports.get(joint.portAId === port.id ? joint.portBId : joint.portAId);
    if (otherPort) ids.add(otherPort.componentId);
  }
  return ids;
}

/** Accesorios seguidos que puede haber entre dos caños vecinos: brida, junta, válvula, junta, brida... */
const MAX_FITTINGS_BETWEEN = 6;

/**
 * Si dos piezas están unidas, directo o por una cadena corta de accesorios (sin un caño en el medio).
 * Por ejemplo caño, brida SO, brida SO, caño: las puntas quedan a pocos milímetros y alineadas,
 * y eso es el armado normal, no un choque.
 */
function joinedThroughFittings(compA: Component, compB: Component, graph: PipingGraph): boolean {
  const seen = new Set<string>([compA.id]);
  let frontier = [compA];
  for (let depth = 0; depth <= MAX_FITTINGS_BETWEEN && frontier.length; depth++) {
    const next: Component[] = [];
    for (const comp of frontier) {
      for (const id of connectedComponentIds(comp, graph)) {
        if (id === compB.id) return true;
        if (seen.has(id)) continue;
        seen.add(id);
        const other = graph.components.get(id);
        if (other && other.type !== 'PIPE') next.push(other);
      }
    }
    frontier = next;
  }
  return false;
}
