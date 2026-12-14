export interface ShaftDesignSectionRow {
  label: string;
  diameter: string;
  length: string;
  bendingMoment: string;
}

export interface ShaftDesignFormState {
  operatingMode: 'power_speed' | 'torque';
  power: string;
  powerUnit: 'kW' | 'W';
  speed: string;
  torque: string;
  torqueUnit: 'Nm' | 'Nmm';
  loadingMode: 'moment' | 'force';
  bendingMoment: string;
  transverseForce: string;
  forceUnit: 'N' | 'kN';
  span: string;
  supportModel: 'simply_supported_central' | 'cantilever_end';
  axialForce: string;
  diameter: string;
  length: string;
  useSections: boolean;
  sections: ShaftDesignSectionRow[];
  materialMode: 'catalog' | 'manual';
  materialId: string;
  manualName: string;
  manualGrade: string;
  manualSy: string;
  manualSut: string;
  manualE: string;
  targetFoS: string;
  criterion: 'von_mises' | 'tresca';
}

function num(v: string): number | null {
  if (v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

export function buildShaftDesignInput(
  s: ShaftDesignFormState
): { input: Record<string, any> } | { error: string } {
  const operating: Record<string, any> = {};
  if (s.operatingMode === 'power_speed') {
    const p = num(s.power);
    const n = num(s.speed);
    if (p === null || Number.isNaN(p)) return { error: 'Enter a valid power value.' };
    if (n === null || Number.isNaN(n) || n <= 0) return { error: 'Enter a rotational speed greater than zero (RPM).' };
    operating.power = { value: p, unit: s.powerUnit };
    operating.speed = { value: n, unit: 'RPM' };
    const t = num(s.torque);
    if (t !== null && !Number.isNaN(t)) operating.torque = { value: t, unit: s.torqueUnit };
  } else {
    const t = num(s.torque);
    if (t === null || Number.isNaN(t) || t < 0) return { error: 'Enter a valid applied torque (0 or greater).' };
    operating.torque = { value: t, unit: s.torqueUnit };
    const n = num(s.speed);
    if (n !== null && !Number.isNaN(n)) operating.speed = { value: n, unit: 'RPM' };
  }

  const loading: Record<string, any> = {};
  if (s.loadingMode === 'moment') {
    const m = num(s.bendingMoment);
    if (m !== null && !Number.isNaN(m)) loading.bendingMoment = { value: m, unit: 'Nm' };
  } else {
    const f = num(s.transverseForce);
    const span = num(s.span);
    if (f === null || Number.isNaN(f)) return { error: 'Enter a valid transverse force.' };
    if (span === null || Number.isNaN(span) || span <= 0) return { error: 'Enter a span greater than zero (mm).' };
    loading.transverseForce = { value: f, unit: s.forceUnit };
    loading.span = { value: span, unit: 'mm' };
    loading.supportModel = s.supportModel;
  }
  const ax = num(s.axialForce);
  if (ax !== null && !Number.isNaN(ax) && ax !== 0) loading.axialForce = { value: ax, unit: 'N' };

  const geometry: Record<string, any> = {};
  if (s.useSections) {
    const rows: Record<string, any>[] = [];
    for (let i = 0; i < s.sections.length; i++) {
      const d = num(s.sections[i].diameter);
      if (d === null || Number.isNaN(d) || d <= 0) return { error: `Section ${i + 1}: enter a diameter greater than zero (mm).` };
      const row: Record<string, any> = { label: s.sections[i].label || `Section ${i + 1}`, diameter: { value: d, unit: 'mm' } };
      const l = num(s.sections[i].length);
      if (l !== null && !Number.isNaN(l)) row.length = { value: l, unit: 'mm' };
      const m = num(s.sections[i].bendingMoment);
      if (m !== null && !Number.isNaN(m)) row.bendingMoment = { value: m, unit: 'Nm' };
      rows.push(row);
    }
    geometry.sections = rows;
  } else {
    const d = num(s.diameter);
    if (d !== null && (Number.isNaN(d) || d <= 0)) return { error: 'Diameter must be greater than zero (mm), or leave it empty for sizing mode.' };
    if (d !== null) geometry.diameter = { value: d, unit: 'mm' };
    const l = num(s.length);
    if (l !== null && !Number.isNaN(l)) geometry.length = { value: l, unit: 'mm' };
  }

  const material: Record<string, any> = {};
  if (s.materialMode === 'catalog') {
    if (!s.materialId) return { error: 'Select a material from the catalog, or switch to manual properties.' };
    material.materialId = s.materialId;
  } else {
    const sy = num(s.manualSy);
    if (sy === null || Number.isNaN(sy) || sy <= 0) return { error: 'Manual material requires a yield strength greater than zero (MPa).' };
    const manual: Record<string, any> = {
      name: s.manualName.trim() || 'User-supplied material',
      yieldStrength: { value: sy, unit: 'MPa' },
    };
    if (s.manualGrade.trim()) manual.grade = s.manualGrade.trim();
    const sut = num(s.manualSut);
    if (sut !== null && !Number.isNaN(sut)) manual.ultimateTensileStrength = { value: sut, unit: 'MPa' };
    const e = num(s.manualE);
    if (e !== null && !Number.isNaN(e)) manual.elasticModulus = { value: e, unit: 'GPa' };
    material.manual = manual;
  }

  const fos = num(s.targetFoS);
  if (fos === null || Number.isNaN(fos) || fos < 1) return { error: 'Target factor of safety must be at least 1.0.' };

  return {
    input: {
      operating,
      loading,
      geometry,
      material,
      requirements: { targetSafetyFactor: fos, criterion: s.criterion },
    },
  };
}
