/**
 * ISO 6336-1:2019 Influence Factors (KA, Kv, KHbeta, KFbeta, KHalpha, KFalpha)
 *
 * Enforces strict engineering input integrity:
 *  - KA must be explicitly supplied (no silent default).
 *  - KHbeta must be explicitly supplied (no silent 1.0 default).
 *  - Kv is either explicitly supplied or calculated via ISO 6336-1 Method C
 *    when an explicit ISO 1328-1 accuracy grade (4..11) is provided.
 *  - KFbeta is either explicitly supplied or derived from KHbeta and tooth proportions
 *    (b/h) per ISO 6336-1:2019 Clause 7.
 *  - KHalpha / KFalpha are either explicitly supplied or evaluated from ISO 6336-1
 *    Method B simplified rules when isoAccuracyGrade is provided.
 */

import type {
  GearLoadFactorsInput,
  GearLoadFactorsResult,
  GearProvenanceTag,
  MissingOrInvalidGearField,
} from './gearRatingTypes';
import type { GearPairGeometry } from './types';

// ISO 6336-1:2019 Table 5 (Method C) K1 and K2 constants for ISO 1328-1 accuracy grades
const METHOD_C_K1_SPUR: Record<number, number> = {
  4: 4.5,
  5: 8.5,
  6: 19.0,
  7: 38.0,
  8: 75.0,
  9: 150.0,
  10: 300.0,
  11: 600.0,
};

const METHOD_C_K1_HELICAL: Record<number, number> = {
  4: 4.0,
  5: 7.5,
  6: 17.0,
  7: 34.0,
  8: 67.0,
  9: 135.0,
  10: 270.0,
  11: 540.0,
};

const METHOD_C_K2_SPUR = 0.0193;
const METHOD_C_K2_HELICAL = 0.0087;

