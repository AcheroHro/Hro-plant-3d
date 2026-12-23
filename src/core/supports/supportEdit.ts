import * as THREE from 'three';
import type { Component, SupportMark, SupportShape } from '../../types/piping';
import type { EquipmentRecord } from '../equipment/equipmentCatalog';
import { getSteelProfile } from '../structure/steelProfiles';
import { StructuralElement, footingDimensions } from '../structure/structureCatalog';
import type { PipingGraph } from '../graph/PipingGraph';
import { supportDimensions } from '../graph/supportDimensions';
import { minSupportReach, supportFrame } from '../graph/supportFrame';
import { shapeOf, SUPPORT_SHAPES } from './supportTypes';

/** Datos que se copian de un soporte a otro */
export type SupportTemplate = Pick<SupportMark, 'kind' | 'shape' | 'plantType' | 'dims' | 'heightMm' | 'rotationDeg' | 'pointZ'> & {
  shape: SupportShape;
  /** Diámetro exterior del caño del que se copió: para adaptar la altura a otro diámetro */
  outerDiameter?: number;
};

const TAG = /^(.*?)(\d+)$/;

/** Tag siguiente: sigue la numeración más alta del modelo (PS-107 → PS-108) */
export function nextSupportTag(graph: PipingGraph): string {
  let best: { prefix: string; n: number; width: number } | null = null;
  for (const s of graph.supports.values()) {
    const m = s.tag ? TAG.exec(s.tag) : null;
    if (m && (!best || Number(m[2]) > best.n)) best = { prefix: m[1], n: Number(m[2]), width: m[2].length };
  }
  return best ? `${best.prefix}${String(best.n + 1).padStart(best.width, '0')}` : 'PS-101';
}

/** Numera los que no tienen tag, sin tocar los demás. Devuelve cuántos numeró */
export function numberSupports(graph: PipingGraph): number {
  const pending = graph.liveSupports().filter((s) => !s.tag);
  for (const s of pending) s.tag = nextSupportTag(graph);
  return pending.length;
}

export function templateOf(graph: PipingGraph, mark: SupportMark): SupportTemplate {
  const host = graph.supportHost(mark);
  const frame = host ? supportFrame(mark, host) : null;
  return {
    kind: mark.kind,
    shape: shapeOf(mark),
    plantType: mark.plantType,
    dims: mark.dims ? { ...mark.dims } : undefined,
    heightMm: frame ? frame.reachMm : mark.heightMm,
    rotationDeg: mark.rotationDeg,
    pointZ: mark.pointZ,
    outerDiameter: frame?.outerDiameter
  };
}

/**
 * Pone un soporte con los datos de una plantilla y el tag que sigue. En un caño de otro diámetro
 * las medidas vuelven a las típicas y se mantiene la distancia de la pared al apoyo.
 */
export function placeSupport(graph: PipingGraph, host: Component, offsetMm: number, template: SupportTemplate): SupportMark {
  const mark = graph.addSupport(host.id, offsetMm, template.kind, template.shape);
  const od = supportFrame(mark, host).outerDiameter;
  const from = template.outerDiameter;
  const same = from === undefined || Math.abs(from - od) < 0.6;
  if (template.plantType) mark.plantType = template.plantType;
  if (same && template.dims) mark.dims = { ...template.dims };
  if (template.heightMm !== undefined) mark.heightMm = Math.round(same ? template.heightMm : template.heightMm + (od - from!) / 2);
  if (host.type === 'PIPE') mark.rotationDeg = template.rotationDeg;
  if (template.pointZ !== undefined) {
    mark.pointZ = template.pointZ;
    // Si el caño está más bajo que ese punto, el soporte copiado no lo puede usar
    const frame = supportFrame(mark, host);
    if (frame.blocked || !frame.plumb) mark.pointZ = undefined;
  }
  mark.tag = nextSupportTag(graph);
  return mark;
}

/** Distancia mínima de un soporte repetido al accesorio, soporte o boca donde termina el tramo */
const END_CLEARANCE = 50;

/** Repite un soporte cada `stepMm` hacia los dos lados, sin pasar accesorios ni otros soportes */
export function repeatSupport(graph: PipingGraph, mark: SupportMark, stepMm: number): SupportMark[] {
  if (!Number.isFinite(stepMm) || stepMm < 100) throw new Error('La separación tiene que ser de 100 mm o más.');
  const dims = supportDimensions(graph, mark);
  if (!dims) throw new Error('Solo se repiten los soportes puestos sobre un caño.');
  const spots: THREE.Vector3[] = [];
  for (const [side, sign] of [['back', -1], ['ahead', 1]] as const) {
    for (let d = stepMm; d <= dims[side].roomMm - END_CLEARANCE; d += stepMm) spots.push(mark.position.clone().addScaledVector(dims.axis, sign * d));
  }
  if (!spots.length) throw new Error(`No entra otro a ${Math.round(stepMm)} mm: el tramo recto termina antes.`);
  if (spots.length > 200) throw new Error(`Serían ${spots.length} soportes. Poné una separación más grande.`);
  const template = templateOf(graph, mark);
  // Numerados en orden a lo largo del caño
  spots.sort((a, b) => a.dot(dims.axis) - b.dot(dims.axis));
  return spots.flatMap((p) => {
    const host = graph.supportHost({ ...mark, position: p });
    if (host?.type !== 'PIPE') return [];
    return [placeSupport(graph, host, p.distanceTo(host.ports[0].position), template)];
  });
}

