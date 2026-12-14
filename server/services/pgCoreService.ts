import { randomUUID } from 'node:crypto';
import { pgExecute, pgQuery, pgQueryOne, pgWithTransaction } from '../db/pgClient.js';
import { getMaterialPg, getProjectAnalysesPg, getProjectByIdPg, getProjectMaterialSelectionPg, getProjectVersionsPg } from './projectPgService.js';
import {
  analysisService,
  type AnalysisExecutionInput,
  type AnalysisRunRecord,
} from './analysisService.js';
import { SHAFT_STATIC_SOLVER_VERSION } from '../../src/engineering/shaftStatic/index.ts';
import { materials as systemMaterials } from '../../src/data/materials.ts';
import { buildMaterialSnapshot, getMaterialPropertiesPg, normalizeAnalysisMaterialSnapshot } from './materialIntelligence.js';
import {
  cadGenerationService,
  CadGenerationError,
  computeChangedParameters,
  deriveGeometrySpecFromAnalysisRun,
  type CadJobStatus,
  type CadModelRecord,
  type ShaftGeometrySpecification,
} from './cadGenerationService.js';
import { generateShaftViaOcpWorker } from './cadProcessors/ocpBridge.js';
import { storePgArtifact, readPgArtifact, deletePgArtifact } from './pgArtifactStorage.js';
import {
  reportService,
  ReportInputError,
  ReportNotFoundError,
  type SavedReportRecord,
} from './reportService.js';
import { pdfService } from './pdfService.js';

/**
 * Postgres core-workflow persistence slice.
 *
 * In Postgres mode the project -> analysis -> CAD -> report workflow reads
 * and writes Postgres tables and durable artifact storage (Vercel Blob in
 * production). Deterministic computation is shared with the SQLite path
 * (analysisService.computeAnalysisRun, cadGenerationService geometry
 * preparation, reportService snapshot compilation); only persistence
 * differs, so results are identical across backends.
 */

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Materials (static catalog first, then PG custom materials)
// ─────────────────────────────────────────────────────────────────────────────

function staticMaterialById(id: string): any | null {
  const m = systemMaterials.find((x: any) => x.id === id);
  if (!m) return null;
  return {
    id: m.id,
    name: m.name,
    category: m.category,
    designation: m.designation,
    condition: m.condition,
    specification: m.specification,
    yieldStrength: m.yieldStrength,
    tensileStrength: m.tensileStrength,
    elasticModulus: m.elasticModulus,
    density: m.density,
    poissonsRatio: m.poissonsRatio,
    shearModulus: m.shearModulus ?? null,
    verificationStatus: m.verificationStatus || 'unverified',
    sourceCitation: m.sourceCitation || null,
    sourceOrganization: null,
    sourceId: null,
  };
}

async function pgMaterialById(id: string): Promise<any | null> {
  const row = await pgQueryOne('SELECT * FROM materials_catalog WHERE id = $1 LIMIT 1;', [id]).catch(() => null);
  if (!row) return null;
  const props = parseJsonSafe<Record<string, any>>(row.properties_json, {});
  const elasticRaw = Number(row.elastic_modulus);
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    designation: row.designation || props.designation || null,
    condition: row.condition || props.condition || null,
    specification: row.specification || props.specification || null,
    yieldStrength: row.yield_strength != null ? Number(row.yield_strength) : props.yieldStrength ?? null,
    tensileStrength: row.tensile_strength != null ? Number(row.tensile_strength) : props.tensileStrength ?? null,
    // PG legacy rows stored elastic modulus in MPa; the engine expects GPa.
    elasticModulus: row.elastic_modulus != null ? (elasticRaw > 1000 ? elasticRaw / 1000 : elasticRaw) : props.elasticModulus ?? null,
    density: row.density != null ? Number(row.density) : props.density ?? null,
    family: row.family ?? props.family ?? row.category,
    productForm: row.product_form ?? props.productForm ?? null,
    temper: row.temper ?? props.temper ?? null,
    propertyVersion: Number(row.property_version ?? 1),
    poissonsRatio: row.poissons_ratio !== null && row.poissons_ratio !== undefined ? Number(row.poissons_ratio) : props.poissonsRatio ?? null,
    shearModulus: props.shearModulus ?? null,
    verificationStatus: row.verification_status || props.verificationStatus || 'unverified',
    sourceCitation: props.sourceCitation || row.specification || null,
    sourceOrganization: props.sourceOrganization || null,
    sourceId: row.source_id || null,
    properties: await getMaterialPropertiesPg(row.id).catch(() => []),
  };
}


/**
 * Phase 6 production fix: shaft-design material snapshot from Postgres.
 * The SQLite catalog resolver must never run in PG mode (it queries a
 * SQLite table that does not exist in the serverless PG deployment).
 */
export async function pgShaftMaterialSnapshot(
  materialId: string
): Promise<import('../../src/engineering/shaftDesign/types.ts').ShaftDesignMaterialSnapshot | null> {
  const { buildShaftMaterialSnapshot } = await import('../../src/engineering/materials/materialSnapshot.ts');
  const mat = await pgMaterialById(materialId);
  if (!mat) return null;
  const properties = await getMaterialPropertiesPg(materialId).catch(() => []);
  return buildShaftMaterialSnapshot({ ...mat, properties }, properties);
}

