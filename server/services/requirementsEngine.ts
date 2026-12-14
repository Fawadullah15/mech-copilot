/**
 * Deterministic engineering requirements collection engine (Phase 5).
 *
 * Pure functions only — no LLM, no database, no I/O. The copilot
 * orchestrator runs extraction/merge/correction on every user message so
 * structured requirements, provenance, missing-input questions, conflicts
 * and stale-result invalidation are decided by code, never by the model.
 *
 * Honesty rules:
 * - A value is USER_PROVIDED only when the user's own text states it.
 * - Project parameters keep PROJECT provenance until the user states them.
 * - Catalog material properties are MATERIAL_DATABASE; choosing a catalog
 *   material does not make its properties user-provided.
 * - Assumptions are labelled ASSUMPTION and never promoted silently.
 * - Absent information stays UNSPECIFIED; nothing is invented.
 */

export type RequirementField =
  | 'power'
  | 'speed'
  | 'torque'
  | 'bendingMoment'
  | 'transverseForce'
  | 'axialForce'
  | 'diameter'
  | 'length'
  | 'material'
  | 'targetSafetyFactor'
  | 'criterion'
  | 'units';

export type FieldProvenance =
  | 'USER_PROVIDED'
  | 'PROJECT'
  | 'MATERIAL_DATABASE'
  | 'CALCULATED'
  | 'ASSUMPTION'
  | 'UNSPECIFIED';

export interface MaterialRequirementValue {
  materialId?: string;
  name?: string;
  yieldStrengthMPa?: number;
  /** Set by the orchestrator from the catalog; undefined = not checked. */
  verified?: boolean;
  /** e.g. "steel" mentioned without a grade — not a catalog pick. */
  familyNote?: string;
}

export interface RequirementFieldValue {
  value: number | string | MaterialRequirementValue;
  unit?: string;
  provenance: FieldProvenance;
  sourceText?: string;
}

export interface SectionRequirement {
  diameterMm: number;
  lengthMm: number;
  provenance: FieldProvenance;
  sourceText?: string;
}

export interface StructuredRequirements {
  fields: Partial<Record<RequirementField, RequirementFieldValue>>;
  sections?: SectionRequirement[];
  operation: 'size' | 'verify' | 'size_and_verify' | 'unknown';
  missing: RequirementField[];
  conflicts: string[];
  questions: string[];
  limitations: string[];
  /** Last analysis run saved from these requirements (stale tracking). */
  lastSavedAnalysisRunId?: string | null;
}

/** Catalog material aliases → catalog ids (src/data/materials.ts). */
const MATERIAL_ALIASES: Array<{ pattern: RegExp; materialId: string; name: string }> = [
  { pattern: /\baisi\s*4140\b|\b4140\b/i, materialId: 'aisi-4140', name: 'AISI 4140' },
  { pattern: /\baisi\s*4340\b|\b4340\b/i, materialId: 'aisi-4340', name: 'AISI 4340' },
  { pattern: /\baisi\s*1045\b|\b1045\b/i, materialId: 'aisi-1045', name: 'AISI 1045' },
  { pattern: /\b6061\b/i, materialId: 'al-6061-t6', name: 'Aluminum 6061-T6' },
  { pattern: /\b7075\b/i, materialId: 'al-7075-t6', name: 'Aluminum 7075-T6' },
  { pattern: /\bss\s*304\b|\bstainless\s*304\b|\b304\s*stainless\b/i, materialId: 'ss-304', name: 'Stainless Steel 304' },
  { pattern: /\bss\s*316\b|\bstainless\s*316\b|\b316\s*stainless\b/i, materialId: 'ss-316', name: 'Stainless Steel 316' },
  { pattern: /\bti-?6al-?4v\b|\btitanium\s*grade\s*5\b|\bgrade\s*5\s*titanium\b/i, materialId: 'ti-grade-5', name: 'Titanium Grade 5' },
  { pattern: /\binconel\s*718\b/i, materialId: 'inconel-718', name: 'Inconel 718' },
  { pattern: /\bc932\b|\bbronze\b/i, materialId: 'bronze-c932', name: 'Bronze C932' },
];

const NUM = '(\\d+(?:\\.\\d+)?)';

function num(raw: string): number {
  return Number(raw);
}

