import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { EquipmentRecord } from '../equipment/equipmentCatalog';
import { STRUCTURE_PRESETS, StructuralElement } from '../structure/structureCatalog';
import { shapeOf, SUPPORT_SHAPES } from '../supports/supportTypes';
import type { Component, ComponentType, SupportKind, SupportMark } from '../../types/piping';
import { drawDimLine } from './isoDimensions';
import { lineName, lineTags } from './orthoLabels';
import { dimPoints } from './dimPoints';
import { meshOutline } from './meshOutline';
import { DimAxis, DimPick, DimPoint, DimTargets, DimWindow, dimId, OrthoDims, packDims } from './orthoDims';
import { fittingCenter } from '../graph/fittingCenter';
import { buildBom, fmtNd, titleRows, VALVE_TITLE, valveRows } from './isoTables';
import { drawSpec, sheetList, specHeight, TABLE_GAP, tablePages, TableSpec } from './isoTableSheet';
import { Body, ClipBox, clipConvex, equipmentBodies, pipingBodies, ring, structureBodies } from './orthoSolids';
import { Obb, add, obb, obbOverlap, segmentHitsObb, sub } from './paperGeometry';
import { IsoTheme, Layer, PAPER, PaperSize, Pt, Sheet, fitText, textWidth } from './sheet';
import { DrawArea, SheetBuilder } from './sheetBuilder';

/**
 * Planos ortogonales 2D estilo AutoCAD Plant 3D en Espacio Papel (Paper Space):
 * - Disposición General (Plantas, Alzado, Perfil ISO-E + Vista 3D de conjunto)
 * - Plantas de cañerías con ejes estructurales y burbujas
 * - Cortes y Elevaciones con marcas de sección, rayado y nivel N.P.T. +/-0
 * - Detalles ampliados (ventana base con recuadro de llamada + ventana DETALLE D1)
 * - Marco normalizado con zonas, recuadros MVPORT con escala gráfica, cuadro de revisiones y cajetín Plant 3D.
 */

export type OrthoView = 'PLANTA' | 'ALZADO' | 'PERFIL';
export type OrthoPipeStyle = 'double' | 'single' | 'mixed';
export type OrthoDocKind = 'ga' | 'plan' | 'section' | 'detail';

/** Pieza que no está modelada en la app. La usa la maqueta 3D, que dibuja con este motor (src/maqueta/planos.ts) */
export interface ReferenceItem {
  id: string;
  /** `civil` es el fondo del dibujo: no tapa nada y se recorta a la ventana */
  kind: 'equipment' | 'steel' | 'civil';
  solids: THREE.Vector3[][];
  /** Rótulo del conjunto; varias piezas pueden llevar el mismo */
  tag?: string;
  /** Centro del equipo, en una sola de sus piezas: ahí se acota */
  center?: [number, number, number];
  /** Dónde va el rótulo, si no es el medio de sus piezas */
  labelAt?: [number, number, number];
  /** Otros puntos que se pueden elegir para acotar. No entran en el total ni en las cotas automáticas */
  points?: { key: string; p: [number, number, number] }[];
  /** Vistas donde no se dibuja */
  notIn?: OrthoView[];
}

export interface OrthoOptions {
  project?: string;
  revision?: string;
  drawnBy?: string;
  date?: string;
  paper?: PaperSize;
  theme?: IsoTheme;
  insulationMm?: number;
  /** Tipo de documento ortogonal (ga = Disposición General, plan = Planta, section = Cortes, detail = Detalle) */
  docKind?: OrthoDocKind;
  /** Código de plano en el cajetín (ej. ORT-100-001) */
  drawingNumber?: string;
  /** Piezas a dibujar (null o sin definir = todas) */
  ids?: ReadonlySet<string> | null;
  equipment?: EquipmentRecord[];
  structures?: StructuralElement[];
  /** Equipos, estructura y bateas de la maqueta 3D (cuerpos convexos en coordenadas de planta) */
  reference?: ReferenceItem[];
  /** Piezas de un trazado simulado, que todavía no está en la obra: van de trazos, con otro color y materiales aparte */
  trial?: ReadonlySet<string>;
  /** Una hoja por vista, más grande, en vez de todas juntas */
  separate?: boolean;
  views?: OrthoView[];
  /** Caja de corte del visor */
  box?: ClipBox | null;
  /** Corte de cada vista: planta por debajo de un nivel, alzado al norte de N, perfil al este de E */
  cuts?: { PLANTA?: number; ALZADO?: number; PERFIL?: number };
  /** Representación de cañerías: doble línea (por defecto), unifilar o mixta (<= 2" unifilar) */
  pipeStyle?: OrthoPipeStyle;
  /** Cotas a dibujar: todas las que entren (sin definir o 'all') o solo las elegidas; [] = sin cotas ni niveles */
  dims?: OrthoDims;
  /** Rótulos con el nombre de cada línea (por defecto true) */
  showLineLabels?: boolean;
  /** Mostrar elevaciones BOP EL. (fondo de caño) en tramos horizontales */
  showBop?: boolean;
  /** Denominador de escala fija (ej. 50 para 1:50); si no entra en el papel, cae a escala automática */
  fixedScale?: number | null;
  /** Nombre personalizado de la vista guardada para el rótulo */
  viewName?: string;
  /** Mostrar ejes estructurales con burbujas 1..N / A..Z (por defecto true) */
  showGrid?: boolean;
  /** Mostrar 4.a ventana "VISTA 3D" cuando la lámina incluye las 3 vistas juntas (por defecto true) */
  showIsoViewport?: boolean;
  /** Mostrar miniatura "UBICACIÓN 3D" en la columna derecha si no hay ventana 3D en la lámina (por defecto true) */
  showKeyPlan?: boolean;
  /** Incluir tabla resumida MATERIALES (BOM) en la columna derecha */
  showBom?: boolean;
  /** Tablas siempre en hoja aparte; por defecto, solo cuando no entran completas al lado del dibujo */
  separateTables?: boolean;
  /** Tablas que no van en la lámina; por defecto van todas, y materiales solo con `showBom` */
  hiddenTables?: OrthoTableId[];
  /** Región de detalle ampliado para docKind = 'detail' (si falta se calcula automáticamente) */
  detailBox?: ClipBox | null;
  /** Vista base del detalle ampliado (por defecto 'PLANTA') */
  detailView?: OrthoView;
  /** Factor de ampliación sugerido para la ventana DETALLE D1 (por defecto 2.5) */
  detailZoom?: number;
}

/** Tablas que se pueden incluir o no en las láminas 2D, en el orden en que salen */
export const ORTHO_TABLES = [
  { id: 'lines', label: 'Líneas' },
  { id: 'equipment', label: 'Equipos' },
  { id: 'structures', label: 'Estructuras' },
  { id: 'supports', label: 'Soportes' },
  { id: 'valves', label: 'Válvulas' },
  { id: 'materials', label: 'Materiales' }
] as const;
export type OrthoTableId = (typeof ORTHO_TABLES)[number]['id'];

const MARGIN = 9;
const ALL: OrthoView[] = ['ALZADO', 'PERFIL', 'PLANTA'];
const TITLE: Record<OrthoView, string> = {
  PLANTA: 'PLANTA',
  ALZADO: 'ALZADO (desde el Sur)',
  PERFIL: 'PERFIL (desde el Oeste)'
};
/** Letra del corte de cada vista */
const CUT: Record<OrthoView, string> = { PLANTA: 'A', ALZADO: 'B', PERFIL: 'C' };
/** Medallón numérico de cada vista */
const VIEW_NUM: Record<OrthoView, string> = { ALZADO: '1', PERFIL: '2', PLANTA: '3' };

const DOC_TITLES: Record<OrthoDocKind, string> = {
  ga: 'DISPOSICIÓN GENERAL',
  plan: 'PLANTA DE CAÑERÍAS',
  section: 'CORTES Y ELEVACIONES',
  detail: 'DETALLE DE CONEXIÓN'
};

/** Ancho reservado para la columna derecha técnica (tablas, revisiones y cajetín) */
export function orthoColumnWidth(paper: PaperSize = 'A3'): number {
  if (paper === 'A4') return 78;
  if (paper === 'A2') return 132;
  if (paper === 'A1') return 155;
  return 110;
}

/** Horizontal y vertical en el papel, y cuán cerca del que mira */
const PROJ: Record<
  OrthoView,
  { u: (v: THREE.Vector3) => number; v: (v: THREE.Vector3) => number; near: (v: THREE.Vector3) => number; eye: THREE.Vector3 }
> = {
  PLANTA: { u: (p) => p.x, v: (p) => p.y, near: (p) => p.z, eye: new THREE.Vector3(0, 0, 1) },
  ALZADO: { u: (p) => p.x, v: (p) => p.z, near: (p) => -p.y, eye: new THREE.Vector3(0, -1, 0) },
  PERFIL: { u: (p) => -p.y, v: (p) => p.z, near: (p) => -p.x, eye: new THREE.Vector3(-1, 0, 0) }
};

/** Escalas normalizadas ISO */
const SCALES = [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 5000, 10000];
export const pickScale = (needed: number): number => SCALES.find((s) => s >= needed - 1e-9) ?? Math.ceil(needed / 1000) * 1000;

