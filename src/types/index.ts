// ─── Page Navigation ────────────────────────────────────────────────
export type PageId =
  | 'dashboard'
  | 'projects'
  | 'copilot'
  | 'engineering'
  | 'cad-workspace'
  | 'workspace'
  | 'files'
  | 'analysis'
  | 'materials'
  | 'resources'
  | 'process-planning'
  | 'cnc-simulation'
  | 'calculations'
  | 'tolerances'
  | 'gdt'
  | 'fatigue'
  | 'bearings'
  | 'connections'
  | 'gears'
  | 'vibration'
  | 'reports'
  | 'settings'
  | 'products'
  | 'boms'
  | 'industrial-pilot'
  | 'benchmark-validation'
  | 'production'
  | 'quality'
  | 'inventory'
  | 'procurement'
  | 'sales'
  | 'maintenance';

// ─── Manufacturing & BOM ────────────────────────────────────────────
export * from './manufacturing.js';

// ─── Materials ──────────────────────────────────────────────────────
export type IsoMaterialGroup = 'P' | 'M' | 'K' | 'N' | 'S' | 'H';

export interface MaterialMachiningProfileDTO {
  id: string;
  materialId: string;
  isoGroup: IsoMaterialGroup | null;
  conditionLabel: string;
  hardnessMinHb: number | null;
  hardnessMaxHb: number | null;
  machinabilityIndex: number | null;
  machinabilityReferenceMethod: string | null;
  specificCuttingForceKc11Nmm2: number | null;
  kcMcExponent: number | null;
  specificCuttingForceConditions: string | null;
  recCuttingSpeedMinMMin: number | null;
  recCuttingSpeedMaxMMin: number | null;
  recFeedMinMmRev: number | null;
  recFeedMaxMmRev: number | null;
  recDocMinMm: number | null;
  recDocMaxMm: number | null;
  recommendedCoolant: string | null;
  sourceId: string | null;
  sourceType: string;
  verificationStatus: string;
  notes: string | null;
}

export interface ResourceSourceSummaryDTO {
  id: string;
  sourceName: string;
  sourceType: string;
  referenceUrl: string | null;
  documentId: string | null;
  publicationDate: string | null;
  retrievalDate: string | null;
  conditions: string | null;
  verificationStatus: string;
  // Phase 6 provenance detail
  organization?: string | null;
  title?: string | null;
  standardDesignation?: string | null;
  tableSection?: string | null;
  grade?: string | null;
  conditionLabel?: string | null;
  productForm?: string | null;
  accessDate?: string | null;
  applicabilityNotes?: string | null;
}

export interface MaterialPropertyDTO {
  id: string;
  materialId: string;
  propertyKey: string;
  label: string;
  value: number | null;
  valueMin: number | null;
  valueMax: number | null;
  designValue: number | null;
  unit: string;
  basis: 'minimum_specified' | 'typical' | 'range' | 'maximum_specified' | 'user_provided' | 'estimated' | 'not_applicable';
  provenanceTier: 'verified' | 'manufacturer' | 'user' | 'estimated';
  sourceId: string | null;
  source: ResourceSourceSummaryDTO | null;
  conditionLabel: string | null;
  productForm: string | null;
  sizeRange: string | null;
  temperatureC: number | null;
  isDesignBasis: boolean;
  revision: number;
  notes: string | null;
}

export interface MaterialPriceDTO {
  id: string;
  materialId: string;
  amount: number;
  currency: string;
  priceUnit: 'per_kg' | 'per_m' | 'per_piece' | 'per_tonne';
  supplier: string | null;
  location: string | null;
  sourceId: string | null;
  quotationDate: string | null;
  productForm: string | null;
  availabilityStatus: 'available' | 'unavailable' | 'unknown';
  notes: string | null;
}

export interface MaterialCompletenessDTO {
  /** Property keys with a current sourced value. */
  availableProperties: string[];
  /** Canonical property keys with no current value (explicitly missing). */
  missingProperties: string[];
  /** Property keys explicitly not applicable (e.g. gray-iron yield). */
  notApplicableProperties: string[];
  /** Whether the design-basis yield can support a verified PASS. */
  yieldPassEligible: boolean;
  yieldBasis: string | null;
  yieldProvenanceTier: string | null;
  yieldSizeRange?: string | null;
  yieldSource?: string | null;
  /** Shaft-required properties that are missing (blocks yield-based PASS). */
  shaftBlockers: string[];
}

