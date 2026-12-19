import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { isFaceEnd } from '../graph/PipingGraph';
import { supportFrame } from '../graph/supportFrame';
import { PcfImporter } from '../importers/PcfImporter';
import { valveKindFrom } from '../specs/valveKind';
import { computeSpools, Spool, SpoolResult } from '../spools/spoolEngine';
import { Component, ComponentType, Port, SupportKind, SupportMark } from '../../types/piping';
import { buildLayout } from './isoLayout';
import { IsoTheme, Layer, PAPER, PaperSize, Prim, Pt, Sheet, fitText, textWidth } from './sheet';

/**
 * Isométricos de fabricación al estilo AutoCAD Plant 3D / Isogen:
 * - Una hoja con la línea completa y una hoja por spool.
 * - Paleta Plant 3D (marco/tablas azules, cañería rojo-naranja, cotas con flechas cerradas) o B/N.
 * - Norte rotativo (NE, NO, SE, SO) con rosa de los vientos estilo Plant 3D.
 * - Símbolos por tipo de válvula, bridas, ticks de soldadura, soportes acotados y triángulos de desvío.
 * - Recuadros [N] de BOM, diamantes <N-01> de corte, bloques multilínea EXTREMO LIBRE y tabla SCH/CL.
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
  /** Spools a dibujar; por defecto todos. [] = ninguno */
  spoolIds?: string[];
}

const COS30 = Math.cos(Math.PI / 6);
const SIN30 = 0.5;
const MARGIN = 9;
const ROW = 3.9;
const FONT = 2.35;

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

const fmtNd = (nd: number) => {
  const whole = Math.floor(nd + 1e-9);
  const frac = nd - whole;
  const f = Math.abs(frac - 0.5) < 1e-3 ? '1/2' : Math.abs(frac - 0.25) < 1e-3 ? '1/4' : Math.abs(frac - 0.75) < 1e-3 ? '3/4' : '';
  if (!f) return `${Number(nd.toFixed(3))}"`;
  return whole ? `${whole}-${f}"` : `${f}"`;
};

interface BomRow {
  item: number;
  type: ComponentType | 'SUPPORT';
  description: string;
  nd: string;
  schClass: string;
  qty: string;
  componentIds: string[];
  supportIds: string[];
}

/** Caja de texto ya ubicada, para no encimar etiquetas ni salir del marco */
type Box = [number, number, number, number];
const overlaps = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

interface DrawArea {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

class SheetBuilder {
  prims: Prim[] = [];
  boxes: Box[] = [];
  area: DrawArea;
  constructor(public width: number, public height: number, area: DrawArea) {
    this.area = area;
  }

  line(a: Pt, b: Pt, w: number, layer: Layer, dash = false) {
    this.prims.push({ k: 'line', a, b, w, layer, dash });
  }
  poly(pts: Pt[], closed: boolean, w: number, layer: Layer, fill = false) {
    this.prims.push({ k: 'poly', pts, closed, w, layer, fill });
  }
  circle(c: Pt, r: number, w: number, layer: Layer, fill = false) {
    this.prims.push({ k: 'circle', c, r, w, layer, fill });
  }
  text(p: Pt, s: string, size: number, layer: Layer, opts: { angle?: number; align?: 'l' | 'c' | 'r'; bold?: boolean } = {}) {
    if (!s) return;
    this.prims.push({ k: 'text', p, s, size, layer, ...opts });
  }
  rect(x: number, y: number, w: number, h: number, lw: number, layer: Layer = 'TABLE') {
    this.poly(
      [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h]
      ],
      true,
      lw,
      layer
    );
  }
  inArea(box: Box): boolean {
    return box[0] >= this.area.x0 && box[2] <= this.area.x1 && box[1] >= this.area.y0 && box[3] <= this.area.y1;
  }
  free(box: Box, checkBounds = true): boolean {
    if (checkBounds && !this.inArea(box)) return false;
    return !this.boxes.some((b) => overlaps(b, box));
  }
  reserve(box: Box) {
    this.boxes.push(box);
  }
}

/** Arma todas las hojas pedidas */
export function buildIsoSheets(graph: PipingGraph, options: IsoSheetOptions = {}): Sheet[] {
  const spoolsRes = computeSpools(graph);
  const sheets: { sheet: Sheet; title: string; spool?: Spool }[] = [];
  if (options.includeLine ?? true) {
    sheets.push({ sheet: buildSheet(graph, spoolsRes, null, options), title: 'ISOMÉTRICO DE LÍNEA' });
  }
  const wanted = options.spoolIds ?? spoolsRes.spools.map((s) => s.id);
  for (const sp of spoolsRes.spools.filter((s) => wanted.includes(s.id))) {
    sheets.push({ sheet: buildSheet(graph, spoolsRes, sp, options), title: `SPOOL ${sp.id}`, spool: sp });
  }
  // Numeración de hojas en el rótulo
  sheets.forEach((s, i) => {
    for (const p of s.sheet.prims) if (p.k === 'text' && p.s === '#HOJA#') p.s = `${i + 1} / ${sheets.length}`;
  });
  return sheets.map((s) => s.sheet);
}

