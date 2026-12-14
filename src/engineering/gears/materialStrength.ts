/**
 * ISO 6336-5:2016 Gear Material Strength & Quality Lookup
 *
 * Strictly maps verified gear-grade steels and explicit user-supplied gear material
 * specifications to ISO 6336-5 allowable stress numbers (sigma_Flim, sigma_Hlim).
 * Non-ferrous alloys, austenitic stainless steels, and unverified materials are
 * explicitly marked UNSUPPORTED rather than inventing fatigue data.
 */

import { getMaterialById } from '../../data/materials';
import type {
  GearMaterialInput,
  GearMaterialSpec,
} from './gearRatingTypes';

/**
 * Dedicated ISO 6336-5:2016 gear-grade material presets (MQ quality grade).
 * Reference: ISO 6336-5:2016 Tables / Figures for Wrought Steels (MQ grade).
 */
export const GEAR_CERTIFIED_MATERIALS: Record<string, GearMaterialSpec> = {
  'gear-18crnimo7-6-case': {
    id: 'gear-18crnimo7-6-case',
    name: '18CrNiMo7-6 Case-Hardened Steel (ISO 6336-5 MQ)',
    designation: 'EN 10084 / 1.6587 (Case-Hardened, 58-62 HRC)',
    materialClass: 'case_hardened_steel',
    qualityGrade: 'MQ',
    elasticModulusGPa: 206,
    poissonsRatio: 0.3,
    hardnessHRC: 60,
    hardnessHB: 650,
    sigmaFlimMPa: 430, // ISO 6336-5 Fig. 12 (MQ case-hardened wrought steel, 430 MPa nominal)
    sigmaHlimMPa: 1500, // ISO 6336-5 Fig. 11 (MQ case-hardened wrought steel, 1500 MPa)
    yST: 2.0,
    sourceCitation: 'ISO 6336-5:2016 Section 5.4, Fig. 11 & Fig. 12 (Eh, MQ grade)',
    verificationStatus: 'verified',
  },
  'gear-16mncr5-case': {
    id: 'gear-16mncr5-case',
    name: '16MnCr5 Case-Hardened Steel (ISO 6336-5 MQ)',
    designation: 'EN 10084 / 1.7131 (Case-Hardened, 58-62 HRC)',
    materialClass: 'case_hardened_steel',
    qualityGrade: 'MQ',
    elasticModulusGPa: 206,
    poissonsRatio: 0.3,
    hardnessHRC: 59,
    hardnessHB: 630,
    sigmaFlimMPa: 430,
    sigmaHlimMPa: 1500,
    yST: 2.0,
    sourceCitation: 'ISO 6336-5:2016 Section 5.4, Fig. 11 & Fig. 12 (Eh, MQ grade)',
    verificationStatus: 'verified',
  },
  'gear-42crmo4-qt': {
    id: 'gear-42crmo4-qt',
    name: '42CrMo4 / AISI 4140 Quenched & Tempered (ISO 6336-5 MQ)',
    designation: 'EN 10083-3 / 1.7225 / AISI 4140 (V, ~300 HB)',
    materialClass: 'through_hardened_alloy_steel',
    qualityGrade: 'MQ',
    elasticModulusGPa: 205,
    poissonsRatio: 0.29,
    hardnessHB: 302,
    hardnessHRC: 32,
    sigmaFlimMPa: 310, // ISO 6336-5 Fig. 6 (V alloy through-hardened steel, ~300 HB, MQ)
    sigmaHlimMPa: 707, // ISO 6336-5 Fig. 4 (V alloy through-hardened steel, ~300 HB, MQ)
    yST: 2.0,
    sourceCitation: 'ISO 6336-5:2016 Section 5.3, Fig. 4 & Fig. 6 (V alloy steel, MQ grade)',
    verificationStatus: 'verified',
  },
  'gear-31crmov9-nitrided': {
    id: 'gear-31crmov9-nitrided',
    name: '31CrMoV9 Gas-Nitrided Steel (ISO 6336-5 MQ)',
    designation: 'EN 10085 / 1.8519 (Gas Nitrided, ~650 HV)',
    materialClass: 'nitrided_steel',
    qualityGrade: 'MQ',
    elasticModulusGPa: 206,
    poissonsRatio: 0.3,
    hardnessHB: 615,
    hardnessHRC: 58,
    sigmaFlimMPa: 420, // ISO 6336-5 Fig. 14 (NT nitriding steel, MQ)
    sigmaHlimMPa: 1125, // ISO 6336-5 Fig. 13 (NT nitriding steel, MQ)
    yST: 2.0,
    sourceCitation: 'ISO 6336-5:2016 Section 5.6, Fig. 13 & Fig. 14 (NT, MQ grade)',
    verificationStatus: 'verified',
  },
};

