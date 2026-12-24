import { isFaceEnd, type PipingGraph } from '../graph/PipingGraph';
import { fittingCenter } from '../graph/fittingCenter';
import { SUPPORT_SHAPES } from '../supports/supportTypes';
import { Spool } from '../spools/spoolEngine';
import { Component, ComponentType, SupportKind, SupportMark } from '../../types/piping';
import type { IsoSheetOptions } from './isoSheet';
import { fitText } from './sheet';
import { SheetBuilder } from './sheetBuilder';

/** Columna derecha del isométrico: lista de materiales, tablas y rótulo */

export const ROW = 3.9;
const FONT = 2.35;

const ORDER: (ComponentType | 'SUPPORT')[] = [
  'PIPE',
  'ELBOW',
  'TEE',
  'CROSS',
  'REDUCER',
  'OLET',
  'COUPLING',
  'CAP',
  'FLANGE',
  'GASKET',
  'BOLT_SET',
  'VALVE',
  'INSTRUMENT',
  'SUPPORT',
  'MISC'
];
const TYPE_LABEL: Record<string, string> = {
  PIPE: 'Caño',
  ELBOW: 'Codo',
  TEE: 'Tee',
  CROSS: 'Cruz',
  REDUCER: 'Reducción',
  OLET: 'Olet',
  COUPLING: 'Cupla',
  CAP: 'Tapón',
  FLANGE: 'Brida',
  GASKET: 'Junta',
  BOLT_SET: 'Bulones',
  VALVE: 'Válvula',
  INSTRUMENT: 'Instrumento',
  SUPPORT: 'Soporte',
  MISC: 'Varios'
};
const SUPPORT_DESC: Record<SupportKind, string> = {
  APOYO: 'Soporte apoyo / patín',
  GUIA: 'Soporte guía lateral',
  ANCLAJE: 'Soporte punto fijo / anclaje',
  COLGANTE: 'Soporte colgante c/ varilla'
};

export const fmtNd = (nd: number) => {
  const whole = Math.floor(nd + 1e-9);
  const frac = nd - whole;
  const f = Math.abs(frac - 0.5) < 1e-3 ? '1/2' : Math.abs(frac - 0.25) < 1e-3 ? '1/4' : Math.abs(frac - 0.75) < 1e-3 ? '3/4' : '';
  if (!f) return `${Number(nd.toFixed(3))}"`;
  return whole ? `${whole}-${f}"` : `${f}"`;
};

export interface BomRow {
  item: number;
  type: ComponentType | 'SUPPORT';
  description: string;
  nd: string;
  schClass: string;
  qty: string;
  componentIds: string[];
  supportIds: string[];
}
export interface ValveRow {
  componentId: string;
  qty: number;
  nd: string;
  length: string;
  description: string;
}

/** Largo de cada válvula entre extremos (en un PCF importado, el que trae el archivo): las cotas van al centro y no lo muestran */
export function valveRows(comps: Component[]): ValveRow[] {
  const rows = new Map<string, ValveRow>();
  for (const c of comps) {
    const center = c.type === 'VALVE' ? fittingCenter(c) : null;
    if (!center) continue;
    const [a, z] = c.ports.map((p) => p.position);
    const [toA, toZ, whole] = [center.distanceTo(a), center.distanceTo(z), a.distanceTo(z)];
    // En una válvula angular van las dos medidas, del cruce de ejes a cada cara
    const length = toA + toZ - whole < 0.5 ? String(Math.round(whole)) : `${Math.round(toA)} x ${Math.round(toZ)}`;
    const nd = fmtNd(c.parameters.nominalDiameter);
    const description = c.parameters.description || `${TYPE_LABEL.VALVE} ${nd}`;
    const key = `${nd}|${length}|${description}`;
    const row = rows.get(key);
    if (row) row.qty++;
    else rows.set(key, { componentId: c.id, qty: 1, nd, length, description });
  }
  return [...rows.values()];
}
export const VALVE_TITLE = 'VÁLVULAS (largo entre extremos)';

