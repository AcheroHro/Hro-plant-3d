import React, { useMemo, useState } from 'react';
import { Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Sheet } from '../core/drawings/sheet';
import { sheetToSvg } from '../core/drawings/svgWriter';
import { Modal } from './Modal';

/** Vista previa de un juego de planos, con pantalla completa y ampliación */
export const SheetPreview: React.FC<{ sheets: Sheet[]; onPdf: () => void; extra?: React.ReactNode }> = ({ sheets, onPdf, extra }) => {
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const index = Math.min(page, Math.max(0, sheets.length - 1));
  const current = sheets[index];
  const svg = useMemo(() => (current ? sheetToSvg(current) : ''), [current]);
  if (!current) return null;

  const open = () => {
    setZoom(1);
    setExpanded(true);
  };
  const tabs = (big: boolean) => (
    <div className="flex items-center gap-1 overflow-x-auto">
      {sheets.map((s, i) => (
        <button
          key={i}
          type="button"
          onClick={() => setPage(i)}
          className={`${big ? 'h-7 px-2.5 text-[11px]' : 'h-6 px-2 text-[10px]'} rounded font-mono font-bold border shrink-0 ${
            i === index ? 'bg-emerald-600 text-white border-emerald-400' : 'bg-[#181a20] text-slate-300 border-[#343b48]'
          }`}
        >
          {s.name}
        </button>
      ))}
    </div>
  );
  const icon = 'h-7 w-7 rounded bg-[#212631] border border-[#343b48] text-slate-200 flex items-center justify-center';

  return (
    <div className="mb-3">
      <div className="flex items-center justify-between gap-1 mb-1">
        {tabs(false)}
        <button
          type="button"
          onClick={open}
          className="h-6 px-2 rounded bg-[#181a20] hover:bg-[#232832] border border-[#38bdf8]/50 text-[10px] font-bold text-sky-300 flex items-center gap-1 shrink-0"
          title="Ampliar plano en pantalla completa"
        >
          <Maximize2 size={11} />
          Ampliar
        </button>
      </div>
      <div
        className="rounded border border-[#343b48] overflow-hidden bg-white cursor-zoom-in"
        onClick={open}
        title="Tocá para ampliar"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      {expanded && (
        <Modal label={`Plano ${current.name}`} onClose={() => setExpanded(false)} className="z-[90] bg-black/85 flex flex-col p-2 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#161a22] border border-[#323946] rounded-t-xl px-3 py-2">
            {tabs(true)}
            <div className="flex items-center gap-1.5">
              {extra}
              <button type="button" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} className={icon} aria-label="Alejar">
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                className="h-7 px-2 rounded bg-[#212631] border border-[#343b48] text-[11px] font-mono font-bold text-slate-200"
                title="Tamaño normal"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button type="button" onClick={() => setZoom((z) => Math.min(4, z + 0.25))} className={icon} aria-label="Acercar">
                <ZoomIn size={14} />
              </button>
              <button type="button" onClick={onPdf} className="h-7 px-2.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold">
                PDF
              </button>
              <button type="button" onClick={() => setExpanded(false)} className={icon} aria-label="Cerrar vista previa">
                <X size={15} />
              </button>
            </div>
          </div>
          <div className={`flex-1 bg-[#0f131a] border-x border-b border-[#323946] rounded-b-xl overflow-auto p-3 flex items-start ${zoom > 1 ? 'justify-start' : 'justify-center'}`}>
            <div
              style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: zoom === 1 ? '1150px' : 'none' }}
              className="bg-white shadow-2xl rounded overflow-hidden shrink-0"
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          </div>
        </Modal>
      )}
    </div>
  );
};
