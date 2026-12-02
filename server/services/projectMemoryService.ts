import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/client.js';

export type MemoryFactSource =
  | 'USER_PROVIDED'
  | 'UPLOADED_DOCUMENT'
  | 'DATABASE_RECORD'
  | 'CALCULATED_RESULT'
  | 'ENGINEER_APPROVED'
  | 'MODEL_EXPLANATION'
  | 'UNVERIFIED_ASSUMPTION';

export interface StructuredMemoryItem {
  id: string;
  text: string;
  key?: string;
  value?: any;
  unit?: string;
  source: MemoryFactSource;
  componentId?: string | null;
  componentRevision?: string | null;
  recordedBy?: string | null;
  recordedAt: string;
}

export interface StaleArtifactRecord {
  artifactType: 'analysis' | 'dfm' | 'process_plan' | 'cam' | 'simulation' | 'report' | 'drawing';
  reason: string;
  triggeredByChange: string;
  componentId?: string | null;
  componentRevision?: string | null;
  markedAt: string;
}

export interface PersistentProjectMemory {
  id: string;
  projectId: string;
  componentId: string | null;
  componentRevision: string;
  requirements: StructuredMemoryItem[];
  constraints: StructuredMemoryItem[];
  designDecisions: StructuredMemoryItem[];
  engineeringCorrections: StructuredMemoryItem[];
  outstandingTasks: StructuredMemoryItem[];
  staleArtifacts: StaleArtifactRecord[];
  assumptions: StructuredMemoryItem[];
  updatedAt: string;
}

function safeParseArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Persists structured long-term engineering memory (requirements, constraints, approved
 * decisions, corrections, outstanding tasks, and stale/impact flags) cleanly in SQLite
 * `agentic_project_contexts` so project memory never depends solely on chat token windows.
 */
export class ProjectMemoryService {
  private get db(): DatabaseSync {
    return getDb();
  }

