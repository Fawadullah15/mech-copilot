/**
 * Pure UI helpers for the Copilot workspace: provenance labels, requirement
 * shaping, shaft result shaping, staleness detection and activity labels.
 * Kept free of React/fetch so they are unit-testable.
 */

export type ProvenanceKind = 'user' | 'project' | 'material_db' | 'calculated' | 'assumption' | 'missing' | 'unknown';

export function provenanceLabel(raw: unknown): { kind: ProvenanceKind; label: string } {
  const value = String(raw ?? '').toLowerCase();
  if (!value) return { kind: 'missing', label: 'Missing' };
  if (value.includes('user') || value.includes('provided') || value.includes('stated')) {
    return { kind: 'user', label: 'User' };
  }
  if (value.includes('project') || value.includes('retrieved') || value.includes('existing')) {
    return { kind: 'project', label: 'Project' };
  }
  if (
    value.includes('material') ||
    value.includes('database') ||
    value.includes('catalog') ||
    value.includes('verified')
  ) {
    return { kind: 'material_db', label: 'Material DB' };
  }
  if (value.includes('calculat') || value.includes('derived') || value.includes('computed')) {
    return { kind: 'calculated', label: 'Calculated' };
  }
  if (value.includes('assum') || value.includes('default') || value.includes('constant')) {
    return { kind: 'assumption', label: 'Assumption' };
  }
  if (value.includes('missing') || value.includes('unspecified') || value === 'none') {
    return { kind: 'missing', label: 'Missing' };
  }
  return { kind: 'unknown', label: String(raw) };
}

export interface RequirementFieldView {
  key: string;
  label: string;
  displayValue: string;
  provenance: { kind: ProvenanceKind; label: string };
  changed: boolean;
}

export interface RequirementsView {
  fields: RequirementFieldView[];
  missing: string[];
  questions: string[];
  conflicts: string[];
  staleAnalysisRunIds: string[];
}

const FIELD_LABELS: Record<string, string> = {
  powerKw: 'Power',
  power: 'Power',
  speed: 'Speed',
  transverseForce: 'Transverse force',
  axialForce: 'Axial force',
  units: 'Units',
  speedRpm: 'Speed',
  rpm: 'Speed',
  torqueNm: 'Torque',
  torque: 'Torque',
  bendingMomentNm: 'Bending moment',
  bendingMoment: 'Bending moment',
  transverseForceN: 'Transverse force',
  force: 'Transverse force',
  axialForceN: 'Axial force',
  diameterMm: 'Diameter',
  diameter: 'Diameter',
  lengthMm: 'Length',
  length: 'Length',
  materialId: 'Material',
  material: 'Material',
  requiredSafetyFactor: 'Target factor of safety',
  safetyFactor: 'Target factor of safety',
  targetSafetyFactor: 'Target factor of safety',
  criterion: 'Design criterion',
  spanMm: 'Bearing span',
};

function fieldLabel(key: string): string {
  return FIELD_LABELS[key] || key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}

function formatValue(value: unknown, unit?: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') {
    const obj = value as any;
    // Material requirement value: { materialId?, name?, yieldStrengthMPa?, verified?, familyNote? }
    if (obj.name || obj.materialId || obj.familyNote) {
      const base = obj.name || obj.materialId || obj.familyNote;
      const sy = obj.yieldStrengthMPa != null ? ` (Sy ${obj.yieldStrengthMPa} MPa)` : '';
      const verified = obj.verified === true ? ' · verified' : obj.verified === false ? ' · unverified' : '';
      return `${base}${sy}${verified}`;
    }
    const v = obj.value;
    const u = obj.unit;
    if (v !== undefined) return `${v}${u ? ` ${u}` : ''}`;
    return JSON.stringify(value);
  }
  return `${value}${unit ? ` ${unit}` : ''}`;
}

/**
 * Shapes the backend `requirements` payload (E1 contract) into a view model.
 * Falls back to the requirement draft's normalized fields when the payload
 * is absent, so the panel works against both response generations.
 */
