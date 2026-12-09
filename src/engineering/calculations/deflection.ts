import {
  DeflectionInputs,
  DeflectionResultData,
  EngineeringCalculationResult,
  CalculationStatus
} from '../types/engineering';
import {
  normalizeForceToN,
  normalizeLengthToM,
  normalizeStressToPa
} from '../units';
import { validateShaftInputs } from '../validation/inputValidation';

export const DEFLECTION_DISCLAIMER =
  'Engineering calculation — Simplified model — Engineer review required';

export const DEFLECTION_ASSUMPTIONS = [
  'Simply supported at ends (ideal pin/roller supports)',
  'Central concentrated point load at midspan (x = L / 2)',
  'Uniform circular cross-section along the entire span',
  'Linear elastic, isotropic, homogeneous material behavior',
  'Small deflection theory (Euler-Bernoulli beam formulation, shear deformation neglected)'
];

/**
 * Calculates shaft deflection under a central transverse point load.
 * Model: "Simply supported beam, central point load"
 *
 * Formula:
 *   I = (pi * d^4) / 64
 *   delta_max = (F * L^3) / (48 * E * I)
 *   theta_supports = (F * L^2) / (16 * E * I)
 */
export function calculateShaftDeflection(
  inputs: DeflectionInputs
): EngineeringCalculationResult<DeflectionResultData, DeflectionInputs> {
  const forceN = normalizeForceToN(inputs.force);
  const lengthM = normalizeLengthToM(inputs.length);
  const diameterM = normalizeLengthToM(inputs.diameter);
  const elasticModulusPa = normalizeStressToPa(inputs.elasticModulus, 'GPa');

  if (inputs.loadModel !== 'simply_supported_midspan_point') {
    return {
      calculationType: 'deflection',
      name: 'Shaft Centerline Deflection',
      model: 'Unsupported or unspecified beam load case',
      formula: 'delta_max = F L^3 / (48 E I), I = pi d^4 / 64',
      inputs,
      normalizedInputsSI: { forceN, lengthM, diameterM, elasticModulusPa },
      result: {
        areaMomentOfInertiaM4: 0,
        maxDeflectionM: 0,
        maxDeflectionMm: 0,
        slopeAtSupportsRad: 0,
      },
      displayValue: 'Needs load case',
      displayUnit: 'mm',
      assumptions: [],
      warnings: ['Select the supported simply-supported midspan point-load case before calculating deflection. No deflection result was calculated.'],
      disclaimer: 'Engineering calculation — incomplete inputs — not a design result.',
      status: 'fail',
    };
  }

  const warnings: string[] = [];

  const val = validateShaftInputs({
    diameterMm: diameterM * 1000,
    lengthMm: lengthM * 1000,
    forceN
  });

  if (!val.isValid || elasticModulusPa <= 0) {
    const errors = [...(val.isValid ? [] : val.errors)];
    if (elasticModulusPa <= 0) {
      errors.push('Elastic modulus must be strictly positive.');
    }
    return {
      calculationType: 'deflection',
      name: 'Shaft Centerline Deflection',
      model: 'Simply supported beam, central point load',
      formula: 'delta_max = (F * L^3) / (48 * E * I) where I = (pi * d^4) / 64',
      inputs,
      normalizedInputsSI: {
        forceN,
        lengthM,
        diameterM,
        elasticModulusPa
      },
      result: {
        areaMomentOfInertiaM4: 0,
        maxDeflectionM: 0,
        maxDeflectionMm: 0,
        allowableDeflectionMm: 0,
        slopeAtSupportsRad: 0
      },
      displayValue: 'Invalid Input',
      displayUnit: 'mm',
      assumptions: DEFLECTION_ASSUMPTIONS,
      warnings: errors,
      disclaimer: DEFLECTION_DISCLAIMER,
      status: 'fail'
    };
  }

  // Moment of inertia I = pi * d^4 / 64
  const I_m4 = (Math.PI * Math.pow(diameterM, 4)) / 64;

  let maxDeflectionM = 0;
  let slopeRad = 0;

  if (I_m4 > 0 && elasticModulusPa > 0) {
    maxDeflectionM = (forceN * Math.pow(lengthM, 3)) / (48 * elasticModulusPa * I_m4);
    slopeRad = (forceN * Math.pow(lengthM, 2)) / (16 * elasticModulusPa * I_m4);
  }

  const maxDeflectionMm = maxDeflectionM * 1000;
  const lengthMm = lengthM * 1000;

  // A deflection result can be calculated without an acceptance limit, but it
  // must not be marked compliant until the user supplies that limit.
  const limitRatio = inputs.deflectionLimitRatio;
  const allowableDeflectionMm = typeof limitRatio === 'number' && Number.isFinite(limitRatio) && limitRatio > 0
    ? lengthMm / limitRatio
    : undefined;
  const deflectionCriterionDescription = allowableDeflectionMm !== undefined
    ? `Selected design screening heuristic: L/${limitRatio} (${allowableDeflectionMm.toFixed(3)} mm); application-specific, not a universal statutory requirement.`
    : undefined;

  let status: CalculationStatus = 'warning';
  if (allowableDeflectionMm === undefined) {
    warnings.push('Deflection was calculated, but no acceptance limit was supplied. Compliance was not evaluated.');
  } else if (maxDeflectionMm > allowableDeflectionMm * 1.5 || maxDeflectionMm > 0.5) {
    status = 'fail';
    warnings.push(`Deflection (${maxDeflectionMm.toFixed(4)} mm) exceeds the specified allowable limit (${allowableDeflectionMm.toFixed(4)} mm per L/${limitRatio} criterion).`);
  } else if (maxDeflectionMm > allowableDeflectionMm || maxDeflectionMm > 0.2) {
    status = 'warning';
    warnings.push(`Deflection (${maxDeflectionMm.toFixed(4)} mm) is above or near the specified limit (${allowableDeflectionMm.toFixed(4)} mm per L/${limitRatio} criterion).`);
  } else {
    status = 'pass';
  }

  const updatedAssumptions = allowableDeflectionMm !== undefined
    ? [...DEFLECTION_ASSUMPTIONS, `Selected deflection limit criterion: L/${limitRatio} (${allowableDeflectionMm.toFixed(3)} mm) — application-specific screening heuristic, not a universal statutory code.`]
    : DEFLECTION_ASSUMPTIONS;

  return {
    calculationType: 'deflection',
    name: 'Shaft Centerline Deflection',
    model: 'Simply supported beam, central point load',
    formula: 'delta_max = (F * L^3) / (48 * E * I) where I = (pi * d^4) / 64',
    inputs,
    normalizedInputsSI: {
      forceN,
      lengthM,
      diameterM,
      elasticModulusPa
    },
    result: {
      areaMomentOfInertiaM4: I_m4,
      maxDeflectionM,
      maxDeflectionMm,
      allowableDeflectionMm,
      slopeAtSupportsRad: slopeRad,
      deflectionLimitRatio: limitRatio,
      deflectionCriterionDescription
    },
    displayValue: maxDeflectionMm.toFixed(4),
    displayUnit: 'mm',
    assumptions: updatedAssumptions,
    warnings,
    disclaimer: DEFLECTION_DISCLAIMER,
    status
  };
}
