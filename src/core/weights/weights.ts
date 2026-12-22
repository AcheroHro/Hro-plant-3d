import * as THREE from 'three';
import type { XlsxSheet } from '../export/xlsx';
import type { PipingGraph } from '../graph/PipingGraph';
import { pieceName } from '../pieceNames';
import { wallThicknessFromSchedule } from '../specs/units';
import { valveKindFrom } from '../specs/valveKind';
import type { Spool, SpoolResult } from '../spools/spoolEngine';
import { Component, ComponentType } from '../../types/piping';
import {
  BW_CAP, BW_ELL_90, BW_REDUCER, BW_TEE, FLANGE_150, LB, lookupKg, SOCKOLET, SW_3000, THD_3000, VALVE_150, VALVE_SMALL, WELDOLET
} from './weightTables';

/**
 * Peso y centro de gravedad de cada pieza. Se usa el mejor dato disponible: el que cargó el
 * usuario, el del PCF, el de la spec, el cálculo por geometría o tabla y, por último, una
 * estimación. Lo que no se puede saber queda sin dato y se avisa: nunca se suma como cero callado.
 */

export type WeightSource = 'manual' | 'pcf' | 'spec' | 'calculado' | 'estimado' | 'sin dato';

export const SOURCE_LABEL: Record<WeightSource, string> = {
  manual: 'Cargado a mano',
  pcf: 'Del PCF',
  spec: 'De la spec',
  calculado: 'Calculado',
  estimado: 'Estimado',
  'sin dato': 'Sin dato'
};

export interface PieceWeight {
  kg: number | null;
  source: WeightSource;
  /** Por qué es una estimación */
  note?: string;
  /** Agua adentro con la pieza llena */
  waterKg: number;
  center: THREE.Vector3;
}

const STEEL = 7.85;

/** Material por el texto de la pieza y de la spec; densidad en g/cm³ */
export function densityOf(c: Component): { density: number; plastic: boolean } {
  const own = `${c.parameters.description ?? ''} ${c.parameters.familyDescription ?? ''}`.toUpperCase();
  const read = (t: string): { density: number; plastic: boolean } | null => {
    if (/CPVC/.test(t)) return { density: 1.55, plastic: true };
    if (/PVDF/.test(t)) return { density: 1.78, plastic: true };
    if (/PVC/.test(t)) return { density: 1.4, plastic: true };
    if (/\b(PEAD|HDPE)/.test(t)) return { density: 0.95, plastic: true };
    if (/POLIPROP|POLYPROP|\bPPR?\b/.test(t)) return { density: 0.91, plastic: true };
    if (/PRFV|\b[GF]RP\b/.test(t)) return { density: 1.85, plastic: true };
    if (/INOX|STAINLESS|\bA(ISI)?\s*(304|316|321|347)|\bA312\b|\bA403\b|\bTP3\d\d|\bCF[38]M?\b|\bF3(04|16)|\bSS(304|316|\d+)/.test(t)) return { density: 8, plastic: false };
    if (/COBRE|COPPER/.test(t)) return { density: 8.94, plastic: false };
    if (/ALUMINI|ALUMINUM/.test(t)) return { density: 2.7, plastic: false };
    return null;
  };
  // Una válvula de acero puede ir en una línea de plástico: para ella vale solo su descripción
  const line = c.type === 'VALVE' || c.type === 'INSTRUMENT' ? null : read((c.specCode || '').toUpperCase());
  return read(own) ?? line ?? { density: STEEL, plastic: false };
}

/** Pared del caño; si el PCF no la trae se busca en la descripción o en el nombre de la spec */
function wallOf(c: Component): { wall: number; assumed: boolean } {
  const p = c.parameters;
  if (!p.scheduleAssumed && p.wallThickness > 0) return { wall: p.wallThickness, assumed: false };
  const sch =
    /\bSCH\.?\s*(\d+S?|STD|XS|XXS)\b/i.exec(p.description ?? '')?.[1] ?? /C?PVC[^0-9]*(40|80|120)\b/i.exec(`${p.description ?? ''} ${c.specCode ?? ''}`)?.[1];
  const wall = sch ? wallThicknessFromSchedule(p.nominalDiameter, sch) : undefined;
  return wall ? { wall, assumed: false } : { wall: p.wallThickness || p.outerDiameter * 0.065, assumed: true };
}

