import * as THREE from 'three';
import { PipingGraph, isFaceEnd } from '../graph/PipingGraph';
import { SpecDatabaseReader } from '../specs/SpecDatabaseReader';
import { ConnectionRule } from '../specs/connectionRules';
import { plantEndToAppEnd, wallThicknessFromSchedule } from '../specs/units';
import { calculateElbowPlacement } from '../math/elbowSolver';
import { PointIndex } from '../spatial/pointIndex';
import {
  Component,
  ComponentType,
  NippleEndFinish,
  PcfSourceLine,
  Port,
  SerializedGraphState
} from '../../types/piping';
import {
  PcfBlock,
  PcfDocument,
  boreToInch,
  PcfSection,
  componentTypeForBlock,
  directionVector,
  endsFromSkey,
  parsePcf
} from '../pcf/pcfFormat';

/** Diámetro exterior ASME B36.10 por diámetro nominal (pulgadas → mm) */
const OD_TABLE: Record<number, number> = {
  0.125: 10.3, 0.25: 13.7, 0.375: 17.1, 0.5: 21.3, 0.75: 26.7, 1: 33.4, 1.25: 42.2, 1.5: 48.3,
  2: 60.3, 2.5: 73.0, 3: 88.9, 3.5: 101.6, 4: 114.3, 5: 141.3, 6: 168.3, 8: 219.1, 10: 273.1,
  12: 323.9, 14: 355.6, 16: 406.4, 18: 457.2, 20: 508.0, 24: 609.6
};

export function estimateOuterDiameter(ndInches: number): number {
  return OD_TABLE[ndInches] ?? ndInches * 25.4;
}

/** Extremo del END-POINT (BW, SW, FL, SC, PL) traducido a extremo de Plant */
const PCF_END_TO_PLANT: Record<string, string> = {
  BW: 'BV', BV: 'BV', SW: 'SW', FL: 'FL', FLG: 'FL', SC: 'THDF', THD: 'THDF', PL: 'PL', WF: 'WF'
};

/** Distancia máxima para unir dos puertos (mm); entre caras de brida se admite la junta */
const JOIN_TOL = 1.0;
const FACE_GAP_TOL = 7.0;

interface GeoPoint {
  key: string;
  lineIndex: number;
  pos: THREE.Vector3;
  bore?: number;
  endToken?: string;
}

interface ParsedBlock {
  block: PcfBlock;
  type: ComponentType;
  ends: GeoPoint[];
  branches: GeoPoint[];
  centre?: GeoPoint;
  attr: (key: string) => string | undefined;
}

export interface PcfImportOptions {
  connectionRules?: ConnectionRule[];
  sourceName?: string;
}

export interface PcfImportResult {
  graph: PipingGraph;
  componentCount: number;
  pipeCount: number;
  lineReference: string;
  /** Líneas (PIPELINE-REFERENCE) con piezas; un PCF puede traer varias */
  lineReferences: string[];
  /** Bloques que no son piezas (WELD, GASKET, SUPPORT...) y no se importaron */
  skipped: Record<string, number>;
  warnings: string[];
}

export interface PcfBatchFile {
  name: string;
  content: string;
}

export interface PcfBatchImportOptions {
  baseGraph?: PipingGraph | null;
  specReader?: SpecDatabaseReader | null;
  activeSpec?: string;
  connectionRules?: ConnectionRule[];
}

export interface PcfBatchImportResult {
  graph: PipingGraph;
  /** Estado serializado que contiene únicamente las piezas y juntas nuevas agregadas en este lote */
  addedState: SerializedGraphState;
  importedFiles: { name: string; lineReference: string; lineReferences: string[]; componentCount: number; pipeCount: number }[];
  duplicateSkippedCount: number;
  totalComponentsAdded: number;
  totalPipesAdded: number;
  skipped: Record<string, number>;
  warnings: string[];
}

const DUP_POS_TOL = 0.5;

const cleanFileBase = (name: string) => name.replace(/\.[^.]+$/, '').trim();

function commonPrefix(strings: string[]): string {
  if (!strings.length) return '';
  let prefix = strings[0];
  for (let i = 1; i < strings.length; i++) {
    while (!strings[i].startsWith(prefix) && prefix.length > 0) {
      prefix = prefix.slice(0, -1);
    }
  }
  return prefix.replace(/[\s_.-]+$/, '').trim();
}

