import { Router, Request, Response, NextFunction } from 'express';
import { getAuditLogs } from '../services/auditService.js';
import { checkProjectPermission } from '../services/authService.js';
import { isPostgresEnabled, pgQuery } from '../db/pgClient.js';
import { checkProjectPermissionPg } from '../services/authPgService.js';

export const auditLogsRouter = Router();

auditLogsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = req.authUser!;
    const projectId = typeof req.query.projectId === 'string' && req.query.projectId.trim() ? req.query.projectId.trim() : undefined;
    const actionType = typeof req.query.actionType === 'string' && req.query.actionType.trim() ? req.query.actionType.trim() : undefined;
    const requestedLimit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    if (isPostgresEnabled()) {
      const conditions: string[] = [];
      const params: unknown[] = [];
      if (projectId) {
        const access = await checkProjectPermissionPg(user, projectId, 'read');
        if (!access.allowed) {
          return res.status(access.status).json({ error: access.reason });
        }
        params.push(projectId);
        conditions.push(`project_id = $${params.length}`);
      }
      if (actionType) {
        params.push(actionType);
        conditions.push(`action_type = $${params.length}`);
      }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = await pgQuery(
        `SELECT id, user_id, project_id, action_type, entity_type, entity_id, action_summary, metadata_json, timestamp, source
         FROM audit_logs ${where}
         ORDER BY timestamp DESC
         LIMIT 200;`,
        params
      );
      const mapped = rows.map((r: any) => ({
        id: r.id,
        userId: r.user_id,
        projectId: r.project_id,
        actionType: r.action_type,
        entityType: r.entity_type,
        entityId: r.entity_id,
        actionSummary: r.action_summary,
        metadata: (() => { try { return JSON.parse(r.metadata_json || '{}'); } catch { return {}; } })(),
        timestamp: r.timestamp,
        source: r.source,
      }));
      if (projectId) {
        return res.json({ items: mapped.slice(offset, offset + requestedLimit), total: mapped.length });
      }
      const permitted: any[] = [];
      for (const item of mapped) {
        if (!item.projectId) {
          if (item.userId === user.id || user.role === 'owner' || user.role === 'administrator') {
            permitted.push(item);
          }
        } else if ((await checkProjectPermissionPg(user, item.projectId, 'read')).allowed) {
          permitted.push(item);
        }
      }
      return res.json({ items: permitted.slice(offset, offset + requestedLimit), total: permitted.length });
    }

    if (projectId) {
      const access = checkProjectPermission(user, projectId, 'read');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      const result = getAuditLogs({ projectId, actionType, limit: requestedLimit, offset });
      return res.json(result);
    }

    // Fetch recent batch and filter strictly to events on permitted projects or owned non-project events
    const rawBatch = getAuditLogs({ actionType, limit: 200, offset: 0 });
    const permitted = rawBatch.items.filter((item) => {
      if (!item.projectId) {
        return item.userId === user.id || user.role === 'owner' || user.role === 'administrator';
      }
      return checkProjectPermission(user, item.projectId, 'read').allowed;
    });

    res.json({
      items: permitted.slice(offset, offset + requestedLimit),
      total: permitted.length,
    });
  } catch (err) {
    next(err);
  }
});
