import { pdfSafeText, winAnsiCode } from './pdfWriter';
import { Layer, Pt, Sheet } from './sheet';

export interface DxfWriterOptions {
  /** Separación horizontal entre hojas en mm (por defecto 30) */
  sheetGapMm?: number;
}

const DXF_LAYERS: Array<{ name: Exclude<Layer, 'MASK'>; color: number }> = [
  { name: 'FRAME', color: 5 },
  { name: 'PIPE', color: 1 },
  { name: 'SYMBOL', color: 1 },
  { name: 'DIM', color: 3 },
  { name: 'TEXT', color: 7 },
  { name: 'WELD', color: 2 },
  { name: 'FIELD', color: 6 },
  { name: 'SUPPORT', color: 4 },
  { name: 'SIMULADO', color: 6 },
  { name: 'CIVIL', color: 8 },
  { name: 'HATCH', color: 8 },
  { name: 'TABLE', color: 5 },
  { name: 'TABLE_TEXT', color: 4 },
  { name: 'FADED', color: 9 },
  { name: 'REVISION', color: 6 }
];

const MODEL_LAYERS = new Set<Layer>(['PIPE', 'SYMBOL', 'SUPPORT', 'SIMULADO', 'CIVIL', 'HATCH', 'FADED', 'WELD']);
const MASK_EDGE_EPS = 0.015;

interface MaskPoly {
  idx: number;
  pts: Pt[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const n = (v: number) => v.toFixed(3);

function pointToSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function pointInPolygon(px: number, py: number, pts: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-18) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function isStrictlyInsideMask(px: number, py: number, pts: Pt[]): boolean {
  if (!pointInPolygon(px, py, pts)) return false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    if (pointToSegmentDist(px, py, pts[j][0], pts[j][1], pts[i][0], pts[i][1]) <= MASK_EDGE_EPS) {
      return false;
    }
  }
  return true;
}

function segmentIntersectionT(a: Pt, b: Pt, c: Pt, d: Pt): number | null {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-10) return null;
  const qpx = c[0] - a[0];
  const qpy = c[1] - a[1];
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) return t;
  return null;
}

function aabbOverlap(a: Pt, b: Pt, mask: MaskPoly): boolean {
  const minX = Math.min(a[0], b[0]);
  const maxX = Math.max(a[0], b[0]);
  const minY = Math.min(a[1], b[1]);
  const maxY = Math.max(a[1], b[1]);
  return maxX >= mask.minX && minX <= mask.maxX && maxY >= mask.minY && minY <= mask.maxY;
}

function clipSegmentAgainstMask(a: Pt, b: Pt, mask: MaskPoly): { segs: [Pt, Pt][]; clipped: boolean } {
  if (!aabbOverlap(a, b, mask)) return { segs: [[a, b]], clipped: false };
  const pts = mask.pts;
  const ts: number[] = [0, 1];
  for (let i = 0; i < pts.length; i++) {
    const t = segmentIntersectionT(a, b, pts[i], pts[(i + 1) % pts.length]);
    if (t !== null) ts.push(t);
  }
  ts.sort((p, q) => p - q);
  const uniq: number[] = [ts[0]];
  for (let i = 1; i < ts.length; i++) {
    if (ts[i] - uniq[uniq.length - 1] > 1e-5) uniq.push(ts[i]);
  }

  const kept: [number, number][] = [];
  let clipped = false;
  for (let i = 0; i + 1 < uniq.length; i++) {
    const t0 = uniq[i];
    const t1 = uniq[i + 1];
    const tm = (t0 + t1) / 2;
    const mx = a[0] + (b[0] - a[0]) * tm;
    const my = a[1] + (b[1] - a[1]) * tm;
    if (isStrictlyInsideMask(mx, my, pts)) {
      clipped = true;
      continue;
    }
    if (kept.length && Math.abs(kept[kept.length - 1][1] - t0) < 1e-5) {
      kept[kept.length - 1][1] = t1;
    } else {
      kept.push([t0, t1]);
    }
  }
  if (!clipped) return { segs: [[a, b]], clipped: false };

  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const segs: [Pt, Pt][] = [];
  for (const [t0, t1] of kept) {
    const p0: Pt = [a[0] + dx * t0, a[1] + dy * t0];
    const p1: Pt = [a[0] + dx * t1, a[1] + dy * t1];
    if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 0.02) segs.push([p0, p1]);
  }
  return { segs, clipped: true };
}

