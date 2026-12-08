import * as THREE from 'three';
import type { PipingGraph } from '../core/graph/PipingGraph';
import type { Component, Joint, SupportKind, SupportMark } from '../types/piping';
import { buildComponentObject, faceThicknessOf, PieceMaterials } from './buildComponentMesh';
import { createStudsGeometry } from './geometries/flangeGeometry';
import { supportFrame } from '../core/graph/supportFrame';
import { loadPbrTextures } from './pbrTextures';

/**
 * Todo lo que el visor dibuja del modelo, pieza por pieza, con una firma de lo que define su
 * forma y su color. Si la firma no cambió, la malla armada antes sirve tal cual: así una
 * edición solo rearma las piezas que tocó (ver incrementalBatches.ts).
 */

/** Una cosa dibujable del modelo: una pieza, la soldadura o junta de una unión, o un soporte */
export interface PieceSpec {
  /** Id de la pieza; las juntas y soportes llevan una clave que empieza con '#' */
  key: string;
  /** Si tocarla en el visor la elige (solo las piezas del grafo) */
  pickable: boolean;
  /** Firma de forma, posición y material: si es igual, la malla de antes sirve */
  sig: string;
  build: () => THREE.Object3D | null;
}

import type { VisualStyle } from '../store/useUiConfigStore';

/** Familia visual según la spec de cañería (acero al carbono, inoxidable o incendio) */
export type SpecMaterialFamily = 'carbon' | 'stainless' | 'fire';

export function specMaterialFamily(specCode?: string): SpecMaterialFamily {
  const s = (specCode || '').toUpperCase();
  if (/(^|[^A-Z])(SS|INOX|304|316)/.test(s)) return 'stainless';
  if (/(^|[^A-Z])(RCI|FIRE|INC)/.test(s)) return 'fire';
  return 'carbon';
}

/** Materiales del modelo. Viven mientras vive el visor, para que las mallas guardadas sigan siendo válidas */
export interface ModelMaterials {
  pieces: PieceMaterials;
  bySpec: Record<SpecMaterialFamily, PieceMaterials>;
  collision: THREE.Material;
  gasket: THREE.Material;
  stud: THREE.Material;
  fieldWeld: THREE.Material;
  weldBead: THREE.Material;
  support: Record<SupportKind, THREE.Material>;
  /** Material liso de un color (vista por spools, líneas o cambios de campo), uno por color */
  color: (color: number) => THREE.Material;
  /** Aplica estilo visual CAD (sombreado, rayos X, alámbrico o exterior) sin rehacer geometría */
  setVisualStyle: (style: VisualStyle) => void;
  dispose: () => void;
}

function applyStyleToMaterial(mat: THREE.Material, style: VisualStyle): void {
  const std = mat as THREE.MeshStandardMaterial;
  const isXray = style === 'xray';
  const isWire = style === 'wireframe';
  std.transparent = isXray;
  std.opacity = isXray ? 0.34 : 1;
  std.depthWrite = !isXray;
  std.wireframe = isWire;
  std.needsUpdate = true;
}

