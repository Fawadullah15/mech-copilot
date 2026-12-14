import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getDb, runInTransaction } from '../../db/client.js';
import { createProject, getProjectById } from '../projectService.js';
import { getIdempotencyRecord, recordIdempotencyResult } from '../idempotencyService.js';
import {
  cadGenerationService,
  CadGenerationError,
  deriveGeometrySpecFromAnalysisRun,
  type CadModelRecord,
} from '../cadGenerationService.js';
import { projectHistoryService } from '../projectHistoryService.js';
import { recordAuditEvent } from '../auditService.js';
import { resourceService } from '../resourceService.js';
import { analysisService, UnsupportedEngineeringError } from '../analysisService.js';
import { runShaftDesignCalculation } from '../../../src/engineering/index.js';
import {
  buildShaftDesignInputFromToolArgs,
  catalogMaterialSnapshot,
  compareShaftDesignResults,
  compareShaftDesignRuns,
  runShaftDesignForProject,
} from '../shaftDesignService.js';
import { reportService } from '../reportService.js';
import {
  calculatePowerTorqueRelationship,
  normalizeShaftPowerToW,
  normalizeShaftSpeedToRpm,
  normalizeShaftTorqueToNmm,
  sizeSolidCircularShaft,
  verifySolidCircularShaft,
  validateShaftStaticInputs,
  SHAFT_STATIC_SOLVER_NAME,
  SHAFT_STATIC_SOLVER_VERSION,
  type ShaftStaticInput,
  type ShaftStaticMaterialInput,
} from '../../../src/engineering/shaftStatic/index.js';
import type { ProviderToolDeclaration } from '../providers/types.js';
import { isPostgresEnabled } from '../../db/pgClient.js';
import {
  confirmRequirementDraftPg,
  getCalculationDraftPg,
  getIdempotencyRecordPg,
  getMaterialByIdPg,
  getRequirementDraftByIdPg,
  insertCalculationDraftPg,
  insertRequirementDraftPg,
  markCalculationDraftCommittedPg,
  recordAuditEventPg,
  recordIdempotencyResultPg,
  searchMaterialsPg,
  findReusableRequirementDraftPg,
} from '../pgChatService.js';
import {
  buildMaterialSnapshot,
  getMaterialPricesPg,
  getMaterialPropertiesPg,
  materialIntelligence,
} from '../materialIntelligence.js';
import { buildShaftMaterialSnapshot } from '../../../src/engineering/materials/materialSnapshot.ts';
import { compareMaterials } from '../../../src/engineering/materials/materialComparison.ts';
import { selectShaftMaterials } from '../../../src/engineering/materials/materialSelection.ts';
import { createProjectPg, getMaterialPg, getProjectAnalysesPg, getProjectByIdPg, getProjectMaterialSelectionPg, listMaterialsPg, selectProjectMaterialPg } from '../projectPgService.js';
import {
  executeAndSaveAnalysisPg,
  generateReportPg,
  generateShaftCadModelFromAnalysisPg,
  generateShaftCadModelPg,
  getAnalysisRunByIdPg,
  getCadModelPg,
  getProjectHistoryPg,
  listCadModelsPg,
  startShaftCadModelJobFromAnalysisPg,
} from '../pgCoreService.js';

export interface MvpToolContext {
  projectId: string | null;
  conversationId: string | null;
  userId: string;
  userRole: string;
  workspaceIds: string[];
  userConfirmedReportRequest?: boolean;
  userConfirmedCadRequest?: boolean;
  /** True only when the user's own message clearly asks to assign/select a material. */
  userConfirmedMaterialAssignment?: boolean;
  turnIdempotencyKey?: string;
  /** Deterministic structured requirements state for this conversation. */
  requirementsState?: import('../requirementsEngine.js').StructuredRequirements | null;
}

/**
 * Build the per-field provenance map stored on a requirement draft.
 * A value is USER_PROVIDED only when the conversation requirements state
 * holds the same value from the user's own text; values that arrive only
 * through the model's tool call are labelled ASSUMPTION (unconfirmed),
 * never USER_PROVIDED.
 */
export function buildDraftFieldProvenance(
  args: Record<string, any>,
  requirementsState?: import('../requirementsEngine.js').StructuredRequirements | null
): Record<string, { provenance: string; sourceText?: string; note?: string }> {
  const state = requirementsState?.fields || {};
  const close = (a: unknown, b: unknown) =>
    typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-9) < 1e-6;
  const entry = (
    stateField: string,
    argValue: unknown,
    stateValue: unknown
  ): { provenance: string; sourceText?: string; note?: string } => {
    const sf: any = (state as any)[stateField];
    if (sf && (argValue === undefined || close(argValue, stateValue) || argValue === stateValue)) {
      return { provenance: sf.provenance, sourceText: sf.sourceText };
    }
    return {
      provenance: 'ASSUMPTION',
      note: 'Supplied by the model tool call; not confirmed in the conversation requirements. User confirmation of this draft is required.',
    };
  };
  const matState: any = state.material?.value || {};
  const provenance: Record<string, { provenance: string; sourceText?: string; note?: string }> = {};
  if (args.powerValue !== undefined) provenance.power = entry('power', args.powerUnit === 'W' ? args.powerValue / 1000 : args.powerValue, state.power?.value);
  if (args.rotationalSpeedValue !== undefined) provenance.speed = entry('speed', args.rotationalSpeedValue, state.speed?.value);
  if (args.torqueValue !== undefined) provenance.torque = entry('torque', args.torqueValue, state.torque?.value);
  if (args.bendingMomentValue !== undefined) provenance.bendingMoment = entry('bendingMoment', args.bendingMomentValue, state.bendingMoment?.value);
  if (args.diameterValue !== undefined) provenance.diameter = entry('diameter', args.diameterValue, state.diameter?.value);
  if (args.requiredSafetyFactor !== undefined) provenance.targetSafetyFactor = entry('targetSafetyFactor', args.requiredSafetyFactor, state.targetSafetyFactor?.value);
  if (args.materialId !== undefined || args.explicitYieldStrengthMPa !== undefined) {
    if (state.material && (args.materialId === matState.materialId || close(args.explicitYieldStrengthMPa, matState.yieldStrengthMPa))) {
      provenance.material = {
        provenance: args.explicitYieldStrengthMPa !== undefined ? 'USER_PROVIDED' : 'MATERIAL_DATABASE',
        sourceText: (state.material as any).sourceText,
        note: args.explicitYieldStrengthMPa !== undefined ? undefined : 'Catalog material selected by the user; properties come from the material database.',
      };
    } else {
      provenance.material = {
        provenance: 'ASSUMPTION',
        note: 'Material supplied by the model tool call; not confirmed in the conversation requirements.',
      };
    }
  }
  return provenance;
}

export type MvpToolPermission =
  | 'QUERY'
  | 'DRAFT_MUTATION'
  | 'CONFIRMATION_MUTATION'
  | 'COMMIT_MUTATION'
  | 'REPORT_MUTATION';

export const MVP_TOOL_PERMISSIONS: Record<string, MvpToolPermission> = {
  create_project: 'COMMIT_MUTATION',
  get_project_context: 'QUERY',
  get_material_properties: 'QUERY',
  calculate_power_from_torque_and_speed: 'QUERY',
  validate_shaft_requirements: 'DRAFT_MUTATION',
  size_solid_shaft: 'DRAFT_MUTATION',
  verify_solid_shaft: 'DRAFT_MUTATION',
  run_shaft_design: 'COMMIT_MUTATION',
  save_calculation_result: 'COMMIT_MUTATION',
  generate_cad_model: 'COMMIT_MUTATION',
  generate_engineering_report: 'REPORT_MUTATION',
  list_project_calculations: 'QUERY',
  list_cad_models: 'QUERY',
  get_cad_job_status: 'QUERY',
  generate_cad_from_analysis: 'COMMIT_MUTATION',
  compare_design_revisions: 'QUERY',
  get_project_history: 'QUERY',
  search_materials: 'QUERY',
  get_material_details: 'QUERY',
  compare_materials: 'QUERY',
  select_material_candidates: 'QUERY',
  get_project_material: 'QUERY',
  assign_material_to_project: 'COMMIT_MUTATION',
};

export const MVP_TOOL_NAMES = new Set(Object.keys(MVP_TOOL_PERMISSIONS));

