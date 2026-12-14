import {
  runShaftDesignCalculation,
  type ShaftDesignInput,
  type ShaftDesignMaterialSnapshot,
  type ShaftDesignResult,
} from '../../src/engineering/index.ts';
import { analysisService, type AnalysisRunRecord } from './analysisService.js';
import { executeAndSaveAnalysisPg, getAnalysisRunByIdPg } from './pgCoreService.js';
import { resourceService } from './resourceService.js';
import { isPostgresEnabled } from '../db/pgClient.js';

export function catalogMaterialSnapshot(matId: string): ShaftDesignMaterialSnapshot | null {
  const dbMat = resourceService.getMaterialById(matId);
  if (!dbMat) return null;
  const hasSource = Boolean(dbMat.sourceCitation || dbMat.specification || dbMat.sourceId);
  const verified =
    dbMat.verificationStatus === 'verified' &&
    hasSource &&
    Boolean(dbMat.designation) &&
    Boolean(dbMat.condition);
  const eRaw = Number(dbMat.elasticModulus);
  return {
    materialId: dbMat.id,
    name: dbMat.name,
    grade: dbMat.designation || dbMat.grade || null,
    yieldStrengthMPa: Number(dbMat.yieldStrength),
    ultimateTensileStrengthMPa: dbMat.tensileStrength != null ? Number(dbMat.tensileStrength) : null,
    elasticModulusMPa: Number.isFinite(eRaw) && eRaw > 0 ? (eRaw < 1000 ? eRaw * 1000 : eRaw) : null,
    provenance: verified ? 'DATABASE_VERIFIED' : 'DATABASE_UNVERIFIED',
    source: dbMat.sourceCitation || dbMat.specification || null,
    propertyBasis: verified ? 'minimum_specified' : 'typical',
  };
}

export interface ShaftDesignToolArgs {
  powerKw?: number;
  speedRpm?: number;
  torqueNm?: number;
  bendingMomentNm?: number;
  transverseForceN?: number;
  spanMm?: number;
  supportModel?: 'simply_supported_central' | 'cantilever_end';
  axialForceN?: number;
  diameterMm?: number;
  lengthMm?: number;
  sections?: Array<{ diameterMm: number; lengthMm: number }>;
  materialId?: string;
  manualYieldStrengthMPa?: number;
  manualUltimateTensileStrengthMPa?: number;
  manualElasticModulusGPa?: number;
  manualMaterialName?: string;
  targetSafetyFactor?: number;
  criterion?: 'von_mises' | 'tresca';
}

/**
 * Maps flat copilot-tool arguments to a ShaftDesignInput with explicit
 * units. Only provided fields are mapped; nothing is defaulted here —
 * the deterministic engine reports missing inputs itself.
 */
export function buildShaftDesignInputFromToolArgs(args: ShaftDesignToolArgs): ShaftDesignInput {
  const input: ShaftDesignInput = {};
  const operating: NonNullable<ShaftDesignInput['operating']> = {};
  if (args.powerKw !== undefined) operating.power = { value: args.powerKw, unit: 'kW' };
  if (args.speedRpm !== undefined) operating.speed = { value: args.speedRpm, unit: 'RPM' };
  if (args.torqueNm !== undefined) operating.torque = { value: args.torqueNm, unit: 'Nm' };
  if (Object.keys(operating).length > 0) input.operating = operating;

  const loading: NonNullable<ShaftDesignInput['loading']> = {};
  if (args.bendingMomentNm !== undefined) loading.bendingMoment = { value: args.bendingMomentNm, unit: 'Nm' };
  if (args.transverseForceN !== undefined) loading.transverseForce = { value: args.transverseForceN, unit: 'N' };
  if (args.spanMm !== undefined) loading.span = { value: args.spanMm, unit: 'mm' };
  if (args.supportModel !== undefined) loading.supportModel = args.supportModel;
  if (args.axialForceN !== undefined) loading.axialForce = { value: args.axialForceN, unit: 'N' };
  if (Object.keys(loading).length > 0) input.loading = loading;

  const geometry: NonNullable<ShaftDesignInput['geometry']> = {};
  if (args.diameterMm !== undefined) geometry.diameter = { value: args.diameterMm, unit: 'mm' };
  if (args.lengthMm !== undefined) geometry.length = { value: args.lengthMm, unit: 'mm' };
  if (args.sections !== undefined) {
    geometry.sections = args.sections.map((s) => ({
      diameter: { value: s.diameterMm, unit: 'mm' as const },
      length: { value: s.lengthMm, unit: 'mm' as const },
    }));
  }
  if (Object.keys(geometry).length > 0) input.geometry = geometry;

  if (args.materialId !== undefined || args.manualYieldStrengthMPa !== undefined) {
    input.material = {};
    if (args.materialId !== undefined) input.material.materialId = args.materialId;
    if (args.manualYieldStrengthMPa !== undefined) {
      input.material.manual = {
        name: args.manualMaterialName || 'User-supplied material',
        yieldStrength: { value: args.manualYieldStrengthMPa, unit: 'MPa' },
        ...(args.manualUltimateTensileStrengthMPa !== undefined
          ? { ultimateTensileStrength: { value: args.manualUltimateTensileStrengthMPa, unit: 'MPa' as const } }
          : {}),
        ...(args.manualElasticModulusGPa !== undefined
          ? { elasticModulus: { value: args.manualElasticModulusGPa, unit: 'GPa' as const } }
          : {}),
        sourceNote: 'Properties supplied explicitly through the copilot tool call.',
      };
    }
  }

  const requirements: NonNullable<ShaftDesignInput['requirements']> = {};
  if (args.targetSafetyFactor !== undefined) requirements.targetSafetyFactor = args.targetSafetyFactor;
  if (args.criterion !== undefined) requirements.criterion = args.criterion;
  if (Object.keys(requirements).length > 0) input.requirements = requirements;

  return input;
}

