import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { recordAuditEvent } from './auditService.js';

// ── Domain Errors ────────────────────────────────────────────────────────────

export class ResourceError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status = 400, code = 'RESOURCE_ERROR') {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
  }
}

export class ResourceValidationError extends ResourceError {
  constructor(message: string) {
    super(message, 400, 'VALIDATION_ERROR');
  }
}

export class ResourceForbiddenError extends ResourceError {
  constructor(message: string) {
    super(message, 403, 'FORBIDDEN');
  }
}

export class ResourceNotFoundError extends ResourceError {
  constructor(message: string) {
    super(message, 404, 'NOT_FOUND');
  }
}

export class ResourceConflictError extends ResourceError {
  constructor(message: string) {
    super(message, 409, 'CONFLICT');
  }
}

// ── Types & Interfaces ───────────────────────────────────────────────────────

export type SourceType =
  | 'manufacturer_spec'
  | 'standard_derived'
  | 'supplier_quotation'
  | 'engineer_entered'
  | 'demonstration'
  | 'unverified_estimate';

export type VerificationStatus =
  | 'verified'
  | 'unverified'
  | 'unconfigured'
  | 'superseded'
  | 'archived'
  | 'demonstration'
  | 'expired'
  | 'stale';

export interface ResourceActor {
  userId: string;
  role?: string;
  workspaceId?: string;
  workspaceIds?: string[];
}

export interface SpindleCurvePointInput {
  rpm: number;
  powerKw: number;
  torqueNm: number;
  dutyRating?: 'continuous' | 'intermittent_s6' | 'peak';
  gearRange?: string | null;
  sourceId?: string | null;
  notes?: string | null;
}

export interface MachineAxisLimitInput {
  axisName: string;
  axisType: 'linear' | 'rotary';
  minLimit: number;
  maxLimit: number;
  unit: string;
  maxFeedRate?: number | null;
  rapidRate?: number | null;
  positioningAccuracy?: string | null;
  repeatability?: string | null;
}

export interface MachineCreateInput {
  workspaceId?: string;
  manufacturer: string;
  model: string;
  machineCategory: '2_AXIS_LATHE' | 'TURNING_CENTER' | '3_AXIS_VMC' | '3_AXIS_HMC' | '4_AXIS_MC' | '5_AXIS_MC';
  controlledAxes: number;
  description?: string | null;
  controlSystem?: string | null;
  maxWorkpieceLengthMm?: number | null;
  maxWorkpieceWidthMm?: number | null;
  maxWorkpieceHeightMm?: number | null;
  xTravelMm?: number | null;
  yTravelMm?: number | null;
  zTravelMm?: number | null;
  maxTurningDiameterMm?: number | null;
  maxTurningLengthMm?: number | null;
  tableLengthMm?: number | null;
  tableWidthMm?: number | null;
  maxWorkpieceWeightKg?: number | null;
  spindleSpeedMinRpm: number;
  spindleSpeedMaxRpm: number;
  maxSpindlePowerKw: number;
  continuousSpindlePowerKw?: number | null;
  maxSpindleTorqueNm: number;
  toolChangerCapacity?: number;
  maxFeedRateMmMin?: number | null;
  rapidTraverseXMmMin?: number | null;
  rapidTraverseYMmMin?: number | null;
  rapidTraverseZMmMin?: number | null;
  workholdingCompatibility?: string[];
  coolantSystems?: string[];
  countryCode?: string | null;
  machineHourRateAmount?: number | null;
  machineHourRateCurrency?: string | null;
  machineStatus?: 'active' | 'maintenance' | 'inactive' | 'archived';
  sourceId?: string | null;
  sourceType?: SourceType;
  verificationStatus?: 'verified' | 'unverified' | 'unconfigured' | 'superseded' | 'archived';
  axesLimits?: MachineAxisLimitInput[];
  spindleCurve?: SpindleCurvePointInput[];
}

export interface ToolHolderInput {
  workspaceId?: string;
  manufacturer: string;
  model: string;
  holderType: string;
  spindleInterface: string;
  clampingDiameterMinMm?: number | null;
  clampingDiameterMaxMm?: number | null;
  gaugeLengthMm?: number | null;
  maxRpm?: number | null;
  coolantThrough?: boolean;
  sourceId?: string | null;
  sourceType?: SourceType;
  verificationStatus?: 'verified' | 'unverified' | 'unconfigured' | 'superseded' | 'archived';
}

export interface CuttingToolCompatibilityInput {
  materialId: string;
  isoGroup?: 'P' | 'M' | 'K' | 'N' | 'S' | 'H' | null;
  suitabilityRating?: 'primary' | 'secondary' | 'not_recommended';
  notes?: string | null;
}

export interface CuttingToolCreateInput {
  workspaceId?: string;
  manufacturer: string;
  model: string;
  toolType:
    | 'external_turning_insert'
    | 'internal_turning_tool'
    | 'grooving_tool'
    | 'threading_tool'
    | 'parting_tool'
    | 'boring_bar'
    | 'flat_end_mill'
    | 'ball_nose_end_mill'
    | 'bull_nose_end_mill'
    | 'face_mill'
    | 'roughing_cutter'
    | 'finishing_cutter'
    | 'twist_drill'
    | 'carbide_drill'
    | 'reamer'
    | 'tap'
    | 'boring_tool'
    | 'countersink';
  toolFamily: 'turning' | 'milling' | 'drilling_holemaking';
  isIndexableInsert?: boolean;
  holderId?: string | null;
  insertIsoDesignation?: string | null;
  cuttingMaterial: string;
  substrate?: string | null;
  coating?: string | null;
  diameterMm: number;
  fluteCount?: number | null;
  cuttingLengthMm?: number | null;
  overallLengthMm?: number | null;
  shankDiameterMm?: number | null;
  noseRadiusMm?: number | null;
  maxRpm?: number | null;
  recommendedApplication?: string | null;
  compatibleIsoGroups?: Array<'P' | 'M' | 'K' | 'N' | 'S' | 'H'>;
  recCuttingSpeedMinMMin?: number | null;
  recCuttingSpeedMaxMMin?: number | null;
  recFeedMin?: number | null;
  recFeedMax?: number | null;
  feedUnit: 'mm/rev' | 'mm/tooth';
  expectedToolLifeMin?: number | null;
  toolLifeConditions?: string | null;
  sourceId?: string | null;
  sourceType?: SourceType;
  verificationStatus?: 'verified' | 'unverified' | 'unconfigured' | 'superseded' | 'archived';
  revisionDate?: string | null;
  materialCompatibility?: CuttingToolCompatibilityInput[];
}

export interface CuttingParameterCreateInput {
  workspaceId?: string;
  materialId: string;
  toolId: string;
  operationId: string;
  machiningCondition: 'roughing' | 'semi_finishing' | 'finishing';
  cuttingSpeedMMin: number;
  cuttingSpeedMinMMin?: number | null;
  cuttingSpeedMaxMMin?: number | null;
  feedPerRevMm?: number | null;
  feedPerToothMm?: number | null;
  depthOfCutMm: number;
  widthOfCutMm?: number | null;
  recommendedCoolant?: string | null;
  expectedToolLifeMin?: number | null;
  applicableHardnessMinHb?: number | null;
  applicableHardnessMaxHb?: number | null;
  machineLimitations?: string | null;
  isReferenceOnly?: boolean;
  sourceId?: string | null;
  sourceType?: SourceType;
  verificationStatus?: 'verified' | 'unverified' | 'unconfigured' | 'superseded' | 'archived';
  confidenceLevel?: 'high' | 'medium' | 'low' | 'unverified';
  notes?: string | null;
}

export interface PricingRateUpsertInput {
  id?: string;
  profileId?: string;
  countryCode?: 'PK' | 'US' | 'DE' | 'CN' | 'AE';
  workspaceId?: string;
  rateCategory:
    | 'material'
    | 'labor_operator'
    | 'labor_engineering'
    | 'labor_setup'
    | 'machine_turning'
    | 'machine_milling'
    | 'machine_specific'
    | 'electricity'
    | 'tooling'
    | 'workholding_fixture'
    | 'heat_treatment'
    | 'surface_finishing'
    | 'transport'
    | 'scrap_recovery';
  itemKey: string;
  itemLabel: string;
  materialId?: string | null;
  machineId?: string | null;
  amount: number | null;
  currency?: string;
  unit: string;
  supplier?: string | null;
  effectiveDate?: string | null;
  expiryDate?: string | null;
  sourceId?: string | null;
  sourceType?: SourceType;
  verificationStatus?: 'verified' | 'unconfigured' | 'demonstration' | 'unverified' | 'expired';
  isDemonstration?: boolean;
  notes?: string | null;
  changeReason?: string | null;
}

export interface ExchangeRateUpsertInput {
  workspaceId?: string;
  fromCurrency: string;
  toCurrency: string;
  rate: number | null;
  effectiveDate: string;
  expiryDate?: string | null;
  sourceId?: string | null;
  sourceType?: SourceType;
  verificationStatus?: 'verified' | 'unconfigured' | 'unverified' | 'stale';
  notes?: string | null;
}

// ── Internal Utilities ───────────────────────────────────────────────────────

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function resolveActorWorkspaceId(actor?: ResourceActor, requestedWorkspaceId?: string | null): string {
  const allowed = actor?.workspaceIds || [];
  if (requestedWorkspaceId) {
    if (allowed.length > 0 && !allowed.includes(requestedWorkspaceId)) {
      throw new ResourceForbiddenError(
        `Access denied: workspace "${requestedWorkspaceId}" is outside your workspace memberships`
      );
    }
    return requestedWorkspaceId;
  }
  return actor?.workspaceId || allowed[0] || 'ws-default';
}

export function assertWorkspaceReadAccess(
  resourceWorkspaceId: string | null | undefined,
  actor?: ResourceActor,
  entityLabel = 'resource'
): void {
  if (!resourceWorkspaceId) return; // Global system/shared resource
  if (!actor || !actor.workspaceIds || actor.workspaceIds.length === 0) return;
  if (!actor.workspaceIds.includes(resourceWorkspaceId)) {
    throw new ResourceForbiddenError(`Access denied to ${entityLabel} belonging to another workspace`);
  }
}

export function assertMutableWorkspaceResource(
  row: { resource_origin?: string | null; workspace_id?: string | null },
  actor?: ResourceActor,
  entityLabel = 'resource'
): void {
  if (row.resource_origin === 'system') {
    throw new ResourceForbiddenError(
      `System-provided ${entityLabel} records are read-only reference specs; create a custom record instead`
    );
  }
  assertWorkspaceReadAccess(row.workspace_id, actor, entityLabel);
}

export function applyWorkspaceScopeClause(
  workspaceIds?: string[],
  columnAlias = 'workspace_id'
): { clause: string; params: any[] } {
  if (!workspaceIds || workspaceIds.length === 0) {
    return { clause: '1 = 1', params: [] };
  }
  const placeholders = workspaceIds.map(() => '?').join(', ');
  return {
    clause: `(${columnAlias} IS NULL OR ${columnAlias} IN (${placeholders}))`,
    params: [...workspaceIds],
  };
}

export function ensureSourceExists(database: DatabaseSync, sourceId?: string | null): void {
  if (!sourceId) return;
  const row = database.prepare('SELECT id FROM resource_sources WHERE id = ? LIMIT 1;').get(sourceId) as any;
  if (!row) {
    throw new ResourceValidationError(`Invalid sourceId "${sourceId}": source record does not exist`);
  }
}