export interface Material {
  id: string;
  workspaceId?: string | null;
  name: string;
  category: string;
  /** Null when the property is missing/not applicable — never an invented placeholder. */
  yieldStrength: number | null;      // MPa
  tensileStrength: number | null;    // MPa
  density: number | null;            // kg/m³
  elasticModulus: number | null;     // GPa
  poissonsRatio: number | null;
  thermalExpansion?: number | null;   // µm/(m·°C)
  costCategory: 'Low' | 'Medium' | 'High' | 'Very High';
  description: string;

  // Metallurgical Intelligence, Manufacturing Properties & Traceability (Phase 2)
  grade?: string | null;
  designation?: string;           // UNS designation (e.g. 'G41400', 'A96061')
  standardDesignation?: string | null;
  manufacturerOrSupplier?: string | null;
  condition?: string;             // Heat treat/temper state (e.g. 'Normalized & Tempered')
  heatTreatmentConditions?: string | null;
  suitableProcesses?: string[];
  specification?: string;         // Standard specification (e.g. 'ASTM A29 / ASTM A322')
  shearModulus?: number | null;   // GPa
  hardnessHB?: number | null;     // Brinell Hardness (HBW)
  hardnessHRC?: number | null;    // Rockwell C Hardness
  hardnessHV?: number | null;     // Vickers Hardness
  thermalConductivityWmK?: number | null;
  specificHeatJKgK?: number | null;
  maxOperatingTempC?: number | null;
  isoMaterialGroup?: IsoMaterialGroup | null;
  machinabilityPercent?: number | null;
  machinabilityRating?: number | null;
  machinabilityMethod?: string | null;
  verificationStatus?: 'verified' | 'draft' | 'unverified' | 'unconfigured' | 'superseded' | 'archived' | 'user_defined';
  sourceType?: string;
  sourceId?: string | null;
  source?: ResourceSourceSummaryDTO | null;
  sourceCitation?: string;
  machiningProfiles?: MaterialMachiningProfileDTO[];
  // Phase 6 Materials Intelligence
  family?: string | null;
  productForm?: string | null;
  temper?: string | null;
  propertyVersion?: number;
  properties?: MaterialPropertyDTO[];
  prices?: MaterialPriceDTO[];
  completeness?: MaterialCompletenessDTO;
  assumptions?: string[];
  limitations?: string[];
  resourceOrigin?: 'system' | 'user';
  isArchived?: boolean;
  archivedAt?: string | null;
  revisionCount?: number;
}

/** A material whose core engineering values are all present (non-null). */
export type CompleteMaterial = Material & {
  yieldStrength: number;
  tensileStrength: number;
  density: number;
  elasticModulus: number;
};

export function missingMaterialFields(m: Material): string[] {
  const missing: string[] = [];
  if (m.yieldStrength === null || m.yieldStrength === undefined) missing.push('yieldStrength');
  if (m.tensileStrength === null || m.tensileStrength === undefined) missing.push('tensileStrength');
  if (m.density === null || m.density === undefined) missing.push('density');
  if (m.elasticModulus === null || m.elasticModulus === undefined) missing.push('elasticModulus');
  return missing;
}

export function isCompleteMaterial(m: Material): m is CompleteMaterial {
  return missingMaterialFields(m).length === 0;
}

// ─── Design Parameters ─────────────────────────────────────────────
export interface DesignParameters {
  materialId: string;
  diameter: number;           // mm
  length: number;             // mm
  torque: number;             // Nm
  force: number;              // N
  rpm: number;
  safetyFactor: number;
  temperature: number;        // °C
  criterion?: 'Von Mises' | 'Tresca';
  deflectionLimitRatio?: number; // e.g. 1000 for L/1000
}

// ─── Analysis ───────────────────────────────────────────────────────
export interface AnalysisResult {
  vonMisesStress: number;     // MPa
  yieldStrength: number;      // MPa
  /** Null when no load is applied: FoS is undefined, never a sentinel. */
  factorOfSafety: number | null;
  maxDeflection: number;      // mm
  torqueCapacity: number;     // Nm
  fatigueLife: number;        // cycles
  shearStress: number;        // MPa
  bendingStress: number;      // MPa
  equivalentStress?: number;  // MPa (under selected criterion)
  criterion?: 'Von Mises' | 'Tresca';
  minRequiredDiameterMm?: number;
  status: 'pass' | 'warning' | 'fail';
  statusMessage: string;
}

export interface StressDistributionPoint {
  position: number;           // mm from left end
  vonMises: number;           // MPa
  shear: number;              // MPa
  bending: number;            // MPa
}

export interface FatigueCurvePoint {
  cycles: number;
  stress: number;             // MPa
}