export function createModelMaterials(): ModelMaterials {
  const tex = loadPbrTextures();
  const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);

  const carbon: PieceMaterials = {
    pipe: std({
      color: 0x738fa8,
      roughness: 0.42,
      metalness: 0.72,
      roughnessMap: tex?.carbon ?? null,
      bumpMap: tex?.carbon ?? null,
      bumpScale: 0.55,
      envMapIntensity: 1.15,
      side: THREE.DoubleSide
    }),
    fitting: std({
      color: 0x4599c9,
      roughness: 0.34,
      metalness: 0.78,
      roughnessMap: tex?.carbon ?? null,
      bumpMap: tex?.carbon ?? null,
      bumpScale: 0.45,
      envMapIntensity: 1.25,
      side: THREE.DoubleSide
    }),
    tee: std({
      color: 0x38b2e8,
      roughness: 0.32,
      metalness: 0.8,
      roughnessMap: tex?.carbon ?? null,
      bumpMap: tex?.carbon ?? null,
      bumpScale: 0.45,
      envMapIntensity: 1.25,
      side: THREE.DoubleSide
    }),
    flange: std({
      color: 0xa3b6c9,
      roughness: 0.28,
      metalness: 0.88,
      roughnessMap: tex?.stainless ?? null,
      bumpMap: tex?.carbon ?? null,
      bumpScale: 0.3,
      envMapIntensity: 1.35,
      side: THREE.DoubleSide
    }),
    valve: std({
      color: 0xdc3545,
      roughness: 0.48,
      metalness: 0.55,
      roughnessMap: tex?.castIron ?? null,
      bumpMap: tex?.castIron ?? null,
      bumpScale: 1.1,
      envMapIntensity: 1.05,
      side: THREE.DoubleSide
    }),
    // Volantes y palancas
    trim: std({
      color: 0x1e293b,
      roughness: 0.55,
      metalness: 0.52,
      bumpMap: tex?.castIron ?? null,
      bumpScale: 0.5,
      side: THREE.DoubleSide
    })
  };

  const stainless: PieceMaterials = {
    pipe: std({
      color: 0xd0dae5,
      roughness: 0.28,
      metalness: 0.88,
      roughnessMap: tex?.stainless ?? null,
      bumpMap: tex?.stainless ?? null,
      bumpScale: 0.55,
      envMapIntensity: 1.35,
      side: THREE.DoubleSide
    }),
    fitting: std({
      color: 0xe0e9f2,
      roughness: 0.24,
      metalness: 0.9,
      roughnessMap: tex?.stainless ?? null,
      bumpMap: tex?.stainless ?? null,
      bumpScale: 0.4,
      envMapIntensity: 1.4,
      side: THREE.DoubleSide
    }),
    tee: std({
      color: 0xc4d6e8,
      roughness: 0.25,
      metalness: 0.9,
      roughnessMap: tex?.stainless ?? null,
      bumpMap: tex?.stainless ?? null,
      bumpScale: 0.4,
      envMapIntensity: 1.4,
      side: THREE.DoubleSide
    }),
    flange: std({
      color: 0xe5ecf4,
      roughness: 0.2,
      metalness: 0.92,
      roughnessMap: tex?.stainless ?? null,
      bumpMap: tex?.stainless ?? null,
      bumpScale: 0.3,
      envMapIntensity: 1.45,
      side: THREE.DoubleSide
    }),
    valve: std({
      color: 0x0f969c,
      roughness: 0.4,
      metalness: 0.65,
      roughnessMap: tex?.castIron ?? null,
      bumpMap: tex?.castIron ?? null,
      bumpScale: 0.9,
      envMapIntensity: 1.15,
      side: THREE.DoubleSide
    }),
    trim: carbon.trim
  };

  const fire: PieceMaterials = {
    pipe: std({
      color: 0xc9252d,
      roughness: 0.32,
      metalness: 0.32,
      roughnessMap: tex?.carbon ?? null,
      bumpMap: tex?.carbon ?? null,
      bumpScale: 0.35,
      envMapIntensity: 1.1,
      side: THREE.DoubleSide
    }),
    fitting: std({
      color: 0xb01b23,
      roughness: 0.3,
      metalness: 0.38,
      roughnessMap: tex?.carbon ?? null,
      bumpMap: tex?.carbon ?? null,
      bumpScale: 0.4,
      envMapIntensity: 1.15,
      side: THREE.DoubleSide
    }),
    tee: std({
      color: 0xd93840,
      roughness: 0.3,
      metalness: 0.38,
      roughnessMap: tex?.carbon ?? null,
      bumpMap: tex?.carbon ?? null,
      bumpScale: 0.4,
      envMapIntensity: 1.15,
      side: THREE.DoubleSide
    }),
    flange: std({
      color: 0x6b7c90,
      roughness: 0.28,
      metalness: 0.85,
      roughnessMap: tex?.stainless ?? null,
      bumpMap: tex?.carbon ?? null,
      bumpScale: 0.35,
      envMapIntensity: 1.35,
      side: THREE.DoubleSide
    }),
    valve: std({
      color: 0x8f1820,
      roughness: 0.46,
      metalness: 0.52,
      roughnessMap: tex?.castIron ?? null,
      bumpMap: tex?.castIron ?? null,
      bumpScale: 1.1,
      envMapIntensity: 1.05,
      side: THREE.DoubleSide
    }),
    trim: std({
      color: 0xfacc15,
      roughness: 0.42,
      metalness: 0.35,
      bumpMap: tex?.castIron ?? null,
      bumpScale: 0.4,
      side: THREE.DoubleSide
    })
  };

  const bySpec: Record<SpecMaterialFamily, PieceMaterials> = { carbon, stainless, fire };
  const supportColors: Record<SupportKind, number> = { APOYO: 0xfacc15, GUIA: 0x22d3ee, ANCLAJE: 0xf87171, COLGANTE: 0xfb923c };
  const support = Object.fromEntries(
    Object.entries(supportColors).map(([k, color]) => [
      k,
      std({ color, roughness: 0.52, metalness: 0.35, bumpMap: tex?.carbon ?? null, bumpScale: 0.35 })
    ])
  ) as unknown as Record<SupportKind, THREE.Material>;
  const colors = new Map<number, THREE.Material>();
  const all = new Set<THREE.Material>();
  let activeStyle: VisualStyle = 'shaded';
  const m: ModelMaterials = {
    pieces: carbon,
    bySpec,
    collision: std({ color: 0xef4444, emissive: 0x7f1d1d, emissiveIntensity: 0.4, roughness: 0.3, metalness: 0.8, side: THREE.DoubleSide }),
    gasket: std({
      color: 0xf59e0b,
      roughness: 0.28,
      metalness: 0.88,
      bumpMap: tex?.stainless ?? null,
      bumpScale: 0.3,
      envMapIntensity: 1.3,
      side: THREE.DoubleSide
    }),
    stud: std({
      color: 0x3b4758,
      roughness: 0.38,
      metalness: 0.85,
      bumpMap: tex?.castIron ?? null,
      bumpScale: 0.6,
      envMapIntensity: 1.25
    }),
    fieldWeld: std({ color: 0xf97316, emissive: 0x7c2d12, emissiveIntensity: 0.5, roughness: 0.38, metalness: 0.65 }),
    weldBead: std({
      color: 0xea7a2a,
      roughness: 0.35,
      metalness: 0.78,
      bumpMap: tex?.castIron ?? null,
      bumpScale: 0.8,
      side: THREE.DoubleSide
    }),
    support,
    color: (color) => {
      let mat = colors.get(color);
      if (!mat) {
        mat = std({
          color,
          roughness: 0.42,
          metalness: 0.35,
          roughnessMap: tex?.carbon ?? null,
          envMapIntensity: 1.0,
          side: THREE.DoubleSide
        });
        if (activeStyle !== 'shaded') applyStyleToMaterial(mat, activeStyle);
        colors.set(color, mat);
        all.add(mat);
      }
      return mat;
    },
    setVisualStyle: (style) => {
      if (style === activeStyle) return;
      activeStyle = style;
      for (const mat of all) applyStyleToMaterial(mat, style);
    },
    dispose: () => {
      all.forEach((mat) => mat.dispose());
      tex?.dispose();
    }
  };
  for (const fam of Object.values(bySpec)) Object.values(fam).forEach((mat) => all.add(mat));
  [m.collision, m.gasket, m.stud, m.fieldWeld, m.weldBead, ...Object.values(support)].forEach((mat) => all.add(mat));
  return m;
}

