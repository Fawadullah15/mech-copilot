import type { FormatSupportStatus } from '../cadFormatRegistry.js';

export interface BoundingBox3D {
  min: [number, number, number];
  max: [number, number, number];
  dimensions: [number, number, number];
  center: [number, number, number];
  units: string | null;
}

export interface AssemblyNode {
  id: string;
  name: string;
  referenceName?: string | null;
  transformMatrix?: number[] | null;
  children: AssemblyNode[];
}

export interface ViewerMeshPayload {
  kind: 'mesh';
  units: string;
  /** Flat XYZ vertex positions [x0,y0,z0, x1,y1,z1, ...] */
  positions: number[];
  /** Optional flat XYZ vertex normals */
  normals?: number[];
  /** Optional 3D wireframe edge segments [x0,y0,z0, x1,y1,z1, ...] */
  edgePositions?: number[];
  boundingBox: BoundingBox3D;
  faceTriangleRanges?: Array<{
    faceIndex: number;
    surfaceType: string;
    triangleStart: number;
    triangleCount: number;
    centroid: [number, number, number];
  }>;
  components?: Array<{
    name: string;
    triangleStart: number;
    triangleCount: number;
  }>;
}

export interface DxfEntityItem {
  type: 'LINE' | 'CIRCLE' | 'ARC' | 'LWPOLYLINE' | 'POLYLINE' | 'SPLINE' | 'TEXT' | 'MTEXT' | 'DIMENSION' | 'INSERT';
  layer: string;
  colorIndex?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  cx?: number;
  cy?: number;
  r?: number;
  startAngle?: number;
  endAngle?: number;
  points?: Array<[number, number]>;
  closed?: boolean;
  text?: string;
  height?: number;
  blockName?: string;
}

export interface ViewerDxfPayload {
  kind: 'dxf_2d';
  units: string | null;
  acadVersion: string | null;
  layers: Array<{
    name: string;
    colorIndex: number;
    visible: boolean;
    frozen: boolean;
  }>;
  entities: DxfEntityItem[];
  unsupportedEntityCounts: Record<string, number>;
  extents: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
}

export interface ViewerToolpathPayload {
  kind: 'toolpath_3d';
  units: string;
  /** Flat [x0,y0,z0, x1,y1,z1] for rapid G00 moves */
  rapidSegments: number[];
  /** Flat [x0,y0,z0, x1,y1,z1] for cutting G01/G02/G03 moves */
  cutSegments: number[];
  boundingBox: BoundingBox3D;
  tools: string[];
  /** Optional rich per-movement records for playback, tool/operation filtering & line linking */
  movements?: Array<{
    id: string;
    index: number;
    lineNumber: number;
    movementType: string;
    classification: 'cutting' | 'non_cutting';
    startPosition: [number, number, number];
    endPosition: [number, number, number];
    sampledPoints: number[];
    feedRate: number | null;
    spindleRpm: number | null;
    activeTool: string | null;
    wcs: string;
    operationSegmentIndex: number;
    distanceMm: number;
  }>;
  operationSegments?: Array<{
    segmentIndex: number;
    tool: string | null;
    wcs: string;
    startLine: number;
    endLine: number;
    movementCount: number;
  }>;
}

export type ViewerPayload = ViewerMeshPayload | ViewerDxfPayload | ViewerToolpathPayload;

export type MeasurementBasis =
  | 'brep_exact'
  | 'mesh_approximation'
  | 'drawing_vector'
  | 'toolpath_modal'
  | 'container_metadata'
  | 'none';

export interface CadProcessingOutput {
  formatCode: string;
  supportStatus: FormatSupportStatus;
  processorName: string;
  processorVersion: string;
  measurementBasis: MeasurementBasis;
  units: string | null;
  unitsAssumed: boolean;
  documentName: string | null;
  author: string | null;
  creationTimestamp: string | null;
  boundingBox: BoundingBox3D | null;
  extractedMetadata: Record<string, any>;
  geometryMetadata: Record<string, any>;
  assemblyHierarchy: AssemblyNode[] | null;
  viewerPayload: ViewerPayload | null;
  warnings: string[];
  provenance: {
    source: string;
    method: string;
    exactBrep: boolean;
    notes?: string;
  };
}
