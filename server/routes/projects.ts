import { Router, RequestHandler, raw } from 'express';
import { z } from 'zod';
import {
  getAllProjects,
  queryProjects,
  getProjectById,
  createProject,
  updateProject,
  duplicateProject,
  archiveProject,
  unarchiveProject,
  markProjectOpened,
  softDeleteProject,
  restoreDeletedProject,
  listDeletedProjects,
  getPermanentDeleteImpact,
  deleteProject,
  ensureDefaultProjectSeeded,
  ProjectConflictError,
} from '../services/projectService.js';
import { componentService } from '../services/componentService.js';
import { analysisService, UnsupportedEngineeringError } from '../services/analysisService.js';
import { runShaftDesignForProject, compareShaftDesignRuns } from '../services/shaftDesignService.js';
import { resourceService } from '../services/resourceService.js';
import { ResourceError } from '../services/manufacturingResourceService.js';
import { projectHistoryService } from '../services/projectHistoryService.js';
import {
  getOrCreateMemoryPg,
  recordConstraintPg,
  recordDesignDecisionPg,
  recordEngineeringCorrectionPg,
  recordRequirementPg,
} from '../services/pgMemoryService.js';
import { getConversationsByProjectId, createConversation, getMessagesByConversationId } from '../services/conversationService.js';
import {
  getVersionsByProjectId,
  getVersionById,
  createDesignVersion,
  restoreDesignVersion,
  deleteDesignVersion,
} from '../services/versionService.js';
import { reportService, ReportNotFoundError, ReportInputError } from '../services/reportService.ts';
import { pdfService } from '../services/pdfService.ts';
import { documentService } from '../services/documentService.ts';
import { fileStorageService } from '../services/fileStorageService.js';
import { cadIngestionService } from '../services/cadIngestionService.js';
import { cadGenerationService, CadGenerationError } from '../services/cadGenerationService.js';
import { exportProjectDrawing } from '../services/drawingExportService.js';
import { workflowOrchestrator } from '../services/workflowOrchestrator.ts';
import { projectMemoryService } from '../services/projectMemoryService.js';
import { authorizeProjectAccess, requireRole } from '../middleware/auth.js';
import { EngineeringInputError } from '../../src/engineering/index.ts';
import { isPostgresEnabled } from '../db/pgClient.js';
import {
  archiveProjectPg,
  createComponentPg,
  createComponentRevisionPg,
  createDesignVersionPg,
  createProjectConversationPg,
  createProjectPg,
  deleteComponentPg,
  deleteDesignVersionPg,
  deleteProjectPg,
  duplicateProjectPg,
  getAllProjectsPg,
  getComponentByIdPg,
  getComponentDetailsPg,
  getPermanentDeleteImpactPg,
  getProjectAnalysesPg,
  getProjectByIdPg,
  getProjectCadModelsPg,
  getProjectComponentsPg,
  getProjectConversationsPg,
  getProjectMaterialSelectionPg,
  getProjectReportsPg,
  getProjectVersionsPg,
  getVersionByIdPg,
  listComponentRevisionsPg,
  markProjectOpenedPg,
  PgVersionConflictError,
  queryProjectsPg,
  restoreDesignVersionPg,
  restoreProjectPg,
  selectProjectMaterialPg,
  setActiveComponentRevisionPg,
  softDeleteProjectPg,
  updateComponentPg,
  updateProjectPg,
} from '../services/projectPgService.js';
import {
  archiveCadModelPg,
  deleteCadModelPg,
  executeAndSaveAnalysisPg,
  generateReportPg,
  generateShaftCadModelFromAnalysisPg,
  generateShaftCadModelPg,
  getAnalysisRunByIdPg,
  assignCadMaterialPg, getCadModelPg,
  getCadModelStepFilePg,
  getCadModelStlFilePg,
  getProjectHistoryPg,
  listCadAnalysisSourcesPg,
  listCadModelsPg,
  readReportArtifactPg,
  startShaftCadModelJobFromAnalysisPg,
  startShaftCadModelJobPg,
} from '../services/pgCoreService.js';
import { getPgFileById, listPgFilesByProject, readPgArtifact, StorageNotConfiguredError } from '../services/pgArtifactStorage.js';
import { generateOrthographicSvgForProject, generateDxfForProject, generateProjectDxf } from '../services/drawingExportService.js';
import { computeDrawingLayout } from '../../src/engineering/drawing/drawingGeometry.ts';
import { generateDrawingDimensions } from '../../src/engineering/drawing/dimensionGenerator.ts';

function pgNotAvailable(res: any, feature: string) {
  return res.status(501).json({
    error: `${feature} is not available in Postgres mode yet. This feature still runs on the local SQLite store; it is disabled here rather than silently writing to ephemeral storage.`,
    code: 'NOT_AVAILABLE_IN_PG_MODE',
    feature,
  });
}

function pgStorageError(res: any, err: any, fallback: string) {
  if (err instanceof StorageNotConfiguredError || err?.code === 'STORAGE_NOT_CONFIGURED') {
    return res.status(503).json({ error: err.message, code: 'STORAGE_NOT_CONFIGURED' });
  }
  return res.status(500).json({ error: err?.message || fallback });
}

export const router = Router();

// Validation schemas
const idSchema = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);

const validateProjectIdParam: RequestHandler = (req, res, next) => {
  const idResult = idSchema.safeParse(String(req.params.id));
  if (!idResult.success) {
    res.status(400).json({ error: 'Invalid project ID format' });
    return;
  }
  next();
};

const designParametersSchema = z.object({
  materialId: z.string().max(50).optional(),
  diameter: z.number().positive().max(10000).optional(),
  length: z.number().positive().max(100000).optional(),
  torque: z.number().nonnegative().max(1000000).optional(),
  force: z.number().nonnegative().max(1000000).optional(),
  rpm: z.number().nonnegative().max(100000).optional(),
  safetyFactor: z.number().positive().max(100).optional(),
  temperature: z.number().min(-273).max(2000).optional(),
  criterion: z.enum(['Von Mises', 'Tresca']).optional(),
  deflectionLimitRatio: z.number().positive().max(100000).optional(),
}).strict();

const requirementsSchema = z.object({
  summary: z.string().max(2000).optional(),
  specifications: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        value: z.string().max(200),
        unit: z.string().max(20).optional(),
      })
    )
    .max(50)
    .optional(),
  constraints: z.array(z.string().min(1).max(300)).max(20).optional(),
});

// Phase 2: a basic project needs only a name. The server supplies the id,
// timestamps, Draft status and empty parameters; engineering parameters are
// never required (or invented) at creation time. Legacy full payloads from
// existing clients and tests remain accepted.
const createProjectSchema = z.object({
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1000).optional(),
  type: z.string().max(50).optional(),
  engineeringCategory: z.string().max(80).optional(),
  status: z.string().max(50).optional(),
  progress: z.number().min(0).max(100).optional(),
  lastModified: z.string().datetime().optional(),
  created: z.string().datetime().optional(),
  parameters: designParametersSchema.optional(),
  requirements: requirementsSchema.optional(),
  tags: z.array(z.string().max(50)).max(20).optional(),
  workspaceId: z.string().min(1).max(120).optional(),
  idempotencyKey: z.string().max(200).optional(),
});

const updateProjectSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  type: z.string().max(50).optional(),
  engineeringCategory: z.string().max(80).optional(),
  status: z.string().max(50).optional(),
  progress: z.number().min(0).max(100).optional(),
  currentVersion: z.string().max(50).optional(),
  parameters: z.record(z.string(), z.any()).optional(),
  requirements: requirementsSchema.optional(),
  tags: z.array(z.string().max(50)).max(20).optional(),
  expectedVersion: z.number().int().positive().optional(),
});

// Get all projects scoped to authenticated user's workspaces / ownership
// Supports optional server-side search, filtering & pagination when query params are supplied
router.get('/', async (req, res, next) => {
  try {
    const user = req.authUser!;
    const hasFilters = Boolean(
      req.query.search ||
        req.query.category ||
        req.query.status ||
        req.query.materialId ||
        req.query.componentType ||
        req.query.sortBy ||
        req.query.paginated === 'true'
    );
    if (isPostgresEnabled()) {
      if (!hasFilters) {
        const projects = await getAllProjectsPg({ workspaceIds: user.workspaceIds, userId: user.id });
        return res.json(projects);
      }
      const paged = await queryProjectsPg({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        category: typeof req.query.category === 'string' ? req.query.category : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        materialId: typeof req.query.materialId === 'string' ? req.query.materialId : undefined,
        componentType: typeof req.query.componentType === 'string' ? req.query.componentType : undefined,
        sortBy: (['lastModified', 'created', 'name', 'status', 'progress'].includes(String(req.query.sortBy)) ? req.query.sortBy : 'lastModified') as any,
        sortDir: req.query.sortDir === 'asc' ? 'asc' : 'desc',
        limit: req.query.limit ? Number(req.query.limit) : 100,
        offset: req.query.offset ? Number(req.query.offset) : 0,
        workspaceIds: user.workspaceIds,
        userId: user.id,
      });
      return res.json(req.query.paginated === 'true' ? paged : paged.items);
    }
    if (!hasFilters) {
      const projects = getAllProjects({
        workspaceIds: user.workspaceIds,
        userId: user.id,
      });
      return res.json(projects);
    }
    const paged = queryProjects({
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      materialId: typeof req.query.materialId === 'string' ? req.query.materialId : undefined,
      componentType: typeof req.query.componentType === 'string' ? req.query.componentType : undefined,
      sortBy: (['lastModified', 'created', 'name', 'status', 'progress'].includes(String(req.query.sortBy)) ? req.query.sortBy : 'lastModified') as any,
      sortDir: req.query.sortDir === 'asc' ? 'asc' : 'desc',
      limit: req.query.limit ? Number(req.query.limit) : 100,
      offset: req.query.offset ? Number(req.query.offset) : 0,
      workspaceIds: user.workspaceIds,
      userId: user.id,
    });
    return res.json(req.query.paginated === 'true' ? paged : paged.items);
  } catch (err) {
    next(err);
  }
});

