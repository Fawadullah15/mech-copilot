import type { ViewerMeshPayload, ViewerToolpathPayload } from '../services/cadFilesApi';
import type { ComponentKinematicsSpec } from './defaultDemoAssembly';

export type SimulationMode =
  | 'component_rotation'
  | 'linear_movement'
  | 'exploded_view'
  | 'assembly_movement'
  | 'cnc_toolpath'
  | 'stock_removal';

export type PlaybackState = 'idle' | 'playing' | 'paused' | 'completed';

export interface SimulationModeOption {
  mode: SimulationMode;
  label: string;
  supported: boolean;
  reasonIfUnsupported?: string;
}

export interface SimulationEngineState {
  mode: SimulationMode | null;
  playbackState: PlaybackState;
  progress: number; // 0..1
  elapsedSeconds: number;
  totalDurationSeconds: number;
  speed: number;
  loop: boolean;
  currentStepIndex: number;
  totalSteps: number;
  missingDataMessage: string | null;
}

export interface ComponentTransformDelta {
  name: string;
  offset: [number, number, number];
  rotationX: number;
  rotationY: number;
  rotationZ: number;
}

export interface SimulationFramePose {
  rootRotationY: number;
  rootOffset: [number, number, number];
  componentDeltas: ComponentTransformDelta[];
  activeToolpathIndex: number;
  interpolatedToolPosition: [number, number, number] | null;
  stockRemovalFraction: number;
}

export function getAvailableSimulationModes(
  payload: ViewerMeshPayload | ViewerToolpathPayload | null | undefined
): SimulationModeOption[] {
  if (!payload) {
    return [
      { mode: 'component_rotation', label: 'Component Rotation', supported: false, reasonIfUnsupported: 'No 3D model loaded.' },
      { mode: 'cnc_toolpath', label: 'CNC Toolpath Playback', supported: false, reasonIfUnsupported: 'No toolpath data loaded.' },
    ];
  }

  if (payload.kind === 'toolpath_3d') {
    const hasMovements = Boolean(payload.movements && payload.movements.length > 0);
    return [
      {
        mode: 'cnc_toolpath',
        label: 'CNC Toolpath Playback',
        supported: hasMovements,
        reasonIfUnsupported: hasMovements
          ? undefined
          : 'Parsed G-code movement segments are missing; upload a supported NC/G-code file with motion blocks.',
      },
      {
        mode: 'stock_removal',
        label: 'Stock Removal Visualization',
        supported: hasMovements,
        reasonIfUnsupported: hasMovements
          ? undefined
          : 'Parsed G-code movement segments are required to visualize progressive stock removal.',
      },
      {
        mode: 'component_rotation',
        label: 'Turntable Inspection Rotation',
        supported: true,
      },
    ];
  }

  const hasMesh = Boolean(payload.positions && payload.positions.length >= 9);
  const isAssembly = Boolean(payload.components && payload.components.length > 1);

  return [
    {
      mode: 'component_rotation',
      label: 'Component Rotation',
      supported: hasMesh,
      reasonIfUnsupported: hasMesh ? undefined : 'Renderable 3D mesh geometry is missing.',
    },
    {
      mode: 'linear_movement',
      label: 'Linear Axis Travel',
      supported: hasMesh,
      reasonIfUnsupported: hasMesh ? undefined : 'Renderable 3D mesh geometry is missing.',
    },
    {
      mode: 'exploded_view',
      label: 'Exploded Assembly View',
      supported: hasMesh && isAssembly,
      reasonIfUnsupported: !hasMesh
        ? 'Renderable 3D mesh geometry is missing.'
        : isAssembly
          ? undefined
          : 'Single-body part detected; multiple assembly components are required for exploded view.',
    },
    {
      mode: 'assembly_movement',
      label: 'Assembly Component Motion',
      supported: hasMesh && isAssembly,
      reasonIfUnsupported: !hasMesh
        ? 'Renderable 3D mesh geometry is missing.'
        : isAssembly
          ? undefined
          : 'Single-body part detected; multiple assembly components are required for assembly motion.',
    },
  ];
}

