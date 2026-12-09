import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { calculateFullShaftAnalysis } from '../../src/engineering/index.ts';
import { resourceService } from './resourceService.js';
import { fileStorageService } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';

export interface AnalysisRunRecord {
  id: string;
  projectId: string;
  componentId: string | null;
  componentRevision: string | null;
  projectVersionId: string | null;
  analysisType: string;
  calculationEngineVersion: string;
  calculationMethod: string | null;
  source: string;
  assumptions: string[];
  materialSnapshot: Record<string, any>;
  inputsSnapshot: Record<string, any>;
  resultsSnapshot: Record<string, any>;
  status: 'running' | 'pass' | 'warning' | 'fail' | 'error';
  isOutdated: boolean;
  overallSummary: string | null;
  startedAt: string;
  completedAt: string | null;
  requestedBy: string | null;
  metrics?: any[];
  parameters?: any[];
}

export class AnalysisService {
  private get db(): DatabaseSync {
    return getDb();
  }

  /**
   * Executes deterministic mechanical analysis (or saves caller-supplied module outputs)
   * and persists an immutable historical snapshot of inputs, material properties, and results.
   */
  public executeAndSaveAnalysis(input: {
    projectId: string;
    componentId?: string | null;
    componentRevision?: string | null;
    projectVersionId?: string | null;
    analysisType?: string;
    calculationMethod?: string;
    source?: string;
    assumptions?: string[];
    parameters?: Record<string, any>;
    customResults?: Record<string, any>;
    requestedBy?: string;
  }): AnalysisRunRecord {
    const project = this.db.prepare('SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL;').get(input.projectId) as any;
    if (!project) {
      throw new Error('Project not found');
    }

    let resolvedComponentId: string | null = null;
    let resolvedComponentRev: string | null = input.componentRevision || null;
    if (input.componentId) {
      const comp = this.db
        .prepare('SELECT id, active_revision FROM project_components WHERE id = ? AND project_id = ? AND deleted_at IS NULL LIMIT 1;')
        .get(input.componentId, input.projectId) as { id: string; active_revision?: string } | undefined;
      if (!comp) {
        throw new Error('Component does not belong to this project');
      }
      resolvedComponentId = comp.id;
      if (!resolvedComponentRev) resolvedComponentRev = comp.active_revision || null;
    }

    const baseParams = project.parameters ? JSON.parse(project.parameters) : {};
    // Merge only recorded project inputs and explicit call inputs. Never manufacture
    // engineering values inside the persistence service.
    const params = {
      ...baseParams,
      ...(input.parameters || {}),
    };

    const material = params.materialId
      ? resourceService.getMaterialById(params.materialId)
      : null;
    const startedAt = new Date().toISOString();
    const runId = `anl-${randomUUID().slice(0, 12)}`;
    const engineVersion = '2.4.0';

    const analysisType = input.analysisType || 'shaft_structural';
    if (analysisType === 'shaft_structural' && input.customResults) {
      throw new Error(
        'Structural shaft analysis must be produced by the deterministic solver. Caller-supplied results cannot bypass engineering input validation.'
      );
    }

    let computed: any = input.customResults || null;
    let status: 'pass' | 'warning' | 'fail' = 'pass';
    let summary = '';

    const metricRows: Array<{
      type: string;
      value: string;
      numeric: number | null;
      unit: string;
      verification: string;
      details: Record<string, any>;
    }> = [];

    if (!computed) {
      const requiredNumericInputs: Array<[string, unknown, 'positive' | 'nonnegative' | 'finite']> = [
        ['diameter (mm)', params.diameter, 'positive'],
        ['length (mm)', params.length, 'positive'],
        ['torque (N·m)', params.torque, 'nonnegative'],
        ['radial force (N)', params.force, 'nonnegative'],
        ['rotational speed (RPM)', params.rpm, 'positive'],
        ['target factor of safety', params.safetyFactor, 'positive'],
        ['operating temperature (°C)', params.temperature, 'finite'],
        ['deflection limit ratio', params.deflectionLimitRatio, 'positive'],
      ];
      const missingOrInvalid = requiredNumericInputs
        .filter(([label, value, rule]) =>
          typeof value !== 'number' || !Number.isFinite(value) ||
          (rule === 'positive' ? value <= 0 : rule === 'nonnegative' ? value < 0 : value <= -273.15)
        )
        .map(([label]) => label);

      if (typeof params.safetyFactor === 'number' && params.safetyFactor < 1) {
        missingOrInvalid.push('target factor of safety of at least 1.0');
      }
      if (params.torque === 0 && params.force === 0) {
        missingOrInvalid.push('at least one nonzero applied load (transmitted torque or transverse force)');
      }
      if (params.bendingLoadCase !== 'simply_supported_midspan_point') {
        missingOrInvalid.push('explicit supported load case (simply_supported_midspan_point)');
      }
      if (params.criterion !== 'Von Mises' && params.criterion !== 'Tresca') {
        missingOrInvalid.push('yield criterion (Von Mises or Tresca)');
      }
      if (!material) {
        missingOrInvalid.push('a selected material found in the engineering materials catalog');
      } else {
        if (material.verificationStatus !== 'verified') missingOrInvalid.push('material record marked verified');
        if (!(material.sourceCitation?.trim() || material.source?.sourceName?.trim())) missingOrInvalid.push('traceable material property source citation');
        for (const [label, value] of [
          ['material yield strength (MPa)', material.yieldStrength],
          ['material tensile strength (MPa)', material.tensileStrength],
          ['material elastic modulus (GPa)', material.elasticModulus],
        ] as Array<[string, unknown]>) {
          if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
            missingOrInvalid.push(label);
          }
        }
        if (typeof material.maxOperatingTempC === 'number' && Number.isFinite(params.temperature) && params.temperature > material.maxOperatingTempC) {
          missingOrInvalid.push(`operating temperature at or below catalog limit (${material.maxOperatingTempC}°C)`);
        }
      }
      if (missingOrInvalid.length > 0) {
        throw new Error(
          `Structural shaft analysis was not run. Provide or confirm: ${missingOrInvalid.join('; ')}. No default engineering values were applied.`
        );
      }

      computed = calculateFullShaftAnalysis({
        torqueNm: params.torque,
        radialForceN: params.force,
        bendingLoadCase: params.bendingLoadCase,
        diameterMm: params.diameter,
        lengthMm: params.length,
        rpm: params.rpm,
        yieldStrengthMPa: material!.yieldStrength,
        tensileStrengthMPa: material!.tensileStrength,
        elasticModulusGPa: material!.elasticModulus,
        targetSafetyFactor: params.safetyFactor,
        operatingTempC: params.temperature,
        criterion: params.criterion,
        deflectionLimitRatio: params.deflectionLimitRatio,
      });

      const requireFiniteResult = (label: string, value: unknown): number => {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error(
            `Structural shaft analysis returned an incomplete result for ${label}. The run was not saved and no zero or pass value was substituted.`
          );
        }
        return value;
      };