function buildSheet(graph: PipingGraph, res: SpoolResult, spool: Spool | null, options: IsoSheetOptions): Sheet {
  const paper = PAPER[options.paper ?? 'A3'];
  const theme: IsoTheme = options.theme ?? 'plant3d';
  const north: IsoNorth = options.north ?? 'NE';
  const iso = makeIso(north);
  const W = paper.width;
  const H = paper.height;
  const rightW = options.paper === 'A4' ? 110 : 148;
  const area: DrawArea = { x0: MARGIN + 3, y0: MARGIN + 3, x1: W - MARGIN - rightW - 3, y1: H - MARGIN - 3 };
  const b = new SheetBuilder(W, H, area);

  // Marco doble técnico estilo AutoCAD Plant 3D
  b.rect(MARGIN - 1.5, MARGIN - 1.5, W - 2 * MARGIN + 3, H - 2 * MARGIN + 3, 0.2, 'FRAME');
  b.rect(MARGIN, MARGIN, W - 2 * MARGIN, H - 2 * MARGIN, 0.55, 'FRAME');
  b.line([W - MARGIN - rightW, MARGIN], [W - MARGIN - rightW, H - MARGIN], 0.4, 'FRAME');

  const all = Array.from(graph.components.values());
  const main = spool ? spool.componentIds.map((id) => graph.components.get(id)!).filter(Boolean) : all;
  const mainIds = new Set(main.map((c) => c.id));
  const sheetSupports = graph.liveSupports().filter((m) => {
    const host = graph.supportHost(m);
    return !!host && mainIds.has(host.id);
  });

  // En la hoja de un spool se dibuja en gris lo que conecta (válvula, brida vecina) para ubicarse
  const context: Component[] = [];
  if (spool) {
    for (const c of main) {
      for (const p of c.ports) {
        const j = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
        if (!j) continue;
        const other = graph.ports.get(j.portAId === p.id ? j.portBId : j.portAId);
        const oc = other ? graph.components.get(other.componentId) : undefined;
        if (oc && !mainIds.has(oc.id) && !context.includes(oc)) context.push(oc);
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
  const scale = Math.min(sx, sy, 1.15);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const ox = (area.x0 + area.x1) / 2;
  const oy = (area.y0 + area.y1) / 2;
  const P = (v: THREE.Vector3): Pt => {
    const [x, y] = iso(layout.map(v));
    return [ox + (x - cx) * scale, oy + (y - cy) * scale];
  };

  // Rosa de los vientos estilo Plant 3D en esquina superior derecha del área de dibujo
  drawNorth(b, [area.x1 - 13, area.y1 - 13], iso);

  // Triángulos de desvío (Rolling Offsets / Pendientes) en el fondo antes de la cañería
  for (const c of main) {
    if (c.type === 'PIPE' && c.ports.length >= 2) {
      drawRollingOffset(b, c.ports[0].position, c.ports[1].position, P);
    }
  }

  // Contexto en gris
  for (const c of context) drawComponent(b, graph, c, P, 'FADED');
  // Piezas de la hoja
  for (const c of main) drawComponent(b, graph, c, P, 'PIPE');

  // Lista de materiales (incluyendo soportes) para asignar ítems [1], [2], [3]...
  const bom = buildBom(graph, main, sheetSupports, spool ? null : res);
  const itemOf = new Map<string, number>();
  const supportItemOf = new Map<string, number>();
  bom.forEach((r) => {
    r.componentIds.forEach((id) => itemOf.set(id, r.item));
    r.supportIds.forEach((id) => supportItemOf.set(id, r.item));
  });

  // Soportes de Plant 3D sobre la cañería
  for (const mark of sheetSupports) {
    const host = graph.supportHost(mark);
    if (!host) continue;
    drawSupport(b, mark, host, P, iso, supportItemOf.get(mark.id));
  }

  // Soldaduras (taller: BW punto lleno, SW copa + punto central, SO doble filete; campo: FW/FFW círculo con X)
  const welds = spool ? [...spool.shopWelds, ...spool.fieldWelds] : res.welds;
  for (const w of welds) {
    const p = P(w.position);
    if (w.kind === 'SHOP') {
      if (w.type === 'SW') {
        // Socket Weld estilo AutoCAD Plant 3D: punto central chico sobre la barra de la copa en U
        b.circle(p, 0.55, 0.2, 'WELD', true);
        placeLabel(b, p, w.number, 1.75, 'WELD', false, 3.6);
      } else if (w.type === 'SO') {
        // Brida Slip-On: doble filete (triángulos de filete externos en el borde del collarín + punto de filete interno)
        const fl = w.componentIds.map((id) => graph.components.get(id)).find((c) => c?.type === 'FLANGE');
        if (fl && fl.ports.length >= 2) {
          const face = fl.ports.find((q) => isFaceEnd(q)) ?? fl.ports[fl.ports.length - 1];
          const other = fl.ports.find((q) => q !== face)!;
          const fPt = P(face.position);
          const oPt = P(other.position);
          const dPipe = norm(sub(oPt, fPt));
          const seg = len(sub(oPt, fPt));
          const sFl = symSize(fl.parameters.nominalDiameter);
          const backPt = seg >= 1.8 ? oPt : add(fPt, mul(dPipe, 1.8));
          // Filete externo (doble triángulo relleno al dorso del collarín apuntando al caño)
          drawFilletPair(b, backPt, dPipe, sFl, 'WELD');
          // Filete interno (pequeño punto de sello detrás de la cara de la brida)
          const innerPt = add(fPt, mul(dPipe, Math.min(seg * 0.35, 1.0)));
          b.circle(innerPt, 0.45, 0.16, 'WELD', true);
        } else {
          drawFilletPair(b, p, [1, 0], symSize(w.nominalDiameter), 'WELD');
        }
        placeLabel(b, p, w.number, 1.75, 'WELD', false, 3.8);
      } else {
        // Butt Weld (BW), Olet o Termofusión: punto relleno clásico
        b.circle(p, 0.85, 0.22, 'WELD', true);
        placeLabel(b, p, w.number, 1.75, 'WELD', false, 3.2);
      }
    } else {
      b.circle(p, 1.8, 0.35, 'FIELD');
      b.line([p[0] - 1.25, p[1] - 1.25], [p[0] + 1.25, p[1] + 1.25], 0.35, 'FIELD');
      b.line([p[0] - 1.25, p[1] + 1.25], [p[0] + 1.25, p[1] - 1.25], 0.35, 'FIELD');
      placeLabel(b, p, w.number + (w.allowanceMm ? ` +${w.allowanceMm}` : ''), 2.1, 'FIELD', true, 4);
    }
  }

  // Cotas con flechas rellenas (incluye soportes y cota total de tramo)
  drawDimensions(b, graph, main, sheetSupports, P);

  // Etiqueta de línea + flecha de flujo sobre el tramo más largo
  drawLineTagAndFlow(b, graph, main, spool, P);

  // Extremos libres estilo Plant 3D: bloque multilínea con líder quebrado
  for (const c of main) {
    for (const port of c.ports) {
      if (port.connectedJointId) continue;
      drawOpenEndCallout(b, P(port.position), port.position);
    }
  }

  // Recuadros [N] de BOM para accesorios y diamantes <N-01> de corte para caños
  const cuts = spool ? spool.cuts : res.spools.flatMap((s) => s.cuts);
  const cutOf = new Map(cuts.map((c) => [c.componentId, c]));
  for (const c of main) {
    const mid = midPoint(c);
    if (!mid) continue;
    const p = P(mid);
    if (c.type === 'PIPE') {
      const cut = cutOf.get(c.id);
      if (cut) cutDiamond(b, p, cut.nippleId);
      continue;
    }
    const item = itemOf.get(c.id);
    if (item !== undefined) itemBoxCallout(b, p, String(item));
  }

  // Columna derecha: tablas Plant 3D (BOM con SCH/CL, Lista de Cortes, Soldaduras/Spools) y rótulo
  const tx = W - MARGIN - rightW;
  let y = H - MARGIN;
  const title = spool ? `SPOOL ${spool.id}` : 'ISOMÉTRICO DE LÍNEA';
  const tableW = rightW;
  const schW = options.paper === 'A4' ? 14 : 17;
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
    options.paper === 'A4' ? 15 : 22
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
      options.paper === 'A4' ? 10 : 14
    );
  }

  if (spool) {
    const ws = [...spool.shopWelds, ...spool.fieldWelds];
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
        options.paper === 'A4' ? 8 : 11
      );
    }
    const env = spool.envelopeMm.map((v) => Math.round(v)).join(' x ');
    b.text(
      [tx + 2, y - 3.6],
      fitText(`Envolvente ${env} mm · Caño ${(spool.pipeLengthMm / 1000).toFixed(2)} m · ~${spool.pipeWeightKg} kg`, 1.9, tableW - 4),
      1.9,
      'TABLE_TEXT'
    );
    y -= 5.5;
  } else if (res.spools.length) {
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
      res.spools.map((s) => [s.id, String(s.cuts.length), String(s.shopWelds.length), s.envelopeMm.map((v) => Math.round(v)).join('x')]),
      options.paper === 'A4' ? 8 : 11
    );
  }

  // Notas técnicas y rótulo industrial Plant 3D
  const tbH = options.paper === 'A4' ? 44 : 50;
  const notesY = MARGIN + tbH + 1.8;
  const notes = [
    'Cotas en mm a centro de accesorio, cara de brida y soporte.',
    'Isometría sin escala (N.T.S.): no medir sobre el plano.',
    ...(cuts.some((c) => c.allowanceMm) ? ['* Corte con sobrelargo para soldadura de ajuste en campo (FFW).'] : [])
  ];
  notes.forEach((n, i) => b.text([tx + 1.8, notesY + (notes.length - i - 1) * 3 + 0.8], fitText(n, 1.8, tableW - 3.6), 1.8, 'TEXT'));
  titleBlock(b, tx, MARGIN, tableW, tbH, graph, spool, title, options);

  return { name: spool ? spool.id.replace(/^.*-(SP\d+)$/, '$1') : 'Línea', width: W, height: H, prims: b.prims, theme };
}

/** Punto medio de una pieza para el callout */
function midPoint(c: Component): THREE.Vector3 | null {
  if (c.type === 'ELBOW' && c.ports.length >= 2) return PcfImporter.elbowVertex(c.ports[0], c.ports[1]);
  if ((c.type === 'TEE' || c.type === 'CROSS') && c.centerline[1]) return c.centerline[1];
  if (c.type === 'OLET' && c.centerline.length >= 2) return c.centerline[0].clone().lerp(c.centerline[1], 0.5);
  if (c.ports.length >= 2) return c.ports[0].position.clone().lerp(c.ports[1].position, 0.5);
  if (c.centerline.length >= 2) return c.centerline[0].clone().lerp(c.centerline[c.centerline.length - 1], 0.5);
  return c.ports[0]?.position ?? null;
}

