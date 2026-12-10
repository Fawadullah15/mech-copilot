export type ParameterProvenance =
  | 'USER_PROVIDED'
  | 'IMPORTED'
  | 'CONFIRMED_ASSUMPTION'
  | 'ENGINEERING_CONSTANT'
  | 'MISSING';

export type CalculationMethodKey =
  | 'shaft_structural'
  | 'combined_shaft'
  | 'pure_torsion'
  | 'pure_bending';

export interface MissingParameterDetail {
  parameter: string;
  expectedUnit: string;
  requirement: 'mandatory' | 'conditional';
  reason: string;
}

export interface InvalidParameterDetail {
  parameter: string;
  value: unknown;
  expectedUnit: string;
  reason: string;
}

export interface EngineeringInputValidationResult {
  valid: boolean;
  code: 'OK' | 'INPUT_INCOMPLETE';
  method: CalculationMethodKey;
  missingParameters: MissingParameterDetail[];
  invalidParameters: InvalidParameterDetail[];
  provenance: Record<string, ParameterProvenance>;
  normalizedParameters: Record<string, any>;
}

export class EngineeringInputError extends Error {
  public readonly code = 'INPUT_INCOMPLETE';
  public readonly statusCode = 400;
  public readonly missingParameters: MissingParameterDetail[];
  public readonly invalidParameters: InvalidParameterDetail[];

  constructor(
    message: string,
    missingParameters: MissingParameterDetail[] = [],
    invalidParameters: InvalidParameterDetail[] = []
  ) {
    super(message);
    this.name = 'EngineeringInputError';
    this.missingParameters = missingParameters;
    this.invalidParameters = invalidParameters;
  }

  public toJSON() {
    return {
      error: this.message,
      code: this.code,
      missingParameters: this.missingParameters,
      invalidParameters: this.invalidParameters,
    };
  }
}

interface ParamRule {
  key: string;
  aliases?: string[];
  unit: string;
  requirement: 'mandatory' | 'conditional';
  reason: string;
  kind: 'positive_number' | 'non_negative_number' | 'number' | 'non_empty_string' | 'criterion';
}

const COMMON_MATERIAL_RULE: ParamRule = {
  key: 'materialId',
  unit: 'catalog_id',
  requirement: 'mandatory',
  reason: 'Material yield strength, tensile strength, and elastic modulus are required for stress and deflection evaluation.',
  kind: 'non_empty_string',
};

