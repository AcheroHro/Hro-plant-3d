import React, { useEffect, useState } from 'react';
import { usePwaStore } from '../pwa/pwa';
import { useProjectStore } from '../store/useProjectStore';
import { listProjects } from '../persistence/indexedDbStorage';
import { backupDue, backupSnoozed, getLastBackupAt, snoozeBackup } from '../persistence/projectBackup';

/** Avisos de la app: cambios sin guardar, sin conexión, versión nueva y lista para trabajar sin señal */
export const PwaBanner: React.FC = () => {
  const online = usePwaStore((s) => s.online);
  const updateReady = usePwaStore((s) => s.updateReady);
  const offlineReady = usePwaStore((s) => s.offlineReady);
  const applyUpdate = usePwaStore((s) => s.applyUpdate);
  const saveError = useProjectStore((s) => s.saveError);
  const retrySave = useProjectStore((s) => s.retrySave);
  const toggleProjects = useProjectStore((s) => s.toggleProjects);
  const isProjectsOpen = useProjectStore((s) => s.isProjectsOpen);
  const [showReady, setShowReady] = useState(false);
  const [askBackup, setAskBackup] = useState(false);

  useEffect(() => {
    if (backupSnoozed()) return;
    // Con la app ya abierta, para no demorar el arranque
    const t = setTimeout(() => void listProjects().then((all) => setAskBackup(backupDue(all, getLastBackupAt()))), 5000);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!offlineReady) return;
    let seen = false;
    try {
      seen = localStorage.getItem('achero.offlineReadySeen') === '1';
      localStorage.setItem('achero.offlineReadySeen', '1');
    } catch {
      // sin almacenamiento
    }
    if (seen) return;
    setShowReady(true);
    const t = setTimeout(() => setShowReady(false), 6000);
    return () => clearTimeout(t);
  }, [offlineReady]);

  const showBackup = askBackup && !isProjectsOpen && !saveError;
  if (!updateReady && online && !showReady && !saveError && !showBackup) return null;

  return (
    <div className="fixed left-1/2 -translate-x-1/2 bottom-3 z-[60] flex flex-col items-center gap-2 pointer-events-none px-3 w-full max-w-md">
      {saveError && (
        <div role="alert" className="pointer-events-auto w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-red-700 border border-red-400 text-white shadow-xl">
          <span className="text-xs">
            <b>Los últimos cambios no se guardaron</b>: {saveError}. No cierres la app; si sigue, exportá el PCF.
          </span>
          <button type="button" onClick={() => void retrySave()} className="h-11 px-3 shrink-0 rounded bg-white text-red-800 text-xs font-extrabold">
            Reintentar
          </button>
        </div>
      )}
      {showBackup && (
        <div className="pointer-events-auto w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#232832] border border-amber-500/70 text-slate-100 shadow-xl">
          <span className="text-xs">Hace más de dos semanas que no respaldás tus proyectos.</span>
          <div className="flex gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                snoozeBackup();
                setAskBackup(false);
              }}
              className="h-11 px-2.5 rounded text-slate-300 text-xs"
            >
              Después
            </button>
            <button
              type="button"
              onClick={() => {
                setAskBackup(false);
                toggleProjects();
              }}
              className="h-11 px-3 rounded bg-amber-400 text-slate-900 text-xs font-extrabold"
            >
              Respaldar
            </button>
          </div>
        </div>
      )}
      {!online && (
        <div className="pointer-events-auto px-3 py-1.5 rounded-full bg-slate-800/95 border border-slate-600 text-[11px] text-slate-200 shadow-lg">
          Sin conexión · los cambios se guardan en este equipo
        </div>
      )}
      {showReady && (
        <div className="pointer-events-auto px-3 py-1.5 rounded-full bg-emerald-800/95 border border-emerald-500 text-[11px] text-emerald-50 shadow-lg">
          ✓ Lista para usar sin señal en obra
        </div>
      )}
      {updateReady && (
        <div className="pointer-events-auto w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[#0696d7] text-white shadow-xl">
          <span className="text-xs font-bold">Hay una versión nueva de la app</span>
          <button type="button" onClick={applyUpdate} className="h-8 px-3 rounded bg-white text-[#0369a1] text-xs font-extrabold">
            Actualizar
          </button>
        </div>
      )}
    </div>
  );
};
