import test, { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { executeEngineeringTool } from '../tools/engineeringTools.ts';
import { initDatabase } from '../db/client.ts';
import { getAllProjects } from '../services/projectService.ts';
import { analysisService } from '../services/analysisService.ts';

before(() => {
  initDatabase();
});

describe('AI Engineering Tools', () => {
  it('should validate and execute calculate_required_shaft_diameter', () => {
    const rawArgs = JSON.stringify({
      torqueNm: 1000,
      yieldStrengthMPa: 655,
      safetyFactor: 2.5
    });

    const responseStr = executeEngineeringTool('calculate_required_shaft_diameter', rawArgs);
    const response = JSON.parse(responseStr);

    assert.strictEqual(typeof response.requiredDiameterMm, 'number');
    // tau_allow = 655/(2*2.5) = 131 MPa; d = [16T/(pi*tau_allow)]^(1/3) = 33.88 mm
    assert.ok(Math.abs(response.requiredDiameterMm - 33.88) < 0.05, `requiredDiameterMm=${response.requiredDiameterMm}`);
    assert.strictEqual(response.allowableShearStressMPa, 131);
  });

  it('returns INPUT_INCOMPLETE instead of inventing an allowable stress', () => {
    const response = JSON.parse(
      executeEngineeringTool('calculate_required_shaft_diameter', JSON.stringify({ torqueNm: 1000, safetyFactor: 2.5 }))
    );
    assert.strictEqual(response.success, false);
    assert.strictEqual(response.code, 'INPUT_INCOMPLETE');
    assert.ok(response.missingInputs.some((m: string) => m.includes('yieldStrengthMPa')));
    assert.strictEqual(response.requiredDiameterMm, undefined);
  });

  it('returns INPUT_INCOMPLETE for factor of safety without a target', () => {
    const response = JSON.parse(
      executeEngineeringTool('calculate_factor_of_safety', JSON.stringify({ equivalentStressMPa: 100, yieldStrengthMPa: 655 }))
    );
    assert.strictEqual(response.code, 'INPUT_INCOMPLETE');
    assert.ok(response.missingInputs.includes('targetSafetyFactor'));
  });

  it('returns INPUT_INCOMPLETE for deflection without an elastic modulus', () => {
    const response = JSON.parse(
      executeEngineeringTool('calculate_deflection', JSON.stringify({ radialForceN: 2500, lengthMm: 320, diameterMm: 45 }))
    );
    assert.strictEqual(response.code, 'INPUT_INCOMPLETE');
    assert.ok(response.missingInputs.includes('elasticModulusGPa'));
  });

  it('returns INPUT_INCOMPLETE for design validation without inputs or a project', () => {
    const response = JSON.parse(executeEngineeringTool('validate_design', JSON.stringify({})));
    assert.strictEqual(response.code, 'INPUT_INCOMPLETE');
    assert.ok(response.missingInputs.length >= 5);
  });

  it('labels full shaft analysis PRELIMINARY and reports twist only with a shear modulus', () => {
    const base = {
      torqueNm: 500,
      radialForceN: 2500,
      diameterMm: 45,
      lengthMm: 320,
      rpm: 1450,
      yieldStrengthMPa: 655,
      tensileStrengthMPa: 1020,
      elasticModulusGPa: 205,
      targetSafetyFactor: 2.0,
      operatingTempC: 20,
      criterion: 'Von Mises',
    };
    const withoutG = JSON.parse(executeEngineeringTool('run_full_shaft_analysis', JSON.stringify(base)));
    assert.strictEqual(withoutG.validationStatus, 'PRELIMINARY');
    assert.strictEqual(withoutG.angleOfTwistDeg, null);

    const withG = JSON.parse(
      executeEngineeringTool('run_full_shaft_analysis', JSON.stringify({ ...base, shearModulusGPa: 79.5, shearModulusSource: 'AISI 4140 catalog' }))
    );
    assert.ok(Math.abs(withG.angleOfTwistDeg - 0.286) < 0.002, `angleOfTwistDeg=${withG.angleOfTwistDeg}`);
  });

  it('should validate and execute run_full_shaft_analysis', () => {
    const rawArgs = JSON.stringify({
      torqueNm: 1000,
      radialForceN: 5000,
      diameterMm: 50,
      lengthMm: 1000,
      rpm: 1800,
      yieldStrengthMPa: 655,
      tensileStrengthMPa: 850,
      elasticModulusGPa: 200,
      targetSafetyFactor: 2.0,
      operatingTempC: 25,
      criterion: 'Von Mises'
    });

    const responseStr = executeEngineeringTool('run_full_shaft_analysis', rawArgs);
    const response = JSON.parse(responseStr);

    assert.ok(response.overallStatus);
    assert.ok(response.equivalentStressMPa);
  });

  it('should reject unknown tools gracefully', () => {
    const responseStr = executeEngineeringTool('non_existent_tool', '{}');
    const response = JSON.parse(responseStr);
    assert.strictEqual(response.error, 'Tool non_existent_tool not found.');
  });

  it('should handle malformed arguments gracefully', () => {
    const responseStr = executeEngineeringTool('calculate_required_shaft_diameter', '{"invalid_json"');
    const response = JSON.parse(responseStr);
    assert.ok(response.error.includes('Error executing tool'));
  });

  it('create_project with only a name saves no invented parameters and names what is missing', () => {
    const response = JSON.parse(
      executeEngineeringTool('create_project', JSON.stringify({ name: 'Slice A Honest Project' }))
    );
    assert.strictEqual(response.success, true);
    assert.deepStrictEqual(response.project.parameters, {});
    assert.strictEqual(response.project.parameters.diameter, undefined);
    assert.strictEqual(response.project.parameters.materialId, undefined);
    assert.deepStrictEqual(response.identifiedInputs, []);
    assert.ok(response.missingInputs.includes('diameter'));
    assert.ok(response.missingInputs.includes('materialId'));
    assert.ok(response.message.includes('only user-supplied values'));
  });

  it('create_project with an invalid provided diameter returns INPUT_INVALID and creates nothing', () => {
    const beforeCount = getAllProjects().filter((p: any) => p.name === 'Slice A Invalid Project').length;
    const response = JSON.parse(
      executeEngineeringTool('create_project', JSON.stringify({ name: 'Slice A Invalid Project', diameter: -5 }))
    );
    assert.strictEqual(response.success, false);
    assert.strictEqual(response.code, 'INPUT_INVALID');
    assert.ok(response.invalidInputs.some((i: any) => i.parameter === 'diameter'));
    const afterCount = getAllProjects().filter((p: any) => p.name === 'Slice A Invalid Project').length;
    assert.strictEqual(afterCount, beforeCount);
  });

  it('get_project without any project reference returns NO_ACTIVE_PROJECT instead of the most recent project', () => {
    const response = JSON.parse(executeEngineeringTool('get_project', JSON.stringify({})));
    assert.strictEqual(response.success, false);
    assert.strictEqual(response.code, 'NO_ACTIVE_PROJECT');
  });

  it('run_shaft_design executes the Phase 3 engine, saves the run, and returns the benchmark torque', () => {
    const created = JSON.parse(
      executeEngineeringTool('create_project', JSON.stringify({ name: 'Slice A Shaft Design Project' }))
    );
    assert.strictEqual(created.success, true);
    const projectId = created.projectId;

    const response = JSON.parse(
      executeEngineeringTool(
        'run_shaft_design',
        JSON.stringify({
          projectId,
          powerKw: 75,
          speedRpm: 1450,
          diameterMm: 45,
          lengthMm: 320,
          manualYieldStrengthMPa: 655,
          targetSafetyFactor: 2,
          bendingMomentNm: 0,
        }),
        { projectId }
      )
    );
    assert.strictEqual(response.status, 'PASS', JSON.stringify(response));
    assert.strictEqual(response.success, true);
    assert.strictEqual(response.saved, true);
    assert.ok(response.runId, 'runId present');
    // Independent reference: T = 60P/(2πN) = 60*75000/(2π*1450) = 493.929 N·m
    // (the rounded 9550·P/N approximation gives 493.97; the engine uses the exact form)
    const expectedTorque = (60 * 75000) / (2 * Math.PI * 1450);
    assert.ok(Math.abs(response.torqueNm - expectedTorque) < 0.01, `torqueNm=${response.torqueNm}`);
    assert.ok(Math.abs(response.torqueNm - 493.93) < 0.01);
    assert.strictEqual(response.factorOfSafety.satisfied, true);

    const persisted = analysisService.getAnalysisRunById(response.runId);
    assert.ok(persisted, 'run retrievable by id');
    assert.strictEqual((persisted as any).projectId, projectId);
    assert.strictEqual((persisted as any).analysisType, 'shaft_design');
    const runs = analysisService.getAnalysisRunsByProject(projectId);
    assert.ok(runs.some((r: any) => r.id === response.runId));
  });

  it('run_shaft_design without a material returns INCOMPLETE and saves nothing', () => {
    const created = JSON.parse(
      executeEngineeringTool('create_project', JSON.stringify({ name: 'Slice A Incomplete Design Project' }))
    );
    const projectId = created.projectId;
    const response = JSON.parse(
      executeEngineeringTool(
        'run_shaft_design',
        JSON.stringify({
          projectId,
          powerKw: 75,
          speedRpm: 1450,
          diameterMm: 45,
          lengthMm: 320,
          targetSafetyFactor: 2,
          bendingMomentNm: 0,
        }),
        { projectId }
      )
    );
    assert.strictEqual(response.status, 'INCOMPLETE', JSON.stringify(response));
    assert.strictEqual(response.success, false);
    assert.strictEqual(response.code, 'INPUT_INCOMPLETE');
    assert.strictEqual(response.saved, false);
    assert.strictEqual(response.runId, null);
    assert.ok(response.missingInputs.length > 0);
    const runs = analysisService.getAnalysisRunsByProject(projectId).filter((r: any) => r.analysisType === 'shaft_design');
    assert.strictEqual(runs.length, 0);
  });
});
