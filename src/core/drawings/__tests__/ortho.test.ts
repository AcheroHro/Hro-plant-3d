import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { createEquipmentFromPreset } from '../../equipment/equipmentCatalog';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildOrthoSheets, convexHull, pickScale } from '../orthoSheet';
import { clipSegment, cylinder, elbowVertex, pipingBodies } from '../orthoSolids';
import { Sheet } from '../sheet';
import { valveRows, VALVE_TITLE } from '../isoTables';
import { countOverlaps } from './overlapAudit';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const texts = (s: Sheet) => s.prims.flatMap((p) => (p.k === 'text' ? [p.s] : []));
const den = (s: Sheet) => Number(texts(s).find((t) => /^1:\d+$/.test(t))!.slice(2));

/** Ancho y alto en el papel de lo dibujado en una capa */
function size(s: Sheet, layer: string) {
  const pts = s.prims.flatMap((p) => (p.k === 'poly' && p.layer === layer ? p.pts : []));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

async function line() {
  const spec = await loadSpec('AES-CS150-A53');
  const g = new PipingGraph('AES-CS150-A53', 4);
  const r = g.routeTurnWithElbow(v(0, 0, 1000), v(3000, 0, 1000), v(3000, 0, 3000), spec.findPipe(4)!, spec.findElbow(4, 90)!);
  return { g, r, spec };
}

describe('Planos ortogonales', () => {
  it('dibuja a escala: lo medido en el papel por la escala es la medida real', async () => {
    const { g, r } = await line();
    const od = r.incomingPipe.parameters.outerDiameter;
    const [front] = buildOrthoSheets(g, { views: ['ALZADO'], separate: true });
    const k = den(front);
    // Un caño horizontal de 3000 y otro vertical hasta EL 3000
    const all = front.prims.flatMap((p) => (p.k === 'poly' && (p.layer === 'PIPE' || p.layer === 'SYMBOL') ? p.pts : []));
    const w = Math.max(...all.map((p) => p[0])) - Math.min(...all.map((p) => p[0]));
    const h = Math.max(...all.map((p) => p[1])) - Math.min(...all.map((p) => p[1]));
    expect(w * k).toBeCloseTo(3000 + od / 2, 0);
    expect(h * k).toBeCloseTo(2000 + od / 2, 0);
    expect(texts(front)).toEqual(expect.arrayContaining(['3000', '2000', 'EL +1000', 'EL +3000', 'E 0']));
    expect(front.name).toBe('Alzado');
  });

  it('usa escalas normalizadas', () => {
    expect([0.4, 1, 7, 26, 61, 180].map(pickScale)).toEqual([1, 1, 10, 30, 75, 200]);
  });

  it('el corte de la planta saca lo que está arriba y se marca en el alzado', async () => {
    const { g, spec } = await line();
    const pipe = g.addPipe(v(0, 2000, 5000), v(3000, 2000, 5000), spec.findPipe(4)!);
    const full = pipingBodies(g, null, null);
    const cut = pipingBodies(g, null, { min: [-Infinity, -Infinity, -Infinity], max: [Infinity, Infinity, 2000] });
    expect(full.some((b) => b.id === pipe.id)).toBe(true);
    expect(cut.some((b) => b.id === pipe.id)).toBe(false);
    const riser = cut.find((b) => b.axis?.cutB || b.axis?.cutA)!;
    expect(Math.max(riser.axis!.a.z, riser.axis!.b.z)).toBeCloseTo(2000);

    const [sheet] = buildOrthoSheets(g, { cuts: { PLANTA: 2000 } });
    expect(texts(sheet)).toContain('PLANTA · CORTE A-A');
    expect(texts(sheet).filter((t) => t === 'A').length).toBeGreaterThanOrEqual(2);
    expect(sheet.prims.some((p) => p.layer === 'HATCH')).toBe(true);
  });

  it('las vistas quedan alineadas en primer diedro y los equipos aparecen con su tag', async () => {
    const { g } = await line();
    const equipment = [createEquipmentFromPreset('vertical_tank', 0, [-2000, 0, 0]), { ...createEquipmentFromPreset('pipe_rack', 0), visible: false }];
    const [s] = buildOrthoSheets(g, { equipment });
    const title = (t: string) => s.prims.find((p) => p.k === 'text' && p.s.startsWith(t) && p.size === 2.9) as { p: [number, number] };
    expect(title('PLANTA').p[1]).toBeLessThan(title('ALZADO').p[1]);
    expect(title('PERFIL').p[0]).toBeGreaterThan(title('ALZADO').p[0]);
    expect(texts(s)).toContain('TK-101');
    expect(texts(s)).not.toContain('PR-101');
    expect(size(s, 'SUPPORT').w).toBeGreaterThan(0);
  });

  it('el skid completo entra en la hoja, sin textos encimados y con cada línea rotulada', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const files = listFixtures('pcf/acido', '.pcf').map((name) => ({ name, content: readFixtureText('pcf/acido', name) }));
    const g = PcfImporter.importBatch(files, { specReader: spec, activeSpec: 'AES-CS150-A53' }).graph;
    for (const paper of ['A3', 'A4'] as const) {
      for (const separate of [false, true]) {
        // En A4 las tablas no entran al costado: van en una hoja aparte, una sola vez aunque haya tres vistas
        const all = buildOrthoSheets(g, { paper, separate });
        const sheets = all.filter((s) => !/ [B-Z]$/.test(s.name));
        expect(sheets).toHaveLength(separate ? 3 : 1);
        expect(all.length - sheets.length).toBe(paper === 'A4' ? 1 : 0);
        const column = paper === 'A4' ? 0 : 110;
        for (const s of sheets) {
          expect(countOverlaps(s, column).onText).toBe(0);
          for (const p of s.prims) {
            if (p.k !== 'poly' || (p.layer !== 'PIPE' && p.layer !== 'SYMBOL')) continue;
            for (const [x, y] of p.pts) expect(x > 9 && x < s.width - 9 - column && y > 9 && y < s.height - 9).toBe(true);
          }
        }
      }
    }
    const tags = texts(buildOrthoSheets(g)[0]);
    // En A3 entran todas las válvulas en su tabla
    expect(tags).toContain(VALVE_TITLE);
    expect(tags.filter((t) => t.startsWith('VALV'))).toHaveLength(valveRows([...g.components.values()]).length);
    for (const c of g.components.values()) if (c.type === 'PIPE') expect(tags.some((t) => t.startsWith(`${c.parameters.lineNumber} ·`))).toBe(true);
  });

  it('en A3 la tabla ubica todos los soportes del skid, también con lista de materiales', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const files = listFixtures('pcf/acido', '.pcf').map((name) => ({ name, content: readFixtureText('pcf/acido', name) }));
    const g = PcfImporter.importBatch(files, { specReader: spec, activeSpec: 'AES-CS150-A53' }).graph;
    for (const c of [...g.components.values()]) {
      const mm = c.type === 'PIPE' ? c.ports[0].position.distanceTo(c.ports[1].position) : 0;
      if (mm > 500) g.addSupport(c.id, mm / 2, 'APOYO');
    }
    const marks = g.liveSupports().map((_, i) => `S${i + 1}`);
    expect(marks.length).toBeGreaterThan(10);
    for (const showBom of [false, true]) {
      const sheets = buildOrthoSheets(g, { paper: 'A3', showBom });
      for (const s of sheets) expect(countOverlaps(s, 0).onText, s.name).toBe(0);
      const cells = sheets.flatMap((s) => s.prims.flatMap((p) => (p.k === 'text' && p.layer === 'TABLE_TEXT' ? [p.s] : [])));
      expect(cells).toEqual(expect.arrayContaining(marks));
      if (showBom) expect(sheets.flatMap(texts)).toContain('MATERIALES (BOM)');
    }
  });

  it('geometría: vértice del codo, contorno convexo y recorte de un segmento', async () => {
    const { r } = await line();
    expect(elbowVertex(r.elbow).distanceTo(v(3000, 0, 1000))).toBeLessThan(0.01);
    expect(convexHull([[0, 0], [2, 0], [1, 1], [2, 2], [0, 2], [1, 0]])).toHaveLength(4);
    expect(cylinder(v(0, 0, 0), v(0, 0, 10), 5).every((p) => Math.abs(Math.hypot(p.x, p.y) - 5) < 1e-9)).toBe(true);
    const box = { min: [0, -1, -1] as [number, number, number], max: [5, 1, 1] as [number, number, number] };
    const cut = clipSegment(v(-5, 0, 0), v(10, 0, 0), box)!;
    expect([cut.a.x, cut.b.x, cut.cutA, cut.cutB]).toEqual([0, 5, true, true]);
    expect(clipSegment(v(-5, 3, 0), v(10, 3, 0), box)).toBeNull();
  });

  it('sin piezas no arma hojas', () => {
    expect(buildOrthoSheets(new PipingGraph('AES-CS150-A53', 4))).toEqual([]);
  });
});
