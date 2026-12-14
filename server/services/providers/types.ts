import { ChatMessage } from '../../types/api.ts';

export type ProviderType = 'gemini' | 'openai' | 'offline';

export type AgentOperationState =
  | 'Thinking'
  | 'Waiting for Information'
  | 'Waiting for Approval'
  | 'Executing'
  | 'Completed'
  | 'Failed';

export interface ToolExecutionLogEntry {
  tool: string;
  category?: string;
  permission: 'READ_ONLY' | 'REVERSIBLE' | 'HIGH_IMPACT';
  status: 'attempted' | 'awaiting_approval' | 'approved' | 'rejected' | 'executed' | 'success' | 'failed';
  approvalRequestId?: string;
  timestamp: string;
  durationMs?: number;
}

export interface ProposedEngineeringChange {
  type: 'proposed_dimension_change' | 'proposed_material_change' | 'proposed_geometry_update' | 'high_impact_operation';
  approvalRequestId?: string;
  toolName?: string;
  status?: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
  title: string;
  description: string;
  permission: 'READ_ONLY' | 'REVERSIBLE' | 'HIGH_IMPACT';
  requiresApproval: boolean;
  parameter?: string;
  currentValue?: any;
  proposedValue?: any;
  unit?: string;
  changes?: { field: string; current: any; proposed: any; unit?: string }[];
  payload?: any;
}

export interface EngineeringRequirementsSummary {
  identified: Record<string, any>;
  missing: string[];
  assumptions?: string[];
}

export interface LLMProviderResult {
  message: {
    role: 'assistant';
    content: string;
  };
  toolsUsed: string[];
  engineeringResult?: any;
  action?: any;
  actions?: any[];
  operationState?: AgentOperationState;
  toolExecutionLogs?: ToolExecutionLogEntry[];
  requirements?: EngineeringRequirementsSummary;
  proposedChange?: ProposedEngineeringChange;
  workflowSnapshot?: any;
  verificationSummary?: any;
  deepLinks?: Array<{ label: string; page: string; tab?: string; entityId?: string }>;
  provider: ProviderType;
  providerStatus: string;
  model?: string;
  /**
   * Resilience metadata: which provider actually served the response,
   * how many provider attempts were made, and whether a fallback engaged.
   * Additive; absent on paths that do not track it.
   */
  providerMetadata?: {
    servedBy: ProviderType;
    attempts?: number;
    retries?: number;
    fallbackFrom?: ProviderType;
    fallbackErrorCode?: ProviderErrorCode;
  };
}

export type NormalizedProviderStatus = 'connected' | 'failed' | 'offline' | 'unconfigured';

export interface ProviderStatusInfo {
  provider: ProviderType;
  status: NormalizedProviderStatus;
  displayStatus: string;
  model: string;
  verified: boolean;
  details?: string;
  error?: string;
  lastChecked?: string;
}

// ============================================================================
// Phase 4: Provider-Independent LLM Interface (Swappable Adapter Contract)
// ============================================================================

export type ProviderErrorCode =
  | 'AI_NOT_CONFIGURED'
  | 'AUTH_ERROR'
  | 'INVALID_MODEL'
  | 'RATE_LIMIT'
  | 'AI_QUOTA_EXCEEDED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'SAFETY_BLOCKED'
  | 'MALFORMED_RESPONSE'
  | 'UNKNOWN_ERROR';

export class LLMProviderError extends Error {
  public readonly code: ProviderErrorCode;
  public readonly provider: ProviderType;
  public readonly statusCode: number;
  public readonly retryable: boolean;

  constructor(
    code: ProviderErrorCode,
    message: string,
    provider: ProviderType = 'gemini',
    statusCode = 502,
    retryable = false
  ) {
    super(message);
    this.name = 'LLMProviderError';
    this.code = code;
    this.provider = provider;
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

export interface ProviderToolDeclaration {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
}

export interface ProviderToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface ProviderToolResult {
  callId: string;
  name: string;
  result: any;
}

export interface ProviderTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface ProviderRequest {
  conversationId: string;
  userMessage?: string;
  history: any[];
  systemInstruction: string;
  tools: ProviderToolDeclaration[];
  model?: string;
  timeoutMs?: number;
  maxOutputTokens?: number;
}

export interface ProviderResponse {
  assistantText: string;
  toolCalls: ProviderToolCall[];
  completionStatus: 'completed' | 'requires_tool_action' | 'failed';
  finishReason?: string;
  usage?: ProviderTokenUsage;
  updatedHistory: any[];
  model: string;
  providerMetadata?: Record<string, any>;
}

export interface LLMProvider {
  readonly name: ProviderType;
  generateTurn(request: ProviderRequest): Promise<ProviderResponse>;
  continueWithToolResults(request: ProviderRequest, toolResults: ProviderToolResult[]): Promise<ProviderResponse>;
  getStatus(forceCheck?: boolean): Promise<ProviderStatusInfo>;
}
