import React, { useState } from 'react';
import {
  Anchor,
  Copy,
  Eye,
  EyeOff,
  Focus,
  Layers,
  Plus,
  Repeat,
  RotateCcw,
  RotateCw,
  Trash2,
  X
} from 'lucide-react';
import {
  PROFILE_FAMILIES,
  ProfileFamily,
  getSteelProfile,
  profilesByFamily
} from '../core/structure/steelProfiles';
import {
  STRUCTURE_PRESETS,
  isSteelMember,
  structureWeightKg
} from '../core/structure/structureCatalog';
import { useStructureStore } from '../store/useStructureStore';
import { usePipingStore } from '../store/usePipingStore';
import { useUiConfigStore } from '../store/useUiConfigStore';
import { usePhoneLayout, vibrate } from './useIsPhone';
import { TactileMmRow, tactileStepBtn as stepBtn } from './TactileInputs';

type StructTab = 'PERFIL' | 'POSICION';

const SERIES_STEPS = [2000, 3000, 4000, 6000];

function parseTag(tag: string): { prefix: string; num: number } {
  const m = tag.match(/^([A-Za-z]+)-(\d+)(.*)$/);
  if (!m) return { prefix: tag.replace(/[^A-Za-z]/g, '').toUpperCase() || 'ST', num: 101 };
  return { prefix: m[1].toUpperCase(), num: parseInt(m[2], 10) };
}

/**
 * Editor táctil de estructuras metálicas (W / IPE / HEB / UPN), bases H°A° y sleepers.
 * Cero <input type="number">: usa pasos táctiles y MiniNumpad integrado.
 */
