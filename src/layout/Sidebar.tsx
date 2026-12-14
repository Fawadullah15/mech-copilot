import React from 'react';
import { Link, NavLink } from 'react-router-dom';
import { ChevronRight, Cpu, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { DEFAULT_AUTHENTICATED_PATH, PRIMARY_ROUTES } from '../app/routeConfig';

function getInitials(name?: string | null, fallback?: string | null): string {
  if (fallback && fallback.trim()) return fallback.trim().slice(0, 2).toUpperCase();
  if (!name || !name.trim()) return '--';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

export default function Sidebar() {
  const { authUser, authLoading, isMobileMenuOpen, setIsMobileMenuOpen } = useApp();

  const closeMobileMenu = () => {
    if (isMobileMenuOpen) setIsMobileMenuOpen(false);
  };

  const userDisplayName = authUser?.name?.trim() || (authLoading ? 'Loading account...' : 'Account');
  const userSubtitle = authUser
    ? authUser.jobTitle?.trim() || authUser.role || 'Engineer'
    : authLoading
      ? 'Verifying session'
      : 'Signed out';
  const userInitials = authUser ? getInitials(authUser.name, authUser.avatarInitials) : '--';

  return (
    <>
      {/* Mobile Backdrop */}
      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-40 lg:hidden"
          onClick={closeMobileMenu}
        />
      )}

      {/* Global Navigation Sidebar (216px) */}
      <aside
        data-testid="app-sidebar"
        aria-label="Primary navigation"
        className={`${
          isMobileMenuOpen
            ? 'fixed inset-y-0 left-0 z-50 flex shadow-2xl'
            : 'hidden lg:flex'
        } w-[216px] flex-col bg-[#111B2C] text-white border-r border-[#1E2D45] select-none shrink-0 h-full overflow-hidden`}
      >
        {/* Brand Header */}
        <div className="h-[62px] px-3.5 flex items-center gap-2.5 border-b border-[#1E2D45] shrink-0">
          <Link
            to={DEFAULT_AUTHENTICATED_PATH}
            onClick={closeMobileMenu}
            className="flex items-center gap-2.5 flex-1 min-w-0 text-left"
          >
            <div className="w-8 h-8 rounded-[6px] bg-[#2563EB] flex items-center justify-center shrink-0">
              <Cpu size={16} className="text-white" />
            </div>
            <div className="flex flex-col leading-tight min-w-0">
              <span className="text-[13px] font-semibold tracking-tight text-white truncate">
                Quantum MechAI
              </span>
              <span className="text-[10px] text-[#94A3B8] font-normal truncate">
                Engineering Copilot
              </span>
            </div>
          </Link>
          {isMobileMenuOpen && (
            <button
              type="button"
              onClick={closeMobileMenu}
              className="text-[#94A3B8] hover:text-white p-1 rounded hover:bg-[#1B2942] transition-colors shrink-0"
              aria-label="Close navigation menu"
            >
              <X size={15} />
            </button>
          )}
        </div>

        {/* Primary 8-Entry Navigation */}
        <nav className="flex-1 overflow-y-auto px-2.5 py-3 min-h-0">
          <div className="space-y-1">
            {PRIMARY_ROUTES.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.id}
                  to={item.path}
                  onClick={closeMobileMenu}
                  data-testid={`sidebar-nav-${item.id}`}
                  className={({ isActive }) =>
                    `w-full h-9 px-3 rounded-[6px] flex items-center gap-2.5 transition-all duration-150 text-[12px] font-sans text-left relative ${
                      isActive
                        ? 'bg-[#2563EB] text-white font-medium shadow-xs'
                        : 'text-[#94A3B8] hover:text-white hover:bg-[#1B2942] font-normal'
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && (
                        <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 bg-white rounded-r-full" />
                      )}
                      <Icon
                        size={15}
                        className={isActive ? 'text-white shrink-0' : 'text-[#64748B] shrink-0'}
                      />
                      <span className="truncate">{item.label}</span>
                    </>
                  )}
                </NavLink>
              );
            })}
          </div>
        </nav>

        {/* Authenticated User Footer */}
        <div className="p-3 border-t border-[#1E2D45] shrink-0">
          <Link
            to="/settings"
            onClick={closeMobileMenu}
            data-testid="sidebar-user-footer"
            className="w-full flex items-center gap-2.5 text-left rounded-[6px] p-1 -m-1 hover:bg-[#1B2942] transition-colors"
            title="Account & Preferences"
          >
            <div className="w-8 h-8 rounded-full bg-[#2563EB] flex items-center justify-center text-white font-semibold text-[11px] border border-white/15 shrink-0">
              {userInitials}
            </div>
            <div className="flex flex-col leading-tight min-w-0 flex-1">
              <span className="text-[12px] font-medium text-white truncate">
                {userDisplayName}
              </span>
              <span className="text-[10px] text-[#94A3B8] truncate">{userSubtitle}</span>
            </div>
            <ChevronRight size={13} className="text-[#64748B] shrink-0" />
          </Link>
        </div>
      </aside>
    </>
  );
}
