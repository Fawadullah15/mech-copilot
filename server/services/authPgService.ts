import crypto from 'node:crypto';
import type { PoolClient } from '@neondatabase/serverless';
import { pgExecute, pgQuery, pgQueryOne, pgWithTransaction } from '../db/pgClient.js';
import { sha256Hex } from './cryptoService.js';
import { AuthUser, hashPassword, UserRole, verifyPassword } from './authService.js';

async function loadUserWorkspaceIdsPg(userId: string, client?: PoolClient): Promise<string[]> {
  const rows = client
    ? (await client.query<{ workspace_id: string }>('SELECT workspace_id FROM workspace_members WHERE user_id = $1;', [userId])).rows
    : await pgQuery<{ workspace_id: string }>('SELECT workspace_id FROM workspace_members WHERE user_id = $1;', [userId]);
  return rows.map((r) => r.workspace_id);
}

export async function getUserByIdPg(userId: string, client?: PoolClient): Promise<AuthUser | null> {
  const row = client
    ? (await client.query('SELECT * FROM users WHERE id = $1;', [userId])).rows[0]
    : await pgQueryOne('SELECT * FROM users WHERE id = $1;', [userId]);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role as UserRole,
    status: row.status,
    jobTitle: row.job_title || 'Mechanical Engineer',
    avatarInitials: row.avatar_initials || row.name.slice(0, 2).toUpperCase(),
    workspaceIds: await loadUserWorkspaceIdsPg(row.id, client),
  };
}

export async function isInitialSetupRequiredPg(client?: PoolClient): Promise<boolean> {
  const row = client
    ? (
        await client.query<{ c: string }>(
          "SELECT COUNT(*)::text AS c FROM users WHERE password_hash IS NOT NULL AND TRIM(password_hash) <> '' AND status = 'active';"
        )
      ).rows[0]
    : await pgQueryOne<{ c: string }>(
        "SELECT COUNT(*)::text AS c FROM users WHERE password_hash IS NOT NULL AND TRIM(password_hash) <> '' AND status = 'active';"
      );
  return Number(row?.c || 0) === 0;
}

async function createUserSessionPg(
  userId: string,
  client: PoolClient
): Promise<{ token: string; expiresAt: string }> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  await client.query(
    `INSERT INTO user_sessions (id, user_id, token_hash, expires_at, created_at, last_used_at)
     VALUES ($1, $2, $3, $4, $5, $6);`,
    [`sess-${crypto.randomUUID()}`, userId, tokenHash, expiresAt, now, now]
  );

  await client.query('UPDATE users SET last_login_at = $1, updated_at = $2 WHERE id = $3;', [now, now, userId]);

  return { token: rawToken, expiresAt };
}

