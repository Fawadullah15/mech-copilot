import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { calculateShaftTorsion, calculateRequiredTorsionDiameter } from '../calculations/torsion.ts';
import { calculateShaftBending } from '../calculations/bending.ts';
import { calculateCombinedStress } from '../calculations/combinedStress.ts';
import { calculatePowerTransmission } from '../calculations/power.ts';
import { calculateFactorOfSafety } from '../calculations/safetyFactor.ts';
import { calculateFullShaftAnalysis, solveMinimumShaftDiameterCombined } from '../calculations/shaft.ts';

/**
 * Integrity regressions for the deterministic shaft engine.
 *
 * Reference case (independently hand-calculated):
 *   d = 45 mm, L = 320 mm, T = 500 N·m, N = 1450 rpm
 *   J = π·d⁴/32 = 402,578 mm⁴
 *   τ = 16T/(πd³) = 27.94 MPa
 *   P = T·2πN/60 = 75.92 kW
 *   φ = T·L/(G·J) = 0.288° at G = 79,000 MPa; 0.286° at G = 79.5 GPa
 */
describe('Shaft engine integrity regressions', () => {
  it('reproduces the reference case: J, tau, power, and angle of twist', () => {
    const torsion = calculateShaftTorsion({
      torque: { value: 500, unit: 'N·m' },
      diameter: { value: 45, unit: 'mm' },
      yieldStrength: { value: 655, unit: 'MPa' },
      targetSafetyFactor: 2.0,
      lengthMm: 320,
      shearModulusGPa: 79.0,
      shearModulusSource: 'test reference G = 79,000 MPa',
    });
    assert.equal(torsion.status, 'pass');
    assert.ok(Math.abs(torsion.result.polarMomentOfInertiaMm4 - 402578) < 5, `J=${torsion.result.polarMomentOfInertiaMm4}`);
    assert.ok(Math.abs(torsion.result.shearStressMPa - 27.94) < 0.05, `tau=${torsion.result.shearStressMPa}`);
    assert.ok(Math.abs((torsion.result.angleOfTwistDeg ?? NaN) - 0.288) < 0.002, `phi=${torsion.result.angleOfTwistDeg}`);
    assert.equal(torsion.result.allowableCriterion, 'Tresca');

    const torsion4140G = calculateShaftTorsion({
      torque: { value: 500, unit: 'N·m' },
      diameter: { value: 45, unit: 'mm' },
      lengthMm: 320,
      shearModulusGPa: 79.5,
      shearModulusSource: 'AISI 4140 catalog G',
    });
    assert.ok(Math.abs((torsion4140G.result.angleOfTwistDeg ?? NaN) - 0.286) < 0.002, `phi4140=${torsion4140G.result.angleOfTwistDeg}`);

    const power = calculatePowerTransmission({ torque: { value: 500, unit: 'N·m' }, rpm: 1450 });
    assert.equal(power.status, 'pass');
    assert.ok(Math.abs(power.result.powerKW - 75.92) < 0.05, `P=${power.result.powerKW}`);
  });

  it('omits angle of twist when no shear modulus is provided (never defaults G)', () => {
    const torsion = calculateShaftTorsion({
      torque: { value: 500, unit: 'N·m' },
      diameter: { value: 45, unit: 'mm' },
      lengthMm: 320,
    });
    assert.equal(torsion.result.angleOfTwistDeg, undefined);
    assert.ok(Math.abs(torsion.result.shearStressMPa - 27.94) < 0.05);
  });

  it('bending verdict compares against Sy/n, not raw Sy', () => {
    // sigma_b = 200 MPa against Sy = 250 MPa with target FoS 2.0 must FAIL
    // (allowable = 125 MPa). The old code compared against 250 MPa and passed.
    const d = 45;
    const sigmaTarget = 200; // MPa
    const zMm3 = (Math.PI * Math.pow(d, 3)) / 32;
    const momentNm = (sigmaTarget * zMm3) / 1000;
    const bending = calculateShaftBending({
      bendingMoment: { value: momentNm, unit: 'N·m' },
      diameter: { value: d, unit: 'mm' },
      yieldStrength: { value: 250, unit: 'MPa' },
      targetSafetyFactor: 2.0,
    });
    assert.ok(Math.abs(bending.result.bendingStressMPa - 200) < 0.5);
    assert.equal(bending.result.allowableStressMPa, 125);
    assert.equal(bending.status, 'fail');
  });

  it('pure-torsion governing diameter satisfies the reported Tresca torsion minimum', () => {
    const sol = solveMinimumShaftDiameterCombined({
      torqueNm: 500,
      radialForceN: 0,
      lengthMm: 320,
      yieldStrengthMPa: 655,
      targetSafetyFactor: 2.0,
      criterion: 'Von Mises',
    });
    assert.ok(Math.abs(sol.torsionOnlyDiameterMm - 24.96) < 0.05, `d_torsion=${sol.torsionOnlyDiameterMm}`);
    assert.ok(
      Math.abs(sol.requiredDiameterMm - sol.torsionOnlyDiameterMm) < 0.05,
      `required=${sol.requiredDiameterMm} must not be below torsion-only minimum ${sol.torsionOnlyDiameterMm}`
    );
    assert.equal(sol.governingConstraint, 'torsion_stress');
  });

  it('sizing refuses missing yield strength or target safety factor instead of inventing defaults', () => {
    assert.throws(
      () => solveMinimumShaftDiameterCombined({ torqueNm: 500, yieldStrengthMPa: 0, targetSafetyFactor: 2.0 }),
      /INPUT_INCOMPLETE: yieldStrengthMPa/
    );
    assert.throws(
      () => solveMinimumShaftDiameterCombined({ torqueNm: 500, yieldStrengthMPa: 655 }),
      /INPUT_INCOMPLETE: targetSafetyFactor/
    );
    assert.throws(() => calculateRequiredTorsionDiameter(500, 'N·m'), /INPUT_INCOMPLETE/);
  });

  it('zero load reports FoS as null with a warning, never the 999 sentinel', () => {
    const combined = calculateCombinedStress({
      bendingStressMPa: 0,
      shearStressMPa: 0,
      yieldStrengthMPa: 655,
      criterion: 'Von Mises',
      targetSafetyFactor: 2.0,
    });
    assert.equal(combined.result.factorOfSafety, null);
    assert.equal(combined.result.marginPercent, null);
    assert.equal(combined.status, 'warning');

    const fos = calculateFactorOfSafety({ strengthMPa: 655, appliedStressMPa: 0, targetSafetyFactor: 2.0 });
    assert.equal(fos.result.factorOfSafety, null);
    assert.equal(fos.status, 'warning');
  });

  it('factor of safety refuses non-finite strength instead of substituting 655 MPa', () => {
    const fos = calculateFactorOfSafety({ strengthMPa: NaN, appliedStressMPa: 100, targetSafetyFactor: 2.0 });
    assert.equal(fos.status, 'fail');
    assert.equal(fos.result.factorOfSafety, null);
    assert.ok(fos.warnings.some((w) => w.includes('INPUT_INCOMPLETE')));
  });

  it('power rejects negative torque and negative rpm instead of absolutising them', () => {
    const negRpm = calculatePowerTransmission({ torque: { value: 500, unit: 'N·m' }, rpm: -1450 });
    assert.equal(negRpm.status, 'fail');
    const negTorque = calculatePowerTransmission({ torque: { value: -500, unit: 'N·m' }, rpm: 1450 });
    assert.equal(negTorque.status, 'fail');
  });

  it('torsion allowable requires an explicit target safety factor', () => {
    const torsion = calculateShaftTorsion({
      torque: { value: 500, unit: 'N·m' },
      diameter: { value: 45, unit: 'mm' },
      yieldStrength: { value: 655, unit: 'MPa' },
    });
    assert.equal(torsion.status, 'fail');
    assert.equal(torsion.result.allowableShearStressMPa, undefined);
    // The stress itself is still reported; only the pass/fail verdict is refused.
    assert.ok(Math.abs(torsion.result.shearStressMPa - 27.94) < 0.05);
  });

  it('composite analysis is labelled PRELIMINARY and carries twist with G source', () => {
    const full = calculateFullShaftAnalysis({
      torqueNm: 500,
      radialForceN: 2500,
      diameterMm: 45,
      lengthMm: 320,
      rpm: 1450,
      yieldStrengthMPa: 655,
      tensileStrengthMPa: 1020,
      elasticModulusGPa: 205,
      targetSafetyFactor: 2.0,
      operatingTempC: 20,
      criterion: 'Von Mises',
      shearModulusGPa: 79.5,
      shearModulusSource: 'AISI 4140 catalog',
    });
    assert.equal(full.validationStatus, 'PRELIMINARY');
    assert.ok(full.summary.startsWith('PRELIMINARY'));
    assert.ok(Math.abs((full.angleOfTwistDeg ?? NaN) - 0.286) < 0.002);
    assert.ok(full.summary.includes('G = 79.5 GPa'));
    // Bending allowable must be Sy/n = 327.5 MPa, not 655 MPa.
    assert.equal(full.bending.result.allowableStressMPa, 327.5);
  });
});
