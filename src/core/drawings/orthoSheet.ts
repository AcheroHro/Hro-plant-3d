import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import { EquipmentRecord } from '../equipment/equipmentCatalog';
import { STRUCTURE_PRESETS, StructuralElement } from '../structure/structureCatalog';
import { drawDimLine } from './isoDimensions';
import { lineTags } from './orthoLabels';
import { fmtNd, table, titleBlock } from './isoTables';
import { Body, ClipBox, elbowVertex, equipmentBodies, pipingBodies, ring, structureBodies } from './orthoSolids';
import { add, obb } from './paperGeometry';
import { IsoTheme, Layer, PAPER, PaperSize, Pt, Sheet, fitText, textWidth } from './sheet';
import { DrawArea, SheetBuilder } from './sheetBuilder';

/**
 * Planos ortogonales a escala: planta, alzado y perfil con la disposición ISO-E (primer diedro):
 * la planta va debajo del alzado, y el perfil visto desde la izquierda va a la derecha.
 */

export type OrthoView = 'PLANTA' | 'ALZADO' | 'PERFIL';
export type OrthoPipeStyle = 'double' | 'single' | 'mixed';

export interface OrthoOptions {
  project?: string;
  revision?: string;
  drawnBy?: string;
  date?: string;
  paper?: PaperSize;
  theme?: IsoTheme;
  insulationMm?: number;
  /** Piezas a dibujar (null o sin definir = todas) */
  ids?: ReadonlySet<string> | null;
  equipment?: EquipmentRecord[];
  structures?: StructuralElement[];
  /** Una hoja por vista, más grande, en vez de las tres juntas */
  separate?: boolean;
  views?: OrthoView[];
  /** Caja de corte del visor */
  box?: ClipBox | null;
  /** Corte de cada vista: planta por debajo de un nivel, alzado al norte de N, perfil al este de E */
  cuts?: { PLANTA?: number; ALZADO?: number; PERFIL?: number };
  /** Representación de cañerías: doble línea (por defecto), unifilar o mixta (≤ 2" unifilar) */
  pipeStyle?: OrthoPipeStyle;
  /** Mostrar elevaciones BOP EL. (fondo de caño) en tramos horizontales */
  showBop?: boolean;
  /** Denominador de escala fija (ej. 50 para 1:50); si no entra en el papel, cae a escala automática */
  fixedScale?: number | null;
  /** Nombre personalizado de la vista guardada para el rótulo */
  viewName?: string;
}

const MARGIN = 9;
const ALL: OrthoView[] = ['ALZADO', 'PERFIL', 'PLANTA'];
const TITLE: Record<OrthoView, string> = { PLANTA: 'PLANTA', ALZADO: 'ALZADO (desde el Sur)', PERFIL: 'PERFIL (desde el Oeste)' };
/** Letra del corte de cada vista */
const CUT: Record<OrthoView, string> = { PLANTA: 'A', ALZADO: 'B', PERFIL: 'C' };

/** Horizontal y vertical en el papel, y cuán cerca del que mira */
const PROJ: Record<OrthoView, { u: (v: THREE.Vector3) => number; v: (v: THREE.Vector3) => number; near: (v: THREE.Vector3) => number; eye: THREE.Vector3 }> = {
  PLANTA: { u: (p) => p.x, v: (p) => p.y, near: (p) => p.z, eye: new THREE.Vector3(0, 0, 1) },
  ALZADO: { u: (p) => p.x, v: (p) => p.z, near: (p) => -p.y, eye: new THREE.Vector3(0, -1, 0) },
  PERFIL: { u: (p) => -p.y, v: (p) => p.z, near: (p) => -p.x, eye: new THREE.Vector3(-1, 0, 0) }
};

/** Escalas normalizadas */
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
}

