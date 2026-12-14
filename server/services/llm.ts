import { env } from '../config/env.ts';
import { ChatMessage } from '../types/api.ts';
import { LLMProviderError, LLMProviderResult, ProviderStatusInfo, ProviderType } from './providers/types.ts';
import { processGeminiChat, verifyGeminiConnection, classifyGeminiError } from './providers/geminiProvider.ts';
import { processOpenAIChat, verifyOpenAIConnection, classifyOpenAIError } from './providers/openaiProvider.ts';
import { processOfflineChat, getOfflineProviderStatus } from './providers/offlineProvider.ts';
import { tryExecuteWorkflowFromChat } from './copilotWorkflowRouter.js';
import type { ToolExecutionContext } from './toolExecutionService.js';

export * from './providers/types.ts';

/**
 * Backward compatibility alias for offline chat requests
 */
export function processOfflineChatRequest(
  messages: ChatMessage[],
  projectParams?: any,
  execCtx?: Partial<ToolExecutionContext>
): LLMProviderResult {
  return processOfflineChat(messages, projectParams, execCtx);
}

/**
 * Retrieves the live status of the active AI inference provider.
 * Never reports "Connected" without verifying live connectivity.
 */
export async function getAIProviderStatus(forceCheck = false): Promise<ProviderStatusInfo> {
  const providerConfig = env.LLM_PROVIDER?.toLowerCase() || 'gemini';

  if (providerConfig === 'gemini') {
    if (env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim() !== '') {
      return await verifyGeminiConnection(forceCheck);
    }
    return {
      provider: 'offline',
      status: 'offline',
      displayStatus: 'Offline Mode (Deterministic Kernel)',
      model: 'Deterministic Physics Kernel v2.4',
      verified: true,
      details: 'GEMINI_API_KEY not configured. Operating in Offline Mode.',
      lastChecked: new Date().toISOString(),
    };
  }

  if (providerConfig === 'openai') {
    if (env.OPENAI_API_KEY && env.OPENAI_API_KEY.trim() !== '') {
      return await verifyOpenAIConnection();
    }
    return {
      provider: 'offline',
      status: 'offline',
      displayStatus: 'Offline Mode (Deterministic Kernel)',
      model: 'Deterministic Physics Kernel v2.4',
      verified: true,
      details: 'OPENAI_API_KEY not configured. Operating in Offline Mode.',
      lastChecked: new Date().toISOString(),
    };
  }

  return getOfflineProviderStatus();
}

function classifyProviderFailure(provider: ProviderType, err: any): LLMProviderError {
  if (err instanceof LLMProviderError) return err;
  return provider === 'openai' ? classifyOpenAIError(err) : classifyGeminiError(err);
}

/**
 * Fallback policy: after the primary provider exhausts its bounded
 * transient retries, a transient/unavailable failure may fall back ONCE
 * to the other configured cloud provider. Non-transient failures (auth,
 * safety, invalid model/request) never trigger cross-provider fallback —
 * they indicate a configuration problem the user must see. The offline
 * deterministic kernel remains the final fallback and is always labelled
 * as such; a response is never fabricated.
 */
function isFallbackEligible(classified: LLMProviderError): boolean {
  return (
    classified.retryable ||
    classified.code === 'AI_NOT_CONFIGURED' ||
    classified.code === 'NETWORK_ERROR' ||
    classified.code === 'TIMEOUT' ||
    classified.code === 'RATE_LIMIT'
  );
}

function otherCloudProvider(primary: ProviderType): { provider: ProviderType; configured: boolean } {
  if (primary === 'gemini') {
    return { provider: 'openai', configured: Boolean(env.OPENAI_API_KEY && env.OPENAI_API_KEY.trim() !== '') };
  }
  return { provider: 'gemini', configured: Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim() !== '') };
}

async function runCloudProvider(
  provider: ProviderType,
  messages: ChatMessage[],
  projectParams?: any,
  execCtx?: Partial<ToolExecutionContext>
): Promise<LLMProviderResult> {
  return provider === 'openai'
    ? processOpenAIChat(messages, projectParams, execCtx)
    : processGeminiChat(messages, projectParams, execCtx);
}

/**
 * Main chat orchestrator. Dispatches requests to the configured provider:
 * 1. Gemini Cloud Mode (bounded transient retries; one cross-provider
 *    fallback on transient failure when OpenAI is configured; then
 *    labelled Offline Deterministic Mode)
 * 2. OpenAI Cloud Mode (same policy, mirrored)
 * 3. Offline Deterministic Mode
 */
