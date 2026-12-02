import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.js';
import { getDb } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.js';
import { EngineeringToolRegistry } from '../services/agenticToolRegistry.js';
import { industrialPilotService } from '../services/industrialPilotService.js';
import { validationScorecardEngine } from '../services/validationScorecardEngine.js';
import { productionComparisonEngine } from '../services/productionComparisonEngine.js';
import { pilotReportGenerator } from '../services/pilotReportGenerator.js';

describe('Phase 10: Industrial Pilot Readiness and Real Factory Validation Tests', () => {
  let server: Server;
  let baseUrl: string;
  let ownerToken: string;
  let ownerId: string;
  let projectId: string;
  let organizationId: string;
  let datasetId: string;
  let machineId: string;
  let toolId: string;
  let workholdingId: string;
  let quotationId: string;

  before(async () => {
    const session = await ensureTestOwnerSession();
    ownerToken = session.token;
    ownerId = session.user.id;

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    // Create an active project for dataset binding
    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: `proj-pilot-test-${Date.now()}`,
        name: 'Aerospace Turbine Flange Pilot',
        description: 'Industrial Pilot Factory Validation Testing',
        type: 'Assembly',
        status: 'Active',
        progress: 25,
        lastModified: new Date().toISOString(),
        created: new Date().toISOString(),
        parameters: { diameter: 120, length: 150, torque: 850, force: 12000, rpm: 2800 },
        tags: ['pilot', 'industrial', 'phase10'],
      }),
    });
    assert.equal(projRes.status, 201);
    const projData = await projRes.json();
    projectId = projData.project?.id || projData.id;
  });

  after(async () => {
    const db = getDb();
    try {
      if (organizationId) {
        db.prepare('DELETE FROM pilot_reports WHERE organization_id = ?;').run(organizationId);
        db.prepare('DELETE FROM pilot_safety_releases WHERE dataset_id IN (SELECT id FROM pilot_validation_datasets WHERE organization_id = ?);').run(organizationId);
        db.prepare('DELETE FROM pilot_engineer_reviews WHERE dataset_id IN (SELECT id FROM pilot_validation_datasets WHERE organization_id = ?);').run(organizationId);
        db.prepare('DELETE FROM pilot_production_observations WHERE dataset_id IN (SELECT id FROM pilot_validation_datasets WHERE organization_id = ?);').run(organizationId);
        db.prepare('DELETE FROM pilot_validation_records WHERE dataset_id IN (SELECT id FROM pilot_validation_datasets WHERE organization_id = ?);').run(organizationId);
        db.prepare('DELETE FROM pilot_validation_datasets WHERE organization_id = ?;').run(organizationId);
        db.prepare('DELETE FROM pilot_material_quotations WHERE organization_id = ?;').run(organizationId);
        db.prepare('DELETE FROM pilot_workholding_profiles WHERE organization_id = ?;').run(organizationId);
        db.prepare('DELETE FROM pilot_tooling_profiles WHERE organization_id = ?;').run(organizationId);
        db.prepare('DELETE FROM pilot_machines WHERE organization_id = ?;').run(organizationId);
        db.prepare('DELETE FROM pilot_engineers WHERE organization_id = ?;').run(organizationId);
        db.prepare('DELETE FROM pilot_sites WHERE organization_id = ?;').run(organizationId);
        db.prepare('DELETE FROM pilot_organizations WHERE id = ?;').run(organizationId);
      }
      db.prepare('DELETE FROM projects WHERE id = ?;').run(projectId);
    } catch {
      // ignore
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // ── 1. Organizations & Factory Sites ───────────────────────────────────────────
  describe('1. Pilot Partner Organizations & Factory Sites', () => {
    it('creates a pilot partner organization with company code and confidentiality level', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/organizations`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Precision Aerospace Manufacturing Corp',
          companyCode: 'PAMC-AERO',
          siteLocation: 'Wichita Facility #1',
          headquarters: 'Wichita, KS',
          contactEmail: 'pilot@precision-aerospace.com',
          confidentialityLevel: 'ITAR_Restricted',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.organization.companyCode, 'PAMC-AERO');
      assert.equal(data.organization.confidentialityLevel, 'ITAR_Restricted');
      organizationId = data.organization.id;
    });

    it('lists registered pilot partner organizations', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/organizations`, {
        headers: authHeaders(ownerToken),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.ok(data.organizations.some((o: any) => o.id === organizationId));
    });

    it('creates a physical factory site for the organization', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/sites`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
          name: 'Precision Aerospace Machine Cell 3',
          facilityCode: 'WICH-CELL-3',
          address: 'Building B, 1420 Production Way, Wichita KS',
          facilityLead: 'Robert Jenkins, PE',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.site.facilityCode, 'WICH-CELL-3');
    });
  });

  // ── 2. Calibrated Physical CNC Machine Registration ──────────────────────────
  describe('2. Calibrated Physical CNC Machine Registration & Provenance', () => {
    it('registers a physical machine with calibrated travels and Renishaw ballbar provenance', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/machines`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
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
          machineLocation: 'Bay 4, Cell 3',
          specificationSource: 'laser_interferometer_calibrated',
          sourceDocument: 'CAL-CERT-2026-RENISHAW-88412.pdf',
          verificationStatus: 'calibrated_on_site',
          calibrationDate: '2026-10-15',
          calibratedBy: 'Renishaw QC Field Calibration Service',
          notes: 'Laser calibrated positional accuracy ±0.003 mm across full 762 mm X stroke.',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.machine.verificationStatus, 'calibrated_on_site');
      assert.equal(data.machine.specificationSource, 'laser_interferometer_calibrated');
      machineId = data.machine.id;
    });

    it('retrieves machine details and verifies on-site calibration records', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/machines/${machineId}`, {
        headers: authHeaders(ownerToken),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.machine.id, machineId);
      assert.equal(data.machine.ratedPowerKw, 22.4);
    });
  });

  // ── 3. Tooling Assemblies & Precision Workholding ─────────────────────────────
  describe('3. Empirical Tool Presetter Measurements & Workholding Profiles', () => {
    it('registers preset tooling with optical presetter runout (TIR) and gauge length', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/tooling`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
          manufacturer: 'Guhring / Kennametal',
          model: 'RF100 Diver Carbide End Mill',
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
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.tooling.physicalMeasuredRunoutUm, 3.2);
      assert.equal(data.tooling.verificationStatus, 'tool_presetter_verified');
      toolId = data.tooling.id;
    });

    it('registers precision workholding vise with verified clamping force', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/workholding`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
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
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.workholding.clampingForceKn, 32.5);
      workholdingId = data.workholding.id;
    });
  });

  // ── 4. Verified Material Quotations & Validity Tracking ────────────────────────
  describe('4. Verified Material Quotations & Expiration Check', () => {
    it('creates a verified supplier quotation with future validity date', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/quotations`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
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
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.quotation.verificationStatus, 'active_verified');
      quotationId = data.quotation.id;
    });

    it('marks quotation as expired if validityEndDate is in the past', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/quotations`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
          materialStandard: 'AISI',
          materialGrade: '4140 Alloy Steel',
          supplierName: 'Midwest Steel Depot',
          supplierCountry: 'USA',
          unitPrice: 4.25,
          quotationReference: 'MSD-OLD-2025',
          quotationDate: '2025-01-01',
          validityEndDate: '2025-03-01',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.quotation.verificationStatus, 'expired');
    });
  });

  // ── 5. Validation Dataset Binding ─────────────────────────────────────────────
  describe('5. Traceable Validation Dataset Binding with SHA-256 Digests', () => {
    it('bundles part CAD, CAM, machine, tooling, and quotation into a traceable validation dataset', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId,
          projectId,
          datasetCode: 'DS-AERO-7742',
          partName: 'Aerospace Hydraulic Valve Manifold',
          partNumber: 'AHVM-7742-C',
          revision: 'Rev C',
          pilotMachineId: machineId,
          pilotToolingIds: [toolId],
          pilotWorkholdingId: workholdingId,
          pilotQuotationId: quotationId,
          stockDimensions: { lengthX: 180, widthY: 120, heightZ: 40 },
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.dataset.datasetCode, 'DS-AERO-7742');
      datasetId = data.dataset.id;
    });

    it('retrieves dataset details and verifies bound resource IDs', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}`, {
        headers: authHeaders(ownerToken),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.dataset.pilotMachineId, machineId);
      assert.equal(data.dataset.pilotQuotationId, quotationId);
    });
  });

  // ── 6. Multi-Discipline Accuracy Scorecard ────────────────────────────────────
  describe('6. Multi-Discipline Accuracy Scorecard Evaluation', () => {
    it('evaluates CAD geometry parameter against CMM inspection', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/evaluate`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discipline: 'CAD_GEOMETRY',
          parameterName: 'Total Part Volume (B-Rep Exact)',
          unit: 'cm³',
          predictedValue: 428.5,
          referenceValue: 427.9,
          referenceSource: 'Zeiss Prismo CMM Scan',
          acceptanceTolerancePct: 1.0,
          engineerAssessment: 'Difference within 0.14% volumetric boundary.',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.evaluation.status, 'PASS');
      assert.ok(data.evaluation.percentageDifference !== null && data.evaluation.percentageDifference < 1.0);
    });

    it('evaluates DFM wall thickness check with discrete PASS_WITH_LIMITATIONS status', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/evaluate`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discipline: 'DFM_INSPECTION',
          parameterName: 'Minimum Rib Wall Thickness',
          unit: 'mm',
          predictedValue: 1.80,
          referenceValue: 1.85,
          referenceSource: 'Optical Comparator Mitutoyo',
          toleranceLimitMin: 1.70,
          toleranceLimitMax: 2.00,
          acceptanceTolerancePct: 5.0,
          engineerAssessment: 'Wall thickness 1.80mm is acceptable with 3-pass finish.',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.evaluation.status, 'PASS_WITH_LIMITATIONS');
    });

    it('evaluates cutting physics torque utilization', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/evaluate`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discipline: 'CUTTING_PHYSICS',
          parameterName: 'Spindle Cutting Torque (Kienzle)',
          unit: 'N·m',
          predictedValue: 50.0,
          referenceValue: 50.5,
          referenceSource: 'Haas NGC Spindle Load Monitor',
          acceptanceTolerancePct: 10.0,
          engineerAssessment: 'Observed spindle torque within 1% of analytical Kienzle prediction.',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.evaluation.status, 'PASS');
    });

    it('evaluates machining stability Altintas-Budak modal prediction', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/evaluate`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          discipline: 'MACHINING_STABILITY',
          parameterName: 'Regenerative Chatter Stability Boundary',
          unit: 'mm',
          predictedValue: 2.02,
          referenceValue: 2.00,
          referenceSource: 'Shop Floor Acoustic Accelerometer',
          acceptanceTolerancePct: 10.0,
          engineerAssessment: 'Stable cutting regime confirmed; zero chatter marks on surface.',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.evaluation.status, 'PASS');
    });

    it('retrieves scorecard records and discipline summaries without unified percentage traps', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/scorecard`, {
        headers: authHeaders(ownerToken),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.ok(data.records.length >= 4);
      assert.ok(data.summaries.length >= 4);
      const hasPass = data.records.some((r: any) => r.status === 'PASS');
      const hasLimitations = data.records.some((r: any) => r.status === 'PASS_WITH_LIMITATIONS');
      assert.ok(hasPass, 'Must have at least one PASS record');
      assert.ok(hasLimitations, 'Must have at least one PASS_WITH_LIMITATIONS record');
    });
  });

  // ── 7. Shop Floor Production Observations & Comparison ────────────────────────
  describe('7. Shop Floor Production Observations & Empirical Comparison', () => {
    it('records actual shop floor production metrics', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/observations`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pilotMachineId: machineId,
          observationDate: '2026-11-22',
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
          observationSource: 'shop_floor_production_run',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.observation.batchQuantity, 30);
    });

    it('computes honest percentage delta comparison against predicted estimates', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/compare`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          predictedEstimates: {
            setupTimeMin: 45.0,
            machiningTimeMin: 18.0,
            cycleTimeMin: 23.0,
            materialWeightKg: 3.1,
            scrapRatePct: 3.5,
          },
        }),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.comparison.totalBatchesRecorded, 1);
      assert.ok(data.comparison.metrics.length >= 3);
      const cycleMetric = data.comparison.metrics.find((m: any) => m.metricKey === 'cycle_time' || m.metricLabel.includes('Cycle'));
      assert.ok(cycleMetric);
      assert.ok(cycleMetric.percentageDeviation <= 10.0);
    });
  });

  // ── 8. Engineer Review Immutability & Safety Release Gates ──────────────────────
  describe('8. Licensed Engineer Review Immutability & Safety Release Gates', () => {
    it('submits a formal engineering review with disposition', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/reviews`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reviewerName: 'Marcus Vance, PE (Lead Manufacturing Engineer)',
          reviewRole: 'Lead Manufacturing Systems Engineer',
          decision: 'Accepted with limitations',
          comments: 'Validation dataset evaluated against Zeiss CMM and Renishaw ballbar data. Part suitable for pilot batch.',
          evidenceReferences: ['CMM-REPORT-AHVM-7742.pdf', 'BALLBAR-TEST-HAAS-VF2.pdf'],
          analysisVersion: 1,
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.equal(data.review.decision, 'Accepted with limitations');
    });

    it('submits a safety release gate with digital cryptographic fingerprint', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/safety-releases`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          releaseStage: 'authorized_release',
          status: 'APPROVED',
          safetyWarnings: [
            'Spindle clearance verified: 50mm rapid clearance above fixture jaws.',
            'Manual single-block execution required on first workpiece.',
          ],
          riskMitigations: [
            'Tool wear offset recalibrated every 20 workpieces.',
          ],
          decisionNotes: 'Safety boundary: Direct CNC controller DNC download prohibited. File staged on secure USB with write-protection.',
        }),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.ok(data.safetyRelease.digitalFingerprint.length === 64, 'Must be 64-character SHA-256');
    });
  });

  // ── 9. Comprehensive 22-Section Evaluation Report ─────────────────────────────
  describe('9. Comprehensive 22-Section Evaluation Report Generation', () => {
    it('generates the 22-section markdown report with SHA-256 digital fingerprint', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/generate-report`, {
        method: 'POST',
        headers: authHeaders(ownerToken),
      });
      assert.equal(res.status, 201);
      const data = await res.json();
      assert.ok(data.success);
      assert.ok(data.report.reportChecksumSha256.length === 64);
      assert.ok(data.report.reportMarkdown.includes('## 1. Participating Organization'));
      assert.ok(data.report.reportMarkdown.includes('## 11. Cutting Physics Validation'));
      assert.ok(data.report.reportMarkdown.includes('## 20. Data Quality Issues'));
      assert.ok(data.report.reportMarkdown.includes('## 22. Pilot Acceptance Decision'));
      assert.ok(['READY_FOR_EXTENDED_PILOT', 'READY_WITH_LIMITATIONS'].includes(data.report.pilotDecision));
    });

    it('retrieves the generated report via GET endpoint', async () => {
      const res = await fetch(`${baseUrl}/api/pilot/datasets/${datasetId}/report`, {
        headers: authHeaders(ownerToken),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.ok(data.report);
      assert.ok(['READY_FOR_EXTENDED_PILOT', 'READY_WITH_LIMITATIONS'].includes(data.report.pilotDecision));
    });
  });

  // ── 10. Agentic Copilot Tool Registry Integration ─────────────────────────────
  describe('10. Copilot Agentic Integration & Automated Validation Tools', () => {
    it('verifies all 8 pilot tools are registered in EngineeringToolRegistry', () => {
      const requiredTools = [
        'create_pilot_project',
        'register_pilot_machine',
        'register_pilot_tooling',
        'import_validation_dataset',
        'compare_engineering_results',
        'record_production_observation',
        'submit_engineering_review',
        'generate_pilot_report',
      ];
      for (const toolName of requiredTools) {
        const def = EngineeringToolRegistry.get(toolName);
        assert.ok(def, `Tool ${toolName} must be registered`);
        assert.ok(def.governanceTier, `Tool ${toolName} must specify governanceTier`);
      }
    });

    it('executes create_pilot_project tool via EngineeringToolRegistry', async () => {
      const result = await EngineeringToolRegistry.executeTool(
        'create_pilot_project',
        {
          name: 'Agentic Pilot Aerospace Partner',
          companyCode: 'AGT-PLT',
          siteLocation: 'Seattle Facility',
          contactEmail: 'agent@factory.org',
          siteName: 'Cell 1 Machining',
        },
        { projectId, userId: ownerId }
      );
      assert.ok(result.success);
      assert.ok(result.data.organization.id);
      assert.equal(result.data.organization.companyCode, 'AGT-PLT');
    });

    it('executes compare_engineering_results tool via EngineeringToolRegistry', async () => {
      const result = await EngineeringToolRegistry.executeTool(
        'compare_engineering_results',
        { datasetId },
        { projectId, userId: ownerId }
      );
      assert.ok(result.success);
      assert.ok(result.data.records.length > 0);
      assert.ok(result.data.summaries.length > 0);
    });
  });
});
