# Quantum MechAI Industrial MVP: Master Engineering Plan

**Repository:** `Fawadullah15/mech-copilot`  
**Working branch:** `mvp/industrial-pilot`  
**Baseline:** `main`  
**Document status:** Phases 0–6 complete & stabilized on `mvp/industrial-pilot` (`solid-circular-shaft-static v3.0.0-mvp`, 499/499 `npm test` passing, ready for controlled pilot evaluation; external Pilot 1 & 2 not yet conducted). See `docs/release/PROJECT_STABILIZATION_REPORT.md`.  
**Product owner:** Quantum AI  
**Primary outcome:** A dependable engineering workflow that a manufacturing company can evaluate on real mechanical components, with traceable calculations and clear human approval.

---

## 1. Product goal and boundaries

Quantum MechAI is intended to be an industrial mechanical design and manufacturing copilot. It should help engineers move from a component requirement to a checked design, manufacturing plan, and reviewable report. It is an engineering support system, not an autonomous engineer and not a replacement for SolidWorks, CAM software, machine operators, or a qualified design reviewer.

The MVP must prove one complete workflow before trying to expose every module as a finished product:

1. A user creates a project and describes a mechanical component or design task.
2. The system identifies missing, ambiguous, conflicting, or invalid inputs.
3. It asks for the information needed to calculate safely.
4. A deterministic engineering solver performs the supported calculations.
5. The system shows inputs, units, assumptions, equations/methods, intermediate values, warnings, and results.
6. The user can compare suitable materials and review the design constraints.
7. The user saves a revision, records review decisions, and generates a report.
8. Another engineer can reopen the project and understand how each result was produced.

The initial engineering vertical is a **shaft design and verification workflow** because the repository already contains shaft calculations and the earlier project work has exercised shaft/drive examples. Do not assume existing calculations are validated merely because they exist. Verify them independently before presenting them as trusted engineering output.

### Explicit non-goals for the first pilot

- Replacing SolidWorks, Fusion, Mastercam, or a company's existing PLM/MES/ERP.
- Claiming automatic certification, standards compliance, or production readiness without evidence.
- Sending generated G-code directly to a live machine.
- Making autonomous machine-setting changes.
- Treating an LLM answer as an engineering calculation.
- Claiming complete support for every CAD/CAM format or every machine type.
- Building every mechanical discipline before one workflow is dependable.
- Deploying to production or changing the default branch without review.

## 2. Users and pilot value

### Primary users

- Mechanical design engineers.
- Manufacturing and process engineers.
- Machine-building companies.
- Small and medium-sized manufacturers.
- Engineering consultancies supporting industrial clients.

### Pilot promise

For a defined class of shaft design tasks, MechAI should reduce repetitive calculation and documentation effort while making assumptions and review points easier to inspect. It should not promise a percentage time saving until measured in a real pilot.

### Pilot success evidence

A pilot is successful only when:
- At least two independent engineering reviewers assess representative cases.
- Each case has a known reference result or an independently checked calculation.
- Differences are explained and resolved, not hidden by rounding.
- Users can identify missing data and understand the warnings.
- Project history and reports can be retrieved after logout and service restart.
- No unreviewed result is presented as approved for manufacture.
- The pilot team records usability feedback, calculation discrepancies, and workflow completion time.

## 3. Audit baseline and known risks

This is a code/document inspection baseline, not a fresh runtime test report. The repository has a substantial existing implementation, so the strategy is to inspect and improve it rather than replace it.

### Repository and stack observed

- React, TypeScript, and Vite frontend.
- Express 5 backend.
- Native `node:sqlite` persistence in the current implementation.
- Existing database migrations and project services.
- LLM provider routing with Gemini, OpenAI, and an offline/deterministic path.
- Existing engineering modules for shafts, gears, bearings, fatigue, vibration, tolerances, GD&T, and related work.
- Existing CAD/CAM ingestion, G-code/CNC, process-planning, and report-related code.
- Existing test suites and package scripts.

Treat this inventory as provisional. Reconfirm the current source before changing a module or relying on a claimed capability.

### Risks found during the initial static review

| Priority | Finding | Required action |
|---|---|---|
| P0 | The workspace in `src/App.tsx` imports authentication state but contains a comment indicating that the login gate is temporarily bypassed. | Restore a deliberate auth gate and test protected routes. Do not mistake a hidden frontend gate for backend authorization. |
| P0 | The Vercel storage configuration resolves local data under `/tmp`; SQLite and local file storage are not durable shared storage on serverless hosting. | Define and implement durable hosted persistence before a real multi-user pilot. Keep local SQLite only where it is appropriate for local/offline operation. |
| P0 | The shaft solver has fallback values for missing/invalid safety factor and yield strength, including 2.0 and 250 MPa. | Trace all callers and schemas. Required engineering inputs must not be silently invented. |
| P0 | The shaft bending calculation uses a simplified `M = F × L / 4` case when force and span are supplied. | Make support conditions, load position, and load model explicit. Reject unsupported load cases instead of silently applying a simplified model. |
| P1 | No GitHub Actions workflow was found in the initial tree review. | Add CI for install, type checks, tests, build, and dependency/security checks appropriate to the project. |
| P1 | Project documentation reports different test totals and readiness claims. | Replace stale claims with a current reproducible verification record. |
| P1 | Python bytecode is tracked and ignore rules do not appear to cover all Python cache artifacts. | Add appropriate ignore rules and remove generated cache files from version control. |
| P1 | The current LLM/provider layer needs clear separation between language assistance and trusted engineering computation. | Keep all numerical engineering results in deterministic, tested tools; label provider failures and offline fallback clearly. |
| P1 | Local file storage includes uploaded engineering assets and is not suitable as durable Vercel storage. | Use durable object storage or a documented deployment architecture with persistent volumes. |
| P2 | Existing CAD/CAM, process-planning, and optimization modules may be at different maturity levels. | Audit each capability and label it experimental, supported, or unavailable based on tests and evidence. |

