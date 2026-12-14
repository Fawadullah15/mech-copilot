import React from 'react';
import { AlertTriangle, HelpCircle, ListChecks } from 'lucide-react';
import type { RequirementsView } from '../services/copilotUiHelpers';

const PROVENANCE_STYLES: Record<string, string> = {
  user: 'bg-[#EFF6FF] text-[#1D4ED8] dark:bg-[#1E3A8A]/40 dark:text-[#93C5FD]',
  project: 'bg-[#F5F3FF] text-[#6D28D9] dark:bg-[#4C1D95]/30 dark:text-[#C4B5FD]',
  material_db: 'bg-[#ECFDF5] text-[#047857] dark:bg-[#064E3B]/40 dark:text-[#6EE7B7]',
  calculated: 'bg-[#FFF7ED] text-[#C2410C] dark:bg-[#7C2D12]/30 dark:text-[#FDBA74]',
  assumption: 'bg-[#FEFCE8] text-[#A16207] dark:bg-[#713F12]/30 dark:text-[#FDE047]',
  missing: 'bg-[#FEF2F2] text-[#DC2626] dark:bg-[#450A0A]/40 dark:text-[#FCA5A5]',
  unknown: 'bg-[#F1F5F9] text-[#475569] dark:bg-[#1E293B] dark:text-[#CBD5E1]',
};

export default function RequirementsPanel({ view }: { view: RequirementsView }) {
  return (
    <section
      data-testid="copilot-requirements-panel"
      className="rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-white dark:bg-[#0F172A] p-3 space-y-2.5"
    >
      <div className="flex items-center gap-1.5 font-semibold text-[#0F172A] dark:text-white">
        <ListChecks size={13} className="text-[#2563EB]" />
        Collected Requirements
      </div>

      {view.fields.length > 0 ? (
        <table className="w-full text-[11px]">
          <tbody className="divide-y divide-[#F1F5F9] dark:divide-[#1E293B]">
            {view.fields.map((f) => (
              <tr key={f.key} className={f.changed ? 'bg-[#FFFBEB] dark:bg-[#451A03]/40' : ''}>
                <td className="py-1 pr-2 text-[#64748B] dark:text-[#94A3B8]">{f.label}</td>
                <td className="py-1 pr-2 font-mono font-medium text-[#0F172A] dark:text-[#F0F4FA]">
                  {f.displayValue}
                  {f.changed && <span className="ml-1 text-[9px] text-[#D97706]">updated</span>}
                </td>
                <td className="py-1 text-right">
                  <span
                    className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${PROVENANCE_STYLES[f.provenance.kind] || PROVENANCE_STYLES.unknown}`}
                  >
                    {f.provenance.label}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-[11px] text-[#64748B]">No structured inputs collected yet.</p>
      )}

      {view.conflicts.length > 0 && (
        <div
          data-testid="copilot-requirements-conflicts"
          className="rounded-[6px] border border-[#DC2626]/40 bg-[#FEF2F2] dark:bg-[#450A0A]/30 p-2 space-y-1"
        >
          <div className="flex items-center gap-1 font-semibold text-[#DC2626]">
            <AlertTriangle size={12} /> Conflicting inputs
          </div>
          {view.conflicts.map((c, i) => (
            <p key={i} className="text-[11px] text-[#991B1B] dark:text-[#FCA5A5]">
              {c}
            </p>
          ))}
        </div>
      )}

      {(view.missing.length > 0 || view.questions.length > 0) && (
        <div data-testid="copilot-requirements-missing" className="space-y-1">
          <div className="flex items-center gap-1 font-semibold text-[#92400E] dark:text-[#FBBF24]">
            <HelpCircle size={12} /> Still needed
          </div>
          {view.missing.map((m, i) => (
            <p key={`m-${i}`} className="text-[11px] text-[#475569] dark:text-[#CBD5E1]">
              • {m}
            </p>
          ))}
          {view.questions.map((q, i) => (
            <p key={`q-${i}`} className="text-[11px] text-[#1D4ED8] dark:text-[#93C5FD]">
              {q}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
