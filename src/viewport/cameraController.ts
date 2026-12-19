import * as THREE from 'three';

export const FOV_DEG = 45;
export const TAN_HALF_FOV = Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2));

export const MIN_CAMERA_DISTANCE = 60;
export const MAX_CAMERA_DISTANCE = 300000;

export type AnyCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

export interface SafeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const ZERO_INSETS: SafeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Sincroniza el frustum de la cámara ortográfica según la distancia actual */
export function syncOrthoFrustum(ortho: THREE.OrthographicCamera, distance: number, aspect: number): void {
  const halfH = Math.max(30, distance * TAN_HALF_FOV);
  const halfW = halfH * Math.max(0.2, aspect);
  ortho.left = -halfW;
  ortho.right = halfW;
  ortho.top = halfH;
  ortho.bottom = -halfH;
  ortho.near = -Math.max(100000, distance * 4);
  ortho.far = Math.max(200000, distance * 6);
  ortho.updateProjectionMatrix();
}

/** Ajusta near/far de la cámara perspectiva según la distancia para evitar recortes y z-fighting */
export function syncPerspClipping(persp: THREE.PerspectiveCamera, distance: number): void {
  const nextNear = THREE.MathUtils.clamp(distance * 0.002, 5, 60);
  const nextFar = Math.max(120000, distance * 6);
  if (Math.abs(persp.near - nextNear) > 0.1 || Math.abs(persp.far - nextFar) > 100) {
    persp.near = nextNear;
    persp.far = nextFar;
    persp.updateProjectionMatrix();
  }
}

/** Extrae la base ortonormal exacta del plano de pantalla desde matrixWorld (funciona incluso en planta pura TOP) */
export function cameraScreenBasis(cam: AnyCamera): {
  right: THREE.Vector3;
  screenUp: THREE.Vector3;
  forward: THREE.Vector3;
} {
  cam.updateMatrixWorld();
  const e = cam.matrixWorld.elements;
  const right = new THREE.Vector3(e[0], e[1], e[2]).normalize();
  const screenUp = new THREE.Vector3(e[4], e[5], e[6]).normalize();
  const forward = new THREE.Vector3(-e[8], -e[9], -e[10]).normalize();
  return { right, screenUp, forward };
}

/** Milímetros en el mundo por cada píxel de pantalla en el plano que pasa por `pos` */
export function unitsPerPixelFor(cam: AnyCamera, pos: THREE.Vector3, viewH: number): number {
  const h = Math.max(1, viewH);
  if (cam instanceof THREE.OrthographicCamera) {
    return (cam.top - cam.bottom) / h;
  }
  const { forward } = cameraScreenBasis(cam);
  const depth = Math.max(cam.near, pos.clone().sub(cam.position).dot(forward));
  return (2 * depth * TAN_HALF_FOV) / h;
}

/** Milímetros por píxel en el plano del target para una distancia dada */
function targetUnitsPerPixel(cam: AnyCamera, distance: number, viewH: number): number {
  const h = Math.max(1, viewH);
  if (cam instanceof THREE.OrthographicCamera) {
    const halfH = Math.max(30, distance * TAN_HALF_FOV);
    return (2 * halfH) / h;
  }
  return (2 * distance * TAN_HALF_FOV) / h;
}

/** Paneo 1:1 exacto en el plano de pantalla (sirve igual en 3D, planta TOP o elevaciones) */
export function panCameraTarget(
  cam: AnyCamera,
  target: THREE.Vector3,
  deltaPxX: number,
  deltaPxY: number,
  viewH: number
): void {
  const { right, screenUp } = cameraScreenBasis(cam);
  const mmPerPx = unitsPerPixelFor(cam, target, viewH);
  target.addScaledVector(right, -deltaPxX * mmPerPx);
  target.addScaledVector(screenUp, deltaPxY * mmPerPx);
}

/**
 * Re-ancla la profundidad del target al plano de `anchorWorldPoint` a lo largo de la dirección de vista.
 * En perspectiva NO mueve la cámara ni cambia un solo píxel en pantalla, pero el zoom/órbita pasan a pivotar
 * exactamente en la profundidad de la pieza tocada.
 */
export function reanchorDepthAlongView(
  cam: AnyCamera,
  target: THREE.Vector3,
  currentDistance: number,
  anchorWorldPoint: THREE.Vector3
): number {
  const { forward } = cameraScreenBasis(cam);
  const projDepth = anchorWorldPoint.clone().sub(cam.position).dot(forward);
  if (cam instanceof THREE.OrthographicCamera) {
    if (Number.isFinite(projDepth)) {
      target.copy(cam.position).addScaledVector(forward, THREE.MathUtils.clamp(projDepth, -MAX_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE));
    }
    return currentDistance;
  }
  const newDistance = THREE.MathUtils.clamp(projDepth, MIN_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE);
  target.copy(cam.position).addScaledVector(forward, newDistance);
  return newDistance;
}

