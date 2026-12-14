/**
 * CAD job / analysis-source / revision API client (Phase 4 D1 contract).
 * Kept beside the CAD components so the workspace can code against the
 * async-job contract while remaining compatible with the synchronous
 * generate response (a full CadModelDTO is treated as already-complete).
 */

import { authorizedFetch, API_BASE_URL } from '../../services/authApi';
import type { CadModelDTO, ShaftGeometrySpecification } from '../../services/cadModelsApi';

export type CadJobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SUPERSEDED';

export interface CadJobModel extends CadModelDTO {
  jobStatus?: CadJobStatus | string;
  jobError?: string | null;
  changedParameters?: string[] | Record<string, any> | null;
  sourceCalculationVersion?: string | null;
  archivedAt?: string | null;
}

export interface CadGenerateAccepted {
  accepted: true;
  modelId: string;
  jobStatus: string;
  revisionCode?: string;
}

export type CadGenerateResult = CadJobModel | CadGenerateAccepted;

export function isAccepted(r: CadGenerateResult): r is CadGenerateAccepted {
  return (r as CadGenerateAccepted).accepted === true;
}

async function readJson(res: Response): Promise<any> {
  return res.json().catch(() => ({}));
}

function apiError(data: any, fallback: string, status: number): Error {
  const err: any = new Error(data?.error || `${fallback} (HTTP ${status})`);
  err.code = data?.code;
  err.missingFields = data?.missingFields;
  err.status = status;
  return err;
}

export async function generateCadJobApi(
  projectId: string,
  payload:
    | { geometrySpec: ShaftGeometrySpecification; analysisRunId?: string; componentId?: string | null }
    | { fromAnalysisRunId: string; componentId?: string | null }
): Promise<CadGenerateResult> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad/generate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  const data = await readJson(res);
  if (res.status === 202) {
    return {
      accepted: true,
      modelId: String(data.modelId || data.id || ''),
      jobStatus: String(data.jobStatus || 'QUEUED'),
      revisionCode: data.revisionCode,
    };
  }
  if (!res.ok) throw apiError(data, 'CAD generation failed', res.status);
  return data as CadJobModel;
}

export async function fetchCadJobModelApi(projectId: string, modelId: string): Promise<CadJobModel> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad-models/${encodeURIComponent(modelId)}`
  );
  const data = await readJson(res);
  if (!res.ok) throw apiError(data, 'Failed to load CAD model', res.status);
  return data as CadJobModel;
}

export interface CadAnalysisSource {
  runId: string;
  analysisType: string;
  status: string;
  createdAt: string;
  derivable: boolean;
  derivationReason?: string;
  sourceCalculationVersion?: string | null;
  sections: Array<{ diameterMm: number; lengthMm: number }>;
}

function normalizeSource(raw: any): CadAnalysisSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const runId = String(raw.runId || raw.id || raw.analysisRunId || '');
  if (!runId) return null;
  const preview = raw.derivationPreview || raw.preview || {};
  const rawSections = preview.sections || raw.sections || [];
  const sections = (Array.isArray(rawSections) ? rawSections : [])
    .map((s: any) => ({
      diameterMm: Number(s?.diameterMm ?? s?.diameter),
      lengthMm: Number(s?.lengthMm ?? s?.length),
    }))
    .filter((s: any) => Number.isFinite(s.diameterMm) && Number.isFinite(s.lengthMm));
  const derivable =
    typeof raw.derivable === 'boolean' ? raw.derivable : sections.length > 0;
  return {
    runId,
    analysisType: String(raw.analysisType || raw.type || 'analysis'),
    status: String(raw.status || preview.status || ''),
    createdAt: String(raw.createdAt || raw.startedAt || ''),
    derivable,
    derivationReason: raw.reason || raw.derivationReason || preview.reason || undefined,
    sourceCalculationVersion:
      raw.sourceCalculationVersion || preview.sourceCalculationVersion || raw.engineVersion || null,
    sections,
  };
}

export async function fetchCadAnalysisSourcesApi(projectId: string): Promise<CadAnalysisSource[]> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad/analysis-sources`
  );
  const data = await readJson(res);
  if (!res.ok) throw apiError(data, 'Failed to load analysis sources', res.status);
  const list = Array.isArray(data) ? data : data.sources || data.runs || [];
  return (Array.isArray(list) ? list : [])
    .map(normalizeSource)
    .filter((s): s is CadAnalysisSource => s !== null);
}

export async function archiveCadModelApi(projectId: string, modelId: string): Promise<CadJobModel> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad-models/${encodeURIComponent(modelId)}/archive`,
    { method: 'POST' }
  );
  const data = await readJson(res);
  if (!res.ok) throw apiError(data, 'Failed to archive CAD revision', res.status);
  return data as CadJobModel;
}

export async function deleteCadModelApi(projectId: string, modelId: string): Promise<void> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/cad-models/${encodeURIComponent(modelId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) {
    const data = await readJson(res);
    throw apiError(data, 'Failed to delete CAD revision', res.status);
  }
}

/** Terminal job states for polling. */
export function isTerminalJobStatus(status: string | undefined | null): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED' || status === 'SUPERSEDED';
}

/**
 * Derive an effective job status for a model DTO: explicit jobStatus
 * wins; otherwise fall back to validationStatus (synchronous backend).
 */
export function effectiveJobStatus(model: CadJobModel | null | undefined): string {
  if (!model) return 'NONE';
  if (model.jobStatus) return String(model.jobStatus);
  if (model.validationStatus === 'VALIDATED') return 'SUCCEEDED';
  if (model.validationStatus === 'FAILED') return 'FAILED';
  return 'RUNNING';
}
