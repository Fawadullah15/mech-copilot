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
