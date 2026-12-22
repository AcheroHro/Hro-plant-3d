import * as THREE from 'three';
import type { Component, SupportMark } from '../../types/piping';
import { supportFrame } from '../graph/supportFrame';
import { shapeOf, supportDims } from './supportTypes';

/**
 * Cuerpos simples con los que se arma un soporte, en coordenadas del modelo (mm). Los usa el
 * visor 3D; al no depender de él sirven también para planos y materiales.
 */
export type SupportSolid =
  | { type: 'box'; center: THREE.Vector3; x: THREE.Vector3; y: THREE.Vector3; z: THREE.Vector3; size: [number, number, number] }
  | { type: 'rod'; from: THREE.Vector3; to: THREE.Vector3; radius: number }
  /** Tramo de anillo alrededor de `axis`, centrado en la dirección `mid` */
  | { type: 'ring'; center: THREE.Vector3; axis: THREE.Vector3; mid: THREE.Vector3; inner: number; outer: number; width: number; sweepDeg: number };

const MIN = 0.5;

export function supportSolids(mark: SupportMark, host: Component): SupportSolid[] {
  const f = supportFrame(mark, host);
  const { axis, away, origin, reachMm: reach } = f;
  const r = f.outerDiameter / 2;
  const d = supportDims(mark, f.outerDiameter);
  const t = d.thk;
  const out: SupportSolid[] = [];

  // Terna del soporte: `along` sigue al caño pero queda a escuadra con la pata
  let along = axis.clone().addScaledVector(away, -axis.dot(away));
  if (along.lengthSq() < 1e-4) {
    along = Math.abs(away.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    along.addScaledVector(away, -along.dot(away));
  }
  along.normalize();
  const side = new THREE.Vector3().crossVectors(away, along).normalize();
  // En un caño con pendiente la pared está un poco más lejos a plomo que a escuadra
  const wall = r / Math.max(0.5, Math.abs(axis.dot(along)));

  const at = (a: number, s: number, w: number) => origin.clone().addScaledVector(along, a).addScaledVector(side, s).addScaledVector(away, w);
  /** Caja entre dos distancias sobre la dirección de la pata */
  const box = (lenAlong: number, lenSide: number, w0: number, w1: number, a = 0, s = 0) => {
    if (w1 - w0 < MIN || lenAlong < MIN || lenSide < MIN) return;
    out.push({ type: 'box', center: at(a, s, (w0 + w1) / 2), x: along, y: side, z: away, size: [lenAlong, lenSide, w1 - w0] });
  };
  const bar = (radius: number, w0: number, w1: number, a = 0, s = 0) => {
    if (w1 - w0 >= MIN) out.push({ type: 'rod', from: at(a, s, w0), to: at(a, s, w1), radius });
  };
  const ring = (outer: number, width: number, sweepDeg: number, mid = away) =>
    out.push({ type: 'ring', center: origin.clone(), axis, mid, inner: r, outer, width, sweepDeg });
  const basePlate = (bolts = false) => {
    box(d.plate, d.plate, reach - t, reach);
    if (!bolts) return;
    const k = d.plate * 0.36;
    for (const a of [-k, k]) for (const s of [-k, k]) bar(Math.max(5, t * 0.8), reach - t * 2.6, reach, a, s);
  };
  /** Orejas abulonadas de una abrazadera, a los dos lados o arriba */
  const ears = (dir: 'side' | 'away', width: number) => {
    const len = Math.max(25, r * 0.45);
    for (const g of [-1, 1]) {
      if (dir === 'away') box(width, t, r, wall + len, 0, g * t * 1.2);
      else for (const s of [-1, 1]) box(width, len, g * t * 1.2 - t / 2, g * t * 1.2 + t / 2, 0, s * (r + len / 2));
    }
    const bolt = Math.max(5, t * 0.8);
    if (dir === 'away') {
      out.push({ type: 'rod', from: at(0, -t * 3, wall + len * 0.6), to: at(0, t * 3, wall + len * 0.6), radius: bolt });
    } else for (const s of [-1, 1]) bar(bolt, -t * 3, t * 3, 0, s * (r + len * 0.6));
  };

  switch (shapeOf(mark)) {
    case 'BASE':
      ring(r + t, Math.max(d.post, r), 120);
      box(d.post, d.post, wall, reach - t);
      basePlate();
      break;
    case 'SHOE':
      box(d.length, t, r * 0.85, reach - t);
      box(d.length, d.width, reach - t, reach);
      break;
    case 'DUMMY_LEG':
      bar(d.leg / 2, f.startMm, reach - t);
      basePlate();
      break;
    case 'STANCHION': {
      const nut = wall + (reach - wall) * 0.3;
      ring(r + t, Math.max(40, r), 140);
      bar(d.leg * 0.3, wall, nut + 5);
      bar(d.leg * 0.62, nut - t * 1.5, nut);
      bar(d.leg / 2, nut, reach - t);
      basePlate(true);
      break;
    }
    case 'GUIDE':
    case 'U_BOLT': {
      const guide = shapeOf(mark) === 'GUIDE';
      const half = guide ? r + d.gap + t : r + d.rod;
      const length = guide ? d.length : d.width;
      const foot = guide ? Math.max(25, d.height * 0.6) : d.rod * 1.5 + 10;
      // Chapa o perfil donde apoya el caño; si el punto de apoyo está más lejos, va un poste
      const top = Math.min(wall, reach - MIN);
      const under = Math.min(reach, top + t);
      box(length, (half + foot) * 2, top, under);
      if (reach - under > 5) {
        const post = Math.max(50, r);
        box(post, post, under, reach - t);
        box(post * 1.8, post * 1.8, reach - t, reach);
      }
      if (guide) {
        for (const s of [-1, 1]) {
          box(length, t, top - d.height, top, 0, s * (half - t / 2));
          box(length, foot, top - t, top, 0, s * (half + foot / 2));
        }
      } else {
        ring(r + d.rod, d.rod, 180, away.clone().negate());
        for (const s of [-1, 1]) {
          bar(d.rod / 2, 0, under + d.rod * 1.6, 0, s * (r + d.rod / 2));
          bar(d.rod, under, under + d.rod * 0.8, 0, s * (r + d.rod / 2));
        }
      }
      break;
    }
    case 'CLAMP':
      ring(r + t, d.band, 360);
      ears('side', d.band);
      box(d.post, d.post, wall + t, reach - t);
      basePlate();
      break;
    case 'ANCHOR':
      box(d.length, t, r * 0.85, reach - t);
      for (const a of [-1, 1]) box(t, Math.min(d.plate * 0.8, r * 1.7), r * 0.6, reach - t, (a * d.length) / 3);
      box(Math.max(d.plate, d.length * 1.2), d.plate, reach - t, reach);
      for (const a of [-1, 1]) for (const s of [-1, 1]) bar(Math.max(5, t * 0.8), reach - t * 2.6, reach, a * d.length * 0.5, s * d.plate * 0.38);
      break;
    case 'ROD_HANGER':
    case 'SPRING_HANGER': {
      ring(r + t, d.band, 360);
      ears('away', d.band);
      const from = wall + Math.max(25, r * 0.45) * 0.6;
      bar(d.rod / 2, from, reach);
      if (d.can) {
        // El resorte va en la parte de arriba y nunca ocupa más de lo que hay de varilla
        const height = Math.min(d.canHeight, (reach - from) * 0.6);
        const end = reach - (reach - from) * 0.12;
        bar(d.can / 2, end - height, end);
        bar(d.can * 0.3, end - height - Math.min(30, height * 0.12), end - height);
      }
      const w = Math.max(60, d.rod * 5);
      box(w, w, reach - t, reach);
      bar(d.rod, reach - t - d.rod, reach - t);
      break;
    }
  }
  return out;
}
