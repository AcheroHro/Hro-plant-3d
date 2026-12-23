import * as THREE from 'three';
import { createEquipmentFromPreset, EquipmentKind, EquipmentRecord } from '../equipment/equipmentCatalog';
import { getSteelProfile } from '../structure/steelProfiles';
import { footingDimensions, StructuralElement } from '../structure/structureCatalog';
import { PipingGraph } from '../graph/PipingGraph';
import { distanceBetweenSegments } from '../../viewport/collision/collisionDetector';

type Triple = [number, number, number];

/** Cuerpo simple de un equipo o estructura, en sus coordenadas locales (mm) */
type Solid =
  | { kind: 'cylinder'; axis: 'x' | 'z'; center: Triple; radius: number; half: number }
  | { kind: 'ellipsoid'; center: Triple; semi: Triple }
  | { kind: 'box'; center: Triple; half: Triple }
  | { kind: 'bar'; a: THREE.Vector3; b: THREE.Vector3; radius: number };

/** Contacto admitido, en mm: un caño apoyado justo sobre una viga no es un choque */
const CONTACT_MM = 2;

const box = (center: Triple, half: Triple): Solid => ({ kind: 'box', center, half });

/** Cuerpos que ocupa un equipo. Son las mismas medidas con que se dibuja en `equipmentMesh` */
export function equipmentSolids(eq: EquipmentRecord): Solid[] {
  const r = eq.diameterMm / 2;
  const h = eq.elevationMm;
  const L = eq.lengthMm;
  const halfL = L / 2;
  const saddles = (at: number, halfX: number) => {
    const saddleH = Math.max(80, h - r * 0.45);
    return [-1, 1].map((s) => box([s * L * at, 0, saddleH / 2], [halfX, r * 0.825, saddleH / 2]));
  };

  switch (eq.kind) {
    case 'vertical_tank':
    case 'process_column':
    case 'filter_strainer': {
      const shell: Solid[] = [
        { kind: 'cylinder', axis: 'z', center: [0, 0, h + halfL], radius: r, half: halfL },
        { kind: 'ellipsoid', center: [0, 0, h + L], semi: [r, r, r * 0.35] },
        { kind: 'ellipsoid', center: [0, 0, h], semi: [r, r, r * 0.35] }
      ];
      if (eq.kind === 'filter_strainer') {
        // La placa base no cuenta: el drenaje del fondo la atraviesa
        for (const x of [-1, 1]) for (const y of [-1, 1]) shell.push(box([x * r * 0.65, y * r * 0.65, h / 2], [27.5, 27.5, h / 2]));
      } else if (h > 20) {
        shell.push({ kind: 'cylinder', axis: 'z', center: [0, 0, h / 2], radius: r * 0.94, half: h / 2 });
      }
      return shell;
    }
    case 'horizontal_vessel':
      return [
        { kind: 'cylinder', axis: 'x', center: [0, 0, h], radius: r, half: halfL },
        ...[-1, 1].map((s): Solid => ({ kind: 'ellipsoid', center: [s * halfL, 0, h], semi: [r * 0.35, r, r] })),
        ...saddles(0.32, 90)
      ];
    case 'heat_exchanger':
      return [
        { kind: 'cylinder', axis: 'x', center: [0, 0, h], radius: r, half: halfL },
        { kind: 'ellipsoid', center: [-halfL, 0, h], semi: [r * 0.35, r, r] },
        { kind: 'cylinder', axis: 'x', center: [halfL + 211, 0, h], radius: r * 1.02, half: 211 },
        ...saddles(0.3, 95)
      ];
    case 'air_cooler': {
      const solids = [box([0, 0, h + 180], [halfL, r, 180])];
      for (const x of [-1, 1]) for (const y of [-1, 1]) solids.push(box([x * (halfL - 180), y * (r - 140), h / 2], [75, 75, h / 2]));
      return solids;
    }
    case 'rectangular_tank': {
      const H = Math.max(200, eq.heightMm ?? 1500);
      const solids = [box([0, 0, h + H / 2], [halfL, r, H / 2])];
      if (h > 10) solids.push(box([0, 0, h / 2], [halfL + 60, r + 60, h / 2]));
      return solids;
    }
    case 'pipe_rack': {
      const levels = eq.beamLevelsMm?.length ? eq.beamLevelsMm : [3000, 4200];
      const solids: Solid[] = [];
      for (const x of [-halfL, 0, halfL]) {
        for (const s of [-1, 1]) solids.push(box([x, s * r, h / 2], [80, 80, h / 2]));
        for (const level of levels) solids.push(box([x, 0, level - 90], [70, r + 80, 90]));
      }
      for (const level of levels) for (const s of [-1, 1]) solids.push(box([0, s * r, level - 90], [halfL, 59.5, 76.5]));
      return solids;
    }
    default:
      return [
        box([0, 0, 60], [halfL, 260, 60]),
        { kind: 'cylinder', axis: 'x', center: [-220, 0, h], radius: 165, half: 240 },
        { kind: 'cylinder', axis: 'x', center: [110, 0, h], radius: 55, half: 90 },
        { kind: 'cylinder', axis: 'x', center: [340, 0, h], radius: r, half: 95 }
      ];
  }
}

