import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runSolidShaftStaticAnalysis } from '../shaftStatic/engine.js';
import type { ShaftStaticInput } from '../shaftStatic/types.js';

/**
 * INDEPENDENT REFERENCE IMPLEMENTATION (First-Principles)
 * Does NOT import any function from src/engineering/shaftStatic/mechanics.ts or units.ts.
 * All SI conversions and analytical equations are derived independently for cross-checking.
 */
function independentReferenceShaft(params: {
  torqueNm: number;
  bendingMomentNm: number;
  diameterMm: number;
  yieldStrengthMPa: number;
  requiredFoS: number;
  speedRpm?: number;
}) {
  const T_Nmm = params.torqueNm * 1000;
  const M_Nmm = params.bendingMomentNm * 1000;
  const d = params.diameterMm;
  const Sy = params.yieldStrengthMPa;
  const nReq = params.requiredFoS;

  const I = (Math.PI * Math.pow(d, 4)) / 64;
  const J = (Math.PI * Math.pow(d, 4)) / 32;
  const Z = I / (d / 2);
  const Zp = J / (d / 2);

  const sigmaB = M_Nmm / Z;
  const tauMax = T_Nmm / Zp;
  const sigmaVm = Math.sqrt(sigmaB * sigmaB + 3 * tauMax * tauMax);
  const nActual = sigmaVm === 0 ? null : Sy / sigmaVm;

  // Derived from sigma_vm = (16 / (pi * d^3)) * sqrt(4*M^2 + 3*T^2) <= Sy / n_req
  const dMin =
    T_Nmm === 0 && M_Nmm === 0
      ? 0
      : Math.cbrt(((16 * nReq) / (Math.PI * Sy)) * Math.sqrt(4 * M_Nmm * M_Nmm + 3 * T_Nmm * T_Nmm));

  const powerW =
    params.speedRpm !== undefined ? (2 * Math.PI * params.speedRpm * params.torqueNm) / 60 : null;

  return {
    I,
    J,
    Z,
    Zp,
    sigmaB,
    tauMax,
    sigmaVm,
    nActual,
    dMin,
    powerW,
    powerKW: powerW !== null ? powerW / 1000 : null,
  };
}

function makeVerifiedInput(overrides: Partial<ShaftStaticInput>): ShaftStaticInput {
  return {
    mode: 'size_and_verify',
    geometryType: 'solid_circular',
    loadingCondition: 'static',
    torque: { value: 500, unit: 'Nm' },
    bendingMoment: { value: 300, unit: 'Nm' },
    diameter: { value: 40, unit: 'mm' },
    requiredSafetyFactor: 2.0,
    material: {
      name: 'Reference Steel 250',
      yieldStrength: 250,
      yieldStrengthUnit: 'MPa',
      provenance: 'DATABASE_VERIFIED',
      propertyBasis: 'minimum_specified',
      dataQualityStatus: 'verified',
      sourceDocument: 'Independent Benchmark Fixture',
    },
    ...overrides,
  };
}

function assertClose(actual: number, expected: number, relTol = 1e-12, absTol = 1e-12, label = '') {
  const diff = Math.abs(actual - expected);
  const limit = Math.max(absTol, relTol * Math.abs(expected));
  assert.ok(
    diff <= limit,
    `${label}: expected ${expected} ± ${limit}, got ${actual} (diff=${diff})`
  );
}

