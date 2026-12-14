import { isPassEligibleYieldLike, type MaterialLike, type MaterialPropertyLike } from './materialSnapshot';

/**
 * Phase 6: deterministic material comparison.
 *
 * Compares sourced property values side by side with units normalized to
 * the canonical SI unit per property, missing values shown explicitly,
 * conditions preserved, and trade-offs stated from the data. No
 * arbitrary scores and no "superior material" verdicts: a higher yield
 * strength reduces required diameter but says nothing about stiffness,
 * fatigue, toughness, corrosion or cost.
 */

export interface MaterialComparisonCandidate {
  material: MaterialLike;
  properties: MaterialPropertyLike[];
}

export interface ComparisonValue {
  materialId: string;
  designValue: number | null;
  value: number | null;
  valueMin: number | null;
  valueMax: number | null;
  basis: string | null;
  provenanceTier: string | null;
  passEligible: boolean;
  sourceName: string | null;
  sourceRef: string | null;
  conditionLabel: string | null;
  sizeRange: string | null;
  revision: number | null;
  missing: boolean;
  notApplicable: boolean;
  display: string;
}

export interface ComparisonRow {
  propertyKey: string;
  label: string;
  unit: string;
  group: 'mechanical' | 'physical';
  values: ComparisonValue[];
  /** False when values cannot be compared reliably (missing/condition mismatch). */
  comparable: boolean;
  comparabilityNotes: string[];
}

export interface MaterialComparison {
  materials: Array<{
    id: string;
    name: string;
    grade: string | null;
    category: string | null;
    condition: string | null;
    productForm: string | null;
    verificationStatus: string | null;
  }>;
  rows: ComparisonRow[];
  tradeoffs: string[];
  warnings: string[];
}

const PROPERTY_DEFS: Array<{ key: string; label: string; unit: string; group: 'mechanical' | 'physical'; lowerIsBetter?: boolean }> = [
  { key: 'yield_strength', label: 'Yield strength (Rp0.2)', unit: 'MPa', group: 'mechanical' },
  { key: 'tensile_strength', label: 'Ultimate tensile strength', unit: 'MPa', group: 'mechanical' },
  { key: 'elastic_modulus', label: "Young's modulus", unit: 'GPa', group: 'mechanical' },
  { key: 'shear_modulus', label: 'Shear modulus', unit: 'GPa', group: 'mechanical' },
  { key: 'poissons_ratio', label: "Poisson's ratio", unit: 'ratio', group: 'mechanical' },
  { key: 'hardness_hb', label: 'Hardness (Brinell)', unit: 'HB', group: 'mechanical' },
  { key: 'hardness_hrc', label: 'Hardness (Rockwell C)', unit: 'HRC', group: 'mechanical' },
  { key: 'hardness_hv', label: 'Hardness (Vickers)', unit: 'HV', group: 'mechanical' },
  { key: 'elongation', label: 'Elongation at break', unit: '%', group: 'mechanical' },
  { key: 'shear_strength', label: 'Shear strength', unit: 'MPa', group: 'mechanical' },
  { key: 'fatigue_strength', label: 'Fatigue strength', unit: 'MPa', group: 'mechanical' },
  { key: 'impact_strength', label: 'Impact strength (Charpy)', unit: 'J', group: 'mechanical' },
  { key: 'compressive_strength', label: 'Compressive strength', unit: 'MPa', group: 'mechanical' },
  { key: 'density', label: 'Density', unit: 'kg/m3', group: 'physical', lowerIsBetter: true },
  { key: 'thermal_conductivity', label: 'Thermal conductivity', unit: 'W/mK', group: 'physical' },
  { key: 'specific_heat', label: 'Specific heat capacity', unit: 'J/kgK', group: 'physical' },
  { key: 'thermal_expansion', label: 'Coefficient of thermal expansion', unit: 'um/mC', group: 'physical', lowerIsBetter: true },
  { key: 'max_operating_temp', label: 'Max operating temperature', unit: 'C', group: 'physical' },
];

