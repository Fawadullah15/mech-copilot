import type { BoundingBox3D } from '../cadProcessors/types.js';
import type { GcodeParseResult, InterpretedMotion, PlaneMode } from './gcodeParser.js';

export type ToolpathMovementType =
  | 'rapid'
  | 'retract'
  | 'approach'
  | 'departure'
  | 'linear_cut'
  | 'arc_cw'
  | 'arc_ccw'
  | 'canned_drilling'
  | 'tool_change'
  | 'dwell'
  | 'reference_return';

export interface ToolpathMovement {
  id: string;
  index: number;
  lineNumber: number;
  movementType: ToolpathMovementType;
  classification: 'cutting' | 'non_cutting';
  startPosition: [number, number, number];
  endPosition: [number, number, number];
  arcCenter: [number, number, number] | null;
  arcRadiusMm: number | null;
  plane: PlaneMode;
  sampledPoints: number[]; // flattened [x0,y0,z0, x1,y1,z1, ...] in mm for exact 3D polyline
  deltaAxisMm: [number, number, number];
  distanceMm: number;
  feedRate: number | null;
  feedMode: 'G94' | 'G95';
  spindleRpm: number | null;
  spindleState: 'M03' | 'M04' | 'M05';
  activeTool: string | null;
  wcs: string;
  operationSegmentIndex: number;
  estimatedDurationSec: number;
}

export interface ToolpathOperationSegment {
  segmentIndex: number;
  tool: string | null;
  wcs: string;
  startLine: number;
  endLine: number;
  movementCount: number;
  cuttingDistanceMm: number;
  rapidDistanceMm: number;
  estimatedTimeSec: number;
}

export interface ToolpathGeometrySummary {
  sourceUnits: 'mm' | 'in';
  outputUnits: 'mm';
  calculationPrecision: string;
  totalDistanceMm: number;
  cuttingDistanceMm: number;
  rapidDistanceMm: number;
  arcDistanceMm: number;
  axisDistanceMm: { x: number; y: number; z: number };
  toolChangeCount: number;
  rapidMoveCount: number;
  cuttingMoveCount: number;
  arcMoveCount: number;
  minCoordsMm: [number, number, number] | null;
  maxCoordsMm: [number, number, number] | null;
  boundingBoxMm: BoundingBox3D | null;
  estimatedCycleTimeSec: number;
  cuttingTimeSec: number;
  nonCuttingTimeSec: number;
  movements: ToolpathMovement[];
  operationSegments: ToolpathOperationSegment[];
}

function r4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function discretizeArcPointsMm(
  m: InterpretedMotion,
  scaleToMm: number,
  segmentsPerCircle = 36
): number[] {
  const s = m.startPos.map((v) => v * scaleToMm) as [number, number, number];
  const e = m.endPos.map((v) => v * scaleToMm) as [number, number, number];
  if (!m.arcCenter || !m.arcRadius || m.arcRadius <= 1e-6 || !m.arcAngleRad) {
    return [...s, ...e];
  }
  const c = m.arcCenter.map((v) => v * scaleToMm) as [number, number, number];
  const r = m.arcRadius * scaleToMm;
  const cw = m.kind === 'arc_cw';
  const plane = m.stateAfter.plane;
  const steps = Math.max(8, Math.ceil((m.arcAngleRad / (2 * Math.PI)) * segmentsPerCircle));

  const pts: number[] = [];
  if (plane === 'G17') {
    const a0 = Math.atan2(s[1] - c[1], s[0] - c[0]);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const a = a0 + (cw ? -1 : 1) * t * m.arcAngleRad;
      pts.push(r4(c[0] + r * Math.cos(a)), r4(c[1] + r * Math.sin(a)), r4(s[2] + t * (e[2] - s[2])));
    }
  } else if (plane === 'G18') {
    const a0 = Math.atan2(s[2] - c[2], s[0] - c[0]);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const a = a0 + (cw ? -1 : 1) * t * m.arcAngleRad;
      pts.push(r4(c[0] + r * Math.cos(a)), r4(s[1] + t * (e[1] - s[1])), r4(c[2] + r * Math.sin(a)));
    }
  } else {
    const a0 = Math.atan2(s[2] - c[2], s[1] - c[1]);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const a = a0 + (cw ? -1 : 1) * t * m.arcAngleRad;
      pts.push(r4(s[0] + t * (e[0] - s[0])), r4(c[1] + r * Math.cos(a)), r4(c[2] + r * Math.sin(a)));
    }
  }
  return pts;
}

