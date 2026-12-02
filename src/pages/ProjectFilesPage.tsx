import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Box,
  CheckCircle2,
  Cpu,
  Download,
  FileCode,
  FileText,
  FolderOpen,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  deleteProjectFileApi,
  downloadProjectFileApi,
  exportCamInspectionApi,
  exportDfmInspectionApi,
  compareDfmInspectionsApi,
  fetchCamInspectionsApi,
  fetchDfmInspectionsApi,
  fetchFileDetailsApi,
  fetchFileKinematicsApi,
  fetchFileStatusApi,
  fetchFileViewerPayloadApi,
  fetchGeometryAnalysesApi,
  fetchParsedGcodeApi,
  fetchProjectFilesApi,
  retryFileProcessingApi,
  runCamInspectionApi,
  runDfmInspectionApi,
  saveFileKinematicsApi,
  startGeometryAnalysisApi,
  uploadProjectFileApi,
  type CamInspectionDTO,
  type DfmInspectionDTO,
  type FileProcessingDetailsDTO,
  type GeometryAnalysisDTO,
  type ProjectCadFileDTO,
  type ViewerMeshPayload,
  type ViewerPayload,
} from '../services/cadFilesApi';
import {
  fetchMachinesApi,
  fetchMaterialsApi,
  type CncMachineDTO,
} from '../services/resourceApi';
import type { Material } from '../types';
import { UploadedCadViewport3D } from '../components/cad/UploadedCadViewport3D';
import { DxfDrawingViewer2D } from '../components/drawing/DxfDrawingViewer2D';
import { AssemblyJointEditor } from '../components/cad/AssemblyJointEditor';
import {
  createDefaultDemoKinematicsConfig,
  type AssemblyKinematicsConfig,
  type JointRuntimeState,
} from '../utils/assemblyKinematicsEngine';
import {
  DEFAULT_DEMO_TRANSMISSION_PAYLOAD,
  DEMO_COMPONENT_KINEMATICS,
  DEMO_MODEL_BADGE_TEXT,
  DEMO_MODEL_FILENAME,
  resolveStudioViewportSource,
} from '../utils/defaultDemoAssembly';

const CATEGORY_FILTERS = [
  { id: 'All', label: 'All Files' },
  { id: 'cad_part', label: 'CAD Parts' },
  { id: 'cad_assembly', label: 'Assemblies' },
  { id: 'drawing', label: 'Drawings (DXF)' },
  { id: 'mesh', label: '3D Meshes (STL/OBJ)' },
  { id: 'cam_gcode', label: 'CAM / G-Code' },
  { id: 'native_cad', label: 'Native CAD' },
];

