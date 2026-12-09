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

  // 1. GEOMETRY: Validate the values actually supplied by the project.
  // The geometry generator has visual defaults; they must never make missing
  // project dimensions appear to be valid engineering inputs.
  const hasLength = typeof params.length === 'number' && Number.isFinite(params.length) && params.length > 0;
  const hasDiameter = typeof params.diameter === 'number' && Number.isFinite(params.diameter) && params.diameter > 0;
  const hasGeometryInputs = hasLength && hasDiameter;
  const slenderness = hasGeometryInputs ? params.length / params.diameter : Number.NaN;
  let geomStatus: 'Passed' | 'Warning' | 'Failed' = 'Passed';
  let geomMsg = `Recorded geometry is valid. Total length = ${params.length} mm, main Ø = ${params.diameter} mm (L/D = ${slenderness.toFixed(1)}).`;
  if (!hasGeometryInputs) {
    geomStatus = 'Failed';
    geomMsg = 'Geometry cannot be verified: explicit finite positive shaft diameter and length are required. Visual geometry defaults are not accepted as project inputs.';
  } else if (Math.abs(geom.totalLength - params.length) > 1e-9 || Math.abs(geom.mainDia - params.diameter) > 1e-9) {
    geomStatus = 'Failed';
    geomMsg = 'The CAD geometry generator would clamp the supplied dimensions. The generated model would not match the recorded shaft dimensions.';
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
    evaluatedValue: hasGeometryInputs ? `L=${params.length}mm, Ø=${params.diameter}mm (L/D=${slenderness.toFixed(1)})` : 'Diameter or length missing/invalid',
    requiredValue: 'Ø > 0, L > 0, 1.5 ≤ L/D ≤ 40',
    message: geomMsg,
    standardReference: 'DIN 743-1 / Shigley §7-1',
    timestamp: now,
  });

  // 2. DIMENSIONS: no CAD artifact, revision, or measured dimensional evidence
  // is passed to this function. A generated parameter layout is not an independent
  // dimensional inspection, so this check must remain unevaluated.
  checks.push({
    id: 'chk-dimensions',
    category: 'DIMENSIONS',
    title: 'CAD Model Dimensional Conformance',
    status: 'Not checked',
    evaluatedValue: 'No CAD model revision or measured feature evidence supplied',
    requiredValue: 'Released CAD model dimensions checked against the approved source specification',
    message: 'Dimensional conformance was not evaluated. The generated shaft proportions are design inputs, not independent evidence that a CAD artifact matches an approved drawing.',
    standardReference: 'Project drawing and CAD revision control',
    timestamp: now,
  });

  // 3. INPUTS: Parameter Completeness
  const hasTorque = typeof params.torque === 'number' && Number.isFinite(params.torque) && params.torque >= 0;
  const hasSpeed = typeof params.rpm === 'number' && Number.isFinite(params.rpm) && params.rpm > 0;
  const hasForce = typeof params.force === 'number' && Number.isFinite(params.force) && params.force >= 0;
  const hasFoS = typeof params.safetyFactor === 'number' && Number.isFinite(params.safetyFactor) && params.safetyFactor >= 1;
  const hasTemperature = typeof params.temperature === 'number' && Number.isFinite(params.temperature) && params.temperature > -273.15;
  const hasCriterion = params.criterion === 'Von Mises' || params.criterion === 'Tresca';
  const hasDeflectionLimit = typeof params.deflectionLimitRatio === 'number' && Number.isFinite(params.deflectionLimitRatio) && params.deflectionLimitRatio > 0;
  const hasLoadCase = params.bendingLoadCase === 'simply_supported_midspan_point';
  const hasAppliedLoad = (hasTorque && params.torque > 0) || (hasForce && params.force > 0);

  let inputStatus: 'Passed' | 'Warning' | 'Failed' | 'Not checked' = 'Not checked';
  let inputMsg = 'Input completeness has not been evaluated.';
  if (!hasTorque || !hasSpeed || !hasForce || !hasFoS || !hasAppliedLoad || !hasLoadCase || !hasTemperature || !hasCriterion || !hasDeflectionLimit) {
    inputStatus = 'Failed';
    inputMsg = 'Missing or invalid essential inputs: provide finite nonnegative torque and transverse force, at least one nonzero applied load, positive RPM, a target safety factor of at least 1.0, a valid operating temperature, an explicit yield criterion, a positive deflection limit ratio, and the supported load case.';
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
  const hasTraceableMaterial = !!material &&
    material.verificationStatus === 'verified' &&
    !!(material.sourceCitation?.trim() || material.source?.sourceName?.trim());
  const hasValidMaterialProperties = !!material &&
    Number.isFinite(material.yieldStrength) && material.yieldStrength > 0 &&
    Number.isFinite(material.tensileStrength) && material.tensileStrength > 0 &&
    Number.isFinite(material.elasticModulus) && material.elasticModulus > 0;
  if (!material) {
    matStatus = 'Failed';
    matMsg = 'No catalog material is assigned to the shaft.';
  } else if (!hasTraceableMaterial) {
    matStatus = 'Failed';
    matMsg = 'Material properties are not verified with a traceable source citation. Unverified material data cannot support a passing engineering verification.';
  } else if (!hasValidMaterialProperties) {
    matStatus = 'Failed';
    matMsg = `Material ${material.name} is missing valid yield strength, tensile strength, or elastic modulus data.`;
  } else if (typeof material.maxOperatingTempC === 'number' && Number.isFinite(params.temperature) && params.temperature > material.maxOperatingTempC) {
    matStatus = 'Failed';
    matMsg = `Operating temperature ${params.temperature}°C exceeds the catalog maximum of ${material.maxOperatingTempC}°C for ${material.name}.`;
  } else if (!Number.isFinite(material.density) || material.density <= 0) {
    matStatus = 'Warning';
    matMsg = 'Material density is not recorded; mass estimates are unavailable.';
  } else if (typeof params.temperature === 'number' && Number.isFinite(params.temperature) && Math.abs(params.temperature - 20) > 1e-6) {
    matStatus = 'Warning';
    matMsg = `Material properties are catalogued at the 20°C baseline; temperature corrections for ${params.temperature}°C have not been evaluated.`;
  } else {
    matMsg = `Verified catalog properties: Sy = ${material.yieldStrength} MPa, Su = ${material.tensileStrength} MPa, E = ${material.elasticModulus} GPa.`;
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
    const selectedEquivalentStress = analysis.equivalentStress ?? analysis.vonMisesStress;
    if (typeof selectedEquivalentStress === 'number' && Number.isFinite(selectedEquivalentStress) && selectedEquivalentStress >= 0) {
      calcStatus = analysis.status === 'fail' ? 'Failed' : analysis.status === 'pass' ? 'Passed' : 'Warning';
      evaluatedStressStr = `σ_eq = ${selectedEquivalentStress.toFixed(1)} MPa`;
      calcMsg = analysis.status === 'warning'
        ? `Solver completed with a warning. Selected-criterion equivalent stress = ${selectedEquivalentStress.toFixed(1)} MPa. Review the analysis caveats before relying on this value.`
        : analysis.status === 'fail'
          ? `Solver completed and reported a structural failure. Selected-criterion equivalent stress = ${selectedEquivalentStress.toFixed(1)} MPa.`
          : `Physics solver completed successfully. Selected-criterion equivalent stress = ${selectedEquivalentStress.toFixed(1)} MPa.`;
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
    if (analysis?.status === 'fail') {
      fosStatus = 'Failed';
      fosMsg = fosVal < 1
        ? `CRITICAL FAILURE: Calculated FoS (${fosVal.toFixed(2)}) is below 1.0 and the specified target (${targetFos.toFixed(2)}). The analysis solver also reports failure.`
        : `The analysis reports failure; the displayed FoS (${fosVal.toFixed(2)}) must not be treated as an accepted result.`;
    } else if (analysis?.status !== 'pass') {
      fosStatus = 'Warning';
      fosMsg = `Displayed FoS = ${fosVal.toFixed(2)} against target ${targetFos.toFixed(2)}, but the analysis status is not a verified pass. This result requires review.`;
    } else if (fosVal >= targetFos) {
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
    } else if (typeof params.temperature === 'number' && Number.isFinite(params.temperature) && Math.abs(params.temperature - 20) > 1e-6) {
      warnStatus = 'Warning';
      warnMsg = `Calculated deflection (${deflVal.toFixed(3)} mm) is below the geometric limit (${maxAllowableDeflection.toFixed(3)} mm), but temperature-dependent elastic modulus correction at ${params.temperature}°C was not evaluated.`;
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
