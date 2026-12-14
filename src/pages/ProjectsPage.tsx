import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import {
  Plus,
  Search,
  Clock,
  ArrowUpRight,
  Trash2,
  RotateCcw,
  AlertTriangle,
  Copy,
  Archive,
  ArchiveRestore,
  Pencil,
  X,
  Check,
} from 'lucide-react';
import { Project } from '../types';
import { fetchPermanentDeleteImpact } from '../services/projectApi';
import ProjectFormModal, { type ProjectFormValues } from '../components/ProjectFormModal';
import { filterProjects, sortProjects, type ProjectListFilter, type ProjectSortBy, type ProjectSortDir } from '../services/projectListUtils';

export default function ProjectsPage() {
  const {
    authUser,
    allProjects,
    deletedProjects,
    loadDeletedProjects,
    softDeleteProjectRecord,
    restoreDeletedProjectRecord,
    permanentlyDeleteProjectRecord,
    updateProjectMeta,
    duplicateProjectRecord,
    archiveProjectRecord,
    unarchiveProjectRecord,
    setActiveProject,
    allMaterials,
    createNewProject,
    isLoadingProjects,
    projectsError,
  } = useApp();
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [selectedFilter, setSelectedFilter] = useState<ProjectListFilter>('All');
  const [sortBy, setSortBy] = useState<ProjectSortBy>('lastModified');
  const [sortDir, setSortDir] = useState<ProjectSortDir>('desc');
  const [createOpen, setCreateOpen] = useState(false);
  const [editProject, setEditProject] = useState<Project | null>(null);
  const [viewMode, setViewMode] = useState<'active' | 'deleted'>('active');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const canMutate = authUser?.role !== 'viewer';
  const canPermanentDelete = authUser?.role === 'owner' || authUser?.role === 'administrator';

  useEffect(() => {
    if (viewMode === 'deleted') {
      loadDeletedProjects().catch((err: any) => setActionError(err.message || 'Failed to load deleted items'));
    }
  }, [viewMode, loadDeletedProjects]);

  const handleSoftDelete = async (e: React.MouseEvent, project: Project) => {
    e.stopPropagation();
    if (!canMutate) return;
    if (!window.confirm(`Move "${project.name}" to Deleted Items? Files and version history will remain recoverable.`)) {
      return;
    }
    setActionError(null);
    setActionBusyId(project.id);
    try {
      await softDeleteProjectRecord(project.id);
    } catch (err: any) {
      setActionError(err.message || 'Failed to delete project');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRestore = async (projectId: string) => {
    setActionError(null);
    setActionBusyId(projectId);
    try {
      await restoreDeletedProjectRecord(projectId);
    } catch (err: any) {
      setActionError(err.message || 'Failed to restore project');
    } finally {
      setActionBusyId(null);
    }
  };

  const handlePermanentDelete = async (projectId: string, projectName: string) => {
    if (!canPermanentDelete) return;
    setActionError(null);
    setActionBusyId(projectId);
    try {
      const impact = await fetchPermanentDeleteImpact(projectId);
      const summary = `Permanently delete "${projectName}"?\n\nThis irreversibly removes:\n- ${impact.counts.versions} design versions\n- ${impact.counts.files} stored files\n- ${impact.counts.reports} reports\n- ${impact.counts.analyses} analysis runs\n- ${impact.counts.conversations} conversations`;
      if (!window.confirm(summary)) {
        setActionBusyId(null);
        return;
      }
      await permanentlyDeleteProjectRecord(projectId);
    } catch (err: any) {
      setActionError(err.message || 'Failed to permanently delete project');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDuplicate = async (e: React.MouseEvent, project: Project) => {
    e.stopPropagation();
    if (!canMutate) return;
    setActionError(null);
    setActionBusyId(project.id);
    try {
      await duplicateProjectRecord(project.id);
    } catch (err: any) {
      setActionError(err.message || 'Failed to duplicate project');
    } finally {
      setActionBusyId(null);
    }
  };

  const handleToggleArchive = async (e: React.MouseEvent, project: Project) => {
    e.stopPropagation();
    if (!canMutate) return;
    setActionError(null);
    setActionBusyId(project.id);
    try {
      if (project.status === 'Archived') {
        await unarchiveProjectRecord(project.id);
      } else {
        await archiveProjectRecord(project.id);
      }
    } catch (err: any) {
      setActionError(err.message || 'Failed to update archive status');
    } finally {
      setActionBusyId(null);
    }
  };

  const startEditProject = (e: React.MouseEvent, project: Project) => {
    e.stopPropagation();
    setEditProject(project);
  };

  const handleCreateSubmit = async (values: ProjectFormValues) => {
    const created = await createNewProject(values);
    navigate(`/projects/${created.id}`);
  };

  const handleEditSubmit = async (values: ProjectFormValues) => {
    if (!editProject) return;
    await updateProjectMeta(editProject.id, values);
  };

  const handleProjectClick = (project: Project) => {
    setActiveProject(project);
    navigate(`/projects/${project.id}`);
  };

  const filteredProjects = useMemo(
    () => sortProjects(filterProjects(allProjects, search, selectedFilter), sortBy, sortDir),
    [allProjects, search, selectedFilter, sortBy, sortDir]
  );

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 animate-fade-in text-[#172033] dark:text-[#FFFFFF] max-w-7xl mx-auto font-sans">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 pb-4 border-b border-[#D9DFED] dark:border-[#28344E]">
        <div>
          <div className="text-xs font-mono uppercase tracking-wider text-[#315EDE] mb-1 font-bold">
            Project Repositories
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#172033] dark:text-[#FFFFFF] font-display">
            Engineering Projects & CAD Assemblies
          </h1>
          <p className="text-xs text-[#64708A] font-medium mt-1">
            Parametric powertrain shafts, reduction gearboxes, and certified mechanical assemblies.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-[8px] border border-[#D9DFED] dark:border-[#28344E] bg-[#FFFFFF] dark:bg-[#172033] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('active')}
              className={`px-3 py-1.5 rounded-[6px] text-xs font-semibold transition-colors ${
                viewMode === 'active'
                  ? 'bg-[#315EDE] text-white'
                  : 'text-[#64708A] hover:text-[#172033] dark:hover:text-white'
              }`}
            >
              Active ({allProjects.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('deleted')}
              className={`px-3 py-1.5 rounded-[6px] text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                viewMode === 'deleted'
                  ? 'bg-[#315EDE] text-white'
                  : 'text-[#64708A] hover:text-[#172033] dark:hover:text-white'
              }`}
            >
              <Trash2 size={12} />
              Deleted Items
            </button>
          </div>

          {canMutate && (
            <button
              onClick={() => setCreateOpen(true)}
              className="btn-primary text-xs font-semibold py-2 px-4 rounded-[8px] shadow-blueGlow flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              <span>New Project</span>
            </button>
          )}
        </div>
      </div>

      {(actionError || projectsError) && (
        <div className="p-3 rounded-[8px] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle size={14} />
          <span>{actionError || projectsError}</span>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 transform -translate-y-1/2 text-[#64708A]" />
          <input
            type="text"
            placeholder="Search projects, alloys, tags, diameters..."
            className="w-full pl-9 pr-4 py-2 bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] rounded-[8px] text-xs text-[#172033] dark:text-[#FFFFFF] placeholder-[#64708A] font-medium focus:outline-none focus:border-[#315EDE] transition-colors shadow-xs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {/* Sort Controls */}
        <div className="flex items-center gap-2">
          <label htmlFor="project-sort" className="text-[11px] font-mono text-[#64708A] uppercase tracking-wider">Sort</label>
          <select
            id="project-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as ProjectSortBy)}
            className="px-2 py-1.5 bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] rounded-[8px] text-xs font-semibold text-[#172033] dark:text-white focus:outline-none focus:border-[#315EDE]"
          >
            <option value="lastModified">Last modified</option>
            <option value="created">Creation date</option>
            <option value="name">Name</option>
            <option value="status">Status</option>
            <option value="progress">Progress</option>
          </select>
          <button
            type="button"
            onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
            className="px-2.5 py-1.5 rounded-[8px] border border-[#D9DFED] dark:border-[#28344E] bg-[#FFFFFF] dark:bg-[#172033] text-xs font-semibold text-[#64708A]"
            title="Toggle sort direction"
          >
            {sortDir === 'desc' ? 'Descending' : 'Ascending'}
          </button>
        </div>

        {/* Filter Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
          {(['All', 'Shafts', 'Gears', 'In Progress', 'Review', 'Archived'] as const).map((filter) => (
            <button
              key={filter}
              onClick={() => setSelectedFilter(filter)}
              className={`px-3 py-1.5 rounded-[8px] text-xs font-semibold transition-colors shrink-0 ${
                selectedFilter === filter
                  ? 'bg-[#315EDE] text-[#FFFFFF] shadow-blueGlow'
                  : 'bg-[#FFFFFF] dark:bg-[#172033] text-[#64708A] hover:text-[#172033] dark:hover:text-[#FFFFFF] border border-[#D9DFED] dark:border-[#28344E]'
              }`}
            >
              {filter}
            </button>
          ))}
        </div>
      </div>

      {/* Deleted Items View */}
      {viewMode === 'deleted' ? (
        <div className="space-y-3">
          {deletedProjects.length === 0 ? (
            <div className="py-16 text-center text-[#64708A] font-mono text-xs border border-dashed border-[#D9DFED] dark:border-[#28344E] rounded-[12px]">
              No soft-deleted projects awaiting recovery.
            </div>
          ) : (
            deletedProjects.map((proj) => (
              <div
                key={proj.id}
                className="p-4 rounded-[12px] bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div>
                  <h3 className="text-sm font-bold">{proj.name}</h3>
                  <p className="text-xs text-[#64708A] mt-0.5">
                    Deleted {new Date(proj.deletedAt).toLocaleString()} · Recoverable until {new Date(proj.recoveryDeadline).toLocaleDateString()}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {canMutate && (
                    <button
                      type="button"
                      disabled={actionBusyId === proj.id}
                      onClick={() => handleRestore(proj.id)}
                      className="px-3 py-1.5 rounded-[8px] bg-[#315EDE] text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#244BC0] disabled:opacity-50"
                    >
                      <RotateCcw size={13} />
                      Restore
                    </button>
                  )}
                  {canPermanentDelete && (
                    <button
                      type="button"
                      disabled={actionBusyId === proj.id}
                      onClick={() => handlePermanentDelete(proj.id, proj.name)}
                      className="px-3 py-1.5 rounded-[8px] border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 text-xs font-semibold flex items-center gap-1.5 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
                    >
                      <Trash2 size={13} />
                      Permanent Delete
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      ) : isLoadingProjects ? (
        <div className="py-16 text-center text-[#64708A] font-mono text-xs border border-dashed border-[#D9DFED] dark:border-[#28344E] rounded-[12px]">
          Loading projects from the server...
        </div>
      ) : (
      /* Projects Grid */
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {filteredProjects.map((project) => {
          const material = allMaterials.find((m) => m.id === project.parameters.materialId);

          return (
            <div
              key={project.id}
              onClick={() => handleProjectClick(project)}
              className="p-4 rounded-[12px] bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] hover:border-[#315EDE] shadow-panel hover:shadow-blueGlow cursor-pointer flex flex-col justify-between transition-all group"
            >
              <div>
                {/* CAD Schematic Thumbnail */}
                <div className="h-28 w-full bg-[#F2F4FA] dark:bg-[#111827] rounded-[8px] mb-3 border border-[#D9DFED] dark:border-[#28344E] relative overflow-hidden flex items-center justify-center">
                  <svg width="100%" height="100%" viewBox="0 0 240 70" className="opacity-90">
                    <line x1="20" y1="35" x2="220" y2="35" stroke="#D9DFED" strokeWidth="1" strokeDasharray="4,3" />
                    {/* Bearings */}
                    <rect x="42" y="21" width="14" height="28" rx="2" fill="#FFFFFF" stroke="#64708A" strokeWidth="1" />
                    <rect x="184" y="21" width="14" height="28" rx="2" fill="#FFFFFF" stroke="#64708A" strokeWidth="1" />
                    {/* Shaft Cylinder */}
                    <rect x="56" y="25" width="128" height="20" rx="2" fill="#E9EDF7" stroke="#315EDE" strokeWidth="1.2" />
                    {/* Gear Pinion */}
                    <rect x="110" y="14" width="20" height="42" rx="2" fill="#FFFFFF" stroke="#7653C9" strokeWidth="1.4" />
                    {/* Dimension text */}
                    <text x="120" y="64" fill="#64708A" fontSize="8" fontFamily="IBM Plex Mono, monospace" textAnchor="middle" fontWeight="bold">
                      {project.parameters.diameter > 0 && project.parameters.length > 0
                        ? `⌀${project.parameters.diameter} × ${project.parameters.length}mm`
                        : 'No dimensions recorded'}
                    </text>
                  </svg>

                  <div className="absolute top-2 right-2">
                    <span className={`text-[10px] font-mono font-bold uppercase px-2 py-0.5 rounded-[4px] border ${
                      project.status === 'Completed'
                        ? 'bg-[#39866B]/15 text-[#39866B] border-[#39866B]/30'
                        : project.status === 'Review'
                        ? 'bg-[#C78B3B]/15 text-[#C78B3B] border-[#C78B3B]/30'
                        : 'bg-[#315EDE]/10 text-[#315EDE] border-[#315EDE]/20'
                    }`}>
                      {project.status}
                    </span>
                  </div>
                </div>

                {/* Title & Type */}
                {(<>)
                    <div className="mb-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-bold text-[#172033] dark:text-[#FFFFFF] group-hover:text-[#315EDE] transition-colors truncate">
                          {project.name}
                        </h3>
                        <ArrowUpRight size={14} className="text-[#315EDE] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                      </div>
                      <span className="text-[11px] text-[#64708A] font-mono">
                        {project.projectCode ? `${project.projectCode} · ` : ''}{project.type} · {project.engineeringCategory || 'Mechanical Design'}
                      </span>
                      <span className="block text-[10px] text-[#64708A] font-mono mt-0.5">
                        Created {new Date(project.created).toLocaleDateString()}
                        {(project.componentCount ?? 0) > 0 ? ` · ${project.componentCount} components` : ''}
                        {(project.reportCount ?? 0) > 0 ? ` · ${project.reportCount} reports` : ''}
                        {project.lastAnalysisStatus ? ` · Last analysis: ${project.lastAnalysisStatus}` : ''}
                      </span>
                    </div>

                    <p className="text-xs text-[#64708A] mb-4 line-clamp-2">
                      {project.description || 'No description recorded.'}
                    </p>
                  </>)}

                {/* Key Parameters Grid */}
                <div className="bg-[#F8FAFC] dark:bg-[#1A2234] p-2.5 rounded-[8px] grid grid-cols-2 gap-2 mb-4 border border-[#D9DFED] dark:border-[#28344E] font-mono text-xs">
                  <div>
                    <span className="text-[#64708A] block text-[9px] uppercase font-bold">Material</span>
                    <span className="text-[#172033] dark:text-[#FFFFFF] font-semibold truncate block text-[11px]">
                      {material?.name || project.parameters.materialId || 'Not selected'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#64708A] block text-[9px] uppercase font-bold">Torque</span>
                    <span className="text-[#172033] dark:text-[#FFFFFF] font-semibold text-[11px]">{project.parameters.torque > 0 ? `${project.parameters.torque} N·m` : '—'}</span>
                  </div>
                  <div>
                    <span className="text-[#64708A] block text-[9px] uppercase font-bold">Speed</span>
                    <span className="text-[#172033] dark:text-[#FFFFFF] font-semibold text-[11px]">{project.parameters.rpm > 0 ? `${project.parameters.rpm} RPM` : '—'}</span>
                  </div>
                  <div>
                    <span className="text-[#64708A] block text-[9px] uppercase font-bold">Target FoS</span>
                    <span className="text-[#39866B] font-bold text-[11px]">{project.parameters.safetyFactor > 0 ? `${project.parameters.safetyFactor}x` : '—'}</span>
                  </div>
                </div>
              </div>

              <div>
                {/* Progress */}
                <div className="space-y-1 mb-3">
                  <div className="flex justify-between text-[11px] font-mono text-[#64708A]">
                    <span>Design Milestone</span>
                    <span className="text-[#172033] dark:text-[#FFFFFF] font-semibold">{project.progress}%</span>
                  </div>
                  <div className="h-1.5 w-full bg-[#E9EDF7] dark:bg-[#1A2234] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-[#315EDE] to-[#7653C9] rounded-full"
                      style={{ width: `${project.progress}%` }}
                    />
                  </div>
                </div>

                {/* Footer Tags & Modified */}
                <div className="flex justify-between items-center text-[10px] text-[#64708A] pt-2.5 border-t border-[#D9DFED] dark:border-[#28344E] font-mono">
                  <div className="flex gap-1 overflow-hidden">
                    {project.tags.slice(0, 2).map((t) => (
                      <span key={t} className="px-1.5 py-0.5 rounded-[4px] bg-[#E9EDF7] dark:bg-[#1A2234] text-[#172033] dark:text-[#FFFFFF] text-[10px]">
                        #{t}
                      </span>
                    ))}
                  </div>
                  <span className="flex items-center gap-1 shrink-0">
                    <span className="flex items-center gap-1 mr-1">
                      <Clock size={11} />
                      {new Date(project.lastModified).toLocaleDateString()}
                    </span>
                    {canMutate && (
                      <>
                        <button
                          type="button"
                          disabled={actionBusyId === project.id}
                          onClick={(e) => startEditProject(e, project)}
                          className="p-1 rounded hover:bg-[#EFF6FF] dark:hover:bg-[#1E3A5F] text-[#64708A] hover:text-[#315EDE] transition-colors"
                          title="Rename or edit project purpose"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === project.id}
                          onClick={(e) => handleDuplicate(e, project)}
                          className="p-1 rounded hover:bg-[#EFF6FF] dark:hover:bg-[#1E3A5F] text-[#64708A] hover:text-[#315EDE] transition-colors"
                          title="Duplicate project safely"
                        >
                          <Copy size={12} />
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === project.id}
                          onClick={(e) => handleToggleArchive(e, project)}
                          className="p-1 rounded hover:bg-[#FFFBEB] dark:hover:bg-[#451A03]/40 text-[#64708A] hover:text-[#D97706] transition-colors"
                          title={project.status === 'Archived' ? 'Restore archived project' : 'Archive project'}
                        >
                          {project.status === 'Archived' ? <ArchiveRestore size={12} /> : <Archive size={12} />}
                        </button>
                        <button
                          type="button"
                          disabled={actionBusyId === project.id}
                          onClick={(e) => handleSoftDelete(e, project)}
                          className="p-1 rounded hover:bg-red-50 dark:hover:bg-red-950/40 text-[#64708A] hover:text-red-600 transition-colors"
                          title="Move project to Deleted Items"
                        >
                          <Trash2 size={12} />
                        </button>
                      </>
                    )}
                  </span>
                </div>
              </div>
            </div>
          );
        })}

        {filteredProjects.length === 0 && (
          <div className="col-span-full py-16 text-center text-[#64708A] font-mono text-xs">
            No engineering assemblies matching search criteria.
          </div>
        )}
      </div>
      )}

      <ProjectFormModal
        isOpen={createOpen}
        mode="create"
        onClose={() => setCreateOpen(false)}
        onSubmit={handleCreateSubmit}
      />
      <ProjectFormModal
        isOpen={Boolean(editProject)}
        mode="edit"
        project={editProject}
        onClose={() => setEditProject(null)}
        onSubmit={handleEditSubmit}
      />
    </div>
  );
}
