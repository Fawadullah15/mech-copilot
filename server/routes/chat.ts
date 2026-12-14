import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { processChatRequest, getAIProviderStatus } from '../services/llm.js';
import { getProjectById } from '../services/projectService.js';
import { createConversation, getConversationById, addMessage, getMessagesByConversationId } from '../services/conversationService.js';
import { mvpAgentOrchestrator } from '../services/agent/agentOrchestrator.js';
import { LLMProviderError } from '../services/providers/types.js';
import {
  approveToolExecution,
  getApprovalRequestById,
  listApprovalRequests,
  rejectToolExecution,
  ToolApprovalError,
  type GateRole,
} from '../services/toolExecutionService.js';
import { checkProjectPermission } from '../services/authService.js';
import { isPostgresEnabled } from '../db/pgClient.js';
import { checkProjectPermissionPg } from '../services/authPgService.js';
import {
  decideApprovalRequestPg,
  getApprovalRequestByIdPg,
  getConversationByIdPg,
  getMessagesByConversationIdPg,
  listApprovalRequestsPg,
} from '../services/pgChatService.js';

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

    if (isPostgresEnabled()) {
      // Postgres mode: the PG-native copilot path is the MVP agent
      // orchestrator (conversations, drafts, state, and tool persistence
      // all in Postgres). The legacy provider tool layer executes against
      // SQLite services, so it is not used here; the orchestrator result
      // is mapped onto the chat response shape. Without a configured LLM
      // provider the orchestrator returns AI_NOT_CONFIGURED (503), the
      // same behaviour as POST /mvp in SQLite mode; the user message and
      // conversation are still persisted before the provider call.
      if (projectId) {
        const access = await checkProjectPermissionPg(authUser, projectId, 'read');
        if (!access.allowed) {
          res.status(access.status).json({ error: access.reason });
          return;
        }
      }
      const lastUserText =
        userMessage?.content ||
        [...messages].reverse().find((m) => m.role === 'user')?.content ||
        messages[messages.length - 1]?.content ||
        '';
      try {
        const turn = await mvpAgentOrchestrator.handleUserTurn({
          authUser,
          projectId,
          conversationId,
          userMessage: lastUserText,
        });
        res.json({
          message: { role: 'assistant', content: turn.assistantMessage },
          toolsUsed: turn.toolsExecuted.filter((t) => t.ok).map((t) => t.tool),
          engineeringResult: turn.activeCalculationResult || undefined,
          operationState: turn.workflowState,
          toolExecutionLogs: turn.toolsExecuted,
          requirements: turn.requirements
            ? {
                ...turn.requirements,
                invalid: turn.activeRequirementDraft?.invalid || [],
                unsupported: turn.activeRequirementDraft?.unsupported || [],
                validationStatus: turn.activeRequirementDraft?.validationStatus,
              }
            : turn.activeRequirementDraft
              ? {
                  missing: turn.activeRequirementDraft.missing || [],
                  invalid: turn.activeRequirementDraft.invalid || [],
                  unsupported: turn.activeRequirementDraft.unsupported || [],
                  validationStatus: turn.activeRequirementDraft.validationStatus,
                }
              : undefined,
          action: turn.createdProject
            ? { type: 'project_created', project: turn.createdProject }
            : undefined,
          conversationId: turn.conversationId,
          projectId: turn.projectId,
          activeRequirementDraft: turn.activeRequirementDraft,
          savedAnalysisRunId: turn.savedAnalysisRunId,
          generatedReport: turn.generatedReport,
          generatedCadModel: turn.generatedCadModel,
          proseVerification: turn.proseVerification,
          provider: 'gemini',
          providerStatus: 'Postgres copilot (MVP agent orchestrator)',
          model: turn.model,
        });
      } catch (err: any) {
        if (err instanceof LLMProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
      return;
    }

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
          proseVerification: responseData.verificationSummary
            ? {
                status: responseData.verificationSummary.status,
                unverifiedCount: Array.isArray(responseData.verificationSummary.unverifiedNumbers)
                  ? responseData.verificationSummary.unverifiedNumbers.length
                  : 0,
                verifiedCount: responseData.verificationSummary.verifiedCount ?? 0,
              }
            : undefined,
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

router.get('/approvals', async (req: Request, res: Response) => {
  const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
  const authUser = req.authUser!;
  if (isPostgresEnabled()) {
    if (projectId) {
      const access = await checkProjectPermissionPg(authUser, projectId, 'read');
      if (!access.allowed) {
        res.status(access.status || 403).json({ error: access.reason || 'Forbidden' });
        return;
      }
    }
    const all = await listApprovalRequestsPg(projectId);
    const items: any[] = [];
    for (const item of all) {
      if (!item?.projectId) {
        if (item?.requestedBy === authUser.id || authUser.role === 'owner' || authUser.role === 'administrator') items.push(item);
      } else if ((await checkProjectPermissionPg(authUser, item.projectId, 'read')).allowed) {
        items.push(item);
      }
    }
    res.json({ approvals: items });
    return;
  }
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

router.post('/approvals/:id/approve', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsedBody = approvalDecisionSchema.safeParse(req.body || {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid approval payload', details: parsedBody.error.format() });
      return;
    }
    const authUser = req.authUser!;
    if (isPostgresEnabled()) {
      const approvalId = String(req.params.id);
      const existing = await getApprovalRequestByIdPg(approvalId);
      if (!existing) {
        res.status(404).json({ error: 'Approval request not found' });
        return;
      }
      if (existing.projectId) {
        const access = await checkProjectPermissionPg(authUser, existing.projectId, 'write');
        if (!access.allowed) {
          res.status(access.status || 403).json({ error: access.reason || 'Forbidden' });
          return;
        }
      }
      if (existing.status !== 'pending') {
        res.status(409).json({ error: `Approval request is already ${existing.status}` });
        return;
      }
      // PG boundary: approval decisions persist in Postgres, but executing
      // the approved registry tool still runs on SQLite-bound services.
      // Record the decision with a structured NOT_AVAILABLE_IN_PG_MODE
      // execution outcome instead of faking execution.
      const executionResult = {
        executed: false,
        code: 'NOT_AVAILABLE_IN_PG_MODE',
        error: 'Tool execution after approval is not available in Postgres mode yet; the approval decision was recorded.',
      };
      const approval = await decideApprovalRequestPg(
        approvalId,
        'approved',
        { userId: authUser.id, reason: parsedBody.data.reason },
        executionResult
      );
      res.json({
        approved: true,
        approval,
        execution: { executed: false, error: executionResult.error, code: executionResult.code, parsedResult: null },
        action: undefined,
        project: null,
      });
      return;
    }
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

router.post('/approvals/:id/reject', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsedBody = approvalDecisionSchema.safeParse(req.body || {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid rejection payload', details: parsedBody.error.format() });
      return;
    }
    const authUser = req.authUser!;
    if (isPostgresEnabled()) {
      const approvalId = String(req.params.id);
      const existing = await getApprovalRequestByIdPg(approvalId);
      if (!existing) {
        res.status(404).json({ error: 'Approval request not found' });
        return;
      }
      if (existing.projectId) {
        const access = await checkProjectPermissionPg(authUser, existing.projectId, 'write');
        if (!access.allowed) {
          res.status(access.status || 403).json({ error: access.reason || 'Forbidden' });
          return;
        }
      }
      if (existing.status !== 'pending') {
        res.status(409).json({ error: `Approval request is already ${existing.status}` });
        return;
      }
      const approval = await decideApprovalRequestPg(approvalId, 'rejected', {
        userId: authUser.id,
        reason: parsedBody.data.reason,
      });
      res.json({ rejected: true, approval });
      return;
    }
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

// ============================================================================
// Phase 4: MVP Gemini Agentic Shaft Copilot Endpoints
// ============================================================================

const mvpChatSchema = z.object({
  projectId: z.string().min(1).max(120).optional(),
  conversationId: z.string().min(1).max(120).optional(),
  idempotencyKey: z.string().min(8).max(128).optional(),
  message: z.string().min(1).max(4000),
});

router.post('/mvp', async (req: Request, res: Response) => {
  const parsed = mvpChatSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid MVP chat request', details: parsed.error.format() });
    return;
  }
  try {
    const result = await mvpAgentOrchestrator.handleUserTurn({
      authUser: req.authUser!,
      projectId: parsed.data.projectId,
      conversationId: parsed.data.conversationId,
      idempotencyKey: parsed.data.idempotencyKey,
      userMessage: parsed.data.message,
    });
    res.json(result);
  } catch (err: any) {
    if (err instanceof LLMProviderError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    res.status(500).json({ error: 'Unexpected error processing MVP copilot turn', code: 'UNKNOWN_ERROR' });
  }
});

const confirmDraftSchema = z.object({
  projectId: z.string().min(1).max(120),
  fingerprint: z.string().min(16).max(128),
  autoExecute: z.boolean().optional(),
});

router.post('/shaft-drafts/:draftId/confirm', async (req: Request, res: Response) => {
  const parsed = confirmDraftSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid draft confirmation payload', details: parsed.error.format() });
    return;
  }
  try {
    const confirmed = await mvpAgentOrchestrator.confirmDraftAsync({
      authUser: req.authUser!,
      projectId: parsed.data.projectId,
      draftId: String(req.params.draftId),
      fingerprint: parsed.data.fingerprint,
    });

    if (parsed.data.autoExecute) {
      const turn = await mvpAgentOrchestrator.handleUserTurn({
        authUser: req.authUser!,
        projectId: parsed.data.projectId,
        conversationId: confirmed.conversationId,
        userMessage: `I confirm requirements draft ${confirmed.id}. Please run the ${confirmed.operation} calculation and save the result.`,
      });
      res.json({ confirmed, turn });
      return;
    }

    res.json({ confirmed });
  } catch (err: any) {
    if (err instanceof LLMProviderError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    const msg = String(err?.message || '');
    if (msg === 'DRAFT_NOT_FOUND') {
      res.status(404).json({ error: 'Requirement draft not found', code: msg });
      return;
    }
    if (msg === 'FORBIDDEN_DRAFT_ACCESS') {
      res.status(403).json({ error: 'Access denied to requirement draft', code: msg });
      return;
    }
    if (msg === 'DRAFT_EXPIRED' || msg === 'DRAFT_NOT_VALID' || msg === 'DRAFT_FINGERPRINT_MISMATCH') {
      res.status(409).json({ error: `Cannot confirm draft: ${msg}`, code: msg });
      return;
    }
    res.status(500).json({ error: 'Failed to confirm requirement draft' });
  }
});

router.get('/conversations/:conversationId/state', async (req: Request, res: Response) => {
  const conversationId = String(req.params.conversationId);
  if (isPostgresEnabled()) {
    const conv = await getConversationByIdPg(conversationId);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const access = await checkProjectPermissionPg(req.authUser!, conv.projectId, 'read');
    if (!access.allowed) {
      res.status(access.status).json({ error: access.reason });
      return;
    }
    const state = await mvpAgentOrchestrator.getConversationStateAsync(conversationId, conv.projectId, req.authUser!.id);
    const messages = await getMessagesByConversationIdPg(conversationId);
    res.json({
      conversation: conv,
      workflowState: state.workflowState,
      activeRequirementDraft: state.activeRequirementDraft,
      activeCalculationDraftId: state.activeCalculationDraftId,
      lastError: state.lastError,
      requirements: state.requirements,
      messages,
    });
    return;
  }
  const conv = getConversationById(conversationId);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const access = checkProjectPermission(req.authUser!, conv.projectId, 'read');
  if (!access.allowed) {
    res.status(access.status).json({ error: access.reason });
    return;
  }
  const state = mvpAgentOrchestrator.getConversationState(conversationId, conv.projectId, req.authUser!.id);
  const messages = getMessagesByConversationId(conversationId);
  res.json({
    conversation: conv,
    workflowState: state.workflowState,
    activeRequirementDraft: state.activeRequirementDraft,
    activeCalculationDraftId: state.activeCalculationDraftId,
    lastError: state.lastError,
    requirements: state.requirements,
    messages,
  });
});

export { router as chatRouter };
