import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { getProjectById } from './projectService.js';
import { analysisService } from './analysisService.js';
import { fileStorageService } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';
import { resourceService } from './resourceService.js';
import { buildMaterialSnapshot, materialIntelligence, normalizeAnalysisMaterialSnapshot } from './materialIntelligence.js';
import {
  generateShaftViaOcpWorker,
  generateShaftViaOcpWorkerSync,
  type OcpShaftGenerationResponse,
} from './cadProcessors/ocpBridge.js';
import {
  validateShaftFeatureModel,
  type ShaftFeature,
  type ShaftFeatureModel,
  type FeatureConstraintViolation,
} from '../../src/engineering/cad/shaftFeatureModel.ts';

export type GeometryDimensionProvenance =
  | 'USER_PROVIDED'
  | 'IMPORTED'
  | 'CONFIRMED_ASSUMPTION'
  | 'ENGINEERING_SELECTED';

export interface ShaftSectionSpecification {
  sectionId?: string;
  role?: 'bearing_seat' | 'main_body' | 'gear_seat' | 'journal' | 'overhang';
  diameterMm: number;
  lengthMm: number;
  provenance: GeometryDimensionProvenance;
}

export interface ShaftGeometrySpecification {
  schemaVersion?: number;
  geometryType: 'solid_shaft';
  axis?: 'X';
  unit: 'mm';
  sections: ShaftSectionSpecification[];
  features?: ShaftFeature[];
  engineeringReferences?: {
    keyAnalysisIds?: string[];
    bearingReferences?: string[];
    toleranceReferences?: string[];
    fitAnalysisIds?: string[];
  };
  sourceAnalysisRunId: string;
}

export type CadJobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SUPERSEDED';

export interface CadChangedParameters {
  initial?: boolean;
  sections: Array<{ index: number; field: 'diameterMm' | 'lengthMm'; from: number | null; to: number | null }>;
  sectionCountChanged: boolean;
  featuresAdded: number;
  featuresRemoved: number;
  sourceAnalysisRunIdChanged: boolean;
  previousRevisionCode: string | null;
}

export interface CadModelRecord {
  id: string;
  projectId: string;
  componentId: string | null;
  analysisRunId: string;
  projectVersionId: string | null;
  revisionCode: string;
  modelFormat: 'STEP';
  geometryType: 'solid_shaft';
  geometrySpec: ShaftGeometrySpecification;
  fileId: string;
  tessellationFileId: string;
  checksum: string;
  stlFileId: string | null;
  stlChecksum: string | null;
  validationStatus: 'VALIDATED' | 'FAILED' | 'PENDING';
  validationReport: Record<string, any>;
  kernelVersion: string;
  volumeMm3: number;
  boundingBox: Record<string, any>;
  status: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  stepDownloadUrl: string;
  stlDownloadUrl: string | null;
  warnings?: string[];
  tessellationPayload?: any;
  jobStatus: CadJobStatus;
  jobError: string | null;
  jobSequence: number;
  changedParameters: CadChangedParameters | null;
  sourceCalculationVersion: string | null;
  archivedAt: string | null;
  // Phase 6: assigned engineering material (geometry remains material-agnostic;
  // assignment never implies FEA/stress simulation).
  materialId: string | null;
  materialSnapshot: Record<string, any> | null;
}

export class CadGenerationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly missingFields?: Array<{ field: string; expectedUnit: string; reason: string }>;
  public readonly violations?: FeatureConstraintViolation[];

  constructor(
    code: string,
    statusCode: number,
    message: string,
    missingFields?: Array<{ field: string; expectedUnit: string; reason: string }>,
    violations?: FeatureConstraintViolation[]
  ) {
    super(message);
    this.name = 'CadGenerationError';
    this.code = code;
    this.statusCode = statusCode;
    this.missingFields = missingFields;
    this.violations = violations;
  }

  public toJSON() {
    return {
      error: this.message,
      code: this.code,
      ...(this.missingFields ? { missingFields: this.missingFields } : {}),
      ...(this.violations ? { violations: this.violations } : {}),
    };
  }
}

export interface AnalysisRunLike {
  id: string;
  projectId?: string;
  analysisType?: string;
  status?: string;
  calculationEngineVersion?: string;
  engineVersion?: string;
  overallSummary?: string | null;
  startedAt?: string;
  createdAt?: string;
  inputsSnapshot?: Record<string, any>;
  resultsSnapshot?: Record<string, any>;
}

export interface DerivedGeometrySpec {
  sections: ShaftSectionSpecification[];
  sourceAnalysisRunId: string;
  sourceCalculationVersion: string | null;
  derivationNotes: string[];
}

function quantityToMm(value: any): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value && typeof value === 'object' && typeof value.value === 'number') {
    const unit = String(value.unit || 'mm').toLowerCase();
    if (unit === 'mm') return value.value;
    if (unit === 'm') return value.value * 1000;
    if (unit === 'cm') return value.value * 10;
    return null;
  }
  return null;
}

function positiveMm(value: any): number | null {
  const mm = quantityToMm(value);
  return mm !== null && mm > 0 ? mm : null;
}

/**
 * Derives CAD section geometry from a saved analysis run. Never invents a
 * diameter: shaft_design runs contribute their evaluated sections or their
 * selected/standardized diameter with the input length; shaft_static runs
 * contribute their selected (evaluated) diameter — a theoretical minimum
 * alone is not a design diameter and yields INPUT_INCOMPLETE.
 */
