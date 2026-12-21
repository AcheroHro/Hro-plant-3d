import type { XlsxSheet } from '../export/xlsx';
import type { PipingGraph } from '../graph/PipingGraph';
import { computeSpools } from '../spools/spoolEngine';

/**
 * Reparto de los cortes de caño en tiras comerciales para comprar y desperdiciar lo menos posible.
 * Prueba varios órdenes y se queda con el que usa menos tiras; con el mínimo teórico al lado se
 * ve si todavía se podría mejorar.
 */

export interface CutPiece {
  id: string;
  label: string;
  spool: string;
  lengthMm: number;
}

export interface CutGroup {
  key: string;
  nominalDiameter: number;
  /** 'S/D' cuando el PCF no lo trae: hay que confirmarlo antes de comprar */
  schedule: string;
  material: string;
  /** Spec de la cañería: acero y plástico del mismo diámetro no salen de la misma tira */
  spec: string;
  pieces: CutPiece[];
}

export interface CutOptions {
  /** Largo de la tira nueva: 6000 o 12000 mm */
  barMm: number;
  /** Lo que se come la sierra o el disco en cada corte */
  kerfMm: number;
  /** Desde qué largo un sobrante se guarda en vez de tirarse */
  minUsefulMm: number;
  /** Sobrantes que ya hay en el pañol, por grupo */
  offcuts?: Record<string, number[]>;
}

export interface CutBar {
  lengthMm: number;
  /** Es un sobrante del pañol, no una tira nueva */
  fromStock: boolean;
  pieces: CutPiece[];
  leftoverMm: number;
}

export interface CutPlan {
  group: CutGroup;
  bars: CutBar[];
  newBars: number;
  /** Ningún reparto puede usar menos tiras que esto */
  minimumBars: number;
  /** Cortes más largos que la tira: hay que empalmar o comprar otra medida */
  tooLong: CutPiece[];
  usedMm: number;
  usefulMm: number;
  scrapMm: number;
  /** Desperdicio sobre lo consumido (los sobrantes que sirven no cuentan) */
  scrapPct: number;
}

/** Los PCF escriben la medida en la descripción ("Cano 3\" L=100 (TD-1041)"): es el mismo material */
function materialName(description: string): string {
  return (
    description
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\bL\s*=\s*\d+([.,]\d+)?\s*(mm)?/gi, ' ')
      .replace(/(\d+-)?\d+(\/\d+|[.,]\d+)?\s*("|″|'')/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Caño'
  );
}

/** Agrupa los cortes del modelo: solo se mezclan caños de igual spec, diámetro, schedule y material */
export function cutGroups(graph: PipingGraph): CutGroup[] {
  const res = computeSpools(graph);
  const withAllowance = new Map(res.spools.flatMap((s) => s.cuts).map((c) => [c.componentId, c.cutLengthMm]));
  const groups = new Map<string, CutGroup>();
  for (const c of graph.calculatePipeCutList()) {
    const lengthMm = withAllowance.get(c.componentId) ?? c.cutLengthMm;
    if (lengthMm < 0.5) continue;
    const material = materialName(c.description || '');
    const spec = graph.components.get(c.componentId)?.specCode ?? '';
    const key = [spec, c.nominalDiameter, c.schedule, material].join('|').toUpperCase();
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, nominalDiameter: c.nominalDiameter, schedule: c.schedule, material, spec, pieces: [] }));
    g.pieces.push({ id: c.componentId, label: c.nippleId, spool: res.spoolOf.get(c.componentId) ?? '', lengthMm });
  }
  return [...groups.values()].sort((a, b) => b.nominalDiameter - a.nominalDiameter || a.key.localeCompare(b.key));
}

const EPS = 1e-6;
const used = (pieces: CutPiece[]) => pieces.reduce((n, p) => n + p.lengthMm, 0);

/** Entra si alcanza el largo con un corte entre pieza y pieza; el último puede caer justo en la punta */
const fits = (bar: { lengthMm: number; pieces: CutPiece[]; sum: number }, len: number, kerf: number) =>
  bar.sum + len + kerf * bar.pieces.length <= bar.lengthMm + EPS;

