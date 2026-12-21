import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { isFaceEnd } from '../graph/PipingGraph';
import { EquipmentRecord, nozzleWorldPose } from '../equipment/equipmentCatalog';
import { valveShapeOf, valveStemDirection } from '../../viewport/buildComponentMesh';
import { Component, Port } from '../../types/piping';
import { reducerShape } from './reducerShape';

/**
 * Cada pieza como un grupo de cuerpos convexos (cilindros, conos, cajas). Proyectando los puntos y
 * tomando su contorno sale el dibujo de la pieza desde cualquier lado, a escala.
 */

export interface Body {
  id: string;
  kind: 'pipe' | 'fitting' | 'equipment' | 'steel';
  solids: THREE.Vector3[][];
  /** Eje y radio de los caños, para dibujar la cara cortada */
  axis?: { a: THREE.Vector3; b: THREE.Vector3; r: number; cutA: boolean; cutB: boolean };
}

/** Caja de corte; un lado sin límite va en ±Infinity */
export interface ClipBox {
  min: [number, number, number];
  max: [number, number, number];
}

const SIDES = 20;

export function ring(c: THREE.Vector3, axis: THREE.Vector3, r: number): THREE.Vector3[] {
  const ref = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(axis, ref).normalize();
  const w = new THREE.Vector3().crossVectors(axis, u).normalize();
  return Array.from({ length: SIDES }, (_, i) => {
    const t = (i / SIDES) * Math.PI * 2;
    return c.clone().addScaledVector(u, Math.cos(t) * r).addScaledVector(w, Math.sin(t) * r);
  });
}

export function cylinder(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb = ra): THREE.Vector3[] {
  const axis = b.clone().sub(a);
  if (axis.lengthSq() < 1e-9) return ring(a, new THREE.Vector3(0, 0, 1), ra);
  axis.normalize();
  return [...ring(a, axis, ra), ...ring(b, axis, rb)];
}

/** Codo: arco exacto entre las dos bocas, tangente a sus ejes */
function elbowSolids(c: Component): THREE.Vector3[][] {
  const [p, q] = c.ports;
  const r = (p.outerDiameter || c.parameters.outerDiameter) / 2;
  const vertex = elbowVertex(c);
  const inDir = p.direction.clone().negate();
  const turn = inDir.angleTo(q.direction);
  const w = Math.cos(turn / 2);
  const at = (t: number) => {
    const k0 = (1 - t) * (1 - t);
    const k1 = 2 * t * (1 - t) * w;
    const k2 = t * t;
    return p.position
      .clone()
      .multiplyScalar(k0)
      .addScaledVector(vertex, k1)
      .addScaledVector(q.position, k2)
      .divideScalar(k0 + k1 + k2);
  };
  const N = 10;
  return Array.from({ length: N }, (_, i) => cylinder(at(i / N), at((i + 1) / N), r));
}

/** Cruce de los ejes de las dos bocas: desde ahí se acota un codo */
export function elbowVertex(c: Component): THREE.Vector3 {
  const [p, q] = c.ports;
  const d1 = p.direction.clone().negate().normalize();
  const d2 = q.direction.clone().negate().normalize();
  const w0 = p.position.clone().sub(q.position);
  const b = d1.dot(d2);
  const den = 1 - b * b;
  if (den < 1e-6) return p.position.clone().lerp(q.position, 0.5);
  const s = (b * d2.dot(w0) - d1.dot(w0)) / den;
  return p.position.clone().addScaledVector(d1, s);
}

const odOf = (c: Component, p?: Port) => p?.outerDiameter || c.parameters.outerDiameter;

