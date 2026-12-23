import jsQR from 'jsqr';
import type { XlsxSheet } from '../export/xlsx';
import type { PipingGraph } from '../graph/PipingGraph';
import type { Spool, SpoolResult } from '../spools/spoolEngine';
import { matchWelds, WeldRecord } from '../welds/weldLog';

export type QaStage = 'PENDIENTE' | 'CORTADO' | 'SOLDADO' | 'RX' | 'MONTADO';

export const QA_STAGE_ORDER: QaStage[] = ['PENDIENTE', 'CORTADO', 'SOLDADO', 'RX', 'MONTADO'];

export const QA_STAGE_LABEL: Record<QaStage, string> = {
  PENDIENTE: 'Pendiente',
  CORTADO: 'Cortado',
  SOLDADO: 'Soldado',
  RX: 'RX / END',
  MONTADO: 'Montado'
};

export const QA_STAGE_SHORT: Record<QaStage, string> = {
  PENDIENTE: 'Pend.',
  CORTADO: 'Cortado',
  SOLDADO: 'Soldado',
  RX: 'RX',
  MONTADO: 'Montado'
};

export const QA_STAGE_WEIGHT: Record<QaStage, number> = {
  PENDIENTE: 0,
  CORTADO: 0.25,
  SOLDADO: 0.55,
  RX: 0.8,
  MONTADO: 1
};

export interface SpoolQaRecord {
  spoolId: string;
  stage: QaStage;
  /** Huella geométrica en mm para conservar el avance aunque cambie el número de spool */
  center?: [number, number, number];
  inspector?: string;
  notes?: string;
  updatedAt: number;
}

export interface ResolvedSpoolQa {
  stage: QaStage;
  record: SpoolQaRecord | null;
  autoFromWelds: boolean;
}

export interface QaSummary {
  total: number;
  counts: Record<QaStage, number>;
  percent: number;
}

const SAME_SPOOL_MM = 60;

/** Centroide geométrico aproximado de un spool (mm, Z-up) */
export function spoolCentroid(graph: PipingGraph, spool: Spool): [number, number, number] | undefined {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (const id of spool.componentIds) {
    const comp = graph.components.get(id);
    if (!comp) continue;
    const pts = comp.ports.length ? comp.ports.map((p) => p.position) : comp.centerline;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
      sz += p.z;
      count++;
    }
  }
  if (!count) return undefined;
  return [Math.round(sx / count), Math.round(sy / count), Math.round(sz / count)];
}

/**
 * Resuelve la etapa QA/QC de cada spool:
 * 1) Marca manual por `spoolId`
 * 2) Marca manual por cercanía de centroide (`<= 60 mm`)
 * 3) Inferencia automática desde `weldLog` si todas las soldaduras de taller están soldadas o con END OK
 */
