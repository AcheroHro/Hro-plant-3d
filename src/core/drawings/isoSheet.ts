import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { isFaceEnd } from '../graph/PipingGraph';
import { computeSpools, Spool, SpoolResult, SpoolWeld } from '../spools/spoolEngine';
import { computeWeights, GroupWeight, WeightReport } from '../weights/weights';
import { Component, Port, SerializedGraphState, SupportMark } from '../../types/piping';
import { drawDimensions } from './isoDimensions';
import { flatSideLabel, reducerShape } from './reducerShape';
import { cutDiamond, drawBranchCallout, drawContinuation, drawEquipmentContinuation, drawLineTagAndFlow, drawOpenEndCallout, itemBoxCallout, placeLabel } from './isoLabels';
import { buildLayout, straightRuns } from './isoLayout';
import { drawComponent, drawFilletPair, drawNorth, drawSkewBox, drawSupport, instrumentBubble, midPoint, SkewLegLabel, symSize } from './isoSymbols';
import { computeRevisionClusters, drawRevisionClouds } from './revisionCloud';
import { titleBlock, titleStrip } from './isoTables';
import { collectSheetData, drawSpec, flowTables, IsoTableId, SheetData, sheetTables, specHeight, SPOOL_LINES_H, spoolFacts, TABLE_COLUMNS, TABLE_GAP, TableSpec } from './isoTableSheet';
import { add, len, mul, norm, sub } from './paperGeometry';
import { fitText, IsoTheme, PAPER, PaperSize, Pt, Sheet } from './sheet';
import { drawQr, spoolUrl } from './qrSymbol';
import { DrawArea, SheetBuilder } from './sheetBuilder';

/**
 * Isométricos de fabricación al estilo AutoCAD Plant 3D / Isogen:
 * - Un isométrico por número de línea (en las hojas que haga falta) y una hoja por spool.
 * - Paleta Plant 3D (marco/tablas azules, cañería rojo-naranja, cotas con flechas cerradas) o B/N.
 * - Norte rotativo (NE, NO, SE, SO) con rosa de los vientos estilo Plant 3D.
 * - Símbolos por tipo de válvula, bridas, ticks de soldadura, soportes acotados y prismas de desvío 3D.
 * - Recuadros [N] de BOM, diamantes <N-01> de corte, bloques multilínea EXTREMO LIBRE y tabla SCH/CL.
 * - Tabla de soportes en hoja y nubes de revisión vectoriales contra línea base.
 */

export type IsoNorth = 'NE' | 'NW' | 'SE' | 'SW';

export interface IsoSheetOptions {
  paper?: PaperSize;
  theme?: IsoTheme;
  north?: IsoNorth;
  project?: string;
  revision?: string;
  drawnBy?: string;
  date?: string;
  /** Espesor de aislación en mm (si > 0 figura en el rótulo) */
  insulationMm?: number;
  /** Hoja de la línea completa (por defecto sí) */
  includeLine?: boolean;
  /** Dirección de la app: si está, el plano de cada spool lleva un QR que lo abre */
  qrOrigin?: string;
  /** Repartir una línea larga en varias hojas para que se pueda leer (por defecto sí) */
  splitLine?: boolean;
  /** Tablas siempre en hoja aparte; por defecto, solo cuando no entran completas al lado del dibujo */
  separateTables?: boolean;
  /** Tablas que no van en los planos; por defecto van todas */
  hiddenTables?: IsoTableId[];
  /** Números de línea a dibujar; por defecto todos */
  lines?: string[];
  /** Spools a dibujar; por defecto todos. [] = ninguno */
  spoolIds?: string[];
  /** Línea base contra la cual dibujar nubes de revisión */
  baseline?: SerializedGraphState | null;
  /** Activar/desactivar nubes de revisión cuando exista `baseline` (por defecto sí) */
  showRevisionClouds?: boolean;
}

const COS30 = Math.cos(Math.PI / 6);
const SIN30 = 0.5;
const MARGIN = 9;

/** Proyección isométrica con orientación configurable del Norte (+Y del modelo) */
function makeIso(north: IsoNorth): (v: THREE.Vector3) => Pt {
  return (v: THREE.Vector3): Pt => {
    let rx = v.x;
    let ry = v.y;
    if (north === 'NW') {
      rx = -v.y;
      ry = v.x;
    } else if (north === 'SW') {
      rx = -v.x;
      ry = -v.y;
    } else if (north === 'SE') {
      rx = v.y;
      ry = -v.x;
    }
    return [(rx + ry) * COS30, v.z + (ry - rx) * SIN30];
  };
}