const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];
const mul = (a: Pt, k: number): Pt => [a[0] * k, a[1] * k];
const len = (a: Pt) => Math.hypot(a[0], a[1]);
const norm = (a: Pt): Pt => {
  const l = len(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l] : [1, 0];
};
const perp = (a: Pt): Pt => [-a[1], a[0]];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Tamaño de símbolo en papel según el diámetro */
const symSize = (nd: number) => Math.min(4.6, Math.max(1.9, 1.5 + 0.44 * nd));

/** Dibuja una punta de flecha cerrada rellena apuntando hacia `tip` desde dirección `dir` */
function filledArrow(b: SheetBuilder, tip: Pt, dir: Pt, length: number, halfWidth: number, layer: Layer) {
  const d = norm(dir);
  const n = perp(d);
  const base = sub(tip, mul(d, length));
  b.poly([tip, add(base, mul(n, halfWidth)), add(base, mul(n, -halfWidth))], true, 0.12, layer, true);
}

/** Pequeño tick de soldadura/conexión en una boca de accesorio BW o roscada */
function weldTick(b: SheetBuilder, p: Pt, dir: Pt, halfLen: number, layer: Layer) {
  const n = perp(norm(dir));
  b.line(add(p, mul(n, halfLen)), add(p, mul(n, -halfLen)), 0.3, layer);
}

/** Copa / corchete en U de Socket Weld (SW) estilo AutoCAD Plant 3D abriendo hacia el caño entrante */
function drawSocketCup(b: SheetBuilder, p: Pt, dirToPipe: Pt, size: number, layer: Layer) {
  const d = norm(dirToPipe);
  const n = perp(d);
  const h = clamp(size * 0.62, 1.35, 2.05);
  const leg = h * 0.9;
  const p1 = add(add(p, mul(n, h)), mul(d, leg));
  const p2 = add(p, mul(n, h));
  const p3 = add(p, mul(n, -h));
  const p4 = add(add(p, mul(n, -h)), mul(d, leg));
  b.poly([p1, p2, p3, p4], false, layer === 'FADED' ? 0.2 : 0.36, layer);
}

/** Doble triángulo relleno de soldadura de filete (dorso de brida Slip-On apuntando al caño) */
function drawFilletPair(b: SheetBuilder, p: Pt, dirToPipe: Pt, size: number, layer: Layer) {
  const d = norm(dirToPipe);
  const n = perp(d);
  const h = clamp(size * 0.44, 0.85, 1.3);
  const l = h * 1.15;
  const lw = layer === 'FADED' ? 0.14 : 0.18;
  b.poly([p, add(p, mul(n, h)), add(p, mul(d, l))], true, lw, layer, true);
  b.poly([p, add(p, mul(n, -h)), add(p, mul(d, l))], true, lw, layer, true);
}

/** Tipo de extremo de una boca según junta, catálogo, SKEY o descripción */
function portEndKind(c: Component, port: Port, graph: PipingGraph): 'SW' | 'SO' | 'THD' | 'BW' | 'FL' {
  if (isFaceEnd(port)) return 'FL';
  const j = port.connectedJointId ? graph.joints.get(port.connectedJointId) : undefined;
  if (j?.type === 'SOCKETWELD') return 'SW';
  if (j?.type === 'SLIPON') return 'SO';
  if (j?.type === 'THREADED') return 'THD';
  if (port.plantEndType === 'SO') return 'SO';
  if (port.plantEndType === 'SW' || port.endType === 'SW') return 'SW';
  if (port.plantEndType === 'THD' || port.endType === 'THD') return 'THD';
  const sk = (c.parameters.skey ?? '').toUpperCase();
  if (sk.endsWith('SO')) return 'SO';
  if (sk.endsWith('SW') || sk.endsWith('SI')) return 'SW';
  if (sk.endsWith('SC') || sk.endsWith('TH')) return 'THD';
  if (c.type !== 'PIPE') {
    const desc = `${c.parameters.familyDescription ?? ''} ${c.parameters.description ?? ''}`;
    if (/\bSW\b|SOCKET/i.test(desc)) return 'SW';
    if (/\bSO\b|SLIP[\s-]?ON/i.test(desc)) return 'SO';
    if (/\bTHD\b|\bNPT\b|ROSC/i.test(desc)) return 'THD';
  }
  return 'BW';
}

/** Clasifica una brida para su símbolo isométrico estilo AutoCAD Plant 3D */
function flangeKindOf(c: Component, graph: PipingGraph): 'BLIND' | 'SO' | 'SW' | 'THD' | 'WN' {
  const sk = (c.parameters.skey ?? '').toUpperCase();
  const desc = `${c.parameters.familyDescription ?? ''} ${c.parameters.description ?? ''}`;
  if (c.ports.length <= 1 || sk === 'FLBL' || /CIEGA|BLIND/i.test(desc)) return 'BLIND';
  const other = c.ports.find((p) => !isFaceEnd(p)) ?? c.ports[0];
  const ek = other ? portEndKind(c, other, graph) : 'BW';
  if (sk === 'FLSO' || ek === 'SO' || /\bSO\b|SLIP[\s-]?ON/i.test(desc)) return 'SO';
  if (sk === 'FLSW' || sk === 'FLSI' || ek === 'SW' || /\bSW\b|SOCKET/i.test(desc)) return 'SW';
  if (sk === 'FLSC' || ek === 'THD' || /\bTHD\b|\bNPT\b|ROSC/i.test(desc)) return 'THD';
  return 'WN';
}

/** Marca de extremo de accesorio: copa SW estilo Plant 3D, tick roscado o tick BW */
function drawFittingEnd(
  b: SheetBuilder,
  graph: PipingGraph,
  c: Component,
  port: Port,
  p: Pt,
  dirToPipe: Pt,
  size: number,
  symLayer: Layer,
  isFaded: boolean
) {
  const ek = portEndKind(c, port, graph);
  if (ek === 'SW') {
    drawSocketCup(b, p, dirToPipe, size, isFaded ? 'FADED' : 'WELD');
  } else if (ek === 'THD') {
    weldTick(b, p, dirToPipe, 1.05, symLayer);
  } else if (ek === 'BW') {
    weldTick(b, p, dirToPipe, 0.75, symLayer);
  }
}

/** Triángulo rayado de desvío (Rolling Offset / pendiente) estilo AutoCAD Plant 3D */
function drawRollingOffset(b: SheetBuilder, a3: THREE.Vector3, b3: THREE.Vector3, P: (v: THREE.Vector3) => Pt) {
  const dx = b3.x - a3.x;
  const dy = b3.y - a3.y;
  const dz = b3.z - a3.z;
  const axes = [Math.abs(dx) > 5, Math.abs(dy) > 5, Math.abs(dz) > 5].filter(Boolean).length;
  if (axes < 2) return;

  const pA = P(a3);
  const pB = P(b3);
  if (len(sub(pB, pA)) < 6) return;

  // Primer triángulo: desvío horizontal en planta (o vertical si es en plano XZ/YZ)
  const drawHatchTriangle = (u3: THREE.Vector3, corner3: THREE.Vector3, v3: THREE.Vector3) => {
    const u = P(u3);
    const c = P(corner3);
    const v = P(v3);
    if (len(sub(c, u)) < 2.5 || len(sub(v, c)) < 2.5) return;
    b.line(u, c, 0.16, 'HATCH', true);
    b.line(c, v, 0.16, 'HATCH', true);
    // Líneas rayadas paralelas al cateto c->v
    const steps = Math.max(3, Math.min(8, Math.floor(len(sub(c, u)) / 3)));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const p1: Pt = [u[0] + (c[0] - u[0]) * t, u[1] + (c[1] - u[1]) * t];
      const p2: Pt = [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
      b.line(p1, p2, 0.11, 'HATCH');
    }
  };

  if (Math.abs(dx) > 5 && Math.abs(dy) > 5 && Math.abs(dz) > 5) {
    // Desvío 3D: planta (X luego Y) + elevación (Z)
    const pX = new THREE.Vector3(b3.x, a3.y, a3.z);
    const pXY = new THREE.Vector3(b3.x, b3.y, a3.z);
    drawHatchTriangle(a3, pX, pXY);
    drawHatchTriangle(a3, pXY, b3);
  } else if (Math.abs(dx) > 5 && Math.abs(dy) > 5) {
    drawHatchTriangle(a3, new THREE.Vector3(b3.x, a3.y, a3.z), b3);
  } else if (Math.abs(dx) > 5 && Math.abs(dz) > 5) {
    drawHatchTriangle(a3, new THREE.Vector3(b3.x, a3.y, a3.z), b3);
  } else {
    drawHatchTriangle(a3, new THREE.Vector3(a3.x, b3.y, a3.z), b3);
  }
}