async function buildPgMaterialResolver(input: AnalysisExecutionInput, baseParams: Record<string, any>) {
  const candidateIds = new Set<string>();
  const collect = (v: any) => {
    if (typeof v === 'string' && v.trim()) candidateIds.add(v.trim());
  };
  collect(input.parameters?.materialId);
  collect(baseParams.materialId);
  collect((input.parameters as any)?.material?.materialId);
  collect((input.parameters as any)?.material?.id);

  const resolved = new Map<string, any>();
  for (const id of candidateIds) {
    // Phase 6: the database record (with property-level provenance) wins
    // over the bundled static catalog.
    const mat = (await pgMaterialById(id)) || staticMaterialById(id);
    if (mat) resolved.set(id, mat);
  }
  return (materialId: string) => resolved.get(materialId) || staticMaterialById(materialId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Analyses
// ─────────────────────────────────────────────────────────────────────────────

function mapPgRunRow(r: any, metrics: any[] = [], parameters: any[] = []): AnalysisRunRecord {
  const staleReasons: string[] = [];
  if (Number(r.is_outdated) === 1) staleReasons.push('PROJECT_INPUTS_UPDATED');
  const engineVer = r.calculation_engine_version || '2.4.0';
  if (r.analysis_type === 'shaft_static_design' && engineVer !== SHAFT_STATIC_SOLVER_VERSION) {
    staleReasons.push('SOLVER_VERSION_CHANGED');
  }
  return {
    id: r.id,
    projectId: r.project_id,
    componentId: r.component_id || null,
    componentRevision: r.component_revision || null,
    projectVersionId: r.project_version_id || null,
    analysisType: r.analysis_type,
    calculationEngineVersion: engineVer,
    calculationMethod: r.calculation_method || null,
    source: r.source || 'deterministic_engine',
    assumptions: parseJsonSafe(r.assumptions_json, []),
    materialSnapshot: parseJsonSafe(r.material_snapshot, {}),
    inputsSnapshot: parseJsonSafe(r.inputs_snapshot, {}),
    resultsSnapshot: parseJsonSafe(r.results_snapshot, {}),
    status: r.status,
    isOutdated: staleReasons.length > 0,
    isStale: staleReasons.length > 0,
    staleReasons,
    overallSummary: r.overall_summary || null,
    startedAt: r.started_at,
    completedAt: r.completed_at || null,
    requestedBy: r.requested_by || null,
    metrics,
    parameters,
  } as AnalysisRunRecord;
}

export async function getAnalysisRunByIdPg(runId: string): Promise<AnalysisRunRecord | null> {
  const row = await pgQueryOne('SELECT * FROM analysis_runs WHERE id = $1 LIMIT 1;', [runId]);
  if (!row) return null;
  const metricRows = await pgQuery('SELECT * FROM analysis_results WHERE analysis_run_id = $1;', [runId]);
  const metrics = metricRows.map((m: any) => ({
    id: m.id,
    resultType: m.result_type || m.metric_name,
    resultValue: m.result_value || m.metric_value,
    numericValue: m.numeric_value !== null && m.numeric_value !== undefined ? Number(m.numeric_value) : null,
    unit: m.unit,
    verificationStatus: m.verification_status || m.status || 'info',
    resultDetails: parseJsonSafe(m.result_details, {}),
  }));
  const paramRows = await pgQuery('SELECT * FROM engineering_parameters WHERE analysis_run_id = $1;', [runId]);
  const parameters = paramRows.map((p: any) => ({
    parameterName: p.parameter_name,
    parameterValue: parseJsonSafe(p.parameter_value, null),
    unit: p.unit,
    parameterCategory: p.parameter_category,
  }));
  return mapPgRunRow(row, metrics, parameters);
}

export async function executeAndSaveAnalysisPg(input: AnalysisExecutionInput): Promise<AnalysisRunRecord> {
  const project = await getProjectByIdPg(input.projectId);
  if (!project) throw new Error('Project not found');

  let resolvedComponentId: string | null = null;
  let resolvedComponentRev: string | null = input.componentRevision || null;
  if (input.componentId) {
    const comp = await pgQueryOne(
      'SELECT id, active_revision FROM project_components WHERE id = $1 AND project_id = $2 AND deleted_at IS NULL LIMIT 1;',
      [input.componentId, input.projectId]
    );
    if (!comp) throw new Error('Component does not belong to this project');
    resolvedComponentId = comp.id;
    if (!resolvedComponentRev) resolvedComponentRev = comp.active_revision || 'Rev A';
  }

  const baseParams = project.parameters || {};
  const resolveMaterial = await buildPgMaterialResolver(input, baseParams);
  const run = analysisService.computeAnalysisRun(input, baseParams, resolveMaterial);
  const versionId = input.projectVersionId || project.currentVersion || 'v1.0';
  const requestedBy = input.requestedBy || 'user-default-owner';

  const paramCats: Record<string, { cat: string; unit: string }> = {
    diameter: { cat: 'geometry', unit: 'mm' },
    length: { cat: 'geometry', unit: 'mm' },
    torque: { cat: 'loading', unit: 'N·m' },
    force: { cat: 'loading', unit: 'N' },
    rpm: { cat: 'loading', unit: 'RPM' },
    safetyFactor: { cat: 'criteria', unit: 'x' },
    temperature: { cat: 'operating', unit: '°C' },
    criterion: { cat: 'criteria', unit: '' },
    materialId: { cat: 'material', unit: '' },
  };

  await pgWithTransaction(async (client) => {
    await client.query(
      `INSERT INTO analysis_runs (
         id, project_id, component_id, component_revision, project_version_id, analysis_type,
         calculation_engine_version, calculation_method, source, assumptions_json,
         material_snapshot, inputs_snapshot, results_snapshot, status, is_outdated,
         overall_summary, started_at, completed_at, requested_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 0, $15, $16, $17, $18);`,
      [
        run.runId,
        input.projectId,
        resolvedComponentId,
        resolvedComponentRev,
        versionId,
        run.analysisType,
        run.engineVersion,
        run.calcMethod,
        run.source,
        JSON.stringify(run.assumptions),
        JSON.stringify(run.materialSnapshot),
        JSON.stringify(run.params),
        JSON.stringify(run.computed),
        run.status,
        run.summary,
        run.startedAt,
        run.completedAt,
        requestedBy,
      ]
    );

    for (const m of run.metricRows) {
      await client.query(
        `INSERT INTO analysis_results (
           id, analysis_run_id, metric_name, metric_value, result_type, result_value,
           numeric_value, unit, status, verification_status, result_details, summary, created_at
         ) VALUES ($1, $2, $3, $4, $3, $4, $5, $6, $7, $7, $8, $9, $10);`,
        [
          `ares-${randomUUID().slice(0, 12)}`,
          run.runId,
          m.type,
          m.value,
          m.numeric,
          m.unit,
          m.verification,
          JSON.stringify(m.details),
          null,
          run.completedAt,
        ]
      );
    }

    for (const [k, v] of Object.entries(run.params)) {
      if (v === undefined) continue;
      const meta = paramCats[k] || { cat: 'general', unit: '' };
      await client.query(
        `INSERT INTO engineering_parameters (id, analysis_run_id, parameter_name, parameter_value, unit, parameter_category)
         VALUES ($1, $2, $3, $4, $5, $6);`,
        [`epar-${randomUUID().slice(0, 12)}`, run.runId, k, JSON.stringify(v) ?? 'null', meta.unit, meta.cat]
      );
    }

    await client.query(
      `INSERT INTO audit_logs (id, user_id, project_id, action_type, entity_type, entity_id, action_summary, metadata_json, timestamp, source)
       VALUES ($1, $2, $3, 'analysis_executed', 'analysis_run', $4, $5, $6, $7, 'api');`,
      [
        `aud-${randomUUID()}`,
        requestedBy,
        input.projectId,
        run.runId,
        `Executed ${run.analysisType} analysis (${run.status.toUpperCase()}): ${run.summary}`,
        JSON.stringify({ analysisType: run.analysisType, status: run.status }),
        run.completedAt,
      ]
    );
  });

  const saved = await getAnalysisRunByIdPg(run.runId);
  if (!saved) throw new Error('Analysis run was not persisted');
  return saved;
}

// ─────────────────────────────────────────────────────────────────────────────
// CAD models
// ─────────────────────────────────────────────────────────────────────────────

function mapPgCadRow(row: any): CadModelRecord {
  const geometrySpec = parseJsonSafe(row.geometry_spec, {
    geometryType: 'solid_shaft',
    unit: 'mm',
    sections: [],
    sourceAnalysisRunId: row.analysis_run_id || '',
  });
  const validationReport = parseJsonSafe<Record<string, any>>(row.validation_report, {});
  const boundingBox = parseJsonSafe<Record<string, any>>(row.bounding_box, {});
  return {
    id: row.id,
    projectId: row.project_id,
    componentId: row.component_id || null,
    analysisRunId: row.analysis_run_id || '',
    projectVersionId: row.project_version_id || null,
    revisionCode: row.revision_code || 'CAD-REV-1',
    modelFormat: 'STEP',
    geometryType: 'solid_shaft',
    geometrySpec: geometrySpec as ShaftGeometrySpecification,
    fileId: row.file_id || '',
    tessellationFileId: row.tessellation_file_id || '',
    checksum: row.checksum || '',
    stlFileId: row.stl_file_id || validationReport.stlFileId || null,
    stlChecksum: row.stl_checksum || validationReport.stlChecksum || null,
    validationStatus: (row.validation_status || 'PENDING') as CadModelRecord['validationStatus'],
    validationReport,
    kernelVersion: row.kernel_version || 'OCP',
    volumeMm3: Number(row.volume_mm3) || 0,
    boundingBox,
    status: row.status || 'ACTIVE',
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    stepDownloadUrl: `/api/projects/${row.project_id}/cad-models/${row.id}/step`,
    stlDownloadUrl: row.stl_file_id || validationReport.stlFileId ? `/api/projects/${row.project_id}/cad-models/${row.id}/stl` : null,
    jobStatus: (row.job_status || 'SUCCEEDED') as CadJobStatus,
    jobError: row.job_error || null,
    jobSequence: Number(row.job_sequence) || 0,
    changedParameters: parseJsonSafe(row.changed_parameters, null),
    sourceCalculationVersion: row.source_calculation_version || null,
    archivedAt: row.archived_at || null,
    materialId: row.material_id || null,
    materialSnapshot: parseJsonSafe(row.material_snapshot_json, null),
  };
}

export async function assignCadMaterialPg(
  projectId: string,
  modelId: string,
  materialId: string,
  actorUserId: string
): Promise<{ model: CadModelRecord; warnings: string[] }> {
  const existing = await getCadModelPg(projectId, modelId, false);
  if (!existing) {
    throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, `CAD model '${modelId}' was not found for project '${projectId}'.`);
  }
  const material = await getMaterialPg(materialId);
  if (!material) {
    throw new CadGenerationError('MATERIAL_NOT_FOUND', 404, `Material '${materialId}' was not found in the materials catalog.`);
  }
  const snapshot = buildMaterialSnapshot(material, material.properties || []);
  const now = new Date().toISOString();
  await pgExecute(
    'UPDATE cad_models SET material_id = $1, material_snapshot_json = $2, updated_at = $3 WHERE id = $4 AND project_id = $5;',
    [materialId, JSON.stringify(snapshot), now, modelId, projectId]
  );
  const warnings: string[] = [];
  let sourceMaterialId: string | null = null;
  if (existing.analysisRunId) {
    const runRow = await pgQueryOne('SELECT material_snapshot FROM analysis_runs WHERE id = $1 LIMIT 1;', [existing.analysisRunId]);
    const snap = parseJsonSafe<any>(runRow?.material_snapshot, null);
    sourceMaterialId = snap?.id || snap?.materialId || null;
  }
  if (sourceMaterialId && sourceMaterialId !== materialId) {
    warnings.push(
      `Assigned material differs from the source analysis material (${sourceMaterialId}). The source analysis results do not cover ${material.name}; re-run the shaft analysis with this material before relying on its factor of safety. Geometry was not changed.`
    );
  }
  warnings.push('Material assignment records engineering properties for reporting; it does not perform finite-element or stress simulation.');
  const model = await getCadModelPg(projectId, modelId, false);
  return { model: model!, warnings };
}

export async function listCadModelsPg(projectId: string, includeArchived = false): Promise<CadModelRecord[]> {
  const rows = await pgQuery(
    `SELECT * FROM cad_models WHERE project_id = $1 ${includeArchived ? '' : 'AND archived_at IS NULL'} ORDER BY created_at DESC;`,
    [projectId]
  );
  return rows.map(mapPgCadRow);
}

export async function archiveCadModelPg(projectId: string, modelId: string): Promise<CadModelRecord> {
  const existing = await getCadModelPg(projectId, modelId, false);
  if (!existing) throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, 'CAD model not found.');
  const now = new Date().toISOString();
  await pgExecute(
    `UPDATE cad_models SET archived_at = $1, status = 'ARCHIVED', updated_at = $1 WHERE id = $2 AND project_id = $3;`,
    [now, modelId, projectId]
  );
  return (await getCadModelPg(projectId, modelId, false))!;
}

