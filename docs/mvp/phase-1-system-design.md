# Phase 1: System Architecture & Engineering Engine Design

**Baseline Reference:** `server/app.ts`, `server/services/analysisService.ts`, `server/services/llm.ts`, `src/engineering/`

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
  subgraph Client["Frontend (React 18 + Vite)"]
    UI["Workspace / Inputs / Results / Reports UI"]
    ChatUI["Copilot Panel"]
  end

  subgraph Backend["Express 5 Backend (server/app.ts)"]
    Auth["Auth & RBAC Middleware\n(server/middleware/auth.ts)"]
    Routes["REST Routes\n(/api/projects, /api/chat, /api/resources, /api/reports)"]
    Orch["Agent Orchestrator\n(server/services/llm.ts + providers/)"]
    Gate["Tool Execution Gate\n(server/services/toolExecutionService.ts)"]
    Eng["Deterministic Engineering Engine\n(src/engineering/ + analysisService.ts)"]
    Rep["Report & PDF Service\n(reportService.ts + pdfService.ts)"]
    DB[("SQLite (node:sqlite)\nserver/db/client.ts")]
  end

  Gemini["Google Gemini API\n(@google/genai)"]

  UI -->|"HTTPS JSON"| Auth
  ChatUI -->|"HTTPS JSON"| Auth
  Auth --> Routes
  Routes --> Orch
  Routes --> Eng
  Routes --> Rep
  Orch <-->|"Tool Declarations & Calls"| Gemini
  Orch --> Gate
  Gate --> Eng
  Gate --> Rep
  Eng --> DB
  Rep --> DB
  Orch --> DB
```

---

## 2. Architectural Separation & Current Gaps Resolved in Design

1. **Server-Authoritative Calculations:**
   - **Current Gap:** `src/pages/CalculationsPage.tsx`, `src/pages/ReportsPage.tsx`, `src/pages/DesignWorkspacePage.tsx`, and `src/context/AppContext.tsx` call `calculateFullShaftAnalysis` and `computeAnalysis` directly in the browser.
   - **Target Design:** The frontend submits parameters to `POST /api/projects/:id/analyses` (or via Copilot tools) and renders the returned, persisted `EngineeringResultContract`. Browser-side `src/data/aiResponses.ts` (`explanationResponse` with hardcoded wrong `42.27 mm`) and `src/data/analysisResults.ts` (`computeAnalysis`) will be retired from authoritative display.
2. **Engine Independence from Gemini:**
   - The deterministic engine has **zero imports** from `@google/genai`, `openai`, or any LLM service. It accepts typed inputs, validates them, queries `materials_catalog` via a resolver interface, and returns a pure `EngineeringResultContract`.
3. **Auth Restoration:**
   - Re-enable `AuthGate` cleanly so `requireAuth` and `authorizeProjectAccess` govern every project, calculation, chat, and report operation.

---

## 3. Deterministic Engineering Engine Module Boundaries

Each module in `src/engineering/` (executed server-side by `analysisService.ts` and `engineeringTools.ts`) must expose pure, deterministic functions with zero silent fallbacks:

| Module | Responsibility | Inputs | Outputs |
| :--- | :--- | :--- | :--- |
| `validation/inputPolicy.ts` | Completeness, provenance, finite/sign checks | Raw request + method key | `valid` / `INPUT_INCOMPLETE` + missing/invalid lists |
| `units.ts` | Explicit dimensional conversion & rejection | `{ value, unit }` | Normalized `mm`, `N`, `N·mm`, `MPa`, `W`, `RPM` |
| `materialResolver` (`resourceService.ts`) | Lookup `materials_catalog` + verify quality | `materialId` or explicit user property | `MaterialSnapshot` + `MaterialSource` |
| `calculations/geometry` (`shaft.ts`) | Solid circular $I$, $J$ | `diameterMm` | `I_mm4`, `J_mm4` |
| `calculations/power.ts` | $P = 2\pi n T / 60$ & 1% consistency check | `torqueNmm`, `rpm`, optional `powerW` | `powerW`, `powerKW`, `omegaRadS` |
| `calculations/torsion.ts` | $\tau_{\max} = 16T / (\pi d^3)$ | `torqueNmm`, `diameterMm` | `torsionalShearStressMPa` |
| `calculations/bending.ts` | $\sigma_b = 32M / (\pi d^3)$ | `bendingMomentNmm`, `diameterMm` | `bendingStressMPa` |
| `calculations/combinedStress.ts` | $\sigma_{\text{vm}} = \sqrt{\sigma_b^2 + 3\tau_{\max}^2}$ | `sigmaBMpa`, `tauMaxMpa` | `vonMisesStressMPa` |
| `calculations/safetyFactor.ts` | $n_{\text{actual}} = S_y / \sigma_{\text{vm}}$ | `yieldStrengthMPa`, `vonMisesStressMPa`, `requiredSafetyFactor` | `actualSafetyFactor`, `marginPercent`, `PASSED`/`FAILED` |
| `calculations/shaftSizing` | $d_{\min} = \left[\frac{16 n_{\text{req}}}{\pi S_y}\sqrt{4M^2 + 3T^2}\right]^{1/3}$ | `torqueNmm`, `bendingMomentNmm`, `yieldStrengthMPa`, `requiredSafetyFactor` | `theoreticalMinDiameterMm` |
| `shaftOrchestrator` | Orchestrates sizing + verification + result contract | Full validated shaft request | `EngineeringResultContract` |

---

## 4. Security & Reliability Boundaries
- **API Keys:** `GEMINI_API_KEY` stays strictly in `server/config/env.ts` (never `VITE_*`, never serialized to logs or `api/_bundle.mjs` source).
- **Prompt Injection & Tool Arguments:** Every Gemini tool call passes through Zod schema validation and `inputPolicy.ts` on the server; `toolExecutionService.ts` enforces RBAC (`owner`/`administrator`/`engineer` for writes; `viewer` read-only) and approval gates for mutating actions.
- **Error Disclosure:** `errorHandler.ts` must return structured JSON error codes (`INPUT_INCOMPLETE`, `UNSUPPORTED_MODEL`, `INCONSISTENT_INPUTS`, `UNAUTHORIZED`) without stack traces in production.
- **Rate Limiting & Redaction:** Existing `chatRateLimiter` (`server/middleware/rateLimit.ts`) and `redactSecrets` (`server/utils/security.ts`) apply to all AI, audit, and report logs.
