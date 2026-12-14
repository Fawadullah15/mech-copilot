import React, { useState } from 'react';
import { AlertCircle, Calculator, CheckCircle2, Plus, RefreshCw } from 'lucide-react';
import { useApp } from '../../../context/AppContext';
import { useMaterialsCatalog } from '../hooks/useMaterialsCatalog';
import { useProjectMaterial } from '../hooks/useProjectMaterial';
import MaterialSearch from '../components/MaterialSearch';
import MaterialFilters from '../components/MaterialFilters';
import MaterialCatalog from '../components/MaterialCatalog';
import MaterialDetails from '../components/MaterialDetails';
import MaterialSelectionDialog from '../components/MaterialSelectionDialog';
import MaterialComparisonPanel from '../components/MaterialComparisonPanel';
import MaterialSelectionPanel from '../components/MaterialSelectionPanel';
import IncompleteMaterialsPanel from '../components/IncompleteMaterialsPanel';

export default function MaterialsPage() {
  const {
    authUser,
    activeProject,
    allMaterials,
    refreshMaterials,
    reloadActiveProjectFromServer,
    setActivePage,
  } = useApp();

  const canWriteMaterials = Boolean(
    authUser && ['owner', 'administrator', 'engineer'].includes(authUser.role)
  );
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'catalog' | 'compare' | 'select' | 'incomplete'>('catalog');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const toggleCompare = (materialId: string) =>
    setCompareIds((prev) =>
      prev.includes(materialId) ? prev.filter((id) => id !== materialId) : prev.length >= 6 ? prev : [...prev, materialId]
    );

  const {
    filteredMaterials,
    categories,
    filters,
    setFilters,
    loading: catalogLoading,
    error: catalogError,
    reloadCatalog,
    inspectedMaterial,
    inspectedMaterialId,
    setInspectedMaterialId,
    revisions,
    loadingDetails,
    createCustomMaterial,
    toggleArchiveMaterial,
  } = useMaterialsCatalog(allMaterials, refreshMaterials);

  const {
    selection: projectSelection,
    saving: assigningMaterial,
    error: projectMaterialError,
    saveSuccess,
    assignMaterialToProject,
  } = useProjectMaterial(activeProject?.id ?? null, reloadActiveProjectFromServer);

  const activeProjectMaterialId =
    projectSelection?.materialId || activeProject?.parameters?.materialId || null;

  return (
    <div
      data-testid="materials-page"
      className="p-4 sm:p-6 max-w-7xl mx-auto space-y-5 text-[#0F172A] dark:text-[#F0F4FA]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E2E8F0] dark:border-[#1E2D45]">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-wider text-[#2563EB] font-semibold">
            Engineering Resource Catalog
          </div>
          <h1 className="text-xl font-bold tracking-tight">Materials &amp; Provenance</h1>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
            {activeProject
              ? `Active Project: ${activeProject.name} · Current Material: ${
                  projectSelection?.materialName || activeProjectMaterialId || 'None selected'
                }`
              : 'Browse catalog records. Select or create a persisted project to assign a project material.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => reloadCatalog()}
            disabled={catalogLoading}
            className="px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-xs font-medium flex items-center gap-1.5 hover:border-[#2563EB] disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${catalogLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          {activeProject && (
            <button
              type="button"
              onClick={() => setActivePage('engineering')}
              className="px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-xs font-medium flex items-center gap-1.5 hover:border-[#2563EB]"
            >
              <Calculator className="w-3.5 h-3.5" />
              <span>Engineering</span>
            </button>
          )}

          {canWriteMaterials && (
            <button
              type="button"
              data-testid="open-add-material-btn"
              onClick={() => setIsAddDialogOpen(true)}
              className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Custom Material</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banners */}
      {(catalogError || projectMaterialError) && (
        <div className="p-3 rounded-[8px] border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] text-xs font-mono flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{catalogError || projectMaterialError}</span>
        </div>
      )}

      {saveSuccess && (
        <div
          data-testid="project-material-saved-banner"
          className="p-3 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] text-[#047857] text-xs font-mono flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{saveSuccess}</span>
        </div>
      )}

      {/* Phase 6 F3 workspace tabs */}
      <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Materials workspace">
        {(
          [
            ['catalog', 'Catalog'],
            ['compare', `Compare${compareIds.length > 0 ? ` (${compareIds.length})` : ''}`],
            ['select', 'Select for Shaft'],
            ...(canWriteMaterials ? [['incomplete', 'Incomplete Review']] : []),
          ] as Array<[typeof activeTab, string]>
        ).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            data-testid={`materials-tab-${tab}`}
            onClick={() => setActiveTab(tab)}
            className={`px-3 py-1.5 rounded-[6px] border text-xs font-semibold ${
              activeTab === tab
                ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E3A5F] text-[#1D4ED8] dark:text-[#93C5FD]'
                : 'border-[#E2E8F0] dark:border-[#334155] hover:border-[#2563EB]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'compare' && (
        <MaterialComparisonPanel
          materials={filteredMaterials}
          compareIds={compareIds}
          onToggleCompare={toggleCompare}
        />
      )}

      {activeTab === 'select' && (
        <MaterialSelectionPanel
          hasActiveProject={Boolean(activeProject)}
          assigning={assigningMaterial}
          onAssignToProject={assignMaterialToProject}
        />
      )}

      {activeTab === 'incomplete' && canWriteMaterials && (
        <IncompleteMaterialsPanel
          onInspect={(materialId) => {
            setInspectedMaterialId(materialId);
            setActiveTab('catalog');
          }}
        />
      )}

      {activeTab === 'catalog' && (
        <>
      {/* Search & Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <MaterialSearch
          value={filters.searchQuery}
          onChange={(searchQuery) => setFilters({ ...filters, searchQuery })}
        />
        <MaterialFilters categories={categories} filters={filters} onChange={setFilters} />
      </div>

      {/* Master-Detail Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5">
          <MaterialCatalog
            materials={filteredMaterials}
            inspectedMaterialId={inspectedMaterial?.id || ''}
            projectMaterialId={activeProjectMaterialId}
            onSelectInspect={setInspectedMaterialId}
            compareIds={compareIds}
            onToggleCompare={toggleCompare}
          />
        </div>

        <div className="lg:col-span-7">
          <MaterialDetails
            material={inspectedMaterial}
            hasActiveProject={Boolean(activeProject)}
            isAssignedToProject={Boolean(
              activeProject && inspectedMaterial && activeProjectMaterialId === inspectedMaterial.id
            )}
            canWriteProject={canWriteMaterials}
            canWriteMaterials={canWriteMaterials}
            assigning={assigningMaterial}
            revisions={revisions}
            loadingDetails={loadingDetails}
            onAssignToProject={assignMaterialToProject}
            onArchiveToggle={toggleArchiveMaterial}
            onOpenProjects={() => setActivePage('projects')}
          />
        </div>
      </div>
        </>
      )}

      <MaterialSelectionDialog
        isOpen={isAddDialogOpen}
        onClose={() => setIsAddDialogOpen(false)}
        onSubmit={createCustomMaterial}
      />
    </div>
  );
}
