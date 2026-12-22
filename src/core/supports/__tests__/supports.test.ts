import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { loadSpec } from '../../../__tests__/fixtures';
import { PipingGraph } from '../../graph/PipingGraph';
import { elbowLegCount, supportFrame } from '../../graph/supportFrame';
import { supportDimensions } from '../../graph/supportDimensions';
import { validateModel } from '../../validation/validateModel';
import { createEquipmentFromPreset } from '../../equipment/equipmentCatalog';
import { PcfExporter } from '../../exporters/PcfExporter';
import { supportSolids, SupportSolid } from '../supportGeometry';
import { legDiameterFor, SHAPE_LIST, shapeOf, SUPPORT_SHAPES } from '../supportTypes';
import { nextSupportTag, numberSupports, placeSupport, rackElevation, reattachSupport, releaseSupportPoint, repeatSupport, setSupportPoint, templateOf } from '../supportEdit';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Caño de `nd` entre dos puntos */
async function straight(a = v(0, 0, 3000), b = v(10000, 0, 3000), nd = 4) {
  const spec = await loadSpec('RCI1');
  const g = new PipingGraph('RCI1', nd);
  const pipe = g.addPipe(a, b, spec.findPipe(nd)!);
  return { spec, g, pipe, od: pipe.parameters.outerDiameter! };
}

/** Puntos extremos de un cuerpo en una dirección */
function reachOf(s: SupportSolid, from: THREE.Vector3, dir: THREE.Vector3): number {
  const d = (p: THREE.Vector3) => p.clone().sub(from).dot(dir);
  if (s.type === 'rod') {
    const axis = s.to.clone().sub(s.from).normalize();
    return Math.max(d(s.from), d(s.to)) + s.radius * Math.sqrt(Math.max(0, 1 - axis.dot(dir) ** 2));
  }
  if (s.type === 'box') return d(s.center) + (Math.abs(s.x.dot(dir)) * s.size[0] + Math.abs(s.y.dot(dir)) * s.size[1] + Math.abs(s.z.dot(dir)) * s.size[2]) / 2;
  return d(s.center) + s.outer;
}

describe('Formas de soporte', () => {
  it('cada forma llega justo a su punto de apoyo y no lo pasa', async () => {
    for (const nd of [1, 4, 12]) {
      const { g, pipe } = await straight(undefined, undefined, nd);
      for (const shape of SHAPE_LIST) {
        const mark = g.addSupport(pipe.id, 2000, 'APOYO', shape);
        expect(mark.kind).toBe(SUPPORT_SHAPES[shape].kind);
        for (const heightMm of [undefined, 900]) {
          mark.heightMm = heightMm;
          const f = supportFrame(mark, pipe);
          const solids = supportSolids(mark, pipe);
          const far = Math.max(...solids.map((s) => reachOf(s, f.origin, f.away)));
          // El U-bolt pasa el perfil con las puntas de la varilla
          if (shape === 'U_BOLT' && heightMm === undefined) expect(far).toBeGreaterThanOrEqual(f.reachMm - 0.01);
          else expect(far, `${shape} ${nd}" ${heightMm}`).toBeCloseTo(f.reachMm, 3);
          for (const s of solids) if (s.type === 'box') expect(Math.min(...s.size)).toBeGreaterThan(0);
        }
      }
    }
  });

  it('el dummy leg propone un diámetro menos que el caño', () => {
    expect(legDiameterFor(114.3)).toBe(88.9);
    expect(legDiameterFor(168.3)).toBe(114.3);
    expect(legDiameterFor(60.3)).toBe(48.3);
  });

  it('los soportes de antes conservan su altura y toman la forma de su tipo de Plant', async () => {
    const { g, pipe, od } = await straight();
    const old = g.addSupport(pipe.id, 1000, 'APOYO');
    expect(shapeOf(old)).toBe('BASE');
    expect(supportFrame(old, pipe).reachMm).toBeCloseTo(od / 2 + od * 1.6, 6);
    g.updateSupport(old.id, { plantType: 'Shoe' });
    expect(shapeOf(old)).toBe('SHOE');
    expect(shapeOf({ kind: 'COLGANTE', plantType: 'Beam Bolted Hanger' })).toBe('ROD_HANGER');
  });

  it('cambiar de forma cambia clase y nombre de Plant, borra las medidas a mano y se guarda', async () => {
    const { g, pipe } = await straight();
    const mark = g.addSupport(pipe.id, 1000, 'APOYO', 'SHOE');
    g.updateSupport(mark.id, { dims: { length: 500 } });
    g.updateSupport(mark.id, { shape: 'SPRING_HANGER' });
    expect(mark).toMatchObject({ kind: 'COLGANTE', plantType: 'Spring Hanger', dims: undefined });
    g.updateSupport(mark.id, { dims: { rod: 20 } });
    setSupportPoint(g, mark, 4200);
    const copy = new PipingGraph('RCI1', 4);
    copy.deserialize(JSON.parse(JSON.stringify(g.serialize())));
    expect(copy.supports.get(mark.id)).toMatchObject({ shape: 'SPRING_HANGER', dims: { rod: 20 }, pointZ: 4200 });
  });
});

