import * as THREE from 'three';

export type EquipmentKind =
  | 'vertical_tank'
  | 'horizontal_vessel'
  | 'centrifugal_pump'
  | 'heat_exchanger'
  | 'process_column'
  | 'air_cooler'
  | 'filter_strainer'
  | 'rectangular_tank'
  | 'pipe_rack';

export type NozzlePlacementKind =
  | 'radial'
  | 'top_head'
  | 'bottom_head'
  | 'front_head'
  | 'rear_head'
  | 'custom';

export interface NozzlePlacement {
  kind: NozzlePlacementKind;
  /** En equipos verticales: altura desde la base de la virola (mm). En horizontales/rectangulares: X desde el centro o altura axial (mm) */
  axialMm: number;
  /** Ángulo polar en grados (verticales: 0°=+X, 90°=+Y; horizontales: 0°=+Z arriba, 90°=+Y, 180°=-Z abajo, 270°=-Y) */
  angleDeg: number;
  /** Proyección desde la pared/cabezal exterior hasta la cara de la brida (mm) */
  projectionMm: number;
  /** Desplazamiento lateral/excentricidad opcional (mm, 0 = radial/centrado) */
  offsetMm?: number;
}

export interface EquipmentNozzle {
  id: string;
  /** Nombre corto de la boquilla (ej. N1, N2, SUCCION, DESCARGA) */
  tag: string;
  /** Posición local respecto al origen del equipo (mm, Z-up) */
  localPos: [number, number, number];
  /** Vector normal saliente local (unitario) */
  localDir: [number, number, number];
  /** Diámetro nominal en pulgadas */
  nominalDiameter: number;
  /** Clase de presión de la brida de boquilla (150, 300, 600...) */
  pressureClass?: string;
  /** Tipo de cara de brida */
  facing?: 'RF' | 'FF' | 'RTJ';
  /** Proyección del cuello desde la pared hasta la cara de brida (mm) */
  projectionMm?: number;
  /** Ubicación paramétrica (si no es custom, se recalcula al redimensionar el equipo) */
  placement?: NozzlePlacement;
}

export interface EquipmentRecord {
  id: string;
  kind: EquipmentKind;
  /** Tag industrial estilo Plant 3D (ej. TK-101, V-101, P-101, E-101, C-101, PR-101) */
  tag: string;
  /** Posición base en el mundo (mm, Z-up: z=0 es el piso) */
  position: [number, number, number];
  /** Rotación en torno al eje Z (grados) */
  rotationDeg: number;
  /** Dimensiones principales en mm (en pipe_rack/air_cooler/rectangular_tank: ancho en Y) */
  diameterMm: number;
  /** Largo en X o alto de virola en equipos verticales (mm) */
  lengthMm: number;
  /** Altura de eje, base o faldón según tipo de equipo (mm) */
  elevationMm: number;
  /** Alto de cuba para rectangular_tank (mm) */
  heightMm?: number;
  /** Niveles de apoyo BOP en mm (para Pipe Racks) */
  beamLevelsMm?: number[];
  visible: boolean;
  nozzles: EquipmentNozzle[];
}

export interface EquipmentPreset {
  kind: EquipmentKind;
  label: string;
  shortLabel: string;
  tagPrefix: string;
  description: string;
  diameterMm: number;
  lengthMm: number;
  elevationMm: number;
  heightMm?: number;
  beamLevelsMm?: number[];
  nozzles: Omit<EquipmentNozzle, 'id'>[];
}

export interface EquipmentDimDef {
  key: 'diameterMm' | 'lengthMm' | 'elevationMm' | 'heightMm';
  label: string;
  min: number;
  step: number;
}

export function isVerticalCylindrical(kind: EquipmentKind): boolean {
  return kind === 'vertical_tank' || kind === 'process_column' || kind === 'filter_strainer';
}

export function isHorizontalCylindrical(kind: EquipmentKind): boolean {
  return kind === 'horizontal_vessel' || kind === 'heat_exchanger';
}

const HEAD_BULGE = 0.35;

/**
 * Calcula la posición y normal local de una boquilla a partir de su definición paramétrica.
 */
