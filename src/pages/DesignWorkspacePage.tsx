import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useApp } from '../context/AppContext';
import { useTheme } from '../design-system/ThemeContext';
import {
  Play,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Box,
  FileText,
  Activity,
  Sparkles,
  Save,
  Wrench,
  ShieldCheck,
  ArrowDownRight,
  Columns,
  ArrowUpRight,
  Sliders,
  Layers,
  History,
  BookOpen,
  Download,
  Undo2,
  Redo2,
  FilePlus2,
} from 'lucide-react';
import {
  calculateShaftTorsion,
  calculateShaftBending,
  calculatePowerTransmission,
  calculateShaftDeflection,
  calculateCombinedStress,
  solveMinimumShaftDiameterCombined,
  calculateFit,
  parseFitDesignation,
} from '../engineering';
import { STANDARDS_REGISTRY } from '../standards';
import { isCompleteMaterial } from '../types';
import { UploadedCadViewport3D } from '../components/cad/UploadedCadViewport3D';
import CadMaterialPanel from '../components/cad/CadMaterialPanel';
import {
  fetchProjectCadModelsApi,
  fetchCadModelByIdApi,
  downloadCadModelStepApi,
  downloadCadModelStlApi,
  type CadModelDTO,
} from '../services/cadModelsApi';
import { authorizedFetch, API_BASE_URL } from '../services/authApi';
import { EngineeringDrawingWorkspace } from '../components/drawing/EngineeringDrawingWorkspace';
import {
  CadAnalysisSourcesPanel,
  CadLeftPanel,
  CadPropertiesPanel,
} from '../components/cad/CadWorkspacePanels';
import {
  buildGeometryFeatures,
  draftsFromGeometryFeatures,
  sectionIdFor,
  validateCadFeatures,
  type CadFeatureDraft,
} from '../components/cad/cadFeatures';
import {
  archiveCadModelApi,
  deleteCadModelApi,
  effectiveJobStatus,
  fetchCadAnalysisSourcesApi,
  fetchCadJobModelApi,
  generateCadJobApi,
  isAccepted,
  isTerminalJobStatus,
  type CadAnalysisSource,
  type CadJobModel,
} from '../components/cad/cadJobApi';
import {
  canRedo,
  canUndo,
  createHistory,
  pushHistory,
  redoHistory,
  replacePresent,
  undoHistory,
  type EditorHistory,
} from '../components/cad/editorHistory';
import { ManufacturingInfoPanel } from '../components/drawing/ManufacturingInfoPanel';
import { DesignVerificationPanel } from '../components/drawing/DesignVerificationPanel';

type ViewTab = '3D View' | '2D Drawing' | 'Simulation' | 'Report';
type DockTab =
  | 'Analysis Results'
  | 'Stress Analysis'
  | 'Safety Check'
  | 'Manufacturing'
  | 'Simulation View'
  | 'Components & History'
  | 'Report';
type InspectorTab = 'Properties' | 'Materials' | 'Standards';

interface SpecFieldProps {
  label: string;
  unit: string;
  value: number;
  onChange: (val: number) => void;
  step?: number;
  min?: number;
  max?: number;
  invalid?: boolean;
}

function SpecField({ label, unit, value, onChange, step = 1, min, max, invalid = false }: SpecFieldProps) {
  return (
    <div className="flex items-center justify-between gap-2">
      <label className="text-[12px] text-[#475569] dark:text-[#94A3B8] font-medium truncate min-w-0">
        {label}
      </label>
      <div
        className={`flex items-center rounded-[6px] border overflow-hidden bg-white dark:bg-[#1B2942] shrink-0 transition-colors ${
          invalid
            ? 'border-[#DC2626] ring-1 ring-[#DC2626]/20'
            : 'border-[#E2E8F0] dark:border-[#334155] focus-within:border-[#2563EB] focus-within:ring-1 focus-within:ring-[#2563EB]/20'
        }`}
      >
        <input
          type="number"
          value={Number.isFinite(value) ? value : 0}
          onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
          step={step}
          min={min}
          max={max}
          className="w-[74px] px-2 py-1 text-[12px] font-mono tabular-nums text-[#172033] dark:text-white bg-transparent focus:outline-none text-right"
        />
        <span className="px-2 py-1 text-[10px] font-mono text-[#64748B] dark:text-[#94A3B8] bg-[#F8FAFC] dark:bg-[#101A2B] border-l border-[#E2E8F0] dark:border-[#334155] min-w-[38px] text-center">
          {unit}
        </span>
      </div>
    </div>
  );
}

const FIT_OPTIONS = ['H7/h6', 'H7/g6', 'H7/k6', 'H7/p6', 'H6/js5'] as const;