      const fos = requireFiniteResult(
        'factor of safety',
        computed.combinedStress?.result?.factorOfSafety ?? computed.safetyFactor?.result?.factorOfSafety
      );
      const eqStress = requireFiniteResult('equivalent stress', computed.combinedStress?.result?.equivalentStressMPa);
      const shearStress = requireFiniteResult('torsional shear stress', computed.torsion?.result?.shearStressMPa);
      const bendStress = requireFiniteResult('bending stress', computed.bending?.result?.bendingStressMPa);
      const deflectionMm = requireFiniteResult('maximum deflection', computed.deflection?.result?.maxDeflectionMm);
      const allowableDeflectionMm = requireFiniteResult('allowable deflection', computed.deflection?.result?.allowableDeflectionMm);
      const powerKW = requireFiniteResult('transmitted power', computed.power?.result?.powerKW);

      if (!['pass', 'warning', 'fail'].includes(computed.overallStatus)) {
        throw new Error('Structural shaft analysis returned no recognized overall verification status. The run was not saved.');
      }
      if (!['pass', 'warning', 'fail'].includes(computed.deflection?.status)) {
        throw new Error('Structural shaft analysis returned no recognized deflection verification status. The run was not saved.');
      }

      status = computed.overallStatus;
      summary = `⌀${params.diameter}mm × ${params.length}mm (${material!.name}) | σ_eq=${eqStress.toFixed(1)} MPa | FoS=${fos.toFixed(2)}x | δ=${deflectionMm.toFixed(3)} mm. ${computed.summary || ''}`;

