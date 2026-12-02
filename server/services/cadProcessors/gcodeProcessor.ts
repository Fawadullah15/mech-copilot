import type { CadProcessingOutput, ViewerToolpathPayload } from './types.js';
import { parseGcodeProgram } from '../cam/gcodeParser.js';
import { buildToolpathGeometry } from '../cam/toolpathGeometryEngine.js';

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function processGcodeBuffer(buffer: Buffer, originalFilename: string): CadProcessingOutput {
  const text = buffer.toString('utf8');
  const parsed = parseGcodeProgram(text);
  const geom = buildToolpathGeometry(parsed);

  const rapidSegments: number[] = [];
  const cutSegments: number[] = [];
  const rpms: number[] = [];
  const feeds: number[] = [];

  for (const mv of geom.movements) {
    if (mv.spindleRpm !== null) rpms.push(mv.spindleRpm);
    if (mv.feedRate !== null) feeds.push(mv.feedRate);

    if (mv.sampledPoints.length >= 6) {
      const target = mv.classification === 'cutting' ? cutSegments : rapidSegments;
      for (let i = 0; i + 5 < mv.sampledPoints.length; i += 3) {
        target.push(
          mv.sampledPoints[i],
          mv.sampledPoints[i + 1],
          mv.sampledPoints[i + 2],
          mv.sampledPoints[i + 3],
          mv.sampledPoints[i + 4],
          mv.sampledPoints[i + 5]
        );
      }
    }
  }

  const viewerPayload: ViewerToolpathPayload | null = geom.boundingBoxMm
    ? {
        kind: 'toolpath_3d',
        units: parsed.units,
        rapidSegments,
        cutSegments,
        boundingBox: geom.boundingBoxMm,
        tools: parsed.toolsDetected,
        movements: geom.movements.map((mv) => ({
          id: mv.id,
          index: mv.index,
          lineNumber: mv.lineNumber,
          movementType: mv.movementType,
          classification: mv.classification,
          startPosition: mv.startPosition,
          endPosition: mv.endPosition,
          sampledPoints: mv.sampledPoints,
          feedRate: mv.feedRate,
          spindleRpm: mv.spindleRpm,
          activeTool: mv.activeTool,
          wcs: mv.wcs,
          operationSegmentIndex: mv.operationSegmentIndex,
          distanceMm: mv.distanceMm,
        })),
        operationSegments: geom.operationSegments.map((s) => ({
          segmentIndex: s.segmentIndex,
          tool: s.tool,
          wcs: s.wcs,
          startLine: s.startLine,
          endLine: s.endLine,
          movementCount: s.movementCount,
        })),
      }
    : null;

  return {
    formatCode: 'GCODE',
    supportStatus: 'SUPPORTED',
    processorName: 'gcode_processor',
    processorVersion: parsed.parserVersion,
    measurementBasis: 'toolpath_modal',
    units: parsed.units,
    unitsAssumed: parsed.unitsAssumed,
    documentName: originalFilename,
    author: null,
    creationTimestamp: null,
    boundingBox: geom.boundingBoxMm,
    extractedMetadata: {
      programLines: parsed.nonEmptyProgramLines,
      tools: parsed.toolsDetected,
      wcsUsed: parsed.wcsUsed,
      dialect: parsed.dialect,
      spindleRpmMin: rpms.length > 0 ? Math.min(...rpms) : null,
      spindleRpmMax: rpms.length > 0 ? Math.max(...rpms) : null,
      feedRateMin: feeds.length > 0 ? Math.min(...feeds) : null,
      feedRateMax: feeds.length > 0 ? Math.max(...feeds) : null,
    },
    geometryMetadata: {
      rapidDistance: round4(geom.rapidDistanceMm),
      cuttingDistance: round4(geom.cuttingDistanceMm),
      arcDistance: round4(geom.arcDistanceMm),
      totalDistance: round4(geom.totalDistanceMm),
      rapidSegmentCount: rapidSegments.length / 6,
      cutSegmentCount: cutSegments.length / 6,
      estimatedCycleTimeSec: geom.estimatedCycleTimeSec,
      distanceUnit: 'mm',
    },
    assemblyHierarchy: null,
    viewerPayload,
    warnings: parsed.warnings.map((w) => `Line ${w.lineNumber}: ${w.message}`),
    provenance: {
      source: 'gcode_processor',
      method: 'RS-274NGC / ISO G-code modal parser & exact arc geometry engine',
      exactBrep: false,
    },
  };
}
