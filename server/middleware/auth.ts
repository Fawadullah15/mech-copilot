import { Request, Response, NextFunction } from 'express';
import { getDb } from '../db/client.js';
import { isPostgresEnabled } from '../db/pgClient.js';
import {
  authenticateBearerToken,
  AuthUser,
  checkProjectPermission,
  UserRole,
} from '../services/authService.js';
import {
  authenticateBearerTokenPg,
  checkProjectPermissionPg,
} from '../services/authPgService.js';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      authToken?: string;
    }
  }
}

export function extractRequestToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    for (const part of cookieHeader.split(';')) {
      const [k, v] = part.trim().split('=');
      if (k === 'mech_session' && v) {
        return decodeURIComponent(v);
      }
    }
  }
  return null;
}

/**
 * Resolves the authenticated principal for every API request:
 * - If a session token is provided (Bearer header or httpOnly cookie),
 *   strictly verifies it against user_sessions (401 if invalid/expired).
 * - If no token is provided, the request proceeds unauthenticated and
 *   requireAuth / authorizeProjectAccess reject it with 401.
 * Auth mode is always enforced; there is no implicit default owner.
 */
export async function resolveAuthContext(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = extractRequestToken(req);
    if (token) {
      const verifiedUser = isPostgresEnabled()
        ? await authenticateBearerTokenPg(token)
        : authenticateBearerToken(token);
      if (!verifiedUser) {
        res.status(401).json({ error: 'Invalid or expired authentication session token' });
        return;
      }
      req.authUser = verifiedUser;
      req.authToken = token;
      next();
      return;
    }

    req.authUser = undefined;
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = extractRequestToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const verifiedUser = isPostgresEnabled()
      ? await authenticateBearerTokenPg(token)
      : authenticateBearerToken(token);
    if (!verifiedUser) {
      res.status(401).json({ error: 'Invalid or expired authentication session token' });
      return;
    }
    req.authUser = verifiedUser;
    req.authToken = token;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRole(allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!allowedRoles.includes(user.role)) {
      res.status(403).json({
        error: `Forbidden: requires role [${allowedRoles.join(', ')}] (current role: ${user.role})`,
      });
      return;
    }
    next();
  };
}

export function authorizeProjectAccess(requiredAccess: 'read' | 'write' | 'admin', includeDeleted = false) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const projectId = String(req.params.id || '');
      const user = req.authUser;
      if (!user) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      const result = isPostgresEnabled()
        ? await checkProjectPermissionPg(user, projectId, requiredAccess, includeDeleted)
        : checkProjectPermission(user, projectId, requiredAccess, getDb(), includeDeleted);
      if (!result.allowed) {
        res.status(result.status).json({ error: result.reason });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
