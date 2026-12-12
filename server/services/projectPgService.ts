import { randomUUID } from 'node:crypto';
import { pgExecute, pgQuery, pgQueryOne, pgWithTransaction } from '../db/pgClient.js';
import type { ProjectQueryOptions } from './projectService.js';

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapPgProjectRow(row: any, meta: {
  componentCount?: number;
  reportCount?: number;
  fileCount?: number;
  storageBytes?: number;
  lastAnalysisStatus?: string | null;
  lastAnalysisAt?: string | null;
  ownerName?: string;
} = {}) {
  const lastModified = row.lastmodified ?? row.lastModified;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    type: row.type,
    status: row.status,
    progress: Number(row.progress) || 0,
    lastModified,
    created: row.created,
    parameters: parseJsonSafe(row.parameters, {}),
    tags: parseJsonSafe(row.tags, []),
    workspaceId: row.workspace_id || 'ws-default',
    ownerId: row.owner_id || 'user-default-owner',
    ownerName: meta.ownerName || 'Workspace User',
    projectCode: row.project_code || `MC-${String(row.id).replace(/^proj-/, '').slice(0, 8).toUpperCase()}`,
    engineeringCategory: row.engineering_category || row.type || 'Shaft Design',
    currentVersion: row.current_version || 'v1.0',
    lastOpenedAt: row.last_opened_at || lastModified,
    deletedAt: row.deleted_at || null,
    optimisticVersion: Number(row.optimistic_version) || 1,
    componentCount: meta.componentCount ?? 0,
    reportCount: meta.reportCount ?? 0,
    fileCount: meta.fileCount ?? 0,
    storageBytes: meta.storageBytes ?? 0,
    lastAnalysisStatus: meta.lastAnalysisStatus ?? null,
    lastAnalysisAt: meta.lastAnalysisAt ?? null,
  };
}

async function hydratePgProject(row: any) {
  if (!row) return null;
  const [compAgg, rptAgg, fileAgg, latestRun, owner] = await Promise.all([
    pgQueryOne<{ c: string }>('SELECT COUNT(*)::text AS c FROM project_components WHERE project_id = $1;', [row.id]),
    pgQueryOne<{ c: string }>('SELECT COUNT(*)::text AS c FROM reports WHERE project_id = $1;', [row.id]),
    pgQueryOne<{ c: string; s: string }>(
      'SELECT COUNT(*)::text AS c, COALESCE(SUM(file_size), 0)::text AS s FROM files WHERE project_id = $1 AND deleted_at IS NULL;',
      [row.id]
    ),
    pgQueryOne<{ status: string; completed_at: string | null; started_at: string }>(
      'SELECT status, completed_at, started_at FROM analysis_runs WHERE project_id = $1 ORDER BY started_at DESC LIMIT 1;',
      [row.id]
    ),
    pgQueryOne<{ name: string }>('SELECT name FROM users WHERE id = $1;', [row.owner_id || 'user-default-owner']),
  ]);

  return mapPgProjectRow(row, {
    componentCount: Number(compAgg?.c || 0),
    reportCount: Number(rptAgg?.c || 0),
    fileCount: Number(fileAgg?.c || 0),
    storageBytes: Number(fileAgg?.s || 0),
    lastAnalysisStatus: latestRun?.status ?? null,
    lastAnalysisAt: latestRun ? latestRun.completed_at || latestRun.started_at : null,
    ownerName: owner?.name || 'Workspace User',
  });
}

export async function getAllProjectsPg(options: { includeDeleted?: boolean; workspaceIds?: string[]; userId?: string } = {}) {
  const sql = options.includeDeleted
    ? 'SELECT * FROM projects ORDER BY lastModified DESC;'
    : 'SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY lastModified DESC;';
  const rows = await pgQuery(sql);
  const filtered =
    options.workspaceIds && options.workspaceIds.length > 0
      ? rows.filter((r: any) => options.workspaceIds!.includes(r.workspace_id || 'ws-default') || r.owner_id === options.userId)
      : rows;
  return Promise.all(filtered.map((r: any) => hydratePgProject(r)));
}