// List soft-deleted recoverable projects scoped to authenticated user
router.get('/deleted', async (req, res, next) => {
  try {
    const user = req.authUser!;
    if (isPostgresEnabled()) {
      const all = await getAllProjectsPg({ includeDeleted: true, workspaceIds: user.workspaceIds, userId: user.id });
      return res.json(all.filter((p: any) => Boolean(p?.deletedAt)));
    }
    const deleted = listDeletedProjects({
      workspaceIds: user.workspaceIds,
      userId: user.id,
    });
    res.json(deleted);
  } catch (err) {
    next(err);
  }
});

// Explicit sample workspace initialization
router.post('/init-sample', requireRole(['owner', 'administrator', 'engineer']), async (req, res, next) => {
  try {
    const user = req.authUser!;
    if (isPostgresEnabled()) {
      const projects = await getAllProjectsPg({ workspaceIds: user.workspaceIds, userId: user.id });
      return res.status(200).json({ seeded: null, count: projects.length, projects });
    }
    const seeded = ensureDefaultProjectSeeded();
    const projects = getAllProjects({
      workspaceIds: user.workspaceIds,
      userId: user.id,
    });
    res.status(200).json({ seeded, count: projects.length, projects });
  } catch (err) {
    next(err);
  }
});

// Get single project
router.get('/:id', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    const project = isPostgresEnabled()
      ? await getProjectByIdPg(String(req.params.id))
      : getProjectById(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });
    res.json(project);
  } catch (err) {
    next(err);
  }
});

// Create project
router.post('/', requireRole(['owner', 'administrator', 'engineer']), async (req, res, next) => {
  const parseResult = createProjectSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: 'Invalid project data', details: parseResult.error.format() });
  }

  const user = req.authUser!;
  const requestedWs = parseResult.data.workspaceId;
  if (requestedWs && !user.workspaceIds.includes(requestedWs) && user.role !== 'owner') {
    return res.status(403).json({ error: 'Access denied to target workspace' });
  }
  const targetWorkspaceId = requestedWs || user.workspaceIds[0] || 'ws-default';

  try {
    if (isPostgresEnabled()) {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : typeof req.body?.idempotencyKey === 'string'
          ? req.body.idempotencyKey
          : undefined;
      const project = await createProjectPg(
        { ...parseResult.data, ownerId: user.id, workspaceId: targetWorkspaceId, idempotencyKey },
        user
      );
      return res.status(201).json(project);
    }
    const idempotencyKey =
      typeof req.headers['x-idempotency-key'] === 'string'
        ? req.headers['x-idempotency-key']
        : typeof req.body?.idempotencyKey === 'string'
        ? req.body.idempotencyKey
        : undefined;
    const project = createProject({
      ...parseResult.data,
      ownerId: user.id,
      workspaceId: targetWorkspaceId,
      idempotencyKey,
    });
    res.status(201).json(project);
  } catch (error: any) {
    if (error?.message) return res.status(400).json({ error: error.message });
    next(error);
  }
});

// Update project
router.patch('/:id', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res, next) => {
  const parseResult = updateProjectSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: 'Invalid update data', details: parseResult.error.format() });
  }

  try {
    if (isPostgresEnabled()) {
      try {
        const project = await updateProjectPg(String(req.params.id), parseResult.data, req.authUser!.id);
        if (!project) return res.status(404).json({ error: 'Project not found' });
        return res.json(project);
      } catch (err: any) {
        if (err instanceof PgVersionConflictError || err?.code === 'VERSION_CONFLICT') {
          const current = await getProjectByIdPg(String(req.params.id));
          return res.status(409).json({
            error: err.message,
            code: 'VERSION_CONFLICT',
            currentVersion: err.currentVersion ?? current?.optimisticVersion ?? null,
            project: current,
          });
        }
        throw err;
      }
    }
    const project = updateProject(String(req.params.id), parseResult.data, req.authUser!.id);
    res.json(project);
  } catch (error: any) {
    if (error instanceof ProjectConflictError) {
      const current = getProjectById(String(req.params.id));
      return res.status(409).json({
        error: error.message,
        code: 'VERSION_CONFLICT',
        currentVersion: current?.optimisticVersion ?? null,
        project: current,
      });
    }
    if (error.message === 'Project not found') {
      return res.status(404).json({ error: error.message });
    }
    if (error?.message) return res.status(400).json({ error: error.message });
    next(error);
  }
});

// Mark project opened (updates last_opened_at timestamp)
router.post('/:id/open', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    const proj = isPostgresEnabled()
      ? await markProjectOpenedPg(String(req.params.id))
      : markProjectOpened(String(req.params.id));
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    res.json(proj);
  } catch (err) {
    next(err);
  }
});

// Duplicate project safely with components, revisions & inputs
router.post('/:id/duplicate', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const newName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : undefined;
  if (isPostgresEnabled()) {
    try {
      const dup = await duplicateProjectPg(String(req.params.id), newName, req.authUser!);
      return res.status(201).json(dup);
    } catch (err: any) {
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to duplicate project' });
    }
  }
  try {
    const cloned = duplicateProject(String(req.params.id), req.authUser!.id, newName);
    res.status(201).json(cloned);
  } catch (error: any) {
    if (error.message?.includes('not found')) {
      return res.status(404).json({ error: error.message });
    }
    res.status(400).json({ error: error.message || 'Failed to duplicate project' });
  }
});

// Archive project (preserves all files, versions, analyses & history)
router.post('/:id/archive', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  if (isPostgresEnabled()) {
    try {
      const archived = await archiveProjectPg(String(req.params.id), true);
      if (!archived) return res.status(404).json({ error: 'Project not found' });
      return res.json(archived);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to archive project' });
    }
  }
  try {
    const archived = archiveProject(String(req.params.id), req.authUser!.id);
    res.json(archived);
  } catch (error: any) {
    if (error.message?.includes('not found')) {
      return res.status(404).json({ error: error.message });
    }
    res.status(400).json({ error: error.message || 'Failed to archive project' });
  }
});

// Unarchive / restore archived project to Active status
router.post('/:id/unarchive', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const targetStatus = typeof req.body?.status === 'string' ? req.body.status : 'Active';
  if (isPostgresEnabled()) {
    try {
      const restored = await archiveProjectPg(String(req.params.id), false);
      if (!restored) return res.status(404).json({ error: 'Project not found' });
      return res.json(restored);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to unarchive project' });
    }
  }
  try {
    const restored = unarchiveProject(String(req.params.id), req.authUser!.id, targetStatus);
    res.json(restored);
  } catch (error: any) {
    if (error.message?.includes('not found')) {
      return res.status(404).json({ error: error.message });
    }
    res.status(400).json({ error: error.message || 'Failed to unarchive project' });
  }
});

// Soft-delete project (recoverable)
router.delete('/:id', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res, next) => {
  try {
    if (isPostgresEnabled()) {
      const ok = await softDeleteProjectPg(String(req.params.id), req.authUser!.id);
      if (!ok) return res.status(404).json({ error: 'Project not found' });
      return res.status(200).json({ softDeleted: true });
    }
    const deleted = softDeleteProject(String(req.params.id), req.authUser!.id);
    res.status(200).json({ softDeleted: true, project: deleted });
  } catch (error: any) {
    if (error.message === 'Project not found') {
      return res.status(404).json({ error: error.message });
    }
    if (error?.message) return res.status(400).json({ error: error.message || 'Failed to delete project' });
    next(error);
  }
});

// Restore soft-deleted project
router.post('/:id/restore', validateProjectIdParam, authorizeProjectAccess('write', true), async (req, res, next) => {
  try {
    if (isPostgresEnabled()) {
      const project = await restoreProjectPg(String(req.params.id));
      return res.json({ message: 'Project restored successfully', project });
    }
    const result = restoreDeletedProject(String(req.params.id), req.authUser!.id);
    res.json({
      message: 'Project restored successfully',
      ...result,
    });
  } catch (error: any) {
    if (error.message?.includes('not found')) {
      return res.status(404).json({ error: error.message });
    }
    if (error?.message) return res.status(400).json({ error: error.message || 'Failed to restore project' });
    next(error);
  }
});