export function deriveGeometrySpecFromAnalysisRun(run: AnalysisRunLike | null | undefined): DerivedGeometrySpec {
  if (!run || !run.id) {
    throw new CadGenerationError('ANALYSIS_RUN_NOT_FOUND', 404, 'Analysis run was not found.');
  }
  if (run.status === 'fail' || run.status === 'error') {
    throw new CadGenerationError(
      'CALCULATION_FAILED',
      400,
      `Cannot derive CAD geometry from failed analysis run '${run.id}' (status: ${run.status}).`
    );
  }
  const results = run.resultsSnapshot || {};
  const inputs = run.inputsSnapshot || {};
  const sourceCalculationVersion =
    run.calculationEngineVersion || run.engineVersion || results.version || results.solverVersion || null;
  const notes: string[] = [];

  if (run.analysisType === 'shaft_design') {
    // Evaluated sections from the result carry the diameters the engine
    // actually verified, with lengths when provided.
    const resultSections = Array.isArray(results.sections) ? results.sections : [];
    const usableResultSections = resultSections.filter(
      (s: any) => positiveMm(s?.diameterMm) !== null && positiveMm(s?.lengthMm) !== null
    );
    if (resultSections.length > 0 && usableResultSections.length === resultSections.length) {
      notes.push('Sections taken from the shaft_design evaluated section results.');
      return {
        sections: usableResultSections.map((s: any, i: number) => ({
          sectionId: s.sectionId || `sec-${i + 1}`,
          diameterMm: positiveMm(s.diameterMm)!,
          lengthMm: positiveMm(s.lengthMm)!,
          provenance: 'ENGINEERING_SELECTED' as const,
        })),
        sourceAnalysisRunId: run.id,
        sourceCalculationVersion,
        derivationNotes: notes,
      };
    }

    const inputSections = Array.isArray(inputs.geometry?.sections) ? inputs.geometry.sections : [];
    const usableInputSections = inputSections.filter(
      (s: any) => positiveMm(s?.diameter) !== null && positiveMm(s?.length) !== null
    );
    if (inputSections.length > 0 && usableInputSections.length === inputSections.length) {
      notes.push('Sections taken from the shaft_design input geometry (evaluated by the engine).');
      return {
        sections: usableInputSections.map((s: any, i: number) => ({
          sectionId: s.id || `sec-${i + 1}`,
          diameterMm: positiveMm(s.diameter)!,
          lengthMm: positiveMm(s.length)!,
          provenance: 'ENGINEERING_SELECTED' as const,
        })),
        sourceAnalysisRunId: run.id,
        sourceCalculationVersion,
        derivationNotes: notes,
      };
    }

    const diameter =
      positiveMm(results.diameters?.selectedMm) ??
      positiveMm(results.diameters?.standardizedMm) ??
      positiveMm(inputs.requirements?.selectedDiameter);
    const length = positiveMm(inputs.geometry?.length) ?? positiveMm(inputs.geometry?.lengthMm);
    if (diameter === null || length === null) {
      throw new CadGenerationError(
        'INPUT_INCOMPLETE',
        400,
        `Analysis run '${run.id}' does not carry a selected/standardized diameter and shaft length to derive CAD geometry from.`,
        [
          ...(diameter === null
            ? [{ field: 'diameters.selectedMm', expectedUnit: 'mm', reason: 'A selected or standardized design diameter is required; the theoretical minimum is not a design diameter.' }]
            : []),
          ...(length === null
            ? [{ field: 'geometry.length', expectedUnit: 'mm', reason: 'The shaft length from the analysis inputs is required.' }]
            : []),
        ]
      );
    }
    notes.push(
      results.diameters?.selectedMm
        ? 'Single section from the shaft_design selected diameter and input length.'
        : 'Single section from the shaft_design standardized diameter and input length.'
    );
    return {
      sections: [{ sectionId: 'sec-1', diameterMm: diameter, lengthMm: length, provenance: 'ENGINEERING_SELECTED' }],
      sourceAnalysisRunId: run.id,
      sourceCalculationVersion,
      derivationNotes: notes,
    };
  }

  if (run.analysisType === 'shaft_static_design') {
    const diameter =
      positiveMm(results.selectedDiameterMm) ?? positiveMm(results.verifiedDiameterMm) ?? positiveMm(results.normalizedInputs?.diameterMm);
    const length =
      positiveMm(inputs.lengthMm) ??
      positiveMm(inputs.length) ??
      positiveMm(inputs.geometry?.length) ??
      positiveMm(results.normalizedInputs?.lengthMm);
    if (diameter === null) {
      throw new CadGenerationError(
        'INPUT_INCOMPLETE',
        400,
        `Analysis run '${run.id}' has no selected/evaluated diameter (only a theoretical minimum may exist). A selected design diameter is required before CAD generation.`,
        [{ field: 'selectedDiameterMm', expectedUnit: 'mm', reason: 'Select a design diameter in the shaft analysis; the theoretical minimum alone is not a design diameter.' }]
      );
    }
    if (length === null) {
      throw new CadGenerationError(
        'INPUT_INCOMPLETE',
        400,
        `Analysis run '${run.id}' does not carry a shaft length to derive CAD geometry from.`,
        [{ field: 'lengthMm', expectedUnit: 'mm', reason: 'The shaft length from the analysis inputs is required.' }]
      );
    }
    notes.push('Single section from the shaft_static selected diameter and input length.');
    return {
      sections: [{ sectionId: 'sec-1', diameterMm: diameter, lengthMm: length, provenance: 'ENGINEERING_SELECTED' }],
      sourceAnalysisRunId: run.id,
      sourceCalculationVersion,
      derivationNotes: notes,
    };
  }

  throw new CadGenerationError(
    'INPUT_INCOMPLETE',
    400,
    `Analysis run '${run.id}' (type '${run.analysisType || 'unknown'}') cannot supply shaft CAD dimensions. Run a shaft_design or shaft_static_design analysis first.`
  );
}

export function computeChangedParameters(
  previous: { geometrySpec?: ShaftGeometrySpecification; analysisRunId?: string; revisionCode?: string } | null,
  nextSpec: ShaftGeometrySpecification,
  nextAnalysisRunId: string | null
): CadChangedParameters {
  if (!previous || !previous.geometrySpec) {
    return {
      initial: true,
      sections: [],
      sectionCountChanged: false,
      featuresAdded: (nextSpec.features || []).length,
      featuresRemoved: 0,
      sourceAnalysisRunIdChanged: false,
      previousRevisionCode: null,
    };
  }
  const prevSections = previous.geometrySpec.sections || [];
  const nextSections = nextSpec.sections || [];
  const changes: CadChangedParameters['sections'] = [];
  const maxLen = Math.max(prevSections.length, nextSections.length);
  for (let i = 0; i < maxLen; i++) {
    const prev = prevSections[i];
    const next = nextSections[i];
    if (prev && next) {
      if (prev.diameterMm !== next.diameterMm) {
        changes.push({ index: i, field: 'diameterMm', from: prev.diameterMm, to: next.diameterMm });
      }
      if (prev.lengthMm !== next.lengthMm) {
        changes.push({ index: i, field: 'lengthMm', from: prev.lengthMm, to: next.lengthMm });
      }
    } else if (next) {
      changes.push({ index: i, field: 'diameterMm', from: null, to: next.diameterMm });
      changes.push({ index: i, field: 'lengthMm', from: null, to: next.lengthMm });
    } else if (prev) {
      changes.push({ index: i, field: 'diameterMm', from: prev.diameterMm, to: null });
      changes.push({ index: i, field: 'lengthMm', from: prev.lengthMm, to: null });
    }
  }
  const prevFeatureIds = new Set((previous.geometrySpec.features || []).map((f: any) => f.featureId));
  const nextFeatureIds = new Set((nextSpec.features || []).map((f: any) => f.featureId));
  return {
    sections: changes,
    sectionCountChanged: prevSections.length !== nextSections.length,
    featuresAdded: [...nextFeatureIds].filter((id) => !prevFeatureIds.has(id)).length,
    featuresRemoved: [...prevFeatureIds].filter((id) => !nextFeatureIds.has(id)).length,
    sourceAnalysisRunIdChanged: (previous.analysisRunId || '') !== (nextAnalysisRunId || ''),
    previousRevisionCode: previous.revisionCode || null,
  };
}

