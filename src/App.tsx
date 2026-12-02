import React, { Suspense, lazy } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { ThemeProvider } from './design-system/ThemeContext';
import Sidebar from './components/Sidebar';
import TopBar from './components/TopBar';
import CopilotPanel from './components/CopilotPanel';
import DashboardPage from './pages/DashboardPage';
import ProjectsPage from './pages/ProjectsPage';

const DesignWorkspacePage = lazy(() => import('./pages/DesignWorkspacePage'));
const ProjectFilesPage = lazy(() => import('./pages/ProjectFilesPage'));
const AnalysisPage = lazy(() => import('./pages/AnalysisPage'));
const MaterialsPage = lazy(() => import('./pages/MaterialsPage'));
const ManufacturingResourcesPage = lazy(() => import('./pages/ManufacturingResourcesPage'));
const ProcessPlanningPage = lazy(() => import('./pages/ProcessPlanningPage'));
const CncSimulationPage = lazy(() =>
  import('./pages/CncSimulationPage').then((m) => ({ default: m.CncSimulationPage }))
);
const CalculationsPage = lazy(() => import('./pages/CalculationsPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const IndustrialPilotPage = lazy(() => import('./pages/IndustrialPilotPage'));
const BenchmarkValidationPage = lazy(() => import('./pages/BenchmarkValidationPage'));
const TolerancesPage = lazy(() => import('./pages/TolerancesPage'));
const GdtPage = lazy(() => import('./pages/GdtPage'));
const FatiguePage = lazy(() => import('./pages/FatiguePage'));
const BearingsPage = lazy(() => import('./pages/BearingsPage'));
const ConnectionsPage = lazy(() => import('./pages/ConnectionsPage'));
const GearsPage = lazy(() => import('./pages/GearsPage'));
const VibrationPage = lazy(() => import('./pages/VibrationPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const ProductsManagementPage = lazy(() => import('./pages/ProductsManagementPage'));
const BOMWorkstationPage = lazy(() => import('./pages/BOMWorkstationPage'));
const ProductionPage = lazy(() => import('./pages/ProductionPage'));
const QualityPage = lazy(() => import('./pages/QualityPage'));
const InventoryPage = lazy(() => import('./pages/InventoryPage'));
const ProcurementPage = lazy(() => import('./pages/ProcurementPage'));
const SalesOrdersPage = lazy(() => import('./pages/SalesOrdersPage'));
const MaintenancePage = lazy(() => import('./pages/MaintenancePage'));
import ProblemInputModal from './components/ProblemInputModal';
import OptimizationModal from './components/OptimizationModal';
import FileUploadModal from './components/FileUploadModal';
import WarningsDrawer from './components/WarningsDrawer';
import CommandPalette from './components/CommandPalette';
import VersionHistoryDrawer from './components/VersionHistoryDrawer';
import DesignCompareModal from './components/DesignCompareModal';
import OnboardingModal from './components/OnboardingModal';
import AuthGate from './components/AuthGate';

function AppContent() {
  const appCtx = useApp();
  const {
    authLoading,
    isAuthenticated,
    activePage,
    copilotOpen,
    isProblemModalOpen,
    setIsProblemModalOpen,
    isOptimizationModalOpen,
    setIsOptimizationModalOpen,
    isFileUploadModalOpen,
    setIsFileUploadModalOpen,
    isWarningsDrawerOpen,
    setIsWarningsDrawerOpen,
  } = appCtx;

  React.useEffect(() => {
    (window as any).__MECH_COPILOT_APP__ = appCtx;
  }, [appCtx]);

  if (authLoading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#F5F7FB] dark:bg-[#0A1120] text-[#0F172A] dark:text-[#F0F4FA] text-sm font-medium">
        Verifying engineering workstation session...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthGate />;
  }

  // The workspace page gets a special full-height treatment with Copilot panel integrated
  const isWorkspacePage = activePage === 'workspace';

  const renderPage = () => {
    switch (activePage) {
      case 'dashboard':
        return <DashboardPage />;
      case 'projects':
        return <ProjectsPage />;
      case 'workspace':
        return <DesignWorkspacePage />;
      case 'files':
        return <ProjectFilesPage />;
      case 'analysis':
        return <AnalysisPage />;
      case 'materials':
        return <MaterialsPage />;
      case 'resources':
        return <ManufacturingResourcesPage />;
      case 'process-planning':
        return <ProcessPlanningPage />;
      case 'cnc-simulation':
        return <CncSimulationPage />;
      case 'calculations':
        return <CalculationsPage />;
      case 'tolerances':
        return <TolerancesPage />;
      case 'gdt':
        return <GdtPage />;
      case 'fatigue':
        return <FatiguePage />;
      case 'bearings':
        return <BearingsPage />;
      case 'connections':
        return <ConnectionsPage />;
      case 'gears':
        return <GearsPage />;
      case 'vibration':
        return <VibrationPage />;
      case 'reports':
        return <ReportsPage />;
      case 'products':
        return <ProductsManagementPage />;
      case 'boms':
        return <BOMWorkstationPage />;
      case 'industrial-pilot':
        return <IndustrialPilotPage />;
      case 'benchmark-validation':
        return <BenchmarkValidationPage />;
      case 'production':
        return <ProductionPage />;
      case 'quality':
        return <QualityPage />;
      case 'inventory':
        return <InventoryPage />;
      case 'procurement':
        return <ProcurementPage />;
      case 'sales':
        return <SalesOrdersPage />;
      case 'maintenance':
        return <MaintenancePage />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <DashboardPage />;
    }
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#F5F7FB] dark:bg-[#0A1120] font-sans text-[#0F172A] dark:text-[#F0F4FA]">
      {/* Left Sidebar — fixed 216px */}
      <Sidebar />

      {/* Main Content Area */}
      <div className="flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Top Bar — fixed 62px */}
        <TopBar />

        {/* Page area + Copilot */}
        <div className="flex flex-1 min-w-0 min-h-0 overflow-hidden">
          {/* Page Content */}
          <main className={`flex-1 min-w-0 min-h-0 ${isWorkspacePage ? 'overflow-hidden' : 'overflow-y-auto overflow-x-hidden'} bg-[#F5F7FB] dark:bg-[#0A1120]`}>
            <Suspense
              fallback={
                <div className="p-6 text-xs font-mono text-slate-500">
                  Loading workstation module...
                </div>
              }
            >
              {renderPage()}
            </Suspense>
          </main>

          {/* Right Copilot Panel — 370px on workspace, hidden/collapsible elsewhere */}
          <CopilotPanel />
        </div>
      </div>

      {/* Global Modals, Drawers and Command Palette */}
      <CommandPalette />
      <VersionHistoryDrawer />
      <DesignCompareModal />
      <OnboardingModal />

      <ProblemInputModal
        isOpen={isProblemModalOpen}
        onClose={() => setIsProblemModalOpen(false)}
      />
      <OptimizationModal
        isOpen={isOptimizationModalOpen}
        onClose={() => setIsOptimizationModalOpen(false)}
      />
      <FileUploadModal
        isOpen={isFileUploadModalOpen}
        onClose={() => setIsFileUploadModalOpen(false)}
      />
      <WarningsDrawer
        isOpen={isWarningsDrawerOpen}
        onClose={() => setIsWarningsDrawerOpen(false)}
      />
    </div>
  );
}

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
          <h2 className="text-lg font-semibold mb-2">Quantum MechAI UI Recovered From Rendering Error</h2>
          <p className="text-xs font-mono text-[#64748B] max-w-lg mb-4">{this.state.message}</p>
          <button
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

export default function App() {
  return (
    <ThemeProvider>
      <AppErrorBoundary>
        <AppProvider>
          <AppContent />
        </AppProvider>
      </AppErrorBoundary>
    </ThemeProvider>
  );
}
