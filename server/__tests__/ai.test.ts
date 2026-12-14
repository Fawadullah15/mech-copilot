import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { executeEngineeringTool } from '../tools/engineeringTools.ts';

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
});