interface Rect {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

interface View {
  view: OrthoView;
  bodies: Body[];
  ext: Rect;
  clipBox: ClipBox | null;
  /** Líneas y equipos que en esta vista quedan enteros detrás de otras piezas: no llevan nombre y la hoja lo dice */
  hidden: Set<string>;
  /** Líneas y equipos con nombre que hay en esta vista */
  names?: Set<string>;
  /** Qué puntos quedan tapados, ya calculado para cada escala */
  cover: Map<number, Covered>;
}

/** ¿Otra pieza tapa ese punto de la línea o equipo `key`? */
type Covered = (point: THREE.Vector3, key: string) => boolean;

interface ViewportRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function extents(view: OrthoView, bodies: Body[]): Rect {
  const { u, v } = PROJ[view];
  const r: Rect = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
  for (const b of bodies) {
    for (const s of b.solids) {
      for (const p of s) {
        r.u0 = Math.min(r.u0, u(p));
        r.u1 = Math.max(r.u1, u(p));
        r.v0 = Math.min(r.v0, v(p));
        r.v1 = Math.max(r.v1, v(p));
      }
    }
  }
  return r;
}

const FREE: ClipBox = { min: [-Infinity, -Infinity, -Infinity], max: [Infinity, Infinity, Infinity] };

/** Caja del visor más el corte propio de la vista */
export function clipFor(view: OrthoView, o: OrthoOptions): ClipBox | null {
  const cut = o.cuts?.[view];
  if (cut === undefined && !o.box) return null;
  const box: ClipBox = { min: [...(o.box ?? FREE).min], max: [...(o.box ?? FREE).max] };
  if (cut !== undefined) {
    if (view === 'PLANTA') box.max[2] = Math.min(box.max[2], cut);
    if (view === 'ALZADO') box.min[1] = Math.max(box.min[1], cut);
    if (view === 'PERFIL') box.min[0] = Math.max(box.min[0], cut);
  }
  return box;
}

function touches(b: Body, box: ClipBox): boolean {
  const bb = new THREE.Box3().setFromPoints(b.solids.flat());
  return [0, 1, 2].every((i) => bb.max.getComponent(i) >= box.min[i] && bb.min.getComponent(i) <= box.max[i]);
}

function collectWithBox(graph: PipingGraph, view: OrthoView, o: OrthoOptions, box: ClipBox | null): View {
  const bodies = pipingBodies(graph, o.ids ?? null, box);
  for (const eq of o.equipment ?? []) {
    if (!eq.visible) continue;
    bodies.push(...equipmentBodies(eq).filter((b) => !box || touches(b, box)));
  }
  for (const st of o.structures ?? []) {
    if (!st.visible) continue;
    bodies.push(...structureBodies(st).filter((b) => !box || touches(b, box)));
  }
  for (const it of o.reference ?? []) {
    if (it.notIn?.includes(view)) continue;
    if (it.kind === 'civil') {
      const solids = box ? it.solids.map((s) => clipConvex(s, box)).filter((s): s is THREE.Vector3[] => s !== null) : it.solids;
      if (solids.length) bodies.push({ id: it.id, kind: it.kind, solids });
      continue;
    }
    const b: Body = { id: it.id, kind: it.kind, solids: it.solids };
    if (!box || touches(b, box)) bodies.push(b);
  }
  return { view, bodies, ext: extents(view, bodies), clipBox: box, hidden: new Set(), cover: new Map() };
}

function collect(graph: PipingGraph, view: OrthoView, o: OrthoOptions): View {
  return collectWithBox(graph, view, o, clipFor(view, o));
}

/** Calcula una caja automática centrada en el nodo con mayor densidad de accesorios/válvulas/boquillas */
export function computeAutoDetailBox(
  graph: PipingGraph,
  equipment: EquipmentRecord[] = [],
  structures: StructuralElement[] = [],
  focusIds?: ReadonlySet<string> | null
): ClipBox | null {
  const allPts: THREE.Vector3[] = [];
  const candidates: THREE.Vector3[] = [];

  for (const c of graph.components.values()) {
    if (focusIds && focusIds.size && !focusIds.has(c.id)) continue;
    const pts = c.ports.length ? c.ports.map((p) => p.position) : c.centerline;
    if (!pts.length) continue;
    const ctr = pts.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(pts.length);
    allPts.push(ctr);
    if (c.type === 'VALVE' || c.type === 'FLANGE' || c.type === 'TEE' || c.type === 'CROSS' || c.type === 'REDUCER' || c.type === 'INSTRUMENT') {
      candidates.push(ctr);
    }
  }
  for (const eq of equipment) {
    if (!eq.visible) continue;
    const p = new THREE.Vector3(...eq.position);
    allPts.push(p);
    if (eq.nozzles.length) candidates.push(p);
  }
  for (const st of structures) {
    if (!st.visible) continue;
    allPts.push(new THREE.Vector3(...st.position));
  }
  if (!allPts.length) return null;

  const pool = candidates.length ? candidates : allPts;
  let best = pool[0];
  let bestScore = -1;
  for (const p of pool) {
    let score = 0;
    for (const q of pool) {
      if (p.distanceTo(q) <= 1200) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }

  const pad = 850;
  return {
    min: [best.x - pad, best.y - pad, best.z - pad],
    max: [best.x + pad, best.y + pad, best.z + pad]
  };
}

function defaultViewsFor(o: OrthoOptions): OrthoView[] {
  if (o.views?.length) return ALL.filter((v) => o.views!.includes(v));
  if (o.docKind === 'plan') return ['PLANTA'];
  if (o.docKind === 'section') return ['ALZADO', 'PLANTA'];
  return ALL;
}

export function buildOrthoSheets(graph: PipingGraph, options: OrthoOptions = {}): Sheet[] {
  if (options.docKind === 'detail') {
    const baseViewType: OrthoView = options.detailView ?? 'PLANTA';
    const baseView = collect(graph, baseViewType, options);
    if (!baseView.bodies.length) return [];
    const detailBox =
      options.detailBox ??
      options.box ??
      computeAutoDetailBox(graph, options.equipment, options.structures, options.ids);
    const detailView = detailBox ? collectWithBox(graph, baseViewType, options, detailBox) : null;
    const detail = detailView && detailView.bodies.length ? detailView : null;
    for (const v of detail ? [baseView, detail] : [baseView]) findHidden(graph, v, options);
    return assemble(graph, options, [
      { views: detail ? [baseView, detail] : [baseView], isoQuad: false, draw: (place) => buildDetailSheet(graph, baseView, detail, detailBox, options, place) }
    ]);
  }

  const wanted = defaultViewsFor(options);
  const views = wanted.map((v) => collect(graph, v, options)).filter((v) => v.bodies.length);
  if (!views.length) return [];
  const groups = options.separate ? views.map((v) => [v]) : [views];
  for (const v of views) findHidden(graph, v, options);
  return assemble(
    graph,
    options,
    groups.map((g) => ({ views: g, isoQuad: hasIsoQuad(g, options), draw: (place) => buildSheet(graph, g, views, options, place) })),
    views
  );
}

const hasIsoQuad = (views: View[], o: OrthoOptions) => ALL.every((v) => views.some((x) => x.view === v)) && (o.showIsoViewport ?? true);

/** Dónde van las tablas de una lámina */
interface TablePlace {
  /** Al lado del dibujo; null = el dibujo ocupa todo el ancho */
  side: TableSpec[] | null;
  /** Miniatura de ubicación 3D */
  key: boolean;
  /** Encabezado de la franja de abajo, sin columna: dónde están las tablas */
  where: string;
}

interface SheetPlan {
  views: View[];
  isoQuad: boolean;
  draw: (place: TablePlace) => { sheet: Sheet; title: string };
}

/** Dibuja las láminas y, para las que no tienen lugar, sus tablas completas en hojas B, C… */
function assemble(graph: PipingGraph, o: OrthoOptions, plans: SheetPlan[], all: View[] = []): Sheet[] {
  const size = o.paper ?? 'A3';
  const small = size === 'A4';
  const letter = (n: number) => String.fromCharCode(65 + n);
  const placed = plans.map((p) => {
    const make = (width: number) => orthoTables(graph, p.views, o, width, small);
    const wantsKey = !p.isoQuad && (o.showKeyPlan ?? true);
    const side = make(orthoColumnWidth(size));
    // Antes de mandar las tablas a otra hoja se les da el lugar de la miniatura
    const key = wantsKey && sideFits(graph, side, p.views, all, o, true);
    const fit = !o.separateTables && side.length > 0 && (key || sideFits(graph, side, p.views, all, o, false));
    return { ...p, side: fit ? side : null, key: fit ? key : wantsKey, layout: fit || !side.length ? null : tablePages(make, size, MARGIN, stripHeight(size)), content: JSON.stringify(side.map((t) => [t.id, t.rows])) };
  });
  // Con una hoja por vista las tablas suelen ser las mismas: salen una sola vez, detrás de la primera
  const owner = placed.map((p) => (p.layout ? placed.findIndex((q) => q.layout && q.content === p.content) : -1));
  const label = (i: number, page = 0) => `${i + 1}${owner[i] === i ? letter(page) : ''}`;
  const out: Sheet[] = [];
  placed.forEach((p, i) => {
    const push = (sheet: Sheet, page: number) => {
      for (const t of sheet.prims) if (t.k === 'text' && t.s === '#HOJA#') t.s = `${label(i, page)} / ${plans.length}`;
      out.push(sheet);
    };
    const pages = p.layout?.pages ?? 0;
    const where = pages ? `TABLAS EN ${sheetList(Array.from({ length: pages }, (_, n) => label(owner[i], n + 1)))}` : 'NOTAS GENERALES';
    const { sheet, title } = p.draw({ side: p.side, key: p.key, where });
    const name = sheet.name;
    if (owner[i] === i) sheet.name = `${name} A`;
    push(sheet, 0);
    if (owner[i] !== i) return;
    const users = placed.flatMap((_, k) => (owner[k] === i ? [label(k)] : []));
    for (let page = 0; page < pages; page++) {
      const { width: W, height: H } = PAPER[size];
      const b = new SheetBuilder(W, H, { x0: MARGIN, y0: MARGIN, x1: W - MARGIN, y1: H - MARGIN });
      drawPaperSpaceBorder(b, W, H, size, 0);
      p.layout!.draw(b, page);
      drawStrip(b, graph, o, { where: `DIBUJO EN ${sheetList(users)}`, notes: [], key: false, title, scale: 'S/E' });
      push({ name: `${users.length > 1 ? 'Tablas' : name} ${letter(page + 1)}`, width: W, height: H, prims: b.prims, theme: o.theme ?? 'plant3d' }, page + 1);
    }
  });
  return out;
}

/** Lugar para cotas, niveles, ejes y título alrededor de cada vista (mm de papel) */
const PAD = { left: 20, right: 22, bottom: 20, top: 12 };

const textObb = (p: Pt, text: string, size: number, opts?: { align?: 'l' | 'c' | 'r'; bold?: boolean; angle?: number }): Obb => {
  const w = textWidth(text, size, opts?.bold);
  const ang = ((opts?.angle ?? 0) * Math.PI) / 180;
  const dx = opts?.align === 'c' ? 0 : opts?.align === 'r' ? -w / 2 : w / 2;
  const dy = size * 0.36;
  const c: Pt = add(p, [dx * Math.cos(ang) - dy * Math.sin(ang), dx * Math.sin(ang) + dy * Math.cos(ang)]);
  return obb(c, w / 2 + 0.3, size * 0.45 + 0.25, ang);
};

const isBoxFree = (b: SheetBuilder, box: Obb): boolean => !b.boxes.some((other) => obbOverlap(other, box));

/** Dibuja un texto opcional solo si no se superpone con ningún texto reservado en la hoja */
function tryText(
  b: SheetBuilder,
  p: Pt,
  text: string,
  size: number,
  layer: Layer,
  opts?: { align?: 'l' | 'c' | 'r'; bold?: boolean; angle?: number }
): boolean {
  const box = textObb(p, text, size, opts);
  if (!isBoxFree(b, box)) return false;
  b.text(p, text, size, layer, opts);
  b.reserve(box);
  return true;
}

/** Marco normalizado ISO/Plant 3D en Espacio Papel con zonas numéricas y alfabéticas */
function drawPaperSpaceBorder(b: SheetBuilder, W: number, H: number, paperSize: PaperSize, rightW: number) {
  const outer = MARGIN - 3.8;
  b.rect(outer, outer, W - 2 * outer, H - 2 * outer, 0.2, 'FRAME');
  b.rect(MARGIN, MARGIN, W - 2 * MARGIN, H - 2 * MARGIN, 0.55, 'FRAME');
  if (rightW) b.line([W - MARGIN - rightW, MARGIN], [W - MARGIN - rightW, H - MARGIN], 0.4, 'FRAME');

  // Marcas de centrado en los cuatro puntos medios
  const midX = W / 2;
  const midY = H / 2;
  // Sin columna, la marca entraría en la franja del rótulo o en una tabla
  const inset = rightW ? 2.5 : 0;
  b.line([midX, outer], [midX, MARGIN + inset], 0.35, 'FRAME');
  b.line([midX, H - outer], [midX, H - MARGIN - inset], 0.35, 'FRAME');
  b.line([outer, midY], [MARGIN + inset, midY], 0.35, 'FRAME');
  b.line([W - outer, midY], [W - MARGIN - inset, midY], 0.35, 'FRAME');

  const cols = paperSize === 'A4' ? 6 : paperSize === 'A3' ? 8 : paperSize === 'A2' ? 10 : 12;
  const rows = paperSize === 'A4' ? 4 : paperSize === 'A3' ? 6 : 8;
  const innerW = W - 2 * MARGIN;
  const innerH = H - 2 * MARGIN;

  // Zonas numéricas (arriba y abajo)
  for (let i = 0; i <= cols; i++) {
    const x = MARGIN + (innerW * i) / cols;
    if (i > 0 && i < cols) {
      b.line([x, outer], [x, MARGIN], 0.16, 'FRAME');
      b.line([x, H - MARGIN], [x, H - outer], 0.16, 'FRAME');
    }
    if (i < cols) {
      const cx = MARGIN + (innerW * (i + 0.5)) / cols;
      const lbl = String(i + 1);
      if (cx < W - MARGIN - rightW - 2) {
        const topPt: Pt = [cx, H - MARGIN + 1.15];
        const botPt: Pt = [cx, outer + 1.05];
        b.text(topPt, lbl, 1.5, 'FADED', { align: 'c' });
        b.text(botPt, lbl, 1.5, 'FADED', { align: 'c' });
        b.reserve(textObb(topPt, lbl, 1.5, { align: 'c' }));
        b.reserve(textObb(botPt, lbl, 1.5, { align: 'c' }));
      }
    }
  }

  // Zonas alfabéticas (izquierda y derecha)
  for (let j = 0; j <= rows; j++) {
    const y = MARGIN + (innerH * j) / rows;
    if (j > 0 && j < rows) {
      b.line([outer, y], [MARGIN, y], 0.16, 'FRAME');
      b.line([W - MARGIN, y], [W - outer, y], 0.16, 'FRAME');
    }
    if (j < rows) {
      const cy = H - MARGIN - (innerH * (j + 0.5)) / rows - 0.55;
      const lbl = String.fromCharCode(65 + j);
      const lPt: Pt = [outer + 1.9, cy];
      const rPt: Pt = [W - outer - 1.9, cy];
      b.text(lPt, lbl, 1.5, 'FADED', { align: 'c' });
      b.text(rPt, lbl, 1.5, 'FADED', { align: 'c' });
      b.reserve(textObb(lPt, lbl, 1.5, { align: 'c' }));
      b.reserve(textObb(rPt, lbl, 1.5, { align: 'c' }));
    }
  }
}

/** Construye una lámina ortogonal con alineación ISO-E (y ventana 3D en el 4.° cuadrante si aplica) */
function buildSheet(graph: PipingGraph, views: View[], all: View[], o: OrthoOptions, place: TablePlace): ReturnType<SheetPlan['draw']> {
  const paperSize: PaperSize = o.paper ?? 'A3';
  const paper = PAPER[paperSize];
  const rightW = place.side ? orthoColumnWidth(paperSize) : 0;
  const W = paper.width;
  const H = paper.height;
  const area: DrawArea = { x0: MARGIN + 2, y0: MARGIN + 2 + (place.side ? 0 : stripHeight(paperSize)), x1: W - MARGIN - rightW - 2, y1: H - MARGIN - 2 };
  const b = new SheetBuilder(W, H, area);
  drawPaperSpaceBorder(b, W, H, paperSize, rightW);

  // Las vistas alineadas comparten extensión: el mismo punto cae en la misma vertical u horizontal
  const get = (v: OrthoView) => views.find((x) => x.view === v);
  const front = get('ALZADO');
  const plan = get('PLANTA');
  const side = get('PERFIL');
  const span = (items: (View | undefined)[], lo: 'u0' | 'v0', hi: 'u1' | 'v1') => {
    const l = items.filter((x): x is View => !!x);
    return l.length ? { lo: Math.min(...l.map((x) => x.ext[lo])), hi: Math.max(...l.map((x) => x.ext[hi])) } : null;
  };
  const colA = span([front, plan], 'u0', 'u1');
  const colB = span([side], 'u0', 'u1');
  const rowA = span([front, side], 'v0', 'v1');
  const rowB = span([plan], 'v0', 'v1');
  const size = (s: { lo: number; hi: number } | null) => (s ? s.hi - s.lo : 0);
  const cols = [colA, colB].filter(Boolean).length;
  const rows = [rowA, rowB].filter(Boolean).length;
  const freeW = Math.max(10, area.x1 - area.x0 - cols * (PAD.left + PAD.right));
  const freeH = Math.max(10, area.y1 - area.y0 - rows * (PAD.bottom + PAD.top));
  const autoDen = pickScale(Math.max((size(colA) + size(colB)) / freeW, (size(rowA) + size(rowB)) / freeH, 1));
  const fixedValid =
    o.fixedScale && o.fixedScale > 0
      ? (size(colA) + size(colB)) / o.fixedScale <= freeW && (size(rowA) + size(rowB)) / o.fixedScale <= freeH
      : false;
  const den = fixedValid ? Math.max(1, Math.round(o.fixedScale!)) : autoDen;
  const k = 1 / den;

  const gapX = (freeW - (size(colA) + size(colB)) * k) / (cols + 1);
  const gapY = (freeH - (size(rowA) + size(rowB)) * k) / (rows + 1);
  const xA = area.x0 + gapX + PAD.left;
  const xB = colA ? xA + size(colA) * k + PAD.right + gapX + PAD.left : xA;
  const yB = area.y0 + gapY + PAD.bottom;
  const yA = rowB ? yB + size(rowB) * k + PAD.top + gapY + PAD.bottom : yB;

  const mapOf = (v: View) => {
    const col = v.view === 'PERFIL' ? colB! : colA!;
    const row = v.view === 'PLANTA' ? rowB! : rowA!;
    const x = v.view === 'PERFIL' ? xB : xA;
    const y = v.view === 'PLANTA' ? yB : yA;
    return (u: number, w: number): Pt => [x + (u - col.lo) * k, y + (w - row.lo) * k];
  };

  // Cada línea se rotula una sola vez por hoja: en la vista donde se la ve más larga y sin otra línea que la tape
  const owner = new Map<string, { view: OrthoView; len: number }>();
  for (const v of views.length > 1 ? views : []) {
    const at = mapOf(v);
    const { u, v: w } = PROJ[v.view];
    const P = (p: THREE.Vector3) => at(u(p), w(p));
    for (const t of lineTags(graph, v.bodies, P, { showBop: o.showBop, covered: coverTest(graph, v, k, o) })) {
      const cur = owner.get(t.key);
      if (!v.hidden.has(t.key) && (!cur || t.len > cur.len + 0.5)) owner.set(t.key, { view: v.view, len: t.len });
    }
  }

  const labels = views.map((v) => {
    const vp = viewportRectFor(v, mapOf(v), area, gapX / 2);
    return drawView(b, graph, v, mapOf(v), o, all, (key) => views.length === 1 || owner.get(key)?.view === v.view, {
      win: v.view,
      den,
      badge: VIEW_NUM[v.view],
      viewport: vp
    });
  });
  for (const draw of labels) draw();

  // Cuarta ventana "VISTA 3D" en el cuadrante inferior derecho libre cuando están las 3 vistas juntas
  const isoQuad = hasIsoQuad(views, o);
  if (isoQuad) {
    const isoX0 = Math.max(area.x0, xB - PAD.left + 2);
    const isoY0 = area.y0 + 1.5;
    const isoX1 = area.x1 - 1;
    const isoY1 = Math.max(isoY0 + 18, yA - PAD.bottom - 2);
    if (isoX1 - isoX0 >= 38 && isoY1 - isoY0 >= 30) {
      drawIsoReferenceBox(b, graph, o, { x0: isoX0, y0: isoY0, x1: isoX1, y1: isoY1 }, 'VISTA 3D (S/E)', true);
    }
  }

  // Norte de la planta en la esquina superior derecha del área de planta (o libre del área)
  if (plan) {
    const planAt = mapOf(plan);
    const nx = isoQuad ? Math.min(xA + size(colA) * k + 11, xB - PAD.left - 2) : area.x1 - 9;
    const ny = isoQuad ? planAt(plan.ext.u0, plan.ext.v1)[1] - 6.5 : area.y0 + 12;
    drawPlanNorth(b, [Math.max(area.x0 + 9, Math.min(area.x1 - 8, nx)), Math.max(area.y0 + 11, Math.min(area.y1 - 12, ny))]);
  }

  const defaultDocTitle =
    o.docKind && DOC_TITLES[o.docKind]
      ? DOC_TITLES[o.docKind]
      : views.length === 1
        ? viewTitle(views[0].view, o)
        : 'DISPOSICIÓN GENERAL';
  const sheetTitle = o.viewName?.trim() || (views.length === 1 && !o.docKind ? viewTitle(views[0].view, o) : defaultDocTitle);

  drawTechnical(b, graph, views, all, o, place, sheetTitle, `1:${den}`);

  const sheetName =
    o.docKind === 'plan' && views.length === 1
      ? 'Planta'
      : o.docKind === 'section'
        ? views.length === 1
          ? TITLE[views[0].view].split(' ')[0].replace(/^(.)(.*)$/, (_, p: string, q: string) => p + q.toLowerCase())
          : 'Cortes'
        : views.length === 1
          ? TITLE[views[0].view].split(' ')[0].replace(/^(.)(.*)$/, (_, p: string, q: string) => p + q.toLowerCase())
          : 'Disp. Gral';

  return { sheet: { name: sheetName, width: W, height: H, prims: b.prims, theme: o.theme ?? 'plant3d', ...(b.dimTargets.length ? { dimTargets: b.dimTargets } : {}) }, title: sheetTitle };
}

/** Lámina especial de Detalle Ampliado: vista general (izquierda) + DETALLE D1 recortado y ampliado (derecha) */
function buildDetailSheet(
  graph: PipingGraph,
  baseView: View,
  detailView: View | null,
  detailBox: ClipBox | null,
  o: OrthoOptions,
  place: TablePlace
): ReturnType<SheetPlan['draw']> {
  const paperSize: PaperSize = o.paper ?? 'A3';
  const paper = PAPER[paperSize];
  const rightW = place.side ? orthoColumnWidth(paperSize) : 0;
  const W = paper.width;
  const H = paper.height;
  const area: DrawArea = { x0: MARGIN + 2, y0: MARGIN + 2 + (place.side ? 0 : stripHeight(paperSize)), x1: W - MARGIN - rightW - 2, y1: H - MARGIN - 2 };
  const b = new SheetBuilder(W, H, area);
  drawPaperSpaceBorder(b, W, H, paperSize, rightW);

  const totalW = area.x1 - area.x0;
  const gap = 4;
  const leftW = detailView ? (totalW - gap) * 0.56 : totalW;
  const leftArea: DrawArea = { x0: area.x0, y0: area.y0, x1: area.x0 + leftW, y1: area.y1 };
  const rightArea: DrawArea = { x0: area.x0 + leftW + gap, y0: area.y0, x1: area.x1, y1: area.y1 };

  const fitView = (v: View, box: DrawArea, forcedDen?: number) => {
    const fw = Math.max(10, box.x1 - box.x0 - PAD.left - PAD.right);
    const fh = Math.max(10, box.y1 - box.y0 - PAD.bottom - PAD.top);
    const sw = Math.max(1, v.ext.u1 - v.ext.u0);
    const sh = Math.max(1, v.ext.v1 - v.ext.v0);
    const auto = pickScale(Math.max(sw / fw, sh / fh, 1));
    const okForced = forcedDen && forcedDen > 0 ? sw / forcedDen <= fw && sh / forcedDen <= fh : false;
    const den = okForced ? Math.max(1, Math.round(forcedDen!)) : auto;
    const k = 1 / den;
    const ox = box.x0 + PAD.left + (fw - sw * k) / 2;
    const oy = box.y0 + PAD.bottom + (fh - sh * k) / 2;
    const at: Map2 = (u, w) => [ox + (u - v.ext.u0) * k, oy + (w - v.ext.v0) * k];
    return { den, at };
  };

  const mainFit = fitView(baseView, leftArea, o.fixedScale ?? undefined);
  const labels = [drawView(b, graph, baseView, mainFit.at, o, [baseView], () => true, {
    win: baseView.view,
    den: mainFit.den,
    badge: '1',
    viewport: viewportRectFor(baseView, mainFit.at, leftArea)
  })];

  // Recuadro discontinuo de llamada DETALLE D1 sobre la vista general
  if (detailBox && detailView) {
    const { u, v } = PROJ[baseView.view];
    const pMin = new THREE.Vector3(...detailBox.min);
    const pMax = new THREE.Vector3(...detailBox.max);
    const us = [u(pMin), u(pMax)];
    const vs = [v(pMin), v(pMax)];
    const a = mainFit.at(Math.min(...us), Math.min(...vs));
    const z = mainFit.at(Math.max(...us), Math.max(...vs));
    const rx0 = Math.max(leftArea.x0 + 2, a[0]);
    const ry0 = Math.max(leftArea.y0 + 2, a[1]);
    const rx1 = Math.min(leftArea.x1 - 2, z[0]);
    const ry1 = Math.min(leftArea.y1 - 2, z[1]);
    if (rx1 - rx0 > 3 && ry1 - ry0 > 3) {
      b.line([rx0, ry0], [rx1, ry0], 0.35, 'FIELD', true);
      b.line([rx1, ry0], [rx1, ry1], 0.35, 'FIELD', true);
      b.line([rx1, ry1], [rx0, ry1], 0.35, 'FIELD', true);
      b.line([rx0, ry1], [rx0, ry0], 0.35, 'FIELD', true);
      const tLen = Math.min(2.5, (rx1 - rx0) * 0.25, (ry1 - ry0) * 0.25);
      for (const [cx, cy, sx, sy] of [
        [rx0, ry0, 1, 1],
        [rx1, ry0, -1, 1],
        [rx1, ry1, -1, -1],
        [rx0, ry1, 1, -1]
      ] as const) {
        b.line([cx, cy], [cx + sx * tLen, cy], 0.45, 'FIELD');
        b.line([cx, cy], [cx, cy + sy * tLen], 0.45, 'FIELD');
      }
      const tagText = 'DETALLE D1';
      const tw = textWidth(tagText, 1.85, true);
      const lp: Pt = [Math.min(leftArea.x1 - tw - 2, rx0), Math.min(leftArea.y1 - 3, ry1 + 1.4)];
      tryText(b, lp, tagText, 1.85, 'FIELD', { bold: true });
    }
  }

  if (detailView) {
    const zoom = Math.max(1.5, o.detailZoom ?? 2.5);
    const needed = Math.max(
      (detailView.ext.u1 - detailView.ext.u0) / Math.max(10, rightArea.x1 - rightArea.x0 - PAD.left - PAD.right),
      (detailView.ext.v1 - detailView.ext.v0) / Math.max(10, rightArea.y1 - rightArea.y0 - PAD.bottom - PAD.top),
      1
    );
    const detailDen = pickScale(Math.max(needed, Math.min(mainFit.den / zoom, needed)));
    const detailFit = fitView(detailView, rightArea, detailDen);
    labels.push(drawView(b, graph, detailView, detailFit.at, { ...o, box: detailBox ?? o.box }, [detailView], () => true, {
      win: 'D1',
      den: detailFit.den,
      badge: 'D1',
      titleOverride: 'DETALLE D1 (AMPLIADO)',
      viewport: viewportRectFor(detailView, detailFit.at, rightArea)
    }));
  }
  for (const draw of labels) draw();

  if (baseView.view === 'PLANTA') {
    drawPlanNorth(b, [leftArea.x0 + 8, leftArea.y1 - 11]);
  }

  const sheetTitle = o.viewName?.trim() || `${DOC_TITLES.detail} · ${TITLE[baseView.view].split(' ')[0]}`;
  drawTechnical(b, graph, detailView ? [baseView, detailView] : [baseView], [], o, place, sheetTitle, `1:${mainFit.den}`);
  return { sheet: { name: 'Detalle D1', width: W, height: H, prims: b.prims, theme: o.theme ?? 'plant3d', ...(b.dimTargets.length ? { dimTargets: b.dimTargets } : {}) }, title: sheetTitle };
}

/** `room`: espacio que sobra a cada lado; el marco lo aprovecha para que los nombres queden adentro */
function viewportRectFor(view: View, at: Map2, bounds: DrawArea, room = 0): ViewportRect {
  const wide = Math.max(0, Math.min(30, room - 4));
  const c0 = at(view.ext.u0, view.ext.v0);
  const c1 = at(view.ext.u1, view.ext.v1);
  return {
    x0: Math.max(bounds.x0 + 0.5, c0[0] - PAD.left + 2 - wide),
    y0: Math.max(bounds.y0 + 0.5, c0[1] - PAD.bottom + 2),
    x1: Math.min(bounds.x1 - 0.5, c1[0] + PAD.right - 2 + wide),
    y1: Math.min(bounds.y1 - 0.5, c1[1] + PAD.top - 1)
  };
}

const titleHeight = (size: PaperSize) => (size === 'A4' ? 46 : 54);
const revHeight = (size: PaperSize) => (size === 'A4' ? 13 : 14);
const noteLine = (size: PaperSize) => (size === 'A4' ? 2.6 : 2.9);
const noteSize = (size: PaperSize) => (size === 'A4' ? 1.55 : 1.75);
const maxNotes = (size: PaperSize) => (size === 'A4' ? 5 : 7);
const keyHeight = (size: PaperSize) => (size === 'A4' ? 26 : 36);
/** Alto de la franja de abajo en las láminas sin columna de tablas */
const stripHeight = (size: PaperSize) => (size === 'A4' ? 22 : 27);

/** Notas numeradas, partidas en los renglones que hagan falta: una lista de líneas cortada con puntos suspensivos no sirve */
function noteLines(notes: string[], size: PaperSize, width: number): string[] {
  const s = noteSize(size);
  const out: string[] = [];
  notes.forEach((note, i) => {
    let row = `${i + 1}.`;
    for (const word of note.split(' ')) {
      if (textWidth(`${row} ${word}`, s) > width - 3.6 && row.trim().length > 3) {
        out.push(row);
        row = '   ';
      }
      row += ` ${word}`;
    }
    out.push(fitText(row, s, width - 3.6));
  });
  return out.slice(0, maxNotes(size));
}

/** Lo que en esta hoja queda sin nombre porque otra pieza lo tapa, y en qué hoja se lo ve */
function hiddenNotes(views: View[], all: View[], o: OrthoOptions): string[] {
  if (o.showLineLabels === false) return [];
  const groups = new Map<string, string[]>();
  for (const name of new Set(views.flatMap((v) => [...v.hidden]))) {
    // Si alguna vista de la hoja la muestra (o no la tiene tapada), ahí está su nombre
    if (views.some((v) => !v.hidden.has(name) && v.names?.has(name))) continue;
    const other = all.find((v) => !views.includes(v) && !v.hidden.has(name) && v.names?.has(name));
    const where = other ? `(ver ${TITLE[other.view].split(' ')[0].toLowerCase()})` : '';
    groups.set(where, [...(groups.get(where) ?? []), name]);
  }
  return [...groups]
    .sort((p, q) => q[0].length - p[0].length)
    .map(([where, names]) => `Detrás de otras piezas, sin nombre ${where || (all.length > 1 ? 'en ninguna vista' : 'en este plano')}: ${names.sort((p, q) => p.localeCompare(q, 'es', { numeric: true })).join(', ')}.`);
}

function trialNotes(graph: PipingGraph, views: View[], o: OrthoOptions): string[] {
  const shown = new Set(views.flatMap((v) => v.bodies.map((x) => x.id)));
  const names = new Set([...graph.components.values()].filter((c) => o.trial?.has(c.id) && shown.has(c.id)).map((c) => lineName(graph, c)));
  return names.size ? [`De trazos: trazado simulado, no está en la obra: ${[...names].join(', ')}.`] : [];
}

/** Quien lee el papel tiene que saber que las cotas no son todas, y si falta alguna de las elegidas */
function pickedNotes(dims: DimPick[], targets: DimTargets[]): string[] {
  if (!dims.length) return ['Plano sin cotas.'];
  const lost = targets.reduce((n, t) => n + t.lost.length, 0);
  const crowded = targets.reduce((n, t) => n + t.crowded.length, 0);
  return [
    ...(lost ? [`${lost} cotas elegidas no salen: su pieza no está en esta vista.`] : []),
    ...(crowded ? [`${crowded} cotas elegidas no salen por falta de lugar. Pasalas a un detalle.`] : []),
    'Se muestran solo las cotas elegidas.'
  ];
}

function generalNotes(graph: PipingGraph, views: View[], all: View[], o: OrthoOptions, omitted: string[], omittedDims: ReadonlyMap<string, number>, targets: DimTargets[]): string[] {
  const cutNotes = views
    .filter((v) => o.cuts?.[v.view] !== undefined)
    .map((v) => {
      const n = Math.round(o.cuts![v.view]!);
      const what =
        v.view === 'PLANTA'
          ? `lo que está debajo de EL ${n}`
          : v.view === 'ALZADO'
            ? `lo que está al Norte de N ${n}`
            : `lo que está al Este de E ${n}`;
      return `Corte ${CUT[v.view]}-${CUT[v.view]}: se ve ${what}.`;
    });
  return [
    ...(Array.isArray(o.dims) ? pickedNotes(o.dims, targets) : []),
    ...trialNotes(graph, views, o),
    ...hiddenNotes(views, all, o),
    ...(omitted.length ? [`Sin lugar para el nombre a esta escala: ${omitted.join(', ')}. Probá un papel más grande o menos líneas.`] : []),
    ...(omittedDims.size ? [`Centros de pieza sin cota por falta de lugar: ${[...omittedDims].map(([view, n]) => `vista ${view} (${n})`).join(', ')}. Ampliá con un detalle.`] : []),
    ...cutNotes,
    ...(o.box ? ['Recortado con el Cubo Ortho del visor.'] : []),
    ...(cutNotes.length || o.box ? ['Equipos y accesorios no se cortan: se dibujan enteros.'] : []),
    ...(o.pipeStyle === 'single'
      ? ['Representación unifilar al eje de cañería.']
      : o.pipeStyle === 'mixed'
        ? ['Mixto: <=2" unifilar, >2" doble línea.']
        : []),
    ...(Array.isArray(o.dims) && !o.dims.length
      ? []
      : [o.showBop ? 'Cotas en mm a centro de accesorio, válvula y soporte. Elevaciones BOP EL. a fondo de caño.' : 'Cotas en mm a centro de accesorio, válvula y soporte. Elevaciones al eje.']),
    'Proyección primer diedro (ISO-E).'
  ];
}

/** Borde de arriba de las notas: hasta ahí llegan las tablas de la columna */
const notesTop = (size: PaperSize, notes: number) => MARGIN + titleHeight(size) + revHeight(size) + 2.2 + notes * noteLine(size) + 4;

/** ¿Entran todas las tablas, completas, en la columna? Reserva los renglones de rótulos y cotas omitidos, que recién se saben al dibujar */
function sideFits(graph: PipingGraph, tables: TableSpec[], views: View[], all: View[], o: OrthoOptions, key: boolean): boolean {
  const size = o.paper ?? 'A3';
  const used = tables.reduce((n, t) => n + specHeight(t) + TABLE_GAP, 0) + (key ? keyHeight(size) + 2.4 : 0);
  return PAPER[size].height - MARGIN - used >= notesTop(size, noteLines(generalNotes(graph, views, all, o, ['1'], new Map(Array.isArray(o.dims) ? [] : [['1', 1]]), [{ view: 'PLANTA', points: [], drawn: [], lost: ['1'], crowded: ['1'] }]), size, orthoColumnWidth(size)).length);
}

/** Tablas de lo que se ve en esas vistas, para una columna de ese ancho */
function orthoTables(graph: PipingGraph, views: View[], o: OrthoOptions, width: number, small: boolean): TableSpec[] {
  const shows = (id: OrthoTableId) => !o.hiddenTables?.includes(id) && (id !== 'materials' || !!o.showBom);
  const shown = new Set(views.flatMap((v) => v.bodies.map((x) => x.id)));
  const comps = [...graph.components.values()].filter((c) => shown.has(c.id));
  // Lo simulado va aparte: mezclado, la lista de lo que hay no serviría
  const own = comps.filter((c) => !o.trial?.has(c.id));
  const trial = comps.filter((c) => o.trial?.has(c.id));
  const trialNames = new Set(trial.map((c) => c.parameters.lineNumber || graph.activeLineNumber || '—'));
  const lines = new Map<string, { nd: Set<number>; n: number }>();
  for (const c of comps) {
    const id = c.parameters.lineNumber || graph.activeLineNumber || '—';
    const l = lines.get(id) ?? { nd: new Set<number>(), n: 0 };
    l.nd.add(c.parameters.nominalDiameter);
    l.n++;
    lines.set(id, l);
  }
  const xyz = (width - 24) / 3;
  const labels = supportLabels(graph);
  const seen = new Set(views.flatMap((v) => viewSupports(graph, v).map((m) => m.id)));
  const tables: (TableSpec & { id: OrthoTableId })[] = [
    {
      id: 'lines',
      title: 'LÍNEAS',
      across: 1,
      cols: [
        { h: 'Línea', w: width - 48, align: 'l' },
        { h: 'ND', w: 33, align: 'l' },
        { h: 'Piezas', w: 15, align: 'r' }
      ],
      rows: [...lines]
        .sort((p, q) => p[0].localeCompare(q[0], 'es', { numeric: true }))
        .map(([id, l]) => [trialNames.has(id) ? `${id} (simulada)` : id, [...l.nd].sort((p, q) => q - p).map(fmtNd).join(', '), String(l.n)])
    },
    {
      id: 'equipment',
      title: 'EQUIPOS',
      across: 1,
      cols: [
        { h: 'Tag', w: 24, align: 'l' },
        { h: 'E', w: xyz, align: 'r' },
        { h: 'N', w: xyz, align: 'r' },
        { h: 'EL', w: xyz, align: 'r' }
      ],
      rows: (o.equipment ?? []).filter((e) => e.visible && shown.has(e.id)).map((e) => [e.tag, ...e.position.map((n) => String(Math.round(n)))])
    },
    {
      id: 'structures',
      title: 'ESTRUCTURAS',
      across: 1,
      cols: [
        { h: 'Tag', w: 24, align: 'l' },
        { h: 'Tipo', w: width - 48, align: 'l' },
        { h: 'EL', w: 24, align: 'r' }
      ],
      rows: (o.structures ?? []).filter((e) => e.visible && shown.has(e.id)).map((e) => [e.tag, STRUCTURE_PRESETS[e.kind].label, String(Math.round(e.position[2]))])
    },
    {
      id: 'supports',
      title: SUPPORT_TITLE,
      across: 1,
      cols: [
        { h: 'Marca', w: small ? 15 : 20, align: 'l' },
        { h: 'Tipo', w: width - (small ? 54 : 68), align: 'l' },
        { h: 'E', w: small ? 13 : 16, align: 'r' },
        { h: 'N', w: small ? 13 : 16, align: 'r' },
        { h: 'EL', w: small ? 13 : 16, align: 'r' }
      ],
      rows: [...labels.keys()]
        .filter((m) => seen.has(m.id))
        .map((m) => [labels.get(m)!, SUPPORT_SHAPES[shapeOf(m)].name, ...m.position.toArray().map((n) => String(Math.round(n) || 0))])
    },
    {
      id: 'valves',
      title: VALVE_TITLE,
      across: 1,
      cols: [
        { h: 'Cant', w: 11, align: 'r' },
        { h: 'ND', w: 13, align: 'c' },
        { h: 'Largo mm', w: 18, align: 'r' },
        { h: 'Descripción', w: width - 42, align: 'l' }
      ],
      rows: valveRows(own).map((v) => [String(v.qty), v.nd, v.length, v.description])
    }
  ];
  if (shows('materials')) {
    const supports = graph.liveSupports().filter((m) => shown.has(graph.supportHost(m)?.id ?? ''));
    tables.push({
      id: 'materials',
      title: 'MATERIALES (BOM)',
      across: 1,
      cols: [
        { h: 'It.', w: 9, align: 'c' },
        { h: 'Descripción', w: width - 39, align: 'l' },
        { h: 'ND', w: 15, align: 'c' },
        { h: 'Cant', w: 15, align: 'r' }
      ],
      rows: buildBom(graph, own, supports, (p, z) => shown.has(p) || shown.has(z)).map((q) => [String(q.item), q.description, q.nd, q.qty])
    });
  }
  if (shows('materials') && trial.length) {
    const base = tables[tables.length - 1];
    tables.push({ ...base, title: 'MATERIALES DEL TRAZADO SIMULADO', rows: buildBom(graph, trial, [], (p, z) => !!o.trial?.has(p) || !!o.trial?.has(z)).map((q) => [String(q.item), q.description, q.nd, q.qty]) });
  }
  return tables.filter((t) => shows(t.id) && t.rows.length > 0);
}

/** Tablas, notas, revisiones y cajetín: en la columna derecha, o en la franja de abajo si las tablas no van al lado */
function drawTechnical(b: SheetBuilder, graph: PipingGraph, views: View[], all: View[], o: OrthoOptions, place: TablePlace, title: string, scale: string) {
  const notes = generalNotes(graph, views, all, o, b.omitted, b.omittedDims, b.dimTargets);
  if (!place.side) {
    drawStrip(b, graph, o, { where: place.where, notes, key: place.key, title, scale });
    return;
  }
  const size = o.paper ?? 'A3';
  const small = size === 'A4';
  const rightW = orthoColumnWidth(size);
  const tx = b.width - MARGIN - rightW;
  const rows = noteLines(notes, size, rightW);
  const top = notesTop(size, rows.length);
  b.text([tx + 1.8, top - 2.3], 'NOTAS GENERALES', small ? 1.7 : 1.9, 'TABLE', { bold: true });
  rows.forEach((n, i) => b.text([tx + 1.8, top - 4 - (i + 1) * noteLine(size)], n, noteSize(size), 'TEXT'));

  let y = b.height - MARGIN;
  if (place.key) {
    const h = keyHeight(size);
    drawIsoReferenceBox(b, graph, o, { x0: tx + 1.2, y0: y - h - 1.2, x1: tx + rightW - 1.2, y1: y - 1.2 }, 'UBICACIÓN 3D (S/E)', false);
    y -= h + 2.4;
  }
  for (const t of place.side) y = drawSpec(b, tx, y, rightW, t) - TABLE_GAP;

  // Cuadro de revisiones justo encima del cajetín
  drawRevisionTable(b, tx, MARGIN + titleHeight(size), rightW, revHeight(size), o);
  drawOrthoTitleBlock(b, tx, MARGIN, rightW, titleHeight(size), graph, title, o, size, scale);
}

/** Franja de abajo de lado a lado: notas, ubicación 3D, revisiones y cajetín */
function drawStrip(
  b: SheetBuilder,
  graph: PipingGraph,
  o: OrthoOptions,
  { where, notes, key, title, scale }: { where: string; notes: string[]; key: boolean; title: string; scale: string }
) {
  const size = o.paper ?? 'A3';
  const small = size === 'A4';
  const h = stripHeight(size);
  const top = MARGIN + h;
  const notesW = small ? 74 : 104;
  let x = MARGIN;
  b.line([MARGIN, top], [b.width - MARGIN, top], 0.4, 'FRAME');
  b.text([x + 1.8, top - 4.4], fitText(where, 2.6, notesW - 3.6, true), 2.6, 'TEXT', { bold: true });
  noteLines(notes, size, notesW).forEach((n, i) => b.text([x + 1.8, top - 8 - i * noteLine(size)], n, noteSize(size), 'TEXT'));
  x += notesW;
  if (key) {
    const w = small ? 34 : 44;
    drawIsoReferenceBox(b, graph, o, { x0: x, y0: MARGIN + 0.8, x1: x + w - 1.6, y1: top - 0.8 }, 'UBICACIÓN 3D (S/E)', false);
    x += w;
  }
  const revW = small ? 50 : 74;
  drawRevisionTable(b, x, top - revHeight(size), revW, revHeight(size), o);
  x += revW;
  const w = b.width - MARGIN - x;
  const v = titleData(graph, o);
  titleRows(b, x, MARGIN, w, h, [
    [['PROYECTO', o.project || 'Achero Plant 3D', 5, true], ['PLANO', title, 6, true], ['ESCALA', scale, 2, true]],
    [['N° PLANO', v.dwgNo, 3], ['LÍNEAS', v.line, 3], ['SPEC', v.specs, 4], ['AISLACIÓN', v.insul, 3]],
    [['ISO-E', '', 22], ['DIBUJÓ', v.drawnBy, 27], ['FECHA', v.date, 19], ['FORMATO', size, 13], ['UNID.', 'mm', 10], ['REV.', o.revision || '0', 10, true], ['HOJA', '#HOJA#', 17]]
  ]);
  drawFirstAngle(b, [x + 3.5, MARGIN + 2.9]);
}

function drawRevisionTable(b: SheetBuilder, x: number, yBottom: number, w: number, h: number, o: OrthoOptions) {
  const rowH = h / 3;
  const cols = [
    { h: 'REV', w: w * 0.14, align: 'c' as const },
    { h: 'FECHA', w: w * 0.24, align: 'c' as const },
    { h: 'DESCRIPCIÓN', w: w * 0.4, align: 'l' as const },
    { h: 'POR', w: w * 0.22, align: 'c' as const }
  ];
  b.rect(x, yBottom, w, h, 0.3, 'TABLE');
  b.text([x + w / 2, yBottom + rowH * 2 + rowH * 0.28], 'REVISIONES', 1.75, 'TABLE', { align: 'c', bold: true });
  b.line([x, yBottom + rowH * 2], [x + w, yBottom + rowH * 2], 0.22, 'TABLE');
  b.line([x, yBottom + rowH], [x + w, yBottom + rowH], 0.14, 'TABLE');

  let cx = x;
  const rev = o.revision || '0';
  const desc = rev === '0' ? 'Emisión inicial' : `Revisión ${rev}`;
  const vals = [rev, o.date || new Date().toLocaleDateString('es-AR'), desc, o.drawnBy || 'P3D'];
  cols.forEach((c, i) => {
    const tx = c.align === 'c' ? cx + c.w / 2 : cx + 0.8;
    b.text([tx, yBottom + rowH + rowH * 0.28], c.h, 1.45, 'TABLE', { align: c.align, bold: true });
    b.text([tx, yBottom + rowH * 0.28], fitText(vals[i], 1.5, c.w - 1.4), 1.5, 'TABLE_TEXT', { align: c.align });
    cx += c.w;
    if (i < cols.length - 1) b.line([cx, yBottom], [cx, yBottom + rowH * 2], 0.12, 'TABLE');
  });
}

/** Datos del cajetín */
function titleData(graph: PipingGraph, o: OrthoOptions) {
  // Solo lo que está en el plano: con líneas apagadas, el resto no va en el cajetín
  const comps = Array.from(graph.components.values()).filter((c) => !o.ids || o.ids.has(c.id));
  const lines = new Set(comps.map((c) => c.parameters.lineNumber || graph.activeLineNumber));
  return {
    specs: Array.from(new Set(comps.map((c) => c.specCode).filter(Boolean))).join(', ') || graph.activeSpec,
    line: lines.size > 1 ? `${lines.size} líneas` : [...lines][0] || graph.activeLineNumber || '—',
    // Sin el dato no se afirma nada
    insul: o.insulationMm === undefined ? '—' : o.insulationMm > 0 ? `${o.insulationMm} mm` : 'Sin aislación',
    dwgNo: o.drawingNumber?.trim() || `ORT-${o.docKind === 'plan' ? 'PL' : o.docKind === 'section' ? 'SC' : o.docKind === 'detail' ? 'DT' : 'GA'}-001`,
    drawnBy: o.drawnBy || 'Achero Plant 3D',
    date: o.date || new Date().toLocaleDateString('es-AR')
  };
}

function drawOrthoTitleBlock(
  b: SheetBuilder,
  x: number,
  y: number,
  w: number,
  h: number,
  graph: PipingGraph,
  title: string,
  o: OrthoOptions,
  paperSize: PaperSize,
  scale: string
) {
  b.rect(x, y, w, h, 0.55, 'FRAME');
  const { specs, line, insul, dwgNo } = titleData(graph, o);
  const rowH = h / 7;
  const lblSize = h < 50 ? 1.3 : 1.4;
  const valSize = h < 50 ? 1.85 : 2.1;

  const cell = (cx: number, cy: number, cw: number, ch: number, label: string, value: string, big = false) => {
    b.rect(cx, cy, cw, ch, 0.18, 'FRAME');
    b.text([cx + 1, cy + ch - lblSize - 0.55], label, lblSize, 'FADED');
    const fs = big ? valSize + 0.5 : valSize;
    b.text([cx + 1, cy + 1.05], fitText(value, fs, cw - 2, big), fs, 'TEXT', { bold: big });
  };

  // Fila 7 (superior): Insignia P3D + Proyecto
  const badgeW = Math.min(20, w * 0.22);
  b.rect(x, y + rowH * 6, badgeW, rowH, 0.22, 'FRAME');
  b.text([x + badgeW / 2, y + rowH * 6 + rowH * 0.52], 'P3D', valSize, 'TABLE', { align: 'c', bold: true });
  b.text([x + badgeW / 2, y + rowH * 6 + rowH * 0.16], 'ORTHO', 1.25, 'FADED', { align: 'c', bold: true });
  cell(x + badgeW, y + rowH * 6, w - badgeW, rowH, 'PROYECTO', o.project || 'Achero Plant 3D', true);

  // Fila 6: Título principal del plano
  cell(x, y + rowH * 5, w, rowH, 'PLANO', title, true);

  // Fila 5: N° Plano | Líneas
  cell(x, y + rowH * 4, w * 0.48, rowH, 'N° PLANO', dwgNo);
  cell(x + w * 0.48, y + rowH * 4, w * 0.52, rowH, 'LÍNEAS', line);

  // Fila 4: Spec | Aislación
  cell(x, y + rowH * 3, w * 0.55, rowH, 'SPEC', specs);
  cell(x + w * 0.55, y + rowH * 3, w * 0.45, rowH, 'AISLACIÓN', insul);

  // Fila 3: Formato | Unidades | Escala (texto exacto 1:N)
  cell(x, y + rowH * 2, w * 0.3, rowH, 'FORMATO', paperSize);
  cell(x + w * 0.3, y + rowH * 2, w * 0.3, rowH, 'UNIDADES', 'mm');
  cell(x + w * 0.6, y + rowH * 2, w * 0.4, rowH, 'ESCALA', scale, true);

  // Fila 2: Dibujó | Fecha
  cell(x, y + rowH, w * 0.56, rowH, 'DIBUJÓ', o.drawnBy || 'Achero Plant 3D');
  cell(x + w * 0.56, y + rowH, w * 0.44, rowH, 'FECHA', o.date || new Date().toLocaleDateString('es-AR'));

  // Fila 1 (inferior): Símbolo primer diedro | Revisión | Hoja
  const symW = w * 0.42;
  b.rect(x, y, symW, rowH, 0.18, 'FRAME');
  b.text([x + 1, y + rowH - lblSize - 0.55], 'ISO-E (1° DIEDRO)', lblSize - 0.1, 'FADED');
  drawFirstAngle(b, [x + 4, y + rowH * 0.4]);
  cell(x + symW, y, w * 0.24, rowH, 'REV.', o.revision || '0', true);
  b.rect(x + symW + w * 0.24, y, w * 0.34, rowH, 0.18, 'FRAME');
  b.text([x + symW + w * 0.24 + 1, y + rowH - lblSize - 0.55], 'HOJA', lblSize, 'FADED');
  b.text([x + symW + w * 0.24 + 1, y + 1.05], '#HOJA#', valSize, 'TEXT', { bold: true });
}

/** Ventana de referencia isométrica 3D (S/E) usando únicamente líneas para preservar invariantes de escala en pruebas */
function drawIsoReferenceBox(b: SheetBuilder, graph: PipingGraph, o: OrthoOptions, box: ViewportRect, label: string, showBadge: boolean) {
  b.rect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, 0.24, 'FADED');
  const titleY = box.y1 - 3.6;
  const cxLbl = box.x0 + 2.2;
  if (showBadge) {
    b.circle([cxLbl + 1.7, titleY + 0.8], 1.7, 0.2, 'TABLE');
    b.text([cxLbl + 1.7, titleY + 0.2], '4', 1.5, 'TABLE', { align: 'c', bold: true });
    b.text([cxLbl + 4.3, titleY], label, 1.85, 'TEXT', { bold: true });
    b.reserve(obb([cxLbl + 14, titleY + 0.6], 15, 2.2));
  } else {
    b.text([cxLbl, titleY], label, 1.75, 'TABLE', { bold: true });
  }
  b.line([box.x0, box.y1 - 5], [box.x1, box.y1 - 5], 0.14, 'FADED');

  const iso = (p: THREE.Vector3): Pt => [(p.x + p.y) * 0.866, p.z + (p.y - p.x) * 0.5];
  const segs: { a: Pt; z: Pt; layer: Layer; w: number }[] = [];
  const allPts: Pt[] = [];
  const pushSeg = (pa: THREE.Vector3, pb: THREE.Vector3, layer: Layer, w: number) => {
    const a = iso(pa);
    const z = iso(pb);
    segs.push({ a, z, layer, w });
    allPts.push(a, z);
  };

  for (const c of graph.components.values()) {
    if (o.ids && !o.ids.has(c.id)) continue;
    if (c.ports.length >= 2) {
      pushSeg(c.ports[0].position, c.ports[1].position, o.trial?.has(c.id) ? 'SIMULADO' : c.type === 'PIPE' ? 'PIPE' : 'SYMBOL', c.type === 'PIPE' ? 0.34 : 0.28);
    } else if (c.centerline.length >= 2) {
      for (let i = 1; i < c.centerline.length; i++) {
        pushSeg(c.centerline[i - 1], c.centerline[i], 'PIPE', 0.3);
      }
    }
  }
  for (const eq of o.equipment ?? []) {
    if (!eq.visible) continue;
    for (const body of equipmentBodies(eq)) {
      const bb = new THREE.Box3().setFromPoints(body.solids.flat());
      for (const [pa, pb] of boxEdges(bb)) pushSeg(pa, pb, body.kind === 'steel' ? 'SUPPORT' : 'FADED', 0.14);
    }
  }
  for (const st of o.structures ?? []) {
    if (!st.visible) continue;
    for (const body of structureBodies(st)) {
      const bb = new THREE.Box3().setFromPoints(body.solids.flat());
      for (const [pa, pb] of boxEdges(bb)) pushSeg(pa, pb, 'SUPPORT', 0.14);
    }
  }

  if (!allPts.length) return;
  const minX = Math.min(...allPts.map((p) => p[0]));
  const maxX = Math.max(...allPts.map((p) => p[0]));
  const minY = Math.min(...allPts.map((p) => p[1]));
  const maxY = Math.max(...allPts.map((p) => p[1]));
  const pad = 4;
  const innerW = Math.max(4, box.x1 - box.x0 - pad * 2);
  const innerH = Math.max(4, box.y1 - 5 - box.y0 - pad * 2);
  const k = Math.min(innerW / Math.max(1, maxX - minX), innerH / Math.max(1, maxY - minY));
  const ox = box.x0 + pad + (innerW - (maxX - minX) * k) / 2;
  const oy = box.y0 + pad + (innerH - (maxY - minY) * k) / 2;
  const map = (p: Pt): Pt => [ox + (p[0] - minX) * k, oy + (p[1] - minY) * k];

  for (const s of segs) {
    const a = map(s.a);
    const z = map(s.z);
    if (Math.hypot(z[0] - a[0], z[1] - a[1]) >= 0.35) b.line(a, z, s.w, s.layer);
  }

  // Tríada de orientación N / E / EL en esquina inferior derecha
  const tc: Pt = [box.x1 - 7.5, box.y0 + 5.5];
  const l = 3.8;
  b.line(tc, [tc[0] + l * 0.866, tc[1] + l * 0.5], 0.22, 'TEXT');
  b.line(tc, [tc[0] + l * 0.866, tc[1] - l * 0.5], 0.16, 'FADED');
  b.line(tc, [tc[0], tc[1] + l], 0.16, 'FADED');
  if (showBadge) {
    tryText(b, [tc[0] + l * 0.866 + 0.6, tc[1] + l * 0.5 - 0.5], 'N', 1.4, 'TEXT', { bold: true });
    tryText(b, [tc[0] + l * 0.866 + 0.6, tc[1] - l * 0.5 - 0.5], 'E', 1.3, 'FADED');
    tryText(b, [tc[0], tc[1] + l + 0.5], 'EL', 1.2, 'FADED', { align: 'c' });
  }
}

function boxEdges(bb: THREE.Box3): [THREE.Vector3, THREE.Vector3][] {
  const { min: a, max: z } = bb;
  const p = (x: number, y: number, k: number) => new THREE.Vector3(x, y, k);
  return [
    [p(a.x, a.y, a.z), p(z.x, a.y, a.z)],
    [p(z.x, a.y, a.z), p(z.x, z.y, a.z)],
    [p(z.x, z.y, a.z), p(a.x, z.y, a.z)],
    [p(a.x, z.y, a.z), p(a.x, a.y, a.z)],
    [p(a.x, a.y, z.z), p(z.x, a.y, z.z)],
    [p(z.x, a.y, z.z), p(z.x, z.y, z.z)],
    [p(z.x, z.y, z.z), p(a.x, z.y, z.z)],
    [p(a.x, z.y, z.z), p(a.x, a.y, z.z)],
    [p(a.x, a.y, a.z), p(a.x, a.y, z.z)],
    [p(z.x, a.y, a.z), p(z.x, a.y, z.z)],
    [p(z.x, z.y, a.z), p(z.x, z.y, z.z)],
    [p(a.x, z.y, a.z), p(a.x, z.y, z.z)]
  ];
}

const viewTitle = (v: OrthoView, o: OrthoOptions) => (o.cuts?.[v] !== undefined ? `${TITLE[v]} · CORTE ${CUT[v]}-${CUT[v]}` : TITLE[v]);

// ---------------------------------------------------------------------------------------------
// Una vista ortogonal

/** Contorno convexo (cadena monótona de Andrew) */
export function convexHull(points: Pt[]): Pt[] {
  const ps = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (ps.length < 3) return ps;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Pt[]) => {
    const h: Pt[] = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 1e-9) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(ps), ...half(ps.reverse())];
}

