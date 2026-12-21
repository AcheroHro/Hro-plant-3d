import type { XlsxSheet } from '../export/xlsx';
import { SpoolResult, SpoolWeld } from '../spools/spoolEngine';

/**
 * Registro de soldaduras (weld log): quién soldó cada unión, con qué procedimiento y coladas,
 * y cómo dieron los controles. Se guarda en el proyecto aparte del modelo, porque la numeración
 * (SW-001) cambia al editar la línea y el dato de obra no se puede correr de una junta a otra.
 */

export type WeldResult = 'OK' | 'NO';
export type NdtMethod = 'RT' | 'UT' | 'PT' | 'MT' | 'PH';
export const NDT_LABEL: Record<NdtMethod, string> = {
  RT: 'Radiografía',
  UT: 'Ultrasonido',
  PT: 'Líquidos penetrantes',
  MT: 'Partículas magnéticas',
  PH: 'Prueba hidráulica'
};

export interface WeldData {
  welder?: string;
  wps?: string;
  /** Coladas de las dos piezas */
  heatA?: string;
  heatB?: string;
  /** aaaa-mm-dd */
  date?: string;
  visual?: WeldResult;
  ndtMethod?: NdtMethod;
  ndtResult?: WeldResult;
  ndtReport?: string;
  repairs?: number;
  notes?: string;
}

export interface WeldRecord extends WeldData {
  /** Junta del modelo (o pieza, para los olets) */
  key: string;
  /** Lugar y diámetro: si el modelo cambia el identificador de la junta, se la reconoce por acá */
  position: [number, number, number];
  nominalDiameter: number;
  /** Número con el que se la vio la última vez */
  number: string;
  updatedAt: number;
}

export type WeldStatus = 'PENDIENTE' | 'SOLDADA' | 'REPARAR' | 'APROBADA';
export const STATUS_LABEL: Record<WeldStatus, string> = {
  PENDIENTE: 'Pendiente',
  SOLDADA: 'Falta control',
  REPARAR: 'A reparar',
  APROBADA: 'Aprobada'
};

export interface WeldRow {
  key: string;
  weld: SpoolWeld;
  data: WeldRecord | null;
  status: WeldStatus;
}

const SAME_PLACE_MM = 2;

export const weldKey = (w: SpoolWeld): string => w.jointId ?? `olet:${w.componentIds[0]}`;

export function weldStatus(d: WeldData | null | undefined): WeldStatus {
  if (!d) return 'PENDIENTE';
  if (d.visual === 'NO' || d.ndtResult === 'NO') return 'REPARAR';
  if (!d.welder && !d.date) return 'PENDIENTE';
  // Si se pidió un ensayo hay que esperar el resultado
  if (d.visual === 'OK' && (!d.ndtMethod || d.ndtResult === 'OK')) return 'APROBADA';
  return 'SOLDADA';
}

/** Cruza las soldaduras del modelo con lo registrado; lo que ya no tiene junta queda en `orphans` */
export function matchWelds(res: SpoolResult, log: WeldRecord[]): { rows: WeldRow[]; orphans: WeldRecord[] } {
  const byKey = new Map(log.map((r) => [r.key, r]));
  const used = new Set<WeldRecord>();
  const found = new Map<SpoolWeld, WeldRecord>();
  for (const w of res.welds) {
    const r = byKey.get(weldKey(w));
    if (r) {
      used.add(r);
      found.set(w, r);
    }
  }
  for (const w of res.welds) {
    if (found.has(w)) continue;
    const p = w.position;
    const r = log.find(
      (x) =>
        !used.has(x) &&
        x.nominalDiameter === w.nominalDiameter &&
        Math.hypot(x.position[0] - p.x, x.position[1] - p.y, x.position[2] - p.z) <= SAME_PLACE_MM
    );
    if (r) {
      used.add(r);
      found.set(w, r);
    }
  }
  const rows = res.welds.map((weld) => {
    const data = found.get(weld) ?? null;
    return { key: weldKey(weld), weld, data, status: weldStatus(data) };
  });
  return { rows, orphans: log.filter((r) => !used.has(r)) };
}