export async function queryProjectsPg(opts: ProjectQueryOptions = {}) {
  let all = (await getAllProjectsPg({
    includeDeleted: opts.includeDeleted,
    workspaceIds: opts.workspaceIds,
    userId: opts.userId,
  })) as any[];

  if (opts.search && opts.search.trim()) {
    const q = opts.search.trim().toLowerCase();
    all = all.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.projectCode && p.projectCode.toLowerCase().includes(q)) ||
        (p.description && p.description.toLowerCase().includes(q)) ||
        (p.tags && p.tags.some((t: string) => t.toLowerCase().includes(q)))
    );
  }
  if (opts.category && opts.category !== 'All') {
    const cat = opts.category.toLowerCase();
    all = all.filter(
      (p) =>
        p.type.toLowerCase().includes(cat) ||
        (p.engineeringCategory && p.engineeringCategory.toLowerCase().includes(cat))
    );
  }
  if (opts.status && opts.status !== 'All') {
    all = all.filter((p) => p.status.toLowerCase() === opts.status!.toLowerCase());
  }
  if (opts.ownerId && opts.ownerId !== 'All') {
    all = all.filter((p) => p.ownerId === opts.ownerId);
  }
  if (opts.materialId && opts.materialId !== 'All') {
    all = all.filter((p) => p.parameters?.materialId === opts.materialId);
  }

  const sortBy = opts.sortBy || 'lastModified';
  const dir = opts.sortDir === 'asc' ? 1 : -1;
  all.sort((a: any, b: any) => String(a[sortBy] || '').localeCompare(String(b[sortBy] || '')) * dir);

  const total = all.length;
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  return {
    items: all.slice(offset, offset + limit),
    total,
    limit,
    offset,
  };
}

export async function getProjectDashboardStatsPg(options: { workspaceIds?: string[]; userId?: string } = {}) {
  const projects = (await getAllProjectsPg({
    includeDeleted: true,
    workspaceIds: options.workspaceIds,
    userId: options.userId,
  })) as any[];
  const activeList = projects.filter((p) => !p.deletedAt);
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;

  return {
    totalProjects: activeList.length,
    activeProjects: activeList.filter((p) => ['Active', 'In Progress'].includes(p.status)).length,
    completedProjects: activeList.filter((p) => ['Completed', 'Approved'].includes(p.status)).length,
    draftProjects: activeList.filter((p) => p.status === 'Draft').length,
    archivedProjects: activeList.filter((p) => p.status === 'Archived').length,
    deletedProjects: projects.filter((p) => Boolean(p.deletedAt)).length,
    recentlyUpdated: activeList.filter((p) => new Date(p.lastModified).getTime() >= weekAgo).length,
    storageBytes: activeList.reduce((acc, p) => acc + (p.storageBytes || 0), 0),
  };
}

export async function getProjectByIdPg(id: string, includeDeleted = false) {
  const sql = includeDeleted
    ? 'SELECT * FROM projects WHERE id = $1 LIMIT 1;'
    : 'SELECT * FROM projects WHERE id = $1 AND deleted_at IS NULL LIMIT 1;';
  const row = await pgQueryOne(sql, [id]);
  return row ? hydratePgProject(row) : null;
}

