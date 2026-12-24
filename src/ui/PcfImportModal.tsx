import React, { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { FilePlus2, FolderPlus, GitCompareArrows, Layers, X } from 'lucide-react';
import { useProjectStore } from '../store/useProjectStore';
import { usePipingStore } from '../store/usePipingStore';

/**
 * Diálogo que se abre al elegir uno o varios archivos PCF: pregunta si integrarlos al proyecto
 * activo o crear un único proyecto nuevo con todos los archivos juntos.
 */
export const PcfImportModal: React.FC = () => {
  const pending = useProjectStore((s) => s.pendingPcfImport);
  const projectName = useProjectStore((s) => s.projectName);
  const cancel = useProjectStore((s) => s.cancelPendingPcfImport);
  const confirm = useProjectStore((s) => s.confirmPendingPcfImport);
  const compare = useProjectStore((s) => s.comparePendingPcf);
  const pieceCount = usePipingStore((s) => s.graph.components.size);
  usePipingStore((s) => s.version);

  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (pending) {
      setNewName(pending.suggestedName);
      setBusy(false);
    }
  }, [pending]);

  if (!pending) return null;

  const count = pending.files.length;
  const lineCount = pending.lines.reduce((n, l) => n + l.lineRefs.length, 0);
  const run = async (mode: 'new' | 'integrate') => {
    if (busy) return;
    setBusy(true);
    // Que se vea "Cargando" antes de ponerse a leer un archivo grande
    await new Promise((r) => setTimeout(r, 50));
    try {
      await confirm(mode, mode === 'new' ? newName : undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      label="Importar archivos PCF"
      closeOnBackdrop
      onClose={() => !busy && cancel()}
      className="z-[65] flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm"
    >
      <div className="w-full max-w-md bg-[#1b1f26] border border-[#3a4254] rounded-2xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden">
        <div className="px-4 py-3 bg-[#232832] border-b border-[#343b48] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Layers size={18} className="text-amber-300 shrink-0" />
            <div className="flex flex-col min-w-0">
              <h2 className="font-bold text-sm text-slate-100 leading-tight truncate">
                {count === 1 ? 'Cargar archivo PCF' : `Cargar ${count} archivos PCF juntos`}
              </h2>
              <span className="text-[11px] text-slate-400 leading-tight">
                {busy ? 'Cargando las piezas…' : `Elegí qué hacer con ${count === 1 ? 'el archivo' : 'los archivos'}`}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={cancel}
            disabled={busy}
            aria-label="Cancelar importación"
            className="w-9 h-9 rounded-lg bg-[#2f3542] border border-[#434959] text-slate-300 flex items-center justify-center active:scale-95 shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-3.5 space-y-3 overflow-y-auto" style={{ touchAction: 'pan-y' }}>
          {/* Lista de archivos/líneas seleccionados */}
          <div className="rounded-xl bg-[#12161d] border border-[#2c3340] p-2.5 max-h-36 overflow-y-auto space-y-1">
            {pending.lines.map((item, idx) => (
              <div key={`${item.fileName}-${idx}`} className="flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-200 font-medium truncate" title={item.fileName}>
                  {item.fileName}
                </span>
                <span
                  title={item.lineRefs.join(', ')}
                  className="text-[10px] font-mono font-bold text-sky-300 bg-[#0b3550]/60 border border-[#38bdf8]/40 rounded px-1.5 py-0.5 shrink-0 max-w-[48%] truncate"
                >
                  {item.lineRefs.length > 1 ? `${item.lineRefs.length} líneas` : item.lineRef}
                </span>
              </div>
            ))}
          </div>

          {/* Opción 1: Integrar al proyecto activo */}
          <button
            type="button"
            disabled={busy}
            onClick={() => void run('integrate')}
            className="w-full text-left rounded-xl p-3 bg-[#152a38]/80 border border-[#38bdf8]/60 hover:bg-[#193547] active:scale-[0.99] transition-all flex items-start gap-3 disabled:opacity-50"
          >
            <div className="w-10 h-10 rounded-lg bg-[#0696d7] text-white flex items-center justify-center shrink-0 mt-0.5">
              <FilePlus2 size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold text-slate-100 leading-snug">
                Integrar al proyecto activo
              </div>
              <div className="text-xs text-sky-200/90 font-semibold truncate">
                {projectName} · {pieceCount === 0 ? 'modelo vacío' : `${pieceCount} piezas actuales`}
              </div>
              <div className="text-[11px] text-slate-300 leading-snug mt-0.5">
                {count === 1
                  ? `Agrega ${lineCount === 1 ? 'esta línea' : `sus ${lineCount} líneas`} al modelo actual sin borrar lo que ya tenés. Podés deshacer en un toque.`
                  : `Suma los ${count} archivos al mismo modelo sin borrar lo existente y une bocas coincidentes.`}
              </div>
            </div>
          </button>

          {/* Comparar con lo que ya está en el modelo */}
          {pieceCount > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={compare}
              className="w-full text-left rounded-xl p-3 bg-violet-500/10 border border-violet-400/60 active:scale-[0.99] transition-all flex items-start gap-3 disabled:opacity-50"
            >
              <div className="w-10 h-10 rounded-lg bg-violet-500 text-white flex items-center justify-center shrink-0 mt-0.5">
                <GitCompareArrows size={20} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-slate-100 leading-snug">Comparar como revisión nueva</div>
                <div className="text-[11px] text-slate-300 leading-snug mt-0.5">
                  Muestra qué cambió respecto del modelo actual: piezas, materiales, cortes y spools. No modifica nada.
                </div>
              </div>
            </button>
          )}

          {/* Opción 2: Crear un único proyecto nuevo */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run('new');
            }}
            className="rounded-xl p-3 bg-[#232832] border border-[#3c4454] space-y-2.5"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-amber-500/20 border border-amber-400/60 text-amber-300 flex items-center justify-center shrink-0 mt-0.5">
                <FolderPlus size={20} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-slate-100 leading-snug">
                  Crear un proyecto nuevo
                </div>
                <div className="text-[11px] text-slate-400 leading-snug mt-0.5">
                  {count === 1
                    ? 'Abre este archivo como proyecto independiente con su línea base para comparar cambios.'
                    : `Junta los ${count} archivos dentro de un único proyecto nuevo, manteniendo cada línea separada.`}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Nombre del proyecto"
                aria-label="Nombre del proyecto nuevo"
                className="flex-1 min-w-0 h-11 px-3 rounded-lg bg-[#12161d] border border-[#3a4254] text-sm text-slate-100 outline-none focus:border-amber-400"
              />
              <button
                type="submit"
                disabled={busy}
                className="h-11 px-4 rounded-lg bg-amber-500 border border-amber-200 text-slate-950 font-black text-xs shrink-0 active:scale-95 disabled:opacity-50"
              >
                Crear
              </button>
            </div>
          </form>

          <button
            type="button"
            onClick={cancel}
            disabled={busy}
            className="w-full h-10 rounded-lg bg-[#161920] border border-[#343b48] text-slate-300 text-xs font-semibold active:bg-slate-800"
          >
            Cancelar
          </button>
        </div>
      </div>
    </Modal>
  );
};
