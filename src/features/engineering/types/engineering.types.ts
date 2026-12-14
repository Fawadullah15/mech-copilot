import type { AnalysisRunDTO, Material } from '../../../types';
import type { SavedReportDTO } from '../../../services/workspaceApi';
import type { CadModelDTO } from '../../../services/cadModelsApi';

export type ShaftStaticMode = 'size' | 'verify' | 'size_and_verify';
export type ShaftTorqueUnit = 'N·m' | 'N·mm' | 'lb-ft';
export type ShaftLengthUnit = 'mm' | 'm' | 'inch';
export type ShaftSpeedUnit = 'RPM' | 'rad/s';
export type MaterialSourceKind = 'catalog' | 'manual';

export type EngineeringStatusKind =
  | 'PASSED'
  | 'FAILED'
  | 'UNVERIFIED'
  | 'NEEDS_INPUT'
  | 'UNSUPPORTED'
  | 'ERROR';

export interface EngineeringValidationIssueDTO {
  parameter: string;
  expectedUnit?: string;
  requirement?: string;
  reason?: string;
  message?: string;
}

export interface EngineeringStructuredError {
  code: 'INPUT_INCOMPLETE' | 'UNSUPPORTED_MODEL' | 'HTTP_ERROR' | 'NO_PROJECT';
  status?: number;
  message: string;
  missingInputs?: EngineeringValidationIssueDTO[];
  validationErrors?: EngineeringValidationIssueDTO[];
  unsupportedReasons?: string[];
}

export interface ShaftCalculationFormState {
  mode: ShaftStaticMode;
  loadingCondition: 'static' | 'cyclic_bending';
  geometryType: 'solid_circular' | 'stepped_hollow';
  torqueVal: string;
  torqueUnit: ShaftTorqueUnit;
  momentVal: string;
  momentUnit: ShaftTorqueUnit;
  diameterVal: string;
  diameterUnit: ShaftLengthUnit;
  speedVal: string;
  speedUnit: ShaftSpeedUnit;
  safetyFactorVal: string;
  materialSource: MaterialSourceKind;
  selectedMaterialId: string;
  manualMaterialName: string;
  manualYieldMPa: string;
}

export interface EngineeringHistoryState {
  runs: AnalysisRunDTO[];
  selectedRunId: string | null;
  cadModels: CadModelDTO[];
  reports: SavedReportDTO[];
  loading: boolean;
  error: string | null;
}

export interface MaterialCatalogOption {
  material: Material;
  isVerified: boolean;
  sourceLabel: string;
}
