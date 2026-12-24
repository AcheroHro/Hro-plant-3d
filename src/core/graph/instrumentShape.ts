import * as THREE from 'three';
import type { Component } from '../../types/piping';

/** Cilindro de la forma simplificada de un instrumento (mm, en coordenadas del modelo) */
export interface InstrumentCylinder {
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
  /** Cabezal o esfera: va en otro color */
  head?: boolean;
}

/** Fondo de la caja de un manómetro: la spec no lo trae */
const GAUGE_DEPTH = 45;

/**
 * Forma de un instrumento con las medidas de su spec, la misma para el 3D y los planos. `stem` es
 * hacia dónde mira el cabezal de uno en línea. Vacío si la pieza no trae medidas (importada de PCF).
 */
export function instrumentCylinders(c: Component, stem: THREE.Vector3): InstrumentCylinder[] {
  const vis = c.parameters.visual;
  const [p, q] = c.ports;
  if (c.type !== 'INSTRUMENT' || !vis?.instrument || !p) return [];
  const od = p.outerDiameter || c.parameters.outerDiameter;
  const flangeR = (vis.flangeOuterDiameter ?? 0) / 2;
  const flangeT = vis.flangeThickness ?? 0;

  if (q) {
    const axis = q.position.clone().sub(p.position);
    const span = axis.length();
    axis.normalize();
    const mid = p.position.clone().lerp(q.position, 0.5);
    const bodyR = (vis.hubDiameter ?? od * 1.3) / 2;
    const t = Math.min(flangeT, span * 0.3);
    const out: InstrumentCylinder[] = [{ a: p.position, b: q.position, r: od / 2 }];
    if (flangeR > od / 2 && t > 0) {
      out.push({ a: p.position, b: p.position.clone().addScaledVector(axis, t), r: flangeR }, { a: q.position.clone().addScaledVector(axis, -t), b: q.position, r: flangeR });
    }
    const half = Math.max(span / 2 - t * 1.6, span * 0.15);
    out.push({ a: mid.clone().addScaledVector(axis, -half), b: mid.clone().addScaledVector(axis, half), r: Math.max(bodyR, od * 0.6) });
    if (vis.instrument === 'meter') {
      const top = Math.max(vis.actuatorHeight ?? 0, bodyR + 60);
      const headFrom = Math.max(bodyR, top - 70);
      out.push({ a: mid.clone(), b: mid.clone().addScaledVector(stem, headFrom), r: 14 });
      out.push({ a: mid.clone().addScaledVector(stem, headFrom), b: mid.clone().addScaledVector(stem, top), r: 45, head: true });
    }
    return out;
  }

  // Una boca: vástago que sale de la línea y cabezal en la punta
  const dir = p.direction.clone().negate().normalize();
  const at = (mm: number) => p.position.clone().addScaledVector(dir, mm);
  const start = vis.bodyStart ?? 0;
  const end = vis.bodyEnd ?? 150;
  const headD = Math.min(vis.bodyDiameter ?? 120, end - start);
  const out: InstrumentCylinder[] = [];
  if (flangeR > 0 && flangeT > 0) out.push({ a: at(0), b: at(flangeT), r: flangeR });
  if (vis.instrument === 'gauge') {
    const center = at(end - headD / 2);
    // La esfera se lee de frente (desde el sur) o, en una boca horizontal, de costado
    const face = Math.abs(dir.z) > 0.9 ? new THREE.Vector3(0, -1, 0) : dir.clone().cross(new THREE.Vector3(0, 0, 1)).normalize();
    out.push({ a: at(start), b: center.clone(), r: od / 2 });
    out.push({ a: center.clone().addScaledVector(face, -GAUGE_DEPTH / 2), b: center.clone().addScaledVector(face, GAUGE_DEPTH / 2), r: headD / 2, head: true });
  } else {
    const headLen = Math.min(vis.headLength ?? headD, end - start);
    out.push({ a: at(start), b: at(end - headLen), r: od / 2 }, { a: at(end - headLen), b: at(end), r: headD / 2, head: true });
  }
  return out;
}
