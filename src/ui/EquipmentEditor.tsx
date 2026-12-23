import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Factory,
  Focus,
  Link2,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Trash2,
  X
} from 'lucide-react';
import {
  EQUIPMENT_PRESETS,
  EquipmentNozzle,
  EquipmentRecord,
  NozzlePlacement,
  NozzlePlacementKind,
  equipmentDimensionLabels,
  isHorizontalCylindrical,
  nozzleWorldPose
} from '../core/equipment/equipmentCatalog';
import { useEquipmentStore } from '../store/useEquipmentStore';
import { usePipingStore } from '../store/usePipingStore';
import { useUiConfigStore } from '../store/useUiConfigStore';
import { usePhoneLayout, vibrate } from './useIsPhone';
import { TactileMmRow, tactileStepBtn as stepBtn } from './TactileInputs';

type EditorTab = 'POSICION' | 'MEDIDAS' | 'BOQUILLAS';

const TAG_PREFIXES = ['TK', 'V', 'P', 'E', 'C', 'AC', 'F', 'PR'];
const PRESSURE_CLASSES = ['150', '300', '600'];
const ANGLE_CHIPS = [0, 45, 90, 135, 180, 225, 270, 315];

const formatNd = (d: number) => {
  if (d === 0.5) return '1/2"';
  if (d === 0.75) return '3/4"';
  if (d === 1.25) return '1-1/4"';
  if (d === 1.5) return '1-1/2"';
  if (d === 2.5) return '2-1/2"';
  if (d === 3.5) return '3-1/2"';
  return `${d}"`;
};

function parseTag(tag: string): { prefix: string; num: number } {
  const m = tag.match(/^([A-Za-z]+)-(\d+)(.*)$/);
  if (!m) return { prefix: tag.replace(/[^A-Za-z]/g, '').toUpperCase() || 'EQ', num: 101 };
  return { prefix: m[1].toUpperCase(), num: parseInt(m[2], 10) };
}

function placementOptionsFor(eq: EquipmentRecord): { id: NozzlePlacementKind; label: string }[] {
  if (isHorizontalCylindrical(eq.kind)) {
    return [
      { id: 'radial', label: 'Radial' },
      { id: 'front_head', label: 'Cabezal +X' },
      { id: 'rear_head', label: 'Cabezal −X' },
      { id: 'custom', label: 'Manual' }
    ];
  }
  if (eq.kind === 'rectangular_tank') {
    return [
      { id: 'radial', label: 'Lateral' },
      { id: 'top_head', label: 'Tapa sup.' },
      { id: 'bottom_head', label: 'Fondo' },
      { id: 'front_head', label: 'Frente +X' },
      { id: 'rear_head', label: 'Fondo −X' },
      { id: 'custom', label: 'Manual' }
    ];
  }
  if (eq.kind === 'air_cooler') {
    return [
      { id: 'front_head', label: 'Colector +X' },
      { id: 'rear_head', label: 'Colector −X' },
      { id: 'bottom_head', label: 'Inferior' },
      { id: 'custom', label: 'Manual' }
    ];
  }
  if (eq.kind === 'centrifugal_pump') {
    return [{ id: 'custom', label: 'Manual' }];
  }
  return [
    { id: 'radial', label: 'Radial' },
    { id: 'top_head', label: 'Cabezal sup.' },
    { id: 'bottom_head', label: 'Cabezal inf.' },
    { id: 'custom', label: 'Manual' }
  ];
}

/**
 * Editor táctil de equipos de proceso y pipe racks (posición, medidas paramétricas y gestor de boquillas).
 * En teléfono se aloja dentro de `ContextDock` (`docked`); en escritorio flota sobre el visor.
 */