export default function DesignWorkspacePage() {
  const {
    designParams,
    updateDesignParam,
    selectedMaterial,
    allMaterials,
    selectMaterial,
    runAnalysis,
    isAnalysisRunning,
    selectedComponent,
    setSelectedComponent,
    setIsOptimizationModalOpen,
    setIsVersionHistoryOpen,
    activeProject,
    setActivePage,
    canvasMode,
    setCanvasMode,
    designVersions,
    saveDesignVersion,
    selectedFit,
    setSelectedFit,
    projectComponents,
    activeProjectComponent,
    setActiveProjectComponent,
    addProjectComponentRecord,
    createComponentRevisionRecord,
    persistedAnalyses,
    authUser,
  } = useApp();

  const { theme } = useTheme();
  const criterion = designParams.criterion || 'Von Mises';

  const [viewTab, setViewTab] = useState<ViewTab>('3D View');
  const [dockTab, setDockTab] = useState<DockTab>('Analysis Results');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('Properties');
  const [mobileTab, setMobileTab] = useState<'canvas' | 'inspector' | 'dock'>('canvas');
  const [snapshotSaving, setSnapshotSaving] = useState(false);
  const [newCompName, setNewCompName] = useState('');
  const [newCompType, setNewCompType] = useState('shaft');
  const [compBusy, setCompBusy] = useState(false);

  // ─── Parametric OpenCASCADE CAD State ────────────────────────────────────
  const [cadModels, setCadModels] = useState<CadModelDTO[]>([]);
  const [activeCadModel, setActiveCadModel] = useState<CadModelDTO | null>(null);
  const [isGeneratingCad, setIsGeneratingCad] = useState(false);
  const [isExportingStep, setIsExportingStep] = useState(false);
  const [isExportingStl, setIsExportingStl] = useState(false);
  const [isExportingDxf, setIsExportingDxf] = useState(false);
  const [cadError, setCadError] = useState<string | null>(null);

  // ─── Parametric shaft sections + features for CAD generation ──────────
  type CadEditorSnapshot = {
    sections: Array<{ diameterMm: number; lengthMm: number }>;
    features: CadFeatureDraft[];
  };
  const [editorHistory, setEditorHistory] = useState<EditorHistory<CadEditorSnapshot>>(() =>
    createHistory({
      sections: [
        { diameterMm: Number(designParams.diameter) || 0, lengthMm: Number(designParams.length) || 0 },
      ],
      features: [],
    })
  );
  const cadSections = editorHistory.present.sections;
  const cadFeatures = editorHistory.present.features;
  const cadSectionsTouchedRef = React.useRef(false);
  const lastEditRef = React.useRef<{ key: string; at: number }>({ key: '', at: 0 });

  const applyEditorEdit = useCallback(
    (next: CadEditorSnapshot, coalesceKey = '') => {
      cadSectionsTouchedRef.current = true;
      const now = Date.now();
      const coalesce =
        coalesceKey !== '' &&
        lastEditRef.current.key === coalesceKey &&
        now - lastEditRef.current.at < 800;
      lastEditRef.current = { key: coalesceKey, at: now };
      setEditorHistory((h) => (coalesce ? replacePresent(h, next) : pushHistory(h, next)));
    },
    []
  );

  const setCadSections = useCallback(
    (updater: (prev: CadEditorSnapshot['sections']) => CadEditorSnapshot['sections'], coalesceKey = '') => {
      setEditorHistory((h) => {
        const nextSections = updater(h.present.sections);
        const next = { sections: nextSections, features: h.present.features };
        const now = Date.now();
        const coalesce =
          coalesceKey !== '' &&
          lastEditRef.current.key === coalesceKey &&
          now - lastEditRef.current.at < 800;
        lastEditRef.current = { key: coalesceKey, at: now };
        return coalesce ? replacePresent(h, next) : pushHistory(h, next);
      });
      cadSectionsTouchedRef.current = true;
    },
    []
  );

  const setCadFeatures = useCallback((features: CadFeatureDraft[]) => {
    setEditorHistory((h) => pushHistory(h, { sections: h.present.sections, features }));
    cadSectionsTouchedRef.current = true;
  }, []);

  const undoEditor = useCallback(() => setEditorHistory((h) => undoHistory(h)), []);
  const redoEditor = useCallback(() => setEditorHistory((h) => redoHistory(h)), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoEditor();
        else undoEditor();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redoEditor();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undoEditor, redoEditor]);

  const [selectedSectionIndex, setSelectedSectionIndex] = useState<number | null>(null);
  const [creationMode, setCreationMode] = useState<'analysis' | 'manual'>('analysis');
  const [sourceRunId, setSourceRunId] = useState<string | null>(null);
  const [analysisSources, setAnalysisSources] = useState<CadAnalysisSource[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [jobState, setJobState] = useState<{ modelId: string; status: string; error?: string } | null>(null);
  const [revisionBusyId, setRevisionBusyId] = useState<string | null>(null);
  const latestJobRef = React.useRef<string>('');
  const latestValidAnalysisRef = React.useRef<{ id: string } | null>(null);

  // Follow analysis dimensions until the user edits sections manually
  useEffect(() => {
    if (cadSectionsTouchedRef.current) return;
    setEditorHistory((h) =>
      replacePresent(h, {
        sections: [
          { diameterMm: Number(designParams.diameter) || 0, lengthMm: Number(designParams.length) || 0 },
        ],
        features: h.present.features,
      })
    );
  }, [designParams.diameter, designParams.length]);

  const cadSectionsValid =
    cadSections.length > 0 &&
    cadSections.every(
      (s) =>
        Number.isFinite(s.diameterMm) && s.diameterMm > 0 && Number.isFinite(s.lengthMm) && s.lengthMm > 0
    );
  const cadSectionsTotalLength = cadSections.reduce(
    (sum, s) => sum + (Number.isFinite(s.lengthMm) ? s.lengthMm : 0),
    0
  );
  const cadSectionsMaxDiameter = cadSections.reduce(
    (max, s) => Math.max(max, Number.isFinite(s.diameterMm) ? s.diameterMm : 0),
    0
  );

  const updateCadSection = (index: number, field: 'diameterMm' | 'lengthMm', value: number) => {
    setCadSections(
      (prev) => prev.map((s, i) => (i === index ? { ...s, [field]: value } : s)),
      `section-${index}-${field}`
    );
  };

  const addCadSection = () => {
    setCadSections((prev) => [
      ...prev,
      { diameterMm: prev[prev.length - 1]?.diameterMm || 0, lengthMm: 0 },
    ]);
  };

  const removeCadSection = (index: number) => {
    setCadSections((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
    setSelectedSectionIndex(null);
  };

  const resetCadSections = () => {
    cadSectionsTouchedRef.current = false;
    setCreationMode('analysis');
    setSourceRunId(latestValidAnalysisRef.current?.id ?? null);
    setEditorHistory((h) =>
      pushHistory(h, {
        sections: [
          { diameterMm: Number(designParams.diameter) || 0, lengthMm: Number(designParams.length) || 0 },
        ],
        features: [],
      })
    );
    setSelectedSectionIndex(null);
  };

  const cadFeatureErrors = useMemo(
    () => validateCadFeatures(cadSections, cadFeatures),
    [cadSections, cadFeatures]
  );
  const cadFeaturesValid = cadFeatureErrors.length === 0;
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);

  const activeProjectIdRef = React.useRef<string | undefined>(activeProject?.id);
  activeProjectIdRef.current = activeProject?.id;

  const applyModelToEditor = useCallback((model: CadJobModel) => {
    const sections = (model.geometrySpec.sections || []).map((s) => ({
      diameterMm: Number(s.diameterMm) || 0,
      lengthMm: Number(s.lengthMm) || 0,
    }));
    if (sections.length === 0) return;
    cadSectionsTouchedRef.current = true;
    setEditorHistory(
      createHistory({
        sections,
        features: draftsFromGeometryFeatures(sections, model.geometrySpec.features),
      })
    );
    setSelectedSectionIndex(null);
    setSourceRunId(model.geometrySpec.sourceAnalysisRunId || model.analysisRunId || null);
  }, []);

  const loadProjectCadModels = useCallback(
    async (projectId: string) => {
      try {
        const list = await fetchProjectCadModelsApi(projectId);
        if (activeProjectIdRef.current !== projectId) return;
        setCadModels(list as CadJobModel[]);
        if (list.length > 0) {
          const detailed = await fetchCadModelByIdApi(projectId, list[0].id);
          if (activeProjectIdRef.current !== projectId) return;
          setActiveCadModel(detailed);
          applyModelToEditor(detailed as CadJobModel);
        } else {
          setActiveCadModel(null);
        }
      } catch {
        if (activeProjectIdRef.current !== projectId) return;
        setCadModels([]);
        setActiveCadModel(null);
      }
    },
    [applyModelToEditor]
  );

  const loadAnalysisSources = useCallback(async (projectId: string) => {
    setSourcesLoading(true);
    setSourcesError(null);
    try {
      const sources = await fetchCadAnalysisSourcesApi(projectId);
      if (activeProjectIdRef.current !== projectId) return;
      setAnalysisSources(sources);
    } catch (err: any) {
      if (activeProjectIdRef.current !== projectId) return;
      setAnalysisSources([]);
      setSourcesError(err?.message || 'Analysis sources unavailable.');
    } finally {
      if (activeProjectIdRef.current === projectId) setSourcesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!activeProject?.id) {
      setAnalysisSources([]);
      setSourceRunId(null);
      setJobState(null);
      latestJobRef.current = '';
      return;
    }
    loadAnalysisSources(activeProject.id);
  }, [activeProject?.id, loadAnalysisSources]);

  useEffect(() => {
    if (!activeProject?.id) {
      setCadModels([]);
      setActiveCadModel(null);
      return;
    }
    loadProjectCadModels(activeProject.id);
  }, [activeProject?.id, loadProjectCadModels]);

  const latestValidAnalysis = useMemo(
    () => persistedAnalyses.find((r) => r.status !== 'fail' && r.status !== 'error') || null,
    [persistedAnalyses]
  );
  latestValidAnalysisRef.current = latestValidAnalysis;

  const sourceAnalysis = useMemo(
    () => persistedAnalyses.find((r) => r.id === sourceRunId) || null,
    [persistedAnalyses, sourceRunId]
  );
  const engineeringStatusLabel = !sourceAnalysis
    ? 'Not evaluated'
    : sourceAnalysis.status === 'pass'
      ? 'PASS'
      : sourceAnalysis.status === 'fail' || sourceAnalysis.status === 'error'
        ? 'FAIL'
        : String(sourceAnalysis.status).toUpperCase();

  const pollCadJob = useCallback(
    async (projectId: string, modelId: string): Promise<CadJobModel | null> => {
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        if (latestJobRef.current !== modelId) return null; // superseded by a newer request
        const model = await fetchCadJobModelApi(projectId, modelId);
        if (latestJobRef.current !== modelId) return null;
        const status = effectiveJobStatus(model);
        setJobState({ modelId, status, error: model.jobError || undefined });
        if (isTerminalJobStatus(status) || model.tessellationPayload) return model;
        await new Promise((r) => setTimeout(r, 1500));
      }
      throw new Error('CAD generation timed out after 120 seconds. The job may still complete; reload revisions to check.');
    },
    []
  );

  const finishCadGeneration = useCallback(
    async (projectId: string, model: CadJobModel) => {
      setActiveCadModel(model);
      setCadModels((prev) => [model, ...prev.filter((m) => m.id !== model.id)]);
      const status = effectiveJobStatus(model);
      if (status === 'FAILED' || model.validationStatus === 'FAILED') {
        setCadError(model.jobError || 'OpenCASCADE CAD generation failed.');
      } else {
        setCadError(null);
        applyModelToEditor(model);
      }
      loadProjectCadModels(projectId);
    },
    [applyModelToEditor, loadProjectCadModels]
  );

  const runCadGeneration = useCallback(
    async (payload: Parameters<typeof generateCadJobApi>[1]) => {
      if (!activeProject?.id) {
        setCadError('Save or open a project before generating a CAD model.');
        return;
      }
      const projectId = activeProject.id;
      setCadError(null);
      setIsGeneratingCad(true);
      try {
        const result = await generateCadJobApi(projectId, payload);
        if (isAccepted(result)) {
          latestJobRef.current = result.modelId;
          setJobState({ modelId: result.modelId, status: result.jobStatus || 'QUEUED' });
          const model = await pollCadJob(projectId, result.modelId);
          if (model) await finishCadGeneration(projectId, model);
        } else {
          latestJobRef.current = result.id;
          setJobState({ modelId: result.id, status: effectiveJobStatus(result) });
          await finishCadGeneration(projectId, result);
        }
      } catch (err: any) {
        setCadError(err?.message || 'OpenCASCADE CAD generation failed.');
        setJobState((prev) => (prev ? { ...prev, status: 'FAILED', error: err?.message } : prev));
      } finally {
        setIsGeneratingCad(false);
      }
    },
    [activeProject?.id, pollCadJob, finishCadGeneration]
  );

  const handleGenerateCadModel = useCallback(async () => {
    if (!cadSectionsValid) {
      setCadError('Every shaft section needs a positive diameter (mm) and length (mm) before CAD generation.');
      return;
    }
    if (!cadFeaturesValid) {
      setCadError('Fix the feature errors before regenerating: ' + cadFeatureErrors[0]?.message);
      return;
    }
    const analysisRunId = sourceRunId || latestValidAnalysis?.id || '';
    if (creationMode === 'analysis' && !analysisRunId) {
      setCadError('Select a saved engineering analysis as the CAD source, or switch to Manual CAD Design.');
      return;
    }
    await runCadGeneration({
      analysisRunId: analysisRunId || undefined,
      componentId: activeProjectComponent?.id ?? null,
      geometrySpec: {
        geometryType: 'solid_shaft',
        unit: 'mm',
        sections: cadSections.map((s, i) => ({
          sectionId: sectionIdFor(i),
          diameterMm: Number(s.diameterMm),
          lengthMm: Number(s.lengthMm),
          provenance: creationMode === 'analysis' ? 'ENGINEERING_SELECTED' : 'USER_PROVIDED',
        })),
        features: buildGeometryFeatures(cadSections, cadFeatures),
        sourceAnalysisRunId: analysisRunId,
      },
    });
  }, [
    cadSections,
    cadSectionsValid,
    cadFeatures,
    cadFeaturesValid,
    cadFeatureErrors,
    creationMode,
    sourceRunId,
    latestValidAnalysis,
    activeProjectComponent?.id,
    runCadGeneration,
  ]);

  const handleUseAnalysisDimensions = useCallback(
    (source: CadAnalysisSource) => {
      if (!source.derivable || source.sections.length === 0) return;
      setCreationMode('analysis');
      setSourceRunId(source.runId);
      applyEditorEdit({ sections: source.sections.map((s) => ({ ...s })), features: [] });
      setSelectedSectionIndex(null);
      setCadError(null);
    },
    [applyEditorEdit]
  );

  const handleGenerateFromAnalysis = useCallback(
    async (source: CadAnalysisSource) => {
      setCreationMode('analysis');
      setSourceRunId(source.runId);
      await runCadGeneration({
        fromAnalysisRunId: source.runId,
        componentId: activeProjectComponent?.id ?? null,
      });
    },
    [activeProjectComponent?.id, runCadGeneration]
  );

  const handleLoadRevision = useCallback(
    async (model: CadJobModel) => {
      if (!activeProject?.id) return;
      setRevisionBusyId(model.id);
      try {
        const detailed = await fetchCadJobModelApi(activeProject.id, model.id);
        setActiveCadModel(detailed);
        applyModelToEditor(detailed);
        setJobState({ modelId: detailed.id, status: effectiveJobStatus(detailed) });
        setCadError(null);
      } catch (err: any) {
        setCadError(err?.message || 'Failed to load CAD revision.');
      } finally {
        setRevisionBusyId(null);
      }
    },
    [activeProject?.id, applyModelToEditor]
  );

  const handleArchiveRevision = useCallback(
    async (model: CadJobModel) => {
      if (!activeProject?.id) return;
      setRevisionBusyId(model.id);
      try {
        await archiveCadModelApi(activeProject.id, model.id);
        await loadProjectCadModels(activeProject.id);
      } catch (err: any) {
        setCadError(err?.message || 'Failed to archive CAD revision.');
      } finally {
        setRevisionBusyId(null);
      }
    },
    [activeProject?.id, loadProjectCadModels]
  );

  const handleDeleteRevision = useCallback(
    async (model: CadJobModel) => {
      if (!activeProject?.id) return;
      setRevisionBusyId(model.id);
      try {
        await deleteCadModelApi(activeProject.id, model.id);
        if (activeCadModel?.id === model.id) setActiveCadModel(null);
        await loadProjectCadModels(activeProject.id);
      } catch (err: any) {
        setCadError(
          err?.status === 409
            ? err?.message || 'Only failed or superseded revisions can be deleted. Archive this revision instead.'
            : err?.message || 'Failed to delete CAD revision.'
        );
      } finally {
        setRevisionBusyId(null);
      }
    },
    [activeProject?.id, activeCadModel?.id, loadProjectCadModels]
  );

  const handleNewModel = useCallback(() => {
    latestJobRef.current = '';
    setJobState(null);
    setActiveCadModel(null);
    resetCadSections();
    setCadError(null);
  }, [resetCadSections]);

  const handleExportStep = useCallback(async () => {
    if (!activeProject?.id || !activeCadModel) return;
    setIsExportingStep(true);
    setCadError(null);
    try {
      await downloadCadModelStepApi(
        activeProject.id,
        activeCadModel.id,
        `shaft-${activeProject.id}-${activeCadModel.revisionCode}.step`
      );
    } catch (err: any) {
      setCadError(err?.message || 'STEP export failed.');
    } finally {
      setIsExportingStep(false);
    }
  }, [activeProject?.id, activeCadModel]);

  const handleExportStl = useCallback(async () => {
    if (!activeProject?.id || !activeCadModel) return;
    if (!activeCadModel.stlDownloadUrl && !activeCadModel.stlFileId) {
      setCadError('STL export is not available for this CAD revision. Regenerate the CAD model to create a verified STL export.');
      return;
    }
    setIsExportingStl(true);
    setCadError(null);
    try {
      await downloadCadModelStlApi(
        activeProject.id,
        activeCadModel.id,
        `shaft-${activeProject.id}-${activeCadModel.revisionCode}.stl`
                    );
    } catch (err: any) {
      setCadError(err?.message || 'STL export failed.');
    } finally {
      setIsExportingStl(false);
    }
  }, [activeProject?.id, activeCadModel]);

  const handleExportDxf = useCallback(async () => {
    if (!activeProject?.id) return;
    setIsExportingDxf(true);
    setCadError(null);
    try {
      const res = await authorizedFetch(
        `${API_BASE_URL}/api/projects/${encodeURIComponent(activeProject.id)}/drawing/export?format=dxf`
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `DXF export failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `shaft-drawing-${activeProject.id}.dxf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setCadError(err?.message || 'DXF export failed.');
    } finally {
      setIsExportingDxf(false);
    }
  }, [activeProject?.id]);

  // ─── Deterministic Engineering Physics Calculations ──────────────────────
  const safeDiameter = Math.max(designParams.diameter || 0.1, 0.1);
  const safeLength = Math.max(designParams.length || 1, 1);

  const torsionCalc = calculateShaftTorsion({
    torque: designParams.torque,
    diameter: safeDiameter,
    yieldStrength: selectedMaterial.yieldStrength ?? undefined,
    targetSafetyFactor: designParams.safetyFactor,
  });

  const bendingCalc = calculateShaftBending({
    force: designParams.force,
    length: safeLength,
    diameter: safeDiameter,
    allowableYieldStrength: selectedMaterial.yieldStrength ?? undefined,
  });

  const powerCalc = calculatePowerTransmission({
    torque: designParams.torque,
    rpm: designParams.rpm,
  });

  const deflectionCalc = calculateShaftDeflection({
    force: designParams.force,
    length: safeLength,
    diameter: safeDiameter,
    // 0 = modulus not sourced; the deflection engine reports Invalid Input
    // instead of computing on an assumed modulus.
    elasticModulus: selectedMaterial.elasticModulus ?? 0,
    deflectionLimitRatio: designParams.deflectionLimitRatio,
  });

  const combinedStressCalc = calculateCombinedStress({
    bendingStressMPa: bendingCalc.result.bendingStressMPa,
    shearStressMPa: torsionCalc.result.shearStressMPa,
    yieldStrengthMPa: selectedMaterial.yieldStrength ?? 0,
    criterion,
    targetSafetyFactor: designParams.safetyFactor,
  });

  // Sizing requires yield strength + target FoS; incomplete inputs (0 = not
  // provided) must render an incomplete state, never throw or substitute.
  const completeMaterial = isCompleteMaterial(selectedMaterial) ? selectedMaterial : null;
  const sizingInputsComplete =
    completeMaterial !== null &&
    Number.isFinite(designParams.safetyFactor) && designParams.safetyFactor > 0;
  const minDiameterSol = sizingInputsComplete && completeMaterial
    ? solveMinimumShaftDiameterCombined({
        torqueNm: designParams.torque,
        radialForceN: designParams.force,
        lengthMm: safeLength,
        yieldStrengthMPa: completeMaterial.yieldStrength,
        targetSafetyFactor: designParams.safetyFactor,
        criterion,
        elasticModulusGPa: completeMaterial.elasticModulus,
        deflectionLimitRatio: designParams.deflectionLimitRatio,
      })
    : null;

  // Real ISO 286 fit evaluation for active shaft diameter
  const fitCalculation = useMemo(() => {
    try {
      const parsed = parseFitDesignation(selectedFit, Math.min(Math.max(safeDiameter, 1), 500));
      if (!parsed) return null;
      return calculateFit(parsed.nominalMm, parsed.holeClass, parsed.shaftClass);
    } catch {
      return null;
    }
  }, [selectedFit, safeDiameter]);

  const verifiedStandards = useMemo(
    () => STANDARDS_REGISTRY.filter((s) => s.verificationStatus === 'verified').slice(0, 8),
    []
  );

  const equivalentStress = combinedStressCalc.result.equivalentStressMPa;
  const allowableStressMPa = (selectedMaterial.yieldStrength ?? 0) / Math.max(designParams.safetyFactor, 0.1);
  const fos = combinedStressCalc.result.factorOfSafety;
  const allowableDeflectionMm = deflectionCalc.result.allowableDeflectionMm || safeLength / 1000;
  const isUndersized = minDiameterSol !== null && designParams.diameter < minDiameterSol.requiredDiameterMm;
  const hasInvalidInputs = designParams.diameter <= 0 || designParams.length <= 0 || designParams.safetyFactor <= 0;

  const isPass = !hasInvalidInputs && combinedStressCalc.status === 'pass' && deflectionCalc.status === 'pass' && !isUndersized;
  const isWarning = !hasInvalidInputs && (combinedStressCalc.status === 'warning' || deflectionCalc.status === 'warning') && !isUndersized;

  const d_m = safeDiameter / 1000;
  const l_m = safeLength / 1000;
  const volume = (Math.PI / 4) * Math.pow(d_m, 2) * l_m;
  const weight = selectedMaterial.density !== null && selectedMaterial.density !== undefined ? selectedMaterial.density * volume : Number.NaN;
  const powerKW = powerCalc.result.powerKW;

  const activeAnalysisResult = useMemo(
    () => ({
      shearStress: torsionCalc.result.shearStressMPa,
      bendingStress: bendingCalc.result.bendingStressMPa,
      vonMisesStress: combinedStressCalc.result.equivalentStressMPa,
      equivalentStress: combinedStressCalc.result.equivalentStressMPa,
      yieldStrength: selectedMaterial.yieldStrength ?? 0,
      factorOfSafety: combinedStressCalc.result.factorOfSafety,
      maxDeflection: deflectionCalc.result.maxDeflectionMm,
      torqueCapacity: torsionCalc.result.polarSectionModulusMm3,
      fatigueLife: 1e6,
      status: isPass ? ('pass' as const) : isWarning ? ('warning' as const) : ('fail' as const),
      statusMessage: isPass ? 'Design compliant' : 'Check stress or deflection limits',
      isPass,
    }),
    [torsionCalc, bendingCalc, combinedStressCalc, selectedMaterial, deflectionCalc, isPass, isWarning]
  );

  const statusColor = hasInvalidInputs
    ? 'text-[#64748B]'
    : isPass
    ? 'text-[#16A34A]'
    : isWarning
    ? 'text-[#D97706]'
    : 'text-[#DC2626]';
  const statusRingStroke = hasInvalidInputs
    ? '#94A3B8'
    : isPass
    ? '#16A34A'
    : isWarning
    ? '#D97706'
    : '#DC2626';
  const statusBg = hasInvalidInputs
    ? 'bg-[#F8FAFC] dark:bg-[#162236] border-[#E2E8F0] dark:border-[#334155]'
    : isPass
    ? 'bg-[#F0FDF4] dark:bg-[#052E16]/30 border-[#BBF7D0] dark:border-[#16A34A]/40'
    : isWarning
    ? 'bg-[#FFFBEB] dark:bg-[#451A03]/30 border-[#FDE68A] dark:border-[#D97706]/40'
    : 'bg-[#FEF2F2] dark:bg-[#450A0A]/30 border-[#FECACA] dark:border-[#DC2626]/40';
  const statusText = hasInvalidInputs ? 'Invalid' : isPass ? 'Passed' : isWarning ? 'Warning' : 'Failed';

  const stressUtilizationPct = Math.min(Math.round((equivalentStress / Math.max(allowableStressMPa, 1)) * 100), 100);
  const deflectionUtilizationPct = Math.min(
    Math.round((deflectionCalc.result.maxDeflectionMm / Math.max(allowableDeflectionMm, 0.0001)) * 100),
    100
  );

  const StatusIcon = ({ size = 14 }: { size?: number }) => {
    if (hasInvalidInputs) return <AlertTriangle size={size} className="text-[#64748B]" />;
    if (isPass) return <CheckCircle2 size={size} className="text-[#16A34A]" />;
    if (isWarning) return <AlertTriangle size={size} className="text-[#D97706]" />;
    return <XCircle size={size} className="text-[#DC2626]" />;
  };

  const handleSaveSnapshot = async () => {
    if (!activeProject || snapshotSaving) return;
    setSnapshotSaving(true);
    try {
      await saveDesignVersion('Manual Checkpoint', `Saved at Ø${designParams.diameter} mm, ${selectedMaterial.name}`);
    } catch {
      // handled in context
    } finally {
      setSnapshotSaving(false);
    }
  };

  const effectiveCanvasTab: ViewTab = canvasMode === '2d' ? '2D Drawing' : viewTab;

  if (!activeProject) {
    return (
      <div
        data-testid="cad-no-project"
        className="flex min-h-[calc(100vh-62px)] w-full items-center justify-center p-6 bg-[#F5F7FB] dark:bg-[#0D1526]"
      >
        <div className="max-w-md w-full bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-[10px] p-6 text-center space-y-4">
          <h1 className="text-lg font-semibold text-[#0F172A] dark:text-white">No Active Project Selected</h1>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
            CAD models belong to a saved project and are generated from its validated calculations.
            Open or create a project before using the CAD workspace. No model from another project is shown here.
          </p>
          <button
            type="button"
            onClick={() => setActivePage('projects')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold"
          >
            Open Projects
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col xl:grid xl:grid-cols-[minmax(0,1fr)_304px] 2xl:grid-cols-[minmax(0,1fr)_332px] xl:grid-rows-[minmax(0,1fr)_auto] h-full w-full overflow-hidden bg-[#F5F7FB] dark:bg-[#0D1526] font-sans">
      {/* Mobile / Tablet Switcher */}
      <div className="xl:hidden flex border-b border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] shrink-0">
        {(['canvas', 'inspector', 'dock'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setMobileTab(tab)}
            className={`flex-1 py-2 text-[11px] font-semibold transition-colors border-b-2 ${
              mobileTab === tab ? 'border-[#2563EB] text-[#2563EB]' : 'border-transparent text-[#64748B]'
            }`}
          >
            {tab === 'canvas' ? '3D Viewport' : tab === 'inspector' ? 'Properties' : 'Analysis'}
          </button>
        ))}
      </div>

      {/* ─── GRID CELL [1,1]: CAD VIEWPORT STAGE ────────────────────────────────── */}
      <section
        className={`flex-1 min-w-0 min-h-0 flex-col overflow-hidden bg-white dark:bg-[#101A2B] ${
          mobileTab === 'canvas' ? 'flex' : 'hidden xl:flex'
        }`}
      >
        {/* View Tabs Strip */}
        <div className="h-10 px-3 bg-white dark:bg-[#101A2B] border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-0.5 overflow-x-auto">
            {(['3D View', '2D Drawing', 'Simulation', 'Report'] as ViewTab[]).map((tab) => (
              <button
                key={tab}
                onClick={() => {
                  setViewTab(tab);
                  if (tab === '2D Drawing') setCanvasMode('2d');
                  else if (tab === '3D View') setCanvasMode('3d');
                  else if (tab === 'Simulation') {
                    setCanvasMode('3d');
                    setDockTab('Stress Analysis');
                  } else if (tab === 'Report') {
                    setActivePage('reports');
                  }
                }}
                className={`px-3 py-1.5 text-[12px] font-medium rounded-[5px] transition-colors whitespace-nowrap ${
                  effectiveCanvasTab === tab && canvasMode !== 'split'
                    ? 'text-[#2563EB] bg-[#EFF6FF] dark:bg-[#1B2942] font-semibold'
                    : 'text-[#64748B] hover:text-[#172033] dark:hover:text-white hover:bg-[#F8FAFC] dark:hover:bg-[#1B2942]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden 2xl:inline-flex items-center px-2 py-0.5 rounded-[4px] bg-[#F8FAFC] dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] text-[11px] font-mono text-[#64748B] tabular-nums">
              ⌀{designParams.diameter}×{designParams.length}mm · {selectedMaterial.name}
            </span>
            <button
              onClick={() => setCanvasMode(canvasMode === 'split' ? '3d' : 'split')}
              className={`flex items-center gap-1 px-2 py-1 rounded-[5px] border text-[11px] font-medium transition-colors ${
                canvasMode === 'split'
                  ? 'bg-[#EFF6FF] border-[#BFDBFE] text-[#2563EB] font-semibold'
                  : 'border-[#E2E8F0] dark:border-[#334155] text-[#64748B] hover:text-[#172033] dark:hover:text-white hover:bg-[#F8FAFC]'
              }`}
              title="Toggle Split View (3D CAD + 2D Drawing)"
            >
              <Columns size={12} />
              <span className="hidden md:inline">Split</span>
            </button>
          </div>
        </div>

        {/* CAD Toolbar */}
        <div
          data-testid="cad-toolbar"
          className="px-3 py-1.5 bg-white dark:bg-[#101A2B] border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center gap-1.5 flex-wrap shrink-0"
        >
          <button
            type="button"
            data-testid="cad-new-model"
            onClick={handleNewModel}
            className="px-2.5 py-1 rounded-[5px] bg-white hover:bg-[#F1F5F9] dark:bg-[#101A2B] dark:hover:bg-[#1E293B] text-[#0F172A] dark:text-[#F0F4FA] border border-[#CBD5E1] dark:border-[#334155] font-semibold text-[11px] flex items-center gap-1"
            title="Start a new model from the current analysis dimensions"
          >
            <FilePlus2 size={11} /> New Model
          </button>
          <button
            type="button"
            data-testid="cad-regenerate"
            onClick={handleGenerateCadModel}
            disabled={isGeneratingCad || !cadSectionsValid || !cadFeaturesValid}
            className="px-2.5 py-1 rounded-[5px] bg-[#0F766E] hover:bg-[#0D9488] text-white font-semibold text-[11px] flex items-center gap-1 disabled:opacity-50"
            title="Regenerate geometry from the current parametric definition"
          >
            {isGeneratingCad ? <Loader2 size={11} className="animate-spin" /> : <Box size={11} />}
            {activeCadModel ? 'Regenerate' : 'Generate'}
          </button>
          <button
            type="button"
            data-testid="cad-undo"
            onClick={undoEditor}
            disabled={!canUndo(editorHistory)}
            className="px-2 py-1 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#CBD5E1] dark:border-[#334155] text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
            title="Undo editor change (Ctrl+Z)"
          >
            <Undo2 size={11} /> Undo
          </button>
          <button
            type="button"
            data-testid="cad-redo"
            onClick={redoEditor}
            disabled={!canRedo(editorHistory)}
            className="px-2 py-1 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#CBD5E1] dark:border-[#334155] text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40"
            title="Redo editor change (Ctrl+Shift+Z)"
          >
            <Redo2 size={11} /> Redo
          </button>
          <span className="w-px h-4 bg-[#E2E8F0] dark:bg-[#334155] mx-0.5" />
          <button
            type="button"
            onClick={handleExportStep}
            disabled={!activeCadModel || isExportingStep}
            className="px-2.5 py-1 rounded-[5px] bg-[#0F172A] hover:bg-[#1E293B] dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] text-white font-semibold text-[11px] flex items-center gap-1 disabled:opacity-50"
          >
            <Download size={11} /> STEP
          </button>
          <button
            type="button"
            onClick={handleExportStl}
            disabled={!activeCadModel || isExportingStl || (!activeCadModel.stlDownloadUrl && !activeCadModel.stlFileId)}
            className="px-2.5 py-1 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#CBD5E1] dark:border-[#334155] font-semibold text-[11px] flex items-center gap-1 disabled:opacity-50"
          >
            <Download size={11} /> STL
          </button>
          <button
            type="button"
            onClick={handleExportDxf}
            disabled={isExportingDxf}
            className="px-2.5 py-1 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#CBD5E1] dark:border-[#334155] font-semibold text-[11px] flex items-center gap-1 disabled:opacity-50"
          >
            <Download size={11} /> DXF
          </button>
          <span className="w-px h-4 bg-[#E2E8F0] dark:bg-[#334155] mx-0.5" />
          <span
            data-testid="cad-geometry-status"
            className="px-1.5 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B2942] text-[#334155] dark:text-[#CBD5E1] font-mono text-[10px] font-semibold"
            title="Geometry validity from the OpenCASCADE generation pipeline"
          >
            Geometry: {jobState ? jobState.status : activeCadModel ? effectiveJobStatus(activeCadModel as CadJobModel) : 'NONE'}
            {activeCadModel ? ` · ${activeCadModel.validationStatus}` : ''}
          </span>
          <span
            data-testid="cad-engineering-status"
            className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
              engineeringStatusLabel === 'PASS'
                ? 'bg-[#DCFCE7] text-[#15803D] dark:bg-[#052E16] dark:text-[#4ADE80]'
                : engineeringStatusLabel === 'FAIL'
                  ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
            }`}
            title="Engineering safety status of the source analysis — separate from geometry validity"
          >
            Engineering: {engineeringStatusLabel}
          </span>
          {activeCadModel && (
            <span className="px-1.5 py-0.5 rounded bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] font-mono text-[10px] font-semibold">
              {activeCadModel.revisionCode}
            </span>
          )}
          {jobState && (jobState.status === 'QUEUED' || jobState.status === 'RUNNING') && (
            <span className="inline-flex items-center gap-1 text-[10px] font-mono text-[#64748B]">
              <Loader2 size={10} className="animate-spin" /> Generating geometry…
            </span>
          )}
        </div>

        {activeProject && activeCadModel && (
          <CadMaterialPanel
            projectId={activeProject.id}
            model={activeCadModel}
            materials={allMaterials}
            canWrite={Boolean(authUser && authUser.role !== 'viewer')}
            onAssigned={(updated) => {
              setActiveCadModel(updated);
              setCadModels((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
            }}
          />
        )}

        {/* 3D / 2D Viewport Canvas Body */}
        <div className="flex-1 min-h-0 min-w-0 flex flex-col lg:flex-row relative overflow-hidden">
          {(canvasMode === '3d' || canvasMode === 'split') && (
            <div className="hidden lg:block w-60 shrink-0 border-r border-[#E2E8F0] dark:border-[#1E2D45] overflow-y-auto p-2 bg-[#F8FAFC] dark:bg-[#0D1526]">
              <CadLeftPanel
                projectName={activeProject.name}
                activeModel={activeCadModel as CadJobModel | null}
                sections={cadSections}
                features={cadFeatures}
                selectedSectionIndex={selectedSectionIndex}
                onSelectSection={setSelectedSectionIndex}
                revisions={cadModels as CadJobModel[]}
                onLoadRevision={handleLoadRevision}
                onArchiveRevision={handleArchiveRevision}
                onDeleteRevision={handleDeleteRevision}
                revisionBusyId={revisionBusyId}
              />
            </div>
          )}
          {(canvasMode === '3d' || canvasMode === 'split') && (
            <div
              className={`${
                canvasMode === 'split'
                  ? 'w-full lg:w-1/2 h-1/2 lg:h-full border-b lg:border-b-0 lg:border-r border-[#E2E8F0] dark:border-[#1E2D45]'
                  : 'w-full h-full'
              } min-w-0 min-h-0 flex flex-col`}
            >
              <div className="px-3 py-1.5 border-b border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526] flex items-center justify-between gap-2 text-[11px] shrink-0">
                {activeCadModel ? (
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <span className="px-1.5 py-0.5 rounded bg-[#DCFCE7] text-[#15803D] dark:bg-[#052E16] dark:text-[#4ADE80] font-mono font-semibold">
                      {activeCadModel.validationStatus} B-REP
                    </span>
                    <span className="font-mono font-semibold text-[#0F172A] dark:text-white">
                      {activeCadModel.revisionCode}
                    </span>
                    <span className="text-[#64748B] font-mono truncate">
                      {activeCadModel.analysisRunId ? `Run: ${activeCadModel.analysisRunId} · ` : ''}V={activeCadModel.volumeMm3.toFixed(1)} mm³ · {activeCadModel.kernelVersion}
                    </span>
                  </div>
                ) : !activeProject ? (
                  <div className="flex items-center gap-2 text-[#64748B] font-mono">
                    <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300 font-semibold">
                      NO PROJECT SELECTED
                    </span>
                    <span>Create a project to begin engineering work.</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-[#64748B] font-mono">
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 font-semibold">
                      NO CAD REVISION
                    </span>
                    <span>No persisted OpenCASCADE CAD model generated for this project yet</span>
                  </div>
                )}
                {activeCadModel && (
                  <div className="flex items-center gap-2 shrink-0">
                    {cadModels.length > 1 && (
                      <select
                        value={activeCadModel.id}
                        onChange={(e) => {
                          const target = cadModels.find((m) => m.id === e.target.value);
                          if (target) handleLoadRevision(target as CadJobModel);
                        }}
                        className="px-1.5 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#101A2B] font-mono text-[10px]"
                      >
                        {cadModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.revisionCode}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={handleExportStep}
                      disabled={isExportingStep}
                      className="px-2.5 py-1 rounded-[5px] bg-[#0F172A] hover:bg-[#1E293B] dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] text-white font-semibold flex items-center gap-1 shrink-0 disabled:opacity-50"
                    >
                      {isExportingStep ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
                      <span>Export STEP</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExportStl}
                      disabled={isExportingStl || (!activeCadModel.stlDownloadUrl && !activeCadModel.stlFileId)}
                      title={!activeCadModel.stlDownloadUrl && !activeCadModel.stlFileId ? 'Regenerate this CAD model to create a verified STL export' : 'Download verified binary STL (mm)'}
                      className="px-2.5 py-1 rounded-[5px] bg-white hover:bg-[#F1F5F9] dark:bg-[#101A2B] dark:hover:bg-[#1E293B] text-[#0F172A] dark:text-[#F0F4FA] border border-[#CBD5E1] dark:border-[#334155] font-semibold flex items-center gap-1 shrink-0 disabled:opacity-50"
                    >
                      {isExportingStl ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
                      <span>Export STL</span>
                    </button>
                    <button
                      type="button"
                      data-testid="export-dxf"
                      onClick={handleExportDxf}
                      disabled={isExportingDxf}
                      title="Download the 2D shaft drawing as DXF (mm)"
                      className="px-2.5 py-1 rounded-[5px] bg-white hover:bg-[#F1F5F9] dark:bg-[#101A2B] dark:hover:bg-[#1E293B] text-[#0F172A] dark:text-[#F0F4FA] border border-[#CBD5E1] dark:border-[#334155] font-semibold flex items-center gap-1 shrink-0 disabled:opacity-50"
                    >
                      {isExportingDxf ? <Loader2 size={11} className="animate-spin" /> : <Download size={11} />}
                      <span>Export DXF</span>
                    </button>
                  </div>
                )}
              </div>
              <div className="flex-1 min-h-0 relative">
                {activeCadModel?.tessellationPayload ? (
                  <UploadedCadViewport3D
                    payload={activeCadModel.tessellationPayload}
                    filename={`shaft-${activeCadModel.revisionCode}.step`}
                    shaftSections={activeCadModel.geometrySpec.sections}
                    selectedSectionIndex={selectedSectionIndex}
                    onSelectSection={setSelectedSectionIndex}
                  />
                ) : !activeProject ? (
                  <div
                    data-testid="workspace-empty-no-project"
                    className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-[#F8FAFC] dark:bg-[#0D1526]"
                  >
                    <Box size={32} className="text-[#94A3B8] mb-3" />
                    <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F0F4FA]">
                      Create a project to begin engineering work.
                    </div>
                    <p className="text-xs text-[#64748B] mt-1 max-w-md">
                      No project-bound analysis, CAD geometry, or report is loaded without an active persisted project.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActivePage('projects')}
                      className="mt-4 px-4 py-2 rounded-[8px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold"
                    >
                      Create or Open Project
                    </button>
                  </div>
                ) : (
                  <div
                    data-testid="workspace-empty-no-cad"
                    className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-[#F8FAFC] dark:bg-[#0D1526]"
                  >
                    <Box size={32} className="text-[#94A3B8] mb-3" />
                    <div className="text-sm font-semibold text-[#0F172A] dark:text-[#F0F4FA]">
                      No OpenCASCADE CAD revision for {activeProject.name}
                    </div>
                    <p className="text-xs text-[#64748B] mt-1 max-w-md">
                      {latestValidAnalysis
                        ? 'Click "Generate CAD Model (OCP)" in the inspector to generate a validated B-Rep solid and STEP file.'
                        : 'Submit and validate shaft requirements or run an analysis first, then generate a real OpenCASCADE CAD model.'}
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {(canvasMode === '2d' || canvasMode === 'split') && (
            <div
              className={`${
                canvasMode === 'split' ? 'w-full lg:w-1/2 h-1/2 lg:h-full' : 'w-full h-full'
              } min-w-0 min-h-0 flex flex-col bg-[#F8FAFC] dark:bg-[#0D1526] overflow-hidden`}
            >
              <EngineeringDrawingWorkspace
                designParams={designParams}
                material={selectedMaterial}
                analysis={activeAnalysisResult}
                projectName={activeProject?.name || 'Workspace Session'}
                projectVersion={designVersions[0]?.version || 'v1.0'}
                onUpdateParameter={(key, val) => updateDesignParam(key, val)}
                className="w-full h-full"
              />
            </div>
          )}
        </div>
      </section>

      {/* ─── GRID CELL [1,2]: PROPERTIES INSPECTOR PANEL (316px / 332px) ─────────── */}
      <aside
        className={`w-full h-full min-h-0 bg-white dark:bg-[#101A2B] border-l border-[#E2E8F0] dark:border-[#1E2D45] flex-col overflow-hidden ${
          mobileTab === 'inspector' ? 'flex flex-1' : 'hidden xl:flex'
        }`}
      >
        {/* Inspector Tabs: Properties | Materials | Standards */}
        <div className="h-10 border-b border-[#E2E8F0] dark:border-[#1E2D45] px-4 flex items-center gap-5 shrink-0 bg-white dark:bg-[#101A2B]">
          {(['Properties', 'Materials', 'Standards'] as InspectorTab[]).map((tab) => (
            <button
              key={tab}
              onClick={() => setInspectorTab(tab)}
              className={`h-full text-[12px] font-semibold transition-colors relative flex items-center ${
                inspectorTab === tab
                  ? 'text-[#2563EB]'
                  : 'text-[#64748B] hover:text-[#172033] dark:hover:text-white'
              }`}
            >
              {tab}
              {inspectorTab === tab && (
                <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#2563EB] rounded-t-full" />
              )}
            </button>
          ))}
        </div>

        {/* Scrollable Inspector Content */}
        <div className="flex-1 overflow-y-auto min-h-0">
          {/* PROPERTIES TAB */}
          {inspectorTab === 'Properties' && (
            <div className="p-3.5 space-y-4">
              {/* Active Component Banner */}
              <div className="flex items-center gap-2.5 p-2.5 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <div className="w-9 h-9 rounded-[6px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] flex items-center justify-center text-[#2563EB] shrink-0">
                  <Box size={18} strokeWidth={1.6} />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="text-[12px] font-semibold text-[#172033] dark:text-white truncate">
                    {activeProject?.name || 'Shaft Assembly'}
                  </h3>
                  <p className="text-[11px] text-[#64748B] truncate">
                    {selectedComponent ? selectedComponent.name : 'Power Transmission Shaft'}
                  </p>
                </div>
              </div>

              {/* Geometry & Material */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[#172033] dark:text-white uppercase tracking-wider font-mono flex items-center gap-1.5">
                    <Sliders size={12} className="text-[#2563EB]" />
                    Shaft Specifications
                  </span>
                  <span className="text-[10px] font-mono text-[#2563EB] tabular-nums">
                    {minDiameterSol ? `min ⌀${minDiameterSol ? minDiameterSol.requiredDiameterMm.toFixed(1) : '—'}mm` : 'min ⌀ — (inputs incomplete)'}
                  </span>
                </div>

                <SpecField
                  label="Diameter"
                  unit="mm"
                  value={designParams.diameter}
                  onChange={(v) => updateDesignParam('diameter', v)}
                  step={1}
                  min={5}
                  max={500}
                  invalid={designParams.diameter <= 0 || isUndersized}
                />

                {isUndersized && (
                  <div className="flex items-center justify-between text-[11px] font-mono text-[#DC2626] bg-[#FEF2F2] dark:bg-[#450A0A]/30 border border-[#FECACA] dark:border-[#DC2626]/40 rounded-[6px] px-2.5 py-1.5">
                    <span>Below target yield/deflection min</span>
                    <button
                      type="button"
                      onClick={() => { if (minDiameterSol) updateDesignParam('diameter', Math.ceil(minDiameterSol.requiredDiameterMm)); }}
                      className="font-bold underline shrink-0 ml-1"
                    >
                      {minDiameterSol ? `Set ⌀${Math.ceil(minDiameterSol.requiredDiameterMm)}mm` : 'Set ⌀ —'}
                    </button>
                  </div>
                )}

                <SpecField
                  label="Span Length"
                  unit="mm"
                  value={designParams.length}
                  onChange={(v) => updateDesignParam('length', v)}
                  step={5}
                  min={50}
                  max={5000}
                  invalid={designParams.length <= 0}
                />

                {/* Material Select */}
                <div>
                  <label className="text-[11px] text-[#64748B] font-medium block mb-1">Material Alloy</label>
                  <select
                    value={selectedMaterial.id}
                    onChange={(e) => selectMaterial(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] text-[#172033] dark:text-white text-[12px] font-mono focus:outline-none focus:border-[#2563EB]"
                  >
                    {allMaterials.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.yieldStrength} MPa)
                      </option>
                    ))}
                  </select>
                  <div className="mt-1.5 grid grid-cols-3 gap-1 text-[10px] font-mono tabular-nums p-1.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] text-[#64748B]">
                    <div>Sy: <strong className="text-[#172033] dark:text-white">{selectedMaterial.yieldStrength}</strong></div>
                    <div>E: <strong className="text-[#172033] dark:text-white">{selectedMaterial.elasticModulus}GPa</strong></div>
                    <div>ρ: <strong className="text-[#172033] dark:text-white">{selectedMaterial.density}</strong></div>
                  </div>
                </div>

                {/* ISO 286 Shaft/Hub Fit */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] text-[#64748B] font-medium">Hub Fit (ISO 286)</label>
                    {fitCalculation && (
                      <span className="text-[10px] font-mono uppercase text-[#2563EB] font-semibold">
                        {fitCalculation.fitType}
                      </span>
                    )}
                  </div>
                  <select
                    value={selectedFit}
                    onChange={(e) => setSelectedFit(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] text-[#172033] dark:text-white text-[12px] font-mono focus:outline-none focus:border-[#2563EB]"
                  >
                    {FIT_OPTIONS.map((f) => (
                      <option key={f} value={f}>
                        {f} (ISO 286)
                      </option>
                    ))}
                  </select>
                  {fitCalculation && (
                    <div className="mt-1 text-[10px] font-mono text-[#64748B] tabular-nums px-1">
                      {fitCalculation.fitType === 'clearance'
                        ? `Clearance: +${fitCalculation.minClearanceUm} to +${fitCalculation.maxClearanceUm} µm`
                        : fitCalculation.fitType === 'interference'
                        ? `Interference: ${fitCalculation.minInterferenceUm} to ${fitCalculation.maxInterferenceUm} µm`
                        : `Range: ${fitCalculation.minClearanceUm} to +${fitCalculation.maxClearanceUm} µm`}
                    </div>
                  )}
                </div>
              </div>

              {/* Load Conditions */}
              <div className="pt-3 border-t border-[#E2E8F0] dark:border-[#1E2D45] space-y-2.5">
                <span className="text-[11px] font-bold text-[#172033] dark:text-white uppercase tracking-wider font-mono flex items-center gap-1.5">
                  <Activity size={12} className="text-[#2563EB]" />
                  Load Conditions
                </span>

                <SpecField
                  label="Torque"
                  unit="N·m"
                  value={designParams.torque}
                  onChange={(v) => updateDesignParam('torque', Math.max(0, v))}
                  step={10}
                  min={0}
                />
                <SpecField
                  label="Speed"
                  unit="RPM"
                  value={designParams.rpm}
                  onChange={(v) => updateDesignParam('rpm', Math.max(0, v))}
                  step={50}
                  min={0}
                />
                <SpecField
                  label="Radial Force"
                  unit="N"
                  value={designParams.force}
                  onChange={(v) => updateDesignParam('force', Math.max(0, v))}
                  step={100}
                  min={0}
                />
                <SpecField
                  label="Operating Temp"
                  unit="°C"
                  value={designParams.temperature}
                  onChange={(v) => updateDesignParam('temperature', v)}
                  step={5}
                />
              </div>

              {/* Safety & Design Criteria */}
              <div className="pt-3 border-t border-[#E2E8F0] dark:border-[#1E2D45] space-y-2.5">
                <span className="text-[11px] font-bold text-[#172033] dark:text-white uppercase tracking-wider font-mono flex items-center gap-1.5">
                  <ShieldCheck size={12} className="text-[#2563EB]" />
                  Safety & Design
                </span>

                <SpecField
                  label="Target FoS"
                  unit="×"
                  value={designParams.safetyFactor}
                  onChange={(v) => updateDesignParam('safetyFactor', v)}
                  step={0.1}
                  min={1}
                  max={10}
                  invalid={designParams.safetyFactor <= 0}
                />

                <div>
                  <label className="text-[11px] text-[#64748B] font-medium block mb-1">Failure Criterion</label>
                  <select
                    value={criterion}
                    onChange={(e) => updateDesignParam('criterion', e.target.value as 'Von Mises' | 'Tresca')}
                    className="w-full px-2.5 py-1.5 bg-white dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] text-[#172033] dark:text-white text-[12px] font-mono focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value="Von Mises">Von Mises (Distortion Energy)</option>
                    <option value="Tresca">Tresca (Max Shear Stress)</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] text-[#64748B] font-medium block mb-1">Stiffness Limit</label>
                  <select
                    value={designParams.deflectionLimitRatio || 1000}
                    onChange={(e) => updateDesignParam('deflectionLimitRatio', parseFloat(e.target.value))}
                    className="w-full px-2.5 py-1.5 bg-white dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] text-[#172033] dark:text-white text-[12px] font-mono focus:outline-none focus:border-[#2563EB]"
                  >
                    <option value={500}>L / 500 (General Machinery)</option>
                    <option value={1000}>L / 1000 (Standard Industrial)</option>
                    <option value={1500}>L / 1500 (Precision Gear Spindles)</option>
                  </select>
                </div>
              </div>

              {/* Live Results Summary Box */}
              <div className="pt-3 border-t border-[#E2E8F0] dark:border-[#1E2D45]">
                <div className={`p-2.5 rounded-[8px] border ${statusBg} space-y-1.5`}>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-[#172033] dark:text-white flex items-center gap-1.5">
                      <StatusIcon size={13} />
                      Results Summary
                    </span>
                    <span className={`text-[11px] font-bold ${statusColor}`}>{statusText}</span>
                  </div>
                  <div className="space-y-1 text-[11px] font-mono tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Max Stress:</span>
                      <strong className="text-[#172033] dark:text-white">{equivalentStress.toFixed(1)} MPa</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Actual FoS:</span>
                      <strong className={statusColor}>{fos === null ? 'n/a (no load)' : `${fos.toFixed(2)}×`}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Deflection:</span>
                      <strong className="text-[#172033] dark:text-white">
                        {deflectionCalc.result.maxDeflectionMm.toFixed(3)} mm
                      </strong>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* MATERIALS TAB */}
          {inspectorTab === 'Materials' && (
            <div className="p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-[#172033] dark:text-white uppercase tracking-wider font-mono flex items-center gap-1.5">
                  <Layers size={12} className="text-[#2563EB]" />
                  Verified Alloy Library
                </span>
                <button
                  onClick={() => setActivePage('materials')}
                  className="text-[11px] font-semibold text-[#2563EB] hover:underline"
                >
                  Compare All →
                </button>
              </div>

              <div className="space-y-2">
                {allMaterials.map((mat) => {
                  const isActive = mat.id === selectedMaterial.id;
                  return (
                    <button
                      key={mat.id}
                      type="button"
                      onClick={() => selectMaterial(mat.id)}
                      className={`w-full text-left p-2.5 rounded-[8px] border transition-colors ${
                        isActive
                          ? 'bg-[#EFF6FF] dark:bg-[#1B2942] border-[#2563EB] shadow-xs'
                          : 'bg-[#F8FAFC] dark:bg-[#162236] border-[#E2E8F0] dark:border-[#24344F] hover:border-[#94A3B8]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className={`text-[12px] font-semibold truncate ${isActive ? 'text-[#2563EB]' : 'text-[#172033] dark:text-white'}`}>
                          {mat.name}
                        </span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] text-[#64748B] shrink-0">
                          {mat.costCategory}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1 text-[10px] font-mono text-[#64748B] tabular-nums">
                        <span>Sy {mat.yieldStrength} MPa</span>
                        <span>E {mat.elasticModulus} GPa</span>
                        <span>{mat.density} kg/m³</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* STANDARDS TAB */}
          {inspectorTab === 'Standards' && (
            <div className="p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-[#172033] dark:text-white uppercase tracking-wider font-mono flex items-center gap-1.5">
                  <BookOpen size={12} className="text-[#2563EB]" />
                  Verified Kernel Standards
                </span>
                <span className="text-[10px] font-mono text-[#16A34A] font-semibold">
                  {verifiedStandards.length} Active
                </span>
              </div>

              <div className="space-y-2">
                {verifiedStandards.map((std) => (
                  <div
                    key={std.id}
                    className="p-2.5 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-mono font-bold text-[#2563EB]">{std.code}</span>
                      <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0]">
                        {std.organization}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#172033] dark:text-[#E2E8F0] font-medium leading-snug">
                      {std.title}
                    </p>
                  </div>
                ))}
              </div>

              <button
                onClick={() => setActivePage('calculations')}
                className="w-full py-2 px-3 rounded-[6px] bg-white dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] text-[12px] font-semibold text-[#2563EB] hover:bg-[#EFF6FF] transition-colors flex items-center justify-center gap-1.5"
              >
                <span>Open Standards Registry</span>
                <ArrowUpRight size={13} />
              </button>
            </div>
          )}
        </div>

        {/* Fixed Inspector Footer Actions */}
        <div className="p-3 border-t border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] shrink-0 space-y-2">
          <button
            onClick={() => runAnalysis()}
            disabled={isAnalysisRunning}
            className="w-full py-2 px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold text-[12px] flex items-center justify-center gap-2 shadow-xs transition-colors disabled:opacity-60"
          >
            {isAnalysisRunning ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                <span>Running Solver...</span>
              </>
            ) : (
              <>
                <Play size={12} fill="currentColor" />
                <span>Run Analysis</span>
              </>
            )}
          </button>

          <div data-testid="cad-sections-editor" className="space-y-2">
            <div className="flex rounded-[6px] border border-[#E2E8F0] dark:border-[#334155] overflow-hidden text-[10px] font-semibold">
              <button
                type="button"
                data-testid="cad-mode-analysis"
                onClick={() => setCreationMode('analysis')}
                className={`flex-1 px-2 py-1.5 ${creationMode === 'analysis' ? 'bg-[#2563EB] text-white' : 'bg-white dark:bg-[#0D1526] text-[#64748B]'}`}
              >
                From Engineering Analysis
              </button>
              <button
                type="button"
                data-testid="cad-mode-manual"
                onClick={() => setCreationMode('manual')}
                className={`flex-1 px-2 py-1.5 ${creationMode === 'manual' ? 'bg-[#2563EB] text-white' : 'bg-white dark:bg-[#0D1526] text-[#64748B]'}`}
              >
                Manual CAD Design
              </button>
            </div>

            {creationMode === 'manual' ? (
              <div className="px-2 py-1.5 rounded-[5px] bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[10px] text-amber-800 dark:text-amber-300">
                User-provided dimensions — geometry validity does not imply engineering safety.
                Run a shaft design analysis to evaluate strength.
              </div>
            ) : (
              <CadAnalysisSourcesPanel
                sources={analysisSources}
                loading={sourcesLoading}
                error={sourcesError}
                selectedRunId={sourceRunId}
                generating={isGeneratingCad}
                onUseDimensions={handleUseAnalysisDimensions}
                onGenerateFromAnalysis={handleGenerateFromAnalysis}
                onRefresh={() => activeProject?.id && loadAnalysisSources(activeProject.id)}
              />
            )}

            {sourceRunId && (
              <div
                data-testid="cad-source-badge"
                className="px-2 py-1 rounded-[5px] bg-[#EFF6FF] dark:bg-[#1B2942] border border-[#BFDBFE] dark:border-[#334155] text-[10px] font-mono text-[#1D4ED8] dark:text-[#93C5FD]"
              >
                Source calculation: {sourceRunId}
                {(activeCadModel as CadJobModel | null)?.sourceCalculationVersion
                  ? ` · ${(activeCadModel as CadJobModel).sourceCalculationVersion}`
                  : ''}
                {' · '}Engineering: {engineeringStatusLabel}
              </div>
            )}

            <CadPropertiesPanel
              sections={cadSections}
              selectedSectionIndex={selectedSectionIndex}
              onSelectSection={setSelectedSectionIndex}
              onUpdateSection={updateCadSection}
              onAddSection={addCadSection}
              onRemoveSection={removeCadSection}
              onResetSections={resetCadSections}
              sectionsValid={cadSectionsValid}
              totalLengthMm={cadSectionsTotalLength}
              maxDiameterMm={cadSectionsMaxDiameter}
              materialName={selectedMaterial.name}
              materialDetail={`Sy ${selectedMaterial.yieldStrength} MPa`}
              features={cadFeatures}
              featureErrors={cadFeatureErrors}
              onFeaturesChange={setCadFeatures}
            />

            {jobState && (
              <div
                data-testid="cad-job-status"
                className="px-2 py-1.5 rounded-[5px] bg-[#F8FAFC] dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] text-[10px] font-mono text-[#475569] dark:text-[#94A3B8] flex items-center gap-2"
              >
                {(jobState.status === 'QUEUED' || jobState.status === 'RUNNING') && (
                  <Loader2 size={11} className="animate-spin" />
                )}
                <span>
                  Job {jobState.modelId}: {jobState.status}
                  {jobState.error ? ` — ${jobState.error}` : ''}
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleGenerateCadModel}
            disabled={isGeneratingCad || !activeProject || !cadSectionsValid || !cadFeaturesValid}
            className="w-full py-1.5 px-3 rounded-[6px] bg-[#0F766E] hover:bg-[#0D9488] text-white font-semibold text-[11px] flex items-center justify-center gap-1.5 shadow-xs transition-colors disabled:opacity-50"
            title={
              !cadFeaturesValid
                ? 'Fix feature errors before regenerating'
                : 'Generate validated B-Rep solid shaft with STEP & STL exports via OpenCASCADE'
            }
          >
            {isGeneratingCad ? (
              <>
                <Loader2 size={12} className="animate-spin" />
                <span>Generating OpenCASCADE B-Rep...</span>
              </>
            ) : (
              <>
                <Box size={12} />
                <span>{activeCadModel ? 'Regenerate CAD Model (OCP)' : 'Generate CAD Model (OCP)'}</span>
              </>
            )}
          </button>

          {cadError && (
            <div className="px-2 py-1.5 rounded-[5px] bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-[10px] text-red-700 dark:text-red-300 font-mono">
              {cadError}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setIsOptimizationModalOpen(true)}
              className="py-1.5 px-2.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] text-[11px] font-semibold text-[#334155] dark:text-[#CBD5E1] hover:bg-[#EFF6FF] hover:text-[#2563EB] hover:border-[#BFDBFE] transition-colors flex items-center justify-center gap-1"
            >
              <Sparkles size={12} className="text-[#2563EB]" />
              <span>AI Optimize</span>
            </button>
            <button
              onClick={handleSaveSnapshot}
              disabled={!activeProject || snapshotSaving}
              className="py-1.5 px-2.5 rounded-[6px] bg-[#F8FAFC] dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] text-[11px] font-semibold text-[#334155] dark:text-[#CBD5E1] hover:bg-[#EFF6FF] hover:text-[#2563EB] hover:border-[#BFDBFE] transition-colors flex items-center justify-center gap-1 disabled:opacity-50"
              title="Save Version Checkpoint"
            >
              {snapshotSaving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              <span>Checkpoint</span>
            </button>
          </div>
        </div>
      </aside>

      {/* ─── GRID CELL [2, 1..2]: BOTTOM ANALYSIS WORKSPACE DOCK ───────────────── */}
      <section
        className={`xl:col-span-2 shrink-0 border-t border-[#E2E8F0] dark:border-[#1E2D45] bg-white dark:bg-[#101A2B] ${
          mobileTab === 'dock' ? 'flex flex-col flex-1 overflow-y-auto' : 'hidden xl:block'
        }`}
      >
        {/* Dock Tab Header */}
        <div className="h-9 px-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-between gap-2 bg-[#F8FAFC] dark:bg-[#0D1526]">
          <div className="flex items-center gap-1 overflow-x-auto">
            {(
              [
                'Analysis Results',
                'Stress Analysis',
                'Safety Check',
                'Manufacturing',
                'Simulation View',
                'Components & History',
                'Report',
              ] as DockTab[]
            ).map((tab) => (
              <button
                key={tab}
                onClick={() => setDockTab(tab)}
                className={`px-2.5 py-1 rounded-[5px] text-[11px] font-semibold transition-colors flex items-center gap-1 whitespace-nowrap ${
                  dockTab === tab
                    ? 'bg-white dark:bg-[#101A2B] text-[#2563EB] shadow-xs border border-[#E2E8F0] dark:border-[#334155]'
                    : 'text-[#64748B] hover:text-[#172033] dark:hover:text-white'
                }`}
              >
                {tab === 'Analysis Results' && <Activity size={11} className="text-[#2563EB]" />}
                {tab === 'Safety Check' && <ShieldCheck size={11} className="text-[#16A34A]" />}
                {tab === 'Manufacturing' && <Wrench size={11} className="text-[#7C3AED]" />}
                {tab === 'Simulation View' && <Box size={11} />}
                {tab === 'Report' && <FileText size={11} />}
                <span>{tab}</span>
              </button>
            ))}
          </div>

          <div className="hidden md:flex items-center gap-2 text-[11px] font-mono text-[#64748B] shrink-0">
            <span>DIN 743 / ISO 281</span>
            <span className="text-[#CBD5E1] dark:text-[#334155]">|</span>
            <span className="px-1.5 py-0.5 rounded-[4px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] font-semibold">
              {criterion.toUpperCase()}
            </span>
          </div>
        </div>

        {/* Dock Body */}
        <div className="p-3">
          {/* TAB: ANALYSIS RESULTS (4 KPI Cards + Project Actions) */}
          {dockTab === 'Analysis Results' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {/* KPI 1: Factor of Safety Donut Gauge */}
              <div className="p-3 rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] flex items-center gap-3">
                <div className="relative w-14 h-14 shrink-0">
                  <svg width="56" height="56" viewBox="0 0 56 56" className="-rotate-90">
                    <circle
                      cx="28"
                      cy="28"
                      r="22"
                      fill="none"
                      stroke="#E2E8F0"
                      strokeWidth="5"
                      className="dark:stroke-[#24344F]"
                    />
                    <circle
                      cx="28"
                      cy="28"
                      r="22"
                      fill="none"
                      stroke={statusRingStroke}
                      strokeWidth="5"
                      strokeDasharray={2 * Math.PI * 22}
                      strokeDashoffset={
                        2 * Math.PI * 22 * (1 - Math.min((fos ?? 0) / Math.max(designParams.safetyFactor * 2, 1), 1))
                      }
                      strokeLinecap="round"
                    />
                  </svg>
                  <div className="absolute inset-0 flex items-center justify-center px-1">
                    <span
                      className={`font-bold font-mono tabular-nums ${statusColor} ${
                        (fos ?? 0) >= 100 ? 'text-[10px]' : (fos ?? 0) >= 10 ? 'text-[12px]' : 'text-[13px]'
                      }`}
                      title={hasInvalidInputs ? 'Invalid inputs' : fos === null ? 'Factor of Safety: undefined (no load)' : `Factor of Safety: ${fos.toFixed(2)}×`}
                    >
                      {hasInvalidInputs || fos === null ? '—' : fos >= 100 ? fos.toFixed(0) : fos.toFixed(2)}
                    </span>
                  </div>
                </div>
                <div className="min-w-0">
                  <span className="text-[11px] font-semibold text-[#64748B] block">Factor of Safety</span>
                  <span className={`text-[12px] font-bold ${statusColor}`}>{statusText}</span>
                  <span className="text-[10px] text-[#64748B] block font-mono tabular-nums truncate">
                    Target ≥ {designParams.safetyFactor.toFixed(1)}×
                  </span>
                </div>
              </div>

              {/* KPI 2: Max Equivalent Stress */}
              <div className="p-3 rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#64748B]">Max Stress ({criterion})</span>
                  <Activity size={13} className="text-[#2563EB]" />
                </div>
                <div className="my-0.5 tabular-nums">
                  <span className="text-[20px] font-bold font-mono text-[#172033] dark:text-white">
                    {hasInvalidInputs ? '—' : equivalentStress.toFixed(1)}
                  </span>
                  <span className="text-[11px] text-[#64748B] ml-1 font-mono">MPa</span>
                </div>
                <div className="space-y-1">
                  <div className="w-full h-1.5 rounded-full bg-[#E2E8F0] dark:bg-[#24344F] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${stressUtilizationPct > 100 ? 'bg-[#DC2626]' : stressUtilizationPct > 85 ? 'bg-[#D97706]' : 'bg-[#2563EB]'}`}
                      style={{ width: `${stressUtilizationPct}%` }}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-[#64748B] tabular-nums block truncate">
                    Allowable: {allowableStressMPa.toFixed(1)} MPa · Sy: {selectedMaterial.yieldStrength}
                  </span>
                </div>
              </div>

              {/* KPI 3: Max Deflection */}
              <div className="p-3 rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#64748B]">Max Deflection</span>
                  <ArrowDownRight size={13} className="text-[#7C3AED]" />
                </div>
                <div className="my-0.5 tabular-nums">
                  <span className="text-[20px] font-bold font-mono text-[#172033] dark:text-white">
                    {hasInvalidInputs ? '—' : deflectionCalc.result.maxDeflectionMm.toFixed(3)}
                  </span>
                  <span className="text-[11px] text-[#64748B] ml-1 font-mono">mm</span>
                </div>
                <div className="space-y-1">
                  <div className="w-full h-1.5 rounded-full bg-[#E2E8F0] dark:bg-[#24344F] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${deflectionUtilizationPct >= 100 ? 'bg-[#DC2626]' : deflectionUtilizationPct > 80 ? 'bg-[#D97706]' : 'bg-[#16A34A]'}`}
                      style={{ width: `${deflectionUtilizationPct}%` }}
                    />
                  </div>
                  <span className="text-[10px] font-mono text-[#64748B] tabular-nums block truncate">
                    Limit: {allowableDeflectionMm.toFixed(2)} mm (L/{designParams.deflectionLimitRatio || 1000})
                  </span>
                </div>
              </div>

              {/* KPI 4: Verification Status & Quick Actions */}
              <div className={`p-3 rounded-[8px] border ${statusBg} flex flex-col justify-between`}>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#64748B]">Result Status</span>
                  <StatusIcon size={14} />
                </div>
                <div className="flex items-baseline justify-between gap-2 my-0.5">
                  <span className={`text-[18px] font-bold ${statusColor}`}>{statusText}</span>
                  <span className="text-[10px] font-mono text-[#64748B] tabular-nums">{powerKW.toFixed(1)} kW</span>
                </div>
                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    onClick={() => runAnalysis({ navigateToAnalysis: true })}
                    className="flex-1 py-1 px-2 rounded-[5px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[10px] font-semibold flex items-center justify-center gap-1 transition-colors"
                    title="Open Stress & S-N Charts"
                  >
                    <ArrowUpRight size={11} />
                    <span>Charts</span>
                  </button>
                  <button
                    onClick={() => setActivePage('reports')}
                    className="py-1 px-2 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] text-[#172033] dark:text-white text-[10px] font-semibold flex items-center gap-1 hover:border-[#2563EB] transition-colors"
                    title="View Engineering Report"
                  >
                    <FileText size={11} />
                    <span>Report</span>
                  </button>
                  <button
                    onClick={() => setIsVersionHistoryOpen(true)}
                    className="py-1 px-2 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] text-[#172033] dark:text-white text-[10px] font-semibold flex items-center gap-1 hover:border-[#2563EB] transition-colors"
                    title="View Revision History"
                  >
                    <History size={11} />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB: STRESS ANALYSIS */}
          {dockTab === 'Stress Analysis' && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-[12px] font-mono tabular-nums">
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[#64748B] block text-[10px] mb-1">TORSIONAL SHEAR (τ)</span>
                <span className="text-[17px] font-bold text-[#172033] dark:text-white">
                  {torsionCalc.result.shearStressMPa.toFixed(1)}
                </span>
                <span className="text-[10px] text-[#64748B] ml-1">MPa</span>
              </div>
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[#64748B] block text-[10px] mb-1">BENDING STRESS (σb)</span>
                <span className="text-[17px] font-bold text-[#172033] dark:text-white">
                  {bendingCalc.result.bendingStressMPa.toFixed(1)}
                </span>
                <span className="text-[10px] text-[#64748B] ml-1">MPa</span>
              </div>
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[#64748B] block text-[10px] mb-1">{criterion.toUpperCase()} EQUIV.</span>
                <span className="text-[17px] font-bold text-[#2563EB]">{equivalentStress.toFixed(1)}</span>
                <span className="text-[10px] text-[#64748B] ml-1">MPa</span>
              </div>
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[#64748B] block text-[10px] mb-1">POWER TRANSMITTED</span>
                <span className="text-[17px] font-bold text-[#172033] dark:text-white">{powerKW.toFixed(1)}</span>
                <span className="text-[10px] text-[#64748B] ml-1">kW</span>
              </div>
            </div>
          )}

          {/* TAB: SAFETY CHECK */}
          {dockTab === 'Safety Check' && (
            <div className="h-[144px] overflow-y-auto pr-1">
              <DesignVerificationPanel
                designParams={designParams}
                material={selectedMaterial}
                analysis={activeAnalysisResult}
                onRevalidate={() => runAnalysis()}
              />
            </div>
          )}

          {/* TAB: MANUFACTURING */}
          {dockTab === 'Manufacturing' && (
            <div className="h-[144px] overflow-y-auto pr-1">
              <ManufacturingInfoPanel designParams={designParams} material={selectedMaterial} />
            </div>
          )}

          {/* TAB: SIMULATION VIEW METRICS */}
          {dockTab === 'Simulation View' && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-[12px] font-mono tabular-nums">
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[#64748B] block text-[10px] mb-1">ROTATING MASS</span>
                <span className="text-[17px] font-bold text-[#172033] dark:text-white">{weight.toFixed(2)}</span>
                <span className="text-[10px] text-[#64748B] ml-1">kg</span>
              </div>
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[#64748B] block text-[10px] mb-1">POLAR MODULUS Zp</span>
                <span className="text-[17px] font-bold text-[#172033] dark:text-white">
                  {(torsionCalc.result.polarSectionModulusMm3 || 0).toFixed(0)}
                </span>
                <span className="text-[10px] text-[#64748B] ml-1">mm³</span>
              </div>
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[#64748B] block text-[10px] mb-1">MIN REQ. DIAMETER</span>
                <span className="text-[17px] font-bold text-[#172033] dark:text-white">
                  {minDiameterSol ? minDiameterSol.requiredDiameterMm.toFixed(1) : '—'}
                </span>
                <span className="text-[10px] text-[#64748B] ml-1">mm</span>
              </div>
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <span className="text-[#64748B] block text-[10px] mb-1">ACTIVE FIT BOUNDS</span>
                <span className="text-[14px] font-bold text-[#2563EB] truncate block">
                  {fitCalculation ? `${fitCalculation.holeClass}/${fitCalculation.shaftClass}` : selectedFit}
                </span>
                <span className="text-[10px] text-[#64748B] block truncate">
                  {fitCalculation ? fitCalculation.fitType : 'ISO 286'}
                </span>
              </div>
            </div>
          )}

          {/* TAB: COMPONENTS & HISTORY */}
          {dockTab === 'Components & History' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-[11px]">
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-bold text-[#172033] dark:text-white flex items-center gap-1.5">
                    <Layers size={13} className="text-[#2563EB]" />
                    <span>Project Components ({projectComponents.length})</span>
                  </div>
                  {activeProject && (
                    <span className="font-mono text-[10px] text-[#64708A]">
                      {activeProject.projectCode} · Rev {activeProject.currentVersion || 'v1.0'}
                    </span>
                  )}
                </div>

                {authUser?.role !== 'viewer' && activeProject && (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newCompName}
                      onChange={(e) => setNewCompName(e.target.value)}
                      placeholder="New component name (e.g. Input Pinion)"
                      className="flex-1 px-2 py-1 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] text-[11px]"
                    />
                    <select
                      value={newCompType}
                      onChange={(e) => setNewCompType(e.target.value)}
                      className="px-2 py-1 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] text-[11px] font-mono"
                    >
                      <option value="shaft">shaft</option>
                      <option value="gear">gear</option>
                      <option value="bearing">bearing</option>
                      <option value="housing">housing</option>
                      <option value="bracket">bracket</option>
                      <option value="custom">custom</option>
                    </select>
                    <button
                      type="button"
                      disabled={compBusy || !newCompName.trim()}
                      onClick={async () => {
                        setCompBusy(true);
                        try {
                          await addProjectComponentRecord({
                            componentName: newCompName.trim(),
                            componentType: newCompType,
                            materialId: selectedMaterial.id,
                            dimensions: { diameterMm: designParams.diameter, lengthMm: designParams.length },
                          });
                          setNewCompName('');
                        } finally {
                          setCompBusy(false);
                        }
                      }}
                      className="px-2.5 py-1 rounded-[5px] bg-[#2563EB] text-white font-semibold disabled:opacity-50"
                    >
                      Add
                    </button>
                  </div>
                )}

                <div className="max-h-24 overflow-y-auto space-y-1">
                  {projectComponents.map((comp) => (
                    <div
                      key={comp.id}
                      onClick={() => setActiveProjectComponent(comp)}
                      className={`px-2 py-1 rounded-[5px] border flex items-center justify-between gap-2 cursor-pointer ${
                        activeProjectComponent?.id === comp.id
                          ? 'bg-[#EFF6FF] dark:bg-[#1B2942] border-[#2563EB]/40 text-[#2563EB]'
                          : 'bg-white dark:bg-[#101A2B] border-[#E2E8F0] dark:border-[#24344F] text-[#172033] dark:text-white'
                      }`}
                    >
                      <span className="font-medium truncate">
                        {comp.componentName} <span className="font-mono text-[10px] text-[#64748B]">({comp.componentType})</span>
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px]">
                        <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#162236]">{comp.activeRevision}</span>
                        {authUser?.role !== 'viewer' && (
                          <button
                            type="button"
                            disabled={compBusy}
                            onClick={async (e) => {
                              e.stopPropagation();
                              setCompBusy(true);
                              try {
                                await createComponentRevisionRecord(comp.id, { notes: 'Revision incremented from workspace' });
                              } finally {
                                setCompBusy(false);
                              }
                            }}
                            className="px-1.5 py-0.5 rounded bg-[#2563EB]/10 text-[#2563EB] hover:bg-[#2563EB]/20"
                            title="Create next immutable component revision"
                          >
                            +Rev
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {projectComponents.length === 0 && (
                    <div className="text-[#64748B] font-mono text-[10px]">No components created yet.</div>
                  )}
                </div>
              </div>

              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-bold text-[#172033] dark:text-white flex items-center gap-1.5">
                    <History size={13} className="text-[#16A34A]" />
                    <span>Persisted Analysis History ({persistedAnalyses.length})</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setActivePage('files')}
                      className="text-[10px] font-mono text-[#2563EB] hover:underline"
                    >
                      Files ({activeProject?.fileCount ?? 0})
                    </button>
                    <button
                      type="button"
                      onClick={() => setActivePage('reports')}
                      className="text-[10px] font-mono text-[#2563EB] hover:underline"
                    >
                      Reports ({activeProject?.reportCount ?? 0})
                    </button>
                  </div>
                </div>
                <div className="max-h-28 overflow-y-auto space-y-1 font-mono text-[10px]">
                  {persistedAnalyses.map((run) => (
                    <div
                      key={run.id}
                      className="px-2 py-1.5 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#24344F] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[#172033] dark:text-white">
                          {run.overallSummary || run.analysisType}
                        </div>
                        <div className="text-[#64748B]">
                          {run.id} · {run.componentRevision || run.projectVersionId || 'v1.0'} · {new Date(run.startedAt).toLocaleString()}
                        </div>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 rounded uppercase font-bold shrink-0 ${
                          run.isOutdated
                            ? 'bg-[#FFFBEB] text-[#D97706]'
                            : run.status === 'pass'
                            ? 'bg-[#F0FDF4] text-[#16A34A]'
                            : 'bg-[#FEF2F2] text-[#DC2626]'
                        }`}
                      >
                        {run.isOutdated ? 'OUTDATED' : run.status}
                      </span>
                    </div>
                  ))}
                  {persistedAnalyses.length === 0 && (
                    <div className="text-[#64748B]">Click &ldquo;Run Analysis&rdquo; to persist an immutable calculation snapshot to SQLite.</div>
                  )}
                </div>
              </div>

              {activeCadModel && (
                <div className="lg:col-span-2 p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-[#172033] dark:text-white flex items-center gap-1.5">
                      <Layers size={13} className="text-[#0F766E]" />
                      <span>
                        CAD Feature Tree ({activeCadModel.revisionCode} · {activeCadModel.geometrySpec.sections.length} sections, {(activeCadModel.geometrySpec.features || []).length} features)
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-[#64748B]">
                      Schema v{activeCadModel.geometrySpec.schemaVersion || 1} · {activeCadModel.validationStatus}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 font-mono text-[10px]">
                    <div className="max-h-28 overflow-y-auto space-y-1">
                      {activeCadModel.geometrySpec.sections.map((sec, idx) => {
                        const sid = sec.sectionId || `sec-${idx + 1}`;
                        return (
                          <button
                            key={sid}
                            type="button"
                            onClick={() => setSelectedFeatureId(sid)}
                            className={`w-full text-left px-2 py-1 rounded-[5px] border flex items-center justify-between ${
                              selectedFeatureId === sid
                                ? 'bg-[#EFF6FF] dark:bg-[#172645] border-[#2563EB]'
                                : 'bg-white dark:bg-[#101A2B] border-[#E2E8F0] dark:border-[#24344F]'
                            }`}
                          >
                            <span className="font-semibold text-[#0F172A] dark:text-white">
                              Section {sid} ({sec.role || 'cylinder'})
                            </span>
                            <span className="text-[#64748B]">
                              ⌀{sec.diameterMm} × {sec.lengthMm} mm {sec.tolerance ? `(${sec.tolerance.designation})` : ''}
                            </span>
                          </button>
                        );
                      })}
                      {(activeCadModel.geometrySpec.features || []).map((feat: any) => (
                        <button
                          key={feat.featureId}
                          type="button"
                          onClick={() => setSelectedFeatureId(feat.featureId)}
                          className={`w-full text-left px-2 py-1 rounded-[5px] border flex items-center justify-between ${
                            selectedFeatureId === feat.featureId
                              ? 'bg-[#EFF6FF] dark:bg-[#172645] border-[#2563EB]'
                              : 'bg-white dark:bg-[#101A2B] border-[#E2E8F0] dark:border-[#24344F]'
                          }`}
                        >
                          <span className="font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                            {feat.type}: {feat.featureId}
                          </span>
                          <span className="text-[#64748B]">{feat.provenance}</span>
                        </button>
                      ))}
                    </div>
                    <div className="p-2 rounded-[5px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#24344F] text-[10px] space-y-1">
                      {(() => {
                        const selSec = activeCadModel.geometrySpec.sections.find(
                          (s, i) => (s.sectionId || `sec-${i + 1}`) === selectedFeatureId
                        );
                        const selFeat = (activeCadModel.geometrySpec.features || []).find(
                          (f: any) => f.featureId === selectedFeatureId
                        );
                        const featResult = (activeCadModel.validationReport?.featureResults || []).find(
                          (r: any) => r.featureId === selectedFeatureId
                        );
                        if (selSec) {
                          return (
                            <>
                              <div className="font-bold text-[#0F172A] dark:text-white">
                                Section {selSec.sectionId || 'section'} — {selSec.provenance}
                              </div>
                              <div>Diameter: ⌀{selSec.diameterMm} mm · Length: {selSec.lengthMm} mm</div>
                              {selSec.tolerance && (
                                <div>
                                  ISO 286 {selSec.tolerance.designation}: [{selSec.tolerance.minDiameterMm.toFixed(4)}, {selSec.tolerance.maxDiameterMm.toFixed(4)}] mm
                                </div>
                              )}
                              {selSec.bearingRef && (
                                <div>Bearing: {selSec.bearingRef.designation} ({selSec.bearingRef.standard})</div>
                              )}
                            </>
                          );
                        }
                        if (selFeat) {
                          return (
                            <>
                              <div className="font-bold text-[#0F172A] dark:text-white">
                                {selFeat.featureId} ({selFeat.type}) — {selFeat.provenance}
                              </div>
                              <div>
                                Geometry Op: {featResult ? `${featResult.operation} (${featResult.success ? 'VALID' : 'FAILED'})` : 'Verified'}
                              </div>
                              {selFeat.sourceReference && <div>Source: {selFeat.sourceReference}</div>}
                              {selFeat.type === 'keyway' && (
                                <div className="text-amber-700 dark:text-amber-300">
                                  Note: Keyway cut is geometrically valid; shaft notch fatigue requires dedicated verification.
                                </div>
                              )}
                            </>
                          );
                        }
                        return <div className="text-[#64748B]">Select a shaft section or feature to inspect provenance, ISO 286 limits, and OCP validation status.</div>;
                      })()}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB: REPORT */}
          {dockTab === 'Report' && (
            <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-[8px] border ${statusBg}`}>
              <div className="flex items-center gap-3">
                <StatusIcon size={20} />
                <div>
                  <h4 className="text-[13px] font-bold text-[#172033] dark:text-white">
                    Engineering Verification Summary — {statusText}
                  </h4>
                  <p className="text-[11px] text-[#64748B]">
                    {activeProject?.name || 'Active Design'}: FoS {fos === null ? 'n/a (no load)' : `${fos.toFixed(2)}×`} · σeq {equivalentStress.toFixed(1)} MPa · δ {deflectionCalc.result.maxDeflectionMm.toFixed(3)} mm
                  </p>
                </div>
              </div>
              <button
                onClick={() => setActivePage('reports')}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12px] font-semibold transition-colors shrink-0"
              >
                <FileText size={13} />
                <span>Open Report & PDF Export</span>
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
