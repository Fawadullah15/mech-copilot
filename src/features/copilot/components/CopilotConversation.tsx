import React from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import type { CopilotTranscriptMessage } from '../types/copilot.types';
import type { MvpCopilotTurnResponse } from '../services/copilotApi';
import CopilotMessage from './CopilotMessage';
import CopilotActionCard from './CopilotActionCard';

interface CopilotConversationProps {
  hasActiveProject: boolean;
  messages: CopilotTranscriptMessage[];
  loading: boolean;
  error: string | null;
  activeDraft: any | null;
  calcResult: any | null;
  generatedCadModel: MvpCopilotTurnResponse['generatedCadModel'];
  generatedReport: MvpCopilotTurnResponse['generatedReport'];
  confirming: boolean;
  onConfirmDraft: () => void;
  onStarterPrompt: (prompt: string) => void;
  onNavigateEngineering: () => void;
  onNavigateReports: () => void;
  onNavigateCadWorkspace: () => void;
}

export default function CopilotConversation({
  hasActiveProject,
  messages,
  loading,
  error,
  activeDraft,
  calcResult,
  generatedCadModel,
  generatedReport,
  confirming,
  onConfirmDraft,
  onStarterPrompt,
  onNavigateEngineering,
  onNavigateReports,
  onNavigateCadWorkspace,
}: CopilotConversationProps) {
  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 min-h-0">
      {messages.length === 0 && (
        <div
          data-testid="copilot-empty-state"
          className="p-3.5 rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#142038] text-[#475569] dark:text-[#CBD5E1] space-y-2"
        >
          <div className="font-semibold text-[#0F172A] dark:text-white">
            Quantum MechAI Engineering Copilot
          </div>
          <p className="text-[11px] leading-relaxed">
            {hasActiveProject
              ? 'Describe your solid circular shaft requirements (torque, bending moment, material, safety factor, and diameter if verifying). Missing values will be requested—never fabricated.'
              : 'No project is currently selected. Ask Copilot to create a persisted shaft engineering project or specify your design requirements to begin.'}
          </p>
          {!hasActiveProject && (
            <button
              type="button"
              onClick={() =>
                onStarterPrompt(
                  'Create a new project named Drive Shaft Study for a 500 Nm transmission shaft running at 1450 RPM.'
                )
              }
              className="text-[11px] font-medium px-2.5 py-1.5 rounded-[6px] bg-white dark:bg-[#0F172A] border border-[#CBD5E1] dark:border-[#334155] hover:border-[#2563EB] text-[#2563EB]"
            >
              Start a new shaft project with Copilot
            </button>
          )}
        </div>
      )}

      {messages.map((m, idx) => (
        <CopilotMessage key={idx} message={m} />
      ))}

      {loading && (
        <div
          data-testid="copilot-loading-indicator"
          className="p-2.5 rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#142038] text-[#64748B] font-mono text-[11px] flex items-center gap-2"
        >
          <Loader2 size={13} className="animate-spin text-[#2563EB]" />
          <span>Running deterministic Copilot tools...</span>
        </div>
      )}

      <CopilotActionCard
        activeDraft={activeDraft}
        calcResult={calcResult}
        generatedCadModel={generatedCadModel}
        generatedReport={generatedReport}
        confirming={confirming}
        onConfirmDraft={onConfirmDraft}
        onNavigateEngineering={onNavigateEngineering}
        onNavigateReports={onNavigateReports}
        onNavigateCadWorkspace={onNavigateCadWorkspace}
      />

      {error && (
        <div
          data-testid="copilot-error-banner"
          className="p-2.5 rounded-[8px] border border-[#DC2626]/40 bg-[#FEF2F2] dark:bg-[#450A0A]/40 text-[#DC2626] dark:text-[#FCA5A5] flex items-center gap-1.5 text-[11px]"
        >
          <AlertTriangle size={13} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
