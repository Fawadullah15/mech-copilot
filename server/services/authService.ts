import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { sha256Hex } from './cryptoService.js';
import { recordAuditEvent } from './auditService.js';

export type UserRole = 'owner' | 'administrator' | 'engineer' | 'viewer';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: string;
  jobTitle: string;
  avatarInitials: string;
  workspaceIds: string[];
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

function loadUserWorkspaceIds(userId: string, database: DatabaseSync): string[] {
  const rows = database
    .prepare('SELECT workspace_id FROM workspace_members WHERE user_id = ?;')
    .all(userId) as { workspace_id: string }[];
  return rows.map((r) => r.workspace_id);
}

export function getUserById(userId: string, database: DatabaseSync = getDb()): AuthUser | null {
  const row = database.prepare('SELECT * FROM users WHERE id = ?;').get(userId) as any;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role as UserRole,
    status: row.status,
    jobTitle: row.job_title || 'Mechanical Engineer',
    avatarInitials: row.avatar_initials || row.name.slice(0, 2).toUpperCase(),
    workspaceIds: loadUserWorkspaceIds(row.id, database),
  };
}

export function getAuthMode(_database: DatabaseSync = getDb()): 'enforced' {
  return 'enforced';
}

export function isInitialSetupRequired(database: DatabaseSync = getDb()): boolean {
  const row = database
    .prepare(
      "SELECT COUNT(*) as c FROM users WHERE password_hash IS NOT NULL AND TRIM(password_hash) <> '' AND status = 'active';"
    )
    .get() as { c: number } | undefined;
  return Number(row?.c || 0) === 0;
}

function createUserSession(userId: string, database: DatabaseSync): { token: string; expiresAt: string } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  database
    .prepare(
      `INSERT INTO user_sessions (id, user_id, token_hash, expires_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?);`
    )
    .run(`sess-${crypto.randomUUID()}`, userId, tokenHash, expiresAt, now, now);

  database.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?;').run(now, now, userId);

  return { token: rawToken, expiresAt };
}

