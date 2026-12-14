import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_SHAFT_FORM,
  buildShaftStaticParameters,
} from '../hooks/useEngineeringCalculations.ts';
import { normalizeEngineeringStatus } from '../components/EngineeringStatus.tsx';
import {
  EngineeringApiError,
  executeShaftStaticCalculation,
} from '../services/engineeringApi.ts';

describe('Engineering Feature — Input Builder, Status Mapping & Server-Only Authority', () => {
  it('never manufactures silent default loads, geometry, FoS, or material when form is empty', () => {
    const payload = buildShaftStaticParameters(INITIAL_SHAFT_FORM);
    assert.deepStrictEqual(payload, {
      mode: 'size_and_verify',
      loadingCondition: 'static',
      geometryType: 'solid_circular',
    });
    assert.strictEqual('torque' in payload, false);
    assert.strictEqual('bendingMoment' in payload, false);
    assert.strictEqual('diameter' in payload, false);
    assert.strictEqual('requiredSafetyFactor' in payload, false);
    assert.strictEqual('materialId' in payload, false);
    assert.strictEqual('material' in payload, false);
  });

  it('serializes explicit user inputs and omits diameter in size-only mode', () => {
    const payload = buildShaftStaticParameters({
      ...INITIAL_SHAFT_FORM,
      mode: 'size',
      torqueVal: '500',
      torqueUnit: 'N·m',
      momentVal: '300',
      momentUnit: 'N·m',
      diameterVal: '40',
      safetyFactorVal: '2.0',
      speedVal: '1450',
      speedUnit: 'RPM',
      materialSource: 'catalog',
      selectedMaterialId: 'aisi-4140',
    });
    assert.deepStrictEqual(payload, {
      mode: 'size',
      loadingCondition: 'static',
      geometryType: 'solid_circular',
      torque: { value: 500, unit: 'N·m' },
      bendingMoment: { value: 300, unit: 'N·m' },
      rotationalSpeed: { value: 1450, unit: 'RPM' },
      requiredSafetyFactor: 2,
      materialId: 'aisi-4140',
    });
    assert.strictEqual('diameter' in payload, false);
  });

  it('marks manual user-supplied material explicitly as unverified', () => {
    const payload = buildShaftStaticParameters({
      ...INITIAL_SHAFT_FORM,
      materialSource: 'manual',
      manualMaterialName: 'Custom Alloy',
      manualYieldMPa: '350',
    });
    assert.deepStrictEqual(payload.material, {
      name: 'Custom Alloy',
      yieldStrength: { value: 350, unit: 'MPa' },
      dataQualityStatus: 'unverified',
    });
  });

  it('normalizes engineering statuses distinctly without conflating UNVERIFIED or UNSUPPORTED with PASSED', () => {
    assert.strictEqual(normalizeEngineeringStatus('PASSED'), 'PASSED');
    assert.strictEqual(normalizeEngineeringStatus('FAILED'), 'FAILED');
    assert.strictEqual(normalizeEngineeringStatus('UNVERIFIED'), 'UNVERIFIED');
    assert.strictEqual(normalizeEngineeringStatus('NEEDS_INPUT'), 'NEEDS_INPUT');
    assert.strictEqual(normalizeEngineeringStatus('UNSUPPORTED'), 'UNSUPPORTED');
    assert.strictEqual(normalizeEngineeringStatus('ERROR'), 'ERROR');
  });

  it('surfaces structured INPUT_INCOMPLETE and UNSUPPORTED_MODEL errors without client fallback', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            code: 'INPUT_INCOMPLETE',
            error: 'Missing required inputs',
            missingInputs: [{ parameter: 'torque', message: 'Torque is required.' }],
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );

      await assert.rejects(
        () => executeShaftStaticCalculation('proj-1', { mode: 'size_and_verify' }),
        (err: unknown) => {
          assert.ok(err instanceof EngineeringApiError);
          assert.strictEqual(err.structured.code, 'INPUT_INCOMPLETE');
          assert.strictEqual(err.structured.missingInputs?.length, 1);
          return true;
        }
      );

      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            code: 'UNSUPPORTED_MODEL',
            error: 'Cyclic bending is unsupported in MVP',
            unsupportedReasons: ['Cyclic bending requires fatigue modeling.'],
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } }
        );

      await assert.rejects(
        () => executeShaftStaticCalculation('proj-1', { loadingCondition: 'cyclic_bending' }),
        (err: unknown) => {
          assert.ok(err instanceof EngineeringApiError);
          assert.strictEqual(err.structured.code, 'UNSUPPORTED_MODEL');
          assert.strictEqual(err.structured.unsupportedReasons?.length, 1);
          return true;
        }
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