const insideHull = (p: Pt, h: Pt[]) =>
  h.length > 2 &&
  h.every((a, i) => {
    const z = h[(i + 1) % h.length];
    return (z[0] - a[0]) * (p[1] - a[1]) - (z[1] - a[1]) * (p[0] - a[0]) >= 0;
  });

type Map2 = (u: number, v: number) => Pt;

const useSingleLine = (body: Body, style: OrthoPipeStyle = 'double'): boolean => {
  if (body.kind !== 'pipe' && body.kind !== 'fitting') return false;
  if (style === 'single') return true;
  if (style === 'mixed') return (body.nominalDiameter ?? 0) <= 2 + 1e-6;
  return false;
};

/** Tira blanca de grosor fijo (para cortar trazos traseros en modo unifilar) */
function drawMaskStrip(b: SheetBuilder, a: Pt, z: Pt, halfW = 0.45) {
  const dx = z[0] - a[0];
  const dy = z[1] - a[1];
  const l = Math.hypot(dx, dy);
  if (l < 1.2) return;
  const nx = (-dy / l) * halfW;
  const ny = (dx / l) * halfW;
  b.poly(
    [
      [a[0] + nx, a[1] + ny],
      [z[0] + nx, z[1] + ny],
      [z[0] - nx, z[1] - ny],
      [a[0] - nx, a[1] - ny]
    ],
    true,
    0,
    'MASK',
    true
  );
}

