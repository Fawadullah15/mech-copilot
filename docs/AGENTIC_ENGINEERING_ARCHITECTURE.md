# Quantum MechAI — Agentic Engineering Operating System Architecture

**System Identity:** Quantum MechAI Engineering Copilot (`Prompt 14`)  
**Scope:** Central coordinator uniting natural-language reasoning, deterministic solid mechanics, OpenCASCADE B-Rep geometry, DFM, CAM/G-code inspection, manufacturing resources, process planning, CNC simulation, project lifecycle persistence, and human-in-the-loop governance.

---

## 1. High-Level Control Plane Architecture

```mermaid
flowchart TB
  UI["React Workstation & CopilotPanel UI\n(Chat + Agentic Workflows + Verification & Deep-Links)"]
  API["Express REST & SSE Layer\n(/api/chat, /api/agent/workflows/*, /api/projects/*)"]
  LLM["LLM Orchestrator & Router\n(GeminiProvider / OpenAIProvider / Offline + copilotWorkflowRouter)"]
  CTX["Controlled Context & Memory\n(ProjectContextService + ProjectMemoryService -> SQLite)"]
  PLAN["Execution Planner\n(AgentPlannerService DAG Builder)"]
  ORCH["Central Workflow Coordinator\n(AgenticWorkflowOrchestrator)"]
  REG["Unified Engineering Tool Registry\n(EngineeringToolRegistry + domainToolsExtension + engineeringTools)"]
  VER["Engineering Result Verifier\n(EngineeringResultVerifier)"]
  ENG["Deterministic Domain Engines\n(Solid Mechanics, Bearings, Keys, Gears, ISO 286, GD&T,\nFatigue, Vibration, OpenCASCADE OCP, DFM, CAM, Process Plan, Sim)"]
  DB["SQLite Persistence & File Store\n(%LOCALAPPDATA%/MechanicalCopilotData)"]

  UI --> API
  API --> LLM
  LLM --> CTX
  LLM --> ORCH
  ORCH --> PLAN
  ORCH --> REG
  REG --> ENG
  REG --> VER
  ORCH --> VER
  VER --> ORCH
  CTX --> DB
  ORCH --> DB
  ENG --> DB
```

---

## 2. Clean Separation of Concerns

| Pipeline Stage | Governing Module | Authoritative Role |
| :--- | :--- | :--- |
| **1. Intent & Dialogue** | [llm.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/llm.ts), [geminiProvider.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/providers/geminiProvider.ts), [openaiProvider.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/providers/openaiProvider.ts), [offlineProvider.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/providers/offlineProvider.ts), [copilotWorkflowRouter.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/copilotWorkflowRouter.ts) | Interprets user objectives, identifies missing specifications, maps workflows, and formats evidence-backed explanations. Never substitutes LLM text for deterministic physics. |
| **2. Context & Memory** | [projectContextService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/projectContextService.ts), [projectMemoryService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/projectMemoryService.ts) | Enforces workspace read authorization, retrieves bounded active session & project context (`agentic_project_contexts`), distinguishes provenance tags, and tracks stale dependent artifacts. |
| **3. Structured Planning** | [agentPlannerService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agentPlannerService.ts) | Converts engineering objectives or workflow templates into a directed acyclic graph (`AgentExecutionPlan`) with `dependencies`, `parallelGroup` waves, `missingInputs`, `requiresApproval`, and completion conditions. |
| **4. Unified Tool Ecosystem** | [agenticToolRegistry.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agenticToolRegistry.ts), [engineeringTools.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/tools/engineeringTools.ts), [domainToolsExtension.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/tools/domainToolsExtension.ts) | Single governed `EngineeringToolRegistry` exposing project, component, revision, memory, CAD, DFM, CAM, process planning, simulation, pricing, pilot, benchmark, and solid-mechanics calculators. |
| **5. Result Verification** | [engineeringResultVerifier.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/engineeringResultVerifier.ts) | Evaluates every tool execution output independently for `EXECUTION_SUCCESS`, `EXECUTION_FAILED`, `INPUT_INCOMPLETE`, `RESULT_WITH_WARNINGS`, `RESULT_UNVERIFIED`, `ENGINEER_REVIEW_REQUIRED`, or `ENGINEER_APPROVED`. |
| **6. Execution & Recovery** | [agenticWorkflowOrchestrator.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agenticWorkflowOrchestrator.ts), [toolExecutionService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/toolExecutionService.ts) | Executes DAG waves with bounded concurrency (`MAX_CONCURRENT_STEPS = 4`), per-step timeouts, retries, idempotency deduplication, human approval pauses (`agentic_approvals`), startup recovery (`recoverInterruptedWorkflows()`), and SSE progress events. |
| **7. Persistence Layer** | [migration017.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration017.ts), [migration018.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration018.ts) | Stores projects, components, immutable revisions, analysis snapshots, CAD/CAM files, workflows, step checkpoints, tool logs (with secret redaction), approval decisions, structured memory, and event streams in SQLite. |

---

## 3. Workflow Execution State Machine

```mermaid
stateDiagram-v2
  [*] --> QUEUED : createWorkflow()
  QUEUED --> WAITING_FOR_INPUT : missingInputs && stopOnMissingInputs
  QUEUED --> RUNNING : executeWorkflow()
  WAITING_FOR_INPUT --> RUNNING : inputs provided / resumeWorkflow()
  RUNNING --> WAITING_FOR_APPROVAL : HIGH_IMPACT / requiresApproval step reached
  WAITING_FOR_APPROVAL --> RUNNING : decideApproval(APPROVED) -> engineer/owner/admin
  WAITING_FOR_APPROVAL --> CANCELLED : decideApproval(REJECTED)
  RUNNING --> PARTIALLY_COMPLETED : step failed or server shutdown recovery
  RUNNING --> FAILED : first step failed (0 checkpoints)
  PARTIALLY_COMPLETED --> RUNNING : resumeWorkflow()
  FAILED --> RUNNING : resumeWorkflow()
  RUNNING --> CANCELLED : cancelWorkflow()
  RUNNING --> COMPLETED : all DAG nodes verified & report generated
```

---

## 4. Non-Fabrication & Truthfulness Invariants

1. **CAD & CAM Files:** `analyze_cad_geometry`, `recognize_cad_features`, `inspect_manufacturability`, `inspect_gcode_program`, and `generate_process_plan` strictly filter uploaded project CAD (`.step`, `.stp`, `.iges`, `.igs`, `.stl`, `.obj`, `.dxf`, `.brep`) vs NC G-code (`.nc`, `.ngc`, `.tap`, `.gcode`, `.mpf`, `.cnc`) artifacts, returning `INPUT_INCOMPLETE` when absent in verified mode (legacy Phase 9 `_allowSyntheticDemo` is explicitly tagged `RESULT_UNVERIFIED`).
2. **Machining Stability:** `evaluate_machining_stability` and `run_machining_stability` compute Altintas-Budak chatter lobes only when measured `naturalFrequencyHz` and `modalStiffnessNm` are supplied, otherwise returning `INSUFFICIENT_DATA` (`INPUT_INCOMPLETE`).
3. **Costing:** `check_pricing_completeness` and `estimate_manufacturing_cost` compute costs strictly from configured regional `pricing_rates` rows and persisted process-plan cycle times, returning explicit `missingPricingFields` whenever shop/material rates are unconfigured.
4. **Safety Boundary:** Zero direct connection to physical CNC controllers or machines is implemented or permitted.
