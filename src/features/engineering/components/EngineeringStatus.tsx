import React from 'react';
import {
  CheckCircle2,
  XCircle,
  ShieldAlert,
  AlertTriangle,
  Ban,
  HelpCircle,
} from 'lucide-react';
import type { EngineeringStatusKind } from '../types/engineering.types';

interface EngineeringStatusProps {
  status: string;
  isStale?: boolean;
  staleReasons?: string[];
}

export function normalizeEngineeringStatus(status?: string | null): EngineeringStatusKind {
  const upper = String(status || '').toUpperCase();
  if (upper === 'PASSED' || upper === 'PASS') return 'PASSED';
  if (upper === 'FAILED' || upper === 'FAIL') return 'FAILED';
  if (upper === 'UNVERIFIED' || upper === 'WARNING') return 'UNVERIFIED';
  if (upper === 'NEEDS_INPUT' || upper === 'INPUT_INCOMPLETE') return 'NEEDS_INPUT';
  if (upper === 'UNSUPPORTED' || upper === 'UNSUPPORTED_MODEL') return 'UNSUPPORTED';
  return 'ERROR';
}

export default function EngineeringStatus({
  status,
  isStale = false,
  staleReasons = [],
}: EngineeringStatusProps) {
  const normalized = normalizeEngineeringStatus(status);

  const badgeConfig: Record<
    EngineeringStatusKind,
    { label: string; className: string; Icon: React.ComponentType<{ className?: string }> }
  > = {
    PASSED: {
      label: 'PASSED',
      className:
        'bg-[#ECFDF5] dark:bg-[#052E16]/40 text-[#047857] dark:text-[#6EE7B7] border-[#A7F3D0] dark:border-[#16A34A]/40',
      Icon: CheckCircle2,
    },
    FAILED: {
      label: 'FAILED',
      className:
        'bg-[#FEF2F2] dark:bg-[#450A0A]/40 text-[#B91C1C] dark:text-[#FCA5A5] border-[#FECACA] dark:border-[#DC2626]/40',
      Icon: XCircle,
    },
    UNVERIFIED: {
      label: 'UNVERIFIED',
      className:
        'bg-[#FFFBEB] dark:bg-[#451A03]/40 text-[#B45309] dark:text-[#FCD34D] border-[#FDE68A] dark:border-[#D97706]/40',
      Icon: ShieldAlert,
    },
    NEEDS_INPUT: {
      label: 'NEEDS_INPUT',
      className:
        'bg-[#EFF6FF] dark:bg-[#1E3A5F]/40 text-[#1D4ED8] dark:text-[#93C5FD] border-[#BFDBFE] dark:border-[#2563EB]/40',
      Icon: HelpCircle,
    },
    UNSUPPORTED: {
      label: 'UNSUPPORTED',
      className:
        'bg-[#F8FAFC] dark:bg-[#1E293B] text-[#475569] dark:text-[#CBD5E1] border-[#CBD5E1] dark:border-[#475569]',
      Icon: Ban,
    },
    ERROR: {
      label: 'ERROR',
      className:
        'bg-[#FEF2F2] dark:bg-[#450A0A]/40 text-[#B91C1C] dark:text-[#FCA5A5] border-[#FECACA] dark:border-[#DC2626]/40',
      Icon: AlertTriangle,
    },
  };

  const { label, className, Icon } = badgeConfig[normalized];

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <span
        data-testid="engineering-status-badge"
        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[5px] border text-[11px] font-mono font-bold ${className}`}
      >
        <Icon className="w-3.5 h-3.5 shrink-0" />
        <span>{label}</span>
      </span>

      {isStale && (
        <span
          data-testid="engineering-stale-badge"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] bg-[#FEF3C7] dark:bg-[#78350F]/40 border border-[#F59E0B]/40 text-[#92400E] dark:text-[#FDE68A] text-[10px] font-mono font-bold"
        >
          <AlertTriangle className="w-3 h-3 shrink-0" />
          <span>
            STALE ({staleReasons.length > 0 ? staleReasons.join(', ') : 'PROJECT_INPUTS_UPDATED'})
          </span>
        </span>
      )}
    </div>
  );
}