export function resolveSpoolQa(
  graph: PipingGraph,
  res: SpoolResult,
  records: SpoolQaRecord[],
  weldLog: WeldRecord[] = []
): Map<string, ResolvedSpoolQa> {
  const byId = new Map<string, SpoolQaRecord>();
  for (const r of records) byId.set(r.spoolId, r);

  const used = new Set<SpoolQaRecord>();
  const matched = new Map<string, SpoolQaRecord>();

  // 1) Coincidencia exacta por ID
  for (const sp of res.spools) {
    const hit = byId.get(sp.id);
    if (hit) {
      used.add(hit);
      matched.set(sp.id, hit);
    }
  }

  // 2) Coincidencia geométrica por centroide si se renumeró
  for (const sp of res.spools) {
    if (matched.has(sp.id)) continue;
    const c = spoolCentroid(graph, sp);
    if (!c) continue;
    let best: { rec: SpoolQaRecord; dist: number } | null = null;
    for (const rec of records) {
      if (used.has(rec) || !rec.center) continue;
      const dist = Math.hypot(rec.center[0] - c[0], rec.center[1] - c[1], rec.center[2] - c[2]);
      if (dist <= SAME_SPOOL_MM && (!best || dist < best.dist)) best = { rec, dist };
    }
    if (best) {
      used.add(best.rec);
      matched.set(sp.id, best.rec);
    }
  }

  // 3) Inferencia opcional desde weldLog
  const weldRows = weldLog.length ? matchWelds(res, weldLog).rows : [];
  const rowsByWeldKey = new Map(weldRows.map((r) => [r.key, r]));

  const out = new Map<string, ResolvedSpoolQa>();
  for (const sp of res.spools) {
    const rec = matched.get(sp.id) ?? null;
    if (rec) {
      out.set(sp.id, { stage: rec.stage, record: rec, autoFromWelds: false });
      continue;
    }

    if (sp.shopWelds.length > 0 && weldRows.length > 0) {
      const spRows = sp.shopWelds
        .map((w) => rowsByWeldKey.get(w.jointId ?? `olet:${w.componentIds[0]}`))
        .filter((r): r is NonNullable<typeof r> => !!r);
      if (spRows.length === sp.shopWelds.length) {
        const allApproved = spRows.every((r) => r.status === 'APROBADA');
        const hasNdtOk = spRows.some((r) => Boolean(r.data?.ndtMethod) && r.data?.ndtResult === 'OK');
        if (allApproved && hasNdtOk) {
          out.set(sp.id, { stage: 'RX', record: null, autoFromWelds: true });
          continue;
        }
        const allWelded = spRows.every((r) => r.status === 'SOLDADA' || r.status === 'APROBADA');
        if (allWelded) {
          out.set(sp.id, { stage: 'SOLDADO', record: null, autoFromWelds: true });
          continue;
        }
      }
    }

    out.set(sp.id, { stage: 'PENDIENTE', record: null, autoFromWelds: false });
  }
  return out;
}

/** Actualiza o crea registros QA/QC para uno o varios spools preservando su centroide geométrico */
export function applySpoolQaPatch(
  graph: PipingGraph,
  res: SpoolResult,
  records: SpoolQaRecord[],
  spoolIds: string[],
  stage: QaStage,
  meta?: { inspector?: string; notes?: string },
  now = Date.now()
): SpoolQaRecord[] {
  const next = [...records];
  const spById = new Map(res.spools.map((s) => [s.id, s]));

  for (const rawId of spoolIds) {
    const spool = spById.get(rawId);
    const center = spool ? spoolCentroid(graph, spool) : undefined;
    let idx = next.findIndex((r) => r.spoolId === rawId);
    if (idx < 0 && center) {
      idx = next.findIndex(
        (r) =>
          r.center &&
          Math.hypot(r.center[0] - center[0], r.center[1] - center[1], r.center[2] - center[2]) <= SAME_SPOOL_MM
      );
    }
    const prev = idx >= 0 ? next[idx] : undefined;
    const inspector = meta?.inspector !== undefined ? meta.inspector.trim() || undefined : prev?.inspector;
    const notes = meta?.notes !== undefined ? meta.notes.trim() || undefined : prev?.notes;
    const updated: SpoolQaRecord = {
      spoolId: rawId,
      stage,
      center: center ?? prev?.center,
      ...(inspector ? { inspector } : {}),
      ...(notes ? { notes } : {}),
      updatedAt: now
    };
    if (idx >= 0) next[idx] = updated;
    else next.push(updated);
  }
  return next;
}

/** Resumen de conteo y porcentaje ponderado de avance QA/QC */
export function computeQaSummary(res: SpoolResult, resolved: Map<string, { stage: QaStage }>): QaSummary {
  const counts: Record<QaStage, number> = {
    PENDIENTE: 0,
    CORTADO: 0,
    SOLDADO: 0,
    RX: 0,
    MONTADO: 0
  };
  let weightSum = 0;
  for (const sp of res.spools) {
    const stage = resolved.get(sp.id)?.stage ?? 'PENDIENTE';
    counts[stage]++;
    weightSum += QA_STAGE_WEIGHT[stage];
  }
  const total = res.spools.length;
  const percent = total ? Math.round((weightSum / total) * 100) : 0;
  return { total, counts, percent };
}

