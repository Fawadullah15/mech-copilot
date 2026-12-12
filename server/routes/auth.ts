import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getDb } from '../db/client.js';
import { isPostgresEnabled } from '../db/pgClient.js';
import { authenticateBearerToken, getAuthMode, isInitialSetupRequired, listWorkspaceMembers, loginWithPassword, performFirstRunSetup, registerUser, revokeSessionToken } from '../services/authService.js';
import {
  authenticateBearerTokenPg,
  isInitialSetupRequiredPg,
  listWorkspaceMembersPg,
  loginWithPasswordPg,
  performFirstRunSetupPg,
  registerUserPg,
  revokeSessionTokenPg,
} from '../services/authPgService.js';
import { extractRequestToken, requireAuth, requireRole, resolveAuthContext } from '../middleware/auth.js';
import { recordAuditEvent } from '../services/auditService.js';

export const authRouter = Router();

const setupSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
  jobTitle: z.string().trim().max(120).optional(),
  workspaceName: z.string().trim().max(120).optional(),
});

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
  role: z.enum(['owner', 'administrator', 'engineer', 'viewer']).optional(),
  workspaceId: z.string().min(1).max(120).optional(),
  createOwnWorkspace: z.boolean().optional(),
  jobTitle: z.string().trim().max(120).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

authRouter.get('/setup-status', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const setupRequired = isPostgresEnabled()
      ? await isInitialSetupRequiredPg()
      : isInitialSetupRequired();
    res.json({
      setupRequired,
      authMode: getAuthMode(),
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/setup', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const setupNeeded = isPostgresEnabled()
      ? await isInitialSetupRequiredPg()
      : isInitialSetupRequired();
    if (!setupNeeded) {
      return res.status(403).json({ error: 'Initial administrator setup has already been completed' });
    }
    const parsed = setupSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid setup fields', details: parsed.error.format() });
    }
    const session = isPostgresEnabled()
      ? await performFirstRunSetupPg(parsed.data)
      : performFirstRunSetup(parsed.data);
    res.cookie('mech_session', session.token, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.status(201).json({
      ...session,
      setupRequired: false,
      authMode: getAuthMode(),
    });
  } catch (err: any) {
    const msg = err.message || 'First-run setup failed';
    if (msg.includes('already been completed') || msg.includes('already exists') || msg.includes('at least')) {
      const status = msg.includes('already been completed') ? 403 : 400;
      return res.status(status).json({ error: msg });
    }
    next(err);
  }
});

authRouter.get('/me', requireAuth, (req: Request, res: Response) => {
  res.json({
    user: req.authUser,
    authMode: getAuthMode(),
    setupRequired: false,
  });
});

