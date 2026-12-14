function generateCalculationId(): string {
  const uuid =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `calc-${uuid.slice(0, 12)}`;
}
import {
  SHAFT_STATIC_SOLVER_NAME,
  SHAFT_STATIC_SOLVER_VERSION,
  type MaterialLookupFn,
  type ShaftStaticInput,
  type ShaftStaticResultContract,
  type ShaftStaticStatus,
} from './types';
import { validateShaftStaticInputs } from './validation';
import {
  calculatePowerTorqueRelationship,
  calculateSolidShaftGeometry,
  calculateSolidShaftStresses,
  calculateTheoreticalMinShaftDiameter,
  evaluateStaticSafetyFactor,
  POWER_TORQUE_CONSISTENCY_TOLERANCE,
} from './mechanics';

const MODEL_ASSUMPTIONS = [
  'Solid circular homogeneous isotropic linear-elastic shaft cross-section.',
  'Static torque and explicitly supplied resultant bending moment loading.',
  'Ductile material yielding evaluated via plane-stress von Mises criterion at outer fiber.',
  'Nominal stresses only; no stress concentration factors, keyways, fillets, or fatigue.',
];

const MODEL_LIMITATIONS = [
  'Excludes fatigue / cyclic loading, shock / impact factors, and stress concentrations (Kt).',
  'Excludes axial loads, transverse shear (VQ/It), shaft deflection, angle of twist, and critical speed.',
  'Excludes hollow shafts, stepped shoulders, thermal stresses, buckling, and nonlinear plasticity.',
];

const MODEL_DISCLAIMER =
  'Engineering calculation subject to stated model assumptions and material data provenance. Does not constitute professional engineering certification or guaranteed safety; independent licensed engineer review is required.';

