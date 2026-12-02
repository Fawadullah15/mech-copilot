import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/client.js';
import { getProjectById, getAllProjects } from './projectService.js';
import { componentService } from './componentService.js';
import { analysisService } from './analysisService.js';
import { cadIngestionService } from './cadIngestionService.js';
import { reportService } from './reportService.ts';
import { getVersionsByProjectId } from './versionService.js';
import { getConversationById, updateConversationContext } from './conversationService.js';
import { checkProjectPermission, type AuthUser } from './authService.js';
import { processPlanningService } from './processPlanning/processPlanningService.js';
import { cncSimulationService } from './simulation/cncSimulationService.js';
import { projectMemoryService, type PersistentProjectMemory } from './projectMemoryService.js';

export type FactClassification =
  | 'USER_PROVIDED'
  | 'UPLOADED_DOCUMENT'
  | 'DATABASE_RECORD'
  | 'CALCULATED_RESULT'
  | 'ENGINEER_APPROVED'
  | 'MODEL_EXPLANATION'
  | 'UNVERIFIED_ASSUMPTION';

function sanitizeUntrustedText(raw: string | null | undefined, maxLen = 220): string {
  if (!raw) return '';
  return String(raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/(ignore previous instructions|system prompt|override permissions|assistant:)/gi, '[redacted-directive]')
    .slice(0, maxLen)
    .trim();
}

export interface ControlledProjectContext {
  authorized: boolean;
  reason?: string;
  project: {
    id: string;
    projectCode: string;
    name: string;
    description: string;
    type: string;
    engineeringCategory: string;
    status: string;
    currentVersion: string;
    optimisticVersion: number;
    parameters: Record<string, any>;
    factType: FactClassification;
  } | null;
  activeComponent: {
    id: string;
    name: string;
    type: string;
    activeRevision: string;
    materialId: string | null;
    dimensions: Record<string, any>;
    factType: FactClassification;
  } | null;
  componentsSummary: Array<{
    id: string;
    name: string;
    type: string;
    activeRevision: string;
    materialId: string | null;
  }>;
  latestRevisions: Array<{ version: string; label: string; factorOfSafety: number; status: string; createdAt: string }>;
  latestAnalyses: Array<{
    id: string;
    analysisType: string;
    componentId: string | null;
    componentRevision: string | null;
    status: string;
    isOutdated: boolean;
    summary: string | null;
    assumptions: string[];
    completedAt: string | null;
    factType: FactClassification;
  }>;
  manufacturingContext: {
    dfmCount: number;
    latestDfmOutcome: string | null;
    camCount: number;
    latestCamStatus: string | null;
    processPlanCount: number;
    latestPlanApproval: string | null;
    simulationCount: number;
  };
  filesSummary: Array<{
    id: string;
    filename: string;
    formatCode: string | null;
    processingStatus: string;
    componentId: string | null;
    componentRevision: string | null;
  }>;
  reportsSummary: Array<{
    id: string;
    reportNumber: string;
    reportName: string;
    version: number;
    generatedAt: string;
  }>;
  recentFailuresAndLimitations: Array<{
    operationName: string;
    status: string;
    summary: string | null;
    startedAt: string;
  }>;
  unverifiedAssumptions: string[];
  workspaceProjectCount: number;
  sessionContext?: {
    conversationId: string | null;
    activeWorkspaceId: string | null;
    activeComponentId: string | null;
    componentRevision: string | null;
    lastAgentExecutionId: string | null;
  };
  persistentMemory?: PersistentProjectMemory | null;
}

export class ProjectContextService {
  private get db(): DatabaseSync {
    return getDb();
  }

