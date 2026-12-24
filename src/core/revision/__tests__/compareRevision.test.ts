import { describe, it, expect } from 'vitest';
import { listFixtures, readFixtureText } from '../../../__tests__/fixtures';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { applyWeldPatch, matchWelds } from '../../welds/weldLog';
import { PipingGraph } from '../../graph/PipingGraph';
import { buildRevisionState, compareRevision, RevisionComparison, revisionSheets, summarizeRevision } from '../compareRevision';

const pcf = (f: string) => readFixtureText('pcf/acido', f);
const load = (...texts: string[]) => PcfImporter.importBatch(texts.map((content, i) => ({ name: `L${i}.pcf`, content })), {}).graph;
/** Corre d mm al Este todo lo que está más allá de x */
const stretch = (t: string, x: number, d: number) =>
  t.replace(/^(\s+(?:END-POINT|CENTRE-POINT|CO-ORDS|BRANCH1-POINT)\s+)(-?[\d.]+)/gm, (_, a, v) => a + (Number(v) > x ? (Number(v) + d).toFixed(4) : v));
const states = (c: RevisionComparison) => Object.fromEntries(c.spools.map((s) => [s.id.replace(/^.*-(SP\d+)/, '$1'), s.state]));

describe('Comparar revisiones', () => {
  it('el mismo PCF vuelto a importar no da ninguna diferencia, en las líneas reales', () => {
    for (const f of listFixtures('pcf/acido', '.pcf')) {
      const c = compareRevision(load(pcf(f)), load(pcf(f)));
      expect(c.changes, f).toEqual([]);
      expect([c.cuts, c.materials], f).toEqual([[], []]);
      expect(c.spools.every((s) => s.state === 'IGUAL'), f).toBe(true);
      expect(summarizeRevision(c)).toContain('igual');
    }
  });

  it('los extremos escritos en otro orden no son un cambio', () => {
    const t = pcf('L06.pcf');
    const flipped = t.replace(/^(PIPE\r?\n)(\s+END-POINT.*\r?\n)(\s+END-POINT.*\r?\n)/gm, '$1$3$2');
    expect(flipped).not.toBe(t);
    expect(compareRevision(load(t), load(flipped)).changes).toEqual([]);
  });

  it('un caño alargado: ese se rehace y lo de aguas abajo solo se corre', () => {
    const t = pcf('L06.pcf');
    // En el medio del caño que va de 1661 a 2156
    const c = compareRevision(load(t), load(stretch(t, 1900, 150)));
    const long = c.changes.filter((x) => x.details.some((d) => d.startsWith('Largo')));
    expect(long).toHaveLength(1);
    expect(long[0].details[0]).toBe('Largo 495 mm → 645 mm (+150 mm)');
    expect(c.changes).toHaveLength(2);
    expect(c.changes[1].type).toBe('GROUP');
    expect(c.cuts).toMatchObject([{ state: 'REHACER' }]);
    expect(c.cuts[0].after! - c.cuts[0].before!).toBeCloseTo(150, 3);
    expect(c.materials).toHaveLength(1);
    expect(c.materials[0].after - c.materials[0].before).toBeCloseTo(0.15, 6);
    // Acortarlo se resuelve recortando
    expect(compareRevision(load(t), load(stretch(t, 1900, -100))).cuts).toMatchObject([{ state: 'ACORTAR' }]);
  });

  it('spools: separa el que hay que rehacer de los que solo cambian de lugar', () => {
    const t = pcf('L01.pcf');
    const old = load(t);
    // Dentro del caño de 1-1/2" que va de 1983 a 2630
    const c = compareRevision(old, load(stretch(t, 2200, 200)));
    const s = states(c);
    expect(Object.values(s).filter((x) => x === 'MODIFICADO')).toHaveLength(1);
    expect(s.SP01).toBe('IGUAL');
    expect(s.SP07).toBe('CORRIDO');
  });

  it('avisa si el spool modificado ya tiene soldaduras hechas', () => {
    const t = pcf('L01.pcf');
    const old = load(t);
    const { rows } = matchWelds(computeSpools(old), []);
    const log = applyWeldPatch([], rows, { welder: 'JP-07', visual: 'OK' });
    const c = compareRevision(old, load(stretch(t, 2200, 200)), log);
    expect(c.spools.find((x) => x.state === 'MODIFICADO')!.weldsDone).toBeGreaterThan(0);
  });

  it('una válvula cambiada y una pieza sacada', () => {
    const t = pcf('L01.pcf');
    const swapped = t.replace('VALV. MARIPOSA 3" WAFER CL150 c/ACT. NEUM. CV-1038 pos.22', 'VALV. MARIPOSA 3" LUG CL150 MANUAL');
    const c = compareRevision(load(t), load(swapped));
    expect(c.changes).toHaveLength(1);
    expect(c.changes[0].kind).toBe('edited');
    expect(c.materials.map((m) => m.after - m.before).sort()).toEqual([-1, 1]);

    const blocks = pcf('L06.pcf').split(/\r?\n(?=[A-Z])/);
    const i = blocks.findIndex((b) => b.startsWith('VALVE'));
    const without = compareRevision(load(blocks.join('\n')), load(blocks.filter((_, k) => k !== i).join('\n')));
    expect(without.changes).toMatchObject([{ kind: 'deleted', type: 'VALVE' }]);
    const added = compareRevision(load(blocks.filter((_, k) => k !== i).join('\n')), load(blocks.join('\n')));
    expect(added.changes).toMatchObject([{ kind: 'added', type: 'VALVE' }]);
    expect(added.nextKinds.size).toBe(1);
    expect(added.currentKinds.size).toBe(0);
  });

  it('línea renombrada y corrida entera: la reconoce y no la da por nueva', () => {
    const t = pcf('L06.pcf');
    const c = compareRevision(load(t, pcf('L02.pcf')), load(stretch(t, -1e9, 500).replace('PIPELINE-REFERENCE SKA-L06', 'PIPELINE-REFERENCE SKA-L06A')));
    expect(c.lines).toMatchObject([{ line: 'SKA-L06A', current: 'SKA-L06' }]);
    expect(c.skipped).toEqual(['SKA-L02']);
    expect(c.changes).toHaveLength(1);
    expect(c.changes[0].details[0]).toContain('500 mm al Este');
    expect(c.spools.every((s) => s.state === 'CORRIDO')).toBe(true);
  });

  it('lee la revisión de la cabecera', () => {
    const rev = (n: string) => pcf('L06.pcf').replace(/(PIPELINE-REFERENCE.*\r?\n)/, `$1    REVISION ${n}\n`);
    expect(compareRevision(load(rev('0')), load(rev('1'))).lines[0]).toMatchObject({ revBefore: '0', revAfter: '1' });
  });

  it('proyecto con la revisión: conserva lo cargado y no toca el modelo actual', () => {
    const t = pcf('L06.pcf');
    const old = load(t, pcf('L02.pcf'));
    const pipe = [...old.components.values()].find((c) => c.type === 'PIPE' && c.parameters.lineNumber === 'SKA-L06')!;
    pipe.parameters.nippleTag = 'Z-01';
    const joint = [...old.joints.values()].find((j) => [j.portAId, j.portBId].includes(pipe.ports[0].id))!;
    old.setFieldWeld(joint.id, 'FW');
    const before = JSON.stringify(old.serialize());
    const files = [{ name: 'L06.pcf', content: stretch(t, 1900, 150) }];
    const c = compareRevision(old, load(files[0].content));
    expect(c.changes.some((x) => x.details.some((d) => d.startsWith('Marca')))).toBe(false);
    expect(c.lostFieldWelds).toBe(0);
    // El ramal que baja a la línea 2 se corrió: esa unión queda abierta y se avisa
    expect(c.brokenLinks).toEqual([{ line: 'SKA-L06', other: 'SKA-L02' }]);
    const state = buildRevisionState(old, c.scope, (baseGraph) => PcfImporter.importBatch(files, { baseGraph }));
    expect(JSON.stringify(old.serialize())).toBe(before);

    const g = new PipingGraph('x');
    g.deserialize(state);
    expect(g.components.size).toBe(old.components.size);
    expect(g.joints.size).toBe(old.joints.size - 1);
    expect(g.components.get(pipe.id)!.parameters.nippleTag).toBe('Z-01');
    expect(g.joints.get(joint.id)!.fieldWeld).toBe('FW');
    // El modelo nuevo coincide con el archivo: volver a comparar da cero
    expect(compareRevision(g, load(files[0].content)).changes).toEqual([]);
    expect([...g.ports.values()].filter((p) => p.connectedJointId && !g.joints.has(p.connectedJointId))).toEqual([]);
  });

  it('la planilla trae cambios, spools, materiales y cortes', () => {
    const t = pcf('L06.pcf');
    const sheets = revisionSheets(compareRevision(load(t), load(stretch(t, 1900, 150))));
    expect(sheets.map((s) => s.name)).toEqual(['Cambios', 'Spools', 'Materiales', 'Cortes']);
    for (const s of sheets) for (const r of s.rows) expect(r).toHaveLength(s.columns.length);
  });
});
