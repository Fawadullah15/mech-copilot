import React, { useEffect, useState } from 'react';
import { Loader2, ShieldAlert } from 'lucide-react';
import { fetchIncompleteMaterialsApi } from '../services/materialsApi';
import type { IncompleteMaterialDTO } from '../types/materials.types';

/**
 * Phase 6 F3: engineering review of records without property-level
 * sources. These stay unverified until a sourced property revision is
 * added — the panel lists exactly what is missing.
 */
export default function IncompleteMaterialsPanel({ onInspect }: { onInspect: (materialId: string) => void }) {
  const [records, setRecords] = useState<IncompleteMaterialDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchIncompleteMaterialsApi()
      .then((data) => {
        if (!cancelled) setRecords(data);
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || 'Failed to load incomplete records');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div data-testid="incomplete-materials-panel" className="p-4 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] space-y-3">
      <div>
        <h2 className="text-sm font-bold flex items-center gap-1.5">
          <ShieldAlert className="w-4 h-4 text-amber-600" />
          Incomplete Records Review
        </h2>
        <p className="text-[11px] text-[#64748B] mt-0.5">
          Materials without property-level sources remain unverified. Add sourced property revisions
          before relying on their values for a verified PASS.
        </p>
      </div>

      {records === null && !error && (
        <p className="text-xs text-[#64748B] flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading records…
        </p>
      )}
      {error && <p className="text-xs text-[#B91C1C] font-mono">{error}</p>}
      {records !== null && records.length === 0 && (
        <p className="text-xs text-[#047857]">Every catalog material has complete sourced properties.</p>
      )}

      {records !== null && records.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-w-[560px]">
            <thead>
              <tr className="text-left text-[10px] font-mono uppercase tracking-wide text-[#64748B]">
                <th className="px-3 py-2">Material</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Missing properties</th>
                <th className="px-3 py-2">Shaft blockers</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
              {records.map((r) => (
                <tr key={r.id} className="align-top">
                  <td className="px-3 py-2 font-medium">
                    {r.name}
                    <span className="block text-[10px] text-[#94A3B8] font-mono">{r.category}</span>
                  </td>
                  <td className="px-3 py-2 font-mono">{r.verificationStatus}</td>
                  <td className="px-3 py-2 text-[#475569] dark:text-[#CBD5E1]">
                    {r.completeness.missingProperties.join(', ') || '—'}
                  </td>
                  <td className="px-3 py-2 text-amber-700 dark:text-amber-300">
                    {r.completeness.shaftBlockers.join('; ') || '—'}
                  </td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      data-testid={`inspect-incomplete-${r.id}`}
                      onClick={() => onInspect(r.id)}
                      className="px-2 py-1 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-[11px] font-medium hover:border-[#2563EB]"
                    >
                      Inspect
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
