# Phase 5: Canonical MVP User Workflow

1. **Authenticate:** Complete first-run admin setup or sign in via `AuthGate`.
2. **Create / Open Project:** Create a `shaft` project on `ProjectsPage` (persists in SQLite `projects`, survives browser refresh).
3. **Choose Direct Calculator or Gemini Copilot:**
   - **Direct Calculator (`CalculationsPage` -> `ShaftStaticCalculatorPanel`):** Enter explicit torque, bending moment, diameter, required FoS, and catalog material (or unverified manual yield strength) -> `POST /api/projects/:id/analyses` -> view persisted result & calculation history (`isStale` / `staleReasons`).
   - **Gemini Copilot (`CopilotPanel` -> `Shaft MVP` -> `MvpShaftCopilotView`):** Describe requirements in natural language -> Gemini collects missing values -> `validate_shaft_requirements` produces a fingerprinted draft -> user clicks **Confirm Requirements and Run Analysis** -> deterministic engine executes & saves to `analysis_runs`.
4. **Generate & Download Reports (`ReportsPage`):** Select persisted analysis run -> click **Generate Report (PDF + JSON)** -> download SHA-256-verified PDF and JSON artifacts (preserved across refresh).
