import React from 'react';
import { History, Loader2, AlertCircle } from 'lucide-react';
import type { AnalysisRunDTO } from '../../../types';
import EngineeringStatus from './EngineeringStatus';

interface CalculationHistoryProps {
  runs: AnalysisRunDTO[];
  activeRunId: string | null;
  loading: boolean;
  error: string | null;
  onSelectRun: (runId: string) => void;
}

function formatInputSummary(run: AnalysisRunDTO): string {
  const inp = run.inputsSnapshot || {};
  const parts: string[] = [];
  if (inp.torqueNmm !== undefined) parts.push(`T=${(Number(inp.torqueNmm) / 1000).toFixed(1)} N·m`);
  if (inp.bendingMomentNmm !== undefined) {
    parts.push(`M=${(Number(inp.bendingMomentNmm) / 1000).toFixed(1)} N·m`);
  }
  if (inp.diameterMm !== undefined && inp.diameterMm !== null) {
    parts.push(`d=${Number(inp.diameterMm).toFixed(1)} mm`);
  }
  if (inp.requiredSafetyFactor !== undefined) parts.push(`FoS≥${inp.requiredSafetyFactor}`);
  return parts.join(' · ') || run.calculationMethod || 'Shaft static analysis';
}

export default function CalculationHistory({
  runs,
  activeRunId,
  loading,
  error,
  onSelectRun,
}: CalculationHistoryProps) {
  return (
    <div
      data-testid="calculation-history-panel"
      className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-4 space-y-3"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A] dark:text-white">
          <History className="w-4 h-4 text-[#2563EB]" />
          <span>Persisted Calculation History ({runs.length})</span>
        </div>
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB]" />}
      </div>

      {error && (
        <div className="p-2.5 rounded-[6px] border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] text-[11px] font-mono flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!loading && !error && runs.length === 0 && (
        <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
          No persisted shaft static calculations exist for this project yet. Execute a calculation to save an immutable record.
        </p>
      )}

      {runs.length > 0 && (
        <div className="space-y-1.5 max-h-[320px] overflow-y-auto pr-1">
          {runs.map((run) => {
            const isSelected = run.id === activeRunId;
            const snapStatus = run.resultsSnapshot?.status || run.status;
            const timestamp = run.completedAt || run.startedAt;
            return (
              <button
                key={run.id}
                type="button"
                data-testid={`history-run-${run.id}`}
                onClick={() => onSelectRun(run.id)}
                className={`w-full text-left p-2.5 rounded-[8px] border transition-colors ${
                  isSelected
                    ? 'border-[#2563EB] bg-[#EFF6FF]/60 dark:bg-[#1E3A5F]/40'
                    : 'border-[#E2E8F0] dark:border-[#1E2D45] hover:bg-[#F8FAFC] dark:hover:bg-[#162236]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-mono font-semibold text-[#0F172A] dark:text-white">
                    {run.id}
                  </span>
                  <EngineeringStatus
                    status={snapStatus}
                    isStale={Boolean(run.isStale || run.isOutdated)}
                    staleReasons={run.staleReasons}
                  />
                </div>
                <div className="mt-1 text-[11px] font-mono text-[#475569] dark:text-[#94A3B8]">
                  {formatInputSummary(run)}
                </div>
                <div className="mt-0.5 text-[10px] font-mono text-[#64748B]">
                  {timestamp ? new Date(timestamp).toLocaleString() : 'Timestamp N/A'} ·{' '}
                  {run.calculationEngineVersion}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
