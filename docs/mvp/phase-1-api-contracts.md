# Phase 1: MVP API Contracts

**Base Path:** `/api` (`server/app.ts`)  
**Authentication:** All routes below (except `/api/health`, `/api/auth/*`) require `requireAuth` (`Authorization: Bearer <token>` or `mech_session` cookie) and project-level RBAC via `authorizeProjectAccess`.

---

## 1. Existing Route Alignment (No Duplicate Endpoints)

| Capability | Method & Route | Existing Handler | MVP Contract Alignment |
| :--- | :--- | :--- | :--- |
| **Create Project** | `POST /api/projects` | `server/routes/projects.ts` | Requires `owner`/`administrator`/`engineer`. Creates project with `type: 'shaft'` and empty/explicit parameters (no silent defaults). |
| **List / Get Project** | `GET /api/projects`, `GET /api/projects/:id` | `server/routes/projects.ts` | Returns project, active requirements, and latest `analysis_runs` summary. |
| **Submit / Update Requirements** | `PATCH /api/projects/:id` | `server/routes/projects.ts` | Updates structured parameters in `projects` + `engineering_inputs`; marks prior `analysis_runs.is_outdated = 1`. |
| **List Materials** | `GET /api/resources/materials` | `server/routes/resources.ts` | Queries `materials_catalog` with category/search filters; returns source citations and `dataQualityStatus`. |
| **Get Material Details** | `GET /api/resources/materials/:id` | `server/routes/resources.ts` | Returns full material record, property basis, and source provenance. |
| **Execute Shaft Sizing / Verification** | `POST /api/projects/:id/analyses` | `server/routes/projects.ts` | Validates inputs via `inputPolicy.ts`; runs `solid-circular-shaft-static` solver; persists `analysis_runs`; returns `EngineeringResultContract` (HTTP `201` on completion, `400` with `INPUT_INCOMPLETE` if missing/invalid). |
| **List Calculation History** | `GET /api/projects/:id/analyses` | `server/routes/projects.ts` | Returns immutable `analysis_runs` ordered by `started_at DESC`. |
| **Get Single Calculation** | `GET /api/projects/:id/analyses/:analysisId` | `server/routes/projects.ts` | Returns full input/material/result snapshots for reproduction. |
| **Copilot Chat Turn** | `POST /api/chat` | `server/routes/chat.ts` | Persists user message, invokes `llm.ts` (`geminiProvider`), runs guarded tools, persists assistant reply + `toolExecutionLogs` + `operationState`. |
| **Approve / Reject Tool** | `POST /api/chat/approvals/:id/approve`, `.../reject` | `server/routes/chat.ts` | Executes pending `REVERSIBLE`/`HIGH_IMPACT` tool mutations only after explicit user approval. |
| **Generate Report** | `POST /api/projects/:id/reports` | `server/routes/projects.ts` | Requires valid `analysisRunId` (or runs verified calculation first); generates PDF + JSON via `reportService.ts` + `pdfService.ts`; returns `SavedReportRecord` (HTTP `201`). |
| **List / Download Reports** | `GET /api/projects/:id/reports`, `GET /api/projects/:id/reports/:reportId/download` | `server/routes/projects.ts` | Streams stored PDF or JSON report with SHA-256 checksum verification. |

---

## 2. Key Request & Response Schemas

### 2.1 `POST /api/projects/:id/analyses`
**Request Body (Zod-validated):**
```json
{
  "analysisType": "shaft_static_design",
  "mode": "size_and_verify",
  "parameters": {
    "torque": { "value": 500, "unit": "N·m" },
    "bendingMoment": { "value": 300, "unit": "N·m" },
    "diameter": { "value": 40, "unit": "mm" },
    "rotationalSpeedRpm": 1450,
    "power": null,
    "materialId": "aisi-4140",
    "requiredSafetyFactor": 2.0,
    "loadingCondition": "static"
  }
}
```
**Success Response (`201 Created`):** Returns `AnalysisRunRecord` wrapping `EngineeringResultContract` (`status`: `PASSED` | `FAILED`, `theoreticalMinDiameterMm`, `verifiedDiameterMm`, `vonMisesStressMPa`, `actualSafetyFactor`, `equationsUsed`, `assumptions`, `limitations`, `disclaimer`).  
**Validation Error (`400 Bad Request`):**
```json
{
  "error": "Missing required engineering inputs",
  "code": "INPUT_INCOMPLETE",
  "missingParameters": [
    { "parameter": "requiredSafetyFactor", "expectedUnit": "ratio", "requirement": "mandatory", "reason": "..." }
  ],
  "invalidParameters": []
}
```
**Unsupported Request (`422 Unprocessable Entity` or `status: 'UNSUPPORTED'`):** Returned when `loadingCondition !== 'static'` or unsupported features (fatigue, keyways, hollow shaft) are requested.

### 2.2 `POST /api/chat`
**Request Body:** `{ projectId?, conversationId?, messages: [{ role, content }], userMessage? }`  
**Response (`200 OK`):** `{ message: { role: 'assistant', content }, toolsUsed, engineeringResult?, operationState, toolExecutionLogs, requirements: { identified, missing, assumptions }, proposedChange?, provider, providerStatus, model }`

### 2.3 `POST /api/projects/:id/reports`
**Request Body:** `{ analysisRunId: string, reportType?: 'PDF_ENGINEERING' | 'CALCULATION' | 'AI_ASSISTED', reportName?: string }`  
**Rules:** Rejects (`400 REPORT_INPUT_INVALID`) if `analysisRunId` is missing, belongs to another project, or has `status` in `['NEEDS_INPUT', 'UNSUPPORTED', 'ERROR']`.