describe('Ubicación', () => {
  it('en un caño con pendiente el soporte queda a plomo', async () => {
    const { g, pipe } = await straight(v(0, 0, 3000), v(10000, 0, 3300));
    const mark = g.addSupport(pipe.id, 5000, 'APOYO', 'STANCHION');
    expect(supportFrame(mark, pipe).away.distanceTo(v(0, 0, -1))).toBeLessThan(1e-9);
    // Parado: sale de costado, horizontal
    const riser = await straight(v(0, 0, 0), v(100, 0, 4000));
    const side = riser.g.addSupport(riser.pipe.id, 2000, 'ANCLAJE', 'CLAMP');
    const f = supportFrame(side, riser.pipe);
    expect(f.away.z).toBeCloseTo(0, 9);
    expect(f.plumb).toBe(false);
  });

  it('dummy leg en un codo: sigue el caño o baja, y viaja con el codo', async () => {
    const spec = await loadSpec('RCI1');
    const g = new PipingGraph('RCI1', 4);
    // Horizontal que sube: la pata sigue hacia adelante o sigue el vertical hacia abajo
    const up = g.routeTurnWithElbow(v(0, 0, 1000), v(3000, 0, 1000), v(3000, 0, 4000), spec.findPipe(4)!, spec.findElbow(4, 90)!);
    const elbow = [...g.components.values()].find((c) => c.type === 'ELBOW')!;
    expect(() => g.addSupport(elbow.id, 0, 'APOYO', 'SHOE')).toThrow(/dummy leg/);
    const mark = placeSupport(g, elbow, 0, { shape: 'DUMMY_LEG', kind: 'APOYO' });
    expect(g.supportHost(mark)?.id).toBe(elbow.id);
    expect(mark.position.distanceTo(v(3000, 0, 1000))).toBeLessThan(0.01);
    expect(supportFrame(mark, elbow).away.distanceTo(v(0, 0, -1))).toBeLessThan(1e-6);
    expect(elbowLegCount(elbow)).toBe(2);
    g.updateSupport(mark.id, { rotationDeg: 90 });
    expect(supportFrame(mark, elbow).away.distanceTo(v(1, 0, 0))).toBeLessThan(1e-6);
    expect(supportDimensions(g, mark)).toBeNull();
    expect(() => g.updateSupport(mark.id, { shape: 'GUIDE' })).toThrow(/codo/);
    // Estirar el caño anterior corre el codo y la pata
    g.updatePipeLength(up.incomingPipe.id, up.incomingPipe.ports[0].position.distanceTo(up.incomingPipe.ports[1].position) + 500, 'start');
    expect(mark.position.x).toBeCloseTo(3500, 3);
    expect(g.supportHost(mark)?.id).toBe(elbow.id);

    // Codo de costado: baja desde el medio de la curva
    const flat = new PipingGraph('RCI1', 4);
    flat.routeTurnWithElbow(v(0, 0, 1000), v(3000, 0, 1000), v(3000, 3000, 1000), spec.findPipe(4)!, spec.findElbow(4, 90)!);
    const e2 = [...flat.components.values()].find((c) => c.type === 'ELBOW')!;
    const f = supportFrame(placeSupport(flat, e2, 0, { shape: 'DUMMY_LEG', kind: 'APOYO' }), e2);
    expect(f.away.z).toBe(-1);
    const radius = e2.ports[0].position.distanceTo(v(3000, 0, 1000));
    const centre = v(3000 - radius, radius, 1000);
    expect(f.origin.distanceTo(centre)).toBeCloseTo(radius, 2);
  });

  it('con el apoyo fijo, subir el caño alarga el soporte; suelto, conserva la altura', async () => {
    const { g, pipe } = await straight();
    const mark = g.addSupport(pipe.id, 1000, 'APOYO', 'STANCHION');
    setSupportPoint(g, mark, 0);
    expect(supportFrame(mark, pipe).reachMm).toBe(3000);
    g.translateComponents([pipe.id], v(0, 0, 500));
    expect(supportFrame(mark, pipe).reachMm).toBe(3500);
    expect(supportFrame(mark, pipe).point.z).toBeCloseTo(0, 6);
    // Escribir otra altura lleva el punto fijo a la elevación nueva
    g.updateSupport(mark.id, { heightMm: 3300 });
    expect(mark.pointZ).toBe(200);
    releaseSupportPoint(g, mark);
    g.translateComponents([pipe.id], v(0, 0, 100));
    expect(supportFrame(mark, pipe).reachMm).toBe(3300);
    expect(() => setSupportPoint(g, mark, 3600)).toThrow(/no entra/);

    // El caño baja más allá del apoyo: avisa
    setSupportPoint(g, mark, 3000);
    g.translateComponents([pipe.id], v(0, 0, -900));
    expect(validateModel(g).find((i) => i.code === 'SUPPORT_BLOCKED')?.supportId).toBe(mark.id);
  });

  it('apoya en la viga del rack que tiene debajo, y cuelga de la de arriba', async () => {
    const { g, pipe } = await straight(v(0, 0, 3600), v(10000, 0, 3600));
    const rack = createEquipmentFromPreset('pipe_rack', 0, [1000, 0, 100], 0);
    const rest = g.addSupport(pipe.id, 1000, 'APOYO', 'BASE');
    const hang = g.addSupport(pipe.id, 1500, 'COLGANTE', 'ROD_HANGER');
    expect(rackElevation(g, rest, [rack])).toEqual({ z: 3100, tag: rack.tag, offMm: 0 });
    expect(rackElevation(g, hang, [rack])).toEqual({ z: 4120, tag: rack.tag, offMm: 430 });
    expect(rackElevation(g, rest, [{ ...rack, position: [1000, 20000, 0] }])).toBeNull();
    // El caño va a lo largo del rack: girado 90° un punto lejano queda afuera
    const far = g.addSupport(pipe.id, 1000 + rack.lengthMm / 2, 'APOYO', 'BASE');
    expect(rackElevation(g, far, [rack])).not.toBeNull();
    expect(rackElevation(g, far, [{ ...rack, rotationDeg: 90 }])).toBeNull();
  });
});