function extents(view: OrthoView, bodies: Body[]): Rect {
  const { u, v } = PROJ[view];
  const r: Rect = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
  for (const b of bodies)
    for (const s of b.solids)
      for (const p of s) {
        r.u0 = Math.min(r.u0, u(p));
        r.u1 = Math.max(r.u1, u(p));
        r.v0 = Math.min(r.v0, v(p));
        r.v1 = Math.max(r.v1, v(p));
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

function collect(graph: PipingGraph, view: OrthoView, o: OrthoOptions): View {
  const box = clipFor(view, o);
  const bodies = pipingBodies(graph, o.ids ?? null, box);
  for (const eq of o.equipment ?? []) {
    if (!eq.visible) continue;
    // Los equipos no se cortan: cada parte se dibuja si alguna punta está del lado que se ve
    bodies.push(...equipmentBodies(eq).filter((b) => !box || touches(b, box)));
  }
  for (const st of o.structures ?? []) {
    if (!st.visible) continue;
    bodies.push(...structureBodies(st).filter((b) => !box || touches(b, box)));
  }
  return { view, bodies, ext: extents(view, bodies) };
}

function touches(b: Body, box: ClipBox): boolean {
  const bb = new THREE.Box3().setFromPoints(b.solids.flat());
  return [0, 1, 2].every((i) => bb.max.getComponent(i) >= box.min[i] && bb.min.getComponent(i) <= box.max[i]);
}

export function buildOrthoSheets(graph: PipingGraph, options: OrthoOptions = {}): Sheet[] {
  const wanted = ALL.filter((v) => (options.views ?? ALL).includes(v));
  const views = wanted.map((v) => collect(graph, v, options)).filter((v) => v.bodies.length);
  if (!views.length) return [];
  const groups = options.separate ? views.map((v) => [v]) : [views];
  const sheets = groups.map((g) => buildSheet(graph, g, views, options));
  sheets.forEach((s, i) => {
    for (const p of s.prims) if (p.k === 'text' && p.s === '#HOJA#') p.s = `${i + 1} / ${sheets.length}`;
  });
  return sheets;
}

/** Lugar para cotas, niveles y título alrededor de cada vista (mm de papel) */
const PAD = { left: 19, right: 21, bottom: 19, top: 10 };

function buildSheet(graph: PipingGraph, views: View[], all: View[], o: OrthoOptions): Sheet {
  const paper = PAPER[o.paper ?? 'A3'];
  const small = o.paper === 'A4';
  const rightW = small ? 78 : 110;
  const W = paper.width;
  const H = paper.height;
  const area: DrawArea = { x0: MARGIN + 2, y0: MARGIN + 2, x1: W - MARGIN - rightW - 2, y1: H - MARGIN - 2 };
  const b = new SheetBuilder(W, H, area);
  b.rect(MARGIN - 1.5, MARGIN - 1.5, W - 2 * MARGIN + 3, H - 2 * MARGIN + 3, 0.2, 'FRAME');
  b.rect(MARGIN, MARGIN, W - 2 * MARGIN, H - 2 * MARGIN, 0.55, 'FRAME');
  b.line([W - MARGIN - rightW, MARGIN], [W - MARGIN - rightW, H - MARGIN], 0.4, 'FRAME');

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
  const freeW = area.x1 - area.x0 - cols * (PAD.left + PAD.right);
  const freeH = area.y1 - area.y0 - rows * (PAD.bottom + PAD.top);
  const autoDen = pickScale(Math.max((size(colA) + size(colB)) / freeW, (size(rowA) + size(rowB)) / freeH, 1));
  const fixedValid =
    o.fixedScale && o.fixedScale > 0
      ? (size(colA) + size(colB)) / o.fixedScale <= freeW && (size(rowA) + size(rowB)) / o.fixedScale <= freeH
      : false;
  const den = fixedValid ? Math.max(1, Math.round(o.fixedScale!)) : autoDen;
  const k = 1 / den;

  // Lo que sobra se reparte entre las vistas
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

  // Cada línea se rotula una sola vez por hoja: en la vista donde se la ve más larga
  const owner = new Map<string, { view: OrthoView; len: number }>();
  for (const v of views) {
    const at = mapOf(v);
    const { u, v: w } = PROJ[v.view];
    for (const t of lineTags(graph, v.bodies, (p) => at(u(p), w(p)), { showBop: o.showBop })) {
      const cur = owner.get(t.key);
      if (!cur || t.len > cur.len + 0.5) owner.set(t.key, { view: v.view, len: t.len });
    }
  }
  for (const v of views) drawView(b, graph, v, mapOf(v), o, all, (key) => owner.get(key)?.view === v.view);
  if (plan) drawPlanNorth(b, [area.x1 - 9, area.y0 + 12]);

  // Columna derecha
  const tx = W - MARGIN - rightW;
  const tbH = small ? 44 : 50;
  const cutNotes = views
    .filter((v) => o.cuts?.[v.view] !== undefined)
    .map((v) => {
      const n = Math.round(o.cuts![v.view]!);
      const what = v.view === 'PLANTA' ? `lo que está debajo de EL ${n}` : v.view === 'ALZADO' ? `lo que está al Norte de N ${n}` : `lo que está al Este de E ${n}`;
      return `Corte ${CUT[v.view]}-${CUT[v.view]}: se ve ${what}.`;
    });
  const notes = [
    ...cutNotes,
    ...(o.box ? ['Recortado con la caja de corte del visor.'] : []),
    ...(cutNotes.length || o.box ? ['Los equipos y accesorios no se cortan: se dibujan enteros.'] : []),
    ...(o.pipeStyle === 'single'
      ? ['Representación unifilar al eje de cañería.']
      : o.pipeStyle === 'mixed'
        ? ['Representación mixta: ≤2" unifilar, >2" doble línea.']
        : []),
    o.showBop ? 'Cotas en mm. Elevaciones BOP EL. a fondo de caño; cotas entre ejes.' : 'Cotas en mm. Niveles y cotas al eje de la cañería.',
    'Vistas en primer diedro (ISO-E).'
  ];
  const notesFloorY = MARGIN + tbH + 2.6 + notes.length * 3 + 2;

  let y = H - MARGIN;
  const shown = new Set(views.flatMap((v) => v.bodies.map((x) => x.id)));
  const lines = new Map<string, { nd: Set<number>; n: number }>();
  for (const c of graph.components.values()) {
    if (!shown.has(c.id)) continue;
    const id = c.parameters.lineNumber || graph.activeLineNumber || '—';
    const l = lines.get(id) ?? { nd: new Set<number>(), n: 0 };
    l.nd.add(c.parameters.nominalDiameter);
    l.n++;
    lines.set(id, l);
  }
  y = table(
    b,
    tx,
    y,
    rightW,
    'LÍNEAS',
    [
      { h: 'Línea', w: rightW - 48, align: 'l' },
      { h: 'ND', w: 33, align: 'l' },
      { h: 'Piezas', w: 15, align: 'r' }
    ],
    [...lines].sort((p, q) => p[0].localeCompare(q[0], 'es', { numeric: true })).map(([id, l]) => [id, [...l.nd].sort((p, q) => q - p).map(fmtNd).join(', '), String(l.n)]),
    small ? 8 : 16
  );
  const eqs = (o.equipment ?? []).filter((e) => e.visible && shown.has(e.id));
  if (eqs.length && y - notesFloorY > 20) {
    const cw = (rightW - 24) / 3;
    const maxEq = Math.max(1, Math.min(small ? 6 : 12, Math.floor((y - 1.8 - notesFloorY) / 3.9) - 3));
    y = table(
      b,
      tx,
      y - 1.8,
      rightW,
      'EQUIPOS',
      [
        { h: 'Tag', w: 24, align: 'l' },
        { h: 'E', w: cw, align: 'r' },
        { h: 'N', w: cw, align: 'r' },
        { h: 'EL', w: cw, align: 'r' }
      ],
      eqs.map((e) => [e.tag, ...e.position.map((n) => String(Math.round(n)))]),
      maxEq
    );
  }
  const sts = (o.structures ?? []).filter((s) => s.visible && shown.has(s.id));
  if (sts.length && y - notesFloorY > 18) {
    const maxSt = Math.max(1, Math.min(small ? 5 : 10, Math.floor((y - 1.8 - notesFloorY) / 3.9) - 3));
    y = table(
      b,
      tx,
      y - 1.8,
      rightW,
      'ESTRUCTURAS',
      [
        { h: 'Tag', w: 24, align: 'l' },
        { h: 'Tipo', w: rightW - 48, align: 'l' },
        { h: 'EL', w: 24, align: 'r' }
      ],
      sts.map((s) => [s.tag, STRUCTURE_PRESETS[s.kind].label, String(Math.round(s.position[2]))]),
      maxSt
    );
  }
  notes.forEach((n, i) => b.text([tx + 1.8, MARGIN + tbH + 2.6 + (notes.length - 1 - i) * 3], fitText(n, 1.8, rightW - 24), 1.8, 'TEXT'));
  drawFirstAngle(b, [tx + rightW - 19, MARGIN + tbH + 5.5]);
  const title = o.viewName?.trim() || (views.length === 1 ? viewTitle(views[0].view, o) : 'PLANTA Y VISTAS');
  titleBlock(b, tx, MARGIN, rightW, tbH, graph, null, title, o, `1:${den}`);

  return { name: views.length === 1 ? TITLE[views[0].view].split(' ')[0].replace(/^(.)(.*)$/, (_, p: string, q: string) => p + q.toLowerCase()) : 'Vistas', width: W, height: H, prims: b.prims, theme: o.theme ?? 'plant3d' };
}

const viewTitle = (v: OrthoView, o: OrthoOptions) => (o.cuts?.[v] !== undefined ? `${TITLE[v]} · CORTE ${CUT[v]}-${CUT[v]}` : TITLE[v]);

// ---------------------------------------------------------------------------------------------
// Una vista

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
  h.length > 2 && h.every((a, i) => {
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

function drawView(b: SheetBuilder, graph: PipingGraph, view: View, at: Map2, o: OrthoOptions, all: View[], tagged: (key: string) => boolean) {
  const { u, v, near, eye } = PROJ[view.view];
  const { ext } = view;
  const P = (p: THREE.Vector3): Pt => at(u(p), v(p));
  const corner0 = at(ext.u0, ext.v0);
  const corner1 = at(ext.u1, ext.v1);

  // Las cotas van primero: las piezas tapan las líneas de referencia que pasan por detrás
  drawViewDimensions(b, graph, view, at, o);

  // De atrás para adelante. La pieza se ordena por su parte más cercana al que mira
  const order = view.bodies
    .map((body) => ({ body, d: Math.max(...body.solids.flat().map(near)) }))
    .sort((x, y) => x.d - y.d);
  for (const { body } of order) {
    const layer: Layer = body.kind === 'pipe' ? 'PIPE' : body.kind === 'fitting' ? 'SYMBOL' : 'SUPPORT';
    const w = body.kind === 'pipe' ? 0.3 : body.kind === 'fitting' ? 0.26 : 0.22;

    if (useSingleLine(body, o.pipeStyle) && body.singleLine?.length) {
      const lines2d = body.singleLine.map((pts) => pts.map(P));
      for (const pts of lines2d) {
        for (let i = 1; i < pts.length; i++) drawMaskStrip(b, pts[i - 1], pts[i], 0.45);
      }
      for (const pts of lines2d) {
        if (pts.length >= 2) b.poly(pts, false, body.kind === 'pipe' ? 0.48 : 0.42, layer);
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
            b.line([mid[0] + nx, mid[1] + ny], [mid[0] - nx, mid[1] - ny], 0.4, 'SYMBOL');
          } else if (body.compType === 'VALVE' && segLen >= 2.2) {
            const hl = Math.min(1.6, segLen * 0.42);
            const a1: Pt = [mid[0] - dx * hl, mid[1] - dy * hl];
            const z1: Pt = [mid[0] + dx * hl, mid[1] + dy * hl];
            b.poly([[a1[0] + nx, a1[1] + ny], [a1[0] - nx, a1[1] - ny], mid], true, 0.25, 'SYMBOL', false);
            b.poly([[z1[0] + nx, z1[1] + ny], [z1[0] - nx, z1[1] - ny], mid], true, 0.25, 'SYMBOL', false);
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

    const hulls = body.solids.map((s) => convexHull(s.map(P)));
    // Contorno de la unión: primero todos con borde, después todos en blanco por encima
    for (const h of hulls) b.poly(h, true, w * 2, layer, true);
    for (const h of hulls) b.poly(h, true, 0, 'MASK', true);
    if (body.axis) {
      const { a, b: z, r, cutA, cutB } = body.axis;
      const dir = z.clone().sub(a).normalize();
      const facing = dir.dot(eye);
      const cutEnd = facing > 0.5 && cutB ? z : facing < -0.5 && cutA ? a : null;
      if (cutEnd) {
        // Caño cortado de punta: círculo rayado
        const h = convexHull(ring(cutEnd, dir, r).map(P));
        hatch(b, h);
        b.poly(h, true, w * 1.6, layer);
      } else if (Math.abs(facing) < 0.9 && Math.hypot(...diff(at(0, 0), at(2 * r, 0))) > 2.2) {
        axisLine(b, P(a), P(z));
      }
    }
  }

  drawCutMarks(b, view, all, at, o);

  for (const m of graph.liveSupports()) {
    const host = graph.supportHost(m);
    if (!host || !view.bodies.some((x) => x.id === host.id)) continue;
    const [x, y] = P(m.position);
    if (x < corner0[0] - 0.1 || x > corner1[0] + 0.1 || y < corner0[1] - 0.1 || y > corner1[1] + 0.1) continue;
    b.poly([[x, y], [x + 1.1, y - 1.9], [x - 1.1, y - 1.9]], true, 0.25, 'SUPPORT', true);
  }

  // Título debajo de las cotas
  const label = viewTitle(view.view, o);
  const tw = textWidth(label, 2.9, true);
  const cx = (corner0[0] + corner1[0]) / 2;
  const ty = corner1[1] + 5.5;
  b.text([cx, ty], label, 2.9, 'TEXT', { align: 'c', bold: true });
  b.line([cx - tw / 2, ty - 1.2], [cx + tw / 2, ty - 1.2], 0.35, 'TEXT');
  b.reserve(obb([cx, ty + 0.8], tw / 2 + 1, 2.4));

  drawViewLabels(b, graph, view, P, o, tagged);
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
  /** 0 = lo primero que se acota */
  rank: number;
}

/** Puntos que se acotan: equipos, cambios de dirección, derivaciones y puntas de línea */
function keyPoints(graph: PipingGraph, view: View, equipment: EquipmentRecord[]): KeyPoint[] {
  const ids = new Set(view.bodies.map((x) => x.id));
  const out: KeyPoint[] = [];
  for (const e of equipment) if (ids.has(e.id)) out.push({ p: new THREE.Vector3(...e.position), rank: 0 });
  for (const c of graph.components.values()) {
    if (!ids.has(c.id)) continue;
    if (c.type === 'ELBOW' && c.ports.length >= 2) out.push({ p: elbowVertex(c), rank: 1 });
    else if ((c.type === 'TEE' || c.type === 'CROSS') && c.ports.length >= 2) out.push({ p: c.ports[0].position.clone().lerp(c.ports[1].position, 0.5), rank: 2 });
    else if (c.type === 'OLET' && c.centerline.length) out.push({ p: c.centerline[0], rank: 3 });
    for (const q of c.ports) if (!q.connectedJointId) out.push({ p: q.position, rank: 2 });
  }
  return out;
}

/** Deja los puntos que entran con `gap` de separación, los importantes primero; las puntas siempre */
function thin(points: { t: number; q: number; rank: number }[], gap: number): { t: number; q: number }[] {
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
  for (const x of all.slice(1, -1).sort((a, b) => a.rank - b.rank)) if (kept.every((o) => Math.abs(o.t - x.t) >= gap)) kept.push(x);
  return kept.sort((a, b) => a.t - b.t);
}

function drawViewDimensions(b: SheetBuilder, graph: PipingGraph, view: View, at: Map2, o: OrthoOptions) {
  const { u, v } = PROJ[view.view];
  const keys = keyPoints(graph, view, o.equipment ?? []);
  if (!keys.length) return;
  const { ext } = view;
  const mm = 1 / Math.hypot(...diff(at(0, 0), at(1, 0)));
  const [x0, y0] = at(ext.u0, ext.v0);
  const [x1] = at(ext.u1, ext.v1);
  const gap = 8.5 * mm;

  const chain = (list: { t: number; q: number }[], horizontal: boolean) => {
    if (list.length < 2) return;
    const base = horizontal ? y0 : x0;
    const line1 = base - 6;
    const line2 = base - 12;
    const pt = (t: number, across: number): Pt => (horizontal ? [at(t, 0)[0], across] : [across, at(0, t)[1]]);
    const total = list.length > 2;
    list.forEach((x, i) => {
      const from = horizontal ? at(0, x.q)[1] : at(x.q, 0)[0];
      const far = total && (i === 0 || i === list.length - 1) ? line2 : line1;
      b.line(pt(x.t, from), pt(x.t, far - 1), 0.1, 'DIM');
    });
    const put = (a: number, z: number, across: number, bold: boolean) => {
      drawDimLine(b, pt(a, across), pt(z, across), horizontal ? [0, 1] : [1, 0], bold ? 0.2 : 0.16);
      const label = String(Math.round(Math.abs(z - a)));
      // En una cota muy corta las marcas oblicuas ocupan el lugar del número: se escribe más afuera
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
    if (total) put(list[0].t, list[list.length - 1].t, line2, true);
  };

  const hor = thin(keys.map((x) => ({ t: u(x.p), q: v(x.p), rank: x.rank })), gap);
  chain(hor, true);
  // Coordenada del primer punto, para ubicar el conjunto en la planta
  if (hor.length) {
    const first = hor[0].t;
    const text = view.view === 'PERFIL' ? `N ${Math.round(-first)}` : `E ${Math.round(first)}`;
    const p: Pt = [at(first, 0)[0] + 0.8, y0 - 16.2];
    b.text(p, text, 1.8, 'TEXT');
    b.reserve(obb([p[0] + textWidth(text, 1.8) / 2, p[1] + 0.6], textWidth(text, 1.8) / 2 + 0.3, 1.1));
  }
  const vertical = keys.map((x) => ({ t: v(x.p), q: u(x.p), rank: x.rank }));
  const ver = thin(vertical, gap);
  chain(ver, false);

  if (view.view === 'PLANTA') {
    const p: Pt = [x0 - 14.5, at(0, ver[0].t)[1] + 0.8];
    const text = `N ${Math.round(ver[0].t)}`;
    b.text(p, text, 1.8, 'TEXT', { angle: 90 });
    return;
  }
  // Niveles a la derecha del alzado y del perfil
  // Dos niveles casi iguales (una excéntrica): el de arriba se escribe más alto, con la línea quebrada
  const horizRuns = o.showBop
    ? view.bodies
        .filter((body) => body.kind === 'pipe' && body.axis && Math.abs(body.axis.a.z - body.axis.b.z) < 2)
        .map((body) => ({
          clZ: (body.axis!.a.z + body.axis!.b.z) / 2,
          r: body.axis!.r
        }))
    : [];
  let lastY = -Infinity;
  for (const lv of thin(vertical.map((x) => ({ ...x, q: -x.q })), 4.2 * mm)) {
    const matchRun = horizRuns.find((run) => Math.abs(run.clZ - lv.t) < 2);
    const levelZ = matchRun ? Math.round(matchRun.clZ - matchRun.r) : lv.t;
    const real = at(0, levelZ)[1];
    const y = Math.max(real, lastY + 3.2);
    lastY = y;
    const x = x1 + 5;
    b.poly(y === real ? [[at(-lv.q, 0)[0], y], [x, y]] : [[at(-lv.q, 0)[0], real], [x1 + 1.5, real], [x1 + 3, y], [x, y]], false, 0.1, 'DIM');
    b.poly([[x, y], [x + 1, y + 1.5], [x - 1, y + 1.5]], true, 0.15, 'DIM', false);
    const text = matchRun ? `BOP EL. ${levelZ >= 0 ? '+' : ''}${levelZ}` : `EL ${lv.t >= 0 ? '+' : ''}${Math.round(lv.t)}`;
    const sz = matchRun ? 1.75 : 1.9;
    b.text([x + 1.8, y + 0.3], text, sz, 'TEXT');
    b.reserve(obb([x + 1.8 + textWidth(text, sz) / 2, y + 1], textWidth(text, sz) / 2 + 0.3, 1.1));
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

/** Número de cada línea sobre su tramo más largo y tag de cada equipo */
function drawViewLabels(b: SheetBuilder, graph: PipingGraph, view: View, P: (p: THREE.Vector3) => Pt, o: OrthoOptions, tagged: (text: string) => boolean) {
  const label = (p: Pt, text: string, size: number) => {
    const hw = textWidth(text, size, true) / 2 + 0.6;
    const { c, edge, leader } = b.place(p, hw, size / 2 + 0.4, { gaps: [2.2, 4, 6.5, 9.5, 13, 17, 22, 28], leaderFrom: 3.5 });
    if (leader) {
      b.line(edge, p, 0.14, 'TEXT');
      b.circle(p, 0.4, 0.1, 'TEXT', true);
    }
    b.text([c[0], c[1] - size * 0.36], text, size, 'TEXT', { align: 'c', bold: true });
  };
  for (const e of o.equipment ?? []) {
    const parts = view.bodies.filter((x) => x.id === e.id);
    if (!parts.length) continue;
    const pts = parts.flatMap((x) => x.solids.flat()).map(P);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const c: Pt = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    // Tapado por otro equipo: rotularlo acá haría creer que el de adelante es este
    const { near } = PROJ[view.view];
    const front = Math.max(...parts.flatMap((x) => x.solids.flat()).map(near));
    const hidden = view.bodies.some(
      (x) => x.kind === 'equipment' && x.id !== e.id && Math.max(...x.solids.flat().map(near)) > front && x.solids.some((s) => insideHull(c, convexHull(s.map(P))))
    );
    if (!hidden) label(c, e.tag, 2.6);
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
      (x) => x.kind === 'equipment' && Math.max(...x.solids.flat().map(near)) > front && x.solids.some((s) => insideHull(c, convexHull(s.map(P))))
    );
    if (!hidden) label(c, st.tag, 2.0);
  }
  for (const { key, text, at } of lineTags(graph, view.bodies, P, { showBop: o.showBop })) if (tagged(key)) label(at, text, 2.2);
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
  b.poly([[x, y - 1.2], [x + 6, y - 2.4], [x + 6, y + 2.4], [x, y + 1.2]], true, 0.22, 'TEXT');
  b.circle([x + 12, y], 2.4, 0.22, 'TEXT');
  b.circle([x + 12, y], 1.2, 0.22, 'TEXT');
  b.line([x - 1, y], [x + 15.4, y], 0.1, 'TEXT');
  b.line([x + 12, y - 3.2], [x + 12, y + 3.2], 0.1, 'TEXT');
}