const ALLOWED_PROVENANCE = new Set<string>([
  'USER_PROVIDED',
  'IMPORTED',
  'CONFIRMED_ASSUMPTION',
  'ENGINEERING_SELECTED',
]);

export class CadGenerationService {
  private get db(): DatabaseSync {
    return getDb();
  }

  private mapRow(row: any): CadModelRecord {
    let geometrySpec: ShaftGeometrySpecification = {
      geometryType: 'solid_shaft',
      unit: 'mm',
      sections: [],
      sourceAnalysisRunId: row.analysis_run_id || '',
    };
    let validationReport: Record<string, any> = {};
    let boundingBox: Record<string, any> = {};
    try {
      geometrySpec = typeof row.geometry_spec === 'string' ? JSON.parse(row.geometry_spec) : row.geometry_spec || geometrySpec;
    } catch {}
    try {
      validationReport = typeof row.validation_report === 'string' ? JSON.parse(row.validation_report) : row.validation_report || {};
    } catch {}
    try {
      boundingBox = typeof row.bounding_box === 'string' ? JSON.parse(row.bounding_box) : row.bounding_box || {};
    } catch {}

    return {
      id: row.id,
      projectId: row.project_id,
      componentId: row.component_id || null,
      analysisRunId: row.analysis_run_id || '',
      projectVersionId: row.project_version_id || null,
      revisionCode: row.revision_code || 'CAD-REV-1',
      modelFormat: (row.model_format || 'STEP') as 'STEP',
      geometryType: (row.geometry_type || 'solid_shaft') as 'solid_shaft',
      geometrySpec,
      fileId: row.file_id || '',
      tessellationFileId: row.tessellation_file_id || '',
      checksum: row.checksum || '',
      stlFileId: row.stl_file_id || validationReport.stlFileId || null,
      stlChecksum: row.stl_checksum || validationReport.stlChecksum || validationReport.stlExport?.checksum || null,
      validationStatus: (row.validation_status || 'PENDING') as 'VALIDATED' | 'FAILED' | 'PENDING',
      validationReport,
      kernelVersion: row.kernel_version || 'OCP',
      volumeMm3: Number(row.volume_mm3) || 0,
      boundingBox,
      status: row.status || 'ACTIVE',
      createdBy: row.created_by || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      stepDownloadUrl: `/api/projects/${row.project_id}/cad-models/${row.id}/step`,
      stlDownloadUrl:
        row.stl_file_id || validationReport.stlFileId
          ? `/api/projects/${row.project_id}/cad-models/${row.id}/stl`
          : null,
      jobStatus: (row.job_status || 'SUCCEEDED') as CadJobStatus,
      jobError: row.job_error || null,
      jobSequence: Number(row.job_sequence) || 0,
      changedParameters: (() => {
        try {
          return row.changed_parameters
            ? typeof row.changed_parameters === 'string'
              ? JSON.parse(row.changed_parameters)
              : row.changed_parameters
            : null;
        } catch {
          return null;
        }
      })(),
      sourceCalculationVersion: row.source_calculation_version || null,
      archivedAt: row.archived_at || null,
      materialId: row.material_id || null,
      materialSnapshot: (() => {
        try {
          return row.material_snapshot_json
            ? typeof row.material_snapshot_json === 'string'
              ? JSON.parse(row.material_snapshot_json)
              : row.material_snapshot_json
            : null;
        } catch {
          return null;
        }
      })(),
    };
  }

  private validateAndPrepareGeneration(input: {
    projectId: string;
    analysisRunId?: string | null;
    componentId?: string | null;
    geometrySpec?: Partial<ShaftGeometrySpecification>;
    requestedBy?: string;
  }) {
    const project = getProjectById(input.projectId);
    if (!project) {
      throw new CadGenerationError('PROJECT_NOT_FOUND', 404, `Project '${input.projectId}' not found.`);
    }

    const analysisRunId = input.analysisRunId?.trim() || null;
    let run: ReturnType<typeof analysisService.getAnalysisRunById> | null = null;
    if (analysisRunId) {
      run = analysisService.getAnalysisRunById(analysisRunId);
      if (!run || run.projectId !== input.projectId) {
        throw new CadGenerationError(
          'ANALYSIS_RUN_NOT_FOUND',
          404,
          `Analysis run '${analysisRunId}' was not found for project '${input.projectId}'.`
        );
      }

      if (run.status === 'fail' || run.status === 'error') {
        throw new CadGenerationError(
          'CALCULATION_FAILED',
          400,
          `Cannot generate authoritative CAD model from failed analysis run '${analysisRunId}' (status: ${run.status}). Revise design parameters and re-run analysis first.`
        );
      }

      if (!run.inputsSnapshot || !run.resultsSnapshot || Object.keys(run.resultsSnapshot).length === 0) {
        throw new CadGenerationError(
          'INPUT_INCOMPLETE',
          400,
          `Analysis run '${analysisRunId}' does not contain complete persisted calculation snapshots.`
        );
      }
    }

    return this.prepareGeometrySpec(input, project, run);
  }

