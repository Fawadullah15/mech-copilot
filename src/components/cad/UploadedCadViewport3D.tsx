import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  AlertTriangle,
  Box,
  Eye,
  EyeOff,
  Maximize2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Ruler,
  SkipForward,
} from 'lucide-react';
import {
  formatMeasurement,
  measurementDelta,
  type MeasurePoint,
} from './measureUtils';
import {
  axialToSectionIndex,
  computeAnchors,
  computeSectionRanges,
  type DimensionAnchor,
  type ShaftSectionDims,
} from './dimensionLabels';
import type { ViewerMeshPayload, ViewerToolpathPayload } from '../../services/cadFilesApi';
import {
  advanceSimulationTick,
  computeSimulationFramePose,
  createInitialSimulationState,
  getAvailableSimulationModes,
  pauseSimulation,
  playSimulation,
  resetSimulation,
  resumeSimulation,
  seekSimulation,
  setSimulationSpeed,
  stepSimulation,
  toggleSimulationLoop,
  type SimulationEngineState,
  type SimulationMode,
} from '../../utils/simulationPlaybackEngine';
import type { ComponentKinematicsSpec } from '../../utils/defaultDemoAssembly';
import {
  solveAssemblyKinematicsAtTime,
  type AssemblyKinematicsConfig,
  type JointRuntimeState,
} from '../../utils/assemblyKinematicsEngine';

interface UploadedCadViewport3DProps {
  payload: ViewerMeshPayload | ViewerToolpathPayload;
  filename: string;
  selectedComponent?: string | null;
  onSelectComponent?: (name: string | null) => void;
  highlightedFaceIndices?: number[];
  highlightColor?: string;
  overlayMeshPayload?: ViewerMeshPayload | null;
  selectedMovementIndex?: number | null;
  onSelectMovementIndex?: (idx: number | null) => void;
  componentKinematics?: ComponentKinematicsSpec[];
  kinematicsConfig?: AssemblyKinematicsConfig | null;
  onKinematicsRuntimeUpdate?: (states: Record<string, JointRuntimeState>) => void;
  /** Parametric shaft sections of the active CAD model (dimension labels + picking). */
  shaftSections?: ShaftSectionDims[] | null;
  selectedSectionIndex?: number | null;
  onSelectSection?: (index: number | null) => void;
}

type ViewPreset = 'Iso' | 'Front' | 'Back' | 'Top' | 'Bottom' | 'Left' | 'Right';

