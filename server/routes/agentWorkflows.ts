import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { checkProjectPermission } from '../services/authService.js';
import { agenticWorkflowOrchestrator, WorkflowType } from '../services/agenticWorkflowOrchestrator.js';
import { agentPlannerService } from '../services/agentPlannerService.js';
import { EngineeringToolRegistry } from '../services/agenticToolRegistry.js';
import { isPostgresEnabled } from '../db/pgClient.js';
import { checkProjectPermissionPg } from '../services/authPgService.js';
import {
  cancelWorkflowPg,
  createWorkflowPg,
  decideApprovalPg,
  executeWorkflowPg,
  getWorkflowByIdPg,
  listWorkflowEventsPg,
  listWorkflowsByProjectPg,
  loadPgPlannerContext,
  resumeWorkflowPg,
} from '../services/pgWorkflowService.js';

export const agentWorkflowRouter = Router();

agentWorkflowRouter.use(requireAuth);

// GET /api/agent/tools - List all registered engineering tools
agentWorkflowRouter.get('/tools', (_req: Request, res: Response) => {
  const tools = EngineeringToolRegistry.listAll().map((t) => ({
    name: t.name,
    category: t.category,
    description: t.description,
    governanceTier: t.governanceTier,
    requiresApproval: t.requiresApproval,
  }));
  res.json({ success: true, count: tools.length, tools });
});

