import { randomUUID, createHash } from 'node:crypto';
import { pgExecute, pgQuery, pgQueryOne, pgWithTransaction } from '../db/pgClient.js';
import { normalizeProjectRequirements, type ProjectQueryOptions } from './projectService.js';
import { materials as systemMaterials } from '../../src/data/materials.ts';
import {
  buildMaterialSnapshot,
  computeCompleteness,
  getMaterialPricesPg,
  getMaterialPropertiesPg,
  mapSourceRow,
} from './materialIntelligence.js';
import { SHAFT_STATIC_SOLVER_VERSION } from '../../src/engineering/shaftStatic/index.ts';

function staticMaterialName(materialId: string | null | undefined): string | null {
  if (!materialId) return null;
  return systemMaterials.find((m: any) => m.id === materialId)?.name || null;
}

export class PgVersionConflictError extends Error {
  code = 'VERSION_CONFLICT';
  status = 409;
  currentVersion: number;
  constructor(currentVersion: number) {
    super(`Project was modified concurrently (current optimistic version ${currentVersion}). Reload and retry.`);
    this.name = 'PgVersionConflictError';
    this.currentVersion = currentVersion;
  }
}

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
    requirements: normalizeProjectRequirements(parseJsonSafe(row.requirements, {})),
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
  all.sort((a: any, b: any) =>
    sortBy === 'progress'
      ? ((Number(a.progress) || 0) - (Number(b.progress) || 0)) * dir
      : String(a[sortBy] || '').localeCompare(String(b[sortBy] || '')) * dir
  );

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

  const idempotencyKey = typeof data.idempotencyKey === 'string' && data.idempotencyKey.trim() ? data.idempotencyKey.trim() : null;
  const idemScope = `project_create:${ownerId}`;
  if (idempotencyKey) {
    const prior = await pgQueryOne(
      'SELECT response_json FROM idempotency_keys WHERE scope = $1 AND idempotency_key = $2 LIMIT 1;',
      [idemScope, idempotencyKey]
    );
    if (prior) {
      const priorProjectId = parseJsonSafe<any>(prior.response_json, {})?.projectId;
      if (priorProjectId) {
        const existing = await getProjectByIdPg(priorProjectId, true);
        if (existing) return existing;
      }
    }
  }

  await pgWithTransaction(async (client) => {
    await client.query(
      `INSERT INTO projects (
         id, name, description, type, status, progress, lastModified, created,
         parameters, tags, workspace_id, owner_id, project_code,
         engineering_category, current_version, last_opened_at, optimistic_version, requirements
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 1, $17);`,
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
        JSON.stringify(normalizeProjectRequirements(data.requirements)),
      ]
    );

    // Initial design version snapshot (honest status: no analysis yet).
    const params = data.parameters || {};
    await client.query(
      `INSERT INTO design_versions (
         id, projectId, version, label, notes, createdAt, author, schemaVersion,
         snapshot_json, parameters, material_id, material_name, factor_of_safety,
         status, calculation_summary, calculation_engine_version
       ) VALUES ($1, $2, 'v1.0', 'Initial design', '', $3, $4, 1, $5, $5, $6, $7, NULL, 'warning', $8, '0.1.0');`,
      [
        `ver-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        id,
        now,
        user?.name || 'Current User',
        JSON.stringify(params),
        params.materialId || null,
        staticMaterialName(params.materialId),
        'Initial snapshot recorded at project creation; no analysis run yet.',
      ]
    );

    // Main shaft component only when the caller supplied real dimensions.
    if (Number(params.diameter) > 0 && Number(params.length) > 0) {
      const dims = { diameterMm: Number(params.diameter), lengthMm: Number(params.length) };
      await client.query(
        `INSERT INTO project_components (
           id, project_id, parent_component_id, component_type, component_name,
           component_code, description, active_revision, status,
           geometry_data, material_id, dimensions, configuration, sort_order, is_visible,
           created_at, updated_at
         ) VALUES ($1, $2, NULL, 'shaft', 'Main Shaft', $3, '', 'Rev A', 'active', $4, $5, $4, '{}', 0, 1, $6, $6);`,
        [
          `comp-${randomUUID().slice(0, 12)}`,
          id,
          `CMP-${randomUUID().slice(0, 6).toUpperCase()}`,
          JSON.stringify(dims),
          params.materialId || null,
          now,
        ]
      );
    }

    if (idempotencyKey) {
      await client.query(
        `INSERT INTO idempotency_keys (id, scope, idempotency_key, request_hash, response_status, response_json, created_at, expires_at)
         VALUES ($1, $2, $3, $4, 201, $5, $6, $7)
         ON CONFLICT (scope, idempotency_key) DO NOTHING;`,
        [
          `idem-${randomUUID()}`,
          idemScope,
          idempotencyKey,
          createHash('sha256').update(JSON.stringify(data)).digest('hex'),
          JSON.stringify({ projectId: id }),
          now,
          new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        ]
      );
    }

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
  if (updates.expectedVersion !== undefined && Number(updates.expectedVersion) !== existing.optimisticVersion) {
    throw new PgVersionConflictError(existing.optimisticVersion);
  }
  const now = new Date().toISOString();
  const nextParams = updates.parameters ? { ...existing.parameters, ...updates.parameters } : existing.parameters;

  await pgExecute(
    `UPDATE projects
     SET name = $1, description = $2, type = $3, status = $4, progress = $5,
         parameters = $6, tags = $7, lastModified = $8,
         current_version = COALESCE($10, current_version),
         requirements = $11,
         optimistic_version = optimistic_version + 1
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
      updates.currentVersion ?? null,
      JSON.stringify(normalizeProjectRequirements(updates.requirements ?? (existing as any).requirements)),
    ]
  );

  if (updates.parameters) {
    await pgExecute('UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = $1 AND is_outdated = 0;', [id]);
  }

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

export function mapPgVersionRow(r: any) {
  const snapshot = parseJsonSafe<any>(r.snapshot_json, {});
  const parameters = parseJsonSafe<Record<string, any>>(r.parameters, snapshot?.parameters || snapshot || {});
  return {
    id: r.id,
    projectId: r.projectid ?? r.projectId,
    version: r.version,
    label: r.label,
    notes: r.notes || '',
    createdAt: r.createdat ?? r.createdAt,
    author: r.author || 'Current User',
    schemaVersion: Number(r.schemaversion ?? r.schemaVersion ?? 1),
    parameters,
    materialId: r.material_id || parameters?.materialId || null,
    materialName: r.material_name || staticMaterialName(r.material_id || parameters?.materialId),
    factorOfSafety: r.factor_of_safety === null || r.factor_of_safety === undefined ? 0 : Number(r.factor_of_safety),
    status: r.status || 'warning',
    calculationSummary: r.calculation_summary || undefined,
    calculationEngineVersion: r.calculation_engine_version || '0.1.0',
    drawingStatus: 'DRAFT',
    snapshot,
  };
}

export async function getProjectVersionsPg(projectId: string) {
  const rows = await pgQuery('SELECT * FROM design_versions WHERE projectId = $1 ORDER BY createdAt DESC;', [projectId]);
  return rows.map(mapPgVersionRow);
}

export async function getVersionByIdPg(projectId: string, versionId: string) {
  const row = await pgQueryOne('SELECT * FROM design_versions WHERE projectId = $1 AND id = $2 LIMIT 1;', [projectId, versionId]);
  return row ? mapPgVersionRow(row) : null;
}

export async function createDesignVersionPg(projectId: string, input: any, author?: string) {
  const project = await getProjectByIdPg(projectId);
  if (!project) throw new Error('Project not found');
  const now = new Date().toISOString();
  const id = input.id || `ver-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  let version = input.version;
  if (!version) {
    const rows = await pgQuery('SELECT version FROM design_versions WHERE projectId = $1;', [projectId]);
    let maxMinor = -1;
    for (const r of rows) {
      const m = /^v?1\.(\d+)$/i.exec(String(r.version || '').trim());
      if (m) maxMinor = Math.max(maxMinor, Number(m[1]));
    }
    version = maxMinor >= 0 ? `v1.${maxMinor + 1}` : 'v1.0';
  }
  const parameters = input.parameters || project.parameters || {};
  const materialId = input.materialId || parameters.materialId || null;
  const hasFos = typeof input.factorOfSafety === 'number';
  await pgExecute(
    `INSERT INTO design_versions (
       id, projectId, version, label, notes, createdAt, author, schemaVersion,
       snapshot_json, parameters, material_id, material_name, factor_of_safety,
       status, calculation_summary, calculation_engine_version
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $8, $9, $10, $11, $12, $13, $14);`,
    [
      id,
      projectId,
      version,
      input.label,
      input.notes || '',
      now,
      author || input.author || 'Current User',
      JSON.stringify(parameters),
      materialId,
      input.materialName || staticMaterialName(materialId),
      hasFos ? input.factorOfSafety : null,
      input.status || (hasFos ? 'pass' : 'warning'),
      input.calculationSummary || (hasFos ? null : 'Snapshot recorded without a linked analysis result.'),
      input.calculationEngineVersion || '0.1.0',
    ]
  );
  await pgExecute('UPDATE projects SET current_version = $1, lastModified = $2 WHERE id = $3;', [version, now, projectId]);
  return getVersionByIdPg(projectId, id);
}

export async function restoreDesignVersionPg(projectId: string, versionId: string) {
  const version = await getVersionByIdPg(projectId, versionId);
  if (!version) throw new Error('Version not found');
  const now = new Date().toISOString();
  await pgExecute(
    'UPDATE projects SET parameters = $1, current_version = $2, lastModified = $3, optimistic_version = optimistic_version + 1 WHERE id = $4 AND deleted_at IS NULL;',
    [JSON.stringify(version.parameters || {}), version.version, now, projectId]
  );
  await pgExecute('UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = $1 AND is_outdated = 0;', [projectId]);
  const project = await getProjectByIdPg(projectId);
  return { project, restoredVersion: version };
}

export async function deleteDesignVersionPg(projectId: string, versionId: string) {
  const affected = await pgExecute('DELETE FROM design_versions WHERE projectId = $1 AND id = $2;', [projectId, versionId]);
  return affected > 0;
}

export function mapPgComponentRow(r: any) {
  return {
    id: r.id,
    projectId: r.project_id,
    parentComponentId: r.parent_component_id || null,
    componentType: r.component_type,
    componentName: r.component_name,
    componentCode: r.component_code || null,
    description: r.description || '',
    activeRevision: r.active_revision || 'Rev A',
    status: r.status || 'active',
    geometryData: parseJsonSafe(r.geometry_data, {}),
    materialId: r.material_id || null,
    dimensions: parseJsonSafe(r.dimensions, {}),
    configuration: parseJsonSafe(r.configuration, {}),
    sortOrder: Number(r.sort_order) || 0,
    isVisible: Boolean(r.is_visible),
    deletedAt: r.deleted_at || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function getProjectComponentsPg(projectId: string) {
  const rows = await pgQuery(
    'SELECT * FROM project_components WHERE project_id = $1 AND deleted_at IS NULL ORDER BY sort_order ASC;',
    [projectId]
  );
  return rows.map(mapPgComponentRow);
}

export async function getComponentByIdPg(projectId: string, componentId: string) {
  const row = await pgQueryOne(
    'SELECT * FROM project_components WHERE project_id = $1 AND id = $2 AND deleted_at IS NULL LIMIT 1;',
    [projectId, componentId]
  );
  return row ? mapPgComponentRow(row) : null;
}

export async function createComponentPg(projectId: string, data: any, _userId?: string) {
  const project = await getProjectByIdPg(projectId);
  if (!project) throw new Error('Project not found');
  const now = new Date().toISOString();
  const id = `comp-${randomUUID().slice(0, 12)}`;
  const countRow = await pgQueryOne<{ c: string }>('SELECT COUNT(*)::text AS c FROM project_components WHERE project_id = $1;', [projectId]);
  const dimensions = data.dimensions || data.geometryData || {};
  await pgExecute(
    `INSERT INTO project_components (
       id, project_id, parent_component_id, component_type, component_name,
       component_code, description, active_revision, status,
       geometry_data, material_id, dimensions, configuration, sort_order, is_visible,
       created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', $9, $10, $11, $12, $13, $14, $15, $15);`,
    [
      id,
      projectId,
      data.parentComponentId || null,
      data.componentType,
      data.componentName,
      data.componentCode || `CMP-${randomUUID().slice(0, 6).toUpperCase()}`,
      data.description || '',
      data.activeRevision || 'Rev A',
      JSON.stringify(data.geometryData || dimensions),
      data.materialId ?? (project.parameters as any)?.materialId ?? null,
      JSON.stringify(dimensions),
      JSON.stringify(data.configuration || {}),
      Number(countRow?.c || 0),
      data.isVisible === false ? 0 : 1,
      now,
    ]
  );
  return getComponentByIdPg(projectId, id);
}

export async function updateComponentPg(projectId: string, componentId: string, data: any, _userId?: string) {
  const existing = await getComponentByIdPg(projectId, componentId);
  if (!existing) throw new Error('Component not found in this project');
  const now = new Date().toISOString();
  await pgExecute(
    `UPDATE project_components SET
       parent_component_id = $1, component_type = $2, component_name = $3,
       component_code = $4, description = $5, active_revision = $6,
       geometry_data = $7, material_id = $8, dimensions = $9, configuration = $10,
       is_visible = $11, updated_at = $12
     WHERE project_id = $13 AND id = $14 AND deleted_at IS NULL;`,
    [
      data.parentComponentId ?? existing.parentComponentId,
      data.componentType ?? existing.componentType,
      data.componentName ?? existing.componentName,
      data.componentCode ?? existing.componentCode,
      data.description ?? existing.description,
      data.activeRevision ?? existing.activeRevision,
      JSON.stringify(data.geometryData ?? existing.geometryData),
      data.materialId !== undefined ? data.materialId : existing.materialId,
      JSON.stringify(data.dimensions ?? existing.dimensions),
      JSON.stringify(data.configuration ?? existing.configuration),
      data.isVisible === undefined ? (existing.isVisible ? 1 : 0) : data.isVisible ? 1 : 0,
      now,
      projectId,
      componentId,
    ]
  );
  return getComponentByIdPg(projectId, componentId);
}

export async function deleteComponentPg(projectId: string, componentId: string, _userId?: string) {
  const existing = await getComponentByIdPg(projectId, componentId);
  if (!existing) throw new Error('Component not found in this project');
  const now = new Date().toISOString();
  await pgExecute('UPDATE project_components SET deleted_at = $1, updated_at = $1 WHERE project_id = $2 AND id = $3;', [
    now,
    projectId,
    componentId,
  ]);
}

function mapPgRevisionRow(r: any) {
  return {
    id: r.id,
    projectId: r.project_id,
    componentId: r.component_id,
    revisionCode: r.revision_code,
    revisionStatus: r.revision_status,
    parameters: parseJsonSafe(r.parameters_json, {}),
    geometryData: parseJsonSafe(r.geometry_data_json, {}),
    materialId: r.material_id || null,
    notes: r.notes || '',
    createdBy: r.created_by || 'user-default-owner',
    createdAt: r.created_at,
  };
}

export async function listComponentRevisionsPg(projectId: string, componentId: string) {
  const rows = await pgQuery(
    'SELECT * FROM component_revisions WHERE project_id = $1 AND component_id = $2 ORDER BY created_at DESC;',
    [projectId, componentId]
  );
  return rows.map(mapPgRevisionRow);
}

export async function createComponentRevisionPg(projectId: string, componentId: string, input: any) {
  const comp = await getComponentByIdPg(projectId, componentId);
  if (!comp) throw new Error('Component not found in this project');
  const existing = await listComponentRevisionsPg(projectId, componentId);
  let revisionCode = typeof input.revisionCode === 'string' ? input.revisionCode.trim() : '';
  if (!revisionCode) {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let idx = existing.length;
    while (true) {
      const candidate = idx < letters.length ? `Rev ${letters[idx]}` : `Rev R${idx + 1}`;
      if (!existing.some((r) => r.revisionCode.toUpperCase() === candidate.toUpperCase())) {
        revisionCode = candidate;
        break;
      }
      idx++;
    }
  }
  const id = `crev-${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  await pgExecute(
    `INSERT INTO component_revisions (
       id, project_id, component_id, revision_code, revision_status,
       parameters_json, geometry_data_json, material_id, notes, created_by, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11);`,
    [
      id,
      projectId,
      componentId,
      revisionCode,
      input.revisionStatus || 'DRAFT',
      JSON.stringify(input.parameters || comp.dimensions || {}),
      JSON.stringify(input.geometryData || comp.geometryData || {}),
      input.materialId !== undefined ? input.materialId : comp.materialId,
      input.notes || '',
      input.createdBy || 'user-default-owner',
      now,
    ]
  );
  const rows = await listComponentRevisionsPg(projectId, componentId);
  return rows.find((r) => r.id === id) || rows[0];
}

export async function setActiveComponentRevisionPg(projectId: string, componentId: string, revisionCode: string, _userId?: string) {
  const revisions = await listComponentRevisionsPg(projectId, componentId);
  const rev = revisions.find((r) => r.revisionCode.toUpperCase() === revisionCode.toUpperCase());
  if (!rev) throw new Error('Component revision not found');
  const now = new Date().toISOString();
  await pgExecute(
    'UPDATE project_components SET active_revision = $1, dimensions = $2, geometry_data = $3, material_id = $4, updated_at = $5 WHERE project_id = $6 AND id = $7;',
    [rev.revisionCode, JSON.stringify(rev.parameters || {}), JSON.stringify(rev.geometryData || {}), rev.materialId, now, projectId, componentId]
  );
  return getComponentByIdPg(projectId, componentId);
}

export async function getComponentDetailsPg(projectId: string, componentId: string) {
  const component = await getComponentByIdPg(projectId, componentId);
  if (!component) return null;
  const revisions = await listComponentRevisionsPg(projectId, componentId);
  const fileRows = await pgQuery(
    'SELECT * FROM files WHERE project_id = $1 AND component_id = $2 AND deleted_at IS NULL ORDER BY created_at DESC;',
    [projectId, componentId]
  );
  const runRows = await pgQuery(
    'SELECT id, analysis_type, component_revision, status, overall_summary, calculation_engine_version, started_at, completed_at FROM analysis_runs WHERE project_id = $1 AND component_id = $2 ORDER BY started_at DESC;',
    [projectId, componentId]
  );
  return {
    component,
    revisions,
    files: fileRows.map((f: any) => ({
      id: f.id,
      originalFilename: f.original_filename,
      fileType: f.file_type,
      formatCode: null,
      fileSize: Number(f.file_size) || 0,
      checksum: f.checksum,
      componentRevision: f.component_revision || null,
      processingStatus: 'stored',
      createdAt: f.created_at,
    })),
    analysisRuns: runRows.map((a: any) => ({
      id: a.id,
      analysisType: a.analysis_type,
      componentRevision: a.component_revision || null,
      status: a.status,
      overallSummary: a.overall_summary || null,
      calculationEngineVersion: a.calculation_engine_version,
      startedAt: a.started_at,
      completedAt: a.completed_at || null,
    })),
  };
}

export function mapPgAnalysisRow(r: any) {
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
  };
}

export async function getProjectAnalysesPg(projectId: string) {
  const rows = await pgQuery('SELECT * FROM analysis_runs WHERE project_id = $1 ORDER BY started_at DESC;', [projectId]);
  return rows.map(mapPgAnalysisRow);
}

export function mapPgCadModelRow(r: any) {
  const validationReport = parseJsonSafe<Record<string, any>>(r.validation_report, {});
  return {
    id: r.id,
    projectId: r.project_id,
    componentId: r.component_id || null,
    analysisRunId: r.analysis_run_id || '',
    projectVersionId: r.project_version_id || null,
    revisionCode: r.revision_code || 'CAD-REV-1',
    modelFormat: 'STEP' as const,
    geometryType: 'solid_shaft' as const,
    geometrySpec: parseJsonSafe(r.geometry_spec, { geometryType: 'solid_shaft', unit: 'mm', sections: [], sourceAnalysisRunId: r.analysis_run_id || '' }),
    fileId: r.file_id || '',
    tessellationFileId: r.tessellation_file_id || '',
    checksum: r.checksum || '',
    stlFileId: r.stl_file_id || validationReport.stlFileId || null,
    stlChecksum: r.stl_checksum || validationReport.stlChecksum || null,
    validationStatus: r.validation_status || 'PENDING',
    validationReport,
    kernelVersion: r.kernel_version || 'OCP',
    volumeMm3: Number(r.volume_mm3) || 0,
    boundingBox: parseJsonSafe(r.bounding_box, {}),
    status: r.status || 'ACTIVE',
    createdBy: r.created_by || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    stepDownloadUrl: `/api/projects/${r.project_id}/cad-models/${r.id}/step`,
    stlDownloadUrl: r.stl_file_id || validationReport.stlFileId ? `/api/projects/${r.project_id}/cad-models/${r.id}/stl` : null,
    jobStatus: r.job_status || 'SUCCEEDED',
    jobError: r.job_error || null,
    jobSequence: Number(r.job_sequence) || 0,
    changedParameters: parseJsonSafe(r.changed_parameters, null),
    sourceCalculationVersion: r.source_calculation_version || null,
    archivedAt: r.archived_at || null,
  };
}

export async function getProjectCadModelsPg(projectId: string) {
  const rows = await pgQuery('SELECT * FROM cad_models WHERE project_id = $1 ORDER BY created_at DESC;', [projectId]);
  return rows.map(mapPgCadModelRow);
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
    downloadUrl: `/api/projects/${r.project_id}/reports/${r.id}/download`,
  }));
}

export async function duplicateProjectPg(id: string, newName: string | undefined, user?: { id?: string; workspaceIds?: string[]; name?: string }) {
  const source = await getProjectByIdPg(id, true);
  if (!source) throw new Error('Project not found');
  const copy = await createProjectPg(
    {
      name: newName || `${source.name} (Copy)`,
      description: source.description,
      type: source.type,
      status: source.status,
      progress: 0,
      parameters: source.parameters,
      requirements: (source as any).requirements,
      tags: source.tags,
      workspaceId: source.workspaceId,
      engineeringCategory: source.engineeringCategory,
    },
    user
  );
  if (!copy) throw new Error('Project duplication failed');
  const components = await getProjectComponentsPg(id);
  for (const c of components) {
    await createComponentPg(copy.id, {
      parentComponentId: null,
      componentType: c.componentType,
      componentName: c.componentName,
      componentCode: c.componentCode,
      description: c.description,
      activeRevision: c.activeRevision,
      materialId: c.materialId,
      dimensions: c.dimensions,
      geometryData: c.geometryData,
      configuration: c.configuration,
      isVisible: c.isVisible,
    }, user?.id);
  }
  return getProjectByIdPg(copy.id);
}

export async function archiveProjectPg(id: string, archived: boolean) {
  const now = new Date().toISOString();
  await pgExecute('UPDATE projects SET status = $1, lastModified = $2, optimistic_version = optimistic_version + 1 WHERE id = $3 AND deleted_at IS NULL;', [
    archived ? 'Archived' : 'Active',
    now,
    id,
  ]);
  return getProjectByIdPg(id);
}

export async function getPermanentDeleteImpactPg(id: string) {
  const proj = await getProjectByIdPg(id, true);
  if (!proj) throw new Error('Project not found');
  const count = async (sql: string) => Number((await pgQueryOne<{ c: string }>(sql, [id]))?.c || 0);
  return {
    projectId: id,
    projectName: proj.name,
    counts: {
      versions: await count('SELECT COUNT(*)::text AS c FROM design_versions WHERE projectId = $1;'),
      components: await count('SELECT COUNT(*)::text AS c FROM project_components WHERE project_id = $1;'),
      analyses: await count('SELECT COUNT(*)::text AS c FROM analysis_runs WHERE project_id = $1;'),
      reports: await count('SELECT COUNT(*)::text AS c FROM reports WHERE project_id = $1;'),
      files: await count('SELECT COUNT(*)::text AS c FROM files WHERE project_id = $1;'),
      conversations: await count('SELECT COUNT(*)::text AS c FROM conversations WHERE projectId = $1;'),
    },
    sharedResourcesAffected: false,
  };
}

export async function deleteProjectPg(id: string) {
  await pgWithTransaction(async (client) => {
    await client.query('DELETE FROM audit_logs WHERE project_id = $1;', [id]);
    await client.query('DELETE FROM projects WHERE id = $1;', [id]);
  });
}

// Legacy DEFAULT_PG_MATERIALS seed removed in Phase 6: canonical sourced
// materials are seeded by the pgClient v8 migration (materialSeedData.ts).
// The old mat-* rows were marked 'verified' without sources and are
// downgraded to 'unverified' by that migration.
export async function ensurePgMaterialsSeeded(): Promise<void> {
  // No-op: seeding is owned by the versioned pgClient v8 migration.
}

export function mapMaterialRowPg(r: any): any {
  const props = parseJsonSafe<Record<string, any>>(r.properties_json, {});
  const eRaw = r.elastic_modulus != null ? Number(r.elastic_modulus) : null;
  return {
    ...props,
    id: r.id,
    name: r.name,
    category: r.category,
    family: r.family ?? props.family ?? r.category,
    grade: r.grade ?? props.grade ?? null,
    designation: r.designation ?? props.designation ?? '',
    standardDesignation: r.standard_designation ?? props.standardDesignation ?? null,
    specification: r.specification ?? props.specification ?? '',
    condition: props.condition ?? r.heat_treatment_conditions ?? null,
    heatTreatmentConditions: r.heat_treatment_conditions ?? props.heatTreatmentConditions ?? null,
    productForm: r.product_form ?? props.productForm ?? null,
    temper: r.temper ?? props.temper ?? null,
    yieldStrength: r.yield_strength != null ? Number(r.yield_strength) : props.yieldStrength ?? null,
    tensileStrength: r.tensile_strength != null ? Number(r.tensile_strength) : props.tensileStrength ?? null,
    // PG legacy rows stored MPa; canonical catalog unit is GPa.
    elasticModulus: eRaw === null ? props.elasticModulus ?? null : eRaw > 1000 ? eRaw / 1000 : eRaw,
    density: r.density != null ? Number(r.density) : props.density ?? null,
    poissonsRatio: r.poissons_ratio != null ? Number(r.poissons_ratio) : props.poissonsRatio ?? null,
    shearModulus: props.shearModulus ?? null,
    hardnessHB: r.hardness_hb != null ? Number(r.hardness_hb) : props.hardnessHB ?? null,
    maxOperatingTempC: r.max_operating_temp_c != null ? Number(r.max_operating_temp_c) : props.maxOperatingTempC ?? null,
    isoMaterialGroup: r.iso_material_group ?? props.isoMaterialGroup ?? null,
    propertyVersion: Number(r.property_version ?? 1),
    resourceOrigin: r.resource_origin,
    verificationStatus: r.verification_status || 'unverified',
    sourceType: r.source_type,
    sourceId: r.source_id || null,
    sourceCitation: props.sourceCitation ?? null,
    isArchived: Boolean(r.is_archived),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function listMaterialsPg(filters: {
  category?: string; family?: string; isoGroup?: string; search?: string;
  hasProperty?: string; passEligibleOnly?: boolean;
} = {}) {
  await ensurePgMaterialsSeeded();
  const rows = await pgQuery('SELECT * FROM materials_catalog WHERE is_archived = 0 ORDER BY name ASC;');
  const mapped: any[] = [];
  for (const r of rows) {
    if (filters.category && filters.category !== 'All' && r.category !== filters.category) continue;
    if (filters.family && filters.family !== 'All' && (r.family ?? r.category) !== filters.family) continue;
    if (filters.isoGroup && filters.isoGroup !== 'All' && r.iso_material_group !== filters.isoGroup) continue;
    if (filters.search && filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      const hay = `${r.name} ${r.designation || ''} ${r.grade || ''} ${r.standard_designation || ''} ${r.specification || ''} ${r.category}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    const m = mapMaterialRowPg(r);
    m.completeness = computeCompleteness(await getMaterialPropertiesPg(r.id));
    if (filters.hasProperty && !m.completeness.availableProperties.includes(filters.hasProperty)) continue;
    if (filters.passEligibleOnly && !m.completeness.yieldPassEligible) continue;
    mapped.push(m);
  }
  return mapped;
}

