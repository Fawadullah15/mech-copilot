import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../db/client.js';
import { pgExecute, pgQuery, pgQueryOne } from '../db/pgClient.js';
import {
  MATERIAL_PROPERTY_DEFS,
  SHAFT_REQUIRED_PROPERTIES,
  isPassEligibleYield,
  propertyDesignValue,
  type MaterialPropertyBasis,
  type MaterialProvenanceTier,
} from '../db/materialSeedData.js';
import {
  ResourceNotFoundError,
  ResourceValidationError,
  recordResourceRevision,
  safeJsonParse,
  type ResourceActor,
} from './manufacturingResourceService.js';

/**
 * Phase 6 Materials Intelligence service.
 *
 * Property-level material data with traceable provenance. The catalog
 * columns on materials_catalog are a denormalized design-value cache kept
 * in sync with design-basis properties; material_properties is the source
 * of truth for values, basis, provenance and revision history.
 *
 * Integrity rules enforced here:
 * - Missing properties stay missing (no invented defaults).
 * - A yield value supports a verified PASS only as a sourced specified
 *   minimum (see isPassEligibleYield).
 * - Estimated values can never be relabelled as verified/manufacturer.
 * - Sourced property changes supersede prior revisions; history is kept.
 * - Material changes mark dependent project analyses outdated.
 */

export const PROPERTY_DEF_MAP = new Map(MATERIAL_PROPERTY_DEFS.map((d) => [d.key, d]));

const BASES: MaterialPropertyBasis[] = [
  'minimum_specified', 'typical', 'range', 'maximum_specified', 'user_provided', 'estimated', 'not_applicable',
];
const TIERS: MaterialProvenanceTier[] = ['verified', 'manufacturer', 'user', 'estimated'];

/** Unit conversions into canonical SI units per property group. */
const UNIT_CONVERSIONS: Record<string, Record<string, number>> = {
  MPa: { MPa: 1, 'N/mm2': 1, 'N/mm²': 1, ksi: 6.894757, psi: 0.006894757 },
  GPa: { GPa: 1, MPa: 0.001, ksi: 0.006894757 },
  'kg/m3': { 'kg/m3': 1, 'kg/m³': 1, 'g/cm3': 1000, 'g/cc': 1000, 'g/cm³': 1000 },
  '%': { '%': 1, percent: 1 },
  HB: { HB: 1, HBW: 1 },
  HRC: { HRC: 1 },
  HV: { HV: 1 },
  J: { J: 1 },
  'W/mK': { 'W/mK': 1, 'W/(mK)': 1, 'W/m·K': 1 },
  'J/kgK': { 'J/kgK': 1, 'J/(kgK)': 1, 'J/kg·K': 1 },
  'um/mC': { 'um/mC': 1, 'µm/m·°C': 1, 'um/mK': 1, '10^-6/K': 1 },
  C: { C: 1, '°C': 1 },
  ratio: { ratio: 1, '-': 1 },
};

export function normalizePropertyValue(
  propertyKey: string,
  value: number | null | undefined,
  unit: string
): { value: number | null; unit: string; convertedFrom: string | null } {
  const def = PROPERTY_DEF_MAP.get(propertyKey);
  if (!def) throw new ResourceValidationError(`Unknown material property "${propertyKey}".`);
  if (value === null || value === undefined) return { value: null, unit: def.unit, convertedFrom: null };
  if (!Number.isFinite(value)) throw new ResourceValidationError(`Property "${propertyKey}" must be a finite number.`);
  const table = UNIT_CONVERSIONS[def.unit] ?? { [def.unit]: 1 };
  const factor = table[unit] ?? table[unit.trim()];
  if (factor === undefined) {
    throw new ResourceValidationError(
      `Unit "${unit}" is not supported for ${def.label}; use ${def.unit} (supported: ${Object.keys(table).join(', ')}).`
    );
  }
  return { value: value * factor, unit: def.unit, convertedFrom: factor === 1 ? null : unit };
}

export interface MaterialPropertyInput {
  propertyKey: string;
  value?: number | null;
  valueMin?: number | null;
  valueMax?: number | null;
  unit: string;
  basis: MaterialPropertyBasis;
  provenanceTier: MaterialProvenanceTier;
  sourceId?: string | null;
  conditionLabel?: string | null;
  productForm?: string | null;
  sizeRange?: string | null;
  temperatureC?: number | null;
  isDesignBasis?: boolean;
  notes?: string | null;
}

