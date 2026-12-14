import React, { useState } from 'react';
import { AlertTriangle, GitCompareArrows, Loader2 } from 'lucide-react';
import type { Material } from '../../../types';
import { compareMaterialsApi } from '../services/materialsApi';
import type { MaterialComparisonDTO } from '../types/materials.types';
import { basisLabel, tierLabel } from '../materialUiHelpers';

interface MaterialComparisonPanelProps {
  materials: Material[];
  compareIds: string[];
  onToggleCompare: (materialId: string) => void;
}

/**
 * Phase 6 F3: property-by-property comparison from sourced values only.
 * Missing and not-applicable values stay explicit, incompatible
 * conditions are flagged, and trade-offs come from the deterministic
 * comparison engine — no arbitrary scores.
 */
export default function MaterialComparisonPanel({
  materials,
  compareIds,
  onToggleCompare,
}: MaterialComparisonPanelProps) {
  const [comparison, setComparison] = useState<MaterialComparisonDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runComparison = async () => {
    setLoading(true);
    setError(null);
    try {
      setComparison(await compareMaterialsApi(compareIds));
    } catch (err: any) {
      setError(err?.message || 'Comparison failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div data-testid="material-comparison-panel" className="space-y-4">
      <div className="p-4 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold">Compare Materials</h2>
            <p className="text-[11px] text-[#64748B] mt-0.5">
              Select 2–6 materials. Values are shown with basis, provenance and sources; missing
              values are never filled in.
            </p>
          </div>
          <button
            type="button"
            data-testid="run-comparison-btn"
            disabled={compareIds.length < 2 || loading}
            onClick={runComparison}
            className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitCompareArrows className="w-3.5 h-3.5" />}
            <span>Compare ({compareIds.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {materials.map((m) => {
            const selected = compareIds.includes(m.id);
            return (
              <button
                key={m.id}
                type="button"
                data-testid={`compare-toggle-${m.id}`}
                disabled={!selected && compareIds.length >= 6}
                onClick={() => onToggleCompare(m.id)}
                className={`px-2 py-1 rounded-[6px] border text-[11px] font-medium disabled:opacity-40 ${
                  selected
                    ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E3A5F] text-[#1D4ED8] dark:text-[#93C5FD]'
                    : 'border-[#E2E8F0] dark:border-[#334155] hover:border-[#2563EB]'
                }`}
              >
                {m.name}
              </button>
            );
          })}
        </div>

        {error && <p className="text-xs text-[#B91C1C] font-mono">{error}</p>}
      </div>

      {comparison && (
        <div className="p-4 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] space-y-4">
          <div className="overflow-x-auto">
            <table data-testid="comparison-table" className="w-full text-xs min-w-[640px]">
              <thead>
                <tr className="text-left text-[10px] font-mono uppercase tracking-wide text-[#64748B]">
                  <th className="px-3 py-2">Property</th>
                  {comparison.materials.map((m) => (
                    <th key={m.id} className="px-3 py-2">
                      {m.name}
                      <span className="block normal-case font-normal">
                        {[m.grade, m.condition, m.productForm].filter(Boolean).join(' · ')}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
                {comparison.rows.map((row) => (
                  <React.Fragment key={row.propertyKey}>
                    <tr className="align-top">
                      <td className="px-3 py-2 font-medium text-[#334155] dark:text-[#CBD5E1]">
                        {row.label}
                        <span className="block text-[10px] text-[#94A3B8] font-mono">{row.unit}</span>
                      </td>
                      {row.values.map((v) => (
                        <td key={v.materialId} className="px-3 py-2">
                          <span
                            className={`font-mono font-semibold ${
                              v.missing || v.notApplicable
                                ? 'text-[#94A3B8] italic font-normal'
                                : 'text-[#0F172A] dark:text-white'
                            }`}
                          >
                            {v.display}
                          </span>
                          {!v.missing && !v.notApplicable && (
                            <span className="block text-[10px] text-[#64748B]">
                              {basisLabel(v.basis)} · {tierLabel(v.provenanceTier)}
                              {v.passEligible ? ' · PASS-eligible' : ''}
                            </span>
                          )}
                          <span className="block text-[10px] text-[#94A3B8]">
                            {[v.conditionLabel, v.sizeRange, v.sourceName].filter(Boolean).join(' · ')}
                          </span>
                        </td>
                      ))}
                    </tr>
                    {!row.comparable && row.comparabilityNotes.length > 0 && (
                      <tr>
                        <td colSpan={row.values.length + 1} className="px-3 py-1.5 bg-amber-50 dark:bg-amber-950/30">
                          <span className="text-[10px] text-amber-800 dark:text-amber-300 flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            {row.comparabilityNotes.join(' ')}
                          </span>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>

          {comparison.tradeoffs.length > 0 && (
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748B] font-semibold mb-1">
                Deterministic Trade-offs
              </div>
              <ul className="list-disc pl-4 space-y-1 text-xs text-[#334155] dark:text-[#CBD5E1]">
                {comparison.tradeoffs.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </div>
          )}

          {comparison.warnings.length > 0 && (
            <ul className="space-y-1 text-[11px] text-amber-700 dark:text-amber-300">
              {comparison.warnings.map((w, i) => (
                <li key={i} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
