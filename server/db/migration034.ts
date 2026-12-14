import type { DatabaseSync } from 'node:sqlite';
import { MATERIALS_SEED, MATERIAL_SOURCES_SEED, propertyDesignValue } from './materialSeedData.js';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

function tableColumns(database: DatabaseSync, table: string): string[] {
  return (database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[]).map((c) => c.name);
}

/**
 * Migration 034: Materials Intelligence (Phase 6).
 *
 * 1. Extends `resource_sources` with full provenance fields (organization,
 *    title, standard, table/section, grade, condition, product form,
 *    access date, applicability).
 * 2. Rebuilds `materials_catalog` so yield/tensile/elastic/density can be
 *    NULL — a missing property must be representable without inventing a
 *    placeholder value (e.g. gray cast iron has no specified yield
 *    strength). Adds family / product_form / temper / property_version.
 * 3. Adds `material_properties` (property-level values with basis,
 *    provenance tier, source, condition, size range and revision history)
 *    and `material_prices` (supplier quotations, kept separate from
 *    engineering properties; no prices are seeded).
 * 4. Adds CAD material assignment columns to `cad_models`.
 * 5. Seeds sourced materials/properties from materialSeedData.ts and
 *    revises existing records (1045, 304, 6061-T6, 4340) to sourced
 *    values, writing revision-history entries. Historical analysis
 *    snapshots are untouched.
 */
