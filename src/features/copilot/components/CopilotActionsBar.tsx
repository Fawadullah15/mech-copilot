import React, { useEffect, useState } from 'react';
import { Box, Calculator, FolderOpen, GitCompareArrows, Loader2, Play } from 'lucide-react';
import {
  compareShaftDesignRunsApi,
  fetchProjectEngineeringHistory,
} from '../../engineering/services/engineeringApi';
import { formatNumber } from '../services/copilotUiHelpers';

interface CopilotActionsBarProps {
  projectId: string | null;
  hasValidSavedRun: boolean;
  hasDraftToConfirm: boolean;
  loading: boolean;
  onRunAnalysis: () => void;
  onGenerateCad: () => void;
  onViewCalculations: () => void;
  onViewProject: () => void;
}

interface CompareRow {
  field: string;
  left: string;
  right: string;
  delta: string;
}

function shapeCompareRows(data: any): CompareRow[] {
  const rows = Array.isArray(data?.rows) ? data.rows : Array.isArray(data?.comparison) ? data.comparison : [];
  return rows.map((r: any) => ({
    field: String(r.field ?? r.label ?? ''),
    left: typeof r.left === 'number' ? formatNumber(r.left, 3) : String(r.left ?? '—'),
    right: typeof r.right === 'number' ? formatNumber(r.right, 3) : String(r.right ?? '—'),
    delta:
      typeof r.delta === 'number'
        ? `${r.delta >= 0 ? '+' : ''}${formatNumber(r.delta, 3)}${typeof r.deltaPercent === 'number' ? ` (${formatNumber(r.deltaPercent, 1)}%)` : ''}`
        : String(r.delta ?? '—'),
  }));
}

