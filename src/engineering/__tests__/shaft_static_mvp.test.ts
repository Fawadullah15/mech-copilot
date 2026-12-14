import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  runSolidShaftStaticAnalysis,
  sizeSolidCircularShaft,
  verifySolidCircularShaft,
  normalizeShaftLengthToMm,
  normalizeShaftTorqueToNmm,
  normalizeShaftStressToMPa,
  normalizeShaftPowerToW,
  normalizeShaftSpeedToRpm,
  UnitConversionError,
  type ShaftStaticMaterialInput,
} from '../shaftStatic';

const VERIFIED_TEST_STEEL: ShaftStaticMaterialInput = {
  materialId: 'ref-steel-250',
  name: 'Reference Structural Steel (Sy = 250 MPa)',
  grade: 'Ref-250',
  condition: 'As-Rolled',
  yieldStrength: { value: 250, unit: 'MPa' },
  provenance: 'DATABASE_VERIFIED',
  propertyBasis: 'minimum_specified',
  dataQualityStatus: 'verified',
  sourceOrganization: 'Independent Reference Fixture',
  sourceDocument: 'Phase 2 Reference Case A',
};

describe('Phase 2: Solid Circular Shaft Static Engine — Independent Reference Tests', () => {
  it('Reference Case A: Combined bending and torsion matches hand-derived analytical values', () => {
    // Independent analytical derivation:
    // T = 500 N*m = 500,000 N*mm, M = 300 N*m = 300,000 N*mm, d = 40 mm, Sy = 250 MPa, n_req = 2
    // sigma_b = 32 * 300,000 / (pi * 40^3) = 47.7464829276 MPa
    // tau_max = 16 * 500,000 / (pi * 40^3) = 39.7887357730 MPa
    // sigma_vm = sqrt(sigma_b^2 + 3 * tau_max^2) = 83.8400720604 MPa
    // n_actual = 250 / 83.8400720604 = 2.9818676685
    // d_min = [ (16 * 2 / (pi * 250)) * sqrt(4 * 300,000^2 + 3 * 500,000^2) ]^(1/3) = 35.0139006055 mm
    const res = verifySolidCircularShaft({
      torque: { value: 500, unit: 'N·m' },
      bendingMoment: { value: 300, unit: 'N·m' },
      diameter: { value: 40, unit: 'mm' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });

    assert.strictEqual(res.status, 'PASSED');
    assert.strictEqual(res.verifiedDiameterMm, 40);
    assert.strictEqual(res.selectedDiameterMm, 40);
    assert.ok(res.stresses !== null);
    assert.ok(res.safetyFactor !== null);
    assert.ok(res.theoreticalMinDiameterMm !== null);

    assert.ok(Math.abs(res.stresses.bendingStressMPa - 47.74648) < 1e-4);
    assert.ok(Math.abs(res.stresses.torsionalShearStressMPa - 39.78874) < 1e-4);
    assert.ok(Math.abs(res.stresses.vonMisesStressMPa - 83.84007) < 1e-4);
    assert.strictEqual(typeof res.safetyFactor.actualSafetyFactor, 'number');
    assert.ok(Math.abs((res.safetyFactor.actualSafetyFactor as number) - 2.98187) < 1e-4);
    assert.strictEqual(res.safetyFactor.satisfied, true);
    assert.ok(Math.abs(res.theoreticalMinDiameterMm - 35.01390) < 1e-4);
  });

  it('Reference Case B: Power calculation matches P = 2*pi*n*T / 60', () => {
    // Independent hand calculation: P = 2 * pi * 1450 * 500 / 60 = 75,921.82246 W = 75.92182 kW
    const res = sizeSolidCircularShaft({
      torque: { value: 500, unit: 'N·m' },
      bendingMoment: { value: 0, unit: 'N·m' },
      rotationalSpeed: { value: 1450, unit: 'RPM' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });

    assert.strictEqual(res.status, 'PASSED');
    assert.ok(res.powerRelationship !== null);
    assert.ok(Math.abs(res.powerRelationship.calculatedPowerKW - 75.92182) < 1e-4);
    assert.ok(Math.abs(res.powerRelationship.calculatedPowerW - 75921.82246) < 1e-3);
  });

  it('Reference Case C: Pure torsion (M = 0, T = 500 Nm)', () => {
    const res = verifySolidCircularShaft({
      torque: { value: 500, unit: 'N·m' },
      bendingMoment: { value: 0, unit: 'N·m' },
      diameter: { value: 40, unit: 'mm' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });

    assert.strictEqual(res.status, 'PASSED');
    assert.strictEqual(res.stresses!.bendingStressMPa, 0);
    // tau = 39.7887358 MPa, sigma_vm = sqrt(3) * tau = 68.916111 MPa
    assert.ok(Math.abs(res.stresses!.torsionalShearStressMPa - 39.78874) < 1e-4);
    assert.ok(Math.abs(res.stresses!.vonMisesStressMPa - 68.91611) < 1e-4);
  });

  it('Reference Case D: Pure bending (T = 0, M = 300 Nm)', () => {
    const res = verifySolidCircularShaft({
      torque: { value: 0, unit: 'N·m' },
      bendingMoment: { value: 300, unit: 'N·m' },
      diameter: { value: 40, unit: 'mm' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });

    assert.strictEqual(res.status, 'PASSED');
    assert.strictEqual(res.stresses!.torsionalShearStressMPa, 0);
    assert.ok(Math.abs(res.stresses!.bendingStressMPa - 47.74648) < 1e-4);
    assert.ok(Math.abs(res.stresses!.vonMisesStressMPa - 47.74648) < 1e-4);
  });

  it('Reference Case E: Undersized diameter returns FAILED and null verifiedDiameterMm', () => {
    // Required d_min is ~35.0139 mm; 30 mm must FAIL
    const res = verifySolidCircularShaft({
      torque: { value: 500, unit: 'N·m' },
      bendingMoment: { value: 300, unit: 'N·m' },
      diameter: { value: 30, unit: 'mm' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });

    assert.strictEqual(res.status, 'FAILED');
    assert.strictEqual(res.verifiedDiameterMm, null);
    assert.strictEqual(res.safetyFactor!.satisfied, false);
    assert.ok((res.safetyFactor!.actualSafetyFactor as number) < 2);
  });

  it('Reference Case F: Zero loading returns explicit unbounded FoS without Infinity or NaN', () => {
    const res = verifySolidCircularShaft({
      torque: { value: 0, unit: 'N·m' },
      bendingMoment: { value: 0, unit: 'N·m' },
      diameter: { value: 40, unit: 'mm' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });

    assert.strictEqual(res.status, 'PASSED');
    assert.strictEqual(res.theoreticalMinDiameterMm, 0);
    assert.strictEqual(res.stresses!.vonMisesStressMPa, 0);
    assert.deepStrictEqual(res.safetyFactor!.actualSafetyFactor, {
      unbounded: true,
      reason: 'ZERO_APPLIED_STRESS',
    });
    const serialized = JSON.stringify(res);
    assert.ok(!serialized.includes('Infinity'));
    assert.ok(!serialized.includes('NaN'));
  });

  it('Reference Case G: Input validation, unit conversions, edge cases, and power consistency', () => {
    // Missing torque
    assert.strictEqual(
      sizeSolidCircularShaft({
        bendingMoment: { value: 300, unit: 'N·m' },
        requiredSafetyFactor: 2,
        material: VERIFIED_TEST_STEEL,
      }).status,
      'NEEDS_INPUT'
    );

    // Missing diameter in verify mode
    assert.strictEqual(
      verifySolidCircularShaft({
        torque: { value: 500, unit: 'N·m' },
        bendingMoment: { value: 300, unit: 'N·m' },
        requiredSafetyFactor: 2,
        material: VERIFIED_TEST_STEEL,
      }).status,
      'NEEDS_INPUT'
    );

    // Missing yield strength
    assert.strictEqual(
      sizeSolidCircularShaft({
        torque: { value: 500, unit: 'N·m' },
        bendingMoment: { value: 300, unit: 'N·m' },
        requiredSafetyFactor: 2,
      }).status,
      'NEEDS_INPUT'
    );

    // Missing required safety factor (no silent default 2.0)
    assert.strictEqual(
      sizeSolidCircularShaft({
        torque: { value: 500, unit: 'N·m' },
        bendingMoment: { value: 300, unit: 'N·m' },
        material: VERIFIED_TEST_STEEL,
      }).status,
      'NEEDS_INPUT'
    );

    // Negative / zero diameter, negative yield strength, NaN, Infinity
    for (const badDiam of [0, -10, NaN, Infinity]) {
      assert.strictEqual(
        verifySolidCircularShaft({
          torque: { value: 500, unit: 'N·m' },
          bendingMoment: { value: 300, unit: 'N·m' },
          diameter: { value: badDiam, unit: 'mm' },
          requiredSafetyFactor: 2,
          material: VERIFIED_TEST_STEEL,
        }).status,
        'ERROR'
      );
    }

    assert.strictEqual(
      sizeSolidCircularShaft({
        torque: { value: 500, unit: 'N·m' },
        bendingMoment: { value: 300, unit: 'N·m' },
        requiredSafetyFactor: 2,
        material: { yieldStrength: -250, yieldStrengthUnit: 'MPa' },
      }).status,
      'ERROR'
    );

    // Incompatible unit rejection
    assert.throws(() => normalizeShaftTorqueToNmm('torque', 100, 'MPa' as any), UnitConversionError);
    assert.throws(() => normalizeShaftLengthToMm('diameter', 40, 'kW' as any), UnitConversionError);
    assert.throws(() => normalizeShaftStressToMPa('Sy', 250, 'mm' as any), UnitConversionError);
    assert.throws(() => normalizeShaftPowerToW('power', 50, 'N·m' as any), UnitConversionError);
    assert.throws(() => normalizeShaftSpeedToRpm('speed', 1450, 'inch' as any), UnitConversionError);

    // Unit conversion accuracy (lb-ft, inch, psi, kW, rad/s)
    const imperialRes = verifySolidCircularShaft({
      torque: { value: 500 / 1.3558179483314004, unit: 'lb-ft' },
      bendingMoment: { value: 300 / 1.3558179483314004, unit: 'lb-ft' },
      diameter: { value: 40 / 25.4, unit: 'inch' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });
    assert.strictEqual(imperialRes.status, 'PASSED');
    assert.ok(Math.abs(imperialRes.stresses!.vonMisesStressMPa - 83.84007) < 1e-4);

    // Inconsistent torque, speed, and power (>1% mismatch) -> ERROR
    const inconsistent = sizeSolidCircularShaft({
      torque: { value: 500, unit: 'N·m' },
      bendingMoment: { value: 0, unit: 'N·m' },
      rotationalSpeed: { value: 1450, unit: 'RPM' },
      power: { value: 10, unit: 'kW' }, // Actual is ~75.92 kW
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });
    assert.strictEqual(inconsistent.status, 'ERROR');
    assert.strictEqual(inconsistent.validationErrors[0].code, 'INCONSISTENT_POWER_TORQUE');

    // Extreme small and large values remain finite
    const tiny = sizeSolidCircularShaft({
      torque: { value: 1e-4, unit: 'N·m' },
      bendingMoment: { value: 1e-4, unit: 'N·m' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });
    assert.strictEqual(tiny.status, 'PASSED');
    assert.ok(Number.isFinite(tiny.theoreticalMinDiameterMm!));

    const huge = sizeSolidCircularShaft({
      torque: { value: 1e8, unit: 'N·m' },
      bendingMoment: { value: 1e8, unit: 'N·m' },
      requiredSafetyFactor: 2,
      material: VERIFIED_TEST_STEEL,
    });
    assert.strictEqual(huge.status, 'PASSED');
    assert.ok(Number.isFinite(huge.theoreticalMinDiameterMm!));
  });

  it('Reference Case H: Unsupported geometry, loading, features, and unverified material handling', () => {
    // Hollow shaft -> UNSUPPORTED
    assert.strictEqual(
      runSolidShaftStaticAnalysis({
        geometryType: 'hollow_circular',
        torque: { value: 500, unit: 'N·m' },
        bendingMoment: { value: 300, unit: 'N·m' },
        requiredSafetyFactor: 2,
        material: VERIFIED_TEST_STEEL,
      }).status,
      'UNSUPPORTED'
    );

    // Fatigue / cyclic loading -> UNSUPPORTED
    assert.strictEqual(
      runSolidShaftStaticAnalysis({
        loadingCondition: 'fatigue',
        torque: { value: 500, unit: 'N·m' },
        bendingMoment: { value: 300, unit: 'N·m' },
        requiredSafetyFactor: 2,
        material: VERIFIED_TEST_STEEL,
      }).status,
      'UNSUPPORTED'
    );

    // Keyway / stress concentration -> UNSUPPORTED
    assert.strictEqual(
      runSolidShaftStaticAnalysis({
        shaftFeatures: ['keyway'],
        torque: { value: 500, unit: 'N·m' },
        bendingMoment: { value: 300, unit: 'N·m' },
        requiredSafetyFactor: 2,
        material: VERIFIED_TEST_STEEL,
      }).status,
      'UNSUPPORTED'
    );

    // Unverified user material must return UNVERIFIED, never PASSED
    const unverifiedRes = verifySolidCircularShaft({
      torque: { value: 500, unit: 'N·m' },
      bendingMoment: { value: 300, unit: 'N·m' },
      diameter: { value: 40, unit: 'mm' },
      requiredSafetyFactor: 2,
      material: { yieldStrength: 250, yieldStrengthUnit: 'MPa' },
    });
    assert.strictEqual(unverifiedRes.status, 'UNVERIFIED');
    assert.strictEqual(unverifiedRes.verifiedDiameterMm, null);
  });
});
