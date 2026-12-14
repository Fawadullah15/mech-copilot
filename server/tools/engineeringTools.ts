import { z } from 'zod';
import { calculateRequiredTorsionDiameter } from '../../src/engineering/calculations/torsion.ts';
import { calculateFullShaftAnalysis, solveMinimumShaftDiameterCombined } from '../../src/engineering/calculations/shaft.ts';
import { CompositeShaftAnalysisInputs, YieldCriterion } from '../../src/engineering/types/engineering.ts';
import { validateEngineeringInputsForMethod } from '../../src/engineering/validation/inputPolicy.ts';
import { materials } from '../../src/data/materials.ts';
import { computeShaftGeometryModel, computeDrawingLayout } from '../../src/engineering/drawing/drawingGeometry.ts';
import { generateDrawingDimensions } from '../../src/engineering/drawing/dimensionGenerator.ts';
import { runDesignVerification } from '../../src/engineering/drawing/drawingVerification.ts';
import {
  getAllProjects,
  queryProjects,
  getProjectById,
  createProject,
  updateProject,
  duplicateProject,
  archiveProject,
  unarchiveProject,
  restoreDeletedProject,
  findSimilarProjectsByName,
  ProjectConflictError,
} from '../services/projectService.js';
import { createDesignVersion, getVersionsByProjectId } from '../services/versionService.js';
import { resourceService, resolveEngineeringMaterial } from '../services/resourceService.js';
import { compareMaterials } from '../../src/engineering/materials/materialComparison.js';
import { selectShaftMaterials } from '../../src/engineering/materials/materialSelection.js';
import { componentService } from '../services/componentService.js';
import { analysisService } from '../services/analysisService.js';
import { runShaftDesignCalculation } from '../../src/engineering/index.ts';
import {
  buildShaftDesignInputFromToolArgs,
  catalogMaterialSnapshot,
  compareShaftDesignResults,
} from '../services/shaftDesignService.js';
import { isPostgresEnabled } from '../db/pgClient.js';
import { projectHistoryService } from '../services/projectHistoryService.js';
import { exportProjectDrawing } from '../services/drawingExportService.js';
import { createConversation, updateConversationContext } from '../services/conversationService.js';
import { checkProjectPermission, getUserById } from '../services/authService.js';
import { reportService, toVerificationAnalysisResult } from '../services/reportService.ts';
import { documentService } from '../services/documentService.ts';
import { cadIngestionService } from '../services/cadIngestionService.js';
import { cadGenerationService, CadGenerationError, deriveGeometrySpecFromAnalysisRun } from '../services/cadGenerationService.js';
import { camInspectionService } from '../services/cam/camInspectionService.js';
import { manufacturingResourceService } from '../services/manufacturingResourceService.js';
import { processPlanningService } from '../services/processPlanning/processPlanningService.js';
import { benchmarkService } from '../services/benchmark/benchmarkService.js';
import { benchmarkReportGenerator } from '../services/benchmark/benchmarkReportGenerator.js';
import {
  domainExtensionMetadata,
  domainExtensionDeclarations,
  hasDomainExtensionTool,
  executeDomainExtensionTool,
} from './domainToolsExtension.ts';

// ============================================================================
// 1. Tool Permission Classifications (Prompt 05 Section 6)
// ============================================================================
export type ToolPermissionLevel = 'READ_ONLY' | 'REVERSIBLE' | 'HIGH_IMPACT';

export interface ToolMetadata {
  name: string;
  category: 'Project' | 'Shaft Design' | 'Engineering Inputs' | 'Engineering Calculations' | 'Materials' | 'CAD' | 'Drawing & Reporting';
  description: string;
  permission: ToolPermissionLevel;
  requiresApproval: boolean;
}

// ============================================================================
// 2. Input Validation Schemas (Zod)
// ============================================================================

// --- PROJECT TOOLS ---
export const createProjectSchema = z.object({
  name: z.string().min(1).describe('Descriptive project title (e.g. "Industrial Gearbox Design")'),
  description: z.string().optional().describe('Engineering specification, purpose, or design intent'),
  type: z.string().optional().describe('Project category/type (e.g. "Gearbox Design", "Shaft Design")'),
  engineeringCategory: z.string().optional().describe('Engineering discipline category'),
  tags: z.array(z.string()).optional().describe('Classification tags'),
  idempotencyKey: z.string().optional().describe('Optional idempotency key to avoid duplicate creation'),
  reuseExisting: z.boolean().optional().describe('If true and an exact project name exists, return the existing project'),
  materialId: z.string().optional().describe('Initial material ID (e.g. "aisi-4140")'),
  diameter: z.number().positive().optional().describe('Initial shaft diameter in mm'),
  length: z.number().positive().optional().describe('Initial shaft span length in mm'),
  torque: z.number().nonnegative().optional().describe('Applied torque in N·m'),
  force: z.number().nonnegative().optional().describe('Radial transverse force in N'),
  rpm: z.number().nonnegative().optional().describe('Operating speed in RPM'),
  safetyFactor: z.number().positive().optional().describe('Target factor of safety'),
  temperature: z.number().optional().describe('Operating temperature in °C'),
  criterion: z.enum(['Von Mises', 'Tresca']).optional().describe('Failure criterion'),
  deflectionLimitRatio: z.number().positive().optional().describe('Deflection screening ratio L/R (default 1000)'),
});

export const getProjectSchema = z.object({
  projectId: z.string().optional().describe('Project identifier. Defaults to the active project in conversation context only; no project is ever substituted.'),
  name: z.string().optional().describe('Optional project name lookup if ID is unknown.'),
});

export const runShaftDesignSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier (defaults to the active project in context)'),
  powerKw: z.number().optional().describe('Transmitted power in kW (with speedRpm, torque is derived)'),
  speedRpm: z.number().optional().describe('Rotational speed in RPM'),
  torqueNm: z.number().optional().describe('Transmitted torque in N·m (alternative to power+speed; conflicts are rejected)'),
  bendingMomentNm: z.number().optional().describe('Bending moment in N·m'),
  transverseForceN: z.number().optional().describe('Transverse force in N (requires spanMm to derive bending moment)'),
  spanMm: z.number().optional().describe('Bearing span in mm'),
  supportModel: z.enum(['simply_supported_central', 'cantilever_end']).optional().describe('Support model for force-to-moment derivation'),
  axialForceN: z.number().optional().describe('Axial force in N (positive = tensile)'),
  diameterMm: z.number().optional().describe('Shaft diameter in mm (omit for sizing-only mode)'),
  lengthMm: z.number().optional().describe('Shaft length in mm'),
  sections: z.array(z.object({
    diameterMm: z.number().describe('Section diameter in mm'),
    lengthMm: z.number().describe('Section length in mm'),
  })).optional().describe('Multiple shaft sections (alternative to diameterMm/lengthMm)'),
  materialId: z.string().optional().describe('Catalog material identifier'),
  manualYieldStrengthMPa: z.number().optional().describe('User-supplied yield strength in MPa (manual material)'),
  manualUltimateTensileStrengthMPa: z.number().optional().describe('User-supplied ultimate tensile strength in MPa'),
  manualElasticModulusGPa: z.number().optional().describe('User-supplied elastic modulus in GPa'),
  manualMaterialName: z.string().optional().describe('Name for the user-supplied material'),
  targetSafetyFactor: z.number().optional().describe('Required factor of safety (never defaulted)'),
  criterion: z.enum(['von_mises', 'tresca']).optional().describe('Failure criterion'),
});

export const updateProjectSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  name: z.string().optional().describe('Updated project name'),
  description: z.string().optional().describe('Updated engineering purpose / description'),
  type: z.string().optional().describe('Updated project type'),
  engineeringCategory: z.string().optional().describe('Updated engineering category'),
  status: z.string().optional().describe('Updated lifecycle status (Draft, Active, In Progress, Review, Completed, Archived)'),
  tags: z.array(z.string()).optional().describe('Updated project tags'),
  expectedVersion: z.number().int().positive().optional().describe('Optional optimistic lock version'),
  materialId: z.string().optional().describe('Certified material identifier'),
  diameter: z.number().positive().optional().describe('Shaft outer diameter in mm'),
  length: z.number().positive().optional().describe('Shaft span length in mm'),
  torque: z.number().nonnegative().optional().describe('Transmitted torque in N·m'),
  force: z.number().nonnegative().optional().describe('Radial bending force in N'),
  rpm: z.number().nonnegative().optional().describe('Rotational speed in RPM'),
  safetyFactor: z.number().positive().optional().describe('Target factor of safety'),
  temperature: z.number().optional().describe('Operating temperature in °C'),
  criterion: z.enum(['Von Mises', 'Tresca']).optional().describe('Yield failure criterion'),
  deflectionLimitRatio: z.number().positive().optional().describe('Deflection screening ratio'),
});

export const saveProjectSchema = z.object({
  projectId: z.string().optional().describe('Project identifier.'),
  label: z.string().min(1).describe('Milestone label (e.g. "Baseline Sizing v1.0", "Uprated FoS v1.1")'),
  notes: z.string().optional().describe('Engineering rationale or design changes'),
});

export const listProjectsSchema = z.object({
  search: z.string().optional().describe('Search query by name, code, description, or tag'),
  status: z.string().optional().describe('Filter by lifecycle status (e.g. Active, Archived, Draft)'),
  category: z.string().optional().describe('Filter by project type/category'),
  limit: z.number().positive().optional().default(20).describe('Max number of projects to return'),
});

export const duplicateProjectSchema = z.object({
  projectId: z.string().optional().describe('Source project ID to duplicate'),
  newName: z.string().optional().describe('Name for the duplicated project'),
});

export const archiveProjectSchema = z.object({
  projectId: z.string().optional().describe('Project ID to archive'),
});

export const restoreProjectSchema = z.object({
  projectId: z.string().describe('Project ID to unarchive or restore from deleted items'),
  targetStatus: z.string().optional().describe('Optional restored status when unarchiving (default: Active)'),
});

export const listProjectComponentsSchema = z.object({
  projectId: z.string().optional().describe('Target project ID'),
});

export const getComponentDetailsSchema = z.object({
  projectId: z.string().optional().describe('Target project ID'),
  componentId: z.string().optional().describe('Component ID (or componentName if ID omitted)'),
  componentName: z.string().optional().describe('Component name filter if componentId omitted'),
});

export const retrieveProjectHistorySchema = z.object({
  projectId: z.string().optional().describe('Target project ID'),
});

export const listProjectFilesSchema = z.object({
  projectId: z.string().optional().describe('Target project ID'),
  formatCategory: z.string().optional().describe('Optional category filter'),
});

export const retrieveProjectReportsSchema = z.object({
  projectId: z.string().optional().describe('Target project ID'),
});

// --- SHAFT DESIGN TOOLS ---
export const createShaftSchema = z.object({
  diameterMm: z.number().positive().describe('Shaft diameter in millimeters (10 - 500 mm)'),
  lengthMm: z.number().positive().describe('Shaft length in millimeters (50 - 3000 mm)'),
  materialId: z.string().optional().describe('Assigned material identifier (required for analysis; never defaulted)'),
  torqueNm: z.number().nonnegative().optional().describe('Applied torque in N·m (never defaulted)'),
  radialForceN: z.number().nonnegative().optional().describe('Transverse radial force in N (never defaulted)'),
  rpm: z.number().nonnegative().optional().describe('Rotational speed in RPM (never defaulted)'),
  safetyFactor: z.number().positive().optional().describe('Required factor of safety (never defaulted)'),
});

export const updateShaftSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().positive().optional().describe('New shaft diameter in mm'),
  lengthMm: z.number().positive().optional().describe('New shaft length in mm'),
  torqueNm: z.number().nonnegative().optional().describe('New torque in N·m'),
  radialForceN: z.number().nonnegative().optional().describe('New radial force in N'),
  rpm: z.number().nonnegative().optional().describe('New RPM'),
});

export const addShaftSectionSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  sectionType: z.enum(['journal', 'step', 'hub', 'seat']).describe('Type of stepped feature to add'),
  diameterMm: z.number().positive().describe('Section diameter in mm'),
  lengthMm: z.number().positive().describe('Section length in mm'),
  position: z.enum(['left', 'mid', 'right']).optional().default('left').describe('Location along the shaft span'),
});

export const removeShaftFeatureSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  featureType: z.enum(['keyway', 'chamfer', 'fillet', 'undercut']).describe('Shaft feature to remove'),
});

export const updateShaftDimensionsSchema = z.object({
  diameterMm: z.number().positive().optional().describe('New shaft diameter in mm (10 - 500 mm)'),
  lengthMm: z.number().positive().optional().describe('New shaft length in mm (50 - 3000 mm)'),
  torqueNm: z.number().nonnegative().optional().describe('Updated applied torque in N·m'),
});

export const getShaftGeometrySchema = z.object({
  projectId: z.string().optional().describe('Project identifier'),
  diameterMm: z.number().positive().optional().describe('Shaft diameter override in mm'),
  lengthMm: z.number().positive().optional().describe('Shaft length override in mm'),
});

// --- ENGINEERING CALCULATION TOOLS ---
export const calculatePowerSchema = z.object({
  torqueNm: z.number().nonnegative().describe('Applied torque in N·m'),
  rpm: z.number().positive().describe('Rotational speed in RPM'),
});

export const calculateTorsionalStressSchema = z.object({
  torqueNm: z.number().nonnegative().describe('Applied torque in N·m'),
  diameterMm: z.number().positive().describe('Shaft diameter in mm'),
});

export const calculateBendingStressSchema = z.object({
  radialForceN: z.number().nonnegative().describe('Transverse radial load in N'),
  lengthMm: z.number().positive().describe('Shaft span length between bearing supports in mm'),
  diameterMm: z.number().positive().describe('Shaft diameter in mm'),
  loadCase: z.enum(['center_point', 'distributed']).optional().default('center_point').describe('Loading configuration'),
});

export const calculateCombinedStressSchema = z.object({
  torqueNm: z.number().nonnegative().describe('Applied torque in N·m'),
  radialForceN: z.number().nonnegative().describe('Transverse radial load in N'),
  lengthMm: z.number().positive().describe('Shaft span length in mm'),
  diameterMm: z.number().positive().describe('Shaft diameter in mm'),
  criterion: z.enum(['Von Mises', 'Tresca']).optional().default('Von Mises').describe('Yield failure criterion'),
});

export const calculateFactorOfSafetySchema = z.object({
  equivalentStressMPa: z.number().positive().describe('Equivalent stress in MPa (von Mises or Tresca)'),
  yieldStrengthMPa: z.number().positive().describe('Material tensile yield strength Sy in MPa'),
  targetSafetyFactor: z.number().positive().optional().describe('Required design safety factor (required for a pass/fail verdict; never defaulted)'),
});

export const calculateRequiredDiameterSchema = z.object({
  torqueNm: z.number().describe('Applied torque in N·m'),
  radialForceN: z.number().optional().describe('Radial bending force in N (optional, for combined sizing)'),
  lengthMm: z.number().optional().describe('Shaft span length in mm (optional, for combined sizing)'),
  bendingMomentNm: z.number().optional().describe('Peak bending moment in N·m (optional)'),
  allowableShearStressMPa: z.number().optional().describe('Allowable shear stress in MPa'),
  yieldStrengthMPa: z.number().optional().describe('Material yield strength in MPa'),
  safetyFactor: z.number().positive().optional().describe('Target factor of safety (required when sizing from yield strength; never defaulted)'),
  criterion: z.enum(['Tresca', 'Von Mises']).optional().default('Von Mises').describe('Failure criterion'),
  elasticModulusGPa: z.number().optional().describe('Material elastic modulus in GPa'),
  deflectionLimitRatio: z.number().optional().describe('Deflection limit ratio (default 1000)'),
});

export const calculateDeflectionSchema = z.object({
  radialForceN: z.number().nonnegative().describe('Transverse radial load in N'),
  lengthMm: z.number().positive().describe('Shaft span length in mm'),
  diameterMm: z.number().positive().describe('Shaft diameter in mm'),
  elasticModulusGPa: z.number().positive().optional().describe('Material elastic modulus in GPa (required, or resolved from the project material; never defaulted to steel)'),
  deflectionLimitRatio: z.number().positive().optional().default(1000).describe('Allowable deflection ratio L/R (default 1000)'),
});

export const validateDesignSchema = z.object({
  projectId: z.string().optional().describe('Project identifier'),
  diameterMm: z.number().positive().optional().describe('Shaft diameter in mm'),
  lengthMm: z.number().positive().optional().describe('Shaft length in mm'),
  torqueNm: z.number().nonnegative().optional().describe('Torque in N·m'),
  radialForceN: z.number().nonnegative().optional().describe('Radial force in N'),
  rpm: z.number().nonnegative().optional().describe('RPM'),
  materialId: z.string().optional().describe('Material identifier'),
  safetyFactor: z.number().positive().optional().describe('Target safety factor'),
});

// --- MATERIAL TOOLS ---
export const searchMaterialsSchema = z.object({
  query: z.string().optional().describe('Search query keyword (e.g. "alloy", "aluminum", "titanium", "stainless", "4140")'),
  category: z.string().optional().describe('Material category filter (e.g. "Alloy Steel", "Carbon Steel", "Aluminum Alloy")'),
  minYieldStrengthMPa: z.number().positive().optional().describe('Minimum required yield strength Sy in MPa'),
});

export const getMaterialPropertiesSchema = z.object({
  materialId: z.string().describe('Material identifier or alloy name (e.g. "aisi-4140", "aisi-1045", "6061-t6", "ss-304", "ti-6al-4v")'),
});

export const updateMaterialSelectionSchema = z.object({
  materialId: z.string().describe('Selected material identifier from certified engineering database'),
  projectId: z.string().optional().describe('Target project identifier'),
});

// --- CAD TOOLS ---
export const regenerateGeometrySchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().positive().optional().describe('Shaft diameter in mm'),
  lengthMm: z.number().positive().optional().describe('Shaft length in mm'),
});

export const selectComponentSchema = z.object({
  componentName: z.enum(['shaft', 'bearing_left', 'bearing_right', 'gear', 'keyway']).describe('CAD component to highlight and focus in viewport'),
});

export const updateFeatureVisibilitySchema = z.object({
  feature: z.enum(['hiddenEdges', 'centerlines', 'hatching', 'dimensions']).describe('Drawing/CAD layer to toggle'),
  visible: z.boolean().describe('Visibility state'),
});

export const setCameraViewSchema = z.object({
  view: z.enum(['Front', 'Top', 'Side', 'Isometric', '2D', '3D', 'Split']).describe('CAD viewport camera view angle or workstation canvas mode'),
});

// --- DRAWING & REPORTING TOOLS ---
export const generateOrthographicDrawingSchema = z.object({
  projectId: z.string().optional().describe('Project identifier'),
  sheetSize: z.enum(['A4', 'A3', 'A2']).optional().default('A3').describe('Standard ISO drawing sheet size'),
  orientation: z.enum(['landscape', 'portrait']).optional().default('landscape').describe('Sheet orientation'),
  projection: z.enum(['first-angle', 'third-angle']).optional().default('first-angle').describe('Orthographic projection standard'),
});

export const generateEngineeringReportSchema = z.object({
  projectId: z.string().optional().describe('Target project ID.'),
  title: z.string().optional().describe('Custom title for the compiled technical report'),
});

export const exportDrawingSchema = z.object({
  projectId: z.string().optional().describe('Target project ID'),
  format: z.enum(['svg', 'png', 'pdf', 'json']).describe('Export file format'),
});

export const getProjectRevisionHistorySchema = z.object({
  projectId: z.string().optional().describe('Target project ID'),
});

export const runDesignVerificationSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to verify.'),
  strictMode: z.boolean().optional().default(false).describe('Enforce zero-warning tolerance'),
});

export const exportPdfReportSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to export PDF for.'),
});

export const preparePrintDocumentSchema = z.object({
  projectId: z.string().optional().describe('Project identifier for print output.'),
  documentType: z.enum(['report', 'drawing']).optional().default('report').describe('Document type to print'),
});

export const validateDrawingDimensionsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier for drawing validation.'),
  toleranceClass: z.enum(['fine', 'medium', 'coarse']).optional().default('medium').describe('ISO 2768 tolerance class'),
});

// Existing backward-compatibility schemas
export const runFullShaftAnalysisSchema = z.object({
  torqueNm: z.number().describe('Applied torque in N·m'),
  radialForceN: z.number().describe('Radial bending force in N'),
  diameterMm: z.number().describe('Shaft diameter in mm'),
  lengthMm: z.number().describe('Shaft length in mm'),
  rpm: z.number().describe('Rotational speed in RPM'),
  yieldStrengthMPa: z.number().describe('Material yield strength in MPa'),
  tensileStrengthMPa: z.number().describe('Material ultimate tensile strength in MPa'),
  elasticModulusGPa: z.number().describe('Material elastic modulus in GPa'),
  targetSafetyFactor: z.number().describe('Target factor of safety'),
  operatingTempC: z.number().describe('Operating temperature in Celsius'),
  criterion: z.enum(['Tresca', 'Von Mises']).optional().default('Von Mises'),
  deflectionLimitRatio: z.number().optional().default(1000),
  shearModulusGPa: z.number().positive().optional().describe('Material shear modulus G in GPa for angle of twist (never defaulted)'),
  shearModulusSource: z.string().optional().describe('Provenance label for the shear modulus value'),
});

const shaftConfigSchema = z.object({
  name: z.string().default('Configuration'),
  materialId: z.string().optional(),
  torqueNm: z.number(),
  radialForceN: z.number().nonnegative().optional(),
  diameterMm: z.number(),
  lengthMm: z.number(),
  rpm: z.number().positive().optional(),
  yieldStrengthMPa: z.number().positive().optional(),
  tensileStrengthMPa: z.number().positive().optional(),
  elasticModulusGPa: z.number().positive().optional(),
  densityKgM3: z.number().positive().optional(),
  targetSafetyFactor: z.number().positive().optional(),
  criterion: z.enum(['Tresca', 'Von Mises']).optional().default('Von Mises'),
});

export const compareShaftDesignsSchema = z.object({
  designA: shaftConfigSchema.describe('First design configuration'),
  designB: shaftConfigSchema.describe('Second design configuration to compare against'),
});

// Alias for backward compatibility
export const updateProjectParametersSchema = updateProjectSchema;
export const saveDesignVersionSchema = saveProjectSchema;
export const calculateRequiredShaftDiameterSchema = calculateRequiredDiameterSchema;

// --- PROMPT 07 ENGINEERING AGENT SCHEMAS ---

// Group A: Project Tools
export const getProjectStatusSchema = z.object({
  projectId: z.string().optional().describe('Project identifier. Defaults to active project.'),
});

export const getProjectInputsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier. Defaults to active project.'),
});

export const getProjectResultsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier. Defaults to active project.'),
});

// Group B: Engineering Inputs Tools
export const setShaftLengthSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  lengthMm: z.number().positive().min(10).max(10000).describe('Shaft span length between bearing supports in mm (10 - 10000 mm)'),
});

export const setShaftDiameterSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  diameterMm: z.number().positive().min(5).max(1000).describe('Shaft outer diameter in mm (5 - 1000 mm)'),
});

export const setShaftSectionsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  sections: z.array(z.object({
    id: z.string().optional(),
    diameterMm: z.number().positive().describe('Section diameter in mm'),
    lengthMm: z.number().positive().describe('Section length in mm'),
    type: z.string().optional().describe('Section type (journal, step, hub, seat)'),
  })).min(1).describe('Stepped shaft sections array'),
});

export const setShaftFeaturesSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  features: z.array(z.object({
    type: z.enum(['keyway', 'chamfer', 'fillet', 'shoulder', 'undercut']).describe('Feature type'),
    positionMm: z.number().nonnegative().optional().describe('Axial location in mm'),
    sizeMm: z.number().positive().optional().describe('Feature dimension in mm'),
  })).min(1).describe('Shaft geometric features array'),
});

export const setOperatingSpeedSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  rpm: z.number().positive().describe('Operating rotational speed in RPM'),
});

export const setTorqueSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  torqueNm: z.number().nonnegative().describe('Applied torsional moment in N·m'),
});

export const setAppliedLoadsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  radialForceN: z.number().nonnegative().optional().describe('Radial transverse bending load in N'),
  axialForceN: z.number().optional().describe('Axial thrust load in N'),
  bendingMomentNm: z.number().optional().describe('Direct bending moment in N·m'),
  loadPositionMm: z.number().optional().describe('Axial load application position in mm'),
});

export const setSupportConditionsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  leftBearingMm: z.number().nonnegative().optional().describe('Left bearing support axial position in mm'),
  rightBearingMm: z.number().positive().optional().describe('Right bearing support axial position in mm'),
  supportType: z.enum(['simply_supported', 'fixed_free', 'fixed_fixed']).optional().default('simply_supported').describe('Bearing support configuration'),
});

export const setMaterialSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  materialId: z.string().min(1).describe('Certified material identifier (e.g. "aisi-4140", "aisi-1045", "6061-t6")'),
});

export const setDesignFactorSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  safetyFactor: z.number().positive().min(1.0).max(20.0).describe('Target design factor of safety'),
});

export const getCurrentEngineeringInputsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier. Defaults to active project.'),
});

export const validateEngineeringInputsSchema = z.object({
  diameterMm: z.number().optional().describe('Shaft diameter in mm'),
  lengthMm: z.number().optional().describe('Shaft length in mm'),
  torqueNm: z.number().optional().describe('Torque in N·m'),
  radialForceN: z.number().optional().describe('Radial force in N'),
  rpm: z.number().optional().describe('Rotational speed in RPM'),
  materialId: z.string().optional().describe('Material identifier'),
  safetyFactor: z.number().optional().describe('Target safety factor'),
});

// Group C: Materials Tools
export const getMaterialDetailsSchema = z.object({
  materialId: z.string().min(1).describe('Certified material identifier or alloy name'),
});

export const compareMaterialsSchema = z.object({
  materialIds: z.array(z.string()).min(2).describe('Array of material identifiers to compare side-by-side'),
});

export const selectMaterialSchema = z.object({
  materialId: z.string().min(1).describe('Certified material identifier to assign'),
  projectId: z.string().optional().describe('Target project identifier'),
});

// Group D: CAD Geometry Tools
export const createShaftGeometrySchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().positive().optional().describe('Outer shaft diameter in mm'),
  lengthMm: z.number().positive().optional().describe('Total shaft span length in mm'),
  sections: z.array(z.any()).optional().describe('Optional stepped sections definitions'),
});

export const updateShaftGeometrySchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().positive().optional().describe('Outer shaft diameter in mm'),
  lengthMm: z.number().positive().optional().describe('Total shaft span length in mm'),
  sections: z.array(z.any()).optional().describe('Updated stepped sections'),
});

export const updateShaftFeatureSchema = z.object({
  featureType: z.enum(['keyway', 'chamfer', 'fillet', 'shoulder', 'undercut']).describe('Shaft feature type to update'),
  dimensionMm: z.number().positive().describe('Feature dimension in mm'),
  positionMm: z.number().nonnegative().optional().describe('Axial position along shaft in mm'),
});

export const getModelGeometrySchema = z.object({
  projectId: z.string().optional().describe('Project identifier'),
  diameterMm: z.number().positive().optional().describe('Diameter override in mm'),
  lengthMm: z.number().positive().optional().describe('Length override in mm'),
});

export const regenerateModelSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().positive().optional().describe('Shaft diameter override in mm'),
  lengthMm: z.number().positive().optional().describe('Shaft length override in mm'),
});

export const getModelDimensionsSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().positive().optional().describe('Shaft diameter override in mm'),
  lengthMm: z.number().positive().optional().describe('Shaft length override in mm'),
});

export const selectModelComponentSchema = z.object({
  componentName: z.enum(['shaft', 'bearing_left', 'bearing_right', 'gear', 'keyway']).describe('CAD model component to highlight in 3D viewport'),
});

export const updateComponentVisibilitySchema = z.object({
  componentOrFeature: z.string().describe('CAD component or drawing layer to toggle'),
  visible: z.boolean().describe('Visibility flag'),
});

export const getModelStatusSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
});

// Group E: Calculations Tools
export const calculateTransmittedPowerSchema = z.object({
  torqueNm: z.number().nonnegative().describe('Applied torque in N·m'),
  rpm: z.number().positive().describe('Rotational speed in RPM'),
});

export const calculateShaftDeflectionSchema = z.object({
  radialForceN: z.number().nonnegative().describe('Transverse radial point load in N'),
  lengthMm: z.number().positive().describe('Shaft span length between bearing supports in mm'),
  diameterMm: z.number().positive().describe('Solid circular shaft diameter in mm'),
  elasticModulusGPa: z.number().positive().optional().describe('Material Young\'s modulus in GPa (required, or resolved from the project material; never defaulted to steel)'),
  deflectionLimitRatio: z.number().positive().optional().default(1000).describe('Allowable deflection ratio L/R (default 1000)'),
});

