import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { loadSpec } from '../../../__tests__/fixtures';
import { usePipingStore } from '../../../store/usePipingStore';
import { PipingGraph } from '../../graph/PipingGraph';
import { PcfExporter } from '../../exporters/PcfExporter';
import { PcfImporter } from '../../importers/PcfImporter';
import { validateModel } from '../../validation/validateModel';
import { buildComponentObject } from '../../../viewport/buildComponentMesh';
import { buildIsoSheets } from '../../drawings/isoSheet';
import { buildPaletteItems } from '../paletteItems';
import { mountableInstruments } from '../instruments';
import type { SpecDatabaseReader } from '../SpecDatabaseReader';

const st = () => usePipingStore.getState();
let instruments: SpecDatabaseReader[];

/** Línea recta en +X con CS150 */
async function line(nd: number, mm = 3000, spec = 'CS150') {
  const reader = await loadSpec(spec);
  instruments = [await loadSpec('Instrumentation_Imperial'), await loadSpec('Instrumentation_Metric')];
  const g = new PipingGraph(spec, nd);
  const pipe = g.addPipe(new THREE.Vector3(0, 0, 0), new THREE.Vector3(mm, 0, 0), reader.findPipe(nd)!, mm);
  usePipingStore.setState({ graph: g, specReader: reader, specCode: spec, nominalDiameter: nd, instrumentReaders: instruments, selectedPortId: pipe.ports[1].id, selectedComponentId: null });
  return { g, pipe, reader };
}
const ofType = (t: string) => [...st().graph.components.values()].filter((c) => c.type === t);
const errors = () => validateModel(st().graph).filter((i) => i.severity !== 'info');
const pick = (id: string) => {
  const { graph, specReader, selectedPortId, nominalDiameter } = st();
  const item = buildPaletteItems(specReader!, nominalDiameter, graph.ports.get(selectedPortId!), instruments).find((i) => i.id === id);
  if (item) st().insertFitting(item.insert.type, item.insert.options);
  return item;
};

