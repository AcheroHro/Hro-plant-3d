import * as THREE from 'three';
import type { PipingGraph } from '../core/graph/PipingGraph';
import { componentSegments } from './screenPicking';

export interface ScaleAssistVisuals {
  group: THREE.Group;
  setOpacity: (opacity: number) => void;
  nodes: THREE.Object3D[];
  representativeOdMm: number;
}

/**
 * Curva automática de asistencia visual:
 * - De cerca (`odPx >= 9.5`): 0 (solo se ve el tubo 3D real PBR).
 * - De lejos (`odPx <= 3.5`): 0.92 (ejes nítidos y nodos claros en accesorios).
 * - Intermedio: transición smoothstep.
 */
export function computeScaleAssistOpacity(representativeOdMm: number, mmPerPxAtTarget: number): number {
  const odPx = representativeOdMm / Math.max(1e-4, mmPerPxAtTarget);
  if (odPx >= 9.5) return 0;
  if (odPx <= 3.5) return 0.92;
  const t = (9.5 - odPx) / (9.5 - 3.5);
  return t * t * (3 - 2 * t) * 0.92;
}

function medianOd(graph: PipingGraph, visibleIds: Set<string> | null): number {
  const ods: number[] = [];
  for (const comp of graph.components.values()) {
    if (visibleIds && !visibleIds.has(comp.id)) continue;
    const od = comp.parameters.outerDiameter;
    if (od && od > 0) ods.push(od);
  }
  if (!ods.length) return 60.3;
  ods.sort((a, b) => a - b);
  return ods[Math.floor(ods.length / 2)];
}

/**
 * Construye líneas de eje y nodos de accesorios/soldaduras de campo para realzar spools grandes
 * cuando se miran de lejos. De cerca su opacidad baja a 0 automáticamente.
 */
export function buildScaleAssistVisuals(
  graph: PipingGraph,
  opts: {
    visibleIds: Set<string> | null;
    selectedComponentId: string | null;
    outdoor: boolean;
    colorOf: (compId: string) => number | null;
  }
): ScaleAssistVisuals {
  const { visibleIds, selectedComponentId, outdoor, colorOf } = opts;
  const group = new THREE.Group();
  group.renderOrder = 6;

  const positions: number[] = [];
  const colors: number[] = [];
  const tmpColor = new THREE.Color();

  const pipeColorDefault = outdoor ? 0x0284c7 : 0x7dd3fc;
  const fittingColorDefault = outdoor ? 0xd97706 : 0xfbbf24;
  const selectedColor = 0x00f0ff;
  const fieldWeldColor = 0xf97316;

  const nodes: THREE.Object3D[] = [];
  const nodeMaterials = new Map<number, THREE.MeshBasicMaterial>();
  const getNodeMat = (hex: number) => {
    let mat = nodeMaterials.get(hex);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({
        color: hex,
        transparent: true,
        opacity: 0,
        depthTest: false,
        depthWrite: false
      });
      nodeMaterials.set(hex, mat);
    }
    return mat;
  };

  const sphereGeo = new THREE.SphereGeometry(1, 10, 8);
  const octaGeo = new THREE.OctahedronGeometry(1.25, 0);
  let usedSphere = false;
  let usedOcta = false;

  for (const comp of graph.components.values()) {
    if (visibleIds && !visibleIds.has(comp.id)) continue;
    const isSelected = comp.id === selectedComponentId;
    const override = colorOf(comp.id);
    const hex = isSelected
      ? selectedColor
      : override !== null
        ? override
        : comp.type === 'PIPE'
          ? pipeColorDefault
          : fittingColorDefault;
    tmpColor.setHex(hex);

    const segs = componentSegments(comp);
    for (const [a, b] of segs) {
      if (a.distanceToSquared(b) < 1e-4) continue;
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
      colors.push(tmpColor.r, tmpColor.g, tmpColor.b, tmpColor.r, tmpColor.g, tmpColor.b);
    }

    if (comp.type !== 'PIPE' && comp.ports.length > 0) {
      const center = new THREE.Vector3();
      if (comp.type === 'ELBOW' && comp.centerline.length >= 2) {
        center.copy(comp.centerline[Math.floor(comp.centerline.length / 2)]);
      } else {
        for (const p of comp.ports) center.add(p.position);
        center.divideScalar(comp.ports.length);
      }
      const isValve = comp.type === 'VALVE';
      const mesh = new THREE.Mesh(isValve ? octaGeo : sphereGeo, getNodeMat(hex));
      if (isValve) usedOcta = true;
      else usedSphere = true;
      mesh.position.copy(center);
      mesh.renderOrder = 7;
      mesh.userData.sharedGeo = true;
      group.add(mesh);
      nodes.push(mesh);
    }
  }

  for (const joint of graph.joints.values()) {
    if (!joint.fieldWeld) continue;
    const portA = graph.ports.get(joint.portAId);
    if (!portA || (visibleIds && !visibleIds.has(portA.componentId))) continue;
    const mesh = new THREE.Mesh(octaGeo, getNodeMat(fieldWeldColor));
    usedOcta = true;
    mesh.position.copy(joint.position);
    mesh.renderOrder = 8;
    mesh.userData.sharedGeo = true;
    group.add(mesh);
    nodes.push(mesh);
  }

  if (!usedSphere) sphereGeo.dispose();
  if (!usedOcta) octaGeo.dispose();

  const lineMat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthTest: false,
    depthWrite: false
  });

  if (positions.length > 0) {
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const lines = new THREE.LineSegments(lineGeo, lineMat);
    lines.renderOrder = 6;
    group.add(lines);
  } else {
    lineMat.dispose();
  }

  let currentOpacity = -1;
  const setOpacity = (opacity: number) => {
    const clamped = Math.max(0, Math.min(1, opacity));
    if (Math.abs(clamped - currentOpacity) < 0.005) return;
    currentOpacity = clamped;
    const visible = clamped > 0.01;
    group.visible = visible;
    if (!visible) return;
    lineMat.opacity = clamped;
    for (const mat of nodeMaterials.values()) mat.opacity = clamped;
  };
  setOpacity(0);

  return {
    group,
    setOpacity,
    nodes,
    representativeOdMm: medianOd(graph, visibleIds)
  };
}

