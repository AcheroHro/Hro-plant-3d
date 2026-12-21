import { describe, it, expect } from 'vitest';
import { PcfImporter } from '../../importers/PcfImporter';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildIsoSheets, IsoSheetOptions } from '../isoSheet';
import { countOverlaps } from './overlapAudit';

async function total(options: IsoSheetOptions) {
  const spec = await loadSpec('AES-CS150-A53');
  const sum = { texts: 0, onText: 0, onPipe: 0, onDim: 0 };
  const where: string[] = [];
  for (const f of listFixtures('pcf/acido', '.pcf')) {
    const g = PcfImporter.importFromPcf(readFixtureText('pcf/acido', f), spec).graph;
    for (const s of buildIsoSheets(g, options)) {
      const n = countOverlaps(s, s.width < 400 ? 110 : 148);
      (Object.keys(sum) as (keyof typeof sum)[]).forEach((k) => (sum[k] += n[k]));
      if (n.onText + n.onPipe + n.onDim) where.push(`${f} ${s.name}: ${JSON.stringify(n)}`);
    }
  }
  if (sum.onPipe + sum.onDim > 0) console.log(where.join(' | '));
  return sum;
}

describe('Etiquetas y cotas del isométrico', () => {
  it.each([
    ['A3', 'NE'],
    ['A3', 'SW'],
    ['A4', 'NW']
  ] as const)('las 15 líneas reales en %s con Norte %s: los textos no se enciman', async (paper, north) => {
    const n = await total({ paper, north });
    expect(n.texts).toBeGreaterThan(400);
    expect(n.onText).toBe(0);
    expect(n.onPipe).toBe(0);
    expect(n.onDim).toBe(0);
  }, 60000);
});