describe('Instrumentos en la línea', () => {
  beforeEach(() => usePipingStore.setState({ graph: new PipingGraph('CS150', 2) }));

  it('caudalímetro de 4": entra con dos bridas de CS150, juntas y la clase que corresponde', async () => {
    await line(4);
    expect(pick('instrument:flow')).toBeTruthy();
    const [meter] = ofType('INSTRUMENT');
    expect(meter.specCode).toBe('Instrumentation_Imperial');
    expect(meter.parameters.pressureClass).toBe('150');
    expect(ofType('FLANGE')).toHaveLength(2);
    expect(ofType('FLANGE').every((f) => f.specCode === 'CS150')).toBe(true);
    expect([...st().graph.joints.values()].filter((j) => j.type === 'FLANGED')).toHaveLength(2);
    expect(errors()).toEqual([]);
    // Sigue la línea del otro lado
    expect(st().selectedPortId).toBeTruthy();
    st().undo();
    expect(ofType('INSTRUMENT')).toHaveLength(0);
    expect(ofType('FLANGE')).toHaveLength(0);
  });

  it('intercalado en un caño no mueve los extremos', async () => {
    const { pipe } = await line(4);
    usePipingStore.setState({ selectedComponentId: pipe.id });
    st().splitSelectedPipeWithFitting('INSTRUMENT', 1500);
    expect(ofType('INSTRUMENT')).toHaveLength(1);
    const xs = ofType('PIPE').flatMap((c) => c.ports.map((p) => p.position.x));
    expect(Math.min(...xs)).toBeCloseTo(0, 3);
    expect(Math.max(...xs)).toBeCloseTo(3000, 3);
    expect(st().graph.getOpenPorts()).toHaveLength(2);
    expect(errors()).toEqual([]);
  });

  it('solo se ofrece lo que se puede montar', async () => {
    const { reader } = await line(4);
    const at4 = mountableInstruments(reader, instruments, 4, { plantEndType: 'PL' });
    expect(at4.length).toBeGreaterThan(0);
    // CS150 no tiene bridas 300 ni PN; en 4" no hay manómetros
    expect(at4.every((o) => o.inline && (o.part.pressureClass ?? o.part.ports[0].pressureClass) === '150')).toBe(true);
    const half = mountableInstruments(reader, instruments, 0.5, { plantEndType: 'PL' }).filter((o) => o.kind === 'pressure');
    const ends = half.map((o) => o.part.ports[0].endType);
    expect(ends).toContain('THDF');
    expect(ends).not.toContain('THDM');
    expect(mountableInstruments(reader, instruments, 0.5, { plantEndType: 'THDF' }).some((o) => o.part.ports[0].endType === 'THDM')).toBe(true);
    // Spec sin bridas
    const thd = await loadSpec('AES-THD3000');
    expect(mountableInstruments(thd, instruments, 2, { plantEndType: 'PL' })).toEqual([]);
  });

  it('manómetro de 1/2" en la punta: la cierra, y el PCF lo devuelve igual', async () => {
    await line(0.5, 300);
    expect(pick('instrument:pressure')).toBeTruthy();
    const [gauge] = ofType('INSTRUMENT');
    expect(gauge.ports).toHaveLength(1);
    expect(gauge.ports[0].connectedJointId).toBeTruthy();
    expect(errors()).toEqual([]);

    const pcf = PcfExporter.exportToPcf(st().graph);
    expect(pcf).toContain('INSTRUMENT-DIAL');
    const back = PcfImporter.importFromPcf(pcf).graph;
    const again = [...back.components.values()].find((c) => c.type === 'INSTRUMENT')!;
    expect(again.ports).toHaveLength(1);
    expect(again.ports[0].connectedJointId).toBeTruthy();
    expect(again.ports[0].direction.distanceTo(gauge.ports[0].direction)).toBeLessThan(1e-3);
  });

  it('manómetro bridado: brida, junta y una sola unión bridada', async () => {
    const { reader } = await line(0.5, 300);
    const o = mountableInstruments(reader, instruments, 0.5, { plantEndType: 'PL' }).find((x) => x.kind === 'pressure' && x.part.ports[0].endType === 'FL')!;
    st().insertFitting('INSTRUMENT', { familyId: o.part.familyId, fromSpec: o.reader.specName });
    expect(ofType('INSTRUMENT')).toHaveLength(1);
    expect(ofType('FLANGE')).toHaveLength(1);
    expect(errors()).toEqual([]);
  });

  it.each([3, 6])('manómetro armado de un toque sobre un caño de %s", en un solo Deshacer', async (nd) => {
    const { pipe } = await line(nd);
    st().addDrainOrVent(pipe.id, 1500, 'manometro');
    expect(st().statusMessage).toContain('manómetro');
    expect(ofType('INSTRUMENT')).toHaveLength(1);
    expect(ofType('VALVE')).toHaveLength(1);
    const [g] = ofType('INSTRUMENT');
    expect(g.ports[0].direction.z).toBeCloseTo(-1, 5);
    expect(errors()).toEqual([]);
    st().undo();
    expect([...st().graph.components.values()].map((c) => c.type)).toEqual(['PIPE']);
  });

  it('se dibuja en 3D con las medidas de la spec y en el isométrico con sus letras', async () => {
    const { pipe } = await line(4);
    st().addDrainOrVent(pipe.id, 1500, 'manometro');
    usePipingStore.setState({ selectedPortId: st().graph.components.get(pipe.id)?.ports[1].id ?? st().graph.getOpenPorts()[1].id, nominalDiameter: 4 });
    pick('instrument:flow');
    const m = new THREE.MeshBasicMaterial();
    const materials = { pipe: m, fitting: m, tee: m, flange: m, valve: m, trim: m };
    const gauge = ofType('INSTRUMENT').find((c) => c.ports.length === 1)!;
    const obj = buildComponentObject(gauge, { materials, pick: (x) => x })!;
    const size = new THREE.Box3().setFromObject(obj, true).getSize(new THREE.Vector3());
    // Esfera de 5,5" mirando al sur; de fondo manda su brida de 3/4" (98,6 mm)
    expect(size.x).toBeCloseTo(139.7, 0);
    expect(size.y).toBeLessThan(100);
    const texts = buildIsoSheets(st().graph).flatMap((s) => s.prims.filter((p) => p.k === 'text').map((p) => (p as { s: string }).s));
    expect(texts).toContain('PI');
    expect(texts).toContain('FE');
  });
});