export const mvpShaftToolDeclarations: ProviderToolDeclaration[] = [
  {
    name: 'create_project',
    description:
      'Create one persistent engineering project in SQLite for the authenticated user and bind the active conversation to it. Use ONLY when no project is active or the user explicitly requests creating a brand-new project.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Concise engineering project name (2-120 chars).' },
        description: { type: 'string', description: 'Engineering purpose or operating summary.' },
        componentCategory: { type: 'string', description: 'Component category (e.g. Shaft Design).' },
        initialRequirements: {
          type: 'object',
          description: 'Only engineering values explicitly stated by the user (never invent defaults).',
          properties: {
            torqueNm: { type: 'number' },
            rotationalSpeedRpm: { type: 'number' },
            bendingMomentNm: { type: 'number' },
            diameterMm: { type: 'number' },
            requiredSafetyFactor: { type: 'number' },
            materialId: { type: 'string' },
          },
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_project_context',
    description:
      'Retrieve active engineering project metadata, saved requirements, recent calculation history, and warnings for the current project.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_material_properties',
    description:
      'Retrieve material properties and provenance from materials_catalog by materialId or search query.',
    parameters: {
      type: 'object',
      properties: {
        materialId: { type: 'string', description: 'Exact catalog material ID (e.g. aisi-4140).' },
        query: { type: 'string', description: 'Search keyword for material name, grade, or category.' },
      },
      required: [],
    },
  },
  {
    name: 'validate_shaft_requirements',
    description:
      'Validate structured solid circular shaft requirements before calculation and create a server-issued requirements draft awaiting user confirmation.',
    parameters: {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['size', 'verify', 'size_and_verify'] },
        geometryType: { type: 'string', description: 'Must be solid_circular for MVP.' },
        loadingCondition: { type: 'string', description: 'Must be static for MVP.' },
        shaftFeatures: { type: 'array', items: { type: 'string' } },
        requestedAnalyses: { type: 'array', items: { type: 'string' } },
        torqueValue: { type: 'number' },
        torqueUnit: { type: 'string', enum: ['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft'] },
        bendingMomentValue: { type: 'number' },
        bendingMomentUnit: { type: 'string', enum: ['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft'] },
        diameterValue: { type: 'number' },
        diameterUnit: { type: 'string', enum: ['mm', 'm', 'inch'] },
        rotationalSpeedValue: { type: 'number' },
        rotationalSpeedUnit: { type: 'string', enum: ['RPM', 'rad/s'] },
        powerValue: { type: 'number' },
        powerUnit: { type: 'string', enum: ['W', 'kW', 'hp'] },
        materialId: { type: 'string' },
        explicitYieldStrengthMPa: { type: 'number' },
        explicitMaterialName: { type: 'string' },
        explicitMaterialSource: { type: 'string' },
        requiredSafetyFactor: { type: 'number' },
      },
      required: ['operation'],
    },
  },
  {
    name: 'calculate_power_from_torque_and_speed',
    description: 'Deterministically compute mechanical power P = 2*pi*n*T / 60 from torque and rotational speed.',
    parameters: {
      type: 'object',
      properties: {
        torqueValue: { type: 'number' },
        torqueUnit: { type: 'string', enum: ['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft'] },
        rotationalSpeedValue: { type: 'number' },
        rotationalSpeedUnit: { type: 'string', enum: ['RPM', 'rad/s'] },
      },
      required: ['torqueValue', 'torqueUnit', 'rotationalSpeedValue', 'rotationalSpeedUnit'],
    },
  },
  {
    name: 'size_solid_shaft',
    description:
      'Execute deterministic solid circular shaft sizing using a user-confirmed requirementsDraftId and create a calculation draft.',
    parameters: {
      type: 'object',
      properties: {
        requirementDraftId: { type: 'string', description: 'Server-issued confirmed requirement draft ID.' },
      },
      required: ['requirementDraftId'],
    },
  },
  {
    name: 'verify_solid_shaft',
    description:
      'Execute deterministic solid circular shaft verification using a user-confirmed requirementsDraftId and create a calculation draft.',
    parameters: {
      type: 'object',
      properties: {
        requirementDraftId: { type: 'string', description: 'Server-issued confirmed requirement draft ID.' },
      },
      required: ['requirementDraftId'],
    },
  },
  {
    name: 'run_shaft_design',
    description:
      'Run the deterministic solid circular shaft design engine (shaft-design/1.0.0) for the active project: power/torque operating point with conflict detection, bending/torsional/axial stresses, von Mises or Tresca criterion, factor of safety against target, required/selected/standardized diameters. PASS/FAIL results persist as immutable analysis runs; INCOMPLETE/INVALID results name the missing or invalid inputs and save nothing. Never invent engineering inputs.',
    parameters: {
      type: 'object',
      properties: {
        powerKw: { type: 'number', description: 'Transmitted power in kW' },
        speedRpm: { type: 'number', description: 'Rotational speed in RPM' },
        torqueNm: { type: 'number', description: 'Transmitted torque in N·m' },
        bendingMomentNm: { type: 'number', description: 'Bending moment in N·m' },
        transverseForceN: { type: 'number', description: 'Transverse force in N' },
        spanMm: { type: 'number', description: 'Bearing span in mm' },
        supportModel: { type: 'string', enum: ['simply_supported_central', 'cantilever_end'] },
        axialForceN: { type: 'number', description: 'Axial force in N (positive = tensile)' },
        diameterMm: { type: 'number', description: 'Shaft diameter in mm (omit for sizing-only mode)' },
        lengthMm: { type: 'number', description: 'Shaft length in mm' },
        sections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              diameterMm: { type: 'number' },
              lengthMm: { type: 'number' },
            },
            required: ['diameterMm', 'lengthMm'],
          },
        },
        materialId: { type: 'string', description: 'Catalog material ID' },
        manualYieldStrengthMPa: { type: 'number', description: 'User-supplied yield strength in MPa' },
        manualUltimateTensileStrengthMPa: { type: 'number' },
        manualElasticModulusGPa: { type: 'number' },
        manualMaterialName: { type: 'string' },
        targetSafetyFactor: { type: 'number', description: 'Required factor of safety' },
        criterion: { type: 'string', enum: ['von_mises', 'tresca'] },
      },
      required: [],
    },
  },
  {
    name: 'save_calculation_result',
    description:
      'Persist a server-issued calculationDraftId into the immutable analysis_runs database table (idempotent).',
    parameters: {
      type: 'object',
      properties: {
        calculationDraftId: { type: 'string', description: 'Server-issued calculation draft ID.' },
      },
      required: ['calculationDraftId'],
    },
  },
  {
    name: 'generate_engineering_report',
    description:
      'Generate a genuine PDF and JSON engineering report from an existing persisted analysisRunId.',
    parameters: {
      type: 'object',
      properties: {
        analysisRunId: { type: 'string', description: 'Persisted analysis_runs ID.' },
        format: { type: 'string', enum: ['pdf', 'json', 'both'] },
      },
      required: ['analysisRunId'],
    },
  },
  {
    name: 'generate_cad_model',
    description:
      'Generate a real OpenCASCADE (OCP) B-Rep 3D solid circular shaft CAD model, export STEP and kernel tessellation, and persist an immutable CAD revision in the active project. Requires explicit user-confirmed diameterMm and lengthMm (never invent dimensions).',
    parameters: {
      type: 'object',
      properties: {
        diameterMm: {
          type: 'number',
          description: 'Confirmed solid circular shaft outer diameter in mm (must be explicitly supplied or confirmed by user).',
        },
        lengthMm: {
          type: 'number',
          description: 'Confirmed solid circular shaft axial length in mm (must be explicitly supplied by user).',
        },
        analysisRunId: {
          type: 'string',
          description: 'Optional persisted analysis_runs ID to link this CAD model to; omit if no static analysis has been run.',
        },
        provenance: {
          type: 'string',
          enum: ['USER_PROVIDED', 'ENGINEERING_SELECTED', 'CONFIRMED_ASSUMPTION'],
          description: 'Provenance of the shaft dimensions.',
        },
      },
      required: ['diameterMm', 'lengthMm'],
    },
  },
  {
    name: 'list_project_calculations',
    description:
      'List saved engineering calculation runs for the active project (id, analysis type, status, date, summary, outdated flag), newest first. Use to find analysis run IDs for CAD generation, reports, or revision comparison.',
    parameters: {
      type: 'object',
      properties: {
        analysisType: { type: 'string', description: 'Optional filter, e.g. shaft_design or shaft_static_design.' },
        limit: { type: 'number', description: 'Maximum runs to return (1-50, default 20).' },
      },
      required: [],
    },
  },
  {
    name: 'list_cad_models',
    description:
      'List CAD models and revisions for the active project (id, revision code, generation job status, validation status, source calculation version, date), newest first.',
    parameters: {
      type: 'object',
      properties: {
        includeArchived: { type: 'boolean', description: 'Include archived revisions (default false).' },
      },
      required: [],
    },
  },
  {
    name: 'get_cad_job_status',
    description:
      'Get the generation job status (QUEUED/RUNNING/SUCCEEDED/FAILED/SUPERSEDED), job error, revision code, and post-generation bounding-box verification summary for one CAD model of the active project.',
    parameters: {
      type: 'object',
      properties: {
        modelId: { type: 'string', description: 'CAD model ID from list_cad_models or a generation result.' },
      },
      required: ['modelId'],
    },
  },
  {
    name: 'generate_cad_from_analysis',
    description:
      'Generate a real OpenCASCADE shaft CAD model from a saved engineering analysis run of the active project. Section dimensions are derived server-side from the analysis (evaluated sections or selected/standardized diameter); the source calculation ID and version are preserved on the model. Failed or incomplete analyses are rejected — no model is fabricated. Set wait=true to block until generation finishes; otherwise an asynchronous job is started and get_cad_job_status tracks it. Valid geometry does not by itself prove the design is mechanically safe.',
    parameters: {
      type: 'object',
      properties: {
        analysisRunId: { type: 'string', description: 'Saved analysis run ID (from list_project_calculations).' },
        wait: { type: 'boolean', description: 'Wait for generation to finish before returning (default false: returns QUEUED job).' },
      },
      required: ['analysisRunId'],
    },
  },
  {
    name: 'compare_design_revisions',
    description:
      'Compare two saved shaft_design revisions of the active project: torque, bending moment, diameters, stresses, factor of safety, status and criterion, with deltas and a factor-of-safety verdict.',
    parameters: {
      type: 'object',
      properties: {
        leftRunId: { type: 'string', description: 'Baseline shaft_design run ID.' },
        rightRunId: { type: 'string', description: 'Revised shaft_design run ID.' },
      },
      required: ['leftRunId', 'rightRunId'],
    },
  },
  {
    name: 'get_project_history',
    description:
      'Retrieve recent project activity (audit timeline: project creation, analyses, CAD generations, reports, edits) plus record counts for the active project.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum timeline entries to return (1-50, default 20).' },
      },
      required: [],
    },
  },
  {
    name: 'search_materials',
    description:
      'Search the sourced materials database by name, grade, standard designation or family. Returns catalog summaries with yield basis and PASS eligibility. Never invent material properties; report only returned values.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text (name, grade, designation).' },
        family: { type: 'string', description: 'Material family filter (e.g. Alloy Steel, Stainless Steel, Cast Iron).' },
        passEligibleOnly: { type: 'boolean', description: 'Only materials whose yield is a sourced specified minimum.' },
      },
      required: [],
    },
  },
  {
    name: 'get_material_details',
    description:
      'Retrieve full sourced property records for one material: values, units, basis (minimum/typical/range), provenance tier, sources, conditions, size ranges, completeness and pricing status. Missing properties are reported as missing.',
    parameters: {
      type: 'object',
      properties: {
        materialId: { type: 'string', description: 'Exact catalog material ID.' },
      },
      required: ['materialId'],
    },
  },
  {
    name: 'compare_materials',
    description:
      'Compare 2-6 materials property by property using sourced values only. Shows missing values explicitly, flags incompatible conditions, and states trade-offs. Does not rank materials with arbitrary scores.',
    parameters: {
      type: 'object',
      properties: {
        materialIds: { type: 'array', items: { type: 'string' }, description: 'Material IDs to compare (2-6).' },
        propertyKeys: { type: 'array', items: { type: 'string' }, description: 'Optional subset of property keys.' },
      },
      required: ['materialIds'],
    },
  },
  {
    name: 'select_material_candidates',
    description:
      'Deterministically evaluate shaft material candidates with the shaft-design engine: sizes or verifies each candidate, applies PASS gating by sourced yield basis and size range, estimates mass, and orders eligible candidates by mass. Use for "which material should I consider" questions. Candidates are not a confirmed selection until the user chooses one.',
    parameters: {
      type: 'object',
      properties: {
        powerKw: { type: 'number' },
        speedRpm: { type: 'number' },
        torqueNm: { type: 'number' },
        bendingMomentNm: { type: 'number' },
        diameterMm: { type: 'number', description: 'Verify at this diameter; omit to size each candidate.' },
        lengthMm: { type: 'number' },
        targetSafetyFactor: { type: 'number' },
        maxMassKg: { type: 'number' },
        candidateMaterialIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['lengthMm', 'targetSafetyFactor'],
    },
  },
  {
    name: 'get_project_material',
    description:
      'Retrieve the material currently assigned to the active project, with its preserved property snapshot.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'assign_material_to_project',
    description:
      'Assign a catalog material to the active project after the user has clearly chosen it. Stores the sourced property snapshot and marks dependent analyses outdated. Do not call this for a mere candidate suggestion.',
    parameters: {
      type: 'object',
      properties: {
        materialId: { type: 'string', description: 'Exact catalog material ID chosen by the user.' },
      },
      required: ['materialId'],
    },
  },
];

