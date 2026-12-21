import { describe, it, expect } from 'vitest';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { bomSheet, cutSheet, filterPieces, PIECE_COLUMNS, pieceRows, pieceSheet, sortPieces } from '../pieceTable';

describe('Tabla de piezas', () => {
  it('una fila por pieza, con filtros sin acentos, orden y planilla completa', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = PcfImporter.importFromPcf(readFixtureText('pcf/acido', 'L01.pcf'), spec).graph;
    const rows = pieceRows(g, computeSpools(g));
    expect(rows).toHaveLength(g.components.size);

    const valves = filterPieces(rows, { text: 'valvula 2" esferica' });
    expect(valves.length).toBeGreaterThan(0);
    expect(valves.every((r) => r.type === 'VALVE' && r.nd === 2)).toBe(true);
    expect(filterPieces(rows, { type: 'PIPE' })).toHaveLength(g.calculatePipeCutList().length);

    const asc = sortPieces(rows, 'nd2', false);
    expect(asc[asc.length - 1].nd2).toBeNull();
    const cuts = sortPieces(filterPieces(rows, { type: 'PIPE' }), 'tag', false).map((r) => r.tag);
    expect(cuts.indexOf('N-02')).toBeLessThan(cuts.indexOf('N-10'));

    expect(pieceSheet(rows).rows[0]).toHaveLength(PIECE_COLUMNS.length);
    expect(cutSheet(g).rows).toHaveLength(cuts.length);
    expect(bomSheet(g).rows).toHaveLength(g.calculateBillOfMaterials().length);
  });
});