export function performFirstRunSetup(
  input: {
    name: string;
    email: string;
    password: string;
    jobTitle?: string;
    workspaceName?: string;
  },
  database: DatabaseSync = getDb()
): { token: string; expiresAt: string; user: AuthUser; workspaceId: string } {
  const name = input.name?.trim();
  const email = input.email?.trim().toLowerCase();
  if (!name || name.length < 2) {
    throw new Error('Administrator name must be at least 2 characters');
  }
  if (!email || !email.includes('@')) {
    throw new Error('Valid administrator email is required');
  }
  if (!input.password || input.password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }

  const now = new Date().toISOString();
  const userId = `user-${crypto.randomUUID()}`;
  const passwordHash = hashPassword(input.password);
  const initials =
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('') || 'AD';

  let sessionResult: { token: string; expiresAt: string } = { token: '', expiresAt: '' };
  const targetWorkspaceId = 'ws-default';

  runInTransaction(database, () => {
    if (!isInitialSetupRequired(database)) {
      throw new Error('Initial administrator setup has already been completed');
    }

    const existingEmail = database
      .prepare('SELECT id FROM users WHERE LOWER(email) = ?;')
      .get(email) as { id: string } | undefined;
    if (existingEmail) {
      throw new Error('An account with this email already exists');
    }

    database
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role, status, job_title, avatar_initials, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'owner', 'active', ?, ?, ?, ?);`
      )
      .run(userId, name, email, passwordHash, input.jobTitle?.trim() || 'Lead Manufacturing Administrator', initials, now, now);

    const existingWs = database.prepare('SELECT id FROM workspaces WHERE id = ?;').get(targetWorkspaceId);
    if (existingWs) {
      database
        .prepare('UPDATE workspaces SET owner_id = ?, name = COALESCE(?, name), updated_at = ? WHERE id = ?;')
        .run(userId, input.workspaceName?.trim() || null, now, targetWorkspaceId);
    } else {
      database
        .prepare('INSERT INTO workspaces (id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?);')
        .run(targetWorkspaceId, input.workspaceName?.trim() || 'Quantum MechAI Engineering Workspace', userId, now, now);
    }

    database
      .prepare(
        `INSERT OR REPLACE INTO workspace_members (id, workspace_id, user_id, role, joined_at)
         VALUES (?, ?, ?, 'owner', ?);`
      )
      .run(`wm-${crypto.randomUUID()}`, targetWorkspaceId, userId, now);

    // Transfer any legacy workstation records to the newly provisioned workspace owner and disable fallback account
    database.prepare("UPDATE projects SET owner_id = ? WHERE owner_id = 'user-default-owner' OR owner_id IS NULL;").run(userId);
    database.prepare("UPDATE files SET uploaded_by = ? WHERE uploaded_by = 'user-default-owner';").run(userId);
    database.prepare("UPDATE reports SET generated_by = ? WHERE generated_by = 'user-default-owner';").run(userId);
    database.prepare("UPDATE conversations SET user_id = ? WHERE user_id = 'user-default-owner';").run(userId);
    database.prepare("DELETE FROM workspace_members WHERE user_id = 'user-default-owner';").run();
    database.prepare("UPDATE users SET status = 'inactive', password_hash = NULL, updated_at = ? WHERE id = 'user-default-owner';").run(now);

    database
      .prepare(
        `INSERT OR IGNORE INTO user_preferences (user_id, theme, unit_system, numerical_precision, show_datum_grid, show_3d_dimensions, default_fit, updated_at)
         VALUES (?, 'light', 'SI', 2, 1, 1, 'H7/h6', ?);`
      )
      .run(userId, now);

    database
      .prepare(
        `INSERT INTO application_settings (key, value_json, is_sensitive, updated_by, updated_at)
         VALUES ('auth_mode', '"enforced"', 0, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at;`
      )
      .run(userId, now);

    sessionResult = createUserSession(userId, database);

    recordAuditEvent(
      {
        userId,
        actionType: 'first_run_setup_completed',
        entityType: 'user',
        entityId: userId,
        actionSummary: `Completed first-run administrator setup for ${email}`,
        metadata: { workspaceId: targetWorkspaceId },
      },
      database
    );
  });

  return {
    token: sessionResult.token,
    expiresAt: sessionResult.expiresAt,
    user: getUserById(userId, database)!,
    workspaceId: targetWorkspaceId,
  };
}

export function registerUser(
  input: {
    name: string;
    email: string;
    password: string;
    role?: UserRole;
    workspaceId?: string;
    createOwnWorkspace?: boolean;
    jobTitle?: string;
  },
  database: DatabaseSync = getDb()
): { user: AuthUser; workspaceId: string } {
  const email = input.email.trim().toLowerCase();
  const existing = database.prepare('SELECT id FROM users WHERE LOWER(email) = ?;').get(email);
  if (existing) {
    throw new Error('An account with this email already exists');
  }
  if (!input.password || input.password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }

  const now = new Date().toISOString();
  const userId = `user-${crypto.randomUUID()}`;
  const role: UserRole = input.role || 'engineer';
  const passwordHash = hashPassword(input.password);
  const initials = input.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || 'ME';

  let workspaceId = input.workspaceId || 'ws-default';

  runInTransaction(database, () => {
    database
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, role, status, job_title, avatar_initials, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?);`
      )
      .run(userId, input.name.trim(), email, passwordHash, role, input.jobTitle || 'Mechanical Engineer', initials, now, now);

    if (input.createOwnWorkspace || !input.workspaceId) {
      workspaceId = `ws-${crypto.randomUUID().slice(0, 12)}`;
      database
        .prepare('INSERT INTO workspaces (id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?);')
        .run(workspaceId, `${input.name.trim()} Workspace`, userId, now, now);
      database
        .prepare('INSERT INTO workspace_members (id, workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?, ?);')
        .run(`wm-${crypto.randomUUID()}`, workspaceId, userId, role === 'viewer' ? 'viewer' : 'owner', now);
    } else {
      const targetWs = database.prepare('SELECT id FROM workspaces WHERE id = ? LIMIT 1;').get(workspaceId);
      if (!targetWs) {
        throw new Error('Target workspace not found');
      }
      database
        .prepare('INSERT INTO workspace_members (id, workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?, ?);')
        .run(`wm-${crypto.randomUUID()}`, workspaceId, userId, role, now);
    }

    database
      .prepare(
        `INSERT OR IGNORE INTO user_preferences (user_id, theme, unit_system, numerical_precision, show_datum_grid, show_3d_dimensions, default_fit, updated_at)
         VALUES (?, 'light', 'SI', 2, 1, 1, 'H7/h6', ?);`
      )
      .run(userId, now);

    recordAuditEvent(
      {
        userId,
        actionType: 'user_registered',
        entityType: 'user',
        entityId: userId,
        actionSummary: `Registered user account ${email} (${role})`,
      },
      database
    );
  });

  return { user: getUserById(userId, database)!, workspaceId };
}

