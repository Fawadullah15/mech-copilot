import React, { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import PageContainer from '../layout/PageContainer';
import { DEFAULT_AUTHENTICATED_PATH, PRIMARY_ROUTES, type PrimaryRouteId } from './routeConfig';
import NotFoundPage from './NotFoundPage';
import DashboardPage from '../pages/DashboardPage';
import ProjectsPage from '../pages/ProjectsPage';
import CopilotPage from '../features/copilot/pages/CopilotPage';

const EngineeringPage = lazy(() => import('../features/engineering/pages/EngineeringPage'));
const DesignWorkspacePage = lazy(() => import('../pages/DesignWorkspacePage'));
const MaterialsPage = lazy(() => import('../features/materials/pages/MaterialsPage'));
const ReportsPage = lazy(() => import('../pages/ReportsPage'));
const SettingsPage = lazy(() => import('../pages/SettingsPage'));
const ProjectDetailPage = lazy(() => import('../pages/ProjectDetailPage'));

const ROUTE_COMPONENTS: Record<PrimaryRouteId, React.ReactNode> = {
  dashboard: <DashboardPage />,
  projects: <ProjectsPage />,
  copilot: <CopilotPage />,
  engineering: <EngineeringPage />,
  'cad-workspace': <DesignWorkspacePage />,
  materials: <MaterialsPage />,
  reports: <ReportsPage />,
  settings: <SettingsPage />,
};

export default function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to={DEFAULT_AUTHENTICATED_PATH} replace />} />
      {PRIMARY_ROUTES.map((route) => (
        <Route
          key={route.id}
          path={route.path}
          element={
            <PageContainer fullBleed={Boolean(route.fullBleed)}>
              <Suspense
                fallback={
                  <div className="p-6 text-xs font-mono text-slate-500">
                    Loading workstation module...
                  </div>
                }
              >
                {ROUTE_COMPONENTS[route.id]}
              </Suspense>
            </PageContainer>
          }
        />
      ))}
      <Route
        path="/projects/:projectId"
        element={
          <PageContainer>
            <Suspense
              fallback={
                <div className="p-6 text-xs font-mono text-slate-500">
                  Loading project...
                </div>
              }
            >
              <ProjectDetailPage />
            </Suspense>
          </PageContainer>
        }
      />
      <Route
        path="*"
        element={
          <PageContainer>
            <NotFoundPage />
          </PageContainer>
        }
      />
    </Routes>
  );
}
