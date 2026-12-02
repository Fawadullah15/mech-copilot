import type { ViewerMeshPayload, ViewerPayload } from '../services/cadFilesApi';

export const DEMO_MODEL_BADGE_TEXT = 'DEMO SIMULATOR · NOT A PROJECT';
export const DEMO_MODEL_FILENAME = 'demo-two-stage-gearbox.step (Built-In Simulator)';

export interface ComponentKinematicsSpec {
  name: string;
  role: 'input_shaft' | 'input_gear' | 'output_shaft' | 'output_gear' | 'bearing' | 'housing';
  axis: 'x' | 'y' | 'z';
  axisCenter: [number, number, number];
  /** Rotational multiplier relative to input shaft (+1 = same dir, -0.5 = opposite at half speed). */
  gearRatioMultiplier: number;
  toothCount?: number;
  dimensionsMm: string;
  notes: string;
}

function appendCylinderTriangles(
  positions: number[],
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  lengthX: number,
  radialSegments = 20
): number {
  const startTri = positions.length / 9;
  const x0 = cx - lengthX / 2;
  const x1 = cx + lengthX / 2;

  for (let i = 0; i < radialSegments; i++) {
    const a0 = (i / radialSegments) * Math.PI * 2;
    const a1 = ((i + 1) / radialSegments) * Math.PI * 2;
    const y0 = cy + Math.cos(a0) * radius;
    const z0 = cz + Math.sin(a0) * radius;
    const y1 = cy + Math.cos(a1) * radius;
    const z1 = cz + Math.sin(a1) * radius;

    positions.push(x0, y0, z0, x1, y0, z0, x1, y1, z1);
    positions.push(x0, y0, z0, x1, y1, z1, x0, y1, z1);
    positions.push(x0, cy, cz, x0, y1, z1, x0, y0, z0);
    positions.push(x1, cy, cz, x1, y0, z0, x1, y1, z1);
  }
  return positions.length / 9 - startTri;
}

function appendBoxTriangles(
  positions: number[],
  cx: number,
  cy: number,
  cz: number,
  lx: number,
  ly: number,
  lz: number
): number {
  const startTri = positions.length / 9;
  const hx = lx / 2;
  const hy = ly / 2;
  const hz = lz / 2;
  const x0 = cx - hx, x1 = cx + hx;
  const y0 = cy - hy, y1 = cy + hy;
  const z0 = cz - hz, z1 = cz + hz;

  const faces: Array<[number, number, number][]> = [
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
    [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]],
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],
    [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
  ];

  for (const [p0, p1, p2, p3] of faces) {
    positions.push(...p0, ...p1, ...p2);
    positions.push(...p0, ...p2, ...p3);
  }
  return positions.length / 9 - startTri;
}

function appendGearWithTeeth(
  positions: number[],
  cx: number,
  cy: number,
  cz: number,
  pitchRadius: number,
  faceWidthX: number,
  toothCount: number,
  phaseOffsetRad = 0
): number {
  const startTri = positions.length / 9;
  const rootRadius = pitchRadius - 2.5;
  appendCylinderTriangles(positions, cx, cy, cz, rootRadius, faceWidthX, Math.max(24, toothCount * 2));

  for (let i = 0; i < toothCount; i++) {
    const angle = (i / toothCount) * Math.PI * 2 + phaseOffsetRad;
    const ty = cy + Math.cos(angle) * (rootRadius + 2.2);
    const tz = cz + Math.sin(angle) * (rootRadius + 2.2);
    appendBoxTriangles(positions, cx, ty, tz, faceWidthX * 0.92, 4.8, 4.8);
  }
  return positions.length / 9 - startTri;
}

export const INPUT_GEAR_TEETH = 14;
export const OUTPUT_GEAR_TEETH = 28;
export const PINION_PITCH_RADIUS = 21; // mm (module = 3 mm)
export const BULL_PITCH_RADIUS = 42; // mm (module = 3 mm)
export const GEAR_CENTER_DISTANCE = PINION_PITCH_RADIUS + BULL_PITCH_RADIUS; // 63 mm

