export const SHAFT_STATIC_SOLVER_NAME = 'solid-circular-shaft-static' as const;
export const SHAFT_STATIC_SOLVER_VERSION = '3.0.0-mvp' as const;

export type ShaftStaticStatus =
  | 'PASSED'
  | 'FAILED'
  | 'NEEDS_INPUT'
  | 'UNSUPPORTED'
  | 'UNVERIFIED'
  | 'ERROR';

export type ShaftStaticMode = 'size' | 'verify' | 'size_and_verify';

export type ShaftLengthUnit = 'mm' | 'm' | 'inch';
export type ShaftForceUnit = 'N' | 'kN' | 'lbf';
export type ShaftTorqueUnit = 'N·mm' | 'Nmm' | 'N·m' | 'Nm' | 'lb-ft';
export type ShaftStressUnit = 'MPa' | 'Pa' | 'GPa' | 'psi';
export type ShaftPowerUnit = 'W' | 'kW' | 'hp';
export type ShaftSpeedUnit = 'RPM' | 'rad/s';

export interface QuantityInput<U extends string = string> {
  value: number;
  unit: U;
}

export type MaterialProvenanceKind =
  | 'DATABASE_VERIFIED'
  | 'DATABASE_UNVERIFIED'
  | 'USER_PROVIDED_VERIFIED'
  | 'USER_PROVIDED_UNVERIFIED';

export interface ShaftStaticMaterialInput {
  materialId?: string;
  name?: string;
  grade?: string;
  condition?: string;
  yieldStrength?: QuantityInput<ShaftStressUnit> | number;
  yieldStrengthUnit?: ShaftStressUnit;
  provenance?: MaterialProvenanceKind;
  sourceOrganization?: string;
  sourceDocument?: string;
  sourceIdentifier?: string;
  propertyBasis?: 'minimum_specified' | 'typical' | 'user_supplied';
  dataQualityStatus?: 'verified' | 'unverified' | 'user_supplied';
}

export interface ShaftStaticInput {
  projectId?: string;
  mode?: ShaftStaticMode;
  geometryType?: string;
  loadingCondition?: string;
  shaftFeatures?: string[];
  requestedAnalyses?: string[];

  diameter?: QuantityInput<ShaftLengthUnit> | number;
  diameterUnit?: ShaftLengthUnit;

  torque?: QuantityInput<ShaftTorqueUnit> | number;
  torqueUnit?: ShaftTorqueUnit;

  bendingMoment?: QuantityInput<ShaftTorqueUnit> | number;
  bendingMomentUnit?: ShaftTorqueUnit;

  rotationalSpeed?: QuantityInput<ShaftSpeedUnit> | number;
  rotationalSpeedUnit?: ShaftSpeedUnit;

  power?: QuantityInput<ShaftPowerUnit> | number;
  powerUnit?: ShaftPowerUnit;

  requiredSafetyFactor?: number;
  material?: ShaftStaticMaterialInput;
  materialId?: string;
  applicationDescription?: string;
}

export interface ShaftValidationIssue {
  code: string;
  parameter: string;
  message: string;
  expectedUnit?: string;
}

export interface MaterialSnapshot {
  materialId: string | null;
  name: string;
  grade: string | null;
  condition: string | null;
  yieldStrengthMPa: number;
  provenance: MaterialProvenanceKind;
  propertyBasis: 'minimum_specified' | 'typical' | 'user_supplied';
  dataQualityStatus: 'verified' | 'unverified' | 'user_supplied';
  sourceOrganization: string | null;
  sourceDocument: string | null;
  sourceIdentifier: string | null;
}

export interface ShaftGeometryMetrics {
  diameterMm: number;
  crossSectionAreaMm2: number;
  secondMomentOfAreaMm4: number;
  polarSecondMomentOfAreaMm4: number;
  sectionModulusMm3: number;
  polarSectionModulusMm3: number;
}

export interface PowerTorqueMetrics {
  torqueNmm: number;
  torqueNm: number;
  rotationalSpeedRpm: number;
  angularVelocityRadS: number;
  calculatedPowerW: number;
  calculatedPowerKW: number;
  suppliedPowerW: number | null;
  powerConsistencyChecked: boolean;
  relativePowerDifference: number | null;
}

export interface ShaftStressMetrics {
  bendingMomentNmm: number;
  torqueNmm: number;
  bendingStressMPa: number;
  torsionalShearStressMPa: number;
  vonMisesStressMPa: number;
}

export interface UnboundedSafetyFactor {
  unbounded: true;
  reason: 'ZERO_APPLIED_STRESS';
}

export interface SafetyFactorEvaluation {
  requiredSafetyFactor: number;
  actualSafetyFactor: number | UnboundedSafetyFactor;
  safetyMargin: number | null;
  safetyMarginPercent: number | null;
  satisfied: boolean;
}

export interface ShaftStaticResultContract {
  calculationId: string;
  projectId: string | null;
  solverName: typeof SHAFT_STATIC_SOLVER_NAME;
  solverVersion: typeof SHAFT_STATIC_SOLVER_VERSION;
  mode: ShaftStaticMode;
  status: ShaftStaticStatus;
  timestamp: string;

  inputSnapshot: Record<string, unknown>;
  normalizedInputs: {
    diameterMm: number | null;
    torqueNmm: number | null;
    bendingMomentNmm: number | null;
    rotationalSpeedRpm: number | null;
    suppliedPowerW: number | null;
    requiredSafetyFactor: number | null;
    yieldStrengthMPa: number | null;
  };

  materialSnapshot: MaterialSnapshot | null;
  geometry: ShaftGeometryMetrics | null;
  powerRelationship: PowerTorqueMetrics | null;
  stresses: ShaftStressMetrics | null;
  safetyFactor: SafetyFactorEvaluation | null;

  theoreticalMinDiameterMm: number | null;
  selectedDiameterMm: number | null;
  verifiedDiameterMm: number | null;

  equationsUsed: Array<{
    name: string;
    symbolic: string;
    substituted: string;
    result: string;
  }>;

  missingInputs: ShaftValidationIssue[];
  validationErrors: ShaftValidationIssue[];
  unsupportedReasons: string[];
  warnings: string[];
  assumptions: string[];
  limitations: string[];
  disclaimer: string;
}

export type MaterialLookupFn = (materialId: string) => ShaftStaticMaterialInput | null;
