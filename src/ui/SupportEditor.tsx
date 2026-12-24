import React, { useEffect, useState } from 'react';
import { Copy, Lock, LockOpen, Repeat, RotateCcw, RotateCw, X } from 'lucide-react';
import { usePipingStore } from '../store/usePipingStore';
import { useEquipmentStore } from '../store/useEquipmentStore';
import { useStructureStore } from '../store/useStructureStore';
import { elbowLegCount, supportFrame } from '../core/graph/supportFrame';
import { findStructuralSupportTarget, templateOf } from '../core/supports/supportEdit';
import { SHAPE_LIST, shapeOf, SUPPORT_SHAPES, supportDims } from '../core/supports/supportTypes';
import { loadSupportNames } from '../core/specs/specLoader';
import { SupportIcon } from './icons/SupportIcons';
import { supportDimensions } from '../core/graph/supportDimensions';
import { usePhoneLayout, vibrate } from './useIsPhone';
import { IconBorrar } from './icons/ActionIcons';

const small = 'h-11 rounded-xl bg-[#212631] border border-[#343c4c] text-sm font-bold text-slate-100 active:bg-[#2b3240] flex items-center justify-center gap-1.5 disabled:opacity-40';
const field = 'h-11 rounded-xl bg-[#111419] border border-[#343b48] px-2.5 text-sm font-bold text-slate-100 outline-none min-w-0';
const blurOnEnter = (e: React.KeyboardEvent) => e.key === 'Enter' && (e.target as HTMLInputElement).blur();

/** Casillero en mm que se aplica al salir; si no se puede, vuelve al valor que tenía */
const MmField: React.FC<{ label: string; value: number; onApply: (mm: number) => void; changed?: boolean; signed?: boolean; className?: string }> = ({
  label,
  value,
  onApply,
  changed,
  signed,
  className = ''
}) => {
  const [text, setText] = useState('');
  const shown = String(Math.round(value * 10) / 10);
  useEffect(() => setText(shown), [shown]);
  return (
    <input
      inputMode={signed ? 'text' : 'decimal'}
      aria-label={label}
      value={text}
      onChange={(e) => setText(e.target.value.replace(',', '.').replace(signed ? /[^0-9.-]/g : /[^0-9.]/g, ''))}
      onBlur={() => {
        const mm = parseFloat(text);
        setText(shown);
        if (Number.isFinite(mm) && text !== shown && (signed || mm > 0)) onApply(mm);
      }}
      onKeyDown={blurOnEnter}
      className={`${field} text-center tabular-nums ${changed ? 'border-yellow-400/70 text-yellow-200' : ''} ${className}`}
    />
  );
};

/**
 * Editor del soporte elegido: forma y medidas, tag, ubicación, altura o elevación del punto de
 * apoyo, giro, copiar y repetir. En el teléfono va dentro de la barra de abajo (`docked`); en
 * escritorio es un panel flotante arriba al centro.
 */