interface DrawViewMeta {
  /** Ventana a la que pertenecen las cotas elegidas */
  win: DimWindow;
  den: number;
  badge: string;
  viewport: ViewportRect;
  titleOverride?: string;
}

function drawView(
  b: SheetBuilder,
  graph: PipingGraph,
  view: View,
  at: Map2,
  o: OrthoOptions,
  all: View[],
  tagged: (key: string) => boolean,
  meta: DrawViewMeta
): () => void {
  const { u, v, near, eye } = PROJ[view.view];
  const { ext } = view;
  const P = (p: THREE.Vector3): Pt => at(u(p), v(p));
  const corner0 = at(ext.u0, ext.v0);
  const corner1 = at(ext.u1, ext.v1);
  const vp = meta.viewport;

  // 1) Marco de ventana gráfica MVPORT, marcas de corte/empalme y línea de terreno
  b.rect(vp.x0, vp.y0, vp.x1 - vp.x0, vp.y1 - vp.y0, 0.16, 'FADED');
  // Un nombre va adentro o afuera del marco, no partido por la línea
  for (const x of [vp.x0, vp.x1]) b.keepTextOff(obb([x, (vp.y0 + vp.y1) / 2], 0.2, (vp.y1 - vp.y0) / 2));
  for (const y of [vp.y0, vp.y1]) b.keepTextOff(obb([(vp.x0 + vp.x1) / 2, y], (vp.x1 - vp.x0) / 2, 0.2));
  drawViewportTicks(b, view, at, vp);
  if (view.clipBox) drawMatchLines(b, view, vp, o);
  if (o.showGrid !== false) drawStructuralGrid(b, view, at, vp, o);
  if (view.view !== 'PLANTA') drawGroundLine(b, view, at, vp);

  // La obra civil va de fondo, debajo de las cotas: su tapial de adelante no tapa la cañería ni las líneas de cota
  for (const body of view.bodies) {
    if (body.kind !== 'civil') continue;
    const hulls = body.solids.map((s) => convexHull(s.map(P)));
    for (const h of hulls) b.poly(h, true, 0.32, 'CIVIL', true);
    for (const h of hulls) b.poly(h, true, 0, 'MASK', true);
  }

  // 2) Las cotas van antes que los sólidos para que las piezas tapen líneas de extensión traseras
  if (Array.isArray(o.dims)) drawPickedDims(b, graph, view, at, o, meta.win, o.dims);
  else drawViewDimensions(b, graph, view, at, o, meta.badge);

  // 3) Sólidos ordenados de atrás hacia adelante
  const order = view.bodies
    .filter((body) => body.kind !== 'civil')
    .map((body) => ({ body, d: Math.max(...body.solids.flat().map(near)) }))
    .sort((x, y) => x.d - y.d);
  for (const { body } of order) {
    const trial = !!o.trial?.has(body.id);
    const layer: Layer = trial ? 'SIMULADO' : body.kind === 'pipe' ? 'PIPE' : body.kind === 'fitting' ? 'SYMBOL' : 'SUPPORT';
    const w = body.kind === 'pipe' ? 0.3 : body.kind === 'fitting' ? 0.26 : 0.22;

    if (useSingleLine(body, o.pipeStyle) && body.singleLine?.length) {
      const lines2d = body.singleLine.map((pts) => pts.map(P));
      for (const pts of lines2d) {
        for (let i = 1; i < pts.length; i++) drawMaskStrip(b, pts[i - 1], pts[i], 0.45);
      }
      for (const pts of lines2d) {
        if (pts.length >= 2) b.poly(pts, false, body.kind === 'pipe' ? 0.48 : 0.42, layer, false, trial);
      }
      const first = lines2d[0];
      if (first && first.length >= 2) {
        const a = first[0];
        const z = first[first.length - 1];
        const segLen = Math.hypot(z[0] - a[0], z[1] - a[1]);
        if (segLen >= 0.4) {
          const dx = (z[0] - a[0]) / segLen;
          const dy = (z[1] - a[1]) / segLen;
          const nx = -dy;
          const ny = dx;
          const mid: Pt = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
          if (body.compType === 'FLANGE') {
            b.line([mid[0] + nx, mid[1] + ny], [mid[0] - nx, mid[1] - ny], 0.4, trial ? layer : 'SYMBOL');
          } else if (body.compType === 'VALVE' && segLen >= 2.2) {
            const hl = Math.min(1.6, segLen * 0.42);
            const a1: Pt = [mid[0] - dx * hl, mid[1] - dy * hl];
            const z1: Pt = [mid[0] + dx * hl, mid[1] + dy * hl];
            b.poly([[a1[0] + nx, a1[1] + ny], [a1[0] - nx, a1[1] - ny], mid], true, 0.25, trial ? layer : 'SYMBOL', false);
            b.poly([[z1[0] + nx, z1[1] + ny], [z1[0] - nx, z1[1] - ny], mid], true, 0.25, trial ? layer : 'SYMBOL', false);
          }
        }
      }
      if (body.axis) {
        const { a, b: z, cutA, cutB } = body.axis;
        const dir = z.clone().sub(a).normalize();
        const facing = dir.dot(eye);
        const cutEnd = facing > 0.5 && cutB ? z : facing < -0.5 && cutA ? a : null;
        if (cutEnd) b.circle(P(cutEnd), 0.75, 0.25, layer, true);
      }
      continue;
    }

    // Envolvente discontinua de aislación cuando corresponde
    if (body.kind === 'pipe' && body.axis && o.insulationMm && o.insulationMm > 0) {
      const { a, b: z, r } = body.axis;
      const pa = P(a);
      const pz = P(z);
      const segLen = Math.hypot(pz[0] - pa[0], pz[1] - pa[1]);
      const mmPaper = Math.hypot(...diff(at(0, 0), at(1, 0)));
      const off = (r + o.insulationMm) * mmPaper;
      if (segLen >= 2.5 && off >= 0.8) {
        const nx = (-(pz[1] - pa[1]) / segLen) * off;
        const ny = ((pz[0] - pa[0]) / segLen) * off;
        b.line([pa[0] + nx, pa[1] + ny], [pz[0] + nx, pz[1] + ny], 0.12, 'FADED', true);
        b.line([pa[0] - nx, pa[1] - ny], [pz[0] - nx, pz[1] - ny], 0.12, 'FADED', true);
      }
    }

    const flat = body.solids.filter((x) => x.length === 3);
    const convex = body.solids.filter((x) => x.length !== 3).map((x) => convexHull(x.map(P)));
    const hulls = [...convex, ...(flat.length ? meshOutline(flat, P) : [])];
    // De trazos no puede ir relleno: la máscara de abajo tapa igual
    for (const h of hulls) b.poly(h, true, w * 2, layer, !trial, trial);
    for (const h of hulls) b.poly(h, true, 0, 'MASK', true);
    for (const h of convex) b.hideUnder(h);
    if (body.axis) {
      const { a, b: z, r, cutA, cutB } = body.axis;
      const dir = z.clone().sub(a).normalize();
      const facing = dir.dot(eye);
      const cutEnd = facing > 0.5 && cutB ? z : facing < -0.5 && cutA ? a : null;
      if (cutEnd) {
        const h = convexHull(ring(cutEnd, dir, r).map(P));
        hatch(b, h);
        b.poly(h, true, w * 1.6, layer);
      } else if (Math.abs(facing) < 0.9 && Math.hypot(...diff(at(0, 0), at(2 * r, 0))) > 2.2) {
        axisLine(b, P(a), P(z));
      }
    }
  }

  // Ejes de simetría de equipos cilíndricos/verticales
  drawEquipmentCenterlines(b, view, P, o);

  // 4) Marcas de corte de las otras vistas
  drawCutMarks(b, view, all, at, o);

  // 5) Símbolos 2D diferenciados por tipo de soporte
  for (const m of viewSupports(graph, view)) drawSupportSymbol2D(b, m.kind, P(m.position));

  // 6) Título principal (size 2.9), medallón, subtítulo ESC. 1:XX y barra gráfica
  const label = meta.titleOverride ?? viewTitle(view.view, o);
  const tw = textWidth(label, 2.9, true);
  const cx = (corner0[0] + corner1[0]) / 2;
  const ty = Math.min(b.area.y1 - 3.6, corner1[1] + 5.5);
  b.text([cx, ty], label, 2.9, 'TEXT', { align: 'c', bold: true });
  b.line([cx - tw / 2, ty - 1.2], [cx + tw / 2, ty - 1.2], 0.35, 'TEXT');
  b.reserve(obb([cx, ty + 0.8], tw / 2 + 1, 2.3));

  const badgeX = cx - tw / 2 - 3.2;
  if (badgeX > vp.x0 + 2.2) {
    const bBox = obb([badgeX, ty + 0.6], 2.1, 2.1);
    if (isBoxFree(b, bBox)) {
      b.circle([badgeX, ty + 0.6], 2.0, 0.25, 'TABLE');
      b.text([badgeX, ty - 0.05], meta.badge, 1.75, 'TABLE', { align: 'c', bold: true });
      b.reserve(bBox);
    }
  }

  const escText = `ESC. 1:${meta.den}`;
  const escX = cx + tw / 2 + 2.4;
  if (escX + textWidth(escText, 1.65) < vp.x1 - 1) {
    tryText(b, [escX, ty - 0.1], escText, 1.65, 'FADED');
  }
  drawScaleBar(b, vp, meta.den, ty - 0.3);

  // 7) Etiquetas de equipos, estructuras y líneas: cuando ya están las otras vistas de la hoja, para no pisar sus cotas
  return () => drawViewLabels(b, graph, view, P, meta.den, o, tagged);
}

