import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AlertCircle, FolderOpen, LayoutGrid } from 'lucide-react';
import { DEFAULT_AUTHENTICATED_PATH } from './routeConfig';

export default function NotFoundPage() {
  const location = useLocation();

  return (
    <div
      data-testid="not-found-page"
      className="flex min-h-[calc(100vh-62px)] w-full items-center justify-center p-6 bg-[#F5F7FB] dark:bg-[#0A1120] text-[#0F172A] dark:text-[#F0F4FA]"
    >
      <div className="max-w-md w-full rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] p-6 shadow-sm space-y-4">
        <div className="flex items-center gap-2.5 text-[#DC2626] dark:text-[#F87171]">
          <AlertCircle size={20} className="shrink-0" />
          <span className="text-xs font-mono uppercase tracking-wider font-semibold">
            404 · Route Not Found
          </span>
        </div>

        <div className="space-y-1.5">
          <h1 className="text-lg font-semibold text-[#0F172A] dark:text-white">
            Unknown Workstation Route
          </h1>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
            The requested path{' '}
            <code className="px-1.5 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B2942] font-mono text-[11px] text-[#0F172A] dark:text-white">
              {location.pathname}
            </code>{' '}
            does not match any active engineering workstation route.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2">
          <Link
            to={DEFAULT_AUTHENTICATED_PATH}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold transition-colors"
          >
            <LayoutGrid size={14} />
            <span>Go to Dashboard</span>
          </Link>
          <Link
            to="/projects"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] text-[#334155] dark:text-[#CBD5E1] hover:bg-[#F8FAFC] dark:hover:bg-[#1B2942] text-xs font-medium transition-colors"
          >
            <FolderOpen size={14} />
            <span>Open Projects</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
