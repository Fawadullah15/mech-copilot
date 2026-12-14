# Phase 4: Gemini API Integration & Provider Architecture

**SDK:** `@google/genai` `2.32.0` (official Google GenAI JS/TS SDK)  
**API Method:** Gemini Interactions API (`ai.interactions.create`) with stateless `store: false`  
**Configured Model:** `process.env.GEMINI_MODEL` (default `gemini-3.8-flash` in `server/config/env.ts`; `.env` overrides with user-configured model)

---

## 1. Environment Configuration (`server/config/env.ts`)
- `GEMINI_API_KEY`: Server-side only (`process.env.GEMINI_API_KEY`). Never exposed to Vite/browser.
- `GEMINI_MODEL`: Configurable model ID; never silently switched on failure.
- `GEMINI_ENABLED`: `'true'` / `'false'` kill switch (`AI_NOT_CONFIGURED` when disabled or key missing).
- `GEMINI_MAX_TOOL_ROUNDS`: Default `6` (bounded to `[1, 10]`).
- `GEMINI_REQUEST_TIMEOUT_MS`: Default `20000` ms.

---

## 2. Provider-Independent Interface (`server/services/providers/types.ts`)
- `LLMProvider`: `generateTurn(request)`, `continueWithToolResults(request, toolResults)`, `getStatus(forceCheck?)`.
- `ProviderRequest` / `ProviderResponse` / `ProviderToolDeclaration` / `ProviderToolCall` / `ProviderToolResult` / `ProviderTokenUsage`.
- `LLMProviderError` codes: `AI_NOT_CONFIGURED`, `AUTH_ERROR`, `INVALID_MODEL`, `RATE_LIMIT`, `AI_QUOTA_EXCEEDED`, `TIMEOUT`, `NETWORK_ERROR`, `SAFETY_BLOCKED`, `MALFORMED_RESPONSE`, `UNKNOWN_ERROR`.
- `providerFactory.ts` instantiates `GeminiInteractionsProvider` for `gemini`, keeping business logic decoupled for future provider adapters (e.g., Claude).

---

## 3. GeminiInteractionsProvider (`server/services/providers/geminiProvider.ts`)
- Sends `store: false` on every `ai.interactions.create` call; Quantum MechAI owns all conversation state.
- Passes `system_instruction` (`SHAFT_AGENT_SYSTEM_INSTRUCTION_V1`) and `tools` as `{ type: 'function', name, description, parameters }`.
- Parses `function_call` and `text` steps, validates argument objects, enforces request timeouts, and performs bounded retries (up to 2 attempts) on transient `RATE_LIMIT`, `TIMEOUT`, and `NETWORK_ERROR`.
