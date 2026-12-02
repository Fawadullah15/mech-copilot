import { API_BASE_URL, authorizedFetch, getStoredAuthToken } from './authApi';

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) {
    throw new Error('Backend API endpoint unreachable (received HTML)');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((body as any).error || `${fallbackMsg} (HTTP ${res.status})`);
  }
  return body as T;
}

export interface BoundingBox3D {
  min: [number, number, number];
  max: [number, number, number];
  dimensions: [number, number, number];
  center: [number, number, number];
  units: string | null;
}

export interface ViewerMeshPayload {
  kind: 'mesh';
  units: string;
  positions: number[];
  normals?: number[];
  edgePositions?: number[];
  boundingBox: BoundingBox3D;
  components?: Array<{
    name: string;
    triangleStart: number;
    triangleCount: number;
  }>;
  faceTriangleRanges?: Array<{
    faceIndex: number;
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

export interface ToolpathMovementDTO {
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
}

export interface ViewerToolpathPayload {
  kind: 'toolpath_3d';
  units: string;
  rapidSegments: number[];
  cutSegments: number[];
  boundingBox: BoundingBox3D;
  tools: string[];
  movements?: ToolpathMovementDTO[];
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

export interface CadFormatDefinitionDTO {
  code: string;
  name: string;
  extensions: string[];
  category: string;
  supportStatus: string;
  description: string;
  conversionGuidance: string | null;
}

export interface ProjectCadFileDTO {
  id: string;
  projectId: string;
  originalFilename: string;
  fileType: string;
  formatCode: string | null;
  formatCategory: string | null;
  mimeType: string;
  fileSize: number;
  checksum: string;
  category: string;
  uploadedBy: string;
  processingStatus: string;
  conversionGuidance: string | null;
  isDuplicateOf: string | null;
  createdAt: string;
  hasViewerGeometry: boolean;
  units: string | null;
  unitsAssumed: boolean;
  measurementBasis: string | null;
  boundingBox: BoundingBox3D | null;
  geometrySummary: Record<string, any> | null;
  warnings: string[];
  latestJob: {
    id: string;
    status: string;
    progressPercent: number;
    errorDetails: string | null;
  } | null;
}

export interface FileProcessingDetailsDTO {
  file: ProjectCadFileDTO;
  jobs: Array<{
    id: string;
    processor: string;
    processingStage: string;
    status: string;
    progressPercent: number;
    attemptCount: number;
    maxAttempts: number;
    startedAt: string | null;
    completedAt: string | null;
    errorCode: string | null;
    errorDetails: string | null;
    createdAt: string;
  }>;
  result: {
    id: string;
    formatCode: string;
    supportStatus: string;
    processorName: string;
    processorVersion: string;
    measurementBasis: string;
    units: string | null;
    unitsAssumed: boolean;
    documentName: string | null;
    author: string | null;
    creationTimestamp: string | null;
    boundingBox: BoundingBox3D | null;
    extractedMetadata: Record<string, any>;
    geometryMetadata: Record<string, any>;
    assemblyHierarchy: Array<{ id: string; name: string; referenceName?: string | null; children: any[] }> | null;
    hasViewerGeometry: boolean;
    warnings: string[];
    provenance: { source: string; method: string; exactBrep: boolean };
  } | null;
}

export async function fetchSupportedCadFormatsApi(): Promise<CadFormatDefinitionDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/formats`);
  const data = await parseJsonOrThrow<{ formats: CadFormatDefinitionDTO[] }>(res, 'Failed to fetch CAD format registry');
  return data.formats || [];
}

export async function fetchProjectFilesApi(
  projectId: string,
  filters?: { formatCategory?: string; processingStatus?: string }
): Promise<ProjectCadFileDTO[]> {
  const qs = new URLSearchParams();
  if (filters?.formatCategory && filters.formatCategory !== 'All') qs.set('formatCategory', filters.formatCategory);
  if (filters?.processingStatus && filters.processingStatus !== 'All') qs.set('processingStatus', filters.processingStatus);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/files${query}`);
  const data = await parseJsonOrThrow<{ files: ProjectCadFileDTO[] }>(res, 'Failed to fetch project files');
  return data.files || [];
}

export async function uploadProjectFileApi(
  projectId: string,
  file: File,
  onProgress?: (percent: number) => void
): Promise<{ file: ProjectCadFileDTO; job: any; duplicateOfFileId: string | null }> {
  const url = `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/files/upload`;

  // Use XMLHttpRequest in browser to emit real upload byte progress
  if (typeof XMLHttpRequest !== 'undefined') {
    const buffer = await file.arrayBuffer();
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.withCredentials = true;
      const token = getStoredAuthToken();
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('x-file-name', encodeURIComponent(file.name));

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProgress) {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };
      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(parsed);
          } else {
            reject(new Error(parsed.error || `Upload failed (HTTP ${xhr.status})`));
          }
        } catch {
          reject(new Error(`Upload failed (HTTP ${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error during file upload'));
      xhr.send(buffer);
    });
  }

  const buffer = await file.arrayBuffer();
  const res = await authorizedFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-file-name': encodeURIComponent(file.name),
    },
    body: buffer,
  });
  return parseJsonOrThrow(res, 'Failed to upload engineering file');
}

export async function fetchFileDetailsApi(fileId: string): Promise<FileProcessingDetailsDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}`);
  return parseJsonOrThrow<FileProcessingDetailsDTO>(res, 'Failed to load file metadata');
}

export async function fetchFileStatusApi(fileId: string): Promise<{
  fileId: string;
  processingStatus: string;
  conversionGuidance: string | null;
  latestJob: { id: string; status: string; progressPercent: number; errorDetails: string | null } | null;
}> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/status`);
  return parseJsonOrThrow(res, 'Failed to load processing status');
}

export async function fetchFileViewerPayloadApi(fileId: string): Promise<{
  fileId: string;
  originalFilename: string;
  payload: ViewerPayload;
}> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/viewer`);
  return parseJsonOrThrow(res, 'Failed to load viewer geometry');
}

