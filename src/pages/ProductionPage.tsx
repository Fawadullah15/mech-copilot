import React, { useEffect, useState } from 'react';
import { Factory, Plus, CheckCircle2, Play, FileText, AlertTriangle, RefreshCw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { productionApi } from '../services/productionApi';
import { PageHeader } from '../components/ui/PageHeader';
import { DataTable, DataTableColumn } from '../components/ui/DataTable';
import { StatusPill } from '../components/ui/StatusPill';

export default function ProductionPage() {
  const { activeProject, authUser } = useApp();
  const canEdit = ['owner', 'administrator', 'engineer'].includes(String(authUser?.role || '').toLowerCase());

  const [jobs, setJobs] = useState<any[]>([]);
  const [selectedJob, setSelectedJob] = useState<any | null>(null);
  const [releaseCheck, setReleaseCheck] = useState<{ readyForRelease: boolean; blockers: string[]; warnings: string[] } | null>(null);
  const [perf, setPerf] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // New Job form
  const [showNewJob, setShowNewJob] = useState(false);
  const [batchQty, setBatchQty] = useState(10);
  const [priority, setPriority] = useState<'LOW' | 'NORMAL' | 'HIGH' | 'URGENT'>('NORMAL');

  // Execution log form
  const [execQtyDone, setExecQtyDone] = useState(1);
  const [execQtyRej, setExecQtyRej] = useState(0);
  const [execSetupMin, setExecSetupMin] = useState(20);
  const [execCycleMin, setExecCycleMin] = useState(15);
  const [execDocMarkdown, setExecDocMarkdown] = useState<string | null>(null);
  const [handoffPackets, setHandoffPackets] = useState<any[]>([]);
  const [selectedPacket, setSelectedPacket] = useState<any | null>(null);
  const [isPacketBusy, setIsPacketBusy] = useState(false);

  const loadHandoffPackets = async (projectId?: string) => {
    const pid = projectId || activeProject?.id;
    if (!pid) {
      setHandoffPackets([]);
      setSelectedPacket(null);
      return;
    }
    try {
      const res = await productionApi.listHandoffPackets(pid);
      setHandoffPackets(res.packets || []);
      setSelectedPacket((prev: any) => {
        if (prev) {
          const match = (res.packets || []).find((p: any) => p.id === prev.id);
          if (match) return match;
        }
        return (res.packets || [])[0] || null;
      });
    } catch {
      // ignore if project has no packets yet
    }
  };

  const loadJobs = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await productionApi.listJobs();
      setJobs(res.jobs || []);
      if (selectedJob) {
        await selectJob(selectedJob.id);
      } else if (res.jobs?.length > 0) {
        await selectJob(res.jobs[0].id);
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load manufacturing jobs');
    } finally {
      setLoading(false);
    }
  };

  const selectJob = async (jobId: string) => {
    try {
      const [detail, rel, pf] = await Promise.all([
        productionApi.getJob(jobId),
        productionApi.checkReleaseBlockers(jobId),
        productionApi.getJobPerformance(jobId).catch(() => null),
      ]);
      setSelectedJob(detail);
      setReleaseCheck(rel);
      setPerf(pf);
    } catch (e: any) {
      setError(e?.message || 'Failed to load job details');
    }
  };

  useEffect(() => {
    loadJobs();
  }, []);

  useEffect(() => {
    loadHandoffPackets(activeProject?.id);
  }, [activeProject?.id]);

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject) {
      setError('Select or open an Engineering Project first to create a manufacturing job.');
      return;
    }
    setError(null);
    try {
      const created = await productionApi.createJob({
        projectId: activeProject.id,
        materialId: activeProject.parameters?.materialId || 'aisi-4140',
        batchQuantity: batchQty,
        priority,
      });
      setShowNewJob(false);
      setFeedback(`Created job ${created.job_number} in DRAFT status.`);
      await loadJobs();
      await selectJob(created.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to create job');
    }
  };

  const handleCreateDraftRouting = async () => {
    if (!selectedJob) return;
    setError(null);
    try {
      await productionApi.createDraftRouting(selectedJob.id, {});
      setFeedback('Generated DRAFT production routing & operation cards.');
      await selectJob(selectedJob.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to create routing');
    }
  };

  const handleApproveRouting = async (routingId: string) => {
    if (!selectedJob) return;
    setError(null);
    try {
      await productionApi.approveRouting(routingId);
      setFeedback('Production routing approved by engineer.');
      await selectJob(selectedJob.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to approve routing');
    }
  };

  const handleTransition = async (newStatus: string) => {
    if (!selectedJob) return;
    setError(null);
    try {
      await productionApi.transitionJob(selectedJob.id, newStatus, undefined, selectedJob.optimistic_version);
      setFeedback(`Job ${selectedJob.job_number} transitioned to ${newStatus}.`);
      await loadJobs();
    } catch (err: any) {
      setError(err?.message || 'Status transition rejected');
    }
  };

  const handleRecordExecution = async (opId: string) => {
    if (!selectedJob) return;
    setError(null);
    try {
      await productionApi.recordExecution({
        jobId: selectedJob.id,
        operationCardId: opId,
        operatorUserId: authUser?.id || 'operator',
        status: 'COMPLETED',
        actualStartAt: new Date(Date.now() - execCycleMin * 60000).toISOString(),
        actualFinishAt: new Date().toISOString(),
        qtyStarted: execQtyDone + execQtyRej,
        qtyCompleted: execQtyDone,
        qtyRejected: execQtyRej,
        recordedSetupTimeMin: execSetupMin,
        recordedCycleTimeMin: execCycleMin,
      });
      setFeedback('Production execution log recorded.');
      await selectJob(selectedJob.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to record execution');
    }
  };

  const handleGenerateTraveler = async () => {
    if (!selectedJob) return;
    setError(null);
    try {
      const doc = await productionApi.generateDocument(selectedJob.id, 'JOB_TRAVELER');
      setExecDocMarkdown(doc.content_markdown);
      setFeedback(`Generated ${doc.title} (${doc.status}).`);
    } catch (err: any) {
      setError(err?.message || 'Failed to generate job traveler');
    }
  };

  const columns: DataTableColumn<any>[] = [
    { key: 'job_number', header: 'Job #', sortValue: (r) => r.job_number, render: (r) => <span className="font-mono font-semibold text-slate-900">{r.job_number}</span> },
    { key: 'status', header: 'Status', sortValue: (r) => r.status, render: (r) => <StatusPill status={r.status} /> },
    { key: 'batch_quantity', header: 'Qty', align: 'right', sortValue: (r) => r.batch_quantity, render: (r) => <span className="font-mono">{r.batch_quantity}</span> },
    { key: 'priority', header: 'Priority', render: (r) => <StatusPill status={r.priority} /> },
    { key: 'component_revision', header: 'Rev', render: (r) => <span className="font-mono text-slate-600">{r.component_revision || 'Rev A'}</span> },
  ];

  const counts = {
    total: jobs.length,
    active: jobs.filter((j) => ['RELEASED', 'IN_PROGRESS', 'PARTIALLY_COMPLETED'].includes(j.status)).length,
    hold: jobs.filter((j) => j.status === 'ON_HOLD').length,
    completed: jobs.filter((j) => j.status === 'COMPLETED').length,
  };

  return (
    <div className="p-4 lg:p-6 max-w-[1600px] mx-auto space-y-4">
      <PageHeader
        eyebrow="Manufacturing Execution & Routing"
        title="Production Operations"
        subtitle="Manage manufacturing jobs, draft/approved routings, operation cards, operator execution logs, and material traceability."
        actions={
          <>
            <button
              type="button"
              onClick={loadJobs}
              className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <RefreshCw size={13} /> Refresh
            </button>
            {canEdit && (
              <button
                type="button"
                onClick={() => setShowNewJob(!showNewJob)}
                className="h-8 px-3 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 inline-flex items-center gap-1.5"
              >
                <Plus size={13} /> New Manufacturing Job
              </button>
            )}
          </>
        }
      />

      {error && <div className="px-3 py-2 rounded border border-rose-200 bg-rose-50 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="px-3 py-2 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">{feedback}</div>}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total Jobs', value: counts.total },
          { label: 'Active / Released', value: counts.active },
          { label: 'On Hold', value: counts.hold },
          { label: 'Completed', value: counts.completed },
        ].map((k) => (
          <div key={k.label} className="bg-white border border-slate-200 rounded-md px-3 py-2.5">
            <div className="text-[11px] text-slate-500 font-medium">{k.label}</div>
            <div className="text-lg font-mono font-semibold text-slate-900 mt-0.5">{k.value}</div>
          </div>
        ))}
      </div>

      {showNewJob && (
        <form onSubmit={handleCreateJob} className="bg-white border border-slate-200 rounded-md p-4 flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">Active Project</label>
            <div className="h-8 px-2.5 rounded border border-slate-200 bg-slate-50 text-xs flex items-center text-slate-700">
              {activeProject?.name || 'No project selected'}
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">Batch Quantity</label>
            <input
              type="number"
              min={1}
              value={batchQty}
              onChange={(e) => setBatchQty(Number(e.target.value))}
              className="h-8 w-28 px-2.5 rounded border border-slate-200 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">Priority</label>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as any)}
              className="h-8 px-2.5 rounded border border-slate-200 text-xs bg-white"
            >
              <option value="LOW">LOW</option>
              <option value="NORMAL">NORMAL</option>
              <option value="HIGH">HIGH</option>
              <option value="URGENT">URGENT</option>
            </select>
          </div>
          <button type="submit" className="h-8 px-4 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700">
            Create Draft Job
          </button>
        </form>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-5">
          {loading ? (
            <div className="bg-white border border-slate-200 rounded-md p-6 text-xs text-slate-500">Loading manufacturing jobs...</div>
          ) : (
            <DataTable
              rows={jobs}
              columns={columns}
              rowKey={(r) => r.id}
              selectedKey={selectedJob?.id}
              onRowClick={(r) => selectJob(r.id)}
              searchPlaceholder="Search job #, status, rev..."
              emptyTitle="No manufacturing jobs recorded"
              emptyDescription="Create a draft manufacturing job from an active engineering project."
            />
          )}
        </div>

        <div className="xl:col-span-7 space-y-4">
          {!selectedJob ? (
            <div className="bg-white border border-slate-200 rounded-md p-8 text-center text-xs text-slate-500">
              Select a manufacturing job to inspect routing, release blockers, execution logs, and traceability.
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-md p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
                <div>
                  <div className="flex items-center gap-2">
                    <Factory size={16} className="text-blue-600" />
                    <span className="font-mono font-semibold text-sm text-slate-900">{selectedJob.job_number}</span>
                    <StatusPill status={selectedJob.status} />
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                    Project: {selectedJob.project_id} · Rev: {selectedJob.component_revision || 'Rev A'} · Batch Qty: {selectedJob.batch_quantity}
                  </div>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedJob.status === 'DRAFT' && (
                      <button onClick={() => handleTransition('ENGINEERING_REVIEW')} className="h-7 px-2.5 rounded border border-slate-200 text-[11px] font-medium hover:bg-slate-50">
                        Submit Review
                      </button>
                    )}
                    {selectedJob.status === 'ENGINEERING_REVIEW' && (
                      <button onClick={() => handleTransition('READY_FOR_PLANNING')} className="h-7 px-2.5 rounded border border-slate-200 text-[11px] font-medium hover:bg-slate-50">
                        Ready for Planning
                      </button>
                    )}
                    {selectedJob.status === 'READY_FOR_PLANNING' && (
                      <button onClick={() => handleTransition('PLANNED')} className="h-7 px-2.5 rounded border border-slate-200 text-[11px] font-medium hover:bg-slate-50">
                        Mark Planned
                      </button>
                    )}
                    {selectedJob.status === 'PLANNED' && (
                      <button onClick={() => handleTransition('RELEASED')} className="h-7 px-2.5 rounded bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-700 inline-flex items-center gap-1">
                        <CheckCircle2 size={12} /> Release Job
                      </button>
                    )}
                    <button onClick={handleGenerateTraveler} className="h-7 px-2.5 rounded border border-slate-200 text-[11px] font-medium hover:bg-slate-50 inline-flex items-center gap-1">
                      <FileText size={12} /> Job Traveler
                    </button>
                  </div>
                )}
              </div>

              {/* Release Blockers */}
              {releaseCheck && (
                <div className={`p-3 rounded border text-xs ${releaseCheck.readyForRelease ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900' : 'bg-amber-50/70 border-amber-200 text-amber-900'}`}>
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle size={13} />
                    {releaseCheck.readyForRelease ? 'Ready for Production Release' : `Release Blockers (${releaseCheck.blockers.length})`}
                  </div>
                  {releaseCheck.blockers.length > 0 && (
                    <ul className="list-disc pl-5 mt-1 space-y-0.5 text-[11px]">
                      {releaseCheck.blockers.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Routing & Operation Cards */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold text-slate-800 uppercase tracking-wider">Production Routing & Operation Cards</h3>
                  {canEdit && (
                    <div className="flex gap-1.5">
                      <button onClick={handleCreateDraftRouting} className="h-7 px-2.5 rounded border border-slate-200 text-[11px] font-medium hover:bg-slate-50">
                        + Draft Routing
                      </button>
                      {selectedJob.routings?.[0]?.status === 'DRAFT' && (
                        <button
                          onClick={() => handleApproveRouting(selectedJob.routings[0].id)}
                          className="h-7 px-2.5 rounded bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700"
                        >
                          Approve Routing
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {selectedJob.operations?.length === 0 ? (
                  <p className="text-xs text-slate-500">No operation cards generated yet.</p>
                ) : (
                  <div className="space-y-2">
                    {selectedJob.operations.map((op: any) => (
                      <div key={op.id} className="p-2.5 rounded border border-slate-200 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-slate-900">{op.operation_number}</span>
                            <span className="text-xs font-medium text-slate-800">{op.title}</span>
                            <StatusPill status={op.status} />
                            {op.stale_flag ? <StatusPill status="STALE" /> : null}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                            Type: {op.operation_type} · Setup: {op.expected_setup_time_min ?? '—'}m · Cycle: {op.expected_cycle_time_min ?? '—'}m · Provenance: {op.cutting_params_provenance}
                          </div>
                        </div>
                        {canEdit && ['RELEASED', 'IN_PROGRESS', 'PARTIALLY_COMPLETED'].includes(selectedJob.status) && (
                          <button
                            onClick={() => handleRecordExecution(op.id)}
                            className="h-7 px-2.5 rounded bg-slate-900 text-white text-[11px] font-medium hover:bg-slate-800 inline-flex items-center gap-1"
                          >
                            <Play size={11} /> Log Completion ({execQtyDone} pcs)
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Execution Log Quick Inputs */}
              {canEdit && (
                <div className="p-3 rounded border border-slate-200 bg-slate-50 grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[10px] font-mono text-slate-500">Completed Qty</label>
                    <input type="number" min={0} value={execQtyDone} onChange={(e) => setExecQtyDone(Number(e.target.value))} className="w-full h-7 px-2 text-xs font-mono border border-slate-200 rounded bg-white" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono text-slate-500">Rejected Qty</label>
                    <input type="number" min={0} value={execQtyRej} onChange={(e) => setExecQtyRej(Number(e.target.value))} className="w-full h-7 px-2 text-xs font-mono border border-slate-200 rounded bg-white" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono text-slate-500">Setup (min)</label>
                    <input type="number" min={0} value={execSetupMin} onChange={(e) => setExecSetupMin(Number(e.target.value))} className="w-full h-7 px-2 text-xs font-mono border border-slate-200 rounded bg-white" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono text-slate-500">Cycle (min)</label>
                    <input type="number" min={0} value={execCycleMin} onChange={(e) => setExecCycleMin(Number(e.target.value))} className="w-full h-7 px-2 text-xs font-mono border border-slate-200 rounded bg-white" />
                  </div>
                </div>
              )}

              {/* Performance Summary */}
              {perf && (
                <div className="p-3 rounded border border-slate-200 bg-white">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-semibold text-slate-800">Actual vs Estimated Performance</span>
                    <StatusPill status={perf.verificationStatus} />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                    <div>Completed: {perf.performanceMetrics?.actualCompleted}/{perf.performanceMetrics?.batchQuantity}</div>
                    <div>Scrap: {perf.performanceMetrics?.scrapRatePct}%</div>
                    <div>Est Cost: {perf.estimated?.totalBatchCost ?? 'N/A'}</div>
                    <div>Actual Cost: {perf.actual?.totalBatchCost ?? 'INCOMPLETE'}</div>
                  </div>
                </div>
              )}

              {execDocMarkdown && (
                <pre className="p-3 rounded border border-slate-200 bg-slate-50 text-[11px] font-mono whitespace-pre-wrap max-h-64 overflow-y-auto">
                  {execDocMarkdown}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Prompt 23: Project-Level Manufacturing Handoff Packet */}
      <div className="bg-white rounded border border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Manufacturing Handoff Packets {activeProject ? `· ${activeProject.name}` : ''}
            </h2>
            <p className="text-xs text-slate-500">
              Links engineering calculations, CAD/CAM & kinematics, manufacturing resources, process plan, production job, quality & cost evidence.
            </p>
          </div>
          {canEdit && activeProject && (
            <button
              type="button"
              disabled={isPacketBusy}
              onClick={async () => {
                setIsPacketBusy(true);
                setError(null);
                try {
                  const res = await productionApi.createHandoffPacket({
                    projectId: activeProject.id,
                    jobId: selectedJob?.id,
                  });
                  setFeedback(`Created ${res.packet.packetNumber} (${res.packet.status}).`);
                  await loadHandoffPackets(activeProject.id);
                  setSelectedPacket(res.packet);
                } catch (err: any) {
                  setError(err?.message || 'Failed to create handoff packet');
                } finally {
                  setIsPacketBusy(false);
                }
              }}
              className="px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-medium flex items-center gap-1.5"
            >
              <Plus size={14} /> Create Handoff Packet
            </button>
          )}
        </div>

        {!activeProject ? (
          <div className="text-xs text-slate-500">Select an engineering project to inspect or create its Manufacturing Handoff Packet.</div>
        ) : handoffPackets.length === 0 ? (
          <div className="text-xs text-slate-500">No manufacturing handoff packets created for this project yet.</div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {handoffPackets.map((pkt) => (
                <button
                  key={pkt.id}
                  type="button"
                  onClick={() => setSelectedPacket(pkt)}
                  className={`px-3 py-1.5 rounded border text-xs font-mono ${
                    selectedPacket?.id === pkt.id
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-800 font-semibold'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {pkt.packetNumber} · {pkt.status}
                </button>
              ))}
            </div>

            {selectedPacket && (
              <div className="p-3 rounded border border-slate-200 bg-slate-50 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-slate-900">{selectedPacket.title}</span>
                    <span className="ml-2 text-slate-500">
                      Project Rev {selectedPacket.projectRevision} · Packet Rev {selectedPacket.packetRevision}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusPill status={selectedPacket.status} />
                    {canEdit && selectedPacket.status === 'READY_FOR_REVIEW' && (
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          try {
                            const res = await productionApi.approveHandoffPacket(selectedPacket.id);
                            setSelectedPacket(res.packet);
                            setFeedback(`Approved ${res.packet.packetNumber}.`);
                            await loadHandoffPackets(activeProject.id);
                          } catch (err: any) {
                            setError(err?.message || 'Approval blocked');
                          }
                        }}
                        className="px-2.5 py-1 rounded bg-emerald-600 text-white font-medium"
                      >
                        Approve Packet
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        setError(null);
                        try {
                          const res = await productionApi.generateHandoffPacketReport(selectedPacket.id);
                          setSelectedPacket(res.packet);
                        } catch (err: any) {
                          setError(err?.message || 'Failed to generate packet report');
                        }
                      }}
                      className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 font-medium"
                    >
                      Generate Report
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono text-[11px]">
                  <div className="p-2 rounded bg-white border border-slate-200">
                    <div className="text-slate-400">Engineering</div>
                    <div className="font-semibold">{selectedPacket.engineeringEvidence?.reviewStatus || 'MISSING'}</div>
                  </div>
                  <div className="p-2 rounded bg-white border border-slate-200">
                    <div className="text-slate-400">CAD/CAM</div>
                    <div className="font-semibold">{selectedPacket.cadCamEvidence?.parsingStatus || 'MISSING'}</div>
                  </div>
                  <div className="p-2 rounded bg-white border border-slate-200">
                    <div className="text-slate-400">Resources</div>
                    <div className="font-semibold">
                      {selectedPacket.resourcesEvidence?.machine ? 'Machine OK' : 'No Machine'}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-white border border-slate-200">
                    <div className="text-slate-400">Process Plan</div>
                    <div className="font-semibold">{selectedPacket.processPlanEvidence?.status || 'MISSING'}</div>
                  </div>
                  <div className="p-2 rounded bg-white border border-slate-200">
                    <div className="text-slate-400">Production Job</div>
                    <div className="font-semibold">{selectedPacket.productionEvidence?.status || 'NONE'}</div>
                  </div>
                  <div className="p-2 rounded bg-white border border-slate-200">
                    <div className="text-slate-400">Cost Basis</div>
                    <div className="font-semibold">{selectedPacket.costEvidence?.incomplete ? 'INCOMPLETE' : 'COMPLETE'}</div>
                  </div>
                </div>

                {selectedPacket.blockers?.length > 0 && (
                  <div className="p-2 rounded bg-rose-50 border border-rose-200 text-rose-700 space-y-0.5">
                    <div className="font-bold">Mandatory Blockers ({selectedPacket.blockers.length})</div>
                    {selectedPacket.blockers.map((b: string, i: number) => (
                      <div key={i}>• {b}</div>
                    ))}
                  </div>
                )}

                {selectedPacket.reportMarkdown && (
                  <pre className="p-3 rounded border border-slate-200 bg-white text-[11px] font-mono whitespace-pre-wrap max-h-64 overflow-y-auto">
                    {selectedPacket.reportMarkdown}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