  /**
   * Validates a shaft geometry specification against an already-loaded
   * project and (optional) analysis run. Shared by the SQLite path and
   * the Postgres path, which load project/run from their own stores.
   */
  public prepareGeometrySpec(
    input: {
      projectId: string;
      analysisRunId?: string | null;
      componentId?: string | null;
      geometrySpec?: Partial<ShaftGeometrySpecification>;
      requestedBy?: string;
    },
    project: any,
    run: any | null
  ) {
    const analysisRunId = input.analysisRunId?.trim() || null;
    const spec = input.geometrySpec;
    if (!spec || spec.geometryType !== 'solid_shaft' || (spec.unit && spec.unit !== 'mm')) {
      throw new CadGenerationError(
        'INPUT_INCOMPLETE',
        400,
        'Valid ShaftGeometrySpecification with geometryType="solid_shaft" and unit="mm" is required.',
        [{ field: 'geometrySpec', expectedUnit: 'mm', reason: 'Confirmed shaft geometry specification is required.' }]
      );
    }

    if (!Array.isArray(spec.sections) || spec.sections.length === 0) {
      throw new CadGenerationError(
        'INPUT_INCOMPLETE',
        400,
        'At least one confirmed cylindrical shaft section (diameterMm, lengthMm, provenance) is required.',
        [
          { field: 'sections[].diameterMm', expectedUnit: 'mm', reason: 'Confirmed nominal section diameter is required.' },
          { field: 'sections[].lengthMm', expectedUnit: 'mm', reason: 'Confirmed section axial length is required.' },
        ]
      );
    }

    const missingFields: Array<{ field: string; expectedUnit: string; reason: string }> = [];
    const validatedSections: ShaftSectionSpecification[] = [];
    const warnings: string[] = [];
    if (!run) {
      warnings.push(
        'No linked static strength analysis run was provided. This CAD model is geometrically validated (OpenCASCADE B-Rep), NOT mechanically verified for strength, fatigue, or manufacturability.'
      );
    }
    const minRequiredDia = Number(
      run?.resultsSnapshot?.minRequiredDiameterMm ??
        run?.resultsSnapshot?.diameters?.theoreticalMinimumMm ??
        run?.resultsSnapshot?.theoreticalMinDiameterMm
    );

    for (let i = 0; i < spec.sections.length; i++) {
      const s = spec.sections[i] as any;
      if (!s || typeof s.diameterMm !== 'number' || !Number.isFinite(s.diameterMm) || s.diameterMm <= 0) {
        missingFields.push({
          field: `sections[${i}].diameterMm`,
          expectedUnit: 'mm',
          reason: 'Positive finite nominal diameter in mm is required (must not be inferred from minimum required diameter).',
        });
      }
      if (!s || typeof s.lengthMm !== 'number' || !Number.isFinite(s.lengthMm) || s.lengthMm <= 0) {
        missingFields.push({
          field: `sections[${i}].lengthMm`,
          expectedUnit: 'mm',
          reason: 'Positive finite section length in mm is required.',
        });
      }
      if (!s || !ALLOWED_PROVENANCE.has(s.provenance)) {
        missingFields.push({
          field: `sections[${i}].provenance`,
          expectedUnit: 'enum',
          reason: 'Explicit dimension provenance (USER_PROVIDED, IMPORTED, CONFIRMED_ASSUMPTION, or ENGINEERING_SELECTED) is required.',
        });
      }
      if (missingFields.length === 0) {
        validatedSections.push({
          sectionId: s.sectionId || `sec-${i + 1}`,
          ...(s.role ? { role: s.role } : {}),
          diameterMm: s.diameterMm,
          lengthMm: s.lengthMm,
          provenance: s.provenance,
        });
        if (Number.isFinite(minRequiredDia) && minRequiredDia > 0 && s.diameterMm < minRequiredDia) {
          warnings.push(
            `Section ${i + 1} selected diameter (${s.diameterMm} mm) is below calculated minimum required diameter (${minRequiredDia.toFixed(2)} mm).`
          );
        }
      }
    }

    if (missingFields.length > 0) {
      throw new CadGenerationError(
        'INPUT_INCOMPLETE',
        400,
        'Shaft geometry specification is incomplete or lacks confirmed dimension provenance.',
        missingFields
      );
    }

    const rawFeatures = Array.isArray(spec.features) ? spec.features : [];
    const featureModelToValidate: ShaftFeatureModel = {
      schemaVersion: spec.schemaVersion || 1,
      geometryType: 'solid_shaft',
      axis: 'X',
      unit: 'mm',
      sourceAnalysisRunId: analysisRunId || '',
      sections: validatedSections.map((vs, idx) => ({
        sectionId: vs.sectionId || `sec-${idx + 1}`,
        role: vs.role,
        diameterMm: vs.diameterMm,
        lengthMm: vs.lengthMm,
        provenance: vs.provenance,
      })),
      features: rawFeatures,
      engineeringReferences: spec.engineeringReferences,
    };

    const featureValidation = validateShaftFeatureModel(featureModelToValidate);
    if (!featureValidation.valid) {
      throw new CadGenerationError(
        'FEATURE_CONSTRAINT_VIOLATION',
        400,
        `Shaft feature validation failed: ${featureValidation.errors.map((e) => e.rationale).join('; ')}`,
        undefined,
        featureValidation.errors
      );
    }
    warnings.push(...featureValidation.warnings);

    const normalizedSpec: ShaftGeometrySpecification = {
      ...featureValidation.enrichedModel,
      sourceAnalysisRunId: analysisRunId || '',
    };

    const sourceCalculationVersion =
      run?.calculationEngineVersion || run?.engineVersion || run?.resultsSnapshot?.version || run?.resultsSnapshot?.solverVersion || null;
    const expectedGeometry = {
      totalLengthMm: validatedSections.reduce((sum, s) => sum + s.lengthMm, 0),
      maxDiameterMm: Math.max(...validatedSections.map((s) => s.diameterMm)),
    };

    return { project, run, analysisRunId, validatedSections, normalizedSpec, warnings, sourceCalculationVersion, expectedGeometry };
  }


