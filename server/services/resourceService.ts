import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { recordAuditEvent } from './auditService.js';
import { materials as systemMaterials } from '../../src/data/materials.ts';
import {
  applyWorkspaceScopeClause,
  assertMutableWorkspaceResource,
  assertWorkspaceReadAccess,
  ensureSourceExists,
  recordResourceRevision,
  resolveActorWorkspaceId,
  ResourceConflictError,
  ResourceForbiddenError,
  ResourceNotFoundError,
  ResourceValidationError,
  safeJsonParse,
  type ResourceActor,
  type SourceType,
} from './manufacturingResourceService.js';
import {
  buildMaterialSnapshot,
  computeCompleteness,
  designBasisProperty,
  materialIntelligence,
} from './materialIntelligence.js';

export interface MaterialMachiningProfileInput {
  isoGroup?: 'P' | 'M' | 'K' | 'N' | 'S' | 'H' | null;
  conditionLabel?: string;
  hardnessMinHb?: number | null;
  hardnessMaxHb?: number | null;
  machinabilityIndex?: number | null;
  machinabilityReferenceMethod?: string | null;
  specificCuttingForceKc11Nmm2?: number | null;
  kcMcExponent?: number | null;
  specificCuttingForceConditions?: string | null;
  recCuttingSpeedMinMMin?: number | null;
  recCuttingSpeedMaxMMin?: number | null;
  recFeedMinMmRev?: number | null;
  recFeedMaxMmRev?: number | null;
  recDocMinMm?: number | null;
  recDocMaxMm?: number | null;
  recommendedCoolant?: string | null;
  notes?: string | null;
}

export interface CustomMaterialInput {
  id?: string;
  workspaceId?: string;
  name: string;
  category: string;
  grade?: string | null;
  designation?: string | null;
  standardDesignation?: string | null;
  specification?: string | null;
  manufacturerOrSupplier?: string | null;
  condition?: string | null;
  heatTreatmentConditions?: string | null;
  suitableProcesses?: string[];
  costCategory?: 'Low' | 'Medium' | 'High' | 'Very High';
  family?: string | null;
  productForm?: string | null;
  temper?: string | null;
  /** Null = property missing (record stays incomplete); never invent a placeholder. */
  yieldStrength?: number | null;
  tensileStrength?: number | null;
  elasticModulus?: number | null;
  density?: number | null;
  poissonsRatio?: number | null;
  thermalExpansion?: number | null;
  shearModulus?: number | null;
  hardnessHB?: number | null;
  hardnessHRC?: number | null;
  hardnessHV?: number | null;
  thermalConductivityWmK?: number | null;
  specificHeatJKgK?: number | null;
  maxOperatingTempC?: number | null;
  isoMaterialGroup?: 'P' | 'M' | 'K' | 'N' | 'S' | 'H' | null;
  machinabilityRating?: number | null;
  machinabilityMethod?: string | null;
  description?: string | null;
  sourceId?: string | null;
  sourceType?: SourceType;
  verificationStatus?: 'verified' | 'unverified' | 'unconfigured' | 'superseded' | 'archived';
  machiningProfile?: MaterialMachiningProfileInput | null;
}

export interface UserPreferencesRecord {
  userId: string;
  theme: 'light' | 'dark';
  unitSystem: 'SI' | 'USCS';
  numericalPrecision: number;
  showDatumGrid: boolean;
  show3dDimensions: boolean;
  defaultFit: string;
  profileName: string;
  profileTitle: string;
  updatedAt: string;
}

export class ResourceService {
  private get db(): DatabaseSync {
    return getDb();
  }