/** Piezas por hoja de línea antes de partirla en dos o más */
const MAX_PIECES: Record<PaperSize, number> = { A1: 42, A2: 30, A3: 20, A4: 12 };

/**
 * Parte una línea larga en hojas de piezas seguidas. Corta entre spools, nunca adentro de uno.
 */
export function splitLineParts(graph: PipingGraph, res: SpoolResult, max: number, all = Array.from(graph.components.keys())): Set<string>[] {
  if (all.length <= max * 1.3) return [new Set(all)];
  const units = new Map<string, string[]>();
  for (const id of all) {
    const u = res.spoolOf.get(id) ?? id;
    (units.get(u) ?? units.set(u, []).get(u)!).push(id);
  }
  const unitOf = (id: string) => res.spoolOf.get(id) ?? id;
  const adj = new Map<string, Set<string>>([...units.keys()].map((u) => [u, new Set<string>()]));
  for (const j of graph.joints.values()) {
    const a = graph.ports.get(j.portAId);
    const b = graph.ports.get(j.portBId);
    if (!a || !b) continue;
    const ua = unitOf(a.componentId);
    const ub = unitOf(b.componentId);
    if (ua !== ub && adj.has(ua) && adj.has(ub)) {
      adj.get(ua)?.add(ub);
      adj.get(ub)?.add(ua);
    }
  }
  const left = new Set(units.keys());
  const target = Math.ceil(all.length / Math.ceil(all.length / max));
  const parts: Set<string>[] = [];
  let frontier: string[] = [];
  while (left.size) {
    // Se sigue por donde terminó la hoja anterior; si no hay, por una punta de la línea
    const start =
      frontier.find((u) => left.has(u)) ?? [...left].sort((x, y) => (adj.get(x)?.size ?? 0) - (adj.get(y)?.size ?? 0))[0];
    const part = new Set<string>();
    const queue = [start];
    frontier = [];
    while (queue.length) {
      const u = queue.shift()!;
      if (!left.has(u)) continue;
      const ids = units.get(u)!;
      if (part.size && part.size + ids.length > target * 1.15) {
        frontier.push(u);
        continue;
      }
      left.delete(u);
      ids.forEach((id) => part.add(id));
      queue.push(...[...adj.get(u)!].filter((v) => left.has(v)));
    }
    parts.push(part);
  }
  // Un resto de pocas piezas no merece hoja propia: va con la hoja vecina más chica
  for (let i = parts.length - 1; i > 0; i--) {
    if (parts[i].size > max / 4) continue;
    const near = parts
      .map((p, k) => ({ p, k }))
      .filter(({ k }) => k !== i)
      .sort((x, y) => Number(touches(y.p, parts[i])) - Number(touches(x.p, parts[i])) || x.p.size - y.p.size)[0];
    parts[i].forEach((id) => near.p.add(id));
    parts.splice(i, 1);
  }
  return parts;

  function touches(p: Set<string>, q: Set<string>): boolean {
    return [...graph.joints.values()].some((j) => {
      const a = graph.ports.get(j.portAId)?.componentId ?? '';
      const b = graph.ports.get(j.portBId)?.componentId ?? '';
      return (p.has(a) && q.has(b)) || (p.has(b) && q.has(a));
    });
  }
}

const lineOf = (graph: PipingGraph, c: Component) => c.parameters.lineNumber || graph.activeLineNumber;

/** Piezas de cada número de línea, ordenadas por número */
export function piecesByLine(graph: PipingGraph): [string, string[]][] {
  const byLine = new Map<string, string[]>();
  for (const c of graph.components.values()) {
    const line = lineOf(graph, c);
    (byLine.get(line) ?? byLine.set(line, []).get(line)!).push(c.id);
  }
  if (!byLine.size) byLine.set(graph.activeLineNumber, []);
  return [...byLine].sort(([a], [b]) => a.localeCompare(b, 'es', { numeric: true }));
}

/** Juego de hojas: se sabe cuáles son de entrada, pero cada una se dibuja recién cuando se la pide */
export interface IsoSheetSet {
  names: string[];
  /** Dibuja una hoja (la segunda vez devuelve la misma) */
  sheet: (index: number) => Sheet;
}

/** Datos del modelo entero que comparten todas las hojas: se calculan una sola vez */
interface ModelData {
  res: SpoolResult;
  weights: () => WeightReport;
  supports: { mark: SupportMark; host: Component }[];
  /** Olets e injertos apoyados en cada caño */
  oletsOf: Map<string, Component[]>;
}