export async function retryFileProcessingApi(fileId: string): Promise<any> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/retry`, {
    method: 'POST',
  });
  return parseJsonOrThrow(res, 'Failed to retry processing job');
}

export async function deleteProjectFileApi(fileId: string): Promise<void> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow(res, 'Failed to remove file');
}

export async function downloadProjectFileApi(fileId: string, filename: string): Promise<void> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/download`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any).error || `Download failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
}

export interface RecognizedFeatureDTO {
  id: string;
  featureType: string;
  position: [number, number, number] | null;
  orientation: [number, number, number] | null;
  dimensions: Record<string, any>;
  depthMm: number | null;
  diameterMm: number | null;
  radiusMm: number | null;
  confidence: number;
  recognitionMethod: string;
  supportingFaceIndices: number[];
  uncertainReason: string | null;
}

export interface GeometryAnalysisDTO {
  id: string;
  fileId: string;
  projectId: string;
  sourceFileChecksum: string;
  analysisVersion: number;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  kernelName: string;
  kernelVersion: string | null;
  measurementBasis: 'brep_exact' | 'mesh_approximation' | 'drawing_vector' | string;
  sourceUnits: string | null;
  unitsAssumed: boolean;
  isValidBrep: boolean | null;
  summary: {
    solidCount?: number | null;
    shellCount?: number | null;
    closedShellCount?: number | null;
    faceCount?: number | null;
    edgeCount?: number | null;
    vertexCount?: number | null;
    volumeMm3?: number | null;
    surfaceAreaMm2?: number | null;
    centerOfMass?: [number, number, number] | null;
    boundingBox?: BoundingBox3D | null;
    principalAxes?: any;
    surfaceTypeCounts?: Record<string, number>;
    [key: string]: any;
  };
  wallThickness: {
    measuredBy: string;
    sampleCount: number;
    minMm: number | null;
    medianMm: number | null;
    maxMm: number | null;
    thinWallLocations: Array<{
      thicknessMm: number;
      point: [number, number, number];
      faceIndex: number;
    }>;
  } | null;
  geometricRisks: Array<{
    riskType?: string;
    code?: string;
    severity: string;
    title?: string;
    measuredValue?: number | null;
    unit?: string | null;
    location?: [number, number, number] | null;
    affectedFaceIndices?: number[];
    faceIndices?: number[];
    explanation: string;
  }>;
  warnings: string[];
  errorDetails: string | null;
  hasViewerGeometry?: boolean;
  features: RecognizedFeatureDTO[];
  createdBy: string;
  createdAt: string;
  completedAt: string | null;
}

export interface DfmFindingDTO {
  id: string;
  category: 'turning' | 'milling' | 'machine' | 'tooling' | 'wall_thickness' | 'geometry' | 'material' | 'general';
  severity: 'PASS' | 'WARNING' | 'FAIL' | 'INSUFFICIENT_DATA';
  title: string;
  measuredValue: number | null;
  unit: string | null;
  location: [number, number, number] | null;
  affectedFaces: number[];
  affectedFeatureIds: string[];
  calculationMethod: string;
  traceableSource: string;
  explanation: string;
  recommendation: string | null;
}

export interface DfmInspectionDTO {
  id: string;
  analysisId: string;
  fileId: string;
  projectId: string;
  materialId: string | null;
  machineId: string | null;
  targetProcess: 'auto' | '2_axis_turning' | '3_axis_milling' | 'turning_and_milling';
  overallOutcome: string;
  resourceVersions: {
    materialName?: string | null;
    machineName?: string | null;
    [key: string]: any;
  };
  turningSuitability: {
    status: string;
    rotationalSymmetryDetected: boolean;
    coaxialFeatureCount?: number;
    nonRotationalFeatureCount?: number;
    workholdingRecommendation?: string;
    [key: string]: any;
  };
  millingSuitability: {
    suitable: boolean;
    estimatedSetups?: number;
    accessDirections?: string[];
    notes?: string[];
  };
  machineCompatibility: {
    compatible: boolean | null;
    travelCheck?: string;
    rpmCheck?: string;
    powerCheck?: string;
    [key: string]: any;
  };
  toolAccessibility: Record<string, any>;
  report: {
    fileName?: string;
    formatCode?: string;
    measurementBasis?: string;
    volumeMm3?: number | null;
    surfaceAreaMm2?: number | null;
    minWallThicknessMm?: number | null;
    recognizedFeaturesCount?: number;
    [key: string]: any;
  };
  findings: DfmFindingDTO[];
  createdBy: string;
  createdAt: string;
}

export async function startGeometryAnalysisApi(
  fileId: string,
  options?: { wait?: boolean; timeoutMs?: number }
): Promise<GeometryAnalysisDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/geometry-analysis`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options || { wait: true }),
  });
  const data = await parseJsonOrThrow<{ analysis: GeometryAnalysisDTO }>(res, 'Failed to run geometry analysis');
  return data.analysis;
}