/** ¿Ya hay una pieza igual en el mismo lugar? `placed` tiene las bocas de las que ya están */
function isExactDuplicateComponent(candidate: Component, placed: PointIndex<Component>): boolean {
  if (candidate.ports.length === 0) return false;
  for (const { item: e } of placed.near(candidate.ports[0].position, DUP_POS_TOL)) {
    if (e.type !== candidate.type || e.ports.length !== candidate.ports.length) continue;
    if (candidate.ports.length === 1) {
      if (candidate.ports[0].direction.dot(e.ports[0].direction) > 0.98) return true;
      continue;
    }
    const used = new Set<number>();
    const allMatched = candidate.ports.every((cp) => {
      const j = e.ports.findIndex((ep, k) => !used.has(k) && cp.position.distanceTo(ep.position) <= DUP_POS_TOL);
      if (j < 0) return false;
      used.add(j);
      return true;
    });
    if (allMatched) return true;
  }
  return false;
}

function readPoint(line: PcfBlock['lines'][number], lineIndex: number, units: 'INCH' | 'MM'): GeoPoint | null {
  const [x, y, z] = [1, 2, 3].map((i) => parseFloat(line.tokens[i]));
  if (![x, y, z].every(Number.isFinite)) return null;
  const rawBore = line.tokens[4] !== undefined ? parseFloat(line.tokens[4]) : NaN;
  return {
    key: line.key,
    lineIndex,
    pos: new THREE.Vector3(x, y, z),
    bore: Number.isFinite(rawBore) && rawBore > 0 ? boreToInch(rawBore, units) : undefined,
    endToken: line.tokens[5]?.toUpperCase()
  };
}

function parseBlock(block: PcfBlock, units: 'INCH' | 'MM'): ParsedBlock | null {
  const ends: GeoPoint[] = [];
  const branches: GeoPoint[] = [];
  let centre: GeoPoint | undefined;
  block.lines.forEach((l, i) => {
    if (l.key === 'END-POINT') {
      const p = readPoint(l, i, units);
      if (p) ends.push(p);
    } else if (l.key === 'BRANCH1-POINT' || l.key === 'BRANCH2-POINT' || l.key === 'BRANCH3-POINT') {
      const p = readPoint(l, i, units);
      if (p) branches.push(p);
    } else if ((l.key === 'CENTRE-POINT' || l.key === 'CO-ORDS') && !centre) {
      const p = readPoint(l, i, units);
      if (p) centre = p;
    }
  });
  const type = componentTypeForBlock(block.type, ends.length + branches.length > 0);
  if (!type) return null;
  const attr = (key: string) => block.lines.find((l) => l.key === key)?.value;
  return { block, type, ends, branches, centre, attr };
}

function safeDir(v: THREE.Vector3, fallback?: THREE.Vector3): THREE.Vector3 {
  if (v.lengthSq() > 1e-10) return v.clone().normalize();
  return fallback ? fallback.clone().normalize() : new THREE.Vector3(1, 0, 0);
}

/**
 * Importador de PCF (AutoCAD Plant 3D / Isogen) sin pérdidas.
 *
 * Cada pieza guarda su bloque original (`parameters.pcf`): al reexportar, lo que no se tocó
 * sale igual que vino y lo que se movió reescribe solo sus coordenadas. Lee todos los bloques
 * de piezas (también OLET, INSTRUMENT, COUPLING, CROSS); WELD, GASKET, BOLT y SUPPORT no son
 * piezas en Plant y se cuentan como omitidos.
 */
