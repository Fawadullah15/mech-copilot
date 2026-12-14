import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateHoleLimits } from '../tolerances/iso286Engine';

/**
 * Hole fundamental deviations via the ISO 286-1 mirror rule, checked
 * against published ISO 286-2 limit values (µm) for Ø40 (30–50 step):
 *  P9: ES -26, EI -88 · P7: ES -17, EI -42 · K7: ES +7, EI -18
 *  G7: ES +34, EI +9 · H7: ES +25, EI 0
 */
describe('ISO 286 hole mirror-rule limits', () => {
  it('P9 at 40 mm gives ES -26 µm, EI -88 µm', () => {
    const r = calculateHoleLimits(40, 'P9');
    assert.strictEqual(r.upperDeviationUm, -26);
    assert.strictEqual(r.lowerDeviationUm, -88);
    assert.strictEqual(r.maxDimensionMm, 39.974);
    assert.strictEqual(r.minDimensionMm, 39.912);
  });

  it('P7 at 40 mm applies the Δ correction: ES -17 µm, EI -42 µm', () => {
    const r = calculateHoleLimits(40, 'P7');
    assert.strictEqual(r.upperDeviationUm, -17);
    assert.strictEqual(r.lowerDeviationUm, -42);
  });

  it('K7 at 40 mm gives ES +7 µm, EI -18 µm', () => {
    const r = calculateHoleLimits(40, 'K7');
    assert.strictEqual(r.upperDeviationUm, 7);
    assert.strictEqual(r.lowerDeviationUm, -18);
  });

  it('G7 at 40 mm gives ES +34 µm, EI +9 µm', () => {
    const r = calculateHoleLimits(40, 'G7');
    assert.strictEqual(r.upperDeviationUm, 34);
    assert.strictEqual(r.lowerDeviationUm, 9);
  });

  it('H7 at 40 mm remains the basic hole: ES +25 µm, EI 0', () => {
    const r = calculateHoleLimits(40, 'H7');
    assert.strictEqual(r.upperDeviationUm, 25);
    assert.strictEqual(r.lowerDeviationUm, 0);
  });

  it('unsupported hole letters still throw instead of inventing values', () => {
    assert.throws(() => calculateHoleLimits(40, 'ZC9'));
    assert.throws(() => calculateHoleLimits(40, 'A9'));
  });
});
