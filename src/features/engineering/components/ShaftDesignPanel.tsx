import React, { useMemo, useState } from 'react';
import { basisLabel, tierLabel, yieldBadge, yieldSizeRangeWarning } from '../../materials/materialUiHelpers';
import { AlertTriangle, CheckCircle2, GitCompareArrows, History, Loader2, Play, XCircle } from 'lucide-react';
import type { AnalysisRunDTO, Material } from '../../../types';
import {
  compareShaftDesignRunsApi,
  runShaftDesignCalculationApi,
} from '../services/engineeringApi';
import { buildShaftDesignInput } from '../services/shaftDesignForm';

interface ShaftDesignPanelProps {
  projectId: string;
  allMaterials: Material[];
  designRuns: AnalysisRunDTO[];
  onSaved: (run: AnalysisRunDTO) => void;
}

interface SectionRow {
  label: string;
  diameter: string;
  length: string;
  bendingMoment: string;
}

const inputCls =
  'w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827] text-xs';
const labelCls = 'block font-semibold mb-1 text-xs';

function num(v: string): number | null {
  if (v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function fmt(v: unknown, digits = 3): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—';
}

export default function ShaftDesignPanel({ projectId, allMaterials, designRuns, onSaved }: ShaftDesignPanelProps) {
  const [operatingMode, setOperatingMode] = useState<'power_speed' | 'torque'>('power_speed');
  const [power, setPower] = useState('');
  const [powerUnit, setPowerUnit] = useState<'kW' | 'W'>('kW');
  const [speed, setSpeed] = useState('');
  const [torque, setTorque] = useState('');
  const [torqueUnit, setTorqueUnit] = useState<'Nm' | 'Nmm'>('Nm');

  const [loadingMode, setLoadingMode] = useState<'moment' | 'force'>('moment');
  const [bendingMoment, setBendingMoment] = useState('');
  const [transverseForce, setTransverseForce] = useState('');
  const [forceUnit, setForceUnit] = useState<'N' | 'kN'>('kN');
  const [span, setSpan] = useState('');
  const [supportModel, setSupportModel] = useState<'simply_supported_central' | 'cantilever_end'>('simply_supported_central');
  const [axialForce, setAxialForce] = useState('');

  const [diameter, setDiameter] = useState('');
  const [length, setLength] = useState('');
  const [useSections, setUseSections] = useState(false);
  const [sections, setSections] = useState<SectionRow[]>([{ label: 'Section 1', diameter: '', length: '', bendingMoment: '' }]);

  const [materialMode, setMaterialMode] = useState<'catalog' | 'manual'>('catalog');
  const [materialId, setMaterialId] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualGrade, setManualGrade] = useState('');
  const [manualSy, setManualSy] = useState('');
  const [manualSut, setManualSut] = useState('');
  const [manualE, setManualE] = useState('');

  const [targetFoS, setTargetFoS] = useState('2.0');
  const [criterion, setCriterion] = useState<'von_mises' | 'tresca'>('von_mises');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, any> | null>(null);
  const [savedRunId, setSavedRunId] = useState<string | null>(null);

  const [compareLeft, setCompareLeft] = useState('');
  const [compareRight, setCompareRight] = useState('');
  const [comparison, setComparison] = useState<Record<string, any> | null>(null);
  const [comparing, setComparing] = useState(false);

  const catalogMaterial = useMemo(() => allMaterials.find((m) => m.id === materialId) || null, [allMaterials, materialId]);

  const derivedTorqueNm = useMemo(() => {
    const p = num(power);
    const n = num(speed);
    if (p === null || n === null || Number.isNaN(p) || Number.isNaN(n) || n <= 0) return null;
    const pW = powerUnit === 'kW' ? p * 1000 : p;
    return (60 * pW) / (2 * Math.PI * n);
  }, [power, speed, powerUnit]);

  const buildInput = (): { input: Record<string, any> } | { error: string } =>
    buildShaftDesignInput({
      operatingMode, power, powerUnit, speed, torque, torqueUnit,
      loadingMode, bendingMoment, transverseForce, forceUnit, span, supportModel, axialForce,
      diameter, length, useSections, sections,
      materialMode, materialId, manualName, manualGrade, manualSy, manualSut, manualE,
      targetFoS, criterion,
    });

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    const built = buildInput();
    if ('error' in built) {
      setFormError(built.error);
      return;
    }
    setFormError(null);
    setSubmitting(true);
    try {
      const outcome = await runShaftDesignCalculationApi(projectId, built.input);
      setResult(outcome.result);
      setSavedRunId(outcome.run?.id ?? null);
      if (outcome.saved && outcome.run) onSaved(outcome.run);
    } catch (err: any) {
      setFormError(err?.message || 'Calculation failed. Check the inputs and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const loadRun = (run: AnalysisRunDTO) => {
    setResult(run.resultsSnapshot);
    setSavedRunId(run.id);
    const snap = run.inputsSnapshot || {};
    const op = snap.operating || {};
    if (op.power) {
      setOperatingMode('power_speed');
      setPower(String(op.power.value ?? ''));
      setPowerUnit(op.power.unit === 'W' ? 'W' : 'kW');
    } else if (op.torque) {
      setOperatingMode('torque');
    }
    if (op.torque) {
      setTorque(String(op.torque.value ?? ''));
      setTorqueUnit(op.torque.unit === 'Nmm' ? 'Nmm' : 'Nm');
    }
    if (op.speed) setSpeed(String(op.speed.value ?? ''));
    const load = snap.loading || {};
    if (load.transverseForce) {
      setLoadingMode('force');
      setTransverseForce(String(load.transverseForce.value ?? ''));
      setForceUnit(load.transverseForce.unit === 'N' ? 'N' : 'kN');
      if (load.span) setSpan(String(load.span.value ?? ''));
      if (load.supportModel) setSupportModel(load.supportModel);
    } else {
      setLoadingMode('moment');
      if (load.bendingMoment) setBendingMoment(String(load.bendingMoment.value ?? ''));
    }
    if (load.axialForce) setAxialForce(String(load.axialForce.value ?? ''));
    const geo = snap.geometry || {};
    if (Array.isArray(geo.sections) && geo.sections.length > 0) {
      setUseSections(true);
      setSections(
        geo.sections.map((s: any, i: number) => ({
          label: s.label || `Section ${i + 1}`,
          diameter: String(s.diameter?.value ?? ''),
          length: String(s.length?.value ?? ''),
          bendingMoment: String(s.bendingMoment?.value ?? ''),
        }))
      );
    } else {
      setUseSections(false);
      if (geo.diameter) setDiameter(String(geo.diameter.value ?? ''));
      if (geo.length) setLength(String(geo.length.value ?? ''));
    }
    const mat = snap.material || {};
    if (mat.manual) {
      setMaterialMode('manual');
      setManualName(mat.manual.name || '');
      setManualGrade(mat.manual.grade || '');
      setManualSy(String(mat.manual.yieldStrength?.value ?? ''));
      setManualSut(String(mat.manual.ultimateTensileStrength?.value ?? ''));
      setManualE(String(mat.manual.elasticModulus?.value ?? ''));
    } else if (mat.materialId) {
      setMaterialMode('catalog');
      setMaterialId(mat.materialId);
    }
    const req = snap.requirements || {};
    if (req.targetSafetyFactor) setTargetFoS(String(req.targetSafetyFactor));
    if (req.criterion) setCriterion(req.criterion);
  };

  const handleCompare = async () => {
    if (!compareLeft || !compareRight || compareLeft === compareRight) {
      setFormError('Select two different saved revisions to compare.');
      return;
    }
    setFormError(null);
    setComparing(true);
    try {
      const data = await compareShaftDesignRunsApi(projectId, compareLeft, compareRight);
      setComparison(data);
    } catch (err: any) {
      setFormError(err?.message || 'Comparison failed.');
    } finally {
      setComparing(false);
    }
  };

  const statusBadge = (status: string) => {
    const map: Record<string, string> = {
      PASS: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
      FAIL: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
      INCOMPLETE: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
      INVALID: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
    };
    return (
      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${map[status] || map.INCOMPLETE}`}>
        {status === 'PASS' ? <CheckCircle2 className="w-3.5 h-3.5" /> : status === 'FAIL' || status === 'INVALID' ? <XCircle className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
        {status}
      </span>
    );
  };

  return (
    <div data-testid="shaft-design-panel" className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-5 space-y-5">
      <div className="border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-3">
        <div className="text-[11px] font-mono uppercase tracking-wider text-[#2563EB] font-bold">
          Deterministic Calculation Engine // shaft-design/1.0.0
        </div>
        <h2 className="text-base font-bold text-[#0F172A] dark:text-white">Solid Circular Shaft Design &amp; Analysis</h2>
        <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1">
          Static strength verification with validated equations and units. Results are calculated by the deterministic
          engine, saved to this project, and never generated by the AI model.
        </p>
      </div>

      <form onSubmit={handleRun} className="space-y-5">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wide mb-2">Operating conditions</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className={labelCls}>Input mode</label>
              <select data-testid="sd-operating-mode" className={inputCls} value={operatingMode} onChange={(e) => setOperatingMode(e.target.value as any)}>
                <option value="power_speed">Power + speed</option>
                <option value="torque">Torque directly</option>
              </select>
            </div>
            {operatingMode === 'power_speed' && (
              <>
                <div>
                  <label className={labelCls}>Power *</label>
                  <div className="flex gap-1">
                    <input data-testid="sd-power" className={inputCls} inputMode="decimal" value={power} onChange={(e) => setPower(e.target.value)} placeholder="75" />
                    <select className={inputCls} value={powerUnit} onChange={(e) => setPowerUnit(e.target.value as any)}>
                      <option value="kW">kW</option>
                      <option value="W">W</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className={labelCls}>Speed (RPM) *</label>
                  <input data-testid="sd-speed" className={inputCls} inputMode="decimal" value={speed} onChange={(e) => setSpeed(e.target.value)} placeholder="1450" />
                </div>
                <div>
                  <label className={labelCls}>Torque check (optional)</label>
                  <div className="flex gap-1">
                    <input className={inputCls} inputMode="decimal" value={torque} onChange={(e) => setTorque(e.target.value)} placeholder="optional" />
                    <select className={inputCls} value={torqueUnit} onChange={(e) => setTorqueUnit(e.target.value as any)}>
                      <option value="Nm">Nm</option>
                      <option value="Nmm">Nmm</option>
                    </select>
                  </div>
                  {derivedTorqueNm !== null && (
                    <p className="text-[11px] text-[#64748B] mt-1">Derived torque: {derivedTorqueNm.toFixed(2)} Nm (T = 9550·P/N)</p>
                  )}
                </div>
              </>
            )}
            {operatingMode === 'torque' && (
              <>
                <div>
                  <label className={labelCls}>Applied torque *</label>
                  <div className="flex gap-1">
                    <input data-testid="sd-torque" className={inputCls} inputMode="decimal" value={torque} onChange={(e) => setTorque(e.target.value)} placeholder="500" />
                    <select className={inputCls} value={torqueUnit} onChange={(e) => setTorqueUnit(e.target.value as any)}>
                      <option value="Nm">Nm</option>
                      <option value="Nmm">Nmm</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className={labelCls}>Speed (RPM, optional)</label>
                  <input className={inputCls} inputMode="decimal" value={speed} onChange={(e) => setSpeed(e.target.value)} placeholder="1450" />
                </div>
              </>
            )}
          </div>
        </div>

        <div>
          <h3 className="text-xs font-bold uppercase tracking-wide mb-2">Mechanical loading</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className={labelCls}>Bending input</label>
              <select className={inputCls} value={loadingMode} onChange={(e) => setLoadingMode(e.target.value as any)}>
                <option value="moment">Bending moment</option>
                <option value="force">Transverse force + span</option>
              </select>
            </div>
            {loadingMode === 'moment' ? (
              <div>
                <label className={labelCls}>Bending moment (Nm)</label>
                <input data-testid="sd-moment" className={inputCls} inputMode="decimal" value={bendingMoment} onChange={(e) => setBendingMoment(e.target.value)} placeholder="960 (0 = pure torsion)" />
              </div>
            ) : (
              <>
                <div>
                  <label className={labelCls}>Transverse force *</label>
                  <div className="flex gap-1">
                    <input className={inputCls} inputMode="decimal" value={transverseForce} onChange={(e) => setTransverseForce(e.target.value)} placeholder="12" />
                    <select className={inputCls} value={forceUnit} onChange={(e) => setForceUnit(e.target.value as any)}>
                      <option value="kN">kN</option>
                      <option value="N">N</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className={labelCls}>Span (mm) *</label>
                  <input className={inputCls} inputMode="decimal" value={span} onChange={(e) => setSpan(e.target.value)} placeholder="320" />
                </div>
                <div>
                  <label className={labelCls}>Support model</label>
                  <select className={inputCls} value={supportModel} onChange={(e) => setSupportModel(e.target.value as any)}>
                    <option value="simply_supported_central">Simply supported, central load (M = F·L/4)</option>
                    <option value="cantilever_end">Cantilever, end load (M = F·L)</option>
                  </select>
                </div>
              </>
            )}
            <div>
              <label className={labelCls}>Axial force (N, optional)</label>
              <input className={inputCls} inputMode="decimal" value={axialForce} onChange={(e) => setAxialForce(e.target.value)} placeholder="0" />
            </div>
          </div>
        </div>

        <div>
          <h3 className="text-xs font-bold uppercase tracking-wide mb-2">Geometry</h3>
          <label className="flex items-center gap-2 text-xs font-medium mb-2">
            <input type="checkbox" checked={useSections} onChange={(e) => setUseSections(e.target.checked)} />
            Multiple shaft sections
          </label>
          {!useSections ? (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <label className={labelCls}>Diameter (mm)</label>
                <input data-testid="sd-diameter" className={inputCls} inputMode="decimal" value={diameter} onChange={(e) => setDiameter(e.target.value)} placeholder="45 (empty = sizing mode)" />
              </div>
              <div>
                <label className={labelCls}>Length (mm)</label>
                <input className={inputCls} inputMode="decimal" value={length} onChange={(e) => setLength(e.target.value)} placeholder="320" />
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {sections.map((s, i) => (
                <div key={i} className="grid grid-cols-2 md:grid-cols-5 gap-2">
                  <input className={inputCls} value={s.label} onChange={(e) => setSections(sections.map((r, j) => (j === i ? { ...r, label: e.target.value } : r)))} placeholder="Label" />
                  <input className={inputCls} inputMode="decimal" value={s.diameter} onChange={(e) => setSections(sections.map((r, j) => (j === i ? { ...r, diameter: e.target.value } : r)))} placeholder="Diameter mm *" />
                  <input className={inputCls} inputMode="decimal" value={s.length} onChange={(e) => setSections(sections.map((r, j) => (j === i ? { ...r, length: e.target.value } : r)))} placeholder="Length mm" />
                  <input className={inputCls} inputMode="decimal" value={s.bendingMoment} onChange={(e) => setSections(sections.map((r, j) => (j === i ? { ...r, bendingMoment: e.target.value } : r)))} placeholder="Moment Nm (optional)" />
                  <button type="button" className="text-xs text-red-600 font-semibold" onClick={() => setSections(sections.filter((_, j) => j !== i))} disabled={sections.length <= 1}>
                    Remove
                  </button>
                </div>
              ))}
              <button type="button" className="text-xs font-semibold text-[#2563EB]" onClick={() => setSections([...sections, { label: `Section ${sections.length + 1}`, diameter: '', length: '', bendingMoment: '' }])}>
                + Add section
              </button>
            </div>
          )}
        </div>

        <div>
          <h3 className="text-xs font-bold uppercase tracking-wide mb-2">Material</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className={labelCls}>Material source</label>
              <select className={inputCls} value={materialMode} onChange={(e) => setMaterialMode(e.target.value as any)}>
                <option value="catalog">Material database</option>
                <option value="manual">Manual (user-supplied)</option>
              </select>
            </div>
            {materialMode === 'catalog' ? (
              <div className="md:col-span-3">
                <label className={labelCls}>Material / grade *</label>
                <select data-testid="sd-material" className={inputCls} value={materialId} onChange={(e) => setMaterialId(e.target.value)}>
                  <option value="">Select material…</option>
                  {allMaterials.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}{m.designation ? ` (${m.designation})` : ''} — Sy {m.yieldStrength !== null && m.yieldStrength !== undefined ? `${m.yieldStrength} MPa` : 'unavailable'}
                      {yieldBadge(m).tone === 'pass' ? ' · PASS-eligible' : yieldBadge(m).tone === 'preliminary' ? ' · preliminary' : ''}
                    </option>
                  ))}
                </select>
                {catalogMaterial && (
                  <div className="mt-1 space-y-1">
                    <p className="text-[11px] text-[#64748B]">
                      Sy {catalogMaterial.yieldStrength !== null && catalogMaterial.yieldStrength !== undefined ? `${catalogMaterial.yieldStrength} MPa` : 'unavailable'} · Sut {catalogMaterial.tensileStrength !== null && catalogMaterial.tensileStrength !== undefined ? `${catalogMaterial.tensileStrength} MPa` : 'unavailable'} · E {catalogMaterial.elasticModulus !== null && catalogMaterial.elasticModulus !== undefined ? `${catalogMaterial.elasticModulus} GPa` : 'unavailable'}
                    </p>
                    <p data-testid="sd-material-provenance" className="text-[11px] text-[#64748B]">
                      <span
                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
                          yieldBadge(catalogMaterial).tone === 'pass'
                            ? 'bg-[#DCFCE7] text-[#15803D] dark:bg-[#052E16] dark:text-[#4ADE80]'
                            : yieldBadge(catalogMaterial).tone === 'preliminary'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                              : 'bg-[#F1F5F9] text-[#64748B] dark:bg-[#1B2942]'
                        }`}
                      >
                        {yieldBadge(catalogMaterial).label}
                      </span>{' '}
                      Yield basis: {basisLabel(catalogMaterial.completeness?.yieldBasis)} · {tierLabel(catalogMaterial.completeness?.yieldProvenanceTier)}
                      {catalogMaterial.condition ? ` · ${catalogMaterial.condition}` : ''}
                      {catalogMaterial.specification ? ` · ${catalogMaterial.specification}` : ''}
                      {yieldBadge(catalogMaterial).tone !== 'pass'
                        ? ' · A verified PASS requires a sourced specified-minimum yield applicable to the diameter.'
                        : ''}
                    </p>
                    {yieldSizeRangeWarning(catalogMaterial, Number(diameter) > 0 ? Number(diameter) : null) && (
                      <p data-testid="sd-material-size-warning" className="text-[11px] text-amber-700 dark:text-amber-300">
                        {yieldSizeRangeWarning(catalogMaterial, Number(diameter) > 0 ? Number(diameter) : null)}
                      </p>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <>
                <div>
                  <label className={labelCls}>Material name</label>
                  <input className={inputCls} value={manualName} onChange={(e) => setManualName(e.target.value)} placeholder="Alloy steel" />
                </div>
                <div>
                  <label className={labelCls}>Yield strength Sy (MPa) *</label>
                  <input data-testid="sd-manual-sy" className={inputCls} inputMode="decimal" value={manualSy} onChange={(e) => setManualSy(e.target.value)} placeholder="655" />
                </div>
                <div>
                  <label className={labelCls}>Ultimate strength Sut (MPa)</label>
                  <input className={inputCls} inputMode="decimal" value={manualSut} onChange={(e) => setManualSut(e.target.value)} placeholder="1020" />
                </div>
                <div>
                  <label className={labelCls}>Elastic modulus E (GPa)</label>
                  <input className={inputCls} inputMode="decimal" value={manualE} onChange={(e) => setManualE(e.target.value)} placeholder="205" />
                </div>
                <p className="text-[11px] text-amber-700 dark:text-amber-300 md:col-span-4">
                  Manual properties are recorded as user-supplied and are not independently verified.
                </p>
              </>
            )}
          </div>
        </div>

        <div>
          <h3 className="text-xs font-bold uppercase tracking-wide mb-2">Design requirements</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className={labelCls}>Target factor of safety *</label>
              <input data-testid="sd-fos" className={inputCls} inputMode="decimal" value={targetFoS} onChange={(e) => setTargetFoS(e.target.value)} />
            </div>
            <div>
              <label className={labelCls}>Design criterion</label>
              <select className={inputCls} value={criterion} onChange={(e) => setCriterion(e.target.value as any)}>
                <option value="von_mises">von Mises (distortion energy)</option>
                <option value="tresca">Tresca (max shear stress)</option>
              </select>
            </div>
          </div>
        </div>

        {formError && (
          <div className="flex items-start gap-2 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-[6px] p-3">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <button
          type="submit"
          data-testid="sd-run"
          disabled={submitting}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold disabled:opacity-50"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
          {result ? 'Recalculate & save analysis' : 'Run calculation & save analysis'}
        </button>
      </form>

      {result && (
        <div data-testid="sd-result" className="border-t border-[#E2E8F0] dark:border-[#1E2D45] pt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            {statusBadge(result.status)}
            <span className="text-xs text-[#64748B]">
              {savedRunId ? `Saved as analysis ${savedRunId} · ${result.calculationVersion}` : 'Not saved (incomplete or invalid input)'}
            </span>
            <span className="text-xs text-[#64748B]">Criterion: {result.criterion === 'tresca' ? 'Tresca' : 'von Mises'}</span>
          </div>

          {(result.missingInputs?.length > 0 || result.validationErrors?.length > 0) && (
            <div className="space-y-1 text-xs">
              {result.missingInputs?.map((m: any, i: number) => (
                <p key={`m-${i}`} className="text-amber-700 dark:text-amber-300">Missing — {m.parameter}: {m.message}</p>
              ))}
              {result.validationErrors?.map((m: any, i: number) => (
                <p key={`v-${i}`} className="text-red-700 dark:text-red-300">Invalid — {m.parameter}: {m.message}</p>
              ))}
            </div>
          )}

          {result.stresses && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
                <div className="text-[#64748B]">Torque</div>
                <div className="text-base font-bold">{fmt(result.operatingPoint?.torqueNm, 2)} Nm</div>
                <div className="text-[#64748B]">{fmt(result.operatingPoint?.powerKW, 3)} kW · {fmt(result.operatingPoint?.speedRpm, 0)} RPM</div>
              </div>
              <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
                <div className="text-[#64748B]">Bending stress σb</div>
                <div className="text-base font-bold">{fmt(result.stresses.bendingStressMPa)} MPa</div>
                <div className="text-[#64748B]">Axial σa {fmt(result.stresses.axialStressMPa)} MPa</div>
              </div>
              <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
                <div className="text-[#64748B]">Torsional stress τ</div>
                <div className="text-base font-bold">{fmt(result.stresses.torsionalShearStressMPa)} MPa</div>
                <div className="text-[#64748B]">Equivalent {fmt(result.stresses.equivalentStressMPa)} MPa</div>
              </div>
              <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
                <div className="text-[#64748B]">Factor of safety</div>
                <div className="text-base font-bold">{result.factorOfSafety?.actual === null ? 'Unbounded' : fmt(result.factorOfSafety?.actual)}</div>
                <div className="text-[#64748B]">Required ≥ {fmt(result.factorOfSafety?.required, 2)} · Sy {fmt(result.material?.yieldStrengthMPa, 0)} MPa</div>
              </div>
              <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
                <div className="text-[#64748B]">Required diameter</div>
                <div className="text-base font-bold">{fmt(result.diameters?.theoreticalMinimumMm)} mm</div>
                <div className="text-[#64748B]">Theoretical minimum</div>
              </div>
              <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
                <div className="text-[#64748B]">Selected diameter</div>
                <div className="text-base font-bold">{fmt(result.diameters?.selectedMm)} mm</div>
                <div className="text-[#64748B]">{result.diameters?.selectedVerified === null ? 'Sizing mode' : result.diameters?.selectedVerified ? 'Verified ✓' : 'Does not meet target'}</div>
              </div>
              <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
                <div className="text-[#64748B]">Standardized diameter</div>
                <div className="text-base font-bold">{fmt(result.diameters?.standardizedMm)} mm</div>
                <div className="text-[#64748B]">{result.diameters?.standardizedVerified ? 'Re-verified ✓' : '—'}</div>
              </div>
              <div className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] p-3">
                <div className="text-[#64748B]">Material</div>
                <div className="text-base font-bold">{result.material?.name || '—'}</div>
                <div className="text-[#64748B]">{result.material?.provenance} · {result.material?.source || 'no source recorded'}</div>
              </div>
            </div>
          )}

          {Array.isArray(result.sections) && result.sections.length > 1 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px]">
                <thead>
                  <tr className="bg-[#F8FAFC] dark:bg-[#111827] text-left">
                    <th className="p-2">Section</th><th className="p-2">d (mm)</th><th className="p-2">σb (MPa)</th><th className="p-2">τ (MPa)</th><th className="p-2">σeq (MPa)</th><th className="p-2">FoS</th><th className="p-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {result.sections.map((s: any) => (
                    <tr key={s.sectionId} className="border-t border-[#E2E8F0] dark:border-[#1E2D45]">
                      <td className="p-2 font-semibold">{s.label}{s.sectionId === result.governingSectionId ? ' (governing)' : ''}</td>
                      <td className="p-2">{fmt(s.diameterMm, 2)}</td>
                      <td className="p-2">{fmt(s.bendingStressMPa)}</td>
                      <td className="p-2">{fmt(s.torsionalShearStressMPa)}</td>
                      <td className="p-2">{fmt(s.equivalentStressMPa)}</td>
                      <td className="p-2">{s.actualSafetyFactor === null ? '∞' : fmt(s.actualSafetyFactor)}</td>
                      <td className="p-2">{statusBadge(s.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {Array.isArray(result.equations) && result.equations.length > 0 && (
            <details className="text-xs">
              <summary className="font-bold cursor-pointer">Calculation details — equations &amp; substituted values</summary>
              <div className="mt-2 space-y-2">
                {result.equations.map((eq: any, i: number) => (
                  <div key={i} className="border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[6px] p-2">
                    <div className="font-semibold">{eq.name}</div>
                    <div className="font-mono text-[11px]">{eq.symbolic}</div>
                    <div className="font-mono text-[11px] text-[#64748B]">{eq.substituted} = {eq.result}</div>
                  </div>
                ))}
              </div>
            </details>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px] leading-relaxed">
            <div>
              <div className="font-bold mb-1">Assumptions</div>
              <ul className="list-disc pl-4 space-y-1 text-[#475569] dark:text-[#94A3B8]">
                {(result.assumptions || []).map((a: string, i: number) => <li key={i}>{a}</li>)}
              </ul>
            </div>
            <div>
              <div className="font-bold mb-1">Engineering limitations</div>
              <ul className="list-disc pl-4 space-y-1 text-[#475569] dark:text-[#94A3B8]">
                {(result.limitations || []).map((a: string, i: number) => <li key={i}>{a}</li>)}
              </ul>
            </div>
            <div>
              <div className="font-bold mb-1">Warnings</div>
              <ul className="list-disc pl-4 space-y-1 text-amber-700 dark:text-amber-300">
                {(result.warnings || []).length === 0 ? <li>None</li> : result.warnings.map((a: string, i: number) => <li key={i}>{a}</li>)}
              </ul>
            </div>
          </div>
        </div>
      )}

      <div className="border-t border-[#E2E8F0] dark:border-[#1E2D45] pt-4 space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wide flex items-center gap-2">
          <History className="w-4 h-4" /> Saved shaft design analyses
        </h3>
        {designRuns.length === 0 ? (
          <p className="text-xs text-[#64748B]">No shaft design analyses saved for this project yet. Run a calculation to create the first revision.</p>
        ) : (
          <>
            <div className="space-y-1">
              {designRuns.map((run) => (
                <div key={run.id} className="flex flex-wrap items-center gap-2 text-xs border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[6px] px-2 py-1.5">
                  <span className="font-mono">{run.id}</span>
                  {statusBadge(run.resultsSnapshot?.status || run.status.toUpperCase())}
                  <span className="text-[#64748B]">{run.overallSummary || ''}</span>
                  <span className="text-[#64748B]">{run.completedAt ? new Date(run.completedAt).toLocaleString() : ''}</span>
                  <button type="button" className="ml-auto font-semibold text-[#2563EB]" onClick={() => loadRun(run)}>
                    Load
                  </button>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 items-end">
              <div>
                <label className={labelCls}>Compare left revision</label>
                <select className={inputCls} value={compareLeft} onChange={(e) => setCompareLeft(e.target.value)}>
                  <option value="">Select…</option>
                  {designRuns.map((r) => <option key={r.id} value={r.id}>{r.id} · {r.resultsSnapshot?.status || r.status}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Compare right revision</label>
                <select className={inputCls} value={compareRight} onChange={(e) => setCompareRight(e.target.value)}>
                  <option value="">Select…</option>
                  {designRuns.map((r) => <option key={r.id} value={r.id}>{r.id} · {r.resultsSnapshot?.status || r.status}</option>)}
                </select>
              </div>
              <button type="button" onClick={handleCompare} disabled={comparing} className="inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-[6px] border border-[#2563EB] text-[#2563EB] text-xs font-semibold disabled:opacity-50">
                {comparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitCompareArrows className="w-4 h-4" />}
                Compare revisions
              </button>
            </div>
            {comparison && (
              <div className="overflow-x-auto">
                <p className="text-xs font-semibold mb-1">{comparison.verdict}</p>
                <table className="w-full text-xs border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px]">
                  <thead>
                    <tr className="bg-[#F8FAFC] dark:bg-[#111827] text-left">
                      <th className="p-2">Field</th><th className="p-2">Left</th><th className="p-2">Right</th><th className="p-2">Delta</th><th className="p-2">Delta %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(comparison.rows || []).map((row: any) => (
                      <tr key={row.field} className="border-t border-[#E2E8F0] dark:border-[#1E2D45]">
                        <td className="p-2 font-semibold">{row.label} {row.unit ? `(${row.unit})` : ''}</td>
                        <td className="p-2">{typeof row.left === 'number' ? fmt(row.left) : row.left ?? '—'}</td>
                        <td className="p-2">{typeof row.right === 'number' ? fmt(row.right) : row.right ?? '—'}</td>
                        <td className="p-2">{row.delta === null ? '—' : fmt(row.delta)}</td>
                        <td className="p-2">{row.deltaPercent === null ? '—' : `${fmt(row.deltaPercent, 2)}%`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
