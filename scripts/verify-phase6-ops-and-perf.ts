import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-copilot-p6-ops-'));
const PRIMARY_DB = path.join(TMP_DIR, 'primary.db');
const BACKUP_DB = path.join(TMP_DIR, 'backup.db');
process.env.TEST_DATABASE_URL = PRIMARY_DB;
process.env.TEST_DATA_DIR = TMP_DIR;
process.env.NODE_ENV = 'test';

const { getDb } = await import('../server/db/client.js');
const { runMigrations } = await import('../server/db/migrations.js');
const { analysisService } = await import('../server/services/analysisService.js');
const { createProject } = await import('../server/services/projectService.js');
const { resourceService } = await import('../server/services/resourceService.js');
const { reportService } = await import('../server/services/reportService.js');
const { runSolidShaftStaticAnalysis } = await import('../src/engineering/shaftStatic/engine.js');

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

try {
  const db = getDb();
  const mig = runMigrations(db, PRIMARY_DB);

  // Seed a project via projectService
  const now = new Date().toISOString();
  createProject({
    id: 'proj-p6-ops',
    name: 'P6 Ops Baseline',
    description: 'Disposable ops test',
    type: 'shaft',
    status: 'active',
    progress: 0,
    lastModified: now,
    created: now,
    parameters: {},
    tags: ['p6-ops'],
    workspaceId: 'ws-default',
    ownerId: 'user-default-owner',
  } as any);

  // 1. Solver pure computation baseline (100 iterations)
  const solverTimes: number[] = [];
  for (let i = 0; i < 100; i++) {
    const t0 = performance.now();
    const res = runSolidShaftStaticAnalysis({
      mode: 'size_and_verify',
      geometryType: 'solid_circular',
      loadingType: 'static',
      torque: { value: 500 + i, unit: 'Nm' },
      bendingMoment: { value: 300, unit: 'Nm' },
      diameter: { value: 40, unit: 'mm' },
      rotationalSpeed: { value: 1450, unit: 'RPM' },
      requiredSafetyFactor: 2.0,
      material: {
        name: 'Ref',
        yieldStrength: 250,
        yieldStrengthUnit: 'MPa',
        provenance: 'USER_PROVIDED',
        propertyBasis: 'minimum_specified',
        dataQualityStatus: 'verified',
        sourceDocument: 'Perf',
      },
    });
    solverTimes.push(performance.now() - t0);
    assert.strictEqual(res.status, 'PASSED');
  }
  solverTimes.sort((a, b) => a - b);

  // 2. Material search baseline (25 iterations)
  const matTimes: number[] = [];
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now();
    const mats = resourceService.getAllMaterials({ search: '4140', workspaceIds: ['ws-default'] });
    matTimes.push(performance.now() - t0);
    assert.ok(mats.length >= 1);
  }
  matTimes.sort((a, b) => a - b);

  // 3. DB-persisted shaft analysis baseline (10 iterations)
  const dbRunTimes: number[] = [];
  let lastRunId = '';
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    const saved = analysisService.executeAndSaveAnalysis({
      projectId: 'proj-p6-ops',
      analysisType: 'shaft_static_design',
      parameters: {
        mode: 'size_and_verify',
        torque: { value: 500, unit: 'N·m' },
        bendingMoment: { value: 300, unit: 'N·m' },
        diameter: { value: 40, unit: 'mm' },
        rotationalSpeed: { value: 1450, unit: 'RPM' },
        requiredSafetyFactor: 2.0,
        materialId: 'aisi-4140',
      },
      userId: 'user-default-owner',
    });
    dbRunTimes.push(performance.now() - t0);
    lastRunId = saved.id;
  }
  dbRunTimes.sort((a, b) => a - b);

  // 4. Report generation (PDF + JSON) baseline
  const rptT0 = performance.now();
  const rpt = reportService.generateAndSaveReportDocuments('proj-p6-ops', {
    analysisRunId: lastRunId,
    generatedBy: 'user-default-owner',
  });
  const rptMs = performance.now() - rptT0;
  assert.ok(rpt.reportId);

  // 5. SQLite Backup & Restore verification
  const escapedBackup = BACKUP_DB.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedBackup}';`);
  assert.ok(fs.existsSync(BACKUP_DB));
  const backupSizeBytes = fs.statSync(BACKUP_DB).size;

  // Simulate data loss on primary DB
  db.exec(`DELETE FROM analysis_runs WHERE id = '${lastRunId}';`);
  const missing = analysisService.getAnalysisRunById(lastRunId);
  assert.strictEqual(missing, null);

  // Close primary, restore backup over primary, reopen and verify integrity + record
  try { db.close(); } catch {}
  fs.copyFileSync(BACKUP_DB, PRIMARY_DB);
  const restoredDb = new DatabaseSync(PRIMARY_DB);
  const integrity = restoredDb.prepare('PRAGMA integrity_check;').get() as { integrity_check: string };
  assert.strictEqual(integrity.integrity_check, 'ok');
  const restoredRow = restoredDb.prepare('SELECT id, status FROM analysis_runs WHERE id = ?;').get(lastRunId) as any;
  assert.ok(restoredRow && restoredRow.id === lastRunId);
  restoredDb.close();

  console.log(
    JSON.stringify(
      {
        migrationVersion: mig.currentVersion,
        solver100MedianMs: Number(percentile(solverTimes, 0.5).toFixed(3)),
        solver100P95Ms: Number(percentile(solverTimes, 0.95).toFixed(3)),
        materialSearch25MedianMs: Number(percentile(matTimes, 0.5).toFixed(3)),
        dbAnalysis10MedianMs: Number(percentile(dbRunTimes, 0.5).toFixed(3)),
        dbAnalysis10P95Ms: Number(percentile(dbRunTimes, 0.95).toFixed(3)),
        reportPdfJsonMs: Number(rptMs.toFixed(3)),
        backupSizeBytes,
        integrityCheck: integrity.integrity_check,
        restoredRunVerified: true,
      },
      null,
      2
    )
  );
} finally {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
}
