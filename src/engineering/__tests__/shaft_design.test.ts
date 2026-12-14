import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runShaftDesignCalculation } from '../shaftDesign/engine.ts';
import {
  requiredDiameterMm,
  standardizedDiameterMm,
  torqueFromPowerSpeedNm,
} from '../shaftDesign/mechanics.ts';
import { convertUnit } from '../units.ts';
import type { ShaftDesignInput, ShaftDesignMaterialSnapshot } from '../shaftDesign/types.ts';

const REL = 1e-9;
function close(actual: number, expected: number, tol = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)), `${actual} !~= ${expected}`);
}

const verifiedMaterial = (id: string): ShaftDesignMaterialSnapshot | null =>
  id === 'aisi-4140'
    ? {
        materialId: 'aisi-4140',
        name: 'AISI 4140',
        grade: '4140',
        yieldStrengthMPa: 655,
        ultimateTensileStrengthMPa: 1020,
        elasticModulusMPa: 205000,
        provenance: 'DATABASE_VERIFIED',
        source: 'Test fixture catalog entry',
        propertyBasis: 'minimum_specified',
      }
    : null;

function baseInput(overrides: Partial<ShaftDesignInput> = {}): ShaftDesignInput {
  return {
    operating: { torque: { value: 500, unit: 'Nm' }, speed: { value: 1450, unit: 'RPM' } },
    loading: { bendingMoment: { value: 0, unit: 'Nm' } },
    geometry: { diameter: { value: 45, unit: 'mm' }, length: { value: 320, unit: 'mm' } },
    material: { materialId: 'aisi-4140' },
    requirements: { targetSafetyFactor: 2.0, criterion: 'von_mises' },
    ...overrides,
  };
}

