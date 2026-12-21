import React, { useMemo, useState } from 'react';
import { buildXlsx, XLSX_MIME } from '../core/export/xlsx';
import { SpoolResult } from '../core/spools/spoolEngine';
import { matchWelds, NDT_LABEL, NdtMethod, STATUS_LABEL, WeldData, weldLogSheet, weldProgress, WeldRow, WeldStatus } from '../core/welds/weldLog';
import { usePipingStore } from '../store/usePipingStore';
import { useProjectStore } from '../store/useProjectStore';
import { downloadBytes } from '../utils/fileDownloader';

const STATUS_STYLE: Record<WeldStatus, string> = {
  PENDIENTE: 'text-slate-300 border-slate-500/60 bg-slate-500/10',
  SOLDADA: 'text-sky-300 border-sky-500/60 bg-sky-500/10',
  REPARAR: 'text-rose-300 border-rose-500/60 bg-rose-500/10',
  APROBADA: 'text-emerald-300 border-emerald-500/60 bg-emerald-500/10'
};

type Form = Record<keyof WeldData, string>;
const EMPTY: Form = { welder: '', wps: '', heatA: '', heatB: '', date: '', visual: '', ndtMethod: '', ndtResult: '', ndtReport: '', repairs: '', notes: '' };
const FIELDS = Object.keys(EMPTY) as (keyof WeldData)[];

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const input =
  'w-full h-9 px-2 bg-[#14171d] border border-[#3a4252] rounded text-xs text-slate-100 outline-none focus:border-[#38bdf8] select-text';

