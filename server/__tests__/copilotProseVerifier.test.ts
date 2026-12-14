import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { verifyCopilotProse, buildRequirementsSummary } from '../services/copilotProseVerifier.ts';

describe('Copilot prose numeric verification', () => {
  const toolOutput = {
    success: true,
    tool: 'run_full_shaft_analysis',
    validationStatus: 'PRELIMINARY',
    overallStatus: 'pass',
    equivalentStressMPa: 48.4,
    actualFactorOfSafety: 1.4,
    torsionalStressMPa: 27.94,
    bendingStressMPa: 22.6,
    summary: 'PRELIMINARY: equivalent stress 48.4 MPa, FoS 1.40 (target 2.0).',
  };

  it('replaces prose that invents a factor of safety', () => {
    const result = verifyCopilotProse({
      text: 'Great news — the factor of safety is 9.99, so the design passes easily.',
      toolOutputs: [toolOutput],
      toolInputs: [{ torqueNm: 500, diameterMm: 45 }],
      userMessage: 'Check my 500 Nm shaft',
    });
    assert.strictEqual(result.status, 'RESULT_UNVERIFIED');
    assert.ok(result.unverifiedNumbers.includes(9.99));
    assert.ok(result.replacementText, 'deterministic replacement expected');
    assert.ok(!result.replacementText!.includes('factor of safety is 9.99'));
    assert.ok(result.replacementText!.includes('48.4'));
  });

  it('accepts prose that repeats tool numbers with normal rounding', () => {
    const result = verifyCopilotProse({
      text: 'The torsional stress is 27.9 MPa and the equivalent stress is 48.4 MPa, giving a factor of safety of 1.4 against the 2.0 target.',
      toolOutputs: [toolOutput],
      toolInputs: [{ torqueNm: 500, diameterMm: 45, targetSafetyFactor: 2.0 }],
      userMessage: 'Check my 500 Nm shaft',
    });
    assert.strictEqual(result.status, 'VERIFIED');
    assert.strictEqual(result.unverifiedNumbers.length, 0);
  });

  it('accepts numbers the user supplied themselves', () => {
    const result = verifyCopilotProse({
      text: 'For your 45 mm shaft at 1450 rpm, I still need the radial force.',
      toolOutputs: [],
      userMessage: 'Design a 45 mm shaft at 1450 rpm',
    });
    assert.strictEqual(result.status, 'VERIFIED');
  });

  it('flags unit-bearing claims when no tool produced them', () => {
    const result = verifyCopilotProse({
      text: 'AISI 4140 has a yield strength of 999 MPa.',
      toolOutputs: [],
      userMessage: 'What is the yield strength of AISI 4140?',
    });
    assert.strictEqual(result.status, 'RESULT_UNVERIFIED');
    assert.ok(result.appendedNote?.includes('not produced by a deterministic engineering tool'));
    assert.strictEqual(result.replacementText, undefined);
  });

  it('surfaces INPUT_INCOMPLETE outputs deterministically', () => {
    const result = verifyCopilotProse({
      text: 'The required diameter is 33.9 mm.',
      toolOutputs: [
        {
          success: false,
          code: 'INPUT_INCOMPLETE',
          missingInputs: ['yieldStrengthMPa or materialId'],
        },
      ],
      userMessage: 'Size a shaft for 1000 Nm',
    });
    assert.strictEqual(result.status, 'RESULT_UNVERIFIED');
    assert.ok(result.replacementText?.includes('INPUT_INCOMPLETE'));
    assert.ok(!result.replacementText!.includes('required diameter is 33.9'));
  });

  it('builds a deterministic requirements summary from tool outputs', () => {
    const req = buildRequirementsSummary({
      projectParameters: { diameter: 45, torque: 500, materialId: 'aisi-4140' },
      toolInputs: [{ radialForceN: 2500 }],
      toolOutputs: [
        { code: 'INPUT_INCOMPLETE', missingInputs: ['targetSafetyFactor'] },
        { validationStatus: 'PRELIMINARY', assumptions: ['Simply supported span.'] },
      ],
    });
    assert.strictEqual(req.identified.diameter, 45);
    assert.strictEqual(req.identified.radialForceN, 2500);
    assert.ok(req.missing.includes('targetSafetyFactor'));
    assert.ok(req.assumptions.some((a) => a.includes('PRELIMINARY')));
  });
});