// Preview permanent delete cascade impact
router.get('/:id/permanent-impact', validateProjectIdParam, authorizeProjectAccess('admin', true), async (req, res) => {
  if (isPostgresEnabled()) {
    try {
      const impact = await getPermanentDeleteImpactPg(String(req.params.id));
      return res.json(impact);
    } catch (err: any) {
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to compute permanent delete impact' });
    }
  }
  try {
    const impact = getPermanentDeleteImpact(String(req.params.id));
    res.json(impact);
  } catch (error: any) {
    if (error.message?.includes('not found')) {
      return res.status(404).json({ error: error.message });
    }
    res.status(400).json({ error: error.message || 'Failed to compute permanent delete impact' });
  }
});

// Permanently delete project (requires admin/owner role and explicit confirmation)
router.delete('/:id/permanent', validateProjectIdParam, authorizeProjectAccess('admin', true), async (req, res) => {
  const confirmSchema = z.object({ confirmPermanentDelete: z.literal(true) });
  const parsed = confirmSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Explicit confirmPermanentDelete: true confirmation is required' });
  }
  if (isPostgresEnabled()) {
    const existingPg = await getProjectByIdPg(String(req.params.id), true);
    if (!existingPg) return res.status(404).json({ error: 'Project not found' });
    await deleteProjectPg(String(req.params.id));
    return res.status(200).json({ permanentlyDeleted: true, projectId: String(req.params.id) });
  }
  const existing = getProjectById(String(req.params.id), true);
  if (!existing) return res.status(404).json({ error: 'Project not found' });

  deleteProject(String(req.params.id), req.authUser!.id);
  res.status(200).json({ permanentlyDeleted: true, projectId: String(req.params.id) });
});

// Get conversations for project
router.get('/:id/conversations', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    if (isPostgresEnabled()) {
      const convs = await getProjectConversationsPg(String(req.params.id));
      return res.json(convs);
    }
    const project = getProjectById(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const conversations = getConversationsByProjectId(String(req.params.id));
    const fullConversations = conversations.map(c => ({
      ...c,
      messages: getMessagesByConversationId(c.id)
    }));
    res.json(fullConversations);
  } catch (err) {
    next(err);
  }
});

// Create conversation for project
router.post('/:id/conversations', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res, next) => {
  try {
    const convSchema = z.object({
      id: idSchema,
      title: z.string().min(1).max(200),
      createdAt: z.string().datetime().optional()
    });

    const parseResult = convSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({ error: 'Invalid conversation data', details: parseResult.error.format() });
    }

    const { id: convId, title, createdAt } = parseResult.data;
    if (isPostgresEnabled()) {
      const conv = await createProjectConversationPg(String(req.params.id), title, req.authUser!.id);
      return res.status(201).json(conv);
    }
    const project = getProjectById(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const conversation = createConversation(convId, String(req.params.id), title, createdAt || new Date().toISOString(), req.authUser!.id);
    res.status(201).json({ ...conversation, messages: [] });
  } catch (err) {
    next(err);
  }
});

// ─── Design Version Endpoints ──────────────────────────────────────

const createVersionSchema = z.object({
  id: idSchema.optional(),
  label: z.string().min(1).max(200),
  notes: z.string().max(1000).optional(),
  version: z.string().max(50).optional(),
  author: z.string().max(100).optional(),
  parameters: designParametersSchema,
  materialId: z.string().max(100).optional(),
  materialName: z.string().max(200).optional(),
  factorOfSafety: z.number().nonnegative().optional(),
  status: z.enum(['pass', 'warning', 'fail']).optional(),
  calculationSummary: z.string().max(2000).optional(),
});

// List all versions for a project
router.get('/:id/versions', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    if (isPostgresEnabled()) {
      const versions = await getProjectVersionsPg(String(req.params.id));
      return res.json(versions);
    }
    const project = getProjectById(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const versions = getVersionsByProjectId(String(req.params.id));
    res.json(versions);
  } catch (err: any) {
    if (!isPostgresEnabled()) return res.status(500).json({ error: 'Failed to retrieve design versions' });
    next(err);
  }
});

// Create a new design snapshot
router.post('/:id/versions', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const parseResult = createVersionSchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: 'Invalid version data', details: parseResult.error.format() });
  }
  if (isPostgresEnabled()) {
    try {
      const newVersion = await createDesignVersionPg(
        String(req.params.id),
        parseResult.data,
        parseResult.data.author || req.authUser!.name
      );
      return res.status(201).json(newVersion);
    } catch (err: any) {
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to create design version' });
    }
  }
  const project = getProjectById(String(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found' });

  try {
    const newVersion = createDesignVersion({
      ...parseResult.data,
      author: parseResult.data.author || req.authUser!.name,
      projectId: String(req.params.id),
    });
    res.status(201).json(newVersion);
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Failed to create design version' });
  }
});