  /**
   * Validates an OpenCASCADE generation result and builds the STEP, STL,
   * and viewer-mesh artifact buffers plus the validation report. Throws
   * CadGenerationError when the kernel result is not fully validated.
   */
  public buildValidatedCadArtifacts(
    ocpResult: OcpShaftGenerationResponse,
    expected?: { totalLengthMm: number; maxDiameterMm: number }
  ) {
    if (!ocpResult.available) {
      throw new CadGenerationError(
        'CAD_KERNEL_UNAVAILABLE',
        503,
        ocpResult.reason || 'OpenCASCADE (OCP) kernel is unavailable in this environment.'
      );
    }

    if (
      !ocpResult.ok ||
      ocpResult.validationStatus !== 'VALIDATED' ||
      !ocpResult.stepBase64 ||
      !ocpResult.stlBase64 ||
      !ocpResult.stlExport?.roundTripVerified ||
      !ocpResult.tessellation
    ) {
      throw new CadGenerationError(
        'CAD_GEOMETRY_INVALID',
        422,
        ocpResult.error || 'OpenCASCADE B-Rep validation, STEP export, or STL export failed.'
      );
    }

    // Post-generation verification: the kernel bounding box must match the
    // requested section geometry (axial extent = total length, radial
    // extent = max diameter) and the solid must have positive volume.
    let verification: Record<string, any> | null = null;
    if (expected) {
      const dims = ocpResult.boundingBox?.dimensions;
      const actualLengthMm = Array.isArray(dims) ? Number(dims[0]) : NaN;
      const actualMaxDiameterMm = Array.isArray(dims) ? Math.max(Number(dims[1]), Number(dims[2])) : NaN;
      const volumeMm3 = Number(ocpResult.volumeMm3);
      const lengthOk = Number.isFinite(actualLengthMm) && Math.abs(actualLengthMm - expected.totalLengthMm) <= 0.5;
      const diameterOk =
        Number.isFinite(actualMaxDiameterMm) && Math.abs(actualMaxDiameterMm - expected.maxDiameterMm) <= 0.5;
      const volumeOk = Number.isFinite(volumeMm3) && volumeMm3 > 0;
      verification = {
        expectedLengthMm: expected.totalLengthMm,
        actualLengthMm: Number.isFinite(actualLengthMm) ? actualLengthMm : null,
        expectedMaxDiameterMm: expected.maxDiameterMm,
        actualMaxDiameterMm: Number.isFinite(actualMaxDiameterMm) ? actualMaxDiameterMm : null,
        volumeMm3: Number.isFinite(volumeMm3) ? volumeMm3 : null,
        toleranceMm: 0.5,
        withinTolerance: lengthOk && diameterOk && volumeOk,
      };
      if (!verification.withinTolerance) {
        const reasons: string[] = [];
        if (!lengthOk) reasons.push(`axial length ${actualLengthMm} mm != expected ${expected.totalLengthMm} mm`);
        if (!diameterOk) reasons.push(`max diameter ${actualMaxDiameterMm} mm != expected ${expected.maxDiameterMm} mm`);
        if (!volumeOk) reasons.push(`volume ${ocpResult.volumeMm3} mm³ is not positive`);
        throw new CadGenerationError(
          'CAD_GEOMETRY_INVALID',
          422,
          `Generated geometry failed bounding-box verification: ${reasons.join('; ')}.`
        );
      }
    }

    const stepBuffer = Buffer.from(ocpResult.stepBase64, 'base64');
    const stlBuffer = Buffer.from(ocpResult.stlBase64, 'base64');
    const viewerPayload = {
      kind: 'mesh',
      units: 'mm',
      positions: ocpResult.tessellation.positions,
      boundingBox: ocpResult.boundingBox,
      faceTriangleRanges: ocpResult.tessellation.faceTriangleRanges,
    };
    const meshBuffer = Buffer.from(JSON.stringify(viewerPayload), 'utf8');

    const validationReport = {
      isValidBrep: ocpResult.isValidBrep,
      validityIssues: ocpResult.validityIssues || [],
      solidCount: ocpResult.solidCount,
      shellCount: ocpResult.shellCount,
      faceCount: ocpResult.faceCount,
      edgeCount: ocpResult.edgeCount,
      vertexCount: ocpResult.vertexCount,
      volumeMm3: ocpResult.volumeMm3,
      analyticalVolumeMm3: ocpResult.analyticalVolumeMm3,
      volumeRelativeError: ocpResult.volumeRelativeError,
      surfaceAreaMm2: ocpResult.surfaceAreaMm2,
      centerOfMass: ocpResult.centerOfMass,
      totalLengthMm: ocpResult.totalLengthMm,
      maxDiameterMm: ocpResult.maxDiameterMm,
      minDiameterMm: ocpResult.minDiameterMm,
      sectionCount: ocpResult.sectionCount,
      featureResults: ocpResult.featureResults || [],
      stepExport: ocpResult.stepExport,
      stlExport: ocpResult.stlExport,
      tessellation: {
        linearDeflectionMm: ocpResult.tessellation.linearDeflectionMm,
        angularDeflectionRad: ocpResult.tessellation.angularDeflectionRad,
        triangleCount: ocpResult.tessellation.triangleCount,
      },
      ...(verification ? { verification } : {}),
    };

    return { stepBuffer, stlBuffer, meshBuffer, viewerPayload, validationReport };
  }

