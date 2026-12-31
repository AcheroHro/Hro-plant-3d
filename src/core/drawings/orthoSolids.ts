import { instrumentCylinders } from '../graph/instrumentShape';
import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { isFaceEnd } from '../graph/PipingGraph';
import { EquipmentRecord, nozzleWorldPose } from '../equipment/equipmentCatalog';
import { valveShapeOf, valveStemDirection } from '../../viewport/buildComponentMesh';
import { Component, Port } from '../../types/piping';
import { reducerShape } from './reducerShape';
import { getSteelProfile } from '../structure/steelProfiles';
import { StructuralElement, footingDimensions } from '../structure/structureCatalog';

/**
 * Cada pieza como un grupo de cuerpos convexos (cilindros, conos, cajas). Proyectando los puntos y
 * tomando su contorno sale el dibujo de la pieza desde cualquier lado, a escala.
 */

export interface Body {
  id: string;
  kind: 'pipe' | 'fitting' | 'equipment' | 'steel' | 'civil';
  solids: THREE.Vector3[][];
  /** Eje y radio de los caños, para dibujar la cara cortada */
  axis?: { a: THREE.Vector3; b: THREE.Vector3; r: number; cutA: boolean; cutB: boolean };
  /** Diámetro nominal en pulgadas (caños y accesorios) para modo mixto unifilar/doble línea */
  nominalDiameter?: number;
  /** Tipo de componente (para símbolos unifilares de brida/válvula) */
  compType?: Component['type'];
  /** Ejes para representación unifilar */
  singleLine?: THREE.Vector3[][];
}

/** Caja de corte; un lado sin límite va en ±Infinity */
export interface ClipBox {
  min: [number, number, number];
  max: [number, number, number];
}

