import React, { useEffect, useState } from 'react';
import { Wrench, Plus, RefreshCw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { fetchMachinesApi, fetchCuttingToolsApi } from '../services/resourceApi';
import { productionApi } from '../services/productionApi';
import { PageHeader } from '../components/ui/PageHeader';
import { StatusPill } from '../components/ui/StatusPill';

export default function MaintenancePage() {
  const { authUser } = useApp();
  const canEdit = ['owner', 'administrator', 'engineer'].includes(String(authUser?.role || '').toLowerCase());

  const [machines, setMachines] = useState<any[]>([]);
  const [tools, setTools] = useState<any[]>([]);
  const [selectedMachineId, setSelectedMachineId] = useState('');
  const [selectedToolId, setSelectedToolId] = useState('');
  const [maintHistory, setMaintHistory] = useState<any | null>(null);
  const [toolSummary, setToolSummary] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [maintTitle, setMaintTitle] = useState('Spindle Runout & Calibration Check');
  const [maintType, setMaintType] = useState<'CALIBRATION' | 'PREVENTIVE' | 'WORK_ORDER' | 'DOWNTIME'>('CALIBRATION');
  const [maintDowntime, setMaintDowntime] = useState(15);
  const [usageMin, setUsageMin] = useState(45);

  const loadAll = async () => {
    setError(null);
    try {
      const [mList, tList] = await Promise.all([fetchMachinesApi(), fetchCuttingToolsApi()]);
      setMachines(mList);
      setTools(tList);
      const mId = selectedMachineId || mList[0]?.id || '';
      const tId = selectedToolId || tList[0]?.id || '';
      setSelectedMachineId(mId);
      setSelectedToolId(tId);
      if (mId) setMaintHistory(await productionApi.getMachineMaintenance(mId));
      if (tId) setToolSummary(await productionApi.getToolLife(tId));
    } catch (e: any) {
      setError(e?.message || 'Failed to load maintenance & tooling records');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleLogMaintenance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMachineId) return;
    setError(null);
    try {
      await productionApi.recordMaintenance({
        machineId: selectedMachineId,
        recordType: maintType,
        title: maintTitle,
        downtimeMin: maintDowntime,
        calibrationStatus: 'PASS',
        completedAt: new Date().toISOString(),
      });
      setFeedback('Maintenance log recorded.');
      setMaintHistory(await productionApi.getMachineMaintenance(selectedMachineId));
    } catch (err: any) {
      setError(err?.message || 'Failed to record maintenance');
    }
  };

  const handleLogToolUsage = async () => {
    if (!selectedToolId) return;
    setError(null);
    try {
      await productionApi.recordToolUsage({
        toolId: selectedToolId,
        machineId: selectedMachineId || null,
        eventType: 'USAGE',
        usageMinutes: usageMin,
        estimatedToolLifeMin: 240,
      });
      setFeedback('Tool usage recorded.');
      setToolSummary(await productionApi.getToolLife(selectedToolId));
    } catch (err: any) {
      setError(err?.message || 'Failed to record tool usage');
    }
  };

  return (
    <div className="p-4 lg:p-6 max-w-[1600px] mx-auto space-y-4">
      <PageHeader
        eyebrow="Asset Reliability & Tool Life"
        title="Machine Maintenance & Tooling History"
        subtitle="Preventive maintenance schedules, calibration logs, downtime history, and recorded cutting tool usage vs estimated life."
        actions={
          <button onClick={loadAll} className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1">
            <RefreshCw size={13} /> Refresh
          </button>
        }
      />

      {error && <div className="px-3 py-2 rounded border border-rose-200 bg-rose-50 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="px-3 py-2 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">{feedback}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Machine Maintenance */}
        <div className="bg-white border border-slate-200 rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Wrench size={15} className="text-blue-600" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-800">Machine Maintenance & Calibration</h2>
            </div>
            <select
              value={selectedMachineId}
              onChange={async (e) => {
                setSelectedMachineId(e.target.value);
                if (e.target.value) setMaintHistory(await productionApi.getMachineMaintenance(e.target.value));
              }}
              className="h-7 px-2 rounded border border-slate-200 text-xs bg-white"
            >
              {machines.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.manufacturer} {m.model}
                </option>
              ))}
            </select>
          </div>

          {canEdit && (
            <form onSubmit={handleLogMaintenance} className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-2.5 rounded border border-slate-200 bg-slate-50 items-end">
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-mono text-slate-500">Task / Title</label>
                <input value={maintTitle} onChange={(e) => setMaintTitle(e.target.value)} className="w-full h-7 px-2 rounded border border-slate-200 text-xs bg-white" required />
              </div>
              <div>
                <label className="block text-[10px] font-mono text-slate-500">Type</label>
                <select value={maintType} onChange={(e) => setMaintType(e.target.value as any)} className="w-full h-7 px-2 rounded border border-slate-200 text-xs bg-white">
                  <option value="CALIBRATION">CALIBRATION</option>
                  <option value="PREVENTIVE">PREVENTIVE</option>
                  <option value="WORK_ORDER">WORK_ORDER</option>
                  <option value="DOWNTIME">DOWNTIME</option>
                </select>
              </div>
              <button type="submit" className="h-7 px-3 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 inline-flex items-center justify-center gap-1">
                <Plus size={12} /> Log ({maintDowntime}m)
              </button>
            </form>
          )}

          {maintHistory && (
            <div className="space-y-2">
              <div className="text-[11px] text-slate-500 font-mono">
                Records: {maintHistory.recordCount} · Total Downtime: {maintHistory.totalDowntimeMin} min · Telemetry: NOT CONNECTED
              </div>
              {(maintHistory.records || []).slice(0, 8).map((r: any) => (
                <div key={r.id} className="p-2 rounded border border-slate-200 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-medium text-slate-900">{r.title}</span>
                    <div className="text-[11px] text-slate-500 font-mono">{r.record_type} · {r.downtime_min} min</div>
                  </div>
                  <StatusPill status={r.status} />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Cutting Tool Usage & Life */}
        <div className="bg-white border border-slate-200 rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-800">Cutting Tool Usage & Life</h2>
            <select
              value={selectedToolId}
              onChange={async (e) => {
                setSelectedToolId(e.target.value);
                if (e.target.value) setToolSummary(await productionApi.getToolLife(e.target.value));
              }}
              className="h-7 px-2 rounded border border-slate-200 text-xs bg-white max-w-[220px]"
            >
              {tools.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.manufacturer} {t.toolCode}
                </option>
              ))}
            </select>
          </div>

          {canEdit && (
            <div className="flex items-end gap-2 p-2.5 rounded border border-slate-200 bg-slate-50">
              <div>
                <label className="block text-[10px] font-mono text-slate-500">Usage Minutes</label>
                <input type="number" min={1} value={usageMin} onChange={(e) => setUsageMin(Number(e.target.value))} className="h-7 w-28 px-2 rounded border border-slate-200 text-xs font-mono bg-white" />
              </div>
              <button onClick={handleLogToolUsage} className="h-7 px-3 rounded bg-slate-900 text-white text-xs font-medium hover:bg-slate-800">
                + Record Tool Usage
              </button>
            </div>
          )}

          {toolSummary && (
            <div className="space-y-2">
              <div className="grid grid-cols-3 gap-2 text-xs font-mono bg-slate-50 p-2 rounded border border-slate-200">
                <div>Used: {toolSummary.totalRecordedUsageMin}m</div>
                <div>Est Life: {toolSummary.estimatedToolLifeMin ?? 'N/A'}m</div>
                <div>Failures: {toolSummary.failures}</div>
              </div>
              {(toolSummary.records || []).slice(0, 8).map((r: any) => (
                <div key={r.id} className="p-2 rounded border border-slate-200 flex items-center justify-between text-xs">
                  <span className="font-mono">{r.event_type} · {r.usage_minutes} min</span>
                  <span className="text-[11px] text-slate-500 font-mono">{String(r.recorded_at).slice(0, 10)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
