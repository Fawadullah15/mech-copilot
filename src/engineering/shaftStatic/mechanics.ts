import type {
  PowerTorqueMetrics,
  SafetyFactorEvaluation,
  ShaftGeometryMetrics,
  ShaftStressMetrics,
} from './types';

export const POWER_TORQUE_CONSISTENCY_TOLERANCE = 0.01; // 1% relative tolerance

/**
 * Solid circular shaft cross-sectional geometry.
 * I = pi * d^4 / 64 [mm^4], J = pi * d^4 / 32 [mm^4]
 */
export function calculateSolidShaftGeometry(diameterMm: number): ShaftGeometryMetrics {
  const d2 = diameterMm * diameterMm;
  const d3 = d2 * diameterMm;
  const d4 = d2 * d2;

  return {
    diameterMm,
    crossSectionAreaMm2: (Math.PI * d2) / 4,
    secondMomentOfAreaMm4: (Math.PI * d4) / 64,
    polarSecondMomentOfAreaMm4: (Math.PI * d4) / 32,
    sectionModulusMm3: (Math.PI * d3) / 32,
    polarSectionModulusMm3: (Math.PI * d3) / 16,
  };
}

/**
 * Power-torque-speed relationship: P = 2 * pi * n * T / 60 [W]
 * Validates consistency when torque, speed, and power are all supplied.
 */
export function calculatePowerTorqueRelationship(
  torqueNmm: number,
  rotationalSpeedRpm: number,
  suppliedPowerW: number | null = null
): { metrics: PowerTorqueMetrics; consistent: boolean } {
  const torqueNm = torqueNmm / 1000;
  const angularVelocityRadS = (2 * Math.PI * rotationalSpeedRpm) / 60;
  const calculatedPowerW = torqueNm * angularVelocityRadS;
  const calculatedPowerKW = calculatedPowerW / 1000;

  let powerConsistencyChecked = false;
  let relativePowerDifference: number | null = null;
  let consistent = true;

  if (suppliedPowerW !== null) {
    powerConsistencyChecked = true;
    const denom = Math.max(Math.abs(suppliedPowerW), Math.abs(calculatedPowerW), 1e-9);
    relativePowerDifference = Math.abs(suppliedPowerW - calculatedPowerW) / denom;
    consistent = relativePowerDifference <= POWER_TORQUE_CONSISTENCY_TOLERANCE;
  }

  return {
    metrics: {
      torqueNmm,
      torqueNm,
      rotationalSpeedRpm,
      angularVelocityRadS,
      calculatedPowerW,
      calculatedPowerKW,
      suppliedPowerW,
      powerConsistencyChecked,
      relativePowerDifference,
    },
    consistent,
  };
}

/**
 * Bending normal stress: sigma_b = 32 * M / (pi * d^3) [MPa] for M in N*mm, d in mm.
 */
export function calculateSolidShaftBendingStress(
  bendingMomentNmm: number,
  diameterMm: number
): number {
  return (32 * bendingMomentNmm) / (Math.PI * diameterMm * diameterMm * diameterMm);
}

/**
 * Torsional shear stress: tau_max = 16 * T / (pi * d^3) [MPa] for T in N*mm, d in mm.
 */
export function calculateSolidShaftTorsionalStress(
  torqueNmm: number,
  diameterMm: number
): number {
  return (16 * torqueNmm) / (Math.PI * diameterMm * diameterMm * diameterMm);
}

/**
 * Plane-stress von Mises equivalent stress: sigma_vm = sqrt(sigma_b^2 + 3 * tau^2) [MPa].
 * Uses Math.hypot to prevent intermediate squaring overflow/underflow.
 */
export function calculatePlaneStressVonMises(
  bendingStressMPa: number,
  torsionalShearStressMPa: number
): number {
  return Math.hypot(bendingStressMPa, Math.SQRT2 * Math.sqrt(1.5) * torsionalShearStressMPa);
}

/**
 * Combined stress metrics for a solid circular shaft under torque and resultant bending moment.
 */
export function calculateSolidShaftStresses(
  torqueNmm: number,
  bendingMomentNmm: number,
  diameterMm: number
): ShaftStressMetrics {
  const bendingStressMPa = calculateSolidShaftBendingStress(bendingMomentNmm, diameterMm);
  const torsionalShearStressMPa = calculateSolidShaftTorsionalStress(torqueNmm, diameterMm);
  const vonMisesStressMPa = Math.hypot(bendingStressMPa, Math.sqrt(3) * torsionalShearStressMPa);

  return {
    bendingMomentNmm,
    torqueNmm,
    bendingStressMPa,
    torsionalShearStressMPa,
    vonMisesStressMPa,
  };
}

/**
 * Static yielding factor of safety: n_actual = Sy / sigma_vm.
 * Zero applied stress returns an explicit unbounded representation (never Infinity or magic 999).
 */
export function evaluateStaticSafetyFactor(
  yieldStrengthMPa: number,
  vonMisesStressMPa: number,
  requiredSafetyFactor: number
): SafetyFactorEvaluation {
  if (vonMisesStressMPa === 0) {
    return {
      requiredSafetyFactor,
      actualSafetyFactor: { unbounded: true, reason: 'ZERO_APPLIED_STRESS' },
      safetyMargin: null,
      safetyMarginPercent: null,
      satisfied: true,
    };
  }

  const actualSafetyFactor = yieldStrengthMPa / vonMisesStressMPa;
  const safetyMargin = actualSafetyFactor - requiredSafetyFactor;
  const safetyMarginPercent = (safetyMargin / requiredSafetyFactor) * 100;

  return {
    requiredSafetyFactor,
    actualSafetyFactor,
    safetyMargin,
    safetyMarginPercent,
    satisfied: actualSafetyFactor >= requiredSafetyFactor,
  };
}

/**
 * Theoretical minimum solid circular shaft diameter:
 * d_min = [ (16 * n_required / (pi * Sy)) * sqrt(4 * M^2 + 3 * T^2) ]^(1/3)
 * Uses Math.hypot(2*M, sqrt(3)*T) to avoid intermediate squaring overflow/underflow.
 */
export function calculateTheoreticalMinShaftDiameter(
  torqueNmm: number,
  bendingMomentNmm: number,
  yieldStrengthMPa: number,
  requiredSafetyFactor: number
): number {
  if (torqueNmm === 0 && bendingMomentNmm === 0) {
    return 0;
  }

  const equivalentMomentNmm = Math.hypot(2 * bendingMomentNmm, Math.sqrt(3) * torqueNmm);
  const dCubedMm3 = ((16 * requiredSafetyFactor) / (Math.PI * yieldStrengthMPa)) * equivalentMomentNmm;
  return Math.cbrt(dCubedMm3);
}
