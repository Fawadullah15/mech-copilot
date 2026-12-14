import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import app from '../app.ts';
import { db, resetDatabase } from '../db/client.js';
import { createProject } from '../services/projectService.js';
import { analysisService } from '../services/analysisService.js';
import { reportService } from '../services/reportService.ts';
import { pdfService } from '../services/pdfService.ts';
import { fileStorageService } from '../services/fileStorageService.js';
import { resolveDataRoot } from '../config/storageConfig.ts';
import { authHeaders, ensureTestOwnerSession, httpAuthSession, sessionTokenFromResponse } from './testAuthHelper.ts';

describe('Task 8: PDF WinAnsi Encoding, Report DB Persistence & Authorized Storage Downloads', () => {
  let server: Server;
  const PORT = 3017;
  const BASE_URL = `http://localhost:${PORT}`;

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(() => {
    server.close();
  });

  beforeEach(() => {
    resetDatabase();
  });

  it('sanitizes Unicode engineering symbols cleanly for WinAnsi PDF encoding and isolates test artifacts to temp dir', () => {
    const owner = ensureTestOwnerSession();
    const baselineProj = createProject({
      name: 'Baseline PDF Sanitization Project',
      description: 'PDF WinAnsi test',
      parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, safetyFactor: 2.0, materialId: 'aisi-4140' },
      workspaceId: 'ws-default',
      ownerUserId: owner.user.id,
    });
    const run = analysisService.executeAndSaveAnalysis({
      projectId: baselineProj.id,
      parameters: baselineProj.parameters,
      requestedBy: owner.user.id,
    });
    const projRes = reportService.compileProjectReport(baselineProj.id, { analysisRunId: run.id });
    projRes.projectName = 'Main Shaft ⌀45×320 — σ_vM ≤ 250 MPa · 60°';
    projRes.material.name = 'AISI 4140 — μ-alloy ≥ 655 MPa';

    const { buffer, hash } = pdfService.generateReportPdfBuffer(projRes);
    const latinText = buffer.toString('latin1');
    assert.ok(latinText.startsWith('%PDF-1.4'));
    assert.strictEqual(hash.length, 64);
    assert.ok(latinText.includes('Dia. 45x320'));
    assert.ok(latinText.includes('sigma_vM <= 250 MPa'));
    assert.ok(latinText.includes('60 deg'));

    // Direct savePdf must write under os.tmpdir() in test mode, NEVER ./artifacts/reports
    const savedDisk = pdfService.generateAndSavePdf(projRes);
    assert.ok(fs.existsSync(savedDisk.filePath));
    assert.ok(savedDisk.filePath.startsWith(resolveDataRoot()));
    assert.ok(!savedDisk.filePath.includes(`${path.sep}artifacts${path.sep}reports`));
    assert.ok(owner.user.id);
  });

  it('persists reports and files to SQLite + fileStorageService with checksum verification and enforces auth/permissions on download', async () => {
    const owner = ensureTestOwnerSession();
    const nowIso = new Date().toISOString();

    await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-rpt-1',
        name: 'Turbine Pump Shaft Assembly',
        description: 'Report persistence verification',
        type: 'Shaft Design',
        status: 'Active',
        progress: 80,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 52, length: 360, torque: 600, force: 3200, rpm: 1450, safetyFactor: 2.0, materialId: 'aisi-4140' },
        tags: ['report-test'],
      }),
    });

    // Register outsider user B
    const regB = await httpAuthSession(await fetch(`${BASE_URL}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Other Firm Eng',
          email: 'outsider-rpt@example.com',
          password: 'OutsiderPassword!1',
        }),
      }));

    // Execute analysis run first, then generate persisted report via POST /api/projects/:id/reports
    const anlRes = await fetch(`${BASE_URL}/api/projects/proj-rpt-1/analyses`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(anlRes.status, 201);
    const createdAnalysis = await anlRes.json();

    const genRes = await fetch(`${BASE_URL}/api/projects/proj-rpt-1/reports`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId: createdAnalysis.id }),
    });
    assert.strictEqual(genRes.status, 201);
    const createdReport = await genRes.json();
    assert.ok(createdReport.id.startsWith('rpt-'));
    assert.ok(createdReport.fileId);
    assert.ok(createdReport.jsonFileId);
    assert.ok(createdReport.checksum);

    // Check database reports & files tables
    const rptRow = db.prepare('SELECT * FROM reports WHERE id = ?;').get(createdReport.id) as any;
    assert.ok(rptRow);
    assert.strictEqual(rptRow.project_id, 'proj-rpt-1');
    assert.strictEqual(rptRow.checksum, createdReport.checksum);

    const pdfFileRec = fileStorageService.getFileById(createdReport.fileId, true)!;
    assert.strictEqual(pdfFileRec.integrityStatus, 'ok');
    assert.ok(pdfFileRec.storagePath.startsWith(resolveDataRoot()));

    // Verify repo ./artifacts/reports was NOT touched by test run
    const repoArtifactsReports = path.resolve(process.cwd(), 'artifacts', 'reports');
    if (fs.existsSync(repoArtifactsReports)) {
      const matching = fs.readdirSync(repoArtifactsReports).filter((f) => f.includes('proj-rpt-1'));
      assert.strictEqual(matching.length, 0);
    }

    // List project reports & user reports
    const listProj = await (await fetch(`${BASE_URL}/api/projects/proj-rpt-1/reports`, { headers: authHeaders(owner.token) })).json();
    assert.strictEqual(listProj.count, 1);
    const listAll = await (await fetch(`${BASE_URL}/api/reports`, { headers: authHeaders(owner.token) })).json();
    assert.strictEqual(listAll.count, 1);

    // Unauthenticated & cross-user downloads must be blocked
    assert.strictEqual((await fetch(`${BASE_URL}/api/reports/${createdReport.id}/download`)).status, 401);
    assert.strictEqual(
      (await fetch(`${BASE_URL}/api/reports/${createdReport.id}/download`, { headers: authHeaders(regB.token) })).status,
      403
    );
    assert.strictEqual(
      (await fetch(`${BASE_URL}/api/projects/proj-rpt-1/reports/${createdReport.id}/download`, { headers: authHeaders(regB.token) })).status,
      403
    );

    // Authorized downloads return valid PDF binary and matching checksum header
    const dl1 = await fetch(`${BASE_URL}/api/projects/proj-rpt-1/reports/${createdReport.id}/download`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(dl1.status, 200);
    assert.strictEqual(dl1.headers.get('content-type'), 'application/pdf');
    assert.strictEqual(dl1.headers.get('x-content-checksum'), createdReport.checksum);
    const bytes1 = Buffer.from(await dl1.arrayBuffer());
    assert.ok(bytes1.subarray(0, 8).toString('latin1').startsWith('%PDF-1.4'));

    const dl2 = await fetch(`${BASE_URL}/api/reports/${createdReport.id}/download`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(dl2.status, 200);

    const fileDl = await fetch(`${BASE_URL}/api/projects/proj-rpt-1/files/${createdReport.jsonFileId}/download`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(fileDl.status, 200);
    const jsonPayload = await fileDl.json();
    assert.strictEqual(jsonPayload.projectId, 'proj-rpt-1');
  });
});
