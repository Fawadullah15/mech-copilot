/**
 * ISO 6336 Cylindrical Spur & Helical Gear Strength Rating Orchestrator
 *
 * Reuses the existing ISO 21771-1:2024 geometry, kinematics, and mesh force engine
 * and evaluates:
 *  - ISO 6336-1:2019 general influence factors
 *  - ISO 6336-2:2019 surface durability (pitting)
 *  - ISO 6336-3:2019 tooth-root bending strength
 *  - ISO 6336-5:2016 material strength & quality lookup
 */

import { calculateGearPairGeometry } from './gearPair';
import { calculateGearKinematics } from './kinematics';
import { calculateMeshForces } from './meshForces';
import { resolveGearMaterial } from './materialStrength';
import { evaluateIso6336LoadFactors } from './loadFactors';
import { evaluateToothRootBendingForMember } from './toothRootBending';
import { evaluateContactDurability } from './contactDurability';
import type {
  GearProvenanceTag,
  GearRatingInput,
  GearRatingResult,
  GearRatingStatus,
  MissingOrInvalidGearField,
} from './gearRatingTypes';

export const ISO_6336_ENGINE_VERSION = '1.0.0-iso6336';

const UNSUPPORTED_FAILURE_MODES_BASELINE = [
  {
    mode: 'Scuffing (Flash & Integral Temperature)',
    standard: 'ISO/TS 6336-20 / ISO/TS 6336-21',
    status: 'NOT_CHECKED' as const,
    reason: 'Thermal scuffing rating requires EHL film & flash temperature inputs outside current scope.',
  },
  {
    mode: 'Micropitting',
    standard: 'ISO/TS 6336-22',
    status: 'NOT_CHECKED' as const,
    reason: 'Micropitting specific film thickness evaluation is not implemented in this release.',
  },
  {
    mode: 'Tooth Flank Fracture',
    standard: 'ISO/TS 6336-4',
    status: 'NOT_CHECKED' as const,
    reason: 'Subsurface case-core fatigue fracture requires residual stress and hardness-depth profiles.',
  },
  {
    mode: 'Variable Load Spectrum / Miner Cumulative Damage',
    standard: 'ISO 6336-6',
    status: 'UNSUPPORTED' as const,
    reason: 'Only constant-torque steady-state duty is supported; ISO 6336-6 load spectra are not implemented.',
  },
];