// Get a specific snapshot by ID
router.get('/:id/versions/:versionId', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const versionIdResult = idSchema.safeParse(String(req.params.versionId));
  if (!versionIdResult.success) {
    return res.status(400).json({ error: 'Invalid ID format' });
  }
  if (isPostgresEnabled()) {
    const version = await getVersionByIdPg(String(req.params.id), String(req.params.versionId));
    if (!version) return res.status(404).json({ error: 'Version not found' });
    return res.json(version);
  }

  const project = getProjectById(String(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const version = getVersionById(String(req.params.id), String(req.params.versionId));
  if (!version) return res.status(404).json({ error: 'Version not found' });

  res.json(version);
});

// Restore a design snapshot
router.post('/:id/versions/:versionId/restore', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const versionIdResult = idSchema.safeParse(String(req.params.versionId));
  if (!versionIdResult.success) {
    return res.status(400).json({ error: 'Invalid ID format' });
  }
  if (isPostgresEnabled()) {
    try {
      const result = await restoreDesignVersionPg(String(req.params.id), String(req.params.versionId));
      return res.json({
        message: 'Design version restored successfully',
        project: result.project,
        restoredVersion: result.restoredVersion,
      });
    } catch (err: any) {
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to restore design version' });
    }
  }

  const project = getProjectById(String(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found' });

  try {
    const result = restoreDesignVersion(String(req.params.id), String(req.params.versionId));
    res.json({
      message: 'Design version restored successfully',
      project: result.project,
      restoredVersion: result.restoredVersion,
    });
  } catch (err: any) {
    if (err.message.includes('not found')) {
      return res.status(404).json({ error: err.message });
    }
    res.status(400).json({ error: err.message || 'Failed to restore design version' });
  }
});

// Delete a design snapshot
router.delete('/:id/versions/:versionId', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const versionIdResult = idSchema.safeParse(String(req.params.versionId));
  if (!versionIdResult.success) {
    return res.status(400).json({ error: 'Invalid ID format' });
  }
  if (isPostgresEnabled()) {
    const deletedPg = await deleteDesignVersionPg(String(req.params.id), String(req.params.versionId));
    if (!deletedPg) return res.status(404).json({ error: 'Version not found' });
    return res.status(204).send();
  }

  const project = getProjectById(String(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const deleted = deleteDesignVersion(String(req.params.id), String(req.params.versionId));
  if (!deleted) {
    return res.status(404).json({ error: 'Version not found' });
  }

  res.status(204).send();
});

// --------------------------------------------------------------------------
// PROMPT 08: Report, PDF, Documents, & Workflow Endpoints
// --------------------------------------------------------------------------

// Compile / retrieve 10-section structured JSON report
router.get('/:id/report', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const analysisRunId = typeof req.query.analysisRunId === 'string' ? req.query.analysisRunId : undefined;
  if (isPostgresEnabled()) {
    try {
      const project = await getProjectByIdPg(String(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found' });
      if (!analysisRunId) {
        return res.status(400).json({ error: 'Explicit analysisRunId is required to compile an authoritative engineering report.', code: 'REPORT_INPUT_INVALID' });
      }
      const run = await getAnalysisRunByIdPg(analysisRunId);
      if (!run || run.projectId !== String(req.params.id)) return res.status(404).json({ error: 'Analysis run not found for this project' });
      const versions = await getProjectVersionsPg(String(req.params.id));
      const reportData = reportService.compileProjectReportFromSnapshot(project, run, versions);
      return res.json(reportData);
    } catch (err: any) {
      if (err instanceof ReportNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof ReportInputError) return res.status(400).json({ error: err.message, code: err.code });
      return res.status(500).json({ error: err.message || 'Failed to compile report' });
    }
  }
  const project = getProjectById(String(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found' });

  try {
    const reportData = reportService.compileProjectReport(String(req.params.id), { analysisRunId });
    res.json(reportData);
  } catch (err: any) {
    if (err instanceof ReportNotFoundError) return res.status(404).json({ error: err.message });
    if (err instanceof ReportInputError) return res.status(400).json({ error: err.message, code: err.code });
    res.status(500).json({ error: err.message || 'Failed to compile report' });
  }
});

// List persisted report records for a project
router.get('/:id/reports', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    const reports = isPostgresEnabled()
      ? await getProjectReportsPg(String(req.params.id))
      : reportService.getReportsByProject(String(req.params.id));
    res.json({ count: reports.length, reports });
  } catch (err) {
    next(err);
  }
});

// Generate, store via fileStorageService, and persist a formal report + PDF
router.post('/:id/reports', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const analysisRunId =
    typeof req.body?.analysisRunId === 'string'
      ? req.body.analysisRunId
      : typeof req.query.analysisRunId === 'string'
      ? req.query.analysisRunId
      : undefined;
  if (isPostgresEnabled()) {
    try {
      const saved = await generateReportPg(String(req.params.id), {
        analysisRunId,
        generatedBy: req.authUser!.id,
      });
      return res.status(201).json({
        ...saved.report,
        downloadUrl: saved.pdfDownloadUrl,
        jsonDownloadUrl: `${saved.pdfDownloadUrl}?format=json`,
        reportData: saved.reportData,
        pdfFileId: saved.pdfFileId,
        jsonFileId: saved.jsonFileId,
      });
    } catch (err: any) {
      if (err instanceof ReportNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof ReportInputError) return res.status(400).json({ error: err.message, code: err.code });
      return pgStorageError(res, err, 'Failed to generate and store report');
    }
  }
  try {
    const saved = reportService.generateAndSaveReportDocuments(String(req.params.id), {
      analysisRunId,
      generatedBy: req.authUser!.id,
    });
    res.status(201).json({
      ...saved.report,
      downloadUrl: saved.pdfDownloadUrl,
      jsonDownloadUrl: `${saved.pdfDownloadUrl}?format=json`,
      reportData: saved.reportData,
      pdfFileId: saved.pdfFileId,
      jsonFileId: saved.jsonFileId,
    });
  } catch (err: any) {
    if (err instanceof ReportNotFoundError) return res.status(404).json({ error: err.message });
    if (err instanceof ReportInputError) return res.status(400).json({ error: err.message, code: err.code });
    res.status(500).json({ error: err.message || 'Failed to generate and store report' });
  }
});

// Stream a stored report PDF or JSON with SHA-256 integrity verification
router.get('/:id/reports/:reportId/download', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const projectId = String(req.params.id);
  const format = String(req.query.format || 'pdf').toLowerCase();
  if (isPostgresEnabled()) {
    try {
      const found = await readReportArtifactPg(projectId, String(req.params.reportId), format);
      if (!found) return res.status(404).json({ error: `Report or ${format.toUpperCase()} artifact not found for this project` });
      res.setHeader('Content-Type', format === 'json' ? 'application/json; charset=utf-8' : 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${found.file.originalFilename}"`);
      res.setHeader('Content-Length', found.buffer.length);
      res.setHeader('X-Content-Checksum', found.file.checksum);
      return res.send(found.buffer);
    } catch (err: any) {
      return res.status(404).json({ error: err.message || `Failed to read verified report ${format.toUpperCase()}` });
    }
  }
  const report = reportService.getReportById(String(req.params.reportId));
  const targetFileId = format === 'json' ? report?.jsonFileId : report?.fileId;
  if (!report || report.projectId !== projectId || !targetFileId) {
    return res.status(404).json({ error: `Report or ${format.toUpperCase()} artifact not found for this project` });
  }

  try {
    const { file, buffer } = fileStorageService.readVerifiedFile(targetFileId);
    res.setHeader('Content-Type', format === 'json' ? 'application/json; charset=utf-8' : 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalFilename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Content-Checksum', file.checksum);
    res.send(buffer);
  } catch (err: any) {
    res.status(404).json({ error: err.message || `Failed to read verified report ${format.toUpperCase()}` });
  }
});

// Stream downloadable binary PDF (on-demand compilation or latest stored)
router.get('/:id/report/pdf', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const analysisRunId = typeof req.query.analysisRunId === 'string' ? req.query.analysisRunId : undefined;
  if (isPostgresEnabled()) {
    try {
      const project = await getProjectByIdPg(String(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found' });
      if (!analysisRunId) {
        return res.status(400).json({ error: 'Explicit analysisRunId is required to compile an authoritative engineering report.', code: 'REPORT_INPUT_INVALID' });
      }
      const run = await getAnalysisRunByIdPg(analysisRunId);
      if (!run || run.projectId !== String(req.params.id)) return res.status(404).json({ error: 'Analysis run not found for this project' });
      const versions = await getProjectVersionsPg(String(req.params.id));
      const reportData = reportService.compileProjectReportFromSnapshot(project, run, versions);
      const { buffer } = pdfService.generateReportPdfBuffer(reportData);
      const filename = `Engineering-Report-${project.id}-${reportData.revision}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', buffer.length);
      return res.send(buffer);
    } catch (err: any) {
      if (err instanceof ReportNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof ReportInputError) return res.status(400).json({ error: err.message, code: err.code });
      return res.status(500).json({ error: err.message || 'Failed to generate PDF' });
    }
  }
  const project = getProjectById(String(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found' });

  try {
    const reportData = reportService.compileProjectReport(String(req.params.id), { analysisRunId });
    const { buffer } = pdfService.generateReportPdfBuffer(reportData);
    const filename = `Engineering-Report-${project.id}-${reportData.revision}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err: any) {
    if (err instanceof ReportNotFoundError) return res.status(404).json({ error: err.message });
    if (err instanceof ReportInputError) return res.status(400).json({ error: err.message, code: err.code });
    res.status(500).json({ error: err.message || 'Failed to generate PDF' });
  }
});

// List project files with integrity status and CAD/CAM processing metadata
router.get('/:id/files', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const projectId = String(req.params.id);
  const formatCategory = typeof req.query.formatCategory === 'string' ? req.query.formatCategory : undefined;
  const processingStatus = typeof req.query.processingStatus === 'string' ? req.query.processingStatus : undefined;
  if (isPostgresEnabled()) {
    let files = await listPgFilesByProject(projectId);
    if (formatCategory) files = files.filter((f) => f.category === formatCategory);
    const mapped = files.map((f) => ({ ...f, processingStatus: 'stored', formatCategory: f.category, integrityStatus: 'ok' }));
    const filtered = processingStatus ? mapped.filter((f) => f.processingStatus === processingStatus) : mapped;
    return res.json({ count: filtered.length, files: filtered });
  }
  const files = cadIngestionService.listProjectFiles(projectId, { formatCategory, processingStatus });
  res.json({ count: files.length, files });
});

// Download stored project file with ownership and SHA-256 verification
router.get('/:id/files/:fileId/download', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const projectId = String(req.params.id);
  if (isPostgresEnabled()) {
    const record = await getPgFileById(String(req.params.fileId));
    if (!record || record.projectId !== projectId) return res.status(404).json({ error: 'File not found for this project' });
    try {
      const { file, buffer } = await readPgArtifact(record.id);
      res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${file.originalFilename}"`);
      res.setHeader('Content-Length', buffer.length);
      res.setHeader('X-Content-Checksum', file.checksum);
      return res.send(buffer);
    } catch (err: any) {
      return res.status(404).json({ error: err.message || 'Failed to read verified project file' });
    }
  }
  const fileRecord = fileStorageService.getFileById(String(req.params.fileId));
  if (!fileRecord || fileRecord.projectId !== projectId || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found for this project' });
  }
  try {
    const { file, buffer } = fileStorageService.readVerifiedFile(fileRecord.id);
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalFilename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Content-Checksum', file.checksum);
    res.send(buffer);
  } catch (err: any) {
    res.status(404).json({ error: err.message || 'Failed to read verified project file' });
  }
});

// List project engineering documents (drawings, reports, specs)
router.get('/:id/documents', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  if (isPostgresEnabled()) {
    const project = await getProjectByIdPg(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const reports = await getProjectReportsPg(String(req.params.id));
    const docs = reports.flatMap((r: any) => [
      {
        id: r.fileId,
        projectId: r.projectId,
        revisionId: r.projectVersionId,
        documentType: 'REPORT_PDF',
        title: r.reportName,
        status: 'CURRENT',
        fileLocation: r.downloadUrl,
        metadata: { reportId: r.id, checksum: r.checksum, reportNumber: r.reportNumber },
      },
      ...(r.jsonFileId
        ? [{
            id: r.jsonFileId,
            projectId: r.projectId,
            revisionId: r.projectVersionId,
            documentType: 'REPORT_JSON',
            title: `${r.reportName} (JSON)`,
            status: 'CURRENT',
            fileLocation: `${r.downloadUrl}?format=json`,
            metadata: { reportId: r.id, reportNumber: r.reportNumber },
          }]
        : []),
    ]);
    return res.json(docs);
  }
  const project = getProjectById(String(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const docs = documentService.getDocumentsByProject(String(req.params.id));
  res.json(docs);
});

// Stream downloadable orthographic drawing export (SVG or JSON)
router.get('/:id/drawing/export', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const rawFormatEarly = String(req.query.format || 'svg').toLowerCase();
  if (isPostgresEnabled()) {
    const project = await getProjectByIdPg(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (rawFormatEarly === 'png') {
      return res.status(501).json({ error: 'PNG rasterization is not supported on the server; use format=svg, format=dxf or format=json.', status: 'NOT_IMPLEMENTED' });
    }
    if (rawFormatEarly !== 'svg' && rawFormatEarly !== 'json' && rawFormatEarly !== 'dxf') {
      return res.status(400).json({ error: 'Invalid drawing format; expected svg, dxf or json.' });
    }
    try {
      const versions = await getProjectVersionsPg(String(req.params.id));
      if (rawFormatEarly === 'dxf') {
        const models = await listCadModelsPg(String(req.params.id));
        const cadSections = models.length > 0 ? (models[0].geometrySpec?.sections || []) : [];
        const generatedDxf = generateDxfForProject(project as any, versions as any, cadSections as any);
        res.setHeader('Content-Type', 'application/dxf');
        res.setHeader('Content-Disposition', `attachment; filename="${generatedDxf.filename}"`);
        return res.send(generatedDxf.dxf);
      }
      if (rawFormatEarly === 'json') {
        const models = await listCadModelsPg(String(req.params.id));
        const cadSections = models.length > 0 ? (models[0].geometrySpec?.sections || []) : [];
        const layoutParams = cadSections.length > 0 ? { ...(project.parameters as any), sections: cadSections } : project.parameters;
        const layout = computeDrawingLayout(layoutParams as any, 'A3', 'landscape', 'first-angle');
        const dimensions = generateDrawingDimensions(layout, layoutParams as any);
        const payload = JSON.stringify({ projectId: project.id, projectName: project.name, revision: versions[0]?.version || project.currentVersion, dimensions, parameters: project.parameters }, null, 2);
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename="shaft-drawing-${project.id}.json"`);
        return res.send(payload);
      }
      const svgModels = await listCadModelsPg(String(req.params.id));
      const svgSections = svgModels.length > 0 ? (svgModels[0].geometrySpec?.sections || []) : [];
      const generated = generateOrthographicSvgForProject(project as any, versions as any, svgSections as any);
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Content-Disposition', `attachment; filename="${generated.filename}"`);
      return res.send(generated.svg);
    } catch (err: any) {
      if (err?.code === 'INPUT_INCOMPLETE') return res.status(400).json({ error: err.message, code: 'INPUT_INCOMPLETE', missingInputs: err.missingInputs || [] });
      return res.status(500).json({ error: err.message || 'Failed to export drawing' });
    }
  }
  const project = getProjectById(String(req.params.id));
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const rawFormat = String(req.query.format || 'svg').toLowerCase();
  if (rawFormat === 'png') {
    return res.status(501).json({
      error: 'PNG rasterization is not supported on the server; use format=svg, format=dxf or format=json.',
      status: 'NOT_IMPLEMENTED',
    });
  }
  if (rawFormat !== 'svg' && rawFormat !== 'json' && rawFormat !== 'dxf') {
    return res.status(400).json({ error: 'Invalid drawing format; expected svg, dxf or json.' });
  }

  try {
    if (rawFormat === 'dxf') {
      const generatedDxf = generateProjectDxf(String(req.params.id));
      res.setHeader('Content-Type', 'application/dxf');
      res.setHeader('Content-Disposition', `attachment; filename="${generatedDxf.filename}"`);
      return res.send(generatedDxf.dxf);
    }
    const exported = exportProjectDrawing(String(req.params.id), rawFormat);
    if (!exported.success || !exported.content) {
      return res.status(500).json({ error: exported.message });
    }
    res.setHeader('Content-Type', exported.mimeType || 'image/svg+xml');
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename || 'drawing.svg'}"`);
    res.send(exported.content);
  } catch (err: any) {
    if (err?.code === 'INPUT_INCOMPLETE') {
      return res.status(400).json({ error: err.message, code: 'INPUT_INCOMPLETE', missingInputs: err.missingInputs || [] });
    }
    res.status(500).json({ error: err.message || 'Failed to export drawing' });
  }
});

// List project workflows
router.get('/:id/workflows', validateProjectIdParam, authorizeProjectAccess('read'), (req, res) => {
  if (isPostgresEnabled()) return pgNotAvailable(res, 'Project workflows');
  const workflows = workflowOrchestrator.getWorkflowsByProject(String(req.params.id));
  res.json(workflows);
});

// Upload & ingest an engineering CAD/CAM/DXF/G-code file into a project
router.post(
  '/:id/files/upload',
  validateProjectIdParam,
  authorizeProjectAccess('write'),
  raw({ type: 'application/octet-stream', limit: '51mb' }),
  (req, res) => {
    if (isPostgresEnabled()) return pgNotAvailable(res, 'CAD/CAM file upload ingestion');
    const projectId = String(req.params.id);
    const idempotencyKey =
      typeof req.headers['x-idempotency-key'] === 'string'
        ? req.headers['x-idempotency-key']
        : undefined;

    let rawFilename = '';
    let buffer: Buffer | null = null;

    if (Buffer.isBuffer(req.body)) {
      const headerName = typeof req.headers['x-file-name'] === 'string' ? decodeURIComponent(req.headers['x-file-name']) : '';
      const queryName = typeof req.query.filename === 'string' ? req.query.filename : '';
      rawFilename = headerName || queryName;
      buffer = req.body;
    } else if (req.body && typeof req.body === 'object') {
      rawFilename = typeof req.body.filename === 'string' ? req.body.filename : '';
      if (typeof req.body.contentBase64 === 'string') {
        buffer = Buffer.from(req.body.contentBase64, 'base64');
      }
    }

    if (!rawFilename || !buffer) {
      return res.status(400).json({
        error: 'Upload requires a filename (x-file-name header or query) and binary payload or base64 JSON body.',
      });
    }

    try {
      const componentId =
        typeof req.headers['x-component-id'] === 'string'
          ? req.headers['x-component-id']
          : typeof req.query.componentId === 'string'
          ? req.query.componentId
          : undefined;
      const componentRevision =
        typeof req.headers['x-component-revision'] === 'string'
          ? req.headers['x-component-revision']
          : typeof req.query.componentRevision === 'string'
          ? req.query.componentRevision
          : undefined;

      const result = cadIngestionService.ingestUploadedFile({
        projectId,
        componentId: componentId || null,
        componentRevision: componentRevision || null,
        originalFilename: rawFilename,
        buffer,
        uploadedBy: req.authUser!.id,
        idempotencyKey,
      });
      res.status(201).json(result);
    } catch (err: any) {
      const msg = err?.message || 'Failed to ingest uploaded file';
      const status = msg.toLowerCase().includes('quota') ? 413 : 400;
      res.status(status).json({ error: msg });
    }
  }
);

// --------------------------------------------------------------------------
// PROMPT 13: Project Components, Component Revisions, Analyses & History
// --------------------------------------------------------------------------

const createComponentSchema = z.object({
  parentComponentId: z.string().nullable().optional(),
  componentType: z.string().min(1).max(60),
  componentName: z.string().min(1).max(120),
  componentCode: z.string().max(60).optional(),
  description: z.string().max(1000).optional(),
  activeRevision: z.string().max(40).optional(),
  materialId: z.string().max(80).nullable().optional(),
  dimensions: z.record(z.string(), z.any()).optional(),
  geometryData: z.record(z.string(), z.any()).optional(),
  configuration: z.record(z.string(), z.any()).optional(),
  isVisible: z.boolean().optional(),
});

const updateComponentSchema = createComponentSchema.partial();

const createComponentRevisionSchema = z.object({
  revisionCode: z.string().max(40).optional(),
  revisionStatus: z.enum(['DRAFT', 'RELEASED', 'OBSOLETE']).optional(),
  parameters: z.record(z.string(), z.any()).optional(),
  geometryData: z.record(z.string(), z.any()).optional(),
  materialId: z.string().max(80).nullable().optional(),
  notes: z.string().max(1000).optional(),
});

const executeAnalysisSchema = z.object({
  componentId: z.string().max(100).nullable().optional(),
  componentRevision: z.string().max(40).nullable().optional(),
  projectVersionId: z.string().max(100).nullable().optional(),
  analysisType: z.string().max(80).optional(),
  calculationMethod: z.string().max(240).optional(),
  source: z.string().max(120).optional(),
  assumptions: z.array(z.string().max(300)).max(20).optional(),
  parameters: z.record(z.string(), z.any()).optional(),
  inputProvenance: z.record(z.string(), z.enum(['USER_PROVIDED', 'IMPORTED', 'CONFIRMED_ASSUMPTION', 'ENGINEERING_CONSTANT', 'MISSING'])).optional(),
});

// List components for project
router.get('/:id/components', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    const projectId = String(req.params.id);
    const components = isPostgresEnabled()
      ? await getProjectComponentsPg(projectId)
      : componentService.getComponentsByProject(projectId);
    res.json({ count: components.length, components });
  } catch (err) {
    next(err);
  }
});

// Create component
router.post('/:id/components', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const parsed = createComponentSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid component payload', details: parsed.error.format() });
  }
  if (isPostgresEnabled()) {
    try {
      const comp = await createComponentPg(String(req.params.id), parsed.data, req.authUser!.id);
      return res.status(201).json(comp);
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Failed to add component' });
    }
  }
  try {
    const comp = componentService.createComponent(String(req.params.id), parsed.data, req.authUser!.id);
    res.status(201).json(comp);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to add component' });
  }
});

// Get component details (revisions, linked files & analysis runs)
router.get('/:id/components/:compId', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  if (isPostgresEnabled()) {
    const details = await getComponentDetailsPg(String(req.params.id), String(req.params.compId));
    if (!details) return res.status(404).json({ error: 'Component not found for this project' });
    return res.json(details);
  }
  const details = componentService.getComponentDetails(String(req.params.id), String(req.params.compId));
  if (!details) return res.status(404).json({ error: 'Component not found for this project' });
  res.json(details);
});

// Update component
router.patch('/:id/components/:compId', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const parsed = updateComponentSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid component update', details: parsed.error.format() });
  }
  if (isPostgresEnabled()) {
    try {
      const updated = await updateComponentPg(String(req.params.id), String(req.params.compId), parsed.data, req.authUser!.id);
      return res.json(updated);
    } catch (err: any) {
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to update component' });
    }
  }
  try {
    const updated = componentService.updateComponent(
      String(req.params.id),
      String(req.params.compId),
      parsed.data,
      req.authUser!.id
    );
    res.json(updated);
  } catch (err: any) {
    if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
    res.status(400).json({ error: err?.message || 'Failed to update component' });
  }
});