function drawComponent(b: SheetBuilder, graph: PipingGraph, c: Component, P: (v: THREE.Vector3) => Pt, layer: 'PIPE' | 'FADED') {
  const isFaded = layer === 'FADED';
  const pipeW = isFaded ? 0.26 : 0.75;
  const symW = isFaded ? 0.2 : 0.38;
  const symLayer: Layer = isFaded ? 'FADED' : 'SYMBOL';
  const weldLayer: Layer = isFaded ? 'FADED' : 'WELD';
  const s = symSize(c.parameters.nominalDiameter);
  const ports = c.ports.map((p) => P(p.position));

  switch (c.type) {
    case 'PIPE':
      if (ports.length >= 2) b.line(ports[0], ports[1], pipeW, layer);
      return;
    case 'ELBOW': {
      if (c.ports.length < 2) return;
      const v = P(PcfImporter.elbowVertex(c.ports[0], c.ports[1]));
      b.poly([ports[0], v, ports[1]], false, pipeW, layer);
      // Extremos de codo: copa SW estilo Plant 3D o tick BW
      drawFittingEnd(b, graph, c, c.ports[0], ports[0], sub(ports[0], v), s, symLayer, isFaded);
      drawFittingEnd(b, graph, c, c.ports[1], ports[1], sub(ports[1], v), s, symLayer, isFaded);
      return;
    }
    case 'TEE':
    case 'CROSS': {
      const ctr = c.centerline[1] ? P(c.centerline[1]) : ports[0];
      ports.forEach((p, idx) => {
        b.line(ctr, p, pipeW, layer);
        drawFittingEnd(b, graph, c, c.ports[idx], p, sub(p, ctr), s, symLayer, isFaded);
      });
      b.circle(ctr, 0.7, symW, symLayer, true);
      return;
    }
    case 'OLET': {
      const a = P(c.centerline[0] ?? c.ports[0].position);
      const e = ports[0];
      b.line(a, e, pipeW, layer);
      const d = norm(sub(e, a));
      const n = perp(d);
      const base = add(a, mul(d, Math.min(len(sub(e, a)) * 0.55, s)));
      b.poly(
        [add(a, mul(n, s * 0.75)), add(base, mul(n, s * 0.35)), add(base, mul(n, -s * 0.35)), add(a, mul(n, -s * 0.75))],
        true,
        symW,
        symLayer
      );
      if (portEndKind(c, c.ports[0], graph) === 'SW') {
        drawSocketCup(b, e, d, s, weldLayer);
      }
      return;
    }
    case 'REDUCER': {
      if (ports.length < 2) return;
      const d = norm(sub(ports[1], ports[0]));
      const n = perp(d);
      const s2 = symSize(c.parameters.reducedNominalDiameter ?? c.parameters.nominalDiameter) * 0.62;
      const s1 = s * 0.65;
      const ecc = (c.parameters.lateralOffset ?? 0) > 0.01;
      const pts: Pt[] = ecc
        ? [add(ports[0], mul(n, s1)), add(ports[1], mul(n, s1)), add(ports[1], mul(n, s1 - 2 * s2)), add(ports[0], mul(n, -s1))]
        : [add(ports[0], mul(n, s1)), add(ports[1], mul(n, s2)), add(ports[1], mul(n, -s2)), add(ports[0], mul(n, -s1))];
      b.poly(pts, true, symW, symLayer);
      if (ecc) b.line(add(ports[0], mul(n, s1)), add(ports[1], mul(n, s1)), symW * 1.6, symLayer);
      if (portEndKind(c, c.ports[0], graph) === 'SW') drawSocketCup(b, ports[0], mul(d, -1), s, weldLayer);
      if (portEndKind(c, c.ports[1], graph) === 'SW') drawSocketCup(b, ports[1], d, s, weldLayer);
      return;
    }
    case 'FLANGE': {
      const kind = flangeKindOf(c, graph);
      if (kind === 'BLIND' || c.ports.length === 1) {
        // Brida ciega: barra de cara + placa ciega cerrada
        const f = ports[0];
        const ref = c.centerline[1] ? P(c.centerline[1]) : add(f, [s, 0]);
        const d = norm(sub(ref, f));
        const n = perp(d);
        const back = add(f, mul(d, Math.max(1.4, s * 0.52)));
        const h = s * 1.35;
        b.line(add(f, mul(n, h)), add(f, mul(n, -h)), symW * 2.0, symLayer);
        b.poly([add(f, mul(n, h)), add(back, mul(n, h)), add(back, mul(n, -h)), add(f, mul(n, -h))], true, symW * 1.1, symLayer);
        b.line(add(f, mul(n, h * 0.65)), add(back, mul(n, -h * 0.65)), symW * 0.7, symLayer);
        return;
      }
      const face = c.ports.find((p) => isFaceEnd(p)) ?? c.ports[c.ports.length - 1];
      const other = c.ports.find((p) => p !== face);
      const f = P(face.position);
      const o = other ? P(other.position) : add(f, [s, 0]);
      b.line(o, f, pipeW, layer);
      const dToFace = norm(sub(f, o));
      const dToPipe = mul(dToFace, -1);
      const n = perp(dToFace);
      const segLen = len(sub(f, o));

      // Cara de brida (barra perpendicular gruesa común a todas las bridas)
      b.line(add(f, mul(n, s * 1.35)), add(f, mul(n, -s * 1.35)), symW * 1.9, symLayer);

      if (kind === 'SO') {
        // Brida Slip-On (FLSO): cuerpo/collarín rectangular compacto detrás de la cara (sin cuello cónico)
        // El caño se desliza dentro y lleva doble filete (el lazo de soldaduras dibuja los filetes)
        const back = segLen >= 1.8 ? o : add(f, mul(dToPipe, 1.8));
        const hubH = s * 0.62;
        b.line(add(f, mul(n, hubH)), add(back, mul(n, hubH)), symW * 0.95, symLayer);
        b.line(add(f, mul(n, -hubH)), add(back, mul(n, -hubH)), symW * 0.95, symLayer);
        b.line(add(back, mul(n, s * 0.9)), add(back, mul(n, -s * 0.9)), symW * 1.15, symLayer);
      } else if (kind === 'SW') {
        // Brida Socket Weld (FLSW): cuerpo compacto + copa en U estilo Plant 3D abriendo hacia el caño
        const back = segLen >= 1.8 ? o : add(f, mul(dToPipe, 1.8));
        drawSocketCup(b, back, dToPipe, s, weldLayer);
      } else if (kind === 'THD') {
        // Brida roscada (FLSC): cuerpo compacto + tick de rosca
        const back = segLen >= 1.8 ? o : add(f, mul(dToPipe, 1.8));
        weldTick(b, back, dToPipe, 1.05, symLayer);
      } else {
        // Brida Weld Neck (FLWN): barra de cara + cuello cónico ahusado hacia la soldadura BW en `o`
        const coneLen = Math.min(segLen, Math.max(2.4, s * 1.55));
        const neckEnd = add(f, mul(dToPipe, coneLen));
        b.line(add(f, mul(n, s * 0.56)), add(neckEnd, mul(n, s * 0.14)), symW * 0.95, symLayer);
        b.line(add(f, mul(n, -s * 0.56)), add(neckEnd, mul(n, -s * 0.14)), symW * 0.95, symLayer);
      }
      return;
    }
    case 'VALVE': {
      if (ports.length < 2) return;
      let [a, e] = ports;
      const m = mul(add(a, e), 0.5);
      const d = norm(sub(e, a));
      const half = Math.max(len(sub(e, a)) / 2, s * 1.25);
      a = add(m, mul(d, -half));
      e = add(m, mul(d, half));
      const n = perp(d);
      const up = n[1] >= 0 ? n : mul(n, -1);
      const kind =
        c.parameters.visual?.valveKind ?? valveKindFrom(c.parameters.familyDescription || c.parameters.description, undefined, c.parameters.skey);
      const isFlanged = c.ports.some((p) => isFaceEnd(p));

      if (kind === 'butterfly') {
        // Mariposa: barras laterales + disco inclinado con centro + palanca
        b.line(add(a, mul(n, s)), add(a, mul(n, -s)), symW * 1.4, symLayer);
        b.line(add(e, mul(n, s)), add(e, mul(n, -s)), symW * 1.4, symLayer);
        b.line(add(a, mul(n, -s * 0.85)), add(e, mul(n, s * 0.85)), symW * 1.3, symLayer);
        b.circle(m, s * 0.28, symW, symLayer, true);
        const top = add(m, mul(up, s * 1.7));
        b.line(m, top, symW, symLayer);
        b.line(top, add(top, mul(d, s * 1.15)), symW * 1.4, symLayer);
      } else if (kind === 'check') {
        // Retención: cuerpo con diagonal interna + flecha de flujo (sin volante)
        b.poly([add(a, mul(n, s)), add(a, mul(n, -s)), add(e, mul(n, -s)), add(e, mul(n, s))], true, symW, symLayer);
        b.line(add(a, mul(n, s)), add(e, mul(n, -s)), symW * 1.2, symLayer);
        filledArrow(b, add(m, mul(d, s * 0.9)), d, s * 0.75, s * 0.35, symLayer);
      } else {
        // Moño estándar (compuerta, globo, esfera, macho)
        b.poly([add(a, mul(n, s)), add(a, mul(n, -s)), m], true, symW, symLayer);
        b.poly([add(e, mul(n, s)), add(e, mul(n, -s)), m], true, symW, symLayer);
        if (kind === 'globe') {
          b.circle(m, s * 0.42, symW, symLayer, true);
        } else if (kind === 'ball') {
          b.circle(m, s * 0.48, symW * 1.1, symLayer, false);
        } else if (kind === 'plug') {
          const r = s * 0.45;
          b.poly([add(m, mul(d, r)), add(m, mul(n, r)), add(m, mul(d, -r)), add(m, mul(n, -r))], true, symW, symLayer);
        }
        const top = add(m, mul(up, s * 1.8));
        b.line(m, top, symW, symLayer);
        if (kind === 'ball' || kind === 'plug') {
          // Palanca en L
          b.line(top, add(top, mul(d, s * 1.25)), symW * 1.5, symLayer);
        } else {
          // Volante en T
          b.line(add(top, mul(d, -s * 0.85)), add(top, mul(d, s * 0.85)), symW * 1.4, symLayer);
        }
      }
      if (isFlanged) {
        b.line(add(a, mul(n, s * 1.3)), add(a, mul(n, -s * 1.3)), symW * 1.7, symLayer);
        b.line(add(e, mul(n, s * 1.3)), add(e, mul(n, -s * 1.3)), symW * 1.7, symLayer);
      } else {
        if (portEndKind(c, c.ports[0], graph) === 'SW') drawSocketCup(b, ports[0], mul(d, -1), s, weldLayer);
        if (portEndKind(c, c.ports[1], graph) === 'SW') drawSocketCup(b, ports[1], d, s, weldLayer);
      }
      return;
    }
    case 'INSTRUMENT': {
      if (ports.length < 2) return;
      b.line(ports[0], ports[1], pipeW, layer);
      const mid = mul(add(ports[0], ports[1]), 0.5);
      b.circle(mid, s * 1.15, symW * 1.1, symLayer);
      b.line([mid[0] - s * 1.15, mid[1]], [mid[0] + s * 1.15, mid[1]], symW * 0.7, symLayer);
      return;
    }
    case 'CAP': {
      const a = ports[0];
      const e = c.centerline[1] ? P(c.centerline[1]) : add(a, [s, 0]);
      const d = norm(sub(e, a));
      const n = perp(d);
      const end = add(a, mul(d, Math.max(len(sub(e, a)), s * 0.85)));
      b.line(a, end, pipeW, layer);
      b.line(add(end, mul(n, s * 0.85)), add(end, mul(n, -s * 0.85)), symW * 2, symLayer);
      if (portEndKind(c, c.ports[0], graph) === 'SW') {
        drawSocketCup(b, a, mul(d, -1), s, weldLayer);
      }
      return;
    }
    case 'COUPLING': {
      if (ports.length < 2) return;
      const d = norm(sub(ports[1], ports[0]));
      const n = perp(d);
      const isSw = portEndKind(c, c.ports[0], graph) === 'SW' || portEndKind(c, c.ports[1], graph) === 'SW';
      if (isSw) {
        b.line(ports[0], ports[1], pipeW, layer);
        drawSocketCup(b, ports[0], mul(d, -1), s, weldLayer);
        drawSocketCup(b, ports[1], d, s, weldLayer);
      } else {
        const k = s * 0.7;
        b.poly([add(ports[0], mul(n, k)), add(ports[1], mul(n, k)), add(ports[1], mul(n, -k)), add(ports[0], mul(n, -k))], true, symW, symLayer);
      }
      return;
    }
    default:
      if (ports.length >= 2) b.line(ports[0], ports[1], pipeW, layer);
      else if (c.centerline.length >= 2) b.line(P(c.centerline[0]), P(c.centerline[1]), pipeW, layer);
  }
}