  private mapMaterialRow(r: any, includeDetails = false): any {
    const fullProps = safeJsonParse<Record<string, any>>(r.properties_json, {});
    const suitableProcesses = safeJsonParse<string[]>(
      r.suitable_processes_json,
      Array.isArray(fullProps.suitableProcesses) ? fullProps.suitableProcesses : []
    );

    const source = r.source_id
      ? (() => {
          const s = this.db
            .prepare(
              'SELECT * FROM resource_sources WHERE id = ? LIMIT 1;'
            )
            .get(r.source_id) as any;
          return s
            ? {
                id: s.id,
                sourceName: s.source_name,
                sourceType: s.source_type,
                referenceUrl: s.reference_url || null,
                documentId: s.document_id || null,
                publicationDate: s.publication_date || null,
                retrievalDate: s.retrieval_date || null,
                conditions: s.conditions || null,
                verificationStatus: s.verification_status,
                organization: s.organization || null,
                title: s.title || null,
                standardDesignation: s.standard_designation || null,
                tableSection: s.table_section || null,
                grade: s.grade || null,
                conditionLabel: s.condition_label || null,
                productForm: s.product_form || null,
                accessDate: s.access_date || null,
                applicabilityNotes: s.applicability_notes || null,
              }
            : null;
        })()
      : null;

    const profiles = (
      this.db
        .prepare('SELECT * FROM material_machining_profiles WHERE material_id = ? ORDER BY condition_label ASC;')
        .all(r.id) as any[]
    ).map((p) => ({
      id: p.id,
      materialId: p.material_id,
      isoGroup: p.iso_group || null,
      conditionLabel: p.condition_label,
      hardnessMinHb: p.hardness_min_hb ?? null,
      hardnessMaxHb: p.hardness_max_hb ?? null,
      machinabilityIndex: p.machinability_index ?? null,
      machinabilityReferenceMethod: p.machinability_reference_method || null,
      specificCuttingForceKc11Nmm2: p.specific_cutting_force_kc11_n_mm2 ?? null,
      kcMcExponent: p.kc_mc_exponent ?? null,
      specificCuttingForceConditions: p.specific_cutting_force_conditions || null,
      recCuttingSpeedMinMMin: p.rec_cutting_speed_min_m_min ?? null,
      recCuttingSpeedMaxMMin: p.rec_cutting_speed_max_m_min ?? null,
      recFeedMinMmRev: p.rec_feed_min_mm_rev ?? null,
      recFeedMaxMmRev: p.rec_feed_max_mm_rev ?? null,
      recDocMinMm: p.rec_doc_min_mm ?? null,
      recDocMaxMm: p.rec_doc_max_mm ?? null,
      recommendedCoolant: p.recommended_coolant || null,
      sourceId: p.source_id || null,
      sourceType: p.source_type,
      verificationStatus: p.verification_status,
      notes: p.notes || null,
    }));

    const mapped = {
      ...fullProps,
      id: r.id,
      workspaceId: r.workspace_id || null,
      name: r.name,
      category: r.category,
      grade: r.grade ?? fullProps.grade ?? null,
      designation: r.designation ?? fullProps.designation ?? '',
      standardDesignation: r.standard_designation ?? r.specification ?? fullProps.standardDesignation ?? null,
      specification: r.specification ?? fullProps.specification ?? '',
      manufacturerOrSupplier: r.manufacturer_or_supplier ?? fullProps.manufacturerOrSupplier ?? null,
      yieldStrength: r.yield_strength ?? fullProps.yieldStrength ?? null,
      tensileStrength: r.tensile_strength ?? fullProps.tensileStrength ?? null,
      elasticModulus: r.elastic_modulus ?? fullProps.elasticModulus ?? null,
      density: r.density ?? fullProps.density ?? null,
      family: r.family ?? fullProps.family ?? r.category ?? null,
      productForm: r.product_form ?? fullProps.productForm ?? null,
      temper: r.temper ?? fullProps.temper ?? null,
      propertyVersion: Number(r.property_version ?? 1),
      poissonsRatio: r.poissons_ratio ?? fullProps.poissonsRatio ?? null,
      thermalExpansion: fullProps.thermalExpansion ?? null,
      shearModulus: fullProps.shearModulus ?? null,
      maxOperatingTempC: r.max_operating_temp_c ?? fullProps.maxOperatingTempC ?? null,
      hardnessHB: r.hardness_hb ?? fullProps.hardnessHB ?? null,
      hardnessHRC: r.hardness_hrc ?? fullProps.hardnessHRC ?? null,
      hardnessHV: r.hardness_hv ?? fullProps.hardnessHV ?? null,
      thermalConductivityWmK: r.thermal_conductivity_w_mk ?? fullProps.thermalConductivityWmK ?? null,
      specificHeatJKgK: r.specific_heat_j_kgk ?? fullProps.specificHeatJKgK ?? null,
      isoMaterialGroup: r.iso_material_group ?? fullProps.isoMaterialGroup ?? null,
      machinabilityRating: r.machinability_rating ?? r.machinability_rating ?? fullProps.machinabilityPercent ?? null,
      machinabilityPercent: r.machinability_rating ?? fullProps.machinabilityPercent ?? null,
      machinabilityMethod: r.machinability_method ?? fullProps.machinabilityMethod ?? null,
      heatTreatmentConditions: r.heat_treatment_conditions ?? fullProps.condition ?? null,
      suitableProcesses,
      isArchived: Boolean(r.is_archived),
      archivedAt: r.archived_at || null,
      archivedBy: r.archived_by || null,
      sourceId: r.source_id || null,
      sourceType: r.source_type || (r.resource_origin === 'system' ? 'standard_derived' : 'engineer_entered'),
      verificationStatus: r.verification_status || fullProps.verificationStatus || 'unverified',
      resourceOrigin: r.resource_origin || 'system',
      createdBy: r.created_by || 'system',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      source,
      machiningProfiles: profiles,
    };

    const properties = materialIntelligence.getProperties(r.id);
    const completeness = computeCompleteness(properties);
    if (includeDetails) {
      const revRow = this.db
        .prepare("SELECT COUNT(*) as c FROM resource_revision_history WHERE entity_type = 'material' AND entity_id = ?;")
        .get(r.id) as { c: number };
      return {
        ...mapped,
        revisionCount: Number(revRow?.c || 0),
        properties,
        completeness,
        prices: materialIntelligence.getPrices(r.id),
      };
    }
    return { ...mapped, completeness };
  }

