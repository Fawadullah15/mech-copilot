import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { recordAuditEvent } from './auditService.js';
import { fileStorageService } from './fileStorageService.js';

export interface PilotOrganizationDTO {
  id: string;
  workspaceId: string;
  name: string;
  companyCode: string;
  siteLocation: string;
  headquarters: string | null;
  contactEmail: string;
  status: 'active' | 'completed' | 'suspended';
  confidentialityLevel: string;
  createdBy: string;
  createdAt: string;
}

export interface PilotSiteDTO {
  id: string;
  organizationId: string;
  name: string;
  facilityCode: string;
  address: string;
  facilityLead: string;
  createdAt: string;
}

export interface PilotEngineerDTO {
  id: string;
  organizationId: string;
  siteId: string | null;
  userId: string | null;
  name: string;
  email: string;
  role: 'lead_manufacturing_engineer' | 'cnc_programmer' | 'quality_engineer' | 'plant_manager' | 'reviewer';
  credentials: string | null;
  createdAt: string;
}

export interface PilotMachineDTO {
  id: string;
  organizationId: string;
  siteId: string | null;
  machineResourceId: string | null;
  manufacturer: string;
  model: string;
  serialNumber: string | null;
  cncController: string;
  axisCount: number;
  travelXMm: number;
  travelYMm: number;
  travelZMm: number;
  maxSpindleRpm: number;
  ratedPowerKw: number;
  ratedTorqueNm: number;
  toolMagazineCapacity: number;
  kinematicsType: string;
  machineLocation: string | null;
  specificationSource: 'oem_brochure' | 'oem_manual' | 'nameplate' | 'laser_interferometer_calibrated' | 'physical_inspection';
  sourceDocument: string | null;
  verificationStatus: 'unverified' | 'manufacturer_spec_only' | 'physically_inspected' | 'calibrated_on_site' | 'production_qualified';
  measuredTravels: any | null;
  measuredPowerCurve: any | null;
  calibrationDate: string | null;
  calibratedBy: string | null;
  notes: string | null;
  createdAt: string;
}

export interface PilotToolingProfileDTO {
  id: string;
  organizationId: string;
  toolResourceId: string | null;
  manufacturer: string;
  model: string;
  toolType: string;
  nominalDiameterMm: number;
  fluteCount: number;
  cuttingLengthMm: number;
  overallLengthMm: number;
  toolMaterial: string;
  coating: string | null;
  holderModel: string;
  holderGaugeLengthMm: number;
  clampingType: string;
  physicalMeasuredRunoutUm: number | null;
  physicalMeasuredDiameterMm: number | null;
  physicalMeasuredGaugeLengthMm: number | null;
  measurementInstrument: string | null;
  measurementDate: string | null;
  inspectorId: string | null;
  verificationStatus: 'unverified' | 'catalog_spec' | 'physically_measured' | 'tool_presetter_verified';
  createdAt: string;
}

export interface PilotWorkholdingProfileDTO {
  id: string;
  organizationId: string;
  manufacturer: string;
  model: string;
  fixtureType: string;
  jawWidthMm: number;
  jawOpeningMm: number;
  jawHeightMm: number;
  clampingForceKn: number;
  datumXOffsetMm: number;
  datumYOffsetMm: number;
  datumZOffsetMm: number;
  verifiedDimensions: any | null;
  inspectionCertificate: string | null;
  verificationStatus: 'unverified' | 'manufacturer_spec' | 'cmm_verified' | 'shop_measured';
  createdAt: string;
}

export interface PilotMaterialQuotationDTO {
  id: string;
  organizationId: string;
  materialId: string | null;
  materialStandard: string;
  materialGrade: string;
  materialCondition: string | null;
  millCertificateType: string | null;
  heatLotNumber: string | null;
  supplierName: string;
  supplierCountry: string;
  currency: string;
  unitPrice: number;
  unitMeasure: string;
  minOrderQty: number | null;
  quotationReference: string;
  quotationDate: string;
  validityEndDate: string;
  sourceDocumentPath: string | null;
  verificationStatus: 'active_verified' | 'expired' | 'unverified_estimate' | 'cancelled';
  createdAt: string;
}

