import React, { useMemo } from 'react';
import { QrCode, X } from 'lucide-react';
import {
  computeQaSummary,
  QA_STAGE_ORDER,
  QA_STAGE_SHORT,
  resolveSpoolQa
} from '../core/qa/spoolQa';
import { computeSpools } from '../core/spools/spoolEngine';
import { usePipingStore } from '../store/usePipingStore';
import { useProjectStore } from '../store/useProjectStore';
import { useUiConfigStore } from '../store/useUiConfigStore';
import { colorHexCss, QA_STAGE_COLORS } from '../viewport/spoolColors';
import { usePhoneLayout, vibrate } from './useIsPhone';

/**
 * Leyenda e inspector rápido QA/QC flotante cuando está activo el coloreado 3D por avance de spool.
 * Permite ver el % global y actualizar en 1 toque el spool de la pieza seleccionada (también en AR).
 */
export const QaOverlayBar: React.FC = () => {
  const phone = usePhoneLayout();
  const qaView = useProjectStore((s) => s.qaView);
  const spoolQa = useProjectStore((s) => s.spoolQa);
  const weldLog = useProjectStore((s) => s.weldLog);
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const selectedComponentId = usePipingStore((s) => s.selectedComponentId);
  const arMode = useUiConfigStore((s) => s.arMode);

  const data = useMemo(() => {
    if (!qaView) return null;
    const res = computeSpools(graph);
    const resolved = resolveSpoolQa(graph, res, spoolQa, weldLog);
    const summary = computeQaSummary(res, resolved);
    const selectedSpoolId = selectedComponentId ? res.spoolOf.get(selectedComponentId) ?? null : null;
    const selectedStage = selectedSpoolId ? resolved.get(selectedSpoolId)?.stage ?? 'PENDIENTE' : null;
    return { summary, selectedSpoolId, selectedStage };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qaView, graph, version, spoolQa, weldLog, selectedComponentId]);

  if (!qaView || !data) return null;

  const { summary, selectedSpoolId, selectedStage } = data;
  const topOffset = phone ? 84 : 80;

  return (
    <div
      data-qa-overlay
      className="fixed left-1/2 -translate-x-1/2 z-20 flex flex-col gap-1.5 items-center max-w-[calc(100vw-16px)] pointer-events-auto select-none"
      style={{ top: arMode ? topOffset + 4 : topOffset }}
    >
      <div className="flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-2xl bg-[#161a22]/95 backdrop-blur-md border border-emerald-500/50 shadow-2xl">
        <span className="text-[11px] font-mono font-black text-emerald-300 pr-1 border-r border-[#343c4c]">
          QA {summary.percent}%
        </span>
        {QA_STAGE_ORDER.map((stage) => (
          <span key={stage} className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-200">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ background: colorHexCss(QA_STAGE_COLORS[stage]) }}
            />
            <span>{QA_STAGE_SHORT[stage]}</span>
            <span className="font-mono text-slate-400">{summary.counts[stage]}</span>
          </span>
        ))}
        <button
          type="button"
          onClick={() => {
            vibrate(8);
            useProjectStore.getState().setQrScannerOpen(true);
          }}
          className="ml-1 h-7 px-2 rounded-lg bg-sky-600/25 border border-sky-400/60 text-sky-200 text-[10px] font-bold inline-flex items-center gap-1"
          title="Escanear QR de spool"
        >
          <QrCode size={13} />
          QR
        </button>
        <button
          type="button"
          aria-label="Cerrar vista QA"
          onClick={() => {
            vibrate(8);
            useProjectStore.getState().toggleQaView(false);
          }}
          className="w-7 h-7 rounded-lg bg-[#232833] border border-[#3a4252] text-slate-300 flex items-center justify-center"
        >
          <X size={14} />
        </button>
      </div>

      {selectedSpoolId && selectedStage && (
        <div className="flex flex-wrap items-center justify-center gap-1 px-2 py-1.5 rounded-2xl bg-[#161a22]/96 backdrop-blur-md border border-[#38bdf8]/60 shadow-xl">
          <span className="text-[11px] font-mono font-black text-amber-300 px-1.5 max-w-[140px] truncate">
            {selectedSpoolId}
          </span>
          {QA_STAGE_ORDER.map((stage) => {
            const active = selectedStage === stage;
            const hex = colorHexCss(QA_STAGE_COLORS[stage]);
            return (
              <button
                key={stage}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  vibrate(10);
                  void useProjectStore.getState().setSpoolQaStage(selectedSpoolId, stage);
                }}
                className="min-h-[38px] px-2 rounded-xl border text-[11px] font-bold transition-transform active:scale-95"
                style={
                  active
                    ? { background: hex, borderColor: '#ffffff', color: '#0f172a' }
                    : { background: '#212631', borderColor: '#3a4252', color: '#e2e8f0' }
                }
              >
                {QA_STAGE_SHORT[stage]}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