function drawSupportSymbol2D(b: SheetBuilder, kind: SupportKind, [x, y]: Pt) {
  if (kind === 'ANCLAJE') {
    b.poly([[x, y], [x + 1.25, y - 2.0], [x - 1.25, y - 2.0]], true, 0.24, 'SUPPORT', true);
    b.line([x - 1.7, y - 2.35], [x + 1.7, y - 2.35], 0.32, 'SUPPORT');
  } else if (kind === 'GUIA') {
    b.line([x - 1.2, y - 1.1], [x - 1.2, y + 1.1], 0.26, 'SUPPORT');
    b.line([x + 1.2, y - 1.1], [x + 1.2, y + 1.1], 0.26, 'SUPPORT');
    b.line([x - 1.5, y - 1.4], [x + 1.5, y - 1.4], 0.22, 'SUPPORT');
  } else if (kind === 'COLGANTE') {
    b.line([x, y], [x, y + 2.4], 0.22, 'SUPPORT');
    b.circle([x, y + 2.9], 0.55, 0.22, 'SUPPORT');
  } else {
    b.poly([[x, y], [x + 1.1, y - 1.9], [x - 1.1, y - 1.9]], true, 0.25, 'SUPPORT', true);
  }
}

function drawViewportTicks(b: SheetBuilder, view: View, at: Map2, vp: ViewportRect) {
  const { ext } = view;
  const spanU = Math.max(1, ext.u1 - ext.u0);
  const stepCandidates = [500, 1000, 2000, 5000, 10000];
  const step = stepCandidates.find((s) => spanU / s <= 8) ?? 10000;
  const startU = Math.ceil(ext.u0 / step) * step;
  for (let u = startU; u <= ext.u1; u += step) {
    const x = at(u, ext.v0)[0];
    if (x > vp.x0 + 1 && x < vp.x1 - 1) {
      b.line([x, vp.y0], [x, vp.y0 + 1.2], 0.14, 'FADED');
      b.line([x, vp.y1], [x, vp.y1 - 1.2], 0.14, 'FADED');
    }
  }
}

