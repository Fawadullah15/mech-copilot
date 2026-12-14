import React from 'react';
import { History, Loader2 } from 'lucide-react';
import type { MaterialRevisionDTO } from '../types/materials.types';

interface MaterialRevisionHistoryProps {
  revisions: MaterialRevisionDTO[];
  loading: boolean;
}

export default function MaterialRevisionHistory({
  revisions,
  loading,
}: MaterialRevisionHistoryProps) {
  return (
    <div
      data-testid="material-revision-history"
      className="p-3.5 rounded-[8px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#0D1526] space-y-2 text-xs"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-semibold text-[#0F172A] dark:text-white">
          <History className="w-3.5 h-3.5 text-[#2563EB]" />
          <span>Catalog Revision History ({revisions.length})</span>
        </div>
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2563EB]" />}
      </div>

      {!loading && revisions.length === 0 ? (
        <p className="text-[11px] text-[#64748B]">
          No revision mutations recorded for this catalog entry. Historical calculations retain their own immutable snapshots.
        </p>
      ) : (
        <div className="space-y-1.5 max-h-[160px] overflow-y-auto">
          {revisions.map((rev) => (
            <div
              key={rev.id}
              className="p-2 rounded border border-[#E2E8F0] dark:border-[#1E2D45] text-[11px] font-mono flex items-center justify-between gap-2"
            >
              <div>
                <span className="font-bold uppercase">{rev.changeType}</span>
                <span className="text-[#64748B] ml-2">by {rev.changedBy}</span>
              </div>
              <span className="text-[10px] text-[#64748B]">
                {new Date(rev.changedAt).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