// ─── Component Selection in 3D CAD ─────────────────────────────────
export interface ComponentSelection {
  id: 'shaft' | 'bearing-left' | 'bearing-right' | 'gear' | 'keyway';
  name: string;
  type: string;
  material: string;
  status: 'pass' | 'warning' | 'review';
  specs: Record<string, string>;
  suggestedPrompt: string;
}

// ─── Engineering Warnings ──────────────────────────────────────────
export interface EngineeringWarning {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  reason: string;
  affectedParameter: string;
  currentValue: string;
  requiredValue: string;
  recommendedAction: string;
  autoFixValue?: Partial<DesignParameters>;
  applied?: boolean;
}

// ─── Design Optimization ───────────────────────────────────────────
export type OptimizationObjective =
  | 'weight'
  | 'cost'
  | 'strength'
  | 'fatigue'
  | 'balanced';

export interface OptimizationOption {
  id: string;
  title: string;
  tag: string;
  diameter: number;
  materialId: string;
  materialName: string;
  weightKg: number;
  safetyFactor: number;
  costCategory: string;
  fatigueLifeCycles: string;
  tradeOffSummary: string;
  isRecommended?: boolean;
}

// ─── AI Design Reasoning Chain ──────────────────────────────────────
export interface ReasoningStep {
  stage: 'REQUIREMENT' | 'CALCULATION' | 'MATERIAL' | 'SAFETY CHECK' | 'RECOMMENDATION';
  summary: string;
  details: string;
  expanded?: boolean;
}

export interface EngineeringResult {
  tool: string;
  inputs: Record<string, any>;
  outputs: Record<string, any>;
}

// ─── Copilot Chat ───────────────────────────────────────────────────
export type MessageType =
  | 'explanation'
  | 'calculation'
  | 'recommendation'
  | 'warning'
  | 'general';

export type AgentOperationState =
  | 'Thinking'
  | 'Waiting for Information'
  | 'Waiting for Approval'
  | 'Executing'
  | 'Completed'
  | 'Failed';

export interface ToolExecutionLogEntry {
  tool: string;
  category?: string;
  permission: 'READ_ONLY' | 'REVERSIBLE' | 'HIGH_IMPACT';
  status: 'attempted' | 'awaiting_approval' | 'approved' | 'rejected' | 'executed' | 'success' | 'failed';
  approvalRequestId?: string;
  timestamp: string;
  durationMs?: number;
}

export interface ProposedEngineeringChange {
  type: 'proposed_dimension_change' | 'proposed_material_change' | 'proposed_geometry_update' | 'high_impact_operation';
  approvalRequestId?: string;
  toolName?: string;
  status?: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  title: string;
  description: string;
  permission: 'READ_ONLY' | 'REVERSIBLE' | 'HIGH_IMPACT';
  requiresApproval: boolean;
  parameter?: string;
  currentValue?: any;
  proposedValue?: any;
  unit?: string;
  changes?: { field: string; current: any; proposed: any; unit?: string }[];
  payload?: any;
  approved?: boolean;
  rejected?: boolean;
}

export interface EngineeringRequirementsSummary {
  identified: Record<string, any>;
  missing: string[];
  assumptions?: string[];
}

export interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  type?: MessageType;
  structuredData?: { label: string; value: string }[];
  actions?: CopilotAction[];
  action?: any;
  operationState?: AgentOperationState;
  toolExecutionLogs?: ToolExecutionLogEntry[];
  requirements?: EngineeringRequirementsSummary;
  proposedChange?: ProposedEngineeringChange;
  reasoningChain?: ReasoningStep[];
  saved?: boolean;
  engineeringResult?: any;
  workflowSnapshot?: any;
  verificationSummary?: any;
  deepLinks?: Array<{ label: string; page: string; tab?: string; entityId?: string }>;
  provider?: 'gemini' | 'openai' | 'offline';
  providerStatus?: string;
  model?: string;
}

export interface ProviderStatusInfo {
  provider: 'gemini' | 'openai' | 'offline';
  status: 'connected' | 'failed' | 'offline' | 'unconfigured';
  displayStatus: string;
  model: string;
  verified?: boolean;
  details?: string;
  error?: string;
  lastChecked?: string;
}

export interface CopilotAction {
  label: string;
  type: 'apply' | 'analyze' | 'explain' | 'optimize';
  icon?: string;
  payload?: any;
}

export interface ConversationThread {
  id: string;
  title: string;
  createdAt: string;
  messages: CopilotMessage[];
}