export interface ShaftDesignRunOutcome {
  saved: boolean;
  result: ShaftDesignResult;
  run: AnalysisRunRecord | null;
}

/**
 * Runs the deterministic shaft design calculation for a project.
 * PASS/FAIL results are persisted as immutable analysis runs (history is
 * preserved; nothing is overwritten). INCOMPLETE/INVALID results are
 * returned with structured issues and are not saved as engineering records.
 */
export async function runShaftDesignForProject(
  projectId: string,
  input: ShaftDesignInput,
  requestedBy: string
): Promise<ShaftDesignRunOutcome> {
  const designInput: ShaftDesignInput = { ...input, projectId };
  const result = runShaftDesignCalculation(designInput, catalogMaterialSnapshot);

  if (result.status === 'INCOMPLETE' || result.status === 'INVALID') {
    return { saved: false, result, run: null };
  }

  const analysisInput = {
    projectId,
    analysisType: 'shaft_design',
    parameters: designInput as unknown as Record<string, any>,
    requestedBy,
  };
  const run = isPostgresEnabled()
    ? await executeAndSaveAnalysisPg(analysisInput)
    : analysisService.executeAndSaveAnalysis(analysisInput);

  return { saved: true, result: run.resultsSnapshot as ShaftDesignResult, run };
}

export interface ShaftDesignComparisonRow {
  field: string;
  label: string;
  unit: string;
  left: number | string | null;
  right: number | string | null;
  delta: number | null;
  deltaPercent: number | null;
}

export interface ShaftDesignComparison {
  leftRunId: string;
  rightRunId: string;
  rows: ShaftDesignComparisonRow[];
  verdict: string;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function compareShaftDesignResults(
  left: ShaftDesignResult,
  right: ShaftDesignResult,
  leftRunId: string,
  rightRunId: string
): ShaftDesignComparison {
  const fields: Array<{ field: string; label: string; unit: string; get: (r: ShaftDesignResult) => number | null }> = [
    { field: 'torque', label: 'Torque', unit: 'Nm', get: (r) => r.operatingPoint?.torqueNm ?? null },
    { field: 'bendingMoment', label: 'Bending moment', unit: 'Nm', get: (r) => (r.normalizedInputs.bendingMomentNmm != null ? r.normalizedInputs.bendingMomentNmm / 1000 : null) },
    { field: 'diameter', label: 'Selected diameter', unit: 'mm', get: (r) => r.diameters.selectedMm },
    { field: 'requiredDiameter', label: 'Required diameter', unit: 'mm', get: (r) => r.diameters.theoreticalMinimumMm },
    { field: 'bendingStress', label: 'Bending stress', unit: 'MPa', get: (r) => r.stresses?.bendingStressMPa ?? null },
    { field: 'torsionalStress', label: 'Torsional shear stress', unit: 'MPa', get: (r) => r.stresses?.torsionalShearStressMPa ?? null },
    { field: 'equivalentStress', label: 'Equivalent stress', unit: 'MPa', get: (r) => r.stresses?.equivalentStressMPa ?? null },
    { field: 'factorOfSafety', label: 'Factor of safety', unit: 'x', get: (r) => r.factorOfSafety?.actual ?? null },
  ];
  const rows: ShaftDesignComparisonRow[] = fields.map((f) => {
    const l = f.get(left);
    const r = f.get(right);
    const delta = l !== null && r !== null ? r - l : null;
    return {
      field: f.field,
      label: f.label,
      unit: f.unit,
      left: l,
      right: r,
      delta,
      deltaPercent: delta !== null && l !== null && l !== 0 ? (delta / Math.abs(l)) * 100 : null,
    };
  });
  rows.push({
    field: 'status',
    label: 'Design status',
    unit: '',
    left: left.status,
    right: right.status,
    delta: null,
    deltaPercent: null,
  });
  rows.push({
    field: 'criterion',
    label: 'Design criterion',
    unit: '',
    left: left.criterion,
    right: right.criterion,
    delta: null,
    deltaPercent: null,
  });

  const lf = left.factorOfSafety?.actual ?? null;
  const rf = right.factorOfSafety?.actual ?? null;
  let verdict = 'Both revisions recorded; compare factor of safety and required diameter for the design decision.';
  if (lf !== null && rf !== null) {
    verdict =
      rf > lf
        ? `Right revision has the higher factor of safety (${rf.toFixed(3)} vs ${lf.toFixed(3)}).`
        : rf < lf
          ? `Left revision has the higher factor of safety (${lf.toFixed(3)} vs ${rf.toFixed(3)}).`
          : 'Both revisions have the same factor of safety.';
  }
  return { leftRunId, rightRunId, rows, verdict };
}

export async function compareShaftDesignRuns(
  projectId: string,
  leftRunId: string,
  rightRunId: string
): Promise<ShaftDesignComparison> {
  const load = async (runId: string): Promise<AnalysisRunRecord> => {
    const run = isPostgresEnabled()
      ? await getAnalysisRunByIdPg(runId)
      : analysisService.getAnalysisRunById(runId);
    if (!run || run.projectId !== projectId) {
      throw new Error(`Analysis run ${runId} not found for this project`);
    }
    if (run.analysisType !== 'shaft_design') {
      throw new Error(`Analysis run ${runId} is not a shaft design calculation`);
    }
    return run;
  };
  const [left, right] = [await load(leftRunId), await load(rightRunId)];
  return compareShaftDesignResults(
    left.resultsSnapshot as ShaftDesignResult,
    right.resultsSnapshot as ShaftDesignResult,
    leftRunId,
    rightRunId
  );
}
