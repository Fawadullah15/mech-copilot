import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.js';
import { getDb } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.js';
import { EngineeringToolRegistry } from '../services/agenticToolRegistry.js';
import { agenticWorkflowOrchestrator } from '../services/agenticWorkflowOrchestrator.js';

describe('Phase 9: Agentic End-to-End Manufacturing Copilot Tests', () => {
  let server: Server;
  let baseUrl: string;
  let ownerToken: string;
  let ownerId: string;
  let projectId: string;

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

    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: `proj-agent-test-${Date.now()}`,
        name: 'Agentic Copilot Test Project',
        description: 'Autonomous workflow integration testing',
        type: 'Assembly',
        status: 'Active',
        progress: 10,
        lastModified: '2026-11-29T14:00:00Z',
        created: '2026-11-29T14:00:00Z',
        parameters: { diameter: 45, length: 180, torque: 500, force: 6000, rpm: 1500 },
        tags: ['copilot', 'agentic', 'phase9'],
      }),
    });
    assert.equal(projRes.status, 201);
    const projData = await projRes.json();
    projectId = projData.project?.id || projData.id;
  });

  after(async () => {
    const db = getDb();
    try {
      db.prepare('DELETE FROM agentic_workflows WHERE project_id = ?;').run(projectId);
      db.prepare('DELETE FROM projects WHERE id = ?;').run(projectId);
    } catch {
      // ignore
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  describe('1. Engineering Tool Registry Governance & Execution', () => {
    it('lists registered deterministic tools with metadata and governance tiers', () => {
      const tools = EngineeringToolRegistry.listAll();
      assert.ok(tools.length >= 10, `Expected at least 10 tools, got ${tools.length}`);

      const cadTool = EngineeringToolRegistry.get('analyze_cad_geometry');
      assert.ok(cadTool);
      assert.equal(cadTool.category, 'CAD');
      assert.equal(cadTool.governanceTier, 'READ_ONLY');
      assert.equal(cadTool.requiresApproval, false);

      const matTool = EngineeringToolRegistry.get('select_material');
      assert.ok(matTool);
      assert.equal(matTool.category, 'MANUFACTURING');
      assert.equal(matTool.governanceTier, 'REVERSIBLE');

      const handoffTool = EngineeringToolRegistry.get('approve_manufacturing_handoff');
      assert.ok(handoffTool);
      assert.equal(handoffTool.governanceTier, 'HIGH_IMPACT');
      assert.equal(handoffTool.requiresApproval, true);
    });

    it('executes read-only and reversible tools deterministically without LLM hallucinations', async () => {
      const matResult = await EngineeringToolRegistry.executeTool(
        'select_material',
        { preferredMaterial: '4140' },
        { projectId, userId: ownerId }
      );
      assert.equal(matResult.success, true);
      assert.ok(matResult.data?.selectedMaterial);
      assert.ok(matResult.data.selectedMaterial.name.includes('4140'));

      const machineResult = await EngineeringToolRegistry.executeTool(
        'select_cnc_machine',
        { processType: '3_axis_milling' },
        { projectId, userId: ownerId }
      );
      assert.equal(machineResult.success, true);
      assert.ok(machineResult.data?.selectedMachine);
      assert.ok(machineResult.data.machineId);

      const stabilityResult = await EngineeringToolRegistry.executeTool(
        'evaluate_machining_stability',
        {
          toolId: 'tool-em-flat-12-4fl',
          materialId: 'mat-aisi-4140',
          spindleSpeedRpm: 3200,
          axialDepthCutMm: 0.05,
          naturalFrequencyHz: 850,
          modalStiffnessNm: 1.2e7,
          dampingRatio: 0.035,
        },
        { projectId, userId: ownerId }
      );
      assert.equal(stabilityResult.success, true);
      assert.ok(stabilityResult.data);
      assert.equal(stabilityResult.data.status, 'STABLE');
    });
  });

  describe('2. Agentic Workflow Orchestrator Lifecycle', () => {
    it('instantiates and executes CAD to Manufacturing Plan workflow end-to-end', async () => {
      const wf = agenticWorkflowOrchestrator.createWorkflow({
        projectId,
        userId: ownerId,
        workflowType: 'cad_to_manufacturing_plan',
        title: 'End-to-End Shaft Machining Plan',
        inputParameters: {
          preferredMaterial: '4140',
          targetProcess: '3_axis_milling',
          batchQuantity: 25,
        },
      });

      assert.ok(wf.id.startsWith('wf-'));
      assert.equal(wf.status, 'QUEUED');
      assert.equal(wf.totalSteps, 7);
      assert.equal(wf.steps.length, 7);

      const executed = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, ownerId);
      assert.equal(executed.status, 'COMPLETED');
      assert.equal(executed.currentStepIndex, 7);
      assert.ok(executed.completedAt);
      assert.ok(executed.reportMarkdown);

      // Verify report contains essential 22-section elements
      assert.ok(executed.reportMarkdown.includes('# Quantum MechAI Unified Manufacturing Engineering Report'));
      assert.ok(executed.reportMarkdown.includes('## 1. Executive Summary'));
      assert.ok(executed.reportMarkdown.includes('## 17. Batch Economics & Manufacturing Cost Analysis'));
      assert.ok(executed.reportMarkdown.includes('## 20. Data Provenance & Confidence Accounting'));
      assert.ok(executed.reportMarkdown.includes('## 22. Engineering Sign-Off & Release Authorization'));

      // Verify all steps completed with durations
      for (const step of executed.steps) {
        assert.equal(step.status, 'COMPLETED');
        assert.ok(typeof step.durationMs === 'number');
        assert.ok(step.outputData);
      }
    });

    it('handles cancellation and state transitions cleanly', () => {
      const wf = agenticWorkflowOrchestrator.createWorkflow({
        projectId,
        userId: ownerId,
        workflowType: 'cam_program_inspection',
        title: 'Cancelled Inspection Test',
      });

      assert.equal(wf.status, 'QUEUED');
      const cancelled = agenticWorkflowOrchestrator.cancelWorkflow(wf.id, 'User test cancellation');
      assert.equal(cancelled.status, 'CANCELLED');
    });
  });

  describe('3. Agentic Workflow REST Endpoints', () => {
    it('GET /api/agent/tools requires authentication', async () => {
      const unauth = await fetch(`${baseUrl}/api/agent/tools`);
      assert.equal(unauth.status, 401);

      const authRes = await fetch(`${baseUrl}/api/agent/tools`, {
        headers: authHeaders(ownerToken),
      });
      assert.equal(authRes.status, 200);
      const data = await authRes.json();
      assert.equal(data.success, true);
      assert.ok(Array.isArray(data.tools));
      assert.ok(data.tools.length >= 10);
    });

    it('POST /api/agent/workflows creates a new workflow via API', async () => {
      const res = await fetch(`${baseUrl}/api/agent/workflows`, {
        method: 'POST',
        headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          workflowType: 'complete_manufacturing_simulation',
          title: 'Simulation Workflow API Test',
          inputParameters: {
            stockDimensions: { lengthX: 180, widthY: 120, heightZ: 40 },
          },
        }),
      });

      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(data.workflow.status, 'QUEUED');
      assert.equal(data.workflow.totalSteps, 3);

      // Execute via POST /execute
      const execRes = await fetch(`${baseUrl}/api/agent/workflows/${data.workflow.id}/execute`, {
        method: 'POST',
        headers: authHeaders(ownerToken),
      });
      assert.equal(execRes.status, 200);
      const execData = await execRes.json();
      assert.equal(execData.success, true);
      assert.equal(execData.workflow.status, 'COMPLETED');

      // Check report endpoint
      const reportRes = await fetch(`${baseUrl}/api/agent/workflows/${data.workflow.id}/report`, {
        headers: authHeaders(ownerToken),
      });
      assert.equal(reportRes.status, 200);
      const reportData = await reportRes.json();
      assert.ok(reportData.reportMarkdown.includes('## 11. High-Fidelity Kinematic CNC Simulation'));
    });
  });
});