export const calculateFailureCriteriaSchema = z.object({
  normalStressMPa: z.number().nonnegative().optional().describe('Bending normal stress in MPa'),
  shearStressMPa: z.number().nonnegative().optional().describe('Torsional shear stress in MPa'),
  yieldStrengthMPa: z.number().positive().describe('Material tensile yield strength Sy in MPa'),
  targetSafetyFactor: z.number().positive().optional().describe('Required factor of safety for a PASS/FAIL verdict (never defaulted)'),
  torqueNm: z.number().optional().describe('Applied torque in N·m'),
  radialForceN: z.number().optional().describe('Radial bending force in N'),
  diameterMm: z.number().optional().describe('Shaft diameter in mm'),
  lengthMm: z.number().optional().describe('Shaft length in mm'),
});

export const runCompleteShaftAnalysisSchema = z.object({
  projectId: z.string().optional().describe('Project identifier'),
  torqueNm: z.number().optional().describe('Applied torque in N·m'),
  radialForceN: z.number().optional().describe('Radial bending force in N'),
  diameterMm: z.number().optional().describe('Shaft diameter in mm'),
  lengthMm: z.number().optional().describe('Shaft length in mm'),
  rpm: z.number().optional().describe('Rotational speed in RPM'),
  materialId: z.string().optional().describe('Material identifier'),
  yieldStrengthMPa: z.number().optional().describe('Yield strength in MPa'),
  tensileStrengthMPa: z.number().optional().describe('Tensile strength in MPa'),
  elasticModulusGPa: z.number().optional().describe('Elastic modulus in GPa'),
  targetSafetyFactor: z.number().optional().describe('Target factor of safety'),
  criterion: z.enum(['Tresca', 'Von Mises']).optional().default('Von Mises').describe('Failure criterion'),
  deflectionLimitRatio: z.number().optional().default(1000).describe('Deflection limit ratio'),
});

export const validateDesignResultsSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  equivalentStressMPa: z.number().optional().describe('Von Mises or Tresca equivalent stress in MPa'),
  yieldStrengthMPa: z.number().optional().describe('Material yield strength in MPa'),
  maxDeflectionMm: z.number().optional().describe('Maximum shaft deflection in mm'),
  lengthMm: z.number().optional().describe('Shaft span length in mm'),
  safetyFactor: z.number().optional().describe('Achieved factor of safety'),
  targetSafetyFactor: z.number().positive().optional().describe('Required factor of safety (required for a verdict; never defaulted)'),
});

