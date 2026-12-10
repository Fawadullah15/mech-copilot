/**
 * ISO 6336 Cylindrical Spur & Helical Gear Strength Rating Types
 * Covers:
 *  - ISO 6336-1:2019 (General principles & influence factors)
 *  - ISO 6336-2:2019 (Surface durability / pitting)
 *  - ISO 6336-3:2019 (Tooth root bending strength)
 *  - ISO 6336-5:2016 (Strength and quality of materials)
 */

import type {
  CylindricalGearInput,
  GearPairGeometry,
  GearKinematicsResult,
  MeshForcesResult,
  RotationDirection,
} from './types';

export type GearRatingStatus =
  | 'PASS'
  | 'WARNING'
  | 'FAIL'
  | 'NOT_CHECKED'
  | 'INCOMPLETE'
  | 'UNSUPPORTED';

export type GearProvenanceTag =
  | 'CALCULATED'
  | 'VERIFIED_DATABASE'
  | 'USER_PROVIDED'
  | 'IMPORTED'
  | 'CONFIRMED_ASSUMPTION'
  | 'MISSING'
  | 'UNSUPPORTED';

export type GearMaterialClass =
  | 'through_hardened_carbon_steel'
  | 'through_hardened_alloy_steel'
  | 'case_hardened_steel'
  | 'nitrided_steel'
  | 'induction_hardened_steel'
  | 'cast_iron'
  | 'non_ferrous_or_austenitic'
  | 'unverified';

export type GearMaterialQualityGrade = 'ML' | 'MQ' | 'ME';

export interface GearMaterialSpec {
  id: string;
  name: string;
  designation: string;
  materialClass: GearMaterialClass;
  qualityGrade: GearMaterialQualityGrade;
  elasticModulusGPa: number;
  poissonsRatio: number;
  hardnessHB?: number;
  hardnessHRC?: number;
  /** Nominal tooth-root bending fatigue limit sigma_Flim (MPa) at 3e6 cycles per ISO 6336-5 */
  sigmaFlimMPa: number;
  /** Nominal contact stress fatigue limit sigma_Hlim (MPa) at 5e7 cycles per ISO 6336-5 */
  sigmaHlimMPa: number;
  /** Stress correction factor for standard reference test gear (ISO 6336-3 Y_ST = 2.0) */
  yST: number;
  sourceCitation: string;
  verificationStatus: 'verified' | 'unsupported';
  unsupportedReason?: string;
}

export interface GearMaterialInput {
  /** Catalog ID (from src/data/materials.ts or gear-specific ISO 6336-5 catalog) */
  materialId?: string;
  /** Optional explicit verified gear material specification */
  customMaterial?: GearMaterialSpec;
}

export interface GearLoadFactorsInput {
  /** Application factor KA (ISO 6336-1). Must be explicitly provided. */
  applicationFactorKA?: number;
  /** Dynamic factor Kv (ISO 6336-1). Required unless isoAccuracyGrade is provided. */
  dynamicFactorKv?: number;
  /** ISO 1328-1 gear accuracy grade (4..11), used to compute Kv/Kalpha if not directly provided. */
  isoAccuracyGrade?: number;
  /** Face load factor for contact stress KHbeta (ISO 6336-1). Must be explicitly provided. */
  faceLoadFactorKHbeta?: number;
  /** Face load factor for bending stress KFbeta (derived from KHbeta & b/h if omitted). */
  faceLoadFactorKFbeta?: number;
  /** Transverse load factor for contact stress KHalpha (ISO 6336-1). */
  transverseLoadFactorKHalpha?: number;
  /** Transverse load factor for bending stress KFalpha (ISO 6336-1). */
  transverseLoadFactorKFalpha?: number;
}

export interface GearServiceConditionsInput {
  /** Required operating life in hours (used for Z_NT and Y_NT life factors). */
  requiredLifeHours?: number;
  /** Minimum required bending safety factor S_Fmin (must be explicitly provided, e.g. 1.4). */
  minBendingSafetyFactorSFmin?: number;
  /** Minimum required pitting safety factor S_Hmin (must be explicitly provided, e.g. 1.1). */
  minPittingSafetyFactorSHmin?: number;
  /** Kinematic viscosity of lubricant at 40 degC in mm^2/s (cSt), optional for Z_L. */
  lubricantViscosityCSt40?: number;
  /** Mean peak-to-valley tooth flank roughness Rz in micrometers (pinion). */
  surfaceRoughnessRzPinionUm?: number;
  /** Mean peak-to-valley tooth flank roughness Rz in micrometers (wheel). */
  surfaceRoughnessRzWheelUm?: number;
  /** Operating bulk oil/mesh temperature in degC. */
  operatingTemperatureC?: number;
  /** Load mode: 'constant' is supported; 'variable_spectrum' is explicitly UNSUPPORTED (ISO 6336-6). */
  loadSpectrumMode?: 'constant' | 'variable_spectrum';
  /** Optional explicit overrides for lubrication/roughness/size factors. */
  lubricantFactorZL?: number;
  velocityFactorZv?: number;
  roughnessFactorZR?: number;
  workHardeningFactorZW?: number;
  sizeFactorZX?: number;
  bendingSizeFactorYX?: number;
  relativeNotchSensitivityYdeltaRelT?: number;
  relativeSurfaceFactorYRrelT?: number;
}

