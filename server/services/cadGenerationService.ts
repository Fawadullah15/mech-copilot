import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { getProjectById } from './projectService.js';
import { analysisService } from './analysisService.js';
import { fileStorageService } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';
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

    return { project, run, analysisRunId, validatedSections, normalizedSpec, warnings };
  }


  /**
   * Validates an OpenCASCADE generation result and builds the STEP, STL,
   * and viewer-mesh artifact buffers plus the validation report. Throws
   * CadGenerationError when the kernel result is not fully validated.
   */
  public buildValidatedCadArtifacts(ocpResult: OcpShaftGenerationResponse) {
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
    };

    return { stepBuffer, stlBuffer, meshBuffer, viewerPayload, validationReport };
  }

  private persistValidatedOcpOutput(
    prepared: ReturnType<CadGenerationService['validateAndPrepareGeneration']>,
    ocpResult: OcpShaftGenerationResponse,
    input: { projectId: string; componentId?: string | null; requestedBy?: string }
  ): CadModelRecord {
    if (!ocpResult.available) {
      throw new CadGenerationError(
        'CAD_KERNEL_UNAVAILABLE',
        503,
        ocpResult.reason || 'OpenCASCADE (OCP) kernel is unavailable in this environment.'
      );
    }

    const { project, run, analysisRunId, normalizedSpec, warnings } = prepared;
    const { stepBuffer, stlBuffer, meshBuffer, viewerPayload, validationReport } =
      this.buildValidatedCadArtifacts(ocpResult);

    const now = new Date().toISOString();
    const modelId = `cad-${randomUUID().slice(0, 12)}`;
    let createdRecord!: CadModelRecord;

    runInTransaction(this.db, () => {
      const countRow = this.db
        .prepare('SELECT COUNT(*) as cnt FROM cad_models WHERE project_id = ?;')
        .get(input.projectId) as { cnt: number };
      const nextRevNum = Number(countRow?.cnt || 0) + 1;
      const revisionCode = `CAD-REV-${nextRevNum}`;

      const stepFile = fileStorageService.storeProjectFile({
        projectId: input.projectId,
        componentId: input.componentId || run?.componentId || null,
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
        componentId: input.componentId || run?.componentId || null,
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
        componentId: input.componentId || run?.componentId || null,
        componentRevision: run?.componentRevision || null,
        category: 'cad',
        originalFilename: `shaft-${input.projectId}-${revisionCode}.mesh.json`,
        buffer: meshBuffer,
        mimeTypeOverride: 'application/json',
        uploadedBy: input.requestedBy || 'system',
        skipAudit: true,
      });

      this.db
        .prepare(
          `INSERT INTO cad_models (
            id, project_id, project_version_id, component_id, analysis_run_id,
            revision_code, model_format, geometry_type, geometry_spec,
            file_id, tessellation_file_id, checksum, stl_file_id, stl_checksum,
            validation_status, validation_report, kernel_version,
            volume_mm3, bounding_box, status, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'STEP', 'solid_shaft', ?, ?, ?, ?, ?, ?, 'VALIDATED', ?, ?, ?, ?, 'ACTIVE', ?, ?, ?);`
        )
        .run(
          modelId,
          input.projectId,
          run?.projectVersionId || project.currentVersion || 'v1.0',
          input.componentId || run?.componentId || null,
          analysisRunId,
          revisionCode,
          JSON.stringify(normalizedSpec),
          stepFile.id,
          meshFile.id,
          stepFile.checksum,
          stlFile.id,
          stlFile.checksum,
          JSON.stringify(validationReport),
          ocpResult.kernelVersion || 'OCP',
          ocpResult.volumeMm3 ?? null,
          JSON.stringify(ocpResult.boundingBox || {}),
          input.requestedBy || 'system',
          now,
          now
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
          volumeMm3: ocpResult.volumeMm3,
          stepFileId: stepFile.id,
          checksum: stepFile.checksum,
          stlFileId: stlFile.id,
          stlChecksum: stlFile.checksum,
          stlTriangleCount: ocpResult.stlExport?.triangleCount ?? null,
        },
      });

      const row = this.db.prepare('SELECT * FROM cad_models WHERE id = ? LIMIT 1;').get(modelId);
      createdRecord = {
        ...this.mapRow(row),
        warnings,
        tessellationPayload: viewerPayload,
      };
    });

    return createdRecord;
  }

  public async generateShaftCadModel(input: {
    projectId: string;
    analysisRunId?: string | null;
    componentId?: string | null;
    geometrySpec?: Partial<ShaftGeometrySpecification>;
    requestedBy?: string;
  }): Promise<CadModelRecord> {
    const prepared = this.validateAndPrepareGeneration(input);
    let ocpResult: OcpShaftGenerationResponse;
    try {
      ocpResult = await generateShaftViaOcpWorker({
        geometryType: 'solid_shaft',
        unit: 'mm',
        sections: prepared.validatedSections,
        features: prepared.normalizedSpec.features || [],
      });
    } catch (err: any) {
      throw new CadGenerationError(
        'CAD_KERNEL_EXECUTION_ERROR',
        500,
        err?.message || 'OpenCASCADE geometry worker failed to execute.'
      );
    }
    return this.persistValidatedOcpOutput(prepared, ocpResult, input);
  }

  public generateShaftCadModelSync(input: {
    projectId: string;
    analysisRunId?: string | null;
    componentId?: string | null;
    geometrySpec?: Partial<ShaftGeometrySpecification>;
    requestedBy?: string;
  }): CadModelRecord {
    const prepared = this.validateAndPrepareGeneration(input);
    let ocpResult: OcpShaftGenerationResponse;
    try {
      ocpResult = generateShaftViaOcpWorkerSync({
        geometryType: 'solid_shaft',
        unit: 'mm',
        sections: prepared.validatedSections,
        features: prepared.normalizedSpec.features || [],
      });
    } catch (err: any) {
      throw new CadGenerationError(
        'CAD_KERNEL_EXECUTION_ERROR',
        500,
        err?.message || 'OpenCASCADE geometry worker failed to execute.'
      );
    }
    return this.persistValidatedOcpOutput(prepared, ocpResult, input);
  }

  public listCadModelsByProject(projectId: string): CadModelRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM cad_models WHERE project_id = ? ORDER BY created_at DESC, rowid DESC;')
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