export function validatePropertyInput(input: MaterialPropertyInput): Required<Omit<MaterialPropertyInput, 'value' | 'valueMin' | 'valueMax'>> & {
  value: number | null; valueMin: number | null; valueMax: number | null; conversionNote: string | null;
} {
  const def = PROPERTY_DEF_MAP.get(input.propertyKey);
  if (!def) throw new ResourceValidationError(`Unknown material property "${input.propertyKey}".`);
  if (!BASES.includes(input.basis)) throw new ResourceValidationError(`Invalid property basis "${input.basis}".`);
  if (!TIERS.includes(input.provenanceTier)) throw new ResourceValidationError(`Invalid provenance tier "${input.provenanceTier}".`);
  if ((input.provenanceTier === 'verified' || input.provenanceTier === 'manufacturer') && !input.sourceId) {
    throw new ResourceValidationError(
      `A ${input.provenanceTier} property requires a source reference; unsourced values must use the user or estimated tier.`
    );
  }
  if (input.basis === 'user_provided' && input.provenanceTier !== 'user') {
    throw new ResourceValidationError('User-provided properties must use the user provenance tier.');
  }
  if (input.basis === 'estimated' && input.provenanceTier !== 'estimated') {
    throw new ResourceValidationError('Estimated properties must use the estimated provenance tier; estimates never become verified inputs.');
  }

  const conv = (v: number | null | undefined) => normalizePropertyValue(input.propertyKey, v ?? null, input.unit);
  const value = conv(input.value);
  const valueMin = conv(input.valueMin);
  const valueMax = conv(input.valueMax);
  const conversionNote = value.convertedFrom || valueMin.convertedFrom || valueMax.convertedFrom
    ? `Entered in ${value.convertedFrom ?? valueMin.convertedFrom ?? valueMax.convertedFrom}; stored in ${def.unit}.`
    : null;

  if (input.basis === 'not_applicable') {
    if (value.value !== null || valueMin.value !== null || valueMax.value !== null) {
      throw new ResourceValidationError('A not-applicable property must not carry a numeric value.');
    }
    if (!input.notes?.trim()) {
      throw new ResourceValidationError('A not-applicable property requires a note explaining why (e.g. the standard specifies no such property).');
    }
  } else if (input.basis === 'range') {
    if (valueMin.value === null || valueMax.value === null) {
      throw new ResourceValidationError('A range property requires both valueMin and valueMax.');
    }
    if (valueMin.value > valueMax.value) throw new ResourceValidationError('valueMin must not exceed valueMax.');
  } else if (value.value === null) {
    throw new ResourceValidationError(`Property "${input.propertyKey}" requires a value (or use basis "range" / "not_applicable").`);
  }

  const design = propertyDesignValue({ value: value.value, valueMin: valueMin.value, valueMax: valueMax.value });
  const positiveKeys = ['yield_strength', 'tensile_strength', 'elastic_modulus', 'shear_modulus', 'density', 'compressive_strength', 'shear_strength'];
  if (design !== null && positiveKeys.includes(input.propertyKey) && design <= 0) {
    throw new ResourceValidationError(`${def.label} must be positive.`);
  }
  if (input.propertyKey === 'poissons_ratio' && design !== null && (design <= -1 || design >= 0.5)) {
    throw new ResourceValidationError('Poisson\'s ratio must lie between -1 and 0.5 for an isotropic solid.');
  }
  if (input.propertyKey === 'elongation' && design !== null && (design < 0 || design > 200)) {
    throw new ResourceValidationError('Elongation must be between 0% and 200%.');
  }
  if (input.temperatureC !== null && input.temperatureC !== undefined && !Number.isFinite(input.temperatureC)) {
    throw new ResourceValidationError('temperatureC must be a finite number.');
  }

  return {
    propertyKey: input.propertyKey,
    value: value.value,
    valueMin: valueMin.value,
    valueMax: valueMax.value,
    unit: def.unit,
    basis: input.basis,
    provenanceTier: input.provenanceTier,
    sourceId: input.sourceId ?? null,
    conditionLabel: input.conditionLabel ?? null,
    productForm: input.productForm ?? null,
    sizeRange: input.sizeRange ?? null,
    temperatureC: input.temperatureC ?? null,
    isDesignBasis: Boolean(input.isDesignBasis),
    notes: input.notes ?? null,
    conversionNote,
  };
}

export function mapSourceRow(s: any): any {
  if (!s) return null;
  return {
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
  };
}

