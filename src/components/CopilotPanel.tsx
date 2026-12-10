import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Send,
  Minimize2,
  Plus,
  History,
  Copy,
  Check,
  Bookmark,
  Sparkles,
  ChevronDown,
  ChevronRight,
  ShieldAlert,
  Calculator,
  Lightbulb,
  Info,
  Target,
  RefreshCw,
  Bot,
  Play,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  FileText,
  Shield,
  Workflow,
  ListOrdered,
  Download,
  Layers,
  Activity,
  FileCheck,
  X,
  ArrowLeft,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { CopilotMessage, MessageType, ProviderStatusInfo } from '../types';
import { approveToolProposal, fetchChatProviderStatus, rejectToolProposal } from '../services/chatApi';
import { agentWorkflowApi, AgenticWorkflowDTO } from '../services/agentWorkflowApi';
import EngineeringResultCard from './EngineeringResultCard';
import ProposedChangeCard from './ProposedChangeCard';
import AgentTelemetryCard from './AgentTelemetryCard';
import MvpShaftCopilotView from './MvpShaftCopilotView';

const SUGGESTED_PROMPTS = [
  'Check this shaft design',
  'Size diameter for FoS 2.5',
  'Recommend a stronger alloy',
  'Run full stress analysis',
  'Generate engineering report',
  'Explain safety factor calculation',
];

const WORKFLOW_TEMPLATES = [
  {
    type: 'component_engineering_analysis',
    title: 'Workflow B: Complete Component Analysis',
    description: 'Validates inputs, runs shaft stress/fatigue/bearing checks, 9-point verification, and saves report.',
    icon: Sparkles,
    badge: 'Mechanics + Fatigue + Bearing',
  },
  {
    type: 'cad_to_manufacturing',
    title: 'Workflow C: CAD to Manufacturing (Verified)',
    description: 'Inspects uploaded STEP/IGES files, features, DFM rules, CNC machine envelopes, process plan, and configured pricing.',
    icon: Layers,
    badge: 'B-Rep + DFM + Plan',
  },
  {
    type: 'cam_program_inspection',
    title: 'Workflow D: CAM Program & Safety Inspection',
    description: 'Parses uploaded G-code, checks unsupported commands, machine bounds, and conditional collision simulation.',
    icon: FileCheck,
    badge: 'Toolpath & Safety',
  },
  {
    type: 'manufacturing_optimization',
    title: 'Workflow E: Manufacturing Strategy Optimization',
    description: 'Compares milling, turning, and multi-axis strategies with human approval gate before plan replacement.',
    icon: Target,
    badge: 'Approval-Gated Strategy',
  },
  {
    type: 'change_impact_analysis',
    title: 'Workflow F: Change Impact & Draft Revision',
    description: 'Marks stale artifacts, preserves approved baselines, creates draft revision, and re-runs affected calculations.',
    icon: RefreshCw,
    badge: 'Revision & Stale Impact',
  },
  {
    type: 'complete_manufacturing_report',
    title: 'Workflow G: Unified Engineering Report',
    description: 'Aggregates verified CAD, calculations, DFM, plans, pricing audit, and explicit missing evidence into PDF/JSON.',
    icon: FileText,
    badge: 'Full Dossier & Evidence',
  },
  {
    type: 'complete_manufacturing_simulation',
    title: 'CNC Simulation & Stability Evaluation',
    description: 'Kinematic collision detection, material removal, and Altintas-Budak stability only when modal data exists.',
    icon: Activity,
    badge: 'Kinematic & Modal Check',
  },
];

function getGovernanceBadge(tier: string) {
  switch (tier) {
    case 'READ_ONLY':
      return (
        <span className="inline-flex items-center gap-1 text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] border border-[#BFDBFE] dark:border-[#2563EB]/40 font-semibold">
          <Shield size={9} /> Read Only
        </span>
      );
    case 'REVERSIBLE':
      return (
        <span className="inline-flex items-center gap-1 text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] bg-[#FFFBEB] dark:bg-[#451A03]/30 text-[#D97706] border border-[#FDE68A] dark:border-[#D97706]/40 font-semibold">
          <RefreshCw size={9} /> Reversible
        </span>
      );
    case 'HIGH_IMPACT':
      return (
        <span className="inline-flex items-center gap-1 text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] bg-[#FEF2F2] dark:bg-[#450A0A]/30 text-[#DC2626] border border-[#FECACA] dark:border-[#DC2626]/40 font-semibold">
          <AlertTriangle size={9} /> High Impact
        </span>
      );
    default:
      return null;
  }
}

function getStepStatusIcon(status: string) {
  switch (status) {
    case 'COMPLETED':
      return <CheckCircle2 size={13} className="text-[#16A34A] shrink-0" />;
    case 'RUNNING':
      return <RefreshCw size={13} className="text-[#2563EB] animate-spin shrink-0" />;
    case 'FAILED':
      return <XCircle size={13} className="text-[#DC2626] shrink-0" />;
    case 'WAITING_FOR_APPROVAL':
      return <AlertTriangle size={13} className="text-[#D97706] shrink-0" />;
    case 'PENDING':
    default:
      return <Clock size={13} className="text-[#94A3B8] shrink-0" />;
  }
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-[#172033] dark:text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="px-1 py-0.5 rounded-[4px] bg-[#E2E8F0]/70 dark:bg-[#101A2B] text-[#2563EB] font-mono text-[11px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={key++} className="italic text-[#475569] dark:text-[#94A3B8]">
          {token.slice(1, -1)}
        </em>
      );
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function FormattedCopilotMessage({ content }: { content: string }) {
  const lines = content.split('\n');
  return (
    <div className="space-y-1 text-[12px] text-[#172033] dark:text-[#F0F4FA] leading-relaxed font-sans select-text break-words">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        if (trimmed.startsWith('#### ')) {
          return (
            <h4 key={i} className="text-[11px] font-bold uppercase tracking-wider text-[#64748B] pt-1">
              {renderInlineMarkdown(trimmed.slice(5))}
            </h4>
          );
        }
        if (trimmed.startsWith('### ') || trimmed.startsWith('## ')) {
          const text = trimmed.replace(/^#{2,3}\s+/, '');
          return (
            <h3 key={i} className="text-[12.5px] font-bold text-[#172033] dark:text-white pt-0.5">
              {renderInlineMarkdown(text)}
            </h3>
          );
        }
        if (trimmed.startsWith('- ') || trimmed.startsWith('• ')) {
          return (
            <div key={i} className="flex items-start gap-1.5 pl-1">
              <span className="text-[#2563EB] font-bold mt-0.5 shrink-0">•</span>
              <span className="min-w-0 flex-1">{renderInlineMarkdown(trimmed.slice(2))}</span>
            </div>
          );
        }
        if (trimmed.startsWith('> ')) {
          return (
            <blockquote
              key={i}
              className="pl-2.5 border-l-2 border-[#2563EB] text-[#475569] dark:text-[#94A3B8] italic"
            >
              {renderInlineMarkdown(trimmed.slice(2))}
            </blockquote>
          );
        }
        return <p key={i}>{renderInlineMarkdown(line)}</p>;
      })}
    </div>
  );
}