export function shapeRequirements(requirements: any, activeDraft: any): RequirementsView | null {
  const changed = new Set<string>(
    Array.isArray(requirements?.changedFields) ? requirements.changedFields.map(String) : []
  );

  if (requirements && requirements.fields && typeof requirements.fields === 'object') {
    // E1 sends fields as a record: { power: {value, unit, provenance}, ... };
    // an array form is also accepted for forward compatibility.
    const entries: Array<[string, any]> = Array.isArray(requirements.fields)
      ? requirements.fields.map((f: any) => [String(f.key ?? f.name ?? ''), f])
      : Object.entries(requirements.fields);
    const fields: RequirementFieldView[] = entries.map(([key, f]) => ({
      key,
      label: String(f?.label ?? fieldLabel(key)),
      displayValue: formatValue(f?.value, f?.unit),
      provenance: provenanceLabel(f?.provenance ?? (f?.value == null ? 'missing' : 'user')),
      changed: changed.has(key),
    }));
    if (Array.isArray(requirements.sections)) {
      requirements.sections.forEach((s: any, i: number) => {
        fields.push({
          key: `section-${i + 1}`,
          label: `Section ${i + 1}`,
          displayValue: `Ø${s.diameterMm} × ${s.lengthMm} mm`,
          provenance: provenanceLabel(s.provenance ?? 'user'),
          changed: changed.has('diameter'),
        });
      });
    }
    return {
      fields,
      missing: (requirements.missing || []).map((m: any) => fieldLabel(String(m))),
      questions: (requirements.questions || []).map(String),
      conflicts: (requirements.conflicts || []).map((c: any) =>
        typeof c === 'string' ? c : String(c?.message ?? c?.detail ?? JSON.stringify(c))
      ),
      staleAnalysisRunIds: (requirements.staleAnalysisRunIds || []).map(String),
    };
  }

  if (activeDraft?.normalized) {
    const n = activeDraft.normalized;
    const fields: RequirementFieldView[] = [];
    const push = (key: string, value: unknown, unit: string, provenance: string) => {
      if (value === undefined || value === null) return;
      fields.push({
        key,
        label: fieldLabel(key),
        displayValue: formatValue(value, unit),
        provenance: provenanceLabel(provenance),
        changed: changed.has(key),
      });
    };
    if (n.torqueNmm !== undefined) push('torqueNm', (Number(n.torqueNmm) / 1000).toFixed(3), 'N·m', 'user');
    if (n.bendingMomentNmm !== undefined) push('bendingMomentNm', (Number(n.bendingMomentNmm) / 1000).toFixed(3), 'N·m', 'user');
    if (n.requiredSafetyFactor !== undefined) push('requiredSafetyFactor', n.requiredSafetyFactor, '', 'user');
    if (activeDraft.materialProvenance) {
      const mp = activeDraft.materialProvenance;
      fields.push({
        key: 'material',
        label: 'Material',
        displayValue: `${mp.name ?? '—'} (Sy ${mp.yieldStrengthMPa ?? '—'} MPa)`,
        provenance: provenanceLabel(mp.provenance ?? 'material_db'),
        changed: changed.has('material'),
      });
    }
    const missing = Array.isArray(activeDraft.missingInputs) ? activeDraft.missingInputs.map(String) : [];
    return { fields, missing, questions: [], conflicts: [], staleAnalysisRunIds: [] };
  }

  return null;
}

