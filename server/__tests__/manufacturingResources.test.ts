import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import app from '../app.ts';
import { db, resetDatabase } from '../db/client.js';
import {
  ensureMigrationTable,
  getCurrentSchemaVersion,
  migrations,
  runMigrations,
} from '../db/migrations.js';
import { loginWithPassword, registerUser } from '../services/authService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Phase 2: Manufacturing Intelligence Database & Resource APIs', () => {
  let server: Server;
  const PORT = 3022;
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

  function provisionTeam() {
    const owner = ensureTestOwnerSession('owner-res@daudsons.com', 'OwnerPass!2026', 'Ayesha Owner');
    const engineerReg = registerUser({
      name: 'Bilal Engineer',
      email: 'bilal@daudsons.com',
      password: 'EngineerPass!2026',
      role: 'engineer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const engineer = loginWithPassword(engineerReg.user.email, 'EngineerPass!2026');

    const adminReg = registerUser({
      name: 'Sana Admin',
      email: 'sana@daudsons.com',
      password: 'AdminPass!2026',
      role: 'administrator',
      workspaceId: owner.user.workspaceIds[0],
    });
    const admin = loginWithPassword(adminReg.user.email, 'AdminPass!2026');

    const viewerReg = registerUser({
      name: 'Zain Viewer',
      email: 'zain@daudsons.com',
      password: 'ViewerPass!2026',
      role: 'viewer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const viewer = loginWithPassword(viewerReg.user.email, 'ViewerPass!2026');

    const outsiderReg = registerUser({
      name: 'External Plant Engineer',
      email: 'external@otherplant.com',
      password: 'OtherPass!2026',
      role: 'engineer',
      createOwnWorkspace: true,
    });
    const outsider = loginWithPassword(outsiderReg.user.email, 'OtherPass!2026');

    return { owner, engineer, admin, viewer, outsider };
  }

  // ── 1. Migration 008 Schema, Upgrade & Constraint Integrity ────────────────

  it('applies Migration 008 cleanly on v5 database while preserving prior rows and enforcing DB CHECK constraints', () => {
    const mem = new DatabaseSync(':memory:');
    mem.exec('PRAGMA foreign_keys = ON;');
    ensureMigrationTable(mem);
    for (const m of migrations.filter((x) => x.version <= 5)) {
      m.up(mem);
      mem.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?);').run(
        m.version,
        m.name,
        '2026-11-01T00:00:00Z'
      );
    }
    mem.prepare(
      `INSERT INTO projects (id, name, description, type, status, progress, lastModified, created, parameters, tags)
       VALUES ('p-v5', 'Gearbox Shaft', 'v5 test', 'Shaft', 'Active', 50, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z', '{}', '[]');`
    ).run();

    const res = runMigrations(mem);
    assert.strictEqual(res.currentVersion, migrations[migrations.length - 1].version);
    assert.ok(getCurrentSchemaVersion(mem) >= 8);

    const proj = mem.prepare("SELECT name FROM projects WHERE id = 'p-v5';").get() as any;
    assert.strictEqual(proj.name, 'Gearbox Shaft');

    // Seeded material categories include original 10 + Cast Iron + Engineering Plastic = 12
    const matCount = (mem.prepare('SELECT COUNT(*) AS c FROM materials_catalog;').get() as { c: number }).c;
    assert.ok(matCount >= 12, `Expected >= 12 materials, got ${matCount}`);
    const castIron = mem.prepare("SELECT * FROM materials_catalog WHERE id = 'astm-a48-class30';").get() as any;
    assert.strictEqual(castIron.iso_material_group, 'K');
    const pomc = mem.prepare("SELECT * FROM materials_catalog WHERE id = 'pom-c-acetal';").get() as any;
    assert.strictEqual(pomc.iso_material_group, 'N');

    // Seeded CNC machines + spindle curves + cutting tools + 5 countries
    const machCount = (mem.prepare('SELECT COUNT(*) AS c FROM cnc_machines;').get() as { c: number }).c;
    const curveCount = (mem.prepare('SELECT COUNT(*) AS c FROM machine_spindle_curves;').get() as { c: number }).c;
    const toolCount = (mem.prepare('SELECT COUNT(*) AS c FROM cutting_tools;').get() as { c: number }).c;
    const countryCount = (mem.prepare('SELECT COUNT(*) AS c FROM country_pricing_profiles;').get() as { c: number }).c;
    assert.ok(machCount >= 4);
    assert.ok(curveCount >= 16);
    assert.ok(toolCount >= 9);
    assert.strictEqual(countryCount, 5);

    // Seeded pricing rates intentionally start unconfigured (amount IS NULL)
    const nonNullSeedPrices = (
      mem.prepare("SELECT COUNT(*) AS c FROM pricing_rates WHERE amount IS NOT NULL;").get() as { c: number }
    ).c;
    assert.strictEqual(nonNullSeedPrices, 0, 'Seeded pricing must not invent market prices');

    // CHECK constraint rejects mixed feed_per_rev_mm & feed_per_tooth_mm
    assert.throws(() => {
      mem
        .prepare(
          `INSERT INTO cutting_parameter_recommendations (
            id, material_id, tool_id, operation_id, machining_condition,
            cutting_speed_m_min, feed_per_rev_mm, feed_per_tooth_mm, depth_of_cut_mm,
            created_at, updated_at
          ) VALUES ('bad-cpr', 'aisi-4140', 'tool-cnmg-120408-pm', 'op-od-turning', 'roughing', 180, 0.25, 0.08, 2.0, '2026-11-29T00:00:00Z', '2026-11-29T00:00:00Z');`
        )
        .run();
    });
  });

  // ── 2. Materials API: Search, ISO Filters, Nullable Integrity & Archival ───

  it('handles material ISO filtering, preserves missing nullable fields without guessing, records revisions, and protects system materials', async () => {
    const { engineer } = provisionTeam();

    // Filter by ISO group K -> returns Gray Cast Iron
    const kRes = await fetch(`${BASE_URL}/api/resources/materials?isoGroup=K`, {
      headers: authHeaders(engineer.token),
    });
    assert.strictEqual(kRes.status, 200);
    const kData = await kRes.json();
    assert.ok(kData.materials.some((m: any) => m.id === 'astm-a48-class30'));

    // Create custom material omitting optional thermal & hardness properties -> must persist NULL (not fabricated defaults)
    const createRes = await fetch(`${BASE_URL}/api/resources/materials`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'Custom Nitriding Steel 34CrAlNi7',
        category: 'Alloy Steel',
        standardDesignation: 'EN 10085 / 1.8550',
        isoMaterialGroup: 'P',
        yieldStrength: 685,
        tensileStrength: 900,
        elasticModulus: 210,
        density: 7850,
        poissonsRatio: null,
        hardnessHB: null,
        thermalConductivityWmK: null,
        machiningProfile: {
          isoGroup: 'P',
          conditionLabel: 'QT + Gas Nitrided',
          specificCuttingForceKc11Nmm2: 2250,
          kcMcExponent: 0.25,
          specificCuttingForceConditions: 'Dry turning pre-nitriding state',
        },
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const createdMat = await createRes.json();
    assert.strictEqual(createdMat.poissonsRatio, null, 'Omitted poissonsRatio must stay null, never guessed');
    assert.strictEqual(createdMat.hardnessHB, null);
    assert.strictEqual(createdMat.thermalConductivityWmK, null);
    assert.strictEqual(createdMat.machiningProfiles[0].specificCuttingForceKc11Nmm2, 2250);

    // Update material + verify revision v2 recorded
    const patchRes = await fetch(`${BASE_URL}/api/resources/materials/${createdMat.id}`, {
      method: 'PATCH',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ hardnessHB: 265, description: 'Verified heat batch #42' }),
    });
    assert.strictEqual(patchRes.status, 200);
    const updatedMat = await patchRes.json();
    assert.strictEqual(updatedMat.hardnessHB, 265);

    const revRes = await fetch(`${BASE_URL}/api/resources/revisions/material/${createdMat.id}`, {
      headers: authHeaders(engineer.token),
    });
    assert.strictEqual(revRes.status, 200);
    const revData = await revRes.json();
    assert.strictEqual(revData.count, 2);
    assert.strictEqual(revData.revisions[0].versionNumber, 2);

    // Archive hides from default list but restore recovers
    const archRes = await fetch(`${BASE_URL}/api/resources/materials/${createdMat.id}/archive`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ archived: true }),
    });
    assert.strictEqual(archRes.status, 200);
    const activeList = await (await fetch(`${BASE_URL}/api/resources/materials`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(activeList.materials.some((m: any) => m.id === createdMat.id), false);

    // System material mutation / archive / delete returns 403
    for (const req of [
      fetch(`${BASE_URL}/api/resources/materials/aisi-4140`, {
        method: 'PATCH',
        headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ yieldStrength: 999 }),
      }),
      fetch(`${BASE_URL}/api/resources/materials/aisi-4140/archive`, {
        method: 'POST',
        headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ archived: true }),
      }),
      fetch(`${BASE_URL}/api/resources/materials/aisi-4140`, {
        method: 'DELETE',
        headers: authHeaders(engineer.token),
      }),
    ]) {
      assert.strictEqual((await req).status, 403);
    }
  });

  // ── 3. CNC Machines & Spindle Curve / Envelope Queries ─────────────────────

  it('retrieves CNC machine spindle curves & envelopes and validates machine creation bounds', async () => {
    const { engineer } = provisionTeam();

    const envRes = await fetch(`${BASE_URL}/api/resources/machines/mach-haas-vf2/envelope`, {
      headers: authHeaders(engineer.token),
    });
    assert.strictEqual(envRes.status, 200);
    const env = await envRes.json();
    assert.strictEqual(env.controlledAxes, 3);
    assert.ok(env.spindleCurve.length >= 4);
    assert.strictEqual(env.axesLimits.length, 3);

    // Reject negative spindle power or inverted speed limits with 400
    const badMachRes = await fetch(`${BASE_URL}/api/resources/machines`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        manufacturer: 'Invalid',
        model: 'X-Bad',
        machineCategory: '3_AXIS_VMC',
        controlledAxes: 3,
        spindleSpeedMinRpm: 5000,
        spindleSpeedMaxRpm: 1000,
        maxSpindlePowerKw: 15,
        maxSpindleTorqueNm: 90,
      }),
    });
    assert.strictEqual(badMachRes.status, 400);
  });

  // ── 4. Cutting Tools, Compatibility & Unit-Consistent Cutting Parameters ───

  it('enforces feed_unit separation between turning (mm/rev) and milling (mm/tooth) and resolves tool compatibility', async () => {
    const { engineer } = provisionTeam();

    const compatRes = await fetch(`${BASE_URL}/api/resources/tools/compatible?materialId=aisi-4140`, {
      headers: authHeaders(engineer.token),
    });
    assert.strictEqual(compatRes.status, 200);
    const compatData = await compatRes.json();
    assert.ok(compatData.compatibleTools.length >= 2);
    assert.strictEqual(compatData.isoMaterialGroup, 'P');

    // Reject milling tool with wrong feedUnit
    const badToolRes = await fetch(`${BASE_URL}/api/resources/tools`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        manufacturer: 'Sandvik',
        model: 'Bad-Mill',
        toolFamily: 'milling',
        toolType: 'flat_end_mill',
        cuttingMaterial: 'Carbide',
        diameterMm: 10,
        feedUnit: 'mm/rev',
      }),
    });
    assert.strictEqual(badToolRes.status, 400);

    // Reject turning operation receiving feedPerToothMm
    const badParamRes = await fetch(`${BASE_URL}/api/resources/cutting-parameters`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        materialId: 'aisi-4140',
        toolId: 'tool-cnmg-120408-pm',
        operationId: 'op-od-turning',
        machiningCondition: 'roughing',
        cuttingSpeedMMin: 190,
        feedPerToothMm: 0.08,
        depthOfCutMm: 2.0,
      }),
    });
    assert.strictEqual(badParamRes.status, 400);
    const badParamBody = await badParamRes.json();
    assert.match(badParamBody.error, /mm\/rev/i);

    // Invalid material FK yields 400 rather than 500
    const badFkRes = await fetch(`${BASE_URL}/api/resources/cutting-parameters`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        materialId: 'nonexistent-material',
        toolId: 'tool-cnmg-120408-pm',
        operationId: 'op-od-turning',
        machiningCondition: 'roughing',
        cuttingSpeedMMin: 190,
        feedPerRevMm: 0.25,
        depthOfCutMm: 2.0,
      }),
    });
    assert.strictEqual(badFkRes.status, 400);

    // Valid milling parameter with feedPerToothMm succeeds
    const okParamRes = await fetch(`${BASE_URL}/api/resources/cutting-parameters`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        materialId: 'al-6061-t6',
        toolId: 'tool-em-flat-12-4fl',
        operationId: 'op-peripheral-milling',
        machiningCondition: 'finishing',
        cuttingSpeedMMin: 420,
        feedPerToothMm: 0.06,
        depthOfCutMm: 1.5,
        widthOfCutMm: 4.0,
      }),
    });
    assert.strictEqual(okParamRes.status, 201);
  });

  // ── 5. RBAC, Regional Pricing History, Bulk Import, FX Safety & Tenant Isolation ──

  it('enforces RBAC on resources vs pricing, preserves rate history, blocks stale FX conversions, and isolates workspaces', async () => {
    const { owner, engineer, admin, viewer, outsider } = provisionTeam();

    // Viewer blocked from technical + pricing writes (403)
    assert.strictEqual(
      (
        await fetch(`${BASE_URL}/api/resources/machines`, {
          method: 'POST',
          headers: authHeaders(viewer.token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            manufacturer: 'Test',
            model: 'V-1',
            machineCategory: '3_AXIS_VMC',
            controlledAxes: 3,
            spindleSpeedMinRpm: 100,
            spindleSpeedMaxRpm: 8000,
            maxSpindlePowerKw: 10,
            maxSpindleTorqueNm: 60,
          }),
        })
      ).status,
      403
    );

    // Engineer blocked from pricing/FX writes (403)
    assert.strictEqual(
      (
        await fetch(`${BASE_URL}/api/resources/pricing/import`, {
          method: 'POST',
          headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            countryCode: 'PK',
            items: [{ rateCategory: 'electricity', itemKey: 'utility-industrial-kwh', amount: 45, unit: 'kWh' }],
          }),
        })
      ).status,
      403
    );

    // Administrator performs bulk import & sequential update preserving history
    const impRes = await fetch(`${BASE_URL}/api/resources/pricing/import`, {
      method: 'POST',
      headers: authHeaders(admin.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        countryCode: 'PK',
        supplier: 'Lahore Steel Market',
        effectiveDate: '2026-11-29',
        sourceType: 'supplier_quotation',
        changeReason: 'Initial Q4 verified shop rates',
        items: [
          { rateCategory: 'material', itemKey: 'mat-aisi-4140', itemLabel: 'AISI 4140 Alloy Steel Bar Stock', amount: 640, unit: 'kg' },
          { rateCategory: 'electricity', itemKey: 'utility-industrial-kwh', itemLabel: 'Industrial Grid Electricity', amount: 48, unit: 'kWh' },
        ],
      }),
    });
    assert.strictEqual(impRes.status, 200);
    const impData = await impRes.json();
    assert.strictEqual(impData.importedCount, 2);
    const steelRateId = impData.rates[0].id;

    // Second update logs previous -> new amount cleanly in pricing_rate_history
    const updRateRes = await fetch(`${BASE_URL}/api/resources/pricing/rates/${steelRateId}`, {
      method: 'PUT',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        countryCode: 'PK',
        rateCategory: 'material',
        itemKey: 'mat-aisi-4140',
        itemLabel: 'AISI 4140 Alloy Steel Bar Stock',
        amount: 695,
        unit: 'kg',
        supplier: 'Lahore Steel Market',
        changeReason: 'Updated November billet surcharge',
      }),
    });
    assert.strictEqual(updRateRes.status, 200);

    const histRes = await fetch(`${BASE_URL}/api/resources/pricing/rates/${steelRateId}/history`, {
      headers: authHeaders(engineer.token),
    });
    assert.strictEqual(histRes.status, 200);
    const histData = await histRes.json();
    assert.ok(histData.count >= 2);
    assert.strictEqual(histData.history[0].previousAmount, 640);
    assert.strictEqual(histData.history[0].newAmount, 695);

    // FX conversion blocks unconfigured, stale, and allows verified rates
    const unconfFx = await (
      await fetch(`${BASE_URL}/api/resources/exchange-rates/convert?amount=100&fromCurrency=USD&toCurrency=PKR`, {
        headers: authHeaders(engineer.token),
      })
    ).json();
    assert.strictEqual(unconfFx.converted, false);
    assert.strictEqual(unconfFx.verificationStatus, 'unconfigured');

    // Add stale FX -> still refused for verified conversion
    await fetch(`${BASE_URL}/api/resources/exchange-rates`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        fromCurrency: 'USD',
        toCurrency: 'PKR',
        rate: 278.5,
        effectiveDate: '2026-01-01',
        verificationStatus: 'stale',
      }),
    });
    const staleFx = await (
      await fetch(`${BASE_URL}/api/resources/exchange-rates/convert?amount=100&fromCurrency=USD&toCurrency=PKR`, {
        headers: authHeaders(engineer.token),
      })
    ).json();
    assert.strictEqual(staleFx.converted, false);
    assert.strictEqual(staleFx.verificationStatus, 'stale');

    // Add current verified FX -> succeeds cleanly
    await fetch(`${BASE_URL}/api/resources/exchange-rates`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        fromCurrency: 'USD',
        toCurrency: 'PKR',
        rate: 279.25,
        effectiveDate: '2026-11-29',
        verificationStatus: 'verified',
      }),
    });
    const okFx = await (
      await fetch(`${BASE_URL}/api/resources/exchange-rates/convert?amount=100&fromCurrency=USD&toCurrency=PKR`, {
        headers: authHeaders(engineer.token),
      })
    ).json();
    assert.strictEqual(okFx.converted, true);
    assert.strictEqual(okFx.convertedAmount, 27925);

    // Workspace isolation: material created in owner's workspace is hidden / 403 for outsider workspace user
    const wsMatRes = await fetch(`${BASE_URL}/api/resources/materials`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'Daudsons Proprietary Rotor Steel',
        category: 'Alloy Steel',
        yieldStrength: 750,
        tensileStrength: 950,
        elasticModulus: 210,
        density: 7850,
      }),
    });
    const wsMat = await wsMatRes.json();

    const outsiderList = await (
      await fetch(`${BASE_URL}/api/resources/materials`, { headers: authHeaders(outsider.token) })
    ).json();
    assert.strictEqual(outsiderList.materials.some((m: any) => m.id === wsMat.id), false);

    const outsiderGet = await fetch(`${BASE_URL}/api/resources/materials/${wsMat.id}`, {
      headers: authHeaders(outsider.token),
    });
    assert.strictEqual(outsiderGet.status, 403);
  });
});
