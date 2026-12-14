import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { getDb, resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { resourceService } from '../services/resourceService.js';
import { materialIntelligence } from '../services/materialIntelligence.js';

/**
 * Phase 6 slice F1: Materials Intelligence data model.
 *
 * Verifies sourced seed records with basis/provenance, property revision
 * preservation, validation rules (no invented defaults, estimates never
 * become verified), supplier pricing separation, enriched project
 * snapshots, and outdated marking on material change.
 */
describe('Phase 6: materials intelligence (F1)', () => {
  let server: Server;
  const PORT = 3098;
  const BASE_URL = `http://localhost:${PORT}`;
  let authToken = '';
  let ownerUser: any;
  let projectId = '';

  const actor = () => ({
    userId: ownerUser.id,
    role: 'owner',
    workspaceId: 'ws-default',
    workspaceIds: ['ws-default'],
  });

  before(async () => {
    resetDatabase();
    const session = ensureTestOwnerSession();
    authToken = session.token;
    ownerUser = session.user;
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
    const nowIso = new Date().toISOString();
    const p = await (
      await fetch(`${BASE_URL}/api/projects`, {
        method: 'POST',
        headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          id: 'proj-p6-materials',
          name: 'Phase 6 Materials Project',
          description: 'Materials intelligence verification',
          type: 'shaft',
          status: 'active',
          progress: 0,
          lastModified: nowIso,
          created: nowIso,
          parameters: {},
          tags: ['phase6'],
        }),
      })
    ).json();
    projectId = p.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('seeds sourced properties with basis, provenance and traceable sources', () => {
    const qt = resourceService.getMaterialById('aisi-4140-qt');
    assert.ok(qt, '4140 Q&T record exists');
    assert.equal(qt.yieldStrength, 740);
    assert.equal(qt.verificationStatus, 'verified');
    assert.equal(qt.completeness.yieldPassEligible, true);
    const qtYield = qt.properties.find((p: any) => p.propertyKey === 'yield_strength' && p.isDesignBasis);
    assert.equal(qtYield.basis, 'minimum_specified');
    assert.equal(qtYield.provenanceTier, 'manufacturer');
    assert.equal(qtYield.sizeRange, '10–100 mm');
    assert.ok(qtYield.source.organization.includes('voestalpine'));
    assert.ok(qtYield.source.referenceUrl.includes('Datasheet-4140'));
    // Section-size distinction preserved as a separate property row.
    const qtYieldLarge = qt.properties.find((p: any) => p.propertyKey === 'yield_strength' && p.sizeRange === '101–250 mm');
    assert.equal(qtYieldLarge.designValue, 665);

    const ss304 = resourceService.getMaterialById('ss-304');
    assert.equal(ss304.yieldStrength, 190);
    assert.equal(ss304.completeness.yieldPassEligible, true);

    const m1045 = resourceService.getMaterialById('aisi-1045');
    assert.equal(m1045.yieldStrength, 510);
    assert.equal(m1045.completeness.yieldPassEligible, true);
    const rolled = m1045.properties.find((p: any) => p.propertyKey === 'yield_strength' && p.conditionLabel === 'Rolled');
    assert.equal(rolled.designValue, 300, 'rolled condition kept distinct from cold drawn');
  });

  it('keeps typical and range values ineligible for a verified PASS', () => {
    const al = resourceService.getMaterialById('al-6061-t6');
    assert.equal(al.yieldStrength, 276);
    assert.equal(al.completeness.yieldPassEligible, false);
    assert.ok(al.completeness.shaftBlockers.some((b: string) => b.includes('typical')));

    const m1020 = resourceService.getMaterialById('aisi-1020');
    const y1020 = m1020.properties.find((p: any) => p.propertyKey === 'yield_strength' && p.isDesignBasis);
    assert.equal(y1020.basis, 'range');
    assert.equal(y1020.valueMin, 340);
    assert.equal(y1020.valueMax, 610);
    assert.equal(m1020.completeness.yieldPassEligible, false);

    const m4340 = resourceService.getMaterialById('aisi-4340');
    assert.equal(m4340.yieldStrength, 1145);
    assert.equal(m4340.completeness.yieldPassEligible, false, 'ASM typical values are not specification minima');
  });

  it('represents gray cast iron yield as explicitly not applicable', () => {
    const ci = resourceService.getMaterialById('ci-a48-35');
    assert.equal(ci.yieldStrength, null);
    assert.equal(ci.tensileStrength, 241);
    const y = ci.properties.find((p: any) => p.propertyKey === 'yield_strength');
    assert.equal(y.basis, 'not_applicable');
    assert.equal(y.designValue, null);
    assert.ok(ci.completeness.notApplicableProperties.includes('yield_strength'));
    assert.ok(ci.completeness.shaftBlockers.some((b: string) => b.includes('not applicable')));
  });

  it('searches and filters materials by grade, family, property and PASS eligibility', async () => {
    const search = await (await fetch(`${BASE_URL}/api/resources/materials?search=4140`, { headers: authHeaders(authToken) })).json();
    assert.ok(search.materials.some((m: any) => m.id === 'aisi-4140-qt'));

    const family = await (await fetch(`${BASE_URL}/api/resources/materials?family=${encodeURIComponent('Cast Iron')}`, { headers: authHeaders(authToken) })).json();
    const familyIds = family.materials.map((m: any) => m.id);
    assert.ok(familyIds.includes('ci-a48-35') && familyIds.includes('astm-a48-class30'));
    assert.ok(family.materials.every((m: any) => (m.family ?? m.category) === 'Cast Iron'));

    const hasYield = await (await fetch(`${BASE_URL}/api/resources/materials?hasProperty=yield_strength`, { headers: authHeaders(authToken) })).json();
    assert.ok(!hasYield.materials.some((m: any) => m.id === 'ci-a48-35'), 'not-applicable yield is not an available property');

    const eligible = await (await fetch(`${BASE_URL}/api/resources/materials?passEligible=true`, { headers: authHeaders(authToken) })).json();
    const ids = eligible.materials.map((m: any) => m.id);
    for (const id of ['aisi-4140-qt', 'aisi-1045', 'ss-304', 'ss-316l']) assert.ok(ids.includes(id), `${id} PASS-eligible`);
    for (const id of ['al-6061-t6', 'aisi-1020', 'aisi-4340', 'ci-a48-35']) assert.ok(!ids.includes(id), `${id} not PASS-eligible`);
  });

  it('validates property writes: sources required for verified tiers, estimates cannot be upgraded', async () => {
    // Verified tier without a source is rejected.
    const noSource = await fetch(`${BASE_URL}/api/resources/materials/aisi-1020/properties`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ propertyKey: 'yield_strength', value: 350, unit: 'MPa', basis: 'minimum_specified', provenanceTier: 'verified' }),
    });
    assert.equal(noSource.status, 400);

    // Negative strength is rejected.
    const negative = await fetch(`${BASE_URL}/api/resources/materials/aisi-1020/properties`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ propertyKey: 'yield_strength', value: -5, unit: 'MPa', basis: 'user_provided', provenanceTier: 'user' }),
    });
    assert.equal(negative.status, 400);

    // Estimated property cannot be relabelled verified.
    const estimated = materialIntelligence.addProperty('aisi-1020', {
      propertyKey: 'hardness_hb', value: 120, unit: 'HB', basis: 'estimated', provenanceTier: 'estimated',
      conditionLabel: 'Cold drawn', notes: 'Screening estimate only.',
    }, actor());
    const upgrade = await fetch(`${BASE_URL}/api/resources/materials/aisi-1020/properties/${estimated.id}`, {
      method: 'PATCH',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ provenanceTier: 'verified', basis: 'minimum_specified', sourceId: 'src-voestalpine-1020' }),
    });
    assert.equal(upgrade.status, 400);
  });

  it('normalizes units and preserves revision history on property correction', async () => {
    const source = materialIntelligence.createSource({
      sourceName: 'Test mill certificate (Phase 6 test)',
      sourceType: 'manufacturer_spec',
      organization: 'Test Steel Co',
      title: 'Mill test certificate MTC-2026-001',
      referenceUrl: 'https://example.com/mtc-2026-001.pdf',
      documentId: 'MTC-2026-001',
      standardDesignation: 'ASTM A108',
      grade: 'AISI 1020',
      conditionLabel: 'Cold drawn',
      accessDate: '2026-12-14',
      verificationStatus: 'verified',
    }, actor());

    // 50 ksi = 344.73785 MPa
    const prop = materialIntelligence.addProperty('aisi-1020', {
      propertyKey: 'yield_strength', value: 50, unit: 'ksi', basis: 'minimum_specified',
      provenanceTier: 'manufacturer', sourceId: source.id, conditionLabel: 'Cold drawn',
      sizeRange: '19–32 mm', isDesignBasis: true, notes: 'Mill certificate minimum for the purchased lot.',
    }, actor());
    assert.ok(Math.abs(prop.designValue - 344.73785) < 0.01, `ksi converted to MPa (got ${prop.designValue})`);
    assert.equal(prop.unit, 'MPa');

    const after = resourceService.getMaterialById('aisi-1020');
    assert.equal(after.completeness.yieldPassEligible, true, 'sourced minimum makes 1020 PASS-eligible');
    assert.ok(Math.abs(after.yieldStrength - 344.73785) < 0.01, 'catalog design value synced');

    // Prior range revision remains in history.
    const history = materialIntelligence.getProperties('aisi-1020', true);
    const yieldHistory = history.filter((p: any) => p.propertyKey === 'yield_strength');
    assert.ok(yieldHistory.some((p: any) => p.basis === 'range'), 'original range property preserved');
    assert.ok(yieldHistory.some((p: any) => p.id === prop.id && p.isCurrent), 'new revision is current');
  });

  it('keeps supplier pricing separate, dated, and honest about absence', async () => {
    const noDate = await fetch(`${BASE_URL}/api/resources/materials/aisi-4140-qt/prices`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ amount: 450, currency: 'PKR', priceUnit: 'per_kg', supplier: 'Test Supplier' }),
    });
    assert.equal(noDate.status, 400, 'undated prices are rejected');

    const priced = await fetch(`${BASE_URL}/api/resources/materials/aisi-4140-qt/prices`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        amount: 450, currency: 'PKR', priceUnit: 'per_kg', supplier: 'Test Supplier',
        location: 'Lahore', quotationDate: '2026-12-10', productForm: 'Round bar', availabilityStatus: 'available',
      }),
    });
    assert.equal(priced.status, 201);

    const prices = await (await fetch(`${BASE_URL}/api/resources/materials/aisi-4140-qt/prices`, { headers: authHeaders(authToken) })).json();
    assert.equal(prices.pricingStatus, 'quoted');
    assert.equal(prices.prices[0].currency, 'PKR');

    const unpriced = await (await fetch(`${BASE_URL}/api/resources/materials/ss-316l/prices`, { headers: authHeaders(authToken) })).json();
    assert.equal(unpriced.pricingStatus, 'unavailable');
    assert.equal(unpriced.count, 0);
  });

  it('preserves enriched snapshots historically and marks analyses outdated on material change', async () => {
    // Select 1045 and run a shaft analysis.
    const sel1 = await fetch(`${BASE_URL}/api/projects/${projectId}/material`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ materialId: 'aisi-1045' }),
    });
    assert.equal(sel1.status, 200);
    const sel1Body = await sel1.json();
    const snap1 = sel1Body.selection.materialSnapshot;
    assert.equal(snap1.yieldStrength, 510);
    assert.equal(snap1.yieldProvenance.basis, 'minimum_specified');
    assert.equal(snap1.yieldProvenance.passEligible, true);
    assert.ok(snap1.properties.some((p: any) => p.propertyKey === 'yield_strength' && p.source?.organization?.includes('voestalpine')));

    const run = await fetch(`${BASE_URL}/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        operating: { power: { value: 75, unit: 'kW' }, speed: { value: 1450, unit: 'RPM' } },
        geometry: { diameter: { value: 45, unit: 'mm' }, length: { value: 320, unit: 'mm' } },
        material: { materialId: 'aisi-1045' },
        requirements: { targetSafetyFactor: 2 },
      }),
    });
    assert.equal(run.status, 201);
    const runBody = await run.json();
    assert.equal(runBody.saved, true);
    assert.equal(runBody.result.status, 'PASS');

    // Revise the 1045 yield property; the earlier selection snapshot must not change.
    materialIntelligence.addProperty('aisi-1045', {
      propertyKey: 'yield_strength', value: 520, unit: 'MPa', basis: 'minimum_specified',
      provenanceTier: 'manufacturer', sourceId: 'src-voestalpine-1045',
      conditionLabel: 'Cold drawn', sizeRange: '16–38 mm', isDesignBasis: true,
      notes: 'Phase 6 test correction.',
    }, actor());
    const stored = resourceService.getProjectMaterialSelection(projectId);
    assert.equal(stored.materialSnapshot.yieldStrength, 510, 'historical snapshot preserved after property revision');

    // Switching material marks the saved analysis outdated.
    const sel2 = await fetch(`${BASE_URL}/api/projects/${projectId}/material`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ materialId: 'aisi-4140-qt' }),
    });
    assert.equal(sel2.status, 200);
    const db = getDb();
    const runRow = db.prepare('SELECT is_outdated FROM analysis_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 1;').get(projectId) as any;
    assert.equal(runRow.is_outdated, 1, 'material change marks dependent analysis outdated');
  });

  it('rejects cast iron for yield-based shaft assignment with an explicit reason', async () => {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/material`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ materialId: 'ci-a48-35' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.ok(String(body.error).includes('not applicable'));
  });

  it('lists incomplete records for engineering review', async () => {
    const res = await (await fetch(`${BASE_URL}/api/resources/materials/incomplete`, { headers: authHeaders(authToken) })).json();
    const ids = res.materials.map((m: any) => m.id);
    assert.ok(ids.includes('ci-a48-35'));
    assert.ok(ids.includes('ti-grade-5'), 'legacy unsourced records are flagged incomplete');
    assert.ok(!ids.includes('aisi-4140-qt') || res.materials.find((m: any) => m.id === 'aisi-4140-qt').completeness.shaftBlockers.length === 0);
  });
});
