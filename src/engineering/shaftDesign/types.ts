export const SHAFT_DESIGN_CALCULATION_ID_PREFIX = 'shaft-design' as const;
export const SHAFT_DESIGN_VERSION = 'shaft-design/1.0.0' as const;

export type ShaftDesignStatus = 'PASS' | 'FAIL' | 'INCOMPLETE' | 'INVALID';
export type ShaftDesignCriterion = 'von_mises' | 'tresca';
export type ShaftSupportModel = 'simply_supported_central' | 'cantilever_end';

export type LengthUnit = 'mm' | 'm';
export type ForceUnit = 'N' | 'kN';
export type TorqueUnit = 'Nm' | 'Nmm' | 'N·m' | 'N·mm';
export type PowerUnit = 'W' | 'kW';
export type SpeedUnit = 'RPM' | 'rad/s';
export type StressUnit = 'MPa' | 'Pa' | 'GPa';

export interface Quantity<U extends string = string> {
  value: number;
  unit: U;
}

export interface ShaftDesignMaterialInput {
  materialId?: string;
  manual?: {
    name: string;
    grade?: string;
    yieldStrength: Quantity<StressUnit> | number;
    ultimateTensileStrength?: Quantity<StressUnit> | number;
    elasticModulus?: Quantity<StressUnit> | number;
    sourceNote?: string;
  };
}

export interface ShaftSectionInput {
  id?: string;
  label?: string;
  diameter: Quantity<LengthUnit> | number;
  length?: Quantity<LengthUnit> | number;
  bendingMoment?: Quantity<TorqueUnit> | number;
}

export interface ShaftDesignInput {
  projectId?: string;
  operating?: {
    power?: Quantity<PowerUnit> | number;
    speed?: Quantity<SpeedUnit> | number;
    torque?: Quantity<TorqueUnit> | number;
    operatingConditions?: string;
  };
  loading?: {
    bendingMoment?: Quantity<TorqueUnit> | number;
    transverseForce?: Quantity<ForceUnit> | number;
    span?: Quantity<LengthUnit> | number;
    supportModel?: ShaftSupportModel;
    axialForce?: Quantity<ForceUnit> | number;
    loadingConditions?: string;
  };
  geometry?: {
    diameter?: Quantity<LengthUnit> | number;
    length?: Quantity<LengthUnit> | number;
    sections?: ShaftSectionInput[];
  };
  material?: ShaftDesignMaterialInput;
  requirements?: {
    targetSafetyFactor?: number;
    criterion?: ShaftDesignCriterion;
    selectedDiameter?: Quantity<LengthUnit> | number;
  };
}

export interface ShaftDesignMaterialSnapshot {
  materialId: string | null;
  name: string;
  grade: string | null;
  yieldStrengthMPa: number;
  ultimateTensileStrengthMPa: number | null;
  elasticModulusMPa: number | null;
  provenance: 'DATABASE_VERIFIED' | 'DATABASE_UNVERIFIED' | 'USER_SUPPLIED';
  source: string | null;
  propertyBasis: 'minimum_specified' | 'typical' | 'user_supplied';
}

export type ShaftDesignMaterialLookup = (materialId: string) => ShaftDesignMaterialSnapshot | null;

export interface ShaftDesignIssue {
  code: string;
  parameter: string;
  message: string;
  expectedUnit?: string;
}

export interface OperatingPoint {
  torqueNm: number;
  torqueNmm: number;
  powerW: number | null;
  powerKW: number | null;
  speedRpm: number | null;
  angularVelocityRadS: number | null;
  source: 'torque_direct' | 'power_speed' | 'torque_speed' | 'verified_consistent';
  consistencyChecked: boolean;
  relativeDifference: number | null;
}

export interface SectionResult {
  sectionId: string;
  label: string;
  diameterMm: number;
  lengthMm: number | null;
  bendingMomentNmm: number;
  torqueNmm: number;
  axialForceN: number;
  crossSectionAreaMm2: number;
  secondMomentOfAreaMm4: number;
  polarSecondMomentOfAreaMm4: number;
  bendingStressMPa: number;
  axialStressMPa: number;
  normalStressMPa: number;
  torsionalShearStressMPa: number;
  equivalentStressMPa: number;
  criterion: ShaftDesignCriterion;
  actualSafetyFactor: number | null;
  requiredSafetyFactor: number;
  requiredDiameterMm: number;
  status: 'PASS' | 'FAIL';
}

export interface ShaftDesignResult {
  calculationId: string;
  calculationVersion: typeof SHAFT_DESIGN_VERSION;
  projectId: string | null;
  status: ShaftDesignStatus;
  timestamp: string;
  criterion: ShaftDesignCriterion;
  inputSnapshot: ShaftDesignInput;
  normalizedInputs: {
    torqueNmm: number | null;
    bendingMomentNmm: number | null;
    axialForceN: number;
    diameterMm: number | null;
    lengthMm: number | null;
    targetSafetyFactor: number | null;
  };
  operatingPoint: OperatingPoint | null;
  material: ShaftDesignMaterialSnapshot | null;
  sections: SectionResult[];
  governingSectionId: string | null;
  stresses: {
    bendingStressMPa: number;
    axialStressMPa: number;
    torsionalShearStressMPa: number;
    equivalentStressMPa: number;
  } | null;
  factorOfSafety: {
    actual: number | null;
    required: number | null;
    marginPercent: number | null;
    satisfied: boolean;
  } | null;
  diameters: {
    theoreticalMinimumMm: number | null;
    selectedMm: number | null;
    standardizedMm: number | null;
    standardizedVerified: boolean | null;
    selectedVerified: boolean | null;
  };
  equations: Array<{ name: string; symbolic: string; substituted: string; result: string }>;
  intermediates: Record<string, number | string | null>;
  assumptions: string[];
  limitations: string[];
  warnings: string[];
  missingInputs: ShaftDesignIssue[];
  validationErrors: ShaftDesignIssue[];
  disclaimer: string;
}
