import { describe, expect, it } from 'vitest';
import { readFixtureText } from '../../../__tests__/fixtures';
import { buildIsoSheets, planIsoSheets } from '../../drawings/isoSheet';
import { buildOrthoSheets } from '../../drawings/orthoSheet';
import { sheetsToDxf } from '../../drawings/dxfWriter';
import { Sheet } from '../../drawings/sheet';
import { endsFromSkey } from '../../pcf/pcfFormat';
import { lineOf } from '../../spools/spoolEngine';
import { PcfImporter } from '../PcfImporter';

const NAMES = ['L01', 'L01-HRL', 'L14'];
const joined = NAMES.map((n) => readFixtureText('pcf/acido', `${n}.pcf`)).join('\n');
const texts = (s: Sheet) => s.prims.flatMap((p) => (p.k === 'text' ? [p.s] : []));
const counts = (g: ReturnType<typeof PcfImporter.importFromPcf>['graph']) => {
  const n = new Map<string, number>();
  for (const c of g.components.values()) n.set(lineOf(g, c), (n.get(lineOf(g, c)) ?? 0) + 1);
  return [...n].sort();
};

describe('PCF con varias líneas en un solo archivo', () => {
  const one = PcfImporter.importBatch([{ name: 'todo.pcf', content: joined }]);
  const many = PcfImporter.importBatch(NAMES.map((n) => ({ name: `${n}.pcf`, content: readFixtureText('pcf/acido', `${n}.pcf`) })));

  it('cada pieza queda en su línea, igual que importando los archivos por separado', () => {
    expect(counts(one.graph)).toHaveLength(3);
    expect(counts(one.graph)).toEqual(counts(many.graph));
    expect(one.graph.joints.size).toBe(many.graph.joints.size);
    expect(one.importedFiles[0].lineReferences).toHaveLength(3);
    expect(PcfImporter.extractLinePreview([{ name: 'todo.pcf', content: joined }])[0].lineRefs).toHaveLength(3);
  });

  it('las hojas se arman de a una y salen iguales que todas juntas', () => {
    const plan = planIsoSheets(one.graph, {});
    const all = buildIsoSheets(one.graph, {});
    expect(all.map((s) => s.name)).toEqual(plan.names);
    const last = plan.names.length - 1;
    expect(plan.sheet(last).prims).toEqual(all[last].prims);
  });

  it('se puede pedir solo una línea', () => {
    const [first] = counts(one.graph)[0];
    const plan = planIsoSheets(one.graph, { lines: [first] });
    expect(plan.names.length).toBeGreaterThan(0);
    expect(plan.names.length).toBeLessThan(planIsoSheets(one.graph, {}).names.length);
  });

  it('una derivación a otra línea se avisa en las dos hojas', () => {
    const all = buildIsoSheets(one.graph, { spoolIds: [] }).flatMap(texts);
    expect(all.some((t) => t.startsWith('NACE DE'))).toBe(true);
    expect(all.some((t) => t.startsWith('DERIVA A'))).toBe(true);
  });

  it('el DXF del plano ortogonal sigue recortando lo tapado', () => {
    const sheets = buildOrthoSheets(many.graph, {});
    const open = sheets.map((s) => ({ ...s, prims: s.prims.filter((p) => p.layer !== 'MASK') }));
    expect(sheetsToDxf(sheets)).not.toBe(sheetsToDxf(open));
  });
});

describe('Extremos según el SKEY', () => {
  it('los olets se leen por el tipo, que va adelante', () => {
    expect(endsFromSkey('SOLO', 'OLET').body).toBe('SW');
    expect(endsFromSkey('SKSW', 'OLET').body).toBe('SW');
    expect(endsFromSkey('THOL', 'OLET').body).toBe('THDF');
  });
});
