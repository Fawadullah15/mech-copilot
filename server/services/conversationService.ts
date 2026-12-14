import { db } from '../db/client.js';

export function getConversationsByProjectId(projectId: string) {
  const stmt = db.prepare('SELECT * FROM conversations WHERE projectId = ? AND deleted_at IS NULL ORDER BY COALESCE(updated_at, createdAt) ASC');
  return stmt.all(projectId) as any[];
}

export function getConversationById(id: string) {
  const stmt = db.prepare('SELECT * FROM conversations WHERE id = ? AND deleted_at IS NULL');
  return stmt.get(id) as any;
}

export function createConversation(
  id: string,
  projectId: string,
  title: string,
  createdAt: string,
  userId = 'user-default-owner',
  options?: { workspaceId?: string; activeComponentId?: string | null; componentRevision?: string | null }
) {
  const projRow = db.prepare('SELECT workspace_id FROM projects WHERE id = ? LIMIT 1;').get(projectId) as { workspace_id?: string } | undefined;
  const workspaceId = options?.workspaceId || projRow?.workspace_id || 'ws-default';
  const stmt = db.prepare(
    `INSERT INTO conversations (
      id, projectId, title, createdAt, user_id, updated_at, workspace_id, active_component_id, component_revision
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run(
    id,
    projectId,
    title,
    createdAt,
    userId,
    createdAt,
    workspaceId,
    options?.activeComponentId || null,
    options?.componentRevision || null
  );
  return {
    id,
    projectId,
    title,
    createdAt,
    userId,
    workspaceId,
    activeComponentId: options?.activeComponentId || null,
    componentRevision: options?.componentRevision || null,
  };
}

export function updateConversationContext(
  conversationId: string,
  patch: {
    activeComponentId?: string | null;
    componentRevision?: string | null;
    lastAgentExecutionId?: string | null;
    contextSummary?: string | null;
  }
) {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE conversations SET
       active_component_id = COALESCE(?, active_component_id),
       component_revision = COALESCE(?, component_revision),
       last_agent_execution_id = COALESCE(?, last_agent_execution_id),
       context_summary = COALESCE(?, context_summary),
       updated_at = ?
     WHERE id = ?;`
  ).run(
    patch.activeComponentId ?? null,
    patch.componentRevision ?? null,
    patch.lastAgentExecutionId ?? null,
    patch.contextSummary ?? null,
    now,
    conversationId
  );
}

export function getMessagesByConversationId(conversationId: string) {
  const stmt = db.prepare('SELECT * FROM messages WHERE conversationId = ? ORDER BY timestamp ASC');
  const rows = stmt.all(conversationId) as any[];
  return rows.map(mapMessageFromDb);
}

export function addMessage(conversationId: string, message: any) {
  const stmt = db.prepare(`
    INSERT INTO messages (
      id, conversationId, role, content, timestamp, type, structuredData, actions,
      reasoningChain, saved, engineeringResult, operation_state, tool_execution_logs, requirements, proposed_change,
      prose_verification
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    message.id,
    conversationId,
    message.role,
    message.content,
    message.timestamp,
    message.type || null,
    message.structuredData ? JSON.stringify(message.structuredData) : null,
    message.actions ? JSON.stringify(message.actions) : null,
    message.reasoningChain ? JSON.stringify(message.reasoningChain) : null,
    message.saved ? 1 : 0,
    message.engineeringResult ? JSON.stringify(message.engineeringResult) : null,
    message.operationState || null,
    message.toolExecutionLogs ? JSON.stringify(message.toolExecutionLogs) : null,
    message.requirements ? JSON.stringify(message.requirements) : null,
    message.proposedChange ? JSON.stringify(message.proposedChange) : null,
    message.proseVerification ? JSON.stringify(message.proseVerification) : null
  );
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?;').run(new Date().toISOString(), conversationId);
  return message;
}

function mapMessageFromDb(row: any) {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    timestamp: row.timestamp,
    ...(row.type ? { type: row.type } : {}),
    ...(row.structuredData ? { structuredData: JSON.parse(row.structuredData) } : {}),
    ...(row.actions ? { actions: JSON.parse(row.actions) } : {}),
    ...(row.reasoningChain ? { reasoningChain: JSON.parse(row.reasoningChain) } : {}),
    ...(row.saved ? { saved: true } : {}),
    ...(row.engineeringResult ? { engineeringResult: JSON.parse(row.engineeringResult) } : {}),
    ...(row.operation_state ? { operationState: row.operation_state } : {}),
    ...(row.tool_execution_logs ? { toolExecutionLogs: JSON.parse(row.tool_execution_logs) } : {}),
    ...(row.requirements ? { requirements: JSON.parse(row.requirements) } : {}),
    ...(row.proposed_change ? { proposedChange: JSON.parse(row.proposed_change) } : {}),
    ...(row.prose_verification ? { proseVerification: JSON.parse(row.prose_verification) } : {}),
  };
}
