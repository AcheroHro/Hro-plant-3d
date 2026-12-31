import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { Component } from '../types/piping';
import { usePipingStore, lineOf } from '../store/usePipingStore';
import { isolatedIds } from '../store/usePipingStore';
import { activeRevision, shownIds, useRevisionStore } from '../store/useRevisionStore';
import { ViewCube } from './ViewCube';
import { usePhoneLayout } from '../ui/useIsPhone';
import { buildComponentObject } from './buildComponentMesh';
import { disposeObject } from './geometries/geometryUtils';
import { setPieceHidden, SUPPORT_KEY, visibleBounds } from './meshBatches';
import { IncrementalBatches } from './incrementalBatches';
import { buildSupportObject, createModelMaterials, modelPieces, ModelMaterials } from './modelPieces';
import { applyIndustrialEnvironment } from './pbrTextures';
import { computeSpools } from '../core/spools/spoolEngine';
import { SPOOL_COLORS, ERECTION_COLOR, FIELD_COLORS, FIELD_UNCHANGED_COLOR, QA_STAGE_COLORS, QA_ERECTION_COLOR, colorForLine } from './spoolColors';
import { resolveSpoolQa } from '../core/qa/spoolQa';
import { deviceOrientationToCameraAngles } from '../core/qa/arOrientation';
import { ArCameraStatus, ArHudBar } from '../ui/ArHudBar';
import { QaOverlayBar } from '../ui/QaOverlayBar';
import { useProjectStore } from '../store/useProjectStore';
import { ChangeKind, diffStates } from '../core/field/changeLog';
import { findScreenMagneticSnap } from './snapping/magneticSnap';
import { buildModelLabels, ModelLabel } from './modelLabels';
import { useUiConfigStore } from '../store/useUiConfigStore';
import { useReferenceStore } from '../store/useReferenceStore';
import { useEquipmentStore } from '../store/useEquipmentStore';
import { useStructureStore } from '../store/useStructureStore';
import { useMockupStore } from '../store/useMockupStore';
import { useOrthoViewsStore } from '../store/useOrthoViewsStore';
import { buildEquipmentGroup } from './equipmentMesh';
import { buildStructureGroup } from './structureMesh';
import { buildPlantCompassGroup } from './plantCompass';
import { buildInsulationGroup } from './insulationMesh';
import { advanceAlong } from '../core/graph/fittingCenter';
import { supportDimensions } from '../core/graph/supportDimensions';
import { ChevronLeft, ChevronRight, Crosshair, Hand, Maximize2, Rotate3d } from 'lucide-react';
import {
  computeFramedView,
  FOV_DEG,
  panCameraTarget,
  reanchorDepthAlongView,
  SafeInsets,
  syncOrthoFrustum,
  syncPerspClipping,
  unitsPerPixelFor,
  ZERO_INSETS,
  zoomCameraAtScreenPoint
} from './cameraController';
import { findScreenComponentHit, ScreenHit } from './screenPicking';
import {
  buildScaleAssistVisuals,
  computeAdaptiveGridSpec,
  computeScaleAssistOpacity,
  createAdaptiveGrid,
  disposeScaleAssist,
  ScaleAssistVisuals
} from './scaleAssist';
import { stepSpoolComponent } from './spoolWalker';

// Configurar orientación industrial estándar Z-Up globalmente
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

const revisionColor = (kinds: Map<string, ChangeKind>, id: string): number => {
  const k = kinds.get(id);
  return k ? FIELD_COLORS[k] : FIELD_UNCHANGED_COLOR;
};

/** Distancia de un punto al inicio del caño, medida sobre su eje */
function axisOffset(pipe: Component, point: THREE.Vector3): number {
  const a = pipe.ports[0].position;
  const axis = pipe.ports[1].position.clone().sub(a);
  const len = axis.length();
  return THREE.MathUtils.clamp(point.clone().sub(a).dot(axis.normalize()), 0, len);
}

/** Lo mismo, redondeado a 10 mm: con el dedo no se acierta mejor que eso */
function pipeOffset(pipe: Component, point: THREE.Vector3): number {
  const len = pipe.ports[0].position.distanceTo(pipe.ports[1].position);
  return Math.min(len, Math.round(axisOffset(pipe, point) / 10) * 10);
}

