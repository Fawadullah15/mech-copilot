import { Router, Request, Response } from 'express';
import { getAuditLogs } from '../services/auditService.js';
import { checkProjectPermission } from '../services/authService.js';

export const auditLogsRouter = Router();

auditLogsRouter.get('/', (req: Request, res: Response) => {
  const user = req.authUser!;
  const projectId = typeof req.query.projectId === 'string' && req.query.projectId.trim() ? req.query.projectId.trim() : undefined;
  const actionType = typeof req.query.actionType === 'string' && req.query.actionType.trim() ? req.query.actionType.trim() : undefined;
  const requestedLimit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const offset = Math.max(0, Number(req.query.offset) || 0);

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
});