export async function fetchGeometryAnalysesApi(fileId: string): Promise<{
  latestAnalysis: GeometryAnalysisDTO | null;
  analyses: GeometryAnalysisDTO[];
}> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/geometry-analysis`);
  return parseJsonOrThrow(res, 'Failed to fetch geometry analyses');
}

export async function cancelGeometryAnalysisApi(analysisId: string): Promise<GeometryAnalysisDTO> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/files/geometry-analysis/${encodeURIComponent(analysisId)}/cancel`,
    { method: 'POST' }
  );
  const data = await parseJsonOrThrow<{ analysis: GeometryAnalysisDTO }>(res, 'Failed to cancel geometry analysis');
  return data.analysis;
}

export async function runDfmInspectionApi(
  fileId: string,
  payload: {
    analysisId?: string;
    materialId?: string | null;
    machineId?: string | null;
    targetProcess?: 'auto' | '2_axis_turning' | '3_axis_milling' | 'turning_and_milling';
  }
): Promise<DfmInspectionDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/dfm-inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ inspection: DfmInspectionDTO }>(res, 'Failed to run DFM inspection');
  return data.inspection;
}

export async function fetchDfmInspectionsApi(fileId: string): Promise<{
  latestInspection: DfmInspectionDTO | null;
  inspections: DfmInspectionDTO[];
}> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/dfm-inspections`);
  return parseJsonOrThrow(res, 'Failed to fetch DFM inspections');
}

export async function compareDfmInspectionsApi(baseId: string, compareId: string): Promise<{
  baseInspection: { id: string; createdAt: string; overallOutcome: string; targetProcess: string };
  compareInspection: { id: string; createdAt: string; overallOutcome: string; targetProcess: string };
  deltas: {
    failCountDelta: number;
    warningCountDelta: number;
    passCountDelta: number;
    featureCountDelta: number;
  };
}> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/files/dfm-inspections/compare?baseId=${encodeURIComponent(baseId)}&compareId=${encodeURIComponent(compareId)}`
  );
  return parseJsonOrThrow(res, 'Failed to compare DFM inspections');
}

