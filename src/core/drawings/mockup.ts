import * as THREE from 'three';
import type { PipingGraph } from '../graph/PipingGraph';
import type { ReferenceItem } from './orthoSheet';

/**
 * Equipos y estructura que baja la maqueta 3D de obra ("Descargar equipos"), para dibujarlos en los planos 2D.
 * Están en coordenadas de planta: calzan con los PCF que la maqueta exporta "De planta".
 */

export type MockupClass = 'tanque' | 'bomba' | 'estructura' | 'obra';
export type MockupSide = 'A' | 'S';

export const MOCKUP_CLASSES: { id: MockupClass; label: string }[] = [
  { id: 'tanque', label: 'Tanques' },
  { id: 'bomba', label: 'Bombas' },
  { id: 'estructura', label: 'Estructura' },
  { id: 'obra', label: 'Sin PCF' }
];
export const MOCKUP_SIDES: { id: MockupSide; label: string }[] = [
  { id: 'A', label: 'Lado ácido' },
  { id: 'S', label: 'Lado soda' }
];

interface MockupPart {
  nombre: string;
  clase: MockupClass;
  lado: MockupSide;
  rotulo?: string;
  /** Puntos seguidos x, y, z en décimas de mm */
  v: number[];
  /** Cuerpos convexos: índices de punto */
  s: number[][];
}

export interface Mockup {
  creado: string;
  equipos: { tag: string; centro: [number, number, number] }[];
  piezas: MockupPart[];
}

const isNumbers = (a: unknown, n?: number): a is number[] => Array.isArray(a) && (n === undefined || a.length === n) && a.every((x) => Number.isFinite(x));

/** Lee el archivo de la maqueta. Un archivo dañado no se dibuja a medias: lanza el error */
export function parseMockup(text: string): Mockup {
  let raw: { formato?: string; version?: number } & Partial<Mockup>;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('El archivo no se puede leer: está cortado o no es el de la maqueta.');
  }
  if (raw?.formato !== 'maqueta-equipos') throw new Error('Ese archivo no es el de equipos de la maqueta. Bajalo en Material → PCF → Descargar equipos.');
  if (raw.version !== 1) throw new Error('El archivo es de una versión más nueva de la maqueta. Actualizá esta app y volvé a probar.');
  const classes = new Set<string>(MOCKUP_CLASSES.map((c) => c.id));
  const parts = Array.isArray(raw.piezas) ? raw.piezas : [];
  const good = (p: MockupPart) =>
    classes.has(p?.clase) &&
    (p.lado === 'A' || p.lado === 'S') &&
    isNumbers(p.v) &&
    p.v.length % 3 === 0 &&
    Array.isArray(p.s) &&
    p.s.every((l) => isNumbers(l) && l.length > 2 && l.every((k) => Number.isInteger(k) && k >= 0 && k * 3 + 2 < p.v.length));
  if (!parts.length) throw new Error('El archivo no trae ninguna pieza.');
  const bad = parts.find((p) => !good(p));
  if (bad) throw new Error(`El archivo está dañado en «${bad?.nombre || 'una pieza'}». Bajalo de nuevo de la maqueta.`);
  const equipos = (Array.isArray(raw.equipos) ? raw.equipos : []).filter((e) => typeof e?.tag === 'string' && isNumbers(e.centro, 3));
  return { creado: String(raw.creado ?? ''), equipos, piezas: parts };
}

/** Piezas a dibujar, sin las clases y lados apagados */
export function mockupItems(m: Mockup, off: readonly string[]): ReferenceItem[] {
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
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k < p.v.length; k += 3) pts.push(new THREE.Vector3(p.v[k] / 10, p.v[k + 1] / 10, p.v[k + 2] / 10));
    out.push({
      id: `maqueta-${i}`,
      kind: p.clase === 'estructura' ? 'steel' : 'equipment',
      solids: p.s.map((l) => l.map((k) => pts[k])),
      ...(p.rotulo ? { tag: p.rotulo } : {}),
      ...(p.rotulo && main.get(p.rotulo) === i ? { center: centers.get(p.rotulo)! } : {})
    });
  });
  return out;
}

/** Una cañería a menos de esto de los equipos de un lado es de ese lado (mm) */
const NEAR = 500;

/** Lados de la maqueta que tienen cañería de este proyecto. Ninguno = el proyecto no está en coordenadas de planta */
export function sidesWithPiping(m: Mockup, graph: PipingGraph): MockupSide[] {
  return MOCKUP_SIDES.map((s) => s.id).filter((side) => {
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    for (const part of m.piezas) {
      if (part.lado !== side) continue;
      for (let k = 0; k < part.v.length; k += 3) box.expandByPoint(p.set(part.v[k] / 10, part.v[k + 1] / 10, part.v[k + 2] / 10));
    }
    if (box.isEmpty()) return false;
    box.expandByScalar(NEAR);
    let n = 0;
    let all = 0;
    for (const c of graph.components.values()) {
      for (const q of c.ports) {
        all++;
        if (box.containsPoint(q.position)) n++;
      }
    }
    // Un colector que pasa cerca no alcanza: tiene que caer una parte importante
    return all > 0 && n >= all * 0.15;
  });
}
