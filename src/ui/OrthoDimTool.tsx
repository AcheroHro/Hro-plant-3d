import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { addDims, axisBetween, dimId, DimPick, DimPoint, DimWindow, hitDim, lineDims, OrthoDims, toggleDim } from '../core/drawings/orthoDims';
import type { Pt, Sheet } from '../core/drawings/sheet';
import type { SheetTool } from './SheetPreview';
import { vibrate } from './useIsPhone';

type Mode = 'off' | 'dim' | 'level';
const WINDOW_NAME: Record<DimWindow, string> = { PLANTA: 'la planta', ALZADO: 'el alzado', PERFIL: 'el perfil', D1: 'el detalle' };

/** Elegir tocando qué cotas y niveles muestra un plano 2D */
export function useOrthoDimTool(dims: OrthoDims, setDims: (next: OrthoDims) => void, busy: boolean, scope: string | null): SheetTool & { start: () => void } {
  const [mode, setMode] = useState<Mode>('off');
  const [first, setFirst] = useState<{ view: DimWindow; point: DimPoint } | null>(null);
  const [note, setNote] = useState('');
  /** Última cota que también se puede medir para el otro lado */
  const [flip, setFlip] = useState<DimPick | null>(null);
  const history = useRef<OrthoDims[]>([]);
  // Deshacer no puede traer a una vista guardada las cotas de otra
  useEffect(() => {
    history.current = [];
    setFirst(null);
    setFlip(null);
  }, [scope]);
  const list = Array.isArray(dims) ? dims : [];

  const change = (next: OrthoDims, text: string) => {
    history.current = [...history.current.slice(-19), dims];
    setDims(next);
    setFirst(null);
    setFlip(null);
    setNote(text);
  };
  const pick = (next: Mode) => {
    vibrate(6);
    setFirst(null);
    setFlip(null);
    if (next !== 'off' && dims === 'all') change([], 'Ahora salen solo las que elijas.');
    else setNote('');
    setMode(next);
  };

  const onTap = (sheet: Sheet, at: Pt, tol: number) => {
    const hit = hitDim(sheet.dimTargets ?? [], at, tol);
    if (!hit) return;
    vibrate(8);
    if (hit.kind === 'dim') {
      if (list.some((d) => dimId(d) === hit.id)) change(list.filter((d) => dimId(d) !== hit.id), 'Cota sacada.');
      return;
    }
    const { view, point } = hit;
    if (mode === 'level') {
      if (view === 'PLANTA') return setNote('En la planta no hay niveles: tocá un punto del alzado o del perfil.');
      const next = toggleDim(list, { kind: 'level', view, a: point.key });
      change(next, next.length > list.length ? 'Nivel agregado.' : 'Nivel sacado.');
      return;
    }
    setFlip(null);
    if (!first || first.view !== view) {
      setFirst({ view, point });
      setNote('');
      return;
    }
    if (first.point.key === point.key) {
      setFirst(null);
      return;
    }
    const way = axisBetween(first.point, point);
    if (!way) return setNote('Esos dos puntos caen en el mismo lugar en esta vista.');
    const d: DimPick = { kind: 'between', view, a: first.point.key, b: point.key, axis: way.axis };
    const next = toggleDim(list, d);
    const added = next.length > list.length;
    change(next, added ? 'Cota agregada. Tocala para sacarla.' : 'Cota sacada.');
    if (added && way.other) setFlip(d);
  };

  const button = (on: boolean) =>
    `min-h-[40px] px-3 rounded border text-[11px] font-bold shrink-0 ${on ? 'bg-[#0696d7] border-[#7dd3fc] text-white' : 'bg-[#232832] border-[#3d4657] text-slate-200'} disabled:opacity-40`;

  const bar = (sheet: Sheet) => {
    const targets = sheet.dimTargets ?? [];
    const lines = [...new Set(targets.flatMap((t) => t.points.map((p) => p.line)).filter((l): l is string => !!l))].sort();
    const missing = targets.reduce((n, t) => n + t.lost.length + t.crowded.length, 0);
    const views = targets.map((t) => t.view);
    const text =
      dims === 'all'
        ? 'Salen todas las cotas que entran.'
        : note ||
          (mode === 'dim'
            ? first
              ? 'Tocá el segundo punto.'
              : 'Tocá dos puntos para acotarlos, o una cota para sacarla.'
            : mode === 'level'
              ? 'Tocá un punto para mostrar su nivel, o de nuevo para sacarlo.'
              : list.length
                ? `${list.length} elegida${list.length === 1 ? '' : 's'}.`
                : 'Plano sin cotas.');
    return (
      <div className="bg-[#1a1f29] border-x border-[#323946] px-2 py-1.5 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" aria-pressed={mode === 'dim'} onClick={() => pick(mode === 'dim' ? 'off' : 'dim')} className={button(mode === 'dim')}>
            Cota
          </button>
          <button type="button" aria-pressed={mode === 'level'} onClick={() => pick(mode === 'level' ? 'off' : 'level')} className={button(mode === 'level')}>
            Nivel
          </button>
          <button
            type="button"
            disabled={!views.length}
            onClick={() => {
              vibrate(6);
              change(addDims(list, views.flatMap((view) => (['h', 'v'] as const).map((axis): DimPick => ({ kind: 'total', view, axis })))), 'Totales agregadas.');
            }}
            className={button(false)}
          >
            Totales
          </button>
          <select
            value=""
            aria-label="Acotar una línea"
            disabled={!lines.length}
            onChange={(e) => {
              const line = e.target.value;
              const more = lineDims(targets, line);
              const next = addDims(list, more);
              if (more.length) change(next, `Línea ${line} acotada en ${WINDOW_NAME[more[0].view]}.`);
              else setNote(`La línea ${line} no tiene dos puntos para acotar en esta lámina.`);
            }}
            className="min-h-[40px] w-[124px] px-2 rounded bg-[#232832] border border-[#3d4657] text-[11px] font-bold text-slate-200 disabled:opacity-40"
          >
            <option value="">Una línea…</option>
            {lines.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <button type="button" aria-pressed={dims === 'all'} onClick={() => { pick('off'); change('all', ''); }} className={button(dims === 'all')}>
            Todas
          </button>
          <button type="button" disabled={dims !== 'all' && !list.length} onClick={() => { vibrate(6); change([], ''); }} className={button(false)}>
            Ninguna
          </button>
          <button
            type="button"
            aria-label="Deshacer"
            disabled={!history.current.length}
            onClick={() => {
              vibrate(6);
              setFirst(null);
              setFlip(null);
              setNote('');
              setDims(history.current.pop()!);
            }}
            className={button(false)}
          >
            <RotateCcw size={14} />
          </button>
        </div>
        <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-300 min-h-[20px]">
          <span>{text}</span>
          {flip && flip.kind === 'between' && (
            <button
              type="button"
              onClick={() => {
                const other: DimPick = { ...flip, axis: flip.axis === 'h' ? 'v' : 'h' };
                change(addDims(list.filter((d) => dimId(d) !== dimId(flip)), [other]), other.axis === 'h' ? 'Pasada a horizontal.' : 'Pasada a vertical.');
              }}
              className="min-h-[32px] px-2 rounded border border-sky-400/60 text-sky-200 font-bold"
            >
              {flip.axis === 'h' ? 'Pasarla a vertical' : 'Pasarla a horizontal'}
            </button>
          )}
          {busy && <span className="text-emerald-300 font-mono">Armando…</span>}
          {!busy && dims !== 'all' && missing > 0 && (
            <span className="text-amber-300">
              {missing} elegida{missing === 1 ? '' : 's'} no {missing === 1 ? 'sale' : 'salen'}: no {missing === 1 ? 'entra' : 'entran'} o su pieza no está en esta vista.
            </span>
          )}
        </div>
      </div>
    );
  };

  const overlay = (sheet: Sheet) => {
    if (mode === 'off') return null;
    const y = (v: number) => sheet.height - v;
    const dot = ([px, py]: Pt) => `M${px} ${y(py)}h0`;
    const targets = sheet.dimTargets ?? [];
    const chosen = new Set(list.map(dimId));
    return (
      <svg viewBox={`0 0 ${sheet.width} ${sheet.height}`} className="absolute inset-0 w-full h-full pointer-events-none" fill="none" strokeLinecap="round" aria-hidden>
        {targets.map((t) => {
          const done = new Set([...t.drawn.map((d) => d.id), ...t.lost, ...t.crowded]);
          const at = new Map(t.points.map((p) => [p.key, p.at]));
          return (
            <g key={t.view}>
              {t.points.map((p) => (
                <path key={p.key} d={dot(p.at)} stroke="#0696d7" strokeOpacity={0.65} strokeWidth={8} vectorEffect="non-scaling-stroke" />
              ))}
              {/* Hasta que se vuelve a armar la lámina: lo recién agregado en verde y lo sacado tachado en rojo */}
              {list.map((d) => {
                if (d.view !== t.view || done.has(dimId(d)) || d.kind === 'total') return null;
                const a = at.get(d.a);
                const b = d.kind === 'between' ? at.get(d.b) : a;
                return a && b ? <path key={dimId(d)} d={`M${a[0]} ${y(a[1])}L${b[0]} ${y(b[1])}`} stroke="#16a34a" strokeWidth={d.kind === 'level' ? 15 : 4} vectorEffect="non-scaling-stroke" /> : null;
              })}
              {t.drawn
                .filter((d) => !chosen.has(d.id))
                .map((d) => (
                  <path key={d.id} d={`M${d.a[0]} ${y(d.a[1])}L${d.b[0]} ${y(d.b[1])}`} stroke="#dc2626" strokeWidth={4} vectorEffect="non-scaling-stroke" />
                ))}
            </g>
          );
        })}
        {first && <path d={dot(first.point.at)} stroke="#f59e0b" strokeWidth={18} vectorEffect="non-scaling-stroke" />}
      </svg>
    );
  };

  return { bar, overlay, onTap: mode === 'off' ? null : onTap, start: () => pick('dim') };
}
