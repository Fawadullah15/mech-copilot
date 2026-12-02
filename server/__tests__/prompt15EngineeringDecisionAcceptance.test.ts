import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { registerUser, loginWithPassword } from '../services/authService.js';
import { manufacturingResourceService } from '../services/manufacturingResourceService.js';
import { resourceGovernanceService } from '../services/resourceGovernanceService.js';
import { engineeringDependencyService } from '../services/engineeringDependencyService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Prompt 15: Complete Engineering Intelligence & Manufacturing Decision System', () => {
  let server: Server;
  const PORT = 3032;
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
      // plain text or csv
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
      email: 'p15-viewer@mech.test',
      name: 'P15 Viewer',
      password: 'ViewerPassword!123',
      role: 'viewer',
    });
    if (viewerReg) {
      viewerToken = loginWithPassword('p15-viewer@mech.test', 'ViewerPassword!123').token;
    }
  });

  it('1. Provenance, completeness audit, tool-holder compatibility & CSV import review pipeline', async () => {
    const provRes = await api('POST', '/api/resources/provenance', ownerToken, {
      entityType: 'material',
      entityId: 'aisi-4140',
      propertyKey: 'yieldStrength',
      propertyValue: 655,
      unit: 'MPa',
      sourceType: 'published_standard',
      sourceReference: 'ASTM A29 / ASM Handbook',
      verificationStatus: 'PENDING_REVIEW',
    });
    assert.equal(provRes.status, 201);
    assert.equal(provRes.body.verificationStatus, 'PENDING_REVIEW');

    // Viewer cannot review/approve provenance
    const viewerReview = await api('POST', `/api/resources/provenance/${provRes.body.id}/review`, viewerToken, {
      decision: 'VERIFIED',
    });
    assert.equal(viewerReview.status, 403);

    // Owner/Engineer verifies provenance
    const engReview = await api('POST', `/api/resources/provenance/${provRes.body.id}/review`, ownerToken, {
      decision: 'VERIFIED',
      notes: 'Confirmed against ASTM A29',
    });
    assert.equal(engReview.status, 200);
    assert.equal(engReview.body.verificationStatus, 'VERIFIED');

    // Resource quality audit returns completeness metrics without fabricating missing fields
    const qualityRes = await api('GET', '/api/resources/quality', ownerToken);
    assert.equal(qualityRes.status, 200);
    assert.ok(qualityRes.body.summary.totalAudited > 0);
    assert.ok(Array.isArray(qualityRes.body.pricingIssues));

    // CSV import preview detects duplicates + conflicts against VERIFIED property and validation errors
    const csvContent = [
      'name,category,yieldStrength,ultimateStrength,elasticModulus,density',
      'AISI 4140 Steel,Alloy Steel,710,1020,205,7850',
      '42CrMo4 Quenched Steel,Alloy Steel,750,1000,210,7850',
      ',Alloy Steel,-50,400,200,7850',
    ].join('\n');

    const previewRes = await api('POST', '/api/resources/import/preview', ownerToken, {
      resourceType: 'material',
      sourceName: 'Vendor Spec Sheet 2026',
      sourceReference: 'VND-MAT-09',
      format: 'csv',
      content: csvContent,
    });
    assert.equal(previewRes.status, 201);
    assert.equal(previewRes.body.totalRows, 3);
    assert.equal(previewRes.body.validRows, 1);
    assert.equal(previewRes.body.errorRows, 1);
    assert.equal(previewRes.body.conflictRows, 1);
    assert.equal(previewRes.body.rows[0].conflicts[0].existingVerified, true);

    // Approve batch without overwriteVerified -> applies new 42CrMo4, skips verified conflict
    const approveRes = await api('POST', `/api/resources/import/${previewRes.body.batchId}/approve`, ownerToken, {
      overwriteVerified: false,
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.body.appliedCount, 1);
    assert.equal(approveRes.body.skippedConflicts, 1);

    // Copilot cannot self-approve resource import batches
    assert.throws(
      () =>
        resourceGovernanceService.approveImportBatch(
          previewRes.body.batchId,
          {},
          { userId: 'copilot-agent', role: 'engineer' }
        ),
      /cannot approve/i
    );

    // Tool-holder assembly compatibility check
    const tools = manufacturingResourceService.listCuttingTools({ workspaceIds: ['ws-default'] });
    const holders = manufacturingResourceService.listToolHolders({ workspaceIds: ['ws-default'] });
    const machines = manufacturingResourceService.listMachines({ workspaceIds: ['ws-default'] });
    if (tools.length > 0 && holders.length > 0) {
      const compatRes = await api('POST', '/api/resources/tools/holder-compatibility', ownerToken, {
        toolId: tools[0].id,
        holderId: holders[0].id,
        machineId: machines[0]?.id,
      });
      assert.equal(compatRes.status, 200);
      assert.ok(['COMPATIBLE', 'WARNING', 'INCOMPATIBLE', 'INSUFFICIENT_DATA'].includes(compatRes.body.status));
    }
  });

  it('2. Machine suitability, cutting parameters, routes, cost intelligence, dependency impact & Copilot', async () => {
    const projectId = `proj-p15-${Date.now()}`;
    const nowIso = new Date().toISOString();
    const createProj = await api('POST', '/api/projects', ownerToken, {
      id: projectId,
      name: 'P15 Decision System Shaft',
      description: 'Prompt 15 verification shaft',
      type: 'Power Transmission Shaft',
      status: 'Active',
      progress: 10,
      lastModified: nowIso,
      created: nowIso,
      tags: ['prompt15', 'shaft'],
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

    // Machine suitability separates suitable, unsuitable & insufficient data
    const machineRes = await api('POST', '/api/resources/decision/machines', ownerToken, {
      partDimensionsMm: [320, 45, 45],
      requiredProcess: '2_axis_turning',
      minRequiredRpm: 1500,
      minRequiredPowerKw: 5,
    });
    assert.equal(machineRes.status, 200);
    assert.ok(machineRes.body.evaluatedCount > 0);
    assert.ok(machineRes.body.unsuitableMachines.length > 0);

    // Cutting parameter intelligence separates manufacturer data from calculated starting baseline
    const cuttingRes = await api('POST', '/api/resources/decision/cutting-params', ownerToken, {
      operationCategory: 'turning_od_rough',
      materialId: 'aisi-4140',
    });
    assert.equal(cuttingRes.status, 200);
    assert.equal(cuttingRes.body.provenProductionSetting, false);
    assert.ok(Array.isArray(cuttingRes.body.internallyCalculatedStartingParameters));

    // Route comparison
    const routeRes = await api('POST', '/api/resources/decision/routes', ownerToken, {
      partDimensionsMm: [320, 45, 45],
      materialId: 'aisi-4140',
      quantity: 100,
    });
    assert.equal(routeRes.status, 200);
    assert.equal(routeRes.body.routes.length, 3);

    // Cost estimation on unconfigured country returns INPUT_INCOMPLETE without inventing totals
    const incompleteCost = await api('POST', '/api/resources/cost/estimate', ownerToken, {
      projectId,
      materialId: 'aisi-4140',
      countryCode: 'AE',
      quantity: 100,
      partMassKg: 4.0,
      cycleTimeMinPerPart: 12,
      setupTimeMin: 45,
    });
    assert.equal(incompleteCost.status, 200);
    assert.equal(incompleteCost.body.isComplete, false);
    assert.equal(incompleteCost.body.verificationStatus, 'INPUT_INCOMPLETE');
    assert.ok(incompleteCost.body.missingRates.length > 0);
    assert.equal(incompleteCost.body.totals.totalBatchCost, null);

    // Seed verified regional pricing rates via owner/admin and verify complete batch cost calculation
    const ratesToSeed = [
      { countryCode: 'US', rateCategory: 'material', itemKey: 'MAT-4140', itemLabel: 'AISI 4140 Bar', currency: 'USD', unit: 'kg', amount: 6.5, verificationStatus: 'verified' },
      { countryCode: 'US', rateCategory: 'machine_turning', itemKey: 'MCH-TURN', itemLabel: 'CNC Lathe Rate', currency: 'USD', unit: 'hour', amount: 85, verificationStatus: 'verified' },
      { countryCode: 'US', rateCategory: 'labor_operator', itemKey: 'LAB-OP', itemLabel: 'CNC Operator', currency: 'USD', unit: 'hour', amount: 32, verificationStatus: 'verified' },
    ];
    for (const r of ratesToSeed) {
      const seedRes = await api('POST', '/api/resources/pricing/rates', ownerToken, r);
      assert.equal(seedRes.status, 201);
    }

    const completeCost = await api('POST', '/api/resources/cost/estimate', ownerToken, {
      projectId,
      materialId: 'aisi-4140',
      countryCode: 'US',
      quantity: 100,
      partMassKg: 4.0,
      stockMassKg: 5.0,
      cycleTimeMinPerPart: 12,
      setupTimeMin: 60,
    });
    assert.equal(completeCost.status, 200);
    assert.equal(completeCost.body.isComplete, true);
    assert.equal(completeCost.body.verificationStatus, 'EXECUTION_SUCCESS');
    assert.ok(completeCost.body.fixedCosts.setupCost > 0);
    assert.ok(completeCost.body.variableCostsPerUnit.rawMaterialCost > 0);
    assert.ok(completeCost.body.totals.totalBatchCost > 0);

    // Record engineering dependency node and propagate material change impact
    engineeringDependencyService.recordCalculationNode({
      projectId,
      domain: 'shaft_mechanics',
      materialId: 'aisi-4140',
      status: 'CURRENT',
    });
    const impact = engineeringDependencyService.propagateChangeImpact({
      projectId,
      changeType: 'material',
      reason: 'Switched to 42CrMo4',
    });
    assert.ok(impact.invalidatedDomains.includes('shaft_mechanics'));
    assert.ok(impact.invalidatedDomains.includes('cost_estimate'));
    const chain = engineeringDependencyService.getEngineeringChainStatus(projectId);
    assert.ok(chain.staleDomains.includes('shaft_mechanics'));

    // Industrial company workspace onboarding & isolation
    const onboardRes = await api('POST', '/api/resources/onboarding', ownerToken, {
      workspaceId: 'ws-default',
      companyName: 'Precision Shaft Works Ltd',
      factoryLocation: 'Stuttgart, DE',
      countryCode: 'DE',
      currencyCode: 'EUR',
      calibrationStandard: 'ISO 9001:2015 / VDI 3441',
      inspectionEquipment: ['Zeiss Contura CMM', 'Mitutoyo SurfTest'],
      supportedProcesses: ['2_axis_turning', '3_axis_milling'],
      isProductionWorkspace: true,
    });
    assert.equal(onboardRes.status, 201);
    assert.equal(onboardRes.body.profile.companyName, 'Precision Shaft Works Ltd');

    const isoRes = await api('GET', '/api/resources/onboarding/ws-other-company', ownerToken);
    assert.equal(isoRes.status, 403);

    // Copilot NL Prompt 15 queries execute real decision & cost tools
    const chatPrompts = [
      'Find a suitable material for this shaft and compare three alternatives.',
      'Which CNC machine in our database can manufacture this component?',
      'Select a suitable cutting tool and calculate starting cutting parameters.',
      'Compare two manufacturing routes for this part.',
      'Estimate the cost for a batch of 100 components.',
      'Show which resource data is missing before we finalize the manufacturing plan.',
    ];
    for (const content of chatPrompts) {
      const chatRes = await api('POST', '/api/chat', ownerToken, {
        projectId,
        provider: 'offline',
        messages: [{ role: 'user', content }],
      });
      assert.equal(chatRes.status, 200);
      assert.ok(Array.isArray(chatRes.body.toolsUsed) && chatRes.body.toolsUsed.length >= 1, `Expected tool execution for: ${content}`);
    }
  });
});