  private previousSucceededRevision(projectId: string, componentId: string | null): CadModelRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM cad_models
         WHERE project_id = ? AND COALESCE(component_id, '') = COALESCE(?, '')
           AND job_status = 'SUCCEEDED' AND archived_at IS NULL
         ORDER BY job_sequence DESC, rowid DESC LIMIT 1;`
      )
      .get(projectId, componentId) as any;
    return row ? this.mapRow(row) : null;
  }

  private createQueuedCadJob(
    prepared: ReturnType<CadGenerationService['validateAndPrepareGeneration']>,
    input: { projectId: string; componentId?: string | null; requestedBy?: string }
  ): CadModelRecord {
    const { project, run, analysisRunId, normalizedSpec, sourceCalculationVersion } = prepared;
    const componentId = input.componentId || run?.componentId || null;
    const now = new Date().toISOString();
    const modelId = `cad-${randomUUID().slice(0, 12)}`;
    let created!: CadModelRecord;
    runInTransaction(this.db, () => {
      const countRow = this.db
        .prepare('SELECT COUNT(*) as cnt FROM cad_models WHERE project_id = ?;')
        .get(input.projectId) as { cnt: number };
      const revisionCode = `CAD-REV-${Number(countRow?.cnt || 0) + 1}`;
      const seqRow = this.db
        .prepare(
          `SELECT COALESCE(MAX(job_sequence), 0) as seq FROM cad_models
           WHERE project_id = ? AND COALESCE(component_id, '') = COALESCE(?, '');`
        )
        .get(input.projectId, componentId) as { seq: number };
      const jobSequence = Number(seqRow?.seq || 0) + 1;
      const previous = this.previousSucceededRevision(input.projectId, componentId);
      const changedParameters = computeChangedParameters(previous, normalizedSpec, analysisRunId);

      // Phase 6: preserve the engineering material association. The source
      // analysis snapshot wins; otherwise the project's selected material.
      const runMaterialId = (run as any)?.materialSnapshot?.id || (run as any)?.materialSnapshot?.materialId || null;
      const selection = runMaterialId ? null : resourceService.getProjectMaterialSelection(input.projectId);
      const cadMaterialId = runMaterialId || selection?.materialId || null;
      const cadMaterialSnapshot = runMaterialId
        ? normalizeAnalysisMaterialSnapshot((run as any).materialSnapshot)
        : selection?.materialSnapshot || null;

      this.db
        .prepare(
          `INSERT INTO cad_models (
            id, project_id, project_version_id, component_id, analysis_run_id,
            revision_code, model_format, geometry_type, geometry_spec,
            file_id, tessellation_file_id, checksum, stl_file_id, stl_checksum,
            validation_status, validation_report, kernel_version,
            volume_mm3, bounding_box, status, created_by, created_at, updated_at,
            job_status, job_error, job_sequence, changed_parameters, source_calculation_version, archived_at,
            material_id, material_snapshot_json
          ) VALUES (?, ?, ?, ?, ?, ?, 'STEP', 'solid_shaft', ?, '', '', '', NULL, NULL, 'PENDING', '{}', 'OCP', NULL, '{}', 'GENERATING', ?, ?, ?, 'QUEUED', NULL, ?, ?, ?, NULL, ?, ?);`
        )
        .run(
          modelId,
          input.projectId,
          run?.projectVersionId || project.currentVersion || 'v1.0',
          componentId,
          analysisRunId,
          revisionCode,
          JSON.stringify(normalizedSpec),
          input.requestedBy || 'system',
          now,
          now,
          jobSequence,
          JSON.stringify(changedParameters),
          sourceCalculationVersion,
          cadMaterialId,
          cadMaterialSnapshot ? JSON.stringify(cadMaterialSnapshot) : null
        );
      const row = this.db.prepare('SELECT * FROM cad_models WHERE id = ? LIMIT 1;').get(modelId);
      created = { ...this.mapRow(row), warnings: prepared.warnings };
    });
    return created;
  }

  private finalizeCadJobSuccess(
    modelId: string,
    prepared: ReturnType<CadGenerationService['validateAndPrepareGeneration']>,
    ocpResult: OcpShaftGenerationResponse,
    input: { projectId: string; componentId?: string | null; requestedBy?: string }
  ): CadModelRecord {
    const { run, analysisRunId, warnings } = prepared;
    const { stepBuffer, stlBuffer, meshBuffer, viewerPayload, validationReport } =
      this.buildValidatedCadArtifacts(ocpResult, prepared.expectedGeometry);
    const now = new Date().toISOString();
    let finalRecord!: CadModelRecord;

    runInTransaction(this.db, () => {
      const current = this.db.prepare('SELECT * FROM cad_models WHERE id = ? LIMIT 1;').get(modelId) as any;
      if (!current) throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, `CAD job '${modelId}' not found.`);
      const revisionCode = current.revision_code;
      const componentId = current.component_id || null;

      const stepFile = fileStorageService.storeProjectFile({
        projectId: input.projectId,
        componentId,
        componentRevision: run?.componentRevision || null,
        category: 'cad',
        originalFilename: `shaft-${input.projectId}-${revisionCode}.step`,
        buffer: stepBuffer,
        mimeTypeOverride: 'application/step',
        uploadedBy: input.requestedBy || 'system',
        skipAudit: true,
      });
      const stlFile = fileStorageService.storeProjectFile({
        projectId: input.projectId,
        componentId,
        componentRevision: run?.componentRevision || null,
        category: 'cad',
        originalFilename: `shaft-${input.projectId}-${revisionCode}.stl`,
        buffer: stlBuffer,
        mimeTypeOverride: 'model/stl',
        uploadedBy: input.requestedBy || 'system',
        skipAudit: true,
      });
      (validationReport as any).stlFileId = stlFile.id;
      (validationReport as any).stlChecksum = stlFile.checksum;
      const meshFile = fileStorageService.storeProjectFile({
        projectId: input.projectId,
        componentId,
        componentRevision: run?.componentRevision || null,
        category: 'cad',
        originalFilename: `shaft-${input.projectId}-${revisionCode}.mesh.json`,
        buffer: meshBuffer,
        mimeTypeOverride: 'application/json',
        uploadedBy: input.requestedBy || 'system',
        skipAudit: true,
      });

      // Stale protection: a newer job for this project+component already
      // succeeded, so this generation must not become the active revision.
      const newer = this.db
        .prepare(
          `SELECT id FROM cad_models
           WHERE project_id = ? AND COALESCE(component_id, '') = COALESCE(?, '')
             AND job_sequence > ? AND job_status = 'SUCCEEDED' AND id != ?
           LIMIT 1;`
        )
        .get(input.projectId, componentId, Number(current.job_sequence) || 0, modelId) as any;
      const jobStatus: CadJobStatus = newer ? 'SUPERSEDED' : 'SUCCEEDED';
      const status = newer ? 'SUPERSEDED' : 'ACTIVE';

      this.db
        .prepare(
          `UPDATE cad_models SET
             file_id = ?, tessellation_file_id = ?, checksum = ?, stl_file_id = ?, stl_checksum = ?,
             validation_status = 'VALIDATED', validation_report = ?, kernel_version = ?,
             volume_mm3 = ?, bounding_box = ?, status = ?, job_status = ?, job_error = NULL, updated_at = ?
           WHERE id = ?;`
        )
        .run(
          stepFile.id,
          meshFile.id,
          stepFile.checksum,
          stlFile.id,
          stlFile.checksum,
          JSON.stringify(validationReport),
          ocpResult.kernelVersion || 'OCP',
          ocpResult.volumeMm3 ?? null,
          JSON.stringify(ocpResult.boundingBox || {}),
          status,
          jobStatus,
          now,
          modelId
        );

      recordAuditEvent({
        userId: input.requestedBy || 'system',
        actionType: 'cad.model_generated',
        entityType: 'cad_model',
        entityId: modelId,
        projectId: input.projectId,
        actionSummary: `Generated OpenCASCADE B-Rep shaft model ${revisionCode} (V=${ocpResult.volumeMm3} mm³) from analysis ${analysisRunId}`,
        metadata: {
          analysisRunId,
          revisionCode,
          jobStatus,
          volumeMm3: ocpResult.volumeMm3,
          stepFileId: stepFile.id,
          checksum: stepFile.checksum,
          stlFileId: stlFile.id,
          stlChecksum: stlFile.checksum,
          stlTriangleCount: ocpResult.stlExport?.triangleCount ?? null,
        },
      });

      const row = this.db.prepare('SELECT * FROM cad_models WHERE id = ? LIMIT 1;').get(modelId);
      finalRecord = { ...this.mapRow(row), warnings, tessellationPayload: viewerPayload };
    });

    return finalRecord;
  }

  private finalizeCadJobFailure(modelId: string, err: unknown): CadModelRecord {
    const now = new Date().toISOString();
    const message = err instanceof Error ? err.message : String(err);
    const code = err instanceof CadGenerationError ? err.code : 'CAD_GENERATION_FAILED';
    this.db
      .prepare(
        `UPDATE cad_models SET job_status = 'FAILED', job_error = ?, validation_status = 'FAILED',
           validation_report = ?, status = 'FAILED', updated_at = ? WHERE id = ?;`
      )
      .run(message, JSON.stringify({ jobErrorCode: code, jobError: message }), now, modelId);
    const row = this.db.prepare('SELECT * FROM cad_models WHERE id = ? LIMIT 1;').get(modelId) as any;
    return this.mapRow(row);
  }

  private async executeCadJob(
    modelId: string,
    prepared: ReturnType<CadGenerationService['validateAndPrepareGeneration']>,
    input: { projectId: string; componentId?: string | null; requestedBy?: string }
  ): Promise<CadModelRecord> {
    this.db
      .prepare(`UPDATE cad_models SET job_status = 'RUNNING', updated_at = ? WHERE id = ?;`)
      .run(new Date().toISOString(), modelId);
    try {
      const ocpResult = await generateShaftViaOcpWorker({
        geometryType: 'solid_shaft',
        unit: 'mm',
        sections: prepared.validatedSections,
        features: prepared.normalizedSpec.features || [],
      });
      if (!ocpResult.available) {
        throw new CadGenerationError(
          'CAD_KERNEL_UNAVAILABLE',
          503,
          ocpResult.reason || 'OpenCASCADE (OCP) kernel is unavailable in this environment.'
        );
      }
      return this.finalizeCadJobSuccess(modelId, prepared, ocpResult, input);
    } catch (err) {
      return this.finalizeCadJobFailure(modelId, err);
    }
  }

  private throwIfJobFailed(record: CadModelRecord): CadModelRecord {
    if (record.jobStatus === 'FAILED') {
      const code = (record.validationReport as any)?.jobErrorCode || 'CAD_GENERATION_FAILED';
      const statusCode = code === 'CAD_KERNEL_UNAVAILABLE' ? 503 : code === 'CAD_GEOMETRY_INVALID' ? 422 : 500;
      throw new CadGenerationError(code, statusCode, record.jobError || 'CAD generation failed.');
    }
    return record;
  }

  public async generateShaftCadModel(input: {
    projectId: string;
    analysisRunId?: string | null;
    componentId?: string | null;
    geometrySpec?: Partial<ShaftGeometrySpecification>;
    requestedBy?: string;
  }): Promise<CadModelRecord> {
    const prepared = this.validateAndPrepareGeneration(input);
    const queued = this.createQueuedCadJob(prepared, input);
    const finished = await this.executeCadJob(queued.id, prepared, input);
    return this.throwIfJobFailed(finished);
  }

  /** Starts an asynchronous CAD generation job and returns the QUEUED record. */
  public startShaftCadModelJob(input: {
    projectId: string;
    analysisRunId?: string | null;
    componentId?: string | null;
    geometrySpec?: Partial<ShaftGeometrySpecification>;
    requestedBy?: string;
  }): CadModelRecord {
    const prepared = this.validateAndPrepareGeneration(input);
    const queued = this.createQueuedCadJob(prepared, input);
    setImmediate(() => {
      this.executeCadJob(queued.id, prepared, input).catch(() => undefined);
    });
    return queued;
  }

  public generateShaftCadModelSync(input: {
    projectId: string;
    analysisRunId?: string | null;
    componentId?: string | null;
    geometrySpec?: Partial<ShaftGeometrySpecification>;
    requestedBy?: string;
  }): CadModelRecord {
    const prepared = this.validateAndPrepareGeneration(input);
    const queued = this.createQueuedCadJob(prepared, input);
    this.db
      .prepare(`UPDATE cad_models SET job_status = 'RUNNING', updated_at = ? WHERE id = ?;`)
      .run(new Date().toISOString(), queued.id);
    try {
      const ocpResult = generateShaftViaOcpWorkerSync({
        geometryType: 'solid_shaft',
        unit: 'mm',
        sections: prepared.validatedSections,
        features: prepared.normalizedSpec.features || [],
      });
      if (!ocpResult.available) {
        throw new CadGenerationError(
          'CAD_KERNEL_UNAVAILABLE',
          503,
          ocpResult.reason || 'OpenCASCADE (OCP) kernel is unavailable in this environment.'
        );
      }
      return this.finalizeCadJobSuccess(queued.id, prepared, ocpResult, input);
    } catch (err) {
      const failed = this.finalizeCadJobFailure(queued.id, err);
      return this.throwIfJobFailed(failed);
    }
  }

  /** Derives a geometry spec from a saved run and generates CAD (wait semantics). */
  public async generateShaftCadModelFromAnalysis(input: {
    projectId: string;
    fromAnalysisRunId: string;
    componentId?: string | null;
    requestedBy?: string;
  }): Promise<CadModelRecord> {
    const { geometrySpec, analysisRunId } = this.resolveFromAnalysisSpec(input.projectId, input.fromAnalysisRunId);
    return this.generateShaftCadModel({
      projectId: input.projectId,
      analysisRunId,
      componentId: input.componentId ?? null,
      geometrySpec,
      requestedBy: input.requestedBy,
    });
  }

  public startShaftCadModelJobFromAnalysis(input: {
    projectId: string;
    fromAnalysisRunId: string;
    componentId?: string | null;
    requestedBy?: string;
  }): CadModelRecord {
    const { geometrySpec, analysisRunId } = this.resolveFromAnalysisSpec(input.projectId, input.fromAnalysisRunId);
    return this.startShaftCadModelJob({
      projectId: input.projectId,
      analysisRunId,
      componentId: input.componentId ?? null,
      geometrySpec,
      requestedBy: input.requestedBy,
    });
  }

  private resolveFromAnalysisSpec(projectId: string, fromAnalysisRunId: string) {
    const run = analysisService.getAnalysisRunById(fromAnalysisRunId);
    if (!run || run.projectId !== projectId) {
      throw new CadGenerationError(
        'ANALYSIS_RUN_NOT_FOUND',
        404,
        `Analysis run '${fromAnalysisRunId}' was not found for project '${projectId}'.`
      );
    }
    const derived = deriveGeometrySpecFromAnalysisRun(run);
    const geometrySpec: ShaftGeometrySpecification = {
      geometryType: 'solid_shaft',
      unit: 'mm',
      sections: derived.sections,
      sourceAnalysisRunId: run.id,
    };
    return { geometrySpec, analysisRunId: run.id, derived };
  }

  public listAnalysisSources(projectId: string) {
    const runs = analysisService.getAnalysisRunsByProject(projectId);
    return runs.map((run) => {
      let derivable = false;
      let derivationPreview: { sections: ShaftSectionSpecification[]; totalLengthMm: number; maxDiameterMm: number } | null = null;
      let reason: string | null = null;
      try {
        const derived = deriveGeometrySpecFromAnalysisRun(run);
        derivable = true;
        derivationPreview = {
          sections: derived.sections,
          totalLengthMm: derived.sections.reduce((sum, s) => sum + s.lengthMm, 0),
          maxDiameterMm: Math.max(...derived.sections.map((s) => s.diameterMm)),
        };
      } catch (err: any) {
        reason = err?.message || 'Not derivable';
      }
      return {
        id: run.id,
        analysisType: run.analysisType,
        status: run.status,
        createdAt: run.startedAt,
        summary: run.overallSummary,
        engineVersion: run.calculationEngineVersion,
        derivable,
        derivationPreview,
        reason,
      };
    });
  }

  /**
   * Assign an engineering material to a CAD model (Phase 6). Geometry is
   * unchanged; the assignment records grade/condition/properties for
   * reports and downstream checks. It does not perform FEA or stress
   * simulation, and a material differing from the source analysis is
   * flagged because that analysis does not cover the new material.
   */
  public assignCadMaterial(projectId: string, modelId: string, materialId: string, actorUserId: string): { model: CadModelRecord; warnings: string[] } {
    const existing = this.getCadModelById(projectId, modelId, false);
    if (!existing) {
      throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, `CAD model '${modelId}' was not found for project '${projectId}'.`);
    }
    const material = resourceService.getMaterialById(materialId, { includeArchived: true });
    if (!material) {
      throw new CadGenerationError('MATERIAL_NOT_FOUND', 404, `Material '${materialId}' was not found in the materials catalog.`);
    }
    if (material.isArchived) {
      throw new CadGenerationError('MATERIAL_ARCHIVED', 400, `Material '${material.name}' is archived and cannot be assigned.`);
    }
    const snapshot = buildMaterialSnapshot(material, materialIntelligence.getProperties(materialId));
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE cad_models SET material_id = ?, material_snapshot_json = ?, updated_at = ? WHERE id = ? AND project_id = ?;')
      .run(materialId, JSON.stringify(snapshot), now, modelId, projectId);
    recordAuditEvent(
      {
        userId: actorUserId,
        projectId,
        actionType: 'cad_material_assigned',
        entityType: 'cad_model',
        entityId: modelId,
        actionSummary: `Assigned material "${material.name}" to CAD model ${existing.revisionCode}`,
        metadata: { materialId, propertyVersion: snapshot.propertyVersion },
      },
      this.db
    );
    const warnings: string[] = [];
    const sourceMaterialId = existing.analysisRunId
      ? (() => {
          const runRow = this.db.prepare('SELECT material_snapshot FROM analysis_runs WHERE id = ? LIMIT 1;').get(existing.analysisRunId) as any;
          try {
            const snap = runRow?.material_snapshot ? JSON.parse(runRow.material_snapshot) : null;
            return snap?.id || snap?.materialId || null;
          } catch {
            return null;
          }
        })()
      : null;
    if (sourceMaterialId && sourceMaterialId !== materialId) {
      warnings.push(
        `Assigned material differs from the source analysis material (${sourceMaterialId}). The source analysis results do not cover ${material.name}; re-run the shaft analysis with this material before relying on its factor of safety. Geometry was not changed.`
      );
    }
    warnings.push('Material assignment records engineering properties for reporting; it does not perform finite-element or stress simulation.');
    return { model: this.getCadModelById(projectId, modelId, false)!, warnings };
  }

  public archiveCadModel(projectId: string, modelId: string): CadModelRecord {
    const existing = this.getCadModelById(projectId, modelId, false);
    if (!existing) throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, 'CAD model not found.');
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE cad_models SET archived_at = ?, status = 'ARCHIVED', updated_at = ? WHERE id = ? AND project_id = ?;`)
      .run(now, now, modelId, projectId);
    return this.getCadModelById(projectId, modelId, false)!;
  }

  public deleteCadModel(projectId: string, modelId: string): void {
    const existing = this.getCadModelById(projectId, modelId, false);
    if (!existing) throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, 'CAD model not found.');
    if (existing.jobStatus !== 'FAILED' && existing.jobStatus !== 'SUPERSEDED') {
      throw new CadGenerationError(
        'CAD_MODEL_DELETE_CONFLICT',
        409,
        `CAD model ${existing.revisionCode} has job status ${existing.jobStatus}; only FAILED or SUPERSEDED models can be permanently deleted. Archive the model instead.`
      );
    }
    for (const fileId of [existing.fileId, existing.stlFileId, existing.tessellationFileId]) {
      if (fileId) fileStorageService.deleteProjectFile(fileId);
    }
    this.db.prepare('DELETE FROM cad_models WHERE id = ? AND project_id = ?;').run(modelId, projectId);
  }

  public listCadModelsByProject(projectId: string, includeArchived = false): CadModelRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM cad_models WHERE project_id = ? ${includeArchived ? '' : 'AND archived_at IS NULL'} ORDER BY created_at DESC, rowid DESC;`
      )
      .all(projectId) as any[];
    return rows.map((r) => this.mapRow(r));
  }

  public getCadModelById(projectId: string, modelId: string, includeTessellation = true): CadModelRecord | null {
    const row = this.db
      .prepare('SELECT * FROM cad_models WHERE id = ? AND project_id = ? LIMIT 1;')
      .get(modelId, projectId) as any;
    if (!row) return null;
    const mapped = this.mapRow(row);
    if (includeTessellation && mapped.tessellationFileId) {
      try {
        const { buffer } = fileStorageService.readVerifiedFile(mapped.tessellationFileId);
        mapped.tessellationPayload = JSON.parse(buffer.toString('utf8'));
      } catch {
        mapped.tessellationPayload = null;
      }
    }
    return mapped;
  }

  public getCadModelStepFile(projectId: string, modelId: string) {
    const model = this.getCadModelById(projectId, modelId, false);
    if (!model || !model.fileId) {
      throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, 'CAD model or STEP artifact not found.');
    }
    return fileStorageService.readVerifiedFile(model.fileId);
  }

  public getCadModelStlFile(projectId: string, modelId: string) {
    const model = this.getCadModelById(projectId, modelId, false);
    if (!model) {
      throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, 'CAD model not found.');
    }
    if (!model.stlFileId) {
      throw new CadGenerationError(
        'STL_ARTIFACT_NOT_FOUND',
        404,
        'STL artifact not found for this CAD model. Regenerate the CAD model to create a verified STL export.'
      );
    }
    return fileStorageService.readVerifiedFile(model.stlFileId);
  }
}

export const cadGenerationService = new CadGenerationService();
