import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PcfImporter } from '../../core/importers/PcfImporter';
import { buildOrthoSheets, leerCaneria } from '../planos';

const dir = 'test-fixtures/pcf/acido';
const files = readdirSync(dir).filter((f) => /\.pcf$/i.test(f)).slice(0, 6).map((name) => ({ name, content: readFileSync(`${dir}/${name}`, 'latin1') }));

describe('Motor de planos para la maqueta', () => {
  it('lee la misma cañería que la app y dibuja la misma lámina', () => {
    const app = PcfImporter.importBatch(files).graph;
    const { graph } = leerCaneria(files);
    expect(graph.components.size).toBe(app.components.size);
    expect(graph.joints.size).toBe(app.joints.size);
    const o = { docKind: 'ga' as const, date: '31/12/2026', dims: 'all' as const, showBom: true };
    const plano = (g: typeof app) => buildOrthoSheets(g, o).map((s) => s.prims);
    expect(JSON.stringify(plano(graph))).toBe(JSON.stringify(plano(app)));
  });

  it('nombra siempre igual cada pieza, para que las cotas guardadas la encuentren', () => {
    const names = () => [...leerCaneria(files).graph.components.values()].flatMap((c) => [c.id, ...c.ports.map((p) => p.id)]);
    expect(names()).toEqual(names());
    // Ninguna queda con el nombre al azar de la importación (las comillas de las pulgadas cortaban el cambio)
    expect(names().every((n) => n.includes('|'))).toBe(true);
    expect(new Set(names()).size).toBe(names().length);
    expect(names().some((n) => n.includes(':'))).toBe(false);
  });
});

describe('Cajetín con líneas apagadas', () => {
  it('cuenta solo las líneas que están en el plano y no afirma nada de la aislación si no se sabe', () => {
    const { graph } = leerCaneria(files);
    const una = [...graph.components.values()][0].parameters.lineNumber;
    const ids = new Set([...graph.components.values()].filter((c) => c.parameters.lineNumber === una).map((c) => c.id));
    const textos = (o: object) => buildOrthoSheets(graph, { views: ['PLANTA'], dims: [], ...o }).flatMap((s) => s.prims.flatMap((p) => (p.k === 'text' ? [p.s] : [])));
    expect(textos({ ids })).toContain(una);
    expect(textos({ ids }).some((t) => /^\d+ líneas$/.test(t))).toBe(false);
    expect(textos({})).not.toContain('Sin aislación');
    expect(textos({ insulationMm: 0 })).toContain('Sin aislación');
  });
});