export function rateCylindricalGearPair(input: GearRatingInput): GearRatingResult {
  const missingInputs: MissingOrInvalidGearField[] = [];
  const invalidInputs: MissingOrInvalidGearField[] = [];
  const unsupportedReasons: string[] = [];
  const warnings: string[] = [];
  const provenance: Record<string, GearProvenanceTag> = { ...(input.inputProvenance || {}) };

  const standardReference = 'ISO 6336-1:2019 / ISO 6336-2:2019 / ISO 6336-3:2019 / ISO 6336-5:2016 + ISO 21771-1:2024';

  // 0. Check load spectrum mode
  if (input.serviceConditions?.loadSpectrumMode === 'variable_spectrum') {
    unsupportedReasons.push(
      'ISO 6336-6 variable load spectrum / Miner cumulative damage is UNSUPPORTED. Supply equivalent constant-load torque or power.'
    );
    return {
      status: 'UNSUPPORTED',
      standardReference,
      engineVersion: ISO_6336_ENGINE_VERSION,
      summary: 'UNSUPPORTED: Variable load spectrum (ISO 6336-6) is not supported.',
      missingInputs,
      invalidInputs,
      unsupportedReasons,
      warnings,
      unsupportedFailureModes: UNSUPPORTED_FAILURE_MODES_BASELINE,
      provenance,
    };
  }

  // 1. Validate required service condition targets (no silent defaults)
  if (
    input.serviceConditions?.minBendingSafetyFactorSFmin === undefined ||
    input.serviceConditions?.minBendingSafetyFactorSFmin === null
  ) {
    missingInputs.push({
      parameter: 'serviceConditions.minBendingSafetyFactorSFmin',
      expectedUnit: 'dimensionless (>= 1.0)',
      reason: 'Minimum required tooth-root bending safety factor SF_min must be explicitly specified.',
    });
  } else if (
    !Number.isFinite(input.serviceConditions.minBendingSafetyFactorSFmin) ||
    input.serviceConditions.minBendingSafetyFactorSFmin < 1.0
  ) {
    invalidInputs.push({
      parameter: 'serviceConditions.minBendingSafetyFactorSFmin',
      expectedUnit: '>= 1.0',
      reason: `SF_min must be finite and >= 1.0, received: ${input.serviceConditions.minBendingSafetyFactorSFmin}.`,
    });
  }

  if (
    input.serviceConditions?.minPittingSafetyFactorSHmin === undefined ||
    input.serviceConditions?.minPittingSafetyFactorSHmin === null
  ) {
    missingInputs.push({
      parameter: 'serviceConditions.minPittingSafetyFactorSHmin',
      expectedUnit: 'dimensionless (>= 1.0)',
      reason: 'Minimum required pitting safety factor SH_min must be explicitly specified.',
    });
  } else if (
    !Number.isFinite(input.serviceConditions.minPittingSafetyFactorSHmin) ||
    input.serviceConditions.minPittingSafetyFactorSHmin < 1.0
  ) {
    invalidInputs.push({
      parameter: 'serviceConditions.minPittingSafetyFactorSHmin',
      expectedUnit: '>= 1.0',
      reason: `SH_min must be finite and >= 1.0, received: ${input.serviceConditions.minPittingSafetyFactorSHmin}.`,
    });
  }

  if (
    input.serviceConditions?.requiredLifeHours !== undefined &&
    (!Number.isFinite(input.serviceConditions.requiredLifeHours) ||
      input.serviceConditions.requiredLifeHours <= 0)
  ) {
    invalidInputs.push({
      parameter: 'serviceConditions.requiredLifeHours',
      expectedUnit: 'hours (> 0)',
      reason: `requiredLifeHours must be positive, received: ${input.serviceConditions.requiredLifeHours}.`,
    });
  }

  if (!Number.isFinite(input.pinionSpeedRpm) || input.pinionSpeedRpm === 0) {
    invalidInputs.push({
      parameter: 'pinionSpeedRpm',
      expectedUnit: 'rpm (!= 0)',
      reason: `pinionSpeedRpm must be a non-zero finite number, received: ${input.pinionSpeedRpm}.`,
    });
  }

  if (
    (input.transmittedPowerKw === undefined || input.transmittedPowerKw <= 0) &&
    (input.pinionTorqueNm === undefined || input.pinionTorqueNm <= 0)
  ) {
    missingInputs.push({
      parameter: 'transmittedPowerKw or pinionTorqueNm',
      expectedUnit: 'kW (> 0) or N*m (> 0)',
      reason: 'Either positive transmittedPowerKw or positive pinionTorqueNm is required.',
    });
  }

  // 2. Resolve ISO 6336-5 gear materials
  const pinionMatRes = resolveGearMaterial(input.pinionMaterial);
  const wheelMatRes = resolveGearMaterial(input.wheelMaterial);

  if (pinionMatRes.missingReason) {
    missingInputs.push({
      parameter: 'pinionMaterial',
      reason: pinionMatRes.missingReason,
    });
  }
  if (wheelMatRes.missingReason) {
    missingInputs.push({
      parameter: 'wheelMaterial',
      reason: wheelMatRes.missingReason,
    });
  }
  if (pinionMatRes.unsupportedReason) {
    unsupportedReasons.push(`Pinion material: ${pinionMatRes.unsupportedReason}`);
  }
  if (wheelMatRes.unsupportedReason) {
    unsupportedReasons.push(`Wheel material: ${wheelMatRes.unsupportedReason}`);
  }

  // 3. Compute Geometry, Kinematics, and Mesh Forces via existing ISO 21771-1 engine
  let geometry;
  try {
    geometry = calculateGearPairGeometry({
      pinion: input.pinion,
      wheel: input.wheel,
      targetCenterDistanceMm: input.targetCenterDistanceMm,
    });
  } catch (err: any) {
    invalidInputs.push({
      parameter: 'gearGeometry',
      reason: err?.message || 'Invalid cylindrical gear geometry parameters.',
    });
  }

  if (geometry && !geometry.isPairCompatible) {
    invalidInputs.push({
      parameter: 'gearPairCompatibility',
      reason: geometry.compatibilityErrors.join('; ') || 'Pinion and wheel are not geometrically compatible.',
    });
  }

  if (unsupportedReasons.length > 0) {
    return {
      status: 'UNSUPPORTED',
      standardReference,
      engineVersion: ISO_6336_ENGINE_VERSION,
      summary: `UNSUPPORTED: ${unsupportedReasons[0]}`,
      missingInputs,
      invalidInputs,
      unsupportedReasons,
      warnings,
      geometry,
      unsupportedFailureModes: UNSUPPORTED_FAILURE_MODES_BASELINE,
      provenance,
    };
  }

  // Also check load factors before returning INCOMPLETE so all missing loadFactors are reported together
  if (geometry && (input.transmittedPowerKw! > 0 || input.pinionTorqueNm! > 0) && Number.isFinite(input.pinionSpeedRpm) && input.pinionSpeedRpm !== 0) {
    const preKin = calculateGearKinematics(
      {
        pinionSpeedRpm: input.pinionSpeedRpm,
        transmittedPowerKw: input.transmittedPowerKw,
        pinionTorqueNm: input.pinionTorqueNm,
        pinionToothCount: geometry.pinion.teeth,
        wheelToothCount: geometry.wheel.teeth,
        efficiency: input.efficiency ?? 0.98,
        pinionRotationDirection: input.pinionRotationDirection ?? 'CW',
      },
      geometry.pinion.pitchDiameterMm
    );
    const preFt = (2000 * preKin.pinionTorqueNm) / geometry.pinion.pitchDiameterMm;
    const preLf = evaluateIso6336LoadFactors({
      input: input.loadFactors || {},
      geometry,
      tangentialForceN: preFt,
      pitchLineVelocityMs: preKin.pitchLineVelocityMs,
      provenanceIn: provenance,
    });
    missingInputs.push(...preLf.missingInputs);
    invalidInputs.push(...preLf.invalidInputs);
  }

  if (missingInputs.length > 0 || invalidInputs.length > 0 || !geometry || !pinionMatRes.spec || !wheelMatRes.spec) {
    return {
      status: 'INCOMPLETE',
      standardReference,
      engineVersion: ISO_6336_ENGINE_VERSION,
      summary: `INCOMPLETE: ${missingInputs.length} missing and ${invalidInputs.length} invalid input(s).`,
      missingInputs,
      invalidInputs,
      unsupportedReasons,
      warnings,
      geometry,
      unsupportedFailureModes: UNSUPPORTED_FAILURE_MODES_BASELINE,
      provenance,
    };
  }

  if (geometry.warnings.length > 0) {
    warnings.push(...geometry.warnings);
  }
  if (geometry.pinion.hasUndercut || geometry.wheel.hasUndercut) {
    warnings.push('Tooth undercut detected on pinion and/or wheel; ISO 6336-3 root stress accuracy may be degraded.');
  }

  const kinematics = calculateGearKinematics(
    {
      pinionSpeedRpm: input.pinionSpeedRpm,
      transmittedPowerKw: input.transmittedPowerKw,
      pinionTorqueNm: input.pinionTorqueNm,
      pinionToothCount: geometry.pinion.teeth,
      wheelToothCount: geometry.wheel.teeth,
      efficiency: input.efficiency ?? 0.98,
      pinionRotationDirection: input.pinionRotationDirection ?? 'CW',
    },
    geometry.pinion.pitchDiameterMm
  );

  const meshForces = calculateMeshForces({
    pinionTorqueNm: kinematics.pinionTorqueNm,
    pinionPitchDiameterMm: geometry.pinion.pitchDiameterMm,
    normalPressureAngleDeg: geometry.pinion.normalPressureAngleDeg,
    transversePressureAngleDeg: geometry.pinion.transversePressureAngleDeg,
    helixAngleDeg: geometry.pinion.helixAngleDeg,
    pinionHelixHand: geometry.pinion.helixHand,
    pinionRotationDirection: kinematics.pinionRotation,
    meshOrientationAngleDeg: input.meshOrientationAngleDeg ?? 90,
  });

  // 4. Evaluate ISO 6336-1 Load Influence Factors
  const lfEval = evaluateIso6336LoadFactors({
    input: input.loadFactors || {},
    geometry,
    tangentialForceN: meshForces.tangentialForceN,
    pitchLineVelocityMs: kinematics.pitchLineVelocityMs,
    provenanceIn: provenance,
  });
  warnings.push(...lfEval.warnings);

  if (lfEval.missingInputs.length > 0 || lfEval.invalidInputs.length > 0 || !lfEval.result) {
    return {
      status: 'INCOMPLETE',
      standardReference,
      engineVersion: ISO_6336_ENGINE_VERSION,
      summary: `INCOMPLETE: Missing or invalid ISO 6336-1 load factors (${lfEval.missingInputs.map((m) => m.parameter).concat(lfEval.invalidInputs.map((i) => i.parameter)).join(', ')}).`,
      missingInputs: lfEval.missingInputs,
      invalidInputs: lfEval.invalidInputs,
      unsupportedReasons,
      warnings,
      geometry,
      kinematics,
      meshForces,
      pinionMaterial: pinionMatRes.spec,
      wheelMaterial: wheelMatRes.spec,
      unsupportedFailureModes: UNSUPPORTED_FAILURE_MODES_BASELINE,
      provenance,
    };
  }

  const loadFactors = lfEval.result;
  Object.assign(provenance, loadFactors.provenance);
  provenance.pinionMaterial = 'VERIFIED_DATABASE';
  provenance.wheelMaterial = 'VERIFIED_DATABASE';

  // 5. Evaluate ISO 6336-3 Tooth Root Bending Strength (Pinion & Wheel)
  const bendingPinion = evaluateToothRootBendingForMember({
    member: 'pinion',
    gear: geometry.pinion,
    material: pinionMatRes.spec,
    tangentialForceN: meshForces.tangentialForceN,
    commonFaceWidthMm: geometry.commonFaceWidthMm,
    faceContactRatio: geometry.faceContactRatio,
    loadFactors,
    speedRpm: kinematics.pinionSpeedRpm,
    serviceConditions: input.serviceConditions,
  });

  const bendingWheel = evaluateToothRootBendingForMember({
    member: 'wheel',
    gear: geometry.wheel,
    material: wheelMatRes.spec,
    tangentialForceN: meshForces.tangentialForceN,
    commonFaceWidthMm: geometry.commonFaceWidthMm,
    faceContactRatio: geometry.faceContactRatio,
    loadFactors,
    speedRpm: kinematics.wheelSpeedMagnitudeRpm,
    serviceConditions: input.serviceConditions,
  });

  // 6. Evaluate ISO 6336-2 Surface Durability (Pitting)
  const contact = evaluateContactDurability({
    geometry,
    pinionMaterial: pinionMatRes.spec,
    wheelMaterial: wheelMatRes.spec,
    tangentialForceN: meshForces.tangentialForceN,
    pitchLineVelocityMs: kinematics.pitchLineVelocityMs,
    pinionSpeedRpm: kinematics.pinionSpeedRpm,
    wheelSpeedRpm: kinematics.wheelSpeedMagnitudeRpm,
    loadFactors,
    serviceConditions: input.serviceConditions,
  });

  // 7. Determine overall status & limiting mode/member
  const allStatuses: GearRatingStatus[] = [
    bendingPinion.status,
    bendingWheel.status,
    contact.pinion.status,
    contact.wheel.status,
  ];
  let overallStatus: GearRatingStatus = 'PASS';
  if (allStatuses.includes('FAIL')) {
    overallStatus = 'FAIL';
  } else if (allStatuses.includes('WARNING')) {
    overallStatus = 'WARNING';
  }

  // Compare normalized margin (S / S_min) across all 4 checks
  const margins = [
    { member: 'pinion' as const, mode: 'tooth_root_bending' as const, ratio: bendingPinion.safetyFactorSF / bendingPinion.requiredSFmin },
    { member: 'wheel' as const, mode: 'tooth_root_bending' as const, ratio: bendingWheel.safetyFactorSF / bendingWheel.requiredSFmin },
    { member: 'pinion' as const, mode: 'surface_pitting' as const, ratio: contact.pinion.safetyFactorSH / contact.pinion.requiredSHmin },
    { member: 'wheel' as const, mode: 'surface_pitting' as const, ratio: contact.wheel.safetyFactorSH / contact.wheel.requiredSHmin },
  ];
  margins.sort((a, b) => a.ratio - b.ratio);
  const limiting = margins[0];

  const summary =
    `${overallStatus}: mn=${geometry.pinion.normalModuleMm}mm z=${geometry.pinion.teeth}/${geometry.wheel.teeth} ` +
    `| SF=${bendingPinion.safetyFactorSF.toFixed(2)}/${bendingWheel.safetyFactorSF.toFixed(2)} (req ${bendingPinion.requiredSFmin}) ` +
    `| SH=${contact.pinion.safetyFactorSH.toFixed(2)}/${contact.wheel.safetyFactorSH.toFixed(2)} (req ${contact.pinion.requiredSHmin}) ` +
    `| Limiting: ${limiting.member} ${limiting.mode}`;

  return {
    status: overallStatus,
    standardReference,
    engineVersion: ISO_6336_ENGINE_VERSION,
    summary,
    missingInputs,
    invalidInputs,
    unsupportedReasons,
    warnings,
    geometry,
    kinematics,
    meshForces,
    pinionMaterial: pinionMatRes.spec,
    wheelMaterial: wheelMatRes.spec,
    loadFactors,
    bending: {
      pinion: bendingPinion,
      wheel: bendingWheel,
    },
    contact,
    limitingMember: limiting.member,
    limitingFailureMode: limiting.mode,
    unsupportedFailureModes: UNSUPPORTED_FAILURE_MODES_BASELINE,
    provenance,
  };
}
