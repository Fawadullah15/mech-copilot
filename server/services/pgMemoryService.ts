import { randomUUID } from 'node:crypto';
import { pgExecute, pgQuery, pgQueryOne } from '../db/pgClient.js';
import type {
  MemoryFactSource,
  PersistentProjectMemory,
  StaleArtifactRecord,
  StructuredMemoryItem,
} from './projectMemoryService.js';

/**
 * Postgres-backed structured project memory (Phase 5).
 *
 * Async mirror of ProjectMemoryService semantics over the PG
 * agentic_project_contexts table (migration v4): same JSON-array columns,
 * same caps (40 items, 30 corrections), same key-based requirement
 * replacement and stale-artifact propagation (including marking PG
 * analysis_runs outdated when 'analysis' is impacted).
 */

function safeParseArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapRow(row: any): PersistentProjectMemory {
  return {
    id: row.id,
    projectId: row.project_id,
    componentId: row.component_id || null,
    componentRevision: row.component_revision || 'Rev A',
    requirements: safeParseArray<StructuredMemoryItem>(row.requirements_json),
    constraints: safeParseArray<StructuredMemoryItem>(row.constraints_json),
    designDecisions: safeParseArray<StructuredMemoryItem>(row.design_decisions_json),
    engineeringCorrections: safeParseArray<StructuredMemoryItem>(row.engineering_corrections_json),
    outstandingTasks: safeParseArray<StructuredMemoryItem>(row.outstanding_tasks_json),
    staleArtifacts: safeParseArray<StaleArtifactRecord>(row.stale_artifacts_json),
    assumptions: safeParseArray<StructuredMemoryItem>(row.assumptions_json),
    updatedAt: row.updated_at,
  };
}

