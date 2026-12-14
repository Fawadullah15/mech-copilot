import React, { useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type { IsoMaterialGroup } from '../../../types';
import {
  INITIAL_CUSTOM_MATERIAL_FORM,
  type NewCustomMaterialForm,
} from '../types/materials.types';

interface MaterialSelectionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (form: NewCustomMaterialForm) => Promise<any>;
}

export default function MaterialSelectionDialog({
  isOpen,
  onClose,
  onSubmit,
}: MaterialSelectionDialogProps) {
  const [form, setForm] = useState<NewCustomMaterialForm>(INITIAL_CUSTOM_MATERIAL_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(form);
      setForm(INITIAL_CUSTOM_MATERIAL_FORM);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to save custom material.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        data-testid="add-custom-material-dialog"
        className="w-full max-w-lg rounded-[10px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] shadow-xl p-5 space-y-4 text-xs"
      >
        <div className="flex items-center justify-between border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-3">
          <div>
            <h2 className="text-sm font-bold text-[#0F172A] dark:text-white">
              Add User-Defined Material (Unverified)
            </h2>
            <p className="text-[11px] text-[#64748B]">
              Saved to your workspace catalog with explicit unverified provenance.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[#F1F5F9] dark:hover:bg-[#1B2942]"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label className="block font-semibold mb-1">Material Name *</label>
            <input
              type="text"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Custom 4340 Forged"
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#0F172A]"
            />
          </div>

          <div>
            <label className="block font-semibold mb-1">Family / Category *</label>
            <input
              type="text"
              required
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#0F172A]"
            />
          </div>

          <div>
            <label className="block font-semibold mb-1">ISO Group *</label>
            <select
              value={form.isoMaterialGroup}
              onChange={(e) =>
                setForm({ ...form, isoMaterialGroup: e.target.value as IsoMaterialGroup })
              }
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#0F172A]"
            >
              <option value="P">P · Steel</option>
              <option value="M">M · Stainless</option>
              <option value="K">K · Cast Iron</option>
              <option value="N">N · Non-Ferrous</option>
              <option value="S">S · Superalloy/Ti</option>
              <option value="H">H · Hardened</option>
            </select>
          </div>

          <div>
            <label className="block font-semibold mb-1">Yield Strength Sy (MPa) *</label>
            <input
              type="number"
              step="any"
              required
              value={form.yieldStrength}
              onChange={(e) => setForm({ ...form, yieldStrength: e.target.value })}
              placeholder="e.g. 470"
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#0F172A]"
            />
          </div>

          <div>
            <label className="block font-semibold mb-1">Tensile Strength Su (MPa) *</label>
            <input
              type="number"
              step="any"
              required
              value={form.tensileStrength}
              onChange={(e) => setForm({ ...form, tensileStrength: e.target.value })}
              placeholder="e.g. 745"
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#0F172A]"
            />
          </div>

          <div>
            <label className="block font-semibold mb-1">Elastic Modulus E (GPa) *</label>
            <input
              type="number"
              step="any"
              required
              value={form.elasticModulus}
              onChange={(e) => setForm({ ...form, elasticModulus: e.target.value })}
              placeholder="e.g. 205"
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#0F172A]"
            />
          </div>

          <div>
            <label className="block font-semibold mb-1">Density ρ (kg/m³) *</label>
            <input
              type="number"
              step="any"
              required
              value={form.density}
              onChange={(e) => setForm({ ...form, density: e.target.value })}
              placeholder="e.g. 7850"
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#0F172A]"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block font-semibold mb-1">Standard / Designation (Optional)</label>
            <input
              type="text"
              value={form.standardDesignation}
              onChange={(e) => setForm({ ...form, standardDesignation: e.target.value })}
              placeholder="e.g. ASTM A29"
              className="w-full px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#0F172A]"
            />
          </div>

          {error && (
            <div className="sm:col-span-2 p-2.5 rounded bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] font-mono text-[11px]">
              {error}
            </div>
          )}

          <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold flex items-center gap-1.5 disabled:opacity-60"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Save Unverified Material</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
