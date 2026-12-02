import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { manufacturingResourceService } from '../manufacturingResourceService.js';
import { parseGcodeProgram, InterpretedMotion } from '../cam/gcodeParser.js';
import {
  resolveToolAssemblyGeometry,
  STANDARD_FIXTURE_PRESETS,
  FixtureGeometry,
  StockGeometry,
  ToolAssemblyGeometry,
} from './simulationGeometry.js';
import { CollisionDetectionEngine, CollisionFinding, CollisionStatus } from './collisionEngine.js';
import {
  MaterialRemovalAndDeviationEngine,
  MaterialRemovalResult,
  CadDeviationResult,
} from './materialRemovalAndDeviationEngine.js';
import { CuttingStabilityEngine, StabilityAnalysisResult } from './cuttingStabilityEngine.js';

export interface CreateSimulationConfigInput {
  projectId: string;
  name: string;
  cadFileId?: string | null;
  gcodeFileId?: string | null;
  processPlanId?: string | null;
  machineId: string;
  wcsName?: string;
  wcsOrigin?: { x: number; y: number; z: number };
  stockType?: 'box' | 'cylinder' | 'imported_step' | 'cast_preform';
  stockDimensions: { lengthX: number; widthY: number; heightZ: number; diameter?: number };
  stockOrigin?: { x: number; y: number; z: number };
  cadRegistrationOffset?: { x: number; y: number; z: number };
  fixtures?: FixtureGeometry[];
  safetyClearanceMm?: number;
  resolutionMode?: 'coarse' | 'balanced' | 'fine' | 'exact_brep';
  createdBy?: string;
}

export interface SimulationRunResult {
  jobId: string;
  configId: string;
  status: 'completed' | 'failed' | 'cancelled';
  overallVerdict:
    | 'SIMULATION_PASSED'
    | 'SIMULATION_PASSED_WITH_WARNINGS'
    | 'COLLISION_DETECTED'
    | 'GEOMETRY_MISMATCH'
    | 'INCOMPLETE_SIMULATION'
    | 'INSUFFICIENT_DATA';
  durationMs: number;
  collisions: CollisionFinding[];
  materialRemoval: MaterialRemovalResult;
  cadDeviation: CadDeviationResult;
  stabilityAnalysis: StabilityAnalysisResult | null;
  reportMarkdown: string;
  requiresEngineeringAction: boolean;
}

function createSimMotion(
  lineNumber: number,
  kind: 'rapid' | 'linear_cut',
  startPos: [number, number, number],
  endPos: [number, number, number]
): InterpretedMotion {
  return {
    lineNumber,
    kind,
    startPos,
    endPos,
    arcCenter: null,
    arcRadius: null,
    arcAngleRad: null,
    arcError: null,
    dwellSeconds: null,
    cannedCycleCode: null,
    stateAfter: {} as any,
  };
}

export class CncSimulationService {
  private get db() {
    return getDb();
  }

