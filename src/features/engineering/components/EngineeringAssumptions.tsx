import React from 'react';
import { AlertTriangle, Info, ShieldAlert } from 'lucide-react';

interface EngineeringAssumptionsProps {
  assumptions?: string[];
  warnings?: string[];
}

const DEFAULT_SOLVER_LIMITATIONS = [
  'Scope: Solid circular shaft under static combined torsion and bending only (solid-circular-shaft-static v3.0.0-mvp).',
  'Static yielding pass does NOT validate fatigue endurance life, lateral deflection limits, critical speed / resonance, keyway stress concentrations, or general machine safety.',
  'Unsupported conditions (cyclic/reversed bending, hollow/stepped shafts, axial/thermal loads, FEA) return UNSUPPORTED.',
];

export default function EngineeringAssumptions({
  assumptions = [],
  warnings = [],
}: EngineeringAssumptionsProps) {
  return (
    <div
      data-testid="engineering-assumptions-panel"
      className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-4 space-y-3"
    >
      <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A] dark:text-white">
        <Info className="w-4 h-4 text-[#2563EB] shrink-0" />
        <span>Solver Scope, Assumptions &amp; Limitations</span>
      </div>

      {warnings.length > 0 && (
        <div className="space-y-1.5">
          {warnings.map((w, idx) => (
            <div
              key={idx}
              className="p-2.5 rounded-[6px] bg-[#FFFBEB] dark:bg-[#451A03]/30 border border-[#FDE68A] dark:border-[#D97706]/40 text-[11px] text-[#92400E] dark:text-[#FCD34D] flex items-start gap-2"
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {assumptions.length > 0 && (
        <div className="space-y-1">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">
            Persisted Run Assumptions
          </div>
          <ul className="space-y-1 text-[11px] text-[#334155] dark:text-[#CBD5E1] list-disc pl-4">
            {assumptions.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-1 pt-1 border-t border-[#E2E8F0] dark:border-[#1E2D45]">
        <div className="text-[10px] font-mono uppercase tracking-wider text-[#64748B] flex items-center gap-1">
          <ShieldAlert className="w-3 h-3 text-[#D97706]" />
          <span>Engineering Limitations</span>
        </div>
        <ul className="space-y-1 text-[11px] text-[#64748B] dark:text-[#94A3B8] list-disc pl-4">
          {DEFAULT_SOLVER_LIMITATIONS.map((lim, idx) => (
            <li key={idx}>{lim}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