/** Símbolo de soporte Plant 3D sobre la cañería + recuadro [item] */
function drawSupport(
  b: SheetBuilder,
  mark: SupportMark,
  host: Component,
  P: (v: THREE.Vector3) => Pt,
  iso: (v: THREE.Vector3) => Pt,
  itemNum?: number
) {
  const p = P(mark.position);
  const frame = supportFrame(mark, host);
  const away2 = norm(iso(frame.away));
  const axis2 = norm(iso(frame.axis));
  const side = perp(away2);
  const tip = add(p, mul(away2, 5.2));

  if (mark.kind === 'ANCLAJE') {
    // Símbolo de anclaje / punto fijo estilo Plant 3D (doble cruz / asterisco grueso)
    const r = 2.2;
    b.line([p[0] - r, p[1] - r], [p[0] + r, p[1] + r], 0.35, 'SUPPORT');
    b.line([p[0] - r, p[1] + r], [p[0] + r, p[1] - r], 0.35, 'SUPPORT');
    b.line(add(p, mul(side, r * 1.1)), add(p, mul(side, -r * 1.1)), 0.35, 'SUPPORT');
  } else if (mark.kind === 'GUIA') {
    // Guía: doble barra paralela al caño + pie
    b.line(p, tip, 0.3, 'SUPPORT');
    const g1 = add(p, mul(away2, 2.2));
    b.line(add(g1, mul(axis2, -2)), add(g1, mul(axis2, 2)), 0.35, 'SUPPORT');
    b.line(add(tip, mul(side, -2)), add(tip, mul(side, 2)), 0.35, 'SUPPORT');
  } else if (mark.kind === 'COLGANTE') {
    // Colgante: varilla hacia arriba + barra de techo
    const top = add(p, [0, 5.5]);
    b.line(p, top, 0.3, 'SUPPORT');
    b.line([top[0] - 2.2, top[1]], [top[0] + 2.2, top[1]], 0.4, 'SUPPORT');
  } else {
    // Apoyo clásico: flecha tocando el caño + base zapata
    b.line(p, tip, 0.3, 'SUPPORT');
    filledArrow(b, p, mul(away2, -1), 1.8, 0.7, 'SUPPORT');
    b.line(add(tip, mul(side, -2.2)), add(tip, mul(side, 2.2)), 0.4, 'SUPPORT');
  }

  if (itemNum !== undefined) {
    itemBoxCallout(b, tip, String(itemNum), 'SUPPORT');
  }
  if (mark.tag) placeLabel(b, tip, mark.tag, 1.8, 'SUPPORT', true, 3.2);
}