function drawMatchLines(b: SheetBuilder, view: View, vp: ViewportRect, o: OrthoOptions) {
  if (!o.box && o.cuts?.[view.view] === undefined) return;
  b.line([vp.x0 + 0.5, vp.y0 + 0.5], [vp.x1 - 0.5, vp.y0 + 0.5], 0.22, 'FIELD', true);
}

/** Ejes estructurales con burbujas numeradas (X) y alfabéticas (Y) */
function drawStructuralGrid(b: SheetBuilder, view: View, at: Map2, vp: ViewportRect, o: OrthoOptions) {
  const rawX: number[] = [];
  const rawY: number[] = [];

  for (const st of o.structures ?? []) {
    if (!st.visible) continue;
    if (st.kind === 'column' || st.kind === 'footing') {
      rawX.push(st.position[0]);
      rawY.push(st.position[1]);
    }
  }
  for (const eq of o.equipment ?? []) {
    if (!eq.visible || eq.kind !== 'pipe_rack') continue;
    const rad = THREE.MathUtils.degToRad(eq.rotationDeg || 0);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const L = eq.lengthMm;
    const r = eq.diameterMm / 2;
    for (const bx of [-L / 2, 0, L / 2]) {
      for (const s of [-1, 1]) {
        const lx = bx;
        const ly = s * r;
        rawX.push(eq.position[0] + lx * cos - ly * sin);
        rawY.push(eq.position[1] + lx * sin + ly * cos);
      }
    }
  }

  const cluster = (vals: number[]): number[] => {
    const sorted = [...vals].sort((a, z) => a - z);
    const out: number[] = [];
    for (const v of sorted) {
      if (!out.length || Math.abs(v - out[out.length - 1]) > 80) out.push(Math.round(v));
    }
    return out;
  };

  const xs = cluster(rawX);
  const ys = cluster(rawY);
  const bubble = (p: Pt, lbl: string) => {
    const bx = obb(p, 2.0, 2.0);
    if (!isBoxFree(b, bx)) return;
    b.circle(p, 1.85, 0.2, 'FADED');
    b.text([p[0], p[1] - 0.62], lbl, 1.65, 'TEXT', { align: 'c', bold: true });
    b.reserve(bx);
  };

  if (view.view === 'PLANTA' || view.view === 'ALZADO') {
    xs.forEach((wx, idx) => {
      const px = at(wx, 0)[0];
      if (px < vp.x0 + 2 || px > vp.x1 - 2) return;
      axisLine(b, [px, vp.y0 + 1], [px, vp.y1 - 1]);
      if (vp.y1 + 2.2 < b.area.y1 - 1.5) bubble([px, vp.y1 + 2.1], String(idx + 1));
    });
  }
  if (view.view === 'PLANTA') {
    ys.forEach((wy, idx) => {
      const py = at(0, wy)[1];
      if (py < vp.y0 + 2 || py > vp.y1 - 2) return;
      axisLine(b, [vp.x0 + 1, py], [vp.x1 - 1, py]);
      if (vp.x1 + 2.3 < b.area.x1 - 1.5) bubble([vp.x1 + 2.2, py], String.fromCharCode(65 + (idx % 26)));
    });
  } else if (view.view === 'PERFIL') {
    ys.forEach((wy, idx) => {
      const px = at(-wy, 0)[0];
      if (px < vp.x0 + 2 || px > vp.x1 - 2) return;
      axisLine(b, [px, vp.y0 + 1], [px, vp.y1 - 1]);
      if (vp.y1 + 2.2 < b.area.y1 - 1.5) bubble([px, vp.y1 + 2.1], String.fromCharCode(65 + (idx % 26)));
    });
  }
}

/** Línea de terreno / piso terminado N.P.T. +/-0 en alzados y perfiles */
function drawGroundLine(b: SheetBuilder, view: View, at: Map2, vp: ViewportRect) {
  // Con la batea dibujada el piso es el de ella
  if (view.bodies.some((x) => x.kind === 'civil')) return;
  if (view.ext.v0 > 100 || view.ext.v1 < -500) return;
  const gy = at(0, 0)[1];
  if (gy < vp.y0 + 1 || gy > vp.y1 - 1) return;
  b.line([vp.x0 + 1, gy], [vp.x1 - 1, gy], 0.3, 'FADED');
  for (let x = vp.x0 + 2.5; x < vp.x1 - 2.5; x += 4.5) {
    b.line([x, gy], [x - 1.4, gy - 1.4], 0.12, 'FADED');
  }
  tryText(b, [vp.x0 + 2.2, gy + 0.8], 'N.P.T. +/-0', 1.45, 'FADED');
}

/** Ejes de simetría de equipos cilíndricos/verticales */
function drawEquipmentCenterlines(b: SheetBuilder, view: View, P: (p: THREE.Vector3) => Pt, o: OrthoOptions) {
  for (const eq of o.equipment ?? []) {
    if (!eq.visible || eq.kind === 'pipe_rack') continue;
    const parts = view.bodies.filter((x) => x.id === eq.id);
    if (!parts.length) continue;
    const pts = parts.flatMap((x) => x.solids.flat()).map(P);
    const x0 = Math.min(...pts.map((p) => p[0]));
    const x1 = Math.max(...pts.map((p) => p[0]));
    const y0 = Math.min(...pts.map((p) => p[1]));
    const y1 = Math.max(...pts.map((p) => p[1]));
    if (x1 - x0 < 5 || y1 - y0 < 5) continue;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    axisLine(b, [cx, y0 - 2], [cx, y1 + 2]);
    if (view.view === 'PLANTA') axisLine(b, [x0 - 2, cy], [x1 + 2, cy]);
  }
}

/** Barra de escala gráfica (3 segmentos alternos blanco/negro) en la esquina inferior derecha del encabezado si hay lugar */
function drawScaleBar(b: SheetBuilder, vp: ViewportRect, den: number, y: number) {
  if (vp.x1 - vp.x0 < 58) return;
  const maxBarMm = 26;
  const worldCap = maxBarMm * den;
  const steps = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
  const segWorld = [...steps].reverse().find((s) => (s * 3) / den <= maxBarMm) ?? steps[0];
  const segPaper = segWorld / den;
  const totalW = segPaper * 3;
  if (totalW < 9 || totalW > worldCap) return;
  const x0 = vp.x1 - totalW - 1.5;
  const barBox = obb([x0 + totalW / 2, y + 0.9], totalW / 2 + 1.5, 2.0);
  if (!isBoxFree(b, barBox)) return;

  for (let i = 0; i < 3; i++) {
    const sx = x0 + i * segPaper;
    b.poly(
      [
        [sx, y],
        [sx + segPaper, y],
        [sx + segPaper, y + 1.05],
        [sx, y + 1.05]
      ],
      true,
      0.16,
      'TEXT',
      i % 2 === 0
    );
  }
  const endLbl = segWorld * 3 >= 1000 ? `${((segWorld * 3) / 1000).toFixed(segWorld * 3 % 1000 === 0 ? 0 : 1)}m` : `${segWorld * 3}mm`;
  b.text([x0, y + 1.35], '0', 1.25, 'FADED');
  b.text([x0 + totalW, y + 1.35], endLbl, 1.25, 'FADED', { align: 'r' });
  b.reserve(barBox);
}

const diff = (a: Pt, b: Pt): Pt => [b[0] - a[0], b[1] - a[1]];

/** Rayado a 45° dentro de un contorno convexo */
function hatch(b: SheetBuilder, hull: Pt[]) {
  if (hull.length < 3) return;
  const key = (p: Pt) => p[1] - p[0];
  const lo = Math.min(...hull.map(key));
  const hi = Math.max(...hull.map(key));
  const step = Math.max(0.55, Math.min(1.4, (hi - lo) / 7));
  for (let c = lo + step / 2; c < hi; c += step) {
    const hits: Pt[] = [];
    hull.forEach((p, i) => {
      const q = hull[(i + 1) % hull.length];
      const a = key(p) - c;
      const z = key(q) - c;
      if (a * z < 0) hits.push([p[0] + ((q[0] - p[0]) * a) / (a - z), p[1] + ((q[1] - p[1]) * a) / (a - z)]);
    });
    if (hits.length >= 2) b.line(hits[0], hits[1], 0.13, 'HATCH');
  }
}

/** Eje de trazo y punto */
function axisLine(b: SheetBuilder, a: Pt, z: Pt) {
  const L = Math.hypot(z[0] - a[0], z[1] - a[1]);
  if (L < 4) return;
  const at = (t: number): Pt => [a[0] + ((z[0] - a[0]) * t) / L, a[1] + ((z[1] - a[1]) * t) / L];
  for (let t = 0; t < L; t += 7.5) {
    b.line(at(t), at(Math.min(L, t + 5)), 0.1, 'FADED');
    if (t + 6.4 < L) b.line(at(t + 6), at(t + 6.4), 0.1, 'FADED');
  }
}

interface KeyPoint {
  p: THREE.Vector3;
  rank: number;
  /** Nombre fijo del punto, para guardar las cotas elegidas */
  key: string;
  line?: string;
}

/** Un punto de cota es el centro de la pieza o una de sus bocas */
function pointKey(c: Component, p: THREE.Vector3): string {
  const i = c.ports.findIndex((q) => q.position.distanceToSquared(p) < 1e-4);
  return i >= 0 ? `p:${c.id}:${i}` : `c:${c.id}`;
}

/** Soportes que se ven en la vista: los de sus caños, dentro de la ventana */
function viewSupports(graph: PipingGraph, view: View): SupportMark[] {
  const { u, v } = PROJ[view.view];
  const { u0, u1, v0, v1 } = view.ext;
  const ids = new Set(view.bodies.map((x) => x.id));
  return graph.liveSupports().filter((m) => {
    const host = graph.supportHost(m);
    const [x, y] = [u(m.position), v(m.position)];
    return !!host && ids.has(host.id) && x >= u0 - 1 && x <= u1 + 1 && y >= v0 - 1 && y <= v1 + 1;
  });
}

export const SUPPORT_TITLE = 'SOPORTES (coordenadas al eje del caño)';

/** Marca de cada soporte en las vistas 2D: su tag o, si no tiene, S1, S2… de oeste a este. Es la misma en todas las vistas */
function supportLabels(graph: PipingGraph): Map<SupportMark, string> {
  const marks = graph.liveSupports().sort((a, z) => {
    const [p, q] = [a.position, z.position];
    return Math.round(p.x - q.x) || Math.round(p.y - q.y) || p.z - q.z;
  });
  const used = new Set(marks.map((m) => m.tag?.trim()));
  let n = 0;
  return new Map(
    marks.map((m) => {
      const tag = m.tag?.trim();
      if (tag) return [m, tag];
      do n++;
      while (used.has(`S${n}`));
      return [m, `S${n}`];
    })
  );
}

/** Orden en que se conservan las cotas cuando no entran todas en el papel */
const DIM_RANK: Partial<Record<ComponentType, number>> = { ELBOW: 1, TEE: 2, CROSS: 2, OLET: 3, VALVE: 5, INSTRUMENT: 6, COUPLING: 7, REDUCER: 7, FLANGE: 7, CAP: 2 };
/** Los soportes van antes que las válvulas: la planta es la que dice dónde van */
const SUPPORT_RANK = 4;

/** Puntos que se acotan: equipos, piezas y soportes, con el mismo criterio que el isométrico, y puntas de línea */
function keyPoints(graph: PipingGraph, view: View, equipment: EquipmentRecord[], reference: ReferenceItem[] = []): KeyPoint[] {
  const ids = new Set(view.bodies.map((x) => x.id));
  const out: KeyPoint[] = [];
  for (const e of equipment) if (ids.has(e.id)) out.push({ p: new THREE.Vector3(...e.position), rank: 0, key: `q:${e.id}` });
  for (const it of reference) if (it.center && ids.has(it.id)) out.push({ p: new THREE.Vector3(...it.center), rank: 0, key: `r:${it.tag}` });
  for (const c of graph.components.values()) {
    if (!ids.has(c.id)) continue;
    const rank = DIM_RANK[c.type];
    const line = c.parameters.lineNumber || undefined;
    if (rank !== undefined) for (const p of dimPoints(graph, c, (id) => ids.has(id))) out.push({ p, rank, key: pointKey(c, p), line });
    c.ports.forEach((q, i) => {
      if (!q.connectedJointId) out.push({ p: q.position, rank: 2, key: `p:${c.id}:${i}`, line });
    });
  }
  for (const m of viewSupports(graph, view)) out.push({ p: m.position, rank: SUPPORT_RANK, key: `s:${m.id}` });
  return out;
}

/** Separación mínima entre dos cotas de una cadena (mm de papel): lo que ocupa su número */
const DIM_GAP = 5.5;
/** Hasta acá la pieza se tiene que poder ubicar: si su cota no entra, la hoja lo avisa */
const DIM_MUST = 5;

/** Deja los puntos que entran con `gap` de separación, los importantes primero; las puntas siempre */
function thin(points: { t: number; q: number; rank: number }[], gap: number): { t: number; q: number; rank: number }[] {
  const uniq = new Map<number, { t: number; q: number; rank: number }>();
  for (const x of points) {
    const key = Math.round(x.t);
    const cur = uniq.get(key);
    if (!cur) uniq.set(key, { ...x });
    else {
      cur.q = Math.min(cur.q, x.q);
      cur.rank = Math.min(cur.rank, x.rank);
    }
  }
  const all = [...uniq.values()].sort((a, b) => a.t - b.t);
  if (all.length <= 2) return all;
  const kept = [all[0], all[all.length - 1]];
  for (const x of all.slice(1, -1).sort((a, b) => a.rank - b.rank)) {
    if (kept.every((o) => Math.abs(o.t - x.t) >= gap)) kept.push(x);
  }
  return kept.sort((a, b) => a.t - b.t);
}

