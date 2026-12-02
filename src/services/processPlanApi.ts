import { API_BASE_URL, authorizedFetch } from './authApi';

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

export interface ProcessPlanDTO {
  id: string;
  projectId: string;
  fileId: string;
  fileName: string;
  analysisId: string;
  dfmInspectionId: string | null;
  materialId: string | null;
  materialName: string | null;
  machineId: string | null;
  machineName: string | null;
  targetProcess: string;
  batchProfile: 'prototype' | 'small_batch' | 'medium_batch' | 'large_batch';
  quantity: number;
  revisionNumber: number;
  approvalStatus: 'draft' | 'approved';
  recommendedStock: Record<string, any>;
  machineEvaluations: Array<{
    machineId: string;
    machineName: string;
    machineCategory: string;
    status: string;
    score: number;
    envelopeUtilizationPct: number | null;
    reasons: string[];
    disqualifiers: string[];
  }>;
  operations: Array<{
    operationId: string;
    sequenceOrder: number;
    category: string;
    operationType: string;
    setupNumber: number;
    machineId: string | null;
    machineName: string;
    workholding: string;
    targetFeatureSummary: string[];
    tool: Record<string, any> | null;
    cuttingParameters: Record<string, any> | null;
    parameterAlternatives: Array<Record<string, any>>;
    estimatedCuttingMin: number;
    estimatedRapidMin: number;
    dependsOn: string[];
    inspectionRequirements: string;
    evidence: string[];
  }>;
  dependencyGraph: {
    valid: boolean;
    hasCircularDependency: boolean;
    topologicalOrder: string[];
    edges: Array<{ fromOperationId: string; toOperationId: string; reason: string }>;
    setupGroups: Array<{ setupNumber: number; machineType: string; operationIds: string[]; rationale: string }>;
    violations: Array<{ code: string; severity: string; operationId: string; message: string }>;
  };
  timeEstimate: {
    batchProfile: string;
    quantity: number;
    oneTimeSetupMin: number;
    perPartMachiningMin: number;
    perPartNonCuttingMin: number;
    perPartInspectionAndPostMin: number;
    perPartTotalMin: number;
    totalBatchHours: number;
    theoreticalCuttingOnlyHours: number;
    floorRealismOverheadPct: number;
    assumptions: string[];
  };
  alternatives: Array<Record<string, any>>;
  optimizations: Array<{
    objective: string;
    label: string;
    feasible: boolean;
    originalValue: string;
    proposedValue: string;
    expectedBenefit: string;
    requiredChanges: string[];
    constraintsVerified: string;
    risks: string[];
  }>;
  missingInformation: string[];
  assumptions: string[];
  revisions?: Array<{
    id: string;
    revision_number: number;
    change_summary: string;
    created_at: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export async function generateProcessPlanApi(payload: {
  projectId: string;
  fileId: string;
  materialId?: string | null;
  machineId?: string | null;
  targetProcess?: 'auto' | '2_axis_turning' | '3_axis_milling' | 'turning_and_milling';
  batchProfile?: 'prototype' | 'small_batch' | 'medium_batch' | 'large_batch';
  quantity?: number | null;
  stockAllowanceMm?: number;
  notes?: string | null;
}): Promise<ProcessPlanDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/process-plans/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ plan: ProcessPlanDTO }>(res, 'Failed to generate process plan');
  return data.plan;
}

export async function fetchProjectProcessPlansApi(projectId: string): Promise<ProcessPlanDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/process-plans/project/${encodeURIComponent(projectId)}`);
  const data = await parseJsonOrThrow<{ plans: ProcessPlanDTO[] }>(res, 'Failed to fetch process plans');
  return data.plans || [];
}

export async function approveProcessPlanApi(planId: string, notes?: string): Promise<ProcessPlanDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/process-plans/${encodeURIComponent(planId)}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes }),
  });
  const data = await parseJsonOrThrow<{ plan: ProcessPlanDTO }>(res, 'Failed to approve process plan');
  return data.plan;
}

export async function exportProcessPlanApi(planId: string, format: 'json' | 'md'): Promise<void> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/process-plans/${encodeURIComponent(planId)}/export?format=${format}`
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as any).error || `Export failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = `process-plan-${planId}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
}
