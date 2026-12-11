import React from 'react';
import type { IsoMaterialGroup } from '../../../types';
import type { MaterialFilterState } from '../types/materials.types';

interface MaterialFiltersProps {
  categories: string[];
  filters: MaterialFilterState;
  onChange: (next: MaterialFilterState) => void;
}

const ISO_GROUPS: Array<{ value: 'All' | IsoMaterialGroup; label: string }> = [
  { value: 'All', label: 'All ISO Groups' },
  { value: 'P', label: 'ISO P · Steel' },
  { value: 'M', label: 'ISO M · Stainless' },
  { value: 'K', label: 'ISO K · Cast Iron' },
  { value: 'N', label: 'ISO N · Non-Ferrous' },
  { value: 'S', label: 'ISO S · Superalloys/Ti' },
  { value: 'H', label: 'ISO H · Hardened' },
];

export default function MaterialFilters({
  categories,
  filters,
  onChange,
}: MaterialFiltersProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        data-testid="material-category-filter"
        value={filters.category}
        onChange={(e) => onChange({ ...filters, category: e.target.value })}
        className="h-9 px-2.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0F172A] text-xs"
        aria-label="Filter by material family"
      >
        {categories.map((cat) => (
          <option key={cat} value={cat}>
            {cat === 'All' ? 'All Families' : cat}
          </option>
        ))}
      </select>

      <select
        data-testid="material-iso-filter"
        value={filters.isoGroup}
        onChange={(e) =>
          onChange({ ...filters, isoGroup: e.target.value as 'All' | IsoMaterialGroup })
        }
        className="h-9 px-2.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0F172A] text-xs"
        aria-label="Filter by ISO material group"
      >
        {ISO_GROUPS.map((g) => (
          <option key={g.value} value={g.value}>
            {g.label}
          </option>
        ))}
      </select>

      <select
        data-testid="material-verification-filter"
        value={filters.verificationFilter}
        onChange={(e) =>
          onChange({
            ...filters,
            verificationFilter: e.target.value as MaterialFilterState['verificationFilter'],
          })
        }
        className="h-9 px-2.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0F172A] text-xs"
        aria-label="Filter by verification status"
      >
        <option value="all">All Provenance</option>
        <option value="verified">Verified Only</option>
        <option value="unverified">Unverified Only</option>
      </select>
    </div>
  );
}
