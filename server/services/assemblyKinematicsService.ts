import { randomUUID } from 'node:crypto';
import { getDb } from '../db/client.js';
import { recordAuditEvent } from './auditService.js';

export interface SavedKinematicsConfigDTO {
  id: string;
  workspaceId: string;
  projectId: string;
  cadFileId: string;
  sourceRevisionHash: string | null;
  name: string;
  revisionNumber: number;
  status: 'VALID' | 'NEEDS_REVIEW';
  joints: any[];
  drivers: any[];
  notes: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export class AssemblyKinematicsError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'KINEMATICS_ERROR') {
    super(message);
    this.name = 'AssemblyKinematicsError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function mapRow(row: Record<string, unknown>): SavedKinematicsConfigDTO {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    cadFileId: String(row.cad_file_id),
    sourceRevisionHash: row.source_revision_hash ? String(row.source_revision_hash) : null,
    name: String(row.config_name),
    revisionNumber: Number(row.revision_number || 1),
    status: String(row.status || 'VALID') as 'VALID' | 'NEEDS_REVIEW',
    joints: JSON.parse(String(row.joints_json || '[]')),
    drivers: JSON.parse(String(row.drivers_json || '[]')),
    notes: row.notes ? String(row.notes) : null,
    createdBy: String(row.created_by),
    updatedBy: String(row.updated_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export const assemblyKinematicsService = {
  listConfigsForFile(cadFileId: string, workspaceId: string, currentRevisionHash?: string | null): SavedKinematicsConfigDTO[] {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM cad_assembly_kinematics_configs
         WHERE cad_file_id = ? AND workspace_id = ?
         ORDER BY updated_at DESC`
      )
      .all(cadFileId, workspaceId) as Record<string, unknown>[];

    return rows.map((row) => {
      const dto = mapRow(row);
      if (currentRevisionHash && dto.sourceRevisionHash && dto.sourceRevisionHash !== currentRevisionHash && dto.status !== 'NEEDS_REVIEW') {
        db.prepare(`UPDATE cad_assembly_kinematics_configs SET status = 'NEEDS_REVIEW', updated_at = ? WHERE id = ?`)
          .run(new Date().toISOString(), dto.id);
        dto.status = 'NEEDS_REVIEW';
      }
      return dto;
    });
  },

  getConfigById(configId: string, workspaceId: string): SavedKinematicsConfigDTO | null {
    const db = getDb();
    const row = db
      .prepare(`SELECT * FROM cad_assembly_kinematics_configs WHERE id = ?`)
      .get(configId) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (String(row.workspace_id) !== workspaceId) {
      throw new AssemblyKinematicsError('Cross-workspace access denied for kinematics configuration.', 403, 'WORKSPACE_ISOLATION_DENIED');
    }
    return mapRow(row);
  },

  saveConfig(input: {
    id?: string;
    workspaceId: string;
    projectId: string;
    cadFileId: string;
    sourceRevisionHash?: string | null;
    name: string;
    joints: any[];
    drivers: any[];
    notes?: string;
    userId: string;
    actorRole?: string;
  }): SavedKinematicsConfigDTO {
    if (String(input.actorRole || '').toLowerCase() === 'viewer') {
      throw new AssemblyKinematicsError('Viewers cannot modify assembly kinematics configurations.', 403, 'ROLE_FORBIDDEN');
    }
    if (!input.cadFileId || input.cadFileId.startsWith('demo-')) {
      throw new AssemblyKinematicsError('Demo simulator configurations cannot be persisted as project CAD records.', 400, 'DEMO_PERSISTENCE_BLOCKED');
    }

    const db = getDb();
    const now = new Date().toISOString();

    if (input.id) {
      const existing = this.getConfigById(input.id, input.workspaceId);
      if (existing) {
        const nextRev = existing.revisionNumber + 1;
        db.prepare(
          `UPDATE cad_assembly_kinematics_configs
           SET config_name = ?, source_revision_hash = ?, revision_number = ?, status = 'VALID',
               joints_json = ?, drivers_json = ?, notes = ?, updated_by = ?, updated_at = ?
           WHERE id = ? AND workspace_id = ?`
        ).run(
          input.name.trim(),
          input.sourceRevisionHash || existing.sourceRevisionHash || null,
          nextRev,
          JSON.stringify(input.joints || []),
          JSON.stringify(input.drivers || []),
          input.notes || null,
          input.userId,
          now,
          input.id,
          input.workspaceId
        );
        return this.getConfigById(input.id, input.workspaceId)!;
      }
    }

    const id = `kin-${randomUUID()}`;
    db.prepare(
      `INSERT INTO cad_assembly_kinematics_configs (
        id, workspace_id, project_id, cad_file_id, source_revision_hash,
        config_name, revision_number, status, joints_json, drivers_json,
        notes, created_by, updated_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, 'VALID', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.workspaceId,
      input.projectId,
      input.cadFileId,
      input.sourceRevisionHash || null,
      input.name.trim(),
      JSON.stringify(input.joints || []),
      JSON.stringify(input.drivers || []),
      input.notes || null,
      input.userId,
      input.userId,
      now,
      now
    );

    recordAuditEvent({
      userId: input.userId,
      projectId: input.projectId,
      actionType: 'cad.kinematics.saved',
      entityType: 'cad_assembly_kinematics_config',
      entityId: id,
      actionSummary: `Saved assembly kinematics configuration '${input.name}' for CAD file ${input.cadFileId}`,
      metadata: { workspaceId: input.workspaceId, cadFileId: input.cadFileId },
    });

    return this.getConfigById(id, input.workspaceId)!;
  },

  invalidateConfigsForRevisionChange(cadFileId: string, workspaceId: string, newRevisionHash: string): number {
    const db = getDb();
    const res = db
      .prepare(
        `UPDATE cad_assembly_kinematics_configs
         SET status = 'NEEDS_REVIEW', updated_at = ?
         WHERE cad_file_id = ? AND workspace_id = ?
           AND (source_revision_hash IS NULL OR source_revision_hash != ?)`
      )
      .run(new Date().toISOString(), cadFileId, workspaceId, newRevisionHash);
    return Number(res.changes || 0);
  },

  deleteConfig(configId: string, workspaceId: string, actorRole?: string): void {
    if (String(actorRole || '').toLowerCase() === 'viewer') {
      throw new AssemblyKinematicsError('Viewers cannot delete assembly kinematics configurations.', 403, 'ROLE_FORBIDDEN');
    }
    const existing = this.getConfigById(configId, workspaceId);
    if (!existing) {
      throw new AssemblyKinematicsError('Kinematics configuration not found.', 404, 'CONFIG_NOT_FOUND');
    }
    const db = getDb();
    db.prepare(`DELETE FROM cad_assembly_kinematics_configs WHERE id = ? AND workspace_id = ?`).run(configId, workspaceId);
  },
};
