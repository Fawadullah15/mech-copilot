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

export interface CopilotSharedState {
  conversationId: string;
  messages: CopilotTranscriptMessage[];
  workflowState: string;
  activeDraft: any | null;
  calcResult: any | null;
  generatedReport: MvpCopilotTurnResponse['generatedReport'];
  generatedCadModel: MvpCopilotTurnResponse['generatedCadModel'];
  loading: boolean;
  confirming: boolean;
  error: string | null;
}
