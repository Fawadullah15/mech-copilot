import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShaftMaterialSnapshot,
  isPassEligibleYieldLike,
  parseSizeRangeMm,
  type MaterialLike,
  type MaterialPropertyLike,
} from '../materials/materialSnapshot.ts';
import { compareMaterials } from '../materials/materialComparison.ts';
import { selectShaftMaterials } from '../materials/materialSelection.ts';
import { runShaftDesignCalculation } from '../shaftDesign/engine.ts';

/**
 * Phase 6 slice F2: deterministic materials engines.
 *
 * Verifies PASS gating by sourced yield basis and size range, honest
 * comparison (missing values explicit, no arbitrary scores), and
 * deterministic shaft material selection through the Phase 3 engine.
 * Synthetic candidates mirror the sourced seed shapes; no invented
 * properties are treated as verified.
 */

function prop(partial: Partial<MaterialPropertyLike> & { propertyKey: string }): MaterialPropertyLike {
  return {
    designValue: null,
    unit: 'MPa',
    basis: 'typical',
    provenanceTier: 'manufacturer',
    sourceId: 'src-test',
    source: { sourceName: 'Test Datasheet', organization: 'Test Org', documentId: 'TEST-1', referenceUrl: 'https://example.invalid/test' },
    conditionLabel: null,
    productForm: null,
    sizeRange: null,
    isDesignBasis: false,
    revision: 1,
    ...partial,
  };
}

const qt4140: { material: MaterialLike; properties: MaterialPropertyLike[] } = {
  material: {
    id: 'aisi-4140-qt',
    name: 'AISI 4140 Q&T',
    grade: '4140',
    condition: 'Quenched & tempered',
    yieldStrength: 740,
    tensileStrength: 950,
    elasticModulus: 205,
    density: 7850,
    verificationStatus: 'verified',
    propertyVersion: 3,
  },
  properties: [
    prop({ propertyKey: 'yield_strength', designValue: 740, basis: 'minimum_specified', provenanceTier: 'manufacturer', sizeRange: '10–100 mm', isDesignBasis: true }),
    prop({ propertyKey: 'tensile_strength', designValue: 950, basis: 'minimum_specified', provenanceTier: 'manufacturer', sizeRange: '10–100 mm' }),
    prop({ propertyKey: 'elastic_modulus', designValue: 205, unit: 'GPa', basis: 'typical', provenanceTier: 'manufacturer' }),
    prop({ propertyKey: 'density', designValue: 7850, unit: 'kg/m3', basis: 'typical', provenanceTier: 'manufacturer' }),
  ],
};

const ss304: { material: MaterialLike; properties: MaterialPropertyLike[] } = {
  material: {
    id: 'ss-304',
    name: 'Stainless Steel 304',
    grade: '304 / 1.4301',
    condition: 'Annealed bar',
    yieldStrength: 190,
    tensileStrength: 500,
    elasticModulus: 193,
    density: 7900,
    verificationStatus: 'verified',
    propertyVersion: 2,
  },
  properties: [
    prop({ propertyKey: 'yield_strength', designValue: 190, basis: 'minimum_specified', provenanceTier: 'verified', sizeRange: '≤160 mm', isDesignBasis: true }),
    prop({ propertyKey: 'elastic_modulus', designValue: 193, unit: 'GPa', basis: 'typical', provenanceTier: 'manufacturer' }),
    prop({ propertyKey: 'density', designValue: 7900, unit: 'kg/m3', basis: 'typical', provenanceTier: 'manufacturer' }),
  ],
};

const al6061: { material: MaterialLike; properties: MaterialPropertyLike[] } = {
  material: {
    id: 'al-6061-t6',
    name: 'Aluminum 6061-T6',
    grade: '6061-T6',
    condition: 'T6 rod & bar',
    yieldStrength: 276,
    tensileStrength: 310,
    elasticModulus: 68.9,
    density: 2700,
    verificationStatus: 'unverified',
    propertyVersion: 1,
  },
  properties: [
    prop({ propertyKey: 'yield_strength', designValue: 276, basis: 'typical', provenanceTier: 'manufacturer', isDesignBasis: true }),
    prop({ propertyKey: 'elastic_modulus', designValue: 68.9, unit: 'GPa', basis: 'typical', provenanceTier: 'manufacturer' }),
    prop({ propertyKey: 'density', designValue: 2700, unit: 'kg/m3', basis: 'typical', provenanceTier: 'manufacturer' }),
  ],
};

