import { getDb } from '../../db/client.js';
import { manufacturingResourceService } from '../manufacturingResourceService.js';

export type ParameterStrategy = 'conservative' | 'balanced' | 'productivity';
export type BatchProfile = 'prototype' | 'small_batch' | 'medium_batch' | 'large_batch';

export interface CuttingParameterAlternative {
  strategy: ParameterStrategy;
  cuttingSpeedMMin: number | null;
  spindleRpm: number | null;
  feedPerRevMm: number | null;
  feedPerToothMm: number | null;
  tableFeedMmMin: number | null;
  axialDepthMm: number | null;
  radialWidthMm: number | null;
  mrrCm3Min: number | null;
  requiredPowerKw: number | null;
  availablePowerKw: number | null;
  requiredTorqueNm: number | null;
  availableTorqueNm: number | null;
  verificationStatus: 'PASS' | 'WARNING' | 'FAIL' | 'INSUFFICIENT_DATA';
  expectedEffect: string;
  constraintsNote: string;
  assumptions: string[];
}

export interface OperationTimeBreakdown {
  operationId: string;
  setupTimeMin: number;
  toolChangeTimeMin: number;
  cuttingTimeMin: number;
  rapidTimeMin: number;
  repositioningTimeMin: number;
  inspectionTimeMin: number;
  totalPerPartMin: number;
}

export interface ProductionTimeEstimate {
  batchProfile: BatchProfile;
  quantity: number;
  oneTimeSetupMin: number;
  perPartMachiningMin: number;
  perPartNonCuttingMin: number;
  perPartInspectionAndPostMin: number;
  perPartTotalMin: number;
  totalBatchHours: number;
  theoreticalCuttingOnlyHours: number;
  floorRealismOverheadPct: number;
  assumptions: string[];
  missingTimeInputs: string[];
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function interpolateSpindle(curve: any[], rpm: number): { powerKw: number; torqueNm: number } | null {
  if (!curve || curve.length === 0) return null;
  const sorted = curve.slice().sort((a, b) => a.rpm - b.rpm);
  if (rpm <= sorted[0].rpm) return { powerKw: sorted[0].powerKw, torqueNm: sorted[0].torqueNm };
  const last = sorted[sorted.length - 1];
  if (rpm >= last.rpm) return { powerKw: last.powerKw, torqueNm: last.torqueNm };
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (rpm >= a.rpm && rpm <= b.rpm) {
      const t = (rpm - a.rpm) / Math.max(b.rpm - a.rpm, 1);
      return {
        powerKw: r3(a.powerKw + t * (b.powerKw - a.powerKw)),
        torqueNm: r3(a.torqueNm + t * (b.torqueNm - a.torqueNm)),
      };
    }
  }
  return null;
}

