import React from 'react';
import { Search, X } from 'lucide-react';

interface MaterialSearchProps {
  value: string;
  onChange: (value: string) => void;
}

export default function MaterialSearch({ value, onChange }: MaterialSearchProps) {
  return (
    <div className="relative flex-1 min-w-[220px]">
      <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="text"
        data-testid="material-search-input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search by name, grade, UNS designation, or standard..."
        className="w-full h-9 pl-8 pr-8 rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#0F172A] text-xs text-[#0F172A] dark:text-white placeholder-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A] dark:hover:text-white"
          aria-label="Clear search"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}
