/**
 * ISO 6336-2:2019 Surface Durability (Pitting) Rating (Method B)
 *
 * Calculates nominal contact stress sigma_H0, operating contact stress sigma_H1/sigma_H2,
 * permissible contact stress sigma_HP1/sigma_HP2, and pitting safety factors S_H1/S_H2.
 */

import type { GearPairGeometry } from './types';
import type {
  ContactDurabilityResult,
  GearLoadFactorsResult,
  GearMaterialSpec,
  GearRatingStatus,
  GearServiceConditionsInput,
} from './gearRatingTypes';

const DEG_TO_RAD = Math.PI / 180;

/**
 * Computes ISO 6336-2 Life factor Z_NT for pitting.
 * Reference endurance cycle limit N_L = 5e7 cycles (Z_NT = 1.0).
 */
export function computeContactLifeFactorZNT(
  loadCycles: number,
  material: GearMaterialSpec
): number {
  if (loadCycles <= 1e5) {
    return material.materialClass === 'case_hardened_steel' || material.materialClass === 'nitrided_steel' ? 1.6 : 1.5;
  }
  if (loadCycles < 5e7) {
    const zStatic = material.materialClass === 'case_hardened_steel' ? 1.6 : 1.5;
    const logFrac = (Math.log10(5e7) - Math.log10(loadCycles)) / (Math.log10(5e7) - 5);
    return Number((1.0 + (zStatic - 1.0) * logFrac).toFixed(4));
  }
  if (loadCycles <= 1e10) {
    const logOver = Math.log10(loadCycles) - Math.log10(5e7);
    const z = Math.max(0.85, 1.0 - 0.065 * logOver);
    return Number(z.toFixed(4));
  }
  return 0.85;
}

/**
 * Computes ISO 6336-2 single-pair tooth contact factors ZB (pinion) and ZD (wheel).
 */
export function computeSinglePairContactFactorsZBZD(geometry: GearPairGeometry): {
  ZB: number;
  ZD: number;
} {
  const epsAlpha = geometry.profileContactRatio;
  const epsBeta = geometry.faceContactRatio;
  const alphaWt = geometry.workingTransversePressureAngleDeg * DEG_TO_RAD;
  const alphaT = geometry.pinion.transversePressureAngleDeg * DEG_TO_RAD;
  const z1 = geometry.pinion.teeth;
  const z2 = geometry.wheel.teeth;

  const alphaA1 = Math.acos(Math.min(0.999999, geometry.pinion.baseDiameterMm / geometry.pinion.tipDiameterMm));
  const alphaA2 = Math.acos(Math.min(0.999999, geometry.wheel.baseDiameterMm / geometry.wheel.tipDiameterMm));

  // M1 and M2 per ISO 6336-2 Clause 7
  const tanAlphaWt = Math.tan(alphaWt);
  const tanAlphaA1 = Math.tan(alphaA1);
  const tanAlphaA2 = Math.tan(alphaA2);

  const m1Num = tanAlphaWt;
  const m1Den = Math.sqrt(
    Math.max(
      1e-6,
      (tanAlphaA1 - (2 * Math.PI) / z1) * (tanAlphaA2 - (epsAlpha - 1) * ((2 * Math.PI) / z2))
    )
  );
  const M1 = m1Num / m1Den;

  const m2Den = Math.sqrt(
    Math.max(
      1e-6,
      (tanAlphaA2 - (2 * Math.PI) / z2) * (tanAlphaA1 - (epsAlpha - 1) * ((2 * Math.PI) / z1))
    )
  );
  const M2 = m1Num / m2Den;

  void alphaT;

  if (epsBeta === 0) {
    // Spur gear: ZB = max(1.0, M1), ZD = max(1.0, M2)
    return {
      ZB: Number(Math.max(1.0, M1).toFixed(4)),
      ZD: Number(Math.max(1.0, M2).toFixed(4)),
    };
  }
  if (epsBeta >= 1.0) {
    return { ZB: 1.0, ZD: 1.0 };
  }
  // Helical with 0 < epsBeta < 1: linear interpolation between spur and 1.0
  const zb = Math.max(1.0, M1 - epsBeta * (M1 - 1.0));
  const zd = Math.max(1.0, M2 - epsBeta * (M2 - 1.0));
  return {
    ZB: Number(zb.toFixed(4)),
    ZD: Number(zd.toFixed(4)),
  };
}

