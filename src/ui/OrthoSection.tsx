import React, { useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { buildOrthoSheets, OrthoPipeStyle, OrthoView } from '../core/drawings/orthoSheet';
import { sheetsToPdf } from '../core/drawings/pdfWriter';
import { sheetsToDxf } from '../core/drawings/dxfWriter';
import { useEquipmentStore } from '../store/useEquipmentStore';
import { useStructureStore } from '../store/useStructureStore';
import { useOrthoViewsStore, SavedOrthoView } from '../store/useOrthoViewsStore';
import { isolatedIds, usePipingStore } from '../store/usePipingStore';
import { downloadBytes, downloadFile, shareBytes } from '../utils/fileDownloader';
import { vibrate } from './useIsPhone';
import type { Saved } from './DrawingsSection';
import { SheetPreview } from './SheetPreview';

const VIEWS: { id: OrthoView; label: string; cut: string; hint: string }[] = [
  { id: 'PLANTA', label: 'Planta', cut: 'Cortar a EL', hint: 'Se ve lo que está debajo de ese nivel' },
  { id: 'ALZADO', label: 'Alzado', cut: 'Cortar en N', hint: 'Desde el Sur: se ve lo que está al Norte' },
  { id: 'PERFIL', label: 'Perfil', cut: 'Cortar en E', hint: 'Desde el Oeste: se ve lo que está al Este' }
];

const PIPE_STYLES: { id: OrthoPipeStyle; label: string }[] = [
  { id: 'double', label: 'Doble línea' },
  { id: 'single', label: 'Unifilar' },
  { id: 'mixed', label: 'Mixto ≤2"' }
];

const SCALE_PRESETS: { value: number | null; label: string }[] = [
  { value: null, label: 'Auto' },
  { value: 10, label: '1:10' },
  { value: 20, label: '1:20' },
  { value: 25, label: '1:25' },
  { value: 50, label: '1:50' },
  { value: 75, label: '1:75' },
  { value: 100, label: '1:100' },
  { value: 200, label: '1:200' }
];

const number = (s: string): number | undefined => {
  const n = Number(s.replace(',', '.'));
  return s.trim() && Number.isFinite(n) ? n : undefined;
};

/** Planta, alzado y perfil a escala, con Cubo Ortho, vistas guardadas, BOP EL., estilo unifilar/doble y DXF */
export const OrthoSection: React.FC<{ saved: Saved; fileBase: string }> = ({ saved, fileBase }) => {
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const isolation = usePipingStore((s) => s.isolation);
  const hiddenLines = usePipingStore((s) => s.hiddenLines);
  const sectionBox = usePipingStore((s) => s.sectionBox);
  const equipment = useEquipmentStore((s) => s.items);
  const structures = useStructureStore((s) => s.items);
  const savedViews = useOrthoViewsStore((s) => s.items);
  const activePresetId = useOrthoViewsStore((s) => s.activePresetId);

  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<OrthoView[]>(['PLANTA', 'ALZADO', 'PERFIL']);
  const [separate, setSeparate] = useState(false);
  const [useBox, setUseBox] = useState(true);
  const [pipeStyle, setPipeStyle] = useState<OrthoPipeStyle>('double');
  const [showBop, setShowBop] = useState(false);
  const [fixedScale, setFixedScale] = useState<number | null>(null);
  const [viewNameInput, setViewNameInput] = useState('');
  const [cuts, setCuts] = useState<Record<OrthoView, string>>({ PLANTA: '', ALZADO: '', PERFIL: '' });

  const activePreset = activePresetId ? savedViews.find((v) => v.id === activePresetId) : undefined;

  const ids = useMemo(
    () => isolatedIds(graph, isolation, hiddenLines),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, version, isolation, hiddenLines]
  );

  const parsedCuts = useMemo(
    () => ({
      PLANTA: number(cuts.PLANTA),
      ALZADO: number(cuts.ALZADO),
      PERFIL: number(cuts.PERFIL)
    }),
    [cuts]
  );

  const sheets = useMemo(
    () =>
      open
        ? buildOrthoSheets(graph, {
            ...saved,
            ids,
            equipment,
            structures,
            views,
            separate,
            box: useBox ? sectionBox : null,
            cuts: parsedCuts,
            pipeStyle,
            showBop,
            fixedScale,
            viewName: activePreset?.name
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, graph, version, saved, ids, equipment, structures, views, separate, useBox, sectionBox, parsedCuts, pipeStyle, showBop, fixedScale, activePreset?.name]
  );

  const title = `VISTAS_${fileBase}`;
  const safeBase = title.replace(/[^a-zA-Z0-9_-]/g, '_');
  const pdfFileName = `${safeBase}.pdf`;
  const dxfFileName = `${safeBase}.dxf`;

  const pdf = () => sheetsToPdf(sheets, { title, author: saved.drawnBy || 'Achero Plant 3D' });
  const downloadPdf = () => {
    downloadBytes(pdfFileName, pdf(), 'application/pdf');
    usePipingStore.setState({ statusMessage: `Planos de vistas exportados: ${pdfFileName}.` });
  };
  const downloadDxf = () => {
    const dxf = sheetsToDxf(sheets);
    downloadFile(dxfFileName, dxf, 'application/dxf');
    usePipingStore.setState({ statusMessage: `DXF ortogonal exportado: ${dxfFileName} (${sheets.length} hoja${sheets.length === 1 ? '' : 's'}).` });
  };
  const share = async () => {
    if (!(await shareBytes(pdfFileName, pdf(), 'application/pdf', title))) downloadPdf();
  };

  const handleSaveView = () => {
    vibrate(10);
    const created = useOrthoViewsStore.getState().saveOrthoView({
      name: viewNameInput.trim() || `Vista ${savedViews.length + 1}`,
      views: views.length ? views : ['PLANTA', 'ALZADO', 'PERFIL'],
      separate,
      box: useBox && sectionBox ? { min: [...sectionBox.min], max: [...sectionBox.max] } : null,
      cuts: { ...parsedCuts },
      pipeStyle,
      showBop,
      fixedScale
    });
    setViewNameInput('');
    usePipingStore.setState({ statusMessage: `Vista ortogonal guardada: ${created.name}.` });
  };

  const handleLoadView = (preset: SavedOrthoView) => {
    vibrate(8);
    setViews(preset.views.length ? [...preset.views] : ['PLANTA', 'ALZADO', 'PERFIL']);
    setSeparate(preset.separate);
    setCuts({
      PLANTA: preset.cuts.PLANTA !== undefined ? String(preset.cuts.PLANTA) : '',
      ALZADO: preset.cuts.ALZADO !== undefined ? String(preset.cuts.ALZADO) : '',
      PERFIL: preset.cuts.PERFIL !== undefined ? String(preset.cuts.PERFIL) : ''
    });
    setPipeStyle(preset.pipeStyle);
    setShowBop(preset.showBop);
    setFixedScale(preset.fixedScale);
    useOrthoViewsStore.getState().setActivePresetId(preset.id);
    if (preset.box) {
      setUseBox(true);
      usePipingStore.getState().setSectionBox(preset.box, preset.name);
    } else {
      setUseBox(false);
    }
  };

  return (
    <div className="bg-[#252830] border border-sky-600/60 rounded-lg p-4 shadow-sm">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="w-full flex items-center justify-between text-left">
        <span className="font-bold text-slate-100">Planta, alzado y perfil a escala (PDF / DXF)</span>
        <span className="text-[11px] font-bold text-sky-300">{open ? 'Cerrar' : 'Abrir'}</span>
      </button>
      <p className="text-[11px] text-slate-400 leading-relaxed mt-1">
        Ortho Cube con vistas guardadas, línea simple o doble, cotas BOP EL., equipos, estructuras y exportación DXF multi-capa.
      </p>
      {open && (
        <div className="mt-3 space-y-3">
          {/* Vistas guardadas / Ortho Cube */}
          <div className="rounded border border-[#343b48] bg-[#1c2028] p-2.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">Ortho Cube y vistas guardadas</span>
              <span className="text-[10px] font-mono text-slate-400">{savedViews.length}</span>
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={viewNameInput}
                onChange={(e) => setViewNameInput(e.target.value)}
                placeholder="Nombre (ej. Zona Bombas)"
                className="flex-1 min-w-0 h-9 px-2.5 bg-[#232832] border border-[#434959] rounded text-[11px] text-slate-100 outline-none focus:border-[#0696d7]"
              />
              <button
                type="button"
                onClick={handleSaveView}
                className="h-9 px-3 rounded bg-sky-600/25 border border-sky-400/60 text-sky-200 font-bold text-[11px] active:bg-sky-600/40 shrink-0"
              >
                Guardar vista
              </button>
            </div>
            {savedViews.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {savedViews.map((preset) => {
                  const isActive = preset.id === activePresetId;
                  return (
                    <div
                      key={preset.id}
                      className={`inline-flex items-center rounded border text-[10px] overflow-hidden ${
                        isActive ? 'bg-[#0b3550] border-[#38bdf8] text-[#7dd3fc]' : 'bg-[#232832] border-[#3d4657] text-slate-200'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleLoadView(preset)}
                        className="px-2.5 py-1.5 font-bold hover:bg-white/5"
                        title={`Cargar ${preset.name}`}
                      >
                        {preset.name}
                        {preset.box ? ' · Cubo' : ''}
                      </button>
                      <button
                        type="button"
                        aria-label={`Borrar vista ${preset.name}`}
                        onClick={() => {
                          vibrate(8);
                          useOrthoViewsStore.getState().removeOrthoView(preset.id);
                        }}
                        className="px-1.5 py-1.5 text-slate-400 hover:text-rose-300 border-l border-white/10"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Vistas y cortes */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {VIEWS.map((v) => {
              const on = views.includes(v.id);
              return (
                <div key={v.id} className={`rounded border p-2 ${on ? 'border-sky-600/50 bg-[#1c2028]' : 'border-[#343b48] bg-[#1c2028]/50'}`}>
                  <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => setViews(on ? views.filter((x) => x !== v.id) : [...views, v.id])}
                      className="accent-[#0696d7]"
                    />
                    {v.label}
                  </label>
                  <label className="block mt-1.5" title={v.hint}>
                    <span className="text-[10px] text-slate-400">{v.cut} (mm)</span>
                    <input
                      value={cuts[v.id]}
                      disabled={!on}
                      onChange={(e) => setCuts({ ...cuts, [v.id]: e.target.value })}
                      inputMode="text"
                      placeholder="Sin corte"
                      className="w-full h-8 px-2 bg-[#232832] border border-[#434959] rounded text-[11px] font-mono text-slate-100 outline-none focus:border-[#0696d7] disabled:opacity-40"
                    />
                  </label>
                </div>
              );
            })}
          </div>

          {/* Estilo unifilar/doble + escala */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="rounded border border-[#343b48] bg-[#1c2028] p-2">
              <span className="block text-[10px] font-bold uppercase text-slate-400 mb-1.5">Representación de cañería</span>
              <div className="grid grid-cols-3 gap-1">
                {PIPE_STYLES.map((ps) => (
                  <button
                    key={ps.id}
                    type="button"
                    onClick={() => {
                      vibrate(6);
                      setPipeStyle(ps.id);
                    }}
                    className={`min-h-[34px] px-1 rounded border text-[10px] font-bold ${
                      pipeStyle === ps.id ? 'bg-[#0696d7] border-[#7dd3fc] text-white' : 'bg-[#232832] border-[#3d4657] text-slate-300'
                    }`}
                  >
                    {ps.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded border border-[#343b48] bg-[#1c2028] p-2">
              <span className="block text-[10px] font-bold uppercase text-slate-400 mb-1.5">Escala del plano</span>
              <div className="flex flex-wrap gap-1">
                {SCALE_PRESETS.map((sc) => (
                  <button
                    key={sc.label}
                    type="button"
                    onClick={() => {
                      vibrate(6);
                      setFixedScale(sc.value);
                    }}
                    className={`min-h-[30px] px-2 rounded border text-[10px] font-mono font-bold ${
                      fixedScale === sc.value ? 'bg-[#0696d7] border-[#7dd3fc] text-white' : 'bg-[#232832] border-[#3d4657] text-slate-300'
                    }`}
                  >
                    {sc.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-slate-300">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={separate} onChange={(e) => setSeparate(e.target.checked)} className="accent-[#0696d7]" />
              Una hoja por vista (más grande)
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={showBop} onChange={(e) => setShowBop(e.target.checked)} className="accent-[#0696d7]" />
              Cotas BOP EL. (fondo de caño)
            </label>
            {sectionBox && (
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={useBox} onChange={(e) => setUseBox(e.target.checked)} className="accent-[#0696d7]" />
                Recortar con el Cubo Ortho del visor
              </label>
            )}
          </div>

          {sheets.length ? (
            <SheetPreview sheets={sheets} onPdf={downloadPdf} />
          ) : (
            <p className="text-[11px] text-amber-300">No queda nada para dibujar: elegí al menos una vista o corregí el corte.</p>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={downloadPdf}
              disabled={!sheets.length}
              className="flex-1 h-10 rounded bg-[#0696d7] hover:bg-[#0582ba] text-white font-extrabold text-xs disabled:opacity-50"
            >
              Descargar PDF
            </button>
            <button
              type="button"
              onClick={downloadDxf}
              disabled={!sheets.length}
              className="h-10 px-3 rounded bg-amber-600/25 border border-amber-500/60 text-amber-200 font-bold text-[11px] hover:bg-amber-600/35 disabled:opacity-50"
            >
              Descargar DXF
            </button>
            <button
              type="button"
              onClick={share}
              disabled={!sheets.length}
              className="h-10 px-3 rounded bg-[#181a20] border border-[#434959] text-slate-200 font-bold text-[11px] disabled:opacity-50"
            >
              Compartir
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