describe('Phase 3 shaft design: power/torque benchmark', () => {
  it('75 kW at 1450 RPM gives torque approximately 494 Nm (T = 9550*P/N)', () => {
    const exact = (60 * 75000) / (2 * Math.PI * 1450); // T = 60P/(2*pi*N)
    close(torqueFromPowerSpeedNm(75000, 1450), exact, REL);
    close(exact, (9550 * 75) / 1450, 0.001); // 9550 form is the rounded-constant approximation
    close(exact, 494, 0.001);
  });

  it('pure torsion benchmark: 75 kW, 1450 RPM, d=45 mm torsional stress matches 16T/(pi d^3)', () => {
    const result = runShaftDesignCalculation(
      baseInput({
        operating: { power: { value: 75, unit: 'kW' }, speed: { value: 1450, unit: 'RPM' } },
      }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'PASS');
    const torqueNmm = ((60 * 75000) / (2 * Math.PI * 1450)) * 1000;
    const expectedTau = (16 * torqueNmm) / (Math.PI * 45 ** 3);
    close(result.operatingPoint!.torqueNm, (60 * 75000) / (2 * Math.PI * 1450), REL);
    close(result.stresses!.torsionalShearStressMPa, expectedTau, REL);
    close(expectedTau, 27.61, 0.001);
    assert.strictEqual(result.operatingPoint!.source, 'power_speed');
  });

  it('detects conflicting power/speed/torque instead of silently choosing one', () => {
    const result = runShaftDesignCalculation(
      baseInput({
        operating: {
          power: { value: 10, unit: 'kW' },
          speed: { value: 1450, unit: 'RPM' },
          torque: { value: 500, unit: 'Nm' },
        },
      }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'INVALID');
    assert.ok(result.validationErrors.some((e) => e.code === 'CONFLICTING_INPUTS'));
  });

  it('power without speed or torque is INCOMPLETE', () => {
    const result = runShaftDesignCalculation(
      baseInput({ operating: { power: { value: 75, unit: 'kW' } } }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'INCOMPLETE');
    assert.ok(result.missingInputs.some((m) => m.parameter === 'torque'));
  });
});

describe('Phase 3 shaft design: stresses and criteria', () => {
  it('pure bending matches 32M/(pi d^3)', () => {
    const result = runShaftDesignCalculation(
      baseInput({
        operating: { torque: { value: 0, unit: 'Nm' } },
        loading: { bendingMoment: { value: 960, unit: 'Nm' } },
      }),
      verifiedMaterial
    );
    const expected = (32 * 960000) / (Math.PI * 45 ** 3);
    close(result.stresses!.bendingStressMPa, expected, REL);
    close(expected, 107.31, 0.001);
  });

  it('combined von Mises and Tresca use their own equations', () => {
    const vm = runShaftDesignCalculation(
      baseInput({ loading: { bendingMoment: { value: 960, unit: 'Nm' } } }),
      verifiedMaterial
    );
    const tr = runShaftDesignCalculation(
      baseInput({
        loading: { bendingMoment: { value: 960, unit: 'Nm' } },
        requirements: { targetSafetyFactor: 2.0, criterion: 'tresca' },
      }),
      verifiedMaterial
    );
    const sigmaB = (32 * 960000) / (Math.PI * 45 ** 3);
    const tau = (16 * 500000) / (Math.PI * 45 ** 3);
    close(vm.stresses!.equivalentStressMPa, Math.sqrt(sigmaB ** 2 + 3 * tau ** 2), REL);
    close(tr.stresses!.equivalentStressMPa, Math.sqrt(sigmaB ** 2 + 4 * tau ** 2), REL);
    assert.ok(tr.stresses!.equivalentStressMPa > vm.stresses!.equivalentStressMPa);
    assert.strictEqual(tr.criterion, 'tresca');
  });

  it('axial force adds 4F/(pi d^2) to the outer-fiber normal stress', () => {
    const result = runShaftDesignCalculation(
      baseInput({ loading: { bendingMoment: { value: 0, unit: 'Nm' }, axialForce: { value: 20, unit: 'kN' } } }),
      verifiedMaterial
    );
    const sigmaA = (4 * 20000) / (Math.PI * 45 ** 2);
    close(result.stresses!.axialStressMPa, sigmaA, REL);
    const tau = (16 * 500000) / (Math.PI * 45 ** 3);
    close(result.stresses!.equivalentStressMPa, Math.sqrt(sigmaA ** 2 + 3 * tau ** 2), REL);
  });

  it('derives bending moment from transverse force, span and support model', () => {
    const result = runShaftDesignCalculation(
      baseInput({
        loading: {
          transverseForce: { value: 12, unit: 'kN' },
          span: { value: 320, unit: 'mm' },
          supportModel: 'simply_supported_central',
        },
      }),
      verifiedMaterial
    );
    close(result.normalizedInputs.bendingMomentNmm!, (12000 * 320) / 4, REL);
  });

  it('factor of safety is checked against the target (FAIL when below)', () => {
    const result = runShaftDesignCalculation(
      baseInput({
        geometry: { diameter: { value: 20, unit: 'mm' }, length: { value: 320, unit: 'mm' } },
        loading: { bendingMoment: { value: 960, unit: 'Nm' } },
      }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'FAIL');
    assert.strictEqual(result.factorOfSafety!.satisfied, false);
    assert.ok(result.factorOfSafety!.actual! < 2.0);
  });
});

describe('Phase 3 shaft design: required diameter', () => {
  it('von Mises sizing matches the brief formula independently', () => {
    const M = 960000;
    const T = 500000;
    const Sy = 655;
    const n = 2.0;
    const expected = Math.cbrt(Math.sqrt((32 * M) ** 2 + 3 * (16 * T) ** 2) / ((Math.PI * Sy) / n));
    close(requiredDiameterMm(T, M, 0, Sy, n, 'von_mises'), expected, REL);
  });

  it('re-evaluating the required diameter meets the target FoS', () => {
    const d = requiredDiameterMm(500000, 960000, 0, 655, 2.0, 'von_mises');
    const result = runShaftDesignCalculation(
      baseInput({
        geometry: { diameter: { value: d, unit: 'mm' } },
        loading: { bendingMoment: { value: 960, unit: 'Nm' } },
      }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'PASS');
    close(result.factorOfSafety!.actual!, 2.0, 1e-6);
  });

  it('standardized diameter rounds up and is independently verified', () => {
    const result = runShaftDesignCalculation(
      baseInput({ loading: { bendingMoment: { value: 960, unit: 'Nm' } } }),
      verifiedMaterial
    );
    assert.strictEqual(result.diameters.standardizedMm, standardizedDiameterMm(result.diameters.theoreticalMinimumMm!));
    assert.ok(result.diameters.standardizedMm! >= result.diameters.theoreticalMinimumMm!);
    assert.strictEqual(result.diameters.standardizedVerified, true);
  });

  it('sizing-only mode (no diameter) returns required + standardized diameters', () => {
    const result = runShaftDesignCalculation(
      baseInput({ geometry: { length: { value: 320, unit: 'mm' } }, loading: { bendingMoment: { value: 960, unit: 'Nm' } } }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'PASS');
    assert.ok(result.diameters.theoreticalMinimumMm! > 0);
    assert.strictEqual(result.diameters.standardizedVerified, true);
  });

  it('multiple sections: governing section has the lowest FoS', () => {
    const result = runShaftDesignCalculation(
      baseInput({
        geometry: {
          sections: [
            { id: 'main', label: 'Main', diameter: { value: 45, unit: 'mm' }, length: { value: 200, unit: 'mm' } },
            { id: 'neck', label: 'Neck', diameter: { value: 30, unit: 'mm' }, length: { value: 120, unit: 'mm' } },
          ],
        },
        loading: { bendingMoment: { value: 960, unit: 'Nm' } },
      }),
      verifiedMaterial
    );
    assert.strictEqual(result.sections.length, 2);
    assert.strictEqual(result.governingSectionId, 'neck');
  });
});

describe('Phase 3 shaft design: validation', () => {
  it('rejects zero/negative diameter, speed and target FoS below 1', () => {
    const badD = runShaftDesignCalculation(baseInput({ geometry: { diameter: { value: 0, unit: 'mm' } } }), verifiedMaterial);
    assert.strictEqual(badD.status, 'INVALID');
    const badN = runShaftDesignCalculation(
      baseInput({ operating: { torque: { value: 500, unit: 'Nm' }, speed: { value: -10, unit: 'RPM' } } }),
      verifiedMaterial
    );
    assert.strictEqual(badN.status, 'INVALID');
    const badFoS = runShaftDesignCalculation(
      baseInput({ requirements: { targetSafetyFactor: 0.5, criterion: 'von_mises' } }),
      verifiedMaterial
    );
    assert.strictEqual(badFoS.status, 'INVALID');
  });

  it('missing material and missing target FoS are INCOMPLETE, never PASS', () => {
    const noMat = runShaftDesignCalculation(baseInput({ material: {} }), verifiedMaterial);
    assert.strictEqual(noMat.status, 'INCOMPLETE');
    const noFoS = runShaftDesignCalculation(baseInput({ requirements: { criterion: 'von_mises' } }), verifiedMaterial);
    assert.strictEqual(noFoS.status, 'INCOMPLETE');
  });

  it('unverified catalog material cannot produce PASS', () => {
    const lookup = (): ShaftDesignMaterialSnapshot => ({
      materialId: 'x',
      name: 'Mystery steel',
      grade: null,
      yieldStrengthMPa: 500,
      ultimateTensileStrengthMPa: null,
      elasticModulusMPa: null,
      provenance: 'DATABASE_UNVERIFIED',
      source: null,
      propertyBasis: 'typical',
    });
    const result = runShaftDesignCalculation(baseInput({ material: { materialId: 'x' } }), lookup);
    assert.strictEqual(result.status, 'INCOMPLETE');
  });

  it('manual material properties are used and labelled user-supplied', () => {
    const result = runShaftDesignCalculation(
      baseInput({
        material: {
          manual: {
            name: 'User steel',
            yieldStrength: { value: 655, unit: 'MPa' },
            ultimateTensileStrength: { value: 1020, unit: 'MPa' },
            elasticModulus: { value: 205, unit: 'GPa' },
          },
        },
      }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'PASS');
    assert.strictEqual(result.material!.provenance, 'USER_SUPPLIED');
    close(result.material!.elasticModulusMPa!, 205000, REL);
  });

  it('manual Sut below Sy is INVALID', () => {
    const result = runShaftDesignCalculation(
      baseInput({
        material: {
          manual: {
            name: 'Bad steel',
            yieldStrength: { value: 600, unit: 'MPa' },
            ultimateTensileStrength: { value: 500, unit: 'MPa' },
          },
        },
      }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'INVALID');
  });

  it('extreme inputs produce INVALID, not non-finite results', () => {
    const result = runShaftDesignCalculation(
      baseInput({ operating: { torque: { value: 1e308, unit: 'Nm' } } }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'INVALID');
  });

  it('incompatible units are rejected', () => {
    const result = runShaftDesignCalculation(
      baseInput({ geometry: { diameter: { value: 45, unit: 'furlong' as never } } }),
      verifiedMaterial
    );
    assert.strictEqual(result.status, 'INVALID');
    assert.ok(result.validationErrors.some((e) => e.code === 'INCOMPATIBLE_UNIT'));
  });

  it('deterministic: identical inputs give identical numeric outputs', () => {
    const a = runShaftDesignCalculation(baseInput({ loading: { bendingMoment: { value: 960, unit: 'Nm' } } }), verifiedMaterial);
    const b = runShaftDesignCalculation(baseInput({ loading: { bendingMoment: { value: 960, unit: 'Nm' } } }), verifiedMaterial);
    assert.strictEqual(a.stresses!.equivalentStressMPa, b.stresses!.equivalentStressMPa);
    assert.strictEqual(a.diameters.theoreticalMinimumMm, b.diameters.theoreticalMinimumMm);
    assert.strictEqual(a.factorOfSafety!.actual, b.factorOfSafety!.actual);
  });
});

describe('Phase 3 unit system', () => {
  it('converts across required units', () => {
    close(convertUnit(1, 'kN', 'N', 'force'), 1000, REL);
    close(convertUnit(1, 'Nm', 'Nmm', 'torque'), 1000, REL);
    close(convertUnit(1, 'Nmm', 'Nm', 'torque'), 0.001, REL);
    close(convertUnit(75, 'kW', 'W', 'power'), 75000, REL);
    close(convertUnit(1, 'MPa', 'Pa', 'stress'), 1e6, REL);
    close(convertUnit(1000, 'mm', 'm', 'length'), 1, REL);
    close(convertUnit(2 * Math.PI, 'rad/s', 'RPM', 'speed'), 60, REL);
    close(convertUnit(1, 'g/cm3', 'kg/m3', 'density'), 1000, REL);
    close(convertUnit(500, 'g', 'kg', 'mass'), 0.5, REL);
  });

  it('rejects incompatible units', () => {
    assert.throws(() => convertUnit(1, 'furlong', 'mm', 'length'));
  });
});
