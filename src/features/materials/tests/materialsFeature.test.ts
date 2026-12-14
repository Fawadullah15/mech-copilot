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

import {
  basisLabel,
  formatPropertyValue,
  pricingSummary,
  yieldBadge,
  yieldSizeRangeWarning,
} from '../materialUiHelpers.ts';
import type { MaterialPropertyDTO } from '../../../types';

describe('Phase 6 F3 material UI helpers', () => {
  const baseMaterial = (overrides: Partial<Material>): Material => ({
    id: 'm1',
    name: 'Test Steel',
    category: 'Alloy Steel',
    yieldStrength: 740,
    tensileStrength: 930,
    density: 7850,
    elasticModulus: 205,
    poissonsRatio: 0.3,
    costCategory: 'Medium',
    description: '',
    ...overrides,
  });

  it('labels PASS eligibility only from sourced specified minima', () => {
    const pass = baseMaterial({
      completeness: {
        availableProperties: ['yield_strength'],
        missingProperties: [],
        notApplicableProperties: [],
        yieldPassEligible: true,
        yieldBasis: 'minimum_specified',
        yieldProvenanceTier: 'manufacturer',
        shaftBlockers: [],
      },
    });
    assert.equal(yieldBadge(pass).tone, 'pass');

    const preliminary = baseMaterial({
      completeness: {
        availableProperties: ['yield_strength'],
        missingProperties: [],
        notApplicableProperties: [],
        yieldPassEligible: false,
        yieldBasis: 'typical',
        yieldProvenanceTier: 'manufacturer',
        shaftBlockers: [],
      },
    });
    assert.equal(yieldBadge(preliminary).tone, 'preliminary');

    const grayIron = baseMaterial({
      yieldStrength: null,
      completeness: {
        availableProperties: ['tensile_strength'],
        missingProperties: [],
        notApplicableProperties: ['yield_strength'],
        yieldPassEligible: false,
        yieldBasis: 'not_applicable',
        yieldProvenanceTier: 'verified',
        shaftBlockers: ['Yield strength is not applicable'],
      },
    });
    assert.equal(yieldBadge(grayIron).label, 'No yield (n/a)');
  });

  it('warns when the shaft diameter is outside the sourced yield size range', () => {
    const yieldProp: MaterialPropertyDTO = {
      id: 'p1',
      materialId: 'm1',
      propertyKey: 'yield_strength',
      label: 'Yield strength',
      value: 190,
      valueMin: null,
      valueMax: null,
      designValue: 190,
      unit: 'MPa',
      basis: 'minimum_specified',
      provenanceTier: 'verified',
      sourceId: 's1',
      source: null,
      conditionLabel: 'Annealed',
      productForm: 'bar',
      sizeRange: '≤160 mm',
      temperatureC: null,
      isDesignBasis: true,
      revision: 1,
      notes: null,
    };
    const material = baseMaterial({ properties: [yieldProp] });
    assert.equal(yieldSizeRangeWarning(material, 45), null);
    assert.match(yieldSizeRangeWarning(material, 200) || '', /outside the sourced yield size range/);
    assert.equal(yieldSizeRangeWarning(material, null), null);
  });

  it('formats property values with basis and never invents missing values', () => {
    const rangeProp: MaterialPropertyDTO = {
      id: 'p2',
      materialId: 'm1',
      propertyKey: 'yield_strength',
      label: 'Yield strength',
      value: null,
      valueMin: 340,
      valueMax: 610,
      designValue: null,
      unit: 'MPa',
      basis: 'range',
      provenanceTier: 'manufacturer',
      sourceId: 's1',
      source: null,
      conditionLabel: null,
      productForm: null,
      sizeRange: null,
      temperatureC: null,
      isDesignBasis: false,
      revision: 1,
      notes: null,
    };
    assert.equal(formatPropertyValue(rangeProp), '340–610 MPa (range)');
    assert.equal(basisLabel('minimum_specified'), 'specified minimum');
    const missing = { ...rangeProp, basis: 'typical' as const, valueMin: null, valueMax: null };
    assert.equal(formatPropertyValue(missing), 'Unavailable');
  });

  it('reports pricing as unavailable without dated quotations', () => {
    assert.equal(pricingSummary(undefined).status, 'unavailable');
    assert.equal(pricingSummary([]).status, 'unavailable');
    const quoted = pricingSummary([
      {
        id: 'pr1',
        materialId: 'm1',
        amount: 450,
        currency: 'PKR',
        priceUnit: 'per_kg',
        supplier: 'Lahore Steel Traders',
        location: 'Lahore',
        sourceId: null,
        quotationDate: '2026-12-01',
        productForm: 'round bar',
        availabilityStatus: 'available',
        notes: null,
      },
    ]);
    assert.equal(quoted.status, 'quoted');
    assert.match(quoted.label, /PKR 450 \/kg/);
    assert.match(quoted.label, /2026-12-01/);
  });
});
