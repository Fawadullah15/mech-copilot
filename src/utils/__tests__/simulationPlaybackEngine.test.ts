import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ViewerMeshPayload, ViewerToolpathPayload } from '../../services/cadFilesApi';
import {
  advanceSimulationTick,
  computeSimulationFramePose,
  createInitialSimulationState,
  getAvailableSimulationModes,
  pauseSimulation,
  playSimulation,
  resetSimulation,
  resumeSimulation,
  setSimulationSpeed,
  stepSimulation,
  toggleSimulationLoop,
} from '../simulationPlaybackEngine';

const sampleSingleMesh: ViewerMeshPayload = {
  kind: 'mesh',
  units: 'mm',
  positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
  boundingBox: { min: [0, 0, 0], max: [10, 10, 5], center: [5, 5, 2.5], dimensions: [10, 10, 5], units: 'mm' },
};

const sampleAssemblyMesh: ViewerMeshPayload = {
  kind: 'mesh',
  units: 'mm',
  positions: [0, 0, 0, 10, 0, 0, 0, 10, 0, 20, 0, 0, 30, 0, 0, 20, 10, 0],
  components: [
    { name: 'Shaft', triangleStart: 0, triangleCount: 1 },
    { name: 'BearingHousing', triangleStart: 1, triangleCount: 1 },
  ],
  boundingBox: { min: [0, 0, 0], max: [30, 10, 5], center: [15, 5, 2.5], dimensions: [30, 10, 5], units: 'mm' },
};

const sampleToolpath: ViewerToolpathPayload = {
  kind: 'toolpath_3d',
  units: 'mm',
  rapidSegments: [0, 0, 10, 0, 0, 2],
  cutSegments: [0, 0, 2, 20, 0, 2, 20, 0, 2, 20, 15, 2],
  tools: ['T1'],
  movements: [
    {
      id: 'mv-0',
      index: 0,
      lineNumber: 10,
      movementType: 'G00',
      classification: 'non_cutting',
      wcs: 'G54',
      activeTool: 'T1',
      feedRate: null,
      spindleRpm: 3000,
      startPosition: [0, 0, 10],
      endPosition: [0, 0, 2],
      distanceMm: 8,
      sampledPoints: [0, 0, 10, 0, 0, 2],
      operationSegmentIndex: 0,
    },
    {
      id: 'mv-1',
      index: 1,
      lineNumber: 20,
      movementType: 'G01',
      classification: 'cutting',
      wcs: 'G54',
      activeTool: 'T1',
      feedRate: 450,
      spindleRpm: 3000,
      startPosition: [0, 0, 2],
      endPosition: [20, 0, 2],
      distanceMm: 20,
      sampledPoints: [0, 0, 2, 20, 0, 2],
      operationSegmentIndex: 0,
    },
    {
      id: 'mv-2',
      index: 2,
      lineNumber: 30,
      movementType: 'G01',
      classification: 'cutting',
      wcs: 'G54',
      activeTool: 'T1',
      feedRate: 450,
      spindleRpm: 3000,
      startPosition: [20, 0, 2],
      endPosition: [20, 15, 2],
      distanceMm: 15,
      sampledPoints: [20, 0, 2, 20, 15, 2],
      operationSegmentIndex: 0,
    },
  ],
  boundingBox: { min: [0, 0, 0], max: [20, 15, 10], center: [10, 7.5, 5], dimensions: [20, 15, 10], units: 'mm' },
};

describe('3D Simulation Playback Engine', () => {
  it('selects engineering-aware modes and reports missing data honestly when unavailable', () => {
    const singleModes = getAvailableSimulationModes(sampleSingleMesh);
    assert.equal(singleModes.find((m) => m.mode === 'component_rotation')?.supported, true);
    assert.equal(singleModes.find((m) => m.mode === 'exploded_view')?.supported, false);

    const asmState = createInitialSimulationState(sampleAssemblyMesh);
    assert.equal(asmState.mode, 'assembly_movement');
    assert.equal(asmState.playbackState, 'idle');

    const emptyToolpath: ViewerToolpathPayload = {
      ...sampleToolpath,
      movements: [],
    };
    const emptyState = createInitialSimulationState(emptyToolpath);
    assert.equal(emptyState.mode, null);
    assert.ok(emptyState.missingDataMessage?.includes('Parsed G-code movement segments are missing'));
  });

  it('supports play, pause, resume, step, speed, loop, and exact reset', () => {
    let state = createInitialSimulationState(sampleToolpath);
    assert.equal(state.mode, 'cnc_toolpath');
    assert.equal(state.playbackState, 'idle');

    // Play & advance
    state = playSimulation(state);
    assert.equal(state.playbackState, 'playing');
    state = setSimulationSpeed(state, 2);
    assert.equal(state.speed, 2);
    state = advanceSimulationTick(state, 1.0);
    assert.ok(state.progress > 0);
    assert.equal(state.elapsedSeconds, 2.0);

    // Pause freezes state
    state = pauseSimulation(state);
    assert.equal(state.playbackState, 'paused');
    const pausedTick = advanceSimulationTick(state, 1.0);
    assert.equal(pausedTick.elapsedSeconds, 2.0);

    // Resume continues from paused position
    state = resumeSimulation(state);
    assert.equal(state.playbackState, 'playing');
    state = advanceSimulationTick(state, 0.5);
    assert.equal(state.elapsedSeconds, 3.0);

    // Loop wraps around instead of completing
    state = toggleSimulationLoop(state);
    assert.equal(state.loop, true);
    state = advanceSimulationTick(state, 5.0);
    assert.equal(state.playbackState, 'playing');

    // Step & Reset restore exact origin
    state = stepSimulation(state, 1);
    assert.equal(state.playbackState, 'paused');
    state = resetSimulation(state);
    assert.equal(state.playbackState, 'idle');
    assert.equal(state.progress, 0);
    assert.equal(state.elapsedSeconds, 0);
    assert.equal(state.currentStepIndex, 0);
  });

  it('computes assembly exploded offsets and CNC toolpath interpolated positions without mutating geometry', () => {
    let asmState = createInitialSimulationState(sampleAssemblyMesh, 'exploded_view');
    asmState = stepSimulation(asmState, 6);
    const asmPose = computeSimulationFramePose(asmState, sampleAssemblyMesh, [
      { name: 'Shaft', centroid: [5, 5, 2.5] },
      { name: 'BearingHousing', centroid: [25, 5, 2.5] },
    ]);
    assert.equal(asmPose.componentDeltas.length, 2);
    assert.ok(asmPose.componentDeltas[0].offset[0] < 0);
    assert.ok(asmPose.componentDeltas[1].offset[0] > 0);

    let cncState = createInitialSimulationState(sampleToolpath);
    cncState = playSimulation(cncState);
    cncState = advanceSimulationTick(cncState, 2.0); // half of 4.0s duration -> mid toolpath
    const cncPose = computeSimulationFramePose(cncState, sampleToolpath);
    assert.ok(cncPose.interpolatedToolPosition !== null);
    assert.ok(cncPose.stockRemovalFraction > 0);
  });
});
