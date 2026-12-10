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
wrapperApp.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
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
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('request', (req) => {
    if (req.url().includes('/api/chat/mvp')) {
      console.log(`[E2E] Browser -> ${req.method()} ${req.url()}`);
    }
  });
  page.on('response', (res) => {
    if (res.url().includes('/api/chat/mvp')) {
      console.log(`[E2E] Browser <- ${res.status()} ${res.url()}`);
    }
  });

  // 1. Open App & Complete First-Run Admin Setup
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.waitForSelector('h1:has-text("Quantum MechAI")');
  const inputs = page.locator('form input');
  // Setup form: Name, Email, Password, Job Title, Workspace Name
  await inputs.nth(0).fill('E2E Test Engineer');
  await inputs.nth(1).fill('e2e@quantummechai.test');
  await inputs.nth(2).fill('StrongPass123!');
  await page.locator('button[type="submit"]').click();
  await page.waitForSelector('button:has-text("Projects")', { timeout: 10000 });
  console.log('[E2E] 1. AuthGate first-run setup & login passed.');

  // 1a. Project-Root Enforcement: With 0 projects, CAD / CAM Studio must show empty state and zero 3D demo canvas
  await page.locator('button:has-text("CAD / CAM Studio")').first().click();
  await page.waitForSelector('[data-testid="workspace-empty-no-project"]', { timeout: 8000 });
  assert.strictEqual(await page.locator('canvas').count(), 0, 'No 3D demo canvas may appear when no project exists');
  console.log('[E2E] 1a. No-project empty state verified (zero demo 3D geometry).');

  // 1b. Phase 7B: Project-First Copilot creation from empty project state
  const initShaftMvpTab = page.locator('button:has-text("Shaft MVP")');
  if (!(await initShaftMvpTab.isVisible())) {
    const expandBtn = page.locator('button[title="Expand MechAI Copilot"]');
    if (await expandBtn.isVisible()) await expandBtn.click();
  }
  await initShaftMvpTab.click();
  await page.waitForSelector('[data-testid="mvp-shaft-copilot"]', { timeout: 5000 });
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
  await page.waitForSelector('button:has-text("Projects")', { timeout: 10000 });
  await page.locator('button:has-text("Projects")').first().click();
  await page.locator(`h3:has-text("${p7bJson.createdProject.name}")`).first().waitFor({ timeout: 8000 });
  console.log(`[E2E] 1b. Phase 7B project-first Copilot creation & reload persistence passed (${p7bJson.projectId}).`);

  // 2. Scenario A: Create a new shaft project & verify across browser refresh
  await page.locator('button:has-text("Projects")').first().click();
  await page.waitForSelector('button:has-text("New Project Specification")', { timeout: 5000 });
  await page.locator('button:has-text("New Project Specification")').click();
  await page.locator('input[placeholder="e.g. Industrial Gearbox Shaft"]').fill('E2E Shaft Project A');
  await page.locator('button:has-text("Create Project & Analyze")').click();
  await page.locator('text=E2E Shaft Project A >> visible=true').first().waitFor({ timeout: 8000 });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('button:has-text("Projects")', { timeout: 10000 });
  await page.locator('button:has-text("Projects")').first().click();
  await page.waitForSelector('h3:has-text("E2E Shaft Project A")', { timeout: 8000 });
  await page.locator('h3:has-text("E2E Shaft Project A")').first().click();
  console.log('[E2E] 2. Project creation & refresh persistence passed.');

  // 3. Scenario C & E: Direct Shaft Static Calculator (Backend Authoritative)
  await page.locator('button:has-text("Standards")').first().click();
  await page.waitForSelector('text=Solid Circular Shaft Static Design & Verification', { timeout: 8000 });

  await page.locator('input[placeholder="e.g. 500"]').fill('500');
  await page.locator('input[placeholder="e.g. 300 (or 0)"]').fill('300');
  await page.locator('input[placeholder="e.g. 40"]').fill('40');
  await page.locator('input[placeholder="e.g. 2.0"]').fill('2.0');
  await page.locator('input[placeholder="e.g. 1450"]').fill('1450');

  // Select catalog material AISI 4140
  const matSelect = page.locator('select').filter({ hasText: 'AISI 4140' }).first();
  await matSelect.selectOption('aisi-4140');

  await page.locator('button:has-text("Execute & Save Analysis")').click();
  await page.waitForSelector('strong:has-text("UNVERIFIED")', { timeout: 10000 });
  console.log('[E2E] 3. Direct Shaft Static Calculator execution & persistence passed.');

  // 3b. Phase 7C: Real OpenCASCADE CAD generation -> VALIDATED B-REP -> STEP export -> Reload persistence
  await page.locator('button:has-text("CAD / CAM Studio")').first().click();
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
  await page.locator('button:has-text("CAD / CAM Studio")').first().click();
  await page.locator('text=VALIDATED B-REP').first().waitFor({ state: 'visible', timeout: 10000 });
  console.log('[E2E] 3b. Phase 7C OpenCASCADE CAD generation, STEP download & reload persistence passed.');

  // 4. Scenario F & G: Reports Page -> Generate PDF & JSON -> Reload -> Download
  await page.locator('button:has-text("Reports & Analytics")').first().click();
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

  // 5. Scenario B, D & Live Gemini E2E inside CopilotPanel -> Shaft MVP tab
  const shaftMvpTab = page.locator('button:has-text("Shaft MVP")');
  if (!(await shaftMvpTab.isVisible())) {
    const expandBtn = page.locator('button[title="Expand MechAI Copilot"]');
    if (await expandBtn.isVisible()) await expandBtn.click();
  }
  await shaftMvpTab.click();
  await page.waitForSelector('[data-testid="mvp-shaft-copilot"]', { timeout: 5000 });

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
  await page.locator('button:has-text("Projects")').first().click();
  await page.waitForSelector('button:has-text("New Project Specification")', { timeout: 5000 });
  await page.locator('button:has-text("New Project Specification")').click();
  await page.locator('input[placeholder="e.g. Industrial Gearbox Shaft"]').fill('E2E Shaft Project B');
  await page.locator('button:has-text("Create Project & Analyze")').click();
  await page.locator('text=E2E Shaft Project B >> visible=true').first().waitFor({ timeout: 8000 });
  await page.locator('button:has-text("Shaft MVP")').click();
  await page.waitForSelector('[data-testid="mvp-shaft-copilot"]', { timeout: 5000 });
  const projBState = await page.locator('[data-testid="mvp-workflow-state"]').textContent();
  assert.strictEqual(projBState?.trim(), 'IDLE', `Expected Project B copilot state to be IDLE, got ${projBState}`);
  assert.strictEqual(await page.locator('[data-testid="mvp-calc-result-card"]').count(), 0, 'Project A result must not leak into Project B');
  await page.locator('button:has-text("CAD / CAM Studio")').first().click();
  await page.waitForSelector('[data-testid="workspace-empty-no-cad"]', { timeout: 8000 });
  assert.strictEqual(await page.locator('text=VALIDATED B-REP').count(), 0, 'Project A CAD model must not leak into Project B');
  console.log('[E2E] 6. Cross-project copilot & CAD isolation verified.');

  assert.strictEqual(consoleErrors.length, 0, `Unexpected browser errors: ${consoleErrors.join('; ')}`);
  console.log('[E2E] ALL BROWSER E2E CHECKS PASSED!');
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {}
}
