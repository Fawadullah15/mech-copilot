import React from 'react';
import { Archive, Box, Layers, Loader2, Play, Plus, Trash2 } from 'lucide-react';
import type { ShaftSectionDims } from './dimensionLabels';
import { computeSectionRanges } from './dimensionLabels';
import {
  featureLabel,
  newFeatureDraft,
  type CadFeatureDraft,
  type CadFeatureError,
} from './cadFeatures';
import type { CadAnalysisSource, CadJobModel } from './cadJobApi';
import { effectiveJobStatus } from './cadJobApi';

const panelClass =
  'rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-[#F8FAFC] dark:bg-[#101A2B] p-2.5 space-y-2';
const headingClass = 'text-[11px] font-semibold text-[#0F172A] dark:text-[#F0F4FA]';
const smallBtn =
  'px-2 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0D1526] text-[10px] font-semibold text-[#334155] dark:text-[#CBD5E1] hover:bg-[#EFF6FF] hover:text-[#2563EB] disabled:opacity-40';
const inputClass =
  'w-full px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0D1526] text-[11px] font-mono text-[#0F172A] dark:text-[#F0F4FA]';

function fmtDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function changedSummary(model: CadJobModel): string {
  const c = model.changedParameters;
  if (!c) return '';
  if (Array.isArray(c)) return c.length ? `Changed: ${c.join(', ')}` : '';
  const keys = Object.keys(c);
  return keys.length ? `Changed: ${keys.join(', ')}` : '';
}

/* ─── Left panel: model structure, sections, features, revisions ─── */

export interface CadLeftPanelProps {
  projectName: string;
  activeModel: CadJobModel | null;
  sections: ShaftSectionDims[];
  features: CadFeatureDraft[];
  selectedSectionIndex: number | null;
  onSelectSection: (index: number | null) => void;
  revisions: CadJobModel[];
  onLoadRevision: (model: CadJobModel) => void;
  onArchiveRevision: (model: CadJobModel) => void;
  onDeleteRevision: (model: CadJobModel) => void;
  revisionBusyId: string | null;
}