export function computeNozzleLocalPose(
  eq: Pick<EquipmentRecord, 'kind' | 'diameterMm' | 'lengthMm' | 'elevationMm' | 'heightMm'>,
  placement: NozzlePlacement
): { localPos: [number, number, number]; localDir: [number, number, number]; projectionMm: number } {
  const r = Math.max(50, eq.diameterMm / 2);
  const L = Math.max(100, eq.lengthMm);
  const el = eq.elevationMm;
  const proj = Math.max(40, placement.projectionMm || 120);
  const off = placement.offsetMm ?? 0;
  const rad = THREE.MathUtils.degToRad(placement.angleDeg || 0);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const round = (v: number) => Math.round(v * 100) / 100;

  if (isVerticalCylindrical(eq.kind)) {
    if (placement.kind === 'top_head') {
      const zHead = el + L + r * HEAD_BULGE + proj;
      return {
        localPos: [round(off * cos), round(off * sin), round(zHead)],
        localDir: [0, 0, 1],
        projectionMm: proj
      };
    }
    if (placement.kind === 'bottom_head') {
      const zHead = el - r * HEAD_BULGE - proj;
      return {
        localPos: [round(off * cos), round(off * sin), round(zHead)],
        localDir: [0, 0, -1],
        projectionMm: proj
      };
    }
    // radial sobre la virola
    const z = el + THREE.MathUtils.clamp(placement.axialMm, 0, L);
    const nx = cos;
    const ny = sin;
    const tx = -sin;
    const ty = cos;
    return {
      localPos: [round(nx * (r + proj) + tx * off), round(ny * (r + proj) + ty * off), round(z)],
      localDir: [round(nx), round(ny), 0],
      projectionMm: proj
    };
  }

  if (isHorizontalCylindrical(eq.kind)) {
    const halfL = L / 2;
    const headExtra = eq.kind === 'heat_exchanger' ? 420 : r * HEAD_BULGE;
    if (placement.kind === 'front_head') {
      return {
        localPos: [round(halfL + headExtra + proj), round(off * sin), round(el + off * cos)],
        localDir: [1, 0, 0],
        projectionMm: proj
      };
    }
    if (placement.kind === 'rear_head') {
      const rearExtra = eq.kind === 'heat_exchanger' ? r * HEAD_BULGE : r * HEAD_BULGE;
      return {
        localPos: [round(-halfL - rearExtra - proj), round(off * sin), round(el + off * cos)],
        localDir: [-1, 0, 0],
        projectionMm: proj
      };
    }
    // radial alrededor del eje X: angleDeg=0 -> +Z arriba, 90 -> +Y, 180 -> -Z abajo, 270 -> -Y
    const x = THREE.MathUtils.clamp(placement.axialMm, -halfL, halfL);
    const ny = sin;
    const nz = cos;
    const ty = cos;
    const tz = -sin;
    return {
      localPos: [round(x), round(ny * (r + proj) + ty * off), round(el + nz * (r + proj) + tz * off)],
      localDir: [0, round(ny), round(nz)],
      projectionMm: proj
    };
  }

  if (eq.kind === 'rectangular_tank') {
    const halfL = L / 2;
    const halfW = r;
    const H = Math.max(200, eq.heightMm ?? 1500);
    if (placement.kind === 'top_head') {
      return {
        localPos: [round(THREE.MathUtils.clamp(placement.axialMm, -halfL, halfL)), round(off), round(el + H + proj)],
        localDir: [0, 0, 1],
        projectionMm: proj
      };
    }
    if (placement.kind === 'bottom_head') {
      return {
        localPos: [round(THREE.MathUtils.clamp(placement.axialMm, -halfL, halfL)), round(off), round(el - proj)],
        localDir: [0, 0, -1],
        projectionMm: proj
      };
    }
    if (placement.kind === 'front_head') {
      return {
        localPos: [round(halfL + proj), round(off), round(el + THREE.MathUtils.clamp(placement.axialMm, 0, H))],
        localDir: [1, 0, 0],
        projectionMm: proj
      };
    }
    if (placement.kind === 'rear_head') {
      return {
        localPos: [round(-halfL - proj), round(off), round(el + THREE.MathUtils.clamp(placement.axialMm, 0, H))],
        localDir: [-1, 0, 0],
        projectionMm: proj
      };
    }
    // radial en tanque rectangular: elegir cara principal según ángulo polar (0=+X, 90=+Y, 180=-X, 270=-Y)
    const z = el + THREE.MathUtils.clamp(placement.axialMm, 0, H);
    const normAng = ((placement.angleDeg % 360) + 360) % 360;
    if (normAng >= 45 && normAng < 135) {
      return {
        localPos: [round(off), round(halfW + proj), round(z)],
        localDir: [0, 1, 0],
        projectionMm: proj
      };
    }
    if (normAng >= 135 && normAng < 225) {
      return {
        localPos: [round(-halfL - proj), round(off), round(z)],
        localDir: [-1, 0, 0],
        projectionMm: proj
      };
    }
    if (normAng >= 225 && normAng < 315) {
      return {
        localPos: [round(off), round(-halfW - proj), round(z)],
        localDir: [0, -1, 0],
        projectionMm: proj
      };
    }
    return {
      localPos: [round(halfL + proj), round(off), round(z)],
      localDir: [1, 0, 0],
      projectionMm: proj
    };
  }

  if (eq.kind === 'air_cooler') {
    const halfL = L / 2;
    const zHeader = el + 280;
    if (placement.kind === 'rear_head') {
      return {
        localPos: [round(-halfL - proj), round(off), round(zHeader)],
        localDir: [-1, 0, 0],
        projectionMm: proj
      };
    }
    if (placement.kind === 'bottom_head') {
      return {
        localPos: [round(THREE.MathUtils.clamp(placement.axialMm, -halfL, halfL)), round(off), round(el - proj)],
        localDir: [0, 0, -1],
        projectionMm: proj
      };
    }
    return {
      localPos: [round(halfL + proj), round(off), round(zHeader)],
      localDir: [1, 0, 0],
      projectionMm: proj
    };
  }

  // Fallback para equipos con boquillas fijas (bomba)
  return {
    localPos: [round(cos * (r + proj)), round(sin * (r + proj)), round(el + placement.axialMm)],
    localDir: [round(cos), round(sin), 0],
    projectionMm: proj
  };
}

