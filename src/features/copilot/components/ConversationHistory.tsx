import React from 'react';
import { History, MessageSquare } from 'lucide-react';

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt?: string;
  updatedAt?: string;
}

interface ConversationHistoryProps {
  conversations: ConversationSummary[];
  activeConversationId: string;
  projectName: string | null;
  onSwitch: (conversationId: string) => void;
  onNewChat: () => void;
}

export default function ConversationHistory({
  conversations,
  activeConversationId,
  projectName,
  onSwitch,
  onNewChat,
}: ConversationHistoryProps) {
  return (
    <section
      data-testid="copilot-conversation-history"
      className="rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-white dark:bg-[#0F172A] p-3 space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-[#0F172A] dark:text-white">
          <History size={13} className="text-[#2563EB]" />
          Conversations
        </div>
        <button
          type="button"
          onClick={onNewChat}
          className="text-[10px] font-mono px-2 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] hover:border-[#2563EB]"
        >
          New Chat
        </button>
      </div>
      <p className="text-[10px] text-[#64748B]">
        {projectName
          ? `Conversations for ${projectName}. Switching projects resets this context.`
          : 'No active project — conversations are not bound to a project.'}
      </p>
      {conversations.length === 0 ? (
        <p className="text-[11px] text-[#64748B]">No previous conversations for this project.</p>
      ) : (
        <ul className="space-y-1 max-h-40 overflow-y-auto">
          {conversations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => onSwitch(c.id)}
                className={`w-full text-left px-2 py-1.5 rounded-[6px] text-[11px] flex items-center gap-1.5 ${
                  c.id === activeConversationId
                    ? 'bg-[#EFF6FF] dark:bg-[#1E3A8A]/30 text-[#1D4ED8] dark:text-[#93C5FD] font-medium'
                    : 'hover:bg-[#F8FAFC] dark:hover:bg-[#142038] text-[#334155] dark:text-[#CBD5E1]'
                }`}
              >
                <MessageSquare size={11} className="shrink-0" />
                <span className="truncate flex-1">{c.title || 'Engineering conversation'}</span>
                {c.updatedAt && (
                  <span className="text-[9px] font-mono text-[#94A3B8] shrink-0">
                    {new Date(c.updatedAt).toLocaleDateString()}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
