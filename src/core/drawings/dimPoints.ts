import * as THREE from 'three';
import { isFaceEnd, type PipingGraph } from '../graph/PipingGraph';
import { fittingCenter } from '../graph/fittingCenter';
import type { Component, Port } from '../../types/piping';

const comesFirst = (graph: PipingGraph, a: string, b: string): boolean => {
  for (const id of graph.components.keys()) if (id === a || id === b) return id === a;
  return false;
};

/**
 * Puntos de cota de una pieza, con el mismo criterio que la medida al trazar: centro de codos, tes,
 * derivaciones, válvulas, instrumentos y cuplas; cara de las bridas; final de las reducciones. Lo que
 * ocupa cada pieza ya está descontado en la lista de cortes.
 * La usan el isométrico y las vistas 2D. `onSheet`: si esa pieza está en la hoja (contra una que no está se acota la boca).
 */
export function dimPoints(graph: PipingGraph, c: Component, onSheet: (id: string) => boolean): THREE.Vector3[] {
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
          // Dos bridas enfrentadas: una sola cota, en la que se puso primero (la junta queda en el tramo que sigue)
          return mate?.type !== 'FLANGE' || comesFirst(graph, c.id, mate.id);
        })
        .map((p) => p.position);
    case 'PIPE':
      return c.ports.filter((p) => !p.connectedJointId || !!graph.joints.get(p.connectedJointId)?.fieldWeld).map((p) => p.position);
    default:
      return c.ports.map((p) => p.position);
  }
}
