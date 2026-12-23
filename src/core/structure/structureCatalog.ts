import * as THREE from 'three';
import { getSteelProfile } from './steelProfiles';

export type StructuralKind = 'column' | 'beam' | 'brace' | 'footing' | 'sleeper';
export type BraceStyle = 'x_brace' | 'single';

export interface StructuralElement {
  id: string;
  kind: StructuralKind;
  /** Tag estilo Plant 3D: COL-101, BM-101, BR-101, FND-101, SLP-101 */
  tag: string;
  /**
   * Coordenada de referencia en mm (Z-up):
   * - column: [x, y, baseZ] (pie de columna)
   * - beam: [cx, cy, tosZ] (centro en planta y Top of Steel en Z)
   * - brace: [cx, cy, baseZ] (centro del vano en planta y Z inferior)
   * - footing: [cx, cy, topZ] (centro en planta y cara superior del pedestal en Z)
   * - sleeper: [cx, cy, tosZ] (centro en planta y cara superior de apoyo en Z)
   */
  position: [number, number, number];
  /** Giro alrededor de Z en grados (0° = eje principal en X, 90° = eje principal en Y) */
  rotationDeg: number;
  /** ID del perfil metálico para column, beam, brace */
  profileId?: string;
  /** Largo en eje local X (viga, vano de arriostre, largo zapata o largo durmiente, mm) */
  lengthMm: number;
  /** Ancho en eje local Y (zapata o durmiente, mm) */
  widthMm: number;
  /** Altura vertical (alto de columna, alto de arriostre, espesor total base+pedestal o alto durmiente, mm) */
  heightMm: number;
  /** Columna: incluir placa base con pernos */
  hasBasePlate?: boolean;
  /** Arriostre: Cruz de San Andrés ('x_brace') o diagonal simple ('single') */
  braceStyle?: BraceStyle;
  /** Sleeper: incluir chapa/perfil guía metálico embebido en la cara superior */
  steelCap?: boolean;
  visible: boolean;
}

export interface StructurePreset {
  kind: StructuralKind;
  label: string;
  shortLabel: string;
  tagPrefix: string;
  description: string;
  profileId?: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  position: [number, number, number];
  rotationDeg: number;
  hasBasePlate?: boolean;
  braceStyle?: BraceStyle;
  steelCap?: boolean;
}

export const STRUCTURE_KIND_ORDER: StructuralKind[] = ['column', 'beam', 'brace', 'footing', 'sleeper'];

export const STRUCTURE_PRESETS: Record<StructuralKind, StructurePreset> = {
  column: {
    kind: 'column',
    label: 'Columna',
    shortLabel: '+ Columna',
    tagPrefix: 'COL',
    description: 'Columna vertical metálica (perfil HEB / W / IPE / UPN) con placa base y pernos',
    profileId: 'HEB200',
    lengthMm: 200,
    widthMm: 200,
    heightMm: 3500,
    position: [0, 0, 200],
    rotationDeg: 0,
    hasBasePlate: true
  },
  beam: {
    kind: 'beam',
    label: 'Viga',
    shortLabel: '+ Viga',
    tagPrefix: 'BM',
    description: 'Viga metálica horizontal con cota Z en Top of Steel (TOS)',
    profileId: 'IPE200',
    lengthMm: 3000,
    widthMm: 100,
    heightMm: 200,
    position: [0, 0, 3200],
    rotationDeg: 0
  },
  brace: {
    kind: 'brace',
    label: 'Arriostre',
    shortLabel: '+ Arriostre',
    tagPrefix: 'BR',
    description: 'Arriostramiento en cruz de San Andrés (X) o diagonal simple con cartelas',
    profileId: 'UPN140',
    lengthMm: 3000,
    widthMm: 140,
    heightMm: 3000,
    position: [0, 0, 200],
    rotationDeg: 0,
    braceStyle: 'x_brace'
  },
  footing: {
    kind: 'footing',
    label: 'Base H°A°',
    shortLabel: '+ Base H°A°',
    tagPrefix: 'FND',
    description: 'Fundación de hormigón armado con zapata y pedestal hasta cota topZ',
    lengthMm: 1100,
    widthMm: 1100,
    heightMm: 700,
    position: [0, 0, 200],
    rotationDeg: 0
  },
  sleeper: {
    kind: 'sleeper',
    label: 'Sleeper',
    shortLabel: '+ Sleeper',
    tagPrefix: 'SLP',
    description: 'Durmiente de hormigón a nivel de piso con chapa guía embebida en TOS',
    lengthMm: 2400,
    widthMm: 350,
    heightMm: 350,
    position: [0, 0, 350],
    rotationDeg: 90,
    steelCap: true
  }
};

