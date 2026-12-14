import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Box,
  Calculator,
  FileText,
  FolderOpen,
  Loader2,
  Pencil,
  Trash2,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import ProjectFormModal, { type ProjectFormValues } from '../components/ProjectFormModal';
import {
  fetchProjectById,
  fetchProjectAnalysesApi,
  fetchProjectComponentsApi,
  fetchProjectHistoryApi,
  fetchProjectVersions,
} from '../services/projectApi';
import { fetchProjectReportsApi, type SavedReportDTO } from '../services/workspaceApi';
import { fetchProjectCadModelsApi, type CadModelDTO } from '../services/cadModelsApi';
import type { AnalysisRunDTO, DesignVersion, Project, ProjectComponentDTO } from '../types';

type DetailTab = 'overview' | 'activity' | 'design' | 'cad' | 'calculations' | 'reports';

const TABS: Array<{ id: DetailTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'activity', label: 'Engineering Activity' },
  { id: 'design', label: 'Design Information' },
  { id: 'cad', label: 'CAD Models' },
  { id: 'calculations', label: 'Calculations' },
  { id: 'reports', label: 'Reports' },
];

function fmtDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="p-6 rounded-[10px] border border-dashed border-[#D9DFED] dark:border-[#28344E] text-center">
      <p className="text-xs text-[#64708A]">{message}</p>
    </div>
  );
}

