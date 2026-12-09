import type {
  EngineeringWarning,
  OptimizationObjective,
  OptimizationOption,
  ParsedProblemRequirements,
  DesignParameters,
  Material,
  UploadedEngineeringFile,
} from '../types';
import { getMaterialById } from './materials';
import {
  calculateRequiredShaftDiameter,
  calculateFullShaftAnalysis,
  solveMinimumShaftDiameterCombined
} from '../engineering';

// ─── 1. Intelligent Engineering Warnings Engine ─────────────────────
export function evaluateEngineeringWarnings(
  params: DesignParameters,
  material: Material
): EngineeringWarning[] {
  const warnings: EngineeringWarning[] = [];
  const criterion = params.criterion;
  const missingInputs = [
    ['verified catalog material with traceable source citation', !!params.materialId && material.id === params.materialId && material.verificationStatus === 'verified' && !!(material.sourceCitation?.trim() || material.source?.sourceName?.trim()) && material.yieldStrength > 0 && material.tensileStrength > 0 && material.elasticModulus > 0],
    ['positive shaft diameter', Number.isFinite(params.diameter) && params.diameter > 0],
    ['positive shaft span', Number.isFinite(params.length) && params.length > 0],
    ['nonnegative torque', Number.isFinite(params.torque) && params.torque >= 0],
    ['nonnegative radial force', Number.isFinite(params.force) && params.force >= 0],
    ['at least one nonzero applied load', params.torque > 0 || params.force > 0],
    ['positive rotational speed', Number.isFinite(params.rpm) && params.rpm > 0],
    ['target factor of safety of at least 1.0', Number.isFinite(params.safetyFactor) && params.safetyFactor >= 1],
    ['operating temperature', Number.isFinite(params.temperature) && params.temperature > -273.15],
    ['explicit support/load case', params.bendingLoadCase === 'simply_supported_midspan_point'],
    ['explicit yield criterion', criterion === 'Von Mises' || criterion === 'Tresca'],
    ['positive deflection limit ratio', Number.isFinite(params.deflectionLimitRatio) && (params.deflectionLimitRatio ?? 0) > 0],
  ].filter(([_, valid]) => !valid).map(([name]) => name as string);
  if (missingInputs.length) {
    warnings.push({
      id: 'warn-incomplete-engineering-inputs',
      severity: 'critical',
      title: 'Engineering Inputs Incomplete',
      reason: `No engineering calculation was run. Missing or invalid: ${missingInputs.join('; ')}.`,
      affectedParameter: 'Engineering Inputs',
      currentValue: 'Incomplete',
      requiredValue: 'All required inputs explicitly recorded',
      recommendedAction: 'Enter the missing material, geometry, loads, operating conditions, support/load case, yield criterion and deflection limit before reviewing results.',
    });
    return warnings;
  }

  // Keep TypeScript's control-flow analysis aligned with the explicit runtime gate above.
  if (
    params.bendingLoadCase !== 'simply_supported_midspan_point' ||
    (criterion !== 'Von Mises' && criterion !== 'Tresca') ||
    typeof params.deflectionLimitRatio !== 'number' ||
    !Number.isFinite(params.deflectionLimitRatio) ||
    params.deflectionLimitRatio <= 0
  ) {
    return warnings;
  }

  // Minimum diameter check: solves combined bending + torque only for the declared load case.
  const sizingSolution = solveMinimumShaftDiameterCombined({
    torqueNm: params.torque,
    radialForceN: params.force,
    lengthMm: params.length,
    yieldStrengthMPa: material.yieldStrength,
    targetSafetyFactor: params.safetyFactor,
    criterion,
    bendingLoadCase: params.bendingLoadCase,
    elasticModulusGPa: material.elasticModulus,
    deflectionLimitRatio: params.deflectionLimitRatio
  });
  const dMin = sizingSolution.requiredDiameterMm;

  if (params.diameter < dMin) {
    const constraintDesc = sizingSolution.governingConstraint === 'deflection_stiffness'
      ? 'deflection stiffness threshold'
      : sizingSolution.governingConstraint === 'combined_stress'
      ? `combined bending + torsion (${criterion})`
      : 'pure torsional shear';

    warnings.push({
      id: 'warn-diameter-undersized',
      severity: 'critical',
      title: 'Diameter Below Recommended Minimum',
      reason: `At ${params.torque} N·m torque, ${params.force} N radial force, and target FoS ${params.safetyFactor}, theoretical minimum shaft diameter is ${dMin.toFixed(1)} mm (governed by ${constraintDesc}). Current diameter is ${params.diameter} mm.`,
      affectedParameter: 'Diameter',
      currentValue: `${params.diameter} mm`,
      requiredValue: `≥ ${Math.ceil(dMin)} mm`,
      recommendedAction: `Increase shaft diameter to ≥ ${Math.ceil(dMin)} mm to restore structural safety margins.`,
      autoFixValue: { diameter: Math.max(Math.ceil(dMin), params.diameter + 5) },
    });
  }

  // Full composite stress analysis for FoS & deflection checks
  const analysis = calculateFullShaftAnalysis({
    torqueNm: params.torque,
    radialForceN: params.force,
    diameterMm: params.diameter,
    lengthMm: params.length,
    rpm: params.rpm,
    yieldStrengthMPa: material.yieldStrength,
    tensileStrengthMPa: material.tensileStrength,
    elasticModulusGPa: material.elasticModulus,
    targetSafetyFactor: params.safetyFactor,
    operatingTempC: params.temperature,
    bendingLoadCase: params.bendingLoadCase,
    criterion,
    deflectionLimitRatio: params.deflectionLimitRatio
  });

  const estFoS = analysis.combinedStress.result.factorOfSafety;

  if (estFoS < params.safetyFactor) {
    warnings.push({
      id: 'warn-fos-low',
      severity: 'warning',
      title: 'Safety Factor Below Project Target',
      reason: `Calculated safety factor (${estFoS.toFixed(2)} under ${criterion}) is below the required project target of ${params.safetyFactor}.`,
      affectedParameter: 'Safety Factor',
      currentValue: estFoS.toFixed(2),
      requiredValue: params.safetyFactor.toFixed(1),
      recommendedAction: 'Increase diameter or select higher yield strength material (e.g. AISI 4340).',
      autoFixValue: { diameter: Math.round(params.diameter * 1.1) },
    });
  }

  // Deflection check
  if (analysis.deflection.status === 'fail' || analysis.deflection.status === 'warning') {
    const limitDesc = analysis.deflection.result.allowableDeflectionMm?.toFixed(3);
    warnings.push({
      id: 'warn-deflection-high',
      severity: analysis.deflection.status === 'fail' ? 'critical' : 'warning',
      title: 'Midspan Shaft Deflection Exceeds Limit',
      reason: `Centerline deflection (${analysis.deflection.result.maxDeflectionMm.toFixed(3)} mm) exceeds recommended machine design threshold (${limitDesc} mm).`,
      affectedParameter: 'Deflection',
      currentValue: `${analysis.deflection.result.maxDeflectionMm.toFixed(3)} mm`,
      requiredValue: `≤ ${limitDesc} mm`,
      recommendedAction: 'Increase diameter to boost flexural rigidity (I ∝ d⁴) or shorten bearing span.',
      autoFixValue: { diameter: Math.max(params.diameter + 5, 45) },
    });
  }

  // Material-specific temperature limit check
  if (material.maxOperatingTempC != null && params.temperature > material.maxOperatingTempC) {
    warnings.push({
      id: 'warn-temperature-limit-exceeded',
      severity: 'critical',
      title: 'Operating Temperature Exceeds Alloy Limit',
      reason: `Operating temperature (${params.temperature}°C) exceeds the maximum continuous service rating for ${material.name} (${material.maxOperatingTempC}°C). Significant degradation of yield strength and creep risk occur.`,
      affectedParameter: 'Temperature',
      currentValue: `${params.temperature}°C`,
      requiredValue: `≤ ${material.maxOperatingTempC}°C`,
      recommendedAction: `Lower operating temperature or upgrade to a high-temperature alloy with higher service ceiling (e.g. Inconel 718 or AISI 304).`,
      autoFixValue: { temperature: Math.min(60, material.maxOperatingTempC - 10) },
    });
  } else if (params.temperature >= 70) {
    warnings.push({
      id: 'warn-temperature',
      severity: params.temperature > 100 ? 'critical' : 'warning',
      title: 'Operating Temperature May Affect Material Strength',
      reason: `Operating temperature (${params.temperature}°C) causes thermal derating of yield strength by approx ${(params.temperature * 0.08).toFixed(1)}% and increases thermal expansion (ΔL).`,
      affectedParameter: 'Temperature',
      currentValue: `${params.temperature}°C`,
      requiredValue: '< 60°C nominal',
      recommendedAction: 'Verify lubricant viscosity rating, ensure axial expansion float bearing, and consider temperature derated yield limits.',
      autoFixValue: { temperature: 55 },
    });
  }

  // Material fatigue warning for high cycle machinery
  if (params.rpm >= 2000 && material.id === 'aisi-1045') {
    warnings.push({
      id: 'warn-fatigue-material',
      severity: 'warning',
      title: 'Current Material May Reduce Fatigue Life',
      reason: `Operating at ${params.rpm} RPM generates >1.2×10⁸ stress cycles per 1000 operating hours. AISI 1045 has lower endurance limit compared to alloy steels.`,
      affectedParameter: 'Material Selection',
      currentValue: material.name,
      requiredValue: 'Alloy Steel (e.g. AISI 4140 / 4340)',
      recommendedAction: 'Review a verified alloy steel grade against the actual load spectrum, temperature, heat treatment and fatigue data. No automatic material substitution is applied.',
    });
  }

  return warnings;
}

