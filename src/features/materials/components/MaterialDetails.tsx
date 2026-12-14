import React from 'react';
import { Archive, CheckCircle2, FolderOpen, Loader2 } from 'lucide-react';
import type { Material } from '../../../types';
import type { MaterialRevisionDTO } from '../types/materials.types';
import MaterialVerificationStatus from './MaterialVerificationStatus';
import MaterialPropertyTable from './MaterialPropertyTable';
import MaterialSourcePanel from './MaterialSourcePanel';
import MaterialRevisionHistory from './MaterialRevisionHistory';

interface MaterialDetailsProps {
  material: Material | null;
  hasActiveProject: boolean;
  isAssignedToProject: boolean;
  canWriteProject: boolean;
  canWriteMaterials: boolean;
  assigning: boolean;
  revisions: MaterialRevisionDTO[];
  loadingDetails: boolean;
  onAssignToProject: (materialId: string) => void;
  onArchiveToggle: (materialId: string, archived: boolean) => void;
  onOpenProjects: () => void;
}

export default function MaterialDetails({
  material,
  hasActiveProject,
  isAssignedToProject,
  canWriteProject,
  canWriteMaterials,
  assigning,
  revisions,
  loadingDetails,
  onAssignToProject,
  onArchiveToggle,
  onOpenProjects,
}: MaterialDetailsProps) {
  if (!material) {
    return (
      <div className="p-6 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] text-xs text-[#64748B]">
        Select a material from the catalog to inspect its mechanical properties, source provenance, and revision history.
      </div>
    );
  }

  return (
    <div
      data-testid="material-details-panel"
      className="p-5 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-[#0F172A] dark:text-white">{material.name}</h2>
            <MaterialVerificationStatus
              verificationStatus={material.verificationStatus}
              resourceOrigin={material.resourceOrigin}
              isArchived={material.isArchived}
            />
          </div>
          <div className="text-[11px] font-mono text-[#64748B]">
            {material.category}
            {material.designation ? ` · ${material.designation}` : ''}
            {material.heatTreatmentConditions ? ` · ${material.heatTreatmentConditions}` : ''}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasActiveProject ? (
            <button
              type="button"
              data-testid="assign-project-material-btn"
              disabled={
                assigning || !canWriteProject || Boolean(material.isArchived) || isAssignedToProject
              }
              onClick={() => onAssignToProject(material.id)}
              className={`px-3 py-1.5 rounded-[6px] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60 ${
                isAssignedToProject
                  ? 'bg-[#ECFDF5] text-[#047857] border border-[#A7F3D0]'
                  : 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
              }`}
            >
              {assigning ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>
                {isAssignedToProject ? 'Selected for Project' : 'Select for Active Project'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenProjects}
              className="px-3 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-xs font-medium flex items-center gap-1.5 hover:border-[#2563EB]"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Open Projects to Assign</span>
            </button>
          )}

          {canWriteMaterials && material.resourceOrigin === 'user' && (
            <button
              type="button"
              onClick={() => onArchiveToggle(material.id, !material.isArchived)}
              className="px-2.5 py-1.5 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-xs font-medium flex items-center gap-1 hover:border-[#DC2626]"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>{material.isArchived ? 'Restore' : 'Archive'}</span>
            </button>
          )}
        </div>
      </div>

      {material.description && (
        <p className="text-xs text-[#475569] dark:text-[#CBD5E1] leading-relaxed">
          {material.description}
        </p>
      )}

      <MaterialPropertyTable material={material} />
      <MaterialSourcePanel material={material} />
      <MaterialRevisionHistory revisions={revisions} loading={loadingDetails} />
    </div>
  );
}