export function runSolidShaftStaticAnalysis(
  rawInput: ShaftStaticInput,
  materialLookup?: MaterialLookupFn
): ShaftStaticResultContract {
  const calculationId = generateCalculationId();
  const timestamp = new Date().toISOString();
  const mode = rawInput.mode ?? (rawInput.diameter !== undefined ? 'size_and_verify' : 'size');

  const validation = validateShaftStaticInputs(rawInput, materialLookup);

  if (!validation.ok || !validation.validated) {
    return {
      calculationId,
      projectId: rawInput.projectId ?? null,
      solverName: SHAFT_STATIC_SOLVER_NAME,
      solverVersion: SHAFT_STATIC_SOLVER_VERSION,
      mode,
      status: validation.status as ShaftStaticStatus,
      timestamp,
      inputSnapshot: { ...rawInput },
      normalizedInputs: {
        diameterMm: null,
        torqueNmm: null,
        bendingMomentNmm: null,
        rotationalSpeedRpm: null,
        suppliedPowerW: null,
        requiredSafetyFactor: rawInput.requiredSafetyFactor ?? null,
        yieldStrengthMPa: null,
      },
      materialSnapshot: null,
      geometry: null,
      powerRelationship: null,
      stresses: null,
      safetyFactor: null,
      theoreticalMinDiameterMm: null,
      selectedDiameterMm: null,
      verifiedDiameterMm: null,
      equationsUsed: [],
      missingInputs: validation.missingInputs,
      validationErrors: validation.validationErrors,
      unsupportedReasons: validation.unsupportedReasons,
      warnings: validation.warnings,
      assumptions: MODEL_ASSUMPTIONS,
      limitations: MODEL_LIMITATIONS,
      disclaimer: MODEL_DISCLAIMER,
    };
  }

  const v = validation.validated;
  const warnings = [...v.warnings];
  const equationsUsed: ShaftStaticResultContract['equationsUsed'] = [];

  // 1. Optional power–torque consistency check
  let powerRelationship = null;
  if (v.rotationalSpeedRpm !== null) {
    if (v.rotationalSpeedRpm > 0) {
      if (v.bendingMomentNmm > 0) {
        warnings.push(
          'Rotating shaft under bending moment: each revolution subjects outer fibers to cyclic reversed bending stress. Static yield verification does NOT assess fatigue life or endurance limit.'
        );
      } else {
        warnings.push(
          'Rotating shaft: static yield verification only; cyclic fatigue, dynamic effects, and critical speed are not assessed.'
        );
      }
    }
    const pEval = calculatePowerTorqueRelationship(
      v.torqueNmm,
      v.rotationalSpeedRpm,
      v.suppliedPowerW
    );
    powerRelationship = pEval.metrics;
    equationsUsed.push({
      name: 'Mechanical Power Transmission',
      symbolic: 'P = 2 * pi * n * T / 60',
      substituted: `P = 2 * pi * ${v.rotationalSpeedRpm} * ${pEval.metrics.torqueNm} / 60`,
      result: `${pEval.metrics.calculatedPowerW.toFixed(4)} W (${pEval.metrics.calculatedPowerKW.toFixed(5)} kW)`,
    });

    if (!pEval.consistent) {
      return {
        calculationId,
        projectId: rawInput.projectId ?? null,
        solverName: SHAFT_STATIC_SOLVER_NAME,
        solverVersion: SHAFT_STATIC_SOLVER_VERSION,
        mode: v.mode,
        status: 'ERROR',
        timestamp,
        inputSnapshot: { ...rawInput },
        normalizedInputs: {
          diameterMm: v.diameterMm,
          torqueNmm: v.torqueNmm,
          bendingMomentNmm: v.bendingMomentNmm,
          rotationalSpeedRpm: v.rotationalSpeedRpm,
          suppliedPowerW: v.suppliedPowerW,
          requiredSafetyFactor: v.requiredSafetyFactor,
          yieldStrengthMPa: v.material.yieldStrengthMPa,
        },
        materialSnapshot: v.material,
        geometry: null,
        powerRelationship,
        stresses: null,
        safetyFactor: null,
        theoreticalMinDiameterMm: null,
        selectedDiameterMm: v.diameterMm,
        verifiedDiameterMm: null,
        equationsUsed,
        missingInputs: [],
        validationErrors: [
          {
            code: 'INCONSISTENT_POWER_TORQUE',
            parameter: 'power',
            expectedUnit: 'W',
            message: `Supplied power (${v.suppliedPowerW} W) differs from 2*pi*n*T/60 (${pEval.metrics.calculatedPowerW.toFixed(2)} W) by more than ${(POWER_TORQUE_CONSISTENCY_TOLERANCE * 100).toFixed(1)}%.`,
          },
        ],
        unsupportedReasons: [],
        warnings,
        assumptions: MODEL_ASSUMPTIONS,
        limitations: MODEL_LIMITATIONS,
        disclaimer: MODEL_DISCLAIMER,
      };
    }
  }

  // 2. Theoretical minimum shaft diameter
  const theoreticalMinDiameterMm = calculateTheoreticalMinShaftDiameter(
    v.torqueNmm,
    v.bendingMomentNmm,
    v.material.yieldStrengthMPa,
    v.requiredSafetyFactor
  );

  if (
    !Number.isFinite(theoreticalMinDiameterMm)
  ) {
    return {
      calculationId,
      projectId: rawInput.projectId ?? null,
      solverName: SHAFT_STATIC_SOLVER_NAME,
      solverVersion: SHAFT_STATIC_SOLVER_VERSION,
      mode: v.mode,
      status: 'ERROR',
      timestamp,
      inputSnapshot: { ...rawInput },
      normalizedInputs: {
        diameterMm: v.diameterMm,
        torqueNmm: v.torqueNmm,
        bendingMomentNmm: v.bendingMomentNmm,
        rotationalSpeedRpm: v.rotationalSpeedRpm,
        suppliedPowerW: v.suppliedPowerW,
        requiredSafetyFactor: v.requiredSafetyFactor,
        yieldStrengthMPa: v.material.yieldStrengthMPa,
      },
      materialSnapshot: v.material,
      geometry: null,
      powerRelationship,
      stresses: null,
      safetyFactor: null,
      theoreticalMinDiameterMm: null,
      selectedDiameterMm: v.diameterMm,
      verifiedDiameterMm: null,
      equationsUsed,
      missingInputs: [],
      validationErrors: [
        {
          code: 'NUMERICAL_OVERFLOW',
          parameter: 'torque',
          message: 'Minimum diameter calculation exceeded finite IEEE-754 numeric bounds.',
        },
      ],
      unsupportedReasons: [],
      warnings,
      assumptions: MODEL_ASSUMPTIONS,
      limitations: MODEL_LIMITATIONS,
      disclaimer: MODEL_DISCLAIMER,
    };
  }

  equationsUsed.push({
    name: 'Theoretical Minimum Diameter',
    symbolic: 'd_min = [ (16 * n_req / (pi * Sy)) * sqrt(4 * M^2 + 3 * T^2) ]^(1/3)',
    substituted: `d_min = [ (16 * ${v.requiredSafetyFactor} / (pi * ${v.material.yieldStrengthMPa})) * sqrt(4 * ${v.bendingMomentNmm}^2 + 3 * ${v.torqueNmm}^2) ]^(1/3)`,
    result: `${theoreticalMinDiameterMm.toFixed(5)} mm`,
  });

  if (v.torqueNmm === 0 && v.bendingMomentNmm === 0) {
    warnings.push('Zero applied torque and zero bending moment: shaft is unloaded (d_min = 0 mm).');
  }

  // 3. Verification when diameter is provided
  let geometry = null;
  let stresses = null;
  let safetyFactor = null;
  let verifiedDiameterMm: number | null = null;
  let status: ShaftStaticStatus;

  if (v.diameterMm !== null) {
    geometry = calculateSolidShaftGeometry(v.diameterMm);
    stresses = calculateSolidShaftStresses(v.torqueNmm, v.bendingMomentNmm, v.diameterMm);
    safetyFactor = evaluateStaticSafetyFactor(
      v.material.yieldStrengthMPa,
      stresses.vonMisesStressMPa,
      v.requiredSafetyFactor
    );

    if (
      !Number.isFinite(stresses.bendingStressMPa) ||
      !Number.isFinite(stresses.torsionalShearStressMPa) ||
      !Number.isFinite(stresses.vonMisesStressMPa)
    ) {
      return {
        calculationId,
        projectId: rawInput.projectId ?? null,
        solverName: SHAFT_STATIC_SOLVER_NAME,
        solverVersion: SHAFT_STATIC_SOLVER_VERSION,
        mode: v.mode,
        status: 'ERROR',
        timestamp,
        inputSnapshot: { ...rawInput },
        normalizedInputs: {
          diameterMm: v.diameterMm,
          torqueNmm: v.torqueNmm,
          bendingMomentNmm: v.bendingMomentNmm,
          rotationalSpeedRpm: v.rotationalSpeedRpm,
          suppliedPowerW: v.suppliedPowerW,
          requiredSafetyFactor: v.requiredSafetyFactor,
          yieldStrengthMPa: v.material.yieldStrengthMPa,
        },
        materialSnapshot: v.material,
        geometry,
        powerRelationship,
        stresses: null,
        safetyFactor: null,
        theoreticalMinDiameterMm,
        selectedDiameterMm: v.diameterMm,
        verifiedDiameterMm: null,
        equationsUsed,
        missingInputs: [],
        validationErrors: [
          {
            code: 'NUMERICAL_OVERFLOW',
            parameter: 'diameter',
            message: 'Stress calculation exceeded finite IEEE-754 numeric bounds.',
          },
        ],
        unsupportedReasons: [],
        warnings,
        assumptions: MODEL_ASSUMPTIONS,
        limitations: MODEL_LIMITATIONS,
        disclaimer: MODEL_DISCLAIMER,
      };
    }

    equationsUsed.push(
      {
        name: 'Bending Normal Stress',
        symbolic: 'sigma_b = 32 * M / (pi * d^3)',
        substituted: `sigma_b = 32 * ${v.bendingMomentNmm} / (pi * ${v.diameterMm}^3)`,
        result: `${stresses.bendingStressMPa.toFixed(5)} MPa`,
      },
      {
        name: 'Torsional Shear Stress',
        symbolic: 'tau_max = 16 * T / (pi * d^3)',
        substituted: `tau_max = 16 * ${v.torqueNmm} / (pi * ${v.diameterMm}^3)`,
        result: `${stresses.torsionalShearStressMPa.toFixed(5)} MPa`,
      },
      {
        name: 'Plane-Stress von Mises Stress',
        symbolic: 'sigma_vm = sqrt(sigma_b^2 + 3 * tau_max^2)',
        substituted: `sigma_vm = sqrt(${stresses.bendingStressMPa.toFixed(5)}^2 + 3 * ${stresses.torsionalShearStressMPa.toFixed(5)}^2)`,
        result: `${stresses.vonMisesStressMPa.toFixed(5)} MPa`,
      },
      {
        name: 'Static Yield Factor of Safety',
        symbolic: 'n_actual = Sy / sigma_vm',
        substituted:
          typeof safetyFactor.actualSafetyFactor === 'number'
            ? `n_actual = ${v.material.yieldStrengthMPa} / ${stresses.vonMisesStressMPa.toFixed(5)}`
            : 'n_actual = unbounded (sigma_vm = 0)',
        result:
          typeof safetyFactor.actualSafetyFactor === 'number'
            ? `${safetyFactor.actualSafetyFactor.toFixed(5)} (required >= ${v.requiredSafetyFactor})`
            : 'unbounded (zero applied stress)',
      }
    );

    if (!safetyFactor.satisfied) {
      status = 'FAILED';
      warnings.push(
        `Selected diameter (${v.diameterMm} mm) fails static yield criterion: n_actual < n_required (${v.requiredSafetyFactor}). Minimum required diameter is ${theoreticalMinDiameterMm.toFixed(5)} mm.`
      );
    } else if (v.material.dataQualityStatus === 'unverified') {
      status = 'UNVERIFIED';
    } else {
      status = 'PASSED';
      verifiedDiameterMm = v.diameterMm;
    }
  } else {
    status = v.material.dataQualityStatus === 'unverified' ? 'UNVERIFIED' : 'PASSED';
  }

  return {
    calculationId,
    projectId: rawInput.projectId ?? null,
    solverName: SHAFT_STATIC_SOLVER_NAME,
    solverVersion: SHAFT_STATIC_SOLVER_VERSION,
    mode: v.mode,
    status,
    timestamp,
    inputSnapshot: { ...rawInput },
    normalizedInputs: {
      diameterMm: v.diameterMm,
      torqueNmm: v.torqueNmm,
      bendingMomentNmm: v.bendingMomentNmm,
      rotationalSpeedRpm: v.rotationalSpeedRpm,
      suppliedPowerW: v.suppliedPowerW,
      requiredSafetyFactor: v.requiredSafetyFactor,
      yieldStrengthMPa: v.material.yieldStrengthMPa,
    },
    materialSnapshot: v.material,
    geometry,
    powerRelationship,
    stresses,
    safetyFactor,
    theoreticalMinDiameterMm,
    selectedDiameterMm: v.diameterMm,
    verifiedDiameterMm,
    equationsUsed,
    missingInputs: [],
    validationErrors: [],
    unsupportedReasons: [],
    warnings,
    assumptions: MODEL_ASSUMPTIONS,
    limitations: MODEL_LIMITATIONS,
    disclaimer: MODEL_DISCLAIMER,
  };
}

export function sizeSolidCircularShaft(
  input: Omit<ShaftStaticInput, 'mode'>,
  materialLookup?: MaterialLookupFn
): ShaftStaticResultContract {
  return runSolidShaftStaticAnalysis({ ...input, mode: 'size' }, materialLookup);
}

export function verifySolidCircularShaft(
  input: Omit<ShaftStaticInput, 'mode'>,
  materialLookup?: MaterialLookupFn
): ShaftStaticResultContract {
  return runSolidShaftStaticAnalysis({ ...input, mode: 'verify' }, materialLookup);
}
