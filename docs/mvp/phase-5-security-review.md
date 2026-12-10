# Phase 5: Security Review

1. **Authentication & RBAC:** `requireAuth` protects all `/api/*` routes (except `/api/health`, `/api/auth/*`). `checkProjectPermission` enforces workspace/ownership isolation on projects, analyses, conversations, drafts, and reports.
2. **API Key Security:** `GEMINI_API_KEY` is read strictly server-side (`server/config/env.ts`); never sent to browser or logged.
3. **Confirmation Binding:** `shaft_requirement_drafts` binds user approval to a SHA-256 `fingerprint`. `size_solid_shaft` and `verify_solid_shaft` reject unconfirmed or modified drafts.
4. **Tool Security:** Only the 8 allowlisted tools in `MVP_TOOL_NAMES` execute; cross-project tool arguments are rejected (`PROJECT_ISOLATION_VIOLATION`); `save_calculation_result` is idempotent via `committed_analysis_id`.
5. **Material Provenance:** `createMaterial` ignores client-supplied `verificationStatus: 'verified'` without a server `sourceId`; unverified materials return `UNVERIFIED`, never `PASSED`.
