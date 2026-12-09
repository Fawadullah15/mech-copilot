import type {
  AnalysisResult,
  DesignParameters,
  StressDistributionPoint,
  FatigueCurvePoint,
  Material,
} from '../types';
import { getMaterialById } from './materials';
import { calculateFullShaftAnalysis } from '../engineering';
import {
  calculateMarinFactors,
  evaluateFatigueLife,
  evaluateStressLife,
  getMaterialFatigueData,
  type MaterialFatigueData,
} from '../engineering/fatigue';

/**
 * Resolves authoritative fatigue material parameters from the certified S-N database
 * or derives a Shigley empirical screening curve for custom/user-defined materials.
 */
function buildFatigueMaterialProfile(mat: Material): MaterialFatigueData {
  const catalogEntry = getMaterialFatigueData(mat.id);
  if (catalogEntry) {
    return catalogEntry;
  }

  const categoryLower = (mat.category || '').toLowerCase();
  const isFerrous = categoryLower.includes('steel') || categoryLower.includes('iron');
  const sut = Math.max(100, mat.tensileStrength);
  const sy = Math.max(50, mat.yieldStrength);
  const enduranceCycles = isFerrous ? 1e6 : 5e8;
  const unmodifiedEndurance = isFerrous ? Math.min(0.5 * sut, 700) : 0.4 * sut;
  const sm1e3 = 0.9 * sut;
  const expSpan = Math.log10(enduranceCycles / 1e3);
  const basquinB = -Math.log10(sm1e3 / Math.max(10, unmodifiedEndurance)) / expSpan;
  const basquinA = sm1e3 / Math.pow(1e3, basquinB);

  return {
    materialId: mat.id,
    materialName: mat.name,
    condition: mat.condition || 'Standard',
    tensileStrengthMpa: sut,
    yieldStrengthMpa: sy,
    unmodifiedEnduranceLimitMpa: Math.round(unmodifiedEndurance * 10) / 10,
    hasEndurancePlateau: isFerrous,
    enduranceCycles,
    basquinA: Math.round(basquinA * 10) / 10,
    basquinB: Math.round(basquinB * 10000) / 10000,
    validCycleRange: { min: 1e3, max: isFerrous ? 1e7 : 5e8 },
    snPoints: [
      { cycles: 1e3, stressMpa: Math.round(sm1e3 * 10) / 10, source: '0.9 Sut empirical baseline' },
      { cycles: enduranceCycles, stressMpa: Math.round(unmodifiedEndurance * 10) / 10, source: 'Empirical endurance limit' },
    ],
    dataSource: 'empirical_screening',
    provenanceCitation: "Shigley's Mechanical Engineering Design (11th Ed., Section 6-7)",
  };
}

/**
 * Compute analysis results from design parameters by delegating to the
 * dedicated engineering calculation and Marin fatigue engines.
 */
