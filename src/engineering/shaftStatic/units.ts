import type {
  QuantityInput,
  ShaftLengthUnit,
  ShaftForceUnit,
  ShaftTorqueUnit,
  ShaftStressUnit,
  ShaftPowerUnit,
  ShaftSpeedUnit,
} from './types';

export class UnitConversionError extends Error {
  public readonly code = 'UNIT_CONVERSION_ERROR';
  public readonly parameter: string;
  public readonly unit: string;

  constructor(parameter: string, unit: string, message: string) {
    super(message);
    this.name = 'UnitConversionError';
    this.parameter = parameter;
    this.unit = unit;
  }
}

export const SHAFT_LENGTH_TO_MM: Record<ShaftLengthUnit, number> = {
  mm: 1,
  m: 1000,
  inch: 25.4,
};

export const SHAFT_FORCE_TO_N: Record<ShaftForceUnit, number> = {
  N: 1,
  kN: 1000,
  lbf: 4.4482216152605,
};

export const SHAFT_TORQUE_TO_NMM: Record<ShaftTorqueUnit, number> = {
  'N·mm': 1,
  Nmm: 1,
  'N·m': 1000,
  Nm: 1000,
  'lb-ft': 1355.8179483314004,
};

export const SHAFT_STRESS_TO_MPA: Record<ShaftStressUnit, number> = {
  MPa: 1,
  Pa: 1e-6,
  GPa: 1000,
  psi: 0.006894757293168361,
};

export const SHAFT_POWER_TO_W: Record<ShaftPowerUnit, number> = {
  W: 1,
  kW: 1000,
  hp: 745.6998715822702,
};

export const SHAFT_SPEED_TO_RPM: Record<ShaftSpeedUnit, number> = {
  RPM: 1,
  'rad/s': 60 / (2 * Math.PI),
};

export interface NormalizedQuantity<U extends string> {
  originalValue: number;
  originalUnit: U;
  internalValue: number;
  internalUnit: string;
}

function assertFiniteNumber(parameter: string, unit: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new UnitConversionError(
      parameter,
      unit,
      `Parameter '${parameter}' must be a finite numeric value.`
    );
  }
  return value;
}

function convertWithTable<U extends string>(
  parameter: string,
  raw: QuantityInput<U> | number,
  explicitUnit: U | undefined,
  defaultUnit: U,
  internalUnit: string,
  table: Record<U, number>
): NormalizedQuantity<U> {
  const isObj = typeof raw === 'object' && raw !== null;
  const rawValue = isObj ? raw.value : raw;
  const rawUnit = (isObj ? raw.unit : explicitUnit ?? defaultUnit) as U;

  if (typeof rawUnit !== 'string' || !Object.prototype.hasOwnProperty.call(table, rawUnit)) {
    throw new UnitConversionError(
      parameter,
      String(rawUnit),
      `Unsupported or incompatible unit '${String(rawUnit)}' for '${parameter}'. Expected one of: ${Object.keys(table).join(', ')}.`
    );
  }

  const numericValue = assertFiniteNumber(parameter, rawUnit, rawValue);
  const factor = table[rawUnit];
  const internalValue = numericValue * factor;

  if (!Number.isFinite(internalValue)) {
    throw new UnitConversionError(
      parameter,
      rawUnit,
      `Converted value for '${parameter}' overflows finite IEEE-754 representation.`
    );
  }

  return {
    originalValue: numericValue,
    originalUnit: rawUnit,
    internalValue,
    internalUnit,
  };
}

export function normalizeShaftLengthToMm(
  parameter: string,
  raw: QuantityInput<ShaftLengthUnit> | number,
  explicitUnit?: ShaftLengthUnit
): NormalizedQuantity<ShaftLengthUnit> {
  return convertWithTable(parameter, raw, explicitUnit, 'mm', 'mm', SHAFT_LENGTH_TO_MM);
}

export function normalizeShaftForceToN(
  parameter: string,
  raw: QuantityInput<ShaftForceUnit> | number,
  explicitUnit?: ShaftForceUnit
): NormalizedQuantity<ShaftForceUnit> {
  return convertWithTable(parameter, raw, explicitUnit, 'N', 'N', SHAFT_FORCE_TO_N);
}

export function normalizeShaftTorqueToNmm(
  parameter: string,
  raw: QuantityInput<ShaftTorqueUnit> | number,
  explicitUnit?: ShaftTorqueUnit
): NormalizedQuantity<ShaftTorqueUnit> {
  return convertWithTable(parameter, raw, explicitUnit, 'N·m', 'N·mm', SHAFT_TORQUE_TO_NMM);
}

export function normalizeShaftStressToMPa(
  parameter: string,
  raw: QuantityInput<ShaftStressUnit> | number,
  explicitUnit?: ShaftStressUnit
): NormalizedQuantity<ShaftStressUnit> {
  return convertWithTable(parameter, raw, explicitUnit, 'MPa', 'MPa', SHAFT_STRESS_TO_MPA);
}

export function normalizeShaftPowerToW(
  parameter: string,
  raw: QuantityInput<ShaftPowerUnit> | number,
  explicitUnit?: ShaftPowerUnit
): NormalizedQuantity<ShaftPowerUnit> {
  return convertWithTable(parameter, raw, explicitUnit, 'W', 'W', SHAFT_POWER_TO_W);
}

export function normalizeShaftSpeedToRpm(
  parameter: string,
  raw: QuantityInput<ShaftSpeedUnit> | number,
  explicitUnit?: ShaftSpeedUnit
): NormalizedQuantity<ShaftSpeedUnit> {
  return convertWithTable(parameter, raw, explicitUnit, 'RPM', 'RPM', SHAFT_SPEED_TO_RPM);
}
