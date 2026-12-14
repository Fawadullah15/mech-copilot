import {
  SHAFT_DESIGN_VERSION,
  type Quantity,
  type SectionResult,
  type ShaftDesignInput,
  type ShaftDesignIssue,
  type ShaftDesignMaterialLookup,
  type ShaftDesignMaterialSnapshot,
  ShaftMaterialYieldOption,
  type ShaftDesignResult,
  type ShaftDesignStatus,
} from './types';
import {
  POWER_TORQUE_TOLERANCE,
  bendingMomentFromForceNmm,
  powerFromTorqueSpeedW,
  requiredDiameterMm,
  sectionStresses,
  standardizedDiameterMm,
  torqueFromPowerSpeedNm,
} from './mechanics';
import { calculateSolidShaftGeometry } from '../shaftStatic/mechanics';

const LENGTH_TO_MM: Record<string, number> = { mm: 1, m: 1000 };
const FORCE_TO_N: Record<string, number> = { N: 1, kN: 1000 };
const TORQUE_TO_NMM: Record<string, number> = { Nm: 1000, 'N·m': 1000, Nmm: 1, 'N·mm': 1 };
const POWER_TO_W: Record<string, number> = { W: 1, kW: 1000 };
const SPEED_TO_RPM: Record<string, number> = { RPM: 1, 'rad/s': 60 / (2 * Math.PI) };
const STRESS_TO_MPA: Record<string, number> = { MPa: 1, Pa: 1e-6, GPa: 1000 };

const ASSUMPTIONS = [
  'Solid circular homogeneous isotropic linear-elastic shaft; nominal stresses at the outer fiber.',
  'Static strength verification only, under the selected failure criterion (von Mises or Tresca).',
  'Torque is constant along the shaft; each section uses its own diameter and bending moment when supplied.',
  'Axial stress, when an axial force is supplied, is combined with bending stress at the worst outer fiber.',
];

const LIMITATIONS = [
  'Static yield check only: fatigue, dynamic/shock loading, deflection, critical speed, buckling and misalignment are NOT assessed.',
  'Stress concentrations from keyways, shoulders, fillets and holes are NOT included (no Kt factors).',
  'Transverse shear stress (VQ/It) and bearing reactions are not evaluated; transverse force is used only to derive bending moment for the selected support model.',
  'Compressive axial load buckling is not assessed.',
  'A PASS means the static criterion is met for the stated inputs; it is not a comprehensive shaft safety certification.',
];

const DISCLAIMER =
  'Deterministic engineering calculation subject to the stated assumptions, limitations and material data provenance. Independent licensed-engineer review is required before manufacture.';

function generateCalculationId(): string {
  const uuid =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `shaft-design-${uuid.slice(0, 12)}`;
}

function isQuantity(v: unknown): v is Quantity {
  return typeof v === 'object' && v !== null && 'value' in v && 'unit' in v;
}

function normalize(
  parameter: string,
  raw: Quantity | number | undefined,
  table: Record<string, number>,
  defaultUnit: string,
  issues: ShaftDesignIssue[]
): number | null {
  if (raw === undefined || raw === null) return null;
  const value = isQuantity(raw) ? raw.value : raw;
  const unit = isQuantity(raw) ? raw.unit : defaultUnit;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push({ code: 'INVALID_VALUE', parameter, message: `${parameter} must be a finite number.`, expectedUnit: defaultUnit });
    return null;
  }
  const factor = table[unit];
  if (factor === undefined) {
    issues.push({
      code: 'INCOMPATIBLE_UNIT',
      parameter,
      message: `${parameter} unit '${unit}' is not supported. Supported: ${Object.keys(table).join(', ')}.`,
      expectedUnit: defaultUnit,
    });
    return null;
  }
  const converted = value * factor;
  if (!Number.isFinite(converted)) {
    issues.push({ code: 'NUMERICAL_OVERFLOW', parameter, message: `${parameter} conversion exceeded finite numeric bounds.`, expectedUnit: defaultUnit });
    return null;
  }
  return converted;
}

function fmt(n: number, digits = 5): string {
  return Number.isFinite(n) ? n.toFixed(digits) : String(n);
}

function sizeRangeContains(range: { minMm: number | null; maxMm: number | null } | null | undefined, d: number): boolean {
  if (!range) return true;
  if (range.minMm !== null && d < range.minMm) return false;
  if (range.maxMm !== null && d > range.maxMm) return false;
  return true;
}

