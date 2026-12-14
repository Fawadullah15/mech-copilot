import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import { getProjectById } from '../projectService.js';
import { fileStorageService } from '../fileStorageService.js';
import { manufacturingResourceService, ResourceForbiddenError, ResourceNotFoundError, ResourceValidationError, type ResourceActor } from '../manufacturingResourceService.js';
import { processPlanningService } from '../processPlanning/processPlanningService.js';
import { manufacturingJobService } from './manufacturingJobService.js';
import { qualityAndNcrService } from './qualityAndNcrService.js';
import { actualPerformanceCostService } from './actualPerformanceCostService.js';

export type HandoffPacketStatus = 'DRAFT' | 'READY_FOR_REVIEW' | 'APPROVED' | 'NEEDS_REVIEW' | 'REJECTED';

export interface ManufacturingHandoffPacketDTO {
  id: string;
  workspaceId: string;
  projectId: string;
  projectRevision: number;
  packetRevision: number;
  packetNumber: string;
  title: string;
  status: HandoffPacketStatus;
  analysisId: string | null;
  cadFileId: string | null;
  kinematicsConfigId: string | null;
  processPlanId: string | null;
  jobId: string | null;
  materialId: string | null;
  machineId: string | null;
  projectIdentity: Record<string, unknown>;
  engineeringEvidence: Record<string, unknown>;
  cadCamEvidence: Record<string, unknown>;
  resourcesEvidence: Record<string, unknown>;
  processPlanEvidence: Record<string, unknown>;
  productionEvidence: Record<string, unknown>;
  costEvidence: Record<string, unknown>;
  blockers: string[];
  warnings: string[];
  reportMarkdown: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  approvalNotes: string | null;
  invalidatedReason: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

function assertWorkspaceScope(workspaceId: string, actor: ResourceActor): void {
  if (actor.workspaceIds && !actor.workspaceIds.includes(workspaceId)) {
    throw new ResourceForbiddenError(`Cross-workspace access denied for workspace '${workspaceId}'.`);
  }
}

function assertEngineerOrAdmin(actor: ResourceActor, action: string): void {
  const role = String(actor.role || '').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError(`Role '${role || 'unknown'}' is not permitted to ${action}.`);
  }
}

