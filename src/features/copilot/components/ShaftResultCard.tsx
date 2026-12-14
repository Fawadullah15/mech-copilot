import React from 'react';
import { AlertTriangle, Calculator, RefreshCw } from 'lucide-react';
import { formatNumber, type ShaftResultView } from '../services/copilotUiHelpers';

const STATUS_STYLES: Record<string, string> = {
  pass: 'bg-[#ECFDF5] text-[#047857] border-[#10B981]/40',
  fail: 'bg-[#FEF2F2] text-[#DC2626] border-[#DC2626]/40',
  incomplete: 'bg-[#FFFBEB] text-[#B45309] border-[#F59E0B]/40',
  invalid: 'bg-[#FEF2F2] text-[#991B1B] border-[#DC2626]/40',
  other: 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]',
};

interface ShaftResultCardProps {
  result: ShaftResultView;
  stale: boolean;
  hasCadModel: boolean;
  onRunAnalysis: () => void;
  onViewDetails: () => void;
  runDisabledReason?: string | null;
}

export default function ShaftResultCard({
  result,
  stale,
  hasCadModel,
  onRunAnalysis,
  onViewDetails,
  runDisabledReason,
}: ShaftResultCardProps) {
  const rows: Array<[string, string]> = [
    ['Design criterion', result.criterion ?? '—'],
    ['Material', result.materialName ?? '—'],
    ['Torque', result.torqueNm != null ? `${formatNumber(result.torqueNm, 2)} N·m` : '—'],
    ['Bending stress σb', result.bendingStressMPa != null ? `${formatNumber(result.bendingStressMPa)} MPa` : '—'],
    ['Torsional stress τ', result.torsionalStressMPa != null ? `${formatNumber(result.torsionalStressMPa)} MPa` : '—'],
    ['Equivalent stress', result.equivalentStressMPa != null ? `${formatNumber(result.equivalentStressMPa)} MPa` : '—'],
    [
      'Factor of safety',
      result.fosActual != null
        ? `${formatNumber(result.fosActual, 3)} (required ${formatNumber(result.fosRequired, 2)})`
        : '—',
    ],
    ['Required diameter', result.requiredDiameterMm != null ? `${formatNumber(result.requiredDiameterMm, 2)} mm` : '—'],
    ['Selected diameter', result.selectedDiameterMm != null ? `${formatNumber(result.selectedDiameterMm, 2)} mm` : '—'],
    [
      'Standardized diameter',
      result.standardizedDiameterMm != null ? `${formatNumber(result.standardizedDiameterMm, 2)} mm` : '—',
    ],
  ];

  return (
    <section
      data-testid="copilot-shaft-result-card"
      className="rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-white dark:bg-[#0F172A] p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-[#0F172A] dark:text-white">
          <Calculator size={13} className="text-[#2563EB]" />
          Shaft Analysis Result
        </div>
        <span
          data-testid="copilot-result-status"
          className={`px-2 py-0.5 rounded border text-[10px] font-bold ${STATUS_STYLES[result.statusKind]}`}
        >
          {result.status}
        </span>
      </div>

      {stale && (
        <div
          data-testid="copilot-result-stale-banner"
          className="rounded-[6px] border border-[#F59E0B]/50 bg-[#FFFBEB] dark:bg-[#451A03]/40 p-2 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-1 text-[11px] font-medium text-[#92400E] dark:text-[#FBBF24]">
            <AlertTriangle size={12} /> Inputs changed — recalculation required. This result is outdated.
          </span>
          <button
            type="button"
            onClick={onRunAnalysis}
            disabled={Boolean(runDisabledReason)}
            title={runDisabledReason ?? 'Re-run the deterministic shaft analysis'}
            className="px-2 py-1 rounded bg-[#2563EB] text-white text-[10px] font-semibold flex items-center gap-1 disabled:opacity-50 shrink-0"
          >
            <RefreshCw size={10} /> Run analysis
          </button>
        </div>
      )}

      <table className="w-full text-[11px]">
        <tbody className="divide-y divide-[#F1F5F9] dark:divide-[#1E293B]">
          {rows.map(([label, value]) => (
            <tr key={label}>
              <td className="py-1 pr-2 text-[#64748B] dark:text-[#94A3B8]">{label}</td>
              <td className="py-1 font-mono font-medium text-right text-[#0F172A] dark:text-[#F0F4FA]">{value}</td>
            </tr>
          ))}
          {result.materialProvenance && (
            <tr>
              <td className="py-1 pr-2 text-[#64748B] dark:text-[#94A3B8]">Material source</td>
              <td className="py-1 text-right">
                <span className="inline-block px-1.5 py-0.5 rounded bg-[#ECFDF5] text-[#047857] dark:bg-[#064E3B]/40 dark:text-[#6EE7B7] text-[9px] font-medium">
                  {result.materialProvenance.label}
                </span>
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {result.missingInputs.length > 0 && (
        <p className="text-[11px] text-[#B45309]">
          Missing inputs: {result.missingInputs.join(', ')}
        </p>
      )}

      {result.limitations.length > 0 && (
        <div className="space-y-0.5">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">Limitations</div>
          {result.limitations.slice(0, 5).map((l, i) => (
            <p key={i} className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
              • {l}
            </p>
          ))}
        </div>
      )}

      {hasCadModel && (
        <p className="text-[10px] text-[#64748B] italic">
          A generated CAD model confirms geometry only — it does not by itself validate mechanical safety.
        </p>
      )}

      <div className="flex gap-2 pt-0.5">
        <button
          type="button"
          onClick={onViewDetails}
          className="text-[11px] text-[#2563EB] hover:underline font-medium"
        >
          View calculation details
        </button>
        {result.runId && <span className="text-[10px] font-mono text-[#94A3B8]">Run {result.runId.slice(0, 12)}…</span>}
      </div>
    </section>
  );
}