// ─── 2. Multi-Objective Design Optimization Engine ───────────────────
export function generateOptimizationOptions(
  objective: OptimizationObjective,
  currentParams: DesignParameters
): OptimizationOption[] {
  // Static preset configurations are not valid optimization results. Until a
  // deterministic optimizer evaluates the active design and constraints, return
  // no candidate recommendations rather than fabricated diameters/FoS/fatigue life.
  void objective;
  void currentParams;
  return [];

  switch (objective) {
    case 'weight':
      return [
        {
          id: 'opt-weight-1',
          title: 'High-Strength Downsized Shaft',
          tag: 'Best Weight Reduction',
          diameter: 42,
          materialId: 'aisi-4340',
          materialName: 'AISI 4340 Alloy Steel',
          weightKg: 4.12,
          safetyFactor: 2.24,
          costCategory: 'Medium',
          fatigueLifeCycles: '> 10⁷ (Infinite)',
          tradeOffSummary: 'Reduces mass by 14% while exceeding target safety factor through premium alloy strength.',
          isRecommended: true,
        },
        {
          id: 'opt-weight-2',
          title: 'Ultra-Lightweight Titanium Shaft',
          tag: 'Maximum Weight Savings',
          diameter: 44,
          materialId: 'ti-grade-5',
          materialName: 'Titanium Grade 5 (Ti-6Al-4V)',
          weightKg: 2.65,
          safetyFactor: 2.52,
          costCategory: 'Very High',
          fatigueLifeCycles: '> 10⁷ (Infinite)',
          tradeOffSummary: 'Cuts mass by 45%. Exceptional corrosion and fatigue performance at higher raw material cost.',
        },
        {
          id: 'opt-weight-3',
          title: 'Aviation Aluminum Alloy',
          tag: 'Low Inertia Rotor',
          diameter: 48,
          materialId: 'al-7075-t6',
          materialName: 'Aluminum 7075-T6',
          weightKg: 2.48,
          safetyFactor: 2.05,
          costCategory: 'High',
          fatigueLifeCycles: '5.2 × 10⁶ cycles',
          tradeOffSummary: 'Lightest feasible solid configuration. Requires generous keyway fillets to prevent notch sensitivity.',
        },
      ];

    case 'cost':
      return [
        {
          id: 'opt-cost-1',
          title: 'Standard Carbon Steel Economical Sizing',
          tag: 'Lowest Manufacturing Cost',
          diameter: 48,
          materialId: 'aisi-1045',
          materialName: 'AISI 1045 Carbon Steel',
          weightKg: 5.34,
          safetyFactor: 2.15,
          costCategory: 'Low',
          fatigueLifeCycles: '8.4 × 10⁶ cycles',
          tradeOffSummary: 'Readily available standard bar stock. Lowest machining and material raw cost.',
          isRecommended: true,
        },
        {
          id: 'opt-cost-2',
          title: 'Standard AISI 4140 Stock Size',
          tag: 'Balanced Cost & Longevity',
          diameter: 45,
          materialId: 'aisi-4140',
          materialName: 'AISI 4140 Alloy Steel',
          weightKg: 4.82,
          safetyFactor: 2.42,
          costCategory: 'Medium',
          fatigueLifeCycles: '> 10⁷ (Infinite)',
          tradeOffSummary: 'Direct drop-in replacement with standard 6209 bearing catalog availability.',
        },
        {
          id: 'opt-cost-3',
          title: 'Heavy Duty Structural Carbon Steel',
          tag: 'Over-Engineered Budget',
          diameter: 50,
          materialId: 'aisi-1045',
          materialName: 'AISI 1045 Carbon Steel',
          weightKg: 5.82,
          safetyFactor: 2.85,
          costCategory: 'Low',
          fatigueLifeCycles: '> 10⁷ (Infinite)',
          tradeOffSummary: 'Heavier design providing high structural margin at minimum unit material cost.',
        },
      ];

    case 'strength':
    case 'fatigue':
      return [
        {
          id: 'opt-str-1',
          title: 'Max-Torque High-Endurance Configuration',
          tag: 'Maximum Reliability',
          diameter: 48,
          materialId: 'aisi-4340',
          materialName: 'AISI 4340 Alloy Steel',
          weightKg: 5.32,
          safetyFactor: 3.12,
          costCategory: 'Medium',
          fatigueLifeCycles: '> 10⁸ (Infinite)',
          tradeOffSummary: 'Extremely robust against shock loads and torsional vibration overloads.',
          isRecommended: true,
        },
        {
          id: 'opt-str-2',
          title: 'Nickel Superalloy Extreme Duty',
          tag: 'Severe Operating Environment',
          diameter: 45,
          materialId: 'inconel-718',
          materialName: 'Inconel 718 Superalloy',
          weightKg: 5.08,
          safetyFactor: 3.65,
          costCategory: 'Very High',
          fatigueLifeCycles: '> 10⁸ (Infinite)',
          tradeOffSummary: 'Superior high-temperature capability and immune to thermal softening up to 600°C.',
        },
        {
          id: 'opt-str-3',
          title: 'Enlarged Standard 4140 Profile',
          tag: 'Conservative Safety Margin',
          diameter: 50,
          materialId: 'aisi-4140',
          materialName: 'AISI 4140 Alloy Steel',
          weightKg: 5.80,
          safetyFactor: 3.48,
          costCategory: 'Medium',
          fatigueLifeCycles: '> 10⁸ (Infinite)',
          tradeOffSummary: 'High margin of safety using standard workshop tooling and heat treat practices.',
        },
      ];

    case 'balanced':
    default:
      return [
        {
          id: 'opt-bal-1',
          title: 'Recommended Standard Production Shaft',
          tag: 'Optimal All-Round Design',
          diameter: 45,
          materialId: 'aisi-4140',
          materialName: 'AISI 4140 Alloy Steel',
          weightKg: 4.82,
          safetyFactor: 2.42,
          costCategory: 'Medium',
          fatigueLifeCycles: '> 10⁷ (Infinite)',
          tradeOffSummary: 'Proven industry standard geometry. Excellent balance of mass, strength, bearing fit, and unit cost.',
          isRecommended: true,
        },
        {
          id: 'opt-bal-2',
          title: 'Compact High-Strength Profile',
          tag: 'Compact Envelope',
          diameter: 42,
          materialId: 'aisi-4340',
          materialName: 'AISI 4340 Alloy Steel',
          weightKg: 4.12,
          safetyFactor: 2.24,
          costCategory: 'Medium',
          fatigueLifeCycles: '> 10⁷ (Infinite)',
          tradeOffSummary: 'Ideal when radial space inside the gearbox housing is constrained.',
        },
        {
          id: 'opt-bal-3',
          title: 'Heavy Duty Reserve Sizing',
          tag: 'High Shock Tolerance',
          diameter: 48,
          materialId: 'aisi-4140',
          materialName: 'AISI 4140 Alloy Steel',
          weightKg: 5.32,
          safetyFactor: 3.08,
          costCategory: 'Medium',
          fatigueLifeCycles: '> 10⁸ (Infinite)',
          tradeOffSummary: 'Gives 28% extra overload capacity for harsh start-stop cycle applications.',
        },
      ];
  }
}