/** Arma todas las hojas pedidas */
export function buildIsoSheets(graph: PipingGraph, options: IsoSheetOptions = {}): Sheet[] {
  const set = planIsoSheets(graph, options);
  return set.names.map((_, i) => set.sheet(i));
}

/** Reparte el modelo en hojas sin dibujarlas: con un PCF de cientos de hojas, dibujar es lo que tarda */
export function planIsoSheets(graph: PipingGraph, options: IsoSheetOptions = {}): IsoSheetSet {
  const res = computeSpools(graph);
  let weights: WeightReport | null = null;
  const model: ModelData = {
    res,
    weights: () => (weights ??= computeWeights(graph, res)),
    supports: [...graph.supports.values()].flatMap((mark) => {
      const host = graph.supportHost(mark);
      return host ? [{ mark, host }] : [];
    }),
    oletsOf: new Map()
  };
  for (const w of res.welds) {
    if (w.type !== 'OLET') continue;
    const [headerId, oletId] = w.componentIds;
    const olet = graph.components.get(oletId)!;
    (model.oletsOf.get(headerId) ?? model.oletsOf.set(headerId, []).get(headerId)!).push(olet);
  }
  const allLines = piecesByLine(graph);
  const many = allLines.length > 1;
  const wanted = (line: string) => !options.lines || options.lines.includes(line);
  const lines = allLines.filter(([line]) => wanted(line));
  const scopes: Scope[] = [];
  if (options.includeLine ?? true) {
    const max = MAX_PIECES[options.paper ?? 'A3'];
    // Como en Plant 3D: un isométrico por número de línea, y cada uno en las hojas que necesite
    const sheetOf = new Map<string, string>();
    for (const [line, ids] of lines) {
      const parts = (options.splitLine ?? true) ? splitLineParts(graph, res, max, ids) : [new Set(ids)];
      parts.forEach((part, i) => {
        const count = parts.length > 1 ? ` (${i + 1} de ${parts.length})` : '';
        const name = many ? line : 'Línea';
        scopes.push({
          name: parts.length > 1 ? `${name} ${many ? count.trim() : i + 1}` : name,
          title: `ISOMÉTRICO DE LÍNEA${many ? ` ${line}` : ''}${count}`,
          spool: null,
          ids: many || parts.length > 1 ? part : null,
          line: many ? line : undefined,
          sheetOf
        });
        part.forEach((id) => sheetOf.set(id, `Hoja ${scopes.length}`));
      });
    }
  }
  // El recorrido salta de una línea a otra: las hojas van por línea y por número de spool
  const spools = [...res.spools].sort((a, z) => a.lineNumber.localeCompare(z.lineNumber, 'es', { numeric: true }) || a.index - z.index);
  for (const sp of spools.filter((s) => wanted(s.lineNumber) && (!options.spoolIds || options.spoolIds.includes(s.id)))) {
    scopes.push({
      // Con varias líneas el SP01 se repite: va el nombre completo
      name: many ? sp.id : sp.id.replace(/^.*-(SP\d+)$/, '$1'),
      title: `SPOOL ${sp.id}`,
      spool: sp,
      ids: new Set(sp.componentIds),
      line: many ? sp.lineNumber : undefined
    });
  }
  // Las tablas de cada hoja, sin dibujar: dicen si van al lado del dibujo o completas en una hoja aparte
  const pages: { scope: number; page: number }[] = [];
  const plans = scopes.map((scope, k) => {
    const data = collectSheetData(graph, res, model.supports, scope);
    const tablePages = options.separateTables || !sideTables(data, scope, options).fit ? tableLayout(data, scope, options).pages : 0;
    for (let page = 0; page <= tablePages; page++) pages.push({ scope: k, page });
    return { data, tablePages };
  });
  const letter = (page: number) => String.fromCharCode(65 + page);
  const drawn = new Map<number, Sheet>();
  return {
    names: pages.map(({ scope, page }) => (plans[scope].tablePages ? `${scopes[scope].name} ${letter(page)}` : scopes[scope].name)),
    sheet: (i) => {
      let sheet = drawn.get(i);
      if (!sheet) {
        const { scope: k, page } = pages[i];
        const { data, tablePages } = plans[k];
        const label = (p: number) => `${k + 1}${tablePages ? letter(p) : ''}`;
        const others = Array.from({ length: tablePages }, (_, p) => label(p + 1));
        sheet = page === 0 ? buildSheet(graph, model, scopes[k], data, options, others) : buildTableSheet(graph, model, scopes[k], data, options, page - 1, label(0));
        sheet.name = tablePages ? `${scopes[k].name} ${letter(page)}` : scopes[k].name;
        // Numeración de hojas en el rótulo: 3A el dibujo y 3B sus tablas, sin correr el número de las demás
        for (const p of sheet.prims) if (p.k === 'text' && p.s === '#HOJA#') p.s = `${label(page)} / ${scopes.length}`;
        drawn.set(i, sheet);
      }
      return sheet;
    }
  };
}

