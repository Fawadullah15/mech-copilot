import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { cadIngestionService } from '../services/cadIngestionService.js';
import { loginWithPassword, registerUser } from '../services/authService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { parseGcodeProgram } from '../services/cam/gcodeParser.js';
import { buildToolpathGeometry } from '../services/cam/toolpathGeometryEngine.js';
import { executeEngineeringTool } from '../tools/engineeringTools.ts';

describe('Prompt 6: CAM Toolpath Intelligence & CNC G-code Inspection Engine', () => {
  let server: Server;
  const PORT = 3026;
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

  async function setupProjectAndTeam() {
    const owner = ensureTestOwnerSession('cam-owner@daudsons.com', 'OwnerPass!2026', 'Ayesha Owner');
    const engReg = registerUser({
      name: 'Bilal CAM Eng',
      email: 'cam-eng@daudsons.com',
      password: 'EngPass!2026',
      role: 'engineer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const engineer = loginWithPassword(engReg.user.email, 'EngPass!2026');

    const viewerReg = registerUser({
      name: 'Zain Viewer',
      email: 'cam-viewer@daudsons.com',
      password: 'ViewerPass!2026',
      role: 'viewer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const viewer = loginWithPassword(viewerReg.user.email, 'ViewerPass!2026');

    const outsiderReg = registerUser({
      name: 'Outsider Eng',
      email: 'outsider-cam@other.com',
      password: 'OtherPass!2026',
      role: 'engineer',
      createOwnWorkspace: true,
    });
    const outsider = loginWithPassword(outsiderReg.user.email, 'OtherPass!2026');

    const projRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-cam-test',
        name: 'CAM Toolpath Suite',
        description: 'Prompt 6 G-code inspection validation project',
        type: 'Assembly',
        status: 'Active',
        progress: 30,
        lastModified: '2026-11-29T12:00:00Z',
        created: '2026-11-29T12:00:00Z',
        parameters: { diameter: 40, length: 160, torque: 450, force: 5000, rpm: 1450 },
        tags: ['cam'],
      }),
    });
    assert.equal(projRes.status, 201);
    return { owner, engineer, viewer, outsider, projectId: 'proj-cam-test' };
  }

  async function uploadGcode(projectId: string, token: string, filename: string, content: string) {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'x-file-name': filename,
      },
      body: content,
    });
    assert.equal(res.status, 201);
    const json = await res.json();
    await cadIngestionService.waitForJob(json.job.id, 15000);
    return json.file;
  }

  it('parses ISO milling + drilling G-code with exact arc lengths, incremental/imperial modes, and modal states', () => {
    const program = [
      'O1001 (POCKET + ARC + PECK DRILL)',
      'G21 G17 G90 G94 G54',
      'T1 M06',
      'G43 H1',
      'S4000 M03 M08',
      'G00 X0 Y0 Z10',
      'G01 Z-2 F400',
      'G01 X20 Y0',
      'G03 X0 Y20 I-20 J0', // Quarter circle R=20 -> exact arc length = pi*20/2 = 31.4159 mm
      'G02 X20 Y0 R20',     // Quarter circle CW R=20 -> exact arc length = 31.4159 mm
      'G91 G01 X10 Y0',     // Incremental move to (30, 0)
      'G90 G00 Z15',
      'T2 M06',
      'S2500 M03',
      'G83 X50 Y50 Z-12 R2 Q3 F180',
      'G80',
      'G04 P500',
      'G28 Z0',
      'M30',
    ].join('\n');

    const parsed = parseGcodeProgram(program);
    assert.equal(parsed.units, 'mm');
    assert.equal(parsed.unitsAssumed, false);
    assert.equal(parsed.hasProgramEnd, true);
    assert.deepEqual(parsed.toolsDetected, ['T1', 'T2']);
    assert.deepEqual(parsed.wcsUsed, ['G54']);

    const geom = buildToolpathGeometry(parsed);
    const expectedTwoQuarterArcs = Math.PI * 20; // 2 * (pi*20/2) = 62.83185 mm
    assert.ok(
      Math.abs(geom.arcDistanceMm - expectedTwoQuarterArcs) < 0.01,
      `Expected arcDistanceMm ~ ${expectedTwoQuarterArcs}, got ${geom.arcDistanceMm}`
    );
    assert.equal(geom.arcMoveCount, 2);
    assert.equal(geom.toolChangeCount, 2);
    assert.ok(geom.estimatedCycleTimeSec > 0);

    // Verify imperial (G20) conversion: 1 inch = 25.4 mm
    const imperial = parseGcodeProgram('G20 G90 G01 X1 Y0 F10\nM30');
    const impGeom = buildToolpathGeometry(imperial);
    assert.equal(impGeom.sourceUnits, 'in');
    assert.ok(Math.abs(impGeom.cuttingDistanceMm - 25.4) < 0.001);
  });

  it('detects unsupported commands, invalid arcs, missing spindle/feed, and machine/physics violations', async () => {
    const { engineer, projectId } = await setupProjectAndTeam();

    // Bad G-code: missing G20/G21, unsupported G999, invalid arc (R=2 for chord=20), cutting without spindle
    const badNc = [
      'G90 G01 X10 Y0 F200', // no spindle M03/S
      'G02 X30 Y0 R2',       // invalid arc: chord 20 > 2*R=4
      'G999 X40',            // unsupported G-code
    ].join('\n');

    const badFile = await uploadGcode(projectId, engineer.token, 'bad_program.nc', badNc);

    const parsedRes = await fetch(`${BASE_URL}/api/files/${badFile.id}/gcode/parsed`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    assert.equal(parsedRes.status, 200);
    const parsedJson = await parsedRes.json();
    assert.ok(parsedJson.parseResult.unsupportedInstructions.length >= 1);

    // Fetch seeded VMC & Material from Phase 2 DB
    const machRes = await fetch(`${BASE_URL}/api/resources/machines`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    const { machines } = await machRes.json();
    const vmc = machines.find((m: any) => /VMC|3_AXIS/i.test(m.machineCategory)) || machines[0];

    const matsRes = await fetch(`${BASE_URL}/api/resources/materials`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    const { materials } = await matsRes.json();
    const steel = materials.find((m: any) => /steel|1045|4140|6061/i.test(m.name)) || materials[0];

    const camRes = await fetch(`${BASE_URL}/api/files/${badFile.id}/cam-inspect`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ machineId: vmc.id, materialId: steel.id }),
    });
    assert.equal(camRes.status, 201);
    const { inspection } = await camRes.json();
    assert.ok(['Requires correction', 'Machine incompatible'].includes(inspection.overallStatus));
    assert.ok(inspection.findings.some((f: any) => f.title.includes('INVALID ARC')));
    assert.ok(inspection.findings.some((f: any) => f.category === 'spindle' && f.severity === 'FAIL'));

    // Travel & RPM violation test on a real machine
    const overLimitNc = [
      'G21 G90 G17 G54',
      'T1 M06',
      `S${vmc.spindleSpeedMaxRpm + 5000} M03`,
      `G01 X${(vmc.xTravelMm || 1000) + 500} Y10 Z-2 F${(vmc.maxFeedRateMmMin || 10000) + 5000}`,
      'M30',
    ].join('\n');
    const overFile = await uploadGcode(projectId, engineer.token, 'over_limit.nc', overLimitNc);
    const overRes = await fetch(`${BASE_URL}/api/files/${overFile.id}/cam-inspect`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        machineId: vmc.id,
        materialId: steel.id,
        toolDiameterMm: 12,
        fluteCount: 4,
        axialDepthMm: 3,
      }),
    });
    assert.equal(overRes.status, 201);
    const { inspection: overInsp } = await overRes.json();
    assert.equal(overInsp.overallStatus, 'Machine incompatible');
    assert.equal(overInsp.machineCompatibility.travelStatus, 'FAIL');
    assert.equal(overInsp.machineCompatibility.spindleStatus, 'FAIL');
  });

  it('runs voxel stock simulation, rapid-stock collision check, Copilot tools, Markdown export, and strict RBAC', async () => {
    const { engineer, viewer, outsider, projectId } = await setupProjectAndTeam();

    const millNc = [
      'O2026 (3-AXIS MILLING WITH RAPID COLLISION)',
      'G21 G17 G90 G94 G54',
      'T1 M06',
      'S3500 M03 M08',
      'G00 X10 Y10 Z25',
      'G01 Z15 F500',
      'G01 X70 Y10 F600',
      'G01 X70 Y50',
      'G00 X20 Y20 Z12', // Rapid traversal inside uncut stock [0..100, 0..80, 0..20]!
      'G00 Z25',
      'M05 M09',
      'M30',
    ].join('\n');

    const ncFile = await uploadGcode(projectId, engineer.token, 'mill_part.nc', millNc);

    const machRes = await fetch(`${BASE_URL}/api/resources/machines`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    const { machines } = await machRes.json();
    const vmc = machines.find((m: any) => /VMC|3_AXIS/i.test(m.machineCategory)) || machines[0];

    const matsRes = await fetch(`${BASE_URL}/api/resources/materials`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    const { materials } = await matsRes.json();
    // Cutting-physics assertions require a sourced machining profile (kc1.1);
    // pick a catalog material that carries one.
    const mat = materials.find((m: any) => m.id === 'aisi-1045') || materials.find((m: any) => (m.machiningProfiles || []).some((p: any) => p.specificCuttingForceKc11Nmm2)) || materials[0];

    const camRes = await fetch(`${BASE_URL}/api/files/${ncFile.id}/cam-inspect`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        machineId: vmc.id,
        materialId: mat.id,
        toolDiameterMm: 10,
        fluteCount: 4,
        axialDepthMm: 5,
        stockBoxMm: { min: [0, 0, 0], max: [100, 80, 20] },
      }),
    });
    assert.equal(camRes.status, 201);
    const { inspection } = await camRes.json();
    assert.equal(inspection.stockSimulation.status, 'completed');
    assert.equal(inspection.stockSimulation.method, 'voxel_approximation');
    assert.ok(inspection.stockSimulation.removedVolumeMm3 > 0);
    assert.ok(inspection.stockSimulation.rapidStockInterferenceLines.includes(9));
    assert.ok(inspection.findings.some((f: any) => f.category === 'collision' && f.severity === 'FAIL'));
    assert.ok(inspection.cuttingPhysics.mrrCm3Min > 0);
    assert.ok(inspection.cuttingPhysics.requiredPowerKw > 0);

    // Export Markdown report
    const mdRes = await fetch(`${BASE_URL}/api/files/cam-inspections/${inspection.id}/export?format=md`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.match(mdText, /# CNC Program & CAM Toolpath Inspection Report/);
    assert.match(mdText, /mill_part\.nc/);

    // Copilot tools test
    const listOut = JSON.parse(executeEngineeringTool('list_project_gcode_files', JSON.stringify({ projectId }), { projectId }));
    assert.equal(listOut.success, true);
    assert.ok(listOut.gcodeFiles.some((f: any) => f.id === ncFile.id));

    const copilotOut = JSON.parse(
      executeEngineeringTool(
        'inspect_gcode_program',
        JSON.stringify({ fileId: ncFile.id, machineId: null }),
        { projectId, userId: engineer.user.id }
      )
    );
    assert.equal(copilotOut.success, true);
    assert.ok(copilotOut.missingContextPrompt);

    // RBAC checks
    const unauth = await fetch(`${BASE_URL}/api/files/${ncFile.id}/cam-inspections`);
    assert.equal(unauth.status, 401);

    const viewerMut = await fetch(`${BASE_URL}/api/files/${ncFile.id}/cam-inspect`, {
      method: 'POST',
      headers: authHeaders(viewer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.equal(viewerMut.status, 403);

    const outsiderRead = await fetch(`${BASE_URL}/api/files/${ncFile.id}/gcode/parsed`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outsiderRead.status, 403);
  });
});
