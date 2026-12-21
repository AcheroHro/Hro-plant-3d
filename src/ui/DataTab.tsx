import React, { useMemo, useState } from 'react';
import { filterPieces, PieceColumn, PieceRow, PIECE_COLUMNS, sortPieces } from '../core/data/pieceTable';
import { pieceName } from '../core/pieceNames';
import { usePipingStore } from '../store/usePipingStore';

const PAGE = 200;
const control = 'h-9 px-2 bg-[#14171d] border border-[#3a4252] rounded text-xs text-slate-100 outline-none focus:border-[#38bdf8] select-text min-w-0';

type Edit = 'line' | 'tag' | 'description';

/** Tabla de piezas con filtros, orden y cambio de datos en varias a la vez */
export const DataTab: React.FC<{ rows: PieceRow[]; onShownChange: (rows: PieceRow[]) => void; onClose: () => void }> = ({ rows, onShownChange, onClose }) => {
  const bulkUpdate = usePipingStore((s) => s.bulkUpdateMetadata);
  const [text, setText] = useState('');
  const [type, setType] = useState('');
  const [line, setLine] = useState('');
  const [spool, setSpool] = useState('');
  const [nd, setNd] = useState(0);
  const [sort, setSort] = useState<{ key: PieceColumn; desc: boolean }>({ key: 'line', desc: false });
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(PAGE);
  const [edit, setEdit] = useState<Edit>('line');
  const [value, setValue] = useState('');
  const [start, setStart] = useState('1');

  const shown = useMemo(
    () => sortPieces(filterPieces(rows, { text, type, line, spool, nd: nd || undefined }), sort.key, sort.desc),
    [rows, text, type, line, spool, nd, sort]
  );
  React.useEffect(() => onShownChange(shown), [shown, onShownChange]);
  const options = useMemo(() => {
    const uniq = <T,>(f: (r: PieceRow) => T) => [...new Set(rows.map(f))].filter(Boolean);
    const byText = (a: string, b: string) => a.localeCompare(b, 'es', { numeric: true });
    return {
      types: uniq((r) => r.type).sort((a, b) => byText(pieceName(a), pieceName(b))),
      lines: uniq((r) => r.line).sort(byText),
      spools: uniq((r) => r.spool).sort(byText),
      nds: uniq((r) => r.nd).sort((a, b) => a - b)
    };
  }, [rows]);

  const picked = shown.filter((r) => chosen.has(r.id));
  const allPicked = shown.length > 0 && picked.length === shown.length;
  const pipes = picked.filter((r) => r.type === 'PIPE');
  const first = Math.max(0, Math.floor(Number(start) || 0));
  const tags = pipes.map((_, i) => `${value.trim()}${String(first + i).padStart(2, '0')}`);
  // Dos caños con el mismo número confunden al taller
  const pipeIds = new Set(pipes.map((r) => r.id));
  const repeated = edit === 'tag' ? rows.filter((r) => r.type === 'PIPE' && !pipeIds.has(r.id) && tags.includes(r.tag)).map((r) => r.tag) : [];
  const canApply = edit === 'tag' ? pipes.length > 0 && repeated.length === 0 : edit === 'line' ? value.trim() !== '' : picked.length > 0 && value.trim() !== '';

  const apply = () => {
    if (!canApply) return;
    if (edit === 'tag') bulkUpdate(pipes.map((r, i) => ({ id: r.id, metadata: { nippleTag: tags[i] } })));
    else bulkUpdate(picked.map((r) => ({ id: r.id, metadata: edit === 'line' ? { lineNumber: value.trim().toUpperCase() } : { description: value.trim() } })));
    setValue('');
  };
  const show3d = (ids: string[]) => {
    onClose();
    const store = usePipingStore.getState();
    if (ids.length === 1) store.focusComponent(ids[0]);
    else usePipingStore.setState({ multiMode: true, multiSelect: ids, version: store.version + 1, statusMessage: `${ids.length} piezas en la selección.` });
  };
  const cell = (r: PieceRow, key: PieceColumn) => {
    const v = r[key];
    if (v === null || v === '') return <span className="text-slate-600">—</span>;
    if (key === 'nd' || key === 'nd2') return `${v}"`;
    if (key === 'openEnds') return v === 0 ? '' : v;
    return v;
  };

  if (!rows.length) return <p className="py-12 text-center text-slate-400 text-xs">Todavía no hay piezas en el modelo.</p>;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 sm:grid-cols-[2fr_1fr_1fr_1fr_1fr] gap-2">
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setLimit(PAGE);
          }}
          placeholder="Buscar: brida 2 150…"
          aria-label="Buscar pieza"
          className={`${control} col-span-2 sm:col-span-1`}
        />
        <select value={type} onChange={(e) => setType(e.target.value)} className={control} aria-label="Filtrar por tipo">
          <option value="">Todas las piezas</option>
          {options.types.map((t) => (
            <option key={t} value={t}>
              {pieceName(t)}
            </option>
          ))}
        </select>
        <select value={nd} onChange={(e) => setNd(Number(e.target.value))} className={control} aria-label="Filtrar por diámetro">
          <option value={0}>Todos los ND</option>
          {options.nds.map((n) => (
            <option key={n} value={n}>
              {n}&quot;
            </option>
          ))}
        </select>
        <select value={line} onChange={(e) => setLine(e.target.value)} className={control} aria-label="Filtrar por línea">
          <option value="">Todas las líneas</option>
          {options.lines.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
        <select value={spool} onChange={(e) => setSpool(e.target.value)} className={control} aria-label="Filtrar por spool">
          <option value="">Todos los spools</option>
          {options.spools.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>

      {picked.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 p-2 rounded-lg border border-[#0696d7]/60 bg-[#0696d7]/10 text-xs">
          <strong className="text-[#38bdf8]">
            {picked.length} elegida{picked.length > 1 ? 's' : ''}
          </strong>
          <select value={edit} onChange={(e) => setEdit(e.target.value as Edit)} className={control} aria-label="Dato a cambiar">
            <option value="line">Número de línea</option>
            <option value="tag">Numerar caños</option>
            <option value="description">Descripción</option>
          </select>
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && apply()}
            placeholder={edit === 'tag' ? 'Prefijo: N-' : edit === 'line' ? 'Línea nueva' : 'Descripción nueva'}
            aria-label="Valor nuevo"
            className={`${control} flex-1 min-w-[120px]`}
          />
          {edit === 'tag' && (
            <label className="flex items-center gap-1.5 text-slate-300">
              desde
              <input type="number" min={0} value={start} onChange={(e) => setStart(e.target.value)} className={`${control} w-16`} />
            </label>
          )}
          <button type="button" onClick={apply} disabled={!canApply} className="h-9 px-3 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold disabled:opacity-40">
            Aplicar
          </button>
          <button type="button" onClick={() => show3d(picked.map((r) => r.id))} className="h-9 px-3 rounded bg-[#0696d7]/20 border border-[#0696d7]/50 text-[#38bdf8] font-bold">
            Ver en 3D
          </button>
          {edit === 'tag' && (
            <span className={`w-full text-[11px] ${repeated.length ? 'text-rose-300' : 'text-slate-400'}`}>
              {repeated.length
                ? `Ya hay otros caños con ${[...new Set(repeated)].join(', ')}: cambiá el prefijo o el número inicial.`
                : pipes.length
                  ? `${pipes.length} caño${pipes.length > 1 ? 's' : ''}, en el orden de la tabla: ${tags[0]}${tags.length > 1 ? ` a ${tags[tags.length - 1]}` : ''}.`
                  : 'No elegiste ningún caño.'}
            </span>
          )}
          {edit === 'line' && <span className="w-full text-[11px] text-slate-400">Al cambiar la línea se renumeran los spools. Se puede deshacer.</span>}
        </div>
      ) : (
        <p className="text-[11px] text-slate-400">
          {shown.length} de {rows.length} piezas. Marcá una o varias para cambiar sus datos; tocá un título para ordenar.
        </p>
      )}

      <div className="border border-[#343b48] rounded-lg overflow-x-auto">
        <table className="text-left text-xs whitespace-nowrap min-w-full">
          <thead className="bg-[#232832] text-slate-300 border-b border-[#343b48] text-[11px]">
            <tr>
              <th className="p-2 sticky left-0 bg-[#232832]">
                <input
                  type="checkbox"
                  checked={allPicked}
                  onChange={() => setChosen(allPicked ? new Set() : new Set(shown.map((r) => r.id)))}
                  className="w-4 h-4 accent-[#0696d7] block"
                  aria-label="Elegir todas las de la lista"
                />
              </th>
              {PIECE_COLUMNS.map((c) => (
                <th key={c.key} className="p-0" aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                  <button
                    type="button"
                    onClick={() => setSort({ key: c.key, desc: sort.key === c.key && !sort.desc })}
                    className={`w-full p-2 font-bold hover:text-white ${c.numeric ? 'text-right' : 'text-left'} ${sort.key === c.key ? 'text-[#38bdf8]' : ''}`}
                  >
                    {c.header}
                    {sort.key === c.key ? (sort.desc ? ' ↓' : ' ↑') : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#2a303c] text-slate-200">
            {shown.slice(0, limit).map((r) => {
              const on = chosen.has(r.id);
              return (
                <tr key={r.id} className={on ? 'bg-[#0696d7]/15' : 'hover:bg-[#252a34]'}>
                  <td className={`p-2 sticky left-0 ${on ? 'bg-[#183246]' : 'bg-[#1b1f26]'}`}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => {
                        const next = new Set(chosen);
                        if (!next.delete(r.id)) next.add(r.id);
                        setChosen(next);
                      }}
                      className="w-4 h-4 accent-[#0696d7] block"
                      aria-label={`Elegir ${r.typeLabel} ${r.tag}`}
                    />
                  </td>
                  {PIECE_COLUMNS.map((c) => (
                    <td key={c.key} className={`p-2 ${c.numeric ? 'text-right font-mono' : ''} ${c.key === 'tag' ? 'font-mono font-bold text-amber-300' : ''}`}>
                      {cell(r, c.key)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {shown.length === 0 && <p className="py-4 text-center text-slate-400 text-xs">Ninguna pieza cumple el filtro.</p>}
      {shown.length > limit && (
        <button type="button" onClick={() => setLimit(limit + PAGE)} className="w-full h-9 rounded bg-[#2f3542] border border-[#4b5563] text-xs font-bold">
          Mostrar más ({shown.length - limit} sin mostrar)
        </button>
      )}
    </div>
  );
};