const rightWidth = (o: IsoSheetOptions) => (o.paper === 'A4' ? 110 : o.paper === 'A2' ? 165 : o.paper === 'A1' ? 185 : 148);
const titleHeight = (o: IsoSheetOptions) => (o.paper === 'A4' ? 44 : 50);
const qrSide = (scope: Scope, o: IsoSheetOptions) => (scope.spool && o.qrOrigin ? (o.paper === 'A4' ? 17 : 24) : 0);
/** Alto de la franja del rótulo en las hojas sin columna de tablas */
const stripHeight = (o: IsoSheetOptions) => (o.paper === 'A4' ? 22 : 27);

const ALLOWANCE_NOTE = '* Corte con sobrelargo para soldadura de ajuste en campo (FFW).';
const shows = (o: IsoSheetOptions, id: IsoTableId) => !o.hiddenTables?.includes(id);
/** El asterisco está en la lista de cortes: sin ella, la nota no se refiere a nada */
const allowanceNote = (data: SheetData, o: IsoSheetOptions) => (shows(o, 'cuts') && data.cuts.some((c) => c.allowanceMm) ? [ALLOWANCE_NOTE] : []);
const drawingNotes = (data: SheetData, o: IsoSheetOptions) => [
  'Cotas en mm a centro de accesorio y válvula, cara de brida, final de reducción y soporte.',
  'Isometría sin escala (N.T.S.): no medir sobre el plano.',
  ...allowanceNote(data, o)
];

/** Hasta dónde pueden bajar las tablas de la columna: las notas (y el QR) nunca se tapan */
const columnFloor = (scope: Scope, o: IsoSheetOptions, notes: number) => {
  const qr = qrSide(scope, o);
  return MARGIN + titleHeight(o) + 1.8 + notes * 3 + 2 + (qr ? qr + 3 : 0);
};

const WELDS_NOTE = 'Soldaduras: ver el plano de cada spool.';

/** Tablas al lado del dibujo, y si entran completas */
function sideTables(data: SheetData, scope: Scope, o: IsoSheetOptions): { tables: TableSpec[]; fit: boolean; notes: string[] } {
  // La nota de revisión depende del dibujo: se le guarda el renglón
  const notes = drawingNotes(data, o).length + (o.baseline && o.showRevisionClouds !== false ? 1 : 0);
  const fits = (list: TableSpec[], extraNotes: number) => {
    const used = list.reduce((n, t) => n + specHeight(t) + TABLE_GAP, -TABLE_GAP) + (scope.spool && shows(o, 'spools') ? SPOOL_LINES_H : 0);
    return PAPER[o.paper ?? 'A3'].height - MARGIN - used >= columnFloor(scope, o, notes + extraNotes);
  };
  const tables = sheetTables(data, scope.spool, rightWidth(o), o.paper === 'A4', false, o.hiddenTables);
  if (fits(tables, 0)) return { tables, fit: true, notes: [] };
  // Las soldaduras de la línea están también en los planos de spool: si salen, no hace falta otra hoja solo por ellas
  const rest = tables.filter((t) => t.id !== 'welds');
  if (!scope.spool && !o.spoolIds && rest.length && rest.length < tables.length && fits(rest, 1)) return { tables: rest, fit: true, notes: [WELDS_NOTE] };
  return { tables, fit: false, notes: [] };
}

function tableLayout(data: SheetData, scope: Scope, o: IsoSheetOptions, weight?: GroupWeight) {
  const paper = PAPER[o.paper ?? 'A3'];
  const columns = TABLE_COLUMNS[o.paper ?? 'A3'];
  const gap = 3;
  const width = (paper.width - 2 * MARGIN - gap * (columns - 1)) / columns;
  const tables = sheetTables(data, scope.spool, width, o.paper === 'A4', true, o.hiddenTables, weight);
  const pieces = flowTables(tables, columns, paper.height - 2 * MARGIN - stripHeight(o) - 2);
  return { tables, pieces, width, gap, pages: pieces.length ? pieces[pieces.length - 1].page + 1 : 0 };
}

