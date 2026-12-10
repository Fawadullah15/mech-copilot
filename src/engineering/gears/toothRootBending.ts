/**
 * ISO 6336-3:2019 Tooth Root Bending Strength (Method B)
 *
 * Calculates nominal tooth-root stress sigma_F0, operating bending stress sigma_F,
 * permissible bending stress sigma_FP, and bending safety factor S_F for both
 * pinion and wheel.
 */

import type { CylindricalGearGeometry } from './types';
import type {
  GearLoadFactorsResult,
  GearMaterialSpec,
  GearRatingStatus,
  GearServiceConditionsInput,
  ToothRootBendingMemberResult,
} from './gearRatingTypes';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Computes ISO 6336-3 Method B form factor YF and stress correction factor YS
 * for external cylindrical gears using the 30-deg tangent critical root section.
 */
export function computeFormAndStressCorrectionFactors(gear: CylindricalGearGeometry): {
  YF: number;
  YS: number;
  virtualTeeth: number;
} {
  const alphan = gear.normalPressureAngleDeg * DEG_TO_RAD;
  const beta = gear.helixAngleDeg * DEG_TO_RAD;
  const betaB = Math.atan(Math.tan(beta) * Math.cos(gear.transversePressureAngleDeg * DEG_TO_RAD));

  // Virtual tooth count zn = z / (cos^2(beta_b) * cos(beta))
  const zn = gear.teeth / (Math.cos(betaB) * Math.cos(betaB) * Math.cos(beta));
  const x = gear.profileShiftCoefficient;

  // Standard ISO 53 basic rack parameters normalized by mn
  const haPStar = gear.input.rackProfile?.addendumCoefficient ?? 1.0;
  const hfPStar = gear.input.rackProfile?.dedendumCoefficient ?? 1.25;
  const rhoFPStar = 0.38; // ISO 53 standard basic rack root fillet radius rho_fP* = 0.38

  // ISO 6336-3 Method B auxiliary parameters (Equations 15-26)
  const E = (Math.PI / 4) * 1.0 - hfPStar * Math.tan(alphan) - ((1 - Math.sin(alphan)) * rhoFPStar) / Math.cos(alphan);
  const G = rhoFPStar / 1.0 - hfPStar + x;
  const H = (2 / zn) * (Math.PI / 2 - E / 1.0) - Math.PI / 3;

  // Solve theta for the 30-degree tangent at the root fillet:
  // theta = 2*G/zn * tan(theta) - H (Newton-Raphson)
  let theta = Math.PI / 6;
  for (let i = 0; i < 20; i++) {
    const f = theta - (2 * G / zn) * Math.tan(theta) + H;
    const df = 1 - (2 * G / zn) / (Math.cos(theta) * Math.cos(theta));
    const next = theta - f / df;
    if (Math.abs(next - theta) < 1e-10) {
      theta = next;
      break;
    }
    theta = next;
  }

  // Critical tooth-root chordal thickness sFn / mn
  const sFnStar =
    zn * Math.sin(Math.PI / 3 - theta) +
    Math.sqrt(3) * (G / Math.cos(theta) - rhoFPStar);

  // Root fillet radius rho_F / mn
  const rhoFStar =
    rhoFPStar +
    (2 * G * G) / (Math.cos(theta) * (zn * Math.cos(theta) * Math.cos(theta) - 2 * G));

  // Virtual tip diameter dan / mn and base diameter dbn / mn
  const dnStar = zn;
  const dbnStar = dnStar * Math.cos(alphan);
  const danStar = dnStar + 2 * (haPStar + x);

  // Tip pressure angle alpha_an and load application angle alpha_en at outer point of single pair contact
  // Method B uses tip or HPSTC; ISO 6336-3 Method B uses outer point of single pair tooth contact (alpha_Fen)
  const alphaAn = Math.acos(Math.min(0.999999, dbnStar / danStar));
  const gammaE =
    (0.5 * Math.PI + 2 * x * Math.tan(alphan)) / zn +
    (Math.tan(alphan) - alphan) -
    (Math.tan(alphaAn) - alphaAn);
  const alphaFen = alphaAn - gammaE;

  // Bending moment arm hFe / mn
  const hFeStar =
    0.5 *
    ((Math.cos(gammaE) - Math.sin(gammaE) * Math.tan(alphaFen)) * danStar -
      zn * Math.cos(Math.PI / 3 - theta) -
      (G / Math.cos(theta) - rhoFPStar));

  const safeSFn = Math.max(0.5, sFnStar);
  const safeHFe = Math.max(0.2, hFeStar);
  const safeRhoF = Math.max(0.1, rhoFStar);

  // Form factor YF (ISO 6336-3 Eq. 12)
  const YF =
    (6 * safeHFe * Math.cos(alphaFen)) /
    (safeSFn * safeSFn * Math.cos(alphan));

  // Stress correction factor YS (ISO 6336-3 Eq. 35)
  const La = safeSFn / safeHFe;
  const qs = safeSFn / (2 * safeRhoF);
  const qsClamped = Math.max(1.0, Math.min(8.0, qs));
  const YS = (1.2 + 0.13 * La) * Math.pow(qsClamped, 1 / (1.21 + 2.3 / La));

  return {
    YF: Number(YF.toFixed(4)),
    YS: Number(YS.toFixed(4)),
    virtualTeeth: Number(zn.toFixed(2)),
  };
}

/**
 * ISO 6336-3:2019 Life factor Y_NT for tooth root bending.
 * Reference endurance cycle limit N_L = 3e6 cycles (Y_NT = 1.0).
 */
