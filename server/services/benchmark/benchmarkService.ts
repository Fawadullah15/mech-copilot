import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import { fileStorageService } from '../fileStorageService.js';
import { geometryIntelligenceService } from '../geometryIntelligenceService.js';
import { manufacturabilityInspectionService } from '../manufacturabilityInspectionService.js';
import { processPlanningService } from '../processPlanning/processPlanningService.js';
import { camInspectionService } from '../cam/camInspectionService.js';
import { cncSimulationService } from '../simulation/cncSimulationService.js';
import { CuttingStabilityEngine } from '../simulation/cuttingStabilityEngine.js';
import { resolveToolAssemblyGeometry } from '../simulation/simulationGeometry.js';
import { industrialPilotService } from '../industrialPilotService.js';
import { resourceService } from '../resourceService.js';
import { manufacturingResourceService } from '../manufacturingResourceService.js';
import { calculateFullShaftAnalysis } from '../../../src/engineering/calculations/shaft.js';
import {
  aggregateUnitErrorMetrics,
  CategoricalOutcome,
  ComparisonEvalStatus,
  convertUnitValue,
  evaluateNumericalError,
  PercentageErrorStatus,
} from './numericalErrorEngine.js';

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

export interface AcceptanceThresholds {
  cadVolumePct: number;
  cadAreaPct: number;
  cadDimensionAbsMm: number;
  engineeringStressPct: number;
  engineeringDeflectionPct: number;
  cuttingPhysicsPct: number;
  cycleTimePct: number;
  costPct: number;
  stabilityPct: number;
}

export const DEFAULT_ACCEPTANCE_THRESHOLDS: AcceptanceThresholds = {
  cadVolumePct: 1.0,
  cadAreaPct: 1.5,
  cadDimensionAbsMm: 0.05,
  engineeringStressPct: 3.0,
  engineeringDeflectionPct: 5.0,
  cuttingPhysicsPct: 10.0,
  cycleTimePct: 10.0,
  costPct: 10.0,
  stabilityPct: 15.0,
};

