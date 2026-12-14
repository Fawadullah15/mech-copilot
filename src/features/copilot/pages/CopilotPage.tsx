import React from 'react';
import { useApp } from '../../../context/AppContext';
import CopilotWorkspace from '../components/CopilotWorkspace';

/**
 * Canonical full-page AI Copilot (/copilot).
 * Shares conversation state with CopilotDrawer via CopilotProvider.
 */
export default function CopilotPage() {
  const { activeProject } = useApp();

  return (
    <div
      data-testid="copilot-page"
      className="flex flex-col h-full w-full min-h-0 bg-white dark:bg-[#101A2B]"
    >
      <div className="px-4 py-2.5 border-b border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526] flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h1 className="text-sm font-semibold text-[#0F172A] dark:text-white truncate">
            AI Engineering Copilot
          </h1>
          <p className="text-[11px] font-mono text-[#64748B] dark:text-[#94A3B8] truncate">
            {activeProject
              ? `Active Project: ${activeProject.name}`
              : 'Project-first shaft sizing, deterministic verification, CAD & reporting'}
          </p>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-hidden">
        <CopilotWorkspace />
      </div>
    </div>
  );
}
