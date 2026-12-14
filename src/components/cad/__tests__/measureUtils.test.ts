import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { distanceMm, formatMeasurement, measurementDelta } from '../measureUtils.ts';

describe('CAD viewport measurement helpers', () => {
  it('computes the 3-4-5 triangle distance as 5 mm', () => {
    const a = { x: 0, y: 0, z: 0 };
    const b = { x: 3, y: 4, z: 0 };
    assert.strictEqual(distanceMm(a, b), 5);
  });

  it('returns zero distance for identical points', () => {
    const p = { x: 12.5, y: -7, z: 42 };
    assert.strictEqual(distanceMm(p, p), 0);
  });

  it('reports signed axis deltas and the 3D distance', () => {
    const a = { x: 10, y: 20, z: 30 };
    const b = { x: 13, y: 24, z: 30 };
    const delta = measurementDelta(a, b);
    assert.strictEqual(delta.dx, 3);
    assert.strictEqual(delta.dy, 4);
    assert.strictEqual(delta.dz, 0);
    assert.strictEqual(delta.distance, 5);
  });

  it('delta direction reverses when points swap', () => {
    const a = { x: 0, y: 0, z: 0 };
    const b = { x: -6, y: 8, z: 0 };
    const forward = measurementDelta(a, b);
    const reverse = measurementDelta(b, a);
    assert.strictEqual(forward.distance, 10);
    assert.strictEqual(reverse.distance, 10);
    assert.strictEqual(forward.dx, -reverse.dx);
    assert.strictEqual(forward.dy, -reverse.dy);
  });

  it('formats measurements in mm with two decimals', () => {
    assert.strictEqual(formatMeasurement(123.456), '123.46 mm');
    assert.strictEqual(formatMeasurement(5), '5.00 mm');
    assert.strictEqual(formatMeasurement(0), '0.00 mm');
  });
});