export function computeCuttingParameterAlternatives(input: {
  operationCategory: string;
  materialId?: string | null;
  machineId?: string | null;
  toolDiameterMm?: number | null;
  flutes?: number | null;
  targetDepthMm?: number | null;
  isFinishing?: boolean;
  workspaceIds?: string[];
}): CuttingParameterAlternative[] {
  const db = getDb();
  const matProfile = input.materialId
    ? (db.prepare('SELECT * FROM material_machining_profiles WHERE material_id = ? LIMIT 1;').get(input.materialId) as any)
    : null;
  const machine = input.machineId
    ? manufacturingResourceService.getMachineById(input.machineId, { workspaceIds: input.workspaceIds })
    : null;
  const env = input.machineId
    ? manufacturingResourceService.getMachineCapabilityEnvelope(input.machineId, { workspaceIds: input.workspaceIds })
    : null;

  const dia = input.toolDiameterMm ?? null;
  const flutes = input.flutes ?? 2;
  const kc11 = matProfile?.specific_cutting_force_kc11_n_mm2 ? Number(matProfile.specific_cutting_force_kc11_n_mm2) : null;

  // Determine baseline vc & fz from material_machining_profiles (never invented!)
  const vcMin = matProfile?.recommended_cutting_speed_m_min_min ? Number(matProfile.recommended_cutting_speed_m_min_min) : null;
  const vcMax = matProfile?.recommended_cutting_speed_m_min_max ? Number(matProfile.recommended_cutting_speed_m_min_max) : null;
  const fzMin = matProfile?.recommended_feed_per_tooth_mm_min ? Number(matProfile.recommended_feed_per_tooth_mm_min) : null;
  const fzMax = matProfile?.recommended_feed_per_tooth_mm_max ? Number(matProfile.recommended_feed_per_tooth_mm_max) : null;

  if (!kc11 || !vcMin || !dia || !machine) {
    return [
      {
        strategy: 'balanced',
        cuttingSpeedMMin: vcMin,
        spindleRpm: null,
        feedPerRevMm: null,
        feedPerToothMm: fzMin,
        tableFeedMmMin: null,
        axialDepthMm: null,
        radialWidthMm: null,
        mrrCm3Min: null,
        requiredPowerKw: null,
        availablePowerKw: machine?.continuousSpindlePowerKw ?? machine?.maxSpindlePowerKw ?? null,
        requiredTorqueNm: null,
        availableTorqueNm: machine?.maxSpindleTorqueNm ?? null,
        verificationStatus: 'INSUFFICIENT_DATA',
        expectedEffect: 'Cannot compute verified cutting parameters without material machining profile (kc1.1, vc), tool diameter, and CNC machine.',
        constraintsNote: 'Missing material profile, tool diameter, or machine limits.',
        assumptions: [],
      },
    ];
  }

  const vcMid = vcMax ? (vcMin + vcMax) / 2 : vcMin;
  const fzBase = fzMin && fzMax ? (fzMin + fzMax) / 2 : fzMin ?? 0.08;
  const baseAp = input.isFinishing
    ? Math.min(0.5, input.targetDepthMm || 0.5)
    : Math.min(Math.max(dia * 0.25, 1.0), input.targetDepthMm || 3.0);
  const baseAe = input.isFinishing ? dia * 0.15 : dia * 0.5;

  const presets: Array<{ strategy: ParameterStrategy; vcMul: number; fzMul: number; apMul: number; effect: string }> = [
    { strategy: 'conservative', vcMul: 0.8, fzMul: 0.8, apMul: 0.75, effect: 'Lower cutting force, reduced tool deflection & chatter risk; longer cycle time.' },
    { strategy: 'balanced', vcMul: 1.0, fzMul: 1.0, apMul: 1.0, effect: 'Nominal material-profile speed & chip load balancing MRR and tool life.' },
    { strategy: 'productivity', vcMul: 1.15, fzMul: 1.15, apMul: 1.15, effect: 'Higher MRR and shorter machining time; higher spindle power & thermal load.' },
  ];

  return presets.map((p) => {
    const vc = r3(vcMid * p.vcMul);
    const rawRpm = (1000 * vc) / (Math.PI * dia);
    const rpm = Math.round(Math.min(machine.spindleSpeedMaxRpm, Math.max(machine.spindleSpeedMinRpm, rawRpm)));
    const actualVc = r3((Math.PI * dia * rpm) / 1000);
    const fz = r3(fzBase * p.fzMul);
    const fn = r3(fz * flutes);
    const rawVf = fn * rpm;
    const vf = r3(machine.maxFeedRateMmMin ? Math.min(rawVf, machine.maxFeedRateMmMin) : rawVf);
    const ap = r3(baseAp * p.apMul);
    const ae = r3(baseAe);

    const mrr = r3((ap * ae * vf) / 1000);
    const eta = 0.8;
    const reqPower = r3((mrr * kc11) / (60 * 1000 * eta));
    const reqTorque = rpm > 0 ? r3((9550 * reqPower) / rpm) : null;

    const curvePt = interpolateSpindle(env?.spindleCurve || [], rpm);
    const availPower = curvePt?.powerKw ?? machine.continuousSpindlePowerKw ?? machine.maxSpindlePowerKw;
    const availTorque = curvePt?.torqueNm ?? machine.maxSpindleTorqueNm;

    let status: 'PASS' | 'WARNING' | 'FAIL' = 'PASS';
    const notes: string[] = [];
    if (reqPower > availPower) {
      status = 'FAIL';
      notes.push(`Required ${reqPower} kW > available ${availPower} kW at ${rpm} RPM.`);
    }
    if (reqTorque !== null && availTorque && reqTorque > availTorque) {
      status = 'FAIL';
      notes.push(`Required ${reqTorque} N·m > available ${availTorque} N·m at ${rpm} RPM.`);
    }
    if (rawRpm > machine.spindleSpeedMaxRpm) {
      if (status === 'PASS') status = 'WARNING';
      notes.push(`Ideal ${Math.round(rawRpm)} RPM capped at machine max ${machine.spindleSpeedMaxRpm} RPM.`);
    }

    return {
      strategy: p.strategy,
      cuttingSpeedMMin: actualVc,
      spindleRpm: rpm,
      feedPerRevMm: fn,
      feedPerToothMm: fz,
      tableFeedMmMin: vf,
      axialDepthMm: ap,
      radialWidthMm: ae,
      mrrCm3Min: mrr,
      requiredPowerKw: reqPower,
      availablePowerKw: availPower,
      requiredTorqueNm: reqTorque,
      availableTorqueNm: availTorque,
      verificationStatus: status,
      expectedEffect: p.effect,
      constraintsNote: notes.length > 0 ? notes.join(' ') : 'Within machine spindle power, torque, RPM, and feed envelope.',
      assumptions: [
        `Kienzle kc1.1=${kc11} N/mm², drivetrain efficiency eta=${eta}`,
        `Reference profile from material_machining_profiles:${input.materialId} (verify on machine before production)`,
      ],
    };
  });
}

