import React from 'react';
import { useApp } from '../context/AppContext';
import AuthGate from '../components/AuthGate';
import AppShell from '../layout/AppShell';
import AppRoutes from './AppRoutes';
import { AppProviders } from './AppProviders';

export function AppContent() {
  const appCtx = useApp();
  const { authLoading, isAuthenticated } = appCtx;

  React.useEffect(() => {
    (window as any).__MECH_COPILOT_APP__ = appCtx;
  }, [appCtx]);

  if (authLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-[#F5F7FB] dark:bg-[#0A1120] text-xs font-mono text-slate-500">
        Verifying workstation session...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthGate />;
  }

  return (
    <AppShell>
      <AppRoutes />
    </AppShell>
  );
}

export default function App() {
  return (
    <AppProviders>
      <AppContent />
    </AppProviders>
  );
}