/** Cuerpos que ocupa una estructura. Son las mismas medidas con que se dibuja en `structureMesh` */
export function structureSolids(item: StructuralElement): Solid[] {
  const prof = getSteelProfile(item.profileId);
  const halfL = item.lengthMm / 2;
  const halfW = item.widthMm / 2;
  if (item.kind === 'column') {
    const half = Math.max(100, item.heightMm) / 2;
    return [box([0, 0, half], [prof.depthMm / 2, prof.widthMm / 2, half])];
  }
  if (item.kind === 'beam') return [box([0, 0, -prof.depthMm / 2], [halfL, prof.widthMm / 2, prof.depthMm / 2])];
  if (item.kind === 'brace') {
    const H = Math.max(200, item.heightMm);
    const bar = (s: number): Solid => ({
      kind: 'bar',
      a: new THREE.Vector3(-s * halfL, 0, 0),
      b: new THREE.Vector3(s * halfL, 0, H),
      radius: prof.widthMm / 2
    });
    return item.braceStyle === 'single' ? [bar(1)] : [bar(1), bar(-1)];
  }
  if (item.kind === 'footing') {
    const { slabH, pedH, pedL, pedW } = footingDimensions(item);
    return [box([0, 0, -pedH / 2], [pedL / 2, pedW / 2, pedH / 2]), box([0, 0, -pedH - slabH / 2], [halfL, halfW, slabH / 2])];
  }
  const H = Math.max(100, item.heightMm);
  return [box([0, 0, -H / 2], [halfL, halfW, H / 2])];
}

/** Recorta el intervalo [t0, t1] del segmento a+t·d a la franja |coordenada| < half; null si queda afuera */
function clip(a: number, d: number, half: number, t0: number, t1: number): [number, number] | null {
  if (Math.abs(d) < 1e-9) return Math.abs(a) < half ? [t0, t1] : null;
  const p = (-half - a) / d;
  const q = (half - a) / d;
  const lo = Math.max(t0, Math.min(p, q));
  const hi = Math.min(t1, Math.max(p, q));
  return lo <= hi ? [lo, hi] : null;
}

/** Si el segmento A-B, engordado `grow` mm, toca el cuerpo */
function segmentHits(solid: Solid, a: THREE.Vector3, b: THREE.Vector3, grow: number): boolean {
  if (solid.kind === 'bar') return distanceBetweenSegments(a, b, solid.a, solid.b) < solid.radius + grow;
  const c = solid.center;
  const o = [a.x - c[0], a.y - c[1], a.z - c[2]];
  const d = [b.x - a.x, b.y - a.y, b.z - a.z];
  let range: [number, number] | null = [0, 1];
  if (solid.kind === 'box') {
    for (let i = 0; i < 3 && range; i++) range = clip(o[i], d[i], solid.half[i] + grow, range[0], range[1]);
    return !!range;
  }
  let scale: number[];
  if (solid.kind === 'cylinder') {
    const k = solid.axis === 'x' ? 0 : 2;
    range = clip(o[k], d[k], solid.half + grow, 0, 1);
    if (!range) return false;
    scale = [0, 1, 2].map((i) => (i === k ? 0 : 1 / (solid.radius + grow)));
  } else {
    scale = solid.semi.map((s) => 1 / (s + grow));
  }
  // Punto del tramo más cercano al eje (o al centro), en el espacio donde el cuerpo mide 1
  const so = o.map((v, i) => v * scale[i]);
  const sd = d.map((v, i) => v * scale[i]);
  const dd = sd[0] ** 2 + sd[1] ** 2 + sd[2] ** 2;
  const od = so[0] * sd[0] + so[1] * sd[1] + so[2] * sd[2];
  const t = dd < 1e-12 ? range[0] : Math.min(range[1], Math.max(range[0], -od / dd));
  return so.reduce((sum, v, i) => sum + (v + sd[i] * t) ** 2, 0) < 1;
}

