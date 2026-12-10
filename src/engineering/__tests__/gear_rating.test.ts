import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  rateCylindricalGearPair,
  type GearRatingInput,
} from '../gears';

function buildStandardSpurInput(overrides: Partial<GearRatingInput> = {}): GearRatingInput {
  return {
    pinion: {
      id: 'pinion',
      type: 'spur',
      teeth: 20,
      normalModule: 3,
      normalPressureAngleDeg: 20,
      helixAngleDeg: 0,
      helixHand: 'none',
      faceWidth: 45,
      profileShiftCoefficient: 0,
    },
    wheel: {
      id: 'wheel',
      type: 'spur',
      teeth: 50,
      normalModule: 3,
      normalPressureAngleDeg: 20,
      helixAngleDeg: 0,
      helixHand: 'none',
      faceWidth: 40,
      profileShiftCoefficient: 0,
    },
    pinionSpeedRpm: 1500,
    transmittedPowerKw: 15,
    efficiency: 0.98,
    pinionMaterial: { materialId: 'gear-18crnimo7-6-case' },
    wheelMaterial: { materialId: 'gear-18crnimo7-6-case' },
    loadFactors: {
      applicationFactorKA: 1.25,
      isoAccuracyGrade: 7,
      faceLoadFactorKHbeta: 1.15,
    },
    serviceConditions: {
      requiredLifeHours: 15000,
      minBendingSafetyFactorSFmin: 1.4,
      minPittingSafetyFactorSHmin: 1.1,
      loadSpectrumMode: 'constant',
    },
    ...overrides,
  };
}