export const DEMO_COMPONENT_KINEMATICS: ComponentKinematicsSpec[] = [
  {
    name: 'Input_Shaft',
    role: 'input_shaft',
    axis: 'x',
    axisCenter: [0, 0, 0],
    gearRatioMultiplier: 1,
    dimensionsMm: 'Ø20 × 140 mm',
    notes: 'Input drive shaft coupled to 14T pinion (+1.0x speed).',
  },
  {
    name: 'Input_Pinion_Gear',
    role: 'input_gear',
    axis: 'x',
    axisCenter: [0, 0, 0],
    gearRatioMultiplier: 1,
    toothCount: INPUT_GEAR_TEETH,
    dimensionsMm: '14T · m=3 · PCD Ø42 mm',
    notes: 'Meshes with Output_Bull_Gear at 2:1 reduction (+1.0x speed).',
  },
  {
    name: 'Output_Shaft',
    role: 'output_shaft',
    axis: 'x',
    axisCenter: [0, 0, GEAR_CENTER_DISTANCE],
    gearRatioMultiplier: -(INPUT_GEAR_TEETH / OUTPUT_GEAR_TEETH),
    dimensionsMm: 'Ø24 × 140 mm',
    notes: 'Driven output shaft rotating opposite at -0.5x input speed.',
  },
  {
    name: 'Output_Bull_Gear',
    role: 'output_gear',
    axis: 'x',
    axisCenter: [0, 0, GEAR_CENTER_DISTANCE],
    gearRatioMultiplier: -(INPUT_GEAR_TEETH / OUTPUT_GEAR_TEETH),
    toothCount: OUTPUT_GEAR_TEETH,
    dimensionsMm: '28T · m=3 · PCD Ø84 mm',
    notes: '28-tooth driven spur gear (-0.5x opposite rotation).',
  },
  {
    name: 'Input_Bearings',
    role: 'bearing',
    axis: 'x',
    axisCenter: [0, 0, 0],
    gearRatioMultiplier: 0,
    dimensionsMm: '2 × Ø38 × 14 mm',
    notes: 'Front and rear radial support bearings for Input_Shaft.',
  },
  {
    name: 'Output_Bearings',
    role: 'bearing',
    axis: 'x',
    axisCenter: [0, 0, GEAR_CENTER_DISTANCE],
    gearRatioMultiplier: 0,
    dimensionsMm: '2 × Ø44 × 14 mm',
    notes: 'Front and rear radial support bearings for Output_Shaft.',
  },
  {
    name: 'Gearbox_Base',
    role: 'housing',
    axis: 'x',
    axisCenter: [0, -52, GEAR_CENTER_DISTANCE / 2],
    gearRatioMultiplier: 0,
    dimensionsMm: '160 × 14 × 140 mm',
    notes: 'Stationary mounting baseplate supporting bearing pedestals.',
  },
];

/**
 * Generates an interactive 7-component meshing two-gear transmission assembly
 * purely in memory with zero database or network dependencies.
 */