export async function getOrCreateMemoryPg(
  projectId: string,
  componentId?: string | null,
  componentRevision = 'Rev A'
): Promise<PersistentProjectMemory> {
  const compKey = componentId || '';
  const existing = await pgQueryOne(
    `SELECT * FROM agentic_project_contexts
     WHERE project_id = $1 AND COALESCE(component_id, '') = $2 LIMIT 1;`,
    [projectId, compKey]
  );
  if (existing) return mapRow(existing);

  const id = `mem-${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  await pgExecute(
    `INSERT INTO agentic_project_contexts (
      id, project_id, component_id, component_revision, updated_by, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, 'system', $5, $5)
    ON CONFLICT DO NOTHING;`,
    [id, projectId, componentId || null, componentRevision, now]
  );
  const created = await pgQueryOne(
    `SELECT * FROM agentic_project_contexts
     WHERE project_id = $1 AND COALESCE(component_id, '') = $2 LIMIT 1;`,
    [projectId, compKey]
  );
  return mapRow(created);
}

async function updateMemoryColumn(
  memoryId: string,
  column:
    | 'requirements_json'
    | 'constraints_json'
    | 'design_decisions_json'
    | 'engineering_corrections_json'
    | 'stale_artifacts_json',
  items: unknown[],
  updatedBy?: string | null
) {
  await pgExecute(
    `UPDATE agentic_project_contexts SET ${column} = $1, updated_by = $2, updated_at = $3 WHERE id = $4;`,
    [JSON.stringify(items), updatedBy || null, new Date().toISOString(), memoryId]
  );
}

export async function recordRequirementPg(
  projectId: string,
  input: {
    text: string;
    key?: string;
    value?: any;
    unit?: string;
    source?: MemoryFactSource;
    componentId?: string | null;
    componentRevision?: string;
    recordedBy?: string;
  }
): Promise<PersistentProjectMemory> {
  const mem = await getOrCreateMemoryPg(projectId, input.componentId, input.componentRevision || 'Rev A');
  const items = [...mem.requirements];
  const entry: StructuredMemoryItem = {
    id: `req-${randomUUID().slice(0, 8)}`,
    text: input.text,
    key: input.key,
    value: input.value,
    unit: input.unit,
    source: input.source || 'USER_PROVIDED',
    componentId: input.componentId || mem.componentId,
    componentRevision: input.componentRevision || mem.componentRevision,
    recordedBy: input.recordedBy || null,
    recordedAt: new Date().toISOString(),
  };
  if (entry.key) {
    const idx = items.findIndex((i) => i.key === entry.key);
    if (idx >= 0) items[idx] = entry;
    else items.push(entry);
  } else if (!items.some((i) => i.text === entry.text)) {
    items.push(entry);
  }
  await updateMemoryColumn(mem.id, 'requirements_json', items.slice(-40), input.recordedBy || null);
  return getOrCreateMemoryPg(projectId, input.componentId, mem.componentRevision);
}

export async function recordConstraintPg(
  projectId: string,
  input: {
    text: string;
    key?: string;
    value?: any;
    unit?: string;
    source?: MemoryFactSource;
    componentId?: string | null;
    recordedBy?: string;
  }
): Promise<PersistentProjectMemory> {
  const mem = await getOrCreateMemoryPg(projectId, input.componentId, 'Rev A');
  const items = [...mem.constraints];
  const entry: StructuredMemoryItem = {
    id: `cst-${randomUUID().slice(0, 8)}`,
    text: input.text,
    key: input.key,
    value: input.value,
    unit: input.unit,
    source: input.source || 'USER_PROVIDED',
    componentId: input.componentId || mem.componentId,
    recordedBy: input.recordedBy || null,
    recordedAt: new Date().toISOString(),
  };
  if (!items.some((i) => i.text === entry.text)) items.push(entry);
  await updateMemoryColumn(mem.id, 'constraints_json', items.slice(-40), input.recordedBy || null);
  return getOrCreateMemoryPg(projectId, input.componentId, mem.componentRevision);
}

export async function recordDesignDecisionPg(
  projectId: string,
  input: {
    text: string;
    source?: MemoryFactSource;
    componentId?: string | null;
    componentRevision?: string;
    recordedBy?: string;
  }
): Promise<PersistentProjectMemory> {
  const mem = await getOrCreateMemoryPg(projectId, input.componentId, input.componentRevision || 'Rev A');
  const items = [...mem.designDecisions];
  items.push({
    id: `dec-${randomUUID().slice(0, 8)}`,
    text: input.text,
    source: input.source || 'ENGINEER_APPROVED',
    componentId: input.componentId || mem.componentId,
    componentRevision: input.componentRevision || mem.componentRevision,
    recordedBy: input.recordedBy || null,
    recordedAt: new Date().toISOString(),
  });
  await updateMemoryColumn(mem.id, 'design_decisions_json', items.slice(-40), input.recordedBy || null);
  return getOrCreateMemoryPg(projectId, input.componentId, mem.componentRevision);
}

export async function recordEngineeringCorrectionPg(
  projectId: string,
  input: {
    text: string;
    componentId?: string | null;
    componentRevision?: string;
    recordedBy?: string;
  }
): Promise<PersistentProjectMemory> {
  const mem = await getOrCreateMemoryPg(projectId, input.componentId, input.componentRevision || 'Rev A');
  const items = [...mem.engineeringCorrections];
  items.push({
    id: `cor-${randomUUID().slice(0, 8)}`,
    text: input.text,
    source: 'USER_PROVIDED',
    componentId: input.componentId || mem.componentId,
    componentRevision: input.componentRevision || mem.componentRevision,
    recordedBy: input.recordedBy || null,
    recordedAt: new Date().toISOString(),
  });
  await updateMemoryColumn(mem.id, 'engineering_corrections_json', items.slice(-30), input.recordedBy || null);
  return getOrCreateMemoryPg(projectId, input.componentId, mem.componentRevision);
}

export async function markDependentArtifactsStalePg(
  projectId: string,
  input: {
    reason: string;
    triggeredByChange: string;
    artifactTypes: Array<StaleArtifactRecord['artifactType']>;
    componentId?: string | null;
    componentRevision?: string;
    updatedBy?: string;
  }
): Promise<PersistentProjectMemory> {
  const mem = await getOrCreateMemoryPg(projectId, input.componentId, input.componentRevision || 'Rev A');
  const existing = [...mem.staleArtifacts];
  const now = new Date().toISOString();

  const mergeInto = (list: StaleArtifactRecord[], componentId: string | null, revision: string) => {
    for (const artifactType of input.artifactTypes) {
      const idx = list.findIndex((s) => s.artifactType === artifactType);
      const rec: StaleArtifactRecord = {
        artifactType,
        reason: input.reason,
        triggeredByChange: input.triggeredByChange,
        componentId,
        componentRevision: revision,
        markedAt: now,
      };
      if (idx >= 0) list[idx] = rec;
      else list.push(rec);
    }
    return list;
  };

  mergeInto(existing, input.componentId || mem.componentId, input.componentRevision || mem.componentRevision);
  await updateMemoryColumn(mem.id, 'stale_artifacts_json', existing, input.updatedBy || null);

  if (!input.componentId) {
    const siblings = await pgQuery(
      'SELECT id, stale_artifacts_json FROM agentic_project_contexts WHERE project_id = $1 AND id != $2;',
      [projectId, mem.id]
    ).catch(() => []);
    for (const sib of siblings) {
      const sibList = mergeInto(
        safeParseArray<StaleArtifactRecord>(sib.stale_artifacts_json),
        null,
        input.componentRevision || mem.componentRevision
      );
      await pgExecute('UPDATE agentic_project_contexts SET stale_artifacts_json = $1, updated_at = $2 WHERE id = $3;', [
        JSON.stringify(sibList),
        now,
        sib.id,
      ]).catch(() => undefined);
    }
  }

  if (input.artifactTypes.includes('analysis')) {
    await pgExecute('UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = $1;', [projectId]).catch(() => undefined);
  }

  return getOrCreateMemoryPg(projectId, input.componentId, mem.componentRevision);
}

export async function clearStaleArtifactPg(
  projectId: string,
  artifactType: StaleArtifactRecord['artifactType'],
  componentId?: string | null
): Promise<PersistentProjectMemory> {
  const mem = await getOrCreateMemoryPg(projectId, componentId, 'Rev A');
  const filtered = mem.staleArtifacts.filter((s) => s.artifactType !== artifactType);
  await updateMemoryColumn(mem.id, 'stale_artifacts_json', filtered, null);
  return getOrCreateMemoryPg(projectId, componentId, mem.componentRevision);
}
