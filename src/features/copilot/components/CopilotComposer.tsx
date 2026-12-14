import React, { useState } from 'react';
import { Loader2, Send } from 'lucide-react';

interface CopilotComposerProps {
  loading: boolean;
  onSend: (text: string) => Promise<void>;
}

export default function CopilotComposer({ loading, onSend }: CopilotComposerProps) {
  const [input, setInput] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || loading) return;
    setInput('');
    await onSend(trimmed);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="p-2.5 border-t border-[#E2E8F0] dark:border-[#1E2D45] flex gap-1.5 shrink-0"
    >
      <input
        type="text"
        data-testid="mvp-copilot-input"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="Ask Copilot to create a project, size/verify a shaft, or generate CAD/report..."
        disabled={loading}
        className="flex-1 px-2.5 py-1.5 rounded-[6px] border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A] text-xs"
      />
      <button
        type="submit"
        data-testid="mvp-copilot-send"
        disabled={loading || !input.trim()}
        className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] text-white font-semibold disabled:opacity-50 flex items-center gap-1"
        aria-label="Send message"
      >
        {loading ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
      </button>
    </form>
  );
}
