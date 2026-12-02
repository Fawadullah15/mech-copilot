import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { processChatRequest, getAIProviderStatus } from '../services/llm.js';
import { getProjectById } from '../services/projectService.js';
import { createConversation, getConversationById, addMessage } from '../services/conversationService.js';
import {
  approveToolExecution,
  getApprovalRequestById,
  listApprovalRequests,
  rejectToolExecution,
  ToolApprovalError,
  type GateRole,
} from '../services/toolExecutionService.js';
import { checkProjectPermission } from '../services/authService.js';

const router = Router();

// Endpoint to retrieve active AI Provider status
router.get('/status', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const force = req.query.force === 'true';
    const status = await getAIProviderStatus(force);
    res.json(status);
  } catch (err) {
    next(err);
  }
});

const chatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
});

const userMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
  timestamp: z.string(),
}).passthrough(); // allows other fields

const chatRequestSchema = z.object({
  projectId: z.string().optional(),
  conversationId: z.string().optional(),
  provider: z.enum(['gemini', 'openai', 'offline']).optional(),
  userMessage: userMessageSchema.optional(),
  messages: z.array(chatMessageSchema).min(1).refine((arr) => arr.some((m) => m.content.trim().length > 0), {
    message: 'At least one non-empty message is required',
  }),
});

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = chatRequestSchema.safeParse(req.body);
    
    if (!result.success) {
      res.status(400).json({ error: 'Invalid request structure', details: result.error.format() });
      return;
    }

    const { projectId, conversationId, provider, userMessage, messages } = result.data;
    const authUser = req.authUser!;
    let project = null;
    if (projectId) {
      const access = checkProjectPermission(authUser, projectId, 'read');
      if (!access.allowed) {
        res.status(access.status).json({ error: access.reason });
        return;
      }
      project = getProjectById(projectId);
    }
    
    // 1. Auto-create conversation if necessary and persist user message
    if (projectId && conversationId && userMessage) {
      if (project) {
        let conv = getConversationById(conversationId);
        if (!conv) {
          // Auto-create
          createConversation(conversationId, projectId, 'Copilot Chat', new Date().toISOString(), authUser.id);
        }
        // Save user message
        addMessage(conversationId, userMessage);
      }
    }

    console.log('[API] LLM/Copilot request received');
    const cleanMessages = messages.filter((m) => m.content.trim().length > 0);
    const execCtx = {
      provider,
      projectId,
      conversationId,
      userId: authUser.id,
      userRole: authUser.role as GateRole,
      workspaceId: authUser.workspaceIds[0] || 'ws-default',
      workspaceIds: authUser.workspaceIds,
    };
    const responseData = await processChatRequest(
      cleanMessages,
      project ? { ...project.parameters, id: project.id, projectId: project.id } : (projectId ? { id: projectId, projectId } : undefined),
      execCtx
    );

    // If a project was created during this request, update effective IDs & ensure thread row exists
    let effectiveProjectId = projectId;
    let effectiveConversationId = conversationId;
    if (!effectiveProjectId && (responseData?.action?.type === 'project_created' || responseData?.action?.type === 'project_opened') && responseData?.action?.project?.id) {
      const targetNewProjId = String(responseData.action.project.id);
      effectiveProjectId = targetNewProjId;
      effectiveConversationId = `thread-${targetNewProjId}-default`;
      if (!getConversationById(effectiveConversationId)) {
        createConversation(effectiveConversationId, targetNewProjId, 'Shaft Sizing & Verification', new Date().toISOString(), authUser.id, {
          workspaceId: responseData.action.project.workspaceId || authUser.workspaceIds[0] || 'ws-default',
        });
      }
      if (userMessage) {
        try {
          addMessage(effectiveConversationId, userMessage);
        } catch (err) {
          console.warn('Failed to persist user message in created project thread:', err);
        }
      }
    }
    
    // 2. Persist assistant message
    if (effectiveProjectId && effectiveConversationId && responseData && responseData.message) {
      const p = getProjectById(effectiveProjectId);
      if (p) {
        let msgType = 'general';
        let structuredData = undefined;
        if (responseData.toolsUsed && responseData.toolsUsed.length > 0) {
          msgType = 'calculation';
          structuredData = [
            { label: 'Tools Used', value: responseData.toolsUsed.join(', ') }
          ];
        }

        const assistantMsgToSave = {
          id: `msg-${Date.now()}`,
          role: 'assistant',
          content: responseData.message.content,
          timestamp: new Date().toISOString(),
          type: msgType,
          structuredData,
          engineeringResult: responseData.engineeringResult || null,
          operationState: responseData.operationState,
          toolExecutionLogs: responseData.toolExecutionLogs,
          requirements: responseData.requirements,
          proposedChange: responseData.proposedChange,
        };
        addMessage(effectiveConversationId, assistantMsgToSave);
      }
    }

    res.json(responseData);
  } catch (error) {
    next(error);
  }
});

const approvalDecisionSchema = z.object({
  reason: z.string().max(500).optional(),
});

router.get('/approvals', (req: Request, res: Response) => {
  const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
  const authUser = req.authUser!;
  if (projectId) {
    const access = checkProjectPermission(authUser, projectId, 'read');
    if (!access.allowed) {
      res.status(access.status || 403).json({ error: access.reason || 'Forbidden' });
      return;
    }
  }
  const items = listApprovalRequests(projectId).filter((item) => {
    if (!item.projectId) {
      return item.requestedBy === authUser.id || authUser.role === 'owner' || authUser.role === 'administrator';
    }
    return checkProjectPermission(authUser, item.projectId, 'read').allowed;
  });
  res.json({ approvals: items });
});

router.post('/approvals/:id/approve', (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsedBody = approvalDecisionSchema.safeParse(req.body || {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid approval payload', details: parsedBody.error.format() });
      return;
    }
    const authUser = req.authUser!;
    const actor = {
      userId: authUser.id,
      userRole: authUser.role as GateRole,
      reason: parsedBody.data.reason,
      authUser,
    };

    const approvalId = String(req.params.id);
    const existing = getApprovalRequestById(approvalId);
    if (!existing) {
      res.status(404).json({ error: 'Approval request not found' });
      return;
    }

    const result = approveToolExecution(approvalId, actor);
    res.json({
      approved: true,
      approval: result.approval,
      execution: {
        executed: result.execution.executed,
        error: result.execution.error,
        parsedResult: result.execution.parsedResult,
      },
      action: result.execution.parsedResult?.action,
      project: result.project,
    });
  } catch (err) {
    if (err instanceof ToolApprovalError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.post('/approvals/:id/reject', (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsedBody = approvalDecisionSchema.safeParse(req.body || {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid rejection payload', details: parsedBody.error.format() });
      return;
    }
    const authUser = req.authUser!;
    const actor = {
      userId: authUser.id,
      userRole: authUser.role as GateRole,
      reason: parsedBody.data.reason,
      authUser,
    };

    const approval = rejectToolExecution(String(req.params.id), actor);
    res.json({
      rejected: true,
      approval,
    });
  } catch (err) {
    if (err instanceof ToolApprovalError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    next(err);
  }
});

export { router as chatRouter };
