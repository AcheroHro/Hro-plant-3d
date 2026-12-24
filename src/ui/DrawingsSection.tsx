import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { usePipingStore } from '../store/usePipingStore';
import { useProjectStore } from '../store/useProjectStore';
import { useUiConfigStore } from '../store/useUiConfigStore';
import { IsoNorth, IsoSheetOptions, IsoSheetSet, piecesByLine, planIsoSheets } from '../core/drawings/isoSheet';
import { ISO_TABLES, IsoTableId } from '../core/drawings/isoTableSheet';
import type { OrthoTableId } from '../core/drawings/orthoSheet';
import { sheetsToPdf } from '../core/drawings/pdfWriter';
import { sheetsToDxf } from '../core/drawings/dxfWriter';
import { IsoTheme, PaperSize, Sheet } from '../core/drawings/sheet';
import { OrthoSection } from './OrthoSection';
import { SheetPreview } from './SheetPreview';
import { downloadBytes, downloadFile, shareBytes } from '../utils/fileDownloader';

const STORE_KEY = 'achero.drawing';

export interface Saved {
  project: string;
  revision: string;
  drawnBy: string;
  paper: PaperSize;
  theme: IsoTheme;
  north: IsoNorth;
  /** Tablas del isométrico siempre en hoja aparte */
  separateTables: boolean;
  /** Tablas que no van en el isométrico */
  hiddenTables: IsoTableId[];
  /** Lo mismo para las láminas 2D */
  orthoSeparateTables: boolean;
  orthoHiddenTables: OrthoTableId[];
}

export function loadSaved(): Saved {
  const defaults: Saved = { project: '', revision: '0', drawnBy: '', paper: 'A3', theme: 'plant3d', north: 'NE', separateTables: false, hiddenTables: [], orthoSeparateTables: false, orthoHiddenTables: ['materials'] };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch {
    // sin almacenamiento
  }
  return defaults;
}

export function saveDrawingPrefs(saved: Saved): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(saved));
  } catch {
    // sin almacenamiento
  }
}

/** Dibuja todas las hojas de a tandas cortas, para que el teléfono no quede congelado y se vea el avance */
export async function drawAllSheets(set: IsoSheetSet, onProgress?: (done: number, total: number) => void): Promise<Sheet[]> {
  const out: Sheet[] = [];
  let since = performance.now();
  for (let i = 0; i < set.names.length; i++) {
    out.push(set.sheet(i));
    if (performance.now() - since < 100 || i === set.names.length - 1) continue;
    onProgress?.(i + 1, set.names.length);
    await new Promise((r) => setTimeout(r, 0));
    since = performance.now();
  }
  return out;
}