export async function processChatRequest(
  messages: ChatMessage[],
  projectParams?: any,
  execCtx?: Partial<ToolExecutionContext>
): Promise<LLMProviderResult> {
  const provider =
    execCtx?.provider === 'offline' ? 'offline' : env.LLM_PROVIDER?.toLowerCase() || 'gemini';

  // 1. Gemini Cloud Mode
  if (provider === 'gemini') {
    if (!env.GEMINI_API_KEY || env.GEMINI_API_KEY.trim() === '') {
      console.log('[LLM Orchestrator] No GEMINI_API_KEY configured. Falling back to Offline Mode.');
      const wfHandled = await tryExecuteWorkflowFromChat(messages, projectParams, execCtx);
      const offlineResult = wfHandled || processOfflineChat(messages, projectParams, execCtx);
      return {
        ...offlineResult,
        providerMetadata: { servedBy: 'offline', fallbackFrom: 'gemini', fallbackErrorCode: 'AI_NOT_CONFIGURED' },
      };
    }

    try {
      return await processGeminiChat(messages, projectParams, execCtx);
    } catch (geminiError: any) {
      const classified = classifyProviderFailure('gemini', geminiError);
      console.error('[LLM Orchestrator] Gemini invocation failed after retries. Error:', classified.code, classified.message);

      // One cross-provider fallback on transient/unavailable failure.
      const fallback = otherCloudProvider('gemini');
      if (isFallbackEligible(classified) && fallback.configured) {
        try {
          const fallbackResult = await runCloudProvider(fallback.provider, messages, projectParams, execCtx);
          return {
            ...fallbackResult,
            providerStatus: `Gemini unavailable (${classified.code}); served by OpenAI fallback.`,
            providerMetadata: {
              ...(fallbackResult.providerMetadata || { servedBy: fallback.provider }),
              servedBy: fallback.provider,
              fallbackFrom: 'gemini',
              fallbackErrorCode: classified.code,
            },
          };
        } catch (fallbackError: any) {
          const fallbackClassified = classifyProviderFailure(fallback.provider, fallbackError);
          console.error('[LLM Orchestrator] OpenAI fallback also failed:', fallbackClassified.code, fallbackClassified.message);
        }
      }

      // Execute offline fallback (checking central workflow router first)
      const wfHandled = await tryExecuteWorkflowFromChat(messages, projectParams, execCtx);
      let offlineResult: LLMProviderResult;
      try {
        offlineResult = wfHandled || processOfflineChat(messages, projectParams, execCtx);
      } catch (offlineError: any) {
        // Both cloud and offline paths failed: surface a structured
        // unavailable error instead of fabricating a response.
        throw new LLMProviderError(
          classified.code,
          `AI providers unavailable (${classified.code}) and the offline deterministic kernel could not process the request.`,
          'gemini',
          503,
          classified.retryable
        );
      }

      // Annotate offline response so client knows Gemini connection failed
      let errorReason = 'Temporary API or network error';
      if (classified.code === 'AUTH_ERROR') {
        errorReason = 'Invalid or unauthorized Gemini API key';
      } else if (classified.code === 'RATE_LIMIT' || classified.code === 'AI_QUOTA_EXCEEDED') {
        errorReason = 'Gemini API rate limit reached';
      } else if (classified.code === 'NETWORK_ERROR' || classified.code === 'TIMEOUT') {
        errorReason = 'Gemini service temporarily unavailable';
      }

      return {
        ...offlineResult,
        providerStatus: `Gemini Connection Failed: ${errorReason}. Operating in Offline Mode.`,
        providerMetadata: {
          servedBy: 'offline',
          fallbackFrom: 'gemini',
          fallbackErrorCode: classified.code,
        },
      };
    }
  }

  // 2. OpenAI Cloud Mode
  if (provider === 'openai') {
    if (!env.OPENAI_API_KEY || env.OPENAI_API_KEY.trim() === '') {
      console.log('[LLM Orchestrator] No OPENAI_API_KEY configured. Falling back to Offline Mode.');
      const offlineResult = processOfflineChat(messages, projectParams, execCtx);
      return {
        ...offlineResult,
        providerMetadata: { servedBy: 'offline', fallbackFrom: 'openai', fallbackErrorCode: 'AI_NOT_CONFIGURED' },
      };
    }

    try {
      return await processOpenAIChat(messages, projectParams, execCtx);
    } catch (openaiError: any) {
      const classified = classifyProviderFailure('openai', openaiError);
      console.error('[LLM Orchestrator] OpenAI invocation failed after retries. Error:', classified.code, classified.message);

      const fallback = otherCloudProvider('openai');
      if (isFallbackEligible(classified) && fallback.configured) {
        try {
          const fallbackResult = await runCloudProvider(fallback.provider, messages, projectParams, execCtx);
          return {
            ...fallbackResult,
            providerStatus: `OpenAI unavailable (${classified.code}); served by Gemini fallback.`,
            providerMetadata: {
              ...(fallbackResult.providerMetadata || { servedBy: fallback.provider }),
              servedBy: fallback.provider,
              fallbackFrom: 'openai',
              fallbackErrorCode: classified.code,
            },
          };
        } catch (fallbackError: any) {
          const fallbackClassified = classifyProviderFailure(fallback.provider, fallbackError);
          console.error('[LLM Orchestrator] Gemini fallback also failed:', fallbackClassified.code, fallbackClassified.message);
        }
      }

      const wfHandled = await tryExecuteWorkflowFromChat(messages, projectParams, execCtx);
      let offlineResult: LLMProviderResult;
      try {
        offlineResult = wfHandled || processOfflineChat(messages, projectParams, execCtx);
      } catch (offlineError: any) {
        throw new LLMProviderError(
          classified.code,
          `AI providers unavailable (${classified.code}) and the offline deterministic kernel could not process the request.`,
          'openai',
          503,
          classified.retryable
        );
      }
      return {
        ...offlineResult,
        providerStatus: 'OpenAI Connection Failed. Operating in Offline Mode.',
        providerMetadata: {
          servedBy: 'offline',
          fallbackFrom: 'openai',
          fallbackErrorCode: classified.code,
        },
      };
    }
  }

  // 3. Explicit Offline / Deterministic Engineering OS Mode
  const wfHandled = await tryExecuteWorkflowFromChat(messages, projectParams, execCtx);
  if (wfHandled) return wfHandled;
  return processOfflineChat(messages, projectParams, execCtx);
}
