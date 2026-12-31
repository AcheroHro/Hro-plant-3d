import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Pt, Sheet } from '../core/drawings/sheet';
import { sheetToSvg } from '../core/drawings/svgWriter';
import { Modal } from './Modal';

/** Con más hojas que estas, las pestañas no alcanzan: se elige de una lista */
const MAX_TABS = 12;
const MAX_ZOOM = 8;
/** Lo que un dedo le puede errar a un punto, en píxeles */
const FINGER = 22;

/** Herramienta que se usa tocando la lámina ampliada */
export interface SheetTool {
  bar: (sheet: Sheet) => React.ReactNode;
  overlay: (sheet: Sheet) => React.ReactNode;
  /** `at` y `tol` en mm de papel. null = tocar no hace nada */
  onTap: ((sheet: Sheet, at: Pt, tol: number) => void) | null;
}

/** Vista previa de un juego de planos sobre mesa de Espacio Papel (Paper Space), con ampliación y descarga */
export const SheetPreview: React.FC<{
  /** Nombre de cada hoja */
  names: string[];
  /** Hoja a mostrar: se pide solo la que está a la vista */
  sheet: (index: number) => Sheet;
  onPdf: () => void;
  onDxf?: () => void;
  extra?: React.ReactNode;
  tool?: SheetTool;
  /** Al subir de número, abre la lámina ampliada */
  openSignal?: number;
}> = ({ names, sheet, onPdf, onDxf, extra, tool, openSignal = 0 }) => {
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const index = Math.min(page, Math.max(0, names.length - 1));
  const current = useMemo(() => (names.length ? sheet(index) : null), [names, sheet, index]);
  const svg = useMemo(() => (current ? sheetToSvg(current) : ''), [current]);
  const scroller = useRef<HTMLDivElement>(null);
  const seenSignal = useRef(openSignal);
  const middle = useRef<Pt | null>(null);
  useEffect(() => {
    if (openSignal === seenSignal.current) return;
    seenSignal.current = openSignal;
    // En el teléfono la hoja entera es muy chica para tocar un punto: abre acercada, en el medio del dibujo
    const small = window.innerWidth < 640;
    middle.current = small ? [0.42, 0.5] : null;
    setZoom(small ? 3 : 1);
    setExpanded(true);
  }, [openSignal]);

  // Al acercar o alejar, lo que estaba en el medio de la pantalla sigue en el medio
  const zoomTo = (next: (z: number) => number) => {
    const el = scroller.current;
    if (el) middle.current = [(el.scrollLeft + el.clientWidth / 2) / el.scrollWidth, (el.scrollTop + el.clientHeight / 2) / el.scrollHeight];
    setZoom((z) => Math.max(0.5, Math.min(MAX_ZOOM, next(z))));
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !middle.current) return;
    el.scrollLeft = middle.current[0] * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = middle.current[1] * el.scrollHeight - el.clientHeight / 2;
    middle.current = null;
  }, [zoom, expanded]);
  if (!current) return null;

  const tap = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!tool?.onTap) return;
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const mm = current.width / box.width;
    tool.onTap(current, [(e.clientX - box.left) * mm, current.height - (e.clientY - box.top) * mm], FINGER * mm);
  };

  const icon = 'h-8 w-8 rounded bg-[#212631] border border-[#343b48] text-slate-200 flex items-center justify-center';
  const open = () => {
    setZoom(1);
    setExpanded(true);
  };
  const tabs = (big: boolean) => names.length > MAX_TABS ? (
    <div className="flex items-center gap-1 min-w-0 flex-1">
      <button type="button" onClick={() => setPage(Math.max(0, index - 1))} disabled={index === 0} className={`${icon} shrink-0 disabled:opacity-40`} aria-label="Hoja anterior">
        <ChevronLeft size={16} />
      </button>
      <select
        value={index}
        onChange={(e) => setPage(Number(e.target.value))}
        aria-label="Hoja"
        className="h-8 min-w-0 flex-1 max-w-[260px] px-1.5 rounded bg-[#0696d7] border border-[#7dd3fc] text-white text-[11px] font-mono font-bold"
      >
        {names.map((n, i) => (
          <option key={i} value={i}>
            {i + 1}. {n}
          </option>
        ))}
      </select>
      <button type="button" onClick={() => setPage(index + 1)} disabled={index >= names.length - 1} className={`${icon} shrink-0 disabled:opacity-40`} aria-label="Hoja siguiente">
        <ChevronRight size={16} />
      </button>
    </div>
  ) : (
    <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
      {names.map((name, i) => (
        <button
          key={i}
          type="button"
          onClick={() => setPage(i)}
          className={`${big ? 'h-8 px-2.5 text-[11px]' : 'h-7 px-2 text-[10px]'} rounded font-mono font-bold border shrink-0 transition-colors ${
            i === index
              ? 'bg-[#0696d7] text-white border-[#7dd3fc]'
              : 'bg-[#1c212c] text-slate-300 border-[#343b48] hover:text-white'
          }`}
        >
          {name}
        </button>
      ))}
    </div>
  );

  return (
    <div className="mb-3 rounded-lg overflow-hidden border border-[#343b48] bg-[#12161f] shadow-inner">
      <div className="px-2.5 py-1.5 bg-[#12161f] border-b border-[#29303d] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-[#1d2432] border border-sky-500/40 text-[9px] font-mono font-bold text-sky-300 uppercase shrink-0">
            Espacio Papel · {current.width}×{current.height} mm
          </span>
          {tabs(false)}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {onDxf && (
            <button
              type="button"
              onClick={onDxf}
              className="h-7 px-2 rounded bg-amber-600/20 hover:bg-amber-600/35 border border-amber-500/50 text-[10px] font-mono font-bold text-amber-200"
              title="Descargar esta lámina en formato AutoCAD .DXF"
            >
              DXF
            </button>
          )}
          <button
            type="button"
            onClick={open}
            className="h-7 px-2 rounded bg-[#1c212c] hover:bg-[#283040] border border-[#38bdf8]/50 text-[10px] font-bold text-sky-300 flex items-center gap-1"
            title="Ampliar plano en pantalla completa"
          >
            <Maximize2 size={11} />
            Ampliar
          </button>
        </div>
      </div>

      {/* Tapete gris pizarra de Paper Space con lámina blanca y sombra */}
      <div
        className="p-2 sm:p-3 bg-[#181d27] cursor-zoom-in flex flex-col items-center"
        onClick={open}
        title="Tocá para ampliar la lámina"
      >
        <div
          className="w-full bg-white rounded-[2px] overflow-hidden shadow-[0_6px_24px_rgba(0,0,0,0.55)] ring-1 ring-black/20"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
        <span className="sm:hidden mt-1.5 text-[9px] font-mono text-slate-400">
          Espacio Papel · {current.width}×{current.height} mm · Tocá para ampliar
        </span>
      </div>

      {expanded && (
        <Modal label={`Plano ${current.name}`} onClose={() => setExpanded(false)} className="z-[90] bg-black/90 flex flex-col p-2 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#161a22] border border-[#323946] rounded-t-xl px-3 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="hidden md:inline-block px-2 py-0.5 rounded bg-[#1d2432] border border-sky-500/40 text-[10px] font-mono font-bold text-sky-300 shrink-0">
                ESPACIO PAPEL · {current.width}×{current.height} mm
              </span>
              {tabs(true)}
            </div>
            <div className="flex items-center gap-1.5">
              {extra}
              <button type="button" onClick={() => zoomTo((z) => z - (z > 2 ? 1 : 0.25))} className={icon} aria-label="Alejar">
                <ZoomOut size={14} />
              </button>
              <button
                type="button"
                onClick={() => zoomTo(() => 1)}
                className="h-8 px-2 rounded bg-[#212631] border border-[#343b48] text-[11px] font-mono font-bold text-slate-200"
                title="Tamaño normal"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button type="button" onClick={() => zoomTo((z) => z + (z >= 2 ? 1 : 0.25))} className={icon} aria-label="Acercar">
                <ZoomIn size={14} />
              </button>
              {onDxf && (
                <button
                  type="button"
                  onClick={onDxf}
                  className="h-8 px-2.5 rounded bg-amber-600/25 hover:bg-amber-600/40 border border-amber-500/60 text-amber-200 text-[11px] font-mono font-bold"
                >
                  DXF
                </button>
              )}
              <button type="button" onClick={onPdf} className="h-8 px-2.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold">
                PDF
              </button>
              <button type="button" onClick={() => setExpanded(false)} className={icon} aria-label="Cerrar vista previa">
                <X size={15} />
              </button>
            </div>
          </div>
          {tool?.bar(current)}
          <div ref={scroller} className={`flex-1 bg-[#12161f] border-x border-b border-[#323946] rounded-b-xl overflow-auto p-3 sm:p-5 flex items-start ${zoom > 1 ? 'justify-start' : 'justify-center'}`}>
            <div
              style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: zoom === 1 ? '1200px' : 'none' }}
              className="relative bg-white shadow-[0_10px_36px_rgba(0,0,0,0.65)] ring-1 ring-black/25 rounded-[2px] overflow-hidden shrink-0"
              onClick={tap}
            >
              <div dangerouslySetInnerHTML={{ __html: svg }} />
              {tool?.overlay(current)}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