function computeDraftFingerprint(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * Canonical draft fingerprint over the normalized validated inputs, so
 * equivalent requirements expressed differently (unit aliases such as
 * 'N·m' vs 'Nm', omitted optional fields, power-derived torque) reuse the
 * existing unconfirmed draft instead of minting a new draft ID. Falls back
 * to the raw engine input when validation produced no normalized result.
 */
/**
 * Draft identity from the structured requirements themselves. The same
 * user requirements can reach the validator through different tool-arg
 * shapes (provider tool call vs deterministic fallback) and material
 * aliases; the requirements state is the stable identity, so unchanged
 * requirements reuse the existing draft instead of minting a new ID.
 */
function computeRequirementsFingerprint(
  requirementsState?: import('../requirementsEngine.js').StructuredRequirements | null
): string | null {
  const fields = requirementsState?.fields;
  if (!fields || Object.keys(fields).length === 0) return null;
  const round = (n: number | null | undefined) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null;
  const num = (field: string) => {
    const v = (fields as any)[field]?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const unit = (field: string) => (fields as any)[field]?.unit as string | undefined;
  const powerKw = num('power') === undefined ? null : unit('power') === 'W' ? num('power')! / 1000 : num('power')!;
  const speedRpm =
    num('speed') === undefined ? null : unit('speed') === 'rad/s' ? (num('speed')! * 60) / (2 * Math.PI) : num('speed')!;
  const torqueNm =
    num('torque') !== undefined
      ? unit('torque') === 'Nmm' || unit('torque') === 'N·mm'
        ? num('torque')! / 1000
        : num('torque')!
      : powerKw !== null && speedRpm
        ? (60 * powerKw * 1000) / (2 * Math.PI * speedRpm)
        : null;
  const material = ((fields as any).material?.value || {}) as Record<string, any>;
  return computeDraftFingerprint({
    source: 'structured-requirements',
    operation: requirementsState?.operation ?? null,
    powerKw: round(powerKw),
    speedRpm: round(speedRpm),
    torqueNm: round(torqueNm),
    bendingMomentNm: round(num('bendingMoment') ?? null),
    transverseForceN: round(num('transverseForce') ?? null),
    axialForceN: round(num('axialForce') ?? null),
    diameterMm: round(num('diameter') ?? null),
    lengthMm: round(num('length') ?? null),
    targetSafetyFactor: round(num('targetSafetyFactor') ?? null),
    materialId: material.materialId ?? null,
    materialName: typeof material.name === 'string' ? material.name.trim().toLowerCase() : null,
    materialYieldMPa: round(material.yieldStrengthMPa ?? null),
    sections: (requirementsState?.sections || []).map((s: any) => ({
      diameterMm: round(s.diameterMm ?? null),
      lengthMm: round(s.lengthMm ?? null),
    })),
  });
}

function computeCanonicalDraftFingerprint(engineInput: ShaftStaticInput, validation: { validated?: any }): string {
  const v = validation?.validated;
  if (!v) return computeDraftFingerprint(engineInput);
  const round = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null);
  return computeDraftFingerprint({
    mode: v.mode,
    diameterMm: round(v.diameterMm),
    torqueNmm: round(v.torqueNmm),
    bendingMomentNmm: round(v.bendingMomentNmm),
    rotationalSpeedRpm: round(v.rotationalSpeedRpm),
    suppliedPowerW: round(v.suppliedPowerW),
    requiredSafetyFactor: round(v.requiredSafetyFactor),
    material: v.material
      ? {
          materialId: v.material.materialId ?? null,
          yieldStrengthMPa: round(v.material.yieldStrengthMPa),
          propertyBasis: v.material.propertyBasis ?? null,
          dataQualityStatus: v.material.dataQualityStatus ?? null,
          provenance: v.material.provenance ?? null,
        }
      : null,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 5-brief Slice E2: shared summaries for the project/CAD query tools
// ─────────────────────────────────────────────────────────────────────────────

const GEOMETRY_NOT_SAFETY_NOTE =
  'Valid CAD geometry proves the solid was generated correctly; it does not by itself prove the shaft design is mechanically safe. Mechanical safety comes only from a saved engineering analysis whose checks passed.';

const MANUAL_CAD_NOTE =
  'Manual CAD model generated from user-provided dimensions. It is not mechanically verified: no engineering analysis validated these dimensions.';

function summarizeCalculationRun(run: any) {
  return {
    id: run.id,
    analysisType: run.analysisType,
    status: run.resultsSnapshot?.status || run.status,
    runStatus: run.status,
    createdAt: run.startedAt,
    completedAt: run.completedAt ?? null,
    summary: run.overallSummary ?? null,
    isOutdated: Boolean(run.isOutdated ?? run.isStale),
    calculationEngineVersion: run.calculationEngineVersion ?? null,
  };
}

function summarizeCadModel(model: CadModelRecord) {
  return {
    id: model.id,
    revisionCode: model.revisionCode,
    jobStatus: model.jobStatus,
    validationStatus: model.validationStatus,
    status: model.status,
    analysisRunId: model.analysisRunId || null,
    sourceCalculationVersion: model.sourceCalculationVersion ?? null,
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
    archivedAt: model.archivedAt ?? null,
  };
}

function cadJobStatusPayload(model: CadModelRecord) {
  const verification = (model.validationReport as any)?.verification ?? null;
  return {
    modelId: model.id,
    revisionCode: model.revisionCode,
    jobStatus: model.jobStatus,
    jobError: model.jobError ?? null,
    validationStatus: model.validationStatus,
    status: model.status,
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
    volumeMm3: model.volumeMm3,
    boundingBox: model.boundingBox,
    stepAvailable: Boolean(model.fileId),
    stlAvailable: Boolean(model.stlFileId),
    stepDownloadUrl: model.stepDownloadUrl,
    stlDownloadUrl: model.stlDownloadUrl,
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
    note: GEOMETRY_NOT_SAFETY_NOTE,
  };
}

function cadFromAnalysisPayload(model: CadModelRecord) {
  return {
    cadModelId: model.id,
    modelId: model.id,
    revisionCode: model.revisionCode,
    projectId: model.projectId,
    jobStatus: model.jobStatus,
    jobError: model.jobError ?? null,
    analysisRunId: model.analysisRunId || null,
    sourceCalculationVersion: model.sourceCalculationVersion ?? null,
    manualCad: false,
    validationStatus: model.validationStatus,
    kernelVersion: model.kernelVersion,
    volumeMm3: model.volumeMm3,
    boundingBox: model.boundingBox,
    sections: (model.geometrySpec?.sections || []).map((s: any) => ({
      sectionId: s.sectionId || null,
      diameterMm: s.diameterMm,
      lengthMm: s.lengthMm,
      provenance: s.provenance,
    })),
    stepDownloadUrl: model.stepDownloadUrl,
    stlDownloadUrl: model.stlDownloadUrl,
    stlFileId: model.stlFileId,
    stlChecksum: model.stlChecksum,
    warnings: model.warnings || [],
    note: GEOMETRY_NOT_SAFETY_NOTE,
  };
}

function mapCadGenerationToolError(toolName: string, err: any) {
  if (err instanceof CadGenerationError) {
    return { ok: false, tool: toolName, error: { code: err.code, message: err.message } };
  }
  return {
    ok: false,
    tool: toolName,
    error: { code: 'CAD_GENERATION_FAILED', message: err?.message || 'Failed to generate CAD model via OpenCASCADE.' },
  };
}


// ── Phase 6 material tool helpers ──────────────────────────────────────────

function shapeMaterialSummary(m: any) {
  const yieldProp = (m.properties || []).find((p: any) => p.propertyKey === 'yield_strength' && p.isDesignBasis) ||
    (m.properties || []).find((p: any) => p.propertyKey === 'yield_strength');
  return {
    materialId: m.id,
    name: m.name,
    grade: m.grade ?? m.designation ?? null,
    category: m.category,
    family: m.family ?? m.category ?? null,
    condition: m.condition ?? m.heatTreatmentConditions ?? null,
    productForm: m.productForm ?? null,
    yieldStrengthMPa: m.yieldStrength ?? null,
    yieldBasis: yieldProp?.basis ?? null,
    yieldProvenanceTier: yieldProp?.provenanceTier ?? null,
    yieldPassEligible: m.completeness?.yieldPassEligible ?? false,
    tensileStrengthMPa: m.tensileStrength ?? null,
    elasticModulusGPa: m.elasticModulus ?? null,
    densityKgM3: m.density ?? null,
    verificationStatus: m.verificationStatus || 'unverified',
    source: yieldProp?.source?.sourceName || m.sourceCitation || m.specification || null,
  };
}

function shapeMaterialDetails(m: any, properties: any[], prices: any[]) {
  return {
    ...shapeMaterialSummary({ ...m, properties }),
    designation: m.designation ?? null,
    standardDesignation: m.standardDesignation ?? null,
    specification: m.specification ?? null,
    temper: m.temper ?? null,
    propertyVersion: m.propertyVersion ?? null,
    properties: properties.map((p: any) => ({
      propertyKey: p.propertyKey,
      label: p.label,
      designValue: p.designValue,
      valueMin: p.valueMin,
      valueMax: p.valueMax,
      unit: p.unit,
      basis: p.basis,
      provenanceTier: p.provenanceTier,
      conditionLabel: p.conditionLabel,
      sizeRange: p.sizeRange,
      isDesignBasis: p.isDesignBasis,
      revision: p.revision,
      source: p.source
        ? {
            sourceName: p.source.sourceName,
            organization: p.source.organization,
            documentId: p.source.documentId,
            referenceUrl: p.source.referenceUrl,
            standardDesignation: p.source.standardDesignation,
            tableSection: p.source.tableSection,
            accessDate: p.source.accessDate,
          }
        : null,
      notes: p.notes,
    })),
    completeness: m.completeness ?? null,
    prices,
    pricingStatus: prices.length > 0 ? 'quoted' : 'unavailable',
    note: 'Report only these sourced values. Missing properties are unavailable, not zero; typical/range values are not guaranteed minima.',
  };
}

function selectionRequirementsFromArgs(rawArgs: any, ctx: MvpToolContext) {
  const f = ctx.requirementsState?.fields || {};
  const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const stateNum = (field: string) => {
    const v = (f as any)[field]?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  return {
    powerKw: num(rawArgs.powerKw) ?? stateNum('power'),
    speedRpm: num(rawArgs.speedRpm) ?? stateNum('speed'),
    torqueNm: num(rawArgs.torqueNm) ?? stateNum('torque'),
    bendingMomentNm: num(rawArgs.bendingMomentNm) ?? stateNum('bendingMoment'),
    diameterMm: num(rawArgs.diameterMm) ?? stateNum('diameter'),
    lengthMm: num(rawArgs.lengthMm) ?? stateNum('length') ?? 320,
    targetSafetyFactor: num(rawArgs.targetSafetyFactor) ?? stateNum('safetyFactor') ?? 2,
    maxMassKg: num(rawArgs.maxMassKg),
  };
}

function shapeSelection(selection: any) {
  const strip = (e: any) => ({
    materialId: e.materialId,
    name: e.name,
    grade: e.grade,
    condition: e.condition,
    eligible: e.eligible,
    status: e.status,
    reasons: e.reasons,
    warnings: e.warnings,
    requiredDiameterMm: e.requiredDiameterMm,
    selectedDiameterMm: e.selectedDiameterMm,
    standardizedDiameterMm: e.standardizedDiameterMm,
    factorOfSafety: e.factorOfSafety,
    equivalentStressMPa: e.equivalentStressMPa,
    estimatedMassKg: e.estimatedMassKg,
    yieldUsedMPa: e.yieldUsedMPa,
    yieldBasis: e.yieldBasis,
    yieldProvenanceTier: e.yieldProvenanceTier,
    yieldSource: e.yieldSource,
    yieldSizeRange: e.yieldSizeRange,
    userConfirmedYield: e.userConfirmedYield,
  });
  return {
    orderingCriterion: selection.orderingCriterion,
    eligible: selection.eligible.map(strip),
    ineligible: selection.ineligible.map(strip),
    scopeNote: selection.scopeNote,
    note: 'Eligible candidates are options for the user to choose from, not a confirmed selection. Present properties and sources exactly as returned; do not invent values.',
  };
}

const searchMaterialsSchema = z.object({
  query: z.string().trim().max(120).optional(),
  family: z.string().trim().max(80).optional(),
  passEligibleOnly: z.boolean().optional(),
});
const materialDetailsSchema = z.object({ materialId: z.string().trim().min(1).max(120) });
const compareMaterialsToolSchema = z.object({
  materialIds: z.array(z.string().trim().min(1).max(120)).min(2).max(6),
  propertyKeys: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
});
const selectCandidatesSchema = z.object({
  powerKw: z.number().positive().optional(),
  speedRpm: z.number().positive().optional(),
  torqueNm: z.number().nonnegative().optional(),
  bendingMomentNm: z.number().nonnegative().optional(),
  diameterMm: z.number().positive().optional(),
  lengthMm: z.number().positive().optional(),
  targetSafetyFactor: z.number().positive().optional(),
  maxMassKg: z.number().positive().optional(),
  candidateMaterialIds: z.array(z.string().trim().min(1).max(120)).max(40).optional(),
});
const assignMaterialSchema = z.object({ materialId: z.string().trim().min(1).max(120) });

const listCalculationsSchema = z.object({
  analysisType: z.string().trim().min(1).max(80).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const listCadModelsSchema = z.object({
  includeArchived: z.boolean().optional(),
});

const cadJobStatusSchema = z.object({
  modelId: z.string().trim().min(1).max(200),
});

const generateCadFromAnalysisSchema = z.object({
  analysisRunId: z.string().trim().min(1).max(200),
  wait: z.boolean().optional(),
});

const compareRevisionsSchema = z.object({
  leftRunId: z.string().trim().min(1).max(200),
  rightRunId: z.string().trim().min(1).max(200),
});

const projectHistorySchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
});

function invalidArguments(toolName: string, message: string) {
  return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message } };
}

function mapHistoryEntries(auditLogs: any[], limit: number) {
  return (auditLogs || []).slice(0, limit).map((a: any) => ({
    timestamp: a.timestamp,
    actionType: a.actionType,
    actionSummary: a.actionSummary,
    entityType: a.entityType ?? null,
    entityId: a.entityId ?? null,
    source: a.source ?? null,
  }));
}

function resolveCatalogMaterialForEngine(matId: string): ShaftStaticMaterialInput | null {
  const dbMat = resourceService.getMaterialById(matId);
  if (!dbMat) return null;
  const hasSource = Boolean(dbMat.sourceCitation || dbMat.specification || dbMat.sourceId);
  const verified =
    dbMat.verificationStatus === 'verified' &&
    hasSource &&
    Boolean(dbMat.designation) &&
    Boolean(dbMat.condition);
  return {
    materialId: dbMat.id,
    name: dbMat.name,
    grade: dbMat.designation || undefined,
    condition: dbMat.condition || undefined,
    yieldStrength: dbMat.yieldStrength,
    yieldStrengthUnit: 'MPa',
    provenance: verified ? 'DATABASE_VERIFIED' : 'DATABASE_UNVERIFIED',
    propertyBasis: verified ? 'minimum_specified' : 'typical',
    dataQualityStatus: verified ? 'verified' : 'unverified',
    sourceOrganization: dbMat.sourceOrganization || undefined,
    sourceDocument: dbMat.sourceCitation || dbMat.specification || undefined,
    sourceIdentifier: dbMat.specification || undefined,
  };
}

export function getRequirementDraftById(draftId: string) {
  const row = getDb()
    .prepare('SELECT * FROM shaft_requirement_drafts WHERE id = ? LIMIT 1;')
    .get(draftId) as any;
  if (!row) return null;
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    conversationId: row.conversation_id as string,
    userId: row.user_id as string,
    operation: row.operation as 'size' | 'verify' | 'size_and_verify',
    payload: JSON.parse(row.payload_json),
    normalized: JSON.parse(row.normalized_json || '{}'),
    materialProvenance: JSON.parse(row.material_provenance_json || '{}'),
    missing: JSON.parse(row.missing_json || '[]'),
    invalid: JSON.parse(row.invalid_json || '[]'),
    unsupported: JSON.parse(row.unsupported_json || '[]'),
    validationStatus: row.validation_status as 'VALID' | 'NEEDS_INPUT' | 'INVALID' | 'UNSUPPORTED',
    fingerprint: row.fingerprint as string,
    confirmedAt: (row.confirmed_at as string | null) || null,
    confirmedBy: (row.confirmed_by as string | null) || null,
    expiresAt: row.expires_at as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export function confirmRequirementDraft(params: {
  draftId: string;
  fingerprint: string;
  projectId: string;
  userId: string;
}) {
  const draft = getRequirementDraftById(params.draftId);
  if (!draft) {
    throw new Error('DRAFT_NOT_FOUND');
  }
  if (draft.projectId !== params.projectId || draft.userId !== params.userId) {
    throw new Error('FORBIDDEN_DRAFT_ACCESS');
  }
  if (new Date(draft.expiresAt).getTime() < Date.now()) {
    throw new Error('DRAFT_EXPIRED');
  }
  if (draft.validationStatus !== 'VALID') {
    throw new Error('DRAFT_NOT_VALID');
  }
  if (draft.fingerprint !== params.fingerprint) {
    throw new Error('DRAFT_FINGERPRINT_MISMATCH');
  }

  const now = new Date().toISOString();
  runInTransaction(getDb(), () => {
    getDb()
      .prepare('UPDATE shaft_requirement_drafts SET confirmed_at = ?, confirmed_by = ?, updated_at = ? WHERE id = ?;')
      .run(now, params.userId, now, draft.id);
    getDb()
      .prepare(
        `UPDATE agent_conversation_state
         SET workflow_state = 'CONFIRMED', updated_at = ?
         WHERE conversation_id = ?;`
      )
      .run(now, draft.conversationId);
  });

  return getRequirementDraftById(draft.id)!;
}

export function executeMvpShaftTool(
  toolName: string,
  rawArgs: Record<string, any>,
  ctx: MvpToolContext
): { ok: boolean; tool: string; data?: any; error?: { code: string; message: string } } {
  if (!MVP_TOOL_NAMES.has(toolName)) {
    return {
      ok: false,
      tool: toolName,
      error: { code: 'UNKNOWN_TOOL', message: `Tool '${toolName}' is not in the MVP allowlist.` },
    };
  }

  // Reject any attempt by model args to cross-scope to a different project
  if (rawArgs && typeof rawArgs.projectId === 'string' && rawArgs.projectId !== ctx.projectId) {
    return {
      ok: false,
      tool: toolName,
      error: { code: 'PROJECT_ISOLATION_VIOLATION', message: 'Cross-project access denied.' },
    };
  }

  const PROJECT_FREE_TOOLS = new Set(['create_project', 'get_material_properties', 'calculate_power_from_torque_and_speed']);
  if (!PROJECT_FREE_TOOLS.has(toolName) && (!ctx.projectId || !ctx.conversationId)) {
    return {
      ok: false,
      tool: toolName,
      error: {
        code: 'PROJECT_REQUIRED',
        message: 'No active project exists yet. Call create_project first to create and bind a project.',
      },
    };
  }

  const db = getDb();

  switch (toolName) {
    case 'create_project': {
      if (ctx.userRole === 'viewer') {
        return {
          ok: false,
          tool: toolName,
          error: { code: 'FORBIDDEN', message: 'Viewer role cannot create engineering projects.' },
        };
      }
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        description: z.string().trim().max(500).optional(),
        componentCategory: z.string().trim().max(80).optional(),
        initialRequirements: z
          .object({
            torqueNm: z.number().finite().nonnegative().optional(),
            rotationalSpeedRpm: z.number().finite().positive().optional(),
            bendingMomentNm: z.number().finite().nonnegative().optional(),
            diameterMm: z.number().finite().positive().optional(),
            requiredSafetyFactor: z.number().finite().positive().optional(),
            materialId: z.string().trim().min(1).max(100).optional(),
          })
          .optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return {
          ok: false,
          tool: toolName,
          error: { code: 'INVALID_ARGUMENTS', message: 'Valid project name (2-120 chars) is required.' },
        };
      }

      const workspaceId = ctx.workspaceIds[0] || 'ws-default';
      const idempKey = ctx.turnIdempotencyKey?.trim() || undefined;
      const initReqs = parsed.data.initialRequirements || {};
      const cleanParameters: Record<string, any> = {};
      if (initReqs.torqueNm !== undefined) cleanParameters.torque = initReqs.torqueNm;
      if (initReqs.rotationalSpeedRpm !== undefined) cleanParameters.rpm = initReqs.rotationalSpeedRpm;
      if (initReqs.bendingMomentNm !== undefined) cleanParameters.bendingMoment = initReqs.bendingMomentNm;
      if (initReqs.diameterMm !== undefined) cleanParameters.diameter = initReqs.diameterMm;
      if (initReqs.requiredSafetyFactor !== undefined) cleanParameters.safetyFactor = initReqs.requiredSafetyFactor;
      if (initReqs.materialId !== undefined) cleanParameters.materialId = initReqs.materialId;

      const created = runInTransaction(db, () => {
        if (idempKey) {
          const existing = getIdempotencyRecord('create_project', workspaceId, idempKey, db);
          if (existing?.entityId) {
            const existingProj = getProjectById(existing.entityId, false, db);
            if (existingProj) {
              return { project: existingProj, alreadyCreated: true };
            }
          }
        }
        const proj = createProject(
          {
            name: parsed.data.name,
            description: parsed.data.description || `${parsed.data.name} — Shaft engineering project`,
            engineeringCategory: parsed.data.componentCategory || 'Shaft Design',
            type: 'shaft',
            status: 'active',
            progress: 0,
            parameters: cleanParameters,
            tags: ['shaft', 'copilot'],
            workspaceId,
            ownerId: ctx.userId,
            idempotencyKey: idempKey,
          },
          db
        );
        recordAuditEvent(
          {
            userId: ctx.userId,
            projectId: proj.id,
            actionType: 'PROJECT_CREATED_BY_COPILOT',
            entityType: 'project',
            entityId: proj.id,
            actionSummary: `Created project "${proj.name}" via MVP Copilot`,
            metadata: { initialRequirements: cleanParameters },
            source: 'mvp_copilot',
          },
          db
        );
        return { project: proj, alreadyCreated: false };
      });

      return {
        ok: true,
        tool: toolName,
        data: {
          projectId: created.project.id,
          project: created.project,
          alreadyCreated: created.alreadyCreated,
          initialRequirementsSaved: cleanParameters,
        },
      };
    }

    case 'get_project_context': {
      const project = getProjectById(ctx.projectId!);
      if (!project) {
        return { ok: false, tool: toolName, error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found.' } };
      }
      const analyses = analysisService.getAnalysisRunsByProject(ctx.projectId!).slice(0, 5);
      return {
        ok: true,
        tool: toolName,
        data: {
          projectId: project.id,
          name: project.name,
          description: project.description,
          componentCategory: project.type,
          currentParameters: project.parameters || {},
          recentAnalyses: analyses.map((a) => ({
            id: a.id,
            analysisType: a.analysisType,
            status: a.resultsSnapshot?.status || a.status,
            isStale: a.isStale ?? a.isOutdated,
            startedAt: a.startedAt,
            summary: a.overallSummary,
          })),
        },
      };
    }

    case 'get_material_properties': {
      const schema = z.object({
        materialId: z.string().min(1).max(100).optional(),
        query: z.string().min(1).max(100).optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Invalid material query arguments.' } };
      }
      if (parsed.data.materialId) {
        const mat = resourceService.getMaterialById(parsed.data.materialId, { workspaceIds: ctx.workspaceIds });
        if (!mat) {
          return { ok: false, tool: toolName, error: { code: 'MATERIAL_NOT_FOUND', message: `Material '${parsed.data.materialId}' not found.` } };
        }
        return {
          ok: true,
          tool: toolName,
          data: {
            materialId: mat.id,
            name: mat.name,
            grade: mat.designation,
            condition: mat.condition,
            yieldStrengthMPa: mat.yieldStrength,
            unit: 'MPa',
            // Property-level basis from the sourced yield record (Phase 6):
            // a catalog-level 'verified' flag alone never upgrades a basis.
            ...(() => {
              const snap = buildShaftMaterialSnapshot(mat, mat.properties || []);
              const opt = snap.yieldOptions?.find((o: any) => o.isDesignBasis) || snap.yieldOptions?.[0];
              return {
                propertyBasis: opt ? opt.basis : snap.yieldMissingReason ? 'not_available' : 'unverified',
                passEligible: Boolean(opt?.passEligible),
                yieldProvenanceTier: opt?.provenanceTier ?? null,
                yieldSizeRange: opt?.sizeRange ?? null,
                yieldMissingReason: snap.yieldMissingReason ?? null,
                source: opt?.sourceName || mat.sourceCitation || mat.specification || null,
              };
            })(),
            verificationStatus: mat.verificationStatus || 'unverified',
          },
        };
      }
      const list = resourceService.getAllMaterials({
        search: parsed.data.query,
        workspaceIds: ctx.workspaceIds,
      });
      return {
        ok: true,
        tool: toolName,
        data: {
          count: list.length,
          materials: list.slice(0, 10).map((m: any) => ({
            materialId: m.id,
            name: m.name,
            grade: m.designation,
            condition: m.condition,
            yieldStrengthMPa: m.yieldStrength,
            verificationStatus: m.verificationStatus || 'unverified',
            source: m.sourceCitation || m.specification || null,
          })),
        },
      };
    }

    case 'search_materials': {
      const parsed = searchMaterialsSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Invalid material search arguments.' } };
      const list = resourceService.getAllMaterials({
        search: parsed.data.query,
        family: parsed.data.family,
        passEligibleOnly: parsed.data.passEligibleOnly,
        workspaceIds: ctx.workspaceIds,
      });
      return {
        ok: true,
        tool: toolName,
        data: {
          count: list.length,
          materials: list.slice(0, 15).map((m: any) => shapeMaterialSummary({ ...m, properties: materialIntelligence.getProperties(m.id) })),
          note: 'Yield values carry their basis: only minimum_specified values from verified/manufacturer sources support a PASS verdict.',
        },
      };
    }

    case 'get_material_details': {
      const parsed = materialDetailsSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'materialId is required.' } };
      const mat = resourceService.getMaterialById(parsed.data.materialId, { workspaceIds: ctx.workspaceIds, includeArchived: true });
      if (!mat) return { ok: false, tool: toolName, error: { code: 'MATERIAL_NOT_FOUND', message: `Material '${parsed.data.materialId}' not found.` } };
      return { ok: true, tool: toolName, data: shapeMaterialDetails(mat, mat.properties || [], mat.prices || []) };
    }

    case 'compare_materials': {
      const parsed = compareMaterialsToolSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'materialIds (2-6) are required.' } };
      const candidates: any[] = [];
      for (const id of parsed.data.materialIds) {
        const mat = resourceService.getMaterialById(id, { workspaceIds: ctx.workspaceIds, includeArchived: true });
        if (!mat) return { ok: false, tool: toolName, error: { code: 'MATERIAL_NOT_FOUND', message: `Material '${id}' not found.` } };
        candidates.push({ material: mat, properties: mat.properties || [] });
      }
      return { ok: true, tool: toolName, data: compareMaterials(candidates, parsed.data.propertyKeys) };
    }

    case 'select_material_candidates': {
      const parsed = selectCandidatesSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Invalid selection arguments.' } };
      const req = selectionRequirementsFromArgs(parsed.data, ctx);
      if (req.powerKw === undefined && req.torqueNm === undefined) {
        return { ok: false, tool: toolName, error: { code: 'MISSING_INPUT', message: 'Material selection needs power+speed or torque. Ask the user for the operating load instead of assuming one.' } };
      }
      const all = parsed.data.candidateMaterialIds && parsed.data.candidateMaterialIds.length > 0
        ? parsed.data.candidateMaterialIds.map((id) => resourceService.getMaterialById(id, { workspaceIds: ctx.workspaceIds, includeArchived: true })).filter(Boolean)
        : resourceService.getAllMaterials({ workspaceIds: ctx.workspaceIds });
      const candidates = all.map((material: any) => ({ material, properties: material.properties || materialIntelligence.getProperties(material.id) }));
      const selection = selectShaftMaterials(candidates, req);
      return { ok: true, tool: toolName, data: shapeSelection(selection) };
    }

    case 'get_project_material': {
      if (!ctx.projectId) return { ok: false, tool: toolName, error: { code: 'NO_ACTIVE_PROJECT', message: 'No active project is bound to this conversation.' } };
      const selection = resourceService.getProjectMaterialSelection(ctx.projectId);
      if (!selection) {
        return { ok: true, tool: toolName, data: { assigned: false, note: 'No material is assigned to this project yet.' } };
      }
      return {
        ok: true,
        tool: toolName,
        data: {
          assigned: true,
          materialId: selection.materialId,
          materialName: selection.materialName,
          verificationStatus: selection.verificationStatus,
          selectedAt: selection.selectedAt,
          snapshot: selection.materialSnapshot,
        },
      };
    }

    case 'assign_material_to_project': {
      const parsed = assignMaterialSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'materialId is required.' } };
      if (!ctx.projectId) return { ok: false, tool: toolName, error: { code: 'NO_ACTIVE_PROJECT', message: 'No active project is bound to this conversation; a material cannot be assigned without one.' } };
      if (!ctx.userConfirmedMaterialAssignment) {
        return { ok: false, tool: toolName, error: { code: 'MATERIAL_ASSIGNMENT_NOT_CONFIRMED', message: 'The user has not clearly chosen this material yet. Present it as a candidate and ask for confirmation before assigning.' } };
      }
      try {
        const result = resourceService.selectProjectMaterial(ctx.projectId, parsed.data.materialId, ctx.userId, ctx.workspaceIds);
        return {
          ok: true,
          tool: toolName,
          data: {
            assigned: true,
            materialId: result.material.id,
            materialName: result.material.name,
            verificationStatus: result.selection.verificationStatus,
            snapshot: result.selection.materialSnapshot,
            note: 'Material assigned with its sourced property snapshot. Dependent analyses were marked outdated where the material changed; re-run the shaft analysis to refresh results.',
          },
        };
      } catch (err: any) {
        return { ok: false, tool: toolName, error: { code: err?.code || 'MATERIAL_ASSIGNMENT_FAILED', message: err?.message || 'Material assignment failed.' } };
      }
    }

    case 'validate_shaft_requirements': {
      const schema = z.object({
        operation: z.enum(['size', 'verify', 'size_and_verify']),
        geometryType: z.string().optional(),
        loadingCondition: z.string().optional(),
        shaftFeatures: z.array(z.string()).optional(),
        requestedAnalyses: z.array(z.string()).optional(),
        torqueValue: z.number().optional(),
        torqueUnit: z.enum(['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft']).optional(),
        bendingMomentValue: z.number().optional(),
        bendingMomentUnit: z.enum(['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft']).optional(),
        diameterValue: z.number().optional(),
        diameterUnit: z.enum(['mm', 'm', 'inch']).optional(),
        rotationalSpeedValue: z.number().optional(),
        rotationalSpeedUnit: z.enum(['RPM', 'rad/s']).optional(),
        powerValue: z.number().optional(),
        powerUnit: z.enum(['W', 'kW', 'hp']).optional(),
        materialId: z.string().optional(),
        explicitYieldStrengthMPa: z.number().optional(),
        explicitMaterialName: z.string().optional(),
        explicitMaterialSource: z.string().optional(),
        requiredSafetyFactor: z.number().optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Malformed requirement arguments.' } };
      }

      const d = parsed.data;
      const engineInput: ShaftStaticInput = {
        projectId: ctx.projectId!,
        mode: d.operation,
        geometryType: d.geometryType,
        loadingCondition: d.loadingCondition,
        shaftFeatures: d.shaftFeatures,
        requestedAnalyses: d.requestedAnalyses,
        torque: d.torqueValue !== undefined ? { value: d.torqueValue, unit: d.torqueUnit || 'N·m' } : undefined,
        bendingMoment:
          d.bendingMomentValue !== undefined ? { value: d.bendingMomentValue, unit: d.bendingMomentUnit || 'N·m' } : undefined,
        diameter: d.diameterValue !== undefined ? { value: d.diameterValue, unit: d.diameterUnit || 'mm' } : undefined,
        rotationalSpeed:
          d.rotationalSpeedValue !== undefined
            ? { value: d.rotationalSpeedValue, unit: d.rotationalSpeedUnit || 'RPM' }
            : undefined,
        power: d.powerValue !== undefined ? { value: d.powerValue, unit: d.powerUnit || 'W' } : undefined,
        materialId: d.materialId,
        material:
          d.explicitYieldStrengthMPa !== undefined
            ? {
                name: d.explicitMaterialName,
                yieldStrength: { value: d.explicitYieldStrengthMPa, unit: 'MPa' },
                sourceDocument: d.explicitMaterialSource,
                dataQualityStatus: 'unverified',
              }
            : undefined,
        requiredSafetyFactor: d.requiredSafetyFactor,
      };

      const validation = validateShaftStaticInputs(engineInput, resolveCatalogMaterialForEngine);
      const validationStatus =
        validation.status === 'OK'
          ? 'VALID'
          : validation.status === 'NEEDS_INPUT'
          ? 'NEEDS_INPUT'
          : validation.status === 'UNSUPPORTED'
          ? 'UNSUPPORTED'
          : 'INVALID';

      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const fingerprint = computeRequirementsFingerprint(ctx.requirementsState) ?? computeCanonicalDraftFingerprint(engineInput, validation);
      const fieldProvenance = buildDraftFieldProvenance(d, ctx.requirementsState);

      // Idempotent re-validation: unchanged requirements reuse the existing
      // unconfirmed draft instead of minting a new draft ID every turn.
      const existingDraft = db
        .prepare(
          `SELECT id FROM shaft_requirement_drafts
           WHERE conversation_id = ? AND project_id = ? AND fingerprint = ?
             AND validation_status = ? AND confirmed_at IS NULL AND expires_at > ?
           ORDER BY created_at DESC LIMIT 1;`
        )
        .get(ctx.conversationId, ctx.projectId, fingerprint, validationStatus, now) as any;
      if (existingDraft) {
        return {
          ok: true,
          tool: toolName,
          data: {
            requirementDraftId: existingDraft.id,
            fingerprint,
            validationStatus,
            awaitingUserConfirmation: validationStatus === 'VALID',
            missingParameters: validation.missingInputs,
            invalidParameters: validation.validationErrors,
            unsupportedReasons: validation.unsupportedReasons,
            warnings: validation.warnings,
            materialProvenance: validation.validated?.material || null,
            normalizedRequirements: validation.validated || null,
            fieldProvenance,
            reusedExistingDraft: true,
          },
        };
      }
      const draftId = `req-${randomUUID().slice(0, 12)}`;

      db.prepare(
        `INSERT INTO shaft_requirement_drafts (
          id, project_id, conversation_id, user_id, operation, payload_json,
          normalized_json, material_provenance_json, missing_json, invalid_json,
          unsupported_json, validation_status, fingerprint, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      ).run(
        draftId,
        ctx.projectId,
        ctx.conversationId,
        ctx.userId,
        d.operation,
        JSON.stringify({ ...engineInput, fieldProvenance }),
        JSON.stringify(validation.validated || {}),
        JSON.stringify(validation.validated?.material || {}),
        JSON.stringify(validation.missingInputs),
        JSON.stringify(validation.validationErrors),
        JSON.stringify(validation.unsupportedReasons),
        validationStatus,
        fingerprint,
        expiresAt,
        now,
        now
      );

      return {
        ok: true,
        tool: toolName,
        data: {
          requirementDraftId: draftId,
          fingerprint,
          validationStatus,
          awaitingUserConfirmation: validationStatus === 'VALID',
          missingParameters: validation.missingInputs,
          invalidParameters: validation.validationErrors,
          unsupportedReasons: validation.unsupportedReasons,
          warnings: validation.warnings,
          materialProvenance: validation.validated?.material || null,
          normalizedRequirements: validation.validated || null,
          fieldProvenance,
        },
      };
    }

    case 'calculate_power_from_torque_and_speed': {
      const schema = z.object({
        torqueValue: z.number().finite().nonnegative(),
        torqueUnit: z.enum(['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft']),
        rotationalSpeedValue: z.number().finite().nonnegative(),
        rotationalSpeedUnit: z.enum(['RPM', 'rad/s']),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Invalid torque or speed for power calculation.' } };
      }
      const tNorm = normalizeShaftTorqueToNmm('torque', parsed.data.torqueValue, parsed.data.torqueUnit);
      const nNorm = normalizeShaftSpeedToRpm('rotationalSpeed', parsed.data.rotationalSpeedValue, parsed.data.rotationalSpeedUnit);
      const { metrics } = calculatePowerTorqueRelationship(tNorm.internalValue, nNorm.internalValue);
      return {
        ok: true,
        tool: toolName,
        data: {
          ...metrics,
          equation: 'P = 2 * pi * n * T / 60',
        },
      };
    }

    case 'size_solid_shaft':
    case 'verify_solid_shaft': {
      const schema = z.object({ requirementDraftId: z.string().min(1) });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'requirementDraftId is required.' } };
      }
      const draft = getRequirementDraftById(parsed.data.requirementDraftId);
      if (!draft) {
        return { ok: false, tool: toolName, error: { code: 'DRAFT_NOT_FOUND', message: 'Requirement draft not found.' } };
      }
      if (draft.projectId !== ctx.projectId || draft.conversationId !== ctx.conversationId || draft.userId !== ctx.userId) {
        return { ok: false, tool: toolName, error: { code: 'FORBIDDEN_DRAFT_ACCESS', message: 'Draft does not belong to active session.' } };
      }
      if (new Date(draft.expiresAt).getTime() < Date.now()) {
        return { ok: false, tool: toolName, error: { code: 'DRAFT_EXPIRED', message: 'Requirement draft has expired.' } };
      }
      if (draft.validationStatus !== 'VALID') {
        return { ok: false, tool: toolName, error: { code: 'DRAFT_INVALID', message: `Draft status is '${draft.validationStatus}', cannot execute.` } };
      }
      if (!draft.confirmedAt) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'USER_CONFIRMATION_REQUIRED',
            message: 'Explicit user confirmation of the requirements draft is required before running the shaft calculation.',
          },
        };
      }

      const { fieldProvenance: _draftFieldProvenance, ...draftEngineInput } = draft.payload || {};
      const payload: ShaftStaticInput = { ...draftEngineInput, projectId: ctx.projectId };
      const result =
        toolName === 'size_solid_shaft'
          ? sizeSolidCircularShaft(payload, resolveCatalogMaterialForEngine)
          : verifySolidCircularShaft(payload, resolveCatalogMaterialForEngine);

      if (result.status === 'UNSUPPORTED') {
        return { ok: false, tool: toolName, error: { code: 'UNSUPPORTED_MODEL', message: result.unsupportedReasons.join(' ') } };
      }
      if (result.status === 'NEEDS_INPUT' || result.status === 'ERROR') {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'CALCULATION_INPUT_ERROR',
            message: result.validationErrors.map((e) => e.message).join(' ') || 'Invalid inputs.',
          },
        };
      }

      const calcDraftId = `cdraft-${randomUUID().slice(0, 12)}`;
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

      db.prepare(
        `INSERT INTO shaft_calculation_drafts (
          id, requirement_draft_id, project_id, conversation_id, user_id,
          solver_name, solver_version, result_json, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      ).run(
        calcDraftId,
        draft.id,
        ctx.projectId,
        ctx.conversationId,
        ctx.userId,
        SHAFT_STATIC_SOLVER_NAME,
        SHAFT_STATIC_SOLVER_VERSION,
        JSON.stringify(result),
        expiresAt,
        now
      );

      return {
        ok: true,
        tool: toolName,
        data: {
          calculationDraftId: calcDraftId,
          requirementDraftId: draft.id,
          result,
        },
      };
    }

    case 'run_shaft_design': {
      const schema = z.object({
        powerKw: z.number().finite().optional(),
        speedRpm: z.number().finite().optional(),
        torqueNm: z.number().finite().optional(),
        bendingMomentNm: z.number().finite().optional(),
        transverseForceN: z.number().finite().optional(),
        spanMm: z.number().finite().optional(),
        supportModel: z.enum(['simply_supported_central', 'cantilever_end']).optional(),
        axialForceN: z.number().finite().optional(),
        diameterMm: z.number().finite().optional(),
        lengthMm: z.number().finite().optional(),
        sections: z
          .array(z.object({ diameterMm: z.number().finite(), lengthMm: z.number().finite() }))
          .optional(),
        materialId: z.string().trim().min(1).max(100).optional(),
        manualYieldStrengthMPa: z.number().finite().optional(),
        manualUltimateTensileStrengthMPa: z.number().finite().optional(),
        manualElasticModulusGPa: z.number().finite().optional(),
        manualMaterialName: z.string().trim().max(120).optional(),
        targetSafetyFactor: z.number().finite().optional(),
        criterion: z.enum(['von_mises', 'tresca']).optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return {
          ok: false,
          tool: toolName,
          error: { code: 'INPUT_INVALID', message: 'Invalid shaft design arguments; numeric inputs must be finite numbers.' },
        };
      }

      const designInput = {
        ...buildShaftDesignInputFromToolArgs(parsed.data),
        projectId: ctx.projectId as string,
      };
      const result = runShaftDesignCalculation(designInput, catalogMaterialSnapshot);

      if (result.status === 'INCOMPLETE') {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'INPUT_INCOMPLETE',
            message: `Missing required inputs: ${result.missingInputs.map((m) => m.parameter).join(', ')}. No values were substituted and nothing was saved.`,
          },
        };
      }
      if (result.status === 'INVALID') {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'INPUT_INVALID',
            message: result.validationErrors.map((e) => e.message).join(' ') || 'Invalid shaft design inputs.',
          },
        };
      }

      const run = analysisService.executeAndSaveAnalysis({
        projectId: ctx.projectId as string,
        analysisType: 'shaft_design',
        parameters: designInput as unknown as Record<string, any>,
        requestedBy: ctx.userId,
      });
      const persisted = run.resultsSnapshot as typeof result;
      return {
        ok: true,
        tool: toolName,
        data: {
          status: persisted.status,
          saved: true,
          runId: run.id,
          analysisRunId: run.id,
          calculationVersion: persisted.calculationVersion,
          criterion: persisted.criterion,
          torqueNm: persisted.operatingPoint?.torqueNm ?? null,
          bendingStressMPa: persisted.stresses?.bendingStressMPa ?? null,
          torsionalStressMPa: persisted.stresses?.torsionalShearStressMPa ?? null,
          equivalentStressMPa: persisted.stresses?.equivalentStressMPa ?? null,
          factorOfSafety: {
            actual: persisted.factorOfSafety?.actual ?? null,
            required: persisted.factorOfSafety?.required ?? null,
            satisfied: persisted.factorOfSafety?.satisfied ?? false,
          },
          diameters: {
            theoreticalMinimumMm: persisted.diameters.theoreticalMinimumMm,
            selectedMm: persisted.diameters.selectedMm,
            standardizedMm: persisted.diameters.standardizedMm,
          },
          warnings: persisted.warnings,
          limitations: persisted.limitations,
        },
      };
    }

    case 'save_calculation_result': {
      const schema = z.object({ calculationDraftId: z.string().min(1) });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'calculationDraftId is required.' } };
      }

      const cdraft = db
        .prepare('SELECT * FROM shaft_calculation_drafts WHERE id = ? LIMIT 1;')
        .get(parsed.data.calculationDraftId) as any;

      if (!cdraft) {
        return { ok: false, tool: toolName, error: { code: 'CALC_DRAFT_NOT_FOUND', message: 'Calculation draft not found.' } };
      }
      if (cdraft.project_id !== ctx.projectId || cdraft.conversation_id !== ctx.conversationId || cdraft.user_id !== ctx.userId) {
        return { ok: false, tool: toolName, error: { code: 'FORBIDDEN_DRAFT_ACCESS', message: 'Calculation draft belongs to another session.' } };
      }
      if (new Date(cdraft.expires_at).getTime() < Date.now()) {
        return { ok: false, tool: toolName, error: { code: 'DRAFT_EXPIRED', message: 'Calculation draft has expired.' } };
      }

      // Idempotency: never save twice
      if (cdraft.committed_analysis_id) {
        const existingRun = analysisService.getAnalysisRunById(cdraft.committed_analysis_id);
        return {
          ok: true,
          tool: toolName,
          data: {
            analysisRunId: cdraft.committed_analysis_id,
            alreadySaved: true,
            status: existingRun?.resultsSnapshot?.status || existingRun?.status,
          },
        };
      }

      const reqDraft = getRequirementDraftById(cdraft.requirement_draft_id);
      if (!reqDraft || !reqDraft.confirmedAt) {
        return { ok: false, tool: toolName, error: { code: 'USER_CONFIRMATION_REQUIRED', message: 'Draft was not confirmed by user.' } };
      }

      try {
        const savedRun = analysisService.executeAndSaveAnalysis({
          projectId: ctx.projectId!,
          analysisType: 'shaft_static_design',
          parameters: { ...reqDraft.payload, projectId: ctx.projectId! },
          requestedBy: ctx.userId,
          source: 'gemini_copilot_agent',
        });

        db.prepare('UPDATE shaft_calculation_drafts SET committed_analysis_id = ? WHERE id = ?;').run(
          savedRun.id,
          cdraft.id
        );

        return {
          ok: true,
          tool: toolName,
          data: {
            analysisRunId: savedRun.id,
            alreadySaved: false,
            status: savedRun.resultsSnapshot?.status || savedRun.status,
            summary: savedRun.overallSummary,
          },
        };
      } catch (err: any) {
        if (err instanceof UnsupportedEngineeringError) {
          return { ok: false, tool: toolName, error: { code: 'UNSUPPORTED_MODEL', message: err.message } };
        }
        return { ok: false, tool: toolName, error: { code: 'PERSISTENCE_ERROR', message: err?.message || 'Failed to save calculation.' } };
      }
    }

    case 'generate_cad_model': {
      if (!ctx.projectId) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'PROJECT_REQUIRED',
            message: 'Create or select an active project before generating a CAD model.',
          },
        };
      }
      const schema = z.object({
        diameterMm: z.number().finite().positive().max(10000),
        lengthMm: z.number().finite().positive().max(100000),
        analysisRunId: z.string().min(1).optional(),
        provenance: z.enum(['USER_PROVIDED', 'ENGINEERING_SELECTED', 'CONFIRMED_ASSUMPTION']).optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'INPUT_INCOMPLETE',
            message: 'Explicit positive finite diameterMm and lengthMm (in mm) are required to generate a solid circular shaft CAD model.',
          },
        };
      }
      if (!ctx.userConfirmedCadRequest) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'CAD_GENERATION_NOT_CONFIRMED',
            message:
              'Present the proposed solid circular shaft CAD specification (diameterMm, lengthMm, unit: mm, and linked analysisRunId if any) to the user and ask for explicit confirmation before generating the persistent CAD revision.',
          },
        };
      }

      const idempKey = ctx.turnIdempotencyKey
        ? `${ctx.turnIdempotencyKey}:${parsed.data.diameterMm}:${parsed.data.lengthMm}:${parsed.data.analysisRunId || 'none'}`
        : null;
      if (idempKey) {
        const existingIdemp = getIdempotencyRecord<any>('generate_cad_model', ctx.projectId, idempKey);
        if (existingIdemp?.response?.cadModelId) {
          return {
            ok: true,
            tool: toolName,
            data: {
              ...existingIdemp.response,
              alreadyGenerated: true,
            },
          };
        }
      }

      try {
        const model = cadGenerationService.generateShaftCadModelSync({
          projectId: ctx.projectId,
          analysisRunId: parsed.data.analysisRunId || null,
          geometrySpec: {
            geometryType: 'solid_shaft',
            unit: 'mm',
            sections: [
              {
                sectionId: 'sec-1',
                diameterMm: parsed.data.diameterMm,
                lengthMm: parsed.data.lengthMm,
                provenance: parsed.data.provenance || 'USER_PROVIDED',
              },
            ],
          },
          requestedBy: ctx.userId,
        });

        const payload = {
          cadModelId: model.id,
          revisionCode: model.revisionCode,
          projectId: model.projectId,
          analysisRunId: model.analysisRunId || null,
          manualCad: true,
          engineeringVerification: 'NOT_MECHANICALLY_VERIFIED',
          note: MANUAL_CAD_NOTE,
          validationStatus: model.validationStatus,
          kernelVersion: model.kernelVersion,
          volumeMm3: model.volumeMm3,
          boundingBox: model.boundingBox,
          stepDownloadUrl: model.stepDownloadUrl,
          stlDownloadUrl: model.stlDownloadUrl,
          stlFileId: model.stlFileId,
          stlChecksum: model.stlChecksum,
          warnings: model.warnings || [],
          alreadyGenerated: false,
        };

        if (idempKey) {
          recordIdempotencyResult({
            scope: 'generate_cad_model',
            workspaceId: ctx.projectId,
            userId: ctx.userId,
            idempotencyKey: idempKey,
            payload: parsed.data,
            entityId: model.id,
            response: payload,
          });
        }

        return {
          ok: true,
          tool: toolName,
          data: payload,
        };
      } catch (err: any) {
        if (err instanceof CadGenerationError) {
          return {
            ok: false,
            tool: toolName,
            error: {
              code: err.code,
              message: err.message,
            },
          };
        }
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'CAD_GENERATION_FAILED',
            message: err?.message || 'Failed to generate CAD model via OpenCASCADE.',
          },
        };
      }
    }

    case 'generate_engineering_report': {
      const schema = z.object({
        analysisRunId: z.string().min(1),
        format: z.enum(['pdf', 'json', 'both']).optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'analysisRunId is required.' } };
      }
      if (!ctx.userConfirmedReportRequest) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'REPORT_REQUEST_NOT_CONFIRMED',
            message: 'Report generation requires an explicit user request.',
          },
        };
      }

      const run = analysisService.getAnalysisRunById(parsed.data.analysisRunId);
      if (!run || run.projectId !== ctx.projectId) {
        return { ok: false, tool: toolName, error: { code: 'ANALYSIS_NOT_FOUND', message: 'Analysis run not found for this project.' } };
      }

      const saved = reportService.generateAndSaveReportDocuments(ctx.projectId, {
        analysisRunId: run.id,
        generatedBy: ctx.userId,
        aiAssisted: true,
        reportType: 'AI_ASSISTED',
      });

      return {
        ok: true,
        tool: toolName,
        data: {
          reportId: saved.reportId,
          analysisRunId: run.id,
          reportNumber: saved.report.reportNumber,
          pdfDownloadUrl: saved.pdfDownloadUrl,
          jsonDownloadUrl: `${saved.pdfDownloadUrl}?format=json`,
          overallStatus: saved.reportData.verification.overallStatus,
        },
      };
    }

    case 'list_project_calculations': {
      const parsed = listCalculationsSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const limit = parsed.data.limit ?? 20;
      let runs = analysisService.getAnalysisRunsByProject(ctx.projectId!);
      if (parsed.data.analysisType) {
        runs = runs.filter((r: any) => r.analysisType === parsed.data.analysisType);
      }
      const calculations = runs.slice(0, limit).map(summarizeCalculationRun);
      return {
        ok: true,
        tool: toolName,
        data: { projectId: ctx.projectId, count: calculations.length, total: runs.length, calculations },
      };
    }

    case 'list_cad_models': {
      const parsed = listCadModelsSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const models = cadGenerationService.listCadModelsByProject(ctx.projectId!, Boolean(parsed.data.includeArchived));
      return {
        ok: true,
        tool: toolName,
        data: { projectId: ctx.projectId, count: models.length, models: models.map(summarizeCadModel) },
      };
    }

    case 'get_cad_job_status': {
      const parsed = cadJobStatusSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const model = cadGenerationService.getCadModelById(ctx.projectId!, parsed.data.modelId, false);
      if (!model) {
        return { ok: false, tool: toolName, error: { code: 'CAD_MODEL_NOT_FOUND', message: 'CAD model not found for the active project.' } };
      }
      return { ok: true, tool: toolName, data: cadJobStatusPayload(model) };
    }

    case 'generate_cad_from_analysis': {
      const parsed = generateCadFromAnalysisSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      if (!ctx.userConfirmedCadRequest) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'CAD_GENERATION_NOT_CONFIRMED',
            message: 'CAD generation requires explicit user confirmation in the current turn.',
          },
        };
      }
      const idempKey = ctx.turnIdempotencyKey ? `${ctx.turnIdempotencyKey}:${parsed.data.analysisRunId}` : '';
      if (idempKey) {
        const existing = getIdempotencyRecord('generate_cad_from_analysis', ctx.projectId!, idempKey);
        if (existing) {
          return { ok: true, tool: toolName, data: { ...existing.response, alreadyGenerated: true } };
        }
      }
      try {
        let model: CadModelRecord;
        if (parsed.data.wait) {
          const run = analysisService.getAnalysisRunById(parsed.data.analysisRunId);
          if (!run || run.projectId !== ctx.projectId) {
            return { ok: false, tool: toolName, error: { code: 'ANALYSIS_RUN_NOT_FOUND', message: 'Analysis run not found for the active project.' } };
          }
          const derived = deriveGeometrySpecFromAnalysisRun(run);
          model = cadGenerationService.generateShaftCadModelSync({
            projectId: ctx.projectId!,
            geometrySpec: {
              geometryType: 'solid_shaft',
              unit: 'mm',
              sections: derived.sections,
              sourceAnalysisRunId: run.id,
            },
            analysisRunId: parsed.data.analysisRunId,
            requestedBy: ctx.userId,
          });
        } else {
          model = cadGenerationService.startShaftCadModelJobFromAnalysis({
            projectId: ctx.projectId!,
            fromAnalysisRunId: parsed.data.analysisRunId,
            requestedBy: ctx.userId,
          });
        }
        const payload = { ...cadFromAnalysisPayload(model), alreadyGenerated: false };
        if (idempKey) {
          recordIdempotencyResult({
            scope: 'generate_cad_from_analysis',
            workspaceId: ctx.projectId!,
            userId: ctx.userId,
            idempotencyKey: idempKey,
            payload: parsed.data,
            entityId: model.id,
            response: payload,
          });
        }
        return { ok: true, tool: toolName, data: payload };
      } catch (err: any) {
        return mapCadGenerationToolError(toolName, err);
      }
    }

    case 'compare_design_revisions': {
      const parsed = compareRevisionsSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const loadRun = (runId: string) => {
        const run = analysisService.getAnalysisRunById(runId);
        if (!run || run.projectId !== ctx.projectId) return { error: 'ANALYSIS_NOT_FOUND' as const };
        if (run.analysisType !== 'shaft_design') return { error: 'NOT_SHAFT_DESIGN_RUN' as const };
        return { run };
      };
      const left = loadRun(parsed.data.leftRunId);
      if (left.error) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: left.error,
            message:
              left.error === 'ANALYSIS_NOT_FOUND'
                ? `Analysis run ${parsed.data.leftRunId} not found for this project.`
                : `Analysis run ${parsed.data.leftRunId} is not a shaft design calculation.`,
          },
        };
      }
      const right = loadRun(parsed.data.rightRunId);
      if (right.error) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: right.error,
            message:
              right.error === 'ANALYSIS_NOT_FOUND'
                ? `Analysis run ${parsed.data.rightRunId} not found for this project.`
                : `Analysis run ${parsed.data.rightRunId} is not a shaft design calculation.`,
          },
        };
      }
      const comparison = compareShaftDesignResults(
        left.run!.resultsSnapshot as any,
        right.run!.resultsSnapshot as any,
        parsed.data.leftRunId,
        parsed.data.rightRunId
      );
      return { ok: true, tool: toolName, data: comparison };
    }

    case 'get_project_history': {
      const parsed = projectHistorySchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const history = projectHistoryService.getCompleteProjectHistory(ctx.projectId!);
      if (!history) {
        return { ok: false, tool: toolName, error: { code: 'PROJECT_NOT_FOUND', message: 'Project history not found for the active project.' } };
      }
      const limit = parsed.data.limit ?? 20;
      return {
        ok: true,
        tool: toolName,
        data: {
          projectId: ctx.projectId,
          projectName: (history.project as any)?.name ?? null,
          entries: mapHistoryEntries(history.auditLogs, limit),
          summaryCounts: history.summaryCounts,
        },
      };
    }

    default:
      return { ok: false, tool: toolName, error: { code: 'UNKNOWN_TOOL', message: `Unknown tool '${toolName}'.` } };
  }
}