export function computeBendingLifeFactorYNT(
  loadCycles: number,
  material: GearMaterialSpec
): number {
  if (loadCycles <= 1e3) {
    return material.materialClass === 'case_hardened_steel' || material.materialClass === 'nitrided_steel' ? 2.5 : 2.2;
  }
  if (loadCycles < 3e6) {
    // Log-linear interpolation between static/low-cycle and 3e6 cycles
    const yStatic = material.materialClass === 'case_hardened_steel' ? 2.5 : 2.1;
    const logFrac = (Math.log10(3e6) - Math.log10(loadCycles)) / (Math.log10(3e6) - 3);
    return Number((1.0 + (yStatic - 1.0) * logFrac).toFixed(4));
  }
  if (loadCycles <= 3e9) {
    // Long-life region (MQ standard slope): gentle reduction from 1.0 at 3e6 to ~0.85 at 1e10
    const logOver = Math.log10(loadCycles) - Math.log10(3e6);
    const y = Math.max(0.85, 1.0 - 0.042 * logOver);
    return Number(y.toFixed(4));
  }
  return 0.85;
}

/**
 * ISO 6336-3 Size factor YX based on normal module mn (mm).
 */
export function computeBendingSizeFactorYX(
  normalModuleMm: number,
  material: GearMaterialSpec,
  overrideYX?: number
): number {
  if (overrideYX !== undefined && Number.isFinite(overrideYX) && overrideYX > 0) {
    return overrideYX;
  }
  if (normalModuleMm <= 5) return 1.0;
  if (material.materialClass === 'case_hardened_steel' || material.materialClass === 'nitrided_steel') {
    return Number(Math.max(0.8, 1.05 - 0.01 * normalModuleMm).toFixed(4));
  }
  return Number(Math.max(0.85, 1.03 - 0.006 * normalModuleMm).toFixed(4));
}

export function evaluateToothRootBendingForMember(params: {
  member: 'pinion' | 'wheel';
  gear: CylindricalGearGeometry;
  material: GearMaterialSpec;
  tangentialForceN: number;
  commonFaceWidthMm: number;
  faceContactRatio: number;
  loadFactors: GearLoadFactorsResult;
  speedRpm: number;
  serviceConditions: GearServiceConditionsInput;
}): ToothRootBendingMemberResult {
  const {
    member,
    gear,
    material,
    tangentialForceN,
    commonFaceWidthMm,
    faceContactRatio,
    loadFactors,
    speedRpm,
    serviceConditions,
  } = params;

  const { YF, YS, virtualTeeth } = computeFormAndStressCorrectionFactors(gear);

  // Helix angle factor Y_beta (ISO 6336-3 Clause 7.2)
  const epsBetaEff = Math.min(1.0, Math.max(0, faceContactRatio));
  const betaEffDeg = Math.min(30, Math.max(0, gear.helixAngleDeg));
  const Ybeta = Number((1 - epsBetaEff * (betaEffDeg / 120)).toFixed(4));

  // Rim thickness factor YB and deep tooth factor YDT (solid gear default 1.0)
  const YB = 1.0;
  const YDT = 1.0;

  // Nominal bending stress sigma_F0 = (Ft / (b * mn)) * YF * YS * Ybeta * YB * YDT
  const sigmaF0 =
    (tangentialForceN / (commonFaceWidthMm * gear.normalModuleMm)) *
    YF *
    YS *
    Ybeta *
    YB *
    YDT;

  // Operating tooth-root stress sigma_F
  const sigmaF =
    sigmaF0 *
    loadFactors.KA *
    loadFactors.Kv *
    loadFactors.KFbeta *
    loadFactors.KFalpha;

  // Load cycles NL = 60 * |n| * Lh
  const lifeHours = serviceConditions.requiredLifeHours ?? 10000;
  const loadCycles = 60 * Math.abs(speedRpm) * lifeHours;

  const YNT = computeBendingLifeFactorYNT(loadCycles, material);
  const YST = material.yST || 2.0;
  const YdeltaRelT = serviceConditions.relativeNotchSensitivityYdeltaRelT ?? 1.0;
  const YRrelT = serviceConditions.relativeSurfaceFactorYRrelT ?? 1.0;
  const YX = computeBendingSizeFactorYX(
    gear.normalModuleMm,
    material,
    serviceConditions.bendingSizeFactorYX
  );

  const requiredSFmin = serviceConditions.minBendingSafetyFactorSFmin!;
  const sigmaFE = material.sigmaFlimMPa * YST;
  const sigmaFP = (sigmaFE * YNT * YdeltaRelT * YRrelT * YX) / requiredSFmin;
  const safetyFactorSF = (sigmaFE * YNT * YdeltaRelT * YRrelT * YX) / Math.max(1e-6, sigmaF);

  let status: GearRatingStatus = 'PASS';
  if (safetyFactorSF < requiredSFmin) {
    status = 'FAIL';
  } else if (safetyFactorSF < requiredSFmin * 1.1) {
    status = 'WARNING';
  }

  // Note: RAD_TO_DEG kept for future reference if angle diagnostics are added
  void RAD_TO_DEG;

  return {
    member,
    teeth: gear.teeth,
    virtualTeeth,
    loadCycles: Math.round(loadCycles),
    YF,
    YS,
    Ybeta,
    YB,
    YDT,
    YNT,
    YST,
    YdeltaRelT: Number(YdeltaRelT.toFixed(4)),
    YRrelT: Number(YRrelT.toFixed(4)),
    YX,
    sigmaF0MPa: Number(sigmaF0.toFixed(2)),
    sigmaFMPa: Number(sigmaF.toFixed(2)),
    sigmaFlimMPa: material.sigmaFlimMPa,
    sigmaFEMP: Number(sigmaFE.toFixed(2)),
    sigmaFPMPa: Number(sigmaFP.toFixed(2)),
    safetyFactorSF: Number(safetyFactorSF.toFixed(3)),
    requiredSFmin,
    status,
  };
}
