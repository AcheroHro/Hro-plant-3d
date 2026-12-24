import * as THREE from 'three';
import { isFaceEnd, PipingGraph } from '../graph/PipingGraph';
import { Component } from '../../types/piping';
import { pieceName } from '../pieceNames';
import { supportFrame } from '../graph/supportFrame';
import { supportLabel } from '../supports/supportTypes';
import { EquipmentRecord, nozzleWorldPose } from '../equipment/equipmentCatalog';

export type IssueSeverity = 'error' | 'warning' | 'info';

export interface ModelIssue {
  code:
    | 'COLLISION'
    | 'JOINT_SIZE'
    | 'JOINT_ENDS'
    | 'JOINT_GAP'
    | 'JOINT_ANGLE'
    | 'FLANGE_REVERSED'
    | 'ORPHAN_BRANCH'
    | 'SHORT_NIPPLE'
    | 'LONG_PIPE'
    | 'TRIMMED_ELBOW'
    | 'SEPARATE_RUNS'
    | 'OPEN_PORT'
    | 'SPEC_UNKNOWN'
    | 'JOINT_SPEC'
    | 'VALVE_LENGTH'
    | 'SUPPORT_LOOSE'
    | 'SUPPORT_BLOCKED'
    | 'NOZZLE_MISALIGNED';
  severity: IssueSeverity;
  title: string;
  detail: string;
  /** Piezas involucradas: la primera es la que se muestra al tocar el aviso */
  componentIds: string[];
  /** Si el aviso es de un soporte */
  supportId?: string;
}

export interface ValidateOptions {
  /** Piezas que se chocan (ya calculadas por el detector de colisiones) */
  collidingIds?: Iterable<string>;
  /** Piezas que se chocan con un equipo o estructura, con el tag del obstáculo */
  obstacleClashes?: ReadonlyMap<string, string>;
  /** Largo de la tira comercial de caño, en mm */
  stockLengthMm?: number;
  /** Desalineación admitida en una unión, en grados (cubre pendientes normales) */
  maxJointAngleDeg?: number;
  /**
   * Specs que la app tiene cargadas o integradas. Una pieza con otra spec, o sin spec, en Plant
   * queda como pieza provisoria (placeholder) si el proyecto no la tiene. Sin dato, no se revisa.
   */
  knownSpecs?: string[];
  /** Equipos del proyecto para validar alineación de puertos conectados a boquillas */
  equipment?: EquipmentRecord[];
}

/** Juntas y bulones acompañan a la brida: no cuentan para las specs de una unión */
const FASTENER = new Set(['GASKET', 'BOLT_SET']);

const ORDER: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };

function name(comp: Component): string {
  const nd = comp.ports[0]?.nominalDiameter || comp.parameters.nominalDiameter;
  return `${pieceName(comp.type)} ${nd}"`;
}

/**
 * Revisa el modelo como lo haría un proyectista antes de mandarlo a Plant 3D o al taller:
 * choques, uniones mal armadas, niples demasiado cortos y cosas para tener en cuenta.
 * Devuelve los avisos ordenados de más a menos grave.
 */