/** Rosa de los vientos estilo AutoCAD Plant 3D (círculo grueso + N + flecha isométrica sólida) */
function drawNorth(b: SheetBuilder, at: Pt, iso: (v: THREE.Vector3) => Pt) {
  const [nx, ny] = iso(new THREE.Vector3(0, 1, 0));
  const d = norm([nx, ny]);
  const n = perp(d);
  const r = 6.2;
  b.reserve([at[0] - r - 4, at[1] - r - 4, at[0] + r + 4, at[1] + r + 4]);
  b.circle(at, r, 0.45, 'TEXT');
  b.circle(at, r - 0.7, 0.16, 'TEXT');
  const tip = add(at, mul(d, r + 4.2));
  const base = add(at, mul(d, r - 0.4));
  b.poly([tip, add(base, mul(n, 1.8)), add(base, mul(n, -1.8))], true, 0.2, 'TEXT', true);
  b.text([at[0], at[1] - 2.1], 'N', 5.8, 'TEXT', { align: 'c', bold: true });
}

/** Etiqueta de línea y flecha de flujo sobre el tramo recto más largo */
function drawLineTagAndFlow(
  b: SheetBuilder,
  graph: PipingGraph,
  comps: Component[],
  spool: Spool | null,
  P: (v: THREE.Vector3) => Pt
) {
  let best: { c: Component; a: Pt; e: Pt; paperLen: number } | null = null;
  for (const c of comps) {
    if (c.type !== 'PIPE' || c.ports.length < 2) continue;
    const a = P(c.ports[0].position);
    const e = P(c.ports[1].position);
    const l = len(sub(e, a));
    if (!best || l > best.paperLen) best = { c, a, e, paperLen: l };
  }
  if (!best || best.paperLen < 18) return;

  const d = norm(sub(best.e, best.a));
  const n = perp(d);
  const mid = mul(add(best.a, best.e), 0.5);
  // Flecha de sentido de flujo estilo Plant 3D sobre el caño
  const arrowPos = add(mid, mul(d, Math.min(8, best.paperLen * 0.22)));
  filledArrow(b, arrowPos, d, 3.0, 1.05, 'TEXT');

  const lineNo = best.c.parameters.lineNumber || spool?.lineNumber || graph.activeLineNumber;
  const spec = best.c.specCode || graph.activeSpec;
  const nd = fmtNd(best.c.parameters.nominalDiameter);
  const tag = `${lineNo} · ${nd} · ${spec}`;
  const size = 2.15;
  const w = textWidth(tag, size, true);
  let ang = (Math.atan2(d[1], d[0]) * 180) / Math.PI;
  if (ang > 90) ang -= 180;
  if (ang <= -90) ang += 180;
  const up = n[1] >= 0 ? n : mul(n, -1);
  const rad = (ang * Math.PI) / 180;
  const halfX = Math.abs(Math.cos(rad)) * (w / 2) + Math.abs(Math.sin(rad)) * (size / 2) + 0.8;
  const halfY = Math.abs(Math.sin(rad)) * (w / 2) + Math.abs(Math.cos(rad)) * (size / 2) + 0.8;
  for (const off of [5.2, -6.2, 9.0, -9.8]) {
    const pos = add(mid, mul(up, off));
    const box: Box = [pos[0] - halfX, pos[1] - halfY, pos[0] + halfX, pos[1] + halfY];
    if (b.free(box)) {
      b.reserve(box);
      b.text(pos, tag, size, 'TEXT', { align: 'c', angle: ang, bold: true });
      break;
    }
  }
}

/** Bloque multilínea estilo AutoCAD Plant 3D para extremos libres (OPEN END + E / N / EL) */
function drawOpenEndCallout(b: SheetBuilder, p: Pt, v: THREE.Vector3) {
  const lines = ['EXTREMO LIBRE', `E ${Math.round(v.x)}`, `N ${Math.round(v.y)}`, `EL ${v.z >= 0 ? '+' : ''}${Math.round(v.z)}`];
  const size = 1.85;
  const lh = 2.45;
  const blockW = Math.max(...lines.map((l, i) => textWidth(l, size, i === 0))) + 1.5;
  const blockH = lines.length * lh + 1;

  const candidates: Pt[] = [
    [10, 10],
    [-10 - blockW, 10],
    [10, -10 - blockH],
    [-10 - blockW, -10 - blockH],
    [16, 4],
    [-16 - blockW, 4],
    [4, 16],
    [4, -16 - blockH]
  ];
  let chosen: Pt | null = null;
  for (const off of candidates) {
    const x = p[0] + off[0];
    const y = p[1] + off[1];
    const box: Box = [x - 0.6, y - 0.6, x + blockW + 0.6, y + blockH + 0.6];
    if (b.free(box)) {
      b.reserve(box);
      chosen = [x, y];
      break;
    }
  }
  if (!chosen) {
    chosen = [
      clamp(p[0] + 6, b.area.x0 + 1, b.area.x1 - blockW - 1),
      clamp(p[1] + 6, b.area.y0 + 1, b.area.y1 - blockH - 1)
    ];
  }
  const [x, y] = chosen;
  const kneeX = x > p[0] ? x : x + blockW;
  // Subrayado limpio justo debajo de "EXTREMO LIBRE" y por encima de "E / N / EL"
  const kneeY = y + (lines.length - 1) * lh - 0.15;
  b.line(p, [kneeX, kneeY], 0.16, 'TEXT');
  b.line([x, kneeY], [x + blockW, kneeY], 0.16, 'TEXT');
  b.circle(p, 0.55, 0.15, 'TEXT', true);
  lines.forEach((l, i) => {
    const ly = y + (lines.length - 1 - i) * lh + (i === 0 ? 0.55 : 0.2);
    b.text([x + 0.4, ly], l, size, 'TEXT', { bold: i === 0 });
  });
}

/** Ubica una etiqueta cerca de un punto sin encimarla con otras ni salir del área */
function placeLabel(b: SheetBuilder, p: Pt, s: string, size: number, layer: Layer, bold: boolean, dist = 3) {
  const w = textWidth(s, size, bold);
  const offsets: Pt[] = [];
  for (const k of [1, 1.8, 2.8, 4]) {
    const r = dist * k;
    offsets.push(
      [r * 0.45, r * 0.6],
      [-r * 0.45 - w, r * 0.6],
      [r * 0.45, -r * 0.6 - size],
      [-r * 0.45 - w, -r * 0.6 - size],
      [-w / 2, r],
      [-w / 2, -r - size]
    );
  }
  for (const o of offsets) {
    const x = p[0] + o[0];
    const y = p[1] + o[1];
    const box: Box = [x - 0.4, y - 0.4, x + w + 0.4, y + size + 0.4];
    if (b.free(box)) {
      b.reserve(box);
      if (Math.hypot(o[0] + w / 2, o[1] + size / 2) > dist * 2.2) b.line(p, [x + (o[0] < 0 ? w : 0), y + size / 2], 0.13, layer);
      b.text([x, y], s, size, layer, { bold });
      return;
    }
  }
  const fx = clamp(p[0] + dist, b.area.x0 + 1, b.area.x1 - w - 1);
  const fy = clamp(p[1] + dist, b.area.y0 + 1, b.area.y1 - size - 1);
  b.text([fx, fy], s, size, layer, { bold });
}

