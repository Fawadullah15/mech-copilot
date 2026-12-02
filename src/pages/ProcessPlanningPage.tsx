import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Download,
  Factory,
  FolderOpen,
  GitBranch,
  Layers,
  Loader2,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { fetchProjectFilesApi, type ProjectCadFileDTO } from '../services/cadFilesApi';
import { fetchMachinesApi, fetchMaterialsApi, type CncMachineDTO } from '../services/resourceApi';
import {
  approveProcessPlanApi,
  exportProcessPlanApi,
  fetchProjectProcessPlansApi,
  generateProcessPlanApi,
  type ProcessPlanDTO,
} from '../services/processPlanApi';
import type { Material } from '../types';

export default function ProcessPlanningPage() {
  const { activeProject, authUser, setActivePage } = useApp();
  const canWrite = Boolean(authUser && ['owner', 'administrator', 'engineer'].includes(authUser.role));

  const [cadFiles, setCadFiles] = useState<ProjectCadFileDTO[]>([]);
  const [materialsList, setMaterialsList] = useState<Material[]>([]);
  const [machinesList, setMachinesList] = useState<CncMachineDTO[]>([]);
  const [plans, setPlans] = useState<ProcessPlanDTO[]>([]);
  const [activePlan, setActivePlan] = useState<ProcessPlanDTO | null>(null);
  const [selectedOpId, setSelectedOpId] = useState<string | null>(null);

  const [selectedFileId, setSelectedFileId] = useState('');
  const [selectedMaterialId, setSelectedMaterialId] = useState('');
  const [selectedMachineId, setSelectedMachineId] = useState('');
  const [targetProcess, setTargetProcess] = useState<'auto' | '2_axis_turning' | '3_axis_milling' | 'turning_and_milling'>('auto');
  const [batchProfile, setBatchProfile] = useState<'prototype' | 'small_batch' | 'medium_batch' | 'large_batch'>('small_batch');
  const [customQuantity, setCustomQuantity] = useState('10');

  const [isGenerating, setIsGenerating] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadWorkspaceData = useCallback(async () => {
    if (!activeProject) return;
    setErrorMsg(null);
    try {
      const [files, mats, machs, existingPlans] = await Promise.all([
        fetchProjectFilesApi(activeProject.id),
        fetchMaterialsApi().catch(() => [] as Material[]),
        fetchMachinesApi().catch(() => [] as CncMachineDTO[]),
        fetchProjectProcessPlansApi(activeProject.id).catch(() => [] as ProcessPlanDTO[]),
      ]);
      const cadOnly = files.filter((f) => ['STEP', 'IGES', 'STL', 'OBJ'].includes(f.formatCode || ''));
      setCadFiles(cadOnly);
      setMaterialsList(mats);
      setMachinesList(machs);
      setPlans(existingPlans);
      if (cadOnly.length > 0 && !selectedFileId) setSelectedFileId(cadOnly[0].id);
      if (existingPlans.length > 0 && !activePlan) {
        setActivePlan(existingPlans[0]);
        setSelectedOpId(existingPlans[0].operations[0]?.operationId || null);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load process planning workspace');
    }
  }, [activeProject, selectedFileId, activePlan]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const handleGenerate = async () => {
    if (!activeProject || !selectedFileId || !canWrite) return;
    setErrorMsg(null);
    setIsGenerating(true);
    try {
      const plan = await generateProcessPlanApi({
        projectId: activeProject.id,
        fileId: selectedFileId,
        materialId: selectedMaterialId || null,
        machineId: selectedMachineId || null,
        targetProcess,
        batchProfile,
        quantity: customQuantity ? Number(customQuantity) : null,
      });
      setActivePlan(plan);
      setSelectedOpId(plan.operations[0]?.operationId || null);
      const updatedPlans = await fetchProjectProcessPlansApi(activeProject.id);
      setPlans(updatedPlans);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Process plan generation failed');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleApprove = async () => {
    if (!activePlan || !canWrite) return;
    setIsApproving(true);
    setErrorMsg(null);
    try {
      const approved = await approveProcessPlanApi(activePlan.id, 'Approved in Process Planning Workspace');
      setActivePlan(approved);
      if (activeProject) {
        const updatedPlans = await fetchProjectProcessPlansApi(activeProject.id);
        setPlans(updatedPlans);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to approve plan');
    } finally {
      setIsApproving(false);
    }
  };

  if (!activeProject) {
    return (
      <div className="p-8 max-w-4xl mx-auto text-center space-y-3">
        <FolderOpen size={32} className="mx-auto text-[#64748B]" />
        <h2 className="text-lg font-bold">No Active Project Selected</h2>
        <p className="text-xs text-[#64748B]">Select a project with an inspected CAD part to generate a manufacturing process plan.</p>
        <button onClick={() => setActivePage('projects')} className="px-4 py-2 rounded bg-[#2563EB] text-white text-xs font-semibold">
          Go to Projects
        </button>
      </div>
    );
  }

  const selectedOp = activePlan?.operations.find((o) => o.operationId === selectedOpId) || activePlan?.operations[0] || null;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5 max-w-7xl mx-auto text-[#172033] dark:text-[#F0F4FA] font-mono">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#D9DFED] dark:border-[#1E2D45]">
        <div>
          <div className="text-[11px] uppercase tracking-wider text-[#2563EB] font-bold">
            Phase 5 · Manufacturing Process Planning & Optimization
          </div>
          <h1 className="text-xl font-bold mt-0.5">Process Planning · {activeProject.name}</h1>
          <p className="text-xs text-[#64748B]">
            Generate traceable operation sequences, machine & tool selections, cutting parameters, batch time, and trade-off optimizations.
          </p>
        </div>
        {plans.length > 0 && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-[#64748B]">Saved Plans:</span>
            <select
              aria-label="Select Saved Process Plan"
              value={activePlan?.id || ''}
              onChange={(e) => {
                const found = plans.find((p) => p.id === e.target.value) || null;
                setActivePlan(found);
                setSelectedOpId(found?.operations[0]?.operationId || null);
              }}
              className="px-2.5 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-white dark:bg-[#101A2B]"
            >
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fileName} · Rev {p.revisionNumber} ({p.approvalStatus})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="p-3 rounded bg-[#FEE2E2] text-[#991B1B] text-xs flex items-center gap-2">
          <AlertTriangle size={14} /> {errorMsg}
        </div>
      )}

      {/* Generator Controls */}
      <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
          <div>
            <label className="text-[10px] text-[#64748B] block mb-1">Inspected CAD Part</label>
            <select
              aria-label="CAD Part"
              value={selectedFileId}
              onChange={(e) => setSelectedFileId(e.target.value)}
              className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]"
            >
              {cadFiles.length === 0 && <option value="">No CAD files in project</option>}
              {cadFiles.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.originalFilename} ({f.formatCode})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] text-[#64748B] block mb-1">Material</label>
            <select
              aria-label="Process Material"
              value={selectedMaterialId}
              onChange={(e) => setSelectedMaterialId(e.target.value)}
              className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]"
            >
              <option value="">(None / Unverified)</option>
              {materialsList.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] text-[#64748B] block mb-1">Preferred Machine</label>
            <select
              aria-label="Preferred Machine"
              value={selectedMachineId}
              onChange={(e) => setSelectedMachineId(e.target.value)}
              className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]"
            >
              <option value="">Auto-Rank Best Machine</option>
              {machinesList.map((mc) => (
                <option key={mc.id} value={mc.id}>
                  {mc.manufacturer} {mc.model}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] text-[#64748B] block mb-1">Process</label>
            <select
              aria-label="Target Process"
              value={targetProcess}
              onChange={(e) => setTargetProcess(e.target.value as any)}
              className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]"
            >
              <option value="auto">Auto from CAD</option>
              <option value="2_axis_turning">2-Axis Turning</option>
              <option value="3_axis_milling">3-Axis Milling</option>
              <option value="turning_and_milling">Turn-Mill Combined</option>
            </select>
          </div>
          <div>
            <label className="text-[10px] text-[#64748B] block mb-1">Batch Profile</label>
            <select
              aria-label="Batch Profile"
              value={batchProfile}
              onChange={(e) => {
                const bp = e.target.value as any;
                setBatchProfile(bp);
                setCustomQuantity(bp === 'prototype' ? '1' : bp === 'small_batch' ? '10' : bp === 'medium_batch' ? '50' : '250');
              }}
              className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]"
            >
              <option value="prototype">Prototype (1)</option>
              <option value="small_batch">Small Batch (10)</option>
              <option value="medium_batch">Medium Batch (50)</option>
              <option value="large_batch">Large Batch (250)</option>
            </select>
          </div>
          <div>
            <label className="text-[10px] text-[#64748B] block mb-1">Quantity</label>
            <input
              type="number"
              min={1}
              value={customQuantity}
              onChange={(e) => setCustomQuantity(e.target.value)}
              className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236]"
            />
          </div>
        </div>

        {canWrite && (
          <div className="flex items-center gap-2">
            <button
              onClick={handleGenerate}
              disabled={isGenerating || !selectedFileId}
              className="px-4 py-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              {isGenerating ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              Generate Process Plan
            </button>
            <span className="text-[10px] text-[#64748B]">
              Note: Selected CAD file must have a completed Geometry Inspection first.
            </span>
          </div>
        )}
      </div>

      {activePlan && (
        <>
          {/* Summary KPI Strip & Actions */}
          <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-bold text-sm">{activePlan.fileName}</span>
                <span className="px-2 py-0.5 rounded bg-[#EFF6FF] text-[#2563EB] text-[10px] font-bold">
                  Rev {activePlan.revisionNumber}
                </span>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                    activePlan.approvalStatus === 'approved'
                      ? 'bg-[#D1FAE5] text-[#065F46]'
                      : 'bg-[#FEF3C7] text-[#92400E]'
                  }`}
                >
                  {activePlan.approvalStatus}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                {canWrite && activePlan.approvalStatus !== 'approved' && (
                  <button
                    onClick={handleApprove}
                    disabled={isApproving}
                    className="px-3 py-1 rounded bg-[#10B981] hover:bg-[#059669] text-white font-bold flex items-center gap-1"
                  >
                    <ShieldCheck size={13} /> Approve Plan
                  </button>
                )}
                <button
                  onClick={() => exportProcessPlanApi(activePlan.id, 'json').catch((e) => setErrorMsg(e.message))}
                  className="px-2.5 py-1 rounded border border-[#CBD5E1] dark:border-[#24344F] flex items-center gap-1"
                >
                  <Download size={12} /> JSON
                </button>
                <button
                  onClick={() => exportProcessPlanApi(activePlan.id, 'md').catch((e) => setErrorMsg(e.message))}
                  className="px-2.5 py-1 rounded border border-[#CBD5E1] dark:border-[#24344F] flex items-center gap-1"
                >
                  <Download size={12} /> Markdown
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                <span className="text-[10px] text-[#64748B] block">Recommended Stock</span>
                <span className="font-bold">{activePlan.recommendedStock?.stockForm}</span>
                <span className="text-[10px] text-[#64748B] block">
                  {activePlan.recommendedStock?.materialUtilizationPct != null
                    ? `${activePlan.recommendedStock.materialUtilizationPct}% utilization`
                    : '—'}
                </span>
              </div>
              <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                <span className="text-[10px] text-[#64748B] block">Primary Machine</span>
                <span className="font-bold">{activePlan.machineName || 'Unassigned'}</span>
                <span className="text-[10px] text-[#64748B] block">{activePlan.dependencyGraph?.setupGroups?.length || 1} setup(s)</span>
              </div>
              <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                <span className="text-[10px] text-[#64748B] block">Per-Part Time</span>
                <span className="font-bold">{activePlan.timeEstimate?.perPartTotalMin} min</span>
                <span className="text-[10px] text-[#64748B] block">
                  Cut: {activePlan.timeEstimate?.perPartMachiningMin}m · Setup: {activePlan.timeEstimate?.oneTimeSetupMin}m
                </span>
              </div>
              <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                <span className="text-[10px] text-[#64748B] block">Batch Total (Qty {activePlan.quantity})</span>
                <span className="font-bold">{activePlan.timeEstimate?.totalBatchHours} hrs</span>
                <span className="text-[10px] text-[#64748B] block">
                  Cut-only: {activePlan.timeEstimate?.theoreticalCuttingOnlyHours} hrs
                </span>
              </div>
            </div>

            {activePlan.missingInformation?.length > 0 && (
              <div className="p-2.5 rounded bg-[#FEF3C7] dark:bg-[#2E2212] text-[#92400E] dark:text-[#FDE68A] text-[11px] space-y-1">
                <div className="font-bold">Missing Engineering Information:</div>
                {activePlan.missingInformation.map((m, idx) => (
                  <div key={idx}>• {m}</div>
                ))}
              </div>
            )}
          </div>

          {/* Operations Sequence + Selected Operation Inspector */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-[#2563EB]">
                <span className="flex items-center gap-1.5">
                  <GitBranch size={14} /> Ordered Operations ({activePlan.operations.length})
                </span>
                <span className="text-[10px] text-[#059669]">
                  {activePlan.dependencyGraph?.valid ? 'DAG Sequence Valid' : 'Sequence Violation'}
                </span>
              </div>
              <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
                {activePlan.operations.map((op) => {
                  const isSel = selectedOp?.operationId === op.operationId;
                  return (
                    <button
                      key={op.operationId}
                      type="button"
                      onClick={() => setSelectedOpId(op.operationId)}
                      className={`w-full text-left p-2.5 rounded border transition text-xs space-y-1 ${
                        isSel
                          ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#17233B]'
                          : 'border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] hover:border-[#38BDF8]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold">
                          {op.sequenceOrder}. {op.operationType}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#E2E8F0] dark:bg-[#1E293B]">
                          Setup {op.setupNumber} · {op.estimatedCuttingMin}m cut
                        </span>
                      </div>
                      <div className="text-[10px] text-[#64748B] flex flex-wrap gap-3">
                        <span>Tool: {op.tool?.toolName || 'N/A'}</span>
                        {op.cuttingParameters?.spindleRpm && <span>S{op.cuttingParameters.spindleRpm} · F{op.cuttingParameters.tableFeedMmMin}</span>}
                        {op.dependsOn.length > 0 && <span>Deps: {op.dependsOn.join(', ')}</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-5 bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-3 text-xs">
              {selectedOp ? (
                <>
                  <div className="font-bold uppercase text-[#2563EB] flex items-center gap-1.5">
                    <Wrench size={14} /> Operation Detail · {selectedOp.operationId}
                  </div>
                  <div className="space-y-1">
                    <div className="font-bold text-sm">{selectedOp.operationType}</div>
                    <div className="text-[11px] text-[#64748B]">Workholding: {selectedOp.workholding}</div>
                    <div className="text-[11px] text-[#64748B]">Inspection: {selectedOp.inspectionRequirements}</div>
                  </div>
                  {selectedOp.tool && (
                    <div className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236] space-y-1 text-[11px]">
                      <div className="font-bold">Tool & Holder</div>
                      <div>{selectedOp.tool.rankingExplanation}</div>
                      {selectedOp.tool.holderName && <div className="text-[#64748B]">Holder: {selectedOp.tool.holderName}</div>}
                    </div>
                  )}
                  {selectedOp.parameterAlternatives?.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] uppercase text-[#64748B] font-bold">Cutting Parameter Alternatives</div>
                      {selectedOp.parameterAlternatives.map((alt: any, idx: number) => (
                        <div key={idx} className="p-2 rounded border border-[#E2E8F0] dark:border-[#24344F] text-[10px] space-y-0.5">
                          <div className="flex justify-between font-bold">
                            <span className="uppercase">{alt.strategy}</span>
                            <span>{alt.verificationStatus}</span>
                          </div>
                          {alt.spindleRpm ? (
                            <div>
                              Vc={alt.cuttingSpeedMMin} m/min · S={alt.spindleRpm} RPM · Vf={alt.tableFeedMmMin} mm/min · MRR={alt.mrrCm3Min} cm³/min · P={alt.requiredPowerKw}/{alt.availablePowerKw} kW
                            </div>
                          ) : (
                            <div className="text-[#64748B]">{alt.expectedEffect}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="text-[#64748B]">Select an operation to inspect its tooling and cutting parameters.</div>
              )}
            </div>
          </div>

          {/* Machine Rankings + Optimization Objectives */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-2.5">
              <div className="font-bold uppercase text-[#2563EB] flex items-center gap-1.5">
                <Factory size={14} /> Machine Suitability Ranking
              </div>
              <div className="space-y-2 max-h-[260px] overflow-y-auto pr-1">
                {activePlan.machineEvaluations.map((mc) => (
                  <div key={mc.machineId} className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold">{mc.machineName}</span>
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#E2E8F0] dark:bg-[#1E293B]">
                        {mc.status} · Score {mc.score}
                      </span>
                    </div>
                    <div className="text-[10px] text-[#64748B]">
                      {mc.disqualifiers.length > 0 ? mc.disqualifiers.join(' ') : mc.reasons.join(' ')}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-2.5">
              <div className="font-bold uppercase text-[#10B981] flex items-center gap-1.5">
                <Clock size={14} /> Multi-Objective Process Optimization
              </div>
              <div className="space-y-2 max-h-[260px] overflow-y-auto pr-1">
                {activePlan.optimizations.map((opt) => (
                  <div key={opt.objective} className="p-2.5 rounded bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-1">
                    <div className="flex items-center justify-between font-bold">
                      <span>{opt.label}</span>
                      <span className="text-[10px] text-[#64748B]">{opt.originalValue} → {opt.proposedValue}</span>
                    </div>
                    <div className="text-[10px] text-[#334155] dark:text-[#CBD5E1]">{opt.expectedBenefit}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