function drawViewDimensions(b: SheetBuilder, graph: PipingGraph, view: View, at: Map2, o: OrthoOptions, badge: string) {
  const { u, v } = PROJ[view.view];
  const keys = keyPoints(graph, view, o.equipment ?? [], o.reference);
  if (!keys.length) return;
  const { ext } = view;
  const mm = 1 / Math.hypot(...diff(at(0, 0), at(1, 0)));
  const [x0, y0] = at(ext.u0, ext.v0);
  const gap = Math.max(DIM_GAP, textWidth(String(Math.round(DIM_GAP * mm)), 2) + 1) * mm;
  type DimPoint = { t: number; q: number; rank: number };
  /** Piezas que se tienen que poder ubicar y no están en ninguna de esas cadenas (a menos de 2 mm es el mismo centro) */
  const missingFrom = (points: DimPoint[], shown: { t: number }[]): DimPoint[] => {
    const left = points.filter((x) => x.rank <= DIM_MUST && shown.every((k) => Math.abs(k.t - x.t) > 2)).sort((p, q) => p.rank - q.rank);
    return left.filter((x, i) => left.slice(0, i).every((k) => Math.abs(k.t - x.t) > 2));
  };
  // Lo que no entra en la primera cadena va a una segunda, de punta a punta como la otra. Lo que tampoco
  // entra ahí se cuenta para avisarlo: una cota no se omite callada
  const chains = (points: DimPoint[]): DimPoint[][] => {
    const first = thin(points, gap);
    const rest = missingFrom(points, first);
    if (!rest.length) return [first];
    const second = thin([{ ...first[0], rank: 0 }, ...rest, { ...first[first.length - 1], rank: 0 }], gap);
    const n = missingFrom(rest, second).length;
    if (n) b.omittedDims.set(badge, (b.omittedDims.get(badge) ?? 0) + n);
    return second.length > 2 ? [first, second] : [first];
  };

  const chain = ([list, second]: DimPoint[][], horizontal: boolean) => {
    if (list.length < 2) return;
    const base = horizontal ? y0 : x0;
    const line1 = base - (second ? 5 : 6);
    const lineB = base - 9.4;
    const line2 = base - (second ? 13.8 : 12);
    const pt = (t: number, across: number): Pt => (horizontal ? [at(t, 0)[0], across] : [across, at(0, t)[1]]);
    const total = list.length > 2;
    list.forEach((x, i) => {
      const from = horizontal ? at(0, x.q)[1] : at(x.q, 0)[0];
      const far = total && (i === 0 || i === list.length - 1) ? line2 : line1;
      b.line(pt(x.t, from), pt(x.t, far - 1), 0.1, 'DIM', false, 'TEXT');
    });
    const put = (a: number, z: number, across: number, bold: boolean) => {
      drawDimLine(b, pt(a, across), pt(z, across), horizontal ? [0, 1] : [1, 0], bold ? 0.2 : 0.16);
      // Ningún rótulo va encima de la línea de cota
      const half = Math.abs(z - a) / mm / 2;
      b.keepTextOff(horizontal ? obb(pt((a + z) / 2, across), half, 0.3) : obb(pt((a + z) / 2, across), 0.3, half));
      const label = String(Math.round(Math.abs(z - a)));
      const tiny = Math.abs(z - a) / mm < 3.2 ? 1.4 : 0;
      const mid = pt((a + z) / 2, across);
      const c: Pt = horizontal ? [mid[0], mid[1] + tiny] : [mid[0] - tiny, mid[1]];
      const size = bold ? 2.2 : 2;
      const hw = textWidth(label, size, bold) / 2 + 0.4;
      if (horizontal) b.text([c[0], c[1] + 0.8], label, size, 'DIM', { align: 'c', bold });
      else b.text([c[0] - 0.8, c[1]], label, size, 'DIM', { align: 'c', bold, angle: 90 });
      b.reserve(horizontal ? obb([c[0], c[1] + 0.8 + size * 0.36], hw, size / 2) : obb([c[0] - 0.8 - size * 0.36, c[1]], size / 2, hw));
    };
    for (let i = 0; i + 1 < list.length; i++) put(list[i].t, list[i + 1].t, line1, false);
    for (const x of second?.slice(1, -1) ?? []) {
      // La línea de referencia se corta donde van los números de la primera cadena
      b.line(pt(x.t, horizontal ? at(0, x.q)[1] : at(x.q, 0)[0]), pt(x.t, line1 + 3), 0.1, 'DIM', false, 'TEXT');
      b.line(pt(x.t, line1), pt(x.t, lineB - 1), 0.1, 'DIM', false, 'TEXT');
    }
    for (let i = 0; second && i + 1 < second.length; i++) put(second[i].t, second[i + 1].t, lineB, false);
    if (total) put(list[0].t, list[list.length - 1].t, line2, true);
  };

  const horizontal = keys.map((x) => ({ t: u(x.p), q: v(x.p), rank: x.rank }));
  const horChains = chains(horizontal);
  const hor = horChains[0];
  chain(horChains, true);
  if (hor.length) {
    const first = hor[0].t;
    const text = view.view === 'PERFIL' ? `N ${Math.round(-first)}` : `E ${Math.round(first)}`;
    const p: Pt = [at(first, 0)[0] + 0.8, y0 - (horChains.length > 1 ? 16.6 : 16.2)];
    b.text(p, text, 1.8, 'TEXT');
    b.reserve(obb([p[0] + textWidth(text, 1.8) / 2, p[1] + 0.6], textWidth(text, 1.8) / 2 + 0.3, 1.1));
  }

  const vertical = keys.map((x) => ({ t: v(x.p), q: u(x.p), rank: x.rank }));
  const verChains = chains(vertical);
  const ver = verChains[0];
  chain(verChains, false);

  if (view.view === 'PLANTA') {
    if (ver.length) {
      const p: Pt = [x0 - (verChains.length > 1 ? 15.6 : 14.5), at(0, ver[0].t)[1] + 0.8];
      const text = `N ${Math.round(ver[0].t)}`;
      b.text(p, text, 1.8, 'TEXT', { angle: 90 });
      b.reserve(textObb(p, text, 1.8, { angle: 90 }));
    }
    return;
  }

  drawLevels(b, view, at, o, vertical);
}

/** Niveles a la derecha de la vista, desde los puntos dados (`t` altura, `q` posición horizontal) */
function drawLevels(b: SheetBuilder, view: View, at: Map2, o: OrthoOptions, points: { t: number; q: number; rank: number }[], all = false) {
  const mm = 1 / Math.hypot(...diff(at(0, 0), at(1, 0)));
  const [x1] = at(view.ext.u1, view.ext.v1);
  const horizRuns = o.showBop
    ? view.bodies
        .filter((body) => body.kind === 'pipe' && body.axis && Math.abs(body.axis.a.z - body.axis.b.z) < 2)
        .map((body) => ({
          clZ: (body.axis!.a.z + body.axis!.b.z) / 2,
          r: body.axis!.r
        }))
    : [];
  let lastY = -Infinity;
  for (const lv of thin(points.map((x) => ({ ...x, q: -x.q })), all ? 0 : 4.2 * mm)) {
    const matchRun = horizRuns.find((run) => Math.abs(run.clZ - lv.t) < 2);
    const levelZ = matchRun ? Math.round(matchRun.clZ - matchRun.r) : lv.t;
    const real = at(0, levelZ)[1];
    const y = Math.max(real, lastY + 3.2);
    lastY = y;
    const x = x1 + 5;
    b.poly(
      y === real
        ? [[at(-lv.q, 0)[0], y], [x, y]]
        : [[at(-lv.q, 0)[0], real], [x1 + 1.5, real], [x1 + 3, y], [x, y]],
      false,
      0.1,
      'DIM'
    );
    b.poly([[x, y], [x + 1, y + 1.5], [x - 1, y + 1.5]], true, 0.15, 'DIM', false);
    const text = matchRun ? `BOP EL. ${levelZ >= 0 ? '+' : ''}${levelZ}` : `EL ${lv.t >= 0 ? '+' : ''}${Math.round(lv.t)}`;
    const sz = matchRun ? 1.75 : 1.9;
    b.text([x + 1.8, y + 0.3], text, sz, 'TEXT');
    b.reserve(obb([x + 1.8 + textWidth(text, sz) / 2, y + 1], textWidth(text, sz) / 2 + 0.3, 1.1));
  }
}

/** Filas para cotas elegidas, en mm de papel desde el borde del dibujo; más no entran en el marco de la vista */
const PICK_ROWS = { h: [4.4, 8.6, 12.8, 16.9], v: [3.6, 7.5, 11.5, 15.4] };

/** Solo las cotas y niveles elegidos, y los puntos que se pueden elegir */
function drawPickedDims(b: SheetBuilder, graph: PipingGraph, view: View, at: Map2, o: OrthoOptions, win: DimWindow, picks: DimPick[]) {
  const { u, v, near } = PROJ[view.view];
  const keys = keyPoints(graph, view, o.equipment ?? [], o.reference);
  const targets: DimTargets = { view: win, points: [], drawn: [], lost: [], crowded: [] };
  b.dimTargets.push(targets);
  // Varios centros uno detrás del otro son un solo punto en la hoja: queda el de adelante
  const front = new Map<string, KeyPoint>();
  for (const k of keys) {
    const spot = `${Math.round(u(k.p) / 2)},${Math.round(v(k.p) / 2)}`;
    const cur = front.get(spot);
    if (!cur || near(k.p) > near(cur.p) + 1) front.set(spot, k);
  }
  targets.points = [...front.values()].map((k): DimPoint => ({ key: k.key, at: at(u(k.p), v(k.p)), u: u(k.p), v: v(k.p), line: k.line }));

  // Los puntos de la obra civil se ofrecen donde no haya uno de la cañería o de un equipo
  const shown = new Set(view.bodies.map((x) => x.id));
  const inBox = (p: THREE.Vector3) => !view.clipBox || [0, 1, 2].every((i) => p.getComponent(i) >= view.clipBox!.min[i] - 1 && p.getComponent(i) <= view.clipBox!.max[i] + 1);
  const civil = (o.reference ?? []).filter((it) => shown.has(it.id)).flatMap((it) => (it.points ?? []).map((q): KeyPoint => ({ key: q.key, p: new THREE.Vector3(...q.p), rank: 0 })).filter((q) => inBox(q.p)));
  const civilFront = new Map<string, KeyPoint>();
  for (const k of civil) {
    const spot = `${Math.round(u(k.p) / 2)},${Math.round(v(k.p) / 2)}`;
    const cur = civilFront.get(spot);
    if (!front.has(spot) && (!cur || near(k.p) > near(cur.p) + 1)) civilFront.set(spot, k);
  }
  for (const k of civilFront.values()) targets.points.push({ key: k.key, at: at(u(k.p), v(k.p)), u: u(k.p), v: v(k.p) });

  // Una boca unida no se ofrece para tocar, pero una cota guardada desde ella sigue valiendo
  const ids = new Set(view.bodies.map((x) => x.id));
  const known = new Map([...civil, ...keys].map((k) => [k.key, k.p]));
  const find = (key: string): THREE.Vector3 | null => {
    const hit = known.get(key);
    if (hit) return hit;
    const [kind, id, i] = key.split(':');
    const c = ids.has(id) ? graph.components.get(id) : undefined;
    if (!c) return null;
    return kind === 'p' ? (c.ports[Number(i)]?.position ?? null) : kind === 'c' ? fittingCenter(c) : null;
  };

  const [x0, y0] = at(view.ext.u0, view.ext.v0);
  const levels: { t: number; q: number; rank: number }[] = [];
  const dims: Record<DimAxis, { id: string; a: THREE.Vector3; b: THREE.Vector3; total: boolean }[]> = { h: [], v: [] };
  for (const d of picks) {
    if (d.view !== win) continue;
    const id = dimId(d);
    if (d.kind === 'level') {
      const p = find(d.a);
      if (!p || view.view === 'PLANTA') targets.lost.push(id);
      else levels.push({ t: v(p), q: u(p), rank: 0 });
      continue;
    }
    const t = d.axis === 'h' ? u : v;
    if (d.kind === 'total') {
      const sorted = keys.map((k) => k.p).sort((p, q) => t(p) - t(q));
      if (sorted.length > 1 && t(sorted[sorted.length - 1]) - t(sorted[0]) >= 0.5) dims[d.axis].push({ id, a: sorted[0], b: sorted[sorted.length - 1], total: true });
      else targets.lost.push(id);
      continue;
    }
    const [a, z] = [find(d.a), find(d.b)];
    if (!a || !z || Math.abs(t(a) - t(z)) < 0.5) targets.lost.push(id);
    else dims[d.axis].push(t(a) <= t(z) ? { id, a, b: z, total: false } : { id, a: z, b: a, total: false });
  }

  for (const axis of ['h', 'v'] as const) {
    const horizontal = axis === 'h';
    const t = horizontal ? u : v;
    const q = horizontal ? v : u;
    const along = (p: THREE.Vector3) => (horizontal ? at(t(p), 0)[0] : at(0, t(p))[1]);
    const items = dims[axis].map((d) => {
      const label = String(Math.round(t(d.b) - t(d.a)));
      const size = d.total ? 2.2 : 2;
      return { ...d, label, size, from: along(d.a), to: along(d.b), half: textWidth(label, size, d.total) / 2 + 0.7 };
    });
    const rows = packDims(items, PICK_ROWS[axis].length);
    const across = (row: number) => (horizontal ? y0 : x0) - PICK_ROWS[axis][row];
    const pt = (s: number, c: number): Pt => (horizontal ? [s, c] : [c, s]);
    const placed = items.filter((d) => {
      if (rows.get(d.id)! >= 0) return true;
      targets.crowded.push(d.id);
      return false;
    });
    for (const d of placed) {
      const row = rows.get(d.id)!;
      const c = across(row);
      for (const p of [d.a, d.b]) {
        const s = along(p);
        // La línea de referencia se corta donde van los números de las filas de adentro
        const gaps = placed
          .filter((x) => rows.get(x.id)! < row && Math.abs((x.from + x.to) / 2 - s) < x.half)
          .map((x) => across(rows.get(x.id)!))
          .sort((m, n) => n - m);
        let start = horizontal ? at(0, q(p))[1] : at(q(p), 0)[0];
        for (const g of gaps) {
          const [hi, lo] = horizontal ? [g + 3, g] : [g, g - 3];
          b.line(pt(s, start), pt(s, hi), 0.1, 'DIM', false, 'TEXT');
          start = lo;
        }
        b.line(pt(s, start), pt(s, c - 1), 0.1, 'DIM', false, 'TEXT');
      }
      const mid = (d.from + d.to) / 2;
      const [a, z] = [pt(d.from, c), pt(d.to, c)];
      drawDimLine(b, a, z, horizontal ? [0, 1] : [1, 0], d.total ? 0.2 : 0.16);
      b.keepTextOff(horizontal ? obb([mid, c], (d.to - d.from) / 2, 0.3) : obb([c, mid], 0.3, (d.to - d.from) / 2));
      const lift = 0.8;
      if (horizontal) b.text([mid, c + lift], d.label, d.size, 'DIM', { align: 'c', bold: d.total });
      else b.text([c - lift, mid], d.label, d.size, 'DIM', { align: 'c', bold: d.total, angle: 90 });
      const deep = lift + d.size * 0.36;
      b.reserve(horizontal ? obb([mid, c + deep], d.half - 0.3, d.size / 2) : obb([c - deep, mid], d.size / 2, d.half - 0.3));
      targets.drawn.push({ id: d.id, a, b: z });
    }
  }
  if (levels.length) {
    drawLevels(b, view, at, o, levels, true);
    const x1 = at(view.ext.u1, 0)[0];
    for (const d of picks) {
      const p = d.kind === 'level' && d.view === win ? find(d.a) : null;
      if (p) targets.drawn.push({ id: dimId(d), a: at(u(p), v(p)), b: [x1 + 5, at(0, v(p))[1]] });
    }
  }
}

/** Dónde pasan los cortes de las otras vistas */
function drawCutMarks(b: SheetBuilder, view: View, all: View[], at: Map2, o: OrthoOptions) {
  const { ext } = view;
  const lo = at(ext.u0, ext.v0);
  const hi = at(ext.u1, ext.v1);
  const mark = (letter: string, a: Pt, z: Pt, look: Pt) => {
    b.line(a, z, 0.3, 'FIELD', true);
    for (const p of [a, z]) {
      const tip: Pt = add(p, [look[0] * 3.2, look[1] * 3.2]);
      b.line(p, tip, 0.35, 'FIELD');
      const side: Pt = [look[1] * 0.8, look[0] * 0.8];
      const back: Pt = add(tip, [-look[0] * 1.6, -look[1] * 1.6]);
      b.poly([tip, add(back, side), add(back, [-side[0], -side[1]])], true, 0.1, 'FIELD', true);
      const c: Pt = add(p, [-look[0] * 2.6, -look[1] * 2.6]);
      b.text([c[0], c[1] - 1], letter, 2.8, 'FIELD', { align: 'c', bold: true });
      b.reserve(obb(c, 1.5, 1.6));
    }
  };
  const inU = (t: number) => t > ext.u0 && t < ext.u1;
  const inV = (t: number) => t > ext.v0 && t < ext.v1;
  for (const other of all) {
    const cut = o.cuts?.[other.view];
    if (cut === undefined || other.view === view.view) continue;
    const e = 3;
    if (other.view === 'PLANTA' && inV(cut)) mark(CUT.PLANTA, [lo[0] - e, at(0, cut)[1]], [hi[0] + e, at(0, cut)[1]], [0, -1]);
    if (other.view === 'ALZADO') {
      if (view.view === 'PLANTA' && inV(cut)) mark(CUT.ALZADO, [lo[0] - e, at(0, cut)[1]], [hi[0] + e, at(0, cut)[1]], [0, 1]);
      if (view.view === 'PERFIL' && inU(-cut)) mark(CUT.ALZADO, [at(-cut, 0)[0], lo[1] - e], [at(-cut, 0)[0], hi[1] + e], [-1, 0]);
    }
    if (other.view === 'PERFIL' && inU(cut)) mark(CUT.PERFIL, [at(cut, 0)[0], lo[1] - e], [at(cut, 0)[0], hi[1] + e], [1, 0]);
  }
}