/** Recuadro cuadrado estilo AutoCAD Plant 3D [2] con líder a la pieza */
function itemBoxCallout(b: SheetBuilder, p: Pt, label: string, layer: Layer = 'TEXT') {
  const hw = Math.max(2.1, textWidth(label, 2.2, true) / 2 + 1.0);
  const hh = 2.1;
  for (const k of [8.5, 12, 16, 21, 27]) {
    for (const ang of [55, 125, -55, -125, 15, 165, -15, -165, 90, -90]) {
      const a = (ang * Math.PI) / 180;
      const c: Pt = [p[0] + Math.cos(a) * k, p[1] + Math.sin(a) * k];
      const box: Box = [c[0] - hw - 0.4, c[1] - hh - 0.4, c[0] + hw + 0.4, c[1] + hh + 0.4];
      if (b.free(box)) {
        b.reserve(box);
        const d = norm(sub(p, c));
        const edge: Pt = [c[0] + d[0] * hw, c[1] + d[1] * hh];
        b.line(edge, p, 0.16, layer);
        b.circle(p, 0.45, 0.12, layer, true);
        b.rect(c[0] - hw, c[1] - hh, hw * 2, hh * 2, 0.28, layer);
        b.text([c[0], c[1] - 0.85], label, 2.2, layer, { align: 'c', bold: true });
        return;
      }
    }
  }
}

/** Diamante / hexágono alargado estilo Isogen <N-01> para identificar cortes de caño */
function cutDiamond(b: SheetBuilder, p: Pt, label: string) {
  const size = 1.9;
  const tw = textWidth(label, size, true);
  const hw = tw / 2 + 1.1;
  const tip = 1.6;
  const hh = 1.75;
  for (const k of [4.8, 7.8, 11, 15]) {
    for (const ang of [-60, 120, 60, -120, 90, -90, 0, 180]) {
      const a = (ang * Math.PI) / 180;
      const c: Pt = [p[0] + Math.cos(a) * k, p[1] + Math.sin(a) * k];
      const box: Box = [c[0] - hw - tip - 0.3, c[1] - hh - 0.3, c[0] + hw + tip + 0.3, c[1] + hh + 0.3];
      if (b.free(box)) {
        b.reserve(box);
        b.poly(
          [
            [c[0] - hw - tip, c[1]],
            [c[0] - hw, c[1] + hh],
            [c[0] + hw, c[1] + hh],
            [c[0] + hw + tip, c[1]],
            [c[0] + hw, c[1] - hh],
            [c[0] - hw, c[1] - hh]
          ],
          true,
          0.22,
          'TEXT'
        );
        b.text([c[0], c[1] - 0.72], label, size, 'TEXT', { align: 'c', bold: true });
        return;
      }
    }
  }
  placeLabel(b, p, label, size, 'TEXT', true, 4);
}

/** Puntos de cota de una pieza: centros de accesorios, caras de bridas, extremos de válvulas */
function dimPoints(graph: PipingGraph, c: Component): THREE.Vector3[] {
  switch (c.type) {
    case 'ELBOW':
      return c.ports.length >= 2 ? [PcfImporter.elbowVertex(c.ports[0], c.ports[1])] : [];
    case 'TEE':
    case 'CROSS':
      return c.centerline[1] ? [c.centerline[1]] : [];
    case 'OLET':
      return [c.centerline[0], c.ports[0]?.position].filter(Boolean) as THREE.Vector3[];
    case 'FLANGE':
      return c.ports.filter((p) => isFaceEnd(p) || !p.connectedJointId).map((p) => p.position);
    case 'PIPE': {
      return c.ports
        .filter((p) => {
          if (!p.connectedJointId) return true;
          return !!graph.joints.get(p.connectedJointId)?.fieldWeld;
        })
        .map((p) => p.position);
    }
    default:
      return c.ports.map((p) => p.position);
  }
}

/** Piezas que van en línea recta (sus dos bocas sobre el mismo eje) */
const INLINE = new Set<ComponentType>(['PIPE', 'VALVE', 'FLANGE', 'REDUCER', 'COUPLING', 'INSTRUMENT', 'CAP', 'MISC']);

function drawDimensions(
  b: SheetBuilder,
  graph: PipingGraph,
  comps: Component[],
  supports: SupportMark[],
  P: (v: THREE.Vector3) => Pt
) {
  const legs: { o: THREE.Vector3; d: THREE.Vector3; ids: Set<string> }[] = [];
  const legOf = new Map<string, number>();
  const axisOf = (c: Component) => {
    if (c.ports.length >= 2) return { o: c.ports[0].position, d: c.ports[1].position.clone().sub(c.ports[0].position) };
    if (c.centerline.length >= 2) return { o: c.centerline[0], d: c.centerline[1].clone().sub(c.centerline[0]) };
    return null;
  };
  const onLine = (o: THREE.Vector3, d: THREE.Vector3, p: THREE.Vector3) => {
    const v = p.clone().sub(o);
    return v.clone().sub(d.clone().multiplyScalar(v.dot(d))).length() < 1.0;
  };
  for (const c of comps) {
    if (!INLINE.has(c.type) || legOf.has(c.id)) continue;
    const ax = axisOf(c);
    if (!ax || ax.d.length() < 0.5) continue;
    const d = ax.d.clone().normalize();
    const leg = { o: ax.o.clone(), d, ids: new Set([c.id]) };
    const idx = legs.length;
    legs.push(leg);
    legOf.set(c.id, idx);
    const queue = [c];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const p of cur.ports) {
        const j = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
        if (!j) continue;
        const op = graph.ports.get(j.portAId === p.id ? j.portBId : j.portAId);
        const oc = op ? graph.components.get(op.componentId) : undefined;
        if (!oc || legOf.has(oc.id) || !INLINE.has(oc.type) || !comps.includes(oc)) continue;
        const oax = axisOf(oc);
        if (!oax || oax.d.length() < 0.5) continue;
        if (Math.abs(Math.abs(oax.d.clone().normalize().dot(d)) - 1) > 1e-3 || !onLine(leg.o, d, oax.o)) continue;
        legOf.set(oc.id, idx);
        leg.ids.add(oc.id);
        queue.push(oc);
      }
    }
  }

  for (const leg of legs) {
    const pts: THREE.Vector3[] = [];
    const candidates = new Set<Component>();
    for (const id of leg.ids) {
      const c = graph.components.get(id)!;
      candidates.add(c);
      for (const p of c.ports) {
        const j = p.connectedJointId ? graph.joints.get(p.connectedJointId) : undefined;
        const op = j ? graph.ports.get(j.portAId === p.id ? j.portBId : j.portAId) : undefined;
        const oc = op ? graph.components.get(op.componentId) : undefined;
        if (oc && !INLINE.has(oc.type)) candidates.add(oc);
      }
    }
    for (const c of comps) if (c.type === 'OLET') candidates.add(c);
    for (const c of candidates) for (const p of dimPoints(graph, c)) if (onLine(leg.o, leg.d, p)) pts.push(p);
    // Incluir posiciones de soportes sobre el tramo
    for (const sup of supports) {
      const host = graph.supportHost(sup);
      if (host && leg.ids.has(host.id) && onLine(leg.o, leg.d, sup.position)) pts.push(sup.position);
    }
    const sorted = pts
      .map((p) => ({ p, t: p.clone().sub(leg.o).dot(leg.d) }))
      .sort((a, z) => a.t - z.t);
    const uniq: { p: THREE.Vector3; t: number }[] = [];
    for (const q of sorted) if (!uniq.length || q.t - uniq[uniq.length - 1].t > 0.5) uniq.push(q);

    // Nivel 1: cotas parciales consecutivas
    for (let i = 0; i + 1 < uniq.length; i++) {
      dimension(b, P(uniq[i].p), P(uniq[i + 1].p), uniq[i + 1].t - uniq[i].t, false);
    }
    // Nivel 2: cota total de tramo cuando hay 2 o más tramos parciales (estilo Plant 3D)
    if (uniq.length >= 3) {
      const total = uniq[uniq.length - 1].t - uniq[0].t;
      if (total > 5) {
        dimension(b, P(uniq[0].p), P(uniq[uniq.length - 1].p), total, true);
      }
    }
  }
}