function pickYieldOption(
  material: ShaftDesignMaterialSnapshot,
  diameterMm: number | null
): { option: ShaftMaterialYieldOption | null; error: string | null } {
  const options = (material.yieldOptions || []).filter((o) => o.yieldStrengthMPa > 0);
  if (options.length === 0) return { option: null, error: null };
  const rank = (o: ShaftMaterialYieldOption) => (o.passEligible ? 0 : 2) + (o.isDesignBasis ? 0 : 1);
  if (diameterMm !== null && diameterMm > 0) {
    const applicable = options.filter((o) => sizeRangeContains(o.sizeRangeMm, diameterMm));
    if (applicable.length === 0) {
      const ranges = options.map((o) => o.sizeRange || 'unbounded').join(', ');
      return {
        option: null,
        error: `No sourced yield strength for '${material.name}' applies to a ${diameterMm} mm shaft (available size ranges: ${ranges}). Select a condition/size range covering this diameter or supply a verified yield value.`,
      };
    }
    return { option: [...applicable].sort((a, b) => rank(a) - rank(b))[0], error: null };
  }
  return { option: [...options].sort((a, b) => rank(a) - rank(b))[0], error: null };
}

function checkYieldSizeRange(material: ShaftDesignMaterialSnapshot, diameterMm: number): string | null {
  const options = (material.yieldOptions || []).filter((o) => o.yieldStrengthMPa > 0);
  if (options.length === 0 || !(diameterMm > 0)) return null;
  const applicable = options.filter((o) => sizeRangeContains(o.sizeRangeMm, diameterMm));
  const passApplicable = applicable.some((o) => o.passEligible);
  if (material.provenance === 'DATABASE_VERIFIED' && !passApplicable) {
    const ranges = options.filter((o) => o.passEligible).map((o) => o.sizeRange || 'unbounded').join(', ');
    return `The selected diameter ${diameterMm.toFixed(2)} mm is outside the sourced size range(s) for the verified yield minimum of '${material.name}' (${ranges || 'none'}). The minimum does not apply at this diameter; choose an applicable condition or supply a verified yield value.`;
  }
  return null;
}

