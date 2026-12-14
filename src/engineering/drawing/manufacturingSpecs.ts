import type { DesignParameters, Material } from '../../types';
import type { ManufacturingSpec } from './types';
import { computeShaftGeometryModel } from './drawingGeometry';
import { calculateShaftLimits } from '../tolerances/iso286Engine';
import type { ToleranceLimit } from '../tolerances/types';

/**
 * Resolves ISO 286 shaft limit deviations from the verified lookup engine.
 * Returns null outside the verified range — deviations are then reported as
 * unavailable (NaN) rather than substituted with constants.
 */
function shaftLimitsOrNull(nominalMm: number, shaftClass: string): ToleranceLimit | null {
  try {
    return calculateShaftLimits(nominalMm, shaftClass);
  } catch {
    return null;
  }
}

function formatSignedMm(deviationMm: number): string {
  const sign = deviationMm < 0 ? '-' : '+';
  return `${sign}${Math.abs(deviationMm).toFixed(3)}`;
}

export function generateManufacturingSpec(
  params: DesignParameters,
  material: Material
): ManufacturingSpec {
  const geom = computeShaftGeometryModel(params);
  // Missing density stays missing: weights are reported unavailable (NaN),
  // never computed from an assumed steel density.
  const densityKgM3 = material.density ?? NaN;

  // ISO 286 fit deviations from the verified lookup engine (never constants)
  const journalK5 = shaftLimitsOrNull(geom.journalDia, 'k5');
  const rightJournalK5 = shaftLimitsOrNull(geom.rightJournalDia, 'k5');
  const gearSeatM5 = shaftLimitsOrNull(geom.mainDia, 'm5');
  const journalK5Text = journalK5
    ? `k5 (${formatSignedMm(journalK5.upperDeviationMm)}/${formatSignedMm(journalK5.lowerDeviationMm)} mm)`
    : 'k5 (deviations per ISO 286 lookup unavailable for this size)';

  // Mass calculations
  // Rough stock: Bar stock Ø(D + 6mm) x (L + 10mm)
  const roughDiaM = (geom.mainDia + 6) / 1000;
  const roughLenM = (geom.totalLength + 10) / 1000;
  const roughVolM3 = Math.PI * Math.pow(roughDiaM / 2, 2) * roughLenM;
  const roughWeightKg = Math.round(roughVolM3 * densityKgM3 * 100) / 100;

  // Finished shaft volume: sum of actual section cylinders minus keyway slot
  const vSections = geom.sections.reduce(
    (sum, s) => sum + Math.PI * Math.pow(s.diameterMm / 2000, 2) * (s.lengthMm / 1000),
    0
  );
  const vKeyway = (geom.keywayWidth / 1000) * (geom.keywayDepth / 1000) * (geom.keywayLength / 1000);
  const finishVolM3 = Math.max(0.0001, vSections - vKeyway);
  const finishWeightKg = Math.round(finishVolM3 * densityKgM3 * 100) / 100;

  // Material condition & hardness heuristic
  let condition = material.condition || 'Quenched & Tempered (Q&T)';
  let hardness = '28 - 34 HRC (260 - 320 HB)';
  if (material.name.toLowerCase().includes('aluminum')) {
    condition = 'T6 Solution Treated & Artificially Aged';
    hardness = '95 - 105 HRB (120 - 140 HB)';
  } else if (material.name.toLowerCase().includes('stainless')) {
    condition = 'Annealed & Cold Finished';
    hardness = '20 - 25 HRC (215 - 240 HB)';
  } else if (material.name.toLowerCase().includes('1045') || material.name.toLowerCase().includes('carbon')) {
    condition = 'Normalized & Induction Hardened Seats';
    hardness = '22 - 26 HRC (Seats: 50 - 55 HRC)';
  }

  return {
    materialSpec: {
      name: material.name,
      standard: material.designation ? `UNS ${material.designation} / ISO 683-1` : 'ASTM A29 / ISO 683-1',
      condition,
      hardness,
      yieldStrengthMPa: material.yieldStrength ?? NaN,
      tensileStrengthMPa: material.tensileStrength ?? NaN,
    },
    overallDimensions: {
      diameterMm: geom.mainDia,
      lengthMm: geom.totalLength,
      roughWeightKg,
      finishWeightKg,
    },
    bearingSeats: geom.stepped
      ? [
          {
            journal: 'Left (Locating Support)' as const,
            nominalDiaMm: geom.journalDia,
            fitClass: 'ISO k5',
            upperDevUm: journalK5 ? journalK5.upperDeviationUm : Number.NaN,
            lowerDevUm: journalK5 ? journalK5.lowerDeviationUm : Number.NaN,
            surfaceFinishRa: 0.8,
            widthMm: geom.journalLength,
          },
          {
            journal: 'Right (Floating Support)' as const,
            nominalDiaMm: geom.rightJournalDia,
            fitClass: 'ISO k5',
            upperDevUm: rightJournalK5 ? rightJournalK5.upperDeviationUm : Number.NaN,
            lowerDevUm: rightJournalK5 ? rightJournalK5.lowerDeviationUm : Number.NaN,
            surfaceFinishRa: 0.8,
            widthMm: geom.rightJournalLength,
          },
        ]
      : [],
    gearSeat:
      geom.gearWidth > 0
        ? {
            nominalDiaMm: geom.mainDia,
            fitClass: 'ISO m5 (Light Press Fit)',
            upperDevUm: gearSeatM5 ? gearSeatM5.upperDeviationUm : Number.NaN,
            lowerDevUm: gearSeatM5 ? gearSeatM5.lowerDeviationUm : Number.NaN,
            surfaceFinishRa: 1.6,
            widthMm: geom.gearWidth,
          }
        : null,
    keyway:
      geom.keywayWidth > 0
        ? {
            standard: 'DIN 6885-1 (Parallel Key Form A)',
            form: 'Form A (Round Ends)',
            widthMm: geom.keywayWidth,
            fitClass: 'P9 (Tight Fit)',
            depthMm: geom.keywayDepth,
            lengthMm: geom.keywayLength,
            filletRadiusMm: 0.4,
          }
        : null,
    gdtRequirements: [
      {
        feature: 'Bearing Seat Journals',
        characteristic: 'Total Radial Runout',
        symbol: '⌾',
        toleranceMm: 0.012,
        datumRef: 'A-B',
        note: 'Continuous rotation check against primary datum axis',
      },
      {
        feature: 'Main Shaft Body',
        characteristic: 'Cylindricity',
        symbol: '⌭',
        toleranceMm: 0.008,
        datumRef: '-',
        note: 'Full length envelope compliance',
      },
      {
        feature: 'Gear Shoulder Face',
        characteristic: 'Perpendicularity',
        symbol: '⊥',
        toleranceMm: 0.015,
        datumRef: 'A-B',
        note: 'Mounting face perpendicular to shaft rotation axis',
      },
    ],
    processRouting: [
      {
        step: 10,
        operation: 'Raw Material Blank Cut',
        machine: 'Band Saw CNC',
        description: `Cut cylindrical bar stock Ø${(geom.mainDia + 6).toFixed(0)} mm x ${(geom.totalLength + 10).toFixed(0)} mm with +3mm machining allowance.`,
      },
      {
        step: 20,
        operation: 'Rough Turning & Facing',
        machine: 'CNC Turning Center',
        description: 'Face ends, center drill both sides, rough turn stepped journals leaving 0.5 mm grinding allowance.',
      },
      {
        step: 30,
        operation: 'Thermal Heat Treatment',
        machine: 'Quench & Temper Furnace',
        description: `Heat treat to specified hardness ${hardness}. Relieve internal stresses.`,
      },
      {
        step: 40,
        operation: 'Finish Turning & Grooving',
        machine: 'CNC Lathe (Twin Spindle)',
        description: `Finish turn shaft sections to drawing diameters (Ra 1.6 µm)${geom.chamferSize > 0 ? `, finish chamfers (${geom.chamferSize} x 45°)` : ''}${geom.filletRadius > 0 ? `, and machine transition fillets (R ${geom.filletRadius} mm)` : ''}.`,
      },
      {
        step: 50,
        operation: 'Keyway Slot Milling',
        machine: 'Vertical CNC Machining Center (4-Axis)',
        description: `Mill DIN 6885-1 Form A slot (width ${geom.keywayWidth.toFixed(1)} P9 mm, depth ${geom.keywayDepth.toFixed(1)} mm, length ${geom.keywayLength.toFixed(1)} mm).`,
      },
      {
        step: 60,
        operation: 'Precision Cylindrical Grinding',
        machine: 'CNC Cylindrical Grinder',
        description: `Grind left and right bearing journals to Ø${geom.journalDia.toFixed(2)} ${journalK5Text}, achieving mirror finish Ra 0.8 µm.`,
      },
    ],
    generalNotes: [
      '1. General tolerances according to ISO 2768-mK unless otherwise specified.',
      '2. Remove all sharp edges and burrs; break sharp corners 0.2 - 0.4 mm.',
      '3. 100% magnetic particle or dye penetrant inspection required on transition fillets.',
      '4. Mark drawing number and heat lot number on right shaft face with laser etching.',
      '5. Protective coating: apply rust preventative oil before packaging.',
    ],
  };
}
