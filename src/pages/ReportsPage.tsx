import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import {
  FileText,
  Printer,
  Download,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  ShieldAlert,
  FileJson,
} from 'lucide-react';
import {
  fetchProjectReportsApi,
  generateProjectReportApi,
  downloadSavedReportFile,
  type SavedReportDTO,
} from '../services/workspaceApi';

export default function ReportsPage() {
  const { authUser, activeProject, persistedAnalyses, setActivePage } = useApp();

  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [generating, setGenerating] = useState(false);
  const [savedReports, setSavedReports] = useState<SavedReportDTO[]>([]);
  const [loadingReports, setLoadingReports] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const selectedRun = useMemo(() => {
    if (!persistedAnalyses || persistedAnalyses.length === 0) return null;
    if (selectedRunId) {
      const found = persistedAnalyses.find((r) => r.id === selectedRunId);
      if (found) return found;
    }
    return (
      persistedAnalyses.find((r) => r.analysisType === 'shaft_static_design') ||
      persistedAnalyses[0]
    );
  }, [persistedAnalyses, selectedRunId]);

  const loadReports = useCallback(async () => {
    if (!activeProject) {
      setSavedReports([]);
      return;
    }
    setLoadingReports(true);
    setReportError(null);
    try {
      const list = await fetchProjectReportsApi(activeProject.id);
      setSavedReports(list);
    } catch (err: any) {
      setReportError(err.message || 'Failed to load persisted reports');
    } finally {
      setLoadingReports(false);
    }
  }, [activeProject?.id]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const handleGenerateReport = async () => {
    if (!activeProject || !selectedRun) return;
    setGenerating(true);
    setReportError(null);
    try {
      const created = await generateProjectReportApi(activeProject.id, selectedRun.id);
      setSavedReports((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
    } catch (err: any) {
      setReportError(err.message || 'Failed to generate engineering report');
    } finally {
      setGenerating(false);
    }
  };

  const handleDownload = async (rpt: SavedReportDTO, format: 'pdf' | 'json') => {
    setDownloadingId(`${rpt.id}-${format}`);
    setReportError(null);
    try {
      const url = format === 'json' ? `${rpt.downloadUrl}?format=json` : rpt.downloadUrl;
      await downloadSavedReportFile(
        url,
        `Engineering-Report-${rpt.projectId}-v${rpt.version}.${format}`
      );
    } catch (err: any) {
      setReportError(err.message || `Failed to download ${format.toUpperCase()} report`);
    } finally {
      setDownloadingId(null);
    }
  };

  const canGenerate = Boolean(activeProject && selectedRun) && authUser?.role !== 'viewer';
  const resSnap = selectedRun?.resultsSnapshot || {};
  const matSnap = selectedRun?.materialSnapshot || {};
  const isStaticMvp = selectedRun?.analysisType === 'shaft_static_design';

  const statusText = isStaticMvp
    ? String(resSnap.status || selectedRun?.status || 'UNKNOWN')
    : String(selectedRun?.status || 'UNKNOWN').toUpperCase();

  const isPass = statusText === 'PASSED' || statusText === 'PASS';
  const isUnverified = statusText === 'UNVERIFIED';

  const stresses = resSnap.stresses || {};
  const sf = resSnap.safetyFactor || {};
  const norm = resSnap.normalizedInputs || {};
  const powerRel = resSnap.powerRelationship || null;
  const equationsUsed: Array<{ name: string; symbolic: string; substituted: string; result: string }> =
    Array.isArray(resSnap.equationsUsed) ? resSnap.equationsUsed : [];

  const actualFoSDisplay =
    typeof sf.actualSafetyFactor === 'number'
      ? `${sf.actualSafetyFactor.toFixed(5)}x`
      : sf.actualSafetyFactor?.unbounded
      ? 'Unbounded (zero applied stress)'
      : resSnap.combinedStress?.result?.factorOfSafety !== undefined
      ? `${Number(resSnap.combinedStress.result.factorOfSafety).toFixed(3)}x`
      : 'N/A';

  if (!activeProject) {
    return (
      <div
        data-testid="reports-no-project"
        className="flex min-h-[calc(100vh-62px)] w-full items-center justify-center p-6"
      >
        <div className="max-w-md w-full bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-6 text-center space-y-4">
          <h1 className="text-lg font-semibold text-[#0F172A] dark:text-white">No Active Project Selected</h1>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
            Reports are generated from a project's persisted calculations. Open or create a project
            before generating or viewing engineering reports.
          </p>
          <button
            type="button"
            onClick={() => setActivePage('projects')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold"
          >
            Open Projects
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 animate-fade-in max-w-5xl mx-auto space-y-6 bg-[#F2F4FA] dark:bg-[#111827] font-sans text-[#172033] dark:text-[#FFFFFF]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 pb-4 border-b border-[#D9DFED] dark:border-[#28344E] no-print">
        <div>
          <div className="text-xs font-mono uppercase tracking-wider text-[#315EDE] mb-1 font-bold">
            Authoritative Backend Reporting
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#172033] dark:text-[#FFFFFF] font-display">
            Engineering Calculation Reports
          </h1>
          <p className="text-xs text-[#64708A] font-medium mt-1">
            Generated strictly from immutable persisted analysis snapshots (PDF & JSON). Zero client-side recalculation.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canGenerate && (
            <button
              onClick={handleGenerateReport}
              disabled={generating}
              className="btn-primary text-xs font-semibold py-2 px-4 rounded-[8px] flex items-center gap-2 shadow-blueGlow cursor-pointer disabled:opacity-60"
            >
              {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
              <span>{generating ? 'Generating PDF & JSON...' : 'Generate Report (PDF + JSON)'}</span>
            </button>
          )}
          <button
            onClick={() => window.print()}
            className="btn-secondary text-xs font-semibold py-2 px-4 rounded-[8px] flex items-center gap-2 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>Print View</span>
          </button>
        </div>
      </div>

      {reportError && (
        <div className="p-3 rounded-[8px] border border-[#D45050]/40 bg-[#D45050]/10 text-[#D45050] text-xs font-medium flex items-center gap-2 no-print">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{reportError}</span>
        </div>
      )}

      {/* Source Analysis Selector */}
      {activeProject && persistedAnalyses.length > 0 && (
        <div className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-4 shadow-sm no-print space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <label className="text-xs font-semibold uppercase tracking-wider text-[#64708A]">
              Source Persisted Analysis Run
            </label>
            <select
              value={selectedRun?.id || ''}
              onChange={(e) => setSelectedRunId(e.target.value)}
              className="text-xs font-mono px-3 py-1.5 rounded-[8px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827] text-[#172033] dark:text-white"
            >
              {persistedAnalyses.map((run) => (
                <option key={run.id} value={run.id}>
                  {run.id} | {run.analysisType} | {run.resultsSnapshot?.status || run.status} |{' '}
                  {new Date(run.startedAt).toLocaleString()}
                  {run.isStale || run.isOutdated ? ' [STALE]' : ''}
                </option>
              ))}
            </select>
          </div>
          {(selectedRun?.isStale || selectedRun?.isOutdated) && (
            <div className="text-xs text-[#D97706] bg-[#FEF3C7] dark:bg-[#78350F]/30 border border-[#F59E0B]/40 rounded-[6px] p-2 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                This historical snapshot is <strong>STALE</strong> (
                {(selectedRun.staleReasons || ['PROJECT_INPUTS_UPDATED']).join(', ')}). Historical numbers remain
                immutable; run a new calculation if project inputs changed.
              </span>
            </div>
          )}
        </div>
      )}

      {/* Saved Reports Repository */}
      {activeProject && (
        <div className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-4 shadow-sm no-print">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-bold text-[#172033] dark:text-[#FFFFFF]">
              Saved Engineering Reports ({savedReports.length})
            </h2>
            {loadingReports && <Loader2 className="w-4 h-4 animate-spin text-[#315EDE]" />}
          </div>
          {savedReports.length === 0 ? (
            <p className="text-xs text-[#64708A]">
              No reports generated for this project yet. Select a persisted analysis run and click{' '}
              <strong>Generate Report (PDF + JSON)</strong>.
            </p>
          ) : (
            <div className="space-y-2">
              {savedReports.map((rpt) => (
                <div
                  key={rpt.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-[8px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827] text-xs"
                >
                  <div>
                    <div className="font-semibold text-[#172033] dark:text-[#FFFFFF]">
                      {rpt.reportNumber} — {rpt.reportName}
                    </div>
                    <div className="text-[11px] font-mono text-[#64708A]">
                      Run: {rpt.analysisRunId || 'N/A'} | Generated:{' '}
                      {new Date(rpt.generatedAt).toLocaleString()} | SHA-256:{' '}
                      {rpt.checksum ? `${rpt.checksum.slice(0, 12)}…` : 'N/A'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => handleDownload(rpt, 'pdf')}
                      disabled={downloadingId === `${rpt.id}-pdf`}
                      className="btn-secondary text-xs font-semibold py-1.5 px-3 rounded-[6px] flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      {downloadingId === `${rpt.id}-pdf` ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>PDF</span>
                    </button>
                    {rpt.jsonFileId && (
                      <button
                        onClick={() => handleDownload(rpt, 'json')}
                        disabled={downloadingId === `${rpt.id}-json`}
                        className="btn-secondary text-xs font-semibold py-1.5 px-3 rounded-[6px] flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        {downloadingId === `${rpt.id}-json` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileJson className="w-3.5 h-3.5" />
                        )}
                        <span>JSON</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Snapshot Preview */}
      {!selectedRun ? (
        <div className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-8 text-center space-y-3">
          <AlertTriangle className="w-8 h-8 text-[#D97706] mx-auto" />
          <h3 className="text-base font-bold">No Persisted Engineering Analysis Selected</h3>
          <p className="text-xs text-[#64708A] max-w-md mx-auto">
            Reports can only be generated from saved backend calculations. Run a deterministic shaft calculation first.
          </p>
          <button
            onClick={() => setActivePage('calculations')}
            className="btn-primary text-xs font-semibold py-2 px-4 rounded-[8px] cursor-pointer"
          >
            Go to Shaft Calculations
          </button>
        </div>
      ) : (
        <div className="print-document bg-white rounded-[8px] shadow-lg overflow-hidden text-neutral-900 border border-neutral-300 font-sans">
          <div className="border-b-2 border-neutral-800 p-6 bg-neutral-50 flex flex-col sm:flex-row justify-between gap-4">
            <div>
              <div className="text-[10px] font-mono uppercase tracking-widest text-neutral-500 font-semibold mb-1">
                QUANTUM MECHAI // IMMUTABLE ANALYSIS SNAPSHOT PREVIEW
              </div>
              <h2 className="text-xl font-bold text-neutral-950 font-mono">
                {activeProject?.name || 'Project'} — {selectedRun.analysisType}
              </h2>
              <p className="text-xs font-mono text-neutral-600 mt-1">
                Run ID: {selectedRun.id} | Solver: {resSnap.solverName || 'engine'} v
                {resSnap.solverVersion || selectedRun.calculationEngineVersion}
              </p>
            </div>
            <div className="text-xs font-mono border border-neutral-300 bg-white p-3 rounded-[4px] flex items-center gap-2 self-start">
              {isPass ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              ) : isUnverified ? (
                <ShieldAlert className="w-4 h-4 text-amber-600" />
              ) : (
                <XCircle className="w-4 h-4 text-rose-600" />
              )}
              <span className="font-bold">{statusText}</span>
            </div>
          </div>

          <div className="p-6 space-y-6 text-xs font-mono">
            <section className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-[4px]">
                <div className="text-[10px] text-neutral-500">Bending Stress (sigma_b)</div>
                <div className="font-bold text-sm">
                  {Number(stresses.bendingStressMPa ?? resSnap.bending?.result?.bendingStressMPa ?? 0).toFixed(4)} MPa
                </div>
              </div>
              <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-[4px]">
                <div className="text-[10px] text-neutral-500">Torsional Shear (tau_max)</div>
                <div className="font-bold text-sm">
                  {Number(stresses.torsionalShearStressMPa ?? resSnap.torsion?.result?.shearStressMPa ?? 0).toFixed(4)} MPa
                </div>
              </div>
              <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-[4px]">
                <div className="text-[10px] text-neutral-500">von Mises Stress (sigma_vm)</div>
                <div className="font-bold text-sm">
                  {Number(stresses.vonMisesStressMPa ?? resSnap.combinedStress?.result?.equivalentStressMPa ?? 0).toFixed(4)} MPa
                </div>
              </div>
              <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-[4px]">
                <div className="text-[10px] text-neutral-500">Actual Factor of Safety</div>
                <div className="font-bold text-sm">{actualFoSDisplay}</div>
              </div>
            </section>

            {isStaticMvp && (
              <section className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-[4px]">
                  <div className="text-[10px] text-neutral-500">Theoretical Min Diameter</div>
                  <div className="font-bold">
                    {resSnap.theoreticalMinDiameterMm !== null && resSnap.theoreticalMinDiameterMm !== undefined
                      ? `${Number(resSnap.theoreticalMinDiameterMm).toFixed(5)} mm`
                      : 'N/A'}
                  </div>
                </div>
                <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-[4px]">
                  <div className="text-[10px] text-neutral-500">Selected / Verified Diameter</div>
                  <div className="font-bold">
                    {resSnap.selectedDiameterMm ? `${resSnap.selectedDiameterMm} mm` : 'Sizing only'} (Verified:{' '}
                    {resSnap.verifiedDiameterMm ? `${resSnap.verifiedDiameterMm} mm` : 'No'})
                  </div>
                </div>
                <div className="p-3 bg-neutral-50 border border-neutral-200 rounded-[4px]">
                  <div className="text-[10px] text-neutral-500">Power (P = 2*pi*n*T/60)</div>
                  <div className="font-bold">
                    {powerRel ? `${Number(powerRel.calculatedPowerKW).toFixed(5)} kW` : 'Speed not supplied'}
                  </div>
                </div>
              </section>
            )}

            <section className="p-3 bg-neutral-50 border border-neutral-200 rounded-[4px] space-y-1">
              <div className="font-bold uppercase text-neutral-700">Material Snapshot & Provenance</div>
              <div>
                Name: <strong>{matSnap.name || 'Unspecified'}</strong> | Sy ={' '}
                <strong>{matSnap.yieldStrength ?? matSnap.yieldStrengthMPa ?? norm.yieldStrengthMPa ?? 'N/A'} MPa</strong>
              </div>
              <div>
                Provenance: <strong>{matSnap.provenance || 'UNVERIFIED'}</strong> | Source:{' '}
                {matSnap.sourceDocument || matSnap.specification || 'None recorded'}
              </div>
            </section>

            {equationsUsed.length > 0 && (
              <section className="space-y-1.5">
                <div className="font-bold uppercase text-neutral-700">Governing Equations & Substitutions</div>
                {equationsUsed.map((eq, i) => (
                  <div key={i} className="p-2 bg-neutral-50 border border-neutral-200 rounded-[4px]">
                    <div className="font-semibold">{eq.name}: {eq.symbolic}</div>
                    <div className="text-neutral-600">{eq.substituted} = <strong>{eq.result}</strong></div>
                  </div>
                ))}
              </section>
            )}

            {Array.isArray(resSnap.limitations) && resSnap.limitations.length > 0 && (
              <section className="p-3 bg-amber-50 border border-amber-200 rounded-[4px] space-y-1 text-neutral-800">
                <div className="font-bold uppercase">Model Limitations & Disclaimer</div>
                {resSnap.limitations.map((lim: string, i: number) => (
                  <div key={i}>• {lim}</div>
                ))}
                {resSnap.disclaimer && <div className="pt-1 font-semibold">{resSnap.disclaimer}</div>}
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
