import { API_BASE_URL, authorizedFetch } from './authApi';

async function jsonFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return authorizedFetch(url, { ...init, headers });
}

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

export type ComponentCategory =
  | 'rotating_shaft'
  | 'mounting_bracket'
  | 'bearing_housing'
  | 'gear_component'
  | 'machined_plate'
  | 'other';

export type ComponentOverallStatus =
  | 'NOT_STARTED'
  | 'DATA_COLLECTION'
  | 'READY_FOR_ANALYSIS'
  | 'ANALYSIS_COMPLETED'
  | 'REFERENCE_COMPARISON_PENDING'
  | 'UNDER_ENGINEER_REVIEW'
  | 'VALIDATED'
  | 'VALIDATED_WITH_LIMITATIONS'
  | 'FAILED'
  | 'INSUFFICIENT_DATA';

export type BenchmarkDomain =
  | 'CAD_GEOMETRY'
  | 'ENGINEERING_CALCULATION'
  | 'DFM_FINDINGS'
  | 'PROCESS_PLANNING'
  | 'CUTTING_PHYSICS'
  | 'CAM_VALIDATION'
  | 'CNC_SIMULATION'
  | 'MACHINING_STABILITY'
  | 'PRODUCTION_TIME_COST';

export interface BenchmarkCampaign {
  id: string;
  organizationId: string;
  workspaceId: string;
  campaignCode: string;
  title: string;
  description: string | null;
  targetComponentCount: number;
  status: string;
  acceptanceThresholds: Record<string, number>;
  thresholdApprovedBy: string | null;
  thresholdApprovedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface BenchmarkComponent {
  id: string;
  campaignId: string;
  organizationId: string;
  workspaceId: string;
  projectId: string | null;
  componentCode: string;
  componentCategory: ComponentCategory;
  name: string;
  partNumber: string;
  revision: string;
  cadFileId: string | null;
  cadFileChecksum: string | null;
  drawingFileId: string | null;
  drawingFileChecksum: string | null;
  camFileId: string | null;
  camFileChecksum: string | null;
  materialId: string | null;
  materialSpec: string | null;
  stockDimensions: { lengthX: number; widthY: number; heightZ: number; diameter?: number } | null;
  manufacturingRequirements: Record<string, any> | null;
  applicableProcess: string | null;
  pilotMachineId: string | null;
  pilotToolingIds: string[];
  pilotWorkholdingId: string | null;
  pilotQuotationId: string | null;
  assignedReviewerId: string | null;
  evidenceSources: string[];
  overallStatus: ComponentOverallStatus;
  dataCompleteness: Record<string, any>;
  analysisSnapshot: Record<string, any> | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReferenceEvidenceItem {
  id: string;
  referenceDatasetId: string;
  componentId: string;
  domain: BenchmarkDomain;
  metricKey: string;
  metricLabel: string;
  referenceValue: number | null;
  referenceText: string | null;
  unit: string;
  uncertainty: number | null;
  uncertaintyUnit: string | null;
  acceptanceToleranceAbs: number | null;
  acceptanceTolerancePct: number | null;
  sourceType: string;
  sourceDetail: string;
  measurementMethod: string;
  responsibleReviewer: string;
  measurementDate: string;
  evidenceChecksumSha256: string;
  revisionNumber: number;
  createdAt: string;
}

export interface BenchmarkComparisonItem {
  id: string;
  componentId: string;
  campaignId: string;
  domain: BenchmarkDomain;
  metricKey: string;
  metricLabel: string;
  unit: string;
  predictedValue: number | null;
  predictedText: string | null;
  referenceValue: number | null;
  referenceText: string | null;
  predictionMethod: string;
  observationType: string;
  absoluteError: number | null;
  percentageError: number | null;
  percentageErrorStatus: string;
  measurementUncertainty: number | null;
  status: string;
  categoricalOutcome: string;
  disagreementInvestigation: string | null;
  runVersion: number;
  isLatest: boolean;
  evaluatedAt: string;
}

export interface NumericalErrorMetricItem {
  id: string;
  campaignId: string;
  componentId: string | null;
  domain: string;
  unit: string;
  sampleCount: number;
  mae: number | null;
  mape: number | null;
  maxAbsError: number | null;
  rmse: number | null;
  errorDistribution: Record<string, number>;
  meanUncertainty: number | null;
  categoricalSummary: Record<string, number>;
}

export interface BenchmarkAssessment {
  id: string;
  componentId: string;
  domain: string;
  reviewerName: string;
  reviewerRole: string;
  decision: string;
  acceptedFindings: any[];
  rejectedFindings: any[];
  disputedFindings: any[];
  comments: string;
  supportingEvidenceRefs: string[];
  proposedStatus: string;
  signatureSha256: string;
  assessedAt: string;
}

export interface BenchmarkCorrectiveAction {
  id: string;
  campaignId: string;
  componentId: string;
  comparisonResultId: string | null;
  affectedSubsystem: string;
  issueCategory: string;
  severity: string;
  title: string;
  description: string;
  observedDiscrepancy: string;
  linkedCodeModule: string | null;
  status: string;
  assignedTo: string | null;
  resolutionNotes: string | null;
  revalidationComparisonId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BenchmarkReport {
  id: string;
  campaignId: string;
  componentId: string | null;
  reportType: 'COMPONENT_VALIDATION_REPORT' | 'FIVE_COMPONENT_CAMPAIGN_REPORT';
  reportTitle: string;
  decisionSummary: string;
  reportMarkdown: string;
  reportChecksumSha256: string;
  generatedBy: string;
  generatedAt: string;
}

export const benchmarkApi = {
  async listCampaigns(organizationId?: string): Promise<BenchmarkCampaign[]> {
    const q = organizationId ? `?organizationId=${encodeURIComponent(organizationId)}` : '';
    const res = await jsonFetch(`${API_BASE_URL}/api/benchmark/campaigns${q}`);
    const data = await parseJsonOrThrow<{ campaigns: BenchmarkCampaign[] }>(res, 'Failed to load benchmark campaigns');
    return data.campaigns || [];
  },

  async createCampaign(payload: {
    organizationId: string;
    campaignCode: string;
    title: string;
    description?: string;
    targetComponentCount?: number;
  }): Promise<BenchmarkCampaign> {
    const res = await jsonFetch(`${API_BASE_URL}/api/benchmark/campaigns`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await parseJsonOrThrow<{ campaign: BenchmarkCampaign }>(res, 'Failed to create benchmark campaign');
    return data.campaign;
  },

  async listComponents(campaignId: string): Promise<BenchmarkComponent[]> {
    const res = await jsonFetch(`${API_BASE_URL}/api/benchmark/campaigns/${encodeURIComponent(campaignId)}/components`);
    const data = await parseJsonOrThrow<{ components: BenchmarkComponent[] }>(res, 'Failed to load benchmark components');
    return data.components || [];
  },

  async registerComponent(campaignId: string, payload: any): Promise<BenchmarkComponent> {
    const res = await jsonFetch(`${API_BASE_URL}/api/benchmark/campaigns/${encodeURIComponent(campaignId)}/components`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await parseJsonOrThrow<{ component: BenchmarkComponent }>(res, 'Failed to register component');
    return data.component;
  },

  async updateComponent(componentId: string, payload: any): Promise<BenchmarkComponent> {
    const res = await jsonFetch(`${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    const data = await parseJsonOrThrow<{ component: BenchmarkComponent }>(res, 'Failed to update component');
    return data.component;
  },

  async listReferenceEvidence(componentId: string, latestOnly = true): Promise<ReferenceEvidenceItem[]> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/reference-evidence?latestOnly=${latestOnly}`
    );
    const data = await parseJsonOrThrow<{ evidence: ReferenceEvidenceItem[] }>(res, 'Failed to load reference evidence');
    return data.evidence || [];
  },

  async addReferenceEvidence(componentId: string, payload: any): Promise<ReferenceEvidenceItem> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/reference-evidence`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
    const data = await parseJsonOrThrow<{ evidence: ReferenceEvidenceItem }>(res, 'Failed to import reference evidence');
    return data.evidence;
  },

  async runComponentAnalysis(componentId: string): Promise<{ component: BenchmarkComponent; analysisSnapshot: any }> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/run-analysis`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    return parseJsonOrThrow(res, 'Failed to run component analysis');
  },

  async compareComponent(componentId: string, explicitPredictions?: any[]): Promise<{
    component: BenchmarkComponent;
    runVersion: number;
    comparisons: BenchmarkComparisonItem[];
    errorMetricsByUnit: NumericalErrorMetricItem[];
  }> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/compare`,
      { method: 'POST', body: JSON.stringify({ explicitPredictions }) }
    );
    return parseJsonOrThrow(res, 'Failed to compare against reference baseline');
  },

  async listComparisons(componentId: string, latestOnly = true): Promise<BenchmarkComparisonItem[]> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/comparisons?latestOnly=${latestOnly}`
    );
    const data = await parseJsonOrThrow<{ comparisons: BenchmarkComparisonItem[] }>(res, 'Failed to load comparisons');
    return data.comparisons || [];
  },

  async listComponentErrorMetrics(componentId: string): Promise<NumericalErrorMetricItem[]> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/error-metrics`
    );
    const data = await parseJsonOrThrow<{ errorMetrics: NumericalErrorMetricItem[] }>(res, 'Failed to load error metrics');
    return data.errorMetrics || [];
  },

  async getComponentScorecard(componentId: string): Promise<Array<{
    category: string;
    domainKey: string;
    referenceAvailability: string;
    quantumMechAiResult: string;
    independentResult: string;
    numericalDifference: string;
    acceptanceThreshold: string;
    reviewerDecision: string;
    validationStatus: string;
  }>> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/scorecard`
    );
    const data = await parseJsonOrThrow<{ scorecard: any[] }>(res, 'Failed to load component pilot scorecard');
    return data.scorecard || [];
  },

