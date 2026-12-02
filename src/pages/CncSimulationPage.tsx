import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { simulationApi, FixturePreset, SimulationConfig, SimulationJobResult } from '../services/simulationApi';
import { fetchMachinesApi, type CncMachineDTO } from '../services/resourceApi';
import {
  Play,
  RotateCcw,
  AlertTriangle,
  CheckCircle,
  ShieldAlert,
  Layers,
  Activity,
  Cpu,
  Box,
  Sliders,
  FileText,
} from 'lucide-react';

export const CncSimulationPage: React.FC = () => {
  const { activeProject } = useApp();
  const [machines, setMachines] = useState<CncMachineDTO[]>([]);
  const [fixtures, setFixtures] = useState<FixturePreset[]>([]);
  const [selectedMachineId, setSelectedMachineId] = useState<string>('');
  const [selectedFixtureId, setSelectedFixtureId] = useState<string>('');
  const [simulationResult, setSimulationResult] = useState<SimulationJobResult | null>(null);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'viewport' | 'collisions' | 'removal' | 'stability' | 'report'>('viewport');
  const [error, setError] = useState<string | null>(null);

  // Stability inputs
  const [spindleRpm, setSpindleRpm] = useState<number>(3200);
  const [axialDepthCut, setAxialDepthCut] = useState<number>(2.0);
  const [naturalFreqHz, setNaturalFreqHz] = useState<number>(1150);
  const [modalStiffness, setModalStiffness] = useState<number>(8500000);
  const [dampingRatio, setDampingRatio] = useState<number>(0.035);
  const [stabilityEval, setStabilityEval] = useState<any | null>(null);

  useEffect(() => {
    async function loadData() {
      try {
        const [machList, fixPresets] = await Promise.all([
          fetchMachinesApi().catch(() => [] as CncMachineDTO[]),
          simulationApi.getFixturePresets(),
        ]);
        setMachines(machList);
        setFixtures(fixPresets);
        if (machList.length > 0) setSelectedMachineId(machList[0].id);
        if (fixPresets.length > 0) setSelectedFixtureId(fixPresets[0].id);
      } catch (err: any) {
        setError(err.message);
      }
    }
    loadData();
  }, []);

  const handleRunSimulation = async () => {
    if (!activeProject?.id || !selectedMachineId) return;
    setIsRunning(true);
    setError(null);
    try {
      const selectedFix = fixtures.find((f) => f.id === selectedFixtureId);
      const config = await simulationApi.createConfiguration({
        projectId: activeProject.id,
        name: `CNC Setup Simulation - ${activeProject.name}`,
        machineId: selectedMachineId,
        stockDimensions: { lengthX: 160.0, widthY: 110.0, heightZ: 35.0 },
        fixtures: selectedFix ? [selectedFix] : [],
        resolutionMode: 'balanced',
      });

      const res = await simulationApi.runSimulation(config.id);
      setSimulationResult(res);
      setStabilityEval(res.stabilityAnalysis);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsRunning(false);
    }
  };

  const handleRecalculateStability = async () => {
    try {
      const res = await simulationApi.evaluateStability({
        toolId: 'tool-em-flat-12-4fl',
        materialId: 'mat-aisi-4140',
        spindleSpeedRpm: spindleRpm,
        axialDepthCutMm: axialDepthCut,
        naturalFrequencyHz: naturalFreqHz || undefined,
        modalStiffnessNm: modalStiffness || undefined,
        dampingRatio: dampingRatio || undefined,
      });
      setStabilityEval(res);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const selectedMachine = machines.find((m) => m.id === selectedMachineId);
  const selectedFixture = fixtures.find((f) => f.id === selectedFixtureId);

  return (
    <div className="flex flex-col h-full bg-slate-900 text-slate-100 p-6 overflow-y-auto">
      {/* Header */}
      <div className="flex justify-between items-center mb-6 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Activity className="w-6 h-6 text-indigo-400" />
            CNC Simulation & Machining Stability Engine
          </h1>
          <p className="text-sm text-slate-400">
            High-fidelity toolpath kinematic verification, fixture collision detection, adaptive material removal & chatter lobes
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleRunSimulation}
            disabled={isRunning}
            className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded font-medium shadow"
          >
            <Play className="w-4 h-4" />
            {isRunning ? 'Simulating Toolpath...' : 'Run Full Simulation'}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-950 border border-red-700 text-red-200 rounded text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          {error}
        </div>
      )}

      {/* Setup Configuration Ribbon */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6 bg-slate-800/80 p-4 rounded-lg border border-slate-700">
        <div>
          <label className="block text-xs font-semibold text-slate-400 uppercase mb-1">Target CNC Machine</label>
          <select
            value={selectedMachineId}
            onChange={(e) => setSelectedMachineId(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-sm text-slate-200"
          >
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.manufacturer} {m.model} ({m.machineCategory})
              </option>
            ))}
          </select>
          {selectedMachine && (
            <div className="text-xs text-slate-400 mt-1">
              Spindle: {selectedMachine.maxSpindlePowerKw} kW | Max RPM: {selectedMachine.spindleSpeedMaxRpm}
            </div>
          )}
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-400 uppercase mb-1">Workholding & Fixture</label>
          <select
            value={selectedFixtureId}
            onChange={(e) => setSelectedFixtureId(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-sm text-slate-200"
          >
            {fixtures.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          {selectedFixture && (
            <div className="text-xs text-slate-400 mt-1">
              Envelope: {selectedFixture.dimensions.lengthX} × {selectedFixture.dimensions.widthY} × {selectedFixture.dimensions.heightZ} mm
            </div>
          )}
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-400 uppercase mb-1">Stock Geometry</label>
          <div className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-sm text-slate-200 flex items-center gap-2">
            <Box className="w-4 h-4 text-emerald-400" />
            160.0 × 110.0 × 35.0 mm (AISI 4140)
          </div>
          <div className="text-xs text-slate-400 mt-1">Volume: 616,000 mm³ | WCS: G54 Top Center</div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-400 uppercase mb-1">Simulation Verdict</label>
          <div className="flex items-center gap-2 mt-1">
            {simulationResult ? (
              simulationResult.overallVerdict === 'SIMULATION_PASSED' ? (
                <span className="px-2.5 py-1 bg-emerald-950 text-emerald-300 border border-emerald-600 rounded text-xs font-bold flex items-center gap-1">
                  <CheckCircle className="w-3.5 h-3.5" /> PASSED
                </span>
              ) : simulationResult.overallVerdict === 'COLLISION_DETECTED' ? (
                <span className="px-2.5 py-1 bg-red-950 text-red-300 border border-red-600 rounded text-xs font-bold flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5" /> COLLISION DETECTED
                </span>
              ) : (
                <span className="px-2.5 py-1 bg-amber-950 text-amber-300 border border-amber-600 rounded text-xs font-bold flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" /> {simulationResult.overallVerdict}
                </span>
              )
            ) : (
              <span className="text-xs text-slate-400">Ready for simulation run</span>
            )}
          </div>
        </div>
      </div>

      {/* Main Workspace Navigation */}
      <div className="flex border-b border-slate-800 mb-4 gap-2">
        <button
          onClick={() => setActiveTab('viewport')}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition ${
            activeTab === 'viewport' ? 'border-indigo-500 text-indigo-400' : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          3D Simulation Viewport
        </button>
        <button
          onClick={() => setActiveTab('collisions')}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition flex items-center gap-1.5 ${
            activeTab === 'collisions' ? 'border-indigo-500 text-indigo-400' : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Collisions & Safety ({simulationResult?.collisions.length ?? 0})
        </button>
        <button
          onClick={() => setActiveTab('removal')}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition ${
            activeTab === 'removal' ? 'border-indigo-500 text-indigo-400' : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Material Removal & CAD Deviation
        </button>
        <button
          onClick={() => setActiveTab('stability')}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition ${
            activeTab === 'stability' ? 'border-indigo-500 text-indigo-400' : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Chatter Stability Lobes
        </button>
        <button
          onClick={() => setActiveTab('report')}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition ${
            activeTab === 'report' ? 'border-indigo-500 text-indigo-400' : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Simulation Audit Report
        </button>
      </div>

      {/* Tab Contents */}
      {activeTab === 'viewport' && (
        <div className="flex-1 bg-slate-950 rounded-lg border border-slate-800 p-4 flex flex-col justify-between">
          <div className="flex justify-between items-center text-xs text-slate-400 mb-2">
            <span>Spatial Acceleration: Octree Broad-Phase | Narrow-Phase: B-rep & Cylinder Intersections</span>
            <span>Origin: Work Coordinate System (G54)</span>
          </div>

          <div className="flex-1 flex items-center justify-center border border-dashed border-slate-800 rounded bg-slate-900/50">
            <div className="text-center p-6 max-w-md">
              <Box className="w-16 h-16 text-indigo-400/40 mx-auto mb-3" />
              <h3 className="text-lg font-semibold text-slate-200 mb-1">Interactive CNC Workpiece Viewport</h3>
              <p className="text-xs text-slate-400 mb-4">
                Simulated Billet: 160 × 110 × 35 mm | Machine Table Mounted in Kurt DX6 Vise Jaws.
              </p>
              {simulationResult ? (
                <div className="text-left bg-slate-800 p-3 rounded text-xs space-y-1">
                  <div className="text-slate-300">Tool: EM-4FL-12x26 Solid Carbide Flat End Mill</div>
                  <div className="text-slate-300">Holder: SK40-ER32x70 Collet Chuck (Gauge Length 70mm)</div>
                  <div className="text-slate-300">Traverse Movements Simulated: {simulationResult.materialRemoval.perOperationMetrics.length + 3} blocks</div>
                  <div className="text-emerald-400 font-medium">Volumetric Swept-Volume Material Subtracted</div>
                </div>
              ) : (
                <div className="text-xs text-slate-500">Click &ldquo;Run Full Simulation&rdquo; to execute toolpath collision and material removal sweep.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'collisions' && (
        <div className="flex-1 bg-slate-950 rounded-lg border border-slate-800 p-4 overflow-y-auto">
          <h3 className="text-base font-semibold text-slate-200 mb-3">Collision & Clearance Findings</h3>
          {simulationResult && simulationResult.collisions.length > 0 ? (
            <div className="space-y-3">
              {simulationResult.collisions.map((col) => (
                <div
                  key={col.id}
                  className={`p-3 rounded border text-sm ${
                    col.severity === 'CRITICAL'
                      ? 'bg-red-950/40 border-red-800 text-red-200'
                      : 'bg-amber-950/40 border-amber-800 text-amber-200'
                  }`}
                >
                  <div className="flex justify-between items-center font-semibold mb-1">
                    <span className="flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4" />
                      {col.category} ({col.affectedComponent})
                    </span>
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-800 font-mono">
                      Line: {col.gcodeLineNumber ?? 'Pre-check'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 mb-1">{col.explanation}</p>
                  <div className="text-xs text-slate-400 font-mono">
                    Point: ({col.collisionPoint.x}, {col.collisionPoint.y}, {col.collisionPoint.z}) |
                    Penetration: {col.penetrationDepthMm ? `${col.penetrationDepthMm} mm` : 'N/A'}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-12 text-slate-500">
              <CheckCircle className="w-12 h-12 text-emerald-500/30 mx-auto mb-2" />
              <p>No geometric collisions detected along evaluated toolpath movements.</p>
            </div>
          )}
        </div>
      )}

      {activeTab === 'removal' && (
        <div className="flex-1 bg-slate-950 rounded-lg border border-slate-800 p-4 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-slate-900 p-4 rounded border border-slate-800">
            <h3 className="text-base font-semibold text-slate-200 mb-3 flex items-center gap-2">
              <Layers className="w-4 h-4 text-emerald-400" />
              Material Removal Metrics
            </h3>
            {simulationResult ? (
              <div className="space-y-2 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-800">
                  <span className="text-slate-400">Simulation Method:</span>
                  <span className="font-mono text-slate-200">{simulationResult.materialRemoval.method}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-800">
                  <span className="text-slate-400">Initial Stock Volume:</span>
                  <span className="font-mono text-slate-200">{simulationResult.materialRemoval.initialStockVolumeMm3} mm³</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-800">
                  <span className="text-slate-400">Final Stock Volume:</span>
                  <span className="font-mono text-slate-200">{simulationResult.materialRemoval.finalStockVolumeMm3} mm³</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-800">
                  <span className="text-slate-400">Removed Material:</span>
                  <span className="font-mono text-emerald-400 font-semibold">
                    {simulationResult.materialRemoval.removedVolumeMm3} mm³ ({simulationResult.materialRemoval.volumeRemovalPct}%)
                  </span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-400">Voxel Discretization Resolution:</span>
                  <span className="font-mono text-slate-200">{simulationResult.materialRemoval.resolutionMm} mm</span>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">Run simulation to view material removal data.</p>
            )}
          </div>

          <div className="bg-slate-900 p-4 rounded border border-slate-800">
            <h3 className="text-base font-semibold text-slate-200 mb-3 flex items-center gap-2">
              <Sliders className="w-4 h-4 text-indigo-400" />
              Target CAD Deviation Analysis
            </h3>
            {simulationResult ? (
              <div className="space-y-2 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-800">
                  <span className="text-slate-400">In-Tolerance Surfaces:</span>
                  <span className="font-mono text-emerald-400 font-bold">{simulationResult.cadDeviation.inTolerancePct}%</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-800">
                  <span className="text-slate-400">Max Overcut:</span>
                  <span className="font-mono text-slate-200">{simulationResult.cadDeviation.maxOvercutMm} mm</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-800">
                  <span className="text-slate-400">Max Undercut (Excess Stock):</span>
                  <span className="font-mono text-slate-200">{simulationResult.cadDeviation.maxUndercutMm} mm</span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-400">Mean Surface Deviation:</span>
                  <span className="font-mono text-slate-200">{simulationResult.cadDeviation.meanDeviationMm} mm</span>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">Run simulation to evaluate target CAD deviations.</p>
            )}
          </div>
        </div>
      )}

      {activeTab === 'stability' && (
        <div className="flex-1 bg-slate-950 rounded-lg border border-slate-800 p-4 overflow-y-auto">
          <h3 className="text-base font-semibold text-slate-200 mb-2">Chatter Stability Lobe Analysis (Altintas-Budak Model)</h3>
          <p className="text-xs text-slate-400 mb-4">
            Predicts regenerative chatter boundaries using frequency-domain modal stiffness and experimental tool-point FRF.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
            <div className="bg-slate-900 p-3 rounded border border-slate-800">
              <label className="block text-xs text-slate-400 mb-1">Spindle Speed (RPM)</label>
              <input
                type="number"
                value={spindleRpm}
                onChange={(e) => setSpindleRpm(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-sm text-slate-100"
              />
            </div>
            <div className="bg-slate-900 p-3 rounded border border-slate-800">
              <label className="block text-xs text-slate-400 mb-1">Axial Depth of Cut ap (mm)</label>
              <input
                type="number"
                step="0.1"
                value={axialDepthCut}
                onChange={(e) => setAxialDepthCut(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-sm text-slate-100"
              />
            </div>
            <div className="bg-slate-900 p-3 rounded border border-slate-800">
              <label className="block text-xs text-slate-400 mb-1">Natural Frequency fn (Hz)</label>
              <input
                type="number"
                value={naturalFreqHz}
                onChange={(e) => setNaturalFreqHz(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-sm text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <div className="bg-slate-900 p-3 rounded border border-slate-800">
              <label className="block text-xs text-slate-400 mb-1">Modal Stiffness k (N/m)</label>
              <input
                type="number"
                value={modalStiffness}
                onChange={(e) => setModalStiffness(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-sm text-slate-100"
              />
            </div>
            <div className="bg-slate-900 p-3 rounded border border-slate-800">
              <label className="block text-xs text-slate-400 mb-1">Modal Damping Ratio zeta</label>
              <input
                type="number"
                step="0.005"
                value={dampingRatio}
                onChange={(e) => setDampingRatio(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-sm text-slate-100"
              />
            </div>
          </div>

          <button
            onClick={handleRecalculateStability}
            className="mb-4 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-xs font-semibold rounded text-slate-200 border border-slate-600 flex items-center gap-2"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Recalculate Stability Lobes
          </button>

          {stabilityEval && (
            <div className="bg-slate-900 p-4 rounded border border-slate-800">
              <div className="flex justify-between items-center mb-2">
                <span className="text-sm font-semibold text-slate-200">Stability State:</span>
                <span
                  className={`text-xs font-bold px-2.5 py-1 rounded ${
                    stabilityEval.status === 'STABLE'
                      ? 'bg-emerald-950 text-emerald-300 border border-emerald-600'
                      : stabilityEval.status === 'CRITICAL_UNSTABLE'
                      ? 'bg-red-950 text-red-300 border border-red-600'
                      : 'bg-amber-950 text-amber-300 border border-amber-600'
                  }`}
                >
                  {stabilityEval.status}
                </span>
              </div>
              <p className="text-xs text-slate-300 mb-3">{stabilityEval.explanation}</p>
              {stabilityEval.stabilityLobes?.length > 0 && (
                <div className="text-xs text-slate-400">
                  Calculated {stabilityEval.stabilityLobes.length} speed points across spindle operating range.
                  Limiting depth at {spindleRpm} RPM: {stabilityEval.limitingDepthOfCutMm} mm.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === 'report' && (
        <div className="flex-1 bg-slate-950 rounded-lg border border-slate-800 p-4 overflow-y-auto">
          {simulationResult ? (
            <pre className="whitespace-pre-wrap font-mono text-xs text-slate-300 bg-slate-900 p-4 rounded border border-slate-800">
              {simulationResult.reportMarkdown}
            </pre>
          ) : (
            <div className="text-center py-12 text-slate-500">Run simulation to generate audit report.</div>
          )}
        </div>
      )}
    </div>
  );
};
