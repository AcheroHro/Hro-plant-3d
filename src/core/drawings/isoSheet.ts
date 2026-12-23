import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { isFaceEnd } from '../graph/PipingGraph';
import { computeSpools, Spool, SpoolResult, SpoolWeld } from '../spools/spoolEngine';
import { computeWeights, fmtKg, weightLabel } from '../weights/weights';
import { supportFrame } from '../graph/supportFrame';
import { shapeOf, SUPPORT_SHAPES } from '../supports/supportTypes';
import { Component, Port, SerializedGraphState, SupportMark } from '../../types/piping';
import { drawDimensions } from './isoDimensions';
import { flatSideLabel, reducerShape } from './reducerShape';
import { cutDiamond, drawContinuation, drawEquipmentContinuation, drawLineTagAndFlow, drawOpenEndCallout, itemBoxCallout, placeLabel } from './isoLabels';
import { buildLayout, straightRuns } from './isoLayout';
import { drawComponent, drawFilletPair, drawNorth, drawSkewBox, drawSupport, midPoint, SkewLegLabel, symSize } from './isoSymbols';
import { computeRevisionClusters, drawRevisionClouds } from './revisionCloud';
import { buildBom, fmtNd, ROW as TABLE_ROW, table, titleBlock } from './isoTables';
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
function piecesByLine(graph: PipingGraph): [string, string[]][] {
  const byLine = new Map<string, string[]>();
  for (const c of graph.components.values()) {
    const line = lineOf(graph, c);
    (byLine.get(line) ?? byLine.set(line, []).get(line)!).push(c.id);
  }
  if (!byLine.size) byLine.set(graph.activeLineNumber, []);
  return [...byLine].sort(([a], [b]) => a.localeCompare(b, 'es', { numeric: true }));
}

