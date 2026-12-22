import type { XlsxSheet } from '../export/xlsx';
import type { PipingGraph } from '../graph/PipingGraph';
import { pieceName } from '../pieceNames';
import { SpoolResult } from '../spools/spoolEngine';
import { computeWeights, SOURCE_LABEL } from '../weights/weights';
import { ComponentType } from '../../types/piping';

/** Tabla de todas las piezas del modelo, como el Data Manager de Plant 3D */

export interface PieceRow {
  id: string;
  type: ComponentType;
  typeLabel: string;
  tag: string;
  line: string;
  spool: string;
  nd: number;
  nd2: number | null;
  schedule: string;
  pressureClass: string;
  description: string;
  spec: string;
  itemCode: string;
  /** Largo de corte (caños) o cara a cara */
  lengthMm: number | null;
  weightKg: number | null;
  weightSource: string;
  east: number;
  north: number;
  elevation: number;
  /** Extremos sin unir */
  openEnds: number;
}

export type PieceColumn = Exclude<keyof PieceRow, 'id' | 'type'>;

export const PIECE_COLUMNS: { key: PieceColumn; header: string; width: number; numeric?: boolean }[] = [
  { key: 'typeLabel', header: 'Pieza', width: 12 },
  { key: 'tag', header: 'N.º / tag', width: 11 },
  { key: 'line', header: 'Línea', width: 18 },
  { key: 'spool', header: 'Spool', width: 22 },
  { key: 'nd', header: 'ND (pulg)', width: 10, numeric: true },
  { key: 'nd2', header: 'ND 2', width: 8, numeric: true },
  { key: 'schedule', header: 'Schedule', width: 10 },
  { key: 'pressureClass', header: 'Clase', width: 8 },
  { key: 'description', header: 'Descripción', width: 46 },
  { key: 'spec', header: 'Spec', width: 18 },
  { key: 'itemCode', header: 'Código', width: 16 },
  { key: 'lengthMm', header: 'Largo (mm)', width: 11, numeric: true },
  { key: 'weightKg', header: 'Peso (kg)', width: 10, numeric: true },
  { key: 'weightSource', header: 'Origen del peso', width: 15 },
  { key: 'east', header: 'E', width: 9, numeric: true },
  { key: 'north', header: 'N', width: 9, numeric: true },
  { key: 'elevation', header: 'EL', width: 9, numeric: true },
  { key: 'openEnds', header: 'Extremos libres', width: 15, numeric: true }
];

export function pieceRows(graph: PipingGraph, spools: SpoolResult): PieceRow[] {
  const cuts = new Map(graph.calculatePipeCutList().map((c) => [c.componentId, c]));
  const { pieces } = computeWeights(graph, spools);
  return Array.from(graph.components.values()).map((c) => {
    const weight = pieces.get(c.id);
    const p = c.parameters;
    const cut = cuts.get(c.id);
    const pts = c.ports.length ? c.ports.map((q) => q.position) : c.centerline;
    const mid = (k: 'x' | 'y' | 'z') => (pts.length ? Math.round(pts.reduce((n, v) => n + v[k], 0) / pts.length) : 0);
    const length = cut ? cut.cutLengthMm : p.faceToFace;
    return {
      id: c.id,
      type: c.type,
      typeLabel: pieceName(c.type),
      tag: cut?.nippleId ?? p.nippleTag ?? '',
      line: p.lineNumber || graph.activeLineNumber || '',
      spool: spools.spoolOf.get(c.id) ?? '',
      nd: p.nominalDiameter,
      nd2: p.reducedNominalDiameter && p.reducedNominalDiameter !== p.nominalDiameter ? p.reducedNominalDiameter : null,
      schedule: p.scheduleAssumed ? '' : p.schedule || '',
      pressureClass: p.pressureClass || c.ports.find((q) => q.pressureClass)?.pressureClass || '',
      description: p.description || p.familyDescription || '',
      spec: c.specCode || '',
      itemCode: p.itemCode || '',
      lengthMm: length ? Math.round(length * 10) / 10 : null,
      weightKg: weight?.kg != null ? Math.round(weight.kg * 100) / 100 : null,
      weightSource: weight ? SOURCE_LABEL[weight.source] : '',
      east: mid('x'),
      north: mid('y'),
      elevation: mid('z'),
      openEnds: c.ports.filter((q) => !q.connectedJointId).length
    };
  });
}

export interface PieceFilter {
  text?: string;
  type?: string;
  line?: string;
  spool?: string;
  nd?: number;
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function filterPieces(rows: PieceRow[], f: PieceFilter): PieceRow[] {
  // Todas las palabras tienen que aparecer en algún lado de la fila
  const words = plain(f.text ?? '').split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (f.type && r.type !== f.type) return false;
    if (f.line && r.line !== f.line) return false;
    if (f.spool && r.spool !== f.spool) return false;
    if (f.nd && r.nd !== f.nd) return false;
    if (!words.length) return true;
    const hay = plain([r.typeLabel, r.tag, r.line, r.spool, `${r.nd}"`, r.schedule, r.pressureClass, r.description, r.spec, r.itemCode].join(' '));
    return words.every((w) => hay.includes(w));
  });
}

export function sortPieces(rows: PieceRow[], key: PieceColumn, desc: boolean): PieceRow[] {
  const sign = desc ? -1 : 1;
  return [...rows].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    // Los vacíos van siempre al final
    const ex = x === null || x === '';
    const ey = y === null || y === '';
    if (ex || ey) return Number(ex) - Number(ey);
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * sign;
    return String(x).localeCompare(String(y), 'es', { numeric: true }) * sign;
  });
}

export function pieceSheet(rows: PieceRow[]): XlsxSheet {
  return {
    name: 'Piezas',
    columns: PIECE_COLUMNS.map(({ header, width }) => ({ header, width })),
    rows: rows.map((r) => PIECE_COLUMNS.map((c) => r[c.key]))
  };
}

export function bomSheet(graph: PipingGraph): XlsxSheet {
  return {
    name: 'Materiales',
    columns: [
      { header: 'Pieza', width: 12 },
      { header: 'Descripción', width: 50 },
      { header: 'ND (pulg)', width: 10 },
      { header: 'Cantidad', width: 10 },
      { header: 'Largo total (m)', width: 15 }
    ],
    rows: graph.calculateBillOfMaterials().map((b) => [pieceName(b.type), b.description, b.nominalDiameter, b.quantity, b.totalCutLengthMm > 0 ? Math.round(b.totalCutLengthMm) / 1000 : null])
  };
}

export function cutSheet(graph: PipingGraph): XlsxSheet {
  return {
    name: 'Cortes',
    columns: [
      { header: 'N.º de caño', width: 12 },
      { header: 'Línea', width: 18 },
      { header: 'ND (pulg)', width: 10 },
      { header: 'Largo (mm)', width: 11 },
      { header: 'Extremo 1', width: 11 },
      { header: 'Extremo 2', width: 11 },
      { header: 'Schedule', width: 10 },
      { header: 'Descripción', width: 46 }
    ],
    rows: graph.calculatePipeCutList().map((c) => [c.nippleId, c.lineNumber, c.nominalDiameter, Math.round(c.cutLengthMm * 10) / 10, c.endFinish1, c.endFinish2, c.schedule, c.description])
  };
}