/**
 * Extrae el identificador de spool desde cualquier QR:
 * - URL de plano Achero (`https://.../?spool=...`)
 * - Esquema `achero://spool/<id>`
 * - Parámetro `spool=<id>` suelto
 * - JSON `{"spool":"..."}`
 * - Tag exacto o sufijo único (`SP01`, `-SP01`)
 */
export function parseSpoolQrPayload(raw: string, knownSpoolIds: string[] = []): string | null {
  const text = raw.trim();
  if (!text) return null;

  const matchKnown = (candidate: string): string | null => {
    const clean = candidate.trim();
    if (!clean) return null;
    const upper = clean.toUpperCase();
    const exact = knownSpoolIds.find((id) => id.toUpperCase() === upper);
    if (exact) return exact;
    const suffix = upper.startsWith('SP') ? `-${upper}` : upper;
    const suffixHits = knownSpoolIds.filter((id) => id.toUpperCase().endsWith(suffix));
    if (suffixHits.length === 1) return suffixHits[0];
    return null;
  };

  // 1) URL estándar o query string con ?spool= / &spool=
  try {
    const url = new URL(text);
    const param = url.searchParams.get('spool');
    if (param) return matchKnown(param) ?? param.trim();
    if (url.protocol === 'achero:' && url.hostname.toLowerCase() === 'spool') {
      const id = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      if (id) return matchKnown(id) ?? id;
    }
  } catch {
    const m = text.match(/[?&]spool=([^&\s#]+)/i);
    if (m) {
      const decoded = decodeURIComponent(m[1]);
      return matchKnown(decoded) ?? decoded.trim();
    }
  }

  // 2) Esquema achero://spool/<id> sin parsear por URL
  const schemeMatch = text.match(/^achero:\/\/spool\/(.+)$/i);
  if (schemeMatch) {
    const decoded = decodeURIComponent(schemeMatch[1].trim());
    return matchKnown(decoded) ?? decoded;
  }

  // 3) JSON {"spool": "..."} o {"spoolId": "..."}
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const obj = JSON.parse(text) as { spool?: unknown; spoolId?: unknown };
      const val = typeof obj.spool === 'string' ? obj.spool : typeof obj.spoolId === 'string' ? obj.spoolId : '';
      if (val.trim()) return matchKnown(val) ?? val.trim();
    } catch {
      // Sigue a coincidencia directa
    }
  }

  // 4) Coincidencia directa o sufijo contra spools conocidos
  const direct = matchKnown(text);
  if (direct) return direct;

  // 5) Patrón genérico de ID de spool de obra (`LINEA-SP01`)
  if (/-SP\d+$/i.test(text) && text.length <= 80) return text;
  return null;
}

/** Decodifica un código QR desde un buffer RGBA usando `jsqr` */
export function decodeQrFromRgba(data: Uint8ClampedArray, width: number, height: number): string | null {
  if (!width || !height || data.length < width * height * 4) return null;
  const hit = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  const value = hit?.data?.trim();
  return value || null;
}

/** Planilla Excel/XLSX de seguimiento QA/QC por spool */
export function spoolQaSheet(res: SpoolResult, resolved: Map<string, ResolvedSpoolQa>): XlsxSheet[] {
  return [
    {
      name: 'QA Spools',
      columns: [
        { header: 'Spool', width: 28 },
        { header: 'Línea', width: 18 },
        { header: 'Estado QA', width: 14 },
        { header: 'Origen', width: 12 },
        { header: 'Inspector', width: 18 },
        { header: 'Notas', width: 32 },
        { header: 'Actualizado', width: 18 }
      ],
      rows: res.spools.map((sp) => {
        const q = resolved.get(sp.id);
        const stage = q?.stage ?? 'PENDIENTE';
        const origin = q?.autoFromWelds ? 'Auto END' : q?.record ? 'Manual' : '—';
        const updated = q?.record?.updatedAt ? new Date(q.record.updatedAt).toLocaleString('es-AR') : '';
        return [sp.id, sp.lineNumber, QA_STAGE_LABEL[stage], origin, q?.record?.inspector ?? '', q?.record?.notes ?? '', updated];
      })
    }
  ];
}