/** Los puertos sin lo que no cambia la forma (a qué junta están unidos) */
const portReplacer = (key: string, value: unknown) => (key === 'connectedJointId' ? undefined : value);
const vec = (v: THREE.Vector3 | undefined) => (v ? [v.x, v.y, v.z] : null);

/** Firma de una pieza: todo lo que lee buildComponentObject, más el material que le toca */
export function componentSignature(comp: Component, materialKey: string, hostOuterDiameter?: number): string {
  return JSON.stringify([comp.type, materialKey, hostOuterDiameter ?? null, comp.parameters, comp.ports, comp.centerline], portReplacer);
}

export interface ModelPiecesOptions {
  materials: ModelMaterials;
  /** Con una línea aislada, solo estas piezas (null: todas) */
  visibleIds: Set<string> | null;
  colliding: Set<string>;
  /** Color de la vista por spools o de cambios de campo (null: el material por tipo) */
  colorOf: (componentId: string) => number | null;
}

/** Lo que hay que dibujar del modelo, sin armar nada todavía */
export function modelPieces(graph: PipingGraph, opts: ModelPiecesOptions): PieceSpec[] {
  const { materials, visibleIds, colliding, colorOf } = opts;
  const visible = (id: string) => !visibleIds || visibleIds.has(id);
  const specs: PieceSpec[] = [];

  for (const comp of graph.components.values()) {
    if (!visible(comp.id)) continue;
    const isColliding = colliding.has(comp.id);
    const color = isColliding ? null : colorOf(comp.id);
    const override = isColliding ? materials.collision : color !== null ? materials.color(color) : null;
    const family = specMaterialFamily(comp.specCode);
    const host = comp.type === 'OLET' ? graph.oletHost(comp)?.parameters.outerDiameter : undefined;
    specs.push({
      key: comp.id,
      pickable: true,
      sig: componentSignature(comp, isColliding ? 'c' : color !== null ? `m${color}` : `d:${family}`, host),
      build: () => buildComponentObject(comp, { materials: materials.bySpec[family], pick: (m) => override ?? m, hostOuterDiameter: host })
    });
  }

  for (const mark of graph.liveSupports()) {
    const host = graph.supportHost(mark);
    if (!host || !visible(host.id)) continue;
    const a = host.ports[0].position;
    const b = host.ports[1].position;
    specs.push({
      key: `#support/${mark.id}`,
      pickable: false,
      sig: JSON.stringify([mark.kind, vec(mark.position), host.parameters.outerDiameter, vec(a), vec(b), mark.heightMm ?? null, mark.rotationDeg ?? 0]),
      build: () => buildSupportObject(mark, host, materials.support[mark.kind])
    });
  }

  for (const joint of graph.joints.values()) {
    const portA = graph.ports.get(joint.portAId);
    if (!portA || !visible(portA.componentId)) continue;
    const portB = graph.ports.get(joint.portBId);
    const compA = graph.components.get(portA.componentId);
    const compB = portB ? graph.components.get(portB.componentId) : undefined;
    const bolts = [compA, compB].find((c) => c?.parameters.boltCircle && (c.parameters.boltCount || c.parameters.boltHoles));
    specs.push({
      key: `#joint/${joint.id}`,
      pickable: false,
      sig: JSON.stringify([
        joint.type,
        joint.gapMm ?? null,
        !!joint.fieldWeld,
        vec(joint.position),
        vec(portA.position),
        vec(portA.direction),
        portA.outerDiameter,
        vec(portB?.position),
        compA ? faceThicknessOf(compA) : null,
        compB ? faceThicknessOf(compB) : null,
        bolts ? [bolts.parameters.boltCircle, bolts.parameters.boltCount, bolts.parameters.boltHoles, bolts.parameters.boltSize] : null
      ]),
      build: () => buildJointObject(graph, joint, materials)
    });
  }
  return specs;
}

