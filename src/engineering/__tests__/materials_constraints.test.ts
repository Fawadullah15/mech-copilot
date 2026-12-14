import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { materials, getMaterialById } from '../../data/materials';
import {
  evaluateMaterialSuitability,
  rankMaterialsForDesign,
  generateStiffnessStrengthInsight,
  getShearModulusGPa,
  DESIGN_LIMITS,
} from '../constraints';
import { isCompleteMaterial, type DesignParameters } from '../../types';

describe('Material Intelligence & Metallurgy Verification Tests', () => {
  test('all catalog materials carry traceable metadata; verified status requires sourced minimums', () => {
    assert.equal(materials.length, 14, 'Catalog holds 10 legacy records + 4 Phase 6 sourced records');

    const expectedIds = [
      'aisi-4140',
      'aisi-1045',
      'al-6061-t6',
      'ss-304',
      'ti-grade-5',
      'aisi-4340',
      'inconel-718',
      'bronze-c932',
      'ss-316',
      'al-7075-t6',
      'aisi-4140-qt',
      'aisi-1020',
      'ss-316l',
      'ci-a48-35',
    ];

    // Phase 6: verified only where a sourced specified-minimum yield (or, for
    // gray iron, the defining tensile minimum) is on record.
    const expectedVerified = new Set(['aisi-1045', 'ss-304', 'aisi-4140-qt', 'ss-316l', 'ci-a48-35']);

    for (const id of expectedIds) {
      const mat = getMaterialById(id);
      assert.ok(mat, `Material ${id} must exist in registry`);
      assert.ok(mat.designation, `${id} must have UNS designation`);
      assert.ok(mat.condition, `${id} must have condition/heat treat specified`);
      assert.ok(mat.specification, `${id} must have standard ASTM/AMS specification`);
      assert.ok(mat.sourceCitation, `${id} must have bibliographic source citation`);
      assert.equal(
        mat.verificationStatus,
        expectedVerified.has(id) ? 'verified' : 'unverified',
        `${id} verification status must reflect its sourced property basis`
      );
      assert.ok(mat.assumptions && mat.assumptions.length > 0, `${id} must state engineering assumptions`);
      assert.ok(mat.limitations && mat.limitations.length > 0, `${id} must state engineering limitations`);
    }

    // Gray cast iron: no yield strength exists to invent.
    const castIron = getMaterialById('ci-a48-35')!;
    assert.equal(castIron.yieldStrength, null, 'ASTM A48 specifies no yield strength for gray iron');
    assert.equal(castIron.tensileStrength, 241, 'Class 35 minimum tensile strength is 241 MPa');
  });

  test('shear modulus G satisfies isotropic elasticity G = E / [2*(1+nu)] within 1% where sourced', () => {
    for (const mat of materials) {
      // Records whose sources state no Poisson ratio keep it missing rather
      // than carrying an invented value (304/316L/6061 Phase 6 records).
      if (mat.poissonsRatio == null || mat.elasticModulus == null) {
        assert.equal(mat.shearModulus ?? null, null, `${mat.id} must not carry a shear modulus without sourced E and nu`);
        continue;
      }
      // Gray cast iron moduli are independent database ranges (E 100–119 GPa,
      // G 40–48 GPa) and stress-dependent; range minima are not a paired
      // isotropic measurement, so the identity check does not apply.
      if (mat.id === 'ci-a48-35') continue;
      assert.ok(isCompleteMaterial(mat), `${mat.id} with E and nu must be complete for this check`);
      const G_calculated = mat.elasticModulus / (2 * (1 + mat.poissonsRatio));
      const G_tabulated = getShearModulusGPa(mat);

      const percentDiff = Math.abs((G_tabulated - G_calculated) / G_calculated) * 100;
      assert.ok(
        percentDiff < 1.0,
        `Material ${mat.name} shear modulus mismatch: G_tab=${G_tabulated}, G_calc=${G_calculated.toFixed(2)} (${percentDiff.toFixed(2)}% diff)`
      );
    }
  });

  test('temperature limits are only stated where sourced', () => {
    const al6061 = getMaterialById('al-6061-t6')!;
    const inconel718 = getMaterialById('inconel-718')!;
    const steel4140 = getMaterialById('aisi-4140')!;

    // Phase 6: the Kaiser rod & bar datasheet states no service-temperature
    // limit, so the sourced 6061 record leaves it missing instead of
    // carrying an unsourced 150°C figure.
    assert.equal(al6061.maxOperatingTempC ?? null, null, '6061-T6 sourced record must not invent a temperature limit');
    assert.equal(inconel718.maxOperatingTempC, 650, 'Inconel 718 legacy record retains its stated 650°C limit');
    assert.equal(steel4140.maxOperatingTempC, 425, '4140 legacy record retains its stated ~425°C limit');
  });
});