const drawFrame = (b: SheetBuilder, W: number, H: number) => {
  // Marco doble técnico estilo AutoCAD Plant 3D
  b.rect(MARGIN - 1.5, MARGIN - 1.5, W - 2 * MARGIN + 3, H - 2 * MARGIN + 3, 0.2, 'FRAME');
  b.rect(MARGIN, MARGIN, W - 2 * MARGIN, H - 2 * MARGIN, 0.55, 'FRAME');
};

const titleComps = (graph: PipingGraph, scope: Scope, data: SheetData) =>
  scope.spool || !scope.line ? (scope.spool ? data.main : [...graph.components.values()]) : [...graph.components.values()].filter((c) => lineOf(graph, c) === scope.line);

/** Franja de abajo de las hojas A y B: QR del spool, a qué hoja ir, notas y rótulo */
function drawStrip(b: SheetBuilder, graph: PipingGraph, scope: Scope, data: SheetData, o: IsoSheetOptions, where: string, notes: string[]) {
  const h = stripHeight(o);
  const width = b.width - 2 * MARGIN;
  const qr = scope.spool && o.qrOrigin ? h - 3 : 0;
  const notesW = o.paper === 'A4' ? 84 : 118;
  const x = MARGIN + (qr ? qr + 3 : 0);
  b.line([MARGIN, MARGIN + h], [MARGIN + width, MARGIN + h], 0.4, 'FRAME');
  if (qr) drawQr(b, MARGIN + 1.5, MARGIN + 1.5, qr, spoolUrl(o.qrOrigin!, scope.spool!.id));
  b.text([x + 1.8, MARGIN + h - 4.4], fitText(where, 2.6, notesW - 3.6, true), 2.6, 'TEXT', { bold: true });
  notes.forEach((n, i) => b.text([x + 1.8, MARGIN + h - 8.2 - i * 3], fitText(n, 1.8, notesW - 3.6), 1.8, 'TEXT'));
  const tx = x + notesW;
  titleStrip(b, tx, MARGIN, MARGIN + width - tx, h, graph, titleComps(graph, scope, data), scope.spool, scope.title, o);
}

/** Hoja B (C, D…): todas las tablas completas, sin dibujo */
function buildTableSheet(graph: PipingGraph, model: ModelData, scope: Scope, data: SheetData, options: IsoSheetOptions, page: number, drawing: string): Sheet {
  const { width: W, height: H } = PAPER[options.paper ?? 'A3'];
  const b = new SheetBuilder(W, H, { x0: MARGIN, y0: MARGIN, x1: W - MARGIN, y1: H - MARGIN });
  drawFrame(b, W, H);
  const { tables, pieces, width, gap } = tableLayout(data, scope, options, scope.spool ? model.weights().spools.get(scope.spool.id) : undefined);
  for (const p of pieces) if (p.page === page) drawSpec(b, MARGIN + p.col * (width + gap), H - MARGIN - p.top, width, tables[p.table], p.from, p.to);
  drawStrip(b, graph, scope, data, options, `DIBUJO EN HOJA ${drawing}`, allowanceNote(data, options));
  return { name: scope.name, width: W, height: H, prims: b.prims, theme: options.theme ?? 'plant3d' };
}

/** Soldadura: taller BW punto lleno, SW punto en la copa, SO doble filete; campo, círculo con X */
function drawWeld(b: SheetBuilder, graph: PipingGraph, w: SpoolWeld, P: (v: THREE.Vector3) => Pt) {
  const p = P(w.position);
  if (w.kind !== 'SHOP') {
    b.circle(p, 1.8, 0.35, 'FIELD');
    b.line([p[0] - 1.25, p[1] - 1.25], [p[0] + 1.25, p[1] + 1.25], 0.35, 'FIELD');
    b.line([p[0] - 1.25, p[1] + 1.25], [p[0] + 1.25, p[1] - 1.25], 0.35, 'FIELD');
  } else if (w.type === 'SW') {
    b.circle(p, 0.55, 0.2, 'WELD', true);
  } else if (w.type === 'SO') {
    const fl = w.componentIds.map((id) => graph.components.get(id)).find((c) => c?.type === 'FLANGE');
    if (!fl || fl.ports.length < 2) {
      drawFilletPair(b, p, [1, 0], symSize(w.nominalDiameter), 'WELD');
      return;
    }
    const face = fl.ports.find((q) => isFaceEnd(q)) ?? fl.ports[fl.ports.length - 1];
    const fPt = P(face.position);
    const oPt = P(fl.ports.find((q) => q !== face)!.position);
    const dPipe = norm(sub(oPt, fPt));
    const seg = len(sub(oPt, fPt));
    // Filete externo al dorso del collarín y punto del filete interno detrás de la cara
    drawFilletPair(b, seg >= 1.8 ? oPt : add(fPt, mul(dPipe, 1.8)), dPipe, symSize(fl.parameters.nominalDiameter), 'WELD');
    b.circle(add(fPt, mul(dPipe, Math.min(seg * 0.35, 1.0))), 0.45, 0.16, 'WELD', true);
  } else {
    b.circle(p, 0.85, 0.22, 'WELD', true);
  }
}