// ============================================================================
// Postgres execution path (Phase 5)
//
// Async mirror of executeMvpShaftTool for Postgres mode. The deterministic
// shaft-static engine calls are identical; only persistence and project /
// material / analysis / CAD / report access go through the PG services.
// The synchronous SQLite executor above is unchanged.
// ============================================================================

function pgMaterialToEngineInput(dbMat: any): ShaftStaticMaterialInput {
  const hasSource = Boolean(dbMat.sourceCitation || dbMat.specification || dbMat.sourceId);
  const verified =
    dbMat.verificationStatus === 'verified' &&
    hasSource &&
    Boolean(dbMat.designation) &&
    Boolean(dbMat.condition);
  return {
    materialId: dbMat.id,
    name: dbMat.name,
    grade: dbMat.designation || undefined,
    condition: dbMat.condition || undefined,
    yieldStrength: dbMat.yieldStrength,
    yieldStrengthUnit: 'MPa',
    provenance: verified ? 'DATABASE_VERIFIED' : 'DATABASE_UNVERIFIED',
    propertyBasis: verified ? 'minimum_specified' : 'typical',
    dataQualityStatus: verified ? 'verified' : 'unverified',
    sourceOrganization: dbMat.sourceOrganization || undefined,
    sourceDocument: dbMat.sourceCitation || dbMat.specification || undefined,
    sourceIdentifier: dbMat.specification || undefined,
  };
}

