import type {
  SafetyFactorInputs,
  SafetyFactorResultData,
  EngineeringCalculationResult,
  CalculationStatus,
} from '../types/engineering';
import { formatEngineeringValue } from '../units';

/**
 * Reusable Factor of Safety and Design Margin Evaluation.
 *
 * Governing Equation:
 * FoS = S_allow / σ_applied = S_yield / σ_equivalent
 * Margin = ((FoS - FoS_target) / FoS_target) * 100%
 */
export function calculateFactorOfSafety(
  inputs: SafetyFactorInputs
): EngineeringCalculationResult<SafetyFactorResultData> {
  const type = inputs.type ?? 'yield';
  const warnings: string[] = [];

  // Missing or invalid strength/target inputs are never replaced with invented
  // values: the result fails and names the missing input.
  const strengthValid = Number.isFinite(inputs.strengthMPa) && inputs.strengthMPa > 0;
  const targetValid = Number.isFinite(inputs.targetSafetyFactor) && inputs.targetSafetyFactor > 0;
  const appliedValid = Number.isFinite(inputs.appliedStressMPa) && inputs.appliedStressMPa >= 0;
  if (!strengthValid || !targetValid || !appliedValid) {
    if (!strengthValid) warnings.push('INPUT_INCOMPLETE: material strength (strengthMPa) is missing or invalid; no default strength was substituted.');
    if (!targetValid) warnings.push('INPUT_INCOMPLETE: targetSafetyFactor is missing or invalid; no default target was substituted.');
    if (!appliedValid) warnings.push('INPUT_INVALID: appliedStressMPa must be a finite, non-negative stress.');
    return {
      calculationType: 'safetyFactor',
      name: `Factor of Safety (${type === 'yield' ? 'Yield Strength' : 'Fatigue Limit'})`,
      model: 'Allowable Stress Design (ASD) Ratio',
      formula: 'FoS = S_strength / σ_equivalent',
      inputs,
      normalizedInputsSI: {
        strengthPa: strengthValid ? inputs.strengthMPa * 1e6 : 0,
        appliedStressPa: appliedValid ? inputs.appliedStressMPa * 1e6 : 0,
      },
      result: {
        factorOfSafety: null,
        targetFactorOfSafety: targetValid ? inputs.targetSafetyFactor : 0,
        marginPercent: null,
        allowableStressMPa: 0,
        appliedStressMPa: appliedValid ? inputs.appliedStressMPa : 0,
        type,
      },
      displayValue: 'Invalid Input',
      displayUnit: '',
      assumptions: [
        'Linear elastic material behavior up to yield limit',
        'Deterministic applied peak static equivalent stress',
        'Uniform safety factor applied to yield strength',
      ],
      warnings,
      disclaimer: 'Engineering calculation — Simplified model — Engineer review required.',
      status: 'fail',
    };
  }

  const strengthMPa = inputs.strengthMPa;
  const appliedStressMPa = inputs.appliedStressMPa;
  const targetSafetyFactor = inputs.targetSafetyFactor;

  // Zero applied stress: FoS is undefined (division by zero), reported as null
  // with a warning status — never as a sentinel such as 999.
  const FoS: number | null = appliedStressMPa > 0 ? strengthMPa / appliedStressMPa : null;
  const marginPercent: number | null =
    FoS === null ? null : ((FoS - targetSafetyFactor) / targetSafetyFactor) * 100;
  const allowableStressMPa = strengthMPa / targetSafetyFactor;

  let status: CalculationStatus = 'pass';
  if (FoS === null) {
    status = 'warning';
    warnings.push('No applied load: factor of safety is undefined for an unloaded shaft and is not reported as a pass.');
  } else if (FoS < targetSafetyFactor * 0.9) {
    status = 'fail';
    warnings.push(
      `Factor of safety (${FoS.toFixed(2)}) is below the project required target of ${targetSafetyFactor.toFixed(1)}.`
    );
  } else if (FoS < targetSafetyFactor) {
    status = 'warning';
    warnings.push(
      `Factor of safety (${FoS.toFixed(2)}) is within marginal threshold (< ${targetSafetyFactor.toFixed(1)}). Margin: ${marginPercent!.toFixed(1)}%.`
    );
  }

  const displaySummary =
    FoS === null
      ? `FoS = undefined (no applied load; Target: ${targetSafetyFactor.toFixed(1)})`
      : `FoS = ${FoS.toFixed(2)} (Target: ${targetSafetyFactor.toFixed(1)}, Margin: ${marginPercent! >= 0 ? '+' : ''}${marginPercent!.toFixed(1)}%)`;

  return {
    calculationType: 'safetyFactor',
    name: `Factor of Safety (${type === 'yield' ? 'Yield Strength' : 'Fatigue Limit'})`,
    model: 'Allowable Stress Design (ASD) Ratio',
    formula: 'FoS = S_strength / σ_equivalent',
    inputs,
    normalizedInputsSI: {
      strengthPa: strengthMPa * 1e6,
      appliedStressPa: appliedStressMPa * 1e6,
    },
    result: {
      factorOfSafety: FoS,
      targetFactorOfSafety: targetSafetyFactor,
      marginPercent,
      allowableStressMPa,
      appliedStressMPa,
      type,
    },
    displayValue: displaySummary,
    displayUnit: '',
    assumptions: [
      'Linear elastic material behavior up to yield limit',
      'Deterministic applied peak static equivalent stress',
      'Uniform safety factor applied to yield strength',
    ],
    warnings,
    disclaimer: 'Engineering calculation — Simplified model — Engineer review required.',
    status,
  };
}