interface Work {
  lengthMm: number;
  fromStock: boolean;
  pieces: CutPiece[];
  sum: number;
}

function pack(order: CutPiece[], stock: number[], o: CutOptions): Work[] {
  const bars: Work[] = stock.map((lengthMm) => ({ lengthMm, fromStock: true, pieces: [], sum: 0 }));
  for (const p of order) {
    let best: Work | null = null;
    let bestRoom = Infinity;
    for (const bar of bars) {
      if (!fits(bar, p.lengthMm, o.kerfMm)) continue;
      // Primero lo que ya está empezado o es sobrante; ahí, donde quede más justo
      const room = bar.lengthMm - bar.sum - p.lengthMm;
      if (room < bestRoom) {
        best = bar;
        bestRoom = room;
      }
    }
    if (!best) bars.push((best = { lengthMm: o.barMm, fromStock: false, pieces: [], sum: 0 }));
    best.pieces.push(p);
    best.sum += p.lengthMm;
  }
  return bars.filter((b) => b.pieces.length);
}

/** Azar repetible: con los mismos cortes sale siempre el mismo plan */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function optimizeCuts(group: CutGroup, o: CutOptions): CutPlan {
  const stock = (o.offcuts?.[group.key] ?? []).filter((l) => l > 0);
  const longest = Math.max(o.barMm, ...stock);
  const tooLong = group.pieces.filter((p) => p.lengthMm > longest + EPS);
  const pieces = group.pieces.filter((p) => p.lengthMm <= longest + EPS).sort((a, b) => b.lengthMm - a.lengthMm);
  // Un corte más largo que la tira nueva solo puede salir de un sobrante grande: va primero
  const noBar = (p: CutPiece) => p.lengthMm > o.barMm + EPS;

  const total = used(pieces);
  const score = (bars: Work[]): number[] => {
    const news = bars.filter((b) => !b.fromStock);
    const left = bars.map((b) => Math.max(0, b.lengthMm - b.sum - o.kerfMm * b.pieces.length));
    // Menos tiras; después menos recorte que no sirve; después el sobrante más largo posible
    return [news.length, left.filter((l) => l < o.minUsefulMm).reduce((n, l) => n + l, 0), -Math.max(0, ...left)];
  };
  const better = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 0.5) return a[i] < b[i];
    return false;
  };

  let best = pack(pieces, stock, o);
  let bestScore = score(best);
  const rnd = seeded(group.pieces.length * 7919 + Math.round(total));
  const tries = pieces.length > 400 ? 60 : 400;
  for (let k = 0; k < tries && pieces.length > 2; k++) {
    // Mantiene más o menos el orden de mayor a menor, con cambios al azar
    const mix = 0.05 + 0.5 * (k / tries);
    const order = pieces
      .map((p) => ({ p, w: (noBar(p) ? 1e9 : 0) + p.lengthMm * (1 + (rnd() - 0.5) * 2 * mix) }))
      .sort((a, b) => b.w - a.w)
      .map((x) => x.p);
    const bars = pack(order, stock, o);
    const s = score(bars);
    if (better(s, bestScore)) {
      best = bars;
      bestScore = s;
    }
  }

  // Un corte que no entró en ningún sobrante y es más largo que la tira no se puede hacer
  const impossible = best.filter((b) => !b.fromStock && b.sum > b.lengthMm + EPS).flatMap((b) => b.pieces);
  const bars: CutBar[] = best
    .filter((b) => b.sum <= b.lengthMm + EPS)
    .map((b) => ({
      lengthMm: b.lengthMm,
      fromStock: b.fromStock,
      pieces: [...b.pieces].sort((x, y) => y.lengthMm - x.lengthMm),
      leftoverMm: Math.max(0, b.lengthMm - b.sum - o.kerfMm * b.pieces.length)
    }))
    .sort((a, b) => Number(b.fromStock) - Number(a.fromStock) || a.leftoverMm - b.leftoverMm);

  const placed = bars.flatMap((b) => b.pieces);
  // n piezas en una tira gastan n-1 cortes: por eso se le suma un corte a cada tira
  const need = used(placed) + o.kerfMm * placed.length - stock.reduce((n, l) => n + l + o.kerfMm, 0);
  const byLength = Math.ceil(need / (o.barMm + o.kerfMm) - EPS);
  // Dos cortes de más de media tira no pueden compartirla
  const halves = stock.length ? 0 : placed.filter((p) => p.lengthMm * 2 + o.kerfMm > o.barMm + EPS).length;
  const minimumBars = Math.max(0, byLength, halves);

  const consumed = bars.reduce((n, b) => n + b.lengthMm, 0);
  const usefulMm = bars.filter((b) => b.leftoverMm >= o.minUsefulMm).reduce((n, b) => n + b.leftoverMm, 0);
  const usedMm = bars.reduce((n, b) => n + used(b.pieces), 0);
  const scrapMm = consumed - usefulMm - usedMm;
  return {
    group,
    bars,
    newBars: bars.filter((b) => !b.fromStock).length,
    minimumBars,
    tooLong: [...tooLong, ...impossible],
    usedMm,
    usefulMm,
    scrapMm,
    scrapPct: consumed ? (scrapMm / Math.max(1, consumed - usefulMm)) * 100 : 0
  };
}