export function loginWithPassword(
  emailRaw: string,
  password: string,
  database: DatabaseSync = getDb()
): { token: string; expiresAt: string; user: AuthUser } {
  const email = emailRaw.trim().toLowerCase();
  const row = database.prepare('SELECT * FROM users WHERE LOWER(email) = ?;').get(email) as any;
  if (!row || !row.password_hash || !verifyPassword(password, row.password_hash)) {
    throw new Error('Invalid email or password');
  }
  if (row.status !== 'active') {
    throw new Error('User account is suspended or inactive');
  }

  const { token: rawToken, expiresAt } = createUserSession(row.id, database);

  recordAuditEvent(
    {
      userId: row.id,
      actionType: 'user_login',
      entityType: 'user',
      entityId: row.id,
      actionSummary: `Authenticated session started for ${email}`,
    },
    database
  );

  return {
    token: rawToken,
    expiresAt,
    user: getUserById(row.id, database)!,
  };
}

export function authenticateBearerToken(rawToken: string, database: DatabaseSync = getDb()): AuthUser | null {
  if (!rawToken || rawToken.trim().length < 16) return null;
  const tokenHash = sha256Hex(rawToken.trim());
  const session = database
    .prepare('SELECT id, user_id, expires_at FROM user_sessions WHERE token_hash = ? LIMIT 1;')
    .get(tokenHash) as any;

  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    database.prepare('DELETE FROM user_sessions WHERE id = ?;').run(session.id);
    return null;
  }

  const user = getUserById(session.user_id, database);
  if (!user || user.status !== 'active') return null;

  database
    .prepare('UPDATE user_sessions SET last_used_at = ? WHERE id = ?;')
    .run(new Date().toISOString(), session.id);

  return user;
}

export function revokeSessionToken(rawToken: string, database: DatabaseSync = getDb()): void {
  if (!rawToken) return;
  const tokenHash = sha256Hex(rawToken.trim());
  database.prepare('DELETE FROM user_sessions WHERE token_hash = ?;').run(tokenHash);
}

/**
 * Enforces project-level ownership, workspace membership, and RBAC permission boundaries.
 */
export function checkProjectPermission(
  user: AuthUser,
  projectId: string,
  requiredAccess: 'read' | 'write' | 'admin',
  database: DatabaseSync = getDb(),
  includeDeleted = false
): { allowed: boolean; status: number; reason?: string; projectRow?: any } {
  const sql = includeDeleted
    ? 'SELECT * FROM projects WHERE id = ? LIMIT 1;'
    : 'SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL LIMIT 1;';
  const projectRow = database.prepare(sql).get(projectId) as any;

  if (!projectRow) {
    return { allowed: false, status: 404, reason: 'Project not found' };
  }

  const wsId = projectRow.workspace_id || 'ws-default';
  const isOwner = projectRow.owner_id === user.id;

  const memberRow = database
    .prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1;')
    .get(wsId, user.id) as { role: UserRole } | undefined;

  if (!isOwner && !memberRow) {
    return { allowed: false, status: 403, reason: 'Access denied: project belongs to another user or workspace' };
  }

  const effectiveRole: UserRole =
    user.role === 'viewer'
      ? 'viewer'
      : memberRow?.role || (isOwner ? 'owner' : user.role);

  if (requiredAccess === 'read') {
    return { allowed: true, status: 200, projectRow };
  }
  if (requiredAccess === 'write') {
    if (effectiveRole === 'viewer') {
      return { allowed: false, status: 403, reason: 'Viewers have read-only access and cannot modify projects' };
    }
    return { allowed: true, status: 200, projectRow };
  }
  if (requiredAccess === 'admin') {
    if (effectiveRole !== 'owner' && effectiveRole !== 'administrator') {
      return { allowed: false, status: 403, reason: 'Administrative or Owner permission required for this operation' };
    }
    return { allowed: true, status: 200, projectRow };
  }

  return { allowed: false, status: 403, reason: 'Forbidden' };
}

export function listWorkspaceMembers(workspaceId: string, database: DatabaseSync = getDb()): any[] {
  return database
    .prepare(
      `SELECT u.id, u.name, u.email, u.status, u.job_title, u.avatar_initials, wm.role, wm.joined_at, wm.workspace_id
       FROM workspace_members wm
       JOIN users u ON u.id = wm.user_id
       WHERE wm.workspace_id = ?
       ORDER BY wm.joined_at ASC;`
    )
    .all(workspaceId) as any[];
}