function flangeSolids(c: Component): THREE.Vector3[][] {
  const vis = c.parameters.visual;
  const od = c.parameters.outerDiameter;
  const R = (vis?.flangeOuterDiameter ?? od * 2) / 2;
  if (c.ports.length === 1) {
    const f = c.ports[0];
    const t = Math.max(2, vis?.flangeThickness ?? c.parameters.faceToFace ?? 20);
    return [cylinder(f.position, f.position.clone().addScaledVector(f.direction, -t), R)];
  }
  const face = c.ports.find((p) => isFaceEnd(p)) ?? c.ports[1];
  const pipe = c.ports.find((p) => p !== face)!;
  const dir = face.direction.clone().normalize();
  const span = Math.max(1, face.position.distanceTo(pipe.position));
  const t = Math.max(3, vis?.flangeThickness ?? span * 0.35);
  const back = face.position.clone().addScaledVector(dir, -t);
  const solids = [cylinder(face.position, back, R)];
  const hub = Math.min(R * 0.95, (vis?.hubDiameter ?? od * 1.3) / 2);
  if (span > t + 1) solids.push(cylinder(back, pipe.position, hub, odOf(c, pipe) / 2));
  return solids;
}

function valveSolids(c: Component): THREE.Vector3[][] {
  const [p, q] = c.ports;
  const od = odOf(c, p);
  const axis = q.position.clone().sub(p.position);
  const span = axis.length();
  if (span < 1) return [cylinder(p.position, p.position.clone().add(new THREE.Vector3(0, 0, 1)), od / 2)];
  axis.normalize();
  const shape = valveShapeOf(c);
  const mid = p.position.clone().lerp(q.position, 0.5);
  const solids: THREE.Vector3[][] = [];
  if (shape.ends === 'wafer') {
    solids.push(cylinder(p.position, q.position, (shape.flangeDiameter ?? od * 1.7) / 2));
  } else {
    // Dos conos y el cuerpo en el medio: se reconoce como válvula en cualquier vista
    solids.push(cylinder(p.position, mid, od * 0.6, od * 0.45), cylinder(mid, q.position, od * 0.45, od * 0.6));
    solids.push(cylinder(mid.clone().addScaledVector(axis, -span * 0.17), mid.clone().addScaledVector(axis, span * 0.17), od * 0.72));
    if (shape.ends === 'flanged') {
      const t = Math.min(shape.flangeThickness ?? 25, span * 0.2);
      const R = (shape.flangeDiameter ?? od * 2) / 2;
      solids.push(cylinder(p.position, p.position.clone().addScaledVector(axis, t), R), cylinder(q.position, q.position.clone().addScaledVector(axis, -t), R));
    }
  }
  if (shape.actuator !== 'none') {
    const stem = valveStemDirection(axis, c.parameters.stemAngle);
    const h = shape.actuatorHeight && shape.actuatorHeight > od * 0.8 ? shape.actuatorHeight : od * 2.4;
    const top = mid.clone().addScaledVector(stem, h);
    solids.push(cylinder(mid, top, od * 0.14));
    if (shape.kind === 'ball' && (!shape.actuator || shape.actuator === 'lever')) {
      const lever = shape.leverLength && shape.leverLength > od ? shape.leverLength : od * 3;
      solids.push(cylinder(top, top.clone().addScaledVector(axis, lever), od * 0.1));
    } else {
      const R = (shape.wheelDiameter && shape.wheelDiameter > od * 0.6 ? shape.wheelDiameter : od * 1.8) / 2;
      solids.push(cylinder(top, top.clone().addScaledVector(stem, od * 0.18), R));
    }
  }
  return solids;
}