/** Libera geometrías y materiales de ScaleAssist sin doble-dispose en geometrías compartidas */
export function disposeScaleAssist(assist: ScaleAssistVisuals | null): void {
  if (!assist) return;
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  assist.group.traverse((child) => {
    const mesh = child as THREE.Mesh | THREE.LineSegments;
    if (mesh.geometry) geos.add(mesh.geometry);
    if (mesh.material) {
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => mats.add(m));
      else mats.add(mesh.material);
    }
  });
  geos.forEach((g) => g.dispose());
  mats.forEach((m) => m.dispose());
}

export interface AdaptiveGridSpec {
  size: number;
  divisions: number;
  stepMm: number;
  centerX: number;
  centerY: number;
  key: string;
}

/** Calcula una grilla CAD que escala automáticamente para cubrir spools de 10 m, 20 m o más */
export function computeAdaptiveGridSpec(
  modelBounds: THREE.Box3 | null,
  cameraTarget: THREE.Vector3,
  cameraDistance: number,
  outdoor: boolean
): AdaptiveGridSpec {
  let modelSpanXY = 0;
  let refX = cameraTarget.x;
  let refY = cameraTarget.y;
  if (modelBounds && !modelBounds.isEmpty()) {
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    modelBounds.getSize(size);
    modelBounds.getCenter(center);
    modelSpanXY = Math.max(size.x, size.y);
    refX = center.x;
    refY = center.y;
  }

  const span = Math.max(modelSpanXY * 1.4, cameraDistance * 1.6, 6000);
  const stepMm = span <= 10000 ? 500 : span <= 55000 ? 1000 : 5000;
  const rawSize = Math.min(300000, Math.ceil(span / (stepMm * 10)) * (stepMm * 10));
  const maxDivisions = 120;
  const divisions = Math.min(maxDivisions, Math.max(10, Math.round(rawSize / stepMm)));
  const size = rawSize;
  const snap = stepMm * 5;
  const centerX = Math.round(refX / snap) * snap;
  const centerY = Math.round(refY / snap) * snap;

  return {
    size,
    divisions,
    stepMm,
    centerX,
    centerY,
    key: `${size}|${divisions}|${centerX}|${centerY}|${outdoor}`
  };
}

export function createAdaptiveGrid(spec: AdaptiveGridSpec, outdoor: boolean): THREE.GridHelper {
  const grid = new THREE.GridHelper(
    spec.size,
    spec.divisions,
    outdoor ? 0x94a3b8 : 0x334155,
    outdoor ? 0xcbd5e1 : 0x1e293b
  );
  grid.rotation.x = Math.PI / 2;
  grid.position.set(spec.centerX, spec.centerY, 0);
  return grid;
}