export function recordResourceRevision(
  database: DatabaseSync,
  input: {
    entityType: string;
    entityId: string;
    changeType: 'created' | 'updated' | 'archived' | 'restored' | 'imported';
    snapshot: unknown;
    sourceId?: string | null;
    changedBy: string;
    notes?: string | null;
  }
): number {
  const row = database
    .prepare(
      'SELECT COALESCE(MAX(version_number), 0) AS maxVer FROM resource_revision_history WHERE entity_type = ? AND entity_id = ?;'
    )
    .get(input.entityType, input.entityId) as { maxVer: number };
  const nextVersion = Number(row?.maxVer || 0) + 1;

  database
    .prepare(
      `INSERT INTO resource_revision_history (
        id, entity_type, entity_id, version_number, change_type, snapshot_json,
        source_id, changed_by, changed_at, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    )
    .run(
      `rev-${randomUUID()}`,
      input.entityType,
      input.entityId,
      nextVersion,
      input.changeType,
      JSON.stringify(input.snapshot),
      input.sourceId || null,
      input.changedBy || 'user-default-owner',
      new Date().toISOString(),
      input.notes || null
    );

  return nextVersion;
}

function hydrateSourceSummary(database: DatabaseSync, sourceId?: string | null): any | null {
  if (!sourceId) return null;
  const row = database
    .prepare(
      `SELECT id, source_name, source_type, reference_url, document_id, publication_date, retrieval_date, conditions, verification_status
       FROM resource_sources WHERE id = ? LIMIT 1;`
    )
    .get(sourceId) as any;
  if (!row) return null;
  return {
    id: row.id,
    sourceName: row.source_name,
    sourceType: row.source_type,
    referenceUrl: row.reference_url,
    documentId: row.document_id,
    publicationDate: row.publication_date,
    retrievalDate: row.retrieval_date,
    conditions: row.conditions,
    verificationStatus: row.verification_status,
  };
}

function mapMachineRow(database: DatabaseSync, r: any, includeDetails = false): any {
  const base = {
    id: r.id,
    workspaceId: r.workspace_id || null,
    manufacturer: r.manufacturer,
    model: r.model,
    machineCategory: r.machine_category,
    controlledAxes: Number(r.controlled_axes),
    description: r.description || '',
    controlSystem: r.control_system || null,
    maxWorkpieceLengthMm: r.max_workpiece_length_mm ?? null,
    maxWorkpieceWidthMm: r.max_workpiece_width_mm ?? null,
    maxWorkpieceHeightMm: r.max_workpiece_height_mm ?? null,
    xTravelMm: r.x_travel_mm ?? null,
    yTravelMm: r.y_travel_mm ?? null,
    zTravelMm: r.z_travel_mm ?? null,
    maxTurningDiameterMm: r.max_turning_diameter_mm ?? null,
    maxTurningLengthMm: r.max_turning_length_mm ?? null,
    tableLengthMm: r.table_length_mm ?? null,
    tableWidthMm: r.table_width_mm ?? null,
    maxWorkpieceWeightKg: r.max_workpiece_weight_kg ?? null,
    spindleSpeedMinRpm: Number(r.spindle_speed_min_rpm),
    spindleSpeedMaxRpm: Number(r.spindle_speed_max_rpm),
    maxSpindlePowerKw: Number(r.max_spindle_power_kw),
    continuousSpindlePowerKw: r.continuous_spindle_power_kw ?? null,
    maxSpindleTorqueNm: Number(r.max_spindle_torque_nm),
    toolChangerCapacity: Number(r.tool_changer_capacity ?? 1),
    maxFeedRateMmMin: r.max_feed_rate_mm_min ?? null,
    rapidTraverseXMmMin: r.rapid_traverse_x_mm_min ?? null,
    rapidTraverseYMmMin: r.rapid_traverse_y_mm_min ?? null,
    rapidTraverseZMmMin: r.rapid_traverse_z_mm_min ?? null,
    workholdingCompatibility: safeJsonParse<string[]>(r.workholding_compatibility_json, []),
    coolantSystems: safeJsonParse<string[]>(r.coolant_systems_json, []),
    countryCode: r.country_code || null,
    machineHourRateAmount: r.machine_hour_rate_amount ?? null,
    machineHourRateCurrency: r.machine_hour_rate_currency || null,
    machineStatus: r.machine_status || 'active',
    isArchived: Boolean(r.is_archived),
    sourceId: r.source_id || null,
    sourceType: r.source_type || 'manufacturer_spec',
    verificationStatus: r.verification_status || 'verified',
    resourceOrigin: r.resource_origin || 'system',
    createdBy: r.created_by || 'system',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    source: hydrateSourceSummary(database, r.source_id),
  };

  if (!includeDetails) return base;

  const axesLimits = (
    database
      .prepare('SELECT * FROM machine_axes_limits WHERE machine_id = ? ORDER BY axis_name ASC;')
      .all(r.id) as any[]
  ).map((ax) => ({
    id: ax.id,
    axisName: ax.axis_name,
    axisType: ax.axis_type,
    minLimit: Number(ax.min_limit),
    maxLimit: Number(ax.max_limit),
    unit: ax.unit,
    maxFeedRate: ax.max_feed_rate ?? null,
    rapidRate: ax.rapid_rate ?? null,
    positioningAccuracy: ax.positioning_accuracy || null,
    repeatability: ax.repeatability || null,
  }));

  const spindleCurve = (
    database
      .prepare('SELECT * FROM machine_spindle_curves WHERE machine_id = ? ORDER BY rpm ASC, duty_rating ASC;')
      .all(r.id) as any[]
  ).map((pt) => ({
    id: pt.id,
    rpm: Number(pt.rpm),
    powerKw: Number(pt.power_kw),
    torqueNm: Number(pt.torque_nm),
    dutyRating: pt.duty_rating,
    gearRange: pt.gear_range || null,
    sourceId: pt.source_id || null,
    notes: pt.notes || null,
  }));

  return { ...base, axesLimits, spindleCurve };
}

function mapToolHolderRow(database: DatabaseSync, r: any): any {
  return {
    id: r.id,
    workspaceId: r.workspace_id || null,
    manufacturer: r.manufacturer,
    model: r.model,
    holderType: r.holder_type,
    spindleInterface: r.spindle_interface,
    clampingDiameterMinMm: r.clamping_diameter_min_mm ?? null,
    clampingDiameterMaxMm: r.clamping_diameter_max_mm ?? null,
    gaugeLengthMm: r.gauge_length_mm ?? null,
    maxRpm: r.max_rpm ?? null,
    coolantThrough: Boolean(r.coolant_through),
    sourceId: r.source_id || null,
    sourceType: r.source_type,
    verificationStatus: r.verification_status,
    resourceOrigin: r.resource_origin || 'system',
    isArchived: Boolean(r.is_archived),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    source: hydrateSourceSummary(database, r.source_id),
  };
}

function mapCuttingToolRow(database: DatabaseSync, r: any, includeDetails = false): any {
  const holderRow = r.holder_id
    ? (database.prepare('SELECT * FROM tool_holders WHERE id = ? LIMIT 1;').get(r.holder_id) as any)
    : null;

  const base = {
    id: r.id,
    workspaceId: r.workspace_id || null,
    manufacturer: r.manufacturer,
    model: r.model,
    toolType: r.tool_type,
    toolFamily: r.tool_family,
    isIndexableInsert: Boolean(r.is_indexable_insert),
    holderId: r.holder_id || null,
    holder: holderRow ? mapToolHolderRow(database, holderRow) : null,
    insertIsoDesignation: r.insert_iso_designation || null,
    cuttingMaterial: r.cutting_material,
    substrate: r.substrate || null,
    coating: r.coating || null,
    diameterMm: Number(r.diameter_mm),
    fluteCount: r.flute_count ?? null,
    cuttingLengthMm: r.cutting_length_mm ?? null,
    overallLengthMm: r.overall_length_mm ?? null,
    shankDiameterMm: r.shank_diameter_mm ?? null,
    noseRadiusMm: r.nose_radius_mm ?? null,
    maxRpm: r.max_rpm ?? null,
    recommendedApplication: r.recommended_application || null,
    compatibleIsoGroups: safeJsonParse<string[]>(r.compatible_iso_groups_json, []),
    recCuttingSpeedMinMMin: r.rec_cutting_speed_min_m_min ?? null,
    recCuttingSpeedMaxMMin: r.rec_cutting_speed_max_m_min ?? null,
    recFeedMin: r.rec_feed_min ?? null,
    recFeedMax: r.rec_feed_max ?? null,
    feedUnit: r.feed_unit,
    expectedToolLifeMin: r.expected_tool_life_min ?? null,
    toolLifeConditions: r.tool_life_conditions || null,
    sourceId: r.source_id || null,
    sourceType: r.source_type,
    verificationStatus: r.verification_status,
    revisionDate: r.revision_date || null,
    resourceOrigin: r.resource_origin || 'system',
    isArchived: Boolean(r.is_archived),
    createdBy: r.created_by || 'system',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    source: hydrateSourceSummary(database, r.source_id),
  };

  if (!includeDetails) return base;

  const materialCompatibility = (
    database
      .prepare(
        `SELECT tmc.*, m.name AS material_name, m.iso_material_group AS material_iso_group
         FROM tool_material_compatibility tmc
         LEFT JOIN materials_catalog m ON m.id = tmc.material_id
         WHERE tmc.tool_id = ?
         ORDER BY CASE tmc.suitability_rating WHEN 'primary' THEN 0 WHEN 'secondary' THEN 1 ELSE 2 END, m.name ASC;`
      )
      .all(r.id) as any[]
  ).map((c) => ({
    id: c.id,
    materialId: c.material_id,
    materialName: c.material_name || c.material_id,
    isoGroup: c.iso_group || c.material_iso_group || null,
    suitabilityRating: c.suitability_rating,
    notes: c.notes || null,
    verificationStatus: c.verification_status,
  }));

  return { ...base, materialCompatibility };
}

function mapPricingRateRow(database: DatabaseSync, r: any): any {
  const today = new Date().toISOString().slice(0, 10);
  const isExpired = Boolean(r.expiry_date && r.expiry_date < today);
  const effectiveStatus = isExpired && r.verification_status === 'verified' ? 'expired' : r.verification_status;
  return {
    id: r.id,
    profileId: r.profile_id,
    workspaceId: r.workspace_id || null,
    rateCategory: r.rate_category,
    itemKey: r.item_key,
    itemLabel: r.item_label,
    materialId: r.material_id || null,
    machineId: r.machine_id || null,
    amount: r.amount ?? null,
    currency: r.currency,
    unit: r.unit,
    countryCode: r.country_code,
    supplier: r.supplier || null,
    effectiveDate: r.effective_date || null,
    expiryDate: r.expiry_date || null,
    sourceId: r.source_id || null,
    sourceType: r.source_type,
    verificationStatus: effectiveStatus,
    isExpired,
    isConfigured: r.amount !== null && r.amount !== undefined && effectiveStatus !== 'unconfigured',
    isDemonstration: Boolean(r.is_demonstration),
    isActive: Boolean(r.is_active),
    notes: r.notes || null,
    createdBy: r.created_by || 'system',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    source: hydrateSourceSummary(database, r.source_id),
  };
}

// ── Domain Service ───────────────────────────────────────────────────────────

export class ManufacturingResourceService {
  private get db(): DatabaseSync {
    return getDb();
  }

  // ── 1. Data Sources & Revision History ─────────────────────────────────────

  public listSources(filters?: {
    sourceType?: string;
    verificationStatus?: string;
    workspaceIds?: string[];
  }): any[] {
    const scope = applyWorkspaceScopeClause(filters?.workspaceIds, 'workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (filters?.sourceType) {
      clauses.push('source_type = ?');
      params.push(filters.sourceType);
    }
    if (filters?.verificationStatus) {
      clauses.push('verification_status = ?');
      params.push(filters.verificationStatus);
    }

    const rows = this.db
      .prepare(`SELECT * FROM resource_sources WHERE ${clauses.join(' AND ')} ORDER BY source_type ASC, source_name ASC;`)
      .all(...params) as any[];

    return rows.map((r) => ({
      id: r.id,
      sourceName: r.source_name,
      sourceType: r.source_type,
      referenceUrl: r.reference_url || null,
      documentId: r.document_id || null,
      publicationDate: r.publication_date || null,
      retrievalDate: r.retrieval_date || null,
      conditions: r.conditions || null,
      verificationStatus: r.verification_status,
      notes: r.notes || null,
      workspaceId: r.workspace_id || null,
      createdBy: r.created_by || 'system',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public createSource(
    input: {
      sourceName: string;
      sourceType: SourceType;
      referenceUrl?: string | null;
      documentId?: string | null;
      publicationDate?: string | null;
      retrievalDate?: string | null;
      conditions?: string | null;
      verificationStatus?: 'verified' | 'unverified' | 'unconfigured' | 'superseded' | 'archived';
      notes?: string | null;
      workspaceId?: string;
    },
    actor: ResourceActor
  ): any {
    const id = `src-user-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const workspaceId = resolveActorWorkspaceId(actor, input.workspaceId);

    runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO resource_sources (
            id, source_name, source_type, reference_url, document_id, publication_date,
            retrieval_date, conditions, verification_status, notes, workspace_id, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          id,
          input.sourceName.trim(),
          input.sourceType,
          input.referenceUrl || null,
          input.documentId || null,
          input.publicationDate || null,
          input.retrievalDate || null,
          input.conditions || null,
          input.verificationStatus || 'verified',
          input.notes || null,
          workspaceId,
          actor.userId,
          now,
          now
        );

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'resource_source_created',
          entityType: 'resource_source',
          entityId: id,
          actionSummary: `Registered resource source "${input.sourceName.trim()}" (${input.sourceType})`,
        },
        this.db
      );
    });

    return this.listSources({ workspaceIds: [workspaceId] }).find((s) => s.id === id);
  }

  public getRevisionHistory(entityType: string, entityId: string): any[] {
    const rows = this.db
      .prepare(
        `SELECT r.*, s.source_name
         FROM resource_revision_history r
         LEFT JOIN resource_sources s ON s.id = r.source_id
         WHERE r.entity_type = ? AND r.entity_id = ?
         ORDER BY r.version_number DESC;`
      )
      .all(entityType, entityId) as any[];

    return rows.map((r) => ({
      id: r.id,
      entityType: r.entity_type,
      entityId: r.entity_id,
      versionNumber: Number(r.version_number),
      changeType: r.change_type,
      snapshot: safeJsonParse(r.snapshot_json, {}),
      sourceId: r.source_id || null,
      sourceName: r.source_name || null,
      changedBy: r.changed_by,
      changedAt: r.changed_at,
      notes: r.notes || null,
    }));
  }

  // ── 2. CNC Machines & Spindle Curve / Envelope Queries ─────────────────────

  public listMachines(filters?: {
    workspaceIds?: string[];
    category?: string;
    status?: string;
    search?: string;
    minPowerKw?: number;
    minSpindleRpm?: number;
    includeArchived?: boolean;
  }): any[] {
    const scope = applyWorkspaceScopeClause(filters?.workspaceIds, 'workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (!filters?.includeArchived) {
      clauses.push('is_archived = 0');
    }
    if (filters?.category) {
      clauses.push('machine_category = ?');
      params.push(filters.category);
    }
    if (filters?.status) {
      clauses.push('machine_status = ?');
      params.push(filters.status);
    }
    if (filters?.minPowerKw !== undefined) {
      clauses.push('max_spindle_power_kw >= ?');
      params.push(filters.minPowerKw);
    }
    if (filters?.minSpindleRpm !== undefined) {
      clauses.push('spindle_speed_max_rpm >= ?');
      params.push(filters.minSpindleRpm);
    }
    if (filters?.search?.trim()) {
      const q = `%${filters.search.trim()}%`;
      clauses.push('(manufacturer LIKE ? OR model LIKE ? OR control_system LIKE ? OR description LIKE ?)');
      params.push(q, q, q, q);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM cnc_machines WHERE ${clauses.join(' AND ')}
         ORDER BY CASE WHEN resource_origin = 'system' THEN 0 ELSE 1 END, manufacturer ASC, model ASC;`
      )
      .all(...params) as any[];

    return rows.map((r) => mapMachineRow(this.db, r, false));
  }

  public getMachineById(id: string, options?: { workspaceIds?: string[]; includeArchived?: boolean }): any | null {
    const row = this.db.prepare('SELECT * FROM cnc_machines WHERE id = ? LIMIT 1;').get(id) as any;
    if (!row) return null;
    assertWorkspaceReadAccess(row.workspace_id, { userId: 'reader', workspaceIds: options?.workspaceIds }, 'CNC machine');
    if (row.is_archived && !options?.includeArchived) {
      return null;
    }
    return mapMachineRow(this.db, row, true);
  }

  public getMachineCapabilityEnvelope(id: string, options?: { workspaceIds?: string[] }): any {
    const machine = this.getMachineById(id, { workspaceIds: options?.workspaceIds, includeArchived: false });
    if (!machine) {
      throw new ResourceNotFoundError(`CNC machine "${id}" not found`);
    }
    return {
      machineId: machine.id,
      manufacturer: machine.manufacturer,
      model: machine.model,
      machineCategory: machine.machineCategory,
      controlledAxes: machine.controlledAxes,
      envelopeMm: {
        xTravelMm: machine.xTravelMm,
        yTravelMm: machine.yTravelMm,
        zTravelMm: machine.zTravelMm,
        maxWorkpieceLengthMm: machine.maxWorkpieceLengthMm,
        maxWorkpieceWidthMm: machine.maxWorkpieceWidthMm,
        maxWorkpieceHeightMm: machine.maxWorkpieceHeightMm,
        maxTurningDiameterMm: machine.maxTurningDiameterMm,
        maxTurningLengthMm: machine.maxTurningLengthMm,
        maxWorkpieceWeightKg: machine.maxWorkpieceWeightKg,
      },
      spindleSummary: {
        minRpm: machine.spindleSpeedMinRpm,
        maxRpm: machine.spindleSpeedMaxRpm,
        peakPowerKw: machine.maxSpindlePowerKw,
        continuousPowerKw: machine.continuousSpindlePowerKw,
        peakTorqueNm: machine.maxSpindleTorqueNm,
      },
      axesLimits: machine.axesLimits,
      spindleCurve: machine.spindleCurve,
      workholdingCompatibility: machine.workholdingCompatibility,
      coolantSystems: machine.coolantSystems,
      source: machine.source,
    };
  }

  public createMachine(input: MachineCreateInput, actor: ResourceActor): any {
    if (input.spindleSpeedMaxRpm < input.spindleSpeedMinRpm) {
      throw new ResourceValidationError('spindleSpeedMaxRpm must be greater than or equal to spindleSpeedMinRpm');
    }
    if (input.maxSpindlePowerKw <= 0 || input.maxSpindleTorqueNm <= 0) {
      throw new ResourceValidationError('maxSpindlePowerKw and maxSpindleTorqueNm must be strictly positive');
    }
    const workspaceId = resolveActorWorkspaceId(actor, input.workspaceId);
    const id = `mach-user-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    runInTransaction(() => {
      ensureSourceExists(this.db, input.sourceId);

      this.db
        .prepare(
          `INSERT INTO cnc_machines (
            id, workspace_id, manufacturer, model, machine_category, controlled_axes,
            description, control_system, max_workpiece_length_mm, max_workpiece_width_mm,
            max_workpiece_height_mm, x_travel_mm, y_travel_mm, z_travel_mm,
            max_turning_diameter_mm, max_turning_length_mm, table_length_mm, table_width_mm,
            max_workpiece_weight_kg, spindle_speed_min_rpm, spindle_speed_max_rpm,
            max_spindle_power_kw, continuous_spindle_power_kw, max_spindle_torque_nm,
            tool_changer_capacity, max_feed_rate_mm_min, rapid_traverse_x_mm_min,
            rapid_traverse_y_mm_min, rapid_traverse_z_mm_min, workholding_compatibility_json,
            coolant_systems_json, country_code, machine_hour_rate_amount,
            machine_hour_rate_currency, machine_status, is_archived, source_id, source_type,
            verification_status, resource_origin, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'user', ?, ?, ?);`
        )
        .run(
          id,
          workspaceId,
          input.manufacturer.trim(),
          input.model.trim(),
          input.machineCategory,
          input.controlledAxes,
          input.description ?? null,
          input.controlSystem ?? null,
          input.maxWorkpieceLengthMm ?? null,
          input.maxWorkpieceWidthMm ?? null,
          input.maxWorkpieceHeightMm ?? null,
          input.xTravelMm ?? null,
          input.yTravelMm ?? null,
          input.zTravelMm ?? null,
          input.maxTurningDiameterMm ?? null,
          input.maxTurningLengthMm ?? null,
          input.tableLengthMm ?? null,
          input.tableWidthMm ?? null,
          input.maxWorkpieceWeightKg ?? null,
          input.spindleSpeedMinRpm,
          input.spindleSpeedMaxRpm,
          input.maxSpindlePowerKw,
          input.continuousSpindlePowerKw ?? null,
          input.maxSpindleTorqueNm,
          input.toolChangerCapacity ?? 1,
          input.maxFeedRateMmMin ?? null,
          input.rapidTraverseXMmMin ?? null,
          input.rapidTraverseYMmMin ?? null,
          input.rapidTraverseZMmMin ?? null,
          JSON.stringify(input.workholdingCompatibility ?? []),
          JSON.stringify(input.coolantSystems ?? []),
          input.countryCode ?? null,
          input.machineHourRateAmount ?? null,
          input.machineHourRateCurrency ?? null,
          input.machineStatus ?? 'active',
          input.sourceId ?? null,
          input.sourceType ?? 'engineer_entered',
          input.verificationStatus ?? (input.sourceId ? 'verified' : 'unverified'),
          actor.userId,
          now,
          now
        );

      this.replaceMachineChildRecords(this.db, id, input.axesLimits, input.spindleCurve);

      const snapshot = mapMachineRow(this.db, this.db.prepare('SELECT * FROM cnc_machines WHERE id = ?;').get(id), true);
      recordResourceRevision(this.db, {
        entityType: 'cnc_machine',
        entityId: id,
        changeType: 'created',
        snapshot,
        sourceId: input.sourceId ?? null,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'cnc_machine_created',
          entityType: 'cnc_machine',
          entityId: id,
          actionSummary: `Added CNC machine "${input.manufacturer.trim()} ${input.model.trim()}" (${input.machineCategory})`,
        },
        this.db
      );
    });

    return this.getMachineById(id, { workspaceIds: actor.workspaceIds });
  }

  public updateMachine(id: string, patch: Partial<MachineCreateInput>, actor: ResourceActor): any {
    const existing = this.db.prepare('SELECT * FROM cnc_machines WHERE id = ? LIMIT 1;').get(id) as any;
    if (!existing) throw new ResourceNotFoundError(`CNC machine "${id}" not found`);
    assertMutableWorkspaceResource(existing, actor, 'CNC machine');
    if (existing.is_archived) {
      throw new ResourceConflictError('Archived CNC machine cannot be edited directly; restore it first');
    }

    const minRpm = patch.spindleSpeedMinRpm ?? existing.spindle_speed_min_rpm;
    const maxRpm = patch.spindleSpeedMaxRpm ?? existing.spindle_speed_max_rpm;
    if (maxRpm < minRpm) {
      throw new ResourceValidationError('spindleSpeedMaxRpm must be greater than or equal to spindleSpeedMinRpm');
    }

    const now = new Date().toISOString();

    runInTransaction(() => {
      if (patch.sourceId !== undefined) ensureSourceExists(this.db, patch.sourceId);

      this.db
        .prepare(
          `UPDATE cnc_machines SET
            manufacturer = COALESCE(?, manufacturer),
            model = COALESCE(?, model),
            machine_category = COALESCE(?, machine_category),
            controlled_axes = COALESCE(?, controlled_axes),
            description = ?,
            control_system = ?,
            max_workpiece_length_mm = ?,
            max_workpiece_width_mm = ?,
            max_workpiece_height_mm = ?,
            x_travel_mm = ?,
            y_travel_mm = ?,
            z_travel_mm = ?,
            max_turning_diameter_mm = ?,
            max_turning_length_mm = ?,
            table_length_mm = ?,
            table_width_mm = ?,
            max_workpiece_weight_kg = ?,
            spindle_speed_min_rpm = ?,
            spindle_speed_max_rpm = ?,
            max_spindle_power_kw = COALESCE(?, max_spindle_power_kw),
            continuous_spindle_power_kw = ?,
            max_spindle_torque_nm = COALESCE(?, max_spindle_torque_nm),
            tool_changer_capacity = COALESCE(?, tool_changer_capacity),
            max_feed_rate_mm_min = ?,
            rapid_traverse_x_mm_min = ?,
            rapid_traverse_y_mm_min = ?,
            rapid_traverse_z_mm_min = ?,
            workholding_compatibility_json = ?,
            coolant_systems_json = ?,
            machine_status = COALESCE(?, machine_status),
            source_id = ?,
            source_type = COALESCE(?, source_type),
            verification_status = COALESCE(?, verification_status),
            updated_at = ?
           WHERE id = ?;`
        )
        .run(
          patch.manufacturer?.trim() ?? null,
          patch.model?.trim() ?? null,
          patch.machineCategory ?? null,
          patch.controlledAxes ?? null,
          patch.description !== undefined ? patch.description : existing.description,
          patch.controlSystem !== undefined ? patch.controlSystem : existing.control_system,
          patch.maxWorkpieceLengthMm !== undefined ? patch.maxWorkpieceLengthMm : existing.max_workpiece_length_mm,
          patch.maxWorkpieceWidthMm !== undefined ? patch.maxWorkpieceWidthMm : existing.max_workpiece_width_mm,
          patch.maxWorkpieceHeightMm !== undefined ? patch.maxWorkpieceHeightMm : existing.max_workpiece_height_mm,
          patch.xTravelMm !== undefined ? patch.xTravelMm : existing.x_travel_mm,
          patch.yTravelMm !== undefined ? patch.yTravelMm : existing.y_travel_mm,
          patch.zTravelMm !== undefined ? patch.zTravelMm : existing.z_travel_mm,
          patch.maxTurningDiameterMm !== undefined ? patch.maxTurningDiameterMm : existing.max_turning_diameter_mm,
          patch.maxTurningLengthMm !== undefined ? patch.maxTurningLengthMm : existing.max_turning_length_mm,
          patch.tableLengthMm !== undefined ? patch.tableLengthMm : existing.table_length_mm,
          patch.tableWidthMm !== undefined ? patch.tableWidthMm : existing.table_width_mm,
          patch.maxWorkpieceWeightKg !== undefined ? patch.maxWorkpieceWeightKg : existing.max_workpiece_weight_kg,
          minRpm,
          maxRpm,
          patch.maxSpindlePowerKw ?? null,
          patch.continuousSpindlePowerKw !== undefined
            ? patch.continuousSpindlePowerKw
            : existing.continuous_spindle_power_kw,
          patch.maxSpindleTorqueNm ?? null,
          patch.toolChangerCapacity ?? null,
          patch.maxFeedRateMmMin !== undefined ? patch.maxFeedRateMmMin : existing.max_feed_rate_mm_min,
          patch.rapidTraverseXMmMin !== undefined ? patch.rapidTraverseXMmMin : existing.rapid_traverse_x_mm_min,
          patch.rapidTraverseYMmMin !== undefined ? patch.rapidTraverseYMmMin : existing.rapid_traverse_y_mm_min,
          patch.rapidTraverseZMmMin !== undefined ? patch.rapidTraverseZMmMin : existing.rapid_traverse_z_mm_min,
          patch.workholdingCompatibility !== undefined
            ? JSON.stringify(patch.workholdingCompatibility)
            : existing.workholding_compatibility_json,
          patch.coolantSystems !== undefined ? JSON.stringify(patch.coolantSystems) : existing.coolant_systems_json,
          patch.machineStatus ?? null,
          patch.sourceId !== undefined ? patch.sourceId : existing.source_id,
          patch.sourceType ?? null,
          patch.verificationStatus ?? null,
          now,
          id
        );

      if (patch.axesLimits !== undefined) {
        this.db.prepare('DELETE FROM machine_axes_limits WHERE machine_id = ?;').run(id);
        this.replaceMachineChildRecords(this.db, id, patch.axesLimits, undefined);
      }
      if (patch.spindleCurve !== undefined) {
        this.db.prepare('DELETE FROM machine_spindle_curves WHERE machine_id = ?;').run(id);
        this.replaceMachineChildRecords(this.db, id, undefined, patch.spindleCurve);
      }

      const snapshot = mapMachineRow(this.db, this.db.prepare('SELECT * FROM cnc_machines WHERE id = ?;').get(id), true);
      recordResourceRevision(this.db, {
        entityType: 'cnc_machine',
        entityId: id,
        changeType: 'updated',
        snapshot,
        sourceId: snapshot.sourceId,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'cnc_machine_updated',
          entityType: 'cnc_machine',
          entityId: id,
          actionSummary: `Updated CNC machine "${snapshot.manufacturer} ${snapshot.model}"`,
        },
        this.db
      );
    });

    return this.getMachineById(id, { workspaceIds: actor.workspaceIds });
  }

  public archiveMachine(id: string, archived: boolean, actor: ResourceActor): any {
    const existing = this.db.prepare('SELECT * FROM cnc_machines WHERE id = ? LIMIT 1;').get(id) as any;
    if (!existing) throw new ResourceNotFoundError(`CNC machine "${id}" not found`);
    assertMutableWorkspaceResource(existing, actor, 'CNC machine');
    const now = new Date().toISOString();

    runInTransaction(() => {
      this.db
        .prepare('UPDATE cnc_machines SET is_archived = ?, machine_status = ?, updated_at = ? WHERE id = ?;')
        .run(archived ? 1 : 0, archived ? 'archived' : 'active', now, id);

      const snapshot = mapMachineRow(this.db, this.db.prepare('SELECT * FROM cnc_machines WHERE id = ?;').get(id), true);
      recordResourceRevision(this.db, {
        entityType: 'cnc_machine',
        entityId: id,
        changeType: archived ? 'archived' : 'restored',
        snapshot,
        sourceId: existing.source_id,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: archived ? 'cnc_machine_archived' : 'cnc_machine_restored',
          entityType: 'cnc_machine',
          entityId: id,
          actionSummary: `${archived ? 'Archived' : 'Restored'} CNC machine "${existing.manufacturer} ${existing.model}"`,
        },
        this.db
      );
    });

    return this.getMachineById(id, { workspaceIds: actor.workspaceIds, includeArchived: true });
  }

  private replaceMachineChildRecords(
    database: DatabaseSync,
    machineId: string,
    axesLimits?: MachineAxisLimitInput[],
    spindleCurve?: SpindleCurvePointInput[]
  ): void {
    if (axesLimits && axesLimits.length > 0) {
      const insertAxis = database.prepare(
        `INSERT INTO machine_axes_limits (
          id, machine_id, axis_name, axis_type, min_limit, max_limit, unit,
          max_feed_rate, rapid_rate, positioning_accuracy, repeatability
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      );
      for (const ax of axesLimits) {
        if (ax.maxLimit < ax.minLimit) {
          throw new ResourceValidationError(`Axis "${ax.axisName}": maxLimit must be >= minLimit`);
        }
        insertAxis.run(
          `ax-${randomUUID().slice(0, 8)}`,
          machineId,
          ax.axisName.trim(),
          ax.axisType,
          ax.minLimit,
          ax.maxLimit,
          ax.unit,
          ax.maxFeedRate ?? null,
          ax.rapidRate ?? null,
          ax.positioningAccuracy ?? null,
          ax.repeatability ?? null
        );
      }
    }

    if (spindleCurve && spindleCurve.length > 0) {
      const insertCurve = database.prepare(
        `INSERT INTO machine_spindle_curves (
          id, machine_id, rpm, power_kw, torque_nm, duty_rating, gear_range, source_id, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
      );
      for (const pt of spindleCurve) {
        if (pt.rpm < 0 || pt.powerKw < 0 || pt.torqueNm < 0) {
          throw new ResourceValidationError('Spindle curve points must have non-negative rpm, powerKw, and torqueNm');
        }
        if (pt.sourceId) ensureSourceExists(database, pt.sourceId);
        insertCurve.run(
          `sc-${randomUUID().slice(0, 8)}`,
          machineId,
          Math.round(pt.rpm),
          pt.powerKw,
          pt.torqueNm,
          pt.dutyRating || 'continuous',
          pt.gearRange ?? null,
          pt.sourceId ?? null,
          pt.notes ?? null
        );
      }
    }
  }

  // ── 3. Tool Holders, Cutting Tools & Compatibility ─────────────────────────

  public listToolHolders(filters?: {
    workspaceIds?: string[];
    spindleInterface?: string;
    search?: string;
    includeArchived?: boolean;
  }): any[] {
    const scope = applyWorkspaceScopeClause(filters?.workspaceIds, 'workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (!filters?.includeArchived) clauses.push('is_archived = 0');
    if (filters?.spindleInterface) {
      clauses.push('spindle_interface = ?');
      params.push(filters.spindleInterface);
    }
    if (filters?.search?.trim()) {
      const q = `%${filters.search.trim()}%`;
      clauses.push('(manufacturer LIKE ? OR model LIKE ? OR holder_type LIKE ? OR spindle_interface LIKE ?)');
      params.push(q, q, q, q);
    }

    const rows = this.db
      .prepare(`SELECT * FROM tool_holders WHERE ${clauses.join(' AND ')} ORDER BY manufacturer ASC, model ASC;`)
      .all(...params) as any[];
    return rows.map((r) => mapToolHolderRow(this.db, r));
  }

  public createToolHolder(input: ToolHolderInput, actor: ResourceActor): any {
    const workspaceId = resolveActorWorkspaceId(actor, input.workspaceId);
    const id = `holder-user-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    runInTransaction(() => {
      ensureSourceExists(this.db, input.sourceId);
      this.db
        .prepare(
          `INSERT INTO tool_holders (
            id, workspace_id, manufacturer, model, holder_type, spindle_interface,
            clamping_diameter_min_mm, clamping_diameter_max_mm, gauge_length_mm, max_rpm,
            coolant_through, source_id, source_type, verification_status, resource_origin,
            is_archived, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user', 0, ?, ?);`
        )
        .run(
          id,
          workspaceId,
          input.manufacturer.trim(),
          input.model.trim(),
          input.holderType.trim(),
          input.spindleInterface.trim(),
          input.clampingDiameterMinMm ?? null,
          input.clampingDiameterMaxMm ?? null,
          input.gaugeLengthMm ?? null,
          input.maxRpm ?? null,
          input.coolantThrough ? 1 : 0,
          input.sourceId ?? null,
          input.sourceType ?? 'engineer_entered',
          input.verificationStatus ?? (input.sourceId ? 'verified' : 'unverified'),
          now,
          now
        );

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'tool_holder_created',
          entityType: 'tool_holder',
          entityId: id,
          actionSummary: `Added tool holder "${input.manufacturer.trim()} ${input.model.trim()}" (${input.spindleInterface})`,
        },
        this.db
      );
    });

    return mapToolHolderRow(this.db, this.db.prepare('SELECT * FROM tool_holders WHERE id = ?;').get(id));
  }

  public listCuttingTools(filters?: {
    workspaceIds?: string[];
    toolFamily?: string;
    toolType?: string;
    isoGroup?: string;
    coating?: string;
    search?: string;
    includeArchived?: boolean;
  }): any[] {
    const scope = applyWorkspaceScopeClause(filters?.workspaceIds, 'workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (!filters?.includeArchived) clauses.push('is_archived = 0');
    if (filters?.toolFamily) {
      clauses.push('tool_family = ?');
      params.push(filters.toolFamily);
    }
    if (filters?.toolType) {
      clauses.push('tool_type = ?');
      params.push(filters.toolType);
    }
    if (filters?.coating) {
      clauses.push('coating LIKE ?');
      params.push(`%${filters.coating.trim()}%`);
    }
    if (filters?.isoGroup) {
      clauses.push('compatible_iso_groups_json LIKE ?');
      params.push(`%"${filters.isoGroup.toUpperCase()}"%`);
    }
    if (filters?.search?.trim()) {
      const q = `%${filters.search.trim()}%`;
      clauses.push(
        '(manufacturer LIKE ? OR model LIKE ? OR insert_iso_designation LIKE ? OR cutting_material LIKE ? OR coating LIKE ?)'
      );
      params.push(q, q, q, q, q);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM cutting_tools WHERE ${clauses.join(' AND ')}
         ORDER BY CASE WHEN resource_origin = 'system' THEN 0 ELSE 1 END, tool_family ASC, diameter_mm ASC, model ASC;`
      )
      .all(...params) as any[];

    return rows.map((r) => mapCuttingToolRow(this.db, r, false));
  }

  public getCuttingToolById(id: string, options?: { workspaceIds?: string[]; includeArchived?: boolean }): any | null {
    const row = this.db.prepare('SELECT * FROM cutting_tools WHERE id = ? LIMIT 1;').get(id) as any;
    if (!row) return null;
    assertWorkspaceReadAccess(row.workspace_id, { userId: 'reader', workspaceIds: options?.workspaceIds }, 'cutting tool');
    if (row.is_archived && !options?.includeArchived) return null;
    return mapCuttingToolRow(this.db, row, true);
  }

  public getCompatibleToolsForMaterial(
    materialId: string,
    options?: { workspaceIds?: string[]; toolFamily?: string }
  ): any {
    const mat = this.db.prepare('SELECT id, name, iso_material_group FROM materials_catalog WHERE id = ? LIMIT 1;').get(materialId) as any;
    if (!mat) {
      throw new ResourceNotFoundError(`Material "${materialId}" not found`);
    }
    const tools = this.listCuttingTools({
      workspaceIds: options?.workspaceIds,
      toolFamily: options?.toolFamily,
      includeArchived: false,
    });

    const explicitCompat = new Map<string, any>();
    const compatRows = this.db
      .prepare('SELECT * FROM tool_material_compatibility WHERE material_id = ?;')
      .all(materialId) as any[];
    for (const c of compatRows) {
      explicitCompat.set(c.tool_id, c);
    }

    const matIso = mat.iso_material_group || null;
    const matched = tools
      .map((tool) => {
        const compat = explicitCompat.get(tool.id);
        if (compat?.suitability_rating === 'not_recommended') return null;
        const isoMatch = matIso ? tool.compatibleIsoGroups.includes(matIso) : false;
        if (!compat && !isoMatch) return null;
        const suitabilityRating = compat?.suitability_rating || (isoMatch ? 'iso_group_match' : 'secondary');
        return {
          ...tool,
          suitabilityRating,
          compatibilityNotes: compat?.notes || (isoMatch ? `Compatible with ISO Group ${matIso}` : null),
        };
      })
      .filter(Boolean)
      .sort((a: any, b: any) => {
        const rank: Record<string, number> = { primary: 0, iso_group_match: 1, secondary: 2 };
        return (rank[a.suitabilityRating] ?? 9) - (rank[b.suitabilityRating] ?? 9);
      });

    return {
      materialId: mat.id,
      materialName: mat.name,
      isoMaterialGroup: matIso,
      compatibleTools: matched,
    };
  }

  public createCuttingTool(input: CuttingToolCreateInput, actor: ResourceActor): any {
    if (input.diameterMm <= 0) {
      throw new ResourceValidationError('Cutting tool diameterMm must be strictly positive');
    }
    if (input.toolFamily === 'milling' && input.feedUnit !== 'mm/tooth') {
      throw new ResourceValidationError('Milling cutters require feedUnit = "mm/tooth"');
    }
    if (input.toolFamily !== 'milling' && input.feedUnit !== 'mm/rev') {
      throw new ResourceValidationError('Turning and holemaking tools require feedUnit = "mm/rev"');
    }
    if (
      input.recCuttingSpeedMinMMin != null &&
      input.recCuttingSpeedMaxMMin != null &&
      input.recCuttingSpeedMaxMMin < input.recCuttingSpeedMinMMin
    ) {
      throw new ResourceValidationError('recCuttingSpeedMaxMMin must be >= recCuttingSpeedMinMMin');
    }
    if (input.recFeedMin != null && input.recFeedMax != null && input.recFeedMax < input.recFeedMin) {
      throw new ResourceValidationError('recFeedMax must be >= recFeedMin');
    }

    const workspaceId = resolveActorWorkspaceId(actor, input.workspaceId);
    const id = `tool-user-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    runInTransaction(() => {
      ensureSourceExists(this.db, input.sourceId);
      if (input.holderId) {
        const h = this.db.prepare('SELECT id FROM tool_holders WHERE id = ? LIMIT 1;').get(input.holderId);
        if (!h) throw new ResourceValidationError(`Invalid holderId "${input.holderId}": tool holder does not exist`);
      }

      this.db
        .prepare(
          `INSERT INTO cutting_tools (
            id, workspace_id, manufacturer, model, tool_type, tool_family,
            is_indexable_insert, holder_id, insert_iso_designation, cutting_material,
            substrate, coating, diameter_mm, flute_count, cutting_length_mm,
            overall_length_mm, shank_diameter_mm, nose_radius_mm, max_rpm,
            recommended_application, compatible_iso_groups_json,
            rec_cutting_speed_min_m_min, rec_cutting_speed_max_m_min,
            rec_feed_min, rec_feed_max, feed_unit, expected_tool_life_min,
            tool_life_conditions, source_id, source_type, verification_status,
            revision_date, resource_origin, is_archived, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user', 0, ?, ?, ?);`
        )
        .run(
          id,
          workspaceId,
          input.manufacturer.trim(),
          input.model.trim(),
          input.toolType,
          input.toolFamily,
          input.isIndexableInsert ? 1 : 0,
          input.holderId ?? null,
          input.insertIsoDesignation ?? null,
          input.cuttingMaterial.trim(),
          input.substrate ?? null,
          input.coating ?? null,
          input.diameterMm,
          input.fluteCount ?? null,
          input.cuttingLengthMm ?? null,
          input.overallLengthMm ?? null,
          input.shankDiameterMm ?? null,
          input.noseRadiusMm ?? null,
          input.maxRpm ?? null,
          input.recommendedApplication ?? null,
          JSON.stringify(input.compatibleIsoGroups ?? []),
          input.recCuttingSpeedMinMMin ?? null,
          input.recCuttingSpeedMaxMMin ?? null,
          input.recFeedMin ?? null,
          input.recFeedMax ?? null,
          input.feedUnit,
          input.expectedToolLifeMin ?? null,
          input.toolLifeConditions ?? null,
          input.sourceId ?? null,
          input.sourceType ?? 'engineer_entered',
          input.verificationStatus ?? (input.sourceId ? 'verified' : 'unverified'),
          input.revisionDate ?? now.slice(0, 10),
          actor.userId,
          now,
          now
        );

      if (input.materialCompatibility?.length) {
        const insertCompat = this.db.prepare(
          `INSERT INTO tool_material_compatibility (
            id, tool_id, material_id, iso_group, suitability_rating, notes, source_id, verification_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`
        );
        for (const mc of input.materialCompatibility) {
          const mat = this.db.prepare('SELECT id, iso_material_group FROM materials_catalog WHERE id = ?;').get(mc.materialId) as any;
          if (!mat) throw new ResourceValidationError(`Invalid materialId "${mc.materialId}" in materialCompatibility`);
          insertCompat.run(
            `tmc-${randomUUID().slice(0, 8)}`,
            id,
            mc.materialId,
            mc.isoGroup || mat.iso_material_group || null,
            mc.suitabilityRating || 'primary',
            mc.notes ?? null,
            input.sourceId ?? null,
            input.verificationStatus ?? 'verified'
          );
        }
      }

      const snapshot = mapCuttingToolRow(this.db, this.db.prepare('SELECT * FROM cutting_tools WHERE id = ?;').get(id), true);
      recordResourceRevision(this.db, {
        entityType: 'cutting_tool',
        entityId: id,
        changeType: 'created',
        snapshot,
        sourceId: input.sourceId ?? null,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'cutting_tool_created',
          entityType: 'cutting_tool',
          entityId: id,
          actionSummary: `Added cutting tool "${input.manufacturer.trim()} ${input.model.trim()}" (Ø${input.diameterMm} mm)`,
        },
        this.db
      );
    });

    return this.getCuttingToolById(id, { workspaceIds: actor.workspaceIds });
  }

  public updateCuttingTool(id: string, patch: Partial<CuttingToolCreateInput>, actor: ResourceActor): any {
    const existing = this.db.prepare('SELECT * FROM cutting_tools WHERE id = ? LIMIT 1;').get(id) as any;
    if (!existing) throw new ResourceNotFoundError(`Cutting tool "${id}" not found`);
    assertMutableWorkspaceResource(existing, actor, 'cutting tool');
    if (existing.is_archived) {
      throw new ResourceConflictError('Archived cutting tool cannot be edited directly; restore it first');
    }

    const nextFamily = patch.toolFamily ?? existing.tool_family;
    const nextFeedUnit = patch.feedUnit ?? existing.feed_unit;
    if (nextFamily === 'milling' && nextFeedUnit !== 'mm/tooth') {
      throw new ResourceValidationError('Milling cutters require feedUnit = "mm/tooth"');
    }
    if (nextFamily !== 'milling' && nextFeedUnit !== 'mm/rev') {
      throw new ResourceValidationError('Turning and holemaking tools require feedUnit = "mm/rev"');
    }

    const now = new Date().toISOString();
    runInTransaction(() => {
      if (patch.sourceId !== undefined) ensureSourceExists(this.db, patch.sourceId);
      if (patch.holderId) {
        const h = this.db.prepare('SELECT id FROM tool_holders WHERE id = ? LIMIT 1;').get(patch.holderId);
        if (!h) throw new ResourceValidationError(`Invalid holderId "${patch.holderId}"`);
      }

      this.db
        .prepare(
          `UPDATE cutting_tools SET
            manufacturer = COALESCE(?, manufacturer),
            model = COALESCE(?, model),
            tool_type = COALESCE(?, tool_type),
            tool_family = ?,
            is_indexable_insert = COALESCE(?, is_indexable_insert),
            holder_id = ?,
            insert_iso_designation = ?,
            cutting_material = COALESCE(?, cutting_material),
            substrate = ?,
            coating = ?,
            diameter_mm = COALESCE(?, diameter_mm),
            flute_count = ?,
            cutting_length_mm = ?,
            overall_length_mm = ?,
            shank_diameter_mm = ?,
            nose_radius_mm = ?,
            max_rpm = ?,
            recommended_application = ?,
            compatible_iso_groups_json = ?,
            rec_cutting_speed_min_m_min = ?,
            rec_cutting_speed_max_m_min = ?,
            rec_feed_min = ?,
            rec_feed_max = ?,
            feed_unit = ?,
            expected_tool_life_min = ?,
            tool_life_conditions = ?,
            source_id = ?,
            source_type = COALESCE(?, source_type),
            verification_status = COALESCE(?, verification_status),
            updated_at = ?
           WHERE id = ?;`
        )
        .run(
          patch.manufacturer?.trim() ?? null,
          patch.model?.trim() ?? null,
          patch.toolType ?? null,
          nextFamily,
          patch.isIndexableInsert !== undefined ? (patch.isIndexableInsert ? 1 : 0) : null,
          patch.holderId !== undefined ? patch.holderId : existing.holder_id,
          patch.insertIsoDesignation !== undefined ? patch.insertIsoDesignation : existing.insert_iso_designation,
          patch.cuttingMaterial?.trim() ?? null,
          patch.substrate !== undefined ? patch.substrate : existing.substrate,
          patch.coating !== undefined ? patch.coating : existing.coating,
          patch.diameterMm ?? null,
          patch.fluteCount !== undefined ? patch.fluteCount : existing.flute_count,
          patch.cuttingLengthMm !== undefined ? patch.cuttingLengthMm : existing.cutting_length_mm,
          patch.overallLengthMm !== undefined ? patch.overallLengthMm : existing.overall_length_mm,
          patch.shankDiameterMm !== undefined ? patch.shankDiameterMm : existing.shank_diameter_mm,
          patch.noseRadiusMm !== undefined ? patch.noseRadiusMm : existing.nose_radius_mm,
          patch.maxRpm !== undefined ? patch.maxRpm : existing.max_rpm,
          patch.recommendedApplication !== undefined ? patch.recommendedApplication : existing.recommended_application,
          patch.compatibleIsoGroups !== undefined
            ? JSON.stringify(patch.compatibleIsoGroups)
            : existing.compatible_iso_groups_json,
          patch.recCuttingSpeedMinMMin !== undefined
            ? patch.recCuttingSpeedMinMMin
            : existing.rec_cutting_speed_min_m_min,
          patch.recCuttingSpeedMaxMMin !== undefined
            ? patch.recCuttingSpeedMaxMMin
            : existing.rec_cutting_speed_max_m_min,
          patch.recFeedMin !== undefined ? patch.recFeedMin : existing.rec_feed_min,
          patch.recFeedMax !== undefined ? patch.recFeedMax : existing.rec_feed_max,
          nextFeedUnit,
          patch.expectedToolLifeMin !== undefined ? patch.expectedToolLifeMin : existing.expected_tool_life_min,
          patch.toolLifeConditions !== undefined ? patch.toolLifeConditions : existing.tool_life_conditions,
          patch.sourceId !== undefined ? patch.sourceId : existing.source_id,
          patch.sourceType ?? null,
          patch.verificationStatus ?? null,
          now,
          id
        );

      const snapshot = mapCuttingToolRow(this.db, this.db.prepare('SELECT * FROM cutting_tools WHERE id = ?;').get(id), true);
      recordResourceRevision(this.db, {
        entityType: 'cutting_tool',
        entityId: id,
        changeType: 'updated',
        snapshot,
        sourceId: snapshot.sourceId,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'cutting_tool_updated',
          entityType: 'cutting_tool',
          entityId: id,
          actionSummary: `Updated cutting tool "${snapshot.manufacturer} ${snapshot.model}"`,
        },
        this.db
      );
    });

    return this.getCuttingToolById(id, { workspaceIds: actor.workspaceIds });
  }

  public archiveCuttingTool(id: string, archived: boolean, actor: ResourceActor): any {
    const existing = this.db.prepare('SELECT * FROM cutting_tools WHERE id = ? LIMIT 1;').get(id) as any;
    if (!existing) throw new ResourceNotFoundError(`Cutting tool "${id}" not found`);
    assertMutableWorkspaceResource(existing, actor, 'cutting tool');
    const now = new Date().toISOString();

    runInTransaction(() => {
      this.db.prepare('UPDATE cutting_tools SET is_archived = ?, updated_at = ? WHERE id = ?;').run(archived ? 1 : 0, now, id);
      const snapshot = mapCuttingToolRow(this.db, this.db.prepare('SELECT * FROM cutting_tools WHERE id = ?;').get(id), true);
      recordResourceRevision(this.db, {
        entityType: 'cutting_tool',
        entityId: id,
        changeType: archived ? 'archived' : 'restored',
        snapshot,
        sourceId: existing.source_id,
        changedBy: actor.userId,
      });
      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: archived ? 'cutting_tool_archived' : 'cutting_tool_restored',
          entityType: 'cutting_tool',
          entityId: id,
          actionSummary: `${archived ? 'Archived' : 'Restored'} cutting tool "${existing.manufacturer} ${existing.model}"`,
        },
        this.db
      );
    });

    return this.getCuttingToolById(id, { workspaceIds: actor.workspaceIds, includeArchived: true });
  }

  // ── 4. Manufacturing Operations & Cutting Parameter Recommendations ────────

  public listManufacturingOperations(family?: string): any[] {
    const rows = (
      family
        ? this.db
            .prepare('SELECT * FROM manufacturing_operations WHERE operation_family = ? ORDER BY default_axes_required ASC, name ASC;')
            .all(family)
        : this.db.prepare('SELECT * FROM manufacturing_operations ORDER BY operation_family ASC, name ASC;').all()
    ) as any[];

    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      operationFamily: r.operation_family,
      description: r.description || '',
      feedUnit: r.feed_unit,
      defaultAxesRequired: Number(r.default_axes_required),
      isSystem: Boolean(r.is_system),
    }));
  }

  public listCuttingParameters(filters?: {
    workspaceIds?: string[];
    materialId?: string;
    toolId?: string;
    operationId?: string;
    operationCode?: string;
    machiningCondition?: string;
    isoGroup?: string;
  }): any[] {
    const scope = applyWorkspaceScopeClause(filters?.workspaceIds, 'cpr.workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (filters?.materialId) {
      clauses.push('cpr.material_id = ?');
      params.push(filters.materialId);
    }
    if (filters?.toolId) {
      clauses.push('cpr.tool_id = ?');
      params.push(filters.toolId);
    }
    if (filters?.operationId) {
      clauses.push('cpr.operation_id = ?');
      params.push(filters.operationId);
    }
    if (filters?.operationCode) {
      clauses.push('op.code = ?');
      params.push(filters.operationCode);
    }
    if (filters?.machiningCondition) {
      clauses.push('cpr.machining_condition = ?');
      params.push(filters.machiningCondition);
    }
    if (filters?.isoGroup) {
      clauses.push('m.iso_material_group = ?');
      params.push(filters.isoGroup.toUpperCase());
    }

    const rows = this.db
      .prepare(
        `SELECT cpr.*,
                m.name AS material_name, m.iso_material_group,
                t.manufacturer AS tool_manufacturer, t.model AS tool_model, t.tool_type, t.tool_family, t.diameter_mm,
                op.code AS operation_code, op.name AS operation_name, op.operation_family, op.feed_unit AS operation_feed_unit
         FROM cutting_parameter_recommendations cpr
         JOIN materials_catalog m ON m.id = cpr.material_id
         JOIN cutting_tools t ON t.id = cpr.tool_id
         JOIN manufacturing_operations op ON op.id = cpr.operation_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY m.name ASC, op.name ASC, cpr.machining_condition ASC;`
      )
      .all(...params) as any[];

    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id || null,
      materialId: r.material_id,
      materialName: r.material_name,
      isoGroup: r.iso_material_group || null,
      toolId: r.tool_id,
      toolLabel: `${r.tool_manufacturer} ${r.tool_model}`,
      toolType: r.tool_type,
      toolFamily: r.tool_family,
      toolDiameterMm: Number(r.diameter_mm),
      operationId: r.operation_id,
      operationCode: r.operation_code,
      operationName: r.operation_name,
      operationFamily: r.operation_family,
      feedUnit: r.operation_feed_unit,
      machiningCondition: r.machining_condition,
      cuttingSpeedMMin: Number(r.cutting_speed_m_min),
      cuttingSpeedMinMMin: r.cutting_speed_min_m_min ?? null,
      cuttingSpeedMaxMMin: r.cutting_speed_max_m_min ?? null,
      feedPerRevMm: r.feed_per_rev_mm ?? null,
      feedPerToothMm: r.feed_per_tooth_mm ?? null,
      depthOfCutMm: Number(r.depth_of_cut_mm),
      widthOfCutMm: r.width_of_cut_mm ?? null,
      recommendedCoolant: r.recommended_coolant || null,
      expectedToolLifeMin: r.expected_tool_life_min ?? null,
      applicableHardnessMinHb: r.applicable_hardness_min_hb ?? null,
      applicableHardnessMaxHb: r.applicable_hardness_max_hb ?? null,
      machineLimitations: r.machine_limitations || null,
      isReferenceOnly: Boolean(r.is_reference_only),
      sourceId: r.source_id || null,
      sourceType: r.source_type,
      verificationStatus: r.verification_status,
      confidenceLevel: r.confidence_level,
      notes: r.notes || null,
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      source: hydrateSourceSummary(this.db, r.source_id),
    }));
  }

  public createCuttingParameter(input: CuttingParameterCreateInput, actor: ResourceActor): any {
    if (input.cuttingSpeedMMin <= 0 || input.depthOfCutMm <= 0) {
      throw new ResourceValidationError('cuttingSpeedMMin and depthOfCutMm must be strictly positive');
    }

    const material = this.db
      .prepare('SELECT id, name, workspace_id FROM materials_catalog WHERE id = ? LIMIT 1;')
      .get(input.materialId) as any;
    if (!material) throw new ResourceValidationError(`Invalid materialId "${input.materialId}"`);
    assertWorkspaceReadAccess(material.workspace_id, actor, 'material');

    const tool = this.db
      .prepare('SELECT id, model, tool_family, feed_unit, workspace_id FROM cutting_tools WHERE id = ? LIMIT 1;')
      .get(input.toolId) as any;
    if (!tool) throw new ResourceValidationError(`Invalid toolId "${input.toolId}"`);
    assertWorkspaceReadAccess(tool.workspace_id, actor, 'cutting tool');

    const op = this.db
      .prepare('SELECT * FROM manufacturing_operations WHERE id = ? OR code = ? LIMIT 1;')
      .get(input.operationId, input.operationId) as any;
    if (!op) throw new ResourceValidationError(`Invalid operationId "${input.operationId}"`);

    if (op.feed_unit === 'mm/rev') {
      if (input.feedPerRevMm == null || input.feedPerRevMm <= 0 || input.feedPerToothMm != null) {
        throw new ResourceValidationError(
          `Operation "${op.name}" uses mm/rev: supply positive feedPerRevMm and omit feedPerToothMm`
        );
      }
    } else if (op.feed_unit === 'mm/tooth') {
      if (input.feedPerToothMm == null || input.feedPerToothMm <= 0 || input.feedPerRevMm != null) {
        throw new ResourceValidationError(
          `Operation "${op.name}" uses mm/tooth: supply positive feedPerToothMm and omit feedPerRevMm`
        );
      }
    }

    const workspaceId = resolveActorWorkspaceId(actor, input.workspaceId);
    const id = `cpr-user-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    runInTransaction(() => {
      ensureSourceExists(this.db, input.sourceId);
      this.db
        .prepare(
          `INSERT INTO cutting_parameter_recommendations (
            id, workspace_id, material_id, tool_id, operation_id, machining_condition,
            cutting_speed_m_min, cutting_speed_min_m_min, cutting_speed_max_m_min,
            feed_per_rev_mm, feed_per_tooth_mm, depth_of_cut_mm, width_of_cut_mm,
            recommended_coolant, expected_tool_life_min, applicable_hardness_min_hb,
            applicable_hardness_max_hb, machine_limitations, is_reference_only,
            source_id, source_type, verification_status, confidence_level, notes,
            created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          id,
          workspaceId,
          input.materialId,
          input.toolId,
          op.id,
          input.machiningCondition,
          input.cuttingSpeedMMin,
          input.cuttingSpeedMinMMin ?? null,
          input.cuttingSpeedMaxMMin ?? null,
          input.feedPerRevMm ?? null,
          input.feedPerToothMm ?? null,
          input.depthOfCutMm,
          input.widthOfCutMm ?? null,
          input.recommendedCoolant ?? null,
          input.expectedToolLifeMin ?? null,
          input.applicableHardnessMinHb ?? null,
          input.applicableHardnessMaxHb ?? null,
          input.machineLimitations ?? null,
          input.isReferenceOnly === false ? 0 : 1,
          input.sourceId ?? null,
          input.sourceType ?? 'engineer_entered',
          input.verificationStatus ?? (input.sourceId ? 'verified' : 'unverified'),
          input.confidenceLevel ?? 'medium',
          input.notes ?? null,
          actor.userId,
          now,
          now
        );

      recordResourceRevision(this.db, {
        entityType: 'cutting_parameter',
        entityId: id,
        changeType: 'created',
        snapshot: { id, ...input, operationId: op.id },
        sourceId: input.sourceId ?? null,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'cutting_parameter_created',
          entityType: 'cutting_parameter',
          entityId: id,
          actionSummary: `Added ${input.machiningCondition} cutting parameter for "${material.name}" (${op.code}, Vc=${input.cuttingSpeedMMin} m/min)`,
        },
        this.db
      );
    });

    return this.listCuttingParameters({ workspaceIds: actor.workspaceIds }).find((p) => p.id === id);
  }

  // ── 5. Country Pricing Profiles, Rates, History & Currency FX ──────────────

  public listCountryPricingProfiles(options?: { workspaceIds?: string[]; countryCode?: string }): any[] {
    const scope = applyWorkspaceScopeClause(options?.workspaceIds, 'workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (options?.countryCode) {
      clauses.push('country_code = ?');
      params.push(options.countryCode.toUpperCase());
    }

    const profiles = this.db
      .prepare(`SELECT * FROM country_pricing_profiles WHERE ${clauses.join(' AND ')} ORDER BY country_code ASC;`)
      .all(...params) as any[];

    const today = new Date().toISOString().slice(0, 10);
    return profiles.map((p) => {
      const rates = this.db
        .prepare('SELECT amount, verification_status, is_demonstration, expiry_date FROM pricing_rates WHERE profile_id = ? AND is_active = 1;')
        .all(p.id) as any[];

      let configuredCount = 0;
      let unconfiguredCount = 0;
      let verifiedCount = 0;
      let demonstrationCount = 0;
      let expiredCount = 0;

      for (const rt of rates) {
        const isExpired = Boolean(rt.expiry_date && rt.expiry_date < today);
        if (rt.amount === null || rt.verification_status === 'unconfigured') {
          unconfiguredCount += 1;
        } else {
          configuredCount += 1;
        }
        if (rt.verification_status === 'verified' && !isExpired) verifiedCount += 1;
        if (rt.is_demonstration || rt.verification_status === 'demonstration') demonstrationCount += 1;
        if (isExpired) expiredCount += 1;
      }

      return {
        id: p.id,
        countryCode: p.country_code,
        countryName: p.country_name,
        currencyCode: p.currency_code,
        currencySymbol: p.currency_symbol,
        workspaceId: p.workspace_id || null,
        profileScope: p.profile_scope,
        isDefault: Boolean(p.is_default),
        notes: p.notes || '',
        updatedAt: p.updated_at,
        summary: {
          totalRates: rates.length,
          configuredCount,
          unconfiguredCount,
          verifiedCount,
          demonstrationCount,
          expiredCount,
          hasUnconfiguredDefaults: unconfiguredCount > 0,
          hasDemonstrationRates: demonstrationCount > 0,
        },
      };
    });
  }

  public listPricingRates(filters?: {
    workspaceIds?: string[];
    countryCode?: string;
    profileId?: string;
    rateCategory?: string;
    verificationStatus?: string;
    includeInactive?: boolean;
  }): any[] {
    const scope = applyWorkspaceScopeClause(filters?.workspaceIds, 'workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (!filters?.includeInactive) clauses.push('is_active = 1');
    if (filters?.countryCode) {
      clauses.push('country_code = ?');
      params.push(filters.countryCode.toUpperCase());
    }
    if (filters?.profileId) {
      clauses.push('profile_id = ?');
      params.push(filters.profileId);
    }
    if (filters?.rateCategory) {
      clauses.push('rate_category = ?');
      params.push(filters.rateCategory);
    }
    if (filters?.verificationStatus) {
      clauses.push('verification_status = ?');
      params.push(filters.verificationStatus);
    }

    const rows = this.db
      .prepare(`SELECT * FROM pricing_rates WHERE ${clauses.join(' AND ')} ORDER BY country_code ASC, rate_category ASC, item_key ASC;`)
      .all(...params) as any[];

    return rows.map((r) => mapPricingRateRow(this.db, r));
  }

  public upsertPricingRate(input: PricingRateUpsertInput, actor: ResourceActor): any {
    if (input.amount !== null && input.amount !== undefined && input.amount < 0) {
      throw new ResourceValidationError('Pricing rate amount cannot be negative');
    }

    let profile: any = null;
    if (input.profileId) {
      profile = this.db.prepare('SELECT * FROM country_pricing_profiles WHERE id = ? LIMIT 1;').get(input.profileId);
    } else if (input.countryCode) {
      profile = this.db
        .prepare('SELECT * FROM country_pricing_profiles WHERE country_code = ? ORDER BY is_default DESC LIMIT 1;')
        .get(input.countryCode.toUpperCase());
    }
    if (!profile) {
      throw new ResourceValidationError('Valid profileId or countryCode is required for pricing rate');
    }

    const currency = (input.currency || profile.currency_code).toUpperCase();
    if (currency !== profile.currency_code) {
      throw new ResourceValidationError(
        `Currency mismatch: country profile ${profile.country_code} uses ${profile.currency_code}, got ${currency}`
      );
    }

    const workspaceId = input.workspaceId ?? profile.workspace_id ?? null;
    if (workspaceId) assertWorkspaceReadAccess(workspaceId, actor, 'pricing profile');

    const now = new Date().toISOString();
    const isDemo = Boolean(input.isDemonstration || input.sourceType === 'demonstration');
    const resolvedStatus =
      input.amount === null || input.amount === undefined
        ? 'unconfigured'
        : input.verificationStatus ||
          (isDemo ? 'demonstration' : input.sourceType === 'unverified_estimate' ? 'unverified' : 'verified');

    let finalRateId = input.id || '';

    runInTransaction(() => {
      ensureSourceExists(this.db, input.sourceId);
      if (input.materialId) {
        const m = this.db.prepare('SELECT id FROM materials_catalog WHERE id = ? LIMIT 1;').get(input.materialId);
        if (!m) throw new ResourceValidationError(`Invalid materialId "${input.materialId}"`);
      }
      if (input.machineId) {
        const mc = this.db.prepare('SELECT id FROM cnc_machines WHERE id = ? LIMIT 1;').get(input.machineId);
        if (!mc) throw new ResourceValidationError(`Invalid machineId "${input.machineId}"`);
      }

      const existing = (
        input.id
          ? this.db.prepare('SELECT * FROM pricing_rates WHERE id = ? LIMIT 1;').get(input.id)
          : this.db
              .prepare('SELECT * FROM pricing_rates WHERE profile_id = ? AND rate_category = ? AND item_key = ? LIMIT 1;')
              .get(profile.id, input.rateCategory, input.itemKey)
      ) as any;

      if (existing) {
        assertWorkspaceReadAccess(existing.workspace_id, actor, 'pricing rate');
        finalRateId = existing.id;

        this.db
          .prepare(
            `INSERT INTO pricing_rate_history (
              id, rate_id, previous_amount, new_amount, previous_currency, new_currency,
              previous_status, new_status, effective_date, changed_by, change_reason, changed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            `prh-${randomUUID().slice(0, 8)}`,
            existing.id,
            existing.amount ?? null,
            input.amount ?? null,
            existing.currency,
            currency,
            existing.verification_status,
            resolvedStatus,
            input.effectiveDate ?? now.slice(0, 10),
            actor.userId,
            input.changeReason ?? 'Rate updated by authorized administrator',
            now
          );

        this.db
          .prepare(
            `UPDATE pricing_rates SET
              item_label = COALESCE(?, item_label),
              material_id = ?,
              machine_id = ?,
              amount = ?,
              currency = ?,
              unit = COALESCE(?, unit),
              supplier = ?,
              effective_date = ?,
              expiry_date = ?,
              source_id = ?,
              source_type = ?,
              verification_status = ?,
              is_demonstration = ?,
              notes = ?,
              updated_at = ?
             WHERE id = ?;`
          )
          .run(
            input.itemLabel?.trim() ?? null,
            input.materialId !== undefined ? input.materialId : existing.material_id,
            input.machineId !== undefined ? input.machineId : existing.machine_id,
            input.amount ?? null,
            currency,
            input.unit || existing.unit,
            input.supplier !== undefined ? input.supplier : existing.supplier,
            input.effectiveDate !== undefined ? input.effectiveDate : now.slice(0, 10),
            input.expiryDate !== undefined ? input.expiryDate : existing.expiry_date,
            input.sourceId !== undefined ? input.sourceId : existing.source_id,
            input.sourceType || (isDemo ? 'demonstration' : 'engineer_entered'),
            resolvedStatus,
            isDemo ? 1 : 0,
            input.notes !== undefined ? input.notes : existing.notes,
            now,
            existing.id
          );
      } else {
        finalRateId = input.id || `rate-${profile.country_code.toLowerCase()}-${randomUUID().slice(0, 8)}`;
        this.db
          .prepare(
            `INSERT INTO pricing_rates (
              id, profile_id, workspace_id, rate_category, item_key, item_label,
              material_id, machine_id, amount, currency, unit, country_code,
              supplier, effective_date, expiry_date, source_id, source_type,
              verification_status, is_demonstration, is_active, notes,
              created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?);`
          )
          .run(
            finalRateId,
            profile.id,
            workspaceId,
            input.rateCategory,
            input.itemKey.trim(),
            input.itemLabel.trim(),
            input.materialId ?? null,
            input.machineId ?? null,
            input.amount ?? null,
            currency,
            input.unit.trim(),
            profile.country_code,
            input.supplier ?? null,
            input.effectiveDate ?? now.slice(0, 10),
            input.expiryDate ?? null,
            input.sourceId ?? null,
            input.sourceType || (isDemo ? 'demonstration' : 'engineer_entered'),
            resolvedStatus,
            isDemo ? 1 : 0,
            input.notes ?? null,
            actor.userId,
            now,
            now
          );

        this.db
          .prepare(
            `INSERT INTO pricing_rate_history (
              id, rate_id, previous_amount, new_amount, previous_currency, new_currency,
              previous_status, new_status, effective_date, changed_by, change_reason, changed_at
            ) VALUES (?, ?, NULL, ?, NULL, ?, NULL, ?, ?, ?, ?, ?);`
          )
          .run(
            `prh-${randomUUID().slice(0, 8)}`,
            finalRateId,
            input.amount ?? null,
            currency,
            resolvedStatus,
            input.effectiveDate ?? now.slice(0, 10),
            actor.userId,
            input.changeReason ?? 'Initial rate entry',
            now
          );
      }

      const snapshot = mapPricingRateRow(this.db, this.db.prepare('SELECT * FROM pricing_rates WHERE id = ?;').get(finalRateId));
      recordResourceRevision(this.db, {
        entityType: 'pricing_rate',
        entityId: finalRateId,
        changeType: existing ? 'updated' : 'created',
        snapshot,
        sourceId: input.sourceId ?? null,
        changedBy: actor.userId,
        notes: input.changeReason ?? null,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: existing ? 'pricing_rate_updated' : 'pricing_rate_created',
          entityType: 'pricing_rate',
          entityId: finalRateId,
          actionSummary: `${existing ? 'Updated' : 'Created'} ${profile.country_code} ${input.rateCategory} rate "${input.itemKey}": ${
            input.amount === null ? 'UNCONFIGURED' : `${input.amount} ${currency}/${input.unit}`
          }`,
        },
        this.db
      );
    });

    return mapPricingRateRow(this.db, this.db.prepare('SELECT * FROM pricing_rates WHERE id = ?;').get(finalRateId));
  }

  public importPricingRates(
    payload: {
      countryCode: 'PK' | 'US' | 'DE' | 'CN' | 'AE';
      profileId?: string;
      sourceId?: string | null;
      sourceType?: SourceType;
      supplier?: string | null;
      effectiveDate?: string | null;
      expiryDate?: string | null;
      isDemonstration?: boolean;
      changeReason?: string | null;
      items: Array<{
        rateCategory: PricingRateUpsertInput['rateCategory'];
        itemKey: string;
        itemLabel?: string;
        amount: number | null;
        unit: string;
        currency?: string;
        materialId?: string | null;
        machineId?: string | null;
        notes?: string | null;
      }>;
    },
    actor: ResourceActor
  ): { importedCount: number; countryCode: string; rates: any[] } {
    if (!payload.items || payload.items.length === 0) {
      throw new ResourceValidationError('Import batch must contain at least one pricing item');
    }

    const results: any[] = [];
    runInTransaction(() => {
      for (const item of payload.items) {
        const updated = this.upsertPricingRate(
          {
            profileId: payload.profileId,
            countryCode: payload.countryCode,
            rateCategory: item.rateCategory,
            itemKey: item.itemKey,
            itemLabel: item.itemLabel || item.itemKey,
            amount: item.amount,
            unit: item.unit,
            currency: item.currency,
            materialId: item.materialId,
            machineId: item.machineId,
            supplier: payload.supplier ?? undefined,
            effectiveDate: payload.effectiveDate ?? undefined,
            expiryDate: payload.expiryDate ?? undefined,
            sourceId: payload.sourceId ?? undefined,
            sourceType: payload.sourceType || (payload.isDemonstration ? 'demonstration' : 'supplier_quotation'),
            isDemonstration: payload.isDemonstration,
            notes: item.notes ?? undefined,
            changeReason: payload.changeReason || 'Bulk pricing rate import',
          },
          actor
        );
        results.push(updated);
      }

      recordAuditEvent({
        userId: actor.userId,
        actionType: 'pricing_rates_imported',
        entityType: 'country_pricing_profile',
        entityId: payload.profileId || payload.countryCode,
        actionSummary: `Imported ${results.length} pricing rates for ${payload.countryCode}`,
      });
    });

    return {
      importedCount: results.length,
      countryCode: payload.countryCode,
      rates: results,
    };
  }

  public getPricingRateHistory(rateId: string, actor?: ResourceActor): any[] {
    const rate = this.db.prepare('SELECT id, workspace_id FROM pricing_rates WHERE id = ? LIMIT 1;').get(rateId) as any;
    if (!rate) throw new ResourceNotFoundError(`Pricing rate "${rateId}" not found`);
    assertWorkspaceReadAccess(rate.workspace_id, actor, 'pricing rate');

    const rows = this.db
      .prepare('SELECT * FROM pricing_rate_history WHERE rate_id = ? ORDER BY changed_at DESC;')
      .all(rateId) as any[];
    return rows.map((r) => ({
      id: r.id,
      rateId: r.rate_id,
      previousAmount: r.previous_amount ?? null,
      newAmount: r.new_amount ?? null,
      previousCurrency: r.previous_currency || null,
      newCurrency: r.new_currency || null,
      previousStatus: r.previous_status || null,
      newStatus: r.new_status || null,
      effectiveDate: r.effective_date || null,
      changedBy: r.changed_by,
      changeReason: r.change_reason || null,
      changedAt: r.changed_at,
    }));
  }

  public listExchangeRates(options?: { workspaceIds?: string[]; fromCurrency?: string; toCurrency?: string }): any[] {
    const scope = applyWorkspaceScopeClause(options?.workspaceIds, 'workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (options?.fromCurrency) {
      clauses.push('from_currency = ?');
      params.push(options.fromCurrency.toUpperCase());
    }
    if (options?.toCurrency) {
      clauses.push('to_currency = ?');
      params.push(options.toCurrency.toUpperCase());
    }

    const today = new Date().toISOString().slice(0, 10);
    const rows = this.db
      .prepare(
        `SELECT * FROM currency_exchange_rates WHERE ${clauses.join(' AND ')}
         ORDER BY effective_date DESC, created_at DESC;`
      )
      .all(...params) as any[];

    return rows.map((r) => {
      const isExpired = Boolean(r.expiry_date && r.expiry_date < today);
      const effectiveStatus = isExpired && r.verification_status === 'verified' ? 'stale' : r.verification_status;
      return {
        id: r.id,
        workspaceId: r.workspace_id || null,
        scopeKey: r.scope_key,
        fromCurrency: r.from_currency,
        toCurrency: r.to_currency,
        rate: r.rate ?? null,
        effectiveDate: r.effective_date,
        expiryDate: r.expiry_date || null,
        sourceId: r.source_id || null,
        sourceType: r.source_type,
        verificationStatus: effectiveStatus,
        isExpired,
        notes: r.notes || null,
        createdBy: r.created_by,
        createdAt: r.created_at,
        source: hydrateSourceSummary(this.db, r.source_id),
      };
    });
  }

  public upsertExchangeRate(input: ExchangeRateUpsertInput, actor: ResourceActor): any {
    const fromCur = input.fromCurrency.trim().toUpperCase();
    const toCur = input.toCurrency.trim().toUpperCase();
    if (fromCur === toCur) {
      throw new ResourceValidationError('fromCurrency and toCurrency must be distinct currencies');
    }
    if (input.rate !== null && input.rate !== undefined && input.rate <= 0) {
      throw new ResourceValidationError('Exchange rate must be strictly positive when configured');
    }

    const workspaceId = resolveActorWorkspaceId(actor, input.workspaceId);
    const id = `fx-${fromCur.toLowerCase()}-${toCur.toLowerCase()}-${randomUUID().slice(0, 6)}`;
    const now = new Date().toISOString();
    const status =
      input.rate === null || input.rate === undefined ? 'unconfigured' : input.verificationStatus || 'verified';

    runInTransaction(() => {
      ensureSourceExists(this.db, input.sourceId);
      this.db
        .prepare(
          `INSERT INTO currency_exchange_rates (
            id, workspace_id, scope_key, from_currency, to_currency, rate,
            effective_date, expiry_date, source_id, source_type, verification_status,
            notes, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          id,
          workspaceId,
          `ws:${workspaceId}`,
          fromCur,
          toCur,
          input.rate ?? null,
          input.effectiveDate,
          input.expiryDate ?? null,
          input.sourceId ?? null,
          input.sourceType ?? 'engineer_entered',
          status,
          input.notes ?? null,
          actor.userId,
          now
        );

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'exchange_rate_configured',
          entityType: 'currency_exchange_rate',
          entityId: id,
          actionSummary: `Configured FX rate ${fromCur}->${toCur}: ${input.rate ?? 'UNCONFIGURED'} (${status}, eff ${input.effectiveDate})`,
        },
        this.db
      );
    });

    return this.listExchangeRates({ workspaceIds: [workspaceId], fromCurrency: fromCur, toCurrency: toCur })[0];
  }

  public convertCurrency(input: {
    amount: number;
    fromCurrency: string;
    toCurrency: string;
    asOfDate?: string;
    workspaceIds?: string[];
  }): {
    converted: boolean;
    amount: number;
    fromCurrency: string;
    toCurrency: string;
    convertedAmount: number | null;
    rate: number | null;
    effectiveDate: string | null;
    verificationStatus: string;
    reason?: string;
  } {
    const fromCur = input.fromCurrency.trim().toUpperCase();
    const toCur = input.toCurrency.trim().toUpperCase();
    if (!Number.isFinite(input.amount) || input.amount < 0) {
      throw new ResourceValidationError('Conversion amount must be a finite non-negative number');
    }
    if (fromCur === toCur) {
      return {
        converted: true,
        amount: input.amount,
        fromCurrency: fromCur,
        toCurrency: toCur,
        convertedAmount: input.amount,
        rate: 1,
        effectiveDate: new Date().toISOString().slice(0, 10),
        verificationStatus: 'identity',
      };
    }

    const asOf = input.asOfDate || new Date().toISOString().slice(0, 10);
    const scope = applyWorkspaceScopeClause(input.workspaceIds, 'workspace_id');
    const candidate = this.db
      .prepare(
        `SELECT * FROM currency_exchange_rates
         WHERE ${scope.clause} AND from_currency = ? AND to_currency = ? AND effective_date <= ?
         ORDER BY CASE WHEN workspace_id IS NOT NULL THEN 0 ELSE 1 END, effective_date DESC, created_at DESC
         LIMIT 1;`
      )
      .get(...scope.params, fromCur, toCur, asOf) as any;

    if (!candidate || candidate.rate === null || candidate.verification_status === 'unconfigured') {
      return {
        converted: false,
        amount: input.amount,
        fromCurrency: fromCur,
        toCurrency: toCur,
        convertedAmount: null,
        rate: null,
        effectiveDate: candidate?.effective_date || null,
        verificationStatus: 'unconfigured',
        reason: `No configured exchange rate available for ${fromCur} -> ${toCur}`,
      };
    }

    const isExpired = Boolean(candidate.expiry_date && candidate.expiry_date < asOf);
    if (candidate.verification_status === 'stale' || isExpired) {
      return {
        converted: false,
        amount: input.amount,
        fromCurrency: fromCur,
        toCurrency: toCur,
        convertedAmount: null,
        rate: Number(candidate.rate),
        effectiveDate: candidate.effective_date,
        verificationStatus: 'stale',
        reason: `Exchange rate for ${fromCur} -> ${toCur} is stale or expired (${candidate.expiry_date || candidate.effective_date})`,
      };
    }

    if (candidate.verification_status !== 'verified') {
      return {
        converted: false,
        amount: input.amount,
        fromCurrency: fromCur,
        toCurrency: toCur,
        convertedAmount: null,
        rate: Number(candidate.rate),
        effectiveDate: candidate.effective_date,
        verificationStatus: candidate.verification_status,
        reason: `Exchange rate for ${fromCur} -> ${toCur} is ${candidate.verification_status} and cannot be applied automatically`,
      };
    }

    return {
      converted: true,
      amount: input.amount,
      fromCurrency: fromCur,
      toCurrency: toCur,
      convertedAmount: Number((input.amount * Number(candidate.rate)).toFixed(4)),
      rate: Number(candidate.rate),
      effectiveDate: candidate.effective_date,
      verificationStatus: 'verified',
    };
  }
}

export const manufacturingResourceService = new ManufacturingResourceService();
