export type PercentageErrorStatus =
  | 'VALID'
  | 'ZERO_REFERENCE_EXACT_MATCH'
  | 'ZERO_REFERENCE_UNDEFINED'
  | 'NOT_APPLICABLE';

export type ComparisonEvalStatus =
  | 'PASS'
  | 'PASS_WITH_LIMITATIONS'
  | 'FAIL'
  | 'NEEDS_ENGINEER_REVIEW'
  | 'NOT_TESTED'
  | 'INSUFFICIENT_DATA';

export type CategoricalOutcome =
  | 'AGREEMENT'
  | 'DISAGREEMENT'
  | 'FALSE_POSITIVE'
  | 'FALSE_NEGATIVE'
  | 'NOT_APPLICABLE';

export interface NumericalComparisonOutcome {
  absoluteError: number | null;
  percentageError: number | null;
  percentageErrorStatus: PercentageErrorStatus;
  status: ComparisonEvalStatus;
}

export interface ErrorMetricSample {
  predictedValue: number | null;
  referenceValue: number | null;
  absoluteError: number | null;
  percentageError: number | null;
  percentageErrorStatus: PercentageErrorStatus;
  measurementUncertainty: number | null;
  status: ComparisonEvalStatus;
  categoricalOutcome?: CategoricalOutcome;
}

