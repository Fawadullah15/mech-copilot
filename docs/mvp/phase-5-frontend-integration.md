# Phase 5: Frontend Integration & State Management

1. **Authoritative Source of Truth:** Projects, materials, analyses, reports, and MVP conversations are stored on the backend. `localStorage` in `MvpShaftCopilotView` stores only the active `conversationId` pointer per `projectId` (`mech_mvp_conv_<projectId>`) to auto-resume via `GET /api/chat/conversations/:id/state` on refresh.
2. **Cross-Project Isolation:** `MvpShaftCopilotView` resets state on `activeProject.id` change and uses `activeProjectIdRef` to discard any delayed async responses from a previously selected project.
3. **Mock Cleanup:** Removed hardcoded `explanationResponse` (which contained wrong `42.27 mm` math) from `src/data/aiResponses.ts` and removed its unused import from `src/context/AppContext.tsx`. `ReportsPage.tsx` no longer imports or calls client-side `calculateFullShaftAnalysis`.
4. **Preserved Legacy Modules:** Secondary engineering pages (`BearingsPage`, `GearsPage`, `FatiguePage`, `TolerancesPage`, `GdtPage`, `VibrationPage`, `ConnectionsPage`, `DesignWorkspacePage`) remain intact for post-MVP phases.