async function resolveCatalogMaterialForEnginePg(
  matId: string | undefined
): Promise<(id: string) => ShaftStaticMaterialInput | null> {
  if (!matId) return () => null;
  const dbMat = await getMaterialByIdPg(matId);
  const mapped = dbMat ? pgMaterialToEngineInput(dbMat) : null;
  return (id: string) => (id === matId ? mapped : null);
}

export async function getRequirementDraftByIdAsync(draftId: string) {
  return isPostgresEnabled() ? getRequirementDraftByIdPg(draftId) : getRequirementDraftById(draftId);
}

export async function confirmRequirementDraftAsync(params: {
  draftId: string;
  fingerprint: string;
  projectId: string;
  userId: string;
}) {
  return isPostgresEnabled() ? confirmRequirementDraftPg(params) : confirmRequirementDraft(params);
}

export async function executeMvpShaftToolAsync(
  toolName: string,
  rawArgs: Record<string, any>,
  ctx: MvpToolContext
): Promise<{ ok: boolean; tool: string; data?: any; error?: { code: string; message: string } }> {
  if (!isPostgresEnabled()) {
    return executeMvpShaftTool(toolName, rawArgs, ctx);
  }

  if (!MVP_TOOL_NAMES.has(toolName)) {
    return {
      ok: false,
      tool: toolName,
      error: { code: 'UNKNOWN_TOOL', message: `Tool '${toolName}' is not in the MVP allowlist.` },
    };
  }

  if (rawArgs && typeof rawArgs.projectId === 'string' && rawArgs.projectId !== ctx.projectId) {
    return {
      ok: false,
      tool: toolName,
      error: { code: 'PROJECT_ISOLATION_VIOLATION', message: 'Cross-project access denied.' },
    };
  }

  const PROJECT_FREE_TOOLS = new Set(['create_project', 'get_material_properties', 'calculate_power_from_torque_and_speed']);
  if (!PROJECT_FREE_TOOLS.has(toolName) && (!ctx.projectId || !ctx.conversationId)) {
    return {
      ok: false,
      tool: toolName,
      error: {
        code: 'PROJECT_REQUIRED',
        message: 'No active project exists yet. Call create_project first to create and bind a project.',
      },
    };
  }

  switch (toolName) {
    case 'create_project': {
      if (ctx.userRole === 'viewer') {
        return { ok: false, tool: toolName, error: { code: 'FORBIDDEN', message: 'Viewer role cannot create engineering projects.' } };
      }
      const schema = z.object({
        name: z.string().trim().min(2).max(120),
        description: z.string().trim().max(500).optional(),
        componentCategory: z.string().trim().max(80).optional(),
        initialRequirements: z
          .object({
            torqueNm: z.number().finite().nonnegative().optional(),
            rotationalSpeedRpm: z.number().finite().positive().optional(),
            bendingMomentNm: z.number().finite().nonnegative().optional(),
            diameterMm: z.number().finite().positive().optional(),
            requiredSafetyFactor: z.number().finite().positive().optional(),
            materialId: z.string().trim().min(1).max(100).optional(),
          })
          .optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Valid project name (2-120 chars) is required.' } };
      }

      const workspaceId = ctx.workspaceIds[0] || 'ws-default';
      const idempKey = ctx.turnIdempotencyKey?.trim() || undefined;
      const initReqs = parsed.data.initialRequirements || {};
      const cleanParameters: Record<string, any> = {};
      if (initReqs.torqueNm !== undefined) cleanParameters.torque = initReqs.torqueNm;
      if (initReqs.rotationalSpeedRpm !== undefined) cleanParameters.rpm = initReqs.rotationalSpeedRpm;
      if (initReqs.bendingMomentNm !== undefined) cleanParameters.bendingMoment = initReqs.bendingMomentNm;
      if (initReqs.diameterMm !== undefined) cleanParameters.diameter = initReqs.diameterMm;
      if (initReqs.requiredSafetyFactor !== undefined) cleanParameters.safetyFactor = initReqs.requiredSafetyFactor;
      if (initReqs.materialId !== undefined) cleanParameters.materialId = initReqs.materialId;

      let alreadyCreated = false;
      if (idempKey) {
        const existing = await getIdempotencyRecordPg('create_project', workspaceId, idempKey);
        if (existing?.entityId) {
          const existingProj = await getProjectByIdPg(existing.entityId, true);
          if (existingProj) {
            return {
              ok: true,
              tool: toolName,
              data: { projectId: existingProj.id, project: existingProj, alreadyCreated: true, initialRequirementsSaved: cleanParameters },
            };
          }
        }
      }

      const proj = await createProjectPg(
        {
          name: parsed.data.name,
          description: parsed.data.description || `${parsed.data.name} — Shaft engineering project`,
          engineeringCategory: parsed.data.componentCategory || 'Shaft Design',
          type: 'shaft',
          status: 'Active',
          progress: 0,
          parameters: cleanParameters,
          tags: ['shaft', 'copilot'],
          workspaceId,
          ownerId: ctx.userId,
          idempotencyKey: idempKey,
        },
        { id: ctx.userId, workspaceIds: ctx.workspaceIds }
      );
      if (!proj) {
        return { ok: false, tool: toolName, error: { code: 'PROJECT_CREATE_FAILED', message: 'Project creation did not return a project record.' } };
      }
      if (idempKey) {
        await recordIdempotencyResultPg({
          scope: 'create_project',
          workspaceId,
          userId: ctx.userId,
          idempotencyKey: idempKey,
          entityId: proj.id,
          response: { projectId: proj.id },
        });
      }
      await recordAuditEventPg({
        userId: ctx.userId,
        projectId: proj.id,
        actionType: 'PROJECT_CREATED_BY_COPILOT',
        entityType: 'project',
        entityId: proj.id,
        actionSummary: `Created project "${proj.name}" via MVP Copilot`,
        metadata: { initialRequirements: cleanParameters },
        source: 'mvp_copilot',
      });

      return {
        ok: true,
        tool: toolName,
        data: { projectId: proj.id, project: proj, alreadyCreated, initialRequirementsSaved: cleanParameters },
      };
    }

    case 'get_project_context': {
      const project = await getProjectByIdPg(ctx.projectId!);
      if (!project) {
        return { ok: false, tool: toolName, error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found.' } };
      }
      const analyses = (await getProjectAnalysesPg(ctx.projectId!)).slice(0, 5);
      return {
        ok: true,
        tool: toolName,
        data: {
          projectId: project.id,
          name: project.name,
          description: project.description,
          componentCategory: project.type,
          currentParameters: project.parameters || {},
          recentAnalyses: analyses.map((a: any) => ({
            id: a.id,
            analysisType: a.analysisType,
            status: a.resultsSnapshot?.status || a.status,
            isStale: a.isStale ?? a.isOutdated,
            startedAt: a.startedAt,
            summary: a.overallSummary,
          })),
        },
      };
    }

    case 'get_material_properties': {
      const schema = z.object({
        materialId: z.string().min(1).max(100).optional(),
        query: z.string().min(1).max(100).optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Invalid material query arguments.' } };
      }
      if (parsed.data.materialId) {
        const mat = await getMaterialByIdPg(parsed.data.materialId);
        if (mat && !mat.properties) mat.properties = await getMaterialPropertiesPg(mat.id);
        if (!mat) {
          return { ok: false, tool: toolName, error: { code: 'MATERIAL_NOT_FOUND', message: `Material '${parsed.data.materialId}' not found.` } };
        }
        return {
          ok: true,
          tool: toolName,
          data: {
            materialId: mat.id,
            name: mat.name,
            grade: mat.designation,
            condition: mat.condition,
            yieldStrengthMPa: mat.yieldStrength,
            unit: 'MPa',
            ...(() => {
              const snap = buildShaftMaterialSnapshot(mat, mat.properties || []);
              const opt = snap.yieldOptions?.find((o: any) => o.isDesignBasis) || snap.yieldOptions?.[0];
              return {
                propertyBasis: opt ? opt.basis : snap.yieldMissingReason ? 'not_available' : 'unverified',
                passEligible: Boolean(opt?.passEligible),
                yieldProvenanceTier: opt?.provenanceTier ?? null,
                yieldSizeRange: opt?.sizeRange ?? null,
                yieldMissingReason: snap.yieldMissingReason ?? null,
                source: opt?.sourceName || mat.sourceCitation || mat.specification || null,
              };
            })(),
            verificationStatus: mat.verificationStatus || 'unverified',
          },
        };
      }
      const list = await searchMaterialsPg(parsed.data.query);
      return {
        ok: true,
        tool: toolName,
        data: {
          count: list.length,
          materials: list.slice(0, 10).map((m: any) => ({
            materialId: m.id,
            name: m.name,
            grade: m.designation,
            condition: m.condition,
            yieldStrengthMPa: m.yieldStrength,
            verificationStatus: m.verificationStatus || 'unverified',
            source: m.sourceCitation || m.specification || null,
          })),
        },
      };
    }

    case 'search_materials': {
      const parsed = searchMaterialsSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Invalid material search arguments.' } };
      const list = await listMaterialsPg({
        search: parsed.data.query,
        family: parsed.data.family,
        passEligibleOnly: parsed.data.passEligibleOnly,
      });
      const materials: any[] = [];
      for (const m of list.slice(0, 15)) {
        materials.push(shapeMaterialSummary({ ...m, properties: await getMaterialPropertiesPg(m.id) }));
      }
      return {
        ok: true,
        tool: toolName,
        data: {
          count: list.length,
          materials,
          note: 'Yield values carry their basis: only minimum_specified values from verified/manufacturer sources support a PASS verdict.',
        },
      };
    }

    case 'get_material_details': {
      const parsed = materialDetailsSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'materialId is required.' } };
      const mat = await getMaterialPg(parsed.data.materialId);
      if (!mat) return { ok: false, tool: toolName, error: { code: 'MATERIAL_NOT_FOUND', message: `Material '${parsed.data.materialId}' not found.` } };
      return { ok: true, tool: toolName, data: shapeMaterialDetails(mat, mat.properties || [], mat.prices || []) };
    }

    case 'compare_materials': {
      const parsed = compareMaterialsToolSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'materialIds (2-6) are required.' } };
      const candidates: any[] = [];
      for (const id of parsed.data.materialIds) {
        const mat = await getMaterialPg(id);
        if (!mat) return { ok: false, tool: toolName, error: { code: 'MATERIAL_NOT_FOUND', message: `Material '${id}' not found.` } };
        candidates.push({ material: mat, properties: mat.properties || [] });
      }
      return { ok: true, tool: toolName, data: compareMaterials(candidates, parsed.data.propertyKeys) };
    }

    case 'select_material_candidates': {
      const parsed = selectCandidatesSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Invalid selection arguments.' } };
      const req = selectionRequirementsFromArgs(parsed.data, ctx);
      if (req.powerKw === undefined && req.torqueNm === undefined) {
        return { ok: false, tool: toolName, error: { code: 'MISSING_INPUT', message: 'Material selection needs power+speed or torque. Ask the user for the operating load instead of assuming one.' } };
      }
      const all = parsed.data.candidateMaterialIds && parsed.data.candidateMaterialIds.length > 0
        ? (await Promise.all(parsed.data.candidateMaterialIds.map((id) => getMaterialPg(id)))).filter(Boolean)
        : await listMaterialsPg();
      const candidates: any[] = [];
      for (const material of all) {
        candidates.push({ material, properties: material.properties || (await getMaterialPropertiesPg(material.id)) });
      }
      const selection = selectShaftMaterials(candidates, req);
      return { ok: true, tool: toolName, data: shapeSelection(selection) };
    }

    case 'get_project_material': {
      if (!ctx.projectId) return { ok: false, tool: toolName, error: { code: 'NO_ACTIVE_PROJECT', message: 'No active project is bound to this conversation.' } };
      const selection = await getProjectMaterialSelectionPg(ctx.projectId);
      if (!selection) {
        return { ok: true, tool: toolName, data: { assigned: false, note: 'No material is assigned to this project yet.' } };
      }
      return {
        ok: true,
        tool: toolName,
        data: {
          assigned: true,
          materialId: selection.material_id,
          materialName: selection.material_name,
          verificationStatus: selection.verification_status,
          selectedAt: selection.selected_at,
          snapshot: typeof selection.material_snapshot_json === 'string' ? JSON.parse(selection.material_snapshot_json) : selection.material_snapshot_json,
        },
      };
    }

    case 'assign_material_to_project': {
      const parsed = assignMaterialSchema.safeParse(rawArgs || {});
      if (!parsed.success) return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'materialId is required.' } };
      if (!ctx.projectId) return { ok: false, tool: toolName, error: { code: 'NO_ACTIVE_PROJECT', message: 'No active project is bound to this conversation; a material cannot be assigned without one.' } };
      if (!ctx.userConfirmedMaterialAssignment) {
        return { ok: false, tool: toolName, error: { code: 'MATERIAL_ASSIGNMENT_NOT_CONFIRMED', message: 'The user has not clearly chosen this material yet. Present it as a candidate and ask for confirmation before assigning.' } };
      }
      try {
        const result = await selectProjectMaterialPg(ctx.projectId, parsed.data.materialId, ctx.userId);
        return {
          ok: true,
          tool: toolName,
          data: {
            assigned: true,
            materialId: result.materialId,
            materialName: result.materialName,
            verificationStatus: result.verificationStatus,
            snapshot: result.materialSnapshot,
            note: 'Material assigned with its sourced property snapshot. Dependent analyses were marked outdated where the material changed; re-run the shaft analysis to refresh results.',
          },
        };
      } catch (err: any) {
        return { ok: false, tool: toolName, error: { code: 'MATERIAL_ASSIGNMENT_FAILED', message: err?.message || 'Material assignment failed.' } };
      }
    }

    case 'validate_shaft_requirements': {
      const schema = z.object({
        operation: z.enum(['size', 'verify', 'size_and_verify']),
        geometryType: z.string().optional(),
        loadingCondition: z.string().optional(),
        shaftFeatures: z.array(z.string()).optional(),
        requestedAnalyses: z.array(z.string()).optional(),
        torqueValue: z.number().optional(),
        torqueUnit: z.enum(['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft']).optional(),
        bendingMomentValue: z.number().optional(),
        bendingMomentUnit: z.enum(['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft']).optional(),
        diameterValue: z.number().optional(),
        diameterUnit: z.enum(['mm', 'm', 'inch']).optional(),
        rotationalSpeedValue: z.number().optional(),
        rotationalSpeedUnit: z.enum(['RPM', 'rad/s']).optional(),
        powerValue: z.number().optional(),
        powerUnit: z.enum(['W', 'kW', 'hp']).optional(),
        materialId: z.string().optional(),
        explicitYieldStrengthMPa: z.number().optional(),
        explicitMaterialName: z.string().optional(),
        explicitMaterialSource: z.string().optional(),
        requiredSafetyFactor: z.number().optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Malformed requirement arguments.' } };
      }

      const d = parsed.data;
      const engineInput: ShaftStaticInput = {
        projectId: ctx.projectId!,
        mode: d.operation,
        geometryType: d.geometryType,
        loadingCondition: d.loadingCondition,
        shaftFeatures: d.shaftFeatures,
        requestedAnalyses: d.requestedAnalyses,
        torque: d.torqueValue !== undefined ? { value: d.torqueValue, unit: d.torqueUnit || 'N·m' } : undefined,
        bendingMoment:
          d.bendingMomentValue !== undefined ? { value: d.bendingMomentValue, unit: d.bendingMomentUnit || 'N·m' } : undefined,
        diameter: d.diameterValue !== undefined ? { value: d.diameterValue, unit: d.diameterUnit || 'mm' } : undefined,
        rotationalSpeed:
          d.rotationalSpeedValue !== undefined
            ? { value: d.rotationalSpeedValue, unit: d.rotationalSpeedUnit || 'RPM' }
            : undefined,
        power: d.powerValue !== undefined ? { value: d.powerValue, unit: d.powerUnit || 'W' } : undefined,
        materialId: d.materialId,
        material:
          d.explicitYieldStrengthMPa !== undefined
            ? {
                name: d.explicitMaterialName,
                yieldStrength: { value: d.explicitYieldStrengthMPa, unit: 'MPa' },
                sourceDocument: d.explicitMaterialSource,
                dataQualityStatus: 'unverified',
              }
            : undefined,
        requiredSafetyFactor: d.requiredSafetyFactor,
      };

      const resolver = await resolveCatalogMaterialForEnginePg(d.materialId);
      const validation = validateShaftStaticInputs(engineInput, resolver);
      const validationStatus =
        validation.status === 'OK'
          ? 'VALID'
          : validation.status === 'NEEDS_INPUT'
          ? 'NEEDS_INPUT'
          : validation.status === 'UNSUPPORTED'
          ? 'UNSUPPORTED'
          : 'INVALID';

      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const fingerprint = computeRequirementsFingerprint(ctx.requirementsState) ?? computeCanonicalDraftFingerprint(engineInput, validation);
      const fieldProvenance = buildDraftFieldProvenance(d, ctx.requirementsState);

      // Idempotent re-validation (mirrors the SQLite executor): unchanged
      // requirements reuse the existing unconfirmed draft.
      const reusableDraftId = await findReusableRequirementDraftPg({
        conversationId: ctx.conversationId!,
        projectId: ctx.projectId!,
        fingerprint,
        validationStatus,
      });
      if (reusableDraftId) {
        return {
          ok: true,
          tool: toolName,
          data: {
            requirementDraftId: reusableDraftId,
            fingerprint,
            validationStatus,
            awaitingUserConfirmation: validationStatus === 'VALID',
            missingParameters: validation.missingInputs,
            invalidParameters: validation.validationErrors,
            unsupportedReasons: validation.unsupportedReasons,
            warnings: validation.warnings,
            materialProvenance: validation.validated?.material || null,
            normalizedRequirements: validation.validated || null,
            fieldProvenance,
            reusedExistingDraft: true,
          },
        };
      }
      const draftId = `req-${randomUUID().slice(0, 12)}`;

      await insertRequirementDraftPg({
        id: draftId,
        projectId: ctx.projectId!,
        conversationId: ctx.conversationId!,
        userId: ctx.userId,
        operation: d.operation,
        payload: { ...engineInput, fieldProvenance },
        normalized: validation.validated || {},
        materialProvenance: validation.validated?.material || {},
        missing: validation.missingInputs,
        invalid: validation.validationErrors,
        unsupported: validation.unsupportedReasons,
        validationStatus,
        fingerprint,
        expiresAt,
      });

      return {
        ok: true,
        tool: toolName,
        data: {
          requirementDraftId: draftId,
          fingerprint,
          validationStatus,
          awaitingUserConfirmation: validationStatus === 'VALID',
          missingParameters: validation.missingInputs,
          invalidParameters: validation.validationErrors,
          unsupportedReasons: validation.unsupportedReasons,
          warnings: validation.warnings,
          materialProvenance: validation.validated?.material || null,
          normalizedRequirements: validation.validated || null,
          fieldProvenance,
        },
      };
    }

    case 'calculate_power_from_torque_and_speed': {
      const schema = z.object({
        torqueValue: z.number().finite().nonnegative(),
        torqueUnit: z.enum(['N·m', 'Nm', 'N·mm', 'Nmm', 'lb-ft']),
        rotationalSpeedValue: z.number().finite().nonnegative(),
        rotationalSpeedUnit: z.enum(['RPM', 'rad/s']),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'Invalid torque or speed for power calculation.' } };
      }
      const tNorm = normalizeShaftTorqueToNmm('torque', parsed.data.torqueValue, parsed.data.torqueUnit);
      const nNorm = normalizeShaftSpeedToRpm('rotationalSpeed', parsed.data.rotationalSpeedValue, parsed.data.rotationalSpeedUnit);
      const { metrics } = calculatePowerTorqueRelationship(tNorm.internalValue, nNorm.internalValue);
      return { ok: true, tool: toolName, data: { ...metrics, equation: 'P = 2 * pi * n * T / 60' } };
    }

    case 'size_solid_shaft':
    case 'verify_solid_shaft': {
      const schema = z.object({ requirementDraftId: z.string().min(1) });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'requirementDraftId is required.' } };
      }
      const draft = await getRequirementDraftByIdPg(parsed.data.requirementDraftId);
      if (!draft) {
        return { ok: false, tool: toolName, error: { code: 'DRAFT_NOT_FOUND', message: 'Requirement draft not found.' } };
      }
      if (draft.projectId !== ctx.projectId || draft.conversationId !== ctx.conversationId || draft.userId !== ctx.userId) {
        return { ok: false, tool: toolName, error: { code: 'FORBIDDEN_DRAFT_ACCESS', message: 'Draft does not belong to active session.' } };
      }
      if (new Date(draft.expiresAt).getTime() < Date.now()) {
        return { ok: false, tool: toolName, error: { code: 'DRAFT_EXPIRED', message: 'Requirement draft has expired.' } };
      }
      if (draft.validationStatus !== 'VALID') {
        return { ok: false, tool: toolName, error: { code: 'DRAFT_INVALID', message: `Draft status is '${draft.validationStatus}', cannot execute.` } };
      }
      if (!draft.confirmedAt) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'USER_CONFIRMATION_REQUIRED',
            message: 'Explicit user confirmation of the requirements draft is required before running the shaft calculation.',
          },
        };
      }

      const { fieldProvenance: _draftFieldProvenance, ...draftEngineInput } = (draft.payload || {}) as Record<string, any>;
      const payload: ShaftStaticInput = { ...draftEngineInput, projectId: ctx.projectId };
      const resolver = await resolveCatalogMaterialForEnginePg(payload.materialId);
      const result =
        toolName === 'size_solid_shaft'
          ? sizeSolidCircularShaft(payload, resolver)
          : verifySolidCircularShaft(payload, resolver);

      if (result.status === 'UNSUPPORTED') {
        return { ok: false, tool: toolName, error: { code: 'UNSUPPORTED_MODEL', message: result.unsupportedReasons.join(' ') } };
      }
      if (result.status === 'NEEDS_INPUT' || result.status === 'ERROR') {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'CALCULATION_INPUT_ERROR',
            message: result.validationErrors.map((e) => e.message).join(' ') || 'Invalid inputs.',
          },
        };
      }

      const calcDraftId = `cdraft-${randomUUID().slice(0, 12)}`;
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      await insertCalculationDraftPg({
        id: calcDraftId,
        requirementDraftId: draft.id,
        projectId: ctx.projectId!,
        conversationId: ctx.conversationId!,
        userId: ctx.userId,
        solverName: SHAFT_STATIC_SOLVER_NAME,
        solverVersion: SHAFT_STATIC_SOLVER_VERSION,
        result,
        expiresAt,
      });

      return { ok: true, tool: toolName, data: { calculationDraftId: calcDraftId, requirementDraftId: draft.id, result } };
    }

    case 'run_shaft_design': {
      const schema = z.object({
        powerKw: z.number().finite().optional(),
        speedRpm: z.number().finite().optional(),
        torqueNm: z.number().finite().optional(),
        bendingMomentNm: z.number().finite().optional(),
        transverseForceN: z.number().finite().optional(),
        spanMm: z.number().finite().optional(),
        supportModel: z.enum(['simply_supported_central', 'cantilever_end']).optional(),
        axialForceN: z.number().finite().optional(),
        diameterMm: z.number().finite().optional(),
        lengthMm: z.number().finite().optional(),
        sections: z
          .array(z.object({ diameterMm: z.number().finite(), lengthMm: z.number().finite() }))
          .optional(),
        materialId: z.string().trim().min(1).max(100).optional(),
        manualYieldStrengthMPa: z.number().finite().optional(),
        manualUltimateTensileStrengthMPa: z.number().finite().optional(),
        manualElasticModulusGPa: z.number().finite().optional(),
        manualMaterialName: z.string().trim().max(120).optional(),
        targetSafetyFactor: z.number().finite().optional(),
        criterion: z.enum(['von_mises', 'tresca']).optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return {
          ok: false,
          tool: toolName,
          error: { code: 'INPUT_INVALID', message: 'Invalid shaft design arguments; numeric inputs must be finite numbers.' },
        };
      }

      const outcome = await runShaftDesignForProject(
        ctx.projectId as string,
        buildShaftDesignInputFromToolArgs(parsed.data),
        ctx.userId
      );
      const result = outcome.result;
      if (result.status === 'INCOMPLETE') {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'INPUT_INCOMPLETE',
            message: `Missing required inputs: ${result.missingInputs.map((m) => m.parameter).join(', ')}. No values were substituted and nothing was saved.`,
          },
        };
      }
      if (result.status === 'INVALID') {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'INPUT_INVALID',
            message: result.validationErrors.map((e) => e.message).join(' ') || 'Invalid shaft design inputs.',
          },
        };
      }
      return {
        ok: true,
        tool: toolName,
        data: {
          status: result.status,
          saved: outcome.saved,
          runId: outcome.run?.id ?? null,
          analysisRunId: outcome.run?.id ?? null,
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
          warnings: result.warnings,
          limitations: result.limitations,
        },
      };
    }

    case 'save_calculation_result': {
      const schema = z.object({ calculationDraftId: z.string().min(1) });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'calculationDraftId is required.' } };
      }

      const cdraft = await getCalculationDraftPg(parsed.data.calculationDraftId);
      if (!cdraft) {
        return { ok: false, tool: toolName, error: { code: 'CALC_DRAFT_NOT_FOUND', message: 'Calculation draft not found.' } };
      }
      if (cdraft.project_id !== ctx.projectId || cdraft.conversation_id !== ctx.conversationId || cdraft.user_id !== ctx.userId) {
        return { ok: false, tool: toolName, error: { code: 'FORBIDDEN_DRAFT_ACCESS', message: 'Calculation draft belongs to another session.' } };
      }
      if (new Date(cdraft.expires_at).getTime() < Date.now()) {
        return { ok: false, tool: toolName, error: { code: 'DRAFT_EXPIRED', message: 'Calculation draft has expired.' } };
      }

      if (cdraft.committed_analysis_id) {
        const existingRun = await getAnalysisRunByIdPg(cdraft.committed_analysis_id);
        return {
          ok: true,
          tool: toolName,
          data: {
            analysisRunId: cdraft.committed_analysis_id,
            alreadySaved: true,
            status: existingRun?.resultsSnapshot?.status || existingRun?.status,
          },
        };
      }

      const reqDraft = await getRequirementDraftByIdPg(cdraft.requirement_draft_id);
      if (!reqDraft || !reqDraft.confirmedAt) {
        return { ok: false, tool: toolName, error: { code: 'USER_CONFIRMATION_REQUIRED', message: 'Draft was not confirmed by user.' } };
      }

      try {
        const savedRun = await executeAndSaveAnalysisPg({
          projectId: ctx.projectId!,
          analysisType: 'shaft_static_design',
          parameters: { ...reqDraft.payload, projectId: ctx.projectId! },
          requestedBy: ctx.userId,
          source: 'gemini_copilot_agent',
        } as any);

        await markCalculationDraftCommittedPg(cdraft.id, savedRun.id);

        return {
          ok: true,
          tool: toolName,
          data: {
            analysisRunId: savedRun.id,
            alreadySaved: false,
            status: savedRun.resultsSnapshot?.status || savedRun.status,
            summary: savedRun.overallSummary,
          },
        };
      } catch (err: any) {
        if (err instanceof UnsupportedEngineeringError) {
          return { ok: false, tool: toolName, error: { code: 'UNSUPPORTED_MODEL', message: err.message } };
        }
        return { ok: false, tool: toolName, error: { code: 'PERSISTENCE_ERROR', message: err?.message || 'Failed to save calculation.' } };
      }
    }

    case 'generate_cad_model': {
      if (!ctx.projectId) {
        return { ok: false, tool: toolName, error: { code: 'PROJECT_REQUIRED', message: 'Create or select an active project before generating a CAD model.' } };
      }
      const schema = z.object({
        diameterMm: z.number().finite().positive().max(10000),
        lengthMm: z.number().finite().positive().max(100000),
        analysisRunId: z.string().min(1).optional(),
        provenance: z.enum(['USER_PROVIDED', 'ENGINEERING_SELECTED', 'CONFIRMED_ASSUMPTION']).optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'INPUT_INCOMPLETE',
            message: 'Explicit positive finite diameterMm and lengthMm (in mm) are required to generate a solid circular shaft CAD model.',
          },
        };
      }
      if (!ctx.userConfirmedCadRequest) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'CAD_GENERATION_NOT_CONFIRMED',
            message:
              'Present the proposed solid circular shaft CAD specification (diameterMm, lengthMm, unit: mm, and linked analysisRunId if any) to the user and ask for explicit confirmation before generating the persistent CAD revision.',
          },
        };
      }

      const idempKey = ctx.turnIdempotencyKey
        ? `${ctx.turnIdempotencyKey}:${parsed.data.diameterMm}:${parsed.data.lengthMm}:${parsed.data.analysisRunId || 'none'}`
        : null;
      if (idempKey) {
        const existingIdemp = await getIdempotencyRecordPg<any>('generate_cad_model', ctx.projectId, idempKey);
        if (existingIdemp?.response?.cadModelId) {
          return { ok: true, tool: toolName, data: { ...existingIdemp.response, alreadyGenerated: true } };
        }
      }

      try {
        const model: any = await generateShaftCadModelPg({
          projectId: ctx.projectId,
          analysisRunId: parsed.data.analysisRunId || null,
          geometrySpec: {
            geometryType: 'solid_shaft',
            unit: 'mm',
            sections: [
              {
                sectionId: 'sec-1',
                diameterMm: parsed.data.diameterMm,
                lengthMm: parsed.data.lengthMm,
                provenance: parsed.data.provenance || 'USER_PROVIDED',
              },
            ],
          } as any,
          requestedBy: ctx.userId,
        });

        const payload = {
          cadModelId: model.id,
          revisionCode: model.revisionCode,
          projectId: model.projectId,
          analysisRunId: model.analysisRunId || null,
          manualCad: true,
          engineeringVerification: 'NOT_MECHANICALLY_VERIFIED',
          note: MANUAL_CAD_NOTE,
          validationStatus: model.validationStatus,
          kernelVersion: model.kernelVersion,
          volumeMm3: model.volumeMm3,
          boundingBox: model.boundingBox,
          stepDownloadUrl: model.stepDownloadUrl,
          stlDownloadUrl: model.stlDownloadUrl,
          stlFileId: model.stlFileId,
          stlChecksum: model.stlChecksum,
          warnings: model.warnings || [],
          alreadyGenerated: false,
        };

        if (idempKey) {
          await recordIdempotencyResultPg({
            scope: 'generate_cad_model',
            workspaceId: ctx.projectId,
            userId: ctx.userId,
            idempotencyKey: idempKey,
            entityId: model.id,
            response: payload,
          });
        }

        return { ok: true, tool: toolName, data: payload };
      } catch (err: any) {
        if (err instanceof CadGenerationError) {
          return { ok: false, tool: toolName, error: { code: err.code, message: err.message } };
        }
        return { ok: false, tool: toolName, error: { code: 'CAD_GENERATION_FAILED', message: err?.message || 'Failed to generate CAD model via OpenCASCADE.' } };
      }
    }

    case 'generate_engineering_report': {
      const schema = z.object({
        analysisRunId: z.string().min(1),
        format: z.enum(['pdf', 'json', 'both']).optional(),
      });
      const parsed = schema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return { ok: false, tool: toolName, error: { code: 'INVALID_ARGUMENTS', message: 'analysisRunId is required.' } };
      }
      if (!ctx.userConfirmedReportRequest) {
        return { ok: false, tool: toolName, error: { code: 'REPORT_REQUEST_NOT_CONFIRMED', message: 'Report generation requires an explicit user request.' } };
      }

      const run = await getAnalysisRunByIdPg(parsed.data.analysisRunId);
      if (!run || run.projectId !== ctx.projectId) {
        return { ok: false, tool: toolName, error: { code: 'ANALYSIS_NOT_FOUND', message: 'Analysis run not found for this project.' } };
      }

      const saved: any = await generateReportPg(ctx.projectId, {
        analysisRunId: run.id,
        generatedBy: ctx.userId,
        aiAssisted: true,
      });

      return {
        ok: true,
        tool: toolName,
        data: {
          reportId: saved.reportId,
          analysisRunId: run.id,
          reportNumber: saved.report.reportNumber,
          pdfDownloadUrl: saved.pdfDownloadUrl,
          jsonDownloadUrl: `${saved.pdfDownloadUrl}?format=json`,
          overallStatus: saved.reportData.verification.overallStatus,
        },
      };
    }

    case 'list_project_calculations': {
      const parsed = listCalculationsSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const limit = parsed.data.limit ?? 20;
      let runs = await getProjectAnalysesPg(ctx.projectId!);
      if (parsed.data.analysisType) {
        runs = runs.filter((r: any) => r.analysisType === parsed.data.analysisType);
      }
      const calculations = runs.slice(0, limit).map(summarizeCalculationRun);
      return {
        ok: true,
        tool: toolName,
        data: { projectId: ctx.projectId, count: calculations.length, total: runs.length, calculations },
      };
    }

    case 'list_cad_models': {
      const parsed = listCadModelsSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const models = await listCadModelsPg(ctx.projectId!, Boolean(parsed.data.includeArchived));
      return {
        ok: true,
        tool: toolName,
        data: { projectId: ctx.projectId, count: models.length, models: models.map(summarizeCadModel) },
      };
    }

    case 'get_cad_job_status': {
      const parsed = cadJobStatusSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const model = await getCadModelPg(ctx.projectId!, parsed.data.modelId, false);
      if (!model) {
        return { ok: false, tool: toolName, error: { code: 'CAD_MODEL_NOT_FOUND', message: 'CAD model not found for the active project.' } };
      }
      return { ok: true, tool: toolName, data: cadJobStatusPayload(model) };
    }

    case 'generate_cad_from_analysis': {
      const parsed = generateCadFromAnalysisSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      if (!ctx.userConfirmedCadRequest) {
        return {
          ok: false,
          tool: toolName,
          error: {
            code: 'CAD_GENERATION_NOT_CONFIRMED',
            message: 'CAD generation requires explicit user confirmation in the current turn.',
          },
        };
      }
      const idempKey = ctx.turnIdempotencyKey ? `${ctx.turnIdempotencyKey}:${parsed.data.analysisRunId}` : '';
      if (idempKey) {
        const existing = await getIdempotencyRecordPg('generate_cad_from_analysis', ctx.projectId!, idempKey);
        if (existing) {
          return { ok: true, tool: toolName, data: { ...existing.response, alreadyGenerated: true } };
        }
      }
      try {
        const model = parsed.data.wait
          ? await generateShaftCadModelFromAnalysisPg({
              projectId: ctx.projectId!,
              fromAnalysisRunId: parsed.data.analysisRunId,
              requestedBy: ctx.userId,
            })
          : await startShaftCadModelJobFromAnalysisPg({
              projectId: ctx.projectId!,
              fromAnalysisRunId: parsed.data.analysisRunId,
              requestedBy: ctx.userId,
            });
        const payload = { ...cadFromAnalysisPayload(model), alreadyGenerated: false };
        if (idempKey) {
          await recordIdempotencyResultPg({
            scope: 'generate_cad_from_analysis',
            workspaceId: ctx.projectId!,
            userId: ctx.userId,
            idempotencyKey: idempKey,
            entityId: model.id,
            response: payload,
          });
        }
        return { ok: true, tool: toolName, data: payload };
      } catch (err: any) {
        return mapCadGenerationToolError(toolName, err);
      }
    }

    case 'compare_design_revisions': {
      const parsed = compareRevisionsSchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      try {
        const comparison = await compareShaftDesignRuns(ctx.projectId!, parsed.data.leftRunId, parsed.data.rightRunId);
        return { ok: true, tool: toolName, data: comparison };
      } catch (err: any) {
        const message = String(err?.message || 'Failed to compare design revisions.');
        const code = message.includes('not a shaft design')
          ? 'NOT_SHAFT_DESIGN_RUN'
          : message.includes('not found')
            ? 'ANALYSIS_NOT_FOUND'
            : 'COMPARE_FAILED';
        return { ok: false, tool: toolName, error: { code, message } };
      }
    }

    case 'get_project_history': {
      const parsed = projectHistorySchema.safeParse(rawArgs || {});
      if (!parsed.success) {
        return invalidArguments(toolName, parsed.error.issues.map((e: any) => e.message).join('; '));
      }
      const history = await getProjectHistoryPg(ctx.projectId!);
      if (!history) {
        return { ok: false, tool: toolName, error: { code: 'PROJECT_NOT_FOUND', message: 'Project history not found for the active project.' } };
      }
      const limit = parsed.data.limit ?? 20;
      return {
        ok: true,
        tool: toolName,
        data: {
          projectId: ctx.projectId,
          projectName: (history.project as any)?.name ?? null,
          entries: mapHistoryEntries(history.auditLogs, limit),
          summaryCounts: history.summaryCounts,
        },
      };
    }

    default:
      return { ok: false, tool: toolName, error: { code: 'UNKNOWN_TOOL', message: `Unknown tool '${toolName}'.` } };
  }
}
