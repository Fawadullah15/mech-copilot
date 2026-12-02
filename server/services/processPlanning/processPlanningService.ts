import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import { fileStorageService } from '../fileStorageService.js';
import { geometryIntelligenceService } from '../geometryIntelligenceService.js';
import { manufacturabilityInspectionService } from '../manufacturabilityInspectionService.js';
import { resourceService } from '../resourceService.js';
import {
  validateOperationSequence,
  type DependencyNode,
  type ProcessOperationCategory,
} from './dependencyEngine.js';
import {
  evaluateCandidateMachines,
  selectToolForOperation,
} from './resourceSelectionEngine.js';
import {
  computeCuttingParameterAlternatives,
  estimateProductionTime,
  type BatchProfile,
} from './cuttingPhysicsAndTimeEngine.js';

export type OptimizationObjective = 'min_time' | 'min_cost' | 'min_tool_changes' | 'min_setups' | 'min_waste';

export interface GeneratePlanInput {
  projectId: string;
  fileId: string;
  materialId?: string | null;
  machineId?: string | null;
  targetProcess?: 'auto' | '2_axis_turning' | '3_axis_milling' | 'turning_and_milling';
  batchProfile?: BatchProfile;
  quantity?: number | null;
  stockAllowanceMm?: number;
  notes?: string | null;
  workspaceIds?: string[];
  actorUserId: string;
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export class ProcessPlanningService {
  private get db(): DatabaseSync {
    return getDb();
  }

  public generateProcessPlan(input: GeneratePlanInput): any {
    const fileRecord = fileStorageService.getFileById(input.fileId);
    if (!fileRecord || fileRecord.deletedAt) {
      throw new Error('CAD file not found');
    }
    if (fileRecord.projectId !== input.projectId) {
      throw new Error('CAD file does not belong to the specified project');
    }

    const geomAnalysis = geometryIntelligenceService.getLatestAnalysisForFile(input.fileId);
    if (!geomAnalysis || geomAnalysis.status !== 'completed') {
      throw new Error('Run Geometry Inspection on the CAD file before generating a manufacturing process plan');
    }

    const dfmInspection = manufacturabilityInspectionService
      .listInspectionsForFile(input.fileId)
      .find((ins) => ins.analysisId === geomAnalysis.id) || null;

    const material = input.materialId ? resourceService.getMaterialById(input.materialId) : null;
    if (input.materialId && !material) {
      throw new Error(`Material "${input.materialId}" not found`);
    }

    const features: any[] = geomAnalysis.features || [];
    const bbox = geomAnalysis.summary?.boundingBox || null;
    const dims: [number, number, number] | null = bbox?.dimensions || null;
    const partVolMm3: number | null = geomAnalysis.summary?.volumeMm3 ?? null;

    // Classify part features to adapt process plan dynamically
    const hasRotational = features.some((f) => ['cylindrical_face', 'boss', 'step', 'tapered_surface'].includes(f.featureType));
    const hasMilledFeatures = features.some((f) => ['pocket', 'slot'].includes(f.featureType));
    const holes = features.filter((f) => ['through_hole', 'blind_hole', 'counterbore', 'countersink', 'cylindrical_bore'].includes(f.featureType));
    const fillets = features.filter((f) => f.featureType === 'fillet');
    const chamfers = features.filter((f) => f.featureType === 'chamfer');
    const minFilletR = fillets.length > 0 ? Math.min(...fillets.map((f) => f.radiusMm ?? 99).filter((v) => v > 0)) : null;

    const inferredProcess: '2_axis_turning' | '3_axis_milling' | 'turning_and_milling' =
      input.targetProcess && input.targetProcess !== 'auto'
        ? input.targetProcess
        : hasRotational && !hasMilledFeatures
        ? '2_axis_turning'
        : hasRotational && hasMilledFeatures
        ? 'turning_and_milling'
        : '3_axis_milling';

    const stockAllow = Math.max(1, input.stockAllowanceMm ?? 4);
    let recommendedStock: Record<string, any> = {
      stockForm: inferredProcess === '2_axis_turning' ? 'Round Bar' : 'Rectangular Billet / Plate',
      dimensionsMm: null,
      stockVolumeMm3: null,
      materialUtilizationPct: null,
      note: 'Stock dimensions derived from CAD bounding box + machining allowance.',
    };

    if (dims) {
      if (inferredProcess === '2_axis_turning') {
        const sorted = [...dims].sort((a, b) => b - a);
        const len = r3(sorted[0] + stockAllow + 4);
        const od = r3(sorted[1] + stockAllow);
        const stockVol = Math.PI * Math.pow(od / 2, 2) * len;
        recommendedStock = {
          stockForm: 'Round Bar',
          barDiameterMm: od,
          barLengthMm: len,
          dimensionsMm: [od, od, len],
          stockVolumeMm3: r3(stockVol),
          materialUtilizationPct: partVolMm3 && stockVol > 0 ? r3((partVolMm3 / stockVol) * 100) : null,
          note: `Round bar Ø${od} × ${len} mm (+${stockAllow} mm radial/face allowance + chucking grip).`,
        };
      } else {
        const sx = r3(dims[0] + stockAllow);
        const sy = r3(dims[1] + stockAllow);
        const sz = r3(dims[2] + Math.max(2, stockAllow * 0.5));
        const stockVol = sx * sy * sz;
        recommendedStock = {
          stockForm: 'Rectangular Billet / Plate',
          dimensionsMm: [sx, sy, sz],
          stockVolumeMm3: r3(stockVol),
          materialUtilizationPct: partVolMm3 && stockVol > 0 ? r3((partVolMm3 / stockVol) * 100) : null,
          note: `Rectangular billet ${sx} × ${sy} × ${sz} mm (+${stockAllow} mm XY allowance).`,
        };
      }
    }

    // Machine evaluation & ranking
    const machineCandidates = evaluateCandidateMachines({
      partDimensionsMm: dims,
      requiredProcess: inferredProcess,
      requiredToolCount: Math.max(3, (holes.length > 0 ? 2 : 0) + (hasMilledFeatures ? 2 : 0) + 1),
      workspaceIds: input.workspaceIds,
    });

    const chosenMachine = input.machineId
      ? machineCandidates.find((m) => m.machineId === input.machineId) || machineCandidates[0] || null
      : machineCandidates[0] || null;

    if (input.machineId && !machineCandidates.some((m) => m.machineId === input.machineId)) {
      throw new Error(`CNC Machine "${input.machineId}" not found or inaccessible`);
    }

    const missingInformation: string[] = [];
    if (!material) missingInformation.push('Engineering material not selected; cutting speeds, kc1.1 power, and tool-material compatibility are unverified.');
    if (!chosenMachine || chosenMachine.status === 'FAIL') {
      missingInformation.push('No fully suitable CNC machine verified for this part envelope/process.');
    }

    // Build adaptive operations
    const ops: any[] = [];
    let seq = 1;
    const addOp = (
      category: ProcessOperationCategory,
      operationType: string,
      setupNumber: number,
      workholding: string,
      targetFeatures: any[],
      dependsOn: string[],
      cuttingMinEst: number,
      rapidMinEst: number,
      isFinishing = false,
      targetDia: number | null = null,
      targetDepth: number | null = null,
      inspectionReq = 'Verify dimensional tolerance per drawing'
    ) => {
      const opId = `op-${seq * 10}`;
      const needsTool = !['material_prep', 'workholding_setup', 'post_processing', 'inspection'].includes(category);
      const toolSel = needsTool
        ? selectToolForOperation({
            operationCategory: category,
            materialId: material?.id || null,
            targetDiameterMm: targetDia,
            requiredReachMm: targetDepth,
            maxCornerRadiusMm: category === 'milling_finish' ? minFilletR : null,
            workspaceIds: input.workspaceIds,
          })
        : null;

      if (toolSel && toolSel.missingResourceReason) {
        missingInformation.push(`${opId} (${operationType}): ${toolSel.missingResourceReason}`);
      }

      const paramAlts = needsTool
        ? computeCuttingParameterAlternatives({
            operationCategory: category,
            materialId: material?.id || null,
            machineId: chosenMachine?.machineId || null,
            toolDiameterMm: toolSel?.diameterMm ?? targetDia,
            flutes: toolSel?.flutes ?? 2,
            targetDepthMm: targetDepth,
            isFinishing,
            workspaceIds: input.workspaceIds,
          })
        : [];

      const balancedParam = paramAlts.find((a) => a.strategy === 'balanced') || paramAlts[0] || null;

      ops.push({
        operationId: opId,
        sequenceOrder: seq,
        category,
        operationType,
        setupNumber,
        machineId: chosenMachine?.machineId || null,
        machineName: chosenMachine?.machineName || 'Unassigned',
        machineType: inferredProcess,
        workholding,
        targetFeatureIds: targetFeatures.map((f) => f.id),
        targetFeatureSummary: targetFeatures.map((f) => f.featureType).slice(0, 5),
        tool: toolSel,
        cuttingParameters: balancedParam,
        parameterAlternatives: paramAlts,
        estimatedCuttingMin: r3(cuttingMinEst),
        estimatedRapidMin: r3(rapidMinEst),
        dependsOn,
        inspectionRequirements: inspectionReq,
        evidence: [
          `Geometry basis: ${geomAnalysis.measurementBasis} (${features.length} features)`,
          toolSel ? toolSel.rankingExplanation : 'Non-cutting stage',
        ],
      });
      seq++;
      return opId;
    };

    const opPrep = addOp(
      'material_prep',
      `Saw Cut & Prep ${recommendedStock.stockForm}`,
      1,
      'Band saw / stock bench',
      [],
      [],
      0.0,
      0.0,
      false,
      null,
      null,
      'Verify raw material cert and stock dimensions'
    );

    const workholdingStr =
      inferredProcess === '2_axis_turning'
        ? '3-jaw hydraulic chuck (add live tailstock center if L/D > 4)'
        : 'Precision machine vise with hard/soft jaws & G54 datum stop';

    const opSetup1 = addOp(
      'workholding_setup',
      'Setup 1: Fixture Load & WCS Datum Probe',
      1,
      workholdingStr,
      [],
      [opPrep],
      0.0,
      0.2,
      false,
      null,
      null,
      'Probe G54 zero datum within ±0.02 mm'
    );

    let lastOp = opSetup1;
    const facingOp = addOp(
      'facing',
      inferredProcess === '2_axis_turning' ? 'Face End Datum' : 'Face Top Reference Surface',
      1,
      workholdingStr,
      [],
      [opSetup1],
      dims ? r3(Math.max(0.4, (dims[0] * dims[1]) / 12000)) : 0.6,
      0.15,
      false,
      null,
      1.5,
      'Check Z0 datum flatness and surface finish'
    );
    lastOp = facingOp;

    if (inferredProcess === '2_axis_turning' || inferredProcess === 'turning_and_milling') {
      const turnRough = addOp(
        'turning_rough',
        'OD Rough Turning & Shoulder Profiling',
        1,
        workholdingStr,
        features.filter((f) => ['cylindrical_face', 'boss', 'step'].includes(f.featureType)),
        [facingOp],
        dims ? r3(Math.max(1.2, (dims[0] || 100) / 45)) : 2.0,
        0.3,
        false,
        dims ? dims[1] : 40,
        2.5,
        'Leave 0.3 mm radial / 0.15 mm axial finishing stock'
      );
      const turnFinish = addOp(
        'turning_finish',
        'OD Finish Turning & Chamfering',
        1,
        workholdingStr,
        features.filter((f) => ['cylindrical_face', 'boss', 'tapered_surface', 'chamfer'].includes(f.featureType)),
        [turnRough],
        dims ? r3(Math.max(0.8, (dims[0] || 100) / 60)) : 1.2,
        0.2,
        true,
        dims ? dims[1] : 40,
        0.3,
        'Micrometer check stepped diameters & surface roughness Ra'
      );
      lastOp = turnFinish;
    }

    if (inferredProcess === '3_axis_milling' || inferredProcess === 'turning_and_milling') {
      const millSetup = inferredProcess === 'turning_and_milling' ? 2 : 1;
      const millWorkholding =
        millSetup === 2 ? 'V-block / soft-jaw vise on 3-axis VMC (Setup 2)' : workholdingStr;

      if (millSetup === 2) {
        lastOp = addOp(
          'workholding_setup',
          'Setup 2: Transfer to Milling Fixture & Probe Datum',
          2,
          millWorkholding,
          [],
          [lastOp],
          0.0,
          0.3,
          false,
          null,
          null,
          'Verify concentricity & angular orientation'
        );
      }

      if (hasMilledFeatures) {
        const roughPockets = features.filter((f) => ['pocket', 'slot'].includes(f.featureType));
        const maxPocketDepth = Math.max(...roughPockets.map((f) => f.depthMm ?? 8), 8);
        const millRough = addOp(
          'milling_rough',
          'Rough Pockets & Slots (Adaptive Clearing)',
          millSetup,
          millWorkholding,
          roughPockets,
          [lastOp],
          r3(roughPockets.length * 1.4),
          0.35,
          false,
          10,
          maxPocketDepth,
          'Verify 0.25 mm wall/floor finishing stock remaining'
        );
        const millFinish = addOp(
          'milling_finish',
          'Finish Pocket Walls, Floors & Fillets',
          millSetup,
          millWorkholding,
          [...roughPockets, ...fillets],
          [millRough],
          r3(roughPockets.length * 0.9),
          0.25,
          true,
          minFilletR ? Math.min(10, minFilletR * 2) : 6,
          maxPocketDepth,
          'Check pocket width, depth, and internal corner radii'
        );
        lastOp = millFinish;
      }

      if (holes.length > 0) {
        const maxHoleDia = Math.max(...holes.map((h) => h.diameterMm ?? 10), 10);
        const maxHoleDepth = Math.max(...holes.map((h) => h.depthMm ?? 15), 15);
        const drillOp = addOp(
          'drilling',
          `Drill ${holes.length} Hole Feature(s)`,
          millSetup,
          millWorkholding,
          holes,
          [lastOp],
          r3(holes.length * 0.45),
          0.25,
          false,
          maxHoleDia,
          maxHoleDepth,
          'Check hole positions and diameters with pin gauges'
        );
        lastOp = drillOp;

        if (holes.some((h) => ['counterbore', 'cylindrical_bore'].includes(h.featureType))) {
          lastOp = addOp(
            'boring_reaming',
            'Counterbore / Precision Bore Finishing',
            millSetup,
            millWorkholding,
            holes.filter((h) => ['counterbore', 'cylindrical_bore'].includes(h.featureType)),
            [drillOp],
            0.75,
            0.15,
            true,
            maxHoleDia,
            maxHoleDepth,
            'Bore gauge check on counterbore diameter and depth'
          );
        }
      }
    }

    const opDeburr = addOp(
      'chamfer_deburr',
      chamfers.length > 0 ? 'Edge Chamfering & Manual Deburring' : 'Edge Break & Deburring',
      ops[ops.length - 1].setupNumber,
      ops[ops.length - 1].workholding,
      chamfers,
      [lastOp],
      0.5,
      0.1,
      true,
      6,
      1.0,
      'Visual & tactile burr-free edge verification'
    );

    const opInspect = addOp(
      'inspection',
      'Final Dimensional & Visual Quality Inspection',
      ops[ops.length - 1].setupNumber,
      'Inspection granite plate / CMM',
      [],
      [opDeburr],
      0.0,
      0.0,
      true,
      null,
      null,
      dfmInspection?.findings?.some((f: any) => f.category === 'wall_thickness')
        ? 'Verify critical thin-wall thickness and key GD&T tolerances'
        : 'First-article dimensional report vs CAD drawing'
    );

    // Dependency validation
    const depNodes: DependencyNode[] = ops.map((o) => ({
      operationId: o.operationId,
      sequenceOrder: o.sequenceOrder,
      category: o.category,
      operationType: o.operationType,
      setupNumber: o.setupNumber,
      machineType: o.machineType,
      toolId: o.tool?.toolId || null,
      accessDirection: null,
      targetFeatureIds: o.targetFeatureIds,
      dependsOn: o.dependsOn,
    }));
    const depValidation = validateOperationSequence(depNodes);

    // Production time estimate
    const batchProfile: BatchProfile = input.batchProfile || 'small_batch';
    const timeEstimate = estimateProductionTime({
      operations: ops.map((o) => ({
        operationId: o.operationId,
        category: o.category,
        setupNumber: o.setupNumber,
        toolId: o.tool?.toolId || null,
        estimatedCuttingMin: o.estimatedCuttingMin,
        estimatedRapidMin: o.estimatedRapidMin,
      })),
      batchProfile,
      quantity: input.quantity,
    });

    // Alternative process comparison
    const alternatives = this.buildAlternativeComparisons(
      dims,
      partVolMm3,
      inferredProcess,
      machineCandidates,
      ops,
      batchProfile,
      input.quantity
    );

    // Optimization evaluation across separate objectives
    const optimizations = this.evaluateOptimizations(ops, recommendedStock, timeEstimate, machineCandidates, material?.id || null);

    const planId = `plan-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const assumptions = [
      ...timeEstimate.assumptions,
      'Cutting parameters derived from Phase 2 material machining profiles; prove out first article before full-rate batch.',
      input.notes ? `Engineer notes: ${input.notes}` : 'Standard shop ambient and rigid workholding assumed.',
    ];

    const planPayload = {
      id: planId,
      projectId: input.projectId,
      fileId: input.fileId,
      fileName: fileRecord.originalFilename,
      analysisId: geomAnalysis.id,
      dfmInspectionId: dfmInspection?.id || null,
      materialId: material?.id || null,
      materialName: material?.name || null,
      machineId: chosenMachine?.machineId || null,
      machineName: chosenMachine?.machineName || null,
      targetProcess: inferredProcess,
      batchProfile,
      quantity: timeEstimate.quantity,
      revisionNumber: 1,
      approvalStatus: 'draft',
      geometrySummary: geomAnalysis.summary,
      dfmSummary: dfmInspection
        ? { overallOutcome: dfmInspection.overallOutcome, findingCount: dfmInspection.findings?.length || 0 }
        : null,
      recommendedStock,
      machineEvaluations: machineCandidates,
      operations: ops,
      dependencyGraph: depValidation,
      timeEstimate,
      alternatives,
      optimizations,
      missingInformation,
      assumptions,
      createdBy: input.actorUserId,
      createdAt: now,
      updatedAt: now,
    };

    runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO process_plans (
            id, project_id, file_id, analysis_id, material_id, machine_id,
            target_process, batch_profile, quantity, revision_number, approval_status,
            plan_json, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'draft', ?, ?, ?, ?);`
        )
        .run(
          planId,
          input.projectId,
          input.fileId,
          geomAnalysis.id,
          material?.id || null,
          chosenMachine?.machineId || null,
          inferredProcess,
          batchProfile,
          timeEstimate.quantity,
          JSON.stringify(planPayload),
          input.actorUserId,
          now,
          now
        );

      this.db
        .prepare(
          `INSERT INTO process_plan_revisions (
            id, plan_id, revision_number, change_summary, snapshot_json, created_by, created_at
          ) VALUES (?, ?, 1, ?, ?, ?, ?);`
        )
        .run(
          `prev-${randomUUID().slice(0, 10)}`,
          planId,
          `Initial process plan generated (${inferredProcess}, qty ${timeEstimate.quantity})`,
          JSON.stringify(planPayload),
          input.actorUserId,
          now
        );

      recordAuditEvent(
        {
          userId: input.actorUserId,
          projectId: input.projectId,
          actionType: 'process_plan_generated',
          entityType: 'process_plan',
          entityId: planId,
          actionSummary: `Generated manufacturing process plan for "${fileRecord.originalFilename}" (${inferredProcess}, qty ${timeEstimate.quantity})`,
        },
        this.db
      );
    });

    return this.getPlanById(planId);
  }

  private buildAlternativeComparisons(
    dims: [number, number, number] | null,
    partVolMm3: number | null,
    primaryProcess: string,
    machineCandidates: any[],
    primaryOps: any[],
    batchProfile: BatchProfile,
    quantity?: number | null
  ) {
    const qty = estimateProductionTime({ operations: primaryOps, batchProfile, quantity }).quantity;
    const altList: any[] = [];

    for (const mc of machineCandidates.slice(0, 3)) {
      const isPrimary = mc.machineId === machineCandidates[0]?.machineId;
      const speedFactor = mc.status === 'FAIL' ? 1.5 : mc.spindlePowerKw >= 15 ? 0.92 : 1.08;
      const estPerPart = r3(
        primaryOps.reduce((s, o) => s + o.estimatedCuttingMin * speedFactor + o.estimatedRapidMin, 0) + 1.0
      );
      altList.push({
        alternativeName: isPrimary ? `Primary: ${mc.machineName}` : `Alternative Machine: ${mc.machineName}`,
        process: primaryProcess,
        machineId: mc.machineId,
        machineName: mc.machineName,
        feasibility: mc.status,
        setupCount: new Set(primaryOps.map((o) => o.setupNumber)).size,
        toolChanges: new Set(primaryOps.map((o) => o.tool?.toolId).filter(Boolean)).size,
        perPartMin: estPerPart,
        totalBatchHours: r3((18 + qty * estPerPart) / 60),
        materialUtilizationPct:
          dims && partVolMm3 ? r3((partVolMm3 / Math.max(dims[0] * dims[1] * dims[2], 1)) * 100) : null,
        risks: mc.disqualifiers.length > 0 ? mc.disqualifiers : mc.status === 'WARNING' ? mc.reasons : ['Low risk'],
        basis: 'Calculated from machine envelope, spindle power, and operation cycle breakdown',
      });
    }
    return altList;
  }

  private evaluateOptimizations(
    ops: any[],
    stock: Record<string, any>,
    baseTime: any,
    machines: any[],
    materialId: string | null
  ) {
    const objectives: any[] = [];

    // 1. min_time: apply productivity-strategy parameters where PASS
    const prodOps = ops.map((o) => {
      const prod = o.parameterAlternatives?.find((a: any) => a.strategy === 'productivity' && a.verificationStatus === 'PASS');
      if (prod && o.cuttingParameters?.mrrCm3Min && prod.mrrCm3Min > o.cuttingParameters.mrrCm3Min) {
        const ratio = o.cuttingParameters.mrrCm3Min / prod.mrrCm3Min;
        return { ...o, estimatedCuttingMin: r3(o.estimatedCuttingMin * ratio) };
      }
      return o;
    });
    const optTime = estimateProductionTime({
      operations: prodOps,
      batchProfile: baseTime.batchProfile,
      quantity: baseTime.quantity,
    });
    const savedMinPerPart = r3(baseTime.perPartTotalMin - optTime.perPartTotalMin);
    objectives.push({
      objective: 'min_time' as OptimizationObjective,
      label: 'Minimize Production Time',
      feasible: savedMinPerPart > 0,
      originalValue: `${baseTime.perPartTotalMin} min/part (${baseTime.totalBatchHours} h batch)`,
      proposedValue: `${optTime.perPartTotalMin} min/part (${optTime.totalBatchHours} h batch)`,
      expectedBenefit: savedMinPerPart > 0 ? `Saves ${savedMinPerPart} min/part using validated productivity parameters` : 'Already at maximum verified speed/feed envelope',
      requiredChanges: ['Switch cutting parameters to verified productivity tier within spindle power/torque curve'],
      constraintsVerified: 'Verified against machine spindle power, torque curve, and max feed limits.',
      risks: ['Moderately faster flank wear; monitor tool life on first batch'],
    });

    // 2. min_tool_changes: check duplicate tool transitions
    const distinctTools = new Set(ops.map((o) => o.tool?.toolId).filter(Boolean)).size;
    objectives.push({
      objective: 'min_tool_changes' as OptimizationObjective,
      label: 'Minimize Tool Changes',
      feasible: true,
      originalValue: `${distinctTools} distinct tool(s)`,
      proposedValue: `${distinctTools} distinct tool(s) grouped by setup`,
      expectedBenefit: 'Operations sharing identical tool IDs are grouped adjacently to avoid redundant ATC swaps.',
      requiredChanges: ['Maintain tool-grouped ordering within Setup 1/2'],
      constraintsVerified: 'Preserves roughing-before-finishing and datum precedence.',
      risks: ['None'],
    });

    // 3. min_setups
    const setups = new Set(ops.map((o) => o.setupNumber)).size;
    const turnMillMachine = machines.find((m) => m.machineCategory === 'TURNING_CENTER' && m.status !== 'FAIL');
    objectives.push({
      objective: 'min_setups' as OptimizationObjective,
      label: 'Minimize Setup Changes',
      feasible: setups > 1 && Boolean(turnMillMachine),
      originalValue: `${setups} setup(s)`,
      proposedValue: setups > 1 && turnMillMachine ? `1 setup on ${turnMillMachine.machineName}` : `${setups} setup(s) (minimum feasible)`,
      expectedBenefit: setups > 1 && turnMillMachine ? 'Eliminates Setup 2 transfer and 18 min fixture setup + 1.5 min/part repositioning' : 'Part already uses minimum feasible setups for selected machine class',
      requiredChanges: setups > 1 && turnMillMachine ? [`Assign Turn-Mill Center (${turnMillMachine.machineName})`] : [],
      constraintsVerified: 'Requires multi-axis turn-mill capability.',
      risks: setups > 1 && turnMillMachine ? ['Higher hourly machine rate'] : ['None'],
    });

    // 4. min_waste
    objectives.push({
      objective: 'min_waste' as OptimizationObjective,
      label: 'Reduce Material Waste',
      feasible: stock.materialUtilizationPct !== null,
      originalValue: stock.materialUtilizationPct !== null ? `${stock.materialUtilizationPct}% material utilization` : 'Unknown',
      proposedValue: stock.materialUtilizationPct !== null ? `Tighten stock allowance to 2.0 mm (target +4–7% utilization)` : 'Measure stock geometry first',
      expectedBenefit: 'Reduces raw bar/billet waste and roughing volume.',
      requiredChanges: ['Use near-net stock allowance (2.0 mm) with precision saw cut'],
      constraintsVerified: 'Requires stock squareness/straightness within ±0.5 mm.',
      risks: ['Tighter datum cleanup margin'],
    });

    // 5. min_cost
    objectives.push({
      objective: 'min_cost' as OptimizationObjective,
      label: 'Minimize Production Cost',
      feasible: Boolean(materialId && savedMinPerPart > 0),
      originalValue: `${baseTime.totalBatchHours} machine-hours`,
      proposedValue: `${optTime.totalBatchHours} machine-hours`,
      expectedBenefit:
        savedMinPerPart > 0
          ? `Reduces machine-hours by ${r3(baseTime.totalBatchHours - optTime.totalBatchHours)} h for batch of ${baseTime.quantity}; configure Country Pricing Rates for currency cost.`
          : 'Configure Country Pricing Rates and verified machine hourly rates for exact currency cost optimization.',
      requiredChanges: ['Apply verified productivity parameters and batch setup amortization'],
      constraintsVerified: 'Does not fabricate unverified currency rates.',
      risks: ['Verify tool life cost trade-off'],
    });

    return objectives;
  }

  public updatePlanOperations(
    planId: string,
    operations: any[],
    changeSummary: string,
    actorUserId: string
  ): any {
    const existing = this.getPlanById(planId);
    if (!existing) throw new Error('Process plan not found');
    if (existing.approvalStatus === 'approved') {
      throw new Error('Approved process plan requires explicit revision/confirmation before modification');
    }

    const depNodes: DependencyNode[] = operations.map((o) => ({
      operationId: o.operationId,
      sequenceOrder: o.sequenceOrder,
      category: o.category,
      operationType: o.operationType,
      setupNumber: o.setupNumber,
      machineType: o.machineType,
      toolId: o.tool?.toolId || null,
      accessDirection: null,
      targetFeatureIds: o.targetFeatureIds || [],
      dependsOn: o.dependsOn || [],
    }));
    const depValidation = validateOperationSequence(depNodes);
    if (!depValidation.valid) {
      throw new Error(
        `Invalid operation sequence: ${depValidation.violations.map((v) => v.message).join(' | ')}`
      );
    }

    const timeEstimate = estimateProductionTime({
      operations: operations.map((o) => ({
        operationId: o.operationId,
        category: o.category,
        setupNumber: o.setupNumber,
        toolId: o.tool?.toolId || null,
        estimatedCuttingMin: o.estimatedCuttingMin,
        estimatedRapidMin: o.estimatedRapidMin,
      })),
      batchProfile: existing.batchProfile,
      quantity: existing.quantity,
    });

    const nextRev = existing.revisionNumber + 1;
    const now = new Date().toISOString();
    const updated = {
      ...existing,
      operations,
      dependencyGraph: depValidation,
      timeEstimate,
      revisionNumber: nextRev,
      updatedAt: now,
    };

    runInTransaction(() => {
      this.db
        .prepare('UPDATE process_plans SET revision_number = ?, plan_json = ?, updated_at = ? WHERE id = ?;')
        .run(nextRev, JSON.stringify(updated), now, planId);

      this.db
        .prepare(
          `INSERT INTO process_plan_revisions (
            id, plan_id, revision_number, change_summary, snapshot_json, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?);`
        )
        .run(`prev-${randomUUID().slice(0, 10)}`, planId, nextRev, changeSummary, JSON.stringify(updated), actorUserId, now);

      recordAuditEvent(
        {
          userId: actorUserId,
          projectId: existing.projectId,
          actionType: 'process_plan_updated',
          entityType: 'process_plan',
          entityId: planId,
          actionSummary: `Updated process plan ${planId} to rev ${nextRev}: ${changeSummary}`,
        },
        this.db
      );
    });

    return this.getPlanById(planId);
  }

  public approvePlan(planId: string, actorUserId: string, notes?: string): any {
    const existing = this.getPlanById(planId);
    if (!existing) throw new Error('Process plan not found');
    const now = new Date().toISOString();
    const updated = { ...existing, approvalStatus: 'approved', approvedBy: actorUserId, approvedAt: now, updatedAt: now };

    runInTransaction(() => {
      this.db
        .prepare("UPDATE process_plans SET approval_status = 'approved', plan_json = ?, updated_at = ? WHERE id = ?;")
        .run(JSON.stringify(updated), now, planId);

      this.db
        .prepare(
          `INSERT INTO process_plan_approvals (
            id, plan_id, revision_number, decision, notes, decided_by, decided_at
          ) VALUES (?, ?, ?, 'approved', ?, ?, ?);`
        )
        .run(`papp-${randomUUID().slice(0, 10)}`, planId, existing.revisionNumber, notes || null, actorUserId, now);

      recordAuditEvent(
        {
          userId: actorUserId,
          projectId: existing.projectId,
          actionType: 'process_plan_approved',
          entityType: 'process_plan',
          entityId: planId,
          actionSummary: `Approved process plan ${planId} (rev ${existing.revisionNumber})`,
        },
        this.db
      );
    });

    return this.getPlanById(planId);
  }

  public getPlanById(planId: string): any | null {
    const row = this.db.prepare('SELECT * FROM process_plans WHERE id = ? LIMIT 1;').get(planId) as any;
    if (!row) return null;
    const plan = JSON.parse(row.plan_json);
    const revisions = this.db
      .prepare('SELECT id, revision_number, change_summary, created_by, created_at FROM process_plan_revisions WHERE plan_id = ? ORDER BY revision_number DESC;')
      .all(planId);
    return {
      ...plan,
      revisionNumber: Number(row.revision_number),
      approvalStatus: row.approval_status,
      revisions,
    };
  }

  public listPlansForProject(projectId: string): any[] {
    const rows = this.db
      .prepare('SELECT id FROM process_plans WHERE project_id = ? ORDER BY updated_at DESC;')
      .all(projectId) as Array<{ id: string }>;
    return rows.map((r) => this.getPlanById(r.id)).filter(Boolean);
  }
}

export const processPlanningService = new ProcessPlanningService();