const castIron: { material: MaterialLike; properties: MaterialPropertyLike[] } = {
  material: {
    id: 'cast-iron-a48-35',
    name: 'Gray Iron ASTM A48 Class 35',
    grade: 'A48 Class 35',
    condition: 'As-cast',
    yieldStrength: null,
    tensileStrength: 241,
    elasticModulus: 100,
    density: 7150,
    verificationStatus: 'verified',
    propertyVersion: 1,
  },
  properties: [
    prop({ propertyKey: 'yield_strength', designValue: null, basis: 'not_applicable', provenanceTier: 'verified', notes: 'Gray iron has no specified yield strength.' }),
    prop({ propertyKey: 'tensile_strength', designValue: 241, basis: 'minimum_specified', provenanceTier: 'verified' }),
    prop({ propertyKey: 'density', designValue: 7150, unit: 'kg/m3', basis: 'typical', provenanceTier: 'manufacturer' }),
  ],
};

const REQ = {
  powerKw: 75,
  speedRpm: 1450,
  lengthMm: 320,
  targetSafetyFactor: 2,
};

describe('Phase 6 F2: material snapshot builder', () => {
  it('parses size ranges including bounds and exact sections', () => {
    assert.deepEqual(parseSizeRangeMm('10–100 mm'), { minMm: 10, maxMm: 100 });
    assert.deepEqual(parseSizeRangeMm('≤160 mm'), { minMm: null, maxMm: 160 });
    assert.deepEqual(parseSizeRangeMm('25 mm'), { minMm: 25, maxMm: 25 });
    assert.equal(parseSizeRangeMm(null), null);
    assert.equal(parseSizeRangeMm(''), null);
  });

  it('gates PASS eligibility on sourced specified minima only', () => {
    assert.equal(isPassEligibleYieldLike(qt4140.properties[0]), true);
    assert.equal(isPassEligibleYieldLike(al6061.properties[0]), false, 'typical yield is not PASS-eligible');
    assert.equal(
      isPassEligibleYieldLike(prop({ propertyKey: 'yield_strength', designValue: 500, basis: 'minimum_specified', provenanceTier: 'estimated' })),
      false,
      'estimated tier never supports PASS'
    );
    assert.equal(
      isPassEligibleYieldLike(prop({ propertyKey: 'yield_strength', designValue: 500, basis: 'minimum_specified', provenanceTier: 'verified', sourceId: null, source: null })),
      false,
      'a source is required'
    );
  });

  it('builds snapshots with yield options, sources and revisions', () => {
    const snap = buildShaftMaterialSnapshot(qt4140.material, qt4140.properties);
    assert.equal(snap.yieldStrengthMPa, 740);
    assert.equal(snap.yieldOptions?.length, 1);
    assert.equal(snap.yieldOptions?.[0].passEligible, true);
    assert.equal(snap.yieldOptions?.[0].sizeRange, '10–100 mm');
    assert.deepEqual(snap.yieldOptions?.[0].sizeRangeMm, { minMm: 10, maxMm: 100 });
    assert.equal(snap.propertyVersion, 3);
    assert.ok((snap.properties?.length ?? 0) >= 4, 'property records preserved for historical snapshots');
  });

  it('keeps gray-iron yield missing with an explicit not-applicable reason', () => {
    const snap = buildShaftMaterialSnapshot(castIron.material, castIron.properties);
    assert.equal(snap.yieldStrengthMPa, null);
    assert.match(snap.yieldMissingReason ?? '', /not applicable|no specified yield/i);
  });
});

describe('Phase 6 F2: shaft engine material gating', () => {
  const lookup = (id: string) => {
    const found = [qt4140, ss304, al6061, castIron].find((c) => c.material.id === id);
    return found ? buildShaftMaterialSnapshot(found.material, found.properties) : null;
  };

  const inputFor = (materialId: string, diameterMm?: number) =>
    ({
      operating: { power: { value: 75, unit: 'kW' }, speed: { value: 1450, unit: 'RPM' } },
      loading: { bendingMoment: { value: 0, unit: 'Nm' } },
      geometry: {
        ...(diameterMm !== undefined ? { diameter: { value: diameterMm, unit: 'mm' } } : {}),
        length: { value: 320, unit: 'mm' },
      },
      material: { materialId },
      requirements: { targetSafetyFactor: 2.0, criterion: 'von_mises' },
    }) as any;

  it('passes at Ø45 mm with a sourced 4140 Q&T minimum inside its size range', () => {
    const result = runShaftDesignCalculation(inputFor('aisi-4140-qt', 45), lookup as any);
    assert.equal(result.status, 'PASS');
    assert.equal(result.material?.yieldStrengthMPa, 740);
  });

  it('returns INCOMPLETE when the diameter is outside every sourced yield size range', () => {
    const result = runShaftDesignCalculation(inputFor('ss-304', 200), lookup as any);
    assert.equal(result.status, 'INCOMPLETE');
    assert.ok(
      JSON.stringify(result).includes('MATERIAL_SIZE_RANGE') || /size range/i.test(JSON.stringify(result)),
      'size-range limitation is stated explicitly'
    );
  });

  it('never passes on a typical-only yield (6061-T6 stays preliminary)', () => {
    const result = runShaftDesignCalculation(inputFor('al-6061-t6'), lookup as any);
    assert.notEqual(result.status, 'PASS');
    assert.equal(result.status, 'INCOMPLETE');
  });
});

