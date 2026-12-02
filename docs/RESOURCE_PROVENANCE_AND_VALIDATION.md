# Quantum MechAI — Resource Provenance, Import Pipeline & Data Quality

**Governing Modules:** [migration019.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration019.ts), [resourceGovernanceService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/resourceGovernanceService.ts), [resources.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/routes/resources.ts)

---

## 1. Property-Level Provenance (`resource_property_provenance`)
Important engineering properties retain value, unit, `source_type` (`manufacturer_spec`, `published_standard`, `supplier_data`, `user_entered`, `estimated`, `missing`), `source_reference`, `source_date`, `reviewer_user_id`, `revision`, `imported_at`, `expires_at`, and one of `7` explicit statuses:
- `VERIFIED`
- `PENDING_REVIEW`
- `USER_PROVIDED`
- `ESTIMATED`
- `UNVERIFIED`
- `MISSING`
- `EXPIRED`

Human engineer/admin review is enforced via `POST /api/resources/provenance/:id/review`; `viewer` role and `copilot-agent` self-approval are blocked (`403 Forbidden`).

---

## 2. Structured CSV / JSON Resource Import Pipeline
1. **Stage & Preview (`POST /api/resources/import/preview` / `preview_resource_import`):** Parses CSV or JSON for `material`, `machine`, `tool`, or `pricing_rate` imports; validates required fields and physical unit constraints; detects duplicates against existing records; flags conflicting property values (marking `existingVerified: true` when overwriting a `VERIFIED` property); persists `resource_import_batches` & `resource_import_rows` in `PENDING_REVIEW`.
2. **Approve & Apply (`POST /api/resources/import/:batchId/approve` / `approve_resource_import`):** Transactionally applies approved rows while never silently replacing `VERIFIED` properties unless `overwriteVerified: true` is explicitly passed by an authorized human engineer/admin (`copilot-agent` self-approval blocked).

---

## 3. Data Quality & Completeness Auditing
`GET /api/resources/quality` (`audit_resource_completeness`) inspects materials, CNC machines, cutting tools, and pricing rates across the workspace, returning `completenessPct`, `missingFields`, `unverifiedFields`, and `expiredFields` so the Copilot never recommends equipment or materials with unverified/missing specifications.
