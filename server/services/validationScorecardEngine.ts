import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/client.js';

export type ValidationDiscipline =
  | 'CAD_GEOMETRY'
  | 'DFM_INSPECTION'
  | 'CUTTING_PHYSICS'
  | 'PROCESS_PLANNING'
  | 'CAM_INSPECTION'
  | 'CNC_SIMULATION'
  | 'MACHINING_STABILITY';

export type ScorecardStatus =
  | 'PASS'
  | 'PASS_WITH_LIMITATIONS'
  | 'FAIL'
  | 'NEEDS_ENGINEER_REVIEW'
  | 'NOT_TESTED'
  | 'INSUFFICIENT_DATA';

export interface ValidationRecordInput {
  datasetId: string;
  discipline: ValidationDiscipline;
  parameterKey: string;
  parameterName: string;
  unit: string;
  predictedValue?: number | null;
  predictedText?: string | null;
  referenceValue?: number | null;
  referenceText?: string | null;
  referenceSource: string;
  referenceDocument?: string | null;
  measurementProcedure?: string | null;
  measurementUncertainty?: number | null;
  toleranceLimitMin?: number | null;
  toleranceLimitMax?: number | null;
  acceptanceTolerancePct?: number | null;
  engineerAssessment?: string | null;
  evaluatedBy: string;
}

export interface ValidationScorecardEntry {
  id: string;
  datasetId: string;
  discipline: ValidationDiscipline;
  parameterKey: string;
  parameterName: string;
  unit: string;
  predictedValue: number | null;
  predictedText: string | null;
  referenceValue: number | null;
  referenceText: string | null;
  absoluteDifference: number | null;
  percentageDifference: number | null;
  referenceSource: string;
  referenceDocument: string | null;
  measurementProcedure: string | null;
  measurementUncertainty: number | null;
  toleranceLimitMin: number | null;
  toleranceLimitMax: number | null;
  status: ScorecardStatus;
  engineerAssessment: string | null;
  evaluatedBy: string;
  evaluatedAt: string;
}

export interface DisciplineScorecardSummary {
  discipline: ValidationDiscipline;
  totalChecks: number;
  passCount: number;
  passWithLimitationsCount: number;
  failCount: number;
  reviewCount: number;
  insufficientDataCount: number;
  statusSummary: ScorecardStatus;
  records: ValidationScorecardEntry[];
}

export class ValidationScorecardEngine {
  private get db(): DatabaseSync {
    return getDb();
  }

  /**
   * Deterministically evaluates predicted vs reference engineering metrics.
   */
  public evaluateRecord(input: ValidationRecordInput): ValidationScorecardEntry {
    const id = `vrec-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    let absDiff: number | null = null;
    let pctDiff: number | null = null;
    let status: ScorecardStatus = 'NOT_TESTED';

    if (input.referenceValue === null || input.referenceValue === undefined) {
      if (input.referenceText) {
        status =
          input.predictedText?.toLowerCase() === input.referenceText.toLowerCase()
            ? 'PASS'
            : 'NEEDS_ENGINEER_REVIEW';
      } else {
        status = 'INSUFFICIENT_DATA';
      }
    } else if (input.predictedValue === null || input.predictedValue === undefined) {
      status = 'INSUFFICIENT_DATA';
    } else {
      absDiff = Math.round(Math.abs(input.predictedValue - input.referenceValue) * 10000) / 10000;
      if (input.referenceValue !== 0) {
        pctDiff = Math.round((absDiff / Math.abs(input.referenceValue)) * 10000) / 100;
      } else {
        pctDiff = absDiff === 0 ? 0 : 100.0;
      }

      const tolPct = input.acceptanceTolerancePct ?? 5.0; // default 5% tolerance
      const minTol = input.toleranceLimitMin ?? (input.referenceValue - Math.abs(input.referenceValue * (tolPct / 100)));
      const maxTol = input.toleranceLimitMax ?? (input.referenceValue + Math.abs(input.referenceValue * (tolPct / 100)));

      if (input.predictedValue >= minTol && input.predictedValue <= maxTol) {
        if (pctDiff !== null && pctDiff <= tolPct * 0.5) {
          status = 'PASS';
        } else {
          status = 'PASS_WITH_LIMITATIONS';
        }
      } else if (pctDiff !== null && pctDiff <= tolPct * 2.0) {
        status = 'NEEDS_ENGINEER_REVIEW';
      } else {
        status = 'FAIL';
      }
    }

    this.db
      .prepare(
        `INSERT INTO pilot_validation_records (
          id, dataset_id, discipline, parameter_key, parameter_name, unit,
          predicted_value, predicted_text, reference_value, reference_text,
          absolute_difference, percentage_difference, reference_source, reference_document,
          measurement_procedure, measurement_uncertainty, tolerance_limit_min,
          tolerance_limit_max, status, engineer_assessment, evaluated_by, evaluated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.datasetId,
        input.discipline,
        input.parameterKey,
        input.parameterName,
        input.unit,
        input.predictedValue ?? null,
        input.predictedText || null,
        input.referenceValue ?? null,
        input.referenceText || null,
        absDiff,
        pctDiff,
        input.referenceSource,
        input.referenceDocument || null,
        input.measurementProcedure || null,
        input.measurementUncertainty ?? null,
        input.toleranceLimitMin ?? null,
        input.toleranceLimitMax ?? null,
        status,
        input.engineerAssessment || null,
        input.evaluatedBy,
        now
      );

    return {
      id,
      datasetId: input.datasetId,
      discipline: input.discipline,
      parameterKey: input.parameterKey,
      parameterName: input.parameterName,
      unit: input.unit,
      predictedValue: input.predictedValue ?? null,
      predictedText: input.predictedText || null,
      referenceValue: input.referenceValue ?? null,
      referenceText: input.referenceText || null,
      absoluteDifference: absDiff,
      percentageDifference: pctDiff,
      referenceSource: input.referenceSource,
      referenceDocument: input.referenceDocument || null,
      measurementProcedure: input.measurementProcedure || null,
      measurementUncertainty: input.measurementUncertainty ?? null,
      toleranceLimitMin: input.toleranceLimitMin ?? null,
      toleranceLimitMax: input.toleranceLimitMax ?? null,
      status,
      engineerAssessment: input.engineerAssessment || null,
      evaluatedBy: input.evaluatedBy,
      evaluatedAt: now,
    };
  }