// Delete component
router.delete('/:id/components/:compId', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  if (isPostgresEnabled()) {
    try {
      await deleteComponentPg(String(req.params.id), String(req.params.compId), req.authUser!.id);
      return res.status(204).send();
    } catch (err: any) {
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to delete component' });
    }
  }
  try {
    componentService.deleteComponent(String(req.params.id), String(req.params.compId), req.authUser!.id);
    res.status(204).send();
  } catch (err: any) {
    if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
    res.status(400).json({ error: err?.message || 'Failed to delete component' });
  }
});

// List component revisions
router.get('/:id/components/:compId/revisions', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  if (isPostgresEnabled()) {
    const comp = await getComponentByIdPg(String(req.params.id), String(req.params.compId));
    if (!comp) return res.status(404).json({ error: 'Component not found for this project' });
    const revisions = await listComponentRevisionsPg(String(req.params.id), String(req.params.compId));
    return res.json({ componentId: comp.id, activeRevision: comp.activeRevision, count: revisions.length, revisions });
  }
  const comp = componentService.getComponentById(String(req.params.id), String(req.params.compId));
  if (!comp) return res.status(404).json({ error: 'Component not found for this project' });
  const revisions = componentService.listComponentRevisions(String(req.params.id), String(req.params.compId));
  res.json({ componentId: comp.id, activeRevision: comp.activeRevision, count: revisions.length, revisions });
});

