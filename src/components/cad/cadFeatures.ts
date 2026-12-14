/**
 * CAD feature drafts (editor state) + validation + conversion to the
 * worker-honoured ShaftFeature shapes (see src/engineering/cad/
 * shaftFeatureModel.ts and server/workers/cad_geometry_worker.py).
 *
 * Worker contract:
 * - shoulder_transition: { featureId, type, leftSectionId, rightSectionId,
 *   axialPositionMm, smallDiameterMm, largeDiameterMm,
 *   transitionKind: 'sharp'|'fillet'|'chamfer', filletRadiusMm?,
 *   chamferSizeMm?, provenance }
 * - keyway: { featureId, type, sectionId, widthMm, depthMm, lengthMm,
 *   axialStartMm, angleDeg, endStyle: 'square'|'rounded', provenance }
 * Section ids are `sec-<n>` (1-based), matching cadGenerationService.
 */

import { computeSectionRanges, type ShaftSectionDims } from './dimensionLabels';

export type CadFeatureKind = 'fillet' | 'chamfer' | 'keyway';

export interface CadFeatureDraft {
  id: string;
  kind: CadFeatureKind;
  /** Fillet/chamfer: boundary index — boundary i sits between section i-1 and i (1..n-1). */
  boundaryIndex: number;
  /** Keyway: parent section index. */
  sectionIndex: number;
  radiusMm: number;
  sizeMm: number;
  widthMm: number;
  depthMm: number;
  lengthMm: number;
  /** Keyway axial offset from the parent section start. */
  offsetMm: number;
  endStyle: 'square' | 'rounded';
}

let featureSeq = 0;
export function newFeatureDraft(kind: CadFeatureKind, sections: ShaftSectionDims[]): CadFeatureDraft {
  featureSeq += 1;
  return {
    id: `feat-${Date.now().toString(36)}-${featureSeq}`,
    kind,
    boundaryIndex: Math.min(1, Math.max(0, sections.length - 1)),
    sectionIndex: 0,
    radiusMm: 1,
    sizeMm: 1,
    widthMm: 8,
    depthMm: 2,
    lengthMm: 20,
    offsetMm: 0,
    endStyle: 'square',
  };
}

export interface CadFeatureError {
  featureId: string;
  message: string;
}

function positiveFinite(v: number): boolean {
  return Number.isFinite(v) && v > 0;
}

/** Client validation mirroring backend/worker geometric rules. */
export function validateCadFeatures(
  sections: ShaftSectionDims[],
  features: CadFeatureDraft[]
): CadFeatureError[] {
  const errors: CadFeatureError[] = [];
  const ranges = computeSectionRanges(sections);

  for (const f of features) {
    if (f.kind === 'fillet' || f.kind === 'chamfer') {
      const b = f.boundaryIndex;
      if (!Number.isInteger(b) || b < 1 || b > sections.length - 1) {
        errors.push({
          featureId: f.id,
          message: `${f.kind === 'fillet' ? 'Fillet' : 'Chamfer'} needs a shoulder between two sections (add a section first).`,
        });
        continue;
      }
      const left = ranges[b - 1];
      const right = ranges[b];
      if (left.diameterMm === right.diameterMm) {
        errors.push({
          featureId: f.id,
          message: `No shoulder at boundary ${b}: adjacent sections have equal diameter Ø${left.diameterMm}.`,
        });
        continue;
      }
      const minRadius = Math.min(left.radiusMm, right.radiusMm);
      const radialStep = Math.abs(left.radiusMm - right.radiusMm);
      const adjacentLength = Math.min(left.lengthMm, right.lengthMm);
      if (f.kind === 'fillet') {
        if (!positiveFinite(f.radiusMm)) {
          errors.push({ featureId: f.id, message: 'Fillet radius must be a positive number.' });
        } else if (f.radiusMm >= minRadius) {
          errors.push({
            featureId: f.id,
            message: `Fillet radius R${f.radiusMm} must be smaller than the smaller section radius (${minRadius} mm).`,
          });
        } else if (f.radiusMm > radialStep) {
          errors.push({
            featureId: f.id,
            message: `Fillet radius R${f.radiusMm} exceeds the shoulder radial step (${radialStep} mm).`,
          });
        } else if (f.radiusMm >= adjacentLength) {
          errors.push({
            featureId: f.id,
            message: `Fillet radius R${f.radiusMm} must be smaller than the adjacent section length (${adjacentLength} mm).`,
          });
        }
      } else {
        if (!positiveFinite(f.sizeMm)) {
          errors.push({ featureId: f.id, message: 'Chamfer size must be a positive number.' });
        } else if (f.sizeMm >= minRadius) {
          errors.push({
            featureId: f.id,
            message: `Chamfer size C${f.sizeMm} must be smaller than the smaller section radius (${minRadius} mm).`,
          });
        } else if (f.sizeMm > radialStep) {
          errors.push({
            featureId: f.id,
            message: `Chamfer size C${f.sizeMm} exceeds the shoulder radial step (${radialStep} mm).`,
          });
        } else if (f.sizeMm >= adjacentLength) {
          errors.push({
            featureId: f.id,
            message: `Chamfer size C${f.sizeMm} must be smaller than the adjacent section length (${adjacentLength} mm).`,
          });
        }
      }
    } else {
      const idx = f.sectionIndex;
      if (!Number.isInteger(idx) || idx < 0 || idx >= sections.length) {
        errors.push({ featureId: f.id, message: 'Keyway parent section does not exist.' });
        continue;
      }
      const sec = ranges[idx];
      if (!positiveFinite(f.widthMm) || !positiveFinite(f.depthMm) || !positiveFinite(f.lengthMm)) {
        errors.push({ featureId: f.id, message: 'Keyway width, depth and length must be positive numbers.' });
        continue;
      }
      if (f.widthMm >= sec.diameterMm) {
        errors.push({
          featureId: f.id,
          message: `Keyway width ${f.widthMm} mm must be smaller than section diameter Ø${sec.diameterMm}.`,
        });
      }
      if (f.depthMm >= sec.radiusMm) {
        errors.push({
          featureId: f.id,
          message: `Keyway depth ${f.depthMm} mm must be smaller than section radius (${sec.radiusMm} mm).`,
        });
      }
      if (!Number.isFinite(f.offsetMm) || f.offsetMm < 0) {
        errors.push({ featureId: f.id, message: 'Keyway offset must be zero or positive.' });
      } else if (f.offsetMm + f.lengthMm > sec.lengthMm) {
        errors.push({
          featureId: f.id,
          message: `Keyway (offset ${f.offsetMm} + length ${f.lengthMm}) exceeds section length ${sec.lengthMm} mm.`,
        });
      }
    }
  }
  return errors;
}

