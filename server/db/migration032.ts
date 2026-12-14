import type { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 032: Persist prose-verification outcomes on assistant messages.
 *
 * Adds `messages.prose_verification` (JSON: {status, unverifiedCount,
 * verifiedCount}) so the deterministic prose-verifier result that governed
 * a saved assistant reply remains auditable after reload, instead of
 * existing only in the transient API response. NULL means the verifier
 * did not run for that message (e.g. offline deterministic replies).
 */
export function migration032_message_prose_verification(database: DatabaseSync): void {
  addColumnIfMissing(database, 'messages', 'prose_verification', 'TEXT');
}
