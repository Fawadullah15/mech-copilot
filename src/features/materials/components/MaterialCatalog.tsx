import React from 'react';
import { CheckCircle2 } from 'lucide-react';
import type { Material } from '../../../types';
import MaterialVerificationStatus from './MaterialVerificationStatus';

interface MaterialCatalogProps {
  materials: Material[];
  inspectedMaterialId: string;
  projectMaterialId: string | null;
  onSelectInspect: (materialId: string) => void;
}

export default function MaterialCatalog({
  materials,
  inspectedMaterialId,
  projectMaterialId,
  onSelectInspect,
}: MaterialCatalogProps) {
  if (materials.length === 0) {
    return (
      <div
        data-testid="material-catalog-empty"
        className="p-6 rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] text-center text-xs text-[#64748B]"
      >
        No catalog materials match the active search or filter criteria.
      </div>
    );
  }

  return (
    <div
      data-testid="material-catalog-list"
      className="space-y-2 max-h-[calc(100vh-290px)] overflow-y-auto pr-1"
    >
      {materials.map((mat) => {
        const isInspected = mat.id === inspectedMaterialId;
        const isProjectActive = projectMaterialId === mat.id;

        return (
          <button
            key={mat.id}
            type="button"
            data-testid={`material-card-${mat.id}`}
            onClick={() => onSelectInspect(mat.id)}
            className={`w-full text-left p-3.5 rounded-[8px] border transition-colors ${
              isInspected
                ? 'border-[#2563EB] bg-[#EFF6FF]/60 dark:bg-[#1E3A5F]/40'
                : 'border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] hover:border-[#94A3B8]'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-[#0F172A] dark:text-white truncate">
                    {mat.name}
                  </span>
                  {isProjectActive && (
                    <span
                      data-testid="active-project-material-pill"
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#2563EB] text-white text-[9px] font-mono font-bold shrink-0"
                    >
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      PROJECT
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono text-[#64748B] truncate mt-0.5">
                  {mat.category}
                  {mat.designation ? ` · ${mat.designation}` : ''}
                  {mat.isoMaterialGroup ? ` · ISO ${mat.isoMaterialGroup}` : ''}
                </div>
              </div>
              <MaterialVerificationStatus
                verificationStatus={mat.verificationStatus}
                resourceOrigin={mat.resourceOrigin}
                isArchived={mat.isArchived}
              />
            </div>

            <div className="mt-2 grid grid-cols-3 gap-2 text-[11px] font-mono text-[#334155] dark:text-[#CBD5E1]">
              <div>
                <span className="text-[#64748B] text-[10px] block">Sy</span>
                <span>{mat.yieldStrength} MPa</span>
              </div>
              <div>
                <span className="text-[#64748B] text-[10px] block">E</span>
                <span>{mat.elasticModulus} GPa</span>
              </div>
              <div>
                <span className="text-[#64748B] text-[10px] block">ρ</span>
                <span>{mat.density} kg/m³</span>
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
