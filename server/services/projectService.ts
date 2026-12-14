import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { db as defaultDb, getDb, isInTransaction, runInTransaction } from '../db/client.js';
import { documentService } from './documentService.ts';
import { fileStorageService } from './fileStorageService.js';
import { componentService } from './componentService.js';
import { analysisService } from './analysisService.js';
import { recordAuditEvent } from './auditService.js';
import { getIdempotencyRecord, recordIdempotencyResult } from './idempotencyService.js';

export class ProjectConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectConflictError';
  }
}

export interface ProjectRequirementSpecification {
  name: string;
  value: string;
  unit?: string;
}

export interface ProjectRequirements {
  summary: string;
  specifications: ProjectRequirementSpecification[];
  constraints: string[];
}

export const EMPTY_PROJECT_REQUIREMENTS: ProjectRequirements = {
  summary: '',
  specifications: [],
  constraints: [],
};

/** Normalizes untrusted requirements input into the persisted shape. */
export function normalizeProjectRequirements(raw: unknown): ProjectRequirements {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_PROJECT_REQUIREMENTS };
  const r = raw as Record<string, any>;
  const specifications = Array.isArray(r.specifications)
    ? r.specifications
        .filter((s: any) => s && typeof s.name === 'string' && s.name.trim() && typeof s.value === 'string')
        .slice(0, 50)
        .map((s: any) => ({
          name: String(s.name).trim().slice(0, 200),
          value: String(s.value).slice(0, 200),
          ...(typeof s.unit === 'string' && s.unit.trim() ? { unit: s.unit.trim().slice(0, 20) } : {}),
        }))
    : [];
  const constraints = Array.isArray(r.constraints)
    ? r.constraints.filter((c: any) => typeof c === 'string' && c.trim()).slice(0, 20).map((c: string) => c.trim().slice(0, 300))
    : [];
  return {
    summary: typeof r.summary === 'string' ? r.summary.slice(0, 2000) : '',
    specifications,
    constraints,
  };
}

export interface ProjectQueryOptions {
  search?: string;
  category?: string;
  status?: string;
  ownerId?: string;
  materialId?: string;
  componentType?: string;
  sortBy?: 'lastModified' | 'created' | 'name' | 'status' | 'progress';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  includeDeleted?: boolean;
  workspaceIds?: string[];
  userId?: string;
}

function getDeletedRetentionDays(): number {
  try {
    const row = getDb()
      .prepare("SELECT value_json FROM application_settings WHERE key = 'deleted_retention_days';")
      .get() as { value_json: string } | undefined;
    if (row?.value_json) {
      const n = Number(JSON.parse(row.value_json));
      if (Number.isFinite(n) && n > 0) return n;
    }
  } catch {}
  return 30;
}

export function getAllProjects(options: { includeDeleted?: boolean; workspaceIds?: string[]; userId?: string } = {}) {
  const database = getDb();
  let sql = 'SELECT * FROM projects WHERE 1=1';
  const params: any[] = [];
  if (!options.includeDeleted) {
    sql += ' AND deleted_at IS NULL';
  }
  sql += ' ORDER BY lastModified DESC';

  const rows = database.prepare(sql).all(...params) as any[];
  const filtered = options.workspaceIds && options.workspaceIds.length > 0
    ? rows.filter((r) => options.workspaceIds!.includes(r.workspace_id || 'ws-default') || r.owner_id === options.userId)
    : rows;

  return filtered.map((r) => mapProjectWithMeta(r, database));
}

export function queryProjects(opts: ProjectQueryOptions = {}) {
  const database = getDb();
  let all = getAllProjects({
    includeDeleted: opts.includeDeleted,
    workspaceIds: opts.workspaceIds,
    userId: opts.userId,
  });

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
  if (opts.componentType && opts.componentType !== 'All') {
    const compIds = new Set(
      (database
        .prepare('SELECT DISTINCT project_id FROM project_components WHERE LOWER(component_type) = LOWER(?);')
        .all(opts.componentType) as { project_id: string }[]).map((r) => r.project_id)
    );
    all = all.filter((p) => compIds.has(p.id));
  }

  const sortBy = opts.sortBy || 'lastModified';
  const dir = opts.sortDir === 'asc' ? 1 : -1;
  all.sort((a: any, b: any) => {
    if (sortBy === 'progress') return ((Number(a.progress) || 0) - (Number(b.progress) || 0)) * dir;
    const av = String(a[sortBy] || '');
    const bv = String(b[sortBy] || '');
    return av.localeCompare(bv) * dir;
  });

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

export function getProjectDashboardStats(options: { workspaceIds?: string[]; userId?: string } = {}) {
  const projects = getAllProjects({ includeDeleted: true, workspaceIds: options.workspaceIds, userId: options.userId });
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
  };
}