describe('Copiar, repetir y numerar', () => {
  it('numera siguiendo el más alto y completa los que faltan sin tocar los demás', async () => {
    const { g, pipe } = await straight();
    expect(nextSupportTag(g)).toBe('PS-101');
    const a = g.addSupport(pipe.id, 1000, 'APOYO', 'SHOE');
    const b = g.addSupport(pipe.id, 2000, 'APOYO', 'SHOE');
    g.updateSupport(b.id, { tag: 'SOP-009' });
    expect(numberSupports(g)).toBe(1);
    expect([a.tag, b.tag]).toEqual(['SOP-010', 'SOP-009']);
    expect(numberSupports(g)).toBe(0);
  });

  it('copiado a otro diámetro se adapta: medidas típicas y la misma luz hasta el apoyo', async () => {
    const { spec, g, pipe, od } = await straight();
    const mark = g.addSupport(pipe.id, 1000, 'APOYO', 'SHOE');
    g.updateSupport(mark.id, { dims: { length: 700 }, heightMm: 200 });
    const same = placeSupport(g, pipe, 4000, templateOf(g, mark));
    expect(same).toMatchObject({ shape: 'SHOE', heightMm: 200, dims: { length: 700 } });
    const big = g.addPipe(v(0, 3000, 3000), v(5000, 3000, 3000), spec.findPipe(8)!);
    const other = placeSupport(g, big, 1000, templateOf(g, mark));
    expect(other.dims).toBeUndefined();
    expect(Math.abs(supportFrame(other, big).reachMm - big.parameters.outerDiameter! / 2 - (200 - od / 2))).toBeLessThan(1);
    // Copiado a un caño más bajo que el apoyo fijo: no arrastra una elevación imposible
    setSupportPoint(g, mark, 2800);
    const low = g.addPipe(v(0, 6000, 1000), v(5000, 6000, 1000), spec.findPipe(4)!);
    expect(placeSupport(g, low, 1000, templateOf(g, mark)).pointZ).toBeUndefined();
  });

  it('repite cada tantos mm hacia los dos lados, sin pasar otros soportes ni el final', async () => {
    const { spec, g, pipe } = await straight();
    const next = g.addPipe(v(10000, 0, 3000), v(14000, 0, 3000), spec.findPipe(4)!);
    g.connectPorts(pipe.ports[1].id, next.ports[0].id);
    const wall = g.addSupport(next.id, 3000, 'ANCLAJE', 'ANCHOR'); // en x = 13000
    const mark = g.addSupport(pipe.id, 4000, 'APOYO', 'SHOE');
    g.updateSupport(mark.id, { tag: 'PS-101' });
    const added = repeatSupport(g, mark, 3000);
    expect(added.map((s) => Math.round(s.position.x))).toEqual([1000, 7000, 10000]);
    expect(added.map((s) => s.tag)).toEqual(['PS-102', 'PS-103', 'PS-104']);
    expect(g.supports.has(wall.id)).toBe(true);
    expect(() => repeatSupport(g, mark, 3000)).toThrow(/No entra/);
    expect(() => repeatSupport(g, mark, 5)).toThrow(/100 mm/);
  });
});

describe('Soportes sueltos', () => {
  it('al borrar el caño quedan sueltos con aviso, no salen en el PCF y se pueden llevar a otro', async () => {
    const { spec, g, pipe } = await straight();
    const mark = placeSupport(g, pipe, 1000, { shape: 'SHOE', kind: 'APOYO' });
    const near = g.addPipe(v(0, 400, 3000), v(5000, 400, 3000), spec.findPipe(4)!);
    g.removeComponent(pipe.id);
    expect(g.liveSupports()).toHaveLength(0);
    expect(g.looseSupports()).toEqual([mark]);
    expect(validateModel(g).find((i) => i.code === 'SUPPORT_LOOSE')?.supportId).toBe(mark.id);
    expect(PcfExporter.exportToPcf(g, { target: 'isogen' })).not.toMatch(/^SUPPORT/m);
    expect(reattachSupport(g, mark)).toBeCloseTo(400, 3);
    expect(g.supportHost(mark)?.id).toBe(near.id);
    g.removeComponent(near.id);
    expect(reattachSupport(g, mark)).toBeNull();
  });
});
