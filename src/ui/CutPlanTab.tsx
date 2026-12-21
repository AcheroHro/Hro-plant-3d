import React, { useEffect, useMemo, useState } from 'react';
import { cutGroups, CutOptions, cutPlanSheets, optimizeCuts } from '../core/cutting/cutOptimizer';
import { buildXlsx, XLSX_MIME } from '../core/export/xlsx';
import { usePipingStore } from '../store/usePipingStore';
import { downloadBytes } from '../utils/fileDownloader';

const STORE_KEY = 'achero.cuts';

interface Saved {
  bar: string;
  kerf: string;
  useful: string;
  /** Sobrantes del pañol por grupo, como los escribió el usuario */
  offcuts: Record<string, string>;
}

function load(): Saved {
  const base: Saved = { bar: '6000', kerf: '3', useful: '500', offcuts: {} };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') };
  } catch {
    return base;
  }
}

const num = (s: string, fallback: number, min: number) => {
  const n = Number(s.replace(',', '.'));
  return s.trim() && Number.isFinite(n) && n >= min ? n : fallback;
};
/** "1200, 850 850" → [1200, 850, 850] */
const lengths = (s: string) => s.split(/[^\d.]+/).map(Number).filter((n) => n > 0);

const input = 'h-9 px-2 bg-[#14171d] border border-[#3a4252] rounded text-xs font-mono text-slate-100 outline-none focus:border-[#38bdf8] select-text';

