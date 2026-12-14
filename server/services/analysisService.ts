import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import {
  calculateFullShaftAnalysis,
  EngineeringInputError,
  validateEngineeringInputsForMethod,
  runSolidShaftStaticAnalysis,
  SHAFT_STATIC_SOLVER_VERSION,
  runShaftDesignCalculation,
  SHAFT_DESIGN_VERSION,
  type ShaftDesignInput,
  type ShaftDesignMaterialSnapshot,
  type ShaftStaticInput,
  type ShaftStaticMaterialInput,
  type InputPolicyProvenance as ParameterProvenance,
} from '../../src/engineering/index.ts';

export class UnsupportedEngineeringError extends Error {
  public readonly code = 'UNSUPPORTED_MODEL';
  public readonly statusCode = 422;
  public readonly unsupportedReasons: string[];

  constructor(message: string, unsupportedReasons: string[] = []) {
    super(message);
    this.name = 'UnsupportedEngineeringError';
    this.unsupportedReasons = unsupportedReasons;
  }

  public toJSON() {
    return {
      error: this.message,
      code: this.code,
      unsupportedReasons: this.unsupportedReasons,
    };
  }
}
import {
  rateCylindricalGearPair,
  ISO_6336_ENGINE_VERSION,
  type GearRatingInput,
} from '../../src/engineering/gears/index.ts';
import { resourceService } from './resourceService.js';
import { buildShaftMaterialSnapshot } from '../../src/engineering/materials/materialSnapshot.ts';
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
  isStale?: boolean;
  staleReasons?: string[];
  overallSummary: string | null;
  startedAt: string;
  completedAt: string | null;
  requestedBy: string | null;
  metrics?: any[];
  parameters?: any[];
}

export interface AnalysisExecutionInput {
  projectId: string;
  componentId?: string | null;
  componentRevision?: string | null;
  projectVersionId?: string | null;
  analysisType?: string;
  calculationMethod?: string;
  source?: string;
  assumptions?: string[];
  parameters?: Record<string, any>;
  inputProvenance?: Record<string, ParameterProvenance>;
  customResults?: Record<string, any>;
  requestedBy?: string;
}

export interface ComputedAnalysisRun {
  runId: string;
  analysisType: string;
  engineVersion: string;
  computed: any;
  params: Record<string, any>;
  material: any;
  materialSnapshot: Record<string, any>;
  status: 'pass' | 'warning' | 'fail';
  summary: string;
  metricRows: Array<{
    type: string;
    value: string;
    numeric: number | null;
    unit: string;
    verification: string;
    details: Record<string, any>;
  }>;
  calcMethod: string;
  source: string;
  assumptions: string[];
  startedAt: string;
  completedAt: string;
}

export class AnalysisService {
  private get db(): DatabaseSync {
    return getDb();
  }

