import {
  CompositeShaftAnalysisInputs,
  CompositeShaftAnalysisResult,
  CalculationStatus,
  YieldCriterion,
  SolveMinimumDiameterInputs,
  CombinedDiameterSolution
} from '../types/engineering';
import { calculateShaftTorsion } from './torsion';
import { calculateShaftBending } from './bending';
import { calculateCombinedStress } from './combinedStress';
import { calculateShaftDeflection } from './deflection';
import { calculatePowerTransmission } from './power';
import { calculateFactorOfSafety } from './safetyFactor';

/**
 * Numerically solves for the minimum required solid circular shaft diameter
 * under combined bending and torsional loading using a bounded bisection solver.
 *
 * Governing Equations:
 * Bending normal stress:       σ_b(d) = 32·M / (π·d³)
 * Torsional shear stress:      τ(d)   = 16·T / (π·d³)
 * Von Mises equivalent stress: σ_vm(d)   = √(σ_b² + 3·τ²)
 * Tresca equivalent stress:    σ_tr(d)   = √(σ_b² + 4·τ²)
 * Allowable yield stress:      σ_allow   = S_y / n_target
 *
 * Bisection searches for root f(d) = σ_equiv(d) - σ_allow = 0 within [0.5 mm, 2000 mm].
 * Also evaluates pure torsion minimum and flexural deflection-governed diameter when inputs allow.
 */
export class ShaftDesignInputError extends Error {
  readonly missingOrInvalidInputs: string[];

  constructor(issues: string[]) {
    super(`Shaft sizing cannot run: ${issues.join(' ')}`);
    this.name = 'ShaftDesignInputError';
    this.missingOrInvalidInputs = issues;
  }
}

/**
 * Sizes a solid circular shaft for combined static bending and torsion.
 * A radial force is converted to peak moment only for the explicitly selected
 * simply-supported, midspan point-load model. Other load/support arrangements
 * must provide an independently established peak bending moment.
 *
 * Stress equations:
 *   sigma_b = 32 M / (pi d^3)
 *   tau     = 16 T / (pi d^3)
 *   Von Mises = sqrt(sigma_b^2 + 3 tau^2)
 *   Tresca    = sqrt(sigma_b^2 + 4 tau^2)
 *   allowable equivalent stress = Sy / n
 */
