import test, { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  activityLabel,
  formatNumber,
  isStaleRun,
  provenanceLabel,
  shapeRequirements,
  shapeShaftResult,
  statusKind,
} from '../services/copilotUiHelpers';

describe('Copilot UI helpers', () => {
  it('maps provenance values to display kinds', () => {
    assert.strictEqual(provenanceLabel('USER_SUPPLIED').kind, 'user');
    assert.strictEqual(provenanceLabel('user-provided').label, 'User');
    assert.strictEqual(provenanceLabel('PROJECT_RETRIEVED').kind, 'project');
    assert.strictEqual(provenanceLabel('DATABASE_VERIFIED').kind, 'material_db');
    assert.strictEqual(provenanceLabel('material catalog').label, 'Material DB');
    assert.strictEqual(provenanceLabel('CALCULATED').kind, 'calculated');
    assert.strictEqual(provenanceLabel('CONFIRMED_ASSUMPTION').kind, 'assumption');
    assert.strictEqual(provenanceLabel('').kind, 'missing');
    assert.strictEqual(provenanceLabel(undefined).label, 'Missing');
  });

  it('shapes the E1 requirements payload with provenance, conflicts and changed fields', () => {
    const view = shapeRequirements(
      {
        fields: [
          { key: 'powerKw', value: 75, unit: 'kW', provenance: 'USER_SUPPLIED' },
          { key: 'speedRpm', value: 1500, unit: 'RPM', provenance: 'USER_SUPPLIED' },
          { key: 'material', value: 'AISI 4140', provenance: 'DATABASE_VERIFIED' },
          { key: 'torqueNm', value: 477.46, unit: 'N·m', provenance: 'CALCULATED' },
        ],
        missing: ['targetSafetyFactor'],
        questions: ['What target factor of safety should I use?'],
        conflicts: [{ message: 'Power/speed imply 494 Nm but torque 600 Nm was stated.' }],
        changedFields: ['speedRpm'],
        staleAnalysisRunIds: ['run-1'],
      },
      null
    );
    assert.ok(view);
    assert.strictEqual(view.fields.length, 4);
    assert.strictEqual(view.fields[0].displayValue, '75 kW');
    assert.strictEqual(view.fields[0].provenance.label, 'User');
    assert.strictEqual(view.fields[1].changed, true);
    assert.strictEqual(view.fields[2].provenance.kind, 'material_db');
    assert.strictEqual(view.fields[3].provenance.kind, 'calculated');
    assert.deepStrictEqual(view.missing, ['Target factor of safety']);
    assert.strictEqual(view.questions.length, 1);
    assert.ok(view.conflicts[0].includes('494'));
    assert.deepStrictEqual(view.staleAnalysisRunIds, ['run-1']);
  });

  it('shapes the E1 record-shaped requirements payload with sections and material values', () => {
    const view = shapeRequirements(
      {
        fields: {
          power: { value: 75, unit: 'kW', provenance: 'USER_PROVIDED' },
          speed: { value: 1450, unit: 'RPM', provenance: 'USER_PROVIDED' },
          material: {
            value: { materialId: 'aisi-4140', name: 'AISI 4140', yieldStrengthMPa: 655, verified: false },
            provenance: 'MATERIAL_DATABASE',
          },
          length: { value: 320, unit: 'mm', provenance: 'PROJECT' },
        },
        sections: [{ diameterMm: 45, lengthMm: 320, provenance: 'USER_PROVIDED' }],
        missing: ['targetSafetyFactor'],
        questions: ['What target factor of safety should I use?'],
        conflicts: [],
        changedFields: ['speed'],
        staleAnalysisRunIds: ['run-9'],
      },
      null
    );
    assert.ok(view);
    assert.strictEqual(view.fields.find((f) => f.key === 'power')?.displayValue, '75 kW');
    assert.strictEqual(view.fields.find((f) => f.key === 'speed')?.changed, true);
    const material = view.fields.find((f) => f.key === 'material');
    assert.ok(material?.displayValue.includes('AISI 4140'));
    assert.ok(material?.displayValue.includes('unverified'));
    assert.strictEqual(material?.provenance.kind, 'material_db');
    assert.strictEqual(view.fields.find((f) => f.key === 'length')?.provenance.kind, 'project');
    assert.strictEqual(view.fields.find((f) => f.key === 'section-1')?.displayValue, 'Ø45 × 320 mm');
    assert.deepStrictEqual(view.missing, ['Target factor of safety']);
    assert.deepStrictEqual(view.staleAnalysisRunIds, ['run-9']);
  });

  it('falls back to the requirement draft when no requirements payload exists', () => {
    const view = shapeRequirements(null, {
      normalized: { torqueNmm: 500000, bendingMomentNmm: 960000, requiredSafetyFactor: 2 },
      materialProvenance: { name: 'AISI 4140', yieldStrengthMPa: 655, provenance: 'DATABASE_VERIFIED' },
      missingInputs: ['diameter'],
    });
    assert.ok(view);
    const torque = view.fields.find((f) => f.key === 'torqueNm');
    assert.strictEqual(torque?.displayValue, '500.000 N·m');
    const material = view.fields.find((f) => f.key === 'material');
    assert.strictEqual(material?.provenance.kind, 'material_db');
    assert.deepStrictEqual(view.missing, ['diameter']);
    assert.strictEqual(shapeRequirements(null, null), null);
  });

  it('shapes a shaft_design result into the result-card model', () => {
    const view = shapeShaftResult(
      {
        status: 'PASS',
        criterion: 'von_mises',
        operatingPoint: { torqueNm: 493.93 },
        stresses: { bendingStressMPa: 0, torsionalShearStressMPa: 27.61, equivalentStressMPa: 47.83 },
        factorOfSafety: { actual: 13.69, required: 2, satisfied: true },
        diameters: { theoreticalMinimumMm: 24.96, selectedMm: 45, standardizedMm: 45 },
        material: { name: 'Manual material', provenance: 'USER_SUPPLIED' },
        limitations: ['Fatigue not assessed'],
        missingInputs: [],
      },
      'run-42'
    );
    assert.ok(view);
    assert.strictEqual(view.statusKind, 'pass');
    assert.strictEqual(view.criterion, 'von Mises');
    assert.strictEqual(view.torqueNm, 493.93);
    assert.strictEqual(view.fosActual, 13.69);
    assert.strictEqual(view.requiredDiameterMm, 24.96);
    assert.strictEqual(view.materialProvenance?.kind, 'user');
    assert.strictEqual(view.runId, 'run-42');
  });

  it('shapes a legacy shaft_static result and rejects unknown payloads', () => {
    const view = shapeShaftResult({
      status: 'FAILED',
      theoreticalMinDiameterMm: 51.2,
      stresses: { vonMisesStressMPa: 210.5, bendingStressMPa: 180, shearStressMPa: 60 },
      safetyFactor: { actualSafetyFactor: 1.4, requiredSafetyFactor: 2 },
    });
    assert.ok(view);
    assert.strictEqual(view.statusKind, 'fail');
    assert.strictEqual(view.equivalentStressMPa, 210.5);
    assert.strictEqual(view.requiredDiameterMm, 51.2);
    assert.strictEqual(shapeShaftResult(null), null);
    assert.strictEqual(shapeShaftResult({ unrelated: true }), null);
  });

  it('detects stale runs and maps statuses', () => {
    assert.strictEqual(isStaleRun('run-1', ['run-1', 'run-2']), true);
    assert.strictEqual(isStaleRun('run-3', ['run-1']), false);
    assert.strictEqual(isStaleRun(null, ['run-1']), false);
    assert.strictEqual(isStaleRun('run-1', undefined), false);
    assert.strictEqual(statusKind('PASSED'), 'pass');
    assert.strictEqual(statusKind('NEEDS_INPUT'), 'incomplete');
    assert.strictEqual(statusKind('INVALID'), 'invalid');
  });

  it('derives activity labels from workflow state', () => {
    assert.strictEqual(activityLabel('IDLE', false), '');
    assert.ok(activityLabel('GENERATING_CAD', true).includes('CAD'));
    assert.ok(activityLabel('EXECUTING', true).includes('calculation'));
    assert.ok(activityLabel('VALIDATING', true).includes('Validating'));
    assert.ok(activityLabel('WHATEVER', true).includes('Understanding'));
    assert.strictEqual(formatNumber(null), '—');
    assert.strictEqual(formatNumber(493.929, 2), '493.93');
  });
});
