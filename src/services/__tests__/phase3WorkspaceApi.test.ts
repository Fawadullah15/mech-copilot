import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateProjectReportApi } from '../workspaceApi';

describe('Phase 3 Frontend Workspace Report API Client', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    (globalThis as any).localStorage = {
      getItem: () => 'test-token',
      setItem: () => {},
      removeItem: () => {},
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('generateProjectReportApi sends explicit analysisRunId in POST body', async () => {
    let capturedUrl = '';
    let capturedBody: any = null;

    globalThis.fetch = (async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          id: 'rpt-test-1',
          projectId: 'proj-1',
          analysisRunId: 'anl-123',
          reportName: 'Test Report',
          reportType: 'PDF_ENGINEERING',
          reportNumber: 'RPT-1-V1',
          version: 1,
          fileId: 'file-pdf',
          jsonFileId: 'file-json',
          checksum: 'abc',
          generationStatus: 'completed',
          aiAssisted: false,
          generatedBy: 'user-1',
          generatedAt: new Date().toISOString(),
          downloadUrl: '/api/projects/proj-1/reports/rpt-test-1/download',
          resultsSnapshot: {},
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }) as any;

    const rpt = await generateProjectReportApi('proj-1', 'anl-123');
    assert.ok(capturedUrl.endsWith('/api/projects/proj-1/reports'));
    assert.deepStrictEqual(capturedBody, { analysisRunId: 'anl-123' });
    assert.strictEqual(rpt.id, 'rpt-test-1');
  });
});