// Create immutable component revision snapshot
router.post('/:id/components/:compId/revisions', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const parsed = createComponentRevisionSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid component revision payload', details: parsed.error.format() });
  }
  if (isPostgresEnabled()) {
    try {
      const created = await createComponentRevisionPg(String(req.params.id), String(req.params.compId), { ...parsed.data, createdBy: req.authUser!.id });
      return res.status(201).json(created);
    } catch (err: any) {
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to create component revision' });
    }
  }
  try {
    const created = componentService.createComponentRevision(
      String(req.params.id),
      String(req.params.compId),
      { ...parsed.data, createdBy: req.authUser!.id }
    );
    res.status(201).json(created);
  } catch (err: any) {
    if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
    res.status(400).json({ error: err?.message || 'Failed to create component revision' });
  }
});

// Activate a saved component revision
router.post('/:id/components/:compId/revisions/:revCode/activate', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  if (isPostgresEnabled()) {
    try {
      const updated = await setActiveComponentRevisionPg(
        String(req.params.id),
        String(req.params.compId),
        decodeURIComponent(String(req.params.revCode)),
        req.authUser!.id
      );
      return res.json(updated);
    } catch (err: any) {
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to activate component revision' });
    }
  }
  try {
    const updated = componentService.setActiveComponentRevision(
      String(req.params.id),
      String(req.params.compId),
      decodeURIComponent(String(req.params.revCode)),
      req.authUser!.id
    );
    res.json(updated);
  } catch (err: any) {
    if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
    res.status(400).json({ error: err?.message || 'Failed to activate component revision' });
  }
});

// List immutable historical analysis runs for a project
router.get('/:id/analyses', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    const runs = isPostgresEnabled()
      ? await getProjectAnalysesPg(String(req.params.id))
      : analysisService.getAnalysisRunsByProject(String(req.params.id));
    res.json({ count: runs.length, analyses: runs });
  } catch (err) {
    next(err);
  }
});

// Execute deterministic analysis and save immutable historical record
router.post('/:id/analyses', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const parsed = executeAnalysisSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid analysis request', details: parsed.error.format() });
  }
  const analysisInput = {
    projectId: String(req.params.id),
    componentId: parsed.data.componentId ?? null,
    componentRevision: parsed.data.componentRevision ?? null,
    projectVersionId: parsed.data.projectVersionId ?? null,
    analysisType: parsed.data.analysisType,
    calculationMethod: parsed.data.calculationMethod,
    source: parsed.data.source,
    assumptions: parsed.data.assumptions,
    parameters: parsed.data.parameters,
    inputProvenance: parsed.data.inputProvenance,
    requestedBy: req.authUser!.id,
  };
  if (isPostgresEnabled()) {
    try {
      const run = await executeAndSaveAnalysisPg(analysisInput);
      return res.status(201).json(run);
    } catch (err: any) {
      if (err instanceof UnsupportedEngineeringError || err?.code === 'UNSUPPORTED_MODEL') {
        return res.status(422).json(typeof err.toJSON === 'function' ? err.toJSON() : { error: err.message, code: 'UNSUPPORTED_MODEL' });
      }
      if (err instanceof EngineeringInputError || err?.code === 'INPUT_INCOMPLETE') {
        return res.status(400).json(typeof err.toJSON === 'function' ? err.toJSON() : { error: err.message, code: 'INPUT_INCOMPLETE' });
      }
      if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
      return res.status(400).json({ error: err?.message || 'Failed to execute and save analysis' });
    }
  }
  try {
    const run = analysisService.executeAndSaveAnalysis({
      projectId: String(req.params.id),
      componentId: parsed.data.componentId ?? null,
      componentRevision: parsed.data.componentRevision ?? null,
      projectVersionId: parsed.data.projectVersionId ?? null,
      analysisType: parsed.data.analysisType,
      calculationMethod: parsed.data.calculationMethod,
      source: parsed.data.source,
      assumptions: parsed.data.assumptions,
      parameters: parsed.data.parameters,
      inputProvenance: parsed.data.inputProvenance,
      requestedBy: req.authUser!.id,
    });
    res.status(201).json(run);
  } catch (err: any) {
    if (err instanceof UnsupportedEngineeringError || err?.code === 'UNSUPPORTED_MODEL') {
      return res.status(422).json(typeof err.toJSON === 'function' ? err.toJSON() : { error: err.message, code: 'UNSUPPORTED_MODEL' });
    }
    if (err instanceof EngineeringInputError || err?.code === 'INPUT_INCOMPLETE') {
      return res.status(400).json(typeof err.toJSON === 'function' ? err.toJSON() : { error: err.message, code: 'INPUT_INCOMPLETE' });
    }
    if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
    res.status(400).json({ error: err?.message || 'Failed to execute and save analysis' });
  }
});

// Retrieve single detailed historical analysis run
router.get('/:id/analyses/:analysisId', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  if (isPostgresEnabled()) {
    const run = await getAnalysisRunByIdPg(String(req.params.analysisId));
    if (!run || run.projectId !== String(req.params.id)) return res.status(404).json({ error: 'Analysis run not found for this project' });
    return res.json(run);
  }
  const run = analysisService.getAnalysisRunById(String(req.params.analysisId));
  if (!run || run.projectId !== String(req.params.id)) {
    return res.status(404).json({ error: 'Analysis run not found for this project' });
  }
  res.json(run);
});


// Phase 3 shaft design: run deterministic calculation; PASS/FAIL persist as analysis history
router.post('/:id/shaft-design/run', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const body = (req.body || {}) as Record<string, any>;
  const input = (body.input && typeof body.input === 'object' ? body.input : body) as Record<string, any>;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return res.status(400).json({ error: 'Shaft design input object is required', code: 'INPUT_INVALID' });
  }
  try {
    const outcome = await runShaftDesignForProject(String(req.params.id), input as any, req.authUser!.id);
    return res.status(outcome.saved ? 201 : 200).json({
      saved: outcome.saved,
      result: outcome.result,
      run: outcome.run,
    });
  } catch (err: any) {
    if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
    return res.status(400).json({ error: err?.message || 'Failed to run shaft design calculation' });
  }
});

