import React, { useMemo, useState } from 'react';
import * as THREE from 'three';
import { Modal } from './Modal';
import { buildXlsx, XLSX_MIME } from '../core/export/xlsx';
import { CHANGE_LABEL, diffStates, FieldChange } from '../core/field/changeLog';
import { CUT_STATE_LABEL, CutState, revisionSheets, SPOOL_STATE_LABEL, SpoolState, summarizeRevision } from '../core/revision/compareRevision';
import { pieceName } from '../core/pieceNames';
import { usePipingStore } from '../store/usePipingStore';
import { useProjectStore } from '../store/useProjectStore';
import { currentComparison, useRevisionStore } from '../store/useRevisionStore';
import { downloadBytes } from '../utils/fileDownloader';

const KIND_STYLE: Record<FieldChange['kind'], string> = {
  added: 'text-emerald-300 border-emerald-500/60 bg-emerald-500/10',
  deleted: 'text-rose-300 border-rose-500/60 bg-rose-500/10',
  moved: 'text-amber-300 border-amber-500/60 bg-amber-500/10',
  edited: 'text-sky-300 border-sky-500/60 bg-sky-500/10',
  fieldWeld: 'text-orange-300 border-orange-500/60 bg-orange-500/10'
};
const SPOOL_STYLE: Record<SpoolState, string> = {
  IGUAL: 'text-slate-400',
  CORRIDO: 'text-amber-300',
  MODIFICADO: 'text-sky-300',
  ANULADO: 'text-rose-300',
  NUEVO: 'text-emerald-300'
};
const CUT_STYLE: Record<CutState, string> = { NUEVO: 'text-emerald-300', ANULADO: 'text-rose-300', ACORTAR: 'text-amber-300', REHACER: 'text-sky-300' };

type Tab = 'CAMBIOS' | 'SPOOLS' | 'MATERIALES' | 'CORTES';
const mm = (v: number | null) => (v === null ? '—' : `${Math.round(v)} mm`);

