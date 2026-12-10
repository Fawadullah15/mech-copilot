import React, { useMemo } from 'react';
import { AlertTriangle, Ban, HelpCircle, Loader2, Play } from 'lucide-react';
import type { Material } from '../../../types';
import type {
  EngineeringStructuredError,
  ShaftCalculationFormState,
} from '../types/engineering.types';

interface ShaftStaticCalculatorPanelProps {
  hasActiveProject: boolean;
  allMaterials: Material[];
  form: ShaftCalculationFormState;
  submitting: boolean;
  structuredError: EngineeringStructuredError | null;
  onUpdateField: <K extends keyof ShaftCalculationFormState>(
    key: K,
    value: ShaftCalculationFormState[K]
  ) => void;
  onSubmit: () => void;
}

export default function ShaftStaticCalculatorPanel({
  hasActiveProject,
  allMaterials,
  form,
  submitting,
  structuredError,
  onUpdateField,
  onSubmit,
}: ShaftStaticCalculatorPanelProps) {
  const selectedCatalogMaterial = useMemo(
    () => allMaterials.find((m) => m.id === form.selectedMaterialId) || null,
    [allMaterials, form.selectedMaterialId]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit();
  };

  return (
    <div
      data-testid="shaft-static-calculator-panel"
      className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-5 space-y-4"
    >
      <div className="border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-3">
        <div className="text-[11px] font-mono uppercase tracking-wider text-[#2563EB] font-bold">
          Server-Authoritative Solver // solid-circular-shaft-static v3.0.0-mvp
        </div>
        <h2 className="text-base font-bold text-[#0F172A] dark:text-white">
          Solid Circular Shaft Static Design &amp; Verification
        </h2>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div>
          <label className="block font-semibold mb-1">Mode *</label>
          <select
            data-testid="calc-mode-select"
            value={form.mode}
            onChange={(e) => onUpdateField('mode', e.target.value as any)}
            className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
          >
            <option value="size_and_verify">Size &amp; Verify Diameter</option>
            <option value="size">Size Theoretical Minimum Only</option>
            <option value="verify">Verify Selected Diameter</option>
          </select>
        </div>

        <div>
          <label className="block font-semibold mb-1">Loading Condition *</label>
          <select
            data-testid="calc-loading-select"
            value={form.loadingCondition}
            onChange={(e) => onUpdateField('loadingCondition', e.target.value as any)}
            className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
          >
            <option value="static">Static Combined Torsion + Bending (Supported)</option>
            <option value="cyclic_bending">Cyclic / Reversed Bending (Unsupported in MVP)</option>
          </select>
        </div>

        <div>
          <label className="block font-semibold mb-1">Geometry Type *</label>
          <select
            data-testid="calc-geometry-select"
            value={form.geometryType}
            onChange={(e) => onUpdateField('geometryType', e.target.value as any)}
            className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
          >
            <option value="solid_circular">Solid Circular (Supported)</option>
            <option value="stepped_hollow">Stepped / Hollow Shaft (Unsupported in MVP)</option>
          </select>
        </div>

        <div>
          <label className="block font-semibold mb-1">Applied Torque *</label>
          <div className="flex gap-1.5">
            <input
              type="number"
              step="any"
              placeholder="e.g. 500"
              value={form.torqueVal}
              onChange={(e) => onUpdateField('torqueVal', e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            />
            <select
              value={form.torqueUnit}
              onChange={(e) => onUpdateField('torqueUnit', e.target.value as any)}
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
              value={form.momentVal}
              onChange={(e) => onUpdateField('momentVal', e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            />
            <select
              value={form.momentUnit}
              onChange={(e) => onUpdateField('momentUnit', e.target.value as any)}
              className="px-2 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            >
              <option value="N·m">N·m</option>
              <option value="N·mm">N·mm</option>
              <option value="lb-ft">lb-ft</option>
            </select>
          </div>
        </div>

        {(form.mode === 'verify' || form.mode === 'size_and_verify') && (
          <div>
            <label className="block font-semibold mb-1">Selected Diameter *</label>
            <div className="flex gap-1.5">
              <input
                type="number"
                step="any"
                placeholder="e.g. 40"
                value={form.diameterVal}
                onChange={(e) => onUpdateField('diameterVal', e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
              />
              <select
                value={form.diameterUnit}
                onChange={(e) => onUpdateField('diameterUnit', e.target.value as any)}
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
            value={form.safetyFactorVal}
            onChange={(e) => onUpdateField('safetyFactorVal', e.target.value)}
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
              value={form.speedVal}
              onChange={(e) => onUpdateField('speedVal', e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            />
            <select
              value={form.speedUnit}
              onChange={(e) => onUpdateField('speedUnit', e.target.value as any)}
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
              value={form.materialSource}
              onChange={(e) => onUpdateField('materialSource', e.target.value as any)}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
            >
              <option value="catalog">Material Catalog (Server-Resolved)</option>
              <option value="manual">Explicit User Yield Strength (Unverified)</option>
            </select>
          </div>

          {form.materialSource === 'catalog' ? (
            <div className="md:col-span-2">
              <label className="block font-semibold mb-1">Select Catalog Material *</label>
              <select
                value={form.selectedMaterialId}
                onChange={(e) => onUpdateField('selectedMaterialId', e.target.value)}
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
                <p className="text-[11px] text-[#64748B] mt-1 font-mono">
                  Provenance: {selectedCatalogMaterial.verificationStatus || 'unverified'} | Source:{' '}
                  {selectedCatalogMaterial.sourceCitation ||
                    selectedCatalogMaterial.specification ||
                    'None'}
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
                  value={form.manualMaterialName}
                  onChange={(e) => onUpdateField('manualMaterialName', e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Yield Strength Sy (MPa) *</label>
                <input
                  type="number"
                  step="any"
                  placeholder="e.g. 250"
                  value={form.manualYieldMPa}
                  onChange={(e) => onUpdateField('manualYieldMPa', e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#D9DFED] dark:border-[#28344E] bg-[#F8FAFC] dark:bg-[#111827]"
                />
              </div>
            </>
          )}
        </div>

        <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-2 pt-2">
          <span className="text-[11px] text-[#64748B]">
            * Mandatory fields. Zero silent defaults—incomplete inputs return NEEDS_INPUT.
          </span>
          <button
            type="submit"
            disabled={submitting || !hasActiveProject}
            className="px-4 py-2 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold flex items-center gap-2 disabled:opacity-60"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            <span>{submitting ? 'Executing on Server...' : 'Execute & Save Analysis'}</span>
          </button>
        </div>
      </form>

      {structuredError && (
        <div
          data-testid="engineering-structured-error"
          data-error-code={structuredError.code}
          className={`p-3 rounded-[8px] border text-xs font-mono space-y-1 ${
            structuredError.code === 'UNSUPPORTED_MODEL'
              ? 'border-[#CBD5E1] bg-[#F8FAFC] dark:bg-[#1E293B] text-[#334155] dark:text-[#CBD5E1]'
              : structuredError.code === 'INPUT_INCOMPLETE'
                ? 'border-[#BFDBFE] bg-[#EFF6FF] dark:bg-[#1E3A5F]/40 text-[#1E40AF] dark:text-[#93C5FD]'
                : 'border-[#FECACA] bg-[#FEF2F2] dark:bg-[#450A0A]/40 text-[#B91C1C] dark:text-[#FCA5A5]'
          }`}
        >
          <div className="font-bold flex items-center gap-1.5">
            {structuredError.code === 'UNSUPPORTED_MODEL' ? (
              <>
                <Ban className="w-4 h-4 shrink-0" />
                <span>UNSUPPORTED: {structuredError.message}</span>
              </>
            ) : structuredError.code === 'INPUT_INCOMPLETE' ? (
              <>
                <HelpCircle className="w-4 h-4 shrink-0" />
                <span>NEEDS_INPUT: {structuredError.message}</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{structuredError.message}</span>
              </>
            )}
          </div>
          {structuredError.missingInputs && structuredError.missingInputs.length > 0 && (
            <ul className="list-disc pl-5 text-[11px]">
              {structuredError.missingInputs.map((item, idx) => (
                <li key={idx}>
                  {item.parameter}: {item.reason || item.message}
                </li>
              ))}
            </ul>
          )}
          {structuredError.unsupportedReasons && structuredError.unsupportedReasons.length > 0 && (
            <ul className="list-disc pl-5 text-[11px]">
              {structuredError.unsupportedReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