// Phase 3 shaft design: compare two saved revisions
router.post('/:id/shaft-design/compare', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const leftRunId = String(req.body?.leftRunId || '');
  const rightRunId = String(req.body?.rightRunId || '');
  if (!leftRunId || !rightRunId) {
    return res.status(400).json({ error: 'leftRunId and rightRunId are required', code: 'INPUT_INVALID' });
  }
  try {
    const comparison = await compareShaftDesignRuns(String(req.params.id), leftRunId, rightRunId);
    return res.json(comparison);
  } catch (err: any) {
    if (err.message?.includes('not found')) return res.status(404).json({ error: err.message });
    return res.status(400).json({ error: err?.message || 'Failed to compare shaft design revisions' });
  }
});

// Unified complete engineering project history dossier
router.get('/:id/history', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  if (isPostgresEnabled()) {
    const history = await getProjectHistoryPg(String(req.params.id));
    if (!history) return res.status(404).json({ error: 'Project not found' });
    return res.json(history);
  }
  const history = projectHistoryService.getCompleteProjectHistory(String(req.params.id));
  if (!history) return res.status(404).json({ error: 'Project not found' });
  res.json(history);
});

// Persistent structured engineering project memory (requirements, constraints, decisions, stale items)
router.get('/:id/memory', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  if (isPostgresEnabled()) {
    const componentId = typeof req.query.componentId === 'string' ? req.query.componentId : null;
    const mem = await getOrCreateMemoryPg(String(req.params.id), componentId);
    return res.json(mem);
  }
  const componentId = typeof req.query.componentId === 'string' ? req.query.componentId : null;
  const mem = projectMemoryService.getOrCreateMemory(String(req.params.id), componentId);
  res.json(mem);
});

router.post('/:id/memory', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const projectId = String(req.params.id);
  if (isPostgresEnabled()) {
    const { kind, text, key, value, unit, source, componentId } = req.body || {};
    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'Memory entry text is required.' });
    }
    const actorId = req.authUser!.id;
    let updated;
    if (kind === 'constraint') {
      updated = await recordConstraintPg(projectId, { text, key, value, unit, source, componentId, recordedBy: actorId });
    } else if (kind === 'decision') {
      updated = await recordDesignDecisionPg(projectId, { text, source, componentId, recordedBy: actorId });
    } else if (kind === 'correction') {
      updated = await recordEngineeringCorrectionPg(projectId, { text, componentId, recordedBy: actorId });
    } else {
      updated = await recordRequirementPg(projectId, { text, key, value, unit, source, componentId, recordedBy: actorId });
    }
    return res.status(201).json(updated);
  }
  const { kind, text, key, value, unit, source, componentId } = req.body || {};
  if (!text || typeof text !== 'string') {
    return res.status(400).json({ error: 'Memory entry text is required.' });
  }
  const actorId = req.authUser!.id;
  let updated;
  if (kind === 'constraint') {
    updated = projectMemoryService.recordConstraint(projectId, { text, key, value, unit, source, componentId, recordedBy: actorId });
  } else if (kind === 'decision') {
    updated = projectMemoryService.recordDesignDecision(projectId, { text, source, componentId, recordedBy: actorId });
  } else if (kind === 'correction') {
    updated = projectMemoryService.recordEngineeringCorrection(projectId, { text, componentId, recordedBy: actorId });
  } else {
    updated = projectMemoryService.recordRequirement(projectId, { text, key, value, unit, source, componentId, recordedBy: actorId });
  }
  res.status(201).json(updated);
});

// --------------------------------------------------------------------------
// PROMPT 03: Parametric OpenCASCADE CAD Generation & STEP Export Endpoints
// --------------------------------------------------------------------------

const generateCadSchema = z.object({
  analysisRunId: z.string().min(1).max(100).optional(),
  fromAnalysisRunId: z.string().min(1).max(100).optional(),
  wait: z.boolean().optional(),
  componentId: z.string().max(100).nullable().optional(),
  geometrySpec: z.object({
    schemaVersion: z.number().int().positive().optional(),
    geometryType: z.literal('solid_shaft'),
    axis: z.literal('X').optional(),
    unit: z.literal('mm').default('mm'),
    sections: z.array(
      z.object({
        sectionId: z.string().max(64).optional(),
        role: z.enum(['bearing_seat', 'main_body', 'gear_seat', 'journal', 'overhang']).optional(),
        diameterMm: z.number(),
        lengthMm: z.number(),
        provenance: z.enum(['USER_PROVIDED', 'IMPORTED', 'CONFIRMED_ASSUMPTION', 'ENGINEERING_SELECTED']),
      })
    ).min(1).max(64),
    features: z.array(z.record(z.string(), z.any())).max(100).optional(),
    engineeringReferences: z.object({
      keyAnalysisIds: z.array(z.string()).optional(),
      bearingReferences: z.array(z.string()).optional(),
      toleranceReferences: z.array(z.string()).optional(),
      fitAnalysisIds: z.array(z.string()).optional(),
    }).optional(),
    sourceAnalysisRunId: z.string().optional(),
  }).optional(),
}).refine((data) => Boolean(data.geometrySpec || data.fromAnalysisRunId), {
  message: 'Either geometrySpec or fromAnalysisRunId is required.',
  path: ['geometrySpec'],
});

router.get('/:id/cad/analysis-sources', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    const sources = isPostgresEnabled()
      ? await listCadAnalysisSourcesPg(String(req.params.id))
      : cadGenerationService.listAnalysisSources(String(req.params.id));
    res.json({ count: sources.length, sources });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/cad/generate', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const parsed = generateCadSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid CAD generation request',
      code: 'INPUT_INCOMPLETE',
      details: parsed.error.format(),
    });
  }
  try {
    const wait = parsed.data.wait === true || req.query.wait === 'true';
    const fromAnalysisRunId = parsed.data.fromAnalysisRunId;
    const analysisRunId = parsed.data.analysisRunId || fromAnalysisRunId;
    const geometrySpec = parsed.data.geometrySpec
      ? {
          ...parsed.data.geometrySpec,
          features: parsed.data.geometrySpec.features as any,
          sourceAnalysisRunId: analysisRunId,
        }
      : undefined;

    if (isPostgresEnabled()) {
      if (fromAnalysisRunId && !geometrySpec) {
        const input = {
          projectId: String(req.params.id),
          fromAnalysisRunId,
          componentId: parsed.data.componentId ?? null,
          requestedBy: req.authUser!.id,
        };
        if (wait) {
          const model = await generateShaftCadModelFromAnalysisPg(input);
          return res.status(201).json(model);
        }
        const queued = await startShaftCadModelJobFromAnalysisPg(input);
        return res.status(202).json({ modelId: queued.id, jobStatus: queued.jobStatus, revisionCode: queued.revisionCode, model: queued });
      }
      const input = {
        projectId: String(req.params.id),
        analysisRunId,
        componentId: parsed.data.componentId ?? null,
        geometrySpec,
        requestedBy: req.authUser!.id,
      };
      if (wait) {
        const model = await generateShaftCadModelPg(input);
        return res.status(201).json(model);
      }
      const queued = await startShaftCadModelJobPg(input);
      return res.status(202).json({ modelId: queued.id, jobStatus: queued.jobStatus, revisionCode: queued.revisionCode, model: queued });
    }

    if (fromAnalysisRunId && !geometrySpec) {
      const input = {
        projectId: String(req.params.id),
        fromAnalysisRunId,
        componentId: parsed.data.componentId ?? null,
        requestedBy: req.authUser!.id,
      };
      if (wait) {
        const model = await cadGenerationService.generateShaftCadModelFromAnalysis(input);
        return res.status(201).json(model);
      }
      const queued = cadGenerationService.startShaftCadModelJobFromAnalysis(input);
      return res.status(202).json({ modelId: queued.id, jobStatus: queued.jobStatus, revisionCode: queued.revisionCode, model: queued });
    }
    const input = {
      projectId: String(req.params.id),
      analysisRunId,
      componentId: parsed.data.componentId ?? null,
      geometrySpec,
      requestedBy: req.authUser!.id,
    };
    if (wait) {
      const model = await cadGenerationService.generateShaftCadModel(input);
      return res.status(201).json(model);
    }
    const queued = cadGenerationService.startShaftCadModelJob(input);
    return res.status(202).json({ modelId: queued.id, jobStatus: queued.jobStatus, revisionCode: queued.revisionCode, model: queued });
  } catch (err: any) {
    if (err instanceof CadGenerationError) {
      return res.status(err.statusCode).json(err.toJSON());
    }
    if (err?.code === 'STORAGE_NOT_CONFIGURED') {
      return res.status(503).json({ error: err.message, code: 'STORAGE_NOT_CONFIGURED' });
    }
    res.status(500).json({ error: err?.message || 'Failed to generate parametric CAD model' });
  }
});