/** Recorta un cuerpo convexo a la caja; null si queda afuera. Una batea mide 8 m: sin esto, un detalle se achica para mostrarla entera */
export function clipConvex(solid: THREE.Vector3[], box: ClipBox): THREE.Vector3[] | null {
  let pts = solid;
  for (let i = 0; i < 3; i++) {
    for (const [limit, sign] of [[box.min[i], 1], [box.max[i], -1]] as const) {
      if (!Number.isFinite(limit)) continue;
      const d = pts.map((p) => (p.getComponent(i) - limit) * sign);
      if (!d.some((x) => x > 1e-6)) return null;
      if (d.every((x) => x >= 0)) continue;
      const out = pts.filter((_, k) => d[k] >= 0);
      // Entre todos los pares de puntos sale el contorno del corte, y lo de adentro no molesta: el cuerpo es convexo
      pts.forEach((a, k) => pts.forEach((b, j) => d[k] > 0 && d[j] < 0 && out.push(a.clone().lerp(b, d[k] / (d[k] - d[j])))));
      pts = out;
    }
  }
  return pts;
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
    case 'INSTRUMENT': {
      if (!ps.length) break;
      const parts = instrumentCylinders(c, valveStemDirection(ps[0].direction.clone().negate(), c.parameters.stemAngle));
      if (parts.length) return parts.map((k) => cylinder(k.a, k.b, k.r));
      break;
    }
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

/** Ejes simplificados de una pieza para representación ortogonal unifilar */
function componentSingleLine(c: Component): THREE.Vector3[][] {
  const ps = c.ports;
  switch (c.type) {
    case 'ELBOW':
      if (ps.length >= 2) return [[ps[0].position, elbowVertex(c), ps[1].position]];
      break;
    case 'TEE':
    case 'CROSS':
      if (ps.length >= 3) {
        const ctr = ps[0].position.clone().lerp(ps[1].position, 0.5);
        return [[ps[0].position, ps[1].position], ...ps.slice(2).map((p) => [ctr, p.position])];
      }
      break;
    case 'OLET':
      if (ps.length && c.centerline.length) return [[c.centerline[0], ps[0].position]];
      break;
  }
  if (ps.length >= 2) return [[ps[0].position, ps[1].position]];
  if (c.centerline.length >= 2) return [c.centerline];
  if (ps.length === 1) return [[ps[0].position, ps[0].position.clone().addScaledVector(ps[0].direction, -odOf(c, ps[0]) * 0.6)]];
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
      if (cut) {
        out.push({
          id: c.id,
          kind: 'pipe',
          solids: [cylinder(cut.a, cut.b, r)],
          axis: { ...cut, r },
          nominalDiameter: c.parameters.nominalDiameter,
          compType: 'PIPE',
          singleLine: [[cut.a, cut.b]]
        });
      }
      continue;
    }
    const pts = c.ports.length ? c.ports.map((p) => p.position) : c.centerline;
    if (!pts.length) continue;
    const center = pts.reduce((n, v) => n.add(v), new THREE.Vector3()).divideScalar(pts.length);
    if (box && !inside(center, box)) continue;
    const solids = componentSolids(graph, c);
    if (solids.length) {
      out.push({
        id: c.id,
        kind: 'fitting',
        solids,
        nominalDiameter: c.parameters.nominalDiameter,
        compType: c.type,
        singleLine: componentSingleLine(c)
      });
    }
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
      if (h > 20) add('equipment', cylinder(v(0, 0, 0), v(0, 0, h), r * 0.94, r * 0.88));
      add('equipment', vessel(v(0, 0, h), v(0, 0, h + L), r));
      break;
    case 'process_column':
      if (h > 20) {
        add('equipment', cylinder(v(0, 0, 0), v(0, 0, h), r * 0.96, r * 0.9));
        add('equipment', cylinder(v(0, 0, 0), v(0, 0, 40), r * 1.04));
      }
      add('equipment', vessel(v(0, 0, h), v(0, 0, h + L), r));
      for (let zOff = 2000; zOff < L - 400; zOff += 2000) {
        add('equipment', cylinder(v(0, 0, h + zOff - 35), v(0, 0, h + zOff + 35), r + 120));
      }
      break;
    case 'filter_strainer': {
      const baseH = Math.min(120, h * 0.5 || 80);
      add('equipment', boxAt(0, 0, baseH / 2, eq.diameterMm * 1.25, eq.diameterMm * 1.25, baseH));
      const legH = Math.max(0, h - baseH);
      if (legH > 10) {
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            add('equipment', boxAt(sx * r * 0.65, sy * r * 0.65, baseH + legH / 2, 55, 55, legH));
          }
        }
      }
      add('equipment', vessel(v(0, 0, h), v(0, 0, h + L), r));
      add('equipment', cylinder(v(0, 0, h + L - 57.5), v(0, 0, h + L + 17.5), r * 1.15));
      break;
    }
    case 'horizontal_vessel': {
      const sh = Math.max(80, h - r * 0.45);
      for (const s of [-1, 1]) add('equipment', boxAt(s * L * 0.32, 0, sh / 2, 180, r * 1.65, sh));
      add('equipment', vessel(v(-L / 2, 0, h), v(L / 2, 0, h), r));
      break;
    }
    case 'heat_exchanger': {
      const sh = Math.max(80, h - r * 0.45);
      for (const s of [-1, 1]) add('equipment', boxAt(s * L * 0.3, 0, sh / 2, 190, r * 1.65, sh));
      add('equipment', vessel(v(-L / 2, 0, h), v(L / 2, 0, h), r));
      add('equipment', cylinder(v(L / 2 - 35, 0, h), v(L / 2 + 35, 0, h), r * 1.15));
      add('equipment', cylinder(v(L / 2 + 20, 0, h), v(L / 2 + 400, 0, h), r * 1.02));
      add('equipment', cylinder(v(L / 2 + 357.5, 0, h), v(L / 2 + 422.5, 0, h), r * 1.16));
      break;
    }
    case 'air_cooler': {
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          add('steel', boxAt(sx * (L / 2 - 180), sy * (r - 140), h / 2, 150, 150, h));
        }
        add('equipment', boxAt(sx * (L / 2 - 60), 0, h + 220, 200, eq.diameterMm * 0.96, 380));
      }
      add('equipment', boxAt(0, 0, h + 180, L - 280, eq.diameterMm, 360));
      const fanCount = L >= 3000 ? 2 : 1;
      const fanR = Math.min(eq.diameterMm * 0.4, (L - 600) / (fanCount * 2.2));
      for (let i = 0; i < fanCount; i++) {
        const fx = fanCount === 1 ? 0 : (i === 0 ? -1 : 1) * (L * 0.22);
        add('equipment', cylinder(v(fx, 0, h + 360), v(fx, 0, h + 600), fanR * 1.06, fanR));
      }
      break;
    }
    case 'rectangular_tank': {
      const H = Math.max(200, eq.heightMm ?? 1500);
      if (h > 10) add('equipment', boxAt(0, 0, h / 2, L + 120, eq.diameterMm + 120, h));
      add('equipment', boxAt(0, 0, h + H / 2, L, eq.diameterMm, H));
      add('equipment', boxAt(0, 0, h + H - 20, L + 80, eq.diameterMm + 80, 60));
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
    const neckLen = Math.max(40, n.projectionMm ?? 140);
    out.push({
      id: eq.id,
      kind: 'equipment',
      solids: [cylinder(position.clone().addScaledVector(direction, -neckLen), position, od / 2), cylinder(position.clone().addScaledVector(direction, -26), position, od * 0.88)]
    });
  }
  return out;
}