function mapPacketRow(row: Record<string, unknown>): ManufacturingHandoffPacketDTO {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    projectRevision: Number(row.project_revision || 1),
    packetRevision: Number(row.packet_revision || 1),
    packetNumber: String(row.packet_number),
    title: String(row.title),
    status: String(row.status) as HandoffPacketStatus,
    analysisId: row.analysis_id ? String(row.analysis_id) : null,
    cadFileId: row.cad_file_id ? String(row.cad_file_id) : null,
    kinematicsConfigId: row.kinematics_config_id ? String(row.kinematics_config_id) : null,
    processPlanId: row.process_plan_id ? String(row.process_plan_id) : null,
    jobId: row.job_id ? String(row.job_id) : null,
    materialId: row.material_id ? String(row.material_id) : null,
    machineId: row.machine_id ? String(row.machine_id) : null,
    projectIdentity: JSON.parse(String(row.project_identity_json || '{}')),
    engineeringEvidence: JSON.parse(String(row.engineering_evidence_json || '{}')),
    cadCamEvidence: JSON.parse(String(row.cad_cam_evidence_json || '{}')),
    resourcesEvidence: JSON.parse(String(row.resources_evidence_json || '{}')),
    processPlanEvidence: JSON.parse(String(row.process_plan_evidence_json || '{}')),
    productionEvidence: JSON.parse(String(row.production_evidence_json || '{}')),
    costEvidence: JSON.parse(String(row.cost_evidence_json || '{}')),
    blockers: JSON.parse(String(row.blockers_json || '[]')),
    warnings: JSON.parse(String(row.warnings_json || '[]')),
    reportMarkdown: row.report_markdown ? String(row.report_markdown) : null,
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    approvalNotes: row.approval_notes ? String(row.approval_notes) : null,
    invalidatedReason: row.invalidated_reason ? String(row.invalidated_reason) : null,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export const manufacturingHandoffPacketService = {
  createHandoffPacket(
    input: {
      projectId: string;
      cadFileId?: string;
      processPlanId?: string;
      jobId?: string;
      materialId?: string;
      machineId?: string;
      countryCode?: string;
      title?: string;
    },
    actor: ResourceActor
  ): ManufacturingHandoffPacketDTO {
    assertEngineerOrAdmin(actor, 'create manufacturing handoff packets');
    const db = getDb();

    const project = getProjectById(input.projectId);
    if (!project) {
      throw new ResourceNotFoundError(`Project '${input.projectId}' not found.`);
    }
    const projectWs = project.workspaceId || 'ws-default';
    assertWorkspaceScope(projectWs, actor);

    const blockers: string[] = [];
    const warnings: string[] = [];

    // A. Project Identity
    const verCountRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM design_versions WHERE projectId = ?`)
      .get(project.id) as { cnt: number } | undefined;
    const projectRevision = Math.max(1, Number(verCountRow?.cnt || 1));

    const projectIdentity = {
      projectId: project.id,
      title: project.name,
      projectRevision,
      status: (project as any).status || 'ACTIVE',
      responsibleUser: actor.userId,
      createdAt: project.created,
      updatedAt: project.lastModified,
    };

    // B. Engineering Evidence (most recent persisted analysis run for project)
    const latestAnalysis = db
      .prepare(
        `SELECT id, inputs_snapshot, results_snapshot, calculation_engine_version, status, started_at
         FROM analysis_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 1`
      )
      .get(project.id) as
      | {
          id: string;
          inputs_snapshot: string;
          results_snapshot: string;
          calculation_engine_version: string;
          status: string;
          started_at: string;
        }
      | undefined;

    if (!latestAnalysis) {
      blockers.push('Missing deterministic engineering calculation run (no persisted analysis for project).');
    }

    const engineeringEvidence = latestAnalysis
      ? {
          analysisId: latestAnalysis.id,
          solverVersion: latestAnalysis.calculation_engine_version || 'quantum-mechai-deterministic-v1',
          requirements: JSON.parse(latestAnalysis.inputs_snapshot || '{}'),
          outputs: JSON.parse(latestAnalysis.results_snapshot || '{}'),
          executedAt: latestAnalysis.started_at,
          reviewStatus: latestAnalysis.status || 'RECORDED',
        }
      : {
          analysisId: null,
          requirements: project.parameters || {},
          outputs: null,
          reviewStatus: 'MISSING',
        };

    // C. CAD/CAM Evidence (explicit file validation, sanitized - never expose raw filesystem paths)
    let resolvedFile: any = null;
    if (input.cadFileId) {
      resolvedFile = fileStorageService.getFileById(input.cadFileId);
      if (!resolvedFile || resolvedFile.deletedAt) {
        throw new ResourceNotFoundError(`CAD/CAM file '${input.cadFileId}' not found.`);
      }
      if (resolvedFile.projectId !== project.id) {
        throw new ResourceForbiddenError(`Cross-project file access denied: file '${input.cadFileId}' does not belong to project '${project.id}'.`);
      }
    } else {
      const files = fileStorageService.listProjectFiles(project.id);
      resolvedFile = files[0] || null;
    }

    let kinematicsConfigId: string | null = null;
    let cadCamEvidence: Record<string, unknown> = { present: false };
    if (!resolvedFile) {
      blockers.push('Missing CAD or CAM engineering file for project.');
    } else {
      if (resolvedFile.processingStatus === 'FAILED') {
        blockers.push(`CAD/CAM file '${resolvedFile.originalFilename}' failed parsing; cannot release.`);
      }
      const geomRow = db
        .prepare(`SELECT id, status FROM cad_geometry_analyses WHERE file_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(resolvedFile.id) as { id: string; status: string } | undefined;
      const dfmRow = db
        .prepare(`SELECT id, overall_outcome FROM dfm_inspections WHERE file_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(resolvedFile.id) as { id: string; overall_outcome: string } | undefined;
      const camRow = db
        .prepare(`SELECT id, overall_status FROM cam_gcode_inspections WHERE file_id = ? ORDER BY created_at DESC LIMIT 1`)
        .get(resolvedFile.id) as { id: string; overall_status: string } | undefined;
      const kinRow = db
        .prepare(`SELECT id, config_name, status FROM cad_assembly_kinematics_configs WHERE cad_file_id = ? AND workspace_id = ? ORDER BY updated_at DESC LIMIT 1`)
        .get(resolvedFile.id, projectWs) as { id: string; config_name: string; status: string } | undefined;
      kinematicsConfigId = kinRow?.id || null;

      cadCamEvidence = {
        present: true,
        fileId: resolvedFile.id,
        originalFilename: resolvedFile.originalFilename,
        formatCode: resolvedFile.formatCode,
        checksumSha256: resolvedFile.checksumSha256 || resolvedFile.sha256 || null,
        parsingStatus: resolvedFile.processingStatus,
        geometryInspectionStatus: geomRow?.status || 'NOT_RUN',
        dfmOutcome: dfmRow?.overall_outcome || 'NOT_RUN',
        camInspectionStatus: camRow?.overall_status || 'NOT_RUN',
        kinematicsConfig: kinRow ? { id: kinRow.id, name: kinRow.config_name, status: kinRow.status } : null,
      };
    }

    // D. Manufacturing Resources (validated DB records only, never fabricated)
    const targetMaterialId = input.materialId || project.parameters?.materialId || null;
    let resolvedMaterial: any = null;
    if (targetMaterialId) {
      const matRow = db
        .prepare(
          `SELECT id, name, iso_material_group, source_type, verification_status FROM materials_catalog WHERE id = ? LIMIT 1;`
        )
        .get(String(targetMaterialId)) as any;
      if (matRow) {
        resolvedMaterial = {
          id: matRow.id,
          name: matRow.name,
          isoGroup: matRow.iso_material_group,
          source: matRow.source_type,
          verificationStatus: matRow.verification_status,
        };
      } else {
        if (input.materialId) {
          throw new ResourceNotFoundError(`Material '${input.materialId}' not found in resource database.`);
        }
        warnings.push(`Project material '${targetMaterialId}' is not linked to a verified materials_catalog record.`);
      }
    } else {
      blockers.push('Missing selected manufacturing material.');
    }

    let resolvedMachine: any = null;
    if (input.machineId) {
      resolvedMachine = manufacturingResourceService.getMachineById(input.machineId);
      if (!resolvedMachine) {
        throw new ResourceNotFoundError(`CNC machine '${input.machineId}' not found in resource database.`);
      }
    }

    // E. Manufacturing Process Plan (reuse existing ProcessPlanningService)
    const plans = processPlanningService.listPlansForProject(project.id);
    const activePlan = input.processPlanId ? plans.find((p: any) => p.id === input.processPlanId) : plans[0];
    if (input.processPlanId && !activePlan) {
      throw new ResourceNotFoundError(`Process plan '${input.processPlanId}' not found for project '${project.id}'.`);
    }
    if (!activePlan) {
      blockers.push('Missing manufacturing process plan.');
    } else {
      if (!activePlan.selectedMachineId && !resolvedMachine) {
        blockers.push('Missing machine assignment on process plan (cannot validate machine-specific constraints).');
      } else if (!resolvedMachine && activePlan.selectedMachineId) {
        resolvedMachine = manufacturingResourceService.getMachineById(activePlan.selectedMachineId);
      }
      if (!activePlan.workholdingType) {
        warnings.push('Fixture / workholding specification is not configured; marked as setup limitation.');
      }
    }

    const resourcesEvidence = {
      material: resolvedMaterial
        ? {
            id: resolvedMaterial.id,
            name: resolvedMaterial.name,
            isoGroup: resolvedMaterial.isoGroup,
            source: resolvedMaterial.source,
            verificationStatus: resolvedMaterial.verificationStatus,
          }
        : null,
      machine: resolvedMachine
        ? {
            id: resolvedMachine.id,
            name: resolvedMachine.name || `${resolvedMachine.manufacturer} ${resolvedMachine.model}`,
            controller: resolvedMachine.controllerType,
            maxSpindleRpm: resolvedMachine.maxSpindleRpm,
            ratedPowerKw: resolvedMachine.spindlePowerKw,
          }
        : null,
      fixturePresent: Boolean(activePlan?.workholdingType),
    };

    const processPlanEvidence = activePlan
      ? {
          planId: activePlan.id || input.processPlanId || null,
          revision: activePlan.revisionNumber || activePlan.revision || 1,
          status: activePlan.approvalStatus || activePlan.status || 'draft',
          estimatedCycleTimeMin: activePlan.totalCycleTimeMinutes ?? null,
          operationsCount: activePlan.operations?.length || 0,
          machineId: activePlan.selectedMachineId || resolvedMachine?.id || null,
          warnings: activePlan.warnings || [],
          approvalStatus: activePlan.approvalStatus === 'approved' || activePlan.approvedBy ? 'APPROVED' : 'PENDING',
        }
      : { present: false };

    // F. Production Records (reuse ManufacturingJobService + QualityAndNcrService)
    let resolvedJob: any = null;
    if (input.jobId) {
      resolvedJob = manufacturingJobService.getJobById(input.jobId, actor.workspaceIds);
      if (resolvedJob.project_id !== project.id) {
        throw new ResourceForbiddenError(`Cross-project job access denied: job '${input.jobId}' belongs to another project.`);
      }
    } else {
      const jobs = manufacturingJobService.listJobs({ projectId: project.id, workspaceIds: actor.workspaceIds });
      if (jobs.length > 0) {
        resolvedJob = manufacturingJobService.getJobById(jobs[0].id, actor.workspaceIds);
      }
    }

    let productionEvidence: Record<string, unknown> = { present: false };
    let costEvidence: Record<string, unknown> = { incomplete: true, missingCostFields: ['No manufacturing job or regional pricing linked'] };

    if (!resolvedJob) {
      warnings.push('No manufacturing job created yet for this project.');
    } else {
      const releaseCheck = manufacturingJobService.checkJobReleaseBlockers(resolvedJob.id, actor.workspaceIds);
      const quality = qualityAndNcrService.getJobQualitySummary(resolvedJob.id, actor.workspaceIds);
      const perf = actualPerformanceCostService.evaluateJobPerformanceAndActualCost(
        resolvedJob.id,
        input.countryCode || 'US',
        actor.workspaceIds
      );
      if (!releaseCheck.readyForRelease) {
        blockers.push(...releaseCheck.blockers.map((b: string) => `Job blocker: ${b}`));
      }
      if (quality.counts.openNcrs > 0) {
        blockers.push(`Open quality NCRs (${quality.counts.openNcrs}) block manufacturing handoff approval.`);
      }
      productionEvidence = {
        present: true,
        jobId: resolvedJob.id,
        jobNumber: resolvedJob.job_number,
        status: resolvedJob.status,
        batchQuantity: resolvedJob.batch_quantity,
        releaseReady: releaseCheck.readyForRelease,
        releaseBlockers: releaseCheck.blockers,
        qualitySummary: quality.counts,
        approvedBy: resolvedJob.approved_by || null,
      };
      costEvidence = {
        incomplete: !perf.isComplete,
        missingCostFields: perf.missingData || [],
        currency: perf.currency || 'USD',
        estimatedCost: perf.estimatedCost ?? null,
        actualCost: perf.actualCost ?? null,
        source: 'actualPerformanceCostService',
        evaluatedAt: new Date().toISOString(),
      };
    }

    const packetStatus: HandoffPacketStatus = blockers.length === 0 ? 'READY_FOR_REVIEW' : 'DRAFT';
    const id = `mhp-${randomUUID()}`;
    const now = new Date().toISOString();

    return runInTransaction(() => {
      const prevRow = db
        .prepare(`SELECT MAX(packet_revision) as maxRev FROM manufacturing_handoff_packets WHERE project_id = ?`)
        .get(project.id) as { maxRev: number | null } | undefined;
      const packetRevision = (prevRow?.maxRev || 0) + 1;
      const packetNumber = `MHP-${project.id.slice(-6).toUpperCase()}-R${packetRevision}`;

      db.prepare(
        `INSERT INTO manufacturing_handoff_packets (
          id, workspace_id, project_id, project_revision, packet_revision, packet_number, title, status,
          analysis_id, cad_file_id, kinematics_config_id, process_plan_id, job_id, material_id, machine_id,
          project_identity_json, engineering_evidence_json, cad_cam_evidence_json, resources_evidence_json,
          process_plan_evidence_json, production_evidence_json, cost_evidence_json, blockers_json, warnings_json,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        projectWs,
        project.id,
        projectRevision,
        packetRevision,
        packetNumber,
        input.title?.trim() || `${project.name} — Manufacturing Handoff Packet Rev ${packetRevision}`,
        packetStatus,
        latestAnalysis?.id || null,
        resolvedFile?.id || null,
        kinematicsConfigId,
        activePlan?.id || null,
        resolvedJob?.id || null,
        resolvedMaterial?.id || null,
        resolvedMachine?.id || null,
        JSON.stringify(projectIdentity),
        JSON.stringify(engineeringEvidence),
        JSON.stringify(cadCamEvidence),
        JSON.stringify(resourcesEvidence),
        JSON.stringify(processPlanEvidence),
        JSON.stringify(productionEvidence),
        JSON.stringify(costEvidence),
        JSON.stringify(blockers),
        JSON.stringify(warnings),
        actor.userId,
        now,
        now
      );

      recordAuditEvent({
        userId: actor.userId,
        projectId: project.id,
        actionType: 'production.handoff_packet.created',
        entityType: 'manufacturing_handoff_packet',
        entityId: id,
        actionSummary: `Created ${packetNumber} (${packetStatus}) with ${blockers.length} blocker(s)`,
        metadata: { workspaceId: projectWs, packetRevision, blockersCount: blockers.length },
      });

      return this.getPacketById(id, actor)!;
    });
  },

  listPacketsForProject(projectId: string, actor: ResourceActor): ManufacturingHandoffPacketDTO[] {
    const project = getProjectById(projectId);
    if (!project) throw new ResourceNotFoundError(`Project '${projectId}' not found.`);
    assertWorkspaceScope(project.workspaceId || 'ws-default', actor);
    const db = getDb();
    const rows = db
      .prepare(`SELECT * FROM manufacturing_handoff_packets WHERE project_id = ? ORDER BY packet_revision DESC`)
      .all(projectId) as Record<string, unknown>[];
    return rows.map(mapPacketRow);
  },

  getPacketById(packetId: string, actor: ResourceActor): ManufacturingHandoffPacketDTO | null {
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM manufacturing_handoff_packets WHERE id = ?`)
      .get(packetId) as Record<string, unknown> | undefined;
    if (!row) return null;
    assertWorkspaceScope(String(row.workspace_id), actor);
    return mapPacketRow(row);
  },

  invalidatePacketsForProjectChange(projectId: string, reason: string, actor: ResourceActor): number {
    const project = getProjectById(projectId);
    if (!project) throw new ResourceNotFoundError(`Project '${projectId}' not found.`);
    assertWorkspaceScope(project.workspaceId || 'ws-default', actor);
    const db = getDb();
    const res = db
      .prepare(
        `UPDATE manufacturing_handoff_packets
         SET status = 'NEEDS_REVIEW', invalidated_reason = ?, updated_at = ?
         WHERE project_id = ? AND status IN ('APPROVED', 'READY_FOR_REVIEW')`
      )
      .run(reason, new Date().toISOString(), projectId);
    return Number(res.changes || 0);
  },

  approvePacket(packetId: string, actor: ResourceActor, notes?: string): ManufacturingHandoffPacketDTO {
    assertEngineerOrAdmin(actor, 'approve manufacturing handoff packets');
    const packet = this.getPacketById(packetId, actor);
    if (!packet) throw new ResourceNotFoundError(`Manufacturing handoff packet '${packetId}' not found.`);
    if (packet.status === 'APPROVED') {
      throw new ResourceValidationError('Approved manufacturing handoff packets are immutable; create a new revision instead.');
    }
    if (packet.blockers.length > 0) {
      throw new ResourceValidationError(
        `Cannot approve handoff packet while ${packet.blockers.length} mandatory blocker(s) remain: ${packet.blockers.join(' | ')}`
      );
    }

    const now = new Date().toISOString();
    const db = getDb();
    db.prepare(
      `UPDATE manufacturing_handoff_packets
       SET status = 'APPROVED', approved_by = ?, approved_at = ?, approval_notes = ?, updated_at = ?
       WHERE id = ?`
    ).run(actor.userId, now, notes || 'Approved for manufacturing release.', now, packetId);

    recordAuditEvent({
      userId: actor.userId,
      projectId: packet.projectId,
      actionType: 'production.handoff_packet.approved',
      entityType: 'manufacturing_handoff_packet',
      entityId: packetId,
      actionSummary: `Approved ${packet.packetNumber} (Rev ${packet.packetRevision})`,
      metadata: { workspaceId: packet.workspaceId },
    });

    return this.getPacketById(packetId, actor)!;
  },

  generatePacketReport(packetId: string, actor: ResourceActor): ManufacturingHandoffPacketDTO {
    const packet = this.getPacketById(packetId, actor);
    if (!packet) throw new ResourceNotFoundError(`Manufacturing handoff packet '${packetId}' not found.`);
    const generatedAt = new Date().toISOString();

    const lines = [
      `# Quantum MechAI — Manufacturing Handoff Packet (${packet.packetNumber})`,
      `- **Title:** ${packet.title}`,
      `- **Status:** \`${packet.status}\` | **Project Revision:** ${packet.projectRevision} | **Packet Revision:** ${packet.packetRevision}`,
      `- **Generated At:** ${generatedAt}`,
      `- **Approval:** ${packet.approvedBy ? `Approved by ${packet.approvedBy} at ${packet.approvedAt}` : 'PENDING HUMAN ENGINEER APPROVAL'}`,
      ``,
      `## 1. Project Identity`,
      `\`\`\`json\n${JSON.stringify(packet.projectIdentity, null, 2)}\n\`\`\``,
      ``,
      `## 2. Engineering Evidence`,
      `\`\`\`json\n${JSON.stringify(packet.engineeringEvidence, null, 2)}\n\`\`\``,
      ``,
      `## 3. CAD/CAM & Assembly Evidence`,
      `\`\`\`json\n${JSON.stringify(packet.cadCamEvidence, null, 2)}\n\`\`\``,
      ``,
      `## 4. Manufacturing Resources & Process Plan`,
      `\`\`\`json\n${JSON.stringify({ resources: packet.resourcesEvidence, processPlan: packet.processPlanEvidence }, null, 2)}\n\`\`\``,
      ``,
      `## 5. Production, Quality & Cost Evidence`,
      `\`\`\`json\n${JSON.stringify({ production: packet.productionEvidence, cost: packet.costEvidence }, null, 2)}\n\`\`\``,
      ``,
      `## 6. Mandatory Blockers & Warnings`,
      packet.blockers.length ? packet.blockers.map((b) => `- **BLOCKER:** ${b}`).join('\n') : `- No mandatory blockers.`,
      packet.warnings.length ? packet.warnings.map((w) => `- **WARNING:** ${w}`).join('\n') : `- No warnings.`,
    ];

    const markdown = lines.join('\n');
    const db = getDb();
    db.prepare(`UPDATE manufacturing_handoff_packets SET report_markdown = ?, updated_at = ? WHERE id = ?`)
      .run(markdown, generatedAt, packetId);

    return this.getPacketById(packetId, actor)!;
  },
};
