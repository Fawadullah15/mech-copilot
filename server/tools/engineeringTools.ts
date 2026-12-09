import { z } from 'zod';
import { calculateRequiredTorsionDiameter } from '../../src/engineering/calculations/torsion.ts';
import { calculateFullShaftAnalysis, solveMinimumShaftDiameterCombined } from '../../src/engineering/calculations/shaft.ts';
import { CompositeShaftAnalysisInputs, YieldCriterion } from '../../src/engineering/types/engineering.ts';
import type { DesignParameters } from '../../src/types/index.ts';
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
import { resolveEngineeringMaterial } from '../services/resourceService.js';
import { resolveShaftAnalysisInputs } from '../services/shaftAnalysisInputService.js';
import { componentService } from '../services/componentService.js';
import { analysisService } from '../services/analysisService.js';
import { projectHistoryService } from '../services/projectHistoryService.js';
import { exportProjectDrawing } from '../services/drawingExportService.js';
import { createConversation, updateConversationContext } from '../services/conversationService.js';
import { checkProjectPermission, getUserById } from '../services/authService.js';
import { reportService, toVerificationAnalysisResult } from '../services/reportService.ts';
import { documentService } from '../services/documentService.ts';
import { cadIngestionService } from '../services/cadIngestionService.js';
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
  rpm: z.number().positive().optional().describe('Operating speed in RPM'),
  safetyFactor: z.number().min(1).optional().describe('Target factor of safety, minimum 1.0'),
  temperature: z.number().gt(-273.15).optional().describe('Operating temperature in °C'),
  bendingLoadCase: z.enum(['simply_supported_midspan_point']).optional().describe('Explicit support and transverse load model'),
  criterion: z.enum(['Von Mises', 'Tresca']).optional().describe('Failure criterion'),
  deflectionLimitRatio: z.number().positive().optional().describe('Explicit deflection screening ratio L/R'),
});

export const getProjectSchema = z.object({
  projectId: z.string().optional().describe('Explicit project identifier; otherwise the authenticated active project context is used.'),
  name: z.string().optional().describe('Optional project name lookup if ID is unknown.'),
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
  materialId: z.string().optional().describe('Catalog material identifier'),
  diameter: z.number().positive().optional().describe('Shaft outer diameter in mm'),
  length: z.number().positive().optional().describe('Shaft span length in mm'),
  torque: z.number().nonnegative().optional().describe('Transmitted torque in N·m'),
  force: z.number().nonnegative().optional().describe('Radial bending force in N'),
  rpm: z.number().positive().optional().describe('Rotational speed in RPM'),
  safetyFactor: z.number().min(1).optional().describe('Target factor of safety, minimum 1.0'),
  temperature: z.number().gt(-273.15).optional().describe('Operating temperature in °C'),
  bendingLoadCase: z.enum(['simply_supported_midspan_point']).optional().describe('Explicit support and transverse load model'),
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
  materialId: z.string().optional().describe('Assigned material identifier, if known'),
  torqueNm: z.number().nonnegative().optional().describe('Applied torque in N·m, if known'),
  radialForceN: z.number().nonnegative().optional().describe('Transverse radial force in N, if known'),
  rpm: z.number().positive().optional().describe('Rotational speed in RPM, if known'),
  safetyFactor: z.number().min(1).optional().describe('Required factor of safety, minimum 1.0, if known'),
});

export const updateShaftSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().positive().optional().describe('New shaft diameter in mm'),
  lengthMm: z.number().positive().optional().describe('New shaft length in mm'),
  torqueNm: z.number().nonnegative().optional().describe('New torque in N·m'),
  radialForceN: z.number().nonnegative().optional().describe('New radial force in N'),
  rpm: z.number().positive().optional().describe('New RPM'),
});

export const addShaftSectionSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  sectionType: z.enum(['journal', 'step', 'hub', 'seat']).describe('Type of stepped feature to add'),
  diameterMm: z.number().positive().describe('Section diameter in mm'),
  lengthMm: z.number().positive().describe('Section length in mm'),
  position: z.enum(['left', 'mid', 'right']).describe('Explicit location along the shaft span'),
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
  torqueNm: z.number().finite().nonnegative().describe('Applied torque in N·m'),
  rpm: z.number().finite().positive().describe('Rotational speed in RPM'),
});

export const calculateTorsionalStressSchema = z.object({
  torqueNm: z.number().finite().nonnegative().describe('Applied torque in N·m'),
  diameterMm: z.number().finite().positive().describe('Shaft diameter in mm'),
});

export const calculateBendingStressSchema = z.object({
  radialForceN: z.number().finite().positive().describe('Positive transverse radial load in N'),
  lengthMm: z.number().finite().positive().describe('Bearing support span in mm; currently also used as modeled shaft length'),
  diameterMm: z.number().finite().positive().describe('Shaft diameter in mm'),
  loadCase: z.enum(['simply_supported_midspan_point']).describe('Required explicit beam model: simply supported span with one point load at midspan'),
});

export const calculateCombinedStressSchema = z.object({
  torqueNm: z.number().finite().nonnegative().describe('Applied torque in N·m'),
  radialForceN: z.number().finite().nonnegative().describe('Transverse radial load in N'),
  lengthMm: z.number().finite().positive().describe('Shaft span length in mm'),
  diameterMm: z.number().finite().positive().describe('Shaft diameter in mm'),
  bendingLoadCase: z.enum(['simply_supported_midspan_point']).describe('Required explicit support/load model'),
  criterion: z.enum(['Von Mises', 'Tresca']).describe('Explicit yield failure criterion'),
});

export const calculateFactorOfSafetySchema = z.object({
  equivalentStressMPa: z.number().finite().positive().describe('Equivalent stress in MPa (von Mises or Tresca)'),
  yieldStrengthMPa: z.number().finite().positive().describe('Material tensile yield strength Sy in MPa'),
  targetSafetyFactor: z.number().finite().min(1).describe('Explicit required design safety factor, minimum 1.0'),
});

export const calculateRequiredDiameterSchema = z.object({
  torqueNm: z.number().finite().nonnegative().describe('Applied torque in N·m'),
  radialForceN: z.number().finite().nonnegative().optional().describe('Radial bending force in N (optional, for combined sizing)'),
  lengthMm: z.number().finite().positive().optional().describe('Shaft span length in mm (optional, for combined sizing)'),
  bendingMomentNm: z.number().finite().nonnegative().optional().describe('Verified peak bending moment in N·m (optional; provide this or force/span with bendingLoadCase)'),
  bendingLoadCase: z.enum(['simply_supported_midspan_point']).optional().describe('Required when radialForceN and lengthMm are used to derive bending moment'),
  allowableShearStressMPa: z.number().finite().positive().optional().describe('Verified allowable shear stress in MPa for torsion-only sizing'),
  yieldStrengthMPa: z.number().finite().positive().optional().describe('Verified material yield strength in MPa; may be resolved from the selected project material'),
  safetyFactor: z.number().finite().min(1).describe('Explicit target factor of safety, minimum 1.0'),
  criterion: z.enum(['Tresca', 'Von Mises']).describe('Explicit failure criterion'),
  elasticModulusGPa: z.number().finite().positive().optional().describe('Material elastic modulus in GPa'),
  deflectionLimitRatio: z.number().finite().positive().optional().describe('Explicit deflection limit ratio; omit only to report deflection as not evaluated'),
});

export const calculateDeflectionSchema = z.object({
  radialForceN: z.number().finite().positive().describe('Positive transverse radial load in N'),
  lengthMm: z.number().finite().positive().describe('Shaft span length in mm'),
  diameterMm: z.number().finite().positive().describe('Shaft diameter in mm'),
  elasticModulusGPa: z.number().finite().positive().describe('Verified material elastic modulus in GPa'),
  deflectionLimitRatio: z.number().finite().positive().describe('Explicit allowable deflection ratio L/R'),
  loadCase: z.enum(['simply_supported_midspan_point']).describe('Required explicit beam model'),
});

export const validateDesignSchema = z.object({
  projectId: z.string().optional().describe('Project identifier'),
  diameterMm: z.number().finite().positive().optional().describe('Shaft diameter in mm'),
  lengthMm: z.number().finite().positive().optional().describe('Modeled shaft length in mm; currently also used as bearing support span'),
  torqueNm: z.number().finite().nonnegative().optional().describe('Torque in N·m'),
  radialForceN: z.number().finite().nonnegative().optional().describe('Radial force in N'),
  rpm: z.number().finite().positive().optional().describe('RPM'),
  materialId: z.string().optional().describe('Material identifier'),
  safetyFactor: z.number().finite().min(1).optional().describe('Target safety factor, minimum 1.0'),
  temperature: z.number().finite().gt(-273.15).optional().describe('Operating temperature in °C'),
  bendingLoadCase: z.enum(['simply_supported_midspan_point']).optional().describe('Explicit support and transverse load model'),
  criterion: z.enum(['Von Mises', 'Tresca']).optional().describe('Yield criterion'),
  deflectionLimitRatio: z.number().finite().positive().optional().describe('Explicit deflection limit ratio'),
});

// --- MATERIAL TOOLS ---
export const searchMaterialsSchema = z.object({
  query: z.string().optional().describe('Search query keyword (e.g. "alloy", "aluminum", "titanium", "stainless", "4140")'),
  category: z.string().optional().describe('Material category filter (e.g. "Alloy Steel", "Carbon Steel", "Aluminum Alloy")'),
  minYieldStrengthMPa: z.number().finite().positive().optional().describe('Minimum required yield strength Sy in MPa'),
});

export const getMaterialPropertiesSchema = z.object({
  materialId: z.string().describe('Material identifier or alloy name (e.g. "aisi-4140", "aisi-1045", "6061-t6", "ss-304", "ti-6al-4v")'),
});

export const updateMaterialSelectionSchema = z.object({
  materialId: z.string().describe('Selected material identifier from catalog engineering database'),
  projectId: z.string().optional().describe('Target project identifier'),
});

// --- CAD TOOLS ---
export const regenerateGeometrySchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().finite().positive().optional().describe('Shaft diameter in mm'),
  lengthMm: z.number().finite().positive().optional().describe('Modeled shaft length in mm; currently also used as bearing support span'),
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
  projection: z.enum(['first-angle', 'third-angle']).optional().describe('Orthographic projection standard; if omitted, a draft uses first-angle and requires confirmation before release'),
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
  toleranceClass: z.enum(['fine', 'medium', 'coarse']).optional().describe('Requested ISO 2768 class; this tool does not verify tolerance conformance'),
});

// Existing backward-compatibility schemas
export const runFullShaftAnalysisSchema = z.object({
  torqueNm: z.number().finite().nonnegative().describe('Applied torque in N·m'),
  radialForceN: z.number().finite().nonnegative().describe('Radial bending force in N'),
  diameterMm: z.number().finite().positive().describe('Shaft diameter in mm'),
  lengthMm: z.number().finite().positive().describe('Modeled shaft length in mm; currently also used as bearing support span'),
  rpm: z.number().finite().positive().describe('Rotational speed in RPM'),
  yieldStrengthMPa: z.number().finite().positive().describe('Material yield strength in MPa'),
  tensileStrengthMPa: z.number().finite().positive().describe('Material ultimate tensile strength in MPa'),
  elasticModulusGPa: z.number().finite().positive().describe('Material elastic modulus in GPa'),
  targetSafetyFactor: z.number().finite().min(1).describe('Target factor of safety, minimum 1.0'),
  operatingTempC: z.number().finite().gt(-273.15).describe('Operating temperature in Celsius'),
  bendingLoadCase: z.enum(['simply_supported_midspan_point']).describe('Explicit support and load arrangement'),
  criterion: z.enum(['Tresca', 'Von Mises']).describe('Explicit yield criterion'),
  deflectionLimitRatio: z.number().finite().positive().describe('Explicit deflection acceptance ratio'),
});

const shaftConfigSchema = z.object({
  name: z.string().default('Configuration'),
  materialId: z.string().optional(),
  torqueNm: z.number().finite().nonnegative(),
  radialForceN: z.number().finite().nonnegative(),
  diameterMm: z.number().finite().positive(),
  lengthMm: z.number().finite().positive(),
  rpm: z.number().finite().positive(),
  yieldStrengthMPa: z.number().finite().positive().optional(),
  tensileStrengthMPa: z.number().finite().positive().optional(),
  elasticModulusGPa: z.number().finite().positive().optional(),
  densityKgM3: z.number().finite().positive().optional(),
  targetSafetyFactor: z.number().finite().min(1),
  operatingTempC: z.number().finite().gt(-273.15),
  bendingLoadCase: z.enum(['simply_supported_midspan_point']),
  deflectionLimitRatio: z.number().finite().positive(),
  criterion: z.enum(['Tresca', 'Von Mises']),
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
  lengthMm: z.number().finite().positive().min(10).max(10000).describe('Shaft span length between bearing supports in mm (10 - 10000 mm)'),
});

export const setShaftDiameterSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  diameterMm: z.number().finite().positive().min(5).max(1000).describe('Shaft outer diameter in mm (5 - 1000 mm)'),
});

export const setShaftSectionsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  sections: z.array(z.object({
    id: z.string().optional(),
    diameterMm: z.number().finite().positive().describe('Section diameter in mm'),
    lengthMm: z.number().finite().positive().describe('Section length in mm'),
    type: z.string().optional().describe('Section type (journal, step, hub, seat)'),
  })).min(1).describe('Stepped shaft sections array'),
});

export const setShaftFeaturesSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  features: z.array(z.object({
    type: z.enum(['keyway', 'chamfer', 'fillet', 'shoulder', 'undercut']).describe('Feature type'),
    positionMm: z.number().finite().nonnegative().optional().describe('Axial location in mm'),
    sizeMm: z.number().finite().positive().optional().describe('Feature dimension in mm'),
  })).min(1).describe('Shaft geometric features array'),
});

