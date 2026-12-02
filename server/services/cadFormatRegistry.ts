import path from 'node:path';

export type FormatSupportStatus =
  | 'SUPPORTED'
  | 'PARTIALLY_SUPPORTED'
  | 'METADATA_ONLY'
  | 'REQUIRES_CONVERSION'
  | 'UNSUPPORTED'
  | 'INVALID';

export type FormatCategory =
  | 'cad_part'
  | 'cad_assembly'
  | 'drawing'
  | 'mesh'
  | 'cam_gcode'
  | 'native_cad'
  | 'document';

export type ProcessorKey =
  | 'step_processor'
  | 'iges_processor'
  | 'stl_processor'
  | 'obj_processor'
  | 'dxf_processor'
  | 'gcode_processor'
  | 'native_container_inspector'
  | 'none';

export interface CadFormatDefinition {
  code: string;
  name: string;
  extensions: string[];
  category: FormatCategory;
  storageCategory: 'cad' | 'drawings' | 'analysis' | 'attachments';
  supportStatus: FormatSupportStatus;
  processor: ProcessorKey;
  mimeTypes: string[];
  description: string;
  conversionGuidance: string | null;
}

export const CAD_FORMAT_REGISTRY: CadFormatDefinition[] = [
  {
    code: 'STEP',
    name: 'STEP Neutral CAD (ISO-10303-21)',
    extensions: ['.step', '.stp'],
    category: 'cad_part',
    storageCategory: 'cad',
    supportStatus: 'SUPPORTED',
    processor: 'step_processor',
    mimeTypes: ['application/step', 'model/step', 'text/plain'],
    description: 'ISO 10303-21 AP203/AP214/AP242 neutral B-rep CAD parts & assemblies.',
    conversionGuidance: null,
  },
  {
    code: 'IGES',
    name: 'IGES Neutral CAD',
    extensions: ['.iges', '.igs'],
    category: 'cad_part',
    storageCategory: 'cad',
    supportStatus: 'PARTIALLY_SUPPORTED',
    processor: 'iges_processor',
    mimeTypes: ['model/iges', 'application/iges', 'text/plain'],
    description: 'IGES 5.x 80-column neutral CAD geometry (curves, trimmed surfaces, metadata).',
    conversionGuidance: 'For exact closed B-rep solid volumes, export STEP AP214/AP242 from your CAD system.',
  },
  {
    code: 'STL',
    name: 'STL 3D Mesh (ASCII / Binary)',
    extensions: ['.stl'],
    category: 'mesh',
    storageCategory: 'cad',
    supportStatus: 'SUPPORTED',
    processor: 'stl_processor',
    mimeTypes: ['model/stl', 'application/sla', 'application/octet-stream'],
    description: 'Triangulated 3D surface mesh with exact triangle, area, volume, and watertightness metrics.',
    conversionGuidance: null,
  },
  {
    code: 'OBJ',
    name: 'Wavefront OBJ 3D Mesh',
    extensions: ['.obj'],
    category: 'mesh',
    storageCategory: 'cad',
    supportStatus: 'SUPPORTED',
    processor: 'obj_processor',
    mimeTypes: ['model/obj', 'text/plain'],
    description: 'Wavefront OBJ mesh with vertex/group/object hierarchy and triangulated viewer geometry.',
    conversionGuidance: null,
  },
  {
    code: 'DXF',
    name: 'AutoCAD DXF 2D Engineering Drawing',
    extensions: ['.dxf'],
    category: 'drawing',
    storageCategory: 'drawings',
    supportStatus: 'SUPPORTED',
    processor: 'dxf_processor',
    mimeTypes: ['application/dxf', 'image/vnd.dxf', 'text/plain'],
    description: '2D CAD drawing with layers, blocks, lines, arcs, circles, polylines, splines, text, and dimensions.',
    conversionGuidance: null,
  },
  {
    code: 'GCODE',
    name: 'CNC G-Code Toolpath',
    extensions: ['.nc', '.tap', '.gcode', '.cnc'],
    category: 'cam_gcode',
    storageCategory: 'cad',
    supportStatus: 'SUPPORTED',
    processor: 'gcode_processor',
    mimeTypes: ['text/x-gcode', 'text/plain'],
    description: 'RS-274NGC / ISO CNC machining toolpaths with modal units, rapid/cut distances, tools, and 3D preview.',
    conversionGuidance: null,
  },
  {
    code: 'SOLIDWORKS_PART',
    name: 'SolidWorks Part (.sldprt)',
    extensions: ['.sldprt'],
    category: 'native_cad',
    storageCategory: 'cad',
    supportStatus: 'REQUIRES_CONVERSION',
    processor: 'native_container_inspector',
    mimeTypes: ['application/octet-stream', 'application/x-ole-storage'],
    description: 'Proprietary SolidWorks OLE2 part file.',
    conversionGuidance: 'Export as STEP AP214/AP242 (.step) or STL/DXF from SolidWorks for full geometry inspection.',
  },
  {
    code: 'SOLIDWORKS_ASM',
    name: 'SolidWorks Assembly (.sldasm)',
    extensions: ['.sldasm'],
    category: 'cad_assembly',
    storageCategory: 'cad',
    supportStatus: 'REQUIRES_CONVERSION',
    processor: 'native_container_inspector',
    mimeTypes: ['application/octet-stream', 'application/x-ole-storage'],
    description: 'Proprietary SolidWorks OLE2 assembly file.',
    conversionGuidance: 'Export as STEP AP214/AP242 (.step) with assembly structure preserved.',
  },
  {
    code: 'SOLIDWORKS_DRW',
    name: 'SolidWorks Drawing (.slddrw)',
    extensions: ['.slddrw'],
    category: 'drawing',
    storageCategory: 'drawings',
    supportStatus: 'REQUIRES_CONVERSION',
    processor: 'native_container_inspector',
    mimeTypes: ['application/octet-stream', 'application/x-ole-storage'],
    description: 'Proprietary SolidWorks OLE2 2D drawing file.',
    conversionGuidance: 'Export as AutoCAD DXF (.dxf) or PDF from SolidWorks.',
  },
  {
    code: 'INVENTOR_PART',
    name: 'Autodesk Inventor Part (.ipt)',
    extensions: ['.ipt'],
    category: 'native_cad',
    storageCategory: 'cad',
    supportStatus: 'REQUIRES_CONVERSION',
    processor: 'native_container_inspector',
    mimeTypes: ['application/octet-stream', 'application/x-ole-storage'],
    description: 'Proprietary Autodesk Inventor OLE2 part file.',
    conversionGuidance: 'Export as STEP AP214/AP242 (.step) from Autodesk Inventor.',
  },
  {
    code: 'INVENTOR_ASM',
    name: 'Autodesk Inventor Assembly (.iam)',
    extensions: ['.iam'],
    category: 'cad_assembly',
    storageCategory: 'cad',
    supportStatus: 'REQUIRES_CONVERSION',
    processor: 'native_container_inspector',
    mimeTypes: ['application/octet-stream', 'application/x-ole-storage'],
    description: 'Proprietary Autodesk Inventor OLE2 assembly file.',
    conversionGuidance: 'Export as STEP AP214/AP242 (.step) from Autodesk Inventor.',
  },
  {
    code: 'INVENTOR_DRW',
    name: 'Autodesk Inventor Drawing (.idw)',
    extensions: ['.idw'],
    category: 'drawing',
    storageCategory: 'drawings',
    supportStatus: 'REQUIRES_CONVERSION',
    processor: 'native_container_inspector',
    mimeTypes: ['application/octet-stream', 'application/x-ole-storage'],
    description: 'Proprietary Autodesk Inventor OLE2 drawing file.',
    conversionGuidance: 'Export as AutoCAD DXF (.dxf) from Autodesk Inventor.',
  },
  {
    code: 'FUSION_360',
    name: 'Autodesk Fusion 360 Archive (.f3d)',
    extensions: ['.f3d'],
    category: 'native_cad',
    storageCategory: 'cad',
    supportStatus: 'REQUIRES_CONVERSION',
    processor: 'native_container_inspector',
    mimeTypes: ['application/zip', 'application/octet-stream'],
    description: 'Autodesk Fusion 360 archive container.',
    conversionGuidance: 'Export as STEP (.step) for B-rep geometry or DXF (.dxf) for 2D sketches/drawings.',
  },
];

