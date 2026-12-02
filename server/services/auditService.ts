import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/client.js';
import { redactSecrets, redactSecretString } from '../utils/security.js';

export interface AuditEventInput {
  userId?: string | null;
  projectId?: string | null;
  actionType: string;
  entityType: string;
  entityId?: string | null;
  actionSummary: string;
  metadata?: Record<string, any>;
  source?: string;
}

export interface AuditLogRecord {
  id: string;
  userId: string | null;
  projectId: string | null;
  actionType: string;
  entityType: string;
  entityId: string | null;
  actionSummary: string;
  metadata: Record<string, any>;
  timestamp: string;
  source: string;
}

export function recordAuditEvent(
  event: AuditEventInput,
  database: DatabaseSync = getDb()
): AuditLogRecord {
  const id = `audit-${randomUUID()}`;
  const timestamp = new Date().toISOString();
  const safeSummary = redactSecretString(event.actionSummary || event.actionType).slice(0, 1000);
  const safeMeta = redactSecrets(event.metadata || {});
  const source = event.source || 'api';

  database
    .prepare(
      `INSERT INTO audit_logs (
        id, user_id, project_id, action_type, entity_type, entity_id,
        action_summary, metadata_json, timestamp, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    )
    .run(
      id,
      event.userId || 'user-default-owner',
      event.projectId || null,
      event.actionType,
      event.entityType,
      event.entityId || null,
      safeSummary,
      JSON.stringify(safeMeta),
      timestamp,
      source
    );

  return {
    id,
    userId: event.userId || 'user-default-owner',
    projectId: event.projectId || null,
    actionType: event.actionType,
    entityType: event.entityType,
    entityId: event.entityId || null,
    actionSummary: safeSummary,
    metadata: safeMeta,
    timestamp,
    source,
  };
}

export function getAuditLogs(
  filters: {
    projectId?: string;
    actionType?: string;
    limit?: number;
    offset?: number;
  } = {},
  database: DatabaseSync = getDb()
): { items: AuditLogRecord[]; total: number } {
  const conditions: string[] = [];
  const params: any[] = [];

  if (filters.projectId) {
    conditions.push('project_id = ?');
    params.push(filters.projectId);
  }
  if (filters.actionType) {
    conditions.push('action_type = ?');
    params.push(filters.actionType);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(200, Math.max(1, filters.limit ?? 50));
  const offset = Math.max(0, filters.offset ?? 0);

  const countRow = database.prepare(`SELECT COUNT(*) as total FROM audit_logs ${where};`).get(...params) as {
    total: number;
  };
  const rows = database
    .prepare(`SELECT * FROM audit_logs ${where} ORDER BY timestamp DESC, rowid DESC LIMIT ? OFFSET ?;`)
    .all(...params, limit, offset) as any[];

  return {
    total: countRow?.total ?? 0,
    items: rows.map((row) => {
      let metadata: Record<string, any> = {};
      try {
        metadata = row.metadata_json ? JSON.parse(row.metadata_json) : {};
      } catch {
        metadata = {};
      }
      return {
        id: row.id,
        userId: row.user_id || null,
        projectId: row.project_id || null,
        actionType: row.action_type,
        entityType: row.entity_type,
        entityId: row.entity_id || null,
        actionSummary: row.action_summary,
        metadata,
        timestamp: row.timestamp,
        source: row.source || 'api',
      };
    }),
  };
}