export const StructureEditor: React.FC<{ docked?: boolean }> = ({ docked = false }) => {
  const phone = usePhoneLayout();
  const selectedId = useStructureStore((s) => s.selectedStructureId);
  const items = useStructureStore((s) => s.items);
  const item = selectedId ? items.find((x) => x.id === selectedId) : undefined;
  const supportsCount = usePipingStore((s) => {
    void s.version;
    return s.graph.supports.size;
  });
  const selectedPortId = usePipingStore((s) => s.selectedPortId);

  const [tab, setTab] = useState<StructTab>('PERFIL');
  const [seriesAxis, setSeriesAxis] = useState<'X' | 'Y'>('X');
  const [seriesStep, setSeriesStep] = useState<number>(3000);

  if (!item || (docked ? !phone : phone)) return null;

  const stStore = useStructureStore.getState();
  const pipeStore = usePipingStore.getState();
  const preset = STRUCTURE_PRESETS[item.kind];
  const steel = isSteelMember(item.kind);
  const profile = steel ? getSteelProfile(item.profileId) : null;
  const activeFamily: ProfileFamily = profile?.family ?? 'IPE';
  const weightKg = structureWeightKg(item);
  const tagInfo = parseTag(item.tag);

  const updatePos = (idx: 0 | 1 | 2, val: number) => {
    const nextPos: [number, number, number] = [...item.position];
    nextPos[idx] = val;
    stStore.updateStructure(item.id, { position: nextPos });
  };

  const zLabel =
    item.kind === 'column'
      ? 'Base columna (Z)'
      : item.kind === 'beam'
        ? 'Cota TOS (Z)'
        : item.kind === 'brace'
          ? 'Base vano (Z)'
          : item.kind === 'footing'
            ? 'Tope pedestal (Z)'
            : 'Tope apoyo TOS (Z)';

  const header = (
    <div className="flex items-center gap-2.5 pl-3 pr-2 py-2 border-b border-[#2b313d] rounded-t-2xl shrink-0 bg-slate-500/15">
      <Layers size={24} className="text-sky-300 shrink-0" />
      <div className="flex flex-col min-w-0 flex-1">
        <span className="text-[15px] font-bold text-slate-100 leading-tight truncate">
          {item.tag}{' '}
          <span className="text-xs font-normal text-sky-200/80">
            · {profile ? profile.label : preset.label}
          </span>
        </span>
        <span className="text-xs text-slate-400 leading-tight truncate">
          {weightKg} kg · {item.kind === 'column' ? `Base EL ${Math.round(item.position[2])}` : `EL ${Math.round(item.position[2])}`} mm · {Math.round(item.rotationDeg)}°
        </span>
      </div>
      <button
        type="button"
        aria-label="Soltar estructura"
        onClick={() => {
          vibrate(8);
          stStore.setSelectedStructureId(null);
        }}
        className="w-11 h-11 rounded-xl text-slate-300 active:bg-slate-700 flex items-center justify-center shrink-0"
      >
        <X size={20} />
      </button>
    </div>
  );

  const tabBar = (
    <div className="grid grid-cols-2 gap-1 px-2 pt-2 shrink-0" role="tablist">
      {([
        { id: 'PERFIL', label: steel ? 'Perfil y Medidas' : 'Medidas y Hormigón' },
        { id: 'POSICION', label: 'Posición y Serie' }
      ] as const).map((t) => {
        const active = tab === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => {
              vibrate(8);
              setTab(t.id);
            }}
            className={`min-h-[42px] rounded-xl border text-xs font-bold transition-colors ${
              active
                ? 'bg-[#0b3550] border-[#38bdf8] text-[#7dd3fc]'
                : 'bg-[#1b1f27] border-[#2e3543] text-slate-300'
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );

  const body = (
    <div className="p-2.5 space-y-3 overflow-y-auto overscroll-contain" style={{ touchAction: 'pan-y' }}>
      {tab === 'PERFIL' && (
        <>
          {steel && profile && (
            <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-300">Familia de perfil</span>
                <span className="text-[11px] font-mono text-sky-300">
                  {profile.depthMm}×{profile.widthMm} · {profile.weightKgPerM} kg/m
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {PROFILE_FAMILIES.map((fam) => (
                  <button
                    key={fam}
                    type="button"
                    onClick={() => {
                      vibrate(8);
                      const first = profilesByFamily(fam)[0];
                      if (first) stStore.updateStructure(item.id, { profileId: first.id });
                    }}
                    className={`min-h-[40px] rounded-xl border text-xs font-mono font-bold ${
                      activeFamily === fam
                        ? 'bg-[#0696d7] border-[#7dd3fc] text-white'
                        : 'bg-[#1e232d] border-[#343c4c] text-slate-200'
                    }`}
                  >
                    {fam}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1">
                {profilesByFamily(activeFamily).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      vibrate(8);
                      stStore.updateStructure(item.id, { profileId: p.id });
                    }}
                    className={`min-h-[42px] px-2 rounded-xl border text-left flex flex-col justify-center ${
                      profile.id === p.id
                        ? 'bg-[#0b3550] border-[#38bdf8] text-[#7dd3fc]'
                        : 'bg-[#1e232d] border-[#343c4c] text-slate-200'
                    }`}
                  >
                    <span className="text-xs font-mono font-black leading-tight">{p.label}</span>
                    <span className="text-[10px] text-slate-400 leading-tight">
                      {p.depthMm}×{p.widthMm} mm · {p.weightKgPerM} kg/m
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-3">
            {item.kind === 'column' && (
              <>
                <TactileMmRow
                  label="Altura columna"
                  value={item.heightMm}
                  min={400}
                  allowNegative={false}
                  steps={[100, 500]}
                  onChange={(v) => stStore.updateStructure(item.id, { heightMm: v })}
                />
                <button
                  type="button"
                  aria-pressed={item.hasBasePlate !== false}
                  onClick={() => {
                    vibrate(8);
                    stStore.updateStructure(item.id, { hasBasePlate: item.hasBasePlate === false });
                  }}
                  className={`w-full min-h-[42px] rounded-xl border text-xs font-bold ${
                    item.hasBasePlate !== false
                      ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-200'
                      : 'bg-[#1e232d] border-[#343c4c] text-slate-300'
                  }`}
                >
                  Placa base con pernos: {item.hasBasePlate !== false ? 'Sí' : 'No'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    vibrate(12);
                    const f = stStore.addFootingForColumn(item.id);
                    if (f) usePipingStore.setState({ statusMessage: `Base ${f.tag} creada bajo ${item.tag} (EL ${Math.round(f.position[2])} mm).` });
                  }}
                  className="w-full min-h-[44px] rounded-xl bg-amber-500/15 border border-amber-400/60 text-xs font-bold text-amber-200 flex items-center justify-center gap-1.5"
                >
                  <Plus size={16} /> Crear Base H°A° debajo
                </button>
              </>
            )}

            {item.kind === 'beam' && (
              <>
                <TactileMmRow
                  label="Largo viga"
                  value={item.lengthMm}
                  min={400}
                  allowNegative={false}
                  steps={[200, 500]}
                  onChange={(v) => stStore.updateStructure(item.id, { lengthMm: v })}
                />
                <TactileMmRow
                  label="Cota TOS (EL)"
                  value={item.position[2]}
                  steps={[100, 500]}
                  onChange={(v) => updatePos(2, v)}
                />
                {selectedPortId && (
                  <button
                    type="button"
                    onClick={() => {
                      vibrate(10);
                      pipeStore.goToElevation(item.position[2], 'BOP');
                      useUiConfigStore.getState().setMobilePanel(null);
                    }}
                    className="w-full min-h-[44px] rounded-xl bg-emerald-500/15 border border-emerald-400/60 text-xs font-bold text-emerald-200"
                  >
                    Llevar boca activa a TOS ({Math.round(item.position[2])} mm BOP)
                  </button>
                )}
              </>
            )}

            {item.kind === 'brace' && (
              <>
                <TactileMmRow
                  label="Ancho vano"
                  value={item.lengthMm}
                  min={400}
                  allowNegative={false}
                  steps={[200, 500]}
                  onChange={(v) => stStore.updateStructure(item.id, { lengthMm: v })}
                />
                <TactileMmRow
                  label="Alto arriostre"
                  value={item.heightMm}
                  min={400}
                  allowNegative={false}
                  steps={[200, 500]}
                  onChange={(v) => stStore.updateStructure(item.id, { heightMm: v })}
                />
                <div className="grid grid-cols-2 gap-1.5">
                  {([
                    { id: 'x_brace', label: 'Cruz San Andrés (X)' },
                    { id: 'single', label: 'Diagonal simple (/)' }
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        vibrate(8);
                        stStore.updateStructure(item.id, { braceStyle: opt.id });
                      }}
                      className={`min-h-[42px] rounded-xl border text-xs font-bold ${
                        (item.braceStyle ?? 'x_brace') === opt.id
                          ? 'bg-[#0b3550] border-[#38bdf8] text-[#7dd3fc]'
                          : 'bg-[#1e232d] border-[#343c4c] text-slate-300'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </>
            )}

            {item.kind === 'footing' && (
              <>
                <TactileMmRow
                  label="Largo zapata X"
                  value={item.lengthMm}
                  min={500}
                  allowNegative={false}
                  steps={[100, 250]}
                  onChange={(v) => stStore.updateStructure(item.id, { lengthMm: v })}
                />
                <TactileMmRow
                  label="Ancho zapata Y"
                  value={item.widthMm}
                  min={500}
                  allowNegative={false}
                  steps={[100, 250]}
                  onChange={(v) => stStore.updateStructure(item.id, { widthMm: v })}
                />
                <TactileMmRow
                  label="Alto total (zapata + pedestal)"
                  value={item.heightMm}
                  min={300}
                  allowNegative={false}
                  steps={[100, 200]}
                  onChange={(v) => stStore.updateStructure(item.id, { heightMm: v })}
                />
                <TactileMmRow
                  label="Tope pedestal (EL)"
                  value={item.position[2]}
                  steps={[50, 200]}
                  onChange={(v) => updatePos(2, v)}
                />
              </>
            )}

            {item.kind === 'sleeper' && (
              <>
                <TactileMmRow
                  label="Largo durmiente"
                  value={item.lengthMm}
                  min={600}
                  allowNegative={false}
                  steps={[200, 500]}
                  onChange={(v) => stStore.updateStructure(item.id, { lengthMm: v })}
                />
                <TactileMmRow
                  label="Ancho durmiente"
                  value={item.widthMm}
                  min={200}
                  allowNegative={false}
                  steps={[50, 100]}
                  onChange={(v) => stStore.updateStructure(item.id, { widthMm: v })}
                />
                <TactileMmRow
                  label="Alto durmiente"
                  value={item.heightMm}
                  min={150}
                  allowNegative={false}
                  steps={[50, 100]}
                  onChange={(v) => stStore.updateStructure(item.id, { heightMm: v })}
                />
                <TactileMmRow
                  label="Tope apoyo TOS (EL)"
                  value={item.position[2]}
                  steps={[50, 100]}
                  onChange={(v) => updatePos(2, v)}
                />
                <button
                  type="button"
                  aria-pressed={item.steelCap !== false}
                  onClick={() => {
                    vibrate(8);
                    stStore.updateStructure(item.id, { steelCap: item.steelCap === false });
                  }}
                  className={`w-full min-h-[42px] rounded-xl border text-xs font-bold ${
                    item.steelCap !== false
                      ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-200'
                      : 'bg-[#1e232d] border-[#343c4c] text-slate-300'
                  }`}
                >
                  Chapa guía metálica superior: {item.steelCap !== false ? 'Sí' : 'No'}
                </button>
                {selectedPortId && (
                  <button
                    type="button"
                    onClick={() => {
                      vibrate(10);
                      pipeStore.goToElevation(item.position[2], 'BOP');
                      useUiConfigStore.getState().setMobilePanel(null);
                    }}
                    className="w-full min-h-[44px] rounded-xl bg-emerald-500/15 border border-emerald-400/60 text-xs font-bold text-emerald-200"
                  >
                    Llevar boca activa a este Sleeper ({Math.round(item.position[2])} mm BOP)
                  </button>
                )}
              </>
            )}
          </div>

          {supportsCount > 0 && (
            <button
              type="button"
              onClick={() => {
                vibrate(12);
                pipeStore.autoSnapAllSupports();
              }}
              className="w-full min-h-[44px] rounded-xl bg-yellow-500/15 border border-yellow-400/60 text-xs font-bold text-yellow-200 flex items-center justify-center gap-1.5"
            >
              <Anchor size={16} /> Auto-apoyar soportes cercanos
            </button>
          )}
        </>
      )}

      {tab === 'POSICION' && (
        <>
          <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-300">Tag</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                className={stepBtn}
                onClick={() => {
                  vibrate(8);
                  stStore.updateStructure(item.id, { tag: `${tagInfo.prefix}-${Math.max(1, tagInfo.num - 1)}` });
                }}
              >
                −1
              </button>
              <span className="min-h-[42px] px-3 rounded-xl bg-[#1b1f27] border border-sky-400/60 font-mono text-sm font-black text-sky-300 flex items-center">
                {item.tag}
              </span>
              <button
                type="button"
                className={stepBtn}
                onClick={() => {
                  vibrate(8);
                  stStore.updateStructure(item.id, { tag: `${tagInfo.prefix}-${tagInfo.num + 1}` });
                }}
              >
                +1
              </button>
            </div>
          </div>

          <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-3">
            <TactileMmRow label="Este (X)" value={item.position[0]} steps={[100, 500]} onChange={(v) => updatePos(0, v)} />
            <TactileMmRow label="Norte (Y)" value={item.position[1]} steps={[100, 500]} onChange={(v) => updatePos(1, v)} />
            <TactileMmRow label={zLabel} value={item.position[2]} steps={[100, 500]} onChange={(v) => updatePos(2, v)} />
          </div>

          <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-300">Orientación Z</span>
              <span className="font-mono text-sm font-black text-sky-300">{Math.round(item.rotationDeg)}°</span>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {[-90, -45, 45, 90].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => {
                    vibrate(8);
                    stStore.rotateStructure(item.id, d);
                  }}
                  className="min-h-[42px] rounded-xl bg-[#212631] border border-[#343c4c] text-xs font-mono font-bold text-slate-100 flex items-center justify-center gap-0.5"
                >
                  {d < 0 ? <RotateCcw size={12} /> : <RotateCw size={12} />}
                  {Math.abs(d)}°
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-300 flex items-center gap-1">
                <Repeat size={14} className="text-emerald-300" /> Repetir en serie
              </span>
              <div className="flex gap-1">
                {(['X', 'Y'] as const).map((ax) => (
                  <button
                    key={ax}
                    type="button"
                    onClick={() => {
                      vibrate(8);
                      setSeriesAxis(ax);
                    }}
                    className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-mono font-bold ${
                      seriesAxis === ax
                        ? 'bg-[#0696d7] border-[#7dd3fc] text-white'
                        : 'bg-[#1e232d] border-[#343c4c] text-slate-300'
                    }`}
                  >
                    +{ax}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {SERIES_STEPS.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    vibrate(8);
                    setSeriesStep(st);
                  }}
                  className={`min-h-[38px] rounded-lg border text-[11px] font-mono font-bold ${
                    seriesStep === st
                      ? 'bg-emerald-500 text-black border-emerald-200'
                      : 'bg-[#1e232d] border-[#343c4c] text-slate-200'
                  }`}
                >
                  {st / 1000}m
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  vibrate(10);
                  const added = stStore.repeatStructure(item.id, 1, seriesStep, seriesAxis);
                  if (added.length) {
                    usePipingStore.setState({ statusMessage: `${added[0].tag} creado a +${seriesStep} mm en ${seriesAxis}.` });
                  }
                }}
                className="min-h-[42px] rounded-xl bg-emerald-500/15 border border-emerald-400/60 text-xs font-bold text-emerald-200"
              >
                Repetir ×1
              </button>
              <button
                type="button"
                onClick={() => {
                  vibrate(12);
                  const added = stStore.repeatStructure(item.id, 3, seriesStep, seriesAxis);
                  if (added.length) {
                    usePipingStore.setState({
                      statusMessage: `${added.length} copias creadas cada ${seriesStep} mm en ${seriesAxis}.`
                    });
                  }
                }}
                className="min-h-[42px] rounded-xl bg-emerald-500/15 border border-emerald-400/60 text-xs font-bold text-emerald-200"
              >
                Repetir ×3
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                vibrate(8);
                pipeStore.focusStructure(item.id);
              }}
              className="min-h-[44px] rounded-xl bg-[#0b3550] border border-[#38bdf8]/60 text-xs font-bold text-[#7dd3fc] flex items-center justify-center gap-1.5"
            >
              <Focus size={16} /> Encuadrar
            </button>
            <button
              type="button"
              onClick={() => {
                vibrate(8);
                const copy = stStore.duplicateStructure(item.id);
                if (copy) usePipingStore.setState({ statusMessage: `${copy.tag} duplicado (+2000 mm en X).` });
              }}
              className="min-h-[44px] rounded-xl bg-[#212631] border border-[#343c4c] text-xs font-bold text-slate-100 flex items-center justify-center gap-1.5"
            >
              <Copy size={16} /> Duplicar
            </button>
            <button
              type="button"
              onClick={() => {
                vibrate(8);
                stStore.toggleVisible(item.id);
              }}
              className="min-h-[44px] rounded-xl bg-[#212631] border border-[#343c4c] text-xs font-bold text-slate-100 flex items-center justify-center gap-1.5"
            >
              {item.visible ? <EyeOff size={16} /> : <Eye size={16} />}
              {item.visible ? 'Ocultar' : 'Mostrar'}
            </button>
            <button
              type="button"
              onClick={() => {
                vibrate(15);
                stStore.removeStructure(item.id);
                usePipingStore.setState({ statusMessage: `Estructura ${item.tag} eliminada.` });
              }}
              className="min-h-[44px] rounded-xl bg-rose-950/60 border border-rose-500/60 text-xs font-bold text-rose-200 flex items-center justify-center gap-1.5"
            >
              <Trash2 size={16} /> Borrar
            </button>
          </div>
        </>
      )}
    </div>
  );

  if (docked) {
    return (
      <div className="flex flex-col min-h-0 flex-1" data-structure-editor>
        {header}
        {tabBar}
        {body}
      </div>
    );
  }

  return (
    <aside
      aria-label={`Editor de ${item.tag}`}
      data-structure-editor
      className="fixed z-40 top-16 left-1/2 -translate-x-1/2 w-[min(420px,92vw)] max-h-[76vh] flex flex-col bg-[#161a22]/97 backdrop-blur-xl border border-[#323946] rounded-2xl shadow-2xl pointer-events-auto"
    >
      {header}
      {tabBar}
      {body}
    </aside>
  );
};
