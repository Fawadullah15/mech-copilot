import React from 'react';
import {
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { downloadSavedReportFile, type MvpCopilotTurnResponse } from '../services/copilotApi';

interface CopilotActionCardProps {
  activeDraft: any | null;
  generatedReport: MvpCopilotTurnResponse['generatedReport'];
  confirming: boolean;
  onConfirmDraft: () => void;
}

export default function CopilotActionCard({
  activeDraft,
  generatedReport,
  confirming,
  onConfirmDraft,
}: CopilotActionCardProps) {
  return (
    <>
      {/* Requirement Review Card & Confirmation Gate */}
      {activeDraft && activeDraft.validationStatus === 'VALID' && !activeDraft.confirmedAt && (
        <div
          data-testid="mvp-requirement-review-card"
          className="p-3 rounded-[8px] border-2 border-[#2563EB] bg-[#EFF6FF] dark:bg-[#172554]/40 space-y-2"
        >
          <div className="font-bold text-[#1E40AF] dark:text-[#93C5FD] flex items-center gap-1.5">
            <ShieldAlert size={14} />
            Requirements Review &amp; Confirmation Required
          </div>
          <div className="font-mono text-[11px] space-y-0.5">
            <div>Operation: {activeDraft.operation} | Solid Circular Static</div>
            <div>
              Torque:{' '}
              {activeDraft.normalized?.torqueNmm !== undefined
                ? `${(activeDraft.normalized.torqueNmm / 1000).toFixed(3)} N·m`
                : 'N/A'}{' '}
              | Moment:{' '}
              {activeDraft.normalized?.bendingMomentNmm !== undefined
                ? `${(activeDraft.normalized.bendingMomentNmm / 1000).toFixed(3)} N·m`
                : 'N/A'}
            </div>
            <div>
              Material: {activeDraft.materialProvenance?.name} (Sy=
              {activeDraft.materialProvenance?.yieldStrengthMPa} MPa,{' '}
              {activeDraft.materialProvenance?.provenance})
            </div>
            <div>Required FoS: {activeDraft.normalized?.requiredSafetyFactor}x</div>
          </div>
          <button
            type="button"
            data-testid="mvp-confirm-run-btn"
            onClick={onConfirmDraft}
            disabled={confirming}
            className="w-full py-2 px-3 rounded-[6px] bg-[#2563EB] text-white font-semibold hover:bg-[#1D4ED8] flex items-center justify-center gap-1.5 disabled:opacity-60"
          >
            {confirming ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <CheckCircle2 size={13} />
            )}
            <span>
              {confirming
                ? 'Running Deterministic Analysis...'
                : 'Confirm Requirements and Run Analysis'}
            </span>
          </button>
        </div>
      )}

      {/* Generated Report Downloads */}
      {generatedReport && (
        <div
          data-testid="mvp-generated-report-card"
          className="p-2.5 rounded-[8px] border border-[#10B981]/40 bg-[#ECFDF5] dark:bg-[#064E3B]/30 flex items-center justify-between gap-2 text-[11px]"
        >
          <div className="flex items-center gap-1.5 font-semibold text-[#065F46] dark:text-[#6EE7B7]">
            <FileText size={13} />
            <span>{generatedReport.reportNumber}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                downloadSavedReportFile(
                  generatedReport.pdfDownloadUrl,
                  `${generatedReport.reportNumber}.pdf`
                )
              }
              className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#10B981]/40 flex items-center gap-1"
            >
              <Download size={11} /> PDF
            </button>
            <button
              type="button"
              onClick={() =>
                downloadSavedReportFile(
                  generatedReport.jsonDownloadUrl,
                  `${generatedReport.reportNumber}.json`
                )
              }
              className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#10B981]/40 flex items-center gap-1"
            >
              <Download size={11} /> JSON
            </button>
          </div>
        </div>
      )}
    </>
  );
}
