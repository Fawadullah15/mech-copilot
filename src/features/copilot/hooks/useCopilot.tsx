import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useApp } from '../../../context/AppContext';
import {
  confirmMvpRequirementDraft,
  fetchMvpConversationState,
  fetchProjectConversations,
  resolveProjectMvpConversationId,
  sendMvpCopilotMessage,
  writeStoredProjectConversationId,
  type MvpCopilotTurnResponse,
} from '../services/copilotApi';
import type {
  CopilotConversationSummary,
  CopilotRequirementsPayload,
  CopilotSharedState,
  CopilotTranscriptMessage,
} from '../types/copilot.types';

export function mapStateMessagesToTranscript(rawMessages: any[]): {
  messages: CopilotTranscriptMessage[];
  lastCalcResult: any | null;
} {
  const messages: CopilotTranscriptMessage[] = (rawMessages || []).map((m: any) => {
    let tools;
    try {
      tools = m.tool_execution_logs ? JSON.parse(m.tool_execution_logs) : undefined;
    } catch {
      tools = undefined;
    }
    return { role: m.role, content: m.content, tools };
  });

  let lastCalcResult: any | null = null;
  const lastCalcMsg = [...(rawMessages || [])].reverse().find((m: any) => m.engineeringResult);
  if (lastCalcMsg?.engineeringResult) {
    try {
      lastCalcResult =
        typeof lastCalcMsg.engineeringResult === 'string'
          ? JSON.parse(lastCalcMsg.engineeringResult)
          : lastCalcMsg.engineeringResult;
    } catch {
      lastCalcResult = null;
    }
  }

  return { messages, lastCalcResult };
}

interface CopilotContextValue extends CopilotSharedState {
  sendMessage: (text: string) => Promise<void>;
  confirmDraft: () => Promise<void>;
  resumeConversation: () => Promise<void>;
  startNewChat: () => void;
  clearError: () => void;
  retryLastMessage: () => Promise<void>;
  switchConversation: (conversationId: string) => Promise<void>;
}

const CopilotContext = createContext<CopilotContextValue | null>(null);