export interface GearRatingInput {
  pinion: CylindricalGearInput;
  wheel: CylindricalGearInput;
  targetCenterDistanceMm?: number;
  pinionSpeedRpm: number;
  transmittedPowerKw?: number;
  pinionTorqueNm?: number;
  efficiency?: number;
  pinionRotationDirection?: RotationDirection;
  meshOrientationAngleDeg?: number;
  pinionMaterial: GearMaterialInput;
  wheelMaterial: GearMaterialInput;
  loadFactors: GearLoadFactorsInput;
  serviceConditions: GearServiceConditionsInput;
  /** Optional provenance metadata per parameter key */
  inputProvenance?: Record<string, GearProvenanceTag>;
}

export interface MissingOrInvalidGearField {
  parameter: string;
  reason: string;
  expectedUnit?: string;
}

export interface GearLoadFactorsResult {
  KA: number;
  Kv: number;
  KHbeta: number;
  KFbeta: number;
  KHalpha: number;
  KFalpha: number;
  overallLoadFactorK: number;
  methodNotes: string[];
  provenance: Record<string, GearProvenanceTag>;
}

export interface ToothRootBendingMemberResult {
  member: 'pinion' | 'wheel';
  teeth: number;
  virtualTeeth: number;
  loadCycles: number;
  YF: number;
  YS: number;
  Ybeta: number;
  YB: number;
  YDT: number;
  YNT: number;
  YST: number;
  YdeltaRelT: number;
  YRrelT: number;
  YX: number;
  sigmaF0MPa: number;
  sigmaFMPa: number;
  sigmaFlimMPa: number;
  sigmaFEMP: number;
  sigmaFPMPa: number;
  safetyFactorSF: number;
  requiredSFmin: number;
  status: GearRatingStatus;
}

export interface ContactDurabilityResult {
  ZH: number;
  ZE: number;
  Zeps: number;
  Zbeta: number;
  ZB: number;
  ZD: number;
  ZL: number;
  Zv: number;
  ZR: number;
  ZW: number;
  ZX: number;
  sigmaH0MPa: number;
  pinion: {
    loadCycles: number;
    ZNT: number;
    sigmaHMPa: number;
    sigmaHlimMPa: number;
    sigmaHPMPa: number;
    safetyFactorSH: number;
    requiredSHmin: number;
    status: GearRatingStatus;
  };
  wheel: {
    loadCycles: number;
    ZNT: number;
    sigmaHMPa: number;
    sigmaHlimMPa: number;
    sigmaHPMPa: number;
    safetyFactorSH: number;
    requiredSHmin: number;
    status: GearRatingStatus;
  };
}

export interface GearRatingResult {
  status: GearRatingStatus;
  standardReference: string;
  engineVersion: string;
  summary: string;
  missingInputs: MissingOrInvalidGearField[];
  invalidInputs: MissingOrInvalidGearField[];
  unsupportedReasons: string[];
  warnings: string[];
  geometry?: GearPairGeometry;
  kinematics?: GearKinematicsResult;
  meshForces?: MeshForcesResult;
  pinionMaterial?: GearMaterialSpec;
  wheelMaterial?: GearMaterialSpec;
  loadFactors?: GearLoadFactorsResult;
  bending?: {
    pinion: ToothRootBendingMemberResult;
    wheel: ToothRootBendingMemberResult;
  };
  contact?: ContactDurabilityResult;
  limitingMember?: 'pinion' | 'wheel';
  limitingFailureMode?: 'tooth_root_bending' | 'surface_pitting';
  unsupportedFailureModes: Array<{
    mode: string;
    standard: string;
    status: 'NOT_CHECKED' | 'UNSUPPORTED';
    reason: string;
  }>;
  provenance: Record<string, GearProvenanceTag>;
}
