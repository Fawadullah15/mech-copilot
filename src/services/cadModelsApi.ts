import { authorizedFetch, API_BASE_URL } from './authApi';
import type { ViewerMeshPayload } from './cadFilesApi';

export type GeometryDimensionProvenance =
  | 'USER_PROVIDED'
  | 'IMPORTED'
  | 'CONFIRMED_ASSUMPTION'
  | 'ENGINEERING_SELECTED';

export interface ShaftSectionSpecification {
  sectionId?: string;
  role?: 'bearing_seat' | 'main_body' | 'gear_seat' | 'journal' | 'overhang';
  diameterMm: number;
  lengthMm: number;
  provenance: GeometryDimensionProvenance;
  tolerance?: {
    nominalMm: number;
    designation: string;
    upperDeviationMm: number;
    lowerDeviationMm: number;
    maxDiameterMm: number;
    minDiameterMm: number;
    standard: string;
    fitBasis?: string;
  };
  bearingRef?: {
    bearingId: string;
    designation: string;
    boreMm: number;
    widthMm: number;
    standard: string;
  };
}

export interface ShaftGeometrySpecification {
  schemaVersion?: number;
  geometryType: 'solid_shaft';
  axis?: 'X';
  unit: 'mm';
  sections: ShaftSectionSpecification[];
  features?: Array<Record<string, any>>;
  engineeringReferences?: {
    keyAnalysisIds?: string[];
    bearingReferences?: string[];
    toleranceReferences?: string[];
    fitAnalysisIds?: string[];
  };
  sourceAnalysisRunId: string;
}

export interface CadModelDTO {
  id: string;
  projectId: string;
  componentId: string | null;
  analysisRunId: string;
  projectVersionId: string | null;
  revisionCode: string;
  modelFormat: 'STEP';
  geometryType: 'solid_shaft';
  geometrySpec: ShaftGeometrySpecification;
  fileId: string;
  tessellationFileId: string;
  checksum: string;
  validationStatus: 'VALIDATED' | 'FAILED' | 'PENDING';
  validationReport: Record<string, any>;
  kernelVersion: string;
  volumeMm3: number;
  boundingBox: Record<string, any>;
  status: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  stepDownloadUrl: string;
  stlFileId?: string | null;
  stlChecksum?: string | null;
  stlDownloadUrl?: string | null;
  warnings?: string[];
  tessellationPayload?: ViewerMeshPayload | null;
  // Phase 6: sourced material association (snapshot preserved at assignment)
  materialId?: string | null;
  materialSnapshot?: {
    id: string;
    name: string;
    grade?: string | null;
    condition?: string | null;
    productForm?: string | null;
    yieldStrength?: number | null;
    yieldProvenance?: {
      designValueMPa: number | null;
      basis: string | null;
      provenanceTier: string | null;
      passEligible: boolean;
      source: string | null;
      sizeRange: string | null;
    };
    propertyVersion?: number;
    capturedAt?: string;
  } | null;
}

export async function assignCadMaterialApi(
  projectId: string,
  modelId: string,
  materialId: string
): Promise<{ model: CadModelDTO; warnings: string[] }> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad-models/${encodeURIComponent(modelId)}/material`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ materialId }),
    }
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as any).error || `Failed to assign CAD material (HTTP ${res.status})`);
  return body as { model: CadModelDTO; warnings: string[] };
}

export async function generateShaftCadModelApi(
  projectId: string,
  payload: {
    analysisRunId: string;
    componentId?: string | null;
    geometrySpec: ShaftGeometrySpecification;
  }
): Promise<CadModelDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || `CAD generation failed (HTTP ${res.status})`);
    err.code = data.code;
    err.missingFields = data.missingFields;
    throw err;
  }
  return data as CadModelDTO;
}

export async function fetchProjectCadModelsApi(projectId: string): Promise<CadModelDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad-models`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to fetch CAD models (HTTP ${res.status})`);
  }
  return Array.isArray(data.models) ? data.models : [];
}

export async function fetchCadModelByIdApi(projectId: string, modelId: string): Promise<CadModelDTO> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad-models/${encodeURIComponent(modelId)}`
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to load CAD model (HTTP ${res.status})`);
  }
  return data as CadModelDTO;
}

async function downloadCadModelArtifactApi(
  projectId: string,
  modelId: string,
  format: 'step' | 'stl',
  filename: string
): Promise<{ blob: Blob; checksum: string | null }> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad-models/${encodeURIComponent(modelId)}/${format}`
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `${format.toUpperCase()} download failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const checksum = res.headers.get('X-Content-Checksum');
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  return { blob, checksum };
}

export async function downloadCadModelStepApi(
  projectId: string,
  modelId: string,
  filename = `shaft-${modelId}.step`
): Promise<{ blob: Blob; checksum: string | null }> {
  return downloadCadModelArtifactApi(projectId, modelId, 'step', filename);
}

export async function downloadCadModelStlApi(
  projectId: string,
  modelId: string,
  filename = `shaft-${modelId}.stl`
): Promise<{ blob: Blob; checksum: string | null }> {
  return downloadCadModelArtifactApi(projectId, modelId, 'stl', filename);
}