export function getDefaultSimulationMode(
  payload: ViewerMeshPayload | ViewerToolpathPayload | null | undefined
): { mode: SimulationMode | null; missingDataMessage: string | null } {
  const options = getAvailableSimulationModes(payload);
  if (payload?.kind === 'toolpath_3d') {
    const cnc = options.find((o) => o.mode === 'cnc_toolpath');
    if (cnc?.supported) return { mode: 'cnc_toolpath', missingDataMessage: null };
    return {
      mode: null,
      missingDataMessage: cnc?.reasonIfUnsupported || 'Toolpath movements are missing for CNC simulation.',
    };
  }
  if (payload?.kind === 'mesh') {
    const isAssembly = Boolean(payload.components && payload.components.length > 1);
    if (isAssembly) {
      const asm = options.find((o) => o.mode === 'assembly_movement');
      if (asm?.supported) return { mode: 'assembly_movement', missingDataMessage: null };
    }
    const rot = options.find((o) => o.mode === 'component_rotation');
    if (rot?.supported) return { mode: 'component_rotation', missingDataMessage: null };
    return {
      mode: null,
      missingDataMessage: rot?.reasonIfUnsupported || '3D mesh geometry is missing.',
    };
  }
  return { mode: null, missingDataMessage: 'No 3D engineering model or toolpath loaded.' };
}

export function createInitialSimulationState(
  payload: ViewerMeshPayload | ViewerToolpathPayload | null | undefined,
  requestedMode?: SimulationMode
): SimulationEngineState {
  const options = getAvailableSimulationModes(payload);
  const chosen = requestedMode ? options.find((o) => o.mode === requestedMode) : undefined;
  const fallback = getDefaultSimulationMode(payload);

  const activeMode = chosen?.supported ? chosen.mode : requestedMode && chosen && !chosen.supported ? null : fallback.mode;
  const missingDataMessage =
    chosen && !chosen.supported
      ? chosen.reasonIfUnsupported || 'Required simulation data is missing.'
      : fallback.missingDataMessage;

  const totalSteps =
    payload?.kind === 'toolpath_3d' && payload.movements && payload.movements.length > 0
      ? payload.movements.length
      : 24;

  const totalDurationSeconds =
    payload?.kind === 'toolpath_3d' && payload.movements && payload.movements.length > 0
      ? Math.max(4, Math.min(60, Number((payload.movements.length * 0.25).toFixed(1))))
      : 8;

  return {
    mode: activeMode,
    playbackState: 'idle',
    progress: 0,
    elapsedSeconds: 0,
    totalDurationSeconds,
    speed: 1,
    loop: false,
    currentStepIndex: 0,
    totalSteps,
    missingDataMessage,
  };
}

export function playSimulation(state: SimulationEngineState): SimulationEngineState {
  if (!state.mode) return state;
  const restarting = state.playbackState === 'completed' || state.progress >= 1;
  return {
    ...state,
    playbackState: 'playing',
    progress: restarting ? 0 : state.progress,
    elapsedSeconds: restarting ? 0 : state.elapsedSeconds,
    currentStepIndex: restarting ? 0 : state.currentStepIndex,
  };
}

export function pauseSimulation(state: SimulationEngineState): SimulationEngineState {
  if (state.playbackState !== 'playing') return state;
  return { ...state, playbackState: 'paused' };
}

export function resumeSimulation(state: SimulationEngineState): SimulationEngineState {
  if (state.playbackState !== 'paused' || !state.mode) return state;
  return { ...state, playbackState: 'playing' };
}

export function resetSimulation(state: SimulationEngineState): SimulationEngineState {
  return {
    ...state,
    playbackState: 'idle',
    progress: 0,
    elapsedSeconds: 0,
    currentStepIndex: 0,
  };
}