  async listCampaignErrorMetrics(campaignId: string): Promise<NumericalErrorMetricItem[]> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/campaigns/${encodeURIComponent(campaignId)}/error-metrics`
    );
    const data = await parseJsonOrThrow<{ errorMetrics: NumericalErrorMetricItem[] }>(res, 'Failed to load campaign error metrics');
    return data.errorMetrics || [];
  },

  async listAssessments(componentId: string): Promise<BenchmarkAssessment[]> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/assessments`
    );
    const data = await parseJsonOrThrow<{ assessments: BenchmarkAssessment[] }>(res, 'Failed to load engineer assessments');
    return data.assessments || [];
  },

  async submitAssessment(componentId: string, payload: any): Promise<BenchmarkAssessment> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/assessments`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
    const data = await parseJsonOrThrow<{ assessment: BenchmarkAssessment }>(res, 'Failed to submit assessment');
    return data.assessment;
  },

  async listCorrectiveActions(campaignId: string, componentId?: string): Promise<BenchmarkCorrectiveAction[]> {
    const q = componentId ? `?componentId=${encodeURIComponent(componentId)}` : '';
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/campaigns/${encodeURIComponent(campaignId)}/corrective-actions${q}`
    );
    const data = await parseJsonOrThrow<{ correctiveActions: BenchmarkCorrectiveAction[] }>(res, 'Failed to load corrective actions');
    return data.correctiveActions || [];
  },

  async createCorrectiveAction(componentId: string, payload: any): Promise<BenchmarkCorrectiveAction> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/corrective-actions`,
      { method: 'POST', body: JSON.stringify(payload) }
    );
    const data = await parseJsonOrThrow<{ correctiveAction: BenchmarkCorrectiveAction }>(res, 'Failed to create corrective action');
    return data.correctiveAction;
  },

  async revalidateCorrectiveAction(actionId: string): Promise<{ action: BenchmarkCorrectiveAction; comparisonRun: any }> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/corrective-actions/${encodeURIComponent(actionId)}/revalidate`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    return parseJsonOrThrow(res, 'Failed to revalidate corrective action');
  },

  async generateComponentReport(componentId: string): Promise<BenchmarkReport> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/reports/generate`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    const data = await parseJsonOrThrow<{ report: BenchmarkReport }>(res, 'Failed to generate component report');
    return data.report;
  },

  async getLatestComponentReport(componentId: string): Promise<BenchmarkReport | null> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/components/${encodeURIComponent(componentId)}/reports/latest`
    );
    if (res.status === 404) return null;
    const data = await parseJsonOrThrow<{ report: BenchmarkReport }>(res, 'Failed to fetch component report');
    return data.report;
  },

  async generateCampaignReport(campaignId: string): Promise<BenchmarkReport> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/campaigns/${encodeURIComponent(campaignId)}/reports/generate`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    const data = await parseJsonOrThrow<{ report: BenchmarkReport }>(res, 'Failed to generate campaign report');
    return data.report;
  },

  async getLatestCampaignReport(campaignId: string): Promise<BenchmarkReport | null> {
    const res = await jsonFetch(
      `${API_BASE_URL}/api/benchmark/campaigns/${encodeURIComponent(campaignId)}/reports/latest`
    );
    if (res.status === 404) return null;
    const data = await parseJsonOrThrow<{ report: BenchmarkReport }>(res, 'Failed to fetch campaign report');
    return data.report;
  },
};