/** Exporta y comparte isométricos en PDF: la línea completa y un plano por spool */
export async function exportDrawingsPdf(
  graph: ReturnType<typeof usePipingStore.getState>['graph'],
  options: IsoSheetOptions,
  fileBase: string,
  share = false
): Promise<boolean> {
  const ui = useUiConfigStore.getState();
  const set = planIsoSheets(graph, {
    ...loadSaved(),
    qrOrigin: window.location.origin,
    insulationMm: ui.showInsulation ? ui.insulationThicknessMm : 0,
    ...options
  });
  const sheets = await drawAllSheets(set, (done, total) => usePipingStore.setState({ statusMessage: `Armando planos: ${done} de ${total} hojas…` }));
  const pdf = sheetsToPdf(sheets, { title: fileBase, author: options.drawnBy || 'Achero Plant 3D' });
  const name = `${fileBase.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
  if (share) return shareBytes(name, pdf, 'application/pdf', fileBase);
  downloadBytes(name, pdf, 'application/pdf');
  usePipingStore.setState({ statusMessage: `Planos PDF exportados: ${name} (${sheets.length} hojas).` });
  return true;
}

const NORTH_OPTS: { id: IsoNorth; label: string }[] = [
  { id: 'NE', label: 'NE' },
  { id: 'NW', label: 'NO' },
  { id: 'SE', label: 'SE' },
  { id: 'SW', label: 'SO' }
];

const PAPER_OPTS: PaperSize[] = ['A4', 'A3', 'A2', 'A1'];

const NO_SHEETS: IsoSheetSet = {
  names: [],
  sheet: () => {
    throw new Error('No hay hojas para dibujar.');
  }
};

export interface DrawingsSectionProps {
  lineRef: string;
  saved?: Saved;
  onChangeSaved?: (next: Saved) => void;
  hideOrtho?: boolean;
}

export const DrawingsSection: React.FC<DrawingsSectionProps> = ({
  lineRef,
  saved: controlledSaved,
  onChangeSaved,
  hideOrtho = false
}) => {
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const baseline = useProjectStore((s) => s.baseline);
  const showInsulation = useUiConfigStore((s) => s.showInsulation);
  const insulationThicknessMm = useUiConfigStore((s) => s.insulationThicknessMm);
  const [internalSaved, setInternalSaved] = useState<Saved>(loadSaved);
  const [includeLine, setIncludeLine] = useState(true);
  const [splitLine, setSplitLine] = useState(true);
  const [includeSpools, setIncludeSpools] = useState(true);
  const [showRevisionClouds, setShowRevisionClouds] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [line, setLine] = useState('');
  const [progress, setProgress] = useState<string | null>(null);

  const saved = controlledSaved ?? internalSaved;
  const setSaved = (next: Saved) => {
    if (onChangeSaved) onChangeSaved(next);
    else setInternalSaved(next);
    saveDrawingPrefs(next);
  };

  useEffect(() => {
    if (!controlledSaved) saveDrawingPrefs(internalSaved);
  }, [controlledSaved, internalSaved]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lineNames = useMemo(() => piecesByLine(graph).map(([l]) => l), [graph, version]);
  const oneLine = lineNames.includes(line) ? line : '';
  // Se escribe fluido en Proyecto o Dibujó: el plano se actualiza atrás
  const drawnSaved = useDeferredValue(saved);
  const options: IsoSheetOptions = {
    ...drawnSaved,
    lines: oneLine ? [oneLine] : undefined,
    splitLine,
    qrOrigin: window.location.origin,
    insulationMm: showInsulation ? insulationThicknessMm : 0,
    includeLine,
    spoolIds: includeSpools ? undefined : [],
    baseline,
    showRevisionClouds
  };
  const set = useMemo<IsoSheetSet>(
    () => (graph.components.size ? planIsoSheets(graph, options) : NO_SHEETS),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, version, oneLine, drawnSaved, includeLine, splitLine, includeSpools, showInsulation, insulationThicknessMm, baseline, showRevisionClouds]
  );
  const total = set.names.length;
  const base = `ISO_${oneLine || lineRef || graph.activeLineNumber}`;

  /** Dibuja lo que falte y sigue; mientras tanto los botones quedan apagados con el avance */
  const withSheets = async (use: (sheets: Sheet[]) => void | Promise<void>) => {
    if (progress) return;
    setProgress('Armando…');
    try {
      await new Promise((r) => setTimeout(r, 0));
      await use(await drawAllSheets(set, (done, n) => setProgress(`Armando ${done} de ${n}…`)));
    } catch (e) {
      usePipingStore.setState({ statusMessage: `No se pudieron armar los planos: ${(e as Error).message}` });
    } finally {
      setProgress(null);
    }
  };
  const pdfBytes = (sheets: Sheet[]) => sheetsToPdf(sheets, { title: base, author: saved.drawnBy || 'Achero Plant 3D' });
  const safeBase = base.replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${safeBase}.pdf`;
  const dxfFileName = `${safeBase}.dxf`;
  const savePdf = (sheets: Sheet[]) => {
    downloadBytes(fileName, pdfBytes(sheets), 'application/pdf');
    usePipingStore.setState({ statusMessage: `Planos PDF exportados: ${fileName} (${sheets.length} hojas).` });
  };
  const download = () => withSheets(savePdf);
  const downloadDxf = () => withSheets((sheets) => {
    downloadFile(dxfFileName, sheetsToDxf(sheets), 'application/dxf');
    usePipingStore.setState({ statusMessage: `Planos DXF exportados: ${dxfFileName} (${sheets.length} hojas).` });
  });
  const share = () => withSheets(async (sheets) => {
    const ok = await shareBytes(fileName, pdfBytes(sheets), 'application/pdf', base);
    if (!ok) {
      savePdf(sheets);
      setMsg('No se pudo compartir: se descargó el PDF.');
      setTimeout(() => setMsg(null), 3000);
    }
  });

  const field = (label: string, key: 'project' | 'drawnBy' | 'revision', placeholder = '') => (
    <label className="flex flex-col gap-0.5">
      <span className="text-[9px] uppercase font-bold text-slate-400">{label}</span>
      <input
        value={saved[key]}
        placeholder={placeholder}
        onChange={(e) => setSaved({ ...saved, [key]: e.target.value })}
        className="h-9 px-2 bg-[#232832] border border-[#434959] rounded text-[11px] text-slate-100 outline-none focus:border-[#0696d7]"
      />
    </label>
  );

  const extra = (
    <>
      <div className="flex items-center rounded border border-[#343b48] overflow-hidden">
        {NORTH_OPTS.map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => setSaved({ ...saved, north: n.id })}
            className={`h-8 px-2 text-[10px] font-mono font-bold ${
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
        className="h-8 px-2 rounded bg-[#212631] border border-[#343b48] text-[10px] font-bold text-sky-300 hover:border-[#38bdf8]"
        title="Cambiar estilo visual del plano"
      >
        {saved.theme === 'plant3d' ? 'Plant 3D' : 'B/N'}
      </button>
    </>
  );

  return (
    <>
      <div className="bg-[#252830] border border-emerald-600/60 rounded-lg p-4 shadow-sm">
        <div className="flex items-center justify-between mb-2">
          <span className="font-bold text-slate-100">Planos isométricos y de spools (PDF / DXF)</span>
          <span className="text-[10px] bg-emerald-600/20 text-emerald-300 font-mono font-bold px-2 py-0.5 rounded border border-emerald-600/40">
            {total} {total === 1 ? 'HOJA' : 'HOJAS'}
          </span>
        </div>
        <p className="text-[11px] text-slate-400 leading-relaxed mb-3">
          Estilo AutoCAD Plant 3D: cotas con flechas cerradas y total de tramo, símbolos por tipo de válvula, soportes, triángulos de desvío,
          recuadros de BOM con Sch/Cl, diamantes de corte y Norte rotativo. El plano de cada spool lleva un código QR que lo abre en la app.
        </p>

        <div className="grid grid-cols-2 gap-2 mb-2">
          {field('Proyecto', 'project', 'Obra / cliente')}
          {field('Dibujó', 'drawnBy', 'Nombre')}
          {field('Revisión', 'revision')}
          <label className="flex flex-col gap-0.5">
            <span className="text-[9px] uppercase font-bold text-slate-400">Formato hoja</span>
            <div className="grid grid-cols-4 gap-1">
              {PAPER_OPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setSaved({ ...saved, paper: p })}
                  className={`h-9 rounded text-[11px] font-bold border ${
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
                  className={`h-9 rounded text-[11px] font-bold border ${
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
                  className={`h-9 rounded text-[10px] font-mono font-bold border ${
                    saved.north === n.id ? 'bg-[#0696d7] text-white border-[#38bdf8]' : 'bg-[#232832] text-slate-400 border-[#343b48]'
                  }`}
                >
                  {n.label}
                </button>
              ))}
            </div>
          </label>
        </div>
        {lineNames.length > 1 && (
          <label className="flex flex-col gap-0.5 mb-2">
            <span className="text-[9px] uppercase font-bold text-slate-400">Línea a dibujar</span>
            <select
              value={oneLine}
              onChange={(e) => setLine(e.target.value)}
              className="h-9 px-2 bg-[#232832] border border-[#434959] rounded text-[11px] text-slate-100 outline-none focus:border-[#0696d7]"
            >
              <option value="">Todas ({lineNames.length} líneas)</option>
              {lineNames.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 mb-3 text-[11px] text-slate-300">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={includeLine} onChange={(e) => setIncludeLine(e.target.checked)} className="accent-[#0696d7]" />
            Línea completa
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={includeSpools} onChange={(e) => setIncludeSpools(e.target.checked)} className="accent-[#0696d7]" />
            Un plano por spool
          </label>
          <label className="flex items-center gap-1.5" title="Si la línea tiene muchas piezas se reparte en varias hojas para que se lea">
            <input type="checkbox" checked={splitLine} disabled={!includeLine} onChange={(e) => setSplitLine(e.target.checked)} className="accent-[#0696d7]" />
            Repartir líneas largas
          </label>
          <label className="flex items-center gap-1.5" title="El dibujo queda a todo el ancho (hoja 3A) y las tablas en otra (3B). Sin marcar, eso pasa solo cuando las tablas no entran completas">
            <input
              type="checkbox"
              checked={saved.separateTables}
              disabled={saved.hiddenTables.length === ISO_TABLES.length}
              onChange={(e) => setSaved({ ...saved, separateTables: e.target.checked })}
              className="accent-[#0696d7]"
            />
            Tablas siempre en hoja aparte
          </label>
          <label className="flex items-center gap-1.5" title="Dibuja nubes y triángulos de revisión donde haya cambios respecto de la línea base">
            <input
              type="checkbox"
              checked={showRevisionClouds}
              disabled={!baseline}
              onChange={(e) => setShowRevisionClouds(e.target.checked)}
              className="accent-pink-500"
            />
            Nubes de revisión vs. base
          </label>
          <button
            type="button"
            onClick={() => {
              void useProjectStore.getState().acceptBaseline();
            }}
            className="px-2 py-0.5 rounded bg-[#1c2028] border border-pink-500/40 text-[10px] font-bold text-pink-200 hover:bg-pink-500/15"
          >
            {baseline ? 'Actualizar base' : 'Fijar base actual'}
          </button>
        </div>

        <fieldset className="mb-3">
          <legend className="text-[9px] uppercase font-bold text-slate-400 mb-1">Tablas a incluir</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-slate-300">
            {ISO_TABLES.map(({ id, label }) => (
              <label key={id} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={!saved.hiddenTables.includes(id)}
                  onChange={(e) => setSaved({ ...saved, hiddenTables: e.target.checked ? saved.hiddenTables.filter((t) => t !== id) : [...saved.hiddenTables, id] })}
                  className="accent-[#0696d7]"
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        <SheetPreview key={oneLine} names={set.names} sheet={set.sheet} onPdf={download} onDxf={downloadDxf} extra={extra} />

        <div className="flex gap-2">
          <button
            type="button"
            onClick={download}
            disabled={!total || !!progress}
            className="flex-1 h-10 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs disabled:opacity-50"
          >
            {progress ?? '⬇ DESCARGAR PDF'}
          </button>
          <button
            type="button"
            onClick={downloadDxf}
            disabled={!total || !!progress}
            className="h-10 px-3 rounded bg-amber-600/25 border border-amber-500/60 text-amber-200 font-bold text-[11px] hover:bg-amber-600/35 disabled:opacity-50"
          >
            Descargar DXF
          </button>
          <button
            type="button"
            onClick={share}
            disabled={!total || !!progress}
            className="h-10 px-3 rounded bg-[#181a20] border border-[#434959] text-slate-200 font-bold text-[11px] disabled:opacity-50"
          >
            {msg ? '✓' : 'Compartir'}
          </button>
        </div>
        {msg && <p className="text-[10px] text-amber-300 mt-1">{msg}</p>}
      </div>
      {!hideOrtho && <OrthoSection saved={saved} onChangeSaved={setSaved} fileBase={lineRef || graph.activeLineNumber} />}
    </>
  );
};
