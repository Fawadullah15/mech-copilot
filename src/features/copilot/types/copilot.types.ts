import type { MvpCopilotTurnResponse } from '../../../services/chatApi';

export interface CopilotToolBadge {
  tool: string;
  ok: boolean;
  errorCode?: string;
  dataSummary?: any;
}

export interface CopilotTranscriptMessage {
  role: 'user' | 'assistant' | string;
  content: string;
  tools?: CopilotToolBadge[];
}

/** E1 requirements payload (defensive: may be absent on older responses). */
export interface CopilotRequirementsPayload {
  fields?: Array<{
    key: string;
    label?: string;
    value?: unknown;
    unit?: string;
    provenance?: string;
  }>;
  missing?: string[];
  questions?: string[];
  conflicts?: Array<string | { message?: string; detail?: string }>;
  changedFields?: string[];
  staleAnalysisRunIds?: string[];
}

export interface CopilotConversationSummary {
  id: string;
  title: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CopilotSharedState {
  conversationId: string;
  messages: CopilotTranscriptMessage[];
  workflowState: string;
  activeDraft: any | null;
  calcResult: any | null;
  requirements: CopilotRequirementsPayload | null;
  savedAnalysisRunId: string | null;
  conversations: CopilotConversationSummary[];
  lastFailedMessage: string | null;
  generatedReport: MvpCopilotTurnResponse['generatedReport'];
  generatedCadModel: MvpCopilotTurnResponse['generatedCadModel'];
  loading: boolean;
  confirming: boolean;
  error: string | null;
}