export function computeAnalysis(params: DesignParameters): AnalysisResult {
  const mat = getMaterialById(params.materialId);
  if (!mat) {
    return emptyResult('Needs input: select a material from the engineering materials catalog.');
  }

  const requiredNumbers: Array<[string, number, 'positive' | 'nonnegative' | 'temperature']> = [
    ['shaft diameter', params.diameter, 'positive'],
    ['shaft length', params.length, 'positive'],
    ['transmitted torque', params.torque, 'nonnegative'],
    ['radial force', params.force, 'nonnegative'],
    ['rotational speed', params.rpm, 'positive'],
    ['target factor of safety', params.safetyFactor, 'positive'],
    ['operating temperature', params.temperature, 'temperature'],
  ];
  const invalidInput = requiredNumbers.find(([_, value, rule]) =>
    !Number.isFinite(value) ||
    (rule === 'positive' ? value <= 0 : rule === 'nonnegative' ? value < 0 : value <= -273.15)
  );
  if (invalidInput) {
    return emptyResult(`Needs input: provide a valid ${invalidInput[0]} before running shaft analysis.`);
  }
  if (params.torque === 0 && params.force === 0) {
    return emptyResult('Needs input: specify at least one nonzero applied load, torque or radial force.');
  }

  // Do not infer a bearing/support arrangement from force and span.
  if (params.force > 0 && !params.bendingLoadCase) {
    return emptyResult('Needs input: select the shaft support and transverse load arrangement before calculating bending, combined stress, deflection or minimum diameter.');
  }
  if (params.bendingLoadCase !== 'simply_supported_midspan_point') {
    return emptyResult('Needs input: select the supported simply-supported midspan point-load model before running shaft analysis.');
  }
  if (params.criterion !== 'Von Mises' && params.criterion !== 'Tresca') {
    return emptyResult('Needs input: select Von Mises or Tresca as the yield criterion.');
  }
  if (typeof params.deflectionLimitRatio !== 'number' || !Number.isFinite(params.deflectionLimitRatio) || params.deflectionLimitRatio <= 0) {
    return emptyResult('Needs input: provide an explicit deflection acceptance ratio, such as L/1000.');
  }

  // Execute full composite engineering analysis
  const fullAnalysis = calculateFullShaftAnalysis({
    torqueNm: params.torque,
    radialForceN: params.force,
    diameterMm: params.diameter,
    lengthMm: params.length,
    rpm: params.rpm,
    yieldStrengthMPa: mat.yieldStrength,
    tensileStrengthMPa: mat.tensileStrength,
    elasticModulusGPa: mat.elasticModulus,
    targetSafetyFactor: params.safetyFactor,
    operatingTempC: params.temperature,
    criterion: params.criterion,
    bendingLoadCase: params.bendingLoadCase,
    deflectionLimitRatio: params.deflectionLimitRatio
  });

  const eqStress = fullAnalysis.combinedStress.result.equivalentStressMPa;
  const shearStress = fullAnalysis.torsion.result.shearStressMPa;
  const bendingStress = fullAnalysis.bending.result.bendingStressMPa;
  const factorOfSafety = fullAnalysis.combinedStress.result.factorOfSafety;
  const maxDeflection = fullAnalysis.deflection.result.maxDeflectionMm;

  // Torque capacity at given safety factor: T_cap = (tau_allow * pi * d^3) / 16
  const tauAllow = mat.yieldStrength / (2 * params.safetyFactor);
  const d_m = params.diameter / 1000;
  const torqueCapacity = (tauAllow * 1e6 * Math.PI * Math.pow(d_m, 3)) / 16;

  // Rotating bending produces fully reversed alternating stress (sigma_a = sigma_b),
  // while steady transmitted torque contributes steady von Mises mean stress (sigma_m = sqrt(3)*tau).
  const fatigueMat = buildFatigueMaterialProfile(mat);
  const marin = calculateMarinFactors({
    unmodifiedEnduranceLimitMpa: fatigueMat.unmodifiedEnduranceLimitMpa,
    sutMpa: mat.tensileStrength,
    diameterMm: params.diameter,
    surfaceFinish: 'machined',
    loadingMode: 'combined',
    operatingTempC: params.temperature,
    reliabilityPercent: 90,
  });

  const fatigueEval = evaluateFatigueLife({
    nominalAlternatingStressMpa: bendingStress,
    nominalMeanStressMpa: Math.sqrt(3) * shearStress,
    kf: 1.0,
    modifiedEnduranceLimitMpa: marin.modifiedEnduranceLimitMpa,
    material: fatigueMat,
    criterion: 'goodman',
    rpm: params.rpm,
  });

  let fatigueLife: number;
  if (fatigueEval.estimatedCycles === 'infinite') {
    fatigueLife = 1e7;
  } else if (fatigueEval.estimatedCycles === 'lcf_out_of_domain') {
    fatigueLife = 500;
  } else {
    fatigueLife = Math.max(1000, Math.round(fatigueEval.estimatedCycles));
  }

  let statusMessage = fullAnalysis.summary;
  if (fullAnalysis.overallStatus === 'pass') {
    statusMessage = 'Design meets all safety requirements. ' + fullAnalysis.summary;
  }

  return {
    vonMisesStress: Math.round(eqStress * 10) / 10,
    equivalentStress: Math.round(eqStress * 10) / 10,
    criterion: fullAnalysis.combinedStress.result.criterion,
    minRequiredDiameterMm: fullAnalysis.minRequiredDiameterMm,
    yieldStrength: mat.yieldStrength,
    factorOfSafety: Math.round(factorOfSafety * 100) / 100,
    maxDeflection: Math.round(maxDeflection * 1000) / 1000,
    torqueCapacity: Math.round(torqueCapacity),
    fatigueLife: Math.round(fatigueLife),
    shearStress: Math.round(shearStress * 10) / 10,
    bendingStress: Math.round(bendingStress * 10) / 10,
    status: fullAnalysis.overallStatus,
    statusMessage,
  };
}

