import type {
  MaterialLookupFn,
  MaterialProvenanceKind,
  MaterialSnapshot,
  ShaftStaticInput,
  ShaftStaticMaterialInput,
  ShaftStaticMode,
  ShaftValidationIssue,
} from './types';
import {
  normalizeShaftLengthToMm,
  normalizeShaftPowerToW,
  normalizeShaftSpeedToRpm,
  normalizeShaftStressToMPa,
  normalizeShaftTorqueToNmm,
  UnitConversionError,
} from './units';

const SUPPORTED_GEOMETRIES = new Set(['solid_circular', 'solid-circular', 'solid']);
const SUPPORTED_LOADING = new Set(['static']);

const UNSUPPORTED_FEATURE_TOKENS = new Set([
  'keyway',
  'keyseat',
  'shoulder',
  'fillet',
  'groove',
  'notch',
  'stress_concentration',
  'axial_load',
  'transverse_shear',
]);

const UNSUPPORTED_ANALYSIS_TOKENS = new Set([
  'fatigue',
  'cyclic',
  'variable_loading',
  'shock',
  'impact',
  'deflection',
  'angle_of_twist',
  'critical_speed',
  'rotor_dynamics',
  'buckling',
  'thermal_stress',
  'nonlinear',
  'plastic',
]);

export interface ValidatedShaftStaticInputs {
  mode: ShaftStaticMode;
  diameterMm: number | null;
  torqueNmm: number;
  bendingMomentNmm: number;
  rotationalSpeedRpm: number | null;
  suppliedPowerW: number | null;
  requiredSafetyFactor: number;
  material: MaterialSnapshot;
  warnings: string[];
}

