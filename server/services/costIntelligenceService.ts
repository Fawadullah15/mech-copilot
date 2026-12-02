import { randomUUID } from 'node:crypto';
import { getDb } from '../db/client.js';
import { manufacturingResourceService } from './manufacturingResourceService.js';
import { resourceService } from './resourceService.js';

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface CostEstimateInput {
  workspaceId?: string;
  workspaceIds?: string[];
  projectId: string;
  componentId?: string | null;
  componentRevision?: string | null;
  processPlanId?: string | null;
  materialId?: string | null;
  machineId?: string | null;
  countryCode?: string;
  targetCurrency?: string;
  quantity: number;
  partMassKg?: number | null;
  stockMassKg?: number | null;
  cycleTimeMinPerPart?: number | null;
  setupTimeMin?: number | null;
  inspectionTimeMinPerPart?: number | null;
  actorUserId: string;
  persist?: boolean;
}

export interface CostEstimateResult {
  estimateId: string;
  countryCode: string;
  currencyCode: string;
  quantity: number;
  isComplete: boolean;
  verificationStatus: 'EXECUTION_SUCCESS' | 'INPUT_INCOMPLETE';
  missingRates: string[];
  expiredRates: string[];
  fixedCosts: {
    setupCost: number | null;
    totalFixedCost: number | null;
  };
  variableCostsPerUnit: {
    rawMaterialCost: number | null;
    materialWasteCost: number | null;
    machineOperatingCost: number | null;
    cuttingToolCost: number | null;
    laborCost: number | null;
    inspectionCost: number | null;
    otherConfiguredCosts: number | null;
    totalVariableCostPerUnit: number | null;
  };
  totals: {
    perUnitCost: number | null;
    totalBatchCost: number | null;
  };
  assumptions: string[];
}

