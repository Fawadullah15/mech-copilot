import type { DesignParameters } from '../../types';
import type {
  DrawingSheetSize,
  DrawingOrientation,
  ProjectionAngle,
  SheetDimensions,
} from './types';
import { getSheetDimensions, calculateOptimalDrawingScale } from './sheetStandards';

export interface ShaftDrawingSection {
  diameterMm: number;
  lengthMm: number;
  xStartMm: number;
  xEndMm: number;
}

export interface ShaftGeometryModel {
  totalLength: number;
  mainDia: number;
  mainRadius: number;
  journalDia: number;
  journalRadius: number;
  journalLength: number;
  rightJournalDia: number;
  rightJournalRadius: number;
  rightJournalLength: number;
  mainLength: number;
  chamferSize: number;
  filletRadius: number;
  gearDia: number;
  gearRadius: number;
  gearWidth: number;
  keywayWidth: number;
  keywayDepth: number;
  keywayLength: number;
  bearingOuterDia: number;
  bearingWidth: number;
  /** Actual parametric sections the drawing traces (never ratio-derived). */
  sections: ShaftDrawingSection[];
  /** True when the model came from explicit multi-section geometry. */
  stepped: boolean;
}

export function computeShaftGeometryModel(params: DesignParameters): ShaftGeometryModel {
  // The drawing model traces ACTUAL parametric geometry only. Sections come
  // from params.sections when provided (CAD geometrySpec / shaft_design
  // runs); otherwise the shaft is a single section of diameter x length.
  // No journal/gear/keyway proportions are invented: features appear only
  // when the parameters specify them.
  const rawSections = (params as any)?.sections;
  const parsedSections: Array<{ diameterMm: number; lengthMm: number }> = Array.isArray(rawSections)
    ? rawSections
        .map((s: any) => ({
          diameterMm: Number(s?.diameterMm ?? s?.diameter),
          lengthMm: Number(s?.lengthMm ?? s?.length),
        }))
        .filter((s) => Number.isFinite(s.diameterMm) && s.diameterMm > 0 && Number.isFinite(s.lengthMm) && s.lengthMm > 0)
    : [];

  const singleDia = Number(params.diameter);
  const singleLen = Number(params.length);
  const baseSections =
    parsedSections.length > 0
      ? parsedSections
      : [
          {
            diameterMm: Number.isFinite(singleDia) && singleDia > 0 ? singleDia : 0,
            lengthMm: Number.isFinite(singleLen) && singleLen > 0 ? singleLen : 0,
          },
        ];

  let cursor = 0;
  const sections: ShaftDrawingSection[] = baseSections.map((s) => {
    const sec = { diameterMm: s.diameterMm, lengthMm: s.lengthMm, xStartMm: cursor, xEndMm: cursor + s.lengthMm };
    cursor += s.lengthMm;
    return sec;
  });

  const totalLength = sections.reduce((sum, s) => sum + s.lengthMm, 0);
  const mainDia = sections.reduce((max, s) => Math.max(max, s.diameterMm), 0);
  const stepped = sections.length > 1;
  const first = sections[0];
  const last = sections[sections.length - 1];

  const journalDia = stepped ? first.diameterMm : mainDia;
  const journalLength = stepped ? first.lengthMm : 0;
  const rightJournalDia = stepped ? last.diameterMm : mainDia;
  const rightJournalLength = stepped ? last.lengthMm : 0;
  const mainLength = Math.max(0, totalLength - journalLength - rightJournalLength);

  const numOr0 = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const gearDiaParam = numOr0((params as any)?.gearDiameter ?? (params as any)?.gearDia);
  const gearWidth = numOr0((params as any)?.gearWidth);
  const gearDia = gearWidth > 0 && gearDiaParam > 0 ? gearDiaParam : mainDia;

  return {
    totalLength,
    mainDia,
    mainRadius: mainDia / 2,
    journalDia,
    journalRadius: journalDia / 2,
    journalLength,
    rightJournalDia,
    rightJournalRadius: rightJournalDia / 2,
    rightJournalLength,
    mainLength,
    chamferSize: numOr0((params as any)?.chamferSize),
    filletRadius: numOr0((params as any)?.filletRadius),
    gearDia,
    gearRadius: gearDia / 2,
    gearWidth,
    keywayWidth: numOr0((params as any)?.keywayWidth),
    keywayDepth: numOr0((params as any)?.keywayDepth),
    keywayLength: numOr0((params as any)?.keywayLength),
    bearingOuterDia: journalDia,
    bearingWidth: 0,
    sections,
    stepped,
  };
}