  /**
   * Pure deterministic computation shared by the SQLite and Postgres
   * persistence paths. Loads nothing and writes nothing: callers supply
   * the project base parameters and a material resolver, then persist
   * the returned immutable run payload in their own store.
   */
  public computeAnalysisRun(
    input: AnalysisExecutionInput,
    baseParams: Record<string, any>,
    resolveMaterial: (materialId: string) => any | null = (id) => resourceService.getMaterialById(id)
  ): ComputedAnalysisRun {
    const rawParams: Record<string, any> = {
      ...baseParams,
      ...(input.parameters || {}),
    };

    const startedAt = new Date().toISOString();
    const runId = `anl-${randomUUID().slice(0, 12)}`;
    const analysisType = input.analysisType || 'shaft_structural';
    let engineVersion =
      analysisType === 'gear_rating'
        ? ISO_6336_ENGINE_VERSION
        : analysisType === 'shaft_static_design'
        ? SHAFT_STATIC_SOLVER_VERSION
        : analysisType === 'shaft_design'
        ? SHAFT_DESIGN_VERSION
        : '2.4.0';

    let params: Record<string, any> = rawParams;
    let material: any = null;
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

    if (!computed && analysisType === 'shaft_static_design') {
      const shaftInput = {
        ...(input.parameters || {}),
        projectId: input.projectId,
      } as ShaftStaticInput;

      const staticResult = runSolidShaftStaticAnalysis(shaftInput, (matId: string): ShaftStaticMaterialInput | null => {
        const dbMat = resolveMaterial(matId);
        if (!dbMat) return null;
        const hasSource = Boolean(dbMat.sourceCitation || dbMat.specification || dbMat.sourceId);
        const verified =
          dbMat.verificationStatus === 'verified' &&
          hasSource &&
          Boolean(dbMat.designation) &&
          Boolean(dbMat.condition);
        return {
          materialId: dbMat.id,
          name: dbMat.name,
          grade: dbMat.designation || undefined,
          condition: dbMat.condition || undefined,
          yieldStrength: dbMat.yieldStrength,
          yieldStrengthUnit: 'MPa',
          provenance: verified ? 'DATABASE_VERIFIED' : 'DATABASE_UNVERIFIED',
          propertyBasis: verified ? 'minimum_specified' : 'typical',
          dataQualityStatus: verified ? 'verified' : 'unverified',
          sourceOrganization: dbMat.sourceOrganization || undefined,
          sourceDocument: dbMat.sourceCitation || dbMat.specification || undefined,
          sourceIdentifier: dbMat.specification || undefined,
        };
      });

      if (staticResult.status === 'UNSUPPORTED') {
        throw new UnsupportedEngineeringError(
          staticResult.unsupportedReasons.join(' '),
          staticResult.unsupportedReasons
        );
      }

      if (staticResult.status === 'NEEDS_INPUT' || staticResult.status === 'ERROR') {
        throw new EngineeringInputError(
          staticResult.missingInputs.length > 0
            ? `INPUT_INCOMPLETE: Missing required inputs (${staticResult.missingInputs.map((m) => m.parameter).join(', ')}).`
            : `INPUT_INVALID: ${staticResult.validationErrors.map((e) => e.message).join(' ')}`,
          staticResult.missingInputs.map((m) => ({
            parameter: m.parameter,
            expectedUnit: m.expectedUnit || 'specified',
            requirement: 'mandatory',
            reason: m.message,
          })),
          staticResult.validationErrors.map((e) => ({
            parameter: e.parameter,
            value: null,
            expectedUnit: e.expectedUnit || 'specified',
            reason: e.message,
          }))
        );
      }

      computed = staticResult;
      params = staticResult.inputSnapshot;
      material = staticResult.materialSnapshot
        ? {
            id: staticResult.materialSnapshot.materialId,
            ...staticResult.materialSnapshot,
            yieldStrength: staticResult.materialSnapshot.yieldStrengthMPa,
            specification: staticResult.materialSnapshot.sourceIdentifier ?? undefined,
          }
        : null;
      status =
        staticResult.status === 'FAILED'
          ? 'fail'
          : staticResult.status === 'UNVERIFIED'
          ? 'warning'
          : 'pass';
      summary =
        staticResult.status === 'PASSED'
          ? `Static shaft check PASSED (d_min=${staticResult.theoreticalMinDiameterMm?.toFixed(3)} mm)`
          : staticResult.status === 'FAILED'
          ? `Static shaft check FAILED (d_min=${staticResult.theoreticalMinDiameterMm?.toFixed(3)} mm)`
          : `Static shaft check UNVERIFIED (${staticResult.warnings.join(' ')})`;

      if (staticResult.theoreticalMinDiameterMm !== null) {
        metricRows.push({
          type: 'theoretical_min_diameter',
          value: staticResult.theoreticalMinDiameterMm.toFixed(5),
          numeric: staticResult.theoreticalMinDiameterMm,
          unit: 'mm',
          verification: status,
          details: { selectedDiameterMm: staticResult.selectedDiameterMm, verifiedDiameterMm: staticResult.verifiedDiameterMm },
        });
      }
      if (staticResult.stresses) {
        metricRows.push(
          {
            type: 'bending_stress',
            value: staticResult.stresses.bendingStressMPa.toFixed(5),
            numeric: staticResult.stresses.bendingStressMPa,
            unit: 'MPa',
            verification: 'info',
            details: {},
          },
          {
            type: 'torsional_shear_stress',
            value: staticResult.stresses.torsionalShearStressMPa.toFixed(5),
            numeric: staticResult.stresses.torsionalShearStressMPa,
            unit: 'MPa',
            verification: 'info',
            details: {},
          },
          {
            type: 'von_mises_stress',
            value: staticResult.stresses.vonMisesStressMPa.toFixed(5),
            numeric: staticResult.stresses.vonMisesStressMPa,
            unit: 'MPa',
            verification: status,
            details: {},
          }
        );
      }
      if (staticResult.safetyFactor) {
        const actual = staticResult.safetyFactor.actualSafetyFactor;
        metricRows.push({
          type: 'factor_of_safety',
          value: typeof actual === 'number' ? actual.toFixed(5) : 'unbounded',
          numeric: typeof actual === 'number' ? actual : null,
          unit: 'x',
          verification: status,
          details: {
            required: staticResult.safetyFactor.requiredSafetyFactor,
            actual,
            satisfied: staticResult.safetyFactor.satisfied,
          },
        });
      }
      if (staticResult.powerRelationship) {
        metricRows.push({
          type: 'transmitted_power',
          value: staticResult.powerRelationship.calculatedPowerKW.toFixed(5),
          numeric: staticResult.powerRelationship.calculatedPowerKW,
          unit: 'kW',
          verification: 'info',
          details: {},
        });
      }

    } else if (!computed && analysisType === 'shaft_design') {
      const designInput = {
        ...(input.parameters || {}),
        projectId: input.projectId,
      } as ShaftDesignInput;

      const designResult = runShaftDesignCalculation(
        designInput,
        (matId: string): ShaftDesignMaterialSnapshot | null => {
          const dbMat = resolveMaterial(matId);
          if (!dbMat) return null;
          return buildShaftMaterialSnapshot(dbMat, dbMat.properties);
        }
      );

      if (designResult.status === 'INCOMPLETE' || designResult.status === 'INVALID') {
        throw new EngineeringInputError(
          designResult.status === 'INCOMPLETE'
            ? `INPUT_INCOMPLETE: Missing required inputs (${designResult.missingInputs.map((m) => m.parameter).join(', ')}).`
            : `INPUT_INVALID: ${designResult.validationErrors.map((e) => e.message).join(' ')}`,
          designResult.missingInputs.map((m) => ({
            parameter: m.parameter,
            expectedUnit: m.expectedUnit || 'specified',
            requirement: 'mandatory',
            reason: m.message,
          })),
          designResult.validationErrors.map((e) => ({
            parameter: e.parameter,
            value: null,
            expectedUnit: e.expectedUnit || 'specified',
            reason: e.message,
          }))
        );
      }

      computed = designResult;
      params = designResult.inputSnapshot as Record<string, any>;
      material = designResult.material
        ? {
            id: designResult.material.materialId,
            name: designResult.material.name,
            category: 'Shaft Design Material',
            yieldStrength: designResult.material.yieldStrengthMPa,
            tensileStrength: designResult.material.ultimateTensileStrengthMPa,
            elasticModulus: designResult.material.elasticModulusMPa,
            specification: designResult.material.source ?? undefined,
            provenance: designResult.material.provenance,
            propertyBasis: designResult.material.propertyBasis,
            dataQualityStatus:
              designResult.material.provenance === 'DATABASE_VERIFIED'
                ? 'verified'
                : designResult.material.provenance === 'USER_SUPPLIED'
                ? 'user_supplied'
                : 'unverified',
            sourceDocument: designResult.material.source ?? undefined,
            condition: designResult.material.condition ?? null,
            productForm: designResult.material.productForm ?? null,
            propertyVersion: designResult.material.propertyVersion ?? null,
            yieldOptions: designResult.material.yieldOptions ?? [],
            properties: designResult.material.properties ?? [],
          }
        : null;
      status = designResult.status === 'FAIL' ? 'fail' : 'pass';
      summary = `Shaft design ${designResult.status} (${designResult.criterion === 'tresca' ? 'Tresca' : 'von Mises'}): d_required=${designResult.diameters.theoreticalMinimumMm?.toFixed(3)} mm, FoS=${designResult.factorOfSafety?.actual?.toFixed(3) ?? 'unbounded'} vs required ${designResult.factorOfSafety?.required}`;

      const pushMetric = (type: string, numeric: number | null, unit: string, verification: string, details: Record<string, any> = {}) => {
        if (numeric === null || !Number.isFinite(numeric)) return;
        metricRows.push({ type, value: numeric.toFixed(5), numeric, unit, verification, details });
      };
      pushMetric('required_diameter', designResult.diameters.theoreticalMinimumMm, 'mm', status, {
        selectedDiameterMm: designResult.diameters.selectedMm,
        standardizedDiameterMm: designResult.diameters.standardizedMm,
        standardizedVerified: designResult.diameters.standardizedVerified,
      });
      if (designResult.stresses) {
        pushMetric('bending_stress', designResult.stresses.bendingStressMPa, 'MPa', 'info');
        pushMetric('torsional_shear_stress', designResult.stresses.torsionalShearStressMPa, 'MPa', 'info');
        pushMetric('axial_stress', designResult.stresses.axialStressMPa, 'MPa', 'info');
        pushMetric('equivalent_stress', designResult.stresses.equivalentStressMPa, 'MPa', status, {
          criterion: designResult.criterion,
        });
      }
      if (designResult.factorOfSafety) {
        pushMetric('factor_of_safety', designResult.factorOfSafety.actual, 'x', status, {
          required: designResult.factorOfSafety.required,
          satisfied: designResult.factorOfSafety.satisfied,
        });
      }
      if (designResult.operatingPoint) {
        pushMetric('transmitted_power', designResult.operatingPoint.powerKW, 'kW', 'info');
        pushMetric('torque', designResult.operatingPoint.torqueNm, 'Nm', 'info');
      }
    } else if (!computed && analysisType === 'gear_rating') {
      const gearInput = (input.parameters || rawParams) as GearRatingInput;
      const rating = rateCylindricalGearPair({
        ...gearInput,
        inputProvenance: (input.inputProvenance as any) || gearInput.inputProvenance,
      });

      if (rating.status === 'INCOMPLETE' || rating.status === 'UNSUPPORTED') {
        throw new EngineeringInputError(
          rating.summary,
          rating.missingInputs.map((m) => ({
            parameter: m.parameter,
            expectedUnit: m.expectedUnit || 'specified',
            requirement: 'mandatory',
            reason: m.reason,
          })),
          rating.invalidInputs.concat(
            rating.unsupportedReasons.map((r) => ({ parameter: 'material_or_mode', expectedUnit: 'verified_iso6336', reason: r }))
          ).map((i) => ({
            parameter: i.parameter,
            value: null,
            expectedUnit: i.expectedUnit || 'specified',
            reason: i.reason,
          }))
        );
      }

      computed = rating;
      params = { ...gearInput, _inputProvenance: rating.provenance };
      material = {
        id: `${rating.pinionMaterial!.id}__${rating.wheelMaterial!.id}`,
        name: `Pinion: ${rating.pinionMaterial!.name} / Wheel: ${rating.wheelMaterial!.name}`,
        category: 'Gear Steel (ISO 6336-5)',
        elasticModulus: rating.pinionMaterial!.elasticModulusGPa,
        poissonsRatio: rating.pinionMaterial!.poissonsRatio,
        specification: `${rating.pinionMaterial!.designation} / ${rating.wheelMaterial!.designation}`,
        pinion: rating.pinionMaterial,
        wheel: rating.wheelMaterial,
      };
      status = rating.status === 'FAIL' ? 'fail' : rating.status === 'WARNING' ? 'warning' : 'pass';
      summary = rating.summary;

      const bp = rating.bending!.pinion;
      const bw = rating.bending!.wheel;
      const cp = rating.contact!.pinion;
      const cw = rating.contact!.wheel;

      metricRows.push(
        {
          type: 'pinion_bending_stress',
          value: bp.sigmaFMPa.toFixed(2),
          numeric: bp.sigmaFMPa,
          unit: 'MPa',
          verification: bp.status.toLowerCase(),
          details: { allowableMPa: bp.sigmaFPMPa, YF: bp.YF, YS: bp.YS },
        },
        {
          type: 'wheel_bending_stress',
          value: bw.sigmaFMPa.toFixed(2),
          numeric: bw.sigmaFMPa,
          unit: 'MPa',
          verification: bw.status.toLowerCase(),
          details: { allowableMPa: bw.sigmaFPMPa, YF: bw.YF, YS: bw.YS },
        },
        {
          type: 'pinion_bending_safety_factor',
          value: bp.safetyFactorSF.toFixed(3),
          numeric: bp.safetyFactorSF,
          unit: 'x',
          verification: bp.status.toLowerCase(),
          details: { target: bp.requiredSFmin },
        },
        {
          type: 'wheel_bending_safety_factor',
          value: bw.safetyFactorSF.toFixed(3),
          numeric: bw.safetyFactorSF,
          unit: 'x',
          verification: bw.status.toLowerCase(),
          details: { target: bw.requiredSFmin },
        },
        {
          type: 'pinion_contact_stress',
          value: cp.sigmaHMPa.toFixed(2),
          numeric: cp.sigmaHMPa,
          unit: 'MPa',
          verification: cp.status.toLowerCase(),
          details: { allowableMPa: cp.sigmaHPMPa, ZH: rating.contact!.ZH, ZE: rating.contact!.ZE },
        },
        {
          type: 'wheel_contact_stress',
          value: cw.sigmaHMPa.toFixed(2),
          numeric: cw.sigmaHMPa,
          unit: 'MPa',
          verification: cw.status.toLowerCase(),
          details: { allowableMPa: cw.sigmaHPMPa },
        },
        {
          type: 'pinion_pitting_safety_factor',
          value: cp.safetyFactorSH.toFixed(3),
          numeric: cp.safetyFactorSH,
          unit: 'x',
          verification: cp.status.toLowerCase(),
          details: { target: cp.requiredSHmin },
        },
        {
          type: 'wheel_pitting_safety_factor',
          value: cw.safetyFactorSH.toFixed(3),
          numeric: cw.safetyFactorSH,
          unit: 'x',
          verification: cw.status.toLowerCase(),
          details: { target: cw.requiredSHmin },
        },
        {
          type: 'tangential_mesh_force',
          value: rating.meshForces!.tangentialForceN.toFixed(1),
          numeric: rating.meshForces!.tangentialForceN,
          unit: 'N',
          verification: 'info',
          details: { Fr: rating.meshForces!.radialForceN, Fa: rating.meshForces!.axialForceN },
        }
      );
    } else if (!computed) {
      const validation = validateEngineeringInputsForMethod(
        'shaft_structural',
        rawParams,
        input.inputProvenance || {}
      );
      if (!validation.valid) {
        throw new EngineeringInputError(
          `INPUT_INCOMPLETE: Missing or invalid required engineering parameters (${validation.missingParameters.map((m) => m.parameter).concat(validation.invalidParameters.map((i) => i.parameter)).join(', ')}).`,
          validation.missingParameters,
          validation.invalidParameters
        );
      }

      params = { ...validation.normalizedParameters };
      material = resolveMaterial(params.materialId);
      if (!material) {
        throw new EngineeringInputError(
          `INPUT_INCOMPLETE: Certified material '${params.materialId}' was not found in the materials catalog.`,
          [
            {
              parameter: 'materialId',
              expectedUnit: 'catalog_id',
              requirement: 'mandatory',
              reason: `Material '${params.materialId}' must exist in the certified materials catalog.`,
            },
          ]
        );
      }

      // Missing core properties (e.g. gray cast iron has no specified
      // yield strength) block the analysis explicitly — never substitute.
      const missingMatProps: string[] = [];
      if (material.yieldStrength === null || material.yieldStrength === undefined || !(Number(material.yieldStrength) > 0)) missingMatProps.push('yieldStrength');
      if (material.elasticModulus === null || material.elasticModulus === undefined || !(Number(material.elasticModulus) > 0)) missingMatProps.push('elasticModulus');
      if (missingMatProps.length > 0) {
        throw new EngineeringInputError(
          `INPUT_INCOMPLETE: Material '${material.name}' is missing ${missingMatProps.join(', ')}; a yield-based shaft analysis cannot run on invented defaults.`,
          missingMatProps.map((parameter) => ({
            parameter,
            expectedUnit: parameter === 'yieldStrength' ? 'MPa' : 'GPa',
            requirement: 'mandatory',
            reason: `Sourced ${parameter} is required for material '${material.id}'.`,
          })),
          []
        );
      }

      const effectiveCriterion: 'Von Mises' | 'Tresca' = params.criterion === 'Tresca' ? 'Tresca' : 'Von Mises';
      if (!params.criterion) {
        params.criterion = effectiveCriterion;
        validation.provenance.criterion = 'CONFIRMED_ASSUMPTION';
      }
      if (params.temperature === undefined || params.temperature === null) {
        params.temperature = 20;
        validation.provenance.temperature = 'ENGINEERING_CONSTANT';
      }
      if (params.deflectionLimitRatio === undefined || params.deflectionLimitRatio === null) {
        params.deflectionLimitRatio = 1000;
        validation.provenance.deflectionLimitRatio = 'ENGINEERING_CONSTANT';
      }
      params._inputProvenance = validation.provenance;

      computed = calculateFullShaftAnalysis({
        torqueNm: Number(params.torque),
        radialForceN: Number(params.force),
        diameterMm: Number(params.diameter),
        lengthMm: Number(params.length),
        rpm: Number(params.rpm),
        yieldStrengthMPa: Number(material.yieldStrength),
        tensileStrengthMPa: Number(material.tensileStrength),
        elasticModulusGPa: Number(material.elasticModulus),
        targetSafetyFactor: Number(params.safetyFactor),
        operatingTempC: Number(params.temperature),
        criterion: effectiveCriterion,
        deflectionLimitRatio: Number(params.deflectionLimitRatio),
        shearModulusGPa:
          material.shearModulus !== undefined && material.shearModulus !== null && Number(material.shearModulus) > 0
            ? Number(material.shearModulus)
            : undefined,
        shearModulusSource: `materials catalog record ${material.id}`,
      });

      const fos: number | null =
        computed.combinedStress?.result?.factorOfSafety ?? computed.safetyFactor?.result?.factorOfSafety ?? null;
      const twistDeg: number | null = computed.angleOfTwistDeg ?? null;
      const eqStress = computed.combinedStress?.result?.equivalentStressMPa ?? 0;
      const shearStress = computed.torsion?.result?.shearStressMPa ?? 0;
      const bendStress = computed.bending?.result?.bendingStressMPa ?? 0;
      const deflectionMm = computed.deflection?.result?.maxDeflectionMm ?? 0;
      const powerKW = computed.power?.result?.powerKW ?? 0;

      status = computed.overallStatus === 'fail' ? 'fail' : computed.overallStatus === 'warning' ? 'warning' : 'pass';
      summary = `PRELIMINARY ⌀${params.diameter}mm × ${params.length}mm (${material.name}) | σ_eq=${eqStress.toFixed(1)} MPa | FoS=${fos === null ? 'undefined (no load)' : fos.toFixed(2) + 'x'} | δ=${deflectionMm.toFixed(3)} mm${twistDeg === null ? '' : ` | φ=${twistDeg.toFixed(3)}°`}`;

      metricRows.push(
        {
          type: 'equivalent_stress',
          value: eqStress.toFixed(2),
          numeric: eqStress,
          unit: 'MPa',
          verification: fos === null ? 'warning' : fos >= Number(params.safetyFactor) ? 'pass' : 'fail',
          details: { criterion: effectiveCriterion },
        },
        {
          type: 'factor_of_safety',
          value: fos === null ? 'undefined (no load)' : fos.toFixed(2),
          numeric: fos,
          unit: 'x',
          verification: status,
          details: { target: Number(params.safetyFactor) },
        },
        ...(twistDeg === null
          ? []
          : [
              {
                type: 'angle_of_twist',
                value: twistDeg.toFixed(3),
                numeric: twistDeg,
                unit: 'deg',
                verification: 'info',
                details: {
                  shearModulusGPa: Number(material.shearModulus),
                  shearModulusSource: `materials catalog record ${material.id}`,
                },
              },
            ]),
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
          verification: computed.deflection?.status || 'pass',
          details: { allowableMm: computed.deflection?.result?.allowableDeflectionMm },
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
    const calcMethod =
      input.calculationMethod ||
      (analysisType === 'gear_rating'
        ? 'ISO 6336-1/2/3/5:2019 Method B + ISO 21771-1:2024'
        : analysisType === 'shaft_static_design'
        ? 'Solid Circular Shaft Static Strength (Plane-Stress von Mises)'
        : analysisType === 'shaft_design'
        ? 'Solid Circular Shaft Design (von Mises / Tresca, deterministic)'
        : 'Closed-form Euler-Bernoulli + Combined Stress (Von Mises / Tresca)');
    const source = input.source || 'deterministic_engine';
    const assumptions =
      input.assumptions ||
      (analysisType === 'gear_rating'
        ? [
            'External cylindrical involute spur/helical gear pair per ISO 21771-1:2024',
            'Constant-torque steady-state duty (ISO 6336-6 variable load spectrum unsupported)',
            'Solid gear rim geometry (YB = 1.0, YDT = 1.0)',
          ]
        : (analysisType === 'shaft_static_design' || analysisType === 'shaft_design') && Array.isArray(computed?.assumptions)
        ? computed.assumptions
        : [
            'Uniform circular cross-section between supports',
            'Simply supported central transverse radial point load (M_max = F·L / 4)',
            'Steady-state continuous torque transmission',
          ]);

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
          ...(material.provenance
            ? {
                provenance: material.provenance,
                propertyBasis: material.propertyBasis,
                dataQualityStatus: material.dataQualityStatus,
                sourceDocument: material.sourceDocument,
                // Phase 6: preserve the full sourced material record with
                // the saved calculation (values, basis, sources, version).
                source: material.sourceDocument ?? material.specification ?? null,
                condition: material.condition ?? null,
                productForm: material.productForm ?? null,
                propertyVersion: material.propertyVersion ?? null,
                yieldOptions: material.yieldOptions ?? [],
                properties: material.properties ?? [],
              }
            : {}),
          ...(material.pinion ? { pinion: material.pinion } : {}),
          ...(material.wheel ? { wheel: material.wheel } : {}),
        }
      : { id: params.materialId };

    return {
      runId,
      analysisType,
      engineVersion,
      computed,
      params,
      material,
      materialSnapshot,
      status,
      summary,
      metricRows,
      calcMethod,
      source,
      assumptions,
      startedAt,
      completedAt,
    };
  }

  /**
   * Executes deterministic mechanical analysis (or saves caller-supplied module outputs)
   * and persists an immutable historical snapshot of inputs, material properties, and results.
   */
  public executeAndSaveAnalysis(input: AnalysisExecutionInput): AnalysisRunRecord {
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
      if (!resolvedComponentRev) resolvedComponentRev = comp.active_revision || 'Rev A';
    }

    const baseParams = project.parameters ? JSON.parse(project.parameters) : {};

    const computedRun = this.computeAnalysisRun(input, baseParams);
    const {
      runId,
      analysisType,
      engineVersion,
      computed,
      params,
      materialSnapshot,
      status,
      summary,
      metricRows,
      calcMethod,
      source,
      assumptions,
      startedAt,
      completedAt,
    } = computedRun;
    const versionId = input.projectVersionId || project.current_version || 'v1.0';
    const requestedBy = input.requestedBy || 'user-default-owner';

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
      };
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined) continue;
        const meta = paramCats[k] || { cat: 'general', unit: '' };
        insertParam.run(`epar-${randomUUID().slice(0, 12)}`, runId, k, JSON.stringify(v) ?? 'null', meta.unit, meta.cat);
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
    const materialSnapshot = r.material_snapshot ? JSON.parse(r.material_snapshot) : {};
    const inputsSnapshot = r.inputs_snapshot ? JSON.parse(r.inputs_snapshot) : {};
    const resultsSnapshot = r.results_snapshot ? JSON.parse(r.results_snapshot) : {};
    const engineVer = r.calculation_engine_version || '2.4.0';

    const staleReasons: string[] = [];
    if (r.is_outdated === 1) {
      staleReasons.push('PROJECT_INPUTS_UPDATED');
    }
    if (r.analysis_type === 'shaft_static_design' || r.analysis_type === 'shaft_design') {
      if (r.analysis_type === 'shaft_static_design' && engineVer !== SHAFT_STATIC_SOLVER_VERSION) {
        staleReasons.push('SOLVER_VERSION_CHANGED');
      }
      const matId = materialSnapshot?.id || materialSnapshot?.materialId;
      // Catalog stale checks apply only to database-sourced snapshots;
      // manual/user-supplied materials never go stale from catalog changes.
      const catalogSourced =
        materialSnapshot?.provenance === 'DATABASE_VERIFIED' ||
        materialSnapshot?.provenance === 'DATABASE_UNVERIFIED' ||
        materialSnapshot?.dataQualityStatus === 'verified' ||
        materialSnapshot?.dataQualityStatus === 'unverified';
      if (catalogSourced && matId && typeof matId === 'string') {
        try {
          const currentMat = resourceService.getMaterialById(matId);
          if (!currentMat) {
            staleReasons.push('MATERIAL_REMOVED_OR_ARCHIVED');
          } else if (
            Number(currentMat.yieldStrength) !== Number(materialSnapshot.yieldStrength ?? materialSnapshot.yieldStrengthMPa) ||
            (materialSnapshot.dataQualityStatus === 'verified' && currentMat.verificationStatus !== 'verified') ||
            (materialSnapshot.propertyVersion != null &&
              currentMat.propertyVersion != null &&
              Number(currentMat.propertyVersion) !== Number(materialSnapshot.propertyVersion))
          ) {
            staleReasons.push('MATERIAL_PROPERTIES_CHANGED');
          }
        } catch {
          // Non-fatal during isolated checks
        }
      }
      try {
        const latestCad = this.db
          .prepare(
            `SELECT id, analysis_run_id, geometry_spec, created_at
             FROM cad_models
             WHERE project_id = ? AND status = 'ACTIVE'
             ORDER BY created_at DESC, rowid DESC
             LIMIT 1;`
          )
          .get(r.project_id) as
          | { id: string; analysis_run_id: string | null; geometry_spec: string; created_at: string }
          | undefined;
        const runTimestamp = r.completed_at || r.started_at || r.created_at;
        if (
          latestCad &&
          latestCad.analysis_run_id !== r.id &&
          typeof latestCad.created_at === 'string' &&
          typeof runTimestamp === 'string' &&
          latestCad.created_at > runTimestamp
        ) {
          const parsedSpec = JSON.parse(latestCad.geometry_spec || '{}');
          const sections = Array.isArray(parsedSpec?.sections) ? parsedSpec.sections : [];
          const cadDiameters = sections
            .map((s: any) => Number(s?.diameterMm))
            .filter((d: number) => Number.isFinite(d) && d > 0);
          const runDia = Number(
            inputsSnapshot?.selectedDiameter ?? inputsSnapshot?.diameterMm ?? inputsSnapshot?.diameter
          );
          if (cadDiameters.length > 0 && Number.isFinite(runDia) && runDia > 0) {
            const cadNominalDia = cadDiameters[0];
            if (Math.abs(cadNominalDia - runDia) > 1e-6) {
              staleReasons.push('CAD_MODEL_CHANGED');
            }
          }
        }
      } catch {
        // Non-fatal during isolated checks without cad_models table
      }
    }
    const isStale = staleReasons.length > 0;

    return {
      id: r.id,
      projectId: r.project_id,
      componentId: r.component_id || null,
      componentRevision: r.component_revision || null,
      projectVersionId: r.project_version_id || null,
      analysisType: r.analysis_type,
      calculationEngineVersion: engineVer,
      calculationMethod: r.calculation_method || null,
      source: r.source || 'deterministic_engine',
      assumptions,
      materialSnapshot,
      inputsSnapshot,
      resultsSnapshot,
      status: r.status,
      isOutdated: isStale,
      isStale,
      staleReasons,
      overallSummary: r.overall_summary || null,
      startedAt: r.started_at,
      completedAt: r.completed_at || null,
      requestedBy: r.requested_by || null,
    };
  }
}

export const analysisService = new AnalysisService();