  public listRecordsByDataset(datasetId: string): ValidationScorecardEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM pilot_validation_records WHERE dataset_id = ? ORDER BY evaluated_at ASC;')
      .all(datasetId) as any[];

    return rows.map((r) => ({
      id: r.id,
      datasetId: r.dataset_id,
      discipline: r.discipline,
      parameterKey: r.parameter_key,
      parameterName: r.parameter_name,
      unit: r.unit,
      predictedValue: r.predicted_value !== null ? Number(r.predicted_value) : null,
      predictedText: r.predicted_text,
      referenceValue: r.reference_value !== null ? Number(r.reference_value) : null,
      referenceText: r.reference_text,
      absoluteDifference: r.absolute_difference !== null ? Number(r.absolute_difference) : null,
      percentageDifference: r.percentage_difference !== null ? Number(r.percentage_difference) : null,
      referenceSource: r.reference_source,
      referenceDocument: r.reference_document,
      measurementProcedure: r.measurement_procedure,
      measurementUncertainty: r.measurement_uncertainty !== null ? Number(r.measurement_uncertainty) : null,
      toleranceLimitMin: r.tolerance_limit_min !== null ? Number(r.tolerance_limit_min) : null,
      toleranceLimitMax: r.tolerance_limit_max !== null ? Number(r.tolerance_limit_max) : null,
      status: r.status,
      engineerAssessment: r.engineer_assessment,
      evaluatedBy: r.evaluated_by,
      evaluatedAt: r.evaluated_at,
    }));
  }

  public getDisciplineSummaries(datasetId: string): DisciplineScorecardSummary[] {
    const records = this.listRecordsByDataset(datasetId);
    const disciplines: ValidationDiscipline[] = [
      'CAD_GEOMETRY',
      'DFM_INSPECTION',
      'CUTTING_PHYSICS',
      'PROCESS_PLANNING',
      'CAM_INSPECTION',
      'CNC_SIMULATION',
      'MACHINING_STABILITY',
    ];

    return disciplines.map((disc) => {
      const discRecords = records.filter((r) => r.discipline === disc);
      const totalChecks = discRecords.length;
      const passCount = discRecords.filter((r) => r.status === 'PASS').length;
      const passWithLimitationsCount = discRecords.filter((r) => r.status === 'PASS_WITH_LIMITATIONS').length;
      const failCount = discRecords.filter((r) => r.status === 'FAIL').length;
      const reviewCount = discRecords.filter((r) => r.status === 'NEEDS_ENGINEER_REVIEW').length;
      const insufficientDataCount = discRecords.filter((r) => r.status === 'INSUFFICIENT_DATA').length;

      let statusSummary: ScorecardStatus = 'NOT_TESTED';
      if (totalChecks > 0) {
        if (failCount > 0) statusSummary = 'FAIL';
        else if (reviewCount > 0) statusSummary = 'NEEDS_ENGINEER_REVIEW';
        else if (insufficientDataCount > 0 && passCount === 0) statusSummary = 'INSUFFICIENT_DATA';
        else if (passWithLimitationsCount > 0) statusSummary = 'PASS_WITH_LIMITATIONS';
        else if (passCount > 0) statusSummary = 'PASS';
      }

      return {
        discipline: disc,
        totalChecks,
        passCount,
        passWithLimitationsCount,
        failCount,
        reviewCount,
        insufficientDataCount,
        statusSummary,
        records: discRecords,
      };
    });
  }
}

export const validationScorecardEngine = new ValidationScorecardEngine();