/** Fija el punto de apoyo a una elevación: desde ahí, si el caño se mueve, cambia la altura */
export function setSupportPoint(graph: PipingGraph, mark: SupportMark, z: number): void {
  const host = graph.supportHost(mark);
  if (!host) throw new Error('El soporte está suelto: primero llevalo a un caño.');
  const frame = supportFrame(mark, host);
  if (!frame.plumb) throw new Error('Este soporte apoya de costado: no tiene una elevación de apoyo.');
  const reach = (z - frame.origin.z) * Math.sign(frame.away.z);
  if (reach < minSupportReach(mark, frame.outerDiameter)) {
    throw new Error(`EL ${Math.round(z)} queda ${frame.away.z < 0 ? 'arriba de la base' : 'debajo del lomo'} del caño: no entra el soporte.`);
  }
  mark.pointZ = Math.round(z);
}

/** Suelta el punto de apoyo: queda la altura que tenía */
export function releaseSupportPoint(graph: PipingGraph, mark: SupportMark): void {
  const host = graph.supportHost(mark);
  if (host) mark.heightMm = Math.round(supportFrame(mark, host).reachMm);
  mark.pointZ = undefined;
}

const BEAM_HEIGHT = 180;

/**
 * Elevación de la viga de pipe rack más cercana en la dirección del soporte: la cara de arriba si
 * el caño apoya, la de abajo si cuelga. Solo cuentan los racks que el soporte tiene encima o debajo.
 * `offMm`: cuánto le falta al soporte, en planta, para quedar sobre una viga (0 si ya lo está).
 */
export function rackElevation(graph: PipingGraph, mark: SupportMark, equipment: EquipmentRecord[]): { z: number; tag: string; offMm: number } | null {
  const host = graph.supportHost(mark);
  if (!host) return null;
  const f = supportFrame(mark, host);
  if (!f.plumb) return null;
  const min = minSupportReach(mark, f.outerDiameter);
  let best: { z: number; tag: string; offMm: number; reach: number } | null = null;
  for (const eq of equipment) {
    if (eq.kind !== 'pipe_rack' || !eq.visible) continue;
    const local = f.origin.clone().sub(new THREE.Vector3(...eq.position)).applyAxisAngle(new THREE.Vector3(0, 0, 1), -THREE.MathUtils.degToRad(eq.rotationDeg || 0));
    if (Math.abs(local.x) > eq.lengthMm / 2 + 100 || Math.abs(local.y) > eq.diameterMm / 2 + 100) continue;
    // Vigas cruzadas en los tres pórticos y largueros a los costados (como se dibuja el rack)
    const toCross = Math.min(...[-1, 0, 1].map((k) => Math.abs(local.x - (k * eq.lengthMm) / 2))) - 70;
    const toStringer = Math.abs(Math.abs(local.y) - eq.diameterMm / 2) - 60;
    const offMm = Math.round(Math.max(0, Math.min(toCross, toStringer)));
    for (const level of eq.beamLevelsMm?.length ? eq.beamLevelsMm : [3000, 4200]) {
      const z = eq.position[2] + level - (f.away.z > 0 ? BEAM_HEIGHT : 0);
      const reach = (z - f.origin.z) * Math.sign(f.away.z);
      if (reach >= min - 0.5 && (!best || reach < best.reach)) best = { z, tag: eq.tag, offMm, reach };
    }
  }
  return best && { z: best.z, tag: best.tag, offMm: best.offMm };
}

export interface StructuralSupportTarget {
  z: number;
  tag: string;
  kindLabel: string;
  offMm: number;
}

/**
 * Busca la superficie estructural más cercana en la dirección del soporte:
 * - pipe rack (vía `rackElevation`)
 * - vigas metálicas (TOS si apoya hacia abajo, BOS = ala inferior si cuelga hacia arriba)
 * - durmientes (`sleeper`) y bases/pedestales (`footing`) si apoya hacia abajo
 */
