import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMissingMetric,
  filterMachinesList,
  filterCuttingToolsList,
  parsePricingCsvImport,
  fetchMaterialsApi,
  createMaterialApi,
  fetchMachinesApi,
  fetchCuttingToolsApi,
  fetchCuttingParametersApi,
  upsertPricingRateApi,
  importPricingRatesApi,
  convertCurrencyApi,
  type CncMachineDTO,
  type CuttingToolDTO,
} from '../resourceApi.ts';

describe('Frontend Manufacturing Resource API Client & Helpers Tests', () => {
  const originalFetch = global.fetch;

  after(() => {
    global.fetch = originalFetch;
  });

  describe('Pure Helpers (Missing Data Formatting, Filtering, CSV Parsing)', () => {
    it('formatMissingMetric renders explicit "Not specified" instead of fabricated numbers', () => {
      assert.strictEqual(formatMissingMetric(null, 'HB'), 'Not specified');
      assert.strictEqual(formatMissingMetric(undefined, 'W/m·K'), 'Not specified');
      assert.strictEqual(formatMissingMetric(Number.NaN, 'MPa'), 'Not specified');
      assert.strictEqual(formatMissingMetric(42.7, 'W/m·K', 1), '42.7 W/m·K');
      assert.strictEqual(formatMissingMetric(240, 'HB'), '240 HB');
    });

    it('filterMachinesList filters by category, search query, minPowerKw, and archive state', () => {
      const machines: CncMachineDTO[] = [
        {
          id: 'm1',
          workspaceId: null,
          manufacturer: 'Haas',
          model: 'VF-2',
          machineCategory: '3_AXIS_VMC',
          controlledAxes: 3,
          description: '3-axis vertical milling center',
          controlSystem: 'Haas NGC',
          maxWorkpieceLengthMm: 762,
          maxWorkpieceWidthMm: 406,
          maxWorkpieceHeightMm: 508,
          xTravelMm: 762,
          yTravelMm: 406,
          zTravelMm: 508,
          maxTurningDiameterMm: null,
          maxTurningLengthMm: null,
          tableLengthMm: 914,
          tableWidthMm: 356,
          maxWorkpieceWeightKg: 1361,
          spindleSpeedMinRpm: 50,
          spindleSpeedMaxRpm: 8100,
          maxSpindlePowerKw: 22.4,
          continuousSpindlePowerKw: 15,
          maxSpindleTorqueNm: 122,
          toolChangerCapacity: 20,
          maxFeedRateMmMin: 16500,
          rapidTraverseXMmMin: 25400,
          rapidTraverseYMmMin: 25400,
          rapidTraverseZMmMin: 25400,
          workholdingCompatibility: [],
          coolantSystems: [],
          countryCode: null,
          machineHourRateAmount: null,
          machineHourRateCurrency: null,
          machineStatus: 'active',
          isArchived: false,
          sourceId: null,
          sourceType: 'manufacturer_spec',
          verificationStatus: 'verified',
          resourceOrigin: 'system',
          source: null,
        },
        {
          id: 'm2',
          workspaceId: 'ws-default',
          manufacturer: 'Haas',
          model: 'ST-20',
          machineCategory: '2_AXIS_LATHE',
          controlledAxes: 2,
          description: '2-axis CNC lathe',
          controlSystem: 'Haas NGC',
          maxWorkpieceLengthMm: null,
          maxWorkpieceWidthMm: null,
          maxWorkpieceHeightMm: null,
          xTravelMm: 213,
          yTravelMm: null,
          zTravelMm: 572,
          maxTurningDiameterMm: 298,
          maxTurningLengthMm: 572,
          tableLengthMm: null,
          tableWidthMm: null,
          maxWorkpieceWeightKg: 300,
          spindleSpeedMinRpm: 50,
          spindleSpeedMaxRpm: 4000,
          maxSpindlePowerKw: 14.9,
          continuousSpindlePowerKw: 11,
          maxSpindleTorqueNm: 203,
          toolChangerCapacity: 12,
          maxFeedRateMmMin: 10000,
          rapidTraverseXMmMin: 24000,
          rapidTraverseYMmMin: null,
          rapidTraverseZMmMin: 24000,
          workholdingCompatibility: [],
          coolantSystems: [],
          countryCode: null,
          machineHourRateAmount: null,
          machineHourRateCurrency: null,
          machineStatus: 'archived',
          isArchived: true,
          sourceId: null,
          sourceType: 'engineer_entered',
          verificationStatus: 'verified',
          resourceOrigin: 'user',
          source: null,
        },
      ];

      assert.strictEqual(filterMachinesList(machines, {}).length, 1);
      assert.strictEqual(filterMachinesList(machines, { showArchived: true }).length, 2);
      assert.strictEqual(filterMachinesList(machines, { category: '3_AXIS_VMC', minPowerKw: 20 }).length, 1);
      assert.strictEqual(filterMachinesList(machines, { minPowerKw: 30 }).length, 0);
    });

    it('filterCuttingToolsList filters by toolFamily and ISO compatibility', () => {
      const tools: CuttingToolDTO[] = [
        {
          id: 't1',
          workspaceId: null,
          manufacturer: 'Sandvik',
          model: 'CoroMill Plura',
          toolType: 'flat_end_mill',
          toolFamily: 'milling',
          isIndexableInsert: false,
          holderId: null,
          holder: null,
          insertIsoDesignation: null,
          cuttingMaterial: 'Carbide',
          substrate: null,
          coating: 'AlTiN',
          diameterMm: 12,
          fluteCount: 4,
          cuttingLengthMm: 26,
          overallLengthMm: 75,
          shankDiameterMm: 12,
          noseRadiusMm: null,
          maxRpm: 18000,
          recommendedApplication: null,
          compatibleIsoGroups: ['P', 'M'],
          recCuttingSpeedMinMMin: 120,
          recCuttingSpeedMaxMMin: 210,
          recFeedMin: 0.04,
          recFeedMax: 0.08,
          feedUnit: 'mm/tooth',
          expectedToolLifeMin: 60,
          toolLifeConditions: null,
          sourceId: null,
          sourceType: 'standard_derived',
          verificationStatus: 'verified',
          revisionDate: null,
          resourceOrigin: 'system',
          isArchived: false,
          source: null,
        },
      ];

      assert.strictEqual(filterCuttingToolsList(tools, { toolFamily: 'milling', isoGroup: 'P' }).length, 1);
      assert.strictEqual(filterCuttingToolsList(tools, { isoGroup: 'N' }).length, 0);
    });

    it('parsePricingCsvImport parses valid rates + explicit unconfigured nulls and reports invalid lines', () => {
      const okCsv = [
        'rateCategory,itemKey,itemLabel,amount,unit,notes',
        'material,mat-aisi-4140,AISI 4140 Steel,640,kg,Verified quote',
        'electricity,utility-kwh,Grid Power,unconfigured,kWh,Pending bill',
      ].join('\n');
      const okRes = parsePricingCsvImport(okCsv);
      assert.strictEqual(okRes.errors.length, 0);
      assert.strictEqual(okRes.items.length, 2);
      assert.strictEqual(okRes.items[0].amount, 640);
      assert.strictEqual(okRes.items[1].amount, null);

      const badRes = parsePricingCsvImport('unknown_cat,bad-key,Label,-50,kg');
      assert.ok(badRes.errors.length >= 1);
    });
  });

  describe('HTTP Client Contracts', () => {
    it('fetchMaterialsApi sends filter query parameters cleanly', async () => {
      let calledUrl = '';
      // @ts-ignore
      global.fetch = async (url: string) => {
        calledUrl = url;
        return new Response(JSON.stringify({ count: 1, materials: [{ id: 'aisi-4140', name: 'AISI 4140' }] }));
      };

      const res = await fetchMaterialsApi({ search: '4140', isoGroup: 'P' });
      assert.ok(calledUrl.includes('/api/resources/materials?'));
      assert.ok(calledUrl.includes('isoGroup=P'));
      assert.strictEqual(res[0].id, 'aisi-4140');
    });

    it('createMaterialApi and convertCurrencyApi handle payloads and errors cleanly', async () => {
      let lastMethod = '';
      // @ts-ignore
      global.fetch = async (_url: string, init?: RequestInit) => {
        lastMethod = init?.method || 'GET';
        return new Response(
          JSON.stringify({ id: 'mat-custom', name: 'Custom Grade', yieldStrength: 500 }),
          { status: 201 }
        );
      };

      const mat = await createMaterialApi({ name: 'Custom Grade', category: 'Steel', yieldStrength: 500, tensileStrength: 700, elasticModulus: 205, density: 7850 });
      assert.strictEqual(lastMethod, 'POST');
      assert.strictEqual(mat.id, 'mat-custom');

      // Test RBAC 403 surface cleanly
      // @ts-ignore
      global.fetch = async () =>
        new Response(JSON.stringify({ error: 'Forbidden: requires role [owner, administrator]' }), { status: 403 });

      await assert.rejects(
        () =>
          upsertPricingRateApi({
            countryCode: 'PK',
            rateCategory: 'electricity',
            itemKey: 'utility-industrial-kwh',
            itemLabel: 'Grid Power',
            amount: 45,
            unit: 'kWh',
          }),
        /Forbidden/
      );

      // Test other client wrappers execute without runtime issues
      // @ts-ignore
      global.fetch = async (url: string) => {
        if (url.includes('/machines')) return new Response(JSON.stringify({ machines: [] }));
        if (url.includes('/tools')) return new Response(JSON.stringify({ tools: [] }));
        if (url.includes('/cutting-parameters')) return new Response(JSON.stringify({ parameters: [] }));
        if (url.includes('/pricing/import')) return new Response(JSON.stringify({ importedCount: 1, countryCode: 'PK', rates: [] }));
        if (url.includes('/exchange-rates/convert')) {
          return new Response(
            JSON.stringify({
              converted: false,
              amount: 100,
              fromCurrency: 'USD',
              toCurrency: 'PKR',
              convertedAmount: null,
              rate: null,
              effectiveDate: null,
              verificationStatus: 'unconfigured',
            })
          );
        }
        return new Response('{}');
      };

      assert.deepStrictEqual(await fetchMachinesApi(), []);
      assert.deepStrictEqual(await fetchCuttingToolsApi(), []);
      assert.deepStrictEqual(await fetchCuttingParametersApi(), []);
      const imp = await importPricingRatesApi({
        countryCode: 'PK',
        items: [{ rateCategory: 'material', itemKey: 'mat-aisi-4140', amount: 640, unit: 'kg' }],
      });
      assert.strictEqual(imp.importedCount, 1);
      const conv = await convertCurrencyApi(100, 'USD', 'PKR');
      assert.strictEqual(conv.converted, false);
    });
  });
});