authRouter.post('/register', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid registration fields', details: parsed.error.format() });
    }

    const token = extractRequestToken(req);
    if (token) {
      const verifiedUser = isPostgresEnabled()
        ? await authenticateBearerTokenPg(token)
        : authenticateBearerToken(token);
      if (verifiedUser) {
        req.authUser = verifiedUser;
        req.authToken = token;
      } else if (parsed.data.workspaceId || (parsed.data.role && parsed.data.role !== 'engineer')) {
        return res.status(401).json({ error: 'Invalid or expired authentication session token' });
      }
    }

    // First administrator must be provisioned explicitly via /api/auth/setup before self-registration
    const setupNeeded = isPostgresEnabled()
      ? await isInitialSetupRequiredPg()
      : isInitialSetupRequired();
    if (!req.authUser && setupNeeded) {
      return res.status(403).json({ error: 'Initial administrator setup is required before registering additional accounts' });
    }

    // Only owners/administrators may invite members into an existing workspace
    if (parsed.data.workspaceId) {
      const isAdminOrOwner = req.authUser && (req.authUser.role === 'owner' || req.authUser.role === 'administrator');
      const inWorkspace = req.authUser && (req.authUser.workspaceIds.includes(parsed.data.workspaceId) || req.authUser.role === 'owner');
      if (!isAdminOrOwner || !inWorkspace) {
        return res.status(403).json({ error: 'Only workspace owners or administrators can invite members into an existing workspace' });
      }
    }

    // Unauthenticated signups cannot assign privileged or read-only roles on existing workspaces
    if (parsed.data.role && parsed.data.role !== 'engineer') {
      if (!req.authUser || req.authUser.role !== 'owner') {
        return res.status(403).json({ error: 'Only an existing Owner may assign Administrator, Owner, or Viewer roles' });
      }
    }

    const normalizedInput = !req.authUser
      ? {
          ...parsed.data,
          role: 'engineer' as const,
          workspaceId: undefined,
          createOwnWorkspace: true,
        }
      : parsed.data;

    try {
      if (isPostgresEnabled()) {
        const result = await registerUserPg(normalizedInput);
        if (!req.authUser) {
          const session = await loginWithPasswordPg(parsed.data.email, parsed.data.password);
          res.cookie('mech_session', session.token, {
            httpOnly: true,
            sameSite: 'lax',
            maxAge: 7 * 24 * 60 * 60 * 1000,
          });
          return res.status(201).json({
            user: session.user,
            workspaceId: result.workspaceId,
            token: session.token,
            expiresAt: session.expiresAt,
          });
        }
        return res.status(201).json(result);
      }

      const result = registerUser(normalizedInput);
      if (!req.authUser) {
        const session = loginWithPassword(parsed.data.email, parsed.data.password);
        res.cookie('mech_session', session.token, {
          httpOnly: true,
          sameSite: 'lax',
          maxAge: 7 * 24 * 60 * 60 * 1000,
        });
        return res.status(201).json({
          user: session.user,
          workspaceId: result.workspaceId,
          token: session.token,
          expiresAt: session.expiresAt,
        });
      }
      res.status(201).json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Registration failed' });
    }
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', async (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Email and password are required' });
  }
  try {
    const session = isPostgresEnabled()
      ? await loginWithPasswordPg(parsed.data.email, parsed.data.password)
      : loginWithPassword(parsed.data.email, parsed.data.password);
    res.cookie('mech_session', session.token, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.json(session);
  } catch (err: any) {
    res.status(401).json({ error: err.message || 'Authentication failed' });
  }
});

authRouter.post('/logout', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = extractRequestToken(req);
    if (token) {
      if (isPostgresEnabled()) {
        await revokeSessionTokenPg(token);
      } else {
        revokeSessionToken(token);
      }
    }
    res.clearCookie('mech_session');
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/workspaces/:id/members', requireAuth, requireRole(['owner', 'administrator', 'engineer', 'viewer']), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const wsId = String(req.params.id || '');
    if (!req.authUser?.workspaceIds.includes(wsId) && req.authUser?.role !== 'owner') {
      return res.status(403).json({ error: 'Forbidden workspace access' });
    }
    const members = isPostgresEnabled()
      ? await listWorkspaceMembersPg(wsId)
      : listWorkspaceMembers(wsId);
    res.json({ workspaceId: wsId, members });
  } catch (err) {
    next(err);
  }
});

authRouter.patch('/mode', requireAuth, requireRole(['owner']), (req: Request, res: Response) => {
  const schema = z.object({ authMode: z.literal('enforced') });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Enforced authentication is mandatory and cannot be downgraded' });
  }

  const now = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO application_settings (key, value_json, is_sensitive, updated_by, updated_at)
       VALUES ('auth_mode', ?, 0, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at;`
    )
    .run(JSON.stringify(parsed.data.authMode), req.authUser?.id || 'system', now);

  recordAuditEvent({
    userId: req.authUser?.id,
    actionType: 'auth_mode_changed',
    entityType: 'application_settings',
    entityId: 'auth_mode',
    actionSummary: `Authentication policy confirmed as ${parsed.data.authMode}`,
  });

  res.json({ authMode: parsed.data.authMode });
});
