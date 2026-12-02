import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/client.js';
import { getProjectById } from './projectService.js';
import { componentService } from './componentService.js';
import { getVersionsByProjectId } from './versionService.js';
import { cadIngestionService } from './cadIngestionService.js';
import { analysisService } from './analysisService.js';
import { reportService } from './reportService.ts';
import { getConversationsByProjectId } from './conversationService.js';
import { getAuditLogs } from './auditService.js';
import { listApprovalRequests } from './toolExecutionService.js';
import { processPlanningService } from './processPlanning/processPlanningService.js';
import { cncSimulationService } from './simulation/cncSimulationService.js';

export interface CompleteProjectHistory {
  project: any;
  components: any[];
  componentRevisions: any[];
  designVersions: any[];
  files: any[];
  analysisRuns: any[];
  dfmInspections: any[];
  camInspections: any[];
  processPlans: any[];
  simulations: any[];
  reports: any[];
  conversations: any[];
  agentExecutions: any[];
  agenticWorkflows: any[];
  approvals: any[];
  auditLogs: any[];
  summaryCounts: Record<string, number>;
}

export class ProjectHistoryService {
  private get db(): DatabaseSync {
    return getDb();
  }

  public getCompleteProjectHistory(projectId: string, database: DatabaseSync = this.db): CompleteProjectHistory | null {
    const project = getProjectById(projectId, true, database);
    if (!project) return null;

    const components = componentService.getComponentsByProject(projectId);
    const componentRevisions = database
      .prepare('SELECT * FROM component_revisions WHERE project_id = ? ORDER BY created_at DESC;')
      .all(projectId) as any[];

    const designVersions = getVersionsByProjectId(projectId, database);
    const files = cadIngestionService.listProjectFiles(projectId);
    const analysisRuns = analysisService.getAnalysisRunsByProject(projectId);

    const dfmInspections = database
      .prepare('SELECT id, file_id, analysis_id, target_process, overall_outcome, created_at FROM dfm_inspections WHERE project_id = ? ORDER BY created_at DESC LIMIT 50;')
      .all(projectId) as any[];

    const camInspections = database
      .prepare('SELECT id, file_id, dialect, overall_status, created_at FROM cam_gcode_inspections WHERE project_id = ? ORDER BY created_at DESC LIMIT 50;')
      .all(projectId) as any[];

    let processPlans: any[] = [];
    try {
      processPlans = processPlanningService.listPlansForProject(projectId);
    } catch {}

    let simulations: any[] = [];
    try {
      simulations = cncSimulationService.listConfigurationsByProject(projectId);
    } catch {}

    const reports = reportService.getReportsByProject(projectId);

    const conversations = getConversationsByProjectId(projectId).map((c: any) => {
      const msgCount = (database.prepare('SELECT COUNT(*) as cnt FROM messages WHERE conversationId = ?;').get(c.id) as any)?.cnt ?? 0;
      return {
        id: c.id,
        title: c.title,
        userId: c.user_id || null,
        activeComponentId: c.active_component_id || null,
        componentRevision: c.component_revision || null,
        lastAgentExecutionId: c.last_agent_execution_id || null,
        createdAt: c.createdAt,
        updatedAt: c.updated_at || c.createdAt,
        messageCount: msgCount,
      };
    });

    const agentExecutions = database
      .prepare('SELECT * FROM agent_executions WHERE project_id = ? ORDER BY started_at DESC LIMIT 50;')
      .all(projectId) as any[];

    const agenticWorkflows = database
      .prepare('SELECT id, workflow_type, title, status, current_step_index, total_steps, created_at, completed_at FROM agentic_workflows WHERE project_id = ? ORDER BY created_at DESC LIMIT 50;')
      .all(projectId) as any[];

    const approvals = listApprovalRequests(projectId, database);
    const auditLogs = getAuditLogs({ projectId, limit: 100 }, database).items;

    return {
      project,
      components,
      componentRevisions: componentRevisions.map((r) => ({
        id: r.id,
        componentId: r.component_id,
        revisionCode: r.revision_code,
        revisionStatus: r.revision_status,
        materialId: r.material_id || null,
        notes: r.notes || '',
        createdBy: r.created_by,
        createdAt: r.created_at,
      })),
      designVersions,
      files,
      analysisRuns,
      dfmInspections,
      camInspections,
      processPlans,
      simulations,
      reports,
      conversations,
      agentExecutions,
      agenticWorkflows,
      approvals,
      auditLogs,
      summaryCounts: {
        components: components.length,
        componentRevisions: componentRevisions.length,
        designVersions: designVersions.length,
        files: files.length,
        analysisRuns: analysisRuns.length,
        dfmInspections: dfmInspections.length,
        camInspections: camInspections.length,
        processPlans: processPlans.length,
        simulations: simulations.length,
        reports: reports.length,
        conversations: conversations.length,
        agentExecutions: agentExecutions.length,
        agenticWorkflows: agenticWorkflows.length,
        approvals: approvals.length,
        auditLogs: auditLogs.length,
      },
    };
  }
}

export const projectHistoryService = new ProjectHistoryService();
