import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { Component } from '../../types/piping';

/** Menos que esto es redondeo del archivo, no una excéntrica */
const MIN_LATERAL = 0.5;

export interface ReducerShape {
  /** Eje del caño, de la boca 1 a la 2 */
  axis: THREE.Vector3;
  /** Cuánto se corre la boca 2 respecto del eje de la 1 */
  lateral: THREE.Vector3;
  /** Hacia dónde queda la generatriz recta; null en una concéntrica */
  flat: THREE.Vector3 | null;
  /** La boca chica es la 2 */
  smallLast: boolean;
}

/**
 * Forma real de una reducción. En una excéntrica las bocas no están enfrentadas: la recta entre
 * ellas va inclinada, pero los caños siguen paralelos, y el eje que manda es el de los caños.
 */
export function reducerShape(graph: PipingGraph, c: Component): ReducerShape | null {
  if (c.type !== 'REDUCER' || c.ports.length < 2) return null;
  const [a, b] = c.ports;
  const span = b.position.clone().sub(a.position);
  if (span.length() < 1e-6) return null;
  const smallLast = b.nominalDiameter <= a.nominalDiameter;
  const across = (axis: THREE.Vector3) => span.clone().addScaledVector(axis, -span.dot(axis));

  const axes = [b.direction.clone(), a.direction.clone().negate()];
  // Un PCF sin FLAT-DIRECTION no dice el eje de la pieza: lo dicen las piezas vecinas
  for (const [p, sign] of [
    [a, 1],
    [b, -1]
  ] as const) {
    const j = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
    const other = j ? graph.ports.get(j.portAId === p.id ? j.portBId : j.portAId) : undefined;
    if (other) axes.push(other.direction.clone().multiplyScalar(sign));
  }
  for (const raw of axes) {
    if (raw.lengthSq() < 1e-9) continue;
    const axis = raw.normalize();
    if (axis.dot(span) < 0.5 * span.length()) continue;
    const lateral = across(axis);
    if (lateral.length() < MIN_LATERAL) continue;
    // El extremo chico se corre hacia el lado recto
    return { axis, lateral, flat: lateral.clone().multiplyScalar(smallLast ? 1 : -1).normalize(), smallLast };
  }
  return { axis: span.normalize(), lateral: new THREE.Vector3(), flat: null, smallLast };
}

/** Cómo se monta la excéntrica: es lo que el taller necesita leer en el plano */
export function flatSideLabel(flat: THREE.Vector3): string {
  const { x, y, z } = flat;
  if (Math.abs(z) >= Math.max(Math.abs(x), Math.abs(y))) return z < 0 ? 'PLANO ABAJO' : 'PLANO ARRIBA';
  if (Math.abs(y) >= Math.abs(x)) return y > 0 ? 'PLANO AL NORTE' : 'PLANO AL SUR';
  return x > 0 ? 'PLANO AL ESTE' : 'PLANO AL OESTE';
}