export interface ViewLayoutPosition {
  cx: number; // View center X in canvas units
  cy: number; // View center Y in canvas units
  originX: number; // Left edge of shaft in canvas units
  originY: number; // Centerline Y in canvas units
  scale: number; // Scale ratio (canvas units per mm)
}

export interface DrawingLayout {
  sheet: SheetDimensions;
  scaleLabel: string;
  scaleFactor: number;
  model: ShaftGeometryModel;
  frontView: ViewLayoutPosition;
  topView: ViewLayoutPosition;
  sideView: ViewLayoutPosition;
  isometricView: {
    cx: number;
    cy: number;
    scale: number;
  };
}

export function computeDrawingLayout(
  params: DesignParameters,
  sheetSize: DrawingSheetSize = 'A3',
  orientation: DrawingOrientation = 'landscape',
  projection: ProjectionAngle = 'first-angle'
): DrawingLayout {
  const sheet = getSheetDimensions(sheetSize, orientation);
  const model = computeShaftGeometryModel(params);
  const scaleLabel = calculateOptimalDrawingScale(model.totalLength, sheetSize);

  // Convert scale label (e.g. "1:1", "1:2", "2:1") to multiplier
  let scaleRatio = 1.0;
  if (scaleLabel === '2:1') scaleRatio = 2.0;
  else if (scaleLabel === '1:1') scaleRatio = 1.0;
  else if (scaleLabel === '1:2') scaleRatio = 0.5;
  else if (scaleLabel === '1:5') scaleRatio = 0.2;
  else if (scaleLabel === '1:10') scaleRatio = 0.1;

  // 1 mm on paper = 4.0 viewBox units * scaleRatio
  const scaleFactor = 4.0 * scaleRatio;

  // Margin buffer in viewBox units
  const margin = sheet.marginMm * 4.0;
  const usableW = sheet.viewBoxWidth - margin * 2;
  const usableH = sheet.viewBoxHeight - margin * 2;

  // Layout distribution
  // Front View sits in upper-middle
  const frontCx = margin + usableW * 0.40;
  const frontCy = margin + usableH * 0.38;
  const frontOriginX = frontCx - (model.totalLength / 2) * scaleFactor;
  const frontOriginY = frontCy;

  // Top View:
  // In First Angle projection: Top view is placed BELOW the Front view
  // In Third Angle projection: Top view is placed ABOVE the Front view
  const verticalOffset = Math.max(160, (model.gearDia + 50) * scaleFactor);
  const topCy = projection === 'first-angle' ? frontCy + verticalOffset : frontCy - verticalOffset;
  const topCx = frontCx;
  const topOriginX = frontOriginX;
  const topOriginY = topCy;

  // Side View (Section A-A):
  // Placed to the right of Front View
  const sideCx = Math.min(sheet.viewBoxWidth - margin - 220, frontCx + (model.totalLength / 2 + model.gearDia) * scaleFactor + 80);
  const sideCy = frontCy;
  const sideOriginX = sideCx;
  const sideOriginY = sideCy;

  // Isometric reference view:
  // Placed in upper right quadrant above the title block
  const isoCx = sheet.viewBoxWidth - margin - 180;
  const isoCy = margin + 140;
  const isoScale = Math.min(1.2, scaleFactor * 0.7);

  return {
    sheet,
    scaleLabel,
    scaleFactor,
    model,
    frontView: {
      cx: frontCx,
      cy: frontCy,
      originX: frontOriginX,
      originY: frontOriginY,
      scale: scaleFactor,
    },
    topView: {
      cx: topCx,
      cy: topCy,
      originX: topOriginX,
      originY: topOriginY,
      scale: scaleFactor,
    },
    sideView: {
      cx: sideCx,
      cy: sideCy,
      originX: sideOriginX,
      originY: sideOriginY,
      scale: scaleFactor,
    },
    isometricView: {
      cx: isoCx,
      cy: isoCy,
      scale: isoScale,
    },
  };
}
