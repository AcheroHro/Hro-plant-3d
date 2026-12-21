import { describe, it, expect } from 'vitest';
import { PcfImporter } from '../../importers/PcfImporter';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildIsoSheets, IsoSheetOptions } from '../isoSheet';
import { Obb, add, obb, obbOverlap, segmentInObb } from '../paperGeometry';
import { Prim, Pt, Sheet, textWidth } from '../sheet';

type Text = Extract<Prim, { k: 'text' }>;

/** Caja que ocupa la tinta de un texto */
function inkBox(t: Text): Obb {
  const w = textWidth(t.s, t.size, t.bold);
  const ang = ((t.angle ?? 0) * Math.PI) / 180;
  const dx = t.align === 'c' ? 0 : t.align === 'r' ? -w / 2 : w / 2;
  const dy = t.size * 0.36;
  const c: Pt = add(t.p, [dx * Math.cos(ang) - dy * Math.sin(ang), dx * Math.sin(ang) + dy * Math.cos(ang)]);
  return obb(c, w / 2, t.size * 0.36, ang);
}

const segments = (s: Sheet, layers: string[]): [Pt, Pt][] =>
  s.prims.flatMap((p): [Pt, Pt][] => {
    if (!layers.includes(p.layer)) return [];
    if (p.k === 'line') return [[p.a, p.b]];
    if (p.k === 'poly') return p.pts.slice(1).map((q, i) => [p.pts[i], q]);
    return [];
  });

/** Encimados del área de dibujo (la columna de tablas no cuenta) */
function countOverlaps(s: Sheet) {
  const right = s.width - 9 - (s.width < 400 ? 110 : 148);
  const texts = s.prims.filter((p): p is Text => p.k === 'text' && p.p[0] < right && p.s !== 'N').map((t) => ({ t, box: inkBox(t) }));
  const pipe = segments(s, ['PIPE', 'SYMBOL']);
  const dims = segments(s, ['DIM']);
  const out = { texts: texts.length, onText: 0, onPipe: 0, onDim: 0 };
  texts.forEach(({ box }, i) => {
    if (texts.slice(i + 1).some((o) => obbOverlap(box, o.box))) out.onText++;
    if (pipe.some(([a, b]) => segmentInObb(a, b, box) > 0)) out.onPipe++;
    if (dims.some(([a, b]) => segmentInObb(a, b, box) > 0)) out.onDim++;
  });
  return out;
}

async function total(options: IsoSheetOptions) {
  const spec = await loadSpec('AES-CS150-A53');
  const sum = { texts: 0, onText: 0, onPipe: 0, onDim: 0 };
  const where: string[] = [];
  for (const f of listFixtures('pcf/acido', '.pcf')) {
    const g = PcfImporter.importFromPcf(readFixtureText('pcf/acido', f), spec).graph;
    for (const s of buildIsoSheets(g, options)) {
      const n = countOverlaps(s);
      (Object.keys(sum) as (keyof typeof sum)[]).forEach((k) => (sum[k] += n[k]));
      if (n.onText + n.onPipe + n.onDim) where.push(`${f} ${s.name}: ${JSON.stringify(n)}`);
    }
  }
  if (sum.onPipe + sum.onDim > 3) console.log(where.join(' | '));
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
    // Antes eran unos 300 por corrida. Se admite algún roce suelto en líneas muy apretadas
    expect(n.onPipe + n.onDim).toBeLessThanOrEqual(3);
  }, 60000);
});