/**
 * Soporte marcado sobre un caño: abrazadera, pie (o varilla, si cuelga) hasta el punto de apoyo
 * y placa. La altura y el giro salen de supportFrame, igual que en el PCF.
 */
export function buildSupportObject(mark: SupportMark, host: Component, mat: THREE.Material): THREE.Object3D {
  const od = host.parameters.outerDiameter || 60.3;
  const { axis, away, reachMm } = supportFrame(mark, host);
  const group = new THREE.Group();
  const clamp = new THREE.Mesh(new THREE.CylinderGeometry(od * 0.62, od * 0.62, Math.max(30, od * 0.5), 20), mat);
  clamp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
  group.add(clamp);
  const legLen = Math.max(10, reachMm - od / 2);
  const legSize = mark.kind === 'COLGANTE' ? od * 0.12 : od * 0.45;
  const leg = new THREE.Mesh(new THREE.BoxGeometry(legSize, legLen, legSize), mat);
  leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), away);
  leg.position.copy(away).multiplyScalar(od / 2 + legLen / 2);
  group.add(leg);
  // Placa en el punto de apoyo (el colgante termina en la viga con una placa chica)
  const plateW = mark.kind === 'ANCLAJE' ? od * 2 : mark.kind === 'COLGANTE' ? od * 0.8 : od * 1.4;
  const plate = new THREE.Mesh(new THREE.BoxGeometry(plateW, od * 0.15, plateW), mat);
  plate.quaternion.copy(leg.quaternion);
  plate.position.copy(away).multiplyScalar(reachMm);
  group.add(plate);
  group.position.copy(mark.position);
  return group;
}

