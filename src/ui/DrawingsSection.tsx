import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, ZoomIn, ZoomOut, X } from 'lucide-react';
import { usePipingStore } from '../store/usePipingStore';
import { useUiConfigStore } from '../store/useUiConfigStore';
import { buildIsoSheets, IsoNorth, IsoSheetOptions } from '../core/drawings/isoSheet';
import { sheetsToPdf } from '../core/drawings/pdfWriter';
import { sheetToSvg } from '../core/drawings/svgWriter';
import { IsoTheme, PaperSize } from '../core/drawings/sheet';
import { downloadBytes, shareBytes } from '../utils/fileDownloader';

const STORE_KEY = 'achero.drawing';

interface Saved {
  project: string;
  revision: string;
  drawnBy: string;
  paper: PaperSize;
  theme: IsoTheme;
  north: IsoNorth;
}

function loadSaved(): Saved {
  const defaults: Saved = { project: '', revision: '0', drawnBy: '', paper: 'A3', theme: 'plant3d', north: 'NE' };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch {
    // sin almacenamiento
  }
  return defaults;
}

/** Exporta y comparte isométricos en PDF: la línea completa y un plano por spool */
export function exportDrawingsPdf(
  graph: ReturnType<typeof usePipingStore.getState>['graph'],
  options: IsoSheetOptions,
  fileBase: string,
  share = false
): Promise<boolean> {
  const ui = useUiConfigStore.getState();
  const sheets = buildIsoSheets(graph, {
    ...loadSaved(),
    insulationMm: ui.showInsulation ? ui.insulationThicknessMm : 0,
    ...options
  });
  const pdf = sheetsToPdf(sheets, { title: fileBase, author: options.drawnBy || 'Achero Plant 3D' });
  const name = `${fileBase.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
  if (share) return shareBytes(name, pdf, 'application/pdf', fileBase);
  downloadBytes(name, pdf, 'application/pdf');
  return Promise.resolve(true);
}

const NORTH_OPTS: { id: IsoNorth; label: string }[] = [
  { id: 'NE', label: 'NE' },
  { id: 'NW', label: 'NO' },
  { id: 'SE', label: 'SE' },
  { id: 'SW', label: 'SO' }
];

export const DrawingsSection: React.FC<{ lineRef: string }> = ({ lineRef }) => {
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const showInsulation = useUiConfigStore((s) => s.showInsulation);
  const insulationThicknessMm = useUiConfigStore((s) => s.insulationThicknessMm);
  const [saved, setSaved] = useState<Saved>(loadSaved);
  const [includeLine, setIncludeLine] = useState(true);
  const [includeSpools, setIncludeSpools] = useState(true);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(saved));
    } catch {
      // sin almacenamiento
    }
  }, [saved]);

  const options: IsoSheetOptions = {
    ...saved,
    insulationMm: showInsulation ? insulationThicknessMm : 0,
    includeLine,
    spoolIds: includeSpools ? undefined : []
  };
  const sheets = useMemo(
    () => (graph.components.size ? buildIsoSheets(graph, options) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, version, saved, includeLine, includeSpools, showInsulation, insulationThicknessMm]
  );
  const safePage = Math.min(page, Math.max(0, sheets.length - 1));
  const current = sheets[safePage];
  const svg = useMemo(() => (current ? sheetToSvg(current) : ''), [current]);
  const base = `ISO_${lineRef || graph.activeLineNumber}`;

  const pdfBytes = () => sheetsToPdf(sheets, { title: base, author: saved.drawnBy || 'Achero Plant 3D' });
  const fileName = `${base.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
  const download = () => {
    downloadBytes(fileName, pdfBytes(), 'application/pdf');
    usePipingStore.setState({ statusMessage: `Planos PDF exportados: ${fileName} (${sheets.length} hojas).` });
  };
  const share = async () => {
    const ok = await shareBytes(fileName, pdfBytes(), 'application/pdf', base);
    if (!ok) {
      download();
      setMsg('Este navegador no comparte archivos: se descargó el PDF.');
      setTimeout(() => setMsg(null), 3000);
    }
  };

  const field = (label: string, key: 'project' | 'drawnBy' | 'revision', placeholder = '') => (
    <label className="flex flex-col gap-0.5">
      <span className="text-[9px] uppercase font-bold text-slate-400">{label}</span>
      <input
        value={saved[key]}
        placeholder={placeholder}
        onChange={(e) => setSaved({ ...saved, [key]: e.target.value })}
        className="h-8 px-2 bg-[#232832] border border-[#434959] rounded text-[11px] text-slate-100 outline-none focus:border-[#0696d7]"
      />
    </label>
  );

  const previewModal =
    expanded &&
    current &&
    createPortal(
      <div className="fixed inset-0 z-[90] bg-black/85 flex flex-col p-2 sm:p-4" onClick={() => setExpanded(false)}>
        <div
          className="flex flex-wrap items-center justify-between gap-2 bg-[#161a22] border border-[#323946] rounded-t-xl px-3 py-2"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {sheets.map((s, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setPage(i)}
                className={`h-7 px-2.5 rounded text-[11px] font-mono font-bold border shrink-0 ${
                  i === safePage ? 'bg-emerald-600 text-white border-emerald-400' : 'bg-[#212631] text-slate-300 border-[#343b48]'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <div className="flex items-center rounded border border-[#343b48] overflow-hidden">
              {NORTH_OPTS.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => setSaved({ ...saved, north: n.id })}
                  className={`h-7 px-2 text-[10px] font-mono font-bold ${
                    saved.north === n.id ? 'bg-[#0696d7] text-white' : 'bg-[#212631] text-slate-400 hover:text-slate-200'
                  }`}
                  title="Orientación del Norte isométrico"
                >
                  {n.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setSaved({ ...saved, theme: saved.theme === 'plant3d' ? 'mono' : 'plant3d' })}
              className="h-7 px-2 rounded bg-[#212631] border border-[#343b48] text-[10px] font-bold text-sky-300 hover:border-[#38bdf8]"
              title="Cambiar estilo visual del plano"
            >
              {saved.theme === 'plant3d' ? 'Plant 3D' : 'B/N'}
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, Math.round((z - 0.5) * 10) / 10))}
              className="h-7 w-7 rounded bg-[#212631] border border-[#343b48] text-slate-200 flex items-center justify-center"
              aria-label="Alejar plano"
            >
              <ZoomOut size={14} />
            </button>
            <span className="text-[10px] font-mono text-slate-300 w-10 text-center">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Math.round((z + 0.5) * 10) / 10))}
              className="h-7 w-7 rounded bg-[#212631] border border-[#343b48] text-slate-200 flex items-center justify-center"
              aria-label="Acercar plano"
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              onClick={download}
              className="h-7 px-2.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold"
            >
              PDF
            </button>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="h-7 w-7 rounded bg-[#212631] border border-[#343b48] text-slate-200 flex items-center justify-center"
              aria-label="Cerrar vista previa"
            >
              <X size={15} />
            </button>
          </div>
        </div>
        <div
          className="flex-1 bg-[#0f131a] border-x border-b border-[#323946] rounded-b-xl overflow-auto p-3 flex items-start justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          <div
            style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: zoom === 1 ? '1150px' : 'none' }}
            className="bg-white shadow-2xl rounded overflow-hidden shrink-0"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      </div>,
      document.body
    );

  return (
    <div className="bg-[#252830] border border-emerald-600/60 rounded-lg p-4 shadow-sm">
      <div className="flex items-center justify-between mb-2">
        <span className="font-bold text-slate-100">Planos isométricos (PDF)</span>
        <span className="text-[10px] bg-emerald-600/20 text-emerald-300 font-mono font-bold px-2 py-0.5 rounded border border-emerald-600/40">
          {sheets.length} HOJAS
        </span>
      </div>
      <p className="text-[11px] text-slate-400 leading-relaxed mb-3">
        Estilo AutoCAD Plant 3D: cotas con flechas cerradas y total de tramo, símbolos por tipo de válvula, soportes, triángulos de desvío,
        recuadros de BOM con Sch/Cl, diamantes de corte y Norte rotativo.
      </p>

      <div className="grid grid-cols-2 gap-2 mb-2">
        {field('Proyecto', 'project', 'Obra / cliente')}
        {field('Dibujó', 'drawnBy', 'Nombre')}
        {field('Revisión', 'revision')}
        <label className="flex flex-col gap-0.5">
          <span className="text-[9px] uppercase font-bold text-slate-400">Hoja</span>
          <div className="grid grid-cols-2 gap-1">
            {(['A3', 'A4'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setSaved({ ...saved, paper: p })}
                className={`h-8 rounded text-[11px] font-bold border ${
                  saved.paper === p ? 'bg-[#0696d7] text-white border-[#38bdf8]' : 'bg-[#232832] text-slate-400 border-[#343b48]'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[9px] uppercase font-bold text-slate-400">Estilo</span>
          <div className="grid grid-cols-2 gap-1">
            {(
              [
                ['plant3d', 'Plant 3D'],
                ['mono', 'B/N']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSaved({ ...saved, theme: id })}
                className={`h-8 rounded text-[11px] font-bold border ${
                  saved.theme === id ? 'bg-[#0696d7] text-white border-[#38bdf8]' : 'bg-[#232832] text-slate-400 border-[#343b48]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="text-[9px] uppercase font-bold text-slate-400">Norte isométrico</span>
          <div className="grid grid-cols-4 gap-1">
            {NORTH_OPTS.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => setSaved({ ...saved, north: n.id })}
                className={`h-8 rounded text-[10px] font-mono font-bold border ${
                  saved.north === n.id ? 'bg-[#0696d7] text-white border-[#38bdf8]' : 'bg-[#232832] text-slate-400 border-[#343b48]'
                }`}
              >
                {n.label}
              </button>
            ))}
          </div>
        </label>
      </div>
      <div className="flex gap-4 mb-3 text-[11px] text-slate-300">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={includeLine} onChange={(e) => setIncludeLine(e.target.checked)} className="accent-[#0696d7]" />
          Línea completa
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={includeSpools} onChange={(e) => setIncludeSpools(e.target.checked)} className="accent-[#0696d7]" />
          Un plano por spool
        </label>
      </div>

      {current && (
        <div className="mb-3">
          <div className="flex items-center justify-between gap-1 mb-1">
            <div className="flex items-center gap-1 overflow-x-auto">
              {sheets.map((s, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setPage(i)}
                  className={`h-6 px-2 rounded text-[10px] font-mono font-bold border shrink-0 ${
                    i === safePage ? 'bg-emerald-600 text-white border-emerald-400' : 'bg-[#181a20] text-slate-400 border-[#343b48]'
                  }`}
                >
                  {s.name}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setExpanded(true);
              }}
              className="h-6 px-2 rounded bg-[#181a20] hover:bg-[#232832] border border-[#38bdf8]/50 text-[10px] font-bold text-sky-300 flex items-center gap-1 shrink-0"
              title="Ampliar plano en pantalla completa"
            >
              <Maximize2 size={11} />
              Ampliar
            </button>
          </div>
          <div
            className="rounded border border-[#343b48] overflow-hidden bg-white cursor-zoom-in"
            onClick={() => {
              setZoom(1);
              setExpanded(true);
            }}
            title="Tocá para ampliar"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          onClick={download}
          disabled={!sheets.length}
          className="flex-1 h-10 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs disabled:opacity-50"
        >
          ⬇ DESCARGAR PDF
        </button>
        <button
          type="button"
          onClick={share}
          disabled={!sheets.length}
          className="h-10 px-3 rounded bg-[#181a20] border border-[#434959] text-slate-200 font-bold text-[11px] disabled:opacity-50"
        >
          {msg ? '✓' : 'Compartir'}
        </button>
      </div>
      {msg && <p className="text-[10px] text-amber-300 mt-1">{msg}</p>}
      {previewModal}
    </div>
  );
};
