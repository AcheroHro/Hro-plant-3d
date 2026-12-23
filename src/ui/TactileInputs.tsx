import React, { useState } from 'react';
import { Delete } from 'lucide-react';
import { vibrate } from './useIsPhone';

export const tactileStepBtn =
  'min-h-[42px] px-2 rounded-xl bg-[#212631] border border-[#343c4c] text-xs font-mono font-bold text-slate-100 active:bg-[#2b3240] flex items-center justify-center shrink-0';

/** Teclado numérico integrado: evita abrir el teclado virtual del sistema operativo sobre el visor */
export const MiniNumpad: React.FC<{
  label: string;
  initial: number;
  allowNegative?: boolean;
  onConfirm: (val: number) => void;
  onCancel: () => void;
}> = ({ label, initial, allowNegative = true, onConfirm, onCancel }) => {
  const [buf, setBuf] = useState(String(Math.round(initial)));

  const tap = (key: string) => {
    vibrate(8);
    if (key === 'C') setBuf('0');
    else if (key === 'DEL') setBuf((prev) => (prev.length <= 1 || (prev.length === 2 && prev.startsWith('-')) ? '0' : prev.slice(0, -1)));
    else if (key === 'SIGN') {
      if (!allowNegative) return;
      setBuf((prev) => (prev.startsWith('-') ? prev.slice(1) : prev === '0' ? '-' : `-${prev}`));
    } else if (key === 'OK') {
      const n = parseFloat(buf);
      if (Number.isFinite(n)) onConfirm(n);
      else onCancel();
    } else {
      setBuf((prev) => (prev === '0' ? key : prev === '-0' ? `-${key}` : `${prev}${key}`));
    }
  };

  return (
    <div className="rounded-xl bg-[#0e1116] border border-[#38bdf8]/70 p-2 space-y-1.5 shadow-xl" data-mini-numpad>
      <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-[11px] font-bold text-sky-300 truncate">{label}</span>
        <span className="font-mono text-base font-black text-slate-100 tabular-nums">{buf} mm</span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {['7', '8', '9', '4', '5', '6', '1', '2', '3'].map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => tap(d)}
            className="h-11 rounded-lg bg-[#1d2330] border border-[#343c4c] text-base font-mono font-bold text-slate-100 active:bg-[#2d3648]"
          >
            {d}
          </button>
        ))}
        <button
          type="button"
          onClick={() => tap('SIGN')}
          disabled={!allowNegative}
          className="h-11 rounded-lg bg-[#1d2330] border border-[#343c4c] text-sm font-mono font-bold text-slate-200 disabled:opacity-35"
          aria-label="Cambiar signo"
        >
          ±
        </button>
        <button
          type="button"
          onClick={() => tap('0')}
          className="h-11 rounded-lg bg-[#1d2330] border border-[#343c4c] text-base font-mono font-bold text-slate-100 active:bg-[#2d3648]"
        >
          0
        </button>
        <button
          type="button"
          onClick={() => tap('DEL')}
          className="h-11 rounded-lg bg-[#1d2330] border border-[#343c4c] text-slate-200 flex items-center justify-center active:bg-[#2d3648]"
          aria-label="Borrar dígito"
        >
          <Delete size={18} />
        </button>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <button
          type="button"
          onClick={() => tap('C')}
          className="h-11 rounded-lg bg-[#2a1f24] border border-rose-500/40 text-xs font-bold text-rose-200"
        >
          Limpiar
        </button>
        <button
          type="button"
          onClick={() => {
            vibrate(6);
            onCancel();
          }}
          className="h-11 rounded-lg bg-[#212631] border border-[#343c4c] text-xs font-bold text-slate-300"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={() => tap('OK')}
          className="h-11 rounded-lg bg-[#0696d7] border border-[#7dd3fc] text-xs font-black text-white"
        >
          OK
        </button>
      </div>
    </div>
  );
};

/** Fila táctil en mm con pasos rápidos y acceso al MiniNumpad integrado */
export const TactileMmRow: React.FC<{
  label: string;
  value: number;
  unit?: string;
  min?: number;
  steps: [number, number];
  allowNegative?: boolean;
  onChange: (val: number) => void;
}> = ({ label, value, unit = 'mm', min, steps, allowNegative = true, onChange }) => {
  const [padOpen, setPadOpen] = useState(false);
  const clamp = (v: number) => (min !== undefined ? Math.max(min, v) : v);
  const [sSmall, sBig] = steps;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-slate-300 truncate">{label}</span>
        <button
          type="button"
          onClick={() => {
            vibrate(8);
            setPadOpen((v) => !v);
          }}
          className={`min-h-[38px] px-2.5 rounded-lg border font-mono text-sm font-black tabular-nums ${
            padOpen
              ? 'bg-[#0b3550] border-[#38bdf8] text-[#7dd3fc]'
              : 'bg-[#111419] border-[#343c4c] text-amber-300'
          }`}
          aria-label={`Editar ${label}`}
        >
          {Math.round(value)} {unit}
        </button>
      </div>
      <div className="grid grid-cols-4 gap-1">
        <button type="button" className={tactileStepBtn} onClick={() => { vibrate(8); onChange(clamp(value - sBig)); }}>
          −{sBig}
        </button>
        <button type="button" className={tactileStepBtn} onClick={() => { vibrate(8); onChange(clamp(value - sSmall)); }}>
          −{sSmall}
        </button>
        <button type="button" className={tactileStepBtn} onClick={() => { vibrate(8); onChange(clamp(value + sSmall)); }}>
          +{sSmall}
        </button>
        <button type="button" className={tactileStepBtn} onClick={() => { vibrate(8); onChange(clamp(value + sBig)); }}>
          +{sBig}
        </button>
      </div>
      {padOpen && (
        <MiniNumpad
          label={label}
          initial={value}
          allowNegative={allowNegative}
          onConfirm={(v) => {
            onChange(clamp(v));
            setPadOpen(false);
          }}
          onCancel={() => setPadOpen(false)}
        />
      )}
    </div>
  );
};
