import {
  Project,
  ConversationThread,
  ProjectComponentDTO,
  ComponentRevisionDTO,
  AnalysisRunDTO,
} from '../types';
import { API_BASE_URL, authorizedFetch } from './authApi';

export class ProjectConflictError extends Error {
  public readonly currentVersion: number | null;
  public readonly serverProject: Project | null;
  constructor(message: string, currentVersion: number | null = null, serverProject: Project | null = null) {
    super(message);
    this.name = 'ProjectConflictError';
    this.currentVersion = currentVersion;
    this.serverProject = serverProject;
  }
}

async function parseJsonResponse<T>(res: Response, fallbackErrMsg: string): Promise<T> {
  const contentType = res.headers.get('content-type');
  if (contentType && contentType.includes('text/html')) {
    throw new Error('Backend returned HTML (endpoint not found or offline)');
  }
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    if (res.status === 409 && errData.code === 'VERSION_CONFLICT') {
      throw new ProjectConflictError(
        errData.error || 'Concurrent project modification detected',
        errData.currentVersion ?? null,
        errData.project ?? null
      );
    }
    throw new Error(errData.error || fallbackErrMsg);
  }
  return res.json();
}

export async function fetchProjects(): Promise<Project[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects`);
  return parseJsonResponse<Project[]>(res, 'Failed to fetch projects');
}

export async function fetchProjectById(id: string): Promise<Project> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${id}`);
  return parseJsonResponse<Project>(res, 'Failed to fetch project');
}

export function sanitizeParametersForApi(parameters: Record<string, any>): Record<string, any> {
  const clean: Record<string, any> = {};
  if (typeof parameters.materialId === 'string' && parameters.materialId.trim()) {
    clean.materialId = parameters.materialId.trim().slice(0, 50);
  }
  if (typeof parameters.diameter === 'number' && Number.isFinite(parameters.diameter) && parameters.diameter > 0) {
    clean.diameter = Math.min(10000, Math.round(parameters.diameter * 100) / 100);
  }
  if (typeof parameters.length === 'number' && Number.isFinite(parameters.length) && parameters.length > 0) {
    clean.length = Math.min(100000, Math.round(parameters.length * 100) / 100);
  }
  if (typeof parameters.torque === 'number' && Number.isFinite(parameters.torque) && parameters.torque >= 0) {
    clean.torque = Math.min(1000000, Math.round(parameters.torque * 100) / 100);
  }
  if (typeof parameters.force === 'number' && Number.isFinite(parameters.force) && parameters.force >= 0) {
    clean.force = Math.min(1000000, Math.round(parameters.force * 100) / 100);
  }
  if (typeof parameters.rpm === 'number' && Number.isFinite(parameters.rpm) && parameters.rpm >= 0) {
    clean.rpm = Math.min(100000, Math.round(parameters.rpm * 100) / 100);
  }
  if (typeof parameters.safetyFactor === 'number' && Number.isFinite(parameters.safetyFactor) && parameters.safetyFactor > 0) {
    clean.safetyFactor = Math.min(100, Math.round(parameters.safetyFactor * 100) / 100);
  }
  if (typeof parameters.temperature === 'number' && Number.isFinite(parameters.temperature) && parameters.temperature >= -273 && parameters.temperature <= 2000) {
    clean.temperature = Math.round(parameters.temperature * 100) / 100;
  }
  if (parameters.criterion === 'Tresca' || parameters.criterion === 'Von Mises') {
    clean.criterion = parameters.criterion;
  }
  if (typeof parameters.deflectionLimitRatio === 'number' && Number.isFinite(parameters.deflectionLimitRatio) && parameters.deflectionLimitRatio > 0) {
    clean.deflectionLimitRatio = Math.min(100000, parameters.deflectionLimitRatio);
  }
  return clean;
}

export interface CreateProjectPayload {
  name: string;
  description?: string;
  type?: string;
  engineeringCategory?: string;
  status?: string;
  parameters?: Record<string, any>;
  requirements?: import('../types').ProjectRequirements;
  tags?: string[];
}

