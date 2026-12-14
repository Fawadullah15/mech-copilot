import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PdfService, type EngineeringReportData } from '../services/pdfService.ts';

function shaftReport(overrides: Partial<EngineeringReportData> = {}): EngineeringReportData {
  return {
    projectId: 'proj-test-1',
    projectName: 'Transmission Shaft',
    revision: 'R1',
    date: '2026-12-14',
    executiveSummary: {
      objective: 'Size a solid transmission shaft.',
      operatingConditions: '500 Nm at 1450 RPM, radial force 2500 N.',
      materialSummary: 'AISI 4140',
      mainDimensions: 'Dia. 45 mm x 320 mm',
      outcome: 'Preliminary static verification.',
      warnings: [],
    },
    designRequirements: { torqueNm: 500, rpm: 1450, radialForceN: 2500, targetSafetyFactor: 2.0 },
    material: {
      id: 'aisi-4140',
      name: 'AISI 4140',
      standard: 'ASTM A29',
      yieldStrengthMPa: 655,
      tensileStrengthMPa: 1020,
      elasticModulusGPa: 205,
    },
    geometry: {
      totalLengthMm: 320,
      mainDiameterMm: 45,
      journalDiameterMm: 40,
      journalLengthMm: 60,
      shoulderRadiusMm: 2.3,
      keywayDimensions: 'DIN 6885-1 (50mm x 14mm x 5.5mm)',
      sectionCount: 3,
    },
    calculations: {
      powerKW: 75.92,
      torsionalStressMPa: 27.94,
      bendingStressMPa: 22.35,
      equivalentStressMPa: 53.13,
      factorOfSafety: 12.33,
      angleOfTwistDeg: 0.286,
      shearModulusGPa: 79.5,
      maxDeflectionMm: 0.0012,
      allowableDeflectionMm: 0.32,
      deflectionStatus: 'Compliant',
      failureCriterion: 'Von Mises',
      fatigueLife: 'NOT_COMPUTED',
    },
    verification: {
      overallStatus: 'Incomplete',
      passedCount: 3,
      warningCount: 1,
      failedCount: 1,
      checks: [
        {
          name: 'Fatigue validation',
          evaluatedValue: 'NOT_COMPUTED',
          requiredValue: 'Required',
          status: 'Failed',
          standardReference: 'DIN 743',
        },
      ],
    },
    drawing: {
      sheetSize: 'A3 (ISO 5457)',
      scale: '1:1',
      projection: 'First Angle (ISO)',
      views: ['Front Elevation (schematic)', 'Section A-A'],
      dimensionCount: 11,
    },
    conclusion: {
      summary: 'Verification incomplete.',
      limitations: ['Fatigue validation outstanding.'],
      isApprovedForManufacture: false,
    },
    traceability: {
      revisionCode: 'R1',
      analysisRunId: 'run-test-1',
      calculationTimestamp: '2026-12-14T00:00:00Z',
      reportTimestamp: '2026-12-14T00:00:00Z',
    },
    ...overrides,
  };
}

describe('Report integrity (PDF)', () => {
  const svc = new PdfService('/tmp/mech-test-report-integrity');

  it('unapproved report never claims certification and states NOT APPROVED', () => {
    const { buffer } = svc.generateReportPdfBuffer(shaftReport());
    const text = buffer.toString('latin1');
    assert.ok(text.startsWith('%PDF-1.4'));
    assert.ok(text.includes('NOT APPROVED FOR MANUFACTURE'));
    assert.ok(!text.includes('CERTIFIED'), 'PDF must not claim certification');
    assert.ok(!text.includes('Certified for manufacturing release'));
  });

  it('returned hash covers the delivered PDF bytes; printed hash covers report data', () => {
    const report = shaftReport();
    const { buffer, hash, dataHash } = svc.generateReportPdfBuffer(report);
    const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');
    assert.strictEqual(hash, fileHash);
    assert.strictEqual(report.traceability.hash, dataHash);
    const text = buffer.toString('latin1');
    assert.ok(text.includes('Report Data SHA-256'));
    assert.ok(text.includes(dataHash));
    assert.notStrictEqual(dataHash, fileHash);
  });

  it('embeds a drawn shaft elevation, section, and substituted calculation steps', () => {
    const { buffer } = svc.generateReportPdfBuffer(shaftReport());
    const text = buffer.toString('latin1');
    assert.ok(text.includes('FRONT ELEVATION'));
    assert.ok(text.includes('SECTION A-A'));
    assert.ok(text.includes('L = 320.0 mm'));
    assert.ok(text.includes('Dia. 45.0 mm'));
    // drawing operators present (rectangles + paths), not text-only page
    assert.ok(text.includes(' re S'));
    assert.ok(text.includes('M = F*L/4 = 2500*320/4 = 200.0 N*m'));
    assert.ok(text.includes('J = pi*d^4/32 = 402578 mm^4'));
    assert.ok(text.includes('tau_allow'));
    assert.ok(text.includes('phi = T*L/'));
    assert.ok(text.includes('0.286 deg'));
  });

  it('passed static verification is labelled preliminary, still not certified', () => {
    const report = shaftReport({
      verification: { overallStatus: 'Passed', passedCount: 5, warningCount: 0, failedCount: 0, checks: [] },
      conclusion: { summary: 'Static checks passed.', limitations: [], isApprovedForManufacture: true },
    });
    const { buffer } = svc.generateReportPdfBuffer(report);
    const text = buffer.toString('latin1');
    assert.ok(text.includes('STATIC VERIFICATION: PASSED'));
    assert.ok(text.includes('PRELIMINARY'));
    assert.ok(!text.includes('CERTIFIED'));
    assert.ok(text.includes('responsible-engineer sign-off'));
  });

  it('gear report uses ISO 6336 labels and pitch-circle drawing, not shaft labels', () => {
    const report = shaftReport({
      partName: 'External Cylindrical Gear Pair (ISO 6336)',
      geometry: {
        totalLengthMm: 30,
        mainDiameterMm: 166.5,
        journalDiameterMm: 83.25,
        journalLengthMm: 124.875,
        shoulderRadiusMm: 2.5,
        keywayDimensions: 'ea=1.62',
        sectionCount: 2,
      },
      calculations: {
        powerKW: 75.92,
        torsionalStressMPa: 812.4,
        bendingStressMPa: 210.5,
        equivalentStressMPa: 225.0,
        factorOfSafety: 1.42,
        maxDeflectionMm: 0,
        allowableDeflectionMm: 0,
        deflectionStatus: 'Not applicable (gear tooth rating)',
        failureCriterion: 'ISO 6336-2 Pitting & ISO 6336-3 Tooth-Root Bending',
        fatigueLife: 'NOT_COMPUTED',
      },
    });
    const { buffer } = svc.generateReportPdfBuffer(report);
    const text = buffer.toString('latin1');
    assert.ok(text.includes('Contact Stress (sigmaH)'));
    assert.ok(text.includes('PITCH CIRCLES'));
    assert.ok(!text.includes('Torsional Shear Stress'));
    assert.ok(!text.includes('FRONT ELEVATION'));
  });

  it('zero-load factor of safety prints as undefined, never a sentinel', () => {
    const report = shaftReport();
    report.calculations.factorOfSafety = null;
    const { buffer } = svc.generateReportPdfBuffer(report);
    const text = buffer.toString('latin1');
    assert.ok(text.includes('undefined (no load)'));
    assert.ok(!text.includes('999'));
  });
});
