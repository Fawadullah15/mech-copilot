import React from 'react';
import { BrowserRouter } from 'react-router-dom';
import { AppProvider } from '../context/AppContext';
import { ThemeProvider } from '../design-system/ThemeContext';
import { CopilotProvider } from '../features/copilot/hooks/useCopilot';

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected workstation error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center bg-[#F5F7FB] dark:bg-[#0A1120] p-6 text-center text-[#0F172A] dark:text-[#F0F4FA]">
          <h2 className="text-lg font-semibold mb-2">
            Quantum MechAI UI Recovered From Rendering Error
          </h2>
          <p className="text-xs font-mono text-[#64748B] max-w-lg mb-4">{this.state.message}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 rounded-md bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8]"
          >
            Reload Workstation
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AppErrorBoundary>
          <AppProvider>
            <CopilotProvider>{children}</CopilotProvider>
          </AppProvider>
        </AppErrorBoundary>
      </ThemeProvider>
    </BrowserRouter>
  );
}