### Verification caveat

The initial audit did not execute the repository's test suite, production build, browser flows, migrations against a clean database, or a hosted deployment. Historical test totals in documentation are not current proof. The first implementation phase must establish a reproducible baseline.

## 4. Engineering principles

1. **Deterministic calculations:** LLMs may interpret requests, ask questions, explain results, and draft reports. They must not invent numerical results or replace engineering solvers.
2. **Explicit inputs:** Every engineering input has a name, value, unit, source, and validation rule.
3. **No silent engineering defaults:** Do not silently fill in material grade, yield strength, safety factor, support condition, load location, duty cycle, or other safety-critical inputs.
4. **Assumptions are visible:** Every result records the assumptions and method used.
5. **Fail safely:** Missing, invalid, unsupported, or contradictory inputs lead to a clarification or a blocked calculation, not a plausible-looking result.
6. **Traceability:** Store solver version, input snapshot, output snapshot, warnings, and timestamps for each run.
7. **Human review:** The engineer remains responsible for approving a design and its release for manufacture.
8. **Units everywhere:** Store canonical units internally and convert only at clear input/output boundaries.
9. **Evidence over claims:** A feature is complete only when source, tests, and a reproducible demonstration support the claim.
10. **Small changes:** Preserve existing modules and contracts unless there is a verified reason to change them.
11. **Security by default:** Authenticate users, authorize every project operation, validate uploads, and protect secrets.
12. **Reproducible delivery:** A clean checkout should install, test, build, and start using documented commands.

## 5. Target MVP workflow

### Stage A: Project intake

A user starts a project and selects a supported task, initially shaft design/verification. Intake captures:
- Project name and reference.
- Component type and intended function.
- Design objective and constraints.
- Torque, rotational speed, transmitted power, forces, moments, and their directions/locations where relevant.
- Shaft geometry and feature locations, if known.
- Bearing/support arrangement and distances.
- Material grade and condition, or an explicit request to compare available materials.
- Duty cycle, operating environment, temperature, corrosion, and expected life where relevant.
- Applicable design standard or company method, if selected and supported.
- User-provided drawings, specifications, or reference files where supported.

The UI must distinguish required fields, optional fields, derived values, and unknown values. Never convert an unknown into zero unless zero is physically intended and explicitly supplied.

### Stage B: Requirement clarification

The copilot:
- Parses the request into a structured draft.
- Maps extracted values to typed engineering fields.
- Preserves the original user wording.
- Identifies missing and conflicting values.
- Asks one focused question at a time or groups only closely related missing values.
- Shows the user the structured input before calculation.
- Requires confirmation when an interpretation could materially change the engineering result.

The model must not fabricate material properties, load positions, support conditions, standards, or dimensions. If the request is outside the supported calculation envelope, explain the limitation and stop that calculation.

### Stage C: Engineering calculation

For the shaft workflow, build and verify the required calculation chain. The exact supported methods must be documented in code and in the report. Expected areas include:
- Unit normalization and dimensional validation.
- Power/torque/speed consistency.
- Free-body diagram and support reactions for explicitly supported configurations.
- Bending moment and torque distribution.
- Combined stress using a declared failure criterion.
- Static yield check and factor of safety.
- Fatigue assessment when the required loading/material inputs are available.
- Shaft diameter sizing and verification.
- Deflection, slope, and critical speed only when the model and boundary conditions are explicitly supported.
- Keyway, shoulder, fillet, notch, and stress concentration treatment only where validated.
- Bearing reactions and preliminary bearing checks only when the selected bearing model is supported.

Do not imply that every item above is already implemented or suitable for release. Mark each one as implemented-and-tested, experimental, or not yet supported.

### Stage D: Material selection

- Use a curated material database with traceable source, grade, condition, property, units, and revision.
- Distinguish minimum specified properties from typical values.
- Record temperature and treatment assumptions.
- Do not infer a grade from a generic material name.
- Allow comparison by strength, machinability, availability, corrosion/environmental suitability, and cost only where data exists.
- Mark missing or estimated cost data as an estimate, with currency, country, source, and date.
- Never let a low material price override a failed engineering requirement.

### Stage E: Engineering review

Display:
- Input summary.
- Geometry and load model.
- Assumptions and boundary conditions.
- Calculation steps and equations/method references.
- Intermediate values.
- Final values with units.
- Factor of safety and governing failure mode.
- Warnings, unsupported checks, and missing evidence.
- Material selection rationale.
- Revision and solver version.

