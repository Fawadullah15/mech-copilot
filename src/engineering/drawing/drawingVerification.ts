import type { DesignParameters, Material, AnalysisResult } from '../../types';
import type { VerificationCheck, DesignVerificationReport } from './types';
import { computeShaftGeometryModel } from './drawingGeometry';

export function runDesignVerification(
  params: DesignParameters,
  material: Material | null | undefined,
  analysis: AnalysisResult | null | undefined,
  drawingConfig?: { sheetSize?: string; orientation?: string; isDraft?: boolean }
): DesignVerificationReport {
  const checks: VerificationCheck[] = [];
  const now = new Date().toISOString();
  const geom = computeShaftGeometryModel(params);

  // 1. GEOMETRY: Geometric Validity Check
  const slenderness = geom.totalLength / geom.mainDia;
  let geomStatus: 'Passed' | 'Warning' | 'Failed' = 'Passed';
  let geomMsg = `Geometric envelope is valid. Total length = ${geom.totalLength} mm, main Ø = ${geom.mainDia} mm (L/D = ${slenderness.toFixed(1)}).`;
  if (geom.totalLength <= 0 || geom.mainDia <= 0) {
    geomStatus = 'Failed';
    geomMsg = 'Non-physical geometry: Diameter and length must be strictly positive.';
  } else if (slenderness > 40) {
    geomStatus = 'Warning';
    geomMsg = `High slenderness ratio (L/D = ${slenderness.toFixed(1)} > 40). Shaft stiffness and critical-speed analysis are required; whirling vibration is not calculated here.`;
  } else if (slenderness < 1.5) {
    geomStatus = 'Warning';
    geomMsg = `Low slenderness ratio (L/D = ${slenderness.toFixed(1)} < 1.5). Short stub shaft; shear deformation governs over bending.`;
  }

  checks.push({
    id: 'chk-geometry',
    category: 'GEOMETRY',
    title: 'Geometry Envelope Validity',
    status: geomStatus,
    evaluatedValue: `L=${geom.totalLength}mm, Ø=${geom.mainDia}mm (L/D=${slenderness.toFixed(1)})`,
    requiredValue: 'Ø > 0, L > 0, 1.5 ≤ L/D ≤ 40',
    message: geomMsg,
    standardReference: 'DIN 743-1 / Shigley §7-1',
    timestamp: now,
  });

  // 2. DIMENSIONS: Dimensional Consistency Check
  const reconstructedLen = geom.mainLength + 2 * geom.journalLength;
  const isLenConsistent = Math.abs(reconstructedLen - geom.totalLength) < 0.05;
  const isKeywayFits = geom.keywayLength < geom.mainLength;
  let dimStatus: 'Passed' | 'Warning' | 'Failed' = 'Passed';
  let dimMsg = 'Dimensional chain is fully balanced: Σ(Segment lengths) = Overall length; Keyway fits within main span.';
  if (!isLenConsistent) {
    dimStatus = 'Failed';
    dimMsg = `Dimensional closure error: Sum of journals (${geom.journalLength * 2}mm) + main (${geom.mainLength}mm) != total (${geom.totalLength}mm).`;
  } else if (!isKeywayFits) {
    dimStatus = 'Failed';
    dimMsg = `Keyway interference: Keyway length (${geom.keywayLength}mm) exceeds available main span (${geom.mainLength}mm).`;
  }

  checks.push({
    id: 'chk-dimensions',
    category: 'DIMENSIONS',
    title: 'Dimensional Chain Closure',
    status: dimStatus,
    evaluatedValue: `Closure Δ=${Math.abs(reconstructedLen - geom.totalLength).toFixed(3)}mm, Keyway=${geom.keywayLength}mm`,
    requiredValue: 'Δ = 0.000 mm, Keyway ≤ Main Span',
    message: dimMsg,
    standardReference: 'ISO 2768-1 / ISO 14405-1',
    timestamp: now,
  });

  // 3. INPUTS: Parameter Completeness
  const hasTorque = typeof params.torque === 'number' && Number.isFinite(params.torque) && params.torque >= 0;
  const hasSpeed = typeof params.rpm === 'number' && Number.isFinite(params.rpm) && params.rpm > 0;
  const hasForce = typeof params.force === 'number' && Number.isFinite(params.force) && params.force >= 0;
  const hasFoS = typeof params.safetyFactor === 'number' && Number.isFinite(params.safetyFactor) && params.safetyFactor > 0;
  const hasLoadCase = params.bendingLoadCase === 'simply_supported_midspan_point';
  const hasAppliedLoad = (hasTorque && params.torque > 0) || (hasForce && params.force > 0);

  let inputStatus: 'Passed' | 'Warning' | 'Failed' | 'Not checked' = 'Not checked';
  let inputMsg = 'Input completeness has not been evaluated.';
  if (!hasTorque || !hasSpeed || !hasForce || !hasFoS || !hasAppliedLoad || (params.force > 0 && !hasLoadCase)) {
    inputStatus = 'Failed';
    inputMsg = 'Missing or invalid essential inputs: provide finite nonnegative torque and transverse force, at least one nonzero applied load, positive RPM, a positive target safety factor, and an explicit supported load case when transverse force is nonzero.';
  } else {
    inputStatus = 'Passed';
    inputMsg = 'Required kinematic and boundary parameters are present and within basic numeric bounds.';
  }

  checks.push({
    id: 'chk-inputs',
    category: 'INPUTS',
    title: 'Engineering Input Completeness',
    status: inputStatus,
    evaluatedValue: `T=${params.torque ?? 'N/A'} N·m, n=${params.rpm ?? 'N/A'} rpm, F=${params.force ?? 'N/A'} N`,
    requiredValue: 'T ≥ 0, F ≥ 0, at least one nonzero load, RPM > 0, explicit target FoS > 0, supported load model when bending is present',
    message: inputMsg,
    standardReference: 'VDI 2221 / AGMA 6001-E08',
    timestamp: now,
  });

  // 4. MATERIAL: Material Specification & Mechanical Properties
  let matStatus: 'Passed' | 'Warning' | 'Failed' = 'Passed';
  let matMsg = `Catalog material '${material?.name || 'Unknown'}' properties are available.`;
  if (!material) {
    matStatus = 'Failed';
    matMsg = 'No catalog material is assigned to the shaft.';
  } else if (
    !Number.isFinite(material.yieldStrength) || material.yieldStrength <= 0 ||
    !Number.isFinite(material.tensileStrength) || material.tensileStrength <= 0 ||
    !Number.isFinite(material.elasticModulus) || material.elasticModulus <= 0
  ) {
    matStatus = 'Failed';
    matMsg = `Material ${material.name} is missing valid yield strength, tensile strength, or elastic modulus data.`;
  } else if (!Number.isFinite(material.density) || material.density <= 0) {
    matStatus = 'Warning';
    matMsg = 'Material density is not recorded; mass estimates are unavailable.';
  } else {
    matMsg = `Catalog properties: Sy = ${material.yieldStrength} MPa, Su = ${material.tensileStrength} MPa, E = ${material.elasticModulus} GPa.`;
  }

  checks.push({
    id: 'chk-material',
    category: 'MATERIAL',
    title: 'Material Specification & Properties',
    status: matStatus,
    evaluatedValue: material ? `${material.name} (Sy=${material.yieldStrength} MPa)` : 'Unassigned',
    requiredValue: 'Assigned catalog grade with finite positive Sy, Su and E',
    message: matMsg,
    standardReference: 'ISO 683-1 / ASTM A29',
    timestamp: now,
  });

  // 5. CALCULATIONS: Physics Solver Completion
  let calcStatus: 'Passed' | 'Warning' | 'Failed' | 'Not checked' = 'Not checked';
  let calcMsg = 'Analysis solver has not been executed for current parameters.';
  let evaluatedStressStr = 'Uncomputed';

  if (analysis) {
    if (typeof analysis.vonMisesStress === 'number' && !isNaN(analysis.vonMisesStress)) {
      calcStatus = 'Passed';
      evaluatedStressStr = `σ_vM = ${analysis.vonMisesStress.toFixed(1)} MPa`;
      calcMsg = `Physics solver completed successfully. Peak Von Mises stress = ${analysis.vonMisesStress.toFixed(1)} MPa.`;
    } else {
      calcStatus = 'Failed';
      calcMsg = 'Solver output contains invalid or NaN numerical stress values.';
    }
  }

  checks.push({
    id: 'chk-calculations',
    category: 'CALCULATIONS',
    title: 'Structural Stress Solver Execution',
    status: calcStatus,
    evaluatedValue: evaluatedStressStr,
    requiredValue: 'Numerical solver convergence with finite stress',
    message: calcMsg,
    standardReference: 'Von Mises (Hencky-Huber) / Tresca Yield Criterion',
    timestamp: now,
  });

  // 6. SAFETY_FACTOR: Factor of Safety Compliance
  let fosStatus: 'Passed' | 'Warning' | 'Failed' | 'Not checked' = 'Not checked';
  let fosMsg = 'Safety factor cannot be verified until structural analysis is solved.';
  let evaluatedFosStr = 'Uncomputed';

  const fosVal = analysis?.factorOfSafety ?? (analysis as any)?.safetyFactor;
  const targetFos = params.safetyFactor;
  if (
    analysis &&
    typeof fosVal === 'number' && Number.isFinite(fosVal) &&
    typeof targetFos === 'number' && Number.isFinite(targetFos) && targetFos > 0
  ) {
    evaluatedFosStr = `FoS = ${fosVal.toFixed(2)}`;
    if (fosVal >= targetFos) {
      fosStatus = 'Passed';
      fosMsg = `Calculated FoS (${fosVal.toFixed(2)}) meets the explicitly specified target (${targetFos.toFixed(2)}).`;
    } else if (fosVal >= 1.0) {
      fosStatus = 'Warning';
      fosMsg = `Calculated FoS (${fosVal.toFixed(2)}) is below the specified target (${targetFos.toFixed(2)}).`;
    } else {
      fosStatus = 'Failed';
      fosMsg = `CRITICAL FAILURE: Calculated FoS (${fosVal.toFixed(2)}) is below 1.0 and the specified target (${targetFos.toFixed(2)}).`;
    }
  } else {
    fosMsg = 'FoS compliance was not evaluated because a valid analysis result and explicit positive target factor of safety are both required.';
  }

  checks.push({
    id: 'chk-safety-factor',
    category: 'SAFETY_FACTOR',
    title: 'Factor of Safety Compliance',
    status: fosStatus,
    evaluatedValue: evaluatedFosStr,
    requiredValue: typeof targetFos === 'number' && Number.isFinite(targetFos) && targetFos > 0
      ? `FoS ≥ ${targetFos.toFixed(2)}`
      : 'Explicit positive target factor of safety required',
    message: fosMsg,
    standardReference: 'DIN 743-2 / ASME B106.1M',
    timestamp: now,
  });

  // 7. DRAWING: Technical Drawing Consistency
  let drawStatus: 'Passed' | 'Warning' | 'Failed' | 'Not checked' = 'Not checked';
  let drawMsg = drawingConfig
    ? 'Drawing configuration was supplied, but no generated drawing artifact or dimensional inspection evidence was provided to this verification function.'
    : 'No drawing artifact or drawing inspection evidence was supplied; drawing compliance was not evaluated.';
  if (drawingConfig?.isDraft) {
    drawStatus = 'Warning';
    drawMsg = 'Drawing is marked DRAFT; final drawing compliance has not been evaluated.';
  }

  checks.push({
    id: 'chk-drawing',
    category: 'DRAWING',
    title: 'Drawing Sheet Standard Compliance',
    status: drawStatus,
    evaluatedValue: drawingConfig ? 'Configuration supplied; drawing artifact not inspected' : 'Not supplied',
    requiredValue: 'ISO 5457 / ISO 128 Projection Standard',
    message: drawMsg,
    standardReference: 'ISO 5457 / ISO 128-3',
    timestamp: now,
  });

  // 8. TOLERANCES: Fits, Tolerancing & Surface Finish
  const tolStatus: 'Passed' | 'Warning' | 'Failed' | 'Not checked' = 'Not checked';
  const tolMsg = 'Fit classes, dimensional tolerances, and surface-finish requirements were not supplied as verified project data; no standard fit or finish has been assumed.';

  checks.push({
    id: 'chk-tolerances',
    category: 'TOLERANCES',
    title: 'ISO Fits & Surface Finish Specification',
    status: tolStatus,
    evaluatedValue: 'Not supplied; not evaluated',
    requiredValue: 'ISO 286-2 fits, DIN 6885-1, ISO 1302 finish',
    message: tolMsg,
    standardReference: 'ISO 286-2 / ISO 1302',
    timestamp: now,
  });

  // 9. WARNINGS: Unresolved Engineering Advisories & Deflection Limit
  let warnStatus: 'Passed' | 'Warning' | 'Failed' | 'Not checked' = 'Not checked';
  let warnMsg = 'Deflection compliance was not evaluated because a valid deflection result and explicit positive deflection limit ratio are required.';
  let evaluatedWarnStr = 'Uncomputed';

  const deflVal = analysis?.maxDeflection ?? (analysis as any)?.deflection;
  const limitRatio = params.deflectionLimitRatio;
  if (
    analysis &&
    typeof deflVal === 'number' && Number.isFinite(deflVal) && deflVal >= 0 &&
    typeof limitRatio === 'number' && Number.isFinite(limitRatio) && limitRatio > 0 &&
    typeof params.length === 'number' && Number.isFinite(params.length) && params.length > 0
  ) {
    const maxAllowableDeflection = params.length / limitRatio;
    evaluatedWarnStr = `Deflection = ${deflVal.toFixed(4)} mm; limit = ${maxAllowableDeflection.toFixed(4)} mm (L/${limitRatio})`;
    if (deflVal > maxAllowableDeflection) {
      warnStatus = 'Warning';
      warnMsg = `Shaft deflection (${deflVal.toFixed(3)} mm) exceeds the explicitly specified limit (${maxAllowableDeflection.toFixed(3)} mm).`;
    } else {
      warnStatus = 'Passed';
      warnMsg = `Shaft deflection (${deflVal.toFixed(3)} mm) is within the explicitly specified limit (${maxAllowableDeflection.toFixed(3)} mm).`;
    }
  }

  checks.push({
    id: 'chk-warnings',
    category: 'WARNINGS',
    title: 'Deflection Limit Compliance',
    status: warnStatus,
    evaluatedValue: evaluatedWarnStr,
    requiredValue: typeof limitRatio === 'number' && Number.isFinite(limitRatio) && limitRatio > 0
      ? `Deflection ≤ L/${limitRatio}`
      : 'Explicit positive deflection limit ratio required',
    message: warnMsg,
    standardReference: 'Explicit project deflection ratio; vibration not evaluated',
    timestamp: now,
  });

  // Summary counts
  let passedCount = 0;
  let warningCount = 0;
  let failedCount = 0;
  let notCheckedCount = 0;

  for (const c of checks) {
    if (c.status === 'Passed') passedCount++;
    else if (c.status === 'Warning') warningCount++;
    else if (c.status === 'Failed') failedCount++;
    else if (c.status === 'Not checked') notCheckedCount++;
  }

  let overallStatus: 'Passed' | 'Warning' | 'Failed' | 'Not checked' = 'Passed';
  if (failedCount > 0) overallStatus = 'Failed';
  else if (warningCount > 0) overallStatus = 'Warning';
  else if (notCheckedCount > 0) overallStatus = 'Not checked';

  return {
    overallStatus,
    totalChecks: checks.length,
    passedCount,
    warningCount,
    failedCount,
    notCheckedCount,
    evaluatedAt: now,
    checks,
    disclaimer:
      'Verification evaluation conforms to deterministic ISO/DIN engineering algorithms. Review and final engineering sign-off required by a qualified professional mechanical engineer before production tooling.',
  };
}