export const EquipmentEditor: React.FC<{ docked?: boolean }> = ({ docked = false }) => {
  const phone = usePhoneLayout();
  const selectedId = useEquipmentStore((s) => s.selectedEquipmentId);
  const items = useEquipmentStore((s) => s.items);
  const eq = selectedId ? items.find((item) => item.id === selectedId) : undefined;
  const graph = usePipingStore((s) => s.graph);
  usePipingStore((s) => s.version);
  const selectedPortId = usePipingStore((s) => s.selectedPortId);
  const specReader = usePipingStore((s) => s.specReader);
  const specCode = usePipingStore((s) => s.specCode);

  const [tab, setTab] = useState<EditorTab>('BOQUILLAS');
  const [expandedNozzleId, setExpandedNozzleId] = useState<string | null>(null);
  const [renamingTag, setRenamingTag] = useState(false);

  if (!eq || (docked ? !phone : phone)) return null;

  const eqStore = useEquipmentStore.getState();
  const pipeStore = usePipingStore.getState();
  const preset = EQUIPMENT_PRESETS[eq.kind];
  const activePort = selectedPortId ? graph.ports.get(selectedPortId) : undefined;
  const canConnectFromActive = Boolean(activePort && !activePort.connectedJointId && !activePort.nozzleConnection);
  const availableNds = specReader ? specReader.getAvailableNominalDiameters(specCode) : [0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 10, 12];
  const dimDefs = equipmentDimensionLabels(eq.kind);
  const tagInfo = parseTag(eq.tag);

  const updatePos = (idx: 0 | 1 | 2, val: number) => {
    const nextPos: [number, number, number] = [...eq.position];
    nextPos[idx] = val;
    eqStore.updateEquipment(eq.id, { position: nextPos });
  };

  const updateNozzlePlacement = (noz: EquipmentNozzle, patch: Partial<NozzlePlacement>) => {
    const current: NozzlePlacement = noz.placement ?? {
      kind: 'radial',
      axialMm: isHorizontalCylindrical(eq.kind) ? 0 : Math.round(eq.lengthMm * 0.5),
      angleDeg: 0,
      projectionMm: noz.projectionMm ?? 140
    };
    eqStore.updateNozzle(eq.id, noz.id, { placement: { ...current, ...patch } });
  };

  const header = (
    <div className="flex items-center gap-2.5 pl-3 pr-2 py-2 border-b border-[#2b313d] rounded-t-2xl shrink-0 bg-amber-500/10">
      <Factory size={24} className="text-amber-300 shrink-0" />
      <div className="flex flex-col min-w-0 flex-1">
        <span className="text-[15px] font-bold text-slate-100 leading-tight truncate">
          {eq.tag} <span className="text-xs font-normal text-amber-200/80">· {preset.label}</span>
        </span>
        <span className="text-xs text-slate-400 leading-tight truncate">
          {eq.kind === 'pipe_rack'
            ? `BOP ${(eq.beamLevelsMm ?? []).join(' / ')} mm`
            : `${eq.nozzles.length} boquilla${eq.nozzles.length === 1 ? '' : 's'} · EL ${Math.round(eq.position[2])} mm · ${Math.round(eq.rotationDeg)}°`}
        </span>
      </div>
      <button
        type="button"
        aria-label="Soltar equipo"
        onClick={() => {
          vibrate(8);
          eqStore.setSelectedEquipmentId(null);
        }}
        className="w-11 h-11 rounded-xl text-slate-300 active:bg-slate-700 flex items-center justify-center shrink-0"
      >
        <X size={20} />
      </button>
    </div>
  );

  const tabBar = (
    <div className="grid grid-cols-3 gap-1 px-2 pt-2 shrink-0" role="tablist">
      {([
        { id: 'POSICION', label: 'Posición' },
        { id: 'MEDIDAS', label: 'Medidas' },
        { id: 'BOQUILLAS', label: `Boquillas (${eq.nozzles.length})` }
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
      {tab === 'POSICION' && (
        <>
          <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-300">Tag</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className={stepBtn}
                  onClick={() => {
                    vibrate(8);
                    eqStore.updateEquipment(eq.id, { tag: `${tagInfo.prefix}-${Math.max(1, tagInfo.num - 1)}` });
                  }}
                  aria-label="Número de tag anterior"
                >
                  −1
                </button>
                <button
                  type="button"
                  onClick={() => {
                    vibrate(8);
                    setRenamingTag((v) => !v);
                  }}
                  className="min-h-[42px] px-3 rounded-xl bg-[#1b1f27] border border-amber-400/60 font-mono text-sm font-black text-amber-300"
                >
                  {eq.tag}
                </button>
                <button
                  type="button"
                  className={stepBtn}
                  onClick={() => {
                    vibrate(8);
                    eqStore.updateEquipment(eq.id, { tag: `${tagInfo.prefix}-${tagInfo.num + 1}` });
                  }}
                  aria-label="Número de tag siguiente"
                >
                  +1
                </button>
              </div>
            </div>
            {renamingTag && (
              <div className="space-y-1.5 pt-1 border-t border-[#2b313d]">
                <span className="text-[11px] text-slate-400">Prefijo rápido</span>
                <div className="grid grid-cols-4 gap-1">
                  {TAG_PREFIXES.map((pref) => (
                    <button
                      key={pref}
                      type="button"
                      onClick={() => {
                        vibrate(8);
                        eqStore.updateEquipment(eq.id, { tag: `${pref}-${tagInfo.num}` });
                      }}
                      className={`min-h-[38px] rounded-lg border text-xs font-mono font-bold ${
                        tagInfo.prefix === pref
                          ? 'bg-amber-500 text-black border-amber-200'
                          : 'bg-[#1e232d] text-slate-200 border-[#343c4c]'
                      }`}
                    >
                      {pref}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-3">
            <TactileMmRow label="Este (X)" value={eq.position[0]} steps={[100, 500]} onChange={(v) => updatePos(0, v)} />
            <TactileMmRow label="Norte (Y)" value={eq.position[1]} steps={[100, 500]} onChange={(v) => updatePos(1, v)} />
            <TactileMmRow label="Elevación (Z)" value={eq.position[2]} steps={[100, 500]} onChange={(v) => updatePos(2, v)} />
          </div>

          <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-300">Orientación Z</span>
              <span className="font-mono text-sm font-black text-sky-300">{Math.round(eq.rotationDeg)}°</span>
            </div>
            <div className="grid grid-cols-6 gap-1">
              {[-90, -45, -15, 15, 45, 90].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => {
                    vibrate(8);
                    eqStore.rotateEquipment(eq.id, d);
                  }}
                  className="min-h-[42px] rounded-xl bg-[#212631] border border-[#343c4c] text-[11px] font-mono font-bold text-slate-100 active:bg-[#2b3240] flex items-center justify-center gap-0.5"
                >
                  {d < 0 ? <RotateCcw size={12} /> : <RotateCw size={12} />}
                  {Math.abs(d)}°
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                vibrate(8);
                pipeStore.focusEquipment(eq.id);
              }}
              className="min-h-[44px] rounded-xl bg-[#0b3550] border border-[#38bdf8]/60 text-xs font-bold text-[#7dd3fc] flex items-center justify-center gap-1.5"
            >
              <Focus size={16} /> Encuadrar
            </button>
            <button
              type="button"
              onClick={() => {
                vibrate(8);
                const copy = eqStore.duplicateEquipment(eq.id);
                if (copy) usePipingStore.setState({ statusMessage: `${copy.tag} duplicado (+2600 mm en X).` });
              }}
              className="min-h-[44px] rounded-xl bg-[#212631] border border-[#343c4c] text-xs font-bold text-slate-100 flex items-center justify-center gap-1.5"
            >
              <Copy size={16} /> Duplicar
            </button>
            <button
              type="button"
              onClick={() => {
                vibrate(8);
                eqStore.toggleVisible(eq.id);
              }}
              className="min-h-[44px] rounded-xl bg-[#212631] border border-[#343c4c] text-xs font-bold text-slate-100 flex items-center justify-center gap-1.5"
            >
              {eq.visible ? <EyeOff size={16} /> : <Eye size={16} />}
              {eq.visible ? 'Ocultar' : 'Mostrar'}
            </button>
            <button
              type="button"
              onClick={() => {
                vibrate(15);
                eqStore.removeEquipment(eq.id);
                usePipingStore.setState({ statusMessage: `Equipo ${eq.tag} eliminado.` });
              }}
              className="min-h-[44px] rounded-xl bg-rose-950/60 border border-rose-500/60 text-xs font-bold text-rose-200 flex items-center justify-center gap-1.5"
            >
              <Trash2 size={16} /> Borrar
            </button>
          </div>
        </>
      )}

      {tab === 'MEDIDAS' && (
        <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-2.5 space-y-3">
          {dimDefs.map((def) => {
            const current = def.key === 'heightMm' ? eq.heightMm ?? 1500 : eq[def.key];
            return (
              <TactileMmRow
                key={def.key}
                label={def.label}
                value={current}
                min={def.min}
                allowNegative={false}
                steps={[def.step, def.step * 2]}
                onChange={(val) => eqStore.updateEquipment(eq.id, { [def.key]: val })}
              />
            );
          })}

          {eq.kind === 'pipe_rack' && (
            <div className="pt-2 border-t border-[#2b313d] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-300">Niveles BOP del rack</span>
                <button
                  type="button"
                  onClick={() => {
                    vibrate(8);
                    const levels = eq.beamLevelsMm ?? [3000, 4200];
                    const nextLvl = levels.length ? Math.max(...levels) + 1200 : 3000;
                    eqStore.updateEquipment(eq.id, {
                      beamLevelsMm: [...levels, nextLvl],
                      elevationMm: Math.max(eq.elevationMm, nextLvl + 200)
                    });
                  }}
                  className="min-h-[38px] px-2.5 rounded-lg bg-emerald-500/15 border border-emerald-400/60 text-xs font-bold text-emerald-200 flex items-center gap-1"
                >
                  <Plus size={14} /> Nivel
                </button>
              </div>
              {(eq.beamLevelsMm ?? []).map((lvl, idx) => (
                <div key={idx} className="rounded-lg bg-[#181c24] border border-[#2e3543] p-2 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono font-bold text-emerald-300">
                      N{idx + 1} · BOP {Math.round(eq.position[2] + lvl)} mm
                    </span>
                    <button
                      type="button"
                      disabled={(eq.beamLevelsMm?.length ?? 0) <= 1}
                      onClick={() => {
                        vibrate(8);
                        const next = (eq.beamLevelsMm ?? []).filter((_, i) => i !== idx);
                        eqStore.updateEquipment(eq.id, { beamLevelsMm: next });
                      }}
                      className="min-h-[36px] px-2 rounded-lg bg-[#252a34] border border-rose-500/40 text-xs text-rose-200 disabled:opacity-35"
                    >
                      Quitar
                    </button>
                  </div>
                  <TactileMmRow
                    label={`Altura relativa N${idx + 1}`}
                    value={lvl}
                    min={500}
                    allowNegative={false}
                    steps={[100, 500]}
                    onChange={(v) => {
                      const next = [...(eq.beamLevelsMm ?? [])];
                      next[idx] = v;
                      next.sort((a, b) => a - b);
                      eqStore.updateEquipment(eq.id, {
                        beamLevelsMm: next,
                        elevationMm: Math.max(eq.elevationMm, v + 200)
                      });
                    }}
                  />
                </div>
              ))}
            </div>
          )}

          {eq.nozzles.length > 0 && (
            <p className="text-[11px] text-slate-400">
              Al cambiar las medidas, las boquillas paramétricas se reposicionan automáticamente sobre la pared o el cabezal.
            </p>
          )}
        </div>
      )}

      {tab === 'BOQUILLAS' && (
        <div className="space-y-2">
          {eq.kind === 'pipe_rack' ? (
            <div className="rounded-xl bg-[#111419] border border-[#2b313d] p-3 text-xs text-slate-300 space-y-2">
              <p>Los Pipe Racks no llevan boquillas. Tocá un nivel para llevar la boca activa a su BOP:</p>
              <div className="flex flex-wrap gap-1.5">
                {(eq.beamLevelsMm ?? []).map((lvl, idx) => {
                  const absBop = eq.position[2] + lvl;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        vibrate(10);
                        pipeStore.goToElevation(absBop, 'BOP');
                        useUiConfigStore.getState().setMobilePanel(null);
                      }}
                      className="min-h-[42px] px-3 rounded-xl bg-emerald-500/15 border border-emerald-400/60 text-xs font-mono font-bold text-emerald-200"
                    >
                      N{idx + 1} · BOP {Math.round(absBop)} mm
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <>
              {eq.nozzles.map((noz) => {
                const connected = Boolean(graph.findPortAtNozzle(eq.id, noz.id));
                const expanded = expandedNozzleId === noz.id;
                const pose = nozzleWorldPose(eq, noz);
                const placement: NozzlePlacement = noz.placement ?? {
                  kind: 'custom',
                  axialMm: 0,
                  angleDeg: 0,
                  projectionMm: noz.projectionMm ?? 140
                };
                const cls = noz.pressureClass || '150';

                return (
                  <div
                    key={noz.id}
                    className={`rounded-xl border p-2 space-y-2 ${
                      connected ? 'bg-emerald-950/20 border-emerald-500/50' : 'bg-[#111419] border-[#2e3543]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-sm font-black text-amber-300 truncate">{noz.tag}</span>
                          <span className="font-mono text-xs font-bold text-slate-200">{formatNd(noz.nominalDiameter)}</span>
                          <span className="text-[10px] font-mono text-slate-400">{cls}#</span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                              connected
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
                                : 'bg-sky-500/15 text-sky-300 border-sky-400/40'
                            }`}
                          >
                            {connected ? 'Conectada' : 'Libre'}
                          </span>
                        </div>
                        <span className="block text-[10px] font-mono text-slate-400">
                          EL {Math.round(pose.position.z)} · Proy {Math.round(noz.projectionMm ?? 140)} mm
                        </span>
                      </div>
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => {
                          vibrate(8);
                          setExpandedNozzleId(expanded ? null : noz.id);
                        }}
                        className="min-h-[40px] px-2.5 rounded-xl bg-[#212631] border border-[#343c4c] text-xs font-bold text-slate-100 flex items-center gap-1 shrink-0"
                      >
                        Editar
                        {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </button>
                    </div>

                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          vibrate(12);
                          pipeStore.startFromNozzle(
                            pose.position,
                            pose.direction,
                            noz.nominalDiameter,
                            `${eq.tag} · ${noz.tag}`,
                            {
                              equipmentId: eq.id,
                              equipmentTag: eq.tag,
                              nozzleId: noz.id,
                              nozzleTag: noz.tag,
                              pressureClass: cls
                            }
                          );
                          useUiConfigStore.getState().setMobilePanel(null);
                        }}
                        className="flex-1 min-h-[42px] rounded-xl bg-[#0b3550] border border-[#38bdf8]/70 text-xs font-bold text-[#7dd3fc] flex items-center justify-center gap-1"
                      >
                        <Play size={14} /> {connected ? 'Seguir línea' : 'Salir de acá'}
                      </button>
                      {canConnectFromActive && !connected && (
                        <button
                          type="button"
                          onClick={() => {
                            vibrate(12);
                            pipeStore.pickConnectTargetNozzle({
                              equipmentId: eq.id,
                              equipmentTag: eq.tag,
                              nozzleId: noz.id,
                              nozzleTag: noz.tag,
                              nominalDiameter: noz.nominalDiameter,
                              pressureClass: cls,
                              position: [pose.position.x, pose.position.y, pose.position.z],
                              direction: [pose.direction.x, pose.direction.y, pose.direction.z]
                            });
                            useUiConfigStore.getState().setMobilePanel(null);
                          }}
                          className="flex-1 min-h-[42px] rounded-xl bg-fuchsia-600/25 border border-fuchsia-400/70 text-xs font-bold text-fuchsia-200 flex items-center justify-center gap-1"
                        >
                          <Link2 size={14} /> Conectar acá
                        </button>
                      )}
                    </div>

                    {expanded && (
                      <div className="pt-2 border-t border-[#2e3543] space-y-2.5">
                        <div className="flex flex-wrap gap-1">
                          {placementOptionsFor(eq).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                vibrate(8);
                                updateNozzlePlacement(noz, { kind: opt.id });
                              }}
                              className={`min-h-[36px] px-2.5 rounded-lg border text-[11px] font-bold ${
                                placement.kind === opt.id
                                  ? 'bg-[#0696d7] border-[#7dd3fc] text-white'
                                  : 'bg-[#1e232d] border-[#343c4c] text-slate-300'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <label className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-400 font-bold">Diámetro ND</span>
                            <select
                              value={noz.nominalDiameter}
                              onChange={(e) => {
                                vibrate(8);
                                eqStore.updateNozzle(eq.id, noz.id, { nominalDiameter: Number(e.target.value) });
                              }}
                              className="min-h-[42px] rounded-xl bg-[#181c24] border border-[#343c4c] px-2 text-sm font-bold text-emerald-300 outline-none"
                            >
                              {availableNds.map((d) => (
                                <option key={d} value={d} className="bg-[#161920] text-slate-100">
                                  {formatNd(d)}
                                </option>
                              ))}
                            </select>
                          </label>
                          <div className="flex flex-col gap-1">
                            <span className="text-[11px] text-slate-400 font-bold">Clase</span>
                            <div className="grid grid-cols-3 gap-1">
                              {PRESSURE_CLASSES.map((c) => (
                                <button
                                  key={c}
                                  type="button"
                                  onClick={() => {
                                    vibrate(8);
                                    eqStore.updateNozzle(eq.id, noz.id, { pressureClass: c });
                                  }}
                                  className={`min-h-[42px] rounded-xl border text-xs font-mono font-bold ${
                                    cls === c
                                      ? 'bg-amber-500 text-black border-amber-200'
                                      : 'bg-[#1e232d] border-[#343c4c] text-slate-200'
                                  }`}
                                >
                                  {c}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {placement.kind !== 'custom' && (
                          <>
                            {(placement.kind === 'radial' || eq.kind === 'rectangular_tank') && (
                              <TactileMmRow
                                label={isHorizontalCylindrical(eq.kind) ? 'Posición axial X' : 'Altura en virola'}
                                value={placement.axialMm}
                                min={isHorizontalCylindrical(eq.kind) ? -eq.lengthMm / 2 : 0}
                                allowNegative={isHorizontalCylindrical(eq.kind)}
                                steps={[100, 300]}
                                onChange={(v) => updateNozzlePlacement(noz, { axialMm: v })}
                              />
                            )}
                            {placement.kind === 'radial' && (
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between">
                                  <span className="text-xs font-bold text-slate-300">Ángulo polar</span>
                                  <span className="font-mono text-sm font-black text-sky-300">
                                    {Math.round(((placement.angleDeg % 360) + 360) % 360)}°
                                  </span>
                                </div>
                                <div className="grid grid-cols-4 gap-1">
                                  {ANGLE_CHIPS.map((a) => (
                                    <button
                                      key={a}
                                      type="button"
                                      onClick={() => {
                                        vibrate(8);
                                        updateNozzlePlacement(noz, { angleDeg: a });
                                      }}
                                      className={`min-h-[38px] rounded-lg border text-xs font-mono font-bold ${
                                        Math.round(((placement.angleDeg % 360) + 360) % 360) === a
                                          ? 'bg-[#0696d7] border-[#7dd3fc] text-white'
                                          : 'bg-[#212631] border-[#343c4c] text-slate-200'
                                      }`}
                                    >
                                      {a}°
                                    </button>
                                  ))}
                                </div>
                                <div className="grid grid-cols-2 gap-1">
                                  <button
                                    type="button"
                                    className={stepBtn}
                                    onClick={() => {
                                      vibrate(8);
                                      updateNozzlePlacement(noz, { angleDeg: placement.angleDeg - 15 });
                                    }}
                                  >
                                    −15°
                                  </button>
                                  <button
                                    type="button"
                                    className={stepBtn}
                                    onClick={() => {
                                      vibrate(8);
                                      updateNozzlePlacement(noz, { angleDeg: placement.angleDeg + 15 });
                                    }}
                                  >
                                    +15°
                                  </button>
                                </div>
                              </div>
                            )}
                          </>
                        )}

                        <TactileMmRow
                          label="Proyección"
                          value={noz.projectionMm ?? 140}
                          min={40}
                          allowNegative={false}
                          steps={[25, 100]}
                          onChange={(v) => eqStore.updateNozzle(eq.id, noz.id, { projectionMm: v })}
                        />

                        <button
                          type="button"
                          onClick={() => {
                            vibrate(12);
                            eqStore.removeNozzle(eq.id, noz.id);
                            if (expandedNozzleId === noz.id) setExpandedNozzleId(null);
                          }}
                          className="w-full min-h-[42px] rounded-xl bg-rose-950/50 border border-rose-500/50 text-xs font-bold text-rose-200 flex items-center justify-center gap-1.5"
                        >
                          <Trash2 size={14} /> Quitar boquilla {noz.tag}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  vibrate(10);
                  const created = eqStore.addNozzle(eq.id);
                  if (created) setExpandedNozzleId(created.id);
                }}
                className="w-full min-h-[44px] rounded-xl bg-amber-500/15 border border-amber-400/60 text-xs font-bold text-amber-200 flex items-center justify-center gap-1.5"
              >
                <Plus size={16} /> Nueva boquilla
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );

  if (docked) {
    return (
      <div className="flex flex-col min-h-0 flex-1" data-equipment-editor>
        {header}
        {tabBar}
        {body}
      </div>
    );
  }

  return (
    <aside
      aria-label={`Editor de ${eq.tag}`}
      data-equipment-editor
      className="fixed z-40 top-16 left-1/2 -translate-x-1/2 w-[min(420px,92vw)] max-h-[76vh] flex flex-col bg-[#161a22]/97 backdrop-blur-xl border border-[#323946] rounded-2xl shadow-2xl pointer-events-auto"
    >
      {header}
      {tabBar}
      {body}
    </aside>
  );
};
