import type {
  BendingCalculationInputs,
  BendingResultData,
  EngineeringCalculationResult,
  CalculationStatus,
} from '../types/engineering';
import { toMeters, toNewtonMeters, toPascals, toNewtons, formatEngineeringValue } from '../units';
import { validateShaftInputs } from '../validation/inputValidation';

/**
 * Calculate bending stress and area moment of inertia for a solid circular shaft.
 *
 * Governing Equations:
 * Area moment of inertia: I = π·d⁴ / 64
 * Elastic section modulus: Z = I / (d/2) = π·d³ / 32
 * Bending moment (central point load, simply supported): M = F·L / 4
 * Bending normal stress: σ = M / Z = 32·M / (π·d³)
 */
export function calculateShaftBending(
  inputs: BendingCalculationInputs
): EngineeringCalculationResult<BendingResultData> {
  const d_m = toMeters(inputs.diameter, 'mm');
  const d_mm = d_m * 1000;

  // Determine bending moment M (Nm)
  let M_Nm = 0;
  if (inputs.bendingMoment !== undefined) {
    M_Nm = toNewtonMeters(inputs.bendingMoment, 'N·m');
  } else if (inputs.force !== undefined && inputs.length !== undefined) {
    const F_N = toNewtons(inputs.force, 'N');
    const L_m = toMeters(inputs.length, 'mm');
    M_Nm = (F_N * L_m) / 4;
  }

  // Bending moment sign denotes direction only; stress uses its magnitude.
  // Validation checks the diameter and moment finiteness directly instead of
  // mislabelling the moment as a torque.
  const validation = validateShaftInputs({ diameterMm: d_mm, torqueNm: Math.abs(M_Nm) });
  const warnings: string[] = [...validation.warnings];
  const momentValid = Number.isFinite(M_Nm);
  if (!momentValid) {
    warnings.push('INPUT_INVALID: bending moment must be a finite value.');
  }

  if (!validation.isValid || !momentValid) {
    return {
      calculationType: 'bendingStress',
      name: 'Shaft Bending Stress',
      model: 'Simply Supported Shaft, Transverse Loading',
      formula: 'σ_b = 32M / (πd³)',
      inputs,
      normalizedInputsSI: {
        diameterM: d_m,
        bendingMomentNm: M_Nm,
      },
      result: {
        bendingMomentNm: 0,
        areaMomentOfInertiaM4: 0,
        areaMomentOfInertiaMm4: 0,
        sectionModulusM3: 0,
        sectionModulusMm3: 0,
        bendingStressPa: 0,
        bendingStressMPa: 0,
      },
      displayValue: 'Invalid Input',
      displayUnit: 'MPa',
      assumptions: ['Solid circular section', 'Elastic Euler-Bernoulli beam theory'],
      warnings: validation.errors,
      disclaimer: 'Engineering calculation — Simplified model — Engineer review required.',
      status: 'fail',
    };
  }

  // I = π·d⁴ / 64 (m⁴)
  const I_m4 = (Math.PI * Math.pow(d_m, 4)) / 64;
  const I_mm4 = I_m4 * 1e12;

  // Z = π·d³ / 32 (m³)
  const Z_m3 = (Math.PI * Math.pow(d_m, 3)) / 32;
  const Z_mm3 = Z_m3 * 1e9;

  // σ = M / Z = 32M / (πd³) (Pa), using moment magnitude
  const sigma_Pa = Math.abs(M_Nm) / Z_m3;
  const sigma_MPa = sigma_Pa / 1e6;

  let allowStressMPa: number | undefined;
  let status: CalculationStatus = 'pass';

  // Allowable bending stress is Sy / n, never Sy itself: comparing σ_b to the
  // raw yield strength would pass designs whose FoS is far below target.
  const yieldInput = inputs.yieldStrength ?? inputs.allowableYieldStrength;
  if (yieldInput !== undefined) {
    const syMPa = toPascals(yieldInput, 'MPa') / 1e6;
    if (!Number.isFinite(syMPa) || syMPa <= 0) {
      status = 'fail';
      warnings.push('INPUT_INVALID: yield strength must be a finite, positive stress.');
    } else if (inputs.targetSafetyFactor !== undefined) {
      const n = inputs.targetSafetyFactor;
      if (!Number.isFinite(n) || n <= 0) {
        status = 'fail';
        warnings.push('INPUT_INVALID: targetSafetyFactor must be a finite, positive value.');
      } else {
        allowStressMPa = syMPa / n;
      }
    } else if (inputs.yieldStrength !== undefined) {
      status = 'warning';
      warnings.push(
        'INPUT_INCOMPLETE: bending pass/fail verdict requires an explicit targetSafetyFactor (allowable = Sy / n); stress is reported without a pass verdict.'
      );
    } else {
      // Legacy callers passing only allowableYieldStrength: treat as allowable directly.
      allowStressMPa = syMPa;
    }
    if (allowStressMPa !== undefined) {
      if (sigma_MPa > allowStressMPa) {
        status = 'fail';
        warnings.push(`Bending stress (${sigma_MPa.toFixed(1)} MPa) exceeds allowable limit Sy/n (${allowStressMPa.toFixed(1)} MPa).`);
      } else if (sigma_MPa > allowStressMPa * 0.85) {
        status = 'warning';
        warnings.push(`Bending stress is within 15% of allowable limit Sy/n.`);
      }
    }
  }

  return {
    calculationType: 'bendingStress',
    name: 'Shaft Bending Stress',
    model: 'Euler-Bernoulli Beam (Solid Circular Section)',
    formula: 'σ_b = 32M / (πd³)',
    inputs,
    normalizedInputsSI: {
      diameterM: d_m,
      bendingMomentNm: M_Nm,
    },
    result: {
      bendingMomentNm: M_Nm,
      areaMomentOfInertiaM4: I_m4,
      areaMomentOfInertiaMm4: I_mm4,
      sectionModulusM3: Z_m3,
      sectionModulusMm3: Z_mm3,
      bendingStressPa: sigma_Pa,
      bendingStressMPa: sigma_MPa,
      allowableStressMPa: allowStressMPa,
    },
    displayValue: formatEngineeringValue(sigma_MPa, 1),
    displayUnit: 'MPa',
    assumptions: [
      'Solid circular shaft of constant diameter throughout the span',
      'Small deflections, plane sections remain plane (Euler-Bernoulli hypothesis)',
      'Material behaves in linear elastic regime in tension and compression',
      'Simply supported at ends (ideal pin/roller boundary supports)',
      'Single concentrated central transverse point load at midspan (M_max = FL/4); this equation strictly models midspan concentrated loading and must not be applied to overhung, multiple, or distributed loads without full shear/moment statics verification',
    ],
    warnings,
    disclaimer: 'Engineering calculation — Simplified model — Engineer review required.',
    status,
  };
}
