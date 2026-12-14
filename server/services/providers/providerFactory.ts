import { env } from '../../config/env.js';
import type { LLMProvider, ProviderType } from './types.js';
import { GeminiInteractionsProvider } from './geminiProvider.js';

export function createLLMProvider(providerOverride?: ProviderType): LLMProvider {
  const configured = (providerOverride || env.LLM_PROVIDER || 'gemini').toLowerCase();
  if (configured === 'gemini') {
    return new GeminiInteractionsProvider();
  }
  throw new Error(
    `Provider '${configured}' is not implemented for the Phase 4 agentic orchestrator. Only 'gemini' is supported in Phase 4.`
  );
}