/** Lado de cada zona del índice de máscaras, en mm de papel */
const MASK_CELL = 5;

/** Máscaras anotadas por zona de la hoja: cada trazo se compara solo con las que tiene cerca */
class MaskIndex {
  private cells = new Map<string, MaskPoly[]>();
  size = 0;

  private each(x0: number, y0: number, x1: number, y1: number, visit: (key: string) => void) {
    for (let cx = Math.floor(x0 / MASK_CELL); cx <= Math.floor(x1 / MASK_CELL); cx++) {
      for (let cy = Math.floor(y0 / MASK_CELL); cy <= Math.floor(y1 / MASK_CELL); cy++) visit(`${cx},${cy}`);
    }
  }
  add(mask: MaskPoly) {
    this.size++;
    this.each(mask.minX, mask.minY, mask.maxX, mask.maxY, (key) => {
      const cell = this.cells.get(key);
      if (cell) cell.push(mask);
      else this.cells.set(key, [mask]);
    });
  }
  /** Máscaras dibujadas después de `primIdx` que pueden tapar el tramo a-b, en orden de dibujo */
  over(a: Pt, b: Pt, primIdx: number): MaskPoly[] {
    const found = new Set<MaskPoly>();
    this.each(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), (key) => {
      for (const m of this.cells.get(key) ?? []) if (m.idx > primIdx && aabbOverlap(a, b, m)) found.add(m);
    });
    return [...found].sort((x, y) => x.idx - y.idx);
  }
}

function clipSegmentAgainstMasks(a: Pt, b: Pt, primIdx: number, masks: MaskIndex): { segs: [Pt, Pt][]; clipped: boolean } {
  let current: [Pt, Pt][] = [[a, b]];
  let anyClipped = false;
  for (const mask of masks.over(a, b, primIdx)) {
    if (!current.length) break;
    const next: [Pt, Pt][] = [];
    for (const [pa, pb] of current) {
      const res = clipSegmentAgainstMask(pa, pb, mask);
      if (res.clipped) anyClipped = true;
      next.push(...res.segs);
    }
    current = next;
  }
  return { segs: current, clipped: anyClipped };
}

/**
 * Exporta una o varias hojas (`Sheet`) de planos ortogonales o isométricos a DXF R12 ASCII (`AC1009`).
 * Respeta las 14 capas técnicas visibles, recorta en 2D las líneas ocultas tapadas por máscaras `MASK`
 * posteriores (caños, codos, válvulas y equipos delanteros), omite la capa `MASK` e imágenes embebidas
 * y acomoda múltiples hojas lado a lado en +X (unidades en mm, `$INSUNITS = 4`).
 */
