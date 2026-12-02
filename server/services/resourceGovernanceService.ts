import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../db/client.js';
import { recordAuditEvent } from './auditService.js';
import { resourceService } from './resourceService.js';
import {
  manufacturingResourceService,
  ResourceForbiddenError,
  ResourceNotFoundError,
  ResourceValidationError,
  type ResourceActor,
} from './manufacturingResourceService.js';

export type ProvenanceStatus =
  | 'VERIFIED'
  | 'PENDING_REVIEW'
  | 'USER_PROVIDED'
  | 'ESTIMATED'
  | 'UNVERIFIED'
  | 'MISSING'
  | 'EXPIRED';

export type ResourceEntityType =
  | 'material'
  | 'machine'
  | 'tool'
  | 'tool_holder'
  | 'pricing_rate'
  | 'cutting_parameter';

export interface PropertyProvenanceRecord {
  id: string;
  workspaceId: string;
  entityType: ResourceEntityType;
  entityId: string;
  propertyKey: string;
  propertyValue: string | null;
  unit: string | null;
  sourceType: string;
  sourceReference: string | null;
  sourceDate: string | null;
  verificationStatus: ProvenanceStatus;
  reviewerUserId: string | null;
  revision: number;
  importedAt: string | null;
  expiresAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResourceCompletenessReport {
  entityType: ResourceEntityType;
  entityId: string;
  label: string;
  completenessPct: number;
  isCompleteForProduction: boolean;
  missingFields: string[];
  unverifiedFields: string[];
  expiredFields: string[];
  warnings: string[];
  provenanceCount: number;
}

export interface ImportPreviewResult {
  batchId: string;
  resourceType: 'material' | 'machine' | 'tool' | 'pricing_rate';
  sourceName: string;
  sourceReference: string | null;
  status: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  conflictRows: number;
  errors: Array<{ rowIndex: number; field?: string; message: string }>;
  rows: Array<{
    id: string;
    rowIndex: number;
    rowStatus: string;
    duplicateEntityId: string | null;
    conflicts: Array<{ field: string; existingValue: any; incomingValue: any; existingVerified: boolean }>;
    missingFields: string[];
    validationErrors: string[];
    normalized: Record<string, any>;
  }>;
}

function parseCsvLines(csvText: string): Array<Record<string, string>> {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
  if (lines.length < 2) {
    throw new ResourceValidationError('CSV import must include a header row and at least one data row.');
  }
  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitRow(lines[0]).map((h) => h.replace(/^"|"$/g, '').trim());
  const records: Array<Record<string, string>> = [];
  for (let r = 1; r < lines.length; r++) {
    const vals = splitRow(lines[r]);
    const rowObj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      rowObj[headers[c]] = (vals[c] ?? '').replace(/^"|"$/g, '').trim();
    }
    records.push(rowObj);
  }
  return records;
}

function numOrNull(v: any): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function assertEngineerOrAdmin(actor: ResourceActor): void {
  const role = String(actor.role || 'engineer').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError('Viewer role cannot modify or approve engineering resources.');
  }
}

