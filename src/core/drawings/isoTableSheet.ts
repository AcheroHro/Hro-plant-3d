import type { PipingGraph } from '../graph/PipingGraph';
import type { Spool, SpoolCut, SpoolResult, SpoolWeld } from '../spools/spoolEngine';
import { fmtKg, GroupWeight, weightLabel } from '../weights/weights';
import { supportFrame } from '../graph/supportFrame';
import { shapeOf, SUPPORT_SHAPES } from '../supports/supportTypes';
import type { Component, SupportMark } from '../../types/piping';
import { BomRow, buildBom, Col, fmtNd, ROW, table, VALVE_TITLE, ValveRow, valveRows } from './isoTables';
import { PAPER, PaperSize, textWidth } from './sheet';
import type { SheetBuilder } from './sheetBuilder';

/**
 * Tablas del isométrico: se arman antes de dibujar, así se sabe si entran al lado del dibujo o si van
 * completas en una hoja aparte (3A el dibujo, 3B las tablas). Nunca se corta una lista.
 */

/** Tablas que se pueden incluir o no en los isométricos, en el orden en que salen */
export const ISO_TABLES = [
  { id: 'materials', label: 'Materiales' },
  { id: 'cuts', label: 'Cortes' },
  { id: 'valves', label: 'Válvulas' },
  { id: 'supports', label: 'Soportes' },
  { id: 'welds', label: 'Soldaduras' },
  { id: 'spools', label: 'Datos de spools' }
] as const;
export type IsoTableId = (typeof ISO_TABLES)[number]['id'];

/** Lo que listan las tablas de una hoja */
export interface SheetData {
  main: Component[];
  mainIds: Set<string>;
  supports: { mark: SupportMark; host: Component }[];
  bom: BomRow[];
  itemOf: Map<string, number>;
  supportItemOf: Map<string, number>;
  cuts: SpoolCut[];
  valves: ValveRow[];
  welds: SpoolWeld[];
  /** Spools con piezas en la hoja */
  spools: Spool[];
  /** Nombre corto del spool de una pieza */
  spoolName: (componentId: string) => string;
}

export function collectSheetData(
  graph: PipingGraph,
  res: SpoolResult,
  allSupports: { mark: SupportMark; host: Component }[],
  scope: { spool: Spool | null; ids: Set<string> | null; line?: string }
): SheetData {
  const { spool, ids } = scope;
  const all = Array.from(graph.components.values());
  const main = ids ? all.filter((c) => ids.has(c.id)) : all;
  const mainIds = new Set(main.map((c) => c.id));
  const supports = allSupports.filter(({ host }) => mainIds.has(host.id));
  // Junta y bulones: en el spool, si las dos bridas son suyas; en la línea, en la hoja de la primera pieza
  const ownsJoint = (a: string, z: string) => (spool ? mainIds.has(a) && mainIds.has(z) : mainIds.has(a));
  const bom = buildBom(graph, main, supports.map((s) => s.mark), ownsJoint);
  const itemOf = new Map<string, number>();
  const supportItemOf = new Map<string, number>();
  for (const r of bom) {
    r.componentIds.forEach((id) => itemOf.set(id, r.item));
    r.supportIds.forEach((id) => supportItemOf.set(id, r.item));
  }
  return {
    main,
    mainIds,
    supports,
    bom,
    itemOf,
    supportItemOf,
    cuts: (spool ? spool.cuts : res.spools.flatMap((s) => s.cuts))
      .filter((c) => mainIds.has(c.componentId))
      .sort((a, z) => a.nippleId.localeCompare(z.nippleId, 'es', { numeric: true })),
    valves: valveRows(main).sort((a, z) => (itemOf.get(a.componentId) ?? 0) - (itemOf.get(z.componentId) ?? 0)),
    welds: spool ? [...spool.shopWelds, ...spool.fieldWelds] : res.welds.filter((w) => w.componentIds.some((id) => mainIds.has(id))),
    spools: res.spools.filter((s) => s.componentIds.some((id) => mainIds.has(id))),
    // Un spool puede juntar piezas de dos líneas: si es de otra, va con el nombre entero
    spoolName: (id) => {
      const sp = res.spoolOf.get(id) ?? '';
      return scope.line && !sp.startsWith(`${scope.line}-SP`) ? sp : sp.replace(/^.*-(SP\d+)$/, '$1');
    }
  };
}

export interface TableSpec {
  id: string;
  title: string;
  /** Columnas de una fila; con `across` se repiten lado a lado */
  cols: Col[];
  rows: string[][];
  across: number;
}

export const TABLE_GAP = 1.8;
const height = (rows: number) => (rows + 2) * ROW + 1;
export const specHeight = (t: TableSpec) => height(Math.ceil(t.rows.length / t.across));

/** Renglones de envolvente y peso debajo de las tablas del spool, cuando van al lado del dibujo */
export const SPOOL_LINES_H = 8.5;

const weldPlace = (w: SpoolWeld) => (w.kind === 'SHOP' ? 'Taller' : w.kind === 'FW' ? 'Campo' : `Campo +${w.allowanceMm} mm`);

