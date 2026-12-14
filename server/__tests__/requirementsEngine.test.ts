import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCorrection,
  detectConflicts,
  extractRequirements,
  finalizeRequirements,
  mergeProjectParameters,
  mergeRequirements,
  type MaterialRequirementValue,
} from '../services/requirementsEngine.js';

describe('Requirements extraction (Phase 5)', () => {
  it('extracts the brief example: 75 kW, 1450 RPM, FoS 2, length 320, steel unspecified', () => {
    const req = extractRequirements(
      'I need a solid steel shaft for a machine operating at 75 kW and 1450 RPM. It should have a factor of safety of 2. I want a shaft length of 320 mm.'
    );
    assert.strictEqual(req.fields.power?.value, 75);
    assert.strictEqual(req.fields.power?.unit, 'kW');
    assert.strictEqual(req.fields.power?.provenance, 'USER_PROVIDED');
    assert.strictEqual(req.fields.speed?.value, 1450);
    assert.strictEqual(req.fields.targetSafetyFactor?.value, 2);
    assert.strictEqual(req.fields.length?.value, 320);
    const mat = req.fields.material?.value as MaterialRequirementValue;
    assert.strictEqual(mat.materialId, undefined, '"steel" alone must not pick a catalog grade');
    assert.ok(mat.familyNote?.includes('steel'));
    assert.strictEqual(req.operation, 'size');
    assert.ok(req.missing.includes('material'), 'grade/Sy still missing');
    assert.ok(!req.missing.includes('power') && !req.missing.includes('speed'));
    assert.ok(!req.missing.includes('targetSafetyFactor'));
    assert.ok(req.questions.some((q) => /grade|yield/i.test(q)), 'focused material question');
    assert.ok(req.limitations.some((l) => /bending is not evaluated/i.test(l)));
  });

  it('extracts direct torque and distinguishes bending moment by context', () => {
    const req = extractRequirements('Torque of 500 Nm with a bending moment of 300 Nm at 1450 RPM.');
    assert.strictEqual(req.fields.torque?.value, 500);
    assert.strictEqual(req.fields.bendingMoment?.value, 300);
    assert.ok(!req.limitations.some((l) => /bending is not evaluated/i.test(l)));
  });

  it('converts units: hp, rad/s, Nmm, kN, metres', () => {
    const hp = extractRequirements('100 hp at 100 rad/s');
    assert.ok(Math.abs((hp.fields.power?.value as number) - 74.5699872) < 1e-6);
    assert.ok(Math.abs((hp.fields.speed?.value as number) - (100 * 60) / (2 * Math.PI)) < 1e-6);

    const nmm = extractRequirements('torque 500000 Nmm, axial force 5 kN, diameter 0.045 m');
    assert.strictEqual(nmm.fields.torque?.value, 500);
    assert.strictEqual(nmm.fields.axialForce?.value, 5000);
    assert.strictEqual(nmm.fields.diameter?.value, 45);
  });

  it('extracts diameter in Ø, d= and "mm diameter" forms', () => {
    assert.strictEqual(extractRequirements('shaft Ø45 mm').fields.diameter?.value, 45);
    assert.strictEqual(extractRequirements('d=50').fields.diameter?.value, 50);
    assert.strictEqual(extractRequirements('a 60 mm diameter shaft').fields.diameter?.value, 60);
    assert.strictEqual(extractRequirements('diameter of 38 mm').fields.diameter?.value, 38);
  });

  it('maps material grades to catalog ids and explicit yield strength', () => {
    const req = extractRequirements('Use AISI 4140 with yield strength 655 MPa');
    const mat = req.fields.material?.value as MaterialRequirementValue;
    assert.strictEqual(mat.materialId, 'aisi-4140');
    assert.strictEqual(mat.yieldStrengthMPa, 655);
    assert.ok(!req.missing.includes('material'));

    const ss = extractRequirements('stainless 316 shaft');
    assert.strictEqual((ss.fields.material?.value as MaterialRequirementValue).materialId, 'ss-316');
  });

  it('extracts sections and criterion', () => {
    const req = extractRequirements('sections 40x80, 50x240, 40x80, check with Tresca');
    assert.strictEqual(req.sections?.length, 3);
    assert.strictEqual(req.sections?.[1].diameterMm, 50);
    assert.strictEqual(req.sections?.[1].lengthMm, 240);
    assert.strictEqual(req.fields.criterion?.value, 'tresca');
    assert.strictEqual(req.operation, 'verify');
  });

  it('detects missing inputs per operation: size needs no diameter, verify does', () => {
    const size = extractRequirements('Design a shaft for 75 kW at 1450 RPM, AISI 4140 Sy 655 MPa, FoS 2');
    assert.strictEqual(size.operation, 'size');
    assert.deepStrictEqual(size.missing, []);

    const verify = extractRequirements('Verify this shaft: 75 kW, 1450 RPM, AISI 4140, yield strength 655 MPa, factor of safety 2');
    assert.strictEqual(verify.operation, 'verify');
    assert.ok(verify.missing.includes('diameter'));
    assert.ok(verify.questions.some((q) => /diameter/i.test(q)));
  });

  it('flags power/speed/torque conflicts beyond 1%', () => {
    const ok = extractRequirements('75 kW at 1450 RPM, torque 494 Nm');
    assert.deepStrictEqual(ok.conflicts, []);
    const bad = extractRequirements('75 kW at 1450 RPM, torque 900 Nm');
    assert.strictEqual(bad.conflicts.length, 1);
    assert.ok(/conflict/i.test(bad.conflicts[0]));
    assert.ok(detectConflicts(bad).length === 1);
  });

  it('asks only for essentials, never for known values', () => {
    const req = extractRequirements('75 kW, 1450 RPM, torque 494 Nm, AISI 4140, yield strength 655 MPa, FoS 2, diameter 45 mm, length 320 mm, bending moment 100 Nm');
    assert.deepStrictEqual(req.missing, []);
    assert.deepStrictEqual(req.questions, []);
  });
});