/** Unión: junta y espárragos si es bridada; cordón de soldadura (más grueso si es de campo) si no */
function buildJointObject(graph: PipingGraph, joint: Joint, materials: ModelMaterials): THREE.Object3D | null {
  const portA = graph.ports.get(joint.portAId);
  if (!portA) return null;
  const group = new THREE.Group();
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), portA.direction);
  const od = portA.outerDiameter || 60.3;
  if (joint.type === 'FLANGED') {
    const thickness = Math.max(1, joint.gapMm ?? 1.6);
    const gGeom = new THREE.CylinderGeometry(od * 0.8, od * 0.8, thickness, 28);
    gGeom.rotateX(Math.PI / 2);
    const gasket = new THREE.Mesh(gGeom, materials.gasket);
    gasket.position.copy(joint.position);
    gasket.quaternion.copy(quat);
    group.add(gasket);

    // Espárragos con tuercas, del largo que piden las dos piezas y la junta
    const portB = graph.ports.get(joint.portBId);
    const compA = graph.components.get(portA.componentId);
    const compB = portB ? graph.components.get(portB.componentId) : undefined;
    const withBolts = [compA, compB].find((c) => c?.parameters.boltCircle && (c.parameters.boltCount || c.parameters.boltHoles));
    if (portB && compA && compB && withBolts) {
      const tA = faceThicknessOf(compA);
      const tB = faceThicknessOf(compB);
      const gap = portA.position.distanceTo(portB.position);
      const size = /(\d+)\s*\/\s*(\d+)/.exec(withBolts.parameters.boltSize || '');
      const whole = /^\s*(\d+)(?=[\s-]+\d+\s*\/|\s*")/.exec(withBolts.parameters.boltSize || '');
      const studDia = Math.min(40, Math.max(10, ((whole ? Number(whole[1]) : 0) + (size ? Number(size[1]) / Number(size[2]) : 0)) * 25.4 || 16));
      const studs = new THREE.Mesh(
        createStudsGeometry(
          withBolts.parameters.boltCircle!,
          withBolts.parameters.boltCount || withBolts.parameters.boltHoles || 4,
          studDia,
          tA + tB + gap + studDia * 3.2
        ),
        materials.stud
      );
      studs.position.copy(portA.position.clone().addScaledVector(portA.direction.clone().normalize(), (gap + tB - tA) / 2));
      studs.quaternion.copy(quat);
      group.add(studs);
    }
  } else {
    // Soldadura de campo: anillo naranja más grueso (corta el spool)
    const ringR = od / 2;
    const beadGeom = joint.fieldWeld ? new THREE.TorusGeometry(ringR + 6, 6, 10, 24) : new THREE.TorusGeometry(ringR + 1.5, 2.5, 10, 24);
    const bead = new THREE.Mesh(beadGeom, joint.fieldWeld ? materials.fieldWeld : materials.weldBead);
    bead.position.copy(joint.position);
    bead.quaternion.copy(quat);
    group.add(bead);
  }
  return group;
}
