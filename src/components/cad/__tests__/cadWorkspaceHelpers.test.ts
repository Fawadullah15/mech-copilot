import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  axialToSectionIndex,
  computeAnchors,
  computeSectionRanges,
  totalShaftLengthMm,
} from '../dimensionLabels';
import {
  canRedo,
  canUndo,
  createHistory,
  pushHistory,
  redoHistory,
  replacePresent,
  undoHistory,
} from '../editorHistory';
import {
  buildGeometryFeatures,
  draftsFromGeometryFeatures,
  validateCadFeatures,
  type CadFeatureDraft,
} from '../cadFeatures';

const SECTIONS = [
  { diameterMm: 45, lengthMm: 120 },
  { diameterMm: 38, lengthMm: 80 },
  { diameterMm: 45, lengthMm: 120 },
];

describe('dimensionLabels.computeAnchors', () => {
  it('produces per-section anchors at midpoints above the surface plus a total label below', () => {
    const anchors = computeAnchors(SECTIONS, 0);
    assert.strictEqual(anchors.length, 4);
    const s0 = anchors.find((a) => a.id === 'section-0')!;
    assert.strictEqual(s0.text, 'Ø45 · L120');
    assert.strictEqual(s0.position.x, 60);
    assert.ok(s0.position.y > 22.5, 'label sits above the section surface');
    const s1 = anchors.find((a) => a.id === 'section-1')!;
    assert.strictEqual(s1.text, 'Ø38 · L80');
    assert.strictEqual(s1.position.x, 160);
    const total = anchors.find((a) => a.id === 'total-length')!;
    assert.strictEqual(total.text, 'Total L 320 mm');
    assert.strictEqual(total.position.x, 160);
    assert.ok(total.position.y < 0, 'total label sits below the axis');
  });

  it('offsets anchors by the axial origin (bbox min X)', () => {
    const anchors = computeAnchors(SECTIONS, 10);
    assert.strictEqual(anchors[0].position.x, 70);
    assert.strictEqual(anchors[3].position.x, 170);
  });

  it('returns no anchors for an empty section list', () => {
    assert.deepStrictEqual(computeAnchors([], 0), []);
  });

  it('section ranges are cumulative and consistent', () => {
    const ranges = computeSectionRanges(SECTIONS);
    assert.deepStrictEqual(
      ranges.map((r) => [r.startMm, r.endMm]),
      [
        [0, 120],
        [120, 200],
        [200, 320],
      ]
    );
    assert.strictEqual(totalShaftLengthMm(SECTIONS), 320);
  });
});

describe('axialToSectionIndex (section picking)', () => {
  it('maps axial coordinates to sections, boundaries to the starting section', () => {
    assert.strictEqual(axialToSectionIndex(SECTIONS, 0), 0);
    assert.strictEqual(axialToSectionIndex(SECTIONS, 119.9), 0);
    assert.strictEqual(axialToSectionIndex(SECTIONS, 120), 1);
    assert.strictEqual(axialToSectionIndex(SECTIONS, 199.9), 1);
    assert.strictEqual(axialToSectionIndex(SECTIONS, 200), 2);
    assert.strictEqual(axialToSectionIndex(SECTIONS, 320), 2);
  });

  it('returns null outside the shaft or for invalid input', () => {
    assert.strictEqual(axialToSectionIndex(SECTIONS, -0.1), null);
    assert.strictEqual(axialToSectionIndex(SECTIONS, 320.1), null);
    assert.strictEqual(axialToSectionIndex(SECTIONS, Number.NaN), null);
    assert.strictEqual(axialToSectionIndex([], 10), null);
  });
});

