import { API_BASE_URL, authorizedFetch } from '../../../services/authApi';
import { fetchProjectAnalysesApi } from '../../../services/projectApi';
import {
  fetchProjectReportsApi,
  generateProjectReportApi,
  downloadSavedReportFile,
  type SavedReportDTO,
} from '../../../services/workspaceApi';
import {
  fetchProjectCadModelsApi,
  type CadModelDTO,
} from '../../../services/cadModelsApi';
import type { AnalysisRunDTO } from '../../../types';
import type { EngineeringStructuredError } from '../types/engineering.types';

export class EngineeringApiError extends Error {
  public readonly structured: EngineeringStructuredError;

  constructor(structured: EngineeringStructuredError) {
    super(structured.message);
    this.name = 'EngineeringApiError';
    this.structured = structured;
  }
}

export async function fetchProjectEngineeringHistory(projectId: string): Promise<{
  analyses: AnalysisRunDTO[];
  cadModels: CadModelDTO[];
  reports: SavedReportDTO[];
}> {
  const [analyses, cadModels, reports] = await Promise.all([
    fetchProjectAnalysesApi(projectId),
    fetchProjectCadModelsApi(projectId).catch(() => [] as CadModelDTO[]),
    fetchProjectReportsApi(projectId).catch(() => [] as SavedReportDTO[]),
  ]);
  return { analyses, cadModels, reports };
}

export async function executeShaftStaticCalculation(
  projectId: string,
  parameters: Record<string, any>
): Promise<AnalysisRunDTO> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/analyses`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        analysisType: 'shaft_static_design',
        parameters,
      }),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code =
      data?.code === 'UNSUPPORTED_MODEL'
        ? 'UNSUPPORTED_MODEL'
        : data?.code === 'INPUT_INCOMPLETE' || res.status === 400
          ? 'INPUT_INCOMPLETE'
          : 'HTTP_ERROR';
    throw new EngineeringApiError({
      code,
      status: res.status,
      message: data?.error || `Server calculation failed (HTTP ${res.status})`,
      missingInputs: Array.isArray(data?.missingInputs) ? data.missingInputs : undefined,
      validationErrors: Array.isArray(data?.validationErrors) ? data.validationErrors : undefined,
      unsupportedReasons: Array.isArray(data?.unsupportedReasons)
        ? data.unsupportedReasons
        : undefined,
    });
  }

  return data as AnalysisRunDTO;
}

export async function generateAnalysisReport(
  projectId: string,
  analysisRunId: string
): Promise<SavedReportDTO> {
  return generateProjectReportApi(projectId, analysisRunId);
}

export { downloadSavedReportFile };

export interface ShaftDesignRunResponse {
  saved: boolean;
  result: Record<string, any>;
  run: AnalysisRunDTO | null;
}

export async function runShaftDesignCalculationApi(
  projectId: string,
  input: Record<string, any>
): Promise<ShaftDesignRunResponse> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/shaft-design/run`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new EngineeringApiError({
      code: 'HTTP_ERROR',
      status: res.status,
      message: data?.error || `Shaft design calculation failed (HTTP ${res.status})`,
    });
  }
  return data as ShaftDesignRunResponse;
}

export async function compareShaftDesignRunsApi(
  projectId: string,
  leftRunId: string,
  rightRunId: string
): Promise<Record<string, any>> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/shaft-design/compare`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leftRunId, rightRunId }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new EngineeringApiError({
      code: 'HTTP_ERROR',
      status: res.status,
      message: data?.error || `Revision comparison failed (HTTP ${res.status})`,
    });
  }
  return data;
}
