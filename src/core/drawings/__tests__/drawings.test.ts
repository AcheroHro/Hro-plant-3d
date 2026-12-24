import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { computeSpools } from '../../spools/spoolEngine';
import { buildIsoSheets } from '../isoSheet';
import { sheetsToPdf } from '../pdfWriter';
import { sheetToSvg } from '../svgWriter';
import { drawnLength, straightRuns } from '../isoLayout';
import { usePipingStore } from '../../../store/usePipingStore';
import { Sheet } from '../sheet';
import { readFixtureText, loadSpec } from '../../../__tests__/fixtures';

const texts = (s: Sheet, layer?: string) =>
  s.prims.filter((p): p is Extract<typeof p, { k: 'text' }> => p.k === 'text' && (!layer || p.layer === layer)).map((p) => p.s);

async function l01() {
  const spec = await loadSpec('AES-CS150-A53');
  return PcfImporter.importFromPcf(readFixtureText('pcf/acido', 'L01.pcf'), spec).graph;
}

describe('Isométricos', () => {
  it('L01: hoja de línea + una por spool, numeradas, con rótulo y lista de materiales', async () => {
    const g = await l01();
    const spools = computeSpools(g).spools;
    const sheets = buildIsoSheets(g, { project: 'SKID ACIDO', revision: 'B' });
    // La línea completa tiene 38 piezas: se reparte en tres hojas para que se lea
    const lineNames = ['Línea 1', 'Línea 2', 'Línea 3'];
    expect(sheets.map((s) => s.name)).toEqual([...lineNames, ...spools.map((s) => s.id.replace(/^.*-(SP\d+)$/, '$1'))]);
    // Entera en una sola hoja no le entran las tablas: van completas en la B
    expect(buildIsoSheets(g, { splitLine: false }).map((s) => s.name).slice(0, 3)).toEqual(['Línea A', 'Línea B', 'SP01']);
    const t0 = texts(sheets[0]);
    expect(t0).toContain('ISOMÉTRICO DE LÍNEA (1 de 3)');
    expect(t0).toContain('SKID ACIDO');
    expect(t0).toContain(`1 / ${sheets.length}`);
    expect(texts(sheets[sheets.length - 1])).toContain(`${sheets.length} / ${sheets.length}`);
    expect(t0.some((s) => s.startsWith('VALV. ESFERICA 2"'))).toBe(true);
    // Todo dentro de la hoja
    for (const s of sheets) {
      for (const p of s.prims) {
        const pts = p.k === 'line' ? [p.a, p.b] : p.k === 'poly' ? p.pts : p.k === 'circle' ? [p.c] : [p.p];
        for (const [x, y] of pts) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(s.width);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(s.height);
        }
      }
    }
  });

  it('con varias líneas sale un isométrico por número de línea, con su propio rótulo', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = PcfImporter.importBatch(
      ['L02', 'L01'].map((n) => ({ name: `${n}.pcf`, content: readFixtureText('pcf/acido', `${n}.pcf`) })),
      { specReader: spec }
    ).graph;
    const nums = [...new Set([...g.components.values()].map((c) => c.parameters.lineNumber))].sort();
    expect(nums).toHaveLength(2);
    const sheets = buildIsoSheets(g, { spoolIds: [] });
    for (const s of sheets) {
      const mine = nums.filter((n) => s.name.startsWith(n!));
      expect(mine, s.name).toHaveLength(1);
      expect(texts(s).some((x) => x.startsWith(`ISOMÉTRICO DE LÍNEA ${mine[0]}`))).toBe(true);
      expect(texts(s)).toContain(mine[0]);
      expect(texts(s)).not.toContain('2 líneas');
    }
    expect(new Set(sheets.map((s) => s.name)).size).toBe(sheets.length);
    const spoolNames = buildIsoSheets(g, { includeLine: false }).map((s) => s.name);
    expect(new Set(spoolNames).size).toBe(spoolNames.length);
  });

  it('las cotas muestran medidas reales: cara a cara de bridas SO en SP01 = 242 mm', async () => {
    const g = await l01();
    const sp01 = buildIsoSheets(g, { includeLine: false, spoolIds: ['SKA-L01-SP01'] })[0];
    expect(texts(sp01)).toContain('SPOOL SKA-L01-SP01');
    expect(texts(sp01, 'DIM')).toContain('242');
    // Corte del niple y sus soldaduras
    expect(texts(sp01)).toContain('N-01');
    expect(texts(sp01).filter((s) => /^SW-00[12]$/.test(s))).toHaveLength(4); // en el dibujo y en la tabla
  });

  it('codo con soldadura de campo FFW: cotas a centro de codo y marca de campo', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = new PipingGraph('AES-CS150-A53', 2);
    g.activeLineNumber = 'L-300';
    const r = g.routeTurnWithElbow(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(1000, 0, 0),
      new THREE.Vector3(1000, 0, 800),
      spec.findPipe(2)!,
      spec.findElbow(2, 90)!
    );
    g.setFieldWeld(r.jointOut.id, 'FFW', 100);
    const [line] = buildIsoSheets(g, { spoolIds: [] });
    const dims = texts(line, 'DIM');
    expect(dims).toContain('1000');
    // La soldadura de campo es punto de cota: 38 (centro del codo a la soldadura) + 762 = 800
    expect(dims).toContain('38');
    expect(dims).toContain('762');
    expect(texts(line, 'FIELD')).toContain('FFW-001 +100');
  });

  it('la isometría sin escala agranda lo corto y achica lo largo', () => {
    expect(drawnLength(6)).toBe(30);
    expect(drawnLength(3000)).toBeLessThan(500);
    expect(drawnLength(3000)).toBeGreaterThan(drawnLength(300));
  });

  it('PDF válido: tabla xref correcta, una página por hoja y acentos en WinAnsi', async () => {
    const g = await l01();
    const sheets = buildIsoSheets(g, { project: 'Regeneración ácido' });
    const pdf = sheetsToPdf(sheets);
    const text = Array.from(pdf, (b) => String.fromCharCode(b)).join('');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    const xref = parseInt(text.match(/startxref\n(\d+)/)![1], 10);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    const offsets = text.slice(xref).match(/(\d{10}) 00000 n/g)!.map((m) => parseInt(m, 10));
    offsets.forEach((o, i) => expect(text.slice(o, o + 12)).toMatch(new RegExp(`^${i + 1} 0 obj`)));
    expect(text).toContain(`/Count ${sheets.length}`);
    expect(text).toContain('(Regeneraci\xf3n \xe1cido)');
    expect(sheetToSvg(sheets[0])).toContain('<svg');
  });

  it('codo de 45°: un solo triángulo por tramo recto, desde el centro del codo y sin cortarse en la soldadura', async () => {
    const S = () => usePipingStore.getState();
    usePipingStore.setState({ specReader: await loadSpec('RCI1'), specCode: 'RCI1', nominalDiameter: 2 });
    S().loadGraphState(null);
    const d = Math.SQRT1_2;
    // El último tramo no entra en la misma barra: va otro caño, con su soldadura en línea
    for (const [x, y, mm] of [[1, 0, 1000], [0, 1, 1000], [d, d, 1000], [d, d, 5500]]) {
      usePipingStore.setState({ activeDirection: new THREE.Vector3(x, y, 0), numpadValue: String(mm), turnAngleDeg: null });
      S().applyRouting();
    }
    const types = [...S().graph.components.values()].map((c) => c.type).sort();
    expect(types).toEqual(['ELBOW', 'ELBOW', 'PIPE', 'PIPE', 'PIPE', 'PIPE']);
    const vertex = new THREE.Vector3(1000, 1000, 0);
    const skew = straightRuns(S().graph, [...S().graph.components.values()]).filter((r) => Math.abs(r.dir.x * r.dir.y) > 0.1);
    expect(skew).toHaveLength(1);
    expect(Math.min(skew[0].a.distanceTo(vertex), skew[0].b.distanceTo(vertex))).toBeLessThan(0.5);
    const labels = texts(buildIsoSheets(S().graph, { spoolIds: [] })[0]).filter((t) => /^d[EN] /.test(t));
    expect(labels.sort()).toEqual(['dE 4596', 'dN 4596']);
  });

  it('estilo Plant 3D: dibuja soportes acotados, triángulos de desvío, Norte rotativo y tema color/mono', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = new PipingGraph('AES-CS150-A53', 2);
    g.activeLineNumber = 'L-500';
    const pipeSpec = spec.findPipe(2)!;
    // Tramo recto con soporte en el medio + tramo inclinado (desvío 3D)
    const p1 = g.addPipe(new THREE.Vector3(0, 0, 0), new THREE.Vector3(2000, 0, 0), pipeSpec);
    const sup = g.addSupport(p1.id, 800, 'APOYO');
    sup.tag = 'SUP-01';
    g.addPipe(new THREE.Vector3(2000, 0, 0), new THREE.Vector3(2800, 600, 400), pipeSpec);

    const [sheetColor] = buildIsoSheets(g, { spoolIds: [], theme: 'plant3d', north: 'NW', insulationMm: 50 });
    expect(sheetColor.prims.some((p) => p.layer === 'SUPPORT')).toBe(true);
    expect(sheetColor.prims.some((p) => p.layer === 'HATCH')).toBe(true);
    expect(texts(sheetColor)).toContain('EXTREMO LIBRE');
    expect(texts(sheetColor)).toContain('Sch/Cl');
    expect(texts(sheetColor)).toContain('50 mm');
    expect(texts(sheetColor, 'SUPPORT')).toContain('SUP-01');
    // Cota al soporte (800 mm y 1200 mm) más cota total del tramo (2000 mm)
    const dims = texts(sheetColor, 'DIM');
    expect(dims).toContain('800');
    expect(dims).toContain('1200');
    expect(dims).toContain('2000');

    const svgPlant = sheetToSvg(sheetColor);
    expect(svgPlant).toContain('rgb(199,48,20)'); // cañería estilo Plant 3D
    const [sheetMono] = buildIsoSheets(g, { spoolIds: [], theme: 'mono', north: 'SE' });
    const svgMono = sheetToSvg(sheetMono);
    expect(svgMono).not.toContain('rgb(199,48,20)');
  });

  it('diferencia soldaduras SW (copa en U Plant 3D), BW (punto a tope) y bridas Slip-On vs Weld Neck', async () => {
    const g = await l01();
    // SP02 tiene TEE SW (TESW) + 2 bridas Slip-On (FLSO)
    const [sp02] = buildIsoSheets(g, { includeLine: false, spoolIds: ['SKA-L01-SP02'] });
    const swCups = sp02.prims.filter((p) => p.k === 'poly' && p.layer === 'WELD' && !p.closed && p.pts.length === 4);
    expect(swCups.length).toBeGreaterThanOrEqual(3); // 3 bocas SW de la Tee TESW
    const soFillets = sp02.prims.filter((p) => p.k === 'poly' && p.layer === 'WELD' && p.closed && p.fill && p.pts.length === 3);
    expect(soFillets.length).toBeGreaterThanOrEqual(4); // 2 triángulos de filete por cada brida Slip-On
    const swDots = sp02.prims.filter((p) => p.k === 'circle' && p.layer === 'WELD' && p.fill && Math.abs(p.r - 0.55) < 0.05);
    expect(swDots.length).toBeGreaterThanOrEqual(2);

    // SP06 tiene una brida Weld Neck (FLWN -> punto BW) y una brida Slip-On (FLSO -> doble filete)
    const [sp06] = buildIsoSheets(g, { includeLine: false, spoolIds: ['SKA-L01-SP06'] });
    const bwDotsSp06 = sp06.prims.filter((p) => p.k === 'circle' && p.layer === 'WELD' && p.fill && p.r >= 0.8);
    const soFilletsSp06 = sp06.prims.filter((p) => p.k === 'poly' && p.layer === 'WELD' && p.closed && p.fill && p.pts.length === 3);
    expect(bwDotsSp06.length).toBe(1); // solo la soldadura BW de la brida WN
    expect(soFilletsSp06.length).toBe(2); // par de triángulos de filete de la brida SO
  });
});