/** Qué va en una hoja: la línea entera, una parte de la línea o un spool */
interface Scope {
  name: string;
  title: string;
  spool: Spool | null;
  /** Piezas de la parte; null = todas */
  ids: Set<string> | null;
  /** Número de la línea dibujada, cuando el modelo tiene más de una */
  line?: string;
  /** Hoja donde sigue cada pieza que no está en esta */
  sheetOf?: Map<string, string>;
}

/** Hoja con el dibujo. `tableSheets`: hojas donde están las tablas; vacío si van al costado */
function buildSheet(graph: PipingGraph, model: ModelData, scope: Scope, data: SheetData, options: IsoSheetOptions, tableSheets: string[]): Sheet {
  const { res } = model;
  const { spool, ids: partIds } = scope;
  const paper = PAPER[options.paper ?? 'A3'];
  const theme: IsoTheme = options.theme ?? 'plant3d';
  const north: IsoNorth = options.north ?? 'NE';
  const iso = makeIso(north);
  const W = paper.width;
  const H = paper.height;
  const side = tableSheets.length ? null : sideTables(data, scope, options);
  const spoolLines = !!spool && shows(options, 'spools');
  // Sin tablas al costado (están en otra hoja o no se pidieron) el dibujo ocupa todo el ancho
  const apart = tableSheets.length > 0 || (!side?.tables.length && !spoolLines);
  const rightW = apart ? 0 : rightWidth(options);
  const area: DrawArea = { x0: MARGIN + 3, y0: MARGIN + 3 + (apart ? stripHeight(options) : 0), x1: W - MARGIN - rightW - 3, y1: H - MARGIN - 3 };
  const b = new SheetBuilder(W, H, area);

  drawFrame(b, W, H);
  if (!apart) b.line([W - MARGIN - rightW, MARGIN], [W - MARGIN - rightW, H - MARGIN], 0.4, 'FRAME');

  const { main, mainIds, itemOf, supportItemOf, cuts, welds } = data;
  const sheetSupports = data.supports.map(({ mark }) => mark);

  // En la hoja de un spool se dibuja en gris lo que conecta (válvula, brida vecina) para ubicarse
  const context: Component[] = [];
  const continues: { comp: Component; port: Port; sheet: string }[] = [];
  if (partIds) {
    for (const c of main) {
      for (const p of c.ports) {
        const j = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
        if (!j) continue;
        const other = graph.ports.get(j.portAId === p.id ? j.portBId : j.portAId);
        const oc = other ? graph.components.get(other.componentId) : undefined;
        if (!oc || mainIds.has(oc.id)) continue;
        if (!context.includes(oc)) context.push(oc);
        const sheet = scope.sheetOf?.get(oc.id);
        // Si pasa a otra línea se dice cuál: con el número de hoja solo no se sabe a dónde va
        const next = scope.sheetOf && lineOf(graph, oc) !== lineOf(graph, c) ? lineOf(graph, oc) : '';
        const where = [next, sheet].filter(Boolean).join(' · ');
        if (where) continues.push({ comp: oc, port: other!, sheet: where });
      }
    }
  }

  // Isometría sin escala (tramos comprimidos) ajustada al área de dibujo
  const layout = buildLayout(graph, [...main, ...context], main.flatMap((c) => model.oletsOf.get(c.id) ?? []));
  const proj = layout.nodes.map(iso);
  if (!proj.length) proj.push([0, 0]);
  const minX = Math.min(...proj.map((p) => p[0]));
  const maxX = Math.max(...proj.map((p) => p[0]));
  const minY = Math.min(...proj.map((p) => p[1]));
  const maxY = Math.max(...proj.map((p) => p[1]));
  const padX = options.paper === 'A4' ? 24 : 30;
  const padY = options.paper === 'A4' ? 22 : 28;
  const sx = (area.x1 - area.x0 - 2 * padX) / Math.max(maxX - minX, 1);
  const sy = (area.y1 - area.y0 - 2 * padY) / Math.max(maxY - minY, 1);
  const scale = Math.min(sx, sy, 0.62);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const ox = (area.x0 + area.x1) / 2;
  const oy = (area.y0 + area.y1) / 2;
  const PLayout = (vl: THREE.Vector3): Pt => {
    const [x, y] = iso(vl);
    return [ox + (x - cx) * scale, oy + (y - cy) * scale];
  };
  const P = (v: THREE.Vector3): Pt => PLayout(layout.map(v));

  // Rosa de los vientos estilo Plant 3D en esquina superior derecha del área de dibujo
  drawNorth(b, [area.x1 - 13, area.y1 - 13], iso);

  // Prisma y triángulos rayados de desvío (Rolling Offsets / Skew 3D) en el fondo antes de la cañería
  const skewLabels: SkewLegLabel[] = [];
  for (const run of straightRuns(graph, main)) {
    // Medido sobre el eje: el corrimiento de una reducción excéntrica no es un desvío
    const end = run.a.clone().addScaledVector(run.dir, run.b.clone().sub(run.a).dot(run.dir));
    skewLabels.push(...drawSkewBox(b, run.a, end, layout.map(run.a), layout.map(run.b), PLayout));
  }

  // Contexto en gris
  for (const c of context) drawComponent(b, graph, c, P, 'FADED', iso);
  // Piezas de la hoja
  for (const c of main) drawComponent(b, graph, c, P, 'PIPE', iso);

  // Primero todos los símbolos; las cotas y etiquetas se ubican después, viendo lo que ya está dibujado
  const supportTips: { mark: SupportMark; tip: Pt }[] = [];
  for (const { mark, host } of data.supports) supportTips.push({ mark, tip: drawSupport(b, mark, host, P, iso) });
  for (const w of welds) drawWeld(b, graph, w, P);

  drawDimensions(b, graph, main, sheetSupports, model.oletsOf, P, iso);
  for (const lbl of skewLabels) {
    placeLabel(b, lbl.at, lbl.text, 1.7, 'HATCH', false, 2.2);
  }
  drawLineTagAndFlow(b, graph, main, spool, P);
  for (const k of continues) {
    const far = k.comp.ports.find((q) => q !== k.port) ?? k.port;
    drawContinuation(b, P(far.position), k.port.position, k.sheet);
  }
  if (scope.sheetOf) {
    for (const w of res.welds) {
      if (w.type !== 'OLET') continue;
      const [headerId, oletId] = w.componentIds;
      if (mainIds.has(headerId) === mainIds.has(oletId)) continue;
      const other = graph.components.get(mainIds.has(oletId) ? headerId : oletId)!;
      const where = [lineOf(graph, other), scope.sheetOf.get(other.id)].filter(Boolean).join(' · ');
      drawBranchCallout(b, P(w.position), w.position, `${mainIds.has(oletId) ? 'NACE DE' : 'DERIVA A'} ${where}`);
    }
  }
  for (const c of main) {
    for (const port of c.ports) {
      if (port.nozzleConnection) drawEquipmentContinuation(b, P(port.position), port.position, port.nozzleConnection);
      else if (!port.connectedJointId) drawOpenEndCallout(b, P(port.position), port.position);
    }
  }

  // Recuadros [N] de la lista de materiales y hexágonos <N-01> de corte
  const cutOf = new Map(cuts.map((c) => [c.componentId, c]));
  // Un recuadro con número necesita una tabla que lo explique: la de materiales o la de válvulas
  const valveItems = new Set(data.valves.map((v) => itemOf.get(v.componentId)));
  const shownItem = (item?: number) => (item !== undefined && (shows(options, 'materials') || (shows(options, 'valves') && valveItems.has(item))) ? item : undefined);
  for (const c of main) {
    const mid = midPoint(c);
    const item = shownItem(itemOf.get(c.id));
    const flat = reducerShape(graph, c)?.flat;
    if (c.type === 'INSTRUMENT' && c.ports.length && item !== undefined) {
      const { at, r } = instrumentBubble(c, P);
      itemBoxCallout(b, at, String(item), 'TEXT', '', r);
    } else if (mid && c.type !== 'PIPE' && item !== undefined) itemBoxCallout(b, P(mid), String(item), 'TEXT', flat ? flatSideLabel(flat) : '');
    else if (mid && flat) placeLabel(b, P(mid), flatSideLabel(flat), 1.8, 'TEXT', true, 3.2);
  }
  for (const { mark, tip } of supportTips) {
    const item = shownItem(supportItemOf.get(mark.id));
    if (item !== undefined) itemBoxCallout(b, tip, String(item), 'SUPPORT');
    if (mark.tag) placeLabel(b, tip, mark.tag, 1.8, 'SUPPORT', true, 3.2);
  }
  for (const w of welds) {
    const field = w.kind !== 'SHOP';
    placeLabel(b, P(w.position), w.number + (w.allowanceMm ? ` +${w.allowanceMm}` : ''), field ? 2.1 : 1.75, field ? 'FIELD' : 'WELD', field, field ? 4 : 3.4);
  }
  for (const c of main) {
    const cut = cutOf.get(c.id);
    if (cut && c.type === 'PIPE' && c.ports.length >= 2) cutDiamond(b, [P(c.ports[0].position), P(c.ports[1].position)], cut.nippleId);
  }

  // Nubes de revisión contra línea base (calculadas antes de las notas para reservar su renglón)
  const revCode = (options.revision || 'A').trim().toUpperCase() || 'A';
  const revClusters =
    options.baseline && options.showRevisionClouds !== false
      ? computeRevisionClusters(graph, options.baseline, mainIds)
      : [];
  const revDrawn = revClusters.length ? drawRevisionClouds(b, graph, revClusters, P, revCode) : 0;

  const notes = [
    ...drawingNotes(data, options),
    ...(side?.notes ?? []),
    ...(revDrawn ? [`Rev. ${revCode}: ${revDrawn} zona${revDrawn === 1 ? '' : 's'} con cambios vs. línea base.`] : [])
  ];
  const done = (): Sheet => ({ name: scope.name, width: W, height: H, prims: b.prims, theme });
  if (apart) {
    const last = tableSheets[tableSheets.length - 1];
    const where = tableSheets.length > 1 ? `TABLAS EN HOJAS ${tableSheets.slice(0, -1).join(', ')} Y ${last}` : last ? `TABLAS EN HOJA ${last}` : 'NOTAS';
    drawStrip(b, graph, scope, data, options, where, notes);
    return done();
  }

  // Columna derecha: tablas Plant 3D (materiales con SCH/CL, cortes, válvulas, soportes, soldaduras o spools) y rótulo
  const tx = W - MARGIN - rightW;
  let y = H - MARGIN + TABLE_GAP;
  for (const t of side?.tables ?? []) y = drawSpec(b, tx, y - TABLE_GAP, rightW, t);
  y = Math.min(y, H - MARGIN);
  if (spool && spoolLines) {
    const [envelope, pipe, weight, cg] = spoolFacts(spool, model.weights().spools.get(spool.id)).map(([, value]) => value);
    const lines = [`Envolvente ${envelope} · Caño ${pipe}`, `Peso ${weight}${cg === '—' ? '' : ` · CG ${cg}`}`];
    lines.forEach((t, i) => b.text([tx + 2, y - 3.6 - i * 3], fitText(t, 1.9, rightW - 4), 1.9, 'TABLE_TEXT'));
  }

  // Notas técnicas y rótulo industrial Plant 3D
  const qrSize = qrSide(scope, options);
  if (spool && qrSize) {
    const qy = columnFloor(scope, options, notes.length) - qrSize - 2;
    drawQr(b, tx + 3, qy, qrSize, spoolUrl(options.qrOrigin!, spool.id));
    b.text([tx + qrSize + 6, qy + qrSize - 5], spool.id, 2.6, 'TEXT', { bold: true });
    b.text([tx + qrSize + 6, qy + qrSize - 9.5], 'Escaneá el código para abrir el spool', 1.9, 'TEXT');
    b.text([tx + qrSize + 6, qy + qrSize - 12.5], 'en Achero y registrar sus soldaduras', 1.9, 'TEXT');
  }
  const tbH = titleHeight(options);
  notes.forEach((n, i) => b.text([tx + 1.8, MARGIN + tbH + 1.8 + (notes.length - i - 1) * 3 + 0.8], fitText(n, 1.8, rightW - 3.6), 1.8, 'TEXT'));
  titleBlock(b, tx, MARGIN, rightW, tbH, graph, titleComps(graph, scope, data), spool, scope.title, options);
  return done();
}
