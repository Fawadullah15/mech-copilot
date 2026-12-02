import React, { useEffect, useState } from 'react';
import { ShieldCheck, AlertOctagon, Plus, RefreshCw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { productionApi } from '../services/productionApi';
import { PageHeader } from '../components/ui/PageHeader';
import { DataTable, DataTableColumn } from '../components/ui/DataTable';
import { StatusPill } from '../components/ui/StatusPill';

export default function QualityPage() {
  const { authUser } = useApp();
  const canInspect = ['owner', 'administrator', 'engineer'].includes(String(authUser?.role || '').toLowerCase());

  const [jobs, setJobs] = useState<any[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [quality, setQuality] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Inspection entry state
  const [inspType, setInspType] = useState<'FAI' | 'IN_PROCESS' | 'FINAL'>('FINAL');
  const [charName, setCharName] = useState('Journal Diameter Ø45');
  const [nominal, setNominal] = useState(45.0);
  const [tolPlus, setTolPlus] = useState(0.02);
  const [tolMinus, setTolMinus] = useState(0.02);
  const [measured, setMeasured] = useState<string>('45.008');
  const [calStatus, setCalStatus] = useState<'VALID' | 'EXPIRED' | 'UNKNOWN'>('VALID');

  const loadData = async (targetJobId?: string) => {
    setError(null);
    try {
      const res = await productionApi.listJobs();
      setJobs(res.jobs || []);
      const jId = targetJobId || selectedJobId || res.jobs?.[0]?.id || '';
      setSelectedJobId(jId);
      if (jId) {
        const q = await productionApi.getJobQuality(jId);
        setQuality(q);
      } else {
        setQuality(null);
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load quality records');
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleRecordMeasurement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedJobId) return;
    setError(null);
    try {
      const val = measured.trim() === '' ? null : Number(measured);
      const rec = await productionApi.recordInspection({
        jobId: selectedJobId,
        inspectionType: inspType,
        characteristicName: charName,
        nominalValue: nominal,
        tolerancePlus: tolPlus,
        toleranceMinus: tolMinus,
        measuredValue: val,
        unit: 'mm',
        instrumentCalibrationStatus: calStatus,
      });
      setFeedback(`Recorded ${inspType} inspection "${rec.characteristic_name}" -> ${rec.result_status}`);
      await loadData(selectedJobId);
    } catch (err: any) {
      setError(err?.message || 'Failed to record measurement');
    }
  };

  const handleCreateNcr = async (rec: any) => {
    setError(null);
    try {
      const ncr = await productionApi.createNcr({
        jobId: selectedJobId,
        inspectionRecordId: rec.id,
        failedCharacteristic: `${rec.characteristic_name} (Measured: ${rec.measured_value} ${rec.unit})`,
        severity: 'MAJOR',
        containmentAction: 'Quarantined affected batch pending MRB',
        disposition: 'REWORK',
      });
      setFeedback(`Created NCR ${ncr.ncr_number}`);
      await loadData(selectedJobId);
    } catch (err: any) {
      setError(err?.message || 'Failed to create NCR');
    }
  };

  const handleCloseNcr = async (ncrId: string) => {
    setError(null);
    try {
      await productionApi.updateNcr(ncrId, {
        rootCause: 'Verified corrective action',
        correctiveAction: 'Tooling & offset recalibrated',
        status: 'CLOSED',
      });
      setFeedback('NCR verified and closed.');
      await loadData(selectedJobId);
    } catch (err: any) {
      setError(err?.message || 'Failed to close NCR');
    }
  };

  const inspCols: DataTableColumn<any>[] = [
    { key: 'inspection_type', header: 'Type', render: (r) => <StatusPill status={r.inspection_type} /> },
    { key: 'characteristic_name', header: 'Characteristic', render: (r) => <span className="font-medium text-slate-900">{r.characteristic_name}</span> },
    {
      key: 'spec',
      header: 'Nominal / Tol',
      render: (r) => <span className="font-mono text-[11px]">{r.nominal_value ?? '—'} (+{r.tolerance_plus ?? '—'}/-{r.tolerance_minus ?? '—'}) {r.unit}</span>,
    },
    {
      key: 'measured_value',
      header: 'Measured',
      align: 'right',
      render: (r) => <span className="font-mono font-semibold">{r.measured_value != null ? `${r.measured_value} ${r.unit}` : 'NOT MEASURED'}</span>,
    },
    { key: 'instrument_calibration_status', header: 'Cal', render: (r) => <StatusPill status={r.instrument_calibration_status} /> },
    { key: 'result_status', header: 'Result', render: (r) => <StatusPill status={r.result_status} /> },
    {
      key: 'actions',
      header: '',
      render: (r) =>
        canInspect && r.result_status === 'FAIL' ? (
          <button onClick={() => handleCreateNcr(r)} className="h-6 px-2 rounded bg-rose-600 text-white text-[10px] font-medium hover:bg-rose-700">
            Raise NCR
          </button>
        ) : null,
    },
  ];

  return (
    <div className="p-4 lg:p-6 max-w-[1600px] mx-auto space-y-4">
      <PageHeader
        eyebrow="Quality Management & Nonconformance"
        title="Quality Inspections & NCR / CAPA"
        subtitle="FAI, in-process, and final dimensional checks with calibration tracking, missing-evidence guards, and NCR dispositions."
        actions={
          <div className="flex items-center gap-2">
            <select
              value={selectedJobId}
              onChange={(e) => loadData(e.target.value)}
              className="h-8 px-2.5 rounded border border-slate-200 bg-white text-xs font-mono"
            >
              {jobs.length === 0 && <option value="">No Manufacturing Jobs</option>}
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.job_number} ({j.status})
                </option>
              ))}
            </select>
            <button onClick={() => loadData(selectedJobId)} className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1">
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        }
      />

      {error && <div className="px-3 py-2 rounded border border-rose-200 bg-rose-50 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="px-3 py-2 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">{feedback}</div>}

      {quality && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="bg-white border border-slate-200 rounded-md px-3 py-2.5">
            <div className="text-[11px] text-slate-500">Overall Gate</div>
            <div className="mt-1"><StatusPill status={quality.overallStatus} /></div>
          </div>
          <div className="bg-white border border-slate-200 rounded-md px-3 py-2.5">
            <div className="text-[11px] text-slate-500">Passed</div>
            <div className="text-lg font-mono font-semibold text-emerald-700">{quality.counts.passed}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-md px-3 py-2.5">
            <div className="text-[11px] text-slate-500">Failed</div>
            <div className="text-lg font-mono font-semibold text-rose-700">{quality.counts.failed}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-md px-3 py-2.5">
            <div className="text-[11px] text-slate-500">Missing Evidence</div>
            <div className="text-lg font-mono font-semibold text-amber-700">{quality.counts.missingEvidence}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-md px-3 py-2.5">
            <div className="text-[11px] text-slate-500">Open NCRs</div>
            <div className="text-lg font-mono font-semibold text-slate-900">{quality.counts.openNcrs}</div>
          </div>
        </div>
      )}

      {canInspect && selectedJobId && (
        <form onSubmit={handleRecordMeasurement} className="bg-white border border-slate-200 rounded-md p-4 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 items-end">
          <div>
            <label className="block text-[10px] font-mono text-slate-500 mb-1">Type</label>
            <select value={inspType} onChange={(e) => setInspType(e.target.value as any)} className="w-full h-8 px-2 border border-slate-200 rounded text-xs bg-white">
              <option value="FAI">FAI</option>
              <option value="IN_PROCESS">IN_PROCESS</option>
              <option value="FINAL">FINAL</option>
            </select>
          </div>
          <div className="col-span-2 sm:col-span-2">
            <label className="block text-[10px] font-mono text-slate-500 mb-1">Characteristic</label>
            <input value={charName} onChange={(e) => setCharName(e.target.value)} className="w-full h-8 px-2 border border-slate-200 rounded text-xs" required />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-slate-500 mb-1">Nominal (mm)</label>
            <input type="number" step="0.001" value={nominal} onChange={(e) => setNominal(Number(e.target.value))} className="w-full h-8 px-2 border border-slate-200 rounded text-xs font-mono" />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-slate-500 mb-1">±Tol (mm)</label>
            <input type="number" step="0.001" value={tolPlus} onChange={(e) => { setTolPlus(Number(e.target.value)); setTolMinus(Number(e.target.value)); }} className="w-full h-8 px-2 border border-slate-200 rounded text-xs font-mono" />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-slate-500 mb-1">Measured (blank=missing)</label>
            <input type="text" value={measured} onChange={(e) => setMeasured(e.target.value)} className="w-full h-8 px-2 border border-slate-200 rounded text-xs font-mono" />
          </div>
          <button type="submit" className="h-8 px-3 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 inline-flex items-center justify-center gap-1">
            <Plus size={13} /> Record
          </button>
        </form>
      )}

      <DataTable
        rows={quality?.records || []}
        columns={inspCols}
        rowKey={(r) => r.id}
        searchPlaceholder="Filter inspection characteristics..."
        emptyTitle="No inspection measurements recorded for this job"
        emptyDescription="Unmeasured characteristics remain flagged as MISSING_EVIDENCE until an inspector enters measurements."
      />

      {/* NCR List */}
      <div className="bg-white border border-slate-200 rounded-md p-4">
        <div className="flex items-center gap-2 mb-3">
          <AlertOctagon size={15} className="text-rose-600" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-800">Nonconformance Reports (NCR & CAPA)</h3>
        </div>
        {(quality?.ncrs || []).length === 0 ? (
          <p className="text-xs text-slate-500">No nonconformance reports recorded for this job.</p>
        ) : (
          <div className="space-y-2">
            {quality.ncrs.map((n: any) => (
              <div key={n.id} className="p-3 rounded border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900">{n.ncr_number}</span>
                    <StatusPill status={n.severity} />
                    <StatusPill status={n.disposition} />
                    <StatusPill status={n.status} />
                  </div>
                  <p className="text-xs text-slate-700 mt-1">{n.failed_characteristic}</p>
                </div>
                {canInspect && n.status !== 'CLOSED' && (
                  <button onClick={() => handleCloseNcr(n.id)} className="h-7 px-3 rounded bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-700 inline-flex items-center gap-1">
                    <ShieldCheck size={12} /> Verify & Close NCR
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