export interface FormatDetectionResult {
  valid: boolean;
  extension: string;
  format: CadFormatDefinition | null;
  supportStatus: FormatSupportStatus;
  signatureVerified: boolean;
  detectedNote: string;
  error?: string;
}

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export function lookupFormatByExtension(filename: string): CadFormatDefinition | null {
  const ext = path.extname(filename).toLowerCase();
  if (!ext) return null;
  return CAD_FORMAT_REGISTRY.find((f) => f.extensions.includes(ext)) || null;
}

/**
 * Inspects both file extension and actual binary/text content signature to detect format,
 * verify container/header validity, and reject spoofed or corrupted files.
 */
export function detectEngineeringFormat(filename: string, buffer: Buffer): FormatDetectionResult {
  const ext = path.extname(filename).toLowerCase();
  const format = lookupFormatByExtension(filename);

  if (!format) {
    return {
      valid: false,
      extension: ext,
      format: null,
      supportStatus: 'UNSUPPORTED',
      signatureVerified: false,
      detectedNote: `Extension "${ext || '(none)'}" is not a registered CAD/CAM interchange or native format.`,
      error: `Unsupported CAD/CAM format "${ext || '(none)'}"`,
    };
  }

  const headUtf8 = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8');
  const headTrim = headUtf8.trimStart();

  // Reject executable or script masquerading inside text CAD files
  if (buffer.subarray(0, 2).toString('ascii') === 'MZ' || buffer.subarray(0, 4).toString('ascii') === '\x7fELF') {
    return {
      valid: false,
      extension: ext,
      format,
      supportStatus: 'INVALID',
      signatureVerified: false,
      detectedNote: 'Executable binary signature detected inside CAD upload.',
      error: 'Invalid CAD file: executable binary signature rejected',
    };
  }

  if (format.code === 'STEP') {
    if (!headTrim.toUpperCase().includes('ISO-10303-21')) {
      return {
        valid: false,
        extension: ext,
        format,
        supportStatus: 'INVALID',
        signatureVerified: false,
        detectedNote: 'Missing ISO-10303-21 STEP header.',
        error: 'Invalid STEP file: missing ISO-10303-21 header',
      };
    }
    return {
      valid: true,
      extension: ext,
      format,
      supportStatus: format.supportStatus,
      signatureVerified: true,
      detectedNote: 'Verified ISO-10303-21 STEP ASCII exchange structure.',
    };
  }

  if (format.code === 'IGES') {
    const firstLines = headUtf8.split(/\r?\n/).filter((l) => l.length >= 73);
    const hasIgesMarkers = firstLines.some((l) => {
      const flag = l[72];
      return flag === 'S' || flag === 'G' || flag === 'D' || flag === 'P';
    });
    if (!hasIgesMarkers) {
      return {
        valid: false,
        extension: ext,
        format,
        supportStatus: 'INVALID',
        signatureVerified: false,
        detectedNote: 'Missing 80-column IGES Start/Global section markers (col 73 S/G/D/P).',
        error: 'Invalid IGES file: missing 80-column IGES section markers',
      };
    }
    return {
      valid: true,
      extension: ext,
      format,
      supportStatus: format.supportStatus,
      signatureVerified: true,
      detectedNote: 'Verified IGES 80-column section structure.',
    };
  }

  if (format.code === 'STL') {
    const lowerHead = headTrim.toLowerCase();
    const looksAscii = lowerHead.startsWith('solid ') && headUtf8.toLowerCase().includes('facet');
    if (looksAscii) {
      return {
        valid: true,
        extension: ext,
        format,
        supportStatus: format.supportStatus,
        signatureVerified: true,
        detectedNote: 'Verified ASCII STL mesh.',
      };
    }
    if (buffer.length >= 84) {
      const triCount = buffer.readUInt32LE(80);
      const expectedBytes = 84 + triCount * 50;
      if (triCount > 0 && buffer.length === expectedBytes) {
        return {
          valid: true,
          extension: ext,
          format,
          supportStatus: format.supportStatus,
          signatureVerified: true,
          detectedNote: `Verified binary STL (${triCount} triangles, ${expectedBytes} bytes).`,
        };
      }
    }
    return {
      valid: false,
      extension: ext,
      format,
      supportStatus: 'INVALID',
      signatureVerified: false,
      detectedNote: 'STL file failed both ASCII facet validation and binary 84+50*N byte-length verification.',
      error: 'Invalid or corrupted STL file',
    };
  }

  if (format.code === 'OBJ') {
    const fullText = buffer.subarray(0, Math.min(buffer.length, 65536)).toString('utf8');
    const hasVertex = /^\s*v\s+[-+\d.eE]+\s+[-+\d.eE]+\s+[-+\d.eE]+/m.test(fullText);
    if (!hasVertex) {
      return {
        valid: false,
        extension: ext,
        format,
        supportStatus: 'INVALID',
        signatureVerified: false,
        detectedNote: 'OBJ file contains no valid vertex ("v x y z") records.',
        error: 'Invalid OBJ file: no vertex records found',
      };
    }
    return {
      valid: true,
      extension: ext,
      format,
      supportStatus: format.supportStatus,
      signatureVerified: true,
      detectedNote: 'Verified Wavefront OBJ ASCII mesh.',
    };
  }

  if (format.code === 'DXF') {
    const hasSection = /\bSECTION\b/i.test(headUtf8) && /\bEOF\b/i.test(buffer.toString('utf8'));
    if (!hasSection) {
      return {
        valid: false,
        extension: ext,
        format,
        supportStatus: 'INVALID',
        signatureVerified: false,
        detectedNote: 'DXF file missing SECTION / EOF structure.',
        error: 'Invalid DXF file: missing SECTION or EOF marker',
      };
    }
    return {
      valid: true,
      extension: ext,
      format,
      supportStatus: format.supportStatus,
      signatureVerified: true,
      detectedNote: 'Verified AutoCAD DXF ASCII structure.',
    };
  }

  if (format.code === 'GCODE') {
    const sample = buffer.subarray(0, Math.min(buffer.length, 32768)).toString('utf8');
    const hasGcodeTokens = /(^|\s)[GM][0-9]{1,3}(\s|$)/im.test(sample);
    if (!hasGcodeTokens) {
      return {
        valid: false,
        extension: ext,
        format,
        supportStatus: 'INVALID',
        signatureVerified: false,
        detectedNote: 'No valid G/M CNC commands detected.',
        error: 'Invalid G-code file: no G/M modal commands detected',
      };
    }
    return {
      valid: true,
      extension: ext,
      format,
      supportStatus: format.supportStatus,
      signatureVerified: true,
      detectedNote: 'Verified CNC G-code command stream.',
    };
  }

  if (format.code === 'FUSION_360') {
    const isZip = buffer.length >= 4 && buffer.subarray(0, 4).equals(ZIP_MAGIC);
    return {
      valid: isZip,
      extension: ext,
      format,
      supportStatus: isZip ? 'REQUIRES_CONVERSION' : 'INVALID',
      signatureVerified: isZip,
      detectedNote: isZip
        ? 'Verified Fusion 360 ZIP archive container. Requires neutral STEP/DXF export.'
        : 'Corrupted .f3d file: missing ZIP signature.',
      ...(isZip ? {} : { error: 'Invalid .f3d file: missing ZIP container signature' }),
    };
  }

  // SolidWorks & Inventor OLE2 containers
  const isOle2 = buffer.length >= 8 && buffer.subarray(0, 8).equals(OLE2_MAGIC);
  return {
    valid: isOle2,
    extension: ext,
    format,
    supportStatus: isOle2 ? 'REQUIRES_CONVERSION' : 'INVALID',
    signatureVerified: isOle2,
    detectedNote: isOle2
      ? `Verified OLE2 native CAD container (${format.name}). Requires STEP/DXF conversion.`
      : `Invalid ${format.name}: missing OLE2 compound document signature.`,
    ...(isOle2 ? {} : { error: `Invalid ${format.name}: missing OLE2 container signature` }),
  };
}