export interface BenchmarkCampaignDTO {
  id: string;
  organizationId: string;
  workspaceId: string;
  campaignCode: string;
  title: string;
  description: string | null;
  targetComponentCount: number;
  status: 'DRAFT' | 'ACTIVE' | 'UNDER_REVIEW' | 'COMPLETED' | 'ARCHIVED';
  acceptanceThresholds: AcceptanceThresholds;
  thresholdApprovedBy: string | null;
  thresholdApprovedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface BenchmarkComponentDTO {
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

const FORBIDDEN_REFERENCE_SOURCES = [
  'quantum mechai',
  'quantum-mechai',
  'mech-copilot',
  'copilot prediction',
  'internal prediction',
  'self-generated',
];

function assertValidIndependentSource(sourceType: string, sourceDetail: string): void {
  const combined = `${sourceType} ${sourceDetail}`.toLowerCase();
  for (const forbidden of FORBIDDEN_REFERENCE_SOURCES) {
    if (combined.includes(forbidden)) {
      throw new Error(
        `Invalid independent reference source: "${sourceDetail}". Quantum MechAI outputs cannot be used as independent reference evidence.`
      );
    }
  }
}

function r4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export class BenchmarkService {
  private get db(): DatabaseSync {
    return getDb();
  }

  // ── 1. Campaigns ─────────────────────────────────────────────────────────────

  public createCampaign(input: {
    organizationId: string;
    workspaceId?: string;
    campaignCode: string;
    title: string;
    description?: string;
    targetComponentCount?: number;
    acceptanceThresholds?: Partial<AcceptanceThresholds>;
    thresholdApprovedBy?: string;
    createdBy: string;
  }): BenchmarkCampaignDTO {
    const org = industrialPilotService.getOrganizationById(input.organizationId);
    if (!org) throw new Error(`Organization "${input.organizationId}" not found`);

    const workspaceId = input.workspaceId || org.workspaceId || 'ws-default';
    if (workspaceId !== org.workspaceId) {
      throw new Error('Organization does not belong to the requested company workspace');
    }

    const id = `bench-camp-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const thresholds: AcceptanceThresholds = {
      ...DEFAULT_ACCEPTANCE_THRESHOLDS,
      ...(input.acceptanceThresholds || {}),
    };

    this.db
      .prepare(
        `INSERT INTO benchmark_campaigns (
          id, organization_id, workspace_id, campaign_code, title, description,
          target_component_count, status, acceptance_thresholds_json,
          threshold_approved_by, threshold_approved_at, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.organizationId,
        workspaceId,
        input.campaignCode.toUpperCase().trim(),
        input.title.trim(),
        input.description || null,
        input.targetComponentCount ?? 5,
        JSON.stringify(thresholds),
        input.thresholdApprovedBy || input.createdBy,
        now,
        input.createdBy,
        now,
        now
      );

    recordAuditEvent({
      userId: input.createdBy,
      actionType: 'benchmark_campaign_created',
      entityType: 'benchmark_campaign',
      entityId: id,
      actionSummary: `Created 5-component benchmark campaign ${input.campaignCode}: ${input.title}`,
    });

    return this.getCampaignById(id)!;
  }

  public getCampaignById(id: string): BenchmarkCampaignDTO | null {
    const row = this.db.prepare('SELECT * FROM benchmark_campaigns WHERE id = ? LIMIT 1;').get(id) as any;
    if (!row) return null;
    return this.mapCampaignRow(row);
  }

  public listCampaigns(workspaceIds?: string[], organizationId?: string): BenchmarkCampaignDTO[] {
    let query = 'SELECT * FROM benchmark_campaigns WHERE 1=1';
    const params: any[] = [];
    if (workspaceIds) {
      if (workspaceIds.length === 0) return [];
      const ph = workspaceIds.map(() => '?').join(', ');
      query += ` AND workspace_id IN (${ph})`;
      params.push(...workspaceIds);
    }
    if (organizationId) {
      query += ' AND organization_id = ?';
      params.push(organizationId);
    }
    query += ' ORDER BY created_at DESC;';
    const rows = this.db.prepare(query).all(...params) as any[];
    return rows.map((r) => this.mapCampaignRow(r));
  }

  public updateAcceptanceThresholds(input: {
    campaignId: string;
    thresholds: Partial<AcceptanceThresholds>;
    approvedBy: string;
    isCopilotAutonomous?: boolean;
  }): BenchmarkCampaignDTO {
    if (input.isCopilotAutonomous) {
      throw new Error('Copilot cannot modify pre-approved acceptance thresholds without authorized engineer approval.');
    }
    const existing = this.getCampaignById(input.campaignId);
    if (!existing) throw new Error(`Campaign "${input.campaignId}" not found`);

    const merged: AcceptanceThresholds = { ...existing.acceptanceThresholds, ...input.thresholds };
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE benchmark_campaigns
         SET acceptance_thresholds_json = ?, threshold_approved_by = ?, threshold_approved_at = ?, updated_at = ?
         WHERE id = ?;`
      )
      .run(JSON.stringify(merged), input.approvedBy, now, now, input.campaignId);

    recordAuditEvent({
      userId: input.approvedBy,
      actionType: 'benchmark_thresholds_updated',
      entityType: 'benchmark_campaign',
      entityId: input.campaignId,
      actionSummary: `Updated benchmark acceptance thresholds for campaign ${existing.campaignCode}`,
    });

    return this.getCampaignById(input.campaignId)!;
  }

  private mapCampaignRow(row: any): BenchmarkCampaignDTO {
    return {
      id: row.id,
      organizationId: row.organization_id,
      workspaceId: row.workspace_id,
      campaignCode: row.campaign_code,
      title: row.title,
      description: row.description,
      targetComponentCount: row.target_component_count,
      status: row.status,
      acceptanceThresholds: JSON.parse(row.acceptance_thresholds_json || '{}'),
      thresholdApprovedBy: row.threshold_approved_by,
      thresholdApprovedAt: row.threshold_approved_at,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // ── 2. Five-Component Benchmark Registration & Completeness ───────────────────

  public registerComponent(input: {
    campaignId: string;
    projectId?: string | null;
    componentCode: string;
    componentCategory: ComponentCategory;
    name: string;
    partNumber: string;
    revision?: string;
    cadFileId?: string | null;
    drawingFileId?: string | null;
    camFileId?: string | null;
    materialId?: string | null;
    materialSpec?: string | null;
    stockDimensions?: { lengthX: number; widthY: number; heightZ: number; diameter?: number } | null;
    manufacturingRequirements?: Record<string, any> | null;
    applicableProcess?: string | null;
    pilotMachineId?: string | null;
    pilotToolingIds?: string[];
    pilotWorkholdingId?: string | null;
    pilotQuotationId?: string | null;
    assignedReviewerId?: string | null;
    evidenceSources?: string[];
    createdBy: string;
  }): BenchmarkComponentDTO {
    const campaign = this.getCampaignById(input.campaignId);
    if (!campaign) throw new Error(`Campaign "${input.campaignId}" not found`);

    const cadFile = input.cadFileId ? fileStorageService.getFileById(input.cadFileId) : null;
    const drawingFile = input.drawingFileId ? fileStorageService.getFileById(input.drawingFileId) : null;
    const camFile = input.camFileId ? fileStorageService.getFileById(input.camFileId) : null;

    const completeness = this.computeCompletenessSnapshot({
      cadFileId: input.cadFileId ?? null,
      drawingFileId: input.drawingFileId ?? null,
      camFileId: input.camFileId ?? null,
      materialId: input.materialId ?? null,
      materialSpec: input.materialSpec ?? null,
      stockDimensions: input.stockDimensions ?? null,
      pilotMachineId: input.pilotMachineId ?? null,
      pilotToolingIds: input.pilotToolingIds || [],
      pilotWorkholdingId: input.pilotWorkholdingId ?? null,
      pilotQuotationId: input.pilotQuotationId ?? null,
      hasReferenceEvidence: false,
      hasAnalysisSnapshot: false,
      hasAssessment: false,
    });

    const initialStatus: ComponentOverallStatus =
      completeness.readyForAnalysis ? 'READY_FOR_ANALYSIS' : completeness.providedFieldsCount > 0 ? 'DATA_COLLECTION' : 'NOT_STARTED';

    const id = `bench-comp-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO benchmark_components (
          id, campaign_id, organization_id, workspace_id, project_id,
          component_code, component_category, name, part_number, revision,
          cad_file_id, cad_file_checksum, drawing_file_id, drawing_file_checksum,
          cam_file_id, cam_file_checksum, material_id, material_spec,
          stock_dimensions_json, manufacturing_requirements_json, applicable_process,
          pilot_machine_id, pilot_tooling_ids_json, pilot_workholding_id, pilot_quotation_id,
          assigned_reviewer_id, evidence_sources_json, overall_status,
          data_completeness_json, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        campaign.id,
        campaign.organizationId,
        campaign.workspaceId,
        input.projectId || null,
        input.componentCode.toUpperCase().trim(),
        input.componentCategory,
        input.name.trim(),
        input.partNumber.trim(),
        input.revision || 'Rev A',
        input.cadFileId || null,
        cadFile?.checksum || null,
        input.drawingFileId || null,
        drawingFile?.checksum || null,
        input.camFileId || null,
        camFile?.checksum || null,
        input.materialId || null,
        input.materialSpec || null,
        input.stockDimensions ? JSON.stringify(input.stockDimensions) : null,
        input.manufacturingRequirements ? JSON.stringify(input.manufacturingRequirements) : null,
        input.applicableProcess || null,
        input.pilotMachineId || null,
        JSON.stringify(input.pilotToolingIds || []),
        input.pilotWorkholdingId || null,
        input.pilotQuotationId || null,
        input.assignedReviewerId || null,
        JSON.stringify(input.evidenceSources || []),
        initialStatus,
        JSON.stringify(completeness),
        input.createdBy,
        now,
        now
      );

    recordAuditEvent({
      userId: input.createdBy,
      projectId: input.projectId || undefined,
      actionType: 'benchmark_component_registered',
      entityType: 'benchmark_component',
      entityId: id,
      actionSummary: `Registered benchmark component ${input.componentCode} (${input.componentCategory}): ${input.name}`,
    });

    return this.getComponentById(id)!;
  }

  public updateComponentArtifacts(
    componentId: string,
    updates: {
      cadFileId?: string | null;
      drawingFileId?: string | null;
      camFileId?: string | null;
      materialId?: string | null;
      materialSpec?: string | null;
      stockDimensions?: { lengthX: number; widthY: number; heightZ: number; diameter?: number } | null;
      manufacturingRequirements?: Record<string, any> | null;
      applicableProcess?: string | null;
      pilotMachineId?: string | null;
      pilotToolingIds?: string[];
      pilotWorkholdingId?: string | null;
      pilotQuotationId?: string | null;
      assignedReviewerId?: string | null;
      evidenceSources?: string[];
    },
    actorUserId: string
  ): BenchmarkComponentDTO {
    const existing = this.getComponentById(componentId);
    if (!existing) throw new Error(`Component "${componentId}" not found`);

    const cadFileId = updates.cadFileId !== undefined ? updates.cadFileId : existing.cadFileId;
    const drawingFileId = updates.drawingFileId !== undefined ? updates.drawingFileId : existing.drawingFileId;
    const camFileId = updates.camFileId !== undefined ? updates.camFileId : existing.camFileId;

    const cadFile = cadFileId ? fileStorageService.getFileById(cadFileId) : null;
    const drawingFile = drawingFileId ? fileStorageService.getFileById(drawingFileId) : null;
    const camFile = camFileId ? fileStorageService.getFileById(camFileId) : null;

    const materialId = updates.materialId !== undefined ? updates.materialId : existing.materialId;
    const materialSpec = updates.materialSpec !== undefined ? updates.materialSpec : existing.materialSpec;
    const stockDimensions = updates.stockDimensions !== undefined ? updates.stockDimensions : existing.stockDimensions;
    const pilotMachineId = updates.pilotMachineId !== undefined ? updates.pilotMachineId : existing.pilotMachineId;
    const pilotToolingIds = updates.pilotToolingIds !== undefined ? updates.pilotToolingIds : existing.pilotToolingIds;
    const pilotWorkholdingId = updates.pilotWorkholdingId !== undefined ? updates.pilotWorkholdingId : existing.pilotWorkholdingId;
    const pilotQuotationId = updates.pilotQuotationId !== undefined ? updates.pilotQuotationId : existing.pilotQuotationId;
    const mfgReqs = updates.manufacturingRequirements !== undefined ? updates.manufacturingRequirements : existing.manufacturingRequirements;
    const applicableProcess = updates.applicableProcess !== undefined ? updates.applicableProcess : existing.applicableProcess;
    const assignedReviewerId = updates.assignedReviewerId !== undefined ? updates.assignedReviewerId : existing.assignedReviewerId;
    const evidenceSources = updates.evidenceSources !== undefined ? updates.evidenceSources : existing.evidenceSources;

    const hasRefEvidence = this.listReferenceEvidence(componentId).length > 0;
    const hasAssessment = this.listAssessmentsByComponent(componentId).length > 0;
    const completeness = this.computeCompletenessSnapshot({
      cadFileId,
      drawingFileId,
      camFileId,
      materialId,
      materialSpec,
      stockDimensions,
      pilotMachineId,
      pilotToolingIds,
      pilotWorkholdingId,
      pilotQuotationId,
      hasReferenceEvidence: hasRefEvidence,
      hasAnalysisSnapshot: Boolean(existing.analysisSnapshot),
      hasAssessment,
    });

    const nextStatus =
      existing.overallStatus === 'NOT_STARTED' || existing.overallStatus === 'DATA_COLLECTION'
        ? completeness.readyForAnalysis
          ? 'READY_FOR_ANALYSIS'
          : 'DATA_COLLECTION'
        : existing.overallStatus;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE benchmark_components SET
          cad_file_id = ?, cad_file_checksum = ?,
          drawing_file_id = ?, drawing_file_checksum = ?,
          cam_file_id = ?, cam_file_checksum = ?,
          material_id = ?, material_spec = ?,
          stock_dimensions_json = ?, manufacturing_requirements_json = ?,
          applicable_process = ?, pilot_machine_id = ?, pilot_tooling_ids_json = ?,
          pilot_workholding_id = ?, pilot_quotation_id = ?,
          assigned_reviewer_id = ?, evidence_sources_json = ?,
          overall_status = ?, data_completeness_json = ?, updated_at = ?
         WHERE id = ?;`
      )
      .run(
        cadFileId,
        cadFile?.checksum || existing.cadFileChecksum,
        drawingFileId,
        drawingFile?.checksum || existing.drawingFileChecksum,
        camFileId,
        camFile?.checksum || existing.camFileChecksum,
        materialId,
        materialSpec,
        stockDimensions ? JSON.stringify(stockDimensions) : null,
        mfgReqs ? JSON.stringify(mfgReqs) : null,
        applicableProcess,
        pilotMachineId,
        JSON.stringify(pilotToolingIds),
        pilotWorkholdingId,
        pilotQuotationId,
        assignedReviewerId,
        JSON.stringify(evidenceSources),
        nextStatus,
        JSON.stringify(completeness),
        now,
        componentId
      );

    recordAuditEvent({
      userId: actorUserId,
      actionType: 'benchmark_component_updated',
      entityType: 'benchmark_component',
      entityId: componentId,
      actionSummary: `Updated CAD/resource bindings for benchmark component ${existing.componentCode}`,
    });

    return this.getComponentById(componentId)!;
  }

  public getComponentById(id: string): BenchmarkComponentDTO | null {
    const row = this.db.prepare('SELECT * FROM benchmark_components WHERE id = ? LIMIT 1;').get(id) as any;
    if (!row) return null;
    return this.mapComponentRow(row);
  }

  public listComponentsByCampaign(campaignId: string): BenchmarkComponentDTO[] {
    const rows = this.db
      .prepare('SELECT * FROM benchmark_components WHERE campaign_id = ? ORDER BY created_at ASC;')
      .all(campaignId) as any[];
    return rows.map((r) => this.mapComponentRow(r));
  }

  private computeCompletenessSnapshot(ctx: {
    cadFileId: string | null;
    drawingFileId: string | null;
    camFileId: string | null;
    materialId: string | null;
    materialSpec: string | null;
    stockDimensions: any | null;
    pilotMachineId: string | null;
    pilotToolingIds: string[];
    pilotWorkholdingId: string | null;
    pilotQuotationId: string | null;
    hasReferenceEvidence: boolean;
    hasAnalysisSnapshot: boolean;
    hasAssessment: boolean;
  }): Record<string, any> {
    const checks = {
      hasCadFile: Boolean(ctx.cadFileId),
      hasDrawingFile: Boolean(ctx.drawingFileId),
      hasCamFile: Boolean(ctx.camFileId),
      hasMaterialSpec: Boolean(ctx.materialId || ctx.materialSpec),
      hasStockDimensions: Boolean(ctx.stockDimensions),
      hasMachineReference: Boolean(ctx.pilotMachineId),
      hasToolingReference: ctx.pilotToolingIds.length > 0,
      hasFixtureReference: Boolean(ctx.pilotWorkholdingId),
      hasQuotation: Boolean(ctx.pilotQuotationId),
      hasReferenceEvidence: ctx.hasReferenceEvidence,
      hasAnalysisSnapshot: ctx.hasAnalysisSnapshot,
      hasEngineerAssessment: ctx.hasAssessment,
    };
    const vals = Object.values(checks);
    const provided = vals.filter(Boolean).length;
    const missingRequired: string[] = [];
    if (!checks.hasCadFile) missingRequired.push('CAD file (STEP/IGES)');
    if (!checks.hasMaterialSpec) missingRequired.push('Material specification');
    if (!checks.hasReferenceEvidence) missingRequired.push('Independent reference evidence');

    return {
      ...checks,
      providedFieldsCount: provided,
      totalTrackedFields: vals.length,
      completenessPct: Math.round((provided / vals.length) * 100),
      readyForAnalysis: Boolean(checks.hasCadFile || checks.hasMaterialSpec),
      missingRequired,
    };
  }

  private mapComponentRow(row: any): BenchmarkComponentDTO {
    return {
      id: row.id,
      campaignId: row.campaign_id,
      organizationId: row.organization_id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      componentCode: row.component_code,
      componentCategory: row.component_category,
      name: row.name,
      partNumber: row.part_number,
      revision: row.revision,
      cadFileId: row.cad_file_id,
      cadFileChecksum: row.cad_file_checksum,
      drawingFileId: row.drawing_file_id,
      drawingFileChecksum: row.drawing_file_checksum,
      camFileId: row.cam_file_id,
      camFileChecksum: row.cam_file_checksum,
      materialId: row.material_id,
      materialSpec: row.material_spec,
      stockDimensions: row.stock_dimensions_json ? JSON.parse(row.stock_dimensions_json) : null,
      manufacturingRequirements: row.manufacturing_requirements_json ? JSON.parse(row.manufacturing_requirements_json) : null,
      applicableProcess: row.applicable_process,
      pilotMachineId: row.pilot_machine_id,
      pilotToolingIds: JSON.parse(row.pilot_tooling_ids_json || '[]'),
      pilotWorkholdingId: row.pilot_workholding_id,
      pilotQuotationId: row.pilot_quotation_id,
      assignedReviewerId: row.assigned_reviewer_id,
      evidenceSources: JSON.parse(row.evidence_sources_json || '[]'),
      overallStatus: row.overall_status,
      dataCompleteness: JSON.parse(row.data_completeness_json || '{}'),
      analysisSnapshot: row.analysis_snapshot_json ? JSON.parse(row.analysis_snapshot_json) : null,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // ── 3. Immutable Independent Reference Baseline & Evidence ────────────────────

  public createReferenceDataset(input: {
    componentId: string;
    referenceSource: string;
    referenceMethod: string;
    responsibleReviewer: string;
    referenceDate: string;
    sourceDocument?: string;
    notes?: string;
    createdBy: string;
  }): any {
    const comp = this.getComponentById(input.componentId);
    if (!comp) throw new Error(`Component "${input.componentId}" not found`);

    assertValidIndependentSource(input.referenceSource, `${input.referenceMethod} ${input.sourceDocument || ''}`);

    const verRow = this.db
      .prepare('SELECT COALESCE(MAX(version), 0) AS maxV FROM benchmark_reference_datasets WHERE component_id = ?;')
      .get(input.componentId) as { maxV: number };
    const version = Number(verRow?.maxV || 0) + 1;
    const id = `refds-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const checksum = createHash('sha256')
      .update(
        JSON.stringify({
          componentId: input.componentId,
          version,
          referenceSource: input.referenceSource,
          referenceMethod: input.referenceMethod,
          responsibleReviewer: input.responsibleReviewer,
          referenceDate: input.referenceDate,
          sourceDocument: input.sourceDocument || null,
        })
      )
      .digest('hex');

    this.db
      .prepare(
        `INSERT INTO benchmark_reference_datasets (
          id, component_id, organization_id, workspace_id, version,
          reference_source, reference_method, responsible_reviewer,
          reference_date, source_document, notes, is_locked, checksum_sha256, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?);`
      )
      .run(
        id,
        comp.id,
        comp.organizationId,
        comp.workspaceId,
        version,
        input.referenceSource,
        input.referenceMethod,
        input.responsibleReviewer,
        input.referenceDate,
        input.sourceDocument || null,
        input.notes || null,
        checksum,
        input.createdBy,
        now
      );

    return this.db.prepare('SELECT * FROM benchmark_reference_datasets WHERE id = ?;').get(id);
  }

  public addReferenceEvidence(input: {
    referenceDatasetId?: string;
    componentId: string;
    domain: BenchmarkDomain;
    metricKey: string;
    metricLabel: string;
    referenceValue?: number | null;
    referenceText?: string | null;
    referenceJson?: Record<string, any> | null;
    unit: string;
    uncertainty?: number | null;
    uncertaintyUnit?: string | null;
    acceptanceToleranceAbs?: number | null;
    acceptanceTolerancePct?: number | null;
    sourceType: string;
    sourceDetail: string;
    measurementMethod: string;
    responsibleReviewer: string;
    measurementDate: string;
    evidenceFileId?: string | null;
    supersedesId?: string | null;
    createdBy: string;
    isCopilotAutonomous?: boolean;
  }): any {
    if (input.isCopilotAutonomous) {
      throw new Error('Copilot cannot invent or directly author independent reference measurements.');
    }

    const comp = this.getComponentById(input.componentId);
    if (!comp) throw new Error(`Component "${input.componentId}" not found`);

    assertValidIndependentSource(input.sourceType, input.sourceDetail);

    let datasetId = input.referenceDatasetId;
    if (!datasetId) {
      const existingDs = this.db
        .prepare('SELECT id FROM benchmark_reference_datasets WHERE component_id = ? ORDER BY version DESC LIMIT 1;')
        .get(comp.id) as { id: string } | undefined;
      if (existingDs) {
        datasetId = existingDs.id;
      } else {
        const createdDs = this.createReferenceDataset({
          componentId: comp.id,
          referenceSource: input.sourceType,
          referenceMethod: input.measurementMethod,
          responsibleReviewer: input.responsibleReviewer,
          referenceDate: input.measurementDate,
          sourceDocument: input.sourceDetail,
          createdBy: input.createdBy,
        });
        datasetId = createdDs.id;
      }
    }

    const revRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(revision_number), 0) AS maxR FROM benchmark_reference_evidence WHERE component_id = ? AND domain = ? AND metric_key = ?;'
      )
      .get(comp.id, input.domain, input.metricKey) as { maxR: number };
    const revisionNumber = Number(revRow?.maxR || 0) + 1;

    const id = `refev-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const evidenceFile = input.evidenceFileId ? fileStorageService.getFileById(input.evidenceFileId) : null;
    const checksum =
      evidenceFile?.checksum ||
      createHash('sha256')
        .update(
          JSON.stringify({
            componentId: comp.id,
            domain: input.domain,
            metricKey: input.metricKey,
            referenceValue: input.referenceValue ?? null,
            referenceText: input.referenceText ?? null,
            referenceJson: input.referenceJson ?? null,
            unit: input.unit,
            sourceType: input.sourceType,
            sourceDetail: input.sourceDetail,
            measurementDate: input.measurementDate,
          })
        )
        .digest('hex');

    this.db
      .prepare(
        `INSERT INTO benchmark_reference_evidence (
          id, reference_dataset_id, component_id, organization_id, workspace_id,
          domain, metric_key, metric_label, reference_value, reference_text, reference_json,
          unit, uncertainty, uncertainty_unit, acceptance_tolerance_abs, acceptance_tolerance_pct,
          source_type, source_detail, measurement_method, responsible_reviewer, measurement_date,
          evidence_file_id, evidence_checksum_sha256, revision_number, supersedes_id, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        datasetId ?? null,
        comp.id,
        comp.organizationId,
        comp.workspaceId,
        input.domain,
        input.metricKey,
        input.metricLabel,
        input.referenceValue ?? null,
        input.referenceText ?? null,
        input.referenceJson ? JSON.stringify(input.referenceJson) : null,
        input.unit,
        input.uncertainty ?? null,
        input.uncertaintyUnit || null,
        input.acceptanceToleranceAbs ?? null,
        input.acceptanceTolerancePct ?? null,
        input.sourceType,
        input.sourceDetail,
        input.measurementMethod,
        input.responsibleReviewer,
        input.measurementDate,
        input.evidenceFileId || null,
        checksum,
        revisionNumber,
        input.supersedesId || null,
        input.createdBy,
        now
      );

    // Refresh completeness
    this.updateComponentArtifacts(comp.id, {}, input.createdBy);

    recordAuditEvent({
      userId: input.createdBy,
      actionType: 'benchmark_reference_evidence_added',
      entityType: 'benchmark_reference_evidence',
      entityId: id,
      actionSummary: `Recorded immutable independent reference [${input.domain}:${input.metricKey}] for ${comp.componentCode} from ${input.sourceDetail}`,
    });

    return this.getReferenceEvidenceById(id);
  }

