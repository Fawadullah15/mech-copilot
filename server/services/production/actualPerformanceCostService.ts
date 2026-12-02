import { getDb } from '../../db/client.js';
import { manufacturingResourceService } from '../manufacturingResourceService.js';
import { manufacturingJobService } from './manufacturingJobService.js';

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export class ActualPerformanceCostService {
  /**
   * Compares estimated vs actual production performance & costs strictly from persisted
   * cost_estimates, execution logs, material allocations, and configured pricing_rates.
   * Never manufactures actual costs when execution logs or rates are missing.
   */
  public evaluateJobPerformanceAndActualCost(
    jobId: string,
    countryCode = 'US',
    workspaceIds?: string[]
  ): any {
    const job = manufacturingJobService.getJobById(jobId, workspaceIds);
    const db = getDb();
    const country = countryCode.toUpperCase();

    const est = job.cost_estimate_id
      ? (db.prepare('SELECT * FROM cost_estimates WHERE id = ?;').get(job.cost_estimate_id) as any)
      : (db
          .prepare('SELECT * FROM cost_estimates WHERE project_id = ? ORDER BY created_at DESC LIMIT 1;')
          .get(job.project_id) as any);
    const estBreakdown = est?.breakdown_json ? JSON.parse(est.breakdown_json) : null;

    const rates = manufacturingResourceService.listPricingRates({
      workspaceIds: workspaceIds || [job.workspace_id, 'ws-default'],
      countryCode: country,
    });
    const findRateVal = (cat: string, fallback?: string): number | null => {
      const r = rates.find(
        (x) => (x.rateCategory === cat || (fallback && x.rateCategory === fallback)) && x.amount != null && x.verificationStatus !== 'unconfigured'
      );
      return r ? Number(r.amount) : null;
    };

    const matRateKg = findRateVal('material');
    const machineRateHr = findRateVal('machine_specific') || findRateVal('machine_milling', 'machine_turning');
    const operatorRateHr = findRateVal('labor_operator');

    const logs = job.executions || [];
    const allocs = job.materialAllocations || [];
    const toolUsage = db.prepare('SELECT * FROM tool_usage_records WHERE job_id = ?;').all(jobId) as any[];
    const ncrs = db.prepare('SELECT * FROM nonconformance_reports WHERE job_id = ?;').all(jobId) as any[];

    const missingData: string[] = [];
    if (logs.length === 0) missingData.push('recorded production_execution_logs');
    if (allocs.length === 0) missingData.push('material_batch_allocations');
    if (matRateKg == null) missingData.push(`configured material rate (${country})`);
    if (machineRateHr == null) missingData.push(`configured machine hourly rate (${country})`);
    if (operatorRateHr == null) missingData.push(`configured labor_operator rate (${country})`);

    const actualCompleted = logs.reduce((s: number, l: any) => s + Number(l.qty_completed || 0), 0);
    const actualRejected = logs.reduce((s: number, l: any) => s + Number(l.qty_rejected || 0), 0);
    const actualReworked = logs.reduce((s: number, l: any) => s + Number(l.qty_reworked || 0), 0);
    const actualSetupMin = logs.reduce((s: number, l: any) => s + Number(l.recorded_setup_time_min || 0), 0);
    const actualMachiningMin = logs.reduce((s: number, l: any) => s + Number(l.recorded_cycle_time_min || 0), 0);
    const actualDowntimeMin = logs.reduce((s: number, l: any) => s + Number(l.downtime_min || 0), 0);

    const actualConsumedKg = allocs.reduce((s: number, a: any) => s + Number(a.consumed_qty || 0), 0);
    const actualScrappedKg = allocs.reduce((s: number, a: any) => s + Number(a.scrapped_qty || 0), 0);
    const totalIssuedKg = allocs.reduce((s: number, a: any) => s + Number(a.issued_qty || 0), 0);

    const completionRatePct = job.batch_quantity > 0 ? r2((actualCompleted / job.batch_quantity) * 100) : 0;
    const totalProcessed = actualCompleted + actualRejected;
    const scrapRatePct = totalProcessed > 0 ? r2((actualRejected / totalProcessed) * 100) : 0;
    const reworkRatePct = totalProcessed > 0 ? r2((actualReworked / totalProcessed) * 100) : 0;
    const materialUtilizationPct =
      totalIssuedKg > 0 ? r2((Math.max(0, actualConsumedKg - actualScrappedKg) / totalIssuedKg) * 100) : null;

    const isActualCostComplete = missingData.length === 0 && actualCompleted > 0;

    let actualCosts: any = null;
    if (isActualCostComplete) {
      const rawMaterialCost = r2(actualConsumedKg * matRateKg!);
      const materialWasteCost = r2(actualScrappedKg * matRateKg!);
      const setupCost = r2((actualSetupMin / 60) * (operatorRateHr! + machineRateHr!));
      const machineOperatingCost = r2((actualMachiningMin / 60) * machineRateHr!);
      const laborCost = r2(((actualMachiningMin + actualDowntimeMin) / 60) * operatorRateHr!);
      const downtimeCost = r2((actualDowntimeMin / 60) * (machineRateHr! + operatorRateHr!));
      const totalBatchCost = r2(rawMaterialCost + materialWasteCost + setupCost + machineOperatingCost + laborCost + downtimeCost);
      const perUnitCost = r2(totalBatchCost / actualCompleted);
      actualCosts = {
        rawMaterialCost,
        materialWasteCost,
        setupCost,
        machineOperatingCost,
        laborCost,
        downtimeCost,
        toolReplacementsRecorded: toolUsage.filter((t) => t.event_type === 'REPLACED' || t.event_type === 'FAILURE').length,
        openNcrsCount: ncrs.filter((n) => n.status !== 'CLOSED').length,
        totalBatchCost,
        perUnitCost,
      };
    }

    const estimatedTotal = estBreakdown?.totals?.totalBatchCost ?? job.estimated_cost_total ?? null;
    const estimatedUnit = estBreakdown?.totals?.perUnitCost ?? null;
    const costVariance =
      actualCosts && estimatedTotal != null ? r2(actualCosts.totalBatchCost - Number(estimatedTotal)) : null;

    return {
      jobId: job.id,
      jobNumber: job.job_number,
      countryCode: country,
      isComplete: isActualCostComplete,
      verificationStatus: isActualCostComplete ? 'EXECUTION_SUCCESS' : 'INPUT_INCOMPLETE',
      missingData,
      performanceMetrics: {
        batchQuantity: job.batch_quantity,
        actualCompleted,
        actualRejected,
        actualReworked,
        completionRatePct,
        scrapRatePct,
        reworkRatePct,
        materialUtilizationPct,
        actualSetupMin,
        actualMachiningMin,
        actualDowntimeMin,
      },
      estimated: {
        perUnitCost: estimatedUnit,
        totalBatchCost: estimatedTotal,
      },
      actual: actualCosts,
      variance: {
        totalBatchCostVariance: costVariance,
        unitCostVariance:
          actualCosts && estimatedUnit != null ? r2(actualCosts.perUnitCost - Number(estimatedUnit)) : null,
      },
    };
  }
}

export const actualPerformanceCostService = new ActualPerformanceCostService();
