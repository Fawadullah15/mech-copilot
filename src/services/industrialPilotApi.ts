import { API_BASE_URL, authorizedFetch } from './authApi';

export interface PilotOrganization {
  id: string;
  name: string;
  companyCode: string;
  siteLocation: string;
  headquarters?: string | null;
  contactEmail: string;
  status: string;
  confidentialityLevel: string;
  createdAt: string;
}

export interface PilotSite {
  id: string;
  organizationId: string;
  name: string;
  facilityCode: string;
  address: string;
  facilityLead: string;
  createdAt: string;
}

export interface PilotEngineer {
  id: string;
  organizationId: string;
  siteId?: string | null;
  userId?: string | null;
  name: string;
  email: string;
  role: string;
  credentials?: string | null;
  createdAt: string;
}

export interface PilotMachine {
  id: string;
  organizationId: string;
  siteId?: string | null;
  machineResourceId?: string | null;
  manufacturer: string;
  model: string;
  serialNumber?: string | null;
  cncController: string;
  axisCount: number;
  travelXMm: number;
  travelYMm: number;
  travelZMm: number;
  maxSpindleRpm: number;
  ratedPowerKw: number;
  ratedTorqueNm: number;
  toolMagazineCapacity: number;
  kinematicsType: string;
  machineLocation?: string | null;
  specificationSource: string;
  sourceDocument?: string | null;
  verificationStatus: string;
  measuredTravels?: any | null;
  measuredPowerCurve?: any | null;
  calibrationDate?: string | null;
  calibratedBy?: string | null;
  notes?: string | null;
  createdAt: string;
}

export interface PilotToolingProfile {
  id: string;
  organizationId: string;
  toolResourceId?: string | null;
  manufacturer: string;
  model: string;
  toolType: string;
  nominalDiameterMm: number;
  fluteCount: number;
  cuttingLengthMm: number;
  overallLengthMm: number;
  toolMaterial: string;
  coating?: string | null;
  holderModel: string;
  holderGaugeLengthMm: number;
  clampingType: string;
  physicalMeasuredRunoutUm?: number | null;
  physicalMeasuredDiameterMm?: number | null;
  physicalMeasuredGaugeLengthMm?: number | null;
  measurementInstrument?: string | null;
  measurementDate?: string | null;
  inspectorId?: string | null;
  verificationStatus: string;
  createdAt: string;
}

export interface PilotWorkholdingProfile {
  id: string;
  organizationId: string;
  manufacturer: string;
  model: string;
  fixtureType: string;
  jawWidthMm: number;
  jawOpeningMm: number;
  jawHeightMm: number;
  clampingForceKn: number;
  datumXOffsetMm: number;
  datumYOffsetMm: number;
  datumZOffsetMm: number;
  verifiedDimensions?: any | null;
  inspectionCertificate?: string | null;
  verificationStatus: string;
  createdAt: string;
}

export interface PilotMaterialQuotation {
  id: string;
  organizationId: string;
  materialId?: string | null;
  materialStandard: string;
  materialGrade: string;
  materialCondition?: string | null;
  millCertificateType?: string | null;
  heatLotNumber?: string | null;
  supplierName: string;
  supplierCountry: string;
  currency: string;
  unitPrice: number;
  unitMeasure: string;
  minOrderQty?: number | null;
  quotationReference: string;
  quotationDate: string;
  validityEndDate: string;
  sourceDocumentPath?: string | null;
  verificationStatus: string;
  createdAt: string;
}

