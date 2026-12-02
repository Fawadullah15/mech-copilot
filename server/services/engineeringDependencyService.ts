import { randomUUID } from 'node:crypto';
import { getDb } from '../db/client.js';
import { projectMemoryService, type StaleArtifactRecord } from './projectMemoryService.js';
type StaleArtifactType = StaleArtifactRecord['artifactType'];

export type EngineeringChainDomain =
  | 'cad_geometry'
  | 'shaft_mechanics'
  | 'fatigue'
  | 'bearings'
  | 'keys'
  | 'gears'
  | 'iso_fits'
  | 'gdt'
  | 'vibration'
  | 'material'
  | 'dfm'
  | 'machine_selection'
  | 'tool_selection'
  | 'cutting_parameters'
  | 'process_plan'
  | 'cam_program'
  | 'cnc_simulation'
  | 'cost_estimate'
  | 'report';

const CHANGE_IMPACT_MAP: Record<
  'material' | 'geometry' | 'machine' | 'tool' | 'pricing' | 'loads',
  { domains: EngineeringChainDomain[]; memoryArtifacts: StaleArtifactType[] }
> = {
  material: {
    domains: [
      'shaft_mechanics',
      'fatigue',
      'keys',
      'gears',
      'vibration',
      'dfm',
      'cutting_parameters',
      'process_plan',
      'cnc_simulation',
      'cost_estimate',
      'report',
    ],
    memoryArtifacts: ['analysis', 'dfm', 'process_plan', 'simulation', 'report'],
  },
  geometry: {
    domains: [
      'cad_geometry',
      'shaft_mechanics',
      'fatigue',
      'bearings',
      'keys',
      'iso_fits',
      'gdt',
      'vibration',
      'dfm',
      'machine_selection',
      'tool_selection',
      'cutting_parameters',
      'process_plan',
      'cam_program',
      'cnc_simulation',
      'cost_estimate',
      'report',
    ],
    memoryArtifacts: ['analysis', 'dfm', 'process_plan', 'cam', 'simulation', 'drawing', 'report'],
  },
  machine: {
    domains: ['machine_selection', 'cutting_parameters', 'process_plan', 'cam_program', 'cnc_simulation', 'cost_estimate', 'report'],
    memoryArtifacts: ['process_plan', 'cam', 'simulation', 'report'],
  },
  tool: {
    domains: ['tool_selection', 'cutting_parameters', 'process_plan', 'cam_program', 'cnc_simulation', 'cost_estimate', 'report'],
    memoryArtifacts: ['process_plan', 'cam', 'simulation', 'report'],
  },
  pricing: {
    domains: ['cost_estimate', 'report'],
    memoryArtifacts: ['report'],
  },
  loads: {
    domains: ['shaft_mechanics', 'fatigue', 'bearings', 'keys', 'gears', 'vibration', 'report'],
    memoryArtifacts: ['analysis', 'drawing', 'report'],
  },
};

export class EngineeringDependencyService {
  public recordCalculationNode(input: {
    projectId: string;
    componentId?: string | null;
    componentRevision?: string | null;
    domain: EngineeringChainDomain;
    analysisRunId?: string | null;
    materialId?: string | null;
    machineId?: string | null;
    toolId?: string | null;
    processPlanId?: string | null;
    costEstimateId?: string | null;
    upstreamInputs?: Record<string, any>;
    assumptions?: string[];
    sourceRefs?: string[];
    status?: 'CURRENT' | 'STALE' | 'UNSUPPORTED' | 'INPUT_INCOMPLETE';
    staleReason?: string | null;
  }): { id: string; domain: string; status: string } {
    const db = getDb();
    const now = new Date().toISOString();
    const existing = db
      .prepare(
        `SELECT id FROM engineering_calculation_links
         WHERE project_id = ? AND COALESCE(component_id, '') = COALESCE(?, '') AND domain = ?
         LIMIT 1;`
      )
      .get(input.projectId, input.componentId ?? null, input.domain) as { id: string } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE engineering_calculation_links
         SET component_revision = COALESCE(?, component_revision),
             analysis_run_id = COALESCE(?, analysis_run_id),
             material_id = COALESCE(?, material_id),
             machine_id = COALESCE(?, machine_id),
             tool_id = COALESCE(?, tool_id),
             process_plan_id = COALESCE(?, process_plan_id),
             cost_estimate_id = COALESCE(?, cost_estimate_id),
             upstream_inputs_json = ?,
             assumptions_json = ?,
             source_refs_json = ?,
             status = ?,
             stale_reason = ?,
             updated_at = ?
         WHERE id = ?;`
      ).run(
        input.componentRevision ?? null,
        input.analysisRunId ?? null,
        input.materialId ?? null,
        input.machineId ?? null,
        input.toolId ?? null,
        input.processPlanId ?? null,
        input.costEstimateId ?? null,
        JSON.stringify(input.upstreamInputs || {}),
        JSON.stringify(input.assumptions || []),
        JSON.stringify(input.sourceRefs || []),
        input.status || 'CURRENT',
        input.staleReason ?? null,
        now,
        existing.id
      );
      return { id: existing.id, domain: input.domain, status: input.status || 'CURRENT' };
    }

    const id = `ecl-${randomUUID().slice(0, 12)}`;
    db.prepare(
      `INSERT INTO engineering_calculation_links (
        id, project_id, component_id, component_revision, domain,
        analysis_run_id, material_id, machine_id, tool_id, process_plan_id, cost_estimate_id,
        upstream_inputs_json, assumptions_json, source_refs_json, status, stale_reason,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    ).run(
      id,
      input.projectId,
      input.componentId ?? null,
      input.componentRevision ?? null,
      input.domain,
      input.analysisRunId ?? null,
      input.materialId ?? null,
      input.machineId ?? null,
      input.toolId ?? null,
      input.processPlanId ?? null,
      input.costEstimateId ?? null,
      JSON.stringify(input.upstreamInputs || {}),
      JSON.stringify(input.assumptions || []),
      JSON.stringify(input.sourceRefs || []),
      input.status || 'CURRENT',
      input.staleReason ?? null,
      now,
      now
    );

    return { id, domain: input.domain, status: input.status || 'CURRENT' };
  }

