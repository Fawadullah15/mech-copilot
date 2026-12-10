import React from 'react';
import { useApp } from '../../../context/AppContext';
import { useCopilot } from '../hooks/useCopilot';
import CopilotStatus from './CopilotStatus';
import CopilotConversation from './CopilotConversation';
import CopilotComposer from './CopilotComposer';

export default function CopilotWorkspace() {
  const { activeProject, setActivePage } = useApp();
  const {
    conversationId,
    messages,
    workflowState,
    activeDraft,
    calcResult,
    generatedReport,
    generatedCadModel,
    loading,
    confirming,
    error,
    sendMessage,
    confirmDraft,
    resumeConversation,
    startNewChat,
  } = useCopilot();

  return (
    <div className="flex flex-col h-full text-xs min-h-0" data-testid="mvp-shaft-copilot">
      <CopilotStatus
        projectName={activeProject?.name ?? null}
        workflowState={workflowState}
        conversationId={conversationId}
        loading={loading}
        onResume={resumeConversation}
        onNewChat={startNewChat}
      />

      <CopilotConversation
        hasActiveProject={Boolean(activeProject)}
        messages={messages}
        loading={loading}
        error={error}
        activeDraft={activeDraft}
        calcResult={calcResult}
        generatedCadModel={generatedCadModel}
        generatedReport={generatedReport}
        confirming={confirming}
        onConfirmDraft={confirmDraft}
        onStarterPrompt={sendMessage}
        onNavigateEngineering={() => setActivePage('engineering')}
        onNavigateReports={() => setActivePage('reports')}
        onNavigateCadWorkspace={() => setActivePage('cad-workspace')}
      />

      <CopilotComposer loading={loading} onSend={sendMessage} />
    </div>
  );
}
