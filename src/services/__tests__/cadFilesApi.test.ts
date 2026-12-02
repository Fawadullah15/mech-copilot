import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchSupportedCadFormatsApi,
  fetchProjectFilesApi,
  fetchFileDetailsApi,
  fetchFileStatusApi,
  fetchFileViewerPayloadApi,
  retryFileProcessingApi,
  deleteProjectFileApi,
  startGeometryAnalysisApi,
  fetchGeometryAnalysesApi,
  cancelGeometryAnalysisApi,
  runDfmInspectionApi,
  fetchDfmInspectionsApi,
  compareDfmInspectionsApi,
  fetchParsedGcodeApi,
  runCamInspectionApi,
  fetchCamInspectionsApi,
} from '../cadFilesApi.ts';

describe('Frontend CAD/CAM Files API Client Tests', () => {
  const originalFetch = global.fetch;

  after(() => {
    global.fetch = originalFetch;
  });

  it('fetches format registry, project files with filters, file details, viewer payload, and handles retry/delete', async () => {
    const calls: string[] = [];
    // @ts-ignore
    global.fetch = async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method || 'GET'} ${url}`);
      if (url.includes('/api/files/formats')) {
        return new Response(JSON.stringify({ formats: [{ code: 'STEP', supportStatus: 'SUPPORTED' }] }));
      }
      if (url.includes('/api/projects/p1/files')) {
        return new Response(JSON.stringify({ files: [{ id: 'f1', originalFilename: 'shaft.step', formatCode: 'STEP' }] }));
      }
      if (url.endsWith('/api/files/f1')) {
        return new Response(JSON.stringify({ file: { id: 'f1' }, jobs: [], result: null }));
      }
      if (url.endsWith('/api/files/f1/status')) {
        return new Response(JSON.stringify({ fileId: 'f1', processingStatus: 'SUPPORTED', latestJob: null }));
      }
      if (url.endsWith('/api/files/f1/viewer')) {
        return new Response(JSON.stringify({ fileId: 'f1', originalFilename: 'shaft.step', payload: { kind: 'mesh', positions: [] } }));
      }
      if (url.endsWith('/api/files/f1/retry')) {
        return new Response(JSON.stringify({ job: { id: 'job-2', status: 'queued' } }));
      }
      if (url.endsWith('/api/files/f1') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ deleted: true }));
      }
      return new Response('{}');
    };

    const formats = await fetchSupportedCadFormatsApi();
    assert.strictEqual(formats[0].code, 'STEP');

    const files = await fetchProjectFilesApi('p1', { formatCategory: 'cad_part' });
    assert.strictEqual(files.length, 1);
    assert.ok(calls.some((c) => c.includes('formatCategory=cad_part')));

    const det = await fetchFileDetailsApi('f1');
    assert.strictEqual(det.file.id, 'f1');

    const st = await fetchFileStatusApi('f1');
    assert.strictEqual(st.processingStatus, 'SUPPORTED');

    const vp = await fetchFileViewerPayloadApi('f1');
    assert.strictEqual(vp.payload.kind, 'mesh');

    const ret = await retryFileProcessingApi('f1');
    assert.strictEqual(ret.job.id, 'job-2');

    await deleteProjectFileApi('f1');
    assert.ok(calls.some((c) => c.startsWith('DELETE ')));
  });

  it('starts geometry analysis, fetches analyses, cancels, runs DFM inspection, and compares revisions', async () => {
    // @ts-ignore
    global.fetch = async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/files/f1/geometry-analysis') && init?.method === 'POST') {
        return new Response(JSON.stringify({ analysis: { id: 'geom-1', status: 'completed', features: [] } }));
      }
      if (url.endsWith('/api/files/f1/geometry-analysis')) {
        return new Response(JSON.stringify({ latestAnalysis: { id: 'geom-1' }, analyses: [{ id: 'geom-1' }] }));
      }
      if (url.endsWith('/api/files/geometry-analysis/geom-1/cancel') && init?.method === 'POST') {
        return new Response(JSON.stringify({ analysis: { id: 'geom-1', status: 'cancelled' } }));
      }
      if (url.endsWith('/api/files/f1/dfm-inspect') && init?.method === 'POST') {
        return new Response(JSON.stringify({ inspection: { id: 'dfm-1', overallOutcome: 'Suitable for selected process', findings: [] } }));
      }
      if (url.endsWith('/api/files/f1/dfm-inspections')) {
        return new Response(JSON.stringify({ latestInspection: { id: 'dfm-1' }, inspections: [{ id: 'dfm-1' }] }));
      }
      if (url.includes('/api/files/dfm-inspections/compare')) {
        return new Response(
          JSON.stringify({
            baseInspection: { id: 'dfm-0' },
            compareInspection: { id: 'dfm-1' },
            deltas: { failCountDelta: -1, warningCountDelta: 0, passCountDelta: 1, featureCountDelta: 0 },
          })
        );
      }
      return new Response('{}');
    };

    const geom = await startGeometryAnalysisApi('f1', { wait: true });
    assert.strictEqual(geom.id, 'geom-1');

    const geomList = await fetchGeometryAnalysesApi('f1');
    assert.strictEqual(geomList.analyses.length, 1);

    const cancelled = await cancelGeometryAnalysisApi('geom-1');
    assert.strictEqual(cancelled.status, 'cancelled');

    const dfm = await runDfmInspectionApi('f1', { targetProcess: '3_axis_milling' });
    assert.strictEqual(dfm.id, 'dfm-1');

    const dfmList = await fetchDfmInspectionsApi('f1');
    assert.strictEqual(dfmList.inspections.length, 1);

    const cmp = await compareDfmInspectionsApi('dfm-0', 'dfm-1');
    assert.strictEqual(cmp.deltas.failCountDelta, -1);
  });

  it('fetches parsed G-code, runs CAM inspection, and lists CAM inspections', async () => {
    // @ts-ignore
    global.fetch = async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/files/g1/gcode/parsed')) {
        return new Response(JSON.stringify({ fileId: 'g1', parseResult: { units: 'mm' }, toolpath: { movements: [] } }));
      }
      if (url.endsWith('/api/files/g1/cam-inspect') && init?.method === 'POST') {
        return new Response(JSON.stringify({ inspection: { id: 'cam-1', overallStatus: 'Ready for simulation', findings: [] } }));
      }
      if (url.endsWith('/api/files/g1/cam-inspections')) {
        return new Response(JSON.stringify({ latestInspection: { id: 'cam-1' }, inspections: [{ id: 'cam-1' }] }));
      }
      return new Response('{}');
    };

    const parsed = await fetchParsedGcodeApi('g1');
    assert.strictEqual(parsed.fileId, 'g1');

    const cam = await runCamInspectionApi('g1', { machineId: 'm1', toolDiameterMm: 10 });
    assert.strictEqual(cam.id, 'cam-1');

    const camList = await fetchCamInspectionsApi('g1');
    assert.strictEqual(camList.inspections.length, 1);
  });
});
