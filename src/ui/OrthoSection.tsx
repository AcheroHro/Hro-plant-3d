import React, { useMemo, useState } from 'react';
import { buildOrthoSheets, OrthoView } from '../core/drawings/orthoSheet';
import { sheetsToPdf } from '../core/drawings/pdfWriter';
import { useEquipmentStore } from '../store/useEquipmentStore';
import { isolatedIds, usePipingStore } from '../store/usePipingStore';
import { downloadBytes, shareBytes } from '../utils/fileDownloader';
import type { Saved } from './DrawingsSection';
import { SheetPreview } from './SheetPreview';

const VIEWS: { id: OrthoView; label: string; cut: string; hint: string }[] = [
  { id: 'PLANTA', label: 'Planta', cut: 'Cortar a EL', hint: 'Se ve lo que está debajo de ese nivel' },
  { id: 'ALZADO', label: 'Alzado', cut: 'Cortar en N', hint: 'Desde el Sur: se ve lo que está al Norte' },
  { id: 'PERFIL', label: 'Perfil', cut: 'Cortar en E', hint: 'Desde el Oeste: se ve lo que está al Este' }
];

const number = (s: string): number | undefined => {
  const n = Number(s.replace(',', '.'));
  return s.trim() && Number.isFinite(n) ? n : undefined;
};

/** Planta, alzado y perfil a escala, con cortes y equipos */
export const OrthoSection: React.FC<{ saved: Saved; fileBase: string }> = ({ saved, fileBase }) => {
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const isolation = usePipingStore((s) => s.isolation);
  const hiddenLines = usePipingStore((s) => s.hiddenLines);
  const sectionBox = usePipingStore((s) => s.sectionBox);
  const equipment = useEquipmentStore((s) => s.items);
  const [open, setOpen] = useState(false);
  const [views, setViews] = useState<OrthoView[]>(['PLANTA', 'ALZADO', 'PERFIL']);
  const [separate, setSeparate] = useState(false);
  const [useBox, setUseBox] = useState(true);
  const [cuts, setCuts] = useState<Record<OrthoView, string>>({ PLANTA: '', ALZADO: '', PERFIL: '' });

  const ids = useMemo(
    () => isolatedIds(graph, isolation, hiddenLines),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, version, isolation, hiddenLines]
  );
  const sheets = useMemo(
    () =>
      open
        ? buildOrthoSheets(graph, {
            ...saved,
            ids,
            equipment,
            views,
            separate,
            box: useBox ? sectionBox : null,
            cuts: { PLANTA: number(cuts.PLANTA), ALZADO: number(cuts.ALZADO), PERFIL: number(cuts.PERFIL) }
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, graph, version, saved, ids, equipment, views, separate, useBox, sectionBox, cuts]
  );

  const title = `VISTAS_${fileBase}`;
  const fileName = `${title.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
  const pdf = () => sheetsToPdf(sheets, { title, author: saved.drawnBy || 'Achero Plant 3D' });
  const download = () => {
    downloadBytes(fileName, pdf(), 'application/pdf');
    usePipingStore.setState({ statusMessage: `Planos de vistas exportados: ${fileName}.` });
  };
  const share = async () => {
    if (!(await shareBytes(fileName, pdf(), 'application/pdf', title))) download();
  };

  return (
    <div className="bg-[#252830] border border-sky-600/60 rounded-lg p-4 shadow-sm">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="w-full flex items-center justify-between text-left">
        <span className="font-bold text-slate-100">Planta, alzado y perfil a escala (PDF)</span>
        <span className="text-[11px] font-bold text-sky-300">{open ? 'Cerrar' : 'Abrir'}</span>
      </button>
      <p className="text-[11px] text-slate-400 leading-relaxed mt-1">
        Vistas acotadas a escala normalizada, con niveles, equipos y cortes. Salen las líneas que estén visibles en el modelo.
      </p>
      {open && (
        <div className="mt-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-2">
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
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 mb-3 text-[11px] text-slate-300">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={separate} onChange={(e) => setSeparate(e.target.checked)} className="accent-[#0696d7]" />
              Una hoja por vista (más grande)
            </label>
            {sectionBox && (
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={useBox} onChange={(e) => setUseBox(e.target.checked)} className="accent-[#0696d7]" />
                Recortar con la caja de corte del visor
              </label>
            )}
          </div>
          {sheets.length ? (
            <SheetPreview sheets={sheets} onPdf={download} />
          ) : (
            <p className="text-[11px] text-amber-300 mb-3">No queda nada para dibujar: elegí al menos una vista o corregí el corte.</p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={download}
              disabled={!sheets.length}
              className="flex-1 h-10 rounded bg-[#0696d7] hover:bg-[#0582ba] text-white font-extrabold text-xs disabled:opacity-50"
            >
              Descargar PDF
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
