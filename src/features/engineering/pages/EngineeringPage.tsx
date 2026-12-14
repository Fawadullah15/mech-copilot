import React from 'react';
import { FolderOpen, RefreshCw } from 'lucide-react';
import { useApp } from '../../../context/AppContext';
import { useCalculationHistory } from '../hooks/useCalculationHistory';
import { useEngineeringCalculations } from '../hooks/useEngineeringCalculations';
import ShaftStaticCalculatorPanel from '../components/ShaftStaticCalculatorPanel';
import ShaftDesignPanel from '../components/ShaftDesignPanel';
import EngineeringResultPanel from '../components/EngineeringResultPanel';
import CalculationHistory from '../components/CalculationHistory';
import EngineeringAssumptions from '../components/EngineeringAssumptions';
import EngineeringStatus from '../components/EngineeringStatus';

export default function EngineeringPage() {
  const { activeProject, allMaterials, reloadActiveProjectFromServer, setActivePage } = useApp();
  const activeProjectId = activeProject?.id ?? null;

  const {
    runs,
    designRuns,
    prependDesignRun,
    activeRun,
    cadModels,
    reports,
    loading: historyLoading,
    error: historyError,
    setSelectedRunId,
    refreshHistory,
    prependSavedRun,
  } = useCalculationHistory(activeProjectId);

  const {
    form,
    updateField,
    submitting,
    structuredError,
    submitCalculation,
    generatingReportForId,
    reportError,
    createReportForRun,
  } = useEngineeringCalculations({
    activeProjectId,
    onCalculationSaved: prependSavedRun,
    onRefreshHistory: refreshHistory,
    onProjectSync: reloadActiveProjectFromServer,
  });

  if (!activeProject) {
    return (
      <div
        data-testid="engineering-no-project"
        className="flex min-h-[calc(100vh-62px)] w-full items-center justify-center p-6"
      >
        <div className="max-w-md w-full bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-6 text-center space-y-4">
          <h1 className="text-lg font-semibold text-[#0F172A] dark:text-white">
            No Active Project Selected
          </h1>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
            Engineering calculations and historical verification records must be saved against a persisted project. Open or create a project before running shaft sizing or verification.
          </p>
          <button
            type="button"
            onClick={() => setActivePage('projects')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold"
          >
            <FolderOpen className="w-4 h-4" />
            <span>Open Projects</span>
          </button>
        </div>
      </div>
    );
  }

  const activeRunStatus = activeRun?.resultsSnapshot?.status || activeRun?.status || null;
  const activeRunWarnings: string[] = Array.isArray(activeRun?.resultsSnapshot?.warnings)
    ? activeRun!.resultsSnapshot.warnings
    : [];

  return (
    <div
      data-testid="engineering-page"
      className="p-4 sm:p-6 max-w-7xl mx-auto space-y-5 text-[#0F172A] dark:text-[#F0F4FA]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E2E8F0] dark:border-[#1E2D45]">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#2563EB] font-semibold">
            Engineering Workspace · Project {activeProject.name}
          </div>
          <h1 className="text-xl font-bold tracking-tight">
            Shaft Sizing &amp; Static Verification
          </h1>
        </div>

        <div className="flex items-center gap-2">
          {activeRunStatus && (
            <EngineeringStatus
              status={activeRunStatus}
              isStale={Boolean(activeRun?.isStale || activeRun?.isOutdated)}
              staleReasons={activeRun?.staleReasons}
            />
          )}
          <button
            type="button"
            onClick={() => refreshHistory()}
            disabled={historyLoading}
            className="px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-xs font-medium flex items-center gap-1.5 hover:border-[#2563EB] disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Main Workspace: Calculator + Server Result */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-start">
        <div className="xl:col-span-2 space-y-5">
          <ShaftDesignPanel
            projectId={activeProject.id}
            allMaterials={allMaterials}
            designRuns={designRuns}
            onSaved={prependDesignRun}
          />

          <ShaftStaticCalculatorPanel
            hasActiveProject={Boolean(activeProject)}
            allMaterials={allMaterials}
            form={form}
            submitting={submitting}
            structuredError={structuredError}
            onUpdateField={updateField}
            onSubmit={submitCalculation}
          />

          <EngineeringResultPanel
            activeRun={activeRun}
            cadModels={cadModels}
            reports={reports}
            generatingReportForId={generatingReportForId}
            reportError={reportError}
            onGenerateReport={createReportForRun}
            onOpenReportsPage={() => setActivePage('reports')}
            onOpenCadWorkspace={() => setActivePage('cad-workspace')}
          />
        </div>

        {/* Supporting Area: Persisted History + Scope/Assumptions */}
        <div className="space-y-5">
          <CalculationHistory
            runs={runs}
            activeRunId={activeRun?.id ?? null}
            loading={historyLoading}
            error={historyError}
            onSelectRun={setSelectedRunId}
          />

          <EngineeringAssumptions
            assumptions={activeRun?.assumptions}
            warnings={activeRunWarnings}
          />
        </div>
      </div>
    </div>
  );
}
