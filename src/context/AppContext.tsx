import React, { createContext, useContext, useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DEFAULT_AUTHENTICATED_PATH, getRouteByPath, resolvePathForPageId } from '../app/routeConfig';
import type {
  PageId, Project, DesignParameters, Material, AnalysisResult, CopilotMessage,
  ConversationThread, ComponentSelection, EngineeringWarning, DesignVersion,
  ProjectComponentDTO, AnalysisRunDTO,
} from '../types';
import { materials, getMaterialById } from '../data/materials';
import { fetchMaterialsApi } from '../services/resourceApi';
import { nextId, now } from '../data/aiResponses';
import { generateCalculationExplanation } from '../engineering';
import { evaluateEngineeringWarnings } from '../data/engineeringRules';
import { sendChatMessage } from '../services/chatApi';
import {
  fetchSetupStatus,
  submitFirstRunSetup,
  loginWithCredentials,
  registerAccount,
  fetchCurrentUser,
  logoutSession,
  getStoredAuthToken,
  type AuthUserProfile,
} from '../services/authApi';
import {
  fetchProjects,
  fetchProjectById,
  fetchConversations,
  createProjectRecord,
  updateProjectParameters,
  updateProjectMetadataApi,
  markProjectOpenedApi,
  duplicateProjectApi,
  archiveProjectApi,
  unarchiveProjectApi,
  fetchProjectComponentsApi,
  createProjectComponentApi,
  createComponentRevisionApi,
  fetchProjectAnalysesApi,
  runProjectAnalysisApi,
  initSampleProject,
  fetchProjectVersions,
  createProjectVersion,
  restoreProjectVersion,
  deleteProjectVersion,
  fetchDeletedProjects,
  softDeleteProjectApi,
  restoreDeletedProjectApi,
  permanentlyDeleteProjectApi,
  ProjectConflictError,
  type DeletedProjectRecord,
} from '../services/projectApi';

interface ProjectMemory {
  parameters: DesignParameters;
  materialId: string;
  analysisResults: AnalysisResult | null;
  threads: ConversationThread[];
  activeThreadId: string;
}

export type ProjectSaveStatus = 'saved' | 'saving' | 'unsaved' | 'error';

const DEFAULT_DESIGN_PARAMS: DesignParameters = {
  materialId: 'aisi-4140',
  diameter: 45,
  length: 320,
  torque: 500,
  force: 12000,
  rpm: 1450,
  safetyFactor: 2.0,
  temperature: 60,
  criterion: 'Von Mises',
  deflectionLimitRatio: 1000,
};

function normalizeDesignParams(raw?: Partial<DesignParameters> | null): DesignParameters {
  const clean: Partial<DesignParameters> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined && v !== null) {
        (clean as any)[k] = v;
      }
    }
  }
  return {
    ...DEFAULT_DESIGN_PARAMS,
    ...clean,
  };
}

interface AppContextType {
  authUser: AuthUserProfile | null;
  isAuthenticated: boolean;
  authLoading: boolean;
  setupRequired: boolean;
  completeFirstRunSetup: (payload: { name: string; email: string; password: string; jobTitle?: string; workspaceName?: string }) => Promise<void>;
  loginUser: (email: string, password: string) => Promise<void>;
  registerAccountAction: (payload: { name: string; email: string; password: string; jobTitle?: string }) => Promise<void>;
  refreshAuthUser: () => Promise<void>;
  logoutUser: () => Promise<void>;
  deletedProjects: DeletedProjectRecord[];
  loadDeletedProjects: () => Promise<void>;
  softDeleteProjectRecord: (projectId: string) => Promise<void>;
  restoreDeletedProjectRecord: (projectId: string) => Promise<void>;
  permanentlyDeleteProjectRecord: (projectId: string) => Promise<void>;
  createNewProject: (payload: { name: string; description?: string; type?: string; parameters?: Partial<DesignParameters>; tags?: string[] }) => Promise<Project>;
  updateProjectMeta: (projectId: string, patch: { name?: string; description?: string; type?: string; status?: string; tags?: string[] }) => Promise<Project>;
  duplicateProjectRecord: (projectId: string, newName?: string) => Promise<Project>;
  archiveProjectRecord: (projectId: string) => Promise<Project>;
  unarchiveProjectRecord: (projectId: string) => Promise<Project>;
  projectComponents: ProjectComponentDTO[];
  activeProjectComponent: ProjectComponentDTO | null;
  setActiveProjectComponent: (comp: ProjectComponentDTO | null) => void;
  addProjectComponentRecord: (payload: { componentName: string; componentType: string; description?: string; materialId?: string | null; dimensions?: Record<string, any> }) => Promise<ProjectComponentDTO | null>;
  createComponentRevisionRecord: (componentId: string, payload: { revisionCode?: string; revisionStatus?: 'DRAFT' | 'RELEASED' | 'OBSOLETE'; notes?: string }) => Promise<void>;
  persistedAnalyses: AnalysisRunDTO[];
  refreshProjectDetails: (projectId?: string) => Promise<void>;
  reloadActiveProjectFromServer: () => Promise<void>;
  adoptCreatedProject: (project: Project) => Promise<void>;
  syncCopilotAction: (action: any) => Promise<void>;
  activePage: PageId; setActivePage: (page: PageId) => void;
  activeProject: Project | null; setActiveProject: (project: Project | null) => void;
  allProjects: Project[];
  designParams: DesignParameters;
  updateDesignParam: <K extends keyof DesignParameters>(key: K, value: DesignParameters[K]) => void;
  setDesignParams: (params: DesignParameters) => void;
  resetParamsToStandard: () => void;
  saveStatus: ProjectSaveStatus;
  lastSavedAt: number | null;
  saveError: string | null;
  saveProjectNow: () => Promise<void>;
  selectedFit: string;
  setSelectedFit: (fit: string) => void;
  selectedMaterial: Material; selectMaterial: (materialId: string) => void;
  allMaterials: Material[];
  refreshMaterials: () => Promise<void>;
  analysisResults: AnalysisResult | null;
  isAnalysisRunning: boolean; runAnalysis: (options?: { navigateToAnalysis?: boolean }) => Promise<void>;
  lastAnalysisRunAt: number | null;
  selectedComponent: ComponentSelection | null; setSelectedComponent: (comp: ComponentSelection | null) => void;
  copilotMessages: CopilotMessage[]; sendCopilotMessage: (content: string) => void;
  applyRecommendation: (payload?: any) => void; explainCalculation: () => void;
  isStreaming: boolean;
  conversationThreads: ConversationThread[]; activeThreadId: string;
  createNewConversation: () => void; switchConversation: (threadId: string) => void;
  savedMessageIds: Set<string>; toggleSaveMessage: (msgId: string) => void;
  engineeringWarnings: EngineeringWarning[]; applyWarningFix: (warningId: string) => void;
  isProblemModalOpen: boolean; setIsProblemModalOpen: (open: boolean) => void;
  isOptimizationModalOpen: boolean; setIsOptimizationModalOpen: (open: boolean) => void;
  isFileUploadModalOpen: boolean; setIsFileUploadModalOpen: (open: boolean) => void;
  isWarningsDrawerOpen: boolean; setIsWarningsDrawerOpen: (open: boolean) => void;
  isCommandPaletteOpen: boolean; setIsCommandPaletteOpen: (open: boolean) => void;
  isVersionHistoryOpen: boolean; setIsVersionHistoryOpen: (open: boolean) => void;
  isCompareModalOpen: boolean; setIsCompareModalOpen: (open: boolean) => void;
  isOnboardingModalOpen: boolean; setIsOnboardingModalOpen: (open: boolean) => void;
  designVersions: DesignVersion[];
  isLoadingVersions: boolean;
  versionError: string | null;
  saveDesignVersion: (label: string, notes?: string) => Promise<any>;
  restoreDesignVersion: (versionId: string) => Promise<any>;
  deleteDesignVersion: (versionId: string) => Promise<void>;
  copilotOpen: boolean; setCopilotOpen: (open: boolean) => void;
  isMobileMenuOpen: boolean; setIsMobileMenuOpen: (open: boolean) => void;
  calculationsTab: 'equations' | 'standards';
  setCalculationsTab: (tab: 'equations' | 'standards') => void;
  navigateToStandards: () => void;
  canvasMode: '3d' | '2d' | 'split';
  setCanvasMode: (mode: '3d' | '2d' | 'split') => void;
}

