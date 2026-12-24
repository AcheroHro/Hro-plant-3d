import * as THREE from 'three';
import type { Component, Port } from '../../types/piping';
import { PcfImporter } from '../importers/PcfImporter';
import { isFaceEnd, type PipingGraph } from './PipingGraph';

/**
 * Centro de una pieza: el cruce de ejes de un codo, te, cruz u olet, o la mitad de una válvula, un
 * instrumento en línea o una cupla. null en bridas (van a la cara) y reducciones (van a la punta).
 */
export function fittingCenter(comp: Component | undefined): THREE.Vector3 | null {
  if (!comp) return null;
  switch (comp.type) {
    case 'ELBOW':
    case 'VALVE':
    case 'INSTRUMENT':
    case 'COUPLING':
      // Con las bocas enfrentadas da el punto medio; en una válvula angular, el cruce de ejes
      return comp.ports.length >= 2 ? PcfImporter.elbowVertex(comp.ports[0], comp.ports[1]) : null;
    case 'TEE':
    case 'CROSS':
      return comp.centerline[1]?.clone() ?? null;
    case 'OLET':
      // El olet se mide desde el eje del caño donde apoya
      return comp.centerline[0]?.clone() ?? null;
    default:
      return null;
  }
}

const mateOf = (graph: PipingGraph, port: Port): Port | undefined => {
  const joint = port.connectedJointId ? graph.joints.get(port.connectedJointId) : undefined;
  return joint ? graph.ports.get(joint.portAId === port.id ? joint.portBId : joint.portAId) : undefined;
};

const CENTER_NAME: Partial<Record<Component['type'], string>> = {
  ELBOW: 'el centro del codo',
  TEE: 'el centro de la te',
  CROSS: 'el centro de la cruz',
  OLET: 'el eje del caño principal',
  VALVE: 'el centro de la válvula',
  INSTRUMENT: 'el centro del instrumento',
  COUPLING: 'el centro de la cupla'
};

export interface LegReference {
  /** Punto desde donde se cuenta la medida */
  at: THREE.Vector3;
  /** Cómo se llama en los mensajes */
  name: string;
}

/**
 * Desde dónde se mide un tramo que sale de esa boca. Una brida se mide desde su cara, salvo la de una
 * válvula o un accesorio bridado: ahí se mide desde el centro de esa pieza.
 */
export function legReference(graph: PipingGraph, port: Port): LegReference | null {
  const comp = graph.components.get(port.componentId);
  if (!comp) return null;
  const center = fittingCenter(comp);
  if (center) return { at: center, name: CENTER_NAME[comp.type] ?? 'el centro de la pieza' };
  if (comp.type !== 'FLANGE' || isFaceEnd(port)) return null;
  const face = comp.ports.find((p) => p.id !== port.id && isFaceEnd(p));
  if (!face) return null;
  const mate = mateOf(graph, face);
  const behind = mate ? graph.components.get(mate.componentId) : undefined;
  const behindCenter = fittingCenter(behind);
  if (behindCenter) return { at: behindCenter, name: CENTER_NAME[behind!.type] ?? 'el centro de la pieza' };
  return { at: face.position.clone(), name: 'la cara de la brida' };
}

/** Avance de la pieza: de su referencia a la boca */
function advanceOf(graph: PipingGraph, port: Port): number {
  const ref = legReference(graph, port);
  return ref ? Math.max(0, port.position.clone().sub(ref.at).dot(port.direction.clone().normalize())) : 0;
}

/** Avance que se descuenta al trazar desde una boca: solo si se sigue derecho (en un giro la medida arranca en el centro del codo nuevo) */
export function advanceAlong(graph: PipingGraph, port: Port, dir: THREE.Vector3): number {
  if (port.direction.dot(dir) < Math.cos(THREE.MathUtils.degToRad(5))) return 0;
  return advanceOf(graph, port);
}

/** Largo de un caño entre referencias (centros o caras): el corte más el avance de la pieza de cada punta */
export function centerToCenterLength(graph: PipingGraph, pipe: Component): number {
  const [a, b] = pipe.ports;
  if (!a || !b) return 0;
  return [a, b].reduce((sum, p) => {
    const other = mateOf(graph, p);
    return sum + (other ? advanceOf(graph, other) : 0);
  }, a.position.distanceTo(b.position));
}
