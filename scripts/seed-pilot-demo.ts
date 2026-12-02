import { initDatabase, getDb } from '../server/db/client.js';
import { industrialPilotService } from '../server/services/industrialPilotService.js';
import { validationScorecardEngine } from '../server/services/validationScorecardEngine.js';
import { pilotReportGenerator } from '../server/services/pilotReportGenerator.js';

async function main() {
  initDatabase();
  const db = getDb();

  console.log('Seeding Phase 10 Industrial Pilot Demo Data...');

  // Ensure default pilot partner organization
  let org = industrialPilotService.listOrganizations()[0];
  if (!org) {
    org = industrialPilotService.createOrganization({
      name: 'Northrop Precision Aerostructures',
      companyCode: 'NPA-AERO',
      siteLocation: 'Palmdale Advanced Manufacturing Facility',
      headquarters: 'Falls Church, VA',
      contactEmail: 'pilot-engineering@northrop-precision.com',
      confidentialityLevel: 'ITAR_Restricted',
      createdBy: 'usr-admin-demo',
    });
  }

  // Site
  const sites = industrialPilotService.listSitesByOrg(org.id);
  let site = sites[0];
  if (!site) {
    site = industrialPilotService.createSite({
      organizationId: org.id,
      name: 'Palmdale CNC Machining Cell 4',
      facilityCode: 'PLM-CELL-4',
      address: 'Plant 42, Palmdale CA',
      facilityLead: 'Dr. Michael Chen, PE',
    });
  }

  // Engineer
  const engineers = industrialPilotService.listEngineersByOrg(org.id);
  if (engineers.length === 0) {
    industrialPilotService.registerEngineer({
      organizationId: org.id,
      siteId: site.id,
      name: 'Dr. Michael Chen, PE',
      email: 'mchen@northrop-precision.com',
      role: 'lead_manufacturing_engineer',
      credentials: 'PE #48912-CA / SME Fellow',
    });
  }

  // Calibrated Physical CNC Machine
  const machines = industrialPilotService.listPilotMachines(org.id);
  let machine = machines[0];
  if (!machine) {
    machine = industrialPilotService.registerPilotMachine({
      organizationId: org.id,
      siteId: site.id,
      manufacturer: 'Haas Automation',
      model: 'VF-2SS High-Speed VMC',
      serialNumber: 'SN-HAAS-88412-CAL',
      cncController: 'Haas NGC NextGen',
      axisCount: 3,
      travelXMm: 762,
      travelYMm: 406,
      travelZMm: 508,
      maxSpindleRpm: 12000,
      ratedPowerKw: 22.4,
      ratedTorqueNm: 122,
      toolMagazineCapacity: 30,
      kinematicsType: '3_AXIS_VMC',
      machineLocation: 'Bay 4, High-Speed Milling Cell',
      specificationSource: 'laser_interferometer_calibrated',
      sourceDocument: 'CAL-CERT-2026-RENISHAW-88412.pdf',
      verificationStatus: 'calibrated_on_site',
      calibrationDate: '2026-10-15',
      calibratedBy: 'Renishaw QC Field Service',
      notes: 'Laser calibrated positional accuracy ±0.003 mm across full 762 mm X stroke.',
    });
  }

  // Tooling Profile
  const tools = industrialPilotService.listPilotTooling(org.id);
  let tool = tools[0];
  if (!tool) {
    tool = industrialPilotService.registerPilotTooling({
      organizationId: org.id,
      manufacturer: 'Guhring / Kennametal',
      model: 'RF100 Diver ⌀12mm Solid Carbide End Mill',
      toolType: 'flat_end_mill',
      nominalDiameterMm: 12.0,
      fluteCount: 4,
      cuttingLengthMm: 26.0,
      overallLengthMm: 83.0,
      toolMaterial: 'Solid Carbide',
      coating: 'AlTiN',
      holderModel: 'Schunk TENDO E-compact HSK-A63',
      holderGaugeLengthMm: 85.0,
      clampingType: 'hydraulic',
      physicalMeasuredRunoutUm: 3.2,
      physicalMeasuredDiameterMm: 11.996,
      physicalMeasuredGaugeLengthMm: 84.991,
      measurementInstrument: 'Zoller Smile 420 Optical Tool Presetter',
      measurementDate: '2026-11-20',
      verificationStatus: 'tool_presetter_verified',
    });
  }

  // Workholding Profile
  const workholdings = industrialPilotService.listPilotWorkholding(org.id);
  let wh = workholdings[0];
  if (!wh) {
    wh = industrialPilotService.registerPilotWorkholding({
      organizationId: org.id,
      manufacturer: 'Kurt Manufacturing',
      model: 'DX6 CrossOver Precision Vise',
      fixtureType: 'precision_vise',
      jawWidthMm: 152.4,
      jawOpeningMm: 228.6,
      jawHeightMm: 44.0,
      clampingForceKn: 32.5,
      datumXOffsetMm: 0.0,
      datumYOffsetMm: 0.0,
      datumZOffsetMm: 75.0,
      verificationStatus: 'cmm_verified',
    });
  }

  // Material Quotation
  const quotations = industrialPilotService.listMaterialQuotations(org.id);
  let quo = quotations[0];
  if (!quo) {
    quo = industrialPilotService.createMaterialQuotation({
      organizationId: org.id,
      materialStandard: 'ASTM B221',
      materialGrade: 'Aluminium 6061-T651',
      materialCondition: 'Extruded Bar Solution Heat Treated',
      millCertificateType: 'EN 10204 3.1 Certified MTR',
      heatLotNumber: 'LOT-AL-2026-8819',
      supplierName: 'Ryerson Metal Service Center',
      supplierCountry: 'USA',
      currency: 'USD',
      unitPrice: 8.75,
      unitMeasure: 'kg',
      minOrderQty: 25,
      quotationReference: 'RY-QUO-2026-9921',
      quotationDate: '2026-11-01',
      validityEndDate: '2027-02-01',
      verificationStatus: 'active_verified',
    });
  }

  // Validation Dataset
  const datasets = industrialPilotService.listValidationDatasets(org.id);
  let ds = datasets[0];
  if (!ds) {
    // Get any existing project
    const p = db.prepare('SELECT id FROM projects LIMIT 1;').get() as any;
    const projId = p?.id || 'proj-default';

    ds = industrialPilotService.createValidationDataset({
      organizationId: org.id,
      projectId: projId,
      datasetCode: 'DS-AERO-7742',
      partName: 'Aerospace Hydraulic Valve Manifold',
      partNumber: 'AHVM-7742-C',
      revision: 'Rev C',
      pilotMachineId: machine.id,
      pilotToolingIds: [tool.id],
      pilotWorkholdingId: wh.id,
      pilotQuotationId: quo.id,
      stockDimensions: { lengthX: 180, widthY: 120, heightZ: 40 },
      createdBy: 'usr-admin-demo',
    });

    // Scorecard records across disciplines
    validationScorecardEngine.evaluateRecord({
      datasetId: ds.id,
      discipline: 'CAD_GEOMETRY',
      parameterKey: 'volumetric_exact',
      parameterName: 'Total Part Volume (B-Rep Exact)',
      unit: 'cm³',
      predictedValue: 428.5,
      referenceValue: 427.9,
      referenceSource: 'Zeiss Prismo CMM Scan',
      acceptanceTolerancePct: 1.0,
      engineerAssessment: 'Difference within 0.14% volumetric boundary.',
      evaluatedBy: 'usr-admin-demo',
    });

    validationScorecardEngine.evaluateRecord({
      datasetId: ds.id,
      discipline: 'DFM_INSPECTION',
      parameterKey: 'wall_thickness',
      parameterName: 'Minimum Rib Wall Thickness',
      unit: 'mm',
      predictedValue: 1.80,
      referenceValue: 1.85,
      referenceSource: 'Optical Comparator Mitutoyo',
      toleranceLimitMin: 1.70,
      toleranceLimitMax: 2.00,
      acceptanceTolerancePct: 5.0,
      engineerAssessment: 'Wall thickness 1.80mm is acceptable with 3-pass finish.',
      evaluatedBy: 'usr-admin-demo',
    });

    validationScorecardEngine.evaluateRecord({
      datasetId: ds.id,
      discipline: 'CUTTING_PHYSICS',
      parameterKey: 'spindle_torque',
      parameterName: 'Spindle Cutting Torque (Kienzle)',
      unit: 'N·m',
      predictedValue: 50.0,
      referenceValue: 50.5,
      referenceSource: 'Haas NGC Spindle Load Monitor',
      acceptanceTolerancePct: 10.0,
      engineerAssessment: 'Observed spindle torque within 1% of analytical Kienzle prediction.',
      evaluatedBy: 'usr-admin-demo',
    });

    validationScorecardEngine.evaluateRecord({
      datasetId: ds.id,
      discipline: 'MACHINING_STABILITY',
      parameterKey: 'chatter_boundary',
      parameterName: 'Regenerative Chatter Stability Boundary',
      unit: 'mm',
      predictedValue: 2.02,
      referenceValue: 2.00,
      referenceSource: 'Shop Floor Acoustic Accelerometer',
      acceptanceTolerancePct: 10.0,
      engineerAssessment: 'Stable cutting regime confirmed; zero chatter marks on surface.',
      evaluatedBy: 'usr-admin-demo',
    });

    // Production Observation
    industrialPilotService.recordProductionObservation({
      datasetId: ds.id,
      pilotMachineId: machine.id,
      observationDate: '2026-11-25',
      batchQuantity: 30,
      actualSetupTimeMin: 42.0,
      actualMachiningTimeMin: 18.2,
      actualCycleTimeMin: 22.5,
      actualToolChangeTimeMin: 2.1,
      actualMaterialConsumedKg: 3.05,
      actualSetupsCount: 2,
      actualScrapQuantity: 1,
      actualToolingWearNotes: 'Flank wear 0.09mm measured with optical micrometer.',
      machineUtilizationPct: 84.5,
      recordedBy: 'usr-admin-demo',
      observationSource: 'shop_floor_production_run',
    });

    // Engineer review
    industrialPilotService.submitEngineerReview({
      datasetId: ds.id,
      reviewerId: 'usr-admin-demo',
      reviewerName: 'Dr. Michael Chen, PE',
      reviewRole: 'Lead Manufacturing Systems Engineer',
      decision: 'Accepted with limitations',
      comments: 'Validation dataset evaluated against Zeiss CMM and Renishaw ballbar data. Part suitable for pilot batch.',
      evidenceReferences: ['CMM-REPORT-AHVM-7742.pdf', 'BALLBAR-TEST-HAAS-VF2.pdf'],
      analysisVersion: 1,
    });

    // Safety release
    industrialPilotService.submitSafetyRelease({
      datasetId: ds.id,
      releaseStage: 'authorized_release',
      status: 'APPROVED',
      safetyWarnings: [
        'Spindle clearance verified: 50mm rapid clearance above fixture jaws.',
        'Manual single-block execution required on first workpiece.',
      ],
      riskMitigations: [
        'Tool wear offset recalibrated every 20 workpieces.',
      ],
      reviewerId: 'usr-admin-demo',
      decisionNotes: 'Safety boundary: Direct CNC controller DNC download prohibited. File staged on secure USB with write-protection.',
    });

    // Generate pilot report
    pilotReportGenerator.generateReport(ds.id, 'usr-admin-demo');
  }

  console.log('Phase 10 Demo Seeding Complete!');
}

main().catch(console.error);
