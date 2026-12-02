import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.js';
import { registerUser, loginWithPassword } from '../services/authService.js';
import { pilotDeploymentService, PilotDeploymentError } from '../services/pilotDeploymentService.js';
import { tryExecuteWorkflowFromChat } from '../services/copilotWorkflowRouter.js';

const jsonHeaders = (token: string) => authHeaders(token, { 'Content-Type': 'application/json' });

describe('Prompt 20: Industrial Pilot Deployment, Partner Onboarding & First Component Evaluation', () => {
  let server: Server;
  let baseUrl: string;
  let ownerToken: string;
  let ownerUserId: string;
  let ownerWorkspaceId: string;
  let viewerToken: string;
  let otherWsToken: string;
  let onboardingId: string;
  let organizationId: string;
  let evaluationId: string;

  before(async () => {
    const owner = ensureTestOwnerSession();
    ownerToken = owner.token;
    ownerUserId = owner.user.id;
    ownerWorkspaceId = owner.user.workspaceIds[0];

    const viewerEmail = `pilot20-viewer-${Date.now()}@test.local`;
    registerUser({
      name: 'Pilot Viewer',
      email: viewerEmail,
      password: 'StrongTestPassword!123',
      role: 'viewer',
      workspaceId: ownerWorkspaceId,
    });
    viewerToken = loginWithPassword(viewerEmail, 'StrongTestPassword!123').token;

    const otherEmail = `pilot20-other-${Date.now()}@test.local`;
    registerUser({
      name: 'Other Workspace Admin',
      email: otherEmail,
      password: 'StrongTestPassword!123',
      role: 'administrator',
      createOwnWorkspace: true,
    });
    otherWsToken = loginWithPassword(otherEmail, 'StrongTestPassword!123').token;

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Creates partner onboarding workflow and enforces explicit pilotAuthorized gate before READY_FOR_EVALUATION', async () => {
    const createRes = await fetch(`${baseUrl}/api/pilot/onboarding`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        companyName: 'Pilot Partner Alpha (Unverified Test Fixture)',
        factoryLocation: 'Lahore Industrial Zone',
        countryCode: 'PK',
        currencyCode: 'PKR',
        pilotScope: 'First CNC shaft & bracket evaluation',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.onboarding.status, 'DRAFT');
    assert.equal(created.onboarding.pilotAuthorized, false);
    onboardingId = created.onboarding.id;
    organizationId = created.onboarding.organizationId;

    // Transition DRAFT -> DATA_REQUESTED -> DATA_RECEIVED -> UNDER_REVIEW
    for (const targetStatus of ['DATA_REQUESTED', 'DATA_RECEIVED', 'UNDER_REVIEW']) {
      const trRes = await fetch(`${baseUrl}/api/pilot/onboarding/${onboardingId}/transition`, {
        method: 'POST',
        headers: jsonHeaders(ownerToken),
        body: JSON.stringify({ targetStatus }),
      });
      assert.equal(trRes.status, 200);
    }

    // Attempt READY_FOR_EVALUATION without pilotAuthorized = true -> must fail
    const blockedRes = await fetch(`${baseUrl}/api/pilot/onboarding/${onboardingId}/transition`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ targetStatus: 'READY_FOR_EVALUATION' }),
    });
    assert.equal(blockedRes.status, 400);
    const blockedBody = await blockedRes.json();
    assert.equal(blockedBody.code, 'PARTNER_AUTHORIZATION_REQUIRED');

    // Explicitly authorize partner data sharing
    const authRes = await fetch(`${baseUrl}/api/pilot/onboarding/${onboardingId}/authorize`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        authorized: true,
        dataSharingTerms: 'Signed Pilot NDA v1.0',
      }),
    });
    assert.equal(authRes.status, 200);
    const authed = await authRes.json();
    assert.equal(authed.onboarding.pilotAuthorized, true);

    // Now transition to READY_FOR_EVALUATION -> ACTIVE succeeds
    for (const targetStatus of ['READY_FOR_EVALUATION', 'ACTIVE']) {
      const trRes = await fetch(`${baseUrl}/api/pilot/onboarding/${onboardingId}/transition`, {
        method: 'POST',
        headers: jsonHeaders(ownerToken),
        body: JSON.stringify({ targetStatus }),
      });
      assert.equal(trRes.status, 200);
    }
  });

  it('2. Enforces viewer read-only RBAC, blocks copilot-agent self-approval, and isolates workspaces', async () => {
    const viewerPost = await fetch(`${baseUrl}/api/pilot/onboarding`, {
      method: 'POST',
      headers: jsonHeaders(viewerToken),
      body: JSON.stringify({ companyName: 'Blocked Viewer Org' }),
    });
    assert.equal(viewerPost.status, 403);

    const crossWsRead = await fetch(`${baseUrl}/api/pilot/intake?orgId=${organizationId}`, {
      headers: jsonHeaders(otherWsToken),
    });
    assert.equal(crossWsRead.status, 403);

    assert.throws(
      () =>
        pilotDeploymentService.authorizePartnerOnboarding({
          id: onboardingId,
          workspaceId: ownerWorkspaceId,
          authorized: true,
          actorUserId: 'copilot-bot',
          actorRole: 'copilot-agent',
        }),
      (err: unknown) => err instanceof PilotDeploymentError && err.statusCode === 403 && err.code === 'ROLE_FORBIDDEN'
    );
  });

  it('3. Validates Partner Data Intake formats, detects duplicates via SHA-256, flags incomplete metadata, and isolates synthetic fixtures', async () => {
    // Reject unsupported extension
    const badExtRes = await fetch(`${baseUrl}/api/pilot/intake`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        organizationId,
        originalFilename: 'malware.exe',
        evidenceCategory: 'CAD_MODEL',
      }),
    });
    assert.equal(badExtRes.status, 400);
    const badExtBody = await badExtRes.json();
    assert.equal(badExtBody.code, 'UNSUPPORTED_FILE_FORMAT');

    // Create evaluation first so intake links cleanly
    const evalRes = await fetch(`${baseUrl}/api/pilot/evaluations`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        organizationId,
        onboardingId,
        componentName: 'Partner Drive Shaft',
        partNumber: 'PS-1001',
        revisionCode: 'Rev B',
        sourceOrigin: 'GENUINE_PARTNER',
      }),
    });
    assert.equal(evalRes.status, 201);
    const evalData = await evalRes.json();
    evaluationId = evalData.evaluation.id;
    assert.equal(evalData.evaluation.stages.length, 16);

    // Submit CAD file missing coordinateConvention & units -> flagged INCOMPLETE with warnings
    const cadRes = await fetch(`${baseUrl}/api/pilot/intake`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        organizationId,
        onboardingId,
        componentId: evaluationId,
        originalFilename: 'drive_shaft_revB.step',
        contentBuffer: 'ISO-10303-21;HEADER;ENDSEC;DATA;ENDSEC;END-ISO-10303-21;',
        evidenceCategory: 'CAD_MODEL',
        sourceOrigin: 'GENUINE_PARTNER',
      }),
    });
    assert.equal(cadRes.status, 201);
    const cadBody = await cadRes.json();
    assert.equal(cadBody.submission.reviewStatus, 'INCOMPLETE');
    assert.ok(cadBody.submission.warnings.includes('MISSING_REVISION_CODE'));
    assert.ok(cadBody.submission.warnings.includes('MISSING_UNITS'));

    // Duplicate SHA-256 submission on same component -> 409 Conflict
    const dupRes = await fetch(`${baseUrl}/api/pilot/intake`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        organizationId,
        onboardingId,
        componentId: evaluationId,
        originalFilename: 'drive_shaft_copy.step',
        contentBuffer: 'ISO-10303-21;HEADER;ENDSEC;DATA;ENDSEC;END-ISO-10303-21;',
        evidenceCategory: 'CAD_MODEL',
        sourceOrigin: 'GENUINE_PARTNER',
      }),
    });
    assert.equal(dupRes.status, 409);

    // Review CAD submission as ACCEPTED by human engineer
    const reviewRes = await fetch(`${baseUrl}/api/pilot/intake/${cadBody.submission.id}/review`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        reviewStatus: 'ACCEPTED',
        reviewerNotes: 'Verified STEP geometry; units confirmed mm by engineer.',
      }),
    });
    assert.equal(reviewRes.status, 200);

    // Submit an isolated SYNTHETIC_TEST fixture
    const synthRes = await fetch(`${baseUrl}/api/pilot/intake`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        organizationId,
        originalFilename: 'synthetic_benchmark_fixture.json',
        contentBuffer: '{"synthetic":true,"test":1}',
        evidenceCategory: 'INDEPENDENT_CALCULATION',
        revisionCode: 'Rev 0',
        sourceOrigin: 'SYNTHETIC_TEST',
      }),
    });
    assert.equal(synthRes.status, 201);
  });

  it('4. Prevents validation without missing evidence unless approved with limitations, generates report, and exposes readiness isolation', async () => {
    // Advance a stage
    const stageRes = await fetch(`${baseUrl}/api/pilot/evaluations/${evaluationId}/stages/opencascade_brep_processing`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        status: 'COMPLETED',
        notes: 'Watertight B-Rep solid verified.',
      }),
    });
    assert.equal(stageRes.status, 200);

    // Attempt full approval without allowWithLimitations while 5 evidence categories are missing -> 400
    const strictApproveRes = await fetch(`${baseUrl}/api/pilot/evaluations/${evaluationId}/approve`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ allowWithLimitations: false }),
    });
    assert.equal(strictApproveRes.status, 400);
    const strictBody = await strictApproveRes.json();
    assert.equal(strictBody.code, 'MISSING_REQUIRED_EVIDENCE');

    // Approve with limitations as human engineer
    const limApproveRes = await fetch(`${baseUrl}/api/pilot/evaluations/${evaluationId}/approve`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        allowWithLimitations: true,
        approvalNotes: 'Approved with limitations pending CMM & MTR upload.',
      }),
    });
    assert.equal(limApproveRes.status, 200);
    const limBody = await limApproveRes.json();
    assert.equal(limBody.evaluation.overallStatus, 'VALIDATED_WITH_LIMITATIONS');

    // Generate Partner Component Evaluation Report
    const reportRes = await fetch(`${baseUrl}/api/pilot/evaluations/${evaluationId}/report`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
    });
    assert.equal(reportRes.status, 200);
    const reportBody = await reportRes.json();
    assert.equal(reportBody.structured.provenanceSeparated, true);
    assert.ok(reportBody.markdown.includes('Software-Generated Stages & Execution Trace'));
    assert.ok(reportBody.markdown.includes('Partner Measurements & Submitted Evidence'));
    assert.ok(reportBody.markdown.includes('Engineer-Approved Conclusions'));

    // Check Evidence Readiness Dashboard isolates synthetic fixture
    const readinessRes = await fetch(`${baseUrl}/api/pilot/evidence-readiness?orgId=${organizationId}`, {
      headers: jsonHeaders(ownerToken),
    });
    assert.equal(readinessRes.status, 200);
    const readinessBody = await readinessRes.json();
    assert.equal(readinessBody.summary.genuinePartnerSubmissions, 1);
    assert.equal(readinessBody.summary.verifiedPartnerEvidence, 1);
    assert.equal(readinessBody.summary.syntheticTestFixtures, 1);
    assert.equal(readinessBody.summary.engineerApprovedEvaluationsCount, 1);
  });

  it('5. Routes Copilot natural-language pilot queries to registered Prompt 20 tools', async () => {
    const res = await tryExecuteWorkflowFromChat(
      [{ role: 'user', content: 'Show pilot evidence readiness for this workspace' }],
      undefined,
      { userId: ownerUserId, workspaceIds: [ownerWorkspaceId] }
    );
    assert.ok(res);
    assert.ok(res!.toolsUsed?.includes('get_pilot_evidence_readiness'));
    assert.equal(res!.operationState, 'Completed');
  });
});
