import type { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 033: Persist structured copilot requirements per conversation.
 *
 * Adds `agent_conversation_state.requirements_json` holding the
 * deterministic StructuredRequirements state (fields with provenance,
 * missing inputs, conflicts, questions) so requirements collection,
 * corrections and stale-result invalidation survive refresh/restart.
 */
export function migration033_conversation_requirements(database: DatabaseSync): void {
  addColumnIfMissing(database, 'agent_conversation_state', 'requirements_json', "TEXT NOT NULL DEFAULT '{}'");
}