export function migration034_materials_intelligence(database: DatabaseSync): void {
  const now = new Date().toISOString();

  // ── 1. Provenance fields on resource_sources ────────────────────────────
  addColumnIfMissing(database, 'resource_sources', 'organization', 'TEXT');
  addColumnIfMissing(database, 'resource_sources', 'title', 'TEXT');
  addColumnIfMissing(database, 'resource_sources', 'standard_designation', 'TEXT');
  addColumnIfMissing(database, 'resource_sources', 'table_section', 'TEXT');
  addColumnIfMissing(database, 'resource_sources', 'grade', 'TEXT');
  addColumnIfMissing(database, 'resource_sources', 'condition_label', 'TEXT');
  addColumnIfMissing(database, 'resource_sources', 'product_form', 'TEXT');
  addColumnIfMissing(database, 'resource_sources', 'access_date', 'TEXT');
  addColumnIfMissing(database, 'resource_sources', 'applicability_notes', 'TEXT');

  // ── 2. Rebuild materials_catalog with nullable engineering values ──────
  const existingCols = tableColumns(database, 'materials_catalog');
  const newTableColumns: Array<[string, string]> = [
    ['id', 'TEXT PRIMARY KEY'],
    ['name', 'TEXT NOT NULL'],
    ['category', 'TEXT NOT NULL'],
    ['designation', 'TEXT'],
    ['specification', 'TEXT'],
    ['yield_strength', 'REAL'],
    ['tensile_strength', 'REAL'],
    ['elastic_modulus', 'REAL'],
    ['density', 'REAL'],
    ['poissons_ratio', 'REAL'],
    ['max_operating_temp_c', 'REAL'],
    ['properties_json', "TEXT NOT NULL DEFAULT '{}'"],
    ['resource_origin', "TEXT NOT NULL DEFAULT 'system'"],
    ['created_by', "TEXT DEFAULT 'system'"],
    ['created_at', 'TEXT NOT NULL'],
    ['updated_at', 'TEXT NOT NULL'],
    ['grade', 'TEXT'],
    ['standard_designation', 'TEXT'],
    ['manufacturer_or_supplier', 'TEXT'],
    ['hardness_hb', 'REAL'],
    ['hardness_hrc', 'REAL'],
    ['hardness_hv', 'REAL'],
    ['thermal_conductivity_w_mk', 'REAL'],
    ['specific_heat_j_kgk', 'REAL'],
    ['iso_material_group', 'TEXT'],
    ['machinability_rating', 'REAL'],
    ['machinability_method', 'TEXT'],
    ['heat_treatment_conditions', 'TEXT'],
    ['suitable_processes_json', 'TEXT'],
    ['workspace_id', 'TEXT'],
    ['is_archived', 'INTEGER NOT NULL DEFAULT 0'],
    ['archived_at', 'TEXT'],
    ['archived_by', 'TEXT'],
    ['source_id', 'TEXT'],
    ['source_type', "TEXT NOT NULL DEFAULT 'standard_derived'"],
    ['verification_status', "TEXT NOT NULL DEFAULT 'unverified'"],
    ['family', 'TEXT'],
    ['product_form', 'TEXT'],
    ['temper', 'TEXT'],
    ['property_version', 'INTEGER NOT NULL DEFAULT 1'],
  ];
  const newColNames = newTableColumns.map(([n]) => n);
  const sharedCols = newColNames.filter((n) => existingCols.includes(n));

  // Safe rebuild: a plain DROP would cascade-delete machining profiles
  // and null out component material references, so snapshot every child
  // table that references materials_catalog and restore it afterwards.
  const childTables = (
    database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%';").all() as { name: string }[]
  )
    .map((t) => t.name)
    .filter((name) => {
      if (name === 'materials_catalog') return false;
      const fks = database.prepare(`PRAGMA foreign_key_list(${name});`).all() as { table: string }[];
      return fks.some((fk) => fk.table === 'materials_catalog');
    });
  for (const child of childTables) {
    database.exec(`CREATE TEMP TABLE _p6_snapshot_${child} AS SELECT * FROM ${child};`);
  }

  database.exec('PRAGMA defer_foreign_keys = ON;');
  database.exec(`
    CREATE TABLE materials_catalog_new (
      ${newTableColumns.map(([n, d]) => `${n} ${d}`).join(',\n      ')}
    );
  `);
  database.exec(`
    INSERT INTO materials_catalog_new (${sharedCols.join(', ')})
    SELECT ${sharedCols.join(', ')} FROM materials_catalog;
  `);
  database.exec('DROP TABLE materials_catalog;');
  database.exec('ALTER TABLE materials_catalog_new RENAME TO materials_catalog;');

  for (const child of childTables) {
    database.exec(`INSERT OR REPLACE INTO ${child} SELECT * FROM _p6_snapshot_${child};`);
    database.exec(`DROP TABLE _p6_snapshot_${child};`);
  }
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_materials_iso ON materials_catalog(iso_material_group, category, is_archived);
    CREATE INDEX IF NOT EXISTS idx_materials_ws ON materials_catalog(workspace_id, is_archived);
    CREATE INDEX IF NOT EXISTS idx_materials_family ON materials_catalog(family, category, is_archived);
    CREATE INDEX IF NOT EXISTS idx_materials_grade ON materials_catalog(grade, standard_designation);
  `);
  const fkViolations = database.prepare('PRAGMA foreign_key_check;').all() as unknown[];
  if (fkViolations.length > 0) {
    throw new Error(`Migration 034: foreign key violations after materials_catalog rebuild: ${JSON.stringify(fkViolations)}`);
  }

  // ── 3. Property-level records and supplier prices ──────────────────────
  database.exec(`
    CREATE TABLE IF NOT EXISTS material_properties (
      id TEXT PRIMARY KEY,
      material_id TEXT NOT NULL REFERENCES materials_catalog(id) ON DELETE CASCADE,
      property_key TEXT NOT NULL,
      value REAL,
      value_min REAL,
      value_max REAL,
      unit TEXT NOT NULL,
      basis TEXT NOT NULL CHECK(basis IN (
        'minimum_specified', 'typical', 'range', 'maximum_specified',
        'user_provided', 'estimated', 'not_applicable'
      )),
      provenance_tier TEXT NOT NULL CHECK(provenance_tier IN ('verified', 'manufacturer', 'user', 'estimated')),
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      condition_label TEXT,
      product_form TEXT,
      size_range TEXT,
      temperature_c REAL,
      is_design_basis INTEGER NOT NULL DEFAULT 0 CHECK(is_design_basis IN (0, 1)),
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
      is_current INTEGER NOT NULL DEFAULT 1 CHECK(is_current IN (0, 1)),
      superseded_by TEXT,
      notes TEXT,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mat_props_material ON material_properties(material_id, is_current, property_key);
    CREATE INDEX IF NOT EXISTS idx_mat_props_key ON material_properties(property_key, is_current);

    CREATE TABLE IF NOT EXISTS material_prices (
      id TEXT PRIMARY KEY,
      material_id TEXT NOT NULL REFERENCES materials_catalog(id) ON DELETE CASCADE,
      amount REAL NOT NULL CHECK(amount >= 0),
      currency TEXT NOT NULL,
      price_unit TEXT NOT NULL CHECK(price_unit IN ('per_kg', 'per_m', 'per_piece', 'per_tonne')),
      supplier TEXT,
      location TEXT,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      quotation_date TEXT,
      product_form TEXT,
      availability_status TEXT NOT NULL DEFAULT 'unknown' CHECK(availability_status IN ('available', 'unavailable', 'unknown')),
      notes TEXT,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mat_prices_material ON material_prices(material_id, quotation_date DESC);
  `);

  // ── 4. CAD material assignment columns ─────────────────────────────────
  addColumnIfMissing(database, 'cad_models', 'material_id', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'material_snapshot_json', 'TEXT');

  // ── 5. Seed sources ────────────────────────────────────────────────────
  const insertSource = database.prepare(`
    INSERT OR IGNORE INTO resource_sources (
      id, source_name, source_type, reference_url, document_id, publication_date,
      retrieval_date, conditions, verification_status, notes, created_by, created_at, updated_at,
      organization, title, standard_designation, table_section, grade, condition_label,
      product_form, access_date, applicability_notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
  `);
  for (const s of MATERIAL_SOURCES_SEED) {
    insertSource.run(
      s.id, s.sourceName, s.sourceType, s.referenceUrl, s.documentId, s.publicationDate,
      s.accessDate, s.conditionLabel, s.verificationStatus, s.notes, now, now,
      s.organization, s.title, s.standardDesignation, s.tableSection, s.grade,
      s.conditionLabel, s.productForm, s.accessDate, s.notes
    );
  }

  // ── 6. Seed / revise materials and their properties ────────────────────
  const insertMaterial = database.prepare(`
    INSERT OR IGNORE INTO materials_catalog (
      id, name, category, designation, specification, yield_strength, tensile_strength,
      elastic_modulus, density, poissons_ratio, max_operating_temp_c, properties_json,
      resource_origin, created_by, created_at, updated_at,
      grade, standard_designation, hardness_hb, thermal_conductivity_w_mk, specific_heat_j_kgk,
      heat_treatment_conditions, source_id, source_type, verification_status,
      family, product_form, temper, property_version, iso_material_group
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'system', 'system', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?);
  `);
  const updateMaterial = database.prepare(`
    UPDATE materials_catalog SET
      name = ?, category = ?, designation = ?, specification = ?,
      yield_strength = ?, tensile_strength = ?, elastic_modulus = ?, density = ?,
      poissons_ratio = ?, properties_json = ?, updated_at = ?,
      grade = ?, standard_designation = ?, hardness_hb = ?,
      thermal_conductivity_w_mk = ?, specific_heat_j_kgk = ?,
      heat_treatment_conditions = ?, source_id = ?, verification_status = ?,
      family = ?, product_form = ?, temper = ?, property_version = property_version + 1,
      iso_material_group = COALESCE(?, iso_material_group)
    WHERE id = ?;
  `);
  const insertProperty = database.prepare(`
    INSERT OR IGNORE INTO material_properties (
      id, material_id, property_key, value, value_min, value_max, unit, basis,
      provenance_tier, source_id, condition_label, product_form, size_range,
      temperature_c, is_design_basis, revision, is_current, notes, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, 'system', ?, ?);
  `);
  const insertRevision = database.prepare(`
    INSERT OR IGNORE INTO resource_revision_history (
      id, entity_type, entity_id, version_number, change_type, snapshot_json,
      source_id, changed_by, changed_at, notes
    ) VALUES (?, 'material', ?, ?, 'updated', ?, ?, 'system', ?, ?);
  `);

  for (const m of MATERIALS_SEED) {
    const existing = database.prepare('SELECT id, properties_json, resource_origin FROM materials_catalog WHERE id = ? LIMIT 1;').get(m.id) as
      | { id: string; properties_json: string; resource_origin: string }
      | undefined;

    const propsJson = {
      id: m.id,
      name: m.name,
      category: m.category,
      family: m.family,
      grade: m.grade,
      designation: m.designation,
      standardDesignation: m.standardDesignation,
      specification: m.specification,
      condition: m.condition,
      heatTreatmentConditions: m.heatTreatment,
      productForm: m.productForm,
      temper: m.temper ?? null,
      yieldStrength: m.design.yieldStrength,
      tensileStrength: m.design.tensileStrength,
      elasticModulus: m.design.elasticModulusGPa,
      density: m.design.density,
      poissonsRatio: m.design.poissonsRatio,
      shearModulus: m.design.shearModulusGPa,
      hardnessHB: m.design.hardnessHB,
      thermalExpansion: m.design.thermalExpansion,
      description: m.description,
      verificationStatus: m.verificationStatus,
      sourceId: m.primarySourceId,
      sourceCitation: MATERIAL_SOURCES_SEED.find((s) => s.id === m.primarySourceId)?.sourceName ?? null,
    };

    const thermalK = propertyDesignValue(m.properties.find((p) => p.propertyKey === 'thermal_conductivity' && p.isDesignBasis) ?? {});
    const specificHeat = propertyDesignValue(m.properties.find((p) => p.propertyKey === 'specific_heat' && p.isDesignBasis) ?? {});

    if (!existing) {
      insertMaterial.run(
        m.id, m.name, m.category, m.designation, m.specification,
        m.design.yieldStrength, m.design.tensileStrength, m.design.elasticModulusGPa,
        m.design.density, m.design.poissonsRatio, JSON.stringify(propsJson), now, now,
        m.grade, m.standardDesignation, m.design.hardnessHB, thermalK, specificHeat,
        m.heatTreatment, m.primarySourceId,
        MATERIAL_SOURCES_SEED.find((s) => s.id === m.primarySourceId)?.sourceType ?? 'standard_derived',
        m.verificationStatus, m.family, m.productForm, m.temper ?? null, m.isoGroup ?? null
      );
    } else if (m.reviseExisting || existing.resource_origin === 'system') {
      // The sourced seed is authoritative for system records (the base
      // catalog seed may have inserted the same IDs earlier with legacy
      // unverified values). User-origin records are never overwritten.
      updateMaterial.run(
        m.name, m.category, m.designation, m.specification,
        m.design.yieldStrength, m.design.tensileStrength, m.design.elasticModulusGPa,
        m.design.density, m.design.poissonsRatio, JSON.stringify(propsJson), now,
        m.grade, m.standardDesignation, m.design.hardnessHB, thermalK, specificHeat,
        m.heatTreatment, m.primarySourceId, m.verificationStatus,
        m.family, m.productForm, m.temper ?? null, m.isoGroup ?? null, m.id
      );
      const revCount = database
        .prepare("SELECT COUNT(*) AS c FROM resource_revision_history WHERE entity_type = 'material' AND entity_id = ?;")
        .get(m.id) as { c: number };
      insertRevision.run(
        `rev-p6-${m.id}-${Number(revCount?.c || 0) + 1}`,
        m.id,
        Number(revCount?.c || 0) + 1,
        existing.properties_json || '{}',
        m.primarySourceId,
        now,
        'Phase 6: revised to sourced property values (see material_properties). Prior values preserved in this revision snapshot.'
      );
    }

    m.properties.forEach((p, idx) => {
      insertProperty.run(
        `mprop-${m.id}-${p.propertyKey}-${idx + 1}`,
        m.id,
        p.propertyKey,
        p.value ?? null,
        p.valueMin ?? null,
        p.valueMax ?? null,
        p.unit,
        p.basis,
        p.provenanceTier,
        p.sourceId,
        p.conditionLabel ?? m.condition,
        p.productForm ?? m.productForm,
        p.sizeRange ?? null,
        p.temperatureC ?? null,
        p.isDesignBasis ? 1 : 0,
        p.notes ?? null,
        now,
        now
      );
    });
  }

  // Backfill family/product_form for legacy records from category where absent.
  database.exec(`
    UPDATE materials_catalog SET family = category WHERE family IS NULL;
  `);
}
