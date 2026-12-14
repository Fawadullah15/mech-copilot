import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { validateShaftFeatureModel } from '../../src/engineering/cad/shaftFeatureModel.ts';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { ocpDescribeOptions } from './ocpTestHelper.ts';

describe('Prompt 04: Engineering-Driven Shaft Feature Modeling (Shoulders, Bearing Seats, DIN 6885-1 Keyways, ISO 286 Fits)', () => {
  let server: Server;
  const PORT = 3033;
  const BASE_URL = `http://localhost:${PORT}`;

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(() => {
    server.close();
  });

  beforeEach(() => {
    resetDatabase();
  });

  it('validates bearing catalog, ISO 286 k6 fit deviations, DIN 6885-1 keyways, and rejects constraint violations', () => {
    // 1. Valid multi-feature shaft model
    const validRes = validateShaftFeatureModel({
      schemaVersion: 1,
      geometryType: 'solid_shaft',
      axis: 'X',
      unit: 'mm',
      sourceAnalysisRunId: 'anl-test-1',
      sections: [
        { sectionId: 'sec-left', role: 'bearing_seat', diameterMm: 40, lengthMm: 35, provenance: 'ENGINEERING_SELECTED' },
        { sectionId: 'sec-main', role: 'main_body', diameterMm: 50, lengthMm: 180, provenance: 'USER_PROVIDED' },
        { sectionId: 'sec-right', role: 'bearing_seat', diameterMm: 40, lengthMm: 35, provenance: 'ENGINEERING_SELECTED' },
      ],
      features: [
        {
          featureId: 'bs-left',
          type: 'bearing_seat',
          sectionId: 'sec-left',
          bearingId: 'dgbb-6208',
          fitDesignation: 'k6',
          fitBasis: 'Rotating inner ring load',
          provenance: 'ENGINEERING_SELECTED',
        },
        {
          featureId: 'sh-left',
          type: 'shoulder_transition',
          leftSectionId: 'sec-left',
          rightSectionId: 'sec-main',
          axialPositionMm: 35,
          smallDiameterMm: 40,
          largeDiameterMm: 50,
          transitionKind: 'fillet',
          filletRadiusMm: 2.0,
          provenance: 'USER_PROVIDED',
        },
        {
          featureId: 'kw-main',
          type: 'keyway',
          sectionId: 'sec-main',
          widthMm: 14,
          depthMm: 5.5,
          lengthMm: 70,
          axialStartMm: 80,
          angleDeg: 0,
          endStyle: 'rounded',
          provenance: 'ENGINEERING_SELECTED',
        },
      ],
    });
    assert.strictEqual(validRes.valid, true, JSON.stringify(validRes.errors));
    const bs = validRes.enrichedModel.features.find((f) => f.featureId === 'bs-left') as any;
    assert.strictEqual(bs.bearingDesignation, '6208');
    assert.strictEqual(bs.tolerance.designation, 'k6');
    assert.ok(bs.tolerance.maxDiameterMm > 40.0);
    assert.ok(validRes.warnings.some((w) => w.includes('fatigue')));

    // 2. Reject keyway placed on bearing seat + missing fit
    const badRes = validateShaftFeatureModel({
      schemaVersion: 1,
      geometryType: 'solid_shaft',
      axis: 'X',
      unit: 'mm',
      sourceAnalysisRunId: 'anl-test-1',
      sections: [
        { sectionId: 'sec-left', role: 'bearing_seat', diameterMm: 40, lengthMm: 35, provenance: 'ENGINEERING_SELECTED' },
      ],
      features: [
        {
          featureId: 'bs-left',
          type: 'bearing_seat',
          sectionId: 'sec-left',
          bearingId: 'dgbb-6208',
          fitDesignation: '',
          provenance: 'ENGINEERING_SELECTED',
        },
        {
          featureId: 'kw-bad',
          type: 'keyway',
          sectionId: 'sec-left',
          widthMm: 12,
          depthMm: 5.0,
          lengthMm: 20,
          axialStartMm: 5,
          angleDeg: 0,
          endStyle: 'square',
          provenance: 'USER_PROVIDED',
        },
      ],
    });
    assert.strictEqual(badRes.valid, false);
    const ids = badRes.errors.map((e) => e.constraintId);
    assert.ok(ids.includes('BEARING_FIT_REQUIRED'));
    assert.ok(ids.includes('KEYWAY_CONFLICTS_WITH_BEARING_SEAT'));
  });

  it('generates, validates, persists, and exports STEP/STL for a feature-enhanced shaft (bearing seats + fillet + DIN 6885-1 keyway)', ocpDescribeOptions, async () => {
    const owner = ensureTestOwnerSession();
    const nowIso = new Date().toISOString();

    await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-p4-feat',
        name: 'Feature-Driven Transmission Shaft',
        description: 'Prompt 04 E2E test',
        type: 'Shaft Design',
        status: 'Active',
        progress: 70,
        lastModified: nowIso,
        created: nowIso,
        parameters: {
          diameter: 50,
          length: 250,
          torque: 500,
          force: 2000,
          rpm: 1450,
          safetyFactor: 2.0,
          materialId: 'aisi-4140',
        },
        tags: ['prompt04'],
      }),
    });

    const anlRes = await fetch(`${BASE_URL}/api/projects/proj-p4-feat/analyses`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(anlRes.status, 201);
    const run = await anlRes.json();

    // Generate feature-enhanced CAD model
    const genRes = await fetch(`${BASE_URL}/api/projects/proj-p4-feat/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: run.id,
        wait: true,
        geometrySpec: {
          schemaVersion: 1,
          geometryType: 'solid_shaft',
          axis: 'X',
          unit: 'mm',
          sections: [
            { sectionId: 'sec-1', role: 'bearing_seat', diameterMm: 40, lengthMm: 35, provenance: 'ENGINEERING_SELECTED' },
            { sectionId: 'sec-2', role: 'main_body', diameterMm: 50, lengthMm: 180, provenance: 'USER_PROVIDED' },
            { sectionId: 'sec-3', role: 'bearing_seat', diameterMm: 40, lengthMm: 35, provenance: 'ENGINEERING_SELECTED' },
          ],
          features: [
            {
              featureId: 'bs-left',
              type: 'bearing_seat',
              sectionId: 'sec-1',
              bearingId: 'dgbb-6208',
              fitDesignation: 'k6',
              provenance: 'ENGINEERING_SELECTED',
            },
            {
              featureId: 'sh-left',
              type: 'shoulder_transition',
              leftSectionId: 'sec-1',
              rightSectionId: 'sec-2',
              axialPositionMm: 35,
              smallDiameterMm: 40,
              largeDiameterMm: 50,
              transitionKind: 'fillet',
              filletRadiusMm: 2.0,
              provenance: 'USER_PROVIDED',
            },
            {
              featureId: 'kw-main',
              type: 'keyway',
              sectionId: 'sec-2',
              widthMm: 14,
              depthMm: 5.5,
              lengthMm: 70,
              axialStartMm: 80,
              angleDeg: 0,
              endStyle: 'rounded',
              provenance: 'ENGINEERING_SELECTED',
            },
          ],
        },
      }),
    });
    assert.strictEqual(genRes.status, 201);
    const model = await genRes.json();
    assert.strictEqual(model.revisionCode, 'CAD-REV-1');
    assert.strictEqual(model.validationStatus, 'VALIDATED');
    assert.strictEqual(model.validationReport.solidCount, 1);
    assert.strictEqual(model.validationReport.stepExport.reimportVerified, true);
    assert.strictEqual(model.validationReport.stlExport.roundTripVerified, true);
    assert.ok(model.stlDownloadUrl?.endsWith('/stl'));
    assert.strictEqual(model.validationReport.featureResults.length, 3);
    assert.strictEqual(model.geometrySpec.sections[0].tolerance.designation, 'k6');
    assert.strictEqual(model.geometrySpec.sections[0].bearingRef.designation, '6208');

    // STEP download check
    const stepRes = await fetch(`${BASE_URL}/api/projects/proj-p4-feat/cad-models/${model.id}/step`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(stepRes.status, 200);
    const stepBody = await stepRes.text();
    assert.ok(stepBody.includes('ISO-10303-21;'));

    // STL download check (verified binary STL from the same B-rep solid)
    const stlRes = await fetch(`${BASE_URL}/api/projects/proj-p4-feat/cad-models/${model.id}/stl`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(stlRes.status, 200);
    assert.strictEqual(stlRes.headers.get('X-Content-Checksum'), model.stlChecksum);
    const stlBuffer = Buffer.from(await stlRes.arrayBuffer());
    assert.strictEqual(stlBuffer.length, 84 + 50 * model.validationReport.stlExport.triangleCount);

    // Reject feature constraint violation (keyway crossing shoulder) -> 400 FEATURE_CONSTRAINT_VIOLATION
    const badGenRes = await fetch(`${BASE_URL}/api/projects/proj-p4-feat/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: run.id,
        geometrySpec: {
          schemaVersion: 1,
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [
            { sectionId: 'sec-1', diameterMm: 40, lengthMm: 35, provenance: 'USER_PROVIDED' },
            { sectionId: 'sec-2', diameterMm: 50, lengthMm: 180, provenance: 'USER_PROVIDED' },
          ],
          features: [
            {
              featureId: 'kw-cross',
              type: 'keyway',
              sectionId: 'sec-2',
              widthMm: 14,
              depthMm: 5.5,
              lengthMm: 60,
              axialStartMm: 10, // crosses shoulder at 35
              angleDeg: 0,
              endStyle: 'square',
              provenance: 'USER_PROVIDED',
            },
          ],
        },
      }),
    });
    assert.strictEqual(badGenRes.status, 400);
    const badBody = await badGenRes.json();
    assert.strictEqual(badBody.code, 'FEATURE_CONSTRAINT_VIOLATION');
  });
});