const ACTIVE_PROJECT_STORAGE_KEY = 'mech_active_project_id';

function readActiveProjectPointer(): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeActiveProjectPointer(projectId: string | null): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (projectId) {
        window.localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, projectId);
      } else {
        window.localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
}

const AppContext = createContext<AppContextType | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [authUser, setAuthUser] = useState<AuthUserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [deletedProjects, setDeletedProjects] = useState<DeletedProjectRecord[]>([]);
  const activePage: PageId = useMemo(
    () => getRouteByPath(location.pathname)?.id ?? 'dashboard',
    [location.pathname]
  );
  const setActivePage = useCallback(
    (page: PageId) => {
      const targetPath = resolvePathForPageId(page);
      if (location.pathname !== targetPath) {
        navigate(targetPath);
      }
    },
    [location.pathname, navigate]
  );
  const [canvasMode, setCanvasMode] = useState<'3d' | '2d' | 'split'>('3d');
  const [allProjects, setAllProjects] = useState<Project[]>([]);
  const [catalogMaterials, setCatalogMaterials] = useState<Material[]>(materials);
  const [activeProject, setActiveProjectState] = useState<Project | null>(null);
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  const [projectMemory, setProjectMemory] = useState<Record<string, ProjectMemory>>({});
  const [saveStatus, setSaveStatus] = useState<ProjectSaveStatus>('saved');
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [projectComponents, setProjectComponents] = useState<ProjectComponentDTO[]>([]);
  const [activeProjectComponent, setActiveProjectComponent] = useState<ProjectComponentDTO | null>(null);
  const [persistedAnalyses, setPersistedAnalyses] = useState<AnalysisRunDTO[]>([]);
  const [selectedFit, setSelectedFit] = useState<string>('H7/h6');
  const [lastAnalysisRunAt, setLastAnalysisRunAt] = useState<number | null>(null);
  const [draftParams, setDraftParams] = useState<DesignParameters>({
    materialId: 'aisi-4140',
    diameter: 45,
    length: 320,
    torque: 500,
    force: 12000,
    rpm: 1450,
    safetyFactor: 2.0,
    temperature: 60,
    criterion: 'Von Mises',
    deflectionLimitRatio: 1000,
  });
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function bootstrapAuth() {
      try {
        const status = await fetchSetupStatus();
        if (!cancelled) {
          setSetupRequired(Boolean(status.setupRequired));
        }
        if (getStoredAuthToken() || !status.setupRequired) {
          try {
            const current = await fetchCurrentUser();
            if (!cancelled) {
              setAuthUser(current || null);
            }
          } catch {
            if (!cancelled) setAuthUser(null);
          }
        } else if (!cancelled) {
          setAuthUser(null);
        }
      } catch {
        if (!cancelled) setAuthUser(null);
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    }
    bootstrapAuth();

    const handleExpired = () => {
      setAuthUser(null);
      setAllProjects([]);
      setActiveProjectState(null);
      writeActiveProjectPointer(null);
      setProjectMemory({});
      setDeletedProjects([]);
    };
    window.addEventListener('mech-auth-expired', handleExpired);
    return () => {
      cancelled = true;
      window.removeEventListener('mech-auth-expired', handleExpired);
    };
  }, []);

  const loadWorkspaceProjects = useCallback(async () => {
    setIsLoadingProjects(true);
    try {
      let projects: Project[] = [];
      try {
        projects = await fetchProjects();
      } catch (fetchErr) {
        console.warn("Backend unavailable or failed to fetch projects", fetchErr);
      }

      setAllProjects(projects);
      const map: Record<string, ProjectMemory> = {};
      for (const p of projects) {
        let conversations: ConversationThread[] = [];
        try {
          conversations = await fetchConversations(p.id);
        } catch {
          conversations = [];
        }
        const defaultThreadId = `thread-${p.id}-default`;
        const normParams = normalizeDesignParams(p.parameters);
        map[p.id] = {
          parameters: normParams,
          materialId: normParams.materialId,
          analysisResults: null,
          threads: conversations.length > 0 ? conversations : [
            {
              id: defaultThreadId,
              title: 'Shaft Sizing & Verification',
              createdAt: p.lastModified,
              messages: [],
            }
          ],
          activeThreadId: conversations.length > 0 ? conversations[0].id : defaultThreadId,
        };
      }
      setProjectMemory(map);
      if (projects.length > 0) {
        const pointerId = readActiveProjectPointer();
        const pointerMatch = pointerId ? projects.find((x) => x.id === pointerId) : undefined;
        setActiveProjectState((prev) => {
          const prevMatch = prev ? projects.find((x) => x.id === prev.id) : undefined;
          const resolved = pointerMatch ?? prevMatch ?? projects[0];
          writeActiveProjectPointer(resolved.id);
          return resolved;
        });
      } else {
        writeActiveProjectPointer(null);
        setActiveProjectState(null);
      }
    } catch (err) {
      console.error("Failed to load projects", err);
    } finally {
      setIsLoadingProjects(false);
    }
  }, []);

  const refreshMaterials = useCallback(async () => {
    try {
      const liveMaterials = await fetchMaterialsApi();
      if (liveMaterials.length > 0) {
        setCatalogMaterials(liveMaterials);
      }
    } catch (err) {
      console.error('Failed to load live engineering materials catalog', err);
    }
  }, []);

  useEffect(() => {
    if (!authUser) {
      setAllProjects([]);
      setActiveProjectState(null);
      setProjectMemory({});
      setDeletedProjects([]);
      setCatalogMaterials(materials);
      setIsLoadingProjects(false);
      return;
    }
    loadWorkspaceProjects();
    refreshMaterials();
  }, [authUser, loadWorkspaceProjects, refreshMaterials]);

  const completeFirstRunSetup = useCallback(async (payload: { name: string; email: string; password: string; jobTitle?: string; workspaceName?: string }) => {
    const session = await submitFirstRunSetup(payload);
    setSetupRequired(false);
    setAuthUser(session.user);
  }, []);

  const loginUser = useCallback(async (email: string, password: string) => {
    const session = await loginWithCredentials(email, password);
    setSetupRequired(false);
    setAuthUser(session.user);
  }, []);

  const registerAccountAction = useCallback(async (payload: { name: string; email: string; password: string; jobTitle?: string }) => {
    const session = await registerAccount(payload);
    if (session.user) {
      setAuthUser(session.user);
    }
  }, []);

  const refreshAuthUser = useCallback(async () => {
    try {
      const current = await fetchCurrentUser();
      if (current) setAuthUser(current);
    } catch {
      // ignore if session unavailable
    }
  }, []);

  const logoutUser = useCallback(async () => {
    await logoutSession();
    setAuthUser(null);
    setAllProjects([]);
    setActiveProjectState(null);
    writeActiveProjectPointer(null);
    setProjectMemory({});
    setDeletedProjects([]);
    navigate(DEFAULT_AUTHENTICATED_PATH);
  }, [navigate]);

  const loadDeletedProjects = useCallback(async () => {
    if (!authUser) return;
    const rows = await fetchDeletedProjects();
    setDeletedProjects(rows);
  }, [authUser]);

  const softDeleteProjectRecord = useCallback(async (projectId: string) => {
    await softDeleteProjectApi(projectId);
    await loadWorkspaceProjects();
    await loadDeletedProjects().catch(() => {});
  }, [loadWorkspaceProjects, loadDeletedProjects]);

  const restoreDeletedProjectRecord = useCallback(async (projectId: string) => {
    await restoreDeletedProjectApi(projectId);
    await loadWorkspaceProjects();
    await loadDeletedProjects().catch(() => {});
  }, [loadWorkspaceProjects, loadDeletedProjects]);

  const permanentlyDeleteProjectRecord = useCallback(async (projectId: string) => {
    await permanentlyDeleteProjectApi(projectId);
    await loadDeletedProjects().catch(() => {});
  }, [loadDeletedProjects]);

  const setActiveProject = useCallback((project: Project | null) => {
    setActiveProjectState(project);
    writeActiveProjectPointer(project?.id ?? null);
    setSaveStatus('saved');
    setSaveError(null);
  }, []);

  const adoptCreatedProject = useCallback(async (project: Project) => {
    setAllProjects((prev) => [project, ...prev.filter((p) => p.id !== project.id)]);
    setActiveProjectState(project);
    writeActiveProjectPointer(project.id);
    setSaveStatus('saved');
    setSaveError(null);
    try {
      const freshList = await fetchProjects();
      setAllProjects(freshList);
      const matched = freshList.find((p) => p.id === project.id);
      if (matched) {
        setActiveProjectState(matched);
        writeActiveProjectPointer(matched.id);
      }
    } catch {
      // Keep the server-returned project object if list refresh fails
    }
  }, []);

  const buildFallbackMemory = useCallback((project: Project): ProjectMemory => {
    const defaultThreadId = `thread-${project.id}-default`;
    const normParams = normalizeDesignParams(project.parameters);
    return {
      parameters: normParams,
      materialId: normParams.materialId,
      analysisResults: null,
      threads: [
        {
          id: defaultThreadId,
          title: 'Shaft Sizing & Verification',
          createdAt: project.lastModified || now(),
          messages: [],
        },
      ],
      activeThreadId: defaultThreadId,
    };
  }, []);

  const persistProjectParameters = useCallback(async (projectId: string, params: DesignParameters) => {
    setSaveStatus('saving');
    setSaveError(null);
    const draftKey = `mech_unsaved_draft_${projectId}`;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(draftKey, JSON.stringify({ parameters: params, ts: Date.now() }));
      }
    } catch {}

    const targetProj = allProjects.find((p) => p.id === projectId) || (activeProject?.id === projectId ? activeProject : null);
    const expectedVer = targetProj?.optimisticVersion;

    const attemptSave = () => updateProjectParameters(projectId, params, expectedVer);

    try {
      let updated: Project;
      try {
        updated = await attemptSave();
      } catch (firstErr: any) {
        if (firstErr instanceof ProjectConflictError) {
          throw firstErr;
        }
        // Single transient retry after short delay
        await new Promise((r) => setTimeout(r, 900));
        updated = await updateProjectParameters(projectId, params, expectedVer);
      }

      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.removeItem(draftKey);
        }
      } catch {}

      setAllProjects((prev) => prev.map((p) => (p.id === projectId ? { ...p, ...updated, parameters: updated.parameters } : p)));
      setActiveProjectState((prev) => (prev && prev.id === projectId ? { ...prev, ...updated, parameters: updated.parameters } : prev));
      setSaveStatus('saved');
      setLastSavedAt(Date.now());
    } catch (err: any) {
      console.error(err);
      setSaveStatus('error');
      if (err instanceof ProjectConflictError) {
        setSaveError(`Version conflict (server v${err.currentVersion ?? '?'}). Reload or retry.`);
      } else {
        setSaveError(err?.message || 'Failed to save changes (draft preserved locally)');
      }
    }
  }, [allProjects, activeProject]);

  const updateDesignParam = useCallback(<K extends keyof DesignParameters>(key: K, value: DesignParameters[K]) => {
    if (!activeProject) {
      setDraftParams((prev) => ({ ...prev, [key]: value }));
      return;
    }
    setSaveStatus('unsaved');
    setSaveError(null);
    setProjectMemory((prev) => {
      const mem = prev[activeProject.id] || buildFallbackMemory(activeProject);
      const newParams = { ...mem.parameters, [key]: value };
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        persistProjectParameters(activeProject.id, newParams);
      }, 650);
      return {
        ...prev,
        [activeProject.id]: {
          ...mem, parameters: newParams, materialId: key === 'materialId' ? (value as string) : mem.materialId,
        },
      };
    });
  }, [activeProject, persistProjectParameters, buildFallbackMemory]);

  const setDesignParams = useCallback((params: DesignParameters) => {
    if (!activeProject) {
      setDraftParams({ ...params });
      return;
    }
    setSaveStatus('unsaved');
    setSaveError(null);
    setProjectMemory((prev) => {
      const mem = prev[activeProject.id] || buildFallbackMemory(activeProject);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        persistProjectParameters(activeProject.id, params);
      }, 650);
      return {
        ...prev,
        [activeProject.id]: {
          ...mem, parameters: { ...params }, materialId: params.materialId,
        },
      };
    });
  }, [activeProject, persistProjectParameters, buildFallbackMemory]);

  const resetParamsToStandard = useCallback(() => {
    const standardParams: DesignParameters = {
      materialId: 'aisi-4140',
      diameter: 45,
      length: 320,
      torque: 500,
      force: 12000,
      rpm: 1450,
      safetyFactor: 2.0,
      temperature: 60,
      criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    };
    setDesignParams(standardParams);
    setSelectedFit('H7/h6');
  }, [setDesignParams]);

  const selectMaterial = useCallback((materialId: string) => {
    updateDesignParam('materialId', materialId);
  }, [updateDesignParam]);

  const createNewConversation = useCallback(() => {
    if (!activeProject) {
      setWelcomeThread({
        id: `thread-welcome-${Date.now()}`,
        title: 'New Conversation',
        createdAt: now(),
        messages: [],
      });
      return;
    }
    const threadId = `thread-${activeProject.id}-${Date.now()}`;
    setProjectMemory((prev) => {
      const mem = prev[activeProject.id] || buildFallbackMemory(activeProject);
      return {
        ...prev,
        [activeProject.id]: {
          ...mem,
          threads: [...mem.threads, { id: threadId, title: 'New Conversation', createdAt: now(), messages: [] }],
          activeThreadId: threadId,
        },
      };
    });
  }, [activeProject, buildFallbackMemory]);

  const switchConversation = useCallback((threadId: string) => {
    if (!activeProject) return;
    setProjectMemory((prev) => {
      const mem = prev[activeProject.id] || buildFallbackMemory(activeProject);
      return { ...prev, [activeProject.id]: { ...mem, activeThreadId: threadId } };
    });
  }, [activeProject, buildFallbackMemory]);

  const [welcomeThread, setWelcomeThread] = useState<ConversationThread>({
    id: 'thread-welcome',
    title: 'Engineering Copilot Agent',
    createdAt: new Date().toISOString(),
    messages: [
      {
        id: 'msg-welcome',
        role: 'assistant',
        content: `**Mechanical Engineering Copilot Ready**\n\n` +
          `Connected to the deterministic solid mechanics engine.\n\n` +
          `To start a verified design, specify requirements such as:\n` +
          `*"Create a new project for a solid drive shaft: 500 N·m torque at 1450 RPM, 320 mm span, 12 kN radial force, AISI 4140, target FoS 2.0, Von Mises criterion."*`,
        timestamp: new Date().toISOString(),
        type: 'general',
      }
    ]
  });

  const currentMem = activeProject && projectMemory[activeProject.id] ? projectMemory[activeProject.id] : null;
  const designParams = useMemo(
    () => normalizeDesignParams(currentMem ? currentMem.parameters : draftParams),
    [currentMem, draftParams]
  );
  const activeMaterialId = designParams.materialId || 'aisi-4140';
  const selectedMaterial =
    catalogMaterials.find((m) => m.id === activeMaterialId) ||
    getMaterialById(activeMaterialId) ||
    catalogMaterials[0] ||
    materials[0];
  const analysisResults = useMemo<AnalysisResult | null>(() => {
    if (!activeProject || persistedAnalyses.length === 0) return null;
    const latest = persistedAnalyses[0];
    const snap = latest?.resultsSnapshot;
    if (!snap || typeof snap !== 'object') return null;

    // Map authoritative server snapshot fields without running browser-side solver fallbacks
    if (latest.analysisType === 'shaft_static_design') {
      const stresses = snap.stresses || {};
      const sf = snap.safetyFactor || {};
      const actualFos =
        typeof sf.actualSafetyFactor === 'number'
          ? sf.actualSafetyFactor
          : Number(designParams.safetyFactor || 0);
      const status: 'pass' | 'warning' | 'fail' =
        snap.status === 'PASSED'
          ? 'pass'
          : snap.status === 'FAILED'
            ? 'fail'
            : 'warning';
      return {
        maxShearStress: Number(stresses.torsionalShearStressMPa ?? 0),
        shearStress: Number(stresses.torsionalShearStressMPa ?? 0),
        bendingStress: Number(stresses.bendingStressMPa ?? 0),
        vonMisesStress: Number(stresses.vonMisesStressMPa ?? 0),
        trescaStress: Number(stresses.trescaStressMPa ?? 0),
        maxDeflection: Number(snap.maxDeflectionMm ?? 0),
        factorOfSafety: actualFos,
        yieldStrength: Number(
          latest.materialSnapshot?.yieldStrengthMPa ??
            latest.materialSnapshot?.yieldStrength ??
            selectedMaterial.yieldStrength
        ),
        powerTransmitted: Number(snap.powerConsistency?.powerKw ?? 0),
        torqueCapacity: Number(snap.torqueCapacityNm ?? 0),
        criticalSpeedRpm: Number(snap.criticalSpeedRpm ?? 0),
        fatigueLife: Number(snap.fatigueLife ?? 0),
        recommendedMinDiameter: Number(snap.theoreticalMinDiameterMm ?? designParams.diameter),
        status,
        statusMessage: latest.overallSummary || `Server status: ${snap.status || latest.status}`,
        warnings: Array.isArray(snap.warnings) ? snap.warnings : [],
      };
    }

    if (typeof snap.vonMisesStress === 'number' || typeof snap.factorOfSafety === 'number') {
      return {
        maxShearStress: Number(snap.maxShearStress ?? 0),
        shearStress: Number(snap.shearStress ?? snap.maxShearStress ?? 0),
        bendingStress: Number(snap.bendingStress ?? 0),
        vonMisesStress: Number(snap.vonMisesStress ?? 0),
        trescaStress: Number(snap.trescaStress ?? 0),
        maxDeflection: Number(snap.maxDeflection ?? 0),
        factorOfSafety: Number(snap.factorOfSafety ?? 0),
        yieldStrength: Number(snap.yieldStrength ?? selectedMaterial.yieldStrength),
        powerTransmitted: Number(snap.powerTransmitted ?? 0),
        torqueCapacity: Number(snap.torqueCapacity ?? 0),
        criticalSpeedRpm: Number(snap.criticalSpeedRpm ?? 0),
        fatigueLife: Number(snap.fatigueLife ?? 0),
        recommendedMinDiameter: Number(snap.recommendedMinDiameter ?? designParams.diameter),
        status: latest.status === 'fail' ? 'fail' : latest.status === 'warning' ? 'warning' : 'pass',
        statusMessage: latest.overallSummary || `Server status: ${latest.status}`,
        warnings: Array.isArray(snap.warnings) ? snap.warnings : [],
      };
    }

    return null;
  }, [activeProject, persistedAnalyses, designParams.diameter, designParams.safetyFactor, selectedMaterial.yieldStrength]);
  const conversationThreads = currentMem ? currentMem.threads : [welcomeThread];
  const activeThreadId = currentMem ? currentMem.activeThreadId : welcomeThread.id;
  const currentThread = conversationThreads.find((t) => t.id === activeThreadId) || conversationThreads[0];
  const copilotMessages = currentThread ? currentThread.messages : [];

  const [selectedComponent, setSelectedComponent] = useState<ComponentSelection | null>(null);
  const [isAnalysisRunning, setIsAnalysisRunning] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [savedMessageIds, setSavedMessageIds] = useState<Set<string>>(new Set());

  const [copilotOpen, setCopilotOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1360 : true
  );
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isProblemModalOpen, setIsProblemModalOpen] = useState(false);
  const [isOptimizationModalOpen, setIsOptimizationModalOpen] = useState(false);
  const [isFileUploadModalOpen, setIsFileUploadModalOpen] = useState(false);
  const [isWarningsDrawerOpen, setIsWarningsDrawerOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isVersionHistoryOpen, setIsVersionHistoryOpen] = useState(false);
  const [isCompareModalOpen, setIsCompareModalOpen] = useState(false);
  const [isOnboardingModalOpen, setIsOnboardingModalOpen] = useState(false);
  const [designVersions, setDesignVersions] = useState<DesignVersion[]>([]);
  const [isLoadingVersions, setIsLoadingVersions] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [calculationsTab, setCalculationsTab] = useState<'equations' | 'standards'>('equations');

  const navigateToStandards = useCallback(() => {
    setCalculationsTab('standards');
    setActivePage('calculations');
  }, [setActivePage]);

  // Load persistent design versions, components & historical analyses from SQLite when active project changes
  const refreshProjectDetails = useCallback(async (targetProjectId?: string) => {
    const pid = targetProjectId || activeProject?.id;
    if (!pid) {
      setDesignVersions([]);
      setProjectComponents([]);
      setActiveProjectComponent(null);
      setPersistedAnalyses([]);
      return;
    }
    setIsLoadingVersions(true);
    setVersionError(null);
    try {
      const [versions, comps, analyses] = await Promise.all([
        fetchProjectVersions(pid).catch((err) => {
          setVersionError(err.message || 'Failed to load design versions');
          return [] as DesignVersion[];
        }),
        fetchProjectComponentsApi(pid).catch(() => [] as ProjectComponentDTO[]),
        fetchProjectAnalysesApi(pid).catch(() => [] as AnalysisRunDTO[]),
      ]);
      setDesignVersions(versions);
      setProjectComponents(comps);
      setActiveProjectComponent((prev) => {
        if (prev && comps.some((c) => c.id === prev.id)) {
          return comps.find((c) => c.id === prev.id) || comps[0] || null;
        }
        return comps.find((c) => c.componentType === 'shaft') || comps[0] || null;
      });
      setPersistedAnalyses(analyses);
    } finally {
      setIsLoadingVersions(false);
    }
  }, [activeProject?.id]);

  useEffect(() => {
    if (!activeProject?.id) {
      setDesignVersions([]);
      setProjectComponents([]);
      setActiveProjectComponent(null);
      setPersistedAnalyses([]);
      return;
    }
    markProjectOpenedApi(activeProject.id).catch(() => {});
    refreshProjectDetails(activeProject.id);
  }, [activeProject?.id, refreshProjectDetails]);

  // Unsaved-changes browser navigation protection
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handler = (e: BeforeUnloadEvent) => {
      if (saveStatus === 'unsaved' || saveStatus === 'error') {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [saveStatus]);

  const reloadActiveProjectFromServer = useCallback(async () => {
    if (!activeProject?.id) return;
    const fresh = await fetchProjectById(activeProject.id);
    setAllProjects((prev) => prev.map((p) => (p.id === fresh.id ? fresh : p)));
    setActiveProjectState(fresh);
    setProjectMemory((prev) => {
      const mem = prev[fresh.id] || buildFallbackMemory(fresh);
      return {
        ...prev,
        [fresh.id]: { ...mem, parameters: { ...fresh.parameters }, materialId: fresh.parameters.materialId || mem.materialId },
      };
    });
    setSaveStatus('saved');
    setSaveError(null);
    await refreshProjectDetails(fresh.id);
  }, [activeProject?.id, buildFallbackMemory, refreshProjectDetails]);

  const createNewProject = useCallback(
    async (payload: { name: string; description?: string; type?: string; parameters?: Partial<DesignParameters>; tags?: string[] }) => {
      const nowIso = new Date().toISOString();
      const baseParams: DesignParameters = {
        ...draftParams,
        ...(payload.parameters || {}),
      };
      const created = await createProjectRecord({
        id: `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: payload.name.trim(),
        description: payload.description?.trim() || 'Mechanical engineering project',
        type: payload.type || 'Shaft Design',
        status: 'Active',
        progress: 10,
        lastModified: nowIso,
        created: nowIso,
        parameters: baseParams,
        tags: payload.tags || ['engineering'],
      });
      const defaultThreadId = `thread-${created.id}-default`;
      setProjectMemory((prev) => ({
        ...prev,
        [created.id]: {
          parameters: { ...created.parameters },
          materialId: created.parameters.materialId || 'aisi-4140',
          analysisResults: null,
          threads: [{ id: defaultThreadId, title: 'Shaft Sizing & Verification', createdAt: nowIso, messages: [] }],
          activeThreadId: defaultThreadId,
        },
      }));
      setAllProjects((prev) => [created, ...prev]);
      setActiveProjectState(created);
      writeActiveProjectPointer(created.id);
      setSaveStatus('saved');
      setSaveError(null);
      return created;
    },
    [draftParams]
  );

  const updateProjectMeta = useCallback(
    async (projectId: string, patch: { name?: string; description?: string; type?: string; status?: string; tags?: string[] }) => {
      const target = allProjects.find((p) => p.id === projectId);
      const updated = await updateProjectMetadataApi(projectId, {
        ...patch,
        expectedVersion: target?.optimisticVersion,
      });
      setAllProjects((prev) => prev.map((p) => (p.id === projectId ? updated : p)));
      setActiveProjectState((prev) => (prev && prev.id === projectId ? updated : prev));
      return updated;
    },
    [allProjects]
  );

  const duplicateProjectRecord = useCallback(async (projectId: string, newName?: string) => {
    const cloned = await duplicateProjectApi(projectId, newName);
    const defaultThreadId = `thread-${cloned.id}-default`;
    setProjectMemory((prev) => ({
      ...prev,
      [cloned.id]: {
        parameters: { ...cloned.parameters },
        materialId: cloned.parameters.materialId || 'aisi-4140',
        analysisResults: null,
        threads: [{ id: defaultThreadId, title: 'Shaft Sizing & Verification', createdAt: cloned.lastModified, messages: [] }],
        activeThreadId: defaultThreadId,
      },
    }));
    setAllProjects((prev) => [cloned, ...prev]);
    setActiveProjectState(cloned);
    writeActiveProjectPointer(cloned.id);
    return cloned;
  }, []);

  const archiveProjectRecord = useCallback(async (projectId: string) => {
    const archived = await archiveProjectApi(projectId);
    setAllProjects((prev) => prev.map((p) => (p.id === projectId ? archived : p)));
    setActiveProjectState((prev) => (prev && prev.id === projectId ? archived : prev));
    return archived;
  }, []);

  const unarchiveProjectRecord = useCallback(async (projectId: string) => {
    const restored = await unarchiveProjectApi(projectId, 'Active');
    setAllProjects((prev) => prev.map((p) => (p.id === projectId ? restored : p)));
    setActiveProjectState((prev) => (prev && prev.id === projectId ? restored : prev));
    return restored;
  }, []);

  const addProjectComponentRecord = useCallback(
    async (payload: { componentName: string; componentType: string; description?: string; materialId?: string | null; dimensions?: Record<string, any> }) => {
      if (!activeProject) return null;
      const created = await createProjectComponentApi(activeProject.id, payload);
      await refreshProjectDetails(activeProject.id);
      setActiveProjectComponent(created);
      return created;
    },
    [activeProject, refreshProjectDetails]
  );

  const createComponentRevisionRecord = useCallback(
    async (componentId: string, payload: { revisionCode?: string; revisionStatus?: 'DRAFT' | 'RELEASED' | 'OBSOLETE'; notes?: string }) => {
      if (!activeProject) return;
      await createComponentRevisionApi(activeProject.id, componentId, payload);
      await refreshProjectDetails(activeProject.id);
    },
    [activeProject, refreshProjectDetails]
  );

  const saveProjectNow = useCallback(async () => {
    if (!activeProject) return;
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    await persistProjectParameters(activeProject.id, designParams);
  }, [activeProject, designParams, persistProjectParameters]);

  const runAnalysis = useCallback(async (options?: { navigateToAnalysis?: boolean }) => {
    if (!activeProject) {
      return;
    }
    setIsAnalysisRunning(true);
    try {
      const savedRun = await runProjectAnalysisApi(activeProject.id, {
        componentId: activeProjectComponent?.id || null,
        componentRevision: activeProjectComponent?.activeRevision || null,
        analysisType: 'shaft_structural',
        parameters: designParams,
      });
      setPersistedAnalyses((prev) => [savedRun, ...prev]);
      setLastAnalysisRunAt(Date.now());
      if (options?.navigateToAnalysis) {
        setActivePage('engineering');
      }
    } catch (err) {
      console.error('Server analysis execution failed:', err);
      throw err;
    } finally {
      setIsAnalysisRunning(false);
    }
  }, [activeProject, activeProjectComponent, designParams, setActivePage]);

  const syncCopilotAction = useCallback(async (action: any) => {
    if (!action) return;

    if ((action.type === 'project_created' || action.type === 'project_opened' || action.type === 'project_restored') && action.project) {
      const proj: Project = action.project;
      const fetchedConvs = await fetchConversations(proj.id).catch(() => [] as ConversationThread[]);
      const defaultThreadId = `thread-${proj.id}-default`;
      setProjectMemory((prev) => ({
        ...prev,
        [proj.id]: prev[proj.id] || {
          parameters: { ...proj.parameters },
          materialId: proj.parameters.materialId || 'aisi-4140',
          analysisResults: null,
          threads: fetchedConvs.length > 0
            ? fetchedConvs
            : [{ id: defaultThreadId, title: 'Shaft Sizing & Verification', createdAt: proj.lastModified, messages: [] }],
          activeThreadId: fetchedConvs.length > 0 ? fetchedConvs[0].id : defaultThreadId,
        },
      }));
      setAllProjects((prev) => {
        const exists = prev.some((p) => p.id === proj.id);
        return exists ? prev.map((p) => (p.id === proj.id ? proj : p)) : [proj, ...prev];
      });
      setActiveProjectState(proj);
      setSaveStatus('saved');
      setSaveError(null);
      return;
    }

    if (action.type === 'project_updated' && action.project) {
      const updatedProj: Project = action.project;
      setAllProjects((prev) => prev.map((p) => (p.id === updatedProj.id ? updatedProj : p)));
      setActiveProjectState((prev) => (prev && prev.id === updatedProj.id ? updatedProj : prev));
      setProjectMemory((prev) => {
        const mem = prev[updatedProj.id];
        if (!mem) return prev;
        return {
          ...prev,
          [updatedProj.id]: {
            ...mem,
            parameters: { ...updatedProj.parameters },
            materialId: updatedProj.parameters?.materialId || mem.materialId,
          },
        };
      });
      setSaveStatus('saved');
      setLastSavedAt(Date.now());
      return;
    }

    if (action.type === 'project_archived' && action.project) {
      const archivedProj: Project = action.project;
      setAllProjects((prev) => prev.map((p) => (p.id === archivedProj.id ? archivedProj : p)));
      setActiveProjectState((prev) => (prev && prev.id === archivedProj.id ? archivedProj : prev));
      return;
    }

    if ((action.type === 'parameters_updated' || action.type === 'geometry_updated') && action.parameters) {
      const projId = action.projectId || activeProject?.id;
      if (projId) {
        const nextParams = action.parameters;
        setProjectMemory((prev) => {
          const mem = prev[projId];
          if (!mem) return prev;
          return {
            ...prev,
            [projId]: {
              ...mem,
              parameters: { ...mem.parameters, ...nextParams },
              materialId: nextParams.materialId || mem.materialId,
            },
          };
        });
        if (action.project) {
          setAllProjects((prev) => prev.map((p) => (p.id === projId ? action.project : p)));
          setActiveProjectState((prev) => (prev && prev.id === projId ? action.project : prev));
        }
        setSaveStatus('saved');
        setLastSavedAt(Date.now());
      }
      return;
    }

    if (action.type === 'feature_added' || action.type === 'feature_removed') {
      await refreshProjectDetails(action.projectId || activeProject?.id);
    }
  }, [activeProject?.id, refreshProjectDetails]);

  const sendCopilotMessage = useCallback(async (content: string) => {
    if (isStreaming) return;
    const userMsg: CopilotMessage = { id: `user-${Date.now()}`, role: 'user', content, timestamp: now() };
    
    if (activeProject) {
      setProjectMemory((prev) => {
        const mem = prev[activeProject.id];
        if (!mem) return prev;
        return {
          ...prev,
          [activeProject.id]: {
            ...mem, threads: mem.threads.map(t => t.id === mem.activeThreadId ? { ...t, messages: [...t.messages, userMsg] } : t)
          }
        };
      });
    } else {
      setWelcomeThread((prev) => ({
        ...prev,
        messages: [...prev.messages, userMsg]
      }));
    }

    setIsStreaming(true);
    try {
      const threadToUse = conversationThreads.find((t) => t.id === activeThreadId) || conversationThreads[0];
      const contextMessages = threadToUse ? [...threadToUse.messages, userMsg] : [userMsg];
      const aiReply = await sendChatMessage(contextMessages, activeProject?.id, activeProject ? activeThreadId : undefined);

      // Handle Autonomous Agent Actions (Single or Multi-Step)
      const actionList = aiReply.actions && aiReply.actions.length > 0
        ? aiReply.actions
        : (aiReply.action ? [aiReply.action] : (aiReply.engineeringResult?.action ? [aiReply.engineeringResult.action] : []));

      let effectiveProject = activeProject;

      for (const action of actionList) {
        if (!action) continue;

        if (action.type === 'project_created' && action.project) {
          const newProj: Project = action.project;
          effectiveProject = newProj;
          const defaultThreadId = `thread-${newProj.id}-default`;
          const allMsgs = [...(threadToUse ? threadToUse.messages : []), userMsg, aiReply];

          setProjectMemory((prev) => ({
            ...prev,
            [newProj.id]: {
              parameters: { ...newProj.parameters },
              materialId: newProj.parameters.materialId || 'aisi-4140',
              analysisResults: null,
              threads: [
                {
                  id: defaultThreadId,
                  title: 'Shaft Sizing & Verification',
                  createdAt: newProj.lastModified,
                  messages: allMsgs
                }
              ],
              activeThreadId: defaultThreadId
            }
          }));

          setAllProjects((prev) => {
            const exists = prev.some(p => p.id === newProj.id);
            return exists ? prev : [newProj, ...prev];
          });
          setActiveProjectState(newProj);
          setActivePage('workspace');
        }

        if (action.type === 'project_opened' && action.project) {
          await syncCopilotAction(action);
          effectiveProject = action.project;
          setActivePage('workspace');
        }

        if (action.type === 'project_updated' || action.type === 'project_archived' || action.type === 'project_restored') {
          await syncCopilotAction(action);
        }

        if ((action.type === 'parameters_updated' || action.type === 'geometry_updated') && action.parameters) {
          const updatedParams = action.parameters;
          const projId = action.projectId || effectiveProject?.id;
          if (projId) {
            setProjectMemory((prev) => {
              const mem = prev[projId];
              if (!mem) return prev;
              return {
                ...prev,
                [projId]: {
                  ...mem,
                  parameters: { ...mem.parameters, ...updatedParams },
                  materialId: updatedParams.materialId || mem.materialId
                }
              };
            });
            if (action.project) {
              setAllProjects((prev) => prev.map((p) => (p.id === projId ? action.project : p)));
              setActiveProjectState((prev) => (prev && prev.id === projId ? action.project : prev));
            }
            setSaveStatus('saved');
            setLastSavedAt(Date.now());
          }
        }

        if (action.type === 'feature_added' || action.type === 'feature_removed') {
          await refreshProjectDetails(action.projectId || effectiveProject?.id);
        }

        if (action.type === 'component_selected' && action.componentName) {
          setSelectedComponent({
            name: action.componentName,
            type: 'component'
          } as any);
        }

        if (action.type === 'version_saved' && action.version) {
          setDesignVersions((prev) => [action.version, ...prev]);
        }

        if (action.type === 'print_dialog_requested') {
          if (typeof window !== 'undefined' && typeof window.print === 'function') {
            setTimeout(() => {
              window.print();
            }, 300);
          }
        }

        if (action.type === 'pdf_exported' && action.pdfDownloadUrl) {
          if (typeof window !== 'undefined' && typeof document !== 'undefined') {
            const a = document.createElement('a');
            a.href = action.pdfDownloadUrl;
            a.download = `Engineering-Report-${action.projectId || 'document'}.pdf`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
          }
        }
      }

      if (actionList.some(a => a?.type === 'project_created')) {
        return;
      }

      const targetPersistId = effectiveProject?.id || activeProject?.id;
      if (targetPersistId) {
        setProjectMemory((prev) => {
          const mem = prev[targetPersistId];
          if (!mem) return prev;
          return {
            ...prev,
            [targetPersistId]: {
              ...mem, threads: mem.threads.map(t => t.id === mem.activeThreadId ? { ...t, messages: [...t.messages, aiReply] } : t)
            }
          };
        });
      } else {
        setWelcomeThread((prev) => ({
          ...prev,
          messages: [...prev.messages, aiReply]
        }));
      }
    } catch (error: any) {
      const errorMsg: CopilotMessage = { id: `error-${Date.now()}`, role: 'assistant', type: 'warning', content: `**Error:** ${error.message}`, timestamp: now() };
      if (activeProject) {
        setProjectMemory((prev) => {
          const mem = prev[activeProject.id];
          if (!mem) return prev;
          return {
            ...prev,
            [activeProject.id]: {
              ...mem, threads: mem.threads.map(t => t.id === mem.activeThreadId ? { ...t, messages: [...t.messages, errorMsg] } : t)
            }
          };
        });
      } else {
        setWelcomeThread((prev) => ({
          ...prev,
          messages: [...prev.messages, errorMsg]
        }));
      }
    } finally {
      setIsStreaming(false);
    }
  }, [activeProject, isStreaming, conversationThreads, activeThreadId, setActivePage, syncCopilotAction, refreshProjectDetails]);

  const applyRecommendation = useCallback((payload?: any) => {
    const updates: Partial<DesignParameters> = {};

    const pickNum = (val: any): number | undefined => {
      if (val === undefined || val === null || val === '') return undefined;
      const n = Number(val);
      return Number.isFinite(n) ? n : undefined;
    };

    const rawDia =
      pickNum(payload?.diameter) ??
      pickNum(payload?.diameterMm) ??
      pickNum(payload?.recommendedDiameter) ??
      pickNum(payload?.requiredDiameterMm) ??
      pickNum(payload?.minimumRequiredDiameterMm) ??
      pickNum(payload?.proposedValue);
    if (rawDia !== undefined && rawDia > 0) {
      updates.diameter = Math.round(rawDia * 100) / 100;
    }

    const rawTorque =
      pickNum(payload?.torque) ??
      pickNum(payload?.appliedTorqueNm) ??
      pickNum(payload?.torqueNm);
    if (rawTorque !== undefined && rawTorque >= 0) {
      updates.torque = Math.round(rawTorque * 100) / 100;
    }

    const rawForce =
      pickNum(payload?.force) ??
      pickNum(payload?.radialForceN) ??
      pickNum(payload?.radialLoadN);
    if (rawForce !== undefined && rawForce >= 0) {
      updates.force = Math.round(rawForce * 100) / 100;
    }

    const rawLength =
      pickNum(payload?.length) ??
      pickNum(payload?.shaftSpanMm) ??
      pickNum(payload?.lengthMm);
    if (rawLength !== undefined && rawLength > 0) {
      updates.length = Math.round(rawLength * 100) / 100;
    }

    const rawRpm =
      pickNum(payload?.rpm) ??
      pickNum(payload?.rotationalSpeedRpm);
    if (rawRpm !== undefined && rawRpm >= 0) {
      updates.rpm = Math.round(rawRpm * 100) / 100;
    }

    const rawFos =
      pickNum(payload?.safetyFactor) ??
      pickNum(payload?.targetSafetyFactor) ??
      pickNum(payload?.requiredFactorOfSafety);
    if (rawFos !== undefined && rawFos > 0) {
      updates.safetyFactor = Math.round(rawFos * 100) / 100;
    }

    const rawTemp =
      pickNum(payload?.temperature) ??
      pickNum(payload?.operatingTempC);
    if (rawTemp !== undefined && rawTemp >= -273 && rawTemp <= 2000) {
      updates.temperature = Math.round(rawTemp * 100) / 100;
    }

    const rawCrit = payload?.criterion ?? payload?.failureCriterion;
    if (typeof rawCrit === 'string' && rawCrit.trim()) {
      updates.criterion = rawCrit.toLowerCase().includes('tresca') ? 'Tresca' : 'Von Mises';
    }

    const rawMatId = payload?.materialId ?? payload?.material;
    if (typeof rawMatId === 'string' && rawMatId.trim()) {
      const q = rawMatId.trim().toLowerCase();
      const matchedMat = catalogMaterials.find(
        (m) => m.id.toLowerCase() === q || m.name.toLowerCase() === q || m.name.toLowerCase().includes(q)
      );
      if (matchedMat) updates.materialId = matchedMat.id;
    } else if (payload?.yieldStrengthMPa !== undefined) {
      const sy = Number(payload.yieldStrengthMPa);
      const matchedBySy = catalogMaterials.find((m) => Math.abs(m.yieldStrength - sy) < 1e-3);
      if (matchedBySy) updates.materialId = matchedBySy.id;
    }

    if (Object.keys(updates).length === 0) {
      updates.diameter = 45;
    }

    const summaryText = Object.entries(updates)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');

    const confirmMsg: CopilotMessage = {
      id: nextId(),
      role: 'assistant',
      type: 'recommendation',
      content: `Applied parameter updates to workstation: **${summaryText}**. Workstation CAD and calculations synchronized.`,
      timestamp: now(),
      actions: [{ label: 'Run Analysis', type: 'analyze' }],
    };

    if (!activeProject) {
      const nextDraftParams: DesignParameters = { ...draftParams, ...updates };
      setDraftParams(nextDraftParams);
      setWelcomeThread((prev) => ({
        ...prev,
        messages: [...prev.messages, confirmMsg],
      }));
      setLastAnalysisRunAt(Date.now());

      // Auto-provision a persistent backend project so subsequent work & Apply survive reloads
      const nowIso = new Date().toISOString();
      const newProjId = `proj-${Date.now()}`;
      setSaveStatus('saving');
      createProjectRecord({
        id: newProjId,
        name: 'Precision Shaft Design Project',
        description: 'Parametric shaft workspace synchronized from Copilot recommendation.',
        type: 'Shaft Design',
        status: 'Active',
        progress: 35,
        lastModified: nowIso,
        created: nowIso,
        parameters: nextDraftParams,
        tags: ['shaft', 'copilot'],
      })
        .then((createdProj) => {
          const defaultThreadId = `thread-${createdProj.id}-default`;
          setProjectMemory((prev) => ({
            ...prev,
            [createdProj.id]: {
              parameters: { ...nextDraftParams },
              materialId: nextDraftParams.materialId,
              analysisResults: null,
              threads: [
                {
                  id: defaultThreadId,
                  title: 'Shaft Sizing & Verification',
                  createdAt: nowIso,
                  messages: [...welcomeThread.messages, confirmMsg],
                },
              ],
              activeThreadId: defaultThreadId,
            },
          }));
          setAllProjects((prev) => [createdProj, ...prev]);
          setActiveProjectState(createdProj);
          setSaveStatus('saved');
          setLastSavedAt(Date.now());
        })
        .catch(() => {
          // Offline fallback: draft state already applied synchronously
          setSaveStatus('unsaved');
        });
      return;
    }

    setSaveStatus('saving');
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }

    const existingMem = projectMemory[activeProject.id] || buildFallbackMemory(activeProject);
    const newParams: DesignParameters = { ...existingMem.parameters, ...updates };

    setProjectMemory((prev) => {
      const mem = prev[activeProject.id] || buildFallbackMemory(activeProject);
      const syncedParams = { ...mem.parameters, ...updates };
      return {
        ...prev,
        [activeProject.id]: {
          ...mem,
          parameters: syncedParams,
          materialId: syncedParams.materialId || mem.materialId,
          analysisResults: null,
          threads: mem.threads.map((t) =>
            t.id === mem.activeThreadId ? { ...t, messages: [...t.messages, confirmMsg] } : t
          ),
        },
      };
    });
    setActiveProjectState((prev) =>
      prev && prev.id === activeProject.id ? { ...prev, parameters: newParams } : prev
    );
    setLastAnalysisRunAt(Date.now());
    persistProjectParameters(activeProject.id, newParams);
  }, [activeProject, draftParams, welcomeThread, projectMemory, buildFallbackMemory, persistProjectParameters]);

  const explainCalculation = useCallback(() => {
    const msg = generateCalculationExplanation(designParams, selectedMaterial);
    if (!activeProject) {
      setWelcomeThread((prev) => ({
        ...prev,
        messages: [...prev.messages, msg],
      }));
      return;
    }
    // Generate deterministic proof from active telemetry and material properties
    setProjectMemory((prev) => {
      const mem = prev[activeProject.id] || buildFallbackMemory(activeProject);
      return {
        ...prev,
        [activeProject.id]: {
          ...mem,
          threads: mem.threads.map(t => t.id === mem.activeThreadId ? { ...t, messages: [...t.messages, msg] } : t)
        }
      };
    });
  }, [activeProject, designParams, selectedMaterial, buildFallbackMemory]);

  const engineeringWarnings = useMemo(() => evaluateEngineeringWarnings(designParams, selectedMaterial), [designParams, selectedMaterial]);

  const applyWarningFix = useCallback((warningId: string) => {
    const warning = engineeringWarnings.find((w) => w.id === warningId);
    if (!warning || !warning.autoFixValue) return;
    Object.entries(warning.autoFixValue).forEach(([k, val]) => updateDesignParam(k as keyof DesignParameters, val as any));
    sendCopilotMessage(`Applied recommended fix for warning: "${warning.title}".`);
  }, [engineeringWarnings, updateDesignParam, sendCopilotMessage]);

  const toggleSaveMessage = useCallback((msgId: string) => {
    setSavedMessageIds((prev) => { const next = new Set(prev); if (next.has(msgId)) next.delete(msgId); else next.add(msgId); return next; });
  }, []);

  const saveDesignVersion = useCallback(async (label: string, notes: string = '') => {
    if (!activeProject) return;
    setVersionError(null);
    try {
      const created = await createProjectVersion(activeProject.id, {
        label,
        notes: notes || `Snapshot taken at ⌀${designParams.diameter} mm`,
        parameters: { ...designParams },
        materialId: selectedMaterial.id,
        materialName: selectedMaterial.name,
        // Never fabricate a FoS for a version snapshot: omit it when no
        // analysis exists or FoS is undefined (no applied load).
        factorOfSafety: analysisResults?.factorOfSafety ?? undefined,
        status: analysisResults ? analysisResults.status : 'warning',
        calculationSummary: analysisResults ? analysisResults.statusMessage : undefined,
      });
      setDesignVersions((prev) => [created, ...prev]);
      return created;
    } catch (err: any) {
      setVersionError(err.message || 'Failed to save design version');
      throw err;
    }
  }, [activeProject, designParams, selectedMaterial, analysisResults]);

  const restoreDesignVersion = useCallback(async (versionId: string) => {
    if (!activeProject) return;
    setVersionError(null);
    try {
      const { project: updatedProject, restoredVersion } = await restoreProjectVersion(activeProject.id, versionId);
      // Restore parameters into design memory
      setDesignParams({ ...restoredVersion.parameters });
      if (restoredVersion.materialId) {
        selectMaterial(restoredVersion.materialId);
      }
      setActiveProjectState(updatedProject);
      setProjectMemory((prev) => {
        const mem = prev[activeProject.id];
        if (!mem) return prev;
        return {
          ...prev,
          [activeProject.id]: {
            ...mem,
            parameters: updatedProject.parameters,
            materialId: updatedProject.parameters.materialId || mem.materialId,
          },
        };
      });
      return { project: updatedProject, restoredVersion };
    } catch (err: any) {
      setVersionError(err.message || 'Failed to restore design version');
      throw err;
    }
  }, [activeProject, setDesignParams, selectMaterial, setActiveProjectState]);

  const deleteDesignVersion = useCallback(async (versionId: string) => {
    if (!activeProject) return;
    setVersionError(null);
    try {
      await deleteProjectVersion(activeProject.id, versionId);
      setDesignVersions((prev) => prev.filter((v) => v.id !== versionId));
    } catch (err: any) {
      setVersionError(err.message || 'Failed to delete design version');
      throw err;
    }
  }, [activeProject]);

  if (isLoadingProjects && authUser) {
    return <div className="flex h-screen w-screen items-center justify-center bg-navy-950 text-white">Loading Engineering Environment...</div>;
  }

  return (
    <AppContext.Provider value={{ authUser, isAuthenticated: Boolean(authUser), authLoading, setupRequired, completeFirstRunSetup, loginUser, registerAccountAction, refreshAuthUser, logoutUser, deletedProjects, loadDeletedProjects, softDeleteProjectRecord, restoreDeletedProjectRecord, permanentlyDeleteProjectRecord, createNewProject, updateProjectMeta, duplicateProjectRecord, archiveProjectRecord, unarchiveProjectRecord, projectComponents, activeProjectComponent, setActiveProjectComponent, addProjectComponentRecord, createComponentRevisionRecord, persistedAnalyses, refreshProjectDetails, reloadActiveProjectFromServer, adoptCreatedProject, syncCopilotAction, activePage, setActivePage, activeProject, setActiveProject, allProjects, designParams, updateDesignParam, setDesignParams, resetParamsToStandard, saveStatus, lastSavedAt, saveError, saveProjectNow, selectedFit, setSelectedFit, selectedMaterial, selectMaterial, allMaterials: catalogMaterials, refreshMaterials, analysisResults, isAnalysisRunning, runAnalysis, lastAnalysisRunAt, selectedComponent, setSelectedComponent, copilotMessages, sendCopilotMessage, applyRecommendation, explainCalculation, isStreaming, conversationThreads, activeThreadId, createNewConversation, switchConversation, savedMessageIds, toggleSaveMessage, engineeringWarnings, applyWarningFix, isProblemModalOpen, setIsProblemModalOpen, isOptimizationModalOpen, setIsOptimizationModalOpen, isFileUploadModalOpen, setIsFileUploadModalOpen, isWarningsDrawerOpen, setIsWarningsDrawerOpen, isCommandPaletteOpen, setIsCommandPaletteOpen, isVersionHistoryOpen, setIsVersionHistoryOpen, isCompareModalOpen, setIsCompareModalOpen, isOnboardingModalOpen, setIsOnboardingModalOpen, designVersions, isLoadingVersions, versionError, saveDesignVersion, restoreDesignVersion, deleteDesignVersion, copilotOpen, setCopilotOpen, isMobileMenuOpen, setIsMobileMenuOpen, calculationsTab, setCalculationsTab, navigateToStandards, canvasMode, setCanvasMode }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): AppContextType {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