function dimension(b: SheetBuilder, a: Pt, z: Pt, valueMm: number, overall: boolean) {
  const dv = sub(z, a);
  const paperLen = len(dv);
  if (paperLen < 0.4) return;
  const d = norm(dv);
  let n = perp(d);
  if (n[1] < 0 || (Math.abs(n[1]) < 1e-6 && n[0] > 0)) n = mul(n, -1);
  const label = String(Math.round(valueMm));
  const size = overall ? 2.2 : 2.05;
  const w = textWidth(label, size, overall);
  const offs = overall ? [13, -13, 18, -18, 23] : [6.5, 10.5, -6.5, -10.5, 15, -15];
  for (let idx = 0; idx < offs.length; idx++) {
    const off = offs[idx];
    const nn = mul(n, off);
    const a2 = add(a, nn);
    const z2 = add(z, nn);
    const mid = mul(add(a2, z2), 0.5);
    const box: Box = [mid[0] - w / 2 - 0.5, mid[1] - 1, mid[0] + w / 2 + 0.5, mid[1] + size + 1.4];
    const last = idx === offs.length - 1;
    if (!b.free(box) && !(last && b.inArea(box))) continue;
    if (!b.inArea(box)) continue;
    b.reserve(box);
    const sgn = Math.sign(off);
    const ext = mul(n, sgn * 1.3);
    // Líneas de referencia con separación limpia desde el caño
    b.line(add(a, mul(n, sgn * 1.2)), add(a2, ext), 0.13, 'DIM');
    b.line(add(z, mul(n, sgn * 1.2)), add(z2, ext), 0.13, 'DIM');
    b.line(a2, z2, overall ? 0.2 : 0.17, 'DIM');

    // Flechas cerradas rellenas estilo AutoCAD Plant 3D
    const arrowLen = Math.min(2.1, paperLen * 0.35);
    const arrowHw = Math.min(0.55, arrowLen * 0.28);
    if (paperLen >= 3.2) {
      filledArrow(b, a2, mul(d, -1), arrowLen, arrowHw, 'DIM');
      filledArrow(b, z2, d, arrowLen, arrowHw, 'DIM');
    } else {
      // Cota muy corta: marcas oblicuas para no empastar
      const t: Pt = mul(norm(add(d, n)), 0.9);
      b.line(sub(a2, t), add(a2, t), 0.25, 'DIM');
      b.line(sub(z2, t), add(z2, t), 0.25, 'DIM');
    }

    let ang = (Math.atan2(d[1], d[0]) * 180) / Math.PI;
    if (ang > 90) ang -= 180;
    if (ang <= -90) ang += 180;
    const up: Pt = mul(perp(norm([Math.cos((ang * Math.PI) / 180), Math.sin((ang * Math.PI) / 180)])), 0.85);
    b.text(add(mid, up), label, size, 'DIM', { align: 'c', angle: ang, bold: overall });
    return;
  }
}

/** Extrae el schedule o rating (SCH/CLASS) de un componente para el BOM */
function schClassOf(c: Component): string {
  const p = c.parameters;
  const cls = p.pressureClass || c.ports.find((q) => q.pressureClass)?.pressureClass;
  const sch = p.schedule || c.ports.find((q) => q.schedule)?.schedule;
  if (c.type === 'PIPE') return (sch || '').replace(/^SCH\s*/i, '') || 'STD';
  if (cls && cls !== '0') return cls;
  if (sch) return sch.replace(/^SCH\s*/i, '');
  return '—';
}

function buildBom(graph: PipingGraph, comps: Component[], supports: SupportMark[], lineRes: SpoolResult | null): BomRow[] {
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
  const ids = new Set(comps.map((c) => c.id));
  for (const j of graph.joints.values()) {
    if (j.type !== 'FLANGED') continue;
    const pa = graph.ports.get(j.portAId);
    const pb = graph.ports.get(j.portBId);
    if (!pa || !pb || (!ids.has(pa.componentId) && !ids.has(pb.componentId))) continue;
    if (!lineRes && !(ids.has(pa.componentId) && ids.has(pb.componentId))) continue;
    const src = [graph.components.get(pa.componentId), graph.components.get(pb.componentId)].find((c) => c?.parameters.gasketDescription);
    const nd = fmtNd(Math.min(pa.nominalDiameter, pb.nominalDiameter));
    const cls = pa.pressureClass || pb.pressureClass || '—';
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
  // Soportes del modelo
  for (const sup of supports) {
    const host = graph.supportHost(sup);
    const nd = host ? fmtNd(host.parameters.nominalDiameter) : '—';
    const desc = sup.plantType ? `${sup.plantType} (${SUPPORT_DESC[sup.kind]})` : SUPPORT_DESC[sup.kind];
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

interface Col {
  h: string;
  w: number;
  align: 'l' | 'c' | 'r';
}

/** Tabla estilo Plant 3D con encabezado y bordes azules/técnicos */
function table(b: SheetBuilder, x: number, yTop: number, width: number, title: string, cols: Col[], rows: string[][], maxRows: number): number {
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
    b.text([x + 1, y - ROW + 1.05], `+${rows.length - maxRows} filas más: ver hoja de cada spool o CSV`, FONT, 'TABLE_TEXT');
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

function titleBlock(
  b: SheetBuilder,
  x: number,
  y: number,
  w: number,
  h: number,
  graph: PipingGraph,
  spool: Spool | null,
  title: string,
  o: IsoSheetOptions
) {
  b.rect(x, y, w, h, 0.5, 'FRAME');
  const comps = Array.from(graph.components.values());
  const specs = Array.from(new Set(comps.map((c) => c.specCode).filter(Boolean))).join(', ') || graph.activeSpec;
  const nds = Array.from(new Set(comps.map((c) => c.parameters.nominalDiameter)))
    .sort((a, z) => z - a)
    .map(fmtNd)
    .join(', ');
  const line = spool?.lineNumber ?? graph.activeLineNumber;
  const insul = o.insulationMm && o.insulationMm > 0 ? `${o.insulationMm} mm` : 'Sin aislación';
  const rowH = h / 6;
  const cell = (cx: number, cy: number, cw: number, label: string, value: string, big = false) => {
    b.rect(cx, cy, cw, rowH, 0.18, 'FRAME');
    b.text([cx + 1, cy + rowH - 1.9], label, 1.5, 'FADED');
    b.text([cx + 1, cy + 1.15], fitText(value, big ? 2.9 : 2.25, cw - 2, big), big ? 2.9 : 2.25, 'TEXT', { bold: big });
  };
  const half = w / 2;
  const third = w / 3;
  cell(x, y + rowH * 5, w, 'PROYECTO', o.project || '—', true);
  cell(x, y + rowH * 4, w, 'PLANO', title, true);
  cell(x, y + rowH * 3, half, 'LÍNEA', line);
  cell(x + half, y + rowH * 3, half, 'SPEC', specs);
  cell(x, y + rowH * 2, third, 'DIÁMETROS', nds);
  cell(x + third, y + rowH * 2, third, 'AISLACIÓN', insul);
  cell(x + third * 2, y + rowH * 2, third, 'ESCALA', 'S/E (N.T.S.)');
  cell(x, y + rowH, half, 'DIBUJÓ', o.drawnBy || 'Achero Plant 3D');
  cell(x + half, y + rowH, half, 'FECHA', o.date || new Date().toLocaleDateString('es-AR'));
  cell(x, y, half, 'REVISIÓN', o.revision || '0');
  b.rect(x + half, y, half, rowH, 0.18, 'FRAME');
  b.text([x + half + 1, y + rowH - 1.9], 'HOJA', 1.5, 'FADED');
  b.text([x + half + 1, y + 1.15], '#HOJA#', 2.25, 'TEXT', { bold: true });
}
