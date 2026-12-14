import type { LucideIcon } from 'lucide-react';
import {
  LayoutGrid,
  FolderOpen,
  Sparkles,
  Calculator,
  Box,
  Layers,
  FileText,
  Settings,
} from 'lucide-react';

export type PrimaryRouteId =
  | 'dashboard'
  | 'projects'
  | 'copilot'
  | 'engineering'
  | 'cad-workspace'
  | 'materials'
  | 'reports'
  | 'settings';

export interface PrimaryRouteConfig {
  id: PrimaryRouteId;
  label: string;
  path: `/${string}`;
  icon: LucideIcon;
  fullBleed?: boolean;
}

export const DEFAULT_AUTHENTICATED_PATH = '/dashboard' as const;

export const PRIMARY_ROUTES: readonly PrimaryRouteConfig[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    path: '/dashboard',
    icon: LayoutGrid,
  },
  {
    id: 'projects',
    label: 'Projects',
    path: '/projects',
    icon: FolderOpen,
  },
  {
    id: 'copilot',
    label: 'AI Copilot',
    path: '/copilot',
    icon: Sparkles,
    fullBleed: true,
  },
  {
    id: 'engineering',
    label: 'Engineering',
    path: '/engineering',
    icon: Calculator,
  },
  {
    id: 'cad-workspace',
    label: '3D CAD Workspace',
    path: '/cad-workspace',
    icon: Box,
    fullBleed: true,
  },
  {
    id: 'materials',
    label: 'Materials',
    path: '/materials',
    icon: Layers,
  },
  {
    id: 'reports',
    label: 'Reports',
    path: '/reports',
    icon: FileText,
  },
  {
    id: 'settings',
    label: 'Settings',
    path: '/settings',
    icon: Settings,
  },
] as const;

const LEGACY_PAGE_TO_PATH: Record<string, string> = {
  dashboard: '/dashboard',
  projects: '/projects',
  copilot: '/copilot',
  engineering: '/engineering',
  calculations: '/engineering',
  analysis: '/engineering',
  tolerances: '/engineering',
  'cad-workspace': '/cad-workspace',
  workspace: '/cad-workspace',
  files: '/cad-workspace',
  materials: '/materials',
  reports: '/reports',
  settings: '/settings',
};

export function normalizePathname(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  return pathname.endsWith('/') && pathname.length > 1
    ? pathname.slice(0, -1)
    : pathname;
}

export function getRouteByPath(pathname: string): PrimaryRouteConfig | undefined {
  const normalized = normalizePathname(pathname);
  const exact = PRIMARY_ROUTES.find((route) => route.path === normalized);
  if (exact) return exact;
  // Project detail pages (/projects/:projectId) belong to the Projects section.
  if (normalized.startsWith('/projects/')) return PRIMARY_ROUTES.find((route) => route.id === 'projects');
  return undefined;
}

export function getRouteById(id: PrimaryRouteId): PrimaryRouteConfig {
  const found = PRIMARY_ROUTES.find((route) => route.id === id);
  return found ?? PRIMARY_ROUTES[0];
}

export function resolvePathForPageId(pageId: string): string {
  const direct = PRIMARY_ROUTES.find((route) => route.id === pageId);
  if (direct) return direct.path;
  return LEGACY_PAGE_TO_PATH[pageId] ?? DEFAULT_AUTHENTICATED_PATH;
}
