/**
 * Pure measurement helpers for the CAD viewport measurement tool.
 * All coordinates and results are in millimetres (the tessellation payload
 * coordinate system); no display scaling is applied here.
 */

export interface MeasurePoint {
  x: number;
  y: number;
  z: number;
}

export interface MeasurementDelta {
  dx: number;
  dy: number;
  dz: number;
  distance: number;
}

/** Straight-line distance between two points, in mm. */
export function distanceMm(a: MeasurePoint, b: MeasurePoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Signed axis deltas (b − a) and the straight-line distance, in mm. */
export function measurementDelta(a: MeasurePoint, b: MeasurePoint): MeasurementDelta {
  return {
    dx: b.x - a.x,
    dy: b.y - a.y,
    dz: b.z - a.z,
    distance: distanceMm(a, b),
  };
}

/** Formats a millimetre value for display, e.g. "123.45 mm". */
export function formatMeasurement(mm: number): string {
  if (!Number.isFinite(mm)) return '— mm';
  return `${mm.toFixed(2)} mm`;
}
