import React, { useState } from 'react';
import { Sparkles, ArrowRight, CheckCircle2, Sliders, X, Terminal } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { parseEngineeringProblem } from '../data/engineeringRules';

interface ProblemInputModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const EXAMPLE_PROBLEMS = [
  'Design a shaft for 500 Nm torque at 1500 RPM with a safety factor of 2.',
  'Size an automotive drive shaft for 850 Nm torque and 3500 RPM with safety factor 2.5.',
  'Design a lightweight 200 Nm pump shaft for 2200 RPM with safety factor 3.0 at 80°C.',
  'Calculate shaft diameter for 1200 Nm torque with AISI 4340 and safety factor 2.2.',
];

export default function ProblemInputModal({ isOpen, onClose }: ProblemInputModalProps) {
  const { createNewProject, applyRecommendation, sendCopilotMessage, setActivePage, setCopilotOpen, allMaterials } = useApp();
  const [projectName, setProjectName] = useState('');
  const [engineeringPurpose, setEngineeringPurpose] = useState('');
  const [inputProblem, setInputProblem] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [bendingLoadCase, setBendingLoadCase] = useState<'simply_supported_midspan_point' | ''>('');
  const [inputError, setInputError] = useState<string | null>(null);

  if (!isOpen) return null;

  const parsed = parseEngineeringProblem(inputProblem);

  const handleApplyAndAnalyze = async () => {
    const selectedBendingLoadCase = bendingLoadCase || parsed.bendingLoadCase;
    if (!selectedBendingLoadCase) {
      setInputError('Specify or select the shaft support and transverse load arrangement before continuing.');
      return;
    }
    setInputError(null);
    setSubmitting(true);
    try {
      const patch: Record<string, any> = { bendingLoadCase: selectedBendingLoadCase };
      if (parsed.torque !== undefined) patch.torque = parsed.torque;
      if (parsed.rpm !== undefined) patch.rpm = parsed.rpm;
      if (parsed.safetyFactor !== undefined) patch.safetyFactor = parsed.safetyFactor;
      if (parsed.diameter !== undefined) patch.diameter = parsed.diameter;
      if (parsed.length !== undefined) patch.length = parsed.length;
      if (parsed.force !== undefined) patch.force = parsed.force;
      if (parsed.temperature !== undefined) patch.temperature = parsed.temperature;
      if (parsed.criterion) patch.criterion = parsed.criterion;
      if (parsed.deflectionLimitRatio !== undefined) patch.deflectionLimitRatio = parsed.deflectionLimitRatio;
      const matchedMaterial = parsed.material
        ? allMaterials.find((material) =>
            material.name.toLowerCase().includes(parsed.material!.toLowerCase()) ||
            parsed.material!.toLowerCase().includes(material.name.toLowerCase())
          )
        : undefined;
      if (matchedMaterial) patch.materialId = matchedMaterial.id;

      if (projectName.trim()) {
        await createNewProject({
          name: projectName.trim(),
          description: engineeringPurpose.trim() || inputProblem.trim(),
          type: projectName.toLowerCase().includes('gear') ? 'Gearbox Design' : 'Shaft Design',
          parameters: {
            ...(parsed.torque !== undefined ? { torque: parsed.torque } : {}),
            ...(parsed.rpm !== undefined ? { rpm: parsed.rpm } : {}),
            ...(parsed.safetyFactor !== undefined ? { safetyFactor: parsed.safetyFactor } : {}),
            ...(parsed.diameter !== undefined ? { diameter: parsed.diameter } : {}),
            ...(parsed.length !== undefined ? { length: parsed.length } : {}),
            ...(parsed.force !== undefined ? { force: parsed.force } : {}),
            ...(matchedMaterial ? { materialId: matchedMaterial.id } : {}),
            ...(parsed.temperature !== undefined ? { temperature: parsed.temperature } : {}),
            ...(parsed.criterion ? { criterion: parsed.criterion } : {}),
            ...(parsed.deflectionLimitRatio !== undefined ? { deflectionLimitRatio: parsed.deflectionLimitRatio } : {}),
            bendingLoadCase: selectedBendingLoadCase,
          },
        });
      } else if (Object.keys(patch).length > 0) {
        applyRecommendation(patch);
      }

      setActivePage('workspace');
      setCopilotOpen(true);
      if (inputProblem.trim()) {
        sendCopilotMessage(inputProblem);
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/50 backdrop-blur-xs animate-fade-in p-4 font-sans">
      <div className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[8px] w-full max-w-2xl shadow-modal overflow-hidden font-sans">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-between bg-[#F8FAFC] dark:bg-[#162236]">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-white dark:bg-[#101A2B] text-[#2563EB] rounded-[6px] border border-[#E2E8F0] dark:border-[#334155]">
              <Sparkles size={16} />
            </div>
            <div>
              <h2 className="text-xs font-mono font-bold text-[#172033] dark:text-white uppercase tracking-wider">
                Specify Design Problem
              </h2>
              <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                Describe operational loads and target safety factors in natural language
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#64748B] hover:text-[#172033] dark:hover:text-white p-1 rounded-[5px] hover:bg-[#E2E8F0] dark:hover:bg-[#1B2942] transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 space-y-4 max-h-[75vh] overflow-y-auto">
          {/* Optional Named Project & Engineering Purpose */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[10px] font-mono font-semibold text-[#64748B] dark:text-[#94A3B8] uppercase tracking-wider">
                Project Name
              </label>
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="e.g. Industrial Gearbox Shaft"
                className="w-full px-2.5 py-2 bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] text-xs text-[#172033] dark:text-white placeholder-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-mono font-semibold text-[#64748B] dark:text-[#94A3B8] uppercase tracking-wider">
                Engineering Purpose
              </label>
              <input
                type="text"
                value={engineeringPurpose}
                onChange={(e) => setEngineeringPurpose(e.target.value)}
                placeholder="e.g. Heavy-duty conveyor reduction drive"
                className="w-full px-2.5 py-2 bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] text-xs text-[#172033] dark:text-white placeholder-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-mono font-semibold text-[#64748B] dark:text-[#94A3B8] uppercase tracking-wider">
              Shaft Supports and Transverse Load
            </label>
            <select
              value={bendingLoadCase}
              onChange={(e) => { setBendingLoadCase(e.target.value as 'simply_supported_midspan_point' | ''); setInputError(null); }}
              className="w-full px-3 py-2 rounded-lg text-xs bg-[#F8FAFC] dark:bg-[#162236] border border-[#CBD5E1] dark:border-[#334155] text-[#172033] dark:text-white"
            >
              <option value="">Select the actual arrangement</option>
              <option value="simply_supported_midspan_point">Simply supported, one point load at midspan</option>
            </select>
            <p className="text-[10px] text-[#64748B] dark:text-[#94A3B8]">
              Only this load case is currently supported for bending and deflection. If your actual support spacing differs from the modeled shaft span, this simplified model is not sufficient.
            </p>
            {inputError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{inputError}</p>}
          </div>

          {/* Textarea */}
          <div className="space-y-1.5">
            <div className="flex justify-between items-center">
              <label className="text-[10px] font-mono font-semibold text-[#64748B] dark:text-[#94A3B8] uppercase tracking-wider flex items-center gap-1.5">
                <Terminal size={12} className="text-[#2563EB]" />
                Engineering Problem Statement
              </label>
              <span className="text-[10px] font-mono text-[#64748B]">Natural language parser</span>
            </div>
            <textarea
              rows={3}
              value={inputProblem}
              onChange={(e) => setInputProblem(e.target.value)}
              placeholder="e.g. Design a shaft for 500 Nm torque at 1500 RPM with a safety factor of 2..."
              className="w-full p-2.5 bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] text-xs text-[#172033] dark:text-white placeholder-[#94A3B8] font-mono focus:outline-none focus:border-[#2563EB] transition-colors"
            />
          </div>

          {/* Quick Examples */}
          <div className="space-y-1.5">
            <span className="text-[10px] font-mono text-[#64748B] dark:text-[#94A3B8] uppercase font-bold">
              Standard Scenarios:
            </span>
            <div className="flex flex-wrap gap-1.5">
              {EXAMPLE_PROBLEMS.map((prob, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setInputProblem(prob)}
                  className="text-[11px] px-2.5 py-1 bg-[#F8FAFC] dark:bg-[#162236] hover:bg-[#EFF6FF] dark:hover:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#24344F] rounded-[6px] text-[#475569] dark:text-[#CBD5E1] hover:text-[#2563EB] dark:hover:text-white font-mono transition-colors text-left truncate max-w-full"
                >
                  {prob}
                </button>
              ))}
            </div>
          </div>

          {/* Visually Parsed Requirements Card */}
          <div className="bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] rounded-[8px] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-mono font-semibold text-[#172033] dark:text-white">
                <CheckCircle2 size={14} className="text-[#16A34A]" />
                Extracted Load Parameters
              </div>
              <span className="text-[9px] font-mono px-2 py-0.5 rounded-[4px] bg-[#F0FDF4] dark:bg-[#052E16]/40 text-[#16A34A] border border-[#BBF7D0] dark:border-[#16A34A]/40 font-bold uppercase">
                Analysis Ready
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 tabular-nums">
              <div className="p-2.5 bg-white dark:bg-[#101A2B] rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[10px] font-mono text-[#64748B] block">Torque (T)</span>
                <span className="text-sm font-mono font-bold text-[#2563EB]">
                  {parsed.torque ? `${parsed.torque} N·m` : 'Not set'}
                </span>
              </div>
              <div className="p-2.5 bg-white dark:bg-[#101A2B] rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[10px] font-mono text-[#64748B] block">Speed (n)</span>
                <span className="text-sm font-mono font-bold text-[#172033] dark:text-white">
                  {parsed.rpm ? `${parsed.rpm} RPM` : 'Not set'}
                </span>
              </div>
              <div className="p-2.5 bg-white dark:bg-[#101A2B] rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[10px] font-mono text-[#64748B] block">Safety Factor</span>
                <span className="text-sm font-mono font-bold text-[#16A34A]">
                  {parsed.safetyFactor ? `${parsed.safetyFactor.toFixed(1)}x` : 'Not set'}
                </span>
              </div>
            </div>

            {(parsed.diameter || parsed.length || parsed.material || parsed.force !== undefined || parsed.temperature !== undefined || parsed.criterion || parsed.deflectionLimitRatio !== undefined) && (
              <div className="pt-2 border-t border-[#E2E8F0] dark:border-[#24344F] flex flex-wrap gap-3 text-[11px] font-mono text-[#64748B]">
                {parsed.diameter && (
                  <span>
                    Diameter: <strong className="text-[#172033] dark:text-white">{parsed.diameter} mm</strong>
                  </span>
                )}
                {parsed.length && (
                  <span>
                    Bearing support span: <strong className="text-[#172033] dark:text-white">{parsed.length} mm</strong>
                  </span>
                )}
                {parsed.material && (
                  <span>
                    Material: <strong className="text-[#2563EB]">{parsed.material}</strong>
                  </span>
                )}
                {parsed.force !== undefined && <span>Radial force: <strong>{parsed.force} N</strong></span>}
                {parsed.temperature !== undefined && <span>Temperature: <strong>{parsed.temperature} °C</strong></span>}
                {parsed.bendingLoadCase && <span>Load case: <strong>Simply supported, midspan point load</strong></span>}
                {parsed.criterion && <span>Criterion: <strong>{parsed.criterion}</strong></span>}
                {parsed.deflectionLimitRatio !== undefined && <span>Deflection limit: <strong>L/{parsed.deflectionLimitRatio}</strong></span>}
              </div>
            )}
          </div>

          {/* Quick manual tweak drawer */}
          {isEditing && (
            <div className="p-3 bg-[#F8FAFC] dark:bg-[#162236] rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] space-y-2">
              <h4 className="text-[10px] font-mono uppercase tracking-wider text-[#64748B] font-bold">
                Manual Parameter Override:
              </h4>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[10px] font-mono text-[#64748B] block mb-0.5">Torque (N·m)</label>
                  <input
                    type="number"
                    defaultValue={parsed.torque ?? ''}
                    onChange={(e) => applyRecommendation({ torque: Number(e.target.value) })}
                    className="w-full bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] px-2 py-1 text-xs text-[#172033] dark:text-white font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-mono text-[#64748B] block mb-0.5">RPM</label>
                  <input
                    type="number"
                    defaultValue={parsed.rpm ?? ''}
                    onChange={(e) => applyRecommendation({ rpm: Number(e.target.value) })}
                    className="w-full bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] px-2 py-1 text-xs text-[#172033] dark:text-white font-mono"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-mono text-[#64748B] block mb-0.5">Safety Factor</label>
                  <input
                    type="number"
                    min={1}
                    step={0.1}
                    defaultValue={parsed.safetyFactor ?? ''}
                    onChange={(e) => applyRecommendation({ safetyFactor: Number(e.target.value) })}
                    className="w-full bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] px-2 py-1 text-xs text-[#172033] dark:text-white font-mono"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="px-4 py-3 border-t border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#162236] flex items-center justify-between">
          <button
            type="button"
            onClick={() => setIsEditing(!isEditing)}
            className="bg-white dark:bg-[#101A2B] hover:border-[#2563EB] text-[#475569] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-white border border-[#E2E8F0] dark:border-[#334155] text-xs font-mono py-1.5 px-3 rounded-[6px] flex items-center gap-1.5 transition-colors"
          >
            <Sliders size={12} />
            <span>{isEditing ? 'Hide Overrides' : 'Adjust Manually'}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="text-[#64748B] hover:text-[#172033] dark:hover:text-white text-xs font-mono py-1.5 px-3"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleApplyAndAnalyze}
              className="bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white font-mono text-xs font-semibold flex items-center gap-1.5 py-1.5 px-3.5 rounded-[6px] shadow-xs transition-colors"
            >
              <span>{submitting ? 'Creating Project...' : projectName.trim() ? 'Create Project & Analyze' : 'Apply & Analyze'}</span>
              <ArrowRight size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
