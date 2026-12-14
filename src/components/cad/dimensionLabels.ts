/**
 * Pure helpers for CAD dimension annotations and section picking.
 * All values derive from the actual parametric section definitions —
 * nothing is estimated or invented.
 */

export interface ShaftSectionDims {
  diameterMm: number;
  lengthMm: number;
}

export interface SectionRange {
  index: number;
  diameterMm: number;
  lengthMm: number;
  radiusMm: number;
  /** Axial start relative to the shaft origin (first section start = 0). */
  startMm: number;
  endMm: number;
  midMm: number;
}

export function computeSectionRanges(sections: ShaftSectionDims[]): SectionRange[] {
  const ranges: SectionRange[] = [];
  let cursor = 0;
  sections.forEach((s, index) => {
    const lengthMm = Number(s.lengthMm) || 0;
    const diameterMm = Number(s.diameterMm) || 0;
    ranges.push({
      index,
      diameterMm,
      lengthMm,
      radiusMm: diameterMm / 2,
      startMm: cursor,
      endMm: cursor + lengthMm,
      midMm: cursor + lengthMm / 2,
    });
    cursor += lengthMm;
  });
  return ranges;
}

export function totalShaftLengthMm(sections: ShaftSectionDims[]): number {
  return sections.reduce((sum, s) => sum + (Number(s.lengthMm) || 0), 0);
}

/**
 * Map an axial coordinate (mm from the shaft origin, i.e. the start of
 * section 0) to a section index. Returns null outside the shaft.
 * A point exactly on a boundary belongs to the section starting there,
 * except the final end point which belongs to the last section.
 */
export function axialToSectionIndex(sections: ShaftSectionDims[], xMm: number): number | null {
  if (!Number.isFinite(xMm) || sections.length === 0) return null;
  const ranges = computeSectionRanges(sections);
  const total = ranges[ranges.length - 1].endMm;
  if (xMm < 0 || xMm > total) return null;
  if (xMm === total) return ranges.length - 1;
  for (const r of ranges) {
    if (xMm >= r.startMm && xMm < r.endMm) return r.index;
  }
  return null;
}

export interface DimensionAnchor {
  id: string;
  text: string;
  /** Model-local coordinates (mm). X is the shaft axis. */
  position: { x: number; y: number; z: number };
  kind: 'section' | 'total';
  sectionIndex?: number;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Compute dimension label anchors from section parameters.
 * `axialOriginMm` is the model-local X coordinate where section 0 starts
 * (the tessellation bounding-box min X for generated shafts).
 * Section labels sit above the section surface; the total-length label
 * sits below the axis.
 */
export function computeAnchors(
  sections: ShaftSectionDims[],
  axialOriginMm = 0
): DimensionAnchor[] {
  if (sections.length === 0) return [];
  const ranges = computeSectionRanges(sections);
  const maxRadius = ranges.reduce((m, r) => Math.max(m, r.radiusMm), 0);
  const labelOffset = Math.max(maxRadius * 0.35, 4);

  const anchors: DimensionAnchor[] = ranges.map((r) => ({
    id: `section-${r.index}`,
    text: `Ø${fmt(r.diameterMm)} · L${fmt(r.lengthMm)}`,
    position: {
      x: axialOriginMm + r.midMm,
      y: r.radiusMm + labelOffset,
      z: 0,
    },
    kind: 'section' as const,
    sectionIndex: r.index,
  }));

  const total = ranges[ranges.length - 1].endMm;
  anchors.push({
    id: 'total-length',
    text: `Total L ${fmt(total)} mm`,
    position: {
      x: axialOriginMm + total / 2,
      y: -(maxRadius + labelOffset),
      z: 0,
    },
    kind: 'total',
  });

  return anchors;
}