const METHOD_RULES: Record<CalculationMethodKey, ParamRule[]> = {
  shaft_structural: [
    { key: 'diameter', aliases: ['diameterMm'], unit: 'mm', requirement: 'mandatory', reason: 'Shaft outer diameter governs polar and area moments of inertia (J, I).', kind: 'positive_number' },
    { key: 'length', aliases: ['lengthMm'], unit: 'mm', requirement: 'mandatory', reason: 'Unsupported span length is required for bending moment (M = FL/4) and deflection.', kind: 'positive_number' },
    { key: 'torque', aliases: ['torqueNm'], unit: 'N·m', requirement: 'mandatory', reason: 'Transmitted torque is required for torsional shear stress (0 N·m allowed if explicitly supplied).', kind: 'non_negative_number' },
    { key: 'force', aliases: ['radialForceN'], unit: 'N', requirement: 'mandatory', reason: 'Radial transverse force is required for bending stress (0 N allowed if explicitly supplied).', kind: 'non_negative_number' },
    { key: 'rpm', unit: 'RPM', requirement: 'mandatory', reason: 'Rotational speed is required for transmitted power calculation (0 RPM allowed if static).', kind: 'non_negative_number' },
    { key: 'safetyFactor', aliases: ['targetSafetyFactor'], unit: 'x', requirement: 'mandatory', reason: 'Target factor of safety is required to evaluate design pass/fail status.', kind: 'positive_number' },
    COMMON_MATERIAL_RULE,
  ],
  combined_shaft: [
    { key: 'diameter', aliases: ['diameterMm'], unit: 'mm', requirement: 'mandatory', reason: 'Shaft outer diameter is required for combined stress evaluation.', kind: 'positive_number' },
    { key: 'length', aliases: ['lengthMm'], unit: 'mm', requirement: 'mandatory', reason: 'Span length is required for bending moment and deflection.', kind: 'positive_number' },
    { key: 'torque', aliases: ['torqueNm'], unit: 'N·m', requirement: 'mandatory', reason: 'Transmitted torque is required (0 N·m allowed if explicitly supplied).', kind: 'non_negative_number' },
    { key: 'force', aliases: ['radialForceN'], unit: 'N', requirement: 'mandatory', reason: 'Radial transverse force is required (0 N allowed if explicitly supplied).', kind: 'non_negative_number' },
    { key: 'rpm', unit: 'RPM', requirement: 'mandatory', reason: 'Rotational speed is required for power calculation.', kind: 'non_negative_number' },
    { key: 'safetyFactor', aliases: ['targetSafetyFactor'], unit: 'x', requirement: 'mandatory', reason: 'Target factor of safety is required.', kind: 'positive_number' },
    COMMON_MATERIAL_RULE,
  ],
  pure_torsion: [
    { key: 'diameter', aliases: ['diameterMm'], unit: 'mm', requirement: 'mandatory', reason: 'Shaft diameter is required for polar section modulus.', kind: 'positive_number' },
    { key: 'torque', aliases: ['torqueNm'], unit: 'N·m', requirement: 'mandatory', reason: 'Applied torque is required for torsional shear stress.', kind: 'non_negative_number' },
    { key: 'safetyFactor', aliases: ['targetSafetyFactor'], unit: 'x', requirement: 'mandatory', reason: 'Target factor of safety is required.', kind: 'positive_number' },
    COMMON_MATERIAL_RULE,
  ],
  pure_bending: [
    { key: 'diameter', aliases: ['diameterMm'], unit: 'mm', requirement: 'mandatory', reason: 'Shaft diameter is required for flexural section modulus.', kind: 'positive_number' },
    { key: 'length', aliases: ['lengthMm'], unit: 'mm', requirement: 'mandatory', reason: 'Span length is required for bending moment M = FL/4.', kind: 'positive_number' },
    { key: 'force', aliases: ['radialForceN'], unit: 'N', requirement: 'mandatory', reason: 'Transverse force is required for bending stress.', kind: 'non_negative_number' },
    COMMON_MATERIAL_RULE,
  ],
};

function isMissingValue(val: unknown): boolean {
  return val === undefined || val === null || (typeof val === 'string' && val.trim() === '');
}

function resolveParamValue(params: Record<string, any>, rule: ParamRule): { found: boolean; value: unknown; sourceKey: string } {
  if (!isMissingValue(params[rule.key])) {
    return { found: true, value: params[rule.key], sourceKey: rule.key };
  }
  if (rule.aliases) {
    for (const alias of rule.aliases) {
      if (!isMissingValue(params[alias])) {
        return { found: true, value: params[alias], sourceKey: alias };
      }
    }
  }
  return { found: false, value: undefined, sourceKey: rule.key };
}

/**
 * Validates engineering inputs for a specific calculation method without injecting silent defaults.
 * Distinguishes explicit zero (valid where physically meaningful) from missing values.
 */