Provide review states such as Draft, Calculation Complete, Needs Review, Changes Requested, Reviewed, and Released by an authorized human. The app must not mark a design Released automatically.

### Stage F: Save, revision, and report

- Save projects and revisions durably.
- Preserve each calculation run as an immutable record or versioned snapshot.
- Allow a user to reopen and compare revisions.
- Generate a report containing the project data, inputs, assumptions, methods, results, warnings, material information, reviewer status, and source references.
- Make report generation deterministic from the stored project snapshot.
- Include a clear statement that the report is an engineering aid and requires qualified review.
- Ensure uploaded files and generated reports survive application restart and deployment lifecycle.

## 6. Delivery phases and work packages

### Phase 0: Establish a safe working baseline

**Purpose:** Protect the current product and create repeatable development checks.

Tasks:
- Work only on `mvp/industrial-pilot` until a reviewed pull request is ready.
- Record current main commit and compare branch changes.
- Inspect package scripts, runtime versions, lockfiles, environment variables, migrations, and deployment config.
- Run clean dependency installation, type checks, tests, build, and lint if configured.
- Record exact command, environment, pass/fail result, and known skips.
- Reconcile test documentation with actual test discovery and execution.
- Add GitHub Actions for supported checks.
- Fix ignore rules for `__pycache__`, `*.py[cod]`, build output, local databases, secrets, and temporary artifacts without ignoring required fixtures.
- Remove tracked generated cache files.
- Document local development, test, migration, and deployment commands.
- Check secret exposure and dependency advisories.

**Exit gate:** A clean checkout has documented, repeatable checks. CI runs on pull requests. No secrets or generated cache artifacts are committed. Baseline failures are recorded rather than hidden.

### Phase 1: Authentication, authorization, and persistence

**Purpose:** Make projects private to their owners and persistent across restarts.

Tasks:
- Restore the frontend authentication gate and loading/error states.
- Trace backend authentication middleware and every project, upload, report, and admin route.
- Enforce ownership/role authorization server-side. Hiding a screen is not authorization.
- Test unauthenticated, authenticated, wrong-owner, and authorized access for each route group.
- Review session/token storage, expiry, CSRF/CORS behavior where relevant, password handling, rate limits, and secret management.
- Decide the deployment architecture before changing persistence:
  - Hosted multi-user pilot: durable managed database and object storage.
  - Local/offline installation: SQLite and local files may remain supported with clear backup/restore behavior.
- Do not treat a filesystem path named `DATABASE_URL` as a remote database connection. Define configuration explicitly by adapter/driver.
- Add migrations and backup/restore procedures for the chosen durable store.
- Move uploaded CAD/CAM files and generated reports to durable object storage for hosted deployments.
- Add file size/type limits, content validation, safe filenames, access checks, and retention rules.
- Test restart, redeploy, concurrent users, failed uploads, and migration rollback/recovery.

**Exit gate:** A user cannot read or change another user's project. Data and files persist after service restart and a new deployment. Migration and recovery procedures are tested.

### Phase 2: Engineering calculation assurance

**Purpose:** Establish trust in the shaft calculation path.

Tasks:
- Map every shaft solver, API route, tool schema, agent tool, UI input, and report field.
- Trace defaults from request parsing through the solver and UI. Remove silent defaults for safety-critical inputs.
- Validate finite numeric values, sign conventions, ranges, units, and dimensional consistency.
- Define supported shaft support/load configurations and load locations.
- Implement or clearly reject unsupported configurations.
- Verify reactions, shear-force/bending-moment diagrams, torque, combined stress, deflection, and fatigue methods as applicable.
- Check singularities, zero spans, negative dimensions, zero/negative material strengths, extreme magnitudes, and malformed units.
- Verify material data provenance and avoid mixing typical values with guaranteed minimum values.
- Add unit tests, property-based tests where useful, regression cases, and independently calculated reference cases.
- Use at least one independent reference calculation per supported load configuration.
- Have a qualified mechanical engineer review equations, sign conventions, assumptions, and test cases.
- Ensure reports contain the exact solver version and input snapshot.

**Exit gate:** Every advertised shaft check has a documented method, validated input schema, test coverage, independent reference cases, and engineering review. Unsupported cases are blocked or clearly labeled. No safety-critical input is silently guessed.

### Phase 3: Copilot orchestration

**Purpose:** Turn the verified tools into a useful assistant without making the LLM the source of engineering truth.

Tasks:
- Define typed project-intake and calculation schemas.
- Build intent-to-tool routing for the supported shaft workflow.
- Add a missing-information checker before tool execution.
- Ask clarifying questions and persist answers as structured inputs.
- Require confirmation before running calculations when the interpretation is ambiguous.
- Call deterministic engineering tools only through validated server-side interfaces.
- Return tool execution status, structured outputs, warnings, and provenance.
- Distinguish provider-generated explanation from solver-generated result.
- Make offline mode explicit; do not claim a live AI response when a deterministic fallback answered.
- Handle provider timeout, quota, malformed output, retries, and partial tool failure.
- Prevent prompt injection in uploaded files and external text from changing tool permissions or bypassing validation.
- Add audit logs for tool invocation, input version, solver version, and result status.
- Keep the copilot's authority narrow: it can draft, calculate through approved tools, and explain; it cannot approve or release a design.

