import React from 'react';
import { AlertTriangle, CheckCircle2, Wrench } from 'lucide-react';
import type { CopilotTranscriptMessage } from '../types/copilot.types';

interface CopilotMessageProps {
  message: CopilotTranscriptMessage;
}

export default function CopilotMessage({ message }: CopilotMessageProps) {
  const isUser = message.role === 'user';

  return (
    <div
      className={`p-2.5 rounded-[8px] ${
        isUser
          ? 'bg-[#2563EB] text-white ml-6'
          : 'bg-[#F8FAFC] dark:bg-[#142038] border border-[#E2E8F0] dark:border-[#24344F] mr-2'
      }`}
    >
      <div className="whitespace-pre-wrap leading-relaxed">{message.content}</div>
      {Array.isArray(message.tools) && message.tools.length > 0 && (
        <div className="mt-2 pt-1.5 border-t border-[#E2E8F0] dark:border-[#24344F] flex flex-wrap gap-1">
          {message.tools.map((t, i) => (
            <span
              key={i}
              data-testid="copilot-tool-badge"
              title={t.ok ? `${t.tool} completed` : `${t.tool} failed${t.errorCode ? `: ${t.errorCode}` : ''}`}
              className={`inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded ${
                t.ok ? 'bg-[#ECFDF5] text-[#059669]' : 'bg-[#FEF2F2] text-[#DC2626]'
              }`}
            >
              {t.ok ? <CheckCircle2 size={10} /> : <AlertTriangle size={10} />}
              <Wrench size={10} />
              {t.tool}
              {!t.ok && t.errorCode ? ` · ${t.errorCode}` : ''}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
