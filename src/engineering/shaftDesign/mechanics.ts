import type { ShaftDesignCriterion } from './types';

export const POWER_TORQUE_TOLERANCE = 0.01; // 1% relative tolerance for P/N/T consistency

/** Preferred shaft diameter series (mm) used for standardized selection. */
export const STANDARD_SHAFT_DIAMETERS_MM: readonly number[] = [
  5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 25, 28, 30, 32, 35, 38, 40, 42, 45, 48, 50, 55, 60, 65,
  70, 75, 80, 85, 90, 95, 100, 110, 120, 130, 140, 150, 160, 180, 200, 220, 250, 280, 300,
];

/** P = 2*pi*N*T/60, P in W, N in RPM, T in Nm. */
export function powerFromTorqueSpeedW(torqueNm: number, speedRpm: number): number {
  return ((2 * Math.PI * speedRpm) / 60) * torqueNm;
}

/** T = 9550 * P(kW) / N(rpm), exact form T = 60*P/(2*pi*N). */
export function torqueFromPowerSpeedNm(powerW: number, speedRpm: number): number {
  return (60 * powerW) / (2 * Math.PI * speedRpm);
}

export function bendingStressMPa(bendingMomentNmm: number, diameterMm: number): number {
  return (32 * bendingMomentNmm) / (Math.PI * diameterMm ** 3);
}

export function torsionalShearStressMPa(torqueNmm: number, diameterMm: number): number {
  return (16 * torqueNmm) / (Math.PI * diameterMm ** 3);
}

export function axialStressMPa(axialForceN: number, diameterMm: number): number {
  return axialForceN / ((Math.PI * diameterMm ** 2) / 4);
}

/**
 * Equivalent stress at the outer fiber for plane stress (sigma_x, tau_xy).
 * von Mises: sqrt(sigma_x^2 + 3*tau^2); Tresca: sqrt(sigma_x^2 + 4*tau^2).
 * sigma_x is the worst-fiber normal stress: bending plus axial (same sign fiber).
 */
export function equivalentStressMPa(
  normalStressMPa: number,
  shearStressMPa: number,
  criterion: ShaftDesignCriterion
): number {
  const k = criterion === 'tresca' ? 4 : 3;
  return Math.hypot(normalStressMPa, Math.sqrt(k) * shearStressMPa);
}

export function sectionStresses(
  torqueNmm: number,
  bendingMomentNmm: number,
  axialForceN: number,
  diameterMm: number,
  criterion: ShaftDesignCriterion
): {
  bendingStressMPa: number;
  axialStressMPa: number;
  normalStressMPa: number;
  torsionalShearStressMPa: number;
  equivalentStressMPa: number;
} {
  const sigmaB = bendingStressMPa(bendingMomentNmm, diameterMm);
  const sigmaA = axialStressMPa(axialForceN, diameterMm);
  const tau = torsionalShearStressMPa(torqueNmm, diameterMm);
  const sigmaX = sigmaB + sigmaA;
  return {
    bendingStressMPa: sigmaB,
    axialStressMPa: sigmaA,
    normalStressMPa: sigmaX,
    torsionalShearStressMPa: tau,
    equivalentStressMPa: equivalentStressMPa(sigmaX, tau, criterion),
  };
}

/**
 * Required diameter for target FoS. Closed form when axial force is zero:
 * von Mises: d = { sqrt((32M)^2 + 3(16T)^2) / (pi * Sy/n) }^(1/3)
 * Tresca:    d = { sqrt((32M)^2 + 4(16T)^2) / (pi * Sy/n) }^(1/3)
 * With axial force the stress equation mixes d^-2 and d^-3 terms, so the
 * diameter is solved by monotone bisection on equivalent stress.
 */
export function requiredDiameterMm(
  torqueNmm: number,
  bendingMomentNmm: number,
  axialForceN: number,
  yieldStrengthMPa: number,
  targetSafetyFactor: number,
  criterion: ShaftDesignCriterion
): number {
  const allowable = yieldStrengthMPa / targetSafetyFactor;
  if (torqueNmm === 0 && bendingMomentNmm === 0 && axialForceN === 0) return 0;
  if (axialForceN === 0) {
    const k = criterion === 'tresca' ? 4 : 3;
    const numerator = Math.hypot(32 * bendingMomentNmm, Math.sqrt(k) * 16 * torqueNmm);
    return Math.cbrt(numerator / (Math.PI * allowable));
  }
  const stressAt = (d: number) =>
    sectionStresses(torqueNmm, bendingMomentNmm, axialForceN, d, criterion).equivalentStressMPa;
  let lo = 1e-6;
  let hi = 1;
  while (stressAt(hi) > allowable && hi < 1e9) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (stressAt(mid) > allowable) lo = mid;
    else hi = mid;
  }
  return hi;
}

export function standardizedDiameterMm(requiredMm: number): number | null {
  if (requiredMm <= 0) return null;
  for (const d of STANDARD_SHAFT_DIAMETERS_MM) {
    if (d >= requiredMm) return d;
  }
  return null;
}

/** Bending moment from transverse force for the supported static models. */
export function bendingMomentFromForceNmm(
  forceN: number,
  spanMm: number,
  model: 'simply_supported_central' | 'cantilever_end'
): number {
  return model === 'cantilever_end' ? forceN * spanMm : (forceN * spanMm) / 4;
}