/** Aplica los mismos datos a una o varias soldaduras; un campo en '' o null se borra */
export function applyWeldPatch(log: WeldRecord[], rows: WeldRow[], patch: { [K in keyof WeldData]?: WeldData[K] | '' | null }, now = Date.now()): WeldRecord[] {
  const next = [...log];
  for (const row of rows) {
    const { weld, data } = row;
    const rec: WeldRecord = {
      ...(data ?? {}),
      key: row.key,
      number: weld.number,
      nominalDiameter: weld.nominalDiameter,
      position: [weld.position.x, weld.position.y, weld.position.z],
      updatedAt: now
    };
    for (const [k, v] of Object.entries(patch)) {
      const value = typeof v === 'string' ? v.trim() : v;
      if (value === '' || value === null || value === undefined) delete (rec as unknown as Record<string, unknown>)[k];
      else (rec as unknown as Record<string, unknown>)[k] = value;
    }
    // Sin método no hay resultado de ensayo
    if (!rec.ndtMethod) {
      delete rec.ndtResult;
      delete rec.ndtReport;
    }
    const i = data ? next.indexOf(data) : -1;
    if (i >= 0) next[i] = rec;
    else next.push(rec);
  }
  return next;
}

export interface WeldProgress {
  total: number;
  welded: number;
  approved: number;
  repair: number;
  /** Pulgadas-diámetro soldadas y totales */
  inchesDone: number;
  inchesTotal: number;
}

export function weldProgress(rows: WeldRow[]): WeldProgress {
  const p: WeldProgress = { total: rows.length, welded: 0, approved: 0, repair: 0, inchesDone: 0, inchesTotal: 0 };
  for (const r of rows) {
    p.inchesTotal += r.weld.nominalDiameter;
    if (r.status === 'PENDIENTE') continue;
    p.welded++;
    if (r.status === 'APROBADA') p.approved++;
    // La que hay que reparar todavía no es avance
    if (r.status === 'REPARAR') p.repair++;
    else p.inchesDone += r.weld.nominalDiameter;
  }
  const round = (v: number) => Math.round(v * 100) / 100;
  p.inchesDone = round(p.inchesDone);
  p.inchesTotal = round(p.inchesTotal);
  return p;
}

const PLACE = { SHOP: 'Taller', FW: 'Campo', FFW: 'Campo con sobrelargo' } as const;
const RESULT = (r?: WeldResult) => (r === 'OK' ? 'Aprobado' : r === 'NO' ? 'Rechazado' : '');

export function weldLogSheet(rows: WeldRow[], orphans: WeldRecord[] = []): XlsxSheet[] {
  const columns = [
    { header: 'Soldadura', width: 11 },
    { header: 'Spool', width: 24 },
    { header: 'Lugar', width: 12 },
    { header: 'Tipo', width: 7 },
    { header: 'ND (pulg)', width: 10 },
    { header: 'Estado', width: 14 },
    { header: 'Soldador', width: 14 },
    { header: 'WPS', width: 14 },
    { header: 'Colada 1', width: 14 },
    { header: 'Colada 2', width: 14 },
    { header: 'Fecha', width: 12 },
    { header: 'Visual', width: 11 },
    { header: 'Ensayo', width: 21 },
    { header: 'Resultado', width: 11 },
    { header: 'Informe', width: 14 },
    { header: 'Reparaciones', width: 13 },
    { header: 'Notas', width: 30 }
  ];
  const data = (d: WeldData | null) => [
    d?.welder,
    d?.wps,
    d?.heatA,
    d?.heatB,
    d?.date,
    RESULT(d?.visual),
    d?.ndtMethod ? NDT_LABEL[d.ndtMethod] : '',
    RESULT(d?.ndtResult),
    d?.ndtReport,
    d?.repairs,
    d?.notes
  ];
  const sheets: XlsxSheet[] = [
    {
      name: 'Soldaduras',
      columns,
      rows: rows.map((r) => [r.weld.number, r.weld.spoolIds.join(' / '), PLACE[r.weld.kind], r.weld.type, r.weld.nominalDiameter, STATUS_LABEL[r.status], ...data(r.data)])
    }
  ];
  if (orphans.length) {
    sheets.push({ name: 'Sin junta en el modelo', columns, rows: orphans.map((o) => [o.number, '', '', '', o.nominalDiameter, STATUS_LABEL[weldStatus(o)], ...data(o)]) });
  }
  return sheets;
}
