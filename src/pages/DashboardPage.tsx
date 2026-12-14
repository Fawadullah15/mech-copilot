import React, { useMemo, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { fetchAuditLogsApi, type AuditLogItemDTO } from '../services/workspaceApi';
import {
  Activity,
  AlertTriangle,
  Clock,
  Sparkles,
  ArrowUpRight,
  ShieldCheck,
  Cpu,
  Gauge,
  GitCompare,
} from 'lucide-react';
import EngineeringStatusSymbol from '../components/brand/EngineeringStatusSymbol';

interface ComputedHealthMetric {
  name: string;
  score: number | null;
  status: 'pass' | 'warning' | 'critical';
  badge: string;
  label: string;
}

export default function DashboardPage() {
  const {
    allProjects,
    activeProject,
    setActiveProject,
    setActivePage,
    designParams,
    selectedMaterial,
    analysisResults,
    saveStatus,
    engineeringWarnings,
    setIsProblemModalOpen,
    setIsOptimizationModalOpen,
    setIsCompareModalOpen,
    setIsWarningsDrawerOpen,
    sendCopilotMessage,
  } = useApp();

  const [auditTimeline, setAuditTimeline] = useState<AuditLogItemDTO[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadAuditTimeline() {
      setAuditLoading(true);
      setAuditError(null);
      try {
        const items = await fetchAuditLogsApi({
          projectId: activeProject?.id,
          limit: 8,
        });
        if (!cancelled) setAuditTimeline(items);
      } catch (err: any) {
        if (!cancelled) setAuditError(err.message || 'Unable to load audit timeline');
      } finally {
        if (!cancelled) setAuditLoading(false);
      }
    }
    loadAuditTimeline();
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id, saveStatus]);

  const navigate = useNavigate();
  const handleProjectClick = (project: any) => {
    setActiveProject(project);
    navigate(`/projects/${project.id}`);
  };

  const healthScores: ComputedHealthMetric[] = useMemo(() => {
    if (!activeProject) {
      return [
        { name: 'Structural Stress', score: null, status: 'warning', badge: 'unavailable', label: 'No active project' },
        { name: 'Factor of Safety', score: null, status: 'warning', badge: 'unavailable', label: 'No active project' },
        { name: 'Shaft Deflection', score: null, status: 'warning', badge: 'unavailable', label: 'No active project' },
        { name: 'Fatigue Endurance', score: null, status: 'warning', badge: 'unavailable', label: 'No active project' },
        { name: 'Mass Estimate', score: null, status: 'warning', badge: 'unavailable', label: 'No active project' },
        { name: 'Thermal Envelope', score: null, status: 'warning', badge: 'unavailable', label: 'No active project' },
      ];
    }

    if (!analysisResults) {
      return [
        { name: 'Structural Stress', score: null, status: 'warning', badge: 'unavailable', label: 'Run server analysis' },
        { name: 'Factor of Safety', score: null, status: 'warning', badge: 'unavailable', label: 'Run server analysis' },
        { name: 'Shaft Deflection', score: null, status: 'warning', badge: 'unavailable', label: 'Run server analysis' },
        { name: 'Fatigue Endurance', score: null, status: 'warning', badge: 'unavailable', label: 'Run server analysis' },
        { name: 'Mass Estimate', score: null, status: 'warning', badge: 'unavailable', label: 'Run server analysis' },
        { name: 'Thermal Envelope', score: null, status: 'warning', badge: 'unavailable', label: 'Run server analysis' },
      ];
    }

    const res = analysisResults;
    const yieldStrength = Math.max(1, selectedMaterial.yieldStrength ?? 0);
    const allowableStress = yieldStrength / Math.max(0.1, designParams.safetyFactor);
    const stressPct = Math.round(Math.max(0, Math.min(100, (1 - res.vonMisesStress / (allowableStress * 1.4)) * 100)));
    const stressStatus: 'pass' | 'warning' | 'critical' =
      res.vonMisesStress <= allowableStress ? 'pass' : res.vonMisesStress <= yieldStrength ? 'warning' : 'critical';

    const fosRatioPct = res.factorOfSafety === null ? 0 : Math.round(Math.max(0, Math.min(100, (res.factorOfSafety / Math.max(0.1, designParams.safetyFactor)) * 100)));
    const fosStatus: 'pass' | 'warning' | 'critical' =
      res.factorOfSafety === null ? 'warning' : res.factorOfSafety >= designParams.safetyFactor ? 'pass' : res.factorOfSafety >= 1.0 ? 'warning' : 'critical';

    const deflLimit = designParams.length / (designParams.deflectionLimitRatio || 1000);
    const deflPct = Math.round(Math.max(0, Math.min(100, (1 - res.maxDeflection / (deflLimit * 1.5)) * 100)));
    const deflStatus: 'pass' | 'warning' | 'critical' =
      res.maxDeflection <= deflLimit ? 'pass' : res.maxDeflection <= deflLimit * 1.2 ? 'warning' : 'critical';

    const fatigueCycles = res.fatigueLife;
    const fatiguePct = fatigueCycles >= 1e7 ? 100 : Math.round(Math.max(5, Math.min(95, (Math.log10(Math.max(1, fatigueCycles)) / 7) * 100)));
    const fatigueStatus: 'pass' | 'warning' | 'critical' =
      fatigueCycles >= 1e6 ? 'pass' : fatigueCycles >= 1e5 ? 'warning' : 'critical';

    const radiusM = (designParams.diameter / 1000) / 2;
    const lengthM = designParams.length / 1000;
    const massKg = (selectedMaterial.density || 7850) * Math.PI * radiusM * radiusM * lengthM;
    const utilizationPct = Math.round(Math.min(100, (res.vonMisesStress / allowableStress) * 100));

    const maxTempC = selectedMaterial.maxOperatingTempC;
    const thermalPct = maxTempC ? Math.round(Math.max(0, Math.min(100, (1 - Math.max(0, designParams.temperature) / maxTempC) * 100))) : null;
    const thermalStatus: 'pass' | 'warning' | 'critical' =
      !maxTempC ? 'pass' : designParams.temperature <= maxTempC * 0.8 ? 'pass' : designParams.temperature <= maxTempC ? 'warning' : 'critical';

    return [
      {
        name: 'Structural Stress',
        score: stressPct,
        status: stressStatus,
        badge: stressStatus,
        label: `${res.vonMisesStress.toFixed(1)} / ${allowableStress.toFixed(1)} MPa allow`,
      },
      {
        name: 'Factor of Safety',
        score: fosRatioPct,
        status: fosStatus,
        badge: fosStatus,
        label: res.factorOfSafety === null ? 'undefined (no load)' : `${res.factorOfSafety.toFixed(2)}x vs ${designParams.safetyFactor.toFixed(1)}x target`,
      },
      {
        name: 'Shaft Deflection',
        score: deflPct,
        status: deflStatus,
        badge: deflStatus,
        label: `${res.maxDeflection.toFixed(4)} / ${deflLimit.toFixed(3)} mm`,
      },
      {
        name: 'Fatigue Endurance',
        score: fatiguePct,
        status: fatigueStatus,
        badge: fatigueStatus,
        label: fatigueCycles >= 1e7 ? 'Infinite (>= 1e7 cycles)' : `${fatigueCycles.toExponential(1)} cycles`,
      },
      {
        name: 'Mass & Utilization',
        score: utilizationPct,
        status: utilizationPct <= 95 ? 'pass' : 'warning',
        badge: 'computed',
        label: `${massKg.toFixed(2)} kg · ${utilizationPct}% stress util`,
      },
      {
        name: 'Thermal Envelope',
        score: thermalPct,
        status: thermalStatus,
        badge: maxTempC ? thermalStatus : 'unrated',
        label: maxTempC ? `${designParams.temperature} C / ${maxTempC} C max` : `${designParams.temperature} C (limit N/A)`,
      },
    ];
  }, [activeProject, analysisResults, designParams, selectedMaterial]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 animate-fade-in text-[#172033] dark:text-[#FFFFFF] max-w-7xl mx-auto font-sans">
      {/* 1. Header & Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#D9DFED] dark:border-[#28344E]">
        <div>
          <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-[#315EDE] mb-1 font-bold">
            <span className="w-2 h-2 rounded-full bg-[#39866B]"></span>
            MECHANICAL COPILOT // CAD ENGINEERING STUDIO
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-[#172033] dark:text-[#FFFFFF] font-display">
            Engineering Command Center
          </h1>
          <p className="text-xs text-[#64708A] font-medium mt-1">
            {new Date().toLocaleDateString('en-US', {
              weekday: 'short',
              year: 'numeric',
              month: 'short',
              day: 'numeric',
            })}{' '}
            · 4 verified analytical calculation models active · {engineeringWarnings.length} pending design advisories
          </p>
        </div>

        {/* Action Bar */}
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
          <button
            onClick={() => setIsProblemModalOpen(true)}
            className="btn-primary text-xs py-2 px-4 rounded-[8px] flex items-center gap-2 font-semibold shadow-blueGlow"
          >
            <Sparkles size={14} />
            <span>Ask Copilot</span>
          </button>
          <button
            onClick={() => setIsOptimizationModalOpen(true)}
            className="btn-secondary text-xs py-2 px-3 rounded-[8px] flex items-center gap-1.5 font-semibold"
          >
            <Gauge size={14} className="text-[#315EDE]" />
            <span>Optimize</span>
          </button>
          <button
            onClick={() => setIsCompareModalOpen(true)}
            className="btn-secondary text-xs py-2 px-3 rounded-[8px] flex items-center gap-1.5 font-semibold"
          >
            <GitCompare size={14} className="text-[#7653C9]" />
            <span>Compare</span>
          </button>
        </div>
      </div>

      {/* 2. Active Project Spotlight */}
      {activeProject ? (
        <div className="p-5 rounded-[12px] bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] shadow-panel flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-2 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded-[4px] bg-[#315EDE]/10 text-[#315EDE] border border-[#315EDE]/25">
                Active Project Spotlight
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-[4px] bg-[#E9EDF7] dark:bg-[#1E2436] text-[#64708A] border border-[#D9DFED] dark:border-[#28344E]">
                {activeProject.type}
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-[4px] bg-[#39866B]/15 text-[#39866B] border border-[#39866B]/30 font-bold">
                {activeProject.status}
              </span>
            </div>
            <h2 className="text-lg font-bold text-[#172033] dark:text-[#FFFFFF] tracking-tight">{activeProject.name}</h2>
            <p className="text-xs text-[#64708A] max-w-2xl leading-relaxed">
              {activeProject.description}
            </p>

            {/* Live Parameter Badges */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="font-mono text-xs px-2.5 py-1 rounded-[6px] bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] text-[#64708A]">
                ⌀ <strong className="text-[#172033] dark:text-[#FFFFFF]">{designParams.diameter} mm</strong>
              </span>
              <span className="font-mono text-xs px-2.5 py-1 rounded-[6px] bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] text-[#64708A]">
                Span: <strong className="text-[#172033] dark:text-[#FFFFFF]">{designParams.length} mm</strong>
              </span>
              <span className="font-mono text-xs px-2.5 py-1 rounded-[6px] bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] text-[#64708A]">
                Torque: <strong className="text-[#172033] dark:text-[#FFFFFF]">{designParams.torque} N·m</strong>
              </span>
              <span className="font-mono text-xs px-2.5 py-1 rounded-[6px] bg-[#F8FAFC] dark:bg-[#1A2234] border border-[#D9DFED] dark:border-[#28344E] text-[#64708A]">
                Alloy: <strong className="text-[#315EDE]">{selectedMaterial.name}</strong>
              </span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col items-start lg:items-end gap-2.5 shrink-0 pt-3 lg:pt-0 border-t lg:border-t-0 border-[#D9DFED] dark:border-[#28344E]">
            <button
              onClick={() => setActivePage('workspace')}
              className="btn-primary text-xs font-semibold py-2 px-5 rounded-[8px] flex items-center gap-2 shadow-blueGlow"
            >
              <span>Launch 3D Workspace</span>
              <ArrowUpRight size={14} />
            </button>
            <div className="text-xs text-[#64708A] font-mono">
              Target FoS: <strong className="text-[#39866B]">{designParams.safetyFactor.toFixed(1)}x</strong>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-5 rounded-[12px] bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] shadow-panel flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded-[4px] bg-[#315EDE]/10 text-[#315EDE] border border-[#315EDE]/25">
                Workspace Clean
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-[4px] bg-[#E9EDF7] dark:bg-[#1E2436] text-[#64708A] border border-[#D9DFED] dark:border-[#28344E]">
                0 Active Projects
              </span>
            </div>
            <h2 className="text-base font-bold text-[#172033] dark:text-[#FFFFFF] tracking-tight">Clean Engineering Workspace</h2>
            <p className="text-xs text-[#64708A] max-w-2xl leading-relaxed">
              No projects loaded. Describe your mechanical requirements to the Copilot on the right to autonomously create and verify a new shaft design.
            </p>
          </div>
          <button
            onClick={() => setActivePage('workspace')}
            className="btn-primary text-xs font-semibold py-2 px-5 rounded-[8px] flex items-center gap-2 shrink-0 shadow-blueGlow"
          >
            <span>Open 3D Workspace</span>
            <ArrowUpRight size={14} />
          </button>
        </div>
      )}

      {/* 3. Design Health Score Matrix */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider font-mono flex items-center gap-1.5">
            <ShieldCheck size={15} className="text-[#315EDE]" />
            Design Health Matrix
          </h3>
          <span className="text-xs text-[#64708A] font-mono">Real-time analytical verification</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 2xl:grid-cols-6 gap-3">
          {healthScores.map((h, i) => (
            <div
              key={i}
              className="p-3.5 rounded-[10px] bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] shadow-panel flex flex-col justify-between"
            >
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="text-[#64708A] text-[10px] font-mono uppercase tracking-wider truncate font-bold">{h.name}</span>
                <EngineeringStatusSymbol status={h.status} size={13} />
              </div>
              <div className="flex items-baseline gap-1 my-1">
                <span className="text-xl font-bold font-mono text-[#172033] dark:text-[#FFFFFF]">
                  {h.score !== null ? `${h.score}%` : 'N/A'}
                </span>
                <span className={`text-xs font-mono font-bold ${
                  h.status === 'pass' ? 'text-[#39866B]' : h.status === 'warning' ? 'text-[#C78B3B]' : 'text-[#DC2626]'
                }`}>
                  {h.badge}
                </span>
              </div>
              <div className="w-full bg-[#E9EDF7] dark:bg-[#1E2436] h-1.5 rounded-full overflow-hidden mb-1.5">
                <div
                  className={`h-full rounded-full ${
                    h.score === null
                      ? 'bg-[#94A3B8]'
                      : h.status === 'pass'
                      ? 'bg-[#39866B]'
                      : h.status === 'warning'
                      ? 'bg-[#C78B3B]'
                      : 'bg-[#DC2626]'
                  }`}
                  style={{ width: `${h.score ?? 0}%` }}
                />
              </div>
              <span className="text-[10px] text-[#64708A] font-mono truncate">{h.label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 4. Active Projects Showcase */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider font-mono flex items-center gap-1.5">
            <Cpu size={15} className="text-[#315EDE]" />
            Active Engineering Projects
          </h3>
          <button
            onClick={() => setActivePage('projects')}
            className="text-xs text-[#315EDE] hover:underline font-semibold"
          >
            All Projects ({allProjects.length}) →
          </button>
        </div>

        {allProjects.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {allProjects.slice(0, 3).map((project) => (
              <div
                key={project.id}
                onClick={() => handleProjectClick(project)}
                className="p-4 rounded-[10px] bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] hover:border-[#315EDE] shadow-panel hover:shadow-blueGlow cursor-pointer flex flex-col justify-between transition-all group"
              >
                <div>
                  <div className="flex justify-between items-start mb-2">
                    <h4 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] group-hover:text-[#315EDE] transition-colors truncate pr-2">
                      {project.name}
                    </h4>
                    <span className={`text-[10px] font-mono px-2 py-0.5 rounded-[4px] border font-bold ${
                      project.status === 'Completed'
                        ? 'bg-[#39866B]/15 text-[#39866B] border-[#39866B]/30'
                        : project.status === 'Review'
                        ? 'bg-[#C78B3B]/15 text-[#C78B3B] border-[#C78B3B]/30'
                        : 'bg-[#315EDE]/10 text-[#315EDE] border-[#315EDE]/20'
                    }`}>
                      {project.status}
                    </span>
                  </div>
                  <p className="text-xs text-[#64708A] line-clamp-2 mb-3">
                    {project.description}
                  </p>
                </div>

                <div>
                  <div className="space-y-1 mb-2.5">
                    <div className="flex justify-between text-xs font-mono text-[#64708A]">
                      <span>Completion</span>
                      <span className="text-[#172033] dark:text-[#FFFFFF] font-semibold">{project.progress}%</span>
                    </div>
                    <div className="h-1.5 w-full bg-[#E9EDF7] dark:bg-[#1E2436] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-[#315EDE] to-[#7653C9] rounded-full"
                        style={{ width: `${project.progress}%` }}
                      />
                    </div>
                  </div>

                  <div className="flex justify-between items-center text-xs text-[#64708A] pt-2 border-t border-[#D9DFED] dark:border-[#28344E] font-mono">
                    <span>{project.type}</span>
                    <span className="flex items-center gap-1">
                      <Clock size={11} />
                      {new Date(project.lastModified).toLocaleDateString()}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-8 text-center text-[#64708A] font-mono text-xs bg-[#FFFFFF] dark:bg-[#172033] rounded-[10px] border border-dashed border-[#D9DFED] dark:border-[#28344E]">
            No engineering projects in workspace. Ask the Copilot to create and size a new shaft project.
          </div>
        )}
      </div>

      {/* 5. Activity Feed & AI Recommendations Split */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Recent Analysis Timeline (2 cols) */}
        <div className="lg:col-span-2 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider font-mono flex items-center gap-1.5">
              <Activity size={15} className="text-[#315EDE]" />
              Recent Finite Analyses & Model Revisions
            </h3>
            <span className="text-xs text-[#64708A] font-mono">Audit log</span>
          </div>

          <div className="bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] shadow-panel rounded-[10px] overflow-hidden divide-y divide-[#D9DFED] dark:divide-[#28344E]">
            {auditLoading ? (
              <div className="p-8 text-center text-[#64708A] font-mono text-xs">
                Loading persisted audit events...
              </div>
            ) : auditError ? (
              <div className="p-8 text-center text-[#C4515C] font-mono text-xs">
                {auditError}
              </div>
            ) : auditTimeline.length > 0 ? (
              auditTimeline.map((entry) => (
                <div
                  key={entry.id}
                  className="p-3.5 flex items-start gap-3 hover:bg-[#F8FAFC] dark:hover:bg-[#1E2436] transition-colors"
                >
                  <div className="mt-0.5">
                    <EngineeringStatusSymbol
                      status={
                        entry.actionType.includes('failed') || entry.actionType.includes('rejected') || entry.actionType.includes('deleted')
                          ? 'warning'
                          : 'pass'
                      }
                      size={14}
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-baseline gap-2">
                      <h4 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase font-mono truncate">
                        {entry.actionType.replace(/_/g, ' ')}
                      </h4>
                      <span className="text-[11px] text-[#64708A] font-mono shrink-0">
                        {new Date(entry.timestamp).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-xs text-[#64708A] mt-0.5">{entry.actionSummary}</p>
                  </div>
                </div>
              ))
            ) : (
              <div className="p-8 text-center text-[#64708A] font-mono text-xs">
                No recent audit events recorded for this workspace yet.
              </div>
            )}
          </div>
        </div>

        {/* Live Engineering Advisories / Recommendations (1 col) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF] uppercase tracking-wider font-mono flex items-center gap-1.5">
              <Sparkles size={15} className="text-[#7653C9]" />
              Engineering Recommendations
            </h3>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-[4px] bg-[#7653C9]/10 text-[#7653C9] border border-[#7653C9]/25 font-bold">
              {engineeringWarnings.length > 0 ? `${engineeringWarnings.length} Advisories` : activeProject ? 'Verified' : 'Idle'}
            </span>
          </div>

          <div className="space-y-2.5">
            {engineeringWarnings.length > 0 ? (
              engineeringWarnings.slice(0, 4).map((w) => (
                <div
                  key={w.id}
                  className="p-3.5 rounded-[10px] bg-[#FFFFFF] dark:bg-[#172033] border border-[#D9DFED] dark:border-[#28344E] hover:border-[#315EDE] shadow-panel transition-colors space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <h4 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF]">{w.title}</h4>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-[4px] bg-[#E9EDF7] dark:bg-[#1E2436] text-[#C78B3B] uppercase">
                      {w.severity}
                    </span>
                  </div>
                  <p className="text-xs text-[#64708A]">{w.reason}</p>
                  <button
                    onClick={() => {
                      setActivePage('workspace');
                      sendCopilotMessage(`Evaluate and propose a fix for engineering advisory: ${w.title}`);
                    }}
                    className="w-full text-left text-xs text-[#315EDE] hover:underline flex items-center justify-between pt-1 font-bold"
                  >
                    <span>Evaluate with Copilot</span>
                    <ArrowUpRight size={12} />
                  </button>
                </div>
              ))
            ) : (
              <div className="p-8 text-center text-[#64708A] font-mono text-xs bg-[#FFFFFF] dark:bg-[#172033] rounded-[10px] border border-[#D9DFED] dark:border-[#28344E]">
                {activeProject
                  ? 'No pending advisories. Active parameters satisfy verified solid mechanics criteria.'
                  : 'Create or select a project to run automated engineering checks.'}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 6. Active Design Warnings */}
      {engineeringWarnings.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-[#C78B3B] uppercase tracking-wider font-mono flex items-center gap-1.5">
              <AlertTriangle size={15} />
              Active Design Advisories ({engineeringWarnings.length})
            </h3>
            <button
              onClick={() => setIsWarningsDrawerOpen(true)}
              className="text-xs text-[#C78B3B] hover:underline font-bold"
            >
              Open Diagnostics Drawer →
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {engineeringWarnings.map((warning) => (
              <div
                key={warning.id}
                className="p-3.5 rounded-[10px] bg-[#FFFFFF] dark:bg-[#172033] border border-[#C78B3B]/30 shadow-panel flex items-start gap-3"
              >
                <AlertTriangle size={15} className="text-[#C78B3B] shrink-0 mt-0.5" />
                <div className="flex-1">
                  <div className="flex justify-between items-baseline">
                    <h4 className="text-xs font-bold text-[#172033] dark:text-[#FFFFFF]">{warning.title}</h4>
                    <span className="text-[10px] font-mono text-[#C78B3B] uppercase font-bold">
                      {warning.severity}
                    </span>
                  </div>
                  <p className="text-xs text-[#64708A] mt-0.5">{warning.reason}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
