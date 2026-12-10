# Security and Operational Readiness Assessment

## 1. Security Assessment
- **Authentication & RBAC:** `server/middleware/auth.ts` enforces `mech_session` / Bearer token verification (`requireAuth`), role checks (`requireRole`), and per-project access (`authorizeProjectAccess`).
- **AI & Tool Security:**
  - `GEMINI_API_KEY` is strictly server-side (`process.env.GEMINI_API_KEY`); never exposed to Vite/React or logs.
  - Gemini Interactions API uses `store: false`.
  - Unknown tools (`exec_shell_command`, etc.) are rejected (`AgentOrchestrator` allowlist); `MVP_TOOL_PERMISSIONS` classifies `QUERY`, `DRAFT_MUTATION`, `COMMIT_MUTATION`, `REPORT_MUTATION`; confirmation gates prevent unconfirmed calculations; changing inputs invalidates prior confirmation.
  - Cross-project access (`POST /api/chat/mvp` by User B on User A's project) returns HTTP `403`.
- **API & Dependencies:**
  - CORS origin allowlist, `express.json({ limit: '250kb' })`, `authRateLimiter` (30/min), `chatRateLimiter` (60/min).
  - `npm audit --omit=dev`: **0 vulnerabilities** (`total: 0`).
- **Remaining Security Risks:**
  - Legacy `/api/chat` fallback path (non-MVP tab) remains for secondary modules and should be deprecated in favor of `/api/chat/mvp` in Phase 7.
  - Rate limiting uses in-memory store (sufficient for single-node pilot; multi-instance horizontal scaling would need Redis).

## 2. Operational Readiness & Measured Baselines (`scripts/verify-phase6-ops-and-perf.ts`)
- **Environment Checklist:** `.env.example` documents `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_ENABLED`, `GEMINI_MAX_TOOL_ROUNDS`, `GEMINI_REQUEST_TIMEOUT_MS`, `PORT`, `DATABASE_URL`.
- **Startup & Health:** `npm run build` (`dist/`), `GET /api/health`, `GET /api/chat/status`.
- **Measured Performance Baselines (Disposable SQLite, Migration v27):**
  - Deterministic solver (100 runs): median `0.048 ms`, p95 `0.222 ms`
  - Material search (25 runs): median `0.944 ms`
  - DB-persisted shaft analysis (10 runs): median `11.554 ms`, p95 `14.003 ms`
  - PDF + JSON report generation: `53.514 ms`
- **Backup & Restore Verified (Disposable DB):**
  - Online backup via SQLite `VACUUM INTO '<backup.db>'` (`2,461,696` bytes).
  - Simulated row deletion, restored backup file, verified `PRAGMA integrity_check; -> ok` and `restoredRunVerified: true`.
- **Migration Safety:** `runMigrations` automatically snapshots file-backed DBs via `VACUUM INTO` before applying pending migrations inside discrete transactions.
