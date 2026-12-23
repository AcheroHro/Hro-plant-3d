import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Flashlight,
  FlashlightOff,
  Image as ImageIcon,
  QrCode,
  RefreshCw,
  Wrench,
  X
} from 'lucide-react';
import { Modal } from './Modal';
import {
  decodeQrFromRgba,
  parseSpoolQrPayload,
  QA_STAGE_LABEL,
  QA_STAGE_ORDER,
  QaStage,
  resolveSpoolQa
} from '../core/qa/spoolQa';
import { computeSpools } from '../core/spools/spoolEngine';
import { usePipingStore } from '../store/usePipingStore';
import { useProjectStore } from '../store/useProjectStore';
import { colorHexCss, QA_STAGE_COLORS } from '../viewport/spoolColors';
import { vibrate } from './useIsPhone';

interface TorchTrackCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
}

interface TorchConstraintSet extends MediaTrackConstraintSet {
  torch?: boolean;
}

/**
 * Escáner QR táctil con cámara trasera (`jsqr`), fallback por foto/imagen y tarjeta rápida
 * para avanzar el estado QA/QC (*Pendiente → Cortado → Soldado → RX → Montado*) al escanear un spool.
 */
export const QrScannerModal: React.FC = () => {
  const isOpen = useProjectStore((s) => s.isQrScannerOpen);
  const setQrScannerOpen = useProjectStore((s) => s.setQrScannerOpen);
  const spoolQa = useProjectStore((s) => s.spoolQa);
  const weldLog = useProjectStore((s) => s.weldLog);
  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);

  const videoRef = useRef<HTMLVideoElement>(null);
  const scanCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [camState, setCamState] = useState<'loading' | 'live' | 'unavailable'>('loading');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [foundSpoolId, setFoundSpoolId] = useState<string | null>(null);
  const [inspector, setInspector] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const spoolData = useMemo(() => {
    const res = computeSpools(graph);
    const resolved = resolveSpoolQa(graph, res, spoolQa, weldLog);
    return { res, resolved, ids: res.spools.map((s) => s.id) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, version, spoolQa, weldLog]);

  const idsRef = useRef<string[]>(spoolData.ids);
  idsRef.current = spoolData.ids;

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setTorchOn(false);
    setTorchSupported(false);
  };

  const handleDecoded = async (raw: string) => {
    const parsed = parseSpoolQrPayload(raw, idsRef.current);
    if (!parsed) {
      setNotice(`QR leído ("${raw.slice(0, 48)}"), pero no coincide con ningún spool.`);
      return;
    }
    vibrate(25);
    setNotice(null);
    const ok = await useProjectStore.getState().openSpool(parsed, false);
    if (!ok) {
      setNotice(`Spool ${parsed} no encontrado en los proyectos guardados de este equipo.`);
      return;
    }
    stopStream();
    setFoundSpoolId(parsed);
  };

  useEffect(() => {
    if (!isOpen || foundSpoolId) {
      stopStream();
      return;
    }

    let active = true;
    let rafId = 0;
    let lastScan = 0;
    setCamState('loading');

    const start = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        if (active) setCamState('unavailable');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        const caps = track?.getCapabilities?.() as TorchTrackCapabilities | undefined;
        setTorchSupported(Boolean(caps?.torch));

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => undefined);
        }
        setCamState('live');

        const tick = (ts: number) => {
          if (!active) return;
          if (ts - lastScan >= 85 && video && video.readyState >= 2 && video.videoWidth > 0) {
            lastScan = ts;
            const c = scanCanvasRef.current;
            if (c) {
              const scale = Math.min(1, 640 / video.videoWidth);
              const w = Math.max(1, Math.round(video.videoWidth * scale));
              const h = Math.max(1, Math.round(video.videoHeight * scale));
              if (c.width !== w || c.height !== h) {
                c.width = w;
                c.height = h;
              }
              const ctx = c.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, w, h);
                const img = ctx.getImageData(0, 0, w, h);
                const decoded = decodeQrFromRgba(img.data, w, h);
                if (decoded) {
                  void handleDecoded(decoded);
                  return;
                }
              }
            }
          }
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch {
        if (active) setCamState('unavailable');
      }
    };

    void start();
    return () => {
      active = false;
      if (rafId) cancelAnimationFrame(rafId);
      stopStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, facing, foundSpoolId]);

  if (!isOpen) return null;

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as TorchConstraintSet] });
      setTorchOn(next);
    } catch {
      setNotice('Este equipo no permitió encender la linterna.');
    }
  };

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const c = scanCanvasRef.current ?? document.createElement('canvas');
      const scale = Math.min(1, 1024 / Math.max(img.width, img.height, 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h);
        const decoded = decodeQrFromRgba(data.data, w, h);
        if (decoded) {
          void handleDecoded(decoded);
        } else {
          setNotice('No se detectó ningún código QR legible en la imagen.');
        }
      }
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setNotice('No se pudo leer la imagen elegida.');
    };
    img.src = url;
  };

  const close = () => {
    stopStream();
    setFoundSpoolId(null);
    setNotice(null);
    setQrScannerOpen(false);
  };

  const foundSpool = foundSpoolId ? spoolData.res.spools.find((s) => s.id === foundSpoolId) ?? null : null;
  const foundQa = foundSpoolId ? spoolData.resolved.get(foundSpoolId) ?? null : null;
  const currentStage: QaStage = foundQa?.stage ?? 'PENDIENTE';

  const viewFoundIn3d = () => {
    if (!foundSpool) return;
    vibrate(10);
    useProjectStore.getState().toggleQaView(true);
    usePipingStore.getState().focusComponent(foundSpool.componentIds[0], foundSpool.componentIds);
    usePipingStore.getState().setSelectedComponentId(foundSpool.componentIds[0]);
    close();
  };

  const openFoundWelds = () => {
    if (!foundSpoolId) return;
    vibrate(10);
    useProjectStore.setState({ spoolRequest: foundSpoolId });
    usePipingStore.setState({ isSpoolsOpen: true });
    close();
  };

  return (
    <Modal label="Escáner QR de spools" onClose={close}>
      <div className="w-full max-w-md bg-[#181c24] border border-sky-500/50 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-4 py-3 bg-[#202632] border-b border-[#343c4c] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <QrCode size={22} className="text-sky-300 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-100 leading-tight">
                {foundSpoolId ? 'Spool escaneado' : 'Escanear QR de spool'}
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                {foundSpoolId ? foundSpoolId : 'Apuntá al código QR del plano isométrico o etiqueta'}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Cerrar escáner QR"
            onClick={close}
            className="w-10 h-10 rounded-xl bg-[#2a3140] border border-[#3f485a] text-slate-200 flex items-center justify-center shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        <canvas ref={scanCanvasRef} className="hidden" />
        <input ref={fileRef} type="file" accept="image/*" onChange={handleImagePick} className="hidden" />

        {!foundSpoolId ? (
          <div className="p-3 space-y-3 overflow-y-auto">
            <div className="relative aspect-[4/3] w-full rounded-xl overflow-hidden bg-slate-950 border border-[#343c4c]">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className={`w-full h-full object-cover ${camState === 'live' ? 'opacity-100' : 'opacity-0'}`}
              />
              {camState === 'live' && (
                <div aria-hidden className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-48 h-48 rounded-2xl border-2 border-sky-400/90 shadow-[0_0_0_999px_rgba(2,6,23,0.45)]" />
                </div>
              )}
              {camState === 'loading' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-300 text-xs p-4 text-center">
                  <Camera size={28} className="text-sky-400 animate-pulse" />
                  <span>Abriendo cámara...</span>
                </div>
              )}
              {camState === 'unavailable' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-300 text-xs p-4 text-center">
                  <Camera size={28} className="text-amber-400" />
                  <span className="font-bold text-amber-200">Cámara no disponible en este dispositivo o permiso denegado.</span>
                  <span className="text-slate-400">Podés leer una foto o captura de un QR desde la galería.</span>
                </div>
              )}
            </div>

            {notice && (
              <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/40 rounded-xl px-3 py-2">
                {notice}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="min-h-[44px] px-3 rounded-xl bg-sky-600/25 border border-sky-400/60 text-sky-100 text-xs font-bold inline-flex items-center justify-center gap-1.5 active:scale-95"
              >
                <ImageIcon size={16} />
                Leer foto / QR
              </button>
              <button
                type="button"
                onClick={() => {
                  vibrate(8);
                  setFacing((f) => (f === 'environment' ? 'user' : 'environment'));
                }}
                className="min-h-[44px] px-3 rounded-xl bg-[#232936] border border-[#3a4354] text-slate-200 text-xs font-bold inline-flex items-center justify-center gap-1.5 active:scale-95"
              >
                <RefreshCw size={16} />
                Girar cámara
              </button>
            </div>

            {torchSupported && (
              <button
                type="button"
                onClick={() => void toggleTorch()}
                className={`w-full min-h-[42px] rounded-xl border text-xs font-bold inline-flex items-center justify-center gap-1.5 ${
                  torchOn
                    ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                    : 'bg-[#232936] border-[#3a4354] text-slate-200'
                }`}
              >
                {torchOn ? <FlashlightOff size={16} /> : <Flashlight size={16} />}
                {torchOn ? 'Apagar linterna' : 'Encender linterna'}
              </button>
            )}

            {spoolData.ids.length > 0 && (
              <div className="pt-2 border-t border-[#2c3444] space-y-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  O elegí un spool del proyecto activo
                </span>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {spoolData.ids.map((id) => {
                    const st = spoolData.resolved.get(id)?.stage ?? 'PENDIENTE';
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          vibrate(8);
                          stopStream();
                          setFoundSpoolId(id);
                        }}
                        className="min-h-[34px] px-2.5 rounded-lg bg-[#232936] border border-[#3a4354] text-[11px] font-mono font-bold text-amber-200 inline-flex items-center gap-1.5"
                      >
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ background: colorHexCss(QA_STAGE_COLORS[st]) }}
                        />
                        {id}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="p-4 space-y-3 overflow-y-auto">
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/50 p-3 flex items-center gap-2.5">
              <CheckCircle2 size={24} className="text-emerald-300 shrink-0" />
              <div className="min-w-0">
                <div className="text-sm font-mono font-black text-amber-200 truncate">{foundSpoolId}</div>
                <div className="text-xs text-emerald-200">
                  Estado QA: <strong>{QA_STAGE_LABEL[currentStage]}</strong>
                  {foundQa?.autoFromWelds ? ' (inferido desde soldaduras)' : ''}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-bold text-slate-300">Actualizar etapa QA/QC</span>
              <div className="grid grid-cols-2 gap-1.5">
                {QA_STAGE_ORDER.map((stage) => {
                  const active = currentStage === stage;
                  const hex = colorHexCss(QA_STAGE_COLORS[stage]);
                  return (
                    <button
                      key={stage}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        vibrate(12);
                        void useProjectStore.getState().setSpoolQaStage(foundSpoolId, stage, { inspector });
                      }}
                      className={`min-h-[48px] px-3 rounded-xl border text-xs font-extrabold transition-transform active:scale-95 ${
                        stage === 'MONTADO' ? 'col-span-2' : ''
                      }`}
                      style={
                        active
                          ? { background: hex, borderColor: '#ffffff', color: '#0f172a' }
                          : { background: '#222834', borderColor: '#3a4354', color: '#e2e8f0' }
                      }
                    >
                      {QA_STAGE_LABEL[stage]}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] font-bold text-slate-400">Inspector / OT (opcional)</span>
              <input
                type="text"
                value={inspector}
                onChange={(e) => setInspector(e.target.value)}
                placeholder="Ej. J. Pérez · OT-402"
                className="w-full h-10 px-3 rounded-xl bg-[#11151d] border border-[#3a4354] text-sm text-slate-100 outline-none focus:border-sky-400"
              />
            </label>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={viewFoundIn3d}
                disabled={!foundSpool}
                className="min-h-[44px] px-3 rounded-xl bg-emerald-600/25 border border-emerald-400/60 text-emerald-200 text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
              >
                <ClipboardCheck size={16} />
                Ver en 3D (QA)
              </button>
              <button
                type="button"
                onClick={openFoundWelds}
                className="min-h-[44px] px-3 rounded-xl bg-sky-600/25 border border-sky-400/60 text-sky-200 text-xs font-bold inline-flex items-center justify-center gap-1.5"
              >
                <Wrench size={16} />
                Soldaduras
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                vibrate(8);
                setFoundSpoolId(null);
                setNotice(null);
              }}
              className="w-full min-h-[42px] rounded-xl bg-[#232936] border border-[#3a4354] text-slate-200 text-xs font-bold"
            >
              Escanear otro QR
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
};