export interface ShaftResultView {
  status: string;
  statusKind: 'pass' | 'fail' | 'incomplete' | 'invalid' | 'other';
  criterion: string | null;
  torqueNm: number | null;
  bendingStressMPa: number | null;
  torsionalStressMPa: number | null;
  equivalentStressMPa: number | null;
  fosActual: number | null;
  fosRequired: number | null;
  requiredDiameterMm: number | null;
  selectedDiameterMm: number | null;
  standardizedDiameterMm: number | null;
  materialName: string | null;
  materialProvenance: { kind: ProvenanceKind; label: string } | null;
  limitations: string[];
  missingInputs: string[];
  runId: string | null;
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function statusKind(status: unknown): ShaftResultView['statusKind'] {
  const s = String(status ?? '').toUpperCase();
  if (s === 'PASS' || s === 'PASSED') return 'pass';
  if (s === 'FAIL' || s === 'FAILED') return 'fail';
  if (s === 'INCOMPLETE' || s === 'NEEDS_INPUT') return 'incomplete';
  if (s === 'INVALID' || s === 'ERROR' || s === 'UNSUPPORTED') return 'invalid';
  return 'other';
}

/**
 * Shapes either a shaft_design result (Phase 3 engine) or a shaft_static
 * result (legacy solver) into one display model. Returns null when the
 * payload carries neither shape.
 */
export function shapeShaftResult(calcResult: any, savedAnalysisRunId?: string | null): ShaftResultView | null {
  if (!calcResult || typeof calcResult !== 'object') return null;

  const isDesign = calcResult.diameters !== undefined || calcResult.factorOfSafety !== undefined;
  const status = String(calcResult.status ?? 'UNKNOWN');

  if (isDesign) {
    const op = calcResult.operatingPoint || {};
    return {
      status,
      statusKind: statusKind(status),
      criterion: calcResult.criterion === 'tresca' ? 'Tresca' : calcResult.criterion ? 'von Mises' : null,
      torqueNm: num(op.torqueNm ?? calcResult.torqueNm ?? (calcResult.normalizedInputs?.torqueNmm != null ? calcResult.normalizedInputs.torqueNmm / 1000 : null)),
      bendingStressMPa: num(calcResult.stresses?.bendingStressMPa ?? calcResult.bendingStressMPa),
      torsionalStressMPa: num(calcResult.stresses?.torsionalShearStressMPa ?? calcResult.torsionalStressMPa),
      equivalentStressMPa: num(calcResult.stresses?.equivalentStressMPa ?? calcResult.equivalentStressMPa),
      fosActual: num(calcResult.factorOfSafety?.actual),
      fosRequired: num(calcResult.factorOfSafety?.required),
      requiredDiameterMm: num(calcResult.diameters?.theoreticalMinimumMm),
      selectedDiameterMm: num(calcResult.diameters?.selectedMm),
      standardizedDiameterMm: num(calcResult.diameters?.standardizedMm),
      materialName: calcResult.material?.name ?? calcResult.material?.materialId ?? null,
      materialProvenance: calcResult.material ? provenanceLabel(calcResult.material.provenance) : null,
      limitations: (calcResult.limitations || []).map(String),
      missingInputs: (calcResult.missingInputs || []).map(String),
      runId: savedAnalysisRunId ?? calcResult.calculationId ?? null,
    };
  }

  if (calcResult.stresses || calcResult.theoreticalMinDiameterMm !== undefined) {
    return {
      status,
      statusKind: statusKind(status),
      criterion: 'von Mises',
      torqueNm: num(calcResult.torqueNm ?? calcResult.operatingPoint?.torqueNm),
      bendingStressMPa: num(calcResult.stresses?.bendingStressMPa),
      torsionalStressMPa: num(calcResult.stresses?.torsionalShearStressMPa ?? calcResult.stresses?.shearStressMPa),
      equivalentStressMPa: num(calcResult.stresses?.vonMisesStressMPa ?? calcResult.stresses?.equivalentStressMPa),
      fosActual: num(calcResult.safetyFactor?.actualSafetyFactor),
      fosRequired: num(calcResult.safetyFactor?.requiredSafetyFactor),
      requiredDiameterMm: num(calcResult.theoreticalMinDiameterMm),
      selectedDiameterMm: num(calcResult.selectedDiameterMm ?? calcResult.evaluatedDiameterMm),
      standardizedDiameterMm: null,
      materialName: calcResult.material?.name ?? null,
      materialProvenance: calcResult.material ? provenanceLabel(calcResult.material.provenance) : null,
      limitations: (calcResult.limitations || []).map(String),
      missingInputs: (calcResult.missingInputs || []).map(String),
      runId: savedAnalysisRunId ?? null,
    };
  }

  return null;
}

export function isStaleRun(runId: string | null | undefined, staleAnalysisRunIds: string[] | undefined): boolean {
  if (!runId || !Array.isArray(staleAnalysisRunIds)) return false;
  return staleAnalysisRunIds.includes(runId);
}

/** Human activity label while a turn is in flight, derived from workflow state. */
export function activityLabel(workflowState: string, loading: boolean): string {
  if (!loading) return '';
  const s = String(workflowState || '').toUpperCase();
  if (s.includes('CAD')) return 'Generating CAD geometry…';
  if (s.includes('CALC') || s.includes('ANALY') || s.includes('EXECUT')) return 'Running deterministic calculation…';
  if (s.includes('VALID')) return 'Validating engineering inputs…';
  if (s.includes('SAV')) return 'Saving project records…';
  if (s.includes('WAIT') || s.includes('INPUT')) return 'Waiting for missing inputs…';
  if (s.includes('RETRIEV') || s.includes('LOAD')) return 'Retrieving project information…';
  return 'Understanding requirements…';
}

export function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(digits);
}