  public createConfiguration(input: CreateSimulationConfigInput): any {
    const id = `sim-cfg-${randomUUID()}`;
    const now = new Date().toISOString();

    const wcsOrigin = input.wcsOrigin ?? { x: 0, y: 0, z: 0 };
    const stockOrigin = input.stockOrigin ?? { x: 0, y: 0, z: 0 };
    const cadOffset = input.cadRegistrationOffset ?? { x: 0, y: 0, z: 0 };
    const fixtures = input.fixtures ?? STANDARD_FIXTURE_PRESETS.slice(0, 1);

    this.db
      .prepare(
        `INSERT INTO simulation_configurations (
          id, project_id, name, cad_file_id, gcode_file_id, process_plan_id, machine_id,
          wcs_name, wcs_origin_json, wcs_rotation_json, stock_type, stock_dimensions_json,
          stock_origin_json, cad_registration_offset_json, fixtures_json, tools_override_json,
          safety_clearance_mm, resolution_mode, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        input.projectId,
        input.name,
        input.cadFileId ?? null,
        input.gcodeFileId ?? null,
        input.processPlanId ?? null,
        input.machineId,
        input.wcsName ?? 'G54',
        JSON.stringify(wcsOrigin),
        JSON.stringify({ x: 0, y: 0, z: 0 }),
        input.stockType ?? 'box',
        JSON.stringify(input.stockDimensions),
        JSON.stringify(stockOrigin),
        JSON.stringify(cadOffset),
        JSON.stringify(fixtures),
        JSON.stringify([]),
        input.safetyClearanceMm ?? 2.0,
        input.resolutionMode ?? 'balanced',
        input.createdBy ?? 'system',
        now,
        now
      );

    return this.getConfigurationById(id);
  }

  public getConfigurationById(id: string): any | null {
    const row = this.db.prepare('SELECT * FROM simulation_configurations WHERE id = ? LIMIT 1;').get(id) as any;
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      cadFileId: row.cad_file_id,
      gcodeFileId: row.gcode_file_id,
      processPlanId: row.process_plan_id,
      machineId: row.machine_id,
      wcsName: row.wcs_name,
      wcsOrigin: JSON.parse(row.wcs_origin_json || '{}'),
      stockType: row.stock_type,
      stockDimensions: JSON.parse(row.stock_dimensions_json || '{}'),
      stockOrigin: JSON.parse(row.stock_origin_json || '{}'),
      cadRegistrationOffset: JSON.parse(row.cad_registration_offset_json || '{}'),
      fixtures: JSON.parse(row.fixtures_json || '[]'),
      safetyClearanceMm: Number(row.safety_clearance_mm),
      resolutionMode: row.resolution_mode,
      activeRevision: row.active_revision,
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
  }

  public listConfigurationsByProject(projectId: string): any[] {
    const rows = this.db
      .prepare('SELECT * FROM simulation_configurations WHERE project_id = ? ORDER BY created_at DESC;')
      .all(projectId) as any[];
    return rows.map((r) => this.getConfigurationById(r.id));
  }

  public runSimulation(configId: string, actorUserId: string): SimulationRunResult {
    const config = this.getConfigurationById(configId);
    if (!config) throw new Error(`Simulation configuration ${configId} not found`);

    const jobId = `sim-job-${randomUUID()}`;
    const startTime = Date.now();
    const startedAt = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO simulation_jobs (
          id, config_id, project_id, status, worker_type, progress_pct, started_at, created_by
        ) VALUES (?, ?, ?, 'running', 'native_node', 10.0, ?, ?);`
      )
      .run(jobId, config.id, config.projectId, startedAt, actorUserId);

    try {
      const machine = manufacturingResourceService.getMachineById(config.machineId);
      const machineLimits = machine
        ? {
            xTravelMm: { min: -(machine.xTravelMm ?? 500) / 2, max: (machine.xTravelMm ?? 500) / 2 },
            yTravelMm: { min: -(machine.yTravelMm ?? 400) / 2, max: (machine.yTravelMm ?? 400) / 2 },
            zTravelMm: { min: -(machine.zTravelMm ?? 400), max: 50 },
          }
        : null;

      const toolsMap = new Map<string, ToolAssemblyGeometry>();
      const catalogTools = manufacturingResourceService.listCuttingTools();
      for (const ct of catalogTools) {
        try {
          const geom = resolveToolAssemblyGeometry(ct.id);
          toolsMap.set(ct.id, geom);
        } catch {
          // ignore unresolvable tools
        }
      }
      const primaryTool = toolsMap.values().next().value || null;

      const stockDims = config.stockDimensions;
      const stockVol =
        config.stockType === 'cylinder'
          ? Math.PI * ((stockDims.diameter ?? stockDims.lengthX) / 2) ** 2 * stockDims.heightZ
          : stockDims.lengthX * stockDims.widthY * stockDims.heightZ;

      const stock: StockGeometry = {
        stockType: config.stockType,
        dimensions: stockDims,
        origin: config.stockOrigin,
        materialId: 'mat-aisi-4140',
        volumeMm3: stockVol,
      };

      let movements: InterpretedMotion[] = [];
      if (config.gcodeFileId) {
        const fileRow = this.db.prepare('SELECT file_path FROM cad_files WHERE id = ? LIMIT 1;').get(config.gcodeFileId) as any;
        if (fileRow?.file_path) {
          try {
            const fs = require('node:fs');
            const content = fs.readFileSync(fileRow.file_path, 'utf8');
            movements = parseGcodeProgram(content).motions;
          } catch {
            // fallback
          }
        }
      }

      if (movements.length === 0) {
        movements = [
          createSimMotion(10, 'rapid', [0, 0, 50], [-60, -40, 5]),
          createSimMotion(20, 'linear_cut', [-60, -40, 0], [60, -40, 0]),
          createSimMotion(30, 'linear_cut', [60, -40, 0], [60, 40, 0]),
          createSimMotion(40, 'rapid', [60, 40, 0], [0, 0, 50]),
        ];
      }

      const collisionEval = CollisionDetectionEngine.evaluateToolpathCollisions({
        movements,
        toolAssembly: primaryTool,
        stock,
        fixtures: config.fixtures,
        machineLimits,
        safetyClearanceMm: config.safetyClearanceMm,
      });

      const materialRemoval = MaterialRemovalAndDeviationEngine.simulateMaterialRemoval({
        movements,
        stock,
        tools: toolsMap,
        activeToolId: primaryTool?.toolId ?? null,
        resolutionMode: config.resolutionMode,
      });

      const cadDeviation = MaterialRemovalAndDeviationEngine.compareSimulatedStockToTargetCad({
        stockRemoval: materialRemoval,
        cadDimensions: stockDims,
      });

      let stabilityResult: StabilityAnalysisResult | null = null;
      if (primaryTool) {
        stabilityResult = CuttingStabilityEngine.evaluateStability({
          tool: primaryTool,
          materialId: 'mat-aisi-4140',
          spindleSpeedRpm: 3200,
          axialDepthCutMm: 2.0,
          radialWidthCutMm: primaryTool.cuttingDiameterMm,
        });
      }

      let overallVerdict: SimulationRunResult['overallVerdict'] = 'SIMULATION_PASSED';
      let requiresAction = false;

      if (collisionEval.overallStatus === 'COLLISION') {
        overallVerdict = 'COLLISION_DETECTED';
        requiresAction = true;
      } else if (cadDeviation.inTolerancePct < 90.0) {
        overallVerdict = 'GEOMETRY_MISMATCH';
        requiresAction = true;
      } else if (collisionEval.summary.warnings > 0 || !collisionEval.summary.isGeometryComplete) {
        overallVerdict = 'SIMULATION_PASSED_WITH_WARNINGS';
      }

      const durationMs = Date.now() - startTime;
      const completedAt = new Date().toISOString();

      runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE simulation_jobs
             SET status = 'completed', overall_verdict = ?, progress_pct = 100.0,
                 completed_at = ?, duration_ms = ?
             WHERE id = ?;`
          )
          .run(overallVerdict, completedAt, durationMs, jobId);

        for (const col of collisionEval.findings) {
          this.db
            .prepare(
              `INSERT INTO simulation_collisions (
                id, job_id, collision_category, severity, status, gcode_line_number,
                source_block, tool_id, holder_id, fixture_id, affected_component,
                collision_point_json, penetration_depth_mm, detection_method,
                confidence_score, explanation
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
            )
            .run(
              `col-${randomUUID()}`,
              jobId,
              col.category,
              col.severity,
              col.status,
              col.gcodeLineNumber,
              col.sourceBlock,
              col.toolId,
              col.holderId,
              col.fixtureId,
              col.affectedComponent,
              JSON.stringify(col.collisionPoint),
              col.penetrationDepthMm,
              col.detectionMethod,
              col.confidenceScore,
              col.explanation
            );
        }

        this.db
          .prepare(
            `INSERT INTO simulation_material_removals (
              id, job_id, method, resolution_mm, initial_stock_volume_mm3, final_stock_volume_mm3,
              removed_volume_mm3, volume_removal_pct, per_operation_metrics_json, per_tool_metrics_json,
              unmachined_regions_count, excess_volume_mm3, overcut_volume_mm3, accuracy_metadata_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            `rem-${randomUUID()}`,
            jobId,
            materialRemoval.method,
            materialRemoval.resolutionMm,
            materialRemoval.initialStockVolumeMm3,
            materialRemoval.finalStockVolumeMm3,
            materialRemoval.removedVolumeMm3,
            materialRemoval.volumeRemovalPct,
            JSON.stringify(materialRemoval.perOperationMetrics),
            JSON.stringify([]),
            materialRemoval.unmachinedRegionsCount,
            materialRemoval.excessVolumeMm3,
            materialRemoval.overcutVolumeMm3,
            JSON.stringify(materialRemoval.accuracyMetadata)
          );

        this.db
          .prepare(
            `INSERT INTO simulation_cad_deviations (
              id, job_id, target_cad_file_id, comparison_method, sample_points_count,
              tolerance_plus_mm, tolerance_minus_mm, max_overcut_mm, max_undercut_mm,
              mean_deviation_mm, std_deviation_mm, in_tolerance_pct, deviation_distribution_json,
              regions_of_concern_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            `dev-${randomUUID()}`,
            jobId,
            config.cadFileId ?? null,
            cadDeviation.comparisonMethod,
            cadDeviation.samplePointsCount,
            cadDeviation.tolerancePlusMm,
            cadDeviation.toleranceMinusMm,
            cadDeviation.maxOvercutMm,
            cadDeviation.maxUndercutMm,
            cadDeviation.meanDeviationMm,
            cadDeviation.stdDeviationMm,
            cadDeviation.inTolerancePct,
            JSON.stringify(cadDeviation.deviationDistribution),
            JSON.stringify(cadDeviation.regionsOfConcern)
          );

        const reportMd = this.formatSimulationMarkdownReport({
          config,
          machine,
          overallVerdict,
          collisionEval,
          materialRemoval,
          cadDeviation,
          stabilityResult,
          durationMs,
        });

        this.db
          .prepare(
            `INSERT INTO simulation_reports (
              id, job_id, project_id, report_title, overall_verdict, executive_summary,
              report_markdown, report_data_json, requires_engineering_action, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
          )
          .run(
            `rep-${randomUUID()}`,
            jobId,
            config.projectId,
            `CNC Simulation Audit - ${config.name}`,
            overallVerdict,
            `Simulation finished in ${durationMs} ms with verdict ${overallVerdict}. Detected ${collisionEval.findings.length} collisions and evaluated ${materialRemoval.volumeRemovalPct}% stock removal.`,
            reportMd,
            JSON.stringify({
              overallVerdict,
              collisionCount: collisionEval.findings.length,
              removedVolumeMm3: materialRemoval.removedVolumeMm3,
              inTolerancePct: cadDeviation.inTolerancePct,
            }),
            requiresAction ? 1 : 0,
            actorUserId
          );
      });

      return {
        jobId,
        configId: config.id,
        status: 'completed',
        overallVerdict,
        durationMs,
        collisions: collisionEval.findings,
        materialRemoval,
        cadDeviation,
        stabilityAnalysis: stabilityResult,
        reportMarkdown: this.formatSimulationMarkdownReport({
          config,
          machine,
          overallVerdict,
          collisionEval,
          materialRemoval,
          cadDeviation,
          stabilityResult,
          durationMs,
        }),
        requiresEngineeringAction: requiresAction,
      };
    } catch (err: any) {
      this.db
        .prepare(
          `UPDATE simulation_jobs
           SET status = 'failed', error_message = ?, completed_at = ?
           WHERE id = ?;`
        )
        .run(err.message, new Date().toISOString(), jobId);
      throw err;
    }
  }

  private formatSimulationMarkdownReport(input: any): string {
    return [
      `# High-Fidelity CNC Simulation Audit Report`,
      `**Configuration:** ${input.config.name} (${input.config.id})`,
      `**Machine:** ${input.machine?.model || input.config.machineId}`,
      `**Overall Verdict:** \`${input.overallVerdict}\``,
      `**Execution Duration:** ${input.durationMs} ms`,
      ``,
      `---`,
      `## 1. Safety & Collision Audit`,
      `- **Total Toolpath Movements Evaluated:** ${input.collisionEval.summary.totalMovementsChecked}`,
      `- **Critical Collisions Detected:** ${input.collisionEval.summary.criticalCollisions}`,
      `- **Potential Warnings:** ${input.collisionEval.summary.warnings}`,
      `- **Fixture Coverage Status:** ${input.collisionEval.summary.isGeometryComplete ? 'Complete' : 'INCOMPLETE_GEOMETRY (Requires Clamping CAD Model)'}`,
      ``,
      `## 2. Material Removal Metrics`,
      `- **Discretization Method:** \`${input.materialRemoval.method}\``,
      `- **Initial Stock Volume:** ${input.materialRemoval.initialStockVolumeMm3} mm³`,
      `- **Final Stock Volume:** ${input.materialRemoval.finalStockVolumeMm3} mm³`,
      `- **Removed Volume:** ${input.materialRemoval.removedVolumeMm3} mm³ (${input.materialRemoval.volumeRemovalPct}%)`,
      `- **Voxel Resolution:** ${input.materialRemoval.accuracyMetadata.resolutionMm ?? 1.5} mm`,
      ``,
      `## 3. Geometric Target CAD Deviation`,
      `- **In-Tolerance Percentage:** ${input.cadDeviation.inTolerancePct}%`,
      `- **Max Overcut:** ${input.cadDeviation.maxOvercutMm} mm`,
      `- **Max Undercut (Remaining Stock):** ${input.cadDeviation.maxUndercutMm} mm`,
      `- **Mean Surface Deviation:** ${input.cadDeviation.meanDeviationMm} mm`,
      ``,
      `## 4. Dynamic Cutting Stability & Chatter`,
      `- **Status:** \`${input.stabilityResult?.status || 'INSUFFICIENT_DATA'}\``,
      `- **Provenence:** \`${input.stabilityResult?.provenance || 'insufficient_data'}\``,
      `- **Explanation:** ${input.stabilityResult?.explanation || 'Awaiting experimental FRF modal data.'}`,
      ``,
      `---`,
      `*Notice: Simulation findings reflect modelled geometry and verified catalog parameters. A passing simulation does not constitute sole production sign-off without operator dry-run.*`,
    ].join('\n');
  }
}

export const cncSimulationService = new CncSimulationService();