export interface PilotValidationDatasetDTO {
  id: string;
  organizationId: string;
  projectId: string;
  datasetCode: string;
  partName: string;
  partNumber: string;
  revision: string;
  cadFileId: string | null;
  camFileId: string | null;
  pilotMachineId: string | null;
  pilotToolingIds: string[];
  pilotWorkholdingId: string | null;
  pilotQuotationId: string | null;
  stockDimensions: { lengthX: number; widthY: number; heightZ: number } | null;
  cadFileChecksum: string | null;
  camFileChecksum: string | null;
  status: 'DRAFT' | 'READY_FOR_EVALUATION' | 'EVALUATION_IN_PROGRESS' | 'EVALUATED' | 'ARCHIVED';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export class IndustrialPilotService {
  private get db(): DatabaseSync {
    return getDb();
  }

  // ── 1. Organizations ─────────────────────────────────────────────────────────

  public createOrganization(input: {
    workspaceId?: string;
    name: string;
    companyCode: string;
    siteLocation: string;
    headquarters?: string;
    contactEmail: string;
    confidentialityLevel?: string;
    createdBy: string;
  }): PilotOrganizationDTO {
    const id = `org-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const workspaceId = input.workspaceId || 'ws-default';

    this.db
      .prepare(
        `INSERT INTO pilot_organizations (
          id, workspace_id, name, company_code, site_location, headquarters,
          contact_email, status, confidentiality_level, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?);`
      )
      .run(
        id,
        workspaceId,
        input.name,
        input.companyCode.toUpperCase().trim(),
        input.siteLocation,
        input.headquarters || null,
        input.contactEmail,
        input.confidentialityLevel || 'confidential',
        input.createdBy,
        now,
        now
      );

    recordAuditEvent({
      userId: input.createdBy,
      actionType: 'pilot_organization_created',
      entityType: 'pilot_organization',
      entityId: id,
      actionSummary: `Registered industrial pilot partner: ${input.name} (${input.companyCode})`,
    });

    return this.getOrganizationById(id)!;
  }

  public getOrganizationById(id: string): PilotOrganizationDTO | null {
    const row = this.db.prepare('SELECT * FROM pilot_organizations WHERE id = ? LIMIT 1;').get(id) as any;
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id || 'ws-default',
      name: row.name,
      companyCode: row.company_code,
      siteLocation: row.site_location,
      headquarters: row.headquarters,
      contactEmail: row.contact_email,
      status: row.status,
      confidentialityLevel: row.confidentiality_level,
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
  }

  public listOrganizations(workspaceIds?: string[]): PilotOrganizationDTO[] {
    let rows: any[];
    if (workspaceIds && workspaceIds.length > 0) {
      const placeholders = workspaceIds.map(() => '?').join(', ');
      rows = this.db
        .prepare(`SELECT * FROM pilot_organizations WHERE workspace_id IN (${placeholders}) ORDER BY created_at DESC;`)
        .all(...workspaceIds) as any[];
    } else if (workspaceIds && workspaceIds.length === 0) {
      return [];
    } else {
      rows = this.db.prepare('SELECT * FROM pilot_organizations ORDER BY created_at DESC;').all() as any[];
    }
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id || 'ws-default',
      name: row.name,
      companyCode: row.company_code,
      siteLocation: row.site_location,
      headquarters: row.headquarters,
      contactEmail: row.contact_email,
      status: row.status,
      confidentialityLevel: row.confidentiality_level,
      createdBy: row.created_by,
      createdAt: row.created_at,
    }));
  }

  // ── 2. Factory Sites ──────────────────────────────────────────────────────────

  public createSite(input: {
    organizationId: string;
    name: string;
    facilityCode: string;
    address: string;
    facilityLead: string;
  }): PilotSiteDTO {
    const id = `site-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO pilot_sites (id, organization_id, name, facility_code, address, facility_lead)
         VALUES (?, ?, ?, ?, ?, ?);`
      )
      .run(id, input.organizationId, input.name, input.facilityCode, input.address, input.facilityLead);

    return {
      id,
      organizationId: input.organizationId,
      name: input.name,
      facilityCode: input.facilityCode,
      address: input.address,
      facilityLead: input.facilityLead,
      createdAt: new Date().toISOString(),
    };
  }

  public listSitesByOrg(organizationId: string): PilotSiteDTO[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_sites WHERE organization_id = ? ORDER BY created_at ASC;')
      .all(organizationId) as any[];
    return rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      name: r.name,
      facilityCode: r.facility_code,
      address: r.address,
      facilityLead: r.facility_lead,
      createdAt: r.created_at,
    }));
  }

  // ── 3. Participating Engineers ────────────────────────────────────────────────

  public registerEngineer(input: {
    organizationId: string;
    siteId?: string | null;
    userId?: string | null;
    name: string;
    email: string;
    role: PilotEngineerDTO['role'];
    credentials?: string;
  }): PilotEngineerDTO {
    const id = `eng-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO pilot_engineers (id, organization_id, site_id, user_id, name, email, role, credentials)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.organizationId,
        input.siteId || null,
        input.userId || null,
        input.name,
        input.email,
        input.role,
        input.credentials || null
      );

    return {
      id,
      organizationId: input.organizationId,
      siteId: input.siteId || null,
      userId: input.userId || null,
      name: input.name,
      email: input.email,
      role: input.role,
      credentials: input.credentials || null,
      createdAt: new Date().toISOString(),
    };
  }