export const SupportEditor: React.FC<{ docked?: boolean }> = ({ docked = false }) => {
  const phone = usePhoneLayout();
  const supportId = usePipingStore((s) => s.selectedSupportId);
  const graph = usePipingStore((s) => s.graph);
  usePipingStore((s) => s.version);
  const mark = supportId ? graph.supports.get(supportId) : undefined;
  const host = mark ? graph.supportHost(mark) : null;

  const [tag, setTag] = useState('');
  const [height, setHeight] = useState('');
  const [other, setOther] = useState('');
  const [plantNames, setPlantNames] = useState<string[]>([]);
  const equipment = useEquipmentStore((s) => s.items);
  const structures = useStructureStore((s) => s.items);
  const [more, setMore] = useState(false);
  const [step, setStep] = useState('3000');
  const dims = mark ? supportDimensions(graph, mark) : null;
  const backMm = dims ? Math.round(dims.back.distanceMm) : 0;
  const aheadMm = dims ? Math.round(dims.ahead.distanceMm) : 0;
  const [backText, setBackText] = useState('');
  const [aheadText, setAheadText] = useState('');
  useEffect(() => {
    setBackText(String(backMm));
    setAheadText(String(aheadMm));
  }, [mark?.id, backMm, aheadMm]);
  const frame = mark && host ? supportFrame(mark, host) : null;
  const reach = frame ? Math.round(frame.reachMm) : 0;
  useEffect(() => {
    setTag(mark?.tag ?? '');
    setOther(mark?.plantType ?? '');
  }, [mark?.id, mark?.tag, mark?.plantType]);
  useEffect(() => setHeight(String(reach)), [mark?.id, reach]);

  // En el teléfono lo muestra la barra de abajo; en escritorio, el panel flotante
  if (!mark || (docked ? !phone : phone)) return null;

  const store = usePipingStore.getState;
  const update = (patch: Parameters<ReturnType<typeof store>['updateSupport']>[1]) => {
    vibrate();
    store().updateSupport(mark.id, patch);
  };
  const applyHeight = (value: number) => {
    if (!Number.isFinite(value) || value <= 0 || Math.round(value) === reach) return setHeight(String(reach));
    update({ heightMm: value });
  };
  const shape = shapeOf(mark);
  const onElbow = host?.type === 'ELBOW';

  const header = (
    <div className={`flex items-center gap-2.5 pl-3 pr-2 py-2 border-b border-[#2b313d] rounded-t-2xl shrink-0 ${host ? 'bg-yellow-500/10' : 'bg-rose-500/15'}`}>
      <SupportIcon shape={shape} className={`w-8 h-8 shrink-0 ${host ? 'text-yellow-300' : 'text-rose-300'}`} />
      <div className="flex flex-col min-w-0 flex-1">
        <span className="text-[15px] font-bold text-slate-100 leading-tight truncate">
          {SUPPORT_SHAPES[shape].name}
          {mark.tag ? ` ${mark.tag}` : ''}
        </span>
        <span className="text-xs text-slate-400 leading-tight truncate">
          {host ? `En ${onElbow ? 'codo' : 'caño'} ${host.ports[0]?.nominalDiameter ?? mark.nominalDiameter}", eje a EL ${Math.round(mark.position.z)} mm` : 'Suelto: no toca ningún caño'}
        </span>
      </div>
      <button
        type="button"
        aria-label="Soltar el soporte"
        onClick={() => {
          vibrate();
          store().setSelectedSupportId(null);
        }}
        className="w-11 h-11 rounded-xl text-slate-300 active:bg-slate-700 flex items-center justify-center shrink-0"
      >
        <X size={22} />
      </button>
    </div>
  );
  const remove = (
    <button
      type="button"
      onClick={() => {
        vibrate();
        store().removeSupport(mark.id);
      }}
      className={`${small} px-3 text-rose-300`}
    >
      <IconBorrar size={18} />
      Borrar
    </button>
  );
  const frameBox = (content: React.ReactNode) =>
    docked ? (
      <>{content}</>
    ) : (
      <section
        aria-label="Soporte elegido"
        className="fixed z-40 top-[96px] right-[120px] w-[380px] max-h-[75vh] flex flex-col bg-[#161a22]/97 backdrop-blur-xl border border-[#323946] rounded-2xl shadow-2xl pointer-events-auto"
      >
        {content}
      </section>
    );

  if (!host || !frame) {
    return frameBox(
      <>
        {header}
        <div className="p-3 flex flex-col gap-3">
          <p className="text-sm text-slate-300">Su caño se borró, se acortó o se corrió. Podés llevarlo al caño más cercano o borrarlo.</p>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => {
                vibrate();
                store().reattachSupport(mark.id);
              }}
              className={`${small} flex-1 px-3`}
            >
              Llevar al caño más cercano
            </button>
            {remove}
          </div>
        </div>
      </>
    );
  }

  const sizes = supportDims(mark, frame.outerDiameter);
  const locked = mark.pointZ !== undefined;
  const beam = frame.plumb ? findStructuralSupportTarget(graph, mark, equipment, structures) : null;
  const legs = onElbow ? elbowLegCount(host) : 0;
  const setDim = (key: string, mm: number) => {
    if (mm > 5000) return usePipingStore.setState({ statusMessage: 'Esa medida es demasiado grande para un soporte.' });
    update({ dims: { ...mark.dims, [key]: mm } });
  };
  const toPoint = (z: number | null) => {
    vibrate();
    store().setSupportPoint(mark.id, z);
  };

  const body = (
    <>
      {header}

      <div className="overflow-y-auto overscroll-contain p-3 flex flex-col gap-3" style={{ touchAction: 'pan-y' }}>
        {!onElbow && (
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-3 px-3 shrink-0" role="group" aria-label="Tipo de soporte" style={{ touchAction: 'pan-x' }}>
            {SHAPE_LIST.map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={shape === k}
                onClick={() => (shape !== k || !mark.shape) && update({ shape: k })}
                className={`w-[72px] h-[66px] shrink-0 rounded-lg border text-[10px] leading-tight font-bold flex flex-col items-center justify-center gap-0.5 ${
                  shape === k ? 'bg-yellow-400 text-black border-yellow-200' : 'bg-[#212631] border-[#343c4c] text-slate-200'
                }`}
              >
                <SupportIcon shape={k} className="w-7 h-7 shrink-0" />
                {SUPPORT_SHAPES[k].name}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 min-w-0">
            <span className="text-xs text-slate-400">Tag</span>
            <input
              value={tag}
              placeholder="PS-101"
              onChange={(e) => setTag(e.target.value)}
              onBlur={() => tag !== (mark.tag ?? '') && update({ tag })}
              onKeyDown={blurOnEnter}
              className={`${field} text-amber-300`}
            />
          </label>
          <div className="flex flex-col gap-1 min-w-0">
            <span className="text-xs text-slate-400">Otro igual en otro lado</span>
            <button
              type="button"
              onClick={() => {
                vibrate();
                store().startSupportPlacing(templateOf(graph, mark));
              }}
              className={small}
            >
              <Copy size={18} />
              Copiar
            </button>
          </div>
        </div>

        {dims && (
          <div className="flex flex-col gap-1.5" role="group" aria-label="Ubicación sobre el caño">
            <span className="text-xs text-slate-400">Ubicación sobre el caño: escribí una cota y el soporte se corre (la otra se ajusta sola)</span>
            {(['back', 'ahead'] as const).map((side) => {
              const d = dims[side];
              const text = side === 'back' ? backText : aheadText;
              const setText = side === 'back' ? setBackText : setAheadText;
              const current = side === 'back' ? backMm : aheadMm;
              const apply = (value: number) => {
                if (!Number.isFinite(value) || Math.round(value) === current) return setText(String(current));
                vibrate();
                store().moveSupport(mark.id, side, value);
              };
              return (
                <div key={side} className="flex items-center gap-1.5">
                  <span className="w-24 shrink-0 text-xs text-cyan-200 leading-tight truncate" title={d.label}>
                    Hasta {d.label}
                  </span>
                  <button type="button" aria-label={`Acercar 50 milímetros a ${d.label}`} onClick={() => apply(current - 50)} className={`${small} w-11`}>
                    −
                  </button>
                  <input
                    inputMode="numeric"
                    aria-label={`Distancia hasta ${d.label} en milímetros`}
                    value={text}
                    onChange={(e) => setText(e.target.value.replace(/[^0-9.]/g, ''))}
                    onBlur={() => apply(Number(text))}
                    onKeyDown={blurOnEnter}
                    className={`${field} flex-1 text-center tabular-nums text-cyan-200 border-cyan-500/60`}
                  />
                  <button type="button" aria-label={`Alejar 50 milímetros de ${d.label}`} onClick={() => apply(current + 50)} className={`${small} w-11`}>
                    +
                  </button>
                  <span className="text-xs text-slate-400">mm</span>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-col gap-1">
          <label htmlFor="support-height" className="text-xs text-slate-400">
            Altura: del eje del caño al punto de apoyo
          </label>
          <div className="flex items-center gap-1.5">
            <button type="button" aria-label="Bajar 50 milímetros" onClick={() => applyHeight(reach - 50)} className={`${small} w-12`}>
              −
            </button>
            <input
              id="support-height"
              inputMode="numeric"
              value={height}
              onChange={(e) => setHeight(e.target.value.replace(/[^0-9.]/g, ''))}
              onBlur={() => applyHeight(Number(height))}
              onKeyDown={blurOnEnter}
              className={`${field} flex-1 text-center text-lg tabular-nums border-2 border-yellow-500/70`}
            />
            <button type="button" aria-label="Subir 50 milímetros" onClick={() => applyHeight(reach + 50)} className={`${small} w-12`}>
              +
            </button>
            <span className="text-sm text-slate-400">mm</span>
          </div>
          {!frame.plumb && <span className="text-xs text-slate-400">Apoya de costado.</span>}
        </div>

        {frame.plumb && (
          <div className="flex flex-col gap-1.5" role="group" aria-label="Punto de apoyo">
            <span className="text-xs text-slate-400">Elevación del punto de apoyo</span>
            <div className="flex items-center gap-1.5">
              <span className="text-sm text-slate-400">EL</span>
              <MmField label="Elevación del punto de apoyo en milímetros" signed value={frame.point.z} onApply={toPoint} changed={locked} className="flex-1" />
              {mark.kind !== 'COLGANTE' && (
                <button type="button" onClick={() => toPoint(0)} className={`${small} px-3`} title="Llevar el apoyo al piso, EL 0">
                  Al piso
                </button>
              )}
              <button
                type="button"
                disabled={!beam}
                onClick={() => beam && toPoint(beam.z)}
                className={`${small} px-3`}
                title={beam ? `${beam.tag} (${beam.kindLabel}), EL ${Math.round(beam.z)} mm` : 'No hay estructura ni pipe rack en esa dirección'}
              >
                {beam?.kindLabel.startsWith('sleeper') ? 'Al sleeper' : beam?.kindLabel.startsWith('base') ? 'A la base' : 'A la viga'}
              </button>
            </div>
            <button
              type="button"
              aria-pressed={locked}
              onClick={() => toPoint(locked ? null : Math.round(frame.point.z))}
              className={`${small} px-3 !justify-start ${locked ? '!border-yellow-400/70 text-yellow-200' : ''}`}
            >
              {locked ? <Lock size={18} /> : <LockOpen size={18} />}
              {locked ? 'Apoyo fijo en esta elevación' : 'Fijar el apoyo a esta elevación'}
            </button>
            {beam && beam.offMm > 0 && Math.abs(beam.z - frame.point.z) < 1 && (
              <span className="text-xs text-amber-300">Está a la altura de {beam.tag} ({beam.kindLabel}), pero la más cercana queda a {beam.offMm} mm en planta: corré el soporte.</span>
            )}
            {frame.blocked && <span className="text-xs text-rose-300">El caño quedó del otro lado del apoyo: cambiá la elevación.</span>}
          </div>
        )}

        <div className="flex items-center gap-1.5">
          {onElbow ? (
            legs > 1 && (
              <button type="button" onClick={() => update({ rotationDeg: (((Math.round((mark.rotationDeg ?? 0) / 90) + 1) % legs) * 90) })} className={`${small} flex-1`}>
                <RotateCw size={18} />
                Cambiar de lado
              </button>
            )
          ) : (
            <>
              <button type="button" onClick={() => update({ rotationDeg: (mark.rotationDeg ?? 0) - 90 })} className={`${small} flex-1`}>
                <RotateCcw size={18} />
                Girar −90°
              </button>
              <button type="button" onClick={() => update({ rotationDeg: (mark.rotationDeg ?? 0) + 90 })} className={`${small} flex-1`}>
                <RotateCw size={18} />
                Girar +90°
              </button>
            </>
          )}
          {remove}
        </div>

        {!onElbow && (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              vibrate();
              store().repeatSupport(mark.id, parseFloat(step));
            }}
          >
            <label htmlFor="support-step" className="text-xs text-slate-400 w-16 shrink-0 leading-tight">
              Repetir cada
            </label>
            <input id="support-step" inputMode="numeric" value={step} onChange={(e) => setStep(e.target.value.replace(/[^0-9.]/g, ''))} className={`${field} flex-1 text-center tabular-nums`} />
            <span className="text-xs text-slate-400">mm</span>
            <button type="submit" className={`${small} px-3`}>
              <Repeat size={18} />
              Repetir
            </button>
          </form>
        )}

        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className={`${small} px-3 !justify-between`}>
          Medidas y nombre en Plant 3D
          <span className="text-slate-500">{more ? '▴' : '▾'}</span>
        </button>
        {more && (
          <div className="flex flex-col gap-2">
            {SUPPORT_SHAPES[shape].dims.map((d) => (
              <div key={d.key} className="flex items-center gap-2">
                <span className="flex-1 text-xs text-slate-300">{d.label}</span>
                <MmField label={`${d.label} en milímetros`} value={sizes[d.key]} changed={mark.dims?.[d.key] !== undefined} onApply={(mm) => setDim(d.key, mm)} className="w-24" />
                <span className="text-xs text-slate-400">mm</span>
              </div>
            ))}
            {mark.dims && (
              <button type="button" onClick={() => update({ dims: {} })} className={`${small} px-3`}>
                Volver a las medidas típicas
              </button>
            )}
            <label className="flex flex-col gap-1">
              <span className="text-xs text-slate-400">Nombre en la spec de soportes de Plant 3D</span>
              <input list="plant-support-names" onFocus={() => void loadSupportNames().then(setPlantNames)} value={other} onChange={(e) => setOther(e.target.value)} onBlur={() => other !== (mark.plantType ?? '') && update({ plantType: other })} onKeyDown={blurOnEnter} className={field} />
              <datalist id="plant-support-names">
                {plantNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </label>
            <p className="text-xs text-slate-400">Son medidas típicas para dibujarlo, no las de un estándar ni un cálculo de carga.</p>
          </div>
        )}
      </div>
    </>
  );

  return frameBox(body);
};
