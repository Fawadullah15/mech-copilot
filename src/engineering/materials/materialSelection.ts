import { runShaftDesignCalculation } from '../shaftDesign/engine';
import type { ShaftDesignInput, ShaftDesignResult } from '../shaftDesign/types';
import {
  buildShaftMaterialSnapshot,
  isPassEligibleYieldLike,
  parseSizeRangeMm,
  type MaterialLike,
  type MaterialPropertyLike,
} from './materialSnapshot';

/**
 * Phase 6: deterministic shaft material selection.
 *
 * Every candidate is evaluated by the Phase 3 shaft-design engine (the
 * single source of stress/FoS mathematics). Eligibility requires a
 * sourced specified-minimum yield applicable to the diameter — or an
 * explicit user-confirmed yield — plus a PASS result. Eligible
 * candidates are ordered by estimated shaft mass (stated criterion),
 * never by an LLM ranking or arbitrary score. Static suitability is
 * not proof of overall shaft safety; unsupported checks are listed.
 */

export interface MaterialSelectionCandidateInput {
  material: MaterialLike;
  properties: MaterialPropertyLike[];
}

export interface ShaftMaterialSelectionRequirements {
  powerKw?: number;
  speedRpm?: number;
  torqueNm?: number;
  bendingMomentNm?: number;
  transverseForceN?: number;
  spanMm?: number;
  axialForceN?: number;
  /** Verify at this diameter; omit to size each candidate. */
  diameterMm?: number;
  lengthMm: number;
  targetSafetyFactor: number;
  criterion?: 'von_mises' | 'tresca';
  maxMassKg?: number;
  /** Explicit user-confirmed yield values (MPa) by material id. */
  userConfirmedYields?: Record<string, number>;
}

export interface MaterialSelectionResultEntry {
  materialId: string;
  name: string;
  grade: string | null;
  condition: string | null;
  eligible: boolean;
  status: 'PASS' | 'FAIL' | 'INCOMPLETE' | 'INVALID';
  reasons: string[];
  warnings: string[];
  requiredDiameterMm: number | null;
  selectedDiameterMm: number | null;
  standardizedDiameterMm: number | null;
  factorOfSafety: number | null;
  equivalentStressMPa: number | null;
  estimatedMassKg: number | null;
  yieldUsedMPa: number | null;
  yieldBasis: string | null;
  yieldProvenanceTier: string | null;
  yieldSource: string | null;
  yieldSizeRange: string | null;
  userConfirmedYield: boolean;
  result: ShaftDesignResult | null;
}

export interface ShaftMaterialSelection {
  orderingCriterion: string;
  eligible: MaterialSelectionResultEntry[];
  ineligible: MaterialSelectionResultEntry[];
  scopeNote: string;
}

function shaftMassKg(densityKgM3: number | null, diameterMm: number | null, lengthMm: number): number | null {
  if (densityKgM3 === null || diameterMm === null || !(diameterMm > 0) || !(lengthMm > 0)) return null;
  const volumeM3 = (Math.PI / 4) * Math.pow(diameterMm / 1000, 2) * (lengthMm / 1000);
  return Math.round(volumeM3 * densityKgM3 * 1000) / 1000;
}