export default function ProjectFilesPage() {
  const { activeProject, authUser, setActivePage } = useApp();
  const canWrite = Boolean(authUser && ['owner', 'administrator', 'engineer'].includes(authUser.role));

  const [files, setFiles] = useState<ProjectCadFileDTO[]>([]);
  const [catFilter, setCatFilter] = useState('All');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
  const [isDragOver, setIsDragOver] = useState(false);

  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [selectedDetails, setSelectedDetails] = useState<FileProcessingDetailsDTO | null>(null);
  const [viewerPayload, setViewerPayload] = useState<ViewerPayload | null>(null);
  const [selectedComponent, setSelectedComponent] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Prompt 5: Geometry Intelligence & DFM Inspection state
  const [materialsList, setMaterialsList] = useState<Material[]>([]);
  const [machinesList, setMachinesList] = useState<CncMachineDTO[]>([]);
  const [selectedMaterialId, setSelectedMaterialId] = useState<string>('');
  const [selectedMachineId, setSelectedMachineId] = useState<string>('');
  const [targetProcess, setTargetProcess] = useState<'auto' | '2_axis_turning' | '3_axis_milling' | 'turning_and_milling'>('auto');
  const [geometryAnalysis, setGeometryAnalysis] = useState<GeometryAnalysisDTO | null>(null);
  const [dfmInspections, setDfmInspections] = useState<DfmInspectionDTO[]>([]);
  const [activeDfm, setActiveDfm] = useState<DfmInspectionDTO | null>(null);
  const [isAnalyzingGeom, setIsAnalyzingGeom] = useState(false);
  const [isRunningDfm, setIsRunningDfm] = useState(false);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [highlightedFaceIndices, setHighlightedFaceIndices] = useState<number[]>([]);
  const [highlightColor, setHighlightColor] = useState<string>('#F59E0B');
  const [severityFilter, setSeverityFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [compareResult, setCompareResult] = useState<{
    baseInspection: { id: string; overallOutcome: string };
    compareInspection: { id: string; overallOutcome: string };
    deltas: { failCountDelta: number; warningCountDelta: number; passCountDelta: number; featureCountDelta: number };
  } | null>(null);

  // Prompt 6: CAM Toolpath & CNC G-code Inspection state
  const [camInspections, setCamInspections] = useState<CamInspectionDTO[]>([]);
  const [activeCam, setActiveCam] = useState<CamInspectionDTO | null>(null);
  const [parsedGcode, setParsedGcode] = useState<any>(null);
  const [isRunningCam, setIsRunningCam] = useState(false);
  const [camToolDiaMm, setCamToolDiaMm] = useState<string>('10');
  const [camFlutes, setCamFlutes] = useState<string>('4');
  const [camAxialDepthMm, setCamAxialDepthMm] = useState<string>('2');
  const [camCadFileId, setCamCadFileId] = useState<string>('');
  const [overlayMeshPayload, setOverlayMeshPayload] = useState<ViewerMeshPayload | null>(null);
  const [selectedMovementIndex, setSelectedMovementIndex] = useState<number | null>(null);

  // Prompt 22: Assembly Kinematics & Joint Editor state
  const [demoKinematicsConfig, setDemoKinematicsConfig] = useState<AssemblyKinematicsConfig>(() =>
    createDefaultDemoKinematicsConfig()
  );
  const [projectKinematicsConfig, setProjectKinematicsConfig] = useState<AssemblyKinematicsConfig | null>(null);
  const [kinematicsRuntimeStates, setKinematicsRuntimeStates] = useState<Record<string, JointRuntimeState>>({});
  const [isSavingKinematics, setIsSavingKinematics] = useState(false);
  const [kinematicsSaveMsg, setKinematicsSaveMsg] = useState<string | null>(null);
  const [camSevFilter, setCamSevFilter] = useState<string>('ALL');

  useEffect(() => {
    Promise.all([
      fetchMaterialsApi().catch(() => [] as Material[]),
      fetchMachinesApi().catch(() => [] as CncMachineDTO[]),
    ]).then(([mats, machs]) => {
      setMaterialsList(mats);
      setMachinesList(machs);
    });
  }, []);

  const loadFiles = useCallback(async () => {
    if (!activeProject) {
      setFiles([]);
      return;
    }
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const list = await fetchProjectFilesApi(activeProject.id, { formatCategory: catFilter });
      setFiles(list);
      if (list.length > 0 && (!selectedFileId || !list.some((f) => f.id === selectedFileId))) {
        setSelectedFileId(list[0].id);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load project files');
    } finally {
      setIsLoading(false);
    }
  }, [activeProject, catFilter, selectedFileId]);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  const loadSelectedDetails = useCallback(async (fileId: string) => {
    setErrorMsg(null);
    setViewerPayload(null);
    setSelectedComponent(null);
    setHighlightedFaceIndices([]);
    setSelectedFeatureId(null);
    setSelectedFindingId(null);
    setCompareResult(null);
    setActiveCam(null);
    setCamInspections([]);
    setParsedGcode(null);
    setSelectedMovementIndex(null);
    setOverlayMeshPayload(null);
    setProjectKinematicsConfig(null);
    setKinematicsRuntimeStates({});
    setKinematicsSaveMsg(null);
    try {
      const [details, geomData, dfmData, camData, kinData] = await Promise.all([
        fetchFileDetailsApi(fileId),
        fetchGeometryAnalysesApi(fileId).catch(() => ({ latestAnalysis: null, analyses: [] })),
        fetchDfmInspectionsApi(fileId).catch(() => ({ latestInspection: null, inspections: [] })),
        fetchCamInspectionsApi(fileId).catch(() => ({ latestInspection: null, inspections: [] })),
        fetchFileKinematicsApi(fileId).catch(() => ({ fileId, configs: [] })),
      ]);
      if (kinData.configs && kinData.configs.length > 0) {
        setProjectKinematicsConfig(kinData.configs[0] as AssemblyKinematicsConfig);
      } else {
        setProjectKinematicsConfig({
          id: '',
          name: `${details.file.originalFilename} Kinematics`,
          cadFileId: fileId,
          revisionNumber: 1,
          status: 'VALID',
          joints: [],
          drivers: [],
        });
      }
      setSelectedDetails(details);
      setGeometryAnalysis(geomData.latestAnalysis);
      setDfmInspections(dfmData.inspections || []);
      setActiveDfm(dfmData.latestInspection || null);
      setCamInspections(camData.inspections || []);
      setActiveCam(camData.latestInspection || null);
      if (details.file.formatCode === 'GCODE') {
        fetchParsedGcodeApi(fileId).then(setParsedGcode).catch(() => {});
      }
      if (details.result?.hasViewerGeometry) {
        const vp = await fetchFileViewerPayloadApi(fileId);
        setViewerPayload(vp.payload);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load file inspection details');
    }
  }, []);

  useEffect(() => {
    if (!camCadFileId) {
      setOverlayMeshPayload(null);
      return;
    }
    fetchFileViewerPayloadApi(camCadFileId)
      .then((res) => {
        if (res.payload.kind === 'mesh') setOverlayMeshPayload(res.payload);
        else setOverlayMeshPayload(null);
      })
      .catch(() => setOverlayMeshPayload(null));
  }, [camCadFileId]);

  const handleRunCamInspection = async () => {
    if (!selectedFileId || !canWrite) return;
    setErrorMsg(null);
    setIsRunningCam(true);
    try {
      const inspection = await runCamInspectionApi(selectedFileId, {
        machineId: selectedMachineId || null,
        materialId: selectedMaterialId || null,
        cadFileId: camCadFileId || null,
        toolDiameterMm: camToolDiaMm ? Number(camToolDiaMm) : null,
        fluteCount: camFlutes ? Number(camFlutes) : null,
        axialDepthMm: camAxialDepthMm ? Number(camAxialDepthMm) : null,
      });
      setActiveCam(inspection);
      const listRes = await fetchCamInspectionsApi(selectedFileId);
      setCamInspections(listRes.inspections || []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'CAM toolpath inspection failed');
    } finally {
      setIsRunningCam(false);
    }
  };

  const handleRunGeometryAnalysis = async () => {
    if (!selectedFileId || !canWrite) return;
    setErrorMsg(null);
    setIsAnalyzingGeom(true);
    try {
      const analysis = await startGeometryAnalysisApi(selectedFileId, { wait: true });
      setGeometryAnalysis(analysis);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Geometry analysis failed');
    } finally {
      setIsAnalyzingGeom(false);
    }
  };

  const handleRunDfmInspection = async () => {
    if (!selectedFileId || !canWrite) return;
    setErrorMsg(null);
    setIsRunningDfm(true);
    try {
      const inspection = await runDfmInspectionApi(selectedFileId, {
        analysisId: geometryAnalysis?.id,
        materialId: selectedMaterialId || null,
        machineId: selectedMachineId || null,
        targetProcess,
      });
      setActiveDfm(inspection);
      const listRes = await fetchDfmInspectionsApi(selectedFileId);
      setDfmInspections(listRes.inspections || []);
      const geomRes = await fetchGeometryAnalysesApi(selectedFileId).catch(() => null);
      if (geomRes?.latestAnalysis) setGeometryAnalysis(geomRes.latestAnalysis);
    } catch (err: any) {
      setErrorMsg(err?.message || 'DFM inspection failed');
    } finally {
      setIsRunningDfm(false);
    }
  };

  useEffect(() => {
    if (selectedFileId) {
      loadSelectedDetails(selectedFileId);
    } else {
      setSelectedDetails(null);
      setViewerPayload(null);
    }
  }, [selectedFileId, loadSelectedDetails]);

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    if (!activeProject || !canWrite) return;
    setErrorMsg(null);
    const items = Array.from(fileList);
    for (const file of items) {
      try {
        setUploadProgress((p) => ({ ...p, [file.name]: 5 }));
        const res = await uploadProjectFileApi(activeProject.id, file, (pct) => {
          setUploadProgress((p) => ({ ...p, [file.name]: pct }));
        });
        // Poll briefly until terminal state
        for (let attempt = 0; attempt < 20; attempt++) {
          const st = await fetchFileStatusApi(res.file.id);
          if (!['QUEUED', 'PROCESSING', 'PENDING'].includes(st.processingStatus)) {
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        setSelectedFileId(res.file.id);
      } catch (err: any) {
        setErrorMsg(`${file.name}: ${err?.message || 'Upload rejected'}`);
      } finally {
        setUploadProgress((p) => {
          const next = { ...p };
          delete next[file.name];
          return next;
        });
      }
    }
    await loadFiles();
  };

  if (!activeProject) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 space-y-5 max-w-7xl mx-auto text-[#172033] dark:text-[#F0F4FA]">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#D9DFED] dark:border-[#1E2D45]">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-mono uppercase text-[#2563EB] font-bold">
                CAD / CAM Studio & 3D Simulator
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 text-[10px] font-mono font-bold">
                {DEMO_MODEL_BADGE_TEXT}
              </span>
            </div>
            <h1 className="text-2xl font-bold font-display mt-1">
              Interactive 3D Transmission Simulator
            </h1>
            <p className="text-xs text-[#64748B] mt-1">
              No project is currently selected. Explore the built-in 4-component Drive Shaft, Spur Gear & Bearing assembly without creating database records.
            </p>
          </div>
          <button
            onClick={() => setActivePage('projects')}
            className="px-4 py-2 rounded-[8px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold shrink-0 self-start"
          >
            Create or Open Project
          </button>
        </div>

        <UploadedCadViewport3D
          payload={DEFAULT_DEMO_TRANSMISSION_PAYLOAD}
          filename={DEMO_MODEL_FILENAME}
          selectedComponent={selectedComponent}
          onSelectComponent={setSelectedComponent}
          componentKinematics={DEMO_COMPONENT_KINEMATICS}
          kinematicsConfig={demoKinematicsConfig}
          onKinematicsRuntimeUpdate={setKinematicsRuntimeStates}
        />

        <AssemblyJointEditor
          componentNames={(DEFAULT_DEMO_TRANSMISSION_PAYLOAD.components || []).map((c) => c.name)}
          config={demoKinematicsConfig}
          onChangeConfig={setDemoKinematicsConfig}
          runtimeStates={kinematicsRuntimeStates}
          isDemoMode={true}
          canWrite={true}
        />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-5 max-w-7xl mx-auto text-[#172033] dark:text-[#F0F4FA]">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#D9DFED] dark:border-[#1E2D45]">
        <div>
          <div className="text-xs font-mono uppercase text-[#2563EB] font-bold">
            CAD / CAM Ingestion & Geometry Pipeline
          </div>
          <h1 className="text-2xl font-bold font-display">
            Engineering Files · {activeProject.name}
          </h1>
          <p className="text-xs text-[#64748B] mt-1">
            Secure upload, format detection, metadata extraction, 3D B-rep/mesh/toolpath preview, and 2D DXF inspection.
          </p>
        </div>
        <button
          onClick={loadFiles}
          className="px-3 py-1.5 rounded-[8px] border border-[#D9DFED] dark:border-[#24344F] bg-white dark:bg-[#101A2B] text-xs font-mono flex items-center gap-1.5 self-start"
        >
          <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-[8px] bg-[#FEF2F2] dark:bg-[#2B1418] border border-[#FCA5A5] text-xs font-mono text-[#B91C1C] dark:text-[#FCA5A5] flex items-center gap-2">
          <ShieldAlert size={15} /> {errorMsg}
        </div>
      )}

      {/* Drag & Drop Multi-File Upload Zone */}
      {canWrite && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            if (e.dataTransfer.files?.length) handleUploadFiles(e.dataTransfer.files);
          }}
          onClick={() => fileInputRef.current?.click()}
          className={`p-5 rounded-[10px] border-2 border-dashed cursor-pointer transition-colors flex flex-col sm:flex-row items-center justify-between gap-4 ${
            isDragOver
              ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#17233B]'
              : 'border-[#CBD5E1] dark:border-[#24344F] bg-white dark:bg-[#101A2B] hover:border-[#2563EB]'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".step,.stp,.iges,.igs,.stl,.obj,.dxf,.nc,.tap,.gcode,.cnc,.sldprt,.sldasm,.slddrw,.ipt,.iam,.idw,.f3d"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) handleUploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-[8px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB]">
              <UploadCloud size={22} />
            </div>
            <div>
              <div className="text-sm font-semibold">Drop CAD, Mesh, DXF, or CNC G-Code files here or click to browse</div>
              <div className="text-[11px] font-mono text-[#64748B]">
                Supported: STEP (.step/.stp), IGES (.iges/.igs), STL, OBJ, DXF, G-Code (.nc/.tap/.gcode/.cnc) · Conversion-tracked: SolidWorks, Inventor, Fusion 360
              </div>
            </div>
          </div>
          <span className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] text-white text-xs font-semibold shrink-0">
            Select Files
          </span>
        </div>
      )}

      {Object.keys(uploadProgress).length > 0 && (
        <div className="space-y-1.5">
          {Object.entries(uploadProgress).map(([name, pct]) => (
            <div key={name} className="p-2.5 rounded-[8px] bg-white dark:bg-[#101A2B] border text-xs font-mono flex items-center gap-3">
              <Loader2 size={14} className="animate-spin text-[#2563EB]" />
              <span className="flex-1 truncate">{name}</span>
              <span className="font-bold text-[#2563EB]">{pct}%</span>
            </div>
          ))}
        </div>
      )}

      {/* Category Filter Pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {CATEGORY_FILTERS.map((c) => (
          <button
            key={c.id}
            onClick={() => setCatFilter(c.id)}
            className={`px-3 py-1.5 rounded-[6px] text-xs font-mono shrink-0 ${
              catFilter === c.id
                ? 'bg-[#2563EB] text-white font-bold'
                : 'bg-white dark:bg-[#101A2B] text-[#64748B] border border-[#E2E8F0] dark:border-[#1E2D45]'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* File Library + Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] overflow-hidden">
          {files.length === 0 ? (
            <div className="p-8 text-center text-xs font-mono text-[#64748B]">
              No engineering files uploaded to this project yet.
            </div>
          ) : (
            <div className="divide-y divide-[#E2E8F0] dark:divide-[#1E2D45] max-h-[620px] overflow-y-auto">
              {files.map((f) => {
                const active = selectedFileId === f.id;
                return (
                  <div
                    key={f.id}
                    onClick={() => setSelectedFileId(f.id)}
                    className={`p-3 cursor-pointer transition-colors ${
                      active ? 'bg-[#2563EB]/10' : 'hover:bg-[#F8FAFC] dark:hover:bg-[#162236]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono font-bold text-xs truncate">{f.originalFilename}</div>
                        <div className="text-[10px] font-mono text-[#64748B] mt-0.5">
                          {f.formatCode || f.fileType} · {(f.fileSize / 1024).toFixed(1)} KB · SHA:{f.checksum.slice(0, 8)}
                        </div>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase shrink-0 ${
                          f.processingStatus === 'SUPPORTED'
                            ? 'bg-[#ECFDF5] text-[#047857]'
                            : f.processingStatus === 'REQUIRES_CONVERSION' || f.processingStatus === 'PARTIALLY_SUPPORTED'
                            ? 'bg-[#FEF3C7] text-[#B45309]'
                            : f.processingStatus === 'FAILED' || f.processingStatus === 'TIMED_OUT'
                            ? 'bg-[#FEF2F2] text-[#B91C1C]'
                            : 'bg-[#EFF6FF] text-[#2563EB]'
                        }`}
                      >
                        {f.processingStatus.replace(/_/g, ' ')}
                      </span>
                    </div>
                    {f.isDuplicateOf && (
                      <div className="text-[10px] font-mono text-[#B45309] mt-1">
                        Duplicate content checksum detected in project
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2 mt-2 text-[11px] font-mono">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          downloadProjectFileApi(f.id, f.originalFilename).catch((err) => setErrorMsg(err.message));
                        }}
                        className="text-[#2563EB] hover:underline flex items-center gap-1"
                      >
                        <Download size={12} /> Download
                      </button>
                      {canWrite && (f.processingStatus === 'FAILED' || f.processingStatus === 'TIMED_OUT') && (
                        <button
                          onClick={async (e) => {
                            e.stopPropagation();
                            await retryFileProcessingApi(f.id);
                            await loadFiles();
                          }}
                          className="text-[#D97706] hover:underline flex items-center gap-1"
                        >
                          <RotateCcw size={12} /> Retry
                        </button>
                      )}
                      {canWrite && (
                        <button
                          onClick={async (e) => {
                            e.stopPropagation();
                            await deleteProjectFileApi(f.id);
                            await loadFiles();
                          }}
                          className="text-[#DC2626] hover:underline flex items-center gap-1"
                        >
                          <Trash2 size={12} /> Remove
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Viewer + Extracted Metadata */}
        <div className="lg:col-span-7 space-y-4">
          {selectedDetails ? (
            <>
              {viewerPayload ? (
                viewerPayload.kind === 'dxf_2d' ? (
                  <DxfDrawingViewer2D payload={viewerPayload} filename={selectedDetails.file.originalFilename} />
                ) : (
                  <>
                  <UploadedCadViewport3D
                    payload={viewerPayload}
                    filename={selectedDetails.file.originalFilename}
                    selectedComponent={selectedComponent}
                    onSelectComponent={setSelectedComponent}
                    highlightedFaceIndices={highlightedFaceIndices}
                    highlightColor={highlightColor}
                    overlayMeshPayload={overlayMeshPayload}
                    selectedMovementIndex={selectedMovementIndex}
                    onSelectMovementIndex={setSelectedMovementIndex}
                    kinematicsConfig={viewerPayload.kind === 'mesh' ? projectKinematicsConfig : null}
                    onKinematicsRuntimeUpdate={setKinematicsRuntimeStates}
                  />
                  {viewerPayload.kind === 'mesh' && projectKinematicsConfig && (
                    <AssemblyJointEditor
                      componentNames={(viewerPayload.components || []).map((c) => c.name)}
                      config={projectKinematicsConfig}
                      onChangeConfig={setProjectKinematicsConfig}
                      runtimeStates={kinematicsRuntimeStates}
                      isDemoMode={false}
                      canWrite={canWrite}
                      isSaving={isSavingKinematics}
                      saveStatusMsg={kinematicsSaveMsg}
                      onSaveToDatabase={async () => {
                        if (!selectedFileId || !projectKinematicsConfig) return;
                        setIsSavingKinematics(true);
                        setKinematicsSaveMsg(null);
                        try {
                          const saved = await saveFileKinematicsApi(selectedFileId, {
                            id: projectKinematicsConfig.id || undefined,
                            name: projectKinematicsConfig.name,
                            joints: projectKinematicsConfig.joints,
                            drivers: projectKinematicsConfig.drivers,
                          });
                          setProjectKinematicsConfig(saved.config);
                          setKinematicsSaveMsg(`Saved revision #${saved.config.revisionNumber} to database.`);
                        } catch (e: any) {
                          setErrorMsg(e?.message || 'Failed to save kinematics configuration');
                        } finally {
                          setIsSavingKinematics(false);
                        }
                      }}
                    />
                  )}
                </>
                )
              ) : (
                <div className="space-y-3">
                  <div className="p-4 rounded-[10px] border border-dashed border-[#CBD5E1] dark:border-[#24344F] bg-white dark:bg-[#101A2B] text-xs font-mono space-y-1.5">
                    <div className="font-bold flex items-center gap-2 text-[#B45309]">
                      <AlertTriangle size={15} /> No Direct 3D/2D Renderable Geometry for Selected File
                    </div>
                    <p className="text-[#64748B]">
                      {selectedDetails.file.conversionGuidance ||
                        'This file does not contain directly renderable neutral geometry or processing has not completed.'}
                    </p>
                  </div>
                  <div className="px-3 py-1.5 rounded-[8px] bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] font-mono text-amber-800 dark:text-amber-300 flex items-center justify-between">
                    <span className="font-bold">{DEMO_MODEL_BADGE_TEXT}</span>
                    <span>Fallback built-in simulator shown until a 3D model is available</span>
                  </div>
                  <UploadedCadViewport3D
                    payload={resolveStudioViewportSource({
                      hasActiveProject: true,
                      activeProjectFilePayload: null,
                    }).payload as any}
                    filename={DEMO_MODEL_FILENAME}
                    selectedComponent={selectedComponent}
                    onSelectComponent={setSelectedComponent}
                    componentKinematics={DEMO_COMPONENT_KINEMATICS}
                  />
                </div>
              )}

              {selectedDetails.result && (
                <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-3 text-xs font-mono">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-2">
                    <span className="font-bold uppercase text-[#2563EB]">
                      Extracted Engineering Metadata ({selectedDetails.result.formatCode})
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#F8FAFC] dark:bg-[#162236] border text-[10px]">
                      Basis: {selectedDetails.result.measurementBasis} · Units: {selectedDetails.result.units || 'N/A'}
                      {selectedDetails.result.unitsAssumed ? ' (assumed)' : ''}
                    </span>
                  </div>

                  {selectedDetails.result.boundingBox && (
                    <div className="grid grid-cols-3 gap-2">
                      <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                        <span className="text-[10px] text-[#64748B] block">Size X</span>
                        <span className="font-bold">{selectedDetails.result.boundingBox.dimensions[0]} {selectedDetails.result.units}</span>
                      </div>
                      <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                        <span className="text-[10px] text-[#64748B] block">Size Y</span>
                        <span className="font-bold">{selectedDetails.result.boundingBox.dimensions[1]} {selectedDetails.result.units}</span>
                      </div>
                      <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                        <span className="text-[10px] text-[#64748B] block">Size Z</span>
                        <span className="font-bold">{selectedDetails.result.boundingBox.dimensions[2]} {selectedDetails.result.units}</span>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {Object.entries(selectedDetails.result.geometryMetadata).map(([k, v]) => (
                      <div key={k} className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                        <span className="text-[10px] text-[#64748B] block">{k}</span>
                        <span className="font-bold">{v === null || v === undefined ? 'Not available' : Array.isArray(v) ? v.join(', ') : String(v)}</span>
                      </div>
                    ))}
                  </div>

                  {selectedDetails.result.assemblyHierarchy && selectedDetails.result.assemblyHierarchy.length > 0 && (
                    <div>
                      <div className="text-[10px] uppercase text-[#64748B] font-bold mb-1">Assembly / Component Structure</div>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedDetails.result.assemblyHierarchy.map((node) => (
                          <span key={node.id} className="px-2 py-0.5 rounded bg-[#EFF6FF] dark:bg-[#17233B] text-[#2563EB] text-[10px]">
                            {node.name}{node.referenceName ? ` → ${node.referenceName}` : ''}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {selectedDetails.result.warnings.length > 0 && (
                    <div className="p-2.5 rounded bg-[#FEF3C7] dark:bg-[#2E2212] text-[#92400E] dark:text-[#FDE68A] text-[11px] space-y-1">
                      {selectedDetails.result.warnings.map((w, idx) => (
                        <div key={idx}>• {w}</div>
                      ))}
                    </div>
                  )}

                  <div className="text-[10px] text-[#64748B] pt-1 border-t border-[#E2E8F0] dark:border-[#1E2D45]">
                    Provenance: {selectedDetails.result.provenance.source} — {selectedDetails.result.provenance.method}
                  </div>
                </div>
              )}

              {/* Prompt 5 or Prompt 6: CAD Geometry/DFM vs CAM Toolpath & G-code Inspection */}
              {selectedDetails.file.formatCode === 'GCODE' ? (
                <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-4 text-xs font-mono">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-2">
                    <div className="flex items-center gap-2 font-bold uppercase text-[#10B981]">
                      <Activity size={14} /> CAM Toolpath & CNC G-Code Inspection
                    </div>
                    {activeCam && (
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => exportCamInspectionApi(activeCam.id, 'json').catch((e) => setErrorMsg(e.message))}
                          className="px-2 py-0.5 rounded border border-[#CBD5E1] dark:border-[#24344F] text-[10px] flex items-center gap-1"
                        >
                          <Download size={11} /> JSON
                        </button>
                        <button
                          onClick={() => exportCamInspectionApi(activeCam.id, 'md').catch((e) => setErrorMsg(e.message))}
                          className="px-2 py-0.5 rounded border border-[#CBD5E1] dark:border-[#24344F] text-[10px] flex items-center gap-1"
                        >
                          <Download size={11} /> Markdown
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Machine, Material, Tool & Stock Controls */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="text-[10px] text-[#64748B] block mb-1">CNC Machine</label>
                      <select
                        aria-label="CAM CNC Machine"
                        value={selectedMachineId}
                        onChange={(e) => setSelectedMachineId(e.target.value)}
                        className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                      >
                        <option value="">(None / Parse only)</option>
                        {machinesList.map((mc) => (
                          <option key={mc.id} value={mc.id}>
                            {mc.manufacturer} {mc.model} ({mc.machineCategory})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] text-[#64748B] block mb-1">Stock Material</label>
                      <select
                        aria-label="CAM Material"
                        value={selectedMaterialId}
                        onChange={(e) => setSelectedMaterialId(e.target.value)}
                        className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                      >
                        <option value="">(None)</option>
                        {materialsList.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.category || 'Material'})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] text-[#64748B] block mb-1">Overlay CAD Part (Stock)</label>
                      <select
                        aria-label="Overlay CAD Part"
                        value={camCadFileId}
                        onChange={(e) => setCamCadFileId(e.target.value)}
                        className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                      >
                        <option value="">(None)</option>
                        {files
                          .filter((f) => ['STEP', 'IGES', 'STL', 'OBJ'].includes(f.formatCode || ''))
                          .map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.originalFilename}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="text-[10px] text-[#64748B] block mb-1">Tool Ø (mm)</label>
                      <input
                        type="number"
                        value={camToolDiaMm}
                        onChange={(e) => setCamToolDiaMm(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-[#64748B] block mb-1">Flutes (z)</label>
                      <input
                        type="number"
                        value={camFlutes}
                        onChange={(e) => setCamFlutes(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-[#64748B] block mb-1">Axial Depth ap (mm)</label>
                      <input
                        type="number"
                        value={camAxialDepthMm}
                        onChange={(e) => setCamAxialDepthMm(e.target.value)}
                        className="w-full px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                      />
                    </div>
                  </div>

                  {canWrite && (
                    <button
                      onClick={handleRunCamInspection}
                      disabled={isRunningCam}
                      className="px-3 py-1.5 rounded bg-[#10B981] hover:bg-[#059669] text-white text-[11px] font-bold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {isRunningCam ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                      Run CAM Toolpath Inspection
                    </button>
                  )}

                  {/* Interactive Source Line / Movement Explorer */}
                  {parsedGcode?.toolpath?.movements?.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] uppercase text-[#64748B] font-bold">
                        Toolpath Movements ({parsedGcode.toolpath.movements.length}) — Click to locate in 3D
                      </div>
                      <div className="max-h-[160px] overflow-y-auto border border-[#E2E8F0] dark:border-[#24344F] rounded divide-y divide-[#E2E8F0] dark:divide-[#1E2D45]">
                        {parsedGcode.toolpath.movements.slice(0, 120).map((mv: any, idx: number) => (
                          <button
                            key={mv.id}
                            type="button"
                            onClick={() => setSelectedMovementIndex(idx)}
                            className={`w-full text-left px-2.5 py-1 flex items-center justify-between text-[10px] ${
                              selectedMovementIndex === idx
                                ? 'bg-[#EFF6FF] dark:bg-[#17233B] text-[#2563EB] font-bold'
                                : 'hover:bg-[#F8FAFC] dark:hover:bg-[#162236]'
                            }`}
                          >
                            <span>
                              L{mv.lineNumber} · {mv.movementType} ({mv.activeTool || 'No T'})
                            </span>
                            <span className="text-[#64748B]">
                              → [{mv.endPosition.join(', ')}] · {mv.distanceMm} mm
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* CAM Inspection Report Summary & Findings */}
                  {activeCam && (
                    <div className="space-y-3 pt-2 border-t border-[#E2E8F0] dark:border-[#1E2D45]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-[10px] uppercase text-[#64748B] block">CAM Inspection Result</span>
                          <span
                            className={`text-sm font-bold ${
                              activeCam.overallStatus.startsWith('Ready')
                                ? 'text-[#059669]'
                                : activeCam.overallStatus === 'Machine incompatible' || activeCam.overallStatus === 'Requires correction'
                                ? 'text-[#DC2626]'
                                : 'text-[#D97706]'
                            }`}
                          >
                            {activeCam.overallStatus}
                          </span>
                        </div>
                        <span className="text-[10px] text-[#64748B]">
                          {activeCam.dialect} · Parser v{activeCam.parserVersion}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                          <span className="text-[10px] text-[#64748B] block">Cycle Time</span>
                          <span className="font-bold">{activeCam.report?.cycleTimeSummary?.estimatedCycleTimeSec ?? 0} s</span>
                        </div>
                        <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                          <span className="text-[10px] text-[#64748B] block">Cut / Rapid Dist</span>
                          <span className="font-bold">
                            {activeCam.toolpathSummary?.cuttingDistanceMm ?? 0} / {activeCam.toolpathSummary?.rapidDistanceMm ?? 0} mm
                          </span>
                        </div>
                        <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                          <span className="text-[10px] text-[#64748B] block">Power / MRR</span>
                          <span className="font-bold">
                            {activeCam.cuttingPhysics?.requiredPowerKw != null
                              ? `${activeCam.cuttingPhysics.requiredPowerKw} kW · ${activeCam.cuttingPhysics.mrrCm3Min} cm³/min`
                              : 'Not computed'}
                          </span>
                        </div>
                        <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236]">
                          <span className="text-[10px] text-[#64748B] block">Voxel Stock Sim</span>
                          <span className="font-bold">
                            {activeCam.stockSimulation?.status === 'completed'
                              ? `${activeCam.stockSimulation.removalPercent}% removed`
                              : 'Unavailable'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {['ALL', 'FAIL', 'WARNING', 'PASS', 'INSUFFICIENT_DATA'].map((sev) => (
                          <button
                            key={sev}
                            onClick={() => setCamSevFilter(sev)}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                              camSevFilter === sev
                                ? 'bg-[#2563EB] text-white border-[#2563EB]'
                                : 'bg-[#F8FAFC] dark:bg-[#162236] border-[#CBD5E1] dark:border-[#24344F]'
                            }`}
                          >
                            {sev}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
                        {activeCam.findings
                          .filter((f) => camSevFilter === 'ALL' || f.severity === camSevFilter)
                          .map((f) => {
                            const sevBadge =
                              f.severity === 'FAIL'
                                ? 'bg-[#FEE2E2] text-[#991B1B]'
                                : f.severity === 'WARNING'
                                ? 'bg-[#FEF3C7] text-[#92400E]'
                                : f.severity === 'PASS'
                                ? 'bg-[#D1FAE5] text-[#065F46]'
                                : 'bg-[#E2E8F0] text-[#334155]';
                            return (
                              <div
                                key={f.id}
                                onClick={() => {
                                  if (f.lineNumber && parsedGcode?.toolpath?.movements) {
                                    const idx = parsedGcode.toolpath.movements.findIndex((m: any) => m.lineNumber === f.lineNumber);
                                    if (idx >= 0) setSelectedMovementIndex(idx);
                                  }
                                }}
                                className="p-2.5 rounded border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] cursor-pointer space-y-1"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5">
                                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${sevBadge}`}>{f.severity}</span>
                                    <span className="font-bold text-[11px]">{f.title}</span>
                                  </div>
                                  <span className="text-[10px] text-[#64748B]">
                                    {f.category}
                                    {f.lineNumber != null ? ` · Line ${f.lineNumber}` : ''}
                                  </span>
                                </div>
                                <p className="text-[11px] text-[#334155] dark:text-[#CBD5E1]">{f.explanation}</p>
                                {f.recommendation && (
                                  <p className="text-[10px] text-[#2563EB] dark:text-[#60A5FA]">Recommendation: {f.recommendation}</p>
                                )}
                                <div className="text-[9px] text-[#64748B]">
                                  Method: {f.calculationMethod} · Source: {f.limitSource}
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
              /* Prompt 5: CAD Geometry Intelligence & DFM Manufacturability Inspection */
              <div className="bg-white dark:bg-[#101A2B] rounded-[10px] border border-[#E2E8F0] dark:border-[#1E2D45] p-4 space-y-4 text-xs font-mono">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] pb-2">
                  <div className="flex items-center gap-2 font-bold uppercase text-[#2563EB]">
                    <Cpu size={14} /> CAD Geometry Intelligence & DFM Inspection
                  </div>
                  {highlightedFaceIndices.length > 0 && (
                    <button
                      onClick={() => {
                        setHighlightedFaceIndices([]);
                        setSelectedFeatureId(null);
                        setSelectedFindingId(null);
                      }}
                      className="text-[10px] px-2 py-0.5 rounded bg-[#FEF3C7] text-[#92400E] hover:opacity-90"
                    >
                      Clear 3D Highlight ({highlightedFaceIndices.length} face{highlightedFaceIndices.length > 1 ? 's' : ''})
                    </button>
                  )}
                </div>

                {/* Process & Resource Context Controls */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="text-[10px] text-[#64748B] block mb-1">Material</label>
                    <select
                      aria-label="DFM Material"
                      value={selectedMaterialId}
                      onChange={(e) => setSelectedMaterialId(e.target.value)}
                      className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                    >
                      <option value="">(None / Auto check)</option>
                      {materialsList.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.category || 'Material'})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-[#64748B] block mb-1">CNC Machine</label>
                    <select
                      aria-label="DFM CNC Machine"
                      value={selectedMachineId}
                      onChange={(e) => setSelectedMachineId(e.target.value)}
                      className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                    >
                      <option value="">(None / Machine-agnostic)</option>
                      {machinesList.map((mc) => (
                        <option key={mc.id} value={mc.id}>
                          {mc.manufacturer} {mc.model} ({mc.machineCategory})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-[#64748B] block mb-1">Target Process</label>
                    <select
                      aria-label="DFM Target Process"
                      value={targetProcess}
                      onChange={(e) => setTargetProcess(e.target.value as any)}
                      className="w-full px-2 py-1.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[11px]"
                    >
                      <option value="auto">Auto Detect (Turning + Milling)</option>
                      <option value="2_axis_turning">2-Axis Turning (Lathe)</option>
                      <option value="3_axis_milling">3-Axis Milling (VMC/HMC)</option>
                      <option value="turning_and_milling">Turn-Mill Combined</option>
                    </select>
                  </div>
                </div>

                {canWrite && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={handleRunGeometryAnalysis}
                      disabled={isAnalyzingGeom}
                      className="px-3 py-1.5 rounded bg-[#1E293B] hover:bg-[#334155] text-white text-[11px] font-bold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {isAnalyzingGeom ? <Loader2 size={13} className="animate-spin" /> : <Activity size={13} />}
                      Run Geometry Inspection
                    </button>
                    <button
                      onClick={handleRunDfmInspection}
                      disabled={isRunningDfm}
                      className="px-3 py-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-bold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {isRunningDfm ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                      Run DFM Inspection
                    </button>
                  </div>
                )}

                {/* Geometry Analysis Summary */}
                {geometryAnalysis && (
                  <div className="p-3 rounded bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-[11px]">
                        Geometry Analysis v{geometryAnalysis.analysisVersion} · {geometryAnalysis.kernelName}
                        {geometryAnalysis.kernelVersion ? ` ${geometryAnalysis.kernelVersion}` : ''}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          geometryAnalysis.measurementBasis === 'brep_exact'
                            ? 'bg-[#D1FAE5] text-[#065F46]'
                            : 'bg-[#FEF3C7] text-[#92400E]'
                        }`}
                      >
                        {geometryAnalysis.measurementBasis}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div className="p-2 rounded bg-white dark:bg-[#101A2B]">
                        <span className="text-[10px] text-[#64748B] block">Volume</span>
                        <span className="font-bold">
                          {geometryAnalysis.summary?.volumeMm3 != null ? `${geometryAnalysis.summary.volumeMm3.toLocaleString()} mm³` : 'N/A'}
                        </span>
                      </div>
                      <div className="p-2 rounded bg-white dark:bg-[#101A2B]">
                        <span className="text-[10px] text-[#64748B] block">Surface Area</span>
                        <span className="font-bold">
                          {geometryAnalysis.summary?.surfaceAreaMm2 != null ? `${geometryAnalysis.summary.surfaceAreaMm2.toLocaleString()} mm²` : 'N/A'}
                        </span>
                      </div>
                      <div className="p-2 rounded bg-white dark:bg-[#101A2B]">
                        <span className="text-[10px] text-[#64748B] block">Min Wall Thickness</span>
                        <span className="font-bold">
                          {geometryAnalysis.wallThickness?.minMm != null
                            ? `${geometryAnalysis.wallThickness.minMm} mm`
                            : 'Not measured'}
                        </span>
                      </div>
                      <div className="p-2 rounded bg-white dark:bg-[#101A2B]">
                        <span className="text-[10px] text-[#64748B] block">B-Rep Topology</span>
                        <span className="font-bold">
                          {geometryAnalysis.summary?.faceCount != null
                            ? `${geometryAnalysis.summary?.solidCount ?? 0} solid · ${geometryAnalysis.summary.faceCount} faces`
                            : 'Mesh only'}
                        </span>
                      </div>
                    </div>

                    {/* Recognized Features Explorer */}
                    <div>
                      <div className="text-[10px] uppercase text-[#64748B] font-bold mb-1.5">
                        Recognized Manufacturing Features ({geometryAnalysis.features?.length || 0}) — Click to highlight in 3D
                      </div>
                      {geometryAnalysis.features && geometryAnalysis.features.length > 0 ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-[220px] overflow-y-auto pr-1">
                          {geometryAnalysis.features.map((feat) => {
                            const isSel = selectedFeatureId === feat.id;
                            return (
                              <button
                                key={feat.id}
                                type="button"
                                onClick={() => {
                                  if (isSel) {
                                    setSelectedFeatureId(null);
                                    setHighlightedFaceIndices([]);
                                  } else {
                                    setSelectedFeatureId(feat.id);
                                    setSelectedFindingId(null);
                                    setHighlightColor('#F59E0B');
                                    setHighlightedFaceIndices(feat.supportingFaceIndices || []);
                                  }
                                }}
                                className={`text-left p-2 rounded border transition ${
                                  isSel
                                    ? 'bg-[#FEF3C7] dark:bg-[#2E2212] border-[#F59E0B]'
                                    : 'bg-white dark:bg-[#101A2B] border-[#E2E8F0] dark:border-[#24344F] hover:border-[#38BDF8]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="font-bold text-[11px] uppercase">{feat.featureType.replace(/_/g, ' ')}</span>
                                  <span className="text-[10px] text-[#64748B]">
                                    {Math.round((feat.confidence || 0) * 100)}% · {feat.supportingFaceIndices.length} face(s)
                                  </span>
                                </div>
                                <div className="text-[10px] text-[#64748B] mt-0.5 flex flex-wrap gap-2">
                                  {feat.diameterMm != null && <span>Ø{feat.diameterMm} mm</span>}
                                  {feat.depthMm != null && <span>Depth {feat.depthMm} mm</span>}
                                  {feat.radiusMm != null && <span>R{feat.radiusMm} mm</span>}
                                  {feat.dimensions?.widthMm != null && <span>W{feat.dimensions.widthMm} mm</span>}
                                  {feat.dimensions?.lengthMm != null && <span>L{feat.dimensions.lengthMm} mm</span>}
                                  {feat.dimensions?.semiAngleDeg != null && <span>{feat.dimensions.semiAngleDeg}°</span>}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="text-[11px] text-[#64748B]">
                          No discrete B-rep manufacturing features recognized for this geometry.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* DFM Inspection Report & Findings */}
                {activeDfm && (
                  <div className="space-y-3 pt-2 border-t border-[#E2E8F0] dark:border-[#1E2D45]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-[10px] uppercase text-[#64748B] block">DFM Overall Verdict</span>
                        <span
                          className={`text-sm font-bold ${
                            activeDfm.overallOutcome === 'Suitable for selected process'
                              ? 'text-[#059669]'
                              : activeDfm.overallOutcome === 'Not suitable for selected process'
                              ? 'text-[#DC2626]'
                              : 'text-[#D97706]'
                          }`}
                        >
                          {activeDfm.overallOutcome}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          onClick={() => exportDfmInspectionApi(activeDfm.id, 'json').catch((e) => setErrorMsg(e.message))}
                          className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#24344F] hover:bg-[#F8FAFC] dark:hover:bg-[#162236] text-[10px] flex items-center gap-1"
                        >
                          <Download size={11} /> Export JSON
                        </button>
                        <button
                          onClick={() => exportDfmInspectionApi(activeDfm.id, 'md').catch((e) => setErrorMsg(e.message))}
                          className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#24344F] hover:bg-[#F8FAFC] dark:hover:bg-[#162236] text-[10px] flex items-center gap-1"
                        >
                          <Download size={11} /> Export Markdown
                        </button>
                      </div>
                    </div>

                    {/* Revision Comparison */}
                    {dfmInspections.length > 1 && (
                      <div className="p-2 rounded bg-[#F8FAFC] dark:bg-[#162236] flex flex-wrap items-center justify-between gap-2 text-[10px]">
                        <div className="flex items-center gap-2">
                          <span className="text-[#64748B] font-bold">Compare against:</span>
                          <select
                            aria-label="Compare DFM Revision"
                            onChange={(e) => {
                              const baseId = e.target.value;
                              if (!baseId) {
                                setCompareResult(null);
                                return;
                              }
                              compareDfmInspectionsApi(baseId, activeDfm.id)
                                .then(setCompareResult)
                                .catch((err) => setErrorMsg(err.message));
                            }}
                            className="px-2 py-1 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-white dark:bg-[#101A2B]"
                          >
                            <option value="">Select prior inspection...</option>
                            {dfmInspections
                              .filter((ins) => ins.id !== activeDfm.id)
                              .map((ins) => (
                                <option key={ins.id} value={ins.id}>
                                  {ins.id} ({ins.targetProcess}) — {ins.overallOutcome}
                                </option>
                              ))}
                          </select>
                        </div>
                        {compareResult && (
                          <div className="flex items-center gap-3 font-bold">
                            <span>FAIL Δ: {compareResult.deltas.failCountDelta >= 0 ? `+${compareResult.deltas.failCountDelta}` : compareResult.deltas.failCountDelta}</span>
                            <span>WARN Δ: {compareResult.deltas.warningCountDelta >= 0 ? `+${compareResult.deltas.warningCountDelta}` : compareResult.deltas.warningCountDelta}</span>
                            <span>PASS Δ: {compareResult.deltas.passCountDelta >= 0 ? `+${compareResult.deltas.passCountDelta}` : compareResult.deltas.passCountDelta}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Finding Filters */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {['ALL', 'FAIL', 'WARNING', 'PASS', 'INSUFFICIENT_DATA'].map((sev) => (
                        <button
                          key={sev}
                          onClick={() => setSeverityFilter(sev)}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                            severityFilter === sev
                              ? 'bg-[#2563EB] text-white border-[#2563EB]'
                              : 'bg-[#F8FAFC] dark:bg-[#162236] border-[#CBD5E1] dark:border-[#24344F]'
                          }`}
                        >
                          {sev}
                        </button>
                      ))}
                      <select
                        aria-label="Filter finding category"
                        value={categoryFilter}
                        onChange={(e) => setCategoryFilter(e.target.value)}
                        className="ml-auto px-2 py-0.5 rounded border border-[#CBD5E1] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] text-[10px]"
                      >
                        <option value="ALL">All Categories</option>
                        <option value="turning">Turning</option>
                        <option value="milling">Milling</option>
                        <option value="machine">Machine</option>
                        <option value="tooling">Tooling</option>
                        <option value="wall_thickness">Wall Thickness</option>
                        <option value="geometry">Geometry</option>
                        <option value="material">Material</option>
                      </select>
                    </div>

                    {/* Findings List */}
                    <div className="space-y-2 max-h-[320px] overflow-y-auto pr-1">
                      {activeDfm.findings
                        .filter(
                          (f) =>
                            (severityFilter === 'ALL' || f.severity === severityFilter) &&
                            (categoryFilter === 'ALL' || f.category === categoryFilter)
                        )
                        .map((f) => {
                          const isSel = selectedFindingId === f.id;
                          const sevBadge =
                            f.severity === 'FAIL'
                              ? 'bg-[#FEE2E2] text-[#991B1B]'
                              : f.severity === 'WARNING'
                              ? 'bg-[#FEF3C7] text-[#92400E]'
                              : f.severity === 'PASS'
                              ? 'bg-[#D1FAE5] text-[#065F46]'
                              : 'bg-[#E2E8F0] text-[#334155]';
                          return (
                            <div
                              key={f.id}
                              onClick={() => {
                                if (isSel) {
                                  setSelectedFindingId(null);
                                  setHighlightedFaceIndices([]);
                                } else {
                                  setSelectedFindingId(f.id);
                                  setSelectedFeatureId(null);
                                  setHighlightColor(
                                    f.severity === 'FAIL'
                                      ? '#EF4444'
                                      : f.severity === 'WARNING'
                                      ? '#F59E0B'
                                      : '#10B981'
                                  );
                                  setHighlightedFaceIndices(f.affectedFaces || []);
                                }
                              }}
                              className={`p-2.5 rounded border cursor-pointer transition space-y-1 ${
                                isSel
                                  ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#17233B]'
                                  : 'border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#162236] hover:border-[#38BDF8]'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5">
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${sevBadge}`}>
                                    {f.severity}
                                  </span>
                                  <span className="font-bold text-[11px]">{f.title}</span>
                                </div>
                                <span className="text-[10px] text-[#64748B]">
                                  {f.category}
                                  {f.measuredValue != null ? ` · ${f.measuredValue}${f.unit ? ` ${f.unit}` : ''}` : ''}
                                  {f.affectedFaces.length > 0 ? ` · ${f.affectedFaces.length} face(s)` : ''}
                                </span>
                              </div>
                              <p className="text-[11px] text-[#334155] dark:text-[#CBD5E1]">{f.explanation}</p>
                              {f.recommendation && (
                                <p className="text-[10px] text-[#2563EB] dark:text-[#60A5FA]">
                                  Recommendation: {f.recommendation}
                                </p>
                              )}
                              <div className="text-[9px] text-[#64748B]">
                                Method: {f.calculationMethod} · Source: {f.traceableSource}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <div className="px-3 py-2 rounded-[8px] bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] font-mono text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold">{DEMO_MODEL_BADGE_TEXT}</span>
                <span>
                  {files.length === 0
                    ? 'This project has no uploaded 3D model yet — showing built-in Transmission Simulator.'
                    : 'Select a file on the left to replace the built-in Transmission Simulator with your project model.'}
                </span>
              </div>
              <UploadedCadViewport3D
                payload={DEFAULT_DEMO_TRANSMISSION_PAYLOAD}
                filename={DEMO_MODEL_FILENAME}
                selectedComponent={selectedComponent}
                onSelectComponent={setSelectedComponent}
                componentKinematics={DEMO_COMPONENT_KINEMATICS}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
