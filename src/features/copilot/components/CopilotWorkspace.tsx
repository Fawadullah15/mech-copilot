import React, { useMemo } from 'react';
import { useApp } from '../../../context/AppContext';
import { useCopilot } from '../hooks/useCopilot';
import CopilotStatus from './CopilotStatus';
import CopilotConversation from './CopilotConversation';
import CopilotComposer from './CopilotComposer';
import RequirementsPanel from './RequirementsPanel';
import ShaftResultCard from './ShaftResultCard';
import CadStatusCard from './CadStatusCard';
import CopilotActionsBar from './CopilotActionsBar';
import ConversationHistory from './ConversationHistory';
import { isStaleRun, shapeRequirements, shapeShaftResult } from '../services/copilotUiHelpers';

export default function CopilotWorkspace({ compact = false }: { compact?: boolean }) {
  const { activeProject, setActivePage } = useApp();
  const {
    conversationId,
    messages,
    workflowState,
    activeDraft,
    calcResult,
    requirements,
    savedAnalysisRunId,
    conversations,
    lastFailedMessage,
    generatedReport,
    generatedCadModel,
    loading,
    confirming,
    error,
    sendMessage,
    confirmDraft,
    resumeConversation,
    startNewChat,
    retryLastMessage,
    switchConversation,
  } = useCopilot();

  const requirementsView = useMemo(
    () => shapeRequirements(requirements, activeDraft),
    [requirements, activeDraft]
  );
  const resultView = useMemo(
    () => shapeShaftResult(calcResult, savedAnalysisRunId),
    [calcResult, savedAnalysisRunId]
  );
  const stale = isStaleRun(resultView?.runId ?? savedAnalysisRunId, requirements?.staleAnalysisRunIds);
  const hasValidSavedRun = Boolean(savedAnalysisRunId) && !stale;
  const hasDraftToConfirm = Boolean(
    activeDraft && activeDraft.validationStatus === 'VALID' && !activeDraft.confirmedAt
  );
  const manualCad = Boolean(
    generatedCadModel &&
      (!generatedCadModel.analysisRunId || generatedCadModel.analysisRunId !== savedAnalysisRunId)
  );

  const runAnalysis = () => {
    if (hasDraftToConfirm) {
      void confirmDraft();
    } else {
      void sendMessage('Run the shaft analysis with the requirements collected so far.');
    }
  };
  const generateCad = () => {
    void sendMessage('Generate the 3D CAD model from the saved shaft analysis.');
  };

  const sideColumn = (
    <div className="space-y-3">
      {requirementsView && <RequirementsPanel view={requirementsView} />}
      {resultView && (
        <ShaftResultCard
          result={resultView}
          stale={stale}
          hasCadModel={Boolean(generatedCadModel)}
          onRunAnalysis={runAnalysis}
          onViewDetails={() => setActivePage('engineering')}
          runDisabledReason={!activeProject ? 'Select or create a project for saved analysis and CAD' : loading ? 'A copilot turn is already running' : null}
        />
      )}
      {generatedCadModel && (
        <CadStatusCard
          model={generatedCadModel}
          projectId={activeProject?.id ?? null}
          manualDimensions={manualCad}
          onOpenCadWorkspace={() => setActivePage('cad-workspace')}
          onOpenReports={() => setActivePage('reports')}
        />
      )}
      <CopilotActionsBar
        projectId={activeProject?.id ?? null}
        hasValidSavedRun={hasValidSavedRun}
        hasDraftToConfirm={hasDraftToConfirm}
        loading={loading}
        onRunAnalysis={runAnalysis}
        onGenerateCad={generateCad}
        onViewCalculations={() => setActivePage('engineering')}
        onViewProject={() => setActivePage('projects')}
      />
      <ConversationHistory
        conversations={conversations}
        activeConversationId={conversationId}
        projectName={activeProject?.name ?? null}
        onSwitch={(id) => void switchConversation(id)}
        onNewChat={startNewChat}
      />
    </div>
  );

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

      <div className={`flex-1 min-h-0 flex flex-col ${compact ? '' : 'lg:flex-row'}`}>
        <div className="flex-1 min-h-0 flex flex-col min-w-0">
          <CopilotConversation
            hasActiveProject={Boolean(activeProject)}
            messages={messages}
            loading={loading}
            error={error}
            activeDraft={activeDraft}
            generatedReport={generatedReport}
            confirming={confirming}
            workflowState={workflowState}
            lastFailedMessage={lastFailedMessage}
            onRetry={() => void retryLastMessage()}
            onConfirmDraft={confirmDraft}
            onStarterPrompt={sendMessage}
          />
          {/* Small screens / drawer: panels stack below the conversation */}
          <div className={`${compact ? '' : 'lg:hidden'} overflow-y-auto p-3 pt-0`}>{sideColumn}</div>
        </div>
        {!compact && (
          <aside className="hidden lg:block w-[380px] shrink-0 overflow-y-auto p-3 border-l border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526]">
            {sideColumn}
          </aside>
        )}
      </div>

      <CopilotComposer loading={loading} onSend={sendMessage} />
    </div>
  );
}
