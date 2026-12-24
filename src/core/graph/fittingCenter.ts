import * as THREE from 'three';
import type { Component, Port } from '../../types/piping';
import { PcfImporter } from '../importers/PcfImporter';
import type { PipingGraph } from './PipingGraph';

/** Cruce de ejes de un codo, te, cruz u olet; null en las piezas en línea, que se acotan a la cara */
export function fittingCenter(comp: Component | undefined): THREE.Vector3 | null {
  if (!comp) return null;
  if (comp.type === 'ELBOW' && comp.ports.length >= 2) return PcfImporter.elbowVertex(comp.ports[0], comp.ports[1]);
  if (comp.type === 'TEE' || comp.type === 'CROSS') return comp.centerline[1]?.clone() ?? null;
  // El olet se mide desde el eje del caño donde apoya
  if (comp.type === 'OLET') return comp.centerline[0]?.clone() ?? null;
  return null;
}

/** Avance del accesorio: del centro a la boca. 0 si la pieza no tiene centro */
export function centerToPort(comp: Component | undefined, port: Port): number {
  const c = fittingCenter(comp);
  return c ? Math.max(0, port.position.clone().sub(c).dot(port.direction.clone().normalize())) : 0;
}

/** Avance que se descuenta al trazar desde una boca: solo si se sigue derecho (en un giro la medida arranca en el centro del codo nuevo) */
export function advanceAlong(graph: PipingGraph, port: Port, dir: THREE.Vector3): number {
  if (port.direction.dot(dir) < Math.cos(THREE.MathUtils.degToRad(5))) return 0;
  return centerToPort(graph.components.get(port.componentId), port);
}

/** Largo de un caño de centro a centro: el corte más el avance de los accesorios de cada punta */
export function centerToCenterLength(graph: PipingGraph, pipe: Component): number {
  const [a, b] = pipe.ports;
  if (!a || !b) return 0;
  return [a, b].reduce((sum, p) => {
    const joint = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
    const other = joint ? graph.ports.get(joint.portAId === p.id ? joint.portBId : joint.portAId) : undefined;
    return sum + (other ? centerToPort(graph.components.get(other.componentId), other) : 0);
  }, a.position.distanceTo(b.position));
}
