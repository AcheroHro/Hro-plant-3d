import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadSpec } from '../../__tests__/fixtures';
import { SheetBuilder } from '../../core/drawings/sheetBuilder';
import { buildIsoSheets } from '../../core/drawings/isoSheet';
import { computeSpools } from '../../core/spools/spoolEngine';
import { ISO_CORNERS } from '../../viewport/ViewCube';
import { usePipingStore } from '../usePipingStore';

const S = () => usePipingStore.getState();
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const trace = (dir: THREE.Vector3, mm: number) => {
  usePipingStore.setState({ activeDirection: dir, numpadValue: String(mm) });
  S().applyRouting();
};
const all = () => [...S().graph.components.values()];
const pipes = () => all().filter((c) => c.type === 'PIPE');
const len = (c: { ports: { position: THREE.Vector3 }[] }) => c.ports[0].position.distanceTo(c.ports[1].position);

beforeEach(async () => {
  usePipingStore.setState({ specReader: await loadSpec('RCI1'), specCode: 'RCI1', nominalDiameter: 2, turnAngleDeg: null });
  S().loadGraphState(null);
});

describe('Trazar', () => {
  it('girar desde la boca del inicio acorta el caño por ese lado, sin destruirlo', () => {
    trace(v(1, 0, 0), 3000);
    const first = pipes()[0];
    first.parameters.lineNumber = 'L-VIEJA';
    S().setSelectedPortId(first.ports[0].id);
    trace(v(0, 1, 0), 1000);
    expect(all().map((c) => c.type).sort()).toEqual(['ELBOW', 'PIPE', 'PIPE']);
    const kept = S().graph.components.get(first.id)!;
    expect(kept.ports[1].position.x).toBeCloseTo(3000, 3);
    expect(len(kept)).toBeGreaterThan(2900);
    expect(len(kept)).toBeLessThan(3000);
    // El vértice queda donde estaba la boca y el tramo nuevo mide lo pedido
    expect(S().graph.ports.get(S().selectedPortId!)!.position.distanceTo(v(0, 1000, 0))).toBeLessThan(0.01);
    expect(S().graph.joints.size).toBe(2);
    // Lo nuevo es de la línea que continúa, no de la activa
    expect(new Set(all().map((c) => c.parameters.lineNumber))).toEqual(new Set(['L-VIEJA']));
  });

  it('seguir derecho estira el caño; recién al pasar de una barra agrega otro', () => {
    trace(v(1, 0, 0), 3000);
    trace(v(1, 0, 0), 1000);
    expect(pipes().map(len)).toEqual([4000]);
    trace(v(1, 0, 0), 3000);
    expect(pipes().map(len)).toEqual([4000, 3000]);
    S().undo();
    S().undo();
    expect(pipes().map(len)).toEqual([3000]);
  });

  it('un olet en la punta no queda en el aire: el codo va después del caño', () => {
    trace(v(1, 0, 0), 2000);
    const pipe = pipes()[0];
    const end = pipe.ports[1].id;
    S().addBranchOnPipe(pipe.id, 1980, v(0, 0, 1), 1);
    S().setSelectedPortId(end);
    trace(v(0, 1, 0), 1000);
    const olet = all().find((c) => c.type === 'OLET')!;
    expect(S().graph.oletHost(olet)?.id).toBe(pipe.id);
    expect(len(pipe)).toBeCloseTo(2000, 3);
  });

  it('el desvío termina en un caño que se puede seguir, sin soldadura de más', () => {
    trace(v(1, 0, 0), 2000);
    S().applyOffset(v(0, 400, 300), 45);
    expect(S().statusMessage).toContain('Desvío de 500 mm');
    trace(v(1, 0, 0), 1500);
    expect(pipes()).toHaveLength(3);
  });
});

describe('Hoja de spool', () => {
  it('lista todas las soldaduras, en columnas si hace falta', () => {
    for (let i = 0; i < 9; i++) trace(i % 2 ? v(0, 1, 0) : v(1, 0, 0), 800);
    const spool = computeSpools(S().graph).spools[0];
    const welds = [...spool.shopWelds, ...spool.fieldWelds];
    expect(welds.length).toBeGreaterThan(11);
    const sheets = buildIsoSheets(S().graph, { spoolIds: [spool.id] });
    const table = sheets[sheets.length - 1].prims.flatMap((p) => (p.k === 'text' && p.layer === 'TABLE_TEXT' ? [p.s] : []));
    for (const w of welds) expect(table).toContain(w.number);
  });
});

describe('Rótulos y vistas', () => {
  it('un rótulo opcional se omite si no hay dónde ponerlo; uno obligatorio nunca', () => {
    const b = new SheetBuilder(60, 60, { x0: 0, y0: 0, x1: 60, y1: 60 });
    b.reserve({ c: [30, 30], hw: 30, hh: 30, ang: 0 });
    expect(b.placeIfFits([30, 30], 8, 1.5)).toBeNull();
    expect(b.place([30, 30], 8, 1.5)).toBeTruthy();
  });

  it('las isométricas SO, SE, NO y NE miran desde donde dicen', () => {
    // La cámara va a (sen azimut, cos azimut): +X es el este y +Y el norte
    const from = Object.fromEntries(ISO_CORNERS.map((c) => [c.label, [Math.sign(Math.sin(c.azimuth)), Math.sign(Math.cos(c.azimuth))]]));
    expect(from).toEqual({ SO: [-1, -1], SE: [1, -1], NO: [-1, 1], NE: [1, 1] });
  });
});