export class CostIntelligenceService {
  /**
   * Calculates raw material, waste, machine, setup, tooling, labor, inspection,
   * and configured auxiliary costs strictly from workspace/regional pricing_rates.
   * Never fabricates missing prices or invents totals when required rates are unconfigured.
   */
  public estimateComponentCost(input: CostEstimateInput): CostEstimateResult {
    const db = getDb();
    const country = (input.countryCode || 'US').toUpperCase();
    const qty = Math.max(1, Math.round(input.quantity || 1));
    const rates = manufacturingResourceService.listPricingRates({
      workspaceIds: input.workspaceIds || [input.workspaceId || 'ws-default', 'ws-default'],
      countryCode: country,
    });

    const nowIso = new Date().toISOString();
    const missingRates: string[] = [];
    const expiredRates: string[] = [];
    const assumptions: string[] = [];

    const findRate = (category: string, fallbackCategory?: string): any | null => {
      const candidates = rates.filter(
        (r) =>
          (r.rateCategory === category || (fallbackCategory && r.rateCategory === fallbackCategory)) &&
          r.amount != null &&
          r.verificationStatus !== 'unconfigured'
      );
      if (candidates.length === 0) return null;
      const chosen = candidates[0];
      if (chosen.isExpired || (chosen.expiryDate && chosen.expiryDate < nowIso.slice(0, 10))) {
        expiredRates.push(`${category} (${chosen.itemLabel} expired ${String(chosen.expiryDate || '').slice(0, 10)})`);
      }
      return chosen;
    };

    const convertIfNeeded = (amount: number, fromCurrency: string, toCurrency: string): number | null => {
      if (fromCurrency === toCurrency) return amount;
      try {
        const res = manufacturingResourceService.convertCurrency({
          amount,
          fromCurrency,
          toCurrency,
          workspaceIds: input.workspaceIds,
        });
        return res.convertedAmount;
      } catch {
        return null;
      }
    };

    const targetCurrency = (
      input.targetCurrency ||
      rates.find((r) => r.currency)?.currency ||
      'USD'
    ).toUpperCase();

    // Load process plan timings if processPlanId supplied
    let cycleMin = input.cycleTimeMinPerPart ?? null;
    let setupMin = input.setupTimeMin ?? null;
    let stockMassKg = input.stockMassKg ?? null;
    let partMassKg = input.partMassKg ?? null;

    if (input.processPlanId) {
      const plan = db.prepare('SELECT * FROM process_plans WHERE id = ?;').get(input.processPlanId) as any;
      if (plan) {
        const timeSummary = plan.time_summary_json ? JSON.parse(plan.time_summary_json) : null;
        if (cycleMin == null && timeSummary?.perPartTotalMin != null) cycleMin = Number(timeSummary.perPartTotalMin);
        if (setupMin == null && timeSummary?.oneTimeSetupMin != null) setupMin = Number(timeSummary.oneTimeSetupMin);
      }
    }

    const matRate = findRate('material');
    const machineRate = findRate('machine_specific') || findRate('machine_milling', 'machine_turning');
    const operatorRate = findRate('labor_operator');
    const setupRate = findRate('labor_setup') || operatorRate;
    const toolingRate = findRate('tooling');
    const inspectionRate = findRate('labor_engineering') || operatorRate;
    const electricityRate = findRate('electricity');

    if (!matRate) missingRates.push(`material rate (${country})`);
    if (!machineRate) missingRates.push(`machine hourly rate (${country})`);
    if (!operatorRate) missingRates.push(`labor_operator rate (${country})`);
    if (cycleMin == null) missingRates.push('cycleTimeMinPerPart');
    if (setupMin == null) missingRates.push('setupTimeMin');
    if (stockMassKg == null && partMassKg == null) missingRates.push('stockMassKg / partMassKg');

    const toTarget = (rateObj: any): number | null => {
      if (!rateObj || rateObj.amount == null) return null;
      const converted = convertIfNeeded(Number(rateObj.amount), rateObj.currency || targetCurrency, targetCurrency);
      if (converted == null) {
        missingRates.push(`exchange rate ${rateObj.currency}->${targetCurrency}`);
      }
      return converted;
    };

    const matPricePerKg = toTarget(matRate);
    const machinePerHr = toTarget(machineRate);
    const operatorPerHr = toTarget(operatorRate);
    const setupPerHr = toTarget(setupRate);
    const toolingPerPart = toTarget(toolingRate);
    const inspectionPerHr = toTarget(inspectionRate);
    const electricityPerKwh = toTarget(electricityRate);

    const effStockKg = stockMassKg ?? (partMassKg != null ? partMassKg * 1.25 : null);
    const effPartKg = partMassKg ?? (effStockKg != null ? effStockKg * 0.8 : null);
    const wasteKg = effStockKg != null && effPartKg != null ? Math.max(0, effStockKg - effPartKg) : null;

    const rawMaterialCost =
      matPricePerKg != null && effPartKg != null ? r2(effPartKg * matPricePerKg) : null;
    const materialWasteCost =
      matPricePerKg != null && wasteKg != null ? r2(wasteKg * matPricePerKg) : null;
    const machineOperatingCost =
      machinePerHr != null && cycleMin != null ? r2((cycleMin / 60) * machinePerHr) : null;
    const laborCost =
      operatorPerHr != null && cycleMin != null ? r2((cycleMin / 60) * operatorPerHr) : null;
    const setupCost =
      setupPerHr != null && setupMin != null
        ? r2((setupMin / 60) * (setupPerHr + (machinePerHr ?? 0)))
        : null;
    const cuttingToolCost = toolingPerPart != null ? r2(toolingPerPart) : 0;
    const inspMin = input.inspectionTimeMinPerPart ?? (cycleMin != null ? Math.max(1.5, cycleMin * 0.1) : null);
    const inspectionCost =
      inspectionPerHr != null && inspMin != null ? r2((inspMin / 60) * inspectionPerHr) : 0;
    const otherConfiguredCosts =
      electricityPerKwh != null && cycleMin != null ? r2((cycleMin / 60) * 6 * electricityPerKwh) : 0;

    if (!toolingRate) assumptions.push('No explicit tooling cost rate configured; cuttingToolCost reported as 0 (excluded).');
    if (input.materialId) {
      const m = resourceService.getMaterialById(input.materialId);
      if (m) assumptions.push(`Material reference: ${m.name} (density ${m.density} kg/m³).`);
    }

    const coreComplete =
      rawMaterialCost != null &&
      materialWasteCost != null &&
      machineOperatingCost != null &&
      laborCost != null &&
      setupCost != null &&
      missingRates.length === 0;

    const totalVariablePerUnit = coreComplete
      ? r2(
          rawMaterialCost! +
            materialWasteCost! +
            machineOperatingCost! +
            laborCost! +
            cuttingToolCost +
            inspectionCost +
            otherConfiguredCosts
        )
      : null;

    const totalBatchCost =
      coreComplete && totalVariablePerUnit != null ? r2(setupCost! + totalVariablePerUnit * qty) : null;
    const perUnitCost = totalBatchCost != null ? r2(totalBatchCost / qty) : null;

    const estimateId = `cost-${randomUUID().slice(0, 12)}`;
    const verificationStatus: 'EXECUTION_SUCCESS' | 'INPUT_INCOMPLETE' =
      coreComplete && expiredRates.length === 0 ? 'EXECUTION_SUCCESS' : 'INPUT_INCOMPLETE';

    const result: CostEstimateResult = {
      estimateId,
      countryCode: country,
      currencyCode: targetCurrency,
      quantity: qty,
      isComplete: coreComplete,
      verificationStatus,
      missingRates: Array.from(new Set(missingRates)),
      expiredRates: Array.from(new Set(expiredRates)),
      fixedCosts: {
        setupCost,
        totalFixedCost: setupCost,
      },
      variableCostsPerUnit: {
        rawMaterialCost,
        materialWasteCost,
        machineOperatingCost,
        cuttingToolCost,
        laborCost,
        inspectionCost,
        otherConfiguredCosts,
        totalVariableCostPerUnit: totalVariablePerUnit,
      },
      totals: {
        perUnitCost,
        totalBatchCost,
      },
      assumptions,
    };

    if (input.persist !== false) {
      db.prepare(
        `INSERT INTO cost_estimates (
          id, workspace_id, project_id, component_id, component_revision, process_plan_id,
          material_id, machine_id, country_code, currency_code, quantity, is_complete,
          missing_rates_json, expired_rates_json, breakdown_json, assumptions_json,
          verification_status, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      ).run(
        estimateId,
        input.workspaceId || 'ws-default',
        input.projectId,
        input.componentId ?? null,
        input.componentRevision ?? null,
        input.processPlanId ?? null,
        input.materialId ?? null,
        input.machineId ?? null,
        country,
        targetCurrency,
        qty,
        coreComplete ? 1 : 0,
        JSON.stringify(result.missingRates),
        JSON.stringify(result.expiredRates),
        JSON.stringify({ fixedCosts: result.fixedCosts, variableCostsPerUnit: result.variableCostsPerUnit, totals: result.totals }),
        JSON.stringify(assumptions),
        verificationStatus,
        input.actorUserId,
        new Date().toISOString()
      );
    }

    return result;
  }

  public compareCostAlternatives(input: {
    base: Omit<CostEstimateInput, 'quantity'>;
    quantities?: number[];
    materialIds?: string[];
    countryCodes?: string[];
  }): { comparisons: Array<{ label: string; estimate: CostEstimateResult }> } {
    const comparisons: Array<{ label: string; estimate: CostEstimateResult }> = [];
    const quantities = input.quantities && input.quantities.length > 0 ? input.quantities : [1, 25, 100];
    for (const q of quantities) {
      const est = this.estimateComponentCost({ ...input.base, quantity: q, persist: false });
      comparisons.push({ label: `Qty ${q} (${est.countryCode})`, estimate: est });
    }
    if (input.materialIds) {
      for (const matId of input.materialIds) {
        const est = this.estimateComponentCost({
          ...input.base,
          materialId: matId,
          quantity: quantities[0],
          persist: false,
        });
        comparisons.push({ label: `Material ${matId} (Qty ${quantities[0]})`, estimate: est });
      }
    }
    if (input.countryCodes) {
      for (const cc of input.countryCodes) {
        const est = this.estimateComponentCost({
          ...input.base,
          countryCode: cc,
          quantity: quantities[0],
          persist: false,
        });
        comparisons.push({ label: `Region ${cc} (Qty ${quantities[0]})`, estimate: est });
      }
    }
    return { comparisons };
  }
}

export const costIntelligenceService = new CostIntelligenceService();