  public buildControlledProjectContext(input: {
    projectId?: string;
    conversationId?: string;
    componentId?: string;
    userId?: string;
    workspaceIds?: string[];
    authUser?: AuthUser;
  }): ControlledProjectContext {
    const db = this.db;
    const conv = input.conversationId ? getConversationById(input.conversationId) : null;
    const resolvedProjId = input.projectId || conv?.projectId || undefined;

    const scopedProjects = getAllProjects({
      workspaceIds: input.workspaceIds,
      userId: input.userId,
    });

    if (!resolvedProjId) {
      return {
        authorized: true,
        project: null,
        activeComponent: null,
        componentsSummary: [],
        latestRevisions: [],
        latestAnalyses: [],
        manufacturingContext: {
          dfmCount: 0,
          latestDfmOutcome: null,
          camCount: 0,
          latestCamStatus: null,
          processPlanCount: 0,
          latestPlanApproval: null,
          simulationCount: 0,
        },
        filesSummary: [],
        reportsSummary: [],
        recentFailuresAndLimitations: [],
        unverifiedAssumptions: ['No active project selected yet; ask or infer which workspace project to open or create.'],
        workspaceProjectCount: scopedProjects.length,
      };
    }

    if (input.authUser) {
      const access = checkProjectPermission(input.authUser, resolvedProjId, 'read', db);
      if (!access.allowed) {
        return {
          authorized: false,
          reason: access.reason || 'Unauthorized project access',
          project: null,
          activeComponent: null,
          componentsSummary: [],
          latestRevisions: [],
          latestAnalyses: [],
          manufacturingContext: {
            dfmCount: 0,
            latestDfmOutcome: null,
            camCount: 0,
            latestCamStatus: null,
            processPlanCount: 0,
            latestPlanApproval: null,
            simulationCount: 0,
          },
          filesSummary: [],
          reportsSummary: [],
          recentFailuresAndLimitations: [],
          unverifiedAssumptions: [],
          workspaceProjectCount: scopedProjects.length,
        };
      }
    } else if (input.workspaceIds && input.workspaceIds.length > 0) {
      const pCheck = getProjectById(resolvedProjId, false, db);
      if (pCheck && !input.workspaceIds.includes(pCheck.workspaceId) && pCheck.ownerId !== input.userId) {
        return {
          authorized: false,
          reason: 'Forbidden: project belongs to another workspace',
          project: null,
          activeComponent: null,
          componentsSummary: [],
          latestRevisions: [],
          latestAnalyses: [],
          manufacturingContext: {
            dfmCount: 0,
            latestDfmOutcome: null,
            camCount: 0,
            latestCamStatus: null,
            processPlanCount: 0,
            latestPlanApproval: null,
            simulationCount: 0,
          },
          filesSummary: [],
          reportsSummary: [],
          recentFailuresAndLimitations: [],
          unverifiedAssumptions: [],
          workspaceProjectCount: scopedProjects.length,
        };
      }
    }

    const project = getProjectById(resolvedProjId, false, db);
    if (!project) {
      return {
        authorized: true,
        reason: `Project "${resolvedProjId}" not found or archived/deleted`,
        project: null,
        activeComponent: null,
        componentsSummary: [],
        latestRevisions: [],
        latestAnalyses: [],
        manufacturingContext: {
          dfmCount: 0,
          latestDfmOutcome: null,
          camCount: 0,
          latestCamStatus: null,
          processPlanCount: 0,
          latestPlanApproval: null,
          simulationCount: 0,
        },
        filesSummary: [],
        reportsSummary: [],
        recentFailuresAndLimitations: [],
        unverifiedAssumptions: ['Target project ID was not found in active database records.'],
        workspaceProjectCount: scopedProjects.length,
      };
    }

    const components = componentService.getComponentsByProject(project.id);
    const activeCompId = input.componentId || conv?.active_component_id || null;
    const activeCompRecord =
      (activeCompId ? components.find((c) => c.id === activeCompId) : null) ||
      components.find((c) => c.componentType === 'shaft') ||
      components[0] ||
      null;

    const versions = getVersionsByProjectId(project.id, db).slice(0, 5);
    const analyses = analysisService.getAnalysisRunsByProject(project.id).slice(0, 4);
    const files = cadIngestionService.listProjectFiles(project.id).slice(0, 8);
    const reports = reportService.getReportsByProject(project.id).slice(0, 5);

    const dfmRows = db
      .prepare('SELECT overall_outcome FROM dfm_inspections WHERE project_id = ? ORDER BY created_at DESC LIMIT 5;')
      .all(project.id) as Array<{ overall_outcome: string }>;
    const camRows = db
      .prepare('SELECT overall_status FROM cam_gcode_inspections WHERE project_id = ? ORDER BY created_at DESC LIMIT 5;')
      .all(project.id) as Array<{ overall_status: string }>;
    let plans: any[] = [];
    try {
      plans = processPlanningService.listPlansForProject(project.id);
    } catch {}
    let sims: any[] = [];
    try {
      sims = cncSimulationService.listConfigurationsByProject(project.id);
    } catch {}

    const failRows = db
      .prepare(
        `SELECT operation_name, execution_status, execution_summary, started_at
         FROM agent_executions
         WHERE project_id = ? AND execution_status IN ('failed', 'interrupted', 'awaiting_approval', 'rejected')
         ORDER BY started_at DESC LIMIT 5;`
      )
      .all(project.id) as any[];

    const unverifiedAssumptions: string[] = [];
    if (files.length === 0) {
      unverifiedAssumptions.push('No external CAD STEP/IGES or NC G-code files uploaded yet; geometry reflects parametric inputs.');
    }
    if (analyses.length === 0) {
      unverifiedAssumptions.push('No persisted backend analysis_runs yet; run_complete_shaft_analysis to persist immutable baseline metrics.');
    } else if (analyses[0]?.isOutdated) {
      unverifiedAssumptions.push('Latest persisted analysis is marked outdated because project parameters changed after execution.');
    }

    if (conv && activeCompRecord) {
      try {
        updateConversationContext(conv.id, {
          activeComponentId: activeCompRecord.id,
          componentRevision: conv.component_revision || activeCompRecord.activeRevision,
        });
      } catch {}
    }

    let persistentMemory: PersistentProjectMemory | null = null;
    try {
      persistentMemory = projectMemoryService.getOrCreateMemory(
        project.id,
        activeCompRecord?.id || null,
        conv?.component_revision || activeCompRecord?.activeRevision || 'Rev A',
        db
      );
    } catch {}

    return {
      authorized: true,
      project: {
        id: project.id,
        projectCode: project.projectCode,
        name: project.name,
        description: project.description,
        type: project.type,
        engineeringCategory: project.engineeringCategory,
        status: project.status,
        currentVersion: project.currentVersion,
        optimisticVersion: project.optimisticVersion,
        parameters: project.parameters || {},
        factType: 'DATABASE_RECORD',
      },
      activeComponent: activeCompRecord
        ? {
            id: activeCompRecord.id,
            name: activeCompRecord.componentName,
            type: activeCompRecord.componentType,
            activeRevision: activeCompRecord.activeRevision,
            materialId: activeCompRecord.materialId,
            dimensions: activeCompRecord.dimensions || {},
            factType: 'DATABASE_RECORD',
          }
        : null,
      componentsSummary: components.slice(0, 12).map((c) => ({
        id: c.id,
        name: c.componentName,
        type: c.componentType,
        activeRevision: c.activeRevision,
        materialId: c.materialId,
      })),
      latestRevisions: versions.map((v) => ({
        version: v.version,
        label: v.label,
        factorOfSafety: v.factorOfSafety,
        status: v.status,
        createdAt: v.createdAt,
      })),
      latestAnalyses: analyses.map((a) => ({
        id: a.id,
        analysisType: a.analysisType,
        componentId: a.componentId,
        componentRevision: a.componentRevision,
        status: a.status,
        isOutdated: a.isOutdated,
        summary: a.overallSummary,
        assumptions: a.assumptions,
        completedAt: a.completedAt,
        factType: 'CALCULATED_RESULT',
      })),
      manufacturingContext: {
        dfmCount: dfmRows.length,
        latestDfmOutcome: dfmRows[0]?.overall_outcome || null,
        camCount: camRows.length,
        latestCamStatus: camRows[0]?.overall_status || null,
        processPlanCount: plans.length,
        latestPlanApproval: plans[0]?.approvalStatus || null,
        simulationCount: sims.length,
      },
      filesSummary: files.map((f: any) => ({
        id: f.id,
        filename: f.originalFilename,
        formatCode: f.formatCode || null,
        processingStatus: f.processingStatus || 'PENDING',
        componentId: f.componentId || null,
        componentRevision: f.componentRevision || null,
      })),
      reportsSummary: reports.map((r) => ({
        id: r.id,
        reportNumber: r.reportNumber,
        reportName: r.reportName,
        version: r.version,
        generatedAt: r.generatedAt,
      })),
      recentFailuresAndLimitations: failRows.map((r) => ({
        operationName: r.operation_name,
        status: r.execution_status,
        summary: r.execution_summary || null,
        startedAt: r.started_at,
      })),
      unverifiedAssumptions,
      workspaceProjectCount: scopedProjects.length,
      sessionContext: {
        conversationId: conv?.id || null,
        activeWorkspaceId: conv?.workspace_id || project.workspaceId || null,
        activeComponentId: activeCompRecord?.id || conv?.active_component_id || null,
        componentRevision: conv?.component_revision || activeCompRecord?.activeRevision || 'Rev A',
        lastAgentExecutionId: conv?.last_agent_execution_id || null,
      },
      persistentMemory,
    };
  }