  /**
   * Explicitly forbids modifying existing immutable reference evidence in-place.
   */
  public modifyReferenceEvidence(evidenceId: string): never {
    throw new Error(
      `Immutable reference evidence "${evidenceId}" cannot be modified or overwritten. Submit a new revision via supersedesId.`
    );
  }

  public getReferenceEvidenceById(id: string): any | null {
    const row = this.db.prepare('SELECT * FROM benchmark_reference_evidence WHERE id = ? LIMIT 1;').get(id) as any;
    return row ? this.mapEvidenceRow(row) : null;
  }

  public listReferenceEvidence(componentId: string, latestOnly = false): any[] {
    const rows = this.db
      .prepare('SELECT * FROM benchmark_reference_evidence WHERE component_id = ? ORDER BY domain ASC, metric_key ASC, revision_number DESC;')
      .all(componentId) as any[];
    const mapped = rows.map((r) => this.mapEvidenceRow(r));
    if (!latestOnly) return mapped;
    const seen = new Set<string>();
    return mapped.filter((item) => {
      const k = `${item.domain}::${item.metricKey}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  private mapEvidenceRow(r: any): any {
    return {
      id: r.id,
      referenceDatasetId: r.reference_dataset_id,
      componentId: r.component_id,
      organizationId: r.organization_id,
      workspaceId: r.workspace_id,
      domain: r.domain,
      metricKey: r.metric_key,
      metricLabel: r.metric_label,
      referenceValue: r.reference_value !== null ? Number(r.reference_value) : null,
      referenceText: r.reference_text,
      referenceJson: r.reference_json ? JSON.parse(r.reference_json) : null,
      unit: r.unit,
      uncertainty: r.uncertainty !== null ? Number(r.uncertainty) : null,
      uncertaintyUnit: r.uncertainty_unit,
      acceptanceToleranceAbs: r.acceptance_tolerance_abs !== null ? Number(r.acceptance_tolerance_abs) : null,
      acceptanceTolerancePct: r.acceptance_tolerance_pct !== null ? Number(r.acceptance_tolerance_pct) : null,
      sourceType: r.source_type,
      sourceDetail: r.source_detail,
      measurementMethod: r.measurement_method,
      responsibleReviewer: r.responsible_reviewer,
      measurementDate: r.measurement_date,
      evidenceFileId: r.evidence_file_id,
      evidenceChecksumSha256: r.evidence_checksum_sha256,
      revisionNumber: r.revision_number,
      supersedesId: r.supersedes_id,
      createdBy: r.created_by,
      createdAt: r.created_at,
    };
  }

  // ── 4. Deterministic Quantum MechAI Component Analysis Runner ─────────────────

  public async runComponentAnalysis(
    componentId: string,
    actorUserId: string,
    workspaceIds?: string[]
  ): Promise<{ component: BenchmarkComponentDTO; analysisSnapshot: Record<string, any> }> {
    const comp = this.getComponentById(componentId);
    if (!comp) throw new Error(`Component "${componentId}" not found`);

    let geomAnalysis: any = null;
    if (comp.cadFileId) {
      geomAnalysis = geometryIntelligenceService.getLatestAnalysisForFile(comp.cadFileId);
      if (!geomAnalysis || !['completed', 'failed'].includes(geomAnalysis.status)) {
        const started = geometryIntelligenceService.startGeometryAnalysis(comp.cadFileId, actorUserId);
        geomAnalysis = await geometryIntelligenceService.waitForAnalysis(started.id, 30000);
      }
    }

    return this.executeComponentAnalysisWithGeometry(comp, geomAnalysis, actorUserId, workspaceIds);
  }

  public runComponentAnalysisSync(
    componentId: string,
    actorUserId: string,
    workspaceIds?: string[]
  ): { component: BenchmarkComponentDTO; analysisSnapshot: Record<string, any> } {
    const comp = this.getComponentById(componentId);
    if (!comp) throw new Error(`Component "${componentId}" not found`);
    const geomAnalysis = comp.cadFileId
      ? geometryIntelligenceService.getLatestAnalysisForFile(comp.cadFileId)
      : null;
    return this.executeComponentAnalysisWithGeometry(comp, geomAnalysis, actorUserId, workspaceIds);
  }

  private executeComponentAnalysisWithGeometry(
    comp: BenchmarkComponentDTO,
    geomAnalysis: any,
    actorUserId: string,
    workspaceIds?: string[]
  ): { component: BenchmarkComponentDTO; analysisSnapshot: Record<string, any> } {
    const snapshot: Record<string, any> = {
      executedAt: new Date().toISOString(),
      executedBy: actorUserId,
      domains: {},
    };

    // 4A. CAD Geometry Analysis
    if (comp.cadFileId) {
      if (geomAnalysis && geomAnalysis.status === 'completed') {
        const summary = geomAnalysis.summary || {};
        const dims = summary.boundingBox?.dimensions || [null, null, null];
        const features: any[] = geomAnalysis.features || [];
        const holes = features.filter((f) =>
          ['through_hole', 'blind_hole', 'counterbore', 'countersink', 'cylindrical_bore', 'hole'].includes(f.featureType)
        );
        const pockets = features.filter((f) => ['pocket', 'slot'].includes(f.featureType));
        const wt = geomAnalysis.wallThicknessSummary || {};

        snapshot.domains.CAD_GEOMETRY = {
          status: 'COMPLETED',
          predictionMethod: geomAnalysis.measurementBasis || 'brep_exact',
          kernel: geomAnalysis.kernelName || 'OpenCASCADE OCP',
          metrics: {
            solid_count: { value: summary.solidCount ?? 1, unit: 'count' },
            topology_valid: { text: summary.isValidBrep === false ? 'invalid' : 'valid', unit: 'boolean' },
            volume_mm3: { value: summary.volumeMm3 ?? null, unit: 'mm3' },
            surface_area_mm2: { value: summary.surfaceAreaMm2 ?? null, unit: 'mm2' },
            bbox_x_mm: { value: dims[0] ?? null, unit: 'mm' },
            bbox_y_mm: { value: dims[1] ?? null, unit: 'mm' },
            bbox_z_mm: { value: dims[2] ?? null, unit: 'mm' },
            recognized_feature_count: { value: features.length, unit: 'count' },
            hole_count: { value: holes.length, unit: 'count' },
            primary_hole_diameter_mm: { value: holes[0]?.diameterMm ?? null, unit: 'mm' },
            pocket_count: { value: pockets.length, unit: 'count' },
            min_wall_thickness_mm: { value: wt.minMm ?? null, unit: 'mm' },
          },
          features,
        };
      } else {
        snapshot.domains.CAD_GEOMETRY = {
          status: 'FAILED_OR_INCOMPLETE',
          reason: geomAnalysis?.errorMessage || 'Geometry analysis did not complete',
          metrics: {},
        };
      }
    } else {
      snapshot.domains.CAD_GEOMETRY = {
        status: 'INSUFFICIENT_DATA',
        reason: 'No CAD file uploaded for this component.',
        metrics: {},
      };
    }

    // 4B. Engineering Calculations (Strictly when genuine loads, geometry & material exist)
    const reqs = comp.manufacturingRequirements || {};
    const mat = comp.materialId ? resourceService.getMaterialById(comp.materialId, { workspaceIds }) : null;
    const hasTraceableMaterial = !!mat &&
      mat.verificationStatus === 'verified' &&
      Boolean(mat.sourceCitation?.trim() || mat.source?.sourceName?.trim()) &&
      Number.isFinite(mat.yieldStrength) && mat.yieldStrength > 0 &&
      Number.isFinite(mat.tensileStrength) && mat.tensileStrength > 0 &&
      Number.isFinite(mat.elasticModulus) && mat.elasticModulus > 0;
    const hasExplicitShaftInputs =
      typeof reqs.diameterMm === 'number' && Number.isFinite(reqs.diameterMm) && reqs.diameterMm > 0 &&
      typeof reqs.lengthMm === 'number' && Number.isFinite(reqs.lengthMm) && reqs.lengthMm > 0 &&
      typeof reqs.torqueNm === 'number' && Number.isFinite(reqs.torqueNm) && reqs.torqueNm >= 0 &&
      typeof reqs.radialForceN === 'number' && Number.isFinite(reqs.radialForceN) && reqs.radialForceN >= 0 &&
      (reqs.torqueNm > 0 || reqs.radialForceN > 0) &&
      typeof reqs.rpm === 'number' && Number.isFinite(reqs.rpm) && reqs.rpm > 0 &&
      typeof reqs.operatingTempC === 'number' && Number.isFinite(reqs.operatingTempC) && reqs.operatingTempC > -273.15 &&
      typeof reqs.targetSafetyFactor === 'number' && Number.isFinite(reqs.targetSafetyFactor) && reqs.targetSafetyFactor >= 1 &&
      (reqs.criterion === 'Von Mises' || reqs.criterion === 'Tresca') &&
      reqs.bendingLoadCase === 'simply_supported_midspan_point' &&
      typeof reqs.deflectionLimitRatio === 'number' && Number.isFinite(reqs.deflectionLimitRatio) && reqs.deflectionLimitRatio > 0;
    if (hasExplicitShaftInputs && hasTraceableMaterial) {
      const calc = calculateFullShaftAnalysis({
        diameterMm: reqs.diameterMm,
        lengthMm: reqs.lengthMm,
        torqueNm: reqs.torqueNm,
        radialForceN: reqs.radialForceN,
        bendingLoadCase: reqs.bendingLoadCase,
        rpm: reqs.rpm,
        yieldStrengthMPa: mat!.yieldStrength,
        tensileStrengthMPa: mat!.tensileStrength,
        elasticModulusGPa: mat!.elasticModulus,
        operatingTempC: reqs.operatingTempC,
        targetSafetyFactor: reqs.targetSafetyFactor,
        criterion: reqs.criterion,
        deflectionLimitRatio: reqs.deflectionLimitRatio,
      });

      snapshot.domains.ENGINEERING_CALCULATION = {
        status: 'COMPLETED',
        predictionMethod: 'analytical_mechanics',
        governingEquations: [
          'Bending normal stress: sigma_b = 32 * M / (pi * d^3)',
          'Torsional shear stress: tau = 16 * T / (pi * d^3)',
          `Equivalent stress (${reqs.criterion || 'Von Mises'}): sigma_eq = sqrt(sigma_b^2 + 3 * tau^2)`,
          'Midspan deflection: delta_max = F * L^3 / (48 * E * I)',
        ],
        boundaryConditions: reqs.boundaryConditions || 'Simply supported span at bearing journals, concentrated radial load at midspan',
        materialProperties: {
          materialName: mat.name,
          yieldStrengthMPa: mat.yieldStrength,
          elasticModulusGPa: mat.elasticModulus,
        },
        assumptions: calc.combinedStress.assumptions || [],
        metrics: {
          torsional_shear_stress_mpa: { value: calc.torsion.result.shearStressMPa, unit: 'MPa' },
          bending_stress_mpa: { value: calc.bending.result.bendingStressMPa, unit: 'MPa' },
          equivalent_stress_mpa: { value: calc.combinedStress.result.equivalentStressMPa, unit: 'MPa' },
          max_deflection_mm: { value: calc.deflection.result.maxDeflectionMm, unit: 'mm' },
          factor_of_safety: { value: calc.combinedStress.result.factorOfSafety, unit: 'ratio' },
          bending_moment_nm: { value: calc.bending.result.bendingMomentNm, unit: 'Nm' },
          shaft_torque_nm: { value: Number(reqs.torqueNm ?? 0), unit: 'Nm' },
        },
      };
    } else {
      const missingCalc: string[] = [];
      if (!reqs.diameterMm) missingCalc.push('diameterMm');
      if (!reqs.lengthMm) missingCalc.push('lengthMm');
      if (reqs.torqueNm === undefined && reqs.radialForceN === undefined) missingCalc.push('torqueNm or radialForceN');
      if (!mat) missingCalc.push('verified material specification (yieldStrength, elasticModulus)');
      snapshot.domains.ENGINEERING_CALCULATION = {
        status: 'INSUFFICIENT_DATA',
        reason: `Cannot perform structural mechanics calculation without genuine inputs: missing ${missingCalc.join(', ')}`,
        metrics: {},
      };
    }

    // 4C. DFM Inspection
    if (comp.cadFileId && geomAnalysis?.status === 'completed') {
      const pilotMach = comp.pilotMachineId ? industrialPilotService.getPilotMachineById(comp.pilotMachineId) : null;
      const dfm = manufacturabilityInspectionService.runInspection({
        fileId: comp.cadFileId,
        analysisId: geomAnalysis.id,
        materialId: comp.materialId,
        machineId: pilotMach?.machineResourceId || null,
        targetProcess: (comp.applicableProcess as any) || 'auto',
        workspaceIds,
        actorUserId,
      });

      const findings: any[] = dfm.findings || [];
      snapshot.domains.DFM_FINDINGS = {
        status: 'COMPLETED',
        predictionMethod: 'deterministic_dfm_rules',
        overallOutcome: dfm.overallOutcome,
        findingsCount: findings.length,
        findings: findings.map((f) => ({
          id: f.id,
          category: f.category,
          severity: f.severity,
          title: f.title,
          measuredValue: f.measuredValue,
          unit: f.unit,
        })),
        metrics: {
          dfm_overall_outcome: { text: dfm.overallOutcome, unit: 'category' },
          dfm_issue_count: { value: findings.filter((f) => f.severity === 'FAIL' || f.severity === 'WARNING').length, unit: 'count' },
        },
      };
    } else {
      snapshot.domains.DFM_FINDINGS = {
        status: 'INSUFFICIENT_DATA',
        reason: 'Completed CAD geometry analysis required for DFM inspection.',
        metrics: {},
      };
    }

    // 4D. Process Planning & Cutting Physics
    if (comp.projectId && comp.cadFileId && geomAnalysis?.status === 'completed') {
      try {
        const pilotMach = comp.pilotMachineId ? industrialPilotService.getPilotMachineById(comp.pilotMachineId) : null;
        const plan = processPlanningService.generateProcessPlan({
          projectId: comp.projectId,
          fileId: comp.cadFileId,
          materialId: comp.materialId,
          machineId: pilotMach?.machineResourceId || null,
          targetProcess: (comp.applicableProcess as any) || 'auto',
          actorUserId,
          workspaceIds,
        });

        const ops: any[] = plan.operations || [];
        const firstCuttingOp = ops.find((o) => o.cuttingParameters && o.cuttingParameters.spindleRpm);
        const cp = firstCuttingOp?.cuttingParameters || null;
        const matProfile = comp.materialId
          ? (this.db.prepare('SELECT * FROM material_machining_profiles WHERE material_id = ? LIMIT 1;').get(comp.materialId) as any)
          : null;

        snapshot.domains.PROCESS_PLANNING = {
          status: 'COMPLETED',
          predictionMethod: 'feature_dag_planner',
          selectedMachine: plan.selectedMachineName || null,
          setupCount: plan.setupCount ?? null,
          operationCount: ops.length,
          operationSequence: ops.map((o) => o.operationType),
          recommendedStock: plan.recommendedStock || null,
          metrics: {
            setup_count: { value: plan.setupCount ?? null, unit: 'count' },
            operation_count: { value: ops.length, unit: 'count' },
            predicted_cycle_time_min: { value: plan.estimatedCycleTimeMin ?? null, unit: 'min' },
          },
        };

        snapshot.domains.CUTTING_PHYSICS = {
          status: cp ? 'COMPLETED' : 'INSUFFICIENT_DATA',
          predictionMethod: 'kienzle_specific_cutting_force',
          kc11SourceVerification: matProfile?.verification_status || 'unverified_generic',
          metrics: cp
            ? {
                cutting_speed_m_min: { value: cp.cuttingSpeedMMin, unit: 'm/min' },
                spindle_rpm: { value: cp.spindleRpm, unit: 'rpm' },
                feed_per_tooth_mm: { value: cp.feedPerToothMm, unit: 'mm' },
                feed_rate_mm_min: { value: cp.tableFeedMmMin, unit: 'mm/min' },
                axial_depth_mm: { value: cp.axialDepthMm, unit: 'mm' },
                radial_width_mm: { value: cp.radialWidthMm, unit: 'mm' },
                mrr_cm3_min: { value: cp.mrrCm3Min, unit: 'cm3/min' },
                spindle_power_kw: { value: cp.requiredPowerKw, unit: 'kW' },
                spindle_torque_nm: { value: cp.requiredTorqueNm, unit: 'Nm' },
              }
            : {},
        };
      } catch (err: any) {
        snapshot.domains.PROCESS_PLANNING = { status: 'INSUFFICIENT_DATA', reason: err.message, metrics: {} };
        snapshot.domains.CUTTING_PHYSICS = { status: 'INSUFFICIENT_DATA', reason: err.message, metrics: {} };
      }
    } else {
      snapshot.domains.PROCESS_PLANNING = {
        status: 'INSUFFICIENT_DATA',
        reason: 'Linked project, completed CAD geometry, and resource bindings required for process planning.',
        metrics: {},
      };
      snapshot.domains.CUTTING_PHYSICS = {
        status: 'INSUFFICIENT_DATA',
        reason: 'Process plan with verified material kc1.1 and machine required.',
        metrics: {},
      };
    }

    // 4E. CAM & CNC Simulation (strictly distinguishes voxel approximation vs exact B-Rep vs physical observation)
    if (comp.camFileId) {
      try {
        const pilotMach = comp.pilotMachineId ? industrialPilotService.getPilotMachineById(comp.pilotMachineId) : null;
        const camRes = camInspectionService.runInspection({
          fileId: comp.camFileId,
          machineId: pilotMach?.machineResourceId || null,
          materialId: comp.materialId,
          cadFileId: comp.cadFileId,
          workspaceIds,
          actorUserId,
        });
        const ts = camRes.toolpathSummary || {};
        const ct = camRes.report?.cycleTimeSummary || {};
        snapshot.domains.CAM_VALIDATION = {
          status: 'COMPLETED',
          predictionMethod: 'iso6983_gcode_kinematics',
          overallStatus: camRes.overallStatus,
          metrics: {
            total_distance_mm: { value: ts.totalDistanceMm ?? null, unit: 'mm' },
            cutting_distance_mm: { value: ts.cuttingDistanceMm ?? null, unit: 'mm' },
            rapid_distance_mm: { value: ts.rapidDistanceMm ?? null, unit: 'mm' },
            cam_cycle_time_min: { value: ct.estimatedCycleTimeSec != null ? r4(ct.estimatedCycleTimeSec / 60) : null, unit: 'min' },
            rapid_plunge_count: { value: camRes.rapidPlungeCount ?? 0, unit: 'count' },
          },
        };

        if (comp.projectId && pilotMach?.machineResourceId && comp.stockDimensions) {
          const simCfg = cncSimulationService.createConfiguration({
            projectId: comp.projectId,
            name: `Benchmark Simulation ${comp.componentCode}`,
            cadFileId: comp.cadFileId,
            gcodeFileId: comp.camFileId,
            machineId: pilotMach.machineResourceId,
            stockDimensions: comp.stockDimensions,
            createdBy: actorUserId,
          });
          const simRun = cncSimulationService.runSimulation(simCfg.id, actorUserId);
          snapshot.domains.CNC_SIMULATION = {
            status: 'COMPLETED',
            predictionMethod: simRun.materialRemoval?.method === 'exact_brep_subtraction' ? 'brep_exact' : 'voxel_approximation',
            observationType: 'predicted_collision',
            physicallyValidated: false,
            overallVerdict: simRun.overallVerdict,
            metrics: {
              predicted_collision_count: { value: (simRun.collisions || []).filter((c: any) => c.severity === 'CRITICAL').length, unit: 'count' },
              removed_volume_mm3: { value: simRun.materialRemoval?.removedVolumeMm3 ?? null, unit: 'mm3' },
              mean_cad_deviation_mm: { value: simRun.cadDeviation?.meanDeviationMm ?? null, unit: 'mm' },
            },
          };
        } else {
          snapshot.domains.CNC_SIMULATION = {
            status: 'INSUFFICIENT_DATA',
            reason: 'Project, machine resource ID, and stock dimensions required for CNC simulation.',
            metrics: {},
          };
        }
      } catch (err: any) {
        snapshot.domains.CAM_VALIDATION = { status: 'FAILED', reason: err.message, metrics: {} };
        snapshot.domains.CNC_SIMULATION = { status: 'INSUFFICIENT_DATA', reason: err.message, metrics: {} };
      }
    } else {
      snapshot.domains.CAM_VALIDATION = { status: 'INSUFFICIENT_DATA', reason: 'No CAM/G-code program linked.', metrics: {} };
      snapshot.domains.CNC_SIMULATION = { status: 'INSUFFICIENT_DATA', reason: 'No CAM/G-code program linked.', metrics: {} };
    }

    // 4F. Machining Stability (Real machine-specific measured modal data ONLY)
    const modal = reqs.modalData;
    if (
      modal &&
      typeof modal.naturalFrequencyHz === 'number' &&
      typeof modal.modalStiffnessNm === 'number' &&
      typeof modal.dampingRatio === 'number' &&
      modal.frfSource &&
      modal.measurementDate &&
      modal.frfSource !== 'demonstration'
    ) {
      const toolGeom = resolveToolAssemblyGeometry(comp.pilotToolingIds?.[0] || 'default-tool', null, workspaceIds);
      const stab = CuttingStabilityEngine.evaluateStability({
        tool: toolGeom,
        materialId: comp.materialId || '',
        spindleSpeedRpm: Number(modal.operatingRpm || reqs.rpm || 6000),
        axialDepthCutMm: Number(modal.axialDepthCutMm || 1.5),
        radialWidthCutMm: Number(modal.radialWidthCutMm || toolGeom.cuttingDiameterMm * 0.5),
        naturalFrequencyHz: modal.naturalFrequencyHz,
        modalStiffnessNm: modal.modalStiffnessNm,
        dampingRatio: modal.dampingRatio,
        provenance: 'measured_frf',
        workspaceIds,
      });
      snapshot.domains.MACHINING_STABILITY = {
        status: 'COMPLETED',
        predictionMethod: 'altintas_budak_analytical_frf',
        modalMetadata: {
          machineId: comp.pilotMachineId,
          spindleConfig: modal.spindleConfig || 'Standard Spindle',
          toolAssembly: comp.pilotToolingIds?.[0] || toolGeom.toolId,
          toolOverhangMm: modal.toolOverhangMm ?? toolGeom.overhangLengthMm,
          frfSource: modal.frfSource,
          measurementMethod: modal.measurementMethod || 'Impact hammer tap test',
          measurementDate: modal.measurementDate,
        },
        metrics: {
          limiting_depth_of_cut_mm: { value: stab.limitingDepthOfCutMm, unit: 'mm' },
          stability_status: { text: stab.status, unit: 'category' },
        },
      };
    } else {
      snapshot.domains.MACHINING_STABILITY = {
        status: 'INSUFFICIENT_DATA',
        reason: 'Measured machine-specific tap-test modal FRF data (fn, k, zeta, frfSource, measurementDate) not supplied. Demo values prohibited.',
        metrics: {},
      };
    }

    // 4G. Production Time & Cost (Only when non-expired quotation & rates exist)
    const quotation = comp.pilotQuotationId
      ? industrialPilotService.listMaterialQuotations(comp.organizationId).find((q) => q.id === comp.pilotQuotationId)
      : null;
    const isValidQuote = quotation && quotation.verificationStatus === 'active_verified';
    if (isValidQuote && snapshot.domains.PROCESS_PLANNING?.metrics?.predicted_cycle_time_min?.value && comp.stockDimensions && mat?.density) {
      const cycleMin = Number(snapshot.domains.PROCESS_PLANNING.metrics.predicted_cycle_time_min.value);
      const stockVolCm3 =
        (comp.stockDimensions.lengthX * comp.stockDimensions.widthY * comp.stockDimensions.heightZ) / 1000;
      const massKg = (stockVolCm3 / 1_000_000) * mat.density;
      const materialCost = r4(massKg * quotation.unitPrice);
      const hourlyRate = typeof reqs.approvedMachineHourlyRate === 'number' ? reqs.approvedMachineHourlyRate : null;

      snapshot.domains.PRODUCTION_TIME_COST = {
        status: hourlyRate !== null ? 'COMPLETED' : 'INSUFFICIENT_DATA',
        predictionMethod: 'verified_quotation_and_rate_model',
        quotationReference: quotation.quotationReference,
        quotationDate: quotation.quotationDate,
        validityEndDate: quotation.validityEndDate,
        currency: quotation.currency,
        metrics: {
          predicted_cycle_time_min: { value: cycleMin, unit: 'min' },
          material_cost: { value: materialCost, unit: quotation.currency },
          total_production_cost: {
            value: hourlyRate !== null ? r4(materialCost + (cycleMin / 60) * hourlyRate) : null,
            unit: quotation.currency,
          },
        },
      };
    } else {
      snapshot.domains.PRODUCTION_TIME_COST = {
        status: 'INSUFFICIENT_DATA',
        reason: !isValidQuote
          ? 'Valid non-expired material quotation missing or expired.'
          : 'Approved machine hourly rate or cycle time estimate missing.',
        metrics: {},
      };
    }

    const hasRef = this.listReferenceEvidence(comp.id).length > 0;
    const nextStatus: ComponentOverallStatus = hasRef ? 'ANALYSIS_COMPLETED' : 'REFERENCE_COMPARISON_PENDING';
    const now = new Date().toISOString();

    this.db
      .prepare('UPDATE benchmark_components SET analysis_snapshot_json = ?, overall_status = ?, updated_at = ? WHERE id = ?;')
      .run(JSON.stringify(snapshot), nextStatus, now, comp.id);

    recordAuditEvent({
      userId: actorUserId,
      actionType: 'benchmark_analysis_executed',
      entityType: 'benchmark_component',
      entityId: comp.id,
      actionSummary: `Executed deterministic Quantum MechAI analysis across 9 validation domains for ${comp.componentCode}`,
    });

    return { component: this.getComponentById(comp.id)!, analysisSnapshot: snapshot };
  }

  // ── 5. Comparison Against Independent Reference & Numerical Error Engine ─────

  public compareComponentAgainstReference(input: {
    componentId: string;
    actorUserId: string;
    explicitPredictions?: Array<{
      domain: BenchmarkDomain;
      metricKey: string;
      predictedValue?: number | null;
      predictedText?: string | null;
      unit?: string;
      predictionMethod?: string;
      observationType?: string;
    }>;
  }): {
    component: BenchmarkComponentDTO;
    runVersion: number;
    comparisons: any[];
    errorMetricsByUnit: any[];
  } {
    const comp = this.getComponentById(input.componentId);
    if (!comp) throw new Error(`Component "${input.componentId}" not found`);

    const campaign = this.getCampaignById(comp.campaignId)!;
    const evidenceList = this.listReferenceEvidence(comp.id, true);
    if (evidenceList.length === 0) {
      this.db
        .prepare("UPDATE benchmark_components SET overall_status = 'REFERENCE_COMPARISON_PENDING', updated_at = ? WHERE id = ?;")
        .run(new Date().toISOString(), comp.id);
      throw new Error('Cannot compare component: no independent reference evidence uploaded.');
    }

    const maxVerRow = this.db
      .prepare('SELECT COALESCE(MAX(run_version), 0) AS maxV FROM benchmark_comparison_results WHERE component_id = ?;')
      .get(comp.id) as { maxV: number };
    const runVersion = Number(maxVerRow?.maxV || 0) + 1;
    const now = new Date().toISOString();
    const snapshot = comp.analysisSnapshot || { domains: {} };

    const explicitMap = new Map<string, any>();
    for (const ep of input.explicitPredictions || []) {
      explicitMap.set(`${ep.domain}::${ep.metricKey}`, ep);
    }

    const insertedComparisons: any[] = [];

    runInTransaction(this.db, () => {
      // Mark old runs is_latest = 0 WITHOUT deleting or overwriting failed benchmark results
      this.db
        .prepare('UPDATE benchmark_comparison_results SET is_latest = 0 WHERE component_id = ?;')
        .run(comp.id);

      for (const ev of evidenceList) {
        const domainSnap = snapshot.domains?.[ev.domain] || {};
        const snapMetric = domainSnap.metrics?.[ev.metricKey] || null;
        const explicit = explicitMap.get(`${ev.domain}::${ev.metricKey}`) || null;

        let predVal: number | null = explicit?.predictedValue ?? snapMetric?.value ?? null;
        const predText: string | null = explicit?.predictedText ?? snapMetric?.text ?? null;
        const predUnit: string = explicit?.unit ?? snapMetric?.unit ?? ev.unit;
        const predMethod: string = explicit?.predictionMethod ?? domainSnap.predictionMethod ?? 'insufficient_data';
        const obsType: string = explicit?.observationType ?? domainSnap.observationType ?? 'computed';

        let unitMismatchError: string | null = null;
        if (predVal !== null && predUnit && ev.unit && predUnit.toLowerCase() !== ev.unit.toLowerCase()) {
          try {
            predVal = convertUnitValue(predVal, predUnit, ev.unit);
          } catch (err: any) {
            unitMismatchError = err.message;
            predVal = null;
          }
        }

        let absErr: number | null = null;
        let pctErr: number | null = null;
        let pctStatus: PercentageErrorStatus = 'NOT_APPLICABLE';
        let status: ComparisonEvalStatus = 'INSUFFICIENT_DATA';
        let categoricalOutcome: CategoricalOutcome = 'NOT_APPLICABLE';
        let investigation: string | null = unitMismatchError;

        if (ev.referenceValue !== null && predVal !== null) {
          const tolPct = ev.acceptanceTolerancePct ?? this.resolveDefaultTolerancePct(ev.domain, campaign.acceptanceThresholds);
          const outcome = evaluateNumericalError({
            predictedValue: predVal,
            referenceValue: ev.referenceValue,
            acceptanceTolerancePct: tolPct,
            acceptanceToleranceAbs: ev.acceptanceToleranceAbs,
            measurementUncertainty: ev.uncertainty,
          });
          absErr = outcome.absoluteError;
          pctErr = outcome.percentageError;
          pctStatus = outcome.percentageErrorStatus;
          status = outcome.status;
          if (status === 'FAIL' || status === 'NEEDS_ENGINEER_REVIEW') {
            investigation = `Discrepancy detected (${pctErr !== null ? `${pctErr}%` : `abs ${absErr} ${ev.unit}`}) using method ${predMethod}.`;
          }
        } else if (ev.referenceText !== null && predText !== null) {
          const refLower = ev.referenceText.trim().toLowerCase();
          const predLower = predText.trim().toLowerCase();
          if (refLower === predLower) {
            status = 'PASS';
            categoricalOutcome = 'AGREEMENT';
          } else {
            status = 'NEEDS_ENGINEER_REVIEW';
            if (refLower.includes('pass') || refLower.includes('suitable')) {
              categoricalOutcome = 'FALSE_POSITIVE';
            } else if (predLower.includes('pass') || predLower.includes('suitable')) {
              categoricalOutcome = 'FALSE_NEGATIVE';
            } else {
              categoricalOutcome = 'DISAGREEMENT';
            }
            investigation = `Categorical mismatch: predicted "${predText}" vs reference "${ev.referenceText}".`;
          }
        } else {
          status = 'INSUFFICIENT_DATA';
          investigation = unitMismatchError || 'Predicted output or reference measurement not available for comparison.';
        }

        const compId = `bcmp-${randomUUID().slice(0, 8)}`;
        this.db
          .prepare(
            `INSERT INTO benchmark_comparison_results (
              id, component_id, campaign_id, organization_id, workspace_id,
              reference_evidence_id, domain, metric_key, metric_label, unit,
              predicted_value, predicted_text, predicted_json,
              reference_value, reference_text, reference_json,
              prediction_method, observation_type, absolute_error, percentage_error,
              percentage_error_status, measurement_uncertainty, status, categorical_outcome,
              disagreement_investigation, run_version, is_latest, evaluated_by, evaluated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?);`
          )
          .run(
            compId,
            comp.id,
            comp.campaignId,
            comp.organizationId,
            comp.workspaceId,
            ev.id,
            ev.domain,
            ev.metricKey,
            ev.metricLabel,
            ev.unit,
            predVal,
            predText,
            null,
            ev.referenceValue,
            ev.referenceText,
            ev.referenceJson ? JSON.stringify(ev.referenceJson) : null,
            predMethod,
            obsType,
            absErr,
            pctErr,
            pctStatus,
            ev.uncertainty,
            status,
            categoricalOutcome,
            investigation,
            runVersion,
            input.actorUserId,
            now
          );

        insertedComparisons.push(this.getComparisonById(compId));
      }

      // Compute strictly per-(domain, unit) error metrics for component
      const grouped = new Map<string, any[]>();
      for (const c of insertedComparisons) {
        const k = `${c.domain}::${c.unit}`;
        const list = grouped.get(k) || [];
        list.push(c);
        grouped.set(k, list);
      }

      this.db
        .prepare('DELETE FROM benchmark_numerical_error_metrics WHERE component_id = ?;')
        .run(comp.id);

      for (const [key, items] of grouped.entries()) {
        const [domain, unit] = key.split('::');
        const agg = aggregateUnitErrorMetrics(domain, unit, items);
        this.db
          .prepare(
            `INSERT INTO benchmark_numerical_error_metrics (
              id, campaign_id, component_id, organization_id, workspace_id,
              domain, unit, sample_count, mae, mape, max_abs_error, rmse,
              error_distribution_json, mean_uncertainty, categorical_summary_json, computed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            `berr-${randomUUID().slice(0, 8)}`,
            comp.campaignId,
            comp.id,
            comp.organizationId,
            comp.workspaceId,
            domain,
            unit,
            agg.sampleCount,
            agg.mae,
            agg.mape,
            agg.maxAbsError,
            agg.rmse,
            JSON.stringify(agg.errorDistribution),
            agg.meanUncertainty,
            JSON.stringify(agg.categoricalSummary),
            now
          );
      }

      // Update component status — NEVER auto-mark VALIDATED without engineer assessment
      const hasFail = insertedComparisons.some((c) => c.status === 'FAIL');
      const allInsufficient = insertedComparisons.every((c) => c.status === 'INSUFFICIENT_DATA');
      const nextStatus: ComponentOverallStatus = allInsufficient
        ? 'INSUFFICIENT_DATA'
        : 'UNDER_ENGINEER_REVIEW';

      this.db
        .prepare('UPDATE benchmark_components SET overall_status = ?, updated_at = ? WHERE id = ?;')
        .run(nextStatus, now, comp.id);
    });

