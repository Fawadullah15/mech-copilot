import React, { useState, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { runProjectAnalysisApi } from '../services/projectApi';
import type { AnalysisRunDTO } from '../types';
import {
  Play,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ShieldAlert,
  History,
  FileText,
} from 'lucide-react';

export default function ShaftStaticCalculatorPanel() {
  const {
    activeProject,
    allMaterials,
    persistedAnalyses,
    reloadActiveProjectFromServer,
    setActivePage,
  } = useApp();

  // Explicit user inputs — never silently defaulted
  const [mode, setMode] = useState<'size' | 'verify' | 'size_and_verify'>('size_and_verify');
  const [torqueVal, setTorqueVal] = useState<string>('');
  const [torqueUnit, setTorqueUnit] = useState<'N·m' | 'N·mm' | 'lb-ft'>('N·m');
  const [momentVal, setMomentVal] = useState<string>('');
  const [momentUnit, setMomentUnit] = useState<'N·m' | 'N·mm' | 'lb-ft'>('N·m');
  const [diameterVal, setDiameterVal] = useState<string>('');
  const [diameterUnit, setDiameterUnit] = useState<'mm' | 'm' | 'inch'>('mm');
  const [speedVal, setSpeedVal] = useState<string>('');
  const [speedUnit, setSpeedUnit] = useState<'RPM' | 'rad/s'>('RPM');
  const [safetyFactorVal, setSafetyFactorVal] = useState<string>('');

  const [materialSource, setMaterialSource] = useState<'catalog' | 'manual'>('catalog');
  const [selectedMaterialId, setSelectedMaterialId] = useState<string>('');
  const [manualYieldMPa, setManualYieldMPa] = useState<string>('');
  const [manualMaterialName, setManualMaterialName] = useState<string>('');

  const [submitting, setSubmitting] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [inspectedRunId, setInspectedRunId] = useState<string | null>(null);

  const shaftRuns = useMemo(
    () => persistedAnalyses.filter((r) => r.analysisType === 'shaft_static_design'),
    [persistedAnalyses]
  );

  const activeRun: AnalysisRunDTO | null = useMemo(() => {
    if (shaftRuns.length === 0) return null;
    if (inspectedRunId) {
      const found = shaftRuns.find((r) => r.id === inspectedRunId);
      if (found) return found;
    }
    return shaftRuns[0];
  }, [shaftRuns, inspectedRunId]);

  const selectedCatalogMaterial = useMemo(
    () => allMaterials.find((m) => m.id === selectedMaterialId) || null,
    [allMaterials, selectedMaterialId]
  );

  const handleRunServerAnalysis = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject) {
      setApiError('Select or create a project before executing a persisted shaft calculation.');
      return;
    }
    setSubmitting(true);
    setApiError(null);

    try {
      const parameters: Record<string, any> = {
        mode,
        loadingCondition: 'static',
        geometryType: 'solid_circular',
      };

      if (torqueVal.trim() !== '') {
        parameters.torque = { value: Number(torqueVal), unit: torqueUnit };
      }
      if (momentVal.trim() !== '') {
        parameters.bendingMoment = { value: Number(momentVal), unit: momentUnit };
      }
      if ((mode === 'verify' || mode === 'size_and_verify') && diameterVal.trim() !== '') {
        parameters.diameter = { value: Number(diameterVal), unit: diameterUnit };
      }
      if (speedVal.trim() !== '') {
        parameters.rotationalSpeed = { value: Number(speedVal), unit: speedUnit };
      }
      if (safetyFactorVal.trim() !== '') {
        parameters.requiredSafetyFactor = Number(safetyFactorVal);
      }

      if (materialSource === 'catalog') {
        if (selectedMaterialId.trim() !== '') {
          parameters.materialId = selectedMaterialId.trim();
        }
      } else if (manualYieldMPa.trim() !== '') {
        parameters.material = {
          name: manualMaterialName.trim() || 'User-Supplied Material',
          yieldStrength: { value: Number(manualYieldMPa), unit: 'MPa' },
          dataQualityStatus: 'unverified',
        };
      }

      const createdRun = await runProjectAnalysisApi(activeProject.id, {
        analysisType: 'shaft_static_design',
        parameters,
      });
      await reloadActiveProjectFromServer();
      setInspectedRunId(createdRun.id);
    } catch (err: any) {
      setApiError(err?.message || 'Backend calculation validation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const snap = activeRun?.resultsSnapshot || {};
  const matSnap = activeRun?.materialSnapshot || {};

  return (
    <div className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-5 shadow-sm space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#D9DFED] dark:border-[#28344E] pb-3">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#315EDE] font-bold">
            Server-Authoritative Solver // solid-circular-shaft-static v3.0.0-mvp
          </div>
          <h2 className="text-lg font-bold text-[#172033] dark:text-[#FFFFFF]">
            Solid Circular Shaft Static Design & Verification
          </h2>
        </div>
        {activeRun && (
          <button
            type="button"
            onClick={() => setActivePage('reports')}
            className="btn-secondary text-xs font-semibold py-1.5 px-3 rounded-[8px] flex items-center gap-1.5 cursor-pointer self-start"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Open Report</span>
          </button>
        )}
      </div>

      {!activeProject && (
        <div className="p-3 rounded-[8px] bg-[#FEF3C7] dark:bg-[#78350F]/30 border border-[#F59E0B]/40 text-xs text-[#92400E] dark:text-[#FDE68A]">
          No active project selected. Create or open a project in <strong>Projects</strong> to persist calculations.
        </div>
      )}

      <form onSubmit={handleRunServerAnalysis} className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div>
          <label className="block font-semibold mb-1">Mode *</label>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as any)}
            className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
          >
            <option value="size_and_verify">Size & Verify Diameter</option>
            <option value="size">Size Theoretical Minimum Only</option>
            <option value="verify">Verify Selected Diameter</option>
          </select>
        </div>

        <div>
          <label className="block font-semibold mb-1">Applied Torque *</label>
          <div className="flex gap-1.5">
            <input
              type="number"
              step="any"
              placeholder="e.g. 500"
              value={torqueVal}
              onChange={(e) => setTorqueVal(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            />
            <select
              value={torqueUnit}
              onChange={(e) => setTorqueUnit(e.target.value as any)}
              className="px-2 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            >
              <option value="N·m">N·m</option>
              <option value="N·mm">N·mm</option>
              <option value="lb-ft">lb-ft</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block font-semibold mb-1">Resultant Bending Moment *</label>
          <div className="flex gap-1.5">
            <input
              type="number"
              step="any"
              placeholder="e.g. 300 (or 0)"
              value={momentVal}
              onChange={(e) => setMomentVal(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            />
            <select
              value={momentUnit}
              onChange={(e) => setMomentUnit(e.target.value as any)}
              className="px-2 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            >
              <option value="N·m">N·m</option>
              <option value="N·mm">N·mm</option>
              <option value="lb-ft">lb-ft</option>
            </select>
          </div>
        </div>

        {(mode === 'verify' || mode === 'size_and_verify') && (
          <div>
            <label className="block font-semibold mb-1">Selected Diameter *</label>
            <div className="flex gap-1.5">
              <input
                type="number"
                step="any"
                placeholder="e.g. 40"
                value={diameterVal}
                onChange={(e) => setDiameterVal(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
              />
              <select
                value={diameterUnit}
                onChange={(e) => setDiameterUnit(e.target.value as any)}
                className="px-2 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
              >
                <option value="mm">mm</option>
                <option value="m">m</option>
                <option value="inch">inch</option>
              </select>
            </div>
          </div>
        )}

        <div>
          <label className="block font-semibold mb-1">Required Factor of Safety *</label>
          <input
            type="number"
            step="any"
            placeholder="e.g. 2.0"
            value={safetyFactorVal}
            onChange={(e) => setSafetyFactorVal(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
          />
        </div>

        <div>
          <label className="block font-semibold mb-1">Rotational Speed (Optional)</label>
          <div className="flex gap-1.5">
            <input
              type="number"
              step="any"
              placeholder="e.g. 1450"
              value={speedVal}
              onChange={(e) => setSpeedVal(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            />
            <select
              value={speedUnit}
              onChange={(e) => setSpeedUnit(e.target.value as any)}
              className="px-2 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            >
              <option value="RPM">RPM</option>
              <option value="rad/s">rad/s</option>
            </select>
          </div>
        </div>

        <div className="md:col-span-3 grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
          <div>
            <label className="block font-semibold mb-1">Material Source *</label>
            <select
              value={materialSource}
              onChange={(e) => setMaterialSource(e.target.value as any)}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            >
              <option value="catalog">Material Catalog (Server-Resolved)</option>
              <option value="manual">Explicit User Yield Strength (Unverified)</option>
            </select>
          </div>

          {materialSource === 'catalog' ? (
            <div className="md:col-span-2">
              <label className="block font-semibold mb-1">Select Catalog Material *</label>
              <select
                value={selectedMaterialId}
                onChange={(e) => setSelectedMaterialId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
              >
                <option value="">-- Select Material (Required) --</option>
                {allMaterials.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} | Sy={m.yieldStrength} MPa | {m.verificationStatus || 'unverified'} |{' '}
                    {m.specification || 'No spec'}
                  </option>
                ))}
              </select>
              {selectedCatalogMaterial && (
                <p className="text-[11px] text-[#64708A] mt-1 font-mono">
                  Provenance: {selectedCatalogMaterial.verificationStatus || 'unverified'} | Source:{' '}
                  {selectedCatalogMaterial.sourceCitation || selectedCatalogMaterial.specification || 'None'}
                </p>
              )}
            </div>
          ) : (
            <>
              <div>
                <label className="block font-semibold mb-1">Material Name</label>
                <input
                  type="text"
                  placeholder="e.g. Custom Carbon Steel"
                  value={manualMaterialName}
                  onChange={(e) => setManualMaterialName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Yield Strength Sy (MPa) *</label>
                <input
                  type="number"
                  step="any"
                  placeholder="e.g. 250"
                  value={manualYieldMPa}
                  onChange={(e) => setManualYieldMPa(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
                />
              </div>
            </>
          )}
        </div>

        <div className="md:col-span-3 flex items-center justify-between pt-2">
          <span className="text-[11px] text-[#64708A]">
            * Mandatory fields. Zero silent defaults—incomplete inputs return INPUT_INCOMPLETE.
          </span>
          <button
            type="submit"
            disabled={submitting || !activeProject}
            className="btn-primary text-xs font-semibold py-2 px-4 rounded-[8px] flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            <span>{submitting ? 'Executing on Server...' : 'Execute & Save Analysis'}</span>
          </button>
        </div>
      </form>

      {apiError && (
        <div className="p-3 rounded-[8px] border border-[#D45050]/40 bg-[#D45050]/10 text-[#D45050] text-xs font-mono">
          {apiError}
        </div>
      )}

      {activeRun && (
        <div className="border-t border-[#D9DFED] dark:border-[#28344E] pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-mono">
              {snap.status === 'PASSED' ? (
                <CheckCircle2 className="w-4 h-4 text-[#39866B]" />
              ) : snap.status === 'UNVERIFIED' ? (
                <ShieldAlert className="w-4 h-4 text-[#D97706]" />
              ) : (
                <XCircle className="w-4 h-4 text-[#C4515C]" />
              )}
              <strong>Run {activeRun.id}: {snap.status || activeRun.status}</strong>
              {(activeRun.isStale || activeRun.isOutdated) && (
                <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] font-bold">
                  STALE ({(activeRun.staleReasons || ['PROJECT_INPUTS_UPDATED']).join(', ')})
                </span>
              )}
            </div>
            <div className="text-[11px] font-mono text-[#64708A]">
              Material: {matSnap.name || 'N/A'} ({matSnap.provenance || 'UNVERIFIED'})
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-xs font-mono">
            <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#111827] border border-[#D9DFED] dark:border-[#28344E]">
              <div className="text-[10px] text-[#64708A]">d_min (Theoretical)</div>
              <div className="font-bold">
                {snap.theoreticalMinDiameterMm !== undefined && snap.theoreticalMinDiameterMm !== null
                  ? `${Number(snap.theoreticalMinDiameterMm).toFixed(4)} mm`
                  : 'N/A'}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#111827] border border-[#D9DFED] dark:border-[#28344E]">
              <div className="text-[10px] text-[#64708A]">Bending (sigma_b)</div>
              <div className="font-bold">
                {snap.stresses ? `${Number(snap.stresses.bendingStressMPa).toFixed(4)} MPa` : 'Sizing only'}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#111827] border border-[#D9DFED] dark:border-[#28344E]">
              <div className="text-[10px] text-[#64708A]">Torsion (tau_max)</div>
              <div className="font-bold">
                {snap.stresses ? `${Number(snap.stresses.torsionalShearStressMPa).toFixed(4)} MPa` : 'Sizing only'}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#111827] border border-[#D9DFED] dark:border-[#28344E]">
              <div className="text-[10px] text-[#64708A]">von Mises (sigma_vm)</div>
              <div className="font-bold">
                {snap.stresses ? `${Number(snap.stresses.vonMisesStressMPa).toFixed(4)} MPa` : 'Sizing only'}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#111827] border border-[#D9DFED] dark:border-[#28344E]">
              <div className="text-[10px] text-[#64708A]">Actual FoS</div>
              <div className="font-bold">
                {typeof snap.safetyFactor?.actualSafetyFactor === 'number'
                  ? `${snap.safetyFactor.actualSafetyFactor.toFixed(4)}x`
                  : snap.safetyFactor?.actualSafetyFactor?.unbounded
                  ? 'Unbounded'
                  : 'N/A'}
              </div>
            </div>
          </div>

          {shaftRuns.length > 1 && (
            <div className="pt-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#64708A] mb-1.5">
                <History className="w-3.5 h-3.5" />
                <span>Calculation History ({shaftRuns.length} saved runs)</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {shaftRuns.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setInspectedRunId(r.id)}
                    className={`text-[11px] font-mono px-2.5 py-1 rounded border cursor-pointer ${
                      r.id === activeRun.id
                        ? 'border-[#315EDE] bg-[#315EDE]/10 text-[#315EDE] font-bold'
                        : 'border-[#D9DFED] dark:border-[#28344E]'
                    }`}
                  >
                    {r.id} ({r.resultsSnapshot?.status || r.status})
                    {r.isStale || r.isOutdated ? ' [STALE]' : ''}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
