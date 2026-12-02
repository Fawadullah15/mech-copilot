import { randomUUID, createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/client.js';

export interface StoredIdempotencyRecord<T = any> {
  id: string;
  scope: string;
  workspaceId: string;
  idempotencyKey: string;
  entityId: string | null;
  response: T;
  createdAt: string;
}

export function computeRequestHash(payload: unknown): string {
  try {
    return createHash('sha256').update(JSON.stringify(payload ?? {})).digest('hex');
  } catch {
    return '';
  }
}

export function getIdempotencyRecord<T = any>(
  scope: string,
  workspaceId: string,
  idempotencyKey: string,
  database: DatabaseSync = getDb()
): StoredIdempotencyRecord<T> | null {
  if (!idempotencyKey || !idempotencyKey.trim()) return null;
  const row = database
    .prepare(
      'SELECT * FROM idempotency_keys WHERE scope = ? AND workspace_id = ? AND idempotency_key = ? LIMIT 1;'
    )
    .get(scope, workspaceId || 'ws-default', idempotencyKey.trim()) as any;
  if (!row) return null;
  let parsed: any = {};
  try {
    parsed = JSON.parse(row.response_json || '{}');
  } catch {}
  return {
    id: row.id,
    scope: row.scope,
    workspaceId: row.workspace_id,
    idempotencyKey: row.idempotency_key,
    entityId: row.entity_id || null,
    response: parsed as T,
    createdAt: row.created_at,
  };
}

export function recordIdempotencyResult(
  input: {
    scope: string;
    workspaceId: string;
    userId: string;
    idempotencyKey: string;
    payload?: unknown;
    entityId?: string | null;
    response: unknown;
  },
  database: DatabaseSync = getDb()
): void {
  const key = input.idempotencyKey?.trim();
  if (!key) return;
  const now = new Date().toISOString();
  database
    .prepare(
      `INSERT OR IGNORE INTO idempotency_keys (
        id, scope, workspace_id, user_id, idempotency_key, request_hash, entity_id, response_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
    )
    .run(
      `idem-${randomUUID().slice(0, 12)}`,
      input.scope,
      input.workspaceId || 'ws-default',
      input.userId || 'user-default-owner',
      key,
      computeRequestHash(input.payload),
      input.entityId || null,
      JSON.stringify(input.response ?? {}),
      now
    );
}