export function CadLeftPanel({
  projectName,
  activeModel,
  sections,
  features,
  selectedSectionIndex,
  onSelectSection,
  revisions,
  onLoadRevision,
  onArchiveRevision,
  onDeleteRevision,
  revisionBusyId,
}: CadLeftPanelProps) {
  const ranges = computeSectionRanges(sections);
  return (
    <div className="space-y-2" data-testid="cad-left-panel">
      <div className={panelClass}>
        <div className="flex items-center gap-1.5">
          <Box size={12} className="text-[#2563EB]" />
          <span className={headingClass}>{projectName} — Shaft</span>
        </div>
        <div className="text-[10px] font-mono text-[#64748B] dark:text-[#94A3B8]">
          {activeModel
            ? `${activeModel.revisionCode} · ${effectiveJobStatus(activeModel)} · ${activeModel.validationStatus}`
            : 'No CAD revision generated yet'}
        </div>
      </div>

      <div className={panelClass}>
        <div className="flex items-center gap-1.5">
          <Layers size={12} className="text-[#2563EB]" />
          <span className={headingClass}>Sections</span>
        </div>
        <div className="space-y-1">
          {ranges.map((r) => (
            <button
              key={r.index}
              type="button"
              data-testid={`cad-section-item-${r.index}`}
              onClick={() => onSelectSection(selectedSectionIndex === r.index ? null : r.index)}
              className={`w-full text-left px-2 py-1 rounded border text-[10px] font-mono transition-colors ${
                selectedSectionIndex === r.index
                  ? 'bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8] dark:bg-[#1B2942] dark:text-[#93C5FD]'
                  : 'bg-white dark:bg-[#0D1526] border-[#E2E8F0] dark:border-[#334155] text-[#334155] dark:text-[#CBD5E1] hover:border-[#93C5FD]'
              }`}
            >
              S{r.index + 1} · Ø{r.diameterMm} × {r.lengthMm} mm
              <span className="text-[#94A3B8]"> · x {r.startMm}–{r.endMm}</span>
            </button>
          ))}
          {ranges.length === 0 && (
            <div className="text-[10px] text-[#64748B]">No sections defined.</div>
          )}
        </div>
      </div>

      <div className={panelClass}>
        <span className={headingClass}>Features</span>
        <div className="space-y-1">
          {features.length === 0 && (
            <div className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">
              No features. Add a shoulder fillet/chamfer or keyway in Properties.
            </div>
          )}
          {features.map((f) => (
            <div
              key={f.id}
              className="px-2 py-1 rounded border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0D1526] text-[10px] font-mono text-[#334155] dark:text-[#CBD5E1]"
            >
              {featureLabel(f)}
            </div>
          ))}
        </div>
      </div>

      <div className={panelClass} data-testid="cad-revisions">
        <span className={headingClass}>Revisions</span>
        <div className="space-y-1.5">
          {revisions.length === 0 && (
            <div className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">No revisions yet.</div>
          )}
          {revisions.map((m) => {
            const isActive = activeModel?.id === m.id;
            const busy = revisionBusyId === m.id;
            return (
              <div
                key={m.id}
                className={`px-2 py-1.5 rounded border text-[10px] font-mono ${
                  isActive
                    ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1B2942]'
                    : 'border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0D1526]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#0F172A] dark:text-[#F0F4FA]">{m.revisionCode}</span>
                  <span className="text-[#64748B] dark:text-[#94A3B8]">
                    {effectiveJobStatus(m)} · {m.validationStatus}
                    {m.status === 'archived' || m.archivedAt ? ' · archived' : ''}
                  </span>
                </div>
                <div className="text-[#64748B] dark:text-[#94A3B8]">
                  {fmtDate(m.createdAt)}
                  {changedSummary(m) ? ` · ${changedSummary(m)}` : ''}
                </div>
                <div className="flex items-center gap-1 mt-1">
                  <button type="button" className={smallBtn} disabled={busy || isActive} onClick={() => onLoadRevision(m)}>
                    Load
                  </button>
                  <button
                    type="button"
                    className={smallBtn}
                    disabled={busy || m.status === 'archived' || Boolean(m.archivedAt)}
                    onClick={() => onArchiveRevision(m)}
                    title="Archive this revision (kept, hidden from active use)"
                  >
                    <span className="inline-flex items-center gap-0.5">
                      <Archive size={9} /> Archive
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`${smallBtn} text-[#B91C1C]`}
                    disabled={busy}
                    onClick={() => onDeleteRevision(m)}
                    title="Delete this revision (active revision cannot be deleted)"
                  >
                    <span className="inline-flex items-center gap-0.5">
                      <Trash2 size={9} /> Delete
                    </span>
                  </button>
                  {busy && <Loader2 size={10} className="animate-spin text-[#64748B]" />}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ─── Right panel: selected-section properties + feature editor ─── */

export interface CadPropertiesPanelProps {
  sections: ShaftSectionDims[];
  selectedSectionIndex: number | null;
  onSelectSection: (index: number | null) => void;
  onUpdateSection: (index: number, field: 'diameterMm' | 'lengthMm', value: number) => void;
  onAddSection: () => void;
  onRemoveSection: (index: number) => void;
  onResetSections: () => void;
  sectionsValid: boolean;
  totalLengthMm: number;
  maxDiameterMm: number;
  materialName: string;
  materialDetail?: string;
  features: CadFeatureDraft[];
  featureErrors: CadFeatureError[];
  onFeaturesChange: (features: CadFeatureDraft[]) => void;
}

export function CadPropertiesPanel({
  sections,
  selectedSectionIndex,
  onSelectSection,
  onUpdateSection,
  onAddSection,
  onRemoveSection,
  onResetSections,
  sectionsValid,
  totalLengthMm,
  maxDiameterMm,
  materialName,
  materialDetail,
  features,
  featureErrors,
  onFeaturesChange,
}: CadPropertiesPanelProps) {
  const sel =
    selectedSectionIndex !== null && sections[selectedSectionIndex]
      ? sections[selectedSectionIndex]
      : null;

  const updateFeature = (id: string, patch: Partial<CadFeatureDraft>) =>
    onFeaturesChange(features.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  const removeFeature = (id: string) => onFeaturesChange(features.filter((f) => f.id !== id));
  const addFeature = (kind: CadFeatureDraft['kind']) =>
    onFeaturesChange([...features, newFeatureDraft(kind, sections)]);

  return (
    <div className="space-y-2">
      <div className={panelClass}>
        <div className="flex items-center justify-between gap-2">
          <span className={headingClass}>Section Properties (mm)</span>
          <button type="button" onClick={onResetSections} className={smallBtn}>
            Reset to analysis dimensions
          </button>
        </div>

        <div className="grid grid-cols-[1fr_1fr_auto] gap-1.5 text-[9px] font-semibold uppercase tracking-wide text-[#64748B]">
          <span>Diameter (mm)</span>
          <span>Length (mm)</span>
          <span />
        </div>
        {sections.map((section, index) => (
          <div
            key={index}
            className={`grid grid-cols-[1fr_1fr_auto] gap-1.5 items-center rounded ${
              selectedSectionIndex === index ? 'ring-1 ring-[#2563EB]/40' : ''
            }`}
          >
            <input
              type="number"
              min="0"
              step="any"
              aria-label={`Section ${index + 1} diameter in mm`}
              value={Number.isFinite(section.diameterMm) ? section.diameterMm : ''}
              onFocus={() => onSelectSection(index)}
              onChange={(e) => onUpdateSection(index, 'diameterMm', Number(e.target.value))}
              className={inputClass}
            />
            <input
              type="number"
              min="0"
              step="any"
              aria-label={`Section ${index + 1} length in mm`}
              value={Number.isFinite(section.lengthMm) ? section.lengthMm : ''}
              onFocus={() => onSelectSection(index)}
              onChange={(e) => onUpdateSection(index, 'lengthMm', Number(e.target.value))}
              className={inputClass}
            />
            <button
              type="button"
              onClick={() => onRemoveSection(index)}
              disabled={sections.length <= 1}
              title="Remove this section"
              className={`${smallBtn} text-[#B91C1C]`}
            >
              Remove
            </button>
          </div>
        ))}

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onAddSection}
            className="px-2 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[10px] font-semibold inline-flex items-center gap-1"
          >
            <Plus size={10} /> Add section
          </button>
          <span className="text-[10px] font-mono text-[#475569] dark:text-[#94A3B8]">
            {sections.length} section{sections.length === 1 ? '' : 's'} · Total {totalLengthMm.toFixed(1)} mm ·
            Max Ø {maxDiameterMm.toFixed(1)} mm
          </span>
        </div>
        {!sectionsValid && (
          <div className="text-[10px] text-[#B91C1C] dark:text-[#FCA5A5]">
            Every section needs a diameter and length greater than 0 mm.
          </div>
        )}

        {sel && selectedSectionIndex !== null && (
          <div className="text-[10px] font-mono text-[#475569] dark:text-[#94A3B8]" data-testid="cad-selected-section">
            Selected: Section {selectedSectionIndex + 1} · Ø{sel.diameterMm} × {sel.lengthMm} mm · Units: mm
          </div>
        )}
        <div className="text-[10px] font-mono text-[#475569] dark:text-[#94A3B8]">
          Material: <span className="font-semibold text-[#0F172A] dark:text-[#F0F4FA]">{materialName}</span>
          {materialDetail ? ` · ${materialDetail}` : ''}
        </div>
      </div>

      <div className={panelClass} data-testid="cad-features-editor">
        <span className={headingClass}>Features</span>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={smallBtn} onClick={() => addFeature('fillet')} disabled={sections.length < 2}>
            + Shoulder fillet
          </button>
          <button type="button" className={smallBtn} onClick={() => addFeature('chamfer')} disabled={sections.length < 2}>
            + Shoulder chamfer
          </button>
          <button type="button" className={smallBtn} onClick={() => addFeature('keyway')}>
            + Keyway
          </button>
        </div>
        {sections.length < 2 && (
          <div className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">
            Shoulder fillets/chamfers need at least two sections.
          </div>
        )}

        {features.map((f) => {
          const errs = featureErrors.filter((e) => e.featureId === f.id);
          return (
            <div
              key={f.id}
              className="rounded border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0D1526] p-2 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold text-[#0F172A] dark:text-[#F0F4FA]">{featureLabel(f)}</span>
                <button type="button" className={`${smallBtn} text-[#B91C1C]`} onClick={() => removeFeature(f.id)}>
                  Remove
                </button>
              </div>

              {(f.kind === 'fillet' || f.kind === 'chamfer') && (
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                    Shoulder (boundary)
                    <select
                      aria-label="Shoulder boundary"
                      value={f.boundaryIndex}
                      onChange={(e) => updateFeature(f.id, { boundaryIndex: Number(e.target.value) })}
                      className={inputClass}
                    >
                      {sections.slice(1).map((_, i) => (
                        <option key={i + 1} value={i + 1}>
                          Between S{i + 1}–S{i + 2}
                        </option>
                      ))}
                    </select>
                  </label>
                  {f.kind === 'fillet' ? (
                    <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                      Radius R (mm)
                      <input
                        type="number"
                        min="0"
                        step="any"
                        aria-label="Fillet radius in mm"
                        value={f.radiusMm}
                        onChange={(e) => updateFeature(f.id, { radiusMm: Number(e.target.value) })}
                        className={inputClass}
                      />
                    </label>
                  ) : (
                    <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                      Size C (mm)
                      <input
                        type="number"
                        min="0"
                        step="any"
                        aria-label="Chamfer size in mm"
                        value={f.sizeMm}
                        onChange={(e) => updateFeature(f.id, { sizeMm: Number(e.target.value) })}
                        className={inputClass}
                      />
                    </label>
                  )}
                </div>
              )}

              {f.kind === 'keyway' && (
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                    Section
                    <select
                      aria-label="Keyway section"
                      value={f.sectionIndex}
                      onChange={(e) => updateFeature(f.id, { sectionIndex: Number(e.target.value) })}
                      className={inputClass}
                    >
                      {sections.map((_, i) => (
                        <option key={i} value={i}>
                          Section {i + 1}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                    End style
                    <select
                      aria-label="Keyway end style"
                      value={f.endStyle}
                      onChange={(e) =>
                        updateFeature(f.id, { endStyle: e.target.value === 'rounded' ? 'rounded' : 'square' })
                      }
                      className={inputClass}
                    >
                      <option value="square">Square</option>
                      <option value="rounded">Rounded</option>
                    </select>
                  </label>
                  <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                    Width (mm)
                    <input type="number" min="0" step="any" aria-label="Keyway width in mm" value={f.widthMm}
                      onChange={(e) => updateFeature(f.id, { widthMm: Number(e.target.value) })} className={inputClass} />
                  </label>
                  <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                    Depth (mm)
                    <input type="number" min="0" step="any" aria-label="Keyway depth in mm" value={f.depthMm}
                      onChange={(e) => updateFeature(f.id, { depthMm: Number(e.target.value) })} className={inputClass} />
                  </label>
                  <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                    Length (mm)
                    <input type="number" min="0" step="any" aria-label="Keyway length in mm" value={f.lengthMm}
                      onChange={(e) => updateFeature(f.id, { lengthMm: Number(e.target.value) })} className={inputClass} />
                  </label>
                  <label className="text-[9px] font-semibold uppercase text-[#64748B]">
                    Offset (mm)
                    <input type="number" min="0" step="any" aria-label="Keyway offset in mm" value={f.offsetMm}
                      onChange={(e) => updateFeature(f.id, { offsetMm: Number(e.target.value) })} className={inputClass} />
                  </label>
                </div>
              )}

              {errs.map((e, i) => (
                <div key={i} className="text-[10px] text-[#B91C1C] dark:text-[#FCA5A5]">
                  {e.message}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ─── Create from Engineering Analysis ─── */

export interface CadAnalysisSourcesPanelProps {
  sources: CadAnalysisSource[];
  loading: boolean;
  error: string | null;
  selectedRunId: string | null;
  generating: boolean;
  onUseDimensions: (source: CadAnalysisSource) => void;
  onGenerateFromAnalysis: (source: CadAnalysisSource) => void;
  onRefresh: () => void;
}

export function CadAnalysisSourcesPanel({
  sources,
  loading,
  error,
  selectedRunId,
  generating,
  onUseDimensions,
  onGenerateFromAnalysis,
  onRefresh,
}: CadAnalysisSourcesPanelProps) {
  return (
    <div className={panelClass} data-testid="cad-analysis-sources">
      <div className="flex items-center justify-between gap-2">
        <span className={headingClass}>Create from Engineering Analysis</span>
        <button type="button" className={smallBtn} onClick={onRefresh} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {error && <div className="text-[10px] text-[#B91C1C] dark:text-[#FCA5A5]">{error}</div>}
      {!loading && !error && sources.length === 0 && (
        <div className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">
          No saved shaft analyses available as CAD sources. Run a shaft design analysis first.
        </div>
      )}
      <div className="space-y-1.5">
        {sources.map((s) => (
          <div
            key={s.runId}
            className={`rounded border p-2 text-[10px] font-mono ${
              selectedRunId === s.runId
                ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1B2942]'
                : 'border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0D1526]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#0F172A] dark:text-[#F0F4FA]">
                {s.analysisType} · {s.status || 'saved'}
              </span>
              <span className="text-[#64748B]">{fmtDate(s.createdAt)}</span>
            </div>
            <div className="text-[#64748B] dark:text-[#94A3B8] truncate">
              Run {s.runId}
              {s.sourceCalculationVersion ? ` · ${s.sourceCalculationVersion}` : ''}
            </div>
            {s.derivable && s.sections.length > 0 ? (
              <div className="text-[#334155] dark:text-[#CBD5E1]">
                {s.sections.map((sec, i) => `S${i + 1} Ø${sec.diameterMm}×${sec.lengthMm}`).join(' · ')}
              </div>
            ) : (
              <div className="text-[#B45309] dark:text-[#FBBF24]">
                Not derivable{s.derivationReason ? `: ${s.derivationReason}` : ' — no verified dimensions in this run.'}
              </div>
            )}
            <div className="flex gap-1 mt-1">
              <button
                type="button"
                className={smallBtn}
                disabled={!s.derivable}
                onClick={() => onUseDimensions(s)}
              >
                Use dimensions
              </button>
              <button
                type="button"
                className="px-2 py-0.5 rounded bg-[#0F766E] hover:bg-[#0D9488] text-white text-[10px] font-semibold inline-flex items-center gap-1 disabled:opacity-40"
                disabled={!s.derivable || generating}
                onClick={() => onGenerateFromAnalysis(s)}
              >
                <Play size={9} /> Generate from analysis
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
