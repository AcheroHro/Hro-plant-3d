import * as THREE from 'three';
import type { PipingGraph } from '../core/graph/PipingGraph';
import type { Component } from '../types/piping';
import { AnyCamera, unitsPerPixelFor } from './cameraController';

export type ScreenHit =
  | { kind: 'component'; compId: string; point: THREE.Vector3; distPx: number; isFitting: boolean }
  | { kind: 'support'; supportId: string; point: THREE.Vector3; distPx: number; isFitting: true };

/** Segmentos de eje que representan una pieza para selección magnética y realce de escala */
export function componentSegments(comp: Component): [THREE.Vector3, THREE.Vector3][] {
  if (comp.type === 'PIPE' && comp.ports.length >= 2) {
    return [[comp.ports[0].position, comp.ports[1].position]];
  }
  if (comp.type === 'TEE' || comp.type === 'CROSS') {
    if (comp.ports.length >= 2) {
      const center = comp.ports[0].position.clone().lerp(comp.ports[1].position, 0.5);
      return comp.ports.map((p) => [center.clone(), p.position]);
    }
  }
  if (comp.centerline && comp.centerline.length >= 2) {
    const segs: [THREE.Vector3, THREE.Vector3][] = [];
    for (let i = 0; i + 1 < comp.centerline.length; i++) {
      segs.push([comp.centerline[i], comp.centerline[i + 1]]);
    }
    return segs;
  }
  if (comp.ports.length >= 2) {
    return [[comp.ports[0].position, comp.ports[1].position]];
  }
  if (comp.ports.length === 1) {
    return [[comp.ports[0].position, comp.ports[0].position]];
  }
  return [];
}

/**
 * Recorta el segmento [a, b] contra el plano cercano de la cámara en espacio de vista.
 * Evita la inversión NDC que ocurre cuando un extremo de un caño de 10 m queda detrás de la cámara.
 */
export function clipSegmentToNearPlane(
  a: THREE.Vector3,
  b: THREE.Vector3,
  camera: AnyCamera
): { a: THREE.Vector3; b: THREE.Vector3 } | null {
  camera.updateMatrixWorld();
  const inv = camera.matrixWorldInverse;
  const nearClip =
    camera instanceof THREE.PerspectiveCamera ? Math.max(5, camera.near) : Math.max(-100000, camera.near);

  const aView = a.clone().applyMatrix4(inv);
  const bView = b.clone().applyMatrix4(inv);

  if (camera instanceof THREE.OrthographicCamera) {
    // En ortográfica el frustum z ∈ [-far, -near] suele ser enorme; recortamos solo detrás de -near
    if (aView.z > -nearClip && bView.z > -nearClip) return null;
    if (aView.z <= -nearClip && bView.z <= -nearClip) return { a: a.clone(), b: b.clone() };
    const t = THREE.MathUtils.clamp((-nearClip - aView.z) / (bView.z - aView.z), 0, 1);
    const clip = a.clone().lerp(b, t);
    return aView.z > -nearClip ? { a: clip, b: b.clone() } : { a: a.clone(), b: clip };
  }

  const aBehind = aView.z > -nearClip;
  const bBehind = bView.z > -nearClip;
  if (aBehind && bBehind) return null;
  if (!aBehind && !bBehind) return { a: a.clone(), b: b.clone() };
  const t = THREE.MathUtils.clamp((-nearClip - aView.z) / (bView.z - aView.z), 0, 1);
  const clip = a.clone().lerp(b, t);
  return aBehind ? { a: clip, b: b.clone() } : { a: a.clone(), b: clip };
}

/** Proyecta un punto visible (ya delante del plano near) a píxeles de pantalla */
function toScreenPx(p: THREE.Vector3, camera: AnyCamera, viewW: number, viewH: number): { x: number; y: number; z: number } {
  const ndc = p.clone().project(camera);
  return {
    x: ((ndc.x + 1) / 2) * viewW,
    y: ((1 - ndc.y) / 2) * viewH,
    z: ndc.z
  };
}

/**
 * Busca la pieza o soporte más cercano en píxeles de pantalla dentro de `thresholdPx`.
 * Da prioridad a accesorios (codo, te, brida, válvula) y soportes frente a caños largos cerca de los vértices.
 */