describe('Prompt 05: ISO 6336 Cylindrical Spur & Helical Gear Strength Rating Engine', () => {
  test('Benchmark 1: Standard Spur Gear Pair (m=3, z=20/50, 15 kW @ 1500 rpm, 18CrNiMo7-6)', () => {
    const res = rateCylindricalGearPair(buildStandardSpurInput());

    assert.equal(res.status, 'PASS');
    assert.ok(res.geometry);
    assert.ok(res.kinematics);
    assert.ok(res.meshForces);
    assert.ok(res.loadFactors);
    assert.ok(res.bending);
    assert.ok(res.contact);

    // Analytical checks:
    // d1 = 60 mm, T1 = 15000 / (2*pi*1500/60) = 95.49 Nm, Ft = 2000 * 95.49 / 60 = 3183.1 N
    assert.ok(Math.abs(res.meshForces.tangentialForceN - 3183.1) < 1.0);
    // Steel-on-steel elasticity factor ZE ~ 189.8 MPa^0.5
    assert.ok(res.contact.ZE > 188 && res.contact.ZE < 192, `Expected ZE ~ 189.8, got ${res.contact.ZE}`);
    // Zone factor ZH for alpha_n = 20 deg, beta = 0: sqrt(2*cos(20)/(cos^2(20)*sin(20))) = sqrt(2/(cos(20)*sin(20))) = 2.4945
    assert.ok(Math.abs(res.contact.ZH - 2.4945) < 0.01, `Expected ZH ~ 2.4945, got ${res.contact.ZH}`);
    // Pinion & wheel bending form factors YF in standard ISO 6336-3 range (~2.2-3.0)
    assert.ok(res.bending.pinion.YF > 2.2 && res.bending.pinion.YF < 3.1);
    assert.ok(res.bending.wheel.YF > 2.0 && res.bending.wheel.YF < 2.8);
    // Safety factors exceed targets
    assert.ok(res.bending.pinion.safetyFactorSF >= 1.4);
    assert.ok(res.contact.pinion.safetyFactorSH >= 1.1);
    // Unsupported modes are explicitly disclosed
    assert.ok(res.unsupportedFailureModes.some((m) => m.standard.includes('6336-6') && m.status === 'UNSUPPORTED'));
  });

  test('Benchmark 2: Helical Gear Pair (m=2.5, z=24/72, beta=20 deg, 22 kW @ 1800 rpm)', () => {
    const res = rateCylindricalGearPair(
      buildStandardSpurInput({
        pinion: {
          id: 'pinion-helical',
          type: 'helical',
          teeth: 24,
          normalModule: 2.5,
          normalPressureAngleDeg: 20,
          helixAngleDeg: 20,
          helixHand: 'right',
          faceWidth: 50,
          profileShiftCoefficient: 0,
        },
        wheel: {
          id: 'wheel-helical',
          type: 'helical',
          teeth: 72,
          normalModule: 2.5,
          normalPressureAngleDeg: 20,
          helixAngleDeg: 20,
          helixHand: 'left',
          faceWidth: 45,
          profileShiftCoefficient: 0,
        },
        pinionSpeedRpm: 1800,
        transmittedPowerKw: 22,
      })
    );

    assert.equal(res.status, 'PASS');
    assert.ok(res.geometry!.faceContactRatio > 1.0);
    // Helical overlap reduces Ybeta (< 1.0)
    assert.ok(res.bending!.pinion.Ybeta < 1.0 && res.bending!.pinion.Ybeta > 0.7);
    // Helical Zbeta = sqrt(1 / cos(20 deg)) = 1.0315
    assert.ok(Math.abs(res.contact!.Zbeta - 1.0315) < 0.005);
  });

  test('Overload / FAIL detection when torque exceeds through-hardened carbon steel capacity', () => {
    const res = rateCylindricalGearPair(
      buildStandardSpurInput({
        transmittedPowerKw: 95,
        pinionMaterial: { materialId: 'aisi-1045' },
        wheelMaterial: { materialId: 'aisi-1045' },
      })
    );

    assert.equal(res.status, 'FAIL');
    assert.ok(res.contact!.pinion.safetyFactorSH < 1.1 || res.bending!.pinion.safetyFactorSF < 1.4);
  });

  test('Strict Input Integrity: Missing KA, KHbeta, or safety targets returns INCOMPLETE', () => {
    const res = rateCylindricalGearPair(
      buildStandardSpurInput({
        loadFactors: {
          isoAccuracyGrade: 7,
          // applicationFactorKA & faceLoadFactorKHbeta omitted
        },
        serviceConditions: {
          requiredLifeHours: 10000,
          // minBendingSafetyFactorSFmin & minPittingSafetyFactorSHmin omitted
        },
      })
    );

    assert.equal(res.status, 'INCOMPLETE');
    assert.ok(res.missingInputs.some((m) => m.parameter.includes('applicationFactorKA')));
    assert.ok(res.missingInputs.some((m) => m.parameter.includes('faceLoadFactorKHbeta')));
    assert.ok(res.missingInputs.some((m) => m.parameter.includes('minBendingSafetyFactorSFmin')));
    assert.ok(res.missingInputs.some((m) => m.parameter.includes('minPittingSafetyFactorSHmin')));
  });

  test('Unsupported Material (Aluminum 6061-T6) returns UNSUPPORTED without inventing fatigue limits', () => {
    const res = rateCylindricalGearPair(
      buildStandardSpurInput({
        pinionMaterial: { materialId: 'al-6061-t6' },
      })
    );

    assert.equal(res.status, 'UNSUPPORTED');
    assert.ok(res.unsupportedReasons.some((r) => r.includes('Aluminum 6061-T6')));
  });

  test('Unsupported Variable Load Spectrum (ISO 6336-6) returns UNSUPPORTED', () => {
    const res = rateCylindricalGearPair(
      buildStandardSpurInput({
        serviceConditions: {
          minBendingSafetyFactorSFmin: 1.4,
          minPittingSafetyFactorSHmin: 1.1,
          loadSpectrumMode: 'variable_spectrum',
        },
      })
    );

    assert.equal(res.status, 'UNSUPPORTED');
    assert.ok(res.unsupportedReasons.some((r) => r.includes('ISO 6336-6')));
  });
});
