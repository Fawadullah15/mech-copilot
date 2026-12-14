import type { IsoMaterialGroup, Material, ResourceSourceSummaryDTO } from '../../../types';

export interface MaterialRevisionDTO {
  id: string;
  entityType: string;
  entityId: string;
  changeType: string;
  snapshot: Record<string, any>;
  sourceId: string | null;
  changedBy: string;
  changedAt: string;
}

export interface ProjectMaterialSelectionDTO {
  id: string;
  projectId: string;
  materialId: string;
  materialName: string;
  verificationStatus: string;
  materialSnapshot: {
    id: string;
    name: string;
    category?: string;
    grade?: string | null;
    designation?: string;
    standardDesignation?: string | null;
    specification?: string;
    yieldStrength?: number;
    tensileStrength?: number;
    elasticModulus?: number;
    density?: number;
    poissonsRatio?: number | null;
    isoMaterialGroup?: IsoMaterialGroup | null;
    heatTreatmentConditions?: string | null;
    verificationStatus?: string;
    resourceOrigin?: string;
    sourceId?: string | null;
    sourceType?: string | null;
    source?: ResourceSourceSummaryDTO | null;
    capturedAt?: string;
  };
  selectedBy: string;
  selectedAt: string;
}

export interface NewCustomMaterialForm {
  name: string;
  category: string;
  standardDesignation: string;
  isoMaterialGroup: IsoMaterialGroup;
  yieldStrength: string;
  tensileStrength: string;
  elasticModulus: string;
  density: string;
  poissonsRatio: string;
  hardnessHB: string;
  thermalConductivityWmK: string;
  machinabilityRating: string;
  description: string;
}

export const INITIAL_CUSTOM_MATERIAL_FORM: NewCustomMaterialForm = {
  name: '',
  category: 'Alloy Steel',
  standardDesignation: '',
  isoMaterialGroup: 'P',
  yieldStrength: '',
  tensileStrength: '',
  elasticModulus: '',
  density: '',
  poissonsRatio: '',
  hardnessHB: '',
  thermalConductivityWmK: '',
  machinabilityRating: '',
  description: '',
};

export interface MaterialFilterState {
  searchQuery: string;
  category: string;
  isoGroup: 'All' | IsoMaterialGroup;
  verificationFilter: 'all' | 'verified' | 'unverified';
}

// ─── Phase 6 F3: comparison, selection, incomplete review ───────────────────

export interface ComparisonValueDTO {
  materialId: string;
  display: string;
  designValue: number | null;
  value: number | null;
  valueMin: number | null;
  valueMax: number | null;
  basis: string | null;
  provenanceTier: string | null;
  passEligible: boolean;
  sourceName: string | null;
  sourceRef: string | null;
  conditionLabel: string | null;
  sizeRange: string | null;
  revision: number | null;
  missing: boolean;
  notApplicable: boolean;
}

export interface ComparisonRowDTO {
  propertyKey: string;
  label: string;
  unit: string;
  group: 'mechanical' | 'physical';
  values: ComparisonValueDTO[];
  comparable: boolean;
  comparabilityNotes: string[];
}

export interface MaterialComparisonDTO {
  materials: Array<{
    id: string;
    name: string;
    grade: string | null;
    category: string | null;
    condition: string | null;
    productForm: string | null;
    verificationStatus: string | null;
  }>;
  rows: ComparisonRowDTO[];
  tradeoffs: string[];
  warnings: string[];
}

export interface MaterialSelectionEntryDTO {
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
}

export interface MaterialSelectionDTO {
  orderingCriterion: string;
  eligible: MaterialSelectionEntryDTO[];
  ineligible: MaterialSelectionEntryDTO[];
  scopeNote: string;
}

export interface ShaftSelectionRequest {
  powerKw?: number;
  speedRpm?: number;
  torqueNm?: number;
  bendingMomentNm?: number;
  transverseForceN?: number;
  spanMm?: number;
  axialForceN?: number;
  diameterMm?: number;
  lengthMm: number;
  targetSafetyFactor: number;
  criterion?: 'von_mises' | 'tresca';
  maxMassKg?: number;
  candidateMaterialIds?: string[];
  userConfirmedYields?: Record<string, number>;
}

export interface IncompleteMaterialDTO {
  id: string;
  name: string;
  category: string;
  verificationStatus: string;
  completeness: {
    availableProperties: string[];
    missingProperties: string[];
    notApplicableProperties: string[];
    yieldPassEligible: boolean;
    shaftBlockers: string[];
  };
}
