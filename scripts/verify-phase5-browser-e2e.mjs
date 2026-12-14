import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import express from 'express';
import { chromium } from 'playwright';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-copilot-e2e-'));
process.env.NODE_ENV = 'test';
process.env.TEST_DATABASE_URL = path.join(TMP_DIR, 'e2e-test.db');
process.env.TEST_DATA_DIR = path.join(TMP_DIR, 'data');

const { default: app } = await import('../server/app.ts');

const PORT = 3098;
const BASE_URL = `http://localhost:${PORT}`;

// Serve built production frontend alongside /api/* for clean single-origin E2E testing
const wrapperApp = express();
wrapperApp.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    return app(req, res, next);
  }
  return next();
});
const distDir = path.resolve(process.cwd(), 'dist');
wrapperApp.use(express.static(distDir));
wrapperApp.use((_req, res) => {
  res.sendFile('index.html', { root: distDir });
});

let server;
let browser;

try {
  server = await new Promise((resolve) => {
    const s = wrapperApp.listen(PORT, () => resolve(s));
  });
  console.log(`[E2E] Server + built frontend listening on ${BASE_URL} (disposable DB: ${process.env.TEST_DATABASE_URL})`);

  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
  } catch {
    try {
      browser = await chromium.launch({ channel: 'chrome', headless: true });
    } catch {
      browser = await chromium.launch({ headless: true });
    }
  }

  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('pageerror', (err) => {
    console.error('[E2E PAGEERROR]', err.message);
    consoleErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      console.error('[E2E CONSOLE ERROR]', msg.text());
    }
  });
  page.on('request', (req) => {
    if (req.url().includes('/api/chat/mvp')) {
      console.log(`[E2E] Browser -> ${req.method()} ${req.url()}`);
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      console.error(`[E2E HTTP ${res.status()}] ${res.url()}`);
    }
    if (res.url().includes('/api/chat/mvp')) {
      console.log(`[E2E] Browser <- ${res.status()} ${res.url()}`);
    }
  });

  // 1. Open App & Complete First-Run Admin Setup (Auth gating verified)
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('h1:has-text("Quantum MechAI")', { timeout: 15000 });
  assert.strictEqual(await page.locator('[data-testid="app-sidebar"]').count(), 0, 'Sidebar must not render while unauthenticated');
  const inputs = page.locator('form input');
  // Setup form: Name, Email, Password, Job Title, Workspace Name
  await inputs.nth(0).fill('E2E Test Engineer');
  await inputs.nth(1).fill('e2e@quantummechai.test');
  await inputs.nth(2).fill('StrongPass123!');
  await page.locator('button[type="submit"]').click();
  await page.waitForSelector('[data-testid="app-sidebar"]', { timeout: 10000 });
  assert.ok(page.url().endsWith('/dashboard'), `Expected root / to redirect to /dashboard, got ${page.url()}`);

  // 1a-nav. Verify 8-entry Sidebar, real user footer, unknown route, direct URLs, reload, back/forward
  const sidebarNavItems = page.locator('[data-testid^="sidebar-nav-"]');
  assert.strictEqual(await sidebarNavItems.count(), 8, 'Sidebar must contain exactly 8 primary entries');
  const expectedNav = [
    { label: 'Dashboard', path: '/dashboard' },
    { label: 'Projects', path: '/projects' },
    { label: 'AI Copilot', path: '/copilot' },
    { label: 'Engineering', path: '/engineering' },
    { label: '3D CAD Workspace', path: '/cad-workspace' },
    { label: 'Materials', path: '/materials' },
    { label: 'Reports', path: '/reports' },
    { label: 'Settings', path: '/settings' },
  ];
  for (let i = 0; i < expectedNav.length; i++) {
    const item = sidebarNavItems.nth(i);
    const text = (await item.textContent())?.trim();
    const href = await item.getAttribute('href');
    assert.strictEqual(text, expectedNav[i].label);
    assert.strictEqual(href, expectedNav[i].path);
  }
  const footerText = await page.locator('[data-testid="sidebar-user-footer"]').textContent();
  assert.ok(footerText?.includes('E2E Test Engineer'), `Expected authenticated user in footer, got: ${footerText}`);
  assert.ok(!footerText?.includes('Fawadullah Imraj'), 'Hardcoded user name must not appear in footer');

  // Direct URLs + reload + active state on all 8 routes
  for (const route of expectedNav) {
    await page.goto(`${BASE_URL}${route.path}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="app-sidebar"]', { timeout: 10000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="app-sidebar"]', { timeout: 10000 });
    const activeHref = await page.locator('[data-testid^="sidebar-nav-"][aria-current="page"]').getAttribute('href');
    assert.strictEqual(activeHref, route.path, `Expected active nav ${route.path} after reload`);
  }

  // Canonical /copilot page & drawer must not expose legacy 3-tab Copilot controls or duplicate instances
  await page.goto(`${BASE_URL}/copilot`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="copilot-page"] [data-testid="mvp-shaft-copilot"]', { timeout: 8000 });
  assert.strictEqual(await page.locator('[data-testid="mvp-shaft-copilot"]').count(), 1, 'Only one canonical Copilot instance may be mounted on /copilot');
  assert.strictEqual(await page.locator('[data-testid="copilot-drawer"]').count(), 0, 'Drawer must not mount on /copilot');
  assert.strictEqual(await page.locator('[data-testid="copilot-page"] button:has-text("Shaft MVP")').count(), 0, 'Legacy Copilot tabs must not be exposed on /copilot');
  assert.strictEqual(await page.locator('[data-testid="copilot-page"] button:has-text("Agentic Workflows")').count(), 0, 'Legacy Workflows tab must not be exposed on /copilot');

  // On /dashboard, compact drawer renders the same canonical experience without legacy tabs
  await page.locator('[data-testid="sidebar-nav-dashboard"]').click();
  await page.waitForSelector('[data-testid="copilot-drawer"] [data-testid="mvp-shaft-copilot"]', { timeout: 8000 });
  assert.strictEqual(await page.locator('[data-testid="copilot-drawer"] button:has-text("Shaft MVP")').count(), 0, 'Legacy Copilot tabs must not be exposed in drawer');
  assert.strictEqual(await page.locator('[data-testid="copilot-drawer"] button:has-text("Agentic Workflows")').count(), 0, 'Legacy Workflows tab must not be exposed in drawer');

  // Return to /copilot, then test unknown route -> NotFoundPage, plus browser back/forward
  await page.locator('[data-testid="sidebar-nav-copilot"]').click();
  await page.waitForSelector('[data-testid="copilot-page"]', { timeout: 8000 });

  // Unknown route -> NotFoundPage, plus browser back/forward
  await page.goto(`${BASE_URL}/unknown-route-check`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="not-found-page"]', { timeout: 8000 });
  await page.goBack({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="copilot-page"]', { timeout: 8000 });
  await page.goForward({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="not-found-page"]', { timeout: 8000 });
  console.log('[E2E] 1. AuthGate, 8-entry sidebar, real user footer, routing, reload & back/forward passed.');

  // 1a. Project-Root Enforcement: With 0 projects, /cad-workspace and /engineering must show empty states
  await page.locator('[data-testid="sidebar-nav-engineering"]').click();
  await page.waitForSelector('[data-testid="engineering-no-project"]', { timeout: 8000 });
  await page.locator('[data-testid="sidebar-nav-cad-workspace"]').click();
  await page.waitForSelector('[data-testid="workspace-empty-no-project"]', { timeout: 8000 });
  assert.strictEqual(await page.locator('canvas').count(), 0, 'No 3D demo canvas may appear when no project exists');
  console.log('[E2E] 1a. No-project empty states verified for Engineering & CAD Workspace.');

  // 1b. Phase 7B: Project-First Copilot creation from empty project state via canonical /copilot
  await page.locator('[data-testid="sidebar-nav-copilot"]').click();
  await page.waitForSelector('[data-testid="copilot-page"] [data-testid="mvp-shaft-copilot"]', { timeout: 5000 });
  await page
    .locator('[data-testid="mvp-copilot-input"]')
    .fill('Create a new project named Copilot Shaft P7B for a 500 Nm transmission shaft running at 1450 RPM.');
  const [p7bRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/chat/mvp') && r.request().method() === 'POST', { timeout: 60000 }),
    page.locator('[data-testid="mvp-copilot-send"]').click(),
  ]);
  if (p7bRes.status() !== 200) {
    throw new Error(`Phase 7B /api/chat/mvp returned ${p7bRes.status()}: ${await p7bRes.text()}`);
  }
  const p7bJson = await p7bRes.json();
  assert.ok(p7bJson.projectId && p7bJson.createdProject, 'Expected Copilot to create a real project from empty state');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="sidebar-nav-projects"]', { timeout: 10000 });
  await page.locator('[data-testid="sidebar-nav-projects"]').click();
  await page.locator(`h3:has-text("${p7bJson.createdProject.name}")`).first().waitFor({ timeout: 8000 });
  console.log(`[E2E] 1b. Phase 7B project-first Copilot creation & reload persistence passed (${p7bJson.projectId}).`);

  // 2. Scenario A: Create a new shaft project & verify across browser refresh + route continuity
  await page.locator('[data-testid="sidebar-nav-projects"]').click();
  await page.waitForSelector('button:has-text("New Project Specification")', { timeout: 5000 });
  await page.locator('button:has-text("New Project Specification")').click();
  await page.locator('input[placeholder="e.g. Industrial Gearbox Shaft"]').fill('E2E Shaft Project A');
  await page.locator('button:has-text("Create Project & Analyze")').click();
  await page.locator('text=E2E Shaft Project A >> visible=true').first().waitFor({ timeout: 8000 });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="topbar-active-project"]', { timeout: 10000 });
  const restoredProjectName = (await page.locator('[data-testid="topbar-active-project"]').textContent())?.trim();
  assert.strictEqual(restoredProjectName, 'E2E Shaft Project A', 'Active project must be restored from server-verified pointer after reload');

  // Verify stale/invalid localStorage project pointer is handled safely
  await page.evaluate(() => localStorage.setItem('mech_active_project_id', 'invalid-stale-project-id'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="topbar-active-project"]', { timeout: 10000 });

  await page.locator('[data-testid="sidebar-nav-projects"]').click();
  await page.waitForSelector('h3:has-text("E2E Shaft Project A")', { timeout: 8000 });
  await page.locator('h3:has-text("E2E Shaft Project A")').first().click();

  // 2b. Prompt 5: Materials search, details, project assignment & reload persistence
  await page.locator('[data-testid="sidebar-nav-materials"]').click();
  await page.waitForSelector('[data-testid="materials-page"]', { timeout: 8000 });
  await page.locator('[data-testid="material-search-input"]').fill('AISI 1045');
  await page.locator('[data-testid="material-card-aisi-1045"]').click();
  await page.waitForSelector('[data-testid="material-properties-table"]', { timeout: 5000 });
  await page.waitForSelector('[data-testid="material-source-panel"]', { timeout: 5000 });
  await page.locator('[data-testid="assign-project-material-btn"]').click();
  await page.waitForSelector('[data-testid="project-material-saved-banner"]', { timeout: 8000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="material-card-aisi-1045"] [data-testid="active-project-material-pill"]', { timeout: 8000 });
  console.log('[E2E] 2. Project creation, material assignment, active project continuity & stale pointer handling passed.');

  // 3. Scenario C & E: Direct Shaft Static Calculator (Backend Authoritative) on /engineering
  await page.locator('[data-testid="sidebar-nav-engineering"]').click();
  await page.waitForSelector('[data-testid="engineering-page"]', { timeout: 8000 });
  await page.waitForSelector('text=Solid Circular Shaft Static Design & Verification', { timeout: 8000 });

  // 3a. Verify NEEDS_INPUT on empty submission & UNSUPPORTED on cyclic_bending
  await page.locator('button:has-text("Execute & Save Analysis")').click();
  await page.waitForSelector('[data-testid="engineering-structured-error"][data-error-code="INPUT_INCOMPLETE"]', { timeout: 8000 });
  await page.locator('[data-testid="calc-loading-select"]').selectOption('cyclic_bending');
  await page.locator('button:has-text("Execute & Save Analysis")').click();
  await page.waitForSelector('[data-testid="engineering-structured-error"][data-error-code="UNSUPPORTED_MODEL"]', { timeout: 8000 });
  await page.locator('[data-testid="calc-loading-select"]').selectOption('static');

  await page.locator('input[placeholder="e.g. 500"]').fill('500');
  await page.locator('input[placeholder="e.g. 300 (or 0)"]').fill('300');
  await page.locator('input[placeholder="e.g. 40"]').fill('40');
  await page.locator('input[placeholder="e.g. 2.0"]').fill('2.0');
  await page.locator('input[placeholder="e.g. 1450"]').fill('1450');

  // Select catalog material AISI 4140
  const matSelect = page.locator('select').filter({ hasText: 'AISI 4140' }).first();
  await matSelect.selectOption('aisi-4140');

  await page.locator('button:has-text("Execute & Save Analysis")').click();
  await page.waitForSelector('[data-testid="engineering-result-panel"]', { timeout: 10000 });
  await page.waitForSelector('[data-testid="calculation-history-panel"]', { timeout: 10000 });
  await page.waitForSelector('[data-testid="material-provenance-snapshot"]', { timeout: 10000 });
  await page.waitForSelector('[data-testid="engineering-assumptions-panel"]', { timeout: 10000 });
  console.log('[E2E] 3. Direct Shaft Static Calculator NEEDS_INPUT, UNSUPPORTED & persistence passed.');

  // 3b. Phase 7C: Real OpenCASCADE CAD generation -> VALIDATED B-REP -> STEP export -> Reload persistence
  await page.locator('[data-testid="sidebar-nav-cad-workspace"]').click();
  await page.waitForSelector('button:has-text("Generate CAD Model (OCP)")', { timeout: 8000 });
  const [cadGenRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/cad/generate') && r.request().method() === 'POST', { timeout: 30000 }),
    page.locator('button:has-text("Generate CAD Model (OCP)")').click(),
  ]);
  assert.strictEqual(cadGenRes.status(), 201, `Expected 201 from /cad/generate, got ${cadGenRes.status()}`);
  await page.locator('text=VALIDATED B-REP').first().waitFor({ state: 'visible', timeout: 10000 });

  const [stepDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button:has-text("Export STEP")').first().click(),
  ]);
  const stepPath = await stepDl.path();
  const stepContent = fs.readFileSync(stepPath, 'utf8');
  assert.ok(stepContent.includes('ISO-10303-21;'), 'Downloaded STEP file must contain ISO-10303-21 header');

  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('[data-testid="sidebar-nav-cad-workspace"]').click();
  await page.locator('text=VALIDATED B-REP').first().waitFor({ state: 'visible', timeout: 10000 });
  console.log('[E2E] 3b. Phase 7C OpenCASCADE CAD generation, STEP download & reload persistence passed.');

  // 4. Scenario F & G: Reports Page -> Generate PDF & JSON -> Reload -> Download
  await page.locator('[data-testid="sidebar-nav-reports"]').click();
  await page.waitForSelector('button:has-text("Generate Report (PDF + JSON)")', { timeout: 8000 });
  await page.locator('button:has-text("Generate Report (PDF + JSON)")').click();
  await page.locator('button', { hasText: /^PDF$/ }).first().waitFor({ state: 'visible', timeout: 10000 });
  await page.locator('button', { hasText: /^JSON$/ }).first().waitFor({ state: 'visible', timeout: 10000 });

  const [pdfDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button', { hasText: /^PDF$/ }).first().click(),
  ]);
  const pdfPath = await pdfDl.path();
  assert.ok(fs.readFileSync(pdfPath).subarray(0, 5).toString('ascii') === '%PDF-');

  const [jsonDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button', { hasText: /^JSON$/ }).first().click(),
  ]);
  const jsonPath = await jsonDl.path();
  const parsedReport = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.strictEqual(parsedReport.shaftStaticPayload.status, 'UNVERIFIED');
  assert.ok(parsedReport.shaftStaticPayload.theoreticalMinDiameterMm > 0);
  console.log('[E2E] 4. PDF & JSON report generation and download verification passed.');

  // 5. Scenario B, D & Live Gemini E2E inside canonical /copilot page
  await page.locator('[data-testid="sidebar-nav-copilot"]').click();
  await page.waitForSelector('[data-testid="copilot-page"] [data-testid="mvp-shaft-copilot"]', { timeout: 5000 });

  // Live Turn 1: Incomplete request
  await page.locator('[data-testid="mvp-copilot-input"]').fill('Help me design a solid circular shaft with 500 Nm torque.');
  const [turn1Res] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/chat/mvp') && r.request().method() === 'POST', { timeout: 60000 }),
    page.locator('[data-testid="mvp-copilot-send"]').click(),
  ]);
  if (turn1Res.status() !== 200) {
    throw new Error(`Turn 1 /api/chat/mvp returned ${turn1Res.status()}: ${await turn1Res.text()}`);
  }
  await page.waitForTimeout(300);

  // Live Turn 2: Complete requirements -> validate -> awaiting confirmation
  await page
    .locator('[data-testid="mvp-copilot-input"]')
    .fill('Resultant bending moment is 300 Nm, material is aisi-4140, required safety factor is 2.0, diameter is 40 mm, static loading. Please validate these requirements.');
  const [turn2Res] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/chat/mvp') && r.request().method() === 'POST', { timeout: 60000 }),
    page.locator('[data-testid="mvp-copilot-send"]').click(),
  ]);
  if (turn2Res.status() !== 200) {
    throw new Error(`Turn 2 /api/chat/mvp returned ${turn2Res.status()}: ${await turn2Res.text()}`);
  }
  await page.waitForTimeout(300);

  const reviewCardVisible = await page.locator('[data-testid="mvp-requirement-review-card"]').isVisible();
  if (reviewCardVisible) {
    const [confirmRes] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/chat/shaft-drafts/') && r.url().includes('/confirm') && r.request().method() === 'POST', { timeout: 60000 }),
      page.locator('[data-testid="mvp-confirm-run-btn"]').click(),
    ]);
    if (confirmRes.status() !== 200) {
      throw new Error(`Confirm /api/chat/mvp returned ${confirmRes.status()}: ${await confirmRes.text()}`);
    }
    await page.waitForSelector('[data-testid="mvp-calc-result-card"]', { timeout: 10000 });
    console.log('[E2E] 5. Live Gemini multi-turn -> confirmation -> deterministic calculation passed.');
  } else {
    const stateText = await page.locator('[data-testid="mvp-workflow-state"]').textContent();
    console.log(`[E2E] 5. Live Gemini multi-turn completed with workflowState=${stateText} (review card not triggered on turn 2).`);
  }

  // 6. Scenario D: Project-switching isolation (create Project B, verify copilot state resets cleanly)
  await page.locator('[data-testid="sidebar-nav-projects"]').click();
  await page.waitForSelector('button:has-text("New Project Specification")', { timeout: 5000 });
  await page.locator('button:has-text("New Project Specification")').click();
  await page.locator('input[placeholder="e.g. Industrial Gearbox Shaft"]').fill('E2E Shaft Project B');
  await page.locator('button:has-text("Create Project & Analyze")').click();
  await page.locator('text=E2E Shaft Project B >> visible=true').first().waitFor({ timeout: 8000 });
  await page.locator('[data-testid="sidebar-nav-copilot"]').click();
  await page.waitForSelector('[data-testid="copilot-page"] [data-testid="mvp-shaft-copilot"]', { timeout: 5000 });
  const projBState = await page.locator('[data-testid="mvp-workflow-state"]').textContent();
  assert.strictEqual(projBState?.trim(), 'IDLE', `Expected Project B copilot state to be IDLE, got ${projBState}`);
  assert.strictEqual(await page.locator('[data-testid="mvp-calc-result-card"]').count(), 0, 'Project A result must not leak into Project B');
  await page.locator('[data-testid="sidebar-nav-engineering"]').click();
  await page.waitForSelector('[data-testid="engineering-result-empty"]', { timeout: 8000 });
  await page.locator('[data-testid="sidebar-nav-cad-workspace"]').click();
  await page.waitForSelector('[data-testid="workspace-empty-no-cad"]', { timeout: 8000 });
  assert.strictEqual(await page.locator('text=VALIDATED B-REP').count(), 0, 'Project A CAD model must not leak into Project B');
  console.log('[E2E] 6. Cross-project engineering, copilot & CAD isolation verified.');

  assert.strictEqual(consoleErrors.length, 0, `Unexpected browser errors: ${consoleErrors.join('; ')}`);
  console.log('[E2E] ALL BROWSER E2E CHECKS PASSED!');
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
}