export function spoolFacts(spool: Spool, weight?: GroupWeight): [string, string][] {
  const cg = weight?.center;
  return [
    ['Envolvente', `${spool.envelopeMm.map((v) => Math.round(v)).join(' x ')} mm`],
    ['Caño', `${(spool.pipeLengthMm / 1000).toFixed(2)} m`],
    ['Peso', weight ? `${weightLabel(weight)} (lleno ${fmtKg(weight.wetKg)})` : ''],
    ['Centro de gravedad', cg ? `E ${Math.round(cg.x)} N ${Math.round(cg.y)} EL ${Math.round(cg.z)}` : '—']
  ];
}

/**
 * Tablas de una hoja para una columna de ese ancho, sin las de `hidden`. En la hoja de tablas (`separate`)
 * los datos del spool van como una tabla más.
 */
export function sheetTables(d: SheetData, spool: Spool | null, width: number, small: boolean, separate: boolean, hidden: IsoTableId[] = [], weight?: GroupWeight): TableSpec[] {
  const schW = small ? 14 : 17;
  const spoolW = Math.min(34, Math.max(19, ...d.cuts.map((c) => textWidth(d.spoolName(c.componentId), 2.35) + 3)));
  const out: TableSpec[] = [
    {
      id: 'materials',
      title: 'LISTA DE MATERIALES',
      across: 1,
      cols: [
        { h: 'It', w: 7, align: 'c' },
        { h: 'Cant', w: 13, align: 'r' },
        { h: 'ND', w: 13, align: 'c' },
        { h: 'Sch/Cl', w: schW, align: 'c' },
        { h: 'Descripción', w: width - 33 - schW, align: 'l' }
      ],
      rows: d.bom.map((r) => [String(r.item), r.qty, r.nd, r.schClass, r.description])
    },
    {
      id: 'cuts',
      title: 'LISTA DE CORTES',
      across: 1,
      cols: [
        { h: 'Corte', w: 15, align: 'c' },
        ...(spool ? [] : [{ h: 'Spool', w: spoolW, align: 'c' as const }]),
        { h: 'ND', w: 13, align: 'c' },
        { h: 'Largo mm', w: 18, align: 'r' },
        { h: 'Extremos', w: width - 46 - (spool ? 0 : spoolW), align: 'l' }
      ],
      rows: d.cuts.map((c) => [
        c.nippleId,
        ...(spool ? [] : [d.spoolName(c.componentId)]),
        fmtNd(c.nominalDiameter),
        `${Math.round(c.cutLengthMm)}${c.allowanceMm ? '*' : ''}`,
        `${c.endFinish1} / ${c.endFinish2}`
      ])
    },
    {
      id: 'valves',
      title: VALVE_TITLE,
      across: 1,
      cols: [
        { h: 'It', w: 7, align: 'c' },
        { h: 'Cant', w: 13, align: 'r' },
        { h: 'ND', w: 13, align: 'c' },
        { h: 'Largo mm', w: 18, align: 'r' },
        { h: 'Descripción', w: width - 51, align: 'l' }
      ],
      rows: d.valves.map((v) => [String(d.itemOf.get(v.componentId) ?? ''), String(v.qty), v.nd, v.length, v.description])
    },
    {
      id: 'supports',
      title: 'TABLA DE SOPORTES',
      across: 1,
      cols: [
        { h: 'Tag', w: 19, align: 'l' },
        { h: 'Tipo', w: width - 77, align: 'l' },
        { h: 'ND', w: 12, align: 'c' },
        { h: 'Eje EL', w: 22, align: 'r' },
        { h: 'Apoyo', w: 24, align: 'r' }
      ],
      rows: d.supports.map(({ mark, host }) => {
        const frame = supportFrame(mark, host);
        const signed = (z: number) => `${z >= 0 ? '+' : ''}${Math.round(z)}`;
        return [
          mark.tag || '—',
          SUPPORT_SHAPES[shapeOf(mark)].name,
          fmtNd(host.parameters.nominalDiameter),
          signed(mark.position.z),
          mark.pointZ !== undefined ? signed(mark.pointZ) : frame ? `H=${Math.round(frame.reachMm)}` : '—'
        ];
      })
    }
  ];
  {
    const withSpool = !spool;
    const min = withSpool ? 92 : 46;
    const across = Math.max(1, Math.min(Math.floor(width / min), small ? 2 : 3, Math.ceil(d.welds.length / 6)));
    const w = width / across;
    const nameW = withSpool ? Math.min(38, Math.max(19, ...d.welds.map((x) => textWidth(x.spoolIds.join(' + '), 2.35) + 3))) : 0;
    const short = (x: SpoolWeld) => [...new Set(x.spoolIds.map((id) => id.replace(/^.*-(SP\d+)$/, '$1')))].join(' + ');
    out.push({
      id: 'welds',
      title: spool ? `SOLDADURAS (${spool.weldInches} pulg-diám taller)` : 'SOLDADURAS',
      across,
      cols: [
        { h: 'N°', w: 16, align: 'l' },
        { h: 'Tipo', w: 11, align: 'c' },
        { h: 'ND', w: 11, align: 'c' },
        ...(withSpool ? [{ h: 'Spool', w: nameW, align: 'c' as const }] : []),
        { h: 'Lugar', w: w - 38 - nameW, align: 'l' }
      ],
      rows: d.welds.map((x) => [x.number, x.type, fmtNd(x.nominalDiameter), ...(withSpool ? [short(x)] : []), weldPlace(x)])
    });
  }
  if (!spool) {
    out.push({
      id: 'spools',
      title: 'RESUMEN DE SPOOLS',
      across: 1,
      cols: [
        { h: 'Spool', w: 38, align: 'l' },
        { h: 'Cortes', w: 14, align: 'r' },
        { h: 'Sold.', w: 14, align: 'r' },
        { h: 'Envolvente mm', w: width - 66, align: 'r' }
      ],
      rows: d.spools.map((s) => [s.id, String(s.cuts.length), String(s.shopWelds.length), s.envelopeMm.map((v) => Math.round(v)).join('x')])
    });
  } else if (separate) {
    out.push({
      id: 'spools',
      title: 'DATOS DEL SPOOL',
      across: 1,
      cols: [
        { h: 'Dato', w: 38, align: 'l' },
        { h: 'Valor', w: width - 38, align: 'l' }
      ],
      rows: spoolFacts(spool, weight)
    });
  }
  // La de materiales va aunque la hoja no tenga piezas
  return out.filter((t) => !(hidden as string[]).includes(t.id) && (t.id === 'materials' || t.rows.length > 0));
}