export function evaluateContactDurability(params: {
  geometry: GearPairGeometry;
  pinionMaterial: GearMaterialSpec;
  wheelMaterial: GearMaterialSpec;
  tangentialForceN: number;
  pitchLineVelocityMs: number;
  pinionSpeedRpm: number;
  wheelSpeedRpm: number;
  loadFactors: GearLoadFactorsResult;
  serviceConditions: GearServiceConditionsInput;
}): ContactDurabilityResult {
  const {
    geometry,
    pinionMaterial,
    wheelMaterial,
    tangentialForceN,
    pitchLineVelocityMs,
    pinionSpeedRpm,
    wheelSpeedRpm,
    loadFactors,
    serviceConditions,
  } = params;

  const alphaT = geometry.pinion.transversePressureAngleDeg * DEG_TO_RAD;
  const alphaWt = geometry.workingTransversePressureAngleDeg * DEG_TO_RAD;
  const beta = geometry.pinion.helixAngleDeg * DEG_TO_RAD;
  const betaB = Math.atan(Math.tan(beta) * Math.cos(alphaT));

  // 1. Zone factor ZH = sqrt((2 * cos(beta_b) * cos(alpha_wt)) / (cos^2(alpha_t) * sin(alpha_wt)))
  const ZH = Math.sqrt(
    (2 * Math.cos(betaB) * Math.cos(alphaWt)) /
      (Math.cos(alphaT) * Math.cos(alphaT) * Math.sin(alphaWt))
  );

  // 2. Elasticity factor ZE (in MPa^0.5)
  const E1MPa = pinionMaterial.elasticModulusGPa * 1000;
  const E2MPa = wheelMaterial.elasticModulusGPa * 1000;
  const nu1 = pinionMaterial.poissonsRatio;
  const nu2 = wheelMaterial.poissonsRatio;
  const ZE = Math.sqrt(
    1 / (Math.PI * ((1 - nu1 * nu1) / E1MPa + (1 - nu2 * nu2) / E2MPa))
  );

  // 3. Contact ratio factor Zeps
  const epsAlpha = geometry.profileContactRatio;
  const epsBeta = geometry.faceContactRatio;
  let Zeps: number;
  if (epsBeta === 0) {
    Zeps = Math.sqrt((4 - epsAlpha) / 3);
  } else if (epsBeta >= 1.0) {
    Zeps = Math.sqrt(1 / epsAlpha);
  } else {
    Zeps = Math.sqrt(((4 - epsAlpha) / 3) * (1 - epsBeta) + epsBeta / epsAlpha);
  }

  // 4. Helix angle factor Zbeta = sqrt(1 / cos(beta))
  const Zbeta = Math.sqrt(1 / Math.cos(beta));

  // 5. Single-pair tooth contact factors ZB, ZD
  const { ZB, ZD } = computeSinglePairContactFactorsZBZD(geometry);

  // 6. Nominal contact stress sigma_H0
  const d1 = geometry.pinion.pitchDiameterMm;
  const b = geometry.commonFaceWidthMm;
  const u = geometry.gearRatio;
  const sigmaH0 =
    ZH *
    ZE *
    Zeps *
    Zbeta *
    Math.sqrt((tangentialForceN / (d1 * b)) * ((u + 1) / u));

  // Operating contact stress factor sqrt(KA * Kv * KHbeta * KHalpha)
  const loadMult = Math.sqrt(
    loadFactors.KA * loadFactors.Kv * loadFactors.KHbeta * loadFactors.KHalpha
  );
  const sigmaH1 = ZB * sigmaH0 * loadMult;
  const sigmaH2 = ZD * sigmaH0 * loadMult;

  // 7. Lubrication, velocity, roughness, work-hardening, and size factors
  // Use explicit values when provided, otherwise ISO 6336-2 Method B baseline/reference formulas
  const ZL = serviceConditions.lubricantFactorZL ?? 1.0;
  const Zv =
    serviceConditions.velocityFactorZv ??
    Number((0.93 + 0.07 * Math.min(1.5, Math.max(0.5, pitchLineVelocityMs / 10))).toFixed(4));
  const ZR = serviceConditions.roughnessFactorZR ?? 1.0;
  const ZW = serviceConditions.workHardeningFactorZW ?? 1.0;
  const ZX = serviceConditions.sizeFactorZX ?? 1.0;

  const lifeHours = serviceConditions.requiredLifeHours ?? 10000;
  const cycles1 = Math.round(60 * Math.abs(pinionSpeedRpm) * lifeHours);
  const cycles2 = Math.round(60 * Math.abs(wheelSpeedRpm) * lifeHours);

  const ZNT1 = computeContactLifeFactorZNT(cycles1, pinionMaterial);
  const ZNT2 = computeContactLifeFactorZNT(cycles2, wheelMaterial);

  const requiredSHmin = serviceConditions.minPittingSafetyFactorSHmin!;

  const sigmaHP1 = (pinionMaterial.sigmaHlimMPa * ZNT1 * ZL * Zv * ZR * ZW * ZX) / requiredSHmin;
  const sigmaHP2 = (wheelMaterial.sigmaHlimMPa * ZNT2 * ZL * Zv * ZR * ZW * ZX) / requiredSHmin;

  const SH1 = (pinionMaterial.sigmaHlimMPa * ZNT1 * ZL * Zv * ZR * ZW * ZX) / Math.max(1e-6, sigmaH1);
  const SH2 = (wheelMaterial.sigmaHlimMPa * ZNT2 * ZL * Zv * ZR * ZW * ZX) / Math.max(1e-6, sigmaH2);

  const status1: GearRatingStatus =
    SH1 < requiredSHmin ? 'FAIL' : SH1 < requiredSHmin * 1.08 ? 'WARNING' : 'PASS';
  const status2: GearRatingStatus =
    SH2 < requiredSHmin ? 'FAIL' : SH2 < requiredSHmin * 1.08 ? 'WARNING' : 'PASS';

  return {
    ZH: Number(ZH.toFixed(4)),
    ZE: Number(ZE.toFixed(2)),
    Zeps: Number(Zeps.toFixed(4)),
    Zbeta: Number(Zbeta.toFixed(4)),
    ZB,
    ZD,
    ZL: Number(ZL.toFixed(4)),
    Zv: Number(Zv.toFixed(4)),
    ZR: Number(ZR.toFixed(4)),
    ZW: Number(ZW.toFixed(4)),
    ZX: Number(ZX.toFixed(4)),
    sigmaH0MPa: Number(sigmaH0.toFixed(2)),
    pinion: {
      loadCycles: cycles1,
      ZNT: ZNT1,
      sigmaHMPa: Number(sigmaH1.toFixed(2)),
      sigmaHlimMPa: pinionMaterial.sigmaHlimMPa,
      sigmaHPMPa: Number(sigmaHP1.toFixed(2)),
      safetyFactorSH: Number(SH1.toFixed(3)),
      requiredSHmin,
      status: status1,
    },
    wheel: {
      loadCycles: cycles2,
      ZNT: ZNT2,
      sigmaHMPa: Number(sigmaH2.toFixed(2)),
      sigmaHlimMPa: wheelMaterial.sigmaHlimMPa,
      sigmaHPMPa: Number(sigmaHP2.toFixed(2)),
      safetyFactorSH: Number(SH2.toFixed(3)),
      requiredSHmin,
      status: status2,
    },
  };
}
