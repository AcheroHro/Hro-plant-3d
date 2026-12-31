import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layers, LayoutGrid, Ruler, Scissors, Search, Trash2 } from 'lucide-react';
import {
  buildOrthoSheets,
  computeAutoDetailBox,
  ORTHO_TABLES,
  OrthoDocKind,
  OrthoPipeStyle,
  OrthoView
} from '../core/drawings/orthoSheet';
import type { ClipBox } from '../core/drawings/orthoSolids';
import { sheetsToPdf } from '../core/drawings/pdfWriter';
import { sheetsToDxfBytes } from '../core/drawings/dxfWriter';
import { PaperSize, Sheet } from '../core/drawings/sheet';
import { MOCKUP_BATEAS, MOCKUP_CLASSES, MOCKUP_SIDES, mockupItems, sidesWithPiping } from '../core/drawings/mockup';
import { useMockupStore } from '../store/useMockupStore';
import { useEquipmentStore } from '../store/useEquipmentStore';
import { useStructureStore } from '../store/useStructureStore';
import { useOrthoViewsStore, SavedOrthoView } from '../store/useOrthoViewsStore';
import { isolatedIds, usePipingStore } from '../store/usePipingStore';
import { downloadBytes, shareBytes } from '../utils/fileDownloader';
import { vibrate } from './useIsPhone';
import type { Saved } from './DrawingsSection';
import { SheetPreview } from './SheetPreview';
import { useOrthoDimTool } from './OrthoDimTool';

const DOC_KINDS: { id: OrthoDocKind; label: string; hint: string; Icon: React.FC<{ size?: number; className?: string }> }[] = [
  { id: 'ga', label: 'Disposición General', hint: 'Planta + Alzado + Perfil + 3D', Icon: LayoutGrid },
  { id: 'plan', label: 'Planta', hint: 'Vista superior a escala', Icon: Layers },
  { id: 'section', label: 'Cortes y Elevaciones', hint: 'Secciones con rayado', Icon: Scissors },
  { id: 'detail', label: 'Detalles (D1)', hint: 'Vista base + zoom D1', Icon: Search }
];