export const setOperatingSpeedSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  rpm: z.number().finite().positive().describe('Operating rotational speed in RPM'),
});

export const setTorqueSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  torqueNm: z.number().finite().nonnegative().describe('Applied torsional moment in N·m'),
});

export const setAppliedLoadsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  radialForceN: z.number().finite().nonnegative().optional().describe('Radial transverse bending load in N'),
  axialForceN: z.number().finite().optional().describe('Axial thrust load in N'),
  bendingMomentNm: z.number().finite().optional().describe('Direct bending moment in N·m'),
  loadPositionMm: z.number().finite().optional().describe('Axial load application position in mm'),
});

export const setSupportConditionsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  leftBearingMm: z.number().finite().nonnegative().optional().describe('Left bearing support axial position in mm'),
  rightBearingMm: z.number().finite().positive().optional().describe('Right bearing support axial position in mm'),
  supportType: z.enum(['simply_supported', 'fixed_free', 'fixed_fixed']).describe('Explicit bearing support configuration'),
});

export const setMaterialSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  materialId: z.string().min(1).describe('Catalog material identifier (e.g. "aisi-4140", "aisi-1045", "6061-t6")'),
});

export const setDesignFactorSchema = z.object({
  projectId: z.string().optional().describe('Project identifier to update.'),
  safetyFactor: z.number().finite().positive().min(1.0).max(20.0).describe('Target design factor of safety'),
});

export const getCurrentEngineeringInputsSchema = z.object({
  projectId: z.string().optional().describe('Project identifier. Defaults to active project.'),
});

export const validateEngineeringInputsSchema = z.object({
  diameterMm: z.number().finite().optional().describe('Shaft diameter in mm'),
  lengthMm: z.number().finite().optional().describe('Modeled shaft length in mm; currently also used as bearing support span'),
  torqueNm: z.number().finite().optional().describe('Torque in N·m'),
  radialForceN: z.number().finite().optional().describe('Radial force in N'),
  rpm: z.number().finite().optional().describe('Rotational speed in RPM'),
  materialId: z.string().optional().describe('Material identifier'),
  safetyFactor: z.number().finite().min(1).optional().describe('Target safety factor, minimum 1.0'),
});

// Group C: Materials Tools
export const getMaterialDetailsSchema = z.object({
  materialId: z.string().min(1).describe('Catalog material identifier or alloy name'),
});

export const compareMaterialsSchema = z.object({
  materialIds: z.array(z.string()).min(2).describe('Array of material identifiers to compare side-by-side'),
});

export const selectMaterialSchema = z.object({
  materialId: z.string().min(1).describe('Catalog material identifier to assign'),
  projectId: z.string().optional().describe('Target project identifier'),
});

// Group D: CAD Geometry Tools
export const createShaftGeometrySchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().finite().positive().optional().describe('Outer shaft diameter in mm'),
  lengthMm: z.number().finite().positive().optional().describe('Total shaft span length in mm'),
  sections: z.array(z.any()).optional().describe('Optional stepped sections definitions'),
});

export const updateShaftGeometrySchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().finite().positive().optional().describe('Outer shaft diameter in mm'),
  lengthMm: z.number().finite().positive().optional().describe('Total shaft span length in mm'),
  sections: z.array(z.any()).optional().describe('Updated stepped sections'),
});

export const updateShaftFeatureSchema = z.object({
  featureType: z.enum(['keyway', 'chamfer', 'fillet', 'shoulder', 'undercut']).describe('Shaft feature type to update'),
  dimensionMm: z.number().finite().positive().describe('Feature dimension in mm'),
  positionMm: z.number().finite().nonnegative().optional().describe('Axial position along shaft in mm'),
});

export const getModelGeometrySchema = z.object({
  projectId: z.string().optional().describe('Project identifier'),
  diameterMm: z.number().finite().positive().optional().describe('Diameter override in mm'),
  lengthMm: z.number().finite().positive().optional().describe('Length override in mm'),
});

export const regenerateModelSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().finite().positive().optional().describe('Shaft diameter override in mm'),
  lengthMm: z.number().finite().positive().optional().describe('Shaft length override in mm'),
});

export const getModelDimensionsSchema = z.object({
  projectId: z.string().optional().describe('Target project identifier'),
  diameterMm: z.number().finite().positive().optional().describe('Shaft diameter override in mm'),
  lengthMm: z.number().finite().positive().optional().describe('Shaft length override in mm'),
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
  torqueNm: z.number().finite().nonnegative().describe('Applied torque in N·m'),
  rpm: z.number().finite().positive().describe('Rotational speed in RPM'),
});

export const calculateShaftDeflectionSchema = z.object({
  radialForceN: z.number().finite().nonnegative().describe('Transverse radial point load in N'),
  lengthMm: z.number().finite().positive().describe('Bearing support span in mm; currently also used as modeled shaft length'),
  diameterMm: z.number().finite().positive().describe('Solid circular shaft diameter in mm'),
  elasticModulusGPa: z.number().finite().positive().describe('Verified material Young\'s modulus in GPa'),
  deflectionLimitRatio: z.number().finite().positive().describe('Explicit allowable deflection ratio L/R'),
  loadModel: z.enum(['simply_supported_midspan_point']).describe('Explicit beam support/load model'),
});

export const calculateFailureCriteriaSchema = z.object({
  normalStressMPa: z.number().finite().nonnegative().optional().describe('Directly verified bending normal stress in MPa; do not combine with radialForceN/lengthMm'),
  shearStressMPa: z.number().finite().nonnegative().optional().describe('Directly verified torsional shear stress in MPa; do not combine with torqueNm'),
  yieldStrengthMPa: z.number().finite().positive().describe('Verified material tensile yield strength Sy in MPa'),
  targetSafetyFactor: z.number().finite().min(1).describe('Explicit required target factor of safety, minimum 1.0'),
  torqueNm: z.number().finite().nonnegative().optional().describe('Applied torque in N·m; requires diameterMm and cannot be combined with direct shearStressMPa'),
  radialForceN: z.number().finite().nonnegative().optional().describe('Radial bending force in N; requires lengthMm, diameterMm and loadCase'),
  diameterMm: z.number().finite().positive().optional().describe('Shaft diameter in mm when deriving stress from loads'),
  lengthMm: z.number().finite().positive().optional().describe('Bearing support span in mm when deriving bending stress'),
  loadCase: z.enum(['simply_supported_midspan_point']).optional().describe('Required when deriving bending stress from radial force and span'),
});

export const runCompleteShaftAnalysisSchema = z.object({
  projectId: z.string().optional().describe('Project identifier'),
  torqueNm: z.number().finite().nonnegative().describe('Explicit applied torque in N·m'),
  radialForceN: z.number().finite().nonnegative().describe('Explicit transverse radial force in N'),
  diameterMm: z.number().finite().positive().describe('Explicit shaft diameter in mm'),
  lengthMm: z.number().finite().positive().describe('Explicit bearing span in mm'),
  rpm: z.number().finite().positive().describe('Explicit rotational speed in RPM'),
  materialId: z.string().min(1).describe('Selected material identifier from the engineering catalog'),
  targetSafetyFactor: z.number().finite().min(1).describe('Explicit target factor of safety, minimum 1.0'),
  operatingTempC: z.number().finite().gt(-273.15).describe('Explicit operating temperature in °C'),
  bendingLoadCase: z.enum(['simply_supported_midspan_point']).describe('Explicit support and transverse load model'),
  criterion: z.enum(['Tresca', 'Von Mises']).describe('Explicit yield criterion'),
  deflectionLimitRatio: z.number().finite().positive().describe('Explicit deflection limit ratio'),
});

