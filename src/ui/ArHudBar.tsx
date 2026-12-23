import React from 'react';
import {
  Camera,
  ClipboardCheck,
  Compass,
  Grid,
  Lock,
  RefreshCw,
  Unlock,
  X
} from 'lucide-react';
import { useProjectStore } from '../store/useProjectStore';
import { useUiConfigStore } from '../store/useUiConfigStore';
import { usePhoneLayout, vibrate } from './useIsPhone';

export type ArCameraStatus = 'idle' | 'live' | 'fallback';

interface ArHudBarProps {
  cameraStatus: ArCameraStatus;
  onFlipCamera: () => void;
  onToggleGyro: () => void;
  onCalibrateGyro: () => void;
  onCapturePhoto: () => void;
}

const OPACITY_PRESETS: { value: number; label: string }[] = [
  { value: 0.4, label: '40%' },
  { value: 0.65, label: '65%' },
  { value: 0.85, label: '85%' },
  { value: 1, label: '100%' }
];

/**
 * HUD táctil del modo Cámara / Realidad Aumentada en obra.
 * Cero <input type="number">: usa botones grandes >= 40 px y presets de opacidad.
 */
export const ArHudBar: React.FC<ArHudBarProps> = ({
  cameraStatus,
  onFlipCamera,
  onToggleGyro,
  onCalibrateGyro,
  onCapturePhoto
}) => {
  const phone = usePhoneLayout();
  const arMode = useUiConfigStore((s) => s.arMode);
  const arOpacity = useUiConfigStore((s) => s.arOpacity);
  const arShowGrid = useUiConfigStore((s) => s.arShowGrid);
  const arLocked = useUiConfigStore((s) => s.arLocked);
  const arGyroEnabled = useUiConfigStore((s) => s.arGyroEnabled);
  const qaView = useProjectStore((s) => s.qaView);

  if (!arMode) return null;

  const ui = useUiConfigStore.getState();

  return (
    <div
      data-ar-hud
      className="fixed left-2 right-2 z-20 flex flex-col items-center gap-1.5 pointer-events-none select-none"
      style={{ bottom: phone ? 66 : 16 }}
    >
      <div className="pointer-events-auto max-w-full flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-2 rounded-2xl bg-[#11151d]/92 backdrop-blur-md border border-sky-400/50 shadow-2xl">
        {/* Estado de cámara */}
        <span
          className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-[10px] font-mono font-bold border ${
            cameraStatus === 'live'
              ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
              : 'bg-amber-500/20 border-amber-400/60 text-amber-200'
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full ${
              cameraStatus === 'live' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
            }`}
          />
          {cameraStatus === 'live' ? 'AR EN VIVO' : 'AR SIMULADO'}
        </span>

        {/* Opacidad táctil */}
        <div className="flex items-center gap-1 bg-[#1b212d] border border-[#323b4d] rounded-xl p-0.5">
          {OPACITY_PRESETS.map((p) => {
            const active = Math.abs(arOpacity - p.value) < 0.04;
            return (
              <button
                key={p.label}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  vibrate(6);
                  ui.setArOpacity(p.value);
                }}
                className={`min-h-[34px] px-2 rounded-lg text-[10px] font-mono font-bold ${
                  active ? 'bg-[#0696d7] text-white' : 'text-slate-300'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Acciones táctiles */}
        <button
          type="button"
          onClick={() => {
            vibrate(8);
            onFlipCamera();
          }}
          className="min-h-[40px] px-2.5 rounded-xl bg-[#1f2633] border border-[#3a4457] text-slate-200 text-[11px] font-bold inline-flex items-center gap-1 active:scale-95"
          title="Cambiar cámara trasera/frontal"
        >
          <RefreshCw size={15} />
          Cám.
        </button>

        <button
          type="button"
          aria-pressed={arLocked}
          onClick={() => {
            vibrate(10);
            ui.toggleArLocked();
          }}
          className={`min-h-[40px] px-2.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 active:scale-95 ${
            arLocked
              ? 'bg-amber-500/25 border-amber-400 text-amber-200'
              : 'bg-[#1f2633] border-[#3a4457] text-slate-200'
          }`}
          title="Fijar alineación 3D para tocar piezas sin mover la cámara"
        >
          {arLocked ? <Lock size={15} /> : <Unlock size={15} />}
          {arLocked ? 'Fijo' : 'Libre'}
        </button>

        <button
          type="button"
          aria-pressed={arGyroEnabled}
          onClick={() => {
            vibrate(8);
            onToggleGyro();
          }}
          className={`min-h-[40px] px-2.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 active:scale-95 ${
            arGyroEnabled
              ? 'bg-sky-500/25 border-sky-400 text-sky-200'
              : 'bg-[#1f2633] border-[#3a4457] text-slate-200'
          }`}
          title="Seguir orientación del teléfono con giroscopio"
        >
          <Compass size={15} />
          Giro
        </button>

        {arGyroEnabled && (
          <button
            type="button"
            onClick={() => {
              vibrate(10);
              onCalibrateGyro();
            }}
            className="min-h-[40px] px-2.5 rounded-xl bg-sky-600/30 border border-sky-400/70 text-sky-100 text-[11px] font-bold active:scale-95"
          >
            Calibrar
          </button>
        )}

        <button
          type="button"
          aria-pressed={arShowGrid}
          onClick={() => {
            vibrate(6);
            ui.toggleArShowGrid();
          }}
          className={`min-h-[40px] px-2.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 active:scale-95 ${
            arShowGrid
              ? 'bg-[#0b3550] border-sky-400 text-sky-200'
              : 'bg-[#1f2633] border-[#3a4457] text-slate-200'
          }`}
          title="Mostrar u ocultar grilla 3D"
        >
          <Grid size={15} />
          Grilla
        </button>

        <button
          type="button"
          aria-pressed={qaView}
          onClick={() => {
            vibrate(8);
            useProjectStore.getState().toggleQaView();
          }}
          className={`min-h-[40px] px-2.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 active:scale-95 ${
            qaView
              ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
              : 'bg-[#1f2633] border-[#3a4457] text-slate-200'
          }`}
          title="Colorear spools por etapa QA/QC sobre la cámara"
        >
          <ClipboardCheck size={15} />
          QA
        </button>

        <button
          type="button"
          onClick={() => {
            vibrate(12);
            onCapturePhoto();
          }}
          className="min-h-[40px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 border border-emerald-300/60 text-white text-[11px] font-extrabold inline-flex items-center gap-1.5 active:scale-95"
          title="Guardar foto compuesta AR como Nota de Campo"
        >
          <Camera size={15} />
          Nota AR
        </button>

        <button
          type="button"
          onClick={() => {
            vibrate(8);
            ui.setArMode(false);
          }}
          className="min-h-[40px] px-2.5 rounded-xl bg-rose-600/25 border border-rose-400/60 text-rose-200 text-[11px] font-bold inline-flex items-center gap-1 active:scale-95"
        >
          <X size={15} />
          Salir AR
        </button>
      </div>
    </div>
  );
};