export function CopilotProvider({ children }: { children: React.ReactNode }) {
  const { activeProject, reloadActiveProjectFromServer, adoptCreatedProject } = useApp();

  const [conversationId, setConversationId] = useState<string>('');
  const [messages, setMessages] = useState<CopilotTranscriptMessage[]>([]);
  const [workflowState, setWorkflowState] = useState<string>('IDLE');
  const [activeDraft, setActiveDraft] = useState<any | null>(null);
  const [calcResult, setCalcResult] = useState<any | null>(null);
  const [requirements, setRequirements] = useState<CopilotRequirementsPayload | null>(null);
  const [savedAnalysisRunId, setSavedAnalysisRunId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<CopilotConversationSummary[]>([]);
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null);
  const [generatedReport, setGeneratedReport] =
    useState<MvpCopilotTurnResponse['generatedReport']>(null);
  const [generatedCadModel, setGeneratedCadModel] =
    useState<MvpCopilotTurnResponse['generatedCadModel']>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeProjectIdRef = useRef<string | undefined>(activeProject?.id);
  activeProjectIdRef.current = activeProject?.id;
  const justCreatedProjectIdRef = useRef<string | null>(null);
  const pendingSendRef = useRef<{ text: string; key: string } | null>(null);
  const inFlightSendRef = useRef(false);
  const requestSeqRef = useRef(0);

  // Restore active project's persisted MVP conversation after project switch or browser reload
  useEffect(() => {
    const projId = activeProject?.id;
    if (projId && justCreatedProjectIdRef.current === projId) {
      justCreatedProjectIdRef.current = null;
      return;
    }

    const seq = ++requestSeqRef.current;
    setConversationId('');
    setMessages([]);
    setWorkflowState('IDLE');
    setActiveDraft(null);
    setCalcResult(null);
    setRequirements(null);
    setSavedAnalysisRunId(null);
    setConversations([]);
    setLastFailedMessage(null);
    setGeneratedReport(null);
    setGeneratedCadModel(null);
    setError(null);
    pendingSendRef.current = null;

    if (!projId) return;

    let cancelled = false;
    async function restoreProjectConversation() {
      try {
        const targetConvId = await resolveProjectMvpConversationId(projId!);
        if (!targetConvId || cancelled || seq !== requestSeqRef.current) return;
        if (activeProjectIdRef.current !== projId) return;

        const state = await fetchMvpConversationState(targetConvId);
        if (cancelled || seq !== requestSeqRef.current || activeProjectIdRef.current !== projId) {
          return;
        }

        setConversationId(targetConvId);
        setWorkflowState(state.workflowState);
        setActiveDraft(state.activeRequirementDraft);
        if ((state as any).requirements) setRequirements((state as any).requirements);
        if ((state as any).savedAnalysisRunId) setSavedAnalysisRunId((state as any).savedAnalysisRunId);
        const hydrated = mapStateMessagesToTranscript(state.messages || []);
        setMessages(hydrated.messages);
        if (hydrated.lastCalcResult) setCalcResult(hydrated.lastCalcResult);
        const list = await fetchProjectConversations(projId!).catch(() => []);
        if (!cancelled && seq === requestSeqRef.current && activeProjectIdRef.current === projId) {
          setConversations(list);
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

  const resumeConversation = useCallback(async () => {
    if (!conversationId || !activeProject) return;
    const projId = activeProject.id;
    setLoading(true);
    setError(null);
    try {
      const state = await fetchMvpConversationState(conversationId);
      if (activeProjectIdRef.current !== projId) return;
      setWorkflowState(state.workflowState);
      setActiveDraft(state.activeRequirementDraft);
      if ((state as any).requirements) setRequirements((state as any).requirements);
      if ((state as any).savedAnalysisRunId) setSavedAnalysisRunId((state as any).savedAnalysisRunId);
      const hydrated = mapStateMessagesToTranscript(state.messages || []);
      setMessages(hydrated.messages);
      if (hydrated.lastCalcResult) setCalcResult(hydrated.lastCalcResult);
    } catch (err: any) {
      if (activeProjectIdRef.current === projId) {
        setError(err?.message || 'Failed to resume conversation.');
      }
    } finally {
      if (activeProjectIdRef.current === projId) setLoading(false);
    }
  }, [activeProject, conversationId]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || loading || inFlightSendRef.current) return;

      inFlightSendRef.current = true;
      const initialProjId = activeProjectIdRef.current;
      const idempotencyKey =
        pendingSendRef.current && pendingSendRef.current.text === text
          ? pendingSendRef.current.key
          : `mvp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      pendingSendRef.current = { text, key: idempotencyKey };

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
            writeStoredProjectConversationId(resolvedProjId, resp.conversationId);
          }
        }

        if (
          resp.createdProject &&
          resolvedProjId &&
          (!initialProjId || initialProjId !== resolvedProjId)
        ) {
          justCreatedProjectIdRef.current = resolvedProjId;
          await adoptCreatedProject(resp.createdProject);
        } else if (resp.savedAnalysisRunId) {
          await reloadActiveProjectFromServer();
        }

        setWorkflowState(resp.workflowState);
        setActiveDraft(resp.activeRequirementDraft);
        if ((resp as any).requirements) setRequirements((resp as any).requirements);
        if (resp.savedAnalysisRunId) setSavedAnalysisRunId(resp.savedAnalysisRunId);
        setLastFailedMessage(null);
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
          setLastFailedMessage(text);
        }
      } finally {
        inFlightSendRef.current = false;
        if (!initialProjId || activeProjectIdRef.current === initialProjId) {
          setLoading(false);
        }
      }
    },
    [adoptCreatedProject, conversationId, loading, reloadActiveProjectFromServer]
  );

  const confirmDraft = useCallback(async () => {
    const projId = activeProjectIdRef.current;
    if (!projId || !activeDraft || confirming) return;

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
        if ((res.turn as any).requirements) setRequirements((res.turn as any).requirements);
        if (res.turn.savedAnalysisRunId) setSavedAnalysisRunId(res.turn.savedAnalysisRunId);
        if (res.turn.activeCalculationResult) setCalcResult(res.turn.activeCalculationResult);
        if (res.turn.generatedReport) setGeneratedReport(res.turn.generatedReport);
        if (res.turn.generatedCadModel) setGeneratedCadModel(res.turn.generatedCadModel);
        if (res.turn.savedAnalysisRunId || res.turn.generatedCadModel) {
          await reloadActiveProjectFromServer();
        }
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
  }, [activeDraft, confirming, reloadActiveProjectFromServer]);

  const startNewChat = useCallback(() => {
    if (activeProjectIdRef.current) {
      writeStoredProjectConversationId(activeProjectIdRef.current, null);
    }
    setConversationId('');
    setMessages([]);
    setWorkflowState('IDLE');
    setActiveDraft(null);
    setCalcResult(null);
    setRequirements(null);
    setSavedAnalysisRunId(null);
    setLastFailedMessage(null);
    setGeneratedReport(null);
    setGeneratedCadModel(null);
    setError(null);
    pendingSendRef.current = null;
  }, []);

  const retryLastMessage = useCallback(async () => {
    if (!lastFailedMessage || loading) return;
    const text = lastFailedMessage;
    setLastFailedMessage(null);
    setError(null);
    // Drop the failed attempt's user bubble so the retry does not duplicate it;
    // sendMessage reuses the stored idempotency key via pendingSendRef.
    setMessages((prev) => {
      const idx = [...prev].reverse().findIndex((m) => m.role === 'user' && m.content === text);
      if (idx === -1) return prev;
      const removeAt = prev.length - 1 - idx;
      return prev.filter((_, i) => i !== removeAt);
    });
    await sendMessage(text);
  }, [lastFailedMessage, loading, sendMessage]);

  const switchConversation = useCallback(
    async (targetConversationId: string) => {
      const projId = activeProjectIdRef.current;
      if (!projId || !targetConversationId || targetConversationId === conversationId) return;
      // Only conversations listed for the active project may be opened:
      // a conversation belonging to another project is never loaded here.
      if (!conversations.some((c) => c.id === targetConversationId)) {
        setError('That conversation belongs to another project and cannot be opened in this context.');
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const state = await fetchMvpConversationState(targetConversationId);
        if (activeProjectIdRef.current !== projId) return;
        setConversationId(targetConversationId);
        writeStoredProjectConversationId(projId, targetConversationId);
        setWorkflowState(state.workflowState);
        setActiveDraft(state.activeRequirementDraft);
        setRequirements((state as any).requirements ?? null);
        setSavedAnalysisRunId((state as any).savedAnalysisRunId ?? null);
        const hydrated = mapStateMessagesToTranscript(state.messages || []);
        setMessages(hydrated.messages);
        setCalcResult(hydrated.lastCalcResult);
        setGeneratedReport(null);
        setGeneratedCadModel(null);
      } catch (err: any) {
        if (activeProjectIdRef.current === projId) {
          setError(err?.message || 'Failed to switch conversation.');
        }
      } finally {
        if (activeProjectIdRef.current === projId) setLoading(false);
      }
    },
    [conversationId, conversations]
  );

  const clearError = useCallback(() => setError(null), []);

  return (
    <CopilotContext.Provider
      value={{
        conversationId,
        messages,
        workflowState,
        activeDraft,
        calcResult,
        requirements,
        savedAnalysisRunId,
        conversations,
        lastFailedMessage,
        generatedReport,
        generatedCadModel,
        loading,
        confirming,
        error,
        sendMessage,
        confirmDraft,
        resumeConversation,
        startNewChat,
        clearError,
        retryLastMessage,
        switchConversation,
      }}
    >
      {children}
    </CopilotContext.Provider>
  );
}

export function useCopilot(): CopilotContextValue {
  const ctx = useContext(CopilotContext);
  if (!ctx) throw new Error('useCopilot must be used within CopilotProvider');
  return ctx;
}