  public propagateChangeImpact(input: {
    projectId: string;
    componentId?: string | null;
    changeType: 'material' | 'geometry' | 'machine' | 'tool' | 'pricing' | 'loads';
    reason: string;
    actorUserId?: string;
  }): {
    changeType: string;
    reason: string;
    invalidatedDomains: EngineeringChainDomain[];
    invalidatedMemoryArtifacts: StaleArtifactType[];
    markedAnalysisRunsCount: number;
  } {
    const db = getDb();
    const mapping = CHANGE_IMPACT_MAP[input.changeType];
    const now = new Date().toISOString();

    for (const domain of mapping.domains) {
      const existing = db
        .prepare(
          `SELECT id FROM engineering_calculation_links
           WHERE project_id = ? AND COALESCE(component_id, '') = COALESCE(?, '') AND domain = ?
           LIMIT 1;`
        )
        .get(input.projectId, input.componentId ?? null, domain) as { id: string } | undefined;
      if (existing) {
        db.prepare(
          `UPDATE engineering_calculation_links
           SET status = 'STALE', stale_reason = ?, updated_at = ?
           WHERE id = ?;`
        ).run(input.reason, now, existing.id);
      }
    }

    let markedAnalysisRunsCount = 0;
    if (mapping.memoryArtifacts.includes('analysis')) {
      const res = input.componentId
        ? db
            .prepare(`UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = ? AND (component_id = ? OR component_id IS NULL);`)
            .run(input.projectId, input.componentId)
        : db.prepare(`UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = ?;`).run(input.projectId);
      markedAnalysisRunsCount = Number(res.changes || 0);
    }

    projectMemoryService.markDependentArtifactsStale(input.projectId, {
      componentId: input.componentId ?? null,
      artifactTypes: mapping.memoryArtifacts,
      reason: input.reason,
      triggeredByChange: input.changeType,
      updatedBy: input.actorUserId,
    });

    // Also flag any open production routings / operation cards for this project as STALE
    db.prepare(
      `UPDATE production_routings
       SET stale_flag = 1, stale_reason = ?, status = 'STALE', updated_at = ?
       WHERE job_id IN (SELECT id FROM manufacturing_jobs WHERE project_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED'));`
    ).run(input.reason, now, input.projectId);
    db.prepare(
      `UPDATE production_operation_cards
       SET stale_flag = 1, stale_reason = ?, status = 'STALE', updated_at = ?
       WHERE job_id IN (SELECT id FROM manufacturing_jobs WHERE project_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED'));`
    ).run(input.reason, now, input.projectId);

    return {
      changeType: input.changeType,
      reason: input.reason,
      invalidatedDomains: mapping.domains,
      invalidatedMemoryArtifacts: mapping.memoryArtifacts,
      markedAnalysisRunsCount,
    };
  }

  public getEngineeringChainStatus(projectId: string, componentId?: string | null): {
    projectId: string;
    componentId: string | null;
    stages: Array<{ domain: EngineeringChainDomain; status: string; staleReason: string | null; updatedAt: string | null }>;
    staleDomains: EngineeringChainDomain[];
    currentDomains: EngineeringChainDomain[];
    missingDomains: EngineeringChainDomain[];
  } {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM engineering_calculation_links
         WHERE project_id = ? ${componentId ? 'AND (component_id = ? OR component_id IS NULL)' : ''}
         ORDER BY updated_at DESC;`
      )
      .all(...(componentId ? [projectId, componentId] : [projectId])) as any[];

    const byDomain = new Map<string, any>();
    for (const r of rows) {
      if (!byDomain.has(r.domain)) byDomain.set(r.domain, r);
    }

    const orderedChain: EngineeringChainDomain[] = [
      'cad_geometry',
      'shaft_mechanics',
      'fatigue',
      'bearings',
      'keys',
      'gears',
      'iso_fits',
      'gdt',
      'vibration',
      'material',
      'dfm',
      'machine_selection',
      'tool_selection',
      'cutting_parameters',
      'process_plan',
      'cam_program',
      'cnc_simulation',
      'cost_estimate',
      'report',
    ];

    const stages = orderedChain.map((domain) => {
      const node = byDomain.get(domain);
      return {
        domain,
        status: node ? String(node.status) : 'MISSING',
        staleReason: node?.stale_reason ?? null,
        updatedAt: node?.updated_at ?? null,
      };
    });

    return {
      projectId,
      componentId: componentId ?? null,
      stages,
      staleDomains: stages.filter((s) => s.status === 'STALE').map((s) => s.domain),
      currentDomains: stages.filter((s) => s.status === 'CURRENT').map((s) => s.domain),
      missingDomains: stages.filter((s) => s.status === 'MISSING').map((s) => s.domain),
    };
  }
}

export const engineeringDependencyService = new EngineeringDependencyService();
