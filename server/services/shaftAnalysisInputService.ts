import type { CompositeShaftAnalysisInputs, YieldCriterion, ShaftBendingLoadCase } from '../../src/engineering/types/engineering.ts';
import { resolveEngineeringMaterial } from './resourceService.js';

export interface ResolvedShaftAnalysisInputs {
  inputs: CompositeShaftAnalysisInputs;
  material: {
    id: string;
    name: string;
    yieldStrength: number;
    tensileStrength: number;
    elasticModulus: number;
    [key: string]: any;
  };
}

/**
 * Resolve the complete, recorded shaft design input set for deterministic analysis.
 * This function deliberately applies no engineering defaults.
 */
export function resolveShaftAnalysisInputs(parameters: Record<string, any> = {}): ResolvedShaftAnalysisInputs {
  const issues: string[] = [];
  const requireNumber = (
    key: string,
    label: string,
    rule: 'positive' | 'nonnegative' | 'temperature'
  ): number | undefined => {
    const value = parameters[key];
    const valid = typeof value === 'number' && Number.isFinite(value) &&
      (rule === 'positive' ? value > 0 : rule === 'nonnegative' ? value >= 0 : value > -273.15);
    if (!valid) {
      issues.push(label);
      return undefined;
    }
    return value;
  };

  const diameterMm = requireNumber('diameter', 'shaft diameter (mm)', 'positive');
  const lengthMm = requireNumber('length', 'bearing span (mm)', 'positive');
  const torqueNm = requireNumber('torque', 'transmitted torque (N·m)', 'nonnegative');
  const radialForceN = requireNumber('force', 'transverse radial force (N)', 'nonnegative');
  const rpm = requireNumber('rpm', 'rotational speed (RPM)', 'positive');
  const targetSafetyFactor = requireNumber('safetyFactor', 'target factor of safety', 'positive');
  if (targetSafetyFactor !== undefined && targetSafetyFactor < 1) {
    issues.push('target factor of safety of at least 1.0');
  }
  const operatingTempC = requireNumber('temperature', 'operating temperature (°C)', 'temperature');
  const deflectionLimitRatio = requireNumber('deflectionLimitRatio', 'deflection limit ratio', 'positive');
  if (torqueNm === 0 && radialForceN === 0) {
    issues.push('at least one nonzero applied load (transmitted torque or transverse force)');
  }

  const bendingLoadCase = parameters.bendingLoadCase as ShaftBendingLoadCase | undefined;
  if (bendingLoadCase !== 'simply_supported_midspan_point') {
    issues.push('explicit supported load case (simply_supported_midspan_point)');
  }
  const criterion = parameters.criterion as YieldCriterion | undefined;
  if (criterion !== 'Von Mises' && criterion !== 'Tresca') {
    issues.push('explicit yield criterion (Von Mises or Tresca)');
  }

  const materialId = parameters.materialId;
  const material = typeof materialId === 'string' && materialId.trim()
    ? resolveEngineeringMaterial(materialId)
    : null;
  if (!material) {
    issues.push('selected material from the engineering materials catalog');
  } else {
    if (material.verificationStatus !== 'verified') {
      issues.push('material record marked verified');
    }
    if (!(material.sourceCitation?.trim() || material.source?.sourceName?.trim())) {
      issues.push('traceable material property source citation');
    }
    if (!Number.isFinite(material.yieldStrength) || material.yieldStrength <= 0) {
      issues.push('valid material yield strength (MPa)');
    }
    if (!Number.isFinite(material.tensileStrength) || material.tensileStrength <= 0) {
      issues.push('valid material tensile strength (MPa)');
    }
    if (!Number.isFinite(material.elasticModulus) || material.elasticModulus <= 0) {
      issues.push('valid material elastic modulus (GPa)');
    }
    if (typeof material.maxOperatingTempC === 'number' && operatingTempC !== undefined && operatingTempC > material.maxOperatingTempC) {
      issues.push(`operating temperature at or below the catalog limit of ${material.maxOperatingTempC}°C`);
    }
  }

  if (issues.length > 0) {
    throw new Error(`Structural shaft analysis blocked. Missing or invalid: ${issues.join('; ')}. No default engineering values were applied.`);
  }

  return {
    material: material!,
    inputs: {
      torqueNm: torqueNm!,
      radialForceN: radialForceN!,
      bendingLoadCase: bendingLoadCase!,
      diameterMm: diameterMm!,
      lengthMm: lengthMm!,
      rpm: rpm!,
      yieldStrengthMPa: material!.yieldStrength,
      tensileStrengthMPa: material!.tensileStrength,
      elasticModulusGPa: material!.elasticModulus,
      targetSafetyFactor: targetSafetyFactor!,
      operatingTempC: operatingTempC!,
      criterion: criterion!,
      deflectionLimitRatio: deflectionLimitRatio!,
    },
  };
}
