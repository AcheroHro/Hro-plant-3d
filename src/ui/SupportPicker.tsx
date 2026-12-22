import React from 'react';
import { Check, X } from 'lucide-react';
import { usePipingStore } from '../store/usePipingStore';
import { SHAPE_LIST, SUPPORT_SHAPES } from '../core/supports/supportTypes';
import { SupportIcon } from './icons/SupportIcons';
import { Modal, useEscape } from './Modal';
import { usePhoneLayout, vibrate } from './useIsPhone';

/** Ventana para elegir el tipo de soporte antes de tocar el caño */
export const SupportPicker: React.FC = () => {
  const open = usePipingStore((s) => s.isSupportPickerOpen);
  const graph = usePipingStore((s) => s.graph);
  usePipingStore((s) => s.version);
  if (!open) return null;
  const close = () => usePipingStore.setState({ isSupportPickerOpen: false });
  const store = usePipingStore.getState;
  const hasPipe = [...graph.components.values()].some((c) => c.type === 'PIPE');
  const live = graph.liveSupports();
  const untagged = live.filter((s) => !s.tag).length;
  return (
    <Modal label="Soportes de cañería" onClose={close} closeOnBackdrop className="z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/60">
      <div className="w-full sm:max-w-xl max-h-[85vh] flex flex-col bg-[#161a22] border border-[#323946] rounded-t-2xl sm:rounded-2xl shadow-2xl pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center gap-2 pl-4 pr-2 py-2 border-b border-[#2b313d]">
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-bold">Soportes</h2>
            <p className="text-xs text-slate-400">{hasPipe ? 'Elegí el tipo y después tocá el caño donde va.' : 'Primero trazá un caño: los soportes van sobre un caño.'}</p>
          </div>
          <button type="button" onClick={close} aria-label="Cerrar" className="w-11 h-11 rounded-xl text-slate-300 active:bg-slate-700 flex items-center justify-center">
            <X size={22} />
          </button>
        </div>
        <div className="overflow-y-auto overscroll-contain p-3 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {SHAPE_LIST.map((shape) => (
              <button
                key={shape}
                type="button"
                disabled={!hasPipe}
                onClick={() => {
                  vibrate();
                  store().startSupportPlacing({ shape, kind: SUPPORT_SHAPES[shape].kind });
                }}
                className="min-h-[64px] px-2.5 py-2 rounded-xl bg-[#212631] border border-[#343c4c] flex items-center gap-2.5 text-left active:bg-[#2b3240] hover:border-yellow-400/60 disabled:opacity-40"
              >
                <SupportIcon shape={shape} className="w-9 h-9 text-yellow-300 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-sm font-bold leading-tight">{SUPPORT_SHAPES[shape].name}</span>
                  <span className="block text-[11px] text-slate-400 leading-tight">{SUPPORT_SHAPES[shape].hint}</span>
                </span>
              </button>
            ))}
          </div>
          {live.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <span className="flex-1">
                {live.length} soporte{live.length === 1 ? '' : 's'} en el modelo{untagged ? `, ${untagged} sin tag` : ''}.
              </span>
              {untagged > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    vibrate();
                    store().numberSupports();
                  }}
                  className="h-11 px-3 rounded-xl bg-[#212631] border border-[#343c4c] text-sm font-bold active:bg-[#2b3240]"
                >
                  Numerar los que faltan
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

/** Barra mientras se colocan soportes: qué se está poniendo, cuántos van y terminar */
export const SupportPlacingBar: React.FC = () => {
  const placing = usePipingStore((s) => s.supportPlacing);
  const status = usePipingStore((s) => s.statusMessage);
  const phone = usePhoneLayout();
  const stop = () => usePipingStore.getState().stopSupportPlacing();
  useEscape(placing !== null, stop);
  if (!placing) return null;
  const { shape } = placing.template;
  return (
    <div
      role="region"
      aria-label="Colocar soportes"
      className={`fixed z-40 rounded-xl bg-[#1f1c10]/95 backdrop-blur-md border border-yellow-400/60 shadow-2xl p-1.5 flex items-center gap-2 pointer-events-auto ${
        phone === 'landscape' ? 'left-[72px] w-[340px]' : 'left-2 right-2 mx-auto max-w-md'
      }`}
      style={{ top: phone ? 'calc(var(--mobile-top) + 8px)' : '108px' }}
    >
      <SupportIcon shape={shape} className="w-9 h-9 text-yellow-300 shrink-0 ml-1" />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-bold text-yellow-100 leading-tight">
          {SUPPORT_SHAPES[shape].name}
          {placing.count > 0 && ` · ${placing.count} puesto${placing.count === 1 ? '' : 's'}`}
        </div>
        <div className="text-xs text-slate-300 leading-tight" aria-live="polite">
          {status}
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          vibrate();
          stop();
        }}
        className="h-11 px-3 rounded-lg bg-yellow-400 text-black text-sm font-bold flex items-center gap-1.5 shrink-0 active:scale-95"
      >
        {placing.count ? <Check size={18} /> : <X size={18} />}
        {placing.count ? 'Listo' : 'Cancelar'}
      </button>
    </div>
  );
};