      metricRows.push(
        {
          type: 'equivalent_stress',
          value: eqStress.toFixed(2),
          numeric: eqStress,
          unit: 'MPa',
          verification: status,
          details: {
            criterion: params.criterion,
            requestedOperatingTemperatureC: params.temperature,
            materialPropertyBaselineC: 20,
            temperatureCorrectionApplied: false,
          },
        },
        {
          type: 'factor_of_safety',
          value: fos.toFixed(2),
          numeric: fos,
          unit: 'x',
          verification: status,
          details: { target: params.safetyFactor },
        },
        {
          type: 'torsional_shear_stress',
          value: shearStress.toFixed(2),
          numeric: shearStress,
          unit: 'MPa',
          verification: 'info',
          details: {},
        },
        {
          type: 'bending_stress',
          value: bendStress.toFixed(2),
          numeric: bendStress,
          unit: 'MPa',
          verification: 'info',
          details: {},
        },
        {
          type: 'max_deflection',
          value: deflectionMm.toFixed(4),
          numeric: deflectionMm,
          unit: 'mm',
          verification: computed.deflection.status,
          details: { allowableMm: allowableDeflectionMm },
        },
        {
          type: 'transmitted_power',
          value: powerKW.toFixed(2),
          numeric: powerKW,
          unit: 'kW',
          verification: 'info',
          details: {},
        }
      );
    } else {
      status = computed.status || 'pass';
      summary = computed.summary || `${analysisType} completed`;
      if (Array.isArray(computed.metrics)) {
        for (const m of computed.metrics) {
          metricRows.push({
            type: m.type || 'metric',
            value: String(m.value ?? ''),
            numeric: typeof m.numeric === 'number' ? m.numeric : null,
            unit: m.unit || '',
            verification: m.verification || status,
            details: m.details || {},
          });
        }
      }
    }

    const completedAt = new Date().toISOString();
    const versionId = input.projectVersionId || project.current_version || 'v1.0';
    const requestedBy = input.requestedBy || 'system';
    const calcMethod = input.calculationMethod || 'Closed-form Euler-Bernoulli + Combined Stress (Von Mises / Tresca)';
    const source = input.source || 'deterministic_engine';
    const assumptions = input.assumptions || (computed && !input.customResults ? [
      'Uniform circular cross-section between supports',
      'Simply supported central transverse radial point load (M_max = F·L / 4)',
      'Steady-state continuous torque transmission',
      'Material catalog properties are treated as 20°C baseline values; no temperature-dependent strength, stiffness or thermal expansion correction is applied.',
    ] : []);

    const materialSnapshot = material
      ? {
          id: material.id,
          name: material.name,
          category: material.category,
          yieldStrength: material.yieldStrength,
          tensileStrength: material.tensileStrength,
          elasticModulus: material.elasticModulus,
          density: material.density,
          poissonsRatio: material.poissonsRatio,
          specification: material.specification,
          condition: material.condition || material.heatTreatmentConditions || null,
          sourceCitation: material.sourceCitation || material.source?.sourceName || null,
          source: material.source ? {
            sourceName: material.source.sourceName || null,
            referenceUrl: material.source.referenceUrl || null,
            publicationDate: material.source.publicationDate || null,
            retrievalDate: material.source.retrievalDate || null,
            conditions: material.source.conditions || null,
            revision: material.source.revision || null,
          } : null,
          verificationStatus: material.verificationStatus || 'unverified',
          maxOperatingTempC: material.maxOperatingTempC ?? null,
          assumptions: material.assumptions || [],
          limitations: material.limitations || [],
        }
      : { id: params.materialId };

    runInTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO analysis_runs (
            id, project_id, component_id, component_revision, project_version_id, analysis_type,
            calculation_engine_version, calculation_method, source, assumptions_json,
            material_snapshot, inputs_snapshot, results_snapshot, status, is_outdated,
            overall_summary, started_at, completed_at, requested_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?);`
        )
        .run(
          runId,
          input.projectId,
          resolvedComponentId,
          resolvedComponentRev,
          versionId,
          analysisType,
          engineVersion,
          calcMethod,
          source,
          JSON.stringify(assumptions),
          JSON.stringify(materialSnapshot),
          JSON.stringify(params),
          JSON.stringify(computed),
          status,
          summary,
          startedAt,
          completedAt,
          requestedBy
        );

      const insertRes = this.db.prepare(
        `INSERT INTO analysis_results (id, analysis_run_id, result_type, result_value, numeric_value, unit, verification_status, result_details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`
      );
      for (const m of metricRows) {
        insertRes.run(
          `ares-${randomUUID().slice(0, 12)}`,
          runId,
          m.type,
          m.value,
          m.numeric,
          m.unit,
          m.verification,
          JSON.stringify(m.details),
          completedAt
        );
      }

      const insertParam = this.db.prepare(
        `INSERT INTO engineering_parameters (id, analysis_run_id, parameter_name, parameter_value, unit, parameter_category)
         VALUES (?, ?, ?, ?, ?, ?);`
      );
      const paramCats: Record<string, { cat: string; unit: string }> = {
        diameter: { cat: 'geometry', unit: 'mm' },
        length: { cat: 'geometry', unit: 'mm' },
        torque: { cat: 'loading', unit: 'N·m' },
        force: { cat: 'loading', unit: 'N' },
        rpm: { cat: 'loading', unit: 'RPM' },
        safetyFactor: { cat: 'criteria', unit: 'x' },
        temperature: { cat: 'operating', unit: '°C' },
        criterion: { cat: 'criteria', unit: '' },
        materialId: { cat: 'material', unit: '' },
        bendingLoadCase: { cat: 'boundary_conditions', unit: '' },
        deflectionLimitRatio: { cat: 'criteria', unit: 'L/ratio' },
      };
      for (const [k, v] of Object.entries(params)) {
        const meta = paramCats[k] || { cat: 'general', unit: '' };
        insertParam.run(`epar-${randomUUID().slice(0, 12)}`, runId, k, JSON.stringify(v), meta.unit, meta.cat);
      }

      recordAuditEvent(
        {
          userId: requestedBy,
          projectId: input.projectId,
          actionType: 'analysis_executed',
          entityType: 'analysis_run',
          entityId: runId,
          actionSummary: `Executed ${analysisType} analysis (${status.toUpperCase()}): ${summary}`,
        },
        this.db
      );
    });

    // Store JSON record cleanly in project storage directory
    try {
      fileStorageService.saveAnalysisJsonSnapshot(input.projectId, runId, {
        id: runId,
        projectId: input.projectId,
        projectVersionId: versionId,
        analysisType,
        calculationEngineVersion: engineVersion,
        status,
        overallSummary: summary,
        materialSnapshot,
        inputsSnapshot: params,
        resultsSnapshot: computed,
        metrics: metricRows,
        startedAt,
        completedAt,
      });
    } catch {
      // Non-fatal if isolated in-memory test DB lacks storage perms
    }

    return this.getAnalysisRunById(runId)!;
  }

  public getAnalysisRunsByProject(projectId: string): AnalysisRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM analysis_runs WHERE project_id = ? ORDER BY started_at DESC, rowid DESC;')
      .all(projectId) as any[];
    return rows.map((r) => this.mapRunRow(r));
  }

  public getAnalysisRunById(runId: string): AnalysisRunRecord | null {
    const row = this.db.prepare('SELECT * FROM analysis_runs WHERE id = ? LIMIT 1;').get(runId) as any;
    if (!row) return null;
    const mapped = this.mapRunRow(row);
    mapped.metrics = this.db
      .prepare('SELECT * FROM analysis_results WHERE analysis_run_id = ?;')
      .all(runId)
      .map((m: any) => ({
        id: m.id,
        resultType: m.result_type,
        resultValue: m.result_value,
        numericValue: m.numeric_value,
        unit: m.unit,
        verificationStatus: m.verification_status,
        resultDetails: m.result_details ? JSON.parse(m.result_details) : {},
      }));
    mapped.parameters = this.db
      .prepare('SELECT * FROM engineering_parameters WHERE analysis_run_id = ?;')
      .all(runId)
      .map((p: any) => ({
        parameterName: p.parameter_name,
        parameterValue: JSON.parse(p.parameter_value),
        unit: p.unit,
        parameterCategory: p.parameter_category,
      }));
    return mapped;
  }

  public markProjectAnalysesOutdated(projectId: string, database: DatabaseSync = this.db): void {
    database
      .prepare('UPDATE analysis_runs SET is_outdated = 1 WHERE project_id = ? AND is_outdated = 0;')
      .run(projectId);
  }

  private mapRunRow(r: any): AnalysisRunRecord {
    let assumptions: string[] = [];
    try {
      assumptions = r.assumptions_json ? JSON.parse(r.assumptions_json) : [];
    } catch {}
    return {
      id: r.id,
      projectId: r.project_id,
      componentId: r.component_id || null,
      componentRevision: r.component_revision || null,
      projectVersionId: r.project_version_id || null,
      analysisType: r.analysis_type,
      calculationEngineVersion: r.calculation_engine_version || '2.4.0',
      calculationMethod: r.calculation_method || null,
      source: r.source || 'deterministic_engine',
      assumptions,
      materialSnapshot: r.material_snapshot ? JSON.parse(r.material_snapshot) : {},
      inputsSnapshot: r.inputs_snapshot ? JSON.parse(r.inputs_snapshot) : {},
      resultsSnapshot: r.results_snapshot ? JSON.parse(r.results_snapshot) : {},
      status: r.status,
      isOutdated: r.is_outdated === 1,
      overallSummary: r.overall_summary || null,
      startedAt: r.started_at,
      completedAt: r.completed_at || null,
      requestedBy: r.requested_by || null,
    };
  }
}

export const analysisService = new AnalysisService();