/** Recalcula las poses locales de todas las boquillas paramétricas de un equipo */
export function recomputeEquipmentNozzles(eq: EquipmentRecord): EquipmentRecord {
  const nozzles = eq.nozzles.map((n) => {
    if (!n.placement || n.placement.kind === 'custom') return n;
    const pose = computeNozzleLocalPose(eq, n.placement);
    return {
      ...n,
      localPos: pose.localPos,
      localDir: pose.localDir,
      projectionMm: pose.projectionMm
    };
  });
  return { ...eq, nozzles };
}

/** Etiquetas y rangos de las medidas editables para cada tipo de equipo */
export function equipmentDimensionLabels(kind: EquipmentKind): EquipmentDimDef[] {
  switch (kind) {
    case 'pipe_rack':
      return [
        { key: 'diameterMm', label: 'Ancho Y', min: 600, step: 200 },
        { key: 'lengthMm', label: 'Largo X', min: 1500, step: 500 },
        { key: 'elevationMm', label: 'Alto columnas', min: 1500, step: 200 }
      ];
    case 'air_cooler':
      return [
        { key: 'diameterMm', label: 'Ancho haz Y', min: 800, step: 200 },
        { key: 'lengthMm', label: 'Largo haz X', min: 1500, step: 200 },
        { key: 'elevationMm', label: 'Altura base', min: 1000, step: 200 }
      ];
    case 'rectangular_tank':
      return [
        { key: 'lengthMm', label: 'Largo X', min: 600, step: 200 },
        { key: 'diameterMm', label: 'Ancho Y', min: 600, step: 200 },
        { key: 'heightMm', label: 'Alto cuba', min: 400, step: 100 },
        { key: 'elevationMm', label: 'Base Z', min: 0, step: 100 }
      ];
    case 'centrifugal_pump':
      return [
        { key: 'diameterMm', label: 'Ø voluta', min: 200, step: 50 },
        { key: 'lengthMm', label: 'Largo skid', min: 600, step: 100 },
        { key: 'elevationMm', label: 'Eje bomba Z', min: 200, step: 50 }
      ];
    case 'heat_exchanger':
    case 'horizontal_vessel':
      return [
        { key: 'diameterMm', label: 'Ø casco', min: 300, step: 100 },
        { key: 'lengthMm', label: 'Largo virola', min: 600, step: 200 },
        { key: 'elevationMm', label: 'Eje EL', min: 400, step: 100 }
      ];
    default:
      return [
        { key: 'diameterMm', label: 'Ø virola', min: 300, step: 100 },
        { key: 'lengthMm', label: 'Alto virola', min: 400, step: 200 },
        { key: 'elevationMm', label: 'Faldón / Base', min: 0, step: 100 }
      ];
  }
}