export async function createProjectPg(data: any, user?: { id?: string; workspaceIds?: string[]; name?: string }) {
  const now = new Date().toISOString();
  const id = data.id || `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const ownerId = user?.id || data.ownerId || 'user-default-owner';
  const workspaceId = data.workspaceId || user?.workspaceIds?.[0] || 'ws-default';
  const projectCode = data.projectCode || `MC-${id.replace(/^proj-/, '').slice(0, 8).toUpperCase()}`;

  await pgWithTransaction(async (client) => {
    await client.query(
      `INSERT INTO projects (
         id, name, description, type, status, progress, lastModified, created,
         parameters, tags, workspace_id, owner_id, project_code,
         engineering_category, current_version, last_opened_at, optimistic_version
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 1);`,
      [
        id,
        data.name || 'Untitled Engineering Project',
        data.description || '',
        data.type || 'Shaft Design',
        data.status || 'Draft',
        data.progress ?? 0,
        now,
        now,
        JSON.stringify(data.parameters || {}),
        JSON.stringify(data.tags || []),
        workspaceId,
        ownerId,
        projectCode,
        data.engineeringCategory || data.type || 'Shaft Design',
        'v1.0',
        now,
      ]
    );

    await client.query(
      `INSERT INTO audit_logs (id, user_id, project_id, action_type, entity_type, entity_id, action_summary, metadata_json, timestamp, source)
       VALUES ($1, $2, $3, 'project_created', 'project', $3, $4, $5, $6, 'api');`,
      [
        `aud-${randomUUID()}`,
        ownerId,
        id,
        `Created project "${data.name || id}"`,
        JSON.stringify({ projectCode, workspaceId }),
        now,
      ]
    );
  });

  return getProjectByIdPg(id);
}

export async function updateProjectPg(id: string, updates: any, userId?: string) {
  const existing = await getProjectByIdPg(id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const nextParams = updates.parameters ? { ...existing.parameters, ...updates.parameters } : existing.parameters;

  await pgExecute(
    `UPDATE projects
     SET name = $1, description = $2, type = $3, status = $4, progress = $5,
         parameters = $6, tags = $7, lastModified = $8, optimistic_version = optimistic_version + 1
     WHERE id = $9 AND deleted_at IS NULL;`,
    [
      updates.name ?? existing.name,
      updates.description ?? existing.description,
      updates.type ?? existing.type,
      updates.status ?? existing.status,
      updates.progress ?? existing.progress,
      JSON.stringify(nextParams),
      JSON.stringify(updates.tags ?? existing.tags),
      now,
      id,
    ]
  );

  if (userId) {
    await pgExecute(
      `INSERT INTO audit_logs (id, user_id, project_id, action_type, entity_type, entity_id, action_summary, metadata_json, timestamp, source)
       VALUES ($1, $2, $3, 'project_updated', 'project', $3, $4, '{}', $5, 'api');`,
      [`aud-${randomUUID()}`, userId, id, `Updated project "${updates.name ?? existing.name}"`, now]
    );
  }

  return getProjectByIdPg(id);
}

export async function markProjectOpenedPg(id: string) {
  const now = new Date().toISOString();
  await pgExecute('UPDATE projects SET last_opened_at = $1 WHERE id = $2 AND deleted_at IS NULL;', [now, id]);
  return getProjectByIdPg(id);
}

export async function softDeleteProjectPg(id: string, userId?: string) {
  const now = new Date().toISOString();
  const affected = await pgExecute(
    'UPDATE projects SET deleted_at = $1, deleted_by = $2, lastModified = $1 WHERE id = $3 AND deleted_at IS NULL;',
    [now, userId || 'user', id]
  );
  return affected > 0;
}

export async function restoreProjectPg(id: string) {
  const now = new Date().toISOString();
  await pgExecute(
    'UPDATE projects SET deleted_at = NULL, deleted_by = NULL, lastModified = $1 WHERE id = $2;',
    [now, id]
  );
  return getProjectByIdPg(id);
}

export async function getProjectConversationsPg(projectId: string) {
  const rows = await pgQuery(
    'SELECT * FROM conversations WHERE projectId = $1 AND deleted_at IS NULL ORDER BY createdAt DESC;',
    [projectId]
  );
  const results: any[] = [];
  for (const conv of rows) {
    const msgs = await pgQuery('SELECT * FROM messages WHERE conversationId = $1 ORDER BY timestamp ASC;', [conv.id]);
    results.push({
      id: conv.id,
      projectId: conv.projectid ?? conv.projectId,
      title: conv.title,
      createdAt: conv.createdat ?? conv.createdAt,
      messages: msgs.map((m: any) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        timestamp: m.timestamp,
        type: m.type || m.message_type || undefined,
        structuredData: parseJsonSafe(m.structureddata ?? m.structuredData, undefined),
        actions: parseJsonSafe(m.actions, undefined),
        reasoningChain: parseJsonSafe(m.reasoningchain ?? m.reasoningChain, undefined),
        saved: Boolean(m.saved),
        engineeringResult: parseJsonSafe(m.engineeringresult ?? m.engineeringResult, undefined),
      })),
    });
  }
  return results;
}

export async function createProjectConversationPg(projectId: string, title?: string, userId?: string) {
  const id = `conv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const safeTitle = title || 'Design Session';
  await pgExecute(
    'INSERT INTO conversations (id, projectId, title, createdAt, user_id, updated_at) VALUES ($1, $2, $3, $4, $5, $4);',
    [id, projectId, safeTitle, now, userId || 'user']
  );
  return { id, projectId, title: safeTitle, createdAt: now, messages: [] };
}