describe('Phase 6 F2: material comparison', () => {
  it('shows missing and not-applicable values explicitly with sources', () => {
    const comparison = compareMaterials([qt4140, castIron]);
    const yieldRow = comparison.rows.find((r) => r.propertyKey === 'yield_strength');
    assert.ok(yieldRow);
    const ironYield = yieldRow.values.find((v) => v.materialId === 'cast-iron-a48-35');
    assert.ok(ironYield);
    assert.match(ironYield.display, /not applicable|unavailable/i);
    const qtYield = yieldRow.values.find((v) => v.materialId === 'aisi-4140-qt');
    assert.match(qtYield?.display ?? '', /740/);
    assert.match(qtYield?.display ?? '', /min/i, 'basis is shown with the value');
    assert.ok(comparison.warnings.some((w) => /static/i.test(w)), 'static-only scope is stated');
  });

  it('flags mixed bases instead of ranking by a single property', () => {
    const comparison = compareMaterials([qt4140, al6061]);
    const yieldRow = comparison.rows.find((r) => r.propertyKey === 'yield_strength');
    const notes = [...(yieldRow?.comparabilityNotes ?? []), ...comparison.warnings].join(' ');
    assert.match(notes, /typical|basis|minimum/i);
    assert.ok(comparison.tradeoffs.length > 0, 'deterministic trade-offs are explained');
    assert.ok(!('score' in comparison), 'no arbitrary score is produced');
  });
});

describe('Phase 6 F2: deterministic material selection', () => {
  it('marks 4140 Q&T eligible with a PASS and orders eligible candidates by mass', () => {
    const selection = selectShaftMaterials([ss304, qt4140, al6061, castIron], REQ);
    const qt = selection.eligible.find((e) => e.materialId === 'aisi-4140-qt');
    assert.ok(qt, '4140 Q&T is eligible');
    assert.equal(qt.status, 'PASS');
    assert.ok((qt.estimatedMassKg ?? 0) > 0, 'mass estimated from density and sized diameter');
    const masses = selection.eligible.map((e) => e.estimatedMassKg ?? Number.POSITIVE_INFINITY);
    assert.deepEqual(masses, [...masses].sort((a, b) => a - b), 'eligible ordered by estimated mass');
    assert.match(selection.orderingCriterion, /mass/i);
    assert.match(selection.scopeNote, /fatigue/i, 'unassessed checks are named');
  });

  it('keeps typical-yield and no-yield materials ineligible with reasons', () => {
    const selection = selectShaftMaterials([qt4140, al6061, castIron], REQ);
    const al = selection.ineligible.find((e) => e.materialId === 'al-6061-t6');
    assert.ok(al, '6061-T6 typical yield cannot produce a verified PASS');
    assert.ok(al.reasons.length > 0);
    const iron = selection.ineligible.find((e) => e.materialId === 'cast-iron-a48-35');
    assert.ok(iron, 'gray iron without yield is ineligible for yield-based sizing');
    assert.match(iron.reasons.join(' '), /yield/i);
  });

  it('sizes SS 304 to a larger diameter than 4140 Q&T at the same load', () => {
    const selection = selectShaftMaterials([qt4140, ss304], REQ);
    const qt = selection.eligible.find((e) => e.materialId === 'aisi-4140-qt');
    const ss = selection.eligible.find((e) => e.materialId === 'ss-304');
    assert.ok(qt && ss, 'both sourced-minimum materials are eligible');
    assert.ok((ss.requiredDiameterMm ?? 0) > (qt.requiredDiameterMm ?? 0), 'lower yield needs a larger shaft');
  });

  it('fails candidates that exceed a stated mass limit', () => {
    const selection = selectShaftMaterials([qt4140], { ...REQ, maxMassKg: 0.5 });
    assert.equal(selection.eligible.length, 0);
    assert.match(selection.ineligible[0].reasons.join(' '), /mass/i);
  });

  it('accepts a user-confirmed yield explicitly, labelled as user-provided', () => {
    const selection = selectShaftMaterials([al6061], { ...REQ, userConfirmedYields: { 'al-6061-t6': 276 } });
    const al = selection.eligible.find((e) => e.materialId === 'al-6061-t6');
    assert.ok(al, 'user-confirmed yield can support PASS');
    assert.equal(al.userConfirmedYield, true);
    assert.match(al.yieldBasis ?? '', /user/i);
  });
});