describe('Design Constraints & Decision Support Tests', () => {
  const nominalParams: DesignParameters = {
    materialId: 'aisi-4140',
    diameter: 45,
    length: 320,
    torque: 450,
    force: 2500,
    rpm: 1450,
    safetyFactor: 2.0,
    temperature: 50,
  };

  test('analytical torsional twist formula matches hand calculation (θ = TL / GJ)', () => {
    // Hand calculation:
    // d = 40 mm, L = 1000 mm, T = 500 Nm, G = 79.5 GPa
    // J = pi * 0.04^4 / 32 = 2.513274e-7 m^4
    // theta_rad = (500 * 1.0) / (79.5e9 * 2.513274e-7) = 0.025024 rad
    // theta_deg = 0.025024 * (180 / pi) = 1.4338 deg/m
    const mat = getMaterialById('aisi-4140')!;
    const testParams: DesignParameters = {
      ...nominalParams,
      diameter: 40,
      length: 1000,
      torque: 500,
      force: 0,
    };

    const evaluation = evaluateMaterialSuitability({ material: mat, params: testParams });
    const expectedTwist = (500 * 1.0) / (79.5e9 * ((Math.PI * Math.pow(0.04, 4)) / 32)) * (180 / Math.PI);

    assert.ok(
      Math.abs(evaluation.torsionalTwistDegPerMeter - expectedTwist) < 0.01,
      `Calculated twist (${evaluation.torsionalTwistDegPerMeter}) matches analytical (${expectedTwist})`
    );

    // Since twist is 1.43°/m > 1.0°/m, twist constraint should be 'warning'
    const twistConstraint = evaluation.allConstraints.find((c) => c.type === 'torsional_twist')!;
    assert.equal(twistConstraint.status, 'warning');
  });

  test('bearing journal slope matches beam theory (θ = FL² / 16EI)', () => {
    const mat = getMaterialById('aisi-4140')!;
    const testParams: DesignParameters = {
      ...nominalParams,
      diameter: 40,
      length: 500,
      force: 5000,
      torque: 0,
    };

    const evaluation = evaluateMaterialSuitability({ material: mat, params: testParams });
    const I = (Math.PI * Math.pow(0.04, 4)) / 64;
    const E = 205e9;
    const expectedSlope = (5000 * Math.pow(0.5, 2)) / (16 * E * I);

    assert.ok(
      Math.abs(evaluation.bearingSlopeRad - expectedSlope) < 1e-6,
      `Slope (${evaluation.bearingSlopeRad}) matches analytical (${expectedSlope})`
    );

    // Expected slope is ~0.00303 rad > 0.002 rad critical limit, so status must be 'fail'
    const slopeConstraint = evaluation.allConstraints.find((c) => c.type === 'bearing_slope')!;
    assert.equal(slopeConstraint.status, 'fail');
    assert.ok(slopeConstraint.message.includes('CRITICAL BEARING MISALIGNMENT'));
  });

  test('stiffness constancy law: carbon vs alloy steels have identical deflection and twist', () => {
    const steel1045 = getMaterialById('aisi-1045')!;
    const steel4140 = getMaterialById('aisi-4140')!;
    const steel4340 = getMaterialById('aisi-4340')!;

    const eval1045 = evaluateMaterialSuitability({ material: steel1045, params: nominalParams });
    const eval4140 = evaluateMaterialSuitability({ material: steel4140, params: nominalParams });
    const eval4340 = evaluateMaterialSuitability({ material: steel4340, params: nominalParams });

    // Both have E = 205 GPa, so deflection must be IDENTICAL within floating point precision
    assert.equal(
      eval1045.centerDeflectionMm.toFixed(5),
      eval4140.centerDeflectionMm.toFixed(5),
      '1045 and 4140 deflection must be identical'
    );
    assert.equal(
      eval4140.centerDeflectionMm.toFixed(5),
      eval4340.centerDeflectionMm.toFixed(5),
      '4140 and 4340 deflection must be identical'
    );

    // Torsional twist must be identical
    assert.equal(
      eval1045.torsionalTwistDegPerMeter.toFixed(4),
      eval4140.torsionalTwistDegPerMeter.toFixed(4),
      '1045 and 4140 torsional twist must be identical'
    );

    // But yield reserve / factor of safety must reflect the higher strength
    assert.ok(eval4140.factorOfSafety !== null && eval1045.factorOfSafety !== null && eval4340.factorOfSafety !== null, 'FoS must be defined under load');
    assert.ok(
      (eval4140.factorOfSafety as number) > (eval1045.factorOfSafety as number),
      '4140 must have higher FoS than 1045'
    );
    assert.ok(
      (eval4340.factorOfSafety as number) > (eval4140.factorOfSafety as number),
      '4340 must have higher FoS than 4140'
    );

    // Check explanation generator
    const insight = generateStiffnessStrengthInsight(steel1045, steel4140);
    assert.ok(insight.includes("Stiffness Constancy Law"));
    assert.ok(insight.includes("ZERO change in shaft deflection"));
  });

  test('temperature limit constraint detects thermal over-limit and unsourced limits', () => {
    const inconel718 = getMaterialById('inconel-718')!;
    const hotParams: DesignParameters = {
      ...nominalParams,
      temperature: 700, // Exceeds the stated 650°C rating
    };

    const evaluation = evaluateMaterialSuitability({ material: inconel718, params: hotParams });
    const tempConstraint = evaluation.allConstraints.find((c) => c.type === 'temperature')!;
    assert.equal(tempConstraint.status, 'fail');
    assert.ok(tempConstraint.message.includes('THERMAL OVERHEAT'));

    // A material without a sourced temperature limit warns instead of
    // silently passing against an assumed limit.
    const al6061 = getMaterialById('al-6061-t6')!;
    const alEval = evaluateMaterialSuitability({ material: al6061, params: { ...nominalParams, temperature: 180 } });
    const alTemp = alEval.allConstraints.find((c) => c.type === 'temperature')!;
    assert.equal(alTemp.status, 'warning');
    assert.ok(alTemp.message.includes('No sourced service-temperature limit'));
  });

  test('incomplete material (gray cast iron) fails suitability explicitly', () => {
    const castIron = getMaterialById('ci-a48-35')!;
    const evaluation = evaluateMaterialSuitability({ material: castIron, params: nominalParams });
    assert.equal(evaluation.overallStatus, 'fail');
    assert.equal(evaluation.factorOfSafety, null);
    assert.ok(evaluation.governingConstraint.message.includes('yieldStrength'));
  });

  test('slenderness ratio constraint detects excessive aspect ratio L/d > 40', () => {
    const mat = getMaterialById('aisi-4140')!;
    const slenderParams: DesignParameters = {
      ...nominalParams,
      diameter: 10,
      length: 500, // L/d = 50 > 40
    };

    const evaluation = evaluateMaterialSuitability({ material: mat, params: slenderParams });
    const slendernessConstraint = evaluation.allConstraints.find((c) => c.type === 'slenderness')!;
    assert.equal(slendernessConstraint.status, 'fail');
    assert.ok(slendernessConstraint.message.includes('EXCESSIVE SLENDERNESS'));
  });

  test('rankMaterialsForDesign returns valid sorted list of all catalog materials', () => {
    const rankings = rankMaterialsForDesign(materials, nominalParams);
    assert.equal(rankings.length, materials.length, 'Rankings must include every catalog material');

    // First element should have high suitability
    const top = rankings[0];
    assert.ok(top.suitabilityScore >= rankings[rankings.length - 1].suitabilityScore);
    assert.ok(top.overallStatus === 'pass' || top.overallStatus === 'warning');
  });
});