export class PcfImporter {
  public static importFromPcf(
    pcfContent: string,
    specReader?: SpecDatabaseReader | null,
    activeSpec: string = 'CS150',
    options: PcfImportOptions = {}
  ): PcfImportResult {
    const doc = parsePcf(pcfContent);
    const warnings: string[] = [];
    const skipped: Record<string, number> = {};

    const parsed: ParsedBlock[] = [];
    // Soldaduras de campo del PCF (SKEY WF / FW / FFW): se marcan en la junta al conectar
    const fieldWelds: { pos: THREE.Vector3; kind: 'FW' | 'FFW'; allowance?: number }[] = [];
    for (const block of doc.blocks) {
      const units = doc.sections[block.section].boreUnits;
      const pb = parseBlock(block, units);
      if (pb) {
        parsed.push(pb);
        continue;
      }
      skipped[block.type] = (skipped[block.type] ?? 0) + 1;
      if (block.type === 'WELD') {
        const skey = block.lines.find((l) => l.key === 'SKEY')?.tokens[1]?.toUpperCase() ?? '';
        const ep = block.lines.find((l) => l.key === 'END-POINT');
        const p = ep ? readPoint(ep, 0, units) : null;
        const allowance = parseFloat(block.lines.find((l) => l.key === 'FIELD-FIT-ALLOWANCE')?.tokens[1] ?? '');
        const ffw = skey === 'FFW' || Number.isFinite(allowance);
        if (p && (skey === 'WF' || skey === 'FW' || skey === 'FFW')) {
          fieldWelds.push({ pos: p.pos, kind: ffw ? 'FFW' : 'FW', allowance: Number.isFinite(allowance) ? allowance : undefined });
        }
      }
    }

    const fallbackRef = options.sourceName ? cleanFileBase(options.sourceName) : '';
    const specOf = (sec: PcfSection) => sec.headerSpec || activeSpec;
    const refOf = (sec: PcfSection) => sec.pipelineReference || fallbackRef || `100-${specOf(sec)}`;
    // Las cabeceras sin piezas (línea vacía) no cuentan como línea
    const used = new Set(parsed.map((p) => p.block.section));
    const sections = doc.sections.filter((_, i) => used.has(i));
    const first = sections[0] ?? doc.sections[0];
    const lineRef = refOf(first);
    const firstNd = parsed.find((p) => p.ends[0]?.bore)?.ends[0].bore ?? 2;
    const graph = new PipingGraph(specOf(first), firstNd, 'SCH 40');
    graph.activeLineNumber = lineRef;
    if (options.connectionRules) graph.connectionRules = options.connectionRules;
    const lineHeaders: NonNullable<NonNullable<PipingGraph['pcfInfo']>['lineHeaders']> = {};
    for (const sec of sections) {
      lineHeaders[refOf(sec)] ??= { header: sec.header, boreUnits: sec.boreUnits, sourceName: options.sourceName };
    }
    graph.pcfInfo = {
      header: first.header,
      boreUnits: first.boreUnits,
      sourceName: options.sourceName,
      skipped: Object.keys(skipped).length ? skipped : undefined,
      lineHeaders
    };
    if (doc.sections.some((sec) => sec.coordUnits !== 'MM')) warnings.push('El PCF venía con coordenadas en pulgadas: se pasaron a mm, y así se exporta.');

    // Todos los puntos de conexión, para saber qué toca qué (cara de brida, boca del tapón)
    const allPoints = new PointIndex<{ owner: number; type: ComponentType }>(JOIN_TOL * 10);
    parsed.forEach((pb, i) => {
      for (const g of [...pb.ends, ...pb.branches]) allPoints.add(g.pos, { owner: i, type: pb.type });
    });
    const touches = (owner: number, p: THREE.Vector3, filter?: (t: ComponentType) => boolean) =>
      allPoints.near(p, JOIN_TOL).some(({ item }) => item.owner !== owner && (!filter || filter(item.type)));

    let pipeCount = 0;
    parsed.forEach((pb, idx) => {
      const comp = PcfImporter.buildComponent(pb, idx, doc, specOf(doc.sections[pb.block.section]), refOf(doc.sections[pb.block.section]), specReader, touches, warnings);
      if (!comp) return;
      graph.addComponent(comp);
      if (comp.type === 'PIPE') pipeCount++;
    });

    PcfImporter.connectCoincidentPorts(graph);
    const joints = fieldWelds.length ? Array.from(graph.joints.values()) : [];
    for (const fw of fieldWelds) {
      const joint = joints.find((j) => j.type !== 'FLANGED' && j.position.distanceTo(fw.pos) <= JOIN_TOL);
      if (joint) graph.setFieldWeld(joint.id, fw.kind, fw.allowance);
    }

    return {
      graph,
      componentCount: graph.components.size,
      pipeCount,
      lineReference: lineRef,
      lineReferences: Object.keys(lineHeaders),
      skipped,
      warnings
    };
  }