export function validateEngineeringInputsForMethod(
  method: CalculationMethodKey,
  rawParams: Record<string, any> = {},
  suppliedProvenance: Record<string, ParameterProvenance> = {}
): EngineeringInputValidationResult {
  const rules = METHOD_RULES[method] || METHOD_RULES.shaft_structural;
  const missingParameters: MissingParameterDetail[] = [];
  const invalidParameters: InvalidParameterDetail[] = [];
  const provenance: Record<string, ParameterProvenance> = { ...suppliedProvenance };
  const normalized: Record<string, any> = { ...rawParams };

  for (const rule of rules) {
    const resolved = resolveParamValue(rawParams, rule);
    if (!resolved.found) {
      provenance[rule.key] = 'MISSING';
      missingParameters.push({
        parameter: rule.key,
        expectedUnit: rule.unit,
        requirement: rule.requirement,
        reason: rule.reason,
      });
      continue;
    }

    if (!provenance[rule.key]) {
      provenance[rule.key] = suppliedProvenance[resolved.sourceKey] || 'USER_PROVIDED';
    }

    const val = resolved.value;
    if (rule.kind === 'non_empty_string') {
      if (typeof val !== 'string' || val.trim().length === 0) {
        invalidParameters.push({
          parameter: rule.key,
          value: val,
          expectedUnit: rule.unit,
          reason: `${rule.key} must be a non-empty string identifier.`,
        });
      } else {
        normalized[rule.key] = val.trim();
      }
      continue;
    }

    if (rule.kind === 'criterion') {
      if (val !== 'Von Mises' && val !== 'Tresca') {
        invalidParameters.push({
          parameter: rule.key,
          value: val,
          expectedUnit: rule.unit,
          reason: `criterion must be 'Von Mises' or 'Tresca'.`,
        });
      }
      continue;
    }

    const num = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(num)) {
      invalidParameters.push({
        parameter: rule.key,
        value: val,
        expectedUnit: rule.unit,
        reason: `${rule.key} must be a finite number in ${rule.unit}.`,
      });
      continue;
    }

    if (rule.kind === 'positive_number' && num <= 0) {
      invalidParameters.push({
        parameter: rule.key,
        value: num,
        expectedUnit: rule.unit,
        reason: `${rule.key} must be strictly greater than 0 ${rule.unit}.`,
      });
      continue;
    }

    if (rule.kind === 'non_negative_number' && num < 0) {
      invalidParameters.push({
        parameter: rule.key,
        value: num,
        expectedUnit: rule.unit,
        reason: `${rule.key} must be >= 0 ${rule.unit}.`,
      });
      continue;
    }

    normalized[rule.key] = num;
  }

  // Validate optional fields if explicitly supplied
  if (!isMissingValue(rawParams.criterion) && rawParams.criterion !== 'Von Mises' && rawParams.criterion !== 'Tresca') {
    invalidParameters.push({
      parameter: 'criterion',
      value: rawParams.criterion,
      expectedUnit: 'enum',
      reason: `criterion must be 'Von Mises' or 'Tresca'.`,
    });
  } else if (!isMissingValue(rawParams.criterion)) {
    provenance.criterion = provenance.criterion || 'USER_PROVIDED';
  }

  if (!isMissingValue(rawParams.deflectionLimitRatio)) {
    const ratio = Number(rawParams.deflectionLimitRatio);
    if (!Number.isFinite(ratio) || ratio <= 0) {
      invalidParameters.push({
        parameter: 'deflectionLimitRatio',
        value: rawParams.deflectionLimitRatio,
        expectedUnit: 'L/delta',
        reason: 'deflectionLimitRatio must be a positive finite number.',
      });
    } else {
      normalized.deflectionLimitRatio = ratio;
      provenance.deflectionLimitRatio = provenance.deflectionLimitRatio || 'USER_PROVIDED';
    }
  }

  if (!isMissingValue(rawParams.temperature)) {
    const temp = Number(rawParams.temperature);
    if (!Number.isFinite(temp)) {
      invalidParameters.push({
        parameter: 'temperature',
        value: rawParams.temperature,
        expectedUnit: '°C',
        reason: 'temperature must be a finite number in °C.',
      });
    } else {
      normalized.temperature = temp;
      provenance.temperature = provenance.temperature || 'USER_PROVIDED';
    }
  }

  const valid = missingParameters.length === 0 && invalidParameters.length === 0;
  return {
    valid,
    code: valid ? 'OK' : 'INPUT_INCOMPLETE',
    method,
    missingParameters,
    invalidParameters,
    provenance,
    normalizedParameters: normalized,
  };
}
