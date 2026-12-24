import { describe, expect, it } from 'vitest';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { buildIsoSheets, planIsoSheets } from '../isoSheet';
import { flowTables, ISO_TABLES, TableSpec } from '../isoTableSheet';
import type { PaperSize, Sheet } from '../sheet';

const load = async (f: string) => PcfImporter.importFromPcf(readFixtureText('pcf/acido', f), await loadSpec('AES-CS150-A53')).graph;
const texts = (s: Sheet) => s.prims.flatMap((p) => (p.k === 'text' ? [p.s] : []));
const inside = (s: Sheet) =>
  s.prims.every((p) => {
    const pts = p.k === 'line' ? [p.a, p.b] : p.k === 'poly' ? p.pts : p.k === 'circle' ? [p.c] : [p.p];
    return pts.every(([x, y]) => x >= 7 && x <= s.width - 7 && y >= 7 && y <= s.height - 7);
  });

describe('Tablas del isométrico en hoja aparte', () => {
  it('ninguna hoja corta una tabla ni se sale del marco, en ningún papel', async () => {
    for (const f of listFixtures('pcf/acido', '.pcf')) {
      const g = await load(f);
      for (const paper of ['A4', 'A3'] as PaperSize[]) {
        for (const o of [{}, { splitLine: false }, { separateTables: true }]) {
          for (const s of buildIsoSheets(g, { paper, qrOrigin: 'https://x.test', ...o })) {
            const id = `${f} ${paper} ${s.name}`;
            expect(texts(s).filter((t) => /filas? más|CSV/.test(t)), id).toEqual([]);
            if (/ [B-Z]$/.test(s.name)) expect(inside(s), id).toBe(true);
          }
        }
      }
    }
  }, 60000);

  it('solo se separan cuando no entran; 1A y 1B se nombran entre sí sin correr el resto', async () => {
    const g = await load('L01.pcf');
    expect(planIsoSheets(g).names.some((n) => / [AB]$/.test(n))).toBe(false);
    const n = computeSpools(g).spools.length + 1;
    const [a, b, next] = buildIsoSheets(g, { splitLine: false });
    expect(texts(a)).toEqual(expect.arrayContaining([`1A / ${n}`, 'TABLAS EN HOJA 1B']));
    expect(texts(b)).toEqual(expect.arrayContaining([`1B / ${n}`, 'DIBUJO EN HOJA 1A']));
    expect(texts(next)).toContain(`2 / ${n}`);
    expect(texts(a)).not.toContain('LISTA DE MATERIALES');
  });

  it('la hoja de tablas lista todos los cortes y todas las soldaduras de la línea', async () => {
    const g = await load('L01.pcf');
    const res = computeSpools(g);
    const sheets = buildIsoSheets(g, { paper: 'A4', splitLine: false, spoolIds: [] });
    const t = sheets.slice(1).flatMap(texts);
    for (const w of res.welds) expect(t).toContain(w.number);
    for (const c of res.spools.flatMap((s) => s.cuts)) expect(t).toContain(c.nippleId);
  });

  it('con «siempre en hoja aparte» cada plano tiene su hoja de tablas', async () => {
    const g = await load('L02.pcf');
    const plain = planIsoSheets(g).names;
    expect(planIsoSheets(g, { separateTables: true }).names).toEqual(plain.flatMap((x) => [`${x} A`, `${x} B`]));
  });

  it('las tablas que se sacan no salen, y sin materiales ni válvulas no quedan recuadros sin explicar', async () => {
    const g = await load('L01.pcf');
    const only = (...keep: string[]) => ISO_TABLES.map((t) => t.id).filter((id) => !keep.includes(id));
    const heads = (s: Sheet) => texts(s).filter((t) => /^(LISTA DE|VÁLVULAS \(|TABLA DE|SOLDADURAS|RESUMEN DE|DATOS DEL)/.test(t));
    // Hasta 27 ítems: 90 y 91 son cotas
    const boxes = (s: Sheet) => texts(s).filter((t) => /^[1-9]\d?$/.test(t) && Number(t) <= 27);
    for (const separateTables of [false, true]) {
      const cuts = buildIsoSheets(g, { splitLine: false, separateTables, hiddenTables: only('cuts') });
      expect(new Set(cuts.flatMap(heads))).toEqual(new Set(['LISTA DE CORTES']));
      const none = buildIsoSheets(g, { separateTables, hiddenTables: only() });
      expect(none.map((s) => s.name)).toEqual(planIsoSheets(g).names);
      expect(none.flatMap(heads)).toEqual([]);
      expect(none.flatMap(texts).some((t) => /TABLAS EN|^Envolvente/.test(t))).toBe(false);
    }
    expect(boxes(buildIsoSheets(g, { hiddenTables: only() })[0])).toEqual([]);
    expect(boxes(buildIsoSheets(g, { separateTables: true, hiddenTables: only('valves') })[0]).length).toBeGreaterThan(0);
  });

  it('las soldaduras de la línea van al costado, remiten a los spools o van en la B, pero no faltan sin aviso', async () => {
    for (const f of listFixtures('pcf/acido', '.pcf')) {
      const g = await load(f);
      for (const paper of ['A4', 'A3'] as PaperSize[]) {
        for (const spoolIds of [undefined, []]) {
          const line = buildIsoSheets(g, { paper, spoolIds }).filter((s) => s.name.startsWith('Línea'));
          const t = line.flatMap(texts);
          const listed = t.includes('SOLDADURAS') || t.some((x) => x.startsWith('Soldaduras: ver'));
          expect(listed || !computeSpools(g).welds.length, `${f} ${paper}`).toBe(true);
          if (spoolIds) expect(t.some((x) => x.startsWith('Soldaduras: ver'))).toBe(false);
        }
      }
    }
  }, 60000);

  it('una tabla larga sigue en la columna de al lado y después en otra hoja, sin perder filas', () => {
    const t = (n: number): TableSpec => ({ id: 'cuts', title: 'T', cols: [], across: 1, rows: Array.from({ length: n }, () => ['']) });
    const pieces = flowTables([t(5), t(130)], 2, 200);
    expect(Math.max(...pieces.map((p) => p.page))).toBeGreaterThan(0);
    const long = pieces.filter((p) => p.table === 1);
    expect(long[0].from).toBe(0);
    long.slice(1).forEach((p, i) => expect(p.from).toBe(long[i].to));
    expect(long[long.length - 1].to).toBe(130);
  });
});
