import React from 'react';
import type { Material } from '../../../types';
import { basisLabel, formatPropertyValue, pricingSummary, priceUnitLabel, sourceLabel, tierLabel, yieldBadge } from '../materialUiHelpers';

/**
 * Phase 6 F3: per-property sourced table. Every value carries its basis,
 * provenance tier, condition/size range and source; missing values are
 * shown as unavailable, never replaced by estimates. Pricing is shown
 * only as dated supplier quotations, or explicitly unavailable.
 */
export default function MaterialPropertyTable({ material }: { material: Material }) {
  const properties = material.properties || [];
  const completeness = material.completeness;
  const badge = yieldBadge(material);
  const pricing = pricingSummary(material.prices);

  return (
    <div data-testid="material-property-table" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748B] font-semibold">
          Sourced Properties
        </div>
        <span
          data-testid="material-yield-badge"
          className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
            badge.tone === 'pass'
              ? 'bg-[#DCFCE7] text-[#15803D] dark:bg-[#052E16] dark:text-[#4ADE80]'
              : badge.tone === 'preliminary'
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                : 'bg-[#F1F5F9] text-[#64748B] dark:bg-[#1B2942]'
          }`}
        >
          {badge.label}
        </span>
        {material.propertyVersion !== undefined && (
          <span className="text-[10px] font-mono text-[#64748B]">property v{material.propertyVersion}</span>
        )}
      </div>

      {properties.length === 0 ? (
        <p className="text-xs text-[#64748B]">
          No property-level source records exist for this material yet. Catalog values without
          property sources are unverified and cannot support a verified PASS.
        </p>
      ) : (
        <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] overflow-x-auto">
          <table className="w-full text-xs min-w-[560px]">
            <thead>
              <tr className="bg-[#F8FAFC] dark:bg-[#0D1526] text-left text-[10px] font-mono uppercase tracking-wide text-[#64748B]">
                <th className="px-3 py-2">Property</th>
                <th className="px-3 py-2">Value</th>
                <th className="px-3 py-2">Provenance</th>
                <th className="px-3 py-2">Applies to</th>
                <th className="px-3 py-2">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
              {properties.map((p) => (
                <tr key={p.id} className="bg-white dark:bg-[#0D1526] align-top">
                  <td className="px-3 py-2 font-medium text-[#334155] dark:text-[#CBD5E1]">
                    {p.label}
                    {p.isDesignBasis && (
                      <span className="ml-1.5 px-1 py-0.5 rounded bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] text-[9px] font-mono font-bold">
                        DESIGN BASIS
                      </span>
                    )}
                    <span className="block text-[10px] text-[#94A3B8] font-mono">rev {p.revision}</span>
                  </td>
                  <td className="px-3 py-2 font-mono font-semibold text-[#0F172A] dark:text-white">
                    {formatPropertyValue(p)}
                  </td>
                  <td className="px-3 py-2 text-[#475569] dark:text-[#CBD5E1]">
                    {basisLabel(p.basis)} · {tierLabel(p.provenanceTier)}
                  </td>
                  <td className="px-3 py-2 text-[#475569] dark:text-[#CBD5E1]">
                    {[p.conditionLabel, p.productForm, p.sizeRange].filter(Boolean).join(' · ') || '—'}
                  </td>
                  <td className="px-3 py-2 text-[#475569] dark:text-[#CBD5E1]">
                    {p.source?.referenceUrl ? (
                      <a
                        href={p.source.referenceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#2563EB] hover:underline"
                      >
                        {sourceLabel(p)}
                      </a>
                    ) : (
                      sourceLabel(p)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {completeness && (
        <div data-testid="material-completeness" className="text-[11px] text-[#475569] dark:text-[#CBD5E1] space-y-1">
          {completeness.missingProperties.length > 0 && (
            <p>
              <span className="font-semibold">Missing:</span> {completeness.missingProperties.join(', ')}
            </p>
          )}
          {completeness.notApplicableProperties.length > 0 && (
            <p>
              <span className="font-semibold">Not applicable:</span>{' '}
              {completeness.notApplicableProperties.join(', ')}
            </p>
          )}
          {completeness.shaftBlockers.length > 0 && (
            <p className="text-amber-700 dark:text-amber-300">
              <span className="font-semibold">Shaft-design blockers:</span> {completeness.shaftBlockers.join('; ')}
            </p>
          )}
        </div>
      )}

      <div data-testid="material-pricing" className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
        <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748B] font-semibold mb-1">
          Supplier Pricing
        </div>
        <p className="text-xs text-[#334155] dark:text-[#CBD5E1]">{pricing.label}</p>
        {pricing.status === 'quoted' && (
          <ul className="mt-2 space-y-1 text-[11px] font-mono text-[#475569] dark:text-[#94A3B8]">
            {(material.prices || []).map((price) => (
              <li key={price.id}>
                {price.currency} {price.amount}
                {priceUnitLabel(price.priceUnit)} · {price.supplier || 'supplier not recorded'}
                {price.location ? ` (${price.location})` : ''} · {price.quotationDate || 'undated'} ·{' '}
                {price.availabilityStatus}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1.5 text-[10px] text-[#94A3B8]">
          Quotations are dated supplier records, not live market prices. Missing pricing never blocks
          engineering selection or calculation.
        </p>
      </div>
    </div>
  );
}