/** Reparto de los cortes de caño en tiras comerciales */
export const CutPlanTab: React.FC = () => {
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const lineNumber = usePipingStore((s) => s.lineNumber);
  const [saved, setSaved] = useState<Saved>(load);

  useEffect(() => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(saved));
    } catch {
      // sin almacenamiento
    }
  }, [saved]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const groups = useMemo(() => cutGroups(graph), [graph, version]);
  const options: CutOptions = useMemo(
    () => ({
      barMm: num(saved.bar, 6000, 100),
      kerfMm: num(saved.kerf, 3, 0),
      minUsefulMm: num(saved.useful, 500, 0),
      offcuts: Object.fromEntries(Object.entries(saved.offcuts).map(([k, v]) => [k, lengths(v)]))
    }),
    [saved]
  );
  const plans = useMemo(() => groups.map((g) => optimizeCuts(g, options)), [groups, options]);

  if (!groups.length) return <p className="py-12 text-center text-slate-400 text-xs">Todavía no hay caños en el modelo.</p>;

  const exportXlsx = () => {
    const name = `Plan_de_corte_${lineNumber.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`;
    downloadBytes(name, buildXlsx(cutPlanSheets(plans, options)), XLSX_MIME);
    usePipingStore.setState({ statusMessage: `Plan de corte exportado: ${name}.` });
  };
  const preset = (v: string, label: string) => (
    <button
      type="button"
      onClick={() => setSaved({ ...saved, bar: v })}
      className={`h-9 px-2.5 rounded text-xs font-bold border ${saved.bar === v ? 'bg-[#0696d7] text-white border-[#38bdf8]' : 'bg-[#232832] text-slate-300 border-[#343b48]'}`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <span className="block text-[10px] uppercase font-bold text-slate-400 mb-0.5">Largo de tira (mm)</span>
          <span className="flex gap-1">
            {preset('6000', '6 m')}
            {preset('12000', '12 m')}
            <input value={saved.bar} onChange={(e) => setSaved({ ...saved, bar: e.target.value })} inputMode="numeric" className={`${input} w-20`} aria-label="Largo de tira en mm" />
          </span>
        </div>
        <label>
          <span className="block text-[10px] uppercase font-bold text-slate-400 mb-0.5">Ancho de corte (mm)</span>
          <input value={saved.kerf} onChange={(e) => setSaved({ ...saved, kerf: e.target.value })} inputMode="decimal" className={`${input} w-20`} />
        </label>
        <label>
          <span className="block text-[10px] uppercase font-bold text-slate-400 mb-0.5">Guardar sobrantes desde (mm)</span>
          <input value={saved.useful} onChange={(e) => setSaved({ ...saved, useful: e.target.value })} inputMode="numeric" className={`${input} w-20`} />
        </label>
        <button type="button" onClick={exportXlsx} className="ml-auto h-9 px-3 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold">
          Excel del plan
        </button>
      </div>

      {plans.map((p) => (
        <section key={p.group.key} className="border border-[#343b48] rounded-lg bg-[#20242c] p-3 space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <h3 className="font-bold text-slate-100">
              <span className="text-[#38bdf8]">{p.group.nominalDiameter}&quot;</span> · {p.group.schedule === 'S/D' ? 'schedule sin dato' : p.group.schedule} · {p.group.material} · {p.group.spec}
            </h3>
            <span className="text-slate-300">
              <strong className="text-emerald-400 text-sm">
                {p.newBars} tira{p.newBars === 1 ? '' : 's'}
              </strong>{' '}
              para {p.group.pieces.length} corte{p.group.pieces.length === 1 ? '' : 's'}
            </span>
          </div>
          <p className="text-[11px] text-slate-400">
            Se usan {(p.usedMm / 1000).toFixed(2)} m · quedan {(p.usefulMm / 1000).toFixed(2)} m para guardar · desperdicio {p.scrapPct.toFixed(1)} %
            {p.newBars > p.minimumBars ? ` · mínimo teórico: ${p.minimumBars}` : p.newBars ? ' · no se puede hacer con menos' : ''}
          </p>
          <label className="flex items-center gap-2 text-[11px] text-slate-400">
            <span className="shrink-0">Sobrantes que ya tenés (mm):</span>
            <input
              value={saved.offcuts[p.group.key] ?? ''}
              onChange={(e) => setSaved({ ...saved, offcuts: { ...saved.offcuts, [p.group.key]: e.target.value } })}
              placeholder="1200, 850"
              className={`${input} h-8 flex-1 min-w-0`}
            />
          </label>
          {p.group.schedule === 'S/D' && (
            <p className="text-[11px] text-amber-300">El PCF no trae el schedule. Cargá la spec {p.group.spec} y volvé a importar, o confirmalo antes de comprar.</p>
          )}
          {p.tooLong.length > 0 && (
            <p className="text-[11px] text-rose-300 border border-rose-500/40 bg-rose-500/10 rounded p-2">
              No entran en una tira: {p.tooLong.map((c) => `${c.label} (${Math.round(c.lengthMm)} mm)`).join(', ')}. Hay que empalmar o usar una tira más larga.
            </p>
          )}
          <ol className="space-y-1.5">
            {p.bars.map((bar, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[10px] font-mono text-slate-400 leading-tight">
                  {bar.fromStock ? 'Sobrante' : `Tira ${p.bars.slice(0, i + 1).filter((b) => !b.fromStock).length}`}
                  <br />
                  {Math.round(bar.lengthMm)}
                </span>
                <span className="flex-1 min-w-0 flex h-9 rounded overflow-hidden border border-[#434959] bg-[#14171d]">
                  {bar.pieces.map((c, k) => (
                    <span
                      key={c.id}
                      title={`${c.label} · ${Math.round(c.lengthMm)} mm${c.spool ? ` · ${c.spool}` : ''}`}
                      style={{ width: `${(c.lengthMm / bar.lengthMm) * 100}%` }}
                      className={`h-full border-r border-[#14171d] px-1 flex flex-col justify-center overflow-hidden whitespace-nowrap text-[10px] font-mono leading-tight text-white ${k % 2 ? 'bg-sky-700' : 'bg-sky-800'}`}
                    >
                      <strong>{c.label}</strong>
                      <span>{Math.round(c.lengthMm)}</span>
                    </span>
                  ))}
                </span>
                <span className={`w-16 shrink-0 text-right text-[10px] font-mono leading-tight ${bar.leftoverMm >= options.minUsefulMm ? 'text-emerald-300' : 'text-slate-400'}`}>
                  sobra
                  <br />
                  {Math.round(bar.leftoverMm)}
                </span>
              </li>
            ))}
          </ol>
          <details className="text-[11px] text-slate-300">
            <summary className="cursor-pointer text-slate-400">Ver los cortes escritos</summary>
            <ol className="mt-1 space-y-0.5 font-mono">
              {p.bars.map((bar, i) => (
                <li key={i}>
                  {bar.fromStock ? `Sobrante ${Math.round(bar.lengthMm)}` : `Tira ${p.bars.slice(0, i + 1).filter((b) => !b.fromStock).length}`}:{' '}
                  {bar.pieces.map((c) => `${c.label} ${Math.round(c.lengthMm)}`).join(' + ')}
                </li>
              ))}
            </ol>
          </details>
        </section>
      ))}
    </div>
  );
};
