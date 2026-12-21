import { describe, it, expect } from 'vitest';
import { buildXlsx, columnName } from '../xlsx';
import { readZip } from '../../specs/zip';

describe('Planillas Excel', () => {
  it('arma un .xlsx con números, texto escapado y nombres de hoja válidos', async () => {
    const bytes = buildXlsx([
      { name: 'Piezas: L/01', columns: [{ header: 'Descripción' }, { header: 'ND' }], rows: [['Caño 2" <A53> & cía\u0001', 1.5], ['', null]] },
      { name: 'Piezas: L/01', columns: [{ header: 'A' }], rows: [] }
    ]);
    const files = await readZip(bytes);
    const text = (name: string) => new TextDecoder().decode(files.get(name)!);
    expect(text('xl/workbook.xml')).toContain('name="Piezas  L 01"');
    expect(text('xl/workbook.xml')).toContain('name="Piezas  L 01 (2)"');
    const s1 = text('xl/worksheets/sheet1.xml');
    expect(s1).toContain('Caño 2&quot; &lt;A53&gt; &amp; cía</t>');
    expect(s1).toContain('<c r="B2"><v>1.5</v></c>');
    expect(s1).toContain('<autoFilter ref="A1:B3"/>');
  });

  it('nombra las columnas después de la Z', () => {
    expect([0, 25, 26, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']);
  });
});
