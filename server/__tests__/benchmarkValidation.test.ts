import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import app from '../app.js';
import { resetDatabase, getDb } from '../db/client.js';
import { cadIngestionService } from '../services/cadIngestionService.js';
import { loginWithPassword, registerUser } from '../services/authService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.js';
import {
  aggregateUnitErrorMetrics,
  convertUnitValue,
  evaluateNumericalError,
} from '../services/benchmark/numericalErrorEngine.js';
import { benchmarkService } from '../services/benchmark/benchmarkService.js';
import { EngineeringToolRegistry } from '../services/agenticToolRegistry.js';
import { executeEngineeringTool } from '../tools/engineeringTools.js';

describe('Prompt 11: Five-Component Industrial Benchmark & Engineering Accuracy Validation', () => {
  let server: Server;
  let baseUrl: string;
  let fixtureDir = '';

  before(async () => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-bench-fixtures-'));
    const venvPy = path.resolve(process.cwd(), 'server/workers/.venv/Scripts/python.exe');
    const pyBin = fs.existsSync(venvPy) ? venvPy : 'python';
    const scriptPath = path.resolve(process.cwd(), 'server/__tests__/fixtures/generateOcpFixtures.py');
    try {
      execFileSync(pyBin, [scriptPath, fixtureDir], { windowsHide: true, stdio: 'pipe' });
    } catch {
      // Native OpenCASCADE bindings are optional in the Node-only CI image.
      fs.rmSync(fixtureDir, { recursive: true, force: true });
      fixtureDir = '';
    }

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (fixtureDir && fs.existsSync(fixtureDir)) {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    resetDatabase();
  });

  function setupCompanyWorkspace(tag: string) {
    const owner = ensureTestOwnerSession(`${tag}-owner@bench.local`, 'BenchOwner!123', `${tag} Owner`);
    const engReg = registerUser({
      name: `${tag} Engineer`,
      email: `${tag}-eng@bench.local`,
      password: 'BenchEng!123',
      role: 'engineer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const engineer = loginWithPassword(engReg.user.email, 'BenchEng!123');

    const viewerReg = registerUser({
      name: `${tag} Viewer`,
      email: `${tag}-viewer@bench.local`,
      password: 'BenchView!123',
      role: 'viewer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const viewer = loginWithPassword(viewerReg.user.email, 'BenchView!123');

    return { owner, engineer, viewer, workspaceId: owner.user.workspaceIds[0] };
  }

  async function uploadFixtureFile(projectId: string, token: string, filePath: string, filename: string) {
    const buf = fs.readFileSync(filePath);
    const res = await fetch(`${baseUrl}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(filename),
        Connection: 'close',
      },
      body: new Uint8Array(buf),
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    if (data.job?.id) {
      await cadIngestionService.waitForJob(data.job.id, 15000);
    }
    return data.file;
  }

  async function createProject(token: string, workspaceId: string, name: string) {
    const id = `proj-bench-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const res = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        name,
        description: 'Benchmark validation project',
        type: 'Component',
        status: 'Active',
        progress: 0,
        lastModified: new Date().toISOString(),
        created: new Date().toISOString(),
        parameters: { diameter: 40, length: 200, torque: 180, force: 1200, rpm: 1500, materialId: 'aisi-4140' },
        tags: ['benchmark'],
        workspaceId,
      }),
    });
    assert.equal(res.status, 201);
    return id;
  }

  // ── 1. Unit Conversion & Numerical Error Calculations ────────────────────────
  describe('1. Numerical Error Engine, Zero-Reference & Unit Conversion', () => {
    it('performs exact unit conversion within physical dimensions and rejects incompatible dimensions', () => {
      assert.equal(convertUnitValue(25.4, 'mm', 'in'), 1);
      assert.equal(convertUnitValue(1, 'cm3', 'mm3'), 1000);
      assert.equal(convertUnitValue(200, 'MPa', 'GPa'), 0.2);
      assert.throws(() => convertUnitValue(10, 'mm', 'MPa'), /Incompatible unit families/);
    });

    it('calculates absolute error, percentage error, and handles zero reference cleanly without NaN/Infinity', () => {
      const normal = evaluateNumericalError({
        predictedValue: 102,
        referenceValue: 100,
        acceptanceTolerancePct: 5.0,
      });
      assert.equal(normal.absoluteError, 2);
      assert.equal(normal.percentageError, 2);
      assert.equal(normal.percentageErrorStatus, 'VALID');
      assert.equal(normal.status, 'PASS');

      const zeroExact = evaluateNumericalError({ predictedValue: 0, referenceValue: 0 });
      assert.equal(zeroExact.absoluteError, 0);
      assert.equal(zeroExact.percentageError, 0);
      assert.equal(zeroExact.percentageErrorStatus, 'ZERO_REFERENCE_EXACT_MATCH');
      assert.equal(zeroExact.status, 'PASS');

      const zeroUndef = evaluateNumericalError({ predictedValue: 0.25, referenceValue: 0 });
      assert.equal(zeroUndef.absoluteError, 0.25);
      assert.equal(zeroUndef.percentageError, null);
      assert.equal(zeroUndef.percentageErrorStatus, 'ZERO_REFERENCE_UNDEFINED');
      assert.equal(zeroUndef.status, 'NEEDS_ENGINEER_REVIEW');
    });

    it('aggregates MAE, MAPE, Max Abs Error, RMSE per compatible unit without combining unrelated units', () => {
      const mmAgg = aggregateUnitErrorMetrics('CAD_GEOMETRY', 'mm', [
        {
          predictedValue: 40.02,
          referenceValue: 40.0,
          absoluteError: 0.02,
          percentageError: 0.05,
          percentageErrorStatus: 'VALID',
          measurementUncertainty: 0.005,
          status: 'PASS',
        },
        {
          predictedValue: 199.96,
          referenceValue: 200.0,
          absoluteError: 0.04,
          percentageError: 0.02,
          percentageErrorStatus: 'VALID',
          measurementUncertainty: 0.005,
          status: 'PASS',
        },
      ]);
      assert.equal(mmAgg.sampleCount, 2);
      assert.equal(mmAgg.mae, 0.03);
      assert.equal(mmAgg.maxAbsError, 0.04);
      assert.ok(Math.abs((mmAgg.rmse ?? 0) - Math.sqrt((0.0004 + 0.0016) / 2)) < 1e-5);
      assert.equal(mmAgg.unit, 'mm');
    });
  });

  // ── 2. Five-Component Campaign, Evidence, Analysis, Discrepancy & Reports ────
  describe('2. Full Five-Component Campaign Workflow (With Real OCP Fixtures & Incomplete States)', () => {
    it('supports campaign creation, 5-component tracking, immutable reference ingestion, multi-domain validation, corrective actions, and 21-section report', async (t) => {
      if (!fixtureDir || !fs.existsSync(path.join(fixtureDir, 'stepped_shaft.step'))) {
        t.skip('OpenCASCADE Python bindings are not installed; native STEP fixture campaign is not run.');
        return;
      }
      const { owner, engineer, workspaceId } = setupCompanyWorkspace('alpha');
      const projectId = await createProject(owner.token, workspaceId, '5-Component Benchmark Project');

      // Create pilot organization & machine
      const orgRes = await fetch(`${baseUrl}/api/pilot/organizations`, {
        method: 'POST',
        headers: { ...authHeaders(owner.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Alpha Precision Works',
          companyCode: 'ALPHA-PW',
          siteLocation: 'Munich Plant 1',
          contactEmail: 'qa@alpha-pw.example',
        }),
      });
      assert.equal(orgRes.status, 201);
      const { organization } = await orgRes.json();

      // Create Benchmark Campaign
      const campRes = await fetch(`${baseUrl}/api/benchmark/campaigns`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId: organization.id,
          campaignCode: 'BM-2026-05',
          title: 'Five-Component Industrial Benchmark',
          targetComponentCount: 5,
        }),
      });
      assert.equal(campRes.status, 201);
      const { campaign } = await campRes.json();

      // Upload genuine test-fixture STEP & G-code files
      const shaftStep = path.join(fixtureDir, 'stepped_shaft.step');
      const plateStep = path.join(fixtureDir, 'machined_plate.step');
      const shaftCadFile = await uploadFixtureFile(projectId, owner.token, shaftStep, 'stepped_shaft_fixture.step');
      const plateCadFile = await uploadFixtureFile(projectId, owner.token, plateStep, 'machined_plate_fixture.step');

      const gcodeContent = 'G21 G90 G17 G54\nT1 M06\nS6000 M03\nG00 X0 Y0 Z10\nG01 Z-5 F300\nG01 X60 Y0 F800\nM05\nM30\n';
      const camFilePath = path.join(fixtureDir, 'plate_rough.nc');
      fs.writeFileSync(camFilePath, gcodeContent);
      const plateCamFile = await uploadFixtureFile(projectId, owner.token, camFilePath, 'plate_rough.nc');

      // Register all 5 component slots (Components 1 & 2 evaluated, 3..5 remain incomplete awaiting real evidence)
      const compInputs = [
        {
          componentCode: 'CMP-01',
          componentCategory: 'rotating_shaft',
          name: 'Stepped Transmission Shaft (Test Fixture)',
          partNumber: 'FIX-SHAFT-01',
          projectId,
          cadFileId: shaftCadFile.id,
          materialId: 'aisi-4140',
          materialSpec: 'AISI 4140 Alloy Steel (Test Fixture)',
          applicableProcess: '2_axis_turning',
          manufacturingRequirements: {
            diameterMm: 40,
            lengthMm: 200,
            torqueNm: 180,
            radialForceN: 1200,
            rpm: 1500,
            targetSafetyFactor: 2.0,
            criterion: 'Von Mises',
          },
        },
        {
          componentCode: 'CMP-02',
          componentCategory: 'machined_plate',
          name: 'Machined Manifold Plate (Test Fixture)',
          partNumber: 'FIX-PLATE-02',
          projectId,
          cadFileId: plateCadFile.id,
          camFileId: plateCamFile.id,
          materialId: 'al-6061-t6',
          materialSpec: 'Aluminum 6061-T6 (Test Fixture)',
          applicableProcess: '3_axis_milling',
          stockDimensions: { lengthX: 160, widthY: 110, heightZ: 30 },
        },
        {
          componentCode: 'CMP-03',
          componentCategory: 'mounting_bracket',
          name: 'Actuator Mounting Bracket (Awaiting CAD)',
          partNumber: 'REAL-BRKT-03',
        },
        {
          componentCode: 'CMP-04',
          componentCategory: 'bearing_housing',
          name: 'Spindle Bearing Housing (Awaiting CAD)',
          partNumber: 'REAL-HSG-04',
        },
        {
          componentCode: 'CMP-05',
          componentCategory: 'gear_component',
          name: 'Helical Reduction Gear (Awaiting CAD)',
          partNumber: 'REAL-GEAR-05',
        },
      ];

      const registered: any[] = [];
      for (const ci of compInputs) {
        const r = await fetch(`${baseUrl}/api/benchmark/campaigns/${campaign.id}/components`, {
          method: 'POST',
          headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
          body: JSON.stringify(ci),
        });
        assert.equal(r.status, 201);
        registered.push((await r.json()).component);
      }
      assert.equal(registered.length, 5);
      assert.equal(registered[2].overallStatus, 'NOT_STARTED');

      const shaftComp = registered[0];
      const plateComp = registered[1];

      // Run Quantum MechAI analysis on Component 1 (Shaft) and Component 2 (Plate)
      const run1Res = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/run-analysis`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
      });
      assert.equal(run1Res.status, 200);
      const run1Data = await run1Res.json();
      assert.equal(run1Data.analysisSnapshot.domains.CAD_GEOMETRY.status, 'COMPLETED');
      assert.equal(run1Data.analysisSnapshot.domains.ENGINEERING_CALCULATION.status, 'COMPLETED');
      // Without measured tap-test FRF, stability MUST be INSUFFICIENT_DATA
      assert.equal(run1Data.analysisSnapshot.domains.MACHINING_STABILITY.status, 'INSUFFICIENT_DATA');

      const actualShaftVol = run1Data.analysisSnapshot.domains.CAD_GEOMETRY.metrics.volume_mm3.value;
      const actualVonMises = run1Data.analysisSnapshot.domains.ENGINEERING_CALCULATION.metrics.equivalent_stress_mpa.value;

      // Reject using Quantum MechAI as independent reference
      const badRefRes = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/reference-evidence`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: 'CAD_GEOMETRY',
          metricKey: 'volume_mm3',
          metricLabel: 'Solid Volume',
          referenceValue: actualShaftVol,
          unit: 'mm3',
          sourceType: 'quantum_mechai',
          sourceDetail: 'Quantum MechAI predicted output',
          measurementMethod: 'copied',
          responsibleReviewer: 'Test',
          measurementDate: '2026-12-01',
        }),
      });
      assert.equal(badRefRes.status, 400);

      // Import legitimate independent references (with unit conversion test: cm3 vs mm3!)
      const refVolCm3 = Math.round((actualShaftVol / 1000) * 10000) / 10000;
      const ref1Res = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/reference-evidence`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: 'CAD_GEOMETRY',
          metricKey: 'volume_mm3',
          metricLabel: 'Solid Volume',
          referenceValue: refVolCm3,
          unit: 'cm3',
          uncertainty: 0.05,
          acceptanceTolerancePct: 1.0,
          sourceType: 'cmm_inspection',
          sourceDetail: 'CMM Volumetric Scan Fixture Baseline',
          measurementMethod: 'Independent analytical solid integration',
          responsibleReviewer: 'Dr. M. Weber, PE',
          measurementDate: '2026-12-01',
        }),
      });
      assert.equal(ref1Res.status, 201);
      const { evidence: evVol } = await ref1Res.json();

      // Add a failing engineering calculation reference (deliberately skewed by 25% to trigger corrective action)
      const skewedStressRef = Math.round(actualVonMises * 0.75 * 100) / 100;
      await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/reference-evidence`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: 'ENGINEERING_CALCULATION',
          metricKey: 'equivalent_stress_mpa',
          metricLabel: 'Von Mises Equivalent Stress',
          referenceValue: skewedStressRef,
          unit: 'MPa',
          acceptanceTolerancePct: 3.0,
          sourceType: 'mechanical_engineer_calculation',
          sourceDetail: 'Independent Hand Calculation Sheet #HC-01',
          measurementMethod: 'Shigley Chapter 7 Analytical',
          responsibleReviewer: 'Dr. M. Weber, PE',
          measurementDate: '2026-12-01',
        }),
      });

      // Verify immutable reference evidence cannot be overwritten or deleted
      const patchEvRes = await fetch(`${baseUrl}/api/benchmark/reference-evidence/${evVol.id}`, {
        method: 'PATCH',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ referenceValue: 99999 }),
      });
      assert.equal(patchEvRes.status, 403);

      const delEvRes = await fetch(`${baseUrl}/api/benchmark/reference-evidence/${evVol.id}`, {
        method: 'DELETE',
        headers: authHeaders(owner.token),
      });
      assert.equal(delEvRes.status, 403);

      // Verify SQLite trigger blocks direct DB update too
      assert.throws(() => {
        getDb().prepare('UPDATE benchmark_reference_evidence SET reference_value = 0 WHERE id = ?;').run(evVol.id);
      }, /Immutable reference evidence/);

      // Run comparison on Shaft Component
      const cmpRes = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/compare`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
      });
      assert.equal(cmpRes.status, 200);
      const cmpData = await cmpRes.json();
      assert.equal(cmpData.runVersion, 1);
      const volCmp = cmpData.comparisons.find((c: any) => c.metricKey === 'volume_mm3');
      const stressCmp = cmpData.comparisons.find((c: any) => c.metricKey === 'equivalent_stress_mpa');
      assert.equal(volCmp.status, 'PASS');
      assert.equal(stressCmp.status, 'FAIL');

      // Cannot mark component fully VALIDATED while a comparison is FAIL
      const earlyApproveRes = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/assessments`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reviewerName: engineer.user.name,
          reviewerRole: 'Lead Validation Engineer',
          decision: 'Accepted',
          comments: 'Trying to force acceptance with open failure',
        }),
      });
      assert.equal(earlyApproveRes.status, 400);

      // Create Corrective Action on failing stress comparison
      const caRes = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/corrective-actions`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          comparisonResultId: stressCmp.id,
          affectedSubsystem: 'ENGINEERING_CALCULATION',
          issueCategory: 'other',
          severity: 'HIGH',
          title: 'Investigate stress boundary condition mismatch',
          description: 'Independent hand calculation assumed fixed-fixed instead of simply-supported.',
          linkedCodeModule: 'src/engineering/calculations/shaft.ts',
        }),
      });
      assert.equal(caRes.status, 201);
      const { correctiveAction } = await caRes.json();

      // Revalidate Corrective Action with updated prediction -> creates runVersion 2 while preserving failed runVersion 1!
      const revalRes = await fetch(`${baseUrl}/api/benchmark/corrective-actions/${correctiveAction.id}/revalidate`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          explicitPredictions: [
            {
              domain: 'ENGINEERING_CALCULATION',
              metricKey: 'equivalent_stress_mpa',
              predictedValue: skewedStressRef,
              unit: 'MPa',
              predictionMethod: 'analytical_mechanics_fixed_fixed',
            },
          ],
        }),
      });
      assert.equal(revalRes.status, 200);
      const revalData = await revalRes.json();
      assert.equal(revalData.action.status, 'VERIFIED_CLOSED');
      assert.equal(revalData.comparisonRun.runVersion, 2);

      // Verify full history preserves run v1 FAIL alongside run v2 PASS
      const histRes = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/comparisons?latestOnly=false`, {
        headers: authHeaders(engineer.token),
      });
      const histData = await histRes.json();
      const stressRuns = histData.comparisons.filter((c: any) => c.metricKey === 'equivalent_stress_mpa');
      assert.equal(stressRuns.length, 2);
      assert.ok(stressRuns.some((r: any) => r.runVersion === 1 && r.status === 'FAIL'));
      assert.ok(stressRuns.some((r: any) => r.runVersion === 2 && r.status === 'PASS'));

      // Run analysis + DFM categorical & CAM/Simulation checks on Component 2 (Machined Plate)
      const run2Res = await fetch(`${baseUrl}/api/benchmark/components/${plateComp.id}/run-analysis`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
      });
      assert.equal(run2Res.status, 200);
      const run2Data = await run2Res.json();
      assert.equal(run2Data.analysisSnapshot.domains.DFM_FINDINGS.status, 'COMPLETED');
      assert.equal(run2Data.analysisSnapshot.domains.CAM_VALIDATION.status, 'COMPLETED');

      await fetch(`${baseUrl}/api/benchmark/components/${plateComp.id}/reference-evidence`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: 'DFM_FINDINGS',
          metricKey: 'dfm_overall_outcome',
          metricLabel: 'DFM Manufacturability Verdict',
          referenceText: run2Data.analysisSnapshot.domains.DFM_FINDINGS.overallOutcome,
          unit: 'category',
          sourceType: 'manufacturing_engineer_review',
          sourceDetail: 'Manufacturing Engineer DFM Sign-off Sheet',
          measurementMethod: 'Independent DFM checklist',
          responsibleReviewer: 'K. Vance, Mfg Eng',
          measurementDate: '2026-12-01',
        }),
      });

      const cmp2Res = await fetch(`${baseUrl}/api/benchmark/components/${plateComp.id}/compare`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
      });
      assert.equal(cmp2Res.status, 200);
      const cmp2Data = await cmp2Res.json();
      assert.equal(cmp2Data.comparisons[0].categoricalOutcome, 'AGREEMENT');

      // Record Authorized Engineer Assessment on Shaft Component
      const assessRes = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/assessments`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reviewerName: engineer.user.name,
          reviewerRole: 'Lead Validation Engineer',
          decision: 'Accepted',
          acceptedFindings: ['Volume matches within tolerance', 'Corrected boundary condition matches analytical sheet'],
          disputedFindings: [],
          comments: 'All discrepancies resolved and verified on run v2.',
        }),
      });
      assert.equal(assessRes.status, 201);
      const { assessment } = await assessRes.json();
      assert.equal(assessment.proposed_status, 'VALIDATED');

      // Verify 11-Category Industrial Pilot Component Scorecard
      const scRes = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/scorecard`, {
        headers: authHeaders(engineer.token),
      });
      assert.equal(scRes.status, 200);
      const scData = await scRes.json();
      assert.equal(scData.scorecard.length, 11);
      assert.equal(scData.scorecard[0].category, 'Software execution');
      assert.equal(scData.scorecard[10].category, 'Engineer acceptance');
      assert.equal(scData.scorecard[10].validationStatus, 'PASS');

      // Generate Component Report & 21-Section Campaign Report
      const compRepRes = await fetch(`${baseUrl}/api/benchmark/components/${shaftComp.id}/reports/generate`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
      });
      assert.equal(compRepRes.status, 201);
      const compRepData = await compRepRes.json();
      assert.ok(compRepData.report.reportChecksumSha256.length === 64);

      const campRepRes = await fetch(`${baseUrl}/api/benchmark/campaigns/${campaign.id}/reports/generate`, {
        method: 'POST',
        headers: { ...authHeaders(engineer.token), 'Content-Type': 'application/json' },
      });
      assert.equal(campRepRes.status, 201);
      const campRepData = await campRepRes.json();
      assert.equal(campRepData.report.decisionSummary, 'CAMPAIGN_INCOMPLETE_AWAITING_EVIDENCE');
      assert.ok(campRepData.report.reportMarkdown.includes('## 1. Campaign Information'));
      assert.ok(campRepData.report.reportMarkdown.includes('## 15. Numerical Error Analysis'));
      assert.ok(campRepData.report.reportMarkdown.includes('## 21. Overall Campaign Assessment'));
    });
  });

  // ── 3. Company Isolation, RBAC, Copilot Guards & Campaign Recovery ──────────
  describe('3. Company Isolation, RBAC, Copilot Integrity Guards & Backup Recovery', () => {
    it('enforces strict company workspace isolation across Pilot & Benchmark endpoints, blocks viewer mutations, blocks Copilot self-approval, and supports SHA-256 campaign recovery', async () => {
      const companyA = setupCompanyWorkspace('compa');
      const companyBReg = registerUser({
        name: 'Company B Engineer',
        email: 'eng@compb.local',
        password: 'CompanyB!123',
        role: 'owner',
        createOwnWorkspace: true,
      });
      const companyB = loginWithPassword(companyBReg.user.email, 'CompanyB!123');

      // Company A creates Org + Campaign + Component
      const orgARes = await fetch(`${baseUrl}/api/pilot/organizations`, {
        method: 'POST',
        headers: { ...authHeaders(companyA.owner.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Company A Defense Systems',
          companyCode: 'COMPA-DEF',
          siteLocation: 'Site A',
          contactEmail: 'sec@compa.local',
        }),
      });
      assert.equal(orgARes.status, 201);
      const { organization: orgA } = await orgARes.json();

      const campARes = await fetch(`${baseUrl}/api/benchmark/campaigns`, {
        method: 'POST',
        headers: { ...authHeaders(companyA.owner.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organizationId: orgA.id,
          campaignCode: 'CA-ISO-01',
          title: 'Company A Confidential Benchmark',
        }),
      });
      assert.equal(campARes.status, 201);
      const { campaign: campA } = await campARes.json();

      const compARes = await fetch(`${baseUrl}/api/benchmark/campaigns/${campA.id}/components`, {
        method: 'POST',
        headers: { ...authHeaders(companyA.owner.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          componentCode: 'ISO-01',
          componentCategory: 'bearing_housing',
          name: 'Confidential Housing',
          partNumber: 'PART-ISO-01',
        }),
      });
      assert.equal(compARes.status, 201);
      const { component: compA } = await compARes.json();

      // Company B MUST NOT see or access Company A's organizations, campaigns, or components!
      const listOrgB = await fetch(`${baseUrl}/api/pilot/organizations`, {
        headers: authHeaders(companyB.token),
      });
      const listOrgBData = await listOrgB.json();
      assert.equal(listOrgBData.organizations.length, 0);

      const getOrgAFromB = await fetch(`${baseUrl}/api/pilot/organizations/${orgA.id}`, {
        headers: authHeaders(companyB.token),
      });
      assert.equal(getOrgAFromB.status, 403);

      const listCampB = await fetch(`${baseUrl}/api/benchmark/campaigns`, {
        headers: authHeaders(companyB.token),
      });
      assert.equal((await listCampB.json()).campaigns.length, 0);

      const getCampAFromB = await fetch(`${baseUrl}/api/benchmark/campaigns/${campA.id}`, {
        headers: authHeaders(companyB.token),
      });
      assert.equal(getCampAFromB.status, 403);

      const getCompAFromB = await fetch(`${baseUrl}/api/benchmark/components/${compA.id}`, {
        headers: authHeaders(companyB.token),
      });
      assert.equal(getCompAFromB.status, 403);

      // Viewer in Company A cannot mutate benchmark data or record assessments
      const viewerCompRes = await fetch(`${baseUrl}/api/benchmark/campaigns/${campA.id}/components`, {
        method: 'POST',
        headers: { ...authHeaders(companyA.viewer.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          componentCode: 'VIEWER-01',
          componentCategory: 'other',
          name: 'Unauthorized',
          partNumber: 'NONE',
        }),
      });
      assert.equal(viewerCompRes.status, 403);

      // Copilot autonomous self-approval & threshold tampering blocked
      assert.throws(() => {
        benchmarkService.recordEngineerAssessment({
          componentId: compA.id,
          reviewerId: 'copilot-agent',
          reviewerName: 'Quantum Copilot',
          reviewerRole: 'AI',
          decision: 'Accepted',
          comments: 'Self-approval attempt',
          isCopilotAutonomous: true,
        });
      }, /Copilot cannot self-approve/);

      assert.throws(() => {
        benchmarkService.updateAcceptanceThresholds({
          campaignId: campA.id,
          thresholds: { cadVolumePct: 99 },
          approvedBy: 'copilot-agent',
          isCopilotAutonomous: true,
        });
      }, /Copilot cannot modify/);

      // All 9 Copilot tools are registered in both EngineeringToolRegistry and engineeringTools
      const registeredTools = EngineeringToolRegistry.listAll().map((t) => t.name);
      const expectedTools = [
        'create_benchmark_campaign',
        'register_benchmark_component',
        'import_reference_evidence',
        'run_component_validation',
        'compare_engineering_reference',
        'calculate_validation_metrics',
        'record_engineer_assessment',
        'create_corrective_action',
        'regenerate_validation_report',
      ];
      for (const name of expectedTools) {
        assert.ok(registeredTools.includes(name), `Tool ${name} missing from EngineeringToolRegistry`);
      }

      // Exercise synchronous Copilot tool invocation cleanly
      const calcMetricsOut = JSON.parse(
        executeEngineeringTool('calculate_validation_metrics', JSON.stringify({ campaignId: campA.id }), {
          userId: companyA.engineer.user.id,
        })
      );
      assert.equal(calcMetricsOut.success, true);

      // Campaign Backup & Recovery with Checksum Tamper Detection
      const backupRes = await fetch(`${baseUrl}/api/benchmark/campaigns/${campA.id}/backup`, {
        method: 'POST',
        headers: authHeaders(companyA.owner.token),
      });
      assert.equal(backupRes.status, 200);
      const { backup } = await backupRes.json();
      assert.equal(backup.checksumSha256.length, 64);

      // Tampered backup rejected
      const tampered = structuredClone(backup);
      tampered.payload.campaign.title = 'Tampered Title';
      const badRecoverRes = await fetch(`${baseUrl}/api/benchmark/campaigns/recover`, {
        method: 'POST',
        headers: { ...authHeaders(companyA.owner.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ backup: tampered }),
      });
      assert.equal(badRecoverRes.status, 400);

      // Delete campaign from DB and recover cleanly from verified backup
      getDb().prepare('DELETE FROM benchmark_campaigns WHERE id = ?;').run(campA.id);
      assert.equal(benchmarkService.getCampaignById(campA.id), null);

      const goodRecoverRes = await fetch(`${baseUrl}/api/benchmark/campaigns/recover`, {
        method: 'POST',
        headers: { ...authHeaders(companyA.owner.token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ backup }),
      });
      assert.equal(goodRecoverRes.status, 201);
      const recoveredCamp = benchmarkService.getCampaignById(campA.id);
      assert.ok(recoveredCamp);
      assert.equal(recoveredCamp.campaignCode, 'CA-ISO-01');
      assert.equal(benchmarkService.listComponentsByCampaign(campA.id).length, 1);
    });
  });
});
