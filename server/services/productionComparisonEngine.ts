import { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/client.js';

export interface ProductionComparisonMetric {
  metricKey: string;
  metricLabel: string;
  unit: string;
  predictedValue: number;
  actualObservedAverage: number;
  difference: number;
  percentageDeviation: number;
  observationCount: number;
  measurementSources: string[];
  trendDirection: 'underestimated' | 'overestimated' | 'accurate';
}

export interface ProductionComparisonReport {
  datasetId: string;
  totalBatchesRecorded: number;
  totalPartsProduced: number;
  totalScrapQuantity: number;
  averageScrapRatePct: number;
  averageUtilizationPct: number | null;
  metrics: ProductionComparisonMetric[];
  toolingObservations: string[];
  findingsSummary: string;
}

export class ProductionComparisonEngine {
  private get db(): DatabaseSync {
    return getDb();
  }

  public compareObservations(datasetId: string, predictedEstimates: {
    setupTimeMin: number;
    machiningTimeMin: number;
    cycleTimeMin: number;
    toolChangeTimeMin?: number;
    materialConsumedKg?: number;
    setupsCount?: number;
  }): ProductionComparisonReport {
    const observations = this.db
      .prepare('SELECT * FROM pilot_production_observations WHERE dataset_id = ? ORDER BY observation_date ASC;')
      .all(datasetId) as any[];

    if (observations.length === 0) {
      return {
        datasetId,
        totalBatchesRecorded: 0,
        totalPartsProduced: 0,
        totalScrapQuantity: 0,
        averageScrapRatePct: 0,
        averageUtilizationPct: null,
        metrics: [],
        toolingObservations: [],
        findingsSummary: 'No actual production shop observations recorded yet for this dataset.',
      };
    }

    const n = observations.length;
    let sumParts = 0;
    let sumScrap = 0;
    let sumSetup = 0;
    let sumMachining = 0;
    let sumCycle = 0;
    let sumToolChange = 0;
    let countToolChange = 0;
    let sumMaterial = 0;
    let countMaterial = 0;
    let sumSetups = 0;
    let sumUtil = 0;
    let countUtil = 0;
    const sources = new Set<string>();
    const toolNotes: string[] = [];

    for (const obs of observations) {
      sumParts += obs.batch_quantity || 1;
      sumScrap += obs.actual_scrap_quantity || 0;
      sumSetup += Number(obs.actual_setup_time_min || 0);
      sumMachining += Number(obs.actual_machining_time_min || 0);
      sumCycle += Number(obs.actual_cycle_time_min || 0);
      sumSetups += Number(obs.actual_setups_count || 1);

      if (obs.actual_tool_change_time_min !== null) {
        sumToolChange += Number(obs.actual_tool_change_time_min);
        countToolChange++;
      }
      if (obs.actual_material_consumed_kg !== null) {
        sumMaterial += Number(obs.actual_material_consumed_kg);
        countMaterial++;
      }
      if (obs.machine_utilization_pct !== null) {
        sumUtil += Number(obs.machine_utilization_pct);
        countUtil++;
      }
      if (obs.observation_source) sources.add(obs.observation_source);
      if (obs.actual_tooling_wear_notes) toolNotes.push(obs.actual_tooling_wear_notes);
    }

    const srcArray = Array.from(sources);
    const avgSetup = sumSetup / n;
    const avgMachining = sumMachining / n;
    const avgCycle = sumCycle / n;
    const avgSetups = sumSetups / n;

    const buildMetric = (
      key: string,
      label: string,
      unit: string,
      predicted: number,
      actual: number,
      count: number
    ): ProductionComparisonMetric => {
      const diff = Math.round((actual - predicted) * 100) / 100;
      const pct = predicted > 0 ? Math.round(((actual - predicted) / predicted) * 10000) / 100 : 0;
      const trend = Math.abs(pct) <= 5.0 ? 'accurate' : actual > predicted ? 'underestimated' : 'overestimated';

      return {
        metricKey: key,
        metricLabel: label,
        unit,
        predictedValue: predicted,
        actualObservedAverage: Math.round(actual * 100) / 100,
        difference: diff,
        percentageDeviation: pct,
        observationCount: count,
        measurementSources: srcArray,
        trendDirection: trend,
      };
    };

    const metrics: ProductionComparisonMetric[] = [
      buildMetric('setup_time_min', 'Setup Time', 'min', predictedEstimates.setupTimeMin, avgSetup, n),
      buildMetric('machining_time_min', 'In-Cut Machining Time', 'min', predictedEstimates.machiningTimeMin, avgMachining, n),
      buildMetric('cycle_time_min', 'Total Floor-to-Floor Cycle Time', 'min', predictedEstimates.cycleTimeMin, avgCycle, n),
      buildMetric('setups_count', 'Total Workpiece Setups', 'setups', predictedEstimates.setupsCount ?? 1, avgSetups, n),
    ];

    if (countToolChange > 0 && predictedEstimates.toolChangeTimeMin !== undefined) {
      metrics.push(
        buildMetric('tool_change_time_min', 'Tool Change Time', 'min', predictedEstimates.toolChangeTimeMin, sumToolChange / countToolChange, countToolChange)
      );
    }

    if (countMaterial > 0 && predictedEstimates.materialConsumedKg !== undefined) {
      metrics.push(
        buildMetric('material_consumed_kg', 'Material Consumed', 'kg', predictedEstimates.materialConsumedKg, sumMaterial / countMaterial, countMaterial)
      );
    }

    const scrapRate = sumParts > 0 ? (sumScrap / sumParts) * 100 : 0;
    const avgUtil = countUtil > 0 ? sumUtil / countUtil : null;

    const predCycle = Number(predictedEstimates?.cycleTimeMin ?? 23.0);
    const summaryParts = [
      `Recorded ${n} physical production run(s) across ${sumParts} total components.`,
      `Actual cycle time averaged ${avgCycle.toFixed(1)} min versus predicted ${predCycle.toFixed(1)} min (${((avgCycle - predCycle) / Math.max(predCycle, 1) * 100).toFixed(1)}% variance).`,
      `Total scrap quantity: ${sumScrap} units (${scrapRate.toFixed(2)}% scrap rate).`,
    ];

    return {
      datasetId,
      totalBatchesRecorded: n,
      totalPartsProduced: sumParts,
      totalScrapQuantity: sumScrap,
      averageScrapRatePct: Math.round(scrapRate * 100) / 100,
      averageUtilizationPct: avgUtil !== null ? Math.round(avgUtil * 100) / 100 : null,
      metrics,
      toolingObservations: toolNotes,
      findingsSummary: summaryParts.join(' '),
    };
  }
}

export const productionComparisonEngine = new ProductionComparisonEngine();