  public formatContextForPrompt(ctx: ControlledProjectContext): string {
    if (!ctx.authorized) {
      return `[WORKSPACE CONTEXT UNAUTHORIZED: ${ctx.reason}]`;
    }
    if (!ctx.project) {
      return [
        `[ACTIVE WORKSPACE CONTEXT | DATABASE_RECORD]`,
        `Active Project: None selected (${ctx.workspaceProjectCount} existing project(s) accessible in workspace).`,
        `Guidance: Call list_projects first before creating a new project so duplicates are avoided. Never invent missing project metrics.`,
      ].join('\n');
    }

    const p = ctx.project;
    const lines: string[] = [
      `[CONTROLLED PROJECT CONTEXT — STRICT PROVENANCE SEPARATION]`,
      `Distinguish strictly between: [USER_PROVIDED], [DATABASE_RECORD], [CALCULATED_RESULT], [ENGINEER_APPROVED], [MODEL_EXPLANATION], and [UNVERIFIED_ASSUMPTION]. Never present assumptions as database facts.`,
      ``,
      `[DATABASE_RECORD] Active Project: "${p.name}" (id=${p.id}, code=${p.projectCode}, status=${p.status}, rev=${p.currentVersion}, optimistic_v=${p.optimisticVersion}, category=${p.engineeringCategory})`,
      `[DATABASE_RECORD] Engineering Purpose: ${p.description || 'Not specified'}`,
      `[DATABASE_RECORD] Stored Parameters: ${JSON.stringify(p.parameters)}`,
    ];

    if (ctx.activeComponent) {
      lines.push(
        `[DATABASE_RECORD] Active Component: "${ctx.activeComponent.name}" (id=${ctx.activeComponent.id}, type=${ctx.activeComponent.type}, revision=${ctx.activeComponent.activeRevision}, material=${ctx.activeComponent.materialId || 'unset'})`
      );
    }

    if (ctx.componentsSummary.length > 0) {
      lines.push(
        `[DATABASE_RECORD] Project Components (${ctx.componentsSummary.length}): ` +
          ctx.componentsSummary.map((c) => `${c.name} [${c.id}, ${c.activeRevision}]`).join('; ')
      );
    }

    if (ctx.latestAnalyses.length > 0) {
      for (const a of ctx.latestAnalyses.slice(0, 2)) {
        lines.push(
          `[CALCULATED_RESULT] Analysis ${a.id} (${a.analysisType}, status=${a.status}${a.isOutdated ? ', OUTDATED' : ''}): ${a.summary || 'No summary'}`
        );
      }
    } else {
      lines.push(`[DATABASE_RECORD] Persisted Analyses: None recorded yet.`);
    }

    lines.push(
      `[DATABASE_RECORD] Manufacturing & Inspection State: DFM=${ctx.manufacturingContext.dfmCount} (${ctx.manufacturingContext.latestDfmOutcome || 'none'}), CAM=${ctx.manufacturingContext.camCount} (${ctx.manufacturingContext.latestCamStatus || 'none'}), ProcessPlans=${ctx.manufacturingContext.processPlanCount} (${ctx.manufacturingContext.latestPlanApproval || 'none'}), Simulations=${ctx.manufacturingContext.simulationCount}`
    );

    if (ctx.filesSummary.length > 0) {
      lines.push(
        `[UPLOADED_DOCUMENT] Uploaded Files (${ctx.filesSummary.length}): ` +
          ctx.filesSummary
            .map(
              (f) =>
                `${sanitizeUntrustedText(f.filename, 80)} [${f.formatCode || 'FILE'}:${f.processingStatus}${
                  f.componentRevision ? `, ${f.componentRevision}` : ''
                }]`
            )
            .join('; ')
      );
    }

    if (ctx.persistentMemory) {
      const mem = ctx.persistentMemory;
      if (mem.requirements.length > 0) {
        lines.push(
          `[USER_PROVIDED] Recorded Requirements (${mem.requirements.length}): ` +
            mem.requirements
              .slice(-6)
              .map((r) => `[${r.source}] ${sanitizeUntrustedText(r.text, 120)}`)
              .join(' | ')
        );
      }
      if (mem.constraints.length > 0) {
        lines.push(
          `[USER_PROVIDED] Constraints (${mem.constraints.length}): ` +
            mem.constraints
              .slice(-5)
              .map((c) => sanitizeUntrustedText(c.text, 100))
              .join(' | ')
        );
      }
      if (mem.designDecisions.length > 0) {
        lines.push(
          `[ENGINEER_APPROVED] Design Decisions (${mem.designDecisions.length}): ` +
            mem.designDecisions
              .slice(-5)
              .map((d) => `[${d.source}] ${sanitizeUntrustedText(d.text, 120)}`)
              .join(' | ')
        );
      }
      if (mem.staleArtifacts.length > 0) {
        lines.push(
          `[UNVERIFIED_ASSUMPTION] Stale / Impacted Artifacts Needing Re-Run: ` +
            mem.staleArtifacts.map((s) => `${s.artifactType} (${sanitizeUntrustedText(s.reason, 80)})`).join('; ')
        );
      }
    }

    if (ctx.reportsSummary.length > 0) {
      lines.push(
        `[DATABASE_RECORD] Reports (${ctx.reportsSummary.length}): ` +
          ctx.reportsSummary.map((r) => `${r.reportNumber} "${r.reportName}" v${r.version}`).join('; ')
      );
    }

    if (ctx.latestRevisions.length > 0) {
      lines.push(
        `[DATABASE_RECORD] Design Revisions: ` +
          ctx.latestRevisions.map((v) => `${v.version} "${v.label}" (${v.status}, FoS=${v.factorOfSafety.toFixed(2)})`).join('; ')
      );
    }

    if (ctx.recentFailuresAndLimitations.length > 0) {
      lines.push(
        `[DATABASE_RECORD] Recent Execution Events / Pending Approvals: ` +
          ctx.recentFailuresAndLimitations.map((e) => `${e.operationName}=${e.status}`).join('; ')
      );
    }

    if (ctx.unverifiedAssumptions.length > 0) {
      lines.push(`[UNVERIFIED_ASSUMPTION] Limitations: ${ctx.unverifiedAssumptions.join(' | ')}`);
    }

    return lines.join('\n');
  }
}

export const projectContextService = new ProjectContextService();