export const validateDesignResultsSchema = z.object({
  projectId: z.string().optional().describe('Project owning the saved analysis run'),
  analysisRunId: z.string().min(1).optional().describe('Immutable analysis run ID returned by run_complete_shaft_analysis'),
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
    description: 'Retrieves current project parameters, metadata, and status from an explicit project or authenticated active project context.',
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
    description: 'Calculates a numerical factor of safety from supplied values. This helper does not verify material provenance or approve the complete shaft design.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_required_diameter: {
    name: 'calculate_required_diameter',
    category: 'Engineering Calculations',
    description: 'Calculates a provisional minimum solid circular shaft diameter via bounded bisection. The result requires engineering review and is not design approval.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_required_shaft_diameter: {
    name: 'calculate_required_shaft_diameter',
    category: 'Engineering Calculations',
    description: 'Calculates a provisional minimum shaft diameter. The result requires engineering review and is not design approval.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  calculate_deflection: {
    name: 'calculate_deflection',
    category: 'Engineering Calculations',
    description: 'Calculates Euler-Bernoulli flexural centerline deflection and support slope using an explicitly selected beam model and deflection acceptance ratio.',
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
    description: 'Searches engineering materials catalog by keyword, alloy family, or minimum yield strength.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  get_material_properties: {
    name: 'get_material_properties',
    category: 'Materials',
    description: 'Retrieves recorded metallurgical properties (Sy, Su, E, density, Poisson ratio, thermal expansion) from database.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  update_material_selection: {
    name: 'update_material_selection',
    category: 'Materials',
    description: 'Selects and assigns a catalog material alloy to the active shaft design project.',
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
    description: 'Checks the generated parametric model dimension chain and keyway span fit. It does not verify drawing tolerance conformance or an independent CAD artifact.',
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
    description: 'Assigns catalog material from materials database to the current project.',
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
    description: 'Returns complete recorded mechanical, physical, and thermal properties for a material.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  compare_materials: {
    name: 'compare_materials',
    category: 'Materials',
    description: 'Compares multiple catalog materials side-by-side with property deltas and strength-to-weight ratios.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  select_material: {
    name: 'select_material',
    category: 'Materials',
    description: 'Selects and assigns a catalog material to the current design project.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },

  // Group D: CAD Geometry Tools
  create_shaft_geometry: {
    name: 'create_shaft_geometry',
    category: 'CAD',
    description: 'Generates a visual-only parametric shaft preview from the recorded envelope. Generated journals, shoulders and keyways are not verified engineering dimensions; volume and mass are envelope estimates.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  update_shaft_geometry: {
    name: 'update_shaft_geometry',
    category: 'CAD',
    description: 'Updates recorded envelope dimensions used by the visual-only CAD preview. It does not modify or validate a solid CAD mesh.',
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
    description: 'Returns visual-only preview geometry and generated feature defaults. It does not provide verified solid volume or mass properties.',
    permission: 'READ_ONLY',
    requiresApproval: false,
  },
  regenerate_model: {
    name: 'regenerate_model',
    category: 'CAD',
    description: 'Stores a JSON geometry and tessellation preview specification. It does not generate or validate a solid mesh.',
    permission: 'REVERSIBLE',
    requiresApproval: true,
  },
  get_model_dimensions: {
    name: 'get_model_dimensions',
    category: 'CAD',
    description: 'Returns input-derived envelope bounds. It does not inspect or measure a generated CAD mesh.',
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
    description: 'Returns the saved JSON preview-spec status. Mesh generation and mesh validation are not performed by this workflow.',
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
  validate_design_results: {
    name: 'validate_design_results',
    category: 'Engineering Calculations',
    description: 'Validates a saved, current deterministic shaft analysis run from its immutable input, material and result snapshots. Caller-supplied result values are not accepted.',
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
          bendingMomentNm: { type: 'number', description: 'Peak bending moment in N·m, only when independently established' },
          bendingLoadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit support and load arrangement required when force and span are used' },
          allowableShearStressMPa: { type: 'number', description: 'Allowable shear stress in MPa' },
          yieldStrengthMPa: { type: 'number', description: 'Verified material yield strength in MPa; omit only when a selected project material is available' },
          safetyFactor: { type: 'number', description: 'Explicit target factor of safety' },
          criterion: { type: 'string', enum: ['Tresca', 'Von Mises'], description: 'Explicit yield failure criterion' },
          elasticModulusGPa: { type: 'number', description: 'Material elastic modulus in GPa' },
          deflectionLimitRatio: { type: 'number', description: 'Explicit deflection acceptance ratio; omit only when deflection is not being evaluated' },
        },
        required: ['torqueNm', 'safetyFactor', 'criterion'],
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
          lengthMm: { type: 'number', description: 'Bearing support span in mm; currently also used as modeled shaft length' },
          bendingMomentNm: { type: 'number', description: 'Verified peak bending moment in N·m, as an alternative to force and span' },
          yieldStrengthMPa: { type: 'number', description: 'Verified material yield strength in MPa; omit only when a selected project material is available' },
          safetyFactor: { type: 'number', description: 'Target factor of safety' },
          criterion: { type: 'string', enum: ['Tresca', 'Von Mises'], description: 'Explicit yield failure criterion' },
          bendingLoadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Required when radialForceN and lengthMm are supplied to derive bending moment' },
          allowableShearStressMPa: { type: 'number', description: 'Verified allowable shear stress for torsion-only sizing' },
          elasticModulusGPa: { type: 'number', description: 'Verified selected material elastic modulus in GPa; required when deflectionLimitRatio is supplied' },
          deflectionLimitRatio: { type: 'number', description: 'Explicit deflection acceptance ratio' },
        },
        required: ['torqueNm', 'safetyFactor', 'criterion'],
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
          lengthMm: { type: 'number', description: 'Modeled shaft length in mm; currently also used as bearing support span' },
          rpm: { type: 'number', description: 'Rotational speed in RPM' },
          yieldStrengthMPa: { type: 'number', description: 'Verified material yield strength in MPa' },
          tensileStrengthMPa: { type: 'number', description: 'Material ultimate tensile strength in MPa' },
          elasticModulusGPa: { type: 'number', description: 'Material elastic modulus in GPa' },
          targetSafetyFactor: { type: 'number', description: 'Target factor of safety' },
          operatingTempC: { type: 'number', description: 'Operating temperature in Celsius' },
          criterion: { type: 'string', enum: ['Tresca', 'Von Mises'], description: 'Explicit yield failure criterion' },
          bendingLoadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit support and load arrangement' },
          deflectionLimitRatio: { type: 'number', description: 'Explicit deflection acceptance ratio' },
        },
        required: [
          'torqueNm', 'radialForceN', 'diameterMm', 'lengthMm', 'rpm',
          'yieldStrengthMPa', 'tensileStrengthMPa', 'elasticModulusGPa',
          'targetSafetyFactor', 'operatingTempC', 'bendingLoadCase',
          'criterion', 'deflectionLimitRatio'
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
      description: 'Calculates peak bending moment and bending stress only for the explicitly selected simply-supported midspan point-load model.',
      parameters: {
        type: 'object',
        properties: {
          radialForceN: { type: 'number', description: 'Transverse load in N' },
          lengthMm: { type: 'number', description: 'Bearing support span in mm; currently also used as modeled shaft length' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          loadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit simply-supported span with one point load at midspan' },
        },
        required: ['radialForceN', 'lengthMm', 'diameterMm', 'loadCase'],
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
          lengthMm: { type: 'number', description: 'Bearing support span in mm; currently also used as modeled shaft length' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          bendingLoadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit support and transverse load arrangement' },
          criterion: { type: 'string', enum: ['Von Mises', 'Tresca'], description: 'Yield failure criterion' },
        },
        required: ['torqueNm', 'radialForceN', 'lengthMm', 'diameterMm', 'bendingLoadCase', 'criterion'],
      },
    },
  },
  // 8. calculate_factor_of_safety
  {
    type: 'function' as const,
    function: {
      name: 'calculate_factor_of_safety',
      description: 'Calculates numerical FoS and margin from supplied values. The result is provisional and cannot approve a complete design.',
      parameters: {
        type: 'object',
        properties: {
          equivalentStressMPa: { type: 'number', description: 'Equivalent stress in MPa' },
          yieldStrengthMPa: { type: 'number', description: 'Verified material yield strength in MPa' },
          targetSafetyFactor: { type: 'number', description: 'Explicit required design factor of safety; do not assume a value' },
        },
        required: ['equivalentStressMPa', 'yieldStrengthMPa', 'targetSafetyFactor'],
      },
    },
  },
  // 9. calculate_deflection
  {
    type: 'function' as const,
    function: {
      name: 'calculate_deflection',
      description: 'Calculates flexural deflection and support slope for the explicit simply-supported midspan point-load model. The numeric limit comparison is provisional, not design approval.',
      parameters: {
        type: 'object',
        properties: {
          radialForceN: { type: 'number', description: 'Radial load in N' },
          lengthMm: { type: 'number', description: 'Bearing support span in mm; currently also used as modeled shaft length' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm' },
          elasticModulusGPa: { type: 'number', description: 'Verified selected material elastic modulus in GPa' },
          deflectionLimitRatio: { type: 'number', description: 'Explicit deflection acceptance ratio L/R' },
          loadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit simply-supported span with one point load at midspan' },
        },
        required: ['radialForceN', 'lengthMm', 'diameterMm', 'elasticModulusGPa', 'deflectionLimitRatio', 'loadCase'],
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
          lengthMm: { type: 'number', description: 'Modeled shaft length in mm; currently also used as bearing support span' },
          torqueNm: { type: 'number', description: 'Torque in N·m' },
          radialForceN: { type: 'number', description: 'Radial force in N' },
          rpm: { type: 'number', description: 'Speed in RPM' },
          materialId: { type: 'string', description: 'Material ID' },
          safetyFactor: { type: 'number', description: 'Target safety factor' },
          temperature: { type: 'number', description: 'Operating temperature in Celsius' },
          bendingLoadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit support and transverse load model' },
          criterion: { type: 'string', enum: ['Von Mises', 'Tresca'], description: 'Explicit yield criterion' },
          deflectionLimitRatio: { type: 'number', description: 'Explicit deflection acceptance ratio' },
        },
      },
    },
  },
  // 11. search_materials
  {
    type: 'function' as const,
    function: {
      name: 'search_materials',
      description: 'Searches catalog materials database by keyword, alloy category, or minimum yield strength.',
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
      description: 'Retrieves recorded metallurgical properties (Sy, Su, E, density, Poisson ratio, thermal expansion) from database.',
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
      description: 'Assigns a catalog engineering material alloy to the active shaft design project.',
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
          length: { type: 'number', description: 'Modeled shaft length in mm; currently also used as bearing support span' },
          torque: { type: 'number', description: 'Applied torque in N·m' },
          force: { type: 'number', description: 'Radial force in N' },
          rpm: { type: 'number', description: 'Rotational speed in RPM' },
          safetyFactor: { type: 'number', description: 'Explicit target factor of safety' },
          temperature: { type: 'number', description: 'Explicit operating temperature in °C' },
          bendingLoadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit support and transverse load model' },
          criterion: { type: 'string', enum: ['Von Mises', 'Tresca'], description: 'Explicit yield criterion' },
          deflectionLimitRatio: { type: 'number', description: 'Explicit allowable deflection ratio L/R' },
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
          length: { type: 'number', description: 'Modeled shaft length in mm; currently also used as bearing support span' },
          torque: { type: 'number', description: 'Torque in N·m' },
          force: { type: 'number', description: 'Radial force in N' },
          rpm: { type: 'number', description: 'RPM' },
          safetyFactor: { type: 'number', description: 'Target factor of safety' },
          temperature: { type: 'number', description: 'Operating temperature in °C' },
          bendingLoadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit support and transverse load model' },
          criterion: { type: 'string', enum: ['Von Mises', 'Tresca'], description: 'Explicit yield criterion' },
          deflectionLimitRatio: { type: 'number', description: 'Explicit allowable deflection ratio L/R' },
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
          lengthMm: { type: 'number', description: 'Modeled shaft length in mm; currently also used as bearing support span' },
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
          lengthMm: { type: 'number', description: 'Modeled shaft length in mm; currently also used as bearing support span' },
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
          position: { type: 'string', enum: ['left', 'mid', 'right'], description: 'Explicit location along the shaft span' },
        },
        required: ['sectionType', 'diameterMm', 'lengthMm', 'position'],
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
      description: 'Checks parametric model dimension-chain closure and keyway span fit. It does not verify ISO 2768 tolerance conformance or an independent CAD artifact.',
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
      description: 'Assigns catalog material from materials database to the current project.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Target project ID' },
          materialId: { type: 'string', description: 'Catalog material ID (e.g. aisi-4140, aisi-1045, 6061-t6)' },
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
      description: 'Returns complete recorded mechanical, physical, and thermal properties for a material.',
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
      description: 'Compares multiple catalog materials side-by-side with property deltas and strength-to-weight ratios.',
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
      description: 'Selects and assigns a catalog material to the current design project.',
      parameters: {
        type: 'object',
        properties: {
          materialId: { type: 'string', description: 'Catalog material ID' },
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
      description: 'Generates a visual-only parametric shaft preview from the recorded envelope. Generated journals, shoulders and keyways are not verified engineering dimensions; volume and mass are envelope estimates.',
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
      description: 'Updates recorded envelope dimensions used by the visual-only CAD preview. It does not modify or validate a solid CAD mesh.',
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
      description: 'Returns visual-only preview geometry and generated feature defaults. It does not provide verified solid volume or mass properties.',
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
      description: 'Stores a JSON geometry and tessellation preview specification. It does not generate or validate a solid mesh.',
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
      name: 'get_model_dimensions',
      description: 'Returns input-derived envelope bounds. It does not inspect or measure a generated CAD mesh.',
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
      description: 'Returns the saved JSON preview-spec status. Mesh generation and mesh validation are not performed by this workflow.',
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
          yieldStrengthMPa: { type: 'number', description: 'Verified material yield strength Sy in MPa' },
          targetSafetyFactor: { type: 'number', description: 'Explicit required target factor of safety; never assume a value' },
          torqueNm: { type: 'number', description: 'Torque in N·m; requires diameterMm and cannot be combined with direct shearStressMPa' },
          radialForceN: { type: 'number', description: 'Radial force in N; requires lengthMm, diameterMm and loadCase' },
          diameterMm: { type: 'number', description: 'Shaft diameter in mm when deriving stress from loads' },
          lengthMm: { type: 'number', description: 'Bearing support span in mm when deriving bending stress' },
          loadCase: { type: 'string', enum: ['simply_supported_midspan_point'], description: 'Explicit supported beam/load model required for force/span bending stress' },
        },
        required: ['yieldStrengthMPa', 'targetSafetyFactor'],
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
      name: 'validate_design_results',
      description: 'Validates only a saved, current deterministic shaft analysis run. Result values are read from the immutable run snapshot; caller-supplied stresses and deflections are ignored.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string', description: 'Project ID that owns the analysis run' },
          analysisRunId: { type: 'string', description: 'Immutable analysis run ID returned by run_complete_shaft_analysis' },
        },
        required: ['analysisRunId'],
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
      description: 'Retrieves saved generated reports and current verification summary for the project.',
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
    const ensureFiniteCalculation = (toolName: string, values: Record<string, unknown>): void => {
      const nonFinite = Object.entries(values)
        .filter(([, value]) => typeof value === 'number' && !Number.isFinite(value))
        .map(([key]) => key);
      if (nonFinite.length > 0) {
        throw new Error(`${toolName} produced non-finite result values: ${nonFinite.join(', ')}. The result is unavailable and must not be used.`);
      }
    };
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

      const hasForce = parsed.radialForceN !== undefined;
      const hasSpan = parsed.lengthMm !== undefined;
      const hasDirectMoment = parsed.bendingMomentNm !== undefined;
      if (hasForce !== hasSpan) {
        return JSON.stringify({ success: false, error: 'Provide both radialForceN and lengthMm, or provide a verified bendingMomentNm.' }, null, 2);
      }
      if ((hasForce && hasSpan) || hasDirectMoment) {
        const activeProj = context?.projectId ? getProjectById(context.projectId) : null;
        const projMat = activeProj?.parameters?.materialId
          ? resolveEngineeringMaterial(activeProj.parameters.materialId)
          : null;
        const yieldStrength = parsed.yieldStrengthMPa ?? projMat?.yieldStrength;
        const elasticModulusGPa = parsed.elasticModulusGPa ?? projMat?.elasticModulus;
        const usingProjectMaterial = parsed.yieldStrengthMPa === undefined;
        const materialIsTraceable = !!projMat && projMat.verificationStatus === 'verified' &&
          !!(projMat.sourceCitation?.trim() || projMat.source?.sourceName?.trim());

        if (usingProjectMaterial && !materialIsTraceable) {
          return JSON.stringify({
            success: false,
            error: 'The selected project material must be verified and have a traceable source citation before its properties can be used for shaft sizing.',
          }, null, 2);
        }
        if (typeof yieldStrength !== 'number' || !Number.isFinite(yieldStrength) || yieldStrength <= 0) {
          return JSON.stringify({
            success: false,
            error: 'A verified positive yieldStrengthMPa or a selected project material with valid yield strength is required for combined shaft sizing.',
          }, null, 2);
        }

        if (parsed.deflectionLimitRatio !== undefined && parsed.elasticModulusGPa === undefined && !materialIsTraceable) {
          return JSON.stringify({
            success: false,
            error: 'Deflection sizing requires elasticModulusGPa from a verified project material or an explicitly supplied, traceable material record. No modulus was assumed.',
          }, null, 2);
        }
        const targetFoS = parsed.safetyFactor;
        const sizingResult = solveMinimumShaftDiameterCombined({
          torqueNm: parsed.torqueNm,
          radialForceN: parsed.radialForceN,
          lengthMm: parsed.lengthMm,
          bendingMomentNm: parsed.bendingMomentNm,
          bendingLoadCase: parsed.bendingLoadCase,
          yieldStrengthMPa: yieldStrength,
          targetSafetyFactor: targetFoS,
          criterion: parsed.criterion as YieldCriterion,
          elasticModulusGPa: parsed.deflectionLimitRatio !== undefined ? elasticModulusGPa : undefined,
          deflectionLimitRatio: parsed.deflectionLimitRatio,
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
          criterion: parsed.criterion,
          sizingMethod: `Bounded Bisection Sizing under Combined Loading (${parsed.criterion})`,
          calculationStatus: 'CALCULATED',
          overallStatus: 'REVIEW_REQUIRED',
          materialPropertyBasis: usingProjectMaterial ? 'verified project material record' : 'caller-supplied yield strength; provenance not independently verified',
          notEvaluatedChecks: [
            ...sizingResult.notEvaluatedChecks,
            'Fatigue life and cumulative damage.',
            'Stress concentrations at shoulders, keyways, grooves and fillets.',
            'Critical speed, resonance and rotor dynamic response.',
            'Bearing reactions, gear mesh forces, shaft self-weight and transient load combinations.',
            'Manufacturing tolerances, surface finish, heat treatment and inspection acceptance.',
          ],
          assumptions: sizingResult.assumptions,
          action: {
            type: 'proposed_dimension_change',
            parameter: 'diameter',
            proposedValue: roundedDia,
            unit: 'mm',
          },
        }, null, 2);
      }

      if (parsed.radialForceN !== undefined || parsed.lengthMm !== undefined || parsed.bendingMomentNm !== undefined) {
        return JSON.stringify({ success: false, error: 'Combined shaft sizing requires verified yield strength. Torsion-only sizing requires allowableShearStressMPa or yieldStrengthMPa.' }, null, 2);
      }
      if (parsed.allowableShearStressMPa === undefined && parsed.yieldStrengthMPa === undefined) {
        return JSON.stringify({ success: false, error: 'Provide a verified allowableShearStressMPa or yieldStrengthMPa for torsion-only sizing.' }, null, 2);
      }
      const result = calculateRequiredTorsionDiameter(
        parsed.torqueNm,
        'N·m',
        parsed.allowableShearStressMPa,
        parsed.yieldStrengthMPa,
        parsed.safetyFactor
      );

      return JSON.stringify({
        ...result,
        calculationStatus: 'CALCULATED',
        overallStatus: 'REVIEW_REQUIRED',
        materialPropertyBasis: parsed.yieldStrengthMPa !== undefined
          ? 'caller-supplied yield strength; provenance not independently verified'
          : 'caller-supplied allowable shear stress; provenance not independently verified',
        notEvaluatedChecks: [
          'Combined bending and torsion under the actual support arrangement.',
          'Deflection and stiffness under the actual span and material modulus.',
          'Fatigue life, stress concentrations, critical speed and resonance.',
          'Bearing reactions, gear mesh forces, manufacturing tolerances and inspection acceptance.',
        ],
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
      ensureFiniteCalculation(name, { omegaRadPerSec, powerWatts, powerKw, powerHp });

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
      ensureFiniteCalculation(name, { J, Zp, shearStressMPa });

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
      ensureFiniteCalculation(name, { MmaxNm, I, Z, bendingStressMPa });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        radialForceN: F,
        lengthMm: L,
        diameterMm: d,
        loadCase: parsed.loadCase,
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
      ensureFiniteCalculation(name, { MmaxNm, sigmaB, tau, principal1, principal2, vonMises, tresca, maxShear });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        diameterMm: d,
        torqueNm: parsed.torqueNm,
        radialForceN: parsed.radialForceN,
        lengthMm: L,
        bendingLoadCase: parsed.bendingLoadCase,
        bendingMomentNm: Math.round(MmaxNm * 100) / 100,
        bendingStressMPa: Math.round(sigmaB * 100) / 100,
        shearStressMPa: Math.round(tau * 100) / 100,
        principalStress1MPa: Math.round(principal1 * 100) / 100,
        principalStress2MPa: Math.round(principal2 * 100) / 100,
        vonMisesStressMPa: Math.round(vonMises * 100) / 100,
        trescaStressMPa: Math.round(tresca * 100) / 100,
        maxShearStressMPa: Math.round(maxShear * 100) / 100,
        equivalentStressMPa: Math.round((parsed.criterion === 'Tresca' ? tresca : vonMises) * 100) / 100,
        criterion: parsed.criterion,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: calculate_factor_of_safety
    // ------------------------------------------------------------------------
    if (name === 'calculate_factor_of_safety') {
      const parsed = calculateFactorOfSafetySchema.parse(args);
      const fos = parsed.yieldStrengthMPa / parsed.equivalentStressMPa;
      const target = parsed.targetSafetyFactor;
      const marginPct = ((parsed.yieldStrengthMPa - parsed.equivalentStressMPa) / parsed.equivalentStressMPa) * 100;
      const numericalStatus = fos >= target ? 'pass' : fos >= 1.0 ? 'warning' : 'fail';
      ensureFiniteCalculation(name, { fos, marginPct });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        equivalentStressMPa: parsed.equivalentStressMPa,
        yieldStrengthMPa: parsed.yieldStrengthMPa,
        factorOfSafety: Math.round(fos * 100) / 100,
        targetSafetyFactor: target,
        marginPercent: Math.round(marginPct * 10) / 10,
        numericalStatus,
        status: 'REVIEW_REQUIRED',
        overallStatus: 'REVIEW_REQUIRED',
        statusMessage: 'Numerical FoS calculated from supplied values. This helper does not verify material provenance, load traceability or the complete shaft design, so it cannot approve the design.',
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
      const E = parsed.elasticModulusGPa * 1000;
      const I = (Math.PI * Math.pow(d, 4)) / 64;

      const deltaMm = (F * Math.pow(L, 3)) / (48 * E * I);
      const thetaRad = (F * Math.pow(L, 2)) / (16 * E * I);
      const allowRatio = parsed.deflectionLimitRatio;
      const maxAllowableMm = L / allowRatio;
      const compliant = deltaMm <= maxAllowableMm;
      ensureFiniteCalculation(name, { E, I, deltaMm, thetaRad, maxAllowableMm });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        centerlineDeflectionMm: Math.round(deltaMm * 1000) / 1000,
        loadCase: parsed.loadCase,
        radialForceN: F,
        lengthMm: L,
        diameterMm: d,
        elasticModulusGPa: parsed.elasticModulusGPa,
        supportSlopeRad: Math.round(thetaRad * 10000) / 10000,
        maxAllowableDeflectionMm: Math.round(maxAllowableMm * 1000) / 1000,
        deflectionLimitRatio: allowRatio,
        isWithinSuppliedLimit: compliant,
        numericalLimitCheck: compliant ? 'WITHIN_SUPPLIED_LIMIT' : 'EXCEEDS_SUPPLIED_LIMIT',
        isCompliant: null,
        status: 'REVIEW_REQUIRED',
        overallStatus: 'REVIEW_REQUIRED',
        statusMessage: 'Deflection was calculated using supplied values. Material modulus provenance, project input traceability and full shaft compliance were not verified by this helper.',
        formula: 'delta = F * L^3 / (48 * E * I), theta = F * L^2 / (16 * E * I)',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: validate_design
    // ------------------------------------------------------------------------
    if (name === 'validate_design') {
      const parsed = validateDesignSchema.parse(args);
      const targetProjectId = parsed.projectId || context?.projectId;
      const targetProj = targetProjectId ? getProjectById(targetProjectId) : null;

      if (!targetProj) {
        return JSON.stringify({ success: false, tool: name, error: 'An explicit projectId or active project context is required. The most recent project is never selected implicitly.' }, null, 2);
      }

      const saved = targetProj.parameters || {};
      const inputConflicts = [
        ['diameterMm', 'diameter'], ['lengthMm', 'length'], ['torqueNm', 'torque'],
        ['radialForceN', 'force'], ['rpm', 'rpm'], ['safetyFactor', 'safetyFactor'],
        ['materialId', 'materialId'], ['temperature', 'temperature'],
        ['bendingLoadCase', 'bendingLoadCase'], ['criterion', 'criterion'],
        ['deflectionLimitRatio', 'deflectionLimitRatio'],
      ].filter(([toolKey, projectKey]) => {
        const supplied = (parsed as any)[toolKey];
        const recorded = saved[projectKey];
        if (supplied === undefined) return false;
        if (typeof supplied === 'number' && typeof recorded === 'number') {
          return Math.abs(supplied - recorded) > Math.max(1e-9, Math.abs(recorded) * 1e-9);
        }
        return supplied !== recorded;
      }).map(([toolKey, projectKey]) => `${toolKey} conflicts with saved project input ${projectKey}`);
      if (inputConflicts.length > 0) {
        return JSON.stringify({ success: false, tool: name, error: `Design verification blocked. ${inputConflicts.join('; ')}. Update and save the project first.` }, null, 2);
      }

      let resolved;
      try {
        resolved = resolveShaftAnalysisInputs(saved);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return JSON.stringify({ success: false, tool: name, error: detail }, null, 2);
      }
      const { inputs, material: mat } = resolved;
      const params: DesignParameters = {
        materialId: mat.id,
        diameter: inputs.diameterMm,
        length: inputs.lengthMm,
        torque: inputs.torqueNm,
        force: inputs.radialForceN,
        rpm: inputs.rpm,
        safetyFactor: inputs.targetSafetyFactor,
        temperature: inputs.operatingTempC,
        bendingLoadCase: inputs.bendingLoadCase,
        criterion: inputs.criterion,
        deflectionLimitRatio: inputs.deflectionLimitRatio,
      };
      const analysisRes = calculateFullShaftAnalysis(inputs);
      ensureFiniteCalculation(name, {
        equivalentStressMPa: analysisRes.combinedStress.result.equivalentStressMPa,
        factorOfSafety: analysisRes.combinedStress.result.factorOfSafety,
        bendingStressMPa: analysisRes.bending.result.bendingStressMPa,
        deflectionMm: analysisRes.deflection.result.maxDeflectionMm,
      });
      const report = runDesignVerification(params, mat, {
        vonMisesStress: analysisRes.combinedStress.result.equivalentStressMPa,
        yieldStrength: mat.yieldStrength,
        factorOfSafety: analysisRes.combinedStress.result.factorOfSafety,
        maxDeflection: analysisRes.deflection.result.maxDeflectionMm,
        torqueCapacity: analysisRes.torsion.result.polarSectionModulusMm3,
        shearStress: analysisRes.torsion.result.shearStressMPa,
        bendingStress: analysisRes.bending.result.bendingStressMPa,
        status: analysisRes.overallStatus,
        statusMessage: analysisRes.summary,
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
      const targetProjectId = context?.projectId;
      const project = targetProjectId ? getProjectById(targetProjectId) : null;
      if (targetProjectId && !project) {
        return JSON.stringify({
          success: false,
          error: 'The selected project was not found. No transient or substitute project data will be used.',
        }, null, 2);
      }
      const recordedParameters = project?.parameters || (!targetProjectId ? context?.parameters : undefined);
      if (!recordedParameters) {
        return JSON.stringify({
          success: false,
          error: 'Full shaft analysis requires complete engineering inputs from a saved project or an explicit one-run parameter context. No model-supplied values are treated as recorded inputs.',
        }, null, 2);
      }

      const { inputs: recordedInputs } = resolveShaftAnalysisInputs(recordedParameters);
      const suppliedToRecorded: Array<[string, unknown, unknown, string]> = [
        ['torqueNm', parsed.torqueNm, recordedInputs.torqueNm, 'torque'],
        ['radialForceN', parsed.radialForceN, recordedInputs.radialForceN, 'force'],
        ['diameterMm', parsed.diameterMm, recordedInputs.diameterMm, 'diameter'],
        ['lengthMm', parsed.lengthMm, recordedInputs.lengthMm, 'length'],
        ['rpm', parsed.rpm, recordedInputs.rpm, 'rpm'],
        ['yieldStrengthMPa', parsed.yieldStrengthMPa, recordedInputs.yieldStrengthMPa, 'selected material yield strength'],
        ['tensileStrengthMPa', parsed.tensileStrengthMPa, recordedInputs.tensileStrengthMPa, 'selected material tensile strength'],
        ['elasticModulusGPa', parsed.elasticModulusGPa, recordedInputs.elasticModulusGPa, 'selected material elastic modulus'],
        ['targetSafetyFactor', parsed.targetSafetyFactor, recordedInputs.targetSafetyFactor, 'safetyFactor'],
        ['operatingTempC', parsed.operatingTempC, recordedInputs.operatingTempC, 'temperature'],
        ['bendingLoadCase', parsed.bendingLoadCase, recordedInputs.bendingLoadCase, 'bendingLoadCase'],
        ['criterion', parsed.criterion, recordedInputs.criterion, 'criterion'],
        ['deflectionLimitRatio', parsed.deflectionLimitRatio, recordedInputs.deflectionLimitRatio, 'deflectionLimitRatio'],
      ];
      const conflicts = suppliedToRecorded.filter(([_, supplied, recorded]) => {
        if (typeof supplied === 'number' && typeof recorded === 'number') {
          return Math.abs(supplied - recorded) > Math.max(1e-9, Math.abs(recorded) * 1e-9);
        }
        return supplied !== recorded;
      }).map(([toolKey, _supplied, _recorded, projectKey]) =>
        `${toolKey} does not match saved project input ${projectKey}`
      );
      if (conflicts.length > 0) {
        return JSON.stringify({
          success: false,
          error: `Full shaft analysis blocked. ${conflicts.join('; ')}. Update and save project inputs before recalculation.`,
        }, null, 2);
      }

      const analysis = calculateFullShaftAnalysis(recordedInputs);
      ensureFiniteCalculation(name, {
        equivalentStressMPa: analysis.combinedStress.result.equivalentStressMPa,
        factorOfSafety: analysis.combinedStress.result.factorOfSafety,
        torsionalStressMPa: analysis.torsion.result.shearStressMPa,
        bendingStressMPa: analysis.bending.result.bendingStressMPa,
        bendingMomentNm: analysis.bending.result.bendingMomentNm,
        maxDeflectionMm: analysis.deflection.result.maxDeflectionMm,
        powerKW: analysis.power.result.powerKW,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        solverStatus: analysis.overallStatus,
        overallStatus: 'REVIEW_REQUIRED',
        designReleaseStatus: 'REVIEW_REQUIRED',
        scopeLimitations: ['Static shaft stress and deflection only; fatigue, stress concentrations, critical speed, bearings, manufacturing tolerances and inspection release are not covered.'],
        equivalentStressMPa: Math.round(analysis.combinedStress.result.equivalentStressMPa * 10) / 10,
        actualFactorOfSafety: Math.round(analysis.combinedStress.result.factorOfSafety * 100) / 100,
        safetyFactor: Math.round(analysis.combinedStress.result.factorOfSafety * 100) / 100,
        requiredFactorOfSafety: parsed.targetSafetyFactor,
        torsionalStressMPa: Math.round(analysis.torsion.result.shearStressMPa * 10) / 10,
        bendingStressMPa: Math.round(analysis.bending.result.bendingStressMPa * 10) / 10,
        bendingMomentNm: Math.round(analysis.bending.result.bendingMomentNm * 10) / 10,
        flexuralDeflectionMm: Math.round(analysis.deflection.result.maxDeflectionMm * 1000) / 1000,
        maxDeflectionMm: Math.round(analysis.deflection.result.maxDeflectionMm * 1000) / 1000,
        failureCriterion: parsed.criterion,
        projectId: project?.id || null,
        persistenceStatus: project ? 'saved_project_context' : 'not_saved_transient',
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: search_materials
    // ------------------------------------------------------------------------
    if (name === 'search_materials') {
      const parsed = searchMaterialsSchema.parse(args);
      let matches = materials;

      if (parsed.query) {
        const q = parsed.query.toLowerCase();
        matches = matches.filter((m) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q) || m.category.toLowerCase().includes(q));
      }
      if (parsed.category) {
        matches = matches.filter((m) => m.category.toLowerCase() === parsed.category!.toLowerCase());
      }
      if (parsed.minYieldStrengthMPa) {
        matches = matches.filter((m) => m.yieldStrength >= parsed.minYieldStrengthMPa!);
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        matchCount: matches.length,
        materials: matches.map((m) => ({
          id: m.id,
          name: m.name,
          category: m.category,
          yieldStrengthMPa: m.yieldStrength,
          tensileStrengthMPa: m.tensileStrength,
          elasticModulusGPa: m.elasticModulus,
          densityKgM3: m.density,
          verificationStatus: m.verificationStatus,
          sourceCitation: m.sourceCitation,
          sourceName: m.source?.sourceName,
          maxOperatingTempC: m.maxOperatingTempC,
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
          error: `Material "${parsed.materialId}" not found in catalog engineering database. Available materials: ${materials.map((m) => m.id).join(', ')}`,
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

      const targetId = parsed.projectId || context?.projectId;
      if (!targetId) {
        return JSON.stringify({ success: false, error: 'Select an explicit project or active project context before changing its material.' });
      }
      const verifiedMaterial = resolveEngineeringMaterial(parsed.materialId);
      if (!verifiedMaterial || verifiedMaterial.verificationStatus !== 'verified' ||
          !(verifiedMaterial.sourceCitation?.trim() || verifiedMaterial.source?.sourceName?.trim())) {
        return JSON.stringify({ success: false, error: 'Material selection blocked: choose a verified catalog material with a traceable source citation.' });
      }
      updateProject(targetId, { parameters: { materialId: verifiedMaterial.id } }, context?.userId);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        selectedMaterial: verifiedMaterial,
        action: {
          type: 'proposed_material_change',
          permission: 'REVERSIBLE',
          materialId: match.id,
          materialName: verifiedMaterial.name,
          yieldStrengthMPa: verifiedMaterial.yieldStrength,
          rationale: `Selected verified catalog grade ${verifiedMaterial.name} (Sy = ${verifiedMaterial.yieldStrength} MPa; source: ${verifiedMaterial.sourceCitation || verifiedMaterial.source?.sourceName})`,
        },
        message: `Verified material ${verifiedMaterial.name} selected for the active project.`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: create_project
    // ------------------------------------------------------------------------
    if (name === 'create_project') {
      const parsed = createProjectSchema.parse(args);
      const similar = findSimilarProjectsByName(parsed.name, {
        workspaceIds: context?.workspaceIds,
        userId: context?.userId,
      });
      const exactExisting = similar.find(
        (p) => p.name.trim().toLowerCase() === parsed.name.trim().toLowerCase()
      );
      if (exactExisting && parsed.reuseExisting) {
        return JSON.stringify({
          success: true,
          alreadyExists: true,
          tool: name,
          permission: meta.permission,
          projectId: exactExisting.id,
          project: exactExisting,
          action: {
            type: 'project_opened',
            projectId: exactExisting.id,
            project: exactExisting,
          },
          message: `Existing project "${exactExisting.name}" (${exactExisting.id}) found and opened.`,
        }, null, 2);
      }

      const projId = `proj-${Date.now()}`;
      // A project may be created as an empty draft. Persist only values the user supplied.
      const defaultParams = {
        ...(parsed.materialId !== undefined ? { materialId: parsed.materialId } : {}),
        ...(parsed.diameter !== undefined ? { diameter: parsed.diameter } : {}),
        ...(parsed.length !== undefined ? { length: parsed.length } : {}),
        ...(parsed.torque !== undefined ? { torque: parsed.torque } : {}),
        ...(parsed.force !== undefined ? { force: parsed.force } : {}),
        ...(parsed.rpm !== undefined ? { rpm: parsed.rpm } : {}),
        ...(parsed.safetyFactor !== undefined ? { safetyFactor: parsed.safetyFactor } : {}),
        ...(parsed.temperature !== undefined ? { temperature: parsed.temperature } : {}),
        ...(parsed.bendingLoadCase !== undefined ? { bendingLoadCase: parsed.bendingLoadCase } : {}),
        ...(parsed.criterion !== undefined ? { criterion: parsed.criterion } : {}),
        ...(parsed.deflectionLimitRatio !== undefined ? { deflectionLimitRatio: parsed.deflectionLimitRatio } : {}),
      };

      const newProj = createProject({
        id: projId,
        name: parsed.name,
        description: parsed.description || 'Parametric Mechanical Engineering System',
        type: parsed.type || parsed.engineeringCategory || 'Shaft Design',
        engineeringCategory: parsed.engineeringCategory || parsed.type || 'Shaft Design',
        tags: parsed.tags || [],
        idempotencyKey: parsed.idempotencyKey,
        parameters: defaultParams,
        ownerId: context?.userId,
        workspaceId: context?.workspaceId,
      });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: newProj.id,
        project: newProj,
        similarProjectsFound: similar.map((s) => ({ id: s.id, name: s.name, status: s.status })),
        action: {
          type: 'project_created',
          projectId: newProj.id,
          project: newProj,
        },
        message: `Project "${newProj.name}" created with ID ${newProj.id} (Status: ${newProj.status}).`,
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
        return JSON.stringify({ success: false, error: 'An explicit projectId, unique project name, or authenticated active project context is required.' });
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
      let targetId = parsed.projectId || context?.projectId;
      if (!targetId) {
        return JSON.stringify({ success: false, error: 'An explicit projectId or authenticated active project context is required before updating project inputs.' });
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
        'bendingLoadCase',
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
      const targetId = parsed.projectId || context?.projectId;
      if (!targetId) {
        return JSON.stringify({ success: false, error: 'An explicit projectId or authenticated active project context is required before saving a design version.' });
      }

      const proj = getProjectById(targetId);
      if (!proj) return JSON.stringify({ success: false, error: `Project ${targetId} not found.` });

      const { inputs: analysisInputs, material: mat } = resolveShaftAnalysisInputs(proj.parameters || {});
      const analysis = calculateFullShaftAnalysis(analysisInputs);

      const verRecord = createDesignVersion({
        projectId: targetId,
        label: parsed.label,
        notes: parsed.notes || 'Automated design snapshot by Engineering Copilot',
        parameters: proj.parameters,
        materialId: mat.id,
        materialName: mat.name,
        factorOfSafety: analysis.combinedStress.result.factorOfSafety,
        status: analysis.overallStatus === 'pass' ? 'pass' : 'fail',
        calculationSummary: `⌀${proj.parameters.diameter}mm, FoS=${analysis.combinedStress.result.factorOfSafety.toFixed(2)}x (${analysis.overallStatus.toUpperCase()})`,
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
      const d = parsed.diameterMm;
      const L = parsed.lengthMm;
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
        const projectId = parsed.projectId || context?.projectId;
        const p = projectId ? getProjectById(projectId) : null;
        if (p) {
          d = d ?? p.parameters.diameter;
          L = L ?? p.parameters.length;
        }
      }
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 ||
          typeof L !== 'number' || !Number.isFinite(L) || L <= 0) {
        return JSON.stringify({ success: false, tool: name, error: 'Shaft geometry requires explicit positive diameterMm and lengthMm, either as arguments or saved project parameters.' }, null, 2);
      }

      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      if (Math.abs(geom.mainDia - d) > 1e-9 || Math.abs(geom.totalLength - L) > 1e-9) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_OUT_OF_SUPPORTED_RANGE', error: 'The parametric geometry generator would clamp the requested dimensions; no substitute dimensions were returned.' });
      }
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
      const targetProjectId = parsed.projectId || context?.projectId;
      const targetProj = targetProjectId ? getProjectById(targetProjectId) : null;
      if (!targetProj) {
        return JSON.stringify({
          success: false,
          tool: name,
          error: 'No active project found in database to add shaft section.',
        }, null, 2);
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
      const targetProjectId = parsed.projectId || context?.projectId;
      const targetProj = targetProjectId ? getProjectById(targetProjectId) : null;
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
      const d = parsed.diameterMm;
      const L = parsed.lengthMm;
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 || typeof L !== 'number' || !Number.isFinite(L) || L <= 0) {
        return JSON.stringify({ success: false, tool: name, error: 'Positive diameterMm and lengthMm are required. No sample geometry was used.' });
      }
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
      const projectId = parsed.projectId || context?.projectId;
      const targetProj = projectId ? getProjectById(projectId) : null;
      const params = {
        diameter: targetProj?.parameters.diameter,
        length: targetProj?.parameters.length,
      };
      if (!targetProj || typeof params.diameter !== 'number' || params.diameter <= 0 ||
          typeof params.length !== 'number' || params.length <= 0) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'A project with recorded positive shaft diameter and length is required before drawing generation.' });
      }

      const geom = computeShaftGeometryModel(params as any);
      if (Math.abs(geom.mainDia - params.diameter) > 1e-9 || Math.abs(geom.totalLength - params.length) > 1e-9) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_OUT_OF_SUPPORTED_RANGE', error: 'The parametric drawing generator would clamp the saved shaft dimensions. Correct the project dimensions before generating a drawing.' });
      }
      const projection = parsed.projection || 'first-angle';
      const projectionExplicit = parsed.projection !== undefined;
      const layout = computeDrawingLayout(params as any, parsed.sheetSize || 'A3', parsed.orientation || 'landscape', projection);
      const dimensions = generateDrawingDimensions(layout, params as any);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        status: 'REVIEW_REQUIRED',
        sheetSize: layout.sheet.widthMm + 'x' + layout.sheet.heightMm + 'mm',
        scale: layout.scaleLabel,
        projection,
        projectionBasis: projectionExplicit ? 'Explicitly specified in the tool request.' : 'First-angle projection was used as a draft rendering assumption; confirm before release.',
        totalDimensions: dimensions.length,
        scopeLimitations: ['Drawing is generated from the parametric shaft model, not an independently inspected CAD artifact.', 'Tolerances, fits, surface finish and manufacturing release are not verified by this operation.'],
        action: {
          type: 'drawing_generated',
          sheetSize: parsed.sheetSize || 'A3',
          projection,
          status: 'REVIEW_REQUIRED',
        },
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: generate_engineering_report
    // ------------------------------------------------------------------------
    if (name === 'generate_engineering_report') {
      const parsed = generateEngineeringReportSchema.parse(args);
      const targetId = parsed.projectId || context?.projectId;
      const proj = targetId ? getProjectById(targetId) : null;
      if (!proj || !targetId) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'A valid project with complete shaft design inputs is required before report generation.' });
      }
      try {
        resolveShaftAnalysisInputs(proj.parameters || {});
      } catch (error: any) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: error?.message || 'Complete shaft inputs are required before report generation.' });
      }
      const docBundle = reportService.generateAndSaveReportDocuments(targetId, {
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
        message: `Engineering design calculation report compiled and PDF generated for ${docBundle.reportData.projectName}.`,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: export_pdf_report
    // ------------------------------------------------------------------------
    if (name === 'export_pdf_report') {
      const parsed = exportPdfReportSchema.parse(args);
      const targetId = parsed.projectId || context?.projectId;
      if (!targetId) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'An explicit projectId or authenticated active project context is required before PDF export.' });
      }
      const targetProject = getProjectById(targetId);
      if (!targetProject) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'The selected project could not be loaded.' });
      }
      try {
        resolveShaftAnalysisInputs(targetProject.parameters || {});
      } catch (error: any) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: error?.message || 'Complete verified shaft inputs are required before PDF export.' });
      }
      const docBundle = reportService.generateAndSaveReportDocuments(targetId, {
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
      const targetId = parsed.projectId || context?.projectId;
      if (!targetId) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'An explicit projectId or authenticated active project context is required before preparing a print document.' });
      }
      const targetProject = getProjectById(targetId);
      if (!targetProject) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'The selected project could not be loaded.' });
      }
      try {
        resolveShaftAnalysisInputs(targetProject.parameters || {});
      } catch (error: any) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: error?.message || 'Complete verified shaft inputs are required before printing.' });
      }
      const docBundle = reportService.generateAndSaveReportDocuments(targetId, {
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
        return JSON.stringify({ success: false, tool: name, error: 'A project with recorded shaft design inputs is required for verification.' }, null, 2);
      }
      const params = proj.parameters || {};
      const { inputs: analysisInputs, material: mat } = resolveShaftAnalysisInputs(params);
      const analysis = calculateFullShaftAnalysis(analysisInputs);
      const verificationAnalysis = toVerificationAnalysisResult(
        analysis,
        mat.yieldStrength,
        analysisInputs.diameterMm,
        analysisInputs.targetSafetyFactor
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
      const targetId = parsed.projectId || context?.projectId;
      const proj = targetId ? getProjectById(targetId) : null;
      const params = {
        diameter: proj?.parameters.diameter,
        length: proj?.parameters.length,
      };
      if (!proj || typeof params.diameter !== 'number' || !Number.isFinite(params.diameter) || params.diameter <= 0 ||
          typeof params.length !== 'number' || !Number.isFinite(params.length) || params.length <= 0) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'Recorded positive shaft diameter and length are required for drawing validation.' });
      }
      const geom = computeShaftGeometryModel(params as any);
      if (Math.abs(geom.mainDia - params.diameter!) > 1e-9 || Math.abs(geom.totalLength - params.length!) > 1e-9) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_OUT_OF_SUPPORTED_RANGE', error: 'The geometry generator would clamp the recorded dimensions; no drawing conformance result is available.' });
      }
      const layout = computeDrawingLayout(params as any, 'A3', 'landscape', 'first-angle');
      const dimensions = generateDrawingDimensions(layout, params as any);

      const reconstructedLen = geom.mainLength + 2 * geom.journalLength;
      const closureDelta = Math.abs(reconstructedLen - geom.totalLength);
      const isClosureValid = closureDelta < 0.05;
      const isKeywayValid = geom.keywayLength < geom.mainLength;

      const issues: string[] = [];
      if (!isClosureValid) issues.push(`Parametric dimension-chain closure error: delta = ${closureDelta.toFixed(3)} mm`);
      if (!isKeywayValid) issues.push(`Parametric keyway exceeds main span: ${geom.keywayLength} mm > ${geom.mainLength} mm`);

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: targetId,
        modelGeometryStatus: isClosureValid && isKeywayValid ? 'PASS' : 'FAIL',
        isClosureValid,
        isKeywayValid,
        closureDeltaMm: closureDelta,
        totalGeneratedDimensions: dimensions.length,
        requestedToleranceClass: parsed.toleranceClass ?? null,
        toleranceStatus: 'NOT_CHECKED',
        drawingArtifactStatus: 'NOT_CHECKED',
        overallStatus: isClosureValid && isKeywayValid ? 'REVIEW_REQUIRED' : 'FAIL',
        status: isClosureValid && isKeywayValid ? 'REVIEW_REQUIRED' : 'Failed',
        scopeLimitations: ['Only the generated parametric dimension chain and keyway span relationship were checked.', 'No independent CAD artifact, released drawing, tolerance measurements, fits or surface-finish evidence was supplied.'],
        issues,
      }, null, 2);
    }

    // ------------------------------------------------------------------------
    // TOOL: export_drawing
    // ------------------------------------------------------------------------
    if (name === 'export_drawing') {
      const parsed = exportDrawingSchema.parse(args);
      const targetId = parsed.projectId || context?.projectId;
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
      const targetId = parsed.projectId || context?.projectId;
      if (!targetId) {
        return JSON.stringify({ success: false, error: 'An explicit projectId or authenticated active project context is required to retrieve revision history.' });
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

      const evaluateConfig = (cfg: typeof parsed.designA) => {
        const mat = cfg.materialId ? resolveEngineeringMaterial(cfg.materialId) : null;
        if (cfg.materialId && !mat) {
          throw new Error(`Unknown materialId '${cfg.materialId}' in design comparison.`);
        }
        const yieldStrengthMPa = cfg.yieldStrengthMPa ?? mat?.yieldStrength;
        const tensileStrengthMPa = cfg.tensileStrengthMPa ?? mat?.tensileStrength;
        const elasticModulusGPa = cfg.elasticModulusGPa ?? mat?.elasticModulus;
        const densityKgM3 = cfg.densityKgM3 ?? mat?.density;
        if (typeof yieldStrengthMPa !== 'number' || !Number.isFinite(yieldStrengthMPa) || yieldStrengthMPa <= 0 ||
            typeof tensileStrengthMPa !== 'number' || !Number.isFinite(tensileStrengthMPa) || tensileStrengthMPa <= 0 ||
            typeof elasticModulusGPa !== 'number' || !Number.isFinite(elasticModulusGPa) || elasticModulusGPa <= 0 ||
            typeof densityKgM3 !== 'number' || !Number.isFinite(densityKgM3) || densityKgM3 <= 0) {
          throw new Error(`Design '${cfg.name}' requires a catalog material or explicit valid yield strength, tensile strength, elastic modulus and density.`);
        }

        const analysis = calculateFullShaftAnalysis({
          torqueNm: cfg.torqueNm,
          radialForceN: cfg.radialForceN,
          bendingLoadCase: cfg.bendingLoadCase,
          diameterMm: cfg.diameterMm,
          lengthMm: cfg.lengthMm,
          rpm: cfg.rpm,
          yieldStrengthMPa,
          tensileStrengthMPa,
          elasticModulusGPa,
          targetSafetyFactor: cfg.targetSafetyFactor,
          operatingTempC: cfg.operatingTempC,
          criterion: cfg.criterion,
          deflectionLimitRatio: cfg.deflectionLimitRatio,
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
          solverStatus: analysis.overallStatus,
          overallStatus: 'REVIEW_REQUIRED',
          designReleaseStatus: 'REVIEW_REQUIRED',
          materialPropertyBasis: 'caller-supplied material properties; source provenance not independently verified',
        };
      };

      const evalA = evaluateConfig(parsed.designA);
      const evalB = evaluateConfig(parsed.designB);
      const fosDelta = Math.round((evalB.factorOfSafety - evalA.factorOfSafety) * 100) / 100;
      const stressDelta = Math.round((evalB.equivalentStressMPa - evalA.equivalentStressMPa) * 100) / 100;
      const massDelta = Math.round((evalB.massKg - evalA.massKg) * 1000) / 1000;
      const deflectionDelta = Math.round((evalB.maxDeflectionMm - evalA.maxDeflectionMm) * 10000) / 10000;

      let recommendedDesign = evalA.name;
      if (evalB.solverStatus === 'pass' && evalA.solverStatus !== 'pass') {
        recommendedDesign = evalB.name;
      } else if (evalB.solverStatus === evalA.solverStatus) {
        recommendedDesign = evalB.massKg < evalA.massKg ? evalB.name : evalB.factorOfSafety > evalA.factorOfSafety ? evalB.name : evalA.name;
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        designA: evalA,
        designB: evalB,
        overallStatus: 'REVIEW_REQUIRED',
        recommendationStatus: 'PROVISIONAL_REQUIRES_ENGINEERING_REVIEW',
        scopeLimitations: ['The comparison uses supplied material properties and simplified static shaft models.', 'Fatigue, stress concentrations, critical speed, bearing reactions, manufacturing tolerances and inspection acceptance are not evaluated.'],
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
      // Never infer a target project from recency. Only an explicit tool argument
      // or authenticated active-project context may select engineering state.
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
      const requiredKeys = [
        'diameter', 'length', 'torque', 'force', 'rpm', 'materialId',
        'safetyFactor', 'temperature', 'bendingLoadCase', 'criterion', 'deflectionLimitRatio',
      ];
      const filledCount = requiredKeys.filter((key) => params[key] !== undefined && params[key] !== null).length;
      const completionPercentage = Math.round((filledCount / requiredKeys.length) * 100);
      let fos: number | null = null;
      let targetFoS: number | null = null;
      let validationState = 'INPUT_INCOMPLETE';
      let inputIssue: string | undefined;
      try {
        const { inputs } = resolveShaftAnalysisInputs(params);
        const analysis = calculateFullShaftAnalysis(inputs);
        fos = analysis.safetyFactor.result.factorOfSafety;
        targetFoS = inputs.targetSafetyFactor;
        validationState = analysis.overallStatus === 'pass' ? 'STATIC_SOLVER_PASS_REVIEW_REQUIRED' : analysis.overallStatus.toUpperCase();
      } catch (error: any) {
        inputIssue = error?.message || 'Required engineering inputs are missing or invalid.';
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: p.id,
        projectName: p.name,
        status: p.status,
        validationState,
        designReleaseStatus: 'REVIEW_REQUIRED',
        completionPercentage,
        factorOfSafety: fos,
        targetSafetyFactor: targetFoS,
        inputIssue,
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
      let analysis;
      try {
        const { inputs } = resolveShaftAnalysisInputs(params);
        analysis = calculateFullShaftAnalysis(inputs);
      } catch (error: any) {
        return JSON.stringify({
          success: false,
          tool: name,
          status: 'INPUT_INCOMPLETE',
          error: error?.message || 'Required engineering inputs are missing or invalid.',
        }, null, 2);
      }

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
        staticFoSCheck: {
          status: analysis.safetyFactor.result.factorOfSafety >= analysis.safetyFactor.result.targetFactorOfSafety ? 'PASS' : 'FAIL',
          achievedFactorOfSafety: analysis.safetyFactor.result.factorOfSafety,
          requiredFactorOfSafety: analysis.safetyFactor.result.targetFactorOfSafety,
        },
        governingConstraint: analysis.governingConstraint || 'combined_stress',
        solverStatus: analysis.overallStatus,
        overallStatus: 'REVIEW_REQUIRED',
        designReleaseStatus: 'REVIEW_REQUIRED',
        scopeLimitations: ['This result is a static solver output, not a design release.', 'Fatigue, stress concentrations, critical speed, bearings, drawing tolerances, manufacturing process and inspection acceptance remain to be verified.'],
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
        return JSON.stringify({ error: `Material '${parsed.materialId}' not found in catalog engineering database.` });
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
        inputs: p?.parameters || {},
        inputRecordFound: Boolean(p),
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
          errors.push(`Material '${parsed.materialId}' is not found in materials catalog.`);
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
      const q = parsed.materialId.toLowerCase().trim();
      const mat = materials.find((m) => m.id.toLowerCase() === q || m.name.toLowerCase().includes(q) || (m.designation && m.designation.toLowerCase().includes(q)));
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
          designation: mat.designation,
          condition: mat.condition,
          specification: mat.specification,
          yieldStrengthMPa: mat.yieldStrength,
          tensileStrengthMPa: mat.tensileStrength,
          densityKgM3: mat.density,
          elasticModulusGPa: mat.elasticModulus,
          shearModulusGPa: mat.shearModulus,
          poissonsRatio: mat.poissonsRatio,
          hardnessHB: mat.hardnessHB,
          maxOperatingTempC: mat.maxOperatingTempC,
          machinabilityPercent: mat.machinabilityPercent,
          description: mat.description,
        },
      }, null, 2);
    }

    if (name === 'compare_materials') {
      const parsed = compareMaterialsSchema.parse(args);
      const found = parsed.materialIds.map((id) => {
        const q = id.toLowerCase().trim();
        return materials.find((m) => m.id.toLowerCase() === q || m.name.toLowerCase().includes(q));
      }).filter(Boolean) as typeof materials;

      const base = found[0];
      const comparison = found.map((m) => ({
        id: m.id,
        name: m.name,
        yieldStrengthMPa: m.yieldStrength,
        deltaYieldStrengthMPa: base ? m.yieldStrength - base.yieldStrength : 0,
        densityKgM3: m.density,
        elasticModulusGPa: m.elasticModulus,
        strengthToWeightRatio: Math.round((m.yieldStrength / (m.density / 1000)) * 10) / 10,
      }));

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        count: found.length,
        comparison,
      }, null, 2);
    }

    if (name === 'select_material') {
      const parsed = selectMaterialSchema.parse(args);
      const q = parsed.materialId.toLowerCase().trim();
      const mat = materials.find((m) => m.id.toLowerCase() === q || m.name.toLowerCase().includes(q) || (m.designation && m.designation.toLowerCase().includes(q)));
      if (!mat) {
        return JSON.stringify({ error: `Material '${parsed.materialId}' not found in materials catalog.` });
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
      const d = parsed.diameterMm ?? p?.parameters?.diameter;
      const L = parsed.lengthMm ?? p?.parameters?.length;
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 ||
          typeof L !== 'number' || !Number.isFinite(L) || L <= 0) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'Positive shaft diameter and length are required for geometry regeneration.' });
      }
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      if (Math.abs(geom.totalLength - L) > 1e-9 || Math.abs(geom.mainDia - d) > 1e-9) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_OUT_OF_PREVIEW_RANGE', error: 'The visual CAD preview would clamp the recorded diameter or length. No geometry preview was generated.' });
      }
      const plainCylinderVolumeMm3 = Math.PI * Math.pow(d / 2, 2) * L;
      const material = p?.parameters?.materialId
        ? resolveEngineeringMaterial(p.parameters.materialId)
        : null;
      const plainCylinderMassEstimateKg = material && Number.isFinite(material.density) && material.density > 0
        ? Math.round((plainCylinderVolumeMm3 * 1e-9 * material.density) * 1000) / 1000
        : null;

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
        previewGenerated: true,
        geometryPurpose: 'VISUAL_PREVIEW_ONLY',
        dimensions: {
          outerDiameterMm: d,
          totalLengthMm: L,
          previewJournalDiameterMm: geom.journalDia,
          previewJournalLengthMm: geom.journalLength,
          previewFeaturesAreEngineeringInputs: false,
        },
        plainCylinderVolumeMm3,
        plainCylinderMassEstimateKg,
        meshStatus: 'NOT_GENERATED',
        notEvaluatedChecks: ['Manufacturing dimensions and tolerances', 'Keyway/shoulder stress concentrations', 'Actual solid volume and mass', 'Mesh validity and CAD export inspection'],
        action: {
          type: 'geometry_updated',
          parameters: { diameter: d, length: L },
        },
      }, null, 2);
    }

    if (name === 'update_shaft_geometry') {
      const parsed = updateShaftGeometrySchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const d = parsed.diameterMm ?? p?.parameters?.diameter;
      const L = parsed.lengthMm ?? p?.parameters?.length;
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 ||
          typeof L !== 'number' || !Number.isFinite(L) || L <= 0) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'Positive shaft diameter and length are required to read model geometry.' });
      }
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      if (Math.abs(geom.totalLength - L) > 1e-9 || Math.abs(geom.mainDia - d) > 1e-9) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_OUT_OF_PREVIEW_RANGE', error: 'The visual CAD preview would clamp the recorded diameter or length. No geometry update was applied.' });
      }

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
        geometryPurpose: 'VISUAL_PREVIEW_ONLY',
        dimensions: {
          outerDiameterMm: d,
          totalLengthMm: L,
          previewJournalDiameterMm: geom.journalDia,
          previewFeaturesAreEngineeringInputs: false,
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
      const d = parsed.diameterMm ?? p?.parameters?.diameter;
      const L = parsed.lengthMm ?? p?.parameters?.length;
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 ||
          typeof L !== 'number' || !Number.isFinite(L) || L <= 0) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'Positive shaft diameter and length are required to retrieve model geometry.' });
      }
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      if (Math.abs(geom.totalLength - L) > 1e-9 || Math.abs(geom.mainDia - d) > 1e-9) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_OUT_OF_PREVIEW_RANGE', error: 'The visual CAD preview would clamp the recorded diameter or length. No geometry data was returned.' });
      }
      const plainCylinderVolumeMm3 = Math.PI * Math.pow(d / 2, 2) * L;
      const material = p?.parameters?.materialId
        ? resolveEngineeringMaterial(p.parameters.materialId)
        : null;
      const plainCylinderMassEstimateKg = material && Number.isFinite(material.density) && material.density > 0
        ? Math.round((plainCylinderVolumeMm3 * 1e-9 * material.density) * 1000) / 1000
        : null;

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
        geometryPurpose: 'VISUAL_PREVIEW_ONLY',
        plainCylinderVolumeMm3,
        plainCylinderMassEstimateKg,
        notEvaluatedChecks: ['Manufacturing dimensions and tolerances', 'Keyway/shoulder stress concentrations', 'Actual solid volume and mass', 'Mesh validity and CAD export inspection'],
      }, null, 2);
    }

    if (name === 'regenerate_model') {
      const parsed = regenerateModelSchema.parse(args);
      const p = resolveTargetProject(parsed.projectId);
      const d = parsed.diameterMm ?? p?.parameters?.diameter;
      const L = parsed.lengthMm ?? p?.parameters?.length;
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 ||
          typeof L !== 'number' || !Number.isFinite(L) || L <= 0) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'Positive shaft diameter and length are required before model regeneration.' });
      }
      const geom = computeShaftGeometryModel({ diameter: d, length: L } as any);
      if (Math.abs(geom.totalLength - L) > 1e-9 || Math.abs(geom.mainDia - d) > 1e-9) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_OUT_OF_PREVIEW_RANGE', error: 'The visual CAD preview would clamp the recorded diameter or length. No geometry artifact was saved.' });
      }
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
        status: 'PREVIEW_SPEC_GENERATED',
        geometryPurpose: 'VISUAL_PREVIEW_ONLY',
        persistenceStatus: p ? 'JSON_GEOMETRY_SPEC_SAVED' : 'NOT_SAVED_NO_PROJECT',
        meshStatus: 'NOT_GENERATED',
        meshValidationStatus: 'NOT_PERFORMED',
        tessellationSpecification: tessellationParams,
        notEvaluatedChecks: ['Solid mesh generation', 'Mesh topology and watertightness', 'Collision and interference checks', 'CAD kernel validation', 'STEP/IGES export validation'],
        regeneratedAt: nowIso,
        dimensions: {
          diameterMm: d,
          lengthMm: L,
          previewJournalDiaMm: geom.journalDia,
          previewFeaturesAreEngineeringInputs: false,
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
      const d = parsed.diameterMm ?? p?.parameters?.diameter;
      const L = parsed.lengthMm ?? p?.parameters?.length;
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0 ||
          typeof L !== 'number' || !Number.isFinite(L) || L <= 0) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'Positive shaft diameter and length are required to retrieve model dimensions.' });
      }

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        dimensions: {
          totalLengthMm: L,
          outerDiameterMm: d,
          measurementBasis: 'INPUT_ENVELOPE_CALCULATION',
          artifactInspected: false,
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
          geometryEnvelopeValid: false,
          meshStatus: 'NOT_GENERATED',
          meshValidationPerformed: false,
          hasPendingChanges: false,
        }, null, 2);
      }

      const cadModels = componentService.getCadModels(p.id);
      const latestModel = cadModels[0] || null;
      const d = Number(p.parameters?.diameter ?? 0);
      const L = Number(p.parameters?.length ?? 0);
      const geometryEnvelopeValid = Number.isFinite(d) && d > 0 && Number.isFinite(L) && L > 0;
      const hasPendingChanges = !latestModel || new Date(p.lastModified).getTime() > new Date(latestModel.updatedAt).getTime();

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        projectId: p.id,
        previewSpecId: latestModel?.id || null,
        checksum: latestModel?.checksum || null,
        status: latestModel ? (hasPendingChanges ? 'PREVIEW_SPEC_OUTDATED' : 'PREVIEW_SPEC_SAVED') : 'PREVIEW_SPEC_NOT_SAVED',
        geometryPurpose: 'VISUAL_PREVIEW_ONLY',
        geometryEnvelopeValid,
        meshStatus: 'NOT_GENERATED',
        meshValidationPerformed: false,
        hasPendingChanges,
        lastPreviewSpecSavedAt: latestModel?.updatedAt || null,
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
      ensureFiniteCalculation(name, { omega, powerW, powerKw, powerHp });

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
      const E_Pa = parsed.elasticModulusGPa * 1e9;
      const d_m = parsed.diameterMm / 1000;
      const L_m = parsed.lengthMm / 1000;
      const I_m4 = (Math.PI * Math.pow(d_m, 4)) / 64;
      const deltaMax_m = (parsed.radialForceN * Math.pow(L_m, 3)) / (48 * E_Pa * I_m4);
      const deltaMax_mm = deltaMax_m * 1000;
      const slopeRad = (parsed.radialForceN * Math.pow(L_m, 2)) / (16 * E_Pa * I_m4);
      const limitRatio = parsed.deflectionLimitRatio;
      const allowableDeflection_mm = parsed.lengthMm / limitRatio;
      const compliant = deltaMax_mm <= allowableDeflection_mm;
      ensureFiniteCalculation(name, { E_Pa, d_m, L_m, I_m4, deltaMax_m, deltaMax_mm, slopeRad, allowableDeflection_mm });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        radialForceN: parsed.radialForceN,
        lengthMm: parsed.lengthMm,
        diameterMm: parsed.diameterMm,
        elasticModulusGPa: parsed.elasticModulusGPa,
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
      const hasDirectBending = parsed.normalStressMPa !== undefined;
      const hasDerivedBending = parsed.radialForceN !== undefined || parsed.lengthMm !== undefined;
      const hasDirectShear = parsed.shearStressMPa !== undefined;
      const hasDerivedShear = parsed.torqueNm !== undefined;

      if (hasDirectBending && hasDerivedBending) {
        return JSON.stringify({ success: false, tool: name, error: 'Choose either a directly verified normalStressMPa or radialForceN + lengthMm + diameterMm + loadCase. Do not provide both bending definitions.' });
      }
      if (hasDirectShear && hasDerivedShear) {
        return JSON.stringify({ success: false, tool: name, error: 'Choose either a directly verified shearStressMPa or torqueNm + diameterMm. Do not provide both torsion definitions.' });
      }

      let sigmaB = parsed.normalStressMPa ?? 0;
      let tau = parsed.shearStressMPa ?? 0;

      if (hasDerivedShear) {
        if (parsed.diameterMm === undefined || !Number.isFinite(parsed.torqueNm) ||
            !Number.isFinite(parsed.diameterMm) || parsed.diameterMm <= 0) {
          return JSON.stringify({ success: false, tool: name, error: 'Deriving torsional shear stress requires a finite nonnegative torque and a positive shaft diameter.' });
        }
        tau = (16 * parsed.torqueNm! * 1000) / (Math.PI * Math.pow(parsed.diameterMm, 3));
      }

      if (hasDerivedBending) {
        if (parsed.radialForceN === undefined || parsed.lengthMm === undefined ||
            parsed.diameterMm === undefined || !Number.isFinite(parsed.radialForceN) ||
            !Number.isFinite(parsed.lengthMm) || !Number.isFinite(parsed.diameterMm) ||
            parsed.radialForceN < 0 || parsed.lengthMm <= 0 || parsed.diameterMm <= 0) {
          return JSON.stringify({ success: false, tool: name, error: 'Deriving bending stress requires finite nonnegative radial force, positive bearing span, and positive shaft diameter.' });
        }
        if (parsed.loadCase !== 'simply_supported_midspan_point') {
          return JSON.stringify({ success: false, tool: name, error: 'An explicit supported load case is required before deriving bending moment from force and span.' });
        }
        const M = (parsed.radialForceN * (parsed.lengthMm / 1000)) / 4;
        sigmaB = (32 * M * 1000) / (Math.PI * Math.pow(parsed.diameterMm, 3));
      }

      if (!Number.isFinite(sigmaB) || !Number.isFinite(tau) || sigmaB < 0 || tau < 0 ||
          (sigmaB === 0 && tau === 0)) {
        return JSON.stringify({ success: false, tool: name, status: 'INPUT_INCOMPLETE', error: 'At least one finite, nonzero verified bending or torsional stress is required. No infinite factor of safety is reported for a zero-load case.' });
      }

      const vonMises = Math.sqrt(Math.pow(sigmaB, 2) + 3 * Math.pow(tau, 2));
      const tresca = Math.sqrt(Math.pow(sigmaB, 2) + 4 * Math.pow(tau, 2));
      const Sy = parsed.yieldStrengthMPa;
      const fosVm = Sy / vonMises;
      const fosTr = Sy / tresca;
      const governingFoS = Math.min(fosVm, fosTr);
      ensureFiniteCalculation(name, { vonMises, tresca, fosVm, fosTr, governingFoS });

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        normalStressMPa: Math.round(sigmaB * 100) / 100,
        shearStressMPa: Math.round(tau * 100) / 100,
        yieldStrengthMPa: Sy,
        vonMisesStressMPa: Math.round(vonMises * 100) / 100,
        trescaStressMPa: Math.round(tresca * 100) / 100,
        vonMisesFoS: Math.round(fosVm * 100) / 100,
        trescaFoS: Math.round(fosTr * 100) / 100,
        governingCriterion: 'Tresca (Maximum Shear Stress Theory - Conservative)',
        governingFoS: Math.round(governingFoS * 100) / 100,
        targetSafetyFactor: parsed.targetSafetyFactor,
        status: governingFoS >= parsed.targetSafetyFactor ? 'PASS' : 'FAIL',
      }, null, 2);
    }

    if (name === 'run_complete_shaft_analysis') {
      const parsed = runCompleteShaftAnalysisSchema.parse(args);
      if (context?.projectId && parsed.projectId && parsed.projectId !== context.projectId) {
        return JSON.stringify({ success: false, error: 'Complete shaft analysis blocked: requested projectId does not match the authenticated active project context.' }, null, 2);
      }
      const p = resolveTargetProject(parsed.projectId);
      if (!p) {
        return JSON.stringify({
          success: false,
          error: 'Complete shaft analysis requires an explicitly selected, saved project. Create or select a project and save all engineering inputs before analysis.',
        }, null, 2);
      }
      const params = p.parameters || {};
      const { inputs: analysisInputs, material: mat } = resolveShaftAnalysisInputs(params);
      const suppliedToRecorded: Array<[string, unknown, unknown, string]> = [
        ['torqueNm', parsed.torqueNm, analysisInputs.torqueNm, 'torque'],
        ['radialForceN', parsed.radialForceN, analysisInputs.radialForceN, 'force'],
        ['diameterMm', parsed.diameterMm, analysisInputs.diameterMm, 'diameter'],
        ['lengthMm', parsed.lengthMm, analysisInputs.lengthMm, 'length'],
        ['rpm', parsed.rpm, analysisInputs.rpm, 'rpm'],
        ['materialId', parsed.materialId, mat.id, 'materialId'],
        ['targetSafetyFactor', parsed.targetSafetyFactor, analysisInputs.targetSafetyFactor, 'safetyFactor'],
        ['operatingTempC', parsed.operatingTempC, analysisInputs.operatingTempC, 'temperature'],
        ['bendingLoadCase', parsed.bendingLoadCase, analysisInputs.bendingLoadCase, 'bendingLoadCase'],
        ['criterion', parsed.criterion, analysisInputs.criterion, 'criterion'],
        ['deflectionLimitRatio', parsed.deflectionLimitRatio, analysisInputs.deflectionLimitRatio, 'deflectionLimitRatio'],
      ];
      const conflicts = suppliedToRecorded.filter(([_, supplied, recorded]) => {
        if (typeof supplied === 'number' && typeof recorded === 'number') {
          return Math.abs(supplied - recorded) > Math.max(1e-9, Math.abs(recorded) * 1e-9);
        }
        return supplied !== recorded;
      }).map(([toolKey, _supplied, _recorded, projectKey]) =>
        `${toolKey} does not match saved project input ${projectKey}`
      );
      if (conflicts.length > 0) {
        return JSON.stringify({
          success: false,
          error: `Complete shaft analysis blocked. ${conflicts.join('; ')}. Update and save project inputs before recalculation.`,
        }, null, 2);
      }
      const analysis = calculateFullShaftAnalysis(analysisInputs);
      ensureFiniteCalculation(name, {
        equivalentStressMPa: analysis.combinedStress.result.equivalentStressMPa,
        factorOfSafety: analysis.combinedStress.result.factorOfSafety,
        bendingStressMPa: analysis.bending.result.bendingStressMPa,
        maxDeflectionMm: analysis.deflection.result.maxDeflectionMm,
        powerKW: analysis.power.result.powerKW,
      });

      let savedRunId: string | null = null;
      let persistenceError: string | null = null;
      if (p) {
        try {
          const comps = componentService.getComponentsByProject(p.id);
          const activeComp = comps.find((component) => component.componentType === 'shaft') || comps[0];
          const saved = analysisService.executeAndSaveAnalysis({
            projectId: p.id,
            componentId: activeComp?.id || null,
            componentRevision: activeComp?.activeRevision || 'Rev A',
            analysisType: 'shaft_structural',
            calculationMethod: `Deterministic Solid Mechanics (${parsed.criterion})`,
            source: 'copilot_tool',
            parameters: p.parameters,
            requestedBy: context?.userId || 'copilot-agent',
          });
          savedRunId = saved.id;
        } catch (error: any) {
          persistenceError = error?.message || 'Analysis result could not be persisted.';
        }
      }

      return JSON.stringify({
        success: !persistenceError,
        tool: name,
        id: savedRunId,
        analysisRunId: savedRunId,
        persistenceStatus: p ? (savedRunId ? 'saved' : 'not_saved') : 'not_saved_no_project',
        persistenceError,
        permission: meta.permission,
        solverStatus: analysis.overallStatus,
        status: 'REVIEW_REQUIRED',
        overallStatus: 'REVIEW_REQUIRED',
        designReleaseStatus: 'REVIEW_REQUIRED',
        summary: analysis.summary,
        material: { id: mat.id, name: mat.name, verificationStatus: mat.verificationStatus, sourceCitation: mat.sourceCitation },
        torsionalShearMPa: analysis.torsion.result.shearStressMPa,
        bendingStressMPa: analysis.bending.result.bendingStressMPa,
        bendingMomentNm: analysis.bending.result.bendingMomentNm,
        equivalentStressMPa: analysis.combinedStress.result.equivalentStressMPa,
        maxDeflectionMm: analysis.deflection.result.maxDeflectionMm,
        allowableDeflectionMm: analysis.deflection.result.allowableDeflectionMm,
        transmittedPowerKw: analysis.power.result.powerKW,
        safetyFactor: analysis.safetyFactor.result.factorOfSafety,
        staticFoSCheck: {
          status: analysis.safetyFactor.result.factorOfSafety >= analysis.safetyFactor.result.targetFactorOfSafety ? 'PASS' : 'FAIL',
          achievedFactorOfSafety: analysis.safetyFactor.result.factorOfSafety,
          requiredFactorOfSafety: analysis.safetyFactor.result.targetFactorOfSafety,
        },
        scopeLimitations: ['Fatigue, stress concentrations, critical speed, bearing life, manufacturing tolerances, drawing conformance and inspection acceptance are not verified by this solver run.'],
        governingConstraint: analysis.governingConstraint || 'combined_stress',
        action: {
          type: 'analysis_completed',
          analysisResult: analysis,
        },
      }, null, 2);
    }

    if (name === 'validate_design_results') {
      const parsed = validateDesignResultsSchema.parse(args);
      const unavailable = (message: string, missingInputs: string[] = []) => JSON.stringify({
        success: false,
        tool: name,
        permission: meta.permission,
        status: 'UNAVAILABLE',
        overallStatus: 'UNAVAILABLE',
        missingInputs,
        message,
      }, null, 2);

      if (!parsed.analysisRunId) {
        return unavailable(
          'A saved analysisRunId from run_complete_shaft_analysis is required. Caller-supplied stress, FoS, deflection and solver-status values are not accepted.',
          ['analysisRunId from the deterministic shaft solver']
        );
      }

      const run = analysisService.getAnalysisRunById(parsed.analysisRunId);
      if (!run) {
        return unavailable('The requested analysis run was not found. Run the deterministic shaft solver and validate its returned analysisRunId.', ['existing analysisRunId']);
      }

      const targetProjectId = parsed.projectId || run.projectId;
      const p = resolveTargetProject(targetProjectId);
      if (!p || p.id !== run.projectId) {
        return unavailable('The analysis run does not belong to the explicitly selected project or active project context.', ['matching projectId and analysisRunId']);
      }
      if (run.analysisType !== 'shaft_structural') {
        return unavailable('Only a persisted shaft_structural analysis run can be validated by this tool.', ['shaft_structural analysis run']);
      }
      if (run.status === 'running' || run.status === 'error' || !run.completedAt) {
        return unavailable('The saved analysis run did not complete successfully. Rerun the deterministic shaft solver before validation.', ['completed deterministic analysis run']);
      }

      const inputs = run.inputsSnapshot || {};
      const results = run.resultsSnapshot || {};
      const materialSnapshot = run.materialSnapshot || {};
      const currentMaterial = p.parameters?.materialId
        ? resolveEngineeringMaterial(p.parameters.materialId)
        : null;
      const sourceCitation = materialSnapshot.sourceCitation || materialSnapshot.source?.sourceName || '';
      const currentSourceCitation = currentMaterial?.sourceCitation || currentMaterial?.source?.sourceName || '';
      const savedSourceUrl = materialSnapshot.source?.referenceUrl || null;
      const currentSourceUrl = currentMaterial?.source?.referenceUrl || null;
      const savedCondition = materialSnapshot.condition || null;
      const currentCondition = currentMaterial?.condition || currentMaterial?.heatTreatmentConditions || null;
      const sameMaterialValue = (saved: unknown, current: unknown) =>
        typeof saved === 'number' && Number.isFinite(saved) &&
        typeof current === 'number' && Number.isFinite(current) &&
        Math.abs(saved - current) <= Math.max(0.01, Math.abs(saved) * 0.001);
      const materialIsTraceable =
        materialSnapshot.verificationStatus === 'verified' &&
        typeof sourceCitation === 'string' && sourceCitation.trim().length > 0 &&
        !!currentMaterial && currentMaterial.verificationStatus === 'verified' &&
        !!currentSourceCitation &&
        materialSnapshot.id === currentMaterial.id &&
        inputs.materialId === materialSnapshot.id &&
        sourceCitation === currentSourceCitation &&
        savedSourceUrl === currentSourceUrl &&
        savedCondition === currentCondition &&
        sameMaterialValue(materialSnapshot.yieldStrength, currentMaterial.yieldStrength) &&
        sameMaterialValue(materialSnapshot.tensileStrength, currentMaterial.tensileStrength) &&
        sameMaterialValue(materialSnapshot.elasticModulus, currentMaterial.elasticModulus);

      const changedProjectInputs = [
        'diameter', 'length', 'torque', 'force', 'rpm', 'safetyFactor',
        'temperature', 'materialId', 'bendingLoadCase', 'criterion', 'deflectionLimitRatio',
      ].filter((key) => {
        const saved = inputs[key];
        const current = p.parameters?.[key];
        if (typeof saved === 'number' && typeof current === 'number') return Math.abs(saved - current) > 1e-9;
        return saved !== current;
      });

      const projectVersion = p.currentVersion || p.current_version || null;
      const versionMismatch = !!run.projectVersionId && !!projectVersion && run.projectVersionId !== projectVersion;
      if (run.isOutdated || changedProjectInputs.length > 0 || versionMismatch) {
        return unavailable(
          'This analysis run is stale because project inputs, material selection or project revision changed after the run. Rerun the deterministic solver before validation.',
          ['current analysis run for the active project revision']
        );
      }

      const sigmaEquiv = results.combinedStress?.result?.equivalentStressMPa;
      const maxDeflection = results.deflection?.result?.maxDeflectionMm;
      const storedFoS = results.safetyFactor?.result?.factorOfSafety ??
        results.combinedStress?.result?.factorOfSafety;
      const Sy = materialSnapshot.yieldStrength;
      const L = inputs.length;
      const targetFoS = inputs.safetyFactor;
      const deflectionLimitRatio = inputs.deflectionLimitRatio;
      const operatingTempC = inputs.temperature;
      const solverStatus = run.status;
      const missingInputs: string[] = [];

      if (!materialIsTraceable) missingInputs.push('verified material snapshot with unchanged traceable source citation');
      if (typeof Sy !== 'number' || !Number.isFinite(Sy) || Sy <= 0) missingInputs.push('finite positive yield strength in saved material snapshot');
      if (typeof sigmaEquiv !== 'number' || !Number.isFinite(sigmaEquiv) || sigmaEquiv <= 0) missingInputs.push('finite positive equivalent stress in saved solver results');
      if (typeof maxDeflection !== 'number' || !Number.isFinite(maxDeflection) || maxDeflection < 0) missingInputs.push('finite nonnegative deflection in saved solver results');
      if (typeof storedFoS !== 'number' || !Number.isFinite(storedFoS) || storedFoS <= 0) missingInputs.push('finite positive factor of safety in saved solver results');
      if (typeof L !== 'number' || !Number.isFinite(L) || L <= 0) missingInputs.push('positive shaft span in saved solver inputs');
      if (typeof targetFoS !== 'number' || !Number.isFinite(targetFoS) || targetFoS < 1) missingInputs.push('explicit target factor of safety in saved solver inputs');
      if (typeof deflectionLimitRatio !== 'number' || !Number.isFinite(deflectionLimitRatio) || deflectionLimitRatio <= 0) missingInputs.push('explicit deflection limit ratio in saved solver inputs');
      if (typeof operatingTempC !== 'number' || !Number.isFinite(operatingTempC) || operatingTempC <= -273.15) missingInputs.push('operating temperature in saved solver inputs');
      if (inputs.bendingLoadCase !== 'simply_supported_midspan_point') missingInputs.push('supported beam/load case in saved solver inputs');
      if (inputs.criterion !== 'Von Mises' && inputs.criterion !== 'Tresca') missingInputs.push('yield criterion in saved solver inputs');
      if (solverStatus !== 'pass' && solverStatus !== 'warning' && solverStatus !== 'fail') missingInputs.push('completed deterministic solver status');
      if (typeof currentMaterial?.maxOperatingTempC === 'number' &&
          Number.isFinite(currentMaterial.maxOperatingTempC) &&
          typeof operatingTempC === 'number' && operatingTempC > currentMaterial.maxOperatingTempC) {
        missingInputs.push(`operating temperature at or below catalog limit (${currentMaterial.maxOperatingTempC}°C)`);
      }

      if (missingInputs.length > 0) {
        return unavailable(
          `The saved analysis run is incomplete or no longer traceable: ${missingInputs.join(', ')}.`,
          missingInputs
        );
      }

      const validSy = Sy as number;
      const validSigma = sigmaEquiv as number;
      const validMaxDefl = maxDeflection as number;
      const validL = L as number;
      const validTargetFoS = targetFoS as number;
      const validDeflectionRatio = deflectionLimitRatio as number;
      const calculatedFoS = validSy / validSigma;
      if (!Number.isFinite(calculatedFoS) ||
          Math.abs(storedFoS - calculatedFoS) > Math.max(0.02, calculatedFoS * 0.01)) {
        return unavailable(
          'The saved solver factor of safety does not agree with yield strength divided by the saved equivalent stress. The run cannot be validated.',
          ['internally consistent saved factor of safety and equivalent stress']
        );
      }

      const allowableDeflection = validL / validDeflectionRatio;
      const stressPass = validSigma <= validSy / validTargetFoS;
      const fosPass = calculatedFoS >= validTargetFoS;
      const deflectionPass = validMaxDefl <= allowableDeflection;
      const temperatureAtCatalogBaseline = Math.abs((operatingTempC as number) - 20) <= 1e-6;
      const solverFailed = solverStatus === 'fail';
      const hardFailure = !stressPass || !fosPass || !deflectionPass || solverFailed;
      const staticChecksPass = stressPass && fosPass && deflectionPass;

      return JSON.stringify({
        success: true,
        tool: name,
        permission: meta.permission,
        analysisRunId: run.id,
        projectId: run.projectId,
        projectVersionId: run.projectVersionId,
        overallStatus: hardFailure ? 'FAIL' : 'REVIEW_REQUIRED',
        staticChecksStatus: staticChecksPass ? 'PASS' : 'FAIL',
        checks: {
          stressCompliance: {
            status: stressPass ? 'PASS' : 'FAIL',
            criterion: inputs.criterion,
            equivalentStressMPa: Math.round(validSigma * 100) / 100,
            allowableStressMPa: Math.round((validSy / validTargetFoS) * 100) / 100,
          },
          safetyFactorCompliance: {
            status: fosPass ? 'PASS' : 'FAIL',
            achievedFoS: Math.round(calculatedFoS * 100) / 100,
            requiredFoS: validTargetFoS,
          },
          deflectionCompliance: {
            status: deflectionPass ? 'PASS' : 'FAIL',
            maxDeflectionMm: Math.round(validMaxDefl * 1000) / 1000,
            allowableDeflectionMm: Math.round(allowableDeflection * 1000) / 1000,
          },
          solverStatus: {
            status: solverStatus === 'pass' ? 'PASS' : solverStatus === 'warning' ? 'WARNING' : 'FAIL',
            value: solverStatus,
          },
          temperaturePropertyBasis: {
            status: temperatureAtCatalogBaseline ? 'PASS' : 'WARNING',
            requestedOperatingTemperatureC: operatingTempC,
            catalogPropertyBaselineC: 20,
            temperatureCorrectionApplied: false,
          },
        },
        scopeLimitations: [
          'Fatigue life and cumulative damage were not evaluated by this static check.',
          'Stress concentrations at shoulders, keyways, grooves and fillets require separate assessment.',
          'Critical speed, resonance, bearing life and manufacturing acceptance are outside this check.',
        ],
        remediationAdvice: hardFailure
          ? 'Do not release this design. Resolve the failed structural checks and rerun the deterministic solver.'
          : staticChecksPass && solverStatus === 'pass' && temperatureAtCatalogBaseline
            ? 'The saved static checks pass at the 20°C material property baseline. Overall status remains REVIEW_REQUIRED until fatigue, stress concentrations, critical speed, drawing tolerances and independent engineering review are complete.'
            : 'Overall status remains REVIEW_REQUIRED. Resolve solver warnings or provide temperature-corrected material properties and rerun the analysis.',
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
      const candidateId = explicitId || context?.projectId;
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
