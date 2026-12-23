import { pdfSafeText } from './pdfWriter';
import { Layer, Sheet } from './sheet';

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
  { name: 'HATCH', color: 8 },
  { name: 'TABLE', color: 5 },
  { name: 'TABLE_TEXT', color: 4 },
  { name: 'FADED', color: 9 },
  { name: 'REVISION', color: 6 }
];

const n = (v: number) => v.toFixed(3);

/**
 * Exporta una o varias hojas (`Sheet`) de planos ortogonales o isométricos a DXF R12 ASCII (`AC1009`).
 * Respeta las 13 capas técnicas visibles, omite máscaras blancas e imágenes embebidas y acomoda
 * múltiples hojas lado a lado en +X (unidades en mm, `$INSUNITS = 4`).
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

  let xOff = 0;
  for (const sheet of sheets) {
    for (const p of sheet.prims) {
      if (p.layer === 'MASK' || p.k === 'image') continue;

      if (p.k === 'line') {
        out.push(
          '0', 'LINE',
          '8', p.layer,
          ...(p.dash ? ['6', 'DASHED'] : []),
          '10', n(p.a[0] + xOff),
          '20', n(p.a[1]),
          '30', '0.0',
          '11', n(p.b[0] + xOff),
          '21', n(p.b[1]),
          '31', '0.0'
        );
      } else if (p.k === 'poly') {
        if (p.pts.length < 2) continue;
        out.push(
          '0', 'POLYLINE',
          '8', p.layer,
          '66', '1',
          '70', p.closed ? '1' : '0'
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
        if (!safe) continue;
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
    }
    xOff += sheet.width + gap;
  }

  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n') + '\n';
}