**Exit gate:** A user can describe a supported shaft task in natural language, answer missing-input questions, review the structured inputs, run a deterministic solver, and receive traceable results. LLM output cannot bypass engineering validation.

### Phase 4: Project workspace and report workflow

**Purpose:** Make the complete workflow usable by an engineer.

Tasks:
- Build a focused project list and project creation flow.
- Build the shaft requirements form and structured input review.
- Display calculation progress and clear errors.
- Present results with units, assumptions, warnings, and expandable calculation detail.
- Add material comparison backed by curated data.
- Add revision history and side-by-side comparison.
- Add review comments and explicit human approval states.
- Generate a consistent PDF report and a machine-readable project export.
- Ensure report regeneration from a saved snapshot yields the same technical values.
- Add accessible empty, loading, error, and success states.
- Avoid putting experimental tools in the primary workflow.
- Keep the interface focused on engineering tasks rather than decorative AI chat.

**Exit gate:** An engineer unfamiliar with the codebase can create, calculate, review, save, reopen, compare, and export a project without developer assistance.

### Phase 5: Manufacturing data and cost estimation

**Purpose:** Extend the validated design into a realistic manufacturing decision.

Tasks:
- Audit the existing material, machine, tooling, process, and cost databases.
- Record source, region/country, currency, date, revision, and confidence for every external data point.
- Define a limited initial process catalogue, such as turning, milling, drilling, and grinding where supported.
- Define machine capability records: work envelope, axes, spindle limits, tolerances, material suitability, and documented constraints.
- Define tool records with geometry, material, coating, operating limits, and source.
- Estimate raw material mass and cost using documented stock assumptions and local units.
- Estimate process time/cost only when cutting data, machine data, and operation assumptions are available.
- Separate sourced prices, user-entered quotes, and model estimates.
- Show ranges and uncertainty instead of false precision.
- Add machine/process ranking only after its constraints and scoring are explainable.
- Keep operator confirmation mandatory for real machine settings.

**Exit gate:** At least one defined shaft manufacturing route can be estimated from traceable data, with uncertainty and assumptions visible. Unsupported estimates are withheld.

### Phase 6: CAD/CAM and CNC inspection

**Purpose:** Add file-based engineering assistance without pretending to replace established CAD/CAM software.

Tasks:
- Inventory actual supported file formats and parsers.
- Define upload validation, size limits, malware scanning strategy, parser isolation, and safe storage.
- For each supported CAD format, test geometry integrity, units, coordinate systems, assemblies, and malformed files.
- For G-code, define supported dialects and parser coverage, including units, absolute/incremental modes, plane selection, work offsets, tool changes, canned cycles, arcs, and unsupported commands.
- Parse and visualize toolpaths without executing them.
- Report machine/dialect assumptions and parser warnings.
- Build static checks for supported machining risks, collisions, travel limits, feeds/speeds, and tool compatibility only where the model supports them.
- Distinguish a syntactic parse from a verified simulation.
- Never send generated or modified G-code to a machine automatically.
- Require a qualified operator to verify the program in the target CAM/simulation environment before use.

**Exit gate:** A bounded set of file types and G-code dialects has validated fixtures, clear limitations, and reviewable inspection output. No unsupported file is silently accepted as safe.

### Phase 7: Industrial pilot and release readiness

**Purpose:** Prove value with real engineering work and prepare a controlled release.

Tasks:
- Select two or more pilot organizations or independent engineering reviewers.
- Agree on permitted data, confidentiality, data retention, and evaluation scope.
- Collect representative anonymized or authorized component cases.
- Establish reference answers before comparing MechAI output.
- Run parallel evaluation with an engineer's existing method/software.
- Record discrepancies, causes, correction, and retest evidence.
- Measure task completion time, clarification count, calculation agreement, report usefulness, and user feedback.
- Fix high-severity defects before adding features.
- Complete security review, dependency audit, backup/restore drill, monitoring, error reporting, and support process.
- Prepare versioned release notes and known limitations.
- Deploy only after explicit product-owner approval.

**Exit gate:** Pilot evidence supports the stated scope; critical calculation and security issues are closed; known limitations are published; backup and recovery are tested; a qualified reviewer approves the supported engineering scope.

## 7. Technical architecture direction

Keep the current architecture where it is sound. Refactor only where a test, security issue, deployment constraint, or clear maintainability problem justifies it.

### Frontend

- React/TypeScript remains the current UI foundation.
- Use typed API contracts shared or generated from a single source where practical.
- Separate project intake, calculation review, material selection, and report/revision views.
- Do not duplicate engineering formulas in the browser.
- Treat browser calculations as display helpers only unless explicitly tested and approved.

### Backend

- Express routes should validate requests at the boundary.
- Keep engineering solvers in deterministic modules independent of LLM providers and HTTP handlers.
- Keep authorization in backend middleware/service checks.
- Use explicit service interfaces for persistence, file storage, LLM providers, and engineering tools.
- Return structured errors with stable codes and safe user messages.
- Log trace IDs and audit events without leaking secrets or unnecessary personal data.

### Data and storage

