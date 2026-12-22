import React from 'react';
import { List, X } from 'lucide-react';
import { CHANGE_LABEL } from '../core/field/changeLog';
import { useRevisionStore } from '../store/useRevisionStore';
import { colorHexCss, FIELD_COLORS } from '../viewport/spoolColors';
import { usePhoneLayout } from './useIsPhone';

/** Barra de la comparación de revisiones: antes o después, referencia de colores y salir */
export const RevisionBar: React.FC = () => {
  const { next, isOpen, view, painted } = useRevisionStore();
  const phone = usePhoneLayout();
  if (!next || isOpen || !painted) return null;
  const btn = 'h-10 px-3 rounded-lg border text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 active:scale-95';
  return (
    <div
      role="region"
      aria-label="Comparación de revisiones"
      className={`fixed z-40 rounded-xl bg-[#1a1530]/95 backdrop-blur-md border border-violet-400/60 shadow-2xl p-1.5 space-y-1.5 pointer-events-auto ${
        phone === 'landscape' ? 'left-[72px] w-[340px]' : 'left-2 right-2 mx-auto max-w-md'
      }`}
      style={{ top: phone ? 'calc(var(--mobile-top) + 8px)' : '108px' }}
    >
      <div className="flex items-center gap-1.5">
        <div className="flex flex-1 rounded-lg border border-violet-500/50 overflow-hidden" role="group" aria-label="Qué se ve">
          {(['before', 'after'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => useRevisionStore.setState({ view: v })}
              className={`flex-1 h-10 text-xs font-bold ${view === v ? 'bg-violet-500 text-white' : 'bg-[#221c3d] text-violet-200'}`}
            >
              {v === 'before' ? 'Modelo actual' : 'Revisión nueva'}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => useRevisionStore.setState({ isOpen: true })} className={`${btn} bg-[#221c3d] border-violet-500/40 text-violet-200`}>
          <List size={16} />
          Lista
        </button>
        <button
          type="button"
          onClick={() => useRevisionStore.getState().close()}
          aria-label="Terminar la comparación"
          className={`${btn} w-10 px-0 bg-[#2f3542] border-[#434959] text-slate-200`}
        >
          <X size={18} />
        </button>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 px-1 text-[11px] text-slate-200">
        {(view === 'before' ? (['deleted', 'moved', 'edited'] as const) : (['added', 'deleted', 'moved', 'edited'] as const)).map((k) => (
          <span key={k} className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ background: colorHexCss(FIELD_COLORS[k]) }} />
            {k === 'edited' ? 'Cambiada' : CHANGE_LABEL[k]}
          </span>
        ))}
      </div>
    </div>
  );
};
