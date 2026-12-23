import { lazy, Suspense, useEffect } from 'react';
import { usePipingStore } from './store/usePipingStore';
import { TopNavigation } from './ui/TopNavigation';
import { TouchCompass } from './ui/TouchCompass';
import { TouchNumpad } from './ui/TouchNumpad';
import { ReticleCrosshair } from './ui/ReticleCrosshair';
import { QuickToolPalette } from './ui/QuickToolPalette';
import { PropertiesInspector } from './ui/PropertiesInspector';
import { PwaBanner } from './ui/PwaBanner';
import { ContextDock } from './ui/ContextDock';
import { SupportEditor } from './ui/SupportEditor';
import { EquipmentEditor } from './ui/EquipmentEditor';
import { StructureEditor } from './ui/StructureEditor';
import { PieceMenu } from './ui/PieceMenu';
import { MultiSelectBar } from './ui/MultiSelectBar';
import { SupportPicker, SupportPlacingBar } from './ui/SupportPicker';
import { RevisionBar } from './ui/RevisionBar';
import { useRevisionStore } from './store/useRevisionStore';
import { ModelCheck } from './ui/ModelCheck';
import { GuidedTour } from './ui/GuidedTour';
import { getPhoneLayout } from './ui/useIsPhone';
import { useProjectStore } from './store/useProjectStore';
import { useUiConfigStore } from './store/useUiConfigStore';
import { requestPersistentStorage } from './persistence/indexedDbStorage';
import { LazyModal, LoadGuard } from './ui/LazyModal';
import { listenIncomingFiles, takeSpoolFromUrl } from './pwa/pwa';

// El motor 3D es lo más pesado: se pide enseguida, pero la pantalla ya aparece mientras llega
const viewer = import('./viewport/CanvasViewer');
const CanvasViewer = lazy(() => viewer.then((m) => ({ default: m.CanvasViewer })));
const BomModal = lazy(() => import('./ui/BomModal').then((m) => ({ default: m.BomModal })));
const SpoolsModal = lazy(() => import('./ui/SpoolsModal').then((m) => ({ default: m.SpoolsModal })));
const ExportModal = lazy(() => import('./ui/ExportModal').then((m) => ({ default: m.ExportModal })));
const ToolPaletteModal = lazy(() => import('./ui/ToolPaletteModal').then((m) => ({ default: m.ToolPaletteModal })));
const ProjectsModal = lazy(() => import('./ui/ProjectsModal').then((m) => ({ default: m.ProjectsModal })));
const PcfImportModal = lazy(() => import('./ui/PcfImportModal').then((m) => ({ default: m.PcfImportModal })));
const RevisionModal = lazy(() => import('./ui/RevisionModal').then((m) => ({ default: m.RevisionModal })));
const FieldModal = lazy(() => import('./ui/FieldModal').then((m) => ({ default: m.FieldModal })));
const QrScannerModal = lazy(() => import('./ui/QrScannerModal').then((m) => ({ default: m.QrScannerModal })));
const HelpSheet = lazy(() => import('./ui/HelpSheet').then((m) => ({ default: m.HelpSheet })));