  public getOrCreateMemory(
    projectId: string,
    componentId?: string | null,
    componentRevision = 'Rev A',
    database: DatabaseSync = this.db
  ): PersistentProjectMemory {
    const compKey = componentId || '';
    const existing = database
      .prepare(
        `SELECT * FROM agentic_project_contexts
         WHERE project_id = ? AND COALESCE(component_id, '') = ? LIMIT 1;`
      )
      .get(projectId, compKey) as any;

    if (existing) {
      return this.mapRow(existing);
    }

    const id = `mem-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    database
      .prepare(
        `INSERT INTO agentic_project_contexts (
          id, project_id, component_id, component_revision, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'system', ?, ?);`
      )
      .run(id, projectId, componentId || null, componentRevision, now, now);

    const created = database.prepare('SELECT * FROM agentic_project_contexts WHERE id = ?;').get(id) as any;
    return this.mapRow(created);
  }

  private mapRow(row: any): PersistentProjectMemory {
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

  public recordRequirement(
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
    },
    database: DatabaseSync = this.db
  ): PersistentProjectMemory {
    const mem = this.getOrCreateMemory(projectId, input.componentId, input.componentRevision || 'Rev A', database);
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

    const now = new Date().toISOString();
    database
      .prepare(
        `UPDATE agentic_project_contexts
         SET requirements_json = ?, updated_by = ?, updated_at = ?
         WHERE id = ?;`
      )
      .run(JSON.stringify(items.slice(-40)), input.recordedBy || null, now, mem.id);
    return this.getOrCreateMemory(projectId, input.componentId, mem.componentRevision, database);
  }

  public recordConstraint(
    projectId: string,
    input: {
      text: string;
      key?: string;
      value?: any;
      unit?: string;
      source?: MemoryFactSource;
      componentId?: string | null;
      recordedBy?: string;
    },
    database: DatabaseSync = this.db
  ): PersistentProjectMemory {
    const mem = this.getOrCreateMemory(projectId, input.componentId, 'Rev A', database);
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
    if (!items.some((i) => i.text === entry.text)) {
      items.push(entry);
    }
    const now = new Date().toISOString();
    database
      .prepare(
        `UPDATE agentic_project_contexts
         SET constraints_json = ?, updated_by = ?, updated_at = ?
         WHERE id = ?;`
      )
      .run(JSON.stringify(items.slice(-40)), input.recordedBy || null, now, mem.id);
    return this.getOrCreateMemory(projectId, input.componentId, mem.componentRevision, database);
  }

  public recordDesignDecision(
    projectId: string,
    input: {
      text: string;
      source?: MemoryFactSource;
      componentId?: string | null;
      componentRevision?: string;
      recordedBy?: string;
    },
    database: DatabaseSync = this.db
  ): PersistentProjectMemory {
    const mem = this.getOrCreateMemory(projectId, input.componentId, input.componentRevision || 'Rev A', database);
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
    const now = new Date().toISOString();
    database
      .prepare(
        `UPDATE agentic_project_contexts
         SET design_decisions_json = ?, updated_by = ?, updated_at = ?
         WHERE id = ?;`
      )
      .run(JSON.stringify(items.slice(-40)), input.recordedBy || null, now, mem.id);
    return this.getOrCreateMemory(projectId, input.componentId, mem.componentRevision, database);
  }

  public recordEngineeringCorrection(
    projectId: string,
    input: {
      text: string;
      componentId?: string | null;
      componentRevision?: string;
      recordedBy?: string;
    },
    database: DatabaseSync = this.db
  ): PersistentProjectMemory {
    const mem = this.getOrCreateMemory(projectId, input.componentId, input.componentRevision || 'Rev A', database);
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
    const now = new Date().toISOString();
    database
      .prepare(
        `UPDATE agentic_project_contexts
         SET engineering_corrections_json = ?, updated_by = ?, updated_at = ?
         WHERE id = ?;`
      )
      .run(JSON.stringify(items.slice(-30)), input.recordedBy || null, now, mem.id);
    return this.getOrCreateMemory(projectId, input.componentId, mem.componentRevision, database);
  }

  public markDependentArtifactsStale(
    projectId: string,
    input: {
      reason: string;
      triggeredByChange: string;
      artifactTypes: Array<StaleArtifactRecord['artifactType']>;
      componentId?: string | null;
      componentRevision?: string;
      updatedBy?: string;
    },
    database: DatabaseSync = this.db
  ): PersistentProjectMemory {
    const mem = this.getOrCreateMemory(projectId, input.componentId, input.componentRevision || 'Rev A', database);
    const existing = [...mem.staleArtifacts];
    const now = new Date().toISOString();

    for (const artifactType of input.artifactTypes) {
      const idx = existing.findIndex((s) => s.artifactType === artifactType);
      const rec: StaleArtifactRecord = {
        artifactType,
        reason: input.reason,
        triggeredByChange: input.triggeredByChange,
        componentId: input.componentId || mem.componentId,
        componentRevision: input.componentRevision || mem.componentRevision,
        markedAt: now,
      };
      if (idx >= 0) existing[idx] = rec;
      else existing.push(rec);
    }

    database
      .prepare(
        `UPDATE agentic_project_contexts
         SET stale_artifacts_json = ?, updated_by = ?, updated_at = ?
         WHERE id = ?;`
      )
      .run(JSON.stringify(existing), input.updatedBy || null, now, mem.id);

    // Propagate project-wide stale artifact alerts to sibling component memory rows in the same project
    if (!input.componentId) {
      try {
        const siblingRows = database
          .prepare('SELECT id, stale_artifacts_json FROM agentic_project_contexts WHERE project_id = ? AND id != ?;')
          .all(projectId, mem.id) as Array<{ id: string; stale_artifacts_json: string }>;
        for (const sib of siblingRows) {
          const sibList = safeParseArray<StaleArtifactRecord>(sib.stale_artifacts_json);
          for (const artifactType of input.artifactTypes) {
            const idx = sibList.findIndex((s) => s.artifactType === artifactType);
            const rec: StaleArtifactRecord = {
              artifactType,
              reason: input.reason,
              triggeredByChange: input.triggeredByChange,
              componentId: null,
              componentRevision: input.componentRevision || mem.componentRevision,
              markedAt: now,
            };
            if (idx >= 0) sibList[idx] = rec;
            else sibList.push(rec);
          }
          database
            .prepare(`UPDATE agentic_project_contexts SET stale_artifacts_json = ?, updated_at = ? WHERE id = ?;`)
            .run(JSON.stringify(sibList), now, sib.id);
        }
      } catch {}
    }

    // Also mark outdated in analysis_runs if 'analysis' is impacted
    if (input.artifactTypes.includes('analysis')) {
      try {
        database
          .prepare(`UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = ?;`)
          .run(projectId);
      } catch {}
    }

    return this.getOrCreateMemory(projectId, input.componentId, mem.componentRevision, database);
  }

  public clearStaleArtifact(
    projectId: string,
    artifactType: StaleArtifactRecord['artifactType'],
    componentId?: string | null,
    database: DatabaseSync = this.db
  ): PersistentProjectMemory {
    const mem = this.getOrCreateMemory(projectId, componentId, 'Rev A', database);
    const filtered = mem.staleArtifacts.filter((s) => s.artifactType !== artifactType);
    database
      .prepare(`UPDATE agentic_project_contexts SET stale_artifacts_json = ?, updated_at = ? WHERE id = ?;`)
      .run(JSON.stringify(filtered), new Date().toISOString(), mem.id);
    return this.getOrCreateMemory(projectId, componentId, mem.componentRevision, database);
  }
}

export const projectMemoryService = new ProjectMemoryService();