/** Extrae el schedule o rating (SCH/CLASS) de un componente para el BOM */
function schClassOf(c: Component): string {
  const p = c.parameters;
  if (c.type !== 'PIPE') {
    // En los PCF importados la clase viene en la descripción (CL150, #300, SW 3000, SCH40)
    const text = `${p.description ?? ''} ${p.familyDescription ?? ''}`;
    const hit = text.match(/(?:\bCL(?:ASS|ASE)?\s*|#\s*)(\d{2,4})\b/i) ?? text.match(/\b(2000|3000|6000|9000)\b/);
    if (hit) return hit[1];
    const sch = text.match(/\bSCH\s*\.?\s*(\d+S?|STD|XS|XXS)\b/i);
    if (sch) return sch[1].toUpperCase();
  }
  const cls = p.pressureClass || c.ports.find((q) => q.pressureClass)?.pressureClass;
  // Un schedule supuesto no se escribe en el plano: mejor en blanco que equivocado
  if (c.type === 'PIPE' && p.scheduleAssumed) return '—';
  const sch = p.scheduleAssumed ? undefined : p.schedule || c.ports.find((q) => q.schedule)?.schedule;
  if (c.type === 'PIPE') return (sch || '').replace(/^SCH\s*/i, '') || 'STD';
  if (cls && cls !== '0') return cls;
  if (sch) return sch.replace(/^SCH\s*/i, '');
  return '—';
}

export function buildBom(graph: PipingGraph, comps: Component[], supports: SupportMark[], ownsJoint: (a: string, b: string) => boolean): BomRow[] {
  const groups = new Map<string, BomRow & { lengthMm: number; count: number }>();
  for (const c of comps) {
    const p = c.parameters;
    const desc = p.description || `${TYPE_LABEL[c.type] ?? c.type} ${fmtNd(p.nominalDiameter)}`;
    const nd = p.reducedNominalDiameter ? `${fmtNd(p.nominalDiameter)}x${fmtNd(p.reducedNominalDiameter)}` : fmtNd(p.nominalDiameter);
    const schClass = schClassOf(c);
    const key = `${c.type}|${desc}|${nd}|${schClass}`;
    const g = groups.get(key) ?? {
      item: 0,
      type: c.type,
      description: desc,
      nd,
      schClass,
      qty: '',
      componentIds: [],
      supportIds: [],
      lengthMm: 0,
      count: 0
    };
    g.componentIds.push(c.id);
    g.count++;
    if (c.type === 'PIPE') g.lengthMm += c.ports.length >= 2 ? c.ports[0].position.distanceTo(c.ports[1].position) : 0;
    groups.set(key, g);
  }
  // Juntas y bulones: una por unión bridada de las piezas de la hoja
  for (const j of graph.joints.values()) {
    if (j.type !== 'FLANGED') continue;
    const pa = graph.ports.get(j.portAId);
    const pb = graph.ports.get(j.portBId);
    if (!pa || !pb || !ownsJoint(pa.componentId, pb.componentId)) continue;
    const src = [graph.components.get(pa.componentId), graph.components.get(pb.componentId)].find((c) => c?.parameters.gasketDescription);
    const nd = fmtNd(Math.min(pa.nominalDiameter, pb.nominalDiameter));
    const classOf = (id: string) => {
      const c = graph.components.get(id);
      const v = c ? schClassOf(c) : '';
      return Number(v) >= 125 ? v : '';
    };
    const cls = pa.pressureClass || pb.pressureClass || classOf(pa.componentId) || classOf(pb.componentId) || '—';
    for (const [type, desc] of [
      ['GASKET', src?.parameters.gasketDescription || `Junta ${nd}`],
      ['BOLT_SET', src?.parameters.boltSetDescription || `Juego de bulones ${nd}`]
    ] as const) {
      const key = `${type}|${desc}|${nd}|${cls}`;
      const g = groups.get(key) ?? {
        item: 0,
        type: type as ComponentType,
        description: desc,
        nd,
        schClass: cls,
        qty: '',
        componentIds: [],
        supportIds: [],
        lengthMm: 0,
        count: 0
      };
      g.count++;
      groups.set(key, g);
    }
  }
  // Juntas y bulones de conexión contra boquilla de equipo (solo en la hoja de línea, igual que el montaje)
  for (const c of comps) {
    for (const port of c.ports) {
      if (port.connectedJointId || !port.nozzleConnection || !isFaceEnd(port)) continue;
      if (!ownsJoint(c.id, '__equipment__')) continue;
      const nd = fmtNd(port.nominalDiameter);
      const cls = port.pressureClass || port.nozzleConnection.pressureClass || schClassOf(c) || '—';
      for (const [type, desc] of [
        ['GASKET', c.parameters.gasketDescription || `Junta ${nd}`],
        ['BOLT_SET', c.parameters.boltSetDescription || `Juego de bulones ${nd}`]
      ] as const) {
        const key = `${type}|${desc}|${nd}|${cls}`;
        const g = groups.get(key) ?? {
          item: 0,
          type: type as ComponentType,
          description: desc,
          nd,
          schClass: cls,
          qty: '',
          componentIds: [],
          supportIds: [],
          lengthMm: 0,
          count: 0
        };
        g.count++;
        groups.set(key, g);
      }
    }
  }
  // Soportes del modelo
  for (const sup of supports) {
    const host = graph.supportHost(sup);
    const nd = host ? fmtNd(host.parameters.nominalDiameter) : '—';
    const shape = sup.shape && SUPPORT_SHAPES[sup.shape].name;
    const desc = shape ? `Soporte ${shape.toLowerCase()}${sup.plantType ? ` (${sup.plantType})` : ''}` : sup.plantType ? `${sup.plantType} (${SUPPORT_DESC[sup.kind]})` : SUPPORT_DESC[sup.kind];
    const key = `SUPPORT|${desc}|${nd}`;
    const g = groups.get(key) ?? {
      item: 0,
      type: 'SUPPORT',
      description: desc,
      nd,
      schClass: '—',
      qty: '',
      componentIds: [],
      supportIds: [],
      lengthMm: 0,
      count: 0
    };
    g.supportIds.push(sup.id);
    g.count++;
    groups.set(key, g);
  }

  const rows = Array.from(groups.values()).sort((a, z) => ORDER.indexOf(a.type) - ORDER.indexOf(z.type) || a.nd.localeCompare(z.nd));
  return rows.map((r, i) => ({
    item: i + 1,
    type: r.type,
    description: r.description,
    nd: r.nd,
    schClass: r.schClass,
    qty: r.type === 'PIPE' ? `${(r.lengthMm / 1000).toFixed(2)} m` : String(r.count),
    componentIds: r.componentIds,
    supportIds: r.supportIds
  }));
}

export interface Col {
  h: string;
  w: number;
  align: 'l' | 'c' | 'r';
}

/** Tabla estilo Plant 3D con encabezado y bordes azules/técnicos. `rest`: dónde ver las filas que no entran */
export function table(b: SheetBuilder, x: number, yTop: number, width: number, title: string, cols: Col[], rows: string[][], maxRows: number, rest = ''): number {
  let y = yTop;
  b.rect(x, y - ROW - 1, width, ROW + 1, 0.35, 'TABLE');
  b.text([x + width / 2, y - ROW + 0.15], title, 2.35, 'TABLE', { align: 'c', bold: true });
  y -= ROW + 1;
  const shown = rows.slice(0, maxRows);
  const drawRow = (cells: string[], header: boolean) => {
    let cx = x;
    cells.forEach((cell, i) => {
      const c = cols[i];
      const txt = fitText(cell, FONT, c.w - 1.4, header);
      const tx = c.align === 'l' ? cx + 0.7 : c.align === 'r' ? cx + c.w - 0.7 : cx + c.w / 2;
      b.text([tx, y - ROW + 1.05], txt, FONT, header ? 'TABLE' : 'TABLE_TEXT', { align: c.align, bold: header });
      cx += c.w;
    });
    b.line([x, y - ROW], [x + width, y - ROW], header ? 0.28 : 0.12, 'TABLE');
    y -= ROW;
  };
  const top = y;
  drawRow(cols.map((c) => c.h), true);
  shown.forEach((r) => drawRow(r, false));
  if (rows.length > maxRows) {
    b.text([x + 1, y - ROW + 1.05], `+${rows.length - maxRows} fila${rows.length - maxRows === 1 ? '' : 's'} más${rest ? `: ${rest}` : ''}`, FONT, 'TABLE_TEXT');
    b.line([x, y - ROW], [x + width, y - ROW], 0.12, 'TABLE');
    y -= ROW;
  }
  let cx = x;
  b.line([x, top], [x, y], 0.35, 'TABLE');
  for (const c of cols) {
    cx += c.w;
    b.line([cx, top], [cx, y], c === cols[cols.length - 1] ? 0.35 : 0.12, 'TABLE');
  }
  b.line([x, y], [x + width, y], 0.35, 'TABLE');
  return y;
}

type TitleOptions = Pick<IsoSheetOptions, 'project' | 'drawnBy' | 'date' | 'revision' | 'insulationMm'>;

const titleCell = (b: SheetBuilder, x: number, y: number, w: number, h: number, label: string, value: string, big = false) => {
  b.rect(x, y, w, h, 0.18, 'FRAME');
  b.text([x + 1, y + h - 1.9], label, 1.5, 'FADED');
  b.text([x + 1, y + 1.15], fitText(value, big ? 2.9 : 2.25, w - 2, big), big ? 2.9 : 2.25, 'TEXT', { bold: big });
};

/** Datos del rótulo; línea, spec y diámetros salen de `comps` */
function titleValues(graph: PipingGraph, comps: Component[], spool: Spool | null, o: TitleOptions) {
  const lines = new Set(comps.map((c) => c.parameters.lineNumber || graph.activeLineNumber));
  return {
    specs: Array.from(new Set(comps.map((c) => c.specCode).filter(Boolean))).join(', ') || graph.activeSpec,
    nds: Array.from(new Set(comps.map((c) => c.parameters.nominalDiameter)))
      .sort((a, z) => z - a)
      .map(fmtNd)
      .join(', '),
    line: spool?.lineNumber ?? (lines.size > 1 ? `${lines.size} líneas` : [...lines][0] || graph.activeLineNumber),
    insul: o.insulationMm && o.insulationMm > 0 ? `${o.insulationMm} mm` : 'Sin aislación',
    drawnBy: o.drawnBy || 'Achero Plant 3D',
    date: o.date || new Date().toLocaleDateString('es-AR')
  };
}

/** Celda de rótulo: título, valor, ancho relativo y si va destacada */
export type TitleCell = [label: string, value: string, share: number, big?: boolean];

/** Rótulo armado por filas, de arriba abajo */
export function titleRows(b: SheetBuilder, x: number, y: number, w: number, h: number, rows: TitleCell[][]) {
  const rowH = h / rows.length;
  b.rect(x, y, w, h, 0.5, 'FRAME');
  rows.forEach((cells, i) => {
    const sum = cells.reduce((n, c) => n + c[2], 0);
    let cx = x;
    for (const [label, value, share, big] of cells) {
      const cw = (w * share) / sum;
      titleCell(b, cx, y + rowH * (rows.length - 1 - i), cw, rowH, label, value, big);
      cx += cw;
    }
  });
}

/** Rótulo en franja, de lado a lado: para las hojas sin columna de tablas */
export function titleStrip(b: SheetBuilder, x: number, y: number, w: number, h: number, graph: PipingGraph, comps: Component[], spool: Spool | null, title: string, o: TitleOptions) {
  const v = titleValues(graph, comps, spool, o);
  titleRows(b, x, y, w, h, [
    [['PROYECTO', o.project || '—', 2, true], ['PLANO', title, 3, true]],
    [['LÍNEA', v.line, 3], ['SPEC', v.specs, 3], ['DIÁMETROS', v.nds, 2], ['AISLACIÓN', v.insul, 2]],
    [['DIBUJÓ', v.drawnBy, 3], ['FECHA', v.date, 2], ['ESCALA', 'S/E (N.T.S.)', 2], ['REVISIÓN', o.revision || '0', 1.3], ['HOJA', '#HOJA#', 1.7]]
  ]);
}

export function titleBlock(
  b: SheetBuilder,
  x: number,
  y: number,
  w: number,
  h: number,
  graph: PipingGraph,
  /** Piezas de las que sale el número de línea, la spec y los diámetros */
  comps: Component[],
  spool: Spool | null,
  title: string,
  o: TitleOptions,
  scale = 'S/E (N.T.S.)'
) {
  b.rect(x, y, w, h, 0.5, 'FRAME');
  const { specs, nds, line, insul, drawnBy, date } = titleValues(graph, comps, spool, o);
  const rowH = h / 6;
  const cell = (cx: number, cy: number, cw: number, label: string, value: string, big = false) => titleCell(b, cx, cy, cw, rowH, label, value, big);
  const half = w / 2;
  const third = w / 3;
  cell(x, y + rowH * 5, w, 'PROYECTO', o.project || '—', true);
  cell(x, y + rowH * 4, w, 'PLANO', title, true);
  cell(x, y + rowH * 3, half, 'LÍNEA', line);
  cell(x + half, y + rowH * 3, half, 'SPEC', specs);
  cell(x, y + rowH * 2, third, 'DIÁMETROS', nds);
  cell(x + third, y + rowH * 2, third, 'AISLACIÓN', insul);
  cell(x + third * 2, y + rowH * 2, third, 'ESCALA', scale);
  cell(x, y + rowH, half, 'DIBUJÓ', drawnBy);
  cell(x + half, y + rowH, half, 'FECHA', date);
  cell(x, y, half, 'REVISIÓN', o.revision || '0');
  b.rect(x + half, y, half, rowH, 0.18, 'FRAME');
  b.text([x + half + 1, y + rowH - 1.9], 'HOJA', 1.5, 'FADED');
  b.text([x + half + 1, y + 1.15], '#HOJA#', 2.25, 'TEXT', { bold: true });
}