/** Acorta las dos puntas `cut` mm: el caño termina plano, no en una media esfera */
function trimEnds(line: THREE.Vector3[], cut: number): THREE.Vector3[] {
  const out = line.map((p) => p.clone());
  const pull = (end: number, next: number) => {
    const len = out[end].distanceTo(out[next]);
    if (len > 1e-6) out[end].lerp(out[next], Math.min(cut / len, out.length === 2 ? 0.5 : 1));
  };
  const n = out.length - 1;
  const last = out[n].clone();
  pull(0, 1);
  if (n === 1) {
    // Tramo de dos puntos: la otra punta se acorta contra el largo original
    const len = line[0].distanceTo(line[1]);
    if (len > 1e-6) out[1] = last.lerp(line[0], Math.min(cut / len, 0.5));
  } else {
    pull(n, n - 1);
  }
  return out;
}

/**
 * Piezas que ocupan el mismo lugar que un equipo o una estructura: id de la pieza y tag del obstáculo.
 * La pieza atornillada a una boquilla no choca con ese equipo.
 */
export function obstacleClashes(
  graph: PipingGraph,
  equipment: readonly EquipmentRecord[],
  structures: readonly StructuralElement[] = []
): Map<string, string> {
  const hits = new Map<string, string>();
  const obstacles = [
    ...equipment.map((e) => ({ item: e, solids: equipmentSolids(e), equipmentId: e.id })),
    ...structures.map((s) => ({ item: s, solids: structureSolids(s), equipmentId: null }))
  ];
  if (!obstacles.length) return hits;

  const pieces = [...graph.components.values()]
    .filter((c) => c.centerline.length >= 2)
    .map((c) => {
      const grow = Math.max(0, (c.ports[0]?.outerDiameter || c.parameters.outerDiameter || 0) / 2 - CONTACT_MM);
      return { id: c.id, grow, line: trimEnds(c.centerline, grow), nozzles: c.ports.map((p) => p.nozzleConnection?.equipmentId) };
    });

  for (const { item, solids, equipmentId } of obstacles) {
    const rad = THREE.MathUtils.degToRad(-(item.rotationDeg || 0));
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const toLocal = (p: THREE.Vector3) => {
      const x = p.x - item.position[0];
      const y = p.y - item.position[1];
      return new THREE.Vector3(x * cos - y * sin, x * sin + y * cos, p.z - item.position[2]);
    };
    for (const piece of pieces) {
      if (hits.has(piece.id) || (equipmentId && piece.nozzles.includes(equipmentId))) continue;
      const line = piece.line.map(toLocal);
      if (line.some((p, i) => i > 0 && solids.some((s) => segmentHits(s, line[i - 1], p, piece.grow)))) hits.set(piece.id, item.tag);
    }
  }
  return hits;
}

/** Lugar sobre el piso donde el equipo nuevo no queda encima de la cañería: avanza en X y después en Y */
export function freeEquipmentSpot(kind: EquipmentKind, graph: PipingGraph, count: number): Triple {
  const probe = createEquipmentFromPreset(kind, 0);
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const position: Triple = [(count + col) * 2600, row * 2600, 0];
      if (obstacleClashes(graph, [{ ...probe, position }]).size === 0) return position;
    }
  }
  return [count * 2600, 0, 0];
}