export interface ShaftValidationOutcome {
  ok: boolean;
  status: 'OK' | 'NEEDS_INPUT' | 'UNSUPPORTED' | 'ERROR';
  missingInputs: ShaftValidationIssue[];
  validationErrors: ShaftValidationIssue[];
  unsupportedReasons: string[];
  warnings: string[];
  validated?: ValidatedShaftStaticInputs;
}

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function resolveMaterialSnapshot(
  raw: ShaftStaticInput,
  materialLookup?: MaterialLookupFn
): {
  snapshot?: MaterialSnapshot;
  missing: ShaftValidationIssue[];
  errors: ShaftValidationIssue[];
  warnings: string[];
} {
  const missing: ShaftValidationIssue[] = [];
  const errors: ShaftValidationIssue[] = [];
  const warnings: string[] = [];

  const matId = raw.material?.materialId ?? raw.materialId;
  let matInput: ShaftStaticMaterialInput | undefined = raw.material ? { ...raw.material } : undefined;
  let fromDatabase = false;

  if (matId && !isBlank(matId)) {
    const dbMat = materialLookup ? materialLookup(matId.trim()) : null;
    if (dbMat) {
      fromDatabase = true;
      matInput = {
        ...dbMat,
        ...matInput,
        materialId: dbMat.materialId ?? matId.trim(),
        yieldStrength: matInput?.yieldStrength ?? dbMat.yieldStrength,
        yieldStrengthUnit: matInput?.yieldStrengthUnit ?? dbMat.yieldStrengthUnit,
      };
    } else if (!matInput || isBlank(matInput.yieldStrength)) {
      errors.push({
        code: 'MATERIAL_NOT_FOUND',
        parameter: 'materialId',
        message: `Material '${matId}' was not found in the material catalog and no explicit yield strength was supplied.`,
      });
      return { missing, errors, warnings };
    }
  }

  if (!matInput || isBlank(matInput.yieldStrength)) {
    missing.push({
      code: 'MISSING_YIELD_STRENGTH',
      parameter: 'material.yieldStrength',
      expectedUnit: 'MPa',
      message: 'Material yield strength (Sy) or a valid catalog materialId is required.',
    });
    return { missing, errors, warnings };
  }

  let syMPa: number;
  try {
    const norm = normalizeShaftStressToMPa(
      'material.yieldStrength',
      matInput.yieldStrength!,
      matInput.yieldStrengthUnit
    );
    syMPa = norm.internalValue;
  } catch (err: any) {
    errors.push({
      code: err instanceof UnitConversionError ? err.code : 'INVALID_YIELD_STRENGTH',
      parameter: 'material.yieldStrength',
      expectedUnit: 'MPa',
      message: err?.message || 'Invalid material yield strength.',
    });
    return { missing, errors, warnings };
  }

  if (syMPa <= 0) {
    errors.push({
      code: 'NON_POSITIVE_YIELD_STRENGTH',
      parameter: 'material.yieldStrength',
      expectedUnit: 'MPa',
      message: `Material yield strength must be strictly positive (> 0 MPa). Received ${syMPa} MPa.`,
    });
    return { missing, errors, warnings };
  }

  const quality =
    matInput.dataQualityStatus ??
    (matInput.sourceDocument && matInput.propertyBasis === 'minimum_specified'
      ? 'verified'
      : fromDatabase
      ? 'verified'
      : 'unverified');

  const basis = matInput.propertyBasis ?? (fromDatabase ? 'minimum_specified' : 'user_supplied');

  let provenance: MaterialProvenanceKind;
  if (matInput.provenance) {
    provenance = matInput.provenance;
  } else if (fromDatabase) {
    provenance = quality === 'verified' ? 'DATABASE_VERIFIED' : 'DATABASE_UNVERIFIED';
  } else {
    provenance = quality === 'verified' ? 'USER_PROVIDED_VERIFIED' : 'USER_PROVIDED_UNVERIFIED';
  }

  if (quality === 'unverified') {
    warnings.push(
      'Material yield strength provenance is unverified. Result cannot be marked PASSED as verified engineering evidence.'
    );
  }
  if (basis === 'typical') {
    warnings.push(
      'Material yield strength is marked as a typical value rather than a minimum specified design value.'
    );
  }

  return {
    snapshot: {
      materialId: matInput.materialId ?? matId ?? null,
      name: matInput.name?.trim() || (matId ? `Material ${matId}` : 'User-Specified Material'),
      grade: matInput.grade?.trim() || null,
      condition: matInput.condition?.trim() || null,
      yieldStrengthMPa: syMPa,
      provenance,
      propertyBasis: basis,
      dataQualityStatus: quality,
      sourceOrganization: matInput.sourceOrganization?.trim() || null,
      sourceDocument: matInput.sourceDocument?.trim() || null,
      sourceIdentifier: matInput.sourceIdentifier?.trim() || null,
    },
    missing,
    errors,
    warnings,
  };
}