export function mapPropertyRow(r: any, source: any = null): any {
  const def = PROPERTY_DEF_MAP.get(r.property_key);
  const designValue = propertyDesignValue({ value: r.value, valueMin: r.value_min, valueMax: r.value_max });
  return {
    id: r.id,
    materialId: r.material_id,
    propertyKey: r.property_key,
    label: def?.label ?? r.property_key,
    value: r.value ?? null,
    valueMin: r.value_min ?? null,
    valueMax: r.value_max ?? null,
    designValue,
    unit: r.unit,
    basis: r.basis,
    provenanceTier: r.provenance_tier,
    sourceId: r.source_id || null,
    source: source ? mapSourceRow(source) : null,
    conditionLabel: r.condition_label || null,
    productForm: r.product_form || null,
    sizeRange: r.size_range || null,
    temperatureC: r.temperature_c ?? null,
    isDesignBasis: Boolean(r.is_design_basis),
    revision: Number(r.revision ?? 1),
    isCurrent: r.is_current === undefined ? true : Boolean(r.is_current),
    supersededBy: r.superseded_by || null,
    notes: r.notes || null,
    createdBy: r.created_by || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function designBasisProperty(properties: any[], propertyKey: string): any | null {
  const candidates = properties.filter((p) => p.propertyKey === propertyKey && p.isCurrent !== false);
  return candidates.find((p) => p.isDesignBasis) ?? candidates[0] ?? null;
}

export function computeCompleteness(properties: any[]): any {
  const current = properties.filter((p) => p.isCurrent !== false);
  const available: string[] = [];
  const notApplicable: string[] = [];
  for (const def of MATERIAL_PROPERTY_DEFS) {
    const rows = current.filter((p) => p.propertyKey === def.key);
    if (rows.some((p) => p.basis === 'not_applicable')) notApplicable.push(def.key);
    else if (rows.some((p) => p.designValue !== null)) available.push(def.key);
  }
  const missing = MATERIAL_PROPERTY_DEFS.map((d) => d.key).filter((k) => !available.includes(k) && !notApplicable.includes(k));
  const yieldProp = designBasisProperty(current, 'yield_strength');
  const yieldPassEligible = yieldProp ? isPassEligibleYield(yieldProp) : false;
  const shaftBlockers: string[] = [];
  for (const key of SHAFT_REQUIRED_PROPERTIES) {
    const p = designBasisProperty(current, key);
    if (!p || p.designValue === null) {
      shaftBlockers.push(
        p?.basis === 'not_applicable'
          ? `${PROPERTY_DEF_MAP.get(key)?.label ?? key} is not applicable for this material`
          : `${PROPERTY_DEF_MAP.get(key)?.label ?? key} is missing`
      );
    }
  }
  if (yieldProp && yieldProp.designValue !== null && !yieldPassEligible) {
    shaftBlockers.push(
      `Yield strength basis is "${yieldProp.basis}" (${yieldProp.provenanceTier}); a verified PASS requires a sourced specified minimum or a user-confirmed yield value`
    );
  }
  return {
    availableProperties: available,
    missingProperties: missing,
    notApplicableProperties: notApplicable,
    yieldPassEligible,
    yieldBasis: yieldProp?.basis ?? null,
    yieldProvenanceTier: yieldProp?.provenanceTier ?? null,
    yieldSizeRange: yieldProp?.sizeRange ?? null,
    yieldSource: yieldProp?.source
      ? [yieldProp.source.organization, yieldProp.source.sourceName, yieldProp.source.documentId].filter(Boolean).join(' · ') || null
      : null,
    shaftBlockers,
  };
}

/** Enriched, self-contained material snapshot preserved with analyses. */

/**
 * Normalize a saved analysis material snapshot (shaft-engine shape:
 * yieldStrengthMPa/propertyBasis/source) into the CAD/report snapshot
 * shape (yieldStrength + yieldProvenance) without inventing provenance:
 * fields absent from the analysis record stay null.
 */
export function normalizeAnalysisMaterialSnapshot(snapshot: any): any {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  if (snapshot.yieldProvenance) return snapshot;
  const yieldMPa = snapshot.yieldStrengthMPa ?? snapshot.yieldStrength ?? null;
  return {
    ...snapshot,
    yieldStrength: yieldMPa,
    yieldProvenance: {
      designValueMPa: yieldMPa,
      basis: snapshot.propertyBasis ?? null,
      provenanceTier:
        snapshot.provenance === 'DATABASE_VERIFIED'
          ? 'verified'
          : snapshot.provenance === 'DATABASE_UNVERIFIED'
            ? 'manufacturer'
            : snapshot.provenance === 'USER_SUPPLIED'
              ? 'user'
              : null,
      passEligible: snapshot.provenance === 'DATABASE_VERIFIED',
      source: snapshot.source ?? snapshot.sourceDocument ?? snapshot.specification ?? null,
      sizeRange:
        snapshot.yieldSizeRange ??
        (Array.isArray(snapshot.yieldOptions)
          ? (snapshot.yieldOptions.find((o: any) => o?.isDesignBasis)?.sizeRange ??
            snapshot.yieldOptions[0]?.sizeRange ??
            null)
          : null),
    },
  };
}

export function buildMaterialSnapshot(material: any, properties: any[]): any {
  const current = properties.filter((p) => p.isCurrent !== false);
  const yieldProp = designBasisProperty(current, 'yield_strength');
  return {
    snapshotVersion: 'material-snapshot/2.0.0',
    id: material.id,
    name: material.name,
    category: material.category,
    family: material.family ?? material.category ?? null,
    grade: material.grade ?? null,
    designation: material.designation ?? '',
    standardDesignation: material.standardDesignation ?? null,
    specification: material.specification ?? '',
    condition: material.condition ?? material.heatTreatmentConditions ?? null,
    heatTreatmentConditions: material.heatTreatmentConditions ?? material.condition ?? null,
    productForm: material.productForm ?? null,
    temper: material.temper ?? null,
    yieldStrength: material.yieldStrength ?? null,
    tensileStrength: material.tensileStrength ?? null,
    elasticModulus: material.elasticModulus ?? null,
    density: material.density ?? null,
    poissonsRatio: material.poissonsRatio ?? null,
    shearModulus: material.shearModulus ?? null,
    hardnessHB: material.hardnessHB ?? null,
    verificationStatus: material.verificationStatus || 'unverified',
    propertyVersion: material.propertyVersion ?? 1,
    resourceOrigin: material.resourceOrigin || 'system',
    sourceId: material.sourceId || null,
    sourceType: material.sourceType || null,
    source: material.source || null,
    yieldProvenance: yieldProp
      ? {
          designValueMPa: yieldProp.designValue,
          basis: yieldProp.basis,
          provenanceTier: yieldProp.provenanceTier,
          passEligible: isPassEligibleYield(yieldProp),
          conditionLabel: yieldProp.conditionLabel,
          sizeRange: yieldProp.sizeRange,
          revision: yieldProp.revision,
          source: yieldProp.source
            ? {
                id: yieldProp.source.id,
                sourceName: yieldProp.source.sourceName,
                organization: yieldProp.source.organization,
                referenceUrl: yieldProp.source.referenceUrl,
                documentId: yieldProp.source.documentId,
                standardDesignation: yieldProp.source.standardDesignation,
                tableSection: yieldProp.source.tableSection,
                accessDate: yieldProp.source.accessDate,
              }
            : null,
          notes: yieldProp.notes,
        }
      : { designValueMPa: material.yieldStrength ?? null, basis: 'legacy_unverified', provenanceTier: 'estimated', passEligible: false, conditionLabel: null, sizeRange: null, revision: null, source: null, notes: 'Catalog value without a property-level source record; not eligible for a verified PASS.' },
    properties: current.map((p) => ({
      propertyKey: p.propertyKey,
      label: p.label,
      value: p.value,
      valueMin: p.valueMin,
      valueMax: p.valueMax,
      designValue: p.designValue,
      unit: p.unit,
      basis: p.basis,
      provenanceTier: p.provenanceTier,
      conditionLabel: p.conditionLabel,
      productForm: p.productForm,
      sizeRange: p.sizeRange,
      temperatureC: p.temperatureC,
      isDesignBasis: p.isDesignBasis,
      revision: p.revision,
      sourceId: p.sourceId,
      source: p.source
        ? {
            id: p.source.id,
            sourceName: p.source.sourceName,
            organization: p.source.organization,
            referenceUrl: p.source.referenceUrl,
            documentId: p.source.documentId,
            standardDesignation: p.source.standardDesignation,
            tableSection: p.source.tableSection,
            accessDate: p.source.accessDate,
          }
        : null,
      notes: p.notes,
    })),
    completeness: computeCompleteness(current),
    capturedAt: new Date().toISOString(),
  };
}

const CATALOG_SYNC: Record<string, { column: string; scale?: number }> = {
  yield_strength: { column: 'yield_strength' },
  tensile_strength: { column: 'tensile_strength' },
  elastic_modulus: { column: 'elastic_modulus' },
  density: { column: 'density' },
  poissons_ratio: { column: 'poissons_ratio' },
  hardness_hb: { column: 'hardness_hb' },
  hardness_hrc: { column: 'hardness_hrc' },
  hardness_hv: { column: 'hardness_hv' },
  thermal_conductivity: { column: 'thermal_conductivity_w_mk' },
  specific_heat: { column: 'specific_heat_j_kgk' },
};

function deriveVerificationStatus(properties: any[]): 'verified' | 'unverified' {
  const yieldProp = designBasisProperty(properties, 'yield_strength');
  if (yieldProp && isPassEligibleYield(yieldProp)) return 'verified';
  // Materials whose standard defines no yield (gray iron) are verified when
  // their defining strength property is a sourced specified minimum.
  if (yieldProp?.basis === 'not_applicable') {
    const tensile = designBasisProperty(properties, 'tensile_strength');
    if (tensile && tensile.basis === 'minimum_specified' && (tensile.provenanceTier === 'verified' || tensile.provenanceTier === 'manufacturer') && tensile.sourceId) {
      return 'verified';
    }
  }
  return 'unverified';
}

export class MaterialIntelligenceService {
  private get db() {
    return getDb();
  }

  private sourceById(sourceId: string | null): any | null {
    if (!sourceId) return null;
    return this.db.prepare('SELECT * FROM resource_sources WHERE id = ? LIMIT 1;').get(sourceId) as any;
  }

  public getProperties(materialId: string, includeHistory = false): any[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM material_properties WHERE material_id = ? ${includeHistory ? '' : 'AND is_current = 1'}
         ORDER BY property_key ASC, is_design_basis DESC, revision DESC;`
      )
      .all(materialId) as any[];
    return rows.map((r) => mapPropertyRow(r, this.sourceById(r.source_id)));
  }

  public getSources(materialId: string): any[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT s.* FROM resource_sources s
         LEFT JOIN material_properties p ON p.source_id = s.id AND p.material_id = ?
         LEFT JOIN materials_catalog m ON m.source_id = s.id AND m.id = ?
         WHERE p.id IS NOT NULL OR m.id IS NOT NULL
         ORDER BY s.source_name ASC;`
      )
      .all(materialId, materialId) as any[];
    return rows.map(mapSourceRow);
  }

  public getPrices(materialId: string): any[] {
    const rows = this.db
      .prepare('SELECT * FROM material_prices WHERE material_id = ? ORDER BY quotation_date DESC, created_at DESC;')
      .all(materialId) as any[];
    return rows.map((r) => ({
      id: r.id,
      materialId: r.material_id,
      amount: Number(r.amount),
      currency: r.currency,
      priceUnit: r.price_unit,
      supplier: r.supplier || null,
      location: r.location || null,
      sourceId: r.source_id || null,
      source: r.source_id ? mapSourceRow(this.sourceById(r.source_id)) : null,
      quotationDate: r.quotation_date || null,
      productForm: r.product_form || null,
      availabilityStatus: r.availability_status,
      notes: r.notes || null,
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  private syncCatalog(materialId: string): void {
    const properties = this.getProperties(materialId);
    const updates: string[] = [];
    const params: any[] = [];
    for (const [key, cfg] of Object.entries(CATALOG_SYNC)) {
      const p = designBasisProperty(properties, key);
      updates.push(`${cfg.column} = ?`);
      params.push(p ? p.designValue : null);
    }
    const verificationStatus = deriveVerificationStatus(properties);
    updates.push('verification_status = ?');
    params.push(verificationStatus);
    updates.push('property_version = property_version + 1');
    updates.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(materialId);
    this.db.prepare(`UPDATE materials_catalog SET ${updates.join(', ')} WHERE id = ?;`).run(...params);
  }

  private markDependentAnalysesOutdated(materialId: string): number {
    const projects = this.db
      .prepare("SELECT id, parameters FROM projects WHERE deleted_at IS NULL;")
      .all() as any[];
    let marked = 0;
    for (const proj of projects) {
      const params = safeJsonParse<Record<string, any>>(proj.parameters, {});
      if (params.materialId !== materialId) continue;
      const res = this.db
        .prepare('UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = ? AND is_outdated = 0;')
        .run(proj.id) as any;
      marked += Number(res?.changes || 0);
    }
    return marked;
  }

  public addProperty(materialId: string, input: MaterialPropertyInput, actor: ResourceActor, options?: { recordRevision?: boolean }): any {
    const material = this.db.prepare('SELECT id, name, verification_status FROM materials_catalog WHERE id = ? LIMIT 1;').get(materialId) as any;
    if (!material) throw new ResourceNotFoundError(`Material "${materialId}" not found`);
    const v = validatePropertyInput(input);
    if (v.sourceId && !this.sourceById(v.sourceId)) {
      throw new ResourceValidationError(`Source "${v.sourceId}" does not exist; create the source record first.`);
    }
    const now = new Date().toISOString();
    const id = `mprop-${randomUUID().slice(0, 12)}`;
    let outdated = 0;
    runInTransaction(this.db, () => {
      // Supersede an identical current slot (same key/condition/size) instead of duplicating.
      const existing = this.db
        .prepare(
          `SELECT * FROM material_properties
           WHERE material_id = ? AND property_key = ? AND is_current = 1
             AND COALESCE(condition_label, '') = COALESCE(?, '')
             AND COALESCE(size_range, '') = COALESCE(?, '')
           ORDER BY revision DESC LIMIT 1;`
        )
        .get(materialId, v.propertyKey, v.conditionLabel, v.sizeRange) as any;
      const revision = existing ? Number(existing.revision) + 1 : 1;
      if (v.isDesignBasis) {
        this.db
          .prepare('UPDATE material_properties SET is_design_basis = 0 WHERE material_id = ? AND property_key = ? AND is_current = 1;')
          .run(materialId, v.propertyKey);
      }
      this.db
        .prepare(
          `INSERT INTO material_properties (
             id, material_id, property_key, value, value_min, value_max, unit, basis,
             provenance_tier, source_id, condition_label, product_form, size_range,
             temperature_c, is_design_basis, revision, is_current, notes, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?);`
        )
        .run(
          id, materialId, v.propertyKey, v.value, v.valueMin, v.valueMax, v.unit, v.basis,
          v.provenanceTier, v.sourceId, v.conditionLabel, v.productForm, v.sizeRange,
          v.temperatureC, v.isDesignBasis ? 1 : 0, revision,
          [v.notes, v.conversionNote].filter(Boolean).join(' ') || null,
          actor.userId, now, now
        );
      if (existing) {
        this.db
          .prepare('UPDATE material_properties SET is_current = 0, superseded_by = ?, updated_at = ? WHERE id = ?;')
          .run(id, now, existing.id);
      }
      this.syncCatalog(materialId);
      outdated = this.markDependentAnalysesOutdated(materialId);
      // Bulk create/update flows record their own material revision; the
      // property history itself preserves every prior property revision.
      if (options?.recordRevision !== false) {
        recordResourceRevision(this.db, {
          entityType: 'material',
          entityId: materialId,
          changeType: 'updated',
          snapshot: { propertyId: id, propertyKey: v.propertyKey, revision, basis: v.basis, provenanceTier: v.provenanceTier, sourceId: v.sourceId },
          sourceId: v.sourceId,
          changedBy: actor.userId,
          notes: `Property ${v.propertyKey} ${existing ? `revised to revision ${revision}` : 'added'} (${v.basis}, ${v.provenanceTier}). ${outdated} dependent analysis run(s) marked outdated.`,
        });
      }
    });
    return this.getProperties(materialId).find((p) => p.id === id);
  }

  public updateProperty(materialId: string, propertyId: string, patch: Partial<MaterialPropertyInput>, actor: ResourceActor): any {
    const existing = this.db
      .prepare('SELECT * FROM material_properties WHERE id = ? AND material_id = ? AND is_current = 1 LIMIT 1;')
      .get(propertyId, materialId) as any;
    if (!existing) throw new ResourceNotFoundError(`Property "${propertyId}" not found for material "${materialId}"`);
    const merged: MaterialPropertyInput = {
      propertyKey: existing.property_key,
      value: patch.value !== undefined ? patch.value : existing.value,
      valueMin: patch.valueMin !== undefined ? patch.valueMin : existing.value_min,
      valueMax: patch.valueMax !== undefined ? patch.valueMax : existing.value_max,
      unit: patch.unit ?? existing.unit,
      basis: patch.basis ?? existing.basis,
      provenanceTier: patch.provenanceTier ?? existing.provenance_tier,
      sourceId: patch.sourceId !== undefined ? patch.sourceId : existing.source_id,
      conditionLabel: patch.conditionLabel !== undefined ? patch.conditionLabel : existing.condition_label,
      productForm: patch.productForm !== undefined ? patch.productForm : existing.product_form,
      sizeRange: patch.sizeRange !== undefined ? patch.sizeRange : existing.size_range,
      temperatureC: patch.temperatureC !== undefined ? patch.temperatureC : existing.temperature_c,
      isDesignBasis: patch.isDesignBasis !== undefined ? patch.isDesignBasis : Boolean(existing.is_design_basis),
      notes: patch.notes !== undefined ? patch.notes : existing.notes,
    };
    // An estimated value must never be upgraded to verified/manufacturer in place;
    // require a sourced replacement (addProperty with a source) instead.
    if (existing.provenance_tier === 'estimated' && (merged.provenanceTier === 'verified' || merged.provenanceTier === 'manufacturer')) {
      throw new ResourceValidationError(
        'An estimated property cannot be relabelled as verified. Add a new sourced property revision with a source reference instead.'
      );
    }
    return this.addProperty(materialId, merged, actor);
  }

  public createSource(input: {
    sourceName: string;
    sourceType: string;
    organization?: string | null;
    title?: string | null;
    referenceUrl?: string | null;
    documentId?: string | null;
    standardDesignation?: string | null;
    tableSection?: string | null;
    grade?: string | null;
    conditionLabel?: string | null;
    productForm?: string | null;
    publicationDate?: string | null;
    accessDate?: string | null;
    applicabilityNotes?: string | null;
    verificationStatus?: string;
    notes?: string | null;
  }, actor: ResourceActor): any {
    if (!input.sourceName?.trim()) throw new ResourceValidationError('sourceName is required.');
    const validTypes = ['manufacturer_spec', 'standard_derived', 'supplier_quotation', 'engineer_entered', 'demonstration', 'unverified_estimate'];
    if (!validTypes.includes(input.sourceType)) throw new ResourceValidationError(`Invalid sourceType "${input.sourceType}".`);
    if (input.referenceUrl && !/^https?:\/\//i.test(input.referenceUrl)) {
      throw new ResourceValidationError('referenceUrl must be an http(s) URL; do not invent source URLs.');
    }
    const now = new Date().toISOString();
    const id = `src-${randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        `INSERT INTO resource_sources (
           id, source_name, source_type, reference_url, document_id, publication_date,
           retrieval_date, conditions, verification_status, notes, created_by, created_at, updated_at,
           organization, title, standard_designation, table_section, grade, condition_label,
           product_form, access_date, applicability_notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id, input.sourceName.trim(), input.sourceType, input.referenceUrl ?? null,
        input.documentId ?? null, input.publicationDate ?? null, input.accessDate ?? now.slice(0, 10),
        input.conditionLabel ?? null, input.verificationStatus ?? 'unverified',
        input.notes ?? null, actor.userId, now, now,
        input.organization ?? null, input.title ?? null, input.standardDesignation ?? null,
        input.tableSection ?? null, input.grade ?? null, input.conditionLabel ?? null,
        input.productForm ?? null, input.accessDate ?? now.slice(0, 10), input.applicabilityNotes ?? null
      );
    return mapSourceRow(this.sourceById(id));
  }

  public addPrice(materialId: string, input: {
    amount: number;
    currency: string;
    priceUnit: string;
    supplier?: string | null;
    location?: string | null;
    sourceId?: string | null;
    quotationDate?: string | null;
    productForm?: string | null;
    availabilityStatus?: string;
    notes?: string | null;
  }, actor: ResourceActor): any {
    const material = this.db.prepare('SELECT id FROM materials_catalog WHERE id = ? LIMIT 1;').get(materialId) as any;
    if (!material) throw new ResourceNotFoundError(`Material "${materialId}" not found`);
    if (!Number.isFinite(input.amount) || input.amount < 0) {
      throw new ResourceValidationError('Price amount must be a non-negative finite number; never invent market prices.');
    }
    const currency = (input.currency || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new ResourceValidationError('Currency must be a 3-letter code (e.g. PKR, USD).');
    if (!['per_kg', 'per_m', 'per_piece', 'per_tonne'].includes(input.priceUnit)) {
      throw new ResourceValidationError('priceUnit must be per_kg, per_m, per_piece or per_tonne.');
    }
    if (!input.quotationDate) {
      throw new ResourceValidationError('A quotation/observation date is required so old prices are never presented as current.');
    }
    if (input.sourceId && !this.sourceById(input.sourceId)) {
      throw new ResourceValidationError(`Source "${input.sourceId}" does not exist.`);
    }
    const now = new Date().toISOString();
    const id = `mprice-${randomUUID().slice(0, 12)}`;
    this.db
      .prepare(
        `INSERT INTO material_prices (
           id, material_id, amount, currency, price_unit, supplier, location, source_id,
           quotation_date, product_form, availability_status, notes, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id, materialId, input.amount, currency, input.priceUnit,
        input.supplier ?? null, input.location ?? null, input.sourceId ?? null,
        input.quotationDate, input.productForm ?? null, input.availabilityStatus ?? 'unknown',
        input.notes ?? null, actor.userId, now, now
      );
    return this.getPrices(materialId).find((p) => p.id === id);
  }

  public listIncomplete(): any[] {
    const materials = this.db
      .prepare('SELECT id, name, category, family, grade, verification_status FROM materials_catalog WHERE COALESCE(is_archived, 0) = 0 ORDER BY name ASC;')
      .all() as any[];
    return materials
      .map((m) => {
        const completeness = computeCompleteness(this.getProperties(m.id));
        return {
          id: m.id,
          name: m.name,
          category: m.category,
          family: m.family ?? m.category,
          grade: m.grade ?? null,
          verificationStatus: m.verification_status,
          completeness,
          incomplete: completeness.shaftBlockers.length > 0 || completeness.missingProperties.length > 0,
        };
      })
      .filter((m) => m.incomplete);
  }
}

export const materialIntelligence = new MaterialIntelligenceService();

// ─────────────────────────────────────────────────────────────────────────────
// Postgres variants (production path)
// ─────────────────────────────────────────────────────────────────────────────

async function pgSourceById(sourceId: string | null): Promise<any | null> {
  if (!sourceId) return null;
  return pgQueryOne('SELECT * FROM resource_sources WHERE id = $1 LIMIT 1;', [sourceId]);
}

export async function getMaterialPropertiesPg(materialId: string, includeHistory = false): Promise<any[]> {
  const rows = await pgQuery(
    `SELECT * FROM material_properties WHERE material_id = $1 ${includeHistory ? '' : 'AND is_current = 1'}
     ORDER BY property_key ASC, is_design_basis DESC, revision DESC;`,
    [materialId]
  );
  const out: any[] = [];
  for (const r of rows) out.push(mapPropertyRow(r, await pgSourceById(r.source_id)));
  return out;
}

export async function getMaterialPricesPg(materialId: string): Promise<any[]> {
  const rows = await pgQuery(
    'SELECT * FROM material_prices WHERE material_id = $1 ORDER BY quotation_date DESC, created_at DESC;',
    [materialId]
  );
  const out: any[] = [];
  for (const r of rows) {
    out.push({
      id: r.id, materialId: r.material_id, amount: Number(r.amount), currency: r.currency,
      priceUnit: r.price_unit, supplier: r.supplier || null, location: r.location || null,
      sourceId: r.source_id || null,
      source: r.source_id ? mapSourceRow(await pgSourceById(r.source_id)) : null,
      quotationDate: r.quotation_date || null, productForm: r.product_form || null,
      availabilityStatus: r.availability_status, notes: r.notes || null,
      createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
    });
  }
  return out;
}

export async function addMaterialPropertyPg(materialId: string, input: MaterialPropertyInput, actor: ResourceActor): Promise<any> {
  const material = await pgQueryOne('SELECT id FROM materials_catalog WHERE id = $1 LIMIT 1;', [materialId]);
  if (!material) throw new ResourceNotFoundError(`Material "${materialId}" not found`);
  const v = validatePropertyInput(input);
  if (v.sourceId && !(await pgSourceById(v.sourceId))) {
    throw new ResourceValidationError(`Source "${v.sourceId}" does not exist; create the source record first.`);
  }
  const now = new Date().toISOString();
  const id = `mprop-${randomUUID().slice(0, 12)}`;
  const existing = await pgQueryOne(
    `SELECT * FROM material_properties
     WHERE material_id = $1 AND property_key = $2 AND is_current = 1
       AND COALESCE(condition_label, '') = COALESCE($3, '')
       AND COALESCE(size_range, '') = COALESCE($4, '')
     ORDER BY revision DESC LIMIT 1;`,
    [materialId, v.propertyKey, v.conditionLabel, v.sizeRange]
  );
  const revision = existing ? Number(existing.revision) + 1 : 1;
  if (v.isDesignBasis) {
    await pgExecute('UPDATE material_properties SET is_design_basis = 0 WHERE material_id = $1 AND property_key = $2 AND is_current = 1;', [materialId, v.propertyKey]);
  }
  await pgExecute(
    `INSERT INTO material_properties (
       id, material_id, property_key, value, value_min, value_max, unit, basis,
       provenance_tier, source_id, condition_label, product_form, size_range,
       temperature_c, is_design_basis, revision, is_current, notes, created_by, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,1,$17,$18,$19,$19);`,
    [
      id, materialId, v.propertyKey, v.value, v.valueMin, v.valueMax, v.unit, v.basis,
      v.provenanceTier, v.sourceId, v.conditionLabel, v.productForm, v.sizeRange,
      v.temperatureC, v.isDesignBasis ? 1 : 0, revision,
      [v.notes, v.conversionNote].filter(Boolean).join(' ') || null, actor.userId, now,
    ]
  );
  if (existing) {
    await pgExecute('UPDATE material_properties SET is_current = 0, superseded_by = $1, updated_at = $2 WHERE id = $3;', [id, now, existing.id]);
  }
  await syncCatalogPg(materialId);
  await markDependentAnalysesOutdatedPg(materialId);
  const props = await getMaterialPropertiesPg(materialId);
  return props.find((p) => p.id === id);
}

async function syncCatalogPg(materialId: string): Promise<void> {
  const properties = await getMaterialPropertiesPg(materialId);
  const sets: string[] = [];
  const params: any[] = [];
  let i = 1;
  for (const [key, cfg] of Object.entries(CATALOG_SYNC)) {
    const p = designBasisProperty(properties, key);
    sets.push(`${cfg.column} = $${i++}`);
    params.push(p ? p.designValue : null);
  }
  sets.push(`verification_status = $${i++}`);
  params.push(deriveVerificationStatus(properties));
  sets.push('property_version = property_version + 1');
  sets.push(`updated_at = $${i++}`);
  params.push(new Date().toISOString());
  params.push(materialId);
  await pgExecute(`UPDATE materials_catalog SET ${sets.join(', ')} WHERE id = $${i};`, params);
}

async function markDependentAnalysesOutdatedPg(materialId: string): Promise<void> {
  const projects = await pgQuery('SELECT id, parameters FROM projects WHERE deleted_at IS NULL;');
  for (const proj of projects) {
    const params = safeJsonParse<Record<string, any>>(proj.parameters, {});
    if (params.materialId !== materialId) continue;
    await pgExecute('UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = $1 AND is_outdated = 0;', [proj.id]);
  }
}

export async function createMaterialSourcePg(input: Parameters<MaterialIntelligenceService['createSource']>[0], actor: ResourceActor): Promise<any> {
  if (!input.sourceName?.trim()) throw new ResourceValidationError('sourceName is required.');
  const validTypes = ['manufacturer_spec', 'standard_derived', 'supplier_quotation', 'engineer_entered', 'demonstration', 'unverified_estimate'];
  if (!validTypes.includes(input.sourceType)) throw new ResourceValidationError(`Invalid sourceType "${input.sourceType}".`);
  if (input.referenceUrl && !/^https?:\/\//i.test(input.referenceUrl)) {
    throw new ResourceValidationError('referenceUrl must be an http(s) URL; do not invent source URLs.');
  }
  const now = new Date().toISOString();
  const id = `src-${randomUUID().slice(0, 12)}`;
  await pgExecute(
    `INSERT INTO resource_sources (
       id, source_name, source_type, reference_url, document_id, publication_date,
       retrieval_date, conditions, verification_status, notes, created_by, created_at, updated_at,
       organization, title, standard_designation, table_section, grade, condition_label,
       product_form, access_date, applicability_notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21);`,
    [
      id, input.sourceName.trim(), input.sourceType, input.referenceUrl ?? null,
      input.documentId ?? null, input.publicationDate ?? null, input.accessDate ?? now.slice(0, 10),
      input.conditionLabel ?? null, input.verificationStatus ?? 'unverified',
      input.notes ?? null, actor.userId, now,
      input.organization ?? null, input.title ?? null, input.standardDesignation ?? null,
      input.tableSection ?? null, input.grade ?? null, input.conditionLabel ?? null,
      input.productForm ?? null, input.accessDate ?? now.slice(0, 10), input.applicabilityNotes ?? null,
    ]
  );
  return mapSourceRow(await pgSourceById(id));
}

export async function addMaterialPricePg(materialId: string, input: Parameters<MaterialIntelligenceService['addPrice']>[1], actor: ResourceActor): Promise<any> {
  const material = await pgQueryOne('SELECT id FROM materials_catalog WHERE id = $1 LIMIT 1;', [materialId]);
  if (!material) throw new ResourceNotFoundError(`Material "${materialId}" not found`);
  if (!Number.isFinite(input.amount) || input.amount < 0) {
    throw new ResourceValidationError('Price amount must be a non-negative finite number; never invent market prices.');
  }
  const currency = (input.currency || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new ResourceValidationError('Currency must be a 3-letter code (e.g. PKR, USD).');
  if (!['per_kg', 'per_m', 'per_piece', 'per_tonne'].includes(input.priceUnit)) {
    throw new ResourceValidationError('priceUnit must be per_kg, per_m, per_piece or per_tonne.');
  }
  if (!input.quotationDate) {
    throw new ResourceValidationError('A quotation/observation date is required so old prices are never presented as current.');
  }
  if (input.sourceId && !(await pgSourceById(input.sourceId))) {
    throw new ResourceValidationError(`Source "${input.sourceId}" does not exist.`);
  }
  const now = new Date().toISOString();
  const id = `mprice-${randomUUID().slice(0, 12)}`;
  await pgExecute(
    `INSERT INTO material_prices (
       id, material_id, amount, currency, price_unit, supplier, location, source_id,
       quotation_date, product_form, availability_status, notes, created_by, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14);`,
    [
      id, materialId, input.amount, currency, input.priceUnit,
      input.supplier ?? null, input.location ?? null, input.sourceId ?? null,
      input.quotationDate, input.productForm ?? null, input.availabilityStatus ?? 'unknown',
      input.notes ?? null, actor.userId, now,
    ]
  );
  const prices = await getMaterialPricesPg(materialId);
  return prices.find((p) => p.id === id);
}

export async function listIncompleteMaterialsPg(): Promise<any[]> {
  const materials = await pgQuery(
    'SELECT id, name, category, family, grade, verification_status FROM materials_catalog WHERE is_archived = 0 ORDER BY name ASC;'
  );
  const out: any[] = [];
  for (const m of materials) {
    const completeness = computeCompleteness(await getMaterialPropertiesPg(m.id));
    if (completeness.shaftBlockers.length > 0 || completeness.missingProperties.length > 0) {
      out.push({
        id: m.id, name: m.name, category: m.category, family: m.family ?? m.category,
        grade: m.grade ?? null, verificationStatus: m.verification_status, completeness, incomplete: true,
      });
    }
  }
  return out;
}