export function stepSimulation(state: SimulationEngineState, deltaSteps = 1): SimulationEngineState {
  if (!state.mode || state.totalSteps <= 0) return state;
  const maxIdx = Math.max(0, state.totalSteps - 1);
  let nextIdx = state.currentStepIndex + deltaSteps;
  if (nextIdx > maxIdx) {
    nextIdx = state.loop ? 0 : maxIdx;
  } else if (nextIdx < 0) {
    nextIdx = 0;
  }
  const progress = maxIdx > 0 ? nextIdx / maxIdx : 1;
  return {
    ...state,
    playbackState: nextIdx >= maxIdx && !state.loop ? 'completed' : 'paused',
    currentStepIndex: nextIdx,
    progress,
    elapsedSeconds: Number((progress * state.totalDurationSeconds).toFixed(2)),
  };
}

export function setSimulationSpeed(state: SimulationEngineState, speed: number): SimulationEngineState {
  const clamped = Math.max(0.25, Math.min(8, speed));
  return { ...state, speed: clamped };
}

export function toggleSimulationLoop(state: SimulationEngineState): SimulationEngineState {
  return { ...state, loop: !state.loop };
}

export function seekSimulation(state: SimulationEngineState, progress01: number): SimulationEngineState {
  if (!state.mode) return state;
  const clamped = Math.max(0, Math.min(1, progress01));
  const maxIdx = Math.max(0, state.totalSteps - 1);
  return {
    ...state,
    playbackState: clamped >= 1 ? 'completed' : state.playbackState === 'playing' ? 'playing' : 'paused',
    progress: clamped,
    elapsedSeconds: Number((clamped * state.totalDurationSeconds).toFixed(2)),
    currentStepIndex: Math.min(maxIdx, Math.round(clamped * maxIdx)),
  };
}

export function advanceSimulationTick(state: SimulationEngineState, deltaSeconds: number): SimulationEngineState {
  if (state.playbackState !== 'playing' || !state.mode || deltaSeconds <= 0) return state;
  const nextElapsed = state.elapsedSeconds + deltaSeconds * state.speed;
  if (nextElapsed >= state.totalDurationSeconds) {
    if (state.loop) {
      const wrapped = nextElapsed % state.totalDurationSeconds;
      const progress = wrapped / state.totalDurationSeconds;
      return {
        ...state,
        elapsedSeconds: wrapped,
        progress,
        currentStepIndex: Math.min(state.totalSteps - 1, Math.floor(progress * state.totalSteps)),
      };
    }
    return {
      ...state,
      playbackState: 'completed',
      elapsedSeconds: state.totalDurationSeconds,
      progress: 1,
      currentStepIndex: Math.max(0, state.totalSteps - 1),
    };
  }
  const progress = Math.max(0, Math.min(1, nextElapsed / state.totalDurationSeconds));
  return {
    ...state,
    elapsedSeconds: nextElapsed,
    progress,
    currentStepIndex: Math.min(state.totalSteps - 1, Math.floor(progress * state.totalSteps)),
  };
}

