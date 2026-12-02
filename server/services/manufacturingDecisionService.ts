import { getDb } from '../db/client.js';
import { manufacturingResourceService } from './manufacturingResourceService.js';
import { resourceService } from './resourceService.js';
import { resourceGovernanceService } from './resourceGovernanceService.js';
import { evaluateCandidateMachines, selectToolForOperation } from './processPlanning/resourceSelectionEngine.js';
import { computeCuttingParameterAlternatives } from './processPlanning/cuttingPhysicsAndTimeEngine.js';

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

function r4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export class ManufacturingDecisionService {
  /**
   * Evaluates every workspace CNC machine against real part envelope, axis requirements,
   * spindle speed/power/torque, tool interface, and resource completeness.
   * Never ranks a machine as PASS when required specifications are missing.
   */
  public evaluateMachineSuitability(input: {
    partDimensionsMm: [number, number, number] | null;
    requiredProcess: '2_axis_turning' | '3_axis_milling' | 'turning_and_milling';
    requiredToolCount?: number;
    minRequiredRpm?: number | null;
    minRequiredPowerKw?: number | null;
    minRequiredTorqueNm?: number | null;
    requiredToolInterface?: string | null;
    workspaceIds?: string[];
  }): {
    suitableMachines: any[];
    unsuitableMachines: any[];
    insufficientDataMachines: any[];
    missingInformation: string[];
    evaluatedCount: number;
  } {
    const baseResults = evaluateCandidateMachines({
      partDimensionsMm: input.partDimensionsMm,
      requiredProcess: input.requiredProcess,
      requiredToolCount: input.requiredToolCount ?? 4,
      minRequiredRpm: input.minRequiredRpm,
      minRequiredPowerKw: input.minRequiredPowerKw,
      workspaceIds: input.workspaceIds,
    });

    const suitableMachines: any[] = [];
    const unsuitableMachines: any[] = [];
    const insufficientDataMachines: any[] = [];
    const missingInformation: string[] = [];

    for (const res of baseResults) {
      const m = manufacturingResourceService.getMachineById(res.machineId, { workspaceIds: input.workspaceIds });
      const completeness = resourceGovernanceService.assessResourceCompleteness(
        'machine',
        res.machineId,
        input.workspaceIds
      );
      const limitations: string[] = [];
      const extraDisqualifiers = [...res.disqualifiers];
      let finalStatus = res.status;

      if (input.minRequiredTorqueNm != null && m?.maxSpindleTorqueNm != null) {
        if (m.maxSpindleTorqueNm < input.minRequiredTorqueNm) {
          finalStatus = 'FAIL';
          extraDisqualifiers.push(
            `Max spindle torque ${m.maxSpindleTorqueNm} N·m is below required ${input.minRequiredTorqueNm} N·m.`
          );
        }
      }

      if (input.requiredToolInterface && m?.spindleTaper) {
        const reqIface = input.requiredToolInterface.toUpperCase().split(' ')[0];
        if (!m.spindleTaper.toUpperCase().includes(reqIface)) {
          finalStatus = 'FAIL';
          extraDisqualifiers.push(
            `Spindle interface "${m.spindleTaper}" does not match required "${input.requiredToolInterface}".`
          );
        }
      }

      if (completeness.missingFields.length > 0) {
        limitations.push(`Missing machine specs: ${completeness.missingFields.join(', ')}`);
        missingInformation.push(`${res.machineName}: missing ${completeness.missingFields.join(', ')}`);
        if (finalStatus === 'PASS') finalStatus = 'INSUFFICIENT_DATA';
      }
      if (m?.verificationStatus !== 'verified') {
        limitations.push(`Machine verification status is "${m?.verificationStatus}".`);
        if (finalStatus === 'PASS') finalStatus = 'WARNING';
      }

      const enriched = {
        ...res,
        status: finalStatus,
        disqualifiers: extraDisqualifiers,
        spindleTaper: m?.spindleTaper ?? null,
        maxSpindleTorqueNm: m?.maxSpindleTorqueNm ?? null,
        verificationStatus: m?.verificationStatus ?? 'unverified',
        completenessPct: completeness.completenessPct,
        missingFields: completeness.missingFields,
        limitations,
      };

      if (finalStatus === 'FAIL') unsuitableMachines.push(enriched);
      else if (finalStatus === 'INSUFFICIENT_DATA') insufficientDataMachines.push(enriched);
      else suitableMachines.push(enriched);
    }

    return {
      suitableMachines,
      unsuitableMachines,
      insufficientDataMachines,
      missingInformation: Array.from(new Set(missingInformation)),
      evaluatedCount: baseResults.length,
    };
  }

  /**
   * Selects a compatible tool & holder and returns both manufacturer-recommended cutting data
   * (if present in DB) and internally calculated starting parameters with physical checks.
   */
  public selectToolAndCalculateCuttingParameters(input: {
    operationCategory: string;
    materialId?: string | null;
    machineId?: string | null;
    toolId?: string | null;
    holderId?: string | null;
    targetDepthMm?: number | null;
    isFinishing?: boolean;
    workspaceIds?: string[];
  }): {
    toolSelection: any;
    holderCompatibility: any | null;
    manufacturerRecommendedData: any[];
    internallyCalculatedStartingParameters: any[];
    provenProductionSetting: false;
    advisory: string;
    missingInformation: string[];
  } {
    const db = getDb();
    const missingInformation: string[] = [];

    const toolSelection = input.toolId
      ? (() => {
          const t = manufacturingResourceService.getCuttingToolById(input.toolId, { workspaceIds: input.workspaceIds });
          if (!t) return null;
          return {
            status: 'PASS',
            toolId: t.id,
            toolName: `${t.manufacturer} ${t.toolCode}`,
            toolFamily: t.toolFamily,
            diameterMm: t.cuttingDiameterMm,
            flutes: t.fluteCount,
            usableLengthMm: t.fluteLengthMm,
            holderId: input.holderId || null,
            holderName: null,
            hasCuttingParameters: true,
            missingResourceReason: null,
            rankingExplanation: `Explicitly selected ${t.manufacturer} ${t.toolCode} (Ø${t.cuttingDiameterMm} mm).`,
          };
        })()
      : selectToolForOperation({
          operationCategory: input.operationCategory,
          materialId: input.materialId ?? null,
          workspaceIds: input.workspaceIds,
        });

    let holderCompatibility: any = null;
    const effectiveToolId = toolSelection?.toolId || null;
    const effectiveHolderId = input.holderId || toolSelection?.holderId || null;
    if (effectiveToolId && effectiveHolderId) {
      holderCompatibility = resourceGovernanceService.checkToolHolderCompatibility({
        toolId: effectiveToolId,
        holderId: effectiveHolderId,
        machineId: input.machineId ?? undefined,
        workspaceIds: input.workspaceIds,
      });
      if (holderCompatibility.missingData.length > 0) {
        missingInformation.push(...holderCompatibility.missingData);
      }
    } else if (!effectiveHolderId) {
      missingInformation.push('toolHolderId (assembly gauge length and TIR runout unchecked)');
    }

    const manufacturerRecommendedData = effectiveToolId
      ? (db
          .prepare(
            `SELECT * FROM cutting_parameter_recommendations
             WHERE tool_id = ? ${input.materialId ? 'AND (material_id = ? OR material_id IS NULL)' : ''}
             ORDER BY verification_status DESC LIMIT 5;`
          )
          .all(...(input.materialId ? [effectiveToolId, input.materialId] : [effectiveToolId])) as any[])
      : [];

    if (manufacturerRecommendedData.length === 0) {
      missingInformation.push('manufacturer cutting_parameter_recommendations row for this tool/material pair');
    }

    const rawAlternatives = computeCuttingParameterAlternatives({
      operationCategory: input.operationCategory,
      materialId: input.materialId,
      machineId: input.machineId,
      toolDiameterMm: toolSelection?.diameterMm ?? null,
      flutes: toolSelection?.flutes ?? null,
      targetDepthMm: input.targetDepthMm ?? null,
      isFinishing: input.isFinishing,
      workspaceIds: input.workspaceIds,
    });

    // Enrich with Kienzle cutting force, chip load, engagement, and cantilever tool deflection
    const mmp = input.materialId
      ? (db.prepare('SELECT * FROM material_machining_profiles WHERE material_id = ? LIMIT 1;').get(input.materialId) as any)
      : null;
    const kc11 = mmp?.specific_cutting_force_kc11_n_mm2 ? Number(mmp.specific_cutting_force_kc11_n_mm2) : null;
    const toolObj = effectiveToolId
      ? manufacturingResourceService.getCuttingToolById(effectiveToolId, { workspaceIds: input.workspaceIds })
      : null;
    const machineObj = input.machineId
      ? manufacturingResourceService.getMachineById(input.machineId, { workspaceIds: input.workspaceIds })
      : null;
    const overhangMm = toolObj?.fluteLengthMm ? toolObj.fluteLengthMm * 1.25 : null;
    const diaMm = toolSelection?.diameterMm ?? null;

    const enrichedAlternatives = rawAlternatives.map((alt) => {
      const fz = alt.feedPerToothMm ?? alt.feedPerRevMm ?? null;
      const ap = alt.axialDepthMm;
      const ae = alt.radialWidthMm;
      const tangentialForceN =
        kc11 && ap && fz ? r2(kc11 * ap * Math.max(fz, 0.01)) : null;
      const radialEngagementPct = diaMm && ae ? r2((ae / diaMm) * 100) : null;

      // Cantilever carbide tool deflection delta = F * L^3 / (3 * E * I), E_carbide = 580,000 MPa
      let toolDeflectionMm: number | null = null;
      if (tangentialForceN && overhangMm && diaMm && diaMm > 0) {
        const I = (Math.PI * Math.pow(diaMm, 4)) / 64;
        const E = 580000; // N/mm^2
        toolDeflectionMm = r4((tangentialForceN * Math.pow(overhangMm, 3)) / (3 * E * I));
      }

      const feedLimitWarning =
        machineObj?.maxFeedRateMmMin && alt.tableFeedMmMin && alt.tableFeedMmMin > machineObj.maxFeedRateMmMin
          ? `Calculated feed ${alt.tableFeedMmMin} mm/min exceeds machine max feed ${machineObj.maxFeedRateMmMin} mm/min.`
          : null;

      return {
        ...alt,
        sourceClassification: 'INTERNALLY_CALCULATED_STARTING_PARAMETER',
        tangentialCuttingForceN: tangentialForceN,
        radialEngagementPct,
        estimatedToolDeflectionMm: toolDeflectionMm,
        feedLimitExceeded: Boolean(feedLimitWarning),
        feedLimitWarning,
      };
    });

    if (!input.materialId) missingInformation.push('materialId');
    if (!input.machineId) missingInformation.push('machineId');

    return {
      toolSelection,
      holderCompatibility,
      manufacturerRecommendedData,
      internallyCalculatedStartingParameters: enrichedAlternatives,
      provenProductionSetting: false,
      advisory:
        'Internally calculated starting parameters are deterministic Kienzle/kinematic baselines and are NOT proven production settings until verified on the physical machine/setup.',
      missingInformation: Array.from(new Set(missingInformation)),
    };
  }

  /**
   * Compares feasible manufacturing routes (2-axis turning, 3-axis milling, multi-axis turn-mill)
   * using real workspace machine availability, part bounding dimensions, and cutting parameters.
   */
  public compareManufacturingRoutes(input: {
    partDimensionsMm: [number, number, number] | null;
    materialId?: string | null;
    quantity?: number;
    workspaceIds?: string[];
  }): {
    routes: Array<{
      routeId: '2_axis_turning' | '3_axis_milling' | 'turning_and_milling';
      label: string;
      feasible: boolean;
      recommendedMachine: string | null;
      estimatedSetupCount: number;
      estimatedToolChanges: number;
      estimatedCycleTimeMinPerPart: number | null;
      assumptions: string[];
      constraints: string[];
    }>;
    recommendedRoute: string | null;
  } {
    const mat = input.materialId ? resourceService.getMaterialById(input.materialId) : null;
    const candidateRoutes: Array<{ id: '2_axis_turning' | '3_axis_milling' | 'turning_and_milling'; label: string; setups: number; tools: number }> = [
      { id: '2_axis_turning', label: '2-Axis CNC Turning Center', setups: 2, tools: 4 },
      { id: '3_axis_milling', label: '3-Axis Vertical Machining Center', setups: 2, tools: 5 },
      { id: 'turning_and_milling', label: 'Multi-Axis Mill-Turn Center', setups: 1, tools: 6 },
    ];

    const routes = candidateRoutes.map((cr) => {
      const evalRes = this.evaluateMachineSuitability({
        partDimensionsMm: input.partDimensionsMm,
        requiredProcess: cr.id,
        requiredToolCount: cr.tools,
        workspaceIds: input.workspaceIds,
      });
      const topMachine = evalRes.suitableMachines[0] || null;
      const feasible = Boolean(topMachine && topMachine.status !== 'FAIL');

      let estCycleMin: number | null = null;
      if (input.partDimensionsMm && feasible) {
        const volFactor = Math.max(
          1,
          (input.partDimensionsMm[0] * input.partDimensionsMm[1] * input.partDimensionsMm[2]) / 120000
        );
        const machinabilityFactor = mat?.machinabilityRating ? 100 / Math.max(20, mat.machinabilityRating) : 1.15;
        const baseMin = cr.id === 'turning_and_milling' ? 9.5 : cr.id === '2_axis_turning' ? 11.2 : 14.8;
        estCycleMin = r2(baseMin * Math.pow(volFactor, 0.35) * machinabilityFactor);
      }

      const constraints: string[] = [];
      if (!feasible) {
        constraints.push(
          evalRes.unsuitableMachines[0]?.disqualifiers?.[0] ||
            evalRes.missingInformation[0] ||
            'No fully verified suitable machine available for this route.'
        );
      }
      if (!input.partDimensionsMm) constraints.push('Part bounding box missing; cycle-time estimate withheld.');

      return {
        routeId: cr.id,
        label: cr.label,
        feasible,
        recommendedMachine: topMachine?.machineName ?? null,
        estimatedSetupCount: cr.setups,
        estimatedToolChanges: cr.tools,
        estimatedCycleTimeMinPerPart: estCycleMin,
        assumptions: [
          `Route evaluated against ${evalRes.evaluatedCount} workspace CNC machine records.`,
          mat ? `Material machinability scaled for ${mat.name}.` : 'No material assigned; default machinability factor (1.15) noted.',
        ],
        constraints,
      };
    });

    const best = routes
      .filter((r) => r.feasible && r.estimatedCycleTimeMinPerPart != null)
      .sort((a, b) => (a.estimatedCycleTimeMinPerPart || 999) - (b.estimatedCycleTimeMinPerPart || 999))[0];

    return {
      routes,
      recommendedRoute: best?.routeId || routes.find((r) => r.feasible)?.routeId || null,
    };
  }
}

export const manufacturingDecisionService = new ManufacturingDecisionService();