export function validateShaftStaticInputs(
  raw: ShaftStaticInput,
  materialLookup?: MaterialLookupFn
): ShaftValidationOutcome {
  const missingInputs: ShaftValidationIssue[] = [];
  const validationErrors: ShaftValidationIssue[] = [];
  const unsupportedReasons: string[] = [];
  const warnings: string[] = [];

  const mode: ShaftStaticMode = raw.mode ?? (raw.diameter !== undefined ? 'size_and_verify' : 'size');

  // 1. Unsupported geometry / loading / features checks
  if (raw.geometryType && !SUPPORTED_GEOMETRIES.has(normalizeToken(raw.geometryType))) {
    unsupportedReasons.push(
      `Geometry '${raw.geometryType}' is unsupported. Only solid circular shafts are supported in this solver.`
    );
  }

  if (raw.loadingCondition && !SUPPORTED_LOADING.has(normalizeToken(raw.loadingCondition))) {
    unsupportedReasons.push(
      `Loading condition '${raw.loadingCondition}' is unsupported. Only static torque and resultant bending moment are supported.`
    );
  }

  if (Array.isArray(raw.shaftFeatures)) {
    for (const feat of raw.shaftFeatures) {
      const token = normalizeToken(String(feat));
      if (UNSUPPORTED_FEATURE_TOKENS.has(token)) {
        unsupportedReasons.push(
          `Shaft feature '${feat}' (stress concentration / discontinuity) is outside the nominal static shaft model.`
        );
      }
    }
  }

  if (Array.isArray(raw.requestedAnalyses)) {
    for (const reqAnalysis of raw.requestedAnalyses) {
      const token = normalizeToken(String(reqAnalysis));
      if (UNSUPPORTED_ANALYSIS_TOKENS.has(token)) {
        unsupportedReasons.push(
          `Requested analysis '${reqAnalysis}' is unsupported by the static solid circular shaft model.`
        );
      }
    }
  }

  if (unsupportedReasons.length > 0) {
    return {
      ok: false,
      status: 'UNSUPPORTED',
      missingInputs,
      validationErrors,
      unsupportedReasons,
      warnings,
    };
  }

  // 2. Mandatory parameter presence checks (never silently defaulted)
  if (isBlank(raw.torque)) {
    missingInputs.push({
      code: 'MISSING_TORQUE',
      parameter: 'torque',
      expectedUnit: 'N·m or N·mm',
      message: 'Applied torque is required (0 is allowed when explicitly supplied).',
    });
  }

  if (isBlank(raw.bendingMoment)) {
    missingInputs.push({
      code: 'MISSING_BENDING_MOMENT',
      parameter: 'bendingMoment',
      expectedUnit: 'N·m or N·mm',
      message: 'Resultant bending moment is required (0 is allowed when explicitly supplied).',
    });
  }

  if (isBlank(raw.requiredSafetyFactor)) {
    missingInputs.push({
      code: 'MISSING_SAFETY_FACTOR',
      parameter: 'requiredSafetyFactor',
      expectedUnit: 'ratio',
      message: 'Required factor of safety (n_required) must be explicitly supplied.',
    });
  }

  if ((mode === 'verify' || mode === 'size_and_verify') && isBlank(raw.diameter)) {
    missingInputs.push({
      code: 'MISSING_DIAMETER',
      parameter: 'diameter',
      expectedUnit: 'mm',
      message: 'Selected shaft diameter is required for shaft verification.',
    });
  }

  const matResolution = resolveMaterialSnapshot(raw, materialLookup);
  missingInputs.push(...matResolution.missing);
  validationErrors.push(...matResolution.errors);
  warnings.push(...matResolution.warnings);

  if (missingInputs.length > 0) {
    return {
      ok: false,
      status: 'NEEDS_INPUT',
      missingInputs,
      validationErrors,
      unsupportedReasons,
      warnings,
    };
  }

  if (validationErrors.length > 0 || !matResolution.snapshot) {
    return {
      ok: false,
      status: 'ERROR',
      missingInputs,
      validationErrors,
      unsupportedReasons,
      warnings,
    };
  }

  // 3. Unit normalization & numeric bounds checks
  let torqueNmm = 0;
  let bendingMomentNmm = 0;
  let diameterMm: number | null = null;
  let rotationalSpeedRpm: number | null = null;
  let suppliedPowerW: number | null = null;

  try {
    const tNorm = normalizeShaftTorqueToNmm('torque', raw.torque!, raw.torqueUnit);
    torqueNmm = tNorm.internalValue;
  } catch (err: any) {
    validationErrors.push({
      code: err instanceof UnitConversionError ? err.code : 'INVALID_TORQUE',
      parameter: 'torque',
      expectedUnit: 'N·mm',
      message: err?.message || 'Invalid torque value or unit.',
    });
  }

  try {
    const mNorm = normalizeShaftTorqueToNmm('bendingMoment', raw.bendingMoment!, raw.bendingMomentUnit);
    bendingMomentNmm = mNorm.internalValue;
  } catch (err: any) {
    validationErrors.push({
      code: err instanceof UnitConversionError ? err.code : 'INVALID_BENDING_MOMENT',
      parameter: 'bendingMoment',
      expectedUnit: 'N·mm',
      message: err?.message || 'Invalid bending moment value or unit.',
    });
  }

  if (!isBlank(raw.diameter)) {
    try {
      const dNorm = normalizeShaftLengthToMm('diameter', raw.diameter!, raw.diameterUnit);
      diameterMm = dNorm.internalValue;
    } catch (err: any) {
      validationErrors.push({
        code: err instanceof UnitConversionError ? err.code : 'INVALID_DIAMETER',
        parameter: 'diameter',
        expectedUnit: 'mm',
        message: err?.message || 'Invalid shaft diameter value or unit.',
      });
    }
  }

  if (!isBlank(raw.rotationalSpeed)) {
    try {
      const nNorm = normalizeShaftSpeedToRpm('rotationalSpeed', raw.rotationalSpeed!, raw.rotationalSpeedUnit);
      rotationalSpeedRpm = nNorm.internalValue;
    } catch (err: any) {
      validationErrors.push({
        code: err instanceof UnitConversionError ? err.code : 'INVALID_SPEED',
        parameter: 'rotationalSpeed',
        expectedUnit: 'RPM',
        message: err?.message || 'Invalid rotational speed value or unit.',
      });
    }
  }

  if (!isBlank(raw.power)) {
    try {
      const pNorm = normalizeShaftPowerToW('power', raw.power!, raw.powerUnit);
      suppliedPowerW = pNorm.internalValue;
    } catch (err: any) {
      validationErrors.push({
        code: err instanceof UnitConversionError ? err.code : 'INVALID_POWER',
        parameter: 'power',
        expectedUnit: 'W',
        message: err?.message || 'Invalid power value or unit.',
      });
    }
  }

  const nReq = raw.requiredSafetyFactor!;
  if (typeof nReq !== 'number' || !Number.isFinite(nReq) || nReq <= 0) {
    validationErrors.push({
      code: 'INVALID_SAFETY_FACTOR',
      parameter: 'requiredSafetyFactor',
      message: 'Required factor of safety must be a finite number strictly greater than 0.',
    });
  }

  if (torqueNmm < 0) {
    validationErrors.push({
      code: 'NEGATIVE_TORQUE',
      parameter: 'torque',
      expectedUnit: 'N·mm',
      message: 'Torque magnitude must be non-negative (>= 0).',
    });
  }

  if (bendingMomentNmm < 0) {
    validationErrors.push({
      code: 'NEGATIVE_BENDING_MOMENT',
      parameter: 'bendingMoment',
      expectedUnit: 'N·mm',
      message: 'Resultant bending moment magnitude must be non-negative (>= 0).',
    });
  }

  if (diameterMm !== null && diameterMm <= 0) {
    validationErrors.push({
      code: 'NON_POSITIVE_DIAMETER',
      parameter: 'diameter',
      expectedUnit: 'mm',
      message: `Shaft diameter must be strictly positive (> 0 mm). Received ${diameterMm} mm.`,
    });
  }

  if (rotationalSpeedRpm !== null && rotationalSpeedRpm < 0) {
    validationErrors.push({
      code: 'NEGATIVE_SPEED',
      parameter: 'rotationalSpeed',
      expectedUnit: 'RPM',
      message: 'Rotational speed must be non-negative (>= 0 RPM).',
    });
  }

  if (suppliedPowerW !== null && suppliedPowerW < 0) {
    validationErrors.push({
      code: 'NEGATIVE_POWER',
      parameter: 'power',
      expectedUnit: 'W',
      message: 'Power must be non-negative (>= 0 W).',
    });
  }

  if (validationErrors.length > 0) {
    return {
      ok: false,
      status: 'ERROR',
      missingInputs,
      validationErrors,
      unsupportedReasons,
      warnings,
    };
  }

  return {
    ok: true,
    status: 'OK',
    missingInputs,
    validationErrors,
    unsupportedReasons,
    warnings,
    validated: {
      mode,
      diameterMm,
      torqueNmm,
      bendingMomentNmm,
      rotationalSpeedRpm,
      suppliedPowerW,
      requiredSafetyFactor: nReq,
      material: matResolution.snapshot,
      warnings,
    },
  };
}