export const CanvasViewer: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const graph = usePipingStore((s) => s.graph);
  const version = usePipingStore((s) => s.version);
  const cameraMode = usePipingStore((s) => s.cameraMode);
  const selectedPortId = usePipingStore((s) => s.selectedPortId);
  const selectedComponentId = usePipingStore((s) => s.selectedComponentId);
  const selectedSupportId = usePipingStore((s) => s.selectedSupportId);
  const cameraViewPreset = usePipingStore((s) => s.cameraViewPreset);
  const activeDirection = usePipingStore((s) => s.activeDirection);
  const numpadValue = usePipingStore((s) => s.numpadValue);
  const collidingComponentIds = usePipingStore((s) => s.collidingComponentIds);
  const spoolView = usePipingStore((s) => s.spoolView);
  const fieldView = useProjectStore((s) => s.fieldView);
  const fieldBaseline = useProjectStore((s) => s.baseline);
  const qaView = useProjectStore((s) => s.qaView);
  const spoolQa = useProjectStore((s) => s.spoolQa);
  const weldLog = useProjectStore((s) => s.weldLog);
  const isQrScannerOpen = useProjectStore((s) => s.isQrScannerOpen);
  const triggerFrameAll = usePipingStore((s) => s.triggerFrameAll);
  const focusRequest = usePipingStore((s) => s.focusRequest);
  const setSnappedPortId = usePipingStore((s) => s.setSnappedPortId);
  const selectPortAndAlign = usePipingStore((s) => s.selectPortAndAlign);
  const setSelectedComponentId = usePipingStore((s) => s.setSelectedComponentId);
  const connectRoutes = usePipingStore((s) => s.connectRoutes);
  const connectIndex = usePipingStore((s) => s.connectIndex);
  const connectTargetId = usePipingStore((s) => s.connectTargetId);
  const connectTargetNozzle = usePipingStore((s) => s.connectTargetNozzle);
  const connectPicking = usePipingStore((s) => s.connectPicking);
  const applyRouting = usePipingStore((s) => s.applyRouting);
  const multiSelect = usePipingStore((s) => s.multiSelect);
  const multiMode = usePipingStore((s) => s.multiMode);
  const isolation = usePipingStore((s) => s.isolation);
  const hiddenLines = usePipingStore((s) => s.hiddenLines);
  const measureActive = usePipingStore((s) => s.measureActive);
  const measurePoints = usePipingStore((s) => s.measurePoints);
  const liftMark = usePipingStore((s) => s.liftMark);
  // Comparación con una revisión nueva: qué se muestra, antes o después
  const revisionView = useRevisionStore((s) => (s.next && s.painted ? s.view : null));
  const sectionBox = usePipingStore((s) => s.sectionBox);
  const cameraProjection = useUiConfigStore((s) => s.cameraProjection);
  const toggleCameraProjection = useUiConfigStore((s) => s.toggleCameraProjection);
  const visualStyle = useUiConfigStore((s) => s.visualStyle);
  const colorByLine = useUiConfigStore((s) => s.colorByLine);
  const showPlantCompass = useUiConfigStore((s) => s.showPlantCompass);
  const showInsulation = useUiConfigStore((s) => s.showInsulation);
  const insulationThicknessMm = useUiConfigStore((s) => s.insulationThicknessMm);
  const touchDragMode = useUiConfigStore((s) => s.touchDragMode);
  const toggleTouchDragMode = useUiConfigStore((s) => s.toggleTouchDragMode);
  const arMode = useUiConfigStore((s) => s.arMode);
  const arOpacity = useUiConfigStore((s) => s.arOpacity);
  const arShowGrid = useUiConfigStore((s) => s.arShowGrid);
  const arGyroEnabled = useUiConfigStore((s) => s.arGyroEnabled);
  const dockCollapsed = useUiConfigStore((s) => s.dockCollapsed);
  const mobilePanel = useUiConfigStore((s) => s.mobilePanel);
  const phone = usePhoneLayout();
  const arVideoRef = useRef<HTMLVideoElement>(null);
  const [arFacingMode, setArFacingMode] = useState<'environment' | 'user'>('environment');
  const [arCameraStatus, setArCameraStatus] = useState<ArCameraStatus>('idle');
  const gyroOffsetRef = useRef<number | null>(null);
  const lastGyroAzimuthRef = useRef<number | null>(null);
  // Estirar un caño arrastrando su grip: largo provisorio hasta soltar
  const [stretch, setStretch] = useState<{ compId: string; anchor: 'start' | 'end'; length: number } | null>(null);
  // Cota del caño elegido: al tocarla se edita el largo
  const [lengthEdit, setLengthEdit] = useState<string | null>(null);
  // Tocar la cota de una etiqueta elige el caño y abre la edición del largo
  const pendingLengthEditRef = useRef(false);

  // Etiquetas permanentes (interruptor en Vistas)
  const showLabels = useUiConfigStore((s) => s.showLabels);
  const labels = useMemo<ModelLabel[]>(
    () =>
      showLabels
        ? buildModelLabels(graph, shownIds(graph, isolation, hiddenLines)).filter((l) => !(l.kind === 'cota' && l.componentId === selectedComponentId))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showLabels, graph, version, isolation, hiddenLines, selectedComponentId, revisionView]
  );
  const labelsDataRef = useRef<ModelLabel[]>([]);
  const labelElsRef = useRef<(HTMLElement | null)[]>([]);
  labelsDataRef.current = labels;

  // Referencia de obra (DXF de fondo) y equipos de proceso con boquillas
  const reference = useReferenceStore((s) => s.reference);
  const refGroupRef = useRef<THREE.LineSegments | null>(null);
  const equipmentItems = useEquipmentStore((s) => s.items);
  const selectedEquipmentId = useEquipmentStore((s) => s.selectedEquipmentId);
  const equipmentGroupRef = useRef<THREE.Group | null>(null);
  const structureItems = useStructureStore((s) => s.items);
  const selectedStructureId = useStructureStore((s) => s.selectedStructureId);
  const structureGroupRef = useRef<THREE.Group | null>(null);

  // Referencias para la escena Three.js
  const sceneRef = useRef<THREE.Scene | null>(null);
  const perspCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthoCameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | THREE.OrthographicCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const gridKeyRef = useRef<string>('');
  const scaleAssistRef = useRef<ScaleAssistVisuals | null>(null);
  const portMarkersRef = useRef<Array<{ group: THREE.Group; od: number }>>([]);
  const lightsRef = useRef<{ ambient: THREE.AmbientLight; dir1: THREE.DirectionalLight; dir2: THREE.DirectionalLight } | null>(null);
  const requestRenderRef = useRef<() => void>(() => {});
  const pipeGroupRef = useRef<THREE.Group | null>(null);
  /** Mallas fusionadas del modelo, para apagar y prender piezas al elegirlas */
  const batchesRef = useRef<THREE.Mesh[]>([]);
  const incrementalRef = useRef<IncrementalBatches | null>(null);
  const modelMaterialsRef = useRef<ModelMaterials | null>(null);
  const portsGroupRef = useRef<THREE.Group | null>(null);
  const cursorGroupRef = useRef<THREE.Group | null>(null);
  // Compás sobre la boca activa y manija de largo: se dibujan en píxeles y se reescalan en cada cuadro
  const gizmoRef = useRef<THREE.Group | null>(null);
  const handleRef = useRef<THREE.Group | null>(null);
  const labelRef = useRef<HTMLButtonElement>(null);
  const dragLengthRef = useRef<{ origin: THREE.Vector3; dir: THREE.Vector3 } | null>(null);
  const gripsRef = useRef<THREE.Object3D[]>([]);
  const dimRef = useRef<HTMLDivElement>(null);
  const dimPosRef = useRef<THREE.Vector3 | null>(null);
  // Cotas del soporte elegido hasta lo que tiene a cada lado (se tocan para escribir la medida)
  const supDimElsRef = useRef<(HTMLDivElement | null)[]>([null, null]);
  const supDimPosRef = useRef<(THREE.Vector3 | null)[]>([null, null]);
  const [supDimEdit, setSupDimEdit] = useState<{ side: 'back' | 'ahead'; text: string } | null>(null);
  useEffect(() => setSupDimEdit(null), [selectedSupportId]);
  const dragStretchRef = useRef<{ compId: string; anchor: 'start' | 'end'; fixed: THREE.Vector3; dir: THREE.Vector3; length: number; start: number } | null>(null);
  const longPressRef = useRef<{ timer: number; fired: boolean } | null>(null);
  // Cubo de vistas: gira con la cámara; al tocar una cara la cámara va hasta esa vista
  const cubeRef = useRef<HTMLDivElement>(null);
  const viewAnimRef = useRef<{ azimuth: number; polar: number } | null>(null);
  // Medida entre dos puntos: marcas de tamaño fijo en pantalla y cartel en el medio
  const measureDotsRef = useRef<THREE.Object3D[]>([]);
  const measureLabelRef = useRef<HTMLDivElement>(null);
  const liftDotRef = useRef<THREE.Object3D | null>(null);
  const liftLabelRef = useRef<HTMLDivElement>(null);
  const measureMidRef = useRef<THREE.Vector3 | null>(null);
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);

  // Estado de control de cámara táctil (Z-Up)
  const cameraTargetRef = useRef<THREE.Vector3>(new THREE.Vector3(0, 0, 0));
  const cameraDistanceRef = useRef<number>(2500);
  const cameraPolarRef = useRef<number>(Math.PI / 3); // 60° de inclinación isométrica
  const cameraAzimuthRef = useRef<number>(-Math.PI / 4); // -45° en horizontal

  // Seguimiento táctil multitouch y detección de tap vs drag
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const previousTouchDistRef = useRef<number | null>(null);
  const previousTouchCenterRef = useRef<{ x: number; y: number } | null>(null);
  const pinchAnchoredRef = useRef<boolean>(false);
  const orbitAnchoredRef = useRef<boolean>(false);

  /** Lee bajo demanda el área libre del visor descontando barra superior y barra inferior/lateral */
  const getSafeViewportInsets = (): SafeInsets => {
    const container = containerRef.current;
    if (!container) return ZERO_INSETS;
    const cRect = container.getBoundingClientRect();
    let top = 0;
    let bottom = 0;
    let left = 0;
    let right = 0;
    const topEl = document.querySelector<HTMLElement>('[data-tour="top"]');
    if (topEl) {
      const r = topEl.getBoundingClientRect();
      if (r.height > 0 && r.bottom > cRect.top && r.top <= cRect.top + 8) {
        top = Math.max(top, Math.min(cRect.height * 0.35, r.bottom - cRect.top));
      }
    }
    const dockEl = document.querySelector<HTMLElement>('[data-tour="dock"]');
    if (dockEl) {
      const r = dockEl.getBoundingClientRect();
      if (r.height > 0 && r.width > 0) {
        // Vertical: panel abajo; Horizontal: panel a la derecha
        if (r.width >= cRect.width * 0.7 && r.top < cRect.bottom) {
          bottom = Math.max(bottom, Math.min(cRect.height * 0.62, cRect.bottom - r.top));
        } else if (r.height >= cRect.height * 0.45 && r.left < cRect.right && r.right >= cRect.right - 8) {
          right = Math.max(right, Math.min(cRect.width * 0.52, cRect.right - r.left));
        }
      }
    }
    return { top, right, bottom, left };
  };

  const syncAdaptiveGrid = (outdoor: boolean) => {
    const scene = sceneRef.current;
    if (!scene) return;
    const bounds = pipeGroupRef.current ? visibleBounds(pipeGroupRef.current) : null;
    const spec = computeAdaptiveGridSpec(
      bounds && !bounds.isEmpty() ? bounds : null,
      cameraTargetRef.current,
      cameraDistanceRef.current,
      outdoor
    );
    if (spec.key === gridKeyRef.current && gridRef.current) return;
    gridKeyRef.current = spec.key;
    if (gridRef.current) {
      scene.remove(gridRef.current);
      gridRef.current.geometry.dispose();
      const mats = Array.isArray(gridRef.current.material) ? gridRef.current.material : [gridRef.current.material];
      mats.forEach((m) => m.dispose());
    }
    const nextGrid = createAdaptiveGrid(spec, outdoor);
    const uiNow = useUiConfigStore.getState();
    nextGrid.visible = !uiNow.arMode || uiNow.arShowGrid;
    scene.add(nextGrid);
    gridRef.current = nextGrid;
  };

  useEffect(() => {
    if (!containerRef.current || !canvasRef.current) return;

    const container = containerRef.current;
    const canvas = canvasRef.current;
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    // 1. Inicializar Escena Three.js (Fondo oscuro CAD Plant 3D: #11161d o claro en modo Exterior)
    const scene = new THREE.Scene();
    const initialStyle = useUiConfigStore.getState().visualStyle;
    scene.background = useUiConfigStore.getState().arMode
      ? null
      : new THREE.Color(initialStyle === 'outdoor' ? 0xeef2f6 : 0x11161d);
    sceneRef.current = scene;

    // 2. Inicializar Cámaras Perspectiva y Ortográfica con Z-Up
    const aspect = width / Math.max(1, height);
    const perspCamera = new THREE.PerspectiveCamera(FOV_DEG, aspect, 5, 180000);
    perspCamera.up.set(0, 0, 1);
    syncPerspClipping(perspCamera, cameraDistanceRef.current);
    perspCameraRef.current = perspCamera;

    const orthoCamera = new THREE.OrthographicCamera(-1000, 1000, 1000, -1000, -100000, 200000);
    orthoCamera.up.set(0, 0, 1);
    syncOrthoFrustum(orthoCamera, cameraDistanceRef.current, aspect);
    orthoCameraRef.current = orthoCamera;

    cameraRef.current = useUiConfigStore.getState().cameraProjection === 'orthographic' ? orthoCamera : perspCamera;

    // 3. Inicializar Renderizador WebGL con alfa para modo AR y tone mapping ACES para materiales PBR
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance'
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    rendererRef.current = renderer;

    // 4. Entorno industrial (reflejos metálicos) e iluminación técnica de 3 puntos
    const disposeEnv = applyIndustrialEnvironment(renderer, scene);

    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x16202e, initialStyle === 'outdoor' ? 0.9 : 0.72);
    hemiLight.position.set(0, 0, 5000);
    scene.add(hemiLight);

    const ambientLight = new THREE.AmbientLight(0xffffff, initialStyle === 'outdoor' ? 0.95 : 0.25);
    scene.add(ambientLight);

    const dirLight1 = new THREE.DirectionalLight(0xfff8f0, initialStyle === 'outdoor' ? 1.6 : 1.45);
    dirLight1.position.set(2800, 3600, 4800);
    scene.add(dirLight1);

    const dirLight2 = new THREE.DirectionalLight(0x38bdf8, initialStyle === 'outdoor' ? 0.4 : 0.65);
    dirLight2.position.set(-2800, -2200, 1800);
    scene.add(dirLight2);

    const dirLight3 = new THREE.DirectionalLight(0xe0f2fe, 0.45);
    dirLight3.position.set(0, 2200, -3200);
    scene.add(dirLight3);
    lightsRef.current = { ambient: ambientLight, dir1: dirLight1, dir2: dirLight2 };

    // 5. Cuadrícula de Referencia CAD (Plano XY Z=0)
    const grid = new THREE.GridHelper(
      6000,
      60,
      initialStyle === 'outdoor' ? 0x94a3b8 : 0x334155,
      initialStyle === 'outdoor' ? 0xcbd5e1 : 0x1e293b
    );
    grid.rotation.x = Math.PI / 2;
    scene.add(grid);
    gridRef.current = grid;

    // Ejes WCS en el origen (X=Rojo, Y=Verde, Z=Azul)
    const axes = new THREE.AxesHelper(350);
    axes.renderOrder = 1;
    scene.add(axes);

    // 6. Grupos para componentes, puertos y cursor activo
    const pipeGroup = new THREE.Group();
    const portsGroup = new THREE.Group();
    const cursorGroup = new THREE.Group();
    scene.add(pipeGroup);
    scene.add(portsGroup);
    scene.add(cursorGroup);
    pipeGroupRef.current = pipeGroup;
    portsGroupRef.current = portsGroup;
    cursorGroupRef.current = cursorGroup;

    // 7. Manejo de pérdida de contexto WebGL
    const handleContextLost = (e: Event) => {
      e.preventDefault();
      console.warn('Achero Plant 3D: WebGLContextLost detectado.');
    };

    const handleContextRestored = () => {
      console.info('Achero Plant 3D: WebGLContextRestored. Reconstruyendo escena.');
      usePipingStore.getState().initialize();
      requestRender();
    };

    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

    // 8. Renderizado bajo demanda (ahorra batería y GPU en móvil cuando la escena está quieta)
    let animationFrameId = 0;
    let frameScheduled = false;
    const renderFrame = () => {
      frameScheduled = false;
      animationFrameId = 0;
      const camera = cameraRef.current;
      if (!camera) return;

      // Vista pedida desde el cubo: la cámara gira hasta ahí por el camino corto
      const anim = viewAnimRef.current;
      if (anim) {
        const da = Math.atan2(Math.sin(anim.azimuth - cameraAzimuthRef.current), Math.cos(anim.azimuth - cameraAzimuthRef.current));
        const dp = anim.polar - cameraPolarRef.current;
        if (Math.abs(da) < 0.004 && Math.abs(dp) < 0.004) {
          cameraAzimuthRef.current = anim.azimuth;
          cameraPolarRef.current = anim.polar;
          viewAnimRef.current = null;
        } else {
          cameraAzimuthRef.current += da * 0.22;
          cameraPolarRef.current += dp * 0.22;
        }
        updateCameraPosition(false);
      }

      // Snapping magnético en pantalla con el grafo actual
      const viewW = containerRef.current?.clientWidth || 1;
      const viewH = containerRef.current?.clientHeight || 1;
      {
        const currentGraph = usePipingStore.getState().graph;
        const openPorts = currentGraph.getOpenPorts();
        const snap = findScreenMagneticSnap(openPorts, camera, viewW, viewH, 35);
        const nextSnap = snap.isSnapped && snap.snappedPort ? snap.snappedPort.id : null;
        if (nextSnap !== usePipingStore.getState().snappedPortId) setSnappedPortId(nextSnap);
      }

      // Compás y manija con tamaño constante en pantalla; cota de largo pegada a la manija (o sujetada al área visible)
      const unitsPerPixel = (pos: THREE.Vector3) => unitsPerPixelFor(camera, pos, viewH);
      const gizmo = gizmoRef.current;
      if (gizmo) gizmo.scale.setScalar(unitsPerPixel(gizmo.position));
      const handle = handleRef.current;
      if (handle) handle.scale.setScalar(unitsPerPixel(handle.position));
      const safeInsets = getSafeViewportInsets();
      // Bocas libres: respetan tamaño real de cerca y nunca bajan de ~22 px de lejos
      for (const pm of portMarkersRef.current) {
        pm.group.scale.setScalar(Math.max(unitsPerPixel(pm.group.position), pm.od / 18));
      }
      // Realce automático de ejes y accesorios cuando el spool se mira de lejos
      const assist = scaleAssistRef.current;
      if (assist) {
        const opacity = computeScaleAssistOpacity(assist.representativeOdMm, unitsPerPixel(cameraTargetRef.current));
        assist.setOpacity(opacity);
        if (opacity > 0.01) {
          for (const node of assist.nodes) node.scale.setScalar(unitsPerPixel(node.position) * 5.2);
        }
      }
      syncAdaptiveGrid(useUiConfigStore.getState().visualStyle === 'outdoor');

      const label = labelRef.current;
      if (label) {
        let shown = false;
        if (handle) {
          const minX = safeInsets.left + 12;
          const maxX = Math.max(minX, viewW - safeInsets.right - 130);
          const minY = safeInsets.top + 12;
          const maxY = Math.max(minY, viewH - safeInsets.bottom - 52);
          const ndc = handle.position.clone().project(camera);
          if (ndc.z < 1 && Math.abs(ndc.x) < 1.05 && Math.abs(ndc.y) < 1.05) {
            const x = ((ndc.x + 1) / 2) * viewW;
            const y = ((1 - ndc.y) / 2) * viewH;
            const cx = THREE.MathUtils.clamp(x + 18, minX, maxX);
            const cy = THREE.MathUtils.clamp(y - 46, minY, maxY);
            label.style.transform = `translate(${Math.round(cx)}px, ${Math.round(cy)}px)`;
            shown = true;
          } else if (gizmo) {
            // Con tramos de 10 m en zoom cercano, mantener el botón verde visible en el borde del área libre
            const gNdc = gizmo.position.clone().project(camera);
            if (gNdc.z < 1) {
              const gx = ((gNdc.x + 1) / 2) * viewW;
              const gy = ((1 - gNdc.y) / 2) * viewH;
              const hx = ndc.z < 1 ? ((ndc.x + 1) / 2) * viewW : gx + 120;
              const hy = ndc.z < 1 ? ((1 - ndc.y) / 2) * viewH : gy - 20;
              const midX = (gx + hx) / 2;
              const midY = (gy + hy) / 2;
              const cx = THREE.MathUtils.clamp(midX, minX, maxX);
              const cy = THREE.MathUtils.clamp(midY, minY, maxY);
              label.style.transform = `translate(${Math.round(cx)}px, ${Math.round(cy)}px)`;
              shown = true;
            }
          }
        }
        label.style.visibility = shown ? 'visible' : 'hidden';
      }
      for (const grip of gripsRef.current) grip.scale.setScalar(unitsPerPixel(grip.position));
      const dim = dimRef.current;
      if (dim) {
        const pos = dimPosRef.current;
        const ndc = pos ? pos.clone().project(camera) : null;
        if (ndc && ndc.z < 1 && Math.abs(ndc.x) < 1.05 && Math.abs(ndc.y) < 1.05) {
          const x = ((ndc.x + 1) / 2) * viewW;
          const y = ((1 - ndc.y) / 2) * viewH;
          dim.style.transform = `translate(${Math.round(Math.max(4, Math.min(x, viewW - 150)))}px, ${Math.round(Math.max(y + 14, 4))}px)`;
          dim.style.visibility = 'visible';
        } else dim.style.visibility = 'hidden';
      }

      for (let i = 0; i < 2; i++) {
        const el = supDimElsRef.current[i];
        if (!el) continue;
        const pos = supDimPosRef.current[i];
        const ndc = pos ? pos.clone().project(camera) : null;
        if (ndc && ndc.z < 1 && Math.abs(ndc.x) < 1.05 && Math.abs(ndc.y) < 1.05) {
          const x = ((ndc.x + 1) / 2) * viewW;
          const y = ((1 - ndc.y) / 2) * viewH;
          el.style.transform = `translate(${Math.round(Math.max(4, Math.min(x, viewW - 60)))}px, ${Math.round(Math.max(y, 20))}px) translate(-50%, -50%)`;
          el.style.visibility = 'visible';
        } else el.style.visibility = 'hidden';
      }

      // El cubo de vistas copia el giro de la cámara (mundo Z arriba -> pantalla CSS con Y hacia abajo)
      const cube = cubeRef.current;
      if (cube) {
        const e = camera.matrixWorldInverse.elements;
        const m = [e[0], -e[1], e[2], 0, -e[8], e[9], -e[10], 0, -e[4], e[5], -e[6], 0, 0, 0, 0, 1];
        cube.style.transform = `matrix3d(${m.map((n) => n.toFixed(5)).join(',')})`;
      }

      for (const dot of measureDotsRef.current) dot.scale.setScalar(unitsPerPixel(dot.position));
      const mLabel = measureLabelRef.current;
      if (mLabel) {
        const mid = measureMidRef.current;
        const ndc = mid ? mid.clone().project(camera) : null;
        if (ndc && ndc.z < 1 && Math.abs(ndc.x) < 1.05 && Math.abs(ndc.y) < 1.05) {
          const x = ((ndc.x + 1) / 2) * viewW;
          const y = ((1 - ndc.y) / 2) * viewH;
          mLabel.style.transform = `translate(${Math.round(Math.max(4, Math.min(x - 70, viewW - 170)))}px, ${Math.round(Math.max(y - 52, 4))}px)`;
          mLabel.style.visibility = 'visible';
        } else mLabel.style.visibility = 'hidden';
      }

      const liftDot = liftDotRef.current;
      const liftLabel = liftLabelRef.current;
      if (liftDot) liftDot.scale.setScalar(unitsPerPixel(liftDot.position));
      if (liftDot && liftLabel) {
        const ndc = liftDot.position.clone().project(camera);
        const seen = ndc.z < 1 && Math.abs(ndc.x) < 1 && Math.abs(ndc.y) < 1;
        if (seen) {
          const w = liftLabel.offsetWidth;
          const x = THREE.MathUtils.clamp(((ndc.x + 1) / 2) * viewW - w / 2, 4, Math.max(4, viewW - w - 4));
          const y = ((1 - ndc.y) / 2) * viewH;
          liftLabel.style.transform = `translate(${Math.round(x)}px, ${Math.round(Math.max(4, y - liftLabel.offsetHeight - 16))}px)`;
        }
        liftLabel.style.visibility = seen ? 'visible' : 'hidden';
      }

      // Etiquetas del modelo: siguen a su caño y se ocultan cuando el caño queda muy chico en pantalla
      const labelList = labelsDataRef.current;
      for (let i = 0; i < labelList.length; i++) {
        const el = labelElsRef.current[i];
        if (!el) continue;
        const item = labelList[i];
        const ndc = item.position.clone().project(camera);
        let shown = ndc.z < 1 && Math.abs(ndc.x) < 1 && Math.abs(ndc.y) < 1;
        if (shown) {
          const a = item.a.clone().project(camera);
          const b = item.b.clone().project(camera);
          const px = Math.hypot(((a.x - b.x) * viewW) / 2, ((a.y - b.y) * viewH) / 2);
          shown = px > (item.kind === 'cota' ? 52 : 110);
        }
        if (shown) {
          const x = ((ndc.x + 1) / 2) * viewW;
          const y = ((1 - ndc.y) / 2) * viewH + (item.kind === 'elev' ? -24 : item.kind === 'linea' ? 24 : 0);
          el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`;
        }
        el.style.visibility = shown ? 'visible' : 'hidden';
      }

      renderer.render(scene, camera);

      // Solo sigue pidiendo cuadros mientras haya una animación de cámara en curso
      if (viewAnimRef.current) requestRender();
    };

    const requestRender = () => {
      if (frameScheduled) return;
      frameScheduled = true;
      animationFrameId = requestAnimationFrame(renderFrame);
    };
    requestRenderRef.current = requestRender;

    // 9. Actualizar posición inicial de la cámara y dibujar el primer cuadro
    updateCameraPosition();

    // 10. Redimensionado
    const handleResize = () => {
      if (!containerRef.current || !rendererRef.current) return;
      const w = containerRef.current.clientWidth;
      const h = Math.max(1, containerRef.current.clientHeight);
      const nextAspect = w / h;
      if (perspCameraRef.current) {
        perspCameraRef.current.aspect = nextAspect;
        perspCameraRef.current.updateProjectionMatrix();
      }
      if (orthoCameraRef.current) {
        syncOrthoFrustum(orthoCameraRef.current, cameraDistanceRef.current, nextAspect);
      }
      rendererRef.current.setSize(w, h);
      requestRender();
    };
    window.addEventListener('resize', handleResize);

    return () => {
      if (animationFrameId) cancelAnimationFrame(animationFrameId);
      requestRenderRef.current = () => {};
      window.removeEventListener('resize', handleResize);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      disposeEnv();
      disposeObject(scene);
      renderer.dispose();
    };
  }, []);

  const viewportAspect = () => {
    const el = containerRef.current;
    if (!el || !el.clientHeight) return 1;
    return el.clientWidth / el.clientHeight;
  };

  // Actualiza la posición de ambas cámaras según los ángulos polares y la distancia
  const updateCameraPosition = (schedule = true) => {
    const target = cameraTargetRef.current;
    const r = cameraDistanceRef.current;
    const polar = cameraPolarRef.current;
    const azimuth = cameraAzimuthRef.current;

    // Conversión a coordenadas esféricas con Z-Up
    const x = target.x + r * Math.sin(polar) * Math.sin(azimuth);
    const y = target.y + r * Math.sin(polar) * Math.cos(azimuth);
    const z = target.z + r * Math.cos(polar);

    if (perspCameraRef.current) {
      syncPerspClipping(perspCameraRef.current, r);
      perspCameraRef.current.position.set(x, y, z);
      perspCameraRef.current.lookAt(target);
      perspCameraRef.current.updateMatrixWorld();
    }
    if (orthoCameraRef.current) {
      orthoCameraRef.current.position.set(x, y, z);
      orthoCameraRef.current.lookAt(target);
      syncOrthoFrustum(orthoCameraRef.current, r, viewportAspect());
      orthoCameraRef.current.updateMatrixWorld();
    }
    if (schedule) requestRenderRef.current();
  };

  // Cambiar entre cámara Perspectiva y Ortográfica al instante
  useEffect(() => {
    cameraRef.current = cameraProjection === 'orthographic' ? orthoCameraRef.current : perspCameraRef.current;
    updateCameraPosition();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraProjection]);

  // Aplicar estilo visual CAD y transparencia de fondo para modo AR
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const outdoor = visualStyle === 'outdoor';
    if (arMode) {
      scene.background = null;
      rendererRef.current?.setClearColor(0x000000, 0);
    } else {
      scene.background = new THREE.Color(outdoor ? 0xeef2f6 : 0x11161d);
      rendererRef.current?.setClearAlpha(1);
    }
    const lights = lightsRef.current;
    if (lights) {
      lights.ambient.intensity = outdoor ? 1.25 : 0.85;
      lights.dir1.intensity = outdoor ? 1.55 : 1.35;
      lights.dir2.intensity = outdoor ? 0.35 : 0.55;
    }
    if (gridRef.current) {
      gridKeyRef.current = '';
      syncAdaptiveGrid(outdoor);
      gridRef.current.visible = !arMode || arShowGrid;
    }
    modelMaterialsRef.current?.setVisualStyle(visualStyle);
    requestRenderRef.current();
  }, [visualStyle, arMode, arShowGrid]);

  // Stream de cámara trasera/frontal en modo AR (se pausa mientras el escáner QR usa la cámara)
  useEffect(() => {
    if (!arMode || isQrScannerOpen) {
      setArCameraStatus('idle');
      return;
    }
    let active = true;
    let stream: MediaStream | null = null;
    const videoEl = arVideoRef.current;

    const startCamera = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        if (active) setArCameraStatus('fallback');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: arFacingMode } },
          audio: false
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoEl) {
          videoEl.srcObject = stream;
          await videoEl.play().catch(() => undefined);
        }
        setArCameraStatus('live');
      } catch {
        if (active) setArCameraStatus('fallback');
      }
    };

    void startCamera();
    return () => {
      active = false;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (videoEl) videoEl.srcObject = null;
    };
  }, [arMode, arFacingMode, isQrScannerOpen]);

  // Seguimiento de orientación por giroscopio en modo AR (cuaterniones Z-up sin bloqueo cardánico)
  useEffect(() => {
    if (!arMode || !arGyroEnabled) {
      gyroOffsetRef.current = null;
      lastGyroAzimuthRef.current = null;
      return;
    }
    const handleOrientation = (ev: DeviceOrientationEvent) => {
      if (useUiConfigStore.getState().arLocked) return;
      if (ev.alpha === null && ev.beta === null && ev.gamma === null) return;
      const screenAngle =
        typeof window !== 'undefined'
          ? (window.screen?.orientation?.angle ?? (window as Window & { orientation?: number }).orientation ?? 0)
          : 0;
      const raw = deviceOrientationToCameraAngles(ev.alpha ?? 0, ev.beta ?? 90, ev.gamma ?? 0, screenAngle, 0);
      lastGyroAzimuthRef.current = raw.azimuth;
      if (gyroOffsetRef.current === null) {
        gyroOffsetRef.current = cameraAzimuthRef.current - raw.azimuth;
      }
      const next = deviceOrientationToCameraAngles(
        ev.alpha ?? 0,
        ev.beta ?? 90,
        ev.gamma ?? 0,
        screenAngle,
        gyroOffsetRef.current
      );
      const da = Math.atan2(Math.sin(next.azimuth - cameraAzimuthRef.current), Math.cos(next.azimuth - cameraAzimuthRef.current));
      cameraAzimuthRef.current += da * 0.25;
      cameraPolarRef.current = THREE.MathUtils.clamp(cameraPolarRef.current + (next.polar - cameraPolarRef.current) * 0.25, 0.06, Math.PI - 0.06);
      updateCameraPosition();
    };
    window.addEventListener('deviceorientation', handleOrientation);
    return () => window.removeEventListener('deviceorientation', handleOrientation);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arMode, arGyroEnabled]);

  // Función Encuadrar Todo (Zoom Extents) respetando barra superior e inferior/lateral del teléfono
  const executeFrameAll = () => {
    if (!cameraRef.current || !pipeGroupRef.current || !containerRef.current) return;
    // Solo lo visible: en la malla fusionada una pieza borrada queda apagada hasta el reagrupado
    const box = visibleBounds(pipeGroupRef.current);
    // Sin cañerías todavía: se encuadran los equipos, estructuras o la referencia de obra, si hay alguno a la vista
    if (box.isEmpty()) {
      if (equipmentGroupRef.current && equipmentGroupRef.current.children.length > 0) {
        box.expandByObject(equipmentGroupRef.current);
      }
      if (structureGroupRef.current && structureGroupRef.current.children.length > 0) {
        box.expandByObject(structureGroupRef.current);
      }
    }
    if (box.isEmpty() && refGroupRef.current?.visible) box.setFromObject(refGroupRef.current);
    if (box.isEmpty()) {
      // Modelo vacío: el primer tramo sale del origen, que queda centrado en el área libre
      const viewW = containerRef.current.clientWidth || window.innerWidth;
      const viewH = containerRef.current.clientHeight || window.innerHeight;
      const framed = computeFramedView(
        new THREE.Box3(new THREE.Vector3(-600, -600, -300), new THREE.Vector3(600, 600, 300)),
        cameraAzimuthRef.current,
        cameraPolarRef.current,
        viewW,
        viewH,
        getSafeViewportInsets(),
        { minDistance: 2500 }
      );
      cameraTargetRef.current.copy(framed.target);
      cameraDistanceRef.current = framed.distance;
    } else {
      const viewW = containerRef.current.clientWidth || window.innerWidth;
      const viewH = containerRef.current.clientHeight || window.innerHeight;
      const framed = computeFramedView(
        box,
        cameraAzimuthRef.current,
        cameraPolarRef.current,
        viewW,
        viewH,
        getSafeViewportInsets(),
        { minDistance: 600, padding: 0.82 }
      );
      cameraTargetRef.current.copy(framed.target);
      cameraDistanceRef.current = framed.distance;
    }
    updateCameraPosition();
  };

  useEffect(() => {
    if (triggerFrameAll > 0) {
      // Después de reconstruir las mallas (al importar un PCF el modelo nuevo todavía no está dibujado)
      const id = requestAnimationFrame(() => executeFrameAll());
      return () => cancelAnimationFrame(id);
    }
  }, [triggerFrameAll]);

  // Aplicar vistas predefinidas del ViewCube (TOP, FRONT, RIGHT, ISO) conservando zoom y zona actual
  useEffect(() => {
    if (cameraViewPreset) {
      viewAnimRef.current = { azimuth: cameraViewPreset.azimuth, polar: cameraViewPreset.polar };
      requestRenderRef.current();
    }
  }, [cameraViewPreset]);

  // En ROUTE_MODE encuadrar la boca activa y la punta del tramo a trazar (incluidos tramos de 10-20 m)
  useEffect(() => {
    if (cameraMode === 'ROUTE_MODE' && selectedPortId && containerRef.current) {
      const port = graph.ports.get(selectedPortId);
      if (port && !dragLengthRef.current) {
        const len = Math.max(100, parseFloat(usePipingStore.getState().numpadValue) || 500);
        const dir = activeDirection.clone().normalize();
        const previewEnd = port.position.clone().addScaledVector(dir, len);
        const backPad = port.position.clone().addScaledVector(dir, -Math.min(len * 0.2, 800));
        const box = new THREE.Box3().setFromPoints([backPad, port.position, previewEnd]);
        const viewW = containerRef.current.clientWidth || window.innerWidth;
        const viewH = containerRef.current.clientHeight || window.innerHeight;
        const framed = computeFramedView(
          box,
          cameraAzimuthRef.current,
          cameraPolarRef.current,
          viewW,
          viewH,
          getSafeViewportInsets(),
          { minDistance: Math.max(900, port.outerDiameter * 10), padding: 0.78 }
        );
        cameraTargetRef.current.copy(framed.target);
        cameraDistanceRef.current = framed.distance;
        updateCameraPosition();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraMode, selectedPortId, version, activeDirection, dockCollapsed, mobilePanel]);

  // Al proponer un recorrido de conexión, se encuadra entero en el área libre para compararlo con los otros
  useEffect(() => {
    const route = connectRoutes[connectIndex];
    if (!route || !cameraRef.current || !containerRef.current) return;
    const box = new THREE.Box3().setFromPoints(route.points);
    const viewW = containerRef.current.clientWidth || window.innerWidth;
    const viewH = containerRef.current.clientHeight || window.innerHeight;
    const framed = computeFramedView(
      box,
      cameraAzimuthRef.current,
      cameraPolarRef.current,
      viewW,
      viewH,
      getSafeViewportInsets(),
      { minDistance: 400, padding: 0.78 }
    );
    cameraTargetRef.current.copy(framed.target);
    cameraDistanceRef.current = framed.distance;
    updateCameraPosition();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectRoutes, connectIndex]);

  // Reconstrucción reactiva del modelo. Solo se rearman las piezas cuya forma, posición o color
  // cambió; el resto sigue en la malla fusionada que ya estaba (ver incrementalBatches.ts)
  useEffect(() => {
    const pipeGroup = pipeGroupRef.current;
    if (!pipeGroup) return;
    if (!modelMaterialsRef.current) {
      modelMaterialsRef.current = createModelMaterials();
      modelMaterialsRef.current.setVisualStyle(useUiConfigStore.getState().visualStyle);
    }
    if (!incrementalRef.current) incrementalRef.current = new IncrementalBatches();
    const materials = modelMaterialsRef.current;

    // Vista por spools: un color por spool y gris para el material de montaje
    const spoolResult = spoolView || qaView ? computeSpools(graph) : null;
    const spoolColorIndex = new Map(spoolResult?.spools.map((sp) => [sp.id, sp.colorIndex]) ?? []);
    const qaResolved = qaView && spoolResult ? resolveSpoolQa(graph, spoolResult, spoolQa, weldLog) : null;
    // Vista de campo: lo que cambió respecto del PCF de Plant, por color
    const fieldColor = new Map<string, number>();
    if (fieldView && fieldBaseline) {
      for (const ch of diffStates(fieldBaseline, graph.serialize())) {
        const color = FIELD_COLORS[ch.kind];
        for (const id of ch.componentIds ?? [ch.componentId]) {
          // Lo agregado o editado se ve antes que lo solo movido
          if (!fieldColor.has(id) || ch.kind === 'added' || ch.kind === 'edited') fieldColor.set(id, color);
        }
      }
    }
    // Vista por color de línea (estilo Plant 3D)
    const sortedLines = colorByLine
      ? Array.from(new Set(Array.from(graph.components.values(), (c) => lineOf(graph, c)).filter(Boolean))).sort()
      : [];
    const revision = activeRevision();
    const colorOf = (compId: string): number | null => {
      if (revision) return revisionColor(revision.currentKinds, compId);
      if (qaView && spoolResult && qaResolved) {
        const sid = spoolResult.spoolOf.get(compId);
        const st = sid ? qaResolved.get(sid)?.stage : undefined;
        return st ? QA_STAGE_COLORS[st] : QA_ERECTION_COLOR;
      }
      if (fieldView && fieldBaseline) return fieldColor.get(compId) ?? FIELD_UNCHANGED_COLOR;
      if (spoolResult && spoolView) {
        const sid = spoolResult.spoolOf.get(compId);
        return sid ? SPOOL_COLORS[(spoolColorIndex.get(sid) ?? 0) % SPOOL_COLORS.length] : ERECTION_COLOR;
      }
      if (colorByLine) {
        const comp = graph.components.get(compId);
        const line = comp ? lineOf(graph, comp) : '';
        return line ? colorForLine(line, sortedLines) : null;
      }
      return null;
    };

    const specs = modelPieces(graph, {
      materials,
      // Con una línea aislada u oculta, lo demás no se dibuja (ni se puede tocar)
      visibleIds: shownIds(graph, isolation, hiddenLines),
      colliding: collidingComponentIds,
      colorOf
    });
    // Después: las líneas comparadas se dibujan como quedan en la revisión (solo para mirar)
    if (revision && revisionView === 'after') {
      const next = modelPieces(revision.nextGraph, {
        materials,
        visibleIds: isolatedIds(revision.nextGraph, isolation, hiddenLines),
        colliding: new Set(),
        colorOf: (id) => revisionColor(revision.nextKinds, id)
      });
      specs.push(...next.map((s) => ({ ...s, key: `#rev/${s.key}`, pickable: false })));
    }
    const { batches, rest } = incrementalRef.current.update(specs);
    // Lo que sale de la escena no se libera acá: son mallas guardadas o ya liberadas por update()
    pipeGroup.clear();
    for (const obj of [...batches, ...rest]) pipeGroup.add(obj);
    batchesRef.current = batches;
    requestRenderRef.current();
  }, [graph, version, revisionView, collidingComponentIds, spoolView, fieldView, fieldBaseline, qaView, spoolQa, weldLog, isolation, hiddenLines, colorByLine]);

  // Al cerrar el visor se sueltan las mallas guardadas, asistencia visual y materiales del modelo
  useEffect(
    () => () => {
      disposeScaleAssist(scaleAssistRef.current);
      scaleAssistRef.current = null;
      incrementalRef.current?.dispose();
      incrementalRef.current = null;
      modelMaterialsRef.current?.dispose();
      modelMaterialsRef.current = null;
    },
    []
  );

  // Asistencia visual automática a gran escala: ejes nítidos y nodos en accesorios/soldaduras de campo
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (scaleAssistRef.current) {
      scene.remove(scaleAssistRef.current.group);
      disposeScaleAssist(scaleAssistRef.current);
      scaleAssistRef.current = null;
    }
    const visibleIds = shownIds(graph, isolation, hiddenLines);
    const spoolResult = spoolView || qaView ? computeSpools(graph) : null;
    const spoolColorIndex = new Map(spoolResult?.spools.map((sp) => [sp.id, sp.colorIndex]) ?? []);
    const qaResolved = qaView && spoolResult ? resolveSpoolQa(graph, spoolResult, spoolQa, weldLog) : null;
    const fieldColor = new Map<string, number>();
    if (fieldView && fieldBaseline) {
      for (const ch of diffStates(fieldBaseline, graph.serialize())) {
        const color = FIELD_COLORS[ch.kind];
        for (const id of ch.componentIds ?? [ch.componentId]) {
          if (!fieldColor.has(id) || ch.kind === 'added' || ch.kind === 'edited') fieldColor.set(id, color);
        }
      }
    }
    const sortedLines = colorByLine
      ? Array.from(new Set(Array.from(graph.components.values(), (c) => lineOf(graph, c)).filter(Boolean))).sort()
      : [];
    const revision = activeRevision();
    const colorOf = (compId: string): number | null => {
      if (revision) return revisionColor(revision.currentKinds, compId);
      if (qaView && spoolResult && qaResolved) {
        const sid = spoolResult.spoolOf.get(compId);
        const st = sid ? qaResolved.get(sid)?.stage : undefined;
        return st ? QA_STAGE_COLORS[st] : QA_ERECTION_COLOR;
      }
      if (fieldView && fieldBaseline) return fieldColor.get(compId) ?? FIELD_UNCHANGED_COLOR;
      if (spoolResult && spoolView) {
        const sid = spoolResult.spoolOf.get(compId);
        return sid ? SPOOL_COLORS[(spoolColorIndex.get(sid) ?? 0) % SPOOL_COLORS.length] : ERECTION_COLOR;
      }
      if (colorByLine) {
        const comp = graph.components.get(compId);
        const line = comp ? lineOf(graph, comp) : '';
        return line ? colorForLine(line, sortedLines) : null;
      }
      return null;
    };
    const assist = buildScaleAssistVisuals(graph, {
      visibleIds,
      selectedComponentId,
      outdoor: visualStyle === 'outdoor',
      colorOf
    });
    scene.add(assist.group);
    scaleAssistRef.current = assist;
    requestRenderRef.current();
  }, [graph, version, revisionView, collidingComponentIds, spoolView, fieldView, fieldBaseline, qaView, spoolQa, weldLog, isolation, hiddenLines, colorByLine, visualStyle, selectedComponentId]);

  // Pieza elegida y selección múltiple: se apagan sus triángulos en las mallas fusionadas y se
  // dibujan aparte con el color de selección. Elegir otra pieza no rearma el modelo.
  useEffect(() => {
    const pipeGroup = pipeGroupRef.current;
    if (!pipeGroup) return;
    const batches = batchesRef.current;
    const visibleIds = shownIds(graph, isolation, hiddenLines);

    const selectedMaterial = new THREE.MeshStandardMaterial({
      color: 0x00f0ff,
      emissive: 0x0284c7,
      emissiveIntensity: 0.45,
      roughness: 0.2,
      metalness: 0.8,
      side: THREE.DoubleSide
    });
    // Piezas de la selección múltiple (violeta)
    const multiMaterial = new THREE.MeshStandardMaterial({
      color: 0xa78bfa,
      emissive: 0x5b21b6,
      emissiveIntensity: 0.5,
      roughness: 0.3,
      metalness: 0.6,
      side: THREE.DoubleSide
    });

    // El soporte elegido también se dibuja aparte, resaltado
    const supportMark = selectedSupportId ? graph.supports.get(selectedSupportId) : undefined;
    const supportHost = supportMark ? graph.supportHost(supportMark) : null;

    const highlighted = new Map<string, THREE.Material>();
    if (!multiMode && selectedComponentId) highlighted.set(selectedComponentId, selectedMaterial);
    for (const id of multiSelect) highlighted.set(id, multiMaterial);

    const overlay = new THREE.Group();
    const hidden: Array<[THREE.Mesh[], string]> = [];
    for (const [id, material] of highlighted) {
      const comp = graph.components.get(id);
      if (!comp || (visibleIds && !visibleIds.has(id))) continue;
      const obj = buildComponentObject(comp, {
        materials: { pipe: material, fitting: material, tee: material, flange: material, valve: material, trim: material },
        pick: () => material,
        hostOuterDiameter: comp.type === 'OLET' ? graph.oletHost(comp)?.parameters.outerDiameter : undefined
      });
      if (!obj) continue;
      obj.traverse((child) => (child.userData = { ...child.userData, componentId: id }));
      overlay.add(obj);
      hidden.push([setPieceHidden(batches, id, true), id]);
    }
    if (supportMark && supportHost && (!visibleIds || visibleIds.has(supportHost.id))) {
      overlay.add(buildSupportObject(supportMark, supportHost, selectedMaterial));
      hidden.push([setPieceHidden(batches, `${SUPPORT_KEY}${supportMark.id}`, true), `${SUPPORT_KEY}${supportMark.id}`]);
      // Cotas a cada lado, corridas del caño hacia arriba (o de costado si el caño es vertical)
      const dims = supportDimensions(graph, supportMark);
      if (dims) {
        const side = Math.abs(dims.axis.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
        side.addScaledVector(dims.axis, -side.dot(dims.axis)).normalize();
        const off = side.multiplyScalar((supportHost.parameters.outerDiameter || 60) / 2 + 160);
        const pts: THREE.Vector3[] = [];
        const tick = (p: THREE.Vector3) => {
          pts.push(p.clone().addScaledVector(off, 0.35), p.clone().addScaledVector(off, 1.12));
          // Marca oblicua en la línea de cota, como en los planos
          const a = p.clone().add(off);
          const t = dims.axis.clone().multiplyScalar(30).add(off.clone().setLength(30));
          pts.push(a.clone().sub(t), a.clone().add(t));
        };
        const ends = [dims.back, dims.ahead];
        tick(supportMark.position);
        ends.forEach((d, i) => {
          tick(d.to);
          pts.push(supportMark.position.clone().add(off), d.to.clone().add(off));
          supDimPosRef.current[i] = d.distanceMm > 1 ? supportMark.position.clone().lerp(d.to, 0.5).add(off) : null;
        });
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x67e8f9, depthTest: false, transparent: true }));
        lines.renderOrder = 10;
        overlay.add(lines);
      }
    } else {
      supDimPosRef.current = [null, null];
    }
    pipeGroup.add(overlay);
    requestRenderRef.current();

    return () => {
      pipeGroup.remove(overlay);
      disposeObject(overlay);
      // Solo se vuelve a prender lo que apagó este efecto (no lo apagado por una edición)
      for (const [changed, id] of hidden) setPieceHidden(changed, id, false);
      requestRenderRef.current();
    };
  }, [graph, version, revisionView, collidingComponentIds, spoolView, fieldView, fieldBaseline, isolation, hiddenLines, selectedComponentId, selectedSupportId, multiSelect, multiMode]);

  // Bocas libres: anillo, esfera para tocar y flecha, con escala mínima en píxeles para verse desde lejos
  useEffect(() => {
    const portsGroup = portsGroupRef.current;
    if (!portsGroup) return;
    disposeObject(portsGroup);
    while (portsGroup.children.length > 0) portsGroup.remove(portsGroup.children[0]);
    portMarkersRef.current = [];
    const visibleIds = shownIds(graph, isolation, hiddenLines);

    const openPorts = graph.getOpenPorts();
    for (const port of openPorts) {
      if (visibleIds && !visibleIds.has(port.componentId)) continue;
      const isSelected = port.id === selectedPortId;
      const parentComp = graph.components.get(port.componentId);
      const isTeeBranch = parentComp?.type === 'TEE' && parentComp.ports[2]?.id === port.id;

      // Color: Verde brillante si es la boca activa, Ámbar si es el ramal libre de una Te, Cyan para otras bocas
      const gripColor = isSelected ? 0x22c55e : isTeeBranch ? 0xf59e0b : 0x00e5ff;

      const marker = new THREE.Group();
      marker.position.copy(port.position);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), port.direction);
      marker.quaternion.copy(quat);

      // Geometría definida en unidades de píxel pantalla; en renderFrame se escala con max(mmPerPx, od/18)
      const portGeom = new THREE.RingGeometry(isSelected ? 7.5 : 6.5, isSelected ? 12.5 : 10.5, 24);
      const portMat = new THREE.MeshBasicMaterial({
        color: gripColor,
        side: THREE.DoubleSide,
        depthTest: false,
        transparent: true,
        opacity: 0.95
      });
      const portMesh = new THREE.Mesh(portGeom, portMat);
      portMesh.renderOrder = 14;
      portMesh.userData = { portId: port.id, componentId: port.componentId };
      marker.add(portMesh);

      // Esfera interactiva de impacto (Hit Target grande para tocar fácilmente con el dedo o mouse)
      const hitSphereGeom = new THREE.SphereGeometry(isSelected ? 16 : 14, 14, 12);
      const hitSphereMat = new THREE.MeshBasicMaterial({
        color: gripColor,
        transparent: true,
        opacity: isSelected ? 0.36 : 0.24,
        depthWrite: false,
        depthTest: false
      });
      const hitSphere = new THREE.Mesh(hitSphereGeom, hitSphereMat);
      hitSphere.renderOrder = 13;
      hitSphere.userData = { portId: port.id, componentId: port.componentId };
      marker.add(hitSphere);

      // Flecha corta saliendo de cada boca libre en el eje +Z local del marcador
      const stubArrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, 0, 1),
        new THREE.Vector3(0, 0, 0),
        isSelected ? 30 : 24,
        gripColor,
        8,
        5.5
      );
      stubArrow.renderOrder = 14;
      marker.add(stubArrow);

      portsGroup.add(marker);
      portMarkersRef.current.push({ group: marker, od: port.outerDiameter || 60.3 });
    }
    requestRenderRef.current();
  }, [graph, version, revisionView, selectedPortId, isolation, hiddenLines]);

  // Medida: dos marcas, la línea entre ellas y el cartel con la distancia
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !measurePoints.length) {
      measureMidRef.current = null;
      measureDotsRef.current = [];
      requestRenderRef.current();
      return;
    }
    const group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xf0abfc, depthTest: false, depthWrite: false, transparent: true });
    const dots = measurePoints.map((p) => {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(6, 14, 14), mat);
      dot.position.copy(p);
      dot.renderOrder = 20;
      group.add(dot);
      return dot;
    });
    if (measurePoints.length === 2) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(measurePoints),
        new THREE.LineBasicMaterial({ color: 0xf0abfc, depthTest: false, transparent: true })
      );
      line.renderOrder = 19;
      group.add(line);
      measureMidRef.current = measurePoints[0].clone().lerp(measurePoints[1], 0.5);
    } else {
      measureMidRef.current = null;
    }
    measureDotsRef.current = dots;
    scene.add(group);
    requestRenderRef.current();
    return () => {
      scene.remove(group);
      disposeObject(group);
      measureDotsRef.current = [];
      requestRenderRef.current();
    };
  }, [measurePoints]);

  // Centro de gravedad de un spool: cruz de tres ejes; el largo vertical es la línea del gancho
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !liftMark) return;
    const group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xfacc15, depthTest: false, depthWrite: false, transparent: true });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(7, 16, 16), mat);
    ball.renderOrder = 22;
    group.add(ball);
    const pts = [[-22, 0, 0], [22, 0, 0], [0, -22, 0], [0, 22, 0], [0, 0, -22], [0, 0, 70]].map((p) => new THREE.Vector3(...(p as [number, number, number])));
    const cross = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0xfacc15, depthTest: false, transparent: true })
    );
    cross.renderOrder = 21;
    group.add(cross);
    group.position.copy(liftMark.position);
    scene.add(group);
    liftDotRef.current = group;
    requestRenderRef.current();
    return () => {
      scene.remove(group);
      disposeObject(group);
      liftDotRef.current = null;
      requestRenderRef.current();
    };
  }, [liftMark]);

  // Caja de corte: seis planos de recorte y el contorno de la caja
  useEffect(() => {
    const scene = sceneRef.current;
    const renderer = rendererRef.current;
    if (!scene || !renderer) return;
    if (!sectionBox) {
      renderer.clippingPlanes = [];
      requestRenderRef.current();
      return;
    }
    const [x0, y0, z0] = sectionBox.min;
    const [x1, y1, z1] = sectionBox.max;
    const pad = 2;
    renderer.clippingPlanes = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0), -x0 + pad),
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), x1 + pad),
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -y0 + pad),
      new THREE.Plane(new THREE.Vector3(0, -1, 0), y1 + pad),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), -z0 + pad),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), z1 + pad)
    ];
    const helper = new THREE.Box3Helper(new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)), 0xf59e0b);
    const orthoCubeGroup = new THREE.Group();
    const sx = Math.max(1, x1 - x0);
    const sy = Math.max(1, y1 - y0);
    const sz = Math.max(1, z1 - z0);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const cz = (z0 + z1) / 2;
    const cubeGeom = new THREE.BoxGeometry(sx, sy, sz);
    const cubeMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.05,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const cubeMesh = new THREE.Mesh(cubeGeom, cubeMat);
    cubeMesh.position.set(cx, cy, cz);
    const topGeom = new THREE.PlaneGeometry(sx, sy);
    const topMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.11,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const topPlane = new THREE.Mesh(topGeom, topMat);
    topPlane.position.set(cx, cy, z1);
    orthoCubeGroup.add(cubeMesh, topPlane);
    scene.add(helper, orthoCubeGroup);
    requestRenderRef.current();
    return () => {
      scene.remove(helper, orthoCubeGroup);
      helper.geometry.dispose();
      (helper.material as THREE.Material).dispose();
      cubeGeom.dispose();
      cubeMat.dispose();
      topGeom.dispose();
      topMat.dispose();
      renderer.clippingPlanes = [];
      requestRenderRef.current();
    };
  }, [sectionBox]);

  // Cursor de trazado sobre el modelo: compás de Plant en la boca activa, caño fantasma, manija para
  // dar el largo arrastrando y vista previa del recorrido al conectar dos bocas. Va aparte de las
  // mallas para que arrastrar el largo no reconstruya todo el modelo.
  useEffect(() => {
    const cursorGroup = cursorGroupRef.current;
    if (!cursorGroup) return;
    disposeObject(cursorGroup);
    while (cursorGroup.children.length > 0) cursorGroup.remove(cursorGroup.children[0]);
    gizmoRef.current = null;
    handleRef.current = null;
    gripsRef.current = [];
    dimPosRef.current = null;

    // Caño elegido: grips cuadrados en los extremos para estirarlo y cota en el medio
    const picked = !multiMode && selectedComponentId ? graph.components.get(selectedComponentId) : undefined;
    if (picked && picked.type === 'PIPE' && picked.ports.length >= 2 && !connectRoutes.length) {
      const live = stretch && stretch.compId === picked.id ? stretch : null;
      for (const anchor of ['start', 'end'] as const) {
        const fixed = anchor === 'start' ? picked.ports[0] : picked.ports[1];
        const moving = anchor === 'start' ? picked.ports[1] : picked.ports[0];
        const pos =
          live && live.anchor === anchor ? fixed.position.clone().addScaledVector(moving.direction, live.length) : moving.position.clone();
        const grip = new THREE.Group();
        grip.position.copy(pos);
        const edge = new THREE.Mesh(new THREE.BoxGeometry(15, 15, 15), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
        const core = new THREE.Mesh(new THREE.BoxGeometry(11, 11, 11), new THREE.MeshBasicMaterial({ color: 0x2563eb, depthTest: false, transparent: true }));
        edge.renderOrder = 1002;
        core.renderOrder = 1003;
        const grab = new THREE.Mesh(new THREE.SphereGeometry(22, 8, 8), new THREE.MeshBasicMaterial({ visible: false }));
        grab.userData = { stretchAnchor: anchor, compId: picked.id };
        grip.add(edge, core, grab);
        cursorGroup.add(grip);
        gripsRef.current.push(grip);
      }
      if (live) {
        const fixed = live.anchor === 'start' ? picked.ports[0] : picked.ports[1];
        const moving = live.anchor === 'start' ? picked.ports[1] : picked.ports[0];
        const end = fixed.position.clone().addScaledVector(moving.direction, live.length);
        const r = (picked.parameters.outerDiameter || 60.3) / 2 + 2;
        const ghost = new THREE.Mesh(
          new THREE.CylinderGeometry(r, r, live.length, 20, 1, true),
          new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false })
        );
        ghost.position.copy(fixed.position.clone().lerp(end, 0.5));
        ghost.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), moving.direction.clone().normalize());
        cursorGroup.add(ghost);
        dimPosRef.current = fixed.position.clone().lerp(end, 0.5);
      } else {
        dimPosRef.current = picked.ports[0].position.clone().lerp(picked.ports[1].position, 0.5);
      }
    }

    // Solo la boca elegida enciende el cursor: sin boca activa no hay compás ni caño fantasma
    const activePort = selectedPortId ? graph.ports.get(selectedPortId) ?? null : null;
    // Sin modelo todavía, el primer tramo sale del origen
    const origin = activePort ? activePort.position.clone() : graph.components.size === 0 ? new THREE.Vector3(0, 0, 0) : null;
    if (!origin || (activePort && activePort.connectedJointId)) {
      requestRenderRef.current();
      return;
    }

    const overlay = (color: number, opacity = 1) =>
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false });
    const Y_UP = new THREE.Vector3(0, 1, 0);
    const od = activePort?.outerDiameter || 60.3;

    // Recorrido propuesto para conectar con otra boca
    const route = connectRoutes[connectIndex];
    if (route) {
      const routeMat = new THREE.MeshBasicMaterial({ color: 0xe879f9, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
      for (let k = 0; k + 1 < route.points.length; k++) {
        const a = route.points[k];
        const b = route.points[k + 1];
        const len = a.distanceTo(b);
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(od / 2, od / 2, len, 20), routeMat);
        leg.position.copy(a.clone().lerp(b, 0.5));
        leg.quaternion.setFromUnitVectors(Y_UP, b.clone().sub(a).normalize());
        cursorGroup.add(leg);
        if (k > 0) {
          const knee = new THREE.Mesh(new THREE.SphereGeometry(od * 0.62, 16, 12), routeMat);
          knee.position.copy(a);
          cursorGroup.add(knee);
        }
      }
      const axisLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(route.points),
        new THREE.LineBasicMaterial({ color: 0xf5d0fe, depthTest: false, transparent: true })
      );
      axisLine.renderOrder = 998;
      cursorGroup.add(axisLine);
      const target = connectTargetId ? graph.ports.get(connectTargetId) : null;
      if (target) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(od * 0.9, od * 0.12, 10, 28), overlay(0xe879f9));
        ring.position.copy(target.position);
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), target.direction);
        ring.renderOrder = 998;
        cursorGroup.add(ring);
      } else if (connectTargetNozzle) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(od * 0.9, od * 0.12, 10, 28), overlay(0xe879f9));
        ring.position.set(...connectTargetNozzle.position);
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...connectTargetNozzle.direction).normalize());
        ring.renderOrder = 998;
        cursorGroup.add(ring);
      }
      requestRenderRef.current();
      return;
    }

    const lenMm = Math.max(1, parseFloat(numpadValue) || 500);
    const arrowDir = activeDirection.clone().normalize();
    // La medida es de centro a centro: desde un accesorio, el caño es más corto que lo escrito
    const advance = activePort ? advanceAlong(graph, activePort, arrowDir) : 0;
    const pipeMm = Math.max(1, lenMm - advance);
    const previewEnd = origin.clone().addScaledVector(arrowDir, pipeMm);

    // Caño fantasma con el diámetro real y el largo que se va a trazar
    const ghostGeom = new THREE.CylinderGeometry(od / 2, od / 2, pipeMm, 20, 1, true);
    const ghost = new THREE.Mesh(
      ghostGeom,
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.26, side: THREE.DoubleSide, depthWrite: false })
    );
    ghost.position.copy(origin.clone().lerp(previewEnd, 0.5));
    ghost.quaternion.setFromUnitVectors(Y_UP, arrowDir);
    cursorGroup.add(ghost);

    const previewLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([origin, previewEnd]),
      new THREE.LineDashedMaterial({ color: 0x38bdf8, dashSize: 40, gapSize: 20 })
    );
    previewLine.computeLineDistances();
    cursorGroup.add(previewLine);

    // Compás: una flecha por eje (X rojo, Y verde, Z azul); se toca la flecha para elegir la dirección.
    // No se ofrece volver sobre la propia boca (180°).
    const gizmo = new THREE.Group();
    gizmo.position.copy(origin);
    const AXIS_COLOR = [0xef4444, 0x22c55e, 0x3b82f6];
    for (let axis = 0; axis < 3; axis++) {
      for (const sign of [1, -1]) {
        const dir = new THREE.Vector3().setComponent(axis, sign);
        if (activePort && activePort.direction.dot(dir) < -0.99) continue;
        const isActive = arrowDir.dot(dir) > 0.99;
        const quat = new THREE.Quaternion().setFromUnitVectors(Y_UP, dir);
        const mat = overlay(isActive ? 0xfacc15 : AXIS_COLOR[axis], isActive ? 1 : 0.8);
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(isActive ? 3 : 2, isActive ? 3 : 2, 40, 8), mat);
        shaft.position.copy(dir.clone().multiplyScalar(38));
        shaft.quaternion.copy(quat);
        const tip = new THREE.Mesh(new THREE.ConeGeometry(isActive ? 10 : 7.5, 18, 14), mat);
        tip.position.copy(dir.clone().multiplyScalar(67));
        tip.quaternion.copy(quat);
        // Zona de toque de 44 px alrededor de la punta
        const hit = new THREE.Mesh(new THREE.SphereGeometry(22, 8, 8), new THREE.MeshBasicMaterial({ visible: false }));
        hit.position.copy(dir.clone().multiplyScalar(64));
        hit.userData = { axisDir: [dir.x, dir.y, dir.z] };
        for (const m of [shaft, tip]) m.renderOrder = 999;
        gizmo.add(shaft, tip, hit);
      }
    }
    if (showPlantCompass) {
      gizmo.add(
        buildPlantCompassGroup({
          activeDir: arrowDir,
          portDir: activePort?.direction ?? null
        })
      );
    }
    cursorGroup.add(gizmo);
    gizmoRef.current = gizmo;

    // Manija en la punta del caño fantasma: se arrastra para dar el largo
    const handle = new THREE.Group();
    handle.position.copy(previewEnd);
    const knobRing = new THREE.Mesh(new THREE.SphereGeometry(11, 20, 14), overlay(0xffffff));
    const knob = new THREE.Mesh(new THREE.SphereGeometry(8, 20, 14), overlay(0x22c55e));
    knobRing.renderOrder = 1000;
    knob.renderOrder = 1001;
    const grab = new THREE.Mesh(new THREE.SphereGeometry(26, 8, 8), new THREE.MeshBasicMaterial({ visible: false }));
    grab.userData = { lengthHandle: true };
    handle.add(knobRing, knob, grab);
    handle.userData = { origin: origin.clone().addScaledVector(arrowDir, -advance), dir: arrowDir };
    cursorGroup.add(handle);
    handleRef.current = handle;
    requestRenderRef.current();
  }, [graph, version, selectedPortId, selectedComponentId, activeDirection, numpadValue, connectRoutes, connectIndex, connectTargetId, connectTargetNozzle, multiMode, stretch, showPlantCompass]);

  // Proyectar etiquetas cuando se encienden o cambian
  useEffect(() => {
    requestRenderRef.current();
  }, [labels]);

  // Otra pieza elegida: se cierra la edición de la cota (salvo que se haya tocado la cota de una etiqueta)
  useEffect(() => {
    const comp = selectedComponentId ? graph.components.get(selectedComponentId) : undefined;
    if (pendingLengthEditRef.current && comp?.type === 'PIPE' && comp.ports.length >= 2) {
      setLengthEdit(String(Math.round(comp.parameters.cutLength || comp.ports[0].position.distanceTo(comp.ports[1].position))));
    } else setLengthEdit(null);
    pendingLengthEditRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedComponentId, version]);

  // La referencia de obra, los equipos y las estructuras se guardan con el proyecto
  useEffect(() => {
    void useReferenceStore.getState().loadForActiveProject();
    void useEquipmentStore.getState().loadForActiveProject();
    void useStructureStore.getState().loadForActiveProject();
    void useOrthoViewsStore.getState().loadForActiveProject();
    void useMockupStore.getState().loadForActiveProject();
  }, [graph]);

  // Equipos de proceso (tanques, recipientes, bombas, etc.) con boquillas conectables
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !equipmentItems.length) {
      requestRenderRef.current();
      return;
    }
    const group = new THREE.Group();
    group.name = 'equipment-layer';
    for (const eq of equipmentItems) {
      if (!eq.visible) continue;
      group.add(buildEquipmentGroup(eq, visualStyle, eq.id === selectedEquipmentId));
    }
    scene.add(group);
    equipmentGroupRef.current = group;
    requestRenderRef.current();
    return () => {
      scene.remove(group);
      disposeObject(group);
      if (equipmentGroupRef.current === group) equipmentGroupRef.current = null;
      requestRenderRef.current();
    };
  }, [equipmentItems, visualStyle, selectedEquipmentId]);

  // Estructuras metálicas (W / IPE / HEB / UPN), bases H°A° y sleepers
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !structureItems.length) {
      requestRenderRef.current();
      return;
    }
    const group = new THREE.Group();
    group.name = 'structure-layer';
    for (const st of structureItems) {
      if (!st.visible) continue;
      group.add(buildStructureGroup(st, visualStyle, st.id === selectedStructureId));
    }
    scene.add(group);
    structureGroupRef.current = group;
    requestRenderRef.current();
    return () => {
      scene.remove(group);
      disposeObject(group);
      if (structureGroupRef.current === group) structureGroupRef.current = null;
      requestRenderRef.current();
    };
  }, [structureItems, visualStyle, selectedStructureId]);

  // Envolvente translúcida de aislación térmica (Toggle Insulation Display de Plant 3D)
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !showInsulation || insulationThicknessMm <= 0 || graph.components.size === 0) {
      requestRenderRef.current();
      return;
    }
    const visibleIds = shownIds(graph, isolation, hiddenLines);
    const group = buildInsulationGroup(graph, insulationThicknessMm, visibleIds);
    scene.add(group);
    requestRenderRef.current();
    return () => {
      scene.remove(group);
      disposeObject(group);
      requestRenderRef.current();
    };
  }, [showInsulation, insulationThicknessMm, graph, version, revisionView, isolation, hiddenLines]);

  // Referencia de obra: las líneas del DXF, en gris, debajo del modelo
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !reference || !reference.segments.length) {
      requestRenderRef.current();
      return;
    }
    const positions = new Float32Array(reference.segments.length);
    for (let i = 0; i < positions.length; i++) positions[i] = reference.segments[i] * reference.scale;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: 0x7c8aa0, transparent: true, opacity: 0.75 }));
    lines.visible = reference.visible;
    lines.userData.reference = true;
    scene.add(lines);
    refGroupRef.current = lines;
    requestRenderRef.current();
    return () => {
      scene.remove(lines);
      geometry.dispose();
      (lines.material as THREE.Material).dispose();
      if (refGroupRef.current === lines) refGroupRef.current = null;
      requestRenderRef.current();
    };
  }, [reference]);

  // Gestos multitáctiles y selección 3D CAD:
  // - Tap corto (< 8px): Selecciona puerto abierto (boca/ramal) o selecciona cañería/accesorio en 3D
  // - Arrastrar con 1 dedo: Órbita 3D libre alrededor de la escena (en cualquier modo)
  // - 2 dedos: Paneo y Pellizco (Pinch-to-zoom) simultáneos
  const rayFromPointer = (e: React.PointerEvent): THREE.Raycaster | null => {
    if (!cameraRef.current || !containerRef.current) return null;
    const rect = containerRef.current.getBoundingClientRect();
    const mouse = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, cameraRef.current);
    return raycaster;
  };

  /** Lo que quedó fuera de la caja de corte no se ve, así que tampoco se puede tocar */
  const inSection = (p: THREE.Vector3) => {
    const box = usePipingStore.getState().sectionBox;
    if (!box) return true;
    return [p.x, p.y, p.z].every((v, i) => v >= box.min[i] - 2 && v <= box.max[i] + 2);
  };

  /** Punto de medida para un toque sobre una pieza: sus bocas o, en un caño, el punto del eje */
  const measurePointFor = (compId: string, hitPoint: THREE.Vector3): THREE.Vector3 => {
    const comp = usePipingStore.getState().graph.components.get(compId);
    if (!comp || !comp.ports.length) return hitPoint.clone();
    if (comp.type === 'PIPE' && comp.ports.length >= 2) {
      const a = comp.ports[0].position;
      const axis = comp.ports[1].position.clone().sub(a);
      const len = axis.length();
      axis.normalize();
      const t = THREE.MathUtils.clamp(hitPoint.clone().sub(a).dot(axis), 0, len);
      // Cerca de una punta se toma la punta
      const snap = Math.min(len / 3, Math.max(comp.parameters.outerDiameter, len * 0.12));
      if (t < snap) return a.clone();
      if (t > len - snap) return comp.ports[1].position.clone();
      return a.clone().addScaledVector(axis, t);
    }
    let best = comp.ports[0].position;
    for (const p of comp.ports) if (p.position.distanceTo(hitPoint) < best.distanceTo(hitPoint)) best = p.position;
    return best.clone();
  };

  /** Selección combinada: raycast exacto + imán en espacio de pantalla (24 px táctil / 16 px mouse) con prioridad a accesorios */
  const pickModelAt = (clientX: number, clientY: number, isTouch: boolean): ScreenHit | null => {
    const cam = cameraRef.current;
    const container = containerRef.current;
    if (!cam || !container) return null;
    const rect = container.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const store = usePipingStore.getState();
    const visibleIds = shownIds(store.graph, store.isolation, store.hiddenLines);

    const screenHit = findScreenComponentHit(store.graph, cam, localX, localY, rect.width, rect.height, {
      visibleIds,
      inSection,
      thresholdPx: isTouch ? 24 : 16,
      allowSupports: !store.alignPicking && !store.multiMode && !store.supportPlacing
    });

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2((localX / rect.width) * 2 - 1, -(localY / rect.height) * 2 + 1),
      cam
    );
    let exactHit: ScreenHit | null = null;
    if (pipeGroupRef.current) {
      for (const hit of raycaster.intersectObjects(pipeGroupRef.current.children, true)) {
        const supportId = hit.object.userData?.supportId as string | undefined;
        if (supportId && inSection(hit.point) && !store.alignPicking && !store.multiMode && !store.supportPlacing) {
          exactHit = { kind: 'support', supportId, point: hit.point.clone(), distPx: 0, isFitting: true };
          break;
        }
        const compId = hit.object.userData?.componentId || hit.object.parent?.userData?.componentId;
        if (compId && inSection(hit.point)) {
          const comp = store.graph.components.get(compId as string);
          exactHit = {
            kind: 'component',
            compId: compId as string,
            point: hit.point.clone(),
            distPx: 0,
            isFitting: comp ? comp.type !== 'PIPE' : false
          };
          break;
        }
      }
    }

    // En esquinas caño largo + codo, si el rayo exacto tocó el caño pero hay un accesorio/soporte cerca del dedo, priorizarlo
    if (exactHit && !exactHit.isFitting && screenHit?.isFitting && screenHit.distPx <= 18) {
      return screenHit;
    }
    return exactHit ?? screenHit;
  };

  /** Encuentra un punto 3D de referencia bajo un punto de pantalla (para anclar zoom y órbita) */
  const anchorPointAtScreen = (clientX: number, clientY: number): THREE.Vector3 | null => {
    const cam = cameraRef.current;
    const container = containerRef.current;
    if (!cam || !container) return null;
    const rect = container.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const store = usePipingStore.getState();
    const visibleIds = shownIds(store.graph, store.isolation, store.hiddenLines);

    // 1. Boca libre cercana
    let bestPortDist = 42;
    let bestPortPos: THREE.Vector3 | null = null;
    for (const port of store.graph.getOpenPorts()) {
      if (visibleIds && !visibleIds.has(port.componentId)) continue;
      const ndc = port.position.clone().project(cam);
      if (ndc.z > 1) continue;
      const d = Math.hypot(((ndc.x + 1) / 2) * rect.width - localX, ((1 - ndc.y) / 2) * rect.height - localY);
      if (d < bestPortDist) {
        bestPortDist = d;
        bestPortPos = port.position.clone();
      }
    }
    if (bestPortPos) return bestPortPos;

    // 2. Pieza cercana (umbral generoso para pellizcar alrededor de un codo o caño de 10 m)
    const hit = findScreenComponentHit(store.graph, cam, localX, localY, rect.width, rect.height, {
      visibleIds,
      inSection,
      thresholdPx: 56,
      allowSupports: true
    });
    return hit ? hit.point : null;
  };

  /** Acerca la cámara a un punto 3D concreto, respetando los paneles del teléfono */
  const focusAtPoint = (point: THREE.Vector3, radiusMm = 500, minDistance = 1200) => {
    if (!containerRef.current) return;
    const box = new THREE.Box3(
      new THREE.Vector3(point.x - radiusMm, point.y - radiusMm, point.z - radiusMm),
      new THREE.Vector3(point.x + radiusMm, point.y + radiusMm, point.z + radiusMm)
    );
    const viewW = containerRef.current.clientWidth || window.innerWidth;
    const viewH = containerRef.current.clientHeight || window.innerHeight;
    const framed = computeFramedView(box, cameraAzimuthRef.current, cameraPolarRef.current, viewW, viewH, getSafeViewportInsets(), {
      minDistance,
      padding: 0.8
    });
    cameraTargetRef.current.copy(framed.target);
    cameraDistanceRef.current = framed.distance;
    updateCameraPosition();
  };

  /** Encuadra una pieza respetando los paneles del teléfono (doble toque o navegación ◀/▶) */
  const frameComponent = (compId: string, opts?: { tightFitting?: boolean; ids?: string[] }) => {
    const comp = usePipingStore.getState().graph.components.get(compId);
    if (!comp || !cameraRef.current || !containerRef.current) return;
    const box = new THREE.Box3();
    for (const p of comp.ports) box.expandByPoint(p.position);
    for (const pt of comp.centerline) box.expandByPoint(pt);
    for (const id of opts?.ids ?? []) for (const p of usePipingStore.getState().graph.components.get(id)?.ports ?? []) box.expandByPoint(p.position);
    if (box.isEmpty()) return;
    const isFitting = comp.type !== 'PIPE';
    frameBox(box, isFitting && opts?.tightFitting ? Math.max(700, (comp.parameters.outerDiameter || 60.3) * 11) : 500);
  };

  const frameBox = (box: THREE.Box3, minDistance: number) => {
    if (box.isEmpty() || !containerRef.current) return;
    const viewW = containerRef.current.clientWidth || window.innerWidth;
    const viewH = containerRef.current.clientHeight || window.innerHeight;
    const framed = computeFramedView(box, cameraAzimuthRef.current, cameraPolarRef.current, viewW, viewH, getSafeViewportInsets(), {
      minDistance,
      padding: 0.78
    });
    cameraTargetRef.current.copy(framed.target);
    cameraDistanceRef.current = framed.distance;
    updateCameraPosition();
  };

  /** Salta a la pieza anterior/siguiente conectada en el spool y la encuadra */
  const walkSpool = (delta: -1 | 1) => {
    const store = usePipingStore.getState();
    const visibleIds = shownIds(store.graph, store.isolation, store.hiddenLines);
    const nextId = stepSpoolComponent(store.graph, store.selectedComponentId, store.selectedPortId, delta, visibleIds);
    if (!nextId) return;
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(10);
    store.setSelectedComponentId(nextId);
    frameComponent(nextId, { tightFitting: true });
  };

  /** Acerca la vista a la pieza o boca libre activa */
  const focusActiveNode = () => {
    const store = usePipingStore.getState();
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(12);
    const port = store.selectedPortId ? store.graph.ports.get(store.selectedPortId) : undefined;
    const comp = store.selectedComponentId ? store.graph.components.get(store.selectedComponentId) : undefined;
    if (comp && comp.type !== 'PIPE') {
      frameComponent(comp.id, { tightFitting: true });
    } else if (port && !port.connectedJointId) {
      focusAtPoint(port.position, Math.max(250, port.outerDiameter * 4), 1200);
    } else if (comp) {
      frameComponent(comp.id, { tightFitting: true });
    } else {
      executeFrameAll();
    }
  };

  // La lista de avisos pide mostrar una pieza
  useEffect(() => {
    if (focusRequest?.points) frameBox(new THREE.Box3().setFromPoints(focusRequest.points), 900);
    else if (focusRequest) frameComponent(focusRequest.id, { tightFitting: true, ids: focusRequest.ids });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  const handlePointerDown = (e: React.PointerEvent) => {
    viewAnimRef.current = null;
    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // El puntero ya no está activo: se sigue sin captura
    }
    touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPointersRef.current.size === 1) {
      pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
      pinchAnchoredRef.current = false;
      orbitAnchoredRef.current = false;
      // Sobre la manija verde: el dedo da el largo en vez de orbitar
      const handle = handleRef.current;
      const raycaster = rayFromPointer(e);
      const gripHit = raycaster
        ? raycaster.intersectObjects(gripsRef.current, true).find((h) => h.object.userData?.stretchAnchor)
        : undefined;
      if (handle && raycaster && raycaster.intersectObject(handle, true).some((h) => h.object.userData?.lengthHandle)) {
        dragLengthRef.current = { origin: handle.userData.origin.clone(), dir: handle.userData.dir.clone() };
        if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(12);
      } else if (gripHit) {
        // Sobre un grip azul: el dedo estira el caño
        const { stretchAnchor, compId } = gripHit.object.userData as { stretchAnchor: 'start' | 'end'; compId: string };
        const comp = usePipingStore.getState().graph.components.get(compId);
        if (comp) {
          const fixed = stretchAnchor === 'start' ? comp.ports[0] : comp.ports[1];
          const moving = stretchAnchor === 'start' ? comp.ports[1] : comp.ports[0];
          const length = fixed.position.distanceTo(moving.position);
          dragStretchRef.current = {
            compId,
            anchor: stretchAnchor,
            fixed: fixed.position.clone(),
            dir: moving.direction.clone().normalize(),
            length,
            start: length
          };
          if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(12);
        }
      } else {
        // Mantener apretado sobre una pieza abre su menú
        const x = e.clientX;
        const y = e.clientY;
        const isTouch = e.pointerType === 'touch';
        const timer = window.setTimeout(() => openMenuAt(x, y, isTouch), 520);
        longPressRef.current = { timer, fired: false };
      }
    } else {
      pointerDownPosRef.current = null;
      dragLengthRef.current = null;
      dragStretchRef.current = null;
      setStretch(null);
      cancelLongPress();
      if (touchPointersRef.current.size === 2) {
        const pts = Array.from(touchPointersRef.current.values());
        previousTouchDistRef.current = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        previousTouchCenterRef.current = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        pinchAnchoredRef.current = false;
      }
    }
  };

  const cancelLongPress = () => {
    if (longPressRef.current && !longPressRef.current.fired) {
      window.clearTimeout(longPressRef.current.timer);
      longPressRef.current = null;
    }
  };

  const openMenuAt = (clientX: number, clientY: number, isTouch = true) => {
    const press = longPressRef.current;
    if (!press || !cameraRef.current || !containerRef.current || usePipingStore.getState().supportPlacing) return;
    const hit = pickModelAt(clientX, clientY, isTouch);
    if (!hit || hit.kind !== 'component') {
      longPressRef.current = null;
      return;
    }
    press.fired = true;
    const store = usePipingStore.getState();
    const compId = hit.compId;
    const comp = store.graph.components.get(compId);
    if (!comp) return;
    if (!store.multiMode) store.setSelectedComponentId(compId);
    let offsetMm: number | undefined;
    if (comp.type === 'PIPE' && comp.ports.length >= 2) offsetMm = axisOffset(comp, hit.point);
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(30);
    store.openPieceMenu({ x: clientX, y: clientY, componentId: compId, offsetMm });
  };

  /** Posición del dedo sobre un eje: distancia desde `origin` a lo largo de `dir`, y mm por píxel ahí */
  const pointOnAxis = (e: React.PointerEvent, origin: THREE.Vector3, dir: THREE.Vector3): { t: number; step: number } | null => {
    const raycaster = rayFromPointer(e);
    if (!raycaster || !cameraRef.current || !containerRef.current) return null;
    const r = raycaster.ray.direction;
    const w = origin.clone().sub(raycaster.ray.origin);
    const b = dir.dot(r);
    const denom = 1 - b * b;
    if (denom < 1e-3) return null;
    const mmPerPx = unitsPerPixelFor(cameraRef.current, origin, containerRef.current.clientHeight);
    return { t: (b * r.dot(w) - dir.dot(w)) / denom, step: mmPerPx < 1.2 ? 5 : mmPerPx < 8 ? 10 : 50 };
  };

  /** Largo que marca el dedo: el punto del eje de trazado más cercano al rayo del toque */
  const dragLength = (e: React.PointerEvent) => {
    const drag = dragLengthRef.current;
    const raycaster = rayFromPointer(e);
    if (!drag || !raycaster || !cameraRef.current || !containerRef.current) return;
    const r = raycaster.ray.direction;
    const w = drag.origin.clone().sub(raycaster.ray.origin);
    const b = drag.dir.dot(r);
    const denom = 1 - b * b;
    if (denom < 1e-3) return; // el eje apunta a la cámara: no se puede medir
    const t = (b * r.dot(w) - drag.dir.dot(w)) / denom;
    // El paso depende del zoom: de cerca 5 mm, de lejos 50 mm
    const mmPerPx = unitsPerPixelFor(cameraRef.current, drag.origin, containerRef.current.clientHeight);
    const step = mmPerPx < 1.2 ? 5 : mmPerPx < 8 ? 10 : 50;
    const length = Math.min(60000, Math.max(step, Math.round(t / step) * step));
    const state = usePipingStore.getState();
    if (String(length) !== state.numpadValue) state.setNumpadValue(String(length));
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const prevPtr = touchPointersRef.current.get(e.pointerId);
    if (!prevPtr) return;
    const dx = e.clientX - prevPtr.x;
    const dy = e.clientY - prevPtr.y;
    touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const pointers = Array.from(touchPointersRef.current.values());

    if (pointerDownPosRef.current && Math.hypot(e.clientX - pointerDownPosRef.current.x, e.clientY - pointerDownPosRef.current.y) > 9) {
      cancelLongPress();
    }

    if (pointers.length === 1 && longPressRef.current?.fired) {
      // Con el menú abierto el dedo ya no orbita ni panea
    } else if (pointers.length === 1 && dragStretchRef.current) {
      const drag = dragStretchRef.current;
      const at = pointOnAxis(e, drag.fixed, drag.dir);
      if (at) {
        const length = Math.min(60000, Math.max(at.step, Math.round(at.t / at.step) * at.step));
        if (length !== drag.length) {
          drag.length = length;
          setStretch({ compId: drag.compId, anchor: drag.anchor, length });
        }
      }
    } else if (pointers.length === 1 && dragLengthRef.current) {
      dragLength(e);
    } else if (pointers.length === 1) {
      if (useUiConfigStore.getState().arMode && useUiConfigStore.getState().arLocked) return;
      if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
        const cam = cameraRef.current;
        const container = containerRef.current;
        const mode = useUiConfigStore.getState().touchDragMode;
        const isPan = mode === 'pan' || e.buttons === 4 || e.shiftKey;
        if (isPan && cam && container) {
          panCameraTarget(cam, cameraTargetRef.current, dx, dy, container.clientHeight || 1);
          updateCameraPosition();
        } else {
          // Al empezar a girar, re-anclar profundidad al modelo cercano (sin salto visual) para no perder la pieza
          if (!orbitAnchoredRef.current && cam && container) {
            orbitAnchoredRef.current = true;
            const rect = container.getBoundingClientRect();
            const safe = getSafeViewportInsets();
            const cx = rect.left + safe.left + (rect.width - safe.left - safe.right) / 2;
            const cy = rect.top + safe.top + (rect.height - safe.top - safe.bottom) / 2;
            const anchor = anchorPointAtScreen(e.clientX, e.clientY) ?? anchorPointAtScreen(cx, cy);
            if (anchor) {
              cameraDistanceRef.current = reanchorDepthAlongView(cam, cameraTargetRef.current, cameraDistanceRef.current, anchor);
              updateCameraPosition(false);
            }
          }
          cameraAzimuthRef.current -= dx * 0.0055;
          cameraPolarRef.current = THREE.MathUtils.clamp(
            cameraPolarRef.current - dy * 0.0055,
            0.05,
            Math.PI - 0.05
          );
          updateCameraPosition();
        }
      }
    } else if (pointers.length === 2) {
      if (useUiConfigStore.getState().arMode && useUiConfigStore.getState().arLocked) return;
      // 2 dedos: Paneo 1:1 exacto + Zoom exponencial anclado al centro del pellizco
      const cam = cameraRef.current;
      const container = containerRef.current;
      if (!cam || !container) return;
      const rect = container.getBoundingClientRect();
      const viewW = rect.width || 1;
      const viewH = rect.height || 1;
      const p1 = pointers[0];
      const p2 = pointers[1];
      const currentDist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      const currentCenter = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };

      if (!pinchAnchoredRef.current) {
        pinchAnchoredRef.current = true;
        const anchor = anchorPointAtScreen(currentCenter.x, currentCenter.y);
        if (anchor) {
          cameraDistanceRef.current = reanchorDepthAlongView(cam, cameraTargetRef.current, cameraDistanceRef.current, anchor);
          updateCameraPosition(false);
        }
      }

      if (previousTouchDistRef.current !== null && previousTouchCenterRef.current !== null) {
        const panX = currentCenter.x - previousTouchCenterRef.current.x;
        const panY = currentCenter.y - previousTouchCenterRef.current.y;
        panCameraTarget(cam, cameraTargetRef.current, panX, panY, viewH);
        updateCameraPosition(false);

        if (previousTouchDistRef.current > 8 && currentDist > 8) {
          const scaleFactor = previousTouchDistRef.current / currentDist;
          cameraDistanceRef.current = zoomCameraAtScreenPoint(
            cam,
            cameraTargetRef.current,
            cameraDistanceRef.current,
            scaleFactor,
            currentCenter.x - rect.left,
            currentCenter.y - rect.top,
            viewW,
            viewH
          );
        }
        updateCameraPosition();
      }

      previousTouchDistRef.current = currentDist;
      previousTouchCenterRef.current = currentCenter;
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const stretched = dragStretchRef.current;
    const menuOpened = Boolean(longPressRef.current?.fired);
    cancelLongPress();
    longPressRef.current = null;
    const wasDraggingLength = Boolean(dragLengthRef.current) || Boolean(stretched) || menuOpened;
    dragLengthRef.current = null;
    dragStretchRef.current = null;
    if (stretched) {
      setStretch(null);
      if (Math.abs(stretched.length - stretched.start) > 0.5) {
        usePipingStore.getState().stretchPipe(stretched.compId, stretched.length, stretched.anchor);
      }
    }

    // Verificar si fue un Tap/Clic limpio (sin arrastrar la cámara) para seleccionar bocas o piezas 3D
    if (!wasDraggingLength && pointerDownPosRef.current && touchPointersRef.current.size === 1) {
      const moveDist = Math.hypot(
        e.clientX - pointerDownPosRef.current.x,
        e.clientY - pointerDownPosRef.current.y
      );

      if (moveDist < 9 && cameraRef.current && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const isTouch = e.pointerType === 'touch';
        const mouse = new THREE.Vector2(
          ((e.clientX - rect.left) / rect.width) * 2 - 1,
          -((e.clientY - rect.top) / rect.height) * 2 + 1
        );
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(mouse, cameraRef.current);

        let handled = false;
        const store = usePipingStore.getState();
        const firstComponentHit = (): { compId: string; point: THREE.Vector3 } | null => {
          const hit = pickModelAt(e.clientX, e.clientY, isTouch);
          return hit && hit.kind === 'component' ? { compId: hit.compId, point: hit.point } : null;
        };

        // Doble toque inteligente: en caños largos acerca al punto tocado; si ya estaba cerca o es accesorio, encuadra la pieza
        const now = performance.now();
        const last = lastTapRef.current;
        if (last && now - last.t < 330 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
          lastTapRef.current = null;
          const hit = firstComponentHit();
          if (hit) {
            const comp = store.graph.components.get(hit.compId);
            const pipeLen =
              comp && comp.type === 'PIPE' && comp.ports.length >= 2
                ? comp.ports[0].position.distanceTo(comp.ports[1].position)
                : 0;
            if (comp && comp.type === 'PIPE' && pipeLen > 2200 && cameraDistanceRef.current > 3200) {
              focusAtPoint(hit.point, 500, 1350);
            } else {
              frameComponent(hit.compId, { tightFitting: true });
            }
          } else {
            store.frameAll();
          }
          if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(15);
          handled = true;
        } else {
          lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
        }

        // Medir: el toque marca un punto en vez de seleccionar
        if (!handled && store.measureActive) {
          const hit = firstComponentHit();
          if (hit) {
            store.addMeasurePoint(measurePointFor(hit.compId, hit.point));
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(15);
          }
          handled = true;
        }

        // Colocando soportes: el toque en un caño (o en un codo, para el dummy leg) pone uno
        if (!handled && store.supportPlacing) {
          const hit = pickModelAt(e.clientX, e.clientY, isTouch);
          const comp = hit?.kind === 'component' ? store.graph.components.get(hit.compId) : undefined;
          if (hit && comp) {
            const before = store.supportPlacing.count;
            store.placeSupportOn(comp.id, comp.type === 'PIPE' ? pipeOffset(comp, hit.point) : 0, store.supportPlacing.template);
            const placed = (usePipingStore.getState().supportPlacing?.count ?? 0) > before;
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(placed ? 20 : [30, 40, 30]);
          }
          handled = true;
        }

        // Prioridad 0: flechas del compás sobre la boca activa (eligen la dirección de trazado)
        if (!handled && gizmoRef.current && !store.connectPicking) {
          const axisHit = raycaster.intersectObject(gizmoRef.current, true).find((h) => h.object.userData?.axisDir);
          if (axisHit) {
            const [x, y, z] = axisHit.object.userData.axisDir as [number, number, number];
            store.setActiveDirection(new THREE.Vector3(x, y, z));
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(12);
            handled = true;
          }
        }

        // Prioridad 1: grips de bocas libres. Si el dedo no acierta justo, vale la boca a menos de 28 px.
        if (!handled) {
          let portId: string | null = null;
          if (portsGroupRef.current) {
            const hit = raycaster.intersectObjects(portsGroupRef.current.children, true).find((h) => h.object.userData?.portId);
            if (hit) portId = hit.object.userData.portId;
          }
          if (!portId) {
            const visibleIds = shownIds(store.graph, store.isolation, store.hiddenLines);
            let best = isTouch ? 32 : 24;
            for (const port of store.graph.getOpenPorts()) {
              if (visibleIds && !visibleIds.has(port.componentId)) continue;
              const ndc = port.position.clone().project(cameraRef.current);
              if (ndc.z > 1) continue;
              const d = Math.hypot(((ndc.x + 1) / 2) * rect.width + rect.left - e.clientX, ((1 - ndc.y) / 2) * rect.height + rect.top - e.clientY);
              if (d < best) {
                best = d;
                portId = port.id;
              }
            }
          }
          if (portId) {
            // Conectando: el toque elige la boca de destino en vez de cambiar la boca activa
            if (store.connectPicking) store.pickConnectTarget(portId);
            else if (store.alignPicking && portId !== store.selectedPortId) {
              const target = store.graph.ports.get(portId);
              if (target) store.pickAlignTarget(target.position.clone());
            } else selectPortAndAlign(portId);
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(20);
            handled = true;
          }
        }

        // Prioridad 1.5: Boquillas de equipos de proceso y vigas de Pipe Rack
        const eqHits =
          !handled && equipmentGroupRef.current && !store.multiMode
            ? raycaster.intersectObjects(equipmentGroupRef.current.children, true)
            : [];
        if (!handled && eqHits.length > 0) {
          const nozzleHit = eqHits.find((h) => h.object.userData?.nozzleRef);
          if (nozzleHit) {
            const ref = nozzleHit.object.userData.nozzleRef as {
              equipmentId: string;
              equipmentTag: string;
              nozzleId: string;
              nozzleTag: string;
              nominalDiameter: number;
              pressureClass?: string;
              position: [number, number, number];
              direction: [number, number, number];
            };
            if (store.connectPicking) {
              store.pickConnectTargetNozzle(ref);
            } else if (store.alignPicking) {
              store.pickAlignTarget(new THREE.Vector3(...ref.position));
            } else {
              store.startFromNozzle(
                new THREE.Vector3(...ref.position),
                new THREE.Vector3(...ref.direction),
                ref.nominalDiameter,
                `${ref.equipmentTag} · ${ref.nozzleTag}`,
                {
                  equipmentId: ref.equipmentId,
                  equipmentTag: ref.equipmentTag,
                  nozzleId: ref.nozzleId,
                  nozzleTag: ref.nozzleTag,
                  pressureClass: ref.pressureClass
                }
              );
            }
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(20);
            handled = true;
          } else {
            const rackHit = eqHits.find((h) => typeof h.object.userData?.rackLevelMm === 'number');
            if (rackHit && store.selectedPortId && !store.connectPicking && !store.alignPicking) {
              const levelMm = rackHit.object.userData.rackLevelMm as number;
              store.goToElevation(levelMm, 'BOP');
              if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(15);
              handled = true;
            }
          }
        }

        // Prioridad 2: Selección magnética en pantalla de cañería, accesorio o soporte (24 px táctil / 16 px mouse)
        if (!handled) {
          const modelHit = pickModelAt(e.clientX, e.clientY, isTouch);
          if (modelHit) {
            if (modelHit.kind === 'support' && !store.alignPicking && !store.multiMode) {
              store.setSelectedSupportId(modelHit.supportId);
            } else if (modelHit.kind === 'component') {
              if (store.alignPicking) store.pickAlignTarget(measurePointFor(modelHit.compId, modelHit.point));
              else if (store.multiMode) store.toggleMultiComponent(modelHit.compId);
              else setSelectedComponentId(modelHit.compId);
            }
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(15);
            handled = true;
          }
        }

        // Prioridad 2.5: Selección del cuerpo de un equipo de proceso o estructura
        if (
          !handled &&
          eqHits.length > 0 &&
          !store.multiMode &&
          !store.connectPicking &&
          !store.alignPicking &&
          !store.measureActive
        ) {
          const eqBodyHit = eqHits.find((h) => typeof h.object.userData?.equipmentId === 'string');
          if (eqBodyHit) {
            useEquipmentStore.getState().setSelectedEquipmentId(eqBodyHit.object.userData.equipmentId as string);
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(15);
            handled = true;
          }
        }

        // Prioridad 2.6: Selección de perfiles estructurales, bases H°A° y sleepers
        if (
          !handled &&
          structureGroupRef.current &&
          !store.multiMode &&
          !store.connectPicking &&
          !store.alignPicking &&
          !store.measureActive
        ) {
          const stHits = raycaster.intersectObjects(structureGroupRef.current.children, true);
          const stHit = stHits.find((h) => typeof h.object.userData?.structureId === 'string');
          if (stHit) {
            useStructureStore.getState().setSelectedStructureId(stHit.object.userData.structureId as string);
            if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(15);
            handled = true;
          }
        }

        // Si se tocó el espacio vacío del visor 3D (fuera de 24 px), deseleccionar la pieza y la boca activa
        if (!handled && !store.multiMode && !store.measureActive) {
          if (store.alignPicking) store.startAlignPicking();
          else {
            setSelectedComponentId(null);
            useEquipmentStore.getState().setSelectedEquipmentId(null);
            useStructureStore.getState().setSelectedStructureId(null);
            if (!store.connectPicking && !store.connectRoutes.length) store.setSelectedPortId(null);
          }
        }
      }
    }

    pointerDownPosRef.current = null;
    touchPointersRef.current.delete(e.pointerId);
    if (touchPointersRef.current.size < 2) {
      previousTouchDistRef.current = null;
      previousTouchCenterRef.current = null;
      pinchAnchoredRef.current = false;
    }
    if (touchPointersRef.current.size === 0) {
      orbitAnchoredRef.current = false;
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (useUiConfigStore.getState().arMode && useUiConfigStore.getState().arLocked) return;
    e.preventDefault();
    const cam = cameraRef.current;
    const container = containerRef.current;
    if (!cam || !container) return;
    const rect = container.getBoundingClientRect();
    const scaleFactor = Math.exp(THREE.MathUtils.clamp(e.deltaY, -300, 300) * 0.0014);
    cameraDistanceRef.current = zoomCameraAtScreenPoint(
      cam,
      cameraTargetRef.current,
      cameraDistanceRef.current,
      scaleFactor,
      e.clientX - rect.left,
      e.clientY - rect.top,
      rect.width || 1,
      rect.height || 1
    );
    updateCameraPosition();
  };

  const handleToggleArGyro = async () => {
    const ui = useUiConfigStore.getState();
    if (ui.arGyroEnabled) {
      ui.setArGyroEnabled(false);
      return;
    }
    const devOri = typeof window !== 'undefined'
      ? (window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<'granted' | 'denied'> } | undefined)
      : undefined;
    if (devOri?.requestPermission) {
      try {
        const perm = await devOri.requestPermission();
        if (perm !== 'granted') {
          usePipingStore.setState({ statusMessage: 'Permiso de giroscopio denegado por el dispositivo.' });
          return;
        }
      } catch {
        usePipingStore.setState({ statusMessage: 'No se pudo habilitar el giroscopio en este equipo.' });
        return;
      }
    }
    gyroOffsetRef.current = null;
    ui.setArGyroEnabled(true);
    usePipingStore.setState({ statusMessage: 'Giroscopio AR activo. Tocá "Calibrar" mirando al frente de obra.' });
  };

  const handleCalibrateArGyro = () => {
    if (lastGyroAzimuthRef.current !== null) {
      gyroOffsetRef.current = cameraAzimuthRef.current - lastGyroAzimuthRef.current;
      usePipingStore.setState({ statusMessage: 'Rumbo AR calibrado con la vista actual.' });
    } else {
      gyroOffsetRef.current = null;
      usePipingStore.setState({ statusMessage: 'Esperando lectura del giroscopio para calibrar...' });
    }
  };

  const handleCaptureArPhoto = () => {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    const video = arVideoRef.current;
    if (!canvas || !renderer || !scene || !camera) return;

    const w = canvas.width || 1280;
    const h = canvas.height || 720;
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    if (!ctx) return;

    // 1) Fondo: frame en vivo de la cámara o fondo técnico si está en modo simulado
    if (video && arCameraStatus === 'live' && video.videoWidth > 0 && video.videoHeight > 0) {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const scale = Math.max(w / vw, h / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#0f172a');
      grad.addColorStop(1, '#1e293b');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // 2) Render WebGL sincrónico en el mismo tick (sin preserveDrawingBuffer permanente)
    renderer.render(scene, camera);
    ctx.save();
    ctx.globalAlpha = useUiConfigStore.getState().arOpacity;
    ctx.drawImage(canvas, 0, 0, w, h);
    ctx.restore();

    // 3) Sello técnico de obra
    const stampH = Math.max(36, Math.round(h * 0.055));
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.fillRect(0, h - stampH, w, stampH);
    ctx.fillStyle = '#38bdf8';
    ctx.font = `bold ${Math.max(14, Math.round(stampH * 0.42))}px sans-serif`;
    const proj = useProjectStore.getState().projectName || 'Achero Plant 3D';
    const lineNo = usePipingStore.getState().lineNumber || '';
    const dateStr = new Date().toLocaleString('es-AR');
    ctx.fillText(`ACHERO AR · ${proj}${lineNo ? ` · ${lineNo}` : ''} · ${dateStr}`, 16, h - Math.round(stampH * 0.34));

    out.toBlob(
      (blob) => {
        if (!blob) return;
        const fileName = `ar_${Date.now()}.jpg`;
        const file = new File([blob], fileName, { type: 'image/jpeg' });
        const hasProject = Boolean(useProjectStore.getState().projectId);
        if (hasProject && typeof indexedDB !== 'undefined') {
          void useProjectStore
            .getState()
            .addNote(`Captura AR${lineNo ? ` (${lineNo})` : ''} — ${dateStr}`, [file])
            .then(
              () => usePipingStore.setState({ statusMessage: 'Foto AR guardada como nota de campo.' }),
              (err: Error) => usePipingStore.setState({ statusMessage: err.message })
            );
        } else {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = fileName;
          a.click();
          URL.revokeObjectURL(url);
          usePipingStore.setState({ statusMessage: `Foto AR descargada: ${fileName}.` });
        }
      },
      'image/jpeg',
      0.9
    );
  };

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none"
      style={{ touchAction: 'none' }}
    >
      {arMode && (
        <>
          <video
            ref={arVideoRef}
            playsInline
            muted
            autoPlay
            className={`absolute inset-0 w-full h-full object-cover pointer-events-none ${
              arCameraStatus === 'live' ? 'opacity-100' : 'opacity-0'
            }`}
          />
          {arCameraStatus !== 'live' && (
            <div
              aria-hidden
              className="absolute inset-0 pointer-events-none"
              style={{
                background: 'radial-gradient(circle at 50% 40%, #1e293b 0%, #0f172a 65%, #020617 100%)'
              }}
            />
          )}
        </>
      )}
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onContextMenu={(e) => {
          // Clic derecho en la computadora: el mismo menú que mantener apretado
          e.preventDefault();
          longPressRef.current = { timer: 0, fired: false };
          openMenuAt(e.clientX, e.clientY, false);
          longPressRef.current = null;
        }}
        style={{ opacity: arMode ? arOpacity : 1 }}
        className={`relative w-full h-full block outline-none ${touchDragMode === 'pan' ? 'cursor-move' : 'cursor-grab active:cursor-grabbing'}`}
      />
      {/* Barra flotante rápida de navegación para spools grandes: 1 dedo Girar/Mover, Encuadrar y caminar el spool */}
      {!(phone && multiMode) && (
        <div
          data-nav-hud
          className="fixed z-20 flex flex-col gap-1.5 pointer-events-auto select-none"
          style={
            phone
              ? { top: 'calc(var(--mobile-top) + 52px)', left: phone === 'landscape' ? 62 : 6 }
              : { bottom: 12, left: 112 }
          }
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-pressed={touchDragMode === 'pan'}
              onClick={() => {
                if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(10);
                toggleTouchDragMode();
              }}
              title={touchDragMode === 'pan' ? '1 dedo: Mover vista (tocá para Girar)' : '1 dedo: Girar vista (tocá para Mover)'}
              aria-label={touchDragMode === 'pan' ? 'Cambiar 1 dedo a Girar' : 'Cambiar 1 dedo a Mover'}
              className={`h-9 px-2.5 rounded-full border text-[11px] font-bold flex items-center gap-1 shadow-lg active:scale-95 transition-colors ${
                touchDragMode === 'pan'
                  ? 'bg-amber-500 border-amber-200 text-slate-950'
                  : 'bg-[#1e2632]/90 border-[#3a4150] text-slate-100'
              }`}
            >
              {touchDragMode === 'pan' ? <Hand size={15} /> : <Rotate3d size={15} />}
              <span>{touchDragMode === 'pan' ? 'Mover' : 'Girar'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(10);
                usePipingStore.getState().frameAll();
              }}
              title="Encuadrar todo el modelo"
              aria-label="Encuadrar todo el modelo"
              className="w-9 h-9 rounded-full bg-[#1e2632]/90 border border-[#3a4150] text-slate-100 flex items-center justify-center shadow-lg active:bg-[#0696d7]"
            >
              <Maximize2 size={15} />
            </button>
          </div>
          {graph.components.size > 0 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => walkSpool(-1)}
                title="Ir a la pieza anterior del spool"
                aria-label="Pieza anterior del spool"
                className="w-9 h-9 rounded-full bg-[#1e2632]/90 border border-[#3a4150] text-slate-100 flex items-center justify-center shadow-lg active:bg-[#0696d7]"
              >
                <ChevronLeft size={17} />
              </button>
              <button
                type="button"
                onClick={focusActiveNode}
                title="Acercar a la pieza o boca activa"
                aria-label="Acercar a la pieza o boca activa"
                className="w-9 h-9 rounded-full bg-[#1e2632]/90 border border-[#3a4150] text-[#38bdf8] flex items-center justify-center shadow-lg active:bg-[#0696d7] active:text-white"
              >
                <Crosshair size={16} />
              </button>
              <button
                type="button"
                onClick={() => walkSpool(1)}
                title="Ir a la pieza siguiente del spool"
                aria-label="Pieza siguiente del spool"
                className="w-9 h-9 rounded-full bg-[#1e2632]/90 border border-[#3a4150] text-slate-100 flex items-center justify-center shadow-lg active:bg-[#0696d7]"
              >
                <ChevronRight size={17} />
              </button>
            </div>
          )}
        </div>
      )}
      {!(phone && multiMode) && (
        <ViewCube
          ref={cubeRef}
          style={phone ? { top: 'calc(var(--mobile-top) + 2px)', right: 0 } : { top: 104, right: 8 }}
          projection={cameraProjection}
          onToggleProjection={toggleCameraProjection}
          onOrbit={(dx, dy) => {
            viewAnimRef.current = null;
            cameraAzimuthRef.current -= dx * 0.01;
            cameraPolarRef.current = THREE.MathUtils.clamp(cameraPolarRef.current - dy * 0.01, 0.05, Math.PI - 0.05);
            updateCameraPosition();
          }}
          onView={(azimuth, polar) => {
            viewAnimRef.current = { azimuth, polar };
            requestRenderRef.current();
          }}
          onHome={() => {
            viewAnimRef.current = { azimuth: -Math.PI / 4, polar: Math.PI / 3 };
            usePipingStore.getState().frameAll();
            requestRenderRef.current();
          }}
        />
      )}
      {/* Medida entre los dos puntos tocados */}
      <div ref={measureLabelRef} style={{ visibility: 'hidden' }} className="absolute left-0 top-0 pointer-events-none">
        {measureActive && measurePoints.length === 2 && (
          <div className="px-2.5 py-1 rounded-lg bg-[#2a0f33]/95 border border-fuchsia-300 text-fuchsia-100 font-mono shadow-lg text-center leading-tight">
            <div className="text-sm font-black">{Math.round(measurePoints[0].distanceTo(measurePoints[1]))} mm</div>
            <div className="text-[10px] text-fuchsia-200/90 whitespace-nowrap">
              ΔX {Math.round(Math.abs(measurePoints[1].x - measurePoints[0].x))} · ΔY {Math.round(Math.abs(measurePoints[1].y - measurePoints[0].y))} · ΔZ{' '}
              {Math.round(Math.abs(measurePoints[1].z - measurePoints[0].z))}
            </div>
          </div>
        )}
      </div>
      {/* Cartel del centro de gravedad */}
      <div ref={liftLabelRef} style={{ visibility: 'hidden' }} className="absolute left-0 top-0 z-10 pointer-events-none">
        {liftMark && (
          <div className="px-2.5 py-1.5 rounded-lg bg-[#2b2407]/95 border border-yellow-400 text-yellow-100 font-mono text-[11px] shadow-lg leading-tight max-w-[280px]">
            <div className="flex items-start justify-between gap-2">
              <strong className="text-yellow-300">{liftMark.title}</strong>
              <button
                type="button"
                onClick={() => usePipingStore.setState({ liftMark: null })}
                className="pointer-events-auto -m-1.5 w-8 h-8 shrink-0 font-bold text-yellow-300"
                aria-label="Quitar el centro de gravedad"
              >
                ✕
              </button>
            </div>
            {liftMark.lines.map((l) => (
              <div key={l}>{l}</div>
            ))}
          </div>
        )}
      </div>
      {/* Etiquetas permanentes: cotas (se tocan para cambiar el largo), elevaciones y número de línea */}
      {labels.length > 0 && (
        <div className="absolute inset-0 pointer-events-none overflow-hidden" data-model-labels>
          {labels.map((l, i) =>
            l.kind === 'cota' ? (
              <button
                key={l.id}
                ref={(el) => {
                  labelElsRef.current[i] = el;
                }}
                type="button"
                data-label="cota"
                style={{ visibility: 'hidden' }}
                onClick={() => {
                  pendingLengthEditRef.current = true;
                  usePipingStore.getState().setSelectedComponentId(l.componentId);
                }}
                className="absolute left-0 top-0 pointer-events-auto h-6 min-w-[2.25rem] px-1.5 rounded-md bg-[#0f172a]/85 border border-slate-500/70 text-[11px] font-mono font-bold text-slate-100 active:scale-95"
                title="Cambiar el largo de este caño"
              >
                {l.text}
              </button>
            ) : (
              <div
                key={l.id}
                ref={(el) => {
                  labelElsRef.current[i] = el;
                }}
                data-label={l.kind}
                style={{ visibility: 'hidden' }}
                className={`absolute left-0 top-0 px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold whitespace-nowrap border ${
                  l.kind === 'elev' ? 'bg-[#082f49]/85 border-sky-500/60 text-sky-200' : 'bg-[#422006]/85 border-amber-500/60 text-amber-200'
                }`}
              >
                {l.text}
              </div>
            )
          )}
        </div>
      )}
      {/* Cotas del soporte elegido: se tocan para escribir la distancia y el soporte se corre */}
      {(() => {
        const mark = selectedSupportId ? graph.supports.get(selectedSupportId) : undefined;
        const dims = mark ? supportDimensions(graph, mark) : null;
        return (['back', 'ahead'] as const).map((side, i) => {
          const d = dims?.[side];
          const editing = supDimEdit?.side === side;
          return (
            <div
              key={side}
              ref={(el) => {
                supDimElsRef.current[i] = el;
              }}
              style={{ visibility: 'hidden' }}
              className="absolute left-0 top-0"
              data-support-dim={side}
            >
              {mark && d && d.distanceMm > 1 &&
                (editing ? (
                  <form
                    onSubmit={(ev) => {
                      ev.preventDefault();
                      const value = parseFloat(supDimEdit.text);
                      setSupDimEdit(null);
                      if (Number.isFinite(value) && Math.abs(value - d.distanceMm) > 0.5) usePipingStore.getState().moveSupport(mark.id, side, value);
                    }}
                    className="flex items-center gap-1 p-1 rounded-xl bg-[#0f172a] border border-cyan-400 shadow-lg"
                  >
                    <input
                      autoFocus
                      type="number"
                      inputMode="decimal"
                      value={supDimEdit.text}
                      onChange={(ev) => setSupDimEdit({ side, text: ev.target.value })}
                      onFocus={(ev) => ev.target.select()}
                      className="h-10 w-24 px-2 rounded-lg bg-[#1b1f26] text-base font-mono font-black text-cyan-200 outline-none"
                      aria-label={`Distancia del soporte hasta ${d.label} en milímetros`}
                    />
                    <button type="submit" className="h-10 px-3 rounded-lg bg-cyan-600 text-white text-sm font-black">
                      OK
                    </button>
                    <button type="button" onClick={() => setSupDimEdit(null)} className="h-10 w-9 rounded-lg text-slate-300" aria-label="Cancelar">
                      ✕
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSupDimEdit({ side, text: String(Math.round(d.distanceMm)) })}
                    className="h-8 px-2.5 rounded-full bg-[#082f49]/95 border border-cyan-400 text-cyan-100 font-mono font-bold text-xs shadow-lg active:scale-95 whitespace-nowrap"
                    title={`Distancia hasta ${d.label}: tocá para cambiarla`}
                  >
                    {Math.round(d.distanceMm)} mm
                  </button>
                ))}
            </div>
          );
        });
      })()}
      {/* Cota del caño elegido: se toca para escribir el largo; mientras se estira muestra el largo nuevo */}
      <div ref={dimRef} style={{ visibility: 'hidden' }} className="absolute left-0 top-0">
        {(() => {
          const comp = !multiMode && selectedComponentId ? graph.components.get(selectedComponentId) : undefined;
          if (!comp || comp.type !== 'PIPE' || comp.ports.length < 2 || connectRoutes.length) return null;
          const current = Math.round(comp.parameters.cutLength || comp.ports[0].position.distanceTo(comp.ports[1].position));
          if (stretch && stretch.compId === comp.id) {
            return (
              <div className="h-9 px-3 rounded-full bg-amber-400 text-slate-950 font-mono font-black text-sm flex items-center shadow-lg">
                {Math.round(stretch.length)} mm
              </div>
            );
          }
          if (lengthEdit === null) {
            return (
              <button
                type="button"
                onClick={() => setLengthEdit(String(current))}
                className="h-9 px-3 rounded-full bg-[#0f172a]/95 border border-blue-400 text-blue-200 font-mono font-bold text-sm shadow-lg active:scale-95"
                title="Cambiar el largo de este caño"
              >
                {current} mm
              </button>
            );
          }
          const submit = () => {
            const value = parseFloat(lengthEdit);
            setLengthEdit(null);
            if (value > 10 && Math.abs(value - current) > 0.5) {
              // Si un solo extremo está libre, ese es el que se mueve
              const anchor = comp.ports[1].connectedJointId && !comp.ports[0].connectedJointId ? 'end' : 'start';
              usePipingStore.getState().stretchPipe(comp.id, value, anchor);
            }
          };
          return (
            <form
              onSubmit={(ev) => {
                ev.preventDefault();
                submit();
              }}
              className="flex items-center gap-1 p-1 rounded-xl bg-[#0f172a] border border-blue-400 shadow-lg"
            >
              <input
                autoFocus
                type="number"
                inputMode="decimal"
                value={lengthEdit}
                onChange={(ev) => setLengthEdit(ev.target.value)}
                onFocus={(ev) => ev.target.select()}
                className="h-10 w-24 px-2 rounded-lg bg-[#1b1f26] text-base font-mono font-black text-blue-200 outline-none"
                aria-label="Largo del caño en milímetros"
              />
              <button type="submit" className="h-10 px-3 rounded-lg bg-blue-600 text-white text-sm font-black">
                OK
              </button>
              <button type="button" onClick={() => setLengthEdit(null)} className="h-10 w-9 rounded-lg text-slate-300" aria-label="Cancelar">
                ✕
              </button>
            </form>
          );
        })()}
      </div>
      {/* Cota del tramo que se está por trazar: acompaña a la manija y, al tocarla, traza */}
      <button
        ref={labelRef}
        type="button"
        onClick={() => {
          if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(25);
          applyRouting();
        }}
        style={{ visibility: 'hidden' }}
        className={`absolute left-0 top-0 h-10 pl-3 pr-2.5 rounded-full bg-[#0f172a]/95 border border-emerald-400 text-emerald-300 font-mono font-black text-sm shadow-lg items-center gap-2 active:scale-95 ${
          connectRoutes.length || connectPicking ? 'hidden' : 'flex'
        }`}
        title="Trazar este tramo"
      >
        <span>{numpadValue || '0'} mm</span>
        <span className="w-6 h-6 rounded-full bg-emerald-500 text-slate-950 flex items-center justify-center text-xs">✓</span>
      </button>
      <QaOverlayBar />
      <ArHudBar
        cameraStatus={arCameraStatus}
        onFlipCamera={() => setArFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
        onToggleGyro={() => void handleToggleArGyro()}
        onCalibrateGyro={handleCalibrateArGyro}
        onCapturePhoto={handleCaptureArPhoto}
      />
    </div>
  );
};
