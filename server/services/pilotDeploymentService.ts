import { createHash, randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../db/client.js';
import { recordAuditEvent } from './auditService.js';
import { industrialPilotService } from './industrialPilotService.js';

export type OnboardingStatus =
  | 'DRAFT'
  | 'DATA_REQUESTED'
  | 'DATA_RECEIVED'
  | 'UNDER_REVIEW'
  | 'READY_FOR_EVALUATION'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'COMPLETED';

export type IntakeEvidenceCategory =
  | 'CAD_MODEL'
  | 'ENGINEERING_DRAWING'
  | 'MATERIAL_CERTIFICATE'
  | 'CMM_INSPECTION_REPORT'
  | 'MACHINE_SPECIFICATION'
  | 'TOOLING_INVENTORY'
  | 'INDEPENDENT_CALCULATION'
  | 'NC_GCODE'
  | 'PRODUCTION_CYCLE_RECORD'
  | 'COST_QUOTATION_RECORD';

export type SourceOrigin = 'GENUINE_PARTNER' | 'SYNTHETIC_TEST';
export type IntakeReviewStatus = 'PENDING_REVIEW' | 'ACCEPTED' | 'REJECTED' | 'INCOMPLETE';

export type EvaluationStageStatus =
  | 'NOT_STARTED'
  | 'AWAITING_INPUT'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_WARNINGS'
  | 'FAILED'
  | 'REQUIRES_ENGINEER_REVIEW';

export interface EvaluationStageRecord {
  key: string;
  order: number;
  title: string;
  status: EvaluationStageStatus;
  notes?: string | null;
  evidenceIds?: string[];
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export interface AcceptanceCriteriaConfig {
  maxMassVolumeErrorPct: number;
  maxDimensionalErrorPct: number;
  maxCycleTimeErrorPct: number;
  maxEngineeringCalcErrorPct: number;
  requireCmmOrDrawingForDimensional: boolean;
  requireMaterialCertForValidation: boolean;
  requireEngineerSignoff: boolean;
}

export const DEFAULT_PILOT_ACCEPTANCE_CRITERIA: AcceptanceCriteriaConfig = {
  maxMassVolumeErrorPct: 2.0,
  maxDimensionalErrorPct: 1.0,
  maxCycleTimeErrorPct: 15.0,
  maxEngineeringCalcErrorPct: 5.0,
  requireCmmOrDrawingForDimensional: true,
  requireMaterialCertForValidation: true,
  requireEngineerSignoff: true,
};

export const SUPPORTED_INTAKE_EXTENSIONS = new Set([
  '.step',
  '.stp',
  '.iges',
  '.igs',
  '.stl',
  '.obj',
  '.dxf',
  '.nc',
  '.ngc',
  '.tap',
  '.gcode',
  '.mpf',
  '.cnc',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.csv',
  '.json',
  '.xlsx',
]);

export const REQUIRED_COMPONENT_EVIDENCE: IntakeEvidenceCategory[] = [
  'CAD_MODEL',
  'ENGINEERING_DRAWING',
  'MATERIAL_CERTIFICATE',
  'CMM_INSPECTION_REPORT',
  'INDEPENDENT_CALCULATION',
  'MACHINE_SPECIFICATION',
];

export const EVALUATION_STAGE_DEFINITIONS: Array<{ key: string; order: number; title: string }> = [
  { key: 'partner_component_registration', order: 1, title: 'Partner Component Registration' },
  { key: 'engineering_requirements_capture', order: 2, title: 'Engineering Requirements & Boundary Conditions' },
  { key: 'cad_drawing_upload', order: 3, title: 'CAD & Engineering Drawing Intake' },
  { key: 'opencascade_brep_processing', order: 4, title: 'OpenCASCADE B-Rep Geometry Processing' },
  { key: 'feature_recognition', order: 5, title: 'Manufacturing Feature Recognition' },
  { key: 'dfm_inspection', order: 6, title: 'DFM & Manufacturability Inspection' },
  { key: 'machine_tooling_suitability', order: 7, title: 'Machine & Tooling Suitability Check' },
  { key: 'process_plan_generation', order: 8, title: 'Process Plan & Setup Sequencing' },
  { key: 'cam_gcode_inspection', order: 9, title: 'CAM / G-Code Inspection' },
  { key: 'cnc_simulation_collision_check', order: 10, title: 'CNC Simulation & Collision Verification' },
  { key: 'engineering_calculations', order: 11, title: 'Engineering Calculations & Analytical Checks' },
  { key: 'independent_reference_comparison', order: 12, title: 'Independent Reference Comparison' },
  { key: 'deviation_root_cause_review', order: 13, title: 'Deviation & Root-Cause Review' },
  { key: 'engineer_signoff', order: 14, title: 'Human Engineer Sign-off' },
  { key: 'corrective_action_tracking', order: 15, title: 'Corrective Action Tracking' },
  { key: 'partner_evaluation_report', order: 16, title: 'Partner Evaluation Report Generation' },
];

export class PilotDeploymentError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'PILOT_DEPLOYMENT_ERROR') {
    super(message);
    this.name = 'PilotDeploymentError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function assertRoleAllowed(actorRole: string | undefined, forbiddenRoles: string[], action: string): void {
  const normalized = String(actorRole || '').toLowerCase();
  if (forbiddenRoles.includes(normalized)) {
    throw new PilotDeploymentError(
      `Role '${normalized || 'unknown'}' is not permitted to ${action}. Human engineer or admin approval is required.`,
      403,
      'ROLE_FORBIDDEN'
    );
  }
}

function assertWorkspaceAccess(recordWorkspaceId: string, requestWorkspaceId: string): void {
  if (recordWorkspaceId !== requestWorkspaceId) {
    throw new PilotDeploymentError(
      `Cross-workspace access denied: record belongs to workspace '${recordWorkspaceId}', not '${requestWorkspaceId}'.`,
      403,
      'WORKSPACE_ISOLATION_DENIED'
    );
  }
}

const VALID_ONBOARDING_TRANSITIONS: Record<OnboardingStatus, OnboardingStatus[]> = {
  DRAFT: ['DATA_REQUESTED', 'SUSPENDED'],
  DATA_REQUESTED: ['DATA_RECEIVED', 'UNDER_REVIEW', 'SUSPENDED'],
  DATA_RECEIVED: ['UNDER_REVIEW', 'DATA_REQUESTED', 'SUSPENDED'],
  UNDER_REVIEW: ['READY_FOR_EVALUATION', 'DATA_REQUESTED', 'SUSPENDED'],
  READY_FOR_EVALUATION: ['ACTIVE', 'UNDER_REVIEW', 'SUSPENDED'],
  ACTIVE: ['COMPLETED', 'SUSPENDED', 'UNDER_REVIEW'],
  SUSPENDED: ['DRAFT', 'DATA_REQUESTED', 'UNDER_REVIEW', 'ACTIVE'],
  COMPLETED: ['ACTIVE'],
};

export interface OnboardingWorkflowDTO {
  id: string;
  workspaceId: string;
  organizationId: string;
  companyName: string;
  factoryLocation: string | null;
  countryCode: string;
  currencyCode: string;
  status: OnboardingStatus;
  pilotAuthorized: boolean;
  authorizedBy: string | null;
  authorizedAt: string | null;
  pilotScope: string | null;
  dataSharingTerms: string | null;
  unitSystem: string;
  measurementStandards: string[];
  capabilityChecklist: Record<string, boolean>;
  notes: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface IntakeSubmissionDTO {
  id: string;
  workspaceId: string;
  organizationId: string;
  onboardingId: string | null;
  componentId: string | null;
  projectId: string | null;
  fileId: string | null;
  originalFilename: string;
  fileExtension: string;
  sha256Checksum: string;
  fileSizeBytes: number;
  evidenceCategory: IntakeEvidenceCategory;
  revisionCode: string | null;
  units: string | null;
  coordinateConvention: string | null;
  sourceOrigin: SourceOrigin;
  provenanceStatus: string;
  reviewStatus: IntakeReviewStatus;
  reviewerUserId: string | null;
  reviewerNotes: string | null;
  warnings: string[];
  metadata: Record<string, unknown>;
  submittedBy: string;
  submittedAt: string;
  reviewedAt: string | null;
  isDuplicate?: boolean;
}

export interface ComponentEvaluationDTO {
  id: string;
  workspaceId: string;
  organizationId: string;
  onboardingId: string | null;
  benchmarkComponentId: string | null;
  validationDatasetId: string | null;
  projectId: string | null;
  componentName: string;
  partNumber: string | null;
  revisionCode: string;
  sourceOrigin: SourceOrigin;
  overallStatus: EvaluationStageStatus | 'VALIDATED' | 'VALIDATED_WITH_LIMITATIONS';
  stages: EvaluationStageRecord[];
  acceptanceCriteria: AcceptanceCriteriaConfig;
  missingEvidence: IntakeEvidenceCategory[];
  reportMarkdown: string | null;
  engineerApprovedBy: string | null;
  engineerApprovedAt: string | null;
  approvalNotes: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

function mapOnboardingRow(row: Record<string, unknown>): OnboardingWorkflowDTO {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    organizationId: String(row.organization_id),
    companyName: String(row.company_name),
    factoryLocation: row.factory_location ? String(row.factory_location) : null,
    countryCode: String(row.country_code || 'PK'),
    currencyCode: String(row.currency_code || 'PKR'),
    status: String(row.status) as OnboardingStatus,
    pilotAuthorized: Boolean(Number(row.pilot_authorized || 0)),
    authorizedBy: row.authorized_by ? String(row.authorized_by) : null,
    authorizedAt: row.authorized_at ? String(row.authorized_at) : null,
    pilotScope: row.pilot_scope ? String(row.pilot_scope) : null,
    dataSharingTerms: row.data_sharing_terms ? String(row.data_sharing_terms) : null,
    unitSystem: String(row.unit_system || 'SI'),
    measurementStandards: JSON.parse(String(row.measurement_standards_json || '[]')),
    capabilityChecklist: JSON.parse(String(row.capability_checklist_json || '{}')),
    notes: row.notes ? String(row.notes) : null,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapIntakeRow(row: Record<string, unknown>): IntakeSubmissionDTO {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    organizationId: String(row.organization_id),
    onboardingId: row.onboarding_id ? String(row.onboarding_id) : null,
    componentId: row.component_id ? String(row.component_id) : null,
    projectId: row.project_id ? String(row.project_id) : null,
    fileId: row.file_id ? String(row.file_id) : null,
    originalFilename: String(row.original_filename),
    fileExtension: String(row.file_extension),
    sha256Checksum: String(row.sha256_checksum),
    fileSizeBytes: Number(row.file_size_bytes || 0),
    evidenceCategory: String(row.evidence_category) as IntakeEvidenceCategory,
    revisionCode: row.revision_code ? String(row.revision_code) : null,
    units: row.units ? String(row.units) : null,
    coordinateConvention: row.coordinate_convention ? String(row.coordinate_convention) : null,
    sourceOrigin: String(row.source_origin || 'GENUINE_PARTNER') as SourceOrigin,
    provenanceStatus: String(row.provenance_status || 'PARTNER_SUBMITTED'),
    reviewStatus: String(row.review_status || 'PENDING_REVIEW') as IntakeReviewStatus,
    reviewerUserId: row.reviewer_user_id ? String(row.reviewer_user_id) : null,
    reviewerNotes: row.reviewer_notes ? String(row.reviewer_notes) : null,
    warnings: JSON.parse(String(row.warnings_json || '[]')),
    metadata: JSON.parse(String(row.metadata_json || '{}')),
    submittedBy: String(row.submitted_by),
    submittedAt: String(row.submitted_at),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
  };
}

function mapEvaluationRow(row: Record<string, unknown>): ComponentEvaluationDTO {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    organizationId: String(row.organization_id),
    onboardingId: row.onboarding_id ? String(row.onboarding_id) : null,
    benchmarkComponentId: row.benchmark_component_id ? String(row.benchmark_component_id) : null,
    validationDatasetId: row.validation_dataset_id ? String(row.validation_dataset_id) : null,
    projectId: row.project_id ? String(row.project_id) : null,
    componentName: String(row.component_name),
    partNumber: row.part_number ? String(row.part_number) : null,
    revisionCode: String(row.revision_code || 'Rev A'),
    sourceOrigin: String(row.source_origin || 'GENUINE_PARTNER') as SourceOrigin,
    overallStatus: String(row.overall_status || 'NOT_STARTED') as ComponentEvaluationDTO['overallStatus'],
    stages: JSON.parse(String(row.stages_json || '[]')),
    acceptanceCriteria: {
      ...DEFAULT_PILOT_ACCEPTANCE_CRITERIA,
      ...JSON.parse(String(row.acceptance_criteria_json || '{}')),
    },
    missingEvidence: JSON.parse(String(row.missing_evidence_json || '[]')),
    reportMarkdown: row.report_markdown ? String(row.report_markdown) : null,
    engineerApprovedBy: row.engineer_approved_by ? String(row.engineer_approved_by) : null,
    engineerApprovedAt: row.engineer_approved_at ? String(row.engineer_approved_at) : null,
    approvalNotes: row.approval_notes ? String(row.approval_notes) : null,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export const pilotDeploymentService = {
  createOnboardingWorkflow(input: {
    workspaceId: string;
    organizationId?: string;
    companyName: string;
    companyCode?: string;
    contactEmail?: string;
    factoryLocation?: string;
    countryCode?: string;
    currencyCode?: string;
    pilotScope?: string;
    dataSharingTerms?: string;
    unitSystem?: string;
    measurementStandards?: string[];
    capabilityChecklist?: Record<string, boolean>;
    notes?: string;
    createdBy: string;
    actorRole?: string;
  }): OnboardingWorkflowDTO {
    assertRoleAllowed(input.actorRole, ['viewer'], 'create partner onboarding workflows');
    const db = getDb();
    const now = new Date().toISOString();

    let orgId = input.organizationId;
    if (orgId) {
      const existingOrg = industrialPilotService.getOrganizationById(orgId);
      if (!existingOrg) {
        throw new PilotDeploymentError(`Organization '${orgId}' not found.`, 404, 'ORG_NOT_FOUND');
      }
      assertWorkspaceAccess(existingOrg.workspaceId, input.workspaceId);
    } else {
      const org = industrialPilotService.createOrganization({
        workspaceId: input.workspaceId,
        name: input.companyName,
        companyCode:
          input.companyCode ||
          input.companyName
            .replace(/[^A-Za-z0-9]/g, '')
            .slice(0, 6)
            .toUpperCase() + '-' + randomUUID().slice(0, 4).toUpperCase(),
        siteLocation: input.factoryLocation || 'Unspecified Partner Facility',
        contactEmail: input.contactEmail || 'pilot-contact@pending-partner.local',
        createdBy: input.createdBy,
      });
      orgId = org.id;
    }

    const id = `onb-${randomUUID()}`;
    const checklist = {
      machineSpecsProvided: false,
      inspectionEquipmentProvided: false,
      calibrationCertsProvided: false,
      toolingInventoryProvided: false,
      materialSpecsProvided: false,
      pricingBasisProvided: false,
      ...(input.capabilityChecklist || {}),
    };

    runInTransaction(() => {
      db.prepare(
        `INSERT INTO pilot_onboarding_workflows (
          id, workspace_id, organization_id, company_name, factory_location,
          country_code, currency_code, status, pilot_authorized, pilot_scope,
          data_sharing_terms, unit_system, measurement_standards_json,
          capability_checklist_json, notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.workspaceId,
        orgId!,
        input.companyName.trim(),
        input.factoryLocation?.trim() || null,
        (input.countryCode || 'PK').toUpperCase(),
        (input.currencyCode || 'PKR').toUpperCase(),
        input.pilotScope?.trim() || null,
        input.dataSharingTerms?.trim() || null,
        input.unitSystem || 'SI',
        JSON.stringify(input.measurementStandards || ['ISO 2768-m', 'ASME Y14.5']),
        JSON.stringify(checklist),
        input.notes?.trim() || null,
        input.createdBy,
        now,
        now
      );
    });

    recordAuditEvent({
      userId: input.createdBy,
      actionType: 'pilot.onboarding.created',
      entityType: 'pilot_onboarding_workflow',
      entityId: id,
      actionSummary: `Created partner onboarding workflow for ${input.companyName}`,
      metadata: { workspaceId: input.workspaceId, organizationId: orgId, companyName: input.companyName },
    });

    return this.getOnboardingWorkflow(id, input.workspaceId)!;
  },

  listOnboardingWorkflows(workspaceId: string): OnboardingWorkflowDTO[] {
    const db = getDb();
    const rows = db
      .prepare(`SELECT * FROM pilot_onboarding_workflows WHERE workspace_id = ? ORDER BY created_at DESC`)
      .all(workspaceId) as Record<string, unknown>[];
    return rows.map(mapOnboardingRow);
  },

  getOnboardingWorkflow(id: string, workspaceId: string): OnboardingWorkflowDTO | null {
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM pilot_onboarding_workflows WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    assertWorkspaceAccess(String(row.workspace_id), workspaceId);
    return mapOnboardingRow(row);
  },

  authorizePartnerOnboarding(input: {
    id: string;
    workspaceId: string;
    authorized: boolean;
    dataSharingTerms?: string;
    actorUserId: string;
    actorRole?: string;
  }): OnboardingWorkflowDTO {
    assertRoleAllowed(input.actorRole, ['viewer', 'copilot-agent'], 'authorize partner data sharing');
    const existing = this.getOnboardingWorkflow(input.id, input.workspaceId);
    if (!existing) {
      throw new PilotDeploymentError('Onboarding workflow not found.', 404, 'ONBOARDING_NOT_FOUND');
    }
    const db = getDb();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE pilot_onboarding_workflows
       SET pilot_authorized = ?, authorized_by = ?, authorized_at = ?,
           data_sharing_terms = COALESCE(?, data_sharing_terms), updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(
      input.authorized ? 1 : 0,
      input.authorized ? input.actorUserId : null,
      input.authorized ? now : null,
      input.dataSharingTerms || null,
      now,
      input.id,
      input.workspaceId
    );
    return this.getOnboardingWorkflow(input.id, input.workspaceId)!;
  },

  transitionOnboardingStatus(input: {
    id: string;
    workspaceId: string;
    targetStatus: OnboardingStatus;
    notes?: string;
    capabilityChecklistPatch?: Record<string, boolean>;
    actorUserId: string;
    actorRole?: string;
  }): OnboardingWorkflowDTO {
    assertRoleAllowed(input.actorRole, ['viewer', 'copilot-agent'], 'transition partner onboarding status');
    const existing = this.getOnboardingWorkflow(input.id, input.workspaceId);
    if (!existing) {
      throw new PilotDeploymentError('Onboarding workflow not found.', 404, 'ONBOARDING_NOT_FOUND');
    }
    const allowed = VALID_ONBOARDING_TRANSITIONS[existing.status] || [];
    if (!allowed.includes(input.targetStatus)) {
      throw new PilotDeploymentError(
        `Invalid onboarding transition from '${existing.status}' to '${input.targetStatus}'. Allowed: ${allowed.join(', ')}.`,
        400,
        'INVALID_ONBOARDING_TRANSITION'
      );
    }
    if ((input.targetStatus === 'READY_FOR_EVALUATION' || input.targetStatus === 'ACTIVE') && !existing.pilotAuthorized) {
      throw new PilotDeploymentError(
        'Partner authorization (pilotAuthorized = true) is required before marking Ready for Evaluation or Active.',
        400,
        'PARTNER_AUTHORIZATION_REQUIRED'
      );
    }

    const updatedChecklist = {
      ...existing.capabilityChecklist,
      ...(input.capabilityChecklistPatch || {}),
    };
    const db = getDb();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE pilot_onboarding_workflows
       SET status = ?, capability_checklist_json = ?, notes = COALESCE(?, notes), updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(
      input.targetStatus,
      JSON.stringify(updatedChecklist),
      input.notes || null,
      now,
      input.id,
      input.workspaceId
    );

    recordAuditEvent({
      userId: input.actorUserId,
      actionType: 'pilot.onboarding.transitioned',
      entityType: 'pilot_onboarding_workflow',
      entityId: input.id,
      actionSummary: `Transitioned onboarding ${input.id} from ${existing.status} to ${input.targetStatus}`,
      metadata: { workspaceId: input.workspaceId, from: existing.status, to: input.targetStatus },
    });

    return this.getOnboardingWorkflow(input.id, input.workspaceId)!;
  },

  submitPartnerIntakeFile(input: {
    workspaceId: string;
    organizationId: string;
    onboardingId?: string;
    componentId?: string;
    projectId?: string;
    fileId?: string;
    originalFilename: string;
    contentBuffer?: Buffer | string;
    sha256Checksum?: string;
    fileSizeBytes?: number;
    evidenceCategory: IntakeEvidenceCategory;
    revisionCode?: string;
    units?: string;
    coordinateConvention?: string;
    sourceOrigin?: SourceOrigin;
    metadata?: Record<string, unknown>;
    submittedBy: string;
    actorRole?: string;
  }): IntakeSubmissionDTO {
    assertRoleAllowed(input.actorRole, ['viewer'], 'submit partner intake files');
    const org = industrialPilotService.getOrganizationById(input.organizationId);
    if (!org) {
      throw new PilotDeploymentError(`Organization '${input.organizationId}' not found.`, 404, 'ORG_NOT_FOUND');
    }
    assertWorkspaceAccess(org.workspaceId, input.workspaceId);

    const dotIdx = input.originalFilename.lastIndexOf('.');
    const ext = dotIdx >= 0 ? input.originalFilename.slice(dotIdx).toLowerCase() : '';
    if (!ext || !SUPPORTED_INTAKE_EXTENSIONS.has(ext)) {
      throw new PilotDeploymentError(
        `Unsupported file format '${ext || '(none)'}' for '${input.originalFilename}'. Supported formats: ${Array.from(SUPPORTED_INTAKE_EXTENSIONS).join(', ')}.`,
        400,
        'UNSUPPORTED_FILE_FORMAT'
      );
    }

    const checksum =
      input.sha256Checksum ||
      createHash('sha256')
        .update(input.contentBuffer ?? `${input.originalFilename}:${input.fileSizeBytes || 0}`)
        .digest('hex');

    const sizeBytes =
      input.fileSizeBytes ??
      (typeof input.contentBuffer === 'string'
        ? Buffer.byteLength(input.contentBuffer, 'utf8')
        : input.contentBuffer
          ? input.contentBuffer.length
          : 0);

    const db = getDb();
    const duplicate = db
      .prepare(
        `SELECT id, original_filename FROM pilot_intake_submissions
         WHERE workspace_id = ? AND organization_id = ? AND sha256_checksum = ?
           AND (? IS NULL OR component_id = ?)
         LIMIT 1`
      )
      .get(
        input.workspaceId,
        input.organizationId,
        checksum,
        input.componentId ?? null,
        input.componentId ?? null
      ) as { id: string; original_filename: string } | undefined;

    if (duplicate) {
      throw new PilotDeploymentError(
        `Duplicate file detected (SHA-256 ${checksum.slice(0, 12)}... already submitted as '${duplicate.original_filename}' in ${duplicate.id}).`,
        409,
        'DUPLICATE_INTAKE_FILE'
      );
    }

    const warnings: string[] = [];
    if (!input.revisionCode) warnings.push('MISSING_REVISION_CODE');
    if (!input.units && ['CAD_MODEL', 'ENGINEERING_DRAWING', 'CMM_INSPECTION_REPORT', 'NC_GCODE'].includes(input.evidenceCategory)) {
      warnings.push('MISSING_UNITS');
    }
    if (!input.coordinateConvention && ['CAD_MODEL', 'NC_GCODE'].includes(input.evidenceCategory)) {
      warnings.push('MISSING_COORDINATE_CONVENTION');
    }

    const origin: SourceOrigin = input.sourceOrigin || 'GENUINE_PARTNER';
    if (origin === 'SYNTHETIC_TEST') {
      warnings.push('SYNTHETIC_TEST_FIXTURE_ISOLATED');
    }

    const reviewStatus: IntakeReviewStatus = warnings.some((w) => w.startsWith('MISSING_')) ? 'INCOMPLETE' : 'PENDING_REVIEW';
    const id = `intake-${randomUUID()}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO pilot_intake_submissions (
        id, workspace_id, organization_id, onboarding_id, component_id, project_id, file_id,
        original_filename, file_extension, sha256_checksum, file_size_bytes, evidence_category,
        revision_code, units, coordinate_convention, source_origin, provenance_status,
        review_status, warnings_json, metadata_json, submitted_by, submitted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.workspaceId,
      input.organizationId,
      input.onboardingId || null,
      input.componentId || null,
      input.projectId || null,
      input.fileId || null,
      input.originalFilename,
      ext,
      checksum,
      sizeBytes,
      input.evidenceCategory,
      input.revisionCode || null,
      input.units || null,
      input.coordinateConvention || null,
      origin,
      origin === 'SYNTHETIC_TEST' ? 'SYNTHETIC_TEST_DATA' : 'PARTNER_SUBMITTED',
      reviewStatus,
      JSON.stringify(warnings),
      JSON.stringify(input.metadata || {}),
      input.submittedBy,
      now
    );

    if (input.componentId) {
      this.refreshEvaluationMissingEvidence(input.componentId, input.workspaceId);
    }

    recordAuditEvent({
      userId: input.submittedBy,
      projectId: input.projectId || null,
      actionType: 'pilot.intake.submitted',
      entityType: 'pilot_intake_submission',
      entityId: id,
      actionSummary: `Submitted partner intake file ${input.originalFilename} (${input.evidenceCategory})`,
      metadata: {
        workspaceId: input.workspaceId,
        organizationId: input.organizationId,
        evidenceCategory: input.evidenceCategory,
        sourceOrigin: origin,
        warnings,
      },
    });

    return this.getIntakeSubmission(id, input.workspaceId)!;
  },

  getIntakeSubmission(id: string, workspaceId: string): IntakeSubmissionDTO | null {
    const db = getDb();
    const row = db.prepare(`SELECT * FROM pilot_intake_submissions WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    assertWorkspaceAccess(String(row.workspace_id), workspaceId);
    return mapIntakeRow(row);
  },

  listIntakeSubmissions(workspaceId: string, filters?: { organizationId?: string; componentId?: string; sourceOrigin?: SourceOrigin }): IntakeSubmissionDTO[] {
    const db = getDb();
    const clauses = ['workspace_id = ?'];
    const params: Array<string | number | null> = [workspaceId];
    if (filters?.organizationId) {
      clauses.push('organization_id = ?');
      params.push(filters.organizationId);
    }
    if (filters?.componentId) {
      clauses.push('component_id = ?');
      params.push(filters.componentId);
    }
    if (filters?.sourceOrigin) {
      clauses.push('source_origin = ?');
      params.push(filters.sourceOrigin);
    }
    const rows = db
      .prepare(`SELECT * FROM pilot_intake_submissions WHERE ${clauses.join(' AND ')} ORDER BY submitted_at DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapIntakeRow);
  },

  reviewIntakeSubmission(input: {
    id: string;
    workspaceId: string;
    reviewStatus: IntakeReviewStatus;
    reviewerNotes?: string;
    reviewerUserId: string;
    actorRole?: string;
  }): IntakeSubmissionDTO {
    assertRoleAllowed(input.actorRole, ['viewer', 'copilot-agent'], 'review or accept partner intake evidence');
    const existing = this.getIntakeSubmission(input.id, input.workspaceId);
    if (!existing) {
      throw new PilotDeploymentError('Intake submission not found.', 404, 'INTAKE_NOT_FOUND');
    }
    const db = getDb();
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE pilot_intake_submissions
       SET review_status = ?, reviewer_user_id = ?, reviewer_notes = ?, reviewed_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(input.reviewStatus, input.reviewerUserId, input.reviewerNotes || null, now, input.id, input.workspaceId);

    if (existing.componentId) {
      this.refreshEvaluationMissingEvidence(existing.componentId, input.workspaceId);
    }

    return this.getIntakeSubmission(input.id, input.workspaceId)!;
  },

  createComponentEvaluation(input: {
    workspaceId: string;
    organizationId: string;
    onboardingId?: string;
    benchmarkComponentId?: string;
    validationDatasetId?: string;
    projectId?: string;
    componentName: string;
    partNumber?: string;
    revisionCode?: string;
    sourceOrigin?: SourceOrigin;
    acceptanceCriteria?: Partial<AcceptanceCriteriaConfig>;
    createdBy: string;
    actorRole?: string;
  }): ComponentEvaluationDTO {
    assertRoleAllowed(input.actorRole, ['viewer'], 'register component evaluations');
    const org = industrialPilotService.getOrganizationById(input.organizationId);
    if (!org) {
      throw new PilotDeploymentError(`Organization '${input.organizationId}' not found.`, 404, 'ORG_NOT_FOUND');
    }
    assertWorkspaceAccess(org.workspaceId, input.workspaceId);

    const now = new Date().toISOString();
    const id = `peval-${randomUUID()}`;
    const stages: EvaluationStageRecord[] = EVALUATION_STAGE_DEFINITIONS.map((def) => ({
      key: def.key,
      order: def.order,
      title: def.title,
      status: def.key === 'partner_component_registration' ? 'COMPLETED' : 'NOT_STARTED',
      notes: def.key === 'partner_component_registration' ? 'Component registered for guided pilot evaluation.' : null,
      evidenceIds: [],
      updatedAt: def.key === 'partner_component_registration' ? now : null,
      updatedBy: def.key === 'partner_component_registration' ? input.createdBy : null,
    }));

    const criteria: AcceptanceCriteriaConfig = {
      ...DEFAULT_PILOT_ACCEPTANCE_CRITERIA,
      ...(input.acceptanceCriteria || {}),
    };

    const db = getDb();
    db.prepare(
      `INSERT INTO pilot_component_evaluations (
        id, workspace_id, organization_id, onboarding_id, benchmark_component_id,
        validation_dataset_id, project_id, component_name, part_number, revision_code,
        source_origin, overall_status, stages_json, acceptance_criteria_json,
        missing_evidence_json, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AWAITING_INPUT', ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.workspaceId,
      input.organizationId,
      input.onboardingId || null,
      input.benchmarkComponentId || null,
      input.validationDatasetId || null,
      input.projectId || null,
      input.componentName.trim(),
      input.partNumber?.trim() || null,
      input.revisionCode?.trim() || 'Rev A',
      input.sourceOrigin || 'GENUINE_PARTNER',
      JSON.stringify(stages),
      JSON.stringify(criteria),
      JSON.stringify(REQUIRED_COMPONENT_EVIDENCE),
      input.createdBy,
      now,
      now
    );

    this.refreshEvaluationMissingEvidence(id, input.workspaceId);

    recordAuditEvent({
      userId: input.createdBy,
      projectId: input.projectId || null,
      actionType: 'pilot.evaluation.created',
      entityType: 'pilot_component_evaluation',
      entityId: id,
      actionSummary: `Registered pilot component evaluation for ${input.componentName}`,
      metadata: { workspaceId: input.workspaceId, componentName: input.componentName, sourceOrigin: input.sourceOrigin || 'GENUINE_PARTNER' },
    });

    return this.getComponentEvaluation(id, input.workspaceId)!;
  },

  getComponentEvaluation(id: string, workspaceId: string): ComponentEvaluationDTO | null {
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM pilot_component_evaluations WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    assertWorkspaceAccess(String(row.workspace_id), workspaceId);
    return mapEvaluationRow(row);
  },

  listComponentEvaluations(workspaceId: string, filters?: { organizationId?: string; sourceOrigin?: SourceOrigin }): ComponentEvaluationDTO[] {
    const db = getDb();
    const clauses = ['workspace_id = ?'];
    const params: Array<string | number | null> = [workspaceId];
    if (filters?.organizationId) {
      clauses.push('organization_id = ?');
      params.push(filters.organizationId);
    }
    if (filters?.sourceOrigin) {
      clauses.push('source_origin = ?');
      params.push(filters.sourceOrigin);
    }
    const rows = db
      .prepare(`SELECT * FROM pilot_component_evaluations WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapEvaluationRow);
  },

  refreshEvaluationMissingEvidence(evaluationOrComponentId: string, workspaceId: string): IntakeEvidenceCategory[] {
    const db = getDb();
    const evalRow = db
      .prepare(`SELECT id, benchmark_component_id FROM pilot_component_evaluations WHERE (id = ? OR benchmark_component_id = ?) AND workspace_id = ? LIMIT 1`)
      .get(evaluationOrComponentId, evaluationOrComponentId, workspaceId) as { id: string; benchmark_component_id: string | null } | undefined;
    if (!evalRow) return REQUIRED_COMPONENT_EVIDENCE;

    const matchIds = [evalRow.id];
    if (evalRow.benchmark_component_id) matchIds.push(evalRow.benchmark_component_id);
    const placeholders = matchIds.map(() => '?').join(',');
    const acceptedRows = db
      .prepare(
        `SELECT DISTINCT evidence_category FROM pilot_intake_submissions
         WHERE workspace_id = ? AND component_id IN (${placeholders})
           AND review_status != 'REJECTED'`
      )
      .all(workspaceId, ...matchIds) as Array<{ evidence_category: string }>;

    const present = new Set(acceptedRows.map((r) => r.evidence_category));
    const missing = REQUIRED_COMPONENT_EVIDENCE.filter((cat) => !present.has(cat));

    db.prepare(`UPDATE pilot_component_evaluations SET missing_evidence_json = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(missing), new Date().toISOString(), evalRow.id);

    return missing;
  },

  updateEvaluationStage(input: {
    evaluationId: string;
    workspaceId: string;
    stageKey: string;
    status: EvaluationStageStatus;
    notes?: string;
    evidenceIds?: string[];
    actorUserId: string;
    actorRole?: string;
  }): ComponentEvaluationDTO {
    assertRoleAllowed(input.actorRole, ['viewer'], 'update evaluation stage');
    if (input.stageKey === 'engineer_signoff') {
      assertRoleAllowed(input.actorRole, ['viewer', 'copilot-agent'], 'sign off engineer review stage');
    }

    const evaluation = this.getComponentEvaluation(input.evaluationId, input.workspaceId);
    if (!evaluation) {
      throw new PilotDeploymentError('Component evaluation not found.', 404, 'EVALUATION_NOT_FOUND');
    }

    const idx = evaluation.stages.findIndex((s) => s.key === input.stageKey);
    if (idx < 0) {
      throw new PilotDeploymentError(`Unknown evaluation stage '${input.stageKey}'.`, 400, 'UNKNOWN_STAGE');
    }

    const now = new Date().toISOString();
    const updatedStages = [...evaluation.stages];
    updatedStages[idx] = {
      ...updatedStages[idx],
      status: input.status,
      notes: input.notes !== undefined ? input.notes : updatedStages[idx].notes,
      evidenceIds: input.evidenceIds ?? updatedStages[idx].evidenceIds,
      updatedAt: now,
      updatedBy: input.actorUserId,
    };

    const anyFailed = updatedStages.some((s) => s.status === 'FAILED');
    const anyRequiresReview = updatedStages.some((s) => s.status === 'REQUIRES_ENGINEER_REVIEW');
    const anyProcessing = updatedStages.some((s) => s.status === 'PROCESSING');
    const anyWarnings = updatedStages.some((s) => s.status === 'COMPLETED_WITH_WARNINGS');
    const allDone = updatedStages.every((s) => s.status === 'COMPLETED' || s.status === 'COMPLETED_WITH_WARNINGS');

    let overall: ComponentEvaluationDTO['overallStatus'] = evaluation.overallStatus;
    if (anyFailed) overall = 'FAILED';
    else if (anyRequiresReview) overall = 'REQUIRES_ENGINEER_REVIEW';
    else if (anyProcessing) overall = 'PROCESSING';
    else if (allDone && evaluation.engineerApprovedBy) {
      overall = anyWarnings || evaluation.missingEvidence.length > 0 ? 'VALIDATED_WITH_LIMITATIONS' : 'VALIDATED';
    } else if (updatedStages.some((s) => s.status === 'COMPLETED' || s.status === 'COMPLETED_WITH_WARNINGS')) {
      overall = 'REQUIRES_ENGINEER_REVIEW';
    }

    const db = getDb();
    db.prepare(
      `UPDATE pilot_component_evaluations
       SET stages_json = ?, overall_status = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(JSON.stringify(updatedStages), overall, now, input.evaluationId, input.workspaceId);

    return this.getComponentEvaluation(input.evaluationId, input.workspaceId)!;
  },

  approveComponentEvaluation(input: {
    evaluationId: string;
    workspaceId: string;
    approvedBy: string;
    actorRole?: string;
    approvalNotes?: string;
    allowWithLimitations?: boolean;
  }): ComponentEvaluationDTO {
    assertRoleAllowed(input.actorRole, ['viewer', 'copilot-agent'], 'approve component pilot validation');
    const evaluation = this.getComponentEvaluation(input.evaluationId, input.workspaceId);
    if (!evaluation) {
      throw new PilotDeploymentError('Component evaluation not found.', 404, 'EVALUATION_NOT_FOUND');
    }

    const missing = this.refreshEvaluationMissingEvidence(evaluation.id, input.workspaceId);
    if (missing.length > 0 && !input.allowWithLimitations) {
      throw new PilotDeploymentError(
        `Cannot mark component VALIDATED while required partner evidence is missing: ${missing.join(', ')}. Provide evidence or approve with limitations.`,
        400,
        'MISSING_REQUIRED_EVIDENCE'
      );
    }

    const now = new Date().toISOString();
    const updatedStages = evaluation.stages.map((stage) =>
      stage.key === 'engineer_signoff'
        ? {
            ...stage,
            status: (missing.length > 0 ? 'COMPLETED_WITH_WARNINGS' : 'COMPLETED') as EvaluationStageStatus,
            notes: input.approvalNotes || 'Engineer review completed.',
            updatedAt: now,
            updatedBy: input.approvedBy,
          }
        : stage
    );

    const hasWarnings = missing.length > 0 || updatedStages.some((s) => s.status === 'COMPLETED_WITH_WARNINGS');
    const finalStatus: ComponentEvaluationDTO['overallStatus'] = hasWarnings ? 'VALIDATED_WITH_LIMITATIONS' : 'VALIDATED';

    const db = getDb();
    db.prepare(
      `UPDATE pilot_component_evaluations
       SET overall_status = ?, stages_json = ?, engineer_approved_by = ?,
           engineer_approved_at = ?, approval_notes = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(
      finalStatus,
      JSON.stringify(updatedStages),
      input.approvedBy,
      now,
      input.approvalNotes || null,
      now,
      input.evaluationId,
      input.workspaceId
    );

    recordAuditEvent({
      userId: input.approvedBy,
      projectId: evaluation.projectId || null,
      actionType: 'pilot.evaluation.approved',
      entityType: 'pilot_component_evaluation',
      entityId: input.evaluationId,
      actionSummary: `Approved pilot component evaluation ${input.evaluationId} as ${finalStatus}`,
      metadata: { workspaceId: input.workspaceId, finalStatus, missingEvidence: missing },
    });

    return this.getComponentEvaluation(input.evaluationId, input.workspaceId)!;
  },

  generateComponentEvaluationReport(evaluationId: string, workspaceId: string): {
    evaluation: ComponentEvaluationDTO;
    intakeSubmissions: IntakeSubmissionDTO[];
    markdown: string;
    structured: Record<string, unknown>;
  } {
    const evaluation = this.getComponentEvaluation(evaluationId, workspaceId);
    if (!evaluation) {
      throw new PilotDeploymentError('Component evaluation not found.', 404, 'EVALUATION_NOT_FOUND');
    }

    const allIntake = this.listIntakeSubmissions(workspaceId, { organizationId: evaluation.organizationId });
    const submissions = allIntake.filter(
      (item) => item.componentId === evaluation.id || (evaluation.benchmarkComponentId && item.componentId === evaluation.benchmarkComponentId)
    );

    const partnerFiles = submissions.filter((s) => s.sourceOrigin === 'GENUINE_PARTNER');
    const syntheticFiles = submissions.filter((s) => s.sourceOrigin === 'SYNTHETIC_TEST');

    const lines: string[] = [
      `# Quantum MechAI — Industrial Pilot Component Evaluation Report`,
      ``,
      `- **Evaluation ID:** \`${evaluation.id}\``,
      `- **Component:** ${evaluation.componentName} (${evaluation.partNumber || 'No Part Number'}) — **${evaluation.revisionCode}**`,
      `- **Data Provenance Origin:** \`${evaluation.sourceOrigin}\``,
      `- **Overall Pilot Status:** \`${evaluation.overallStatus}\``,
      `- **Engineer Sign-off:** ${evaluation.engineerApprovedBy ? `${evaluation.engineerApprovedBy} at ${evaluation.engineerApprovedAt}` : 'PENDING HUMAN ENGINEER REVIEW'}`,
      ``,
      `## 1. Software-Generated Stages & Execution Trace`,
      `| # | Stage | Status | Notes |`,
      `|---|-------|--------|-------|`,
      ...evaluation.stages.map(
        (s) => `| ${s.order} | ${s.title} | \`${s.status}\` | ${(s.notes || '-').replace(/\|/g, '\\|')} |`
      ),
      ``,
      `## 2. Partner Measurements & Submitted Evidence (${partnerFiles.length} Genuine Files)`,
      partnerFiles.length === 0
        ? `- No genuine partner files recorded yet.`
        : partnerFiles
            .map(
              (f) =>
                `- **${f.evidenceCategory}**: \`${f.originalFilename}\` | Review: \`${f.reviewStatus}\` | SHA-256: \`${f.sha256Checksum.slice(0, 12)}...\` | Warnings: ${f.warnings.length ? f.warnings.join(', ') : 'None'}`
            )
            .join('\n'),
      ``,
      `## 3. Isolated Synthetic Test Fixtures (${syntheticFiles.length} Excluded from Real Accuracy)`,
      syntheticFiles.length === 0
        ? `- None.`
        : syntheticFiles.map((f) => `- \`${f.originalFilename}\` (${f.evidenceCategory}) — excluded from genuine pilot scores`).join('\n'),
      ``,
      `## 4. Missing Evidence & Unverified Assumptions`,
      evaluation.missingEvidence.length === 0
        ? `- All required evidence categories are present.`
        : evaluation.missingEvidence.map((m) => `- Missing required evidence: \`${m}\``).join('\n'),
      ``,
      `## 5. Acceptance Criteria Thresholds`,
      `- Max Mass/Volume Error: <= ${evaluation.acceptanceCriteria.maxMassVolumeErrorPct}%`,
      `- Max Dimensional Error: <= ${evaluation.acceptanceCriteria.maxDimensionalErrorPct}%`,
      `- Max Cycle Time Error: <= ${evaluation.acceptanceCriteria.maxCycleTimeErrorPct}%`,
      `- Max Engineering Calc Error: <= ${evaluation.acceptanceCriteria.maxEngineeringCalcErrorPct}%`,
      ``,
      `## 6. Engineer-Approved Conclusions`,
      evaluation.engineerApprovedBy
        ? `- Approved by **${evaluation.engineerApprovedBy}** on ${evaluation.engineerApprovedAt}: ${evaluation.approvalNotes || 'Approved.'}`
        : `- **PENDING**: Calculations alone do not validate this component. Human engineer review and sign-off are required.`,
    ];

    const markdown = lines.join('\n');
    const db = getDb();
    db.prepare(`UPDATE pilot_component_evaluations SET report_markdown = ?, updated_at = ? WHERE id = ?`)
      .run(markdown, new Date().toISOString(), evaluation.id);

    const updatedEval = this.getComponentEvaluation(evaluation.id, workspaceId)!;
    return {
      evaluation: updatedEval,
      intakeSubmissions: submissions,
      markdown,
      structured: {
        provenanceSeparated: true,
        softwareGeneratedStages: updatedEval.stages,
        partnerMeasurementsCount: partnerFiles.length,
        syntheticFixturesIsolatedCount: syntheticFiles.length,
        missingEvidence: updatedEval.missingEvidence,
        acceptanceCriteria: updatedEval.acceptanceCriteria,
        engineerApproved: Boolean(updatedEval.engineerApprovedBy),
      },
    };
  },

  getEvidenceReadinessSummary(workspaceId: string, organizationId?: string): {
    workspaceId: string;
    organizationId: string | null;
    genuinePartnerSubmissions: number;
    verifiedPartnerEvidence: number;
    pendingReviewEvidence: number;
    rejectedOrIncompleteEvidence: number;
    syntheticTestFixtures: number;
    genuineEvaluationsTotal: number;
    syntheticEvaluationsIsolated: number;
    missingRequiredEvidenceCount: number;
    unverifiedAssumptionsCount: number;
    completedComparisonsCount: number;
    engineerApprovedEvaluationsCount: number;
    evaluationsAwaitingEngineerReview: number;
    readinessScorePercent: number;
    readyForRealPilotEvaluation: boolean;
    blockers: string[];
  } {
    const submissions = this.listIntakeSubmissions(workspaceId, { organizationId });
    const genuineSubs = submissions.filter((s) => s.sourceOrigin === 'GENUINE_PARTNER');
    const syntheticSubs = submissions.filter((s) => s.sourceOrigin === 'SYNTHETIC_TEST');

    const verifiedPartnerEvidence = genuineSubs.filter((s) => s.reviewStatus === 'ACCEPTED').length;
    const pendingReviewEvidence = genuineSubs.filter((s) => s.reviewStatus === 'PENDING_REVIEW').length;
    const rejectedOrIncompleteEvidence = genuineSubs.filter(
      (s) => s.reviewStatus === 'REJECTED' || s.reviewStatus === 'INCOMPLETE'
    ).length;

    const evaluations = this.listComponentEvaluations(workspaceId, { organizationId });
    const genuineEvals = evaluations.filter((e) => e.sourceOrigin === 'GENUINE_PARTNER');
    const syntheticEvals = evaluations.filter((e) => e.sourceOrigin === 'SYNTHETIC_TEST');

    const missingRequiredEvidenceCount = genuineEvals.reduce((acc, e) => acc + e.missingEvidence.length, 0);
    const completedComparisonsCount = genuineEvals.filter((e) =>
      e.stages.some((s) => s.key === 'independent_reference_comparison' && (s.status === 'COMPLETED' || s.status === 'COMPLETED_WITH_WARNINGS'))
    ).length;
    const engineerApprovedEvaluationsCount = genuineEvals.filter((e) => Boolean(e.engineerApprovedBy)).length;
    const evaluationsAwaitingEngineerReview = genuineEvals.filter((e) => !e.engineerApprovedBy).length;
    const unverifiedAssumptionsCount = genuineSubs.reduce((acc, s) => acc + s.warnings.length, 0);

    const onboardings = this.listOnboardingWorkflows(workspaceId).filter((o) => !organizationId || o.organizationId === organizationId);
    const hasAuthorizedPartner = onboardings.some((o) => o.pilotAuthorized);

    const blockers: string[] = [];
    if (!hasAuthorizedPartner) blockers.push('No partner onboarding workflow has explicit pilotAuthorized = true.');
    if (genuineSubs.length === 0) blockers.push('Zero genuine partner evidence files have been submitted.');
    if (pendingReviewEvidence > 0) blockers.push(`${pendingReviewEvidence} partner intake submission(s) are pending review.`);
    if (missingRequiredEvidenceCount > 0) blockers.push(`${missingRequiredEvidenceCount} required component evidence item(s) are still missing.`);
    if (evaluationsAwaitingEngineerReview > 0) blockers.push(`${evaluationsAwaitingEngineerReview} genuine evaluation(s) await human engineer sign-off.`);

    const scoreParts = [
      hasAuthorizedPartner ? 25 : 0,
      genuineSubs.length > 0 ? 25 : 0,
      verifiedPartnerEvidence > 0 ? 25 : 0,
      engineerApprovedEvaluationsCount > 0 ? 25 : 0,
    ];
    const readinessScorePercent = scoreParts.reduce((a, b) => a + b, 0);

    return {
      workspaceId,
      organizationId: organizationId || null,
      genuinePartnerSubmissions: genuineSubs.length,
      verifiedPartnerEvidence,
      pendingReviewEvidence,
      rejectedOrIncompleteEvidence,
      syntheticTestFixtures: syntheticSubs.length,
      genuineEvaluationsTotal: genuineEvals.length,
      syntheticEvaluationsIsolated: syntheticEvals.length,
      missingRequiredEvidenceCount,
      unverifiedAssumptionsCount,
      completedComparisonsCount,
      engineerApprovedEvaluationsCount,
      evaluationsAwaitingEngineerReview,
      readinessScorePercent,
      readyForRealPilotEvaluation: blockers.length === 0,
      blockers,
    };
  },
};
