import React, { useMemo, useState } from 'react';
import { Focus, QrCode } from 'lucide-react';
import {
  computeQaSummary,
  QA_STAGE_LABEL,
  QA_STAGE_ORDER,
  QA_STAGE_SHORT,
  QaStage,
  resolveSpoolQa,
  spoolQaSheet
} from '../core/qa/spoolQa';
import { Spool, SpoolResult } from '../core/spools/spoolEngine';
import { buildXlsx } from '../core/export/xlsx';
import { usePipingStore } from '../store/usePipingStore';
import { useProjectStore } from '../store/useProjectStore';
import { colorHexCss, QA_STAGE_COLORS } from '../viewport/spoolColors';
import { downloadBytes } from '../utils/fileDownloader';
import { vibrate } from './useIsPhone';

interface QaTabProps {
  result: SpoolResult;
  onFocusSpool: (sp: Spool) => void;
}

/**
 * Pestaña de seguimiento QA/QC por spool dentro de `SpoolsModal`:
 * avance ponderado (*Pendiente → Cortado → Soldado → RX → Montado*), filtro por etapa,
 * actualización masiva, enlace directo a QR y exportación Excel.
 */
export const QaTab: React.FC<QaTabProps> = ({ result, onFocusSpool }) => {
  const graph = usePipingStore((s) => s.graph);
  const lineNumber = usePipingStore((s) => s.lineNumber);
  const spoolQa = useProjectStore((s) => s.spoolQa);
  const weldLog = useProjectStore((s) => s.weldLog);
  const qaView = useProjectStore((s) => s.qaView);

  const [filter, setFilter] = useState<QaStage | 'TODOS'>('TODOS');
  const [inspector, setInspector] = useState('');

  const { resolved, summary } = useMemo(() => {
    const res = resolveSpoolQa(graph, result, spoolQa, weldLog);
    return { resolved: res, summary: computeQaSummary(result, res) };
  }, [graph, result, spoolQa, weldLog]);

  const shown = result.spools.filter((sp) => {
    if (filter === 'TODOS') return true;
    return (resolved.get(sp.id)?.stage ?? 'PENDIENTE') === filter;
  });

  const exportExcel = () => {
    const bytes = buildXlsx(spoolQaSheet(result, resolved));
    const safe = (lineNumber || 'spools').replace(/[^a-zA-Z0-9_-]/g, '_');
    downloadBytes(`QA_Spools_${safe}.xlsx`, bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  };

  return (
    <div className="space-y-3">
      {/* Progreso global */}
      <div className="rounded-xl bg-[#202530] border border-[#343c4c] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-sm font-bold text-slate-100">Avance QA/QC global: {summary.percent}%</div>
            <div className="text-[11px] text-slate-400">
              {summary.total} spool{summary.total === 1 ? '' : 's'} · Cortado 25% · Soldado 55% · RX 80% · Montado 100%
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              vibrate(8);
              useProjectStore.getState().setQrScannerOpen(true);
            }}
            className="min-h-[38px] px-3 rounded-xl bg-sky-600/25 border border-sky-400/60 text-sky-200 text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
          >
            <QrCode size={15} />
            Escanear QR
          </button>
        </div>

        <div className="h-2.5 w-full rounded-full bg-[#12161e] overflow-hidden flex">
          {QA_STAGE_ORDER.filter((st) => st !== 'PENDIENTE').map((st) => {
            const pct = summary.total ? (summary.counts[st] / summary.total) * 100 : 0;
            if (!pct) return null;
            return (
              <div
                key={st}
                style={{ width: `${pct}%`, background: colorHexCss(QA_STAGE_COLORS[st]) }}
                title={`${QA_STAGE_LABEL[st]}: ${summary.counts[st]}`}
              />
            );
          })}
        </div>

        {/* Filtros por etapa */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setFilter('TODOS')}
            className={`min-h-[34px] px-2.5 rounded-lg border text-[11px] font-bold ${
              filter === 'TODOS' ? 'bg-[#0696d7] border-sky-300 text-white' : 'bg-[#171b24] border-[#343c4c] text-slate-300'
            }`}
          >
            Todos ({summary.total})
          </button>
          {QA_STAGE_ORDER.map((stage) => {
            const active = filter === stage;
            const hex = colorHexCss(QA_STAGE_COLORS[stage]);
            return (
              <button
                key={stage}
                type="button"
                onClick={() => setFilter(active ? 'TODOS' : stage)}
                className={`min-h-[34px] px-2.5 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1.5 ${
                  active ? 'bg-[#0b3550] border-sky-300 text-white' : 'bg-[#171b24] border-[#343c4c] text-slate-300'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-full" style={{ background: hex }} />
                {QA_STAGE_SHORT[stage]} ({summary.counts[stage]})
              </button>
            );
          })}
        </div>
      </div>

      {/* Inspector + acciones masivas */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={inspector}
          onChange={(e) => setInspector(e.target.value)}
          placeholder="Inspector / OT para registrar"
          className="flex-1 min-w-[160px] h-9 px-2.5 rounded-lg bg-[#14171f] border border-[#343c4c] text-xs text-slate-100 outline-none focus:border-sky-400"
        />
        <button
          type="button"
          onClick={() => {
            vibrate(8);
            useProjectStore.getState().toggleQaView(!qaView);
          }}
          className={`h-9 px-3 rounded-lg border text-xs font-bold ${
            qaView ? 'bg-emerald-600/30 border-emerald-400 text-emerald-200' : 'bg-[#232833] border-[#3a4252] text-slate-200'
          }`}
        >
          {qaView ? 'Ocultar color QA' : 'Ver QA en 3D'}
        </button>
        <button
          type="button"
          onClick={exportExcel}
          disabled={!result.spools.length}
          className="h-9 px-3 rounded-lg bg-[#232833] border border-[#3a4252] text-xs font-bold text-slate-200 disabled:opacity-40"
        >
          Excel QA
        </button>
      </div>

      {shown.length > 0 && filter !== 'TODOS' && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-300">
          <span>Avanzar filtrados ({shown.length}) a:</span>
          {QA_STAGE_ORDER.map((stage) => (
            <button
              key={stage}
              type="button"
              onClick={() => {
                vibrate(10);
                void useProjectStore.getState().setSpoolQaStage(
                  shown.map((s) => s.id),
                  stage,
                  { inspector }
                );
              }}
              className="px-2 h-7 rounded bg-[#232833] border border-[#3a4252] font-bold hover:bg-[#2d3545]"
            >
              {QA_STAGE_SHORT[stage]}
            </button>
          ))}
        </div>
      )}

      {/* Tarjetas por spool */}
      {shown.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400">No hay spools en esta etapa.</div>
      ) : (
        <div className="space-y-2">
          {shown.map((sp) => {
            const info = resolved.get(sp.id);
            const stage = info?.stage ?? 'PENDIENTE';
            return (
              <div key={sp.id} className="rounded-xl bg-[#20242c] border border-[#343b48] p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono font-black text-amber-300 text-xs truncate">{sp.id}</div>
                    <div className="text-[10px] text-slate-400 truncate">
                      {info?.autoFromWelds
                        ? 'Auto desde soldaduras'
                        : info?.record?.inspector
                          ? `Insp.: ${info.record.inspector}`
                          : `${sp.cuts.length} cortes · ${sp.shopWelds.length} sold.`}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onFocusSpool(sp)}
                    className="h-8 px-2.5 rounded-lg bg-[#2a3140] border border-[#3d4657] text-[11px] font-bold text-sky-200 inline-flex items-center gap-1 shrink-0"
                  >
                    <Focus size={13} />
                    3D
                  </button>
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {QA_STAGE_ORDER.map((st) => {
                    const active = stage === st;
                    const hex = colorHexCss(QA_STAGE_COLORS[st]);
                    return (
                      <button
                        key={st}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          vibrate(8);
                          void useProjectStore.getState().setSpoolQaStage(sp.id, st, { inspector });
                        }}
                        className="min-h-[36px] px-1 rounded-lg border text-[10px] font-bold transition-transform active:scale-95"
                        style={
                          active
                            ? { background: hex, borderColor: '#ffffff', color: '#0f172a' }
                            : { background: '#171b24', borderColor: '#343c4c', color: '#cbd5e1' }
                        }
                      >
                        {QA_STAGE_SHORT[st]}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
