import type { SupportKind, SupportMark, SupportShape } from '../../types/piping';

/** Una medida editable de un soporte, con su valor típico según el diámetro exterior del caño */
export interface SupportDimDef {
  key: string;
  label: string;
  typical: (od: number) => number;
}

export interface SupportShapeDef {
  /** Nombre en la app */
  name: string;
  hint: string;
  kind: SupportKind;
  /** Nombre en la spec de soportes de Plant 3D; si la del proyecto usa otro, se escribe a mano */
  plantType: string;
  /** Distancia típica del eje del caño al punto de apoyo */
  reach: (od: number) => number;
  dims: SupportDimDef[];
}

/** Diámetros exteriores de caño (ASME B36.10) de los tamaños de uso común, para los dummy legs */
const PIPE_OD = [21.3, 26.7, 33.4, 48.3, 60.3, 88.9, 114.3, 168.3, 219.1, 273.1, 323.9, 355.6, 406.4, 457, 508, 610];

/** Un diámetro menos que el caño, como los pone Plant 3D */
export function legDiameterFor(od: number): number {
  return [...PIPE_OD].reverse().find((d) => d < od * 0.97) ?? PIPE_OD[0];
}

const to10 = (mm: number) => Math.max(10, Math.round(mm / 10) * 10);
const plate = (od: number) => (od <= 61 ? 6 : od <= 169 ? 10 : od <= 325 ? 12 : 16);
const rod = (od: number) => (od <= 61 ? 10 : od <= 115 ? 12 : od <= 220 ? 16 : od <= 325 ? 20 : 24);

const THK: SupportDimDef = { key: 'thk', label: 'Espesor de chapa', typical: plate };
const BASE_PLATE: SupportDimDef = { key: 'plate', label: 'Lado de la placa base', typical: (od) => to10(Math.max(120, od * 1.4)) };
const POST: SupportDimDef = { key: 'post', label: 'Lado del poste', typical: (od) => to10(Math.max(50, od * 0.55)) };
const ROD: SupportDimDef = { key: 'rod', label: 'Diámetro de varilla', typical: rod };
const BAND: SupportDimDef = { key: 'band', label: 'Ancho de abrazadera', typical: (od) => to10(Math.max(30, od * 0.3)) };

/**
 * Formas de soporte de la app. Las medidas son típicas, para que el dibujo salga proporcionado:
 * no son las de un estándar y se pueden cambiar una por una.
 */
export const SUPPORT_SHAPES: Record<SupportShape, SupportShapeDef> = {
  BASE: { name: 'Apoyo base', hint: 'Cuna, poste y placa', kind: 'APOYO', plantType: 'Base Support', reach: (od) => od / 2 + 300, dims: [POST, BASE_PLATE, THK] },
  SHOE: {
    name: 'Patín',
    hint: 'Soldado, apoya en la viga',
    kind: 'APOYO',
    plantType: 'Shoe',
    reach: (od) => od / 2 + 100,
    dims: [
      { key: 'length', label: 'Largo', typical: (od) => (od <= 169 ? 250 : od <= 325 ? 300 : 400) },
      { key: 'width', label: 'Ancho', typical: (od) => to10(Math.max(80, od * 0.8)) },
      THK
    ]
  },
  DUMMY_LEG: {
    name: 'Dummy leg',
    hint: 'Caño soldado; también en codos',
    kind: 'APOYO',
    plantType: 'Dummy Leg',
    reach: (od) => od / 2 + 400,
    dims: [{ key: 'leg', label: 'Diámetro exterior de la pata', typical: legDiameterFor }, BASE_PLATE, THK]
  },
  STANCHION: {
    name: 'Stanchion',
    hint: 'Columna regulable',
    kind: 'APOYO',
    plantType: 'Stanchion',
    reach: (od) => od / 2 + 500,
    dims: [{ key: 'leg', label: 'Diámetro exterior de la columna', typical: legDiameterFor }, BASE_PLATE, THK]
  },
  GUIDE: {
    name: 'Guía',
    hint: 'Deja correr a lo largo',
    kind: 'GUIA',
    plantType: 'Guide',
    reach: (od) => od / 2 + plate(od),
    dims: [
      { key: 'gap', label: 'Luz a cada lado', typical: () => 3 },
      { key: 'length', label: 'Largo', typical: (od) => to10(Math.max(100, od)) },
      { key: 'height', label: 'Alto de los topes', typical: (od) => to10(Math.max(50, od * 0.7)) },
      THK
    ]
  },
  U_BOLT: {
    name: 'U-bolt',
    hint: 'Grampa en U sobre perfil',
    kind: 'GUIA',
    plantType: 'U-Bolt',
    reach: (od) => od / 2 + plate(od),
    dims: [ROD, { key: 'width', label: 'Ancho del perfil', typical: (od) => to10(Math.max(50, od * 0.5)) }, THK]
  },
  CLAMP: { name: 'Abrazadera', hint: 'Abulonada, sin soldar', kind: 'ANCLAJE', plantType: 'Clamp', reach: (od) => od / 2 + 100, dims: [BAND, POST, BASE_PLATE, THK] },
  ANCHOR: {
    name: 'Anclaje',
    hint: 'Punto fijo, soldado',
    kind: 'ANCLAJE',
    plantType: 'Anchor',
    reach: (od) => od / 2 + 150,
    dims: [{ key: 'length', label: 'Largo', typical: (od) => to10(Math.max(150, od * 1.2)) }, BASE_PLATE, THK]
  },
  ROD_HANGER: { name: 'Colgante de varilla', hint: 'Cuelga de la viga', kind: 'COLGANTE', plantType: 'Rod Hanger', reach: (od) => od / 2 + 600, dims: [ROD, BAND, THK] },
  SPRING_HANGER: {
    name: 'Colgante de resorte',
    hint: 'Varilla con resorte',
    kind: 'COLGANTE',
    plantType: 'Spring Hanger',
    reach: (od) => od / 2 + 800,
    dims: [
      ROD,
      { key: 'can', label: 'Diámetro del resorte', typical: (od) => to10(Math.max(90, od * 0.8)) },
      { key: 'canHeight', label: 'Alto del resorte', typical: (od) => to10(Math.max(200, od * 1.3)) },
      BAND,
      THK
    ]
  }
};

export const SHAPE_LIST = Object.keys(SUPPORT_SHAPES) as SupportShape[];

const BY_KIND: Record<SupportKind, SupportShape> = { APOYO: 'BASE', GUIA: 'GUIDE', ANCLAJE: 'ANCHOR', COLGANTE: 'ROD_HANGER' };

/** Forma de un soporte. A los marcados antes de que hubiera formas se les deduce del tipo de Plant */
export function shapeOf(mark: Pick<SupportMark, 'shape' | 'plantType' | 'kind'>): SupportShape {
  if (mark.shape) return mark.shape;
  const plant = mark.plantType?.toLowerCase();
  return SHAPE_LIST.find((s) => SUPPORT_SHAPES[s].plantType.toLowerCase() === plant && SUPPORT_SHAPES[s].kind === mark.kind) ?? BY_KIND[mark.kind];
}

/** Medidas de un soporte: las cambiadas a mano y, para el resto, las típicas del caño */
export function supportDims(mark: SupportMark, od: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of SUPPORT_SHAPES[shapeOf(mark)].dims) out[d.key] = mark.dims?.[d.key] ?? d.typical(od);
  return out;
}

/** Nombre corto para mensajes: el tag si tiene, o la forma */
export function supportLabel(mark: SupportMark): string {
  return mark.tag || SUPPORT_SHAPES[shapeOf(mark)].name.toLowerCase();
}
