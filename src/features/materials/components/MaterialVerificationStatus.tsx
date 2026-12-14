import React from 'react';
import { ShieldAlert, ShieldCheck, Archive } from 'lucide-react';

interface MaterialVerificationStatusProps {
  verificationStatus?: string | null;
  resourceOrigin?: string | null;
  isArchived?: boolean;
}

export default function MaterialVerificationStatus({
  verificationStatus,
  resourceOrigin,
  isArchived = false,
}: MaterialVerificationStatusProps) {
  if (isArchived) {
    return (
      <span
        data-testid="material-verification-badge"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[10px] font-mono font-bold bg-[#F1F5F9] dark:bg-[#1E293B] text-[#64748B] border-[#CBD5E1] dark:border-[#334155]"
      >
        <Archive className="w-3 h-3 shrink-0" />
        <span>ARCHIVED</span>
      </span>
    );
  }

  const isVerified = verificationStatus === 'verified';

  if (isVerified) {
    return (
      <span
        data-testid="material-verification-badge"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[10px] font-mono font-bold bg-[#ECFDF5] dark:bg-[#052E16]/40 text-[#047857] dark:text-[#6EE7B7] border-[#A7F3D0] dark:border-[#16A34A]/40"
      >
        <ShieldCheck className="w-3 h-3 shrink-0" />
        <span>VERIFIED SOURCE</span>
      </span>
    );
  }

  const originLabel = resourceOrigin === 'user' ? 'USER-ENTERED · UNVERIFIED' : 'HANDBOOK · UNVERIFIED';

  return (
    <span
      data-testid="material-verification-badge"
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[10px] font-mono font-bold bg-[#FFFBEB] dark:bg-[#451A03]/40 text-[#B45309] dark:text-[#FCD34D] border-[#FDE68A] dark:border-[#D97706]/40"
    >
      <ShieldAlert className="w-3 h-3 shrink-0" />
      <span>{originLabel}</span>
    </span>
  );
}