export function validateModel(graph: PipingGraph, options: ValidateOptions = {}): ModelIssue[] {
  const issues: ModelIssue[] = [];
  const stock = options.stockLengthMm ?? 6000;
  const maxAngle = options.maxJointAngleDeg ?? 3;

  for (const id of options.collidingIds ?? []) {
    const comp = graph.components.get(id);
    // Las que chocan con un equipo se avisan aparte, con su nombre
    if (!comp || options.obstacleClashes?.has(id)) continue;
    issues.push({
      code: 'COLLISION',
      severity: 'error',
      title: `${name(comp)} se choca con otra pieza`,
      detail: 'Dos piezas que no están unidas ocupan el mismo lugar. Mové o acortá una de las dos.',
      componentIds: [id]
    });
  }

  for (const [id, tag] of options.obstacleClashes ?? []) {
    const comp = graph.components.get(id);
    if (!comp) continue;
    issues.push({
      code: 'COLLISION',
      severity: 'error',
      title: `${name(comp)} se choca con ${tag}`,
      detail: `La pieza pasa por adentro de ${tag}. Movelo o cambiá el recorrido de la línea.`,
      componentIds: [id]
    });
  }

  if (options.knownSpecs) {
    const known = new Set(options.knownSpecs.map((x) => x.toUpperCase()));
    const outside = new Map<string, Component[]>();
    for (const comp of graph.components.values()) {
      if (FASTENER.has(comp.type)) continue;
      const code = (comp.specCode || '').trim();
      if (code && known.has(code.toUpperCase())) continue;
      const key = code || '';
      const list = outside.get(key);
      if (list) list.push(comp);
      else outside.set(key, [comp]);
    }
    for (const [code, comps] of outside) {
      const n = comps.length;
      issues.push({
        code: 'SPEC_UNKNOWN',
        severity: 'warning',
        title: code
          ? `${n === 1 ? name(comps[0]) : `${n} piezas`} con la spec ${code}, que no está cargada`
          : `${n === 1 ? `${name(comps[0])} sin spec` : `${n} piezas sin spec`}`,
        detail: `Al importar el PCF, PCF to Pipe busca ${code ? `la spec ${code}` : 'la spec de cada pieza'} en el proyecto de Plant. Si no la encuentra, pone una pieza provisoria (placeholder) que hay que reemplazar a mano. Cargá esa spec en Archivo o cambiá ${n === 1 ? 'la pieza' : 'las piezas'} por una de la spec del proyecto.`,
        componentIds: comps.map((c) => c.id)
      });
    }
  }

  for (const joint of graph.joints.values()) {
    const a = graph.ports.get(joint.portAId);
    const b = graph.ports.get(joint.portBId);
    if (!a || !b) continue;
    const compA = graph.components.get(a.componentId);
    const compB = graph.components.get(b.componentId);
    if (!compA || !compB) continue;
    const ids = [compA.id, compB.id];
    const pair = `${name(compA)} y ${name(compB)}`;
    if (Math.abs(a.nominalDiameter - b.nominalDiameter) > 1e-6) {
      issues.push({
        code: 'JOINT_SIZE',
        severity: 'error',
        title: `Unión entre diámetros distintos (${a.nominalDiameter}" y ${b.nominalDiameter}")`,
        detail: `${pair} están unidos sin reducción.`,
        componentIds: ids
      });
    }
    // Los instrumentos siempre salen de su propia spec.
    // Spec distinta a cada lado: Plant lo marca al validar. A propósito, va en una unión bridada
    const specA = (compA.specCode || '').toUpperCase();
    const specB = (compB.specCode || '').toUpperCase();
    if (specA && specB && specA !== specB && !FASTENER.has(compA.type) && !FASTENER.has(compB.type) && compA.type !== 'INSTRUMENT' && compB.type !== 'INSTRUMENT') {
      const flanged = joint.type === 'FLANGED';
      issues.push({
        code: 'JOINT_SPEC',
        severity: flanged ? 'info' : 'warning',
        title: flanged ? `Cambio de spec en una brida (${compA.specCode} a ${compB.specCode})` : `Unión entre specs distintas (${compA.specCode} y ${compB.specCode})`,
        detail: flanged
          ? `${pair}: el cambio de spec queda en la unión bridada, como se hace en Plant. Revisá que sea a propósito.`
          : `${pair}: están soldados o enchufados con specs distintas. La validación de Plant lo marca como diferencia de propiedades; cambiá una de las piezas o hacé el cambio de spec en una brida.`,
        componentIds: ids
      });
    }
    // Una cara de brida contra un extremo de caño: la brida quedó mirando para el otro lado
    const faceA = isFaceEnd(a);
    const faceB = isFaceEnd(b);
    if (faceA !== faceB) {
      const plain = faceA ? b : a;
      const plainComp = faceA ? compB : compA;
      if (plainComp.type === 'PIPE' || plain.plantEndType) {
        issues.push({
          code: 'FLANGE_REVERSED',
          severity: 'error',
          title: 'Cara de brida contra un extremo de caño',
          detail: `${pair}: una de las dos piezas quedó al revés. Las caras van juntas, con junta y bulones.`,
          componentIds: faceA ? ids : [compB.id, compA.id]
        });
      }
    } else if (graph.endsIncompatible(a, b)) {
      // En una pieza importada el extremo se deduce del SKEY del PCF, que no siempre dice los dos lados
      const guessed = !!compA.parameters.pcf || !!compB.parameters.pcf;
      issues.push({
        code: 'JOINT_ENDS',
        severity: guessed ? 'warning' : 'error',
        title: `Extremos que no se pueden unir (${a.plantEndType} con ${b.plantEndType})`,
        detail: guessed
          ? `${pair}: según el SKEY del PCF, esos extremos no se unen directo. Revisá si entre las dos va un niple.`
          : `${pair}: Plant no tiene una unión para esos extremos. Poné un niple entre las dos piezas o cambiá una por otra de la spec.`,
        componentIds: ids
      });
    }
    const gap = a.position.distanceTo(b.position) - (joint.gapMm ?? 0);
    if (Math.abs(gap) > 1) {
      issues.push({
        code: 'JOINT_GAP',
        severity: 'error',
        title: `Unión separada ${Math.abs(gap).toFixed(1)} mm`,
        detail: `Las bocas de ${pair} no coinciden.`,
        componentIds: ids
      });
    }
    const angle = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(-a.direction.dot(b.direction), -1, 1)));
    if (angle > maxAngle) {
      issues.push({
        code: 'JOINT_ANGLE',
        severity: 'warning',
        title: `Unión quebrada ${angle.toFixed(1)}°`,
        detail: `${pair} no quedan alineados. Si es un cambio de dirección, ahí va un codo.`,
        componentIds: ids
      });
    }
  }

  for (const comp of graph.components.values()) {
    if (comp.type === 'OLET' && !graph.oletHost(comp)) {
      issues.push({
        code: 'ORPHAN_BRANCH',
        severity: 'error',
        title: 'Derivación sin caño donde apoyar',
        detail: 'El caño principal se borró o se acortó. Borrá la derivación o volvé a hacerla.',
        componentIds: [comp.id]
      });
    }
    if (comp.type === 'PIPE' && comp.ports.length >= 2) {
      const length = comp.ports[0].position.distanceTo(comp.ports[1].position);
      const min = Math.max(50, 2 * comp.parameters.outerDiameter);
      if (length < min - 0.5) {
        issues.push({
          code: 'SHORT_NIPPLE',
          severity: 'warning',
          title: `Caño corto: ${Math.round(length)} mm (mínimo ${Math.round(min)} mm)`,
          detail: `${name(comp)}: quedó más corto que dos diámetros. Cuesta soldarlo y alinearlo.`,
          componentIds: [comp.id]
        });
      }
      if (length > stock + 0.5) {
        issues.push({
          code: 'LONG_PIPE',
          severity: 'info',
          title: `Caño de ${(length / 1000).toFixed(2)} m, más largo que una tira`,
          detail: `Supera los ${stock / 1000} m de la tira comercial: lleva al menos una unión intermedia.`,
          componentIds: [comp.id]
        });
      }
    }
    if (comp.type === 'ELBOW' && comp.parameters.trimmedFrom) {
      issues.push({
        code: 'TRIMMED_ELBOW',
        severity: 'info',
        title: `Codo recortado a ${(comp.parameters.angle ?? 0).toFixed(1)}°`,
        detail: `Sale de un codo de ${comp.parameters.trimmedFrom}° cortado en taller.`,
        componentIds: [comp.id]
      });
    }
  }

  // Tramos que no están unidos entre sí
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const id of graph.components.keys()) {
    if (seen.has(id)) continue;
    const run = graph.connectedRun(id);
    run.forEach((other) => seen.add(other));
    groups.push(run);
  }
  if (groups.length > 1) {
    const smallest = [...groups].sort((x, y) => x.length - y.length)[0];
    issues.push({
      code: 'SEPARATE_RUNS',
      severity: 'info',
      title: `${groups.length} tramos sin unir entre sí`,
      detail: 'Está bien si son líneas distintas. Si tenían que ser una sola, falta una conexión.',
      componentIds: smallest
    });
  }

  for (const port of graph.getOpenPorts()) {
    const comp = graph.components.get(port.componentId);
    if (!comp) continue;
    issues.push({
      code: 'OPEN_PORT',
      severity: 'info',
      title: `Boca libre de ${port.nominalDiameter}" en ${name(comp)}`,
      detail: `Elevación de eje ${Math.round(port.position.z)} mm. Si es el final de la línea, va una tapa, una brida o un equipo.`,
      componentIds: [comp.id]
    });
  }

  // Válvulas con el cara a cara cambiado a mano: Plant las trae con el largo de su spec
  for (const comp of graph.components.values()) {
    const spec = comp.parameters.specFaceToFace;
    if (comp.type !== 'VALVE' || spec === undefined) continue;
    const now = comp.parameters.faceToFace ?? 0;
    issues.push({
      code: 'VALVE_LENGTH',
      severity: 'info',
      title: `${name(comp)} con otro cara a cara (${Math.round(now)} mm, la spec dice ${Math.round(spec)} mm)`,
      detail:
        'Es la medida de obra. Al importar el PCF, Plant pone la válvula de su spec con su largo y la unión puede quedar separada o encimada. Si la válvula real es otra, cargala en la spec de Plant.',
      componentIds: [comp.id]
    });
  }

  for (const mark of graph.looseSupports()) {
    issues.push({
      code: 'SUPPORT_LOOSE',
      severity: 'warning',
      title: `Soporte ${supportLabel(mark)} suelto`,
      detail: 'Su caño se borró, se acortó o se corrió. Tocá el aviso para llevarlo al caño más cercano o borrarlo.',
      componentIds: [],
      supportId: mark.id
    });
  }
  for (const mark of graph.liveSupports()) {
    const host = graph.supportHost(mark);
    if (!host || !supportFrame(mark, host).blocked) continue;
    issues.push({
      code: 'SUPPORT_BLOCKED',
      severity: 'warning',
      title: `Soporte ${supportLabel(mark)}: el caño no deja lugar`,
      detail: `Su punto de apoyo está fijo en EL ${Math.round(mark.pointZ!)} mm y el caño quedó a EL ${Math.round(mark.position.z)} mm de eje. Cambiá la elevación del apoyo o la del caño.`,
      componentIds: [host.id],
      supportId: mark.id
    });
  }

  if (options.equipment) {
    for (const port of graph.ports.values()) {
      const nc = port.nozzleConnection;
      if (!nc) continue;
      const eq = options.equipment.find((e) => e.id === nc.equipmentId || e.tag === nc.equipmentTag);
      const nozzle = eq?.nozzles.find((n) => n.id === nc.nozzleId || n.tag === nc.nozzleTag);
      if (!eq || !nozzle) {
        issues.push({
          code: 'NOZZLE_MISALIGNED',
          severity: 'warning',
          title: `Boquilla ${nc.equipmentTag} · ${nc.nozzleTag} no encontrada`,
          detail: 'El equipo o la boquilla conectados fueron eliminados. Revisá el extremo de la línea.',
          componentIds: [port.componentId]
        });
        continue;
      }
      const pose = nozzleWorldPose(eq, nozzle);
      const comp = graph.components.get(port.componentId);
      const gap = isFaceEnd(port) ? comp?.parameters.gasketThicknessMm ?? 0 : 0;
      const expectedPos = pose.position.clone().addScaledVector(pose.direction, gap);
      const dist = port.position.distanceTo(expectedPos);
      const dot = port.direction.dot(pose.direction);
      if (dist > 5 || dot > -0.985) {
        issues.push({
          code: 'NOZZLE_MISALIGNED',
          severity: 'warning',
          title: `Conexión desalineada con ${eq.tag} · ${nozzle.tag}`,
          detail: `La boca quedó a ${dist.toFixed(1)} mm de la cara de la boquilla (el equipo o la cañería se movieron).`,
          componentIds: [port.componentId]
        });
      }
    }
  }

  return issues.sort((x, y) => ORDER[x.severity] - ORDER[y.severity]);
}

/** Cantidad de avisos por gravedad */
export function countIssues(issues: ModelIssue[]): Record<IssueSeverity, number> {
  const out: Record<IssueSeverity, number> = { error: 0, warning: 0, info: 0 };
  for (const issue of issues) out[issue.severity]++;
  return out;
}