  public listEngineersByOrg(organizationId: string): PilotEngineerDTO[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_engineers WHERE organization_id = ? ORDER BY created_at ASC;')
      .all(organizationId) as any[];
    return rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      siteId: r.site_id,
      userId: r.user_id,
      name: r.name,
      email: r.email,
      role: r.role,
      credentials: r.credentials,
      createdAt: r.created_at,
    }));
  }

  // ── 4. Factory & Machine Profiles ─────────────────────────────────────────────

  public registerPilotMachine(input: {
    organizationId: string;
    siteId?: string | null;
    machineResourceId?: string | null;
    manufacturer: string;
    model: string;
    serialNumber?: string;
    cncController: string;
    axisCount?: number;
    travelXMm: number;
    travelYMm: number;
    travelZMm: number;
    maxSpindleRpm: number;
    ratedPowerKw: number;
    ratedTorqueNm: number;
    toolMagazineCapacity?: number;
    kinematicsType?: string;
    machineLocation?: string;
    specificationSource: PilotMachineDTO['specificationSource'];
    sourceDocument?: string;
    verificationStatus?: PilotMachineDTO['verificationStatus'];
    measuredTravels?: any;
    measuredPowerCurve?: any;
    calibrationDate?: string;
    calibratedBy?: string;
    notes?: string;
  }): PilotMachineDTO {
    const id = `mach-pilot-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO pilot_machines (
          id, organization_id, site_id, machine_resource_id, manufacturer, model,
          serial_number, cnc_controller, axis_count, travel_x_mm, travel_y_mm, travel_z_mm,
          max_spindle_rpm, rated_power_kw, rated_torque_nm, tool_magazine_capacity,
          kinematics_type, machine_location, specification_source, source_document,
          verification_status, measured_travels_json, measured_power_curve_json,
          calibration_date, calibrated_by, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.organizationId,
        input.siteId || null,
        input.machineResourceId || null,
        input.manufacturer,
        input.model,
        input.serialNumber || null,
        input.cncController,
        input.axisCount ?? 3,
        input.travelXMm,
        input.travelYMm,
        input.travelZMm,
        input.maxSpindleRpm,
        input.ratedPowerKw,
        input.ratedTorqueNm,
        input.toolMagazineCapacity ?? 24,
        input.kinematicsType || '3_AXIS_VMC',
        input.machineLocation || null,
        input.specificationSource,
        input.sourceDocument || null,
        input.verificationStatus || 'unverified',
        input.measuredTravels ? JSON.stringify(input.measuredTravels) : null,
        input.measuredPowerCurve ? JSON.stringify(input.measuredPowerCurve) : null,
        input.calibrationDate || null,
        input.calibratedBy || null,
        input.notes || null
      );

    return this.getPilotMachineById(id)!;
  }

  public getPilotMachineById(id: string): PilotMachineDTO | null {
    const r = this.db.prepare('SELECT * FROM pilot_machines WHERE id = ? LIMIT 1;').get(id) as any;
    if (!r) return null;
    return {
      id: r.id,
      organizationId: r.organization_id,
      siteId: r.site_id,
      machineResourceId: r.machine_resource_id,
      manufacturer: r.manufacturer,
      model: r.model,
      serialNumber: r.serial_number,
      cncController: r.cnc_controller,
      axisCount: r.axis_count,
      travelXMm: Number(r.travel_x_mm),
      travelYMm: Number(r.travel_y_mm),
      travelZMm: Number(r.travel_z_mm),
      maxSpindleRpm: r.max_spindle_rpm,
      ratedPowerKw: Number(r.rated_power_kw),
      ratedTorqueNm: Number(r.rated_torque_nm),
      toolMagazineCapacity: r.tool_magazine_capacity,
      kinematicsType: r.kinematics_type,
      machineLocation: r.machine_location,
      specificationSource: r.specification_source,
      sourceDocument: r.source_document,
      verificationStatus: r.verification_status,
      measuredTravels: r.measured_travels_json ? JSON.parse(r.measured_travels_json) : null,
      measuredPowerCurve: r.measured_power_curve_json ? JSON.parse(r.measured_power_curve_json) : null,
      calibrationDate: r.calibration_date,
      calibratedBy: r.calibrated_by,
      notes: r.notes,
      createdAt: r.created_at,
    };
  }

  public listPilotMachines(organizationId: string): PilotMachineDTO[] {
    const rows = this.db
      .prepare('SELECT id FROM pilot_machines WHERE organization_id = ? ORDER BY created_at ASC;')
      .all(organizationId) as Array<{ id: string }>;
    return rows.map((r) => this.getPilotMachineById(r.id)!).filter(Boolean);
  }

  // ── 5. Tooling Profiles ───────────────────────────────────────────────────────

  public registerPilotTooling(input: {
    organizationId: string;
    toolResourceId?: string | null;
    manufacturer: string;
    model: string;
    toolType: string;
    nominalDiameterMm: number;
    fluteCount: number;
    cuttingLengthMm: number;
    overallLengthMm: number;
    toolMaterial: string;
    coating?: string;
    holderModel: string;
    holderGaugeLengthMm: number;
    clampingType: string;
    physicalMeasuredRunoutUm?: number;
    physicalMeasuredDiameterMm?: number;
    physicalMeasuredGaugeLengthMm?: number;
    measurementInstrument?: string;
    measurementDate?: string;
    inspectorId?: string;
    verificationStatus?: PilotToolingProfileDTO['verificationStatus'];
  }): PilotToolingProfileDTO {
    const id = `tool-pilot-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO pilot_tooling_profiles (
          id, organization_id, tool_resource_id, manufacturer, model, tool_type,
          nominal_diameter_mm, flute_count, cutting_length_mm, overall_length_mm,
          tool_material, coating, holder_model, holder_gauge_length_mm, clamping_type,
          physical_measured_runout_um, physical_measured_diameter_mm, physical_measured_gauge_length_mm,
          measurement_instrument, measurement_date, inspector_id, verification_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.organizationId,
        input.toolResourceId || null,
        input.manufacturer,
        input.model,
        input.toolType,
        input.nominalDiameterMm,
        input.fluteCount,
        input.cuttingLengthMm,
        input.overallLengthMm,
        input.toolMaterial,
        input.coating || null,
        input.holderModel,
        input.holderGaugeLengthMm,
        input.clampingType,
        input.physicalMeasuredRunoutUm ?? null,
        input.physicalMeasuredDiameterMm ?? null,
        input.physicalMeasuredGaugeLengthMm ?? null,
        input.measurementInstrument || null,
        input.measurementDate || null,
        input.inspectorId || null,
        input.verificationStatus || 'unverified'
      );

    return {
      id,
      organizationId: input.organizationId,
      toolResourceId: input.toolResourceId || null,
      manufacturer: input.manufacturer,
      model: input.model,
      toolType: input.toolType,
      nominalDiameterMm: input.nominalDiameterMm,
      fluteCount: input.fluteCount,
      cuttingLengthMm: input.cuttingLengthMm,
      overallLengthMm: input.overallLengthMm,
      toolMaterial: input.toolMaterial,
      coating: input.coating || null,
      holderModel: input.holderModel,
      holderGaugeLengthMm: input.holderGaugeLengthMm,
      clampingType: input.clampingType,
      physicalMeasuredRunoutUm: input.physicalMeasuredRunoutUm ?? null,
      physicalMeasuredDiameterMm: input.physicalMeasuredDiameterMm ?? null,
      physicalMeasuredGaugeLengthMm: input.physicalMeasuredGaugeLengthMm ?? null,
      measurementInstrument: input.measurementInstrument || null,
      measurementDate: input.measurementDate || null,
      inspectorId: input.inspectorId || null,
      verificationStatus: input.verificationStatus || 'unverified',
      createdAt: new Date().toISOString(),
    };
  }

  public listPilotTooling(organizationId: string): PilotToolingProfileDTO[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_tooling_profiles WHERE organization_id = ? ORDER BY created_at ASC;')
      .all(organizationId) as any[];
    return rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      toolResourceId: r.tool_resource_id,
      manufacturer: r.manufacturer,
      model: r.model,
      toolType: r.tool_type,
      nominalDiameterMm: Number(r.nominal_diameter_mm),
      fluteCount: r.flute_count,
      cuttingLengthMm: Number(r.cutting_length_mm),
      overallLengthMm: Number(r.overall_length_mm),
      toolMaterial: r.tool_material,
      coating: r.coating,
      holderModel: r.holder_model,
      holderGaugeLengthMm: Number(r.holder_gauge_length_mm),
      clampingType: r.clamping_type,
      physicalMeasuredRunoutUm: r.physical_measured_runout_um !== null ? Number(r.physical_measured_runout_um) : null,
      physicalMeasuredDiameterMm: r.physical_measured_diameter_mm !== null ? Number(r.physical_measured_diameter_mm) : null,
      physicalMeasuredGaugeLengthMm: r.physical_measured_gauge_length_mm !== null ? Number(r.physical_measured_gauge_length_mm) : null,
      measurementInstrument: r.measurement_instrument,
      measurementDate: r.measurement_date,
      inspectorId: r.inspector_id,
      verificationStatus: r.verification_status,
      createdAt: r.created_at,
    }));
  }

  // ── 6. Workholding & Fixture Profiles ─────────────────────────────────────────

  public registerPilotWorkholding(input: {
    organizationId: string;
    manufacturer: string;
    model: string;
    fixtureType?: string;
    jawWidthMm: number;
    jawOpeningMm: number;
    jawHeightMm: number;
    clampingForceKn: number;
    datumXOffsetMm?: number;
    datumYOffsetMm?: number;
    datumZOffsetMm?: number;
    verifiedDimensions?: any;
    inspectionCertificate?: string;
    verificationStatus?: PilotWorkholdingProfileDTO['verificationStatus'];
  }): PilotWorkholdingProfileDTO {
    const id = `fix-pilot-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO pilot_workholding_profiles (
          id, organization_id, manufacturer, model, fixture_type, jaw_width_mm,
          jaw_opening_mm, jaw_height_mm, clamping_force_kn, datum_x_offset_mm,
          datum_y_offset_mm, datum_z_offset_mm, verified_dimensions_json,
          inspection_certificate, verification_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.organizationId,
        input.manufacturer,
        input.model,
        input.fixtureType || 'precision_vise',
        input.jawWidthMm,
        input.jawOpeningMm,
        input.jawHeightMm,
        input.clampingForceKn,
        input.datumXOffsetMm ?? 0.0,
        input.datumYOffsetMm ?? 0.0,
        input.datumZOffsetMm ?? 0.0,
        input.verifiedDimensions ? JSON.stringify(input.verifiedDimensions) : null,
        input.inspectionCertificate || null,
        input.verificationStatus || 'unverified'
      );

    return {
      id,
      organizationId: input.organizationId,
      manufacturer: input.manufacturer,
      model: input.model,
      fixtureType: input.fixtureType || 'precision_vise',
      jawWidthMm: input.jawWidthMm,
      jawOpeningMm: input.jawOpeningMm,
      jawHeightMm: input.jawHeightMm,
      clampingForceKn: input.clampingForceKn,
      datumXOffsetMm: input.datumXOffsetMm ?? 0.0,
      datumYOffsetMm: input.datumYOffsetMm ?? 0.0,
      datumZOffsetMm: input.datumZOffsetMm ?? 0.0,
      verifiedDimensions: input.verifiedDimensions || null,
      inspectionCertificate: input.inspectionCertificate || null,
      verificationStatus: input.verificationStatus || 'unverified',
      createdAt: new Date().toISOString(),
    };
  }

  public listPilotWorkholding(organizationId: string): PilotWorkholdingProfileDTO[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_workholding_profiles WHERE organization_id = ? ORDER BY created_at ASC;')
      .all(organizationId) as any[];
    return rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      manufacturer: r.manufacturer,
      model: r.model,
      fixtureType: r.fixture_type,
      jawWidthMm: Number(r.jaw_width_mm),
      jawOpeningMm: Number(r.jaw_opening_mm),
      jawHeightMm: Number(r.jaw_height_mm),
      clampingForceKn: Number(r.clamping_force_kn),
      datumXOffsetMm: Number(r.datum_x_offset_mm),
      datumYOffsetMm: Number(r.datum_y_offset_mm),
      datumZOffsetMm: Number(r.datum_z_offset_mm),
      verifiedDimensions: r.verified_dimensions_json ? JSON.parse(r.verified_dimensions_json) : null,
      inspectionCertificate: r.inspection_certificate,
      verificationStatus: r.verification_status,
      createdAt: r.created_at,
    }));
  }

  // ── 7. Material Quotations & Pricing Records ──────────────────────────────────

  public createMaterialQuotation(input: {
    organizationId: string;
    materialId?: string | null;
    materialStandard: string;
    materialGrade: string;
    materialCondition?: string;
    millCertificateType?: string;
    heatLotNumber?: string;
    supplierName: string;
    supplierCountry: string;
    currency?: string;
    unitPrice: number;
    unitMeasure?: string;
    minOrderQty?: number;
    quotationReference: string;
    quotationDate: string;
    validityEndDate: string;
    sourceDocumentPath?: string;
    verificationStatus?: PilotMaterialQuotationDTO['verificationStatus'];
  }): PilotMaterialQuotationDTO {
    const id = `quot-${randomUUID().slice(0, 8)}`;
    const isExpired = new Date(input.validityEndDate).getTime() < Date.now();
    const status = isExpired ? 'expired' : input.verificationStatus || 'active_verified';

    this.db
      .prepare(
        `INSERT INTO pilot_material_quotations (
          id, organization_id, material_id, material_standard, material_grade,
          material_condition, mill_certificate_type, heat_lot_number, supplier_name,
          supplier_country, currency, unit_price, unit_measure, min_order_qty,
          quotation_reference, quotation_date, validity_end_date, source_document_path,
          verification_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.organizationId,
        input.materialId || null,
        input.materialStandard,
        input.materialGrade,
        input.materialCondition || null,
        input.millCertificateType || null,
        input.heatLotNumber || null,
        input.supplierName,
        input.supplierCountry,
        input.currency || 'USD',
        input.unitPrice,
        input.unitMeasure || 'kg',
        input.minOrderQty ?? null,
        input.quotationReference,
        input.quotationDate,
        input.validityEndDate,
        input.sourceDocumentPath || null,
        status
      );

    return {
      id,
      organizationId: input.organizationId,
      materialId: input.materialId || null,
      materialStandard: input.materialStandard,
      materialGrade: input.materialGrade,
      materialCondition: input.materialCondition || null,
      millCertificateType: input.millCertificateType || null,
      heatLotNumber: input.heatLotNumber || null,
      supplierName: input.supplierName,
      supplierCountry: input.supplierCountry,
      currency: input.currency || 'USD',
      unitPrice: input.unitPrice,
      unitMeasure: input.unitMeasure || 'kg',
      minOrderQty: input.minOrderQty ?? null,
      quotationReference: input.quotationReference,
      quotationDate: input.quotationDate,
      validityEndDate: input.validityEndDate,
      sourceDocumentPath: input.sourceDocumentPath || null,
      verificationStatus: status,
      createdAt: new Date().toISOString(),
    };
  }

  public listMaterialQuotations(organizationId: string): PilotMaterialQuotationDTO[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_material_quotations WHERE organization_id = ? ORDER BY quotation_date DESC;')
      .all(organizationId) as any[];
    return rows.map((r) => {
      const isExpired = new Date(r.validity_end_date).getTime() < Date.now();
      return {
        id: r.id,
        organizationId: r.organization_id,
        materialId: r.material_id,
        materialStandard: r.material_standard,
        materialGrade: r.material_grade,
        materialCondition: r.material_condition,
        millCertificateType: r.mill_certificate_type,
        heatLotNumber: r.heat_lot_number,
        supplierName: r.supplier_name,
        supplierCountry: r.supplier_country,
        currency: r.currency,
        unitPrice: Number(r.unit_price),
        unitMeasure: r.unit_measure,
        minOrderQty: r.min_order_qty !== null ? Number(r.min_order_qty) : null,
        quotationReference: r.quotation_reference,
        quotationDate: r.quotation_date,
        validityEndDate: r.validity_end_date,
        sourceDocumentPath: r.source_document_path,
        verificationStatus: isExpired ? 'expired' : r.verification_status,
        createdAt: r.created_at,
      };
    });
  }

  // ── 8. Validation Datasets ────────────────────────────────────────────────────

  public createValidationDataset(input: {
    organizationId: string;
    projectId: string;
    datasetCode: string;
    partName: string;
    partNumber: string;
    revision?: string;
    cadFileId?: string | null;
    camFileId?: string | null;
    pilotMachineId?: string | null;
    pilotToolingIds?: string[];
    pilotWorkholdingId?: string | null;
    pilotQuotationId?: string | null;
    stockDimensions?: { lengthX: number; widthY: number; heightZ: number };
    createdBy: string;
  }): PilotValidationDatasetDTO {
    const id = `dataset-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    let cadChecksum: string | null = null;
    let camChecksum: string | null = null;

    if (input.cadFileId) {
      try {
        const { buffer } = fileStorageService.readVerifiedFile(input.cadFileId);
        cadChecksum = createHash('sha256').update(buffer).digest('hex');
      } catch {
        // ignore
      }
    }

    if (input.camFileId) {
      try {
        const { buffer } = fileStorageService.readVerifiedFile(input.camFileId);
        camChecksum = createHash('sha256').update(buffer).digest('hex');
      } catch {
        // ignore
      }
    }

    this.db
      .prepare(
        `INSERT INTO pilot_validation_datasets (
          id, organization_id, project_id, dataset_code, part_name, part_number,
          revision, cad_file_id, cam_file_id, pilot_machine_id, pilot_tooling_ids_json,
          pilot_workholding_id, pilot_quotation_id, stock_dimensions_json,
          cad_file_checksum, cam_file_checksum, status, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'READY_FOR_EVALUATION', ?, ?, ?);`
      )
      .run(
        id,
        input.organizationId,
        input.projectId,
        input.datasetCode.toUpperCase().trim(),
        input.partName,
        input.partNumber,
        input.revision || 'Rev A',
        input.cadFileId || null,
        input.camFileId || null,
        input.pilotMachineId || null,
        JSON.stringify(input.pilotToolingIds || []),
        input.pilotWorkholdingId || null,
        input.pilotQuotationId || null,
        input.stockDimensions ? JSON.stringify(input.stockDimensions) : null,
        cadChecksum,
        camChecksum,
        input.createdBy,
        now,
        now
      );

    recordAuditEvent({
      userId: input.createdBy,
      projectId: input.projectId,
      actionType: 'pilot_dataset_created',
      entityType: 'pilot_validation_dataset',
      entityId: id,
      actionSummary: `Created validation dataset ${input.datasetCode} for part ${input.partNumber}`,
    });

    return this.getValidationDatasetById(id)!;
  }

  public getValidationDatasetById(id: string): PilotValidationDatasetDTO | null {
    const r = this.db.prepare('SELECT * FROM pilot_validation_datasets WHERE id = ? LIMIT 1;').get(id) as any;
    if (!r) return null;
    return {
      id: r.id,
      organizationId: r.organization_id,
      projectId: r.project_id,
      datasetCode: r.dataset_code,
      partName: r.part_name,
      partNumber: r.part_number,
      revision: r.revision,
      cadFileId: r.cad_file_id,
      camFileId: r.cam_file_id,
      pilotMachineId: r.pilot_machine_id,
      pilotToolingIds: JSON.parse(r.pilot_tooling_ids_json || '[]'),
      pilotWorkholdingId: r.pilot_workholding_id,
      pilotQuotationId: r.pilot_quotation_id,
      stockDimensions: r.stock_dimensions_json ? JSON.parse(r.stock_dimensions_json) : null,
      cadFileChecksum: r.cad_file_checksum,
      camFileChecksum: r.cam_file_checksum,
      status: r.status,
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public listValidationDatasets(organizationId?: string): PilotValidationDatasetDTO[] {
    const query = organizationId
      ? 'SELECT id FROM pilot_validation_datasets WHERE organization_id = ? ORDER BY created_at DESC;'
      : 'SELECT id FROM pilot_validation_datasets ORDER BY created_at DESC;';
    const params = organizationId ? [organizationId] : [];
    const rows = this.db.prepare(query).all(...params) as Array<{ id: string }>;
    return rows.map((r) => this.getValidationDatasetById(r.id)!).filter(Boolean);
  }

  // ── 9. Production Observations ────────────────────────────────────────────────

  public recordProductionObservation(input: {
    datasetId: string;
    pilotMachineId?: string | null;
    observationDate: string;
    batchQuantity: number;
    actualSetupTimeMin: number;
    actualMachiningTimeMin: number;
    actualCycleTimeMin: number;
    actualToolChangeTimeMin?: number;
    actualMaterialConsumedKg?: number;
    actualSetupsCount?: number;
    actualScrapQuantity?: number;
    actualToolingWearNotes?: string;
    cmmInspectionResults?: any;
    machineUtilizationPct?: number;
    recordedBy: string;
    observationSource: string;
  }): any {
    const id = `obs-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO pilot_production_observations (
          id, dataset_id, pilot_machine_id, observation_date, batch_quantity,
          actual_setup_time_min, actual_machining_time_min, actual_cycle_time_min,
          actual_tool_change_time_min, actual_material_consumed_kg, actual_setups_count,
          actual_scrap_quantity, actual_tooling_wear_notes, cmm_inspection_results_json,
          machine_utilization_pct, recorded_by, observation_source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.datasetId,
        input.pilotMachineId || null,
        input.observationDate,
        input.batchQuantity,
        input.actualSetupTimeMin,
        input.actualMachiningTimeMin,
        input.actualCycleTimeMin,
        input.actualToolChangeTimeMin ?? null,
        input.actualMaterialConsumedKg ?? null,
        input.actualSetupsCount ?? 1,
        input.actualScrapQuantity ?? 0,
        input.actualToolingWearNotes || null,
        input.cmmInspectionResults ? JSON.stringify(input.cmmInspectionResults) : null,
        input.machineUtilizationPct ?? null,
        input.recordedBy,
        input.observationSource
      );

    return {
      id,
      datasetId: input.datasetId,
      pilotMachineId: input.pilotMachineId,
      observationDate: input.observationDate,
      batchQuantity: input.batchQuantity,
      actualSetupTimeMin: input.actualSetupTimeMin,
      actualMachiningTimeMin: input.actualMachiningTimeMin,
      actualCycleTimeMin: input.actualCycleTimeMin,
      actualToolChangeTimeMin: input.actualToolChangeTimeMin,
      actualMaterialConsumedKg: input.actualMaterialConsumedKg,
      actualSetupsCount: input.actualSetupsCount ?? 1,
      actualScrapQuantity: input.actualScrapQuantity ?? 0,
      actualToolingWearNotes: input.actualToolingWearNotes,
      cmmInspectionResults: input.cmmInspectionResults,
      machineUtilizationPct: input.machineUtilizationPct,
      recordedBy: input.recordedBy,
      observationSource: input.observationSource,
      createdAt: new Date().toISOString(),
    };
  }

  public listObservationsByDataset(datasetId: string): any[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_production_observations WHERE dataset_id = ? ORDER BY observation_date DESC;')
      .all(datasetId) as any[];
    return rows.map((r) => ({
      id: r.id,
      datasetId: r.dataset_id,
      pilotMachineId: r.pilot_machine_id,
      observationDate: r.observation_date,
      batchQuantity: r.batch_quantity,
      actualSetupTimeMin: Number(r.actual_setup_time_min),
      actualMachiningTimeMin: Number(r.actual_machining_time_min),
      actualCycleTimeMin: Number(r.actual_cycle_time_min),
      actualToolChangeTimeMin: r.actual_tool_change_time_min !== null ? Number(r.actual_tool_change_time_min) : null,
      actualMaterialConsumedKg: r.actual_material_consumed_kg !== null ? Number(r.actual_material_consumed_kg) : null,
      actualSetupsCount: r.actual_setups_count,
      actualScrapQuantity: r.actual_scrap_quantity,
      actualToolingWearNotes: r.actual_tooling_wear_notes,
      cmmInspectionResults: r.cmm_inspection_results_json ? JSON.parse(r.cmm_inspection_results_json) : null,
      machineUtilizationPct: r.machine_utilization_pct !== null ? Number(r.machine_utilization_pct) : null,
      recordedBy: r.recorded_by,
      observationSource: r.observation_source,
      createdAt: r.created_at,
    }));
  }

  // ── 10. Formal Engineer Reviews ───────────────────────────────────────────────

  public submitEngineerReview(input: {
    datasetId: string;
    reviewerId: string;
    reviewerName: string;
    reviewRole: string;
    decision: 'Accepted' | 'Accepted with limitations' | 'Rejected' | 'Requires revision' | 'Requires additional evidence';
    comments: string;
    technicalFindings?: any;
    evidenceReferences?: string[];
    analysisVersion?: number;
  }): any {
    const id = `rev-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO pilot_engineer_reviews (
          id, dataset_id, reviewer_id, reviewer_name, review_role, decision,
          comments, technical_findings_json, evidence_references_json, analysis_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.datasetId,
        input.reviewerId,
        input.reviewerName,
        input.reviewRole,
        input.decision,
        input.comments,
        input.technicalFindings ? JSON.stringify(input.technicalFindings) : null,
        JSON.stringify(input.evidenceReferences || []),
        input.analysisVersion ?? 1
      );

    recordAuditEvent({
      userId: input.reviewerId,
      actionType: 'pilot_review_submitted',
      entityType: 'pilot_engineer_review',
      entityId: id,
      actionSummary: `Engineer ${input.reviewerName} submitted review [${input.decision}] on dataset ${input.datasetId}`,
    });

    return {
      id,
      datasetId: input.datasetId,
      reviewerId: input.reviewerId,
      reviewerName: input.reviewerName,
      reviewRole: input.reviewRole,
      decision: input.decision,
      comments: input.comments,
      technicalFindings: input.technicalFindings,
      evidenceReferences: input.evidenceReferences || [],
      analysisVersion: input.analysisVersion ?? 1,
      reviewedAt: new Date().toISOString(),
    };
  }

  public listReviewsByDataset(datasetId: string): any[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_engineer_reviews WHERE dataset_id = ? ORDER BY reviewed_at DESC;')
      .all(datasetId) as any[];
    return rows.map((r) => ({
      id: r.id,
      datasetId: r.dataset_id,
      reviewerId: r.reviewer_id,
      reviewerName: r.reviewer_name,
      reviewRole: r.review_role,
      decision: r.decision,
      comments: r.comments,
      technicalFindings: r.technical_findings_json ? JSON.parse(r.technical_findings_json) : null,
      evidenceReferences: JSON.parse(r.evidence_references_json || '[]'),
      analysisVersion: r.analysis_version,
      reviewedAt: r.reviewed_at,
    }));
  }

  // ── 11. Safety & Controlled Release Gates ─────────────────────────────────────

  public submitSafetyRelease(input: {
    datasetId: string;
    releaseStage: 'simulation_review' | 'engineering_review' | 'manufacturing_review' | 'authorized_release';
    status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUPERSEDED';
    safetyWarnings: string[];
    riskMitigations: string[];
    reviewerId: string;
    decisionNotes?: string;
  }): any {
    const id = `rel-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const hashPayload = `${input.datasetId}:${input.releaseStage}:${input.status}:${input.reviewerId}:${now}`;
    const digitalFingerprint = createHash('sha256').update(hashPayload).digest('hex');

    this.db
      .prepare(
        `INSERT INTO pilot_safety_releases (
          id, dataset_id, release_stage, status, safety_warnings_json,
          risk_mitigations_json, reviewer_id, decision_notes, digital_fingerprint, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.datasetId,
        input.releaseStage,
        input.status,
        JSON.stringify(input.safetyWarnings),
        JSON.stringify(input.riskMitigations),
        input.reviewerId,
        input.decisionNotes || null,
        digitalFingerprint,
        now
      );

    return {
      id,
      datasetId: input.datasetId,
      releaseStage: input.releaseStage,
      status: input.status,
      safetyWarnings: input.safetyWarnings,
      riskMitigations: input.riskMitigations,
      reviewerId: input.reviewerId,
      decisionNotes: input.decisionNotes,
      digitalFingerprint,
      createdAt: now,
    };
  }

  public listSafetyReleases(datasetId: string): any[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_safety_releases WHERE dataset_id = ? ORDER BY created_at DESC;')
      .all(datasetId) as any[];
    return rows.map((r) => ({
      id: r.id,
      datasetId: r.dataset_id,
      releaseStage: r.release_stage,
      status: r.status,
      safetyWarnings: JSON.parse(r.safety_warnings_json || '[]'),
      riskMitigations: JSON.parse(r.risk_mitigations_json || '[]'),
      reviewerId: r.reviewer_id,
      decisionNotes: r.decision_notes,
      digitalFingerprint: r.digital_fingerprint,
      createdAt: r.created_at,
    }));
  }
}

export const industrialPilotService = new IndustrialPilotService();
