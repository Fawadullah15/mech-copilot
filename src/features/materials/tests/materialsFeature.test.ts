import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { filterMaterialsList } from '../hooks/useMaterialsCatalog.ts';
import {
  fetchProjectMaterialSelectionApi,
  selectProjectMaterialApi,
} from '../services/materialsApi.ts';
import type { Material } from '../../../types';

const SAMPLE_MATERIALS: Material[] = [
  {
    id: 'aisi-4140',
    name: 'AISI 4140 Alloy Steel',
    category: 'Alloy Steel',
    designation: 'G41400',
    standardDesignation: 'ASTM A29',
    specification: 'ASTM A29 / A322',
    yieldStrength: 655,
    tensileStrength: 1020,
    elasticModulus: 205,
    density: 7850,
    poissonsRatio: 0.29,
    costCategory: 'Medium',
    description: 'Chromium-molybdenum alloy steel.',
    isoMaterialGroup: 'P',
    verificationStatus: 'unverified',
    resourceOrigin: 'system',
  },
  {
    id: 'ti-6al-4v-cert',
    name: 'Ti-6Al-4V Grade 5',
    category: 'Titanium Alloy',
    designation: 'R56400',
    standardDesignation: 'AMS 4928',
    specification: 'AMS 4928',
    yieldStrength: 880,
    tensileStrength: 950,
    elasticModulus: 113.8,
    density: 4430,
    poissonsRatio: 0.34,
    costCategory: 'Very High',
    description: 'Certified aerospace titanium alloy.',
    isoMaterialGroup: 'S',
    verificationStatus: 'verified',
    resourceOrigin: 'user',
  },
];

describe('Materials Feature — Search, Filtering & Project Material API', () => {
  it('filters by name, designation, standard, category, ISO group, and verification status', () => {
    assert.strictEqual(
      filterMaterialsList(SAMPLE_MATERIALS, {
        searchQuery: 'G41400',
        category: 'All',
        isoGroup: 'All',
        verificationFilter: 'all',
      }).length,
      1
    );

    assert.strictEqual(
      filterMaterialsList(SAMPLE_MATERIALS, {
        searchQuery: 'AMS 4928',
        category: 'Titanium Alloy',
        isoGroup: 'S',
        verificationFilter: 'verified',
      })[0]?.id,
      'ti-6al-4v-cert'
    );

    assert.strictEqual(
      filterMaterialsList(SAMPLE_MATERIALS, {
        searchQuery: '',
        category: 'All',
        isoGroup: 'P',
        verificationFilter: 'verified',
      }).length,
      0
    );
  });

  it('calls GET and POST /api/projects/:id/material and surfaces server errors honestly', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, init) => {
        if (String(url).includes('/api/projects/proj-1/material') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              selection: {
                id: 'pmat-1',
                projectId: 'proj-1',
                materialId: 'aisi-4140',
                materialName: 'AISI 4140 Alloy Steel',
                verificationStatus: 'unverified',
                materialSnapshot: { id: 'aisi-4140', yieldStrength: 655 },
                selectedBy: 'user-1',
                selectedAt: '2026-12-10T00:00:00Z',
              },
              material: SAMPLE_MATERIALS[0],
              updatedParameters: { materialId: 'aisi-4140' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: 'Project not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const saved = await selectProjectMaterialApi('proj-1', 'aisi-4140');
      assert.strictEqual(saved.selection.materialId, 'aisi-4140');
      assert.strictEqual(saved.selection.verificationStatus, 'unverified');

      await assert.rejects(() => fetchProjectMaterialSelectionApi('proj-missing'), /Project not found/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