/** A menos de esto de otro caño (mm de papel), un rótulo sin guía se lee como si fuera de ese caño */
const LABEL_CLEAR = 6;

/** Cuánto se aparta la punta de una guía del borde de lo que tapa a su caño (mm de papel) */
const EDGE = 0.6;

/** Tag de cada cuerpo que no es cañería: el de su equipo o el de la pieza de la maqueta */
const tagOf = (o: OrthoOptions) =>
  new Map<string, string>([...(o.equipment ?? []), ...(o.structures ?? []), ...(o.reference ?? [])].flatMap((x) => (x.tag ? [[x.id, x.tag] as const] : [])));

/** Lado de cada zona del índice de cuerpos que tapan, en mm de papel */
const COVER_CELL = 5;

/** Si en esta vista, a escala `k`, un punto de una línea o de un equipo queda tapado por una pieza de otra que está más adelante */
function coverTest(graph: PipingGraph, view: View, k: number, o: OrthoOptions): Covered {
  const known = view.cover.get(k);
  if (known) return known;
  const { u, v, near } = PROJ[view.view];
  const tags = tagOf(o);
  type Solid = { key: string; front: number; hull: Pt[]; box: [number, number, number, number] };
  const cells = new Map<number, Solid[]>();
  const cell = (x: number, y: number) => Math.floor(x / COVER_CELL) * 65536 + Math.floor(y / COVER_CELL);
  for (const body of view.bodies) {
    if (body.kind === 'civil') continue;
    const c = graph.components.get(body.id);
    const key = c ? lineName(graph, c) : tags.get(body.id) ?? '';
    for (const points of body.solids) {
      const hull = convexHull(points.map((p): Pt => [u(p) * k, v(p) * k]));
      // Los puntos encimados o en fila no tapan nada
      if (hull.length < 3) continue;
      const box: Solid['box'] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of hull) {
        box[0] = Math.min(box[0], x - EDGE);
        box[1] = Math.min(box[1], y - EDGE);
        box[2] = Math.max(box[2], x + EDGE);
        box[3] = Math.max(box[3], y + EDGE);
      }
      const solid: Solid = { key, front: points.reduce((m, p) => Math.max(m, near(p)), -Infinity), hull, box };
      for (let x = Math.floor(box[0] / COVER_CELL); x <= Math.floor(box[2] / COVER_CELL); x++) {
        for (let y = Math.floor(box[1] / COVER_CELL); y <= Math.floor(box[3] / COVER_CELL); y++) {
          const list = cells.get(x * 65536 + y);
          if (list) list.push(solid);
          else cells.set(x * 65536 + y, [solid]);
        }
      }
    }
  }
  for (const list of cells.values()) list.sort((p, q) => q.front - p.front);
  const test: Covered = (point, key) => {
    const [x, y] = [u(point) * k, v(point) * k];
    const d = near(point) + 1;
    for (const s of cells.get(cell(x, y)) ?? []) {
      if (s.front <= d) return false;
      if (s.key === key || x < s.box[0] || x > s.box[2] || y < s.box[1] || y > s.box[3]) continue;
      // Con un margen: un punto pegado al borde de lo que tapa no se distingue
      if (insideHull([x, y], s.hull) || insideHull([x - EDGE, y], s.hull) || insideHull([x + EDGE, y], s.hull) || insideHull([x, y - EDGE], s.hull) || insideHull([x, y + EDGE], s.hull)) return true;
    }
    return false;
  };
  view.cover.set(k, test);
  return test;
}

/** Partes de una pieza donde se prueba apoyar la guía de su nombre */
const MAX_PARTS = 80;
/** Lugar libre que se busca alrededor de esa punta (mm de papel) */
const ROOM = 6;

/** Punto a la vista de una pieza de la maqueta, el más cercano al que se prefiere; null = la tapan entera */
function visibleSpot(view: View, ids: ReadonlySet<string>, tag: string, P: (p: THREE.Vector3) => Pt, covered: Covered, want?: THREE.Vector3): Pt | null {
  const { near, eye } = PROJ[view.view];
  const parts = view.bodies.filter((x) => ids.has(x.id));
  if (!parts.length) return null;
  const spots = parts.flatMap((x) => x.solids).map((s) => {
    const mid = s.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(s.length);
    // Sobre la cara de adelante de la parte
    return { s, p: mid.clone().addScaledVector(eye, Math.max(...s.map(near)) - near(mid)), size: new THREE.Box3().setFromPoints(s).getSize(new THREE.Vector3()).length() };
  });
  const all = spots.map((s) => P(s.p));
  const lo: Pt = [all.reduce((m, p) => Math.min(m, p[0]), Infinity), all.reduce((m, p) => Math.min(m, p[1]), Infinity)];
  const hi: Pt = [all.reduce((m, p) => Math.max(m, p[0]), -Infinity), all.reduce((m, p) => Math.max(m, p[1]), -Infinity)];
  const c: Pt = want ? P(want) : [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
  // Con lugar alrededor: la punta de la guía pegada a otra pieza se lee como si señalara a esa
  const right = new THREE.Vector3().crossVectors(view.view === 'PLANTA' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1), eye);
  const up = new THREE.Vector3().crossVectors(eye, right);
  const unit = Math.hypot(...sub(P(right), P(new THREE.Vector3())));
  const crowd = (q: THREE.Vector3) => [right, up].flatMap((d) => [1, -1].map((s) => q.clone().addScaledVector(d, (s * ROOM) / unit))).filter((x) => covered(x, tag)).length;
  const score = (q: THREE.Vector3) => Math.hypot(...sub(P(q), c)) + crowd(q) * 25;
  const free = spots
    .sort((x, y) => y.size - x.size)
    .slice(0, MAX_PARTS)
    // En el medio o, si algo pasa por delante, a mitad de camino de alguna punta
    .flatMap(({ s, p }, i) => (i < 12 ? [p, ...(s.length > 24 ? s.filter((_, n) => n % Math.ceil(s.length / 24) === 0) : s).map((q) => q.clone().lerp(p, 0.5)).map((q) => q.addScaledVector(eye, near(p) - near(q)))] : [p]))
    .filter((q) => !covered(q, tag))
    .map((q) => ({ p: P(q), cost: score(q) }))
    .sort((x, y) => x.cost - y.cost);
  return free[0]?.p ?? null;
}

/** Líneas y equipos que en esta vista no se ven. Se mide a la escala que tendría sola en la hoja */
function findHidden(graph: PipingGraph, view: View, o: OrthoOptions) {
  const { width, height } = PAPER[o.paper ?? 'A3'];
  const { ext } = view;
  const k = 1 / pickScale(Math.max((ext.u1 - ext.u0) / (width - 60), (ext.v1 - ext.v0) / (height - 77), 1));
  const { u, v } = PROJ[view.view];
  const P = (p: THREE.Vector3): Pt => [u(p) * k, v(p) * k];
  const covered = coverTest(graph, view, k, o);
  view.names = new Set();
  for (const t of lineTags(graph, view.bodies, P, { covered })) {
    view.names.add(t.key);
    if (t.hidden) view.hidden.add(t.key);
  }
  for (const [tag, it] of referenceTags(o)) {
    const there = view.bodies.filter((x) => it.ids.has(x.id));
    if (!there.length) continue;
    view.names.add(tag);
    if (there[0].kind !== 'civil' && !visibleSpot(view, it.ids, tag, P, covered)) view.hidden.add(tag);
  }
}

/** Piezas de la maqueta con nombre: sus cuerpos y dónde se prefiere el rótulo */
function referenceTags(o: OrthoOptions): Map<string, { ids: Set<string>; spot?: THREE.Vector3 }> {
  const tags = new Map<string, { ids: Set<string>; spot?: THREE.Vector3 }>();
  for (const it of o.reference ?? []) {
    if (!it.tag) continue;
    const t = tags.get(it.tag) ?? { ids: new Set<string>() };
    t.ids.add(it.id);
    if (it.labelAt) t.spot = new THREE.Vector3(...it.labelAt);
    tags.set(it.tag, t);
  }
  return tags;
}

/** Número de cada línea sobre su tramo más largo y tag de cada equipo / estructura */
function drawViewLabels(
  b: SheetBuilder,
  graph: PipingGraph,
  view: View,
  P: (p: THREE.Vector3) => Pt,
  den: number,
  o: OrthoOptions,
  tagged: (text: string) => boolean
) {
  /** `others`: caños de otras líneas; si alguno queda cerca del rótulo, la guía dice a cuál señala */
  const label = (p: Pt, text: string, size: number, optional = false, others: [Pt, Pt][] = [], anchors: Pt[] = []) => {
    const hw = textWidth(text, size, true) / 2 + 0.6;
    const opts = { gaps: [2.2, 4, 6.5, 9.5, 13, 17, 22, 28, 35, 43], leaderFrom: 3.5, anchors, anchorsLast: true, lineOnText: 500 };
    const spot = optional ? b.placeIfFits(p, hw, size / 2 + 0.4, opts) : b.place(p, hw, size / 2 + 0.4, opts);
    if (!spot) {
      b.omitted.push(text);
      return;
    }
    const { c, edge, from } = spot;
    const around = obb(c, hw + LABEL_CLEAR, size / 2 + LABEL_CLEAR);
    if (spot.leader || others.some(([a, z]) => segmentHitsObb(a, z, around))) {
      b.line(edge, from, 0.14, 'TEXT');
      b.circle(from, 0.4, 0.1, 'TEXT', true);
      // Un rótulo encima de una guía se lee tachado
      b.keepTextOff(obb([(edge[0] + from[0]) / 2, (edge[1] + from[1]) / 2], Math.hypot(edge[0] - from[0], edge[1] - from[1]) / 2, 0.1, Math.atan2(edge[1] - from[1], edge[0] - from[0])));
    }
    b.text([c[0], c[1] - size * 0.36], text, size, 'TEXT', { align: 'c', bold: true });
    // El nombre de un equipo cuenta doble: antes de tacharlo con la guía de una línea, esa línea no se rotula
    if (!optional) b.reserve(obb(c, hw, size / 2 + 0.4));
  };

  for (const e of o.equipment ?? []) {
    const parts = view.bodies.filter((x) => x.id === e.id);
    if (!parts.length) continue;
    const pts = parts.flatMap((x) => x.solids.flat()).map(P);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const c: Pt = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const { near } = PROJ[view.view];
    const front = Math.max(...parts.flatMap((x) => x.solids.flat()).map(near));
    const hidden = view.bodies.some(
      (x) =>
        x.kind === 'equipment' &&
        x.id !== e.id &&
        Math.max(...x.solids.flat().map(near)) > front &&
        x.solids.some((s) => insideHull(c, convexHull(s.map(P))))
    );
    if (!hidden) label(c, e.tag, 2.6);
  }

  const covered = coverTest(graph, view, 1 / den, o);
  for (const [tag, { ids, spot }] of referenceTags(o)) {
    const parts = view.bodies.filter((x) => ids.has(x.id));
    if (!parts.length || view.hidden.has(tag)) continue;
    const pts = parts.flatMap((x) => x.solids.flat()).map(P);
    // Una bomba trae miles de puntos: con Math.min(...puntos) el teléfono se puede quedar sin pila
    const lo = pts.reduce<Pt>((m, p) => [Math.min(m[0], p[0]), Math.min(m[1], p[1])], [Infinity, Infinity]);
    const hi = pts.reduce<Pt>((m, p) => [Math.max(m[0], p[0]), Math.max(m[1], p[1])], [-Infinity, -Infinity]);
    const own = spot && P(spot);
    const inside = own && own[0] >= lo[0] && own[0] <= hi[0] && own[1] >= lo[1] - 0.1 && own[1] <= hi[1] + 0.1;
    const mid: Pt = inside ? own : [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
    label((parts[0].kind !== 'civil' && visibleSpot(view, ids, tag, P, covered, spot)) || mid, tag, 2.6);
  }

  for (const st of o.structures ?? []) {
    if (!st.visible) continue;
    const parts = view.bodies.filter((x) => x.id === st.id);
    if (!parts.length) continue;
    const pts = parts.flatMap((x) => x.solids.flat()).map(P);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const c: Pt = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const { near } = PROJ[view.view];
    const front = Math.max(...parts.flatMap((x) => x.solids.flat()).map(near));
    const hidden = view.bodies.some(
      (x) =>
        x.kind === 'equipment' &&
        Math.max(...x.solids.flat().map(near)) > front &&
        x.solids.some((s) => insideHull(c, convexHull(s.map(P))))
    );
    if (!hidden) label(c, st.tag, 2.0);
  }

  const trialNames = new Set([...graph.components.values()].filter((c) => o.trial?.has(c.id)).map((c) => lineName(graph, c)));
  const pipes = view.bodies.flatMap((x) => {
    const c = x.axis && graph.components.get(x.id);
    return c ? [{ key: lineName(graph, c), seg: [P(x.axis!.a), P(x.axis!.b)] as [Pt, Pt] }] : [];
  });
  if (o.showLineLabels !== false) for (const { key, text, at, anchors } of lineTags(graph, view.bodies, P, { showBop: o.showBop, covered })) {
    if (view.hidden.has(key) || !tagged(key)) continue;
    label(at, trialNames.has(key) ? `${text} (simulado)` : text, 2.2, true, pipes.filter((x) => x.key !== key).map((x) => x.seg), anchors);
  }

  // Marca de cada soporte; si en esta vista no hay lugar, sus coordenadas están en la tabla
  const marks = supportLabels(graph);
  const size = 1.8;
  for (const m of viewSupports(graph, view)) {
    const text = marks.get(m);
    if (!text) continue;
    const p = P(m.position);
    const spot = b.placeIfFits(p, textWidth(text, size, true) / 2 + 0.4, size / 2 + 0.3, { gaps: [2.4, 3.5, 5, 7, 10, 14], leaderFrom: 3, prefer: [-60, -120, 60, 120] });
    if (!spot) continue;
    if (spot.leader) b.line(spot.edge, p, 0.12, 'SUPPORT');
    b.text([spot.c[0], spot.c[1] - size * 0.36], text, size, 'SUPPORT', { align: 'c', bold: true });
  }
}

// ---------------------------------------------------------------------------------------------

/** Norte de la planta: siempre hacia arriba */
function drawPlanNorth(b: SheetBuilder, c: Pt) {
  b.circle(c, 5, 0.25, 'TEXT');
  b.poly([[c[0], c[1] + 7], [c[0] + 2, c[1] - 2.5], [c[0], c[1] - 1]], true, 0.2, 'TEXT', true);
  b.poly([[c[0], c[1] + 7], [c[0] - 2, c[1] - 2.5], [c[0], c[1] - 1]], true, 0.2, 'TEXT');
  b.text([c[0], c[1] + 8], 'N', 3, 'TEXT', { align: 'c', bold: true });
  b.reserve(obb([c[0], c[1] + 2], 6, 9.5));
}

/** Símbolo normalizado del primer diedro: tronco de cono y su vista desde la izquierda */
function drawFirstAngle(b: SheetBuilder, [x, y]: Pt) {
  b.poly([[x, y - 1.0], [x + 5.2, y - 2.0], [x + 5.2, y + 2.0], [x, y + 1.0]], true, 0.2, 'TEXT');
  b.circle([x + 10.6, y], 2.0, 0.2, 'TEXT');
  b.circle([x + 10.6, y], 1.0, 0.2, 'TEXT');
  b.line([x - 1, y], [x + 13.6, y], 0.1, 'TEXT');
  b.line([x + 10.6, y - 2.8], [x + 10.6, y + 2.8], 0.1, 'TEXT');
}