function mapProvenanceRow(row: any): PropertyProvenanceRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    propertyKey: row.property_key,
    propertyValue: row.property_value ?? null,
    unit: row.unit ?? null,
    sourceType: row.source_type,
    sourceReference: row.source_reference ?? null,
    sourceDate: row.source_date ?? null,
    verificationStatus: row.verification_status as ProvenanceStatus,
    reviewerUserId: row.reviewer_user_id ?? null,
    revision: Number(row.revision || 1),
    importedAt: row.imported_at ?? null,
    expiresAt: row.expires_at ?? null,
    notes: row.notes ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ResourceGovernanceService {
  // ── 1. Property-Level Provenance ─────────────────────────────────────────────

  public recordPropertyProvenance(
    input: {
      workspaceId?: string;
      entityType: ResourceEntityType;
      entityId: string;
      propertyKey: string;
      propertyValue: string | number | boolean | null;
      unit?: string | null;
      sourceType: string;
      sourceReference?: string | null;
      sourceDate?: string | null;
      verificationStatus?: ProvenanceStatus;
      expiresAt?: string | null;
      notes?: string | null;
    },
    actor: ResourceActor
  ): PropertyProvenanceRecord {
    assertEngineerOrAdmin(actor);
    const db = getDb();
    const now = new Date().toISOString();
    const wsId = input.workspaceId || actor.workspaceId || 'ws-default';
    const existingLatest = db
      .prepare(
        `SELECT MAX(revision) as maxRev FROM resource_property_provenance
         WHERE entity_type = ? AND entity_id = ? AND property_key = ?;`
      )
      .get(input.entityType, input.entityId, input.propertyKey) as { maxRev: number | null } | undefined;
    const nextRev = (existingLatest?.maxRev || 0) + 1;
    const id = `rpp-${randomUUID().slice(0, 12)}`;
    const status: ProvenanceStatus =
      input.propertyValue === null || input.propertyValue === ''
        ? 'MISSING'
        : input.verificationStatus || 'USER_PROVIDED';

    db.prepare(
      `INSERT INTO resource_property_provenance (
        id, workspace_id, entity_type, entity_id, property_key, property_value, unit,
        source_type, source_reference, source_date, verification_status, reviewer_user_id,
        revision, imported_at, expires_at, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    ).run(
      id,
      wsId,
      input.entityType,
      input.entityId,
      input.propertyKey,
      input.propertyValue == null ? null : String(input.propertyValue),
      input.unit ?? null,
      input.sourceType || 'user_entered',
      input.sourceReference ?? null,
      input.sourceDate ?? now.slice(0, 10),
      status,
      status === 'VERIFIED' ? actor.userId : null,
      nextRev,
      now,
      input.expiresAt ?? null,
      input.notes ?? null,
      now,
      now
    );

    const created = db.prepare('SELECT * FROM resource_property_provenance WHERE id = ?;').get(id);
    return mapProvenanceRow(created);
  }

  public getEntityProvenance(entityType: ResourceEntityType, entityId: string): PropertyProvenanceRecord[] {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT * FROM resource_property_provenance
         WHERE entity_type = ? AND entity_id = ?
         ORDER BY property_key ASC, revision DESC;`
      )
      .all(entityType, entityId) as any[];
    return rows.map(mapProvenanceRow);
  }

  public reviewPropertyProvenance(
    provenanceId: string,
    decision: 'VERIFIED' | 'UNVERIFIED' | 'EXPIRED',
    notes: string | undefined,
    actor: ResourceActor
  ): PropertyProvenanceRecord {
    assertEngineerOrAdmin(actor);
    const db = getDb();
    const existing = db.prepare('SELECT * FROM resource_property_provenance WHERE id = ?;').get(provenanceId) as any;
    if (!existing) {
      throw new ResourceNotFoundError(`Provenance record "${provenanceId}" not found.`);
    }
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI copilot cannot self-verify engineering provenance records.');
    }
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE resource_property_provenance
       SET verification_status = ?, reviewer_user_id = ?, notes = COALESCE(?, notes), updated_at = ?
       WHERE id = ?;`
    ).run(decision, actor.userId, notes ?? null, now, provenanceId);

    recordAuditEvent({
      userId: actor.userId,
      actionType: `RESOURCE_PROVENANCE_${decision}`,
      entityType: existing.entity_type,
      entityId: existing.entity_id,
      actionSummary: `Reviewed provenance ${provenanceId} (${existing.property_key}) -> ${decision}`,
      metadata: { workspaceId: existing.workspace_id, provenanceId, propertyKey: existing.property_key, decision, notes },
    });

    return mapProvenanceRow(db.prepare('SELECT * FROM resource_property_provenance WHERE id = ?;').get(provenanceId));
  }

  // ── 2. Resource Completeness & Data Quality Checks ───────────────────────────

  public assessResourceCompleteness(
    entityType: ResourceEntityType,
    entityId: string,
    workspaceIds?: string[]
  ): ResourceCompletenessReport {
    const db = getDb();
    const provenance = this.getEntityProvenance(entityType, entityId);
    const missingFields: string[] = [];
    const unverifiedFields: string[] = [];
    const expiredFields: string[] = [];
    const warnings: string[] = [];
    let label = entityId;
    let totalChecks = 1;

    const nowIso = new Date().toISOString();
    for (const p of provenance) {
      if (p.expiresAt && p.expiresAt < nowIso) {
        expiredFields.push(`${p.propertyKey} (expired ${p.expiresAt.slice(0, 10)})`);
      } else if (p.verificationStatus === 'EXPIRED') {
        expiredFields.push(p.propertyKey);
      } else if (['UNVERIFIED', 'PENDING_REVIEW', 'ESTIMATED'].includes(p.verificationStatus)) {
        unverifiedFields.push(`${p.propertyKey} (${p.verificationStatus})`);
      }
    }

    if (entityType === 'material') {
      const mat = resourceService.getMaterialById(entityId);
      if (!mat) throw new ResourceNotFoundError(`Material "${entityId}" not found.`);
      label = mat.name;
      const req: Array<[string, any]> = [
        ['yieldStrength', mat.yieldStrength],
        ['ultimateStrength', mat.ultimateStrength],
        ['elasticModulus', mat.elasticModulus],
        ['density', mat.density],
        ['poissonRatio', mat.poissonRatio],
      ];
      const mmp = db
        .prepare('SELECT * FROM material_machining_profiles WHERE material_id = ? LIMIT 1;')
        .get(entityId) as any;
      req.push(['specificCuttingForceKc11', mmp?.specific_cutting_force_kc11_n_mm2]);
      req.push(['recommendedCuttingSpeed', mmp?.recommended_cutting_speed_m_min_min]);
      totalChecks = req.length;
      for (const [k, v] of req) {
        if (v == null || v === '' || Number(v) <= 0) missingFields.push(k);
      }
      if (!mmp) warnings.push('No material_machining_profiles record linked; cutting speed/force calculations limited.');
    } else if (entityType === 'machine') {
      const m = manufacturingResourceService.getMachineById(entityId, { workspaceIds });
      if (!m) throw new ResourceNotFoundError(`Machine "${entityId}" not found.`);
      label = `${m.manufacturer} ${m.model}`;
      const isLathe = String(m.machineCategory || '').includes('LATHE') || String(m.machineCategory || '').includes('TURNING');
      const req: Array<[string, any]> = [
        ['spindleSpeedMaxRpm', m.spindleSpeedMaxRpm],
        ['maxSpindlePowerKw', m.maxSpindlePowerKw],
        ['maxSpindleTorqueNm', m.maxSpindleTorqueNm],
        ['toolChangerCapacity', m.toolChangerCapacity],
        ['spindleTaperOrInterface', m.spindleTaper],
        isLathe
          ? ['maxTurningDiameterMm', m.maxTurningDiameterMm ?? m.xTravelMm]
          : ['xTravelMm', m.xTravelMm],
        isLathe ? ['maxTurningLengthMm', m.maxTurningLengthMm ?? m.zTravelMm] : ['yTravelMm', m.yTravelMm],
      ];
      if (!isLathe) req.push(['zTravelMm', m.zTravelMm]);
      totalChecks = req.length;
      for (const [k, v] of req) {
        if (v == null || v === '' || Number(v) <= 0) missingFields.push(k);
      }
      if (m.verificationStatus !== 'verified') {
        unverifiedFields.push(`machine_record (${m.verificationStatus})`);
      }
      if (!m.sourceId) warnings.push('Machine record lacks an attached manufacturer/specification sourceId.');
    } else if (entityType === 'tool') {
      const t = manufacturingResourceService.getCuttingToolById(entityId, { workspaceIds });
      if (!t) throw new ResourceNotFoundError(`Cutting tool "${entityId}" not found.`);
      label = `${t.manufacturer} ${t.toolCode}`;
      const req: Array<[string, any]> = [
        ['cuttingDiameterMm', t.cuttingDiameterMm],
        ['fluteCount', t.fluteCount],
        ['fluteLengthMm', t.fluteLengthMm],
        ['overallLengthMm', t.overallLengthMm],
        ['shankDiameterMm', t.shankDiameterMm],
        ['holderInterface', t.holderInterface],
      ];
      totalChecks = req.length;
      for (const [k, v] of req) {
        if (v == null || v === '' || Number(v) <= 0) missingFields.push(k);
      }
      if (t.verificationStatus !== 'verified') {
        unverifiedFields.push(`tool_record (${t.verificationStatus})`);
      }
    } else if (entityType === 'pricing_rate') {
      const rate = db.prepare('SELECT * FROM pricing_rates WHERE id = ?;').get(entityId) as any;
      if (!rate) throw new ResourceNotFoundError(`Pricing rate "${entityId}" not found.`);
      label = `${rate.country_code}:${rate.rate_category}:${rate.item_name}`;
      totalChecks = 3;
      if (rate.rate_value == null) missingFields.push('rateValue');
      if (!rate.currency_code) missingFields.push('currencyCode');
      if (!rate.source_id && !rate.supplier_name) missingFields.push('sourceOrSupplier');
      if (rate.valid_to && rate.valid_to < nowIso) expiredFields.push(`quotation (expired ${rate.valid_to.slice(0, 10)})`);
      if (rate.verification_status !== 'verified') unverifiedFields.push(`rate (${rate.verification_status})`);
    }

    const presentCount = Math.max(0, totalChecks - missingFields.length);
    const completenessPct = Math.round((presentCount / Math.max(1, totalChecks)) * 100);
    return {
      entityType,
      entityId,
      label,
      completenessPct,
      isCompleteForProduction: missingFields.length === 0 && expiredFields.length === 0,
      missingFields,
      unverifiedFields,
      expiredFields,
      warnings,
      provenanceCount: provenance.length,
    };
  }

  public auditWorkspaceResourceQuality(workspaceIds?: string[]): {
    auditedAt: string;
    materials: ResourceCompletenessReport[];
    machines: ResourceCompletenessReport[];
    cuttingTools: ResourceCompletenessReport[];
    pricingIssues: Array<{ id: string; item: string; issue: string }>;
    summary: {
      totalAudited: number;
      incompleteCount: number;
      expiredCount: number;
      unverifiedCount: number;
    };
  } {
    const db = getDb();
    const mats = resourceService.getAllMaterials({ workspaceIds }).map((m: any) => this.assessResourceCompleteness('material', m.id, workspaceIds));
    const machines = manufacturingResourceService
      .listMachines({ workspaceIds })
      .map((m) => this.assessResourceCompleteness('machine', m.id, workspaceIds));
    const tools = manufacturingResourceService
      .listCuttingTools({ workspaceIds })
      .map((t) => this.assessResourceCompleteness('tool', t.id, workspaceIds));

    const pricingRows = manufacturingResourceService.listPricingRates({ workspaceIds });
    const pricingIssues: Array<{ id: string; item: string; issue: string }> = [];
    const nowIso = new Date().toISOString();
    for (const r of pricingRows) {
      if (r.amount == null || r.verificationStatus === 'unconfigured') {
        pricingIssues.push({ id: r.id, item: `${r.countryCode} / ${r.itemLabel}`, issue: 'MISSING_RATE_VALUE' });
      } else if (r.isExpired || (r.expiryDate && r.expiryDate < nowIso.slice(0, 10))) {
        pricingIssues.push({ id: r.id, item: `${r.countryCode} / ${r.itemLabel}`, issue: `EXPIRED_QUOTE (${String(r.expiryDate || '').slice(0, 10)})` });
      }
    }

    const allReports = [...mats, ...machines, ...tools];
    return {
      auditedAt: nowIso,
      materials: mats,
      machines,
      cuttingTools: tools,
      pricingIssues,
      summary: {
        totalAudited: allReports.length + pricingRows.length,
        incompleteCount:
          allReports.filter((r) => r.missingFields.length > 0).length +
          pricingIssues.filter((p) => p.issue === 'MISSING_RATE_VALUE').length,
        expiredCount:
          allReports.filter((r) => r.expiredFields.length > 0).length +
          pricingIssues.filter((p) => p.issue.startsWith('EXPIRED')).length,
        unverifiedCount: allReports.filter((r) => r.unverifiedFields.length > 0).length,
      },
    };
  }

  // ── 3. Tool-Holder Assembly & Machine Compatibility ──────────────────────────

  public checkToolHolderCompatibility(input: {
    toolId: string;
    holderId: string;
    machineId?: string;
    workspaceIds?: string[];
  }): {
    compatible: boolean;
    status: 'COMPATIBLE' | 'WARNING' | 'INCOMPATIBLE' | 'INSUFFICIENT_DATA';
    toolName: string;
    holderName: string;
    machineName: string | null;
    gaugeLengthMm: number | null;
    overhangToDiameterRatio: number | null;
    reasons: string[];
    missingData: string[];
  } {
    const tool = manufacturingResourceService.getCuttingToolById(input.toolId, { workspaceIds: input.workspaceIds });
    if (!tool) throw new ResourceNotFoundError(`Cutting tool "${input.toolId}" not found.`);
    const holders = manufacturingResourceService.listToolHolders({ workspaceIds: input.workspaceIds });
    const holder = holders.find((h) => h.id === input.holderId);
    if (!holder) throw new ResourceNotFoundError(`Tool holder "${input.holderId}" not found.`);
    const machine = input.machineId
      ? manufacturingResourceService.getMachineById(input.machineId, { workspaceIds: input.workspaceIds })
      : null;

    const reasons: string[] = [];
    const missingData: string[] = [];
    let status: 'COMPATIBLE' | 'WARNING' | 'INCOMPATIBLE' | 'INSUFFICIENT_DATA' = 'COMPATIBLE';

    if (!tool.shankDiameterMm) missingData.push('tool.shankDiameterMm');
    if (!holder.boreDiameterMm && !holder.colletRangeMaxMm) missingData.push('holder.clampingDiameterRange');
    if (!holder.spindleInterface) missingData.push('holder.spindleInterface');

    // Shank vs holder clamping check
    if (tool.shankDiameterMm != null) {
      if (holder.colletRangeMinMm != null && holder.colletRangeMaxMm != null) {
        if (tool.shankDiameterMm < holder.colletRangeMinMm || tool.shankDiameterMm > holder.colletRangeMaxMm) {
          status = 'INCOMPATIBLE';
          reasons.push(
            `Tool shank Ø${tool.shankDiameterMm} mm outside holder clamping range ${holder.colletRangeMinMm}–${holder.colletRangeMaxMm} mm.`
          );
        } else {
          reasons.push(`Tool shank Ø${tool.shankDiameterMm} mm fits collet range.`);
        }
      } else if (holder.boreDiameterMm != null && Math.abs(tool.shankDiameterMm - holder.boreDiameterMm) > 0.05) {
        status = 'INCOMPATIBLE';
        reasons.push(`Tool shank Ø${tool.shankDiameterMm} mm does not match holder bore Ø${holder.boreDiameterMm} mm.`);
      }
    }

    // Machine spindle interface check
    if (machine) {
      if (!machine.spindleTaper) {
        missingData.push('machine.spindleTaper');
      } else if (
        holder.spindleInterface &&
        !holder.spindleInterface.toUpperCase().includes(machine.spindleTaper.toUpperCase().split(' ')[0]) &&
        !machine.spindleTaper.toUpperCase().includes(holder.spindleInterface.toUpperCase().split(' ')[0])
      ) {
        status = 'INCOMPATIBLE';
        reasons.push(`Holder spindle interface "${holder.spindleInterface}" incompatible with machine "${machine.spindleTaper}".`);
      } else {
        reasons.push(`Holder interface "${holder.spindleInterface}" matches machine spindle "${machine.spindleTaper}".`);
      }
    }

    const overhangMm = tool.fluteLengthMm ? tool.fluteLengthMm * 1.25 : tool.overallLengthMm ? tool.overallLengthMm * 0.65 : null;
    const ldRatio = overhangMm && tool.cuttingDiameterMm ? Math.round((overhangMm / tool.cuttingDiameterMm) * 100) / 100 : null;
    if (ldRatio != null && ldRatio > 4.5 && status === 'COMPATIBLE') {
      status = 'WARNING';
      reasons.push(`High stick-out ratio L/D = ${ldRatio}; reduced radial depth/feed advised to limit tool deflection.`);
    }

    if (holder.maxRunoutUm != null && holder.maxRunoutUm > 15 && status === 'COMPATIBLE') {
      status = 'WARNING';
      reasons.push(`Holder runout ${holder.maxRunoutUm} µm exceeds 15 µm precision finishing guideline.`);
    }

    if (missingData.length > 0 && status === 'COMPATIBLE') {
      status = 'INSUFFICIENT_DATA';
      reasons.push(`Missing compatibility specs: ${missingData.join(', ')}.`);
    }

    const gaugeLengthMm =
      holder.gaugeLengthMm != null && overhangMm != null ? Math.round((holder.gaugeLengthMm + overhangMm) * 100) / 100 : null;

    return {
      compatible: status === 'COMPATIBLE' || status === 'WARNING',
      status,
      toolName: `${tool.manufacturer} ${tool.toolCode}`,
      holderName: `${holder.manufacturer} ${holder.holderCode}`,
      machineName: machine ? `${machine.manufacturer} ${machine.model}` : null,
      gaugeLengthMm,
      overhangToDiameterRatio: ldRatio,
      reasons,
      missingData,
    };
  }

  // ── 4. Comparison & Export ───────────────────────────────────────────────────

  public compareResources(
    entityType: 'material' | 'machine' | 'tool',
    ids: string[],
    workspaceIds?: string[]
  ): { entityType: string; items: any[]; missingSummary: string[] } {
    const missingSummary: string[] = [];
    const items: any[] = [];
    for (const id of ids) {
      const completeness = this.assessResourceCompleteness(entityType, id, workspaceIds);
      if (completeness.missingFields.length > 0) {
        missingSummary.push(`${completeness.label}: missing ${completeness.missingFields.join(', ')}`);
      }
      if (entityType === 'material') {
        const m = resourceService.getMaterialById(id);
        items.push({ ...m, completeness });
      } else if (entityType === 'machine') {
        const m = manufacturingResourceService.getMachineById(id, { workspaceIds });
        items.push({ ...m, completeness });
      } else {
        const t = manufacturingResourceService.getCuttingToolById(id, { workspaceIds });
        items.push({ ...t, completeness });
      }
    }
    return { entityType, items, missingSummary };
  }

  public exportResources(
    entityType: 'material' | 'machine' | 'tool' | 'pricing_rate',
    format: 'json' | 'csv',
    workspaceIds?: string[]
  ): { contentType: string; filename: string; data: string; count: number } {
    let rows: any[] = [];
    if (entityType === 'material') rows = resourceService.getAllMaterials({ workspaceIds });
    else if (entityType === 'machine') rows = manufacturingResourceService.listMachines({ workspaceIds });
    else if (entityType === 'tool') rows = manufacturingResourceService.listCuttingTools({ workspaceIds });
    else rows = manufacturingResourceService.listPricingRates({ workspaceIds });

    if (format === 'json') {
      return {
        contentType: 'application/json',
        filename: `${entityType}-catalog-${Date.now()}.json`,
        data: JSON.stringify(rows, null, 2),
        count: rows.length,
      };
    }

    const keys = rows.length > 0 ? Object.keys(rows[0]).filter((k) => typeof rows[0][k] !== 'object' || rows[0][k] === null) : [];
    const header = keys.join(',');
    const body = rows.map((r) =>
      keys
        .map((k) => {
          const val = r[k] == null ? '' : String(r[k]);
          return val.includes(',') || val.includes('"') ? `"${val.replace(/"/g, '""')}"` : val;
        })
        .join(',')
    );
    return {
      contentType: 'text/csv',
      filename: `${entityType}-catalog-${Date.now()}.csv`,
      data: [header, ...body].join('\n'),
      count: rows.length,
    };
  }

  // ── 5. Structured CSV / JSON Resource Import Pipeline ────────────────────────

  public previewResourceImport(
    input: {
      resourceType: 'material' | 'machine' | 'tool' | 'pricing_rate';
      sourceName: string;
      sourceReference?: string | null;
      format: 'csv' | 'json';
      content: string;
      workspaceId?: string;
    },
    actor: ResourceActor
  ): ImportPreviewResult {
    assertEngineerOrAdmin(actor);
    const db = getDb();
    const wsId = input.workspaceId || actor.workspaceId || 'ws-default';
    const now = new Date().toISOString();

    let rawRecords: Array<Record<string, any>> = [];
    if (input.format === 'csv') {
      rawRecords = parseCsvLines(input.content);
    } else {
      const parsed = JSON.parse(input.content);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        throw new ResourceValidationError('JSON import must be a non-empty array of resource records.');
      }
      rawRecords = parsed;
    }

    const batchId = `imp-${randomUUID().slice(0, 12)}`;
    const errors: Array<{ rowIndex: number; field?: string; message: string }> = [];
    const stagedRows: ImportPreviewResult['rows'] = [];
    let validRows = 0;
    let errorRows = 0;
    let conflictRows = 0;

    const existingMachines =
      input.resourceType === 'machine' ? manufacturingResourceService.listMachines({ workspaceIds: [wsId, 'ws-default'] }) : [];
    const existingTools =
      input.resourceType === 'tool' ? manufacturingResourceService.listCuttingTools({ workspaceIds: [wsId, 'ws-default'] }) : [];
    const existingMaterials = input.resourceType === 'material' ? resourceService.getAllMaterials({ workspaceIds: [wsId, 'ws-default'] }) : [];
    const existingRates =
      input.resourceType === 'pricing_rate'
        ? manufacturingResourceService.listPricingRates({ workspaceIds: [wsId, 'ws-default'] })
        : [];

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO resource_import_batches (
          id, workspace_id, resource_type, source_name, source_reference, source_format,
          status, total_rows, valid_rows, error_rows, conflict_rows, summary_json, errors_json,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING_REVIEW', ?, 0, 0, 0, '{}', '[]', ?, ?, ?);`
      ).run(batchId, wsId, input.resourceType, input.sourceName, input.sourceReference ?? null, input.format, rawRecords.length, actor.userId, now, now);

      for (let i = 0; i < rawRecords.length; i++) {
        const raw = rawRecords[i];
        const rowId = `impr-${randomUUID().slice(0, 12)}`;
        const rowErrors: string[] = [];
        const missingFields: string[] = [];
        const conflicts: Array<{ field: string; existingValue: any; incomingValue: any; existingVerified: boolean }> = [];
        let duplicateEntityId: string | null = null;
        let normalized: Record<string, any> = {};

        if (input.resourceType === 'material') {
          const name = String(raw.name || raw.designation || '').trim();
          if (!name) rowErrors.push('Missing material designation/name.');
          const sy = numOrNull(raw.yieldStrength ?? raw.yield_strength_mpa);
          const su = numOrNull(raw.ultimateStrength ?? raw.ultimate_strength_mpa);
          const eMod = numOrNull(raw.elasticModulus ?? raw.elastic_modulus_gpa);
          const density = numOrNull(raw.density ?? raw.density_kg_m3);
          if (sy != null && sy <= 0) rowErrors.push('yieldStrength must be positive (MPa).');
          if (su != null && su <= 0) rowErrors.push('ultimateStrength must be positive (MPa).');
          if (sy == null) missingFields.push('yieldStrength');
          if (su == null) missingFields.push('ultimateStrength');
          if (eMod == null) missingFields.push('elasticModulus');
          if (density == null) missingFields.push('density');

          normalized = {
            id: raw.id || `mat-imp-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            name,
            category: String(raw.category || raw.materialFamily || 'Alloy Steel'),
            yieldStrength: sy,
            ultimateStrength: su,
            elasticModulus: eMod,
            density,
            poissonRatio: numOrNull(raw.poissonRatio ?? raw.poisson_ratio) ?? 0.3,
            costPerKg: numOrNull(raw.costPerKg ?? raw.cost_per_kg),
            sourceReference: raw.sourceReference || input.sourceReference || input.sourceName,
          };

          const dup = existingMaterials.find(
            (m: any) => m.name.toLowerCase() === name.toLowerCase() || m.id === normalized.id
          );
          if (dup) {
            duplicateEntityId = dup.id;
            const prov = this.getEntityProvenance('material', dup.id);
            const isVerifiedProp = (key: string) => prov.some((p) => p.propertyKey === key && p.verificationStatus === 'VERIFIED');
            if (sy != null && dup.yieldStrength !== sy) {
              conflicts.push({ field: 'yieldStrength', existingValue: dup.yieldStrength, incomingValue: sy, existingVerified: isVerifiedProp('yieldStrength') });
            }
            if (su != null && dup.ultimateStrength !== su) {
              conflicts.push({ field: 'ultimateStrength', existingValue: dup.ultimateStrength, incomingValue: su, existingVerified: isVerifiedProp('ultimateStrength') });
            }
          }
        } else if (input.resourceType === 'machine') {
          const manufacturer = String(raw.manufacturer || '').trim();
          const model = String(raw.model || '').trim();
          const cat = String(raw.machineCategory || raw.machine_category || '3_AXIS_VMC').trim();
          if (!manufacturer) rowErrors.push('Missing machine manufacturer.');
          if (!model) rowErrors.push('Missing machine model.');
          const maxRpm = numOrNull(raw.spindleSpeedMaxRpm ?? raw.spindle_speed_max_rpm);
          const maxKw = numOrNull(raw.maxSpindlePowerKw ?? raw.max_spindle_power_kw);
          const maxNm = numOrNull(raw.maxSpindleTorqueNm ?? raw.max_spindle_torque_nm);
          if (maxRpm == null || maxRpm <= 0) missingFields.push('spindleSpeedMaxRpm');
          if (maxKw == null || maxKw <= 0) missingFields.push('maxSpindlePowerKw');
          if (maxNm == null || maxNm <= 0) missingFields.push('maxSpindleTorqueNm');

          normalized = {
            manufacturer,
            model,
            machineCategory: cat,
            controlledAxes: numOrNull(raw.controlledAxes ?? raw.controlled_axes) || 3,
            xTravelMm: numOrNull(raw.xTravelMm ?? raw.x_travel_mm),
            yTravelMm: numOrNull(raw.yTravelMm ?? raw.y_travel_mm),
            zTravelMm: numOrNull(raw.zTravelMm ?? raw.z_travel_mm),
            maxTurningDiameterMm: numOrNull(raw.maxTurningDiameterMm ?? raw.max_turning_diameter_mm),
            maxTurningLengthMm: numOrNull(raw.maxTurningLengthMm ?? raw.max_turning_length_mm),
            spindleSpeedMinRpm: numOrNull(raw.spindleSpeedMinRpm ?? raw.spindle_speed_min_rpm) ?? 0,
            spindleSpeedMaxRpm: maxRpm ?? 0,
            maxSpindlePowerKw: maxKw ?? 0,
            maxSpindleTorqueNm: maxNm ?? 0,
            spindleTaper: raw.spindleTaper || raw.toolInterface || null,
            toolChangerCapacity: numOrNull(raw.toolChangerCapacity ?? raw.tool_changer_capacity) ?? 0,
            controlSystem: raw.controlSystem || raw.controller || null,
          };

          const dup = existingMachines.find(
            (m) => m.manufacturer.toLowerCase() === manufacturer.toLowerCase() && m.model.toLowerCase() === model.toLowerCase()
          );
          if (dup) {
            duplicateEntityId = dup.id;
            const verified = dup.verificationStatus === 'verified';
            if (maxKw != null && dup.maxSpindlePowerKw !== maxKw) {
              conflicts.push({ field: 'maxSpindlePowerKw', existingValue: dup.maxSpindlePowerKw, incomingValue: maxKw, existingVerified: verified });
            }
          }
        } else if (input.resourceType === 'tool') {
          const manufacturer = String(raw.manufacturer || '').trim();
          const toolCode = String(raw.toolCode || raw.designation || '').trim();
          if (!manufacturer) rowErrors.push('Missing tool manufacturer.');
          if (!toolCode) rowErrors.push('Missing toolCode/designation.');
          const dia = numOrNull(raw.cuttingDiameterMm ?? raw.cutting_diameter_mm);
          if (dia == null || dia <= 0) rowErrors.push('cuttingDiameterMm must be positive.');
          normalized = {
            manufacturer,
            toolCode,
            toolFamily: String(raw.toolFamily || 'milling'),
            toolType: String(raw.toolType || 'flat_end_mill'),
            cuttingDiameterMm: dia ?? 0,
            fluteCount: numOrNull(raw.fluteCount ?? raw.flutes),
            fluteLengthMm: numOrNull(raw.fluteLengthMm ?? raw.cuttingLengthMm),
            overallLengthMm: numOrNull(raw.overallLengthMm),
            shankDiameterMm: numOrNull(raw.shankDiameterMm),
            holderInterface: raw.holderInterface || null,
            substrate: raw.substrate || 'Solid Carbide',
            coating: raw.coating || null,
          };
          const dup = existingTools.find(
            (t) => t.manufacturer.toLowerCase() === manufacturer.toLowerCase() && t.toolCode.toLowerCase() === toolCode.toLowerCase()
          );
          if (dup) {
            duplicateEntityId = dup.id;
            if (dia != null && dup.cuttingDiameterMm !== dia) {
              conflicts.push({
                field: 'cuttingDiameterMm',
                existingValue: dup.cuttingDiameterMm,
                incomingValue: dia,
                existingVerified: dup.verificationStatus === 'verified',
              });
            }
          }
        } else if (input.resourceType === 'pricing_rate') {
          const countryCode = String(raw.countryCode || raw.country_code || '').toUpperCase();
          const rateCategory = String(raw.rateCategory || raw.rate_category || '').trim();
          const itemCode = String(raw.itemCode || raw.item_code || '').trim();
          const itemName = String(raw.itemName || raw.item_name || itemCode).trim();
          const currencyCode = String(raw.currencyCode || raw.currency_code || 'USD').toUpperCase();
          const unit = String(raw.unit || '').trim();
          const rateValue = numOrNull(raw.rateValue ?? raw.rate_value);
          if (!countryCode || !rateCategory || !itemCode || !unit) {
            rowErrors.push('countryCode, rateCategory, itemCode, and unit are required for pricing rates.');
          }
          if (rateValue != null && rateValue < 0) rowErrors.push('rateValue cannot be negative.');
          normalized = {
            countryCode,
            rateCategory,
            itemCode,
            itemName,
            currencyCode,
            unit,
            rateValue,
            supplierName: raw.supplierName || raw.supplier || null,
            validTo: raw.validTo || raw.quotationValidTo || null,
          };
          const dup = existingRates.find(
            (r) => r.countryCode === countryCode && r.rateCategory === rateCategory && r.itemCode === itemCode
          );
          if (dup) {
            duplicateEntityId = dup.id;
            if (rateValue != null && dup.rateValue !== rateValue) {
              conflicts.push({
                field: 'rateValue',
                existingValue: dup.rateValue,
                incomingValue: rateValue,
                existingVerified: dup.verificationStatus === 'verified',
              });
            }
          }
        }

        const rowStatus =
          rowErrors.length > 0 ? 'ERROR' : conflicts.length > 0 ? 'CONFLICT' : 'PENDING_REVIEW';
        if (rowErrors.length > 0) {
          errorRows++;
          for (const msg of rowErrors) errors.push({ rowIndex: i + 1, message: msg });
        } else if (conflicts.length > 0) {
          conflictRows++;
        } else {
          validRows++;
        }

        db.prepare(
          `INSERT INTO resource_import_rows (
            id, batch_id, row_index, raw_json, normalized_json, validation_errors_json,
            duplicate_entity_id, conflicts_json, missing_fields_json, row_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        ).run(
          rowId,
          batchId,
          i + 1,
          JSON.stringify(raw),
          JSON.stringify(normalized),
          JSON.stringify(rowErrors),
          duplicateEntityId,
          JSON.stringify(conflicts),
          JSON.stringify(missingFields),
          rowStatus,
          now,
          now
        );

        stagedRows.push({
          id: rowId,
          rowIndex: i + 1,
          rowStatus,
          duplicateEntityId,
          conflicts,
          missingFields,
          validationErrors: rowErrors,
          normalized,
        });
      }

      db.prepare(
        `UPDATE resource_import_batches
         SET valid_rows = ?, error_rows = ?, conflict_rows = ?, errors_json = ?, updated_at = ?
         WHERE id = ?;`
      ).run(validRows, errorRows, conflictRows, JSON.stringify(errors), now, batchId);
    });

    return {
      batchId,
      resourceType: input.resourceType,
      sourceName: input.sourceName,
      sourceReference: input.sourceReference ?? null,
      status: 'PENDING_REVIEW',
      totalRows: rawRecords.length,
      validRows,
      errorRows,
      conflictRows,
      errors,
      rows: stagedRows,
    };
  }

  public approveImportBatch(
    batchId: string,
    options: { approveConflictRowIds?: string[]; rejectRowIds?: string[]; overwriteVerified?: boolean },
    actor: ResourceActor
  ): {
    batchId: string;
    status: string;
    appliedCount: number;
    skippedConflicts: number;
    rejectedCount: number;
    appliedEntityIds: string[];
  } {
    assertEngineerOrAdmin(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI copilot cannot approve resource import batches.');
    }
    const db = getDb();
    const batch = db.prepare('SELECT * FROM resource_import_batches WHERE id = ?;').get(batchId) as any;
    if (!batch) throw new ResourceNotFoundError(`Import batch "${batchId}" not found.`);
    const rows = db
      .prepare('SELECT * FROM resource_import_rows WHERE batch_id = ? ORDER BY row_index ASC;')
      .all(batchId) as any[];

    const approveConflictSet = new Set(options.approveConflictRowIds || []);
    const rejectSet = new Set(options.rejectRowIds || []);
    const now = new Date().toISOString();
    let appliedCount = 0;
    let skippedConflicts = 0;
    let rejectedCount = 0;
    const appliedEntityIds: string[] = [];

    runInTransaction(db, () => {
      for (const row of rows) {
        if (rejectSet.has(row.id) || row.row_status === 'ERROR') {
          if (rejectSet.has(row.id)) {
            rejectedCount++;
            db.prepare("UPDATE resource_import_rows SET row_status = 'REJECTED', updated_at = ? WHERE id = ?;").run(now, row.id);
          }
          continue;
        }

        const conflicts = JSON.parse(row.conflicts_json || '[]') as Array<{ existingVerified: boolean }>;
        if (row.row_status === 'CONFLICT') {
          if (!approveConflictSet.has(row.id)) {
            skippedConflicts++;
            continue;
          }
          if (conflicts.some((c) => c.existingVerified) && !options.overwriteVerified) {
            skippedConflicts++;
            continue;
          }
        }

        const n = JSON.parse(row.normalized_json || '{}');
        let entityId = row.duplicate_entity_id as string | null;

        if (batch.resource_type === 'material') {
          if (entityId) {
            const updatedMat = resourceService.updateMaterial(
              entityId,
              {
                yieldStrength: n.yieldStrength ?? undefined,
                tensileStrength: n.ultimateStrength ?? undefined,
                elasticModulus: n.elasticModulus ?? undefined,
                density: n.density ?? undefined,
                verificationStatus: 'verified',
              },
              { ...actor, workspaceId: batch.workspace_id, workspaceIds: [batch.workspace_id, 'ws-default'] }
            );
            entityId = updatedMat.id;
          } else {
            const createdMat = resourceService.createMaterial(
              {
                id: n.id,
                workspaceId: batch.workspace_id,
                name: n.name,
                category: n.category || 'Alloy Steel',
                yieldStrength: n.yieldStrength ?? 250,
                tensileStrength: n.ultimateStrength ?? 400,
                elasticModulus: n.elasticModulus ?? 200,
                density: n.density ?? 7850,
                poissonsRatio: n.poissonRatio ?? 0.3,
                specification: n.sourceReference || batch.source_name,
                verificationStatus: 'verified',
              },
              { ...actor, workspaceId: batch.workspace_id }
            );
            entityId = createdMat.id;
          }
          for (const key of ['yieldStrength', 'ultimateStrength', 'elasticModulus', 'density']) {
            if (n[key] != null) {
              this.recordPropertyProvenance(
                {
                  workspaceId: batch.workspace_id,
                  entityType: 'material',
                  entityId: entityId!,
                  propertyKey: key,
                  propertyValue: n[key],
                  sourceType: 'supplier_data',
                  sourceReference: batch.source_reference || batch.source_name,
                  verificationStatus: 'VERIFIED',
                },
                actor
              );
            }
          }
        } else if (batch.resource_type === 'machine') {
          if (entityId) {
            const updated = manufacturingResourceService.updateMachine(entityId, n, {
              ...actor,
              workspaceId: batch.workspace_id,
              workspaceIds: [batch.workspace_id, 'ws-default'],
            });
            entityId = updated.id;
          } else {
            const created = manufacturingResourceService.createMachine(
              {
                ...n,
                workspaceId: batch.workspace_id,
                verificationStatus: 'verified',
              },
              { ...actor, workspaceId: batch.workspace_id }
            );
            entityId = created.id;
          }
        } else if (batch.resource_type === 'tool') {
          if (entityId) {
            const updated = manufacturingResourceService.updateCuttingTool(entityId, n, {
              ...actor,
              workspaceId: batch.workspace_id,
              workspaceIds: [batch.workspace_id, 'ws-default'],
            });
            entityId = updated.id;
          } else {
            const created = manufacturingResourceService.createCuttingTool(
              { ...n, workspaceId: batch.workspace_id, verificationStatus: 'verified' },
              { ...actor, workspaceId: batch.workspace_id }
            );
            entityId = created.id;
          }
        } else if (batch.resource_type === 'pricing_rate') {
          const upserted = manufacturingResourceService.upsertPricingRate(
            {
              ...n,
              workspaceId: batch.workspace_id,
              verificationStatus: n.rateValue != null ? 'verified' : 'unconfigured',
            },
            { ...actor, workspaceId: batch.workspace_id }
          );
          entityId = upserted.id;
        }

        if (entityId) {
          appliedEntityIds.push(entityId);
          appliedCount++;
          db.prepare(
            "UPDATE resource_import_rows SET row_status = 'APPLIED', applied_entity_id = ?, updated_at = ? WHERE id = ?;"
          ).run(entityId, now, row.id);
        }
      }

      const finalStatus = skippedConflicts > 0 ? 'PARTIALLY_APPLIED' : 'APPROVED';
      db.prepare(
        `UPDATE resource_import_batches
         SET status = ?, reviewed_by = ?, reviewed_at = ?, applied_at = ?, updated_at = ?
         WHERE id = ?;`
      ).run(finalStatus, actor.userId, now, now, now, batchId);

      recordAuditEvent({
        userId: actor.userId,
        actionType: 'RESOURCE_IMPORT_BATCH_APPROVED',
        entityType: batch.resource_type,
        entityId: batchId,
        actionSummary: `Approved resource import batch ${batchId} (${appliedCount} applied, ${skippedConflicts} skipped)`,
        metadata: { workspaceId: batch.workspace_id, appliedCount, skippedConflicts, rejectedCount },
      });
    });

    return {
      batchId,
      status: skippedConflicts > 0 ? 'PARTIALLY_APPLIED' : 'APPROVED',
      appliedCount,
      skippedConflicts,
      rejectedCount,
      appliedEntityIds,
    };
  }
}

export const resourceGovernanceService = new ResourceGovernanceService();