// ─── 3. Natural Language Engineering Problem Parser ─────────────────
export function parseEngineeringProblem(text: string): ParsedProblemRequirements {
  const lower = text.toLowerCase();

  const torqueMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:nm|n-m|n\s*m|newton[- ]?meters?)/i);
  const torque = torqueMatch ? Number(torqueMatch[1]) : undefined;

  const rpmMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:rpm|rev\/min|revolutions)/i);
  const rpm = rpmMatch ? Number(rpmMatch[1]) : undefined;

  const sfMatch = text.match(/(?:safety factor|fos|sf|factor of safety)(?:\s*(?:of|is|:|=))?\s*(\d+(?:\.\d+)?)/i)
    || text.match(/(\d+(?:\.\d+)?)\s*(?:safety factor|fos|sf)/i);
  const safetyFactor = sfMatch ? Number(sfMatch[1]) : undefined;

  const diaMatch = text.match(/(?:diameter|diam|⌀)(?:\s*(?:of|is|:|=))?\s*(\d+(?:\.\d+)?)\s*(?:mm)?/i)
    || text.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:shaft|diameter)/i);
  const diameter = diaMatch ? Number(diaMatch[1]) : undefined;

  // This field is the modeled bearing support span, not an inferred overall shaft length.
  const spanMatch = text.match(/(?:bearing\s*span|support\s*span|span\s*between\s*supports)(?:\s*(?:of|is|:|=))?\s*(\d+(?:\.\d+)?)\s*mm/i);
  const length = spanMatch ? Number(spanMatch[1]) : undefined;

  let force: number | undefined;
  if (/no\s+(?:radial|transverse|bending)\s+(?:load|force)/i.test(lower)) {
    force = 0;
  } else {
    const forceMatch = text.match(/(?:radial\s+load|radial\s+force|transverse\s+load|transverse\s+force|force)(?:\s*(?:of|is|:|=))?\s*(\d+(?:\.\d+)?)\s*(kn|n)\b/i);
    if (forceMatch) force = Number(forceMatch[1]) * (forceMatch[2].toLowerCase() === 'kn' ? 1000 : 1);
  }

  const tempMatch = text.match(/(?:operating\s*)?temperature(?:\s*(?:of|is|:|=))?\s*(-?\d+(?:\.\d+)?)\s*(?:°?c|celsius)/i);
  const temperature = tempMatch ? Number(tempMatch[1]) : undefined;

  const bendingLoadCase = /simply\s+supported/i.test(lower) &&
    /(mid\s*span|midspan|central\s+point\s+load|center\s+point\s+load)/i.test(lower)
    ? 'simply_supported_midspan_point' as const
    : undefined;

  const criterion = /\btresca\b/i.test(lower)
    ? 'Tresca' as const
    : /von\s*mises/i.test(lower)
      ? 'Von Mises' as const
      : undefined;

  const deflectionMatch = text.match(/(?:deflection\s*(?:limit|ratio)(?:\s*(?:of|is|:|=))?\s*)?L\s*\/\s*(\d+)/i);
  const deflectionLimitRatio = deflectionMatch ? Number(deflectionMatch[1]) : undefined;

  let material: string | undefined;
  if (lower.includes('4140')) material = 'AISI 4140 Steel';
  else if (lower.includes('4340')) material = 'AISI 4340 Steel';
  else if (lower.includes('1045')) material = 'AISI 1045 Steel';
  else if (lower.includes('6061')) material = 'Aluminum 6061-T6';
  else if (lower.includes('titanium') || lower.includes('ti-6al')) material = 'Titanium Grade 5';
  else if (lower.includes('304') || lower.includes('stainless')) material = 'Stainless Steel 304';

  const ready =
    torque !== undefined && Number.isFinite(torque) && torque >= 0 &&
    rpm !== undefined && Number.isFinite(rpm) && rpm > 0 &&
    safetyFactor !== undefined && Number.isFinite(safetyFactor) && safetyFactor >= 1 &&
    material !== undefined &&
    force !== undefined && Number.isFinite(force) && force >= 0 &&
    (torque > 0 || force > 0) &&
    length !== undefined && Number.isFinite(length) && length > 0 &&
    temperature !== undefined && Number.isFinite(temperature) && temperature > -273.15 &&
    bendingLoadCase !== undefined &&
    criterion !== undefined &&
    deflectionLimitRatio !== undefined && Number.isFinite(deflectionLimitRatio) && deflectionLimitRatio > 0 &&
    (diameter === undefined || (Number.isFinite(diameter) && diameter > 0));

  return {
    rawText: text,
    torque,
    rpm,
    safetyFactor,
    diameter,
    length,
    material,
    force,
    temperature,
    bendingLoadCase,
    criterion,
    deflectionLimitRatio,
    ready,
  };
}

// ─── 4. Mock File Upload Presets (Clean Workspace) ──────────────────
export const mockUploadedFiles: UploadedEngineeringFile[] = [];
