import React from 'react';
import { BookOpen, ExternalLink } from 'lucide-react';
import type { Material } from '../../../types';

interface MaterialSourcePanelProps {
  material: Material;
}

export default function MaterialSourcePanel({ material }: MaterialSourcePanelProps) {
  const source = material.source;

  return (
    <div
      data-testid="material-source-panel"
      className="p-3.5 rounded-[8px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526] space-y-2 text-xs"
    >
      <div className="flex items-center gap-1.5 font-semibold text-[#0F172A] dark:text-white">
        <BookOpen className="w-3.5 h-3.5 text-[#2563EB]" />
        <span>Source &amp; Provenance</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono">
        <div>
          <span className="text-[#64748B] block text-[10px]">Origin</span>
          <span>
            {material.resourceOrigin === 'user' ? 'User-Entered Catalog' : 'System Handbook Catalog'}
          </span>
        </div>
        <div>
          <span className="text-[#64748B] block text-[10px]">Standard / Spec</span>
          <span>{material.specification || material.standardDesignation || 'Not specified'}</span>
        </div>
        <div>
          <span className="text-[#64748B] block text-[10px]">Source Record</span>
          <span>{source?.sourceName || material.sourceCitation || 'None attached'}</span>
        </div>
        <div>
          <span className="text-[#64748B] block text-[10px]">Document / Revision</span>
          <span>
            {source?.documentId || 'N/A'}
            {source?.publicationDate ? ` (${source.publicationDate})` : ''}
          </span>
        </div>
      </div>

      {source?.referenceUrl && (
        <a
          href={source.referenceUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-[11px] text-[#2563EB] hover:underline"
        >
          <span>Reference Link</span>
          <ExternalLink className="w-3 h-3" />
        </a>
      )}

      {material.verificationStatus !== 'verified' && (
        <p className="text-[11px] text-[#92400E] dark:text-[#FCD34D] leading-relaxed">
          Unverified provenance: static shaft calculations using this material will be marked{' '}
          <code className="font-mono font-bold">UNVERIFIED</code> until backed by a verified technical source.
        </p>
      )}
    </div>
  );
}