  public getAllMaterials(filters?: {
    workspaceIds?: string[];
    includeArchived?: boolean;
    search?: string;
    category?: string;
    family?: string;
    isoGroup?: string;
    hasProperty?: string;
    passEligibleOnly?: boolean;
  }): any[] {
    const scope = applyWorkspaceScopeClause(filters?.workspaceIds, 'workspace_id');
    const clauses: string[] = [scope.clause];
    const params: any[] = [...scope.params];

    if (!filters?.includeArchived) {
      clauses.push('COALESCE(is_archived, 0) = 0');
    }
    if (filters?.category && filters.category !== 'All') {
      clauses.push('category = ?');
      params.push(filters.category);
    }
    if (filters?.isoGroup && filters.isoGroup !== 'All') {
      clauses.push('iso_material_group = ?');
      params.push(filters.isoGroup.toUpperCase());
    }
    if (filters?.family && filters.family !== 'All') {
      clauses.push('COALESCE(family, category) = ?');
      params.push(filters.family);
    }
    if (filters?.hasProperty) {
      clauses.push(
        `EXISTS (SELECT 1 FROM material_properties mp WHERE mp.material_id = materials_catalog.id
                 AND mp.is_current = 1 AND mp.property_key = ? AND mp.basis != 'not_applicable')`
      );
      params.push(filters.hasProperty);
    }
    if (filters?.search?.trim()) {
      const q = `%${filters.search.trim()}%`;
      clauses.push('(name LIKE ? OR designation LIKE ? OR grade LIKE ? OR standard_designation LIKE ? OR category LIKE ?)');
      params.push(q, q, q, q, q);
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM materials_catalog WHERE ${clauses.join(' AND ')}
         ORDER BY CASE WHEN resource_origin = 'system' THEN 0 ELSE 1 END, name ASC;`
      )
      .all(...params) as any[];

    const mapped = rows.map((r) => this.mapMaterialRow(r, false));
    return filters?.passEligibleOnly ? mapped.filter((m) => m.completeness?.yieldPassEligible) : mapped;
  }

  public getMaterialById(id: string, options?: { workspaceIds?: string[]; includeArchived?: boolean }): any | null {
    const row = this.db.prepare('SELECT * FROM materials_catalog WHERE id = ? LIMIT 1;').get(id) as any;
    if (!row) return null;
    assertWorkspaceReadAccess(row.workspace_id, { userId: 'reader', workspaceIds: options?.workspaceIds }, 'material');
    if (row.is_archived && !options?.includeArchived) return null;
    return this.mapMaterialRow(row, true);
  }

  public createMaterial(input: CustomMaterialInput, actor: ResourceActor): any {
    for (const [label, v] of [
      ['yieldStrength', input.yieldStrength],
      ['tensileStrength', input.tensileStrength],
      ['elasticModulus', input.elasticModulus],
      ['density', input.density],
    ] as const) {
      if (v !== undefined && v !== null && (!Number.isFinite(v) || v <= 0)) {
        throw new ResourceValidationError(`${label} must be a positive finite number when provided (omit it to leave the property missing)`);
      }
    }

    const workspaceId = resolveActorWorkspaceId(actor, input.workspaceId);
    const id = input.id || `mat-user-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    const fullMat = {
      id,
      workspaceId,
      name: input.name.trim(),
      category: input.category.trim(),
      grade: input.grade ?? null,
      designation: input.designation || null,
      standardDesignation: input.standardDesignation ?? input.specification ?? null,
      condition: input.condition ?? input.heatTreatmentConditions ?? null,
      specification: input.specification || input.standardDesignation || 'Custom Material Record',
      manufacturerOrSupplier: input.manufacturerOrSupplier ?? null,
      yieldStrength: input.yieldStrength ?? null,
      tensileStrength: input.tensileStrength ?? null,
      density: input.density ?? null,
      elasticModulus: input.elasticModulus ?? null,
      family: input.family ?? input.category.trim(),
      productForm: input.productForm ?? null,
      temper: input.temper ?? null,
      poissonsRatio: input.poissonsRatio ?? null,
      thermalExpansion: input.thermalExpansion ?? null,
      shearModulus: input.shearModulus ?? null,
      maxOperatingTempC: input.maxOperatingTempC ?? null,
      hardnessHB: input.hardnessHB ?? null,
      hardnessHRC: input.hardnessHRC ?? null,
      hardnessHV: input.hardnessHV ?? null,
      thermalConductivityWmK: input.thermalConductivityWmK ?? null,
      specificHeatJKgK: input.specificHeatJKgK ?? null,
      isoMaterialGroup: input.isoMaterialGroup ?? null,
      machinabilityPercent: input.machinabilityRating ?? null,
      machinabilityMethod: input.machinabilityMethod ?? null,
      suitableProcesses: input.suitableProcesses ?? [],
      costCategory: input.costCategory || 'Medium',
      // Never trust client-supplied 'verified' flag without a server-verified source record
      verificationStatus: this.resolveServerVerificationStatus(input.sourceId, input.verificationStatus),
      description: input.description || 'User-defined engineering material saved in persistent catalog.',
      resourceOrigin: 'user',
    };

    runInTransaction(this.db, () => {
      ensureSourceExists(this.db, input.sourceId);

      this.db
        .prepare(
          `INSERT INTO materials_catalog (
            id, name, category, designation, specification, yield_strength, tensile_strength,
            elastic_modulus, density, poissons_ratio, max_operating_temp_c, properties_json,
            grade, standard_designation, manufacturer_or_supplier, hardness_hb, hardness_hrc,
            hardness_hv, thermal_conductivity_w_mk, specific_heat_j_kgk, iso_material_group,
            machinability_rating, machinability_method, heat_treatment_conditions,
            suitable_processes_json, workspace_id, is_archived, source_id, source_type,
            verification_status, resource_origin, created_by, created_at, updated_at,
            family, product_form, temper
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'user', ?, ?, ?, ?, ?, ?);`
        )
        .run(
          id,
          fullMat.name,
          fullMat.category,
          fullMat.designation,
          fullMat.specification,
          fullMat.yieldStrength,
          fullMat.tensileStrength,
          fullMat.elasticModulus,
          fullMat.density,
          fullMat.poissonsRatio,
          fullMat.maxOperatingTempC,
          JSON.stringify(fullMat),
          fullMat.grade,
          fullMat.standardDesignation,
          fullMat.manufacturerOrSupplier,
          fullMat.hardnessHB,
          fullMat.hardnessHRC,
          fullMat.hardnessHV,
          fullMat.thermalConductivityWmK,
          fullMat.specificHeatJKgK,
          fullMat.isoMaterialGroup,
          input.machinabilityRating ?? null,
          input.machinabilityMethod ?? null,
          input.heatTreatmentConditions ?? input.condition ?? null,
          JSON.stringify(input.suitableProcesses ?? []),
          workspaceId,
          input.sourceId ?? null,
          input.sourceType ?? 'engineer_entered',
          fullMat.verificationStatus,
          actor.userId,
          now,
          now,
          fullMat.family,
          fullMat.productForm,
          fullMat.temper
        );

      if (input.machiningProfile) {
        this.upsertMaterialMachiningProfile(id, workspaceId, input.machiningProfile, input.sourceId ?? null, input.sourceType ?? 'engineer_entered', fullMat.verificationStatus);
      }

      // Property-level provenance for engineer-entered values: sourced values
      // are recorded as typical (never silently as specified minima);
      // unsourced values are user-provided.
      const sourcedTier = fullMat.verificationStatus === 'verified'
        ? (input.sourceType === 'manufacturer_spec' ? 'manufacturer' : 'verified')
        : null;
      const numericProps: Array<[string, number | null | undefined, string]> = [
        ['yield_strength', input.yieldStrength, 'MPa'],
        ['tensile_strength', input.tensileStrength, 'MPa'],
        ['elastic_modulus', input.elasticModulus, 'GPa'],
        ['density', input.density, 'kg/m3'],
        ['poissons_ratio', input.poissonsRatio, 'ratio'],
        ['shear_modulus', input.shearModulus, 'GPa'],
        ['hardness_hb', input.hardnessHB, 'HB'],
        ['hardness_hrc', input.hardnessHRC, 'HRC'],
        ['hardness_hv', input.hardnessHV, 'HV'],
        ['thermal_conductivity', input.thermalConductivityWmK, 'W/mK'],
        ['specific_heat', input.specificHeatJKgK, 'J/kgK'],
        ['thermal_expansion', input.thermalExpansion, 'um/mC'],
        ['max_operating_temp', input.maxOperatingTempC, 'C'],
      ];
      for (const [key, val, unit] of numericProps) {
        if (val === undefined || val === null) continue;
        materialIntelligence.addProperty(id, {
          propertyKey: key,
          value: val,
          unit,
          basis: sourcedTier ? 'typical' : 'user_provided',
          provenanceTier: sourcedTier ?? 'user',
          sourceId: sourcedTier ? (input.sourceId ?? null) : null,
          conditionLabel: fullMat.condition,
          productForm: fullMat.productForm,
          isDesignBasis: true,
          notes: sourcedTier
            ? 'Engineer-entered value with a verified source record; recorded as typical unless revised to a sourced specified minimum.'
            : 'Engineer-entered value without a verified source record.',
        }, actor, { recordRevision: false });
      }

      const created = this.getMaterialById(id, { workspaceIds: [workspaceId] });
      recordResourceRevision(this.db, {
        entityType: 'material',
        entityId: id,
        changeType: 'created',
        snapshot: created,
        sourceId: input.sourceId ?? null,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'custom_material_created',
          entityType: 'material',
          entityId: id,
          actionSummary: `Added engineering material "${fullMat.name}" (Sy=${fullMat.yieldStrength} MPa, ISO=${fullMat.isoMaterialGroup || 'N/A'})`,
        },
        this.db
      );
    });

    return this.getMaterialById(id, { workspaceIds: actor.workspaceIds });
  }

  public createCustomMaterial(input: CustomMaterialInput, userId = 'user-default-owner'): any {
    return this.createMaterial(
      {
        ...input,
        designation: input.designation ?? 'USER-CUSTOM',
      },
      { userId, workspaceId: input.workspaceId || 'ws-default', workspaceIds: [input.workspaceId || 'ws-default'] }
    );
  }

  public updateMaterial(id: string, patch: Partial<CustomMaterialInput>, actor: ResourceActor): any {
    const existing = this.db.prepare('SELECT * FROM materials_catalog WHERE id = ? LIMIT 1;').get(id) as any;
    if (!existing) throw new ResourceNotFoundError(`Material "${id}" not found`);
    assertMutableWorkspaceResource(existing, actor, 'material');
    if (existing.is_archived) {
      throw new ResourceConflictError('Archived material cannot be edited directly; restore it first');
    }

    const nextYield = patch.yieldStrength !== undefined ? patch.yieldStrength : existing.yield_strength;
    const nextTensile = patch.tensileStrength !== undefined ? patch.tensileStrength : existing.tensile_strength;
    const nextModulus = patch.elasticModulus !== undefined ? patch.elasticModulus : existing.elastic_modulus;
    const nextDensity = patch.density !== undefined ? patch.density : existing.density;
    for (const [label, v] of [
      ['yieldStrength', nextYield],
      ['tensileStrength', nextTensile],
      ['elasticModulus', nextModulus],
      ['density', nextDensity],
    ] as const) {
      if (v !== null && v !== undefined && (!Number.isFinite(Number(v)) || Number(v) <= 0)) {
        throw new ResourceValidationError(`${label} must be a positive finite number when provided`);
      }
    }

    const oldProps = safeJsonParse<Record<string, any>>(existing.properties_json, {});
    const now = new Date().toISOString();

    const mergedProps = {
      ...oldProps,
      name: patch.name?.trim() ?? existing.name,
      category: patch.category?.trim() ?? existing.category,
      grade: patch.grade !== undefined ? patch.grade : existing.grade,
      designation: patch.designation !== undefined ? patch.designation : existing.designation,
      standardDesignation: patch.standardDesignation !== undefined ? patch.standardDesignation : existing.standard_designation,
      specification: patch.specification !== undefined ? patch.specification : existing.specification,
      manufacturerOrSupplier: patch.manufacturerOrSupplier !== undefined ? patch.manufacturerOrSupplier : existing.manufacturer_or_supplier,
      yieldStrength: nextYield,
      tensileStrength: nextTensile,
      elasticModulus: nextModulus,
      density: nextDensity,
      poissonsRatio: patch.poissonsRatio !== undefined ? patch.poissonsRatio : existing.poissons_ratio,
      thermalExpansion: patch.thermalExpansion !== undefined ? patch.thermalExpansion : oldProps.thermalExpansion ?? null,
      shearModulus: patch.shearModulus !== undefined ? patch.shearModulus : oldProps.shearModulus ?? null,
      maxOperatingTempC: patch.maxOperatingTempC !== undefined ? patch.maxOperatingTempC : existing.max_operating_temp_c,
      hardnessHB: patch.hardnessHB !== undefined ? patch.hardnessHB : existing.hardness_hb,
      hardnessHRC: patch.hardnessHRC !== undefined ? patch.hardnessHRC : existing.hardness_hrc,
      hardnessHV: patch.hardnessHV !== undefined ? patch.hardnessHV : existing.hardness_hv,
      thermalConductivityWmK: patch.thermalConductivityWmK !== undefined ? patch.thermalConductivityWmK : existing.thermal_conductivity_w_mk,
      specificHeatJKgK: patch.specificHeatJKgK !== undefined ? patch.specificHeatJKgK : existing.specific_heat_j_kgk,
      isoMaterialGroup: patch.isoMaterialGroup !== undefined ? patch.isoMaterialGroup : existing.iso_material_group,
      machinabilityPercent: patch.machinabilityRating !== undefined ? patch.machinabilityRating : existing.machinability_rating,
      machinabilityMethod: patch.machinabilityMethod !== undefined ? patch.machinabilityMethod : existing.machinability_method,
      suitableProcesses: patch.suitableProcesses !== undefined ? patch.suitableProcesses : safeJsonParse(existing.suitable_processes_json, []),
      costCategory: patch.costCategory ?? oldProps.costCategory ?? 'Medium',
      description: patch.description !== undefined ? patch.description : oldProps.description,
      condition: patch.condition !== undefined ? patch.condition : oldProps.condition ?? existing.heat_treatment_conditions ?? null,
      family: patch.family !== undefined ? patch.family : existing.family ?? oldProps.family ?? existing.category,
      productForm: patch.productForm !== undefined ? patch.productForm : existing.product_form ?? oldProps.productForm ?? null,
      temper: patch.temper !== undefined ? patch.temper : existing.temper ?? oldProps.temper ?? null,
    };

    const effectiveSourceId = patch.sourceId !== undefined ? patch.sourceId : existing.source_id;
    const resolvedVerificationStatus = this.resolveServerVerificationStatus(
      effectiveSourceId,
      patch.verificationStatus ?? existing.verification_status
    );

    runInTransaction(this.db, () => {
      if (patch.sourceId !== undefined) ensureSourceExists(this.db, patch.sourceId);

      this.db
        .prepare(
          `UPDATE materials_catalog SET
            name = ?, category = ?, designation = ?, specification = ?,
            yield_strength = ?, tensile_strength = ?, elastic_modulus = ?, density = ?,
            poissons_ratio = ?, max_operating_temp_c = ?, properties_json = ?,
            grade = ?, standard_designation = ?, manufacturer_or_supplier = ?,
            hardness_hb = ?, hardness_hrc = ?, hardness_hv = ?,
            thermal_conductivity_w_mk = ?, specific_heat_j_kgk = ?,
            iso_material_group = ?, machinability_rating = ?, machinability_method = ?,
            heat_treatment_conditions = ?, suitable_processes_json = ?,
            source_id = ?, source_type = COALESCE(?, source_type),
            verification_status = COALESCE(?, verification_status),
            family = ?, product_form = ?, temper = ?,
            updated_at = ?
           WHERE id = ?;`
        )
        .run(
          mergedProps.name,
          mergedProps.category,
          mergedProps.designation,
          mergedProps.specification,
          mergedProps.yieldStrength,
          mergedProps.tensileStrength,
          mergedProps.elasticModulus,
          mergedProps.density,
          mergedProps.poissonsRatio,
          mergedProps.maxOperatingTempC,
          JSON.stringify(mergedProps),
          mergedProps.grade,
          mergedProps.standardDesignation,
          mergedProps.manufacturerOrSupplier,
          mergedProps.hardnessHB,
          mergedProps.hardnessHRC,
          mergedProps.hardnessHV,
          mergedProps.thermalConductivityWmK,
          mergedProps.specificHeatJKgK,
          mergedProps.isoMaterialGroup,
          mergedProps.machinabilityPercent,
          mergedProps.machinabilityMethod,
          patch.heatTreatmentConditions !== undefined ? patch.heatTreatmentConditions : existing.heat_treatment_conditions,
          JSON.stringify(mergedProps.suitableProcesses),
          patch.sourceId !== undefined ? patch.sourceId : existing.source_id,
          patch.sourceType ?? null,
          resolvedVerificationStatus,
          mergedProps.family,
          mergedProps.productForm,
          mergedProps.temper,
          now,
          id
        );

      if (patch.machiningProfile) {
        this.upsertMaterialMachiningProfile(
          id,
          existing.workspace_id || actor.workspaceId || 'ws-default',
          patch.machiningProfile,
          patch.sourceId !== undefined ? patch.sourceId : existing.source_id,
          patch.sourceType ?? existing.source_type ?? 'engineer_entered',
          resolvedVerificationStatus
        );
      }

      // Changed engineering values become new property revisions (history
      // preserved); catalog columns are re-synced from design-basis
      // properties and dependent analyses are marked outdated.
      const numericPatch: Array<[string, number | null | undefined, string]> = [
        ['yield_strength', patch.yieldStrength, 'MPa'],
        ['tensile_strength', patch.tensileStrength, 'MPa'],
        ['elastic_modulus', patch.elasticModulus, 'GPa'],
        ['density', patch.density, 'kg/m3'],
        ['poissons_ratio', patch.poissonsRatio, 'ratio'],
        ['shear_modulus', patch.shearModulus, 'GPa'],
        ['hardness_hb', patch.hardnessHB, 'HB'],
        ['hardness_hrc', patch.hardnessHRC, 'HRC'],
        ['hardness_hv', patch.hardnessHV, 'HV'],
        ['thermal_conductivity', patch.thermalConductivityWmK, 'W/mK'],
        ['specific_heat', patch.specificHeatJKgK, 'J/kgK'],
        ['thermal_expansion', patch.thermalExpansion, 'um/mC'],
        ['max_operating_temp', patch.maxOperatingTempC, 'C'],
      ];
      const currentProps = materialIntelligence.getProperties(id);
      for (const [key, val, unit] of numericPatch) {
        if (val === undefined || val === null) continue;
        const design = designBasisProperty(currentProps, key);
        if (design && design.designValue === val) continue;
        materialIntelligence.addProperty(id, {
          propertyKey: key,
          value: val,
          unit,
          basis: 'user_provided',
          provenanceTier: 'user',
          conditionLabel: design?.conditionLabel ?? mergedProps.condition ?? null,
          productForm: design?.productForm ?? mergedProps.productForm ?? null,
          sizeRange: design?.sizeRange ?? null,
          isDesignBasis: true,
          notes: 'Value corrected through material edit; prior revision preserved in property history.',
        }, actor, { recordRevision: false });
      }

      const snapshot = this.getMaterialById(id, { workspaceIds: actor.workspaceIds });
      recordResourceRevision(this.db, {
        entityType: 'material',
        entityId: id,
        changeType: 'updated',
        snapshot,
        sourceId: snapshot?.sourceId ?? null,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: 'custom_material_updated',
          entityType: 'material',
          entityId: id,
          actionSummary: `Updated engineering material "${mergedProps.name}"`,
        },
        this.db
      );
    });

    return this.getMaterialById(id, { workspaceIds: actor.workspaceIds });
  }

  public archiveMaterial(id: string, archived: boolean, actor: ResourceActor): any {
    const existing = this.db.prepare('SELECT * FROM materials_catalog WHERE id = ? LIMIT 1;').get(id) as any;
    if (!existing) throw new ResourceNotFoundError(`Material "${id}" not found`);
    assertMutableWorkspaceResource(existing, actor, 'material');
    const now = new Date().toISOString();

    runInTransaction(this.db, () => {
      this.db
        .prepare('UPDATE materials_catalog SET is_archived = ?, archived_at = ?, archived_by = ?, updated_at = ? WHERE id = ?;')
        .run(archived ? 1 : 0, archived ? now : null, archived ? actor.userId : null, now, id);

      const snapshot = this.getMaterialById(id, { workspaceIds: actor.workspaceIds, includeArchived: true });
      recordResourceRevision(this.db, {
        entityType: 'material',
        entityId: id,
        changeType: archived ? 'archived' : 'restored',
        snapshot,
        sourceId: existing.source_id,
        changedBy: actor.userId,
      });

      recordAuditEvent(
        {
          userId: actor.userId,
          actionType: archived ? 'custom_material_archived' : 'custom_material_restored',
          entityType: 'material',
          entityId: id,
          actionSummary: `${archived ? 'Archived' : 'Restored'} material "${existing.name}"`,
        },
        this.db
      );
    });

    return this.getMaterialById(id, { workspaceIds: actor.workspaceIds, includeArchived: true });
  }

  private upsertMaterialMachiningProfile(
    materialId: string,
    workspaceId: string,
    profile: MaterialMachiningProfileInput,
    sourceId: string | null,
    sourceType: string,
    verificationStatus: string
  ): void {
    const label = (profile.conditionLabel || 'Standard').trim();
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT id FROM material_machining_profiles WHERE material_id = ? AND condition_label = ? LIMIT 1;')
      .get(materialId, label) as any;

    if (existing) {
      this.db
        .prepare(
          `UPDATE material_machining_profiles SET
            iso_group = ?, hardness_min_hb = ?, hardness_max_hb = ?,
            machinability_index = ?, machinability_reference_method = ?,
            specific_cutting_force_kc11_n_mm2 = ?, kc_mc_exponent = ?,
            specific_cutting_force_conditions = ?, rec_cutting_speed_min_m_min = ?,
            rec_cutting_speed_max_m_min = ?, rec_feed_min_mm_rev = ?,
            rec_feed_max_mm_rev = ?, rec_doc_min_mm = ?, rec_doc_max_mm = ?,
            recommended_coolant = ?, source_id = ?, source_type = ?,
            verification_status = ?, notes = ?, updated_at = ?
           WHERE id = ?;`
        )
        .run(
          profile.isoGroup ?? null,
          profile.hardnessMinHb ?? null,
          profile.hardnessMaxHb ?? null,
          profile.machinabilityIndex ?? null,
          profile.machinabilityReferenceMethod ?? null,
          profile.specificCuttingForceKc11Nmm2 ?? null,
          profile.kcMcExponent ?? null,
          profile.specificCuttingForceConditions ?? null,
          profile.recCuttingSpeedMinMMin ?? null,
          profile.recCuttingSpeedMaxMMin ?? null,
          profile.recFeedMinMmRev ?? null,
          profile.recFeedMaxMmRev ?? null,
          profile.recDocMinMm ?? null,
          profile.recDocMaxMm ?? null,
          profile.recommendedCoolant ?? null,
          sourceId,
          sourceType,
          verificationStatus,
          profile.notes ?? null,
          now,
          existing.id
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO material_machining_profiles (
            id, material_id, workspace_id, iso_group, condition_label,
            hardness_min_hb, hardness_max_hb, machinability_index, machinability_reference_method,
            specific_cutting_force_kc11_n_mm2, kc_mc_exponent, specific_cutting_force_conditions,
            rec_cutting_speed_min_m_min, rec_cutting_speed_max_m_min,
            rec_feed_min_mm_rev, rec_feed_max_mm_rev, rec_doc_min_mm, rec_doc_max_mm,
            recommended_coolant, source_id, source_type, verification_status, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          `mmp-${randomUUID().slice(0, 8)}`,
          materialId,
          workspaceId,
          profile.isoGroup ?? null,
          label,
          profile.hardnessMinHb ?? null,
          profile.hardnessMaxHb ?? null,
          profile.machinabilityIndex ?? null,
          profile.machinabilityReferenceMethod ?? null,
          profile.specificCuttingForceKc11Nmm2 ?? null,
          profile.kcMcExponent ?? null,
          profile.specificCuttingForceConditions ?? null,
          profile.recCuttingSpeedMinMMin ?? null,
          profile.recCuttingSpeedMaxMMin ?? null,
          profile.recFeedMinMmRev ?? null,
          profile.recFeedMaxMmRev ?? null,
          profile.recDocMinMm ?? null,
          profile.recDocMaxMm ?? null,
          profile.recommendedCoolant ?? null,
          sourceId,
          sourceType,
          verificationStatus,
          profile.notes ?? null,
          now,
          now
        );
    }
  }

  public deleteCustomMaterial(id: string, actorOrUserId: string | ResourceActor = 'user-default-owner'): void {
    const actor: ResourceActor =
      typeof actorOrUserId === 'string' ? { userId: actorOrUserId } : actorOrUserId;
    const existing = this.db
      .prepare('SELECT id, name, resource_origin, workspace_id FROM materials_catalog WHERE id = ?;')
      .get(id) as any;
    if (!existing) throw new ResourceNotFoundError('Material not found');
    if (existing.resource_origin === 'system') {
      throw new ResourceForbiddenError('System-provided standard materials are immutable and cannot be deleted');
    }
    assertWorkspaceReadAccess(existing.workspace_id, actor, 'material');
    this.db.prepare("DELETE FROM materials_catalog WHERE id = ? AND resource_origin = 'user';").run(id);
    recordAuditEvent({
      userId: actor.userId,
      actionType: 'custom_material_deleted',
      entityType: 'material',
      entityId: id,
      actionSummary: `Deleted custom material "${existing.name}"`,
    });
  }

  public getAllStandards(): any[] {
    const rows = this.db.prepare('SELECT * FROM standards_catalog ORDER BY code ASC;').all() as any[];
    return rows.map((r) => {
      try {
        return {
          ...JSON.parse(r.metadata_json),
          resourceOrigin: r.resource_origin || 'system',
        };
      } catch {
        return {
          id: r.id,
          code: r.code,
          title: r.title,
          organization: r.organization,
          category: r.category,
          resourceOrigin: r.resource_origin || 'system',
        };
      }
    });
  }

  public getUserPreferences(userId = 'user-default-owner'): UserPreferencesRecord {
    const pref = this.db.prepare('SELECT * FROM user_preferences WHERE user_id = ? LIMIT 1;').get(userId) as any;
    const user = this.db.prepare('SELECT name, job_title FROM users WHERE id = ? LIMIT 1;').get(userId) as any;

    if (!pref) {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO user_preferences (user_id, theme, unit_system, numerical_precision, show_datum_grid, show_3d_dimensions, default_fit, updated_at)
           VALUES (?, 'light', 'SI', 2, 1, 1, 'H7/h6', ?);`
        )
        .run(userId, now);
      return {
        userId,
        theme: 'light',
        unitSystem: 'SI',
        numericalPrecision: 2,
        showDatumGrid: true,
        show3dDimensions: true,
        defaultFit: 'H7/h6',
        profileName: user?.name || 'Fawadullah Imraj',
        profileTitle: user?.job_title || 'CEO & Lead Mechanical Engineer',
        updatedAt: now,
      };
    }

    return {
      userId,
      theme: pref.theme === 'dark' ? 'dark' : 'light',
      unitSystem: pref.unit_system === 'USCS' ? 'USCS' : 'SI',
      numericalPrecision: Number(pref.numerical_precision ?? 2),
      showDatumGrid: pref.show_datum_grid === 1,
      show3dDimensions: pref.show_3d_dimensions === 1,
      defaultFit: pref.default_fit || 'H7/h6',
      profileName: user?.name || 'Fawadullah Imraj',
      profileTitle: user?.job_title || 'CEO & Lead Mechanical Engineer',
      updatedAt: pref.updated_at,
    };
  }

  public updateUserPreferences(
    userId: string,
    patch: Partial<{
      theme: 'light' | 'dark';
      unitSystem: 'SI' | 'USCS';
      numericalPrecision: number;
      showDatumGrid: boolean;
      show3dDimensions: boolean;
      defaultFit: string;
      profileName: string;
      profileTitle: string;
    }>
  ): UserPreferencesRecord {
    const current = this.getUserPreferences(userId);
    const now = new Date().toISOString();

    const next: UserPreferencesRecord = {
      ...current,
      theme: patch.theme ?? current.theme,
      unitSystem: patch.unitSystem ?? current.unitSystem,
      numericalPrecision:
        patch.numericalPrecision !== undefined
          ? Math.min(6, Math.max(0, Math.round(patch.numericalPrecision)))
          : current.numericalPrecision,
      showDatumGrid: patch.showDatumGrid !== undefined ? Boolean(patch.showDatumGrid) : current.showDatumGrid,
      show3dDimensions:
        patch.show3dDimensions !== undefined ? Boolean(patch.show3dDimensions) : current.show3dDimensions,
      defaultFit: patch.defaultFit ?? current.defaultFit,
      profileName: patch.profileName?.trim() || current.profileName,
      profileTitle: patch.profileTitle?.trim() || current.profileTitle,
      updatedAt: now,
    };

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO user_preferences (user_id, theme, unit_system, numerical_precision, show_datum_grid, show_3d_dimensions, default_fit, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             theme = excluded.theme,
             unit_system = excluded.unit_system,
             numerical_precision = excluded.numerical_precision,
             show_datum_grid = excluded.show_datum_grid,
             show_3d_dimensions = excluded.show_3d_dimensions,
             default_fit = excluded.default_fit,
             updated_at = excluded.updated_at;`
        )
        .run(
          userId,
          next.theme,
          next.unitSystem,
          next.numericalPrecision,
          next.showDatumGrid ? 1 : 0,
          next.show3dDimensions ? 1 : 0,
          next.defaultFit,
          now
        );

      if (patch.profileName !== undefined || patch.profileTitle !== undefined) {
        const initials = next.profileName
          .split(/\s+/)
          .slice(0, 2)
          .map((s) => s[0]?.toUpperCase() || '')
          .join('') || 'ME';
        this.db
          .prepare('UPDATE users SET name = ?, job_title = ?, avatar_initials = ?, updated_at = ? WHERE id = ?;')
          .run(next.profileName, next.profileTitle, initials, now, userId);
      }
    });

    return next;
  }

