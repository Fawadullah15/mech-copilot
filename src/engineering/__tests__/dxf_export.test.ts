import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildShaftSectionsModel } from '../drawing/sectionsModel';
import { generateShaftDxf, parseShaftDxf } from '../drawing/dxfExport';

describe('Shaft sections model and DXF export', () => {
  const sections = [
    { diameterMm: 45, lengthMm: 120 },
    { diameterMm: 38, lengthMm: 80 },
    { diameterMm: 45, lengthMm: 120 },
  ];

  it('builds a stepped sections model with cumulative positions and profile points', () => {
    const model = buildShaftSectionsModel(sections);
    assert.strictEqual(model.totalLengthMm, 320);
    assert.strictEqual(model.maxDiameterMm, 45);
    assert.strictEqual(model.minDiameterMm, 38);
    assert.strictEqual(model.sections.length, 3);
    assert.strictEqual(model.sections[0].radiusMm, 22.5);
    assert.strictEqual(model.sections[1].xStartMm, 120);
    assert.strictEqual(model.sections[1].xEndMm, 200);
    assert.strictEqual(model.sections[2].xEndMm, 320);
    // Profile steps at both boundaries.
    assert.ok(model.profilePoints.some((p) => p.xMm === 120 && p.radiusMm === 19));
    assert.ok(model.profilePoints.some((p) => p.xMm === 200 && p.radiusMm === 22.5));
  });

  it('round-trips DXF: units, profile extents, step lines, and dimension texts', () => {
    const model = buildShaftSectionsModel(sections);
    const dxf = generateShaftDxf(model, { title: 'Test Shaft', materialName: 'AISI 4140', revision: 'v1.0' });
    const parsed = parseShaftDxf(dxf);

    assert.strictEqual(parsed.insUnits, 4);
    const profileLines = parsed.lines.filter((l) => l.layer === 'PROFILE');
    assert.ok(profileLines.length > 0);
    const maxX = Math.max(...profileLines.flatMap((l) => [l.x1, l.x2]));
    const maxAbsY = Math.max(...profileLines.flatMap((l) => [Math.abs(l.y1), Math.abs(l.y2)]));
    assert.strictEqual(maxX, 320);
    assert.strictEqual(maxAbsY, 22.5);
    // Vertical step lines at x=120 and x=200.
    assert.ok(profileLines.some((l) => l.x1 === 120 && l.x2 === 120 && l.y1 !== l.y2));
    assert.ok(profileLines.some((l) => l.x1 === 200 && l.x2 === 200 && l.y1 !== l.y2));

    const texts = parsed.texts.map((t) => t.text);
    assert.ok(texts.includes('%%C45'), `expected %%C45 in ${JSON.stringify(texts)}`);
    assert.ok(texts.includes('%%C38'), `expected %%C38 in ${JSON.stringify(texts)}`);
    assert.ok(texts.some((t) => t.includes('320')), 'overall length 320 present');
    assert.ok(texts.includes('120') && texts.includes('80'), 'per-section lengths present');
    assert.ok(texts.some((t) => t.includes('Units: mm')));
    assert.ok(texts.some((t) => t.includes('Preliminary drawing generated from user-provided section geometry')));
  });

  it('rejects invalid sections instead of substituting defaults', () => {
    assert.throws(() => buildShaftSectionsModel([]), /at least one section/);
    assert.throws(() => buildShaftSectionsModel([{ diameterMm: 0, lengthMm: 100 }]), /diameterMm/);
    assert.throws(() => buildShaftSectionsModel([{ diameterMm: 45, lengthMm: -5 }]), /lengthMm/);
    assert.throws(() => buildShaftSectionsModel([{ diameterMm: Number.NaN, lengthMm: 100 }]), /diameterMm/);
    assert.throws(() => buildShaftSectionsModel([{ diameterMm: 45, lengthMm: Number.POSITIVE_INFINITY }]), /lengthMm/);
  });
});