export function buildToolpathGeometry(
  parseResult: GcodeParseResult,
  options?: { rapidTraverseMmMin?: number }
): ToolpathGeometrySummary {
  const scaleToMm = parseResult.units === 'in' ? 25.4 : 1.0;
  const rapidRateMmMin = options?.rapidTraverseMmMin && options.rapidTraverseMmMin > 0 ? options.rapidTraverseMmMin : 15000;

  const movements: ToolpathMovement[] = [];
  const operationSegments: ToolpathOperationSegment[] = [];

  let totalDistanceMm = 0;
  let cuttingDistanceMm = 0;
  let rapidDistanceMm = 0;
  let arcDistanceMm = 0;
  let axisX = 0, axisY = 0, axisZ = 0;
  let toolChangeCount = 0;
  let rapidMoveCount = 0;
  let cuttingMoveCount = 0;
  let arcMoveCount = 0;
  let cuttingTimeSec = 0;
  let nonCuttingTimeSec = 0;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const expandBbox = (px: number, py: number, pz: number) => {
    minX = Math.min(minX, px); minY = Math.min(minY, py); minZ = Math.min(minZ, pz);
    maxX = Math.max(maxX, px); maxY = Math.max(maxY, py); maxZ = Math.max(maxZ, pz);
  };

  let segIdx = 0;
  let currentSegTool: string | null = null;
  let currentSegWcs = parseResult.wcsUsed[0] || 'G54';
  let currentSegStartLine = 1;
  let currentSegEndLine = 1;
  let currentSegMoves = 0;
  let currentSegCutDist = 0;
  let currentSegRapidDist = 0;
  let currentSegTime = 0;

  const flushSegment = () => {
    if (currentSegMoves > 0) {
      operationSegments.push({
        segmentIndex: segIdx,
        tool: currentSegTool,
        wcs: currentSegWcs,
        startLine: currentSegStartLine,
        endLine: currentSegEndLine,
        movementCount: currentSegMoves,
        cuttingDistanceMm: r4(currentSegCutDist),
        rapidDistanceMm: r4(currentSegRapidDist),
        estimatedTimeSec: r4(currentSegTime),
      });
      segIdx++;
      currentSegMoves = 0;
      currentSegCutDist = 0;
      currentSegRapidDist = 0;
      currentSegTime = 0;
    }
  };

  for (let idx = 0; idx < parseResult.motions.length; idx++) {
    const m = parseResult.motions[idx];
    const st = m.stateAfter;

    if (m.kind === 'tool_change') {
      flushSegment();
      toolChangeCount++;
      currentSegTool = st.activeTool;
      currentSegWcs = st.wcs;
      currentSegStartLine = m.lineNumber;
      const tcSec = 6.0;
      nonCuttingTimeSec += tcSec;
      movements.push({
        id: `mov-${idx + 1}`,
        index: idx,
        lineNumber: m.lineNumber,
        movementType: 'tool_change',
        classification: 'non_cutting',
        startPosition: [r4(m.startPos[0] * scaleToMm), r4(m.startPos[1] * scaleToMm), r4(m.startPos[2] * scaleToMm)],
        endPosition: [r4(m.endPos[0] * scaleToMm), r4(m.endPos[1] * scaleToMm), r4(m.endPos[2] * scaleToMm)],
        arcCenter: null,
        arcRadiusMm: null,
        plane: st.plane,
        sampledPoints: [],
        deltaAxisMm: [0, 0, 0],
        distanceMm: 0,
        feedRate: st.feedRate,
        feedMode: st.feedMode,
        spindleRpm: st.spindleRpm,
        spindleState: st.spindleState,
        activeTool: st.activeTool,
        wcs: st.wcs,
        operationSegmentIndex: segIdx,
        estimatedDurationSec: tcSec,
      });
      continue;
    }

    if (st.wcs !== currentSegWcs && currentSegMoves > 0) {
      flushSegment();
      currentSegWcs = st.wcs;
      currentSegStartLine = m.lineNumber;
    }
    if (currentSegMoves === 0) {
      currentSegStartLine = m.lineNumber;
      currentSegTool = st.activeTool;
      currentSegWcs = st.wcs;
    }
    currentSegEndLine = m.lineNumber;

    const sMm: [number, number, number] = [r4(m.startPos[0] * scaleToMm), r4(m.startPos[1] * scaleToMm), r4(m.startPos[2] * scaleToMm)];
    const eMm: [number, number, number] = [r4(m.endPos[0] * scaleToMm), r4(m.endPos[1] * scaleToMm), r4(m.endPos[2] * scaleToMm)];
    const dx = eMm[0] - sMm[0];
    const dy = eMm[1] - sMm[1];
    const dz = eMm[2] - sMm[2];

    let distanceMm = 0;
    let sampledPoints: number[] = [];
    let movementType: ToolpathMovementType = 'rapid';
    let classification: 'cutting' | 'non_cutting' = 'non_cutting';

    if (m.kind === 'arc_cw' || m.kind === 'arc_ccw') {
      const planarArc = (m.arcRadius ?? 0) * scaleToMm * (m.arcAngleRad ?? 0);
      const helicalExtra = st.plane === 'G17' ? dz : st.plane === 'G18' ? dy : dx;
      distanceMm = Math.sqrt(planarArc * planarArc + helicalExtra * helicalExtra);
      sampledPoints = discretizeArcPointsMm(m, scaleToMm);
      movementType = m.kind;
      classification = 'cutting';
      arcMoveCount++;
      cuttingMoveCount++;
      arcDistanceMm += distanceMm;
      cuttingDistanceMm += distanceMm;
      currentSegCutDist += distanceMm;
      for (let p = 0; p + 2 < sampledPoints.length; p += 3) {
        expandBbox(sampledPoints[p], sampledPoints[p + 1], sampledPoints[p + 2]);
      }
    } else if (m.kind === 'canned_cycle') {
      const retractZ = (st.cannedCycleR ?? m.startPos[2]) * scaleToMm;
      const xyRapid = Math.hypot(dx, dy);
      const plunge = Math.abs(eMm[2] - retractZ);
      const retract = plunge;
      distanceMm = xyRapid + plunge + retract;
      sampledPoints = [...sMm, eMm[0], eMm[1], retractZ, ...eMm, eMm[0], eMm[1], retractZ];
      movementType = 'canned_drilling';
      classification = 'cutting';
      cuttingMoveCount++;
      rapidDistanceMm += xyRapid + retract;
      cuttingDistanceMm += plunge;
      currentSegCutDist += plunge;
      currentSegRapidDist += xyRapid + retract;
      expandBbox(sMm[0], sMm[1], sMm[2]);
      expandBbox(eMm[0], eMm[1], retractZ);
      expandBbox(eMm[0], eMm[1], eMm[2]);
    } else if (m.kind === 'linear_cut') {
      distanceMm = Math.sqrt(dx * dx + dy * dy + dz * dz);
      sampledPoints = [...sMm, ...eMm];
      movementType = 'linear_cut';
      classification = 'cutting';
      cuttingMoveCount++;
      cuttingDistanceMm += distanceMm;
      currentSegCutDist += distanceMm;
      expandBbox(sMm[0], sMm[1], sMm[2]);
      expandBbox(eMm[0], eMm[1], eMm[2]);
    } else if (m.kind === 'rapid' || m.kind === 'reference_return') {
      distanceMm = Math.sqrt(dx * dx + dy * dy + dz * dz);
      sampledPoints = [...sMm, ...eMm];
      if (m.kind === 'reference_return') movementType = 'reference_return';
      else if (dz > 0.01 && Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) movementType = 'retract';
      else if (dz < -0.01 && Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) movementType = 'approach';
      else movementType = 'rapid';
      classification = 'non_cutting';
      rapidMoveCount++;
      rapidDistanceMm += distanceMm;
      currentSegRapidDist += distanceMm;
      expandBbox(sMm[0], sMm[1], sMm[2]);
      expandBbox(eMm[0], eMm[1], eMm[2]);
    } else if (m.kind === 'dwell') {
      movementType = 'dwell';
      classification = 'non_cutting';
    }

    totalDistanceMm += distanceMm;
    axisX += Math.abs(dx);
    axisY += Math.abs(dy);
    axisZ += Math.abs(dz);

    // Duration estimate
    let durSec = 0;
    if (m.kind === 'dwell') {
      durSec = m.dwellSeconds ?? 0;
      nonCuttingTimeSec += durSec;
    } else if (classification === 'cutting') {
      let feedMmMin = st.feedRate ? st.feedRate * scaleToMm : 0;
      if (st.feedMode === 'G95' && st.feedRate && st.spindleRpm) {
        feedMmMin = st.feedRate * scaleToMm * st.spindleRpm;
      }
      durSec = feedMmMin > 0 ? (distanceMm / feedMmMin) * 60 : 0;
      cuttingTimeSec += durSec;
    } else {
      durSec = (distanceMm / rapidRateMmMin) * 60;
      nonCuttingTimeSec += durSec;
    }
    currentSegTime += durSec;
    currentSegMoves++;

    if (m.kind !== 'program_end') {
      movements.push({
        id: `mov-${idx + 1}`,
        index: idx,
        lineNumber: m.lineNumber,
        movementType,
        classification,
        startPosition: sMm,
        endPosition: eMm,
        arcCenter: m.arcCenter
          ? [r4(m.arcCenter[0] * scaleToMm), r4(m.arcCenter[1] * scaleToMm), r4(m.arcCenter[2] * scaleToMm)]
          : null,
        arcRadiusMm: m.arcRadius !== null ? r4(m.arcRadius * scaleToMm) : null,
        plane: st.plane,
        sampledPoints,
        deltaAxisMm: [r4(dx), r4(dy), r4(dz)],
        distanceMm: r4(distanceMm),
        feedRate: st.feedRate,
        feedMode: st.feedMode,
        spindleRpm: st.spindleRpm,
        spindleState: st.spindleState,
        activeTool: st.activeTool,
        wcs: st.wcs,
        operationSegmentIndex: segIdx,
        estimatedDurationSec: r4(durSec),
      });
    }
  }

  flushSegment();

  const bboxMm: BoundingBox3D | null = Number.isFinite(minX)
    ? {
        min: [r4(minX), r4(minY), r4(minZ)],
        max: [r4(maxX), r4(maxY), r4(maxZ)],
        dimensions: [r4(maxX - minX), r4(maxY - minY), r4(maxZ - minZ)],
        center: [r4((minX + maxX) / 2), r4((minY + maxY) / 2), r4((minZ + maxZ) / 2)],
        units: 'mm',
      }
    : null;

  return {
    sourceUnits: parseResult.units,
    outputUnits: 'mm',
    calculationPrecision: 'IEEE-754 double; exact circular/helical arc length (R * deltaTheta)',
    totalDistanceMm: r4(totalDistanceMm),
    cuttingDistanceMm: r4(cuttingDistanceMm),
    rapidDistanceMm: r4(rapidDistanceMm),
    arcDistanceMm: r4(arcDistanceMm),
    axisDistanceMm: { x: r4(axisX), y: r4(axisY), z: r4(axisZ) },
    toolChangeCount,
    rapidMoveCount,
    cuttingMoveCount,
    arcMoveCount,
    minCoordsMm: bboxMm ? bboxMm.min : null,
    maxCoordsMm: bboxMm ? bboxMm.max : null,
    boundingBoxMm: bboxMm,
    estimatedCycleTimeSec: r4(cuttingTimeSec + nonCuttingTimeSec),
    cuttingTimeSec: r4(cuttingTimeSec),
    nonCuttingTimeSec: r4(nonCuttingTimeSec),
    movements,
    operationSegments,
  };
}
