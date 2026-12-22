import React, { useMemo, useState } from 'react';
import { SpoolResult } from '../core/spools/spoolEngine';
import { fmtKg, SOURCE_LABEL, WeightGroup, weightGroups, WeightReport } from '../core/weights/weights';
import { usePipingStore } from '../store/usePipingStore';

const SOURCE_STYLE: Record<string, string> = {
  'sin dato': 'text-rose-300',
  estimado: 'text-amber-300',
  manual: 'text-sky-300'
};

/** Pesos por spool y de cada accesorio, con lugar para cargar el peso real de catálogo */
export const WeightsTab: React.FC<{ result: SpoolResult; report: WeightReport; onShow: (spoolId: string) => void }> = ({ result, report, onShow }) => {
  const graph = usePipingStore((s) => s.graph);
  const bulkUpdateMetadata = usePipingStore((s) => s.bulkUpdateMetadata);
  const groups = useMemo(() => weightGroups(graph, report), [graph, report]);
  const { total } = report;

  const save = (g: WeightGroup, text: string) => {
    const t = text.trim().replace(',', '.');
    const v = Number(t);
    if (t && !(v > 0)) return usePipingStore.setState({ statusMessage: 'El peso tiene que ser un número mayor que cero.' });
    if (!t && g.source !== 'manual') return;
    if (t && g.kgEach !== null && fmtKg(v) === fmtKg(g.kgEach) && g.source === 'manual') return;
    bulkUpdateMetadata(g.ids.map((id) => ({ id, metadata: { weightKg: t ? v : null } })));
  };

  return (
    <div className="space-y-3 text-xs">
      <div className="grid grid-cols-2 gap-2">
        {[
          ['Todo el modelo, vacío', total.dryKg],
          ['Lleno de agua', total.wetKg]
        ].map(([label, kg]) => (
          <div key={label as string} className="rounded-lg border border-[#343b48] bg-[#20242c] px-3 py-2">
            <div className="text-[10px] uppercase font-bold text-slate-400">{label}</div>
            <div className="font-mono font-black text-lg text-emerald-300">~{fmtKg(kg as number)} kg</div>
          </div>
        ))}
      </div>
      {total.missing.length > 0 && (
        <p className="rounded border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-rose-200">
          {total.missing.length === 1 ? 'Hay 1 pieza sin peso' : `Hay ${total.missing.length} piezas sin peso`}: no {total.missing.length === 1 ? 'está' : 'están'} en el total. Cargá su peso más abajo.
        </p>
      )}
      <p className="text-slate-400 leading-snug">
        {fmtKg(total.estimatedKg)} kg del total son estimados. No se cuentan bulones, juntas, revestimientos ni aislación. Antes de izar, verificá el peso con los datos del fabricante.
      </p>

      <div className="rounded-lg border border-[#343b48] divide-y divide-[#2a303c]">
        {result.spools.map((s) => {
          const g = report.spools.get(s.id)!;
          return (
            <div key={s.id} className="px-3 py-1.5 flex items-center justify-between gap-2 font-mono text-[11px]">
              <span className="font-bold text-amber-300 truncate">{s.id}</span>
              <span className="flex items-center gap-2 shrink-0 text-slate-200">
                <span className="text-right">
                  {fmtKg(g.dryKg)} kg <span className="text-slate-400">/ {fmtKg(g.wetKg)} lleno</span>
                  {g.missing.length > 0 && <span className="text-rose-300"> +{g.missing.length} sin dato</span>}
                </span>
                {g.center && (
                  <button type="button" onClick={() => onShow(s.id)} className="h-8 px-2 rounded border border-[#0696d7]/50 bg-[#0696d7]/20 text-[#38bdf8] font-bold">
                    Ver CG
                  </button>
                )}
              </span>
            </div>
          );
        })}
      </div>

      <div>
        <div className="text-[10px] uppercase font-bold text-slate-400">Accesorios y válvulas: peso de cada uno</div>
        <p className="text-slate-400 mb-1.5">Escribí el peso de catálogo para reemplazar el calculado; vale para todas las piezas iguales. Vacío vuelve al calculado.</p>
        <div className="rounded-lg border border-[#343b48] divide-y divide-[#2a303c]">
          {groups.map((g) => (
            <div key={g.key} className="px-3 py-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-200 break-words">
                  <strong className="text-white">{g.ids.length} ×</strong> {g.description} <span className="text-[#38bdf8] font-mono">{g.nd}"</span>
                </div>
                <div className={`text-[10px] ${SOURCE_STYLE[g.source] ?? 'text-slate-400'}`}>
                  {SOURCE_LABEL[g.source]}
                  {g.note ? ` · ${g.note}` : ''}
                </div>
              </div>
              <label className="flex items-center gap-1 shrink-0 font-mono text-slate-400">
                <WeightInput group={g} onSave={save} />
                kg
              </label>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

const WeightInput: React.FC<{ group: WeightGroup; onSave: (g: WeightGroup, text: string) => void }> = ({ group, onSave }) => {
  const [text, setText] = useState(group.source === 'manual' && group.kgEach !== null ? String(group.kgEach) : '');
  return (
    <input
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onSave(group, text)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      inputMode="decimal"
      placeholder={group.kgEach === null ? '—' : group.kgEach.toFixed(2)}
      aria-label={`Peso de ${group.description}`}
      className="w-20 h-9 px-2 text-right rounded bg-[#14171d] border border-[#3a4252] text-slate-100 outline-none focus:border-[#38bdf8] select-text"
    />
  );
};