export function isSteelMember(kind: StructuralKind): boolean {
  return kind === 'column' || kind === 'beam' || kind === 'brace';
}

export function makeStructureId(): string {
  return `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Número correlativo libre para un prefijo de tag */
export function nextStructureTag(existing: StructuralElement[], kind: StructuralKind): string {
  const prefix = STRUCTURE_PRESETS[kind].tagPrefix;
  let max = 100;
  for (const item of existing) {
    if (item.kind !== kind) continue;
    const m = item.tag.match(/(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `${prefix}-${max + 1}`;
}

export function createStructureFromPreset(
  kind: StructuralKind,
  existingCount: number,
  overrides: Partial<StructuralElement> = {}
): StructuralElement {
  const p = STRUCTURE_PRESETS[kind];
  const prof = p.profileId ? getSteelProfile(overrides.profileId ?? p.profileId) : undefined;
  return {
    id: overrides.id ?? makeStructureId(),
    kind,
    tag: overrides.tag ?? `${p.tagPrefix}-${101 + existingCount}`,
    position: overrides.position ? [...overrides.position] : [...p.position],
    rotationDeg: overrides.rotationDeg ?? p.rotationDeg,
    profileId: overrides.profileId ?? p.profileId,
    lengthMm: overrides.lengthMm ?? p.lengthMm,
    widthMm: overrides.widthMm ?? (prof && kind === 'column' ? prof.widthMm : p.widthMm),
    heightMm: overrides.heightMm ?? (prof && kind === 'beam' ? prof.depthMm : p.heightMm),
    hasBasePlate: overrides.hasBasePlate ?? p.hasBasePlate,
    braceStyle: overrides.braceStyle ?? p.braceStyle,
    steelCap: overrides.steelCap ?? p.steelCap,
    visible: overrides.visible ?? true
  };
}

/** Crea una base/fundación de hormigón centrada exactamente debajo del pie de una columna */
export function createFootingUnderColumn(col: StructuralElement, existingFootingCount: number): StructuralElement {
  const prof = getSteelProfile(col.profileId);
  const footSize = Math.round(Math.max(900, prof.depthMm * 4.5) / 50) * 50;
  return createStructureFromPreset('footing', existingFootingCount, {
    position: [col.position[0], col.position[1], col.position[2]],
    rotationDeg: col.rotationDeg,
    lengthMm: footSize,
    widthMm: footSize,
    heightMm: 700
  });
}

export interface PortalFrameOptions {
  origin?: [number, number, number];
  widthMm?: number;
  bayLengthMm?: number;
  tosMm?: number;
  pedestalTopMm?: number;
  columnProfileId?: string;
  beamProfileId?: string;
  braceProfileId?: string;
}

/**
 * Crea un módulo de pórtico completo (4 bases H°A°, 4 columnas, 2 vigas transversales,
 * 2 largueros longitudinales y 2 arriostramientos en cruz laterales) coordinados al milímetro.
 */
export function createPortalFrameElements(
  existingItems: StructuralElement[],
  opts: PortalFrameOptions = {}
): StructuralElement[] {
  const [ox, oy, oz] = opts.origin ?? [0, 0, 0];
  const widthMm = opts.widthMm ?? 2400;
  const bayLengthMm = opts.bayLengthMm ?? 4000;
  const tosMm = opts.tosMm ?? 3200;
  const pedestalTopMm = opts.pedestalTopMm ?? 200;
  const columnProfileId = opts.columnProfileId ?? 'HEB200';
  const beamProfileId = opts.beamProfileId ?? 'IPE200';
  const braceProfileId = opts.braceProfileId ?? 'UPN140';

  const colProf = getSteelProfile(columnProfileId);
  const beamProf = getSteelProfile(beamProfileId);
  const colH = Math.max(800, tosMm - pedestalTopMm);
  const halfL = bayLengthMm / 2;
  const halfW = widthMm / 2;
  const footSize = Math.round(Math.max(900, colProf.depthMm * 4.5) / 50) * 50;

  let nFnd = existingItems.filter((i) => i.kind === 'footing').length;
  let nCol = existingItems.filter((i) => i.kind === 'column').length;
  let nBm = existingItems.filter((i) => i.kind === 'beam').length;
  let nBr = existingItems.filter((i) => i.kind === 'brace').length;

  const out: StructuralElement[] = [];

  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const cx = ox + sx * halfL;
      const cy = oy + sy * halfW;
      out.push(
        createStructureFromPreset('footing', nFnd++, {
          position: [cx, cy, oz + pedestalTopMm],
          lengthMm: footSize,
          widthMm: footSize,
          heightMm: 700
        })
      );
      out.push(
        createStructureFromPreset('column', nCol++, {
          position: [cx, cy, oz + pedestalTopMm],
          rotationDeg: 0,
          profileId: columnProfileId,
          heightMm: colH,
          hasBasePlate: true
        })
      );
    }
  }

  // Dos vigas transversales (rotadas 90°, en X = ±halfL) con cara superior en TOS
  for (const sx of [-1, 1]) {
    out.push(
      createStructureFromPreset('beam', nBm++, {
        position: [ox + sx * halfL, oy, oz + tosMm],
        rotationDeg: 90,
        profileId: beamProfileId,
        lengthMm: widthMm
      })
    );
  }

  // Dos largueros longitudinales (en Y = ±halfW) alineados bajo las vigas transversales si es necesario o en el mismo TOS
  for (const sy of [-1, 1]) {
    out.push(
      createStructureFromPreset('beam', nBm++, {
        position: [ox, oy + sy * halfW, oz + tosMm],
        rotationDeg: 0,
        profileId: beamProfileId,
        lengthMm: bayLengthMm
      })
    );
    // Arriostramientos laterales entre las columnas en ambos costados Y = ±halfW
    out.push(
      createStructureFromPreset('brace', nBr++, {
        position: [ox, oy + sy * halfW, oz + pedestalTopMm],
        rotationDeg: 0,
        profileId: braceProfileId,
        lengthMm: bayLengthMm,
        heightMm: Math.max(600, colH - beamProf.depthMm),
        braceStyle: 'x_brace'
      })
    );
  }

  return out;
}

/** Dimensiones de zapata y pedestal derivadas del elemento footing */
export function footingDimensions(item: StructuralElement): {
  slabH: number;
  pedH: number;
  pedL: number;
  pedW: number;
} {
  const totalH = Math.max(200, item.heightMm);
  const slabH = Math.round(totalH * 0.45);
  const pedH = Math.max(80, totalH - slabH);
  const pedL = Math.min(item.lengthMm, Math.max(400, Math.round(item.lengthMm * 0.5)));
  const pedW = Math.min(item.widthMm, Math.max(400, Math.round(item.widthMm * 0.5)));
  return { slabH, pedH, pedL, pedW };
}

/** Caja envolvente local respecto a `item.position` y `item.rotationDeg` (mm, Z-up) */
export function structureLocalBounds(item: StructuralElement): { min: THREE.Vector3; max: THREE.Vector3 } {
  if (item.kind === 'column') {
    const prof = getSteelProfile(item.profileId);
    const pad = item.hasBasePlate !== false ? 80 : 0;
    const hx = prof.depthMm / 2 + pad;
    const hy = prof.widthMm / 2 + pad;
    return {
      min: new THREE.Vector3(-hx, -hy, 0),
      max: new THREE.Vector3(hx, hy, Math.max(100, item.heightMm))
    };
  }
  if (item.kind === 'beam') {
    const prof = getSteelProfile(item.profileId);
    const hl = item.lengthMm / 2;
    const hy = prof.widthMm / 2;
    return {
      min: new THREE.Vector3(-hl, -hy, -prof.depthMm),
      max: new THREE.Vector3(hl, hy, 0)
    };
  }
  if (item.kind === 'brace') {
    const prof = getSteelProfile(item.profileId);
    const hl = item.lengthMm / 2;
    const hy = Math.max(prof.widthMm, prof.depthMm) / 2;
    return {
      min: new THREE.Vector3(-hl, -hy, 0),
      max: new THREE.Vector3(hl, hy, Math.max(100, item.heightMm))
    };
  }
  if (item.kind === 'footing') {
    return {
      min: new THREE.Vector3(-item.lengthMm / 2, -item.widthMm / 2, -Math.max(200, item.heightMm)),
      max: new THREE.Vector3(item.lengthMm / 2, item.widthMm / 2, 0)
    };
  }
  // sleeper
  return {
    min: new THREE.Vector3(-item.lengthMm / 2, -item.widthMm / 2, -Math.max(100, item.heightMm)),
    max: new THREE.Vector3(item.lengthMm / 2, item.widthMm / 2, 0)
  };
}

export function structureWorldBounds(item: StructuralElement): [THREE.Vector3, THREE.Vector3] {
  const local = structureLocalBounds(item);
  const rad = THREE.MathUtils.degToRad(item.rotationDeg || 0);
  const mat = new THREE.Matrix4().makeRotationZ(rad).setPosition(item.position[0], item.position[1], item.position[2]);
  const box = new THREE.Box3();
  for (const x of [local.min.x, local.max.x]) {
    for (const y of [local.min.y, local.max.y]) {
      for (const z of [local.min.z, local.max.z]) {
        box.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(mat));
      }
    }
  }
  return [box.min, box.max];
}

/** Peso nominal estimado (kg): acero por kg/m de perfil, hormigón armado a 2400 kg/m³ */
export function structureWeightKg(item: StructuralElement): number {
  if (item.kind === 'column') {
    const prof = getSteelProfile(item.profileId);
    const bar = (item.heightMm / 1000) * prof.weightKgPerM;
    const plate = item.hasBasePlate !== false ? 12 : 0;
    return Math.round((bar + plate) * 10) / 10;
  }
  if (item.kind === 'beam') {
    const prof = getSteelProfile(item.profileId);
    return Math.round((item.lengthMm / 1000) * prof.weightKgPerM * 10) / 10;
  }
  if (item.kind === 'brace') {
    const prof = getSteelProfile(item.profileId);
    const diagM = Math.hypot(item.lengthMm, item.heightMm) / 1000;
    const count = item.braceStyle === 'single' ? 1 : 2;
    return Math.round(diagM * count * prof.weightKgPerM * 10) / 10;
  }
  if (item.kind === 'footing') {
    const { slabH, pedH, pedL, pedW } = footingDimensions(item);
    const volM3 = (item.lengthMm * item.widthMm * slabH + pedL * pedW * pedH) / 1e9;
    return Math.round(volM3 * 2400);
  }
  // sleeper
  const volM3 = (item.lengthMm * item.widthMm * item.heightMm) / 1e9;
  const steelCap = item.steelCap !== false ? (item.lengthMm / 1000) * (item.widthMm * 0.5 / 1000) * 0.014 * 7850 : 0;
  return Math.round(volM3 * 2400 + steelCap);
}
