import { manufacturingResourceService } from '../manufacturingResourceService.js';

export type SuitabilityStatus = 'PASS' | 'WARNING' | 'FAIL' | 'INSUFFICIENT_DATA';

export interface MachineEvaluationResult {
  machineId: string;
  machineName: string;
  machineCategory: string;
  status: SuitabilityStatus;
  score: number;
  envelopeUtilizationPct: number | null;
  spindlePowerKw: number;
  spindleMaxRpm: number;
  toolChangerCapacity: number;
  reasons: string[];
  disqualifiers: string[];
}

export interface ToolSelectionResult {
  status: SuitabilityStatus;
  toolId: string | null;
  toolName: string | null;
  toolFamily: string | null;
  diameterMm: number | null;
  flutes: number | null;
  usableLengthMm: number | null;
  holderId: string | null;
  holderName: string | null;
  hasCuttingParameters: boolean;
  missingResourceReason: string | null;
  rankingExplanation: string;
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function evaluateCandidateMachines(input: {
  partDimensionsMm: [number, number, number] | null;
  requiredProcess: '2_axis_turning' | '3_axis_milling' | 'turning_and_milling';
  requiredToolCount: number;
  minRequiredRpm?: number | null;
  minRequiredPowerKw?: number | null;
  workspaceIds?: string[];
}): MachineEvaluationResult[] {
  const machines = manufacturingResourceService.listMachines({ workspaceIds: input.workspaceIds });
  const results: MachineEvaluationResult[] = [];

  for (const m of machines) {
    const reasons: string[] = [];
    const disqualifiers: string[] = [];
    let status: SuitabilityStatus = 'PASS';
    let score = 100;

    const cat = String(m.machineCategory || '').toUpperCase();
    const isLathe = cat.includes('LATHE') || cat.includes('TURNING');
    const isMill = cat.includes('VMC') || cat.includes('HMC') || cat.includes('MC');

    if (input.requiredProcess === '2_axis_turning' && !isLathe) {
      status = 'FAIL';
      score -= 60;
      disqualifiers.push(`Machine category ${m.machineCategory} is not a turning center/lathe.`);
    } else if (input.requiredProcess === '3_axis_milling' && !isMill) {
      status = 'FAIL';
      score -= 60;
      disqualifiers.push(`Machine category ${m.machineCategory} does not support 3-axis milling.`);
    } else if (input.requiredProcess === 'turning_and_milling') {
      if (cat.includes('TURNING_CENTER') || (m.controlledAxes >= 4 && isMill)) {
        reasons.push(`Supports multi-process turning/milling (${m.controlledAxes} axes).`);
      } else {
        status = 'WARNING';
        score -= 20;
        reasons.push(`Single-process machine (${m.machineCategory}); requires secondary machine transfer.`);
      }
    } else {
      reasons.push(`Matches required process (${m.machineCategory}).`);
    }

    // Envelope check
    let utilization: number | null = null;
    if (!input.partDimensionsMm) {
      if (status === 'PASS') status = 'INSUFFICIENT_DATA';
      score -= 25;
      reasons.push('Part bounding box unavailable; envelope check incomplete.');
    } else {
      const sorted = [...input.partDimensionsMm].sort((a, b) => b - a);
      const maxSpan = sorted[0];
      const midSpan = sorted[1];
      const minSpan = sorted[2];

      if (isLathe) {
        const maxDia = m.maxTurningDiameterMm ?? (m.xTravelMm ? m.xTravelMm * 2 : null);
        const maxLen = m.maxTurningLengthMm ?? m.zTravelMm ?? null;
        if (maxDia == null || maxLen == null) {
          if (status === 'PASS') status = 'INSUFFICIENT_DATA';
          score -= 20;
          reasons.push('Turning diameter/length limits missing on machine record.');
        } else if (midSpan > maxDia || maxSpan > maxLen) {
          status = 'FAIL';
          score -= 50;
          disqualifiers.push(`Part Ø${r2(midSpan)}×${r2(maxSpan)} mm exceeds turning capacity Ø${maxDia}×${maxLen} mm.`);
        } else {
          utilization = r2(Math.max(midSpan / maxDia, maxSpan / maxLen) * 100);
          reasons.push(`Turning envelope utilization ${utilization}% (capacity Ø${maxDia}×${maxLen} mm).`);
        }
      } else {
        const tx = m.xTravelMm;
        const ty = m.yTravelMm;
        const tz = m.zTravelMm;
        if (!tx || !ty || !tz) {
          if (status === 'PASS') status = 'INSUFFICIENT_DATA';
          score -= 20;
          reasons.push('X/Y/Z travel limits missing on machine record.');
        } else if (maxSpan > tx || midSpan > ty || minSpan > tz) {
          status = 'FAIL';
          score -= 50;
          disqualifiers.push(`Part (${r2(maxSpan)}×${r2(midSpan)}×${r2(minSpan)} mm) exceeds travel (${tx}×${ty}×${tz} mm).`);
        } else {
          utilization = r2(Math.max(maxSpan / tx, midSpan / ty, minSpan / tz) * 100);
          reasons.push(`Axis travel utilization ${utilization}% (${tx}×${ty}×${tz} mm).`);
        }
      }
    }

    // ATC check
    if (input.requiredToolCount > m.toolChangerCapacity) {
      status = 'FAIL';
      score -= 30;
      disqualifiers.push(`Requires ${input.requiredToolCount} tools; ATC holds ${m.toolChangerCapacity}.`);
    } else {
      reasons.push(`ATC capacity ${m.toolChangerCapacity} >= ${input.requiredToolCount} required tools.`);
    }

    // Spindle RPM & Power
    if (input.minRequiredRpm && m.spindleSpeedMaxRpm < input.minRequiredRpm) {
      if (status === 'PASS') status = 'WARNING';
      score -= 15;
      reasons.push(`Max spindle speed ${m.spindleSpeedMaxRpm} RPM < preferred ${input.minRequiredRpm} RPM.`);
    }
    if (input.minRequiredPowerKw && m.maxSpindlePowerKw < input.minRequiredPowerKw) {
      status = 'FAIL';
      score -= 35;
      disqualifiers.push(`Max spindle power ${m.maxSpindlePowerKw} kW < required ${input.minRequiredPowerKw} kW.`);
    }

    // Prefer tighter utilization (avoid using oversized machine for tiny part)
    if (utilization !== null && utilization < 15) {
      score -= 5;
      reasons.push('Low envelope utilization (<15%); machine may be oversized for this part.');
    }

    results.push({
      machineId: m.id,
      machineName: `${m.manufacturer} ${m.model}`,
      machineCategory: m.machineCategory,
      status,
      score: Math.max(0, Math.round(score)),
      envelopeUtilizationPct: utilization,
      spindlePowerKw: m.maxSpindlePowerKw,
      spindleMaxRpm: m.spindleSpeedMaxRpm,
      toolChangerCapacity: m.toolChangerCapacity,
      reasons,
      disqualifiers,
    });
  }

  const rankOrder: Record<SuitabilityStatus, number> = { PASS: 0, WARNING: 1, INSUFFICIENT_DATA: 2, FAIL: 3 };
  return results.sort((a, b) => rankOrder[a.status] - rankOrder[b.status] || b.score - a.score);
}

export function selectToolForOperation(input: {
  operationCategory: string;
  materialId?: string | null;
  targetDiameterMm?: number | null;
  requiredReachMm?: number | null;
  maxCornerRadiusMm?: number | null;
  workspaceIds?: string[];
}): ToolSelectionResult {
  const allTools = manufacturingResourceService.listCuttingTools({ workspaceIds: input.workspaceIds });
  const holders = manufacturingResourceService.listToolHolders({ workspaceIds: input.workspaceIds });

  const famWant: Record<string, string[]> = {
    facing: ['FACE_MILL', 'END_MILL', 'TURNING_INSERT'],
    turning_rough: ['TURNING_INSERT', 'BORING_BAR'],
    turning_finish: ['TURNING_INSERT', 'BORING_BAR'],
    milling_rough: ['END_MILL', 'FACE_MILL'],
    milling_finish: ['END_MILL', 'BALL_NOSE'],
    drilling: ['DRILL'],
    boring_reaming: ['BORING_BAR', 'REAMER', 'END_MILL'],
    chamfer_deburr: ['CHAMFER_MILL', 'END_MILL', 'SPOT_DRILL'],
  };
  const preferredFamilies = famWant[input.operationCategory] || ['END_MILL'];

  let candidates = allTools.filter((t: any) => preferredFamilies.includes(String(t.toolFamily).toUpperCase()));
  if (candidates.length === 0) {
    return {
      status: 'INSUFFICIENT_DATA',
      toolId: null,
      toolName: null,
      toolFamily: preferredFamilies[0],
      diameterMm: null,
      flutes: null,
      usableLengthMm: null,
      holderId: null,
      holderName: null,
      hasCuttingParameters: false,
      missingResourceReason: `No cutting tool in catalog matches family ${preferredFamilies.join(' / ')} for ${input.operationCategory}.`,
      rankingExplanation: 'No matching tool family found in Cutting Tool Library; tool dimensions were not invented.',
    };
  }

  // Filter by diameter / reach constraints when specified
  const scored = candidates.map((t: any) => {
    let score = 100;
    const notes: string[] = [];
    const dia = t.cuttingDiameterMm ?? null;
    const reach = t.usableLengthMm ?? t.fluteLengthMm ?? null;

    if (input.targetDiameterMm && dia) {
      if (input.operationCategory === 'drilling') {
        const diff = Math.abs(dia - input.targetDiameterMm);
        if (diff > 0.5) score -= 40 + diff;
        else notes.push(`Matches hole Ø${input.targetDiameterMm} mm.`);
      } else if (dia > input.targetDiameterMm) {
        score -= 50;
        notes.push(`Tool Ø${dia} mm exceeds feature width/Ø${input.targetDiameterMm} mm.`);
      }
    }

    if (input.maxCornerRadiusMm && dia && dia > input.maxCornerRadiusMm * 2 + 0.1) {
      score -= 45;
      notes.push(`Tool Ø${dia} mm > 2× corner radius (${input.maxCornerRadiusMm} mm).`);
    }

    if (input.requiredReachMm && reach && reach < input.requiredReachMm) {
      score -= 55;
      notes.push(`Usable reach ${reach} mm < required depth ${input.requiredReachMm} mm.`);
    }

    const matCompat = input.materialId
      ? manufacturingResourceService.getCompatibleToolsForMaterial(input.materialId, { workspaceIds: input.workspaceIds }).some((ct: any) => ct.id === t.id)
      : true;
    if (!matCompat) score -= 35;

    const params = manufacturingResourceService.listCuttingParameters({
      toolId: t.id,
      materialId: input.materialId || undefined,
      workspaceIds: input.workspaceIds,
    });
    if (params.length > 0) score += 10;

    return { tool: t, score, matCompat, hasParams: params.length > 0, notes };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  const t = best.tool;
  const holder = holders.find((h: any) => !t.holderType || String(h.holderInterface).includes(String(t.holderType))) || holders[0] || null;

  const isInsufficient = best.score < 50;
  return {
    status: isInsufficient ? 'WARNING' : 'PASS',
    toolId: t.id,
    toolName: t.name,
    toolFamily: t.toolFamily,
    diameterMm: t.cuttingDiameterMm ?? null,
    flutes: t.flutes ?? null,
    usableLengthMm: t.usableLengthMm ?? t.fluteLengthMm ?? null,
    holderId: holder?.id || null,
    holderName: holder ? `${holder.name} (${holder.holderInterface})` : null,
    hasCuttingParameters: best.hasParams,
    missingResourceReason: isInsufficient ? best.notes.join(' ') : null,
    rankingExplanation: `Selected ${t.name} (${t.toolFamily}, Ø${t.cuttingDiameterMm ?? '?'} mm) — score ${best.score}${best.hasParams ? ', verified cutting data present' : ', no explicit cutting parameter record'}.`,
  };
}