export async function createProjectRecord(project: CreateProjectPayload): Promise<Project> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...project,
      parameters: sanitizeParametersForApi(project.parameters || {}),
    }),
  });
  return parseJsonResponse<Project>(res, 'Failed to create project');
}

export async function updateProjectParameters(
  id: string,
  parameters: any,
  expectedVersion?: number
): Promise<Project> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      parameters: sanitizeParametersForApi(parameters || {}),
      ...(expectedVersion ? { expectedVersion } : {}),
    }),
  });
  return parseJsonResponse<Project>(res, 'Failed to update project parameters');
}

export async function updateProjectMetadataApi(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    type: string;
    engineeringCategory: string;
    status: string;
    requirements: import('../types').ProjectRequirements;
    tags: string[];
    expectedVersion: number;
  }>
): Promise<Project> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseJsonResponse<Project>(res, 'Failed to update project metadata');
}

export async function markProjectOpenedApi(id: string): Promise<Project> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  return parseJsonResponse<Project>(res, 'Failed to mark project opened');
}

export async function duplicateProjectApi(id: string, newName?: string): Promise<Project> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(newName ? { name: newName } : {}),
  });
  return parseJsonResponse<Project>(res, 'Failed to duplicate project');
}

export async function archiveProjectApi(id: string): Promise<Project> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}/archive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  return parseJsonResponse<Project>(res, 'Failed to archive project');
}

export async function unarchiveProjectApi(id: string, targetStatus = 'Active'): Promise<Project> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}/unarchive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: targetStatus }),
  });
  return parseJsonResponse<Project>(res, 'Failed to restore archived project');
}

export async function fetchProjectComponentsApi(projectId: string): Promise<ProjectComponentDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/components`);
  const data = await parseJsonResponse<{ count: number; components: ProjectComponentDTO[] }>(
    res,
    'Failed to fetch project components'
  );
  return data.components || [];
}

export async function createProjectComponentApi(
  projectId: string,
  payload: {
    componentName: string;
    componentType: string;
    componentCode?: string;
    description?: string;
    materialId?: string | null;
    dimensions?: Record<string, any>;
    parentComponentId?: string | null;
  }
): Promise<ProjectComponentDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/components`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse<ProjectComponentDTO>(res, 'Failed to add component');
}

export async function fetchComponentRevisionsApi(
  projectId: string,
  componentId: string
): Promise<ComponentRevisionDTO[]> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/components/${encodeURIComponent(componentId)}/revisions`
  );
  const data = await parseJsonResponse<{ revisions: ComponentRevisionDTO[] }>(
    res,
    'Failed to fetch component revisions'
  );
  return data.revisions || [];
}

export async function createComponentRevisionApi(
  projectId: string,
  componentId: string,
  payload: {
    revisionCode?: string;
    revisionStatus?: 'DRAFT' | 'RELEASED' | 'OBSOLETE';
    parameters?: Record<string, any>;
    materialId?: string | null;
    notes?: string;
  }
): Promise<ComponentRevisionDTO> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/components/${encodeURIComponent(componentId)}/revisions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }
  );
  return parseJsonResponse<ComponentRevisionDTO>(res, 'Failed to create component revision');
}

export async function activateComponentRevisionApi(
  projectId: string,
  componentId: string,
  revisionCode: string
): Promise<ProjectComponentDTO> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/components/${encodeURIComponent(componentId)}/revisions/${encodeURIComponent(revisionCode)}/activate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }
  );
  return parseJsonResponse<ProjectComponentDTO>(res, 'Failed to activate component revision');
}

export async function fetchProjectAnalysesApi(projectId: string): Promise<AnalysisRunDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/analyses`);
  const data = await parseJsonResponse<{ count: number; analyses: AnalysisRunDTO[] }>(
    res,
    'Failed to fetch project analyses'
  );
  return data.analyses || [];
}

export async function runProjectAnalysisApi(
  projectId: string,
  payload: {
    componentId?: string | null;
    componentRevision?: string | null;
    analysisType?: string;
    parameters?: Record<string, any>;
  }
): Promise<AnalysisRunDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/analyses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...payload,
      parameters: payload.parameters
        ? (payload.analysisType && payload.analysisType !== 'shaft_structural'
            ? payload.parameters
            : sanitizeParametersForApi(payload.parameters))
        : undefined,
    }),
  });
  return parseJsonResponse<AnalysisRunDTO>(res, 'Failed to save engineering analysis');
}

