import * as THREE from 'three';
import type { Component, SupportKind, SupportMark } from '../../types/piping';
import { SUPPORT_SHAPES } from '../supports/supportTypes';

/**
 * Hacia dónde va un soporte y hasta dónde llega, a partir del caño que lo sostiene.
 * Lo usan el dibujo 3D, el PCF y el editor de soportes, así los tres dicen lo mismo.
 *
 * - `away`: dirección desde el eje del caño hacia el apoyo (abajo para un apoyo, arriba para un
 *   colgante; en caños verticales, de costado). `rotationDeg` la gira alrededor del eje del caño.
 * - `reachMm`: distancia desde el eje del caño hasta el punto de apoyo (el piso, la viga).
 *   Es la altura que se cambia en Plant con el grip "Change Support Elevation".
 */
export interface SupportFrame {
  axis: THREE.Vector3;
  away: THREE.Vector3;
  reachMm: number;
  /** Punto de apoyo: donde el soporte toca la estructura */
  point: THREE.Vector3;
  /** Dirección del soporte como la pide Isogen en el PCF */
  direction: 'UP' | 'DOWN' | 'NORTH' | 'SOUTH' | 'EAST' | 'WEST';
  /** De dónde se mide la altura: el eje del caño o, en un codo, su vértice o el medio de la curva */
  origin: THREE.Vector3;
  /** Dónde arranca la pata, medido desde `origin` (negativo: adentro del codo) */
  startMm: number;
  outerDiameter: number;
  /** El soporte es vertical: su punto de apoyo se puede fijar a una elevación */
  plumb: boolean;
  /** El caño quedó del lado equivocado del punto de apoyo fijo: el soporte no entra */
  blocked: boolean;
}

/**
 * Alcance por defecto. Los soportes marcados antes de que hubiera formas conservan el que tenían;
 * los demás, el típico de su forma.
 */
export function defaultSupportReach(mark: Pick<SupportMark, 'kind' | 'shape'>, outerDiameter: number): number {
  if (mark.shape) return SUPPORT_SHAPES[mark.shape].reach(outerDiameter);
  return outerDiameter / 2 + (mark.kind === 'COLGANTE' ? outerDiameter * 3 : outerDiameter * 1.6);
}

/** Alcance mínimo: el radio del caño más un poco, para que el soporte se vea */
export function minSupportReach(mark: Pick<SupportMark, 'shape'>, outerDiameter: number): number {
  // En la guía y el U-bolt el caño apoya casi directo en la viga
  return outerDiameter / 2 + (mark.shape === 'GUIDE' || mark.shape === 'U_BOLT' ? 5 : 20);
}

/** Centro de un codo: donde se cruzan los ejes de sus dos bocas */
export function elbowVertex(comp: Component): THREE.Vector3 | null {
  if (comp.ports.length < 2) return null;
  const [a, b] = comp.ports;
  const ua = a.direction.clone().negate().normalize();
  const ub = b.direction.clone().negate().normalize();
  const k = ua.dot(ub);
  if (1 - k * k < 1e-8) return null;
  const w = b.position.clone().sub(a.position);
  return a.position.clone().addScaledVector(ua, (w.dot(ua) - k * w.dot(ub)) / (1 - k * k));
}

const DOWN = new THREE.Vector3(0, 0, -1);
/** Hasta 60° de pendiente el soporte va a plomo; más parado, sale horizontal (igual que en Plant 3D) */
const STEEP = Math.sin(THREE.MathUtils.degToRad(60));