export async function deleteCadModelPg(projectId: string, modelId: string): Promise<void> {
  const existing = await getCadModelPg(projectId, modelId, false);
  if (!existing) throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, 'CAD model not found.');
  if (existing.jobStatus !== 'FAILED' && existing.jobStatus !== 'SUPERSEDED') {
    throw new CadGenerationError(
      'CAD_MODEL_DELETE_CONFLICT',
      409,
      `CAD model ${existing.revisionCode} has job status ${existing.jobStatus}; only FAILED or SUPERSEDED models can be permanently deleted. Archive the model instead.`
    );
  }
  for (const fileId of [existing.fileId, existing.stlFileId, existing.tessellationFileId]) {
    if (fileId) await deletePgArtifact(fileId);
  }
  await pgExecute('DELETE FROM cad_models WHERE id = $1 AND project_id = $2;', [modelId, projectId]);
}

export async function listCadAnalysisSourcesPg(projectId: string) {
  const runs = await getProjectAnalysesPg(projectId);
  return runs.map((run: any) => {
    let derivable = false;
    let derivationPreview: { sections: any[]; totalLengthMm: number; maxDiameterMm: number } | null = null;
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

export async function getCadModelPg(
  projectId: string,
  modelId: string,
  includeTessellation = true
): Promise<CadModelRecord | null> {
  const row = await pgQueryOne('SELECT * FROM cad_models WHERE id = $1 AND project_id = $2 LIMIT 1;', [modelId, projectId]);
  if (!row) return null;
  const mapped = mapPgCadRow(row);
  if (includeTessellation && mapped.tessellationFileId) {
    try {
      const { buffer } = await readPgArtifact(mapped.tessellationFileId);
      mapped.tessellationPayload = JSON.parse(buffer.toString('utf8'));
    } catch {
      mapped.tessellationPayload = null;
    }
  }
  return mapped;
}

type PgCadInput = {
  projectId: string;
  analysisRunId?: string | null;
  componentId?: string | null;
  geometrySpec?: Partial<ShaftGeometrySpecification>;
  requestedBy?: string;
};

async function prepareCadGenerationPg(input: PgCadInput) {
  const project = await getProjectByIdPg(input.projectId);
  if (!project) {
    throw new CadGenerationError('PROJECT_NOT_FOUND', 404, `Project '${input.projectId}' not found.`);
  }
  const analysisRunId = input.analysisRunId?.trim() || null;
  let run: AnalysisRunRecord | null = null;
  if (analysisRunId) {
    run = await getAnalysisRunByIdPg(analysisRunId);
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
  const prepared = cadGenerationService.prepareGeometrySpec(input, project, run);
  return { project, run, prepared };
}

async function createQueuedCadJobPg(
  input: PgCadInput,
  ctx: Awaited<ReturnType<typeof prepareCadGenerationPg>>
): Promise<CadModelRecord> {
  const { project, run, prepared } = ctx;
  const componentId = input.componentId || run?.componentId || null;
  const now = new Date().toISOString();
  const modelId = `cad-${randomUUID().slice(0, 12)}`;
  const uploadedBy = input.requestedBy || 'system';

  const countRow = await pgQueryOne<{ c: string }>('SELECT COUNT(*)::text AS c FROM cad_models WHERE project_id = $1;', [
    input.projectId,
  ]);
  const revisionCode = `CAD-REV-${Number(countRow?.c || 0) + 1}`;
  const seqRow = await pgQueryOne<{ seq: string }>(
    `SELECT COALESCE(MAX(job_sequence), 0)::text AS seq FROM cad_models
     WHERE project_id = $1 AND COALESCE(component_id, '') = COALESCE($2, '');`,
    [input.projectId, componentId]
  );
  const jobSequence = Number(seqRow?.seq || 0) + 1;
  const prevRow = await pgQueryOne(
    `SELECT * FROM cad_models
     WHERE project_id = $1 AND COALESCE(component_id, '') = COALESCE($2, '')
       AND job_status = 'SUCCEEDED' AND archived_at IS NULL
     ORDER BY job_sequence DESC LIMIT 1;`,
    [input.projectId, componentId]
  );
  const previous = prevRow ? mapPgCadRow(prevRow) : null;
  const changedParameters = computeChangedParameters(previous, prepared.normalizedSpec, prepared.analysisRunId);

  // Phase 6: preserve the engineering material association (source
  // analysis snapshot wins; otherwise the project material selection).
  const runMaterialId = (run as any)?.materialSnapshot?.id || (run as any)?.materialSnapshot?.materialId || null;
  const selection = runMaterialId ? null : await getProjectMaterialSelectionPg(input.projectId);
  const cadMaterialId = runMaterialId || selection?.material_id || null;
  const cadMaterialSnapshot = runMaterialId
    ? normalizeAnalysisMaterialSnapshot((run as any).materialSnapshot)
    : selection
      ? parseJsonSafe(selection.material_snapshot_json, null)
      : null;

  await pgExecute(
    `INSERT INTO cad_models (
       id, project_id, project_version_id, component_id, analysis_run_id,
       revision_code, model_format, geometry_type, geometry_spec,
       file_id, tessellation_file_id, checksum, stl_file_id, stl_checksum,
       validation_status, validation_report, kernel_version,
       volume_mm3, bounding_box, status, created_by, created_at, updated_at,
       job_status, job_error, job_sequence, changed_parameters, source_calculation_version, archived_at,
       material_id, material_snapshot_json
     ) VALUES ($1, $2, $3, $4, $5, $6, 'STEP', 'solid_shaft', $7, '', '', '', NULL, NULL, 'PENDING', '{}', 'OCP', NULL, '{}', 'GENERATING', $8, $9, $9, 'QUEUED', NULL, $10, $11, $12, NULL, $13, $14);`,
    [
      modelId,
      input.projectId,
      run?.projectVersionId || project.currentVersion || 'v1.0',
      componentId,
      prepared.analysisRunId,
      revisionCode,
      JSON.stringify(prepared.normalizedSpec),
      uploadedBy,
      now,
      jobSequence,
      JSON.stringify(changedParameters),
      prepared.sourceCalculationVersion,
      cadMaterialId,
      cadMaterialSnapshot ? JSON.stringify(cadMaterialSnapshot) : null,
    ]
  );
  const created = await getCadModelPg(input.projectId, modelId, false);
  if (!created) throw new Error('CAD job was not persisted');
  return { ...created, warnings: prepared.warnings };
}

async function executeCadJobPg(
  modelId: string,
  input: PgCadInput,
  ctx: Awaited<ReturnType<typeof prepareCadGenerationPg>>
): Promise<CadModelRecord> {
  const { run, prepared } = ctx;
  const uploadedBy = input.requestedBy || 'system';
  await pgExecute(`UPDATE cad_models SET job_status = 'RUNNING', updated_at = $1 WHERE id = $2;`, [
    new Date().toISOString(),
    modelId,
  ]);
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
    const { stepBuffer, stlBuffer, meshBuffer, viewerPayload, validationReport } =
      cadGenerationService.buildValidatedCadArtifacts(ocpResult, prepared.expectedGeometry);

    const current = await getCadModelPg(input.projectId, modelId, false);
    if (!current) throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, `CAD job '${modelId}' not found.`);
    const revisionCode = current.revisionCode;
    const componentId = current.componentId;

    const stepFile = await storePgArtifact({
      projectId: input.projectId,
      componentId,
      componentRevision: run?.componentRevision || null,
      category: 'cad',
      originalFilename: `shaft-${input.projectId}-${revisionCode}.step`,
      buffer: stepBuffer,
      mimeType: 'application/step',
      uploadedBy,
    });
    const stlFile = await storePgArtifact({
      projectId: input.projectId,
      componentId,
      componentRevision: run?.componentRevision || null,
      category: 'cad',
      originalFilename: `shaft-${input.projectId}-${revisionCode}.stl`,
      buffer: stlBuffer,
      mimeType: 'model/stl',
      uploadedBy,
    });
    (validationReport as any).stlFileId = stlFile.id;
    (validationReport as any).stlChecksum = stlFile.checksum;
    const meshFile = await storePgArtifact({
      projectId: input.projectId,
      componentId,
      componentRevision: run?.componentRevision || null,
      category: 'cad',
      originalFilename: `shaft-${input.projectId}-${revisionCode}.mesh.json`,
      buffer: meshBuffer,
      mimeType: 'application/json',
      uploadedBy,
    });

    const now = new Date().toISOString();
    let jobStatus: CadJobStatus = 'SUCCEEDED';
    await pgWithTransaction(async (client) => {
      const newer = await client.query(
        `SELECT id FROM cad_models
         WHERE project_id = $1 AND COALESCE(component_id, '') = COALESCE($2, '')
           AND job_sequence > $3 AND job_status = 'SUCCEEDED' AND id != $4
         LIMIT 1;`,
        [input.projectId, componentId, current.jobSequence, modelId]
      );
      jobStatus = newer.rows.length > 0 ? 'SUPERSEDED' : 'SUCCEEDED';
      await client.query(
        `UPDATE cad_models SET
           file_id = $1, tessellation_file_id = $2, checksum = $3, stl_file_id = $4, stl_checksum = $5,
           validation_status = 'VALIDATED', validation_report = $6, kernel_version = $7,
           volume_mm3 = $8, bounding_box = $9, status = $10, job_status = $11, job_error = NULL, updated_at = $12
         WHERE id = $13;`,
        [
          stepFile.id,
          meshFile.id,
          stepFile.checksum,
          stlFile.id,
          stlFile.checksum,
          JSON.stringify(validationReport),
          ocpResult.kernelVersion || 'OCP',
          ocpResult.volumeMm3 ?? null,
          JSON.stringify(ocpResult.boundingBox || {}),
          jobStatus === 'SUPERSEDED' ? 'SUPERSEDED' : 'ACTIVE',
          jobStatus,
          now,
          modelId,
        ]
      );
      await client.query(
        `INSERT INTO audit_logs (id, user_id, project_id, action_type, entity_type, entity_id, action_summary, metadata_json, timestamp, source)
         VALUES ($1, $2, $3, 'cad.model_generated', 'cad_model', $4, $5, $6, $7, 'api');`,
        [
          `aud-${randomUUID()}`,
          uploadedBy,
          input.projectId,
          modelId,
          `Generated OpenCASCADE B-Rep shaft model ${revisionCode} (V=${ocpResult.volumeMm3} mm³) from analysis ${prepared.analysisRunId}`,
          JSON.stringify({
            analysisRunId: prepared.analysisRunId,
            revisionCode,
            jobStatus,
            volumeMm3: ocpResult.volumeMm3,
            stepFileId: stepFile.id,
            checksum: stepFile.checksum,
            stlFileId: stlFile.id,
            stlChecksum: stlFile.checksum,
            stlTriangleCount: ocpResult.stlExport?.triangleCount ?? null,
          }),
          now,
        ]
      );
    });

    const finished = await getCadModelPg(input.projectId, modelId, false);
    if (!finished) throw new Error('CAD model was not persisted');
    return { ...finished, warnings: prepared.warnings, tessellationPayload: viewerPayload };
  } catch (err: any) {
    const message = err?.message || 'CAD generation failed.';
    const code = err instanceof CadGenerationError ? err.code : 'CAD_GENERATION_FAILED';
    await pgExecute(
      `UPDATE cad_models SET job_status = 'FAILED', job_error = $1, validation_status = 'FAILED',
         validation_report = $2, status = 'FAILED', updated_at = $3 WHERE id = $4;`,
      [message, JSON.stringify({ jobErrorCode: code, jobError: message }), new Date().toISOString(), modelId]
    );
    const failed = await getCadModelPg(input.projectId, modelId, false);
    if (!failed) throw err;
    return failed;
  }
}

function throwIfCadJobFailedPg(record: CadModelRecord): CadModelRecord {
  if (record.jobStatus === 'FAILED') {
    const code = (record.validationReport as any)?.jobErrorCode || 'CAD_GENERATION_FAILED';
    const statusCode = code === 'CAD_KERNEL_UNAVAILABLE' ? 503 : code === 'CAD_GEOMETRY_INVALID' ? 422 : 500;
    throw new CadGenerationError(code, statusCode, record.jobError || 'CAD generation failed.');
  }
  return record;
}

export async function generateShaftCadModelPg(input: PgCadInput): Promise<CadModelRecord> {
  const ctx = await prepareCadGenerationPg(input);
  const queued = await createQueuedCadJobPg(input, ctx);
  const finished = await executeCadJobPg(queued.id, input, ctx);
  return throwIfCadJobFailedPg(finished);
}

export async function startShaftCadModelJobPg(input: PgCadInput): Promise<CadModelRecord> {
  const ctx = await prepareCadGenerationPg(input);
  const queued = await createQueuedCadJobPg(input, ctx);
  setImmediate(() => {
    executeCadJobPg(queued.id, input, ctx).catch(() => undefined);
  });
  return queued;
}

async function resolveFromAnalysisSpecPg(projectId: string, fromAnalysisRunId: string) {
  const run = await getAnalysisRunByIdPg(fromAnalysisRunId);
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
  return { geometrySpec, analysisRunId: run.id };
}

export async function generateShaftCadModelFromAnalysisPg(input: {
  projectId: string;
  fromAnalysisRunId: string;
  componentId?: string | null;
  requestedBy?: string;
}): Promise<CadModelRecord> {
  const { geometrySpec, analysisRunId } = await resolveFromAnalysisSpecPg(input.projectId, input.fromAnalysisRunId);
  return generateShaftCadModelPg({
    projectId: input.projectId,
    analysisRunId,
    componentId: input.componentId ?? null,
    geometrySpec,
    requestedBy: input.requestedBy,
  });
}

export async function startShaftCadModelJobFromAnalysisPg(input: {
  projectId: string;
  fromAnalysisRunId: string;
  componentId?: string | null;
  requestedBy?: string;
}): Promise<CadModelRecord> {
  const { geometrySpec, analysisRunId } = await resolveFromAnalysisSpecPg(input.projectId, input.fromAnalysisRunId);
  return startShaftCadModelJobPg({
    projectId: input.projectId,
    analysisRunId,
    componentId: input.componentId ?? null,
    geometrySpec,
    requestedBy: input.requestedBy,
  });
}

export async function getCadModelStepFilePg(projectId: string, modelId: string) {
  const model = await getCadModelPg(projectId, modelId, false);
  if (!model || !model.fileId) {
    throw new CadGenerationError('CAD_MODEL_NOT_FOUND', 404, 'CAD model or STEP artifact not found.');
  }
  return readPgArtifact(model.fileId);
}

export async function getCadModelStlFilePg(projectId: string, modelId: string) {
  const model = await getCadModelPg(projectId, modelId, false);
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
  return readPgArtifact(model.stlFileId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Reports
// ─────────────────────────────────────────────────────────────────────────────

function mapPgReportRow(row: any): SavedReportRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    analysisRunId: row.analysis_run_id || null,
    projectVersionId: row.project_version_id || null,
    reportName: row.report_name,
    reportType: row.report_type,
    reportNumber: row.report_number,
    version: Number(row.version) || 1,
    fileId: row.file_id || null,
    jsonFileId: row.json_file_id || null,
    checksum: row.checksum || null,
    generationStatus: row.generation_status || 'completed',
    aiAssisted: Number(row.ai_assisted) === 1,
    generatedBy: row.generated_by || 'system',
    generatedAt: row.generated_at,
    downloadUrl: `/api/projects/${row.project_id}/reports/${row.id}/download`,
    resultsSnapshot: parseJsonSafe(row.results_snapshot, {}),
  };
}

export async function getReportByIdPg(reportId: string): Promise<SavedReportRecord | null> {
  const row = await pgQueryOne('SELECT * FROM reports WHERE id = $1 LIMIT 1;', [reportId]);
  return row ? mapPgReportRow(row) : null;
}

export async function generateReportPg(
  projectId: string,
  options: { analysisRunId?: string; generatedBy?: string; aiAssisted?: boolean } = {}
) {
  const project = await getProjectByIdPg(projectId);
  if (!project) throw new ReportNotFoundError(`Project '${projectId}' not found.`);
  const analysisRunId = options.analysisRunId?.trim();
  if (!analysisRunId) {
    throw new ReportInputError('Explicit analysisRunId is required to compile an authoritative engineering report.');
  }
  const run = await getAnalysisRunByIdPg(analysisRunId);
  if (!run) throw new ReportNotFoundError(`Analysis run '${analysisRunId}' not found.`);
  if (run.projectId !== projectId) {
    throw new ReportNotFoundError(`Analysis run '${analysisRunId}' does not belong to project '${projectId}'.`);
  }

  const versions = await getProjectVersionsPg(projectId);
  const reportData = reportService.compileProjectReportFromSnapshot(project, run, versions);

  if (
    (reportData.calculations.factorOfSafety !== null && !Number.isFinite(reportData.calculations.factorOfSafety)) ||
    !Number.isFinite(reportData.calculations.equivalentStressMPa) ||
    !Number.isFinite(reportData.calculations.maxDeflectionMm)
  ) {
    throw new Error('Engineering calculations did not yield finite results; report generation aborted.');
  }

  const generatedBy = options.generatedBy || 'user-default-owner';
  const now = new Date().toISOString();
  const reportId = `rpt-${randomUUID().slice(0, 12)}`;
  const { buffer: pdfBuffer } = pdfService.generateReportPdfBuffer(reportData);
  const jsonBuffer = Buffer.from(JSON.stringify({ reportId, reportGeneratedAt: now, ...reportData }, null, 2), 'utf8');
  const pdfFilename = `Engineering-Report-${reportData.projectId}-${reportData.revision}.pdf`;
  const jsonFilename = `Engineering-Report-${reportData.projectId}-${reportData.revision}.json`;

  const pdfFile = await storePgArtifact({
    projectId,
    category: 'reports',
    originalFilename: pdfFilename,
    buffer: pdfBuffer,
    mimeType: 'application/pdf',
    uploadedBy: generatedBy,
  });
  const jsonFile = await storePgArtifact({
    projectId,
    category: 'reports',
    originalFilename: jsonFilename,
    buffer: jsonBuffer,
    mimeType: 'application/json',
    uploadedBy: generatedBy,
  });

  const verRow = await pgQueryOne<{ m: string }>('SELECT COALESCE(MAX(version), 0)::text AS m FROM reports WHERE project_id = $1;', [
    projectId,
  ]);
  const nextVersion = Number(verRow?.m || 0) + 1;
  const reportNumber = `RPT-${projectId.replace(/^proj-/, '').slice(0, 8).toUpperCase()}-V${nextVersion}`;
  const reportType = options.aiAssisted ? 'AI_ASSISTED' : 'PDF_ENGINEERING';

  await pgWithTransaction(async (client) => {
    await client.query(
      `INSERT INTO reports (
         id, project_id, analysis_run_id, project_version_id, report_name, report_type,
         report_number, version, file_id, json_file_id,
         inputs_snapshot, material_snapshot, results_snapshot, standards_snapshot,
         calculation_engine_version, generation_status, ai_assisted, checksum, generated_by, generated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'completed', $16, $17, $18, $19);`,
      [
        reportId,
        projectId,
        reportData.traceability.analysisRunId || null,
        reportData.revision,
        `${reportData.projectName} - Engineering Design Report (v${nextVersion})`,
        reportType,
        reportNumber,
        nextVersion,
        pdfFile.id,
        jsonFile.id,
        JSON.stringify(reportData.designRequirements),
        JSON.stringify(reportData.material),
        JSON.stringify({
          ...reportData.calculations,
          overallStatus: reportData.verification.overallStatus,
          passedCount: reportData.verification.passedCount,
          failedCount: reportData.verification.failedCount,
          traceability: reportData.traceability,
        }),
        JSON.stringify(reportData.verification.checks.map((c) => c.standardReference)),
        reportData.traceability.solverVersion || '2.4.0',
        options.aiAssisted ? 1 : 0,
        pdfFile.checksum,
        generatedBy,
        now,
      ]
    );
    await client.query(
      `INSERT INTO audit_logs (id, user_id, project_id, action_type, entity_type, entity_id, action_summary, metadata_json, timestamp, source)
       VALUES ($1, $2, $3, 'report_generated', 'report', $4, $5, $6, $7, 'api');`,
      [
        `aud-${randomUUID()}`,
        generatedBy,
        projectId,
        reportId,
        `Generated engineering PDF report ${reportNumber} (${reportData.verification.overallStatus})`,
        JSON.stringify({
          reportId,
          fileId: pdfFile.id,
          checksum: pdfFile.checksum,
          factorOfSafety: reportData.calculations.factorOfSafety,
        }),
        now,
      ]
    );
  });

  const savedReport = await getReportByIdPg(reportId);
  if (!savedReport) throw new Error('Report was not persisted');
  return {
    reportId,
    report: savedReport,
    reportData,
    jsonDocumentId: jsonFile.id,
    pdfDocumentId: pdfFile.id,
    pdfFileId: pdfFile.id,
    jsonFileId: jsonFile.id,
    pdfFilePath: pdfFile.storagePath,
    pdfDownloadUrl: savedReport.downloadUrl,
    reportDownloadUrl: savedReport.downloadUrl,
  };
}

export async function readReportArtifactPg(projectId: string, reportId: string, format: string) {
  const report = await getReportByIdPg(reportId);
  const targetFileId = format === 'json' ? report?.jsonFileId : report?.fileId;
  if (!report || report.projectId !== projectId || !targetFileId) return null;
  const { file, buffer } = await readPgArtifact(targetFileId);
  return { report, file, buffer };
}

// ─────────────────────────────────────────────────────────────────────────────
// Project history dossier (Postgres)
// ─────────────────────────────────────────────────────────────────────────────

export async function getProjectHistoryPg(projectId: string) {
  const project = await getProjectByIdPg(projectId, true);
  if (!project) return null;

  const { getProjectComponentsPg, listComponentRevisionsPg, getProjectReportsPg, getProjectConversationsPg } =
    await import('./projectPgService.js');
  const components = await getProjectComponentsPg(projectId);
  const componentRevisions: any[] = [];
  for (const c of components) {
    const revs = await listComponentRevisionsPg(projectId, c.id);
    componentRevisions.push(...revs);
  }
  const designVersions = await getProjectVersionsPg(projectId);
  const filesRaw = await pgQuery('SELECT * FROM files WHERE project_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC;', [projectId]);
  const files = filesRaw.map((f: any) => ({
    id: f.id,
    projectId: f.project_id,
    componentId: f.component_id || null,
    componentRevision: f.component_revision || null,
    originalFilename: f.original_filename,
    storedFilename: f.stored_filename,
    fileType: f.file_type,
    mimeType: f.mime_type,
    fileSize: Number(f.file_size) || 0,
    storagePath: f.storage_path,
    checksum: f.checksum,
    category: f.category,
    formatCategory: f.category,
    processingStatus: 'stored',
    uploadedBy: f.uploaded_by,
    createdAt: f.created_at,
  }));
  const runRows = await pgQuery('SELECT * FROM analysis_runs WHERE project_id = $1 ORDER BY started_at DESC;', [projectId]);
  const { mapPgAnalysisRow } = await import('./projectPgService.js');
  const analysisRuns = runRows.map(mapPgAnalysisRow);
  const reports = await getProjectReportsPg(projectId);
  const conversationsRaw = await getProjectConversationsPg(projectId);
  const conversations = conversationsRaw.map((c: any) => ({
    id: c.id,
    title: c.title,
    userId: c.userId || null,
    activeComponentId: null,
    componentRevision: null,
    lastAgentExecutionId: null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt || c.createdAt,
    messageCount: c.messageCount ?? 0,
  }));
  const auditRows = await pgQuery(
    'SELECT * FROM audit_logs WHERE project_id = $1 ORDER BY timestamp DESC LIMIT 100;',
    [projectId]
  );
  const auditLogs = auditRows.map((a: any) => ({
    id: a.id,
    userId: a.user_id,
    projectId: a.project_id,
    actionType: a.action_type,
    entityType: a.entity_type,
    entityId: a.entity_id,
    actionSummary: a.action_summary,
    metadata: parseJsonSafe(a.metadata_json, {}),
    timestamp: a.timestamp,
    source: a.source,
  }));

  return {
    project,
    components,
    componentRevisions,
    designVersions,
    files,
    analysisRuns,
    dfmInspections: [],
    camInspections: [],
    processPlans: [],
    simulations: [],
    reports,
    conversations,
    agentExecutions: [],
    agenticWorkflows: [],
    approvals: [],
    auditLogs,
    summaryCounts: {
      components: components.length,
      componentRevisions: componentRevisions.length,
      designVersions: designVersions.length,
      files: files.length,
      analysisRuns: analysisRuns.length,
      dfmInspections: 0,
      camInspections: 0,
      processPlans: 0,
      simulations: 0,
      reports: reports.length,
      conversations: conversations.length,
      agentExecutions: 0,
      agenticWorkflows: 0,
      approvals: 0,
      auditLogs: auditLogs.length,
    },
  };
}
