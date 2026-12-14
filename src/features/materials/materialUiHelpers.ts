import type { Material, MaterialPriceDTO, MaterialPropertyDTO } from '../../types';
import { parseSizeRangeMm } from '../../engineering/materials/materialSnapshot';

/**
 * Phase 6 F3: pure presentation helpers for the Materials UI. Kept free of
 * React so the honesty rules (basis labels, PASS eligibility, pricing
 * absence, size-range applicability) are unit-testable.
 */

export function basisLabel(basis: string | null | undefined): string {
  switch (basis) {
    case 'minimum_specified':
      return 'specified minimum';
    case 'maximum_specified':
      return 'specified maximum';
    case 'typical':
      return 'typical';
    case 'range':
      return 'range';
    case 'user_provided':
      return 'user-provided';
    case 'estimated':
      return 'estimated';
    case 'not_applicable':
      return 'not applicable';
    default:
      return basis ? basis.replace(/_/g, ' ') : 'basis not recorded';
  }
}

export function tierLabel(tier: string | null | undefined): string {
  switch (tier) {
    case 'verified':
      return 'verified source';
    case 'manufacturer':
      return 'manufacturer source';
    case 'user':
      return 'user-provided';
    case 'estimated':
      return 'estimated';
    default:
      return tier ? tier.replace(/_/g, ' ') : 'provenance not recorded';
  }
}

export function formatPropertyValue(p: MaterialPropertyDTO): string {
  if (p.basis === 'not_applicable') return 'Not applicable';
  if (p.basis === 'range' && p.valueMin !== null && p.valueMax !== null) {
    return `${trimNum(p.valueMin)}–${trimNum(p.valueMax)} ${p.unit} (range)`;
  }
  const v = p.designValue ?? p.value;
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return 'Unavailable';
  return `${trimNum(Number(v))} ${p.unit} (${basisLabel(p.basis)})`;
}

function trimNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

export interface YieldBadge {
  label: string;
  tone: 'pass' | 'preliminary' | 'missing';
}

/** PASS-eligibility badge for a catalog material, from completeness data. */
export function yieldBadge(material: Material): YieldBadge {
  const c = material.completeness;
  if (c?.yieldPassEligible) {
    return { label: 'PASS-eligible yield', tone: 'pass' };
  }
  if (c?.notApplicableProperties?.includes('yield_strength')) {
    return { label: 'No yield (n/a)', tone: 'missing' };
  }
  if (material.yieldStrength === null || material.yieldStrength === undefined) {
    return { label: 'Yield unavailable', tone: 'missing' };
  }
  return { label: 'Preliminary yield', tone: 'preliminary' };
}

/**
 * Warning when a shaft diameter falls outside the size range of the
 * material's design-basis yield. Returns null when applicable or unknown.
 */
export function yieldSizeRangeWarning(material: Material, diameterMm: number | null): string | null {
  if (!diameterMm || !(diameterMm > 0)) return null;
  const yieldProps = (material.properties || []).filter(
    (p) => p.propertyKey === 'yield_strength' && p.designValue !== null && p.designValue > 0
  );
  if (yieldProps.length === 0) {
    // Catalog list records carry completeness but not full properties.
    const range = parseSizeRangeMm(material.completeness?.yieldSizeRange);
    if (!range) return null;
    const outside =
      (range.minMm !== null && diameterMm < range.minMm) || (range.maxMm !== null && diameterMm > range.maxMm);
    return outside
      ? `Ø${diameterMm} mm is outside the sourced yield size range for ${material.name} (${material.completeness?.yieldSizeRange}). The result will be INCOMPLETE until an applicable condition or a verified yield is supplied.`
      : null;
  }
  const applicable = yieldProps.some((p) => {
    const range = parseSizeRangeMm(p.sizeRange);
    if (!range) return true;
    if (range.minMm !== null && diameterMm < range.minMm) return false;
    if (range.maxMm !== null && diameterMm > range.maxMm) return false;
    return true;
  });
  if (applicable) return null;
  const ranges = yieldProps.map((p) => p.sizeRange || 'unbounded').join(', ');
  return `Ø${diameterMm} mm is outside the sourced yield size range(s) for ${material.name} (${ranges}). The result will be INCOMPLETE until an applicable condition or a verified yield is supplied.`;
}

export function pricingSummary(prices: MaterialPriceDTO[] | undefined): {
  status: 'quoted' | 'unavailable';
  label: string;
} {
  if (!prices || prices.length === 0) {
    return { status: 'unavailable', label: 'Pricing unavailable — no dated supplier quotations recorded.' };
  }
  const latest = [...prices].sort((a, b) =>
    String(b.quotationDate || '').localeCompare(String(a.quotationDate || ''))
  )[0];
  return {
    status: 'quoted',
    label: `${latest.currency} ${trimNum(latest.amount)} ${priceUnitLabel(latest.priceUnit)} · ${latest.supplier || 'supplier not recorded'}${latest.location ? `, ${latest.location}` : ''} · quoted ${latest.quotationDate || 'date not recorded'}`,
  };
}

export function priceUnitLabel(unit: string): string {
  switch (unit) {
    case 'per_kg':
      return '/kg';
    case 'per_m':
      return '/m';
    case 'per_piece':
      return '/piece';
    case 'per_tonne':
      return '/tonne';
    default:
      return unit;
  }
}

export function sourceLabel(p: MaterialPropertyDTO): string {
  const s = p.source;
  if (!s) return 'No source recorded';
  const parts = [s.organization, s.sourceName, s.documentId, s.tableSection].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'Source recorded';
}