export function computeSimulationFramePose(
  state: SimulationEngineState,
  payload: ViewerMeshPayload | ViewerToolpathPayload | null | undefined,
  componentCentroids?: Array<{ name: string; centroid: [number, number, number] }>,
  kinematicsSpecs?: ComponentKinematicsSpec[]
): SimulationFramePose {
  const defaultPose: SimulationFramePose = {
    rootRotationY: 0,
    rootOffset: [0, 0, 0],
    componentDeltas: [],
    activeToolpathIndex: 0,
    interpolatedToolPosition: null,
    stockRemovalFraction: 0,
  };
  if (!payload || !state.mode) return defaultPose;

  const t = Math.max(0, Math.min(1, state.progress));
  const diag = Math.max(
    10,
    Math.sqrt(
      payload.boundingBox.dimensions[0] ** 2 +
        payload.boundingBox.dimensions[1] ** 2 +
        payload.boundingBox.dimensions[2] ** 2
    )
  );

  if (state.mode === 'component_rotation') {
    return { ...defaultPose, rootRotationY: t * Math.PI * 2 };
  }

  if (state.mode === 'linear_movement') {
    const travel = Math.sin(t * Math.PI * 2) * diag * 0.25;
    return { ...defaultPose, rootOffset: [travel, 0, 0] };
  }

  if (state.mode === 'exploded_view' && componentCentroids && componentCentroids.length > 1) {
    const center = payload.boundingBox.center;
    const explodeFactor = Math.sin(t * Math.PI); // Smoothly explodes out to 1.0 at t=0.5 and returns, or linear if stepped
    const factor = state.playbackState === 'paused' || state.playbackState === 'completed' ? t : explodeFactor;
    const componentDeltas: ComponentTransformDelta[] = componentCentroids.map((c, idx) => {
      let dx = c.centroid[0] - center[0];
      let dy = c.centroid[1] - center[1];
      let dz = c.centroid[2] - center[2];
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-4) {
        const angle = (idx / componentCentroids.length) * Math.PI * 2;
        dx = Math.cos(angle);
        dy = idx % 2 === 0 ? 0.5 : -0.5;
        dz = Math.sin(angle);
      } else {
        dx /= len;
        dy /= len;
        dz /= len;
      }
      const dist = diag * 0.35 * factor;
      return {
        name: c.name,
        offset: [dx * dist, dy * dist, dz * dist],
        rotationX: 0,
        rotationY: 0,
        rotationZ: 0,
      };
    });
    return { ...defaultPose, componentDeltas };
  }

  if (state.mode === 'assembly_movement' && componentCentroids && componentCentroids.length > 1) {
    if (kinematicsSpecs && kinematicsSpecs.length > 0) {
      const baseAngle = t * Math.PI * 2;
      const componentDeltas: ComponentTransformDelta[] = componentCentroids.map((c) => {
        const spec = kinematicsSpecs.find((k) => k.name === c.name);
        if (!spec || spec.gearRatioMultiplier === 0) {
          return { name: c.name, offset: [0, 0, 0], rotationX: 0, rotationY: 0, rotationZ: 0 };
        }
        const angle = baseAngle * spec.gearRatioMultiplier || 0;
        return {
          name: c.name,
          offset: [0, 0, 0],
          rotationX: spec.axis === 'x' ? angle : 0,
          rotationY: spec.axis === 'y' ? angle : 0,
          rotationZ: spec.axis === 'z' ? angle : 0,
        };
      });
      return { ...defaultPose, componentDeltas };
    }
    const componentDeltas: ComponentTransformDelta[] = componentCentroids.map((c, idx) => {
      const phase = t * Math.PI * 2 + idx * 0.8;
      const lift = Math.max(0, Math.sin(phase)) * diag * 0.14;
      return {
        name: c.name,
        offset: [0, idx % 2 === 0 ? lift : -lift * 0.5, 0],
        rotationX: 0,
        rotationY: idx === 0 ? t * Math.PI * 2 : 0,
        rotationZ: 0,
      };
    });
    return { ...defaultPose, componentDeltas };
  }

  if (
    (state.mode === 'cnc_toolpath' || state.mode === 'stock_removal') &&
    payload.kind === 'toolpath_3d' &&
    payload.movements &&
    payload.movements.length > 0
  ) {
    const moves = payload.movements;
    const exactFloat = t * (moves.length - 1);
    const idx = Math.min(moves.length - 1, Math.max(0, Math.floor(exactFloat)));
    const frac = exactFloat - idx;
    const mv = moves[idx];
    const start = mv.startPosition;
    const end = mv.endPosition;
    const pos: [number, number, number] = [
      start[0] + (end[0] - start[0]) * frac,
      start[1] + (end[1] - start[1]) * frac,
      start[2] + (end[2] - start[2]) * frac,
    ];
    return {
      ...defaultPose,
      activeToolpathIndex: idx,
      interpolatedToolPosition: pos,
      stockRemovalFraction: t,
    };
  }

  return defaultPose;
}