export async function getProjectVersionsPg(projectId: string) {
  const rows = await pgQuery('SELECT * FROM design_versions WHERE projectId = $1 ORDER BY createdAt DESC;', [projectId]);
  return rows.map((r: any) => ({
    id: r.id,
    projectId: r.projectid ?? r.projectId,
    version: r.version,
    label: r.label,
    notes: r.notes,
    createdAt: r.createdat ?? r.createdAt,
    author: r.author,
    schemaVersion: Number(r.schemaversion ?? r.schemaVersion ?? 1),
    snapshot: parseJsonSafe(r.snapshot_json, {}),
  }));
}

export async function getProjectComponentsPg(projectId: string) {
  const rows = await pgQuery('SELECT * FROM project_components WHERE project_id = $1 ORDER BY sort_order ASC;', [projectId]);
  return rows.map((r: any) => ({
    id: r.id,
    projectId: r.project_id,
    parentComponentId: r.parent_component_id,
    componentType: r.component_type,
    componentName: r.component_name,
    geometryData: parseJsonSafe(r.geometry_data, {}),
    materialId: r.material_id,
    dimensions: parseJsonSafe(r.dimensions, {}),
    configuration: parseJsonSafe(r.configuration, {}),
    sortOrder: Number(r.sort_order) || 0,
    isVisible: Boolean(r.is_visible),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function getProjectAnalysesPg(projectId: string) {
  const rows = await pgQuery('SELECT * FROM analysis_runs WHERE project_id = $1 ORDER BY started_at DESC;', [projectId]);
  return rows.map((r: any) => ({
    id: r.id,
    projectId: r.project_id,
    projectVersionId: r.project_version_id,
    analysisType: r.analysis_type,
    calculationEngineVersion: r.calculation_engine_version,
    materialSnapshot: parseJsonSafe(r.material_snapshot, {}),
    inputsSnapshot: parseJsonSafe(r.inputs_snapshot, {}),
    resultsSnapshot: parseJsonSafe(r.results_snapshot, {}),
    status: r.status,
    isOutdated: Boolean(r.is_outdated),
    overallSummary: r.overall_summary,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    requestedBy: r.requested_by,
  }));
}

export async function getProjectCadModelsPg(projectId: string) {
  const rows = await pgQuery('SELECT * FROM cad_models WHERE project_id = $1 ORDER BY updated_at DESC;', [projectId]);
  return rows.map((r: any) => ({
    id: r.id,
    projectId: r.project_id,
    projectVersionId: r.project_version_id,
    modelFormat: r.model_format,
    geometrySpec: parseJsonSafe(r.geometry_spec, {}),
    fileId: r.file_id,
    checksum: r.checksum,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function getProjectReportsPg(projectId: string) {
  const rows = await pgQuery('SELECT * FROM reports WHERE project_id = $1 ORDER BY generated_at DESC;', [projectId]);
  return rows.map((r: any) => ({
    id: r.id,
    projectId: r.project_id,
    analysisRunId: r.analysis_run_id,
    projectVersionId: r.project_version_id,
    reportName: r.report_name,
    reportType: r.report_type,
    reportNumber: r.report_number,
    version: Number(r.version) || 1,
    fileId: r.file_id,
    jsonFileId: r.json_file_id,
    inputsSnapshot: parseJsonSafe(r.inputs_snapshot, {}),
    materialSnapshot: parseJsonSafe(r.material_snapshot, {}),
    resultsSnapshot: parseJsonSafe(r.results_snapshot, {}),
    standardsSnapshot: parseJsonSafe(r.standards_snapshot, []),
    calculationEngineVersion: r.calculation_engine_version,
    generationStatus: r.generation_status,
    aiAssisted: Boolean(r.ai_assisted),
    checksum: r.checksum,
    generatedBy: r.generated_by,
    generatedAt: r.generated_at,
  }));
}

const DEFAULT_PG_MATERIALS = [
  {
    id: 'mat-aisi-4140',
    name: 'AISI 4140 Alloy Steel (Normalized / Q&T)',
    category: 'Alloy Steel',
    designation: 'AISI 4140 / EN 42CrMo4',
    specification: 'ASTM A29 / ISO 683-2',
    yield_strength: 655,
    tensile_strength: 1020,
    elastic_modulus: 205000,
    density: 7850,
    poissons_ratio: 0.29,
    max_operating_temp_c: 425,
    iso_material_group: 'P',
    verification_status: 'verified',
    source_type: 'standard',
  },
  {
    id: 'mat-aisi-1045',
    name: 'AISI 1045 Medium Carbon Steel (Cold Drawn)',
    category: 'Carbon Steel',
    designation: 'AISI 1045 / EN C45',
    specification: 'ASTM A108',
    yield_strength: 530,
    tensile_strength: 625,
    elastic_modulus: 205000,
    density: 7850,
    poissons_ratio: 0.29,
    max_operating_temp_c: 350,
    iso_material_group: 'P',
    verification_status: 'verified',
    source_type: 'standard',
  },
  {
    id: 'mat-aisi-316l',
    name: 'AISI 316L Austenitic Stainless Steel',
    category: 'Stainless Steel',
    designation: 'AISI 316L / EN 1.4404',
    specification: 'ASTM A276',
    yield_strength: 290,
    tensile_strength: 580,
    elastic_modulus: 193000,
    density: 8000,
    poissons_ratio: 0.28,
    max_operating_temp_c: 450,
    iso_material_group: 'M',
    verification_status: 'verified',
    source_type: 'standard',
  },
  {
    id: 'mat-al-6061-t6',
    name: 'Aluminum 6061-T6',
    category: 'Aluminum Alloy',
    designation: 'AA 6061-T6',
    specification: 'ASTM B221',
    yield_strength: 276,
    tensile_strength: 310,
    elastic_modulus: 68900,
    density: 2700,
    poissons_ratio: 0.33,
    max_operating_temp_c: 150,
    iso_material_group: 'N',
    verification_status: 'verified',
    source_type: 'standard',
  },
  {
    id: 'mat-ti-6al-4v',
    name: 'Titanium Ti-6Al-4V (Grade 5)',
    category: 'Titanium Alloy',
    designation: 'UNS R56400 / Ti-6Al-4V',
    specification: 'ASTM B348',
    yield_strength: 880,
    tensile_strength: 950,
    elastic_modulus: 113800,
    density: 4430,
    poissons_ratio: 0.34,
    max_operating_temp_c: 400,
    iso_material_group: 'S',
    verification_status: 'verified',
    source_type: 'standard',
  },
];

export async function ensurePgMaterialsSeeded(): Promise<void> {
  const countRow = await pgQueryOne<{ c: string }>('SELECT COUNT(*)::text AS c FROM materials_catalog;');
  if (Number(countRow?.c || 0) > 0) return;
  const now = new Date().toISOString();
  for (const m of DEFAULT_PG_MATERIALS) {
    await pgExecute(
      `INSERT INTO materials_catalog (
         id, name, category, designation, specification, yield_strength, tensile_strength,
         elastic_modulus, density, poissons_ratio, max_operating_temp_c, properties_json,
         resource_origin, created_by, created_at, updated_at, iso_material_group,
         source_type, verification_status
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'system','system',$13,$13,$14,$15,$16)
       ON CONFLICT (id) DO NOTHING;`,
      [
        m.id, m.name, m.category, m.designation, m.specification,
        m.yield_strength, m.tensile_strength, m.elastic_modulus, m.density,
        m.poissons_ratio, m.max_operating_temp_c, JSON.stringify(m),
        now, m.iso_material_group, m.source_type, m.verification_status,
      ]
    );
  }
}

export async function listMaterialsPg(filters: { category?: string; isoGroup?: string; search?: string } = {}) {
  await ensurePgMaterialsSeeded();
  const rows = await pgQuery('SELECT * FROM materials_catalog WHERE is_archived = 0 ORDER BY name ASC;');
  return rows
    .filter((r: any) => {
      if (filters.category && filters.category !== 'All' && r.category !== filters.category) return false;
      if (filters.isoGroup && filters.isoGroup !== 'All' && r.iso_material_group !== filters.isoGroup) return false;
      if (filters.search && filters.search.trim()) {
        const q = filters.search.trim().toLowerCase();
        const hay = `${r.name} ${r.designation || ''} ${r.specification || ''} ${r.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .map((r: any) => ({
      id: r.id,
      name: r.name,
      category: r.category,
      designation: r.designation,
      specification: r.specification,
      yieldStrength: Number(r.yield_strength),
      tensileStrength: Number(r.tensile_strength),
      elasticModulus: Number(r.elastic_modulus),
      density: Number(r.density),
      poissonsRatio: Number(r.poissons_ratio ?? 0.29),
      maxOperatingTempC: r.max_operating_temp_c != null ? Number(r.max_operating_temp_c) : null,
      isoMaterialGroup: r.iso_material_group,
      resourceOrigin: r.resource_origin,
      verificationStatus: r.verification_status,
      sourceType: r.source_type,
      properties: parseJsonSafe(r.properties_json, {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
}

export async function getProjectMaterialSelectionPg(projectId: string) {
  return pgQueryOne(
    'SELECT * FROM project_material_selections WHERE project_id = $1 ORDER BY selected_at DESC LIMIT 1;',
    [projectId]
  );
}

export async function selectProjectMaterialPg(projectId: string, materialId: string, userId: string) {
  await ensurePgMaterialsSeeded();
  const mat = await pgQueryOne('SELECT * FROM materials_catalog WHERE id = $1 LIMIT 1;', [materialId]);
  if (!mat) {
    throw new Error('Material not found');
  }
  const now = new Date().toISOString();
  const selId = `pms-${randomUUID()}`;
  const snapshot = {
    id: mat.id,
    name: mat.name,
    category: mat.category,
    designation: mat.designation,
    specification: mat.specification,
    yieldStrength: Number(mat.yield_strength),
    tensileStrength: Number(mat.tensile_strength),
    elasticModulus: Number(mat.elastic_modulus),
    density: Number(mat.density),
    poissonsRatio: Number(mat.poissons_ratio ?? 0.29),
    verificationStatus: mat.verification_status,
    sourceType: mat.source_type,
  };

  await pgWithTransaction(async (client) => {
    await client.query(
      `INSERT INTO project_material_selections (
         id, project_id, material_id, material_name, verification_status,
         material_snapshot_json, selected_by, selected_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8);`,
      [selId, projectId, mat.id, mat.name, mat.verification_status || 'unverified', JSON.stringify(snapshot), userId, now]
    );

    const projRow = (await client.query('SELECT parameters FROM projects WHERE id = $1;', [projectId])).rows[0];
    const params = parseJsonSafe<Record<string, any>>(projRow?.parameters, {});
    params.materialId = mat.id;
    params.material = mat.name;
    await client.query(
      'UPDATE projects SET parameters = $1, lastModified = $2 WHERE id = $3;',
      [JSON.stringify(params), now, projectId]
    );
  });

  return {
    id: selId,
    projectId,
    materialId: mat.id,
    materialName: mat.name,
    verificationStatus: mat.verification_status,
    materialSnapshot: snapshot,
    selectedBy: userId,
    selectedAt: now,
  };
}