/** Arma todas las hojas pedidas */
export function buildIsoSheets(graph: PipingGraph, options: IsoSheetOptions = {}): Sheet[] {
  const res = computeSpools(graph);
  const lines = piecesByLine(graph);
  const many = lines.length > 1;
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
  for (const sp of res.spools.filter((s) => !options.spoolIds || options.spoolIds.includes(s.id))) {
    scopes.push({
      // Con varias líneas el SP01 se repite: va el nombre completo
      name: many ? sp.id : sp.id.replace(/^.*-(SP\d+)$/, '$1'),
      title: `SPOOL ${sp.id}`,
      spool: sp,
      ids: new Set(sp.componentIds),
      line: many ? sp.lineNumber : undefined
    });
  }
  const sheets = scopes.map((s) => buildSheet(graph, res, s, options));
  // Numeración de hojas en el rótulo
  sheets.forEach((s, i) => {
    for (const p of s.prims) if (p.k === 'text' && p.s === '#HOJA#') p.s = `${i + 1} / ${sheets.length}`;
  });
  return sheets;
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

function buildSheet(graph: PipingGraph, res: SpoolResult, scope: Scope, options: IsoSheetOptions): Sheet {
  const { spool, ids: partIds } = scope;
  const paper = PAPER[options.paper ?? 'A3'];
  const theme: IsoTheme = options.theme ?? 'plant3d';
  const north: IsoNorth = options.north ?? 'NE';
  const iso = makeIso(north);
  const W = paper.width;
  const H = paper.height;
  const rightW = options.paper === 'A4' ? 110 : options.paper === 'A2' ? 165 : options.paper === 'A1' ? 185 : 148;
  const area: DrawArea = { x0: MARGIN + 3, y0: MARGIN + 3, x1: W - MARGIN - rightW - 3, y1: H - MARGIN - 3 };
  const b = new SheetBuilder(W, H, area);

  // Marco doble técnico estilo AutoCAD Plant 3D
  b.rect(MARGIN - 1.5, MARGIN - 1.5, W - 2 * MARGIN + 3, H - 2 * MARGIN + 3, 0.2, 'FRAME');
  b.rect(MARGIN, MARGIN, W - 2 * MARGIN, H - 2 * MARGIN, 0.55, 'FRAME');
  b.line([W - MARGIN - rightW, MARGIN], [W - MARGIN - rightW, H - MARGIN], 0.4, 'FRAME');

  const all = Array.from(graph.components.values());
  const main = partIds ? all.filter((c) => partIds.has(c.id)) : all;
  const mainIds = new Set(main.map((c) => c.id));
  const sheetSupports = graph.liveSupports().filter((m) => {
    const host = graph.supportHost(m);
    return !!host && mainIds.has(host.id);
  });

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
        if (sheet) continues.push({ comp: oc, port: other!, sheet });
      }
    }
  }

  // Isometría sin escala (tramos comprimidos) ajustada al área de dibujo
  const layout = buildLayout(graph, [...main, ...context]);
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

  // Lista de materiales (incluyendo soportes) para asignar ítems [1], [2], [3]...
  // Junta y bulones: en el spool, si las dos bridas son suyas; en la línea, en la hoja de la primera pieza
  const ownsJoint = (a: string, z: string) => (spool ? mainIds.has(a) && mainIds.has(z) : mainIds.has(a));
  const bom = buildBom(graph, main, sheetSupports, ownsJoint);
  const itemOf = new Map<string, number>();
  const supportItemOf = new Map<string, number>();
  bom.forEach((r) => {
    r.componentIds.forEach((id) => itemOf.set(id, r.item));
    r.supportIds.forEach((id) => supportItemOf.set(id, r.item));
  });

  // Primero todos los símbolos; las cotas y etiquetas se ubican después, viendo lo que ya está dibujado
  const supportTips: { mark: SupportMark; tip: Pt }[] = [];
  for (const mark of sheetSupports) {
    const host = graph.supportHost(mark);
    if (host) supportTips.push({ mark, tip: drawSupport(b, mark, host, P, iso) });
  }
  const welds = spool
    ? [...spool.shopWelds, ...spool.fieldWelds]
    : res.welds.filter((w) => w.componentIds.some((id) => mainIds.has(id)));
  for (const w of welds) drawWeld(b, graph, w, P);

  drawDimensions(b, graph, main, sheetSupports, P, iso);
  for (const lbl of skewLabels) {
    placeLabel(b, lbl.at, lbl.text, 1.7, 'HATCH', false, 2.2);
  }
  drawLineTagAndFlow(b, graph, main, spool, P);
  for (const k of continues) {
    const far = k.comp.ports.find((q) => q !== k.port) ?? k.port;
    drawContinuation(b, P(far.position), k.port.position, k.sheet);
  }
  for (const c of main) {
    for (const port of c.ports) {
      if (port.nozzleConnection) drawEquipmentContinuation(b, P(port.position), port.position, port.nozzleConnection);
      else if (!port.connectedJointId) drawOpenEndCallout(b, P(port.position), port.position);
    }
  }

  // Recuadros [N] de la lista de materiales y hexágonos <N-01> de corte
  const cuts = (spool ? spool.cuts : res.spools.flatMap((s) => s.cuts)).filter((c) => mainIds.has(c.componentId));
  const cutOf = new Map(cuts.map((c) => [c.componentId, c]));
  for (const c of main) {
    const mid = midPoint(c);
    const item = itemOf.get(c.id);
    const flat = reducerShape(graph, c)?.flat;
    if (mid && c.type !== 'PIPE' && item !== undefined) itemBoxCallout(b, P(mid), String(item), 'TEXT', flat ? flatSideLabel(flat) : '');
  }
  for (const { mark, tip } of supportTips) {
    const item = supportItemOf.get(mark.id);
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

  // Columna derecha: tablas Plant 3D (BOM con SCH/CL, Cortes, Soportes, Soldaduras/Spools) y rótulo
  const tx = W - MARGIN - rightW;
  let y = H - MARGIN;
  const title = scope.title;
  const tableW = rightW;
  const schW = options.paper === 'A4' ? 14 : 17;
  const tbH = options.paper === 'A4' ? 44 : 50;
  const notesY = MARGIN + tbH + 1.8;
  const notes = [
    'Cotas en mm a centro de accesorio, cara de brida y soporte.',
    'Isometría sin escala (N.T.S.): no medir sobre el plano.',
    ...(cuts.some((c) => c.allowanceMm) ? ['* Corte con sobrelargo para soldadura de ajuste en campo (FFW).'] : []),
    ...(revDrawn ? [`Rev. ${revCode}: ${revDrawn} zona${revDrawn === 1 ? '' : 's'} con cambios vs. línea base.`] : [])
  ];
  // Las tablas llegan hasta arriba de las notas (y del QR): nunca tapan el rótulo
  const qrSize = spool && options.qrOrigin ? (options.paper === 'A4' ? 17 : 24) : 0;
  const floorY = notesY + notes.length * 3 + 2 + (qrSize ? qrSize + 3 : 0);
  const block = (n: number) => (n ? (Math.min(n, 4) + 4) * TABLE_ROW : 0);
  const fit = (max: number, below: number) => Math.max(1, Math.min(max, Math.floor((y - 1.8 - floorY - below) / TABLE_ROW) - 4));
  const spoolWelds = spool ? [...spool.shopWelds, ...spool.fieldWelds] : [];
  const sheetSpools = res.spools.filter((s) => s.componentIds.some((id) => mainIds.has(id)));
  const supportsBlock = block(sheetSupports.length);
  const lastTable = spool ? block(spoolWelds.length) + 8.5 : block(sheetSpools.length);
  y = table(
    b,
    tx,
    y,
    tableW,
    'LISTA DE MATERIALES',
    [
      { h: 'It', w: 7, align: 'c' },
      { h: 'Cant', w: 13, align: 'r' },
      { h: 'ND', w: 13, align: 'c' },
      { h: 'Sch/Cl', w: schW, align: 'c' },
      { h: 'Descripción', w: tableW - 33 - schW, align: 'l' }
    ],
    bom.map((r) => [String(r.item), r.qty, r.nd, r.schClass, r.description]),
    fit(options.paper === 'A4' ? 15 : 22, block(cuts.length) + supportsBlock + lastTable)
  );

  if (cuts.length) {
    y = table(
      b,
      tx,
      y - 1.8,
      tableW,
      'LISTA DE CORTES',
      [
        { h: 'Corte', w: 15, align: 'c' },
        ...(spool ? [] : [{ h: 'Spool', w: 19, align: 'c' as const }]),
        { h: 'ND', w: 13, align: 'c' },
        { h: 'Largo mm', w: 18, align: 'r' },
        { h: 'Extremos', w: tableW - (spool ? 46 : 65), align: 'l' }
      ],
      cuts.map((c) => {
        const spId = res.spoolOf.get(c.componentId)?.replace(/^.*-(SP\d+)$/, '$1') ?? '';
        return [
          c.nippleId,
          ...(spool ? [] : [spId]),
          fmtNd(c.nominalDiameter),
          `${Math.round(c.cutLengthMm)}${c.allowanceMm ? '*' : ''}`,
          `${c.endFinish1} / ${c.endFinish2}`
        ];
      }),
      fit(options.paper === 'A4' ? 10 : 14, supportsBlock + lastTable)
    );
  }

  if (sheetSupports.length) {
    y = table(
      b,
      tx,
      y - 1.8,
      tableW,
      'TABLA DE SOPORTES',
      [
        { h: 'Tag', w: 19, align: 'l' },
        { h: 'Tipo', w: tableW - 77, align: 'l' },
        { h: 'ND', w: 12, align: 'c' },
        { h: 'Eje EL', w: 22, align: 'r' },
        { h: 'Apoyo', w: 24, align: 'r' }
      ],
      sheetSupports.map((mark) => {
        const host = graph.supportHost(mark);
        const frame = host ? supportFrame(mark, host) : null;
        const nd = host ? fmtNd(host.parameters.nominalDiameter) : '—';
        const shapeName = SUPPORT_SHAPES[shapeOf(mark)].name;
        const axisEl = `${mark.position.z >= 0 ? '+' : ''}${Math.round(mark.position.z)}`;
        const supportEl =
          mark.pointZ !== undefined
            ? `${mark.pointZ >= 0 ? '+' : ''}${Math.round(mark.pointZ)}`
            : frame
              ? `H=${Math.round(frame.reachMm)}`
              : '—';
        return [mark.tag || '—', shapeName, nd, axisEl, supportEl];
      }),
      fit(options.paper === 'A4' ? 6 : 10, lastTable)
    );
  }

  if (spool) {
    const ws = spoolWelds;
    if (ws.length) {
      y = table(
        b,
        tx,
        y - 1.8,
        tableW,
        `SOLDADURAS (${spool.weldInches} pulg-diám taller)`,
        [
          { h: 'N°', w: 18, align: 'l' },
          { h: 'Tipo', w: 13, align: 'c' },
          { h: 'ND', w: 13, align: 'c' },
          { h: 'Lugar', w: tableW - 44, align: 'l' }
        ],
        ws.map((w) => [
          w.number,
          w.type,
          fmtNd(w.nominalDiameter),
          w.kind === 'SHOP' ? 'Taller' : w.kind === 'FW' ? 'Campo' : `Campo +${w.allowanceMm} mm`
        ]),
        fit(options.paper === 'A4' ? 8 : 11, 8.5)
      );
    }
    const env = spool.envelopeMm.map((v) => Math.round(v)).join(' x ');
    b.text(
      [tx + 2, y - 3.6],
      fitText(`Envolvente ${env} mm · Caño ${(spool.pipeLengthMm / 1000).toFixed(2)} m`, 1.9, tableW - 4),
      1.9,
      'TABLE_TEXT'
    );
    const weight = computeWeights(graph, res).spools.get(spool.id)!;
    const cg = weight.center;
    b.text(
      [tx + 2, y - 6.6],
      fitText(
        `Peso ${weightLabel(weight)} (lleno ${fmtKg(weight.wetKg)})${cg ? ` · CG E ${Math.round(cg.x)} N ${Math.round(cg.y)} EL ${Math.round(cg.z)}` : ''}`,
        1.9,
        tableW - 4
      ),
      1.9,
      'TABLE_TEXT'
    );
    y -= 8.5;
  } else if (sheetSpools.length) {
    y = table(
      b,
      tx,
      y - 1.8,
      tableW,
      'RESUMEN DE SPOOLS',
      [
        { h: 'Spool', w: 38, align: 'l' },
        { h: 'Cortes', w: 14, align: 'r' },
        { h: 'Sold.', w: 14, align: 'r' },
        { h: 'Envolvente mm', w: tableW - 66, align: 'r' }
      ],
      sheetSpools.map((s) => [s.id, String(s.cuts.length), String(s.shopWelds.length), s.envelopeMm.map((v) => Math.round(v)).join('x')]),
      fit(options.paper === 'A4' ? 8 : 11, 0)
    );
  }

  // Notas técnicas y rótulo industrial Plant 3D
  if (spool && qrSize) {
    const qy = floorY - qrSize - 2;
    drawQr(b, tx + 3, qy, qrSize, spoolUrl(options.qrOrigin!, spool.id));
    b.text([tx + qrSize + 6, qy + qrSize - 5], spool.id, 2.6, 'TEXT', { bold: true });
    b.text([tx + qrSize + 6, qy + qrSize - 9.5], 'Escaneá el código para abrir el spool', 1.9, 'TEXT');
    b.text([tx + qrSize + 6, qy + qrSize - 12.5], 'en Achero y registrar sus soldaduras', 1.9, 'TEXT');
  }
  notes.forEach((n, i) => b.text([tx + 1.8, notesY + (notes.length - i - 1) * 3 + 0.8], fitText(n, 1.8, tableW - 3.6), 1.8, 'TEXT'));
  const lineComps = scope.line ? all.filter((c) => lineOf(graph, c) === scope.line) : all;
  titleBlock(b, tx, MARGIN, tableW, tbH, graph, lineComps, spool, title, options);

  return { name: scope.name, width: W, height: H, prims: b.prims, theme };
}