export function evaluateIso6336LoadFactors(params: {
  input: GearLoadFactorsInput;
  geometry: GearPairGeometry;
  tangentialForceN: number;
  pitchLineVelocityMs: number;
  provenanceIn?: Record<string, GearProvenanceTag>;
}): {
  result?: GearLoadFactorsResult;
  missingInputs: MissingOrInvalidGearField[];
  invalidInputs: MissingOrInvalidGearField[];
  warnings: string[];
} {
  const { input, geometry, tangentialForceN, pitchLineVelocityMs, provenanceIn = {} } = params;
  const missingInputs: MissingOrInvalidGearField[] = [];
  const invalidInputs: MissingOrInvalidGearField[] = [];
  const warnings: string[] = [];
  const methodNotes: string[] = [];
  const provenance: Record<string, GearProvenanceTag> = {};

  // 1. Application Factor KA (mandatory explicit input)
  let KA = input.applicationFactorKA;
  if (KA === undefined || KA === null) {
    missingInputs.push({
      parameter: 'loadFactors.applicationFactorKA',
      expectedUnit: 'dimensionless (>= 1.0)',
      reason: 'ISO 6336-1 application factor KA must be explicitly specified based on driver/driven load characteristics.',
    });
  } else if (!Number.isFinite(KA) || KA < 1.0 || KA > 5.0) {
    invalidInputs.push({
      parameter: 'loadFactors.applicationFactorKA',
      expectedUnit: '1.0 .. 5.0',
      reason: `Application factor KA must be within [1.0, 5.0], received: ${KA}.`,
    });
  } else {
    provenance.KA = provenanceIn['loadFactors.applicationFactorKA'] || 'USER_PROVIDED';
  }

  // 2. Face Load Factor KHbeta (mandatory explicit input)
  let KHbeta = input.faceLoadFactorKHbeta;
  if (KHbeta === undefined || KHbeta === null) {
    missingInputs.push({
      parameter: 'loadFactors.faceLoadFactorKHbeta',
      expectedUnit: 'dimensionless (>= 1.0)',
      reason: 'ISO 6336-1 face load factor KHbeta must be explicitly specified (from bearing/shaft misalignment or Method C).',
    });
  } else if (!Number.isFinite(KHbeta) || KHbeta < 1.0 || KHbeta > 5.0) {
    invalidInputs.push({
      parameter: 'loadFactors.faceLoadFactorKHbeta',
      expectedUnit: '1.0 .. 5.0',
      reason: `Face load factor KHbeta must be within [1.0, 5.0], received: ${KHbeta}.`,
    });
  } else {
    provenance.KHbeta = provenanceIn['loadFactors.faceLoadFactorKHbeta'] || 'USER_PROVIDED';
  }

  // Validate ISO accuracy grade if supplied
  const Q = input.isoAccuracyGrade;
  if (Q !== undefined && Q !== null) {
    if (!Number.isInteger(Q) || Q < 4 || Q > 11) {
      invalidInputs.push({
        parameter: 'loadFactors.isoAccuracyGrade',
        expectedUnit: 'integer 4..11 (ISO 1328-1)',
        reason: `ISO accuracy grade must be an integer between 4 and 11, received: ${Q}.`,
      });
    }
  }

  // 3. Dynamic Factor Kv
  let Kv = input.dynamicFactorKv;
  if (Kv !== undefined && Kv !== null) {
    if (!Number.isFinite(Kv) || Kv < 1.0 || Kv > 3.5) {
      invalidInputs.push({
        parameter: 'loadFactors.dynamicFactorKv',
        expectedUnit: '1.0 .. 3.5',
        reason: `Dynamic factor Kv must be within [1.0, 3.5], received: ${Kv}.`,
      });
    } else {
      provenance.Kv = provenanceIn['loadFactors.dynamicFactorKv'] || 'USER_PROVIDED';
      methodNotes.push(`Kv = ${Kv.toFixed(4)} supplied explicitly.`);
    }
  } else if (Q !== undefined && Number.isInteger(Q) && Q >= 4 && Q <= 11 && KA !== undefined && Number.isFinite(KA) && KA >= 1.0) {
    const isHelical = geometry.pinion.helixAngleDeg > 0;
    const K1 = isHelical ? METHOD_C_K1_HELICAL[Q] : METHOD_C_K1_SPUR[Q];
    const K2 = isHelical ? METHOD_C_K2_HELICAL : METHOD_C_K2_SPUR;
    const bw = geometry.commonFaceWidthMm;
    const specificLoad = (KA * tangentialForceN) / Math.max(1e-6, bw); // N/mm
    // Clamp minimum specific load at 100 N/mm per ISO 6336-1 Method C
    const effectiveSpecificLoad = Math.max(100, specificLoad);
    if (specificLoad < 100) {
      warnings.push(
        `Specific tangential load (KA*Ft/b = ${specificLoad.toFixed(1)} N/mm) is below 100 N/mm; ISO 6336-1 Method C clamps denominator to 100 N/mm.`
      );
    }
    const z1 = geometry.pinion.teeth;
    const u = geometry.gearRatio;
    const vFactor = (pitchLineVelocityMs * z1) / 100;
    const uTerm = Math.sqrt((u * u) / (1 + u * u));
    Kv = 1 + (K1 / effectiveSpecificLoad + K2) * vFactor * uTerm;
    if (pitchLineVelocityMs > 30) {
      warnings.push(
        `Pitch line velocity (${pitchLineVelocityMs.toFixed(2)} m/s) exceeds 30 m/s; ISO 6336-1 Method C is simplified and Method B resonance check is recommended.`
      );
    }
    provenance.Kv = 'CALCULATED';
    methodNotes.push(`Kv = ${Kv.toFixed(4)} calculated via ISO 6336-1 Method C (ISO 1328-1 Grade ${Q}).`);
  } else if (input.dynamicFactorKv === undefined && Q === undefined) {
    missingInputs.push({
      parameter: 'loadFactors.dynamicFactorKv (or loadFactors.isoAccuracyGrade)',
      expectedUnit: 'Kv >= 1.0 or ISO 1328-1 grade 4..11',
      reason: 'Either explicit dynamic factor Kv or ISO 1328-1 accuracy grade (4..11) is required to determine Kv per ISO 6336-1.',
    });
  }

  // 4. Face Load Factor for Bending KFbeta
  let KFbeta = input.faceLoadFactorKFbeta;
  if (KFbeta !== undefined && KFbeta !== null) {
    if (!Number.isFinite(KFbeta) || KFbeta < 1.0 || KFbeta > 5.0) {
      invalidInputs.push({
        parameter: 'loadFactors.faceLoadFactorKFbeta',
        expectedUnit: '1.0 .. 5.0',
        reason: `Face load factor KFbeta must be within [1.0, 5.0], received: ${KFbeta}.`,
      });
    } else {
      provenance.KFbeta = provenanceIn['loadFactors.faceLoadFactorKFbeta'] || 'USER_PROVIDED';
      methodNotes.push(`KFbeta = ${KFbeta.toFixed(4)} supplied explicitly.`);
    }
  } else if (KHbeta !== undefined && Number.isFinite(KHbeta) && KHbeta >= 1.0) {
    // ISO 6336-1:2019 Clause 7.3: KFbeta = KHbeta^NF, NF = (b/h)^2 / (1 + b/h + (b/h)^2)
    const b = geometry.commonFaceWidthMm;
    const h = Math.min(geometry.pinion.toothDepthMm, geometry.wheel.toothDepthMm);
    const bh = Math.max(0.1, b / Math.max(1e-6, h));
    const NF = (bh * bh) / (1 + bh + bh * bh);
    KFbeta = Math.pow(KHbeta, NF);
    provenance.KFbeta = 'CALCULATED';
    methodNotes.push(`KFbeta = ${KFbeta.toFixed(4)} derived from KHbeta^NF (NF=${NF.toFixed(4)}, b/h=${bh.toFixed(2)}) per ISO 6336-1.`);
  }

  // 5. Transverse Load Factors KHalpha and KFalpha
  let KHalpha = input.transverseLoadFactorKHalpha;
  let KFalpha = input.transverseLoadFactorKFalpha;

  if (KHalpha !== undefined && KHalpha !== null) {
    if (!Number.isFinite(KHalpha) || KHalpha < 1.0 || KHalpha > 3.0) {
      invalidInputs.push({
        parameter: 'loadFactors.transverseLoadFactorKHalpha',
        expectedUnit: '1.0 .. 3.0',
        reason: `Transverse load factor KHalpha must be within [1.0, 3.0], received: ${KHalpha}.`,
      });
    } else {
      provenance.KHalpha = provenanceIn['loadFactors.transverseLoadFactorKHalpha'] || 'USER_PROVIDED';
    }
  } else if (Q !== undefined && Number.isInteger(Q) && Q >= 4 && Q <= 11) {
    // ISO 6336-1 Clause 8: For total contact ratio <= 2.0 and high precision (Q <= 7), Kalpha = 1.0;
    // otherwise approximate from contact ratio & accuracy grade (conservative bounded estimate)
    const epsGamma = geometry.totalContactRatio;
    if (Q <= 7 && epsGamma <= 2.0) {
      KHalpha = 1.0;
      methodNotes.push(`KHalpha = 1.0000 per ISO 6336-1 (ISO grade ${Q} <= 7, eps_gamma=${epsGamma.toFixed(3)} <= 2.0).`);
    } else {
      const baseAlpha = Q <= 7 ? 1.05 : Math.min(1.4, 1.0 + 0.04 * (Q - 7));
      KHalpha = Number(baseAlpha.toFixed(4));
      methodNotes.push(`KHalpha = ${KHalpha.toFixed(4)} evaluated from ISO 6336-1 simplified transverse distribution (Grade ${Q}, eps_gamma=${epsGamma.toFixed(3)}).`);
    }
    provenance.KHalpha = 'CALCULATED';
  } else {
    missingInputs.push({
      parameter: 'loadFactors.transverseLoadFactorKHalpha (or loadFactors.isoAccuracyGrade)',
      expectedUnit: 'KHalpha >= 1.0 or ISO 1328-1 grade 4..11',
      reason: 'Either explicit KHalpha or ISO accuracy grade is required per ISO 6336-1.',
    });
  }

  if (KFalpha !== undefined && KFalpha !== null) {
    if (!Number.isFinite(KFalpha) || KFalpha < 1.0 || KFalpha > 3.0) {
      invalidInputs.push({
        parameter: 'loadFactors.transverseLoadFactorKFalpha',
        expectedUnit: '1.0 .. 3.0',
        reason: `Transverse load factor KFalpha must be within [1.0, 3.0], received: ${KFalpha}.`,
      });
    } else {
      provenance.KFalpha = provenanceIn['loadFactors.transverseLoadFactorKFalpha'] || 'USER_PROVIDED';
    }
  } else if (KHalpha !== undefined && Number.isFinite(KHalpha)) {
    KFalpha = KHalpha;
    provenance.KFalpha = provenance.KHalpha || 'CALCULATED';
    methodNotes.push(`KFalpha = ${KFalpha.toFixed(4)} set equal to KHalpha per ISO 6336-1.`);
  }

  if (missingInputs.length > 0 || invalidInputs.length > 0) {
    return { missingInputs, invalidInputs, warnings };
  }

  const finalKA = KA!;
  const finalKv = Kv!;
  const finalKHbeta = KHbeta!;
  const finalKFbeta = KFbeta!;
  const finalKHalpha = KHalpha!;
  const finalKFalpha = KFalpha!;

  return {
    result: {
      KA: Number(finalKA.toFixed(4)),
      Kv: Number(finalKv.toFixed(4)),
      KHbeta: Number(finalKHbeta.toFixed(4)),
      KFbeta: Number(finalKFbeta.toFixed(4)),
      KHalpha: Number(finalKHalpha.toFixed(4)),
      KFalpha: Number(finalKFalpha.toFixed(4)),
      overallLoadFactorK: Number((finalKA * finalKv * finalKHbeta * finalKHalpha).toFixed(4)),
      methodNotes,
      provenance,
    },
    missingInputs,
    invalidInputs,
    warnings,
  };
}