async function recordAuditEventPg(
  input: {
    userId?: string | null;
    projectId?: string | null;
    actionType: string;
    entityType: string;
    entityId?: string | null;
    actionSummary: string;
    metadata?: Record<string, unknown>;
  },
  client?: PoolClient
): Promise<void> {
  const id = `aud-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const sql = `INSERT INTO audit_logs (id, user_id, project_id, action_type, entity_type, entity_id, action_summary, metadata_json, timestamp, source)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'api');`;
  const params = [
    id,
    input.userId ?? null,
    input.projectId ?? null,
    input.actionType,
    input.entityType,
    input.entityId ?? null,
    input.actionSummary,
    JSON.stringify(input.metadata || {}),
    now,
  ];
  if (client) {
    await client.query(sql, params);
  } else {
    await pgExecute(sql, params);
  }
}

export async function performFirstRunSetupPg(input: {
  name: string;
  email: string;
  password: string;
  jobTitle?: string;
  workspaceName?: string;
}): Promise<{ token: string; expiresAt: string; user: AuthUser; workspaceId: string }> {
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

  const targetWorkspaceId = 'ws-default';

  return pgWithTransaction(async (client) => {
    const setupNeeded = await isInitialSetupRequiredPg(client);
    if (!setupNeeded) {
      throw new Error('Initial administrator setup has already been completed');
    }

    const existingEmail = (
      await client.query('SELECT id FROM users WHERE LOWER(email) = $1;', [email])
    ).rows[0];
    if (existingEmail) {
      throw new Error('An account with this email already exists');
    }

    await client.query(
      `INSERT INTO users (id, name, email, password_hash, role, status, job_title, avatar_initials, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'owner', 'active', $5, $6, $7, $8);`,
      [userId, name, email, passwordHash, input.jobTitle?.trim() || 'Lead Manufacturing Administrator', initials, now, now]
    );

    const existingWs = (
      await client.query('SELECT id FROM workspaces WHERE id = $1;', [targetWorkspaceId])
    ).rows[0];

    if (existingWs) {
      await client.query(
        'UPDATE workspaces SET owner_id = $1, name = COALESCE($2, name), updated_at = $3 WHERE id = $4;',
        [userId, input.workspaceName?.trim() || null, now, targetWorkspaceId]
      );
    } else {
      await client.query(
        'INSERT INTO workspaces (id, name, owner_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5);',
        [targetWorkspaceId, input.workspaceName?.trim() || 'Quantum MechAI Engineering Workspace', userId, now, now]
      );
    }

    await client.query(
      `INSERT INTO workspace_members (id, workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, $3, 'owner', $4)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = 'owner', joined_at = EXCLUDED.joined_at;`,
      [`wm-${crypto.randomUUID()}`, targetWorkspaceId, userId, now]
    );

    await client.query(
      `INSERT INTO user_preferences (user_id, theme, unit_system, numerical_precision, show_datum_grid, show_3d_dimensions, default_fit, updated_at)
       VALUES ($1, 'light', 'SI', 2, 1, 1, 'H7/h6', $2)
       ON CONFLICT (user_id) DO NOTHING;`,
      [userId, now]
    );

    await client.query(
      `INSERT INTO application_settings (key, value_json, is_sensitive, updated_by, updated_at)
       VALUES ('auth_mode', '"enforced"', 0, $1, $2)
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;`,
      [userId, now]
    );

    const sessionResult = await createUserSessionPg(userId, client);

    await recordAuditEventPg(
      {
        userId,
        actionType: 'first_run_setup_completed',
        entityType: 'user',
        entityId: userId,
        actionSummary: `Completed first-run administrator setup for ${email}`,
        metadata: { workspaceId: targetWorkspaceId },
      },
      client
    );

    const user = await getUserByIdPg(userId, client);
    return {
      token: sessionResult.token,
      expiresAt: sessionResult.expiresAt,
      user: user!,
      workspaceId: targetWorkspaceId,
    };
  });
}

export async function registerUserPg(input: {
  name: string;
  email: string;
  password: string;
  role?: UserRole;
  workspaceId?: string;
  createOwnWorkspace?: boolean;
  jobTitle?: string;
}): Promise<{ user: AuthUser; workspaceId: string }> {
  const email = input.email.trim().toLowerCase();
  const existing = await pgQueryOne('SELECT id FROM users WHERE LOWER(email) = $1;', [email]);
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
  const initials =
    input.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || '')
      .join('') || 'ME';

  let workspaceId = input.workspaceId || 'ws-default';

  return pgWithTransaction(async (client) => {
    await client.query(
      `INSERT INTO users (id, name, email, password_hash, role, status, job_title, avatar_initials, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8, $9);`,
      [userId, input.name.trim(), email, passwordHash, role, input.jobTitle || 'Mechanical Engineer', initials, now, now]
    );

    if (input.createOwnWorkspace || !input.workspaceId) {
      workspaceId = `ws-${crypto.randomUUID().slice(0, 12)}`;
      await client.query(
        'INSERT INTO workspaces (id, name, owner_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5);',
        [workspaceId, `${input.name.trim()} Workspace`, userId, now, now]
      );
      await client.query(
        'INSERT INTO workspace_members (id, workspace_id, user_id, role, joined_at) VALUES ($1, $2, $3, $4, $5);',
        [`wm-${crypto.randomUUID()}`, workspaceId, userId, role === 'viewer' ? 'viewer' : 'owner', now]
      );
    } else {
      const targetWs = (
        await client.query('SELECT id FROM workspaces WHERE id = $1 LIMIT 1;', [workspaceId])
      ).rows[0];
      if (!targetWs) {
        throw new Error('Target workspace not found');
      }
      await client.query(
        'INSERT INTO workspace_members (id, workspace_id, user_id, role, joined_at) VALUES ($1, $2, $3, $4, $5);',
        [`wm-${crypto.randomUUID()}`, workspaceId, userId, role, now]
      );
    }

    await client.query(
      `INSERT INTO user_preferences (user_id, theme, unit_system, numerical_precision, show_datum_grid, show_3d_dimensions, default_fit, updated_at)
       VALUES ($1, 'light', 'SI', 2, 1, 1, 'H7/h6', $2)
       ON CONFLICT (user_id) DO NOTHING;`,
      [userId, now]
    );

    await recordAuditEventPg(
      {
        userId,
        actionType: 'user_registered',
        entityType: 'user',
        entityId: userId,
        actionSummary: `Registered user account ${email} (${role})`,
      },
      client
    );

    const user = await getUserByIdPg(userId, client);
    return { user: user!, workspaceId };
  });
}

export async function loginWithPasswordPg(
  emailRaw: string,
  password: string
): Promise<{ token: string; expiresAt: string; user: AuthUser }> {
  const email = emailRaw.trim().toLowerCase();
  const row = await pgQueryOne('SELECT * FROM users WHERE LOWER(email) = $1;', [email]);
  if (!row || !row.password_hash || !verifyPassword(password, row.password_hash)) {
    throw new Error('Invalid email or password');
  }
  if (row.status !== 'active') {
    throw new Error('User account is suspended or inactive');
  }

  return pgWithTransaction(async (client) => {
    const { token: rawToken, expiresAt } = await createUserSessionPg(row.id, client);
    await recordAuditEventPg(
      {
        userId: row.id,
        actionType: 'user_login',
        entityType: 'user',
        entityId: row.id,
        actionSummary: `Authenticated session started for ${email}`,
      },
      client
    );
    const user = await getUserByIdPg(row.id, client);
    return {
      token: rawToken,
      expiresAt,
      user: user!,
    };
  });
}

export async function authenticateBearerTokenPg(rawToken: string): Promise<AuthUser | null> {
  if (!rawToken || rawToken.trim().length < 16) return null;
  const tokenHash = sha256Hex(rawToken.trim());
  const session = await pgQueryOne<{ id: string; user_id: string; expires_at: string }>(
    'SELECT id, user_id, expires_at FROM user_sessions WHERE token_hash = $1 LIMIT 1;',
    [tokenHash]
  );

  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    await pgExecute('DELETE FROM user_sessions WHERE id = $1;', [session.id]);
    return null;
  }

  const user = await getUserByIdPg(session.user_id);
  if (!user || user.status !== 'active') return null;

  await pgExecute('UPDATE user_sessions SET last_used_at = $1 WHERE id = $2;', [
    new Date().toISOString(),
    session.id,
  ]);

  return user;
}

export async function revokeSessionTokenPg(rawToken: string): Promise<void> {
  if (!rawToken) return;
  const tokenHash = sha256Hex(rawToken.trim());
  await pgExecute('DELETE FROM user_sessions WHERE token_hash = $1;', [tokenHash]);
}

export async function checkProjectPermissionPg(
  user: AuthUser,
  projectId: string,
  requiredAccess: 'read' | 'write' | 'admin',
  includeDeleted = false
): Promise<{ allowed: boolean; status: number; reason?: string; projectRow?: any }> {
  const sql = includeDeleted
    ? 'SELECT * FROM projects WHERE id = $1 LIMIT 1;'
    : 'SELECT * FROM projects WHERE id = $1 AND deleted_at IS NULL LIMIT 1;';
  const projectRow = await pgQueryOne(sql, [projectId]);

  if (!projectRow) {
    return { allowed: false, status: 404, reason: 'Project not found' };
  }

  const wsId = projectRow.workspace_id || 'ws-default';
  const isOwner = projectRow.owner_id === user.id;

  const memberRow = await pgQueryOne<{ role: UserRole }>(
    'SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 LIMIT 1;',
    [wsId, user.id]
  );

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

export async function listWorkspaceMembersPg(workspaceId: string): Promise<any[]> {
  return pgQuery(
    `SELECT u.id, u.name, u.email, u.status, u.job_title, u.avatar_initials, wm.role, wm.joined_at, wm.workspace_id
     FROM workspace_members wm
     JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = $1
     ORDER BY wm.joined_at ASC;`,
    [workspaceId]
  );
}