export interface PilotValidationDataset {
  id: string;
  organizationId: string;
  projectId: string;
  datasetCode: string;
  partName: string;
  partNumber: string;
  revision: string;
  cadFileId?: string | null;
  camFileId?: string | null;
  pilotMachineId?: string | null;
  pilotToolingIds: string[];
  pilotWorkholdingId?: string | null;
  pilotQuotationId?: string | null;
  stockDimensions?: { lengthX: number; widthY: number; heightZ: number } | null;
  cadFileChecksum?: string | null;
  camFileChecksum?: string | null;
  status: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScorecardRecord {
  id: string;
  datasetId: string;
  discipline: string;
  parameterKey: string;
  parameterName: string;
  unit: string;
  predictedValue: number | null;
  predictedText: string | null;
  referenceValue: number | null;
  referenceText: string | null;
  referenceSource: string;
  differenceAbsolute?: number | null;
  differencePercentage?: number | null;
  absoluteDifference?: number | null;
  percentageDifference?: number | null;
  acceptanceTolerancePct: number | null;
  status: 'PASS' | 'PASS_WITH_LIMITATIONS' | 'FAIL' | 'NEEDS_ENGINEER_REVIEW' | 'NOT_TESTED' | 'INSUFFICIENT_DATA';
  engineerAssessment: string | null;
  evaluatedAt: string;
}

export interface DisciplineSummary {
  discipline: string;
  totalChecks: number;
  passCount: number;
  passWithLimitationsCount: number;
  failCount: number;
  needsReviewCount: number;
  notTestedCount: number;
  insufficientDataCount: number;
  overallStatus: string;
}

export interface ProductionObservation {
  id: string;
  datasetId: string;
  pilotMachineId?: string | null;
  observationDate: string;
  batchQuantity: number;
  actualSetupTimeMin: number;
  actualMachiningTimeMin: number;
  actualCycleTimeMin: number;
  actualToolChangeTimeMin?: number | null;
  actualMaterialConsumedKg?: number | null;
  actualSetupsCount: number;
  actualScrapQuantity: number;
  actualToolingWearNotes?: string | null;
  cmmInspectionResults?: any | null;
  machineUtilizationPct?: number | null;
  recordedBy: string;
  observationSource: string;
  createdAt: string;
}

export interface ProductionComparison {
  datasetId: string;
  totalObservations?: number;
  totalBatchesRecorded?: number;
  totalPartsProduced?: number;
  totalScrapQuantity?: number;
  averageScrapRatePct?: number;
  averageUtilizationPct?: number | null;
  findingsSummary?: string;
  toolingObservations?: string[];
  metrics: Array<{
    name?: string;
    metricKey?: string;
    metricLabel?: string;
    unit: string;
    predictedValue: number;
    observedValue?: number;
    actualObservedAverage?: number;
    difference: number;
    percentageDelta?: number;
    percentageDeviation?: number;
    varianceAssessment?: 'WITHIN_NORMAL_VARIANCE' | 'ACCEPTABLE_DEVIATION' | 'SIGNIFICANT_DEVIATION' | 'UNACCEPTABLE_DISCREPANCY';
    trendDirection?: 'underestimated' | 'overestimated' | 'accurate';
    observationCount?: number;
    measurementSources?: string[];
  }>;
  findings?: string[];
}

export interface EngineerReview {
  id: string;
  datasetId: string;
  reviewerId: string;
  reviewerName: string;
  reviewRole: string;
  decision: string;
  comments: string;
  technicalFindings?: any | null;
  evidenceReferences: string[];
  analysisVersion: number;
  reviewedAt: string;
}

export interface SafetyRelease {
  id: string;
  datasetId: string;
  releaseStage: string;
  status: string;
  safetyWarnings: string[];
  riskMitigations: string[];
  reviewerId: string;
  decisionNotes?: string | null;
  digitalFingerprint: string;
  createdAt: string;
}

export interface PilotReport {
  id: string;
  datasetId: string;
  organizationId: string;
  reportTitle: string;
  pilotDecision: string;
  reportMarkdown: string;
  reportChecksumSha256: string;
  generatedBy: string;
  generatedAt: string;
}

export const industrialPilotApi = {
  // Organizations & Sites
  async getOrganizations(): Promise<PilotOrganization[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/organizations`);
    const data = await res.json();
    return data.organizations || [];
  },

  async createOrganization(payload: Partial<PilotOrganization>): Promise<PilotOrganization> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/organizations`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create organization');
    return data.organization;
  },

  async getSites(orgId: string): Promise<PilotSite[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/sites?orgId=${encodeURIComponent(orgId)}`);
    const data = await res.json();
    return data.sites || [];
  },

  async createSite(payload: any): Promise<PilotSite> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/sites`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create site');
    return data.site;
  },

  // Engineers
  async getEngineers(orgId: string): Promise<PilotEngineer[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/engineers?orgId=${encodeURIComponent(orgId)}`);
    const data = await res.json();
    return data.engineers || [];
  },

  async registerEngineer(payload: any): Promise<PilotEngineer> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/engineers`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to register engineer');
    return data.engineer;
  },

  // Machines
  async getMachines(orgId: string): Promise<PilotMachine[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/machines?orgId=${encodeURIComponent(orgId)}`);
    const data = await res.json();
    return data.machines || [];
  },

  async registerMachine(payload: any): Promise<PilotMachine> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/machines`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to register machine');
    return data.machine;
  },

  // Tooling
  async getTooling(orgId: string): Promise<PilotToolingProfile[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/tooling?orgId=${encodeURIComponent(orgId)}`);
    const data = await res.json();
    return data.tooling || [];
  },

  async registerTooling(payload: any): Promise<PilotToolingProfile> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/tooling`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to register tooling');
    return data.tooling;
  },

  // Workholding
  async getWorkholding(orgId: string): Promise<PilotWorkholdingProfile[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/workholding?orgId=${encodeURIComponent(orgId)}`);
    const data = await res.json();
    return data.workholding || [];
  },

  async registerWorkholding(payload: any): Promise<PilotWorkholdingProfile> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/workholding`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to register workholding');
    return data.workholding;
  },

  // Quotations
  async getQuotations(orgId: string): Promise<PilotMaterialQuotation[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/quotations?orgId=${encodeURIComponent(orgId)}`);
    const data = await res.json();
    return data.quotations || [];
  },

  async createQuotation(payload: any): Promise<PilotMaterialQuotation> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/quotations`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create quotation');
    return data.quotation;
  },

  // Datasets
  async getDatasets(orgId?: string): Promise<PilotValidationDataset[]> {
    const url = orgId ? `${API_BASE_URL}/api/pilot/datasets?orgId=${encodeURIComponent(orgId)}` : `${API_BASE_URL}/api/pilot/datasets`;
    const res = await authorizedFetch(url);
    const data = await res.json();
    return data.datasets || [];
  },

  async getDatasetById(id: string): Promise<PilotValidationDataset> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(id)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Dataset not found');
    return data.dataset;
  },