const VIEWS: { id: OrthoView; label: string; cut: string; axisIdx: 0 | 1 | 2; hint: string }[] = [
  { id: 'PLANTA', label: 'Planta', cut: 'Corte EL', axisIdx: 2, hint: 'Se ve lo que está debajo de ese nivel' },
  { id: 'ALZADO', label: 'Alzado', cut: 'Corte N', axisIdx: 1, hint: 'Desde el Sur: se ve lo que está al Norte' },
  { id: 'PERFIL', label: 'Perfil', cut: 'Corte E', axisIdx: 0, hint: 'Desde el Oeste: se ve lo que está al Este' }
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

const PAPER_SIZES: PaperSize[] = ['A4', 'A3', 'A2', 'A1'];
const DETAIL_ZOOMS = [2, 3, 4];

const roundStep = (v: number) => Math.round(v / 50) * 50;

export interface OrthoSectionProps {
  saved: Saved;
  onChangeSaved?: (next: Saved) => void;
  fileBase: string;
  /** Cuando es true se renderiza abierto y sin acordeón (pestaña principal de Planos 2D en Paper Space) */
  embedded?: boolean;
}

/** Planos ortogonales 2D estilo AutoCAD Plant 3D en Espacio Papel (Paper Space) */
export const OrthoSection: React.FC<OrthoSectionProps> = ({
  saved,
  onChangeSaved,
  fileBase,
  embedded = false
}) => {
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const isolation = usePipingStore((s) => s.isolation);
  const hiddenLines = usePipingStore((s) => s.hiddenLines);
  const sectionBox = usePipingStore((s) => s.sectionBox);
  const selectedComponentId = usePipingStore((s) => s.selectedComponentId);
  const equipment = useEquipmentStore((s) => s.items);
  const selectedEquipmentId = useEquipmentStore((s) => s.selectedEquipmentId);
  const structures = useStructureStore((s) => s.items);
  const selectedStructureId = useStructureStore((s) => s.selectedStructureId);
  const savedViews = useOrthoViewsStore((s) => s.items);
  const activePresetId = useOrthoViewsStore((s) => s.activePresetId);
  const dims = useOrthoViewsStore((s) => s.dims);
  const setDims = useOrthoViewsStore((s) => s.setDims);

  const mockup = useMockupStore((s) => s.mockup);
  const mockupFile = useMockupStore((s) => s.record);
  const mockupInput = useRef<HTMLInputElement>(null);
  const [mockupNote, setMockupNote] = useState('');
  const mockupOff = mockupFile?.off;
  const reference = useMemo(() => (mockup && mockupOff ? mockupItems(mockup, mockupOff) : undefined), [mockup, mockupOff]);

  const [open, setOpen] = useState(embedded);
  const [docKind, setDocKind] = useState<OrthoDocKind>('ga');
  const [views, setViews] = useState<OrthoView[]>(['PLANTA', 'ALZADO', 'PERFIL']);
  const [separate, setSeparate] = useState(false);
  const [useBox, setUseBox] = useState(true);
  const [pipeStyle, setPipeStyle] = useState<OrthoPipeStyle>('double');
  const [showBop, setShowBop] = useState(false);
  const [showLineLabels, setShowLineLabels] = useState(true);
  const [openSignal, setOpenSignal] = useState(0);
  const [showGrid, setShowGrid] = useState(true);
  const [showIsoViewport, setShowIsoViewport] = useState(true);
  const [fixedScale, setFixedScale] = useState<number | null>(null);
  const [drawingNumber, setDrawingNumber] = useState('');
  const [viewNameInput, setViewNameInput] = useState('');
  const [cuts, setCuts] = useState<Partial<Record<OrthoView, number>>>({});
  const [detailView, setDetailView] = useState<OrthoView>('PLANTA');
  const [detailFocus, setDetailFocus] = useState<'auto' | 'selection' | 'box'>('auto');
  const [detailZoom, setDetailZoom] = useState<number>(3);

  const isExpanded = embedded || open;
  const activePreset = activePresetId ? savedViews.find((v) => v.id === activePresetId) : undefined;

  const ids = useMemo(
    () => isolatedIds(graph, isolation, hiddenLines),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, version, isolation, hiddenLines]
  );

  // Límites reales del modelo para calcular cortes táctiles (1/3, centro, 2/3)
  const modelBounds = useMemo(() => {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const push = (x: number, y: number, z: number) => {
      if (x < min[0]) min[0] = x;
      if (y < min[1]) min[1] = y;
      if (z < min[2]) min[2] = z;
      if (x > max[0]) max[0] = x;
      if (y > max[1]) max[1] = y;
      if (z > max[2]) max[2] = z;
    };
    for (const c of graph.components.values()) {
      for (const p of c.ports) push(p.position.x, p.position.y, p.position.z);
    }
    for (const eq of equipment) {
      if (!eq.visible) continue;
      push(eq.position[0], eq.position[1], eq.position[2]);
      push(eq.position[0], eq.position[1], eq.position[2] + eq.elevationMm + eq.lengthMm);
    }
    for (const st of structures) {
      if (!st.visible) continue;
      push(st.position[0], st.position[1], st.position[2]);
    }
    if (!Number.isFinite(min[0])) return null;
    return { min, max };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, version, equipment, structures]);

  // Región de detalle ampliado para docKind === 'detail'
  const detailBox = useMemo<ClipBox | null>(() => {
    if (docKind !== 'detail') return null;
    if (detailFocus === 'box' && sectionBox) return sectionBox;
    if (detailFocus === 'selection') {
      const pad = 750;
      if (selectedComponentId) {
        const comp = graph.components.get(selectedComponentId);
        const pts = comp ? (comp.ports.length ? comp.ports.map((p) => p.position) : comp.centerline) : [];
        if (pts.length) {
          return {
            min: [
              Math.min(...pts.map((p) => p.x)) - pad,
              Math.min(...pts.map((p) => p.y)) - pad,
              Math.min(...pts.map((p) => p.z)) - pad
            ],
            max: [
              Math.max(...pts.map((p) => p.x)) + pad,
              Math.max(...pts.map((p) => p.y)) + pad,
              Math.max(...pts.map((p) => p.z)) + pad
            ]
          };
        }
      }
      const eq = selectedEquipmentId ? equipment.find((e) => e.id === selectedEquipmentId) : null;
      if (eq) {
        const r = Math.max(eq.diameterMm / 2, eq.lengthMm / 2, 500) + 500;
        return {
          min: [eq.position[0] - r, eq.position[1] - r, eq.position[2] - 300],
          max: [eq.position[0] + r, eq.position[1] + r, eq.position[2] + eq.elevationMm + eq.lengthMm + 300]
        };
      }
      const st = selectedStructureId ? structures.find((s) => s.id === selectedStructureId) : null;
      if (st) {
        return {
          min: [st.position[0] - 900, st.position[1] - 900, st.position[2] - 400],
          max: [st.position[0] + 900, st.position[1] + 900, st.position[2] + 1500]
        };
      }
    }
    return computeAutoDetailBox(graph, equipment, structures, ids);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKind, detailFocus, sectionBox, selectedComponentId, selectedEquipmentId, selectedStructureId, graph, version, equipment, structures, ids]);

  // Tocando varias cotas seguidas, la lámina se arma una sola vez, al parar
  const [drawnDims, setDrawnDims] = useState(dims);
  useEffect(() => {
    const timer = setTimeout(() => setDrawnDims(dims), 700);
    return () => clearTimeout(timer);
  }, [dims]);

  const drawSheets = useCallback(
    (): Sheet[] =>
      isExpanded
        ? buildOrthoSheets(graph, {
            ...saved,
            docKind,
            drawingNumber: drawingNumber.trim() || undefined,
            ids,
            equipment,
            structures,
            reference,
            views,
            separate: docKind === 'detail' ? false : separate,
            box: useBox ? sectionBox : null,
            cuts,
            pipeStyle,
            dims: drawnDims,
            showLineLabels,
            showBop,
            showGrid,
            showIsoViewport,
            showBom: true,
            separateTables: saved.orthoSeparateTables,
            hiddenTables: saved.orthoHiddenTables,
            fixedScale,
            viewName: activePreset?.name,
            detailBox,
            detailView,
            detailZoom
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      isExpanded,
      graph,
      version,
      saved,
      docKind,
      drawingNumber,
      ids,
      equipment,
      structures,
      reference,
      views,
      separate,
      useBox,
      sectionBox,
      cuts,
      pipeStyle,
      drawnDims,
      showLineLabels,
      showBop,
      showGrid,
      showIsoViewport,
      fixedScale,
      activePreset?.name,
      detailBox,
      detailView,
      detailZoom
    ]
  );

  // La lámina se arma después de pintar el panel: con una planta entera tarda segundos y, si no,
  // el toque que abre "Planos" parece no haber hecho nada
  const [drawn, setDrawn] = useState<{ from: () => Sheet[]; sheets: Sheet[] } | null>(null);
  const drawing = isExpanded && (drawn?.from !== drawSheets || dims !== drawnDims);
  const dimTool = useOrthoDimTool(dims, setDims, drawing, activePresetId);
  useEffect(() => {
    if (!isExpanded) return;
    const timer = setTimeout(() => {
      try {
        setDrawn({ from: drawSheets, sheets: drawSheets() });
      } catch (error) {
        // Fuera del dibujado de React el error se perdería y quedaría "Armando…" para siempre
        setDrawn(() => {
          throw error;
        });
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [isExpanded, drawSheets]);
  const sheets = useMemo(() => (isExpanded ? (drawn?.sheets ?? []) : []), [isExpanded, drawn]);

  const prefix = docKind === 'plan' ? 'PLANTA' : docKind === 'section' ? 'CORTE' : docKind === 'detail' ? 'DETALLE' : 'ORTO';
  const title = `${prefix}_${fileBase}`;
  const safeBase = title.replace(/[^a-zA-Z0-9_-]/g, '_');
  const pdfFileName = `${safeBase}.pdf`;
  const dxfFileName = `${safeBase}.dxf`;

  const sheetNames = useMemo(() => sheets.map((s) => s.name), [sheets]);
  const sheetAt = useCallback((i: number) => sheets[i], [sheets]);
  const pdf = () => sheetsToPdf(sheets, { title, author: saved.drawnBy || 'Achero Plant 3D' });
  const downloadPdf = () => {
    downloadBytes(pdfFileName, pdf(), 'application/pdf');
    usePipingStore.setState({ statusMessage: `Plano 2D PDF exportado: ${pdfFileName} (${sheets.length} lámina${sheets.length === 1 ? '' : 's'}).` });
  };
  const downloadDxf = () => {
    downloadBytes(dxfFileName, sheetsToDxfBytes(sheets), 'application/dxf');
    usePipingStore.setState({
      statusMessage: `Plano 2D AutoCAD DXF exportado: ${dxfFileName} (${sheets.length} lámina${sheets.length === 1 ? '' : 's'}, líneas ocultas recortadas).`
    });
  };
  const stillDrawing = () => usePipingStore.setState({ statusMessage: 'Esperá a que termine de armarse la lámina.' });
  const share = async () => {
    if (!(await shareBytes(pdfFileName, pdf(), 'application/pdf', title))) downloadPdf();
  };

  const applyDocKind = (next: OrthoDocKind) => {
    vibrate(8);
    setDocKind(next);
    useOrthoViewsStore.getState().setActivePresetId(null);
    if (next === 'ga') {
      setViews(['PLANTA', 'ALZADO', 'PERFIL']);
      setSeparate(false);
    } else if (next === 'plan') {
      setViews(['PLANTA']);
      setSeparate(false);
    } else if (next === 'section') {
      setViews(['ALZADO', 'PLANTA']);
      setSeparate(false);
    }
  };

  const handleSaveView = () => {
    vibrate(10);
    const created = useOrthoViewsStore.getState().saveOrthoView({
      name: viewNameInput.trim() || `${DOC_KINDS.find((k) => k.id === docKind)?.label ?? 'Vista'} ${savedViews.length + 1}`,
      views: views.length ? views : ['PLANTA', 'ALZADO', 'PERFIL'],
      separate,
      box: useBox && sectionBox ? { min: [...sectionBox.min], max: [...sectionBox.max] } : null,
      cuts: { ...cuts },
      pipeStyle,
      showBop,
      dims,
      showLineLabels,
      fixedScale,
      docKind,
      paper: saved.paper,
      showGrid,
      hiddenTables: [...saved.orthoHiddenTables],
      detailZoom,
      drawingNumber: drawingNumber.trim() || undefined
    });
    setViewNameInput('');
    usePipingStore.setState({ statusMessage: `Vista ortogonal guardada: ${created.name}.` });
  };

  const handleLoadView = (preset: SavedOrthoView) => {
    vibrate(8);
    if (preset.docKind) setDocKind(preset.docKind);
    setViews(preset.views.length ? [...preset.views] : ['PLANTA', 'ALZADO', 'PERFIL']);
    setSeparate(preset.separate);
    setCuts({ ...preset.cuts });
    setPipeStyle(preset.pipeStyle);
    setShowBop(preset.showBop);
    setShowLineLabels(preset.showLineLabels ?? true);
    if (preset.showGrid !== undefined) setShowGrid(preset.showGrid);
    if (preset.detailZoom !== undefined) setDetailZoom(preset.detailZoom);
    if (preset.drawingNumber !== undefined) setDrawingNumber(preset.drawingNumber);
    setFixedScale(preset.fixedScale);
    const others = saved.orthoHiddenTables.filter((t) => t !== 'materials');
    const tables = preset.hiddenTables ?? (preset.showBom === undefined ? saved.orthoHiddenTables : preset.showBom ? others : [...others, 'materials' as const]);
    onChangeSaved?.({ ...saved, paper: preset.paper ?? saved.paper, orthoHiddenTables: tables });
    useOrthoViewsStore.getState().setActivePresetId(preset.id);
    if (preset.box) {
      setUseBox(true);
      usePipingStore.getState().setSectionBox(preset.box, preset.name);
    } else {
      setUseBox(false);
    }
  };

  const loadMockup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const loaded = useMockupStore.getState().setFile(file.name, text, (m) => {
        const near = sidesWithPiping(m, graph);
        return near.length ? MOCKUP_SIDES.map((s) => s.id).filter((s) => !near.includes(s)) : [];
      });
      setMockupNote(
        sidesWithPiping(loaded, graph).length
          ? ''
          : 'La cañería de este proyecto no está en coordenadas de planta, así que los equipos van a salir lejos. Usá los PCF que baja la maqueta con la opción “De planta”.'
      );
    } catch (err) {
      setMockupNote(err instanceof Error ? err.message : 'No se pudo leer el archivo.');
    }
  };

  const chip = (active: boolean) =>
    `min-h-[36px] px-2.5 rounded border text-[11px] font-bold transition-colors ${
      active ? 'bg-[#0696d7] border-[#7dd3fc] text-white' : 'bg-[#232832] border-[#3d4657] text-slate-300 hover:border-slate-500'
    }`;

  const body = (
    <div className="space-y-3">
      {/* 1. Plantilla de Plano Ortogonal 2D (AutoCAD Plant 3D) */}
      <div className="rounded-lg border border-[#343b48] bg-[#1c2028] p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
            Tipo de plano ortogonal (Paper Space)
          </span>
          <span className="text-[10px] font-mono text-emerald-300">
            {drawing ? 'Armando…' : `${sheets.length} lámina${sheets.length === 1 ? '' : 's'}`}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          {DOC_KINDS.map(({ id, label, hint, Icon }) => {
            const active = docKind === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => applyDocKind(id)}
                className={`min-h-[54px] px-2 py-1.5 rounded-lg border text-left flex flex-col justify-between transition-all ${
                  active
                    ? 'bg-[#0b3550] border-[#38bdf8] text-white shadow'
                    : 'bg-[#232832] border-[#3a4252] text-slate-300 hover:border-slate-500'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <Icon size={14} className={active ? 'text-[#7dd3fc] shrink-0' : 'text-slate-400 shrink-0'} />
                  <span className="text-[11px] font-bold leading-tight">{label}</span>
                </div>
                <span className="text-[9px] text-slate-400 leading-tight mt-0.5">{hint}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Vista previa interactiva de Espacio Papel */}
      {sheets.length ? (
        <SheetPreview names={sheetNames} sheet={sheetAt} onPdf={drawing ? stillDrawing : downloadPdf} onDxf={drawing ? stillDrawing : downloadDxf} tool={dimTool} openSignal={openSignal} />
      ) : drawing ? (
        <div role="status" className="rounded-lg border border-[#343b48] bg-[#12161f] p-6 text-center text-xs text-slate-300">
          Armando la lámina…
        </div>
      ) : (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-center text-xs text-amber-200">
          No queda geometría visible para dibujar: elegí al menos una vista o quitá el recorte de corte.
        </div>
      )}

      {/* Cotas: el plano sale limpio y se elige cuáles mostrar */}
      {sheets.length > 0 && (
        <div className="rounded-lg border border-sky-500/40 bg-[#1c2028] p-2.5 flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              dimTool.start();
              setOpenSignal((n) => n + 1);
            }}
            className="h-11 px-3.5 rounded-lg bg-[#0b3550] border border-[#38bdf8] text-white font-extrabold text-xs flex items-center gap-1.5 shrink-0"
          >
            <Ruler size={14} />
            Elegir cotas
          </button>
          <span className="text-[11px] text-slate-300 leading-snug">
            {dims === 'all' ? 'Salen todas las cotas.' : dims.length ? `${dims.length} elegida${dims.length === 1 ? '' : 's'}.` : 'El plano sale sin cotas.'}{' '}
            {activePreset ? `Se guardan en la vista “${activePreset.name}”.` : dims.length ? 'Guardá la vista para no perderlas.' : ''}
          </span>
        </div>
      )}

      {/* 3. Acciones principales de exportación */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={downloadPdf}
          disabled={drawing || !sheets.length}
          className="flex-1 min-w-[160px] h-11 rounded-lg bg-[#0696d7] hover:bg-[#0582ba] text-white font-extrabold text-xs disabled:opacity-50 shadow"
        >
          ⬇ DESCARGAR PDF (PAPER SPACE)
        </button>
        <button
          type="button"
          onClick={downloadDxf}
          disabled={drawing || !sheets.length}
          className="flex-1 min-w-[150px] h-11 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs disabled:opacity-50 shadow"
        >
          ⬇ DESCARGAR .DXF (AUTOCAD)
        </button>
        <button
          type="button"
          onClick={share}
          disabled={drawing || !sheets.length}
          className="h-11 px-3.5 rounded-lg bg-[#181a20] border border-[#434959] text-slate-200 font-bold text-xs disabled:opacity-50"
        >
          Compartir
        </button>
      </div>

      {/* 4. Cajetín, formato de lámina y estilo */}
      <div className="rounded-lg border border-[#343b48] bg-[#1c2028] p-2.5 space-y-2">
        <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
          Cajetín y lámina (Espacio Papel)
        </span>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <label className="flex flex-col gap-0.5">
            <span className="text-[9px] uppercase font-bold text-slate-400">Proyecto</span>
            <input
              value={saved.project}
              placeholder="Obra / cliente"
              onChange={(e) => onChangeSaved?.({ ...saved, project: e.target.value })}
              disabled={!onChangeSaved}
              className="h-9 px-2 bg-[#232832] border border-[#434959] rounded text-[11px] text-slate-100 outline-none focus:border-[#0696d7] disabled:opacity-60"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-[9px] uppercase font-bold text-slate-400">N° de Plano</span>
            <input
              value={drawingNumber}
              placeholder={`ORT-${docKind.toUpperCase()}-001`}
              onChange={(e) => setDrawingNumber(e.target.value.toUpperCase())}
              className="h-9 px-2 bg-[#232832] border border-[#434959] rounded text-[11px] font-mono text-sky-300 outline-none focus:border-[#0696d7]"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-[9px] uppercase font-bold text-slate-400">Dibujó</span>
            <input
              value={saved.drawnBy}
              placeholder="Nombre"
              onChange={(e) => onChangeSaved?.({ ...saved, drawnBy: e.target.value })}
              disabled={!onChangeSaved}
              className="h-9 px-2 bg-[#232832] border border-[#434959] rounded text-[11px] text-slate-100 outline-none focus:border-[#0696d7] disabled:opacity-60"
            />
          </label>
          <label className="flex flex-col gap-0.5">
            <span className="text-[9px] uppercase font-bold text-slate-400">Revisión</span>
            <input
              value={saved.revision}
              placeholder="0"
              onChange={(e) => onChangeSaved?.({ ...saved, revision: e.target.value })}
              disabled={!onChangeSaved}
              className="h-9 px-2 bg-[#232832] border border-[#434959] rounded text-[11px] font-mono text-slate-100 outline-none focus:border-[#0696d7] disabled:opacity-60"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <span className="block text-[9px] uppercase font-bold text-slate-400 mb-1">Formato ISO</span>
            <div className="grid grid-cols-4 gap-1">
              {PAPER_SIZES.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={!onChangeSaved}
                  onClick={() => {
                    vibrate(6);
                    onChangeSaved?.({ ...saved, paper: p });
                  }}
                  className={chip(saved.paper === p)}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="block text-[9px] uppercase font-bold text-slate-400 mb-1">Estilo de impresión</span>
            <div className="grid grid-cols-2 gap-1">
              {([
                ['plant3d', 'Plant 3D Color'],
                ['mono', 'B/N Taller']
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  disabled={!onChangeSaved}
                  onClick={() => {
                    vibrate(6);
                    onChangeSaved?.({ ...saved, theme: id });
                  }}
                  className={chip(saved.theme === id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 5. Escala y representación de cañería */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="rounded-lg border border-[#343b48] bg-[#1c2028] p-2.5">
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
                className={chip(pipeStyle === ps.id)}
              >
                {ps.label}
              </button>
            ))}
          </div>
        </div>
        <div className="rounded-lg border border-[#343b48] bg-[#1c2028] p-2.5">
          <span className="block text-[10px] font-bold uppercase text-slate-400 mb-1.5">Escala normalizada</span>
          <div className="grid grid-cols-4 gap-1">
            {SCALE_PRESETS.map((sc) => (
              <button
                key={sc.label}
                type="button"
                onClick={() => {
                  vibrate(6);
                  setFixedScale(sc.value);
                }}
                className={`${chip(fixedScale === sc.value)} !px-1 font-mono !text-[10px]`}
              >
                {sc.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 6. Configuración específica de Detalles Ampliados (D1) o Vistas y Cortes táctiles */}
      {docKind === 'detail' ? (
        <div className="rounded-lg border border-sky-500/40 bg-[#1c2028] p-2.5 space-y-2">
          <span className="block text-[10px] font-bold uppercase text-sky-300">Configuración de ventana Detalle D1</span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <span className="block text-[9px] uppercase font-bold text-slate-400 mb-1">Vista base</span>
              <div className="grid grid-cols-2 gap-1">
                {(['PLANTA', 'ALZADO'] as const).map((v) => (
                  <button key={v} type="button" onClick={() => setDetailView(v)} className={chip(detailView === v)}>
                    {v === 'PLANTA' ? 'Planta' : 'Alzado'}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="block text-[9px] uppercase font-bold text-slate-400 mb-1">Foco del detalle</span>
              <div className="grid grid-cols-3 gap-1">
                {([
                  ['auto', 'Auto'],
                  ['selection', 'Selecc.'],
                  ['box', 'Cubo']
                ] as const).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    disabled={id === 'box' && !sectionBox}
                    onClick={() => setDetailFocus(id)}
                    className={`${chip(detailFocus === id)} !px-1 !text-[10px] disabled:opacity-40`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="block text-[9px] uppercase font-bold text-slate-400 mb-1">Ampliación</span>
              <div className="grid grid-cols-3 gap-1">
                {DETAIL_ZOOMS.map((z) => (
                  <button key={z} type="button" onClick={() => setDetailZoom(z)} className={`${chip(detailZoom === z)} font-mono`}>
                    {z}×
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {VIEWS.map((v) => {
            const on = views.includes(v.id);
            const cur = cuts[v.id];
            const lo = modelBounds ? modelBounds.min[v.axisIdx] : 0;
            const hi = modelBounds ? modelBounds.max[v.axisIdx] : 3000;
            const span = Math.max(500, hi - lo);
            const p1 = roundStep(lo + span * 0.33);
            const p2 = roundStep(lo + span * 0.5);
            const p3 = roundStep(lo + span * 0.67);
            const setCut = (val: number | undefined) => {
              vibrate(6);
              setCuts((prev) => {
                const next = { ...prev };
                if (val === undefined) delete next[v.id];
                else next[v.id] = Math.round(val);
                return next;
              });
            };
            return (
              <div
                key={v.id}
                className={`rounded-lg border p-2.5 space-y-2 ${on ? 'border-sky-600/50 bg-[#1c2028]' : 'border-[#343b48] bg-[#1c2028]/50 opacity-75'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => {
                        vibrate(6);
                        setViews(on ? views.filter((x) => x !== v.id) : [...views, v.id]);
                      }}
                      className="w-4 h-4 accent-[#0696d7]"
                    />
                    {v.label}
                  </label>
                  <span className="text-[10px] font-mono text-sky-300" title={v.hint}>
                    {cur !== undefined ? `${v.cut}: ${cur} mm` : 'Sin corte'}
                  </span>
                </div>
                {on && (
                  <>
                    <div className="grid grid-cols-4 gap-1">
                      <button type="button" onClick={() => setCut(undefined)} className={`min-h-[32px] rounded border text-[9px] font-bold ${cur === undefined ? 'bg-sky-600/40 border-sky-400 text-white' : 'bg-[#232832] border-[#3d4657] text-slate-300'}`}>
                        Todo
                      </button>
                      <button type="button" onClick={() => setCut(p1)} className="min-h-[32px] rounded border bg-[#232832] border-[#3d4657] text-[9px] font-mono text-slate-200">
                        1/3
                      </button>
                      <button type="button" onClick={() => setCut(p2)} className="min-h-[32px] rounded border bg-[#232832] border-[#3d4657] text-[9px] font-mono text-slate-200">
                        Centro
                      </button>
                      <button type="button" onClick={() => setCut(p3)} className="min-h-[32px] rounded border bg-[#232832] border-[#3d4657] text-[9px] font-mono text-slate-200">
                        2/3
                      </button>
                    </div>
                    {cur !== undefined && (
                      <div className="grid grid-cols-4 gap-1">
                        {[-500, -100, 100, 500].map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => setCut(cur + d)}
                            className="min-h-[32px] rounded border bg-[#262c38] border-[#434e63] text-[9px] font-mono font-bold text-slate-200 active:scale-95"
                          >
                            {d > 0 ? `+${d}` : d}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 7. Capas y elementos de lámina */}
      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => setShowGrid((x) => !x)} className={chip(showGrid)}>
          Ejes y grilla
        </button>
        <button type="button" onClick={() => setShowLineLabels((x) => !x)} className={chip(showLineLabels)}>
          Nombres de línea
        </button>
        <button type="button" onClick={() => setShowBop((x) => !x)} className={chip(showBop)}>
          Cotas BOP EL.
        </button>
        {docKind === 'ga' && (
          <button type="button" onClick={() => setShowIsoViewport((x) => !x)} className={chip(showIsoViewport)}>
            Vista 3D en lámina
          </button>
        )}
        {docKind !== 'detail' && (
          <button type="button" onClick={() => setSeparate((x) => !x)} className={chip(separate)}>
            1 hoja por vista
          </button>
        )}
        {sectionBox && (
          <button type="button" onClick={() => setUseBox((x) => !x)} className={chip(useBox)}>
            Recortar Cubo Ortho
          </button>
        )}
      </div>

      {/* Equipos y estructura de la maqueta 3D */}
      <div className="rounded-lg border border-[#343b48] bg-[#1c2028] p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-bold uppercase text-slate-400">Equipos de la maqueta</span>
          {mockup && <span className="text-[10px] font-mono text-slate-400 truncate">{mockupFile?.name}</span>}
        </div>
        <input ref={mockupInput} type="file" accept=".json,application/json" onChange={loadMockup} className="hidden" />
        {mockup ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              {[...MOCKUP_CLASSES, ...(mockup.bateas.length ? [MOCKUP_BATEAS] : []), ...MOCKUP_SIDES].map(({ id, label }) => {
                const on = !mockupOff?.includes(id);
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      vibrate(6);
                      useMockupStore.getState().toggle(id);
                    }}
                    className={chip(on)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            {!mockup.bateas.length && (
              <p className="text-[11px] text-slate-300 leading-snug">Este archivo no trae las bateas. Si las querés en el plano, bajalo de nuevo de la maqueta.</p>
            )}
            <div className="flex gap-1.5">
              <button type="button" onClick={() => mockupInput.current?.click()} className={chip(false)}>
                Actualizar archivo
              </button>
              <button
                type="button"
                onClick={() => {
                  setMockupNote('');
                  useMockupStore.getState().remove();
                }}
                className={chip(false)}
              >
                Quitar
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-[11px] text-slate-300 leading-snug">
              Tanques, bombas, estructura y bateas, para que salgan en el plano junto con la cañería. En la maqueta: Material → PCF → Descargar equipos.
            </p>
            <button type="button" onClick={() => mockupInput.current?.click()} className={chip(false)}>
              Cargar archivo de equipos
            </button>
          </>
        )}
        {mockupNote && (
          <p role="alert" className="text-[11px] text-amber-300 leading-snug">
            {mockupNote}
          </p>
        )}
      </div>

      {/* Tablas de la lámina */}
      <div className="rounded-lg border border-[#343b48] bg-[#1c2028] p-2.5">
        <span className="block text-[10px] font-bold uppercase text-slate-400 mb-1.5">Tablas a incluir</span>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-slate-300">
          {ORTHO_TABLES.map(({ id, label }) => {
            const hidden = saved.orthoHiddenTables;
            return (
              <label key={id} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={!hidden.includes(id)}
                  disabled={!onChangeSaved}
                  onChange={(e) => onChangeSaved?.({ ...saved, orthoHiddenTables: e.target.checked ? hidden.filter((t) => t !== id) : [...hidden, id] })}
                  className="accent-[#0696d7]"
                />
                {label}
              </label>
            );
          })}
        </div>
        <label
          className="flex items-center gap-1.5 mt-2 text-[11px] text-slate-300"
          title="El dibujo queda a todo el ancho (hoja 1A) y las tablas en otra (1B). Sin marcar, eso pasa solo cuando las tablas no entran completas"
        >
          <input
            type="checkbox"
            checked={saved.orthoSeparateTables}
            disabled={!onChangeSaved || saved.orthoHiddenTables.length === ORTHO_TABLES.length}
            onChange={(e) => onChangeSaved?.({ ...saved, orthoSeparateTables: e.target.checked })}
            className="accent-[#0696d7]"
          />
          Tablas siempre en hoja aparte
        </label>
      </div>

      {/* 8. Vistas guardadas / Ortho Cube */}
      <div className="rounded-lg border border-[#343b48] bg-[#1c2028] p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">Vistas guardadas (Ortho Cube)</span>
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
    </div>
  );

  if (embedded) return body;

  return (
    <div className="bg-[#252830] border border-sky-600/60 rounded-lg p-4 shadow-sm">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="w-full flex items-center justify-between text-left">
        <span className="font-bold text-slate-100">Planos ortogonales 2D en Espacio Papel (PDF / DXF)</span>
        <span className="text-[11px] font-bold text-sky-300">{open ? 'Cerrar' : 'Abrir'}</span>
      </button>
      <p className="text-[11px] text-slate-400 leading-relaxed mt-1">
        Disposición General, Plantas, Cortes y Detalles (D1) con cajetín Plant 3D, ejes, vista 3D y DXF sin líneas ocultas.
      </p>
      {open && <div className="mt-3">{body}</div>}
    </div>
  );
};
