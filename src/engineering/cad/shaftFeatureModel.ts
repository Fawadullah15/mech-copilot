import { STANDARD_BEARING_CATALOG } from '../bearings/catalogData';
import { STANDARD_DIN_6885_KEYS } from '../connections/keyEngine';
import { calculateShaftLimits } from '../tolerances/iso286Engine';

export type FeatureDimensionProvenance =
  | 'USER_PROVIDED'
  | 'IMPORTED'
  | 'CONFIRMED_ASSUMPTION'
  | 'ENGINEERING_SELECTED';

export type ShaftSectionRole =
  | 'bearing_seat'
  | 'main_body'
  | 'gear_seat'
  | 'journal'
  | 'overhang';

export interface Iso286ToleranceMetadata {
  nominalMm: number;
  designation: string;
  upperDeviationMm: number;
  lowerDeviationMm: number;
  maxDiameterMm: number;
  minDiameterMm: number;
  standard: string;
  fitBasis?: string;
}

export interface ShaftSectionSpec {
  sectionId: string;
  role?: ShaftSectionRole;
  diameterMm: number;
  lengthMm: number;
  provenance: FeatureDimensionProvenance;
  tolerance?: Iso286ToleranceMetadata;
  bearingRef?: {
    bearingId: string;
    designation: string;
    boreMm: number;
    widthMm: number;
    standard: string;
  };
}

export interface ShoulderTransitionFeature {
  featureId: string;
  type: 'shoulder_transition';
  leftSectionId: string;
  rightSectionId: string;
  axialPositionMm: number;
  smallDiameterMm: number;
  largeDiameterMm: number;
  transitionKind: 'sharp' | 'fillet' | 'chamfer';
  filletRadiusMm?: number;
  chamferSizeMm?: number;
  provenance: FeatureDimensionProvenance;
  sourceReference?: string;
}

export interface BearingSeatFeature {
  featureId: string;
  type: 'bearing_seat';
  sectionId: string;
  bearingId: string;
  bearingDesignation?: string;
  boreMm?: number;
  bearingWidthMm?: number;
  seatLengthMm?: number;
  axialStartMm?: number;
  axialEndMm?: number;
  fitDesignation: string;
  fitBasis?: string;
  tolerance?: Iso286ToleranceMetadata;
  provenance: FeatureDimensionProvenance;
  sourceReference?: string;
}

export interface KeywayFeature {
  featureId: string;
  type: 'keyway';
  sectionId: string;
  widthMm: number;
  depthMm: number;
  lengthMm: number;
  axialStartMm: number;
  angleDeg: number;
  endStyle: 'square' | 'rounded';
  standard?: string;
  keyCalculationRef?: string;
  provenance: FeatureDimensionProvenance;
}

export type ShaftFeature =
  | ShoulderTransitionFeature
  | BearingSeatFeature
  | KeywayFeature;

export interface ShaftFeatureModel {
  schemaVersion: number;
  geometryType: 'solid_shaft';
  axis: 'X';
  unit: 'mm';
  sourceAnalysisRunId: string;
  sections: ShaftSectionSpec[];
  features: ShaftFeature[];
  engineeringReferences?: {
    keyAnalysisIds?: string[];
    bearingReferences?: string[];
    toleranceReferences?: string[];
    fitAnalysisIds?: string[];
  };
}

export interface FeatureConstraintViolation {
  featureId: string;
  constraintId: string;
  actualValue: string;
  expectedCondition: string;
  rationale: string;
  recommendedAction: string;
}

export interface FeatureModelValidationResult {
  valid: boolean;
  errors: FeatureConstraintViolation[];
  warnings: string[];
  enrichedModel: ShaftFeatureModel;
  sectionIntervals: Record<string, { startMm: number; endMm: number; diameterMm: number; lengthMm: number }>;
  totalLengthMm: number;
  maxDiameterMm: number;
  minDiameterMm: number;
}