const NOZZLE_OD: Record<number, number> = { 1: 33.4, 1.5: 48.3, 2: 60.3, 3: 88.9, 4: 114.3, 6: 168.3, 8: 219.1, 10: 273.1, 12: 323.9 };

/** Estructuras metálicas (W/IPE/HEB/UPN), bases H°A° y sleepers con las mismas cotas que en el visor */
export function structureBodies(item: StructuralElement): Body[] {
  const m = new THREE.Matrix4()
    .makeRotationZ(THREE.MathUtils.degToRad(item.rotationDeg || 0))
    .setPosition(new THREE.Vector3(...item.position));
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const place = (pts: THREE.Vector3[]) => pts.map((p) => p.applyMatrix4(m));
  const boxAt = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) => {
    const pts: THREE.Vector3[] = [];
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) pts.push(v(cx + (x * sx) / 2, cy + (y * sy) / 2, cz + (z * sz) / 2));
    return pts;
  };
  const out: Body[] = [];
  const add = (...solids: THREE.Vector3[][]) => out.push({ id: item.id, kind: 'steel', solids: solids.map(place) });

  if (item.kind === 'column') {
    const prof = getSteelProfile(item.profileId);
    const H = Math.max(100, item.heightMm);
    const tf = Math.min(prof.depthMm * 0.4, prof.flangeThkMm);
    const tw = Math.min(prof.widthMm * 0.6, prof.webThkMm);
    // Perfil vertical: depthMm en X, widthMm en Y (alas y alma separadas para preservar espesores al enmascarar)
    add(boxAt(prof.depthMm / 2 - tf / 2, 0, H / 2, tf, prof.widthMm, H));
    add(boxAt(-prof.depthMm / 2 + tf / 2, 0, H / 2, tf, prof.widthMm, H));
    add(boxAt(0, prof.family === 'UPN' ? -prof.widthMm / 2 + tw / 2 : 0, H / 2, Math.max(4, prof.depthMm - 2 * tf), tw, H));
    if (item.hasBasePlate !== false) {
      add(boxAt(0, 0, 11, prof.depthMm + 160, prof.widthMm + 160, 22));
    }
  } else if (item.kind === 'beam') {
    const prof = getSteelProfile(item.profileId);
    const L = Math.max(20, item.lengthMm);
    const tf = Math.min(prof.depthMm * 0.4, prof.flangeThkMm);
    const tw = Math.min(prof.widthMm * 0.6, prof.webThkMm);
    // TOS en z = 0 local (alas y alma separadas para conservar líneas dobles del perfil)
    add(boxAt(0, 0, -tf / 2, L, prof.widthMm, tf));
    add(boxAt(0, 0, -prof.depthMm + tf / 2, L, prof.widthMm, tf));
    add(boxAt(0, prof.family === 'UPN' ? -prof.widthMm / 2 + tw / 2 : 0, -prof.depthMm / 2, L, tw, Math.max(4, prof.depthMm - 2 * tf)));
  } else if (item.kind === 'brace') {
    const prof = getSteelProfile(item.profileId);
    const span = Math.max(200, item.lengthMm);
    const H = Math.max(200, item.heightMm);
    const diagLen = Math.hypot(span, H);
    const ang = Math.atan2(H, span);
    const rotDiag = (sign: 1 | -1) => {
      const dm = new THREE.Matrix4().makeTranslation(0, 0, H / 2).multiply(new THREE.Matrix4().makeRotationY(sign === 1 ? -ang : ang));
      return boxAt(0, 0, 0, diagLen, prof.widthMm, prof.depthMm).map((p) => p.applyMatrix4(dm));
    };
    add(rotDiag(1));
    if (item.braceStyle !== 'single') add(rotDiag(-1));
  } else if (item.kind === 'footing') {
    const { slabH, pedH, pedL, pedW } = footingDimensions(item);
    add(boxAt(0, 0, -pedH / 2, pedL, pedW, pedH));
    add(boxAt(0, 0, -pedH - slabH / 2, item.lengthMm, item.widthMm, slabH));
  } else {
    const H = Math.max(100, item.heightMm);
    add(boxAt(0, 0, -H / 2, item.lengthMm, item.widthMm, H));
  }

  return out;
}