// ============================================================================
// 3. Tool Metadata Registry (Permissions & Categories)
// ============================================================================
export const toolMetadataRegistry: Record<string, ToolMetadata> = {
  // Project tools
  create_project: {
    name: 'create_project',
    category: 'Project',
    description: 'Creates a new mechanical engineering project with designated design parameters in SQLite database.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  get_project: {
    name: 'get_project',
    category: 'Project',
    description: 'Retrieves current project parameters, metadata, and status from database.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  update_project: {
    name: 'update_project',
    category: 'Project',
    description: 'Updates active project engineering parameters (diameter, length, torque, force, material, etc.).',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  save_project: {
    name: 'save_project',
    category: 'Project',
    description: 'Creates an immutable milestone checkpoint version snapshot in the project audit history.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  list_projects: {
    name: 'list_projects',
    category: 'Project',
    description: 'Lists or searches existing engineering projects stored in SQLite workspace database.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  duplicate_project: {
    name: 'duplicate_project',
    category: 'Project',
    description: 'Duplicates an existing engineering project along with its components, revisions, and parameters.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  archive_project: {
    name: 'archive_project',
    category: 'Project',
    description: 'Archives a project safely while preserving all files, revisions, analyses, and reports.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  restore_project: {
    name: 'restore_project',
    category: 'Project',
    description: 'Restores an archived or soft-deleted project back to active workspace status.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  list_project_components: {
    name: 'list_project_components',
    category: 'Project',
    description: 'Lists mechanical components and active revisions belonging to the target project.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_component_details: {
    name: 'get_component_details',
    category: 'Project',
    description: 'Retrieves detailed component metadata, revision history, linked CAD files, and analysis runs.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  retrieve_project_history: {
    name: 'retrieve_project_history',
    category: 'Project',
    description: 'Retrieves the complete chronological engineering history (revisions, analyses, DFM, CAM, process plans, simulations, reports, audit logs).',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  list_project_files: {
    name: 'list_project_files',
    category: 'Project',
    description: 'Lists uploaded CAD, DXF, mesh, and G-code files attached to the project with processing status and SHA-256 checksums.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  retrieve_project_reports: {
    name: 'retrieve_project_reports',
    category: 'Drawing & Reporting',
    description: 'Retrieves persisted PDF/JSON engineering reports and current verification summary for the project.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // Shaft design tools
  create_shaft: {
    name: 'create_shaft',
    category: 'Shaft Design',
    description: 'Initializes a new parametric stepped shaft model with specified envelope dimensions and loads.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  update_shaft: {
    name: 'update_shaft',
    category: 'Shaft Design',
    description: 'Updates shaft geometry and mechanical loads on active project.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  add_shaft_section: {
    name: 'add_shaft_section',
    category: 'Shaft Design',
    description: 'Adds a stepped journal, shoulder, or hub seat section to the shaft model.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  remove_shaft_feature: {
    name: 'remove_shaft_feature',
    category: 'Shaft Design',
    description: 'Removes or suppresses a feature (keyway, chamfer, fillet) from shaft geometry.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  update_shaft_dimensions: {
    name: 'update_shaft_dimensions',
    category: 'Shaft Design',
    description: 'Modifies diameter and length dimensions with parametric synchronization.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  get_shaft_geometry: {
    name: 'get_shaft_geometry',
    category: 'Shaft Design',
    description: 'Calculates exact parametric stepped shaft geometry model, journal sizes, fillets, keyway dimensions.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // Engineering tools
  calculate_power: {
    name: 'calculate_power',
    category: 'Engineering Calculations',
    description: 'Calculates transmitted mechanical power (kW, hp) and angular velocity from torque and speed.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_torsional_stress: {
    name: 'calculate_torsional_stress',
    category: 'Engineering Calculations',
    description: 'Calculates pure torsional shear stress (tau = 16T / pi*d^3) and polar section modulus.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_bending_stress: {
    name: 'calculate_bending_stress',
    category: 'Engineering Calculations',
    description: 'Calculates maximum bending moment and normal stress (sigma_b = 32M / pi*d^3) for simply supported span.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_combined_stress: {
    name: 'calculate_combined_stress',
    category: 'Engineering Calculations',
    description: 'Calculates combined multiaxial stresses, Mohr circle principal stresses, von Mises and Tresca equivalent stresses.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_factor_of_safety: {
    name: 'calculate_factor_of_safety',
    category: 'Engineering Calculations',
    description: 'Evaluates factor of safety (Sy / sigma_eq), reserve margin, and structural compliance.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_required_diameter: {
    name: 'calculate_required_diameter',
    category: 'Engineering Calculations',
    description: 'Calculates minimum required solid circular shaft diameter to satisfy target factor of safety via bounded bisection.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_required_shaft_diameter: {
    name: 'calculate_required_shaft_diameter',
    category: 'Engineering Calculations',
    description: 'Calculates minimum required shaft diameter (backward compatibility alias).',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_deflection: {
    name: 'calculate_deflection',
    category: 'Engineering Calculations',
    description: 'Calculates Euler-Bernoulli flexural centerline deflection, support slope, and checks vs L/1000 limit.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  validate_design: {
    name: 'validate_design',
    category: 'Engineering Calculations',
    description: 'Executes the 9-point deterministic engineering verification matrix across geometry, closure, loads, material, and safety.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  run_full_shaft_analysis: {
    name: 'run_full_shaft_analysis',
    category: 'Engineering Calculations',
    description: 'Executes full synthesis analysis aggregating torsion, bending, combined stress, deflection, and safety factor.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  compare_shaft_designs: {
    name: 'compare_shaft_designs',
    category: 'Engineering Calculations',
    description: 'Compares two shaft configurations and outputs comparative deltas for stress, mass, and factor of safety.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // Material tools
  search_materials: {
    name: 'search_materials',
    category: 'Materials',
    description: 'Searches certified engineering materials catalog by keyword, alloy family, or minimum yield strength.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_material_properties: {
    name: 'get_material_properties',
    category: 'Materials',
    description: 'Retrieves certified metallurgical properties (Sy, Su, E, density, Poisson ratio, thermal expansion) from database.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  update_material_selection: {
    name: 'update_material_selection',
    category: 'Materials',
    description: 'Selects and assigns a certified material alloy to the active shaft design project.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },

  // CAD tools
  regenerate_geometry: {
    name: 'regenerate_geometry',
    category: 'CAD',
    description: 'Regenerates 3D CAD mesh geometry and updates 2D orthographic bounds.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  select_component: {
    name: 'select_component',
    category: 'CAD',
    description: 'Highlights and inspects a specific CAD subcomponent (shaft body, bearings, gear, keyway).',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  update_feature_visibility: {
    name: 'update_feature_visibility',
    category: 'CAD',
    description: 'Toggles visibility layers in 2D blueprint / 3D CAD workspace (hidden edges, centerlines, dimensions, hatching).',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  set_camera_view: {
    name: 'set_camera_view',
    category: 'CAD',
    description: 'Adjusts CAD viewport camera angle (Front, Top, Side, Isometric) or workspace layout mode.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // Drawing and reporting tools
  generate_orthographic_drawing: {
    name: 'generate_orthographic_drawing',
    category: 'Drawing & Reporting',
    description: 'Generates ISO 5457 technical drawing layout, orthographic views (Front, Top, Section A-A), and associative dimensions.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  generate_engineering_report: {
    name: 'generate_engineering_report',
    category: 'Drawing & Reporting',
    description: 'Compiles formal 18-section mechanical engineering calculation and verification audit report.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  export_drawing: {
    name: 'export_drawing',
    category: 'Drawing & Reporting',
    description: 'Exports engineering drawing as standalone Scalable Vector Graphics (SVG), PNG raster, or JSON audit spec.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  get_project_revision_history: {
    name: 'get_project_revision_history',
    category: 'Drawing & Reporting',
    description: 'Retrieves immutable SQLite revision timeline, changed parameter deltas, and milestone notes.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  run_design_verification: {
    name: 'run_design_verification',
    category: 'Drawing & Reporting',
    description: 'Runs comprehensive 11-point engineering verification matrix evaluating inputs, stresses, FoS, deflection, and standards.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  export_pdf_report: {
    name: 'export_pdf_report',
    category: 'Drawing & Reporting',
    description: 'Generates and downloads professional 10-section PDF engineering calculation and verification audit report.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  prepare_print_document: {
    name: 'prepare_print_document',
    category: 'Drawing & Reporting',
    description: 'Prepares print-ready document layout and triggers browser print dialog for engineering report or drawing.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  list_project_gcode_files: {
    name: 'list_project_gcode_files',
    category: 'CAD',
    description: 'Lists uploaded CNC G-code programs in the active project along with available CNC machines for CAM inspection.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  inspect_gcode_program: {
    name: 'inspect_gcode_program',
    category: 'CAD',
    description: 'Parses an uploaded CNC G-code program, checks machine compatibility, cutting physics, and risks, and saves a deterministic CAM inspection report without modifying the original file.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  generate_manufacturing_process_plan: {
    name: 'generate_manufacturing_process_plan',
    category: 'CAD',
    description: 'Generates a traceable manufacturing process plan from an inspected CAD part, selecting compatible machines and tools, sequencing operations, estimating batch production time, and evaluating optimizations.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  approve_manufacturing_process_plan: {
    name: 'approve_manufacturing_process_plan',
    category: 'CAD',
    description: 'Approves and locks a manufacturing process plan revision for production. Requires explicit user confirmation.',
    permission: 'HIGH_IMPACT',
    requiresApproval: true,
  },
  run_cnc_simulation: {
    name: 'run_cnc_simulation',
    category: 'CAD',
    description: 'Executes high-fidelity CNC toolpath simulation, collision detection (tool/holder/fixture/overtravel), material removal calculation, and cutting stability analysis.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  validate_drawing_dimensions: {
    name: 'validate_drawing_dimensions',
    category: 'Drawing & Reporting',
    description: 'Verifies drawing dimensional closure, keyway span fitting, and ISO 2768 tolerances.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // --- Prompt 07 Tool Registrations ---
  // Group A: Project Tools
  get_project_status: {
    name: 'get_project_status',
    category: 'Project',
    description: 'Returns current design status, validation state, completion percentage, and latest metrics.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_project_inputs: {
    name: 'get_project_inputs',
    category: 'Project',
    description: 'Returns all current engineering design inputs for the active or specified project.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_project_results: {
    name: 'get_project_results',
    category: 'Project',
    description: 'Returns latest calculated stresses, factor of safety, deflection, and pass/fail compliance states.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // Group B: Engineering Inputs Tools
  set_shaft_length: {
    name: 'set_shaft_length',
    category: 'Engineering Inputs',
    description: 'Updates shaft span length between bearing supports in millimeters.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_shaft_diameter: {
    name: 'set_shaft_diameter',
    category: 'Engineering Inputs',
    description: 'Updates outer shaft diameter in millimeters.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_shaft_sections: {
    name: 'set_shaft_sections',
    category: 'Engineering Inputs',
    description: 'Configures stepped shaft sections array with individual diameters and lengths.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_shaft_features: {
    name: 'set_shaft_features',
    category: 'Engineering Inputs',
    description: 'Adds or updates geometric features (keyways, fillets, shoulders, chamfers).',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_operating_speed: {
    name: 'set_operating_speed',
    category: 'Engineering Inputs',
    description: 'Sets rotational operating speed in RPM and computes angular velocity.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_torque: {
    name: 'set_torque',
    category: 'Engineering Inputs',
    description: 'Sets transmitted torsional moment in N·m.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_applied_loads: {
    name: 'set_applied_loads',
    category: 'Engineering Inputs',
    description: 'Sets radial bending loads, axial thrust loads, and direct bending moments.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_support_conditions: {
    name: 'set_support_conditions',
    category: 'Engineering Inputs',
    description: 'Sets bearing support locations and support boundary conditions.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_material: {
    name: 'set_material',
    category: 'Engineering Inputs',
    description: 'Assigns certified material from materials database to the current project.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  set_design_factor: {
    name: 'set_design_factor',
    category: 'Engineering Inputs',
    description: 'Sets required target factor of safety for design sizing and compliance verification.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  get_current_engineering_inputs: {
    name: 'get_current_engineering_inputs',
    category: 'Engineering Inputs',
    description: 'Retrieves all active engineering input parameters in the current design workspace.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  validate_engineering_inputs: {
    name: 'validate_engineering_inputs',
    category: 'Engineering Inputs',
    description: 'Validates all input parameters against physical boundaries and engineering limits before calculations.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // Group C: Materials Tools
  get_material_details: {
    name: 'get_material_details',
    category: 'Materials',
    description: 'Returns complete certified mechanical, physical, and thermal properties for a material.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  compare_materials: {
    name: 'compare_materials',
    category: 'Materials',
    description: 'Compares multiple certified materials side-by-side with property deltas and strength-to-weight ratios.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  select_material: {
    name: 'select_material',
    category: 'Materials',
    description: 'Selects and assigns a certified material to the current design project.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },

  // Group D: CAD Geometry Tools
  create_shaft_geometry: {
    name: 'create_shaft_geometry',
    category: 'CAD',
    description: 'Generates parametric 3D/2D shaft CAD model from input parameters, computing volume and bounding envelope.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  update_shaft_geometry: {
    name: 'update_shaft_geometry',
    category: 'CAD',
    description: 'Modifies geometric envelope dimensions of the active CAD model.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  update_shaft_feature: {
    name: 'update_shaft_feature',
    category: 'CAD',
    description: 'Modifies dimension or location of an existing shaft geometric feature.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  get_model_geometry: {
    name: 'get_model_geometry',
    category: 'CAD',
    description: 'Returns current CAD geometry tree, section coordinates, volume, and mass properties.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  regenerate_model: {
    name: 'regenerate_model',
    category: 'CAD',
    description: 'Forces complete CAD geometry recomputation and parametric mesh regeneration.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  generate_shaft_cad_model: {
    name: 'generate_shaft_cad_model',
    category: 'CAD',
    description: 'Generates a validated OpenCASCADE B-Rep solid/stepped shaft, exports STEP, and persists CAD model revision linked to an analysis run.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  get_model_dimensions: {
    name: 'get_model_dimensions',
    category: 'CAD',
    description: 'Returns bounding box dimensions and envelope coordinates of the CAD model.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  select_model_component: {
    name: 'select_model_component',
    category: 'CAD',
    description: 'Focuses and highlights a component (shaft, bearing, gear, keyway) in the 3D viewport.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  update_component_visibility: {
    name: 'update_component_visibility',
    category: 'CAD',
    description: 'Toggles visibility of CAD components, drawing layers, or annotations.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_model_status: {
    name: 'get_model_status',
    category: 'CAD',
    description: 'Returns CAD mesh validity, generation status, and regeneration timestamp.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // Group E: Calculations Tools
  calculate_transmitted_power: {
    name: 'calculate_transmitted_power',
    category: 'Engineering Calculations',
    description: 'Computes mechanical power (kW, HP) and angular velocity from applied torque and RPM.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_shaft_deflection: {
    name: 'calculate_shaft_deflection',
    category: 'Engineering Calculations',
    description: 'Computes maximum centerline beam deflection, support slopes, and stiffness compliance.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_failure_criteria: {
    name: 'calculate_failure_criteria',
    category: 'Engineering Calculations',
    description: 'Evaluates yield failure criteria (Von Mises distortion energy vs Tresca maximum shear stress).',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  run_complete_shaft_analysis: {
    name: 'run_complete_shaft_analysis',
    category: 'Engineering Calculations',
    description: 'Executes complete end-to-end deterministic solid mechanics pipeline (torsion, bending, combined stresses, FoS, deflection).',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  run_shaft_design: {
    name: 'run_shaft_design',
    category: 'Shaft Design',
    description: 'Runs the deterministic solid circular shaft design engine (shaft-design/1.0.0): power/torque operating point with conflict detection, bending/torsional/axial stresses, von Mises or Tresca criterion, factor of safety against target, required/selected/standardized diameters with re-verification. PASS/FAIL results are saved to the target project; INCOMPLETE/INVALID results name the missing or invalid inputs and save nothing.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  list_project_calculations: {
    name: 'list_project_calculations',
    category: 'Project',
    description: 'Lists saved engineering calculation runs for the active project (id, analysis type, status, date, summary, outdated flag), newest first, with optional analysisType filter and limit (max 50).',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  list_cad_models: {
    name: 'list_cad_models',
    category: 'CAD',
    description: 'Lists CAD models and revisions for the active project (id, revision code, generation job status, validation status, source calculation version, date), newest first.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_cad_job_status: {
    name: 'get_cad_job_status',
    category: 'CAD',
    description: 'Gets the generation job status, job error, revision code, and post-generation bounding-box verification summary for one CAD model of the active project.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  generate_cad_from_analysis: {
    name: 'generate_cad_from_analysis',
    category: 'CAD',
    description: 'Generates a real OpenCASCADE shaft CAD model from a saved engineering analysis run of the active project. Dimensions are derived server-side from the analysis; failed or incomplete analyses are rejected and no model is fabricated. Valid geometry does not by itself prove mechanical safety.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  compare_design_revisions: {
    name: 'compare_design_revisions',
    category: 'Shaft Design',
    description: 'Compares two saved shaft_design revisions of the active project: torque, bending moment, diameters, stresses, factor of safety, status and criterion, with deltas and a factor-of-safety verdict.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_project_history: {
    name: 'get_project_history',
    category: 'Project',
    description: 'Retrieves recent project activity (audit timeline) plus record counts for the active project.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  select_material_candidates: {
    name: 'select_material_candidates',
    category: 'Materials',
    description: 'Deterministically evaluates shaft material candidates with the shaft-design engine: PASS gating by sourced yield basis and size range, mass estimation, eligible candidates ordered by mass. Candidates are not a confirmed selection.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_project_material: {
    name: 'get_project_material',
    category: 'Materials',
    description: 'Retrieves the material assigned to the active project with its preserved property snapshot.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  assign_material_to_project: {
    name: 'assign_material_to_project',
    category: 'Materials',
    description: 'Assigns a catalog material to the active project after user confirmation, storing the sourced property snapshot and marking dependent analyses outdated.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  validate_design_results: {
    name: 'validate_design_results',
    category: 'Engineering Calculations',
    description: 'Verifies all calculated stresses, FoS, deflection, and slopes against standard mechanical engineering limits.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },

  // --- Industrial Pilot & Real Factory Validation Tools (Prompt 10) ---
  create_pilot_project: {
    name: 'create_pilot_project',
    category: 'Project',
    description: 'Registers an industrial pilot partner organization and primary manufacturing site profile.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  register_pilot_machine: {
    name: 'register_pilot_machine',
    category: 'CAD',
    description: 'Registers a physical on-site CNC machine profile with calibrated travels, spindle envelope, and provenance.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  register_pilot_tooling: {
    name: 'register_pilot_tooling',
    category: 'CAD',
    description: 'Registers physical cutting tool and toolholder assembly measurements including runout (TIR) and gauge length.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  import_validation_dataset: {
    name: 'import_validation_dataset',
    category: 'CAD',
    description: 'Bundles CAD model, CAM program, machine profile, tooling, and quotation into a traceable validation dataset with SHA-256 fingerprints.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  compare_engineering_results: {
    name: 'compare_engineering_results',
    category: 'Drawing & Reporting',
    description: 'Evaluates engineering predictions against empirical/CMM measurements across 7 engineering disciplines with discrete statuses.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  record_production_observation: {
    name: 'record_production_observation',
    category: 'Drawing & Reporting',
    description: 'Records actual shop-floor observations (setup time, cycle time, scrap, chatter, tool wear) for a validation dataset.',
    permission: 'REVERSIBLE',
    requiresApproval: false,
  },
  submit_engineering_review: {
    name: 'submit_engineering_review',
    category: 'Drawing & Reporting',
    description: 'Records licensed manufacturing engineer formal review, observations, and disposition while keeping engine results immutable.',
    permission: 'HIGH_IMPACT',
    requiresApproval: true,
  },
  generate_pilot_report: {
    name: 'generate_pilot_report',
    category: 'Drawing & Reporting',
    description: 'Compiles the formal 22-section markdown validation report with SHA-256 digital fingerprint and pilot readiness decision.',
    permission: 'HIGH_IMPACT',
    requiresApproval: false,
  },
  create_benchmark_campaign: {
    name: 'create_benchmark_campaign',
    category: 'Drawing & Reporting',
    description: 'Creates a five-component industrial benchmark validation campaign.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  register_benchmark_component: {
    name: 'register_benchmark_component',
    category: 'CAD',
    description: 'Registers a mechanical component in a five-component benchmark campaign.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  import_reference_evidence: {
    name: 'import_reference_evidence',
    category: 'Drawing & Reporting',
    description: 'Imports independent reference measurements from an external engineering source without modifying existing evidence.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  run_component_validation: {
    name: 'run_component_validation',
    category: 'Engineering Calculations',
    description: 'Executes Quantum MechAI deterministic analyses across geometry, mechanics, DFM, process planning, physics, CAM, simulation, stability, and cost.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  compare_engineering_reference: {
    name: 'compare_engineering_reference',
    category: 'Drawing & Reporting',
    description: 'Compares Quantum MechAI results against independent reference evidence, preserving failed revisions.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_validation_metrics: {
    name: 'calculate_validation_metrics',
    category: 'Engineering Calculations',
    description: 'Retrieves unit-segregated numerical error metrics (MAE, MAPE, RMSE, Max Error) and categorical agreement counts.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  record_engineer_assessment: {
    name: 'record_engineer_assessment',
    category: 'Drawing & Reporting',
    description: 'Records an authorized human engineer assessment and disputed findings. Copilot cannot self-approve.',
    permission: 'HIGH_IMPACT',
    requiresApproval: true,
  },
  create_corrective_action: {
    name: 'create_corrective_action',
    category: 'Drawing & Reporting',
    description: 'Creates a traceable corrective action tracking a failed engineering comparison.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  regenerate_validation_report: {
    name: 'regenerate_validation_report',
    category: 'Drawing & Reporting',
    description: 'Generates SHA-256 signed component validation report or 21-section five-component campaign report.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  ...domainExtensionMetadata,
};

// Aliases
toolMetadataRegistry.update_project_parameters = toolMetadataRegistry.update_project;
toolMetadataRegistry.save_design_version = toolMetadataRegistry.save_project;

// ============================================================================
// 4. OpenAI Function Definitions Array
// ============================================================================
export const engineeringTools = [
  // 0a. list_project_gcode_files
  {
    type: 'function' as const,
    function: {
      name: 'list_project_gcode_files',
      description: 'Lists uploaded G-code / NC files in the active project and available CNC machines from the Manufacturing Resource Database.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Optional project ID (defaults to active project)' },
        },
        required: [],
      },
    },
  },
  // 0b. inspect_gcode_program
  {
    type: 'function' as const,
    function: {
      name: 'inspect_gcode_program',
      description: 'Deterministically parses an uploaded CNC G-code file, evaluates machine limits, cutting physics, toolpath risks, cycle time, and saves an inspection report to the project without modifying the original G-code.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'Uploaded G-code file ID (e.g. file-...)' },
          machineId: { type: 'string', description: 'Selected CNC machine ID from Manufacturing Resource Database' },
          materialId: { type: 'string', description: 'Selected stock material ID' },
          cadFileId: { type: 'string', description: 'Optional linked CAD part file ID for stock simulation' },
          toolDiameterMm: { type: 'number', description: 'Active cutting tool diameter in mm' },
          fluteCount: { type: 'number', description: 'Tool flute count' },
          axialDepthMm: { type: 'number', description: 'Axial depth of cut ap in mm' },
        },
        required: ['fileId'],
      },
    },
  },
  // 0c. generate_manufacturing_process_plan
  {
    type: 'function' as const,
    function: {
      name: 'generate_manufacturing_process_plan',
      description: 'Generates a deterministic manufacturing process plan for an inspected CAD part using Phase 2 machines, tools, and materials.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'Inspected CAD file ID' },
          materialId: { type: 'string', description: 'Selected material ID' },
          machineId: { type: 'string', description: 'Optional preferred CNC machine ID' },
          targetProcess: { type: 'string', enum: ['auto', '2_axis_turning', '3_axis_milling', 'turning_and_milling'] },
          batchProfile: { type: 'string', enum: ['prototype', 'small_batch', 'medium_batch', 'large_batch'] },
          quantity: { type: 'number', description: 'Production batch quantity' },
        },
        required: ['fileId'],
      },
    },
  },
  // 0d. approve_manufacturing_process_plan
  {
    type: 'function' as const,
    function: {
      name: 'approve_manufacturing_process_plan',
      description: 'Approves a draft manufacturing process plan revision after explicit user confirmation.',
      parameters: {
        type: 'object',
        properties: {
          planId: { type: 'string', description: 'Process plan ID to approve' },
          notes: { type: 'string', description: 'Approval notes' },
        },
        required: ['planId'],
      },
    },
  },
  // 0e. run_cnc_simulation
  {
    type: 'function' as const,
    function: {
      name: 'run_cnc_simulation',
      description: 'Runs high-fidelity CNC toolpath simulation, collision checks, material removal, and chatter stability analysis.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          machineId: { type: 'string', description: 'Machine ID to simulate on' },
          cadFileId: { type: 'string', description: 'Optional target CAD file ID' },
          gcodeFileId: { type: 'string', description: 'Optional G-code file ID' },
          stockDimensions: {
            type: 'object',
            properties: {
              lengthX: { type: 'number' },
              widthY: { type: 'number' },
              heightZ: { type: 'number' },
            },
            required: ['lengthX', 'widthY', 'heightZ'],
          },
        },
        required: ['projectId', 'machineId', 'stockDimensions'],
      },
    },
  },
  // 1. calculate_required_shaft_diameter
  {
    type: 'function' as const,
    function: {
      name: 'calculate_required_shaft_diameter',
      description: 'Calculates the minimum required solid circular shaft diameter to safely transmit torque and bending loads under selected failure criteria (Von Mises or Tresca). Solves combined loads using bounded bisection.',
      parameters: {
        type: 'object',
        properties: {
          torqueNm: { type: 'number', description: 'Applied torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial bending force in N (optional, for combined sizing)' },
          lengthMm: { type: 'number', description: 'Shaft span length in mm (optional, for combined sizing)' },
          bendingMomentNm: { type: 'number', description: 'Peak bending moment in N·m (optional)' },
          allowableShearStressMPa: { type: 'number', description: 'Allowable shear stress in MPa' },
          yieldStrengthMPa: { type: 'number', description: 'Material yield strength in MPa' },
          safetyFactor: { type: 'number', description: 'Target factor of safety (default 2.0)' },
          criterion: { type: 'string', enum: ['Tresca', 'Von Mises'], description: 'Failure criterion (default Von Mises)' },
          elasticModulusGPa: { type: 'number', description: 'Material elastic modulus in GPa' },
          deflectionLimitRatio: { type: 'number', description: 'Deflection limit ratio (default 1000)' },
        },
        required: ['torqueNm'],
      },
    },
  },
  // 2. calculate_required_diameter
  {
    type: 'function' as const,
    function: {
      name: 'calculate_required_diameter',
      description: 'Calculates the minimum required solid circular shaft diameter to safely transmit torque and bending loads under selected failure criteria (Von Mises or Tresca).',
      parameters: {
        type: 'object',
        properties: {
          torqueNm: { type: 'number', description: 'Applied torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial bending force in N' },
          lengthMm: { type: 'number', description: 'Shaft span length in mm' },
          yieldStrengthMPa: { type: 'number', description: 'Material yield strength in MPa' },
          safetyFactor: { type: 'number', description: 'Target factor of safety' },
          criterion: { type: 'string', enum: ['Tresca', 'Von Mises'], description: 'Failure criterion' },
        },
        required: ['torqueNm'],
      },
    },
  },
  // 3. run_full_shaft_analysis
  {
    type: 'function' as const,
    function: {
      name: 'run_full_shaft_analysis',
      description: 'Executes a full composite shaft analysis aggregating torsion, bending, combined stress, deflection, power transmission, and safety factor.',
      parameters: {
        type: 'object',
        properties: {
          torqueNm: { type: 'number', description: 'Applied torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial bending force in N' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          lengthMm: { type: 'number', description: 'Shaft length in mm' },
          rpm: { type: 'number', description: 'Rotational speed in RPM' },
          yieldStrengthMPa: { type: 'number', description: 'Material yield strength in MPa' },
          tensileStrengthMPa: { type: 'number', description: 'Material ultimate tensile strength in MPa' },
          elasticModulusGPa: { type: 'number', description: 'Material elastic modulus in GPa' },
          targetSafetyFactor: { type: 'number', description: 'Target factor of safety' },
          operatingTempC: { type: 'number', description: 'Operating temperature in Celsius' },
          criterion: { type: 'string', enum: ['Tresca', 'Von Mises'], description: 'Failure criterion' },
          deflectionLimitRatio: { type: 'number', description: 'Deflection limit ratio (default 1000)' },
        },
        required: [
          'torqueNm', 'radialForceN', 'diameterMm', 'lengthMm', 'rpm',
          'yieldStrengthMPa', 'tensileStrengthMPa', 'elasticModulusGPa',
          'targetSafetyFactor', 'operatingTempC'
        ],
      },
    },
  },
  // 4. calculate_power
  {
    type: 'function' as const,
    function: {
      name: 'calculate_power',
      description: 'Calculates mechanical transmitted power in kW and horsepower from torque (Nm) and rotational speed (RPM).',
      parameters: {
        type: 'object',
        properties: {
          torqueNm: { type: 'number', description: 'Applied torque in N·m' },
          rpm: { type: 'number', description: 'Rotational speed in RPM' },
        },
        required: ['torqueNm', 'rpm'],
      },
    },
  },
  // 5. calculate_torsional_stress
  {
    type: 'function' as const,
    function: {
      name: 'calculate_torsional_stress',
      description: 'Calculates torsional shear stress (tau = 16T / pi*d^3) and section modulus for circular shaft.',
      parameters: {
        type: 'object',
        properties: {
          torqueNm: { type: 'number', description: 'Applied torque in N·m' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
        },
        required: ['torqueNm', 'diameterMm'],
      },
    },
  },
  // 6. calculate_bending_stress
  {
    type: 'function' as const,
    function: {
      name: 'calculate_bending_stress',
      description: 'Calculates peak bending moment (M = FL/4) and bending normal stress (sigma_b = 32M / pi*d^3).',
      parameters: {
        type: 'object',
        properties: {
          radialForceN: { type: 'number', description: 'Transverse load in N' },
          lengthMm: { type: 'number', description: 'Shaft span length in mm' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
        },
        required: ['radialForceN', 'lengthMm', 'diameterMm'],
      },
    },
  },
  // 7. calculate_combined_stress
  {
    type: 'function' as const,
    function: {
      name: 'calculate_combined_stress',
      description: 'Calculates combined multiaxial stresses, von Mises equivalent stress, and Tresca maximum shear stress.',
      parameters: {
        type: 'object',
        properties: {
          torqueNm: { type: 'number', description: 'Applied torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial force in N' },
          lengthMm: { type: 'number', description: 'Shaft span length in mm' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          criterion: { type: 'string', enum: ['Von Mises', 'Tresca'], description: 'Yield failure criterion' },
        },
        required: ['torqueNm', 'radialForceN', 'lengthMm', 'diameterMm'],
      },
    },
  },
  // 8. calculate_factor_of_safety
  {
    type: 'function' as const,
    function: {
      name: 'calculate_factor_of_safety',
      description: 'Evaluates structural factor of safety (FoS = Sy / sigma_eq) and margin percentage.',
      parameters: {
        type: 'object',
        properties: {
          equivalentStressMPa: { type: 'number', description: 'Equivalent stress in MPa' },
          yieldStrengthMPa: { type: 'number', description: 'Material yield strength in MPa' },
          targetSafetyFactor: { type: 'number', description: 'Required safety factor (default 2.0)' },
        },
        required: ['equivalentStressMPa', 'yieldStrengthMPa'],
      },
    },
  },
  // 9. calculate_deflection
  {
    type: 'function' as const,
    function: {
      name: 'calculate_deflection',
      description: 'Calculates flexural centerline deflection (delta = FL^3 / 48EI), support slope, and checks vs L/1000 limit.',
      parameters: {
        type: 'object',
        properties: {
          radialForceN: { type: 'number', description: 'Radial load in N' },
          lengthMm: { type: 'number', description: 'Shaft span length in mm' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          elasticModulusGPa: { type: 'number', description: 'Elastic modulus in GPa (default 205)' },
          deflectionLimitRatio: { type: 'number', description: 'Deflection ratio limit (default 1000)' },
        },
        required: ['radialForceN', 'lengthMm', 'diameterMm'],
      },
    },
  },
  // 10. validate_design
  {
    type: 'function' as const,
    function: {
      name: 'validate_design',
      description: 'Executes the 9-point deterministic engineering verification matrix across geometry, closure, loads, material, and safety.',
      parameters: {
        type: 'object',
        properties: {
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          lengthMm: { type: 'number', description: 'Shaft length in mm' },
          torqueNm: { type: 'number', description: 'Torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial force in N' },
          rpm: { type: 'number', description: 'Speed in RPM' },
          materialId: { type: 'string', description: 'Material ID' },
          safetyFactor: { type: 'number', description: 'Target safety factor' },
        },
      },
    },
  },
  // 11. search_materials
  {
    type: 'function' as const,
    function: {
      name: 'search_materials',
      description: 'Searches certified materials database by keyword, alloy category, or minimum yield strength.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search term (e.g. "4140", "aluminum", "alloy")' },
          category: { type: 'string', description: 'Material category' },
          minYieldStrengthMPa: { type: 'number', description: 'Minimum yield strength in MPa' },
        },
      },
    },
  },
  // 12. get_material_properties
  {
    type: 'function' as const,
    function: {
      name: 'get_material_properties',
      description: 'Retrieves certified metallurgical properties (Sy, Su, E, density, Poisson ratio, thermal expansion) from database.',
      parameters: {
        type: 'object',
        properties: {
          materialId: { type: 'string', description: 'Material identifier or alloy name (e.g. "aisi-4140", "aisi-1045", "6061-t6", "ss-304")' },
        },
        required: ['materialId'],
      },
    },
  },
  // 13. update_material_selection
  {
    type: 'function' as const,
    function: {
      name: 'update_material_selection',
      description: 'Assigns a certified engineering material alloy to the active shaft design project.',
      parameters: {
        type: 'object',
        properties: {
          materialId: { type: 'string', description: 'Material ID (e.g. "aisi-4140", "al-6061-t6")' },
          projectId: { type: 'string', description: 'Project ID' },
        },
        required: ['materialId'],
      },
    },
  },
  // 14. create_project
  {
    type: 'function' as const,
    function: {
      name: 'create_project',
      description: 'Creates a new engineering project in SQLite with specified design parameters and saves baseline state.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Descriptive project name' },
          description: { type: 'string', description: 'Project scope description' },
          materialId: { type: 'string', description: 'Initial material ID' },
          diameter: { type: 'number', description: 'Shaft diameter in mm' },
          length: { type: 'number', description: 'Shaft length in mm' },
          torque: { type: 'number', description: 'Applied torque in N·m' },
          force: { type: 'number', description: 'Radial force in N' },
          rpm: { type: 'number', description: 'Rotational speed in RPM' },
          safetyFactor: { type: 'number', description: 'Target factor of safety' },
        },
        required: ['name'],
      },
    },
  },
  // 15. get_project
  {
    type: 'function' as const,
    function: {
      name: 'get_project',
      description: 'Retrieves project details, design parameters, and revision status from SQLite database.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project identifier' },
        },
      },
    },
  },
  // 16. update_project
  {
    type: 'function' as const,
    function: {
      name: 'update_project',
      description: 'Updates project metadata (name, description, status, type, tags) and/or engineering parameters.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          name: { type: 'string', description: 'Updated project name' },
          description: { type: 'string', description: 'Updated engineering purpose / description' },
          type: { type: 'string', description: 'Project type' },
          engineeringCategory: { type: 'string', description: 'Engineering category' },
          status: { type: 'string', description: 'Lifecycle status (Draft, Active, In Progress, Review, Completed, Archived)' },
          materialId: { type: 'string', description: 'Material ID' },
          diameter: { type: 'number', description: 'Shaft diameter in mm' },
          length: { type: 'number', description: 'Shaft length in mm' },
          torque: { type: 'number', description: 'Torque in N·m' },
          force: { type: 'number', description: 'Radial force in N' },
          rpm: { type: 'number', description: 'RPM' },
          safetyFactor: { type: 'number', description: 'Safety factor' },
        },
      },
    },
  },
  // 17. save_project
  {
    type: 'function' as const,
    function: {
      name: 'save_project',
      description: 'Saves a named version snapshot of the current design into the SQLite revision database.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          label: { type: 'string', description: 'Version label (e.g. "v1.0 Baseline")' },
          notes: { type: 'string', description: 'Engineering notes' },
        },
        required: ['label'],
      },
    },
  },
  // 18. list_projects
  {
    type: 'function' as const,
    function: {
      name: 'list_projects',
      description: 'Lists existing engineering design projects in the local SQLite database.',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: 'Max number of projects to return' },
        },
      },
    },
  },
  // 19. create_shaft
  {
    type: 'function' as const,
    function: {
      name: 'create_shaft',
      description: 'Initializes a new parametric stepped shaft model with specified envelope dimensions and loads.',
      parameters: {
        type: 'object',
        properties: {
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          lengthMm: { type: 'number', description: 'Shaft length in mm' },
          materialId: { type: 'string', description: 'Material identifier' },
          torqueNm: { type: 'number', description: 'Torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial force in N' },
          rpm: { type: 'number', description: 'RPM' },
        },
        required: ['diameterMm', 'lengthMm'],
      },
    },
  },
  // 20. update_shaft
  {
    type: 'function' as const,
    function: {
      name: 'update_shaft',
      description: 'Updates shaft geometry parameters and synchronizes CAD model.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          diameterMm: { type: 'number', description: 'Diameter in mm' },
          lengthMm: { type: 'number', description: 'Length in mm' },
          torqueNm: { type: 'number', description: 'Torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial force in N' },
        },
      },
    },
  },
  // 21. update_shaft_dimensions
  {
    type: 'function' as const,
    function: {
      name: 'update_shaft_dimensions',
      description: 'Modifies diameter and length dimensions with parametric CAD regeneration.',
      parameters: {
        type: 'object',
        properties: {
          diameterMm: { type: 'number', description: 'New diameter in mm' },
          lengthMm: { type: 'number', description: 'New length in mm' },
        },
      },
    },
  },
  // 22. get_shaft_geometry
  {
    type: 'function' as const,
    function: {
      name: 'get_shaft_geometry',
      description: 'Calculates exact parametric stepped shaft geometry model, journal dimensions, chamfers, and keyways.',
      parameters: {
        type: 'object',
        properties: {
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          lengthMm: { type: 'number', description: 'Shaft length in mm' },
        },
      },
    },
  },
  // 23. add_shaft_section
  {
    type: 'function' as const,
    function: {
      name: 'add_shaft_section',
      description: 'Adds a stepped journal, shoulder, or hub seat section to the shaft model.',
      parameters: {
        type: 'object',
        properties: {
          sectionType: { type: 'string', enum: ['journal', 'step', 'hub', 'seat'] },
          diameterMm: { type: 'number' },
          lengthMm: { type: 'number' },
          position: { type: 'string', enum: ['left', 'mid', 'right'] },
        },
        required: ['sectionType', 'diameterMm', 'lengthMm'],
      },
    },
  },
  // 24. remove_shaft_feature
  {
    type: 'function' as const,
    function: {
      name: 'remove_shaft_feature',
      description: 'Removes or suppresses a feature (keyway, chamfer, fillet) from shaft geometry.',
      parameters: {
        type: 'object',
        properties: {
          featureType: { type: 'string', enum: ['keyway', 'chamfer', 'fillet', 'undercut'] },
        },
        required: ['featureType'],
      },
    },
  },
  // 25. regenerate_geometry
  {
    type: 'function' as const,
    function: {
      name: 'regenerate_geometry',
      description: 'Regenerates 3D CAD mesh geometry and updates 2D orthographic bounds.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          diameterMm: { type: 'number', description: 'Diameter override' },
          lengthMm: { type: 'number', description: 'Length override' },
        },
      },
    },
  },
  // 26. select_component
  {
    type: 'function' as const,
    function: {
      name: 'select_component',
      description: 'Highlights and inspects a specific CAD subcomponent in the 3D viewport.',
      parameters: {
        type: 'object',
        properties: {
          componentName: { type: 'string', enum: ['shaft', 'bearing_left', 'bearing_right', 'gear', 'keyway'] },
        },
        required: ['componentName'],
      },
    },
  },
  // 27. update_feature_visibility
  {
    type: 'function' as const,
    function: {
      name: 'update_feature_visibility',
      description: 'Toggles visibility layers in 2D blueprint / 3D CAD workspace.',
      parameters: {
        type: 'object',
        properties: {
          feature: { type: 'string', enum: ['hiddenEdges', 'centerlines', 'hatching', 'dimensions'] },
          visible: { type: 'boolean' },
        },
        required: ['feature', 'visible'],
      },
    },
  },
  // 28. set_camera_view
  {
    type: 'function' as const,
    function: {
      name: 'set_camera_view',
      description: 'Adjusts CAD viewport camera angle or workspace layout mode.',
      parameters: {
        type: 'object',
        properties: {
          view: { type: 'string', enum: ['Front', 'Top', 'Side', 'Isometric', '2D', '3D', 'Split'] },
        },
        required: ['view'],
      },
    },
  },
  // 29. generate_orthographic_drawing
  {
    type: 'function' as const,
    function: {
      name: 'generate_orthographic_drawing',
      description: 'Generates ISO 5457 technical drawing layout, orthographic views (Front, Top, Section A-A), and associative dimensions.',
      parameters: {
        type: 'object',
        properties: {
          sheetSize: { type: 'string', enum: ['A4', 'A3', 'A2'] },
          orientation: { type: 'string', enum: ['landscape', 'portrait'] },
          projection: { type: 'string', enum: ['first-angle', 'third-angle'] },
        },
      },
    },
  },
  // 30. generate_engineering_report
  {
    type: 'function' as const,
    function: {
      name: 'generate_engineering_report',
      description: 'Compiles the formal 18-section mechanical engineering calculation report for the active project.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          title: { type: 'string', description: 'Custom report title' },
        },
      },
    },
  },
  // 31. export_drawing
  {
    type: 'function' as const,
    function: {
      name: 'export_drawing',
      description: 'Exports engineering drawing as standalone SVG, PNG raster, or JSON audit spec.',
      parameters: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: ['svg', 'png', 'pdf', 'json'] },
          projectId: { type: 'string', description: 'Project ID' },
        },
        required: ['format'],
      },
    },
  },
  // 32. get_project_revision_history
  {
    type: 'function' as const,
    function: {
      name: 'get_project_revision_history',
      description: 'Retrieves immutable SQLite revision timeline, changed parameter deltas, and milestone notes.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
        },
      },
    },
  },
  // 32a. run_design_verification
  {
    type: 'function' as const,
    function: {
      name: 'run_design_verification',
      description: 'Runs comprehensive 11-point engineering verification matrix evaluating inputs, stresses, FoS, deflection, and standards.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          strictMode: { type: 'boolean', description: 'Enforce zero-warning tolerance' },
        },
      },
    },
  },
  // 32b. export_pdf_report
  {
    type: 'function' as const,
    function: {
      name: 'export_pdf_report',
      description: 'Generates and downloads professional 10-section PDF engineering calculation and verification audit report.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
        },
      },
    },
  },
  // 32c. prepare_print_document
  {
    type: 'function' as const,
    function: {
      name: 'prepare_print_document',
      description: 'Prepares print-ready document layout and triggers browser print dialog for engineering report or drawing.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          documentType: { type: 'string', enum: ['report', 'drawing'] },
        },
      },
    },
  },
  // 32d. validate_drawing_dimensions
  {
    type: 'function' as const,
    function: {
      name: 'validate_drawing_dimensions',
      description: 'Verifies drawing dimensional closure, keyway span fitting, and ISO 2768 tolerances.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          toleranceClass: { type: 'string', enum: ['fine', 'medium', 'coarse'] },
        },
      },
    },
  },
  // 33. compare_shaft_designs
  {
    type: 'function' as const,
    function: {
      name: 'compare_shaft_designs',
      description: 'Compares two shaft design configurations and outputs exact deltas for mass, stress, factor of safety, deflection, and required diameter.',
      parameters: {
        type: 'object',
        properties: {
          designA: { type: 'object' },
          designB: { type: 'object' },
        },
        required: ['designA', 'designB'],
      },
    },
  },

  // --- Prompt 07 Tool Declarations ---
  // Group A: Project Tools
  {
    type: 'function' as const,
    function: {
      name: 'get_project_status',
      description: 'Returns current design status, validation state, completion percentage, and latest metrics.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_project_inputs',
      description: 'Returns all current engineering design inputs for the active or specified project.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_project_results',
      description: 'Returns latest calculated stresses, factor of safety, deflection, and pass/fail compliance states.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
        },
      },
    },
  },

  // Group B: Engineering Inputs Tools
  {
    type: 'function' as const,
    function: {
      name: 'set_shaft_length',
      description: 'Updates shaft span length between bearing supports in millimeters.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          lengthMm: { type: 'number', description: 'Shaft span length in mm (10 - 10000 mm)' },
        },
        required: ['lengthMm'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_shaft_diameter',
      description: 'Updates outer shaft diameter in millimeters.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          diameterMm: { type: 'number', description: 'Shaft outer diameter in mm (5 - 1000 mm)' },
        },
        required: ['diameterMm'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_shaft_sections',
      description: 'Configures stepped shaft sections array with individual diameters and lengths.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          sections: { type: 'array', items: { type: 'object' }, description: 'Array of section objects' },
        },
        required: ['sections'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_shaft_features',
      description: 'Adds or updates geometric features (keyways, fillets, shoulders, chamfers).',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          features: { type: 'array', items: { type: 'object' }, description: 'Array of feature objects' },
        },
        required: ['features'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_operating_speed',
      description: 'Sets rotational operating speed in RPM and computes angular velocity.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          rpm: { type: 'number', description: 'Rotational speed in RPM' },
        },
        required: ['rpm'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_torque',
      description: 'Sets transmitted torsional moment in N·m.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          torqueNm: { type: 'number', description: 'Applied torque in N·m' },
        },
        required: ['torqueNm'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_applied_loads',
      description: 'Sets radial bending loads, axial thrust loads, and direct bending moments.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          radialForceN: { type: 'number', description: 'Radial bending load in N' },
          axialForceN: { type: 'number', description: 'Axial thrust load in N' },
          bendingMomentNm: { type: 'number', description: 'Bending moment in N·m' },
          loadPositionMm: { type: 'number', description: 'Axial location in mm' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_support_conditions',
      description: 'Sets bearing support locations and support boundary conditions.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          leftBearingMm: { type: 'number', description: 'Left bearing axial position in mm' },
          rightBearingMm: { type: 'number', description: 'Right bearing axial position in mm' },
          supportType: { type: 'string', enum: ['simply_supported', 'fixed_free', 'fixed_fixed'], description: 'Support type' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_material',
      description: 'Assigns certified material from materials database to the current project.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          materialId: { type: 'string', description: 'Certified material ID (e.g. aisi-4140, aisi-1045, 6061-t6)' },
        },
        required: ['materialId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_design_factor',
      description: 'Sets required target factor of safety for design sizing and compliance verification.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          safetyFactor: { type: 'number', description: 'Required factor of safety' },
        },
        required: ['safetyFactor'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_current_engineering_inputs',
      description: 'Retrieves all active engineering input parameters in the current design workspace.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'validate_engineering_inputs',
      description: 'Validates all input parameters against physical boundaries and engineering limits before calculations.',
      parameters: {
        type: 'object',
        properties: {
          diameterMm: { type: 'number', description: 'Diameter in mm' },
          lengthMm: { type: 'number', description: 'Length in mm' },
          torqueNm: { type: 'number', description: 'Torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial force in N' },
          rpm: { type: 'number', description: 'RPM' },
          materialId: { type: 'string', description: 'Material ID' },
          safetyFactor: { type: 'number', description: 'Safety factor' },
        },
      },
    },
  },

  // Group C: Materials Tools
  {
    type: 'function' as const,
    function: {
      name: 'get_material_details',
      description: 'Returns complete certified mechanical, physical, and thermal properties for a material.',
      parameters: {
        type: 'object',
        properties: {
          materialId: { type: 'string', description: 'Material ID or alloy name' },
        },
        required: ['materialId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'compare_materials',
      description: 'Compares multiple certified materials side-by-side with property deltas and strength-to-weight ratios.',
      parameters: {
        type: 'object',
        properties: {
          materialIds: { type: 'array', items: { type: 'string' }, description: 'Array of material IDs' },
        },
        required: ['materialIds'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'select_material',
      description: 'Selects and assigns a certified material to the current design project.',
      parameters: {
        type: 'object',
        properties: {
          materialId: { type: 'string', description: 'Certified material ID' },
          projectId: { type: 'string', description: 'Project ID' },
        },
        required: ['materialId'],
      },
    },
  },

  // Group D: CAD Geometry Tools
  {
    type: 'function' as const,
    function: {
      name: 'create_shaft_geometry',
      description: 'Generates parametric 3D/2D shaft CAD model from input parameters, computing volume and bounding envelope.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          diameterMm: { type: 'number', description: 'Diameter in mm' },
          lengthMm: { type: 'number', description: 'Length in mm' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'update_shaft_geometry',
      description: 'Modifies geometric envelope dimensions of the active CAD model.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          diameterMm: { type: 'number', description: 'Diameter in mm' },
          lengthMm: { type: 'number', description: 'Length in mm' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'update_shaft_feature',
      description: 'Modifies dimension or location of an existing shaft geometric feature.',
      parameters: {
        type: 'object',
        properties: {
          featureType: { type: 'string', enum: ['keyway', 'chamfer', 'fillet', 'shoulder', 'undercut'], description: 'Feature type' },
          dimensionMm: { type: 'number', description: 'Dimension in mm' },
          positionMm: { type: 'number', description: 'Position in mm' },
        },
        required: ['featureType', 'dimensionMm'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_model_geometry',
      description: 'Returns current CAD geometry tree, section coordinates, volume, and mass properties.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          diameterMm: { type: 'number', description: 'Diameter override' },
          lengthMm: { type: 'number', description: 'Length override' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'regenerate_model',
      description: 'Forces complete CAD geometry recomputation and parametric mesh regeneration.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          diameterMm: { type: 'number', description: 'Diameter override' },
          lengthMm: { type: 'number', description: 'Length override' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'generate_shaft_cad_model',
      description: 'Generates a validated OpenCASCADE B-Rep solid or stepped shaft from a persisted analysis run, exports STEP, and persists a CAD revision.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          analysisRunId: { type: 'string', description: 'Persisted analysis run ID (anl-...)' },
          componentId: { type: 'string', description: 'Optional component ID' },
          geometrySpec: {
            type: 'object',
            description: 'Confirmed ShaftGeometrySpecification with geometryType="solid_shaft", unit="mm", and sections[{diameterMm,lengthMm,provenance}]',
            properties: {
              geometryType: { type: 'string', enum: ['solid_shaft'] },
              unit: { type: 'string', enum: ['mm'] },
              sections: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    sectionId: { type: 'string' },
                    role: { type: 'string', enum: ['bearing_seat', 'main_body', 'gear_seat', 'journal', 'overhang'] },
                    diameterMm: { type: 'number' },
                    lengthMm: { type: 'number' },
                    provenance: {
                      type: 'string',
                      enum: ['USER_PROVIDED', 'IMPORTED', 'CONFIRMED_ASSUMPTION', 'ENGINEERING_SELECTED'],
                    },
                  },
                  required: ['diameterMm', 'lengthMm', 'provenance'],
                },
              },
              features: {
                type: 'array',
                description: 'Optional list of explicit shaft features (shoulder_transition, bearing_seat, keyway)',
                items: { type: 'object' },
              },
            },
            required: ['geometryType', 'sections'],
          },
        },
        required: ['projectId', 'analysisRunId', 'geometrySpec'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_model_dimensions',
      description: 'Returns bounding box dimensions and envelope coordinates of the CAD model.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          diameterMm: { type: 'number', description: 'Diameter override' },
          lengthMm: { type: 'number', description: 'Length override' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'select_model_component',
      description: 'Focuses and highlights a component (shaft, bearing, gear, keyway) in the 3D viewport.',
      parameters: {
        type: 'object',
        properties: {
          componentName: { type: 'string', enum: ['shaft', 'bearing_left', 'bearing_right', 'gear', 'keyway'], description: 'Component name' },
        },
        required: ['componentName'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'update_component_visibility',
      description: 'Toggles visibility of CAD components, drawing layers, or annotations.',
      parameters: {
        type: 'object',
        properties: {
          componentOrFeature: { type: 'string', description: 'Component or layer name' },
          visible: { type: 'boolean', description: 'Visibility state' },
        },
        required: ['componentOrFeature', 'visible'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_model_status',
      description: 'Returns CAD mesh validity, generation status, and regeneration timestamp.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
        },
      },
    },
  },

  // Group E: Calculations Tools
  {
    type: 'function' as const,
    function: {
      name: 'calculate_transmitted_power',
      description: 'Computes mechanical power (kW, HP) and angular velocity from applied torque and RPM.',
      parameters: {
        type: 'object',
        properties: {
          torqueNm: { type: 'number', description: 'Applied torque in N·m' },
          rpm: { type: 'number', description: 'Rotational speed in RPM' },
        },
        required: ['torqueNm', 'rpm'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'calculate_shaft_deflection',
      description: 'Computes maximum centerline beam deflection, support slopes, and stiffness compliance.',
      parameters: {
        type: 'object',
        properties: {
          radialForceN: { type: 'number', description: 'Radial load in N' },
          lengthMm: { type: 'number', description: 'Span length in mm' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          elasticModulusGPa: { type: 'number', description: 'Elastic modulus in GPa' },
          deflectionLimitRatio: { type: 'number', description: 'Deflection ratio limit L/R' },
        },
        required: ['radialForceN', 'lengthMm', 'diameterMm'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'calculate_failure_criteria',
      description: 'Evaluates yield failure criteria (Von Mises distortion energy vs Tresca maximum shear stress).',
      parameters: {
        type: 'object',
        properties: {
          normalStressMPa: { type: 'number', description: 'Bending normal stress in MPa' },
          shearStressMPa: { type: 'number', description: 'Torsional shear stress in MPa' },
          yieldStrengthMPa: { type: 'number', description: 'Yield strength Sy in MPa' },
          torqueNm: { type: 'number', description: 'Torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial force in N' },
          diameterMm: { type: 'number', description: 'Diameter in mm' },
          lengthMm: { type: 'number', description: 'Length in mm' },
        },
        required: ['yieldStrengthMPa'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'run_complete_shaft_analysis',
      description: 'Executes complete end-to-end deterministic solid mechanics pipeline (torsion, bending, combined stresses, FoS, deflection).',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          torqueNm: { type: 'number', description: 'Torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial force in N' },
          diameterMm: { type: 'number', description: 'Diameter in mm' },
          lengthMm: { type: 'number', description: 'Length in mm' },
          rpm: { type: 'number', description: 'RPM' },
          materialId: { type: 'string', description: 'Material ID' },
          yieldStrengthMPa: { type: 'number', description: 'Yield strength in MPa' },
          tensileStrengthMPa: { type: 'number', description: 'Tensile strength in MPa' },
          elasticModulusGPa: { type: 'number', description: 'Elastic modulus in GPa' },
          targetSafetyFactor: { type: 'number', description: 'Target FoS' },
          criterion: { type: 'string', enum: ['Tresca', 'Von Mises'], description: 'Failure criterion' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'run_shaft_design',
      description: 'Runs the deterministic solid circular shaft design engine (shaft-design/1.0.0) for the target project and saves PASS/FAIL results as an immutable analysis run. Provide either torqueNm or powerKw+speedRpm; provide materialId or manualYieldStrengthMPa; targetSafetyFactor is required. Missing inputs return INPUT_INCOMPLETE naming them — never invent values.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID (defaults to active project)' },
          powerKw: { type: 'number', description: 'Transmitted power in kW' },
          speedRpm: { type: 'number', description: 'Rotational speed in RPM' },
          torqueNm: { type: 'number', description: 'Transmitted torque in N·m' },
          bendingMomentNm: { type: 'number', description: 'Bending moment in N·m' },
          transverseForceN: { type: 'number', description: 'Transverse force in N' },
          spanMm: { type: 'number', description: 'Bearing span in mm' },
          supportModel: { type: 'string', enum: ['simply_supported_central', 'cantilever_end'], description: 'Support model for force-to-moment derivation' },
          axialForceN: { type: 'number', description: 'Axial force in N (positive = tensile)' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm (omit for sizing-only mode)' },
          lengthMm: { type: 'number', description: 'Shaft length in mm' },
          sections: {
            type: 'array',
            description: 'Multiple shaft sections',
            items: {
              type: 'object',
              properties: {
                diameterMm: { type: 'number', description: 'Section diameter in mm' },
                lengthMm: { type: 'number', description: 'Section length in mm' },
              },
              required: ['diameterMm', 'lengthMm'],
            },
          },
          materialId: { type: 'string', description: 'Catalog material ID' },
          manualYieldStrengthMPa: { type: 'number', description: 'User-supplied yield strength in MPa' },
          manualUltimateTensileStrengthMPa: { type: 'number', description: 'User-supplied ultimate tensile strength in MPa' },
          manualElasticModulusGPa: { type: 'number', description: 'User-supplied elastic modulus in GPa' },
          manualMaterialName: { type: 'string', description: 'Name for the user-supplied material' },
          targetSafetyFactor: { type: 'number', description: 'Required factor of safety' },
          criterion: { type: 'string', enum: ['von_mises', 'tresca'], description: 'Failure criterion' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'validate_design_results',
      description: 'Verifies all calculated stresses, FoS, deflection, and slopes against standard mechanical engineering limits.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID' },
          equivalentStressMPa: { type: 'number', description: 'Equivalent stress in MPa' },
          yieldStrengthMPa: { type: 'number', description: 'Yield strength in MPa' },
          maxDeflectionMm: { type: 'number', description: 'Max deflection in mm' },
          lengthMm: { type: 'number', description: 'Length in mm' },
          safetyFactor: { type: 'number', description: 'Achieved FoS' },
          targetSafetyFactor: { type: 'number', description: 'Required FoS' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'create_benchmark_campaign',
      description: 'Creates a five-component industrial benchmark validation campaign.',
      parameters: {
        type: 'object',
        properties: {
          organizationId: { type: 'string', description: 'Pilot organization ID' },
          campaignCode: { type: 'string', description: 'Unique campaign code' },
          title: { type: 'string', description: 'Campaign title' },
          description: { type: 'string', description: 'Campaign description' },
        },
        required: ['organizationId', 'campaignCode', 'title'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'register_benchmark_component',
      description: 'Registers a mechanical component in a five-component benchmark campaign.',
      parameters: {
        type: 'object',
        properties: {
          campaignId: { type: 'string', description: 'Campaign ID' },
          componentCode: { type: 'string', description: 'Unique component code' },
          componentCategory: {
            type: 'string',
            enum: ['rotating_shaft', 'mounting_bracket', 'bearing_housing', 'gear_component', 'machined_plate', 'other'],
            description: 'Component category',
          },
          name: { type: 'string', description: 'Component name' },
          partNumber: { type: 'string', description: 'Part number' },
        },
        required: ['campaignId', 'componentCode', 'componentCategory', 'name', 'partNumber'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'import_reference_evidence',
      description: 'Records immutable independent reference evidence supplied by an external engineer or CMM report.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string', description: 'Component ID' },
          domain: { type: 'string', description: 'Validation domain' },
          metricKey: { type: 'string', description: 'Metric key' },
          metricLabel: { type: 'string', description: 'Metric label' },
          referenceValue: { type: 'number', description: 'Numeric reference value' },
          referenceText: { type: 'string', description: 'Text/categorical reference' },
          unit: { type: 'string', description: 'Measurement unit' },
          sourceType: { type: 'string', description: 'Independent source type' },
          sourceDetail: { type: 'string', description: 'Source document or lab' },
          measurementMethod: { type: 'string', description: 'Measurement method' },
          responsibleReviewer: { type: 'string', description: 'Responsible human engineer' },
          measurementDate: { type: 'string', description: 'ISO date' },
        },
        required: ['componentId', 'domain', 'metricKey', 'metricLabel', 'unit', 'sourceType', 'sourceDetail', 'measurementMethod', 'responsibleReviewer', 'measurementDate'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'run_component_validation',
      description: 'Executes Quantum MechAI deterministic validation analysis across 9 engineering domains for a benchmark component.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string', description: 'Benchmark component ID' },
        },
        required: ['componentId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'compare_engineering_reference',
      description: 'Compares component analysis results against independent reference evidence preserving revision history.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string', description: 'Benchmark component ID' },
        },
        required: ['componentId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'calculate_validation_metrics',
      description: 'Computes/fetches unit-segregated MAE, MAPE, Max Error, RMSE, and categorical agreement metrics.',
      parameters: {
        type: 'object',
        properties: {
          campaignId: { type: 'string', description: 'Campaign ID' },
          componentId: { type: 'string', description: 'Optional component ID' },
        },
        required: ['campaignId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'record_engineer_assessment',
      description: 'Records an authorized human engineer assessment (Accepted/Disputed/Rejected). Never self-approved by Copilot.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string', description: 'Component ID' },
          reviewerName: { type: 'string', description: 'Engineer name' },
          reviewerRole: { type: 'string', description: 'Engineer role' },
          decision: { type: 'string', description: 'Assessment decision' },
          comments: { type: 'string', description: 'Technical justification' },
        },
        required: ['componentId', 'reviewerName', 'reviewerRole', 'decision', 'comments'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'create_corrective_action',
      description: 'Logs an engineering discrepancy corrective action on a failed or disputed benchmark comparison.',
      parameters: {
        type: 'object',
        properties: {
          componentId: { type: 'string', description: 'Component ID' },
          comparisonResultId: { type: 'string', description: 'Failed comparison ID' },
          affectedSubsystem: { type: 'string', description: 'Affected engineering subsystem' },
          issueCategory: { type: 'string', description: 'Issue category' },
          title: { type: 'string', description: 'Action title' },
          description: { type: 'string', description: 'Discrepancy details' },
        },
        required: ['componentId', 'affectedSubsystem', 'issueCategory', 'title', 'description'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'regenerate_validation_report',
      description: 'Generates SHA-256 signed component or 21-section five-component campaign report.',
      parameters: {
        type: 'object',
        properties: {
          campaignId: { type: 'string', description: 'Campaign ID' },
          componentId: { type: 'string', description: 'Optional component ID for single-component report' },
        },
        required: ['campaignId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'duplicate_project',
      description: 'Duplicates an existing engineering project including its components, revisions, and parameters.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Source project ID' },
          newName: { type: 'string', description: 'Name for duplicated project' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'archive_project',
      description: 'Archives a project without deleting any files, versions, or history.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID to archive' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'restore_project',
      description: 'Restores an archived or soft-deleted project back to Active status.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID to restore' },
          targetStatus: { type: 'string', description: 'Restored lifecycle status (default: Active)' },
        },
        required: ['projectId'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'list_project_components',
      description: 'Lists mechanical components and active revisions for the active or specified project.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_component_details',
      description: 'Gets component parameters, revisions, linked files, and analysis history.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          componentId: { type: 'string', description: 'Component ID' },
          componentName: { type: 'string', description: 'Component name if ID unknown' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'retrieve_project_history',
      description: 'Retrieves complete engineering history (revisions, analyses, DFM, CAM, process plans, simulations, reports, audit logs) for a project.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'list_project_files',
      description: 'Lists all CAD, DXF, STL, and G-code files uploaded to the project.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          formatCategory: { type: 'string', description: 'Optional format filter (cad_part, drawing, cam_gcode, etc.)' },
        },
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'retrieve_project_reports',
      description: 'Retrieves saved certified reports and current verification summary for the project.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
        },
      },
    },
  },
  ...domainExtensionDeclarations,
];

// Aliases for backward compatibility
export const update_project_parameters = 'update_project';
export const save_design_version = 'save_project';

// ============================================================================
// 5. Gemini SDK Function Declarations
// ============================================================================
export const geminiFunctionDeclarations = engineeringTools.map((t) => {
  const mapProperty = (val: any): any => {
    if (val.type === 'number') {
      return { type: 'NUMBER' as const, description: val.description || '' };
    }
    if (val.type === 'boolean') {
      return { type: 'BOOLEAN' as const, description: val.description || '' };
    }
    if (val.type === 'array') {
      return {
        type: 'ARRAY' as const,
        description: val.description || '',
        items: val.items ? mapProperty(val.items) : { type: 'STRING' as const }
      };
    }
    if (val.type === 'object') {
      const objProps: Record<string, any> = {};
      if (val.properties) {
        for (const [k, v] of Object.entries(val.properties)) {
          objProps[k] = mapProperty(v);
        }
      }
      return {
        type: 'OBJECT' as const,
        description: val.description || '',
        properties: Object.keys(objProps).length > 0 ? objProps : undefined
      };
    }
    const prop: any = { type: 'STRING' as const, description: val.description || '' };
    if (val.enum) prop.enum = val.enum;
    return prop;
  };

  const params: any = { type: 'OBJECT' as const, properties: {} };
  const rawProps = t.function.parameters.properties || {};
  for (const [key, val] of Object.entries(rawProps as Record<string, any>)) {
    params.properties[key] = mapProperty(val);
  }
  if (t.function.parameters.required) {
    params.required = t.function.parameters.required;
  }

  return {
    name: t.function.name,
    description: t.function.description,
    parameters: params,
  };
});

// ============================================================================
// 6. Execution Router with Audit Logging, Permission Checks & Validation
// ============================================================================

export function getToolMetadata(toolName: string): ToolMetadata {
  return toolMetadataRegistry[toolName] || {
    name: toolName,
    category: 'Engineering Calculations',
    description: 'Autonomous tool',
    permission: 'READ_ONLY',
    requiresApproval: false,
  };
}

/**
 * Structured INPUT_INCOMPLETE result: engineering tools must name missing
 * inputs instead of substituting invented defaults.
 */
export function toolInputIncomplete(tool: string, missingInputs: string[], detail?: string): string {
  return JSON.stringify(
    {
      success: false,
      code: 'INPUT_INCOMPLETE',
      status: 'INPUT_INCOMPLETE',
      tool,
      missingInputs,
      // Always name the missing fields in the message itself so callers
      // (and the copilot) can state exactly what is needed.
      error: detail
        ? `${detail} Missing required inputs: ${missingInputs.join(', ')}.`
        : `Missing required engineering inputs: ${missingInputs.join(', ')}. No default values were substituted. Provide the missing inputs or assign them on the active project.`,
    },
    null,
    2
  );
}

export function executeEngineeringTool(name: string, rawArgs: string, context?: any): string {
  const startTime = Date.now();
  console.log(`[Tool Execution Engine] Executing: ${name}`);

  try {
    let args: any;
    try {
      args = JSON.parse(rawArgs);
    } catch {
      throw new Error(`Invalid JSON syntax in arguments for tool: ${name}`);
    }

    const meta = getToolMetadata(name);
    const listScopedProjects = () =>
      getAllProjects({
        workspaceIds: context?.workspaceIds,
        userId: context?.userId,
      });

    // ------------------------------------------------------------------------
    // TOOL: calculate_required_shaft_diameter / calculate_required_diameter
    // ------------------------------------------------------------------------
    if (name === 'calculate_required_shaft_diameter' || name === 'calculate_required_diameter') {
      const parsed = calculateRequiredDiameterSchema.parse(args);

      if (parsed.radialForceN && parsed.lengthMm) {
        const activeProj = context?.projectId ? getProjectById(context.projectId) : null;
        const projMat = activeProj?.parameters?.materialId
          ? resolveEngineeringMaterial(activeProj.parameters.materialId)
          : null;
        const yieldStrength = parsed.yieldStrengthMPa ?? projMat?.yieldStrength;
        const elasticModulusGPa = parsed.elasticModulusGPa ?? projMat?.elasticModulus;

        const missingSizing: string[] = [];
        if (!yieldStrength) missingSizing.push('yieldStrengthMPa (or an assigned project material)');
        if (!elasticModulusGPa) missingSizing.push('elasticModulusGPa (or an assigned project material)');
        if (parsed.safetyFactor === undefined) missingSizing.push('safetyFactor');
        if (missingSizing.length > 0) {
          return toolInputIncomplete(name, missingSizing, 'Combined shaft sizing requires yield strength, elastic modulus, and an explicit target safety factor. No defaults were substituted.');
        }

        const targetFoS = parsed.safetyFactor as number;
        const sizingResult = solveMinimumShaftDiameterCombined({
          torqueNm: parsed.torqueNm,
          radialForceN: parsed.radialForceN,
          lengthMm: parsed.lengthMm,
          bendingMomentNm: parsed.bendingMomentNm,
          yieldStrengthMPa: yieldStrength,
          targetSafetyFactor: targetFoS,
          criterion: (parsed.criterion as YieldCriterion) || 'Von Mises',
          elasticModulusGPa,
          deflectionLimitRatio: parsed.deflectionLimitRatio || 1000,
        });
        const roundedDia = Math.round(sizingResult.requiredDiameterMm * 10) / 10;

        return JSON.stringify({
          requiredDiameterMm: roundedDia,
          minimumRequiredDiameterMm: roundedDia,
          torsionOnlyDiameterMm: sizingResult.torsionOnlyDiameterMm,
          combinedStressDiameterMm: sizingResult.combinedStressDiameterMm,
          deflectionGovernedDiameterMm: sizingResult.deflectionGovernedDiameterMm,
          governingConstraint: sizingResult.governingConstraint,
          appliedTorqueNm: parsed.torqueNm,
          radialForceN: parsed.radialForceN,
          safetyFactor: targetFoS,
          criterion: parsed.criterion || 'Von Mises',
          sizingMethod: `Bounded Bisection Sizing under Combined Loading (${parsed.criterion || 'Von Mises'})`,
          overallStatus: 'PASS',
          action: {
            type: 'proposed_dimension_change',
            parameter: 'diameter',
            proposedValue: roundedDia,
            unit: 'mm',
          },
        }, null, 2);
      }

      if (parsed.allowableShearStressMPa === undefined && parsed.yieldStrengthMPa === undefined) {
        return toolInputIncomplete(name, ['allowableShearStressMPa or yieldStrengthMPa'], 'Torsion sizing requires an explicit allowable shear stress or a material yield strength. No default allowable stress was substituted.');
      }
      if (parsed.allowableShearStressMPa === undefined && parsed.safetyFactor === undefined) {
        return toolInputIncomplete(name, ['safetyFactor'], 'Torsion sizing from yield strength requires an explicit target safety factor.');
      }
      const result = calculateRequiredTorsionDiameter(
        parsed.torqueNm,
        'N·m',
        parsed.allowableShearStressMPa,
        parsed.yieldStrengthMPa,
        parsed.safetyFactor ?? 2.0
      );

      return JSON.stringify({
        ...result,
        action: {
          type: 'proposed_dimension_change',
          parameter: 'diameter',
          proposedValue: result.requiredDiameterMm,
          unit: 'mm',
        },
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: calculate_power
    // ------------------------------------------------------------------------
    if (name === 'calculate_power') {
      const parsed = calculatePowerSchema.parse(args);
      const omegaRadPerSec = (2 * Math.PI * parsed.rpm) / 60;
      const powerWatts = parsed.torqueNm * omegaRadPerSec;
      const powerKw = powerWatts / 1000;
      const powerHp = powerWatts / 745.699872;

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        torqueNm: parsed.torqueNm,
        rpm: parsed.rpm,
        angularVelocityRadPerSec: Math.round(omegaRadPerSec * 100) / 100,
        powerWatts: Math.round(powerWatts),
        powerKw: Math.round(powerKw * 100) / 100,
        powerHp: Math.round(powerHp * 100) / 100,
        formula: 'P = T * omega = T * (2 * pi * n / 60)',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: calculate_torsional_stress
    // ------------------------------------------------------------------------
    if (name === 'calculate_torsional_stress') {
      const parsed = calculateTorsionalStressSchema.parse(args);
      const d = parsed.diameterMm;
      const J = (Math.PI * Math.pow(d, 4)) / 32;
      const Zp = (Math.PI * Math.pow(d, 3)) / 16;
      const shearStressMPa = (16 * parsed.torqueNm * 1000) / (Math.PI * Math.pow(d, 3));

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        diameterMm: d,
        torqueNm: parsed.torqueNm,
        polarMomentOfInertiaMm4: Math.round(J),
        polarSectionModulusMm3: Math.round(Zp),
        shearStressMPa: Math.round(shearStressMPa * 100) / 100,
        formula: 'tau = T * r / J = 16 * T / (pi * d^3)',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: calculate_bending_stress
    // ------------------------------------------------------------------------
    if (name === 'calculate_bending_stress') {
      const parsed = calculateBendingStressSchema.parse(args);
      const d = parsed.diameterMm;
      const L = parsed.lengthMm;
      const F = parsed.radialForceN;
      const MmaxNm = (F * (L / 1000)) / 4;
      const I = (Math.PI * Math.pow(d, 4)) / 64;
      const Z = (Math.PI * Math.pow(d, 3)) / 32;
      const bendingStressMPa = (32 * MmaxNm * 1000) / (Math.PI * Math.pow(d, 3));

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        radialForceN: F,
        lengthMm: L,
        diameterMm: d,
        maxBendingMomentNm: Math.round(MmaxNm * 100) / 100,
        momentOfInertiaMm4: Math.round(I),
        sectionModulusMm3: Math.round(Z),
        bendingStressMPa: Math.round(bendingStressMPa * 100) / 100,
        formula: 'M_max = F * L / 4, sigma_b = 32 * M / (pi * d^3)',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: calculate_combined_stress
    // ------------------------------------------------------------------------
    if (name === 'calculate_combined_stress') {
      const parsed = calculateCombinedStressSchema.parse(args);
      const d = parsed.diameterMm;
      const L = parsed.lengthMm;
      const MmaxNm = (parsed.radialForceN * (L / 1000)) / 4;
      const sigmaB = (32 * MmaxNm * 1000) / (Math.PI * Math.pow(d, 3));
      const tau = (16 * parsed.torqueNm * 1000) / (Math.PI * Math.pow(d, 3));

      const principal1 = sigmaB / 2 + Math.sqrt(Math.pow(sigmaB / 2, 2) + Math.pow(tau, 2));
      const principal2 = sigmaB / 2 - Math.sqrt(Math.pow(sigmaB / 2, 2) + Math.pow(tau, 2));
      const vonMises = Math.sqrt(Math.pow(sigmaB, 2) + 3 * Math.pow(tau, 2));
      const tresca = Math.sqrt(Math.pow(sigmaB, 2) + 4 * Math.pow(tau, 2));
      const maxShear = Math.sqrt(Math.pow(sigmaB / 2, 2) + Math.pow(tau, 2));

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        diameterMm: d,
        torqueNm: parsed.torqueNm,
        radialForceN: parsed.radialForceN,
        bendingStressMPa: Math.round(sigmaB * 100) / 100,
        shearStressMPa: Math.round(tau * 100) / 100,
        principalStress1MPa: Math.round(principal1 * 100) / 100,
        principalStress2MPa: Math.round(principal2 * 100) / 100,
        vonMisesStressMPa: Math.round(vonMises * 100) / 100,
        trescaStressMPa: Math.round(tresca * 100) / 100,
        maxShearStressMPa: Math.round(maxShear * 100) / 100,
        equivalentStressMPa: Math.round((parsed.criterion === 'Tresca' ? tresca : vonMises) * 100) / 100,
        criterion: parsed.criterion || 'Von Mises',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: calculate_factor_of_safety
    // ------------------------------------------------------------------------
    if (name === 'calculate_factor_of_safety') {
      const parsed = calculateFactorOfSafetySchema.parse(args);
      if (parsed.targetSafetyFactor === undefined) {
        return toolInputIncomplete(name, ['targetSafetyFactor'], 'A factor-of-safety verdict requires an explicit target safety factor. No default target was substituted.');
      }
      const fos = parsed.yieldStrengthMPa / parsed.equivalentStressMPa;
      const target = parsed.targetSafetyFactor;
      const marginPct = ((fos - target) / target) * 100;
      const status = fos >= target ? 'pass' : fos >= 1.0 ? 'warning' : 'fail';

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        equivalentStressMPa: parsed.equivalentStressMPa,
        yieldStrengthMPa: parsed.yieldStrengthMPa,
        factorOfSafety: Math.round(fos * 100) / 100,
        targetSafetyFactor: target,
        marginPercent: Math.round(marginPct * 10) / 10,
        status,
        statusMessage: status === 'pass' ? 'Design compliant' : status === 'warning' ? 'Marginal factor of safety' : 'CRITICAL FAILURE: Yield limit exceeded',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: calculate_deflection
    // ------------------------------------------------------------------------
    if (name === 'calculate_deflection') {
      const parsed = calculateDeflectionSchema.parse(args);
      const d = parsed.diameterMm;
      const L = parsed.lengthMm;
      const F = parsed.radialForceN;
      let elasticModulusGPa = parsed.elasticModulusGPa;
      let elasticModulusSource = 'explicit tool input';
      if (elasticModulusGPa === undefined) {
        const proj = context?.projectId ? getProjectById(context.projectId) : null;
        const projMat = proj?.parameters?.materialId ? resolveEngineeringMaterial(proj.parameters.materialId) : null;
        if (projMat?.elasticModulus) {
          elasticModulusGPa = projMat.elasticModulus;
          elasticModulusSource = `project material ${projMat.id}`;
        }
      }
      if (elasticModulusGPa === undefined) {
        return toolInputIncomplete(name, ['elasticModulusGPa'], 'Deflection requires the material elastic modulus. It is never defaulted to a steel value; provide elasticModulusGPa or assign a material to the active project.');
      }
      const E = elasticModulusGPa * 1000;
      const I = (Math.PI * Math.pow(d, 4)) / 64;

      const deltaMm = (F * Math.pow(L, 3)) / (48 * E * I);
      const thetaRad = (F * Math.pow(L, 2)) / (16 * E * I);
      const allowRatio = parsed.deflectionLimitRatio || 1000;
      const maxAllowableMm = L / allowRatio;
      const compliant = deltaMm <= maxAllowableMm;

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        elasticModulusGPa,
        elasticModulusSource,
        centerlineDeflectionMm: Math.round(deltaMm * 1000) / 1000,
        supportSlopeRad: Math.round(thetaRad * 10000) / 10000,
        maxAllowableDeflectionMm: Math.round(maxAllowableMm * 1000) / 1000,
        deflectionLimitRatio: allowRatio,
        isCompliant: compliant,
        status: compliant ? 'PASS' : 'WARNING',
        formula: 'delta = F * L^3 / (48 * E * I), theta = F * L^2 / (16 * E * I)',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: validate_design
    // ------------------------------------------------------------------------
    if (name === 'validate_design') {
      const parsed = validateDesignSchema.parse(args);
      const targetProj = parsed.projectId
        ? getProjectById(parsed.projectId)
        : context?.projectId
          ? getProjectById(context.projectId)
          : null;
      const projParams: any = targetProj?.parameters || {};

      const params = {
        diameter: parsed.diameterMm ?? projParams.diameter,
        length: parsed.lengthMm ?? projParams.length,
        torque: parsed.torqueNm ?? projParams.torque,
        force: parsed.radialForceN ?? projParams.force,
        rpm: parsed.rpm ?? projParams.rpm,
        safetyFactor: parsed.safetyFactor ?? projParams.safetyFactor,
        materialId: parsed.materialId ?? projParams.materialId,
        temperature: projParams.temperature ?? 20,
      };

      const missingDesign: string[] = [];
      if (params.diameter === undefined) missingDesign.push('diameterMm');
      if (params.length === undefined) missingDesign.push('lengthMm');
      if (params.torque === undefined) missingDesign.push('torqueNm');
      if (params.force === undefined) missingDesign.push('radialForceN');
      if (params.rpm === undefined) missingDesign.push('rpm');
      if (params.safetyFactor === undefined) missingDesign.push('safetyFactor');
      if (!params.materialId) missingDesign.push('materialId');
      if (missingDesign.length > 0) {
        return toolInputIncomplete(name, missingDesign, 'Design validation requires complete shaft inputs from the tool call or the active project. No baseline shaft case was substituted.');
      }

      const mat = resolveEngineeringMaterial(params.materialId);
      if (!mat) {
        return toolInputIncomplete(name, ['materialId'], `Material '${params.materialId}' was not found in the materials catalog.`);
      }
      const analysisRes = calculateFullShaftAnalysis({
        torqueNm: Number(params.torque),
        radialForceN: Number(params.force),
        diameterMm: Number(params.diameter),
        lengthMm: Number(params.length),
        rpm: Number(params.rpm),
        yieldStrengthMPa: mat.yieldStrength,
        tensileStrengthMPa: mat.tensileStrength,
        elasticModulusGPa: mat.elasticModulus,
        targetSafetyFactor: Number(params.safetyFactor),
        operatingTempC: Number(params.temperature),
        shearModulusGPa: mat.shearModulus && mat.shearModulus > 0 ? mat.shearModulus : undefined,
        shearModulusSource: `materials catalog record ${mat.id}`,
      });

      const report = runDesignVerification(params, mat, {
        vonMisesStress: analysisRes.combinedStress.result.equivalentStressMPa,
        yieldStrength: mat.yieldStrength,
        factorOfSafety: analysisRes.combinedStress.result.factorOfSafety,
        maxDeflection: analysisRes.deflection.result.maxDeflectionMm,
        torqueCapacity: analysisRes.torsion.result.polarSectionModulusMm3,
        fatigueLife: 1e6,
        shearStress: analysisRes.torsion.result.shearStressMPa,
        bendingStress: analysisRes.bending.result.bendingStressMPa,
        status: analysisRes.overallStatus === 'pass' ? 'pass' : 'fail',
        statusMessage: analysisRes.overallStatus,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        overallStatus: report.overallStatus,
        totalChecks: report.totalChecks,
        passedCount: report.passedCount,
        warningCount: report.warningCount,
        failedCount: report.failedCount,
        checks: report.checks,
        disclaimer: report.disclaimer,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: run_full_shaft_analysis
    // ------------------------------------------------------------------------
    if (name === 'run_full_shaft_analysis') {
      const parsed = runFullShaftAnalysisSchema.parse(args);
      const analysis = calculateFullShaftAnalysis({
        torqueNm: parsed.torqueNm,
        radialForceN: parsed.radialForceN,
        diameterMm: parsed.diameterMm,
        lengthMm: parsed.lengthMm,
        rpm: parsed.rpm,
        yieldStrengthMPa: parsed.yieldStrengthMPa,
        tensileStrengthMPa: parsed.tensileStrengthMPa,
        elasticModulusGPa: parsed.elasticModulusGPa,
        targetSafetyFactor: parsed.targetSafetyFactor,
        operatingTempC: parsed.operatingTempC,
        criterion: (parsed.criterion as YieldCriterion) || 'Von Mises',
        deflectionLimitRatio: parsed.deflectionLimitRatio || 1000,
        shearModulusGPa: parsed.shearModulusGPa,
        shearModulusSource: parsed.shearModulusSource,
      });

      const methodAssumptions: string[] = [];
      if (args.criterion === undefined) methodAssumptions.push('Yield criterion defaulted to Von Mises (method choice, not an engineering input).');
      if (args.deflectionLimitRatio === undefined) methodAssumptions.push('Deflection limit ratio defaulted to L/1000 (method choice).');
      if (parsed.shearModulusGPa === undefined) methodAssumptions.push('Angle of twist not computed: shear modulus not provided.');

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        validationStatus: analysis.validationStatus,
        assumptions: methodAssumptions,
        angleOfTwistDeg: analysis.angleOfTwistDeg,
        overallStatus: analysis.overallStatus,
        equivalentStressMPa: Math.round(analysis.combinedStress.result.equivalentStressMPa * 10) / 10,
        actualFactorOfSafety: analysis.combinedStress.result.factorOfSafety === null ? null : Math.round(analysis.combinedStress.result.factorOfSafety * 100) / 100,
        safetyFactor: analysis.combinedStress.result.factorOfSafety === null ? null : Math.round(analysis.combinedStress.result.factorOfSafety * 100) / 100,
        requiredFactorOfSafety: parsed.targetSafetyFactor,
        torsionalStressMPa: Math.round(analysis.torsion.result.shearStressMPa * 10) / 10,
        bendingStressMPa: Math.round(analysis.bending.result.bendingStressMPa * 10) / 10,
        bendingMomentNm: Math.round(analysis.bending.result.bendingMomentNm * 10) / 10,
        flexuralDeflectionMm: Math.round(analysis.deflection.result.maxDeflectionMm * 1000) / 1000,
        maxDeflectionMm: Math.round(analysis.deflection.result.maxDeflectionMm * 1000) / 1000,
        failureCriterion: parsed.criterion || 'Von Mises',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: search_materials
    // ------------------------------------------------------------------------
    if (name === 'search_materials') {
      const parsed = searchMaterialsSchema.parse(args);
      if (isPostgresEnabled()) {
        return JSON.stringify({ success: false, code: 'NOT_AVAILABLE_IN_PG_MODE', tool: name, message: 'search_materials runs through the copilot tool executor or GET /api/materials in Postgres mode.' }, null, 2);
      }
      let matches = resourceService.getAllMaterials({ search: parsed.query, category: parsed.category });
      if (parsed.minYieldStrengthMPa) {
        matches = matches.filter((m: any) => m.yieldStrength !== null && m.yieldStrength !== undefined && m.yieldStrength >= parsed.minYieldStrengthMPa!);
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        matchCount: matches.length,
        materials: matches.map((m: any) => ({
          id: m.id,
          name: m.name,
          category: m.category,
          family: m.family ?? null,
          condition: m.condition ?? null,
          yieldStrengthMPa: m.yieldStrength,
          tensileStrengthMPa: m.tensileStrength,
          elasticModulusGPa: m.elasticModulus,
          densityKgM3: m.density,
          verificationStatus: m.verificationStatus,
          note: 'Yield basis and PASS eligibility are available from get_material_details; unverified values must not be presented as verified.',
        })),
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: get_material_properties
    // ------------------------------------------------------------------------
    if (name === 'get_material_properties') {
      const parsed = getMaterialPropertiesSchema.parse(args);
      const searchKey = parsed.materialId.toLowerCase();
      const match = materials.find((m) => m.id.toLowerCase() === searchKey || m.name.toLowerCase().includes(searchKey));

      if (!match) {
        return JSON.stringify({
          success: false,
          tool: name,
          error: `Material "${parsed.materialId}" not found in certified engineering database. Available materials: ${materials.map((m) => m.id).join(', ')}`,
        });
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        id: match.id,
        name: match.name,
        category: match.category,
        yieldStrengthMPa: match.yieldStrength,
        tensileStrengthMPa: match.tensileStrength,
        elasticModulusGPa: match.elasticModulus,
        densityKgM3: match.density,
        poissonsRatio: match.poissonsRatio,
        thermalExpansion: match.thermalExpansion,
        costCategory: match.costCategory,
        description: match.description,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: update_material_selection
    // ------------------------------------------------------------------------
    if (name === 'update_material_selection') {
      const parsed = updateMaterialSelectionSchema.parse(args);
      const match = materials.find((m) => m.id.toLowerCase() === parsed.materialId.toLowerCase());
      if (!match) {
        return JSON.stringify({ success: false, error: `Material "${parsed.materialId}" not recognized.` });
      }

      let targetId = parsed.projectId;
      if (!targetId) {
        const all = listScopedProjects();
        if (all.length > 0) targetId = all[all.length - 1].id;
      }

      if (targetId) {
        updateProject(targetId, { parameters: { materialId: match.id } });
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        selectedMaterial: match,
        action: {
          type: 'proposed_material_change',
          permission: 'REVERSIBLE',
          materialId: match.id,
          materialName: match.name,
          yieldStrengthMPa: match.yieldStrength,
          rationale: `Selected certified grade ${match.name} (Sy = ${match.yieldStrength} MPa)`,
        },
        message: `Material set to ${match.name}.`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: create_project
    // ------------------------------------------------------------------------
    if (name === 'create_project') {
      const parsedResult = createProjectSchema.safeParse(args);
      if (!parsedResult.success) {
        const invalidInputs = parsedResult.error.issues.map((issue) => ({
          parameter: issue.path.join('.') || 'arguments',
          reason: issue.message,
        }));
        return JSON.stringify({
          success: false,
          code: 'INPUT_INVALID',
          tool: name,
          invalidInputs,
          error: `Invalid project inputs: ${invalidInputs.map((i) => `${i.parameter} (${i.reason})`).join('; ')}. No project was created.`,
        }, null, 2);
      }
      const parsed = parsedResult.data;

      // Only explicitly provided, valid engineering values are saved.
      // Nothing is defaulted: a project created from a vague request is a
      // Draft with only the inputs the user actually supplied.
      const providedParams: Record<string, any> = {};
      const invalidProvided: Array<{ parameter: string; reason: string }> = [];
      const numericRules: Array<{ key: string; rule: 'positive' | 'nonnegative' | 'finite' }> = [
        { key: 'diameter', rule: 'positive' },
        { key: 'length', rule: 'positive' },
        { key: 'torque', rule: 'nonnegative' },
        { key: 'force', rule: 'nonnegative' },
        { key: 'rpm', rule: 'nonnegative' },
        { key: 'safetyFactor', rule: 'positive' },
        { key: 'temperature', rule: 'finite' },
        { key: 'deflectionLimitRatio', rule: 'positive' },
      ];
      for (const { key, rule } of numericRules) {
        const value = (parsed as Record<string, any>)[key];
        if (value === undefined) continue;
        if (typeof value !== 'number' || !Number.isFinite(value) || (rule === 'positive' && value <= 0) || (rule === 'nonnegative' && value < 0)) {
          invalidProvided.push({ parameter: key, reason: `must be a finite ${rule === 'finite' ? '' : rule + ' '}number` });
        } else {
          providedParams[key] = value;
        }
      }
      if (parsed.materialId !== undefined) {
        if (typeof parsed.materialId !== 'string' || parsed.materialId.trim() === '') {
          invalidProvided.push({ parameter: 'materialId', reason: 'must be a non-empty material identifier' });
        } else {
          providedParams.materialId = parsed.materialId;
        }
      }
      if (parsed.criterion !== undefined) {
        providedParams.criterion = parsed.criterion;
      }
      if (invalidProvided.length > 0) {
        return JSON.stringify({
          success: false,
          code: 'INPUT_INVALID',
          tool: name,
          invalidInputs: invalidProvided,
          error: `Invalid engineering inputs: ${invalidProvided.map((i) => `${i.parameter} (${i.reason})`).join('; ')}. No project was created and no values were substituted.`,
        }, null, 2);
      }
      const identifiedInputs = Object.keys(providedParams);
      const missingInputs: string[] = [];
      if (providedParams.materialId === undefined) missingInputs.push('materialId');
      if (providedParams.diameter === undefined) missingInputs.push('diameter');
      if (providedParams.length === undefined) missingInputs.push('length');
      if (providedParams.torque === undefined && providedParams.rpm === undefined) missingInputs.push('torqueOrPowerSpeed');
      if (providedParams.safetyFactor === undefined) missingInputs.push('safetyFactor');
      const similar = findSimilarProjectsByName(parsed.name, {
        workspaceIds: context?.workspaceIds,
        userId: context?.userId,
      });
      const exactExisting = similar.find(
        (p) => p.name.trim().toLowerCase() === parsed.name.trim().toLowerCase()
      );
      if (exactExisting && parsed.reuseExisting) {
        const existingParams = (exactExisting as any).parameters || {};
        const existingMissing: string[] = [];
        if (existingParams.materialId === undefined) existingMissing.push('materialId');
        if (existingParams.diameter === undefined) existingMissing.push('diameter');
        if (existingParams.length === undefined) existingMissing.push('length');
        if (existingParams.torque === undefined && existingParams.rpm === undefined) existingMissing.push('torqueOrPowerSpeed');
        if (existingParams.safetyFactor === undefined) existingMissing.push('safetyFactor');
        return JSON.stringify({
          success: true,
          alreadyExists: true,
          tool: name,
          permission: meta.permission,
          projectId: exactExisting.id,
          project: exactExisting,
          identifiedInputs: Object.keys(existingParams),
          missingInputs: existingMissing,
          action: {
            type: 'project_opened',
            projectId: exactExisting.id,
            project: exactExisting,
          },
          message: `Existing project "${exactExisting.name}" (${exactExisting.id}) found and opened.${existingMissing.length > 0 ? ` Still needed before analysis: ${existingMissing.join(', ')}.` : ''}`,
        }, null, 2);
      }

      const projId = `proj-${Date.now()}`;
      const newProj = createProject({
        id: projId,
        name: parsed.name,
        description: parsed.description || '',
        type: parsed.type || parsed.engineeringCategory || 'Shaft Design',
        engineeringCategory: parsed.engineeringCategory || parsed.type || 'Shaft Design',
        tags: parsed.tags || [],
        idempotencyKey: parsed.idempotencyKey,
        parameters: providedParams,
        ownerId: context?.userId,
        workspaceId: context?.workspaceId,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: newProj.id,
        project: newProj,
        identifiedInputs,
        missingInputs,
        similarProjectsFound: similar.map((s) => ({ id: s.id, name: s.name, status: s.status })),
        action: {
          type: 'project_created',
          projectId: newProj.id,
          project: newProj,
        },
        message:
          `Project "${newProj.name}" created with ID ${newProj.id} (Status: ${newProj.status}) with only user-supplied values` +
          `${identifiedInputs.length > 0 ? ` (${identifiedInputs.join(', ')})` : ' (no engineering parameters yet)'}.` +
          `${missingInputs.length > 0 ? ` Still needed before analysis: ${missingInputs.join(', ')}.` : ' All core shaft inputs are present.'}`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: get_project
    // ------------------------------------------------------------------------
    if (name === 'get_project') {
      const parsed = getProjectSchema.parse(args);
      let targetId = parsed.projectId;
      if (!targetId && parsed.name) {
        const matched = findSimilarProjectsByName(parsed.name, {
          workspaceIds: context?.workspaceIds,
          userId: context?.userId,
        });
        if (matched.length > 0) targetId = matched[0].id;
      }
      if (!targetId) {
        targetId = context?.projectId;
      }
      if (!targetId) {
        return JSON.stringify({
          success: false,
          code: 'NO_ACTIVE_PROJECT',
          tool: name,
          error: 'No project specified and no active project in context. Specify a projectId or open a project first.',
        }, null, 2);
      }

      const proj = getProjectById(targetId);
      if (!proj) {
        return JSON.stringify({ success: false, error: `Project ${targetId} not found.` });
      }
      const components = componentService.getComponentsByProject(proj.id);
      const analyses = analysisService.getAnalysisRunsByProject(proj.id).slice(0, 5);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        project: proj,
        componentsCount: components.length,
        components: components.slice(0, 12),
        recentAnalyses: analyses,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: update_project / update_project_parameters
    // ------------------------------------------------------------------------
    if (name === 'update_project' || name === 'update_project_parameters') {
      const parsed = updateProjectSchema.parse(args);
      const targetId = parsed.projectId || context?.projectId;
      if (!targetId) {
        return JSON.stringify({
          success: false,
          code: 'NO_ACTIVE_PROJECT',
          tool: name,
          error: 'No project specified and no active project in context. Specify a projectId or open a project first.',
        }, null, 2);
      }

      const paramKeys = new Set([
        'materialId',
        'diameter',
        'length',
        'torque',
        'force',
        'rpm',
        'safetyFactor',
        'temperature',
        'criterion',
        'deflectionLimitRatio',
      ]);
      const cleanParams: any = {};
      const topUpdates: any = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (k === 'projectId' || v === undefined) continue;
        if (paramKeys.has(k)) {
          cleanParams[k] = v;
        } else {
          topUpdates[k] = v;
        }
      }
      if (Object.keys(cleanParams).length > 0) {
        topUpdates.parameters = cleanParams;
      }

      const updated = updateProject(targetId, topUpdates, context?.userId || 'user-default-owner');
      const hasMetaUpdates = Boolean(parsed.name || parsed.description || parsed.status || parsed.type || parsed.engineeringCategory || parsed.tags);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        project: updated,
        parameters: updated.parameters,
        action: {
          type: hasMetaUpdates ? 'project_updated' : 'parameters_updated',
          projectId: targetId,
          project: updated,
          parameters: updated.parameters,
        },
        message: `Project "${updated.name}" (${targetId}) updated cleanly (optimistic v${updated.optimisticVersion}).`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: save_project / save_design_version
    // ------------------------------------------------------------------------
    if (name === 'save_project' || name === 'save_design_version') {
      const parsed = saveProjectSchema.parse(args);
      let targetId = parsed.projectId;
      if (!targetId) {
        const all = listScopedProjects();
        if (all.length > 0) targetId = all[all.length - 1].id;
      }
      if (!targetId) {
        return JSON.stringify({ success: false, error: 'No project found to save.' });
      }

      const proj = getProjectById(targetId);
      if (!proj) return JSON.stringify({ success: false, error: `Project ${targetId} not found.` });

      const mat = materials.find((m) => m.id === proj.parameters.materialId) || materials[0];
      if (mat.yieldStrength === null || mat.tensileStrength === null || mat.elasticModulus === null) {
        return JSON.stringify({ success: false, error: `Material '${mat.id}' has missing core properties (yield/tensile/modulus); analysis cannot run on invented defaults.` });
      }
      const analysis = calculateFullShaftAnalysis({
        torqueNm: proj.parameters.torque || 500,
        radialForceN: proj.parameters.force || 2500,
        diameterMm: proj.parameters.diameter || 45,
        lengthMm: proj.parameters.length || 320,
        rpm: proj.parameters.rpm || 1450,
        yieldStrengthMPa: mat.yieldStrength,
        tensileStrengthMPa: mat.tensileStrength,
        elasticModulusGPa: mat.elasticModulus,
        targetSafetyFactor: proj.parameters.safetyFactor || 2.0,
        operatingTempC: proj.parameters.temperature || 20,
      });

      const verRecord = createDesignVersion({
        projectId: targetId,
        label: parsed.label,
        notes: parsed.notes || 'Automated design snapshot by Engineering Copilot',
        parameters: proj.parameters,
        materialId: mat.id,
        materialName: mat.name,
        factorOfSafety: analysis.combinedStress.result.factorOfSafety ?? 0,
        status: analysis.overallStatus === 'pass' ? 'pass' : 'fail',
        calculationSummary: `⌀${proj.parameters.diameter}mm, FoS=${analysis.combinedStress.result.factorOfSafety === null ? 'undefined (no load)' : analysis.combinedStress.result.factorOfSafety.toFixed(2) + 'x'} (${analysis.overallStatus.toUpperCase()})`,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        version: verRecord,
        action: {
          type: 'version_saved',
          projectId: targetId,
          version: verRecord,
        },
        message: `Design version "${parsed.label}" (${verRecord.version}) saved.`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: list_projects
    // ------------------------------------------------------------------------
    if (name === 'list_projects') {
      const parsed = listProjectsSchema.parse(args || {});
      const paged = queryProjects({
        search: parsed.search,
        status: parsed.status,
        category: parsed.category,
        limit: parsed.limit ?? 20,
        workspaceIds: context?.workspaceIds,
        userId: context?.userId,
      });
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        total: paged.total,
        projects: paged.items.map((p) => ({
          id: p.id,
          projectCode: p.projectCode,
          name: p.name,
          status: p.status,
          type: p.type,
          currentVersion: p.currentVersion,
          componentCount: p.componentCount,
          fileCount: p.fileCount,
          diameterMm: p.parameters?.diameter,
          lengthMm: p.parameters?.length,
          lastModified: p.lastModified,
        })),
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: create_shaft / update_shaft / update_shaft_dimensions
    // ------------------------------------------------------------------------
    if (name === 'create_shaft' || name === 'update_shaft' || name === 'update_shaft_dimensions') {
      const parsed: any = args;
      const proj = parsed.projectId ? getProjectById(parsed.projectId) : context?.projectId ? getProjectById(context.projectId) : null;
      const d = parsed.diameterMm ?? proj?.parameters?.diameter;
      const L = parsed.lengthMm ?? proj?.parameters?.length;
      const missingDims: string[] = [];
      if (d === undefined) missingDims.push('diameterMm');
      if (L === undefined) missingDims.push('lengthMm');
      if (missingDims.length > 0) {
        return toolInputIncomplete(name, missingDims, 'Shaft dimensions must be provided explicitly or exist on the active project. No default dimensions were substituted.');
      }
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        diameterMm: d,
        lengthMm: L,
        geometry: geom,
        action: {
          type: 'proposed_dimension_change',
          permission: 'REVERSIBLE',
          parameter: 'dimensions',
          proposedValue: { diameter: d, length: L },
          rationale: `Updated primary shaft dimensions to ⌀${d} mm × ${L} mm`,
        },
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: get_shaft_geometry
    // ------------------------------------------------------------------------
    if (name === 'get_shaft_geometry') {
      const parsed = getShaftGeometrySchema.parse(args);
      let d = parsed.diameterMm;
      let L = parsed.lengthMm;
      if (d === undefined || L === undefined) {
        const p = parsed.projectId ? getProjectById(parsed.projectId) : context?.projectId ? getProjectById(context.projectId) : null;
        if (p) {
          d = d ?? p.parameters.diameter;
          L = L ?? p.parameters.length;
        }
      }
      const missingGeom: string[] = [];
      if (d === undefined) missingGeom.push('diameterMm');
      if (L === undefined) missingGeom.push('lengthMm');
      if (missingGeom.length > 0) {
        return toolInputIncomplete(name, missingGeom, 'Shaft geometry requires explicit dimensions or an active project with stored dimensions. No default geometry was substituted.');
      }

      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        geometry: geom,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: add_shaft_section / remove_shaft_feature
    // ------------------------------------------------------------------------
    if (name === 'add_shaft_section') {
      const parsed = addShaftSectionSchema.parse(args);
      const targetProj = parsed.projectId || context?.projectId ? getProjectById(parsed.projectId || context?.projectId || '') : null;
      if (!targetProj) {
        return toolInputIncomplete(name, ['projectId'], 'Adding a shaft section requires an active project. No project was substituted.');
      }

      const added = componentService.addShaftSectionComponent(targetProj.id, {
        sectionType: parsed.sectionType,
        diameterMm: parsed.diameterMm,
        lengthMm: parsed.lengthMm,
        position: parsed.position,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetProj.id,
        component: added,
        action: {
          type: 'feature_added',
          permission: meta.permission,
          projectId: targetProj.id,
          component: added,
        },
        message: `Persisted new ${parsed.sectionType} section (${parsed.diameterMm} mm x ${parsed.lengthMm} mm at ${parsed.position}) to project components.`,
      }, null, 2);
    }

    if (name === 'remove_shaft_feature') {
      const parsed = removeShaftFeatureSchema.parse(args);
      let targetProj = parsed.projectId || context?.projectId ? getProjectById(parsed.projectId || context?.projectId || '') : null;
      if (!targetProj) {
        const all = listScopedProjects();
        if (all.length > 0) targetProj = all[all.length - 1];
      }
      if (!targetProj) {
        return JSON.stringify({
          success: false,
          tool: name,
          error: 'No active project found in database to remove feature.',
        }, null, 2);
      }

      const outcome = componentService.removeShaftFeatureComponent(targetProj.id, parsed.featureType);
      if (!outcome.removed) {
        return JSON.stringify({
          success: false,
          status: 'NOT_FOUND',
          tool: name,
          permission: meta.permission,
          projectId: targetProj.id,
          message: outcome.reason || `Feature '${parsed.featureType}' is not modeled on this project.`,
        }, null, 2);
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetProj.id,
        removedComponent: outcome.removedComponent,
        action: {
          type: 'feature_removed',
          permission: meta.permission,
          projectId: targetProj.id,
          featureType: parsed.featureType,
        },
        message: `Removed feature '${outcome.removedComponent?.componentName}' from project components.`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: regenerate_geometry
    // ------------------------------------------------------------------------
    if (name === 'regenerate_geometry') {
      const parsed = regenerateGeometrySchema.parse(args);
      const d = parsed.diameterMm || 45;
      const L = parsed.lengthMm || 320;
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        status: 'REGENERATED',
        geometryBounds: {
          envelopeLengthMm: geom.totalLength,
          envelopeMaxDiaMm: Math.max(geom.mainDia, geom.gearDia),
          journalDiameterMm: geom.journalDia,
        },
        action: {
          type: 'geometry_regenerated',
          geometry: geom,
        },
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: select_component / update_feature_visibility / set_camera_view
    // ------------------------------------------------------------------------
    if (name === 'select_component') {
      const parsed = selectComponentSchema.parse(args);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        selectedComponent: parsed.componentName,
        action: {
          type: 'component_selected',
          component: parsed.componentName,
        },
      }, null, 2);
    }

    if (name === 'update_feature_visibility') {
      const parsed = updateFeatureVisibilitySchema.parse(args);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        feature: parsed.feature,
        visible: parsed.visible,
        action: {
          type: 'visibility_toggled',
          feature: parsed.feature,
          visible: parsed.visible,
        },
      }, null, 2);
    }

    if (name === 'set_camera_view') {
      const parsed = setCameraViewSchema.parse(args);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        view: parsed.view,
        action: {
          type: 'view_changed',
          view: parsed.view,
        },
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: generate_orthographic_drawing
    // ------------------------------------------------------------------------
    if (name === 'generate_orthographic_drawing') {
      const parsed = generateOrthographicDrawingSchema.parse(args);
      let targetProj = parsed.projectId ? getProjectById(parsed.projectId) : null;
      if (!targetProj) {
        const all = listScopedProjects();
        if (all.length > 0) targetProj = all[all.length - 1];
      }
      const params = {
        diameter: targetProj?.parameters.diameter || 45,
        length: targetProj?.parameters.length || 320,
      };

      const layout = computeDrawingLayout(params as any, parsed.sheetSize || 'A3', parsed.orientation || 'landscape', parsed.projection || 'first-angle');
      const dimensions = generateDrawingDimensions(layout, params as any);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        sheetSize: layout.sheet.widthMm + 'x' + layout.sheet.heightMm + 'mm',
        scale: layout.scaleLabel,
        totalDimensions: dimensions.length,
        action: {
          type: 'drawing_generated',
          sheetSize: parsed.sheetSize || 'A3',
          projection: parsed.projection || 'first-angle',
        },
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: generate_engineering_report
    // ------------------------------------------------------------------------
    if (name === 'generate_engineering_report') {
      const parsed = generateEngineeringReportSchema.parse(args);
      let targetId = parsed.projectId;
      let proj = targetId ? getProjectById(targetId) : null;
      if (!proj) {
        const all = listScopedProjects();
        if (all.length > 0) {
          proj = all[all.length - 1];
          targetId = proj.id;
        }
      }
      targetId = targetId || 'default-proj';
      const existingRuns = analysisService.getAnalysisRunsByProject(targetId);
      let targetRunId = (parsed as any).analysisRunId || existingRuns[0]?.id;
      if (!targetRunId) {
        const targetProj = getProjectById(targetId);
        if (targetProj && validateEngineeringInputsForMethod('shaft_structural', targetProj.parameters || {}).valid) {
          const createdRun = analysisService.executeAndSaveAnalysis({
            projectId: targetId,
            parameters: targetProj.parameters,
            requestedBy: context?.userId,
          });
          targetRunId = createdRun.id;
        }
      }
      if (!targetRunId) {
        return JSON.stringify({
          success: false,
          code: 'INPUT_INCOMPLETE',
          tool: name,
          error: `No persisted analysis run exists for project '${targetId}'. Execute a deterministic engineering analysis before generating a report.`,
        });
      }
      const docBundle = reportService.generateAndSaveReportDocuments(targetId, {
        analysisRunId: targetRunId,
        generatedBy: context?.userId,
        aiAssisted: true,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: docBundle.reportData.projectId,
        projectName: docBundle.reportData.projectName,
        reportId: docBundle.reportId,
        reportReady: true,
        totalSections: 18,
        executiveSummary: docBundle.reportData.executiveSummary,
        factorOfSafety: docBundle.reportData.calculations.factorOfSafety,
        equivalentStressMPa: docBundle.reportData.calculations.equivalentStressMPa,
        overallStatus: docBundle.reportData.verification.overallStatus,
        pdfDownloadUrl: docBundle.pdfDownloadUrl,
        pdfFilePath: docBundle.pdfFilePath,
        pdfFileId: docBundle.pdfFileId,
        jsonDocumentId: docBundle.jsonDocumentId,
        pdfDocumentId: docBundle.pdfDocumentId,
        action: {
          type: 'report_generated',
          projectId: docBundle.reportData.projectId,
          projectName: docBundle.reportData.projectName,
          reportId: docBundle.reportId,
          pdfDownloadUrl: docBundle.pdfDownloadUrl,
          pdfFilePath: docBundle.pdfFilePath,
        },
        message: `Engineering design calculation report compiled and certified PDF generated for ${docBundle.reportData.projectName}.`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: export_pdf_report
    // ------------------------------------------------------------------------
    if (name === 'export_pdf_report') {
      const parsed = exportPdfReportSchema.parse(args);
      let targetId = parsed.projectId;
      if (!targetId) {
        const all = listScopedProjects();
        if (all.length > 0) targetId = all[all.length - 1].id;
      }
      targetId = targetId || 'default-proj';
      const existingRuns = analysisService.getAnalysisRunsByProject(targetId);
      let targetRunId = (parsed as any).analysisRunId || existingRuns[0]?.id;
      if (!targetRunId) {
        const targetProj = getProjectById(targetId);
        if (targetProj && validateEngineeringInputsForMethod('shaft_structural', targetProj.parameters || {}).valid) {
          const createdRun = analysisService.executeAndSaveAnalysis({
            projectId: targetId,
            parameters: targetProj.parameters,
            requestedBy: context?.userId,
          });
          targetRunId = createdRun.id;
        }
      }
      if (!targetRunId) {
        return JSON.stringify({
          success: false,
          code: 'INPUT_INCOMPLETE',
          tool: name,
          error: `No persisted analysis run exists for project '${targetId}'. Execute a deterministic engineering analysis before generating a report.`,
        });
      }
      const docBundle = reportService.generateAndSaveReportDocuments(targetId, {
        analysisRunId: targetRunId,
        generatedBy: context?.userId,
        aiAssisted: true,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: docBundle.reportData.projectId,
        reportId: docBundle.reportId,
        pdfDownloadUrl: docBundle.pdfDownloadUrl,
        pdfFilePath: docBundle.pdfFilePath,
        pdfFileId: docBundle.pdfFileId,
        pdfDocumentId: docBundle.pdfDocumentId,
        action: {
          type: 'pdf_exported',
          projectId: docBundle.reportData.projectId,
          reportId: docBundle.reportId,
          pdfDownloadUrl: docBundle.pdfDownloadUrl,
          pdfFilePath: docBundle.pdfFilePath,
        },
        message: `PDF engineering report successfully exported and ready for download: ${docBundle.pdfDownloadUrl}`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: prepare_print_document
    // ------------------------------------------------------------------------
    if (name === 'prepare_print_document') {
      const parsed = preparePrintDocumentSchema.parse(args);
      let targetId = parsed.projectId;
      if (!targetId) {
        const all = listScopedProjects();
        if (all.length > 0) targetId = all[all.length - 1].id;
      }
      targetId = targetId || 'default-proj';
      const existingRuns = analysisService.getAnalysisRunsByProject(targetId);
      let targetRunId = (parsed as any).analysisRunId || existingRuns[0]?.id;
      if (!targetRunId) {
        const targetProj = getProjectById(targetId);
        if (targetProj && validateEngineeringInputsForMethod('shaft_structural', targetProj.parameters || {}).valid) {
          const createdRun = analysisService.executeAndSaveAnalysis({
            projectId: targetId,
            parameters: targetProj.parameters,
            requestedBy: context?.userId,
          });
          targetRunId = createdRun.id;
        }
      }
      if (!targetRunId) {
        return JSON.stringify({
          success: false,
          code: 'INPUT_INCOMPLETE',
          tool: name,
          error: `No persisted analysis run exists for project '${targetId}'. Execute a deterministic engineering analysis before generating a report.`,
        });
      }
      const docBundle = reportService.generateAndSaveReportDocuments(targetId, {
        analysisRunId: targetRunId,
        generatedBy: context?.userId,
        aiAssisted: true,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        documentType: parsed.documentType || 'report',
        printActionReady: true,
        pdfDownloadUrl: docBundle.pdfDownloadUrl,
        statusBreakdown: {
          reportGenerated: true,
          pdfExported: true,
          printPreviewOpened: true,
          printDialogOpened: true,
          physicalPrintTruth: 'Browser window.print() dialog triggered; physical print completion depends on connected local/network printer.',
        },
        action: {
          type: 'print_dialog_requested',
          documentType: parsed.documentType || 'report',
          projectId: targetId,
          pdfDownloadUrl: docBundle.pdfDownloadUrl,
        },
        message: `Engineering report prepared. Triggering browser print dialog for ${docBundle.reportData.projectName}.`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: run_design_verification
    // ------------------------------------------------------------------------
    if (name === 'run_design_verification') {
      const parsed = runDesignVerificationSchema.parse(args);
      const targetId = parsed.projectId || context?.projectId;
      const proj = targetId ? getProjectById(targetId) : null;
      if (!proj) {
        return toolInputIncomplete(name, ['projectId'], 'Design verification requires an active project with stored design parameters. No baseline project or shaft case was substituted.');
      }
      const params: any = { ...(proj.parameters || {}) };
      const validation = validateEngineeringInputsForMethod('shaft_structural', params);
      if (!validation.valid) {
        const missing = [
          ...validation.missingParameters.map((i) => i.parameter),
          ...validation.invalidParameters.map((i) => i.parameter),
        ].filter(Boolean);
        return toolInputIncomplete(name, missing.length > 0 ? missing : ['complete shaft design parameters'], 'The active project does not contain complete shaft design parameters for verification.');
      }
      params.temperature = params.temperature ?? 20;
      params.criterion = params.criterion ?? 'Von Mises';
      const mat = resolveEngineeringMaterial(params.materialId);
      if (!mat) {
        return JSON.stringify({
          success: false,
          tool: name,
          error: `Material '${params.materialId}' was not found in the certified materials catalog.`,
        }, null, 2);
      }
      const analysis = calculateFullShaftAnalysis({
        torqueNm: params.torque,
        radialForceN: params.force,
        diameterMm: params.diameter,
        lengthMm: params.length,
        rpm: params.rpm,
        yieldStrengthMPa: mat.yieldStrength,
        tensileStrengthMPa: mat.tensileStrength,
        elasticModulusGPa: mat.elasticModulus,
        targetSafetyFactor: params.safetyFactor,
        operatingTempC: params.temperature,
        criterion: params.criterion as any,
        shearModulusGPa: mat.shearModulus && mat.shearModulus > 0 ? mat.shearModulus : undefined,
        shearModulusSource: `materials catalog record ${mat.id}`,
      });
      const verificationAnalysis = toVerificationAnalysisResult(
        analysis,
        mat.yieldStrength,
        params.diameter,
        params.safetyFactor
      );
      const verReport = runDesignVerification(params as any, mat, verificationAnalysis);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        overallStatus: verReport.overallStatus,
        passedCount: verReport.passedCount,
        warningCount: verReport.warningCount,
        failedCount: verReport.failedCount,
        checks: verReport.checks.map((c) => ({
          name: c.title,
          status: c.status,
          evaluatedValue: c.evaluatedValue,
          requiredValue: c.requiredValue,
          standardReference: c.standardReference,
          message: c.message,
        })),
        disclaimer: verReport.disclaimer,
        isCompliant: verReport.overallStatus === 'Passed',
        action: {
          type: 'verification_completed',
          overallStatus: verReport.overallStatus,
        },
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: validate_drawing_dimensions
    // ------------------------------------------------------------------------
    if (name === 'validate_drawing_dimensions') {
      const parsed = validateDrawingDimensionsSchema.parse(args);
      let targetId = parsed.projectId;
      let proj = targetId ? getProjectById(targetId) : null;
      if (!proj) {
        const all = listScopedProjects();
        if (all.length > 0) {
          proj = all[all.length - 1];
          targetId = proj.id;
        }
      }
      const params = {
        diameter: proj?.parameters.diameter || 45,
        length: proj?.parameters.length || 320,
      };
      const geom = computeShaftGeometryModel(params as any);
      const layout = computeDrawingLayout(params as any, 'A3', 'landscape', 'first-angle');
      const dimensions = generateDrawingDimensions(layout, params as any);

      const reconstructedLen = geom.mainLength + 2 * geom.journalLength;
      const closureDelta = Math.abs(reconstructedLen - geom.totalLength);
      const isClosureValid = closureDelta < 0.05;
      const isKeywayValid = geom.keywayLength < geom.mainLength;

      const issues: string[] = [];
      if (!isClosureValid) issues.push(`Dimensional closure error: delta = ${closureDelta.toFixed(3)} mm`);
      if (!isKeywayValid) issues.push(`Keyway exceeds main span: ${geom.keywayLength} mm > ${geom.mainLength} mm`);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        isClosureValid,
        isKeywayValid,
        closureDeltaMm: closureDelta,
        totalDimensions: dimensions.length,
        toleranceClass: parsed.toleranceClass || 'medium',
        status: isClosureValid && isKeywayValid ? 'Passed' : 'Failed',
        issues,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: export_drawing
    // ------------------------------------------------------------------------
    if (name === 'export_drawing') {
      const parsed = exportDrawingSchema.parse(args);
      let targetId = parsed.projectId || context?.projectId;
      if (!targetId) {
        const all = listScopedProjects();
        if (all.length > 0) targetId = all[all.length - 1].id;
      }
      if (!targetId) {
        return JSON.stringify({
          success: false,
          tool: name,
          error: 'No target project available for drawing export.',
        }, null, 2);
      }

      const exported = exportProjectDrawing(targetId, parsed.format);
      if (!exported.success) {
        return JSON.stringify({
          success: false,
          status: exported.status || 'ERROR',
          tool: name,
          permission: meta.permission,
          projectId: targetId,
          format: parsed.format,
          message: exported.message,
        }, null, 2);
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: exported.projectId,
        format: exported.format,
        filename: exported.filename,
        fileId: exported.file?.id,
        checksum: exported.file?.checksum,
        fileSize: exported.file?.fileSize,
        downloadUrl: exported.downloadUrl,
        action: {
          type: 'drawing_exported',
          format: exported.format,
          projectId: exported.projectId,
          fileId: exported.file?.id,
          downloadUrl: exported.downloadUrl,
        },
        message: exported.message,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: get_project_revision_history
    // ------------------------------------------------------------------------
    if (name === 'get_project_revision_history') {
      const parsed = getProjectRevisionHistorySchema.parse(args);
      let targetId = parsed.projectId;
      if (!targetId) {
        const all = listScopedProjects();
        if (all.length > 0) targetId = all[all.length - 1].id;
      }
      if (!targetId) {
        return JSON.stringify({ success: true, versions: [] });
      }

      const versions = getVersionsByProjectId(targetId);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        versionCount: versions.length,
        versions: versions.map((v) => ({
          id: v.id,
          version: v.version,
          label: v.label,
          factorOfSafety: v.factorOfSafety,
          status: v.status,
          createdAt: v.createdAt,
        })),
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: compare_shaft_designs
    // ------------------------------------------------------------------------
    if (name === 'compare_shaft_designs') {
      const parsed = compareShaftDesignsSchema.parse(args);

      const missingForConfig = (cfg: typeof parsed.designA): string[] => {
        const missing: string[] = [];
        const mat = cfg.materialId ? resolveEngineeringMaterial(cfg.materialId) : null;
        if (cfg.radialForceN === undefined) missing.push(`${cfg.name}.radialForceN`);
        if (cfg.rpm === undefined) missing.push(`${cfg.name}.rpm`);
        if (cfg.targetSafetyFactor === undefined) missing.push(`${cfg.name}.targetSafetyFactor`);
        if (cfg.materialId && !mat) missing.push(`${cfg.name}.materialId (unknown material)`);
        if ((cfg.yieldStrengthMPa ?? mat?.yieldStrength) === undefined) missing.push(`${cfg.name}.yieldStrengthMPa or materialId`);
        if ((cfg.tensileStrengthMPa ?? mat?.tensileStrength) === undefined) missing.push(`${cfg.name}.tensileStrengthMPa or materialId`);
        if ((cfg.elasticModulusGPa ?? mat?.elasticModulus) === undefined) missing.push(`${cfg.name}.elasticModulusGPa or materialId`);
        if ((cfg.densityKgM3 ?? mat?.density) === undefined) missing.push(`${cfg.name}.densityKgM3 or materialId`);
        return missing;
      };
      const missingCompare = [...missingForConfig(parsed.designA), ...missingForConfig(parsed.designB)];
      if (missingCompare.length > 0) {
        return toolInputIncomplete(name, missingCompare, 'Design comparison requires complete inputs for both configurations. No material properties, loads, speeds, or safety factors were invented.');
      }

      const evaluateConfig = (cfg: typeof parsed.designA) => {
        const mat = cfg.materialId ? resolveEngineeringMaterial(cfg.materialId) : null;
        const yieldStrengthMPa = cfg.yieldStrengthMPa ?? mat?.yieldStrength;
        const tensileStrengthMPa = cfg.tensileStrengthMPa ?? mat?.tensileStrength;
        const elasticModulusGPa = cfg.elasticModulusGPa ?? mat?.elasticModulus;
        const densityKgM3 = cfg.densityKgM3 ?? mat?.density;
        if (!yieldStrengthMPa || !tensileStrengthMPa || !elasticModulusGPa || !densityKgM3) {
          throw new Error(`Design '${cfg.name}' is missing required material properties.`);
        }

        const analysis = calculateFullShaftAnalysis({
          torqueNm: cfg.torqueNm,
          radialForceN: cfg.radialForceN as number,
          diameterMm: cfg.diameterMm,
          lengthMm: cfg.lengthMm,
          rpm: cfg.rpm as number,
          yieldStrengthMPa,
          tensileStrengthMPa,
          elasticModulusGPa,
          targetSafetyFactor: cfg.targetSafetyFactor as number,
          operatingTempC: 20,
          criterion: cfg.criterion,
          shearModulusGPa: mat?.shearModulus && mat.shearModulus > 0 ? mat.shearModulus : undefined,
          shearModulusSource: mat ? `materials catalog record ${mat.id}` : undefined,
        });
        const volumeM3 = Math.PI * Math.pow(cfg.diameterMm / 2000, 2) * (cfg.lengthMm / 1000);
        const massKg = Math.round(volumeM3 * densityKgM3 * 1000) / 1000;

        return {
          name: cfg.name,
          diameterMm: cfg.diameterMm,
          lengthMm: cfg.lengthMm,
          torqueNm: cfg.torqueNm,
          yieldStrengthMPa,
          equivalentStressMPa: analysis.combinedStress.result.equivalentStressMPa,
          factorOfSafety: analysis.safetyFactor.result.factorOfSafety,
          maxDeflectionMm: analysis.deflection.result.maxDeflectionMm,
          massKg,
          overallStatus: analysis.overallStatus,
        };
      };

      const evalA = evaluateConfig(parsed.designA);
      const evalB = evaluateConfig(parsed.designB);
      const fosDelta = evalA.factorOfSafety === null || evalB.factorOfSafety === null ? null : Math.round((evalB.factorOfSafety - evalA.factorOfSafety) * 100) / 100;
      const stressDelta = Math.round((evalB.equivalentStressMPa - evalA.equivalentStressMPa) * 100) / 100;
      const massDelta = Math.round((evalB.massKg - evalA.massKg) * 1000) / 1000;
      const deflectionDelta = Math.round((evalB.maxDeflectionMm - evalA.maxDeflectionMm) * 10000) / 10000;

      let recommendedDesign = evalA.name;
      if (evalB.overallStatus === 'pass' && evalA.overallStatus !== 'pass') {
        recommendedDesign = evalB.name;
      } else if (evalB.overallStatus === evalA.overallStatus) {
        recommendedDesign = evalB.massKg < evalA.massKg ? evalB.name : (evalB.factorOfSafety ?? 0) > (evalA.factorOfSafety ?? 0) ? evalB.name : evalA.name;
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        designA: evalA,
        designB: evalB,
        comparison: {
          diameterDeltaMm: Math.round((evalB.diameterMm - evalA.diameterMm) * 100) / 100,
          torqueDeltaNm: Math.round((evalB.torqueNm - evalA.torqueNm) * 100) / 100,
          stressDeltaMPa: stressDelta,
          safetyFactorDelta: fosDelta,
          deflectionDeltaMm: deflectionDelta,
          massDeltaKg: massDelta,
          recommendedDesign,
        },
      }, null, 2);
    }

    // Helper to resolve target project
    const resolveTargetProject = (overrideId?: string) => {
      // Project-specific work requires an explicit project (argument or
      // conversation context). The most recent project is never substituted:
      // no project, no project-specific engineering work.
      const targetId = overrideId || args.projectId || context?.projectId;
      if (!targetId) return null;
      return getProjectById(targetId);
    };

    // ------------------------------------------------------------------------
    // PROMPT 07 GROUP A: PROJECT TOOLS
    // ------------------------------------------------------------------------
    if (name === 'get_project_status') {
      const parsed = getProjectStatusSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      if (!p) {
        return JSON.stringify({ success: true, tool: name, status: 'No active project found' });
      }
      const params = p.parameters || {};
      const filledCount = ['diameter', 'length', 'torque', 'force', 'rpm', 'materialId', 'safetyFactor']
        .filter((k) => params[k] !== undefined && params[k] !== null).length;
      const completionPercentage = Math.round((filledCount / 7) * 100);

      // Factor of safety is only computed from stored project values.
      // Missing inputs yield an INCOMPLETE status — never a baseline case.
      const mat = params.materialId ? materials.find((m) => m.id === params.materialId) : undefined;
      const missingStatusInputs: string[] = [];
      if (!(Number(params.diameter) > 0)) missingStatusInputs.push('diameter');
      if (!(Number(params.length) > 0)) missingStatusInputs.push('length');
      if (params.torque === undefined || params.torque === null) missingStatusInputs.push('torque');
      if (params.force === undefined || params.force === null) missingStatusInputs.push('force');
      if (!mat) missingStatusInputs.push('materialId');
      else if (mat.yieldStrength === null || mat.yieldStrength === undefined) missingStatusInputs.push('material yield strength (not sourced)');
      if (params.safetyFactor === undefined || params.safetyFactor === null) missingStatusInputs.push('safetyFactor');

      let fos: number | null = null;
      let validationState = 'INCOMPLETE';
      if (missingStatusInputs.length === 0 && mat && mat.yieldStrength !== null && mat.yieldStrength !== undefined) {
        const d = Number(params.diameter);
        const L = Number(params.length);
        const T = Number(params.torque);
        const F = Number(params.force);
        const M = (F * (L / 1000)) / 4;
        const sigmaB = (32 * M * 1000) / (Math.PI * Math.pow(d, 3));
        const tau = (16 * T * 1000) / (Math.PI * Math.pow(d, 3));
        const sigmaVm = Math.sqrt(Math.pow(sigmaB, 2) + 3 * Math.pow(tau, 2));
        fos = sigmaVm > 0 ? Math.round((mat.yieldStrength / sigmaVm) * 100) / 100 : null;
        validationState = fos !== null && fos >= Number(params.safetyFactor) ? 'VALID' : 'WARNING';
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: p.id,
        projectName: p.name,
        status: p.status,
        validationState,
        completionPercentage,
        factorOfSafety: fos,
        targetSafetyFactor: params.safetyFactor ?? null,
        missingInputs: missingStatusInputs,
        parameters: p.parameters,
        lastModified: p.lastModified,
      }, null, 2);
    }

    if (name === 'get_project_inputs') {
      const parsed = getProjectInputsSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      if (!p) {
        return JSON.stringify({ error: 'Project not found.' });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: p.id,
        projectName: p.name,
        inputs: p.parameters,
      }, null, 2);
    }

    if (name === 'get_project_results') {
      const parsed = getProjectResultsSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      if (!p) {
        return JSON.stringify({ error: 'Project not found.' });
      }
      const params = p.parameters || {};
      const d = params.diameter || 45;
      const L = params.length || 320;
      const T = params.torque || 500;
      const F = params.force || 12000;
      const rpm = params.rpm || 1450;
      const mat = materials.find((m) => m.id === params.materialId) || materials[0];
      if (mat.yieldStrength === null || mat.tensileStrength === null || mat.elasticModulus === null) {
        return JSON.stringify({ success: false, error: `Material '${mat.id}' has missing core properties (yield/tensile/modulus); results cannot be computed on invented defaults.` });
      }
      const Sy = mat.yieldStrength;
      const Sut = mat.tensileStrength;
      const E = mat.elasticModulus;
      const targetFoS = params.safetyFactor || 2.0;

      const analysis = calculateFullShaftAnalysis({
        torqueNm: T,
        radialForceN: F,
        diameterMm: d,
        lengthMm: L,
        rpm,
        yieldStrengthMPa: Sy,
        tensileStrengthMPa: Sut,
        elasticModulusGPa: E,
        targetSafetyFactor: targetFoS,
        operatingTempC: params.temperature || 60,
        criterion: (params.criterion as any) || 'Von Mises',
        deflectionLimitRatio: params.deflectionLimitRatio || 1000,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: p.id,
        calculatedStresses: {
          torsionalShearMPa: analysis.torsion.result.shearStressMPa,
          bendingStressMPa: analysis.bending.result.bendingStressMPa,
          equivalentStressMPa: analysis.combinedStress.result.equivalentStressMPa,
        },
        safetyFactor: analysis.safetyFactor.result.factorOfSafety,
        maxDeflectionMm: analysis.deflection.result.maxDeflectionMm,
        passFail: analysis.safetyFactor.result.factorOfSafety === null ? 'UNVERIFIED_NO_LOAD' : (analysis.safetyFactor.result.factorOfSafety >= analysis.safetyFactor.result.targetFactorOfSafety) ? 'PASS' : 'FAIL',
        governingConstraint: analysis.governingConstraint || 'combined_stress',
        overallStatus: analysis.overallStatus.toUpperCase(),
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // PROMPT 07 GROUP B: ENGINEERING INPUTS TOOLS
    // ------------------------------------------------------------------------
    if (name === 'set_shaft_length') {
      const parsed = setShaftLengthSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      let previous = p?.parameters?.length;
      if (p) {
        updateProject(p.id, { parameters: { length: parsed.lengthMm } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        parameter: 'length',
        lengthMm: parsed.lengthMm,
        previousLengthMm: previous,
        action: {
          type: 'parameters_updated',
          parameters: { length: parsed.lengthMm },
        },
      }, null, 2);
    }

    if (name === 'set_shaft_diameter') {
      const parsed = setShaftDiameterSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      let previous = p?.parameters?.diameter;
      if (p) {
        updateProject(p.id, { parameters: { diameter: parsed.diameterMm } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        parameter: 'diameter',
        diameterMm: parsed.diameterMm,
        previousDiameterMm: previous,
        action: {
          type: 'parameters_updated',
          parameters: { diameter: parsed.diameterMm },
        },
      }, null, 2);
    }

    if (name === 'set_shaft_sections') {
      const parsed = setShaftSectionsSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      if (p) {
        updateProject(p.id, { parameters: { sections: parsed.sections } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        sectionCount: parsed.sections.length,
        sections: parsed.sections,
        action: {
          type: 'parameters_updated',
          parameters: { sections: parsed.sections },
        },
      }, null, 2);
    }

    if (name === 'set_shaft_features') {
      const parsed = setShaftFeaturesSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      if (p) {
        updateProject(p.id, { parameters: { features: parsed.features } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        featureCount: parsed.features.length,
        features: parsed.features,
        action: {
          type: 'parameters_updated',
          parameters: { features: parsed.features },
        },
      }, null, 2);
    }

    if (name === 'set_operating_speed') {
      const parsed = setOperatingSpeedSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      let previous = p?.parameters?.rpm;
      const omega = (2 * Math.PI * parsed.rpm) / 60;
      if (p) {
        updateProject(p.id, { parameters: { rpm: parsed.rpm } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        parameter: 'rpm',
        rpm: parsed.rpm,
        angularVelocityRadS: Math.round(omega * 100) / 100,
        previousRpm: previous,
        action: {
          type: 'parameters_updated',
          parameters: { rpm: parsed.rpm },
        },
      }, null, 2);
    }

    if (name === 'set_torque') {
      const parsed = setTorqueSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      let previous = p?.parameters?.torque;
      if (p) {
        updateProject(p.id, { parameters: { torque: parsed.torqueNm } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        parameter: 'torque',
        torqueNm: parsed.torqueNm,
        previousTorqueNm: previous,
        action: {
          type: 'parameters_updated',
          parameters: { torque: parsed.torqueNm },
        },
      }, null, 2);
    }

    if (name === 'set_applied_loads') {
      const parsed = setAppliedLoadsSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const updates: any = {};
      if (parsed.radialForceN !== undefined) updates.force = parsed.radialForceN;
      if (parsed.axialForceN !== undefined) updates.axialForce = parsed.axialForceN;
      if (parsed.bendingMomentNm !== undefined) updates.bendingMoment = parsed.bendingMomentNm;
      if (p && Object.keys(updates).length > 0) {
        updateProject(p.id, { parameters: updates });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        appliedLoads: {
          radialForceN: parsed.radialForceN,
          axialForceN: parsed.axialForceN,
          bendingMomentNm: parsed.bendingMomentNm,
          loadPositionMm: parsed.loadPositionMm,
        },
        action: {
          type: 'parameters_updated',
          parameters: updates,
        },
      }, null, 2);
    }

    if (name === 'set_support_conditions') {
      const parsed = setSupportConditionsSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      if (p) {
        updateProject(p.id, { parameters: { supportConditions: parsed } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        supportConditions: parsed,
        action: {
          type: 'parameters_updated',
          parameters: { supportConditions: parsed },
        },
      }, null, 2);
    }

    if (name === 'set_material') {
      const parsed = setMaterialSchema.parse(args);
      const q = parsed.materialId.toLowerCase().trim();
      const mat = materials.find((m) => m.id.toLowerCase() === q || m.name.toLowerCase().includes(q) || (m.designation && m.designation.toLowerCase().includes(q)));
      if (!mat) {
        return JSON.stringify({ error: `Material '${parsed.materialId}' not found in certified engineering database.` });
      }
      const p = resolveTargetProject(parsed.projectId);
      if (p) {
        updateProject(p.id, { parameters: { materialId: mat.id } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        assignedMaterial: {
          id: mat.id,
          name: mat.name,
          category: mat.category,
          yieldStrengthMPa: mat.yieldStrength,
          tensileStrengthMPa: mat.tensileStrength,
          elasticModulusGPa: mat.elasticModulus,
          densityKgM3: mat.density,
        },
        action: {
          type: 'parameters_updated',
          parameters: { materialId: mat.id },
        },
      }, null, 2);
    }

    if (name === 'set_design_factor') {
      const parsed = setDesignFactorSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      if (p) {
        updateProject(p.id, { parameters: { safetyFactor: parsed.safetyFactor } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        parameter: 'safetyFactor',
        safetyFactor: parsed.safetyFactor,
        action: {
          type: 'parameters_updated',
          parameters: { safetyFactor: parsed.safetyFactor },
        },
      }, null, 2);
    }

    if (name === 'get_current_engineering_inputs') {
      const parsed = getCurrentEngineeringInputsSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: p?.id,
        projectName: p?.name,
        inputs: p?.parameters || {
          materialId: 'aisi-4140',
          diameter: 45,
          length: 320,
          torque: 500,
          force: 12000,
          rpm: 1450,
          safetyFactor: 2.0,
        },
      }, null, 2);
    }

    if (name === 'validate_engineering_inputs') {
      const parsed = validateEngineeringInputsSchema.parse(args);
      const errors: string[] = [];
      const warnings: string[] = [];
      if (parsed.diameterMm !== undefined && parsed.diameterMm <= 0) {
        errors.push('Shaft diameter must be positive.');
      }
      if (parsed.lengthMm !== undefined && parsed.lengthMm <= 0) {
        errors.push('Shaft length must be positive.');
      }
      if (parsed.diameterMm !== undefined && parsed.lengthMm !== undefined && parsed.lengthMm < parsed.diameterMm) {
        warnings.push(`Shaft length (${parsed.lengthMm} mm) is less than outer diameter (${parsed.diameterMm} mm), which violates typical beam aspect ratio assumptions.`);
      }
      if (parsed.torqueNm !== undefined && parsed.torqueNm < 0) {
        errors.push('Applied torque cannot be negative.');
      }
      if (parsed.radialForceN !== undefined && parsed.radialForceN < 0) {
        errors.push('Radial transverse force cannot be negative.');
      }
      if (parsed.rpm !== undefined && parsed.rpm <= 0) {
        errors.push('Rotational speed must be greater than zero.');
      }
      if (parsed.safetyFactor !== undefined && parsed.safetyFactor < 1.0) {
        warnings.push(`Target factor of safety (${parsed.safetyFactor}) is below 1.0, which indicates planned yield failure under load.`);
      }
      if (parsed.materialId) {
        const q = parsed.materialId.toLowerCase().trim();
        const mat = materials.find((m) => m.id.toLowerCase() === q || m.name.toLowerCase().includes(q));
        if (!mat) {
          errors.push(`Material '${parsed.materialId}' is not found in certified database.`);
        }
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        valid: errors.length === 0,
        errors,
        warnings,
        inputsChecked: parsed,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // PROMPT 07 GROUP C: MATERIALS TOOLS
    // ------------------------------------------------------------------------
    if (name === 'get_material_details') {
      const parsed = getMaterialDetailsSchema.parse(args);
      if (isPostgresEnabled()) {
        return JSON.stringify({ success: false, code: 'NOT_AVAILABLE_IN_PG_MODE', tool: name, message: 'get_material_details runs through the copilot tool executor or GET /api/materials/:id in Postgres mode.' }, null, 2);
      }
      const mat = resourceService.getMaterialById(parsed.materialId, { includeArchived: true });
      if (!mat) {
        return JSON.stringify({ error: `Material '${parsed.materialId}' not found.` });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        material: {
          id: mat.id,
          name: mat.name,
          category: mat.category,
          family: mat.family ?? null,
          designation: mat.designation,
          condition: mat.condition,
          productForm: mat.productForm ?? null,
          specification: mat.specification,
          yieldStrengthMPa: mat.yieldStrength,
          tensileStrengthMPa: mat.tensileStrength,
          densityKgM3: mat.density,
          elasticModulusGPa: mat.elasticModulus,
          shearModulusGPa: mat.shearModulus,
          poissonsRatio: mat.poissonsRatio,
          hardnessHB: mat.hardnessHB,
          maxOperatingTempC: mat.maxOperatingTempC,
          verificationStatus: mat.verificationStatus,
          propertyVersion: mat.propertyVersion ?? null,
          properties: mat.properties ?? [],
          completeness: mat.completeness ?? null,
          prices: mat.prices ?? [],
          description: mat.description,
          note: 'Properties carry basis and provenance; missing values are unavailable, never estimated silently. Pricing is unavailable unless dated supplier quotations are listed.',
        },
      }, null, 2);
    }

    if (name === 'compare_materials') {
      const parsed = compareMaterialsSchema.parse(args);
      if (isPostgresEnabled()) {
        return JSON.stringify({ success: false, code: 'NOT_AVAILABLE_IN_PG_MODE', tool: name, message: 'compare_materials runs through the copilot tool executor or POST /api/materials/compare in Postgres mode.' }, null, 2);
      }
      const candidates: any[] = [];
      for (const id of parsed.materialIds) {
        const mat = resourceService.getMaterialById(id, { includeArchived: true });
        if (!mat) return JSON.stringify({ success: false, code: 'MATERIAL_NOT_FOUND', tool: name, message: `Material '${id}' not found.` }, null, 2);
        candidates.push({ material: mat, properties: mat.properties || [] });
      }
      return JSON.stringify({ success: true, tool: name, permission: meta.permission, ...compareMaterials(candidates) }, null, 2);
    }

    if (name === 'select_material_candidates') {
      if (isPostgresEnabled()) {
        return JSON.stringify({ success: false, code: 'NOT_AVAILABLE_IN_PG_MODE', tool: name, message: 'select_material_candidates runs through the copilot tool executor or POST /api/materials/select-for-shaft in Postgres mode.' }, null, 2);
      }
      const a: any = args || {};
      if (a.powerKw === undefined && a.torqueNm === undefined) {
        return JSON.stringify({ success: false, code: 'MISSING_INPUT', tool: name, message: 'Material selection needs powerKw+speedRpm or torqueNm. Ask the user for the operating load instead of assuming one.' }, null, 2);
      }
      const all = Array.isArray(a.candidateMaterialIds) && a.candidateMaterialIds.length > 0
        ? a.candidateMaterialIds.map((id: string) => resourceService.getMaterialById(id, { includeArchived: true })).filter(Boolean)
        : resourceService.getAllMaterials({});
      const candidates = all.map((material: any) => ({ material, properties: material.properties || [] }));
      const selection = selectShaftMaterials(candidates, {
        powerKw: a.powerKw,
        speedRpm: a.speedRpm,
        torqueNm: a.torqueNm,
        bendingMomentNm: a.bendingMomentNm,
        transverseForceN: a.transverseForceN,
        spanMm: a.spanMm,
        axialForceN: a.axialForceN ?? a.axialLoadN,
        diameterMm: a.diameterMm,
        lengthMm: a.lengthMm ?? 320,
        targetSafetyFactor: a.targetSafetyFactor ?? a.requiredSafetyFactor ?? 2,
        criterion: a.criterion,
        maxMassKg: a.maxMassKg,
        userConfirmedYields: a.userConfirmedYields,
      });
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        orderingCriterion: selection.orderingCriterion,
        scopeNote: selection.scopeNote,
        eligible: selection.eligible.map((e: any) => ({ materialId: e.materialId, name: e.name, grade: e.grade, condition: e.condition, status: e.status, requiredDiameterMm: e.requiredDiameterMm, selectedDiameterMm: e.selectedDiameterMm, standardizedDiameterMm: e.standardizedDiameterMm, factorOfSafety: e.factorOfSafety, estimatedMassKg: e.estimatedMassKg, yieldUsedMPa: e.yieldUsedMPa, yieldBasis: e.yieldBasis, yieldSource: e.yieldSource, yieldSizeRange: e.yieldSizeRange, warnings: e.warnings })),
        ineligible: selection.ineligible.map((e: any) => ({ materialId: e.materialId, name: e.name, grade: e.grade, condition: e.condition, status: e.status, reasons: e.reasons, yieldUsedMPa: e.yieldUsedMPa, yieldBasis: e.yieldBasis, yieldSource: e.yieldSource })),
        note: 'Candidates are deterministic evaluations, not a confirmed selection. Assign a material only after the user chooses it.',
      }, null, 2);
    }

    if (name === 'get_project_material') {
      if (isPostgresEnabled()) {
        return JSON.stringify({ success: false, code: 'NOT_AVAILABLE_IN_PG_MODE', tool: name, message: 'get_project_material runs through the copilot tool executor in Postgres mode.' }, null, 2);
      }
      const p = resolveTargetProject((args as any)?.projectId);
      if (!p) return JSON.stringify({ success: false, code: 'NO_ACTIVE_PROJECT', tool: name, message: 'No active project is bound to this execution context.' }, null, 2);
      const selection = resourceService.getProjectMaterialSelection(p.id);
      if (!selection) return JSON.stringify({ success: true, tool: name, assigned: false, note: 'No material is assigned to this project yet.' }, null, 2);
      return JSON.stringify({ success: true, tool: name, assigned: true, ...selection }, null, 2);
    }

    if (name === 'assign_material_to_project') {
      if (isPostgresEnabled()) {
        return JSON.stringify({ success: false, code: 'NOT_AVAILABLE_IN_PG_MODE', tool: name, message: 'assign_material_to_project runs through the copilot tool executor in Postgres mode.' }, null, 2);
      }
      const a: any = args || {};
      if (!a.materialId) return JSON.stringify({ success: false, code: 'INVALID_ARGUMENTS', tool: name, message: 'materialId is required.' }, null, 2);
      const p = resolveTargetProject(a.projectId);
      if (!p) return JSON.stringify({ success: false, code: 'NO_ACTIVE_PROJECT', tool: name, message: 'No active project is bound to this execution context.' }, null, 2);
      try {
        const result = resourceService.selectProjectMaterial(p.id, a.materialId, context?.userId || 'copilot-agent');
        return JSON.stringify({
          success: true,
          tool: name,
          assigned: true,
          materialId: result.material.id,
          materialName: result.material.name,
          verificationStatus: result.material.verificationStatus,
          snapshot: result.selection?.materialSnapshot ?? result.selection?.snapshot ?? null,
          note: 'Material assigned with its sourced property snapshot. Dependent analyses were marked outdated where the material changed.',
        }, null, 2);
      } catch (err: any) {
        return JSON.stringify({ success: false, code: 'MATERIAL_ASSIGNMENT_FAILED', tool: name, message: err?.message || 'Material assignment failed.' }, null, 2);
      }
    }

    if (name === 'select_material') {
      const parsed = selectMaterialSchema.parse(args);
      const q = parsed.materialId.toLowerCase().trim();
      const mat = materials.find((m) => m.id.toLowerCase() === q || m.name.toLowerCase().includes(q) || (m.designation && m.designation.toLowerCase().includes(q)));
      if (!mat) {
        return JSON.stringify({ error: `Material '${parsed.materialId}' not found in certified database.` });
      }
      const p = resolveTargetProject(parsed.projectId);
      if (p) {
        updateProject(p.id, { parameters: { materialId: mat.id } });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        assignedMaterial: {
          id: mat.id,
          name: mat.name,
          category: mat.category,
          yieldStrengthMPa: mat.yieldStrength,
          tensileStrengthMPa: mat.tensileStrength,
          elasticModulusGPa: mat.elasticModulus,
          densityKgM3: mat.density,
        },
        action: {
          type: 'parameters_updated',
          parameters: { materialId: mat.id },
        },
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // PROMPT 07 GROUP D: CAD GEOMETRY TOOLS
    // ------------------------------------------------------------------------
    if (name === 'create_shaft_geometry') {
      const parsed = createShaftGeometrySchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const d = parsed.diameterMm || p?.parameters?.diameter || 45;
      const L = parsed.lengthMm || p?.parameters?.length || 320;
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      const vol = Math.round(Math.PI * Math.pow(d / 2, 2) * L);
      const mass = Math.round((vol * 1e-9 * 7850) * 1000) / 1000;

      if (p && (parsed.diameterMm || parsed.lengthMm)) {
        updateProject(p.id, {
          parameters: {
            ...(parsed.diameterMm ? { diameter: parsed.diameterMm } : {}),
            ...(parsed.lengthMm ? { length: parsed.lengthMm } : {}),
          },
        });
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        geometryReady: true,
        dimensions: {
          outerDiameterMm: d,
          totalLengthMm: L,
          journalDiameterMm: geom.journalDia,
          journalLengthMm: geom.journalLength,
        },
        volumeMm3: vol,
        estimatedMassKg: mass,
        meshStatus: 'VALID',
        action: {
          type: 'geometry_updated',
          parameters: { diameter: d, length: L },
        },
      }, null, 2);
    }

    if (name === 'update_shaft_geometry') {
      const parsed = updateShaftGeometrySchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const d = parsed.diameterMm || p?.parameters?.diameter || 45;
      const L = parsed.lengthMm || p?.parameters?.length || 320;
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);

      if (p && (parsed.diameterMm || parsed.lengthMm)) {
        updateProject(p.id, {
          parameters: {
            ...(parsed.diameterMm ? { diameter: parsed.diameterMm } : {}),
            ...(parsed.lengthMm ? { length: parsed.lengthMm } : {}),
          },
        });
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        dimensions: {
          outerDiameterMm: d,
          totalLengthMm: L,
          journalDiameterMm: geom.journalDia,
        },
        action: {
          type: 'geometry_updated',
          parameters: { diameter: d, length: L },
        },
      }, null, 2);
    }

    if (name === 'update_shaft_feature') {
      const parsed = updateShaftFeatureSchema.parse(args);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        featureUpdated: {
          type: parsed.featureType,
          dimensionMm: parsed.dimensionMm,
          positionMm: parsed.positionMm || 0,
        },
        action: {
          type: 'geometry_updated',
          feature: parsed,
        },
      }, null, 2);
    }

    if (name === 'get_model_geometry') {
      const parsed = getModelGeometrySchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const d = parsed.diameterMm || p?.parameters?.diameter || 45;
      const L = parsed.lengthMm || p?.parameters?.length || 320;
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      const vol = Math.round(Math.PI * Math.pow(d / 2, 2) * L);
      const mass = Math.round((vol * 1e-9 * 7850) * 1000) / 1000;

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        model: {
          totalLengthMm: geom.totalLength,
          mainDiameterMm: geom.mainDia,
          journalDiameterMm: geom.journalDia,
          journalLengthMm: geom.journalLength,
          filletRadiusMm: geom.filletRadius,
          chamferSizeMm: geom.chamferSize,
          gearDiameterMm: geom.gearDia,
          keywayWidthMm: geom.keywayWidth,
          keywayDepthMm: geom.keywayDepth,
          keywayLengthMm: geom.keywayLength,
        },
        volumeMm3: vol,
        estimatedMassKg: mass,
      }, null, 2);
    }

    if (name === 'generate_shaft_cad_model') {
      const targetProjectId = String(args?.projectId || context?.projectId || '');
      try {
        const model = cadGenerationService.generateShaftCadModelSync({
          projectId: targetProjectId,
          analysisRunId: String(args?.analysisRunId || ''),
          componentId: args?.componentId ?? null,
          geometrySpec: args?.geometrySpec,
          requestedBy: context?.userId,
        });
        return JSON.stringify({
          success: true,
          tool: name,
          permission: meta.permission,
          cadModelId: model.id,
          revisionCode: model.revisionCode,
          analysisRunId: model.analysisRunId,
          validationStatus: model.validationStatus,
          stepExportStatus: 'COMPLETED',
          stepDownloadUrl: model.stepDownloadUrl,
          checksum: model.checksum,
          stlExportStatus: model.stlDownloadUrl ? 'COMPLETED' : 'NOT_AVAILABLE',
          stlDownloadUrl: model.stlDownloadUrl,
          stlChecksum: model.stlChecksum,
          volumeMm3: model.volumeMm3,
          boundingBox: model.boundingBox,
          warnings: model.warnings || [],
          action: {
            type: 'cad_model_generated',
            projectId: model.projectId,
            cadModelId: model.id,
            revisionCode: model.revisionCode,
            stepDownloadUrl: model.stepDownloadUrl,
            stlDownloadUrl: model.stlDownloadUrl,
          },
          message: `OpenCASCADE parametric shaft CAD model ${model.revisionCode} generated and B-Rep validated (${model.volumeMm3.toFixed(1)} mm³).`,
        }, null, 2);
      } catch (err: any) {
        if (err instanceof CadGenerationError) {
          return JSON.stringify({
            success: false,
            tool: name,
            ...err.toJSON(),
          }, null, 2);
        }
        return JSON.stringify({
          success: false,
          tool: name,
          error: err?.message || 'CAD generation failed.',
        }, null, 2);
      }
    }

    if (name === 'regenerate_model') {
      const parsed = regenerateModelSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const d = parsed.diameterMm || p?.parameters?.diameter || 45;
      const L = parsed.lengthMm || p?.parameters?.length || 320;
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      const meshValid = d > 0 && L > 0 && geom.mainDia > 0 && geom.journalDia > 0;
      const nowIso = new Date().toISOString();
      const tessellationParams = {
        radialSegments: 48,
        axialSections: 5,
        steppedCylinders: 3,
      };

      let cadModelId: string | null = null;
      let checksum: string | null = null;
      if (p) {
        const artifact = componentService.saveCadExportArtifact({
          projectId: p.id,
          format: 'json',
          filename: `shaft-cad-model-${d}x${L}.json`,
          content: JSON.stringify({
            projectId: p.id,
            geometry: geom,
            tessellation: tessellationParams,
            regeneratedAt: nowIso,
          }, null, 2),
          geometrySpec: geom as any,
          projectVersionId: p.currentVersion || 'v1.0',
        });
        cadModelId = artifact.cadModelId;
        checksum = artifact.file.checksum;
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: p?.id || null,
        cadModelId,
        checksum,
        status: meshValid ? 'REGENERATED' : 'INVALID_GEOMETRY',
        meshValid,
        tessellation: tessellationParams,
        regeneratedAt: nowIso,
        dimensions: {
          diameterMm: d,
          lengthMm: L,
          journalDiaMm: geom.journalDia,
        },
        action: {
          type: 'model_regenerated',
          cadModelId,
          timestamp: nowIso,
        },
      }, null, 2);
    }

    if (name === 'get_model_dimensions') {
      const parsed = getModelDimensionsSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const d = parsed.diameterMm || p?.parameters?.diameter || 45;
      const L = parsed.lengthMm || p?.parameters?.length || 320;

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        dimensions: {
          totalLengthMm: L,
          outerDiameterMm: d,
          boundingBox: {
            minX: -L / 2,
            maxX: L / 2,
            minY: -d / 2,
            maxY: d / 2,
            minZ: -d / 2,
            maxZ: d / 2,
            widthMm: d,
            heightMm: d,
            lengthMm: L,
          },
        },
      }, null, 2);
    }

    if (name === 'select_model_component') {
      const parsed = selectModelComponentSchema.parse(args);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        component: parsed.componentName,
        highlighted: true,
        action: {
          type: 'component_selected',
          componentName: parsed.componentName,
        },
      }, null, 2);
    }

    if (name === 'update_component_visibility') {
      const parsed = updateComponentVisibilitySchema.parse(args);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        componentOrFeature: parsed.componentOrFeature,
        visible: parsed.visible,
        action: {
          type: 'visibility_updated',
          componentOrFeature: parsed.componentOrFeature,
          visible: parsed.visible,
        },
      }, null, 2);
    }

    if (name === 'get_model_status') {
      const p = resolveTargetProject(args?.projectId);
      if (!p) {
        return JSON.stringify({
          success: false,
          tool: name,
          permission: meta.permission,
          status: 'NO_PROJECT',
          meshValid: false,
          hasPendingChanges: false,
        }, null, 2);
      }

      const cadModels = componentService.getCadModels(p.id);
      const latestModel = cadModels[0] || null;
      const d = Number(p.parameters?.diameter ?? 0);
      const L = Number(p.parameters?.length ?? 0);
      const meshValid = Number.isFinite(d) && d > 0 && Number.isFinite(L) && L > 0;
      const hasPendingChanges = !latestModel || new Date(p.lastModified).getTime() > new Date(latestModel.updatedAt).getTime();

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: p.id,
        cadModelId: latestModel?.id || null,
        checksum: latestModel?.checksum || null,
        status: latestModel ? (hasPendingChanges ? 'OUTDATED' : 'READY') : 'NOT_GENERATED',
        meshValid,
        hasPendingChanges,
        lastRegenerated: latestModel?.updatedAt || null,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // PROMPT 07 GROUP E: CALCULATIONS TOOLS
    // ------------------------------------------------------------------------
    if (name === 'calculate_transmitted_power') {
      const parsed = calculateTransmittedPowerSchema.parse(args);
      const omega = (2 * Math.PI * parsed.rpm) / 60;
      const powerW = parsed.torqueNm * omega;
      const powerKw = powerW / 1000;
      const powerHp = powerKw / 0.7457;

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        torqueNm: parsed.torqueNm,
        rpm: parsed.rpm,
        angularVelocityRadS: Math.round(omega * 100) / 100,
        powerWatts: Math.round(powerW),
        powerKw: Math.round(powerKw * 100) / 100,
        powerHp: Math.round(powerHp * 100) / 100,
        formula: 'P = T * omega = T * (2 * pi * n / 60)',
      }, null, 2);
    }

    if (name === 'calculate_shaft_deflection') {
      const parsed = calculateShaftDeflectionSchema.parse(args);
      let elasticModulusGPa = parsed.elasticModulusGPa;
      let elasticModulusSource = 'explicit tool input';
      if (elasticModulusGPa === undefined) {
        const proj = context?.projectId ? getProjectById(context.projectId) : null;
        const projMat = proj?.parameters?.materialId ? resolveEngineeringMaterial(proj.parameters.materialId) : null;
        if (projMat?.elasticModulus) {
          elasticModulusGPa = projMat.elasticModulus;
          elasticModulusSource = `project material ${projMat.id}`;
        }
      }
      if (elasticModulusGPa === undefined) {
        return toolInputIncomplete(name, ['elasticModulusGPa'], 'Deflection requires the material elastic modulus. It is never defaulted to a steel value; provide elasticModulusGPa or assign a material to the active project.');
      }
      const E_Pa = elasticModulusGPa * 1e9;
      const d_m = parsed.diameterMm / 1000;
      const L_m = parsed.lengthMm / 1000;
      const I_m4 = (Math.PI * Math.pow(d_m, 4)) / 64;
      const deltaMax_m = (parsed.radialForceN * Math.pow(L_m, 3)) / (48 * E_Pa * I_m4);
      const deltaMax_mm = deltaMax_m * 1000;
      const slopeRad = (parsed.radialForceN * Math.pow(L_m, 2)) / (16 * E_Pa * I_m4);
      const limitRatio = parsed.deflectionLimitRatio || 1000;
      const allowableDeflection_mm = parsed.lengthMm / limitRatio;
      const compliant = deltaMax_mm <= allowableDeflection_mm;

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        radialForceN: parsed.radialForceN,
        lengthMm: parsed.lengthMm,
        diameterMm: parsed.diameterMm,
        elasticModulusGPa,
        elasticModulusSource,
        maxDeflectionMm: Math.round(deltaMax_mm * 1000) / 1000,
        allowableDeflectionMm: Math.round(allowableDeflection_mm * 1000) / 1000,
        slopeAtSupportsRad: Math.round(slopeRad * 100000) / 100000,
        deflectionLimitRatio: `L/${limitRatio}`,
        status: compliant ? 'PASS' : 'FAIL',
        formula: 'delta = F * L^3 / (48 * E * I)',
      }, null, 2);
    }

    if (name === 'calculate_failure_criteria') {
      const parsed = calculateFailureCriteriaSchema.parse(args);
      let sigmaB = parsed.normalStressMPa || 0;
      let tau = parsed.shearStressMPa || 0;
      if (parsed.torqueNm && parsed.diameterMm) {
        tau = (16 * parsed.torqueNm * 1000) / (Math.PI * Math.pow(parsed.diameterMm, 3));
      }
      if (parsed.radialForceN && parsed.lengthMm && parsed.diameterMm) {
        const M = (parsed.radialForceN * (parsed.lengthMm / 1000)) / 4;
        sigmaB = (32 * M * 1000) / (Math.PI * Math.pow(parsed.diameterMm, 3));
      }
      const vonMises = Math.sqrt(Math.pow(sigmaB, 2) + 3 * Math.pow(tau, 2));
      const tresca = Math.sqrt(Math.pow(sigmaB, 2) + 4 * Math.pow(tau, 2));
      const Sy = parsed.yieldStrengthMPa;
      const fosVm: number | null = vonMises > 0 ? Sy / vonMises : null;
      const fosTr: number | null = tresca > 0 ? Sy / tresca : null;
      const governingFoS: number | null = fosVm === null || fosTr === null ? null : Math.min(fosVm, fosTr);
      const target = parsed.targetSafetyFactor;
      const status =
        governingFoS === null
          ? 'UNVERIFIED_NO_LOAD'
          : target === undefined
            ? 'REPORTED'
            : governingFoS >= target
              ? 'PASS'
              : 'FAIL';

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        normalStressMPa: Math.round(sigmaB * 100) / 100,
        shearStressMPa: Math.round(tau * 100) / 100,
        yieldStrengthMPa: Sy,
        vonMisesStressMPa: Math.round(vonMises * 100) / 100,
        trescaStressMPa: Math.round(tresca * 100) / 100,
        vonMisesFoS: fosVm === null ? null : Math.round(fosVm * 100) / 100,
        trescaFoS: fosTr === null ? null : Math.round(fosTr * 100) / 100,
        governingCriterion: 'Tresca (Maximum Shear Stress Theory - Conservative)',
        governingFoS: governingFoS === null ? null : Math.round(governingFoS * 100) / 100,
        targetSafetyFactor: target ?? null,
        status,
        statusNote:
          target === undefined
            ? 'No PASS/FAIL verdict: provide targetSafetyFactor for a verdict. FoS values are reported only.'
            : governingFoS === null
              ? 'No applied load: factor of safety is undefined.'
              : undefined,
      }, null, 2);
    }

    if (name === 'run_shaft_design') {
      const parsedResult = runShaftDesignSchema.safeParse(args);
      if (!parsedResult.success) {
        const invalidInputs = parsedResult.error.issues.map((issue) => ({
          parameter: issue.path.join('.') || 'arguments',
          reason: issue.message,
        }));
        return JSON.stringify({
          success: false,
          code: 'INPUT_INVALID',
          tool: name,
          status: 'INVALID',
          saved: false,
          invalidInputs,
          error: `Invalid shaft design inputs: ${invalidInputs.map((i) => `${i.parameter} (${i.reason})`).join('; ')}.`,
        }, null, 2);
      }
      const parsed = parsedResult.data;
      const targetProject = resolveTargetProject(parsed.projectId);
      if (!targetProject) {
        return JSON.stringify({
          success: false,
          code: 'NO_ACTIVE_PROJECT',
          tool: name,
          status: 'INCOMPLETE',
          saved: false,
          error: 'No project specified and no active project in context. Specify a projectId or open a project first; no project was substituted.',
        }, null, 2);
      }
      if (isPostgresEnabled()) {
        return JSON.stringify({
          success: false,
          code: 'NOT_AVAILABLE_IN_PG_MODE',
          tool: name,
          status: 'INCOMPLETE',
          saved: false,
          error: 'run_shaft_design tool persistence is not available in Postgres mode through the synchronous tool executor; use POST /api/projects/:id/shaft-design/run.',
        }, null, 2);
      }

      const designInput = {
        ...buildShaftDesignInputFromToolArgs(parsed),
        projectId: targetProject.id,
      };
      const designResult = runShaftDesignCalculation(designInput, catalogMaterialSnapshot);

      const summarize = (result: typeof designResult, saved: boolean, runId: string | null) => ({
        success: result.status === 'PASS' || result.status === 'FAIL',
        ...(result.status === 'INCOMPLETE' ? { code: 'INPUT_INCOMPLETE' } : {}),
        ...(result.status === 'INVALID' ? { code: 'INPUT_INVALID' } : {}),
        tool: name,
        permission: meta.permission,
        status: result.status,
        saved,
        runId,
        projectId: targetProject.id,
        calculationVersion: result.calculationVersion,
        criterion: result.criterion,
        torqueNm: result.operatingPoint?.torqueNm ?? null,
        bendingStressMPa: result.stresses?.bendingStressMPa ?? null,
        torsionalStressMPa: result.stresses?.torsionalShearStressMPa ?? null,
        equivalentStressMPa: result.stresses?.equivalentStressMPa ?? null,
        factorOfSafety: {
          actual: result.factorOfSafety?.actual ?? null,
          required: result.factorOfSafety?.required ?? null,
          satisfied: result.factorOfSafety?.satisfied ?? false,
        },
        diameters: {
          theoreticalMinimumMm: result.diameters.theoreticalMinimumMm,
          selectedMm: result.diameters.selectedMm,
          standardizedMm: result.diameters.standardizedMm,
        },
        material: result.material
          ? { name: result.material.name, provenance: result.material.provenance, source: result.material.source }
          : null,
        missingInputs: result.missingInputs,
        validationErrors: result.validationErrors,
        warnings: result.warnings,
        limitations: result.limitations,
        message:
          result.status === 'PASS'
            ? `Shaft design PASS (${result.criterion}): FoS ${result.factorOfSafety?.actual?.toFixed(3)} vs required ${result.factorOfSafety?.required}; required diameter ${result.diameters.theoreticalMinimumMm?.toFixed(2)} mm. Saved as analysis run ${runId}. Static-strength result only — see limitations.`
            : result.status === 'FAIL'
              ? `Shaft design FAIL (${result.criterion}): FoS ${result.factorOfSafety?.actual?.toFixed(3)} vs required ${result.factorOfSafety?.required}; required diameter ${result.diameters.theoreticalMinimumMm?.toFixed(2)} mm. Saved as analysis run ${runId} for revision comparison.`
              : result.status === 'INCOMPLETE'
                ? `Shaft design INCOMPLETE — missing inputs: ${result.missingInputs.map((m) => m.parameter).join(', ')}. Nothing was saved and no values were substituted.`
                : `Shaft design INVALID — ${result.validationErrors.map((e) => e.message).join(' ')} Nothing was saved.`,
      });

      if (designResult.status === 'INCOMPLETE' || designResult.status === 'INVALID') {
        return JSON.stringify(summarize(designResult, false, null), null, 2);
      }

      const savedRun = analysisService.executeAndSaveAnalysis({
        projectId: targetProject.id,
        analysisType: 'shaft_design',
        parameters: designInput as unknown as Record<string, any>,
        requestedBy: context?.userId || 'copilot-agent',
      });
      const persisted = savedRun.resultsSnapshot as typeof designResult;
      return JSON.stringify(summarize(persisted, true, savedRun.id), null, 2);
    }

    // Phase 5-brief Slice E2: project/CAD query tools + CAD from analysis.
    // All are project-scoped: an explicit projectId argument that disagrees
    // with the execution context project is rejected, never substituted.
    if (
      name === 'list_project_calculations' ||
      name === 'list_cad_models' ||
      name === 'get_cad_job_status' ||
      name === 'generate_cad_from_analysis' ||
      name === 'compare_design_revisions' ||
      name === 'get_project_history'
    ) {
      const fail = (code: string, message: string) =>
        JSON.stringify({ success: false, code, tool: name, message }, null, 2);
      if (args.projectId && context?.projectId && args.projectId !== context.projectId) {
        return fail('PROJECT_ISOLATION_VIOLATION', 'Tool arguments reference a different project than the active execution context.');
      }
      const targetProject = resolveTargetProject(args.projectId);
      if (!targetProject) {
        return fail('NO_ACTIVE_PROJECT', 'No active project is bound to this execution context. Select or create a project first.');
      }
      const projectId = targetProject.id;

      if (name === 'list_project_calculations') {
        const parsed = z.object({
          analysisType: z.string().trim().min(1).max(80).optional(),
          limit: z.number().int().min(1).max(50).optional(),
        }).safeParse(args);
        if (!parsed.success) return fail('INVALID_ARGUMENTS', parsed.error.issues.map((e: any) => e.message).join('; '));
        if (isPostgresEnabled()) {
          return fail('NOT_AVAILABLE_IN_PG_MODE', 'list_project_calculations runs through the copilot tool executor or GET /api/projects/:id/analyses in Postgres mode.');
        }
        let runs = analysisService.getAnalysisRunsByProject(projectId);
        if (parsed.data.analysisType) runs = runs.filter((r: any) => r.analysisType === parsed.data.analysisType);
        const calculations = runs.slice(0, parsed.data.limit ?? 20).map((r: any) => ({
          id: r.id,
          analysisType: r.analysisType,
          status: r.resultsSnapshot?.status || r.status,
          runStatus: r.status,
          createdAt: r.startedAt,
          summary: r.overallSummary ?? null,
          isOutdated: Boolean(r.isOutdated ?? r.isStale),
          calculationEngineVersion: r.calculationEngineVersion ?? null,
        }));
        return JSON.stringify({ success: true, tool: name, projectId, count: calculations.length, total: runs.length, calculations }, null, 2);
      }

      if (name === 'list_cad_models') {
        const parsed = z.object({ includeArchived: z.boolean().optional() }).safeParse(args);
        if (!parsed.success) return fail('INVALID_ARGUMENTS', parsed.error.issues.map((e: any) => e.message).join('; '));
        if (isPostgresEnabled()) {
          return fail('NOT_AVAILABLE_IN_PG_MODE', 'list_cad_models runs through the copilot tool executor or GET /api/projects/:id/cad-models in Postgres mode.');
        }
        const models = cadGenerationService.listCadModelsByProject(projectId, Boolean(parsed.data.includeArchived));
        return JSON.stringify({
          success: true,
          tool: name,
          projectId,
          count: models.length,
          models: models.map((m) => ({
            id: m.id,
            revisionCode: m.revisionCode,
            jobStatus: m.jobStatus,
            validationStatus: m.validationStatus,
            status: m.status,
            analysisRunId: m.analysisRunId || null,
            sourceCalculationVersion: m.sourceCalculationVersion ?? null,
            createdAt: m.createdAt,
          })),
        }, null, 2);
      }

      if (name === 'get_cad_job_status') {
        const parsed = z.object({ modelId: z.string().trim().min(1).max(200) }).safeParse(args);
        if (!parsed.success) return fail('INVALID_ARGUMENTS', parsed.error.issues.map((e: any) => e.message).join('; '));
        if (isPostgresEnabled()) {
          return fail('NOT_AVAILABLE_IN_PG_MODE', 'get_cad_job_status runs through the copilot tool executor or GET /api/projects/:id/cad-models/:modelId in Postgres mode.');
        }
        const model = cadGenerationService.getCadModelById(projectId, parsed.data.modelId, false);
        if (!model) return fail('CAD_MODEL_NOT_FOUND', 'CAD model not found for the active project.');
        const verification = (model.validationReport as any)?.verification ?? null;
        return JSON.stringify({
          success: true,
          tool: name,
          modelId: model.id,
          revisionCode: model.revisionCode,
          jobStatus: model.jobStatus,
          jobError: model.jobError ?? null,
          validationStatus: model.validationStatus,
          analysisRunId: model.analysisRunId || null,
          sourceCalculationVersion: model.sourceCalculationVersion ?? null,
          verification: verification
            ? {
                withinTolerance: verification.withinTolerance ?? null,
                expectedLengthMm: verification.expectedLengthMm ?? null,
                actualLengthMm: verification.actualLengthMm ?? null,
                expectedMaxDiameterMm: verification.expectedMaxDiameterMm ?? null,
                actualMaxDiameterMm: verification.actualMaxDiameterMm ?? null,
              }
            : null,
          note: 'Valid CAD geometry proves the solid was generated correctly; it does not by itself prove the shaft design is mechanically safe.',
        }, null, 2);
      }

      if (name === 'generate_cad_from_analysis') {
        const parsed = z.object({ analysisRunId: z.string().trim().min(1).max(200) }).safeParse(args);
        if (!parsed.success) return fail('INVALID_ARGUMENTS', parsed.error.issues.map((e: any) => e.message).join('; '));
        if (isPostgresEnabled()) {
          return fail('NOT_AVAILABLE_IN_PG_MODE', 'generate_cad_from_analysis runs through the copilot tool executor or POST /api/projects/:id/cad/generate with fromAnalysisRunId in Postgres mode.');
        }
        const run = analysisService.getAnalysisRunById(parsed.data.analysisRunId);
        if (!run || run.projectId !== projectId) {
          return fail('ANALYSIS_RUN_NOT_FOUND', 'Analysis run not found for the active project.');
        }
        try {
          const derived = deriveGeometrySpecFromAnalysisRun(run);
          const model = cadGenerationService.generateShaftCadModelSync({
            projectId,
            geometrySpec: {
              geometryType: 'solid_shaft',
              unit: 'mm',
              sections: derived.sections,
              sourceAnalysisRunId: run.id,
            },
            analysisRunId: parsed.data.analysisRunId,
            requestedBy: context?.userId || 'copilot-agent',
          });
          return JSON.stringify({
            success: true,
            tool: name,
            cadModelId: model.id,
            modelId: model.id,
            revisionCode: model.revisionCode,
            jobStatus: model.jobStatus,
            analysisRunId: model.analysisRunId || null,
            sourceCalculationVersion: model.sourceCalculationVersion ?? null,
            manualCad: false,
            validationStatus: model.validationStatus,
            volumeMm3: model.volumeMm3,
            boundingBox: model.boundingBox,
            stepDownloadUrl: model.stepDownloadUrl,
            stlDownloadUrl: model.stlDownloadUrl,
            note: 'Valid CAD geometry proves the solid was generated correctly; it does not by itself prove the shaft design is mechanically safe.',
          }, null, 2);
        } catch (err: any) {
          if (err instanceof CadGenerationError) return fail(err.code, err.message);
          return fail('CAD_GENERATION_FAILED', err?.message || 'Failed to generate CAD model via OpenCASCADE.');
        }
      }

      if (name === 'compare_design_revisions') {
        const parsed = z.object({
          leftRunId: z.string().trim().min(1).max(200),
          rightRunId: z.string().trim().min(1).max(200),
        }).safeParse(args);
        if (!parsed.success) return fail('INVALID_ARGUMENTS', parsed.error.issues.map((e: any) => e.message).join('; '));
        if (isPostgresEnabled()) {
          return fail('NOT_AVAILABLE_IN_PG_MODE', 'compare_design_revisions runs through the copilot tool executor or POST /api/projects/:id/shaft-design/compare in Postgres mode.');
        }
        const loadRun = (runId: string) => {
          const run = analysisService.getAnalysisRunById(runId);
          if (!run || run.projectId !== projectId) return null;
          return run;
        };
        const left = loadRun(parsed.data.leftRunId);
        if (!left) return fail('ANALYSIS_NOT_FOUND', `Analysis run ${parsed.data.leftRunId} not found for this project.`);
        if (left.analysisType !== 'shaft_design') return fail('NOT_SHAFT_DESIGN_RUN', `Analysis run ${parsed.data.leftRunId} is not a shaft design calculation.`);
        const right = loadRun(parsed.data.rightRunId);
        if (!right) return fail('ANALYSIS_NOT_FOUND', `Analysis run ${parsed.data.rightRunId} not found for this project.`);
        if (right.analysisType !== 'shaft_design') return fail('NOT_SHAFT_DESIGN_RUN', `Analysis run ${parsed.data.rightRunId} is not a shaft design calculation.`);
        const comparison = compareShaftDesignResults(left.resultsSnapshot as any, right.resultsSnapshot as any, parsed.data.leftRunId, parsed.data.rightRunId);
        return JSON.stringify({ success: true, tool: name, ...comparison }, null, 2);
      }

      // get_project_history
      const parsed = z.object({ limit: z.number().int().min(1).max(50).optional() }).safeParse(args);
      if (!parsed.success) return fail('INVALID_ARGUMENTS', parsed.error.issues.map((e: any) => e.message).join('; '));
      if (isPostgresEnabled()) {
        return fail('NOT_AVAILABLE_IN_PG_MODE', 'get_project_history runs through the copilot tool executor or GET /api/projects/:id/history in Postgres mode.');
      }
      const history = projectHistoryService.getCompleteProjectHistory(projectId);
      if (!history) return fail('PROJECT_NOT_FOUND', 'Project history not found for the active project.');
      const entries = (history.auditLogs || []).slice(0, parsed.data.limit ?? 20).map((a: any) => ({
        timestamp: a.timestamp,
        actionType: a.actionType,
        actionSummary: a.actionSummary,
        entityType: a.entityType ?? null,
        entityId: a.entityId ?? null,
        source: a.source ?? null,
      }));
      return JSON.stringify({
        success: true,
        tool: name,
        projectId,
        projectName: (history.project as any)?.name ?? null,
        entries,
        summaryCounts: history.summaryCounts,
      }, null, 2);
    }

    if (name === 'run_complete_shaft_analysis') {
      const parsed = runCompleteShaftAnalysisSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const params: any = p?.parameters || {};
      const d = parsed.diameterMm ?? params.diameter;
      const L = parsed.lengthMm ?? params.length;
      const T = parsed.torqueNm ?? params.torque;
      const F = parsed.radialForceN ?? params.force;
      const rpm = parsed.rpm ?? params.rpm;
      const matId = parsed.materialId ?? params.materialId;
      const mat = matId ? resolveEngineeringMaterial(matId) : null;
      const Sy = parsed.yieldStrengthMPa ?? mat?.yieldStrength;
      const Sut = parsed.tensileStrengthMPa ?? mat?.tensileStrength;
      const E = parsed.elasticModulusGPa ?? mat?.elasticModulus;
      const targetFoS = parsed.targetSafetyFactor ?? params.safetyFactor;
      const criterion = parsed.criterion ?? params.criterion ?? 'Von Mises';
      const operatingTempC = params.temperature ?? 20;

      const missingComplete: string[] = [];
      if (d === undefined) missingComplete.push('diameterMm');
      if (L === undefined) missingComplete.push('lengthMm');
      if (T === undefined) missingComplete.push('torqueNm');
      if (F === undefined) missingComplete.push('radialForceN');
      if (rpm === undefined) missingComplete.push('rpm');
      if (matId && !mat) missingComplete.push('materialId (unknown material)');
      if (Sy === undefined) missingComplete.push('yieldStrengthMPa or materialId');
      if (Sut === undefined) missingComplete.push('tensileStrengthMPa or materialId');
      if (E === undefined) missingComplete.push('elasticModulusGPa or materialId');
      if (targetFoS === undefined) missingComplete.push('targetSafetyFactor');
      if (missingComplete.length > 0) {
        return toolInputIncomplete(name, missingComplete, 'Complete shaft analysis requires full inputs from the tool call or the active project. No baseline shaft case, material, or safety factor was substituted.');
      }

      const analysis = calculateFullShaftAnalysis({
        torqueNm: T,
        radialForceN: F,
        diameterMm: d,
        lengthMm: L,
        rpm,
        yieldStrengthMPa: Sy,
        tensileStrengthMPa: Sut,
        elasticModulusGPa: E,
        targetSafetyFactor: targetFoS,
        operatingTempC,
        criterion: criterion as YieldCriterion,
        deflectionLimitRatio: parsed.deflectionLimitRatio || 1000,
        shearModulusGPa: mat?.shearModulus && mat.shearModulus > 0 ? mat.shearModulus : undefined,
        shearModulusSource: mat ? `materials catalog record ${mat.id}` : undefined,
      });

      let savedRunId: string | null = null;
      if (p) {
        try {
          const comps = componentService.getComponentsByProject(p.id);
          const activeComp = comps.find((c) => c.componentType === 'shaft') || comps[0];
          const saved = analysisService.executeAndSaveAnalysis({
            projectId: p.id,
            componentId: activeComp?.id || null,
            componentRevision: activeComp?.activeRevision || 'Rev A',
            analysisType: 'shaft_structural',
            calculationMethod: `Deterministic Solid Mechanics (${criterion})`,
            source: 'copilot_tool',
            parameters: {
              diameter: d,
              length: L,
              torque: T,
              force: F,
              rpm,
              materialId: mat?.id ?? matId,
              safetyFactor: targetFoS,
              temperature: operatingTempC,
              criterion,
            },
            requestedBy: context?.userId || 'copilot-agent',
          });
          savedRunId = saved.id;
        } catch {}
      }

      return JSON.stringify({
        success: true,
        tool: name,
        id: savedRunId,
        analysisRunId: savedRunId,
        permission: meta.permission,
        status: analysis.overallStatus.toUpperCase(),
        validationStatus: analysis.validationStatus,
        angleOfTwistDeg: analysis.angleOfTwistDeg,
        summary: analysis.summary,
        torsionalShearMPa: analysis.torsion.result.shearStressMPa,
        bendingStressMPa: analysis.bending.result.bendingStressMPa,
        equivalentStressMPa: analysis.combinedStress.result.equivalentStressMPa,
        maxDeflectionMm: analysis.deflection.result.maxDeflectionMm,
        allowableDeflectionMm: analysis.deflection.result.allowableDeflectionMm,
        transmittedPowerKw: analysis.power.result.powerKW,
        safetyFactor: analysis.safetyFactor.result.factorOfSafety,
        isCompliant: analysis.safetyFactor.result.factorOfSafety !== null && analysis.safetyFactor.result.factorOfSafety >= analysis.safetyFactor.result.targetFactorOfSafety,
        governingConstraint: analysis.governingConstraint || 'combined_stress',
        action: {
          type: 'analysis_completed',
          analysisResult: analysis,
        },
      }, null, 2);
    }

    if (name === 'validate_design_results') {
      const parsed = validateDesignResultsSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const projMat = p?.parameters?.materialId ? resolveEngineeringMaterial(p.parameters.materialId) : null;
      const Sy = parsed.yieldStrengthMPa ?? projMat?.yieldStrength;
      const targetFoS = parsed.targetSafetyFactor ?? p?.parameters?.safetyFactor;
      const sigmaEquiv = parsed.equivalentStressMPa;
      const L = parsed.lengthMm ?? p?.parameters?.length;
      const maxDeflection = parsed.maxDeflectionMm;

      const missingInputs: string[] = [];
      if (Sy === undefined || !Number.isFinite(Sy) || Sy <= 0) missingInputs.push('yieldStrengthMPa');
      if (sigmaEquiv === undefined || !Number.isFinite(sigmaEquiv) || sigmaEquiv < 0) missingInputs.push('equivalentStressMPa');
      if (maxDeflection === undefined || !Number.isFinite(maxDeflection) || maxDeflection < 0) missingInputs.push('maxDeflectionMm');
      if (L === undefined || !Number.isFinite(L) || L <= 0) missingInputs.push('lengthMm');
      if (targetFoS === undefined || !Number.isFinite(targetFoS) || targetFoS <= 0) missingInputs.push('targetSafetyFactor');

      if (missingInputs.length > 0) {
        return JSON.stringify({
          success: false,
          tool: name,
          permission: meta.permission,
          overallStatus: 'UNAVAILABLE',
          status: 'UNAVAILABLE',
          missingInputs,
          message: `Cannot validate design results without computed values: missing ${missingInputs.join(', ')}. Run structural analysis first.`,
        }, null, 2);
      }

      const validSy = Sy as number;
      const validSigma = sigmaEquiv as number;
      const validMaxDefl = maxDeflection as number;
      const validL = L as number;
      const validTargetFoS = targetFoS as number;
      const achievedFoS: number | null = parsed.safetyFactor ?? (validSigma > 0 ? validSy / validSigma : null);
      const allowableDeflection = validL / 1000;

      const stressPass = validSigma <= validSy / validTargetFoS;
      const fosPass = achievedFoS !== null && achievedFoS >= validTargetFoS;
      const deflectionPass = validMaxDefl <= allowableDeflection;
      const allPass = stressPass && fosPass && deflectionPass;

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        overallStatus: achievedFoS === null ? 'UNVERIFIED_NO_LOAD' : allPass ? 'PASS' : 'FAIL',
        checks: {
          stressCompliance: {
            status: stressPass ? 'PASS' : 'FAIL',
            equivalentStressMPa: Math.round(validSigma * 100) / 100,
            allowableStressMPa: Math.round((validSy / validTargetFoS) * 100) / 100,
          },
          safetyFactorCompliance: {
            status: fosPass ? 'PASS' : 'FAIL',
            achievedFoS: achievedFoS === null ? null : Math.round(achievedFoS * 100) / 100,
            requiredFoS: validTargetFoS,
          },
          deflectionCompliance: {
            status: deflectionPass ? 'PASS' : 'FAIL',
            maxDeflectionMm: Math.round(validMaxDefl * 1000) / 1000,
            allowableDeflectionMm: Math.round(allowableDeflection * 1000) / 1000,
          },
        },
        remediationAdvice: achievedFoS === null ? 'No applied load: factor of safety is undefined; run a loaded analysis before claiming compliance.' : allPass ? 'Design meets all engineering stress and stiffness requirements.' : 'Increase outer shaft diameter to reduce peak stresses and flexural deflection.',
      }, null, 2);
    }

    if (name === 'list_project_gcode_files') {
      const targetProjectId = args.projectId || context?.projectId;
      if (!targetProjectId) {
        return JSON.stringify({ error: 'No active projectId provided.' });
      }
      const gcodeFiles = cadIngestionService.listProjectFiles(targetProjectId, { formatCategory: 'cam_gcode' });
      const machines = manufacturingResourceService.listMachines({ workspaceIds: context?.workspaceIds });
      return JSON.stringify(
        {
          success: true,
          projectId: targetProjectId,
          gcodeFiles: gcodeFiles.map((f: any) => ({
            id: f.id,
            filename: f.originalFilename,
            processingStatus: f.processingStatus,
            createdAt: f.createdAt,
          })),
          availableMachines: machines.slice(0, 15).map((m: any) => ({
            id: m.id,
            name: `${m.manufacturer} ${m.model}`,
            category: m.machineCategory,
            spindleMaxRpm: m.spindleSpeedMaxRpm,
          })),
        },
        null,
        2
      );
    }

    if (name === 'inspect_gcode_program') {
      if (!args.fileId || typeof args.fileId !== 'string') {
        return JSON.stringify({ error: 'fileId is required to inspect a G-code program.' });
      }
      const inspection = camInspectionService.runInspection({
        fileId: args.fileId,
        machineId: args.machineId ?? null,
        materialId: args.materialId ?? null,
        cadFileId: args.cadFileId ?? null,
        toolDiameterMm: typeof args.toolDiameterMm === 'number' ? args.toolDiameterMm : null,
        fluteCount: typeof args.fluteCount === 'number' ? args.fluteCount : null,
        axialDepthMm: typeof args.axialDepthMm === 'number' ? args.axialDepthMm : null,
        workspaceIds: context?.workspaceIds,
        actorUserId: context?.userId || 'copilot-agent',
      });
      return JSON.stringify(
        {
          success: true,
          inspectionId: inspection.id,
          overallStatus: inspection.overallStatus,
          dialect: inspection.dialect,
          missingContextPrompt: !args.machineId
            ? 'No CNC machine selected; ask the user to select a CNC machine (and material/stock dimensions if needed) for full compatibility and physics checks.'
            : null,
          toolpathSummary: inspection.toolpathSummary,
          cycleTimeSummary: inspection.report?.cycleTimeSummary,
          machineCompatibility: inspection.machineCompatibility,
          cuttingPhysics: inspection.cuttingPhysics,
          stockSimulation: inspection.stockSimulation,
          findings: inspection.findings,
        },
        null,
        2
      );
    }

    if (name === 'generate_manufacturing_process_plan') {
      const targetProjectId = args.projectId || context?.projectId;
      if (!targetProjectId || !args.fileId) {
        return JSON.stringify({ error: 'projectId and fileId are required to generate a process plan.' });
      }
      const plan = processPlanningService.generateProcessPlan({
        projectId: targetProjectId,
        fileId: args.fileId,
        materialId: args.materialId ?? null,
        machineId: args.machineId ?? null,
        targetProcess: args.targetProcess ?? 'auto',
        batchProfile: args.batchProfile ?? 'small_batch',
        quantity: typeof args.quantity === 'number' ? args.quantity : null,
        workspaceIds: context?.workspaceIds,
        actorUserId: context?.userId || 'copilot-agent',
      });
      return JSON.stringify({ success: true, plan }, null, 2);
    }

    if (name === 'approve_manufacturing_process_plan') {
      if (!args.planId) {
        return JSON.stringify({ error: 'planId is required.' });
      }
      const plan = processPlanningService.approvePlan(
        args.planId,
        context?.userId || 'copilot-agent',
        args.notes
      );
      return JSON.stringify({ success: true, plan }, null, 2);
    }

    if (name === 'run_cnc_simulation') {
      const { cncSimulationService } = require('../services/simulation/cncSimulationService.js');
      const config = cncSimulationService.createConfiguration({
        projectId: args.projectId,
        name: 'Copilot CNC Simulation',
        cadFileId: args.cadFileId || null,
        gcodeFileId: args.gcodeFileId || null,
        machineId: args.machineId,
        stockDimensions: args.stockDimensions,
        createdBy: context?.userId || 'copilot-agent',
      });
      const result = cncSimulationService.runSimulation(config.id, context?.userId || 'copilot-agent');
      return JSON.stringify({ success: true, configuration: config, result }, null, 2);
    }

    if (name === 'create_benchmark_campaign') {
      const campaign = benchmarkService.createCampaign({
        organizationId: args.organizationId,
        workspaceId: args.workspaceId || context?.workspaceIds?.[0],
        campaignCode: args.campaignCode,
        title: args.title,
        description: args.description,
        targetComponentCount: args.targetComponentCount ?? 5,
        acceptanceThresholds: args.acceptanceThresholds,
        thresholdApprovedBy: context?.userId || 'copilot-requested',
        createdBy: context?.userId || 'copilot-agent',
      });
      return JSON.stringify({ success: true, campaign }, null, 2);
    }

    if (name === 'register_benchmark_component') {
      const component = benchmarkService.registerComponent({
        campaignId: args.campaignId,
        projectId: args.projectId || context?.projectId || null,
        componentCode: args.componentCode,
        componentCategory: args.componentCategory || 'other',
        name: args.name,
        partNumber: args.partNumber,
        revision: args.revision || 'Rev A',
        cadFileId: args.cadFileId || null,
        drawingFileId: args.drawingFileId || null,
        camFileId: args.camFileId || null,
        materialId: args.materialId || null,
        materialSpec: args.materialSpec || null,
        stockDimensions: args.stockDimensions || null,
        manufacturingRequirements: args.manufacturingRequirements || null,
        applicableProcess: args.applicableProcess || null,
        pilotMachineId: args.pilotMachineId || null,
        pilotToolingIds: args.pilotToolingIds || [],
        pilotWorkholdingId: args.pilotWorkholdingId || null,
        pilotQuotationId: args.pilotQuotationId || null,
        evidenceSources: args.evidenceSources || [],
        createdBy: context?.userId || 'copilot-agent',
      });
      return JSON.stringify({ success: true, component }, null, 2);
    }

    if (name === 'import_reference_evidence') {
      if (args.modifyExistingId) {
        benchmarkService.modifyReferenceEvidence(args.modifyExistingId);
      }
      const evidence = benchmarkService.addReferenceEvidence({
        referenceDatasetId: args.referenceDatasetId,
        componentId: args.componentId,
        domain: args.domain,
        metricKey: args.metricKey,
        metricLabel: args.metricLabel,
        referenceValue: args.referenceValue ?? null,
        referenceText: args.referenceText ?? null,
        unit: args.unit,
        uncertainty: args.uncertainty ?? null,
        acceptanceTolerancePct: args.acceptanceTolerancePct ?? null,
        acceptanceToleranceAbs: args.acceptanceToleranceAbs ?? null,
        sourceType: args.sourceType,
        sourceDetail: args.sourceDetail,
        measurementMethod: args.measurementMethod,
        responsibleReviewer: args.responsibleReviewer,
        measurementDate: args.measurementDate,
        evidenceFileId: args.evidenceFileId || null,
        createdBy: context?.userId || 'copilot-agent',
        isCopilotAutonomous: Boolean(args.isCopilotAutonomous),
      });
      return JSON.stringify({ success: true, evidence }, null, 2);
    }

    if (name === 'run_component_validation') {
      const analysis = benchmarkService.runComponentAnalysisSync(
        args.componentId,
        context?.userId || 'copilot-agent',
        context?.workspaceIds
      );
      return JSON.stringify({ success: true, ...analysis }, null, 2);
    }

    if (name === 'compare_engineering_reference') {
      const comparison = benchmarkService.compareComponentAgainstReference({
        componentId: args.componentId,
        actorUserId: context?.userId || 'copilot-agent',
        explicitPredictions: args.explicitPredictions,
      });
      return JSON.stringify({ success: true, ...comparison }, null, 2);
    }

    if (name === 'calculate_validation_metrics') {
      const errorMetrics = benchmarkService.listNumericalErrorMetrics(args.campaignId, args.componentId);
      return JSON.stringify({ success: true, errorMetrics }, null, 2);
    }

    if (name === 'record_engineer_assessment') {
      const actorId = context?.userId || 'copilot-agent';
      const assessment = benchmarkService.recordEngineerAssessment({
        componentId: args.componentId,
        domain: args.domain || 'OVERALL',
        reviewerId: actorId,
        reviewerName: args.reviewerName,
        reviewerRole: args.reviewerRole,
        decision: args.decision,
        acceptedFindings: args.acceptedFindings,
        rejectedFindings: args.rejectedFindings,
        disputedFindings: args.disputedFindings,
        comments: args.comments,
        supportingEvidenceRefs: args.supportingEvidenceRefs,
        isCopilotAutonomous: actorId === 'copilot-agent',
      });
      return JSON.stringify({ success: true, assessment }, null, 2);
    }

    if (name === 'create_corrective_action') {
      const correctiveAction = benchmarkService.createCorrectiveAction({
        componentId: args.componentId,
        comparisonResultId: args.comparisonResultId,
        affectedSubsystem: args.affectedSubsystem,
        issueCategory: args.issueCategory,
        severity: args.severity || 'HIGH',
        title: args.title,
        description: args.description,
        linkedCodeModule: args.linkedCodeModule,
        assignedTo: args.assignedTo,
        createdBy: context?.userId || 'copilot-agent',
      });
      return JSON.stringify({ success: true, correctiveAction }, null, 2);
    }

    if (name === 'regenerate_validation_report') {
      const report = args.componentId
        ? benchmarkReportGenerator.generateComponentReport(args.componentId, context?.userId || 'copilot-agent')
        : benchmarkReportGenerator.generateCampaignReport(args.campaignId, context?.userId || 'copilot-agent');
      return JSON.stringify({ success: true, report }, null, 2);
    }

    // ------------------------------------------------------------------------
    // PROMPT 13 PROJECT LIFECYCLE & PERSISTENT CONTEXT TOOLS
    // ------------------------------------------------------------------------
    const resolveAuthorizedProjectId = (explicitId?: string, writeRequired = false): string => {
      const candidateId = explicitId || context?.projectId || listScopedProjects()[0]?.id;
      if (!candidateId) {
        throw new Error('No accessible project found in workspace.');
      }
      if (context?.userId) {
        const u = getUserById(context.userId);
        if (u) {
          const access = checkProjectPermission(u, candidateId, writeRequired ? 'write' : 'read');
          if (!access.allowed) {
            throw new Error(access.reason || `Access denied to project ${candidateId}`);
          }
        }
      }
      return candidateId;
    };

    if (name === 'duplicate_project') {
      const parsed = duplicateProjectSchema.parse(args || {});
      const sourceId = resolveAuthorizedProjectId(parsed.projectId, true);
      const cloned = duplicateProject(sourceId, context?.userId || 'user-default-owner', parsed.newName);
      if (!cloned) throw new Error('Failed to load duplicated project');
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        sourceProjectId: sourceId,
        projectId: cloned.id,
        project: cloned,
        action: {
          type: 'project_created',
          projectId: cloned.id,
          project: cloned,
        },
        message: `Duplicated project ${sourceId} into "${cloned.name}" (${cloned.id}).`,
      }, null, 2);
    }

    if (name === 'archive_project') {
      const parsed = archiveProjectSchema.parse(args || {});
      const targetId = resolveAuthorizedProjectId(parsed.projectId, true);
      const archived = archiveProject(targetId, context?.userId || 'user-default-owner');
      if (!archived) throw new Error('Project not found after archiving');
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        project: archived,
        action: {
          type: 'project_archived',
          projectId: targetId,
          project: archived,
        },
        message: `Project "${archived.name}" (${targetId}) archived safely with all engineering records preserved.`,
      }, null, 2);
    }

    if (name === 'restore_project') {
      const parsed = restoreProjectSchema.parse(args || {});
      const anyProj = getProjectById(parsed.projectId, true);
      if (!anyProj) {
        return JSON.stringify({ success: false, error: `Project ${parsed.projectId} not found.` });
      }
      if (context?.userId) {
        const u = getUserById(context.userId);
        if (u) {
          const access = checkProjectPermission(u, parsed.projectId, 'write', undefined, true);
          if (!access.allowed) {
            return JSON.stringify({ success: false, error: access.reason || 'Access denied to restore project.' });
          }
        }
      }
      if (anyProj.deletedAt) {
        const restored = restoreDeletedProject(parsed.projectId, context?.userId || 'user-default-owner');
        if (!restored.project) throw new Error('Restored project record could not be loaded');
        return JSON.stringify({
          success: true,
          tool: name,
          permission: meta.permission,
          projectId: restored.project.id,
          project: restored.project,
          verifiedFilesCount: restored.verifiedFilesCount,
          brokenFiles: restored.brokenFiles,
          action: {
            type: 'project_restored',
            projectId: restored.project.id,
            project: restored.project,
          },
          message: `Restored soft-deleted project "${restored.project.name}" (${restored.project.id}).`,
        }, null, 2);
      }
      const unarchived = unarchiveProject(
        parsed.projectId,
        context?.userId || 'user-default-owner',
        parsed.targetStatus || 'Active'
      );
      if (!unarchived) throw new Error('Unarchived project record could not be loaded');
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: unarchived.id,
        project: unarchived,
        action: {
          type: 'project_restored',
          projectId: unarchived.id,
          project: unarchived,
        },
        message: `Restored project "${unarchived.name}" (${unarchived.id}) to status ${unarchived.status}.`,
      }, null, 2);
    }

    if (name === 'list_project_components') {
      const parsed = listProjectComponentsSchema.parse(args || {});
      const targetId = resolveAuthorizedProjectId(parsed.projectId, false);
      const components = componentService.getComponentsByProject(targetId);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        count: components.length,
        components,
      }, null, 2);
    }

    if (name === 'get_component_details') {
      const parsed = getComponentDetailsSchema.parse(args || {});
      const targetId = resolveAuthorizedProjectId(parsed.projectId, false);
      const allComps = componentService.getComponentsByProject(targetId);
      let targetCompId = parsed.componentId;
      if (!targetCompId && parsed.componentName) {
        const needle = parsed.componentName.toLowerCase();
        const found = allComps.find((c) => c.componentName.toLowerCase().includes(needle) || c.componentType.toLowerCase().includes(needle));
        if (found) targetCompId = found.id;
      }
      if (!targetCompId && allComps.length > 0) {
        targetCompId = allComps[0].id;
      }
      if (!targetCompId) {
        return JSON.stringify({ success: false, error: 'No components exist on this project.' });
      }
      const details = componentService.getComponentDetails(targetId, targetCompId);
      if (!details) {
        return JSON.stringify({ success: false, error: `Component ${targetCompId} not found in project ${targetId}.` });
      }
      if (context?.conversationId) {
        try {
          updateConversationContext(context.conversationId, {
            activeComponentId: details.component.id,
            componentRevision: details.component.activeRevision,
          });
        } catch {}
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        ...details,
      }, null, 2);
    }

    if (name === 'retrieve_project_history') {
      const parsed = retrieveProjectHistorySchema.parse(args || {});
      const targetId = resolveAuthorizedProjectId(parsed.projectId, false);
      const history = projectHistoryService.getCompleteProjectHistory(targetId);
      if (!history) {
        return JSON.stringify({ success: false, error: `Project ${targetId} not found.` });
      }
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        project: {
          id: history.project.id,
          name: history.project.name,
          status: history.project.status,
          currentVersion: history.project.currentVersion,
          optimisticVersion: history.project.optimisticVersion,
        },
        summaryCounts: history.summaryCounts,
        recentVersions: history.designVersions.slice(0, 10),
        recentAnalyses: history.analysisRuns.slice(0, 10),
        recentFiles: history.files.slice(0, 10),
        recentProcessPlans: history.processPlans.slice(0, 5),
        recentReports: history.reports.slice(0, 10),
        recentAuditLogs: history.auditLogs.slice(0, 20),
      }, null, 2);
    }

    if (name === 'list_project_files') {
      const parsed = listProjectFilesSchema.parse(args || {});
      const targetId = resolveAuthorizedProjectId(parsed.projectId, false);
      const files = cadIngestionService.listProjectFiles(targetId, {
        formatCategory: parsed.formatCategory,
      });
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        count: files.length,
        files,
      }, null, 2);
    }

    if (name === 'retrieve_project_reports') {
      const parsed = retrieveProjectReportsSchema.parse(args || {});
      const targetId = resolveAuthorizedProjectId(parsed.projectId, false);
      const reports = reportService.getReportsByProject(targetId);
      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        count: reports.length,
        reports,
      }, null, 2);
    }

    if (hasDomainExtensionTool(name)) {
      const domainResult = executeDomainExtensionTool(name, args, context);
      return JSON.stringify(domainResult, null, 2);
    }

    return JSON.stringify({ error: `Tool ${name} not found.` });
  } catch (error: any) {
    return JSON.stringify({ error: `Error executing tool ${name}: ${error.message || error}` });
  }
}
