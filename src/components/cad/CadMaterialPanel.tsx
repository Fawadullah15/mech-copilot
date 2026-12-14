import React, { useState } from 'react';
import { AlertTriangle, Layers, Loader2 } from 'lucide-react';
import type { Material } from '../../types';
import { assignCadMaterialApi, type CadModelDTO } from '../../services/cadModelsApi';
import { basisLabel } from '../../features/materials/materialUiHelpers';

interface CadMaterialPanelProps {
  projectId: string;
  model: CadModelDTO;
  materials: Material[];
  canWrite: boolean;
  onAssigned: (model: CadModelDTO) => void;
}

/**
 * Phase 6 F3: CAD material association. Assigning a material stores a
 * sourced snapshot on the model; it never changes geometry and never
 * implies a structural (FEA) result. Source-analysis mismatches are
 * surfaced as warnings from the server.
 */
export default function CadMaterialPanel({
  projectId,
  model,
  materials,
  canWrite,
  onAssigned,
}: CadMaterialPanelProps) {
  const [selectedId, setSelectedId] = useState(model.materialId || '');
  const [busy, setBusy] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const snapshot = model.materialSnapshot || null;
  const provenance = snapshot?.yieldProvenance;

  const assign = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await assignCadMaterialApi(projectId, model.id, selectedId);
      setWarnings(result.warnings || []);
      onAssigned(result.model);
    } catch (err: any) {
      setError(err?.message || 'Material assignment failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="cad-material-panel"
      className="px-3 py-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526] text-[11px] space-y-1.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 font-semibold text-[#334155] dark:text-[#CBD5E1]">
          <Layers size={12} /> CAD Material
        </span>
        {snapshot ? (
          <span data-testid="cad-material-current" className="font-mono text-[#0F172A] dark:text-white">
            {snapshot.name}
            {snapshot.grade ? ` (${snapshot.grade})` : ''}
            {snapshot.condition ? ` · ${snapshot.condition}` : ''}
            {snapshot.yieldStrength !== null && snapshot.yieldStrength !== undefined
              ? ` · Sy ${snapshot.yieldStrength} MPa (${basisLabel(provenance?.basis)})`
              : ' · yield unavailable'}
            {provenance?.passEligible ? ' · PASS-eligible' : ''}
          </span>
        ) : (
          <span className="text-[#64748B]">No material assigned to this model revision.</span>
        )}
      </div>

      {snapshot && (
        <p className="text-[#64748B]">
          {provenance?.source ? `Source: ${provenance.source}` : 'Source not recorded'}
          {provenance?.sizeRange ? ` · size range ${provenance.sizeRange}` : ''}
          {snapshot.propertyVersion !== undefined ? ` · property v${snapshot.propertyVersion}` : ''}
          {' · '}Snapshot preserved at assignment; later catalog changes do not alter it.
        </p>
      )}

      {canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            data-testid="cad-material-select"
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="px-2 py-1 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0D1526] text-[11px] font-mono max-w-[320px]"
          >
            <option value="">Select material…</option>
            {materials.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {m.designation ? ` (${m.designation})` : ''} — Sy{' '}
                {m.yieldStrength !== null && m.yieldStrength !== undefined ? `${m.yieldStrength} MPa` : 'unavailable'}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="cad-material-assign-btn"
            disabled={!selectedId || busy || selectedId === model.materialId}
            onClick={assign}
            className="px-2.5 py-1 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-semibold flex items-center gap-1 disabled:opacity-50"
          >
            {busy && <Loader2 size={11} className="animate-spin" />}
            <span>{model.materialId ? 'Change Material' : 'Assign Material'}</span>
          </button>
          <span className="text-[#94A3B8]">Assignment does not change geometry and is not a structural analysis.</span>
        </div>
      )}

      {warnings.map((w, i) => (
        <p key={i} className="text-amber-700 dark:text-amber-300 flex items-start gap-1">
          <AlertTriangle size={12} className="shrink-0 mt-0.5" />
          <span>{w}</span>
        </p>
      ))}
      {error && <p className="text-[#B91C1C] font-mono">{error}</p>}
    </div>
  );
}
