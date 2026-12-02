import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  FileCheck,
  FileDown,
  FileUp,
  Layers,
  Lock,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  benchmarkApi,
  BenchmarkAssessment,
  BenchmarkCampaign,
  BenchmarkComparisonItem,
  BenchmarkComponent,
  BenchmarkCorrectiveAction,
  BenchmarkDomain,
  BenchmarkReport,
  ComponentCategory,
  NumericalErrorMetricItem,
  ReferenceEvidenceItem,
} from '../services/benchmarkApi';
import { industrialPilotApi, PilotOrganization } from '../services/industrialPilotApi';
import { uploadProjectFileApi } from '../services/cadFilesApi';
import { useApp } from '../context/AppContext';

type BenchmarkTab =
  | 'dashboard'
  | 'inspector'
  | 'reference'
  | 'comparisons'
  | 'corrective'
  | 'assessments'
  | 'reports';

const SUGGESTED_CATEGORIES: Array<{ category: ComponentCategory; label: string }> = [
  { category: 'rotating_shaft', label: '1. Rotating Shaft' },
  { category: 'mounting_bracket', label: '2. Mounting Bracket' },
  { category: 'bearing_housing', label: '3. Bearing Housing' },
  { category: 'gear_component', label: '4. Gear Component' },
  { category: 'machined_plate', label: '5. CNC-Machined Plate / Fixture' },
];

const BENCHMARK_DOMAINS: BenchmarkDomain[] = [
  'CAD_GEOMETRY',
  'ENGINEERING_CALCULATION',
  'DFM_FINDINGS',
  'PROCESS_PLANNING',
  'CUTTING_PHYSICS',
  'CAM_VALIDATION',
  'CNC_SIMULATION',
  'MACHINING_STABILITY',
  'PRODUCTION_TIME_COST',
];