/** Registro de soldaduras de la línea: carga de a una o de a varias, avance y planilla Excel */
export const WeldsTab: React.FC<{ result: SpoolResult; spoolId: string | null; onSpoolChange: (id: string | null) => void }> = ({
  result,
  spoolId,
  onSpoolChange
}) => {
  const weldLog = useProjectStore((s) => s.weldLog);
  const saveWelds = useProjectStore((s) => s.saveWelds);
  const projectName = useProjectStore((s) => s.projectName);
  const focusComponent = usePipingStore((s) => s.focusComponent);
  const toggleSpools = usePipingStore((s) => s.toggleSpools);
  const [status, setStatus] = useState<WeldStatus | ''>('');
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string[] | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);

  const { rows, orphans } = useMemo(() => matchWelds(result, weldLog), [result, weldLog]);
  const inSpool = spoolId ? rows.filter((r) => r.weld.spoolIds.includes(spoolId)) : rows;
  const words = text.trim().toLowerCase();
  const shown = inSpool.filter(
    (r) =>
      (!status || r.status === status) &&
      (!words || [r.weld.number, r.data?.welder, r.data?.wps, r.data?.heatA, r.data?.heatB, r.data?.ndtReport].some((v) => v?.toLowerCase().includes(words)))
  );
  const progress = weldProgress(inSpool);
  const picked = shown.filter((r) => chosen.has(r.key));
  const targets = editing ? rows.filter((r) => editing.includes(r.key)) : [];
  const many = targets.length > 1;
  const known = (k: 'welder' | 'wps') => [...new Set(weldLog.map((r) => r[k]).filter((v): v is string => Boolean(v)))].sort();

  const edit = (list: WeldRow[]) => {
    const d = list.length === 1 ? list[0].data : null;
    setForm(d ? (Object.fromEntries(FIELDS.map((k) => [k, d[k] === undefined ? '' : String(d[k])])) as Form) : EMPTY);
    setEditing(list.map((r) => r.key));
  };
  const toggle = (key: string) => {
    const next = new Set(chosen);
    if (!next.delete(key)) next.add(key);
    setChosen(next);
  };

  const save = async () => {
    const patch: Record<string, string | number | null> = {};
    for (const k of FIELDS) {
      const v = form[k].trim();
      // En varias a la vez, lo que se deja vacío no pisa lo que ya tenía cada una
      if (many && !v) continue;
      patch[k] = k === 'repairs' ? (Number(v) > 0 ? Math.round(Number(v)) : null) : v;
    }
    await saveWelds(targets, patch as Parameters<typeof saveWelds>[1]);
    setEditing(null);
    setChosen(new Set());
  };

  const exportXlsx = () => {
    const name = `Soldaduras_${(spoolId ?? projectName).replace(/[^a-zA-Z0-9_-]+/g, '_')}.xlsx`;
    downloadBytes(name, buildXlsx(weldLogSheet(inSpool, spoolId ? [] : orphans)), XLSX_MIME);
    usePipingStore.setState({ statusMessage: `Registro de soldaduras exportado: ${name}.` });
  };

  const set = (k: keyof WeldData) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const label = 'block text-[10px] uppercase font-bold text-slate-400 mb-0.5';

  if (editing && targets.length) {
    const blank = many ? 'No cambiar' : 'Sin cargar';
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-3"
      >
        <div>
          <h3 className="text-sm font-bold text-amber-300 font-mono">
            {many ? `${targets.length} soldaduras: ${targets.slice(0, 6).map((t) => t.weld.number).join(', ')}${targets.length > 6 ? '…' : ''}` : `${targets[0].weld.number} · ${targets[0].weld.type} ${targets[0].weld.nominalDiameter}"`}
          </h3>
          <p className="text-[11px] text-slate-400">
            {many ? 'Se cargan los mismos datos en todas. Lo que dejes vacío no se toca.' : targets[0].weld.spoolIds.join(' / ')}
          </p>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <label>
            <span className={label}>Soldador</span>
            <input list="weld-welders" value={form.welder} onChange={set('welder')} className={input} autoComplete="off" />
          </label>
          <label>
            <span className={label}>WPS</span>
            <input list="weld-wps" value={form.wps} onChange={set('wps')} className={input} autoComplete="off" />
          </label>
          <label>
            <span className={label}>Colada 1</span>
            <input value={form.heatA} onChange={set('heatA')} className={input} autoComplete="off" />
          </label>
          <label>
            <span className={label}>Colada 2</span>
            <input value={form.heatB} onChange={set('heatB')} className={input} autoComplete="off" />
          </label>
          <label>
            <span className={label}>Fecha</span>
            <span className="flex gap-1">
              <input type="date" value={form.date} onChange={set('date')} className={input} />
              <button type="button" onClick={() => setForm((f) => ({ ...f, date: today() }))} className="h-9 px-2 rounded bg-[#2f3542] border border-[#4b5563] text-[11px] font-bold">
                Hoy
              </button>
            </span>
          </label>
          <label>
            <span className={label}>Control visual</span>
            <select value={form.visual} onChange={set('visual')} className={input}>
              <option value="">{blank}</option>
              <option value="OK">Aprobado</option>
              <option value="NO">Rechazado</option>
            </select>
          </label>
          <label>
            <span className={label}>Ensayo</span>
            <select value={form.ndtMethod} onChange={set('ndtMethod')} className={input}>
              <option value="">{many ? 'No cambiar' : 'No lleva'}</option>
              {(Object.keys(NDT_LABEL) as NdtMethod[]).map((m) => (
                <option key={m} value={m}>
                  {NDT_LABEL[m]} ({m})
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className={label}>Resultado</span>
            <select value={form.ndtResult} onChange={set('ndtResult')} disabled={!many && !form.ndtMethod} className={`${input} disabled:opacity-40`}>
              <option value="">{many ? 'No cambiar' : 'Pendiente'}</option>
              <option value="OK">Aprobado</option>
              <option value="NO">Rechazado</option>
            </select>
          </label>
          <label>
            <span className={label}>N.º de informe</span>
            <input value={form.ndtReport} onChange={set('ndtReport')} disabled={!many && !form.ndtMethod} className={`${input} disabled:opacity-40`} autoComplete="off" />
          </label>
          <label>
            <span className={label}>Reparaciones</span>
            <input type="number" min={0} inputMode="numeric" value={form.repairs} onChange={set('repairs')} className={input} />
          </label>
          <label className="col-span-2">
            <span className={label}>Notas</span>
            <input value={form.notes} onChange={set('notes')} className={input} />
          </label>
        </div>
        <datalist id="weld-welders">{known('welder').map((v) => <option key={v} value={v} />)}</datalist>
        <datalist id="weld-wps">{known('wps').map((v) => <option key={v} value={v} />)}</datalist>
        <div className="flex gap-2">
          <button type="submit" className="px-4 h-10 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">
            Guardar
          </button>
          <button type="button" onClick={() => setEditing(null)} className="px-4 h-10 rounded bg-[#2f3542] border border-[#4b5563] text-xs font-bold">
            Cancelar
          </button>
          {!many && (
            <button
              type="button"
              onClick={() => {
                toggleSpools();
                focusComponent(targets[0].weld.componentIds[0]);
              }}
              className="ml-auto px-3 h-10 rounded bg-[#0696d7]/20 border border-[#0696d7]/50 text-[#38bdf8] text-xs font-bold"
            >
              Ver en 3D
            </button>
          )}
        </div>
      </form>
    );
  }

  const pct = progress.inchesTotal ? (progress.inchesDone / progress.inchesTotal) * 100 : 0;
  const allPicked = shown.length > 0 && picked.length === shown.length;
  return (
    <div className="space-y-2.5">
      <div className="border border-[#343b48] rounded-lg bg-[#20242c] p-3">
        <div className="flex flex-wrap justify-between gap-x-4 text-[11px] text-slate-300">
          <span>
            <strong className="text-white">{progress.welded}</strong> de {progress.total} soldadas · {progress.approved} aprobadas
            {progress.repair > 0 && <span className="text-rose-300 font-bold"> · {progress.repair} a reparar</span>}
          </span>
          <span className="font-mono">
            {progress.inchesDone} / {progress.inchesTotal} pulg-diám ({Math.round(pct)} %)
          </span>
        </div>
        <div className="mt-1.5 h-1.5 rounded bg-[#14171d] overflow-hidden">
          <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-[1fr_1fr_1fr_auto] gap-2">
        <select value={spoolId ?? ''} onChange={(e) => onSpoolChange(e.target.value || null)} className={input} aria-label="Filtrar por spool">
          <option value="">Todos los spools</option>
          {result.spools.map((s) => (
            <option key={s.id} value={s.id}>
              {s.id}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value as WeldStatus | '')} className={input} aria-label="Filtrar por estado">
          <option value="">Todos los estados</option>
          {(Object.keys(STATUS_LABEL) as WeldStatus[]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Número, soldador, colada…" className={input} aria-label="Buscar soldadura" />
        <button type="button" onClick={exportXlsx} disabled={!inSpool.length} className="h-9 px-3 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-40">
          Excel
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 min-h-9">
        <label className="flex items-center gap-2 text-[11px] text-slate-300 pl-3">
          <input
            type="checkbox"
            checked={allPicked}
            onChange={() => setChosen(allPicked ? new Set() : new Set(shown.map((r) => r.key)))}
            className="w-4 h-4 accent-[#0696d7]"
          />
          Elegir las {shown.length} de la lista
        </label>
        {picked.length > 0 && (
          <button type="button" onClick={() => edit(picked)} className="h-9 px-3 rounded bg-[#0696d7] hover:bg-[#0582ba] text-white text-xs font-bold">
            Cargar datos en {picked.length}
          </button>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="py-8 text-center text-slate-400 text-xs">{rows.length ? 'Ninguna soldadura cumple el filtro.' : 'El modelo no tiene soldaduras.'}</p>
      ) : (
        <ul className="border border-[#343b48] rounded-lg divide-y divide-[#2a303c]">
          {shown.map((r) => (
            <li key={r.key} className="flex items-center gap-2 pl-3 pr-2">
              <input type="checkbox" checked={chosen.has(r.key)} onChange={() => toggle(r.key)} className="w-4 h-4 accent-[#0696d7] shrink-0" aria-label={`Elegir ${r.weld.number}`} />
              <button type="button" onClick={() => edit([r])} className="flex-1 min-w-0 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#252a34]">
                <span className="min-w-0">
                  <span className="block font-mono text-[12px]">
                    <strong className={r.weld.kind === 'SHOP' ? 'text-amber-300' : 'text-orange-400'}>{r.weld.number}</strong>{' '}
                    <span className="text-slate-300">
                      {r.weld.type} {r.weld.nominalDiameter}&quot;
                    </span>
                  </span>
                  <span className="block text-[11px] text-slate-400 truncate">
                    {[r.data?.welder, r.data?.wps, r.data?.date?.split('-').reverse().join('/'), r.data?.ndtMethod, r.data?.repairs ? `${r.data.repairs} rep.` : ''].filter(Boolean).join(' · ') ||
                      r.weld.spoolIds.join(' / ') ||
                      'Sin spool'}
                  </span>
                </span>
                <span className={`px-2 py-0.5 rounded border text-[10px] font-bold shrink-0 ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {orphans.length > 0 && !spoolId && (
        <p className="text-[11px] text-amber-300 border border-amber-500/40 bg-amber-500/10 rounded p-2">
          {orphans.length === 1 ? 'Hay 1 registro' : `Hay ${orphans.length} registros`} de juntas que ya no están en el modelo ({orphans.map((o) => o.number).join(', ')}): se
          borraron o se movieron. No se pierden: salen en una hoja aparte del Excel.
        </p>
      )}
    </div>
  );
};