function componentSolids(graph: PipingGraph, c: Component): THREE.Vector3[][] {
  const ps = c.ports;
  switch (c.type) {
    case 'ELBOW':
      if (ps.length >= 2) return elbowSolids(c);
      break;
    case 'TEE':
    case 'CROSS':
      if (ps.length >= 3) {
        const center = ps[0].position.clone().lerp(ps[1].position, 0.5);
        return [cylinder(ps[0].position, ps[1].position, odOf(c, ps[0]) / 2), ...ps.slice(2).map((p) => cylinder(center, p.position, odOf(c, p) / 2))];
      }
      break;
    case 'OLET':
      if (ps.length && c.centerline.length) {
        const r = odOf(c, ps[0]) / 2;
        return [cylinder(c.centerline[0], ps[0].position, c.parameters.stubIn ? r : r * 1.35, r)];
      }
      break;
    case 'FLANGE':
      if (ps.length) return flangeSolids(c);
      break;
    case 'VALVE':
      if (ps.length >= 2) return valveSolids(c);
      break;
    case 'REDUCER': {
      // Las dos caras van a escuadra con el caño, también en la excéntrica
      const shape = reducerShape(graph, c);
      if (shape) return [[...ring(ps[0].position, shape.axis, odOf(c, ps[0]) / 2), ...ring(ps[1].position, shape.axis, odOf(c, ps[1]) / 2)]];
      break;
    }
  }
  if (ps.length >= 2) return [cylinder(ps[0].position, ps[1].position, odOf(c, ps[0]) / 2, odOf(c, ps[1]) / 2)];
  const line = c.centerline;
  if (line.length >= 2) return line.slice(1).map((v, i) => cylinder(line[i], v, c.parameters.outerDiameter / 2));
  if (ps.length === 1) {
    const r = odOf(c, ps[0]) / 2;
    return [cylinder(ps[0].position, ps[0].position.clone().addScaledVector(ps[0].direction, -r * 1.2), r, r * 0.8)];
  }
  return [];
}

/** Recorta el segmento a la caja; null si queda afuera */
export function clipSegment(a: THREE.Vector3, b: THREE.Vector3, box: ClipBox): { a: THREE.Vector3; b: THREE.Vector3; cutA: boolean; cutB: boolean } | null {
  let t0 = 0;
  let t1 = 1;
  const d = b.clone().sub(a);
  for (let i = 0; i < 3; i++) {
    const p = a.getComponent(i);
    const v = d.getComponent(i);
    if (Math.abs(v) < 1e-9) {
      if (p < box.min[i] || p > box.max[i]) return null;
      continue;
    }
    const lo = (box.min[i] - p) / v;
    const hi = (box.max[i] - p) / v;
    t0 = Math.max(t0, Math.min(lo, hi));
    t1 = Math.min(t1, Math.max(lo, hi));
  }
  if (t0 >= t1) return null;
  return { a: a.clone().addScaledVector(d, t0), b: a.clone().addScaledVector(d, t1), cutA: t0 > 1e-9, cutB: t1 < 1 - 1e-9 };
}

const inside = (p: THREE.Vector3, box: ClipBox) => [0, 1, 2].every((i) => p.getComponent(i) >= box.min[i] - 1e-6 && p.getComponent(i) <= box.max[i] + 1e-6);

/** Las piezas del modelo; con caja, los caños se cortan y los accesorios entran si su centro está adentro */
export function pipingBodies(graph: PipingGraph, ids: ReadonlySet<string> | null, box: ClipBox | null): Body[] {
  const out: Body[] = [];
  for (const c of graph.components.values()) {
    if (ids && !ids.has(c.id)) continue;
    if (c.type === 'PIPE' && c.ports.length >= 2) {
      const [p, q] = c.ports;
      const r = c.parameters.outerDiameter / 2;
      const cut = box ? clipSegment(p.position, q.position, box) : { a: p.position, b: q.position, cutA: false, cutB: false };
      if (cut) out.push({ id: c.id, kind: 'pipe', solids: [cylinder(cut.a, cut.b, r)], axis: { ...cut, r } });
      continue;
    }
    const pts = c.ports.length ? c.ports.map((p) => p.position) : c.centerline;
    if (!pts.length) continue;
    const center = pts.reduce((n, v) => n.add(v), new THREE.Vector3()).divideScalar(pts.length);
    if (box && !inside(center, box)) continue;
    const solids = componentSolids(graph, c);
    if (solids.length) out.push({ id: c.id, kind: 'fitting', solids });
  }
  return out;
}