/** kg de un tubo de `mm` de largo */
const tubeKg = (od: number, wall: number, mm: number, density: number) => (Math.PI * (od - wall) * wall * mm * density) / 1e6;
const waterKg = (od: number, wall: number, mm: number) => (Math.PI / 4) * Math.max(0, od - 2 * wall) ** 2 * Math.max(0, mm) * 1e-6;

/** Puntos del arco de un codo con su largo y su centro de masa */
function elbowPath(c: Component): { length: number; center: THREE.Vector3 } {
  const [p, q] = c.ports;
  const chord = p.position.distanceTo(q.position);
  const inDir = p.direction.clone().negate();
  const turn = inDir.angleTo(q.direction);
  if (turn < 0.02) return { length: chord, center: p.position.clone().lerp(q.position, 0.5) };
  const r = chord / 2 / Math.sin(turn / 2);
  // El centro de masa de un arco está sobre su bisectriz, a r·sen(a)/a del centro de curvatura
  const mid = p.position.clone().lerp(q.position, 0.5);
  const out = inDir.clone().sub(q.direction);
  out.normalize();
  const a = turn / 2;
  return { length: r * turn, center: mid.addScaledVector(out, r * (Math.sin(a) / a - Math.cos(a))) };
}

function centerOf(c: Component): THREE.Vector3 {
  const ps = c.ports;
  if (c.type === 'ELBOW' && ps.length >= 2) return elbowPath(c).center;
  if ((c.type === 'OLET' || c.type === 'CAP') && c.centerline.length >= 2) return c.centerline[0].clone().lerp(c.centerline[1], 0.5);
  if ((c.type === 'TEE' || c.type === 'CROSS') && ps.length >= 3) {
    const mid = ps[0].position.clone().lerp(ps[1].position, 0.5);
    const run = ps[0].position.distanceTo(ps[1].position);
    let total = run;
    const sum = mid.clone().multiplyScalar(run);
    for (const b of ps.slice(2)) {
      const l = Math.max(0, b.position.distanceTo(mid) - ps[0].outerDiameter / 2);
      const at = b.position.clone().addScaledVector(b.direction, -l / 2);
      sum.addScaledVector(at, l);
      total += l;
    }
    return total > 0 ? sum.divideScalar(total) : mid;
  }
  const pts = ps.length ? ps.map((p) => p.position) : c.centerline;
  if (!pts.length) return new THREE.Vector3();
  return pts.reduce((n, v) => n.add(v), new THREE.Vector3()).divideScalar(pts.length);
}

