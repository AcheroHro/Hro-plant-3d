import * as THREE from 'three';

const DEG2RAD = Math.PI / 180;

const normalizeAngle = (rad: number): number => {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

/**
 * Convierte la orientación física del teléfono (`DeviceOrientationEvent`: alpha, beta, gamma en grados)
 * a ángulos esféricos de cámara en el sistema Z-up de Achero (`X` Este, `Y` Norte, `Z` Arriba),
 * usando cuaterniones para evitar bloqueo cardánico en posición vertical (`beta ≈ 90°`) o apaisada.
 */
export function deviceOrientationToCameraAngles(
  alphaDeg: number,
  betaDeg: number,
  gammaDeg: number,
  screenAngleDeg = 0,
  azimuthOffsetRad = 0
): { azimuth: number; polar: number } {
  const alpha = (Number.isFinite(alphaDeg) ? alphaDeg : 0) * DEG2RAD;
  const beta = (Number.isFinite(betaDeg) ? betaDeg : 0) * DEG2RAD;
  const gamma = (Number.isFinite(gammaDeg) ? gammaDeg : 0) * DEG2RAD;
  const screen = (Number.isFinite(screenAngleDeg) ? screenAngleDeg : 0) * DEG2RAD;

  // Convención W3C DeviceOrientation en marco Z-up: Rz(alpha) * Rx(beta) * Ry(gamma) * Rz(-screen)
  const qAlpha = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), alpha);
  const qBeta = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), beta);
  const qGamma = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), gamma);
  const qScreen = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -screen);

  const q = new THREE.Quaternion().multiply(qAlpha).multiply(qBeta).multiply(qGamma).multiply(qScreen);

  // Dirección en que mira el lente trasero en coordenadas locales del teléfono (-Z)
  const worldForward = new THREE.Vector3(0, 0, -1).applyQuaternion(q).normalize();

  // En Achero la cámara se ubica en `target + offset`, mirando hacia `target` => `offset = -worldForward`
  const offset = worldForward.negate();
  const polar = THREE.MathUtils.clamp(Math.acos(THREE.MathUtils.clamp(offset.z, -1, 1)), 0.06, Math.PI - 0.06);
  const rawAzimuth = Math.hypot(offset.x, offset.y) > 1e-4 ? Math.atan2(offset.y, offset.x) : -Math.PI / 2;
  const azimuth = normalizeAngle(rawAzimuth + azimuthOffsetRad);

  return { azimuth, polar };
}