export function runShaftDesignCalculation(
  input: ShaftDesignInput,
  materialLookup?: ShaftDesignMaterialLookup
): ShaftDesignResult {
  const calculationId = generateCalculationId();
  const timestamp = new Date().toISOString();
  const criterion = input.requirements?.criterion ?? 'von_mises';
  const missing: ShaftDesignIssue[] = [];
  const invalid: ShaftDesignIssue[] = [];
  const warnings: string[] = [];
  const equations: ShaftDesignResult['equations'] = [];

  const base = (status: ShaftDesignStatus): ShaftDesignResult => ({
    calculationId,
    calculationVersion: SHAFT_DESIGN_VERSION,
    projectId: input.projectId ?? null,
    status,
    timestamp,
    criterion,
    inputSnapshot: input,
    normalizedInputs: {
      torqueNmm: null,
      bendingMomentNmm: null,
      axialForceN: 0,
      diameterMm: null,
      lengthMm: null,
      targetSafetyFactor: input.requirements?.targetSafetyFactor ?? null,
    },
    operatingPoint: null,
    material: null,
    sections: [],
    governingSectionId: null,
    stresses: null,
    factorOfSafety: null,
    diameters: {
      theoreticalMinimumMm: null,
      selectedMm: null,
      standardizedMm: null,
      standardizedVerified: null,
      selectedVerified: null,
    },
    equations,
    intermediates: {},
    assumptions: ASSUMPTIONS,
    limitations: LIMITATIONS,
    warnings,
    missingInputs: missing,
    validationErrors: invalid,
    disclaimer: DISCLAIMER,
  });

  // ── Operating point: torque direct, or power + speed, with conflict detection ──
  const op = input.operating ?? {};
  const torqueIn = normalize('torque', op.torque, TORQUE_TO_NMM, 'Nm', invalid);
  const powerIn = normalize('power', op.power, POWER_TO_W, 'kW', invalid);
  const speedIn = normalize('speed', op.speed, SPEED_TO_RPM, 'RPM', invalid);

  if (speedIn !== null && speedIn <= 0) {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'speed', message: 'Rotational speed must be greater than zero.', expectedUnit: 'RPM' });
  }
  if (powerIn !== null && powerIn < 0) {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'power', message: 'Power must not be negative.', expectedUnit: 'kW' });
  }
  if (torqueIn !== null && torqueIn < 0) {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'torque', message: 'Torque magnitude must not be negative; supply the absolute transmitted torque.', expectedUnit: 'Nm' });
  }

  let torqueNmm: number | null = torqueIn;
  let operatingPoint: ShaftDesignResult['operatingPoint'] = null;
  if (torqueIn !== null && speedIn !== null && speedIn > 0) {
    const torqueNm = torqueIn / 1000;
    const pCalc = powerFromTorqueSpeedW(torqueNm, speedIn);
    let consistent = true;
    let relDiff: number | null = null;
    if (powerIn !== null) {
      relDiff = Math.abs(powerIn - pCalc) / Math.max(Math.abs(powerIn), Math.abs(pCalc), 1e-9);
      consistent = relDiff <= POWER_TORQUE_TOLERANCE;
      if (!consistent) {
        invalid.push({
          code: 'CONFLICTING_INPUTS',
          parameter: 'power',
          message: `Supplied power (${fmt(powerIn, 2)} W) conflicts with 2*pi*N*T/60 (${fmt(pCalc, 2)} W) by ${(relDiff * 100).toFixed(2)}%, above the ${(POWER_TORQUE_TOLERANCE * 100).toFixed(1)}% tolerance. Correct power, speed or torque; no value was silently chosen.`,
          expectedUnit: 'kW',
        });
      }
    }
    operatingPoint = {
      torqueNm,
      torqueNmm: torqueIn,
      powerW: powerIn ?? pCalc,
      powerKW: (powerIn ?? pCalc) / 1000,
      speedRpm: speedIn,
      angularVelocityRadS: (2 * Math.PI * speedIn) / 60,
      source: powerIn !== null ? 'verified_consistent' : 'torque_speed',
      consistencyChecked: powerIn !== null,
      relativeDifference: relDiff,
    };
    equations.push({
      name: 'Transmitted power',
      symbolic: 'P = 2*pi*N*T/60',
      substituted: `P = 2*pi*${fmt(speedIn, 3)}*${fmt(torqueNm, 4)}/60`,
      result: `${fmt(pCalc, 3)} W (${fmt(pCalc / 1000, 5)} kW)`,
    });
  } else if (torqueIn === null && powerIn !== null && speedIn !== null && speedIn > 0) {
    const torqueNm = torqueFromPowerSpeedNm(powerIn, speedIn);
    torqueNmm = torqueNm * 1000;
    operatingPoint = {
      torqueNm,
      torqueNmm,
      powerW: powerIn,
      powerKW: powerIn / 1000,
      speedRpm: speedIn,
      angularVelocityRadS: (2 * Math.PI * speedIn) / 60,
      source: 'power_speed',
      consistencyChecked: false,
      relativeDifference: null,
    };
    equations.push({
      name: 'Torque from power and speed',
      symbolic: 'T = 9550*P(kW)/N = 60*P/(2*pi*N)',
      substituted: `T = 60*${fmt(powerIn, 2)}/(2*pi*${fmt(speedIn, 3)})`,
      result: `${fmt(torqueNm, 4)} Nm`,
    });
  } else if (torqueIn !== null) {
    operatingPoint = {
      torqueNm: torqueIn / 1000,
      torqueNmm: torqueIn,
      powerW: null,
      powerKW: null,
      speedRpm: null,
      angularVelocityRadS: null,
      source: 'torque_direct',
      consistencyChecked: false,
      relativeDifference: null,
    };
  } else {
    missing.push({
      code: 'MISSING_INPUT',
      parameter: 'torque',
      message: 'Provide applied torque directly, or power together with rotational speed so torque can be calculated.',
      expectedUnit: 'Nm',
    });
  }

  // ── Loading: bending moment direct, or transverse force + span + support model ──
  const load = input.loading ?? {};
  const momentIn = normalize('bendingMoment', load.bendingMoment, TORQUE_TO_NMM, 'Nm', invalid);
  const forceIn = normalize('transverseForce', load.transverseForce, FORCE_TO_N, 'N', invalid);
  const spanIn = normalize('span', load.span, LENGTH_TO_MM, 'mm', invalid);
  const axialIn = normalize('axialForce', load.axialForce, FORCE_TO_N, 'N', invalid) ?? 0;

  let bendingMomentNmm: number | null = momentIn;
  if (forceIn !== null) {
    if (forceIn < 0) {
      invalid.push({ code: 'INVALID_VALUE', parameter: 'transverseForce', message: 'Transverse force magnitude must not be negative.', expectedUnit: 'N' });
    }
    if (spanIn === null) {
      missing.push({ code: 'MISSING_INPUT', parameter: 'span', message: 'A span (bearing distance) is required to derive bending moment from transverse force.', expectedUnit: 'mm' });
    } else if (spanIn <= 0) {
      invalid.push({ code: 'INVALID_VALUE', parameter: 'span', message: 'Span must be greater than zero.', expectedUnit: 'mm' });
    } else {
      const model = load.supportModel ?? 'simply_supported_central';
      if (!load.supportModel) {
        warnings.push('Support model not specified: simply supported shaft with central transverse load assumed for bending-moment derivation (M = F*L/4). Select a support model to confirm.');
      }
      const derived = bendingMomentFromForceNmm(Math.abs(forceIn), spanIn, model);
      equations.push({
        name: 'Bending moment from transverse force',
        symbolic: model === 'cantilever_end' ? 'M = F*L' : 'M = F*L/4',
        substituted: `M = ${fmt(Math.abs(forceIn), 3)}*${fmt(spanIn, 3)}${model === 'cantilever_end' ? '' : '/4'}`,
        result: `${fmt(derived, 3)} Nmm (${fmt(derived / 1000, 4)} Nm)`,
      });
      if (momentIn !== null) {
        const rel = Math.abs(momentIn - derived) / Math.max(Math.abs(momentIn), Math.abs(derived), 1e-9);
        if (rel > 0.05) {
          invalid.push({
            code: 'CONFLICTING_INPUTS',
            parameter: 'bendingMoment',
            message: `Supplied bending moment (${fmt(momentIn / 1000, 4)} Nm) conflicts with the force/span derivation (${fmt(derived / 1000, 4)} Nm) by ${(rel * 100).toFixed(2)}%. Correct one of them; no value was silently chosen.`,
            expectedUnit: 'Nm',
          });
        }
      } else {
        bendingMomentNmm = derived;
      }
    }
  }
  if (bendingMomentNmm !== null && bendingMomentNmm < 0) {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'bendingMoment', message: 'Bending moment magnitude must not be negative.', expectedUnit: 'Nm' });
  }
  if (axialIn < 0) {
    warnings.push('Compressive axial force supplied: compressive stress is combined at the outer fiber, but column buckling is not assessed by this static strength check.');
  }

  // ── Geometry ──
  const geo = input.geometry ?? {};
  const diameterIn = normalize('diameter', geo.diameter, LENGTH_TO_MM, 'mm', invalid);
  const lengthIn = normalize('length', geo.length, LENGTH_TO_MM, 'mm', invalid);
  const selectedIn = normalize('selectedDiameter', input.requirements?.selectedDiameter, LENGTH_TO_MM, 'mm', invalid);
  if (diameterIn !== null && diameterIn <= 0) {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'diameter', message: 'Shaft diameter must be greater than zero.', expectedUnit: 'mm' });
  }
  if (lengthIn !== null && lengthIn <= 0) {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'length', message: 'Shaft length must be greater than zero.', expectedUnit: 'mm' });
  }
  if (selectedIn !== null && selectedIn <= 0) {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'selectedDiameter', message: 'Selected diameter must be greater than zero.', expectedUnit: 'mm' });
  }

  const rawSections = geo.sections ?? [];
  const sectionsIn: Array<{ id: string; label: string; diameterMm: number; lengthMm: number | null; bendingMomentNmm: number | null }> = [];
  rawSections.forEach((s, i) => {
    const d = normalize(`sections[${i}].diameter`, s.diameter, LENGTH_TO_MM, 'mm', invalid);
    const l = normalize(`sections[${i}].length`, s.length, LENGTH_TO_MM, 'mm', invalid);
    const m = normalize(`sections[${i}].bendingMoment`, s.bendingMoment, TORQUE_TO_NMM, 'Nm', invalid);
    if (d !== null && d <= 0) {
      invalid.push({ code: 'INVALID_VALUE', parameter: `sections[${i}].diameter`, message: 'Section diameter must be greater than zero.', expectedUnit: 'mm' });
    }
    if (d !== null) {
      sectionsIn.push({
        id: s.id || `section-${i + 1}`,
        label: s.label || `Section ${i + 1}`,
        diameterMm: d,
        lengthMm: l,
        bendingMomentNmm: m,
      });
    }
  });

  const hasSections = sectionsIn.length > 0;
  if (!hasSections && diameterIn === null && selectedIn === null) {
    // Sizing-only mode is valid: required diameter is calculated without a selected diameter.
    warnings.push('No shaft diameter supplied: sizing mode. The theoretical minimum and standardized diameters are calculated; supply a diameter to verify a specific design.');
  }

  // ── Requirements ──
  const targetFoS = input.requirements?.targetSafetyFactor ?? null;
  if (targetFoS === null) {
    missing.push({ code: 'MISSING_INPUT', parameter: 'targetSafetyFactor', message: 'A target factor of safety is required to evaluate the design.', expectedUnit: 'x' });
  } else if (!Number.isFinite(targetFoS) || targetFoS < 1) {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'targetSafetyFactor', message: 'Target factor of safety must be a finite value of at least 1.0.', expectedUnit: 'x' });
  }
  if (criterion !== 'von_mises' && criterion !== 'tresca') {
    invalid.push({ code: 'INVALID_VALUE', parameter: 'criterion', message: "Design criterion must be 'von_mises' or 'tresca'." });
  }

  // ── Material ──
  let material: ShaftDesignMaterialSnapshot | null = null;
  const matIn = input.material;
  if (matIn?.manual) {
    const m = matIn.manual;
    const sy = normalize('material.yieldStrength', m.yieldStrength, STRESS_TO_MPA, 'MPa', invalid);
    const sut = normalize('material.ultimateTensileStrength', m.ultimateTensileStrength, STRESS_TO_MPA, 'MPa', invalid);
    const eMod = normalize('material.elasticModulus', m.elasticModulus, STRESS_TO_MPA, 'MPa', invalid);
    if (sy === null) {
      missing.push({ code: 'MISSING_INPUT', parameter: 'material.yieldStrength', message: 'Manual material properties require a yield strength supplied by the user.', expectedUnit: 'MPa' });
    } else if (sy <= 0) {
      invalid.push({ code: 'INVALID_VALUE', parameter: 'material.yieldStrength', message: 'Yield strength must be greater than zero.', expectedUnit: 'MPa' });
    }
    if (sut !== null && sy !== null && sut < sy) {
      invalid.push({ code: 'INVALID_VALUE', parameter: 'material.ultimateTensileStrength', message: 'Ultimate tensile strength must not be lower than yield strength.', expectedUnit: 'MPa' });
    }
    if (eMod !== null && eMod <= 0) {
      invalid.push({ code: 'INVALID_VALUE', parameter: 'material.elasticModulus', message: 'Elastic modulus must be greater than zero.', expectedUnit: 'MPa' });
    }
    if (sy !== null && sy > 0) {
      material = {
        materialId: null,
        name: m.name || 'User-supplied material',
        grade: m.grade ?? null,
        yieldStrengthMPa: sy,
        ultimateTensileStrengthMPa: sut,
        elasticModulusMPa: eMod,
        provenance: 'USER_SUPPLIED',
        source: m.sourceNote ?? 'User-supplied values (not independently verified)',
        propertyBasis: 'user_supplied',
      };
      warnings.push('Material properties were supplied by the user and are used as stated; they were not verified against a material standard.');
      if (sut === null) warnings.push('Ultimate tensile strength not supplied: recorded as unavailable; static yield verification uses yield strength only.');
      if (eMod === null) warnings.push('Elastic modulus not supplied: recorded as unavailable; deflection and stiffness checks are outside this calculation.');
    }
  } else if (matIn?.materialId) {
    material = materialLookup ? materialLookup(matIn.materialId) : null;
    if (!material) {
      missing.push({ code: 'MISSING_INPUT', parameter: 'materialId', message: `Material '${matIn.materialId}' was not found in the material database. Select an available material or supply verified manual properties.`, expectedUnit: 'MPa' });
    } else if (material.yieldStrengthMPa === null || material.yieldStrengthMPa === undefined) {
      missing.push({
        code: 'MISSING_INPUT',
        parameter: 'material.yieldStrength',
        message: material.yieldMissingReason || `Material '${material.name}' has no yield strength on record; a yield-based verdict cannot be computed.`,
        expectedUnit: 'MPa',
      });
    } else {
      // Phase 6: pick the yield property applicable to the shaft diameter
      // (condition/size-specific rows). A PASS requires a sourced
      // specified minimum applicable to the selected diameter.
      const picked = pickYieldOption(material, diameterIn ?? selectedIn ?? null);
      if (picked.error) {
        missing.push({ code: 'MATERIAL_SIZE_RANGE', parameter: 'materialId', message: picked.error, expectedUnit: 'MPa' });
      } else if (picked.option) {
        material = {
          ...material,
          yieldStrengthMPa: picked.option.yieldStrengthMPa,
          provenance: picked.option.passEligible ? 'DATABASE_VERIFIED' : 'DATABASE_UNVERIFIED',
          propertyBasis: picked.option.passEligible
            ? 'minimum_specified'
            : picked.option.basis === 'range'
              ? 'range_reference'
              : picked.option.basis === 'user_provided'
                ? 'user_supplied'
                : 'typical',
          source: picked.option.sourceName || material.source,
        };
        if (picked.option.sizeRange) {
          warnings.push(`Yield strength ${picked.option.yieldStrengthMPa} MPa applies to ${picked.option.conditionLabel || 'the stated condition'}${picked.option.sizeRange ? `, size range ${picked.option.sizeRange}` : ''} (${picked.option.basis}, ${picked.option.provenanceTier}).`);
        }
      }
      if (material.provenance === 'DATABASE_UNVERIFIED') {
        missing.push({ code: 'UNVERIFIED_MATERIAL', parameter: 'materialId', message: `Material '${material.name}' has unverified properties in the database. Results are preliminary; supply a verified value or select a verified material for a PASS verdict.`, expectedUnit: 'MPa' });
      }
    }
  } else {
    missing.push({ code: 'MISSING_INPUT', parameter: 'material', message: 'Select a material from the database or supply manual material properties with yield strength.', expectedUnit: 'MPa' });
  }

  if (torqueNmm === null && !missing.some((m) => m.parameter === 'torque')) {
    missing.push({ code: 'MISSING_INPUT', parameter: 'torque', message: 'Applied torque could not be determined from the supplied operating conditions.', expectedUnit: 'Nm' });
  }
  if (bendingMomentNmm === null) {
    // Pure torsion is a valid explicit case only when the user states no bending load.
    bendingMomentNmm = 0;
    warnings.push('No bending moment or transverse force supplied: pure torsion case assumed for stress evaluation. If bending loads exist, supply the bending moment or transverse force with span and support model.');
  }

  const finish = (status: ShaftDesignStatus, partial: Partial<ShaftDesignResult>): ShaftDesignResult => ({
    ...base(status),
    operatingPoint,
    material,
    ...partial,
    normalizedInputs: {
      torqueNmm,
      bendingMomentNmm,
      axialForceN: axialIn,
      diameterMm: diameterIn ?? selectedIn,
      lengthMm: lengthIn,
      targetSafetyFactor: targetFoS,
    },
  });

  if (invalid.length > 0) return finish('INVALID', {});
  if (missing.length > 0 || torqueNmm === null || targetFoS === null || !material) {
    return finish('INCOMPLETE', {});
  }

  // ── Section evaluation ──
  const sy = material.yieldStrengthMPa as number;
  const evalSections = hasSections
    ? sectionsIn
    : [
        {
          id: 'shaft',
          label: 'Shaft',
          diameterMm: diameterIn ?? selectedIn ?? 0,
          lengthMm: lengthIn,
          bendingMomentNmm: null as number | null,
        },
      ];

  const sizingOnly = !hasSections && evalSections[0].diameterMm <= 0;
  const requiredFor = (mNmm: number) => requiredDiameterMm(torqueNmm, mNmm, axialIn, sy, targetFoS, criterion);

  const sections: SectionResult[] = [];
  for (const s of evalSections) {
    const mNmm = s.bendingMomentNmm ?? bendingMomentNmm;
    const reqD = requiredFor(mNmm);
    if (!Number.isFinite(reqD)) {
      invalid.push({ code: 'NUMERICAL_OVERFLOW', parameter: 'diameter', message: 'Required-diameter calculation exceeded finite numeric bounds.' });
      return finish('INVALID', {});
    }
    if (sizingOnly) {
      const evalD = standardizedDiameterMm(reqD) ?? reqD;
      const st = sectionStresses(torqueNmm, mNmm, axialIn, evalD, criterion);
      const fos = st.equivalentStressMPa === 0 ? null : sy / st.equivalentStressMPa;
      sections.push({
        sectionId: s.id,
        label: s.label,
        diameterMm: evalD,
        lengthMm: s.lengthMm,
        bendingMomentNmm: mNmm,
        torqueNmm,
        axialForceN: axialIn,
        ...sectionGeometry(evalD),
        ...st,
        criterion,
        actualSafetyFactor: fos,
        requiredSafetyFactor: targetFoS,
        requiredDiameterMm: reqD,
        status: fos === null || fos >= targetFoS * (1 - 1e-9) ? 'PASS' : 'FAIL',
      });
      continue;
    }
    const st = sectionStresses(torqueNmm, mNmm, axialIn, s.diameterMm, criterion);
    if (!Object.values(st).every(Number.isFinite)) {
      invalid.push({ code: 'NUMERICAL_OVERFLOW', parameter: 'diameter', message: 'Stress calculation exceeded finite numeric bounds.' });
      return finish('INVALID', {});
    }
    const fos = st.equivalentStressMPa === 0 ? null : sy / st.equivalentStressMPa;
    sections.push({
      sectionId: s.id,
      label: s.label,
      diameterMm: s.diameterMm,
      lengthMm: s.lengthMm,
      bendingMomentNmm: mNmm,
      torqueNmm,
      axialForceN: axialIn,
      ...sectionGeometry(s.diameterMm),
      ...st,
      criterion,
      actualSafetyFactor: fos,
      requiredSafetyFactor: targetFoS,
      requiredDiameterMm: reqD,
      status: fos === null || fos >= targetFoS * (1 - 1e-9) ? 'PASS' : 'FAIL',
    });
  }

  const governing = sections.reduce((a, b) =>
    (a.actualSafetyFactor ?? Infinity) <= (b.actualSafetyFactor ?? Infinity) ? a : b
  );
  const theoreticalMin = Math.max(...sections.map((s) => s.requiredDiameterMm));
  const selectedMm = sizingOnly ? null : (selectedIn ?? diameterIn ?? governing.diameterMm);
  const standardizedMm = standardizedDiameterMm(theoreticalMin);

  const verifyAt = (d: number | null): boolean | null => {
    if (d === null || d <= 0) return null;
    return evalSections.every((s) => {
      const st = sectionStresses(torqueNmm, s.bendingMomentNmm ?? bendingMomentNmm, axialIn, d, criterion);
      return st.equivalentStressMPa === 0 || sy / st.equivalentStressMPa >= targetFoS * (1 - 1e-9);
    });
  };
  const selectedVerified = verifyAt(selectedMm);
  const standardizedVerified = verifyAt(standardizedMm);

  // The sourced yield minimum must apply to the final selected diameter;
  // a diameter outside its size range cannot claim that minimum.
  const finalDiameterMm = selectedMm ?? standardizedMm ?? governing.diameterMm;
  const yieldRangeCheck = checkYieldSizeRange(material, finalDiameterMm);
  if (yieldRangeCheck) {
    missing.push({ code: 'MATERIAL_SIZE_RANGE', parameter: 'materialId', message: yieldRangeCheck, expectedUnit: 'MPa' });
    return finish('INCOMPLETE', {
      sections,
      diameters: {
        theoreticalMinimumMm: theoreticalMin,
        selectedMm,
        standardizedMm,
        selectedVerified,
        standardizedVerified,
      },
    });
  }

  const g = governing;
  equations.push(
    {
      name: 'Bending stress',
      symbolic: 'sigma_b = 32*M/(pi*d^3)',
      substituted: `sigma_b = 32*${fmt(g.bendingMomentNmm, 3)}/(pi*${fmt(g.diameterMm, 4)}^3)`,
      result: `${fmt(g.bendingStressMPa)} MPa`,
    },
    {
      name: 'Torsional shear stress',
      symbolic: 'tau = 16*T/(pi*d^3)',
      substituted: `tau = 16*${fmt(g.torqueNmm, 3)}/(pi*${fmt(g.diameterMm, 4)}^3)`,
      result: `${fmt(g.torsionalShearStressMPa)} MPa`,
    },
    ...(axialIn !== 0
      ? [
          {
            name: 'Axial stress',
            symbolic: 'sigma_a = 4*F/(pi*d^2)',
            substituted: `sigma_a = 4*${fmt(axialIn, 3)}/(pi*${fmt(g.diameterMm, 4)}^2)`,
            result: `${fmt(g.axialStressMPa)} MPa`,
          },
        ]
      : []),
    {
      name: criterion === 'tresca' ? 'Tresca equivalent stress' : 'von Mises equivalent stress',
      symbolic: criterion === 'tresca' ? 'sigma_Tresca = sqrt(sigma_x^2 + 4*tau^2)' : 'sigma_vm = sqrt(sigma_x^2 + 3*tau^2)',
      substituted: `sqrt(${fmt(g.normalStressMPa)}^2 + ${criterion === 'tresca' ? 4 : 3}*${fmt(g.torsionalShearStressMPa)}^2)`,
      result: `${fmt(g.equivalentStressMPa)} MPa`,
    },
    {
      name: 'Factor of safety',
      symbolic: 'FoS = Sy / sigma_eq',
      substituted: g.actualSafetyFactor === null ? 'FoS unbounded (zero equivalent stress)' : `FoS = ${fmt(sy, 3)} / ${fmt(g.equivalentStressMPa)}`,
      result: g.actualSafetyFactor === null ? 'unbounded' : `${fmt(g.actualSafetyFactor)} (required >= ${fmt(targetFoS, 3)})`,
    },
    {
      name: 'Required diameter',
      symbolic:
        criterion === 'tresca'
          ? 'd = { sqrt((32M)^2 + 4(16T)^2) / (pi*Sy/FoS) }^(1/3)'
          : 'd = { sqrt((32M)^2 + 3(16T)^2) / (pi*Sy/FoS) }^(1/3)',
      substituted: `governing section ${g.label}: M=${fmt(g.bendingMomentNmm, 3)} Nmm, T=${fmt(g.torqueNmm, 3)} Nmm, Sy=${fmt(sy, 3)} MPa, FoS=${fmt(targetFoS, 3)}${axialIn !== 0 ? ' (axial term solved numerically)' : ''}`,
      result: `${fmt(theoreticalMin)} mm`,
    }
  );

  if (g.equivalentStressMPa === 0) {
    warnings.push('Zero equivalent stress: the shaft is unloaded under the supplied inputs, so the factor of safety is unbounded. Confirm the loading inputs are complete.');
  }
  if (hasSections) {
    warnings.push(`Governing section is ${g.label} (${g.sectionId}) with the lowest factor of safety. Shoulder stress concentrations between sections are not included.`);
  }
  if (standardizedMm !== null && standardizedVerified === false) {
    warnings.push('The standardized diameter did not verify on independent re-evaluation; do not use it without redesign.');
  }

  const status: ShaftDesignStatus = sizingOnly
    ? 'PASS'
    : sections.every((s) => s.status === 'PASS')
      ? 'PASS'
      : 'FAIL';

  return finish(status, {
    sections,
    governingSectionId: g.sectionId,
    stresses: {
      bendingStressMPa: g.bendingStressMPa,
      axialStressMPa: g.axialStressMPa,
      torsionalShearStressMPa: g.torsionalShearStressMPa,
      equivalentStressMPa: g.equivalentStressMPa,
    },
    factorOfSafety: {
      actual: g.actualSafetyFactor,
      required: targetFoS,
      marginPercent:
        g.actualSafetyFactor === null ? null : ((g.actualSafetyFactor - targetFoS) / targetFoS) * 100,
      satisfied: g.actualSafetyFactor === null || g.actualSafetyFactor >= targetFoS * (1 - 1e-9),
    },
    diameters: {
      theoreticalMinimumMm: theoreticalMin,
      selectedMm,
      standardizedMm,
      standardizedVerified,
      selectedVerified,
    },
    intermediates: {
      allowableStressMPa: sy / targetFoS,
      governingSection: g.label,
      sectionCount: sections.length,
      torqueNm: torqueNmm / 1000,
      bendingMomentNm: bendingMomentNmm / 1000,
    },
  });
}

function sectionGeometry(diameterMm: number): {
  crossSectionAreaMm2: number;
  secondMomentOfAreaMm4: number;
  polarSecondMomentOfAreaMm4: number;
} {
  if (diameterMm <= 0) {
    return { crossSectionAreaMm2: 0, secondMomentOfAreaMm4: 0, polarSecondMomentOfAreaMm4: 0 };
  }
  const geo = calculateSolidShaftGeometry(diameterMm);
  return {
    crossSectionAreaMm2: geo.crossSectionAreaMm2,
    secondMomentOfAreaMm4: geo.secondMomentOfAreaMm4,
    polarSecondMomentOfAreaMm4: geo.polarSecondMomentOfAreaMm4,
  };
}