export function findScreenComponentHit(
  graph: PipingGraph,
  camera: AnyCamera,
  screenX: number,
  screenY: number,
  viewW: number,
  viewH: number,
  opts?: {
    visibleIds?: Set<string> | null;
    inSection?: (p: THREE.Vector3) => boolean;
    thresholdPx?: number;
    allowSupports?: boolean;
  }
): ScreenHit | null {
  const thresholdPx = opts?.thresholdPx ?? 24;
  const visibleIds = opts?.visibleIds ?? null;
  const inSection = opts?.inSection;
  const allowSupports = opts?.allowSupports !== false;
  const isOrtho = camera instanceof THREE.OrthographicCamera;

  camera.updateMatrixWorld();
  let bestHit: ScreenHit | null = null;
  let bestScore = Infinity;

  const evalCandidate = (hit: ScreenHit, ndcZ: number) => {
    if (hit.distPx > thresholdPx) return;
    const priorityBonus = hit.isFitting ? 9 : 0;
    const score = hit.distPx - priorityBonus + ndcZ * 0.5;
    if (score < bestScore) {
      bestScore = score;
      bestHit = hit;
    }
  };

  if (allowSupports) {
    if (!visibleIds) {
      for (const mark of graph.looseSupports()) {
        if (inSection && !inSection(mark.position)) continue;
        const sp = toScreenPx(mark.position, camera, viewW, viewH);
        if (sp.z > 1) continue;
        const distPx = Math.max(0, Math.hypot(screenX - sp.x, screenY - sp.y) - 12);
        evalCandidate({ kind: 'support', supportId: mark.id, point: mark.position.clone(), distPx, isFitting: true }, sp.z);
      }
    }
    for (const mark of graph.liveSupports()) {
      const host = graph.supportHost(mark);
      if (!host || (visibleIds && !visibleIds.has(host.id))) continue;
      if (inSection && !inSection(mark.position)) continue;
      const clipped = clipSegmentToNearPlane(mark.position, mark.position, camera);
      if (!clipped) continue;
      const sp = toScreenPx(mark.position, camera, viewW, viewH);
      if (sp.z > 1) continue;
      const centerDistPx = Math.hypot(screenX - sp.x, screenY - sp.y);
      const radiusPx = ((host.parameters.outerDiameter || 60.3) * 0.65) / Math.max(1e-4, unitsPerPixelFor(camera, mark.position, viewH));
      const edgeDistPx = Math.max(0, centerDistPx - Math.min(radiusPx, 18));
      evalCandidate({ kind: 'support', supportId: mark.id, point: mark.position.clone(), distPx: edgeDistPx, isFitting: true }, sp.z);
    }
  }

  for (const comp of graph.components.values()) {
    if (visibleIds && !visibleIds.has(comp.id)) continue;
    const segs = componentSegments(comp);
    if (!segs.length) continue;

    const isFitting = comp.type !== 'PIPE';
    const radiusMm = (comp.parameters.outerDiameter || 60.3) * 0.5;

    let bestCompEdge = Infinity;
    let bestCompPoint: THREE.Vector3 | null = null;
    let bestCompZ = 1;

    for (const [rawA, rawB] of segs) {
      const clipped = clipSegmentToNearPlane(rawA, rawB, camera);
      if (!clipped) continue;
      const sa = toScreenPx(clipped.a, camera, viewW, viewH);
      const sb = toScreenPx(clipped.b, camera, viewW, viewH);
      const dx = sb.x - sa.x;
      const dy = sb.y - sa.y;
      const lenSq = dx * dx + dy * dy;
      const u = lenSq > 1e-4 ? THREE.MathUtils.clamp(((screenX - sa.x) * dx + (screenY - sa.y) * dy) / lenSq, 0, 1) : 0;
      const px = sa.x + dx * u;
      const py = sa.y + dy * u;
      const centerDistPx = Math.hypot(screenX - px, screenY - py);

      // Interpolación 3D con corrección de perspectiva para que el punto sobre un caño de 10 m sea exacto
      let w = u;
      if (!isOrtho) {
        const inv = camera.matrixWorldInverse;
        const za = Math.max(1e-3, -clipped.a.clone().applyMatrix4(inv).z);
        const zb = Math.max(1e-3, -clipped.b.clone().applyMatrix4(inv).z);
        const invZa = 1 / za;
        const invZb = 1 / zb;
        const denom = (1 - u) * invZa + u * invZb;
        if (denom > 1e-9) w = (u * invZb) / denom;
      }
      const pt = clipped.a.clone().lerp(clipped.b, w);
      if (inSection && !inSection(pt)) continue;

      const mmPerPx = unitsPerPixelFor(camera, pt, viewH);
      const radiusPx = Math.min(28, radiusMm / Math.max(1e-4, mmPerPx));
      const edgeDistPx = Math.max(0, centerDistPx - radiusPx);
      const ndcZ = sa.z + (sb.z - sa.z) * u;

      if (edgeDistPx < bestCompEdge) {
        bestCompEdge = edgeDistPx;
        bestCompPoint = pt;
        bestCompZ = ndcZ;
      }
    }

    if (bestCompPoint && bestCompEdge <= thresholdPx) {
      evalCandidate({ kind: 'component', compId: comp.id, point: bestCompPoint, distPx: bestCompEdge, isFitting }, bestCompZ);
    }
  }

  return bestHit;
}
