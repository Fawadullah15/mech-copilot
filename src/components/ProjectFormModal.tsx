import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Plus, Trash2, X } from 'lucide-react';
import type { Project, ProjectRequirements } from '../types';

export interface ProjectFormValues {
  name: string;
  description: string;
  type: string;
  engineeringCategory: string;
  status: string;
  requirements: ProjectRequirements;
  tags: string[];
}

interface ProjectFormModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  project?: Project | null;
  onClose: () => void;
  onSubmit: (values: ProjectFormValues) => Promise<void>;
}

const PROJECT_TYPES = ['Shaft Design', 'Gearbox Design', 'General Mechanical Design', 'Custom'];
const DISCIPLINES = [
  'Mechanical Design',
  'Machine Design',
  'Powertrain Engineering',
  'Manufacturing Engineering',
  'Structural Engineering',
  'Custom',
];
const STATUSES = ['Draft', 'Active', 'In Progress', 'Review', 'Completed', 'Approved', 'Archived'];

const inputClass =
  'w-full px-2.5 py-2 bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] text-xs text-[#172033] dark:text-white placeholder-[#94A3B8] focus:outline-none focus:border-[#2563EB]';
const labelClass = 'text-[10px] font-mono font-semibold text-[#64748B] dark:text-[#94A3B8] uppercase tracking-wider';