Core entities to verify against the existing schema before adding migrations:
- User and organization/workspace.
- Project.
- Project revision.
- Engineering input snapshot.
- Calculation run.
- Calculation result and warnings.
- Material record and material-property revision.
- Uploaded asset metadata.
- Report artifact.
- Review/comment/approval event.
- Audit event.

Do not create duplicate tables if existing migrations already represent these concepts. Map current schema first. Migrations must be reversible where practical and tested against both a clean database and a realistic upgraded database.

### Engineering result contract

Every calculation run should be able to provide:
- `status`: complete, needs_input, rejected, failed, or review_required.
- `solver_id` and `solver_version`.
- `input_snapshot` with explicit units.
- `assumptions[]`.
- `method` and reference/version where available.
- `intermediate_results[]`.
- `results[]` with value, unit, and description.
- `warnings[]` with severity and explanation.
- `unsupported_checks[]`.
- `created_at` and actor/project revision identifiers.

Adapt this contract to existing conventions after inspection; do not force a wholesale rewrite if equivalent structures already exist.

## 8. Quality, test, and review strategy

### Required test layers

- Unit tests for engineering math and input validation.
- Integration tests for API, authorization, persistence, and file storage.
- Contract tests for frontend/backend schemas and agent tool interfaces.
- Migration tests from clean and prior supported schema versions.
- End-to-end tests for project creation through report export.
- Regression tests for every engineering discrepancy found in pilot review.
- Security tests for authentication, authorization, uploads, prompt injection boundaries, and secret handling.
- Build/type/lint checks in CI.

### Engineering validation

- Use dimensional analysis.
- Test known limiting cases and boundary conditions.
- Compare against independent calculations or trusted references.
- Record rounding policy and significant figures.
- Test both metric and imperial input paths if both are advertised.
- Check numerical stability and extreme but valid values.
- Never use a passing unit test alone as proof of mechanical validity.

### Severity policy

- **Critical:** Wrong or untraceable engineering result, cross-user data exposure, unsafe file execution, secret exposure, or data loss. Block release.
- **High:** Incorrect validation, misleading status, incomplete authorization, or a major workflow failure. Block affected feature/pilot.
- **Medium:** Degraded behavior with a safe workaround. Fix before general release.
- **Low:** Cosmetic or minor usability issue. Track and schedule.

## 9. Security and operational requirements

- Keep API keys and database credentials out of source control and client bundles.
- Validate every API input on the server.
- Enforce project ownership for every read, write, download, and report route.
- Apply file upload limits and allowlists; inspect file content rather than trusting extensions.
- Store uploaded assets outside executable/static web roots.
- Use signed, short-lived access for private file downloads where supported.
- Add rate limits to authentication, uploads, and expensive AI operations.
- Avoid logging raw secrets, tokens, or sensitive engineering documents.
- Add structured logs, health checks, error tracking, and basic service metrics.
- Define retention, deletion, export, and backup behavior.
- Test restoration, not just backup creation.
- Document supported deployment targets and their persistence guarantees.

## 10. Product status labels

Use consistent status labels in code, UI, docs, and sales/demo material:

- **Supported:** Implemented, tested, and inside a documented scope.
- **Experimental:** Implemented but limited validation or pilot evidence.
- **Planned:** Not yet implemented.
- **Unavailable:** Not supported by this release.
- **Requires review:** Output exists but cannot be treated as approved until a qualified human checks it.

Never describe an experimental or planned feature as complete.

## 11. Execution order and working rules

1. Re-read the current source and docs before each work package.
2. Confirm the branch and working tree target before every write.
3. Make one coherent, reviewable change at a time.
4. Add or update tests with each behavior change.
5. Run the narrow test first, then the full relevant suite, type check, and build.
6. Inspect the diff for accidental changes, generated files, secrets, and unrelated formatting.
7. Update this plan with completed work, commit references, test evidence, and remaining risks.
8. Keep the branch separate from `main`.
9. Open a pull request when a coherent phase is ready. Do not merge unless explicitly authorized.
10. Do not deploy to production, contact pilot companies, send applications, or incur paid API/service costs without explicit approval.

### Definition of done for every task

A task is done only when:
- The intended behavior is implemented.
- Relevant tests are added or updated.
- Tests and build have been run and their actual outcomes recorded.
- Errors and edge cases are handled.
- Security and authorization implications are checked.
- Documentation is updated.
- The diff is reviewed.
- No unsupported completion claim is made.

## 12. Initial execution checklist

- [ ] Confirm the branch starts from the current `main` head.
- [ ] Re-fetch the current package scripts, app entry, auth middleware, storage config, database client, migrations, and solver callers.
- [ ] Run and record baseline install, test, type-check, and build commands.
- [ ] Map frontend auth state to backend protected routes.
- [ ] Map hosted persistence and file-storage behavior.
- [ ] Map the shaft solver call graph and all implicit defaults.
- [ ] Add CI and repository hygiene fixes after confirming current configuration.
- [ ] Select and document the durable hosted database/object-storage path.
- [ ] Restore and test authentication.
- [ ] Define the supported shaft calculation envelope with an engineering reviewer.
- [ ] Build the end-to-end shaft project workflow.
- [ ] Validate two or more pilot cases independently.
- [ ] Prepare a pilot release only after all exit gates pass.

