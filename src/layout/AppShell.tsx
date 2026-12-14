import React from 'react';
import { useApp } from '../context/AppContext';
import Sidebar from './Sidebar';
import TopBar from './TopBar';
import CopilotDrawer from '../features/copilot/components/CopilotDrawer';
import ProblemInputModal from '../components/ProblemInputModal';
import OptimizationModal from '../components/OptimizationModal';
import FileUploadModal from '../components/FileUploadModal';
import WarningsDrawer from '../components/WarningsDrawer';
import CommandPalette from '../components/CommandPalette';
import VersionHistoryDrawer from '../components/VersionHistoryDrawer';
import DesignCompareModal from '../components/DesignCompareModal';
import OnboardingModal from '../components/OnboardingModal';

interface AppShellProps {
  children: React.ReactNode;
}

export default function AppShell({ children }: AppShellProps) {
  const {
    activePage,
    isProblemModalOpen,
    setIsProblemModalOpen,
    isOptimizationModalOpen,
    setIsOptimizationModalOpen,
    isFileUploadModalOpen,
    setIsFileUploadModalOpen,
    isWarningsDrawerOpen,
    setIsWarningsDrawerOpen,
  } = useApp();

  const isCopilotPage = activePage === 'copilot';

  return (
    <div
      data-testid="app-shell"
      className="flex h-screen w-full overflow-hidden bg-[#F5F7FB] dark:bg-[#0A1120] font-sans text-[#0F172A] dark:text-[#F0F4FA]"
    >
      {/* Left Sidebar — fixed 216px */}
      <Sidebar />

      {/* Main Content Area */}
      <div className="flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Top Bar — fixed 62px */}
        <TopBar />

        {/* Page area + optional Copilot Drawer */}
        <div className="flex flex-1 min-w-0 min-h-0 overflow-hidden">
          {children}
          {!isCopilotPage && <CopilotDrawer />}
        </div>
      </div>

      {/* Global Modals, Drawers and Command Palette */}
      <CommandPalette />
      <VersionHistoryDrawer />
      <DesignCompareModal />
      <OnboardingModal />

      <ProblemInputModal
        isOpen={isProblemModalOpen}
        onClose={() => setIsProblemModalOpen(false)}
      />
      <OptimizationModal
        isOpen={isOptimizationModalOpen}
        onClose={() => setIsOptimizationModalOpen(false)}
      />
      <FileUploadModal
        isOpen={isFileUploadModalOpen}
        onClose={() => setIsFileUploadModalOpen(false)}
      />
      <WarningsDrawer
        isOpen={isWarningsDrawerOpen}
        onClose={() => setIsWarningsDrawerOpen(false)}
      />
    </div>
  );
}