export const UploadedCadViewport3D: React.FC<UploadedCadViewport3DProps> = ({
  payload,
  filename,
  selectedComponent = null,
  onSelectComponent,
  highlightedFaceIndices = [],
  highlightColor = '#F59E0B',
  overlayMeshPayload = null,
  selectedMovementIndex = null,
  onSelectMovementIndex,
  componentKinematics,
  kinematicsConfig = null,
  onKinematicsRuntimeUpdate,
  shaftSections = null,
  selectedSectionIndex = null,
  onSelectSection,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | THREE.OrthographicCamera | null>(null);
  const perspCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const orthoCameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const preservedCameraRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const axesRef = useRef<THREE.AxesHelper | null>(null);
  const highlightGroupRef = useRef<THREE.Group | null>(null);
  const [orthographic, setOrthographic] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [showAxes, setShowAxes] = useState(true);
  const [showDimensions, setShowDimensions] = useState(true);
  const [selectMode, setSelectMode] = useState(true);
  const selectModeRef = useRef(true);
  selectModeRef.current = selectMode;
  const shaftSectionsRef = useRef<ShaftSectionDims[] | null>(null);
  shaftSectionsRef.current = shaftSections;
  const onSelectSectionRef = useRef(onSelectSection);
  onSelectSectionRef.current = onSelectSection;
  const showDimensionsRef = useRef(true);
  showDimensionsRef.current = showDimensions;
  const labelElsRef = useRef<Array<HTMLDivElement | null>>([]);
  const anchorsRef = useRef<DimensionAnchor[]>([]);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelBoundsRef = useRef<{ center: THREE.Vector3; radius: number }>({
    center: new THREE.Vector3(),
    radius: 50,
  });

  // Three.js object refs mutated smoothly inside requestAnimationFrame without React re-renders
  const rootGroupRef = useRef<THREE.Group | null>(null);
  const pivotGroupRef = useRef<THREE.Group | null>(null);
  const componentMeshesRef = useRef<Array<{ name: string; mesh: THREE.Object3D; centroid: [number, number, number] }>>([]);
  const toolAssemblyRef = useRef<THREE.Group | null>(null);
  const stockMeshRef = useRef<THREE.Mesh | null>(null);
  const jointMarkersGroupRef = useRef<THREE.Group | null>(null);

  const [wireframe, setWireframe] = useState(false);
  const [modelVisible, setModelVisible] = useState(true);

  // Measurement tool: points are stored in payload millimetre coordinates
  const [measureMode, setMeasureMode] = useState(false);
  const [measurePoints, setMeasurePoints] = useState<MeasurePoint[]>([]);
  const measureModeRef = useRef(false);
  measureModeRef.current = measureMode;
  const measureGroupRef = useRef<THREE.Group | null>(null);
  const modelLocalGroupRef = useRef<THREE.Group | null>(null);

  const clearMeasurement = () => setMeasurePoints([]);

  const toggleMeasureMode = () => {
    setMeasureMode((on) => {
      if (on) setMeasurePoints([]);
      return !on;
    });
  };
  const [showJointMarkers, setShowJointMarkers] = useState(true);
  const [hiddenComponents, setHiddenComponents] = useState<Record<string, boolean>>({});
  const [viewPreset, setViewPreset] = useState<ViewPreset>('Iso');

  // Toolpath-specific filter controls
  const [showRapid, setShowRapid] = useState(true);
  const [showCut, setShowCut] = useState(true);
  const [toolFilter, setToolFilter] = useState<string>('ALL');
  const [segmentFilter, setSegmentFilter] = useState<string>('ALL');

  const toolpathMovements = useMemo(
    () => (payload.kind === 'toolpath_3d' && payload.movements ? payload.movements : []),
    [payload]
  );

  const modeOptions = useMemo(() => getAvailableSimulationModes(payload), [payload]);

  // Ref holds real-time 60fps simulation state; hudState throttles UI updates
  const simStateRef = useRef<SimulationEngineState>(createInitialSimulationState(payload));
  const [simHud, setSimHud] = useState<SimulationEngineState>(() => createInitialSimulationState(payload));

  const syncHudFromRef = () => {
    setSimHud({ ...simStateRef.current });
  };

  // Reset simulation state cleanly whenever payload changes
  useEffect(() => {
    const initial = createInitialSimulationState(payload);
    simStateRef.current = initial;
    setSimHud(initial);
  }, [payload]);

  // Sync visibility without rebuilding WebGL context
  useEffect(() => {
    if (rootGroupRef.current) {
      rootGroupRef.current.visible = modelVisible;
    }
  }, [modelVisible]);

  useEffect(() => {
    for (const item of componentMeshesRef.current) {
      item.mesh.visible = !hiddenComponents[item.name];
    }
  }, [hiddenComponents]);

  useEffect(() => {
    if (jointMarkersGroupRef.current) {
      jointMarkersGroupRef.current.visible = showJointMarkers;
    }
  }, [showJointMarkers]);

  // Jump to selected movement index from external G-code inspector
  useEffect(() => {
    if (
      payload.kind === 'toolpath_3d' &&
      selectedMovementIndex !== null &&
      selectedMovementIndex >= 0 &&
      selectedMovementIndex < toolpathMovements.length
    ) {
      const maxIdx = Math.max(1, toolpathMovements.length - 1);
      const progress = selectedMovementIndex / maxIdx;
      simStateRef.current = {
        ...simStateRef.current,
        playbackState: 'paused',
        currentStepIndex: selectedMovementIndex,
        progress,
        elapsedSeconds: Number((progress * simStateRef.current.totalDurationSeconds).toFixed(2)),
      };
      syncHudFromRef();
    }
  }, [selectedMovementIndex, payload.kind, toolpathMovements.length]);

  const activeMovement =
    payload.kind === 'toolpath_3d' && toolpathMovements.length > 0
      ? toolpathMovements[Math.min(simHud.currentStepIndex, toolpathMovements.length - 1)]
      : null;

  const dimensionAnchors = useMemo<DimensionAnchor[]>(() => {
    if (!shaftSections || shaftSections.length === 0 || payload.kind !== 'mesh') return [];
    return computeAnchors(shaftSections, payload.boundingBox.min[0]);
  }, [shaftSections, payload]);
  anchorsRef.current = dimensionAnchors;

  const fitView = () => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const { center, radius } = modelBoundsRef.current;
    const dir = cam.position.clone().sub(ctrl.target);
    if (dir.lengthSq() < 1e-9) dir.set(1, 0.7, 1);
    dir.normalize().multiplyScalar(Math.max(radius * 2.4, 20));
    cam.position.copy(center).add(dir);
    ctrl.target.copy(center);
    ctrl.update();
    preservedCameraRef.current = { position: cam.position.clone(), target: ctrl.target.clone() };
  };

  const resetView = () => {
    applyView('Iso');
  };

  const toggleOrthographic = () => {
    const renderer = rendererRef.current;
    const persp = perspCameraRef.current;
    const ortho = orthoCameraRef.current;
    const ctrl = controlsRef.current;
    if (!renderer || !persp || !ortho || !ctrl) return;
    const target = ctrl.target.clone();
    const nextOrtho = !orthographic;
    const from = nextOrtho ? persp : ortho;
    const to = nextOrtho ? ortho : persp;
    to.position.copy(from.position);
    to.quaternion.copy(from.quaternion);
    to.up.copy(from.up);
    if (nextOrtho) {
      const { radius } = modelBoundsRef.current;
      const container = mountRef.current;
      const aspect = container && container.clientHeight > 0 ? container.clientWidth / container.clientHeight : 1.6;
      const halfH = Math.max(radius * 1.15, 10);
      ortho.left = -halfH * aspect;
      ortho.right = halfH * aspect;
      ortho.top = halfH;
      ortho.bottom = -halfH;
      ortho.near = -10000;
      ortho.far = 100000;
      ortho.zoom = 1;
      ortho.updateProjectionMatrix();
    }
    ctrl.dispose();
    const next = new OrbitControls(to, renderer.domElement);
    next.enableDamping = true;
    next.target.copy(target);
    next.update();
    controlsRef.current = next;
    cameraRef.current = to;
    preservedCameraRef.current = { position: to.position.clone(), target: next.target.clone() };
    setOrthographic(nextOrtho);
  };

  const applyView = (preset: ViewPreset) => {
    setViewPreset(preset);
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;
    const { center, radius } = modelBoundsRef.current;
    const dist = Math.max(radius * 2.4, 20);
    if (preset === 'Iso') cam.position.set(center.x + dist * 0.7, center.y + dist * 0.6, center.z + dist * 0.7);
    if (preset === 'Front') cam.position.set(center.x, center.y, center.z + dist);
    if (preset === 'Back') cam.position.set(center.x, center.y, center.z - dist);
    if (preset === 'Top') cam.position.set(center.x, center.y + dist, center.z + 0.01);
    if (preset === 'Bottom') cam.position.set(center.x, center.y - dist, center.z + 0.01);
    if (preset === 'Left') cam.position.set(center.x - dist, center.y, center.z);
    if (preset === 'Right') cam.position.set(center.x + dist, center.y, center.z);
    ctrl.target.copy(center);
    ctrl.update();
    preservedCameraRef.current = { position: cam.position.clone(), target: ctrl.target.clone() };
  };

  // Simulation playback actions
  const handlePlayOrResume = () => {
    const cur = simStateRef.current;
    if (cur.playbackState === 'playing') {
      simStateRef.current = pauseSimulation(cur);
    } else if (cur.playbackState === 'paused') {
      simStateRef.current = resumeSimulation(cur);
    } else {
      simStateRef.current = playSimulation(cur);
    }
    syncHudFromRef();
  };

  const handleStep = () => {
    const next = stepSimulation(simStateRef.current, 1);
    simStateRef.current = next;
    syncHudFromRef();
    if (payload.kind === 'toolpath_3d') {
      onSelectMovementIndex?.(next.currentStepIndex);
    }
  };

  const handleReset = () => {
    const next = resetSimulation(simStateRef.current);
    simStateRef.current = next;
    syncHudFromRef();
    if (payload.kind === 'toolpath_3d') {
      onSelectMovementIndex?.(0);
    }
  };

  const handleSpeedChange = (speed: number) => {
    simStateRef.current = setSimulationSpeed(simStateRef.current, speed);
    syncHudFromRef();
  };

  const handleToggleLoop = () => {
    simStateRef.current = toggleSimulationLoop(simStateRef.current);
    syncHudFromRef();
  };

  const handleModeChange = (mode: SimulationMode) => {
    const currentSpeed = simStateRef.current.speed;
    const currentLoop = simStateRef.current.loop;
    const next = createInitialSimulationState(payload, mode);
    simStateRef.current = { ...next, speed: currentSpeed, loop: currentLoop };
    syncHudFromRef();
  };

  const handleSeek = (progress01: number) => {
    simStateRef.current = seekSimulation(simStateRef.current, progress01);
    syncHudFromRef();
    if (payload.kind === 'toolpath_3d') {
      onSelectMovementIndex?.(simStateRef.current.currentStepIndex);
    }
  };

  const toggleComponentVisibility = (name: string) => {
    setHiddenComponents((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  // Main Three.js scene setup + single requestAnimationFrame loop
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 640;
    const height = container.clientHeight || 360;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#F8FAFC');

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100000);
    perspCameraRef.current = camera;
    const orthoCamera = new THREE.OrthographicCamera(-50, 50, 50, -50, -10000, 100000);
    orthoCameraRef.current = orthoCamera;
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    rendererRef.current = renderer;
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controlsRef.current = controls;

    scene.add(new THREE.AmbientLight('#ffffff', 0.65));
    const dirLight = new THREE.DirectionalLight('#ffffff', 0.9);
    dirLight.position.set(1, 2, 1.5);
    scene.add(dirLight);
    const backLight = new THREE.DirectionalLight('#93C5FD', 0.4);
    backLight.position.set(-1, -1, -1);
    scene.add(backLight);

    const rootGroup = new THREE.Group();
    rootGroup.visible = modelVisible;
    rootGroupRef.current = rootGroup;
    scene.add(rootGroup);

    const bbox = payload.boundingBox;
    const center = new THREE.Vector3(bbox.center[0], bbox.center[1], bbox.center[2]);
    const diag = Math.max(
      Math.sqrt(bbox.dimensions[0] ** 2 + bbox.dimensions[1] ** 2 + bbox.dimensions[2] ** 2),
      5
    );
    const radius = Math.max(diag * 0.5, 5);
    modelBoundsRef.current = { center, radius };

    // Pivot group sits at model center so rotations/linear moves stay centered
    const pivotGroup = new THREE.Group();
    pivotGroup.position.copy(center);
    pivotGroupRef.current = pivotGroup;
    rootGroup.add(pivotGroup);

    const modelLocalGroup = new THREE.Group();
    modelLocalGroup.position.set(-center.x, -center.y, -center.z);
    pivotGroup.add(modelLocalGroup);
    modelLocalGroupRef.current = modelLocalGroup;

    // Measurement markers live in model-local (payload mm) space so they
    // track the model through any pivot pose.
    const measureGroup = new THREE.Group();
    measureGroup.name = 'measurement-markers';
    modelLocalGroup.add(measureGroup);
    measureGroupRef.current = measureGroup;

    const grid = new THREE.GridHelper(Math.max(diag * 2, 50), 16, '#94A3B8', '#CBD5E1');
    grid.position.set(center.x, bbox.min[1], center.z);
    gridRef.current = grid;
    scene.add(grid);

    const axes = new THREE.AxesHelper(Math.max(radius * 0.9, 10));
    axes.position.copy(center);
    axesRef.current = axes;
    scene.add(axes);

    const highlightGroup = new THREE.Group();
    highlightGroup.name = 'section-highlight';
    modelLocalGroup.add(highlightGroup);
    highlightGroupRef.current = highlightGroup;

    const disposableGeometries: THREE.BufferGeometry[] = [];
    const disposableMaterials: THREE.Material[] = [];
    componentMeshesRef.current = [];
    toolAssemblyRef.current = null;
    stockMeshRef.current = null;

    if (payload.kind === 'mesh') {
      if (payload.positions && payload.positions.length >= 9) {
        if (payload.components && payload.components.length > 1) {
          const palette = ['#60A5FA', '#34D399', '#FBBF24', '#F472B6', '#A78BFA'];
          payload.components.forEach((comp, idx) => {
            const subGeom = new THREE.BufferGeometry();
            const start = comp.triangleStart * 9;
            const end = start + comp.triangleCount * 9;
            const slice = payload.positions.slice(start, end);
            subGeom.setAttribute('position', new THREE.Float32BufferAttribute(slice, 3));
            subGeom.computeVertexNormals();
            subGeom.computeBoundingBox();

            const compCenter = new THREE.Vector3();
            subGeom.boundingBox?.getCenter(compCenter);

            const isSel = selectedComponent === comp.name;
            const mat = new THREE.MeshStandardMaterial({
              color: isSel ? '#F59E0B' : palette[idx % palette.length],
              metalness: 0.35,
              roughness: 0.45,
              wireframe,
              side: THREE.DoubleSide,
            });
            disposableGeometries.push(subGeom);
            disposableMaterials.push(mat);

            const mesh = new THREE.Mesh(subGeom, mat);
            mesh.name = comp.name;

            const compPivot = new THREE.Group();
            compPivot.name = `${comp.name}_pivot`;
            if (kinematicsConfig) {
              // Kinematics solver computes world transforms relative to assembly origin
              compPivot.position.set(0, 0, 0);
              mesh.position.set(0, 0, 0);
            } else {
              const kinSpec = componentKinematics?.find((k) => k.name === comp.name);
              const pivotPt = kinSpec ? kinSpec.axisCenter : [compCenter.x, compCenter.y, compCenter.z];
              compPivot.position.set(pivotPt[0], pivotPt[1], pivotPt[2]);
              mesh.position.set(-pivotPt[0], -pivotPt[1], -pivotPt[2]);
            }
            compPivot.add(mesh);

            modelLocalGroup.add(compPivot);
            componentMeshesRef.current.push({
              name: comp.name,
              mesh: compPivot,
              centroid: [compCenter.x, compCenter.y, compCenter.z],
            });
          });
        } else {
          const geom = new THREE.BufferGeometry();
          geom.setAttribute('position', new THREE.Float32BufferAttribute(payload.positions, 3));
          if (payload.normals && payload.normals.length === payload.positions.length) {
            geom.setAttribute('normal', new THREE.Float32BufferAttribute(payload.normals, 3));
          } else {
            geom.computeVertexNormals();
          }
          const mat = new THREE.MeshStandardMaterial({
            color: payload.edgePositions ? '#3B82F6' : '#64748B',
            metalness: 0.45,
            roughness: 0.38,
            transparent: Boolean(payload.edgePositions),
            opacity: payload.edgePositions ? 0.25 : 1.0,
            wireframe,
            side: THREE.DoubleSide,
          });
          disposableGeometries.push(geom);
          disposableMaterials.push(mat);
          modelLocalGroup.add(new THREE.Mesh(geom, mat));
        }
      }

      if (payload.edgePositions && payload.edgePositions.length >= 6) {
        const edgeGeom = new THREE.BufferGeometry();
        edgeGeom.setAttribute('position', new THREE.Float32BufferAttribute(payload.edgePositions, 3));
        const edgeMat = new THREE.LineBasicMaterial({ color: '#38BDF8' });
        disposableGeometries.push(edgeGeom);
        disposableMaterials.push(edgeMat);
        modelLocalGroup.add(new THREE.LineSegments(edgeGeom, edgeMat));
      }

      if (
        highlightedFaceIndices.length > 0 &&
        payload.faceTriangleRanges &&
        payload.faceTriangleRanges.length > 0
      ) {
        const faceSet = new Set(highlightedFaceIndices);
        const hiPositions: number[] = [];
        for (const r of payload.faceTriangleRanges) {
          if (!faceSet.has(r.faceIndex) || r.triangleCount <= 0) continue;
          const start = r.triangleStart * 9;
          const end = start + r.triangleCount * 9;
          for (let i = start; i < end && i < payload.positions.length; i++) {
            hiPositions.push(payload.positions[i]);
          }
        }
        if (hiPositions.length >= 9) {
          const hiGeom = new THREE.BufferGeometry();
          hiGeom.setAttribute('position', new THREE.Float32BufferAttribute(hiPositions, 3));
          hiGeom.computeVertexNormals();
          const hiMat = new THREE.MeshStandardMaterial({
            color: highlightColor,
            emissive: highlightColor,
            emissiveIntensity: 0.45,
            metalness: 0.25,
            roughness: 0.3,
            transparent: true,
            opacity: 0.88,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
            side: THREE.DoubleSide,
          });
          disposableGeometries.push(hiGeom);
          disposableMaterials.push(hiMat);
          modelLocalGroup.add(new THREE.Mesh(hiGeom, hiMat));
        }
      }

      // Render joint origin markers and axis arrows when kinematicsConfig is provided
      if (kinematicsConfig && kinematicsConfig.joints.length > 0) {
        const jGroup = new THREE.Group();
        jGroup.visible = showJointMarkers;
        jointMarkersGroupRef.current = jGroup;
        const markerRadius = Math.max(radius * 0.028, 2.2);
        const arrowLen = Math.max(radius * 0.28, 22);

        for (const j of kinematicsConfig.joints) {
          const color =
            j.type === 'revolute'
              ? '#F43F5E'
              : j.type === 'prismatic'
                ? '#10B981'
                : j.type === 'gear_coupling'
                  ? '#F59E0B'
                  : '#94A3B8';
          const sphereGeom = new THREE.SphereGeometry(markerRadius, 12, 12);
          const sphereMat = new THREE.MeshBasicMaterial({ color });
          disposableGeometries.push(sphereGeom);
          disposableMaterials.push(sphereMat);
          const marker = new THREE.Mesh(sphereGeom, sphereMat);
          marker.position.set(j.origin[0], j.origin[1], j.origin[2]);
          jGroup.add(marker);

          if (j.type === 'revolute' || j.type === 'prismatic') {
            const dir = new THREE.Vector3(j.axis[0], j.axis[1], j.axis[2]);
            if (dir.length() > 1e-5) {
              dir.normalize();
              const arrow = new THREE.ArrowHelper(
                dir,
                new THREE.Vector3(j.origin[0], j.origin[1], j.origin[2]),
                arrowLen,
                color,
                arrowLen * 0.22,
                arrowLen * 0.1
              );
              jGroup.add(arrow);
            }
          }
        }
        modelLocalGroup.add(jGroup);
      } else {
        jointMarkersGroupRef.current = null;
      }
    } else if (payload.kind === 'toolpath_3d') {
      if (overlayMeshPayload && overlayMeshPayload.positions.length >= 9) {
        const og = new THREE.BufferGeometry();
        og.setAttribute('position', new THREE.Float32BufferAttribute(overlayMeshPayload.positions, 3));
        og.computeVertexNormals();
        const om = new THREE.MeshStandardMaterial({
          color: '#64748B',
          transparent: true,
          opacity: 0.22,
          side: THREE.DoubleSide,
        });
        disposableGeometries.push(og);
        disposableMaterials.push(om);
        modelLocalGroup.add(new THREE.Mesh(og, om));
      }

      // Translucent workpiece stock envelope showing progressive removal during playback
      const stockGeom = new THREE.BoxGeometry(
        Math.max(bbox.dimensions[0], 10),
        Math.max(bbox.dimensions[1], 4),
        Math.max(bbox.dimensions[2], 10)
      );
      const stockMat = new THREE.MeshStandardMaterial({
        color: '#475569',
        transparent: true,
        opacity: 0.16,
        wireframe: false,
      });
      disposableGeometries.push(stockGeom);
      disposableMaterials.push(stockMat);
      const stockMesh = new THREE.Mesh(stockGeom, stockMat);
      stockMesh.position.copy(center);
      stockMeshRef.current = stockMesh;
      modelLocalGroup.add(stockMesh);

      if (toolpathMovements.length > 0) {
        const rapidPts: number[] = [];
        const cutPts: number[] = [];

        for (let i = 0; i < toolpathMovements.length; i++) {
          const mv = toolpathMovements[i];
          if (toolFilter !== 'ALL' && mv.activeTool !== toolFilter) continue;
          if (segmentFilter !== 'ALL' && String(mv.operationSegmentIndex) !== segmentFilter) continue;
          if (mv.sampledPoints.length < 6) continue;
          if (mv.classification === 'non_cutting' && !showRapid) continue;
          if (mv.classification === 'cutting' && !showCut) continue;

          const target = mv.classification === 'cutting' ? cutPts : rapidPts;
          for (let p = 0; p + 5 < mv.sampledPoints.length; p += 3) {
            target.push(
              mv.sampledPoints[p],
              mv.sampledPoints[p + 1],
              mv.sampledPoints[p + 2],
              mv.sampledPoints[p + 3],
              mv.sampledPoints[p + 4],
              mv.sampledPoints[p + 5]
            );
          }
        }

        if (rapidPts.length >= 6) {
          const rg = new THREE.BufferGeometry();
          rg.setAttribute('position', new THREE.Float32BufferAttribute(rapidPts, 3));
          const rm = new THREE.LineBasicMaterial({ color: '#F59E0B' });
          disposableGeometries.push(rg);
          disposableMaterials.push(rm);
          modelLocalGroup.add(new THREE.LineSegments(rg, rm));
        }
        if (cutPts.length >= 6) {
          const cg = new THREE.BufferGeometry();
          cg.setAttribute('position', new THREE.Float32BufferAttribute(cutPts, 3));
          const cm = new THREE.LineBasicMaterial({ color: '#10B981' });
          disposableGeometries.push(cg);
          disposableMaterials.push(cm);
          modelLocalGroup.add(new THREE.LineSegments(cg, cm));
        }

        // Cutter + Holder 3D Assembly that moves smoothly along the G-code path
        const toolGroup = new THREE.Group();
        const cutterRadius = Math.max(radius * 0.032, 1.8);
        const cutterHeight = cutterRadius * 4.5;
        const cutterGeom = new THREE.CylinderGeometry(cutterRadius, cutterRadius, cutterHeight, 16);
        const cutterMat = new THREE.MeshStandardMaterial({
          color: '#38BDF8',
          emissive: '#0284C7',
          emissiveIntensity: 0.4,
          metalness: 0.7,
          roughness: 0.25,
        });
        const cutterMesh = new THREE.Mesh(cutterGeom, cutterMat);
        cutterMesh.position.y = cutterHeight * 0.5;

        const holderGeom = new THREE.CylinderGeometry(cutterRadius * 2.1, cutterRadius * 1.4, cutterHeight * 0.9, 16);
        const holderMat = new THREE.MeshStandardMaterial({
          color: '#CBD5E1',
          metalness: 0.8,
          roughness: 0.3,
        });
        const holderMesh = new THREE.Mesh(holderGeom, holderMat);
        holderMesh.position.y = cutterHeight + cutterHeight * 0.45;

        disposableGeometries.push(cutterGeom, holderGeom);
        disposableMaterials.push(cutterMat, holderMat);

        toolGroup.add(cutterMesh);
        toolGroup.add(holderMesh);
        const firstPos = toolpathMovements[0].startPosition;
        toolGroup.position.set(firstPos[0], firstPos[1], firstPos[2]);
        toolAssemblyRef.current = toolGroup;
        modelLocalGroup.add(toolGroup);
      } else {
        if (showRapid && payload.rapidSegments.length >= 6) {
          const rg = new THREE.BufferGeometry();
          rg.setAttribute('position', new THREE.Float32BufferAttribute(payload.rapidSegments, 3));
          const rm = new THREE.LineBasicMaterial({ color: '#F59E0B' });
          disposableGeometries.push(rg);
          disposableMaterials.push(rm);
          modelLocalGroup.add(new THREE.LineSegments(rg, rm));
        }
        if (showCut && payload.cutSegments.length >= 6) {
          const cg = new THREE.BufferGeometry();
          cg.setAttribute('position', new THREE.Float32BufferAttribute(payload.cutSegments, 3));
          const cm = new THREE.LineBasicMaterial({ color: '#10B981' });
          disposableGeometries.push(cg);
          disposableMaterials.push(cm);
          modelLocalGroup.add(new THREE.LineSegments(cg, cm));
        }
      }
    }

    const dist = Math.max(radius * 2.4, 20);
    const preserved = preservedCameraRef.current;
    if (preserved) {
      // Regeneration during editing: keep the user's viewpoint (no camera jump).
      camera.position.copy(preserved.position);
      orthoCamera.position.copy(preserved.position);
      controls.target.copy(preserved.target);
    } else {
      camera.position.set(center.x + dist * 0.7, center.y + dist * 0.6, center.z + dist * 0.7);
      controls.target.copy(center);
    }
    controls.update();

    // Measurement picking: a pointer press+release with < 5px movement is a
    // pick; larger movement is an orbit drag and never places a point.
    const raycaster = new THREE.Raycaster();
    let pointerDownPos: { x: number; y: number } | null = null;

    const recordCameraState = () => {
      if (!cameraRef.current) return;
      preservedCameraRef.current = {
        position: cameraRef.current.position.clone(),
        target: controls.target.clone(),
      };
    };
    controls.addEventListener('end', recordCameraState);

    const handlePointerDown = (event: PointerEvent) => {
      pointerDownPos = { x: event.clientX, y: event.clientY };
    };

    const handlePointerUp = (event: PointerEvent) => {
      const down = pointerDownPos;
      pointerDownPos = null;
      if (!down || (!measureModeRef.current && !selectModeRef.current)) return;
      const movedPx = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      if (movedPx >= 5) return;

      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(ndc, cameraRef.current ?? camera);

      const pickTargets: THREE.Object3D[] = [];
      rootGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          let node: THREE.Object3D | null = obj;
          let isMarker = false;
          while (node) {
            if (node === measureGroup) {
              isMarker = true;
              break;
            }
            node = node.parent;
          }
          if (!isMarker) pickTargets.push(obj);
        }
      });
      const intersections = raycaster.intersectObjects(pickTargets, false);
      if (intersections.length === 0) return;

      // Convert the world-space hit back to payload millimetre coordinates
      const local = modelLocalGroup.worldToLocal(intersections[0].point.clone());
      if (measureModeRef.current) {
        const point: MeasurePoint = { x: local.x, y: local.y, z: local.z };
        setMeasurePoints((prev) => (prev.length >= 2 ? [point] : [...prev, point]));
        return;
      }
      // Section selection: map the axial hit coordinate to a section range
      const sections = shaftSectionsRef.current;
      if (sections && sections.length > 0 && onSelectSectionRef.current) {
        const idx = axialToSectionIndex(sections, local.x - bbox.min[0]);
        onSelectSectionRef.current(idx);
      }
    };

    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('pointerup', handlePointerUp);

    let animId = 0;
    let lastTimeMs = performance.now();
    let lastHudSyncMs = 0;

    const animate = (nowMs: number) => {
      animId = requestAnimationFrame(animate);
      const dt = Math.min(0.1, Math.max(0, (nowMs - lastTimeMs) / 1000));
      lastTimeMs = nowMs;

      const prevState = simStateRef.current;
      if (prevState.playbackState === 'playing') {
        const nextState = advanceSimulationTick(prevState, dt);
        simStateRef.current = nextState;
        if (nowMs - lastHudSyncMs >= 80 || nextState.playbackState !== prevState.playbackState) {
          lastHudSyncMs = nowMs;
          setSimHud(nextState);
          if (kinematicsConfig && payload.kind === 'mesh' && payload.components) {
            const kRes = solveAssemblyKinematicsAtTime(
              kinematicsConfig,
              nextState.elapsedSeconds,
              payload.components.map((c) => c.name)
            );
            if (kRes.valid) onKinematicsRuntimeUpdate?.(kRes.jointStates);
          }
        }
      }

      if (
        kinematicsConfig &&
        simStateRef.current.mode === 'assembly_movement' &&
        payload.kind === 'mesh' &&
        payload.components &&
        payload.components.length > 1
      ) {
        const kRes = solveAssemblyKinematicsAtTime(
          kinematicsConfig,
          simStateRef.current.elapsedSeconds,
          payload.components.map((c) => c.name)
        );
        if (kRes.valid) {
          for (const item of componentMeshesRef.current) {
            const tf = kRes.componentTransforms[item.name];
            if (tf) {
              item.mesh.position.set(tf.position[0], tf.position[1], tf.position[2]);
              item.mesh.quaternion.set(tf.quaternion[0], tf.quaternion[1], tf.quaternion[2], tf.quaternion[3]);
            }
          }
        }
      } else {
        // Apply current pose directly to Three.js objects (zero React re-renders per frame)
        const pose = computeSimulationFramePose(
          simStateRef.current,
          payload,
          componentMeshesRef.current.map((c) => ({ name: c.name, centroid: c.centroid })),
          componentKinematics
        );

        if (pivotGroupRef.current) {
          pivotGroupRef.current.rotation.y = pose.rootRotationY;
          pivotGroupRef.current.position.set(
            center.x + pose.rootOffset[0],
            center.y + pose.rootOffset[1],
            center.z + pose.rootOffset[2]
          );
        }

        if (pose.componentDeltas.length > 0) {
          for (const item of componentMeshesRef.current) {
            const delta = pose.componentDeltas.find((d) => d.name === item.name);
            const kinSpec = componentKinematics?.find((k) => k.name === item.name);
            const basePos = kinSpec ? kinSpec.axisCenter : item.centroid;
            if (delta) {
              item.mesh.position.set(
                basePos[0] + delta.offset[0],
                basePos[1] + delta.offset[1],
                basePos[2] + delta.offset[2]
              );
              item.mesh.rotation.set(delta.rotationX, delta.rotationY, delta.rotationZ);
            }
          }
        } else {
          for (const item of componentMeshesRef.current) {
            const kinSpec = componentKinematics?.find((k) => k.name === item.name);
            const basePos = kinSpec ? kinSpec.axisCenter : item.centroid;
            item.mesh.position.set(basePos[0], basePos[1], basePos[2]);
            item.mesh.rotation.set(0, 0, 0);
          }
        }

        if (toolAssemblyRef.current && pose.interpolatedToolPosition) {
          toolAssemblyRef.current.position.set(
            pose.interpolatedToolPosition[0],
            pose.interpolatedToolPosition[1],
            pose.interpolatedToolPosition[2]
          );
        }

        if (stockMeshRef.current) {
          const stockMat = stockMeshRef.current.material as THREE.MeshStandardMaterial;
          stockMat.opacity = Math.max(0.04, 0.2 - pose.stockRemovalFraction * 0.14);
        }
      }

      controlsRef.current?.update();
      const activeCam = cameraRef.current ?? camera;
      renderer.render(scene, activeCam);

      // Project dimension label anchors to screen space (imperative DOM
      // updates; no React re-render per frame).
      const anchors = anchorsRef.current;
      if (anchors.length > 0) {
        const rect = renderer.domElement.getBoundingClientRect();
        const axisY = (bbox.min[1] + bbox.max[1]) / 2;
        const axisZ = (bbox.min[2] + bbox.max[2]) / 2;
        const camForward = new THREE.Vector3();
        activeCam.getWorldDirection(camForward);
        anchors.forEach((anchor, i) => {
          const el = labelElsRef.current[i];
          if (!el) return;
          if (!showDimensionsRef.current) {
            el.style.display = 'none';
            return;
          }
          const world = modelLocalGroup.localToWorld(
            new THREE.Vector3(anchor.position.x, axisY + anchor.position.y, axisZ + anchor.position.z)
          );
          const toPoint = world.clone().sub(activeCam.position);
          const projected = world.clone().project(activeCam);
          const behind = toPoint.dot(camForward) <= 0 || projected.z > 1 || projected.z < -1;
          if (behind) {
            el.style.display = 'none';
            return;
          }
          const px = (projected.x * 0.5 + 0.5) * rect.width;
          const py = (-projected.y * 0.5 + 0.5) * rect.height;
          el.style.display = 'block';
          el.style.transform = `translate(-50%, -50%) translate(${px.toFixed(1)}px, ${py.toFixed(1)}px)`;
        });
      }
    };

    animId = requestAnimationFrame(animate);

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 640;
      const h = container.clientHeight || 360;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      const aspect = w / h;
      const halfH = (orthoCamera.top - orthoCamera.bottom) / 2 || 50;
      orthoCamera.left = -halfH * aspect;
      orthoCamera.right = halfH * aspect;
      orthoCamera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      cancelAnimationFrame(animId);
      disposableGeometries.forEach((g) => g.dispose());
      disposableMaterials.forEach((m) => m.dispose());
      controlsRef.current?.dispose();
      renderer.dispose();
    };
  }, [
    payload,
    wireframe,
    selectedComponent,
    highlightedFaceIndices,
    highlightColor,
    overlayMeshPayload,
    showRapid,
    showCut,
    toolFilter,
    segmentFilter,
    toolpathMovements,
    kinematicsConfig,
  ]);

  // Grid / axes visibility
  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid;
  }, [showGrid, payload]);
  useEffect(() => {
    if (axesRef.current) axesRef.current.visible = showAxes;
  }, [showAxes, payload]);

  // Selected-section highlight: translucent cylinder over the section span
  useEffect(() => {
    const group = highlightGroupRef.current;
    if (!group) return;
    while (group.children.length > 0) {
      const child = group.children[0] as THREE.Mesh;
      group.remove(child);
      child.geometry?.dispose();
      const mat = child.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    }
    if (selectedSectionIndex === null || !shaftSections || payload.kind !== 'mesh') return;
    const ranges = computeSectionRanges(shaftSections);
    const r = ranges[selectedSectionIndex];
    if (!r || r.lengthMm <= 0 || r.diameterMm <= 0) return;
    const bbox = payload.boundingBox;
    const axisY = (bbox.min[1] + bbox.max[1]) / 2;
    const axisZ = (bbox.min[2] + bbox.max[2]) / 2;
    const geom = new THREE.CylinderGeometry(r.radiusMm * 1.03, r.radiusMm * 1.03, r.lengthMm, 40, 1, true);
    geom.rotateZ(Math.PI / 2); // cylinder Y axis -> shaft X axis
    const mesh = new THREE.Mesh(
      geom,
      new THREE.MeshBasicMaterial({
        color: '#F59E0B',
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    mesh.position.set(bbox.min[0] + r.midMm, axisY, axisZ);
    mesh.renderOrder = 500;
    group.add(mesh);
  }, [selectedSectionIndex, shaftSections, payload]);

  // Draw measurement markers + connecting line whenever picked points change
  useEffect(() => {
    const group = measureGroupRef.current;
    if (!group) return;
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    }
    if (measurePoints.length === 0) return;

    const markerRadius = Math.max(modelBoundsRef.current.radius * 0.02, 0.8);
    const colors = ['#38BDF8', '#F59E0B'];
    measurePoints.forEach((p, i) => {
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(markerRadius, 16, 16),
        new THREE.MeshBasicMaterial({ color: colors[i] || '#F59E0B', depthTest: false })
      );
      marker.renderOrder = 999;
      marker.position.set(p.x, p.y, p.z);
      group.add(marker);
    });

    if (measurePoints.length === 2) {
      const [a, b] = measurePoints;
      const lineGeom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(a.x, a.y, a.z),
        new THREE.Vector3(b.x, b.y, b.z),
      ]);
      const line = new THREE.Line(
        lineGeom,
        new THREE.LineBasicMaterial({ color: '#F59E0B', depthTest: false })
      );
      line.renderOrder = 998;
      group.add(line);
    }
  }, [measurePoints, payload]);

  const measureResult =
    measurePoints.length === 2 ? measurementDelta(measurePoints[0], measurePoints[1]) : null;

  const stateBadgeClass =
    simHud.playbackState === 'playing'
      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
      : simHud.playbackState === 'paused'
        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
        : simHud.playbackState === 'completed'
          ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
          : 'bg-slate-700/60 text-slate-300 border-slate-600';

  return (
    <div className="rounded-[10px] border border-[#1E2D45] bg-[#0F172A] overflow-hidden flex flex-col">
      <div className="px-3 py-2 bg-[#162236] border-b border-[#1E2D45] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-white">
        <div className="flex items-center gap-2">
          <Box size={14} className="text-[#38BDF8]" />
          <span className="font-bold">{filename}</span>
          <span className="px-1.5 py-0.5 rounded bg-[#1E293B] text-[#94A3B8] text-[10px]">
            {payload.kind === 'toolpath_3d' ? '3D Toolpath (Yellow=Rapid, Green=Cut)' : `3D Geometry (${payload.units})`}
          </span>
          {payload.kind === 'mesh' && highlightedFaceIndices.length > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-[#F59E0B]/20 border border-[#F59E0B]/40 text-[#FBBF24] text-[10px]">
              {payload.faceTriangleRanges && payload.faceTriangleRanges.length > 0
                ? `Highlighting ${highlightedFaceIndices.length} B-rep face(s)`
                : 'Face highlight unavailable (mesh format)'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {(['Iso', 'Front', 'Back', 'Top', 'Bottom', 'Left', 'Right'] as ViewPreset[]).map((v) => (
            <button
              key={v}
              onClick={() => applyView(v)}
              className={`px-2 py-0.5 rounded text-[10px] ${
                viewPreset === v ? 'bg-[#2563EB] text-white' : 'bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155]'
              }`}
            >
              {v}
            </button>
          ))}
          <button
            onClick={fitView}
            className="px-2 py-0.5 rounded text-[10px] bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155] flex items-center gap-1"
            title="Fit Model to View"
          >
            <Maximize2 size={11} /> Fit
          </button>
          <button
            type="button"
            data-testid="view-reset"
            onClick={resetView}
            className="px-2 py-0.5 rounded text-[10px] bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155] flex items-center gap-1"
            title="Reset camera to isometric view"
          >
            <RotateCcw size={11} /> Reset
          </button>
          <button
            type="button"
            data-testid="view-ortho-toggle"
            onClick={toggleOrthographic}
            className={`px-2 py-0.5 rounded text-[10px] ${orthographic ? 'bg-[#2563EB] text-white' : 'bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155]'}`}
            title="Toggle perspective / orthographic camera"
          >
            {orthographic ? 'Orthographic' : 'Perspective'}
          </button>
          <button
            type="button"
            data-testid="view-grid-toggle"
            onClick={() => setShowGrid((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10px] ${showGrid ? 'bg-[#2563EB] text-white' : 'bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155]'}`}
          >
            Grid
          </button>
          <button
            type="button"
            data-testid="view-axes-toggle"
            onClick={() => setShowAxes((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10px] ${showAxes ? 'bg-[#2563EB] text-white' : 'bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155]'}`}
          >
            Axes
          </button>
          {shaftSections && shaftSections.length > 0 && (
            <>
              <button
                type="button"
                data-testid="view-dimensions-toggle"
                onClick={() => setShowDimensions((v) => !v)}
                className={`px-2 py-0.5 rounded text-[10px] ${showDimensions ? 'bg-[#2563EB] text-white' : 'bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155]'}`}
              >
                Dimensions
              </button>
              <button
                type="button"
                data-testid="view-select-toggle"
                onClick={() => setSelectMode((v) => !v)}
                className={`px-2 py-0.5 rounded text-[10px] ${selectMode ? 'bg-[#F59E0B] text-[#0F172A] font-bold' : 'bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155]'}`}
                title="Click a shaft section in the viewport to select it"
              >
                Select
              </button>
            </>
          )}
          {payload.kind === 'mesh' && (
            <button
              onClick={() => setWireframe((w) => !w)}
              className={`px-2 py-0.5 rounded text-[10px] ${wireframe ? 'bg-[#2563EB] text-white' : 'bg-[#1E293B] text-[#CBD5E1]'}`}
            >
              Wireframe
            </button>
          )}
          {payload.kind === 'mesh' && kinematicsConfig && kinematicsConfig.joints.length > 0 && (
            <button
              onClick={() => setShowJointMarkers((v) => !v)}
              className={`px-2 py-0.5 rounded text-[10px] ${showJointMarkers ? 'bg-rose-600 text-white' : 'bg-[#1E293B] text-[#CBD5E1]'}`}
              title="Toggle joint origin markers and axes"
            >
              Joints: {showJointMarkers ? 'ON' : 'OFF'}
            </button>
          )}
          <button
            onClick={() => setModelVisible((v) => !v)}
            className="px-2 py-0.5 rounded text-[10px] bg-[#1E293B] text-[#CBD5E1] flex items-center gap-1"
          >
            {modelVisible ? <Eye size={11} /> : <EyeOff size={11} />}
            {modelVisible ? 'Hide' : 'Show'}
          </button>
          <button
            type="button"
            data-testid="measure-toggle"
            onClick={toggleMeasureMode}
            className={`px-2 py-0.5 rounded text-[10px] flex items-center gap-1 ${
              measureMode ? 'bg-[#F59E0B] text-[#0F172A] font-bold' : 'bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155]'
            }`}
            title="Measure distance between two points on the model surface (mm)"
          >
            <Ruler size={11} /> Measure
          </button>
          {measurePoints.length > 0 && (
            <button
              type="button"
              data-testid="measure-clear"
              onClick={clearMeasurement}
              className="px-2 py-0.5 rounded text-[10px] bg-[#1E293B] text-[#CBD5E1] hover:bg-[#334155]"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="relative w-full h-[360px]">
        <div ref={mountRef} className={`absolute inset-0 ${measureMode ? 'cursor-crosshair' : ''}`} />
        {dimensionAnchors.map((anchor, i) => (
          <div
            key={anchor.id}
            ref={(el) => {
              labelElsRef.current[i] = el;
            }}
            data-testid={`dimension-label-${anchor.id}`}
            className="absolute left-0 top-0 pointer-events-none px-1.5 py-0.5 rounded bg-[#0F172A]/85 border border-[#38BDF8]/50 text-[#E0F2FE] text-[10px] font-mono whitespace-nowrap"
            style={{ display: 'none' }}
          >
            {anchor.text}
          </div>
        ))}
        {selectedSectionIndex !== null && shaftSections?.[selectedSectionIndex] && (
          <div
            data-testid="viewport-selected-section"
            className="absolute left-2 bottom-2 pointer-events-none px-2 py-1 rounded bg-[#F59E0B]/90 text-[#0F172A] text-[10px] font-mono font-bold"
          >
            Section {selectedSectionIndex + 1} · Ø{shaftSections[selectedSectionIndex].diameterMm} ×{' '}
            {shaftSections[selectedSectionIndex].lengthMm} mm
          </div>
        )}
      </div>

      {measureMode && (
        <div
          data-testid="measure-readout"
          className="px-3 py-2 bg-[#162236] border-t border-[#1E2D45] text-[11px] font-mono text-[#CBD5E1] flex flex-wrap items-center gap-x-4 gap-y-1"
        >
          <span className="flex items-center gap-1 font-bold text-[#FBBF24]">
            <Ruler size={12} /> Measurement
          </span>
          {measurePoints.length === 0 && <span>Click a point on the model surface to set point A.</span>}
          {measurePoints.length === 1 && (
            <span>
              Point A set ({formatMeasurement(measurePoints[0].x)}, {formatMeasurement(measurePoints[0].y)},{' '}
              {formatMeasurement(measurePoints[0].z)}). Click a second point to set point B.
            </span>
          )}
          {measureResult && (
            <>
              <span>
                Distance: <span className="font-bold text-white">{formatMeasurement(measureResult.distance)}</span>
              </span>
              <span>ΔX: {formatMeasurement(measureResult.dx)}</span>
              <span>ΔY: {formatMeasurement(measureResult.dy)}</span>
              <span>ΔZ: {formatMeasurement(measureResult.dz)}</span>
              <span className="text-[#64748B]">Click again to start a new measurement.</span>
            </>
          )}
        </div>
      )}

      {/* Unified Interactive 3D Simulation & Playback Toolbar */}
      <div className="px-3 py-2.5 bg-[#162236] border-t border-[#1E2D45] space-y-2 text-[10px] font-mono text-[#CBD5E1]">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-0.5 rounded border uppercase font-bold tracking-wider ${stateBadgeClass}`}>
            {simHud.playbackState}
          </span>

          <button
            type="button"
            disabled={!simHud.mode}
            onClick={handlePlayOrResume}
            className="px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white font-semibold flex items-center gap-1"
          >
            {simHud.playbackState === 'playing' ? <Pause size={11} /> : <Play size={11} />}
            {simHud.playbackState === 'playing' ? 'Pause' : simHud.playbackState === 'paused' ? 'Resume' : 'Play'}
          </button>

          <button
            type="button"
            disabled={!simHud.mode}
            onClick={handleStep}
            className="px-2 py-1 rounded bg-[#1E293B] hover:bg-[#334155] disabled:opacity-40 border border-[#334155] flex items-center gap-1"
          >
            <SkipForward size={11} /> Step
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="px-2 py-1 rounded bg-[#1E293B] hover:bg-[#334155] border border-[#334155] flex items-center gap-1"
          >
            <RotateCcw size={11} /> Reset
          </button>

          <select
            aria-label="Simulation speed"
            value={simHud.speed}
            onChange={(e) => handleSpeedChange(Number(e.target.value))}
            className="px-2 py-1 rounded bg-[#0F172A] border border-[#334155] text-[#CBD5E1]"
          >
            <option value={0.25}>0.25x</option>
            <option value={0.5}>0.5x</option>
            <option value={1}>1x</option>
            <option value={2}>2x</option>
            <option value={4}>4x</option>
          </select>

          <button
            type="button"
            onClick={handleToggleLoop}
            className={`px-2 py-1 rounded border flex items-center gap-1 ${
              simHud.loop
                ? 'bg-[#10B981]/20 border-[#10B981] text-[#34D399]'
                : 'bg-[#0F172A] border-[#334155] text-[#94A3B8]'
            }`}
          >
            <Repeat size={11} /> Loop: {simHud.loop ? 'ON' : 'OFF'}
          </button>

          <select
            aria-label="Simulation mode"
            value={simHud.mode || ''}
            onChange={(e) => handleModeChange(e.target.value as SimulationMode)}
            className="ml-auto px-2 py-1 rounded bg-[#0F172A] border border-[#334155] text-[#CBD5E1]"
          >
            {modeOptions.map((opt) => (
              <option key={opt.mode} value={opt.mode} disabled={!opt.supported}>
                {opt.label}
                {!opt.supported ? ' (Unavailable)' : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Interactive Timeline Scrubber & Time Readout */}
        <div className="flex items-center gap-3">
          <input
            type="range"
            aria-label="Simulation timeline scrubber"
            min={0}
            max={1000}
            value={Math.round(simHud.progress * 1000)}
            disabled={!simHud.mode}
            onChange={(e) => handleSeek(Number(e.target.value) / 1000)}
            className="flex-1 accent-[#38BDF8] cursor-pointer h-1.5"
          />
          <span className="tabular-nums text-[#94A3B8]">
            {simHud.elapsedSeconds.toFixed(1)}s / {simHud.totalDurationSeconds.toFixed(1)}s ({Math.round(simHud.progress * 100)}%)
            {payload.kind === 'toolpath_3d' && simHud.mode === 'stock_removal'
              ? ` · Stock Remaining: ${Math.max(0, Math.round((1 - simHud.progress) * 100))}%`
              : ''}
          </span>
        </div>

        {simHud.missingDataMessage && (
          <div className="flex items-center gap-2 px-2.5 py-1.5 rounded bg-amber-950/40 border border-amber-700/50 text-amber-300">
            <AlertTriangle size={12} className="shrink-0" />
            <span>{simHud.missingDataMessage}</span>
          </div>
        )}

        <div className="text-[9px] text-[#64748B]">
          Visual playback is separate from engineering calculations, does not alter source CAD geometry, and does not certify collision-free machining without backend CNC simulation & engineer sign-off.
        </div>
      </div>

      {payload.kind === 'toolpath_3d' && (
        <div className="px-3 py-2 bg-[#111B2E] border-t border-[#1E2D45] space-y-2 text-[10px] font-mono text-[#CBD5E1]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowRapid((v) => !v)}
              className={`px-2 py-0.5 rounded border ${showRapid ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24]' : 'bg-[#0F172A] border-[#334155]'}`}
            >
              Rapid (G00)
            </button>
            <button
              type="button"
              onClick={() => setShowCut((v) => !v)}
              className={`px-2 py-0.5 rounded border ${showCut ? 'bg-[#10B981]/20 border-[#10B981] text-[#34D399]' : 'bg-[#0F172A] border-[#334155]'}`}
            >
              Cut (G01/02/03)
            </button>

            {payload.tools.length > 0 && (
              <select
                aria-label="Filter toolpath by tool"
                value={toolFilter}
                onChange={(e) => setToolFilter(e.target.value)}
                className="px-2 py-0.5 rounded bg-[#0F172A] border border-[#334155] text-[#CBD5E1]"
              >
                <option value="ALL">All Tools ({payload.tools.length})</option>
                {payload.tools.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            )}

            {payload.operationSegments && payload.operationSegments.length > 1 && (
              <select
                aria-label="Filter toolpath by operation segment"
                value={segmentFilter}
                onChange={(e) => setSegmentFilter(e.target.value)}
                className="px-2 py-0.5 rounded bg-[#0F172A] border border-[#334155] text-[#CBD5E1]"
              >
                <option value="ALL">All Operations ({payload.operationSegments.length})</option>
                {payload.operationSegments.map((s) => (
                  <option key={s.segmentIndex} value={String(s.segmentIndex)}>
                    Op #{s.segmentIndex + 1} ({s.tool || 'No T'} · L{s.startLine}–{s.endLine})
                  </option>
                ))}
              </select>
            )}
          </div>

          {activeMovement && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1 rounded bg-[#0F172A] border border-[#1E2D45] text-[10px]">
              <span>
                Step {simHud.currentStepIndex + 1}/{toolpathMovements.length} · Line {activeMovement.lineNumber} ({activeMovement.movementType})
              </span>
              <span>
                Tool: {activeMovement.activeTool || 'N/A'} · WCS: {activeMovement.wcs} · F: {activeMovement.feedRate ?? '—'} · S: {activeMovement.spindleRpm ?? '—'}
              </span>
              <span>
                Pos: [{activeMovement.endPosition[0]}, {activeMovement.endPosition[1]}, {activeMovement.endPosition[2]}] mm
              </span>
            </div>
          )}
        </div>
      )}

      {payload.kind === 'mesh' && payload.components && payload.components.length > 1 && (
        <div className="px-3 py-2.5 bg-[#162236] border-t border-[#1E2D45] space-y-2 text-[10px] font-mono">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#94A3B8] font-bold uppercase">
              Assembly Component Tree ({payload.components.length})
            </span>
            <span className="text-[#64748B]">
              Envelope: {payload.boundingBox.dimensions[0]} × {payload.boundingBox.dimensions[1]} × {payload.boundingBox.dimensions[2]} {payload.units}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {payload.components.map((c) => {
              const isHidden = Boolean(hiddenComponents[c.name]);
              const isSel = selectedComponent === c.name;
              return (
                <div
                  key={c.name}
                  className={`inline-flex items-center rounded border ${
                    isSel
                      ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#FBBF24]'
                      : 'bg-[#0F172A] border-[#334155] text-[#CBD5E1]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectComponent?.(isSel ? null : c.name)}
                    className="px-2 py-0.5 text-left hover:underline"
                  >
                    {c.name} ({c.triangleCount} Δ)
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleComponentVisibility(c.name)}
                    title={isHidden ? `Show ${c.name}` : `Hide ${c.name}`}
                    className="px-1.5 py-0.5 border-l border-[#334155] text-[#94A3B8] hover:text-white"
                  >
                    {isHidden ? <EyeOff size={10} /> : <Eye size={10} />}
                  </button>
                </div>
              );
            })}
          </div>

          {selectedComponent && (
            <div className="p-2 rounded bg-[#0F172A] border border-[#1E2D45] flex flex-wrap items-center justify-between gap-2 text-[10px]">
              {(() => {
                const kin = componentKinematics?.find((k) => k.name === selectedComponent);
                const comp = payload.components?.find((c) => c.name === selectedComponent);
                return (
                  <>
                    <div>
                      <span className="font-bold text-[#FBBF24]">{selectedComponent}</span>
                      {kin ? (
                        <span className="text-[#94A3B8]">
                          {' '}
                          · Role: {kin.role} · {kin.dimensionsMm}
                          {kin.toothCount ? ` · Teeth: ${kin.toothCount}` : ''}
                          {kin.gearRatioMultiplier !== 0 ? ` · Speed Ratio: ${kin.gearRatioMultiplier}x` : ' · Stationary'}
                        </span>
                      ) : (
                        <span className="text-[#94A3B8]"> · Triangles: {comp?.triangleCount ?? 0}</span>
                      )}
                    </div>
                    {kin?.notes && <span className="text-[#64748B]">{kin.notes}</span>}
                  </>
                );
              })()}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