  public getApplicationSettings(): Record<string, any> {
    const rows = this.db.prepare('SELECT key, value_json, is_sensitive FROM application_settings;').all() as any[];
    const out: Record<string, any> = {};
    for (const r of rows) {
      if (r.is_sensitive === 1) continue;
      try {
        out[r.key] = JSON.parse(r.value_json);
      } catch {
        out[r.key] = r.value_json;
      }
    }
    return out;
  }

  public setApplicationSetting(key: string, value: any, userId = 'user-default-owner'): Record<string, any> {
    const blockedKeys = ['gemini_api_key', 'openai_api_key', 'password', 'backup_key', 'secret'];
    if (blockedKeys.some((b) => key.toLowerCase().includes(b))) {
      throw new Error('Credentials and API secrets cannot be stored in application_settings');
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO application_settings (key, value_json, is_sensitive, updated_by, updated_at)
         VALUES (?, ?, 0, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at;`
      )
      .run(key, JSON.stringify(value), userId, now);

    recordAuditEvent({
      userId,
      actionType: 'setting_updated',
      entityType: 'application_settings',
      entityId: key,
      actionSummary: `Updated application setting "${key}"`,
    });

    return this.getApplicationSettings();
  }

  private resolveServerVerificationStatus(
    sourceId?: string | null,
    requestedStatus?: string | null
  ): 'verified' | 'unverified' | 'unconfigured' | 'superseded' | 'archived' {
    if (
      requestedStatus === 'archived' ||
      requestedStatus === 'superseded' ||
      requestedStatus === 'unconfigured'
    ) {
      return requestedStatus;
    }
    if (!sourceId) return 'unverified';
    const src = this.db
      .prepare(
        'SELECT verification_status, source_name, document_id FROM resource_sources WHERE id = ? LIMIT 1;'
      )
      .get(sourceId) as any;
    if (
      src &&
      src.verification_status === 'verified' &&
      (Boolean(src.document_id) || Boolean(src.source_name))
    ) {
      return 'verified';
    }
    return 'unverified';
  }

  public getMaterialRevisions(materialId: string, workspaceIds?: string[]): any[] {
    const material = this.getMaterialById(materialId, { workspaceIds, includeArchived: true });
    if (!material) {
      throw new ResourceNotFoundError('Material not found');
    }
    const rows = this.db
      .prepare(
        `SELECT id, entity_type, entity_id, change_type, snapshot_json, source_id, changed_by, changed_at
         FROM resource_revision_history
         WHERE entity_type = 'material' AND entity_id = ?
         ORDER BY changed_at DESC;`
      )
      .all(materialId) as any[];
    return rows.map((r) => ({
      id: r.id,
      entityType: r.entity_type,
      entityId: r.entity_id,
      changeType: r.change_type,
      snapshot: safeJsonParse(r.snapshot_json, {}),
      sourceId: r.source_id || null,
      changedBy: r.changed_by,
      changedAt: r.changed_at,
    }));
  }

  public getProjectMaterialSelection(projectId: string): any | null {
    const row = this.db
      .prepare(
        `SELECT id, project_id, material_id, material_name, verification_status, material_snapshot_json, selected_by, selected_at
         FROM project_material_selections
         WHERE project_id = ?
         ORDER BY selected_at DESC
         LIMIT 1;`
      )
      .get(projectId) as any;
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      materialId: row.material_id,
      materialName: row.material_name,
      verificationStatus: row.verification_status,
      materialSnapshot: safeJsonParse(row.material_snapshot_json, {}),
      selectedBy: row.selected_by,
      selectedAt: row.selected_at,
    };
  }

  public selectProjectMaterial(
    projectId: string,
    materialId: string,
    actorUserId: string,
    workspaceIds?: string[]
  ): {
    selection: any;
    material: any;
    updatedParameters: Record<string, any>;
  } {
    const project = this.db
      .prepare('SELECT id, name, parameters, deleted_at FROM projects WHERE id = ? LIMIT 1;')
      .get(projectId) as any;
    if (!project || project.deleted_at) {
      throw new ResourceNotFoundError('Project not found');
    }

    const material = this.getMaterialById(materialId, { workspaceIds, includeArchived: true });
    if (!material) {
      throw new ResourceNotFoundError('Material not found');
    }
    if (material.isArchived) {
      throw new ResourceValidationError('Archived materials cannot be assigned to a project.');
    }
    const completeness = material.completeness ?? computeCompleteness(materialIntelligence.getProperties(materialId));
    if (
      material.yieldStrength === null || material.yieldStrength === undefined ||
      !Number.isFinite(Number(material.yieldStrength)) || Number(material.yieldStrength) <= 0 ||
      material.elasticModulus === null || material.elasticModulus === undefined ||
      !Number.isFinite(Number(material.elasticModulus)) || Number(material.elasticModulus) <= 0
    ) {
      const blockers = (completeness.shaftBlockers || []).join('; ');
      throw new ResourceValidationError(
        `Material "${material.name}" cannot be assigned for yield-based shaft design: ${blockers || 'yield strength and elastic modulus are required'}. ` +
        'Supply a sourced property revision or a user-confirmed yield value instead of using an invented default.'
      );
    }

    const now = new Date().toISOString();
    const selectionId = `pmat-${randomUUID().slice(0, 12)}`;
    const existingParams = safeJsonParse<Record<string, any>>(project.parameters, {});
    const updatedParameters = { ...existingParams, materialId: material.id };

    // Enriched snapshot: property values, units, basis, provenance, sources
    // and revisions exactly as used now — later database updates never
    // silently change this historical record.
    const snapshot = {
      ...buildMaterialSnapshot(material, materialIntelligence.getProperties(materialId)),
      isoMaterialGroup: material.isoMaterialGroup ?? null,
      capturedAt: now,
    };

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO project_material_selections (
            id, project_id, material_id, material_name, verification_status,
            material_snapshot_json, selected_by, selected_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
          selectionId,
          projectId,
          material.id,
          material.name,
          snapshot.verificationStatus,
          JSON.stringify(snapshot),
          actorUserId,
          now
        );

      this.db
        .prepare(
          `UPDATE projects
           SET parameters = ?, lastModified = ?, optimistic_version = COALESCE(optimistic_version, 1) + 1
           WHERE id = ?;`
        )
        .run(JSON.stringify(updatedParameters), now, projectId);

      // A material change invalidates dependent engineering results.
      if (existingParams.materialId !== material.id) {
        this.db
          .prepare('UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = ? AND is_outdated = 0;')
          .run(projectId);
      }

      recordAuditEvent(
        {
          userId: actorUserId,
          projectId,
          actionType: 'project_material_selected',
          entityType: 'project',
          entityId: projectId,
          actionSummary: `Selected material "${material.name}" (${snapshot.verificationStatus}) for project "${project.name}"`,
          metadata: {
            selectionId,
            materialId: material.id,
            verificationStatus: snapshot.verificationStatus,
          },
        },
        this.db
      );
    });

    return {
      selection: {
        id: selectionId,
        projectId,
        materialId: material.id,
        materialName: material.name,
        verificationStatus: snapshot.verificationStatus,
        materialSnapshot: snapshot,
        selectedBy: actorUserId,
        selectedAt: now,
      },
      material,
      updatedParameters,
    };
  }
}

export const resourceService = new ResourceService();

/**
 * Resolves a certified engineering material from SQLite `materials_catalog`
 * first and falls back to the bundled standard material catalog.
 * Returns null when a requested ID does not exist (no silent Steel 4140 swap).
 */
export function resolveEngineeringMaterial(materialId?: string): any | null {
  if (!materialId) return null;
  try {
    const dbMat = resourceService.getMaterialById(materialId);
    if (dbMat) return dbMat;
  } catch {
    // Database may not be initialized in isolated unit tests
  }
  return systemMaterials.find((m) => m.id === materialId) || null;
}
