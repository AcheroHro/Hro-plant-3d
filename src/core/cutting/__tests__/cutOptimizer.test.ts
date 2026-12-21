import { describe, it, expect } from 'vitest';
import { PcfImporter } from '../../importers/PcfImporter';
import { loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { CutGroup, CutOptions, CutPlan, cutGroups, optimizeCuts } from '../cutOptimizer';

const group = (lengths: number[]): CutGroup => ({
  key: 'G',
  nominalDiameter: 2,
  schedule: '40',
  material: 'A53',
  spec: 'CS150',
  pieces: lengths.map((lengthMm, i) => ({ id: `p${i}`, label: `N-${i + 1}`, spool: '', lengthMm }))
});
const opts = (o: Partial<CutOptions> = {}): CutOptions => ({ barMm: 6000, kerfMm: 3, minUsefulMm: 500, ...o });

/** Cada corte aparece una sola vez y en ninguna tira se corta más de lo que hay */
function check(plan: CutPlan, o: CutOptions) {
  const ids = [...plan.bars.flatMap((b) => b.pieces), ...plan.tooLong].map((p) => p.id).sort();
  expect(ids).toEqual(plan.group.pieces.map((p) => p.id).sort());
  for (const b of plan.bars) {
    const sum = b.pieces.reduce((n, p) => n + p.lengthMm, 0) + o.kerfMm * (b.pieces.length - 1);
    expect(sum).toBeLessThanOrEqual(b.lengthMm + 1e-6);
  }
  expect(plan.newBars).toBeGreaterThanOrEqual(plan.minimumBars);
}

describe('Optimizador de cortes', () => {
  it('cuenta el ancho de corte: dos de 3000 entran justo sin él y no con él', () => {
    expect(optimizeCuts(group([3000, 3000]), opts({ kerfMm: 0 })).newBars).toBe(1);
    expect(optimizeCuts(group([3000, 3000]), opts({ kerfMm: 3 })).newBars).toBe(2);
    expect(optimizeCuts(group([3000, 2997]), opts({ kerfMm: 3 })).newBars).toBe(1);
  });

  it('mejora al reparto de mayor a menor cuando ese reparto gasta de más', () => {
    // De mayor a menor da 3 tiras; el óptimo son 2 (4+3+3 y 4+2+2+2 sobre 10)
    const o = opts({ barMm: 1000, kerfMm: 0 });
    const plan = optimizeCuts(group([400, 400, 300, 300, 200, 200, 200]), o);
    check(plan, o);
    expect(plan.newBars).toBe(2);
    expect(plan.scrapMm).toBeCloseTo(0);
  });

  it('usa primero los sobrantes del pañol', () => {
    const o = opts({ offcuts: { G: [1500, 7000] } });
    const plan = optimizeCuts(group([1400, 6500]), o);
    check(plan, o);
    expect(plan.newBars).toBe(0);
    expect(plan.bars.every((b) => b.fromStock)).toBe(true);
    expect(plan.tooLong).toEqual([]);
  });

  it('avisa los cortes que no entran en la tira y reparte el resto', () => {
    const o = opts();
    const plan = optimizeCuts(group([6500, 6000, 100]), o);
    check(plan, o);
    expect(plan.tooLong.map((p) => p.lengthMm)).toEqual([6500]);
    expect(plan.newBars).toBe(2);
  });

  it('un corte largo que perdió su único sobrante se avisa, no se inventa una tira', () => {
    const o = opts({ offcuts: { G: [7000] } });
    const plan = optimizeCuts(group([6800, 6700]), o);
    check(plan, o);
    expect(plan.tooLong).toHaveLength(1);
    expect(plan.newBars).toBe(0);
  });

  it('listas al azar: siempre completas, dentro de la tira y repetibles', () => {
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 25; k++) {
      const o = opts({ barMm: k % 2 ? 12000 : 6000 });
      const g = group(Array.from({ length: 3 + Math.floor(rnd() * 40) }, () => 40 + rnd() * 5000));
      const plan = optimizeCuts(g, o);
      check(plan, o);
      expect(plan.newBars - plan.minimumBars).toBeLessThanOrEqual(2);
      expect(plan.usedMm + plan.usefulMm + plan.scrapMm).toBeCloseTo(plan.bars.reduce((n, b) => n + b.lengthMm, 0), 3);
      expect(optimizeCuts(g, o)).toEqual(plan);
    }
  });

  it('en una línea real no mezcla diámetros y no pierde ningún caño', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = PcfImporter.importFromPcf(readFixtureText('pcf/acido', 'L01.pcf'), spec).graph;
    const groups = cutGroups(g);
    const pipes = Array.from(g.components.values()).filter((c) => c.type === 'PIPE');
    expect(groups.flatMap((x) => x.pieces)).toHaveLength(pipes.length);
    for (const x of groups) for (const p of x.pieces) expect(g.components.get(p.id)!.parameters.nominalDiameter).toBe(x.nominalDiameter);
    // "Cano" y 'Cano 3" L=100 (TD-1041)' son el mismo material
    expect(groups.filter((x) => x.nominalDiameter === 3)).toHaveLength(1);
  });

  it('no corta acero y CPVC de la misma tira, y no inventa el schedule que el PCF no trae', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const files = ['L01.pcf', 'L06.pcf'].map((name) => ({ name, content: readFixtureText('pcf/acido', name) }));
    const g = PcfImporter.importBatch(files, { specReader: spec }).graph;
    const small = cutGroups(g).filter((x) => x.nominalDiameter === 1.5);
    expect(small.map((x) => x.spec).sort()).toEqual(['AES-CPVC80', 'AES-CS150-A53']);
    expect(small.find((x) => x.spec === 'AES-CPVC80')!.schedule).toBe('S/D');
    expect(small.find((x) => x.spec === 'AES-CS150-A53')!.schedule).not.toBe('S/D');
  });
});
