import { beforeAll, describe, expect, it } from 'vitest';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import type { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { buildBom, valveRows } from '../isoTables';
import { buildOrthoSheets, ORTHO_TABLES, OrthoDocKind, OrthoTableId } from '../orthoSheet';
import type { PaperSize, Sheet } from '../sheet';

const texts = (s: Sheet) => s.prims.flatMap((p) => (p.k === 'text' ? [p.s] : []));
const HEADS = /^(LÍNEAS|EQUIPOS|ESTRUCTURAS|SOPORTES \(.*|VÁLVULAS \(.*|MATERIALES \(BOM\))$/;
// «LÍNEAS» es también un campo del cajetín: ahí va en gris, no en la capa de tablas
const heads = (s: Sheet) => s.prims.flatMap((p) => (p.k === 'text' && p.layer === 'TABLE' && HEADS.test(p.s) ? [p.s] : []));
const ids = ORTHO_TABLES.map((t) => t.id);
const only = (...keep: OrthoTableId[]) => ids.filter((id) => !keep.includes(id));

describe('Tablas de las láminas 2D', () => {
  let skid: PipingGraph;
  let l02: PipingGraph;
  beforeAll(async () => {
    const specReader = await loadSpec('AES-CS150-A53');
    const files = listFixtures('pcf/acido', '.pcf').map((name) => ({ name, content: readFixtureText('pcf/acido', name) }));
    skid = PcfImporter.importBatch(files, { specReader, activeSpec: 'AES-CS150-A53' }).graph;
    l02 = PcfImporter.importFromPcf(readFixtureText('pcf/acido', 'L02.pcf'), specReader).graph;
  });

  it('salen todas las filas, en cualquier papel y tipo de lámina, sin salirse del marco', () => {
    const comps = [...skid.components.values()];
    const bom = buildBom(skid, comps, [], () => true);
    for (const paper of ['A4', 'A3', 'A1'] as PaperSize[]) {
      for (const docKind of ['ga', 'detail'] as OrthoDocKind[]) {
        const sheets = buildOrthoSheets(skid, { paper, docKind, showBom: true });
        const t = sheets.flatMap(texts);
        expect(t.filter((x) => /filas? más/.test(x))).toEqual([]);
        for (const r of bom) expect(t, `${paper} ${docKind} ítem ${r.item}`).toContain(String(r.item));
        for (const v of valveRows(comps)) expect(t).toContain(v.length);
        for (const s of sheets) {
          for (const p of s.prims) {
            if (p.k !== 'text') continue;
            expect(p.p[0] > 5 && p.p[0] < s.width - 5 && p.p[1] > 5 && p.p[1] < s.height - 5, `${s.name}: ${p.s}`).toBe(true);
          }
        }
      }
    }
  }, 60000);

  it('una línea sola sigue en una hoja; con la opción, 1A y 1B se nombran entre sí', () => {
    expect(buildOrthoSheets(l02, { showBom: true })).toHaveLength(1);
    const [a, b, ...rest] = buildOrthoSheets(l02, { showBom: true, separateTables: true });
    expect(rest).toEqual([]);
    expect(texts(a)).toEqual(expect.arrayContaining(['1A / 1', 'TABLAS EN HOJA 1B']));
    expect(texts(b)).toEqual(expect.arrayContaining(['1B / 1', 'DIBUJO EN HOJA 1A']));
    expect(heads(a)).toEqual([]);
    expect(heads(b)).toHaveLength(3);
  });

  it('con una hoja por vista, las mismas tablas salen una sola vez', () => {
    const sheets = buildOrthoSheets(l02, { separate: true, separateTables: true });
    expect(sheets.map((s) => s.name)).toEqual(['Alzado A', 'Tablas B', 'Perfil', 'Planta']);
    expect(texts(sheets[1])).toContain('DIBUJO EN HOJAS 1A, 2 Y 3');
    for (const s of [sheets[0], sheets[2], sheets[3]]) expect(texts(s)).toContain('TABLAS EN HOJA 1B');
    expect(texts(sheets[3])).toContain('3 / 3');
  });

  it('se elige qué tablas van; sin ninguna, el dibujo queda solo', () => {
    const valves = buildOrthoSheets(l02, { showBom: true, hiddenTables: only('valves') });
    expect(valves.flatMap(heads).every((h) => h.startsWith('VÁLVULAS'))).toBe(true);
    expect(valves.flatMap(heads)).toHaveLength(1);
    const none = buildOrthoSheets(l02, { showBom: true, separateTables: true, hiddenTables: only() });
    expect(none).toHaveLength(1);
    expect(none.flatMap(heads)).toEqual([]);
    expect(texts(none[0]).some((t) => t.startsWith('TABLAS EN'))).toBe(false);
  });
});
