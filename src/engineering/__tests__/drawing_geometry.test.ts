import test, { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  computeShaftGeometryModel,
  computeDrawingLayout,
} from '../drawing/drawingGeometry';
import {
  getSheetDimensions,
  calculateOptimalDrawingScale,
} from '../drawing/sheetStandards';
import type { DesignParameters } from '../../types';

describe('2D Drawing Geometric Projection Engine Tests', () => {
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

  it('computes exact parametric shaft geometry model from input parameters', () => {
    const geom = computeShaftGeometryModel(sampleParams);

    assert.strictEqual(geom.totalLength, 320);
    assert.strictEqual(geom.mainDia, 45);
    assert.strictEqual(geom.mainRadius, 22.5);

    // Single-section shaft: no invented journals/gear/keyway proportions.
    assert.strictEqual(geom.stepped, false);
    assert.strictEqual(geom.sections.length, 1);
    assert.strictEqual(geom.sections[0].diameterMm, 45);
    assert.strictEqual(geom.sections[0].lengthMm, 320);
    assert.strictEqual(geom.journalDia, 45);
    assert.strictEqual(geom.journalLength, 0);
    assert.strictEqual(geom.mainLength, 320);
    assert.strictEqual(geom.chamferSize, 0);
    assert.strictEqual(geom.filletRadius, 0);
    assert.strictEqual(geom.keywayWidth, 0);
    assert.strictEqual(geom.keywayDepth, 0);
    assert.strictEqual(geom.gearWidth, 0);
  });

  it('traces explicit stepped sections without invented proportions', () => {
    const geom = computeShaftGeometryModel({
      ...sampleParams,
      sections: [
        { diameterMm: 40, lengthMm: 80 },
        { diameterMm: 50, lengthMm: 240 },
        { diameterMm: 40, lengthMm: 80 },
      ],
    } as DesignParameters);

    assert.strictEqual(geom.stepped, true);
    assert.strictEqual(geom.totalLength, 400);
    assert.strictEqual(geom.mainDia, 50);
    assert.strictEqual(geom.journalDia, 40);
    assert.strictEqual(geom.journalLength, 80);
    assert.strictEqual(geom.rightJournalDia, 40);
    assert.strictEqual(geom.rightJournalLength, 80);
    assert.strictEqual(geom.mainLength, 240);
    assert.deepStrictEqual(
      geom.sections.map((s) => [s.xStartMm, s.xEndMm]),
      [
        [0, 80],
        [80, 320],
        [320, 400],
      ]
    );
  });

  it('calculates optimal ISO drawing scale based on shaft length and sheet bounds', () => {
    // A3 usable width is approx 273 mm
    assert.strictEqual(calculateOptimalDrawingScale(100, 'A3'), '2:1');
    assert.strictEqual(calculateOptimalDrawingScale(250, 'A3'), '1:1');
    assert.strictEqual(calculateOptimalDrawingScale(320, 'A3'), '1:2');
    assert.strictEqual(calculateOptimalDrawingScale(800, 'A3'), '1:5');
    assert.strictEqual(calculateOptimalDrawingScale(1800, 'A3'), '1:10');
  });

  it('generates standard sheet dimensions for A4, A3, and A2 in landscape and portrait', () => {
    const a4Land = getSheetDimensions('A4', 'landscape');
    assert.strictEqual(a4Land.widthMm, 297);
    assert.strictEqual(a4Land.heightMm, 210);
    assert.strictEqual(a4Land.viewBoxWidth, 297 * 4);
    assert.strictEqual(a4Land.viewBoxHeight, 210 * 4);

    const a3Land = getSheetDimensions('A3', 'landscape');
    assert.strictEqual(a3Land.widthMm, 420);
    assert.strictEqual(a3Land.heightMm, 297);

    const a2Port = getSheetDimensions('A2', 'portrait');
    assert.strictEqual(a2Port.widthMm, 420);
    assert.strictEqual(a2Port.heightMm, 594);
  });

  it('aligns orthographic views strictly according to First Angle vs Third Angle projection', () => {
    // First Angle projection: Top view is BELOW Front view (cy_top > cy_front)
    const firstAngleLayout = computeDrawingLayout(sampleParams, 'A3', 'landscape', 'first-angle');
    assert.ok(
      firstAngleLayout.topView.cy > firstAngleLayout.frontView.cy,
      'In First Angle projection, Top view must sit below Front view'
    );
    assert.strictEqual(
      firstAngleLayout.topView.cx,
      firstAngleLayout.frontView.cx,
      'Top view must be horizontally centered and aligned with Front view'
    );

    // Third Angle projection: Top view is ABOVE Front view (cy_top < cy_front)
    const thirdAngleLayout = computeDrawingLayout(sampleParams, 'A3', 'landscape', 'third-angle');
    assert.ok(
      thirdAngleLayout.topView.cy < thirdAngleLayout.frontView.cy,
      'In Third Angle projection, Top view must sit above Front view'
    );
    assert.strictEqual(
      thirdAngleLayout.topView.cx,
      thirdAngleLayout.frontView.cx,
      'Top view must remain horizontally aligned with Front view'
    );

    // Side view / Section A-A must be positioned to the right of Front view
    assert.ok(
      firstAngleLayout.sideView.cx > firstAngleLayout.frontView.cx,
      'Section A-A side view must be positioned to the right of Front view'
    );
  });
});