export function sectionIdFor(index: number): string {
  return `sec-${index + 1}`;
}

/** Convert validated drafts to worker-shaped ShaftFeature objects. */
export function buildGeometryFeatures(
  sections: ShaftSectionDims[],
  features: CadFeatureDraft[]
): Array<Record<string, any>> {
  const ranges = computeSectionRanges(sections);
  return features.map((f) => {
    if (f.kind === 'keyway') {
      const sec = ranges[f.sectionIndex];
      return {
        featureId: f.id,
        type: 'keyway',
        sectionId: sectionIdFor(f.sectionIndex),
        widthMm: f.widthMm,
        depthMm: f.depthMm,
        lengthMm: f.lengthMm,
        axialStartMm: sec.startMm + f.offsetMm,
        angleDeg: 0,
        endStyle: f.endStyle,
        provenance: 'USER_PROVIDED',
      };
    }
    const left = ranges[f.boundaryIndex - 1];
    const right = ranges[f.boundaryIndex];
    const base: Record<string, any> = {
      featureId: f.id,
      type: 'shoulder_transition',
      leftSectionId: sectionIdFor(f.boundaryIndex - 1),
      rightSectionId: sectionIdFor(f.boundaryIndex),
      axialPositionMm: left.endMm,
      smallDiameterMm: Math.min(left.diameterMm, right.diameterMm),
      largeDiameterMm: Math.max(left.diameterMm, right.diameterMm),
      transitionKind: f.kind,
      provenance: 'USER_PROVIDED',
    };
    if (f.kind === 'fillet') base.filletRadiusMm = f.radiusMm;
    if (f.kind === 'chamfer') base.chamferSizeMm = f.sizeMm;
    return base;
  });
}

/**
 * Map persisted worker features back to editor drafts (revision load).
 * Unknown feature types are skipped; bearing seats are geometry-derived
 * and not editable here.
 */
export function draftsFromGeometryFeatures(
  sections: ShaftSectionDims[],
  features: Array<Record<string, any>> | undefined
): CadFeatureDraft[] {
  if (!features) return [];
  const ranges = computeSectionRanges(sections);
  const drafts: CadFeatureDraft[] = [];
  for (const f of features) {
    if (f.type === 'shoulder_transition' && (f.transitionKind === 'fillet' || f.transitionKind === 'chamfer')) {
      const boundaryIndex = ranges.findIndex(
        (r) => Math.abs(r.endMm - Number(f.axialPositionMm)) < 1e-6
      );
      if (boundaryIndex < 0 || boundaryIndex >= sections.length - 1) continue;
      drafts.push({
        id: String(f.featureId || `feat-loaded-${drafts.length + 1}`),
        kind: f.transitionKind,
        boundaryIndex: boundaryIndex + 1,
        sectionIndex: 0,
        radiusMm: Number(f.filletRadiusMm) || 1,
        sizeMm: Number(f.chamferSizeMm) || 1,
        widthMm: 8,
        depthMm: 2,
        lengthMm: 20,
        offsetMm: 0,
        endStyle: 'square',
      });
    } else if (f.type === 'keyway') {
      const idx = ranges.findIndex((r) => sectionIdFor(r.index) === f.sectionId);
      if (idx < 0) continue;
      drafts.push({
        id: String(f.featureId || `feat-loaded-${drafts.length + 1}`),
        kind: 'keyway',
        boundaryIndex: 1,
        sectionIndex: idx,
        radiusMm: 1,
        sizeMm: 1,
        widthMm: Number(f.widthMm) || 8,
        depthMm: Number(f.depthMm) || 2,
        lengthMm: Number(f.lengthMm) || 20,
        offsetMm: Math.max(0, (Number(f.axialStartMm) || ranges[idx].startMm) - ranges[idx].startMm),
        endStyle: f.endStyle === 'rounded' ? 'rounded' : 'square',
      });
    }
  }
  return drafts;
}

export function featureLabel(f: CadFeatureDraft): string {
  if (f.kind === 'fillet') return `Shoulder fillet R${f.radiusMm} @ boundary ${f.boundaryIndex}`;
  if (f.kind === 'chamfer') return `Shoulder chamfer C${f.sizeMm} @ boundary ${f.boundaryIndex}`;
  return `Keyway ${f.widthMm}×${f.depthMm}×${f.lengthMm} on section ${f.sectionIndex + 1}`;
}