## 13. Current status log

### Initial static audit

- [x] Repository access confirmed.
- [x] Working branch `mvp/industrial-pilot` created from `main`.
- [x] Initial static audit findings recorded in this plan.
- [ ] Fresh runtime test/build baseline not yet executed.
- [x] Frontend auth gate restored in `src/App.tsx`.
- [x] Removed the implicit guest-user fallback from auth bootstrap and session-expiry handling in `src/context/AppContext.tsx`.
- [x] Existing backend auth middleware and integration tests inspected. The backend mounts `requireAuth` on project, chat, file, report, resource, and other protected API groups.
- [ ] Auth integration tests and frontend production build not yet executed in this environment.
- [ ] No production deployment performed.

### Phase 1, Part 1: Frontend authentication gate

**Status:** Implemented on `mvp/industrial-pilot`; runtime verification remains pending.

Changes:
- The app now shows a session-checking state while authentication bootstrap is in progress.
- The workstation renders only after a verified authenticated user is present.
- Unauthenticated users are shown the existing first-run setup or sign-in/register screen.
- A failed or expired session now clears the user instead of assigning a fabricated local guest identity.
- The existing server-side `requireAuth` middleware remains in place; this change does not weaken API authorization.

Verification still required:
- Run `npm run build`.
- Run `npm run test:server`, including `server/__tests__/authAndSoftDelete.test.ts`.
- Manually verify first-run setup, sign-in, refresh with a valid session, sign-out, expired session, and unavailable auth API.
- Confirm no protected workspace page flashes before authentication completes.

Commits:
- `7c5671af98ff73d5ba42b309fd24ca5996a07f4e` - restore frontend gate.
- `88be8ecb2ef73dabc92ea667dfbbd02351258b00` - remove guest fallback.

### Decision log

| Decision | Current position | Revisit when |
|---|---|---|
| First end-to-end workflow | Shaft design and verification | Pilot evidence shows another workflow has greater value or lower validation risk |
| LLM role | Intake, clarification, orchestration, explanation, report drafting | Never allow LLM to replace deterministic engineering tools |
| Hosted persistence | Durable managed database plus durable object storage required | Choose provider after checking current deployment constraints and cost |
| Local persistence | Retain SQLite/local storage only for a supported local/offline mode | Reassess if desktop packaging or multi-user local server is required |
| Release authority | Human engineering review required | Only revise with documented regulatory, technical, and product review |

---

**Instruction to the implementation agent:** Treat this document as the source of truth for the MVP work. Before each implementation task, inspect the actual repository state, confirm the relevant assumptions, update this plan if evidence changes it, and then implement the smallest safe change. Do not claim a phase is complete until its exit gate is supported by tests and review evidence.


### Phase 1, Part 2: Shaft sizing input integrity (partial)

**Status:** Core sizing solver hardened; end-to-end integration and runtime verification remain incomplete.

Implemented on `mvp/industrial-pilot`:
- Added an explicit supported transverse load case: `simply_supported_midspan_point`.
- The combined diameter solver no longer substitutes yield strength = 250 MPa or target FoS = 2.0.
- The solver rejects missing/non-finite/negative torque, missing or non-positive yield strength, missing/non-positive target FoS, invalid bending moment, unsupported implicit force/span load cases, invalid modulus/deflection limit, and unbracketed roots.
- A force/span pair is converted with M = F L / 4 only when the caller explicitly selects the simply-supported midspan point-load case.
- A directly supplied peak bending moment is accepted without inventing its support/load derivation; that provenance remains the caller's responsibility.
- Deflection sizing is performed only when elastic modulus, a deflection limit ratio, force, span, and the supported load case are all supplied. Otherwise the result lists deflection as not evaluated.
- Added an independently evaluated Von Mises sizing reference: T = 500 N·m, M = 960 N·m, Sy = 655 MPa, n = 2 gives d = 31.9957 mm (about 32.00 mm). This is a formula-level reference, not a validated product design.
- Added tests for missing yield strength, missing load-case selection, missing FoS, non-finite torque, and independent sizing agreement.
- Added a GitHub Actions workflow for npm test and production build on MVP branch pushes and pull requests.

Files changed in this work package:
- `src/engineering/types/engineering.ts`
- `src/engineering/calculations/shaft.ts`
- `src/engineering/__tests__/engineering.test.ts`
- `src/engineering/__tests__/verification.test.ts`
- `.github/workflows/mvp-ci.yml`

Engineering notes and remaining blockers:
- The composite shaft workflow, copilot tool schemas, UI intake, bending/deflection helpers, and all server-side callers still need a complete audit to ensure the explicit load-case contract is carried end-to-end. Do not treat this solver change alone as completion of the shaft workflow.
- Other calculation helpers still contain fallback behavior and need separate correction, including the pure-torsion required-diameter fallback allowable shear stress and default safety factor, combined-stress default FoS, and factor-of-safety fallback strength/stress.
- Material property provenance and revision metadata are not yet enforced by this solver.
- Fatigue, stress concentrations, keyways, shoulders, critical speed/whirling, bearing reactions, shaft self-weight, gear/belt loads, transient loads, and thermal effects are outside this static sizing model and must be explicitly scoped before an industrial design claim.
- The example values 500 N·m, 1450 RPM, 320 mm span and FoS 2.0 remain insufficient for a final design. Material yield strength and either a verified peak bending moment or the support/load arrangement and transverse load are required. Deflection assessment additionally requires elastic modulus and an explicitly selected deflection criterion.

