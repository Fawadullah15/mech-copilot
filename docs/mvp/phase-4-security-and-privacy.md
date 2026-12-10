# Phase 4: Security & Privacy Controls

1. **API Key Isolation:** `GEMINI_API_KEY` is read strictly on the server in `server/config/env.ts`. No `VITE_*` Gemini key exists. Errors are sanitized via `classifyGeminiError` and `redactSecrets` (`server/utils/security.ts`).
2. **Stateless Provider History:** Requests use `store: false` on `ai.interactions.create` (no `previous_interaction_id`). Provider step history is stored in `agent_conversation_state.provider_history_json` with `redactSecrets` applied, separate from visible `messages`.
3. **Authorization & Scoping:** `/api/chat/*` is protected by `requireAuth` (`server/app.ts`). `AgentOrchestrator` checks `checkProjectPermission` and binds `projectId`, `conversationId`, and `userId` from the authenticated session—rejecting cross-project model arguments (`PROJECT_ISOLATION_VIOLATION`).
4. **Confirmation Gate:** `size_solid_shaft` and `verify_solid_shaft` cannot execute unless `shaft_requirement_drafts.confirmed_at` is set via `POST /api/chat/shaft-drafts/:draftId/confirm` with matching SHA-256 `fingerprint`.
5. **No Arbitrary Execution:** Only the 8 allowlisted tools in `MVP_TOOL_NAMES` can execute; all inputs are Zod-validated.
6. **Abuse & Cost Controls:** `chatRateLimiter` (`60 req/min`), `MAX_MESSAGE_CHARS = 4000`, `MAX_HISTORY_STEPS = 40`, `GEMINI_MAX_TOOL_ROUNDS = 6`, `GEMINI_REQUEST_TIMEOUT_MS = 20000`, and duplicate identical tool call detection per turn.
