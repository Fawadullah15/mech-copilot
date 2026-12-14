import {
  confirmMvpRequirementDraft,
  fetchMvpConversationState,
  sendMvpCopilotMessage,
  type MvpCopilotTurnResponse,
} from '../../../services/chatApi';
import { fetchConversations } from '../../../services/projectApi';
import { downloadSavedReportFile } from '../../../services/workspaceApi';

const CONV_STORAGE_PREFIX = 'mech_mvp_conv_';

export function readStoredProjectConversationId(projectId: string): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(`${CONV_STORAGE_PREFIX}${projectId}`) || '';
    }
  } catch {
    // Ignore storage restrictions
  }
  return '';
}

export function writeStoredProjectConversationId(projectId: string, conversationId: string | null): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (conversationId) {
        window.localStorage.setItem(`${CONV_STORAGE_PREFIX}${projectId}`, conversationId);
      } else {
        window.localStorage.removeItem(`${CONV_STORAGE_PREFIX}${projectId}`);
      }
    }
  } catch {
    // Ignore storage restrictions
  }
}

export async function resolveProjectMvpConversationId(projectId: string): Promise<string> {
  const stored = readStoredProjectConversationId(projectId);
  if (stored) return stored;

  const convs = await fetchConversations(projectId).catch(() => []);
  const mvpConv = convs.find((c: any) => String(c.id || '').startsWith(`conv-${projectId}`));
  return mvpConv?.id || '';
}

export interface ProjectConversationSummary {
  id: string;
  title: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Lists persisted conversations for a project (project-scoped endpoint). */
export async function fetchProjectConversations(projectId: string): Promise<ProjectConversationSummary[]> {
  const convs = await fetchConversations(projectId).catch(() => []);
  return (convs || []).map((c: any) => ({
    id: String(c.id),
    title: String(c.title || 'Engineering conversation'),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt || c.createdAt,
  }));
}

export {
  confirmMvpRequirementDraft,
  downloadSavedReportFile,
  fetchMvpConversationState,
  sendMvpCopilotMessage,
  type MvpCopilotTurnResponse,
};