describe('Phase 6: Independent Mathematical Audit & Expanded Benchmark Suite', () => {
  it('Benchmark 1 (Case A): Combined loading matches first-principles hand derivation', () => {
    const ref = independentReferenceShaft({
      torqueNm: 500,
      bendingMomentNm: 300,
      diameterMm: 40,
      yieldStrengthMPa: 250,
      requiredFoS: 2,
    });
    const res = runSolidShaftStaticAnalysis(makeVerifiedInput({}));

    assert.strictEqual(res.status, 'PASSED');
    assertClose(res.geometry!.secondMomentOfAreaMm4, ref.I, 1e-12, 1e-9, 'I');
    assertClose(res.geometry!.polarSecondMomentOfAreaMm4, ref.J, 1e-12, 1e-9, 'J');
    assertClose(res.stresses!.bendingStressMPa, ref.sigmaB, 1e-12, 1e-9, 'sigma_b');
    assertClose(res.stresses!.torsionalShearStressMPa, ref.tauMax, 1e-12, 1e-9, 'tau_max');
    assertClose(res.stresses!.vonMisesStressMPa, ref.sigmaVm, 1e-12, 1e-9, 'sigma_vm');
    assertClose(res.safetyFactor!.actualSafetyFactor as number, ref.nActual!, 1e-12, 1e-9, 'n_actual');
    assertClose(res.theoreticalMinDiameterMm!, ref.dMin, 1e-12, 1e-9, 'd_min');

    // Explicit documented reference values
    assert.ok(Math.abs(res.stresses!.bendingStressMPa - 47.74648) < 1e-4);
    assert.ok(Math.abs(res.stresses!.torsionalShearStressMPa - 39.78874) < 1e-4);
    assert.ok(Math.abs(res.stresses!.vonMisesStressMPa - 83.84007) < 1e-4);
    assert.ok(Math.abs((res.safetyFactor!.actualSafetyFactor as number) - 2.98187) < 1e-4);
    assert.ok(Math.abs(res.theoreticalMinDiameterMm! - 35.01390) < 1e-4);
  });

  it('Benchmark 2 (Case B): Power-torque-speed relationship P = 2*pi*n*T/60', () => {
    const ref = independentReferenceShaft({
      torqueNm: 500,
      bendingMomentNm: 0,
      diameterMm: 40,
      yieldStrengthMPa: 250,
      requiredFoS: 2,
      speedRpm: 1450,
    });
    const res = runSolidShaftStaticAnalysis(
      makeVerifiedInput({
        bendingMoment: { value: 0, unit: 'Nm' },
        rotationalSpeed: { value: 1450, unit: 'RPM' },
      })
    );
    assert.strictEqual(res.status, 'PASSED');
    assertClose(res.powerRelationship!.calculatedPowerKW, ref.powerKW!, 1e-12, 1e-9, 'powerKW');
    assert.ok(Math.abs(res.powerRelationship!.calculatedPowerKW - 75.92182) < 1e-4);
  });

  it('Benchmark 3 & 4: Pure torsion and pure bending across multiple diameters', () => {
    for (const d of [20, 35, 60, 120]) {
      // Pure torsion
      const refT = independentReferenceShaft({
        torqueNm: 500,
        bendingMomentNm: 0,
        diameterMm: d,
        yieldStrengthMPa: 250,
        requiredFoS: 2,
      });
      const resT = runSolidShaftStaticAnalysis(
        makeVerifiedInput({ bendingMoment: { value: 0, unit: 'Nm' }, diameter: { value: d, unit: 'mm' } })
      );
      assert.strictEqual(resT.stresses!.bendingStressMPa, 0);
      assertClose(resT.stresses!.torsionalShearStressMPa, refT.tauMax, 1e-12, 1e-9, `pure torsion d=${d}`);
      assertClose(resT.stresses!.vonMisesStressMPa, Math.sqrt(3) * refT.tauMax, 1e-12, 1e-9, `vm torsion d=${d}`);
      assertClose(resT.theoreticalMinDiameterMm!, refT.dMin, 1e-12, 1e-9, `dmin torsion d=${d}`);

      // Pure bending
      const refM = independentReferenceShaft({
        torqueNm: 0,
        bendingMomentNm: 300,
        diameterMm: d,
        yieldStrengthMPa: 250,
        requiredFoS: 2,
      });
      const resM = runSolidShaftStaticAnalysis(
        makeVerifiedInput({ torque: { value: 0, unit: 'Nm' }, diameter: { value: d, unit: 'mm' } })
      );
      assert.strictEqual(resM.stresses!.torsionalShearStressMPa, 0);
      assertClose(resM.stresses!.bendingStressMPa, refM.sigmaB, 1e-12, 1e-9, `pure bending d=${d}`);
      assertClose(resM.stresses!.vonMisesStressMPa, refM.sigmaB, 1e-12, 1e-9, `vm bending d=${d}`);
      assertClose(resM.theoreticalMinDiameterMm!, refM.dMin, 1e-12, 1e-9, `dmin bending d=${d}`);
    }
  });

  it('Benchmark 5-9: Extreme low/high torque and bending moments without overflow/underflow', () => {
    const cases = [
      { torqueNm: 0.001, bendingMomentNm: 0.001, diameterMm: 5, yieldStrengthMPa: 250, requiredFoS: 2 },
      { torqueNm: 500000, bendingMomentNm: 250000, diameterMm: 500, yieldStrengthMPa: 655, requiredFoS: 2 },
      { torqueNm: 0.001, bendingMomentNm: 500000, diameterMm: 450, yieldStrengthMPa: 400, requiredFoS: 1.5 },
      { torqueNm: 500000, bendingMomentNm: 0.001, diameterMm: 450, yieldStrengthMPa: 400, requiredFoS: 1.5 },
    ];
    for (const c of cases) {
      const ref = independentReferenceShaft(c);
      const res = runSolidShaftStaticAnalysis(
        makeVerifiedInput({
          torque: { value: c.torqueNm, unit: 'Nm' },
          bendingMoment: { value: c.bendingMomentNm, unit: 'Nm' },
          diameter: { value: c.diameterMm, unit: 'mm' },
          requiredSafetyFactor: c.requiredFoS,
          material: {
            name: 'Ref',
            yieldStrength: c.yieldStrengthMPa,
            yieldStrengthUnit: 'MPa',
            provenance: 'DATABASE_VERIFIED',
            propertyBasis: 'minimum_specified',
            dataQualityStatus: 'verified',
            sourceDocument: 'Benchmark',
          },
        })
      );
      assert.ok(res.status === 'PASSED' || res.status === 'FAILED');
      assertClose(res.stresses!.vonMisesStressMPa, ref.sigmaVm, 1e-11, 1e-12, 'extreme sigmaVm');
      assertClose(res.theoreticalMinDiameterMm!, ref.dMin, 1e-11, 1e-12, 'extreme dMin');
    }
  });

  it('Benchmark 10 & 11: Varying yield strengths (180..1100 MPa) and required FoS (1.0..4.0)', () => {
    for (const Sy of [180, 250, 655, 1100]) {
      for (const nReq of [1.0, 1.5, 2.0, 4.0]) {
        const ref = independentReferenceShaft({
          torqueNm: 800,
          bendingMomentNm: 450,
          diameterMm: 50,
          yieldStrengthMPa: Sy,
          requiredFoS: nReq,
        });
        const res = runSolidShaftStaticAnalysis(
          makeVerifiedInput({
            torque: { value: 800, unit: 'Nm' },
            bendingMoment: { value: 450, unit: 'Nm' },
            diameter: { value: 50, unit: 'mm' },
            requiredSafetyFactor: nReq,
            material: {
              name: `Steel-${Sy}`,
              yieldStrength: Sy,
              yieldStrengthUnit: 'MPa',
              provenance: 'DATABASE_VERIFIED',
              propertyBasis: 'minimum_specified',
              dataQualityStatus: 'verified',
              sourceDocument: 'Benchmark',
            },
          })
        );
        assertClose(res.theoreticalMinDiameterMm!, ref.dMin, 1e-12, 1e-9, `Sy=${Sy} n=${nReq}`);
        assertClose(res.safetyFactor!.actualSafetyFactor as number, ref.nActual!, 1e-12, 1e-9, `FoS Sy=${Sy}`);
      }
    }
  });

  it('Benchmark 12: Mixed user-facing unit systems (lb-ft, inch, psi, hp, rad/s)', () => {
    const torqueLbFt = 368.78107; // ~500 Nm
    const momentLbFt = 221.26864; // ~300 Nm
    const diameterIn = 40 / 25.4;
    const syPsi = 250 / 0.006894757293168361;
    const speedRadS = (1450 * 2 * Math.PI) / 60;
    const powerHp = 75921.822 / 745.6998715822702;

    const res = runSolidShaftStaticAnalysis(
      makeVerifiedInput({
        torque: { value: torqueLbFt, unit: 'lb-ft' },
        bendingMoment: { value: momentLbFt, unit: 'lb-ft' },
        diameter: { value: diameterIn, unit: 'inch' },
        rotationalSpeed: { value: speedRadS, unit: 'rad/s' },
        power: { value: powerHp, unit: 'hp' },
        material: {
          name: 'Imperial Ref',
          yieldStrength: syPsi,
          yieldStrengthUnit: 'psi',
          provenance: 'DATABASE_VERIFIED',
          propertyBasis: 'minimum_specified',
          dataQualityStatus: 'verified',
          sourceDocument: 'Benchmark',
        },
      })
    );
    assert.strictEqual(res.status, 'PASSED');
    assert.ok(Math.abs(res.stresses!.vonMisesStressMPa - 83.84007) < 1e-2);
    assert.ok(Math.abs(res.theoreticalMinDiameterMm! - 35.01390) < 1e-2);
  });

  it('Benchmark 13-17: Zero loading, small diameter (0.1 mm), and design boundary d_min ± 1e-6', () => {
    // Zero total loading
    const resZero = runSolidShaftStaticAnalysis(
      makeVerifiedInput({ torque: { value: 0, unit: 'Nm' }, bendingMoment: { value: 0, unit: 'Nm' } })
    );
    assert.strictEqual(resZero.status, 'PASSED');
    assert.strictEqual(resZero.theoreticalMinDiameterMm, 0);
    assert.deepStrictEqual(resZero.safetyFactor!.actualSafetyFactor, {
      unbounded: true,
      reason: 'ZERO_APPLIED_STRESS',
    });

    // Design boundary around d_min
    const ref = independentReferenceShaft({
      torqueNm: 500,
      bendingMomentNm: 300,
      diameterMm: 40,
      yieldStrengthMPa: 250,
      requiredFoS: 2,
    });
    const above = runSolidShaftStaticAnalysis(
      makeVerifiedInput({ diameter: { value: ref.dMin * (1 + 1e-6), unit: 'mm' } })
    );
    const below = runSolidShaftStaticAnalysis(
      makeVerifiedInput({ diameter: { value: ref.dMin * (1 - 1e-6), unit: 'mm' } })
    );
    assert.strictEqual(above.status, 'PASSED');
    assert.strictEqual(below.status, 'FAILED');

    // Very small positive diameter (0.1 mm)
    const small = runSolidShaftStaticAnalysis(
      makeVerifiedInput({
        torque: { value: 0.0001, unit: 'Nm' },
        bendingMoment: { value: 0.0001, unit: 'Nm' },
        diameter: { value: 0.1, unit: 'mm' },
      })
    );
    assert.ok(Number.isFinite(small.stresses!.vonMisesStressMPa));
  });

  it('Benchmark 18: Invalid values, incompatible units, and power-torque inconsistency', () => {
    const nanCase = runSolidShaftStaticAnalysis(
      makeVerifiedInput({ torque: { value: Number.NaN, unit: 'Nm' } })
    );
    assert.strictEqual(nanCase.status, 'ERROR');

    const zeroDia = runSolidShaftStaticAnalysis(
      makeVerifiedInput({ diameter: { value: 0, unit: 'mm' } })
    );
    assert.strictEqual(zeroDia.status, 'ERROR');

    const badUnit = runSolidShaftStaticAnalysis(
      makeVerifiedInput({ torque: { value: 500, unit: 'kg' as any } })
    );
    assert.strictEqual(badUnit.status, 'ERROR');

    const badPower = runSolidShaftStaticAnalysis(
      makeVerifiedInput({
        rotationalSpeed: { value: 1450, unit: 'RPM' },
        power: { value: 20, unit: 'kW' }, // inconsistent with 500 Nm @ 1450 RPM (75.92 kW)
      })
    );
    assert.strictEqual(badPower.status, 'ERROR');
    assert.strictEqual(badPower.validationErrors[0].code, 'INCONSISTENT_POWER_TORQUE');
  });
});