export const EQUIPMENT_PRESETS: Record<EquipmentKind, EquipmentPreset> = {
  vertical_tank: {
    kind: 'vertical_tank',
    label: 'Tanque vertical',
    shortLabel: '+ Tanque vert.',
    tagPrefix: 'TK',
    description: 'Tanque cilíndrico vertical con 3 boquillas (entrada, salida y venteo)',
    diameterMm: 1400,
    lengthMm: 2600,
    elevationMm: 450,
    nozzles: [
      {
        tag: 'N1',
        localPos: [820, 0, 2350],
        localDir: [1, 0, 0],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 120,
        placement: { kind: 'radial', axialMm: 1900, angleDeg: 0, projectionMm: 120 }
      },
      {
        tag: 'N2',
        localPos: [820, 0, 800],
        localDir: [1, 0, 0],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 120,
        placement: { kind: 'radial', axialMm: 350, angleDeg: 0, projectionMm: 120 }
      },
      {
        tag: 'N3',
        localPos: [0, 0, 3380],
        localDir: [0, 0, 1],
        nominalDiameter: 2,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 85,
        placement: { kind: 'top_head', axialMm: 0, angleDeg: 0, projectionMm: 85 }
      }
    ]
  },
  horizontal_vessel: {
    kind: 'horizontal_vessel',
    label: 'Recipiente horiz.',
    shortLabel: '+ Recipiente',
    tagPrefix: 'V',
    description: 'Tambor horizontal sobre silletas con entrada superior y salida inferior',
    diameterMm: 1100,
    lengthMm: 2800,
    elevationMm: 1150,
    nozzles: [
      {
        tag: 'N1',
        localPos: [-850, 0, 1820],
        localDir: [0, 0, 1],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 120,
        placement: { kind: 'radial', axialMm: -850, angleDeg: 0, projectionMm: 120 }
      },
      {
        tag: 'N2',
        localPos: [850, 0, 480],
        localDir: [0, 0, -1],
        nominalDiameter: 3,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 120,
        placement: { kind: 'radial', axialMm: 850, angleDeg: 180, projectionMm: 120 }
      },
      {
        tag: 'N3',
        localPos: [1650, 0, 1150],
        localDir: [1, 0, 0],
        nominalDiameter: 2,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 57.5,
        placement: { kind: 'front_head', axialMm: 0, angleDeg: 0, projectionMm: 57.5 }
      }
    ]
  },
  centrifugal_pump: {
    kind: 'centrifugal_pump',
    label: 'Bomba centrífuga',
    shortLabel: '+ Bomba',
    tagPrefix: 'P',
    description: 'Bomba sobre base skid con succión horizontal y descarga vertical',
    diameterMm: 420,
    lengthMm: 1050,
    elevationMm: 420,
    nozzles: [
      {
        tag: 'N1 (Suc)',
        localPos: [560, 0, 420],
        localDir: [1, 0, 0],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'custom', axialMm: 0, angleDeg: 0, projectionMm: 140 }
      },
      {
        tag: 'N2 (Desc)',
        localPos: [360, 0, 740],
        localDir: [0, 0, 1],
        nominalDiameter: 3,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'custom', axialMm: 0, angleDeg: 0, projectionMm: 140 }
      }
    ]
  },
  heat_exchanger: {
    kind: 'heat_exchanger',
    label: 'Intercambiador',
    shortLabel: '+ Intercamb.',
    tagPrefix: 'E',
    description: 'Intercambiador casco y tubos horizontal con 4 boquillas (lado casco y tubos)',
    diameterMm: 850,
    lengthMm: 3200,
    elevationMm: 1100,
    nozzles: [
      {
        tag: 'S1',
        localPos: [-1100, 0, 1665],
        localDir: [0, 0, 1],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'radial', axialMm: -1100, angleDeg: 0, projectionMm: 140 }
      },
      {
        tag: 'S2',
        localPos: [1100, 0, 535],
        localDir: [0, 0, -1],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'radial', axialMm: 1100, angleDeg: 180, projectionMm: 140 }
      },
      {
        tag: 'T1',
        localPos: [2160, 0, 1100],
        localDir: [1, 0, 0],
        nominalDiameter: 3,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'front_head', axialMm: 0, angleDeg: 0, projectionMm: 140 }
      },
      {
        tag: 'T2',
        localPos: [1820, 0, 535],
        localDir: [0, 0, -1],
        nominalDiameter: 3,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'custom', axialMm: 0, angleDeg: 180, projectionMm: 140 }
      }
    ]
  },
  process_column: {
    kind: 'process_column',
    label: 'Columna proceso',
    shortLabel: '+ Columna',
    tagPrefix: 'C',
    description: 'Torre vertical de proceso con anillos de refuerzo y 4 boquillas',
    diameterMm: 1600,
    lengthMm: 6400,
    elevationMm: 1200,
    nozzles: [
      {
        tag: 'N1',
        localPos: [0, 0, 8040],
        localDir: [0, 0, 1],
        nominalDiameter: 6,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 160,
        placement: { kind: 'top_head', axialMm: 0, angleDeg: 0, projectionMm: 160 }
      },
      {
        tag: 'N2',
        localPos: [950, 0, 6800],
        localDir: [1, 0, 0],
        nominalDiameter: 3,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 150,
        placement: { kind: 'radial', axialMm: 5600, angleDeg: 0, projectionMm: 150 }
      },
      {
        tag: 'N3',
        localPos: [-950, 0, 4200],
        localDir: [-1, 0, 0],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 150,
        placement: { kind: 'radial', axialMm: 3000, angleDeg: 180, projectionMm: 150 }
      },
      {
        tag: 'N4',
        localPos: [950, 0, 1800],
        localDir: [1, 0, 0],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 150,
        placement: { kind: 'radial', axialMm: 600, angleDeg: 0, projectionMm: 150 }
      }
    ]
  },
  air_cooler: {
    kind: 'air_cooler',
    label: 'Aeroenfriador',
    shortLabel: '+ Aeroenfr.',
    tagPrefix: 'AC',
    description: 'Aeroenfriador elevado con estructura soporte, haz aletado y colectores',
    diameterMm: 2200,
    lengthMm: 4200,
    elevationMm: 3200,
    nozzles: [
      {
        tag: 'N1',
        localPos: [2240, 0, 3480],
        localDir: [1, 0, 0],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'front_head', axialMm: 0, angleDeg: 0, projectionMm: 140 }
      },
      {
        tag: 'N2',
        localPos: [-2240, 0, 3480],
        localDir: [-1, 0, 0],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'rear_head', axialMm: 0, angleDeg: 0, projectionMm: 140 }
      }
    ]
  },
  filter_strainer: {
    kind: 'filter_strainer',
    label: 'Filtro / Skid',
    shortLabel: '+ Filtro',
    tagPrefix: 'F',
    description: 'Filtro vertical sobre pedestal con entrada, salida opuesta y drenaje',
    diameterMm: 550,
    lengthMm: 1200,
    elevationMm: 350,
    nozzles: [
      {
        tag: 'N1',
        localPos: [415, 0, 950],
        localDir: [1, 0, 0],
        nominalDiameter: 3,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'radial', axialMm: 600, angleDeg: 0, projectionMm: 140 }
      },
      {
        tag: 'N2',
        localPos: [-415, 0, 950],
        localDir: [-1, 0, 0],
        nominalDiameter: 3,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'radial', axialMm: 600, angleDeg: 180, projectionMm: 140 }
      },
      {
        tag: 'N3',
        localPos: [0, 0, 133.75],
        localDir: [0, 0, -1],
        nominalDiameter: 1,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 120,
        placement: { kind: 'bottom_head', axialMm: 0, angleDeg: 0, projectionMm: 120 }
      }
    ]
  },
  rectangular_tank: {
    kind: 'rectangular_tank',
    label: 'Cuba rectangular',
    shortLabel: '+ Cuba rect.',
    tagPrefix: 'TK',
    description: 'Tanque prismático / cuba rectangular sobre base con entrada, descarga y rebalse',
    diameterMm: 1800,
    lengthMm: 2600,
    elevationMm: 200,
    heightMm: 1500,
    nozzles: [
      {
        tag: 'N1',
        localPos: [1440, 0, 1300],
        localDir: [1, 0, 0],
        nominalDiameter: 4,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'radial', axialMm: 1100, angleDeg: 0, projectionMm: 140 }
      },
      {
        tag: 'N2',
        localPos: [1440, 0, 450],
        localDir: [1, 0, 0],
        nominalDiameter: 3,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'radial', axialMm: 250, angleDeg: 0, projectionMm: 140 }
      },
      {
        tag: 'N3',
        localPos: [0, 1040, 1450],
        localDir: [0, 1, 0],
        nominalDiameter: 2,
        pressureClass: '150',
        facing: 'RF',
        projectionMm: 140,
        placement: { kind: 'radial', axialMm: 1250, angleDeg: 90, projectionMm: 140 }
      }
    ]
  },
  pipe_rack: {
    kind: 'pipe_rack',
    label: 'Pipe Rack',
    shortLabel: '+ Pipe Rack',
    tagPrefix: 'PR',
    description: 'Pórtico estructural metálico de 2 niveles (BOP 3000 y 4200 mm) para apoyar cañerías',
    diameterMm: 2400, // ancho entre columnas (Y)
    lengthMm: 6000, // largo total en X (2 vanos de 3 m)
    elevationMm: 4400, // altura total de columnas
    beamLevelsMm: [3000, 4200],
    nozzles: []
  }
};