export default function App() {
  const initialize = usePipingStore((s) => s.initialize);
  const isExportOpen = usePipingStore((s) => s.isExportOpen);
  const toggleExport = usePipingStore((s) => s.toggleExport);
  const isBomOpen = usePipingStore((s) => s.isBomOpen);
  const isSpoolsOpen = usePipingStore((s) => s.isSpoolsOpen);
  const isToolPaletteOpen = usePipingStore((s) => s.isToolPaletteOpen);
  const isProjectsOpen = useProjectStore((s) => s.isProjectsOpen);
  const isFieldOpen = useProjectStore((s) => s.isFieldOpen);
  const isQrScannerOpen = useProjectStore((s) => s.isQrScannerOpen);
  const pcfPending = useProjectStore((s) => s.pendingPcfImport);
  const revisionOpen = useRevisionStore((s) => s.isOpen && s.next !== null);
  const helpOpen = useUiConfigStore((s) => s.helpOpen);

  useEffect(() => {
    // En el teléfono la cámara sigue a la boca activa: después de cada tramo queda a la vista
    if (getPhoneLayout()) usePipingStore.getState().setCameraMode('ROUTE_MODE');
  }, []);

  useEffect(() => {
    let alive = true;
    initialize().then((project) => {
      if (!alive) return;
      useProjectStore.getState().attach(project);
      void requestPersistentStorage();
      // Código QR de un plano de spool
      const spool = takeSpoolFromUrl();
      if (spool) void useProjectStore.getState().openSpool(spool);
      // PCF abiertos con la app o compartidos desde WhatsApp / Drive: un proyecto por archivo
      listenIncomingFiles((files) => void useProjectStore.getState().importFiles(files));
    });
    return () => {
      alive = false;
    };
  }, [initialize]);

  return (
    <div
      className="relative w-screen h-screen overflow-hidden bg-cad-dark select-none"
      style={{ touchAction: 'none' }}
    >
      {/* Barra Ribbon superior estilo AutoCAD Plant 3D 2027 + Conmutadores de Paletas */}
      <TopNavigation />

      {/* Viewport 3D Three.js táctil e interactivo */}
      <div className="absolute inset-0 z-0">
        <LoadGuard fallback={<p className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-amber-300">No se pudo cargar el visor 3D. Revisá la señal y recargá la app: el proyecto está guardado.</p>}>
        <Suspense fallback={<p className="absolute inset-0 flex items-center justify-center text-sm text-slate-400">Cargando el visor 3D…</p>}>
          <CanvasViewer />
        </Suspense>
        </LoadGuard>
      </div>

      {/* Paleta Flotante de Inserción Rápida de Piezas (Arrastrable, 1C/2C/Horizontal, Minimizable, Cerrable) */}
      <QuickToolPalette />

      {/* Paleta Flotante de Bocas Libres + Inspector de Propiedades Configurable */}
      <PropertiesInspector />

      {/* Retícula central de precisión y snapping */}
      <ReticleCrosshair />

      {/* Paleta Flotante ViewCube 3D (TOP/FRONT/RIGHT/ISO) + Compás WCS */}
      <TouchCompass />

      {/* Paleta Flotante de Línea de Comandos + Dynamic Input estilo AutoCAD */}
      <TouchNumpad />

      {/* Teléfono: barra de pestañas que abre un panel a la vez */}
      <ContextDock />
      <SupportEditor />
      <EquipmentEditor />
      <StructureEditor />

      {/* Edición con gestos: menú de la pieza apretada y barra de selección múltiple */}
      <PieceMenu />
      <MultiSelectBar />
      <SupportPlacingBar />
      <RevisionBar />

      {/* Revisión del modelo, ayuda con los gestos y recorrido guiado */}
      <ModelCheck />
      <GuidedTour />
      <PwaBanner />

      {/* Ventanas: se bajan al abrirlas por primera vez */}
      <LazyModal open={helpOpen} onFail={() => useUiConfigStore.getState().setHelpOpen(false)}>
        <HelpSheet />
      </LazyModal>
      <LazyModal open={isToolPaletteOpen} onFail={() => usePipingStore.setState({ isToolPaletteOpen: false })}>
        <ToolPaletteModal />
      </LazyModal>
      <SupportPicker />
      <LazyModal open={isBomOpen} onFail={() => usePipingStore.setState({ isBomOpen: false })}>
        <BomModal />
      </LazyModal>
      <LazyModal open={isSpoolsOpen} onFail={() => usePipingStore.setState({ isSpoolsOpen: false })}>
        <SpoolsModal />
      </LazyModal>
      <LazyModal open={isProjectsOpen} onFail={() => useProjectStore.setState({ isProjectsOpen: false })}>
        <ProjectsModal />
      </LazyModal>
      <LazyModal open={Boolean(pcfPending)} onFail={() => useProjectStore.getState().cancelPendingPcfImport()}>
        <PcfImportModal />
      </LazyModal>
      <LazyModal open={revisionOpen} onFail={() => useRevisionStore.setState({ isOpen: false })}>
        <RevisionModal />
      </LazyModal>
      <LazyModal open={isFieldOpen} onFail={() => useProjectStore.setState({ isFieldOpen: false })}>
        <FieldModal />
      </LazyModal>
      <LazyModal open={isQrScannerOpen} onFail={() => useProjectStore.getState().setQrScannerOpen(false)}>
        <QrScannerModal />
      </LazyModal>
      <LazyModal open={isExportOpen} onFail={() => usePipingStore.setState({ isExportOpen: false })}>
        <ExportModal isOpen={isExportOpen} onClose={toggleExport} />
      </LazyModal>
    </div>
  );
}