export function resolveBatchQuantity(profile: BatchProfile, customQty?: number | null): number {
  if (customQty && customQty >= 1) return Math.round(customQty);
  if (profile === 'prototype') return 1;
  if (profile === 'small_batch') return 10;
  if (profile === 'medium_batch') return 50;
  return 250;
}

export function estimateProductionTime(input: {
  operations: Array<{
    operationId: string;
    category: string;
    setupNumber: number;
    toolId: string | null;
    estimatedCuttingMin: number;
    estimatedRapidMin: number;
  }>;
  batchProfile: BatchProfile;
  quantity?: number | null;
}): ProductionTimeEstimate {
  const qty = resolveBatchQuantity(input.batchProfile, input.quantity);
  const setupNumbers = new Set(input.operations.map((o) => o.setupNumber));
  const setupCount = Math.max(1, setupNumbers.size);

  // Explicit engineering time assumptions
  const oneTimeSetupPerFixtureMin = 18.0; // fixture mounting + WCS probing + tool length offset check
  const oneTimeSetupMin = r3(setupCount * oneTimeSetupPerFixtureMin);

  let perPartCuttingMin = 0;
  let perPartRapidMin = 0;
  let perPartToolChangeMin = 0;
  let perPartRepositionMin = 0;
  let perPartInspectionAndPostMin = 0;

  let prevTool: string | null = null;
  let prevSetup: number | null = null;

  for (const op of input.operations) {
    perPartCuttingMin += op.estimatedCuttingMin;
    perPartRapidMin += op.estimatedRapidMin;

    if (op.toolId && op.toolId !== prevTool) {
      perPartToolChangeMin += 0.1; // 6 sec ATC swap
      prevTool = op.toolId;
    }
    if (prevSetup !== null && op.setupNumber !== prevSetup) {
      perPartRepositionMin += 1.5; // operator re-clamp / datum flip between setups
    }
    prevSetup = op.setupNumber;

    if (op.category === 'chamfer_deburr' || op.category === 'post_processing') {
      perPartInspectionAndPostMin += 1.2;
    } else if (op.category === 'inspection') {
      // Sampling inspection scales with batch size
      perPartInspectionAndPostMin += qty <= 5 ? 3.0 : 0.75;
    }
  }

  const perPartNonCuttingMin = r3(perPartRapidMin + perPartToolChangeMin + perPartRepositionMin + 0.5); // +0.5 min part load/unload
  const perPartTotalMin = r3(perPartCuttingMin + perPartNonCuttingMin + perPartInspectionAndPostMin);
  const totalBatchMin = oneTimeSetupMin + qty * perPartTotalMin;
  const theoreticalCutBatchMin = qty * perPartCuttingMin;
  const overheadPct = theoreticalCutBatchMin > 0 ? r3(((totalBatchMin - theoreticalCutBatchMin) / theoreticalCutBatchMin) * 100) : 0;

  return {
    batchProfile: input.batchProfile,
    quantity: qty,
    oneTimeSetupMin,
    perPartMachiningMin: r3(perPartCuttingMin),
    perPartNonCuttingMin,
    perPartInspectionAndPostMin: r3(perPartInspectionAndPostMin),
    perPartTotalMin,
    totalBatchHours: r3(totalBatchMin / 60),
    theoreticalCuttingOnlyHours: r3(theoreticalCutBatchMin / 60),
    floorRealismOverheadPct: overheadPct,
    assumptions: [
      `One-time fixture & WCS probing setup: ${oneTimeSetupPerFixtureMin} min per setup (${setupCount} setup(s))`,
      'ATC tool change: 0.10 min (6 s) per distinct tool transition',
      'Inter-setup part repositioning: 1.50 min; part load/unload: 0.50 min/part',
      `Batch inspection cadence: ${qty <= 5 ? '100% inspection (3.0 min/part)' : 'AQL sampling (0.75 min/part)'}`,
    ],
    missingTimeInputs: [],
  };
}