function designProperty(properties: MaterialPropertyLike[], key: string): MaterialPropertyLike | null {
  const rows = properties.filter((p) => p.propertyKey === key);
  return rows.find((p) => p.isDesignBasis) ?? rows[0] ?? null;
}

function fmt(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
}

function displayValue(p: MaterialPropertyLike | null, unit: string): string {
  if (!p) return 'Missing';
  if (p.basis === 'not_applicable') return 'Not applicable';
  if (p.designValue === null || p.designValue === undefined) return 'Missing';
  const basisLabel =
    p.basis === 'minimum_specified' ? 'min' :
    p.basis === 'maximum_specified' ? 'max' :
    p.basis === 'range' ? 'range' :
    p.basis === 'typical' ? 'typical' :
    p.basis === 'user_provided' ? 'user' : p.basis;
  if (p.basis === 'range' && p.valueMin != null && p.valueMax != null) {
    return `${fmt(p.valueMin)}–${fmt(p.valueMax)} ${unit} (${basisLabel})`;
  }
  return `${fmt(p.designValue)} ${unit} (${basisLabel})`;
}

export function compareMaterials(
  candidates: MaterialComparisonCandidate[],
  propertyKeys?: string[]
): MaterialComparison {
  const defs = propertyKeys && propertyKeys.length > 0
    ? PROPERTY_DEFS.filter((d) => propertyKeys.includes(d.key))
    : PROPERTY_DEFS;

  const rows: ComparisonRow[] = defs.map((def) => {
    const values: ComparisonValue[] = candidates.map((c) => {
      const p = designProperty(c.properties, def.key);
      const notApplicable = p?.basis === 'not_applicable';
      const missing = !p || (!notApplicable && (p.designValue === null || p.designValue === undefined));
      return {
        materialId: c.material.id,
        designValue: p?.designValue ?? null,
        value: p?.value ?? null,
        valueMin: p?.valueMin ?? null,
        valueMax: p?.valueMax ?? null,
        basis: p?.basis ?? null,
        provenanceTier: p?.provenanceTier ?? null,
        passEligible: p ? isPassEligibleYieldLike(p) : false,
        sourceName: p?.source?.sourceName ?? null,
        sourceRef: p?.source?.documentId || p?.source?.referenceUrl || p?.sourceId || null,
        conditionLabel: p?.conditionLabel ?? null,
        sizeRange: p?.sizeRange ?? null,
        revision: p?.revision ?? null,
        missing,
        notApplicable: Boolean(notApplicable),
        display: displayValue(p, def.unit),
      };
    });

    const notes: string[] = [];
    const present = values.filter((v) => !v.missing && !v.notApplicable);
    if (present.length < values.length) {
      const missingNames = values
        .filter((v) => v.missing)
        .map((v) => candidates.find((c) => c.material.id === v.materialId)?.material.name || v.materialId);
      if (missingNames.length > 0) notes.push(`No sourced value for: ${missingNames.join(', ')}.`);
      const naNames = values
        .filter((v) => v.notApplicable)
        .map((v) => candidates.find((c) => c.material.id === v.materialId)?.material.name || v.materialId);
      if (naNames.length > 0) notes.push(`Not applicable under the governing standard for: ${naNames.join(', ')}.`);
    }
    const conditions = new Set(present.map((v) => (v.conditionLabel || '').toLowerCase()).filter(Boolean));
    if (conditions.size > 1) {
      notes.push('Values come from different material conditions; properties are condition-specific and must be compared with care.');
    }
    const bases = new Set(present.map((v) => v.basis));
    if (bases.has('typical') && bases.has('minimum_specified')) {
      notes.push('Typical values are not guaranteed minima; do not compare them directly against specified minima for design decisions.');
    }
    const comparable = present.length >= 2 && !values.some((v) => v.notApplicable);
    return { propertyKey: def.key, label: def.label, unit: def.unit, group: def.group, values, comparable, comparabilityNotes: notes };
  });

  const tradeoffs: string[] = [];
  const byKey = (k: string) => rows.find((r) => r.propertyKey === k);
  const nameOf = (id: string) => candidates.find((c) => c.material.id === id)?.material.name || id;

  const yieldRow = byKey('yield_strength');
  if (yieldRow && yieldRow.comparable) {
    const sorted = [...yieldRow.values].filter((v) => v.designValue !== null).sort((a, b) => (b.designValue as number) - (a.designValue as number));
    if (sorted.length >= 2 && sorted[0].designValue !== sorted[sorted.length - 1].designValue) {
      tradeoffs.push(
        `${nameOf(sorted[0].materialId)} has the highest design yield value (${sorted[0].display}) versus ${nameOf(sorted[sorted.length - 1].materialId)} (${sorted[sorted.length - 1].display}). Higher yield reduces the diameter required for a given factor of safety, but does not by itself improve stiffness, fatigue life or toughness.`
      );
    }
    const eligible = yieldRow.values.filter((v) => v.passEligible).map((v) => nameOf(v.materialId));
    const ineligible = yieldRow.values.filter((v) => !v.passEligible && !v.missing && !v.notApplicable).map((v) => nameOf(v.materialId));
    if (eligible.length > 0) tradeoffs.push(`Sourced specified-minimum yield (PASS-eligible): ${eligible.join(', ')}.`);
    if (ineligible.length > 0) tradeoffs.push(`Yield values are typical/range references, not guaranteed minima: ${ineligible.join(', ')}. A verified PASS needs a sourced minimum or a user-confirmed yield.`);
  }

  const eRow = byKey('elastic_modulus');
  if (eRow && eRow.comparable) {
    const sorted = [...eRow.values].filter((v) => v.designValue !== null).sort((a, b) => (b.designValue as number) - (a.designValue as number));
    if (sorted.length >= 2 && sorted[0].designValue !== sorted[sorted.length - 1].designValue) {
      const ratio = (sorted[0].designValue as number) / (sorted[sorted.length - 1].designValue as number);
      tradeoffs.push(
        `Stiffness is governed by Young's modulus: ${nameOf(sorted[0].materialId)} (${sorted[0].display}) deflects about ${ratio.toFixed(2)}× less than ${nameOf(sorted[sorted.length - 1].materialId)} (${sorted[sorted.length - 1].display}) at equal geometry. Upgrading yield strength alone does not reduce deflection.`
      );
    }
  }

  const dRow = byKey('density');
  if (dRow && dRow.comparable) {
    const sorted = [...dRow.values].filter((v) => v.designValue !== null).sort((a, b) => (a.designValue as number) - (b.designValue as number));
    if (sorted.length >= 2 && sorted[0].designValue !== sorted[sorted.length - 1].designValue) {
      const saving = (((sorted[sorted.length - 1].designValue as number) - (sorted[0].designValue as number)) / (sorted[sorted.length - 1].designValue as number)) * 100;
      tradeoffs.push(
        `At equal geometry, ${nameOf(sorted[0].materialId)} (${sorted[0].display}) is about ${saving.toFixed(0)}% lighter than ${nameOf(sorted[sorted.length - 1].materialId)} (${sorted[sorted.length - 1].display}). Required diameters differ with yield strength, so compare mass at each material's sized diameter, not density alone.`
      );
    }
  }

  const warnings: string[] = [];
  for (const row of rows) {
    if (!row.comparable && row.values.some((v) => !v.missing)) {
      warnings.push(`${row.label}: comparison is unreliable — ${row.comparabilityNotes.join(' ')}`);
    }
  }
  warnings.push('Static property comparison only. Fatigue, toughness, corrosion, wear, temperature derating and manufacturability require their own sourced data and checks.');

  return {
    materials: candidates.map((c) => ({
      id: c.material.id,
      name: c.material.name,
      grade: c.material.grade ?? c.material.designation ?? null,
      category: c.material.category ?? null,
      condition: c.material.condition ?? c.material.heatTreatmentConditions ?? null,
      productForm: c.material.productForm ?? null,
      verificationStatus: c.material.verificationStatus ?? null,
    })),
    rows,
    tradeoffs,
    warnings,
  };
}