function field(
  value: number | string | MaterialRequirementValue,
  unit: string | undefined,
  sourceText: string
): RequirementFieldValue {
  return { value, unit, provenance: 'USER_PROVIDED', sourceText: sourceText.trim() };
}

export function emptyRequirements(): StructuredRequirements {
  return { fields: {}, operation: 'unknown', missing: [], conflicts: [], questions: [], limitations: [] };
}

/**
 * Extract structured shaft-design requirements from natural language.
 * Unit-aware; absent values are simply not present in `fields`.
 */
export function extractRequirements(text: string): StructuredRequirements {
  const t = String(text || '');
  const req = emptyRequirements();
  const f = req.fields;

  // --- Power (kW / W / hp) ---
  const powerMatch =
    t.match(new RegExp(`${NUM}\\s*kW\\b`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*(?:hp|horsepower)\\b`, 'i')) ||
    t.match(new RegExp(`power\\s*(?:of|=|:)?\\s*${NUM}\\s*W\\b`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*W\\b(?=\\s*(?:power|motor|shaft|input))`, 'i'));
  if (powerMatch) {
    const raw = num(powerMatch[1]);
    const isHp = /\bhp\b|horsepower/i.test(powerMatch[0]);
    const isWatt = !isHp && !/kw/i.test(powerMatch[0]);
    const kw = isHp ? raw * 0.745699872 : isWatt ? raw / 1000 : raw;
    f.power = field(kw, 'kW', powerMatch[0]);
  }

  // --- Speed (RPM / rad/s) ---
  const speedMatch =
    t.match(new RegExp(`${NUM}\\s*(?:rpm|rev/min|r/min)\\b`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*rad/s\\b`, 'i')) ||
    t.match(new RegExp(`speed\\s*(?:of|=|:)?\\s*${NUM}\\b`, 'i'));
  if (speedMatch) {
    const raw = num(speedMatch[1]);
    const rpm = /rad\/s/i.test(speedMatch[0]) ? (raw * 60) / (2 * Math.PI) : raw;
    f.speed = field(rpm, 'RPM', speedMatch[0]);
  }

  // --- Bending moment (before torque: "bending moment of 300 Nm") ---
  const bendingMatch =
    t.match(new RegExp(`bending\\s*moment\\s*(?:of|=|:)?\\s*${NUM}\\s*(Nmm|N\\s*·\\s*mm|N\\s*·?\\s*m|Nm)?`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*(N\\s*·?\\s*m|Nm)\\s*(?:bending\\s*moment|moment)`, 'i'));
  if (bendingMatch) {
    const raw = num(bendingMatch[1]);
    const unitRaw = (bendingMatch[2] || 'Nm').replace(/\s/g, '');
    const nm = /nmm|n·mm/i.test(unitRaw) ? raw / 1000 : raw;
    f.bendingMoment = field(nm, 'Nm', bendingMatch[0]);
  }

  // --- Torque (context-distinguished from bending moment) ---
  const torqueMatch =
    t.match(new RegExp(`torque\\s*(?:of|=|:)?\\s*${NUM}\\s*(Nmm|N\\s*·\\s*mm|N\\s*·?\\s*m|Nm)?`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*(N\\s*·?\\s*m|Nm)\\s*(?:torque|twisting)`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*Nmm\\b`, 'i'));
  if (torqueMatch && !(f.bendingMoment && torqueMatch[0] === f.bendingMoment.sourceText)) {
    const raw = num(torqueMatch[1]);
    const unitRaw = (torqueMatch[2] || 'Nm').replace(/\s/g, '');
    const nm = /nmm|n·mm/i.test(unitRaw) || /nmm/i.test(torqueMatch[0]) ? raw / 1000 : raw;
    f.torque = field(nm, 'Nm', torqueMatch[0]);
  }

  // --- Transverse / radial force ---
  const transverseMatch =
    t.match(new RegExp(`(?:transverse|radial|bending)\\s*(?:force|load)\\s*(?:of|=|:)?\\s*${NUM}\\s*(kN|N)?`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*(kN|N)\\s*(?:transverse|radial)\\s*(?:force|load)`, 'i'));
  if (transverseMatch) {
    const raw = num(transverseMatch[1]);
    const n = /kn/i.test(transverseMatch[2] || '') ? raw * 1000 : raw;
    f.transverseForce = field(n, 'N', transverseMatch[0]);
  }

  // --- Axial force ---
  const axialMatch =
    t.match(new RegExp(`axial\\s*(?:force|load)\\s*(?:of|=|:)?\\s*${NUM}\\s*(kN|N)?`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*(kN|N)\\s*axial\\s*(?:force|load)`, 'i'));
  if (axialMatch) {
    const raw = num(axialMatch[1]);
    const n = /kn/i.test(axialMatch[2] || '') ? raw * 1000 : raw;
    f.axialForce = field(n, 'N', axialMatch[0]);
  }

  // --- Sections: "sections 40x80, 50x240" (diameter x length, mm) ---
  const sectionsMatch = t.match(/sections?\s*[:\-]?\s*([\d\sx×,;]+)/i);
  if (sectionsMatch) {
    const pairs = [...sectionsMatch[1].matchAll(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/g)];
    if (pairs.length > 0) {
      req.sections = pairs.map((p) => ({
        diameterMm: num(p[1]),
        lengthMm: num(p[2]),
        provenance: 'USER_PROVIDED' as FieldProvenance,
        sourceText: p[0],
      }));
    }
  }

  // --- Diameter (Ø45, 45 mm diameter, d=45, diameter of 45 mm) ---
  const diameterMatch =
    t.match(new RegExp(`[Øø]\\s*${NUM}\\s*(?:mm)?`, 'i')) ||
    t.match(new RegExp(`diameter\\s*(?:of|=|:)?\\s*${NUM}\\s*(mm|m)?`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*mm\\s*(?:diameter|dia\\b)`, 'i')) ||
    t.match(new RegExp(`\\bd\\s*=\\s*${NUM}\\s*(mm)?`, 'i'));
  if (diameterMatch) {
    const raw = num(diameterMatch[1]);
    const mm = /\bm\b/i.test(diameterMatch[2] || '') && !/mm/i.test(diameterMatch[2] || '') ? raw * 1000 : raw;
    f.diameter = field(mm, 'mm', diameterMatch[0]);
  }

  // --- Length (320 mm long, length of 320 mm, L=320) ---
  const lengthMatch =
    t.match(new RegExp(`length\\s*(?:of|=|:)?\\s*${NUM}\\s*(mm|m)?`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*mm\\s*(?:long|length)`, 'i')) ||
    t.match(new RegExp(`\\bL\\s*=\\s*${NUM}\\s*(mm)?`, 'i'));
  if (lengthMatch) {
    const raw = num(lengthMatch[1]);
    const mm = /\bm\b/i.test(lengthMatch[2] || '') && !/mm/i.test(lengthMatch[2] || '') ? raw * 1000 : raw;
    f.length = field(mm, 'mm', lengthMatch[0]);
  }

  // --- Target factor of safety ---
  const fosMatch =
    t.match(new RegExp(`(?:factor\\s*of\\s*safety|safety\\s*factor|fos|fo\\.s\\.)\\s*(?:of|=|:)?\\s*${NUM}`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*(?:factor\\s*of\\s*safety|safety\\s*factor)`, 'i'));
  if (fosMatch) {
    f.targetSafetyFactor = field(num(fosMatch[1]), '', fosMatch[0]);
  }

  // --- Criterion ---
  if (/tresca/i.test(t)) {
    f.criterion = field('tresca', '', 'Tresca');
  } else if (/von\s*mises/i.test(t)) {
    f.criterion = field('von_mises', '', 'von Mises');
  }

  // --- Material: explicit yield strength, catalog grade, or family note ---
  const syMatch =
    t.match(new RegExp(`(?:yield\\s*strength|sy|σy)\\s*(?:of|=|:)?\\s*${NUM}\\s*MPa`, 'i')) ||
    t.match(new RegExp(`${NUM}\\s*MPa\\s*(?:yield|sy)`, 'i'));
  const alias = MATERIAL_ALIASES.find((a) => a.pattern.test(t));
  if (alias || syMatch) {
    const value: MaterialRequirementValue = {};
    if (alias) {
      value.materialId = alias.materialId;
      value.name = alias.name;
    }
    if (syMatch) value.yieldStrengthMPa = num(syMatch[1]);
    f.material = field(value, 'MPa', alias ? alias.name : syMatch![0]);
  } else if (/\bsteel\b/i.test(t)) {
    // "steel" alone is a family, not a catalog pick — never substitute a grade.
    f.material = {
      value: { familyNote: 'steel (grade unspecified)' },
      provenance: 'USER_PROVIDED',
      sourceText: 'steel',
    };
  } else if (/\balumin(?:um|ium)\b/i.test(t)) {
    f.material = {
      value: { familyNote: 'aluminum (grade unspecified)' },
      provenance: 'USER_PROVIDED',
      sourceText: 'aluminum',
    };
  }

  // --- Units preference ---
  if (/\bmetric\b|\bsi units\b/i.test(t)) f.units = field('SI', '', 'metric');
  else if (/\bimperial\b|\binches\b/i.test(t)) f.units = field('imperial', '', 'imperial');

  req.operation = detectOperation(t, req);
  finalizeRequirements(req);
  return req;
}

function detectOperation(text: string, req: StructuredRequirements): StructuredRequirements['operation'] {
  const hasDiameter = Boolean(req.fields.diameter) || Boolean(req.sections?.length);
  const sizingLanguage = /\b(design|size|sizing|calculate.*diameter|required diameter|select)\b/i.test(text);
  const verifyLanguage = /\b(verify|check|is it safe|will it|evaluate)\b/i.test(text);
  if (hasDiameter && sizingLanguage) return 'size_and_verify';
  if (hasDiameter || verifyLanguage) return 'verify';
  if (sizingLanguage || req.fields.power || req.fields.torque) return 'size';
  return 'unknown';
}

function hasField(req: StructuredRequirements, name: RequirementField): boolean {
  const v = req.fields[name];
  if (!v) return false;
  if (name === 'material') {
    const m = v.value as MaterialRequirementValue;
    return Boolean(m.materialId || (m.yieldStrengthMPa !== undefined && m.yieldStrengthMPa > 0));
  }
  return true;
}

function materialUsable(req: StructuredRequirements): boolean {
  const v = req.fields.material;
  if (!v) return false;
  const m = v.value as MaterialRequirementValue;
  if (m.yieldStrengthMPa !== undefined && m.yieldStrengthMPa > 0) return true;
  if (m.materialId) return m.verified !== false; // unverified catalog needs user-confirmed Sy
  return false;
}

export function detectMissing(req: StructuredRequirements): RequirementField[] {
  const missing: RequirementField[] = [];
  const op = req.operation === 'unknown' ? 'size' : req.operation;

  const hasOperatingPoint = Boolean(req.fields.torque) || (Boolean(req.fields.power) && Boolean(req.fields.speed));
  if (!hasOperatingPoint) {
    if (!req.fields.torque && !req.fields.power) missing.push('power');
    if (!req.fields.torque && !req.fields.speed) missing.push('speed');
    if (!req.fields.power && !req.fields.speed && !req.fields.torque) {
      // power+speed pair is the primary ask; torque is the alternative
      return dedupeMissing(missing, req);
    }
  }
  if (!materialUsable(req)) missing.push('material');
  if (!req.fields.targetSafetyFactor) missing.push('targetSafetyFactor');
  if ((op === 'verify' || op === 'size_and_verify') && !req.fields.diameter && !req.sections?.length) {
    missing.push('diameter');
  }
  return missing;
}

function dedupeMissing(missing: RequirementField[], req: StructuredRequirements): RequirementField[] {
  if (!materialUsable(req)) missing.push('material');
  if (!req.fields.targetSafetyFactor) missing.push('targetSafetyFactor');
  return missing;
}

export function detectConflicts(req: StructuredRequirements): string[] {
  const conflicts: string[] = [];
  const p = req.fields.power?.value;
  const n = req.fields.speed?.value;
  const tq = req.fields.torque?.value;
  if (typeof p === 'number' && typeof n === 'number' && typeof tq === 'number' && n > 0) {
    const expectedKw = (2 * Math.PI * n * tq) / 60 / 1000;
    const rel = Math.abs(expectedKw - p) / Math.max(expectedKw, p);
    if (rel > 0.01) {
      conflicts.push(
        `Power, speed and torque conflict: ${p} kW at ${n} RPM implies torque ${((p * 1000 * 60) / (2 * Math.PI * n)).toFixed(1)} Nm, ` +
          `but torque was given as ${tq} Nm (P = 2πNT/60 gives ${expectedKw.toFixed(2)} kW). Please confirm which values are correct.`
      );
    }
  }
  const fos = req.fields.targetSafetyFactor?.value;
  if (typeof fos === 'number' && fos < 1) {
    conflicts.push(`Target factor of safety ${fos} is below 1; a target below 1 accepts failure. Please confirm a target of at least 1.`);
  }
  return conflicts;
}

const FIELD_QUESTIONS: Partial<Record<RequirementField, string>> = {
  power: 'What power will the shaft transmit (kW or W)? Alternatively, you can give the torque directly.',
  speed: 'At what rotational speed will the shaft run (RPM)?',
  material:
    'Which material should I use — a catalog grade (for example AISI 4140) or its yield strength in MPa? Catalog properties marked unverified need your confirmed yield strength before a verified PASS can be claimed.',
  targetSafetyFactor: 'What target factor of safety should the design meet?',
  diameter: 'What shaft diameter should I verify (mm)?',
};

export function buildQuestions(req: StructuredRequirements): string[] {
  const questions: string[] = [];
  for (const m of req.missing) {
    const q = FIELD_QUESTIONS[m];
    if (q) questions.push(q);
  }
  const mat = req.fields.material?.value as MaterialRequirementValue | undefined;
  if (mat?.familyNote && req.missing.includes('material')) {
    questions.unshift(
      `You mentioned ${mat.familyNote.split(' (')[0]} but no grade. Which grade should I use, or what yield strength (MPa) should I apply?`
    );
  }
  if (!req.fields.bendingMoment && !req.fields.transverseForce && req.missing.length === 0) {
    questions.push('Is there an applied bending moment or transverse force? Without one, only torsional (and axial, if given) loading can be evaluated.');
  }
  return questions;
}

export function finalizeRequirements(req: StructuredRequirements): StructuredRequirements {
  req.missing = detectMissing(req);
  req.conflicts = detectConflicts(req);
  req.questions = buildQuestions(req);
  req.limitations = [];
  if (!req.fields.bendingMoment && !req.fields.transverseForce) {
    req.limitations.push('Bending is not evaluated: no bending moment or transverse force was provided (pure-torsion scope).');
  }
  if (!req.fields.length && !req.sections?.length) {
    req.limitations.push('Shaft length is not recorded; it is required for CAD generation and deflection checks, not for static stress sizing.');
  }
  req.limitations.push('Static strength only: fatigue, stress concentrations, deflection, buckling and critical speed are not evaluated by this workflow.');
  return req;
}

function valuesEqual(a: RequirementFieldValue | undefined, b: RequirementFieldValue | undefined): boolean {
  if (!a || !b) return false;
  if (typeof a.value === 'number' && typeof b.value === 'number') {
    const scale = Math.max(Math.abs(a.value), Math.abs(b.value), 1e-9);
    return Math.abs(a.value - b.value) / scale < 1e-9;
  }
  return JSON.stringify(a.value) === JSON.stringify(b.value);
}

/**
 * Merge freshly extracted requirements into existing state.
 * User-stated values override; provenance of untouched fields is preserved.
 */
export function mergeRequirements(
  existing: StructuredRequirements | null,
  extracted: StructuredRequirements
): { merged: StructuredRequirements; changedFields: RequirementField[] } {
  const merged: StructuredRequirements = existing
    ? { ...existing, fields: { ...existing.fields }, sections: existing.sections ? [...existing.sections] : undefined }
    : emptyRequirements();
  const changedFields: RequirementField[] = [];

  for (const [key, value] of Object.entries(extracted.fields) as Array<[RequirementField, RequirementFieldValue]>) {
    const prev = merged.fields[key];
    if (key === 'material') {
      const prevMat = (prev?.value || {}) as MaterialRequirementValue;
      const nextMat = value.value as MaterialRequirementValue;
      const combined: MaterialRequirementValue = {
        ...prevMat,
        ...nextMat,
        yieldStrengthMPa: nextMat.yieldStrengthMPa ?? prevMat.yieldStrengthMPa,
        verified: nextMat.verified ?? prevMat.verified,
      };
      const combinedField: RequirementFieldValue = { ...value, value: combined };
      if (!valuesEqual(prev, combinedField)) changedFields.push('material');
      merged.fields.material = combinedField;
      continue;
    }
    if (!valuesEqual(prev, value)) changedFields.push(key);
    merged.fields[key] = value;
  }

  if (extracted.sections?.length) {
    const prevJson = JSON.stringify(merged.sections || []);
    merged.sections = extracted.sections;
    if (JSON.stringify(merged.sections) !== prevJson && !changedFields.includes('diameter')) {
      changedFields.push('diameter');
    }
  }

  if (extracted.operation !== 'unknown') merged.operation = extracted.operation;
  else if (merged.operation === 'unknown') merged.operation = detectOperation('', merged);

  finalizeRequirements(merged);
  return { merged, changedFields };
}

const CORRECTION_FIELDS: Array<{
  field: RequirementField;
  pattern: RegExp;
  parse: (m: RegExpMatchArray) => RequirementFieldValue;
}> = [
  {
    field: 'speed',
    pattern: new RegExp(`(?:change|set|update|correct|make)\\s+(?:the\\s+)?(?:speed|rpm|rotational speed)\\s+(?:to|=)?\\s*${NUM}\\s*(rpm|rad/s)?`, 'i'),
    parse: (m) => field(/rad\/s/i.test(m[2] || '') ? (num(m[1]) * 60) / (2 * Math.PI) : num(m[1]), 'RPM', m[0]),
  },
  {
    field: 'power',
    pattern: new RegExp(`(?:change|set|update|correct|make)\\s+(?:the\\s+)?power\\s+(?:to|=)?\\s*${NUM}\\s*(kw|hp|w)?`, 'i'),
    parse: (m) => {
      const raw = num(m[1]);
      const unit = (m[2] || 'kw').toLowerCase();
      return field(unit === 'hp' ? raw * 0.745699872 : unit === 'w' ? raw / 1000 : raw, 'kW', m[0]);
    },
  },
  {
    field: 'torque',
    pattern: new RegExp(`(?:change|set|update|correct|make)\\s+(?:the\\s+)?torque\\s+(?:to|=)?\\s*${NUM}\\s*(nm|nmm|n·m)?`, 'i'),
    parse: (m) => field(/nmm/i.test(m[2] || '') ? num(m[1]) / 1000 : num(m[1]), 'Nm', m[0]),
  },
  {
    field: 'bendingMoment',
    pattern: new RegExp(`(?:change|set|update|correct|make)\\s+(?:the\\s+)?bending\\s*moment\\s+(?:to|=)?\\s*${NUM}\\s*(nm|nmm)?`, 'i'),
    parse: (m) => field(/nmm/i.test(m[2] || '') ? num(m[1]) / 1000 : num(m[1]), 'Nm', m[0]),
  },
  {
    field: 'axialForce',
    pattern: new RegExp(`(?:change|set|update|correct|make)\\s+(?:the\\s+)?axial\\s*(?:force|load)\\s+(?:to|=)?\\s*${NUM}\\s*(kn|n)?`, 'i'),
    parse: (m) => field(/kn/i.test(m[2] || '') ? num(m[1]) * 1000 : num(m[1]), 'N', m[0]),
  },
  {
    field: 'diameter',
    pattern: new RegExp(`(?:change|set|update|correct|make|increase|reduce)\\s+(?:the\\s+)?diameter\\s+(?:to|=)?\\s*[Øø]?\\s*${NUM}\\s*(mm)?`, 'i'),
    parse: (m) => field(num(m[1]), 'mm', m[0]),
  },
  {
    field: 'length',
    pattern: new RegExp(`(?:change|set|update|correct|make)\\s+(?:the\\s+)?length\\s+(?:to|=)?\\s*${NUM}\\s*(mm)?`, 'i'),
    parse: (m) => field(num(m[1]), 'mm', m[0]),
  },
  {
    field: 'targetSafetyFactor',
    pattern: new RegExp(`(?:change|set|update|correct|make)\\s+(?:the\\s+)?(?:factor\\s*of\\s*safety|safety\\s*factor|fos)\\s+(?:to|=)?\\s*${NUM}`, 'i'),
    parse: (m) => field(num(m[1]), '', m[0]),
  },
];

export interface CorrectionResult {
  updated: StructuredRequirements;
  changedField: RequirementField;
  oldValue: RequirementFieldValue | null;
  newValue: RequirementFieldValue;
}

/** Parse an explicit user correction ("Change the speed to 1500 RPM"). */
export function applyCorrection(text: string, existing: StructuredRequirements): CorrectionResult | null {
  const t = String(text || '');
  // Material correction: "use AISI 4340 instead" / "change material to ..."
  if (/\b(change|set|update|use|switch)\b[^.]*\b(material|steel|aisi|alumin|stainless|titanium|inconel|bronze)\b/i.test(t)) {
    const extracted = extractRequirements(t);
    if (extracted.fields.material && hasField(extracted, 'material')) {
      const { merged } = mergeRequirements(existing, extracted);
      return {
        updated: merged,
        changedField: 'material',
        oldValue: existing.fields.material || null,
        newValue: merged.fields.material!,
      };
    }
  }
  for (const spec of CORRECTION_FIELDS) {
    const m = t.match(spec.pattern);
    if (m) {
      const newValue = spec.parse(m);
      const oldValue = existing.fields[spec.field] || null;
      const updated: StructuredRequirements = {
        ...existing,
        fields: { ...existing.fields, [spec.field]: newValue },
      };
      finalizeRequirements(updated);
      return { updated, changedField: spec.field, oldValue, newValue };
    }
  }
  return null;
}

/** Fill unset fields from project parameters with PROJECT provenance. */
export function mergeProjectParameters(
  req: StructuredRequirements,
  params: Record<string, any> | null | undefined
): StructuredRequirements {
  if (!params) return req;
  const out: StructuredRequirements = { ...req, fields: { ...req.fields } };
  const put = (name: RequirementField, value: unknown, unit: string) => {
    const n = Number(value);
    if (!out.fields[name] && Number.isFinite(n) && n > 0) {
      out.fields[name] = { value: n, unit, provenance: 'PROJECT' };
    }
  };
  put('power', params.powerKw ?? params.power, 'kW');
  put('speed', params.rpm, 'RPM');
  put('torque', params.torque, 'Nm');
  put('diameter', params.diameter, 'mm');
  put('length', params.length, 'mm');
  put('targetSafetyFactor', params.safetyFactor, '');
  put('transverseForce', params.force, 'N');
  if (!out.fields.material && typeof params.materialId === 'string' && params.materialId) {
    out.fields.material = {
      value: { materialId: params.materialId },
      provenance: 'PROJECT',
    };
  }
  if (out.operation === 'unknown') out.operation = detectOperation('', out);
  return finalizeRequirements(out);
}

/** Compact deterministic summary for LLM context and UI display. */
export function summarizeRequirements(req: StructuredRequirements): string {
  const parts: string[] = [];
  const order: RequirementField[] = [
    'power', 'speed', 'torque', 'bendingMoment', 'transverseForce', 'axialForce',
    'diameter', 'length', 'material', 'targetSafetyFactor', 'criterion',
  ];
  for (const name of order) {
    const v = req.fields[name];
    if (!v) continue;
    if (name === 'material') {
      const m = v.value as MaterialRequirementValue;
      const desc = m.materialId
        ? `${m.name || m.materialId}${m.verified === false ? ' (catalog properties unverified)' : ''}${m.yieldStrengthMPa ? `, Sy=${m.yieldStrengthMPa} MPa (user-confirmed)` : ''}`
        : m.yieldStrengthMPa
          ? `Sy=${m.yieldStrengthMPa} MPa`
          : m.familyNote || 'unspecified';
      parts.push(`material=${desc} [${v.provenance}]`);
    } else {
      parts.push(`${name}=${v.value}${v.unit ? ` ${v.unit}` : ''} [${v.provenance}]`);
    }
  }
  if (req.sections?.length) {
    parts.push(`sections=${req.sections.map((s) => `Ø${s.diameterMm}x${s.lengthMm}`).join(', ')} [USER_PROVIDED]`);
  }
  parts.push(`operation=${req.operation}`);
  if (req.missing.length) parts.push(`missing=${req.missing.join(',')}`);
  if (req.conflicts.length) parts.push(`conflicts=${req.conflicts.join(' | ')}`);
  return parts.join('; ');
}
