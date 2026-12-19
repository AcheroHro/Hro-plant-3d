import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PipingGraph } from '../../core/graph/PipingGraph';
import { TAN_HALF_FOV } from '../cameraController';
import { computeAdaptiveGridSpec, computeScaleAssistOpacity } from '../scaleAssist';
import { orderedSpoolComponents, stepSpoolComponent } from '../spoolWalker';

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

const valveSpec = {
  pnpid: 3,
  partType: 'VALVE' as const,
  specCode: 'CS150',
  shortDescription: 'Gate Valve 2"',
  nominalDiameter: 2,
  outerDiameter: 60.3,
  wallThickness: 3.91,
  schedule: 'SCH 40',
  endType: 'FLANG' as const,
  faceToFace: 178
};

describe('scaleAssist y spoolWalker', () => {
  it('computeScaleAssistOpacity se activa de lejos y se apaga a 0 de cerca', () => {
    const viewH = 844;
    const mmPerPxFar = (2 * 45000 * TAN_HALF_FOV) / viewH;
    const mmPerPxClose = (2 * 800 * TAN_HALF_FOV) / viewH;

    expect(computeScaleAssistOpacity(60.3, mmPerPxFar)).toBeGreaterThan(0.85);
    expect(computeScaleAssistOpacity(60.3, mmPerPxClose)).toBe(0);
  });

  it('computeAdaptiveGridSpec cubre un spool de 10 m × 10 m con paso de 1000 mm', () => {
    const bounds = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10000, 10000, 0));
    const spec = computeAdaptiveGridSpec(bounds, new THREE.Vector3(5000, 5000, 0), 25000, false);

    expect(spec.stepMm).toBe(1000);
    expect(spec.size).toBeGreaterThanOrEqual(40000);
    expect(spec.size).toBeGreaterThan(6000);
  });

  it('orderedSpoolComponents recorre punta a punta incluso tras partir un caño', () => {
    const g = new PipingGraph('CS150', 2);
    const turn = g.routeTurnWithElbow(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(10000, 0, 0),
      new THREE.Vector3(10000, 10000, 0),
      pipeSpec,
      elbowSpec
    );

    const split = g.splitPipeWithFitting(turn.incomingPipe.id, valveSpec, pipeSpec, { offsetMm: 5000 });
    expect(split).not.toBeNull();

    const ordered = orderedSpoolComponents(g);
    const forward = [split!.pipe1.id, split!.fitting.id, split!.pipe2.id, turn.elbow.id, turn.outgoingPipe.id];
    const backward = [...forward].reverse();
    expect(ordered).toHaveLength(5);
    expect([forward, backward]).toContainEqual(ordered);

    expect(stepSpoolComponent(g, ordered[0], null, 1)).toBe(ordered[1]);
    expect(stepSpoolComponent(g, ordered[0], null, -1)).toBe(ordered[4]);
  });
});
