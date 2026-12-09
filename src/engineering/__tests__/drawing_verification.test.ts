import test, { describe, it } from 'node:test';
import assert from 'node:assert';
import { runDesignVerification } from '../drawing/drawingVerification';
import type { DesignParameters, Material, AnalysisResult } from '../../types';

describe('9-Point Engineering Design Verification Matrix Tests', () => {
  const validMaterial: Material = {
    id: 'aisi-4140',
    name: 'AISI 4140 Steel',
    category: 'Alloy Steel',
    yieldStrength: 415,
    tensileStrength: 655,
    density: 7850,
    elasticModulus: 210,
    poissonsRatio: 0.29,
    thermalExpansion: 12.3,
    costCategory: 'Medium',
    description: 'High tensile alloy steel',
    verificationStatus: 'verified',
    sourceCitation: 'ASM Handbook Vol. 1 and ASTM A322',
  };

  const validParams: DesignParameters = {
    materialId: 'aisi-4140',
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
  };

  const passingAnalysis: AnalysisResult = {
    shearStress: 28,
    bendingStress: 85,
    vonMisesStress: 155.4,
    equivalentStress: 162.1,
    yieldStrength: 415,
    factorOfSafety: 2.67,
    maxDeflection: 0.12,
    torqueCapacity: 1200,
    fatigueLife: 1e6,
    status: 'pass',
    statusMessage: 'OK',
  };

  it('evaluates supported static checks and leaves drawing and tolerance checks unevaluated without evidence', () => {
    const report = runDesignVerification(validParams, validMaterial, passingAnalysis);

    assert.strictEqual(report.totalChecks, 9);
    assert.strictEqual(report.failedCount, 0);
    assert.strictEqual(report.notCheckedCount, 3);
    assert.strictEqual(report.overallStatus, 'Not checked');
    assert.strictEqual(report.warningCount, 0, 'No warning is present when the explicit temperature basis is the 20°C catalog baseline');

    const categories = report.checks.map((c) => c.category);
    assert.ok(categories.includes('GEOMETRY'));
    assert.ok(categories.includes('DIMENSIONS'));
    assert.ok(categories.includes('INPUTS'));
    assert.ok(categories.includes('MATERIAL'));
    assert.ok(categories.includes('CALCULATIONS'));
    assert.ok(categories.includes('SAFETY_FACTOR'));
    assert.ok(categories.includes('DRAWING'));
    assert.ok(categories.includes('TOLERANCES'));
    assert.ok(categories.includes('WARNINGS'));

    // Check specific results
    const geomCheck = report.checks.find((c) => c.category === 'GEOMETRY')!;
    assert.strictEqual(geomCheck.status, 'Passed');

    const fosCheck = report.checks.find((c) => c.category === 'SAFETY_FACTOR')!;
    assert.strictEqual(fosCheck.status, 'Passed');
    assert.strictEqual(report.checks.find((c) => c.category === 'DRAWING')!.status, 'Not checked');
    assert.strictEqual(report.checks.find((c) => c.category === 'TOLERANCES')!.status, 'Not checked');
    assert.strictEqual(report.checks.find((c) => c.category === 'DIMENSIONS')!.status, 'Not checked');
    assert.strictEqual(report.checks.find((c) => c.category === 'WARNINGS')!.status, 'Passed');
  });

  it('flags warning when slenderness ratio L/D > 40', () => {
    const slenderParams: DesignParameters = {
      ...validParams,
      diameter: 15,
      length: 800, // L/D = 53.3 > 40
    };

    const report = runDesignVerification(slenderParams, validMaterial, passingAnalysis);
    const geomCheck = report.checks.find((c) => c.category === 'GEOMETRY')!;

    assert.strictEqual(geomCheck.status, 'Warning');
    assert.match(geomCheck.message, /High slenderness ratio/);
  });

  it('fails verification when safety factor is below 1.0 (plastic yield failure)', () => {
    const failingAnalysis: AnalysisResult = {
      ...passingAnalysis,
      vonMisesStress: 480,
      factorOfSafety: 0.86,
      status: 'fail',
      statusMessage: 'Safety factor below required limit',
    };

    const report = runDesignVerification(validParams, validMaterial, failingAnalysis);
    const fosCheck = report.checks.find((c) => c.category === 'SAFETY_FACTOR')!;

    assert.strictEqual(fosCheck.status, 'Failed');
    assert.strictEqual(report.overallStatus, 'Failed');
    assert.match(fosCheck.message, /CRITICAL FAILURE/);
  });

  it('marks calculations and safety factor as "Not checked" when analysis has not run', () => {
    const report = runDesignVerification(validParams, validMaterial, null);

    const calcCheck = report.checks.find((c) => c.category === 'CALCULATIONS')!;
    assert.strictEqual(calcCheck.status, 'Not checked');

    const fosCheck = report.checks.find((c) => c.category === 'SAFETY_FACTOR')!;
    assert.strictEqual(fosCheck.status, 'Not checked');

    assert.strictEqual(report.overallStatus, 'Not checked');
  });

  it('fails material check if no certified material is assigned', () => {
    const report = runDesignVerification(validParams, null, passingAnalysis);

    const matCheck = report.checks.find((c) => c.category === 'MATERIAL')!;
    assert.strictEqual(matCheck.status, 'Failed');
    assert.strictEqual(report.overallStatus, 'Failed');
  });
});