  async createDataset(payload: any): Promise<PilotValidationDataset> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create dataset');
    return data.dataset;
  },

  // Scorecard
  async getScorecard(datasetId: string): Promise<{ records: ScorecardRecord[]; summaries: DisciplineSummary[] }> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/scorecard`);
    const data = await res.json();
    return { records: data.records || [], summaries: data.summaries || [] };
  },

  async evaluateRecord(datasetId: string, payload: any): Promise<ScorecardRecord> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/evaluate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to evaluate record');
    return data.evaluation;
  },

  // Observations
  async getObservations(datasetId: string): Promise<ProductionObservation[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/observations`);
    const data = await res.json();
    return data.observations || [];
  },

  async recordObservation(datasetId: string, payload: any): Promise<ProductionObservation> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/observations`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to record observation');
    return data.observation;
  },

  async compareObservations(datasetId: string, predictedEstimates: any): Promise<ProductionComparison> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/compare`, {
      method: 'POST',
      body: JSON.stringify({ predictedEstimates }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to compare observations');
    return data.comparison;
  },

  // Reviews
  async getReviews(datasetId: string): Promise<EngineerReview[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/reviews`);
    const data = await res.json();
    return data.reviews || [];
  },

  async submitReview(datasetId: string, payload: any): Promise<EngineerReview> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/reviews`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to submit review');
    return data.review;
  },

  // Safety Releases
  async getSafetyReleases(datasetId: string): Promise<SafetyRelease[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/safety-releases`);
    const data = await res.json();
    return data.safetyReleases || [];
  },

  async submitSafetyRelease(datasetId: string, payload: any): Promise<SafetyRelease> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/safety-releases`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to submit safety release');
    return data.safetyRelease;
  },

  // Reports
  async generateReport(datasetId: string): Promise<PilotReport> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/generate-report`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to generate pilot report');
    return data.report;
  },

  async getReport(datasetId: string): Promise<PilotReport | null> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/datasets/${encodeURIComponent(datasetId)}/report`);
    if (res.status === 404) return null;
    const data = await res.json();
    return data.report || null;
  },

  // Prompt 20: Partner Onboarding, Data Intake, Guided Evaluation & Evidence Readiness
  async getOnboardingWorkflows(): Promise<any[]> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/onboarding`);
    const data = await res.json();
    return data.onboardings || [];
  },

  async createOnboardingWorkflow(payload: any): Promise<any> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/onboarding`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to create onboarding workflow');
    return data.onboarding;
  },

  async authorizeOnboardingWorkflow(id: string, authorized: boolean, dataSharingTerms?: string): Promise<any> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/onboarding/${encodeURIComponent(id)}/authorize`, {
      method: 'POST',
      body: JSON.stringify({ authorized, dataSharingTerms }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to authorize onboarding workflow');
    return data.onboarding;
  },

  async transitionOnboardingWorkflow(id: string, targetStatus: string, notes?: string): Promise<any> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/onboarding/${encodeURIComponent(id)}/transition`, {
      method: 'POST',
      body: JSON.stringify({ targetStatus, notes }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to transition onboarding workflow');
    return data.onboarding;
  },

  async getIntakeSubmissions(orgId?: string): Promise<any[]> {
    const qs = orgId ? `?orgId=${encodeURIComponent(orgId)}` : '';
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/intake${qs}`);
    const data = await res.json();
    return data.submissions || [];
  },

  async submitIntakeFile(payload: any): Promise<any> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/intake`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to submit partner intake file');
    return data.submission;
  },

  async reviewIntakeSubmission(id: string, reviewStatus: string, reviewerNotes?: string): Promise<any> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/intake/${encodeURIComponent(id)}/review`, {
      method: 'POST',
      body: JSON.stringify({ reviewStatus, reviewerNotes }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to review intake submission');
    return data.submission;
  },

  async getComponentEvaluations(orgId?: string): Promise<any[]> {
    const qs = orgId ? `?orgId=${encodeURIComponent(orgId)}` : '';
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/evaluations${qs}`);
    const data = await res.json();
    return data.evaluations || [];
  },

  async createComponentEvaluation(payload: any): Promise<any> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/evaluations`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to register component evaluation');
    return data.evaluation;
  },

  async approveComponentEvaluation(id: string, approvalNotes?: string, allowWithLimitations = true): Promise<any> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/evaluations/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ approvalNotes, allowWithLimitations }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to approve component evaluation');
    return data.evaluation;
  },

  async generateComponentEvaluationReport(id: string): Promise<any> {
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/evaluations/${encodeURIComponent(id)}/report`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to generate component evaluation report');
    return data;
  },

  async getEvidenceReadiness(orgId?: string): Promise<any> {
    const qs = orgId ? `?orgId=${encodeURIComponent(orgId)}` : '';
    const res = await authorizedFetch(`${API_BASE_URL}/api/pilot/evidence-readiness${qs}`);
    const data = await res.json();
    return data.summary || null;
  },
};