export function getProjectById(id: string, includeDeleted = false, database: DatabaseSync = getDb()) {
  const sql = includeDeleted
    ? 'SELECT * FROM projects WHERE id = ?'
    : 'SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL';
  const row = database.prepare(sql).get(id) as any;
  if (!row) return null;
  return mapProjectWithMeta(row, database);
}

export function findSimilarProjectsByName(
  name: string,
  options: { workspaceIds?: string[]; userId?: string } = {},
  database: DatabaseSync = getDb()
) {
  const needle = (name || '').trim().toLowerCase();
  if (!needle) return [];
  const all = getAllProjects({ includeDeleted: false, workspaceIds: options.workspaceIds, userId: options.userId });
  return all.filter((p) => {
    const pName = String(p.name || '').trim().toLowerCase();
    return pName === needle || pName.includes(needle) || needle.includes(pName);
  });
}

export function createProject(project: any, database: DatabaseSync = getDb()) {
  const workspaceId = project.workspaceId || project.workspace_id || 'ws-default';
  const ownerId = project.ownerId || project.owner_id || 'user-default-owner';
  const idempotencyKey = typeof project.idempotencyKey === 'string' ? project.idempotencyKey.trim() : '';

  if (idempotencyKey) {
    const existing = getIdempotencyRecord('create_project', workspaceId, idempotencyKey, database);
    if (existing?.entityId) {
      const existingProj = getProjectById(existing.entityId, false, database);
      if (existingProj) return existingProj;
    }
  }

  const id = project.id || `proj-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const now = new Date().toISOString();
  const category = project.engineeringCategory || project.engineering_category || project.type || 'Shaft Design';
  const projectCode =
    project.projectCode ||
    project.project_code ||
    `MC-${id.replace(/^proj-/, '').slice(0, 8).toUpperCase()}`;
  const currentVersion = project.currentVersion || 'v1.0';
  const lastModified = project.lastModified || now;
  const created = project.created || now;
  // A basic project needs no engineering parameters. Nothing is invented:
  // parameters stay empty until the engineer provides them.
  const params = project.parameters || {};
  const requirements = normalizeProjectRequirements(project.requirements);
  const tags = project.tags || [];

  let storageCreated = false;
  try {
    runInTransaction(database, () => {
      database
        .prepare(`
          INSERT INTO projects (
            id, name, description, type, status, progress, lastModified, created, parameters, tags,
            workspace_id, owner_id, project_code, engineering_category, current_version, last_opened_at, deleted_at, optimistic_version, requirements
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?);
        `)
        .run(
          id,
          project.name || 'Untitled Project',
          project.description || '',
          project.type || category,
          project.status || 'Draft',
          project.progress ?? 0,
          lastModified,
          created,
          JSON.stringify(params),
          JSON.stringify(tags),
          workspaceId,
          ownerId,
          projectCode,
          category,
          currentVersion,
          now,
          JSON.stringify(requirements)
        );

      // Initialize component hierarchy & normalized inputs
      componentService.initializeDefaultHierarchy(id, params, category, database);
      componentService.syncParametersToNormalizedInputs(id, params, 'initial_creation', database);

      // Create initial v1.0 snapshot if requested or non-minimal
      database
        .prepare(`
          INSERT OR IGNORE INTO design_versions (
            id, projectId, version, label, notes, createdAt, author, schemaVersion,
            parameters, materialId, materialName, factorOfSafety, status, calculationSummary, calculationEngineVersion
          ) VALUES (?, ?, ?, 'Initial Design', 'Baseline configuration created on project initialization', ?, ?, 1, ?, ?, ?, ?, 'warning', 'Initial snapshot recorded at project creation; no analysis run yet.', '2.4.0');
        `)
        .run(
          `ver-init-${id}`,
          id,
          currentVersion,
          created,
          ownerId,
          JSON.stringify(params),
          params.materialId || '',
          params.materialId ? String(params.materialId) : '',
          0
        );

      recordAuditEvent(
        {
          userId: ownerId,
          projectId: id,
          actionType: 'project_created',
          entityType: 'project',
          entityId: id,
          actionSummary: `Created project "${project.name || 'Untitled Project'}" (${projectCode})`,
          metadata: { category, workspaceId },
        },
        database
      );
    });
  } catch (err) {
    if (storageCreated) {
      try {
        fileStorageService.deleteProjectStorageDirectory(id);
      } catch {}
    }
    throw err;
  }

  try {
    const createdObj = getProjectById(id, false, database)!;
    if (idempotencyKey) {
      try {
        recordIdempotencyResult(
          {
            scope: 'create_project',
            workspaceId,
            userId: ownerId,
            idempotencyKey,
            payload: { name: createdObj.name, type: createdObj.type },
            entityId: createdObj.id,
            response: { projectId: createdObj.id, project: createdObj },
          },
          database
        );
      } catch {}
    }
    if (!isInTransaction(database)) {
      fileStorageService.saveProjectJsonSnapshot(createdObj);
      storageCreated = true;
    }
    return createdObj;
  } catch {
    return getProjectById(id, false, database)!;
  }
}

export function updateProject(id: string, updates: any, userId = 'user-default-owner', database: DatabaseSync = getDb()) {
  const current = getProjectById(id, false, database);
  if (!current) throw new Error('Project not found');

  if (updates.expectedVersion !== undefined && Number(updates.expectedVersion) !== Number(current.optimisticVersion)) {
    throw new ProjectConflictError(
      `Concurrent modification detected: project was updated by another session (expected v${updates.expectedVersion}, actual v${current.optimisticVersion}).`
    );
  }

  const updated = { ...current, ...updates };
  let parametersChanged = false;
  let materialChanged = false;
  if (updates.parameters) {
    if (updates.parameters.materialId && updates.parameters.materialId !== current.parameters?.materialId) {
      materialChanged = true;
    }
    const nextParams = { ...current.parameters, ...updates.parameters };
    if (JSON.stringify(nextParams) !== JSON.stringify(current.parameters || {})) {
      parametersChanged = true;
    }
    updated.parameters = nextParams;
  }

  updated.lastModified = new Date().toISOString();
  const nextOptimistic = (Number(current.optimisticVersion) || 1) + 1;

  runInTransaction(database, () => {
    database
      .prepare(`
        UPDATE projects
        SET name = ?, description = ?, type = ?, status = ?, progress = ?, lastModified = ?, parameters = ?, tags = ?,
            project_code = ?, engineering_category = ?, optimistic_version = ?, requirements = ?
        WHERE id = ? AND deleted_at IS NULL;
      `)
      .run(
        updated.name,
        updated.description,
        updated.type,
        updated.status,
        updated.progress,
        updated.lastModified,
        JSON.stringify(updated.parameters),
        JSON.stringify(updated.tags),
        updated.projectCode || current.projectCode,
        updated.engineeringCategory || current.engineeringCategory,
        nextOptimistic,
        JSON.stringify(normalizeProjectRequirements(updates.requirements ?? current.requirements)),
        id
      );

    if (parametersChanged) {
      componentService.syncParametersToNormalizedInputs(id, updated.parameters, 'workspace', database);
      // Honest Draft projects gain their shaft components only when real
      // dimensions are supplied later; nothing is created before that.
      componentService.ensureShaftHierarchy(id, updated.parameters, database);
      try {
        documentService.markProjectDocumentsStale(id, database);
        analysisService.markProjectAnalysesOutdated(id, database);
      } catch {
        // Non-blocking
      }
      recordAuditEvent(
        {
          userId,
          projectId: id,
          actionType: materialChanged ? 'material_changed' : 'geometry_changed',
          entityType: 'project',
          entityId: id,
          actionSummary: materialChanged
            ? `Updated project material to ${updated.parameters.materialId} and parameters`
            : `Updated project engineering parameters for "${updated.name}"`,
        },
        database
      );
    } else if (updates.name && updates.name !== current.name) {
      recordAuditEvent(
        {
          userId,
          projectId: id,
          actionType: 'project_renamed',
          entityType: 'project',
          entityId: id,
          actionSummary: `Renamed project from "${current.name}" to "${updates.name}"`,
        },
        database
      );
    }
  });

  const fresh = getProjectById(id, false, database)!;
  if (!isInTransaction(database)) {
    try {
      fileStorageService.saveProjectJsonSnapshot(fresh);
    } catch {}
  }
  return fresh;
}

export function markProjectOpened(id: string): any | null {
  const now = new Date().toISOString();
  getDb().prepare('UPDATE projects SET last_opened_at = ? WHERE id = ? AND deleted_at IS NULL;').run(now, id);
  return getProjectById(id);
}

export function duplicateProject(id: string, userId = 'user-default-owner', newName?: string) {
  const source = getProjectById(id);
  if (!source) throw new Error('Source project not found');

  const duplicated = createProject({
    id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: newName?.trim() || `${source.name} (Copy)`,
    description: source.description,
    type: source.type,
    engineeringCategory: source.engineeringCategory,
    status: 'Draft',
    progress: source.progress,
    parameters: { ...source.parameters },
    tags: [...(source.tags || [])],
    workspaceId: source.workspaceId,
    ownerId: userId,
    currentVersion: 'v1.0',
  });

  // Copy source component structure cleanly as independent records
  const srcComponents = componentService.getComponentsByProject(id);
  if (srcComponents.length > 0) {
    const db = getDb();
    const idMap = new Map<string, string>();
    for (const c of srcComponents) {
      idMap.set(c.id, `comp-${randomUUID().slice(0, 10)}`);
    }
    runInTransaction(db, () => {
      db.prepare('DELETE FROM component_revisions WHERE project_id = ?;').run(duplicated.id);
      db.prepare('DELETE FROM project_components WHERE project_id = ?;').run(duplicated.id);
      const now = new Date().toISOString();
      const stmt = db.prepare(`
        INSERT INTO project_components (
          id, project_id, parent_component_id, component_type, component_name,
          geometry_data, material_id, dimensions, configuration, sort_order, is_visible,
          component_code, description, active_revision, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
      `);
      const revStmt = db.prepare(`
        INSERT INTO component_revisions (
          id, project_id, component_id, revision_code, revision_status,
          parameters_json, geometry_data_json, material_id, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?);
      `);
      for (const c of srcComponents) {
        const newCompId = idMap.get(c.id) ?? c.id;
        const activeRev = c.activeRevision || 'Rev A';
        stmt.run(
          newCompId,
          duplicated.id,
          c.parentComponentId ? idMap.get(c.parentComponentId) || null : null,
          c.componentType,
          c.componentName,
          JSON.stringify(c.geometryData),
          c.materialId,
          JSON.stringify(c.dimensions),
          JSON.stringify(c.configuration),
          c.sortOrder,
          c.isVisible ? 1 : 0,
          c.componentCode || null,
          c.description || '',
          activeRev,
          c.status || 'active',
          now,
          now
        );
        revStmt.run(
          `crev-${randomUUID().slice(0, 12)}`,
          duplicated.id,
          newCompId,
          activeRev,
          JSON.stringify(c.dimensions || {}),
          JSON.stringify(c.geometryData || {}),
          c.materialId || null,
          `Cloned from project "${source.name}" (${source.id})`,
          userId,
          now
        );
      }
      recordAuditEvent(
        {
          userId,
          projectId: duplicated.id,
          actionType: 'project_duplicated',
          entityType: 'project',
          entityId: duplicated.id,
          actionSummary: `Duplicated project "${source.name}" (${source.id}) into "${duplicated.name}" (${duplicated.id})`,
        },
        db
      );
    });
  }

  return getProjectById(duplicated.id);
}

export function archiveProject(id: string, userId = 'user-default-owner') {
  const existing = getProjectById(id);
  if (!existing) throw new Error('Project not found');
  const now = new Date().toISOString();
  getDb()
    .prepare("UPDATE projects SET status = 'Archived', lastModified = ?, optimistic_version = optimistic_version + 1 WHERE id = ? AND deleted_at IS NULL;")
    .run(now, id);
  recordAuditEvent({
    userId,
    projectId: id,
    actionType: 'project_archived',
    entityType: 'project',
    entityId: id,
    actionSummary: `Archived project "${existing.name}" (all files and analyses preserved)`,
  });
  return getProjectById(id);
}

export function unarchiveProject(id: string, userId = 'user-default-owner', targetStatus = 'Active') {
  const existing = getProjectById(id);
  if (!existing) throw new Error('Project not found');
  const nextStatus = targetStatus === 'Archived' ? 'Active' : targetStatus;
  const now = new Date().toISOString();
  getDb()
    .prepare('UPDATE projects SET status = ?, lastModified = ?, optimistic_version = optimistic_version + 1 WHERE id = ? AND deleted_at IS NULL;')
    .run(nextStatus, now, id);
  recordAuditEvent({
    userId,
    projectId: id,
    actionType: 'project_unarchived',
    entityType: 'project',
    entityId: id,
    actionSummary: `Restored archived project "${existing.name}" to status "${nextStatus}"`,
  });
  return getProjectById(id);
}

export function softDeleteProject(id: string, userId = 'user-default-owner') {
  const existing = getProjectById(id);
  if (!existing) throw new Error('Project not found');
  const now = new Date().toISOString();
  getDb()
    .prepare('UPDATE projects SET deleted_at = ?, deleted_by = ? WHERE id = ?;')
    .run(now, userId, id);
  recordAuditEvent({
    userId,
    projectId: id,
    actionType: 'project_deleted',
    entityType: 'project',
    entityId: id,
    actionSummary: `Moved project "${existing.name}" to Deleted Items (recoverable)`,
  });
  return getProjectById(id, true);
}

export function restoreDeletedProject(id: string, userId = 'user-default-owner') {
  const existing = getProjectById(id, true);
  if (!existing) throw new Error('Deleted project not found');

  // Verify associated stored files before declaring success
  const files = fileStorageService.listProjectFiles(id, { includeIntegrity: true });
  const brokenFiles = files.filter((f) => f.integrityStatus !== 'ok');

  getDb()
    .prepare('UPDATE projects SET deleted_at = NULL, deleted_by = NULL, lastModified = ? WHERE id = ?;')
    .run(new Date().toISOString(), id);

  recordAuditEvent({
    userId,
    projectId: id,
    actionType: 'project_restored',
    entityType: 'project',
    entityId: id,
    actionSummary: `Restored project "${existing.name}" (${brokenFiles.length} broken files detected)`,
    metadata: { verifiedFiles: files.length - brokenFiles.length, brokenFiles: brokenFiles.map((b) => b.originalFilename) },
  });

  return {
    project: getProjectById(id),
    verifiedFilesCount: files.length - brokenFiles.length,
    brokenFiles: brokenFiles.map((f) => ({ id: f.id, filename: f.originalFilename, status: f.integrityStatus })),
  };
}

export function listDeletedProjects(options: { workspaceIds?: string[]; userId?: string } = {}) {
  const database = getDb();
  const rows = database
    .prepare('SELECT * FROM projects WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC;')
    .all() as any[];

  const retentionDays = getDeletedRetentionDays();
  const filtered = options.workspaceIds && options.workspaceIds.length > 0
    ? rows.filter((r) => options.workspaceIds!.includes(r.workspace_id || 'ws-default') || r.owner_id === options.userId)
    : rows;

  return filtered.map((r) => {
    const deletedMs = new Date(r.deleted_at).getTime();
    const deadlineIso = new Date(deletedMs + retentionDays * 24 * 60 * 60 * 1000).toISOString();
    return {
      ...mapProjectWithMeta(r, database),
      deletedAt: r.deleted_at,
      deletedBy: r.deleted_by || 'user-default-owner',
      recoveryDeadline: deadlineIso,
    };
  });
}

export function getPermanentDeleteImpact(id: string) {
  const db = getDb();
  const proj = getProjectById(id, true);
  if (!proj) throw new Error('Project not found');
  return {
    projectId: id,
    projectName: proj.name,
    counts: {
      versions: (db.prepare('SELECT COUNT(*) as c FROM design_versions WHERE projectId = ?;').get(id) as any).c,
      components: (db.prepare('SELECT COUNT(*) as c FROM project_components WHERE project_id = ?;').get(id) as any).c,
      analyses: (db.prepare('SELECT COUNT(*) as c FROM analysis_runs WHERE project_id = ?;').get(id) as any).c,
      reports: (db.prepare('SELECT COUNT(*) as c FROM reports WHERE project_id = ?;').get(id) as any).c,
      files: (db.prepare('SELECT COUNT(*) as c FROM files WHERE project_id = ?;').get(id) as any).c,
      conversations: (db.prepare('SELECT COUNT(*) as c FROM conversations WHERE projectId = ?;').get(id) as any).c,
    },
    sharedResourcesAffected: false,
  };
}

/**
 * Permanently deletes a project (used by direct CASCADE tests or explicit permanent delete confirmation).
 * Preserves shared materials & standards catalogs untouched.
 */
export function deleteProject(id: string, userId = 'user-default-owner') {
  const db = getDb();
  const existing = getProjectById(id, true);
  if (!existing) return;

  db.prepare('DELETE FROM projects WHERE id = ?;').run(id);
  try {
    fileStorageService.deleteProjectStorageDirectory(id);
  } catch {
    // Non-fatal cleanup
  }
  try {
    recordAuditEvent(
      {
        userId,
        projectId: null,
        actionType: 'project_permanently_deleted',
        entityType: 'project',
        entityId: id,
        actionSummary: `Permanently deleted project "${existing.name}" (${id})`,
      },
      db
    );
  } catch {}
}

export interface ProjectParameters {
  materialId?: string;
  diameter?: number;
  length?: number;
  torque?: number;
  force?: number;
  rpm?: number;
  safetyFactor?: number;
  temperature?: number;
  criterion?: 'Von Mises' | 'Tresca' | string;
  deflectionLimitRatio?: number;
  [key: string]: any;
}

function mapProjectWithMeta(row: any, database = defaultDb) {
  let parameters: ProjectParameters = {};
  let tags: string[] = [];
  try {
    parameters = typeof row.parameters === 'string' ? JSON.parse(row.parameters) : row.parameters;
  } catch {}
  try {
    tags = typeof row.tags === 'string' ? JSON.parse(row.tags) : row.tags || [];
  } catch {}

  let componentCount = 0;
  let reportCount = 0;
  let fileCount = 0;
  let storageBytes = 0;
  let lastAnalysisStatus: string | null = null;
  let lastAnalysisAt: string | null = null;
  let ownerName = 'Fawadullah Imraj';

  try {
    componentCount = (database.prepare('SELECT COUNT(*) as c FROM project_components WHERE project_id = ?;').get(row.id) as any)?.c ?? 0;
    reportCount = (database.prepare('SELECT COUNT(*) as c FROM reports WHERE project_id = ?;').get(row.id) as any)?.c ?? 0;
    const fileAgg = database.prepare('SELECT COUNT(*) as c, COALESCE(SUM(file_size), 0) as s FROM files WHERE project_id = ? AND deleted_at IS NULL;').get(row.id) as any;
    fileCount = fileAgg?.c ?? 0;
    storageBytes = fileAgg?.s ?? 0;
    const latestRun = database
      .prepare('SELECT status, completed_at, started_at FROM analysis_runs WHERE project_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1;')
      .get(row.id) as any;
    if (latestRun) {
      lastAnalysisStatus = latestRun.status;
      lastAnalysisAt = latestRun.completed_at || latestRun.started_at;
    }
    const owner = database.prepare('SELECT name FROM users WHERE id = ?;').get(row.owner_id || 'user-default-owner') as any;
    if (owner?.name) ownerName = owner.name;
  } catch {
    // Graceful fallback during legacy test fixtures
  }

  let requirements: ProjectRequirements = { ...EMPTY_PROJECT_REQUIREMENTS };
  try {
    requirements = normalizeProjectRequirements(
      typeof row.requirements === 'string' ? JSON.parse(row.requirements) : row.requirements
    );
  } catch {}

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    type: row.type,
    status: row.status,
    progress: Number(row.progress) || 0,
    lastModified: row.lastModified,
    created: row.created,
    parameters,
    requirements,
    tags,
    workspaceId: row.workspace_id || 'ws-default',
    ownerId: row.owner_id || 'user-default-owner',
    ownerName,
    projectCode: row.project_code || `MC-${String(row.id).replace(/^proj-/, '').slice(0, 8).toUpperCase()}`,
    engineeringCategory: row.engineering_category || row.type || 'Shaft Design',
    currentVersion: row.current_version || 'v1.0',
    lastOpenedAt: row.last_opened_at || row.lastModified,
    deletedAt: row.deleted_at || null,
    optimisticVersion: Number(row.optimistic_version) || 1,
    componentCount,
    reportCount,
    fileCount,
    storageBytes,
    lastAnalysisStatus,
    lastAnalysisAt,
  };
}

export function ensureDefaultProjectSeeded() {
  return null;
}