export function buildDefaultDemoTransmissionPayload(): ViewerMeshPayload {
  const positions: number[] = [];
  const components: Array<{ name: string; triangleStart: number; triangleCount: number }> = [];

  // 1. Input Shaft (at Y=0, Z=0)
  const inShaftStart = positions.length / 9;
  const inShaftTris = appendCylinderTriangles(positions, 0, 0, 0, 10, 140, 20);
  components.push({ name: 'Input_Shaft', triangleStart: inShaftStart, triangleCount: inShaftTris });

  // 2. Input Pinion Gear (14T at X=0, Y=0, Z=0)
  const inGearStart = positions.length / 9;
  const inGearTris = appendGearWithTeeth(positions, 0, 0, 0, PINION_PITCH_RADIUS, 20, INPUT_GEAR_TEETH, 0);
  components.push({ name: 'Input_Pinion_Gear', triangleStart: inGearStart, triangleCount: inGearTris });

  // 3. Output Shaft (at Y=0, Z=GEAR_CENTER_DISTANCE)
  const outShaftStart = positions.length / 9;
  const outShaftTris = appendCylinderTriangles(positions, 0, 0, GEAR_CENTER_DISTANCE, 12, 140, 20);
  components.push({ name: 'Output_Shaft', triangleStart: outShaftStart, triangleCount: outShaftTris });

  // 4. Output Bull Gear (28T at X=0, Y=0, Z=GEAR_CENTER_DISTANCE, half-tooth phase offset for meshing)
  const outGearStart = positions.length / 9;
  const outGearTris = appendGearWithTeeth(
    positions,
    0,
    0,
    GEAR_CENTER_DISTANCE,
    BULL_PITCH_RADIUS,
    20,
    OUTPUT_GEAR_TEETH,
    Math.PI / OUTPUT_GEAR_TEETH
  );
  components.push({ name: 'Output_Bull_Gear', triangleStart: outGearStart, triangleCount: outGearTris });

  // 5. Input Bearings (front & rear)
  const inBrgStart = positions.length / 9;
  let inBrgTris = 0;
  inBrgTris += appendCylinderTriangles(positions, -46, 0, 0, 19, 14, 20);
  inBrgTris += appendCylinderTriangles(positions, 46, 0, 0, 19, 14, 20);
  components.push({ name: 'Input_Bearings', triangleStart: inBrgStart, triangleCount: inBrgTris });

  // 6. Output Bearings (front & rear)
  const outBrgStart = positions.length / 9;
  let outBrgTris = 0;
  outBrgTris += appendCylinderTriangles(positions, -46, 0, GEAR_CENTER_DISTANCE, 22, 14, 20);
  outBrgTris += appendCylinderTriangles(positions, 46, 0, GEAR_CENTER_DISTANCE, 22, 14, 20);
  components.push({ name: 'Output_Bearings', triangleStart: outBrgStart, triangleCount: outBrgTris });

  // 7. Supporting Baseplate
  const baseStart = positions.length / 9;
  let baseTris = 0;
  baseTris += appendBoxTriangles(positions, 0, -52, GEAR_CENTER_DISTANCE / 2, 160, 14, 140);
  baseTris += appendBoxTriangles(positions, -46, -28, 0, 16, 36, 36);
  baseTris += appendBoxTriangles(positions, 46, -28, 0, 16, 36, 36);
  baseTris += appendBoxTriangles(positions, -46, -28, GEAR_CENTER_DISTANCE, 16, 36, 42);
  baseTris += appendBoxTriangles(positions, 46, -28, GEAR_CENTER_DISTANCE, 16, 36, 42);
  components.push({ name: 'Gearbox_Base', triangleStart: baseStart, triangleCount: baseTris });

  return {
    kind: 'mesh',
    units: 'mm',
    positions,
    components,
    boundingBox: {
      min: [-80, -59, -42],
      max: [80, 45, 108],
      center: [0, -7, 33],
      dimensions: [160, 104, 150],
      units: 'mm',
    },
  };
}

export const DEFAULT_DEMO_TRANSMISSION_PAYLOAD: ViewerMeshPayload = buildDefaultDemoTransmissionPayload();

export interface StudioViewportSource {
  isDemoModel: boolean;
  reason: 'NO_ACTIVE_PROJECT' | 'PROJECT_HAS_NO_3D_MODEL' | 'ACTIVE_PROJECT_MODEL';
  payload: ViewerPayload;
  filename: string;
}

export function resolveStudioViewportSource(params: {
  hasActiveProject: boolean;
  activeProjectFilePayload: ViewerPayload | null;
  activeProjectFilename?: string | null;
}): StudioViewportSource {
  if (!params.hasActiveProject) {
    return {
      isDemoModel: true,
      reason: 'NO_ACTIVE_PROJECT',
      payload: DEFAULT_DEMO_TRANSMISSION_PAYLOAD,
      filename: DEMO_MODEL_FILENAME,
    };
  }
  if (!params.activeProjectFilePayload) {
    return {
      isDemoModel: true,
      reason: 'PROJECT_HAS_NO_3D_MODEL',
      payload: DEFAULT_DEMO_TRANSMISSION_PAYLOAD,
      filename: DEMO_MODEL_FILENAME,
    };
  }
  return {
    isDemoModel: false,
    reason: 'ACTIVE_PROJECT_MODEL',
    payload: params.activeProjectFilePayload,
    filename: params.activeProjectFilename || 'project-model',
  };
}
