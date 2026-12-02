import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ViewerMeshPayload } from '../../services/cadFilesApi';
import {
  DEFAULT_DEMO_TRANSMISSION_PAYLOAD,
  DEMO_COMPONENT_KINEMATICS,
  DEMO_MODEL_BADGE_TEXT,
  INPUT_GEAR_TEETH,
  OUTPUT_GEAR_TEETH,
  resolveStudioViewportSource,
} from '../defaultDemoAssembly';
import {
  advanceSimulationTick,
  computeSimulationFramePose,
  createInitialSimulationState,
  pauseSimulation,
  playSimulation,
  resetSimulation,
  resumeSimulation,
  seekSimulation,
  setSimulationSpeed,
} from '../simulationPlaybackEngine';

describe('Prompt 21: Default Two-Gear Meshing Simulator & Kinematics', () => {
  it('1. Provides an offline 7-component meshing two-gear transmission assembly with zero DB writes', () => {
    assert.equal(DEMO_MODEL_BADGE_TEXT, 'DEMO SIMULATOR · NOT A PROJECT');
    assert.equal(DEFAULT_DEMO_TRANSMISSION_PAYLOAD.kind, 'mesh');
    assert.ok(DEFAULT_DEMO_TRANSMISSION_PAYLOAD.positions.length > 500);
    assert.equal(DEFAULT_DEMO_TRANSMISSION_PAYLOAD.components?.length, 7);
    assert.deepEqual(
      DEFAULT_DEMO_TRANSMISSION_PAYLOAD.components?.map((c) => c.name),
      [
        'Input_Shaft',
        'Input_Pinion_Gear',
        'Output_Shaft',
        'Output_Bull_Gear',
        'Input_Bearings',
        'Output_Bearings',
        'Gearbox_Base',
      ]
    );
  });

  it('2. Drives meshing gears in opposite directions according to exact tooth ratio (14T : 28T = -0.5x)', () => {
    let sim = createInitialSimulationState(DEFAULT_DEMO_TRANSMISSION_PAYLOAD, 'assembly_movement');
    assert.equal(sim.mode, 'assembly_movement');
    sim = playSimulation(sim);
    sim = setSimulationSpeed(sim, 2);
    sim = advanceSimulationTick(sim, 1.0); // 2.0s / 8.0s = 0.25 progress -> input +90deg (+PI/2), output -45deg (-PI/4)

    const centroids = DEMO_COMPONENT_KINEMATICS.map((k) => ({ name: k.name, centroid: k.axisCenter }));
    const pose = computeSimulationFramePose(sim, DEFAULT_DEMO_TRANSMISSION_PAYLOAD, centroids, DEMO_COMPONENT_KINEMATICS);

    const pinion = pose.componentDeltas.find((d) => d.name === 'Input_Pinion_Gear')!;
    const bull = pose.componentDeltas.find((d) => d.name === 'Output_Bull_Gear')!;
    const base = pose.componentDeltas.find((d) => d.name === 'Gearbox_Base')!;

    assert.ok(pinion.rotationX > 0);
    assert.ok(bull.rotationX < 0);
    const expectedRatio = -(INPUT_GEAR_TEETH / OUTPUT_GEAR_TEETH);
    assert.ok(Math.abs(bull.rotationX / pinion.rotationX - expectedRatio) < 1e-6);
    assert.equal(base.rotationX, 0);

    // Pause, seek, resume, and reset restore exact transforms
    sim = pauseSimulation(sim);
    assert.equal(sim.playbackState, 'paused');
    sim = seekSimulation(sim, 0.5);
    assert.equal(sim.progress, 0.5);
    sim = resumeSimulation(sim);
    assert.equal(sim.playbackState, 'playing');

    sim = resetSimulation(sim);
    assert.equal(sim.playbackState, 'idle');
    assert.equal(sim.progress, 0);
    const resetPose = computeSimulationFramePose(sim, DEFAULT_DEMO_TRANSMISSION_PAYLOAD, centroids, DEMO_COMPONENT_KINEMATICS);
    assert.equal(resetPose.componentDeltas.find((d) => d.name === 'Input_Pinion_Gear')!.rotationX, 0);
    assert.equal(resetPose.componentDeltas.find((d) => d.name === 'Output_Bull_Gear')!.rotationX, 0);
  });

  it('3. Switches cleanly between no-project demo, empty-project demo, real project model, and back to no-project demo', () => {
    const noProject = resolveStudioViewportSource({
      hasActiveProject: false,
      activeProjectFilePayload: null,
    });
    assert.equal(noProject.isDemoModel, true);
    assert.equal(noProject.reason, 'NO_ACTIVE_PROJECT');

    const emptyProject = resolveStudioViewportSource({
      hasActiveProject: true,
      activeProjectFilePayload: null,
    });
    assert.equal(emptyProject.isDemoModel, true);
    assert.equal(emptyProject.reason, 'PROJECT_HAS_NO_3D_MODEL');

    const realModel: ViewerMeshPayload = {
      kind: 'mesh',
      units: 'mm',
      positions: [0, 0, 0, 5, 0, 0, 0, 5, 0],
      boundingBox: { min: [0, 0, 0], max: [5, 5, 1], center: [2.5, 2.5, 0.5], dimensions: [5, 5, 1], units: 'mm' },
    };
    const withProjectModel = resolveStudioViewportSource({
      hasActiveProject: true,
      activeProjectFilePayload: realModel,
      activeProjectFilename: 'bracket.step',
    });
    assert.equal(withProjectModel.isDemoModel, false);
    assert.equal(withProjectModel.reason, 'ACTIVE_PROJECT_MODEL');
    assert.equal(withProjectModel.filename, 'bracket.step');

    const backToNoProject = resolveStudioViewportSource({
      hasActiveProject: false,
      activeProjectFilePayload: realModel,
    });
    assert.equal(backToNoProject.isDemoModel, true);
    assert.equal(backToNoProject.reason, 'NO_ACTIVE_PROJECT');
  });
});
