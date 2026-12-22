import type { XlsxSheet } from '../export/xlsx';
import { CHANGE_LABEL, ChangeKind, diffStates, FieldChange } from '../field/changeLog';
import { PipingGraph } from '../graph/PipingGraph';
import { pieceName } from '../pieceNames';
import { computeSpools, lineOf, SpoolResult } from '../spools/spoolEngine';
import { matchWelds, WeldRecord } from '../welds/weldLog';
import { ComponentType, SerializedComponent, SerializedGraphState, SerializedJoint, SerializedPort } from '../../types/piping';

/**
 * Compara el modelo actual con una revisión nueva de sus PCF. Las piezas importadas traen
 * identificadores nuevos: primero se emparejan con las actuales (mismo lugar, tramo corrido,
 * extremo compartido o cercanía) y recién después se listan las diferencias, con lo que cambia
 * en materiales, cortes y spools. No modifica el modelo.
 */

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const size = (v: V3) => Math.hypot(v[0], v[1], v[2]);
const gap = (a: V3, b: V3) => size(sub(a, b));
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const NO_SHIFT: V3 = [0, 0, 0];
/** Dos puntos son el mismo si están a menos de esto (los PCF redondean) */
const SAME = 1;

const centerOf = (c: SerializedComponent): V3 => {
  const pts = c.ports.length ? c.ports.map((p) => p.position) : c.centerline;
  if (!pts.length) return NO_SHIFT;
  const s = pts.reduce((n, p) => add(n, p), NO_SHIFT);
  return [s[0] / pts.length, s[1] / pts.length, s[2] / pts.length];
};
const describe = (c: SerializedComponent) => (c.parameters.description ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const sameNd = (a: SerializedComponent, b: SerializedComponent) => Math.abs(a.parameters.nominalDiameter - b.parameters.nominalDiameter) < 1e-3;
const axisOf = (c: SerializedComponent): V3 | null => {
  if (c.ports.length < 2) return null;
  const d = sub(c.ports[1].position, c.ports[0].position);
  const l = size(d);
  return l > 0 ? [d[0] / l, d[1] / l, d[2] / l] : null;
};
const parallel = (a: SerializedComponent, b: SerializedComponent) => {
  const [u, v] = [axisOf(a), axisOf(b)];
  return !u || !v || Math.abs(dot(u, v)) > 0.999;
};

/**
 * Qué puerto nuevo corresponde a cada puerto viejo: el PCF nuevo puede traer los extremos en otro
 * orden. Solo se dan vuelta si los dos extremos son iguales; una brida invertida sí es un cambio.
 */
function portOrder(a: SerializedComponent, b: SerializedComponent, shift: V3 = NO_SHIFT): number[] {
  const direct = b.ports.map((_, i) => i);
  if (a.ports.length !== b.ports.length || a.ports.length < 2) return direct;
  const [p, q] = b.ports;
  if (p.endType !== q.endType || Math.abs(p.nominalDiameter - q.nominalDiameter) > 1e-3) return direct;
  const off = (i: number, j: number) => gap(add(a.ports[i].position, shift), b.ports[j].position);
  return off(0, 1) + off(1, 0) + SAME < off(0, 0) + off(1, 1) ? [1, 0, ...direct.slice(2)] : direct;
}

const fits = (a: SerializedComponent, b: SerializedComponent, shift: V3): boolean => {
  if (a.ports.length !== b.ports.length || !a.ports.length) return false;
  const order = portOrder(a, b, shift);
  return a.ports.every((p, i) => gap(add(p.position, shift), b.ports[order[i]].position) <= SAME);
};

/** Identificador de la pieza en el CAD de origen, si el PCF lo trae */
function uciOf(c: SerializedComponent): string | null {
  const l = c.parameters.pcf?.lines.find((x) => x.key === 'UCI' || x.key === 'UNIQUE-COMPONENT-IDENTIFIER');
  return l?.raw.trim().split(/\s+/).slice(1).join(' ') || null;
}

/** Empareja piezas nuevas con actuales: id nuevo → id actual */
export function matchPieces(current: SerializedComponent[], next: SerializedComponent[]): Map<string, string> {
  const pairs = new Map<string, string>();
  const freeOld = new Map(current.map((c) => [c.id, c]));
  const freeNew = new Map(next.map((c) => [c.id, c]));
  const pair = (a: SerializedComponent, b: SerializedComponent) => {
    pairs.set(b.id, a.id);
    freeOld.delete(a.id);
    freeNew.delete(b.id);
  };
  /** Une cada pieza con la de menor puntaje, empezando por las parejas más seguras */
  const greedy = (score: (a: SerializedComponent, b: SerializedComponent) => number | null) => {
    const found: { a: SerializedComponent; b: SerializedComponent; s: number }[] = [];
    for (const b of freeNew.values()) {
      for (const a of freeOld.values()) {
        if (a.type !== b.type) continue;
        const s = score(a, b);
        if (s !== null) found.push({ a, b, s });
      }
    }
    found.sort((x, y) => x.s - y.s);
    for (const { a, b } of found) if (freeOld.has(a.id) && freeNew.has(b.id)) pair(a, b);
  };

  // 1. Identificador del CAD, si es único de los dos lados
  const unique = (list: SerializedComponent[]) => {
    const m = new Map<string, SerializedComponent | null>();
    for (const c of list) {
      const u = uciOf(c);
      if (u) m.set(u, m.has(u) ? null : c);
    }
    return m;
  };
  const oldUci = unique(current);
  for (const [u, b] of unique(next)) {
    const a = oldUci.get(u);
    if (a && b && a.type === b.type) pair(a, b);
  }

  // 2. Mismo lugar
  const differs = (a: SerializedComponent, b: SerializedComponent) => (sameNd(a, b) ? 0 : 2) + (describe(a) === describe(b) ? 0 : 1);
  greedy((a, b) => (fits(a, b, NO_SHIFT) ? differs(a, b) : null));

  // 3. Tramos que se corrieron enteros: gana el corrimiento que comparten más piezas
  const shifts: V3[] = [NO_SHIFT];
  for (let round = 0; round < 6 && freeNew.size && freeOld.size; round++) {
    const votes = new Map<string, { shift: V3; pieces: Set<string> }>();
    for (const b of freeNew.values()) {
      for (const a of freeOld.values()) {
        if (a.type !== b.type || !sameNd(a, b) || describe(a) !== describe(b)) continue;
        const shift = sub(centerOf(b), centerOf(a));
        if (!fits(a, b, shift)) continue;
        const k = shift.map((v) => Math.round(v)).join(',');
        const v = votes.get(k) ?? { shift, pieces: new Set<string>() };
        v.pieces.add(b.id);
        votes.set(k, v);
      }
    }
    const best = [...votes.values()].sort((x, y) => y.pieces.size - x.pieces.size || size(x.shift) - size(y.shift))[0];
    if (!best || best.pieces.size < 2) break;
    shifts.push(best.shift);
    greedy((a, b) => (fits(a, b, best.shift) ? differs(a, b) : null));
  }

  // 4. Comparten un extremo: caño alargado o accesorio cambiado por otro de distinto largo
  greedy((a, b) => {
    if (a.type === 'PIPE' && !parallel(a, b)) return null;
    let s: number | null = null;
    for (const [i, shift] of shifts.entries()) {
      const touch = a.ports.some((p) => b.ports.some((q) => gap(add(p.position, shift), q.position) <= SAME && dot(p.direction, q.direction) > 0.99));
      if (!touch) continue;
      const v = differs(a, b) * 1e5 + i * 10 + Math.min(1e4, gap(add(centerOf(a), shift), centerOf(b))) / 1e3;
      if (s === null || v < s) s = v;
    }
    return s;
  });

  // 5. Mismo centro (cambio de diámetro sin mover los ejes) o la igual más cercana
  greedy((a, b) => {
    if (!parallel(a, b)) return null;
    const d = gap(centerOf(a), centerOf(b));
    if (d <= 100) return differs(a, b) * 1e4 + d;
    return d <= 1000 && differs(a, b) === 0 ? 1e6 + d : null;
  });
  return pairs;
}

export interface RevisionLine {
  /** Línea del archivo nuevo */
  line: string;
  /** Línea del modelo con la que se compara (null: es una línea nueva) */
  current: string | null;
  revBefore?: string;
  revAfter?: string;
}

export type SpoolState = 'IGUAL' | 'CORRIDO' | 'MODIFICADO' | 'ANULADO' | 'NUEVO';
export const SPOOL_STATE_LABEL: Record<SpoolState, string> = {
  IGUAL: 'Sin cambios',
  CORRIDO: 'Igual, cambia de lugar',
  MODIFICADO: 'Modificado',
  ANULADO: 'Anulado',
  NUEVO: 'Nuevo'
};

export interface SpoolDelta {
  id: string;
  state: SpoolState;
  componentIds: string[];
  /** Soldaduras de este spool ya registradas como hechas */
  weldsDone: number;
}

export interface MaterialDelta {
  type: ComponentType;
  description: string;
  nd: number;
  before: number;
  after: number;
  /** Los caños van en metros */
  unit: 'm' | 'u';
}

export type CutState = 'NUEVO' | 'ANULADO' | 'ACORTAR' | 'REHACER';
export const CUT_STATE_LABEL: Record<CutState, string> = {
  NUEVO: 'Cortar',
  ANULADO: 'Sobra',
  ACORTAR: 'Se puede recortar',
  REHACER: 'Hay que rehacerlo'
};

export interface CutDelta {
  id: string;
  tag: string;
  spool: string;
  description: string;
  nd: number;
  before: number | null;
  after: number | null;
  state: CutState;
}

export interface RevisionComparison {
  lines: RevisionLine[];
  /** Líneas del modelo que el archivo nuevo no trae: no se comparan */
  skipped: string[];
  changes: FieldChange[];
  spools: SpoolDelta[];
  materials: MaterialDelta[];
  cuts: CutDelta[];
  /** Soldaduras de campo marcadas que la revisión ya no tiene */
  lostFieldWelds: number;
  /** Uniones con líneas que no vinieron en el archivo y que con la revisión quedan separadas */
  brokenLinks: { line: string; other: string }[];
  /** Cambio de cada pieza del modelo actual y de cada pieza de la revisión, para pintar el 3D */
  currentKinds: Map<string, ChangeKind>;
  nextKinds: Map<string, ChangeKind>;
  /** Piezas del modelo que entran en la comparación */
  scope: Set<string>;
  /** La revisión, con los identificadores de las piezas que siguen */
  nextGraph: PipingGraph;
}

const revisionOf = (g: PipingGraph, line: string, only: boolean): string | undefined => {
  const header = g.pcfInfo?.lineHeaders?.[line]?.header ?? (only ? g.pcfInfo?.header : undefined);
  const m = header?.map((h) => /^\s*REV(?:ISION)?\s+(\S.*?)\s*$/i.exec(h)).find(Boolean);
  return m?.[1];
};

const byLine = (g: PipingGraph, state: SerializedGraphState) => {
  const m = new Map<string, SerializedComponent[]>();
  for (const c of g.components.values()) {
    const l = lineOf(g, c);
    (m.get(l) ?? m.set(l, []).get(l)!).push(state.components[c.id]);
  }
  return m;
};

function matchLines(oldLines: Map<string, SerializedComponent[]>, newLines: Map<string, SerializedComponent[]>): Map<string, string | null> {
  const plain = (s: string) => s.toUpperCase().replace(/[\s_]+/g, '');
  const out = new Map<string, string | null>();
  const free = new Set(oldLines.keys());
  for (const l of newLines.keys()) {
    const same = [...free].find((x) => plain(x) === plain(l));
    if (same === undefined) continue;
    out.set(l, same);
    free.delete(same);
  }
  // Línea renombrada: la que tenga más piezas en el mismo lugar
  for (const [l, pieces] of newLines) {
    if (out.has(l)) continue;
    const best = [...free]
      .map((x) => ({ x, n: pieces.filter((b) => oldLines.get(x)!.some((a) => a.type === b.type && fits(a, b, NO_SHIFT))).length }))
      .sort((p, q) => q.n - p.n)[0];
    let hit = best && best.n >= Math.max(2, pieces.length * 0.3) ? best.x : null;
    // Renombrada y además corrida: la que tenga casi las mismas piezas
    if (hit === null) {
      const alike = [...free].map((x) => ({ x, r: likeness(oldLines.get(x)!, pieces) })).sort((p, q) => q.r - p.r)[0];
      if (alike && alike.r >= 0.6) hit = alike.x;
    }
    out.set(l, hit);
    if (hit !== null) free.delete(hit);
  }
  return out;
}

/** Parecido entre dos líneas por sus accesorios, de 0 a 1 */
function likeness(a: SerializedComponent[], b: SerializedComponent[]): number {
  const bag = (list: SerializedComponent[]) => list.filter((c) => c.type !== 'PIPE').map((c) => `${c.type}|${c.parameters.nominalDiameter}|${describe(c)}`);
  const [x, y] = [bag(a), bag(b)];
  const total = Math.max(x.length, y.length);
  let same = 0;
  for (const k of y) {
    const i = x.indexOf(k);
    if (i < 0) continue;
    x.splice(i, 1);
    same++;
  }
  return total >= 3 ? same / total : 0;
}

function brokenLinks(current: PipingGraph, scope: Set<string>, after: SerializedGraphState): { line: string; other: string }[] {
  const at = new Map(Object.values(after.components).flatMap((c) => c.ports.map((p) => [p.id, p.position] as const)));
  const out: { line: string; other: string }[] = [];
  for (const j of current.joints.values()) {
    const ends = [current.ports.get(j.portAId), current.ports.get(j.portBId)];
    const inside = ends.find((p) => p && scope.has(p.componentId));
    const outside = ends.find((p) => p && !scope.has(p.componentId));
    if (!inside || !outside) continue;
    const now = at.get(inside.id);
    if (now && gap(now, inside.position.toArray() as V3) <= SAME) continue;
    const name = (id: string) => lineOf(current, current.components.get(id)!);
    out.push({ line: name(inside.componentId), other: name(outside.componentId) });
  }
  return out;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Pasa a las piezas nuevas los identificadores de las actuales con que se emparejaron, y lo que el
 * PCF no trae y cargó el usuario: marca del caño, soldaduras de campo y peso real.
 */
function adopt(current: SerializedGraphState, next: SerializedGraphState, pairs: Map<string, string>, forDiff: boolean) {
  const portId = new Map<string, string>();
  const components: Record<string, SerializedComponent> = {};
  for (const c of Object.values(next.components)) {
    const old = current.components[pairs.get(c.id) ?? ''];
    if (!old) {
      components[c.id] = c;
      continue;
    }
    const order = portOrder(old, c);
    old.ports.forEach((p, i) => {
      if (order[i] !== undefined && c.ports[order[i]]) portId.set(c.ports[order[i]].id, p.id);
    });
    const [p, q] = [c.parameters, old.parameters];
    const parameters = { ...p, nippleTag: q.nippleTag };
    if (q.weightKg !== undefined && describe(old) === describe(c)) parameters.weightKg = q.weightKg;
    if (forDiff) {
      // Solo para comparar: nada de esto es un cambio de la revisión
      parameters.endFinish1 = q.endFinish1;
      parameters.endFinish2 = q.endFinish2;
      parameters.lineNumber = q.lineNumber;
    }
    const port = (x: SerializedPort, index: number): SerializedPort => ({ ...x, id: portId.get(x.id) ?? x.id, componentId: old.id, index });
    const ports = forDiff ? order.map((k, i) => port(c.ports[k], i)) : c.ports.map((x) => port(x, x.index));
    components[old.id] = { ...c, id: old.id, parameters, ports };
  }
  const oldJoints = new Map(Object.values(current.joints).map((j) => [pairKey(j.portAId, j.portBId), j]));
  const joints: Record<string, SerializedJoint> = {};
  const jointId = new Map<string, string>();
  for (const j of Object.values(next.joints)) {
    const a = portId.get(j.portAId) ?? j.portAId;
    const b = portId.get(j.portBId) ?? j.portBId;
    const old = oldJoints.get(pairKey(a, b));
    const id = old?.id ?? j.id;
    jointId.set(j.id, id);
    joints[id] = { ...j, id, portAId: a, portBId: b, fieldWeld: j.fieldWeld ?? old?.fieldWeld, fieldAllowanceMm: j.fieldAllowanceMm ?? old?.fieldAllowanceMm };
  }
  for (const c of Object.values(components)) {
    c.ports = c.ports.map((p) => (p.connectedJointId ? { ...p, connectedJointId: jointId.get(p.connectedJointId) ?? p.connectedJointId } : p));
  }
  return { ...next, components, joints };
}

/** Las piezas elegidas con las juntas que tienen entre ellas */
function subState(state: SerializedGraphState, ids: Set<string>): SerializedGraphState {
  const owner = new Map<string, string>();
  for (const c of Object.values(state.components)) for (const p of c.ports) owner.set(p.id, c.id);
  const joints = Object.fromEntries(Object.entries(state.joints).filter(([, j]) => ids.has(owner.get(j.portAId) ?? '') && ids.has(owner.get(j.portBId) ?? '')));
  const components = Object.fromEntries(
    Object.entries(state.components)
      .filter(([id]) => ids.has(id))
      .map(([id, c]) => [id, { ...c, ports: c.ports.map((p) => (p.connectedJointId && !joints[p.connectedJointId] ? { ...p, connectedJointId: undefined } : p)) }])
  );
  return { ...state, components, joints, supports: [] };
}

function toGraph(state: SerializedGraphState, like: PipingGraph): PipingGraph {
  const g = new PipingGraph(state.activeSpec, state.currentNominalDiameter, state.currentSchedule);
  g.connectionRules = like.connectionRules;
  // El importador completa las cabeceras del modelo base: que no toque las del original
  g.deserialize({ ...state, pcf: state.pcf && { ...state.pcf } });
  return g;
}

function materialDeltas(before: PipingGraph, after: PipingGraph): MaterialDelta[] {
  const rows = new Map<string, MaterialDelta>();
  const count = (g: PipingGraph, side: 'before' | 'after') => {
    for (const b of g.calculateBillOfMaterials()) {
      const pipe = b.type === 'PIPE';
      const key = [b.type, b.description.trim().toUpperCase(), b.nominalDiameter].join('|');
      const r = rows.get(key) ?? { type: b.type, description: b.description, nd: b.nominalDiameter, before: 0, after: 0, unit: pipe ? 'm' : 'u' };
      r[side] += pipe ? b.totalCutLengthMm / 1000 : b.quantity;
      rows.set(key, r);
    }
  };
  count(before, 'before');
  count(after, 'after');
  return [...rows.values()].filter((r) => Math.abs(r.after - r.before) >= (r.unit === 'm' ? 0.001 : 0.5));
}

function cutDeltas(before: SpoolResult, after: SpoolResult): CutDelta[] {
  const list = (r: SpoolResult) => new Map(r.spools.flatMap((s) => s.cuts.map((c) => [c.componentId, { ...c, spool: s.id }] as const)));
  const [a, b] = [list(before), list(after)];
  const out: CutDelta[] = [];
  const row = (id: string, state: CutState) => {
    const [x, y] = [a.get(id), b.get(id)];
    const c = (x ?? y)!;
    out.push({ id, tag: x?.nippleId ?? 'nuevo', spool: c.spool, description: (y ?? c).description, nd: (y ?? c).nominalDiameter, before: x?.cutLengthMm ?? null, after: y?.cutLengthMm ?? null, state });
  };
  for (const [id, x] of a) {
    const y = b.get(id);
    if (!y) row(id, 'ANULADO');
    else if (Math.abs(x.nominalDiameter - y.nominalDiameter) > 1e-3 || x.description.trim() !== y.description.trim()) row(id, 'REHACER');
    else if (Math.abs(x.cutLengthMm - y.cutLengthMm) >= 1) row(id, y.cutLengthMm < x.cutLengthMm ? 'ACORTAR' : 'REHACER');
  }
  for (const id of b.keys()) if (!a.has(id)) row(id, 'NUEVO');
  return out;
}

function spoolDeltas(before: SpoolResult, after: SpoolResult, changes: FieldChange[], weldLog: WeldRecord[]): SpoolDelta[] {
  const changed = new Set<string>();
  const carried = new Set<string>();
  for (const c of changes) for (const id of c.componentIds ?? [c.componentId]) (c.kind === 'moved' && c.shift ? carried : changed).add(id);
  const shiftOf = new Map<string, string>();
  for (const c of changes) if (c.shift) for (const id of c.componentIds ?? [c.componentId]) shiftOf.set(id, c.shift.map((v) => Math.round(v)).join());
  const done = new Map<string, number>();
  for (const r of matchWelds(before, weldLog).rows) {
    if (r.status !== 'PENDIENTE') for (const id of r.weld.spoolIds) done.set(id, (done.get(id) ?? 0) + 1);
  }
  const survived = new Set<string>();
  const out: SpoolDelta[] = before.spools.map((s) => {
    const homes = new Set(s.componentIds.map((id) => after.spoolOf.get(id)).filter((x): x is string => Boolean(x)));
    homes.forEach((h) => survived.add(h));
    const target = homes.size === 1 ? after.spools.find((x) => homes.has(x.id)) : undefined;
    const sameSet = target && target.componentIds.length === s.componentIds.length && s.componentIds.every((id) => after.spoolOf.get(id) === target.id);
    // Todo el spool corrido lo mismo sigue sirviendo; una parte corrida, no
    const moves = new Set(s.componentIds.map((id) => shiftOf.get(id) ?? ''));
    const state: SpoolState = !homes.size
      ? 'ANULADO'
      : !sameSet || s.componentIds.some((id) => changed.has(id)) || moves.size > 1 || target.shopWelds.length !== s.shopWelds.length
        ? 'MODIFICADO'
        : s.componentIds.some((id) => carried.has(id))
          ? 'CORRIDO'
          : 'IGUAL';
    return { id: s.id, state, componentIds: s.componentIds, weldsDone: done.get(s.id) ?? 0 };
  });
  for (const s of after.spools) if (!survived.has(s.id)) out.push({ id: `${s.id} (rev. nueva)`, state: 'NUEVO', componentIds: s.componentIds, weldsDone: 0 });
  return out;
}

function kindsOf(changes: FieldChange[]): Map<string, ChangeKind> {
  const m = new Map<string, ChangeKind>();
  for (const c of changes) {
    for (const id of c.componentIds ?? [c.componentId]) if (!m.has(id) || c.kind === 'edited') m.set(id, c.kind);
  }
  return m;
}

export function compareRevision(current: PipingGraph, next: PipingGraph, weldLog: WeldRecord[] = []): RevisionComparison {
  const oldState = current.serialize();
  const newState = next.serialize();
  const oldLines = byLine(current, oldState);
  const newLines = byLine(next, newState);
  const map = matchLines(oldLines, newLines);

  const pairs = new Map<string, string>();
  const scope = new Set<string>();
  for (const [l, pieces] of newLines) {
    const old = map.get(l);
    if (old === null || old === undefined) continue;
    for (const c of oldLines.get(old)!) scope.add(c.id);
    for (const [b, a] of matchPieces(oldLines.get(old)!, pieces)) pairs.set(b, a);
  }

  const before = subState(oldState, scope);
  const after = adopt(before, newState, pairs, true);
  const all = diffStates(before, after);
  const changes = all.filter((c) => c.kind !== 'fieldWeld');
  const beforeGraph = toGraph(before, current);
  const nextGraph = toGraph(after, current);
  const [oldSpools, newSpools] = [computeSpools(beforeGraph), computeSpools(nextGraph)];
  const kinds = kindsOf(changes);
  const matched = new Set([...map.values()].filter((x) => x !== null));

  return {
    lines: [...map].map(([line, cur]) => ({
      line,
      current: cur,
      revBefore: cur === null ? undefined : revisionOf(current, cur, oldLines.size === 1),
      revAfter: revisionOf(next, line, newLines.size === 1)
    })),
    skipped: [...oldLines.keys()].filter((l) => !matched.has(l)),
    changes,
    spools: spoolDeltas(oldSpools, newSpools, changes, weldLog),
    materials: materialDeltas(beforeGraph, nextGraph),
    cuts: cutDeltas(oldSpools, newSpools),
    lostFieldWelds: all.length - changes.length,
    brokenLinks: brokenLinks(current, scope, after),
    currentKinds: new Map([...kinds].filter(([, k]) => k !== 'added')),
    nextKinds: new Map([...kinds].filter(([, k]) => k !== 'deleted')),
    scope,
    nextGraph
  };
}

/**
 * Modelo de la revisión nueva para seguir trabajando: las líneas del archivo reemplazan a las que
 * había y el resto queda igual. `importOver` importa los PCF sobre el modelo que se le pasa.
 */
export function buildRevisionState(
  current: PipingGraph,
  scope: Set<string>,
  importOver: (base: PipingGraph) => { graph: PipingGraph; addedState: SerializedGraphState }
): SerializedGraphState {
  const oldState = current.serialize();
  const keep = new Set(Object.keys(oldState.components).filter((id) => !scope.has(id)));
  const { graph, addedState } = importOver(toGraph(subState(oldState, keep), current));
  const merged = graph.serialize();
  const map = matchLines(byLine(current, oldState), byLine(toGraph(addedState, current), addedState));
  const oldLines = byLine(current, oldState);
  const pairs = new Map<string, string>();
  const isNew = new Set(Object.keys(addedState.components));
  for (const [l, pieces] of byLine(graph, merged)) {
    const old = map.get(l);
    if (old === null || old === undefined) continue;
    for (const [b, a] of matchPieces(oldLines.get(old)!.filter((c) => scope.has(c.id)), pieces.filter((c) => isNew.has(c.id)))) pairs.set(b, a);
  }
  return { ...adopt(oldState, merged, pairs, false), supports: oldState.supports };
}

export function summarizeRevision(c: RevisionComparison): string {
  if (!c.changes.length) return 'La revisión nueva es igual al modelo actual.';
  const n = (k: ChangeKind) => c.changes.filter((x) => x.kind === k).reduce((t, x) => t + (x.componentIds?.length ?? 1), 0);
  const words: [ChangeKind, string, string][] = [
    ['added', 'agregada', 'agregadas'],
    ['deleted', 'borrada', 'borradas'],
    ['moved', 'movida o con otro largo', 'movidas o con otro largo'],
    ['edited', 'cambiada', 'cambiadas']
  ];
  return words
    .map(([k, one, many]) => (n(k) ? `${n(k)} ${n(k) === 1 ? one : many}` : ''))
    .filter(Boolean)
    .join(', ');
}

export function revisionSheets(c: RevisionComparison): XlsxSheet[] {
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const r1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
  return [
    {
      name: 'Cambios',
      columns: [
        { header: 'Cambio', width: 11 },
        { header: 'Pieza', width: 52 },
        { header: 'Detalle', width: 80 }
      ],
      rows: c.changes.map((x) => [CHANGE_LABEL[x.kind], x.label, x.details.join(' · ')])
    },
    {
      name: 'Spools',
      columns: [
        { header: 'Spool', width: 28 },
        { header: 'Estado', width: 24 },
        { header: 'Soldaduras ya hechas', width: 20 }
      ],
      rows: c.spools.map((s) => [s.id, SPOOL_STATE_LABEL[s.state], s.weldsDone])
    },
    {
      name: 'Materiales',
      columns: [
        { header: 'Pieza', width: 12 },
        { header: 'Descripción', width: 52 },
        { header: 'ND (pulg)', width: 10 },
        { header: 'Había', width: 10 },
        { header: 'Hay', width: 10 },
        { header: 'Diferencia', width: 11 },
        { header: 'Unidad', width: 8 }
      ],
      rows: c.materials.map((m) => [pieceName(m.type), m.description, m.nd, r3(m.before), r3(m.after), r3(m.after - m.before), m.unit])
    },
    {
      name: 'Cortes',
      columns: [
        { header: 'Caño', width: 12 },
        { header: 'Spool', width: 24 },
        { header: 'Qué hacer', width: 20 },
        { header: 'Largo anterior (mm)', width: 18 },
        { header: 'Largo nuevo (mm)', width: 16 },
        { header: 'ND (pulg)', width: 10 },
        { header: 'Descripción', width: 46 }
      ],
      rows: c.cuts.map((x) => [x.tag, x.spool, CUT_STATE_LABEL[x.state], r1(x.before), r1(x.after), x.nd, x.description])
    }
  ];
}