export interface AggregatedUnitErrorMetrics {
  domain: string;
  unit: string;
  sampleCount: number;
  validPercentageSamples: number;
  zeroRefUndefinedCount: number;
  mae: number | null;
  mape: number | null;
  maxAbsError: number | null;
  rmse: number | null;
  meanUncertainty: number | null;
  errorDistribution: {
    within1Pct: number;
    within5Pct: number;
    within10Pct: number;
    over10Pct: number;
    zeroRefExact: number;
    zeroRefUndefined: number;
  };
  categoricalSummary: {
    agreementCount: number;
    disagreementCount: number;
    falsePositiveCount: number;
    falseNegativeCount: number;
  };
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * Deterministic unit conversion factors to SI base/canonical units inside each physical dimension.
 * Prevents comparing incompatible units (e.g. mm vs MPa) cleanly.
 */
const UNIT_FAMILY_FACTORS: Record<string, { family: string; toCanonical: number }> = {
  // Length -> mm
  mm: { family: 'length', toCanonical: 1 },
  cm: { family: 'length', toCanonical: 10 },
  m: { family: 'length', toCanonical: 1000 },
  in: { family: 'length', toCanonical: 25.4 },
  um: { family: 'length', toCanonical: 0.001 },

  // Area -> mm2
  mm2: { family: 'area', toCanonical: 1 },
  'mm^2': { family: 'area', toCanonical: 1 },
  cm2: { family: 'area', toCanonical: 100 },
  'cm^2': { family: 'area', toCanonical: 100 },
  m2: { family: 'area', toCanonical: 1_000_000 },
  in2: { family: 'area', toCanonical: 645.16 },

  // Volume -> mm3
  mm3: { family: 'volume', toCanonical: 1 },
  'mm^3': { family: 'volume', toCanonical: 1 },
  cm3: { family: 'volume', toCanonical: 1000 },
  'cm^3': { family: 'volume', toCanonical: 1000 },
  m3: { family: 'volume', toCanonical: 1_000_000_000 },
  in3: { family: 'volume', toCanonical: 16387.064 },

  // Stress / Pressure -> MPa
  pa: { family: 'stress', toCanonical: 1e-6 },
  kpa: { family: 'stress', toCanonical: 1e-3 },
  mpa: { family: 'stress', toCanonical: 1 },
  gpa: { family: 'stress', toCanonical: 1000 },
  psi: { family: 'stress', toCanonical: 0.006894757 },
  ksi: { family: 'stress', toCanonical: 6.894757 },

  // Force -> N
  n: { family: 'force', toCanonical: 1 },
  kn: { family: 'force', toCanonical: 1000 },
  lbf: { family: 'force', toCanonical: 4.4482216 },

  // Torque -> Nm
  nm: { family: 'torque', toCanonical: 1 },
  'n·m': { family: 'torque', toCanonical: 1 },
  knm: { family: 'torque', toCanonical: 1000 },
  ft_lb: { family: 'torque', toCanonical: 1.3558179 },

  // Power -> kW
  w: { family: 'power', toCanonical: 0.001 },
  kw: { family: 'power', toCanonical: 1 },
  hp: { family: 'power', toCanonical: 0.74569987 },

  // Time -> min
  s: { family: 'time', toCanonical: 1 / 60 },
  sec: { family: 'time', toCanonical: 1 / 60 },
  min: { family: 'time', toCanonical: 1 },
  hr: { family: 'time', toCanonical: 60 },

  // Mass -> kg
  g: { family: 'mass', toCanonical: 0.001 },
  kg: { family: 'mass', toCanonical: 1 },
  lb: { family: 'mass', toCanonical: 0.45359237 },

  // Cutting speed -> m/min
  'm/min': { family: 'cutting_speed', toCanonical: 1 },
  sfm: { family: 'cutting_speed', toCanonical: 0.3048 },

  // Feed rate -> mm/min
  'mm/min': { family: 'feed_rate', toCanonical: 1 },
  ipm: { family: 'feed_rate', toCanonical: 25.4 },

  // Rotational speed -> rpm
  rpm: { family: 'rotational_speed', toCanonical: 1 },

  // MRR -> cm3/min
  'cm3/min': { family: 'mrr', toCanonical: 1 },
  'in3/min': { family: 'mrr', toCanonical: 16.387064 },
};

function normalizeUnitKey(unit: string): string {
  return unit.trim().toLowerCase().replace(/³|³/g, '3').replace(/²/g, '2').replace(/\s+/g, '');
}

/**
 * Converts a numeric value between compatible engineering units.
 * Throws if units belong to incompatible physical dimensions.
 */
export function convertUnitValue(value: number, fromUnit: string, toUnit: string): number {
  const fromNorm = normalizeUnitKey(fromUnit);
  const toNorm = normalizeUnitKey(toUnit);
  if (fromNorm === toNorm) return value;

  const fromMeta = UNIT_FAMILY_FACTORS[fromNorm];
  const toMeta = UNIT_FAMILY_FACTORS[toNorm];
  if (!fromMeta || !toMeta) {
    throw new Error(`Unsupported unit conversion from "${fromUnit}" to "${toUnit}"`);
  }
  if (fromMeta.family !== toMeta.family) {
    throw new Error(
      `Incompatible unit families: cannot convert "${fromUnit}" (${fromMeta.family}) to "${toUnit}" (${toMeta.family})`
    );
  }
  const canonical = value * fromMeta.toCanonical;
  return round6(canonical / toMeta.toCanonical);
}

/**
 * Evaluates a single numerical prediction against an independent reference value.
 * Implements exact Prompt 11 Section 13 formulas and zero-reference edge handling.
 */
export function evaluateNumericalError(input: {
  predictedValue: number | null | undefined;
  referenceValue: number | null | undefined;
  acceptanceTolerancePct?: number | null;
  acceptanceToleranceAbs?: number | null;
  measurementUncertainty?: number | null;
}): NumericalComparisonOutcome {
  const pred = input.predictedValue;
  const ref = input.referenceValue;

  if (pred === null || pred === undefined || !Number.isFinite(pred) || ref === null || ref === undefined || !Number.isFinite(ref)) {
    return {
      absoluteError: null,
      percentageError: null,
      percentageErrorStatus: 'NOT_APPLICABLE',
      status: 'INSUFFICIENT_DATA',
    };
  }

  const absErr = round6(Math.abs(pred - ref));
  let pctErr: number | null = null;
  let pctStatus: PercentageErrorStatus = 'VALID';

  if (ref === 0) {
    if (absErr === 0) {
      pctErr = 0;
      pctStatus = 'ZERO_REFERENCE_EXACT_MATCH';
    } else {
      // Percentage error is mathematically undefined when reference_value === 0 and predicted !== 0
      pctErr = null;
      pctStatus = 'ZERO_REFERENCE_UNDEFINED';
    }
  } else {
    pctErr = round4((absErr / Math.abs(ref)) * 100);
    pctStatus = 'VALID';
  }

  const uncertainty = input.measurementUncertainty && input.measurementUncertainty > 0 ? input.measurementUncertainty : 0;
  const tolAbs = input.acceptanceToleranceAbs ?? null;
  const tolPct = input.acceptanceTolerancePct ?? null;

  let status: ComparisonEvalStatus = 'NEEDS_ENGINEER_REVIEW';

  if (tolAbs !== null) {
    if (absErr <= tolAbs) {
      status = absErr <= tolAbs * 0.5 ? 'PASS' : 'PASS_WITH_LIMITATIONS';
    } else if (absErr <= tolAbs + uncertainty) {
      status = 'PASS_WITH_LIMITATIONS';
    } else if (absErr <= tolAbs * 2.0) {
      status = 'NEEDS_ENGINEER_REVIEW';
    } else {
      status = 'FAIL';
    }
  } else if (tolPct !== null) {
    if (pctStatus === 'ZERO_REFERENCE_EXACT_MATCH') {
      status = 'PASS';
    } else if (pctStatus === 'ZERO_REFERENCE_UNDEFINED') {
      status = 'NEEDS_ENGINEER_REVIEW';
    } else if (pctErr !== null) {
      if (pctErr <= tolPct * 0.5) {
        status = 'PASS';
      } else if (pctErr <= tolPct) {
        status = 'PASS_WITH_LIMITATIONS';
      } else if (pctErr <= tolPct * 2.0) {
        status = 'NEEDS_ENGINEER_REVIEW';
      } else {
        status = 'FAIL';
      }
    }
  } else {
    // Default pre-configured acceptance threshold (5% when reference non-zero)
    const defaultPct = 5.0;
    if (pctStatus === 'ZERO_REFERENCE_EXACT_MATCH') {
      status = 'PASS';
    } else if (pctStatus === 'ZERO_REFERENCE_UNDEFINED') {
      status = 'NEEDS_ENGINEER_REVIEW';
    } else if (pctErr !== null) {
      if (pctErr <= defaultPct * 0.5) status = 'PASS';
      else if (pctErr <= defaultPct) status = 'PASS_WITH_LIMITATIONS';
      else if (pctErr <= defaultPct * 2.0) status = 'NEEDS_ENGINEER_REVIEW';
      else status = 'FAIL';
    }
  }

  return {
    absoluteError: absErr,
    percentageError: pctErr,
    percentageErrorStatus: pctStatus,
    status,
  };
}

/**
 * Aggregates numerical error statistics strictly grouped by (domain, unit).
 * Unrelated measurement units are never mixed into a single accuracy metric.
 */
export function aggregateUnitErrorMetrics(
  domain: string,
  unit: string,
  samples: ErrorMetricSample[]
): AggregatedUnitErrorMetrics {
  const numericSamples = samples.filter((s) => s.absoluteError !== null && Number.isFinite(s.absoluteError));

  let sumAbs = 0;
  let sumSq = 0;
  let maxAbs = 0;
  let sumPct = 0;
  let pctCount = 0;
  let zeroRefUndefinedCount = 0;
  let sumUnc = 0;
  let uncCount = 0;

  const dist = {
    within1Pct: 0,
    within5Pct: 0,
    within10Pct: 0,
    over10Pct: 0,
    zeroRefExact: 0,
    zeroRefUndefined: 0,
  };

  for (const s of numericSamples) {
    const ae = s.absoluteError!;
    sumAbs += ae;
    sumSq += ae * ae;
    if (ae > maxAbs) maxAbs = ae;

    if (s.measurementUncertainty !== null && s.measurementUncertainty !== undefined) {
      sumUnc += s.measurementUncertainty;
      uncCount++;
    }

    if (s.percentageErrorStatus === 'ZERO_REFERENCE_UNDEFINED') {
      zeroRefUndefinedCount++;
      dist.zeroRefUndefined++;
    } else if (s.percentageErrorStatus === 'ZERO_REFERENCE_EXACT_MATCH') {
      dist.zeroRefExact++;
      sumPct += 0;
      pctCount++;
    } else if (s.percentageErrorStatus === 'VALID' && s.percentageError !== null) {
      sumPct += s.percentageError;
      pctCount++;
      if (s.percentageError <= 1.0) dist.within1Pct++;
      else if (s.percentageError <= 5.0) dist.within5Pct++;
      else if (s.percentageError <= 10.0) dist.within10Pct++;
      else dist.over10Pct++;
    }
  }

  const categoricalSummary = {
    agreementCount: samples.filter((s) => s.categoricalOutcome === 'AGREEMENT').length,
    disagreementCount: samples.filter((s) => s.categoricalOutcome === 'DISAGREEMENT').length,
    falsePositiveCount: samples.filter((s) => s.categoricalOutcome === 'FALSE_POSITIVE').length,
    falseNegativeCount: samples.filter((s) => s.categoricalOutcome === 'FALSE_NEGATIVE').length,
  };

  const n = numericSamples.length;
  return {
    domain,
    unit,
    sampleCount: n,
    validPercentageSamples: pctCount,
    zeroRefUndefinedCount,
    mae: n > 0 ? round6(sumAbs / n) : null,
    mape: pctCount > 0 ? round4(sumPct / pctCount) : null,
    maxAbsError: n > 0 ? round6(maxAbs) : null,
    rmse: n > 0 ? round6(Math.sqrt(sumSq / n)) : null,
    meanUncertainty: uncCount > 0 ? round6(sumUnc / uncCount) : null,
    errorDistribution: dist,
    categoricalSummary,
  };
}