Verification evidence:
- The repository's package scripts define `npm test` as the full engineering, server and frontend test suites, and `npm run build` as TypeScript plus Vite production build.
- Neither command has been executed in this environment. The GitHub Actions run query returned no runs for the CI workflow commit, and a local clone attempt failed because this execution environment could not resolve github.com. Therefore there are no passing test/build results to report.
- Authentication first-run, login, session restoration, logout and expired-session behavior remain source-inspected only, not runtime-tested.
- The CI workflow has been committed but has not yet produced an observed run.

Commits:
- `94a01ed1be9088e4881dd4f86348d3ffa6352a88` - add MVP CI workflow.
- `044ae3f5bd301a1d4a485e4849dbdcefc9fdbf56` - declare explicit load case and unchecked checks.
- `770c0d1e8f1f32e693754d45d20c253fd344c264` - reject implicit shaft sizing assumptions.
- `88dcdc743c6f3acc9996ed501b4843f533e6bd6b` and `17e884cf15ef08f1c38b060683dbd1d476ae857d` - carry load case through composite solver inputs.
- `f76af84f36791c280411c39466e160b737fbf952`, `ed9864e4ee32927d64a86f5417dc0fbec459e0ff`, `4532716c3c0682c03b32314ffd4d5553351a24a2` - declare load cases in verification tests and add strict-input/reference cases.

**Next task:** Complete the end-to-end load-case contract across API schemas, copilot tools, frontend intake, bending and deflection calculations, then execute the CI test/build and fix every regression before proceeding to material provenance.


### Phase 1, Part 2 continuation: Explicit beam model integration

Additional changes after the initial solver hardening entry:
- Added `bendingLoadCase` to project design inputs and passed it through the composite shaft solver and Copilot full-shaft tool wrapper.
- Bending stress now refuses to calculate force/span inputs unless the supported simply-supported midspan point-load case is explicitly selected. A direct peak bending moment remains a separate input path.
- Deflection now refuses to calculate unless the same supported beam model is explicit.
- The project analysis path returns a needs-input failure message when a transverse force exists but no support/load arrangement has been selected; stress distribution is withheld in that state.
- The engineering intake modal now asks the user to select the supported arrangement. It does not automatically run analysis immediately after applying changed inputs.
- The calculations page marks bending, combined stress and deflection as invalid when the load case is absent.
- Added tests for missing beam-model selection and explicit model propagation through the Copilot helper.

Additional files changed:
- `src/types/index.ts`
- `src/data/analysisResults.ts`
- `src/components/ProblemInputModal.tsx`
- `src/pages/CalculationsPage.tsx`
- `src/engineering/calculations/bending.ts`
- `src/engineering/calculations/deflection.ts`
- `src/engineering/tools/copilotTools.ts`

Test evidence update:
- A GitHub Actions run on commit `587556631d2b203322c598152aed53b46d302c38` completed with 200 passed and 1 failed. The failure was the Copilot bending helper test not passing its newly required load-case field.
- The test and Copilot helper were corrected in commit `925245e835732a815c5c6511084f70916d0f80fb`.
- The full test suite for that latest code was still running when this documentation update was prepared. No production build result is available yet. Do not mark Phase 1 complete.
- Earlier test run `48217507672` also failed before the latest integration fixes. Its failure was superseded by the subsequent changes.

Remaining blockers:
- Server tool schemas and agent orchestration still contain silent defaults for material, force, RPM, factor of safety, elastic modulus and deflection ratio. The primary server tool paths must be audited and corrected before the copilot can be trusted to preserve missing-input requirements.
- The server analysis service, save/report paths, and all agent-generated full-shaft calls must carry the explicit beam model and avoid invented loads.
- Material property source/revision traceability is not yet attached to the calculation input snapshot.
- Login/setup/session/logout/expiry behavior has not yet completed runtime regression testing.
- Latest CI test and build status must be observed after the latest code and documentation commits.

**Current task state:** Partial implementation only. The supported simply-supported midspan point-load model is the only accepted force/span model. Other support arrangements and load distributions are not implemented. The shaft workflow is not yet suitable for manufacturing release or design approval.

**Next task:** Remove defaults and propagate explicit support/load/material/FoS/deflection inputs through `server/tools/engineeringTools.ts`, `server/services/analysisService.ts`, agent orchestration, and report generation. Then run and fix the complete engineering, server and frontend suites and the production build.

### Phase 1, Part 3: Server calculation and report integrity hardening (2026-12-09)

This section records the continuation after the earlier Part 2 entry. The older notes above are historical snapshots and are superseded where this section records later implementation.

