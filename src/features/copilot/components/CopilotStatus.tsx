import React from 'react';
import { RefreshCw } from 'lucide-react';

interface CopilotStatusProps {
  projectName: string | null;
  workflowState: string;
  conversationId: string;
  loading: boolean;
  onResume: () => void;
  onNewChat: () => void;
}

export default function CopilotStatus({
  projectName,
  workflowState,
  conversationId,
  loading,
  onResume,
  onNewChat,
}: CopilotStatusProps) {
  return (
    <div className="px-3 py-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526] flex items-center justify-between gap-2 shrink-0">
      <div className="truncate font-mono text-[11px]">
        <strong>{projectName || 'New Project Mode'}</strong> ·{' '}
        <span className="text-[#2563EB]" data-testid="mvp-workflow-state">
          {workflowState}
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {conversationId && (
          <button
            type="button"
            onClick={onResume}
            disabled={loading}
            className="p-1 rounded hover:bg-[#E2E8F0] dark:hover:bg-[#1E2D45] disabled:opacity-50"
            title="Refresh / Resume conversation state"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        )}
        <button
          type="button"
          onClick={onNewChat}
          className="text-[10px] font-mono px-2 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] hover:border-[#2563EB]"
        >
          New Chat
        </button>
      </div>
    </div>
  );
}