/** Equipos y estructuras, con las mismas medidas que en el visor (viewport/equipmentMesh.ts) */
export function equipmentBodies(eq: EquipmentRecord): Body[] {
  const m = new THREE.Matrix4()
    .makeRotationZ(THREE.MathUtils.degToRad(eq.rotationDeg || 0))
    .setPosition(new THREE.Vector3(...eq.position));
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const place = (pts: THREE.Vector3[]) => pts.map((p) => p.applyMatrix4(m));
  const boxAt = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) => {
    const pts: THREE.Vector3[] = [];
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) pts.push(v(cx + (x * sx) / 2, cy + (y * sy) / 2, cz + (z * sz) / 2));
    return pts;
  };
  /** Cuerpo cilíndrico con cabezales achatados */
  const vessel = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const axis = b.clone().sub(a).normalize();
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= 4; k++) {
      const t = ((k / 4) * Math.PI) / 2;
      const bulge = Math.sin(t) * r * 0.35;
      const rr = Math.max(0.01, Math.cos(t) * r);
      pts.push(...ring(a.clone().addScaledVector(axis, -bulge), axis, rr), ...ring(b.clone().addScaledVector(axis, bulge), axis, rr));
    }
    return pts;
  };
  const r = eq.diameterMm / 2;
  const h = eq.elevationMm;
  const L = eq.lengthMm;
  const out: Body[] = [];
  const add = (kind: Body['kind'], ...solids: THREE.Vector3[][]) => out.push({ id: eq.id, kind, solids: solids.map(place) });
  switch (eq.kind) {
    case 'vertical_tank':
      add('equipment', cylinder(v(0, 0, 0), v(0, 0, h), r * 0.94, r * 0.88));
      add('equipment', vessel(v(0, 0, h), v(0, 0, h + L), r));
      break;
    case 'horizontal_vessel': {
      const sh = h - r * 0.45;
      for (const s of [-1, 1]) add('equipment', boxAt(s * L * 0.32, 0, sh / 2, 180, r * 1.65, sh));
      add('equipment', vessel(v(-L / 2, 0, h), v(L / 2, 0, h), r));
      break;
    }
    case 'centrifugal_pump':
      add('equipment', boxAt(0, 0, 60, L, 520, 120));
      add('equipment', cylinder(v(20, 0, h), v(200, 0, h), 55));
      add('equipment', cylinder(v(-460, 0, h), v(20, 0, h), 165));
      add('equipment', cylinder(v(245, 0, h), v(435, 0, h), r));
      break;
    case 'pipe_rack': {
      const levels = eq.beamLevelsMm?.length ? eq.beamLevelsMm : [3000, 4200];
      for (const bx of [-L / 2, 0, L / 2]) {
        for (const s of [-1, 1]) {
          add('steel', boxAt(bx, s * r, 12, 272, 272, 24));
          add('steel', boxAt(bx, s * r, h / 2, 160, 160, h));
        }
        for (const z of levels) add('steel', boxAt(bx, 0, z - 90, 140, eq.diameterMm + 160, 180));
      }
      for (const z of levels) for (const s of [-1, 1]) add('steel', boxAt(0, s * r, z - 90, L, 119, 153));
      break;
    }
  }
  for (const n of eq.nozzles) {
    const { position, direction } = nozzleWorldPose(eq, n);
    const od = NOZZLE_OD[n.nominalDiameter] ?? Math.max(25, n.nominalDiameter * 27);
    out.push({
      id: eq.id,
      kind: 'equipment',
      solids: [cylinder(position.clone().addScaledVector(direction, -140), position, od / 2), cylinder(position.clone().addScaledVector(direction, -26), position, od * 0.88)]
    });
  }
  return out;
}

const NOZZLE_OD: Record<number, number> = { 1: 33.4, 1.5: 48.3, 2: 60.3, 3: 88.9, 4: 114.3, 6: 168.3, 8: 219.1, 10: 273.1, 12: 323.9 };
