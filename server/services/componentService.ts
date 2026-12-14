import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { fileStorageService, StoredFileRecord } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';

export interface ProjectComponentRecord {
  id: string;
  projectId: string;
  parentComponentId: string | null;
  componentType: string;
  componentName: string;
  componentCode: string | null;
  description: string;
  activeRevision: string;
  status: string;
  geometryData: Record<string, any>;
  materialId: string | null;
  dimensions: Record<string, any>;
  configuration: Record<string, any>;
  sortOrder: number;
  isVisible: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ComponentRevisionRecord {
  id: string;
  projectId: string;
  componentId: string;
  revisionCode: string;
  revisionStatus: 'DRAFT' | 'RELEASED' | 'OBSOLETE';
  parameters: Record<string, any>;
  geometryData: Record<string, any>;
  materialId: string | null;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface EngineeringInputRecord {
  id: string;
  projectId: string;
  projectVersionId: string | null;
  inputType: string;
  parameterName: string;
  parameterValue: any;
  unit: string;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export class ComponentService {
  private get db(): DatabaseSync {
    return getDb();
  }

  public getComponentsByProject(projectId: string, includeDeleted = false): ProjectComponentRecord[] {
    const sql = includeDeleted
      ? 'SELECT * FROM project_components WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC;'
      : 'SELECT * FROM project_components WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, created_at ASC;';
    const rows = this.db.prepare(sql).all(projectId) as any[];
    return rows.map(this.mapComponentRow);
  }

  public getComponentById(projectId: string, componentId: string): ProjectComponentRecord | null {
    const row = this.db
      .prepare('SELECT * FROM project_components WHERE id = ? AND project_id = ? AND deleted_at IS NULL LIMIT 1;')
      .get(componentId, projectId) as any;
    return row ? this.mapComponentRow(row) : null;
  }

  public getComponentDetails(projectId: string, componentId: string): {
    component: ProjectComponentRecord;
    revisions: ComponentRevisionRecord[];
    files: any[];
    analysisRuns: any[];
  } | null {
    const component = this.getComponentById(projectId, componentId);
    if (!component) return null;
    const revisions = this.listComponentRevisions(projectId, componentId);
    const files = this.db
      .prepare('SELECT id, original_filename, file_type, format_code, file_size, checksum, component_revision, processing_status, created_at FROM files WHERE project_id = ? AND component_id = ? AND deleted_at IS NULL ORDER BY created_at DESC;')
      .all(projectId, componentId) as any[];
    const analysisRuns = this.db
      .prepare('SELECT id, analysis_type, component_revision, status, overall_summary, calculation_engine_version, started_at, completed_at FROM analysis_runs WHERE project_id = ? AND component_id = ? ORDER BY started_at DESC;')
      .all(projectId, componentId) as any[];
    return {
      component,
      revisions,
      files: files.map((f) => ({
        id: f.id,
        originalFilename: f.original_filename,
        fileType: f.file_type,
        formatCode: f.format_code || null,
        fileSize: Number(f.file_size) || 0,
        checksum: f.checksum,
        componentRevision: f.component_revision || null,
        processingStatus: f.processing_status || 'PENDING',
        createdAt: f.created_at,
      })),
      analysisRuns: analysisRuns.map((a) => ({
        id: a.id,
        analysisType: a.analysis_type,
        componentRevision: a.component_revision || null,
        status: a.status,
        overallSummary: a.overall_summary || null,
        calculationEngineVersion: a.calculation_engine_version,
        startedAt: a.started_at,
        completedAt: a.completed_at,
      })),
    };
  }

  public listComponentRevisions(projectId: string, componentId: string): ComponentRevisionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM component_revisions WHERE project_id = ? AND component_id = ? ORDER BY created_at DESC, rowid DESC;')
      .all(projectId, componentId) as any[];
    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      componentId: r.component_id,
      revisionCode: r.revision_code,
      revisionStatus: r.revision_status,
      parameters: r.parameters_json ? JSON.parse(r.parameters_json) : {},
      geometryData: r.geometry_data_json ? JSON.parse(r.geometry_data_json) : {},
      materialId: r.material_id || null,
      notes: r.notes || '',
      createdBy: r.created_by || 'user-default-owner',
      createdAt: r.created_at,
    }));
  }

  public createComponentRevision(
    projectId: string,
    componentId: string,
    input: {
      revisionCode?: string;
      revisionStatus?: 'DRAFT' | 'RELEASED' | 'OBSOLETE';
      parameters?: Record<string, any>;
      geometryData?: Record<string, any>;
      materialId?: string | null;
      notes?: string;
      createdBy?: string;
    }
  ): ComponentRevisionRecord {
    const comp = this.getComponentById(projectId, componentId);
    if (!comp) throw new Error('Component not found in this project');

    const existing = this.listComponentRevisions(projectId, componentId);
    let revisionCode = input.revisionCode?.trim();
    if (!revisionCode) {
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      let nextIdx = existing.length;
      while (true) {
        const candidate = nextIdx < letters.length ? `Rev ${letters[nextIdx]}` : `Rev R${nextIdx + 1}`;
        if (!existing.some((r) => r.revisionCode.toUpperCase() === candidate.toUpperCase())) {
          revisionCode = candidate;
          break;
        }
        nextIdx++;
      }
    }

    const id = `crev-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const createdBy = input.createdBy || 'user-default-owner';
    const nextParams = input.parameters ?? comp.dimensions;
    const nextGeom = input.geometryData ?? comp.geometryData;
    const nextMat = input.materialId !== undefined ? input.materialId : comp.materialId;
    const status = input.revisionStatus || 'DRAFT';

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO component_revisions (
            id, project_id, component_id, revision_code, revision_status,
            parameters_json, geometry_data_json, material_id, notes, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          id,
          projectId,
          componentId,
          revisionCode!,
          status,
          JSON.stringify(nextParams || {}),
          JSON.stringify(nextGeom || {}),
          nextMat || null,
          input.notes || '',
          createdBy,
          now
        );

      this.db
        .prepare(
          `UPDATE project_components
           SET active_revision = ?, dimensions = ?, geometry_data = ?, material_id = ?, updated_at = ?
           WHERE id = ? AND project_id = ?;`
        )
        .run(
          revisionCode!,
          JSON.stringify(nextParams || {}),
          JSON.stringify(nextGeom || {}),
          nextMat || null,
          now,
          componentId,
          projectId
        );

      recordAuditEvent(
        {
          userId: createdBy,
          projectId,
          actionType: 'component_revision_created',
          entityType: 'component_revision',
          entityId: id,
          actionSummary: `Created component revision ${revisionCode} for "${comp.componentName}"`,
          metadata: { componentId, revisionCode, revisionStatus: status },
        },
        this.db
      );
    });

    return this.listComponentRevisions(projectId, componentId).find((r) => r.id === id)!;
  }

  public setActiveComponentRevision(
    projectId: string,
    componentId: string,
    revisionCode: string,
    userId = 'user-default-owner'
  ): ProjectComponentRecord {
    const rev = this.listComponentRevisions(projectId, componentId).find(
      (r) => r.revisionCode.toLowerCase() === revisionCode.trim().toLowerCase()
    );
    if (!rev) throw new Error(`Component revision "${revisionCode}" not found`);

    const now = new Date().toISOString();
    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE project_components
           SET active_revision = ?, dimensions = ?, geometry_data = ?, material_id = ?, updated_at = ?
           WHERE id = ? AND project_id = ?;`
        )
        .run(
          rev.revisionCode,
          JSON.stringify(rev.parameters || {}),
          JSON.stringify(rev.geometryData || {}),
          rev.materialId || null,
          now,
          componentId,
          projectId
        );

      recordAuditEvent(
        {
          userId,
          projectId,
          actionType: 'component_revision_activated',
          entityType: 'project_component',
          entityId: componentId,
          actionSummary: `Activated revision ${rev.revisionCode} for component ${componentId}`,
        },
        this.db
      );
    });

    return this.getComponentById(projectId, componentId)!;
  }

  /**
   * Provisions the default mechanical hierarchy for a newly created shaft/powertrain project.
   */
  public initializeDefaultHierarchy(
    projectId: string,
    params: Record<string, any> = {},
    category = 'Shaft Design',
    database: DatabaseSync = this.db
  ): ProjectComponentRecord[] {
    const existing = database
      .prepare('SELECT COUNT(*) as cnt FROM project_components WHERE project_id = ?;')
      .get(projectId) as { cnt: number };
    if ((existing?.cnt ?? 0) > 0) {
      return this.getComponentsByProject(projectId);
    }

    const now = new Date().toISOString();
    const matId = params.materialId || null;
    const hasShaftDimensions = Number(params.diameter) > 0 && Number(params.length) > 0;
    const d = Number(params.diameter) || 0;
    const l = Number(params.length) || 0;
    // Without real shaft dimensions, create only an empty root assembly.
    // Component dimensions are never invented at project creation.
    const isEmptyType =
      !hasShaftDimensions ||
      category.toLowerCase().includes('custom') ||
      category.toLowerCase().includes('empty');
    if (isEmptyType) {
      const rootId = `comp-${randomUUID().slice(0, 10)}`;
      database
        .prepare(
          `INSERT INTO project_components (id, project_id, parent_component_id, component_type, component_name, geometry_data, material_id, dimensions, configuration, sort_order, is_visible, created_at, updated_at)
           VALUES (?, ?, NULL, 'assembly', 'Root Mechanical Assembly', '{}', ?, '{}', '{}', 0, 1, ?, ?);`
        )
        .run(rootId, projectId, matId, now, now);
      database
        .prepare(
          `INSERT OR IGNORE INTO component_revisions (
            id, project_id, component_id, revision_code, revision_status,
            parameters_json, geometry_data_json, material_id, notes, created_by, created_at
          ) VALUES (?, ?, ?, 'Rev A', 'DRAFT', '{}', '{}', ?, 'Initial component revision', 'system', ?);`
        )
        .run(`crev-${randomUUID().slice(0, 12)}`, projectId, rootId, matId, now);
      return this.getComponentsByProject(projectId);
    }

    const rootId = `comp-${randomUUID().slice(0, 10)}`;
    const defaults = [
      { id: rootId, parent: null, type: 'assembly', name: 'Transmission Assembly', dim: { lengthMm: l }, order: 0 },
      { id: `comp-${randomUUID().slice(0, 10)}`, parent: rootId, type: 'shaft', name: 'Main Shaft', dim: { diameterMm: d, lengthMm: l }, order: 1 },
      { id: `comp-${randomUUID().slice(0, 10)}`, parent: rootId, type: 'journal', name: 'Journal A (Drive End)', dim: { diameterMm: Math.round(d * 0.9 * 10) / 10 }, order: 2 },
      { id: `comp-${randomUUID().slice(0, 10)}`, parent: rootId, type: 'journal', name: 'Journal B (Non-Drive)', dim: { diameterMm: Math.round(d * 0.9 * 10) / 10 }, order: 3 },
      { id: `comp-${randomUUID().slice(0, 10)}`, parent: rootId, type: 'keyway', name: 'DIN 6885-1 Keyway', dim: { diameterMm: d }, order: 4 },
      { id: `comp-${randomUUID().slice(0, 10)}`, parent: rootId, type: 'gear', name: 'Spur Gear Hub', dim: { pitchDiameterMm: Math.round(d * 2.3) }, order: 5 },
      { id: `comp-${randomUUID().slice(0, 10)}`, parent: rootId, type: 'bearing', name: 'Bearing A (ISO 281)', dim: { boreMm: Math.round(d * 0.9) }, order: 6 },
      { id: `comp-${randomUUID().slice(0, 10)}`, parent: rootId, type: 'bearing', name: 'Bearing B (ISO 281)', dim: { boreMm: Math.round(d * 0.9) }, order: 7 },
    ];

    const stmt = database.prepare(`
      INSERT INTO project_components (
        id, project_id, parent_component_id, component_type, component_name,
        component_code, description, active_revision, status,
        geometry_data, material_id, dimensions, configuration, sort_order, is_visible, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, '', 'Rev A', 'active', ?, ?, ?, ?, ?, 1, ?, ?);
    `);

    const revStmt = database.prepare(`
      INSERT OR IGNORE INTO component_revisions (
        id, project_id, component_id, revision_code, revision_status,
        parameters_json, geometry_data_json, material_id, notes, created_by, created_at
      ) VALUES (?, ?, ?, 'Rev A', 'DRAFT', ?, ?, ?, 'Initial component revision', 'system', ?);
    `);

    for (const item of defaults) {
      stmt.run(
        item.id,
        projectId,
        item.parent,
        item.type,
        item.name,
        `CMP-${item.id.slice(5, 11).toUpperCase()}`,
        JSON.stringify(item.dim),
        matId,
        JSON.stringify(item.dim),
        JSON.stringify({}),
        item.order,
        now,
        now
      );
      revStmt.run(
        `crev-${randomUUID().slice(0, 12)}`,
        projectId,
        item.id,
        JSON.stringify(item.dim),
        JSON.stringify(item.dim),
        matId,
        now
      );
    }

    return this.getComponentsByProject(projectId);
  }

  /**
   * When real shaft dimensions arrive after project creation (the honest
   * Draft flow), create the shaft component hierarchy under the existing
   * root assembly. No components are created without diameter + length.
   */
  public ensureShaftHierarchy(
    projectId: string,
    params: Record<string, any> = {},
    database: DatabaseSync = this.db
  ): ProjectComponentRecord[] {
    const d = Number(params.diameter) || 0;
    const l = Number(params.length) || 0;
    if (!(d > 0 && l > 0)) return this.getComponentsByProject(projectId);

    const shaft = database
      .prepare("SELECT id FROM project_components WHERE project_id = ? AND component_type = 'shaft' LIMIT 1;")
      .get(projectId) as { id: string } | undefined;
    if (shaft) return this.getComponentsByProject(projectId);

    const root = database
      .prepare("SELECT id FROM project_components WHERE project_id = ? AND parent_component_id IS NULL ORDER BY sort_order ASC LIMIT 1;")
      .get(projectId) as { id: string } | undefined;
    if (!root) return this.initializeDefaultHierarchy(projectId, params, 'Shaft Design', database);

    const now = new Date().toISOString();
    const matId = params.materialId || null;
    // Baseline revision for the root assembly if it has none yet, so later
    // impact changes preserve a Rev A baseline like full hierarchies do.
    const rootRevs = database
      .prepare('SELECT COUNT(*) as cnt FROM component_revisions WHERE project_id = ? AND component_id = ?;')
      .get(projectId, root.id) as { cnt: number };
    if ((rootRevs?.cnt ?? 0) === 0) {
      database
        .prepare(
          `INSERT OR IGNORE INTO component_revisions (
            id, project_id, component_id, revision_code, revision_status,
            parameters_json, geometry_data_json, material_id, notes, created_by, created_at
          ) VALUES (?, ?, ?, 'Rev A', 'DRAFT', '{}', '{}', ?, 'Initial component revision', 'system', ?);`
        )
        .run(`crev-${randomUUID().slice(0, 12)}`, projectId, root.id, matId, now);
    }
    const children = [
      { type: 'shaft', name: 'Main Shaft', dim: { diameterMm: d, lengthMm: l }, order: 1 },
      { type: 'journal', name: 'Journal A (Drive End)', dim: { diameterMm: Math.round(d * 0.9 * 10) / 10 }, order: 2 },
      { type: 'journal', name: 'Journal B (Non-Drive)', dim: { diameterMm: Math.round(d * 0.9 * 10) / 10 }, order: 3 },
      { type: 'keyway', name: 'DIN 6885-1 Keyway', dim: { diameterMm: d }, order: 4 },
      { type: 'gear', name: 'Spur Gear Hub', dim: { pitchDiameterMm: Math.round(d * 2.3) }, order: 5 },
      { type: 'bearing', name: 'Bearing A (ISO 281)', dim: { boreMm: Math.round(d * 0.9) }, order: 6 },
      { type: 'bearing', name: 'Bearing B (ISO 281)', dim: { boreMm: Math.round(d * 0.9) }, order: 7 },
    ];
    const stmt = database.prepare(`
      INSERT INTO project_components (
        id, project_id, parent_component_id, component_type, component_name,
        component_code, description, active_revision, status,
        geometry_data, material_id, dimensions, configuration, sort_order, is_visible, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, '', 'Rev A', 'active', ?, ?, ?, ?, ?, 1, ?, ?);
    `);
    const revStmt = database.prepare(`
      INSERT OR IGNORE INTO component_revisions (
        id, project_id, component_id, revision_code, revision_status,
        parameters_json, geometry_data_json, material_id, notes, created_by, created_at
      ) VALUES (?, ?, ?, 'Rev A', 'DRAFT', ?, ?, ?, 'Initial component revision', 'system', ?);
    `);
    for (const item of children) {
      const id = `comp-${randomUUID().slice(0, 10)}`;
      stmt.run(
        id,
        projectId,
        root.id,
        item.type,
        item.name,
        `CMP-${id.slice(5, 11).toUpperCase()}`,
        JSON.stringify(item.dim),
        matId,
        JSON.stringify(item.dim),
        JSON.stringify({}),
        item.order,
        now,
        now
      );
      revStmt.run(
        `crev-${randomUUID().slice(0, 12)}`,
        projectId,
        id,
        JSON.stringify(item.dim),
        JSON.stringify(item.dim),
        matId,
        now
      );
    }
    return this.getComponentsByProject(projectId);
  }

  public createComponent(
    projectId: string,
    input: {
      parentComponentId?: string | null;
      componentType: string;
      componentName: string;
      componentCode?: string | null;
      description?: string;
      activeRevision?: string;
      geometryData?: Record<string, any>;
      materialId?: string | null;
      dimensions?: Record<string, any>;
      configuration?: Record<string, any>;
      isVisible?: boolean;
    },
    userId = 'user-default-owner'
  ): ProjectComponentRecord {
    const now = new Date().toISOString();
    const id = `comp-${randomUUID().slice(0, 10)}`;
    const activeRevision = input.activeRevision?.trim() || 'Rev A';
    const maxOrder = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM project_components WHERE project_id = ?;')
      .get(projectId) as { m: number };

    if (input.parentComponentId) {
      const parent = this.db
        .prepare('SELECT id FROM project_components WHERE id = ? AND project_id = ? AND deleted_at IS NULL;')
        .get(input.parentComponentId, projectId);
      if (!parent) {
        throw new Error('Parent component does not belong to this project');
      }
    }

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO project_components (
            id, project_id, parent_component_id, component_type, component_name,
            component_code, description, active_revision, status,
            geometry_data, material_id, dimensions, configuration, sort_order, is_visible, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          id,
          projectId,
          input.parentComponentId || null,
          input.componentType,
          input.componentName.trim(),
          input.componentCode?.trim() || `CMP-${id.slice(5, 11).toUpperCase()}`,
          input.description || '',
          activeRevision,
          JSON.stringify(input.geometryData || {}),
          input.materialId || null,
          JSON.stringify(input.dimensions || {}),
          JSON.stringify(input.configuration || {}),
          (maxOrder?.m ?? 0) + 1,
          input.isVisible === false ? 0 : 1,
          now,
          now
        );

      this.db
        .prepare(
          `INSERT INTO component_revisions (
            id, project_id, component_id, revision_code, revision_status,
            parameters_json, geometry_data_json, material_id, notes, created_by, created_at
          ) VALUES (?, ?, ?, ?, 'DRAFT', ?, ?, ?, 'Initial component revision', ?, ?);`
        )
        .run(
          `crev-${randomUUID().slice(0, 12)}`,
          projectId,
          id,
          activeRevision,
          JSON.stringify(input.dimensions || {}),
          JSON.stringify(input.geometryData || {}),
          input.materialId || null,
          userId,
          now
        );

      recordAuditEvent(
        {
          userId,
          projectId,
          actionType: 'component_created',
          entityType: 'project_component',
          entityId: id,
          actionSummary: `Added component "${input.componentName}" (${input.componentType}, ${activeRevision})`,
        },
        this.db
      );
    });

    const row = this.db.prepare('SELECT * FROM project_components WHERE id = ?;').get(id) as any;
    return this.mapComponentRow(row);
  }

  public updateComponent(
    projectId: string,
    componentId: string,
    patch: Partial<{
      parentComponentId: string | null;
      componentName: string;
      componentType: string;
      geometryData: Record<string, any>;
      materialId: string | null;
      dimensions: Record<string, any>;
      configuration: Record<string, any>;
      sortOrder: number;
      isVisible: boolean;
    }>,
    userId = 'user-default-owner'
  ): ProjectComponentRecord {
    const row = this.db
      .prepare('SELECT * FROM project_components WHERE id = ? AND project_id = ?;')
      .get(componentId, projectId) as any;
    if (!row) {
      throw new Error('Component not found');
    }

    const existing = this.mapComponentRow(row);
    const now = new Date().toISOString();

    if (patch.parentComponentId && patch.parentComponentId === componentId) {
      throw new Error('A component cannot be its own parent');
    }

    const updated = {
      parentComponentId: patch.parentComponentId !== undefined ? patch.parentComponentId : existing.parentComponentId,
      componentType: patch.componentType ?? existing.componentType,
      componentName: patch.componentName?.trim() || existing.componentName,
      geometryData: patch.geometryData ?? existing.geometryData,
      materialId: patch.materialId !== undefined ? patch.materialId : existing.materialId,
      dimensions: patch.dimensions ?? existing.dimensions,
      configuration: patch.configuration ?? existing.configuration,
      sortOrder: patch.sortOrder !== undefined ? patch.sortOrder : existing.sortOrder,
      isVisible: patch.isVisible !== undefined ? patch.isVisible : existing.isVisible,
    };

    this.db
      .prepare(
        `UPDATE project_components SET
           parent_component_id = ?, component_type = ?, component_name = ?,
           geometry_data = ?, material_id = ?, dimensions = ?, configuration = ?,
           sort_order = ?, is_visible = ?, updated_at = ?
         WHERE id = ? AND project_id = ?;`
      )
      .run(
        updated.parentComponentId,
        updated.componentType,
        updated.componentName,
        JSON.stringify(updated.geometryData),
        updated.materialId,
        JSON.stringify(updated.dimensions),
        JSON.stringify(updated.configuration),
        updated.sortOrder,
        updated.isVisible ? 1 : 0,
        now,
        componentId,
        projectId
      );

    recordAuditEvent({
      userId,
      projectId,
      actionType: 'component_updated',
      entityType: 'project_component',
      entityId: componentId,
      actionSummary: `Updated component "${updated.componentName}"`,
    });

    return this.mapComponentRow(this.db.prepare('SELECT * FROM project_components WHERE id = ?;').get(componentId));
  }

  public deleteComponent(projectId: string, componentId: string, userId = 'user-default-owner'): void {
    const existing = this.db
      .prepare('SELECT * FROM project_components WHERE id = ? AND project_id = ?;')
      .get(componentId, projectId) as any;
    if (!existing) {
      throw new Error('Component not found');
    }

    const children = this.db
      .prepare('SELECT COUNT(*) as cnt FROM project_components WHERE parent_component_id = ? AND project_id = ?;')
      .get(componentId, projectId) as { cnt: number };
    if ((children?.cnt ?? 0) > 0) {
      throw new Error('Cannot delete component with dependent child components; remove or reparent children first');
    }

    this.db.prepare('DELETE FROM project_components WHERE id = ? AND project_id = ?;').run(componentId, projectId);
    recordAuditEvent({
      userId,
      projectId,
      actionType: 'component_deleted',
      entityType: 'project_component',
      entityId: componentId,
      actionSummary: `Deleted component "${existing.component_name}"`,
    });
  }

  public duplicateComponent(projectId: string, componentId: string, userId = 'user-default-owner'): ProjectComponentRecord {
    const row = this.db
      .prepare('SELECT * FROM project_components WHERE id = ? AND project_id = ?;')
      .get(componentId, projectId) as any;
    if (!row) throw new Error('Component not found');
    const src = this.mapComponentRow(row);
    return this.createComponent(
      projectId,
      {
        parentComponentId: src.parentComponentId,
        componentType: src.componentType,
        componentName: `${src.componentName} (Copy)`,
        geometryData: src.geometryData,
        materialId: src.materialId,
        dimensions: src.dimensions,
        configuration: src.configuration,
        isVisible: src.isVisible,
      },
      userId
    );
  }

  // ── Normalized Engineering Inputs ────────────────────────────────────────
  public getEngineeringInputs(projectId: string): EngineeringInputRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM engineering_inputs WHERE project_id = ? ORDER BY input_type ASC, parameter_name ASC;')
      .all(projectId) as any[];
    return rows.map((r) => {
      let val: any = r.parameter_value;
      try {
        val = JSON.parse(r.parameter_value);
      } catch {}
      return {
        id: r.id,
        projectId: r.project_id,
        projectVersionId: r.project_version_id || null,
        inputType: r.input_type,
        parameterName: r.parameter_name,
        parameterValue: val,
        unit: r.unit || '',
        source: r.source || 'user',
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    });
  }

  public upsertEngineeringInputs(
    projectId: string,
    inputs: Array<{ inputType: string; parameterName: string; parameterValue: any; unit?: string; source?: string; projectVersionId?: string }>,
    database: DatabaseSync = this.db
  ): EngineeringInputRecord[] {
    const now = new Date().toISOString();
    const stmt = database.prepare(`
      INSERT INTO engineering_inputs (
        id, project_id, project_version_id, input_type, parameter_name, parameter_value, unit, source, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, input_type, parameter_name) DO UPDATE SET
        parameter_value = excluded.parameter_value,
        unit = excluded.unit,
        source = excluded.source,
        project_version_id = COALESCE(excluded.project_version_id, engineering_inputs.project_version_id),
        updated_at = excluded.updated_at;
    `);

    for (const item of inputs) {
      stmt.run(
        `einp-${randomUUID().slice(0, 12)}`,
        projectId,
        item.projectVersionId || null,
        item.inputType,
        item.parameterName,
        JSON.stringify(item.parameterValue),
        item.unit || '',
        item.source || 'user',
        now,
        now
      );
    }

    return this.getEngineeringInputs(projectId);
  }

  public syncParametersToNormalizedInputs(projectId: string, params: Record<string, any>, source = 'workspace', database: DatabaseSync = this.db): void {
    const mapping: Array<{ inputType: string; name: string; val: any; unit: string }> = [];
    if (params.diameter !== undefined) mapping.push({ inputType: 'geometry', name: 'diameter', val: params.diameter, unit: 'mm' });
    if (params.length !== undefined) mapping.push({ inputType: 'geometry', name: 'length', val: params.length, unit: 'mm' });
    if (params.materialId !== undefined) mapping.push({ inputType: 'material', name: 'materialId', val: params.materialId, unit: '' });
    if (params.torque !== undefined) mapping.push({ inputType: 'loading', name: 'torque', val: params.torque, unit: 'N·m' });
    if (params.force !== undefined) mapping.push({ inputType: 'loading', name: 'force', val: params.force, unit: 'N' });
    if (params.rpm !== undefined) mapping.push({ inputType: 'loading', name: 'rpm', val: params.rpm, unit: 'RPM' });
    if (params.temperature !== undefined) mapping.push({ inputType: 'operating', name: 'temperature', val: params.temperature, unit: '°C' });
    if (params.safetyFactor !== undefined) mapping.push({ inputType: 'safety', name: 'safetyFactor', val: params.safetyFactor, unit: 'x' });
    if (params.criterion !== undefined) mapping.push({ inputType: 'safety', name: 'criterion', val: params.criterion, unit: '' });
    if (params.deflectionLimitRatio !== undefined) mapping.push({ inputType: 'safety', name: 'deflectionLimitRatio', val: params.deflectionLimitRatio, unit: 'ratio' });

    if (mapping.length > 0) {
      this.upsertEngineeringInputs(
        projectId,
        mapping.map((m) => ({ inputType: m.inputType, parameterName: m.name, parameterValue: m.val, unit: m.unit, source })),
        database
      );
    }
  }

  // ── CAD Models Persistence & Export ──────────────────────────────────────
  public saveCadExportArtifact(input: {
    projectId: string;
    format: 'step' | 'stl' | 'json';
    filename: string;
    content: Buffer | string;
    geometrySpec: Record<string, any>;
    projectVersionId?: string;
    userId?: string;
  }): { cadModelId: string; file: StoredFileRecord } {
    const buf = typeof input.content === 'string' ? Buffer.from(input.content, 'utf8') : input.content;
    const stored = fileStorageService.storeProjectFile({
      projectId: input.projectId,
      originalFilename: input.filename,
      buffer: buf,
      category: 'cad',
      uploadedBy: input.userId || 'user-default-owner',
      skipAudit: true,
    });

    const cadModelId = `cad-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO cad_models (id, project_id, project_version_id, model_format, geometry_spec, file_id, checksum, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        cadModelId,
        input.projectId,
        input.projectVersionId || null,
        input.format.toUpperCase(),
        JSON.stringify(input.geometrySpec),
        stored.id,
        stored.checksum,
        now,
        now
      );

    recordAuditEvent({
      userId: input.userId,
      projectId: input.projectId,
      actionType: 'cad_model_saved',
      entityType: 'cad_model',
      entityId: cadModelId,
      actionSummary: `Saved CAD ${input.format.toUpperCase()} export "${stored.originalFilename}"`,
      metadata: { fileId: stored.id, checksum: stored.checksum },
    });

    return { cadModelId, file: stored };
  }

  public addShaftSectionComponent(
    projectId: string,
    input: { sectionType: 'journal' | 'step' | 'hub' | 'seat'; diameterMm: number; lengthMm: number; position?: 'left' | 'mid' | 'right' },
    userId = 'user-default-owner'
  ): ProjectComponentRecord {
    const now = new Date().toISOString();
    const existing = this.getComponentsByProject(projectId);
    const parent = existing.find((c) => c.componentType === 'shaft_body') || existing[0] || null;
    const compId = `comp-${randomUUID().slice(0, 10)}`;
    const position = input.position || 'left';
    const labelMap: Record<string, string> = {
      journal: 'Shaft Bearing Journal',
      step: 'Stepped Shaft Section',
      hub: 'Drive Hub Seat',
      seat: 'Collar / Coupling Seat',
    };
    const compName = `${labelMap[input.sectionType] || input.sectionType} (${position})`;
    const dims = {
      diameterMm: input.diameterMm,
      lengthMm: input.lengthMm,
      position,
    };

    this.db
      .prepare(
        `INSERT INTO project_components (
          id, project_id, parent_component_id, component_type, component_name,
          geometry_data, material_id, dimensions, configuration, sort_order, is_visible, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?);`
      )
      .run(
        compId,
        projectId,
        parent?.id || null,
        `shaft_${input.sectionType}`,
        compName,
        JSON.stringify({ shape: 'cylinder', ...dims }),
        parent?.materialId || null,
        JSON.stringify(dims),
        JSON.stringify({ position, editable: true }),
        existing.length + 1,
        now,
        now
      );

    recordAuditEvent({
      userId,
      projectId,
      actionType: 'component_added',
      entityType: 'project_component',
      entityId: compId,
      actionSummary: `Added ${compName} (Dia ${input.diameterMm} mm x L ${input.lengthMm} mm)`,
      metadata: dims,
    });

    return this.mapComponentRow(
      this.db.prepare('SELECT * FROM project_components WHERE id = ?;').get(compId)
    );
  }

  public removeShaftFeatureComponent(
    projectId: string,
    featureType: string,
    userId = 'user-default-owner'
  ): { removed: boolean; removedComponent?: ProjectComponentRecord; reason?: string } {
    const existing = this.getComponentsByProject(projectId);
    const needle = featureType.toLowerCase();
    const match = existing.find(
      (c) =>
        c.componentType.toLowerCase().includes(needle) ||
        c.componentName.toLowerCase().includes(needle)
    );

    if (!match) {
      return {
        removed: false,
        reason: `Feature "${featureType}" is not defined on project "${projectId}".`,
      };
    }

    const res = this.db
      .prepare('DELETE FROM project_components WHERE id = ? AND project_id = ?;')
      .run(match.id, projectId);

    if (res.changes > 0) {
      recordAuditEvent({
        userId,
        projectId,
        actionType: 'component_removed',
        entityType: 'project_component',
        entityId: match.id,
        actionSummary: `Removed shaft feature "${match.componentName}" (${featureType})`,
      });
      return { removed: true, removedComponent: match };
    }

    return { removed: false, reason: 'No matching database record was deleted.' };
  }

  public getCadModels(projectId: string): any[] {
    const rows = this.db
      .prepare('SELECT * FROM cad_models WHERE project_id = ? ORDER BY updated_at DESC;')
      .all(projectId) as any[];
    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      projectVersionId: r.project_version_id,
      modelFormat: r.model_format,
      geometrySpec: r.geometry_spec ? JSON.parse(r.geometry_spec) : {},
      fileId: r.file_id,
      checksum: r.checksum,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  private mapComponentRow(row: any): ProjectComponentRecord {
    return {
      id: row.id,
      projectId: row.project_id,
      parentComponentId: row.parent_component_id || null,
      componentType: row.component_type,
      componentName: row.component_name,
      componentCode: row.component_code || null,
      description: row.description || '',
      activeRevision: row.active_revision || 'Rev A',
      status: row.status || 'active',
      geometryData: row.geometry_data ? JSON.parse(row.geometry_data) : {},
      materialId: row.material_id || null,
      dimensions: row.dimensions ? JSON.parse(row.dimensions) : {},
      configuration: row.configuration ? JSON.parse(row.configuration) : {},
      sortOrder: Number(row.sort_order ?? 0),
      isVisible: row.is_visible === 1,
      deletedAt: row.deleted_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

export const componentService = new ComponentService();
