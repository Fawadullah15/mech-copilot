import type {
  ShaftDesignMaterialSnapshot,
  ShaftMaterialPropertyRecord,
  ShaftMaterialYieldOption,
} from '../shaftDesign/types';

/**
 * Phase 6: pure builders that turn catalog material records + property
 * rows into the snapshot consumed by the deterministic shaft-design
 * engine. Used identically by the SQLite and Postgres server paths and
 * by the material-selection engine, so PASS gating cannot drift.
 */

export interface MaterialPropertyLike {
  propertyKey: string;
  designValue: number | null;
  value?: number | null;
  valueMin?: number | null;
  valueMax?: number | null;
  unit: string;
  basis: string;
  provenanceTier: string;
  sourceId?: string | null;
  source?: { sourceName?: string | null; organization?: string | null; documentId?: string | null; referenceUrl?: string | null } | null;
  conditionLabel?: string | null;
  productForm?: string | null;
  sizeRange?: string | null;
  isDesignBasis?: boolean;
  revision?: number | null;
  notes?: string | null;
}

export interface MaterialLike {
  id: string;
  name: string;
  category?: string;
  grade?: string | null;
  designation?: string | null;
  condition?: string | null;
  heatTreatmentConditions?: string | null;
  productForm?: string | null;
  yieldStrength?: number | null;
  tensileStrength?: number | null;
  elasticModulus?: number | null;
  density?: number | null;
  verificationStatus?: string | null;
  sourceCitation?: string | null;
  specification?: string | null;
  sourceId?: string | null;
  propertyVersion?: number | null;
  properties?: MaterialPropertyLike[];
}