/** Zoom exponencial manteniendo fijo el punto del mundo bajo (screenX, screenY) */
export function zoomCameraAtScreenPoint(
  cam: AnyCamera,
  target: THREE.Vector3,
  currentDistance: number,
  scaleFactor: number,
  screenX: number,
  screenY: number,
  viewW: number,
  viewH: number
): number {
  const safeFactor = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  const nextDistance = THREE.MathUtils.clamp(currentDistance * safeFactor, MIN_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE);
  const mmPerPx0 = targetUnitsPerPixel(cam, currentDistance, viewH);
  const mmPerPx1 = targetUnitsPerPixel(cam, nextDistance, viewH);
  const offPxX = screenX - viewW / 2;
  const offPxY = viewH / 2 - screenY;
  const { right, screenUp } = cameraScreenBasis(cam);
  target.addScaledVector(right, offPxX * (mmPerPx0 - mmPerPx1));
  target.addScaledVector(screenUp, offPxY * (mmPerPx0 - mmPerPx1));
  return nextDistance;
}

/** Construye la base de pantalla a partir de ángulos esféricos Z-Up (sin depender del estado previo de la cámara) */
export function basisFromAngles(azimuth: number, polar: number): {
  right: THREE.Vector3;
  screenUp: THREE.Vector3;
  forward: THREE.Vector3;
} {
  const offset = new THREE.Vector3(
    Math.sin(polar) * Math.sin(azimuth),
    Math.sin(polar) * Math.cos(azimuth),
    Math.cos(polar)
  ).normalize();
  const forward = offset.clone().negate();
  const worldUp = new THREE.Vector3(0, 0, 1);
  const right = new THREE.Vector3().crossVectors(forward, worldUp);
  if (right.lengthSq() < 1e-8) {
    right.set(1, 0, 0);
  } else {
    right.normalize();
  }
  const screenUp = new THREE.Vector3().crossVectors(right, forward).normalize();
  return { right, screenUp, forward };
}

/**
 * Calcula target y distancia óptimos para encuadrar `box` dentro de la ventana libre
 * (descontando barra superior y ContextDock inferior/lateral del teléfono).
 */
export function computeFramedView(
  box: THREE.Box3,
  azimuth: number,
  polar: number,
  viewW: number,
  viewH: number,
  insets: SafeInsets = ZERO_INSETS,
  opts?: { minDistance?: number; padding?: number }
): { target: THREE.Vector3; distance: number } {
  const safeW = Math.max(120, viewW);
  const safeH = Math.max(120, viewH);
  const availW = Math.max(120, safeW - insets.left - insets.right);
  const availH = Math.max(120, safeH - insets.top - insets.bottom);
  const padY = opts?.padding ?? 0.82;
  const padX = opts?.padding ? Math.min(0.92, opts.padding + 0.02) : 0.84;

  const { right, screenUp, forward } = basisFromAngles(azimuth, polar);
  const boxCenter = new THREE.Vector3();
  box.getCenter(boxCenter);

  const fracH = ((availH * padY) / safeH) * TAN_HALF_FOV;
  const fracW = ((availW * padX) / safeH) * TAN_HALF_FOV;

  // Evaluar las 8 esquinas de la caja
  const { min, max } = box;
  const corners = [
    new THREE.Vector3(min.x, min.y, min.z),
    new THREE.Vector3(min.x, min.y, max.z),
    new THREE.Vector3(min.x, max.y, min.z),
    new THREE.Vector3(min.x, max.y, max.z),
    new THREE.Vector3(max.x, min.y, min.z),
    new THREE.Vector3(max.x, min.y, max.z),
    new THREE.Vector3(max.x, max.y, min.z),
    new THREE.Vector3(max.x, max.y, max.z)
  ];

  let dReq = opts?.minDistance ?? 350;
  const rel = new THREE.Vector3();
  for (const c of corners) {
    rel.subVectors(c, boxCenter);
    const xRel = Math.abs(rel.dot(right));
    const yRel = Math.abs(rel.dot(screenUp));
    const zRel = rel.dot(forward); // < 0 está más cerca de la cámara
    const dForY = yRel / Math.max(1e-4, fracH) - zRel;
    const dForX = xRel / Math.max(1e-4, fracW) - zRel;
    if (dForY > dReq) dReq = dForY;
    if (dForX > dReq) dReq = dForX;
  }

  const distance = THREE.MathUtils.clamp(dReq, MIN_CAMERA_DISTANCE, MAX_CAMERA_DISTANCE);
  const mmPerPx = (2 * distance * TAN_HALF_FOV) / safeH;

  // Correr el target para que boxCenter quede en el centro exacto del rectángulo libre
  const cxOffPx = insets.left + availW / 2 - safeW / 2;
  const cyOffPx = safeH / 2 - (insets.top + availH / 2);
  const target = boxCenter
    .clone()
    .addScaledVector(right, -cxOffPx * mmPerPx)
    .addScaledVector(screenUp, -cyOffPx * mmPerPx);

  return { target, distance };
}
