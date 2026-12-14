import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateShaftCadModelApi,
  fetchProjectCadModelsApi,
  fetchCadModelByIdApi,
  downloadCadModelStepApi,
  downloadCadModelStlApi,
} from '../cadModelsApi.ts';

describe('Frontend Parametric CAD Models API Client Tests', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('calls generate, list, get, and STEP download endpoints and surfaces structured INPUT_INCOMPLETE errors', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      calls.push({ url, method });

      if (url.endsWith('/cad/generate') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.geometrySpec?.sections?.length) {
          return new Response(
            JSON.stringify({ code: 'INPUT_INCOMPLETE', error: 'Sections missing', missingFields: [{ field: 'sections' }] }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ id: 'cad-1', revisionCode: 'CAD-REV-1', validationStatus: 'VALIDATED' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/cad-models')) {
        return new Response(
          JSON.stringify({ count: 1, models: [{ id: 'cad-1', revisionCode: 'CAD-REV-1' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/cad-models/cad-1')) {
        return new Response(
          JSON.stringify({ id: 'cad-1', revisionCode: 'CAD-REV-1', tessellationPayload: { kind: 'mesh', positions: [0, 0, 0] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/cad-models/cad-1/step')) {
        return new Response('ISO-10303-21;\nEND-ISO-10303-21;', {
          status: 200,
          headers: { 'Content-Type': 'application/step', 'X-Content-Checksum': 'abc123' },
        });
      }

      if (url.endsWith('/cad-models/cad-1/stl')) {
        return new Response('solid shaft\nendsolid shaft', {
          status: 200,
          headers: { 'Content-Type': 'model/stl', 'X-Content-Checksum': 'def456' },
        });
      }

      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        generateShaftCadModelApi('proj-1', {
          analysisRunId: 'anl-1',
          geometrySpec: { geometryType: 'solid_shaft', unit: 'mm', sections: [], sourceAnalysisRunId: 'anl-1' },
        }),
      (err: any) => err.code === 'INPUT_INCOMPLETE'
    );

    const created = await generateShaftCadModelApi('proj-1', {
      analysisRunId: 'anl-1',
      geometrySpec: {
        geometryType: 'solid_shaft',
        unit: 'mm',
        sections: [{ diameterMm: 50, lengthMm: 200, provenance: 'USER_PROVIDED' }],
        sourceAnalysisRunId: 'anl-1',
      },
    });
    assert.strictEqual(created.id, 'cad-1');

    const list = await fetchProjectCadModelsApi('proj-1');
    assert.strictEqual(list.length, 1);

    const detail = await fetchCadModelByIdApi('proj-1', 'cad-1');
    assert.strictEqual(detail.tessellationPayload?.kind, 'mesh');

    const step = await downloadCadModelStepApi('proj-1', 'cad-1', 'shaft.step');
    assert.strictEqual(step.checksum, 'abc123');
    assert.ok((await step.blob.text()).includes('ISO-10303-21;'));

    const stl = await downloadCadModelStlApi('proj-1', 'cad-1', 'shaft.stl');
    assert.strictEqual(stl.checksum, 'def456');
    assert.ok((await stl.blob.text()).includes('solid shaft'));
    assert.strictEqual(calls.length, 6);
  });
});