    recordAuditEvent({
      userId: input.actorUserId,
      actionType: 'benchmark_comparison_executed',
      entityType: 'benchmark_component',
      entityId: comp.id,
      actionSummary: `Ran comparison v${runVersion} on ${comp.componentCode} (${insertedComparisons.length} metrics)`,
    });

    const errorMetricsByUnit = this.listNumericalErrorMetrics(comp.campaignId, comp.id);
    return {
      component: this.getComponentById(comp.id)!,
      runVersion,
      comparisons: insertedComparisons,
      errorMetricsByUnit,
    };
  }

  private resolveDefaultTolerancePct(domain: BenchmarkDomain, t: AcceptanceThresholds): number {
    switch (domain) {
      case 'CAD_GEOMETRY':
        return t.cadVolumePct;
      case 'ENGINEERING_CALCULATION':
        return t.engineeringStressPct;
      case 'CUTTING_PHYSICS':
        return t.cuttingPhysicsPct;
      case 'MACHINING_STABILITY':
        return t.stabilityPct;
      case 'PRODUCTION_TIME_COST':
        return t.cycleTimePct;
      default:
        return 5.0;
    }
  }

  public getComparisonById(id: string): any | null {
    const r = this.db.prepare('SELECT * FROM benchmark_comparison_results WHERE id = ? LIMIT 1;').get(id) as any;
    return r ? this.mapComparisonRow(r) : null;
  }

  public listComparisonsByComponent(componentId: string, latestOnly = true): any[] {
    const sql = latestOnly
      ? 'SELECT * FROM benchmark_comparison_results WHERE component_id = ? AND is_latest = 1 ORDER BY domain ASC, metric_key ASC;'
      : 'SELECT * FROM benchmark_comparison_results WHERE component_id = ? ORDER BY run_version DESC, domain ASC;';
    const rows = this.db.prepare(sql).all(componentId) as any[];
    return rows.map((r) => this.mapComparisonRow(r));
  }

  private mapComparisonRow(r: any): any {
    return {
      id: r.id,
      componentId: r.component_id,
      campaignId: r.campaign_id,
      organizationId: r.organization_id,
      workspaceId: r.workspace_id,
      referenceEvidenceId: r.reference_evidence_id,
      domain: r.domain,
      metricKey: r.metric_key,
      metricLabel: r.metric_label,
      unit: r.unit,
      predictedValue: r.predicted_value !== null ? Number(r.predicted_value) : null,
      predictedText: r.predicted_text,
      referenceValue: r.reference_value !== null ? Number(r.reference_value) : null,
      referenceText: r.reference_text,
      predictionMethod: r.prediction_method,
      observationType: r.observation_type,
      absoluteError: r.absolute_error !== null ? Number(r.absolute_error) : null,
      percentageError: r.percentage_error !== null ? Number(r.percentage_error) : null,
      percentageErrorStatus: r.percentage_error_status,
      measurementUncertainty: r.measurement_uncertainty !== null ? Number(r.measurement_uncertainty) : null,
      status: r.status,
      categoricalOutcome: r.categorical_outcome,
      disagreementInvestigation: r.disagreement_investigation,
      runVersion: r.run_version,
      isLatest: Boolean(r.is_latest),
      evaluatedBy: r.evaluated_by,
      evaluatedAt: r.evaluated_at,
    };
  }

  public listNumericalErrorMetrics(campaignId: string, componentId?: string): any[] {
    const rows = componentId
      ? (this.db
          .prepare('SELECT * FROM benchmark_numerical_error_metrics WHERE campaign_id = ? AND component_id = ? ORDER BY domain ASC, unit ASC;')
          .all(campaignId, componentId) as any[])
      : (this.db
          .prepare('SELECT * FROM benchmark_numerical_error_metrics WHERE campaign_id = ? ORDER BY domain ASC, unit ASC;')
          .all(campaignId) as any[]);

    return rows.map((r) => ({
      id: r.id,
      campaignId: r.campaign_id,
      componentId: r.component_id,
      domain: r.domain,
      unit: r.unit,
      sampleCount: r.sample_count,
      mae: r.mae !== null ? Number(r.mae) : null,
      mape: r.mape !== null ? Number(r.mape) : null,
      maxAbsError: r.max_abs_error !== null ? Number(r.max_abs_error) : null,
      rmse: r.rmse !== null ? Number(r.rmse) : null,
      errorDistribution: JSON.parse(r.error_distribution_json || '{}'),
      meanUncertainty: r.mean_uncertainty !== null ? Number(r.mean_uncertainty) : null,
      categoricalSummary: JSON.parse(r.categorical_summary_json || '{}'),
      computedAt: r.computed_at,
    }));
  }

  // ── 6. Authorized Engineer Assessments (Never self-approved by Copilot) ────────

  public recordEngineerAssessment(input: {
    componentId: string;
    domain?: string;
    reviewerId: string;
    reviewerName: string;
    reviewerRole: string;
    decision: 'Accepted' | 'Accepted with limitations' | 'Rejected' | 'Requires revision' | 'Requires additional evidence' | 'Disputed';
    acceptedFindings?: any[];
    rejectedFindings?: any[];
    disputedFindings?: any[];
    comments: string;
    supportingEvidenceRefs?: string[];
    isCopilotAutonomous?: boolean;
  }): any {
    if (input.isCopilotAutonomous || input.reviewerId === 'copilot-agent') {
      throw new Error('Copilot cannot self-approve engineering validation findings. An authorized human engineer must submit the review.');
    }

    const comp = this.getComponentById(input.componentId);
    if (!comp) throw new Error(`Component "${input.componentId}" not found`);

    const evidenceCount = this.listReferenceEvidence(comp.id).length;
    const latestComparisons = this.listComparisonsByComponent(comp.id, true);
    const hasFailedComparison = latestComparisons.some((c) => c.status === 'FAIL');
    const openActions = this.listCorrectiveActions(comp.campaignId, comp.id).filter((ca) =>
      ['OPEN', 'IN_PROGRESS', 'RESOLVED_PENDING_REVALIDATION'].includes(ca.status)
    );

    if (input.decision === 'Accepted') {
      if (evidenceCount === 0 || latestComparisons.length === 0) {
        throw new Error('Cannot mark component VALIDATED without required independent reference evidence and completed comparisons.');
      }
      if (hasFailedComparison || openActions.length > 0) {
        throw new Error(
          'Cannot mark component fully Accepted/VALIDATED while failed comparisons or unresolved corrective actions exist. Use "Accepted with limitations" or "Requires revision".'
        );
      }
    }

    let proposedStatus: ComponentOverallStatus = 'UNDER_ENGINEER_REVIEW';
    if (input.decision === 'Accepted') proposedStatus = 'VALIDATED';
    else if (input.decision === 'Accepted with limitations') {
      proposedStatus = evidenceCount > 0 && latestComparisons.length > 0 ? 'VALIDATED_WITH_LIMITATIONS' : 'INSUFFICIENT_DATA';
    } else if (input.decision === 'Rejected') proposedStatus = 'FAILED';
    else if (input.decision === 'Requires additional evidence') proposedStatus = 'INSUFFICIENT_DATA';

    const id = `beva-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const signature = createHash('sha256')
      .update(`${comp.id}:${input.reviewerId}:${input.decision}:${input.comments}:${now}`)
      .digest('hex');

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO benchmark_engineer_assessments (
            id, component_id, campaign_id, organization_id, workspace_id,
            domain, reviewer_id, reviewer_name, reviewer_role, decision,
            accepted_findings_json, rejected_findings_json, disputed_findings_json,
            comments, supporting_evidence_refs_json, proposed_status, signature_sha256, assessed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          id,
          comp.id,
          comp.campaignId,
          comp.organizationId,
          comp.workspaceId,
          input.domain || 'OVERALL',
          input.reviewerId,
          input.reviewerName,
          input.reviewerRole,
          input.decision,
          JSON.stringify(input.acceptedFindings || []),
          JSON.stringify(input.rejectedFindings || []),
          JSON.stringify(input.disputedFindings || []),
          input.comments,
          JSON.stringify(input.supportingEvidenceRefs || []),
          proposedStatus,
          signature,
          now
        );

      this.db
        .prepare('UPDATE benchmark_components SET overall_status = ?, updated_at = ? WHERE id = ?;')
        .run(proposedStatus, now, comp.id);
    });

    recordAuditEvent({
      userId: input.reviewerId,
      actionType: 'benchmark_engineer_assessment_recorded',
      entityType: 'benchmark_engineer_assessment',
      entityId: id,
      actionSummary: `Engineer ${input.reviewerName} recorded assessment [${input.decision}] -> ${proposedStatus} for ${comp.componentCode}`,
    });

    return this.db.prepare('SELECT * FROM benchmark_engineer_assessments WHERE id = ?;').get(id);
  }

  public listAssessmentsByComponent(componentId: string): any[] {
    const rows = this.db
      .prepare('SELECT * FROM benchmark_engineer_assessments WHERE component_id = ? ORDER BY assessed_at DESC;')
      .all(componentId) as any[];
    return rows.map((r) => ({
      id: r.id,
      componentId: r.component_id,
      campaignId: r.campaign_id,
      domain: r.domain,
      reviewerId: r.reviewer_id,
      reviewerName: r.reviewer_name,
      reviewerRole: r.reviewer_role,
      decision: r.decision,
      acceptedFindings: JSON.parse(r.accepted_findings_json || '[]'),
      rejectedFindings: JSON.parse(r.rejected_findings_json || '[]'),
      disputedFindings: JSON.parse(r.disputed_findings_json || '[]'),
      comments: r.comments,
      supportingEvidenceRefs: JSON.parse(r.supporting_evidence_refs_json || '[]'),
      proposedStatus: r.proposed_status,
      signatureSha256: r.signature_sha256,
      assessedAt: r.assessed_at,
    }));
  }

  // ── 7. Automated Corrective Action Tracking ───────────────────────────────────

  public createCorrectiveAction(input: {
    componentId: string;
    comparisonResultId?: string | null;
    affectedSubsystem: string;
    issueCategory: string;
    severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    title: string;
    description: string;
    linkedCodeModule?: string;
    assignedTo?: string;
    createdBy: string;
  }): any {
    const comp = this.getComponentById(input.componentId);
    if (!comp) throw new Error(`Component "${input.componentId}" not found`);

    const cmpRow = input.comparisonResultId ? this.getComparisonById(input.comparisonResultId) : null;
    const inputSnap = comp.manufacturingRequirements || {};
    const refSnap = cmpRow
      ? {
          metricKey: cmpRow.metricKey,
          referenceValue: cmpRow.referenceValue,
          predictedValue: cmpRow.predictedValue,
          unit: cmpRow.unit,
          absoluteError: cmpRow.absoluteError,
          percentageError: cmpRow.percentageError,
        }
      : {};
    const discrepancy = cmpRow
      ? `${cmpRow.metricLabel}: predicted ${cmpRow.predictedValue ?? cmpRow.predictedText} vs reference ${cmpRow.referenceValue ?? cmpRow.referenceText} ${cmpRow.unit} (abs err: ${cmpRow.absoluteError})`
      : input.description;

    const id = `bca-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO benchmark_corrective_actions (
          id, campaign_id, component_id, organization_id, workspace_id,
          comparison_result_id, affected_subsystem, issue_category, severity,
          title, description, input_snapshot_json, reference_snapshot_json,
          observed_discrepancy, linked_code_module, status, assigned_to,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?);`
      )
      .run(
        id,
        comp.campaignId,
        comp.id,
        comp.organizationId,
        comp.workspaceId,
        input.comparisonResultId || null,
        input.affectedSubsystem,
        input.issueCategory,
        input.severity || 'HIGH',
        input.title,
        input.description,
        JSON.stringify(inputSnap),
        JSON.stringify(refSnap),
        discrepancy,
        input.linkedCodeModule || null,
        input.assignedTo || null,
        input.createdBy,
        now,
        now
      );

    recordAuditEvent({
      userId: input.createdBy,
      actionType: 'benchmark_corrective_action_created',
      entityType: 'benchmark_corrective_action',
      entityId: id,
      actionSummary: `Created corrective action [${input.issueCategory}] on ${comp.componentCode}: ${input.title}`,
    });

    return this.getCorrectiveActionById(id);
  }

  public updateCorrectiveAction(
    actionId: string,
    updates: {
      status?: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED_PENDING_REVALIDATION' | 'VERIFIED_CLOSED' | 'WONT_FIX';
      resolutionNotes?: string;
      linkedCodeModule?: string;
      revalidationComparisonId?: string;
    },
    actorUserId: string
  ): any {
    const existing = this.getCorrectiveActionById(actionId);
    if (!existing) throw new Error(`Corrective action "${actionId}" not found`);

    const now = new Date().toISOString();
    const resolvedAt =
      updates.status === 'VERIFIED_CLOSED' || updates.status === 'RESOLVED_PENDING_REVALIDATION'
        ? now
        : existing.resolvedAt;

    this.db
      .prepare(
        `UPDATE benchmark_corrective_actions SET
          status = ?, resolution_notes = ?, linked_code_module = ?,
          revalidation_comparison_id = ?, updated_at = ?, resolved_at = ?
         WHERE id = ?;`
      )
      .run(
        updates.status || existing.status,
        updates.resolutionNotes ?? existing.resolutionNotes,
        updates.linkedCodeModule ?? existing.linkedCodeModule,
        updates.revalidationComparisonId ?? existing.revalidationComparisonId,
        now,
        resolvedAt,
        actionId
      );

    recordAuditEvent({
      userId: actorUserId,
      actionType: 'benchmark_corrective_action_updated',
      entityType: 'benchmark_corrective_action',
      entityId: actionId,
      actionSummary: `Updated corrective action ${actionId} status -> ${updates.status || existing.status}`,
    });

    return this.getCorrectiveActionById(actionId);
  }

  public revalidateCorrectiveAction(
    actionId: string,
    actorUserId: string,
    explicitPredictions?: any[]
  ): { action: any; comparisonRun: any } {
    const action = this.getCorrectiveActionById(actionId);
    if (!action) throw new Error(`Corrective action "${actionId}" not found`);

    const comparisonRun = this.compareComponentAgainstReference({
      componentId: action.componentId,
      actorUserId,
      explicitPredictions,
    });

    const originalCmp = action.comparisonResultId ? this.getComparisonById(action.comparisonResultId) : null;
    const newCmp = originalCmp
      ? comparisonRun.comparisons.find((c) => c.domain === originalCmp.domain && c.metricKey === originalCmp.metricKey)
      : comparisonRun.comparisons[0];

    const closed = newCmp && newCmp.status === 'PASS' ? 'VERIFIED_CLOSED' : 'RESOLVED_PENDING_REVALIDATION';
    const updatedAction = this.updateCorrectiveAction(
      actionId,
      {
        status: closed,
        revalidationComparisonId: newCmp?.id,
        resolutionNotes: `${action.resolutionNotes || ''} [Revalidated on run v${comparisonRun.runVersion}: ${newCmp?.status || 'DONE'}]`.trim(),
      },
      actorUserId
    );

    return { action: updatedAction, comparisonRun };
  }

  public getCorrectiveActionById(id: string): any | null {
    const r = this.db.prepare('SELECT * FROM benchmark_corrective_actions WHERE id = ? LIMIT 1;').get(id) as any;
    return r ? this.mapCorrectiveActionRow(r) : null;
  }

  public listCorrectiveActions(campaignId: string, componentId?: string): any[] {
    const rows = componentId
      ? (this.db
          .prepare('SELECT * FROM benchmark_corrective_actions WHERE campaign_id = ? AND component_id = ? ORDER BY created_at DESC;')
          .all(campaignId, componentId) as any[])
      : (this.db
          .prepare('SELECT * FROM benchmark_corrective_actions WHERE campaign_id = ? ORDER BY created_at DESC;')
          .all(campaignId) as any[]);
    return rows.map((r) => this.mapCorrectiveActionRow(r));
  }

  private mapCorrectiveActionRow(r: any): any {
    return {
      id: r.id,
      campaignId: r.campaign_id,
      componentId: r.component_id,
      organizationId: r.organization_id,
      workspaceId: r.workspace_id,
      comparisonResultId: r.comparison_result_id,
      affectedSubsystem: r.affected_subsystem,
      issueCategory: r.issue_category,
      severity: r.severity,
      title: r.title,
      description: r.description,
      inputSnapshot: JSON.parse(r.input_snapshot_json || '{}'),
      referenceSnapshot: JSON.parse(r.reference_snapshot_json || '{}'),
      observedDiscrepancy: r.observed_discrepancy,
      linkedCodeModule: r.linked_code_module,
      status: r.status,
      assignedTo: r.assigned_to,
      createdBy: r.created_by,
      resolutionNotes: r.resolution_notes,
      revalidationComparisonId: r.revalidation_comparison_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      resolvedAt: r.resolved_at,
    };
  }

  // ── 8. Campaign Backup & Recovery ─────────────────────────────────────────────

  public exportCampaignBackup(campaignId: string): {
    checksumSha256: string;
    exportedAt: string;
    payload: Record<string, any>;
  } {
    const campaign = this.getCampaignById(campaignId);
    if (!campaign) throw new Error(`Campaign "${campaignId}" not found`);

    const components = this.listComponentsByCampaign(campaignId);
    const referenceDatasets = this.db
      .prepare('SELECT * FROM benchmark_reference_datasets WHERE component_id IN (SELECT id FROM benchmark_components WHERE campaign_id = ?);')
      .all(campaignId);
    const referenceEvidence = this.db
      .prepare('SELECT * FROM benchmark_reference_evidence WHERE component_id IN (SELECT id FROM benchmark_components WHERE campaign_id = ?);')
      .all(campaignId);
    const comparisons = this.db
      .prepare('SELECT * FROM benchmark_comparison_results WHERE campaign_id = ?;')
      .all(campaignId);
    const assessments = this.db
      .prepare('SELECT * FROM benchmark_engineer_assessments WHERE campaign_id = ?;')
      .all(campaignId);
    const correctiveActions = this.db
      .prepare('SELECT * FROM benchmark_corrective_actions WHERE campaign_id = ?;')
      .all(campaignId);

    const payload = {
      schemaVersion: 16,
      campaign,
      components,
      referenceDatasets,
      referenceEvidence,
      comparisons,
      assessments,
      correctiveActions,
    };
    const checksumSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

    return {
      checksumSha256,
      exportedAt: new Date().toISOString(),
      payload,
    };
  }

  public recoverCampaignFromBackup(
    backup: { checksumSha256: string; payload: Record<string, any> },
    actorUserId: string
  ): BenchmarkCampaignDTO {
    const recomputed = createHash('sha256').update(JSON.stringify(backup.payload)).digest('hex');
    if (recomputed !== backup.checksumSha256) {
      throw new Error('Backup integrity check failed: SHA-256 checksum mismatch.');
    }
    const { campaign, components, referenceDatasets, referenceEvidence } = backup.payload;
    if (!campaign || !campaign.id) throw new Error('Invalid campaign backup payload');

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO benchmark_campaigns (
            id, organization_id, workspace_id, campaign_code, title, description,
            target_component_count, status, acceptance_thresholds_json,
            threshold_approved_by, threshold_approved_at, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          campaign.id,
          campaign.organizationId,
          campaign.workspaceId,
          campaign.campaignCode,
          campaign.title,
          campaign.description,
          campaign.targetComponentCount,
          campaign.status,
          JSON.stringify(campaign.acceptanceThresholds),
          campaign.thresholdApprovedBy,
          campaign.thresholdApprovedAt,
          campaign.createdBy,
          campaign.createdAt,
          campaign.updatedAt
        );

      for (const c of components || []) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO benchmark_components (
              id, campaign_id, organization_id, workspace_id, project_id,
              component_code, component_category, name, part_number, revision,
              cad_file_id, cad_file_checksum, drawing_file_id, drawing_file_checksum,
              cam_file_id, cam_file_checksum, material_id, material_spec,
              stock_dimensions_json, manufacturing_requirements_json, applicable_process,
              pilot_machine_id, pilot_tooling_ids_json, pilot_workholding_id, pilot_quotation_id,
              assigned_reviewer_id, evidence_sources_json, overall_status,
              data_completeness_json, analysis_snapshot_json, created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            c.id,
            c.campaignId,
            c.organizationId,
            c.workspaceId,
            c.projectId,
            c.componentCode,
            c.componentCategory,
            c.name,
            c.partNumber,
            c.revision,
            c.cadFileId,
            c.cadFileChecksum,
            c.drawingFileId,
            c.drawingFileChecksum,
            c.camFileId,
            c.camFileChecksum,
            c.materialId,
            c.materialSpec,
            c.stockDimensions ? JSON.stringify(c.stockDimensions) : null,
            c.manufacturingRequirements ? JSON.stringify(c.manufacturingRequirements) : null,
            c.applicableProcess,
            c.pilotMachineId,
            JSON.stringify(c.pilotToolingIds || []),
            c.pilotWorkholdingId,
            c.pilotQuotationId,
            c.assignedReviewerId,
            JSON.stringify(c.evidenceSources || []),
            c.overallStatus,
            JSON.stringify(c.dataCompleteness || {}),
            c.analysisSnapshot ? JSON.stringify(c.analysisSnapshot) : null,
            c.createdBy,
            c.createdAt,
            c.updatedAt
          );
      }

      for (const rd of referenceDatasets || []) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO benchmark_reference_datasets (
              id, component_id, organization_id, workspace_id, version,
              reference_source, reference_method, responsible_reviewer,
              reference_date, source_document, notes, is_locked, checksum_sha256, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            rd.id,
            rd.component_id,
            rd.organization_id,
            rd.workspace_id,
            rd.version,
            rd.reference_source,
            rd.reference_method,
            rd.responsible_reviewer,
            rd.reference_date,
            rd.source_document,
            rd.notes,
            rd.is_locked,
            rd.checksum_sha256,
            rd.created_by,
            rd.created_at
          );
      }

      for (const ev of referenceEvidence || []) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO benchmark_reference_evidence (
              id, reference_dataset_id, component_id, organization_id, workspace_id,
              domain, metric_key, metric_label, reference_value, reference_text, reference_json,
              unit, uncertainty, uncertainty_unit, acceptance_tolerance_abs, acceptance_tolerance_pct,
              source_type, source_detail, measurement_method, responsible_reviewer, measurement_date,
              evidence_file_id, evidence_checksum_sha256, revision_number, supersedes_id, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            ev.id,
            ev.reference_dataset_id,
            ev.component_id,
            ev.organization_id,
            ev.workspace_id,
            ev.domain,
            ev.metric_key,
            ev.metric_label,
            ev.reference_value,
            ev.reference_text,
            ev.reference_json,
            ev.unit,
            ev.uncertainty,
            ev.uncertainty_unit,
            ev.acceptance_tolerance_abs,
            ev.acceptance_tolerance_pct,
            ev.source_type,
            ev.source_detail,
            ev.measurement_method,
            ev.responsible_reviewer,
            ev.measurement_date,
            ev.evidence_file_id,
            ev.evidence_checksum_sha256,
            ev.revision_number,
            ev.supersedes_id,
            ev.created_by,
            ev.created_at
          );
      }
    });

    recordAuditEvent({
      userId: actorUserId,
      actionType: 'benchmark_campaign_recovered',
      entityType: 'benchmark_campaign',
      entityId: campaign.id,
      actionSummary: `Recovered benchmark campaign ${campaign.campaignCode} from verified SHA-256 backup`,
    });

    return this.getCampaignById(campaign.id)!;
  }

  // ── 9. First-Component 11-Category Industrial Pilot Scorecard ─────────────────

  public getComponentPilotScorecard(componentId: string): Array<{
    category: string;
    domainKey: string;
    referenceAvailability: 'AVAILABLE' | 'PARTIAL' | 'NOT_AVAILABLE';
    quantumMechAiResult: string;
    independentResult: string;
    numericalDifference: string;
    acceptanceThreshold: string;
    reviewerDecision: string;
    validationStatus: string;
  }> {
    const comp = this.getComponentById(componentId);
    if (!comp) throw new Error(`Component "${componentId}" not found`);

    const campaign = this.getCampaignById(comp.campaignId)!;
    const evidence = this.listReferenceEvidence(comp.id, true);
    const comparisons = this.listComparisonsByComponent(comp.id, true);
    const assessments = this.listAssessmentsByComponent(comp.id);
    const latestAssessment = assessments[0] || null;
    const snapDomains = comp.analysisSnapshot?.domains || {};

    const categories: Array<{
      category: string;
      domain: BenchmarkDomain | 'SOFTWARE_EXECUTION' | 'DIMENSIONAL_INSPECTION' | 'ENGINEER_ACCEPTANCE';
      thresholdLabel: string;
    }> = [
      { category: 'Software execution', domain: 'SOFTWARE_EXECUTION', thresholdLabel: 'Deterministic completion without unhandled errors' },
      { category: 'CAD geometry agreement', domain: 'CAD_GEOMETRY', thresholdLabel: `±${campaign.acceptanceThresholds.cadVolumePct ?? 1.0}% vol / ±${campaign.acceptanceThresholds.cadDimensionAbsMm ?? 0.05} mm` },
      { category: 'Engineering calculation agreement', domain: 'ENGINEERING_CALCULATION', thresholdLabel: `±${campaign.acceptanceThresholds.engineeringStressPct ?? 3.0}% stress / ±${campaign.acceptanceThresholds.engineeringDeflectionPct ?? 5.0}% defl` },
      { category: 'DFM agreement', domain: 'DFM_FINDINGS', thresholdLabel: 'Categorical agreement with mfg engineer' },
      { category: 'Process planning agreement', domain: 'PROCESS_PLANNING', thresholdLabel: 'Mfg engineer sign-off on setups & sequence' },
      { category: 'Cutting physics agreement', domain: 'CUTTING_PHYSICS', thresholdLabel: `±${campaign.acceptanceThresholds.cuttingPhysicsPct ?? 10.0}% force/power/torque` },
      { category: 'CAM agreement', domain: 'CAM_VALIDATION', thresholdLabel: 'Kinematics & travel compliance' },
      { category: 'CNC simulation agreement', domain: 'CNC_SIMULATION', thresholdLabel: 'Collision & material removal verification' },
      { category: 'Production time agreement', domain: 'PRODUCTION_TIME_COST', thresholdLabel: `±${campaign.acceptanceThresholds.cycleTimePct ?? 10.0}% cycle time` },
      { category: 'Dimensional inspection agreement', domain: 'DIMENSIONAL_INSPECTION', thresholdLabel: 'CMM physical metrology within drawing tol' },
      { category: 'Engineer acceptance', domain: 'ENGINEER_ACCEPTANCE', thresholdLabel: 'Authorized human engineer sign-off' },
    ];

    return categories.map((item) => {
      if (item.domain === 'SOFTWARE_EXECUTION') {
        const hasSnap = Boolean(comp.analysisSnapshot);
        return {
          category: item.category,
          domainKey: item.domain,
          referenceAvailability: hasSnap ? 'AVAILABLE' : 'NOT_AVAILABLE',
          quantumMechAiResult: hasSnap ? `Executed (${Object.keys(snapDomains).length} domains checked)` : 'Not executed',
          independentResult: hasSnap ? 'Deterministic schema & checksums verified' : 'N/A',
          numericalDifference: '—',
          acceptanceThreshold: item.thresholdLabel,
          reviewerDecision: latestAssessment?.decision || 'Pending',
          validationStatus: hasSnap ? 'PASS' : 'NOT_TESTED',
        };
      }

      if (item.domain === 'ENGINEER_ACCEPTANCE') {
        return {
          category: item.category,
          domainKey: item.domain,
          referenceAvailability: latestAssessment ? 'AVAILABLE' : 'NOT_AVAILABLE',
          quantumMechAiResult: comp.overallStatus,
          independentResult: latestAssessment ? `${latestAssessment.decision} by ${latestAssessment.reviewerName}` : 'Awaiting human review',
          numericalDifference: '—',
          acceptanceThreshold: item.thresholdLabel,
          reviewerDecision: latestAssessment?.decision || 'Pending',
          validationStatus:
            latestAssessment?.decision === 'Accepted'
              ? 'PASS'
              : latestAssessment?.decision === 'Accepted with limitations'
              ? 'PASS_WITH_LIMITATIONS'
              : latestAssessment?.decision === 'Rejected'
              ? 'FAIL'
              : 'NEEDS_ENGINEER_REVIEW',
        };
      }

      if (item.domain === 'DIMENSIONAL_INSPECTION') {
        const cmmEv = evidence.filter((e) => e.sourceType.toLowerCase().includes('cmm') || e.sourceType.toLowerCase().includes('physical'));
        const cmmCmp = comparisons.filter((c) => cmmEv.some((e) => e.id === c.referenceEvidenceId));
        if (cmmEv.length === 0) {
          return {
            category: item.category,
            domainKey: item.domain,
            referenceAvailability: 'NOT_AVAILABLE',
            quantumMechAiResult: 'Awaiting CAD/finished part',
            independentResult: 'NOT_AVAILABLE (No CMM report)',
            numericalDifference: '—',
            acceptanceThreshold: item.thresholdLabel,
            reviewerDecision: latestAssessment?.decision || 'Pending',
            validationStatus: 'NOT_PERFORMED',
          };
        }
        const firstCmp = cmmCmp[0];
        return {
          category: item.category,
          domainKey: item.domain,
          referenceAvailability: 'AVAILABLE',
          quantumMechAiResult: firstCmp ? `${firstCmp.predictedValue ?? firstCmp.predictedText} ${firstCmp.unit}` : 'Pending comparison',
          independentResult: firstCmp ? `${firstCmp.referenceValue ?? firstCmp.referenceText} ${firstCmp.unit}` : `${cmmEv[0].referenceValue ?? cmmEv[0].referenceText} ${cmmEv[0].unit}`,
          numericalDifference: firstCmp && firstCmp.absoluteError !== null ? `${firstCmp.absoluteError} ${firstCmp.unit} (${firstCmp.percentageError ?? firstCmp.percentageErrorStatus}%)` : '—',
          acceptanceThreshold: item.thresholdLabel,
          reviewerDecision: latestAssessment?.decision || 'Pending',
          validationStatus: firstCmp?.status || 'NOT_TESTED',
        };
      }

      const domEv = evidence.filter((e) => e.domain === item.domain);
      const domCmps = comparisons.filter((c) => c.domain === item.domain);
      const domSnap = snapDomains[item.domain];

      const refAvail: 'AVAILABLE' | 'PARTIAL' | 'NOT_AVAILABLE' =
        domEv.length > 0 ? 'AVAILABLE' : 'NOT_AVAILABLE';

      let qmSummary = 'Not executed';
      if (domSnap) {
        if (domSnap.status === 'COMPLETED') {
          const firstMetric = Object.entries(domSnap.metrics || {})[0] as [string, any] | undefined;
          qmSummary = firstMetric ? `${firstMetric[0]}: ${firstMetric[1]?.value ?? firstMetric[1]?.text} ${firstMetric[1]?.unit || ''}`.trim() : 'Completed';
        } else {
          qmSummary = domSnap.status || 'INSUFFICIENT_DATA';
        }
      }

      const firstCmp = domCmps[0];
      const indSummary = firstCmp
        ? `${firstCmp.referenceValue ?? firstCmp.referenceText} ${firstCmp.unit}`.trim()
        : domEv[0]
        ? `${domEv[0].referenceValue ?? domEv[0].referenceText} ${domEv[0].unit}`.trim()
        : 'NOT_AVAILABLE';

      const diffSummary =
        firstCmp && firstCmp.absoluteError !== null
          ? `${firstCmp.absoluteError} ${firstCmp.unit}${firstCmp.percentageError !== null ? ` (${firstCmp.percentageError}%)` : ` (${firstCmp.percentageErrorStatus})`}`
          : '—';

      let valStatus = 'NOT_TESTED';
      if (domCmps.length > 0) {
        if (domCmps.some((c) => c.status === 'FAIL')) valStatus = 'FAIL';
        else if (domCmps.some((c) => c.status === 'NEEDS_ENGINEER_REVIEW')) valStatus = 'NEEDS_ENGINEER_REVIEW';
        else if (domCmps.some((c) => c.status === 'PASS_WITH_LIMITATIONS')) valStatus = 'PASS_WITH_LIMITATIONS';
        else if (domCmps.every((c) => c.status === 'PASS')) valStatus = 'PASS';
        else valStatus = domCmps[0].status;
      } else if (domSnap?.status === 'INSUFFICIENT_DATA') {
        valStatus = 'INSUFFICIENT_DATA';
      }

      return {
        category: item.category,
        domainKey: item.domain,
        referenceAvailability: refAvail,
        quantumMechAiResult: qmSummary,
        independentResult: indSummary,
        numericalDifference: diffSummary,
        acceptanceThreshold: item.thresholdLabel,
        reviewerDecision: latestAssessment?.decision || 'Pending',
        validationStatus: valStatus,
      };
    });
  }
}

export const benchmarkService = new BenchmarkService();