  private static buildComponent(
    pb: ParsedBlock,
    idx: number,
    doc: PcfDocument,
    headerSpec: string,
    lineRef: string,
    specReader: SpecDatabaseReader | null | undefined,
    touches: (owner: number, p: THREE.Vector3, filter?: (t: ComponentType) => boolean) => boolean,
    warnings: string[]
  ): Component | null {
    const { type, ends, branches, centre, attr } = pb;
    const id = `${type.toLowerCase()}_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    const specCode = attr('PIPING-SPEC')?.split(/\s+/)[0] || headerSpec;
    const skey = attr('SKEY')?.split(/\s+/)[0];
    const itemCode = attr('ITEM-CODE');
    const description =
      attr('ITEM-DESCRIPTION') || attr('DESCRIPTION') || (itemCode ? doc.materials.get(itemCode) : undefined);

    // Puntos que son puertos: END-POINT (en tapones solo la boca) y luego los BRANCH
    let portPoints: GeoPoint[] = [...ends, ...branches];
    let closedEnd: GeoPoint | undefined;
    if (type === 'CAP' && ends.length === 2) {
      const open0 = touches(idx, ends[0].pos);
      const open1 = touches(idx, ends[1].pos);
      const mouth = !open0 && open1 ? 1 : 0;
      portPoints = [ends[mouth]];
      closedEnd = ends[1 - mouth];
    }
    if (portPoints.length === 0) {
      warnings.push(`${pb.block.type} sin puntos de conexión: no se importó.`);
      return null;
    }

    const bores = portPoints.map((g) => g.bore);
    const mainNd = bores.find((b) => b !== undefined) ?? 2;
    const ndOf = (g: GeoPoint) => g.bore ?? mainNd;
    const pipeSpec = specReader?.findPipe(mainNd) ?? null;
    const odOf = (nd: number) =>
      pipeSpec && Math.abs(pipeSpec.nominalDiameter - nd) < 1e-6 ? pipeSpec.outerDiameter : specReader?.findPipe(nd)?.outerDiameter ?? estimateOuterDiameter(nd);
    const schedule = pipeSpec?.schedule || 'SCH 40';
    const scheduleAssumed = !pipeSpec?.schedule || specReader?.specName.toUpperCase() !== specCode.toUpperCase();
    const wt = pipeSpec?.wallThickness ?? wallThicknessFromSchedule(mainNd, '40') ?? 3.91;

    // Eje de la pieza: en excéntricas se quita el corrimiento de FLAT-DIRECTION
    const flat = attr('FLAT-DIRECTION') ? directionVector(attr('FLAT-DIRECTION')!) : null;
    let axis = ends.length >= 2 ? ends[1].pos.clone().sub(ends[0].pos) : new THREE.Vector3();
    let lateralOffset: number | undefined;
    if (flat && ends.length >= 2) {
      const f = new THREE.Vector3(...flat);
      lateralOffset = Math.abs(axis.dot(f));
      axis = axis.clone().addScaledVector(f, -axis.dot(f));
    }

    // Dirección hacia afuera de cada puerto
    const dirOf = (g: GeoPoint, k: number): THREE.Vector3 => {
      if (type === 'CAP' && closedEnd) return safeDir(g.pos.clone().sub(closedEnd.pos));
      if (centre && ((type === 'INSTRUMENT' && ends.length === 1) || type === 'ELBOW' || type === 'TEE' || type === 'CROSS' || type === 'OLET' || branches.includes(g))) {
        const d = g.pos.clone().sub(centre.pos);
        if (d.lengthSq() > 1e-10) return d.normalize();
      }
      if (ends.length >= 2 && ends.includes(g)) {
        const sign = g === ends[0] ? -1 : 1;
        return safeDir(axis.clone().multiplyScalar(sign), new THREE.Vector3(sign, 0, 0));
      }
      return safeDir(new THREE.Vector3(), new THREE.Vector3(k === 0 ? -1 : 1, 0, 0));
    };

    // Extremos de Plant: el token del END-POINT manda; si no, lo indica el SKEY
    const skeyEnds = endsFromSkey(skey, type);
    let faceIndex = -1;
    if (type === 'FLANGE') {
      if (portPoints.length >= 2) {
        const isPipe = (t: ComponentType) => t === 'PIPE';
        const hub0 = touches(idx, portPoints[0].pos, isPipe);
        const hub1 = touches(idx, portPoints[1].pos, isPipe);
        faceIndex = hub0 && !hub1 ? 1 : 0;
      } else {
        faceIndex = 0;
      }
    }
    const plantEndOf = (g: GeoPoint, k: number): string | undefined => {
      if (g.endToken && PCF_END_TO_PLANT[g.endToken]) {
        const e = PCF_END_TO_PLANT[g.endToken];
        // En bridas el END-POINT "BW" del lado caño de una SO sigue siendo SO
        if (type === 'FLANGE' && k !== faceIndex && skeyEnds.body === 'SO') return 'SO';
        return e;
      }
      if (type === 'FLANGE') return k === faceIndex ? skeyEnds.face : skeyEnds.body;
      if (type === 'PIPE') return pipeSpec?.plantEndTypes?.[0];
      return skeyEnds.body;
    };

    const ports: Port[] = portPoints.map((g, k) => {
      const nd = ndOf(g);
      const plantEnd = plantEndOf(g, k);
      return {
        id: `${id}_p${k + 1}`,
        componentId: id,
        index: k,
        position: g.pos.clone(),
        direction: dirOf(g, k),
        nominalDiameter: nd,
        outerDiameter: odOf(nd),
        wallThickness: wt,
        schedule,
        endType: plantEnd ? plantEndToAppEnd(plantEnd) : 'BW',
        plantEndType: plantEnd
      };
    });

    // Centerline y referencias de cada línea de geometría para reexportar
    const refs = new Map<number, string>();
    portPoints.forEach((g, k) => refs.set(g.lineIndex, `P${k}`));
    let centerline: THREE.Vector3[];
    const params: Component['parameters'] = {
      nominalDiameter: ports[0].nominalDiameter,
      outerDiameter: ports[0].outerDiameter,
      wallThickness: wt,
      schedule,
      ...(scheduleAssumed ? { scheduleAssumed } : {}),
      description,
      lineNumber: lineRef,
      itemCode,
      skey
    };

    if (type === 'PIPE') {
      centerline = [ports[0].position.clone(), (ports[1] ?? ports[0]).position.clone()];
      const len = centerline[0].distanceTo(centerline[1]);
      params.grossLength = len;
      params.cutLength = len;
      PcfImporter.readPipeExtras(pb, params);
    } else if (type === 'ELBOW' && ports.length >= 2) {
      const c = centre?.pos ?? PcfImporter.elbowVertex(ports[0], ports[1]);
      if (centre) refs.set(centre.lineIndex, 'C');
      const rawAngle = attr('ANGLE') ? parseFloat(attr('ANGLE')!) : NaN;
      const geomAngle = 180 - THREE.MathUtils.radToDeg(ports[0].direction.angleTo(ports[1].direction));
      const angle = Number.isFinite(rawAngle) ? (rawAngle > 360 ? rawAngle / 100 : rawAngle) : geomAngle;
      const takeOff = ports[0].position.distanceTo(c);
      params.angle = Math.round(angle * 100) / 100;
      params.takeOff = takeOff;
      params.radius = angle > 0.5 && angle < 179.5 ? takeOff / Math.tan(THREE.MathUtils.degToRad(angle) / 2) : takeOff;
      centerline = [ports[0].position.clone(), c.clone(), ports[1].position.clone()];
      try {
        const pStart = c.clone().addScaledVector(ports[0].direction, takeOff * 2);
        const pNext = c.clone().addScaledVector(ports[1].direction, takeOff * 2);
        const placement = calculateElbowPlacement(pStart, c, pNext, takeOff, params.radius);
        params.matrixElements = Array.from(placement.matrix.elements);
      } catch {
        warnings.push(`Codo en ${ports[0].position.toArray().map((v) => v.toFixed(0)).join(',')} sin geometría de giro válida.`);
      }
    } else if ((type === 'TEE' || type === 'CROSS') && ports.length >= 3) {
      const c = centre?.pos ?? ports[0].position.clone().lerp(ports[1].position, 0.5);
      if (centre) refs.set(centre.lineIndex, 'L1');
      centerline = [ports[0].position.clone(), c.clone(), ...ports.slice(1).map((p) => p.position.clone())];
      params.runTakeOff = ports[0].position.distanceTo(c);
      params.branchTakeOff = ports[2].position.distanceTo(c);
      if (ports[2].nominalDiameter !== ports[0].nominalDiameter) {
        params.reducedNominalDiameter = ports[2].nominalDiameter;
        params.reducedOuterDiameter = ports[2].outerDiameter;
      }
    } else if (type === 'OLET') {
      const c = centre?.pos ?? ports[0].position.clone().addScaledVector(ports[0].direction, -30);
      if (centre) refs.set(centre.lineIndex, 'L0');
      centerline = [c.clone(), ports[0].position.clone()];
      params.takeOff = c.distanceTo(ports[0].position);
    } else if (type === 'CAP') {
      const end = closedEnd?.pos ?? ports[0].position.clone().addScaledVector(ports[0].direction, -ports[0].outerDiameter * 0.6);
      if (closedEnd) refs.set(closedEnd.lineIndex, 'L1');
      centerline = [ports[0].position.clone(), end.clone()];
      params.faceToFace = ports[0].position.distanceTo(end);
    } else {
      centerline = ports.map((p) => p.position.clone());
      if (ports.length >= 2) params.faceToFace = ports[0].position.distanceTo(ports[1].position);
      if (centre) {
        refs.set(centre.lineIndex, `L${centerline.length}`);
        centerline.push(centre.pos.clone());
      }
      if (type === 'REDUCER' && ports.length >= 2 && ports[1].nominalDiameter !== ports[0].nominalDiameter) {
        params.reducedNominalDiameter = ports[1].nominalDiameter;
        params.reducedOuterDiameter = ports[1].outerDiameter;
      }
      if (type === 'REDUCER' && lateralOffset !== undefined) params.lateralOffset = lateralOffset;
    }

    const lines: PcfSourceLine[] = pb.block.lines.map((l, i) => {
      const ref = refs.get(i);
      if (!ref) return { raw: l.raw, key: l.key };
      return {
        raw: l.raw,
        key: l.key,
        ref,
        xyz: [parseFloat(l.tokens[1]), parseFloat(l.tokens[2]), parseFloat(l.tokens[3])],
        tail: l.tokens.slice(4).join(' ')
      };
    });
    params.pcf = { type: pb.block.type, lines };

    return {
      id,
      type,
      specCode,
      catalogId: itemCode || skey || type,
      ports,
      centerline,
      parameters: params
    };
  }

  /** Datos de taller propios de la app (TAG, END-PREPARATION) si el PCF los trae */
  private static readPipeExtras(pb: ParsedBlock, params: Component['parameters']): void {
    const tag = pb.attr('TAG');
    if (tag) params.nippleTag = tag;
    const prep = pb.attr('END-PREPARATION');
    if (prep && prep.includes('/')) {
      const parse = (v: string): NippleEndFinish | undefined => {
        const t = v.trim();
        if (t === 'Bisel' || t === 'BE') return 'Bisel';
        if (t === 'Plano' || t === 'PE') return 'Plano';
        if (t === 'Roscado' || t === 'TE') return 'Roscado';
        return undefined;
      };
      const [a, b] = prep.split('/');
      const e1 = parse(a);
      const e2 = parse(b);
      if (e1) params.endFinish1 = e1;
      if (e2) params.endFinish2 = e2;
    }
  }

  /** Vértice de un codo: punto más cercano entre las rectas de sus dos bocas */
  public static elbowVertex(a: Port, b: Port): THREE.Vector3 {
    const d1 = a.direction.clone().negate();
    const d2 = b.direction.clone().negate();
    const w = a.position.clone().sub(b.position);
    const A = d1.dot(d1);
    const B = d1.dot(d2);
    const C = d2.dot(d2);
    const D = d1.dot(w);
    const E = d2.dot(w);
    const den = A * C - B * B;
    if (Math.abs(den) < 1e-9) return a.position.clone().lerp(b.position, 0.5);
    const s = (B * E - C * D) / den;
    const t = (A * E - B * D) / den;
    const p1 = a.position.clone().addScaledVector(d1, s);
    const p2 = b.position.clone().addScaledVector(d2, t);
    return p1.lerp(p2, 0.5);
  }

  /** Nombre sugerido para un proyecto creado a partir de uno o varios archivos PCF */
  public static extractSuggestedProjectName(files: PcfBatchFile[]): string {
    if (!files.length) return 'Proyecto PCF';
    if (files.length === 1) return cleanFileBase(files[0].name) || 'Proyecto PCF';

    for (const f of files) {
      const m = /^\s*PROJECT-IDENTIFIER\s+(.+)$/m.exec(f.content);
      const id = m?.[1]?.trim();
      if (id && id !== 'ACHERO_PLANT_3D') return id;
    }
    const bases = files.map((f) => cleanFileBase(f.name)).filter(Boolean);
    const pref = commonPrefix(bases);
    if (pref.length >= 3) return pref;
    return `${bases[0] || 'PCF'} + ${files.length - 1} PCF`;
  }

  /** Vista previa rápida de archivo → líneas (PIPELINE-REFERENCE) para mostrar en el diálogo de importación */
  public static extractLinePreview(files: PcfBatchFile[]): { fileName: string; lineRef: string; lineRefs: string[] }[] {
    return files.map((f) => {
      const found = [...f.content.matchAll(/^PIPELINE-REFERENCE[ \t]+(\S.*?)[ \t]*$/gm)].map((m) => m[1]);
      const lineRefs = found.length ? [...new Set(found)] : [cleanFileBase(f.name) || f.name];
      return { fileName: f.name, lineRef: lineRefs[0], lineRefs };
    });
  }

  /**
   * Importa uno o varios archivos PCF juntos en un mismo grafo, opcionalmente integrándolos
   * sobre un proyecto activo existente sin pisar lo que ya estaba cargado.
   */
  public static importBatch(files: PcfBatchFile[], options: PcfBatchImportOptions = {}): PcfBatchImportResult {
    const warnings: string[] = [];
    const skipped: Record<string, number> = {};
    const importedFiles: PcfBatchImportResult['importedFiles'] = [];
    const addedCompIds = new Set<string>();
    let duplicateSkippedCount = 0;
    let totalComponentsAdded = 0;
    let totalPipesAdded = 0;

    let graph: PipingGraph | null = null;
    const baseHasComponents = Boolean(options.baseGraph && options.baseGraph.components.size > 0);
    if (baseHasComponents && options.baseGraph) {
      const clone = new PipingGraph(options.baseGraph.activeSpec, options.baseGraph.currentNominalDiameter, options.baseGraph.currentSchedule);
      clone.connectionRules = options.connectionRules ?? options.baseGraph.connectionRules;
      clone.deserialize(options.baseGraph.serialize());
      // Proteger el número de línea de piezas trazadas a mano antes de integrar nuevas líneas PCF
      for (const comp of clone.components.values()) {
        if (!comp.parameters.lineNumber && clone.activeLineNumber) {
          comp.parameters.lineNumber = clone.activeLineNumber;
        }
      }
      graph = clone;
    }

    const usedCompIds = new Set<string>(graph ? graph.components.keys() : []);
    const usedPortIds = new Set<string>(graph ? graph.ports.keys() : []);
    const usedJointIds = new Set<string>(graph ? graph.joints.keys() : []);

    const placed = new PointIndex<Component>(FACE_GAP_TOL);
    const place = (c: Component) => c.ports.forEach((p) => placed.add(p.position, c));
    if (graph) for (const c of graph.components.values()) place(c);

    for (let fileIdx = 0; fileIdx < files.length; fileIdx++) {
      const file = files[fileIdx];
      const single = PcfImporter.importFromPcf(
        file.content,
        options.specReader,
        options.activeSpec ?? (graph?.activeSpec || 'CS150'),
        {
          connectionRules: options.connectionRules ?? graph?.connectionRules,
          sourceName: file.name
        }
      );

      for (const [k, v] of Object.entries(single.skipped)) skipped[k] = (skipped[k] ?? 0) + v;
      for (const w of single.warnings) warnings.push(files.length > 1 ? `[${file.name}] ${w}` : w);

      if (single.componentCount === 0) {
        warnings.push(`"${file.name}" no tiene piezas de PCF que se puedan leer.`);
        continue;
      }

      if (!graph) {
        graph = new PipingGraph(single.graph.activeSpec, single.graph.currentNominalDiameter, single.graph.currentSchedule);
        graph.activeLineNumber = single.lineReference;
        graph.connectionRules = options.connectionRules ?? single.graph.connectionRules;
        graph.pcfInfo = {
          header: single.graph.pcfInfo?.header ?? [],
          boreUnits: single.graph.pcfInfo?.boreUnits ?? 'INCH',
          sourceName: file.name,
          lineHeaders: { ...(single.graph.pcfInfo?.lineHeaders ?? {}) }
        };
        if (options.baseGraph && options.baseGraph.supports.size > 0) {
          for (const [sid, s] of options.baseGraph.supports) graph.supports.set(sid, s);
        }
      } else {
        if (!graph.pcfInfo) {
          graph.pcfInfo = {
            header: single.graph.pcfInfo?.header ?? [],
            boreUnits: single.graph.pcfInfo?.boreUnits ?? 'INCH',
            sourceName: file.name,
            lineHeaders: {}
          };
        }
        graph.pcfInfo.lineHeaders = {
          ...(graph.pcfInfo.lineHeaders ?? {}),
          ...(single.graph.pcfInfo?.lineHeaders ?? {})
        };
      }

      const compIdMap = new Map<string, string>();
      const portIdMap = new Map<string, string>();
      let addedInFile = 0;
      let pipesInFile = 0;

      for (const comp of single.graph.components.values()) {
        if (isExactDuplicateComponent(comp, placed)) {
          duplicateSkippedCount++;
          continue;
        }

        let compId = comp.id;
        if (usedCompIds.has(compId)) {
          compId = `${comp.type.toLowerCase()}_b${fileIdx}_${Math.random().toString(36).slice(2, 7)}`;
        }
        usedCompIds.add(compId);
        compIdMap.set(comp.id, compId);

        const nextPorts: Port[] = comp.ports.map((p, k) => {
          let portId = p.id;
          if (usedPortIds.has(portId)) portId = `${compId}_p${k + 1}`;
          usedPortIds.add(portId);
          portIdMap.set(p.id, portId);
          return {
            ...p,
            id: portId,
            componentId: compId,
            position: p.position.clone(),
            direction: p.direction.clone(),
            connectedJointId: undefined
          };
        });

        const clonedComp: Component = {
          ...comp,
          id: compId,
          ports: nextPorts,
          centerline: comp.centerline.map((pt) => pt.clone()),
          parameters: {
            ...comp.parameters,
            lineNumber: comp.parameters.lineNumber || single.lineReference
          }
        };

        graph.addComponent(clonedComp);
        place(clonedComp);
        addedCompIds.add(compId);
        addedInFile++;
        totalComponentsAdded++;
        if (clonedComp.type === 'PIPE') {
          pipesInFile++;
          totalPipesAdded++;
        }
      }

      // Copiar juntas internas cuyos dos componentes fueron incorporados
      for (const joint of single.graph.joints.values()) {
        const mappedA = portIdMap.get(joint.portAId);
        const mappedB = portIdMap.get(joint.portBId);
        if (!mappedA || !mappedB) continue;
        const pA = graph.ports.get(mappedA);
        const pB = graph.ports.get(mappedB);
        if (!pA || !pB || pA.connectedJointId || pB.connectedJointId) continue;
        let jointId = joint.id;
        if (usedJointIds.has(jointId)) jointId = `jnt_b${fileIdx}_${Math.random().toString(36).slice(2, 8)}`;
        usedJointIds.add(jointId);
        graph.joints.set(jointId, {
          ...joint,
          id: jointId,
          portAId: mappedA,
          portBId: mappedB,
          position: joint.position.clone()
        });
        pA.connectedJointId = jointId;
        pB.connectedJointId = jointId;
      }

      importedFiles.push({
        name: file.name,
        lineReference: single.lineReference,
        lineReferences: single.lineReferences,
        componentCount: addedInFile,
        pipeCount: pipesInFile
      });
    }

    if (!graph) {
      const empty = new PipingGraph(options.activeSpec || 'CS150', 2, 'SCH 40');
      if (options.connectionRules) empty.connectionRules = options.connectionRules;
      return {
        graph: empty,
        addedState: empty.serialize(),
        importedFiles,
        duplicateSkippedCount,
        totalComponentsAdded,
        totalPipesAdded,
        skipped,
        warnings
      };
    }

    if (graph.pcfInfo) {
      graph.pcfInfo.skipped = Object.keys(skipped).length ? skipped : undefined;
    }

    // Coser bocas coincidentes entre distintos archivos PCF o con el proyecto activo
    PcfImporter.connectCoincidentPorts(graph);

    const fullSerialized = graph.serialize();
    const addedComponents: SerializedGraphState['components'] = {};
    for (const id of addedCompIds) {
      if (fullSerialized.components[id]) addedComponents[id] = fullSerialized.components[id];
    }
    const addedJoints: SerializedGraphState['joints'] = {};
    for (const [jid, j] of Object.entries(fullSerialized.joints)) {
      const compA = graph.ports.get(j.portAId)?.componentId;
      const compB = graph.ports.get(j.portBId)?.componentId;
      if ((compA && addedCompIds.has(compA)) || (compB && addedCompIds.has(compB))) {
        addedJoints[jid] = j;
      }
    }

    return {
      graph,
      addedState: {
        ...fullSerialized,
        components: addedComponents,
        joints: addedJoints
      },
      importedFiles,
      duplicateSkippedCount,
      totalComponentsAdded,
      totalPipesAdded,
      skipped,
      warnings
    };
  }

  /** Une los puertos que coinciden en posición y están enfrentados, con la regla de Plant */
  public static connectCoincidentPorts(graph: PipingGraph): void {
    const ports = Array.from(graph.ports.values());
    const open = new PointIndex<Port>(FACE_GAP_TOL);
    for (const p of ports) if (!p.connectedJointId) open.add(p.position, p);
    for (const a of ports) {
      if (a.connectedJointId) continue;
      let best: { p: Port; d: number } | null = null;
      for (const { item: b, d } of open.near(a.position, FACE_GAP_TOL)) {
        if (b === a || b.connectedJointId || b.componentId === a.componentId) continue;
        if (a.direction.dot(b.direction) > -0.95) continue;
        const tol = isFaceEnd(a) && isFaceEnd(b) ? FACE_GAP_TOL : JOIN_TOL;
        if (d <= tol && (!best || d < best.d)) best = { p: b, d };
      }
      if (!best) continue;
      const b = best.p;
      // Caño sin dato de spec: el extremo lo define la pieza a la que entra
      for (const [pipePort, other] of [[a, b], [b, a]] as const) {
        if (pipePort.plantEndType || graph.components.get(pipePort.componentId)?.type !== 'PIPE') continue;
        const o = (other.plantEndType || '').toUpperCase();
        pipePort.plantEndType = o === 'SW' || o === 'SO' ? 'PL' : o === 'PSW' ? 'PPL' : o.startsWith('THD') ? 'THDM' : other.plantEndType ? 'BV' : undefined;
        if (pipePort.plantEndType) pipePort.endType = plantEndToAppEnd(pipePort.plantEndType);
      }
      try {
        graph.connectPorts(a.id, b.id, undefined, { gapMm: best.d });
      } catch {
        // Puertos que no se pueden unir: quedan abiertos y se ven en el modelo
      }
    }
  }
}