export default function BenchmarkValidationPage() {
  const { authUser, allProjects, activeProject } = useApp();
  const [activeTab, setActiveTab] = useState<BenchmarkTab>('dashboard');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [organizations, setOrganizations] = useState<PilotOrganization[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>('');
  const [campaigns, setCampaigns] = useState<BenchmarkCampaign[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string>('');
  const [components, setComponents] = useState<BenchmarkComponent[]>([]);
  const [selectedComponentId, setSelectedComponentId] = useState<string>('');

  // Selected component details
  const [evidence, setEvidence] = useState<ReferenceEvidenceItem[]>([]);
  const [comparisons, setComparisons] = useState<BenchmarkComparisonItem[]>([]);
  const [allComparisonHistory, setAllComparisonHistory] = useState<BenchmarkComparisonItem[]>([]);
  const [errorMetrics, setErrorMetrics] = useState<NumericalErrorMetricItem[]>([]);
  const [campaignErrorMetrics, setCampaignErrorMetrics] = useState<NumericalErrorMetricItem[]>([]);
  const [assessments, setAssessments] = useState<BenchmarkAssessment[]>([]);
  const [correctiveActions, setCorrectiveActions] = useState<BenchmarkCorrectiveAction[]>([]);
  const [pilotScorecard, setPilotScorecard] = useState<any[]>([]);
  const [componentReport, setComponentReport] = useState<BenchmarkReport | null>(null);
  const [campaignReport, setCampaignReport] = useState<BenchmarkReport | null>(null);
  const [activeReportView, setActiveReportView] = useState<'campaign' | 'component'>('campaign');

  // Modals
  const [showCampaignModal, setShowCampaignModal] = useState(false);
  const [campaignForm, setCampaignForm] = useState({
    organizationId: '',
    campaignCode: '',
    title: '',
    description: '',
  });

  const [showCompModal, setShowCompModal] = useState(false);
  const [compForm, setCompForm] = useState({
    componentCode: '',
    componentCategory: 'rotating_shaft' as ComponentCategory,
    name: '',
    partNumber: '',
    revision: 'Rev A',
    projectId: '',
    materialSpec: '',
    applicableProcess: '3_axis_milling',
  });

  // Reference Evidence form
  const [refForm, setRefForm] = useState({
    domain: 'CAD_GEOMETRY' as BenchmarkDomain,
    metricKey: 'volume_mm3',
    metricLabel: 'B-Rep Solid Volume',
    referenceValue: '',
    referenceText: '',
    unit: 'mm3',
    uncertainty: '',
    acceptanceTolerancePct: '1.0',
    sourceType: 'cmm_inspection',
    sourceDetail: '',
    measurementMethod: '',
    responsibleReviewer: authUser?.name || '',
    measurementDate: new Date().toISOString().split('T')[0],
  });

  // Assessment form
  const [assessForm, setAssessForm] = useState({
    reviewerName: authUser?.name || '',
    reviewerRole: 'Lead Validation Engineer',
    decision: 'Accepted with limitations',
    comments: '',
    acceptedText: '',
    rejectedText: '',
    disputedText: '',
    evidenceRefs: '',
  });

  // Corrective Action modal
  const [showCaModal, setShowCaModal] = useState(false);
  const [caForm, setCaForm] = useState({
    comparisonResultId: '',
    affectedSubsystem: 'CAD Geometry Kernel',
    issueCategory: 'cad_import_tolerance',
    severity: 'HIGH',
    title: '',
    description: '',
    linkedCodeModule: '',
  });

  useEffect(() => {
    loadInitialData();
  }, []);

  useEffect(() => {
    if (selectedCampaignId) {
      loadCampaignDetails(selectedCampaignId);
    } else {
      setComponents([]);
      setSelectedComponentId('');
    }
  }, [selectedCampaignId]);

  useEffect(() => {
    if (selectedComponentId) {
      loadComponentDetails(selectedComponentId);
    } else {
      setEvidence([]);
      setComparisons([]);
      setAllComparisonHistory([]);
      setErrorMetrics([]);
      setAssessments([]);
      setPilotScorecard([]);
      setComponentReport(null);
    }
  }, [selectedComponentId]);

  const loadInitialData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [orgs, camps] = await Promise.all([
        industrialPilotApi.getOrganizations(),
        benchmarkApi.listCampaigns(),
      ]);
      setOrganizations(orgs);
      if (orgs.length > 0 && !selectedOrgId) {
        setSelectedOrgId(orgs[0].id);
        setCampaignForm((p) => ({ ...p, organizationId: orgs[0].id }));
      }
      setCampaigns(camps);
      if (camps.length > 0 && !selectedCampaignId) {
        setSelectedCampaignId(camps[0].id);
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const loadCampaignDetails = async (campId: string) => {
    try {
      const [comps, cas, campErrs, rep] = await Promise.all([
        benchmarkApi.listComponents(campId),
        benchmarkApi.listCorrectiveActions(campId),
        benchmarkApi.listCampaignErrorMetrics(campId),
        benchmarkApi.getLatestCampaignReport(campId),
      ]);
      setComponents(comps);
      setCorrectiveActions(cas);
      setCampaignErrorMetrics(campErrs);
      setCampaignReport(rep);
      if (comps.length > 0 && !comps.some((c) => c.id === selectedComponentId)) {
        setSelectedComponentId(comps[0].id);
      } else if (comps.length === 0) {
        setSelectedComponentId('');
      }
    } catch (e: any) {
      setError(e.message);
    }
  };

  const loadComponentDetails = async (compId: string) => {
    try {
      const [ev, cmps, hist, errs, revs, sc, rep] = await Promise.all([
        benchmarkApi.listReferenceEvidence(compId, true),
        benchmarkApi.listComparisons(compId, true),
        benchmarkApi.listComparisons(compId, false),
        benchmarkApi.listComponentErrorMetrics(compId),
        benchmarkApi.listAssessments(compId),
        benchmarkApi.getComponentScorecard(compId),
        benchmarkApi.getLatestComponentReport(compId),
      ]);
      setEvidence(ev);
      setComparisons(cmps);
      setAllComparisonHistory(hist);
      setErrorMetrics(errs);
      setAssessments(revs);
      setPilotScorecard(sc);
      setComponentReport(rep);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const selectedCampaign = campaigns.find((c) => c.id === selectedCampaignId) || null;
  const selectedComponent = components.find((c) => c.id === selectedComponentId) || null;

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const created = await benchmarkApi.createCampaign({
        organizationId: campaignForm.organizationId || selectedOrgId,
        campaignCode: campaignForm.campaignCode,
        title: campaignForm.title,
        description: campaignForm.description,
        targetComponentCount: 5,
      });
      setCampaigns((prev) => [created, ...prev]);
      setSelectedCampaignId(created.id);
      setShowCampaignModal(false);
      setSuccessMsg(`Created benchmark campaign ${created.campaignCode}.`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRegisterComponent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCampaignId) return;
    setLoading(true);
    setError(null);
    try {
      const created = await benchmarkApi.registerComponent(selectedCampaignId, {
        ...compForm,
        projectId: compForm.projectId || activeProject?.id || allProjects[0]?.id || null,
      });
      setComponents((prev) => [...prev, created]);
      setSelectedComponentId(created.id);
      setShowCompModal(false);
      setSuccessMsg(`Registered component ${created.componentCode} (${created.name}).`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>, targetField: 'cadFileId' | 'drawingFileId' | 'camFileId') => {
    const file = e.target.files?.[0];
    if (!file || !selectedComponent) return;
    const projectId = selectedComponent.projectId || activeProject?.id || allProjects[0]?.id;
    if (!projectId) {
      setError('Select or create a project before uploading CAD/CAM files.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const uploaded = await uploadProjectFileApi(projectId, file);
      const updated = await benchmarkApi.updateComponent(selectedComponent.id, {
        projectId,
        [targetField]: uploaded.file.id,
      });
      setComponents((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setSuccessMsg(`Uploaded and bound ${uploaded.file.originalFilename} (SHA-256 checksum recorded).`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleImportReference = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedComponent) return;
    setLoading(true);
    setError(null);
    try {
      await benchmarkApi.addReferenceEvidence(selectedComponent.id, {
        domain: refForm.domain,
        metricKey: refForm.metricKey,
        metricLabel: refForm.metricLabel,
        referenceValue: refForm.referenceValue.trim() !== '' ? Number(refForm.referenceValue) : null,
        referenceText: refForm.referenceText.trim() !== '' ? refForm.referenceText.trim() : null,
        unit: refForm.unit,
        uncertainty: refForm.uncertainty.trim() !== '' ? Number(refForm.uncertainty) : null,
        acceptanceTolerancePct: refForm.acceptanceTolerancePct.trim() !== '' ? Number(refForm.acceptanceTolerancePct) : null,
        sourceType: refForm.sourceType,
        sourceDetail: refForm.sourceDetail,
        measurementMethod: refForm.measurementMethod,
        responsibleReviewer: refForm.responsibleReviewer,
        measurementDate: refForm.measurementDate,
      });
      await loadComponentDetails(selectedComponent.id);
      await loadCampaignDetails(selectedComponent.campaignId);
      setSuccessMsg(`Imported immutable independent reference "${refForm.metricLabel}".`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRunAnalysis = async () => {
    if (!selectedComponent) return;
    setLoading(true);
    setError(null);
    try {
      const res = await benchmarkApi.runComponentAnalysis(selectedComponent.id);
      setComponents((prev) => prev.map((c) => (c.id === res.component.id ? res.component : c)));
      setSuccessMsg(`Executed Quantum MechAI deterministic engines for ${res.component.componentCode}.`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCompareReference = async () => {
    if (!selectedComponent) return;
    setLoading(true);
    setError(null);
    try {
      const res = await benchmarkApi.compareComponent(selectedComponent.id);
      setComponents((prev) => prev.map((c) => (c.id === res.component.id ? res.component : c)));
      await loadComponentDetails(selectedComponent.id);
      await loadCampaignDetails(selectedComponent.campaignId);
      setSuccessMsg(`Completed reference comparison run v${res.runVersion} (${res.comparisons.length} metrics evaluated).`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateCorrectiveAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedComponent) return;
    setLoading(true);
    setError(null);
    try {
      await benchmarkApi.createCorrectiveAction(selectedComponent.id, {
        ...caForm,
        comparisonResultId: caForm.comparisonResultId || undefined,
      });
      await loadCampaignDetails(selectedComponent.campaignId);
      setShowCaModal(false);
      setSuccessMsg(`Logged corrective action "${caForm.title}".`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleRevalidateCa = async (actionId: string) => {
    if (!selectedComponent) return;
    setLoading(true);
    setError(null);
    try {
      const res = await benchmarkApi.revalidateCorrectiveAction(actionId);
      await loadComponentDetails(selectedComponent.id);
      await loadCampaignDetails(selectedComponent.campaignId);
      setSuccessMsg(`Revalidated discrepancy on run v${res.comparisonRun.runVersion}; original failed comparison preserved.`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitAssessment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedComponent) return;
    setLoading(true);
    setError(null);
    try {
      await benchmarkApi.submitAssessment(selectedComponent.id, {
        reviewerName: assessForm.reviewerName,
        reviewerRole: assessForm.reviewerRole,
        decision: assessForm.decision,
        comments: assessForm.comments,
        acceptedFindings: assessForm.acceptedText ? assessForm.acceptedText.split('\n').filter(Boolean) : [],
        rejectedFindings: assessForm.rejectedText ? assessForm.rejectedText.split('\n').filter(Boolean) : [],
        disputedFindings: assessForm.disputedText ? assessForm.disputedText.split('\n').filter(Boolean) : [],
        supportingEvidenceRefs: assessForm.evidenceRefs ? assessForm.evidenceRefs.split(',').map((s) => s.trim()).filter(Boolean) : [],
      });
      await loadComponentDetails(selectedComponent.id);
      await loadCampaignDetails(selectedComponent.campaignId);
      setSuccessMsg(`Recorded authorized engineer assessment [${assessForm.decision}].`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateComponentReport = async () => {
    if (!selectedComponent) return;
    setLoading(true);
    setError(null);
    try {
      const rep = await benchmarkApi.generateComponentReport(selectedComponent.id);
      setComponentReport(rep);
      setActiveReportView('component');
      setActiveTab('reports');
      setSuccessMsg(`Generated signed component validation report (${rep.reportChecksumSha256.slice(0, 12)}...).`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateCampaignReport = async () => {
    if (!selectedCampaignId) return;
    setLoading(true);
    setError(null);
    try {
      const rep = await benchmarkApi.generateCampaignReport(selectedCampaignId);
      setCampaignReport(rep);
      setActiveReportView('campaign');
      setActiveTab('reports');
      setSuccessMsg(`Generated 21-section Five-Component Campaign Report (${rep.reportChecksumSha256.slice(0, 12)}...).`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const renderStatusPill = (status: string) => {
    const colorMap: Record<string, string> = {
      VALIDATED: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
      PASS: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
      VERIFIED_CLOSED: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
      VALIDATED_WITH_LIMITATIONS: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
      PASS_WITH_LIMITATIONS: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
      UNDER_ENGINEER_REVIEW: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30',
      NEEDS_ENGINEER_REVIEW: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
      FAILED: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30',
      FAIL: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30',
      OPEN: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30',
      INSUFFICIENT_DATA: 'bg-slate-500/10 text-slate-500 dark:text-slate-400 border-slate-500/30',
      NOT_STARTED: 'bg-slate-500/10 text-slate-500 dark:text-slate-400 border-slate-500/30',
      DATA_COLLECTION: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/30',
      READY_FOR_ANALYSIS: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/30',
      ANALYSIS_COMPLETED: 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/30',
      REFERENCE_COMPARISON_PENDING: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30',
    };
    const cls = colorMap[status] || 'bg-slate-500/10 text-slate-500 border-slate-500/30';
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${cls}`}>
        {status.replace(/_/g, ' ')}
      </span>
    );
  };

  return (
    <div className="min-h-full p-6 space-y-6 bg-[#F5F7FB] dark:bg-[#0A1120] text-[#0F172A] dark:text-[#F0F4FA]">
      {/* Integrity & Evidence Notice */}
      <div className="rounded-xl border border-indigo-500/30 bg-indigo-50/70 dark:bg-indigo-950/30 p-3.5 flex items-start gap-3">
        <ShieldCheck className="text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" size={18} />
        <div className="text-xs leading-relaxed">
          <strong className="text-indigo-900 dark:text-indigo-200">EVIDENCE-BASED VALIDATION POLICY:</strong>{' '}
          <span className="text-indigo-800 dark:text-indigo-300">
            Independent reference values are immutable once recorded and may never originate from Quantum MechAI predictions. Components remain in{' '}
            <code className="font-mono">DATA_COLLECTION</code> or <code className="font-mono">INSUFFICIENT_DATA</code> until genuine CAD, reference evidence, and authorized engineer reviews are supplied.
          </span>
        </div>
      </div>

      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-xl p-5 shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <Award className="text-blue-600 dark:text-blue-400" size={20} />
            <h1 className="text-lg font-bold tracking-tight">Five-Component Industrial Benchmark & Accuracy Validation</h1>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Evidence-based comparison of CAD B-Rep geometry, solid mechanics, DFM, process planning, cutting physics, CAM, simulation, stability, and shop production against independent references.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedCampaignId}
            onChange={(e) => setSelectedCampaignId(e.target.value)}
            aria-label="Select Benchmark Campaign"
            className="text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-medium"
          >
            {campaigns.length === 0 && <option value="">No Campaigns Registered</option>}
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.campaignCode} — {c.title}
              </option>
            ))}
          </select>

          <button
            onClick={() => setShowCampaignModal(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-xs font-semibold"
          >
            <Plus size={14} /> New Campaign
          </button>

          {selectedCampaign && (
            <>
              <button
                onClick={() => setShowCompModal(true)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
              >
                <Plus size={14} /> Register Component
              </button>
              <button
                onClick={handleGenerateCampaignReport}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
              >
                <FileDown size={14} /> 5-Part Campaign Report
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 text-xs flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="underline ml-4">Dismiss</button>
        </div>
      )}
      {successMsg && (
        <div className="p-3 rounded-lg border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-center justify-between">
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)} className="underline ml-4">Dismiss</button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-2">
        {[
          { id: 'dashboard', label: '1. Five-Component Dashboard' },
          { id: 'inspector', label: '2. Component CAD & Analysis' },
          { id: 'reference', label: '3. Independent Reference' },
          { id: 'comparisons', label: '4. Comparisons & Error Metrics' },
          { id: 'corrective', label: `5. Corrective Actions (${correctiveActions.length})` },
          { id: 'assessments', label: '6. Engineer Assessments' },
          { id: 'reports', label: '7. Validation Reports' },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as BenchmarkTab)}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all ${
              activeTab === tab.id
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-white dark:bg-[#0F172A] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Selected Component Selector Strip */}
      {activeTab !== 'dashboard' && components.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold text-slate-500">Active Benchmark Component:</span>
            <select
              value={selectedComponentId}
              onChange={(e) => setSelectedComponentId(e.target.value)}
              aria-label="Select Benchmark Component"
              className="text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-semibold"
            >
              {components.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.componentCode} — {c.name} ({c.partNumber})
                </option>
              ))}
            </select>
            {selectedComponent && renderStatusPill(selectedComponent.overallStatus)}
          </div>
          {selectedComponent && (
            <div className="flex items-center gap-2">
              <button
                onClick={handleRunAnalysis}
                disabled={loading}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Play size={12} /> Run Analysis
              </button>
              <button
                onClick={handleCompareReference}
                disabled={loading}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <RefreshCw size={12} /> Compare Reference
              </button>
              <button
                onClick={handleGenerateComponentReport}
                disabled={loading}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <FileDown size={12} /> Component Report
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 1: FIVE-COMPONENT DASHBOARD */}
      {activeTab === 'dashboard' && (
        <div className="space-y-6">
          {!selectedCampaign ? (
            <div className="p-8 text-center bg-white dark:bg-[#0F172A] rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
              <Award className="mx-auto text-slate-400" size={32} />
              <h3 className="font-bold text-sm">No Benchmark Campaign Found</h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Register an industrial pilot organization first (in Industrial Pilot) and create a Five-Component Benchmark Campaign to evaluate genuine mechanical parts.
              </p>
              {organizations.length > 0 && (
                <button
                  onClick={() => setShowCampaignModal(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-semibold"
                >
                  <Plus size={14} /> Create Five-Component Campaign
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Campaign Progress Cards */}
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                {SUGGESTED_CATEGORIES.map((slot) => {
                  const matched = components.find((c) => c.componentCategory === slot.category);
                  return (
                    <div
                      key={slot.category}
                      onClick={() => matched && setSelectedComponentId(matched.id)}
                      className={`p-4 rounded-xl border transition-all ${
                        matched
                          ? 'bg-white dark:bg-[#0F172A] border-slate-200 dark:border-slate-800 cursor-pointer hover:border-blue-500'
                          : 'bg-slate-50/60 dark:bg-slate-900/40 border-dashed border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      <span className="text-[10px] font-bold text-slate-400 uppercase block">{slot.label}</span>
                      {matched ? (
                        <div className="mt-2 space-y-1.5">
                          <div className="font-bold text-xs truncate">{matched.componentCode} — {matched.name}</div>
                          <div className="text-[11px] text-slate-500">Completeness: {matched.dataCompleteness?.completenessPct ?? 0}%</div>
                          {renderStatusPill(matched.overallStatus)}
                        </div>
                      ) : (
                        <div className="mt-3 text-[11px] text-slate-400 italic">
                          Awaiting real component data
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Full Component-by-Component Status Matrix */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-4 font-semibold">Component Identity</th>
                      <th className="py-3 px-4 font-semibold">CAD / Drawing / CAM</th>
                      <th className="py-3 px-4 font-semibold">Reference Data</th>
                      <th className="py-3 px-4 font-semibold">QM Analysis</th>
                      <th className="py-3 px-4 font-semibold">Overall Evaluation State</th>
                      <th className="py-3 px-4 font-semibold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {components.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400 text-xs">
                          No benchmark components registered in {selectedCampaign.campaignCode} yet. Click "Register Component" to add real parts.
                        </td>
                      </tr>
                    ) : (
                      components.map((c) => {
                        const dc = c.dataCompleteness || {};
                        return (
                          <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                            <td className="py-3 px-4">
                              <div className="font-bold text-slate-900 dark:text-white">{c.componentCode} — {c.name}</div>
                              <div className="text-[11px] text-slate-500">
                                {c.partNumber} ({c.revision}) · {c.componentCategory.replace(/_/g, ' ')}
                              </div>
                            </td>
                            <td className="py-3 px-4 space-x-1">
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${dc.hasCadFile ? 'bg-emerald-500/10 text-emerald-600' : 'bg-slate-100 text-slate-400'}`}>
                                CAD: {dc.hasCadFile ? 'Yes' : 'Missing'}
                              </span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${dc.hasDrawingFile ? 'bg-emerald-500/10 text-emerald-600' : 'bg-slate-100 text-slate-400'}`}>
                                DWG: {dc.hasDrawingFile ? 'Yes' : 'None'}
                              </span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${dc.hasCamFile ? 'bg-emerald-500/10 text-emerald-600' : 'bg-slate-100 text-slate-400'}`}>
                                CAM: {dc.hasCamFile ? 'Yes' : 'None'}
                              </span>
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-semibold">{dc.completenessPct ?? 0}% complete</div>
                              <div className="text-[10px] text-slate-500">
                                Ref Evidence: {dc.hasReferenceEvidence ? 'Supplied' : 'Pending'}
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              {c.analysisSnapshot ? (
                                <span className="text-emerald-600 font-semibold">Executed</span>
                              ) : (
                                <span className="text-slate-400">Not run</span>
                              )}
                            </td>
                            <td className="py-3 px-4">{renderStatusPill(c.overallStatus)}</td>
                            <td className="py-3 px-4">
                              <button
                                onClick={() => {
                                  setSelectedComponentId(c.id);
                                  setActiveTab('inspector');
                                }}
                                className="text-blue-600 hover:underline font-semibold text-xs"
                              >
                                Inspect
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: COMPONENT INSPECTOR & CAD UPLOAD */}
      {activeTab === 'inspector' && selectedComponent && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-2">
              <div className="text-xs font-bold flex items-center justify-between">
                <span>STEP / CAD Model</span>
                {selectedComponent.cadFileChecksum && <CheckCircle2 size={14} className="text-emerald-500" />}
              </div>
              <div className="text-[11px] font-mono text-slate-500 truncate">
                SHA-256: {selectedComponent.cadFileChecksum || 'Awaiting CAD upload'}
              </div>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-semibold cursor-pointer">
                <FileUp size={13} /> Upload CAD File
                <input type="file" accept=".step,.stp,.iges,.igs,.stl,.obj,.dxf" onChange={(e) => handleUploadFile(e, 'cadFileId')} className="hidden" />
              </label>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-2">
              <div className="text-xs font-bold flex items-center justify-between">
                <span>2D Technical Drawing</span>
                {selectedComponent.drawingFileChecksum && <CheckCircle2 size={14} className="text-emerald-500" />}
              </div>
              <div className="text-[11px] font-mono text-slate-500 truncate">
                SHA-256: {selectedComponent.drawingFileChecksum || 'Optional drawing'}
              </div>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-semibold cursor-pointer">
                <FileUp size={13} /> Upload Drawing
                <input type="file" accept=".dxf,.pdf,.png,.svg" onChange={(e) => handleUploadFile(e, 'drawingFileId')} className="hidden" />
              </label>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-2">
              <div className="text-xs font-bold flex items-center justify-between">
                <span>CAM / G-Code Program</span>
                {selectedComponent.camFileChecksum && <CheckCircle2 size={14} className="text-emerald-500" />}
              </div>
              <div className="text-[11px] font-mono text-slate-500 truncate">
                SHA-256: {selectedComponent.camFileChecksum || 'Optional NC program'}
              </div>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-semibold cursor-pointer">
                <FileUp size={13} /> Upload G-Code
                <input type="file" accept=".nc,.gcode,.tap,.mpf,.cnc" onChange={(e) => handleUploadFile(e, 'camFileId')} className="hidden" />
              </label>
            </div>
          </div>

          {/* 9-Domain Analysis Snapshot */}
          <div className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">Quantum MechAI Deterministic Analysis Snapshot</h3>
              <button
                onClick={handleRunAnalysis}
                disabled={loading}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
              >
                <Play size={13} /> Run All Deterministic Engines
              </button>
            </div>

            {!selectedComponent.analysisSnapshot ? (
              <p className="text-xs text-slate-500 italic">No analysis snapshot computed yet. Upload CAD/resources and click Run.</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {BENCHMARK_DOMAINS.map((dom) => {
                  const snap = selectedComponent.analysisSnapshot?.domains?.[dom];
                  return (
                    <div key={dom} className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">{dom.replace(/_/g, ' ')}</span>
                        {renderStatusPill(snap?.status || 'NOT_STARTED')}
                      </div>
                      {snap?.predictionMethod && (
                        <div className="text-[10px] font-mono text-indigo-500">Method: {snap.predictionMethod}</div>
                      )}
                      {snap?.reason && <p className="text-[11px] text-slate-500">{snap.reason}</p>}
                      {snap?.metrics && Object.keys(snap.metrics).length > 0 && (
                        <div className="text-[11px] font-mono space-y-0.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                          {Object.entries(snap.metrics).slice(0, 5).map(([k, v]: [string, any]) => (
                            <div key={k} className="flex justify-between">
                              <span className="text-slate-500 truncate mr-2">{k}:</span>
                              <span className="font-semibold">{v?.value ?? v?.text ?? '—'} {v?.unit || ''}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: INDEPENDENT REFERENCE BASELINE */}
      {activeTab === 'reference' && selectedComponent && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleImportReference} className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-3">
            <div className="flex items-center gap-2 font-bold text-sm">
              <Lock size={15} className="text-amber-500" /> Import Immutable Reference Evidence
            </div>
            <p className="text-[11px] text-slate-500">
              Original reference values are write-once immutable. Corrections must append a new revision.
            </p>
            <div>
              <label className="block text-[11px] font-semibold mb-1">Domain</label>
              <select
                value={refForm.domain}
                onChange={(e) => setRefForm({ ...refForm, domain: e.target.value as BenchmarkDomain })}
                className="w-full text-xs px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              >
                {BENCHMARK_DOMAINS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold mb-1">Metric Key</label>
                <input
                  required
                  value={refForm.metricKey}
                  onChange={(e) => setRefForm({ ...refForm, metricKey: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">Unit</label>
                <input
                  required
                  value={refForm.unit}
                  onChange={(e) => setRefForm({ ...refForm, unit: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">Metric Label</label>
              <input
                required
                value={refForm.metricLabel}
                onChange={(e) => setRefForm({ ...refForm, metricLabel: e.target.value })}
                className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold mb-1">Reference Value (Numeric)</label>
                <input
                  type="number"
                  step="any"
                  value={refForm.referenceValue}
                  onChange={(e) => setRefForm({ ...refForm, referenceValue: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">Uncertainty (±)</label>
                <input
                  type="number"
                  step="any"
                  value={refForm.uncertainty}
                  onChange={(e) => setRefForm({ ...refForm, uncertainty: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold mb-1">Tolerance (%)</label>
                <input
                  type="number"
                  step="any"
                  value={refForm.acceptanceTolerancePct}
                  onChange={(e) => setRefForm({ ...refForm, acceptanceTolerancePct: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">Source Type</label>
                <input
                  required
                  value={refForm.sourceType}
                  onChange={(e) => setRefForm({ ...refForm, sourceType: e.target.value })}
                  placeholder="cmm_inspection"
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">Source Document / Reference Detail</label>
              <input
                required
                value={refForm.sourceDetail}
                onChange={(e) => setRefForm({ ...refForm, sourceDetail: e.target.value })}
                placeholder="e.g. Zeiss Contura CMM Report #2026-14"
                className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">Measurement Method</label>
              <input
                required
                value={refForm.measurementMethod}
                onChange={(e) => setRefForm({ ...refForm, measurementMethod: e.target.value })}
                placeholder="e.g. ISO 10360-2 tactile probe scan"
                className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold mb-1">Reviewer</label>
                <input
                  required
                  value={refForm.responsibleReviewer}
                  onChange={(e) => setRefForm({ ...refForm, responsibleReviewer: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">Date</label>
                <input
                  required
                  type="date"
                  value={refForm.measurementDate}
                  onChange={(e) => setRefForm({ ...refForm, measurementDate: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
            >
              Record Immutable Reference Evidence
            </button>
          </form>

          <div className="lg:col-span-2 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Domain / Metric</th>
                  <th className="py-2.5 px-4 font-semibold">Reference Value</th>
                  <th className="py-2.5 px-4 font-semibold">Source & Method</th>
                  <th className="py-2.5 px-4 font-semibold">Reviewer / Date</th>
                  <th className="py-2.5 px-4 font-semibold">SHA-256</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {evidence.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">No independent reference evidence uploaded yet.</td>
                  </tr>
                ) : (
                  evidence.map((ev) => (
                    <tr key={ev.id}>
                      <td className="py-2.5 px-4">
                        <div className="font-bold">{ev.metricLabel}</div>
                        <div className="text-[10px] text-slate-400">{ev.domain} · {ev.metricKey} (rev {ev.revisionNumber})</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono font-semibold">
                        {ev.referenceValue !== null ? `${ev.referenceValue} ${ev.unit}` : ev.referenceText}
                        {ev.uncertainty !== null && <span className="text-[10px] text-slate-400 block">±{ev.uncertainty} {ev.unit}</span>}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium">{ev.sourceDetail}</div>
                        <div className="text-[10px] text-slate-400">{ev.sourceType} · {ev.measurementMethod}</div>
                      </td>
                      <td className="py-2.5 px-4 text-[11px]">
                        <div>{ev.responsibleReviewer}</div>
                        <div className="text-slate-400">{ev.measurementDate}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[10px] text-slate-400">
                        {ev.evidenceChecksumSha256.slice(0, 12)}...
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: COMPARISONS & UNIT-SEGREGATED ERROR METRICS */}
      {activeTab === 'comparisons' && selectedComponent && (
        <div className="space-y-6">
          {/* Unit-segregated Numerical Error Cards */}
          {errorMetrics.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-bold text-xs uppercase tracking-wider text-slate-500">
                Numerical Error Metrics (Strictly Grouped by Domain & Compatible Unit)
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {errorMetrics.map((em) => (
                  <div key={em.id} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold">{em.domain.replace(/_/g, ' ')}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">Unit: {em.unit}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs font-mono pt-1">
                      <div>MAE: <strong>{em.mae ?? '—'} {em.unit}</strong></div>
                      <div>MAPE: <strong>{em.mape !== null ? `${em.mape}%` : 'Undefined (zero ref)'}</strong></div>
                      <div>Max Err: <strong>{em.maxAbsError ?? '—'} {em.unit}</strong></div>
                      <div>RMSE: <strong>{em.rmse ?? '—'} {em.unit}</strong></div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Required Comparison Table */}
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Measurement</th>
                  <th className="py-2.5 px-4 font-semibold">Independent Reference</th>
                  <th className="py-2.5 px-4 font-semibold">Quantum MechAI</th>
                  <th className="py-2.5 px-4 font-semibold">Difference</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                  <th className="py-2.5 px-4 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {comparisons.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      Click "Compare Reference" above to evaluate predictions against independent references.
                    </td>
                  </tr>
                ) : (
                  comparisons.map((c) => (
                    <tr key={c.id}>
                      <td className="py-2.5 px-4">
                        <div className="font-bold">{c.metricLabel}</div>
                        <div className="text-[10px] text-slate-400">{c.domain} · {c.predictionMethod} (run v{c.runVersion})</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono">
                        {c.referenceValue !== null ? `${c.referenceValue} ${c.unit}` : c.referenceText || 'N/A'}
                      </td>
                      <td className="py-2.5 px-4 font-mono">
                        {c.predictedValue !== null ? `${c.predictedValue} ${c.unit}` : c.predictedText || 'INSUFFICIENT_DATA'}
                      </td>
                      <td className="py-2.5 px-4 font-mono">
                        {c.absoluteError !== null
                          ? `${c.absoluteError} ${c.unit}${c.percentageError !== null ? ` (${c.percentageError}%)` : ` (${c.percentageErrorStatus})`}`
                          : c.categoricalOutcome || '—'}
                      </td>
                      <td className="py-2.5 px-4">{renderStatusPill(c.status)}</td>
                      <td className="py-2.5 px-4">
                        {(c.status === 'FAIL' || c.status === 'NEEDS_ENGINEER_REVIEW') && (
                          <button
                            onClick={() => {
                              setCaForm({
                                comparisonResultId: c.id,
                                affectedSubsystem: c.domain,
                                issueCategory: 'other',
                                severity: c.status === 'FAIL' ? 'CRITICAL' : 'HIGH',
                                title: `Investigate discrepancy on ${c.metricLabel}`,
                                description: c.disagreementInvestigation || 'Exceeds pre-approved acceptance tolerance.',
                                linkedCodeModule: '',
                              });
                              setShowCaModal(true);
                            }}
                            className="text-rose-600 hover:underline font-semibold text-xs"
                          >
                            + Corrective Action
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {allComparisonHistory.length > comparisons.length && (
            <div className="text-xs text-slate-500">
              Complete Revision History: {allComparisonHistory.length} comparison records preserved across all runs (failed benchmarks are never overwritten).
            </div>
          )}

          {/* 11-Category Industrial Pilot Scorecard */}
          {pilotScorecard.length > 0 && (
            <div className="space-y-2 pt-2">
              <h3 className="font-bold text-xs uppercase tracking-wider text-slate-500">
                11-Category Component Industrial Pilot Scorecard (No Unrelated-Unit Combined Percentage)
              </h3>
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold">Category</th>
                      <th className="py-2.5 px-3 font-semibold">Ref Availability</th>
                      <th className="py-2.5 px-3 font-semibold">Quantum MechAI Result</th>
                      <th className="py-2.5 px-3 font-semibold">Independent Result</th>
                      <th className="py-2.5 px-3 font-semibold">Difference</th>
                      <th className="py-2.5 px-3 font-semibold">Threshold</th>
                      <th className="py-2.5 px-3 font-semibold">Reviewer</th>
                      <th className="py-2.5 px-3 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {pilotScorecard.map((row) => (
                      <tr key={row.domainKey}>
                        <td className="py-2 px-3 font-semibold">{row.category}</td>
                        <td className="py-2 px-3 font-mono text-[11px]">{row.referenceAvailability}</td>
                        <td className="py-2 px-3 font-mono text-[11px]">{row.quantumMechAiResult}</td>
                        <td className="py-2 px-3 font-mono text-[11px]">{row.independentResult}</td>
                        <td className="py-2 px-3 font-mono text-[11px]">{row.numericalDifference}</td>
                        <td className="py-2 px-3 text-[11px] text-slate-500">{row.acceptanceThreshold}</td>
                        <td className="py-2 px-3 text-[11px]">{row.reviewerDecision}</td>
                        <td className="py-2 px-3">{renderStatusPill(row.validationStatus)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: CORRECTIVE ACTIONS */}
      {activeTab === 'corrective' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-sm">Corrective Action Tracking</h3>
            {selectedComponent && (
              <button
                onClick={() => setShowCaModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
              >
                <Plus size={14} /> Log Corrective Action
              </button>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Discrepancy / Title</th>
                  <th className="py-2.5 px-4 font-semibold">Subsystem & Category</th>
                  <th className="py-2.5 px-4 font-semibold">Linked Module</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                  <th className="py-2.5 px-4 font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {correctiveActions.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">No corrective actions logged in this campaign.</td>
                  </tr>
                ) : (
                  correctiveActions.map((ca) => (
                    <tr key={ca.id}>
                      <td className="py-2.5 px-4">
                        <div className="font-bold">{ca.title}</div>
                        <div className="text-[11px] text-slate-500">{ca.observedDiscrepancy}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium">{ca.affectedSubsystem}</div>
                        <div className="text-[10px] font-mono text-slate-400">{ca.issueCategory} · {ca.severity}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px]">{ca.linkedCodeModule || '—'}</td>
                      <td className="py-2.5 px-4">{renderStatusPill(ca.status)}</td>
                      <td className="py-2.5 px-4">
                        <button
                          onClick={() => handleRevalidateCa(ca.id)}
                          disabled={loading}
                          className="text-blue-600 hover:underline font-semibold text-xs"
                        >
                          Revalidate
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 6: ENGINEER ASSESSMENTS */}
      {activeTab === 'assessments' && selectedComponent && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleSubmitAssessment} className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-3">
            <h3 className="font-bold text-sm">Record Authorized Engineer Assessment</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1">Engineer Name</label>
                <input
                  required
                  value={assessForm.reviewerName}
                  onChange={(e) => setAssessForm({ ...assessForm, reviewerName: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">Role</label>
                <input
                  required
                  value={assessForm.reviewerRole}
                  onChange={(e) => setAssessForm({ ...assessForm, reviewerRole: e.target.value })}
                  className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">Validation Decision</label>
              <select
                value={assessForm.decision}
                onChange={(e) => setAssessForm({ ...assessForm, decision: e.target.value })}
                className="w-full text-xs px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              >
                <option value="Accepted">Accepted (Validated)</option>
                <option value="Accepted with limitations">Accepted with limitations</option>
                <option value="Requires revision">Requires revision</option>
                <option value="Requires additional evidence">Requires additional evidence</option>
                <option value="Disputed">Disputed</option>
                <option value="Rejected">Rejected (Failed)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1">Technical Comments & Evidence Summary</label>
              <textarea
                required
                rows={3}
                value={assessForm.comments}
                onChange={(e) => setAssessForm({ ...assessForm, comments: e.target.value })}
                className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[10px] font-semibold mb-1">Accepted Findings</label>
                <textarea rows={2} value={assessForm.acceptedText} onChange={(e) => setAssessForm({ ...assessForm, acceptedText: e.target.value })} className="w-full text-[11px] px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900" />
              </div>
              <div>
                <label className="block text-[10px] font-semibold mb-1">Rejected Findings</label>
                <textarea rows={2} value={assessForm.rejectedText} onChange={(e) => setAssessForm({ ...assessForm, rejectedText: e.target.value })} className="w-full text-[11px] px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900" />
              </div>
              <div>
                <label className="block text-[10px] font-semibold mb-1">Disputed Findings</label>
                <textarea rows={2} value={assessForm.disputedText} onChange={(e) => setAssessForm({ ...assessForm, disputedText: e.target.value })} className="w-full text-[11px] px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900" />
              </div>
            </div>
            <button type="submit" disabled={loading} className="w-full py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">
              Sign & Submit Engineer Assessment
            </button>
          </form>

          <div className="space-y-3">
            <h3 className="font-bold text-sm">Recorded Assessment History ({assessments.length})</h3>
            {assessments.map((a) => (
              <div key={a.id} className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-xs">{a.reviewerName} ({a.reviewerRole})</span>
                  {renderStatusPill(a.proposedStatus)}
                </div>
                <div className="text-[11px] font-semibold text-indigo-600">Decision: {a.decision}</div>
                <p className="text-xs text-slate-600 dark:text-slate-300">{a.comments}</p>
                <div className="text-[10px] font-mono text-slate-400">
                  Signature SHA-256: {a.signatureSha256.slice(0, 24)}...
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 7: VALIDATION REPORTS */}
      {activeTab === 'reports' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setActiveReportView('campaign')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${activeReportView === 'campaign' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'}`}
              >
                5-Component Campaign Report
              </button>
              <button
                onClick={() => setActiveReportView('component')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${activeReportView === 'component' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'}`}
              >
                Component Validation Report
              </button>
            </div>
            <div className="flex items-center gap-2">
              {activeReportView === 'campaign' ? (
                <button onClick={handleGenerateCampaignReport} className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold">
                  Regenerate 21-Section Campaign Report
                </button>
              ) : (
                <button onClick={handleGenerateComponentReport} className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold">
                  Regenerate Component Report
                </button>
              )}
            </div>
          </div>

          {(() => {
            const rep = activeReportView === 'campaign' ? campaignReport : componentReport;
            if (!rep) {
              return (
                <div className="p-8 text-center bg-white dark:bg-[#0F172A] rounded-xl border border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  No report generated yet for this selection. Click Regenerate above.
                </div>
              );
            }
            return (
              <div className="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <div>
                    <h3 className="font-bold text-sm">{rep.reportTitle}</h3>
                    <div className="text-[11px] font-mono text-slate-400">
                      SHA-256: {rep.reportChecksumSha256}
                    </div>
                  </div>
                  {renderStatusPill(rep.decisionSummary)}
                </div>
                <pre className="whitespace-pre-wrap font-mono text-xs bg-slate-50 dark:bg-slate-900/60 p-4 rounded-lg border border-slate-200 dark:border-slate-800 overflow-x-auto max-h-[600px]">
                  {rep.reportMarkdown}
                </pre>
              </div>
            );
          })()}
        </div>
      )}

      {/* CREATE CAMPAIGN MODAL */}
      {showCampaignModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateCampaign} className="bg-white dark:bg-[#0F172A] rounded-xl border border-slate-200 dark:border-slate-800 p-5 w-full max-w-md space-y-3">
            <h3 className="font-bold text-sm">Create Five-Component Benchmark Campaign</h3>
            <div>
              <label className="block text-xs font-semibold mb-1">Organization</label>
              <select
                required
                value={campaignForm.organizationId || selectedOrgId}
                onChange={(e) => setCampaignForm({ ...campaignForm, organizationId: e.target.value })}
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              >
                {organizations.map((o) => (
                  <option key={o.id} value={o.id}>{o.name} ({o.companyCode})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Campaign Code</label>
              <input
                required
                value={campaignForm.campaignCode}
                onChange={(e) => setCampaignForm({ ...campaignForm, campaignCode: e.target.value })}
                placeholder="e.g. BM-2026-Q4"
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Campaign Title</label>
              <input
                required
                value={campaignForm.title}
                onChange={(e) => setCampaignForm({ ...campaignForm, title: e.target.value })}
                placeholder="e.g. Q4 5-Component Accuracy Validation"
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCampaignModal(false)} className="px-3 py-1.5 rounded-lg text-xs border border-slate-200 dark:border-slate-700">Cancel</button>
              <button type="submit" className="px-3 py-1.5 rounded-lg text-xs bg-blue-600 text-white font-semibold">Create Campaign</button>
            </div>
          </form>
        </div>
      )}

      {/* REGISTER COMPONENT MODAL */}
      {showCompModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleRegisterComponent} className="bg-white dark:bg-[#0F172A] rounded-xl border border-slate-200 dark:border-slate-800 p-5 w-full max-w-md space-y-3">
            <h3 className="font-bold text-sm">Register Benchmark Component</h3>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold mb-1">Component Code</label>
                <input
                  required
                  value={compForm.componentCode}
                  onChange={(e) => setCompForm({ ...compForm, componentCode: e.target.value })}
                  placeholder="CMP-01"
                  className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Category</label>
                <select
                  value={compForm.componentCategory}
                  onChange={(e) => setCompForm({ ...compForm, componentCategory: e.target.value as ComponentCategory })}
                  className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  <option value="rotating_shaft">Rotating Shaft</option>
                  <option value="mounting_bracket">Mounting Bracket</option>
                  <option value="bearing_housing">Bearing Housing</option>
                  <option value="gear_component">Gear Component</option>
                  <option value="machined_plate">CNC-Machined Plate</option>
                  <option value="other">Other</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Component Name</label>
              <input
                required
                value={compForm.name}
                onChange={(e) => setCompForm({ ...compForm, name: e.target.value })}
                placeholder="e.g. Stepped Transmission Input Shaft"
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold mb-1">Part Number</label>
                <input
                  required
                  value={compForm.partNumber}
                  onChange={(e) => setCompForm({ ...compForm, partNumber: e.target.value })}
                  placeholder="PN-1001"
                  className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Material Spec</label>
                <input
                  value={compForm.materialSpec}
                  onChange={(e) => setCompForm({ ...compForm, materialSpec: e.target.value })}
                  placeholder="AISI 4140 Q&T"
                  className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCompModal(false)} className="px-3 py-1.5 rounded-lg text-xs border border-slate-200 dark:border-slate-700">Cancel</button>
              <button type="submit" className="px-3 py-1.5 rounded-lg text-xs bg-blue-600 text-white font-semibold">Register</button>
            </div>
          </form>
        </div>
      )}

      {/* CORRECTIVE ACTION MODAL */}
      {showCaModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateCorrectiveAction} className="bg-white dark:bg-[#0F172A] rounded-xl border border-slate-200 dark:border-slate-800 p-5 w-full max-w-md space-y-3">
            <h3 className="font-bold text-sm">Create Corrective Action</h3>
            <div>
              <label className="block text-xs font-semibold mb-1">Title</label>
              <input required value={caForm.title} onChange={(e) => setCaForm({ ...caForm, title: e.target.value })} className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold mb-1">Affected Subsystem</label>
                <input required value={caForm.affectedSubsystem} onChange={(e) => setCaForm({ ...caForm, affectedSubsystem: e.target.value })} className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900" />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Issue Category</label>
                <select value={caForm.issueCategory} onChange={(e) => setCaForm({ ...caForm, issueCategory: e.target.value })} className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
                  <option value="cad_import_tolerance">CAD Import Tolerance</option>
                  <option value="unit_conversion">Unit Conversion</option>
                  <option value="tessellation_mesh">Tessellation / Mesh</option>
                  <option value="physics_coefficient">Cutting Coefficient</option>
                  <option value="dfm_rule_threshold">DFM Rule Threshold</option>
                  <option value="simulation_voxel_error">Simulation Voxel Error</option>
                  <option value="other">Other</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Description</label>
              <textarea required rows={3} value={caForm.description} onChange={(e) => setCaForm({ ...caForm, description: e.target.value })} className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCaModal(false)} className="px-3 py-1.5 rounded-lg text-xs border border-slate-200 dark:border-slate-700">Cancel</button>
              <button type="submit" className="px-3 py-1.5 rounded-lg text-xs bg-rose-600 text-white font-semibold">Create Action</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