export async function getMaterialPg(materialId: string): Promise<any | null> {
  const row = await pgQueryOne('SELECT * FROM materials_catalog WHERE id = $1 LIMIT 1;', [materialId]);
  if (!row || row.is_archived) return null;
  const m = mapMaterialRowPg(row);
  const properties = await getMaterialPropertiesPg(materialId);
  m.properties = properties;
  m.completeness = computeCompleteness(properties);
  m.prices = await getMaterialPricesPg(materialId);
  if (row.source_id) {
    const src = await pgQueryOne('SELECT * FROM resource_sources WHERE id = $1 LIMIT 1;', [row.source_id]);
    m.source = src ? mapSourceRow(src) : null;
  }
  return m;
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
  const mappedMat = mapMaterialRowPg(mat);
  const properties = await getMaterialPropertiesPg(materialId);
  const completeness = computeCompleteness(properties);
  if (
    mappedMat.yieldStrength === null || !(Number(mappedMat.yieldStrength) > 0) ||
    mappedMat.elasticModulus === null || !(Number(mappedMat.elasticModulus) > 0)
  ) {
    throw new Error(
      `Material "${mat.name}" cannot be assigned for yield-based shaft design: ${completeness.shaftBlockers.join('; ') || 'yield strength and elastic modulus are required'}.`
    );
  }
  const now = new Date().toISOString();
  const selId = `pms-${randomUUID()}`;
  const snapshot = {
    ...buildMaterialSnapshot(mappedMat, properties),
    isoMaterialGroup: mat.iso_material_group ?? null,
    capturedAt: now,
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
    const previousMaterialId = params.materialId;
    params.materialId = mat.id;
    params.material = mat.name;
    if (previousMaterialId !== mat.id) {
      await client.query('UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = $1 AND is_outdated = 0;', [projectId]);
    }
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
