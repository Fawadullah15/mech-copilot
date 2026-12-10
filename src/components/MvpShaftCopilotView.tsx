import React, { useState, useEffect, useRef } from 'react';
import {
  Send,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  Wrench,
  FileText,
  Download,
  RefreshCw,
  Calculator,
  Box,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  confirmMvpRequirementDraft,
  fetchMvpConversationState,
  sendMvpCopilotMessage,
  type MvpCopilotTurnResponse,
} from '../services/chatApi';
import { fetchConversations } from '../services/projectApi';
import { downloadSavedReportFile } from '../services/workspaceApi';

const CONV_STORAGE_PREFIX = 'mech_mvp_conv_';

export default function MvpShaftCopilotView() {
  const { activeProject, reloadActiveProjectFromServer, adoptCreatedProject, setActivePage } = useApp();
  const [conversationId, setConversationId] = useState<string>('');
  const [messages, setMessages] = useState<Array<{ role: string; content: string; tools?: any[] }>>([]);
  const [workflowState, setWorkflowState] = useState<string>('IDLE');
  const [activeDraft, setActiveDraft] = useState<any | null>(null);
  const [calcResult, setCalcResult] = useState<any | null>(null);
  const [generatedReport, setGeneratedReport] = useState<MvpCopilotTurnResponse['generatedReport']>(null);
  const [generatedCadModel, setGeneratedCadModel] = useState<MvpCopilotTurnResponse['generatedCadModel']>(null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeProjectIdRef = useRef<string | undefined>(activeProject?.id);
  activeProjectIdRef.current = activeProject?.id;
  const justCreatedProjectIdRef = useRef<string | null>(null);
  const pendingSendRef = useRef<{ text: string; key: string } | null>(null);

  // Recover active project's MVP conversation after project switch or browser refresh
  useEffect(() => {
    const projId = activeProject?.id;
    if (projId && justCreatedProjectIdRef.current === projId) {
      justCreatedProjectIdRef.current = null;
      return;
    }
    setConversationId('');
    setMessages([]);
    setWorkflowState('IDLE');
    setActiveDraft(null);
    setCalcResult(null);
    setGeneratedReport(null);
    setGeneratedCadModel(null);
    setError(null);
    pendingSendRef.current = null;

    if (!projId) return;

    let cancelled = false;
    async function restoreProjectConversation() {
      try {
        let targetConvId = '';
        try {
          targetConvId = localStorage.getItem(`${CONV_STORAGE_PREFIX}${projId}`) || '';
        } catch {
          // Ignore storage restrictions
        }

        if (!targetConvId) {
          const convs = await fetchConversations(projId!).catch(() => []);
          const mvpConv = convs.find((c: any) => String(c.id || '').startsWith(`conv-${projId}`));
          if (mvpConv) targetConvId = mvpConv.id;
        }

        if (!targetConvId || cancelled || activeProjectIdRef.current !== projId) return;

        const state = await fetchMvpConversationState(targetConvId);
        if (cancelled || activeProjectIdRef.current !== projId) return;

        setConversationId(targetConvId);
        setWorkflowState(state.workflowState);
        setActiveDraft(state.activeRequirementDraft);
        const mappedMsgs = (state.messages || []).map((m: any) => {
          let tools;
          try {
            tools = m.tool_execution_logs ? JSON.parse(m.tool_execution_logs) : undefined;
          } catch {
            tools = undefined;
          }
          return { role: m.role, content: m.content, tools };
        });
        setMessages(mappedMsgs);

        const lastCalcMsg = [...(state.messages || [])]
          .reverse()
          .find((m: any) => m.engineeringResult);
        if (lastCalcMsg?.engineeringResult) {
          try {
            const parsedRes =
              typeof lastCalcMsg.engineeringResult === 'string'
                ? JSON.parse(lastCalcMsg.engineeringResult)
                : lastCalcMsg.engineeringResult;
            setCalcResult(parsedRes);
          } catch {
            // Ignore malformed JSON
          }
        }
      } catch {
        // Clean fresh start if no prior MVP conversation state exists
      }
    }

    restoreProjectConversation();
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id]);

  const handleResume = async () => {
    if (!conversationId || !activeProject) return;
    const projId = activeProject.id;
    setLoading(true);
    setError(null);
    try {
      const state = await fetchMvpConversationState(conversationId);
      if (activeProjectIdRef.current !== projId) return;
      setWorkflowState(state.workflowState);
      setActiveDraft(state.activeRequirementDraft);
      setMessages(
        (state.messages || []).map((m: any) => ({
          role: m.role,
          content: m.content,
          tools: m.tool_execution_logs ? JSON.parse(m.tool_execution_logs) : undefined,
        }))
      );
    } catch (err: any) {
      if (activeProjectIdRef.current === projId) {
        setError(err?.message || 'Failed to resume conversation.');
      }
    } finally {
      if (activeProjectIdRef.current === projId) setLoading(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || loading) return;
    const initialProjId = activeProject?.id;
    const text = input.trim();
    const idempotencyKey =
      pendingSendRef.current && pendingSendRef.current.text === text
        ? pendingSendRef.current.key
        : `mvp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    pendingSendRef.current = { text, key: idempotencyKey };

    setInput('');
    setError(null);
    setMessages((prev) => [...prev, { role: 'user', content: text }]);
    setLoading(true);

    try {
      const resp = await sendMvpCopilotMessage({
        projectId: initialProjId,
        conversationId: conversationId || undefined,
        idempotencyKey,
        message: text,
      });
      if (initialProjId && activeProjectIdRef.current !== initialProjId) return;

      pendingSendRef.current = null;
      const resolvedProjId = resp.projectId || initialProjId || null;

      if (resp.conversationId) {
        setConversationId(resp.conversationId);
        if (resolvedProjId) {
          try {
            localStorage.setItem(`${CONV_STORAGE_PREFIX}${resolvedProjId}`, resp.conversationId);
          } catch {}
        }
      }

      if (resp.createdProject && resolvedProjId && (!initialProjId || initialProjId !== resolvedProjId)) {
        justCreatedProjectIdRef.current = resolvedProjId;
        await adoptCreatedProject(resp.createdProject);
      } else if (resp.savedAnalysisRunId) {
        await reloadActiveProjectFromServer();
      }

      setWorkflowState(resp.workflowState);
      setActiveDraft(resp.activeRequirementDraft);
      if (resp.activeCalculationResult) setCalcResult(resp.activeCalculationResult);
      if (resp.generatedReport) setGeneratedReport(resp.generatedReport);
      if (resp.generatedCadModel) {
        setGeneratedCadModel(resp.generatedCadModel);
        await reloadActiveProjectFromServer();
      }

      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: resp.assistantMessage,
          tools: resp.toolsExecuted,
        },
      ]);
    } catch (err: any) {
      if (!initialProjId || activeProjectIdRef.current === initialProjId) {
        setError(err?.message || 'Copilot request failed.');
      }
    } finally {
      if (!initialProjId || activeProjectIdRef.current === initialProjId) setLoading(false);
    }
  };

  const handleConfirmDraft = async () => {
    if (!activeProject || !activeDraft) return;
    const projId = activeProject.id;
    setConfirming(true);
    setError(null);
    try {
      const res = await confirmMvpRequirementDraft({
        draftId: activeDraft.id,
        projectId: projId,
        fingerprint: activeDraft.fingerprint,
        autoExecute: true,
      });
      if (activeProjectIdRef.current !== projId) return;

      if (res.turn) {
        setWorkflowState(res.turn.workflowState);
        setActiveDraft(res.turn.activeRequirementDraft);
        if (res.turn.activeCalculationResult) setCalcResult(res.turn.activeCalculationResult);
        if (res.turn.generatedReport) setGeneratedReport(res.turn.generatedReport);
        if (res.turn.generatedCadModel) setGeneratedCadModel(res.turn.generatedCadModel);
        if (res.turn.savedAnalysisRunId) await reloadActiveProjectFromServer();
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: res.turn!.assistantMessage,
            tools: res.turn!.toolsExecuted,
          },
        ]);
      } else {
        setActiveDraft(res.confirmed);
        setWorkflowState('CONFIRMED');
      }
    } catch (err: any) {
      if (activeProjectIdRef.current === projId) {
        setError(err?.message || 'Failed to confirm requirements.');
      }
    } finally {
      if (activeProjectIdRef.current === projId) setConfirming(false);
    }
  };

  const handleNewChat = () => {
    if (activeProject) {
      try {
        localStorage.removeItem(`${CONV_STORAGE_PREFIX}${activeProject.id}`);
      } catch {}
    }
    setConversationId('');
    setMessages([]);
    setWorkflowState('IDLE');
    setActiveDraft(null);
    setCalcResult(null);
    setGeneratedReport(null);
    setGeneratedCadModel(null);
    setError(null);
  };

  return (
    <div className="flex flex-col h-full text-xs" data-testid="mvp-shaft-copilot">
      {/* Context Bar */}
      <div className="px-3 py-2 border-b border-[#E2E8F0] dark:border-[#1E2D45] bg-[#F8FAFC] dark:bg-[#0D1526] flex items-center justify-between gap-2">
        <div className="truncate font-mono text-[11px]">
          <strong>{activeProject ? activeProject.name : 'New Project Mode'}</strong> ·{' '}
          <span className="text-[#2563EB]" data-testid="mvp-workflow-state">
            {workflowState}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {conversationId && (
            <button
              type="button"
              onClick={handleResume}
              className="p-1 rounded hover:bg-[#E2E8F0] dark:hover:bg-[#1E2D45]"
              title="Refresh / Resume conversation state"
            >
              <RefreshCw size={12} />
            </button>
          )}
          <button
            type="button"
            onClick={handleNewChat}
            className="text-[10px] font-mono px-2 py-0.5 rounded border border-[#CBD5E1] dark:border-[#334155]"
          >
            New Chat
          </button>
        </div>
      </div>

      {/* Transcript + Cards */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.length === 0 && (
          <div className="p-3 rounded-[8px] border border-[#E2E8F0] dark:border-[#24344F] bg-[#F8FAFC] dark:bg-[#142038] text-[#475569] dark:text-[#CBD5E1] space-y-1">
            <div className="font-semibold">Gemini Shaft Engineering Copilot (MVP)</div>
            <p className="text-[11px]">
              Describe your solid circular shaft requirements (torque, bending moment, material, safety factor, and
              diameter if verifying). Missing values will be requested—never fabricated.
            </p>
          </div>
        )}

        {messages.map((m, idx) => (
          <div
            key={idx}
            className={`p-2.5 rounded-[8px] ${
              m.role === 'user'
                ? 'bg-[#2563EB] text-white ml-6'
                : 'bg-[#F8FAFC] dark:bg-[#142038] border border-[#E2E8F0] dark:border-[#24344F] mr-2'
            }`}
          >
            <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
            {Array.isArray(m.tools) && m.tools.length > 0 && (
              <div className="mt-2 pt-1.5 border-t border-[#E2E8F0] dark:border-[#24344F] flex flex-wrap gap-1">
                {m.tools.map((t, i) => (
                  <span
                    key={i}
                    className={`inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded ${
                      t.ok ? 'bg-[#ECFDF5] text-[#059669]' : 'bg-[#FEF2F2] text-[#DC2626]'
                    }`}
                  >
                    <Wrench size={10} />
                    {t.tool}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}

        {/* Requirement Review Card & Confirmation Gate */}
        {activeDraft && activeDraft.validationStatus === 'VALID' && !activeDraft.confirmedAt && (
          <div
            data-testid="mvp-requirement-review-card"
            className="p-3 rounded-[8px] border-2 border-[#2563EB] bg-[#EFF6FF] dark:bg-[#172554]/40 space-y-2"
          >
            <div className="font-bold text-[#1E40AF] dark:text-[#93C5FD] flex items-center gap-1.5">
              <ShieldAlert size={14} />
              Requirements Review & Confirmation Required
            </div>
            <div className="font-mono text-[11px] space-y-0.5">
              <div>Operation: {activeDraft.operation} | Solid Circular Static</div>
              <div>
                Torque:{' '}
                {activeDraft.normalized?.torqueNmm !== undefined
                  ? `${(activeDraft.normalized.torqueNmm / 1000).toFixed(3)} N·m`
                  : 'N/A'}{' '}
                | Moment:{' '}
                {activeDraft.normalized?.bendingMomentNmm !== undefined
                  ? `${(activeDraft.normalized.bendingMomentNmm / 1000).toFixed(3)} N·m`
                  : 'N/A'}
              </div>
              <div>
                Material: {activeDraft.materialProvenance?.name} (Sy={activeDraft.materialProvenance?.yieldStrengthMPa}{' '}
                MPa, {activeDraft.materialProvenance?.provenance})
              </div>
              <div>Required FoS: {activeDraft.normalized?.requiredSafetyFactor}x</div>
            </div>
            <button
              type="button"
              data-testid="mvp-confirm-run-btn"
              onClick={handleConfirmDraft}
              disabled={confirming}
              className="w-full py-2 px-3 rounded-[6px] bg-[#2563EB] text-white font-semibold hover:bg-[#1D4ED8] flex items-center justify-center gap-1.5 disabled:opacity-60"
            >
              {confirming ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
              <span>{confirming ? 'Running Deterministic Analysis...' : 'Confirm Requirements and Run Analysis'}</span>
            </button>
          </div>
        )}

        {/* Persisted Calculation Summary */}
        {calcResult && (
          <div
            data-testid="mvp-calc-result-card"
            className="p-3 rounded-[8px] border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A] font-mono text-[11px] space-y-1.5"
          >
            <div className="font-bold flex items-center justify-between">
              <span>Result: {calcResult.status}</span>
              <span>d_min = {Number(calcResult.theoreticalMinDiameterMm ?? 0).toFixed(4)} mm</span>
            </div>
            {calcResult.stresses && (
              <div>
                sigma_vm = {Number(calcResult.stresses.vonMisesStressMPa).toFixed(4)} MPa | FoS ={' '}
                {typeof calcResult.safetyFactor?.actualSafetyFactor === 'number'
                  ? calcResult.safetyFactor.actualSafetyFactor.toFixed(4)
                  : 'Unbounded'}
              </div>
            )}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setActivePage('calculations')}
                className="text-[10px] text-[#2563EB] hover:underline flex items-center gap-1"
              >
                <Calculator size={11} /> View in Calculations
              </button>
              <button
                type="button"
                onClick={() => setActivePage('reports')}
                className="text-[10px] text-[#2563EB] hover:underline flex items-center gap-1"
              >
                <FileText size={11} /> Open Reports
              </button>
            </div>
          </div>
        )}

        {/* Generated CAD Model Card */}
        {generatedCadModel && (
          <div
            data-testid="mvp-generated-cad-card"
            className="p-2.5 rounded-[8px] border border-[#3B82F6]/40 bg-[#EFF6FF] dark:bg-[#1E3A8A]/30 flex flex-col gap-1.5 text-[11px]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[#1D4ED8] dark:text-[#93C5FD]">
                <Box size={13} />
                <span>{generatedCadModel.revisionCode}</span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/80 dark:bg-[#0F172A]/60">
                  {generatedCadModel.validationStatus}
                </span>
              </div>
              <span className="text-[10px] font-mono text-[#64748B]">
                V={Number(generatedCadModel.volumeMm3 || 0).toFixed(1)} mm³
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  downloadSavedReportFile(
                    generatedCadModel.stepDownloadUrl,
                    `shaft-${generatedCadModel.revisionCode}.step`
                  )
                }
                className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#3B82F6]/40 flex items-center gap-1"
              >
                <Download size={11} /> STEP
              </button>
              <button
                type="button"
                onClick={() => setActivePage('workspace')}
                className="px-2 py-1 rounded bg-[#2563EB] text-white flex items-center gap-1 font-medium"
              >
                <Box size={11} /> Open 3D Studio
              </button>
            </div>
          </div>
        )}

        {/* Generated Report Downloads */}
        {generatedReport && (
          <div
            data-testid="mvp-generated-report-card"
            className="p-2.5 rounded-[8px] border border-[#10B981]/40 bg-[#ECFDF5] dark:bg-[#064E3B]/30 flex items-center justify-between gap-2 text-[11px]"
          >
            <div className="flex items-center gap-1.5 font-semibold text-[#065F46] dark:text-[#6EE7B7]">
              <FileText size={13} />
              <span>{generatedReport.reportNumber}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  downloadSavedReportFile(generatedReport.pdfDownloadUrl, `${generatedReport.reportNumber}.pdf`)
                }
                className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#10B981]/40 flex items-center gap-1"
              >
                <Download size={11} /> PDF
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadSavedReportFile(generatedReport.jsonDownloadUrl, `${generatedReport.reportNumber}.json`)
                }
                className="px-2 py-1 rounded bg-white dark:bg-[#0F172A] border border-[#10B981]/40 flex items-center gap-1"
              >
                <Download size={11} /> JSON
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-[8px] border border-[#DC2626]/40 bg-[#FEF2F2] text-[#DC2626] flex items-center gap-1.5 text-[11px]">
            <AlertTriangle size={13} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Input */}
      <form onSubmit={handleSend} className="p-2.5 border-t border-[#E2E8F0] dark:border-[#1E2D45] flex gap-1.5">
        <input
          type="text"
          data-testid="mvp-copilot-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Gemini to size or verify a shaft..."
          disabled={loading}
          className="flex-1 px-2.5 py-1.5 rounded-[6px] border border-[#CBD5E1] dark:border-[#334155] bg-white dark:bg-[#0F172A] text-xs"
        />
        <button
          type="submit"
          data-testid="mvp-copilot-send"
          disabled={loading || !input.trim()}
          className="px-3 py-1.5 rounded-[6px] bg-[#2563EB] text-white font-semibold disabled:opacity-50 flex items-center gap-1"
        >
          {loading ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
        </button>
      </form>
    </div>
  );
}