export default function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const {
    authUser,
    setActiveProject,
    setActivePage,
    updateProjectMeta,
    archiveProjectRecord,
    unarchiveProjectRecord,
    softDeleteProjectRecord,
  } = useApp();

  const [project, setProject] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>('overview');
  const [analyses, setAnalyses] = useState<AnalysisRunDTO[]>([]);
  const [reports, setReports] = useState<SavedReportDTO[]>([]);
  const [cadModels, setCadModels] = useState<CadModelDTO[]>([]);
  const [components, setComponents] = useState<ProjectComponentDTO[]>([]);
  const [versions, setVersions] = useState<DesignVersion[]>([]);
  const [activity, setActivity] = useState<any[]>([]);
  const [editOpen, setEditOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const canMutate = authUser?.role !== 'viewer';

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError(null);
    try {
      // Opening a project verifies existence and permission on the server,
      // then makes it the active engineering context.
      const fetched = await fetchProjectById(projectId);
      setProject(fetched);
      setActiveProject(fetched);
      const [a, r, c, comps, v, h] = await Promise.allSettled([
        fetchProjectAnalysesApi(projectId),
        fetchProjectReportsApi(projectId),
        fetchProjectCadModelsApi(projectId),
        fetchProjectComponentsApi(projectId),
        fetchProjectVersions(projectId),
        fetchProjectHistoryApi(projectId),
      ]);
      if (a.status === 'fulfilled') setAnalyses(a.value);
      if (r.status === 'fulfilled') setReports(r.value);
      if (c.status === 'fulfilled') setCadModels(c.value);
      if (comps.status === 'fulfilled') setComponents(comps.value);
      if (v.status === 'fulfilled') setVersions(v.value);
      if (h.status === 'fulfilled') setActivity(Array.isArray(h.value?.auditLogs) ? h.value.auditLogs : []);
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load this project.');
      setProject(null);
    } finally {
      setLoading(false);
    }
  }, [projectId, setActiveProject]);

  useEffect(() => {
    load();
  }, [load]);

  const handleEditSubmit = async (values: ProjectFormValues) => {
    if (!project) return;
    const updated = await updateProjectMeta(project.id, values);
    setProject(updated);
  };

  const handleArchiveToggle = async () => {
    if (!project || !canMutate) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const updated = project.status === 'Archived'
        ? await unarchiveProjectRecord(project.id)
        : await archiveProjectRecord(project.id);
      setProject(updated);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update archive status.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!project || !canMutate) return;
    if (!window.confirm(`Move "${project.name}" to Deleted Items? Files and version history will remain recoverable.`)) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await softDeleteProjectRecord(project.id);
      navigate('/projects');
    } catch (err: any) {
      setActionError(err?.message || 'Failed to delete project.');
      setActionBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 p-10 text-xs font-mono text-[#64708A]">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading project...
      </div>
    );
  }

  if (loadError || !project) {
    return (
      <div className="p-6 max-w-3xl mx-auto space-y-4">
        <div className="p-4 rounded-[10px] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle size={14} />
          <span>{loadError || 'Project not found, or you do not have access to it.'}</span>
        </div>
        <button type="button" onClick={() => navigate('/projects')} className="text-xs font-semibold text-[#2563EB] flex items-center gap-1.5">
          <ArrowLeft size={14} /> Back to projects
        </button>
      </div>
    );
  }

  const params = project.parameters || ({} as Project['parameters']);
  const paramEntries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== 0);
  const requirements = project.requirements;

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 text-[#172033] dark:text-[#FFFFFF] max-w-7xl mx-auto font-sans">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 pb-4 border-b border-[#D9DFED] dark:border-[#28344E]">
        <div>
          <button type="button" onClick={() => navigate('/projects')} className="text-[11px] font-semibold text-[#2563EB] flex items-center gap-1 mb-2">
            <ArrowLeft size={12} /> Projects
          </button>
          <div className="text-xs font-mono uppercase tracking-wider text-[#315EDE] font-bold">
            {project.projectCode || project.id} · {project.type}
          </div>
          <h1 className="text-2xl font-bold tracking-tight font-display">{project.name}</h1>
          <p className="text-xs text-[#64708A] font-medium mt-1">
            {project.engineeringCategory || 'Mechanical Design'} · Status: {project.status} · Created {fmtDate(project.created)} · Modified {fmtDate(project.lastModified)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setActivePage('cad-workspace')} className="btn-primary text-xs font-semibold py-2 px-3 rounded-[8px] flex items-center gap-1.5">
            <Box size={14} /> CAD Workspace
          </button>
          <button type="button" onClick={() => setActivePage('engineering')} className="px-3 py-2 rounded-[8px] border border-[#D9DFED] dark:border-[#28344E] text-xs font-semibold flex items-center gap-1.5">
            <Calculator size={14} /> Engineering
          </button>
          {canMutate && (
            <>
              <button type="button" onClick={() => setEditOpen(true)} className="px-3 py-2 rounded-[8px] border border-[#D9DFED] dark:border-[#28344E] text-xs font-semibold flex items-center gap-1.5">
                <Pencil size={14} /> Edit
              </button>
              <button type="button" onClick={handleArchiveToggle} disabled={actionBusy} className="px-3 py-2 rounded-[8px] border border-[#D9DFED] dark:border-[#28344E] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50">
                {project.status === 'Archived' ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                {project.status === 'Archived' ? 'Unarchive' : 'Archive'}
              </button>
              <button type="button" onClick={handleDelete} disabled={actionBusy} className="px-3 py-2 rounded-[8px] border border-red-200 dark:border-red-800 text-red-600 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50">
                <Trash2 size={14} /> Delete
              </button>
            </>
          )}
        </div>
      </div>

      {actionError && (
        <div className="p-3 rounded-[8px] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle size={14} /> <span>{actionError}</span>
        </div>
      )}

      <div className="flex flex-wrap gap-1 border-b border-[#D9DFED] dark:border-[#28344E]">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-xs font-semibold rounded-t-[8px] ${tab === t.id ? 'bg-[#315EDE] text-white' : 'text-[#64708A] hover:text-[#172033] dark:hover:text-white'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="space-y-5">
          <section className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-4">
            <h2 className="text-sm font-bold mb-2">Description</h2>
            {project.description ? <p className="text-xs leading-relaxed">{project.description}</p> : <p className="text-xs text-[#64708A]">No description recorded.</p>}
            {(project.tags || []).length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-3">
                {project.tags.map((tag) => (
                  <span key={tag} className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#F1F5F9] dark:bg-[#111827] border border-[#D9DFED] dark:border-[#28344E]">{tag}</span>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-4 space-y-3">
            <h2 className="text-sm font-bold">Project Requirements</h2>
            {requirements?.summary ? <p className="text-xs leading-relaxed whitespace-pre-wrap">{requirements.summary}</p> : <p className="text-xs text-[#64708A]">No requirements recorded yet. Use Edit to add them.</p>}
            {(requirements?.specifications || []).length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[#64708A] border-b border-[#D9DFED] dark:border-[#28344E]">
                      <th className="py-1.5 pr-3 font-semibold">Specification</th>
                      <th className="py-1.5 pr-3 font-semibold">Value</th>
                      <th className="py-1.5 font-semibold">Unit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {requirements!.specifications.map((s, i) => (
                      <tr key={i} className="border-b border-[#EEF2F7] dark:border-[#1E2D45]">
                        <td className="py-1.5 pr-3">{s.name}</td>
                        <td className="py-1.5 pr-3 font-mono">{s.value}</td>
                        <td className="py-1.5 font-mono">{s.unit || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {(requirements?.constraints || []).length > 0 && (
              <ul className="text-xs space-y-1 list-disc pl-4">
                {requirements!.constraints.map((c, i) => <li key={i}>{c}</li>)}
              </ul>
            )}
          </section>

          <section className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
            {[
              { label: 'Calculations', value: analyses.length },
              { label: 'CAD Models', value: cadModels.length },
              { label: 'Reports', value: reports.length },
              { label: 'Components', value: components.length },
            ].map((stat) => (
              <div key={stat.label} className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-3">
                <div className="text-lg font-bold">{stat.value}</div>
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#64708A]">{stat.label}</div>
              </div>
            ))}
          </section>
        </div>
      )}

      {tab === 'activity' && (
        activity.length === 0 ? (
          <EmptyState message="No engineering activity recorded for this project yet." />
        ) : (
          <div className="space-y-2">
            {activity.slice(0, 50).map((entry: any, i: number) => (
              <div key={entry.id || i} className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-3 text-xs flex items-center justify-between gap-3">
                <span>{entry.actionSummary || entry.actionType || 'Activity'}</span>
                <span className="font-mono text-[#64708A] shrink-0">{fmtDate(entry.createdAt || entry.created_at)}</span>
              </div>
            ))}
          </div>
        )
      )}

      {tab === 'design' && (
        <div className="space-y-5">
          <section className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-4">
            <h2 className="text-sm font-bold mb-2">Design Parameters</h2>
            {paramEntries.length === 0 ? (
              <p className="text-xs text-[#64708A]">No design parameters recorded yet. Open the CAD workspace or Engineering page to define the design.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                {paramEntries.map(([k, v]) => (
                  <div key={k} className="rounded-[8px] bg-[#F8FAFC] dark:bg-[#111827] border border-[#EEF2F7] dark:border-[#1E2D45] p-2">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#64708A]">{k}</div>
                    <div className="font-mono font-semibold">{String(v)}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-4">
            <h2 className="text-sm font-bold mb-2">Components ({components.length})</h2>
            {components.length === 0 ? (
              <p className="text-xs text-[#64708A]">No components recorded yet.</p>
            ) : (
              <div className="space-y-1.5 text-xs">
                {components.map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#111827] border border-[#EEF2F7] dark:border-[#1E2D45] p-2">
                    <span className="font-semibold">{c.componentName}</span>
                    <span className="font-mono text-[#64708A]">{c.componentType} · {c.activeRevision} · {c.materialId || 'no material'}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[12px] p-4">
            <h2 className="text-sm font-bold mb-2">Design Versions ({versions.length})</h2>
            {versions.length === 0 ? (
              <p className="text-xs text-[#64708A]">No design versions recorded yet.</p>
            ) : (
              <div className="space-y-1.5 text-xs">
                {versions.map((v) => (
                  <div key={v.id} className="flex items-center justify-between gap-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#111827] border border-[#EEF2F7] dark:border-[#1E2D45] p-2">
                    <span className="font-semibold">{v.version} — {v.label}</span>
                    <span className="font-mono text-[#64708A]">{v.status} · {fmtDate(v.createdAt)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'cad' && (
        cadModels.length === 0 ? (
          <div className="space-y-3">
            <EmptyState message="No CAD models generated for this project yet. CAD models are generated from a validated calculation in the CAD workspace." />
            <button type="button" onClick={() => setActivePage('cad-workspace')} className="text-xs font-semibold text-[#2563EB] flex items-center gap-1.5">
              <Box size={14} /> Open CAD workspace
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {cadModels.map((m) => (
              <div key={m.id} className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-3 text-xs flex items-center justify-between gap-3">
                <span className="font-semibold">{m.revisionCode} · {m.geometryType}</span>
                <span className="font-mono text-[#64708A]">{m.validationStatus} · {fmtDate(m.createdAt)}</span>
              </div>
            ))}
          </div>
        )
      )}

      {tab === 'calculations' && (
        analyses.length === 0 ? (
          <div className="space-y-3">
            <EmptyState message="No calculations recorded for this project yet." />
            <button type="button" onClick={() => setActivePage('engineering')} className="text-xs font-semibold text-[#2563EB] flex items-center gap-1.5">
              <Calculator size={14} /> Run a calculation
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {analyses.map((run) => (
              <div key={run.id} className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-3 text-xs flex items-center justify-between gap-3">
                <span className="font-semibold">{run.analysisType}</span>
                <span className="font-mono text-[#64708A]">{run.resultsSnapshot?.status || run.status} · {fmtDate(run.startedAt)}</span>
              </div>
            ))}
          </div>
        )
      )}

      {tab === 'reports' && (
        reports.length === 0 ? (
          <div className="space-y-3">
            <EmptyState message="No reports generated for this project yet." />
            <button type="button" onClick={() => setActivePage('reports')} className="text-xs font-semibold text-[#2563EB] flex items-center gap-1.5">
              <FileText size={14} /> Open reports
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {reports.map((rpt) => (
              <div key={rpt.id} className="bg-white dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] rounded-[10px] p-3 text-xs flex items-center justify-between gap-3">
                <span className="font-semibold">{rpt.reportNumber} — {rpt.reportName}</span>
                <span className="font-mono text-[#64708A]">{fmtDate(rpt.generatedAt)}</span>
              </div>
            ))}
          </div>
        )
      )}

      <ProjectFormModal
        isOpen={editOpen}
        mode="edit"
        project={project}
        onClose={() => setEditOpen(false)}
        onSubmit={handleEditSubmit}
      />
    </div>
  );
}
