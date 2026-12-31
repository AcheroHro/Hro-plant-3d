import * as THREE from 'three';
import type { ReferenceItem } from '../orthoSheet';

/** Recortes de la maqueta de obra (test-fixtures/maqueta) pasados a piezas del motor, como las arma la maqueta 3D */

type Class = 'tanque' | 'bomba' | 'estructura' | 'obra';
type Side = 'A' | 'S';
type BateaPart = 'tapial' | 'piso' | 'canaleta' | 'resumidero';
const BATEA_PARTS: BateaPart[] = ['tapial', 'piso', 'canaleta', 'resumidero'];

interface Batea {
  lado: Side;
  rotulo: string;
  partes: { que: BateaPart; v: number[]; s: number[][] }[];
  puntos: { id: string; p: [number, number, number] }[];
}

/** Puntos `v` en décimas de mm; `s` son cuerpos convexos por índice de punto */
export interface MockupFixture {
  equipos: { tag: string; centro: [number, number, number] }[];
  piezas: { nombre: string; clase: Class; lado: Side; rotulo?: string; v: number[]; s: number[][] }[];
  bateas?: Batea[];
}

const toPoints = (v: number[]): THREE.Vector3[] => {
  const pts: THREE.Vector3[] = [];
  for (let k = 0; k < v.length; k += 3) pts.push(new THREE.Vector3(v[k] / 10, v[k + 1] / 10, v[k + 2] / 10));
  return pts;
};

/** Una parte por cuerpo: así las uniones del hormigón entre tramos del piso no salen como líneas */
function bateaItems(b: Batea): ReferenceItem[] {
  const at = (id: string) => b.puntos.find((q) => q.id === id)?.p;
  const [a, z] = [at('int1'), at('int2')];
  return BATEA_PARTS.map((que, i): ReferenceItem => ({
    id: `batea-${b.lado}-${que}`,
    kind: 'civil',
    solids: b.partes.filter((p) => p.que === que).flatMap((p) => {
      const pts = toPoints(p.v);
      return p.s.map((l) => l.map((k) => pts[k]));
    }),
    // De costado la canaleta corre por adentro del piso: ahí no se ve
    ...(que === 'canaleta' ? { notIn: ['PERFIL' as const] } : {}),
    ...(i === 0
      ? {
          tag: b.rotulo,
          // En la punta libre de la batea, lejos del tanque y del eje del skid
          ...(a && z ? { labelAt: [a[0] + (z[0] - a[0]) * 0.18, a[1] + 250, a[2]] as [number, number, number] } : {}),
          points: b.puntos.map((q) => ({ key: `b:${b.lado}:${q.id}`, p: q.p }))
        }
      : {})
  }));
}

/** Piezas a dibujar, sin las clases y lados de `off` */
export function mockupItems(m: MockupFixture, off: readonly string[]): ReferenceItem[] {
  const hidden = new Set(off);
  const centers = new Map(m.equipos.map((e) => [e.tag, e.centro]));
  const out: ReferenceItem[] = [];
  // El centro va en la pieza principal del equipo (el cuerpo del tanque), o en la primera
  const main = new Map<string, number>();
  m.piezas.forEach((p, i) => {
    if (p.rotulo && centers.has(p.rotulo) && (!main.has(p.rotulo) || p.nombre.startsWith(`${p.rotulo} ·`))) main.set(p.rotulo, i);
  });
  m.piezas.forEach((p, i) => {
    if (hidden.has(p.clase) || hidden.has(p.lado)) return;
    const pts = toPoints(p.v);
    out.push({
      id: `maqueta-${i}`,
      kind: p.clase === 'estructura' ? 'steel' : 'equipment',
      solids: p.s.map((l) => l.map((k) => pts[k])),
      ...(p.rotulo ? { tag: p.rotulo } : {}),
      ...(p.rotulo && main.get(p.rotulo) === i ? { center: centers.get(p.rotulo)! } : {})
    });
  });
  if (!hidden.has('batea')) for (const b of m.bateas ?? []) if (!hidden.has(b.lado)) out.push(...bateaItems(b));
  return out;
}
