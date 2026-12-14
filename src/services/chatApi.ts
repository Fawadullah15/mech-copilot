import { CopilotMessage, MessageType, ProviderStatusInfo } from '../types';
import { API_BASE_URL, authorizedFetch } from './authApi';

export { API_BASE_URL };

export interface ChatRequestPayload {
  projectId?: string;
  conversationId?: string;
  messages: {
    role: 'system' | 'user' | 'assistant';
    content: string;
  }[];
  // The raw user message that initiated this request
  userMessage?: CopilotMessage;
}

export interface ChatResponsePayload {
  message: {
    role: 'assistant';
    content: string;
  };
  toolsUsed?: string[];
  engineeringResult?: any;
  action?: any;
  actions?: any[];
  operationState?: 'Thinking' | 'Waiting for Information' | 'Waiting for Approval' | 'Executing' | 'Completed' | 'Failed';
  toolExecutionLogs?: any[];
  requirements?: any;
  proposedChange?: any;
  workflowSnapshot?: any;
  verificationSummary?: any;
  deepLinks?: Array<{ label: string; page: string; tab?: string; entityId?: string }>;
  provider?: 'gemini' | 'openai' | 'offline';
  providerStatus?: string;
  model?: string;
  error?: string;
  details?: any;
}

export async function fetchChatProviderStatus(force = false): Promise<ProviderStatusInfo> {
  try {
    const res = await authorizedFetch(`${API_BASE_URL}/api/chat/status${force ? '?force=true' : ''}`);
    if (!res.ok) {
      return {
        provider: 'offline',
        status: 'offline',
        displayStatus: 'Offline Mode (Server Status ' + res.status + ')',
        model: 'Deterministic Engine',
      };
    }
    return await res.json();
  } catch (err: any) {
    return {
      provider: 'offline',
      status: 'offline',
      displayStatus: 'Offline Mode (API unreachable)',
      model: 'Deterministic Engine',
      error: err.message,
    };
  }
}

export async function sendChatMessage(messages: CopilotMessage[], projectId?: string, conversationId?: string): Promise<CopilotMessage> {
  // Find the last user message
  const userMessage = messages[messages.length - 1];
  
  const validMessages = messages
    .filter((m) => typeof m.content === 'string' && m.content.trim().length > 0)
    .map((m) => ({
      role: m.role,
      content: m.content,
    }));

  // Format for backend
  const payload: ChatRequestPayload = {
    projectId,
    conversationId,
    userMessage,
    messages: validMessages.length > 0 ? validMessages : [{ role: 'user', content: userMessage?.content || ' ' }],
  };

  try {
    const response = await authorizedFetch(`${API_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const contentType = response.headers.get('content-type');
    if (contentType && contentType.includes('text/html')) {
      throw new Error('Engineering Copilot API server is unavailable or returned an HTML page.');
    }

    const data: ChatResponsePayload = await response.json();

    if (!response.ok) {
      if (response.status === 503) {
        throw new Error('LLM backend is not fully configured or is unavailable (e.g. missing API key).');
      }
      if (response.status === 400) {
        throw new Error('Invalid chat request sent to the server.');
      }
      throw new Error(data.error || 'Unknown error occurred while contacting the Copilot API.');
    }

    if (!data.message || !data.message.content) {
      throw new Error('Received an empty response from the Copilot API.');
    }

    // Determine basic message type based on tools
    let msgType: MessageType = 'general';
    let structuredData = undefined;
    
    if (data.toolsUsed && data.toolsUsed.length > 0) {
      msgType = 'calculation';
      structuredData = [
        { label: 'Tools Used', value: data.toolsUsed.join(', ') },
        { label: 'AI Provider', value: data.provider ? `${data.provider.toUpperCase()} (${data.model || ''})` : 'DETERMINISTIC' }
      ];
    }

    return {
      id: `msg-${Date.now()}`,
      role: 'assistant',
      type: msgType,
      content: data.message.content,
      timestamp: new Date().toISOString(),
      structuredData,
      engineeringResult: data.engineeringResult,
      action: data.action || data.engineeringResult?.action,
      actions: data.actions,
      operationState: data.operationState || (data.toolsUsed && data.toolsUsed.length > 0 ? 'Completed' : undefined),
      toolExecutionLogs: data.toolExecutionLogs,
      requirements: data.requirements,
      proposedChange: data.proposedChange || (data.action?.requiresApproval ? data.action : undefined),
      workflowSnapshot: data.workflowSnapshot,
      verificationSummary: data.verificationSummary,
      deepLinks: data.deepLinks,
      provider: data.provider,
      providerStatus: data.providerStatus,
      model: data.model,
    };
  } catch (error: any) {
    if (error.name === 'TypeError' && error.message.includes('fetch')) {
      throw new Error('Unable to connect to the engineering Copilot server. Please make sure the backend is running.');
    }
    throw error;
  }
}

export interface ApprovalActionResponse {
  approved?: boolean;
  rejected?: boolean;
  approval?: any;
  execution?: {
    executed: boolean;
    error?: string;
    parsedResult?: any;
  };
  action?: any;
  project?: any;
  error?: string;
}

export async function approveToolProposal(approvalId: string, reason?: string): Promise<ApprovalActionResponse> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/chat/approvals/${encodeURIComponent(approvalId)}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Approval failed with status ${res.status}`);
  }
  return data;
}

