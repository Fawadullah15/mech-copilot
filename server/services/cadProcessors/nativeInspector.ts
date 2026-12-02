import type { CadFormatDefinition } from '../cadFormatRegistry.js';
import type { CadProcessingOutput } from './types.js';

export function inspectNativeCadContainer(
  buffer: Buffer,
  format: CadFormatDefinition,
  originalFilename: string
): CadProcessingOutput {
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  const isOle2 =
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0;

  const containerType = isZip ? 'ZIP Archive' : isOle2 ? 'OLE2 Compound Document' : 'Unknown Binary';
  const guidance =
    format.conversionGuidance ||
    'Export neutral STEP AP214/AP242 (.step) for 3D geometry or AutoCAD DXF (.dxf) for 2D drawings.';

  return {
    formatCode: format.code,
    supportStatus: 'REQUIRES_CONVERSION',
    processorName: 'native_container_inspector',
    processorVersion: '1.0.0',
    measurementBasis: 'container_metadata',
    units: null,
    unitsAssumed: false,
    documentName: originalFilename,
    author: null,
    creationTimestamp: null,
    boundingBox: null,
    extractedMetadata: {
      containerType,
      fileSizeBytes: buffer.length,
      proprietaryFormat: format.name,
      conversionGuidance: guidance,
    },
    geometryMetadata: {
      solidCount: null,
      faceCount: null,
      volume: null,
      surfaceArea: null,
      exactBrepEvaluated: false,
    },
    assemblyHierarchy: null,
    viewerPayload: null,
    warnings: [
      `${format.name} is a proprietary native CAD format. Quantum MechAI does not bypass vendor licensing or decompile proprietary B-rep streams. ${guidance}`,
    ],
    provenance: {
      source: 'native_container_inspector',
      method: 'Container binary signature & safe header inspection',
      exactBrep: false,
    },
  };
}
