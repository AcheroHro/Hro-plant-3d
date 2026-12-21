import { describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import { PcfImporter } from '../../importers/PcfImporter';
import { loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildIsoSheets } from '../isoSheet';
import { Sheet } from '../sheet';
import { spoolUrl } from '../qrSymbol';

const PX = 8;

/** Pinta los rectángulos rellenos de la hoja y busca un código, como haría la cámara */
function scan(sheet: Sheet): string | undefined {
  const w = Math.ceil(sheet.width * PX);
  const h = Math.ceil(sheet.height * PX);
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  let cells = 0;
  for (const p of sheet.prims) {
    if (p.k !== 'poly' || !p.fill || p.layer !== 'TEXT' || p.pts.length !== 4) continue;
    cells++;
    const xs = p.pts.map((q) => q[0] * PX);
    const ys = p.pts.map((q) => h - q[1] * PX);
    for (let y = Math.round(Math.min(...ys)); y < Math.round(Math.max(...ys)); y++)
      for (let x = Math.round(Math.min(...xs)); x < Math.round(Math.max(...xs)); x++) data.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
  }
  return cells ? jsQR(data, w, h)?.data : undefined;
}

describe('código QR del plano de spool', () => {
  it('se lee y abre ese spool; la hoja de línea no lleva código', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const { graph } = PcfImporter.importBatch([{ name: 'L01.pcf', content: readFixtureText('pcf/acido', 'L01.pcf') }], { specReader: spec, activeSpec: 'AES-CS150-A53' });
    const sheets = buildIsoSheets(graph, { qrOrigin: 'https://ejemplo.app', paper: 'A4' });
    const spools = sheets.filter((s) => /SP\d+/.test(s.name));
    expect(spools.length).toBeGreaterThan(0);
    const url = scan(spools[0])!;
    expect(url).toMatch(/^https:\/\/ejemplo\.app\/\?spool=/);
    const id = new URL(url).searchParams.get('spool')!;
    expect(id.endsWith(spools[0].name.match(/SP\d+/)![0])).toBe(true);
    expect(scan(sheets[0])).toBeUndefined();
  });

  it('un número de línea con comillas y espacios llega entero', () => {
    expect(new URL(spoolUrl('https://a.b/', '2" AC-01/A-SP03')).searchParams.get('spool')).toBe('2" AC-01/A-SP03');
  });
});
