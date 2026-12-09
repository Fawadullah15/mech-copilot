import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getDb, resetDatabase } from '../db/client.js';
import { createProject } from '../services/projectService.js';
import { reportService } from '../services/reportService.ts';
import { analysisService } from '../services/analysisService.js';
import { resolveShaftAnalysisInputs } from '../services/shaftAnalysisInputService.js';
import { geminiFunctionDeclarations } from '../tools/engineeringTools.ts';
import { executeEngineeringTool } from '../tools/engineeringTools.ts';
import { EngineeringAgent } from '../services/engineeringAgent.ts';
import { processOfflineChat } from '../services/providers/offlineProvider.ts';
import { computeAnalysis, generateFatigueCurve } from '../../src/data/analysisResults.ts';
import { calculateFullShaftAnalysis } from '../../src/engineering/index.ts';
import { calculateMarinFactors, getMaterialFatigueData } from '../../src/engineering/fatigue/index.ts';
import { getMaterialById } from '../../src/data/materials.ts';

describe('Task 4: Engineering Accuracy, Units, Fallbacks & Marin Fatigue', () => {
  beforeEach(() => {
    resetDatabase();
  });

  it('blocks structural analysis when both transmitted torque and transverse force are zero', () => {
    assert.throws(() => resolveShaftAnalysisInputs({
      materialId: 'aisi-4140',
      diameter: 45,
      length: 320,
      torque: 0,
      force: 0,
      rpm: 1450,
      safetyFactor: 2,
      temperature: 20,
      bendingLoadCase: 'simply_supported_midspan_point',
      criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    }), /at least one nonzero applied load/i);
  });

  it('publishes the explicit beam, material and acceptance inputs required by deterministic tool schemas', () => {
    const declarations = new Map(geminiFunctionDeclarations.map((item: any) => [item.name, item.parameters]));
    const bending: any = declarations.get('calculate_bending_stress');
    const combined: any = declarations.get('calculate_combined_stress');
    const fos: any = declarations.get('calculate_factor_of_safety');
    const deflection: any = declarations.get('calculate_deflection');
    const requiredDiameter: any = declarations.get('calculate_required_diameter');
    const requiredShaftDiameter: any = declarations.get('calculate_required_shaft_diameter');
    const fullShaft: any = declarations.get('run_full_shaft_analysis');
    assert.ok(bending.required.includes('loadCase'));
    assert.ok(combined.required.includes('bendingLoadCase'));
    assert.ok(combined.required.includes('criterion'));
    assert.ok(fos.required.includes('targetSafetyFactor'));
    assert.ok(fos.required.includes('yieldStrengthMPa'));
    assert.ok(fullShaft.required.includes('yieldStrengthMPa'));
    assert.ok(deflection.required.includes('elasticModulusGPa'));
    assert.ok(deflection.required.includes('deflectionLimitRatio'));
    assert.ok(deflection.required.includes('loadCase'));
    assert.ok(!requiredDiameter.required.includes('yieldStrengthMPa'));
    assert.ok(!requiredShaftDiameter.required.includes('yieldStrengthMPa'));
    assert.ok(requiredShaftDiameter.properties.elasticModulusGPa);
    assert.ok(requiredDiameter.properties.yieldStrengthMPa);
    assert.ok(requiredDiameter.properties.elasticModulusGPa);
    assert.ok(requiredDiameter.properties.bendingMomentNm);
    assert.ok(requiredDiameter.properties.allowableShearStressMPa);
  });

  it('binds full shaft analysis to saved project inputs and rejects model-supplied overrides', () => {
    const parameters = {
      materialId: 'aisi-4140',
      diameter: 50,
      length: 320,
      torque: 500,
      force: 2500,
      rpm: 1450,
      safetyFactor: 2,
      temperature: 20,
      bendingLoadCase: 'simply_supported_midspan_point',
      criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    };
    const project = createProject({ name: 'Saved Input Solver Gate', parameters });
    const args = {
      torqueNm: 500, radialForceN: 2500, diameterMm: 50, lengthMm: 320,
      rpm: 1450, yieldStrengthMPa: 655, tensileStrengthMPa: 1020,
      elasticModulusGPa: 205, targetSafetyFactor: 2, operatingTempC: 20,
      bendingLoadCase: 'simply_supported_midspan_point',
      criterion: 'Von Mises', deflectionLimitRatio: 1000,
    };

    const result = JSON.parse(executeEngineeringTool(
      'run_full_shaft_analysis', JSON.stringify(args), { projectId: project.id }
    ));
    assert.strictEqual(result.success, true, result.error);
    assert.strictEqual(result.projectId, project.id);
    assert.strictEqual(result.persistenceStatus, 'saved_project_context');
    assert.strictEqual(result.overallStatus, 'REVIEW_REQUIRED');

    const conflict = JSON.parse(executeEngineeringTool(
      'run_full_shaft_analysis', JSON.stringify({ ...args, torqueNm: 900 }), { projectId: project.id }
    ));
    assert.strictEqual(conflict.success, false);
    assert.match(conflict.error, /does not match saved project input torque/i);

    const unbound = JSON.parse(executeEngineeringTool('run_full_shaft_analysis', JSON.stringify(args)));
    assert.strictEqual(unbound.success, false);
    assert.match(unbound.error, /saved project or an explicit one-run parameter context/i);
  });

  it('marks generated shaft geometry as preview-only and refuses dimensions that the preview clamps', () => {
    const preview = JSON.parse(executeEngineeringTool('create_shaft_geometry', JSON.stringify({
      diameterMm: 45, lengthMm: 320,
    })));
    assert.strictEqual(preview.success, true);
    assert.strictEqual(preview.geometryPurpose, 'VISUAL_PREVIEW_ONLY');
    assert.strictEqual(preview.meshStatus, 'NOT_GENERATED');
    assert.strictEqual(preview.dimensions.previewFeaturesAreEngineeringInputs, false);
    assert.ok(Number.isFinite(preview.plainCylinderVolumeMm3));
    assert.strictEqual(preview.plainCylinderMassEstimateKg, null);

    const clamped = JSON.parse(executeEngineeringTool('create_shaft_geometry', JSON.stringify({
      diameterMm: 8, lengthMm: 40,
    })));
    assert.strictEqual(clamped.success, false);
    assert.strictEqual(clamped.status, 'INPUT_OUT_OF_PREVIEW_RANGE');
  });

  it('reports a saved JSON preview specification without claiming a valid mesh', () => {
    const project = createProject({
      name: 'Preview Spec Status Test',
      parameters: { diameter: 45, length: 320 },
    });
    const regenerated = JSON.parse(executeEngineeringTool('regenerate_model', JSON.stringify({
      projectId: project.id, diameterMm: 45, lengthMm: 320,
    })));
    assert.strictEqual(regenerated.success, true);
    assert.strictEqual(regenerated.persistenceStatus, 'JSON_GEOMETRY_SPEC_SAVED');

    const status = JSON.parse(executeEngineeringTool('get_model_status', JSON.stringify({
      projectId: project.id,
    })));
    assert.strictEqual(status.status, 'PREVIEW_SPEC_SAVED');
    assert.strictEqual(status.geometryPurpose, 'VISUAL_PREVIEW_ONLY');
    assert.strictEqual(status.geometryEnvelopeValid, true);
    assert.strictEqual(status.meshStatus, 'NOT_GENERATED');
    assert.strictEqual(status.meshValidationPerformed, false);
  });

  it('does not claim mesh generation or mesh validation from a tessellation specification', () => {
    const result = JSON.parse(executeEngineeringTool('regenerate_model', JSON.stringify({
      diameterMm: 45, lengthMm: 320,
    })));
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.status, 'PREVIEW_SPEC_GENERATED');
    assert.strictEqual(result.meshStatus, 'NOT_GENERATED');
    assert.strictEqual(result.meshValidationStatus, 'NOT_PERFORMED');
    assert.strictEqual(result.persistenceStatus, 'NOT_SAVED_NO_PROJECT');
    assert.ok(result.notEvaluatedChecks.includes('Mesh topology and watertightness'));
  });

  it('does not allow caller-supplied results to bypass deterministic structural shaft validation', () => {
    const project = createProject({
      name: 'Caller Supplied Structural Result Must Block',
      parameters: { materialId: 'aisi-4140', diameter: 45, length: 320 },
    });

    assert.throws(
      () => analysisService.executeAndSaveAnalysis({
        projectId: project.id,
        customResults: { status: 'pass', metrics: [] },
      }),
      /must be produced by the deterministic solver.*cannot bypass engineering input validation/i
    );
    assert.strictEqual(analysisService.getAnalysisRunsByProject(project.id).length, 0);
  });

  it('rejects non-finite values in server-side engineering calculation schemas', () => {
    const cases = [
      ['calculate_power', '{"torqueNm":1e309,"rpm":1450}'],
      ['calculate_bending_stress', '{"radialForceN":1e309,"lengthMm":320,"diameterMm":45,"loadCase":"simply_supported_midspan_point"}'],
      ['calculate_factor_of_safety', '{"equivalentStressMPa":1e309,"yieldStrengthMPa":655,"targetSafetyFactor":2}'],
      ['calculate_deflection', '{"radialForceN":2500,"lengthMm":320,"diameterMm":45,"elasticModulusGPa":1e309,"deflectionLimitRatio":1000,"loadCase":"simply_supported_midspan_point"}'],
    ] as const;
    for (const [toolName, rawArgs] of cases) {
      const result = JSON.parse(executeEngineeringTool(toolName, rawArgs));
      assert.ok(result.error, `${toolName} must reject non-finite numeric inputs`);
    }
  });

  it('blocks overflowed results from extreme but finite engineering inputs', () => {
    const cases = [
      ['calculate_power', '{"torqueNm":1e308,"rpm":1e308}'],
      ['calculate_transmitted_power', '{"torqueNm":1e308,"rpm":1e308}'],
      ['calculate_torsional_stress', '{"torqueNm":500,"diameterMm":1e-100}'],
      ['calculate_bending_stress', '{"radialForceN":1e308,"lengthMm":1e308,"diameterMm":45,"loadCase":"simply_supported_midspan_point"}'],
      ['calculate_combined_stress', '{"torqueNm":1e308,"radialForceN":0,"lengthMm":320,"diameterMm":1e-100,"bendingLoadCase":"simply_supported_midspan_point","criterion":"Von Mises"}'],
      ['calculate_deflection', '{"radialForceN":2500,"lengthMm":320,"diameterMm":45,"elasticModulusGPa":1e308,"deflectionLimitRatio":1000,"loadCase":"simply_supported_midspan_point"}'],
      ['calculate_shaft_deflection', '{"radialForceN":2500,"lengthMm":320,"diameterMm":45,"elasticModulusGPa":1e308,"deflectionLimitRatio":1000,"loadModel":"simply_supported_midspan_point"}'],
    ] as const;
    for (const [toolName, rawArgs] of cases) {
      const result = JSON.parse(executeEngineeringTool(toolName, rawArgs));
      assert.strictEqual(result.success, false, `${toolName} must not return an overflowed numeric result`);
      assert.match(result.error || '', /non-finite result/i);
    }
  });

  it('blocks failure-criteria evaluation when no applied stress source is supplied', () => {
    const raw = executeEngineeringTool('calculate_failure_criteria', JSON.stringify({
      yieldStrengthMPa: 655,
      targetSafetyFactor: 2,
    }));
    const result = JSON.parse(raw);
    assert.strictEqual(result.success, false);
    assert.match(result.error, /at least one finite, nonzero verified bending or torsional stress/i);
  });

  it('requires target FoS and rejects conflicting direct and load-derived stresses', () => {
    const missingTarget = executeEngineeringTool('calculate_failure_criteria', JSON.stringify({
      torqueNm: 500,
      diameterMm: 45,
      yieldStrengthMPa: 655,
    }));
    assert.ok(JSON.parse(missingTarget).error);

    const conflicting = executeEngineeringTool('calculate_failure_criteria', JSON.stringify({
      shearStressMPa: 20,
      torqueNm: 500,
      diameterMm: 45,
      yieldStrengthMPa: 655,
      targetSafetyFactor: 2,
    }));
    const conflictResult = JSON.parse(conflicting);
    assert.strictEqual(conflictResult.success, false);
    assert.match(conflictResult.error, /choose either a directly verified shearStressMPa/i);
  });

  it('calculates torsion-only failure criteria from explicit torque, diameter, strength and target', () => {
    const raw = executeEngineeringTool('calculate_failure_criteria', JSON.stringify({
      torqueNm: 500,
      diameterMm: 45,
      yieldStrengthMPa: 655,
      targetSafetyFactor: 2,
    }));
    const result = JSON.parse(raw);
    assert.strictEqual(result.success, true);
    assert.ok(Number.isFinite(result.governingFoS));
    assert.ok(Math.abs(result.shearStressMPa - 27.94) < 0.02);
    assert.strictEqual(result.targetSafetyFactor, 2);
  });

  it('accepts physically valid subzero operating temperatures above absolute zero', () => {
    const project = createProject({
      name: 'Subzero Operating Temperature Validation',
      parameters: {
        materialId: 'aisi-4140',
        diameter: 45,
        length: 320,
        torque: 500,
        force: 2500,
        rpm: 1450,
        safetyFactor: 2,
        temperature: -20,
        bendingLoadCase: 'simply_supported_midspan_point',
        criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });
    const raw = executeEngineeringTool('validate_design', JSON.stringify({ projectId: project.id }));
    const result = JSON.parse(raw);
    assert.strictEqual(result.success, true, result.error || 'A temperature of -20 °C is above absolute zero and should pass input validation.');
  });

  it('uses elasticModulus in GPa without 1000x division in reportService and run_design_verification', () => {
    const project = createProject({
      name: 'Modulus Consistency Shaft',
      parameters: {
        materialId: 'aisi-4140',
        diameter: 45,
        length: 320,
        torque: 500,
        force: 2500,
        rpm: 1450,
        safetyFactor: 2.0,
        temperature: 60,
        bendingLoadCase: 'simply_supported_midspan_point',
        criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });

    const mat = getMaterialById('aisi-4140')!;
    const expected = calculateFullShaftAnalysis({
      torqueNm: 500,
      radialForceN: 2500,
      diameterMm: 45,
      lengthMm: 320,
      rpm: 1450,
      yieldStrengthMPa: mat.yieldStrength,
      tensileStrengthMPa: mat.tensileStrength,
      elasticModulusGPa: mat.elasticModulus, // 205 GPa
      targetSafetyFactor: 2.0,
      operatingTempC: 60,
      bendingLoadCase: 'simply_supported_midspan_point',
      criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    });

    const report = reportService.compileProjectReport(project.id);
    assert.strictEqual(report.material.elasticModulusGPa, 205);
    assert.strictEqual(report.material.verificationStatus, 'verified');
    assert.ok(report.material.sourceCitation);
    assert.ok(report.material.standard !== 'Catalog standard not recorded');

    assert.ok(
      Math.abs(report.calculations.maxDeflectionMm - expected.deflection.result.maxDeflectionMm) < 1e-6,
      `Report deflection ${report.calculations.maxDeflectionMm} must equal direct engine ${expected.deflection.result.maxDeflectionMm}`
    );
    assert.ok(report.calculations.maxDeflectionMm < 0.05, 'Deflection must not be inflated 1000x');

    const verRaw = executeEngineeringTool('run_design_verification', JSON.stringify({ projectId: project.id }));
    const ver = JSON.parse(verRaw);
    assert.strictEqual(ver.success, true);
    assert.strictEqual(ver.overallStatus, 'Warning', 'The temperature property basis remains a warning even when drawing and tolerance checks are not checked');
    assert.ok(ver.warningCount >= 1);
    const deflectionCheck = ver.checks.find((check: any) => check.name === 'Deflection Limit Compliance');
    assert.strictEqual(deflectionCheck?.status, 'Passed', 'The explicit deflection check must pass for the supplied shaft');
    assert.ok(ver.checks.some((check: any) => check.name === 'Drawing Sheet Standard Compliance' && check.status === 'Not checked'));
    assert.ok(ver.checks.some((check: any) => check.name === 'ISO Fits & Surface Finish Specification' && check.status === 'Not checked'));
  });

  it('verifies the selected Tresca equivalent stress rather than relabeling it as Von Mises', () => {
    const project = createProject({
      name: 'Tresca Criterion Report Verification',
      parameters: {
        materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
        rpm: 1450, safetyFactor: 2, temperature: 20,
        bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Tresca',
        deflectionLimitRatio: 1000,
      },
    });
    const report = reportService.compileProjectReport(project.id);
    const mat = getMaterialById('aisi-4140')!;
    const expected = calculateFullShaftAnalysis({
      torqueNm: 500, radialForceN: 2500, diameterMm: 45, lengthMm: 320,
      rpm: 1450, yieldStrengthMPa: mat.yieldStrength, tensileStrengthMPa: mat.tensileStrength,
      elasticModulusGPa: mat.elasticModulus, targetSafetyFactor: 2, operatingTempC: 20,
      bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Tresca',
      deflectionLimitRatio: 1000,
    });
    const check = report.verification.checks.find((item) => item.name === 'Structural Stress Solver Execution')!;
    const sigmaB = expected.bending.result.bendingStressMPa;
    const tau = expected.torsion.result.shearStressMPa;
    const expectedTresca = Math.sqrt(sigmaB ** 2 + 4 * tau ** 2);
    const expectedVonMises = Math.sqrt(sigmaB ** 2 + 3 * tau ** 2);
    assert.ok(Math.abs(report.calculations.equivalentStressMPa - expectedTresca) < 1e-9);
    assert.ok(Math.abs(Number(check.evaluatedValue.match(/[0-9.]+/)?.[0]) - expectedTresca) < 0.1);
    assert.notStrictEqual(expectedTresca, expectedVonMises);
  });

  it('keeps generated CAD preview features out of verified manufacturing dimensions in reports', () => {
    const project = createProject({
      name: 'Preview Geometry Must Not Become Manufacturing Specification',
      parameters: {
        materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
        rpm: 1450, safetyFactor: 2, temperature: 20,
        bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });
    getDb().prepare('DELETE FROM design_versions WHERE projectId = ?').run(project.id);
    const report = reportService.compileProjectReport(project.id);
    assert.strictEqual(report.geometry.journalDiameterMm, null);
    assert.strictEqual(report.geometry.journalLengthMm, null);
    assert.strictEqual(report.geometry.shoulderRadiusMm, null);
    assert.strictEqual(report.geometry.sectionCount, null);
    assert.strictEqual(report.revision, 'UNVERSIONED');
    assert.match(report.geometry.keywayDimensions || '', /not specified/i);
    assert.match(report.drawing.sheetSize, /draft layout/i);
    assert.match(report.drawing.projection, /preview setting/i);
    assert.notStrictEqual(report.verification.overallStatus, 'Passed', 'Unevaluated drawing/tolerance checks must not become an overall pass');
  });

  it('reportService refuses to create a sample report for an incomplete project', () => {
    const project = createProject({
      name: 'Incomplete Report Must Block',
      parameters: { materialId: 'aisi-4140', diameter: 45, length: 320 },
    });
    assert.throws(
      () => reportService.compileProjectReport(project.id),
      /Structural shaft analysis blocked.*transmitted torque.*transverse radial force.*rotational speed.*target factor of safety.*operating temperature.*deflection limit ratio.*supported load case/i
    );
  });

  it('analysisService refuses to run structural analysis with incomplete project inputs', () => {
    const project = createProject({
      name: 'Incomplete Structural Analysis Must Block',
      parameters: { materialId: 'aisi-4140', diameter: 45, length: 320 },
    });

    assert.throws(
      () => analysisService.executeAndSaveAnalysis({ projectId: project.id }),
      /Structural shaft analysis was not run.*torque.*radial force.*rotational speed.*factor of safety.*operating temperature.*deflection limit ratio.*supported load case/i
    );
    assert.strictEqual(analysisService.getAnalysisRunsByProject(project.id).length, 0);
  });

  it('validate_design_results refuses to fabricate default stress/deflection when inputs are missing', () => {
    const project = createProject({
      name: 'Missing Results Validation Guard',
      parameters: { materialId: 'aisi-4140', diameter: 45, length: 320 },
    });

    const resRaw = executeEngineeringTool('validate_design_results', JSON.stringify({ projectId: project.id }));
    const res = JSON.parse(resRaw);
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.overallStatus, 'UNAVAILABLE');
    assert.ok(res.missingInputs.includes('analysisRunId from the deterministic shaft solver'));
  });

  it('keeps final result validation in review when solver warns or material temperature differs from baseline', () => {
    const project = createProject({
      name: 'Temperature Basis Validation',
      parameters: {
        materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
        rpm: 1450, safetyFactor: 2, temperature: 60,
        bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });
    const savedRun = analysisService.executeAndSaveAnalysis({ projectId: project.id });
    const result = JSON.parse(executeEngineeringTool('validate_design_results', JSON.stringify({
      projectId: project.id,
      analysisRunId: savedRun.id,
    })));
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.overallStatus, 'REVIEW_REQUIRED');
    assert.strictEqual(result.checks.solverStatus.status, 'WARNING');
    assert.strictEqual(result.checks.temperaturePropertyBasis.status, 'WARNING');
  });

  it('allows a static result pass only when solver status and 20°C material baseline both pass', () => {
    const project = createProject({
      name: 'Baseline Static Validation',
      parameters: {
        materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
        rpm: 1450, safetyFactor: 2, temperature: 20,
        bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });
    const savedRun = analysisService.executeAndSaveAnalysis({ projectId: project.id });
    const result = JSON.parse(executeEngineeringTool('validate_design_results', JSON.stringify({
      projectId: project.id,
      analysisRunId: savedRun.id,
    })));
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.overallStatus, 'REVIEW_REQUIRED');
    assert.strictEqual(result.staticChecksStatus, 'PASS');
  });

  it('calculate_required_shaft_diameter combined sizing requires yieldStrengthMPa or project material', () => {
    const resRaw = executeEngineeringTool(
      'calculate_required_shaft_diameter',
      JSON.stringify({ torqueNm: 500, radialForceN: 2500, lengthMm: 320, bendingLoadCase: 'simply_supported_midspan_point', safetyFactor: 2.0, criterion: 'Von Mises' })
    );
    const res = JSON.parse(resRaw);
    assert.strictEqual(res.success, false);
    assert.match(res.error, /yieldStrengthMPa/i);
  });

  it('requires an explicit project selection instead of silently validating the most recent project', () => {
    createProject({
      name: 'Do Not Implicitly Select This Project',
      parameters: {
        materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
        rpm: 1450, safetyFactor: 2, temperature: 20,
        bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises', deflectionLimitRatio: 1000,
      },
    });
    const result = JSON.parse(executeEngineeringTool('validate_design', JSON.stringify({})));
    assert.strictEqual(result.success, false);
    assert.match(result.error, /explicit projectId or active project context/i);
  });

  it('does not mark minimum-diameter sizing as a design approval or a final PASS', () => {
    const result = JSON.parse(executeEngineeringTool('calculate_required_shaft_diameter', JSON.stringify({
      torqueNm: 500, radialForceN: 2500, lengthMm: 320,
      bendingLoadCase: 'simply_supported_midspan_point',
      yieldStrengthMPa: 655, safetyFactor: 2, criterion: 'Von Mises',
    })));
    assert.strictEqual(result.calculationStatus, 'CALCULATED');
    assert.strictEqual(result.overallStatus, 'REVIEW_REQUIRED');
    assert.ok(Array.isArray(result.notEvaluatedChecks));
    assert.ok(result.notEvaluatedChecks.some((item: string) => /fatigue/i.test(item)));
  });

  it('ignores caller-supplied stress, FoS and deflection values and validates the immutable solver snapshot', () => {
    const project = createProject({
      name: 'Caller Supplied Result Must Be Ignored',
      parameters: {
        materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
        rpm: 1450, safetyFactor: 2, temperature: 20,
        bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });
    const savedRun = analysisService.executeAndSaveAnalysis({ projectId: project.id });
    const expectedFoS = savedRun.resultsSnapshot.combinedStress.result.factorOfSafety;
    const result = JSON.parse(executeEngineeringTool('validate_design_results', JSON.stringify({
      projectId: project.id,
      analysisRunId: savedRun.id,
      equivalentStressMPa: 1,
      yieldStrengthMPa: 1e9,
      maxDeflectionMm: 0,
      lengthMm: 1,
      safetyFactor: 99,
      targetSafetyFactor: 1,
      deflectionLimitRatio: 1e9,
      analysisStatus: 'pass',
    })));
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.analysisRunId, savedRun.id);
    assert.ok(Math.abs(result.checks.safetyFactorCompliance.achievedFoS - expectedFoS) < 0.01);
    assert.notStrictEqual(result.checks.safetyFactorCompliance.achievedFoS, 99);
  });

  it('rejects a saved analysis run after its project inputs have changed', () => {
    const project = createProject({
      name: 'Stale Analysis Run Must Be Rejected',
      parameters: {
        materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
        rpm: 1450, safetyFactor: 2, temperature: 20,
        bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });
    const savedRun = analysisService.executeAndSaveAnalysis({ projectId: project.id });
    const updated = executeEngineeringTool('set_shaft_length', JSON.stringify({
      projectId: project.id, lengthMm: 321,
    }));
    assert.strictEqual(JSON.parse(updated).success, true);
    const result = JSON.parse(executeEngineeringTool('validate_design_results', JSON.stringify({
      projectId: project.id, analysisRunId: savedRun.id,
    })));
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.overallStatus, 'UNAVAILABLE');
    assert.ok(result.missingInputs.some((item: string) => /current analysis run/i.test(item)));
  });

  it('matches an independent combined-stress reference for server-side required shaft diameter', () => {
    const torqueNm = 500;
    const radialForceN = 2500;
    const lengthMm = 320;
    const yieldStrengthMPa = 655;
    const targetSafetyFactor = 2;
    const bendingMomentNm = radialForceN * (lengthMm / 1000) / 4;
    const expectedDiameterMm = Math.cbrt(
      (16 * 1000 * targetSafetyFactor / (Math.PI * yieldStrengthMPa)) *
      Math.sqrt(4 * bendingMomentNm ** 2 + 3 * torqueNm ** 2)
    );

    const raw = executeEngineeringTool('calculate_required_shaft_diameter', JSON.stringify({
      torqueNm,
      radialForceN,
      lengthMm,
      bendingLoadCase: 'simply_supported_midspan_point',
      yieldStrengthMPa,
      safetyFactor: targetSafetyFactor,
      criterion: 'Von Mises',
    }));
    const result = JSON.parse(raw);
    assert.ok(Number.isFinite(result.combinedStressDiameterMm), result.error || 'Solver must return a finite combined-stress diameter');
    assert.ok(
      Math.abs(result.combinedStressDiameterMm - expectedDiameterMm) <= 0.01,
      `Server combined-stress result ${result.combinedStressDiameterMm} mm differs from independent reference ${expectedDiameterMm.toFixed(4)} mm`
    );
    assert.ok(result.requiredDiameterMm >= result.combinedStressDiameterMm, 'Governing diameter must not be smaller than the combined-stress requirement');
  });

  it('resolves non-4140 project materials (Aluminum 6061-T6, Sy=276 MPa) dynamically in offline agent & provider', () => {
    const project = createProject({
      name: 'Lightweight 6061-T6 Shaft',
      parameters: {
        materialId: 'al-6061-t6',
        diameter: 45,
        length: 320,
        torque: 500,
        force: 2500,
        rpm: 1450,
        safetyFactor: 2.0,
        temperature: 20,
        bendingLoadCase: 'simply_supported_midspan_point',
        criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });

    const agent = new EngineeringAgent({ projectId: project.id, userId: 'test-owner', userRole: 'owner' });
    const audit = agent.executeWorkflow('What is still incomplete?');
    assert.ok(audit.message.content.includes('276'), 'Audit summary must display Al 6061-T6 Sy=276 MPa');
    assert.ok(!audit.message.content.includes('655'), 'Must not fall back to AISI 4140 Sy=655 MPa');

    const offline = processOfflineChat(
      [{ role: 'user', content: 'Verify this shaft design and calculate deflection.' }],
      { id: project.id, ...project.parameters },
      { provider: 'offline', projectId: project.id, userId: 'test-owner', userRole: 'owner' }
    );
    assert.ok(offline.message.content.includes('276 MPa'), 'Offline verification must report 276 MPa yield strength');
    assert.ok(!offline.message.content.includes('655 MPa'), 'Offline verification must not substitute 655 MPa');
    assert.strictEqual(offline.engineeringResult?.inputs?.yieldStrengthMPa, 276);
    assert.strictEqual(offline.engineeringResult?.inputs?.elasticModulusGPa, 68.9);

    const fosExplanation = processOfflineChat(
      [{ role: 'user', content: 'Evaluate safety factor for this design.' }],
      { id: project.id, ...project.parameters },
      { provider: 'offline', projectId: project.id, userId: 'test-owner', userRole: 'owner' }
    );
    assert.ok(fosExplanation.message.content.includes('276'), 'Safety factor query must use active 276 MPa yield strength');
  });

  it('aligns frontend computeAnalysis and generateFatigueCurve with Marin factors and Basquin S-N model', () => {
    const steelParams = {
      materialId: 'aisi-4140',
      diameter: 45,
      length: 320,
      torque: 500,
      force: 2500,
      rpm: 1450,
      safetyFactor: 2.0,
      temperature: 60,
      bendingLoadCase: 'simply_supported_midspan_point' as const,
      criterion: 'Von Mises' as const,
      deflectionLimitRatio: 1000,
    };

    const alParams = {
      ...steelParams,
      materialId: 'al-6061-t6',
      diameter: 30,
      torque: 650,
      force: 5500,
    };

    const alCurve = generateFatigueCurve(alParams);
    assert.ok(alCurve.length > 5);
    // Aluminum has no endurance plateau so stress strictly decreases from 1e6 to 1e7
    const pt1e6 = alCurve.find((p) => p.cycles === 1000000)!;
    const pt1e7 = alCurve.find((p) => p.cycles === 10000000)!;
    assert.ok(pt1e7.stress < pt1e6.stress, 'Aluminum S-N curve must continue descending past 1e6 cycles');

    const steelCurve = generateFatigueCurve(steelParams);
    const steelMat = getMaterialById('aisi-4140')!;
    const steelFatigue = getMaterialFatigueData('aisi-4140')!;
    const expectedMarin = calculateMarinFactors({
      unmodifiedEnduranceLimitMpa: steelFatigue.unmodifiedEnduranceLimitMpa,
      sutMpa: steelMat.tensileStrength,
      diameterMm: steelParams.diameter,
      surfaceFinish: 'machined',
      loadingMode: 'combined',
      operatingTempC: steelParams.temperature,
      reliabilityPercent: 90,
    });
    const steel1e7 = steelCurve.find((p) => p.cycles === 10000000)!;
    assert.strictEqual(
      steel1e7.stress,
      expectedMarin.modifiedEnduranceLimitMpa,
      'Steel plateau on S-N chart must match Marin-derated endurance limit Se'
    );

    const alRes = computeAnalysis(alParams);
    assert.strictEqual(alRes.fatigueLife, undefined, 'Static shaft analysis must not publish a component fatigue-life estimate from hidden notch/surface/reliability assumptions');
  });
});


describe('Server shaft input safety factor boundary', () => {
  it('rejects target factors of safety below 1.0', () => {
    assert.throws(() => resolveShaftAnalysisInputs({
      materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
      rpm: 1450, safetyFactor: 0.9, temperature: 20,
      bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    }), /target factor of safety of at least 1.0/i);
  });
});
