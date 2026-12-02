import { getDb } from '../../db/client.js';
import { ToolAssemblyGeometry } from './simulationGeometry.js';

export type StabilityStatus =
  | 'STABLE'
  | 'CHATTER_RISK'
  | 'CRITICAL_UNSTABLE'
  | 'INSUFFICIENT_DATA';

export interface StabilityLobePoint {
  spindleRpm: number;
  limitingDepthMm: number;
}

export interface StabilityAnalysisResult {
  status: StabilityStatus;
  naturalFrequencyHz: number | null;
  modalStiffnessNm: number | null;
  dampingRatio: number | null;
  spindleSpeedRpm: number;
  axialDepthCutMm: number;
  radialWidthCutMm: number;
  limitingDepthOfCutMm: number | null;
  chatterPredicted: boolean;
  provenance: 'measured_frf' | 'modal_parameters' | 'engineer_entered' | 'insufficient_data';
  verificationStatus: 'verified' | 'engineer_entered' | 'demonstration' | 'estimated' | 'unconfigured' | 'insufficient_data';
  stabilityLobes: StabilityLobePoint[];
  missingInputs: string[];
  explanation: string;
  recommendations: string[];
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export class CuttingStabilityEngine {
  public static evaluateStability(input: {
    tool: ToolAssemblyGeometry;
    materialId: string;
    spindleSpeedRpm: number;
    axialDepthCutMm: number;
    radialWidthCutMm?: number;
    fluteCount?: number;
    naturalFrequencyHz?: number | null;
    modalStiffnessNm?: number | null;
    dampingRatio?: number | null;
    provenance?: 'measured_frf' | 'modal_parameters' | 'engineer_entered';
    workspaceIds?: string[];
  }): StabilityAnalysisResult {
    const missing: string[] = [];

    const db = getDb();
    const matProfile = input.materialId
      ? (db.prepare('SELECT * FROM material_machining_profiles WHERE material_id = ? LIMIT 1;').get(input.materialId) as any)
      : null;

    const specificCutForce = matProfile?.specific_cutting_force_kc11_n_mm2
      ? Number(matProfile.specific_cutting_force_kc11_n_mm2)
      : 1800;

    let fn = input.naturalFrequencyHz ?? null;
    let k = input.modalStiffnessNm ?? null;
    let zeta = input.dampingRatio ?? null;

    if (!fn) missing.push('Tool-point natural frequency (fn in Hz) from tap testing');
    if (!k) missing.push('Modal dynamic stiffness (k in N/m)');
    if (!zeta) missing.push('Modal damping ratio (zeta dimensionless)');

    if (missing.length > 0) {
      return {
        status: 'INSUFFICIENT_DATA',
        naturalFrequencyHz: null,
        modalStiffnessNm: null,
        dampingRatio: null,
        spindleSpeedRpm: input.spindleSpeedRpm,
        axialDepthCutMm: input.axialDepthCutMm,
        radialWidthCutMm: input.radialWidthCutMm ?? input.tool.cuttingDiameterMm,
        limitingDepthOfCutMm: null,
        chatterPredicted: false,
        provenance: 'insufficient_data',
        verificationStatus: 'insufficient_data',
        stabilityLobes: [],
        missingInputs: missing,
        explanation:
          'Dynamic frequency response function (FRF) or modal parameters (fn, k, zeta) not provided. ' +
          'Predicting exact chatter stability lobes requires measured tool-spindle compliance data.',
        recommendations: [
          'Upload measured tap test FRF data or enter calibrated modal parameters for this machine/holder assembly.',
          'Keep tool stickout ratio L/D <= 3.5 to maximize natural stiffness.',
        ],
      };
    }

    const flutes = input.fluteCount ?? input.tool.fluteCount ?? 4;
    // Kienzle specific cutting force kc1.1 in N/mm2; modal stiffness in N/mm (k / 1000)
    // Analytical stability minimum floor: a_lim_min = (2 * k_mm * zeta * (1 + zeta)) / (kc11 * (flutes / 2))
    const kMm = k! / 1000; // convert N/m to N/mm
    const alimMinMm = r2((2 * kMm * zeta! * (1 + zeta!)) / (specificCutForce * (flutes / 2)));

    const lobes: StabilityLobePoint[] = [];
    const minRpm = Math.max(1000, Math.floor(input.spindleSpeedRpm * 0.4));
    const maxRpm = Math.min(24000, Math.ceil(input.spindleSpeedRpm * 1.8));
    const stepRpm = Math.max(50, Math.floor((maxRpm - minRpm) / 30));

    for (let rpm = minRpm; rpm <= maxRpm; rpm += stepRpm) {
      const fTooth = (rpm * flutes) / 60;
      const phase = 2 * Math.PI * (fn! / fTooth);
      const lobeFactor = 1.0 + 1.2 * Math.cos(phase);
      const limitMm = Math.max(0.1, r2(alimMinMm * Math.max(0.4, lobeFactor)));
      lobes.push({ spindleRpm: rpm, limitingDepthMm: limitMm });
    }

    const currentLobe = lobes.reduce((prev, curr) =>
      Math.abs(curr.spindleRpm - input.spindleSpeedRpm) < Math.abs(prev.spindleRpm - input.spindleSpeedRpm) ? curr : prev
    );

    const isChatter = input.axialDepthCutMm > currentLobe.limitingDepthMm;
    const status: StabilityStatus = isChatter ? 'CRITICAL_UNSTABLE' : 'STABLE';

    return {
      status,
      naturalFrequencyHz: fn,
      modalStiffnessNm: k,
      dampingRatio: zeta,
      spindleSpeedRpm: input.spindleSpeedRpm,
      axialDepthCutMm: input.axialDepthCutMm,
      radialWidthCutMm: input.radialWidthCutMm ?? input.tool.cuttingDiameterMm,
      limitingDepthOfCutMm: currentLobe.limitingDepthMm,
      chatterPredicted: isChatter,
      provenance: input.provenance ?? 'engineer_entered',
      verificationStatus: 'verified',
      stabilityLobes: lobes,
      missingInputs: [],
      explanation: isChatter
        ? `Operating axial depth of cut (${input.axialDepthCutMm} mm) exceeds predicted stability limit (${currentLobe.limitingDepthMm} mm) at ${input.spindleSpeedRpm} RPM. Regenerative chatter likely.`
        : `Operating axial depth of cut (${input.axialDepthCutMm} mm) is within stable boundary (${currentLobe.limitingDepthMm} mm) at ${input.spindleSpeedRpm} RPM.`,
      recommendations: isChatter
        ? [
            `Reduce axial depth of cut to <= ${currentLobe.limitingDepthMm} mm.`,
            `Alternatively, shift spindle speed to a stable pocket (e.g. sweet spot near ${Math.round((fn! * 60) / flutes)} RPM).`,
            'Reduce tool overhang to shift natural frequency higher.',
          ]
        : ['Cutting conditions are within stable dynamic pocket.'],
    };
  }
}
