import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildShaftDesignInput, type ShaftDesignFormState } from '../services/shaftDesignForm.ts';

function state(overrides: Partial<ShaftDesignFormState> = {}): ShaftDesignFormState {
  return {
    operatingMode: 'power_speed',
    power: '75',
    powerUnit: 'kW',
    speed: '1450',
    torque: '',
    torqueUnit: 'Nm',
    loadingMode: 'moment',
    bendingMoment: '960',
    transverseForce: '',
    forceUnit: 'kN',
    span: '',
    supportModel: 'simply_supported_central',
    axialForce: '',
    diameter: '45',
    length: '320',
    useSections: false,
    sections: [{ label: 'Section 1', diameter: '', length: '', bendingMoment: '' }],
    materialMode: 'catalog',
    materialId: 'aisi-4140',
    manualName: '',
    manualGrade: '',
    manualSy: '',
    manualSut: '',
    manualE: '',
    targetFoS: '2.0',
    criterion: 'von_mises',
    ...overrides,
  };
}

describe('Phase 3 shaft design form builder', () => {
  it('builds a power+speed input with units for the benchmark case', () => {
    const built = buildShaftDesignInput(state());
    assert.ok('input' in built);
    if (!('input' in built)) return;
    assert.deepStrictEqual(built.input.operating.power, { value: 75, unit: 'kW' });
    assert.deepStrictEqual(built.input.operating.speed, { value: 1450, unit: 'RPM' });
    assert.deepStrictEqual(built.input.geometry.diameter, { value: 45, unit: 'mm' });
    assert.strictEqual(built.input.material.materialId, 'aisi-4140');
    assert.strictEqual(built.input.requirements.targetSafetyFactor, 2.0);
  });

  it('torque mode omits power and keeps units', () => {
    const built = buildShaftDesignInput(state({ operatingMode: 'torque', torque: '500000', torqueUnit: 'Nmm' }));
    assert.ok('input' in built);
    if (!('input' in built)) return;
    assert.deepStrictEqual(built.input.operating.torque, { value: 500000, unit: 'Nmm' });
    assert.strictEqual(built.input.operating.power, undefined);
  });

  it('force mode requires span and carries the support model', () => {
    const missing = buildShaftDesignInput(state({ loadingMode: 'force', transverseForce: '12', span: '' }));
    assert.ok('error' in missing);
    const built = buildShaftDesignInput(state({ loadingMode: 'force', transverseForce: '12', span: '320' }));
    assert.ok('input' in built);
    if (!('input' in built)) return;
    assert.strictEqual(built.input.loading.supportModel, 'simply_supported_central');
    assert.deepStrictEqual(built.input.loading.transverseForce, { value: 12, unit: 'kN' });
  });

  it('manual material requires yield strength and labels units', () => {
    const missing = buildShaftDesignInput(state({ materialMode: 'manual', manualSy: '' }));
    assert.ok('error' in missing);
    const built = buildShaftDesignInput(
      state({ materialMode: 'manual', manualName: 'Test steel', manualSy: '655', manualSut: '1020', manualE: '205' })
    );
    assert.ok('input' in built);
    if (!('input' in built)) return;
    assert.deepStrictEqual(built.input.material.manual.yieldStrength, { value: 655, unit: 'MPa' });
    assert.deepStrictEqual(built.input.material.manual.elasticModulus, { value: 205, unit: 'GPa' });
  });

  it('sections mode validates every section diameter', () => {
    const bad = buildShaftDesignInput(
      state({ useSections: true, sections: [{ label: 'A', diameter: '', length: '', bendingMoment: '' }] })
    );
    assert.ok('error' in bad);
    const built = buildShaftDesignInput(
      state({
        useSections: true,
        sections: [
          { label: 'Main', diameter: '45', length: '200', bendingMoment: '' },
          { label: 'Neck', diameter: '30', length: '120', bendingMoment: '400' },
        ],
      })
    );
    assert.ok('input' in built);
    if (!('input' in built)) return;
    assert.strictEqual(built.input.geometry.sections.length, 2);
    assert.deepStrictEqual(built.input.geometry.sections[1].bendingMoment, { value: 400, unit: 'Nm' });
  });

  it('rejects target FoS below 1 and empty diameter means sizing mode', () => {
    const bad = buildShaftDesignInput(state({ targetFoS: '0.5' }));
    assert.ok('error' in bad);
    const sizing = buildShaftDesignInput(state({ diameter: '' }));
    assert.ok('input' in sizing);
    if (!('input' in sizing)) return;
    assert.strictEqual(sizing.input.geometry.diameter, undefined);
  });
});