// POST /api/agent/workflows/plan - Preview structured DAG execution plan & missing inputs
agentWorkflowRouter.post('/workflows/plan', async (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const { projectId, workflowType, objective, title, componentId, componentRevision, inputParameters } = req.body;
    if (!projectId) {
      return res.status(400).json({ error: 'Missing required field: projectId' });
    }
    if (isPostgresEnabled()) {
      const access = await checkProjectPermissionPg(actor, String(projectId), 'read');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      const preloadedContext = await loadPgPlannerContext(String(projectId));
      const plan = agentPlannerService.createStructuredPlan({
        projectId: String(projectId),
        workflowType: workflowType as WorkflowType | undefined,
        objective: objective ? String(objective) : undefined,
        title: title ? String(title) : undefined,
        componentId: componentId ? String(componentId) : undefined,
        componentRevision: componentRevision ? String(componentRevision) : undefined,
        inputParameters,
        preloadedContext,
      });
      return res.json({ success: true, plan });
    }
    const access = checkProjectPermission(actor, String(projectId), 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const plan = agentPlannerService.createStructuredPlan({
      projectId: String(projectId),
      workflowType: workflowType as WorkflowType | undefined,
      objective: objective ? String(objective) : undefined,
      title: title ? String(title) : undefined,
      componentId: componentId ? String(componentId) : undefined,
      componentRevision: componentRevision ? String(componentRevision) : undefined,
      inputParameters,
    });
    res.json({ success: true, plan });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/agent/workflows - Create a new workflow
agentWorkflowRouter.post('/workflows', async (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const {
      projectId,
      workflowType,
      objective,
      title,
      componentId,
      componentRevision,
      conversationId,
      idempotencyKey,
      inputParameters,
    } = req.body;

    if (!projectId || (!workflowType && !objective)) {
      return res.status(400).json({ error: 'Missing required fields: projectId and workflowType or objective' });
    }

    if (isPostgresEnabled()) {
      const access = await checkProjectPermissionPg(actor, String(projectId), 'write');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      const resolvedType = (workflowType || agentPlannerService.inferTemplateFromPrompt(String(objective || ''))) as WorkflowType;
      const wf = await createWorkflowPg({
        projectId: String(projectId),
        userId: actor.id,
        workflowType: resolvedType,
        objective: objective ? String(objective) : undefined,
        title,
        componentId: componentId ? String(componentId) : undefined,
        componentRevision: componentRevision ? String(componentRevision) : undefined,
        conversationId: conversationId ? String(conversationId) : undefined,
        idempotencyKey: idempotencyKey ? String(idempotencyKey) : undefined,
        inputParameters,
      });
      return res.status(201).json({ success: true, workflow: wf });
    }

    const access = checkProjectPermission(actor, String(projectId), 'write');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }

    const resolvedType = (workflowType || agentPlannerService.inferTemplateFromPrompt(String(objective || ''))) as WorkflowType;
    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: String(projectId),
      userId: actor.id,
      workflowType: resolvedType,
      objective: objective ? String(objective) : undefined,
      title,
      componentId: componentId ? String(componentId) : undefined,
      componentRevision: componentRevision ? String(componentRevision) : undefined,
      conversationId: conversationId ? String(conversationId) : undefined,
      idempotencyKey: idempotencyKey ? String(idempotencyKey) : undefined,
      inputParameters,
    });

    res.status(201).json({ success: true, workflow: wf });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/agent/workflows/project/:projectId - List project workflows
agentWorkflowRouter.get('/workflows/project/:projectId', async (req: Request, res: Response) => {
  try {
    const projectId = String(req.params.projectId);
    if (isPostgresEnabled()) {
      const access = await checkProjectPermissionPg(req.authUser!, projectId, 'read');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      const workflows = await listWorkflowsByProjectPg(projectId);
      return res.json({ success: true, workflows });
    }
    const access = checkProjectPermission(req.authUser!, projectId, 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const workflows = agenticWorkflowOrchestrator.listWorkflowsByProject(projectId);
    res.json({ success: true, workflows });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/agent/workflows/:workflowId - Get workflow details
agentWorkflowRouter.get('/workflows/:workflowId', async (req: Request, res: Response) => {
  try {
    if (isPostgresEnabled()) {
      const wf = await getWorkflowByIdPg(String(req.params.workflowId));
      if (!wf) return res.status(404).json({ error: 'Workflow not found' });
      const access = await checkProjectPermissionPg(req.authUser!, wf.projectId, 'read');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      return res.json({ success: true, workflow: wf });
    }
    const wf = agenticWorkflowOrchestrator.getWorkflowById(String(req.params.workflowId));
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    const access = checkProjectPermission(req.authUser!, wf.projectId, 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    res.json({ success: true, workflow: wf });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/agent/workflows/:workflowId/execute - Execute workflow
agentWorkflowRouter.post('/workflows/:workflowId/execute', async (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    if (isPostgresEnabled()) {
      const wf = await getWorkflowByIdPg(String(req.params.workflowId));
      if (!wf) return res.status(404).json({ error: 'Workflow not found' });
      const access = await checkProjectPermissionPg(actor, wf.projectId, 'write');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      const result = await executeWorkflowPg(wf.id, actor.id, actor.workspaceIds);
      return res.json({ success: true, workflow: result });
    }
    const wf = agenticWorkflowOrchestrator.getWorkflowById(String(req.params.workflowId));
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    const access = checkProjectPermission(actor, wf.projectId, 'write');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const result = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, actor.id, actor.workspaceIds);
    res.json({ success: true, workflow: result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/agent/workflows/:workflowId/resume - Resume an interrupted or partial workflow
agentWorkflowRouter.post('/workflows/:workflowId/resume', async (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    if (isPostgresEnabled()) {
      const wf = await getWorkflowByIdPg(String(req.params.workflowId));
      if (!wf) return res.status(404).json({ error: 'Workflow not found' });
      const access = await checkProjectPermissionPg(actor, wf.projectId, 'write');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      const result = await resumeWorkflowPg(wf.id, actor.id, actor.workspaceIds);
      return res.json({ success: true, workflow: result });
    }
    const wf = agenticWorkflowOrchestrator.getWorkflowById(String(req.params.workflowId));
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    const access = checkProjectPermission(actor, wf.projectId, 'write');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const result = await agenticWorkflowOrchestrator.resumeWorkflow(wf.id, actor.id, actor.workspaceIds);
    res.json({ success: true, workflow: result });
  } catch (err: any) {
    const msg = String(err.message || err);
    if (msg.includes('awaiting engineer approval') || msg.includes('cancelled')) {
      return res.status(409).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
});

// POST /api/agent/workflows/:workflowId/approvals/:approvalId/decide - Approve/Reject gated step
agentWorkflowRouter.post('/workflows/:workflowId/approvals/:approvalId/decide', async (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    if (isPostgresEnabled()) {
      const wf = await getWorkflowByIdPg(String(req.params.workflowId));
      if (!wf) return res.status(404).json({ error: 'Workflow not found' });
      const access = await checkProjectPermissionPg(actor, wf.projectId, 'write');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      const decision = String(req.body?.decision || '').toUpperCase();
      if (decision !== 'APPROVED' && decision !== 'REJECTED') {
        return res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
      }
      const updated = await decideApprovalPg({
        workflowId: wf.id,
        approvalId: String(req.params.approvalId),
        actorUserId: actor.id,
        actorRole: actor.role,
        decision: decision as 'APPROVED' | 'REJECTED',
        notes: req.body?.notes ? String(req.body.notes) : undefined,
        workspaceIds: actor.workspaceIds,
      });
      return res.json({ success: true, workflow: updated });
    }
    const wf = agenticWorkflowOrchestrator.getWorkflowById(String(req.params.workflowId));
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    const access = checkProjectPermission(actor, wf.projectId, 'write');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const decision = String(req.body?.decision || '').toUpperCase();
    if (decision !== 'APPROVED' && decision !== 'REJECTED') {
      return res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
    }
    const updated = await agenticWorkflowOrchestrator.decideApproval({
      workflowId: wf.id,
      approvalId: String(req.params.approvalId),
      actorUserId: actor.id,
      actorRole: actor.role,
      decision: decision as 'APPROVED' | 'REJECTED',
      notes: req.body?.notes ? String(req.body.notes) : undefined,
      workspaceIds: actor.workspaceIds,
    });
    res.json({ success: true, workflow: updated });
  } catch (err: any) {
    const msg = String(err.message || err);
    if (msg.includes('Forbidden')) return res.status(403).json({ error: msg });
    if (msg.includes('already been')) return res.status(409).json({ error: msg });
    res.status(500).json({ error: msg });
  }
});

// GET /api/agent/workflows/:workflowId/stream - Unified SSE progress event stream
agentWorkflowRouter.get('/workflows/:workflowId/stream', async (req: Request, res: Response) => {
  try {
    if (isPostgresEnabled()) {
      const wf = await getWorkflowByIdPg(String(req.params.workflowId));
      if (!wf) return res.status(404).json({ error: 'Workflow not found' });
      const access = await checkProjectPermissionPg(req.authUser!, wf.projectId, 'read');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      let lastEventId = Number(req.query.afterId || 0) || 0;
      const sendBatchPg = async () => {
        const events = await listWorkflowEventsPg(wf.id, lastEventId);
        for (const ev of events) {
          lastEventId = ev.id;
          res.write(`id: ${ev.id}\nevent: ${ev.eventType}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        const current = await getWorkflowByIdPg(wf.id);
        if (
          current &&
          ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELLED', 'WAITING_FOR_APPROVAL', 'WAITING_FOR_INPUT'].includes(current.status)
        ) {
          res.write(`event: workflow_state\ndata: ${JSON.stringify({ status: current.status, workflow: current })}\n\n`);
          return true;
        }
        return false;
      };

      if (await sendBatchPg()) {
        res.end();
        return;
      }

      const timer = setInterval(() => {
        sendBatchPg()
          .then((done) => {
            if (done) {
              clearInterval(timer);
              res.end();
            }
          })
          .catch(() => clearInterval(timer));
      }, 350);

      req.on('close', () => {
        clearInterval(timer);
      });
      return;
    }
    const wf = agenticWorkflowOrchestrator.getWorkflowById(String(req.params.workflowId));
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    const access = checkProjectPermission(req.authUser!, wf.projectId, 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let lastEventId = Number(req.query.afterId || 0) || 0;
    const sendBatch = () => {
      const events = agenticWorkflowOrchestrator.listEvents(wf.id, lastEventId);
      for (const ev of events) {
        lastEventId = ev.id;
        res.write(`id: ${ev.id}\nevent: ${ev.eventType}\ndata: ${JSON.stringify(ev)}\n\n`);
      }
      const current = agenticWorkflowOrchestrator.getWorkflowById(wf.id);
      if (
        current &&
        ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELLED', 'WAITING_FOR_APPROVAL', 'WAITING_FOR_INPUT'].includes(
          current.status
        )
      ) {
        res.write(`event: workflow_state\ndata: ${JSON.stringify({ status: current.status, workflow: current })}\n\n`);
        return true;
      }
      return false;
    };

    if (sendBatch()) {
      res.end();
      return;
    }

    const timer = setInterval(() => {
      try {
        if (sendBatch()) {
          clearInterval(timer);
          res.end();
        }
      } catch {
        clearInterval(timer);
      }
    }, 350);

    req.on('close', () => {
      clearInterval(timer);
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/agent/workflows/:workflowId/report - Get or download workflow report
agentWorkflowRouter.get('/workflows/:workflowId/report', async (req: Request, res: Response) => {
  try {
    if (isPostgresEnabled()) {
      const wf = await getWorkflowByIdPg(String(req.params.workflowId));
      if (!wf) return res.status(404).json({ error: 'Workflow not found' });
      const access = await checkProjectPermissionPg(req.authUser!, wf.projectId, 'read');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      if (req.query.format === 'markdown' || req.query.format === 'raw') {
        res.setHeader('Content-Type', 'text/markdown');
        return res.send(wf.reportMarkdown || '# No report generated');
      }
      return res.json({ success: true, reportMarkdown: wf.reportMarkdown });
    }
    const wf = agenticWorkflowOrchestrator.getWorkflowById(String(req.params.workflowId));
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });
    const access = checkProjectPermission(req.authUser!, wf.projectId, 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    if (req.query.format === 'markdown' || req.query.format === 'raw') {
      res.setHeader('Content-Type', 'text/markdown');
      return res.send(wf.reportMarkdown || '# No report generated');
    }
    res.json({ success: true, reportMarkdown: wf.reportMarkdown });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/agent/workflows/:workflowId/cancel - Cancel workflow
agentWorkflowRouter.post('/workflows/:workflowId/cancel', async (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    if (isPostgresEnabled()) {
      const existing = await getWorkflowByIdPg(String(req.params.workflowId));
      if (!existing) return res.status(404).json({ error: 'Workflow not found' });
      const access = await checkProjectPermissionPg(actor, existing.projectId, 'write');
      if (!access.allowed) {
        return res.status(access.status).json({ error: access.reason });
      }
      const { reason } = req.body;
      const wf = await cancelWorkflowPg(existing.id, reason);
      return res.json({ success: true, workflow: wf });
    }
    const existing = agenticWorkflowOrchestrator.getWorkflowById(String(req.params.workflowId));
    if (!existing) return res.status(404).json({ error: 'Workflow not found' });
    const access = checkProjectPermission(actor, existing.projectId, 'write');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const { reason } = req.body;
    const wf = agenticWorkflowOrchestrator.cancelWorkflow(existing.id, reason);
    res.json({ success: true, workflow: wf });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
