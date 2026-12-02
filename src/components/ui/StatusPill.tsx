import React from 'react';

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'purple';

const TONE_MAP: Record<StatusTone, string> = {
  neutral: 'bg-slate-100 text-slate-700 border-slate-200',
  info: 'bg-blue-50 text-blue-700 border-blue-200',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  warning: 'bg-amber-50 text-amber-800 border-amber-200',
  danger: 'bg-rose-50 text-rose-700 border-rose-200',
  purple: 'bg-indigo-50 text-indigo-700 border-indigo-200',
};

export function inferStatusTone(status?: string | null): StatusTone {
  const s = String(status || '').toUpperCase();
  if (
    ['COMPLETED', 'APPROVED', 'VERIFIED', 'PASS', 'CLEARED', 'ACCEPTED', 'RELEASED', 'CONFIRMED', 'FINAL', 'DISPATCHED', 'ACTIVE'].includes(
      s
    )
  ) {
    return 'success';
  }
  if (['IN_PROGRESS', 'PARTIALLY_COMPLETED', 'PARTIALLY_FULFILLED', 'PARTIALLY_RECEIVED', 'PARTIALLY_ACCEPTED', 'ISSUED', 'QUOTED', 'PLANNED'].includes(s)) {
    return 'info';
  }
  if (
    ['PENDING_REVIEW', 'PENDING_INSPECTION', 'PENDING_APPROVAL', 'ENGINEERING_REVIEW', 'QUALITY_REVIEW', 'READY_FOR_PLANNING', 'READY_FOR_DISPATCH', 'ON_HOLD', 'REVIEW', 'MISSING_EVIDENCE', 'INPUT_INCOMPLETE', 'STALE', 'WARNING'].includes(
      s
    )
  ) {
    return 'warning';
  }
  if (['FAIL', 'FAIL_OR_OPEN_NCR', 'REJECTED', 'CANCELLED', 'QUARANTINED', 'CRITICAL', 'EXPIRED', 'OPEN', 'EXECUTION_FAILED'].includes(s)) {
    return 'danger';
  }
  if (['DRAFT', 'SCHEDULED'].includes(s)) return 'purple';
  return 'neutral';
}

export function StatusPill({ status, tone }: { status?: string | null; tone?: StatusTone }) {
  const resolved = tone || inferStatusTone(status);
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-mono font-medium uppercase tracking-tight whitespace-nowrap ${TONE_MAP[resolved]}`}
    >
      {status || 'UNKNOWN'}
    </span>
  );
}