export function cutPlanSheets(plans: CutPlan[], o: CutOptions): XlsxSheet[] {
  const r = (v: number) => Math.round(v * 10) / 10;
  const rows: (string | number)[][] = [];
  for (const p of plans) {
    p.bars.forEach((bar, i) => {
      bar.pieces.forEach((c, k) =>
        rows.push([p.group.nominalDiameter, p.group.schedule, p.group.material, p.group.spec, i + 1, bar.fromStock ? 'Sobrante' : 'Tira nueva', bar.lengthMm, k + 1, c.label, c.spool, r(c.lengthMm), k === bar.pieces.length - 1 ? r(bar.leftoverMm) : ''])
      );
    });
  }
  return [
    {
      name: 'Compra',
      columns: [
        { header: 'ND (pulg)', width: 10 },
        { header: 'Schedule', width: 10 },
        { header: 'Material', width: 36 },
        { header: 'Spec', width: 16 },
        { header: 'Tiras nuevas', width: 13 },
        { header: 'Largo tira (mm)', width: 15 },
        { header: 'Sobrantes usados', width: 17 },
        { header: 'Cortes', width: 8 },
        { header: 'Metros de corte', width: 15 },
        { header: 'Sobrante útil (m)', width: 17 },
        { header: 'Desperdicio (%)', width: 15 },
        { header: 'Cortes que no entran', width: 30 }
      ],
      rows: plans.map((p) => [
        p.group.nominalDiameter,
        p.group.schedule,
        p.group.material,
        p.group.spec,
        p.newBars,
        o.barMm,
        p.bars.filter((b) => b.fromStock).length,
        p.group.pieces.length,
        Math.round(p.usedMm) / 1000,
        Math.round(p.usefulMm) / 1000,
        r(p.scrapPct),
        p.tooLong.map((c) => `${c.label} (${Math.round(c.lengthMm)})`).join(', ')
      ])
    },
    {
      name: 'Plan de corte',
      columns: [
        { header: 'ND (pulg)', width: 10 },
        { header: 'Schedule', width: 10 },
        { header: 'Material', width: 36 },
        { header: 'Spec', width: 16 },
        { header: 'Tira', width: 7 },
        { header: 'Origen', width: 12 },
        { header: 'Largo tira (mm)', width: 15 },
        { header: 'Orden', width: 8 },
        { header: 'Corte', width: 10 },
        { header: 'Spool', width: 24 },
        { header: 'Largo (mm)', width: 12 },
        { header: 'Sobra (mm)', width: 12 }
      ],
      rows
    }
  ];
}