router.get('/:id/cad-models', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    const includeArchived = req.query.includeArchived === 'true';
    const models = isPostgresEnabled()
      ? await listCadModelsPg(String(req.params.id), includeArchived)
      : cadGenerationService.listCadModelsByProject(String(req.params.id), includeArchived);
    res.json({ count: models.length, models });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/cad-models/:modelId/archive', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  try {
    const model = isPostgresEnabled()
      ? await archiveCadModelPg(String(req.params.id), String(req.params.modelId))
      : cadGenerationService.archiveCadModel(String(req.params.id), String(req.params.modelId));
    res.json(model);
  } catch (err: any) {
    if (err instanceof CadGenerationError) {
      return res.status(err.statusCode).json(err.toJSON());
    }
    res.status(500).json({ error: err?.message || 'Failed to archive CAD model' });
  }
});

router.delete('/:id/cad-models/:modelId', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  try {
    if (isPostgresEnabled()) {
      await deleteCadModelPg(String(req.params.id), String(req.params.modelId));
    } else {
      cadGenerationService.deleteCadModel(String(req.params.id), String(req.params.modelId));
    }
    res.status(204).send();
  } catch (err: any) {
    if (err instanceof CadGenerationError) {
      return res.status(err.statusCode).json(err.toJSON());
    }
    res.status(500).json({ error: err?.message || 'Failed to delete CAD model' });
  }
});

router.get('/:id/cad-models/:modelId', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  if (isPostgresEnabled()) {
    const model = await getCadModelPg(String(req.params.id), String(req.params.modelId), true);
    if (!model) return res.status(404).json({ error: 'CAD model not found for this project' });
    return res.json(model);
  }
  const model = cadGenerationService.getCadModelById(String(req.params.id), String(req.params.modelId), true);
  if (!model) {
    return res.status(404).json({ error: 'CAD model not found for this project' });
  }
  res.json(model);
});

// Reporting retrieval: everything a report generator needs about a CAD
// model — identity, dimensions, sections, material, revision, preview
// reference, source calculation, and export references. Values come from
// the persisted model record only; nothing is synthesized.
router.get('/:id/cad-models/:modelId/report-summary', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  const projectId = String(req.params.id);
  const modelId = String(req.params.modelId);
  const model: any = isPostgresEnabled()
    ? await getCadModelPg(projectId, modelId, false)
    : cadGenerationService.getCadModelById(projectId, modelId, false);
  if (!model) {
    return res.status(404).json({ error: 'CAD model not found for this project' });
  }
  const project: any = isPostgresEnabled() ? await getProjectByIdPg(projectId) : getProjectById(projectId);
  const sections = (model.geometrySpec?.sections || []).map((s: any, i: number) => ({
    index: i + 1,
    sectionId: s.sectionId || `sec-${i + 1}`,
    role: s.role || null,
    diameterMm: s.diameterMm,
    lengthMm: s.lengthMm,
    provenance: s.provenance,
  }));
  const totalLengthMm = sections.reduce((sum: number, s: any) => sum + Number(s.lengthMm || 0), 0);
  const maxDiameterMm = sections.reduce((max: number, s: any) => Math.max(max, Number(s.diameterMm || 0)), 0);
  return res.json({
    modelId: model.id,
    projectId,
    modelName: `shaft-${projectId}-${model.revisionCode}`,
    geometryType: model.geometryType,
    revisionCode: model.revisionCode,
    status: model.status,
    jobStatus: model.jobStatus ?? null,
    validationStatus: model.validationStatus,
    kernelVersion: model.kernelVersion,
    material: model.materialSnapshot
      ? {
          materialId: model.materialId,
          name: model.materialSnapshot.name || null,
          grade: model.materialSnapshot.grade || null,
          condition: model.materialSnapshot.condition || null,
          productForm: model.materialSnapshot.productForm || null,
          yieldStrengthMPa: model.materialSnapshot.yieldStrength ?? null,
          yieldProvenance: model.materialSnapshot.yieldProvenance || null,
          propertyVersion: model.materialSnapshot.propertyVersion ?? null,
          note: 'Material assigned to this CAD model with its sourced property snapshot. Assignment records properties for reporting; it does not perform FEA or stress simulation.',
        }
      : {
          materialId: model.materialId || project?.parameters?.materialId || null,
          note: 'No material snapshot is stored on this CAD model; showing the project material reference only. CAD geometry itself is material-agnostic.',
        },
    dimensions: { totalLengthMm, maxDiameterMm, sectionCount: sections.length },
    sections,
    features: model.geometrySpec?.features || [],
    changedParameters: model.changedParameters ?? null,
    sourceCalculation: {
      analysisRunId: model.analysisRunId || model.geometrySpec?.sourceAnalysisRunId || null,
      calculationVersion: model.sourceCalculationVersion ?? null,
    },
    preview: {
      available: Boolean(model.tessellationFileId),
      tessellationFileId: model.tessellationFileId || null,
      volumeMm3: model.volumeMm3,
      boundingBox: model.boundingBox,
    },
    exports: {
      step: model.stepDownloadUrl ? { available: true, url: model.stepDownloadUrl, checksum: model.checksum } : { available: false },
      stl: model.stlDownloadUrl ? { available: true, url: model.stlDownloadUrl, checksum: model.stlChecksum } : { available: false },
      parametricDefinition: { available: true, schemaVersion: model.geometrySpec?.schemaVersion ?? null },
    },
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
  });
});

router.post('/:id/cad-models/:modelId/material', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const materialId = typeof req.body?.materialId === 'string' ? req.body.materialId.trim() : '';
  if (!materialId) {
    return res.status(400).json({ error: 'materialId is required' });
  }
  try {
    const result = isPostgresEnabled()
      ? await assignCadMaterialPg(String(req.params.id), String(req.params.modelId), materialId, req.authUser!.id)
      : cadGenerationService.assignCadMaterial(String(req.params.id), String(req.params.modelId), materialId, req.authUser!.id);
    res.json(result);
  } catch (err: any) {
    const status = err instanceof CadGenerationError ? err.statusCode : 500;
    res.status(status).json({ error: err?.message || 'Failed to assign CAD material', code: err?.code });
  }
});

router.get('/:id/cad-models/:modelId/step', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  try {
    const { file, buffer } = isPostgresEnabled()
      ? await getCadModelStepFilePg(String(req.params.id), String(req.params.modelId))
      : cadGenerationService.getCadModelStepFile(String(req.params.id), String(req.params.modelId));
    res.setHeader('Content-Type', 'application/step');
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalFilename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Content-Checksum', file.checksum);
    res.send(buffer);
  } catch (err: any) {
    const status = err instanceof CadGenerationError ? err.statusCode : 404;
    res.status(status).json({ error: err?.message || 'STEP artifact not found' });
  }
});

router.get('/:id/cad-models/:modelId/stl', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res) => {
  try {
    const { file, buffer } = isPostgresEnabled()
      ? await getCadModelStlFilePg(String(req.params.id), String(req.params.modelId))
      : cadGenerationService.getCadModelStlFile(String(req.params.id), String(req.params.modelId));
    res.setHeader('Content-Type', 'model/stl');
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalFilename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Content-Checksum', file.checksum);
    res.send(buffer);
  } catch (err: any) {
    const status = err instanceof CadGenerationError ? err.statusCode : 404;
    res.status(status).json({ error: err?.message || 'STL artifact not found', code: err?.code });
  }
});

// ============================================================================
// Project Material Selection & Immutable Snapshot (Prompt 5)
// ============================================================================

const selectProjectMaterialSchema = z.object({
  materialId: z.string().trim().min(1).max(120),
});

router.get('/:id/material', validateProjectIdParam, authorizeProjectAccess('read'), async (req, res, next) => {
  try {
    const projectId = String(req.params.id);
    if (isPostgresEnabled()) {
      const row = await getProjectMaterialSelectionPg(projectId);
      const selection = row
        ? {
            id: row.id,
            projectId: row.project_id,
            materialId: row.material_id,
            materialName: row.material_name,
            verificationStatus: row.verification_status,
            materialSnapshot: typeof row.material_snapshot_json === 'string'
              ? JSON.parse(row.material_snapshot_json)
              : row.material_snapshot_json,
            selectedBy: row.selected_by,
            selectedAt: row.selected_at,
          }
        : null;
      return res.json({ selection });
    }
    const selection = resourceService.getProjectMaterialSelection(projectId);
    res.json({ selection });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/material', validateProjectIdParam, authorizeProjectAccess('write'), async (req, res) => {
  const parsed = selectProjectMaterialSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'materialId is required', details: parsed.error.format() });
  }
  try {
    if (isPostgresEnabled()) {
      const result = await selectProjectMaterialPg(
        String(req.params.id),
        parsed.data.materialId,
        req.authUser!.id
      );
      return res.status(200).json(result);
    }
    const result = resourceService.selectProjectMaterial(
      String(req.params.id),
      parsed.data.materialId,
      req.authUser!.id,
      req.authUser!.workspaceIds
    );
    res.status(200).json(result);
  } catch (err: any) {
    if (err instanceof ResourceError || (typeof err?.status === 'number' && err.status >= 400 && err.status < 500)) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    res.status(500).json({ error: err?.message || 'Failed to select project material' });
  }
});