/** Diferencias entre el modelo actual y una revisión nueva de sus PCF */
export const RevisionModal: React.FC = () => {
  const next = useRevisionStore((s) => s.next);
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const weldLog = useProjectStore((s) => s.weldLog);
  const baseline = useProjectStore((s) => s.baseline);
  const projectName = useProjectStore((s) => s.projectName);
  const createRevisionProject = useProjectStore((s) => s.createRevisionProject);
  const [tab, setTab] = useState<Tab>('CAMBIOS');
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const c = useMemo(() => currentComparison(), [next, graph, version, weldLog]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fieldChanges = useMemo(() => (baseline ? diffStates(baseline, graph.serialize()).length : 0), [baseline, graph, version]);
  if (!c) return null;

  const close = () => useRevisionStore.setState({ isOpen: false });
  const quit = () => useRevisionStore.getState().close();

  /** Lleva la cámara al lugar, en la vista donde la pieza existe */
  const show = (ids: string[], deleted = false) => {
    const pts: THREE.Vector3[] = [];
    for (const id of ids) {
      const comp = (deleted ? undefined : c.nextGraph.components.get(id)) ?? graph.components.get(id);
      for (const p of comp?.ports ?? []) pts.push(p.position.clone());
    }
    useRevisionStore.setState({ isOpen: false, painted: true, view: deleted ? 'before' : 'after' });
    if (pts.length) usePipingStore.getState().focusPoints(pts);
  };

  const affected = c.spools.filter((s) => s.weldsDone > 0 && (s.state === 'MODIFICADO' || s.state === 'ANULADO'));
  const equal = c.spools.filter((s) => s.state === 'IGUAL').length;
  const tabs: [Tab, string][] = [
    ['CAMBIOS', `Cambios (${c.changes.length})`],
    ['SPOOLS', `Spools (${c.spools.length - equal})`],
    ['MATERIALES', `Materiales (${c.materials.length})`],
    ['CORTES', `Cortes (${c.cuts.length})`]
  ];
  const empty = (text: string) => <p className="py-6 text-center text-xs text-slate-400">{text}</p>;
  const row = 'w-full px-3 py-2 flex items-center justify-between gap-3 text-left text-[11px]';

  return (
    <Modal label="Comparar revisiones" onClose={close}>
      <div className="w-full max-w-2xl bg-[#1b1f26] border border-[#343b48] rounded-xl shadow-2xl flex flex-col max-h-[92vh] overflow-hidden">
        <div className="px-4 py-2.5 bg-[#232832] border-b border-[#343b48] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="font-bold text-sm text-slate-100">Comparar revisiones</div>
            <div className="text-[11px] text-slate-300">{summarizeRevision(c)}</div>
          </div>
          <button type="button" onClick={close} aria-label="Cerrar la lista" className="w-9 h-9 shrink-0 rounded bg-[#2f3542] border border-[#434959] text-slate-300 font-bold">
            ✕
          </button>
        </div>

        <div className="flex shrink-0 px-3 pt-2 bg-[#161920] border-b border-[#343b48] gap-1 overflow-x-auto">
          {tabs.map(([t, label]) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`shrink-0 px-3 py-2 text-xs font-bold rounded-t border-t border-x ${tab === t ? 'bg-[#1b1f26] text-violet-300 border-[#343b48]' : 'text-slate-400 border-transparent'}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs">
          {tab === 'CAMBIOS' && (
            <>
              <div className="rounded-lg border border-[#343b48] bg-[#12161d] px-3 py-2 space-y-1 text-[11px] text-slate-300">
                {c.lines.map((l) => (
                  <div key={l.line}>
                    <strong className="text-amber-300 font-mono">{l.line}</strong>
                    {l.revAfter !== undefined && ` · Rev. ${l.revBefore ?? '—'} → ${l.revAfter}`}
                    {l.current === null ? ' · línea nueva, no estaba en el modelo' : l.current !== l.line ? ` · se compara con ${l.current}` : ''}
                  </div>
                ))}
                {c.skipped.length > 0 && <div className="text-slate-400">No se comparan, porque no vinieron en el archivo: {c.skipped.join(', ')}</div>}
                {fieldChanges > 0 && (
                  <div className="text-orange-300">
                    El modelo actual tiene {fieldChanges === 1 ? '1 cambio hecho' : `${fieldChanges} cambios hechos`} en campo: también {fieldChanges === 1 ? 'aparece' : 'aparecen'} acá como diferencia.
                  </div>
                )}
              </div>
              {affected.length > 0 && (
                <p className="rounded-lg border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-rose-200">
                  Ya tienen soldaduras hechas y la revisión los cambia: {affected.map((s) => `${s.id} (${s.weldsDone})`).join(', ')}.
                </p>
              )}
              {c.brokenLinks.length > 0 && (
                <p className="rounded-lg border border-rose-500/50 bg-rose-500/10 px-3 py-2 text-rose-200">
                  {c.brokenLinks.length === 1 ? 'Una unión con otra línea queda separada' : `${c.brokenLinks.length} uniones con otras líneas quedan separadas`}:{' '}
                  {[...new Set(c.brokenLinks.map((b) => `${b.line} con ${b.other}`))].join(', ')}.
                </p>
              )}
              {c.lostFieldWelds > 0 && (
                <p className="rounded-lg border border-orange-500/50 bg-orange-500/10 px-3 py-2 text-orange-200">
                  {c.lostFieldWelds === 1 ? 'Una soldadura de campo que marcaste ya no existe' : `${c.lostFieldWelds} soldaduras de campo que marcaste ya no existen`} en la revisión nueva.
                </p>
              )}
              {c.changes.length === 0 && empty('No hay diferencias entre el archivo y el modelo actual.')}
              {c.changes.map((x, i) => (
                <button
                  key={`${x.kind}-${x.componentId}-${i}`}
                  type="button"
                  onClick={() => show(x.componentIds ?? [x.componentId], x.kind === 'deleted')}
                  className="w-full text-left rounded-lg border border-[#343b48] bg-[#232832] p-2.5"
                >
                  <div className="flex items-start gap-2">
                    <span className={`shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded border ${KIND_STYLE[x.kind]}`}>{x.kind === 'edited' ? 'Cambiada' : x.details.some((d) => d.startsWith('Largo')) && x.kind === 'moved' ? 'Otro largo' : CHANGE_LABEL[x.kind]}</span>
                    <span className="font-bold text-slate-100 break-words min-w-0">{x.label}</span>
                  </div>
                  {x.details.map((d, k) => (
                    <div key={k} className="text-[11px] text-slate-300 mt-1 font-mono break-words">
                      {d}
                    </div>
                  ))}
                </button>
              ))}
            </>
          )}

          {tab === 'SPOOLS' && (
            <div className="rounded-lg border border-[#343b48] divide-y divide-[#2a303c]">
              {[...c.spools]
                .sort((a, b) => Number(a.state === 'IGUAL') - Number(b.state === 'IGUAL'))
                .map((s) => (
                  <button key={s.id} type="button" onClick={() => show(s.componentIds, s.state === 'ANULADO')} className={row}>
                    <span className="font-mono font-bold text-amber-300 min-w-0 break-words">{s.id}</span>
                    <span className="text-right shrink-0">
                      <span className={`block font-bold ${SPOOL_STYLE[s.state]}`}>{SPOOL_STATE_LABEL[s.state]}</span>
                      {s.weldsDone > 0 && <span className="block text-slate-400">{s.weldsDone === 1 ? '1 soldadura hecha' : `${s.weldsDone} soldaduras hechas`}</span>}
                    </span>
                  </button>
                ))}
            </div>
          )}

          {tab === 'MATERIALES' &&
            (c.materials.length === 0 ? (
              empty('La lista de materiales no cambia.')
            ) : (
              <div className="rounded-lg border border-[#343b48] divide-y divide-[#2a303c]">
                {c.materials.map((m) => {
                  const d = m.after - m.before;
                  const f = (v: number) => (m.unit === 'm' ? `${v.toFixed(2)} m` : String(Math.round(v)));
                  return (
                    <div key={`${m.type}|${m.description}|${m.nd}`} className={row}>
                      <span className="min-w-0 text-slate-200 break-words">
                        {m.description || pieceName(m.type)} <span className="font-mono text-[#38bdf8]">{m.nd}"</span>
                      </span>
                      <span className="shrink-0 text-right font-mono">
                        <span className={`block font-bold ${d > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                          {d > 0 ? 'Faltan' : 'Sobran'} {f(Math.abs(d))}
                        </span>
                        <span className="block text-slate-400">
                          {f(m.before)} → {f(m.after)}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            ))}

          {tab === 'CORTES' &&
            (c.cuts.length === 0 ? (
              empty('Ningún caño cambia de largo.')
            ) : (
              <div className="rounded-lg border border-[#343b48] divide-y divide-[#2a303c]">
                {c.cuts.map((x) => (
                  <button key={x.id} type="button" onClick={() => show([x.id], x.state === 'ANULADO')} className={row}>
                    <span className="min-w-0">
                      <span className="block font-mono font-bold text-amber-300">
                        {x.tag} <span className="text-[#38bdf8]">{x.nd}"</span>
                      </span>
                      <span className="block text-slate-400 break-words">{x.spool}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className={`block font-bold ${CUT_STYLE[x.state]}`}>{CUT_STATE_LABEL[x.state]}</span>
                      <span className="block font-mono text-slate-300">
                        {mm(x.before)} → {mm(x.after)}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            ))}
        </div>

        {naming !== null && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              if (!(await createRevisionProject(naming))) setBusy(false);
            }}
            className="shrink-0 px-4 py-3 bg-[#12161d] border-t border-[#343b48] space-y-2 text-[11px] text-slate-300"
          >
            <p>
              Crea un proyecto aparte con la revisión nueva, los números de caño y las soldaduras registradas. Los cambios de campo, las notas y las fotos quedan solo en el proyecto actual, que no se modifica.
            </p>
            <div className="flex gap-2">
              <input
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                aria-label="Nombre del proyecto con la revisión"
                className="flex-1 min-w-0 h-11 px-3 rounded-lg bg-[#1b1f26] border border-[#3a4254] text-sm text-slate-100 outline-none focus:border-violet-400 select-text"
              />
              <button type="submit" disabled={busy} className="h-11 px-4 rounded-lg bg-violet-500 text-white font-bold text-xs disabled:opacity-50">
                {busy ? 'Creando…' : 'Crear'}
              </button>
            </div>
          </form>
        )}

        <div className="shrink-0 px-3 py-2.5 bg-[#232832] border-t border-[#343b48] flex flex-wrap items-center gap-2 [&>button]:h-10 [&>button]:px-3 [&>button]:rounded [&>button]:text-xs [&>button]:font-bold">
          <button type="button" onClick={() => show(c.changes.flatMap((x) => x.componentIds ?? [x.componentId]))} className="bg-violet-500 text-white">
            Ver en 3D
          </button>
          <button
            type="button"
            onClick={() => downloadBytes(`Revision_${projectName.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`, buildXlsx(revisionSheets(c)), XLSX_MIME)}
            className="bg-emerald-600 text-white"
          >
            Exportar Excel
          </button>
          {naming === null && (
            <button
              type="button"
              onClick={() => setNaming(`${projectName} Rev. ${c.lines.find((l) => l.revAfter !== undefined)?.revAfter ?? 'nueva'}`)}
              className="bg-[#2f3542] border border-[#4b5563] text-slate-100"
            >
              Crear proyecto con esta revisión
            </button>
          )}
          <button type="button" onClick={quit} className="ml-auto bg-[#2f3542] border border-[#4b5563] text-slate-100">
            Terminar
          </button>
        </div>
      </div>
    </Modal>
  );
};
