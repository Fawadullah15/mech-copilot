import { API_BASE_URL, authorizedFetch } from './authApi';

async function parseJson<T>(res: Response, label: string): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) throw new Error('Backend API unreachable');
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as any).error || `${label} (HTTP ${res.status})`);
  return body as T;
}

export const productionApi = {
  listJobs: async (filters?: { projectId?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (filters?.projectId) qs.set('projectId', filters.projectId);
    if (filters?.status) qs.set('status', filters.status);
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/jobs${qs.toString() ? `?${qs}` : ''}`);
    return parseJson<{ count: number; jobs: any[] }>(res, 'Failed to fetch manufacturing jobs');
  },
  getJob: async (jobId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/jobs/${encodeURIComponent(jobId)}`);
    return parseJson<any>(res, 'Failed to fetch manufacturing job');
  },
  createJob: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create manufacturing job');
  },
  checkReleaseBlockers: async (jobId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/jobs/${encodeURIComponent(jobId)}/release-check`);
    return parseJson<{ readyForRelease: boolean; blockers: string[]; warnings: string[] }>(res, 'Release check failed');
  },
  transitionJob: async (jobId: string, newStatus: string, reason?: string, expectedVersion?: number) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/jobs/${encodeURIComponent(jobId)}/transition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newStatus, reason, expectedVersion }),
    });
    return parseJson<any>(res, 'Failed to transition job');
  },
  getTraceability: async (jobId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/jobs/${encodeURIComponent(jobId)}/traceability`);
    return parseJson<any>(res, 'Failed to load job traceability');
  },
  createDraftRouting: async (jobId: string, payload?: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/jobs/${encodeURIComponent(jobId)}/routings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    return parseJson<any>(res, 'Failed to create draft routing');
  },
  approveRouting: async (routingId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/routings/${encodeURIComponent(routingId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    return parseJson<any>(res, 'Failed to approve routing');
  },
  recordExecution: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/executions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to record execution');
  },
  correctExecution: async (executionLogId: string, payload: { fieldName: string; newValue: string | number; reason: string }) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/executions/${encodeURIComponent(executionLogId)}/correct`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to correct execution log');
  },
  receiveMaterialBatch: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/material-batches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to receive material batch');
  },
  allocateMaterialBatch: async (payload: { batchId: string; jobId: string; issuedQty: number; notes?: string }) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/material-batches/allocate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to allocate material batch');
  },
  getJobQuality: async (jobId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/quality/jobs/${encodeURIComponent(jobId)}`);
    return parseJson<any>(res, 'Failed to fetch job quality summary');
  },
  createInspectionPlan: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/quality/plans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create inspection plan');
  },
  recordInspection: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/quality/inspections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to record inspection');
  },
  createNcr: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/ncrs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create NCR');
  },
  updateNcr: async (ncrId: string, payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/ncrs/${encodeURIComponent(ncrId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to update NCR');
  },
  getJobPerformance: async (jobId: string, countryCode = 'US') => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/jobs/${encodeURIComponent(jobId)}/performance?countryCode=${encodeURIComponent(countryCode)}`);
    return parseJson<any>(res, 'Failed to load job performance');
  },
  recordMaintenance: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/maintenance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to record maintenance');
  },
  getMachineMaintenance: async (machineId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/maintenance/machines/${encodeURIComponent(machineId)}`);
    return parseJson<any>(res, 'Failed to load machine maintenance');
  },
  recordToolUsage: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/tool-usage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to record tool usage');
  },
  getToolLife: async (toolId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/tool-usage/tools/${encodeURIComponent(toolId)}`);
    return parseJson<any>(res, 'Failed to load tool life summary');
  },
  generateDocument: async (jobId: string, documentType: string, countryCode = 'US') => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId, documentType, countryCode }),
    });
    return parseJson<any>(res, 'Failed to generate production document');
  },
  listHandoffPackets: async (projectId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/handoff-packets?projectId=${encodeURIComponent(projectId)}`);
    return parseJson<{ success: boolean; packets: any[] }>(res, 'Failed to load manufacturing handoff packets');
  },
  createHandoffPacket: async (payload: { projectId: string; cadFileId?: string; processPlanId?: string; jobId?: string; materialId?: string; machineId?: string; countryCode?: string; title?: string }) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/handoff-packets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<{ success: boolean; packet: any }>(res, 'Failed to create manufacturing handoff packet');
  },
  approveHandoffPacket: async (packetId: string, notes?: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/handoff-packets/${encodeURIComponent(packetId)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes }),
    });
    return parseJson<{ success: boolean; packet: any }>(res, 'Failed to approve manufacturing handoff packet');
  },
  generateHandoffPacketReport: async (packetId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/production/handoff-packets/${encodeURIComponent(packetId)}/report`, {
      method: 'POST',
    });
    return parseJson<{ success: boolean; packet: any }>(res, 'Failed to generate handoff packet report');
  },
};
