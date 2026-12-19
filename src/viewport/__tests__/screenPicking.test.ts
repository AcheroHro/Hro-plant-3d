import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../core/graph/PipingGraph';
import { computeFramedView, FOV_DEG, syncPerspClipping } from '../cameraController';
import { findScreenComponentHit } from '../screenPicking';

const pipeSpec = {
  pnpid: 1,
  partType: 'PIPE' as const,
  specCode: 'CS150',
  shortDescription: 'Pipe 2"',
  nominalDiameter: 2,
  outerDiameter: 60.3,
  wallThickness: 3.91,
  schedule: 'SCH 40',
  endType: 'BW' as const
};

const elbowSpec = {
  pnpid: 2,
  partType: 'ELBOW' as const,
  specCode: 'CS150',
  shortDescription: 'Elbow 90 LR 2"',
  nominalDiameter: 2,
  outerDiameter: 60.3,
  wallThickness: 3.91,
  schedule: 'SCH 40',
  endType: 'BW' as const,
  angle: 90,
  radius: 76.2,
  takeOff: 76.2
};

function makeLargeLSpool() {
  const g = new PipingGraph('CS150', 2);
  const res = g.routeTurnWithElbow(
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(10000, 0, 0),
    new THREE.Vector3(10000, 10000, 0),
    pipeSpec,
    elbowSpec
  );
  return { graph: g, ...res };
}

function makeCam(viewW: number, viewH: number, pos: THREE.Vector3, lookAt: THREE.Vector3) {
  const cam = new THREE.PerspectiveCamera(FOV_DEG, viewW / viewH, 5, 250000);
  cam.up.set(0, 0, 1);
  syncPerspClipping(cam, pos.distanceTo(lookAt));
  cam.position.copy(pos);
  cam.lookAt(lookAt);
  cam.updateMatrixWorld();
  return cam;
}

function toPx(cam: THREE.Camera, p: THREE.Vector3, viewW: number, viewH: number) {
  const ndc = p.clone().project(cam);
  return { x: ((ndc.x + 1) / 2) * viewW, y: ((1 - ndc.y) / 2) * viewH };
}

describe('screenPicking en spool 10 m + codo + 10 m', () => {
  it('selecciona un caño de 2" desde 45 m con 16 px de tolerancia', () => {
    const { graph, incomingPipe } = makeLargeLSpool();
    const viewW = 390;
    const viewH = 844;
    const box = new THREE.Box3(new THREE.Vector3(0, 0, -50), new THREE.Vector3(10000, 10000, 50));
    const az = -Math.PI / 4;
    const pol = Math.PI / 3;
    const { target } = computeFramedView(box, az, pol, viewW, viewH);
    const dist = 45000;
    const pos = new THREE.Vector3(
      target.x + dist * Math.sin(pol) * Math.sin(az),
      target.y + dist * Math.sin(pol) * Math.cos(az),
      target.z + dist * Math.cos(pol)
    );
    const cam = makeCam(viewW, viewH, pos, target);

    const midPipe = new THREE.Vector3(4500, 0, 0);
    const midPx = toPx(cam, midPipe, viewW, viewH);
    const hit = findScreenComponentHit(graph, cam, midPx.x, midPx.y + 16, viewW, viewH, { thresholdPx: 24 });

    expect(hit).not.toBeNull();
    expect(hit?.kind).toBe('component');
    if (hit?.kind === 'component') {
      expect(hit.compId).toBe(incomingPipe.id);
      expect(Math.abs(hit.point.y)).toBeLessThan(1);
    }

    // Vacío a 45 px: no selecciona nada
    const miss = findScreenComponentHit(graph, cam, midPx.x, midPx.y + 45, viewW, viewH, { thresholdPx: 24 });
    expect(miss).toBeNull();
  });

  it('prioriza el codo frente a los dos caños largos en el vértice', () => {
    const { graph, elbow } = makeLargeLSpool();
    const viewW = 390;
    const viewH = 844;
    const cam = makeCam(viewW, viewH, new THREE.Vector3(-12000, -12000, 26000), new THREE.Vector3(5000, 5000, 0));
    const cornerPx = toPx(cam, new THREE.Vector3(10000, 0, 0), viewW, viewH);

    const hit = findScreenComponentHit(graph, cam, cornerPx.x + 2, cornerPx.y + 2, viewW, viewH, { thresholdPx: 24 });
    expect(hit?.kind).toBe('component');
    if (hit?.kind === 'component') expect(hit.compId).toBe(elbow.id);
  });

  it('recorta correctamente segmentos que quedan parcialmente detrás del plano near', () => {
    const { graph, incomingPipe } = makeLargeLSpool();
    const viewW = 390;
    const viewH = 844;
    // Cámara pegada al arranque del caño: la punta (10000, 0, 0) o (0, 0, 0) queda detrás de la cámara
    const cam = makeCam(viewW, viewH, new THREE.Vector3(800, -500, 300), new THREE.Vector3(800, 0, 0));
    const visiblePt = new THREE.Vector3(800, 0, 0);
    const px = toPx(cam, visiblePt, viewW, viewH);

    const hit = findScreenComponentHit(graph, cam, px.x, px.y + 10, viewW, viewH, { thresholdPx: 24 });
    expect(hit?.kind).toBe('component');
    if (hit?.kind === 'component') {
      expect(hit.compId).toBe(incomingPipe.id);
      expect(hit.point.x).toBeGreaterThan(400);
      expect(hit.point.x).toBeLessThan(1200);
    }
  });
});
