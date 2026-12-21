import qrcode from 'qrcode-generator';
import { SheetBuilder } from './sheetBuilder';

/** Código QR dibujado como vectores en la hoja: `x`,`y` es la esquina de abajo a la izquierda */
export function drawQr(b: SheetBuilder, x: number, y: number, size: number, text: string) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const m = size / n;
  for (let row = 0; row < n; row++) {
    const top = y + size - row * m;
    for (let col = 0; col < n; col++) {
      if (!qr.isDark(row, col)) continue;
      // Los módulos seguidos van en un solo rectángulo, sin rayitas en el medio
      let end = col + 1;
      while (end < n && qr.isDark(row, end)) end++;
      const x0 = x + col * m;
      const x1 = x + end * m;
      b.prims.push({
        k: 'poly',
        pts: [
          [x0, top],
          [x1, top],
          [x1, top - m],
          [x0, top - m]
        ],
        closed: true,
        w: 0.02,
        layer: 'TEXT',
        fill: true
      });
      col = end;
    }
  }
}

/** Dirección que abre el spool en la app */
export function spoolUrl(origin: string, spoolId: string): string {
  return `${origin.replace(/\/+$/, '')}/?spool=${encodeURIComponent(spoolId)}`;
}
