import test, { describe, it } from 'node:test';
import assert from 'node:assert';
import { generateManufacturingSpec } from '../drawing/manufacturingSpecs';
import { computeShaftGeometryModel } from '../drawing/drawingGeometry';
import { calculateShaftLimits } from '../tolerances/iso286Engine';
import type { DesignParameters, Material } from '../../types';

describe('Manufacturing Specification & Process Routing Generator Tests', () => {
  const sampleMaterial: Material = {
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
    designation: 'G41400',
    condition: 'Quenched & Tempered (Q&T)',
  };

  const sampleParams: DesignParameters = {
    materialId: 'aisi-4140',
    diameter: 45,
    length: 320,
    torque: 500,
    force: 2500,
    rpm: 1450,
    safetyFactor: 2.0,
    temperature: 20,
  };

  it('calculates billet stock and finished shaft mass accurately', () => {
    const spec = generateManufacturingSpec(sampleParams, sampleMaterial);

    assert.ok(spec.overallDimensions.roughWeightKg > 0);
    assert.ok(spec.overallDimensions.finishWeightKg > 0);
    assert.ok(
      spec.overallDimensions.roughWeightKg > spec.overallDimensions.finishWeightKg,
      'Rough billet stock must weigh more than finish machined part'
    );
  });

  it('generates standard bearing journal seats with ISO k5 fits and Ra 0.8 µm finish', () => {
    const steppedParams = {
      ...sampleParams,
      sections: [
        { diameterMm: 40, lengthMm: 80 },
        { diameterMm: 45, lengthMm: 160 },
        { diameterMm: 40, lengthMm: 80 },
      ],
    } as typeof sampleParams;
    const spec = generateManufacturingSpec(steppedParams, sampleMaterial);

    assert.strictEqual(spec.bearingSeats.length, 2);
    assert.strictEqual(spec.bearingSeats[0].fitClass, 'ISO k5');
    assert.strictEqual(spec.bearingSeats[0].nominalDiaMm, 40);
    assert.strictEqual(spec.bearingSeats[0].widthMm, 80);
    // Deviations come from the ISO 286 lookup for the actual journal size
    const geom = computeShaftGeometryModel(steppedParams);
    const expectedK5 = calculateShaftLimits(geom.journalDia, 'k5');
    assert.strictEqual(spec.bearingSeats[0].upperDevUm, expectedK5.upperDeviationUm);
    assert.strictEqual(spec.bearingSeats[0].lowerDevUm, expectedK5.lowerDeviationUm);
    assert.strictEqual(spec.bearingSeats[0].surfaceFinishRa, 0.8);

    assert.strictEqual(spec.bearingSeats[1].fitClass, 'ISO k5');
    assert.strictEqual(spec.bearingSeats[1].upperDevUm, expectedK5.upperDeviationUm);
    assert.strictEqual(spec.bearingSeats[1].lowerDevUm, expectedK5.lowerDeviationUm);
    assert.strictEqual(spec.bearingSeats[1].surfaceFinishRa, 0.8);
  });

  it('generates DIN 6885-1 Form A keyway specification with P9 tolerance fit', () => {
    const spec = generateManufacturingSpec(
      { ...sampleParams, keywayWidth: 14, keywayDepth: 5.5, keywayLength: 60 } as typeof sampleParams,
      sampleMaterial
    );

    assert.ok(spec.keyway, 'keyway spec present when a keyway is specified');
    assert.strictEqual(spec.keyway.standard, 'DIN 6885-1 (Parallel Key Form A)');
    assert.strictEqual(spec.keyway.fitClass, 'P9 (Tight Fit)');
    assert.strictEqual(spec.keyway.widthMm, 14);
    assert.strictEqual(spec.keyway.depthMm, 5.5);
  });

  it('omits keyway, gear seat and bearing seats when geometry does not specify them', () => {
    const spec = generateManufacturingSpec(sampleParams, sampleMaterial);
    assert.strictEqual(spec.keyway, null);
    assert.strictEqual(spec.gearSeat, null);
    assert.deepStrictEqual(spec.bearingSeats, []);
  });

  it('provides a 6-stage manufacturing process routing schedule', () => {
    const spec = generateManufacturingSpec(sampleParams, sampleMaterial);

    assert.strictEqual(spec.processRouting.length, 6);
    const steps = spec.processRouting.map((r) => r.step);
    assert.deepStrictEqual(steps, [10, 20, 30, 40, 50, 60]);

    // Check key operations exist
    const ops = spec.processRouting.map((r) => r.operation);
    assert.ok(ops.some((o) => o.includes('Rough Turning')));
    assert.ok(ops.some((o) => o.includes('Heat Treatment')));
    assert.ok(ops.some((o) => o.includes('Keyway Slot Milling')));
    assert.ok(ops.some((o) => o.includes('Precision Cylindrical Grinding')));

    // Grinding step states the k5 deviations from the ISO 286 lookup
    const geom = computeShaftGeometryModel(sampleParams);
    const expectedK5 = calculateShaftLimits(geom.journalDia, 'k5');
    const fmt = (mm: number) => `${mm < 0 ? '-' : '+'}${Math.abs(mm).toFixed(3)}`;
    const grinding = spec.processRouting.find((r) => r.step === 60)!;
    assert.ok(
      grinding.description.includes(
        `k5 (${fmt(expectedK5.upperDeviationMm)}/${fmt(expectedK5.lowerDeviationMm)} mm)`
      ),
      `Grinding description carries lookup deviations: ${grinding.description}`
    );
  });
});