export async function exportDfmInspectionApi(inspectionId: string, format: 'json' | 'md'): Promise<void> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/files/dfm-inspections/${encodeURIComponent(inspectionId)}/export?format=${format}`
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any).error || `Export failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = `dfm-report-${inspectionId}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
}

export interface CamInspectionFindingDTO {
  id: string;
  category: string;
  severity: 'PASS' | 'WARNING' | 'FAIL' | 'INSUFFICIENT_DATA';
  title: string;
  lineNumber: number | null;
  affectedMovementId: string | null;
  measuredValue: string | null;
  limitValue: string | null;
  unit: string | null;
  limitSource: string;
  calculationMethod: string;
  confidence: string;
  explanation: string;
  recommendation: string | null;
}

export interface CamInspectionDTO {
  id: string;
  fileId: string;
  projectId: string;
  sourceFileChecksum: string;
  parserVersion: string;
  dialect: string;
  machineId: string | null;
  materialId: string | null;
  cadFileId: string | null;
  overallStatus: string;
  parseSummary: Record<string, any>;
  toolpathSummary: Record<string, any>;
  machineCompatibility: Record<string, any>;
  cuttingPhysics: Record<string, any>;
  stockSimulation: Record<string, any>;
  report: Record<string, any>;
  findings: CamInspectionFindingDTO[];
  createdBy: string;
  createdAt: string;
}

export async function fetchParsedGcodeApi(fileId: string): Promise<{
  fileId: string;
  originalFilename: string;
  parseResult: any;
  toolpath: any;
}> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/gcode/parsed`);
  return parseJsonOrThrow(res, 'Failed to fetch parsed G-code');
}

export async function runCamInspectionApi(
  fileId: string,
  payload: {
    machineId?: string | null;
    materialId?: string | null;
    cadFileId?: string | null;
    operationType?: 'auto' | '3_axis_milling' | '2_axis_turning' | 'drilling';
    toolDiameterMm?: number | null;
    fluteCount?: number | null;
    axialDepthMm?: number | null;
    radialWidthMm?: number | null;
  }
): Promise<CamInspectionDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/cam-inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ inspection: CamInspectionDTO }>(res, 'Failed to run CAM inspection');
  return data.inspection;
}

export async function fetchCamInspectionsApi(fileId: string): Promise<{
  latestInspection: CamInspectionDTO | null;
  inspections: CamInspectionDTO[];
}> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/cam-inspections`);
  return parseJsonOrThrow(res, 'Failed to fetch CAM inspections');
}

export async function exportCamInspectionApi(inspectionId: string, format: 'json' | 'md'): Promise<void> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/files/cam-inspections/${encodeURIComponent(inspectionId)}/export?format=${format}`
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any).error || `Export failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = `cam-report-${inspectionId}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
}


export async function fetchFileKinematicsApi(fileId: string): Promise<{
  fileId: string;
  configs: Array<{
    id: string;
    name: string;
    cadFileId: string;
    sourceRevisionHash: string | null;
    revisionNumber: number;
    status: 'VALID' | 'NEEDS_REVIEW';
    joints: any[];
    drivers: any[];
    notes: string | null;
    updatedAt: string;
  }>;
}> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/kinematics`);
  return parseJsonOrThrow(res, 'Failed to load assembly kinematics');
}

export async function saveFileKinematicsApi(
  fileId: string,
  payload: { id?: string; name: string; joints: any[]; drivers: any[]; notes?: string }
): Promise<{ config: any }> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/${encodeURIComponent(fileId)}/kinematics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow(res, 'Failed to save assembly kinematics');
}

export async function deleteFileKinematicsApi(configId: string): Promise<void> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/files/kinematics/${encodeURIComponent(configId)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow(res, 'Failed to delete assembly kinematics');
}