export async function rejectToolProposal(approvalId: string, reason?: string): Promise<ApprovalActionResponse> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/chat/approvals/${encodeURIComponent(approvalId)}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Rejection failed with status ${res.status}`);
  }
  return data;
}

// ============================================================================
// Phase 4: MVP Gemini Shaft Copilot Client API
// ============================================================================

export interface MvpCopilotTurnResponse {
  conversationId: string;
  projectId: string | null;
  createdProject?: any | null;
  workflowState: string;
  assistantMessage: string;
  toolsExecuted: Array<{
    tool: string;
    ok: boolean;
    errorCode?: string;
    dataSummary?: any;
  }>;
  activeRequirementDraft: any | null;
  activeCalculationResult: any | null;
  savedAnalysisRunId: string | null;
  generatedReport: {
    reportId: string;
    analysisRunId: string;
    reportNumber: string;
    pdfDownloadUrl: string;
    jsonDownloadUrl: string;
    overallStatus: string;
  } | null;
  generatedCadModel?: {
    cadModelId: string;
    revisionCode: string;
    projectId: string;
    analysisRunId: string | null;
    validationStatus: string;
    kernelVersion: string;
    volumeMm3: number;
    boundingBox: Record<string, any>;
    stepDownloadUrl: string;
    stlDownloadUrl?: string | null;
    stlFileId?: string | null;
    stlChecksum?: string | null;
    warnings?: string[];
    alreadyGenerated?: boolean;
  } | null;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  model: string;
}

export async function sendMvpCopilotMessage(payload: {
  projectId?: string;
  conversationId?: string;
  idempotencyKey?: string;
  message: string;
}): Promise<MvpCopilotTurnResponse> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/chat/mvp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `MVP Copilot error (HTTP ${res.status})`);
  }
  return data as MvpCopilotTurnResponse;
}

export async function confirmMvpRequirementDraft(payload: {
  draftId: string;
  projectId: string;
  fingerprint: string;
  autoExecute?: boolean;
}): Promise<{ confirmed: any; turn?: MvpCopilotTurnResponse }> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/chat/shaft-drafts/${encodeURIComponent(payload.draftId)}/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: payload.projectId,
        fingerprint: payload.fingerprint,
        autoExecute: payload.autoExecute ?? true,
      }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Draft confirmation failed (HTTP ${res.status})`);
  }
  return data;
}

export async function fetchMvpConversationState(conversationId: string): Promise<{
  conversation: any;
  workflowState: string;
  activeRequirementDraft: any | null;
  activeCalculationDraftId: string | null;
  lastError: string | null;
  messages: any[];
}> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/chat/conversations/${encodeURIComponent(conversationId)}/state`
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Failed to load conversation state (HTTP ${res.status})`);
  }
  return data;
}