export function solveMinimumShaftDiameterCombined(
  inputs: SolveMinimumDiameterInputs
): CombinedDiameterSolution {
  const issues: string[] = [];
  const finite = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

  if (!finite(inputs.torqueNm) || inputs.torqueNm < 0) {
    issues.push('Torque must be a finite, non-negative value in N·m.');
  }
  if (!finite(inputs.yieldStrengthMPa) || inputs.yieldStrengthMPa <= 0) {
    issues.push('A verified material yield strength greater than zero MPa is required.');
  }
  if (!finite(inputs.targetSafetyFactor) || inputs.targetSafetyFactor < 1) {
    issues.push('An explicit target factor of safety of at least 1.0 is required; no default is applied.');
  }

  let M_Nm: number | undefined;
  const hasDirectMoment = inputs.bendingMomentNm !== undefined;
  const hasForceOrSpan = inputs.radialForceN !== undefined || inputs.lengthMm !== undefined;
  if (hasDirectMoment && hasForceOrSpan) {
    issues.push('Provide either a verified peak bendingMomentNm or a radialForceN/span/load-case definition, not both. Conflicting bending definitions are not reconciled automatically.');
  }
  if (inputs.bendingMomentNm !== undefined) {
    if (!finite(inputs.bendingMomentNm) || inputs.bendingMomentNm < 0) {
      issues.push('Peak bending moment must be finite and non-negative in N·m.');
    } else {
      M_Nm = inputs.bendingMomentNm;
    }
  } else if (inputs.radialForceN !== undefined || inputs.lengthMm !== undefined) {
    if (!finite(inputs.radialForceN) || inputs.radialForceN < 0) {
      issues.push('A finite, non-negative radial force in N is required with a span.');
    }
    if (!finite(inputs.lengthMm) || inputs.lengthMm <= 0) {
      issues.push('A positive shaft span in mm is required with a radial force.');
    }
    if (inputs.bendingLoadCase !== 'simply_supported_midspan_point') {
      issues.push('Specify the supported load case explicitly, or provide a verified peak bendingMomentNm. The supported force/span model is simply_supported_midspan_point only.');
    }
    if (finite(inputs.radialForceN) && finite(inputs.lengthMm) && inputs.lengthMm > 0 &&
        inputs.bendingLoadCase === 'simply_supported_midspan_point') {
      M_Nm = (inputs.radialForceN * (inputs.lengthMm / 1000)) / 4;
    }
  } else {
    M_Nm = 0;
  }

  if (M_Nm === undefined) {
    // Issues above explain which load information is absent or invalid.
  } else if (inputs.torqueNm === 0 && M_Nm === 0) {
    issues.push('At least one non-zero applied torque or bending moment is required.');
  }

  if (inputs.elasticModulusGPa !== undefined &&
      (!finite(inputs.elasticModulusGPa) || inputs.elasticModulusGPa <= 0)) {
    issues.push('Elastic modulus must be a finite positive value in GPa.');
  }
  if (inputs.deflectionLimitRatio !== undefined &&
      (!finite(inputs.deflectionLimitRatio) || inputs.deflectionLimitRatio <= 0)) {
    issues.push('Deflection limit ratio must be a finite positive number.');
  }
  if (inputs.deflectionLimitRatio !== undefined && inputs.elasticModulusGPa === undefined) {
    issues.push('Elastic modulus is required when a deflection limit is requested.');
  }

  const criterion = inputs.criterion;
  if (criterion !== 'Von Mises' && criterion !== 'Tresca') {
    issues.push('Yield criterion must be Von Mises or Tresca.');
  }
  if (issues.length > 0) throw new ShaftDesignInputError(issues);

  const n = inputs.targetSafetyFactor as number;
  const Sy_MPa = inputs.yieldStrengthMPa;
  const Sy_Pa = Sy_MPa * 1e6;
  const T_Nm = inputs.torqueNm;
  const bendingMomentNm = M_Nm as number;
  const sigmaAllow_Pa = Sy_Pa / n;
  const allowableStressMPa = Sy_MPa / n;

  // Pure torsion sizing uses the Tresca maximum-shear allowable tau = Sy/(2n).
  const tauAllow_Pa = Sy_Pa / (2 * n);
  const d_torsion_m = T_Nm > 0
    ? Math.cbrt((16 * T_Nm) / (Math.PI * tauAllow_Pa))
    : 0;
  const d_torsion_mm = Number((d_torsion_m * 1000).toFixed(4));

  const evalStressDiff = (d_m: number): number => {
    const sigma_b_Pa = (32 * bendingMomentNm) / (Math.PI * Math.pow(d_m, 3));
    const tau_Pa = (16 * T_Nm) / (Math.PI * Math.pow(d_m, 3));
    const equivalent = criterion === 'Tresca'
      ? Math.sqrt(sigma_b_Pa ** 2 + 4 * tau_Pa ** 2)
      : Math.sqrt(sigma_b_Pa ** 2 + 3 * tau_Pa ** 2);
    return equivalent - sigmaAllow_Pa;
  };

  // Bracket the physical root. Never return an endpoint as if it were a solution.
  let d_low = 0.0005;
  let d_high = 2.0;
  if (evalStressDiff(d_low) <= 0) {
    throw new ShaftDesignInputError(['Calculated root is below the solver lower bound of 0.5 mm; inspect load units and inputs.']);
  }
  while (evalStressDiff(d_high) > 0 && d_high < 20) d_high *= 2;
  if (evalStressDiff(d_high) > 0) {
    throw new ShaftDesignInputError(['Required diameter exceeds the solver upper bound of 20 m; inspect units, loads and material strength.']);
  }

  let iterations = 0;
  const toleranceM = 1e-8;
  while (d_high - d_low > toleranceM && iterations < 100) {
    const d_mid = (d_low + d_high) / 2;
    if (evalStressDiff(d_mid) > 0) d_low = d_mid;
    else d_high = d_mid;
    iterations++;
  }

  const d_combined_mm = Number((d_high * 1000).toFixed(4));
  const toleranceAchievedMm = (d_high - d_low) * 1000;

  let d_defl_mm: number | undefined;
  const notEvaluatedChecks: string[] = [];
  if (
    inputs.elasticModulusGPa !== undefined &&
    inputs.deflectionLimitRatio !== undefined &&
    inputs.radialForceN !== undefined &&
    inputs.lengthMm !== undefined &&
    inputs.bendingLoadCase === 'simply_supported_midspan_point' &&
    inputs.radialForceN > 0
  ) {
    const E_Pa = inputs.elasticModulusGPa * 1e9;
    const L_m = inputs.lengthMm / 1000;
    const d4 = (4 * inputs.radialForceN * L_m ** 2 * inputs.deflectionLimitRatio) /
      (3 * Math.PI * E_Pa);
    d_defl_mm = Math.pow(d4, 0.25) * 1000;
  } else {
    notEvaluatedChecks.push('Deflection/stiffness: elastic modulus, an explicit deflection limit, and a supported transverse load case were not all supplied.');
  }

  let requiredDiameterMm = d_combined_mm;
  let governingConstraint: 'torsion_stress' | 'combined_stress' | 'deflection_stiffness' =
    bendingMomentNm === 0 ? 'torsion_stress' : 'combined_stress';
  if (d_defl_mm !== undefined && d_defl_mm > requiredDiameterMm) {
    requiredDiameterMm = d_defl_mm;
    governingConstraint = 'deflection_stiffness';
  }

  const formulaStr = criterion === 'Tresca'
    ? 'sigma_equiv = sqrt(sigma_b^2 + 4 tau^2); d_min solved from sigma_equiv = Sy/n'
    : 'sigma_vm = sqrt(sigma_b^2 + 3 tau^2); d_min solved from sigma_vm = Sy/n';

  const assumptions = [
    'Solid circular shaft with constant diameter and homogeneous material properties.',
    'Linear-elastic, static or quasi-static stress assessment; fatigue, keyways, shoulders, corrosion and residual stress are not included.',
    `Yield criterion: ${criterion}.`,
    inputs.bendingMomentNm !== undefined
      ? 'Peak bending moment is supplied directly by the user; its support/load derivation is outside this solver.'
      : 'Simply supported span with one concentrated transverse point load at midspan; M_max = F L / 4.',
    'Deflection is assessed only when elastic modulus, an explicit L/ratio limit and the supported transverse load case are supplied.'
  ];

  return {
    requiredDiameterMm: Number(requiredDiameterMm.toFixed(2)),
    torsionOnlyDiameterMm: d_torsion_mm,
    combinedStressDiameterMm: Number(d_combined_mm.toFixed(2)),
    deflectionGovernedDiameterMm: d_defl_mm === undefined ? undefined : Number(d_defl_mm.toFixed(2)),
    governingConstraint,
    criterion,
    bisectionIterations: iterations,
    achievedToleranceMm: Number(toleranceAchievedMm.toFixed(6)),
    allowableStressMPa: Number(allowableStressMPa.toFixed(2)),
    peakBendingMomentNm: Number(bendingMomentNm.toFixed(2)),
    formula: formulaStr,
    assumptions,
    notEvaluatedChecks
  };
}

