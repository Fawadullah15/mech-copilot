import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { registerUser, loginWithPassword } from '../services/authService.js';
import { manufacturingResourceService } from '../services/manufacturingResourceService.js';
import { engineeringDependencyService } from '../services/engineeringDependencyService.js';
import { manufacturingJobService } from '../services/production/manufacturingJobService.js';
import { qualityAndNcrService } from '../services/production/qualityAndNcrService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Prompt 16: Industrial Production Operations & Manufacturing Lifecycle', () => {
  let server: Server;
  const PORT = 3033;
  const BASE_URL = `http://localhost:${PORT}`;
  let ownerToken = '';
  let viewerToken = '';

  async function api(method: string, route: string, token: string, body?: any) {
    const res = await fetch(`${BASE_URL}${route}`, {
      method,
      headers: {
        ...authHeaders(token),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // plain text
    }
    return { status: res.status, body: parsed };
  }

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetDatabase();
    const owner = ensureTestOwnerSession();
    ownerToken = owner.token;

    const viewerReg = registerUser({
      email: 'p16-viewer@mech.test',
      name: 'P16 Viewer',
      password: 'ViewerPassword!123',
      role: 'viewer',
    });
    if (viewerReg) {
      viewerToken = loginWithPassword('p16-viewer@mech.test', 'ViewerPassword!123').token;
    }
  });

  it('executes complete end-to-end engineering -> job -> routing -> execution -> quality/NCR -> actual cost -> report lifecycle', async () => {
    const nowIso = new Date().toISOString();
    const projectId = `proj-p16-${Date.now()}`;
    const createProj = await api('POST', '/api/projects', ownerToken, {
      id: projectId,
      name: 'P16 Industrial Shaft Run',
      description: 'Prompt 16 full production lifecycle shaft',
      type: 'Power Transmission Shaft',
      status: 'Active',
      progress: 50,
      lastModified: nowIso,
      created: nowIso,
      tags: ['prompt16', 'production'],
      parameters: {
        diameter: 45,
        length: 320,
        torque: 500,
        force: 2500,
        rpm: 1500,
        materialId: 'aisi-4140',
        safetyFactor: 2.0,
        temperature: 25,
        criterion: 'Von Mises',
      },
    });
    assert.equal(createProj.status, 201);

    // Seed verified US pricing rates & grab machine/tool
    const rates = [
      { countryCode: 'US', rateCategory: 'material', itemKey: 'MAT-4140', itemLabel: 'AISI 4140 Bar', currency: 'USD', unit: 'kg', amount: 6.5, verificationStatus: 'verified' },
      { countryCode: 'US', rateCategory: 'machine_turning', itemKey: 'MCH-TURN', itemLabel: 'CNC Lathe Rate', currency: 'USD', unit: 'hour', amount: 85, verificationStatus: 'verified' },
      { countryCode: 'US', rateCategory: 'labor_operator', itemKey: 'LAB-OP', itemLabel: 'CNC Operator', currency: 'USD', unit: 'hour', amount: 32, verificationStatus: 'verified' },
    ];
    for (const r of rates) {
      const rRes = await api('POST', '/api/resources/pricing/rates', ownerToken, r);
      assert.equal(rRes.status, 201);
    }

    const machines = manufacturingResourceService.listMachines({ workspaceIds: ['ws-default'] });
    const tools = manufacturingResourceService.listCuttingTools({ workspaceIds: ['ws-default'] });
    const machineId = machines[0].id;
    const toolId = tools[0]?.id || null;

    // 1. Create Manufacturing Job in DRAFT
    const jobRes = await api('POST', '/api/production/jobs', ownerToken, {
      projectId,
      machineId,
      materialId: 'aisi-4140',
      routeType: '2_axis_turning',
      batchQuantity: 10,
      priority: 'HIGH',
      inspectionRequirements: ['OD Ø45 ±0.02 mm', 'FAI Required'],
    });
    assert.equal(jobRes.status, 201);
    const jobId = jobRes.body.id as string;
    assert.equal(jobRes.body.status, 'DRAFT');

    // Viewer cannot create or modify jobs
    const viewerJob = await api('POST', '/api/production/jobs', viewerToken, { projectId, batchQuantity: 5 });
    assert.equal(viewerJob.status, 403);

    // 2. Create Draft Routing + Operation Cards
    const routingRes = await api('POST', `/api/production/jobs/${jobId}/routings`, ownerToken, {
      operations: [
        {
          operationNumber: 'OP10',
          operationType: 'turning',
          title: 'Rough & Finish Turn OD Ø45',
          machineId,
          toolId,
          cuttingParams: { vc: 180, feed: 0.2 },
          cuttingParamsProvenance: 'CALCULATED_STARTING_BASELINE',
          expectedSetupTimeMin: 30,
          expectedCycleTimeMin: 8,
          inspectionCheckpoints: ['OD Ø45.00 ±0.02 mm'],
        },
      ],
    });
    assert.equal(routingRes.status, 201);
    assert.equal(routingRes.body.status, 'DRAFT');
    const routingId = routingRes.body.id as string;
    const opId = routingRes.body.operations[0].id as string;

    // 3. Transition DRAFT -> ENGINEERING_REVIEW -> READY_FOR_PLANNING -> PLANNED
    assert.equal((await api('POST', `/api/production/jobs/${jobId}/transition`, ownerToken, { newStatus: 'ENGINEERING_REVIEW' })).status, 200);
    assert.equal((await api('POST', `/api/production/jobs/${jobId}/transition`, ownerToken, { newStatus: 'READY_FOR_PLANNING' })).status, 200);
    assert.equal((await api('POST', `/api/production/jobs/${jobId}/transition`, ownerToken, { newStatus: 'PLANNED' })).status, 200);

    // Release blocked while routing is DRAFT
    const blockedCheck = await api('GET', `/api/production/jobs/${jobId}/release-check`, ownerToken);
    assert.equal(blockedCheck.body.readyForRelease, false);

    // Stale engineering change flags routing STALE
    engineeringDependencyService.recordCalculationNode({ projectId, domain: 'shaft_mechanics', status: 'CURRENT' });
    engineeringDependencyService.propagateChangeImpact({ projectId, changeType: 'material', reason: 'Material spec updated' });
    const staleBlocked = await api('GET', `/api/production/jobs/${jobId}/release-check`, ownerToken);
    assert.equal(staleBlocked.body.readyForRelease, false);
    assert.ok(staleBlocked.body.blockers.some((b: string) => /stale/i.test(b)));

    // Clear stale & create fresh approved routing
    engineeringDependencyService.recordCalculationNode({ projectId, domain: 'shaft_mechanics', status: 'CURRENT' });
    const cleanRouting = await api('POST', `/api/production/jobs/${jobId}/routings`, ownerToken, {
      operations: [
        {
          operationNumber: 'OP10',
          operationType: 'turning',
          title: 'Rough & Finish Turn OD Ø45',
          machineId,
          toolId,
          expectedSetupTimeMin: 30,
          expectedCycleTimeMin: 8,
        },
      ],
    });
    assert.equal(cleanRouting.status, 201);
    const cleanRoutingId = cleanRouting.body.id as string;
    const cleanOpId = cleanRouting.body.operations[0].id as string;
    assert.ok(cleanRoutingId !== routingId && cleanOpId !== opId);

    // Copilot cannot self-approve routing or release job
    assert.throws(() => manufacturingJobService.approveProductionRouting(cleanRoutingId, { userId: 'copilot-agent', role: 'engineer' }), /cannot self-approve/i);
    const approvedRouting = await api('POST', `/api/production/routings/${cleanRoutingId}/approve`, ownerToken, {});
    assert.equal(approvedRouting.status, 200);
    assert.equal(approvedRouting.body.status, 'APPROVED');

    assert.throws(() => manufacturingJobService.transitionJobStatus(jobId, { newStatus: 'RELEASED' }, { userId: 'copilot-agent', role: 'engineer' }), /Copilot cannot approve or release/i);
    const releaseRes = await api('POST', `/api/production/jobs/${jobId}/transition`, ownerToken, { newStatus: 'RELEASED' });
    assert.equal(releaseRes.status, 200);
    assert.equal(releaseRes.body.status, 'RELEASED');

    // 4. Material Batch Receipt, Allocation & Consumption
    const batchRes = await api('POST', '/api/production/material-batches', ownerToken, {
      materialId: 'aisi-4140',
      supplierName: 'ThyssenKrupp Materials',
      gradeSpecification: 'AISI 4140 QT',
      heatNumber: 'HT-2026-8812',
      certificateRef: 'EN10204-3.1-8812',
      receivedQty: 100,
      unit: 'kg',
    });
    assert.equal(batchRes.status, 201);

    const allocRes = await api('POST', '/api/production/material-batches/allocate', ownerToken, {
      batchId: batchRes.body.id,
      jobId,
      issuedQty: 50,
    });
    assert.equal(allocRes.status, 201);

    const consumeRes = await api('POST', `/api/production/material-allocations/${allocRes.body.id}/consume`, ownerToken, {
      consumedQty: 42,
      scrappedQty: 4,
    });
    assert.equal(consumeRes.status, 200);

    // 5. Execution Logs, Impossible Quantity Guard & Audited Correction
    const invalidQty = await api('POST', '/api/production/executions', ownerToken, {
      jobId,
      operationCardId: cleanOpId,
      operatorUserId: 'op-ali',
      status: 'COMPLETED',
      actualStartAt: '2026-12-02T08:00:00Z',
      actualFinishAt: '2026-12-02T09:30:00Z',
      qtyStarted: 10,
      qtyCompleted: 12,
    });
    assert.equal(invalidQty.status, 400);

    const execRes = await api('POST', '/api/production/executions', ownerToken, {
      jobId,
      operationCardId: cleanOpId,
      machineId,
      operatorUserId: 'op-ali',
      shiftCode: 'SHIFT-A',
      status: 'COMPLETED',
      actualStartAt: '2026-12-02T08:00:00Z',
      actualFinishAt: '2026-12-02T09:35:00Z',
      qtyStarted: 10,
      qtyCompleted: 9,
      qtyRejected: 1,
      qtyReworked: 1,
      recordedSetupTimeMin: 35,
      recordedCycleTimeMin: 82,
      downtimeMin: 10,
      downtimeReason: 'Chip clear',
      materialBatchId: batchRes.body.id,
      heatNumber: 'HT-2026-8812',
    });
    assert.equal(execRes.status, 201);

    const corrRes = await api('POST', `/api/production/executions/${execRes.body.id}/correct`, ownerToken, {
      fieldName: 'downtimeMin',
      newValue: 12,
      reason: 'Updated per supervisor shift sheet',
    });
    assert.equal(corrRes.status, 200);
    assert.equal(corrRes.body.correction.previous_value, '10');
    assert.equal(corrRes.body.updatedLog.downtime_min, 12);

    // 6. Quality Inspection: unmeasured -> MISSING_EVIDENCE, failed -> NCR -> Disposition -> CLOSED
    const missingInsp = await api('POST', '/api/production/quality/inspections', ownerToken, {
      jobId,
      operationCardId: cleanOpId,
      inspectionType: 'FAI',
      characteristicName: 'Runout TIR',
    });
    assert.equal(missingInsp.status, 201);
    assert.equal(missingInsp.body.result_status, 'MISSING_EVIDENCE');

    const failInsp = await api('POST', '/api/production/quality/inspections', ownerToken, {
      jobId,
      operationCardId: cleanOpId,
      inspectionType: 'FINAL',
      characteristicName: 'Journal Diameter Ø45',
      nominalValue: 45.0,
      tolerancePlus: 0.02,
      toleranceMinus: 0.02,
      measuredValue: 45.06,
      unit: 'mm',
      instrumentId: 'MIC-04',
      instrumentCalibrationStatus: 'VALID',
    });
    assert.equal(failInsp.status, 201);
    assert.equal(failInsp.body.result_status, 'FAIL');

    assert.throws(() => qualityAndNcrService.recordInspectionMeasurement({ jobId, inspectionType: 'FINAL', characteristicName: 'Fake', measuredValue: 45 }, { userId: 'copilot-agent', role: 'engineer' }), /cannot fabricate/i);

    const ncrRes = await api('POST', '/api/production/ncrs', ownerToken, {
      jobId,
      inspectionRecordId: failInsp.body.id,
      materialBatchId: batchRes.body.id,
      failedCharacteristic: 'Journal Diameter Ø45 (+0.06 mm oversize)',
      severity: 'MAJOR',
      containmentAction: 'Quarantined 1 oversize shaft',
      disposition: 'REWORK',
    });
    assert.equal(ncrRes.status, 201);

    const closeNcr = await api('PATCH', `/api/production/ncrs/${ncrRes.body.id}`, ownerToken, {
      rootCause: 'Tool offset drift',
      correctiveAction: 'Re-ground + offset calibrated',
      status: 'CLOSED',
    });
    assert.equal(closeNcr.status, 200);
    assert.equal(closeNcr.body.status, 'CLOSED');

    // 7. Maintenance & Tool Usage
    const maintRes = await api('POST', '/api/production/maintenance', ownerToken, {
      machineId,
      recordType: 'CALIBRATION',
      title: 'Spindle Runout Verification',
      downtimeMin: 15,
      calibrationStatus: 'PASS',
      completedAt: nowIso,
    });
    assert.equal(maintRes.status, 201);

    if (toolId) {
      const toolUseRes = await api('POST', '/api/production/tool-usage', ownerToken, {
        toolId,
        machineId,
        jobId,
        operationCardId: cleanOpId,
        eventType: 'USAGE',
        usageMinutes: 82,
        estimatedToolLifeMin: 240,
      });
      assert.equal(toolUseRes.status, 201);
    }

    // 8. Actual Cost & Performance + Production Documents
    const perfRes = await api('GET', `/api/production/jobs/${jobId}/performance?countryCode=US`, ownerToken);
    assert.equal(perfRes.status, 200);
    assert.equal(perfRes.body.isComplete, true);
    assert.ok(perfRes.body.actual.totalBatchCost > 0);
    assert.equal(perfRes.body.performanceMetrics.actualCompleted, 9);

    const docRes = await api('POST', '/api/production/documents', ownerToken, {
      jobId,
      documentType: 'PRODUCTION_COMPLETION',
      countryCode: 'US',
    });
    assert.equal(docRes.status, 201);
    assert.equal(docRes.body.status, 'DRAFT');

    const approveDoc = await api('POST', `/api/production/documents/${docRes.body.id}/approve`, ownerToken, {
      status: 'FINAL',
    });
    assert.equal(approveDoc.status, 200);
    assert.equal(approveDoc.body.status, 'FINAL');

    // 9. Copilot NL Production Queries
    const chatQueries = [
      'Create a manufacturing job for 20 parts',
      'Check blockers before job release',
      'Compare estimated and actual production performance',
      'Prepare a production traveler',
    ];
    for (const content of chatQueries) {
      const chatRes = await api('POST', '/api/chat', ownerToken, {
        projectId,
        provider: 'offline',
        messages: [{ role: 'user', content }],
      });
      assert.equal(chatRes.status, 200);
      assert.ok(Array.isArray(chatRes.body.toolsUsed) && chatRes.body.toolsUsed.length >= 1, `Expected tool call for: ${content}`);
    }
  });
});