const ALLOWED_PROVENANCE = new Set<string>([
  'USER_PROVIDED',
  'IMPORTED',
  'CONFIRMED_ASSUMPTION',
  'ENGINEERING_SELECTED',
]);

/**
 * Deterministically validates a ShaftFeatureModel against geometric, bearing catalog,
 * ISO 286 tolerance, and DIN 6885-1 keyway constraints without inventing missing dimensions.
 */
export function validateShaftFeatureModel(model: ShaftFeatureModel): FeatureModelValidationResult {
  const errors: FeatureConstraintViolation[] = [];
  const warnings: string[] = [];

  if (!model || model.geometryType !== 'solid_shaft' || model.unit !== 'mm') {
    errors.push({
      featureId: 'model',
      constraintId: 'MODEL_HEADER_INVALID',
      actualValue: `${model?.geometryType}/${model?.unit}`,
      expectedCondition: 'geometryType="solid_shaft" and unit="mm"',
      rationale: 'Only solid_shaft models in millimetres are supported.',
      recommendedAction: 'Specify geometryType="solid_shaft" and unit="mm".',
    });
  }

  const sections = Array.isArray(model?.sections) ? model.sections : [];
  if (sections.length === 0) {
    errors.push({
      featureId: 'model',
      constraintId: 'SECTIONS_EMPTY',
      actualValue: '0 sections',
      expectedCondition: '>= 1 cylindrical shaft section',
      rationale: 'A shaft model requires at least one explicit cylindrical section.',
      recommendedAction: 'Provide at least one shaft section with diameterMm, lengthMm, and provenance.',
    });
  }

  const sectionIntervals: Record<string, { startMm: number; endMm: number; diameterMm: number; lengthMm: number }> = {};
  const enrichedSections: ShaftSectionSpec[] = [];
  let xCursor = 0;
  let maxD = 0;
  let minD = Infinity;

  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    const sid = s?.sectionId?.trim() || `sec-${i + 1}`;
    if (sectionIntervals[sid]) {
      errors.push({
        featureId: sid,
        constraintId: 'DUPLICATE_SECTION_ID',
        actualValue: sid,
        expectedCondition: 'Unique sectionId per section',
        rationale: 'Features reference parent sections by unique sectionId.',
        recommendedAction: 'Assign unique sectionId values to all shaft sections.',
      });
    }
    if (!Number.isFinite(s?.diameterMm) || s.diameterMm <= 0) {
      errors.push({
        featureId: sid,
        constraintId: 'SECTION_DIAMETER_POSITIVE',
        actualValue: String(s?.diameterMm),
        expectedCondition: 'diameterMm > 0 (finite)',
        rationale: 'Cylindrical shaft diameter must be strictly positive.',
        recommendedAction: 'Provide a positive nominal diameterMm.',
      });
    }
    if (!Number.isFinite(s?.lengthMm) || s.lengthMm <= 0) {
      errors.push({
        featureId: sid,
        constraintId: 'SECTION_LENGTH_POSITIVE',
        actualValue: String(s?.lengthMm),
        expectedCondition: 'lengthMm > 0 (finite)',
        rationale: 'Shaft section axial length must be strictly positive.',
        recommendedAction: 'Provide a positive lengthMm.',
      });
    }
    if (!ALLOWED_PROVENANCE.has(s?.provenance)) {
      errors.push({
        featureId: sid,
        constraintId: 'SECTION_PROVENANCE_REQUIRED',
        actualValue: String(s?.provenance),
        expectedCondition: 'USER_PROVIDED | IMPORTED | CONFIRMED_ASSUMPTION | ENGINEERING_SELECTED',
        rationale: 'All shaft dimensions must carry explicit engineering provenance.',
        recommendedAction: 'Specify explicit provenance for each section.',
      });
    }

    const d = Number(s?.diameterMm) || 0;
    const l = Number(s?.lengthMm) || 0;
    sectionIntervals[sid] = { startMm: xCursor, endMm: xCursor + l, diameterMm: d, lengthMm: l };
    xCursor += l;
    if (d > 0) {
      maxD = Math.max(maxD, d);
      minD = Math.min(minD, d);
    }
    enrichedSections.push({ ...s, sectionId: sid });
  }

  const features = Array.isArray(model?.features) ? model.features : [];
  const enrichedFeatures: ShaftFeature[] = [];
  const bearingSeatIntervals: Array<{ featureId: string; sectionId: string; startMm: number; endMm: number }> = [];
  const keyways: Array<KeywayFeature & { absEndMm: number }> = [];
  const seenFeatureIds = new Set<string>();

  for (const feat of features) {
    if (!feat || !feat.featureId) {
      errors.push({
        featureId: 'unknown',
        constraintId: 'FEATURE_ID_REQUIRED',
        actualValue: 'missing',
        expectedCondition: 'Unique non-empty featureId',
        rationale: 'Every parametric feature must be uniquely identifiable.',
        recommendedAction: 'Provide a unique featureId.',
      });
      continue;
    }
    if (seenFeatureIds.has(feat.featureId)) {
      errors.push({
        featureId: feat.featureId,
        constraintId: 'DUPLICATE_FEATURE_ID',
        actualValue: feat.featureId,
        expectedCondition: 'Unique featureId',
        rationale: 'Feature IDs must be unique within a shaft model.',
        recommendedAction: 'Use a distinct featureId.',
      });
    }
    seenFeatureIds.add(feat.featureId);

    if (!ALLOWED_PROVENANCE.has(feat.provenance)) {
      errors.push({
        featureId: feat.featureId,
        constraintId: 'FEATURE_PROVENANCE_REQUIRED',
        actualValue: String(feat.provenance),
        expectedCondition: 'Explicit provenance',
        rationale: 'Feature dimensions must trace to an explicit engineering source.',
        recommendedAction: 'Provide explicit provenance.',
      });
    }

    if (feat.type === 'shoulder_transition') {
      const left = sectionIntervals[feat.leftSectionId];
      const right = sectionIntervals[feat.rightSectionId];
      if (!left || !right) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'SHOULDER_SECTION_NOT_FOUND',
          actualValue: `${feat.leftSectionId} -> ${feat.rightSectionId}`,
          expectedCondition: 'Both leftSectionId and rightSectionId must exist',
          rationale: 'Shoulder transitions connect two adjacent shaft sections.',
          recommendedAction: 'Reference valid adjacent section IDs.',
        });
        enrichedFeatures.push(feat);
        continue;
      }
      if (Math.abs(left.endMm - right.startMm) > 1e-6) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'SHOULDER_SECTIONS_NOT_ADJACENT',
          actualValue: `leftEnd=${left.endMm}, rightStart=${right.startMm}`,
          expectedCondition: 'left.endMm == right.startMm',
          rationale: 'A shoulder transition must occur between immediately adjacent sections.',
          recommendedAction: 'Select adjacent sections.',
        });
      }
      const stepHeight = Math.abs(left.diameterMm - right.diameterMm) / 2;
      if (stepHeight < 1e-6) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'SHOULDER_ZERO_STEP',
          actualValue: `d1=${left.diameterMm}, d2=${right.diameterMm}`,
          expectedCondition: 'Adjacent diameters must differ for a shoulder',
          rationale: 'Equal-diameter sections have no physical shoulder face.',
          recommendedAction: 'Remove shoulder feature or adjust section diameters.',
        });
      }
      if (feat.transitionKind === 'fillet') {
        const r = feat.filletRadiusMm;
        if (!Number.isFinite(r) || (r as number) <= 0) {
          errors.push({
            featureId: feat.featureId,
            constraintId: 'FILLET_RADIUS_INVALID',
            actualValue: String(r),
            expectedCondition: 'filletRadiusMm > 0',
            rationale: 'Explicit positive fillet radius is required when transitionKind="fillet".',
            recommendedAction: 'Specify a valid positive filletRadiusMm.',
          });
        } else if ((r as number) >= stepHeight || (r as number) >= Math.min(left.lengthMm, right.lengthMm)) {
          errors.push({
            featureId: feat.featureId,
            constraintId: 'FILLET_GEOMETRY_EXCEEDS_STEP',
            actualValue: `R=${r} mm, step=${stepHeight} mm`,
            expectedCondition: 'filletRadiusMm < stepHeight and < min(section lengths)',
            rationale: 'Fillet radius cannot exceed the radial shoulder height or adjacent section length.',
            recommendedAction: `Reduce filletRadiusMm below ${Math.min(stepHeight, left.lengthMm, right.lengthMm).toFixed(2)} mm.`,
          });
        } else if ((r as number) >= Math.min(left.diameterMm, right.diameterMm) / 2) {
          errors.push({
            featureId: feat.featureId,
            constraintId: 'FILLET_RADIUS_EXCEEDS_SECTION_RADIUS',
            actualValue: `R=${r} mm, minSectionRadius=${Math.min(left.diameterMm, right.diameterMm) / 2} mm`,
            expectedCondition: 'filletRadiusMm < min(radius of adjacent sections)',
            rationale:
              'A shoulder fillet larger than the smaller adjacent section radius is geometrically impossible: the fillet arc would consume the entire smaller section face.',
            recommendedAction: `Reduce filletRadiusMm below ${(Math.min(left.diameterMm, right.diameterMm) / 2).toFixed(2)} mm.`,
          });
        }
      } else if (feat.transitionKind === 'chamfer') {
        const c = feat.chamferSizeMm;
        if (!Number.isFinite(c) || (c as number) <= 0 || (c as number) >= stepHeight) {
          errors.push({
            featureId: feat.featureId,
            constraintId: 'CHAMFER_SIZE_INVALID',
            actualValue: `C=${c} mm, step=${stepHeight} mm`,
            expectedCondition: '0 < chamferSizeMm < stepHeight',
            rationale: 'Chamfer size must be positive and smaller than the radial shoulder height.',
            recommendedAction: `Specify chamferSizeMm between 0 and ${stepHeight.toFixed(2)} mm.`,
          });
        } else if (
          (c as number) >= Math.min(left.diameterMm, right.diameterMm) / 2 ||
          (c as number) >= Math.min(left.lengthMm, right.lengthMm)
        ) {
          errors.push({
            featureId: feat.featureId,
            constraintId: 'CHAMFER_EXCEEDS_SECTION',
            actualValue: `C=${c} mm, minSectionRadius=${Math.min(left.diameterMm, right.diameterMm) / 2} mm, minSectionLength=${Math.min(left.lengthMm, right.lengthMm)} mm`,
            expectedCondition: 'chamferSizeMm < min(adjacent section radii) and < min(adjacent section lengths)',
            rationale:
              'A chamfer larger than the smaller adjacent section radius or length cannot be cut into the shoulder without destroying the adjacent section.',
            recommendedAction: `Reduce chamferSizeMm below ${Math.min(Math.min(left.diameterMm, right.diameterMm) / 2, left.lengthMm, right.lengthMm).toFixed(2)} mm.`,
          });
        }
      } else {
        warnings.push(
          `Shoulder '${feat.featureId}' uses a sharp transition (no fillet specified); sharp corners introduce high stress concentration Kt.`
        );
      }

      enrichedFeatures.push({
        ...feat,
        axialPositionMm: left.endMm,
        smallDiameterMm: Math.min(left.diameterMm, right.diameterMm),
        largeDiameterMm: Math.max(left.diameterMm, right.diameterMm),
      });
      continue;
    }

    if (feat.type === 'bearing_seat') {
      const sec = sectionIntervals[feat.sectionId];
      if (!sec) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'BEARING_SEAT_SECTION_NOT_FOUND',
          actualValue: feat.sectionId,
          expectedCondition: 'Valid sectionId',
          rationale: 'Bearing seat must reference an existing shaft section.',
          recommendedAction: 'Select a valid shaft sectionId.',
        });
        enrichedFeatures.push(feat);
        continue;
      }

      const bearing = STANDARD_BEARING_CATALOG.find(
        (b) => b.id === feat.bearingId || b.designation === feat.bearingId
      );
      if (!bearing) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'BEARING_CATALOG_NOT_FOUND',
          actualValue: feat.bearingId,
          expectedCondition: 'Valid bearingId in certified bearing catalog',
          rationale: 'Bearing seat geometry must link to an authoritative bearing record.',
          recommendedAction: 'Select a valid bearing from the ISO 15 / ISO 355 bearing catalog.',
        });
        enrichedFeatures.push(feat);
        continue;
      }

      if (Math.abs(sec.diameterMm - bearing.d) > 0.001) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'BEARING_BORE_MISMATCH',
          actualValue: `seat=${sec.diameterMm} mm, bearingBore=${bearing.d} mm`,
          expectedCondition: `section.diameterMm == ${bearing.d} mm`,
          rationale: `Bearing ${bearing.designation} requires nominal shaft seat diameter ${bearing.d} mm.`,
          recommendedAction: `Update section '${feat.sectionId}' diameter to ${bearing.d} mm or select a matching bearing.`,
        });
      }

      if (sec.lengthMm < bearing.B) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'BEARING_SEAT_TOO_SHORT',
          actualValue: `seatLength=${sec.lengthMm} mm, bearingWidth=${bearing.B} mm`,
          expectedCondition: `section.lengthMm >= ${bearing.B} mm`,
          rationale: `Bearing ${bearing.designation} width is ${bearing.B} mm; seat length must accommodate the full inner ring.`,
          recommendedAction: `Increase section '${feat.sectionId}' length to at least ${bearing.B} mm.`,
        });
      }

      bearingSeatIntervals.push({
        featureId: feat.featureId,
        sectionId: feat.sectionId,
        startMm: sec.startMm,
        endMm: sec.endMm,
      });

      if (!feat.fitDesignation || !feat.fitDesignation.trim()) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'BEARING_FIT_REQUIRED',
          actualValue: 'missing',
          expectedCondition: 'Explicit ISO 286 shaft tolerance class (e.g. k6, m6, h6)',
          rationale: 'Bearing seat fit cannot be silently assumed without operating load/rotation basis.',
          recommendedAction: 'Specify an explicit ISO 286 shaft tolerance class (e.g. k6, m6, js6).',
        });
        enrichedFeatures.push(feat);
        continue;
      }

      let tolMeta: Iso286ToleranceMetadata | undefined;
      try {
        const limits = calculateShaftLimits(sec.diameterMm, feat.fitDesignation);
        tolMeta = {
          nominalMm: sec.diameterMm,
          designation: limits.toleranceClass,
          upperDeviationMm: limits.upperDeviationMm,
          lowerDeviationMm: limits.lowerDeviationMm,
          maxDiameterMm: limits.maxDimensionMm,
          minDiameterMm: limits.minDimensionMm,
          standard: 'ISO 286-2:2010',
          fitBasis: feat.fitBasis,
        };
      } catch (err: any) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'BEARING_FIT_INVALID',
          actualValue: feat.fitDesignation,
          expectedCondition: 'Supported ISO 286 shaft tolerance class',
          rationale: err?.message || 'Unsupported ISO 286 fit designation.',
          recommendedAction: 'Choose a valid ISO 286 shaft class (e.g. k6, m6, n6, js6, h6, g6).',
        });
      }

      const secIdx = enrichedSections.findIndex((es) => es.sectionId === feat.sectionId);
      if (secIdx >= 0) {
        enrichedSections[secIdx] = {
          ...enrichedSections[secIdx],
          role: 'bearing_seat',
          tolerance: tolMeta,
          bearingRef: {
            bearingId: bearing.id,
            designation: bearing.designation,
            boreMm: bearing.d,
            widthMm: bearing.B,
            standard: bearing.standard,
          },
        };
      }

      enrichedFeatures.push({
        ...feat,
        bearingDesignation: bearing.designation,
        boreMm: bearing.d,
        bearingWidthMm: bearing.B,
        seatLengthMm: sec.lengthMm,
        axialStartMm: sec.startMm,
        axialEndMm: sec.endMm,
        tolerance: tolMeta,
        sourceReference: `${bearing.standard} (${bearing.designation}) + ISO 286-2 (${feat.fitDesignation})`,
      });
      continue;
    }

    if (feat.type === 'keyway') {
      const sec = sectionIntervals[feat.sectionId];
      if (!sec) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_SECTION_NOT_FOUND',
          actualValue: feat.sectionId,
          expectedCondition: 'Valid sectionId',
          rationale: 'Keyway must reference an existing shaft section.',
          recommendedAction: 'Select a valid shaft sectionId.',
        });
        enrichedFeatures.push(feat);
        continue;
      }

      if (feat.endStyle !== 'square' && feat.endStyle !== 'rounded') {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_END_STYLE_REQUIRED',
          actualValue: String(feat.endStyle),
          expectedCondition: '"square" | "rounded"',
          rationale: 'Keyway end geometry must be explicitly specified.',
          recommendedAction: 'Specify endStyle="square" or endStyle="rounded".',
        });
      }

      if (!Number.isFinite(feat.widthMm) || feat.widthMm <= 0 || !Number.isFinite(feat.depthMm) || feat.depthMm <= 0 || !Number.isFinite(feat.lengthMm) || feat.lengthMm <= 0) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_DIMENSIONS_POSITIVE',
          actualValue: `b=${feat.widthMm}, t1=${feat.depthMm}, L=${feat.lengthMm}`,
          expectedCondition: 'widthMm > 0, depthMm > 0, lengthMm > 0',
          rationale: 'Keyway width, shaft depth t1, and length must be strictly positive.',
          recommendedAction: 'Provide positive finite DIN 6885-1 keyway dimensions.',
        });
      }

      if (Number.isFinite(feat.widthMm) && feat.widthMm >= sec.diameterMm) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_WIDTH_EXCEEDS_DIAMETER',
          actualValue: `width=${feat.widthMm} mm, diameter=${sec.diameterMm} mm`,
          expectedCondition: `widthMm < ${sec.diameterMm} mm`,
          rationale: 'A keyway wider than the shaft section diameter cannot be cut into the section.',
          recommendedAction: 'Reduce keyway widthMm or increase the section diameter.',
        });
      }

      if (Number.isFinite(feat.lengthMm) && feat.lengthMm > sec.lengthMm) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_LENGTH_EXCEEDS_SECTION',
          actualValue: `length=${feat.lengthMm} mm, sectionLength=${sec.lengthMm} mm`,
          expectedCondition: `lengthMm <= ${sec.lengthMm} mm`,
          rationale: 'A keyway cannot be longer than its parent shaft section.',
          recommendedAction: 'Reduce keyway lengthMm or lengthen the parent section.',
        });
      }

      if (feat.depthMm >= sec.diameterMm / 2) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_DEPTH_EXCEEDS_RADIUS',
          actualValue: `depth=${feat.depthMm} mm, radius=${sec.diameterMm / 2} mm`,
          expectedCondition: `depthMm < ${(sec.diameterMm / 2).toFixed(2)} mm`,
          rationale: 'Keyway depth cannot reach or exceed the shaft centerline.',
          recommendedAction: 'Reduce keyway depth or increase shaft section diameter.',
        });
      }

      if (feat.endStyle === 'rounded' && feat.lengthMm <= feat.widthMm) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_ROUNDED_LENGTH_TOO_SHORT',
          actualValue: `L=${feat.lengthMm} mm, b=${feat.widthMm} mm`,
          expectedCondition: 'lengthMm > widthMm for rounded-end slot',
          rationale: 'A rounded-ended DIN 6885-1 Form A keyway requires total length > width.',
          recommendedAction: 'Increase keyway lengthMm beyond widthMm.',
        });
      }

      const kStart = feat.axialStartMm;
      const kEnd = feat.axialStartMm + feat.lengthMm;
      if (!Number.isFinite(kStart) || kStart < sec.startMm - 1e-6 || kEnd > sec.endMm + 1e-6) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_OUT_OF_SECTION_BOUNDS',
          actualValue: `[${kStart}, ${kEnd}] mm vs section [${sec.startMm}, ${sec.endMm}] mm`,
          expectedCondition: `Keyway must lie within [${sec.startMm}, ${sec.endMm}] mm`,
          rationale: 'A shaft keyway must not extend beyond its parent section or cross a shoulder.',
          recommendedAction: 'Adjust axialStartMm or lengthMm to stay within the parent section.',
        });
      }

      // Check bearing seat conflict on same section
      const conflictSeat = bearingSeatIntervals.find(
        (bs) => bs.sectionId === feat.sectionId && !(kEnd <= bs.startMm || kStart >= bs.endMm)
      );
      if (conflictSeat) {
        errors.push({
          featureId: feat.featureId,
          constraintId: 'KEYWAY_CONFLICTS_WITH_BEARING_SEAT',
          actualValue: `keyway=${feat.featureId} on bearing_seat=${conflictSeat.featureId}`,
          expectedCondition: 'Keyway must not be placed on a rolling bearing mounting seat',
          rationale: 'Cutting a keyway in a bearing inner-ring seat compromises interference fit and inner-ring support.',
          recommendedAction: 'Move keyway to a hub/gear mounting section.',
        });
      }

      // Check multiple keyway intersection
      for (const prev of keyways) {
        const axialOverlap = !(kEnd <= prev.axialStartMm || kStart >= prev.absEndMm);
        const angleDiff = Math.abs((((feat.angleDeg - prev.angleDeg) % 360) + 540) % 360 - 180);
        if (axialOverlap && angleDiff < 45) {
          errors.push({
            featureId: feat.featureId,
            constraintId: 'KEYWAY_INTERSECTION',
            actualValue: `overlaps ${prev.featureId} (Δθ=${angleDiff.toFixed(1)}°)`,
            expectedCondition: 'Non-overlapping axial spans or >= 45° angular separation',
            rationale: 'Intersecting keyway cuts violate solid integrity and cause severe stress concentration.',
            recommendedAction: 'Separate keyways axially or circumferentially.',
          });
        }
      }
      keyways.push({ ...feat, absEndMm: kEnd });

      // Cross-check DIN 6885-1 table if in standard range
      const dinStd = STANDARD_DIN_6885_KEYS.find((k) => sec.diameterMm > k.dMin && sec.diameterMm <= k.dMax);
      if (dinStd && (Math.abs(feat.widthMm - dinStd.b) > 0.05 || Math.abs(feat.depthMm - dinStd.t1) > 0.05)) {
        warnings.push(
          `Keyway '${feat.featureId}' (${feat.widthMm}×${feat.depthMm} mm) differs from standard DIN 6885-1 (${dinStd.b}×${dinStd.t1} mm) for ⌀${sec.diameterMm} mm.`
        );
      }

      warnings.push(
        `Mechanical Verification Boundary (${feat.featureId}): Keyway B-Rep cut is geometric; combined shaft fatigue/notch stress at the keyway requires dedicated fatigue verification.`
      );

      enrichedFeatures.push({
        ...feat,
        standard: feat.standard || 'DIN 6885-1',
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    enrichedModel: {
      ...model,
      schemaVersion: model?.schemaVersion || 1,
      geometryType: 'solid_shaft',
      axis: 'X',
      unit: 'mm',
      sections: enrichedSections,
      features: enrichedFeatures,
    },
    sectionIntervals,
    totalLengthMm: xCursor,
    maxDiameterMm: maxD,
    minDiameterMm: minD === Infinity ? 0 : minD,
  };
}