export default function CopilotPanel() {
  const {
    copilotMessages,
    sendCopilotMessage,
    applyRecommendation,
    runAnalysis,
    explainCalculation,
    copilotOpen,
    setCopilotOpen,
    activeProject,
    designParams,
    selectedMaterial,
    selectedComponent,
    syncCopilotAction,
    setActivePage,
    isStreaming,
    conversationThreads,
    activeThreadId,
    createNewConversation,
    switchConversation,
    savedMessageIds,
    toggleSaveMessage,
    setIsOptimizationModalOpen,
    setIsProblemModalOpen,
    setIsCompareModalOpen,
  } = useApp();

  const [input, setInput] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedStages, setExpandedStages] = useState<Record<string, boolean>>({
    'msg-3-RECOMMENDATION': true,
  });
  const [providerStatus, setProviderStatus] = useState<ProviderStatusInfo | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Agentic Workflows State
  const [activeTab, setActiveTab] = useState<'chat' | 'mvp' | 'workflows'>('chat');
  const [workflows, setWorkflows] = useState<AgenticWorkflowDTO[]>([]);
  const [selectedWorkflow, setSelectedWorkflow] = useState<AgenticWorkflowDTO | null>(null);
  const [isExecutingWorkflow, setIsExecutingWorkflow] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportMarkdown, setReportMarkdown] = useState<string | null>(null);
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [reportCopied, setReportCopied] = useState(false);

  const loadWorkflows = useCallback(async () => {
    try {
      const projId = activeProject?.id || 'p-1';
      const list = await agentWorkflowApi.listProjectWorkflows(projId);
      setWorkflows(list);
      setSelectedWorkflow((prev) => (prev ? list.find((w) => w.id === prev.id) || null : null));
    } catch {
      // ignore unreachable workflow endpoint
    }
  }, [activeProject?.id]);

  useEffect(() => {
    setSelectedWorkflow(null);
  }, [activeProject?.id]);

  useEffect(() => {
    if (activeTab === 'workflows') {
      loadWorkflows();
    }
  }, [activeTab, loadWorkflows]);

  const handleLaunchWorkflow = async (workflowType: string, title: string) => {
    setIsExecutingWorkflow(true);
    setWorkflowError(null);
    try {
      const projId = activeProject?.id || 'p-1';
      const created = await agentWorkflowApi.createWorkflow({
        projectId: projId,
        workflowType,
        title,
        inputParameters: {
          material: selectedMaterial.name,
          diameter: designParams.diameter,
          torque: designParams.torque,
          rpm: designParams.rpm,
          safetyFactor: designParams.safetyFactor,
        },
      });
      setSelectedWorkflow(created);
      const executed = await agentWorkflowApi.executeWorkflow(created.id);
      setSelectedWorkflow(executed);
      await loadWorkflows();
    } catch (err: any) {
      setWorkflowError(err.message || 'Workflow execution failed');
    } finally {
      setIsExecutingWorkflow(false);
    }
  };

  const handleCancelActiveWorkflow = async () => {
    if (!selectedWorkflow) return;
    try {
      const updated = await agentWorkflowApi.cancelWorkflow(selectedWorkflow.id, 'User cancelled from UI');
      setSelectedWorkflow(updated);
      await loadWorkflows();
    } catch (err: any) {
      setWorkflowError(err.message || 'Failed to cancel workflow');
    }
  };

  const handleResumeWorkflow = async () => {
    if (!selectedWorkflow) return;
    setIsExecutingWorkflow(true);
    setWorkflowError(null);
    try {
      const resumed = await agentWorkflowApi.resumeWorkflow(selectedWorkflow.id);
      setSelectedWorkflow(resumed);
      await loadWorkflows();
    } catch (err: any) {
      setWorkflowError(err.message || 'Failed to resume workflow');
    } finally {
      setIsExecutingWorkflow(false);
    }
  };

  const handleDecideApproval = async (approvalId: string, decision: 'APPROVED' | 'REJECTED') => {
    if (!selectedWorkflow) return;
    setIsExecutingWorkflow(true);
    setWorkflowError(null);
    try {
      const updated = await agentWorkflowApi.decideApproval(
        selectedWorkflow.id,
        approvalId,
        decision,
        decision === 'APPROVED' ? 'Approved in CopilotPanel' : 'Rejected in CopilotPanel'
      );
      setSelectedWorkflow(updated);
      await loadWorkflows();
    } catch (err: any) {
      setWorkflowError(err.message || 'Failed to process approval');
    } finally {
      setIsExecutingWorkflow(false);
    }
  };

  const handleOpenReport = async (wf: AgenticWorkflowDTO) => {
    if (wf.reportMarkdown) {
      setReportMarkdown(wf.reportMarkdown);
      setShowReportModal(true);
    } else {
      try {
        const md = await agentWorkflowApi.getReport(wf.id);
        setReportMarkdown(md);
        setShowReportModal(true);
      } catch (err: any) {
        setWorkflowError(err.message || 'Could not load report');
      }
    }
  };

  const handleCopyReport = () => {
    if (!reportMarkdown) return;
    navigator.clipboard.writeText(reportMarkdown);
    setReportCopied(true);
    setTimeout(() => setReportCopied(false), 2000);
  };

  const handleDownloadReport = () => {
    if (!reportMarkdown) return;
    const blob = new Blob([reportMarkdown], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `engineering-report-${selectedWorkflow?.id || 'run'}.md`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);

  const refreshStatus = useCallback(async (force = false) => {
    setIsRefreshing(true);
    try {
      const status = await fetchChatProviderStatus(force);
      setProviderStatus(status);
    } catch {
      // ignore unreachable backend status
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (messagesContainerRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    }
  }, [copilotMessages, isStreaming, copilotOpen]);

  // Auto-grow composer up to 96px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, [input]);

  const submitPrompt = () => {
    if (!input.trim() || isStreaming) return;
    sendCopilotMessage(input.trim());
    setInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitPrompt();
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitPrompt();
    }
  };

  const handleCopy = (msg: CopilotMessage) => {
    navigator.clipboard.writeText(msg.content);
    setCopiedId(msg.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const toggleReasoningStage = (stageKey: string) => {
    setExpandedStages((prev) => ({ ...prev, [stageKey]: !prev[stageKey] }));
  };

  const getBadgeForType = (type?: MessageType) => {
    switch (type) {
      case 'recommendation':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] border border-[#BFDBFE] dark:border-[#2563EB]/40 font-semibold">
            <Lightbulb size={10} /> Recommendation
          </span>
        );
      case 'calculation':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] border border-[#BFDBFE] dark:border-[#2563EB]/40 font-semibold">
            <Calculator size={10} /> Analytical Verification
          </span>
        );
      case 'warning':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] bg-[#FFFBEB] text-[#D97706] border border-[#FDE68A] font-semibold">
            <ShieldAlert size={10} /> Design Warning
          </span>
        );
      case 'explanation':
        return (
          <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-[4px] bg-[#F1F5F9] dark:bg-[#1B2942] text-[#475569] dark:text-[#CBD5E1] border border-[#E2E8F0] dark:border-[#334155] font-semibold">
            <Info size={10} /> Theory & Derivation
          </span>
        );
      default:
        return null;
    }
  };

  const renderHeaderStatusBadge = () => {
    if (isStreaming) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#EFF6FF] dark:bg-[#1B2942] border border-[#BFDBFE] dark:border-[#2563EB]/40 text-[10px] font-medium text-[#2563EB]">
          <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB] animate-ping" />
          <span>Running</span>
        </span>
      );
    }
    if (providerStatus?.status === 'connected') {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F0FDF4] dark:bg-[#052E16]/40 border border-[#BBF7D0] dark:border-[#16A34A]/40 text-[10px] font-medium text-[#16A34A]"
          title={providerStatus.displayStatus}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" />
          <span>Online</span>
        </span>
      );
    }
    if (providerStatus?.status === 'failed') {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#DC2626]/40 text-[10px] font-medium text-[#DC2626]"
          title={providerStatus.error || providerStatus.details || providerStatus.displayStatus}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#DC2626]" />
          <span>Provider Offline</span>
        </span>
      );
    }
    if (providerStatus?.status === 'offline' || providerStatus?.status === 'unconfigured') {
      return (
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFFBEB] dark:bg-[#451A03]/40 border border-[#FDE68A] dark:border-[#D97706]/40 text-[10px] font-medium text-[#D97706]"
          title={providerStatus.details || providerStatus.displayStatus}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />
          <span>Local Solver</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F1F5F9] dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] text-[10px] font-medium text-[#64748B]">
        <span className="w-1.5 h-1.5 rounded-full bg-[#94A3B8]" />
        <span>Checking Solver...</span>
      </span>
    );
  };

  if (!copilotOpen) {
    return (
      <>
        {/* Desktop/Laptop Collapsed Rail Button (never overlaps bottom dock cards) */}
        <div className="hidden lg:flex h-full bg-white dark:bg-[#101A2B] border-l border-[#E2E8F0] dark:border-[#1E2D45] flex-col items-center py-3 w-10 shrink-0 select-none">
          <button
            onClick={() => setCopilotOpen(true)}
            className="p-2 text-[#2563EB] hover:bg-[#EFF6FF] dark:hover:bg-[#1B2942] rounded-[6px] transition-colors"
            title="Expand MechAI Copilot"
          >
            <Sparkles size={16} />
          </button>
        </div>

        {/* Mobile/Tablet Floating Pill (< lg) */}
        <button
          onClick={() => setCopilotOpen(true)}
          className="lg:hidden fixed bottom-4 right-4 z-30 px-3 py-2 rounded-[8px] bg-[#2563EB] text-white shadow-lg hover:bg-[#1D4ED8] transition-transform active:scale-95 text-[11px] font-semibold flex items-center gap-1.5"
          title="Open MechAI Copilot"
        >
          <Sparkles size={14} />
          <span>MechAI Copilot</span>
        </button>
      </>
    );
  }

  return (
    <>
      {/* Backdrop when rendered as drawer below 1024px */}
      <div
        className="fixed inset-0 bg-[#0F172A]/40 backdrop-blur-xs z-30 lg:hidden animate-fade-in"
        onClick={() => setCopilotOpen(false)}
      />

      <aside className="fixed inset-y-0 right-0 z-40 w-full sm:w-[360px] lg:static lg:z-auto lg:w-[324px] 2xl:w-[370px] h-full bg-white dark:bg-[#101A2B] border-l border-[#E2E8F0] dark:border-[#1E2D45] flex flex-col font-sans shrink-0 shadow-2xl lg:shadow-none transition-all duration-200 select-none">
        {/* Header */}
        <div className="h-11 px-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-between gap-1.5 shrink-0 bg-white dark:bg-[#101A2B]">
          <div className="flex items-center gap-1.5 min-w-0">
            <div className="w-6 h-6 rounded-[6px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] flex items-center justify-center shrink-0">
              <Sparkles size={13} />
            </div>
            <span className="text-[#172033] dark:text-white font-semibold text-[12.5px] tracking-tight truncate">
              MechAI Copilot
            </span>
            <span className="shrink-0">{renderHeaderStatusBadge()}</span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              onClick={createNewConversation}
              className="p-1.5 text-[#64748B] hover:text-[#172033] dark:hover:text-white hover:bg-[#F1F5F9] dark:hover:bg-[#1B2942] rounded-[5px] transition-colors"
              title="New Engineering Thread"
            >
              <Plus size={14} />
            </button>
            <button
              onClick={() => setShowHistory(!showHistory)}
              className={`p-1.5 rounded-[5px] transition-colors ${
                showHistory
                  ? 'bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB]'
                  : 'text-[#64748B] hover:text-[#172033] dark:hover:text-white hover:bg-[#F1F5F9] dark:hover:bg-[#1B2942]'
              }`}
              title="Conversation History"
            >
              <History size={14} />
            </button>
            <button
              onClick={() => refreshStatus(true)}
              className="p-1.5 text-[#64748B] hover:text-[#172033] dark:hover:text-white hover:bg-[#F1F5F9] dark:hover:bg-[#1B2942] rounded-[5px] transition-colors"
              title={providerStatus?.displayStatus || 'Refresh Agent Connection'}
            >
              <RefreshCw size={12} className={isRefreshing ? 'animate-spin' : ''} />
            </button>
            <button
              onClick={() => setCopilotOpen(false)}
              className="p-1.5 text-[#64748B] hover:text-[#172033] dark:hover:text-white hover:bg-[#F1F5F9] dark:hover:bg-[#1B2942] rounded-[5px] transition-colors"
              title="Collapse Copilot"
            >
              <Minimize2 size={14} />
            </button>
          </div>
        </div>

        {/* Live Context Ribbon */}
        <div className="px-3.5 py-2 bg-[#F8FAFC] dark:bg-[#0D1526] border-b border-[#E2E8F0] dark:border-[#1E2D45] flex flex-col gap-0.5 shrink-0 text-[11px]">
          <div className="flex justify-between items-center gap-2 text-[#64748B]">
            <span className="truncate">
              Project:{' '}
              <strong className="text-[#172033] dark:text-white font-semibold">
                {activeProject ? activeProject.name : 'Workspace Session'}
              </strong>
            </span>
            <span className="text-[#2563EB] font-mono font-semibold shrink-0">{selectedMaterial.name}</span>
          </div>
          <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#64748B]">
            <span>
              ⌀{designParams.diameter}mm · {designParams.torque}N·m · {designParams.rpm}RPM
            </span>
            <span className="text-[#16A34A] font-semibold">FoS Target: {designParams.safetyFactor}×</span>
          </div>

          {selectedComponent && (
            <div className="mt-1 px-2 py-1 bg-white dark:bg-[#101A2B] border border-[#BFDBFE] dark:border-[#2563EB]/40 rounded-[6px] flex items-center justify-between text-[11px]">
              <div className="flex items-center gap-1.5 truncate">
                <Target size={11} className="text-[#2563EB] shrink-0" />
                <span className="truncate text-[#172033] dark:text-white">
                  Selected: <strong className="text-[#2563EB]">{selectedComponent.name}</strong>
                </span>
              </div>
              <button
                onClick={() => sendCopilotMessage(selectedComponent.suggestedPrompt)}
                className="text-[10px] text-[#2563EB] hover:underline font-mono font-bold shrink-0 ml-2"
              >
                Analyze →
              </button>
            </div>
          )}
        </div>

        {/* Navigation Mode Tabs: Chat vs Agentic Workflows */}
        <div className="flex border-b border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526] text-[11px] font-mono shrink-0">
          <button
            onClick={() => setActiveTab('chat')}
            className={`flex-1 py-1.5 px-2 flex items-center justify-center gap-1 transition-colors ${
              activeTab === 'chat'
                ? 'border-b-2 border-[#2563EB] text-[#2563EB] font-bold bg-white dark:bg-[#101A2B]'
                : 'text-[#64748B] hover:text-[#172033] dark:hover:text-white'
            }`}
          >
            <Bot size={12} />
            <span>Chat</span>
          </button>
          <button
            onClick={() => setActiveTab('mvp')}
            className={`flex-1 py-1.5 px-2 flex items-center justify-center gap-1 transition-colors ${
              activeTab === 'mvp'
                ? 'border-b-2 border-[#2563EB] text-[#2563EB] font-bold bg-white dark:bg-[#101A2B]'
                : 'text-[#64748B] hover:text-[#172033] dark:hover:text-white'
            }`}
          >
            <Sparkles size={12} />
            <span>Shaft MVP</span>
          </button>
          <button
            onClick={() => {
              setActiveTab('workflows');
              loadWorkflows();
            }}
            className={`flex-1 py-1.5 px-3 flex items-center justify-center gap-1.5 transition-colors relative ${
              activeTab === 'workflows'
                ? 'border-b-2 border-[#2563EB] text-[#2563EB] font-bold bg-white dark:bg-[#101A2B]'
                : 'text-[#64748B] hover:text-[#172033] dark:hover:text-white'
            }`}
          >
            <Workflow size={12} />
            <span>Agentic Workflows</span>
            {isExecutingWorkflow && (
              <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB] animate-ping" />
            )}
          </button>
        </div>

        {activeTab === 'mvp' ? (
          <div className="flex-1 min-h-0 overflow-hidden">
            <MvpShaftCopilotView />
          </div>
        ) : activeTab === 'workflows' ? (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0 select-text">
            {workflowError && (
              <div className="p-2.5 rounded-[6px] bg-[#FEF2F2] dark:bg-[#450A0A]/40 border border-[#FECACA] dark:border-[#DC2626]/40 text-[#DC2626] text-[11px] font-mono flex items-center justify-between">
                <span>{workflowError}</span>
                <button onClick={() => setWorkflowError(null)} className="p-1 text-[#DC2626]">
                  <X size={12} />
                </button>
              </div>
            )}

            {selectedWorkflow ? (
              <div className="space-y-3">
                {/* Workflow Detail Header */}
                <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F] space-y-2">
                  <div className="flex items-center justify-between">
                    <button
                      onClick={() => setSelectedWorkflow(null)}
                      className="text-[10px] text-[#2563EB] hover:underline font-mono flex items-center gap-1 font-semibold"
                    >
                      <ArrowLeft size={11} /> All Workflows
                    </button>
                    <span
                      className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-[4px] uppercase tracking-wider ${
                        selectedWorkflow.status === 'COMPLETED'
                          ? 'bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0]'
                          : selectedWorkflow.status === 'RUNNING'
                          ? 'bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] animate-pulse'
                          : selectedWorkflow.status === 'FAILED'
                          ? 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]'
                          : 'bg-[#FFFBEB] text-[#D97706] border border-[#FDE68A]'
                      }`}
                    >
                      {selectedWorkflow.status}
                    </span>
                  </div>

                  <div>
                    <h3 className="text-xs font-bold text-[#172033] dark:text-white">
                      {selectedWorkflow.title}
                    </h3>
                    <p className="text-[10px] text-[#64748B] font-mono mt-0.5">
                      Type: <code className="text-[#2563EB]">{selectedWorkflow.workflowType}</code> · ID:{' '}
                      <span className="font-mono">{selectedWorkflow.id.slice(0, 8)}...</span>
                    </p>
                  </div>

                  {/* Progress bar */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px] font-mono text-[#64748B]">
                      <span>Progress</span>
                      <span>
                        {selectedWorkflow.currentStepIndex} of {selectedWorkflow.totalSteps} steps completed
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-[#E2E8F0] dark:bg-[#1E2D45] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#2563EB] transition-all duration-300"
                        style={{
                          width: `${Math.round(
                            (selectedWorkflow.currentStepIndex / Math.max(selectedWorkflow.totalSteps, 1)) * 100
                          )}%`,
                        }}
                      />
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#E2E8F0] dark:border-[#24344F]">
                    {selectedWorkflow.status === 'RUNNING' && (
                      <button
                        onClick={handleCancelActiveWorkflow}
                        className="px-2.5 py-1 text-[11px] font-mono rounded-[6px] bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA] hover:bg-[#FEE2E2] transition-colors"
                      >
                        Cancel Execution
                      </button>
                    )}
                    {(selectedWorkflow.status === 'PARTIALLY_COMPLETED' || selectedWorkflow.status === 'FAILED') && (
                      <button
                        onClick={handleResumeWorkflow}
                        disabled={isExecutingWorkflow}
                        className="px-2.5 py-1 text-[11px] font-mono rounded-[6px] bg-[#FFFBEB] text-[#D97706] border border-[#FDE68A] hover:bg-[#FEF3C7] transition-colors font-semibold"
                      >
                        Resume From Checkpoint
                      </button>
                    )}
                    {(selectedWorkflow.status === 'COMPLETED' || selectedWorkflow.reportMarkdown) && (
                      <button
                        onClick={() => handleOpenReport(selectedWorkflow)}
                        className="px-2.5 py-1 text-[11px] font-mono rounded-[6px] bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition-colors flex items-center gap-1.5 font-semibold"
                      >
                        <FileText size={12} />
                        View Engineering Report
                      </button>
                    )}
                  </div>

                  {selectedWorkflow.status === 'WAITING_FOR_APPROVAL' &&
                    selectedWorkflow.approvals?.some((a) => a.status === 'PENDING') && (
                      <div className="p-2 rounded-[6px] bg-[#FFFBEB] dark:bg-[#451A03]/30 border border-[#FDE68A] space-y-2">
                        {selectedWorkflow.approvals
                          .filter((a) => a.status === 'PENDING')
                          .map((appr) => (
                            <div key={appr.id} className="space-y-1.5">
                              <div className="text-[11px] font-semibold text-[#92400E] dark:text-[#FCD34D]">
                                Approval Required: {appr.description}
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => handleDecideApproval(appr.id, 'APPROVED')}
                                  disabled={isExecutingWorkflow}
                                  className="px-2.5 py-1 text-[10px] font-mono font-semibold rounded bg-[#16A34A] text-white hover:bg-[#15803D]"
                                >
                                  Approve & Continue
                                </button>
                                <button
                                  onClick={() => handleDecideApproval(appr.id, 'REJECTED')}
                                  disabled={isExecutingWorkflow}
                                  className="px-2.5 py-1 text-[10px] font-mono font-semibold rounded bg-[#DC2626] text-white hover:bg-[#B91C1C]"
                                >
                                  Reject
                                </button>
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                </div>

                {/* Steps Timeline */}
                <div className="space-y-2">
                  <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#64748B] flex items-center gap-1">
                    <ListOrdered size={12} /> Execution Steps
                  </div>

                  <div className="space-y-1.5">
                    {selectedWorkflow.steps?.map((step) => (
                      <div
                        key={step.id}
                        className="p-2.5 rounded-[6px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {getStepStatusIcon(step.status)}
                            <span className="text-[11px] font-semibold text-[#172033] dark:text-white truncate">
                              {step.stepOrder}. {step.name}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {step.verificationStatus && (
                              <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB]">
                                {step.verificationStatus}
                              </span>
                            )}
                            {step.durationMs !== null && (
                              <span className="text-[10px] font-mono text-[#64748B]">
                                {step.durationMs}ms
                              </span>
                            )}
                            <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B2942] text-[#64748B]">
                              {step.status}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[10px] text-[#64748B] font-mono">
                          <span className="truncate">
                            Tool: <code className="text-[#2563EB]">{step.toolName}</code>
                            {step.dependencies?.length ? ` · deps: ${step.dependencies.join(', ')}` : ''}
                          </span>
                          {getGovernanceBadge(
                            step.requiresApproval || step.toolName === 'approve_manufacturing_handoff' ? 'HIGH_IMPACT' : 'READ_ONLY'
                          )}
                        </div>

                        {step.errorMessage && (
                          <div className="p-1.5 rounded bg-[#FEF2F2] dark:bg-[#450A0A]/40 text-[#DC2626] text-[10px] font-mono">
                            {step.errorMessage}
                          </div>
                        )}

                        {step.outputData && (
                          <div className="p-1.5 rounded bg-[#F8FAFC] dark:bg-[#0D1526] text-[#475569] dark:text-[#94A3B8] text-[10px] font-mono max-h-20 overflow-y-auto">
                            {step.outputData.featureCount !== undefined && (
                              <div>Features Recognized: <strong>{step.outputData.featureCount}</strong></div>
                            )}
                            {step.outputData.dfmFindingsCount !== undefined && (
                              <div>DFM Findings: <strong>{step.outputData.dfmFindingsCount}</strong> (Issues: {step.outputData.issueCount || 0})</div>
                            )}
                            {step.outputData.machineId && (
                              <div>Selected CNC: <strong>{step.outputData.machineName || step.outputData.machineId}</strong></div>
                            )}
                            {step.outputData.totalCycleTimeMinutes !== undefined && (
                              <div>
                                Estimated Cycle Time: <strong>{Number(step.outputData.totalCycleTimeMinutes).toFixed(1)} min</strong>
                                {step.outputData.totalEstimatedCostUsd != null && (
                                  <> (Cost: ${Number(step.outputData.totalEstimatedCostUsd).toFixed(2)})</>
                                )}
                              </div>
                            )}
                            {step.outputData.collisionDetected !== undefined && (
                              <div>Collision Detected: <strong className={step.outputData.collisionDetected ? 'text-[#DC2626]' : 'text-[#16A34A]'}>{step.outputData.collisionDetected ? 'YES' : 'NO'}</strong></div>
                            )}
                            {step.outputData.stabilityStatus && (
                              <div>Dynamic Stability: <strong>{step.outputData.stabilityStatus}</strong></div>
                            )}
                            {step.outputData.success !== undefined && !step.outputData.featureCount && (
                              <div>Status: <strong>{step.outputData.success ? 'Success' : 'Failed'}</strong></div>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Workflow Templates */}
                <div className="space-y-1.5">
                  <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#64748B]">
                    Autonomous Engineering Workflows
                  </span>

                  <div className="grid grid-cols-1 gap-2">
                    {WORKFLOW_TEMPLATES.map((tpl) => {
                      const Icon = tpl.icon;
                      return (
                        <div
                          key={tpl.type}
                          className="p-3 rounded-[8px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] hover:border-[#BFDBFE] dark:hover:border-[#2563EB]/40 transition-all space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <div className="w-7 h-7 rounded-[6px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] flex items-center justify-center shrink-0">
                                <Icon size={14} />
                              </div>
                              <div>
                                <h4 className="text-xs font-bold text-[#172033] dark:text-white leading-tight">
                                  {tpl.title}
                                </h4>
                                <span className="inline-block text-[9px] font-mono text-[#2563EB] bg-[#EFF6FF] dark:bg-[#1B2942] px-1 py-0.2 rounded mt-0.5">
                                  {tpl.badge}
                                </span>
                              </div>
                            </div>
                          </div>

                          <p className="text-[11px] text-[#64748B] leading-relaxed">
                            {tpl.description}
                          </p>

                          <button
                            onClick={() => handleLaunchWorkflow(tpl.type, tpl.title)}
                            disabled={isExecutingWorkflow}
                            className="w-full py-1.5 px-3 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors font-mono"
                          >
                            <Play size={11} fill="currentColor" />
                            <span>{isExecutingWorkflow ? 'Executing Workflow...' : 'Run Autonomous Workflow'}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Recent Executions */}
                {workflows.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-[#E2E8F0] dark:border-[#1E2D45]">
                    <div className="flex items-center justify-between text-[10px] font-mono font-bold uppercase tracking-wider text-[#64748B]">
                      <span>Recent Workflows</span>
                      <button onClick={loadWorkflows} className="text-[#2563EB] hover:underline">
                        Refresh
                      </button>
                    </div>

                    <div className="space-y-1">
                      {workflows.slice(0, 5).map((wf) => (
                        <button
                          key={wf.id}
                          onClick={() => setSelectedWorkflow(wf)}
                          className="w-full text-left p-2 rounded-[6px] bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] hover:border-[#2563EB] transition-colors flex items-center justify-between"
                        >
                          <div className="min-w-0 pr-2">
                            <div className="text-[11px] font-semibold text-[#172033] dark:text-white truncate">
                              {wf.title}
                            </div>
                            <div className="text-[9px] text-[#64748B] font-mono truncate">
                              {new Date(wf.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {wf.steps?.length || 0} steps
                            </div>
                          </div>
                          <span
                            className={`text-[9px] font-mono px-1.5 py-0.5 rounded uppercase font-semibold shrink-0 ${
                              wf.status === 'COMPLETED'
                                ? 'bg-[#F0FDF4] text-[#16A34A]'
                                : wf.status === 'RUNNING'
                                ? 'bg-[#EFF6FF] text-[#2563EB]'
                                : wf.status === 'FAILED'
                                ? 'bg-[#FEF2F2] text-[#DC2626]'
                                : 'bg-[#FFFBEB] text-[#D97706]'
                            }`}
                          >
                            {wf.status}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* History Drawer */}
            {showHistory && (
              <div className="bg-[#F8FAFC] dark:bg-[#0D1526] border-b border-[#E2E8F0] dark:border-[#1E2D45] p-3 animate-fade-in z-20 space-y-2">
                <div className="flex items-center justify-between text-[10px] text-[#64748B] font-mono uppercase tracking-wider font-bold">
                  <span>Engineering Sessions</span>
                  <button
                    onClick={() => {
                      createNewConversation();
                      setShowHistory(false);
                    }}
                    className="text-[#2563EB] hover:underline font-semibold"
                  >
                    + New Thread
                  </button>
                </div>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {conversationThreads.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => {
                        switchConversation(t.id);
                        setShowHistory(false);
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded-[6px] text-[11px] flex justify-between items-center transition-colors font-mono ${
                        t.id === activeThreadId
                          ? 'bg-white dark:bg-[#1B2942] text-[#2563EB] font-semibold border border-[#BFDBFE] dark:border-[#2563EB]/40'
                          : 'text-[#64748B] hover:bg-white dark:hover:bg-[#1B2942] hover:text-[#172033] dark:hover:text-white'
                      }`}
                    >
                      <span className="truncate">{t.title}</span>
                      <span className="text-[10px] text-[#94A3B8] shrink-0 ml-2">
                        {new Date(t.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

        {/* Messages Feed */}
        <div ref={messagesContainerRef} className="flex-1 overflow-y-auto p-3.5 space-y-3 min-h-0">
          {copilotMessages.length === 0 ? (
            <div className="space-y-3 py-2">
              <div className="p-3 rounded-[8px] bg-[#F8FAFC] dark:bg-[#162236] border border-[#E2E8F0] dark:border-[#24344F]">
                <div className="flex items-center gap-2 mb-1.5">
                  <div className="w-6 h-6 rounded-[6px] bg-[#111B2C] text-white flex items-center justify-center">
                    <Bot size={13} />
                  </div>
                  <span className="text-[12px] font-semibold text-[#172033] dark:text-white">
                    Engineering Copilot Ready
                  </span>
                </div>
                <p className="text-[12px] text-[#64748B] leading-relaxed">
                  Project loaded for <strong className="text-[#172033] dark:text-white">{designParams.torque} N·m</strong> at{' '}
                  <strong className="text-[#172033] dark:text-white">{designParams.rpm} RPM</strong> using{' '}
                  <strong className="text-[#2563EB]">{selectedMaterial.name}</strong>. Ask me to run analysis, resize geometry, or generate reports.
                </p>
              </div>

              <div className="space-y-1.5">
                <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#64748B]">
                  Suggested Actions
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {SUGGESTED_PROMPTS.map((prompt, idx) => (
                    <button
                      key={idx}
                      onClick={() => sendCopilotMessage(prompt)}
                      className="text-[11px] px-2.5 py-1.5 rounded-[6px] bg-[#EFF6FF] dark:bg-[#1B2942] hover:bg-[#DBEAFE] text-[#2563EB] border border-[#BFDBFE] dark:border-[#2563EB]/40 font-medium transition-colors text-left"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            copilotMessages.map((msg) => {
              const isAssistant = msg.role === 'assistant';
              const isSaved = savedMessageIds.has(msg.id);
              const isCopied = copiedId === msg.id;

              return (
                <div key={msg.id} className={`flex flex-col ${isAssistant ? 'items-start' : 'items-end'}`}>
                  <div
                    className={`max-w-[95%] rounded-[8px] p-3 text-[12px] leading-relaxed ${
                      isAssistant
                        ? 'bg-[#F8FAFC] dark:bg-[#162236] text-[#172033] dark:text-[#F0F4FA] border border-[#E2E8F0] dark:border-[#24344F]'
                        : 'bg-[#EFF6FF] dark:bg-[#1B2942] text-[#172033] dark:text-white border border-[#BFDBFE] dark:border-[#2563EB]/40'
                    }`}
                  >
                    {isAssistant && (
                      <div className="flex items-center justify-between mb-2 pb-1.5 border-b border-[#E2E8F0] dark:border-[#24344F]">
                        <div className="flex items-center gap-1.5">
                          <div className="w-5 h-5 rounded-[4px] bg-[#111B2C] text-white flex items-center justify-center shrink-0">
                            <Bot size={11} />
                          </div>
                          {getBadgeForType(msg.type)}
                        </div>
                        <div className="flex items-center gap-1 text-[#64748B]">
                          <button
                            onClick={() => handleCopy(msg)}
                            className="hover:text-[#172033] dark:hover:text-white p-0.5 rounded transition-colors"
                            title="Copy response"
                          >
                            {isCopied ? <Check size={12} className="text-[#16A34A]" /> : <Copy size={12} />}
                          </button>
                          <button
                            onClick={() => toggleSaveMessage(msg.id)}
                            className={`p-0.5 rounded transition-colors ${
                              isSaved ? 'text-[#D97706]' : 'hover:text-[#172033] dark:hover:text-white'
                            }`}
                            title={isSaved ? 'Bookmarked' : 'Bookmark response'}
                          >
                            <Bookmark size={12} fill={isSaved ? 'currentColor' : 'none'} />
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Message Text */}
                    <FormattedCopilotMessage content={msg.content} />

                    {/* Structured Data Grid */}
                    {msg.structuredData && msg.structuredData.length > 0 && (
                      <div className="mt-2.5 grid grid-cols-2 gap-1.5 bg-white dark:bg-[#101A2B] p-2 rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F]">
                        {msg.structuredData.map((data, idx) => (
                          <div key={idx} className="flex flex-col">
                            <span className="text-[#64748B] text-[10px] uppercase font-mono font-semibold">
                              {data.label}
                            </span>
                            <span className="text-[#172033] dark:text-white text-[12px] font-mono font-semibold tabular-nums truncate">
                              {data.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Analytical Reasoning Chain */}
                    {msg.reasoningChain && msg.reasoningChain.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-[#E2E8F0] dark:border-[#24344F] space-y-1.5">
                        <div className="flex items-center gap-1 text-[10px] font-mono font-bold text-[#64748B] uppercase tracking-wider">
                          <Sparkles size={10} className="text-[#2563EB]" />
                          Reasoning Chain
                        </div>

                        <div className="space-y-1">
                          {msg.reasoningChain.map((step, sIdx) => {
                            const stageKey = `${msg.id}-${step.stage}`;
                            const isExpanded = expandedStages[stageKey] ?? step.expanded;

                            return (
                              <div
                                key={sIdx}
                                className="bg-white dark:bg-[#101A2B] rounded-[6px] border border-[#E2E8F0] dark:border-[#24344F] overflow-hidden text-xs"
                              >
                                <button
                                  onClick={() => toggleReasoningStage(stageKey)}
                                  className="w-full px-2 py-1.5 flex items-center justify-between hover:bg-[#F8FAFC] dark:hover:bg-[#1B2942] transition-colors text-left font-mono"
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="px-1.5 py-0.5 rounded-[4px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[9px] font-bold text-[#2563EB] shrink-0">
                                      {step.stage}
                                    </span>
                                    <span className="text-[#172033] dark:text-white truncate text-[11px] font-medium">
                                      {step.summary}
                                    </span>
                                  </div>
                                  {isExpanded ? (
                                    <ChevronDown size={12} className="text-[#64748B] shrink-0" />
                                  ) : (
                                    <ChevronRight size={12} className="text-[#64748B] shrink-0" />
                                  )}
                                </button>

                                {isExpanded && (
                                  <div className="p-2 text-[#64748B] dark:text-[#94A3B8] font-mono text-[10px] leading-relaxed border-t border-[#E2E8F0] dark:border-[#24344F]">
                                    {step.details}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Agent Telemetry & Tool Execution Steps */}
                    <AgentTelemetryCard
                      operationState={msg.operationState}
                      toolLogs={msg.toolExecutionLogs}
                      requirements={msg.requirements}
                      verificationSummary={msg.verificationSummary}
                      workflowSnapshot={msg.workflowSnapshot}
                      deepLinks={msg.deepLinks}
                      onNavigate={(page) => setActivePage(page as any)}
                      onInspectWorkflow={(wf) => {
                        setSelectedWorkflow(wf);
                        setActiveTab('workflows');
                        loadWorkflows();
                      }}
                    />

                    {/* Human-In-The-Loop Proposed Engineering Change */}
                    {msg.proposedChange && (
                      <ProposedChangeCard
                        proposedChange={msg.proposedChange}
                        onApprove={async (payload) => {
                          if (msg.proposedChange?.approvalRequestId) {
                            const res = await approveToolProposal(msg.proposedChange.approvalRequestId);
                            if (res.execution && !res.execution.executed) {
                              throw new Error(res.execution.error || 'Approved execution failed on server');
                            }
                            if (res.action) {
                              await syncCopilotAction(res.action);
                            } else if (res.project) {
                              await syncCopilotAction({ type: 'project_updated', project: res.project });
                            } else {
                              const nextParams = res.project?.parameters || res.action?.parameters || payload;
                              if (nextParams && Object.keys(nextParams).length > 0) {
                                applyRecommendation(nextParams);
                              }
                            }
                          } else {
                            applyRecommendation(payload);
                          }
                        }}
                        onReject={async () => {
                          if (msg.proposedChange?.approvalRequestId) {
                            await rejectToolProposal(msg.proposedChange.approvalRequestId);
                          }
                        }}
                      />
                    )}

                    {/* Verified Engineering Result Block */}
                    {msg.engineeringResult && (
                      <EngineeringResultCard
                        result={msg.engineeringResult}
                        onApply={(payload) => applyRecommendation(payload)}
                      />
                    )}

                    {/* Contextual Action Buttons */}
                    {(() => {
                      const rawActions = msg.actions || [];
                      const visibleActions = rawActions
                        .map((a: any) => {
                          if (!a || typeof a !== 'object') return null;
                          if (typeof a.label === 'string' && a.label.trim().length > 0) {
                            return a;
                          }
                          // Internal backend sync events are already handled by AppContext / ResultCard
                          if (
                            a.type === 'proposed_dimension_change' &&
                            !msg.engineeringResult &&
                            !msg.proposedChange &&
                            a.proposedValue !== undefined
                          ) {
                            return {
                              label: `Apply ⌀${a.proposedValue} ${a.unit || 'mm'}`,
                              type: 'apply',
                              payload: { [a.parameter || 'diameter']: a.proposedValue },
                            };
                          }
                          if ((a.type === 'pdf_exported' || a.type === 'report_generated') && a.pdfDownloadUrl) {
                            return {
                              label: 'Download PDF Report',
                              type: 'pdf_exported',
                              payload: { pdfDownloadUrl: a.pdfDownloadUrl, projectId: a.projectId },
                            };
                          }
                          return null;
                        })
                        .filter(Boolean) as any[];

                      if (visibleActions.length === 0 && msg.type !== 'recommendation') {
                        return null;
                      }

                      return (
                        <div className="mt-2.5 flex flex-wrap gap-1.5 pt-2 border-t border-[#E2E8F0] dark:border-[#24344F]">
                          {visibleActions.map((action, idx) => {
                            const onClick = () => {
                              if (action.type === 'apply') applyRecommendation(action.payload);
                              else if (action.type === 'analyze') runAnalysis();
                              else if (action.type === 'explain') explainCalculation();
                              else if (action.type === 'optimize') setIsOptimizationModalOpen(true);
                              else if ((action.type as string) === 'compare') setIsCompareModalOpen(true);
                              else if (action.type === 'pdf_exported' && action.payload?.pdfDownloadUrl) {
                                window.open(action.payload.pdfDownloadUrl, '_blank', 'noopener');
                              }
                            };

                            const isPrimary = action.type === 'apply';
                            return (
                              <button
                                key={idx}
                                type="button"
                                onClick={onClick}
                                className={`text-[11px] font-medium py-1 px-2.5 rounded-[6px] transition-colors ${
                                  isPrimary
                                    ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                                    : 'bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] text-[#172033] dark:text-white hover:border-[#2563EB] hover:text-[#2563EB]'
                                }`}
                              >
                                {action.label}
                              </button>
                            );
                          })}

                          {msg.type === 'recommendation' && (
                            <button
                              type="button"
                              onClick={() => setIsCompareModalOpen(true)}
                              className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] text-[#172033] dark:text-white hover:border-[#2563EB] text-[11px] font-medium py-1 px-2.5 rounded-[6px] transition-colors"
                            >
                              Compare Diff
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <span className="text-[#94A3B8] text-[10px] font-mono tabular-nums mt-0.5 px-1">
                    {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              );
            })
          )}

          {isStreaming && (
            <div className="flex flex-col items-start animate-pulse">
              <div className="bg-[#F8FAFC] dark:bg-[#162236] text-[#64748B] rounded-[8px] p-2.5 text-[11px] border border-[#E2E8F0] dark:border-[#24344F] flex items-center gap-2 font-mono">
                <Sparkles size={13} className="text-[#2563EB] animate-spin" />
                <span>Executing engineering tools...</span>
              </div>
            </div>
          )}
        </div>

        {/* Fixed Quick-Prompt & Composer Area */}
        <div className="p-3 bg-[#F8FAFC] dark:bg-[#0D1526] border-t border-[#E2E8F0] dark:border-[#1E2D45] shrink-0 space-y-2">
          {/* Compact Quick-Action Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {SUGGESTED_PROMPTS.slice(0, 4).map((prompt, idx) => (
              <button
                key={idx}
                onClick={() => sendCopilotMessage(prompt)}
                disabled={isStreaming}
                className="text-[10px] font-mono px-2 py-1 rounded-[5px] bg-white dark:bg-[#162236] hover:bg-[#EFF6FF] hover:border-[#BFDBFE] hover:text-[#2563EB] text-[#64748B] dark:text-[#94A3B8] border border-[#E2E8F0] dark:border-[#24344F] transition-colors shrink-0 whitespace-nowrap disabled:opacity-50"
              >
                {prompt}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="flex items-end gap-1.5">
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder="Ask Copilot about your engineering design..."
              className="flex-1 min-h-[36px] max-h-[96px] resize-none bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#334155] rounded-[6px] px-3 py-2 text-[12px] text-[#172033] dark:text-white placeholder-[#94A3B8] font-sans focus:outline-none focus:border-[#2563EB] focus:ring-1 focus:ring-[#2563EB]/20 transition-colors"
            />
            <button
              type="submit"
              disabled={!input.trim() || isStreaming}
              className="h-[36px] w-[36px] shrink-0 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#CBD5E1] dark:disabled:bg-[#334155] text-white flex items-center justify-center transition-colors"
              title="Send message"
              aria-label="Send message"
            >
              <Send size={14} />
            </button>
          </form>

          <div className="flex justify-between items-center text-[10px] text-[#64748B] font-mono">
            <span>Enter to send · Shift+Enter newline</span>
            <button
              type="button"
              onClick={() => setIsProblemModalOpen(true)}
              className="text-[#2563EB] hover:underline flex items-center gap-1 font-semibold"
            >
              <Sparkles size={10} />
              <span>Spec Templates</span>
            </button>
          </div>
        </div>
        </>
        )}
      </aside>

      {/* 22-Section Unified Markdown Report Modal */}
      {showReportModal && reportMarkdown && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/70 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white dark:bg-[#101A2B] border border-[#E2E8F0] dark:border-[#1E2D45] rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="px-5 py-3 border-b border-[#E2E8F0] dark:border-[#1E2D45] flex items-center justify-between bg-[#F8FAFC] dark:bg-[#0D1526]">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-[6px] bg-[#EFF6FF] dark:bg-[#1B2942] text-[#2563EB] flex items-center justify-center">
                  <FileText size={15} />
                </div>
                <div>
                  <h3 className="text-xs font-bold text-[#172033] dark:text-white uppercase tracking-wider font-mono">
                    Deterministic Engineering Report
                  </h3>
                  <p className="text-[10px] text-[#64748B] font-mono">
                    22-Section Manufacturing Verification & Provenance
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleCopyReport}
                  className="px-2.5 py-1 text-[11px] font-mono rounded-[6px] bg-white dark:bg-[#1B2942] border border-[#E2E8F0] dark:border-[#334155] text-[#172033] dark:text-white hover:border-[#2563EB] transition-colors flex items-center gap-1.5"
                >
                  {reportCopied ? <Check size={12} className="text-[#16A34A]" /> : <Copy size={12} />}
                  <span>{reportCopied ? 'Copied' : 'Copy Markdown'}</span>
                </button>
                <button
                  onClick={handleDownloadReport}
                  className="px-2.5 py-1 text-[11px] font-mono rounded-[6px] bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition-colors flex items-center gap-1.5"
                >
                  <Download size={12} />
                  <span>Download .md</span>
                </button>
                <button
                  onClick={() => setShowReportModal(false)}
                  className="p-1 text-[#64748B] hover:text-[#172033] dark:hover:text-white transition-colors"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Modal Content */}
            <div className="flex-1 overflow-y-auto p-5 text-xs font-mono leading-relaxed bg-white dark:bg-[#0A101D] text-[#1E293B] dark:text-[#E2E8F0]">
              <pre className="whitespace-pre-wrap font-mono text-[11px] select-text">
                {reportMarkdown}
              </pre>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
