import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  computeFramedView,
  FOV_DEG,
  MAX_CAMERA_DISTANCE,
  panCameraTarget,
  reanchorDepthAlongView,
  syncPerspClipping,
  zoomCameraAtScreenPoint
} from '../cameraController';

function makePersp(viewW: number, viewH: number, target: THREE.Vector3, distance: number, azimuth: number, polar: number) {
  const cam = new THREE.PerspectiveCamera(FOV_DEG, viewW / viewH, 5, 250000);
  cam.up.set(0, 0, 1);
  syncPerspClipping(cam, distance);
  placeCam(cam, target, distance, azimuth, polar);
  return cam;
}

function placeCam(cam: THREE.PerspectiveCamera, target: THREE.Vector3, distance: number, azimuth: number, polar: number) {
  syncPerspClipping(cam, distance);
  cam.position.set(
    target.x + distance * Math.sin(polar) * Math.sin(azimuth),
    target.y + distance * Math.sin(polar) * Math.cos(azimuth),
    target.z + distance * Math.cos(polar)
  );
  cam.lookAt(target);
  cam.updateMatrixWorld();
}

function projectPx(cam: THREE.Camera, p: THREE.Vector3, viewW: number, viewH: number) {
  const ndc = p.clone().project(cam);
  return {
    x: ((ndc.x + 1) / 2) * viewW,
    y: ((1 - ndc.y) / 2) * viewH,
    z: ndc.z
  };
}

describe('cameraController', () => {
  it('paneo 1:1 exacto tanto en vista isométrica como en planta (TOP)', () => {
    const viewW = 390;
    const viewH = 844;

    for (const [azimuth, polar] of [
      [-Math.PI / 4, Math.PI / 3],
      [0, 0.02] // Planta pura: antes fallaba con camera.up fijo (0,0,1)
    ]) {
      const target = new THREE.Vector3(5000, 5000, 0);
      const distance = 25000;
      const cam = makePersp(viewW, viewH, target, distance, azimuth, polar);
      const refPoint = target.clone();
      const before = projectPx(cam, refPoint, viewW, viewH);

      panCameraTarget(cam, target, 45, -70, viewH);
      placeCam(cam, target, distance, azimuth, polar);

      const after = projectPx(cam, refPoint, viewW, viewH);
      expect(after.x - before.x).toBeCloseTo(45, 0);
      expect(after.y - before.y).toBeCloseTo(-70, 0);
    }
  });

  it('reanchorDepthAlongView preserva la posición de cámara sin salto visual', () => {
    const target = new THREE.Vector3(5000, 5000, 0);
    const distance = 42000;
    const azimuth = -Math.PI / 4;
    const polar = Math.PI / 3;
    const cam = makePersp(390, 844, target, distance, azimuth, polar);
    const posBefore = cam.position.clone();

    const elbow = new THREE.Vector3(10000, 0, 0);
    const nextDist = reanchorDepthAlongView(cam, target, distance, elbow);
    placeCam(cam, target, nextDist, azimuth, polar);

    expect(cam.position.distanceTo(posBefore)).toBeLessThan(1e-2);
    expect(nextDist).toBeGreaterThan(100);
    expect(nextDist).toBeLessThan(MAX_CAMERA_DISTANCE);
  });

  it('zoomCameraAtScreenPoint mantiene fijo el codo descentrado (10000, 0, 0) de 42 m hasta 0.9 m', () => {
    const viewW = 390;
    const viewH = 844;
    const azimuth = -Math.PI / 4;
    const polar = Math.PI / 3;
    const elbow = new THREE.Vector3(10000, 0, 0);

    const target = new THREE.Vector3(5000, 5000, 0);
    let distance = 42000;
    const cam = makePersp(viewW, viewH, target, distance, azimuth, polar);

    // Re-anclar profundidad al plano del codo antes de pellizcar sobre él
    distance = reanchorDepthAlongView(cam, target, distance, elbow);
    placeCam(cam, target, distance, azimuth, polar);

    const startPx = projectPx(cam, elbow, viewW, viewH);

    // Simular 6 pellizcos suaves (cada uno acerca ~1.9x)
    for (let i = 0; i < 6; i++) {
      distance = zoomCameraAtScreenPoint(cam, target, distance, 1 / 1.9, startPx.x, startPx.y, viewW, viewH);
      placeCam(cam, target, distance, azimuth, polar);
    }

    const endPx = projectPx(cam, elbow, viewW, viewH);
    expect(distance).toBeLessThan(1200);
    expect(Math.hypot(endPx.x - startPx.x, endPx.y - startPx.y)).toBeLessThan(1.5);
  });

  it('computeFramedView encuadra una L de 10 m × 10 m arriba del ContextDock en pantalla vertical', () => {
    const viewW = 390;
    const viewH = 844;
    const insets = { top: 74, bottom: 320, left: 0, right: 0 };
    const box = new THREE.Box3(new THREE.Vector3(0, 0, -50), new THREE.Vector3(10000, 10000, 50));
    const azimuth = -Math.PI / 4;
    const polar = Math.PI / 3;

    const { target, distance } = computeFramedView(box, azimuth, polar, viewW, viewH, insets);
    const cam = makePersp(viewW, viewH, target, distance, azimuth, polar);

    for (const pt of [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(10000, 0, 0),
      new THREE.Vector3(10000, 10000, 0)
    ]) {
      const px = projectPx(cam, pt, viewW, viewH);
      expect(px.x).toBeGreaterThanOrEqual(0);
      expect(px.x).toBeLessThanOrEqual(viewW);
      expect(px.y).toBeGreaterThanOrEqual(insets.top);
      expect(px.y).toBeLessThanOrEqual(viewH - insets.bottom);
    }
  });
});