export default function ProjectFormModal({ isOpen, mode, project, onClose, onSubmit }: ProjectFormModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [type, setType] = useState('Shaft Design');
  const [discipline, setDiscipline] = useState('Mechanical Design');
  const [status, setStatus] = useState('Draft');
  const [summary, setSummary] = useState('');
  const [specs, setSpecs] = useState<Array<{ name: string; value: string; unit: string }>>([]);
  const [constraintsText, setConstraintsText] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSuccess(null);
    if (mode === 'edit' && project) {
      setName(project.name);
      setDescription(project.description || '');
      setType(project.type || 'Shaft Design');
      setDiscipline(project.engineeringCategory || 'Mechanical Design');
      setStatus(project.status || 'Draft');
      setSummary(project.requirements?.summary || '');
      setSpecs((project.requirements?.specifications || []).map((s) => ({ name: s.name, value: s.value, unit: s.unit || '' })));
      setConstraintsText((project.requirements?.constraints || []).join('\n'));
      setTagsText((project.tags || []).join(', '));
    } else {
      setName('');
      setDescription('');
      setType('Shaft Design');
      setDiscipline('Mechanical Design');
      setStatus('Draft');
      setSummary('');
      setSpecs([]);
      setConstraintsText('');
      setTagsText('');
    }
  }, [isOpen, mode, project]);

  if (!isOpen) return null;

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError('Project name is required.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim(),
        type,
        engineeringCategory: discipline,
        status,
        requirements: {
          summary: summary.trim(),
          specifications: specs
            .filter((s) => s.name.trim())
            .map((s) => ({ name: s.name.trim(), value: s.value.trim(), ...(s.unit.trim() ? { unit: s.unit.trim() } : {}) })),
          constraints: constraintsText.split('\n').map((c) => c.trim()).filter(Boolean),
        },
        tags: tagsText.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20),
      });
      setSuccess(mode === 'create' ? 'Project created and saved.' : 'Project changes saved.');
      window.setTimeout(onClose, 500);
    } catch (err: any) {
      setError(err?.message || 'Failed to save project. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/50 backdrop-blur-xs animate-fade-in p-4 font-sans">
      <div className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] w-full max-w-2xl shadow-modal overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-between bg-[#F8FAFC] dark:bg-[#162236]">
          <div>
            <h2 className="text-xs font-mono font-bold text-[#172033] dark:text-white uppercase tracking-wider">
              {mode === 'create' ? 'New Engineering Project' : 'Edit Project'}
            </h2>
            <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
              Only the project name is required. Engineering parameters are added later in the workspace.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-[#64748B] hover:text-[#172033] dark:hover:text-white p-1 rounded-[5px] hover:bg-[#E2E8F0] dark:hover:bg-[#1B2942] transition-colors" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[75vh] overflow-y-auto">
          {error && (
            <div className="p-3 rounded-[8px] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
              <AlertTriangle size={14} /> <span>{error}</span>
            </div>
          )}
          {success && (
            <div className="p-3 rounded-[8px] bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <CheckCircle2 size={14} /> <span>{success}</span>
            </div>
          )}

          <div className="space-y-1">
            <label className={labelClass} htmlFor="project-name">Project Name *</label>
            <input id="project-name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Industrial Gearbox Shaft" className={inputClass} maxLength={100} />
          </div>

          <div className="space-y-1">
            <label className={labelClass} htmlFor="project-description">Description</label>
            <textarea id="project-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What this project designs and why" className={inputClass} rows={2} maxLength={1000} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className={labelClass} htmlFor="project-type">Project Type</label>
              <select id="project-type" value={type} onChange={(e) => setType(e.target.value)} className={inputClass}>
                {PROJECT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label className={labelClass} htmlFor="project-discipline">Engineering Discipline</label>
              <select id="project-discipline" value={discipline} onChange={(e) => setDiscipline(e.target.value)} className={inputClass}>
                {DISCIPLINES.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label className={labelClass} htmlFor="project-status">Status</label>
              <select id="project-status" value={status} onChange={(e) => setStatus(e.target.value)} className={inputClass}>
                {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className={labelClass} htmlFor="project-requirements">Project Requirements</label>
            <textarea id="project-requirements" value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Functional requirements, operating conditions, acceptance criteria..." className={inputClass} rows={3} maxLength={2000} />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className={labelClass}>Input Specifications</label>
              <button type="button" onClick={() => setSpecs((prev) => [...prev, { name: '', value: '', unit: '' }])} className="text-[11px] font-semibold text-[#2563EB] flex items-center gap-1">
                <Plus size={12} /> Add specification
              </button>
            </div>
            {specs.length === 0 && <p className="text-[11px] text-[#64748B]">No specifications recorded yet.</p>}
            {specs.map((spec, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_80px_28px] gap-2 items-center">
                <input type="text" value={spec.name} onChange={(e) => setSpecs((prev) => prev.map((s, j) => (j === i ? { ...s, name: e.target.value } : s)))} placeholder="Name (e.g. Rated torque)" className={inputClass} maxLength={200} />
                <input type="text" value={spec.value} onChange={(e) => setSpecs((prev) => prev.map((s, j) => (j === i ? { ...s, value: e.target.value } : s)))} placeholder="Value (e.g. 500)" className={inputClass} maxLength={200} />
                <input type="text" value={spec.unit} onChange={(e) => setSpecs((prev) => prev.map((s, j) => (j === i ? { ...s, unit: e.target.value } : s)))} placeholder="Unit" className={inputClass} maxLength={20} />
                <button type="button" onClick={() => setSpecs((prev) => prev.filter((_, j) => j !== i))} className="text-[#64748B] hover:text-red-600 p-1" aria-label="Remove specification">
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>

          <div className="space-y-1">
            <label className={labelClass} htmlFor="project-constraints">Constraints (one per line)</label>
            <textarea id="project-constraints" value={constraintsText} onChange={(e) => setConstraintsText(e.target.value)} placeholder={'Envelope limit 400 mm\nMust use existing bearing seats'} className={inputClass} rows={2} />
          </div>

          <div className="space-y-1">
            <label className={labelClass} htmlFor="project-tags">Tags (comma separated)</label>
            <input id="project-tags" type="text" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="gearbox, pilot" className={inputClass} />
          </div>
        </div>

        <div className="px-4 py-3 border-t border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-end gap-2 bg-[#F8FAFC] dark:bg-[#162236]">
          <button type="button" onClick={onClose} disabled={submitting} className="px-4 py-2 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-xs font-semibold text-[#172033] dark:text-white disabled:opacity-50">
            Cancel
          </button>
          <button type="button" onClick={handleSubmit} disabled={submitting} className="px-4 py-2 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold disabled:opacity-50">
            {submitting ? 'Saving...' : mode === 'create' ? 'Create Project' : 'Save Changes'}
          </button>
        </div>
      </div>
    </div>
  );
}