function classOf(c: Component): number | null {
  const text = `${c.parameters.description ?? ''} ${c.parameters.familyDescription ?? ''}`;
  const raw =
    c.parameters.pressureClass || c.ports.find((q) => q.pressureClass)?.pressureClass || /(?:\bCL(?:ASS|ASE)?\.?\s*|#\s*)(\d{2,4})\b/i.exec(text)?.[1] || /\b(\d{3,4})\s*(?:LB|#)/i.exec(text)?.[1];
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Cuánto más pesa una brida o válvula de clase mayor que la de 150 (orientativo) */
const classFactor = (cls: number): number | null => (cls <= 150 ? 1 : cls <= 300 ? 1.65 : cls <= 400 ? 2.2 : cls <= 600 ? 2.7 : null);

type Guess = { kg: number | null; source: WeightSource; note?: string };
const none = (note: string): Guess => ({ kg: null, source: 'sin dato', note });

function fromTable(hit: { kg: number; exact: boolean } | null, k: number, note?: string): Guess {
  if (!hit) return none('Fuera de las tablas de peso');
  const guessed = note ?? (hit.exact ? undefined : 'Interpolado entre dos diámetros');
  return { kg: hit.kg * k, source: guessed ? 'estimado' : 'calculado', note: guessed };
}

function guess(c: Component, lengthMm?: number): Guess {
  const p = c.parameters;
  const nd = p.nominalDiameter;
  const { density, plastic } = densityOf(c);
  const { wall, assumed } = wallOf(c);
  const schNote = assumed ? 'El PCF no trae el schedule: se calculó con SCH 40' : undefined;
  const span = c.ports.length >= 2 ? c.ports[0].position.distanceTo(c.ports[1].position) : (p.faceToFace ?? 0);
  if (c.type === 'PIPE') {
    return { kg: tubeKg(p.outerDiameter, wall, lengthMm ?? p.cutLength ?? span, density), source: assumed ? 'estimado' : 'calculado', note: schNote };
  }

  const ends = c.ports.map((q) => q.endType);
  const skey = (p.skey || '').toUpperCase();
  const text = `${p.description ?? ''} ${p.familyDescription ?? ''}`.toUpperCase();
  const forged = ends.includes('SW') || ends.includes('THD') || /^(EL|TE|CP|KA|RC)(SW|TH)/.test(skey);
  // Pared estándar en las tablas de accesorios a tope: otra pared pesa en proporción
  const std = wallThicknessFromSchedule(nd, '40') ?? wall;
  const bw = (density / STEEL) * (assumed ? 1 : wall / std);
  const mat = density / STEEL;
  const plasticNote = plastic ? 'Accesorio plástico: peso aproximado por densidad' : undefined;
  const cls = classOf(c);

  switch (c.type) {
    case 'ELBOW': {
      const angle = p.angle ?? 90;
      if (forged) {
        const t = ends.includes('THD') && !plastic ? THD_3000.ELBOW90 : angle < 60 ? SW_3000.ELBOW45 : SW_3000.ELBOW90;
        return fromTable(lookupKg(t, nd) ?? lookupKg(SW_3000.ELBOW90, nd), mat, plasticNote);
      }
      // A tope es un caño doblado: coincide con la tabla
      if (c.ports.length >= 2) {
        return { kg: tubeKg(p.outerDiameter, wall, elbowPath(c).length, density), source: assumed ? 'estimado' : 'calculado', note: schNote };
      }
      return fromTable(lookupKg(BW_ELL_90, nd), (bw * angle) / 90, schNote);
    }
    case 'TEE':
    case 'CROSS': {
      const k = c.type === 'CROSS' ? 1.25 : 1;
      const crossNote = c.type === 'CROSS' ? 'Cruz: estimada desde el peso de una te' : undefined;
      if (forged) return fromTable(lookupKg(ends.includes('THD') && !plastic ? THD_3000.TEE : SW_3000.TEE, nd), mat * k, plasticNote ?? crossNote);
      const t = lookupKg(BW_TEE, nd);
      if (t) return fromTable(t, bw * k, schNote ?? crossNote);
      const branch = c.ports[2] ? Math.max(0, c.ports[2].position.distanceTo(c.ports[0].position.clone().lerp(c.ports[1].position, 0.5)) - p.outerDiameter / 2) : 0;
      return { kg: tubeKg(p.outerDiameter, wall, span + branch, density) * 1.4 * k, source: 'estimado', note: 'Te a tope chica: estimada por geometría' };
    }
    case 'REDUCER': {
      if (forged || plastic) return fromTable(lookupKg(SW_3000.COUPLING, nd), mat, plasticNote ?? 'Estimada como una cupla del diámetro mayor');
      return fromTable(lookupKg(BW_REDUCER, Math.max(nd, p.reducedNominalDiameter ?? 0)), bw, schNote);
    }
    case 'CAP':
      if (forged) return fromTable(lookupKg(ends.includes('THD') ? THD_3000.CAP : SW_3000.CAP, nd), mat, plasticNote);
      return fromTable(lookupKg(BW_CAP, nd), bw, schNote);
    case 'COUPLING':
      return fromTable(lookupKg(ends.includes('THD') ? THD_3000.COUPLING : SW_3000.COUPLING, nd), mat, plasticNote);
    case 'OLET': {
      if (p.stubIn || /STUB|INJERTO|CA[NÑ]O A CA[NÑ]O/.test(text)) return { kg: 0, source: 'calculado', note: 'Injerto directo: no agrega pieza' };
      const socket = /^(SO|TH)/.test(skey) || forged;
      return fromTable(lookupKg(socket ? SOCKOLET : WELDOLET, nd), mat);
    }
    case 'FLANGE': {
      if (plastic) return fromTable(lookupKg(FLANGE_150.SO, nd), mat * 1.3, plasticNote);
      const blind = c.ports.length === 1 || skey === 'FLBL';
      const neck = skey === 'FLWN' || (ends.includes('BW') && !/^FL(SO|SW)/.test(skey) && !c.ports.some((q) => q.plantEndType === 'SO'));
      const k = classFactor(cls ?? 150);
      if (k === null) return none(`Clase ${cls}: cargá el peso del catálogo`);
      const note = k > 1 ? `Clase ${cls}: estimada desde la de 150` : cls === null ? 'Sin clase en los datos: se tomó 150' : undefined;
      const main = lookupKg(blind ? FLANGE_150.BL : neck ? FLANGE_150.WN : FLANGE_150.SO, nd);
      return main ? fromTable(main, k * mat, note) : fromTable(lookupKg(FLANGE_150.SO, nd), k * mat, 'Cuello para soldar chica: estimada desde la slip-on');
    }
    case 'VALVE': {
      const kind = valveKindFrom(text, undefined, p.skey);
      const diaphragm = /DIAFRAG|DIAPHRAG/.test(text) || skey.startsWith('VD');
      const wafer = c.ports.some((q) => q.plantEndType === 'WF' || q.plantEndType === 'LUG') || /WAFER|\bLUG\b/.test(text);
      const check = kind === 'check' || /RETENCI|CHECK/.test(text);
      let note = 'Peso típico de catálogo: cambia según la marca';
      if (/ACTUADOR|ACTUATOR|\bACT\./.test(text)) note = 'Sin contar el actuador: cargá el peso de la hoja de datos';
      if (forged && !ends.includes('FLANG')) return fromTable(lookupKg(VALVE_SMALL, nd), mat * (kind === 'ball' || plastic ? 1 : 1.5), note);
      const table = check
        ? wafer ? VALVE_150.dualPlate : diaphragm || /PIST|LIFT/.test(text) ? VALVE_150.lift : VALVE_150.swing
        : diaphragm ? VALVE_150.diaphragm
        : kind === 'globe' ? VALVE_150.globe
        : kind === 'ball' ? VALVE_150.ball
        : kind === 'butterfly' ? VALVE_150.butterfly
        : kind === 'plug' ? VALVE_150.plug
        : kind === 'gate' ? VALVE_150.gate
        : null;
      if (!table) return none('Tipo de válvula sin tabla: cargá el peso de la hoja de datos');
      const k = classFactor(cls ?? 150);
      if (k === null) return none(`Válvula clase ${cls}: cargá el peso de la hoja de datos`);
      return fromTable(lookupKg(table, nd), k * mat * (ends.every((e) => e === 'BW') ? 0.85 : 1), note);
    }
    default:
      return none('Pieza especial: cargá el peso de la hoja de datos');
  }
}

/** Dato WEIGHT del PCF, en las unidades de la cabecera de su línea */
function pcfWeight(graph: PipingGraph, c: Component): number | null {
  const raw = c.parameters.pcf?.lines.find((l) => l.key === 'WEIGHT')?.raw;
  if (!raw) return null;
  const v = parseFloat(raw.trim().split(/\s+/)[1]);
  if (!(v > 0)) return null;
  const info = graph.pcfInfo;
  const header = info?.lineHeaders?.[c.parameters.lineNumber ?? '']?.header ?? info?.header ?? [];
  return header.some((h) => /^\s*UNITS-WEIGHT\s+LB/i.test(h)) ? v * LB : v;
}

export function pieceWeight(graph: PipingGraph, c: Component, lengthMm?: number): PieceWeight {
  const p = c.parameters;
  const { wall } = wallOf(c);
  const span = c.ports.length >= 2 ? c.ports[0].position.distanceTo(c.ports[1].position) : 0;
  const inner =
    c.type === 'OLET' || c.type === 'CAP' ? 0 : c.type === 'ELBOW' && c.ports.length >= 2 ? elbowPath(c).length : c.type === 'PIPE' ? (lengthMm ?? p.cutLength ?? span) : span;
  let water = waterKg(p.outerDiameter, wall, inner);
  if (c.type === 'REDUCER' && c.ports.length >= 2) water = (waterKg(c.ports[0].outerDiameter, wall, span) + waterKg(c.ports[1].outerDiameter, wall, span)) / 2;
  if ((c.type === 'TEE' || c.type === 'CROSS') && c.ports.length >= 3) {
    const mid = c.ports[0].position.clone().lerp(c.ports[1].position, 0.5);
    for (const b of c.ports.slice(2)) water += waterKg(b.outerDiameter, wall, b.position.distanceTo(mid) - p.outerDiameter / 2);
  }
  const base = { waterKg: water, center: centerOf(c) };
  if (c.type !== 'PIPE') {
    if (p.weightKg !== undefined && p.weightKg > 0) return { ...base, kg: p.weightKg, source: 'manual' };
    const fromPcf = pcfWeight(graph, c);
    if (fromPcf !== null) return { ...base, kg: fromPcf, source: 'pcf' };
    // Las specs de plástico suelen copiar el peso de la pieza de acero: ahí no se usa
    if (p.specWeightKg !== undefined && p.specWeightKg > 0 && !(densityOf(c).plastic && c.type !== 'VALVE')) return { ...base, kg: p.specWeightKg, source: 'spec' };
  }
  return { ...base, ...guess(c, lengthMm) };
}

export interface GroupWeight {
  dryKg: number;
  /** Llena de agua, para la prueba hidráulica */
  wetKg: number;
  center: THREE.Vector3 | null;
  /** Parte del peso que es una estimación */
  estimatedKg: number;
  /** Piezas que no se pudieron pesar: no están en el total */
  missing: string[];
  /** Caja de los ejes, para dar la distancia del centro de gravedad a cada punta */
  box: THREE.Box3;
}

export interface WeightReport {
  pieces: Map<string, PieceWeight>;
  spools: Map<string, GroupWeight>;
  total: GroupWeight;
}

function sumGroup(graph: PipingGraph, ids: Iterable<string>, pieces: Map<string, PieceWeight>): GroupWeight {
  const g: GroupWeight = { dryKg: 0, wetKg: 0, center: null, estimatedKg: 0, missing: [], box: new THREE.Box3() };
  const moment = new THREE.Vector3();
  for (const id of ids) {
    const w = pieces.get(id);
    const c = graph.components.get(id);
    if (!w || !c) continue;
    for (const p of c.ports) g.box.expandByPoint(p.position);
    g.wetKg += w.waterKg;
    if (w.kg === null) {
      g.missing.push(id);
      continue;
    }
    g.dryKg += w.kg;
    if (w.source === 'estimado') g.estimatedKg += w.kg;
    moment.addScaledVector(w.center, w.kg);
  }
  g.wetKg += g.dryKg;
  if (g.dryKg > 0) g.center = moment.divideScalar(g.dryKg);
  return g;
}

/** Pesos de todo el modelo. El caño con sobrelargo de campo pesa con su largo de corte */
export function computeWeights(graph: PipingGraph, spools: SpoolResult): WeightReport {
  const cut = new Map<string, number>();
  for (const sp of spools.spools) for (const c of sp.cuts) cut.set(c.componentId, c.cutLengthMm);
  const pieces = new Map<string, PieceWeight>();
  for (const c of graph.components.values()) {
    if (c.type === 'GASKET' || c.type === 'BOLT_SET') continue;
    pieces.set(c.id, pieceWeight(graph, c, cut.get(c.id)));
  }
  return {
    pieces,
    spools: new Map(spools.spools.map((s) => [s.id, sumGroup(graph, s.componentIds, pieces)])),
    total: sumGroup(graph, pieces.keys(), pieces)
  };
}

export const fmtKg = (kg: number): string => (kg >= 100 ? String(Math.round(kg)) : kg.toFixed(1));

/** "~85 kg", y si falta pesar algo lo dice */
export const weightLabel = (g: GroupWeight): string => `~${fmtKg(g.dryKg)} kg${g.missing.length ? ` + ${g.missing.length} sin dato` : ''}`;

/** Dónde está el centro de gravedad, medido desde las puntas (ejes): sirve en el taller, sin coordenadas */
export function centerDistances(g: GroupWeight): string[] {
  if (!g.center || g.box.isEmpty()) return [];
  const { min, max } = g.box;
  const out: string[] = [];
  const axis = (v: number, a: number, b: number, from: string) => {
    if (b - a >= 50) out.push(`${Math.round(v - a)} mm desde ${from} (de ${Math.round(b - a)})`);
  };
  axis(g.center.x, min.x, max.x, 'el extremo Oeste');
  axis(g.center.y, min.y, max.y, 'el extremo Sur');
  axis(g.center.z, min.z, max.z, 'lo más bajo');
  return out;
}

export interface WeightGroup {
  key: string;
  type: ComponentType;
  description: string;
  nd: number;
  ids: string[];
  kgEach: number | null;
  source: WeightSource;
  note?: string;
}

/** Accesorios iguales juntos (los caños se pesan por largo): para revisar y cargar el peso real de una vez */
export function weightGroups(graph: PipingGraph, r: WeightReport): WeightGroup[] {
  const map = new Map<string, WeightGroup>();
  for (const [id, w] of r.pieces) {
    const c = graph.components.get(id)!;
    if (c.type === 'PIPE') continue;
    const p = c.parameters;
    const description = p.description || `${pieceName(c.type)} ${p.nominalDiameter}"`;
    const key = [c.type, description, p.nominalDiameter, p.reducedNominalDiameter ?? '', w.source, w.kg?.toFixed(2)].join('|');
    const g = map.get(key);
    if (g) g.ids.push(id);
    else map.set(key, { key, type: c.type, description, nd: p.nominalDiameter, ids: [id], kgEach: w.kg, source: w.source, note: w.note });
  }
  // Primero lo que falta y lo estimado que más pesa
  const rank = (g: WeightGroup) => (g.source === 'sin dato' ? 0 : g.source === 'estimado' ? 1 : 2);
  return [...map.values()].sort((a, b) => rank(a) - rank(b) || (b.kgEach ?? 0) * b.ids.length - (a.kgEach ?? 0) * a.ids.length);
}

export function weightSheet(spools: Spool[], r: WeightReport): XlsxSheet {
  const n1 = (v: number) => Math.round(v * 10) / 10;
  const row = (name: string, line: string, g: GroupWeight) => [
    name, line, n1(g.dryKg), n1(g.wetKg), n1(g.estimatedKg), g.missing.length, g.center ? Math.round(g.center.x) : null, g.center ? Math.round(g.center.y) : null, g.center ? Math.round(g.center.z) : null
  ];
  return {
    name: 'Pesos',
    columns: [
      { header: 'Spool', width: 24 },
      { header: 'Línea', width: 18 },
      { header: 'Peso vacío (kg)', width: 15 },
      { header: 'Lleno de agua (kg)', width: 17 },
      { header: 'De eso, estimado (kg)', width: 19 },
      { header: 'Piezas sin dato', width: 14 },
      { header: 'CG E', width: 9 },
      { header: 'CG N', width: 9 },
      { header: 'CG EL', width: 9 }
    ],
    rows: [...spools.map((s) => row(s.id, s.lineNumber, r.spools.get(s.id)!)), row('TOTAL (con montaje, sin bulones ni juntas)', '', r.total)]
  };
}