export function sheetsToDxf(sheets: Sheet[], options: DxfWriterOptions = {}): string {
  const gap = options.sheetGapMm ?? 30;
  const out: string[] = [];

  // 1. HEADER
  out.push(
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER',
    '1', 'AC1009',
    '9', '$DWGCODEPAGE',
    '3', 'ANSI_1252',
    '9', '$INSUNITS',
    '70', '4',
    '0', 'ENDSEC'
  );

  // 2. TABLES (LTYPE + LAYER)
  out.push(
    '0', 'SECTION',
    '2', 'TABLES',
    '0', 'TABLE',
    '2', 'LTYPE',
    '70', '2',
    '0', 'LTYPE',
    '2', 'CONTINUOUS',
    '70', '0',
    '3', 'Solid line',
    '72', '65',
    '73', '0',
    '40', '0.0',
    '0', 'LTYPE',
    '2', 'DASHED',
    '70', '0',
    '3', 'Dashed __ __ __',
    '72', '65',
    '73', '2',
    '40', '4.0',
    '49', '2.4',
    '49', '-1.6',
    '0', 'ENDTAB',
    '0', 'TABLE',
    '2', 'LAYER',
    '70', String(DXF_LAYERS.length + 1),
    '0', 'LAYER',
    '2', '0',
    '70', '0',
    '62', '7',
    '6', 'CONTINUOUS'
  );

  for (const l of DXF_LAYERS) {
    out.push(
      '0', 'LAYER',
      '2', l.name,
      '70', '0',
      '62', String(l.color),
      '6', 'CONTINUOUS'
    );
  }

  out.push(
    '0', 'ENDTAB',
    '0', 'ENDSEC'
  );

  // 3. ENTITIES
  out.push('0', 'SECTION', '2', 'ENTITIES');

  const emitLine = (layer: Layer, a: Pt, b: Pt, xOff: number, dash?: boolean) => {
    out.push(
      '0', 'LINE',
      '8', layer,
      ...(dash ? ['6', 'DASHED'] : []),
      '10', n(a[0] + xOff),
      '20', n(a[1]),
      '30', '0.0',
      '11', n(b[0] + xOff),
      '21', n(b[1]),
      '31', '0.0'
    );
  };

  let xOff = 0;
  for (const sheet of sheets) {
    // Índice de polígonos de máscara para eliminación real de líneas ocultas 2D
    const masks = new MaskIndex();
    sheet.prims.forEach((p, idx) => {
      if (p.k === 'poly' && p.layer === 'MASK' && p.fill && p.pts.length >= 3) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const [px, py] of p.pts) {
          if (px < minX) minX = px;
          if (py < minY) minY = py;
          if (px > maxX) maxX = px;
          if (py > maxY) maxY = py;
        }
        masks.add({ idx, pts: p.pts, minX, minY, maxX, maxY });
      }
    });

    sheet.prims.forEach((p, primIdx) => {
      if (p.layer === 'MASK' || p.k === 'image') return;

      if (p.k === 'line') {
        if (MODEL_LAYERS.has(p.layer) && masks.size) {
          const { segs } = clipSegmentAgainstMasks(p.a, p.b, primIdx, masks);
          for (const [sa, sb] of segs) emitLine(p.layer, sa, sb, xOff, p.dash);
        } else {
          emitLine(p.layer, p.a, p.b, xOff, p.dash);
        }
      } else if (p.k === 'poly') {
        if (p.pts.length < 2) return;
        const closed = p.closed || !!p.fill;
        if (MODEL_LAYERS.has(p.layer) && masks.size) {
          const edgeCount = closed ? p.pts.length : p.pts.length - 1;
          const visibleEdges: [Pt, Pt][] = [];
          let anyClipped = false;
          for (let i = 0; i < edgeCount; i++) {
            const a = p.pts[i];
            const b = p.pts[(i + 1) % p.pts.length];
            const res = clipSegmentAgainstMasks(a, b, primIdx, masks);
            if (res.clipped) anyClipped = true;
            visibleEdges.push(...res.segs);
          }
          if (anyClipped) {
            for (const [sa, sb] of visibleEdges) emitLine(p.layer, sa, sb, xOff, p.dash);
            return;
          }
        }
        out.push(
          '0', 'POLYLINE',
          '8', p.layer,
          ...(p.dash ? ['6', 'DASHED'] : []),
          '66', '1',
          '70', closed ? '1' : '0'
        );
        for (const [px, py] of p.pts) {
          out.push(
            '0', 'VERTEX',
            '8', p.layer,
            '10', n(px + xOff),
            '20', n(py),
            '30', '0.0'
          );
        }
        out.push('0', 'SEQEND');
      } else if (p.k === 'circle') {
        out.push(
          '0', 'CIRCLE',
          '8', p.layer,
          '10', n(p.c[0] + xOff),
          '20', n(p.c[1]),
          '30', '0.0',
          '40', n(p.r)
        );
      } else if (p.k === 'text') {
        const safe = pdfSafeText(p.s).replace(/[\r\n]+/g, ' ');
        if (!safe) return;
        const x = n(p.p[0] + xOff);
        const y = n(p.p[1]);
        const aligned = p.align === 'c' || p.align === 'r';
        out.push(
          '0', 'TEXT',
          '8', p.layer,
          '10', x,
          '20', y,
          '30', '0.0',
          '40', p.size.toFixed(2),
          '1', safe,
          '50', (p.angle ?? 0).toFixed(2),
          ...(aligned
            ? [
                '72', p.align === 'c' ? '1' : '2',
                '11', x,
                '21', y,
                '31', '0.0'
              ]
            : [])
        );
      }
    });
    xOff += sheet.width + gap;
  }

  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n') + '\n';
}

/**
 * El DXF como bytes para guardar. R12 no lleva Unicode: cada letra ocupa un byte de la página de códigos
 * declarada en la cabecera (ANSI_1252). Guardado como UTF-8, AutoCAD muestra «Â·» en vez de «·».
 */
export function sheetsToDxfBytes(sheets: Sheet[], options: DxfWriterOptions = {}): Uint8Array {
  return Uint8Array.from(Array.from(sheetsToDxf(sheets, options)), winAnsiCode);
}