export async function fetchProjectHistoryApi(projectId: string): Promise<any> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/history`);
  return parseJsonResponse<any>(res, 'Failed to fetch project history');
}

export async function fetchConversations(projectId: string): Promise<ConversationThread[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${projectId}/conversations`);
  return parseJsonResponse<ConversationThread[]>(res, 'Failed to fetch conversations');
}

export async function initSampleProject(): Promise<Project[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/init-sample`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  });
  const data = await parseJsonResponse<{ projects?: Project[] }>(res, 'Failed to initialize sample project');
  return data.projects || [];
}

export async function fetchProjectVersions(projectId: string): Promise<import('../types').DesignVersion[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${projectId}/versions`);
  const versions = await parseJsonResponse<any[]>(res, 'Failed to fetch project versions');
  // Ensure timestamp compatibility (mapped from createdAt if timestamp not set)
  return versions.map((v: any) => ({
    ...v,
    timestamp: v.timestamp || v.createdAt || 'Just now',
  }));
}

export type CreateProjectVersionPayload = {
  label: string;
  notes?: string;
  version?: string;
  author?: string;
  parameters: Partial<import('../types').DesignParameters>;
  materialId?: string;
  materialName?: string;
  factorOfSafety?: number;
  status?: 'pass' | 'warning' | 'fail';
  calculationSummary?: string;
};

export async function createProjectVersion(
  projectId: string,
  data: CreateProjectVersionPayload
): Promise<import('../types').DesignVersion> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${projectId}/versions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const created = await parseJsonResponse<any>(res, 'Failed to create design version');
  return {
    ...created,
    timestamp: created.timestamp || created.createdAt || 'Just now',
  };
}

export async function restoreProjectVersion(
  projectId: string,
  versionId: string
): Promise<{ project: Project; restoredVersion: import('../types').DesignVersion }> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${projectId}/versions/${versionId}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  return parseJsonResponse<{ project: Project; restoredVersion: import('../types').DesignVersion }>(
    res,
    'Failed to restore design version'
  );
}

export async function deleteProjectVersion(projectId: string, versionId: string): Promise<void> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${projectId}/versions/${versionId}`, {
    method: 'DELETE',
  });
  if (!res.ok && res.status !== 204) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || 'Failed to delete design version');
  }
}

export interface DeletedProjectRecord extends Project {
  deletedAt: string;
  deletedBy: string;
  recoveryDeadline: string;
}

export async function fetchDeletedProjects(): Promise<DeletedProjectRecord[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/deleted`);
  return parseJsonResponse<DeletedProjectRecord[]>(res, 'Failed to fetch deleted projects');
}

export async function softDeleteProjectApi(id: string): Promise<{ softDeleted: boolean; project: Project }> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  return parseJsonResponse<{ softDeleted: boolean; project: Project }>(res, 'Failed to move project to deleted items');
}

export async function restoreDeletedProjectApi(id: string): Promise<{ message: string; project: Project; verifiedFilesCount: number; brokenFiles: any[] }> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  return parseJsonResponse<{ message: string; project: Project; verifiedFilesCount: number; brokenFiles: any[] }>(
    res,
    'Failed to restore deleted project'
  );
}

export async function fetchPermanentDeleteImpact(id: string): Promise<{
  projectId: string;
  projectName: string;
  counts: { versions: number; components: number; analyses: number; reports: number; files: number; conversations: number };
  sharedResourcesAffected: boolean;
}> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}/permanent-impact`);
  return parseJsonResponse(res, 'Failed to inspect permanent delete impact');
}

export async function permanentlyDeleteProjectApi(id: string): Promise<{ permanentlyDeleted: boolean; projectId: string }> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(id)}/permanent`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmPermanentDelete: true }),
  });
  return parseJsonResponse<{ permanentlyDeleted: boolean; projectId: string }>(res, 'Failed to permanently delete project');
}