export const EQUIPMENT_KIND_ORDER: EquipmentKind[] = [
  'vertical_tank',
  'horizontal_vessel',
  'centrifugal_pump',
  'heat_exchanger',
  'process_column',
  'air_cooler',
  'filter_strainer',
  'rectangular_tank',
  'pipe_rack'
];

/** Crea un equipo o estructura listo para guardar en el proyecto a partir de un preset */
export function createEquipmentFromPreset(
  kind: EquipmentKind,
  existingCount: number,
  position: [number, number, number] = [0, 0, 0],
  rotationDeg = 0
): EquipmentRecord {
  const preset = EQUIPMENT_PRESETS[kind];
  const seq = 101 + existingCount;
  const id = `eq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const eq: EquipmentRecord = {
    id,
    kind,
    tag: `${preset.tagPrefix}-${seq}`,
    position,
    rotationDeg,
    diameterMm: preset.diameterMm,
    lengthMm: preset.lengthMm,
    elevationMm: preset.elevationMm,
    heightMm: preset.heightMm,
    beamLevelsMm: preset.beamLevelsMm ? [...preset.beamLevelsMm] : undefined,
    visible: true,
    nozzles: preset.nozzles.map((n, idx) => ({
      ...n,
      placement: n.placement ? { ...n.placement } : undefined,
      id: `${id}-n${idx + 1}`
    }))
  };
  return recomputeEquipmentNozzles(eq);
}

/** Genera una boquilla nueva con tag correlativo y posición paramétrica libre */
export function createDefaultNozzle(eq: EquipmentRecord): EquipmentNozzle {
  const used = new Set(eq.nozzles.map((n) => n.tag.toUpperCase()));
  let idx = eq.nozzles.length + 1;
  while (used.has(`N${idx}`)) idx++;
  const placement: NozzlePlacement = isHorizontalCylindrical(eq.kind)
    ? { kind: 'radial', axialMm: 0, angleDeg: 90, projectionMm: 140 }
    : eq.kind === 'air_cooler'
      ? { kind: 'front_head', axialMm: 0, angleDeg: 0, projectionMm: 140, offsetMm: 300 }
      : { kind: 'radial', axialMm: Math.round(eq.lengthMm * 0.5), angleDeg: 90, projectionMm: 140 };
  const pose = computeNozzleLocalPose(eq, placement);
  return {
    id: `${eq.id}-n${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    tag: `N${idx}`,
    localPos: pose.localPos,
    localDir: pose.localDir,
    nominalDiameter: 3,
    pressureClass: '150',
    facing: 'RF',
    projectionMm: pose.projectionMm,
    placement
  };
}