**Server-side input contract**
- resolveShaftAnalysisInputs is the shared gate for full shaft analysis, report generation and saved analysis. It requires recorded diameter, bearing span, torque, transverse force, RPM, target FoS, operating temperature, deflection ratio, explicit supported beam model, yield criterion, and a selected catalog material.
- Material use is blocked unless the catalog record is marked verified, has a source citation/source name, and contains finite positive yield strength, tensile strength and elastic modulus. The catalog maximum operating temperature is also enforced when present.
- Zero applied torque and zero transverse force are rejected. No default loads, material strength, modulus, target FoS or deflection limit are substituted.
- Server calculation Zod schemas now reject non-finite numeric inputs for the shaft calculation paths.
- Server tool execution now rejects non-finite calculated outputs after arithmetic, including power, torsion, bending, combined stress, FoS and deflection. Full shaft, validation and complete-analysis tool paths also check key solver outputs before returning them.
- The two server deflection tool paths require explicit beam model, material modulus and deflection limit. Bending and combined-stress tools carry the selected load model in their result metadata.

**Calculation and agent corrections**
- calculateShaftBending now rejects simultaneous direct bending moment and force/span definitions, and rejects an incomplete force/span pair. It does not silently choose one definition.
- Server bending, combined-stress and deflection tool outputs now include the selected beam model and the relevant inputs/moment for traceability.
- Agent CAD summaries no longer invent a journal diameter, bounding-box dimensions, mass density, or mesh vertex count when inspection data is absent. Journal fits, shoulders, keyways and tolerances are explicitly described as unspecified unless project inputs and checks support them.
- Unknown-material responses now list catalog records marked verified rather than printing a separate hard-coded table of example material properties.

**Report and verification corrections**
- Engineering reports block when the CAD preview clamps the recorded main diameter or length.
- Generated journal, shoulder and keyway defaults are no longer presented as approved manufacturing dimensions. The report records these details as unspecified.
- PDF output no longer inserts a default 2 mm shoulder radius or a default DIN 6885-1 keyway. Drawing layout and dimensions are labeled as preview output, not verified manufacturing drawings.
- Report objective and outcome language now describes the static analysis scope and uses the selected yield criterion name.
- Report verification preserves the distinction between Von Mises stress and the selected equivalent stress. Tresca results are no longer relabeled as Von Mises when verification is run.
- An overall verification result remains Not checked when required drawing/tolerance evidence is absent; it is not converted to Passed.

**Tests added or extended**
- Bending helper tests for conflicting direct moment and force/span inputs and incomplete force/span.
- Server tool tests for non-finite input schemas and arithmetic overflow from extreme but finite inputs.
- Report tests for preview-only geometry fields and for correct Tresca equivalent-stress verification.
- Existing tests continue to cover missing shaft inputs, unsupported load case, material provenance gates, no-zero-load analysis, and no caller-supplied result bypass.

**Files changed in this continuation**
- src/engineering/calculations/bending.ts
- src/engineering/__tests__/engineering.test.ts
- server/tools/engineeringTools.ts
- server/__tests__/engineeringAccuracy.test.ts
- server/services/engineeringAgent.ts
- server/services/reportService.ts
- server/services/pdfService.ts
- src/engineering/drawing/drawingVerification.ts
- docs/QUANTUM_MECHAI_MVP_MASTER_PLAN.md

**CI evidence at documentation time**
- GitHub Actions run 48328797457 on commit 70661e20b9f4c90787c669a3b1df561a230c8ad6: the Production build job completed successfully. The Full test suite job was cancelled when subsequent commits were pushed; it is not a passing test result.
- New commits trigger CI on the latest branch head. No test-suite success or production-build success is claimed for the latest code until the latest run completes and its job steps are inspected.

**Still not complete**
- The latest full test suite and production build must complete successfully on the final branch head. Fix all regressions and rerun until success is observed.
- Authentication behavior (first-run setup, login, session restoration, logout and expiry) remains source-inspected; dedicated runtime regression coverage is still required.
- Only the simply-supported midspan point-load beam case is implemented. Overhung, distributed, multiple, gear-mesh, belt, axial, self-weight and transient loads are not covered.
- Material source citation is enforced, but source revision/date and heat-treatment condition traceability still need a stronger catalog data contract and immutable snapshot review.
- Fatigue, notch sensitivity, critical speed/rotordynamics, bearing life/reactions, thermal property corrections, manufacturing tolerances and inspection acceptance remain outside the current static shaft solver.
- A successful static solver result or report is not manufacturing approval. Independent mechanical engineering review remains mandatory.

**Current state:** The server-side static shaft path has stricter input and output gates, and the report no longer treats several visual CAD defaults as manufacturing specifications. Phase 1 remains open until the latest CI run passes and the remaining review gates are addressed.
- Additional CAD preview integrity changes after the Part 3 entry: create_shaft_geometry, update_shaft_geometry and get_model_geometry now reject preview-range clamping. Geometry responses are labeled VISUAL_PREVIEW_ONLY; cylindrical envelope volume/mass are not presented as actual part volume/mass.
- regenerate_model now reports PREVIEW_SPEC_GENERATED, NOT_GENERATED mesh status and NOT_PERFORMED mesh validation. It stores a JSON geometry/tessellation specification when a project exists; it does not claim to create or validate a solid mesh.
- get_model_dimensions labels its bounds as input-envelope calculations rather than inspected CAD measurements. The Copilot response now states that mesh generation/validation was not performed.
- Added server tests for preview-only geometry metadata, out-of-range clamp rejection, and the absence of false mesh-generation claims.