describe('Verification must not invent safety or deflection limits', () => {
  const material: Material = {
    id: 'test-steel', name: 'Test Steel', category: 'Alloy Steel', yieldStrength: 500,
    tensileStrength: 700, density: 7800, elasticModulus: 200, poissonsRatio: 0.3,
    thermalExpansion: 12, costCategory: 'Medium', description: 'Test material',
  };
  const analysis: AnalysisResult = {
    shearStress: 20, bendingStress: 30, vonMisesStress: 60, equivalentStress: 60,
    yieldStrength: 500, factorOfSafety: 8.33, maxDeflection: 0.1, torqueCapacity: 1000,
    fatigueLife: 1e6, status: 'pass', statusMessage: 'test result',
  };
  const complete: DesignParameters = {
    materialId: material.id, diameter: 40, length: 400, torque: 200, force: 1000,
    rpm: 1000, safetyFactor: 2, temperature: 20,
    bendingLoadCase: 'simply_supported_midspan_point', deflectionLimitRatio: 1000,
  };

  it('does not apply a 2.0 target FoS when the project has no explicit target', () => {
    const incompleteFoS = { ...complete, safetyFactor: undefined } as unknown as DesignParameters;
    const report = runDesignVerification(incompleteFoS, material, analysis);
    const check = report.checks.find((item) => item.category === 'SAFETY_FACTOR')!;
    assert.strictEqual(check.status, 'Not checked');
    assert.match(check.requiredValue, /explicit positive target/i);
  });

  it('does not apply an L/1000 deflection limit when the project has no explicit limit', () => {
    const report = runDesignVerification({ ...complete, deflectionLimitRatio: undefined }, material, analysis);
    const check = report.checks.find((item) => item.category === 'WARNINGS')!;
    assert.strictEqual(check.status, 'Not checked');
    assert.match(check.requiredValue, /explicit positive deflection/i);
  });

  it('does not report drawing or tolerance compliance without evidence', () => {
    const report = runDesignVerification(complete, material, analysis);
    assert.strictEqual(report.checks.find((item) => item.category === 'DRAWING')!.status, 'Not checked');
    assert.strictEqual(report.checks.find((item) => item.category === 'TOLERANCES')!.status, 'Not checked');
  });

  it('rejects negative and non-finite transverse force in input completeness checks', () => {
    for (const force of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const report = runDesignVerification({ ...complete, force }, material, analysis);
      assert.strictEqual(report.checks.find((item) => item.category === 'INPUTS')!.status, 'Failed');
    }
  });
});


describe('Verification does not substitute visual geometry defaults or unverified materials', () => {
  const completeParams: DesignParameters = {
    materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500,
    rpm: 1450, safetyFactor: 2, temperature: 20,
    bendingLoadCase: 'simply_supported_midspan_point', deflectionLimitRatio: 1000,
  };
  const verifiedMaterial: Material = {
    id: 'aisi-4140', name: 'AISI 4140', category: 'Alloy Steel', yieldStrength: 655,
    tensileStrength: 1020, density: 7850, elasticModulus: 205, poissonsRatio: 0.29,
    costCategory: 'Medium', description: 'Test material',
    verificationStatus: 'verified', sourceCitation: 'ASM Handbook Vol. 1',
  };
  const validAnalysis: AnalysisResult = {
    shearStress: 20, bendingStress: 30, vonMisesStress: 60, equivalentStress: 60,
    yieldStrength: 655, factorOfSafety: 10.9, maxDeflection: 0.1, torqueCapacity: 1000,
    status: 'pass', statusMessage: 'test result',
  };

  it('fails geometry completeness when shaft dimensions are absent instead of using the 45 x 320 visual defaults', () => {
    const missingGeometry = { ...completeParams, diameter: undefined, length: undefined } as unknown as DesignParameters;
    const report = runDesignVerification(missingGeometry, verifiedMaterial, validAnalysis);
    assert.strictEqual(report.checks.find((item) => item.category === 'GEOMETRY')!.status, 'Failed');
    assert.match(report.checks.find((item) => item.category === 'GEOMETRY')!.message, /explicit finite positive/i);
  });

  it('leaves CAD dimensional conformance unevaluated without a CAD artifact and revision evidence', () => {
    const report = runDesignVerification(completeParams, verifiedMaterial, validAnalysis);
    assert.strictEqual(report.checks.find((item) => item.category === 'DIMENSIONS')!.status, 'Not checked');
  });

  it('fails material verification when property provenance is absent', () => {
    const report = runDesignVerification(completeParams, { ...verifiedMaterial, sourceCitation: undefined, verificationStatus: 'unverified' }, validAnalysis);
    assert.strictEqual(report.checks.find((item) => item.category === 'MATERIAL')!.status, 'Failed');
  });

  it('does not mark FoS or deflection as passed when the analysis itself has unresolved warnings', () => {
    const report = runDesignVerification(completeParams, verifiedMaterial, { ...validAnalysis, status: 'warning' });
    assert.strictEqual(report.checks.find((item) => item.category === 'SAFETY_FACTOR')!.status, 'Warning');
    assert.strictEqual(report.checks.find((item) => item.category === 'CALCULATIONS')!.status, 'Warning');
  });
});


describe('Verification input completeness for safety criteria', () => {
  it('fails input verification when target FoS is below 1.0', () => {
    const report = runDesignVerification({
      materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 1000,
      rpm: 1000, safetyFactor: 0.9, temperature: 20,
      bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    }, undefined, undefined);
    assert.strictEqual(report.checks.find((item) => item.category === 'INPUTS')!.status, 'Failed');
  });
});
