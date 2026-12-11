import { API_BASE_URL, authorizedFetch } from '../../../services/authApi';
import {
  archiveMaterialApi,
  createMaterialApi,
  fetchMaterialsApi,
} from '../../../services/resourceApi';
import type { Material } from '../../../types';
import type {
  MaterialRevisionDTO,
  ProjectMaterialSelectionDTO,
} from '../types/materials.types';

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

export async function fetchMaterialDetailsApi(materialId: string): Promise<Material> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/resources/materials/${encodeURIComponent(materialId)}`
  );
  return parseJsonOrThrow<Material>(res, 'Failed to load material details');
}

export async function fetchMaterialRevisionsApi(
  materialId: string
): Promise<MaterialRevisionDTO[]> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/resources/materials/${encodeURIComponent(materialId)}/revisions`
  );
  const data = await parseJsonOrThrow<{ count: number; revisions: MaterialRevisionDTO[] }>(
    res,
    'Failed to load material revision history'
  );
  return data.revisions || [];
}

export async function fetchProjectMaterialSelectionApi(
  projectId: string
): Promise<ProjectMaterialSelectionDTO | null> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/material`
  );
  const data = await parseJsonOrThrow<{ selection: ProjectMaterialSelectionDTO | null }>(
    res,
    'Failed to load project material selection'
  );
  return data.selection || null;
}

export async function selectProjectMaterialApi(
  projectId: string,
  materialId: string
): Promise<{
  selection: ProjectMaterialSelectionDTO;
  material: Material;
  updatedParameters: Record<string, any>;
}> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/material`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ materialId }),
    }
  );
  return parseJsonOrThrow(res, 'Failed to assign material to project');
}

export { archiveMaterialApi, createMaterialApi, fetchMaterialsApi };