/** Calcula la posición y dirección saliente de una boquilla en coordenadas del mundo (mm, Z-up) */
export function nozzleWorldPose(
  eq: EquipmentRecord,
  nozzle: EquipmentNozzle
): { position: THREE.Vector3; direction: THREE.Vector3 } {
  const rad = THREE.MathUtils.degToRad(eq.rotationDeg || 0);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const [lx, ly, lz] = nozzle.localPos;
  const [dx, dy, dz] = nozzle.localDir;

  const position = new THREE.Vector3(
    eq.position[0] + lx * cos - ly * sin,
    eq.position[1] + lx * sin + ly * cos,
    eq.position[2] + lz
  );
  const direction = new THREE.Vector3(dx * cos - dy * sin, dx * sin + dy * cos, dz).normalize();
  return { position, direction };
}

/** Caja envolvente aproximada en coordenadas del mundo (mm, Z-up) para encuadrar y resaltar */
export function equipmentLocalBounds(eq: EquipmentRecord): { min: THREE.Vector3; max: THREE.Vector3 } {
  const r = eq.diameterMm / 2;
  const L = eq.lengthMm;
  const el = eq.elevationMm;
  switch (eq.kind) {
    case 'vertical_tank':
    case 'process_column':
    case 'filter_strainer':
      return {
        min: new THREE.Vector3(-r, -r, 0),
        max: new THREE.Vector3(r, r, el + L + r * HEAD_BULGE)
      };
    case 'horizontal_vessel':
      return {
        min: new THREE.Vector3(-L / 2 - r * HEAD_BULGE, -r, 0),
        max: new THREE.Vector3(L / 2 + r * HEAD_BULGE, r, el + r)
      };
    case 'heat_exchanger':
      return {
        min: new THREE.Vector3(-L / 2 - r * HEAD_BULGE, -r, 0),
        max: new THREE.Vector3(L / 2 + 420, r, el + r)
      };
    case 'air_cooler':
      return {
        min: new THREE.Vector3(-L / 2, -r, 0),
        max: new THREE.Vector3(L / 2, r, el + 650)
      };
    case 'rectangular_tank':
      return {
        min: new THREE.Vector3(-L / 2, -r, 0),
        max: new THREE.Vector3(L / 2, r, el + (eq.heightMm ?? 1500))
      };
    case 'pipe_rack':
      return {
        min: new THREE.Vector3(-L / 2 - 140, -r - 140, 0),
        max: new THREE.Vector3(L / 2 + 140, r + 140, el)
      };
    case 'centrifugal_pump':
      return {
        min: new THREE.Vector3(-L / 2, -260, 0),
        max: new THREE.Vector3(L / 2 + 120, 260, el + r + 180)
      };
  }
}

export function equipmentWorldBounds(eq: EquipmentRecord): [THREE.Vector3, THREE.Vector3] {
  const local = equipmentLocalBounds(eq);
  const corners: THREE.Vector3[] = [];
  for (const x of [local.min.x, local.max.x]) {
    for (const y of [local.min.y, local.max.y]) {
      for (const z of [local.min.z, local.max.z]) {
        corners.push(new THREE.Vector3(x, y, z));
      }
    }
  }
  const rad = THREE.MathUtils.degToRad(eq.rotationDeg || 0);
  const mat = new THREE.Matrix4().makeRotationZ(rad).setPosition(eq.position[0], eq.position[1], eq.position[2]);
  const box = new THREE.Box3();
  for (const c of corners) box.expandByPoint(c.applyMatrix4(mat));
  return [box.min, box.max];
}
