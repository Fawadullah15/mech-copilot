import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { benchmarkApi } from '../benchmarkApi.ts';

describe('Frontend Five-Component Benchmark API Client Tests', () => {
  const originalFetch = global.fetch;

  after(() => {
    global.fetch = originalFetch;
  });

  it('calls campaign, component, reference evidence, comparison, corrective action, and report endpoints accurately', async () => {
    const calls: string[] = [];
    // @ts-ignore
    global.fetch = async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method || 'GET'} ${url}`);
      if (url.endsWith('/api/benchmark/campaigns') && init?.method === 'POST') {
        return new Response(JSON.stringify({ campaign: { id: 'camp-1', campaignCode: 'BM-01' } }));
      }
      if (url.endsWith('/api/benchmark/campaigns')) {
        return new Response(JSON.stringify({ campaigns: [{ id: 'camp-1', campaignCode: 'BM-01' }] }));
      }
      if (url.endsWith('/reference-evidence') && init?.method === 'POST') {
        return new Response(JSON.stringify({ evidence: { id: 'ev-1' } }));
      }
      if (url.endsWith('/corrective-actions') && init?.method === 'POST') {
        return new Response(JSON.stringify({ correctiveAction: { id: 'ca-1' } }));
      }
      if (url.endsWith('/components') && init?.method === 'POST') {
        return new Response(JSON.stringify({ component: { id: 'comp-1', componentCode: 'C-01' } }));
      }
      if (url.endsWith('/run-analysis')) {
        return new Response(JSON.stringify({ component: { id: 'comp-1' }, analysisSnapshot: {} }));
      }
      if (url.endsWith('/compare')) {
        return new Response(JSON.stringify({ component: { id: 'comp-1' }, runVersion: 1, comparisons: [], errorMetricsByUnit: [] }));
      }
      if (url.includes('/reports/generate')) {
        return new Response(JSON.stringify({ report: { id: 'rep-1', reportChecksumSha256: 'abc' } }));
      }
      return new Response('{}');
    };

    const camp = await benchmarkApi.createCampaign({ organizationId: 'org-1', campaignCode: 'BM-01', title: 'Test' });
    assert.equal(camp.id, 'camp-1');

    const camps = await benchmarkApi.listCampaigns();
    assert.equal(camps.length, 1);

    const comp = await benchmarkApi.registerComponent('camp-1', { componentCode: 'C-01', componentCategory: 'rotating_shaft', name: 'Shaft', partNumber: 'P-1' });
    assert.equal(comp.id, 'comp-1');

    const ev = await benchmarkApi.addReferenceEvidence('comp-1', { domain: 'CAD_GEOMETRY', metricKey: 'vol', metricLabel: 'Vol', unit: 'mm3' });
    assert.equal(ev.id, 'ev-1');

    await benchmarkApi.runComponentAnalysis('comp-1');
    const cmp = await benchmarkApi.compareComponent('comp-1');
    assert.equal(cmp.runVersion, 1);

    const ca = await benchmarkApi.createCorrectiveAction('comp-1', { title: 'Fix' });
    assert.equal(ca.id, 'ca-1');

    const rep = await benchmarkApi.generateCampaignReport('camp-1');
    assert.equal(rep.id, 'rep-1');

    assert.equal(calls.length, 8);
  });
});
