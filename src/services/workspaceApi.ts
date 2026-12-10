import { API_BASE_URL, authorizedFetch } from './authApi';

export interface UserPreferencesDTO {
  userId: string;
  theme: 'light' | 'dark';
  unitSystem: 'SI' | 'USCS';
  numericalPrecision: number;
  showDatumGrid: boolean;
  show3dDimensions: boolean;
  defaultFit: string;
  profileName: string;
  profileTitle: string;
  updatedAt: string;
}

export interface SavedReportDTO {
  id: string;
  projectId: string;
  analysisRunId?: string | null;
  reportName: string;
  reportType: string;
  reportNumber: string;
  version: number;
  fileId: string | null;
  jsonFileId: string | null;
  checksum: string | null;
  generationStatus: string;
  aiAssisted: boolean;
  generatedBy: string;
  generatedAt: string;
  downloadUrl: string;
  resultsSnapshot: Record<string, any>;
}

export interface AuditLogItemDTO {
  id: string;
  userId: string | null;
  projectId: string | null;
  actionType: string;
  entityType: string;
  entityId: string | null;
  actionSummary: string;
  metadata: Record<string, any>;
  timestamp: string;
  source: string;
}

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) {
    throw new Error('Backend API endpoint unreachable (received HTML)');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || `${fallbackMsg} (HTTP ${res.status})`);
  }
  return body as T;
}

export async function fetchUserPreferences(): Promise<UserPreferencesDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/preferences`);
  return parseJsonOrThrow<UserPreferencesDTO>(res, 'Failed to load user preferences');
}

export async function updateUserPreferencesApi(
  patch: Partial<{
    theme: 'light' | 'dark';
    unitSystem: 'SI';
    numericalPrecision: number;
    showDatumGrid: boolean;
    show3dDimensions: boolean;
    defaultFit: string;
    profileName: string;
    profileTitle: string;
  }>
): Promise<UserPreferencesDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/preferences`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow<UserPreferencesDTO>(res, 'Failed to save user preferences');
}

export async function fetchProjectReportsApi(projectId: string): Promise<SavedReportDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/reports`);
  const data = await parseJsonOrThrow<{ count: number; reports: SavedReportDTO[] }>(
    res,
    'Failed to fetch project reports'
  );
  return data.reports || [];
}

export async function generateProjectReportApi(
  projectId: string,
  analysisRunId?: string
): Promise<SavedReportDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/projects/${encodeURIComponent(projectId)}/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(analysisRunId ? { analysisRunId } : {}),
  });
  return parseJsonOrThrow<SavedReportDTO>(res, 'Failed to generate certified PDF report');
}

export async function downloadSavedReportFile(downloadUrl: string, filename: string): Promise<void> {
  const fullUrl = downloadUrl.startsWith('http') ? downloadUrl : `${API_BASE_URL}${downloadUrl}`;
  const res = await authorizedFetch(fullUrl);
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `Report download failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(objectUrl);
}

export const downloadSavedReportPdf = downloadSavedReportFile;

export async function fetchAuditLogsApi(options: { projectId?: string; limit?: number } = {}): Promise<AuditLogItemDTO[]> {
  const params = new URLSearchParams();
  if (options.projectId) params.set('projectId', options.projectId);
  if (options.limit) params.set('limit', String(options.limit));
  const res = await authorizedFetch(`${API_BASE_URL}/api/audit-logs?${params.toString()}`);
  const data = await parseJsonOrThrow<{ items: AuditLogItemDTO[]; total: number }>(
    res,
    'Failed to load audit timeline'
  );
  return data.items || [];
}