/**
 * Generate stress distribution along the shaft length.
 */
export function generateStressDistribution(
  params: DesignParameters
): StressDistributionPoint[] {
  if (params.force > 0 && !params.bendingLoadCase) return [];
  const mat = getMaterialById(params.materialId);
  if (!mat) return [];

  const d = params.diameter / 1000;
  const L = params.length;
  const F = params.force;
  const T = params.torque;
  const points: StressDistributionPoint[] = [];
  const numPoints = 20;

  for (let i = 0; i <= numPoints; i++) {
    const x = (i / numPoints) * L;
    const xNorm = x / L;

    // Bending moment varies (simply supported beam, center load)
    const M =
      xNorm <= 0.5
        ? F * (x / 1000) * 0.5
        : F * ((L - x) / 1000) * 0.5;
    const I = (Math.PI * Math.pow(d, 4)) / 64;
    const bending = (M * (d / 2)) / I / 1e6;

    // Shear is constant along the shaft for pure torsion
    const shear = (16 * T) / (Math.PI * Math.pow(d, 3)) / 1e6;

    // Von Mises
    const vonMises = Math.sqrt(bending * bending + 3 * shear * shear);

    points.push({
      position: Math.round(x * 10) / 10,
      vonMises: Math.round(vonMises * 10) / 10,
      shear: Math.round(shear * 10) / 10,
      bending: Math.round(bending * 10) / 10,
    });
  }

  return points;
}

/**
 * Generate S-N fatigue curve data using Marin-derated endurance strength and Basquin power-law S-N evaluation.
 */
export function generateFatigueCurve(
  params: DesignParameters
): FatigueCurvePoint[] {
  const mat = getMaterialById(params.materialId);
  if (!mat) return [];

  const fatigueMat = buildFatigueMaterialProfile(mat);
  const marin = calculateMarinFactors({
    unmodifiedEnduranceLimitMpa: fatigueMat.unmodifiedEnduranceLimitMpa,
    sutMpa: mat.tensileStrength,
    diameterMm: params.diameter,
    surfaceFinish: 'machined',
    loadingMode: 'combined',
    operatingTempC: params.temperature,
    reliabilityPercent: 90,
  });

  const Se = marin.modifiedEnduranceLimitMpa;
  const sm1e3 = Math.max(Se * 1.05, 0.9 * mat.tensileStrength);
  const ne = fatigueMat.enduranceCycles;
  const expSpan = Math.max(1, Math.log10(ne / 1e3));
  const marinBasquinB = -Math.log10(sm1e3 / Math.max(10, Se)) / expSpan;
  const marinBasquinA = sm1e3 / Math.pow(1e3, marinBasquinB);
  const points: FatigueCurvePoint[] = [];

  for (let exp = 3; exp <= 7; exp += 0.25) {
    const N = Math.pow(10, exp);
    let stress: number;
    if (fatigueMat.hasEndurancePlateau && N >= ne) {
      stress = Se;
    } else {
      const evaluated = evaluateStressLife(N, marinBasquinA, marinBasquinB, { min: 1e3, max: ne });
      stress = fatigueMat.hasEndurancePlateau ? Math.max(evaluated.stressMpa, Se) : evaluated.stressMpa;
    }

    points.push({
      cycles: Math.round(N),
      stress: Math.round(stress * 10) / 10,
    });
  }

  return points;
}

function emptyResult(message = 'Material not found.'): AnalysisResult {
  return {
    vonMisesStress: 0,
    yieldStrength: 0,
    factorOfSafety: 0,
    maxDeflection: 0,
    torqueCapacity: 0,
    shearStress: 0,
    bendingStress: 0,
    status: 'fail',
    statusMessage: message,
  };
}
