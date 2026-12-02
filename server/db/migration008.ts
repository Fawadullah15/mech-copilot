import { DatabaseSync } from 'node:sqlite';
import {
  ADDITIONAL_SYSTEM_MATERIALS,
  MATERIAL_METADATA_BACKFILL,
  SEED_CUTTING_PARAMETERS,
  SEED_CUTTING_TOOLS,
  SEED_MACHINES,
  SEED_OPERATIONS,
  SEED_PRICING_COUNTRIES,
  SEED_RESOURCE_SOURCES,
  SEED_TOOL_HOLDERS,
  STANDARD_UNCONFIGURED_RATE_TEMPLATES,
} from '../services/manufacturingResourceSeed.js';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 008: Manufacturing Intelligence Database & Engineering Resource Management (Phase 2).
 * Extends existing materials_catalog cleanly and adds provenance-backed tables for:
 * - resource_sources & resource_revision_history
 * - material_machining_profiles
 * - cnc_machines, machine_axes_limits, machine_spindle_curves
 * - tool_holders, cutting_tools, tool_material_compatibility
 * - manufacturing_operations, cutting_parameter_recommendations
 * - country_pricing_profiles, pricing_rates, pricing_rate_history, currency_exchange_rates
 */
export function migration008_manufacturing_resource_database(database: DatabaseSync): void {
  const now = new Date().toISOString();

  // 1. Provenance & Revision History Tables
  database.exec(`
    CREATE TABLE IF NOT EXISTS resource_sources (
      id TEXT PRIMARY KEY,
      source_name TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN (
        'manufacturer_spec', 'standard_derived', 'supplier_quotation',
        'engineer_entered', 'demonstration', 'unverified_estimate'
      )),
      reference_url TEXT,
      document_id TEXT,
      publication_date TEXT,
      retrieval_date TEXT,
      conditions TEXT,
      verification_status TEXT NOT NULL DEFAULT 'verified' CHECK(verification_status IN (
        'verified', 'unverified', 'unconfigured', 'superseded', 'archived'
      )),
      notes TEXT,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      created_by TEXT DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_resource_sources_type ON resource_sources(source_type, verification_status);

    CREATE TABLE IF NOT EXISTS resource_revision_history (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      version_number INTEGER NOT NULL CHECK(version_number >= 1),
      change_type TEXT NOT NULL CHECK(change_type IN ('created', 'updated', 'archived', 'restored', 'imported')),
      snapshot_json TEXT NOT NULL,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      notes TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_res_rev_entity ON resource_revision_history(entity_type, entity_id, version_number DESC);
  `);

  // 2. Extend existing materials_catalog in-place (preserving all existing records & schema)
  addColumnIfMissing(database, 'materials_catalog', 'grade', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'standard_designation', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'manufacturer_or_supplier', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'hardness_hb', 'REAL');
  addColumnIfMissing(database, 'materials_catalog', 'hardness_hrc', 'REAL');
  addColumnIfMissing(database, 'materials_catalog', 'hardness_hv', 'REAL');
  addColumnIfMissing(database, 'materials_catalog', 'thermal_conductivity_w_mk', 'REAL');
  addColumnIfMissing(database, 'materials_catalog', 'specific_heat_j_kgk', 'REAL');
  addColumnIfMissing(database, 'materials_catalog', 'iso_material_group', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'machinability_rating', 'REAL');
  addColumnIfMissing(database, 'materials_catalog', 'machinability_method', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'heat_treatment_conditions', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'suitable_processes_json', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'workspace_id', 'TEXT REFERENCES workspaces(id) ON DELETE CASCADE');
  addColumnIfMissing(database, 'materials_catalog', 'is_archived', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(database, 'materials_catalog', 'archived_at', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'archived_by', 'TEXT');
  addColumnIfMissing(database, 'materials_catalog', 'source_id', 'TEXT REFERENCES resource_sources(id) ON DELETE SET NULL');
  addColumnIfMissing(database, 'materials_catalog', 'source_type', "TEXT NOT NULL DEFAULT 'standard_derived'");
  addColumnIfMissing(database, 'materials_catalog', 'verification_status', "TEXT NOT NULL DEFAULT 'verified'");

  // 3. Material Machining Profiles, CNC Machines, Tools, Cutting Params & Regional Pricing Tables
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_materials_iso ON materials_catalog(iso_material_group, category, is_archived);
    CREATE INDEX IF NOT EXISTS idx_materials_ws ON materials_catalog(workspace_id, is_archived);

    CREATE TABLE IF NOT EXISTS material_machining_profiles (
      id TEXT PRIMARY KEY,
      material_id TEXT NOT NULL REFERENCES materials_catalog(id) ON DELETE CASCADE,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      iso_group TEXT CHECK(iso_group IN ('P', 'M', 'K', 'N', 'S', 'H')),
      condition_label TEXT NOT NULL DEFAULT 'Standard',
      hardness_min_hb REAL,
      hardness_max_hb REAL,
      machinability_index REAL,
      machinability_reference_method TEXT,
      specific_cutting_force_kc11_n_mm2 REAL,
      kc_mc_exponent REAL,
      specific_cutting_force_conditions TEXT,
      rec_cutting_speed_min_m_min REAL,
      rec_cutting_speed_max_m_min REAL,
      rec_feed_min_mm_rev REAL,
      rec_feed_max_mm_rev REAL,
      rec_doc_min_mm REAL,
      rec_doc_max_mm REAL,
      recommended_coolant TEXT,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'standard_derived',
      verification_status TEXT NOT NULL DEFAULT 'verified',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(material_id, condition_label)
    );

    CREATE INDEX IF NOT EXISTS idx_mat_mach_mat ON material_machining_profiles(material_id, iso_group);

    CREATE TABLE IF NOT EXISTS cnc_machines (
      id TEXT PRIMARY KEY,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      manufacturer TEXT NOT NULL,
      model TEXT NOT NULL,
      machine_category TEXT NOT NULL CHECK(machine_category IN (
        '2_AXIS_LATHE', 'TURNING_CENTER', '3_AXIS_VMC', '3_AXIS_HMC', '4_AXIS_MC', '5_AXIS_MC'
      )),
      controlled_axes INTEGER NOT NULL CHECK(controlled_axes >= 2),
      description TEXT,
      control_system TEXT,
      max_workpiece_length_mm REAL,
      max_workpiece_width_mm REAL,
      max_workpiece_height_mm REAL,
      x_travel_mm REAL,
      y_travel_mm REAL,
      z_travel_mm REAL,
      max_turning_diameter_mm REAL,
      max_turning_length_mm REAL,
      table_length_mm REAL,
      table_width_mm REAL,
      max_workpiece_weight_kg REAL,
      spindle_speed_min_rpm INTEGER NOT NULL CHECK(spindle_speed_min_rpm >= 0),
      spindle_speed_max_rpm INTEGER NOT NULL CHECK(spindle_speed_max_rpm >= spindle_speed_min_rpm),
      max_spindle_power_kw REAL NOT NULL CHECK(max_spindle_power_kw > 0),
      continuous_spindle_power_kw REAL,
      max_spindle_torque_nm REAL NOT NULL CHECK(max_spindle_torque_nm > 0),
      tool_changer_capacity INTEGER NOT NULL DEFAULT 1,
      max_feed_rate_mm_min REAL,
      rapid_traverse_x_mm_min REAL,
      rapid_traverse_y_mm_min REAL,
      rapid_traverse_z_mm_min REAL,
      workholding_compatibility_json TEXT NOT NULL DEFAULT '[]',
      coolant_systems_json TEXT NOT NULL DEFAULT '[]',
      country_code TEXT,
      machine_hour_rate_amount REAL,
      machine_hour_rate_currency TEXT,
      machine_status TEXT NOT NULL DEFAULT 'active' CHECK(machine_status IN ('active', 'maintenance', 'inactive', 'archived')),
      is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1)),
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'manufacturer_spec',
      verification_status TEXT NOT NULL DEFAULT 'verified',
      resource_origin TEXT NOT NULL DEFAULT 'system' CHECK(resource_origin IN ('system', 'user')),
      created_by TEXT DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cnc_machines_cat ON cnc_machines(machine_category, is_archived);
    CREATE INDEX IF NOT EXISTS idx_cnc_machines_ws ON cnc_machines(workspace_id, is_archived);

    CREATE TABLE IF NOT EXISTS machine_axes_limits (
      id TEXT PRIMARY KEY,
      machine_id TEXT NOT NULL REFERENCES cnc_machines(id) ON DELETE CASCADE,
      axis_name TEXT NOT NULL,
      axis_type TEXT NOT NULL CHECK(axis_type IN ('linear', 'rotary')),
      min_limit REAL NOT NULL,
      max_limit REAL NOT NULL,
      unit TEXT NOT NULL,
      max_feed_rate REAL,
      rapid_rate REAL,
      positioning_accuracy TEXT,
      repeatability TEXT,
      UNIQUE(machine_id, axis_name)
    );

    CREATE TABLE IF NOT EXISTS machine_spindle_curves (
      id TEXT PRIMARY KEY,
      machine_id TEXT NOT NULL REFERENCES cnc_machines(id) ON DELETE CASCADE,
      rpm INTEGER NOT NULL CHECK(rpm >= 0),
      power_kw REAL NOT NULL CHECK(power_kw >= 0),
      torque_nm REAL NOT NULL CHECK(torque_nm >= 0),
      duty_rating TEXT NOT NULL DEFAULT 'continuous' CHECK(duty_rating IN ('continuous', 'intermittent_s6', 'peak')),
      gear_range TEXT,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      notes TEXT,
      UNIQUE(machine_id, rpm, duty_rating)
    );

    CREATE INDEX IF NOT EXISTS idx_spindle_curve_mach ON machine_spindle_curves(machine_id, rpm ASC);

    CREATE TABLE IF NOT EXISTS tool_holders (
      id TEXT PRIMARY KEY,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      manufacturer TEXT NOT NULL,
      model TEXT NOT NULL,
      holder_type TEXT NOT NULL,
      spindle_interface TEXT NOT NULL,
      clamping_diameter_min_mm REAL,
      clamping_diameter_max_mm REAL,
      gauge_length_mm REAL,
      max_rpm INTEGER,
      coolant_through INTEGER NOT NULL DEFAULT 0 CHECK(coolant_through IN (0, 1)),
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'standard_derived',
      verification_status TEXT NOT NULL DEFAULT 'verified',
      resource_origin TEXT NOT NULL DEFAULT 'system',
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cutting_tools (
      id TEXT PRIMARY KEY,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      manufacturer TEXT NOT NULL,
      model TEXT NOT NULL,
      tool_type TEXT NOT NULL CHECK(tool_type IN (
        'external_turning_insert', 'internal_turning_tool', 'grooving_tool', 'threading_tool',
        'parting_tool', 'boring_bar',
        'flat_end_mill', 'ball_nose_end_mill', 'bull_nose_end_mill', 'face_mill',
        'roughing_cutter', 'finishing_cutter',
        'twist_drill', 'carbide_drill', 'reamer', 'tap', 'boring_tool', 'countersink'
      )),
      tool_family TEXT NOT NULL CHECK(tool_family IN ('turning', 'milling', 'drilling_holemaking')),
      is_indexable_insert INTEGER NOT NULL DEFAULT 0 CHECK(is_indexable_insert IN (0, 1)),
      holder_id TEXT REFERENCES tool_holders(id) ON DELETE SET NULL,
      insert_iso_designation TEXT,
      cutting_material TEXT NOT NULL,
      substrate TEXT,
      coating TEXT,
      diameter_mm REAL NOT NULL CHECK(diameter_mm > 0),
      flute_count INTEGER,
      cutting_length_mm REAL,
      overall_length_mm REAL,
      shank_diameter_mm REAL,
      nose_radius_mm REAL,
      max_rpm INTEGER,
      recommended_application TEXT,
      compatible_iso_groups_json TEXT NOT NULL DEFAULT '[]',
      rec_cutting_speed_min_m_min REAL,
      rec_cutting_speed_max_m_min REAL,
      rec_feed_min REAL,
      rec_feed_max REAL,
      feed_unit TEXT NOT NULL CHECK(feed_unit IN ('mm/rev', 'mm/tooth')),
      expected_tool_life_min REAL,
      tool_life_conditions TEXT,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'standard_derived',
      verification_status TEXT NOT NULL DEFAULT 'verified',
      revision_date TEXT,
      resource_origin TEXT NOT NULL DEFAULT 'system' CHECK(resource_origin IN ('system', 'user')),
      is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1)),
      created_by TEXT DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cutting_tools_fam ON cutting_tools(tool_family, tool_type, is_archived);
    CREATE INDEX IF NOT EXISTS idx_cutting_tools_ws ON cutting_tools(workspace_id, is_archived);

    CREATE TABLE IF NOT EXISTS tool_material_compatibility (
      id TEXT PRIMARY KEY,
      tool_id TEXT NOT NULL REFERENCES cutting_tools(id) ON DELETE CASCADE,
      material_id TEXT NOT NULL REFERENCES materials_catalog(id) ON DELETE CASCADE,
      iso_group TEXT CHECK(iso_group IN ('P', 'M', 'K', 'N', 'S', 'H')),
      suitability_rating TEXT NOT NULL DEFAULT 'primary' CHECK(suitability_rating IN ('primary', 'secondary', 'not_recommended')),
      notes TEXT,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      verification_status TEXT NOT NULL DEFAULT 'verified',
      UNIQUE(tool_id, material_id)
    );

    CREATE TABLE IF NOT EXISTS manufacturing_operations (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      operation_family TEXT NOT NULL CHECK(operation_family IN ('turning', 'milling', 'holemaking', 'finishing', 'inspection')),
      description TEXT,
      feed_unit TEXT NOT NULL CHECK(feed_unit IN ('mm/rev', 'mm/tooth')),
      default_axes_required INTEGER NOT NULL DEFAULT 2,
      is_system INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS cutting_parameter_recommendations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      material_id TEXT NOT NULL REFERENCES materials_catalog(id) ON DELETE CASCADE,
      tool_id TEXT NOT NULL REFERENCES cutting_tools(id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL REFERENCES manufacturing_operations(id) ON DELETE RESTRICT,
      machining_condition TEXT NOT NULL CHECK(machining_condition IN ('roughing', 'semi_finishing', 'finishing')),
      cutting_speed_m_min REAL NOT NULL CHECK(cutting_speed_m_min > 0),
      cutting_speed_min_m_min REAL,
      cutting_speed_max_m_min REAL,
      feed_per_rev_mm REAL,
      feed_per_tooth_mm REAL,
      depth_of_cut_mm REAL NOT NULL CHECK(depth_of_cut_mm > 0),
      width_of_cut_mm REAL,
      recommended_coolant TEXT,
      expected_tool_life_min REAL,
      applicable_hardness_min_hb REAL,
      applicable_hardness_max_hb REAL,
      machine_limitations TEXT,
      is_reference_only INTEGER NOT NULL DEFAULT 1,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'standard_derived',
      verification_status TEXT NOT NULL DEFAULT 'verified',
      confidence_level TEXT NOT NULL DEFAULT 'medium' CHECK(confidence_level IN ('high', 'medium', 'low', 'unverified')),
      notes TEXT,
      created_by TEXT DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK(
        (feed_per_rev_mm IS NOT NULL AND feed_per_tooth_mm IS NULL) OR
        (feed_per_rev_mm IS NULL AND feed_per_tooth_mm IS NOT NULL)
      )
    );

    CREATE INDEX IF NOT EXISTS idx_cut_params_lookup ON cutting_parameter_recommendations(material_id, tool_id, operation_id);

    CREATE TABLE IF NOT EXISTS country_pricing_profiles (
      id TEXT PRIMARY KEY,
      country_code TEXT NOT NULL CHECK(country_code IN ('PK', 'US', 'DE', 'CN', 'AE')),
      country_name TEXT NOT NULL,
      currency_code TEXT NOT NULL,
      currency_symbol TEXT NOT NULL,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      profile_scope TEXT NOT NULL DEFAULT 'system',
      is_default INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(country_code, profile_scope)
    );

    CREATE TABLE IF NOT EXISTS pricing_rates (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL REFERENCES country_pricing_profiles(id) ON DELETE CASCADE,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      rate_category TEXT NOT NULL CHECK(rate_category IN (
        'material', 'labor_operator', 'labor_engineering', 'labor_setup',
        'machine_turning', 'machine_milling', 'machine_specific',
        'electricity', 'tooling', 'workholding_fixture',
        'heat_treatment', 'surface_finishing', 'transport', 'scrap_recovery'
      )),
      item_key TEXT NOT NULL,
      item_label TEXT NOT NULL,
      material_id TEXT REFERENCES materials_catalog(id) ON DELETE SET NULL,
      machine_id TEXT REFERENCES cnc_machines(id) ON DELETE SET NULL,
      amount REAL CHECK(amount IS NULL OR amount >= 0),
      currency TEXT NOT NULL,
      unit TEXT NOT NULL,
      country_code TEXT NOT NULL,
      supplier TEXT,
      effective_date TEXT,
      expiry_date TEXT,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'unverified_estimate',
      verification_status TEXT NOT NULL DEFAULT 'unconfigured' CHECK(verification_status IN (
        'verified', 'unconfigured', 'demonstration', 'unverified', 'expired'
      )),
      is_demonstration INTEGER NOT NULL DEFAULT 0 CHECK(is_demonstration IN (0, 1)),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
      notes TEXT,
      created_by TEXT DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(profile_id, rate_category, item_key)
    );

    CREATE INDEX IF NOT EXISTS idx_pricing_rates_lookup ON pricing_rates(profile_id, rate_category, is_active);

    CREATE TABLE IF NOT EXISTS pricing_rate_history (
      id TEXT PRIMARY KEY,
      rate_id TEXT NOT NULL REFERENCES pricing_rates(id) ON DELETE CASCADE,
      previous_amount REAL,
      new_amount REAL,
      previous_currency TEXT,
      new_currency TEXT,
      previous_status TEXT,
      new_status TEXT,
      effective_date TEXT,
      changed_by TEXT NOT NULL,
      change_reason TEXT,
      changed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS currency_exchange_rates (
      id TEXT PRIMARY KEY,
      workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
      scope_key TEXT NOT NULL DEFAULT 'system',
      from_currency TEXT NOT NULL,
      to_currency TEXT NOT NULL,
      rate REAL CHECK(rate IS NULL OR rate > 0),
      effective_date TEXT NOT NULL,
      expiry_date TEXT,
      source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'unverified_estimate',
      verification_status TEXT NOT NULL DEFAULT 'unconfigured' CHECK(verification_status IN (
        'verified', 'unconfigured', 'unverified', 'stale'
      )),
      notes TEXT,
      created_by TEXT DEFAULT 'system',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_fx_pair ON currency_exchange_rates(from_currency, to_currency, effective_date DESC);
  `);

  // 4. Seed Resource Sources
  const insertSource = database.prepare(`
    INSERT OR IGNORE INTO resource_sources (
      id, source_name, source_type, reference_url, document_id, publication_date,
      retrieval_date, conditions, verification_status, notes, workspace_id, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'system', ?, ?);
  `);
  for (const s of SEED_RESOURCE_SOURCES) {
    insertSource.run(
      s.id,
      s.sourceName,
      s.sourceType,
      s.referenceUrl,
      s.documentId,
      s.publicationDate,
      s.retrievalDate,
      s.conditions,
      s.verificationStatus,
      s.notes,
      now,
      now
    );
  }

  // 5. Insert additional material categories (Cast Iron, Engineering Plastic) preserving existing rows
  const insertExtraMat = database.prepare(`
    INSERT OR IGNORE INTO materials_catalog (
      id, name, category, designation, specification, yield_strength, tensile_strength,
      elastic_modulus, density, poissons_ratio, max_operating_temp_c, properties_json,
      grade, standard_designation, hardness_hb, hardness_hrc, hardness_hv,
      thermal_conductivity_w_mk, specific_heat_j_kgk, iso_material_group,
      machinability_rating, machinability_method, suitable_processes_json,
      source_id, source_type, verification_status,
      resource_origin, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'standard_derived', 'verified', 'system', 'system', ?, ?);
  `);
  for (const mat of ADDITIONAL_SYSTEM_MATERIALS) {
    const propsPayload = {
      id: mat.id,
      name: mat.name,
      category: mat.category,
      grade: mat.grade,
      designation: mat.designation,
      condition: mat.condition,
      specification: mat.specification,
      yieldStrength: mat.yieldStrength,
      tensileStrength: mat.tensileStrength,
      density: mat.density,
      elasticModulus: mat.elasticModulus,
      poissonsRatio: mat.poissonsRatio,
      shearModulus: mat.shearModulus,
      thermalExpansion: mat.thermalExpansion,
      hardnessHB: mat.hardnessHB ?? undefined,
      hardnessHRC: mat.hardnessHRC ?? undefined,
      maxOperatingTempC: mat.maxOperatingTempC ?? undefined,
      machinabilityPercent: mat.machinabilityPercent ?? undefined,
      costCategory: mat.costCategory,
      verificationStatus: 'verified',
      sourceCitation: 'ASM / ISO Reference Handbook',
      description: mat.description,
    };
    insertExtraMat.run(
      mat.id,
      mat.name,
      mat.category,
      mat.designation,
      mat.specification,
      mat.yieldStrength,
      mat.tensileStrength,
      mat.elasticModulus,
      mat.density,
      mat.poissonsRatio,
      mat.maxOperatingTempC,
      JSON.stringify(propsPayload),
      mat.grade,
      mat.specification,
      mat.hardnessHB,
      mat.hardnessHRC,
      mat.hardnessHV,
      mat.thermalConductivityWmK,
      mat.specificHeatJKgK,
      mat.isoGroup,
      mat.machinabilityPercent,
      mat.machinabilityMethod,
      JSON.stringify(mat.suitableProcesses),
      mat.sourceId,
      now,
      now
    );
  }

  // 6. Backfill enriched mechanical & machining metadata on system materials + seed material_machining_profiles
  const updateMatMeta = database.prepare(`
    UPDATE materials_catalog
    SET
      grade = COALESCE(grade, ?),
      standard_designation = COALESCE(standard_designation, specification, designation),
      hardness_hb = COALESCE(hardness_hb, ?),
      hardness_hrc = COALESCE(hardness_hrc, ?),
      thermal_conductivity_w_mk = COALESCE(thermal_conductivity_w_mk, ?),
      specific_heat_j_kgk = COALESCE(specific_heat_j_kgk, ?),
      iso_material_group = COALESCE(iso_material_group, ?),
      machinability_method = COALESCE(machinability_method, ?),
      heat_treatment_conditions = COALESCE(heat_treatment_conditions, ?),
      suitable_processes_json = COALESCE(suitable_processes_json, ?),
      source_id = COALESCE(source_id, ?)
    WHERE id = ? AND resource_origin = 'system';
  `);

  const insertMachProfile = database.prepare(`
    INSERT OR IGNORE INTO material_machining_profiles (
      id, material_id, workspace_id, iso_group, condition_label,
      hardness_min_hb, hardness_max_hb, machinability_index, machinability_reference_method,
      specific_cutting_force_kc11_n_mm2, kc_mc_exponent, specific_cutting_force_conditions,
      rec_cutting_speed_min_m_min, rec_cutting_speed_max_m_min,
      rec_feed_min_mm_rev, rec_feed_max_mm_rev, rec_doc_min_mm, rec_doc_max_mm,
      recommended_coolant, source_id, source_type, verification_status, notes, created_at, updated_at
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'standard_derived', 'verified', ?, ?, ?);
  `);

  for (const [matId, meta] of Object.entries(MATERIAL_METADATA_BACKFILL)) {
    const row = database.prepare('SELECT id, properties_json FROM materials_catalog WHERE id = ? LIMIT 1;').get(matId) as any;
    if (!row) continue;
    let parsedProps: Record<string, any> = {};
    try {
      parsedProps = JSON.parse(row.properties_json || '{}');
    } catch {}
    const machIndex = parsedProps.machinabilityPercent ?? null;

    updateMatMeta.run(
      meta.grade,
      meta.hardnessHB,
      meta.hardnessHRC,
      meta.thermalConductivityWmK,
      meta.specificHeatJKgK,
      meta.isoGroup,
      meta.machinabilityMethod,
      meta.heatTreatmentConditions,
      JSON.stringify(meta.suitableProcesses),
      meta.sourceId,
      matId
    );
    if (machIndex !== null) {
      database
        .prepare('UPDATE materials_catalog SET machinability_rating = COALESCE(machinability_rating, ?) WHERE id = ?;')
        .run(machIndex, matId);
    }

    insertMachProfile.run(
      `mmp-${matId}-std`,
      matId,
      meta.isoGroup,
      meta.heatTreatmentConditions,
      meta.hardnessHB ? Math.max(20, Math.round(meta.hardnessHB * 0.9)) : null,
      meta.hardnessHB ? Math.round(meta.hardnessHB * 1.1) : null,
      machIndex,
      meta.machinabilityMethod,
      meta.kc11,
      meta.kcMc,
      meta.kcConditions,
      meta.vcMin,
      meta.vcMax,
      meta.feedMin,
      meta.feedMax,
      meta.docMin,
      meta.docMax,
      meta.coolant,
      'src-iso-513-kienzle',
      `Starting ISO 513 group ${meta.isoGroup} machining envelope`,
      now,
      now
    );
  }

  // 7. Seed CNC Machines, Axes Limits & Spindle Curves
  const insertMachine = database.prepare(`
    INSERT OR IGNORE INTO cnc_machines (
      id, workspace_id, manufacturer, model, machine_category, controlled_axes, description, control_system,
      max_workpiece_length_mm, max_workpiece_width_mm, max_workpiece_height_mm,
      x_travel_mm, y_travel_mm, z_travel_mm, max_turning_diameter_mm, max_turning_length_mm,
      table_length_mm, table_width_mm, max_workpiece_weight_kg,
      spindle_speed_min_rpm, spindle_speed_max_rpm, max_spindle_power_kw, continuous_spindle_power_kw,
      max_spindle_torque_nm, tool_changer_capacity, max_feed_rate_mm_min,
      rapid_traverse_x_mm_min, rapid_traverse_y_mm_min, rapid_traverse_z_mm_min,
      workholding_compatibility_json, coolant_systems_json, country_code, machine_hour_rate_amount,
      machine_hour_rate_currency, machine_status, is_archived, source_id, source_type, verification_status,
      resource_origin, created_by, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 'active', 0, ?, 'manufacturer_spec', 'verified', 'system', 'system', ?, ?);
  `);
  const insertAxis = database.prepare(`
    INSERT OR IGNORE INTO machine_axes_limits (id, machine_id, axis_name, axis_type, min_limit, max_limit, unit, max_feed_rate, rapid_rate)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
  `);
  const insertCurve = database.prepare(`
    INSERT OR IGNORE INTO machine_spindle_curves (id, machine_id, rpm, power_kw, torque_nm, duty_rating, gear_range, source_id, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
  `);

  for (const m of SEED_MACHINES) {
    insertMachine.run(
      m.id,
      m.manufacturer,
      m.model,
      m.machineCategory,
      m.controlledAxes,
      m.description,
      m.controlSystem,
      m.maxWorkpieceLengthMm,
      m.maxWorkpieceWidthMm,
      m.maxWorkpieceHeightMm,
      m.xTravelMm,
      m.yTravelMm,
      m.zTravelMm,
      m.maxTurningDiameterMm,
      m.maxTurningLengthMm,
      m.tableLengthMm,
      m.tableWidthMm,
      m.maxWorkpieceWeightKg,
      m.spindleSpeedMinRpm,
      m.spindleSpeedMaxRpm,
      m.maxSpindlePowerKw,
      m.continuousSpindlePowerKw,
      m.maxSpindleTorqueNm,
      m.toolChangerCapacity,
      m.maxFeedRateMmMin,
      m.rapidTraverseXMmMin,
      m.rapidTraverseYMmMin,
      m.rapidTraverseZMmMin,
      JSON.stringify(m.workholdingCompatibility),
      JSON.stringify(m.coolantSystems),
      m.sourceId,
      now,
      now
    );

    for (const ax of m.axes) {
      insertAxis.run(`ax-${m.id}-${ax.axisName}`, m.id, ax.axisName, ax.axisType, ax.minLimit, ax.maxLimit, ax.unit, ax.maxFeedRate, ax.rapidRate);
    }
    for (const pt of m.spindleCurve) {
      insertCurve.run(`sc-${m.id}-${pt.rpm}-${pt.dutyRating}`, m.id, pt.rpm, pt.powerKw, pt.torqueNm, pt.dutyRating, pt.gearRange, m.sourceId, pt.notes);
    }
  }

  // 8. Seed Tool Holders, Cutting Tools & Tool-Material Compatibility
  const insertHolder = database.prepare(`
    INSERT OR IGNORE INTO tool_holders (
      id, workspace_id, manufacturer, model, holder_type, spindle_interface,
      clamping_diameter_min_mm, clamping_diameter_max_mm, gauge_length_mm, max_rpm, coolant_through,
      source_id, source_type, verification_status, resource_origin, is_archived, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'standard_derived', 'verified', 'system', 0, ?, ?);
  `);
  for (const h of SEED_TOOL_HOLDERS) {
    insertHolder.run(
      h.id,
      h.manufacturer,
      h.model,
      h.holderType,
      h.spindleInterface,
      h.clampingDiameterMinMm,
      h.clampingDiameterMaxMm,
      h.gaugeLengthMm,
      h.maxRpm,
      h.coolantThrough,
      h.sourceId,
      now,
      now
    );
  }

  const insertTool = database.prepare(`
    INSERT OR IGNORE INTO cutting_tools (
      id, workspace_id, manufacturer, model, tool_type, tool_family, is_indexable_insert, holder_id,
      insert_iso_designation, cutting_material, substrate, coating, diameter_mm, flute_count,
      cutting_length_mm, overall_length_mm, shank_diameter_mm, nose_radius_mm, max_rpm,
      recommended_application, compatible_iso_groups_json,
      rec_cutting_speed_min_m_min, rec_cutting_speed_max_m_min, rec_feed_min, rec_feed_max, feed_unit,
      expected_tool_life_min, tool_life_conditions, source_id, source_type, verification_status,
      revision_date, resource_origin, is_archived, created_by, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'standard_derived', 'verified', '2026-11-29', 'system', 0, 'system', ?, ?);
  `);
  const insertCompat = database.prepare(`
    INSERT OR IGNORE INTO tool_material_compatibility (id, tool_id, material_id, iso_group, suitability_rating, notes, source_id, verification_status)
    VALUES (?, ?, ?, ?, ?, ?, 'src-tooling-catalog-ref', 'verified');
  `);

  for (const t of SEED_CUTTING_TOOLS) {
    insertTool.run(
      t.id,
      t.manufacturer,
      t.model,
      t.toolType,
      t.toolFamily,
      t.isIndexableInsert ? 1 : 0,
      t.holderId,
      t.insertIsoDesignation,
      t.cuttingMaterial,
      t.substrate,
      t.coating,
      t.diameterMm,
      t.fluteCount,
      t.cuttingLengthMm,
      t.overallLengthMm,
      t.shankDiameterMm,
      t.noseRadiusMm,
      t.maxRpm,
      t.recommendedApplication,
      JSON.stringify(t.compatibleIsoGroups),
      t.recCuttingSpeedMinMMin,
      t.recCuttingSpeedMaxMMin,
      t.recFeedMin,
      t.recFeedMax,
      t.feedUnit,
      t.expectedToolLifeMin,
      t.toolLifeConditions,
      t.sourceId,
      now,
      now
    );

    // Populate material compatibility links against catalog ISO groups
    for (const [matId, meta] of Object.entries(MATERIAL_METADATA_BACKFILL)) {
      if (t.compatibleIsoGroups.includes(meta.isoGroup)) {
        insertCompat.run(
          `tmc-${t.id}-${matId}`,
          t.id,
          matId,
          meta.isoGroup,
          meta.isoGroup === t.compatibleIsoGroups[0] ? 'primary' : 'secondary',
          `Compatible via ISO Group ${meta.isoGroup} (${t.coating || t.cuttingMaterial})`
        );
      }
    }
  }

  // 9. Seed Manufacturing Operations & Cutting Parameter Recommendations
  const insertOp = database.prepare(`
    INSERT OR IGNORE INTO manufacturing_operations (id, code, name, operation_family, description, feed_unit, default_axes_required, is_system)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1);
  `);
  for (const op of SEED_OPERATIONS) {
    insertOp.run(op.id, op.code, op.name, op.operationFamily, op.description, op.feedUnit, op.defaultAxesRequired);
  }

  const insertCutParam = database.prepare(`
    INSERT OR IGNORE INTO cutting_parameter_recommendations (
      id, workspace_id, material_id, tool_id, operation_id, machining_condition,
      cutting_speed_m_min, cutting_speed_min_m_min, cutting_speed_max_m_min,
      feed_per_rev_mm, feed_per_tooth_mm, depth_of_cut_mm, width_of_cut_mm,
      recommended_coolant, expected_tool_life_min, applicable_hardness_min_hb, applicable_hardness_max_hb,
      machine_limitations, is_reference_only, source_id, source_type, verification_status,
      confidence_level, notes, created_by, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'standard_derived', 'verified', ?, ?, 'system', ?, ?);
  `);
  for (const cp of SEED_CUTTING_PARAMETERS) {
    insertCutParam.run(
      cp.id,
      cp.materialId,
      cp.toolId,
      cp.operationId,
      cp.machiningCondition,
      cp.cuttingSpeedMMin,
      cp.cuttingSpeedMinMMin,
      cp.cuttingSpeedMaxMMin,
      cp.feedPerRevMm,
      cp.feedPerToothMm,
      cp.depthOfCutMm,
      cp.widthOfCutMm,
      cp.recommendedCoolant,
      cp.expectedToolLifeMin,
      cp.applicableHardnessMinHb,
      cp.applicableHardnessMaxHb,
      cp.machineLimitations,
      cp.sourceId,
      cp.confidenceLevel,
      cp.notes,
      now,
      now
    );
  }

  // 10. Seed Country Pricing Profiles with Explicit UNCONFIGURED Rate Records (never invented prices)
  const insertProfile = database.prepare(`
    INSERT OR IGNORE INTO country_pricing_profiles (
      id, country_code, country_name, currency_code, currency_symbol, workspace_id, profile_scope, is_default, notes, updated_at
    ) VALUES (?, ?, ?, ?, ?, NULL, 'system', ?, ?, ?);
  `);
  const insertRate = database.prepare(`
    INSERT OR IGNORE INTO pricing_rates (
      id, profile_id, workspace_id, rate_category, item_key, item_label,
      amount, currency, unit, country_code, supplier, effective_date, expiry_date,
      source_id, source_type, verification_status, is_demonstration, is_active, notes,
      created_by, created_at, updated_at
    ) VALUES (?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, 'src-pricing-unconfigured', 'unverified_estimate', 'unconfigured', 0, 1, ?, 'system', ?, ?);
  `);

  for (const c of SEED_PRICING_COUNTRIES) {
    insertProfile.run(c.id, c.countryCode, c.countryName, c.currencyCode, c.currencySymbol, c.countryCode === 'PK' ? 1 : 0, c.notes, now);
    for (const tpl of STANDARD_UNCONFIGURED_RATE_TEMPLATES) {
      insertRate.run(
        `rate-${c.countryCode.toLowerCase()}-${tpl.rateCategory}-${tpl.itemKey}`,
        c.id,
        tpl.rateCategory,
        tpl.itemKey,
        tpl.itemLabel,
        c.currencyCode,
        tpl.unit,
        c.countryCode,
        tpl.notes,
        now,
        now
      );
    }
  }
}
