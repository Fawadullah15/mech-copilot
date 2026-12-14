import test, { describe, it } from 'node:test';
import assert from 'node:assert';
import { computeDrawingLayout } from '../drawing/drawingGeometry';
import { generateDrawingDimensions } from '../drawing/dimensionGenerator';
import { calculateHoleLimits, calculateShaftLimits } from '../tolerances/iso286Engine';
import type { DesignParameters } from '../../types';

describe('2D Drawing Dimension Associativity & Generator Tests', () => {
  const sampleParams: DesignParameters = {
    materialId: 'aisi-4140',
    diameter: 50,
    length: 400,
    torque: 600,
    force: 3000,
    rpm: 1200,
    safetyFactor: 2.5,
    temperature: 20,
  };

  it('generates fully associative dimensions derived from input parameters without hardcoding', () => {
    const layout = computeDrawingLayout(sampleParams, 'A3', 'landscape', 'first-angle');
    const dimensions = generateDrawingDimensions(layout, sampleParams);

    assert.ok(dimensions.length >= 8, 'Must generate full technical dimension suite');

    // 1. Overall Length Dimension
    const totalLenDim = dimensions.find((d) => d.id === 'dim-total-length');
    assert.ok(totalLenDim, 'Overall length dimension exists');
    assert.strictEqual(totalLenDim.nominalValue, 400);
    assert.strictEqual(totalLenDim.parameterKey, 'length');
    assert.strictEqual(totalLenDim.editable, true);
    assert.strictEqual(totalLenDim.dimensionType, 'linear-length');

    // 2. Main Diameter Dimension
    const mainDiaDim = dimensions.find((d) => d.id === 'dim-main-dia');
    assert.ok(mainDiaDim, 'Main diameter dimension exists');
    assert.strictEqual(mainDiaDim.nominalValue, 50);
    assert.strictEqual(mainDiaDim.parameterKey, 'diameter');
    assert.strictEqual(mainDiaDim.editable, true);
    assert.strictEqual(mainDiaDim.dimensionType, 'diameter');

    // 3. Left Bearing Journal (k5 fit) — deviations from the ISO 286 lookup
    const leftJournalDim = dimensions.find((d) => d.id === 'dim-left-journal-dia');
    assert.ok(leftJournalDim, 'Left journal dimension exists');
    assert.strictEqual(leftJournalDim.nominalValue, 45); // 90% of 50mm
    assert.strictEqual(leftJournalDim.fitTolerance, 'k5');
    const expectedK5 = calculateShaftLimits(45, 'k5');
    assert.strictEqual(leftJournalDim.upperDevMm, expectedK5.upperDeviationMm);
    assert.strictEqual(leftJournalDim.lowerDevMm, expectedK5.lowerDeviationMm);

    const rightJournalDim = dimensions.find((d) => d.id === 'dim-right-journal-dia');
    assert.ok(rightJournalDim, 'Right journal dimension exists');
    assert.strictEqual(rightJournalDim.upperDevMm, expectedK5.upperDeviationMm);
    assert.strictEqual(rightJournalDim.lowerDevMm, expectedK5.lowerDeviationMm);

    // 4. Keyway Dimension (DIN 6885-1 P9) — deviations from the ISO 286 lookup
    const keywayDim = dimensions.find((d) => d.id === 'dim-keyway-width');
    assert.ok(keywayDim, 'Keyway width dimension exists');
    assert.strictEqual(keywayDim.fitTolerance, 'P9');
    assert.strictEqual(keywayDim.nominalValue, 12.5); // 25% of 50mm
    let expectedP9: ReturnType<typeof calculateHoleLimits> | null = null;
    try {
      expectedP9 = calculateHoleLimits(12.5, 'P9');
    } catch {
      expectedP9 = null;
    }
    if (expectedP9) {
      assert.strictEqual(keywayDim.upperDevMm, expectedP9.upperDeviationMm);
      assert.strictEqual(keywayDim.lowerDevMm, expectedP9.lowerDeviationMm);
    } else {
      // Outside the verified lookup range: deviations omitted, never constants
      assert.strictEqual(keywayDim.upperDevMm, undefined);
      assert.strictEqual(keywayDim.lowerDevMm, undefined);
      assert.ok(keywayDim.label.includes('ISO 286 lookup unavailable for this size'));
    }
  });

  it('dynamically adapts dimensions when design parameters change', () => {
    const updatedParams: DesignParameters = {
      ...sampleParams,
      diameter: 65,
      length: 550,
    };

    const layout = computeDrawingLayout(updatedParams, 'A3', 'landscape', 'first-angle');
    const dimensions = generateDrawingDimensions(layout, updatedParams);

    const totalLenDim = dimensions.find((d) => d.id === 'dim-total-length')!;
    assert.strictEqual(totalLenDim.nominalValue, 550);

    const mainDiaDim = dimensions.find((d) => d.id === 'dim-main-dia')!;
    assert.strictEqual(mainDiaDim.nominalValue, 65);

    const leftJournalDim = dimensions.find((d) => d.id === 'dim-left-journal-dia')!;
    assert.strictEqual(leftJournalDim.nominalValue, 58.5); // 90% of 65mm
    // Deviations follow the lookup for the new size step, not a constant
    const expectedK5 = calculateShaftLimits(58.5, 'k5');
    assert.strictEqual(leftJournalDim.upperDevMm, expectedK5.upperDeviationMm);
    assert.strictEqual(leftJournalDim.lowerDevMm, expectedK5.lowerDeviationMm);
  });
});