export function selectShaftMaterials(
  candidates: MaterialSelectionCandidateInput[],
  req: ShaftMaterialSelectionRequirements
): ShaftMaterialSelection {
  const entries: MaterialSelectionResultEntry[] = candidates.map((candidate) => {
    const { material, properties } = candidate;
    const reasons: string[] = [];
    const warnings: string[] = [];

    const densityProp = properties.find((p) => p.propertyKey === 'density' && p.isDesignBasis) ??
      properties.find((p) => p.propertyKey === 'density');
    const density = densityProp?.designValue ?? (material.density != null ? Number(material.density) : null);
    if (density === null) warnings.push('Density is not sourced; shaft mass cannot be estimated.');

    const fatigueProp = properties.find((p) => p.propertyKey === 'fatigue_strength' && p.designValue !== null);
    if (!fatigueProp) warnings.push('No sourced fatigue strength on record; fatigue suitability is not assessed by this static selection.');

    const confirmedYield = req.userConfirmedYields?.[material.id];
    const snapshot = buildShaftMaterialSnapshot(material, properties);

    const baseInput: ShaftDesignInput = {
      operating: {
        ...(req.powerKw !== undefined ? { power: { value: req.powerKw, unit: 'kW' as const } } : {}),
        ...(req.speedRpm !== undefined ? { speed: { value: req.speedRpm, unit: 'RPM' as const } } : {}),
        ...(req.torqueNm !== undefined ? { torque: { value: req.torqueNm, unit: 'Nm' as const } } : {}),
      },
      loading: {
        ...(req.bendingMomentNm !== undefined ? { bendingMoment: { value: req.bendingMomentNm, unit: 'Nm' as const } } : {}),
        ...(req.transverseForceN !== undefined ? { transverseForce: { value: req.transverseForceN, unit: 'N' as const } } : {}),
        ...(req.spanMm !== undefined ? { span: { value: req.spanMm, unit: 'mm' as const } } : {}),
        ...(req.axialForceN !== undefined ? { axialForce: { value: req.axialForceN, unit: 'N' as const } } : {}),
      },
      geometry: {
        ...(req.diameterMm !== undefined ? { diameter: { value: req.diameterMm, unit: 'mm' as const } } : {}),
        length: { value: req.lengthMm, unit: 'mm' as const },
      },
      requirements: {
        targetSafetyFactor: req.targetSafetyFactor,
        criterion: req.criterion ?? 'von_mises',
      },
    };

    let result: ShaftDesignResult;
    let userConfirmedYield = false;
    if (confirmedYield !== undefined && confirmedYield > 0) {
      userConfirmedYield = true;
      result = runShaftDesignCalculation(
        {
          ...baseInput,
          material: {
            manual: {
              name: material.name,
              grade: material.grade ?? material.designation ?? undefined,
              yieldStrength: { value: confirmedYield, unit: 'MPa' },
              ...(snapshot.ultimateTensileStrengthMPa !== null
                ? { ultimateTensileStrength: { value: snapshot.ultimateTensileStrengthMPa, unit: 'MPa' as const } }
                : {}),
              ...(snapshot.elasticModulusMPa !== null
                ? { elasticModulus: { value: snapshot.elasticModulusMPa / 1000, unit: 'GPa' as const } }
                : {}),
              sourceNote: `Yield strength ${confirmedYield} MPa confirmed by the user for ${material.name}; not independently verified against a standard.`,
            },
          },
        },
        () => null
      );
    } else {
      result = runShaftDesignCalculation(
        { ...baseInput, material: { materialId: material.id } },
        () => snapshot
      );
    }

    const selectedDiameterMm =
      result.diameters.selectedMm ?? result.diameters.standardizedMm ??
      (req.diameterMm !== undefined ? req.diameterMm : null);
    const mass = shaftMassKg(density, selectedDiameterMm, req.lengthMm);

    const yieldProp = properties.find((p) => p.propertyKey === 'yield_strength' && p.isDesignBasis) ??
      properties.find((p) => p.propertyKey === 'yield_strength');
    const yieldUsed = result.material?.yieldStrengthMPa ?? null;

    if (result.status === 'INCOMPLETE' || result.status === 'INVALID') {
      for (const issue of [...result.missingInputs, ...result.validationErrors]) {
        reasons.push(issue.message);
      }
    } else if (result.status === 'FAIL') {
      reasons.push(
        `Static check fails at ${selectedDiameterMm ?? 'the sized'} mm: FoS ${result.factorOfSafety?.actual?.toFixed(3) ?? 'n/a'} < required ${req.targetSafetyFactor}.`
      );
    }

    if (req.maxMassKg !== undefined) {
      if (mass === null) {
        reasons.push('Mass constraint cannot be verified because density or diameter is unavailable.');
      } else if (mass > req.maxMassKg) {
        reasons.push(`Estimated shaft mass ${mass} kg exceeds the ${req.maxMassKg} kg limit.`);
      }
    }

    // Size-range applicability of the yield row actually used.
    if (!userConfirmedYield && yieldProp?.sizeRange && selectedDiameterMm !== null) {
      const range = parseSizeRangeMm(yieldProp.sizeRange);
      if (range && ((range.minMm !== null && selectedDiameterMm < range.minMm) || (range.maxMm !== null && selectedDiameterMm > range.maxMm))) {
        reasons.push(`Selected diameter ${selectedDiameterMm} mm is outside the sourced yield size range ${yieldProp.sizeRange}.`);
      }
    }

    const eligible = result.status === 'PASS' && reasons.length === 0;
    if (eligible && !userConfirmedYield && yieldProp && !isPassEligibleYieldLike(yieldProp)) {
      // Engine PASS already implies DATABASE_VERIFIED; keep the guard explicit.
      reasons.push('Yield basis is not a sourced specified minimum.');
    }

    return {
      materialId: material.id,
      name: material.name,
      grade: material.grade ?? material.designation ?? null,
      condition: material.condition ?? material.heatTreatmentConditions ?? null,
      eligible: eligible && reasons.length === 0,
      status: result.status,
      reasons,
      warnings: [...warnings, ...result.warnings],
      requiredDiameterMm: result.diameters.theoreticalMinimumMm,
      selectedDiameterMm,
      standardizedDiameterMm: result.diameters.standardizedMm,
      factorOfSafety: result.factorOfSafety?.actual ?? null,
      equivalentStressMPa: result.stresses?.equivalentStressMPa ?? null,
      estimatedMassKg: mass,
      yieldUsedMPa: yieldUsed,
      yieldBasis: userConfirmedYield ? 'user_provided' : yieldProp?.basis ?? null,
      yieldProvenanceTier: userConfirmedYield ? 'user' : yieldProp?.provenanceTier ?? null,
      yieldSource: userConfirmedYield ? 'User-confirmed value' : yieldProp?.source?.sourceName ?? null,
      yieldSizeRange: yieldProp?.sizeRange ?? null,
      userConfirmedYield,
      result,
    };
  });

  const eligible = entries
    .filter((e) => e.eligible)
    .sort((a, b) => {
      const am = a.estimatedMassKg ?? Number.POSITIVE_INFINITY;
      const bm = b.estimatedMassKg ?? Number.POSITIVE_INFINITY;
      if (am !== bm) return am - bm;
      const ad = a.requiredDiameterMm ?? Number.POSITIVE_INFINITY;
      const bd = b.requiredDiameterMm ?? Number.POSITIVE_INFINITY;
      if (ad !== bd) return ad - bd;
      return a.name.localeCompare(b.name);
    });
  const ineligible = entries.filter((e) => !e.eligible);

  return {
    orderingCriterion: 'Eligible candidates ordered by estimated shaft mass ascending (density × sized geometry), then required diameter. This is a stated deterministic criterion, not a claim that the first candidate is universally best.',
    eligible,
    ineligible,
    scopeNote:
      'Selection covers the static yield check (von Mises/Tresca), sizing and mass only. Fatigue, stress concentrations, deflection limits beyond the engine checks, buckling, critical speed, toughness, corrosion, wear, temperature derating and manufacturability are not assessed here and must be checked with sourced data before manufacture.',
  };
}
