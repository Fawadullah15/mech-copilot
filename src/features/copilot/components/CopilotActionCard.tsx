import React from 'react';
import {
  Box,
  Calculator,
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { downloadSavedReportFile, type MvpCopilotTurnResponse } from '../services/copilotApi';

interface CopilotActionCardProps {
  activeDraft: any | null;
  calcResult: any | null;
  generatedCadModel: MvpCopilotTurnResponse['generatedCadModel'];
  generatedReport: MvpCopilotTurnResponse['generatedReport'];
  confirming: boolean;
  onConfirmDraft: () => void;
  onNavigateEngineering: () => void;
  onNavigateReports: () => void;
  onNavigateCadWorkspace: () => void;
}

export default function CopilotActionCard({
  activeDraft,
  calcResult,
  generatedCadModel,
  generatedReport,
  confirming,
  onConfirmDraft,
  onNavigateEngineering,
  onNavigateReports,
  onNavigateCadWorkspace,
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

      {/* Persisted Calculation Summary */}
      {calcResult && (
        <div
          data-testid="mvp-calc-result-card"
          className="p-3 rounded-[8px] border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A] font-mono text-[11px] space-y-1.5"
        >
          <div className="font-bold flex items-center justify-between">
            <span>Result: {calcResult.status}</span>
            <span>d_min = {Number(calcResult.theoreticalMinDiameterMm ?? 0).toFixed(4)} mm</span>
          </div>
          {calcResult.stresses && (
            <div>
              sigma_vm = {Number(calcResult.stresses.vonMisesStressMPa).toFixed(4)} MPa | FoS ={' '}
              {typeof calcResult.safetyFactor?.actualSafetyFactor === 'number'
                ? calcResult.safetyFactor.actualSafetyFactor.toFixed(4)
                : 'Unbounded'}
            </div>
          )}
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={onNavigateEngineering}
              className="text-[10px] text-[#2563EB] hover:underline flex items-center gap-1"
            >
              <Calculator size={11} /> View in Engineering
            </button>
            <button
              type="button"
              onClick={onNavigateReports}
              className="text-[10px] text-[#2563EB] hover:underline flex items-center gap-1"
            >
              <FileText size={11} /> Open Reports
            </button>
          </div>
        </div>
      )}

      {/* Generated CAD Model Card */}
      {generatedCadModel && (
        <div
          data-testid="mvp-generated-cad-card"
          className="p-2.5 rounded-[8px] border border-[#3B82F6]/40 bg-[#EFF6FF] dark:bg-[#1E3A8A]/30 flex flex-col gap-1.5 text-[11px]"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-[#1D4ED8] dark:text-[#93C5FD]">
              <Box size={13} />
              <span>{generatedCadModel.revisionCode}</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/80 dark:bg-[#0F172A]/60">
                {generatedCadModel.validationStatus}
              </span>
            </div>
            <span className="text-[10px] font-mono text-[#64748B]">
              V={Number(generatedCadModel.volumeMm3 || 0).toFixed(1)} mm³
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                downloadSavedReportFile(
                  generatedCadModel.stepDownloadUrl,
                  `shaft-${generatedCadModel.revisionCode}.step`
                )
              }
              className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#3B82F6]/40 flex items-center gap-1"
            >
              <Download size={11} /> STEP
            </button>
            {generatedCadModel.stlDownloadUrl && (
              <button
                type="button"
                onClick={() =>
                  downloadSavedReportFile(
                    generatedCadModel.stlDownloadUrl!,
                    `shaft-${generatedCadModel.revisionCode}.stl`
                  )
                }
                className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#3B82F6]/40 flex items-center gap-1"
              >
                <Download size={11} /> STL
              </button>
            )}
            <button
              type="button"
              onClick={onNavigateCadWorkspace}
              className="px-2 py-1 rounded bg-[#2563EB] text-white flex items-center gap-1 font-medium"
            >
              <Box size={11} /> Open 3D CAD Workspace
            </button>
          </div>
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
