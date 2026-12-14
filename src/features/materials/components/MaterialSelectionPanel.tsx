import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Scale, XCircle } from 'lucide-react';
import { selectMaterialsForShaftApi } from '../services/materialsApi';
import type { MaterialSelectionDTO, MaterialSelectionEntryDTO } from '../types/materials.types';
import { basisLabel } from '../materialUiHelpers';

interface MaterialSelectionPanelProps {
  hasActiveProject: boolean;
  assigning: boolean;
  onAssignToProject: (materialId: string) => void;
}

const inputCls =
  'w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0D1526] text-xs font-mono';
const labelCls = 'block text-[10px] font-mono uppercase tracking-wide text-[#64748B] mb-1';

function num(value: string): number | undefined {
  const n = Number(value);
  return value.trim() !== '' && Number.isFinite(n) ? n : undefined;
}

function EntryCard({
  entry,
  hasActiveProject,
  assigning,
  onAssignToProject,
}: {
  entry: MaterialSelectionEntryDTO;
  hasActiveProject: boolean;
  assigning: boolean;
  onAssignToProject: (materialId: string) => void;
}) {
  return (
    <div
      data-testid={`selection-entry-${entry.materialId}`}
      className={`p-3 rounded-[8px] border ${
        entry.eligible
          ? 'border-[#A7F3D0] bg-[#ECFDF5]/60 dark:bg-[#052E16]/30 dark:border-[#065F46]'
          : 'border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#0D1526]'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            {entry.eligible ? (
              <CheckCircle2 className="w-4 h-4 text-[#047857]" />
            ) : (
              <XCircle className="w-4 h-4 text-[#94A3B8]" />
            )}
            <span className="text-xs font-semibold">{entry.name}</span>
            <span className="px-1.5 py-0.5 rounded font-mono text-[10px] font-bold bg-[#F1F5F9] dark:bg-[#1B2942]">
              {entry.status}
            </span>
          </div>
          <div className="text-[11px] font-mono text-[#64748B] mt-0.5">
            {[entry.grade, entry.condition].filter(Boolean).join(' · ')}
          </div>
        </div>
        {entry.eligible && hasActiveProject && (
          <button
            type="button"
            data-testid={`assign-selection-${entry.materialId}`}
            disabled={assigning}
            onClick={() => onAssignToProject(entry.materialId)}
            className="px-2.5 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-semibold disabled:opacity-50"
          >
            Assign to Project
          </button>
        )}
      </div>

      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
        <div>
          <span className="text-[#64748B] text-[10px] block">Required Ø</span>
          {entry.requiredDiameterMm !== null ? `${entry.requiredDiameterMm.toFixed(2)} mm` : '—'}
        </div>
        <div>
          <span className="text-[#64748B] text-[10px] block">Standard Ø</span>
          {entry.standardizedDiameterMm !== null ? `${entry.standardizedDiameterMm} mm` : '—'}
        </div>
        <div>
          <span className="text-[#64748B] text-[10px] block">FoS</span>
          {entry.factorOfSafety !== null ? entry.factorOfSafety.toFixed(2) : '—'}
        </div>
        <div>
          <span className="text-[#64748B] text-[10px] block">Est. mass</span>
          {entry.estimatedMassKg !== null ? `${entry.estimatedMassKg.toFixed(3)} kg` : 'unverifiable'}
        </div>
      </div>

      <p className="mt-2 text-[11px] text-[#475569] dark:text-[#CBD5E1]">
        Yield used: {entry.yieldUsedMPa !== null ? `${entry.yieldUsedMPa} MPa` : 'unavailable'} (
        {basisLabel(entry.yieldBasis)}
        {entry.userConfirmedYield ? ', user-confirmed' : ''})
        {entry.yieldSizeRange ? ` · size range ${entry.yieldSizeRange}` : ''}
        {entry.yieldSource ? ` · ${entry.yieldSource}` : ''}
      </p>

      {entry.reasons.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[11px] text-[#B91C1C] dark:text-red-300">
          {entry.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      {entry.warnings.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[11px] text-amber-700 dark:text-amber-300">
          {entry.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1">
              <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
              <span>{w}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Phase 6 F3: deterministic shaft material selection. Every candidate is
 * evaluated by the Phase 3 engine server-side; eligible candidates are
 * options for the user to choose — assignment happens only on the
 * user's explicit click.
 */
export default function MaterialSelectionPanel({
  hasActiveProject,
  assigning,
  onAssignToProject,
}: MaterialSelectionPanelProps) {
  const [powerKw, setPowerKw] = useState('75');
  const [speedRpm, setSpeedRpm] = useState('1450');
  const [torqueNm, setTorqueNm] = useState('');
  const [bendingMomentNm, setBendingMomentNm] = useState('');
  const [diameterMm, setDiameterMm] = useState('');
  const [lengthMm, setLengthMm] = useState('320');
  const [targetSafetyFactor, setTargetSafetyFactor] = useState('2');
  const [maxMassKg, setMaxMassKg] = useState('');
  const [selection, setSelection] = useState<MaterialSelectionDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runSelection = async () => {
    setLoading(true);
    setError(null);
    try {
      const length = num(lengthMm);
      const fos = num(targetSafetyFactor);
      if (length === undefined || fos === undefined) {
        throw new Error('Shaft length and target factor of safety are required.');
      }
      if (num(powerKw) === undefined && num(torqueNm) === undefined) {
        throw new Error('Provide power + speed or torque — the selection never assumes a load.');
      }
      setSelection(
        await selectMaterialsForShaftApi({
          powerKw: num(powerKw),
          speedRpm: num(speedRpm),
          torqueNm: num(torqueNm),
          bendingMomentNm: num(bendingMomentNm),
          diameterMm: num(diameterMm),
          lengthMm: length,
          targetSafetyFactor: fos,
          maxMassKg: num(maxMassKg),
        })
      );
    } catch (err: any) {
      setError(err?.message || 'Material selection failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div data-testid="material-selection-panel" className="space-y-4">
      <div className="p-4 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold">Select Material for Shaft</h2>
            <p className="text-[11px] text-[#64748B] mt-0.5">
              Deterministic evaluation through the shaft-design engine. PASS requires a sourced
              specified-minimum yield applicable to the diameter, or a yield you confirm.
            </p>
          </div>
          <button
            type="button"
            data-testid="run-selection-btn"
            disabled={loading}
            onClick={runSelection}
            className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Scale className="w-3.5 h-3.5" />}
            <span>Evaluate Candidates</span>
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <label className={labelCls}>Power (kW)</label>
            <input data-testid="sel-power" className={inputCls} inputMode="decimal" value={powerKw} onChange={(e) => setPowerKw(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Speed (RPM)</label>
            <input data-testid="sel-speed" className={inputCls} inputMode="decimal" value={speedRpm} onChange={(e) => setSpeedRpm(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Torque (Nm, optional)</label>
            <input data-testid="sel-torque" className={inputCls} inputMode="decimal" value={torqueNm} onChange={(e) => setTorqueNm(e.target.value)} placeholder="derived" />
          </div>
          <div>
            <label className={labelCls}>Bending moment (Nm)</label>
            <input data-testid="sel-bending" className={inputCls} inputMode="decimal" value={bendingMomentNm} onChange={(e) => setBendingMomentNm(e.target.value)} placeholder="0" />
          </div>
          <div>
            <label className={labelCls}>Diameter (mm, optional)</label>
            <input data-testid="sel-diameter" className={inputCls} inputMode="decimal" value={diameterMm} onChange={(e) => setDiameterMm(e.target.value)} placeholder="size each" />
          </div>
          <div>
            <label className={labelCls}>Length (mm) *</label>
            <input data-testid="sel-length" className={inputCls} inputMode="decimal" value={lengthMm} onChange={(e) => setLengthMm(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Target FoS *</label>
            <input data-testid="sel-fos" className={inputCls} inputMode="decimal" value={targetSafetyFactor} onChange={(e) => setTargetSafetyFactor(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>Max mass (kg, optional)</label>
            <input data-testid="sel-maxmass" className={inputCls} inputMode="decimal" value={maxMassKg} onChange={(e) => setMaxMassKg(e.target.value)} placeholder="no limit" />
          </div>
        </div>

        {error && <p className="text-xs text-[#B91C1C] font-mono">{error}</p>}
        {!hasActiveProject && (
          <p className="text-[11px] text-[#64748B]">
            Open a project to assign a selected material; evaluation works without one.
          </p>
        )}
      </div>

      {selection && (
        <div className="space-y-3">
          <p data-testid="selection-ordering" className="text-[11px] font-mono text-[#475569] dark:text-[#CBD5E1]">
            {selection.orderingCriterion}
          </p>
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#047857] font-semibold">
            Eligible ({selection.eligible.length})
          </div>
          {selection.eligible.length === 0 && (
            <p className="text-xs text-[#64748B]">No candidate passes under these requirements.</p>
          )}
          {selection.eligible.map((entry) => (
            <EntryCard
              key={entry.materialId}
              entry={entry}
              hasActiveProject={hasActiveProject}
              assigning={assigning}
              onAssignToProject={onAssignToProject}
            />
          ))}
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#64748B] font-semibold pt-2">
            Ineligible ({selection.ineligible.length})
          </div>
          {selection.ineligible.map((entry) => (
            <EntryCard
              key={entry.materialId}
              entry={entry}
              hasActiveProject={hasActiveProject}
              assigning={assigning}
              onAssignToProject={onAssignToProject}
            />
          ))}
          <p className="text-[11px] text-amber-700 dark:text-amber-300 flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{selection.scopeNote}</span>
          </p>
        </div>
      )}
    </div>
  );
}