describe('Requirements merge, corrections and provenance', () => {
  it('parses "Change the speed to 1500 RPM" as a correction', () => {
    const base = extractRequirements('75 kW at 1450 RPM, FoS 2');
    const correction = applyCorrection('Change the speed to 1500 RPM', base);
    assert.ok(correction);
    assert.strictEqual(correction.changedField, 'speed');
    assert.strictEqual(correction.oldValue?.value, 1450);
    assert.strictEqual(correction.newValue.value, 1500);
    assert.strictEqual(correction.updated.fields.speed?.value, 1500);
    assert.strictEqual(correction.updated.fields.speed?.provenance, 'USER_PROVIDED');
  });

  it('parses diameter and FoS corrections', () => {
    const base = extractRequirements('diameter 45 mm, factor of safety 2');
    const c1 = applyCorrection('set diameter to 50 mm', base);
    assert.strictEqual(c1?.newValue.value, 50);
    const c2 = applyCorrection('update the factor of safety to 2.5', base);
    assert.strictEqual(c2?.changedField, 'targetSafetyFactor');
    assert.strictEqual(c2?.newValue.value, 2.5);
    assert.strictEqual(applyCorrection('looks good, proceed', base), null);
  });

  it('merge: user values override, changedFields tracked, provenance preserved', () => {
    const first = extractRequirements('75 kW at 1450 RPM');
    const { merged, changedFields } = mergeRequirements(first, extractRequirements('Use AISI 4140, diameter 45 mm'));
    assert.strictEqual(merged.fields.power?.value, 75);
    assert.strictEqual(merged.fields.power?.provenance, 'USER_PROVIDED');
    assert.strictEqual(merged.fields.diameter?.value, 45);
    assert.ok(changedFields.includes('diameter'));
    assert.ok(changedFields.includes('material'));
    assert.ok(!changedFields.includes('power'));
  });

  it('project parameters fill gaps with PROJECT provenance until the user states them', () => {
    const req = extractRequirements('75 kW at 1450 RPM');
    const merged = mergeProjectParameters(req, { diameter: 45, length: 320, safetyFactor: 2, materialId: 'aisi-1045' });
    assert.strictEqual(merged.fields.diameter?.provenance, 'PROJECT');
    assert.strictEqual(merged.fields.targetSafetyFactor?.provenance, 'PROJECT');
    assert.strictEqual(merged.fields.power?.provenance, 'USER_PROVIDED');

    const { merged: afterUser } = mergeRequirements(merged, extractRequirements('diameter 50 mm'));
    assert.strictEqual(afterUser.fields.diameter?.value, 50);
    assert.strictEqual(afterUser.fields.diameter?.provenance, 'USER_PROVIDED');
    assert.strictEqual(afterUser.fields.length?.provenance, 'PROJECT', 'untouched project field keeps provenance');
  });

  it('an assumption is never relabelled USER_PROVIDED by merging', () => {
    const req = extractRequirements('75 kW at 1450 RPM');
    req.fields.diameter = { value: 45, unit: 'mm', provenance: 'ASSUMPTION' };
    const { merged } = mergeRequirements(req, extractRequirements('factor of safety 2'));
    assert.strictEqual(merged.fields.diameter?.provenance, 'ASSUMPTION');
  });

  it('unverified catalog material without user Sy stays missing', () => {
    const req = extractRequirements('75 kW, 1450 RPM, AISI 4140, FoS 2, diameter 45 mm');
    (req.fields.material!.value as MaterialRequirementValue).verified = false;
    finalizeRequirements(req);
    assert.ok(req.missing.includes('material'));
    assert.ok(req.questions.some((q) => /yield/i.test(q)));
  });
});