/** Parse a human size range ("10–100 mm", "≤160 mm", "d ≤ 160 mm", "25 mm") into mm bounds. */
export function parseSizeRangeMm(sizeRange: string | null | undefined): { minMm: number | null; maxMm: number | null } | null {
  if (!sizeRange) return null;
  const text = sizeRange.replace(/,/g, '.');
  const numbers = [...text.matchAll(/(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  if (numbers.length === 0) return null;
  if (/≤|<=|<|max|up to/i.test(text) && numbers.length === 1) {
    return { minMm: null, maxMm: numbers[0] };
  }
  if (/≥|>=|>|min|above|over/i.test(text) && numbers.length === 1) {
    return { minMm: numbers[0], maxMm: null };
  }
  if (numbers.length >= 2) {
    return { minMm: Math.min(numbers[0], numbers[1]), maxMm: Math.max(numbers[0], numbers[1]) };
  }
  // Single exact size (e.g. a 25 mm test section): applies at that size.
  return { minMm: numbers[0], maxMm: numbers[0] };
}

export function isPassEligibleYieldLike(p: MaterialPropertyLike): boolean {
  return (
    p.designValue !== null &&
    p.designValue !== undefined &&
    p.designValue > 0 &&
    p.basis === 'minimum_specified' &&
    (p.provenanceTier === 'verified' || p.provenanceTier === 'manufacturer') &&
    Boolean(p.sourceId || p.source)
  );
}

function sourceRef(p: MaterialPropertyLike): string | null {
  if (!p.source) return p.sourceId ?? null;
  return p.source.documentId || p.source.referenceUrl || p.source.sourceName || p.sourceId || null;
}

export function buildShaftMaterialSnapshot(
  material: MaterialLike,
  properties?: MaterialPropertyLike[]
): ShaftDesignMaterialSnapshot {
  const props = properties ?? material.properties ?? [];
  const current = props.filter((p) => p.designValue !== undefined);
  const yieldRows = current.filter((p) => p.propertyKey === 'yield_strength');
  const yieldOptions: ShaftMaterialYieldOption[] = yieldRows
    .filter((p) => p.designValue !== null && p.designValue > 0)
    .map((p) => ({
      yieldStrengthMPa: p.designValue as number,
      basis: (['minimum_specified', 'typical', 'range', 'maximum_specified', 'user_provided', 'estimated'].includes(p.basis)
        ? p.basis
        : 'typical') as ShaftMaterialYieldOption['basis'],
      provenanceTier: (['verified', 'manufacturer', 'user', 'estimated'].includes(p.provenanceTier)
        ? p.provenanceTier
        : 'estimated') as ShaftMaterialYieldOption['provenanceTier'],
      passEligible: isPassEligibleYieldLike(p),
      conditionLabel: p.conditionLabel ?? null,
      sizeRange: p.sizeRange ?? null,
      sizeRangeMm: parseSizeRangeMm(p.sizeRange),
      sourceName: p.source?.sourceName ?? null,
      sourceRef: sourceRef(p),
      revision: p.revision ?? null,
      isDesignBasis: Boolean(p.isDesignBasis),
    }));

  const designYield =
    yieldOptions.find((o) => o.isDesignBasis) ??
    [...yieldOptions].sort((a, b) => Number(b.passEligible) - Number(a.passEligible))[0] ??
    null;

  const naRow = yieldRows.find((p) => p.basis === 'not_applicable');
  const catalogYield =
    material.yieldStrength !== null && material.yieldStrength !== undefined && Number.isFinite(Number(material.yieldStrength))
      ? Number(material.yieldStrength)
      : null;

  const yieldStrengthMPa = designYield ? designYield.yieldStrengthMPa : catalogYield;
  const passEligible = designYield ? designYield.passEligible : false;

  const eProp = current.find((p) => p.propertyKey === 'elastic_modulus' && p.isDesignBasis) ??
    current.find((p) => p.propertyKey === 'elastic_modulus');
  const eGPa = eProp?.designValue ?? (material.elasticModulus != null ? Number(material.elasticModulus) : null);
  const elasticModulusMPa =
    eGPa !== null && Number.isFinite(eGPa) && eGPa > 0 ? (eGPa < 1000 ? eGPa * 1000 : eGPa) : null;

  const tensileProp = current.find((p) => p.propertyKey === 'tensile_strength' && p.isDesignBasis) ??
    current.find((p) => p.propertyKey === 'tensile_strength');
  const tensile = tensileProp?.designValue ?? (material.tensileStrength != null ? Number(material.tensileStrength) : null);

  const propertyRecords: ShaftMaterialPropertyRecord[] = current.map((p) => ({
    propertyKey: p.propertyKey,
    designValue: p.designValue ?? null,
    valueMin: p.valueMin ?? null,
    valueMax: p.valueMax ?? null,
    unit: p.unit,
    basis: p.basis,
    provenanceTier: p.provenanceTier,
    sourceName: p.source?.sourceName ?? null,
    sourceRef: sourceRef(p),
    conditionLabel: p.conditionLabel ?? null,
    sizeRange: p.sizeRange ?? null,
    revision: p.revision ?? null,
  }));

  return {
    materialId: material.id,
    name: material.name,
    grade: material.designation || material.grade || null,
    yieldStrengthMPa,
    ultimateTensileStrengthMPa: tensile !== null && Number.isFinite(tensile) ? tensile : null,
    elasticModulusMPa,
    provenance: passEligible ? 'DATABASE_VERIFIED' : 'DATABASE_UNVERIFIED',
    source: designYield?.sourceName || material.sourceCitation || material.specification || null,
    propertyBasis: passEligible
      ? 'minimum_specified'
      : designYield?.basis === 'range'
        ? 'range_reference'
        : designYield?.basis === 'user_provided'
          ? 'user_supplied'
          : 'typical',
    condition: material.condition ?? material.heatTreatmentConditions ?? null,
    productForm: material.productForm ?? null,
    propertyVersion: material.propertyVersion ?? null,
    yieldOptions,
    yieldMissingReason:
      yieldStrengthMPa === null
        ? naRow
          ? naRow.notes || `Yield strength is not applicable for '${material.name}' under its governing standard; a yield-based verdict cannot be computed.`
          : `Material '${material.name}' has no sourced yield strength on record; a yield-based verdict cannot be computed.`
        : null,
    properties: propertyRecords,
  };
}