/**
 * Executes a full composite shaft analysis aggregating torsion, bending,
 * combined multiaxial stress state (Von Mises or Tresca), deflection,
 * power transmission, and design factor of safety.
 */
export function calculateFullShaftAnalysis(
  inputs: CompositeShaftAnalysisInputs
): CompositeShaftAnalysisResult {
  const criterion = inputs.criterion;
  if (!Number.isFinite(inputs.operatingTempC) || inputs.operatingTempC <= -273.15) {
    throw new Error('A finite operating temperature above absolute zero is required for shaft analysis.');
  }
  const temperatureDiffersFromBaseline = Math.abs(inputs.operatingTempC - 20) > 1e-6;

  // 1. Torsion
  const torsion = calculateShaftTorsion({
    torque: { value: inputs.torqueNm, unit: 'N·m' },
    diameter: { value: inputs.diameterMm, unit: 'mm' },
    yieldStrength: { value: inputs.yieldStrengthMPa, unit: 'MPa' },
    targetSafetyFactor: inputs.targetSafetyFactor
  });

  // 2. Bending
  const bending = calculateShaftBending({
    force: { value: inputs.radialForceN, unit: 'N' },
    length: { value: inputs.lengthMm, unit: 'mm' },
    loadCase: inputs.bendingLoadCase,
    diameter: { value: inputs.diameterMm, unit: 'mm' },
    allowableYieldStrength: { value: inputs.yieldStrengthMPa, unit: 'MPa' }
  });

  // 3. Combined Multiaxial Stress
  const combinedStress = calculateCombinedStress({
    bendingStressMPa: bending.result.bendingStressMPa,
    shearStressMPa: torsion.result.shearStressMPa,
    yieldStrengthMPa: inputs.yieldStrengthMPa,
    criterion,
    targetSafetyFactor: inputs.targetSafetyFactor
  });

  // 4. Deflection
  const deflection = calculateShaftDeflection({
    force: { value: inputs.radialForceN, unit: 'N' },
    length: { value: inputs.lengthMm, unit: 'mm' },
    diameter: { value: inputs.diameterMm, unit: 'mm' },
    elasticModulus: { value: inputs.elasticModulusGPa, unit: 'GPa' },
    loadModel: inputs.bendingLoadCase,
    deflectionLimitRatio: inputs.deflectionLimitRatio
  });

  // 5. Power Transmission
  const power = calculatePowerTransmission({
    torque: { value: inputs.torqueNm, unit: 'N·m' },
    rpm: inputs.rpm
  });

  // 6. Factor of Safety against Yield
  const safetyFactor = calculateFactorOfSafety({
    strengthMPa: inputs.yieldStrengthMPa,
    appliedStressMPa: combinedStress.result.equivalentStressMPa,
    targetSafetyFactor: inputs.targetSafetyFactor,
    type: 'yield'
  });

  // 7. Combined Minimum Required Diameter via Bounded Bisection
  const sizingSolution = solveMinimumShaftDiameterCombined({
    torqueNm: inputs.torqueNm,
    radialForceN: inputs.radialForceN,
    lengthMm: inputs.lengthMm,
    bendingLoadCase: inputs.bendingLoadCase,
    yieldStrengthMPa: inputs.yieldStrengthMPa,
    targetSafetyFactor: inputs.targetSafetyFactor,
    criterion,
    elasticModulusGPa: inputs.elasticModulusGPa,
    deflectionLimitRatio: inputs.deflectionLimitRatio
  });

  // Determine aggregate overall status
  const statuses: CalculationStatus[] = [
    torsion.status,
    bending.status,
    combinedStress.status,
    deflection.status,
    safetyFactor.status
  ];

  const checksHaveWarning = statuses.includes('warning');
  let overallStatus: CalculationStatus = 'pass';
  if (statuses.includes('fail')) {
    overallStatus = 'fail';
  } else if (checksHaveWarning || temperatureDiffersFromBaseline) {
    overallStatus = 'warning';
  }

  // Generate engineering summary
  const eqStress = combinedStress.result.equivalentStressMPa.toFixed(1);
  const fos = combinedStress.result.factorOfSafety.toFixed(2);
  const defl = deflection.result.maxDeflectionMm.toFixed(3);
  const reqD = sizingSolution.requiredDiameterMm.toFixed(1);
  const constraintLabel = sizingSolution.governingConstraint.replace('_', ' ');

  let summary = '';
  if (overallStatus === 'pass') {
    summary = `Shaft design satisfies structural criteria under ${criterion} formulation. Equivalent stress: ${eqStress} MPa, FoS: ${fos} (target ${inputs.targetSafetyFactor}), midspan deflection: ${defl} mm. Minimum required diameter: ${reqD} mm (${constraintLabel} governed).`;
  } else if (overallStatus === 'warning' && temperatureDiffersFromBaseline && !checksHaveWarning) {
    summary = `Static stress and deflection checks pass using 20°C catalog properties under ${criterion}, but the operating temperature is ${inputs.operatingTempC}°C. Temperature-dependent yield strength, elastic modulus and thermal expansion corrections were not evaluated; the FoS is provisional. Minimum required diameter: ${reqD} mm.`;
  } else if (overallStatus === 'warning') {
    summary = `Shaft design exhibits marginal performance under ${criterion} formulation. FoS is ${fos} (target ${inputs.targetSafetyFactor}) or deflection (${defl} mm) is approaching limits. Minimum required diameter: ${reqD} mm.`;
  } else {
    summary = `Shaft design FAILS structural criteria under ${criterion} formulation! Equivalent stress (${eqStress} MPa) results in FoS ${fos} which violates safety threshold of ${inputs.targetSafetyFactor}. Minimum required diameter: ${reqD} mm.`;
  }
  if (!temperatureDiffersFromBaseline) {
    summary += ' Material properties are treated as 20°C catalog baseline values; temperature-dependent corrections and thermal expansion are not evaluated.';
  } else if (!summary.includes('Temperature-dependent')) {
    summary += ` Operating temperature ${inputs.operatingTempC}°C differs from the 20°C catalog baseline; temperature-dependent property corrections and thermal expansion are not evaluated.`;
  }

  return {
    torsion,
    bending,
    combinedStress,
    deflection,
    power,
    safetyFactor,
    overallStatus,
    summary,
    minRequiredDiameterMm: sizingSolution.requiredDiameterMm,
    torsionOnlyMinDiameterMm: sizingSolution.torsionOnlyDiameterMm,
    combinedStressDiameterMm: sizingSolution.combinedStressDiameterMm,
    deflectionGovernedDiameterMm: sizingSolution.deflectionGovernedDiameterMm,
    governingConstraint: sizingSolution.governingConstraint,
    bisectionIterations: sizingSolution.bisectionIterations
  };
}
