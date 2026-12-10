import React from 'react';
import { Box, Download, FileText, Loader2, ShieldCheck, ShieldAlert } from 'lucide-react';
import type { AnalysisRunDTO } from '../../../types';
import type { SavedReportDTO } from '../../../services/workspaceApi';
import type { CadModelDTO } from '../../../services/cadModelsApi';
import EngineeringStatus from './EngineeringStatus';
import { downloadSavedReportFile } from '../services/engineeringApi';

interface EngineeringResultPanelProps {
  activeRun: AnalysisRunDTO | null;
  cadModels: CadModelDTO[];
  reports: SavedReportDTO[];
  generatingReportForId: string | null;
  reportError: string | null;
  onGenerateReport: (analysisRunId: string) => Promise<SavedReportDTO | null>;
  onOpenReportsPage: () => void;
  onOpenCadWorkspace: () => void;
}

function formatMetric(val: unknown, suffix = '', digits = 4): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  return `${val.toFixed(digits)}${suffix ? ` ${suffix}` : ''}`;
}

export default function EngineeringResultPanel({
  activeRun,
  cadModels,
  reports,
  generatingReportForId,
  reportError,
  onGenerateReport,
  onOpenReportsPage,
  onOpenCadWorkspace,
}: EngineeringResultPanelProps) {
  if (!activeRun) {
    return (
      <div
        data-testid="engineering-result-empty"
        className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-5 text-xs text-[#64748B] dark:text-[#94A3B8]"
      >
        No server-verified calculation selected. Submit shaft parameters above or choose a saved run from history.
      </div>
    );
  }

  const snap = activeRun.resultsSnapshot || {};
  const inp = activeRun.inputsSnapshot || {};
  const mat = activeRun.materialSnapshot || {};
  const isStale = Boolean(activeRun.isStale || activeRun.isOutdated);
  const runStatus = snap.status || activeRun.status;
  const timestamp = activeRun.completedAt || activeRun.startedAt;

  const associatedReport = reports.find((r) => r.analysisRunId === activeRun.id) || null;
  const latestCad = cadModels[0] || null;
  const isMaterialVerified =
    mat.dataQualityStatus === 'verified' || mat.provenance === 'DATABASE_VERIFIED';

  const actualFosDisplay =
    typeof snap.safetyFactor?.actualSafetyFactor === 'number'
      ? `${snap.safetyFactor.actualSafetyFactor.toFixed(4)}x`
      : snap.safetyFactor?.actualSafetyFactor?.unbounded
        ? 'Unbounded'
        : 'N/A';

  const requiredFosDisplay =
    typeof inp.requiredSafetyFactor === 'number'
      ? `${inp.requiredSafetyFactor.toFixed(2)}x`
      : typeof snap.safetyFactor?.requiredSafetyFactor === 'number'
        ? `${snap.safetyFactor.requiredSafetyFactor.toFixed(2)}x`
        : 'N/A';

  const powerKw =
    snap.powerConsistency?.powerKw ??
    inp.powerKw ??
    (typeof inp.powerW === 'number' ? inp.powerW / 1000 : undefined);

  return (
    <div
      data-testid="engineering-result-panel"
      className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-5 space-y-4"
    >
      {/* Result Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono font-bold text-[#0F172A] dark:text-white">
              Run {activeRun.id}
            </span>
            <EngineeringStatus
              status={runStatus}
              isStale={isStale}
              staleReasons={activeRun.staleReasons}
            />
          </div>
          <div className="text-[11px] font-mono text-[#64748B]">
            Solver: {activeRun.calculationEngineVersion} ·{' '}
            {timestamp ? new Date(timestamp).toLocaleString() : 'N/A'}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {associatedReport ? (
            <>
              <button
                type="button"
                onClick={() =>
                  downloadSavedReportFile(
                    `/api/projects/${encodeURIComponent(activeRun.projectId)}/reports/${encodeURIComponent(associatedReport.id)}/download`,
                    `${associatedReport.reportNumber}.pdf`
                  )
                }
                className="px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-xs font-medium flex items-center gap-1.5 hover:border-[#2563EB]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{associatedReport.reportNumber} (PDF)</span>
              </button>
              <button
                type="button"
                onClick={onOpenReportsPage}
                className="px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-xs font-medium flex items-center gap-1.5 hover:border-[#2563EB]"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Reports</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="generate-analysis-report-btn"
              onClick={() => onGenerateReport(activeRun.id)}
              disabled={generatingReportForId === activeRun.id}
              className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
            >
              {generatingReportForId === activeRun.id ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileText className="w-3.5 h-3.5" />
              )}
              <span>Generate Report</span>
            </button>
          )}
        </div>
      </div>

      {reportError && (
        <div className="p-2.5 rounded-[6px] border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] text-[11px] font-mono">
          {reportError}
        </div>
      )}

      {/* Server-Authoritative Metrics Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs font-mono">
        <div className="p-2.5 rounded-[8px] bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#E2E8F0] dark:border-[#1E2D45]">
          <div className="text-[10px] text-[#64748B]">d_min (Theoretical)</div>
          <div className="font-bold text-[#0F172A] dark:text-white mt-0.5">
            {formatMetric(snap.theoreticalMinDiameterMm, 'mm')}
          </div>
        </div>
        <div className="p-2.5 rounded-[8px] bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#E2E8F0] dark:border-[#1E2D45]">
          <div className="text-[10px] text-[#64748B]">Bending (sigma_b)</div>
          <div className="font-bold text-[#0F172A] dark:text-white mt-0.5">
            {snap.stresses ? formatMetric(snap.stresses.bendingStressMPa, 'MPa') : 'Sizing only'}
          </div>
        </div>
        <div className="p-2.5 rounded-[8px] bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#E2E8F0] dark:border-[#1E2D45]">
          <div className="text-[10px] text-[#64748B]">Torsion (tau_max)</div>
          <div className="font-bold text-[#0F172A] dark:text-white mt-0.5">
            {snap.stresses
              ? formatMetric(snap.stresses.torsionalShearStressMPa, 'MPa')
              : 'Sizing only'}
          </div>
        </div>
        <div className="p-2.5 rounded-[8px] bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#E2E8F0] dark:border-[#1E2D45]">
          <div className="text-[10px] text-[#64748B]">von Mises (sigma_vm)</div>
          <div className="font-bold text-[#0F172A] dark:text-white mt-0.5">
            {snap.stresses ? formatMetric(snap.stresses.vonMisesStressMPa, 'MPa') : 'Sizing only'}
          </div>
        </div>
        <div className="p-2.5 rounded-[8px] bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#E2E8F0] dark:border-[#1E2D45]">
          <div className="text-[10px] text-[#64748B]">Actual / Req FoS</div>
          <div className="font-bold text-[#0F172A] dark:text-white mt-0.5">
            {actualFosDisplay} / {requiredFosDisplay}
          </div>
        </div>
        <div className="p-2.5 rounded-[8px] bg-[#F8FAFC] dark:bg-[#0D1526] border border-[#E2E8F0] dark:border-[#1E2D45]">
          <div className="text-[10px] text-[#64748B]">Power / Torque</div>
          <div className="font-bold text-[#0F172A] dark:text-white mt-0.5">
            {typeof powerKw === 'number' ? `${powerKw.toFixed(3)} kW` : 'Speed N/A'}
          </div>
          <div className="text-[10px] text-[#64748B]">
            {typeof inp.torqueNmm === 'number'
              ? `T=${(inp.torqueNmm / 1000).toFixed(2)} N·m`
              : ''}
          </div>
        </div>
      </div>

      {/* Immutable Material Snapshot & Provenance */}
      <div
        data-testid="material-provenance-snapshot"
        className="p-3 rounded-[8px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526] flex flex-wrap items-center justify-between gap-2 text-xs"
      >
        <div className="flex items-center gap-2">
          {isMaterialVerified ? (
            <ShieldCheck className="w-4 h-4 text-[#16A34A] shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-[#D97706] shrink-0" />
          )}
          <div>
            <div className="font-semibold text-[#0F172A] dark:text-white">
              Material Snapshot: {mat.name || 'Unknown'} (Sy ={' '}
              {mat.yieldStrengthMPa ?? mat.yieldStrength ?? 'N/A'} MPa)
            </div>
            <div className="text-[11px] font-mono text-[#64748B]">
              Provenance: {mat.provenance || 'UNVERIFIED'} · Basis:{' '}
              {mat.propertyBasis || 'unspecified'} · Source:{' '}
              {mat.sourceDocument || mat.sourceIdentifier || mat.specification || 'None'}
            </div>
          </div>
        </div>
        <span
          className={`px-2 py-0.5 rounded font-mono text-[10px] font-bold ${
            isMaterialVerified
              ? 'bg-[#DCFCE7] text-[#166534]'
              : 'bg-[#FEF3C7] text-[#92400E]'
          }`}
        >
          {isMaterialVerified ? 'VERIFIED' : 'UNVERIFIED'}
        </span>
      </div>

      {/* CAD Revision Relationship (without claiming calculation validates CAD) */}
      <div className="p-3 rounded-[8px] border border-[#E2E8F0] dark:border-[#1E2D45] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <Box className="w-4 h-4 text-[#2563EB] shrink-0" />
          <div>
            <div className="font-medium text-[#0F172A] dark:text-white">
              {latestCad
                ? `Latest CAD Revision: ${latestCad.revisionCode} (${latestCad.validationStatus})`
                : 'No persisted CAD B-Rep revision for this project yet.'}
            </div>
            <div className="text-[11px] text-[#64748B]">
              {latestCad && (latestCad.status === 'STALE' || latestCad.analysisRunId !== activeRun.id)
                ? 'Latest CAD revision is stale or linked to a different analysis run.'
                : 'Static stress verification does not validate 3D B-Rep manufacturability or clearances.'}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenCadWorkspace}
          className="px-2.5 py-1 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-[11px] font-medium hover:border-[#2563EB]"
        >
          Open 3D CAD Workspace
        </button>
      </div>
    </div>
  );
}
