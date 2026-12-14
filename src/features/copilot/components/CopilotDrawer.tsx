import React from 'react';
import { Minimize2, Sparkles } from 'lucide-react';
import { useApp } from '../../../context/AppContext';
import CopilotWorkspace from './CopilotWorkspace';

export default function CopilotDrawer() {
  const { copilotOpen, setCopilotOpen } = useApp();

  if (!copilotOpen) {
    return (
      <div className="hidden xl:flex flex-col items-center py-3 w-10 bg-white dark:bg-[#101A2B] border-l border-[#E2E8F0] dark:border-[#1E2D45] shrink-0">
        <button
          type="button"
          onClick={() => setCopilotOpen(true)}
          className="p-2 rounded-[6px] text-[#2563EB] hover:bg-[#EFF6FF] dark:hover:bg-[#1B2942] transition-colors"
          title="Expand MechAI Copilot"
          aria-label="Expand MechAI Copilot"
        >
          <Sparkles size={16} />
        </button>
      </div>
    );
  }

  return (
    <aside
      data-testid="copilot-drawer"
      aria-label="MechAI Copilot Drawer"
      className="fixed inset-y-0 right-0 z-40 xl:static xl:z-auto w-full sm:w-[370px] flex flex-col bg-white dark:bg-[#101A2B] border-l border-[#E2E8F0] dark:border-[#1E2D45] shrink-0 h-full overflow-hidden shadow-xl xl:shadow-none"
    >
      <div className="h-[46px] px-3.5 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A] dark:text-white">
          <Sparkles size={14} className="text-[#2563EB]" />
          <span>AI Copilot</span>
        </div>
        <button
          type="button"
          onClick={() => setCopilotOpen(false)}
          className="p-1.5 rounded-[6px] text-[#64748B] hover:text-[#172033] dark:hover:text-white hover:bg-[#F1F5F9] dark:hover:bg-[#1B2942] transition-colors"
          title="Collapse MechAI Copilot"
          aria-label="Collapse MechAI Copilot"
        >
          <Minimize2 size={14} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        <CopilotWorkspace compact />
      </div>
    </aside>
  );
}