export default function CopilotActionsBar({
  projectId,
  hasValidSavedRun,
  hasDraftToConfirm,
  loading,
  onRunAnalysis,
  onGenerateCad,
  onViewCalculations,
  onViewProject,
}: CopilotActionsBarProps) {
  const [compareOpen, setCompareOpen] = useState(false);
  const [runs, setRuns] = useState<any[]>([]);
  const [leftId, setLeftId] = useState('');
  const [rightId, setRightId] = useState('');
  const [compareRows, setCompareRows] = useState<CompareRow[]>([]);
  const [verdict, setVerdict] = useState<string | null>(null);
  const [compareBusy, setCompareBusy] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  useEffect(() => {
    if (!compareOpen || !projectId) return;
    let cancelled = false;
    fetchProjectEngineeringHistory(projectId)
      .then((history) => {
        if (cancelled) return;
        const designRuns = (history.analyses || []).filter((r: any) => r.analysisType === 'shaft_design');
        setRuns(designRuns);
        if (designRuns.length >= 2) {
          setLeftId(designRuns[1].id);
          setRightId(designRuns[0].id);
        }
      })
      .catch((err: any) => {
        if (!cancelled) setCompareError(err?.message || 'Failed to load saved calculations.');
      });
    return () => {
      cancelled = true;
    };
  }, [compareOpen, projectId]);

  const runCompare = async () => {
    if (!projectId || !leftId || !rightId || leftId === rightId) return;
    setCompareBusy(true);
    setCompareError(null);
    try {
      const data = await compareShaftDesignRunsApi(projectId, leftId, rightId);
      setCompareRows(shapeCompareRows(data));
      setVerdict(typeof data?.verdict === 'string' ? data.verdict : null);
    } catch (err: any) {
      setCompareError(err?.message || 'Comparison failed.');
    } finally {
      setCompareBusy(false);
    }
  };

  const noProjectReason = !projectId ? 'Select or create a project for saved analysis and CAD' : null;
  const runReason =
    noProjectReason ??
    (loading
      ? 'A copilot turn is already running'
      : !hasDraftToConfirm && !hasValidSavedRun
        ? 'Provide shaft requirements first — the copilot will ask for missing inputs'
        : null);
  const cadReason =
    noProjectReason ??
    (loading ? 'A copilot turn is already running' : !hasValidSavedRun ? 'Run and save a valid shaft analysis first' : null);
  const compareReason =
    noProjectReason ?? (!hasValidSavedRun ? 'Save at least two shaft analyses to compare revisions' : null);

  const btn =
    'px-2 py-1.5 rounded-[6px] border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A] text-[11px] font-medium flex items-center gap-1 disabled:opacity-50 hover:border-[#2563EB]';

  return (
    <section
      data-testid="copilot-actions-bar"
      className="rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-white dark:bg-[#0F172A] p-3 space-y-2"
    >
      <div className="font-semibold text-[#0F172A] dark:text-white">Engineering Actions</div>
      {noProjectReason && <p className="text-[11px] text-[#B45309]">{noProjectReason}. General engineering questions are still answered.</p>}
      <div className="flex flex-wrap gap-1.5">
        <button type="button" data-testid="copilot-action-run" onClick={onRunAnalysis} disabled={Boolean(runReason)} title={runReason ?? 'Run the deterministic shaft analysis'} className={btn}>
          <Play size={11} /> Run shaft analysis
        </button>
        <button type="button" data-testid="copilot-action-cad" onClick={onGenerateCad} disabled={Boolean(cadReason)} title={cadReason ?? 'Generate CAD from the saved analysis'} className={btn}>
          <Box size={11} /> Generate CAD
        </button>
        <button type="button" data-testid="copilot-action-details" onClick={onViewCalculations} disabled={Boolean(noProjectReason)} title={noProjectReason ?? 'Open the Engineering workspace'} className={btn}>
          <Calculator size={11} /> View calculation details
        </button>
        <button
          type="button"
          data-testid="copilot-action-compare"
          onClick={() => setCompareOpen((v) => !v)}
          disabled={Boolean(compareReason)}
          title={compareReason ?? 'Compare two saved shaft design revisions'}
          className={btn}
        >
          <GitCompareArrows size={11} /> Compare revisions
        </button>
        <button type="button" data-testid="copilot-action-project" onClick={onViewProject} disabled={Boolean(noProjectReason)} title={noProjectReason ?? 'Open the project workspace'} className={btn}>
          <FolderOpen size={11} /> View project calculations
        </button>
      </div>

      {compareOpen && (
        <div data-testid="copilot-compare-picker" className="space-y-2 border-t border-[#F1F5F9] dark:border-[#1E293B] pt-2">
          {runs.length < 2 ? (
            <p className="text-[11px] text-[#64748B]">At least two saved shaft design runs are required to compare.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={leftId}
                  onChange={(e) => setLeftId(e.target.value)}
                  className="text-[11px] px-1.5 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
                  aria-label="Earlier revision"
                >
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id.slice(0, 10)} · {r.status} · {new Date(r.startedAt || r.createdAt || Date.now()).toLocaleDateString()}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] text-[#64748B]">vs</span>
                <select
                  value={rightId}
                  onChange={(e) => setRightId(e.target.value)}
                  className="text-[11px] px-1.5 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A]"
                  aria-label="Later revision"
                >
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id.slice(0, 10)} · {r.status} · {new Date(r.startedAt || r.createdAt || Date.now()).toLocaleDateString()}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void runCompare()}
                  disabled={compareBusy || !leftId || !rightId || leftId === rightId}
                  className="px-2 py-1 rounded bg-[#2563EB] text-white text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
                >
                  {compareBusy ? <Loader2 size={11} className="animate-spin" /> : <GitCompareArrows size={11} />} Compare
                </button>
              </div>
              {compareError && <p className="text-[11px] text-[#DC2626]">{compareError}</p>}
              {compareRows.length > 0 && (
                <table className="w-full text-[11px]">
                  <thead>
                    <tr className="text-left text-[#64748B]">
                      <th className="py-1 pr-2 font-medium">Field</th>
                      <th className="py-1 pr-2 font-medium">Earlier</th>
                      <th className="py-1 pr-2 font-medium">Later</th>
                      <th className="py-1 font-medium">Δ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F5F9] dark:divide-[#1E293B] font-mono">
                    {compareRows.map((r) => (
                      <tr key={r.field}>
                        <td className="py-1 pr-2 font-sans">{r.field}</td>
                        <td className="py-1 pr-2">{r.left}</td>
                        <td className="py-1 pr-2">{r.right}</td>
                        <td className="py-1">{r.delta}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {verdict && <p className="text-[11px] text-[#334155] dark:text-[#CBD5E1]">{verdict}</p>}
            </>
          )}
        </div>
      )}
    </section>
  );
}
