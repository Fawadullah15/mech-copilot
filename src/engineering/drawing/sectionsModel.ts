export interface ShaftSectionInput {
  diameterMm: number;
  lengthMm: number;
  label?: string;
}

export interface ShaftSectionModelEntry {
  index: number;
  diameterMm: number;
  lengthMm: number;
  radiusMm: number;
  xStartMm: number;
  xEndMm: number;
  label: string;
}

export interface ShaftProfilePoint {
  xMm: number;
  radiusMm: number;
}

export interface ShaftSectionsModel {
  sections: ShaftSectionModelEntry[];
  totalLengthMm: number;
  maxDiameterMm: number;
  minDiameterMm: number;
  profilePoints: ShaftProfilePoint[];
}

function assertPositiveFinite(value: number, field: string, index: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `Invalid shaft section at index ${index}: ${field} must be a finite positive number of millimetres (received ${String(value)}).`
    );
  }
}

export function buildShaftSectionsModel(sections: ShaftSectionInput[]): ShaftSectionsModel {
  if (!Array.isArray(sections) || sections.length === 0) {
    throw new Error('Shaft sections model requires at least one section with diameterMm and lengthMm.');
  }

  const entries: ShaftSectionModelEntry[] = [];
  const profilePoints: ShaftProfilePoint[] = [];
  let xCursor = 0;
  let maxDiameterMm = 0;
  let minDiameterMm = Number.POSITIVE_INFINITY;

  sections.forEach((section, index) => {
    assertPositiveFinite(section?.diameterMm, 'diameterMm', index);
    assertPositiveFinite(section?.lengthMm, 'lengthMm', index);

    const radiusMm = section.diameterMm / 2;
    const xStartMm = xCursor;
    const xEndMm = xCursor + section.lengthMm;

    entries.push({
      index,
      diameterMm: section.diameterMm,
      lengthMm: section.lengthMm,
      radiusMm,
      xStartMm,
      xEndMm,
      label: section.label && section.label.trim() ? section.label.trim() : `Section ${index + 1}`,
    });

    if (index === 0) {
      profilePoints.push({ xMm: xStartMm, radiusMm });
    } else {
      // Vertical step at the section boundary, from the previous radius to this radius.
      profilePoints.push({ xMm: xStartMm, radiusMm });
    }
    profilePoints.push({ xMm: xEndMm, radiusMm });

    maxDiameterMm = Math.max(maxDiameterMm, section.diameterMm);
    minDiameterMm = Math.min(minDiameterMm, section.diameterMm);
    xCursor = xEndMm;
  });

  return {
    sections: entries,
    totalLengthMm: xCursor,
    maxDiameterMm,
    minDiameterMm,
    profilePoints,
  };
}