/** Dibuja las filas `from`..`to` de una tabla; con varias columnas se lee de arriba abajo y después al costado */
export function drawSpec(b: SheetBuilder, x: number, y: number, width: number, t: TableSpec, from = 0, to = t.rows.length): number {
  const part = t.rows.slice(from, to);
  const lines = Math.ceil(part.length / t.across);
  const blank = t.cols.map(() => '');
  const rows = Array.from({ length: lines }, (_, r) => Array.from({ length: t.across }, (_, c) => part[c * lines + r] ?? blank).flat());
  const cols = Array.from({ length: t.across }, () => t.cols).flat();
  return table(b, x, y, width, from > 0 ? `${t.title} (sigue)` : t.title, cols, rows, rows.length);
}

export interface TablePiece {
  page: number;
  col: number;
  /** Distancia desde el borde de arriba */
  top: number;
  table: number;
  from: number;
  to: number;
}

/** Reparte las tablas en columnas y, si hace falta, en más hojas. Una tabla que no entra sigue en la columna de al lado */
export function flowTables(tables: TableSpec[], columns: number, colHeight: number): TablePiece[] {
  const out: TablePiece[] = [];
  let slot = 0;
  let top = 0;
  tables.forEach((t, table) => {
    let from = 0;
    do {
      const room = Math.floor((colHeight - top - height(0)) / ROW + 1e-6);
      const left = Math.ceil((t.rows.length - from) / t.across);
      // Dos o tres filas sueltas al pie de una columna no ayudan: la tabla empieza en la siguiente
      if (top > 0 && room < Math.min(left, 4)) {
        slot++;
        top = 0;
        continue;
      }
      const lines = Math.min(left, Math.max(1, room));
      const to = Math.min(t.rows.length, from + lines * t.across);
      out.push({ page: Math.floor(slot / columns), col: slot % columns, top, table, from, to });
      top += height(lines) + TABLE_GAP;
      from = to;
    } while (from < t.rows.length);
  });
  return out;
}

/** Columnas de tablas por hoja */
export const TABLE_COLUMNS: Record<PaperSize, number> = { A4: 2, A3: 2, A2: 3, A1: 4 };

/** Reparte tablas en hojas enteras de ese papel, dejando abajo la franja del rótulo */
export function tablePages(make: (width: number) => TableSpec[], size: PaperSize, margin: number, strip: number) {
  const paper = PAPER[size];
  const columns = TABLE_COLUMNS[size];
  const gap = 3;
  const width = (paper.width - 2 * margin - gap * (columns - 1)) / columns;
  const tables = make(width);
  const pieces = flowTables(tables, columns, paper.height - 2 * margin - strip - 2);
  const draw = (b: SheetBuilder, page: number) => {
    for (const p of pieces) if (p.page === page) drawSpec(b, margin + p.col * (width + gap), paper.height - margin - p.top, width, tables[p.table], p.from, p.to);
  };
  return { pages: pieces.length ? pieces[pieces.length - 1].page + 1 : 0, draw };
}

/** «HOJA 1B», «HOJAS 1B, 1C Y 1D» */
export function sheetList(labels: string[]): string {
  const last = labels[labels.length - 1];
  return labels.length > 1 ? `HOJAS ${labels.slice(0, -1).join(', ')} Y ${last}` : `HOJA ${last}`;
}
