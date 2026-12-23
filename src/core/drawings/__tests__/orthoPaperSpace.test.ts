import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfImporter } from '../../importers/PcfImporter';
import { createEquipmentFromPreset } from '../../equipment/equipmentCatalog';
import { createStructureFromPreset } from '../../structure/structureCatalog';
import { listFixtures, loadSpec, readFixtureText } from '../../../__tests__/fixtures';
import { buildOrthoSheets, orthoColumnWidth, OrthoDocKind } from '../orthoSheet';
import { sheetsToDxf } from '../dxfWriter';
import { PAPER, PaperSize, Sheet } from '../sheet';
import { countOverlaps } from './overlapAudit';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const texts = (s: Sheet) => s.prims.flatMap((p) => (p.k === 'text' ? [p.s] : []));

function assertInsidePaper(s: Sheet) {
  for (const p of s.prims) {
    const pts = p.k === 'line' ? [p.a, p.b] : p.k === 'poly' ? p.pts : p.k === 'circle' ? [p.c] : [p.p];
    for (const [x, y] of pts) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(s.width + 0.01);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(s.height + 0.01);
    }
  }
}

describe('Planos Ortogonales 2D en Espacio Papel (Paper Space)', () => {
  it('soporta formatos A4/A3/A2/A1 y plantillas GA/Planta/Cortes/Detalles sin textos encimados', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const g = new PipingGraph('AES-CS150-A53', 4);
    g.activeLineNumber = 'L-200';
    const p4 = spec.findPipe(4)!;
    const e90 = spec.findElbow(4, 90)!;
    const flg = spec.findFlange(4)!;
    const vlv = spec.findValve(4)!;
    const gsk = spec.findGasket(4);
    const blt = spec.findBoltSet(4);

    const turn = g.routeTurnWithElbow(v(0, 0, 1200), v(2600, 0, 1200), v(2600, 0, 2800), p4, e90);
    const f1 = g.addFlange(turn.outgoingPipe.ports[1], flg, gsk, blt);
    g.addValve(f1.ports[1], vlv, gsk, blt);

    const equipment = [
      createEquipmentFromPreset('vertical_tank', 0, [-1800, 0, 0]),
      createEquipmentFromPreset('pipe_rack', 0, [1300, 0, 0])
    ];
    const structures = [
      createStructureFromPreset('column', 0, { tag: 'COL-101', position: [0, -1000, 0], heightMm: 3600 }),
      createStructureFromPreset('beam', 0, { tag: 'BM-101', position: [1300, -1000, 3600], lengthMm: 2600 })
    ];

    const papers: PaperSize[] = ['A4', 'A3', 'A2', 'A1'];
    const kinds: OrthoDocKind[] = ['ga', 'plan', 'section', 'detail'];

    for (const paper of papers) {
      for (const docKind of kinds) {
        const sheets = buildOrthoSheets(g, {
          paper,
          docKind,
          equipment,
          structures,
          showGrid: true,
          showBom: true,
          cuts: docKind === 'section' ? { PLANTA: 2000 } : undefined,
          project: 'PLANTA PILOTO',
          drawingNumber: 'ORT-200-01'
        });
        expect(sheets.length).toBeGreaterThanOrEqual(1);
        const s = sheets[0];
        expect(s.width).toBe(PAPER[paper].width);
        expect(s.height).toBe(PAPER[paper].height);
        assertInsidePaper(s);
        expect(countOverlaps(s, orthoColumnWidth(paper)).onText).toBe(0);
      }
    }

    // Disposición General A3: 3 vistas + VISTA 3D + REVISIONES + N.P.T. + BOM
    const [ga] = buildOrthoSheets(g, {
      paper: 'A3',
      docKind: 'ga',
      equipment,
      structures,
      showGrid: true,
      showBom: true,
      project: 'PLANTA PILOTO'
    });
    const gaTexts = texts(ga);
    expect(gaTexts.some((t) => t.startsWith('PLANTA'))).toBe(true);
    expect(gaTexts.some((t) => t.startsWith('ALZADO'))).toBe(true);
    expect(gaTexts.some((t) => t.startsWith('PERFIL'))).toBe(true);
    expect(gaTexts.some((t) => t.startsWith('VISTA 3D'))).toBe(true);
    expect(gaTexts).toContain('REVISIONES');
    expect(gaTexts).toContain('MATERIALES (BOM)');
    expect(gaTexts.some((t) => /^1:\d+$/.test(t))).toBe(true);
    expect(gaTexts).toContain('N.P.T. +/-0');
    expect(gaTexts).toContain('1');
    expect(gaTexts).toContain('A');

    // Cortes y Elevaciones: marcas de corte, HATCH y N.P.T.
    const [sec] = buildOrthoSheets(g, {
      paper: 'A3',
      docKind: 'section',
      equipment,
      structures,
      cuts: { PLANTA: 2000 }
    });
    expect(texts(sec).some((t) => t.includes('CORTE A-A'))).toBe(true);
    expect(sec.prims.some((p) => p.layer === 'HATCH')).toBe(true);
    expect(texts(sec)).toContain('N.P.T. +/-0');

    // Detalle D1: escala ampliada mayor o igual a la vista general
    const [det] = buildOrthoSheets(g, {
      paper: 'A3',
      docKind: 'detail',
      equipment,
      structures,
      detailZoom: 3
    });
    const detTexts = texts(det);
    expect(detTexts).toContain('DETALLE D1');
    expect(detTexts.some((t) => t.startsWith('DETALLE D1 (AMPLIADO)'))).toBe(true);
    const mainDen = Number(detTexts.find((t) => /^1:\d+$/.test(t))!.slice(2));
    const escDens = detTexts.filter((t) => /^ESC\. 1:\d+$/.test(t)).map((t) => Number(t.slice(7)));
    expect(Math.min(...escDens)).toBeLessThanOrEqual(mainDen);
  });

  it('skid real de 15 líneas (pcf/acido) en GA A2/A3 y Detalle A3: cero textos encimados', async () => {
    const spec = await loadSpec('AES-CS150-A53');
    const files = listFixtures('pcf/acido', '.pcf').map((name) => ({ name, content: readFixtureText('pcf/acido', name) }));
    const g = PcfImporter.importBatch(files, { specReader: spec, activeSpec: 'AES-CS150-A53' }).graph;

    for (const [paper, docKind] of [
      ['A2', 'ga'],
      ['A3', 'ga'],
      ['A3', 'detail']
    ] as const) {
      const [s] = buildOrthoSheets(g, { paper, docKind, showGrid: true, showBom: true });
      assertInsidePaper(s);
      expect(countOverlaps(s, orthoColumnWidth(paper)).onText).toBe(0);
    }
  });

  it('sheetsToDxf recorta en 2D líneas ocultas detrás de máscaras MASK y conserva las 13 capas', () => {
    const sheet: Sheet = {
      name: 'Prueba Ocultas',
      width: 200,
      height: 150,
      prims: [
        { k: 'line', a: [10, 50], b: [90, 50], w: 0.3, layer: 'PIPE' },
        {
          k: 'poly',
          pts: [
            [35, 35],
            [65, 35],
            [65, 65],
            [35, 65]
          ],
          closed: true,
          w: 0,
          layer: 'MASK',
          fill: true
        }
      ]
    };

    const dxf = sheetsToDxf([sheet]);
    expect(dxf).toContain('AC1009');
    expect(dxf).not.toContain('\nMASK\n');
    for (const layer of ['FRAME', 'PIPE', 'SYMBOL', 'DIM', 'TEXT', 'WELD', 'FIELD', 'SUPPORT', 'HATCH', 'TABLE', 'TABLE_TEXT', 'FADED', 'REVISION']) {
      expect(dxf).toContain(`\n${layer}\n`);
    }

    // Extraer los segmentos LINE emitidos en capa PIPE: deben quedar 2 (10->35 y 65->90)
    const tokens = dxf.trim().split('\n');
    const pipeSegs: [number, number, number, number][] = [];
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === 'LINE' && tokens[i + 2] === 'PIPE') {
        const x1 = Number(tokens[i + 4]);
        const y1 = Number(tokens[i + 6]);
        const x2 = Number(tokens[i + 10]);
        const y2 = Number(tokens[i + 12]);
        pipeSegs.push([x1, y1, x2, y2]);
      }
    }
    expect(pipeSegs).toHaveLength(2);
    expect(pipeSegs[0][0]).toBeCloseTo(10, 2);
    expect(pipeSegs[0][2]).toBeCloseTo(35, 2);
    expect(pipeSegs[1][0]).toBeCloseTo(65, 2);
    expect(pipeSegs[1][2]).toBeCloseTo(90, 2);
  });
});