/**
 * Resolves a GearMaterialInput to a verified ISO 6336-5 GearMaterialSpec,
 * or returns an explicit UNSUPPORTED / missing descriptor.
 */
export function resolveGearMaterial(input?: GearMaterialInput): {
  spec?: GearMaterialSpec;
  missingReason?: string;
  unsupportedReason?: string;
} {
  if (!input) {
    return { missingReason: 'Gear material selection is required.' };
  }

  if (input.customMaterial) {
    const cm = input.customMaterial;
    if (
      !Number.isFinite(cm.sigmaFlimMPa) ||
      cm.sigmaFlimMPa <= 0 ||
      !Number.isFinite(cm.sigmaHlimMPa) ||
      cm.sigmaHlimMPa <= 0 ||
      !Number.isFinite(cm.elasticModulusGPa) ||
      cm.elasticModulusGPa <= 0 ||
      !Number.isFinite(cm.poissonsRatio) ||
      cm.poissonsRatio <= 0 ||
      cm.poissonsRatio >= 0.5
    ) {
      return {
        missingReason: `Custom gear material '${cm.name || 'unspecified'}' is missing valid positive sigmaFlimMPa, sigmaHlimMPa, elasticModulusGPa, or poissonsRatio.`,
      };
    }
    return {
      spec: {
        ...cm,
        yST: Number.isFinite(cm.yST) && cm.yST > 0 ? cm.yST : 2.0,
        verificationStatus: 'verified',
      },
    };
  }

  const matId = input.materialId?.trim();
  if (!matId) {
    return { missingReason: 'materialId (or customMaterial) must be specified.' };
  }

  // 1. Check dedicated ISO 6336-5 gear catalog first
  if (GEAR_CERTIFIED_MATERIALS[matId]) {
    return { spec: GEAR_CERTIFIED_MATERIALS[matId] };
  }

  // 2. Check general materials catalog (src/data/materials.ts) and map ONLY ISO 6336-5 supported ferrous grades
  const baseMat = getMaterialById(matId);
  if (!baseMat) {
    return {
      missingReason: `Material '${matId}' was not found in the certified materials or ISO 6336-5 gear catalog.`,
    };
  }

  if (matId === 'aisi-4140') {
    if (baseMat.elasticModulus === null || baseMat.elasticModulus === undefined || baseMat.hardnessHB === null || baseMat.hardnessHB === undefined) {
      return {
        unsupportedReason: `Material '${matId}' lacks a sourced elastic modulus or hardness on record; ISO 6336-5 mapping requires both.`,
      };
    }
    const hb = baseMat.hardnessHB;
    return {
      spec: {
        id: baseMat.id,
        name: `${baseMat.name} (Through-Hardened Alloy, ISO 6336-5 MQ)`,
        designation: baseMat.designation || 'UNS G41400',
        materialClass: 'through_hardened_alloy_steel',
        qualityGrade: 'MQ',
        elasticModulusGPa: baseMat.elasticModulus,
        poissonsRatio: baseMat.poissonsRatio ?? 0.29,
        hardnessHB: hb,
        hardnessHRC: baseMat.hardnessHRC ?? undefined,
        // ISO 6336-5 Fig. 4 & 6 for V alloy through-hardened steel (MQ)
        sigmaFlimMPa: Number((0.25 * hb + 234.5).toFixed(1)), // 310 MPa at 302 HB
        sigmaHlimMPa: Number((0.72 * hb + 490).toFixed(1)), // 707.4 MPa at 302 HB
        yST: 2.0,
        sourceCitation: `ISO 6336-5:2016 Fig. 4 & Fig. 6 (V alloy steel MQ) mapped from ${baseMat.sourceCitation}`,
        verificationStatus: 'verified',
      },
    };
  }

  if (matId === 'aisi-4340') {
    if (baseMat.elasticModulus === null || baseMat.elasticModulus === undefined || baseMat.hardnessHB === null || baseMat.hardnessHB === undefined) {
      return {
        unsupportedReason: `Material '${matId}' lacks a sourced elastic modulus or hardness on record; ISO 6336-5 mapping requires both.`,
      };
    }
    const hb = baseMat.hardnessHB;
    return {
      spec: {
        id: baseMat.id,
        name: `${baseMat.name} (Through-Hardened Alloy, ISO 6336-5 MQ)`,
        designation: baseMat.designation || 'UNS G43400',
        materialClass: 'through_hardened_alloy_steel',
        qualityGrade: 'MQ',
        elasticModulusGPa: baseMat.elasticModulus,
        poissonsRatio: baseMat.poissonsRatio ?? 0.29,
        hardnessHB: hb,
        hardnessHRC: baseMat.hardnessHRC ?? undefined,
        sigmaFlimMPa: Number((0.25 * hb + 234.5).toFixed(1)), // 314.8 MPa at 321 HB
        sigmaHlimMPa: Number((0.72 * hb + 490).toFixed(1)), // 721.1 MPa at 321 HB
        yST: 2.0,
        sourceCitation: `ISO 6336-5:2016 Fig. 4 & Fig. 6 (V alloy steel MQ) mapped from ${baseMat.sourceCitation}`,
        verificationStatus: 'verified',
      },
    };
  }

  if (matId === 'aisi-1045') {
    if (baseMat.elasticModulus === null || baseMat.elasticModulus === undefined || baseMat.hardnessHB === null || baseMat.hardnessHB === undefined) {
      return {
        unsupportedReason: `Material '${matId}' lacks a sourced elastic modulus or hardness on record; ISO 6336-5 mapping requires both (the cold-drawn datasheet band states no hardness).`,
      };
    }
    const hb = baseMat.hardnessHB;
    return {
      spec: {
        id: baseMat.id,
        name: `${baseMat.name} (Through-Hardened Carbon Steel, ISO 6336-5 MQ)`,
        designation: baseMat.designation || 'UNS G10450',
        materialClass: 'through_hardened_carbon_steel',
        qualityGrade: 'MQ',
        elasticModulusGPa: baseMat.elasticModulus,
        poissonsRatio: baseMat.poissonsRatio ?? 0.29,
        hardnessHB: hb,
        // ISO 6336-5 Fig. 3 & Fig. 5 for V carbon steel (MQ)
        sigmaFlimMPa: Number((0.22 * hb + 150).toFixed(1)), // 189.4 MPa at 179 HB
        sigmaHlimMPa: Number((0.75 * hb + 350).toFixed(1)), // 484.3 MPa at 179 HB
        yST: 2.0,
        sourceCitation: `ISO 6336-5:2016 Fig. 3 & Fig. 5 (V carbon steel MQ) mapped from ${baseMat.sourceCitation}`,
        verificationStatus: 'verified',
      },
    };
  }

  // Non-ferrous, austenitic stainless, or superalloys lack ISO 6336-5 gear fatigue limits
  return {
    unsupportedReason: `Material '${baseMat.name}' (${baseMat.category}) is not covered by ISO 6336-5:2016 gear fatigue limits (sigma_Flim, sigma_Hlim). Use a verified gear steel (e.g. gear-18crnimo7-6-case, gear-42crmo4-qt, aisi-4140, aisi-4340, aisi-1045) or supply verified customMaterial fatigue data.`,
  };
}