export function findStructuralSupportTarget(
  graph: PipingGraph,
  mark: SupportMark,
  equipment: EquipmentRecord[],
  structures: StructuralElement[] = []
): StructuralSupportTarget | null {
  const host = graph.supportHost(mark);
  if (!host) return null;
  const f = supportFrame(mark, host);
  if (!f.plumb) return null;
  const min = minSupportReach(mark, f.outerDiameter);
  const candidates: Array<StructuralSupportTarget & { reach: number }> = [];

  const rack = rackElevation(graph, mark, equipment);
  if (rack) {
    const reach = (rack.z - f.origin.z) * Math.sign(f.away.z);
    if (reach >= min - 0.5) candidates.push({ ...rack, kindLabel: 'pipe rack', reach });
  }

  for (const s of structures) {
    if (!s.visible) continue;
    const local = f.origin
      .clone()
      .sub(new THREE.Vector3(s.position[0], s.position[1], s.position[2]))
      .applyAxisAngle(new THREE.Vector3(0, 0, 1), -THREE.MathUtils.degToRad(s.rotationDeg || 0));

    if (s.kind === 'beam') {
      const prof = getSteelProfile(s.profileId);
      if (Math.abs(local.x) > s.lengthMm / 2 + 120 || Math.abs(local.y) > prof.widthMm / 2 + 650) continue;
      const offMm = Math.round(
        Math.max(0, Math.abs(local.y) - prof.widthMm / 2 - 25, Math.abs(local.x) - s.lengthMm / 2)
      );
      const z = f.away.z < 0 ? s.position[2] : s.position[2] - prof.depthMm;
      const reach = (z - f.origin.z) * Math.sign(f.away.z);
      if (reach >= min - 0.5) {
        candidates.push({ z, tag: s.tag, kindLabel: `viga ${prof.label}`, offMm, reach });
      }
    } else if ((s.kind === 'sleeper' || s.kind === 'footing') && f.away.z < 0) {
      let halfL = s.lengthMm / 2;
      let halfW = s.widthMm / 2;
      if (s.kind === 'footing') {
        if (Math.abs(local.x) > s.lengthMm / 2 + 200 || Math.abs(local.y) > s.widthMm / 2 + 200) continue;
        const { pedL, pedW } = footingDimensions(s);
        halfL = pedL / 2;
        halfW = pedW / 2;
      }
      const offMm = Math.round(Math.max(0, Math.abs(local.x) - halfL, Math.abs(local.y) - halfW));
      if (offMm > 600) continue;
      const z = s.position[2];
      const reach = f.origin.z - z;
      if (reach >= min - 0.5) {
        candidates.push({
          z,
          tag: s.tag,
          kindLabel: s.kind === 'sleeper' ? 'sleeper H°A°' : 'base H°A°',
          offMm,
          reach
        });
      }
    }
  }

  if (!candidates.length) return null;
  const direct = candidates.filter((c) => c.offMm <= 80).sort((a, b) => a.reach - b.reach);
  const best = direct.length ? direct[0] : candidates.sort((a, b) => a.reach + a.offMm * 2 - (b.reach + b.offMm * 2))[0];
  return { z: best.z, tag: best.tag, kindLabel: best.kindLabel, offMm: best.offMm };
}

/** Auto-ajusta todos los soportes verticales que queden directamente sobre/bajo acero u hormigón */
export function autoSnapSupportsToStructure(
  graph: PipingGraph,
  equipment: EquipmentRecord[],
  structures: StructuralElement[],
  maxPlanOffsetMm = 80
): number {
  let snapped = 0;
  for (const mark of graph.liveSupports()) {
    const target = findStructuralSupportTarget(graph, mark, equipment, structures);
    if (!target || target.offMm > maxPlanOffsetMm) continue;
    try {
      setSupportPoint(graph, mark, target.z);
      snapped++;
    } catch {
      // No cabe el soporte a esa cota: se deja como estaba
    }
  }
  return snapped;
}

/** Lleva un soporte suelto al caño más cercano, a lo sumo a `maxMm`. Devuelve cuánto se corrió, o null */
export function reattachSupport(graph: PipingGraph, mark: SupportMark, maxMm = 2000): number | null {
  let best: { p: THREE.Vector3; d: number; host: Component } | null = null;
  for (const c of graph.components.values()) {
    if (c.type !== 'PIPE' || c.ports.length < 2) continue;
    const p = new THREE.Line3(c.ports[0].position, c.ports[1].position).closestPointToPoint(mark.position, true, new THREE.Vector3());
    const d = p.distanceTo(mark.position);
    if (d <= maxMm && (!best || d < best.d)) best = { p, d, host: c };
  }
  if (!best) return null;
  mark.position.copy(best.p);
  mark.nominalDiameter = best.host.ports[0].nominalDiameter || mark.nominalDiameter;
  return best.d;
}

export const shapeName = (mark: SupportMark) => SUPPORT_SHAPES[shapeOf(mark)].name;