// ─── File Upload & Spec Extraction ─────────────────────────────────
export interface UploadedEngineeringFile {
  id: string;
  name: string;
  fileType: 'cad' | 'pdf' | 'image' | 'spec';
  fileSize: string;
  uploadedAt: string;
  status: 'uploading' | 'analyzing' | 'extracted';
  extractedSpecs?: {
    torque?: number;
    rpm?: number;
    safetyFactor?: number;
    recommendedMaterial?: string;
    diameterMin?: number;
    operatingTemp?: number;
    notes?: string;
  };
}

// ─── Natural Language Problem Parsing ──────────────────────────────
export interface ParsedProblemRequirements {
  rawText: string;
  torque?: number;
  rpm?: number;
  safetyFactor?: number;
  diameter?: number;
  length?: number;
  material?: string;
  force?: number;
  ready: boolean;
}

// ─── Project Components, Revisions & Persistent Analyses ──────────────
export interface ProjectComponentDTO {
  id: string;
  projectId: string;
  parentComponentId: string | null;
  componentType: string;
  componentName: string;
  componentCode: string | null;
  description: string;
  activeRevision: string;
  status: string;
  geometryData: Record<string, any>;
  materialId: string | null;
  dimensions: Record<string, any>;
  configuration: Record<string, any>;
  sortOrder: number;
  isVisible: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ComponentRevisionDTO {
  id: string;
  projectId: string;
  componentId: string;
  revisionCode: string;
  revisionStatus: 'DRAFT' | 'RELEASED' | 'OBSOLETE';
  parameters: Record<string, any>;
  geometryData: Record<string, any>;
  materialId: string | null;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface AnalysisRunDTO {
  id: string;
  projectId: string;
  componentId: string | null;
  componentRevision: string | null;
  projectVersionId: string | null;
  analysisType: string;
  calculationEngineVersion: string;
  calculationMethod: string | null;
  source: string;
  assumptions: string[];
  materialSnapshot: Record<string, any>;
  inputsSnapshot: Record<string, any>;
  resultsSnapshot: Record<string, any>;
  status: 'running' | 'pass' | 'warning' | 'fail' | 'error';
  isOutdated: boolean;
  isStale?: boolean;
  staleReasons?: string[];
  overallSummary: string | null;
  startedAt: string;
  completedAt: string | null;
  requestedBy: string | null;
  metrics?: any[];
}

// ─── Project (with Memory) ──────────────────────────────────────────
export interface ProjectRequirementSpecification {
  name: string;
  value: string;
  unit?: string;
}

export interface ProjectRequirements {
  summary: string;
  specifications: ProjectRequirementSpecification[];
  constraints: string[];
}

export interface Project {
  id: string;
  name: string;
  description: string;
  type: string;
  engineeringCategory?: string;
  status: 'Draft' | 'Active' | 'In Progress' | 'Review' | 'Completed' | 'Approved' | 'Archived' | string;
  progress: number;           // 0-100
  lastModified: string;
  created: string;
  parameters: DesignParameters;
  requirements?: ProjectRequirements;
  tags: string[];
  currentVersion?: string;
  optimisticVersion?: number;
  projectCode?: string;
  lastOpenedAt?: string;
  componentCount?: number;
  fileCount?: number;
  reportCount?: number;
  lastAnalysisStatus?: string | null;
  lastAnalysisAt?: string | null;
  deletedAt?: string | null;
  conversations?: ConversationThread[];
  activeThreadId?: string;
  uploadedFiles?: UploadedEngineeringFile[];
  notes?: string[];
}

// ─── Dashboard ──────────────────────────────────────────────────────
export interface ActivityItem {
  id: string;
  type: 'analysis' | 'design' | 'recommendation' | 'warning' | 'material';
  title: string;
  description: string;
  timestamp: string;
  status?: 'pass' | 'warning' | 'fail' | 'info';
}

export interface DesignWarning {
  id: string;
  severity: 'warning' | 'critical';
  title: string;
  description: string;
  project: string;
}

// ─── Report ─────────────────────────────────────────────────────────
export interface ReportSection {
  id: string;
  title: string;
  content: string;
  icon: string;
}

// ─── Design Version History ─────────────────────────────────────────
export interface DesignVersion {
  id: string;
  projectId?: string;
  version: string;
  label: string;
  timestamp: string;
  createdAt?: string;
  author: string;
  parameters: DesignParameters;
  materialId?: string;
  materialName: string;
  factorOfSafety: number;
  status: 'pass' | 'warning' | 'fail';
  notes: string;
  calculationSummary?: string;
}


