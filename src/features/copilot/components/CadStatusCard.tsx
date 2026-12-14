import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Box, Download, FileText, Loader2 } from 'lucide-react';
import { downloadSavedReportFile, type MvpCopilotTurnResponse } from '../services/copilotApi';
import { downloadCadModelStepApi, downloadCadModelStlApi } from '../../../services/cadModelsApi';

type GeneratedCadModel = NonNullable<MvpCopilotTurnResponse['generatedCadModel']>;

interface CadStatusCardProps {
  model: GeneratedCadModel;
  projectId: string | null;
  /** True when the model came from manual dimensions rather than a validated analysis. */
  manualDimensions: boolean;
  onOpenCadWorkspace: () => void;
  onOpenReports: () => void;
}

const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'SUPERSEDED', 'VALIDATED']);

export default function CadStatusCard({
  model,
  projectId,
  manualDimensions,
  onOpenCadWorkspace,
  onOpenReports,
}: CadStatusCardProps) {
  const [jobStatus, setJobStatus] = useState<string>(
    (model as any).jobStatus || model.validationStatus || 'SUCCEEDED'
  );
  const [jobError, setJobError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const modelId = (model as any).cadModelId || (model as any).id;

  useEffect(() => {
    setJobStatus((model as any).jobStatus || model.validationStatus || 'SUCCEEDED');
    setJobError(null);
    if (!projectId || !modelId) return;
    const initial = String((model as any).jobStatus || '').toUpperCase();
    if (initial !== 'QUEUED' && initial !== 'RUNNING') return;

    let cancelled = false;
    const poll = async () => {
      try {
        const { fetchCadJobModelApi } = await import('../../../components/cad/cadJobApi');
        const fresh: any = await fetchCadJobModelApi(projectId, modelId);
        if (cancelled) return;
        const status = String(fresh.jobStatus || fresh.validationStatus || '').toUpperCase();
        setJobStatus(status || jobStatus);
        if (fresh.jobError) setJobError(String(fresh.jobError));
        if (TERMINAL.has(status)) {
          if (pollRef.current) window.clearInterval(pollRef.current);
          pollRef.current = null;
        }
      } catch {
        // Keep last known status; polling continues until terminal or unmount.
      }
    };
    pollRef.current = window.setInterval(poll, 1500);
    void poll();
    return () => {
      cancelled = true;
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, modelId]);

  const inProgress = jobStatus === 'QUEUED' || jobStatus === 'RUNNING';
  const failed = jobStatus === 'FAILED';

  const handleDownload = async (kind: 'step' | 'stl') => {
    if (!projectId || !modelId) return;
    setDownloading(kind);
    try {
      const filename = `shaft-${model.revisionCode}.${kind}`;
      if (kind === 'step') await downloadCadModelStepApi(projectId, modelId, filename);
      else await downloadCadModelStlApi(projectId, modelId, filename);
    } catch {
      // Fall back to the URL carried by the turn response.
      const url = kind === 'step' ? model.stepDownloadUrl : model.stlDownloadUrl;
      if (url) await downloadSavedReportFile(url, `shaft-${model.revisionCode}.${kind}`);
    } finally {
      setDownloading(null);
    }
  };

  return (
    <section
      data-testid="copilot-cad-status-card"
      className="rounded-[8px] border border-[#3B82F6]/40 bg-[#EFF6FF] dark:bg-[#1E3A8A]/20 p-3 space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-[#1D4ED8] dark:text-[#93C5FD]">
          <Box size={13} />
          CAD Model {model.revisionCode}
        </div>
        <span
          data-testid="copilot-cad-job-status"
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono ${
            failed
              ? 'bg-[#FEF2F2] text-[#DC2626]'
              : inProgress
                ? 'bg-[#FFFBEB] text-[#B45309]'
                : 'bg-[#ECFDF5] text-[#047857]'
          }`}
        >
          {inProgress && <Loader2 size={10} className="animate-spin" />}
          {jobStatus}
        </span>
      </div>

      <div className="text-[11px] text-[#475569] dark:text-[#CBD5E1] space-y-0.5">
        <div>
          Geometry validation: <span className="font-mono">{model.validationStatus}</span>
          {model.volumeMm3 ? ` · Volume ${Number(model.volumeMm3).toFixed(1)} mm³` : ''}
        </div>
        {manualDimensions && (
          <div className="flex items-center gap-1 text-[#B45309]">
            <AlertTriangle size={11} /> Manual dimensions — not mechanically verified
          </div>
        )}
        {failed && jobError && <div className="text-[#DC2626]">Generation failed: {jobError}</div>}
        {Array.isArray(model.warnings) &&
          model.warnings.map((w, i) => (
            <div key={i} className="text-[#B45309]">
              ⚠ {w}
            </div>
          ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenCadWorkspace}
          className="px-2 py-1 rounded bg-[#2563EB] text-white text-[11px] font-medium flex items-center gap-1"
        >
          <Box size={11} /> Open CAD Workspace
        </button>
        <button
          type="button"
          onClick={() => void handleDownload('step')}
          disabled={inProgress || failed || downloading !== null}
          title={inProgress ? 'Available when generation completes' : 'Download STEP'}
          className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#3B82F6]/40 text-[11px] flex items-center gap-1 disabled:opacity-50"
        >
          <Download size={11} /> STEP
        </button>
        <button
          type="button"
          onClick={() => void handleDownload('stl')}
          disabled={inProgress || failed || downloading !== null || !model.stlDownloadUrl}
          title={!model.stlDownloadUrl ? 'STL not available for this model' : 'Download STL'}
          className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#3B82F6]/40 text-[11px] flex items-center gap-1 disabled:opacity-50"
        >
          <Download size={11} /> STL
        </button>
        <button
          type="button"
          onClick={onOpenReports}
          className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#CBD5E1] dark:border-[#334155] text-[11px] flex items-center gap-1"
        >
          <FileText size={11} /> View report summary
        </button>
      </div>
    </section>
  );
}