/** Lugares donde entra un dummy leg en un codo: siguiendo cada caño o, si están libres, hacia abajo */
function elbowLegs(host: Component, vertex: THREE.Vector3): { away: THREE.Vector3; origin: THREE.Vector3; startMm: number }[] {
  const inline = host.ports.slice(0, 2).map((p) => {
    const away = p.direction.clone().negate().normalize();
    return { away, origin: vertex.clone(), startMm: -0.65 * p.position.distanceTo(vertex) };
  });
  const out = inline.filter((o) => o.away.z < 0.5);
  if (!host.ports.slice(0, 2).some((p) => p.direction.z < -0.5) && !out.some((o) => o.away.z < -0.9)) {
    // Codo de costado: baja desde el medio de la curva
    const [a, b] = host.ports;
    const chord = a.position.clone().lerp(b.position, 0.5);
    const half = Math.acos(THREE.MathUtils.clamp(-a.direction.dot(b.direction), -1, 1)) / 2;
    // El arco pasa entre la cuerda y el vértice
    const sagitta = half > 1e-3 ? (1 - Math.cos(half)) / (Math.sin(half) * Math.tan(half)) : 0.5;
    out.push({ away: DOWN.clone(), origin: chord.lerp(vertex, sagitta), startMm: 0 });
  }
  return out.length ? out.sort((x, y) => x.away.z - y.away.z) : [inline[0]];
}

/** Cuántas posiciones distintas tiene un dummy leg en un codo */
export function elbowLegCount(host: Component): number {
  const vertex = host.type === 'ELBOW' ? elbowVertex(host) : null;
  return vertex ? elbowLegs(host, vertex).length : 0;
}

export function supportFrame(mark: SupportMark, host: Component): SupportFrame {
  const od = host.parameters.outerDiameter || host.ports[0].outerDiameter || 60.3;
  let axis = host.ports[1].position.clone().sub(host.ports[0].position).normalize();
  let away: THREE.Vector3;
  let origin = mark.position.clone();
  let startMm = 0;
  const vertex = host.type === 'ELBOW' ? elbowVertex(host) : null;
  if (vertex) {
    const legs = elbowLegs(host, vertex);
    const leg = legs[Math.round((mark.rotationDeg ?? 0) / 90) % legs.length];
    axis = host.ports[0].direction.clone().normalize();
    ({ away, origin, startMm } = leg);
  } else {
    // El soporte va a plomo aunque el caño tenga pendiente: se gira alrededor del eje enderezado
    const steep = Math.abs(axis.z) > STEEP;
    const level = steep ? new THREE.Vector3(0, 0, Math.sign(axis.z)) : new THREE.Vector3(axis.x, axis.y, 0).normalize();
    away = steep ? new THREE.Vector3(-1, 0, 0) : new THREE.Vector3(0, 0, mark.kind === 'COLGANTE' ? 1 : -1);
    if (mark.rotationDeg) away.applyAxisAngle(level, THREE.MathUtils.degToRad(mark.rotationDeg)).normalize();
  }
  const min = minSupportReach(mark, od);
  const plumb = Math.abs(away.z) > 0.99;
  const wanted =
    mark.pointZ !== undefined && plumb ? (mark.pointZ - origin.z) * Math.sign(away.z) : (mark.heightMm ?? defaultSupportReach(mark, od));
  const reachMm = Math.max(min, wanted);
  const point = origin.clone().addScaledVector(away, reachMm);

  // La dirección del PCF es el eje del mundo más parecido a `away`
  const ax = Math.abs(away.x);
  const ay = Math.abs(away.y);
  const az = Math.abs(away.z);
  const direction: SupportFrame['direction'] =
    az >= ax && az >= ay ? (away.z > 0 ? 'UP' : 'DOWN') : ay >= ax ? (away.y > 0 ? 'NORTH' : 'SOUTH') : away.x > 0 ? 'EAST' : 'WEST';
  return { axis, away, reachMm, point, direction, origin, startMm, outerDiameter: od, plumb, blocked: mark.pointZ !== undefined && plumb && wanted < min - 0.5 };
}

export const SUPPORT_KIND_NAMES: Record<SupportKind, string> = { APOYO: 'Apoyo', GUIA: 'Guía', ANCLAJE: 'Anclaje', COLGANTE: 'Colgante' };