describe('editorHistory undo/redo', () => {
  it('undoes and redoes edits in order', () => {
    let h = createHistory({ v: 0 });
    assert.strictEqual(canUndo(h), false);
    h = pushHistory(h, { v: 1 });
    h = pushHistory(h, { v: 2 });
    assert.strictEqual(h.present.v, 2);
    h = undoHistory(h);
    assert.strictEqual(h.present.v, 1);
    assert.strictEqual(canRedo(h), true);
    h = undoHistory(h);
    assert.strictEqual(h.present.v, 0);
    assert.strictEqual(canUndo(h), false);
    h = redoHistory(h);
    assert.strictEqual(h.present.v, 1);
    h = redoHistory(h);
    assert.strictEqual(h.present.v, 2);
    assert.strictEqual(canRedo(h), false);
  });

  it('a new edit after undo clears the redo stack', () => {
    let h = createHistory('a');
    h = pushHistory(h, 'b');
    h = undoHistory(h);
    h = pushHistory(h, 'c');
    assert.strictEqual(h.present, 'c');
    assert.strictEqual(canRedo(h), false);
  });

  it('caps the past stack and replacePresent coalesces without growing it', () => {
    let h = createHistory(0, 3);
    for (let i = 1; i <= 6; i++) h = pushHistory(h, i);
    assert.strictEqual(h.past.length, 3);
    assert.deepStrictEqual(h.past, [3, 4, 5]);
    const replaced = replacePresent(h, 99);
    assert.strictEqual(replaced.present, 99);
    assert.deepStrictEqual(replaced.past, [3, 4, 5]);
    const undone = undoHistory(replaced);
    assert.strictEqual(undone.present, 5);
  });

  it('pushing the identical reference is a no-op', () => {
    const value = { v: 1 };
    const h = createHistory(value);
    assert.strictEqual(pushHistory(h, value), h);
  });
});

describe('cadFeatures validation + worker conversion', () => {
  const fillet: CadFeatureDraft = {
    id: 'f1',
    kind: 'fillet',
    boundaryIndex: 1,
    sectionIndex: 0,
    radiusMm: 2,
    sizeMm: 1,
    widthMm: 8,
    depthMm: 2,
    lengthMm: 20,
    offsetMm: 0,
    endStyle: 'square',
  };
  const keyway: CadFeatureDraft = {
    id: 'k1',
    kind: 'keyway',
    boundaryIndex: 1,
    sectionIndex: 0,
    radiusMm: 1,
    sizeMm: 1,
    widthMm: 14,
    depthMm: 3.5,
    lengthMm: 40,
    offsetMm: 10,
    endStyle: 'rounded',
  };

  it('accepts a valid fillet and keyway', () => {
    assert.deepStrictEqual(validateCadFeatures(SECTIONS, [fillet, keyway]), []);
  });

  it('rejects a fillet larger than the shoulder step and a keyway exceeding its section', () => {
    const badFillet = { ...fillet, radiusMm: 10 }; // step is (45-38)/2 = 3.5
    const badKeyway = { ...keyway, offsetMm: 100, lengthMm: 40 }; // 140 > 120
    const errors = validateCadFeatures(SECTIONS, [badFillet, badKeyway]);
    assert.strictEqual(errors.length, 2);
    assert.ok(errors[0].message.includes('radial step'));
    assert.ok(errors[1].message.includes('exceeds section length'));
  });

  it('rejects a shoulder feature where adjacent diameters are equal', () => {
    const flat = [
      { diameterMm: 45, lengthMm: 100 },
      { diameterMm: 45, lengthMm: 100 },
    ];
    const errors = validateCadFeatures(flat, [fillet]);
    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0].message.includes('No shoulder'));
  });

  it('builds worker-shaped features with computed axial positions', () => {
    const built = buildGeometryFeatures(SECTIONS, [fillet, keyway]);
    const f = built[0];
    assert.strictEqual(f.type, 'shoulder_transition');
    assert.strictEqual(f.leftSectionId, 'sec-1');
    assert.strictEqual(f.rightSectionId, 'sec-2');
    assert.strictEqual(f.axialPositionMm, 120);
    assert.strictEqual(f.smallDiameterMm, 38);
    assert.strictEqual(f.largeDiameterMm, 45);
    assert.strictEqual(f.transitionKind, 'fillet');
    assert.strictEqual(f.filletRadiusMm, 2);
    const k = built[1];
    assert.strictEqual(k.type, 'keyway');
    assert.strictEqual(k.sectionId, 'sec-1');
    assert.strictEqual(k.axialStartMm, 10);
    assert.strictEqual(k.endStyle, 'rounded');
  });

  it('round-trips worker features back to editor drafts', () => {
    const built = buildGeometryFeatures(SECTIONS, [fillet, keyway]);
    const drafts = draftsFromGeometryFeatures(SECTIONS, built);
    assert.strictEqual(drafts.length, 2);
    assert.strictEqual(drafts[0].kind, 'fillet');
    assert.strictEqual(drafts[0].boundaryIndex, 1);
    assert.strictEqual(drafts[0].radiusMm, 2);
    assert.strictEqual(drafts[1].kind, 'keyway');
    assert.strictEqual(drafts[1].sectionIndex, 0);
    assert.strictEqual(drafts[1].offsetMm, 10);
    assert.strictEqual(drafts[1].endStyle, 'rounded');
  });
});
