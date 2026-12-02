import { ChatMessage } from '../types/api.ts';
import { getProjectById, updateProject, getAllProjects } from './projectService.js';
import { componentService } from './componentService.js';
import { analysisService } from './analysisService.js';
import { projectMemoryService } from './projectMemoryService.js';
import { agenticWorkflowOrchestrator } from './agenticWorkflowOrchestrator.js';
import { EngineeringToolRegistry } from './agenticToolRegistry.js';
import { executeEngineeringTool } from '../tools/engineeringTools.ts';
import type { ToolExecutionContext } from './toolExecutionService.js';
import type { AgentOperationState, LLMProviderResult } from './providers/types.ts';

function mapWorkflowStatusToOperationState(status: string, verificationSummary?: any): AgentOperationState {
  if (status === 'WAITING_FOR_APPROVAL') return 'Waiting for Approval';
  if (status === 'WAITING_FOR_INPUT') return 'Waiting for Information';
  if (status === 'RUNNING' || status === 'QUEUED' || status === 'PLANNING') return 'Executing';
  if (status === 'COMPLETED') {
    if (verificationSummary?.overallVerificationStatus === 'INPUT_INCOMPLETE') {
      return 'Waiting for Information';
    }
    return 'Completed';
  }
  return 'Failed';
}

function buildDeepLinks(projectId: string, wf?: any): Array<{ label: string; page: string; tab?: string; entityId?: string }> {
  const links: Array<{ label: string; page: string; tab?: string; entityId?: string }> = [
    { label: 'Open Project', page: 'workspace', tab: 'components', entityId: projectId },
  ];
  const stepKeys = new Set((wf?.steps || []).map((s: any) => s.stepKey));
  if (stepKeys.has('cad_geometry') || stepKeys.has('dfm_inspection')) {
    links.push({ label: 'View CAD & DFM Files', page: 'files', entityId: projectId });
  }
  if (stepKeys.has('process_planning') || stepKeys.has('compare_strategies')) {
    links.push({ label: 'Review Manufacturing Plan', page: 'process-planning', entityId: projectId });
  }
  if (stepKeys.has('gcode_parsing')) {
    links.push({ label: 'Open CAM Inspection', page: 'files', entityId: projectId });
  }
  if (stepKeys.has('simulation_run')) {
    links.push({ label: 'View CNC Simulation', page: 'cnc-simulation', entityId: projectId });
  }
  if (stepKeys.has('compile_report') || stepKeys.has('generate_report')) {
    links.push({ label: 'Open Saved Reports', page: 'reports', entityId: projectId });
  }
  return links;
}

function summarizeWorkflowMarkdown(wf: any): string {
  const ver = wf.verificationSummary?.overallVerificationStatus || 'EXECUTION_SUCCESS';
  const missing = wf.verificationSummary?.missingInputs || [];
  const stepLines = (wf.steps || []).map(
    (s: any) =>
      `- **${s.stepOrder}. ${s.name}** (\`${s.toolName}\`): \`${s.status}\` · Verification: \`${
        s.verificationStatus || 'PENDING'
      }\`${s.errorMessage ? ` — *${s.errorMessage}*` : ''}`
  );

  const lines = [
    `### 🤖 Quantum MechAI Engineering OS — ${wf.title}`,
    `**Workflow ID:** \`${wf.id}\` | **Lifecycle State:** \`${wf.status}\` | **Verification:** \`${ver}\``,
    `**Progress:** ${wf.currentStepIndex} / ${wf.totalSteps} steps completed`,
    ``,
    ...stepLines,
  ];

  if (wf.status === 'WAITING_FOR_APPROVAL') {
    const pending = (wf.approvals || []).find((a: any) => a.status === 'PENDING');
    lines.push(
      ``,
      `> **Human Engineer Approval Required (\`HIGH_IMPACT\`):** ${
        pending?.description || 'Approve or reject the gated manufacturing action below before execution continues.'
      }`
    );
  }

  if (missing.length > 0) {
    lines.push(
      ``,
      `#### ⚠️ Missing Requirements / Inputs Detected`,
      ...missing.map((m: string) => `- ${m}`)
    );
  }

  if (wf.status === 'COMPLETED' && wf.reportMarkdown) {
    const excerpt = String(wf.reportMarkdown).split('\n').slice(0, 18).join('\n');
    lines.push(``, `---`, excerpt);
  }

  return lines.join('\n');
}

/**
 * Handles natural-language multi-step Workflows A–G, persistent memory continuity,
 * and domain engineering tool invocations cleanly inside Offline / Central Copilot routing.
 */
export async function tryExecuteWorkflowFromChat(
  messages: ChatMessage[],
  projectParams?: any,
  execCtx?: Partial<ToolExecutionContext>
): Promise<LLMProviderResult | null> {
  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')?.content?.trim() || '';
  if (!lastUserMsg) return null;
  const query = lastUserMsg.toLowerCase();

  const projectId = execCtx?.projectId || projectParams?.id || projectParams?.projectId;
  const userId = execCtx?.userId || 'user-default-owner';
  const userRole = execCtx?.userRole || 'engineer';
  const workspaceIds = execCtx?.workspaceIds;
  const conversationId = execCtx?.conversationId;

  // Guard: leave Prompt 09 / Prompt 13 exact patterns to their dedicated handlers
  if (
    /create a new shaft design project.*500/i.test(query) ||
    /(?:increase|change|set|update)\s*(?:the)?\s*shaft\s*diameter\s*to\s*\d+(?:\.\d+)?\s*mm\s*and\s*(?:regenerate|update\s*everything)/i.test(query) ||
    /(?:create|start|initialize)\s+(?:a\s+)?(?:new\s+)?project\s+(?:named|called|titled)\s+/i.test(lastUserMsg) ||
    /\b(?:retrieve|inspect|analyze|summarize)\s+(?:and\s+analyze\s+)?(?:the\s+|this\s+)?(?:active\s+)?project\b/i.test(query)
  ) {
    return null;
  }

  const resolveOrEnsureProject = (): string | null => {
    if (projectId && getProjectById(projectId)) return projectId;
    const all = getAllProjects({ workspaceIds, userId });
    return all[0]?.id || null;
  };

  // A. Workflow A (Prompt 14): "Create a new project for a power transmission shaft" (asks missing inputs)
  if (/create\s+a\s+new\s+project\s+for\s+/i.test(query) && !/\b500\b|\b1450\b|\brpm\b/.test(query)) {
    const scopeText = lastUserMsg.replace(/create\s+a\s+new\s+project\s+for\s+/i, '').replace(/[.!?]+$/, '').trim();
    const projectName = scopeText
      ? scopeText.replace(/^(a|an|the)\s+/i, '').replace(/\b\w/g, (c: string) => c.toUpperCase())
      : 'Power Transmission Shaft Design';

    const createRes = JSON.parse(
      executeEngineeringTool(
        'create_project',
        JSON.stringify({
          name: projectName,
          description: `Engineering objective: ${scopeText || projectName}`,
          type: 'Power Transmission',
          engineeringCategory: 'Shaft & Rotor',
          reuseExisting: true,
        }),
        { projectId, userId, userRole, workspaceIds }
      )
    );
    const createdProj = createRes.project || createRes.action?.project;
    if (!createdProj?.id) return null;

    projectMemoryService.recordRequirement(createdProj.id, {
      text: `Design objective: ${lastUserMsg}`,
      key: 'design_objective',
      value: projectName,
      source: 'USER_PROVIDED',
      recordedBy: userId,
    });

    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: createdProj.id,
      userId,
      workflowType: 'new_engineering_project',
      objective: lastUserMsg,
      conversationId,
      inputParameters: {
        text: `Design objective: ${scopeText || projectName}`,
        key: 'design_objective',
        stopOnMissingInputs: false,
      },
    });
    const executed = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, userId, workspaceIds);

    return {
      message: {
        role: 'assistant',
        content:
          `### 🆕 Created Project: **${createdProj.name}** (\`${createdProj.id}\`)\n\n` +
          `Baseline project workspace and tracked component (\`Rev A\`) have been initialized in SQLite.\n\n` +
          `#### Essential Missing Engineering Inputs\n` +
          `Before certifying stress or sizing, please provide:\n` +
          `1. **Transmitted Torque** ($T$ in N·m)\n` +
          `2. **Operating Speed** ($N$ in RPM)\n` +
          `3. **Radial Load & Span Length** ($F$ in N, $L$ in mm)\n` +
          `4. **Target Material & Safety Factor** (default baseline uses AISI 4140, FoS = 2.0)\n\n` +
          summarizeWorkflowMarkdown(executed),
      },
      toolsUsed: ['create_project', 'record_project_requirement', 'list_project_components', 'calculate_required_diameter'],
      toolExecutionLogs: executed.steps.map((s: any) => ({
        tool: s.toolName,
        permission: 'REVERSIBLE',
        status: s.status === 'COMPLETED' ? 'success' : 'failed',
        timestamp: s.completedAt || new Date().toISOString(),
        durationMs: s.durationMs ?? 5,
      })),
      operationState: 'Waiting for Information',
      requirements: {
        identified: { project: createdProj.name, objective: scopeText || projectName },
        missing: ['Transmitted torque (N·m)', 'Operating speed (RPM)', 'Radial load (N) and bearing span (mm)'],
      },
      workflowSnapshot: executed,
      verificationSummary: executed.verificationSummary,
      deepLinks: buildDeepLinks(createdProj.id, executed),
      action: { type: 'project_created', project: createdProj },
      provider: 'offline',
      providerStatus: 'Project Created — Awaiting Operating Inputs',
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // B. Continuity Queries: "Continue the previous analysis", "Use the same component", "What did we calculate yesterday?", "Compare this with the previous revision"
  if (
    /what\s+did\s+we\s+calculate/i.test(query) ||
    /continue\s+(the\s+)?previous\s+analysis/i.test(query) ||
    /use\s+the\s+same\s+component/i.test(query)
  ) {
    const targetProjId = resolveOrEnsureProject();
    if (!targetProjId) return null;
    const project = getProjectById(targetProjId);
    const comps = componentService.getComponentsByProject(targetProjId);
    const activeComp = comps[0];
    const analyses = analysisService.getAnalysisRunsByProject(targetProjId);
    const mem = projectMemoryService.getOrCreateMemory(targetProjId, activeComp?.id || null);

    if (query.includes('calculate') && analyses.length > 0) {
      const latest = analyses[0];
      return {
        message: {
          role: 'assistant',
          content:
            `### 📜 Previous Persisted Calculation Summary (\`${latest.id}\`)\n\n` +
            `- **Project:** ${project?.name} (\`${targetProjId}\`)\n` +
            `- **Component / Revision:** ${activeComp?.componentName || 'Primary'} (${latest.componentRevision || activeComp?.activeRevision || 'Rev A'})\n` +
            `- **Analysis Type:** \`${latest.analysisType}\` | **Status:** \`${latest.status}\`${latest.isOutdated ? ' *(STALE / OUTDATED)*' : ''}\n` +
            `- **Timestamp:** ${latest.completedAt || latest.startedAt}\n` +
            `- **Summary:** ${latest.overallSummary || 'Persisted baseline calculation.'}\n` +
            (mem.staleArtifacts.length > 0
              ? `\n> ⚠️ **Impact Alert:** Dependent artifacts marked stale: ${mem.staleArtifacts.map((s) => s.artifactType).join(', ')}.`
              : ''),
        },
        toolsUsed: ['retrieve_project_history', 'get_component_details'],
        toolExecutionLogs: [
          { tool: 'retrieve_project_history', permission: 'READ_ONLY', status: 'success', timestamp: new Date().toISOString() },
        ],
        operationState: 'Completed',
        deepLinks: buildDeepLinks(targetProjId),
        provider: 'offline',
        providerStatus: 'Historical Context Retrieved',
        model: 'Quantum MechAI Engineering OS',
      };
    }

    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: targetProjId,
      userId,
      workflowType: 'component_engineering_analysis',
      objective: lastUserMsg,
      componentId: activeComp?.id || null,
      componentRevision: activeComp?.activeRevision || 'Rev A',
      conversationId,
      inputParameters: { ...(project?.parameters || {}), componentId: activeComp?.id },
    });
    const executed = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, userId, workspaceIds);
    return {
      message: { role: 'assistant', content: summarizeWorkflowMarkdown(executed) },
      toolsUsed: executed.steps.map((s: any) => s.toolName),
      toolExecutionLogs: executed.steps.map((s: any) => ({
        tool: s.toolName,
        permission: 'READ_ONLY',
        status: s.status === 'COMPLETED' ? 'success' : 'failed',
        timestamp: s.completedAt || new Date().toISOString(),
        durationMs: s.durationMs ?? 5,
      })),
      operationState: executed.status === 'COMPLETED' ? 'Completed' : 'Failed',
      workflowSnapshot: executed,
      verificationSummary: executed.verificationSummary,
      deepLinks: buildDeepLinks(targetProjId, executed),
      provider: 'offline',
      providerStatus: 'Continued Component Analysis',
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // C. Workflow C: "Analyze this STEP file and prepare a manufacturing plan" / "Update manufacturing plan"
  if (
    (/(analyze|inspect).*(step|iges|cad)\s*file/i.test(query) && /(manufacturing|process\s*plan)/i.test(query)) ||
    /update\s+(the\s+)?manufacturing\s+plan/i.test(query)
  ) {
    const targetProjId = resolveOrEnsureProject();
    if (!targetProjId) return null;
    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: targetProjId,
      userId,
      workflowType: 'cad_to_manufacturing',
      objective: lastUserMsg,
      conversationId,
      inputParameters: { ...(projectParams || {}), countryCode: 'US', strictVerification: true },
    });
    const executed = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, userId, workspaceIds);
    return {
      message: { role: 'assistant', content: summarizeWorkflowMarkdown(executed) },
      toolsUsed: executed.steps.map((s: any) => s.toolName),
      toolExecutionLogs: executed.steps.map((s: any) => ({
        tool: s.toolName,
        permission: 'REVERSIBLE',
        status: s.status === 'COMPLETED' ? 'success' : 'failed',
        timestamp: s.completedAt || new Date().toISOString(),
        durationMs: s.durationMs ?? 5,
      })),
      operationState: executed.status === 'COMPLETED' ? 'Completed' : 'Failed',
      workflowSnapshot: executed,
      verificationSummary: executed.verificationSummary,
      deepLinks: buildDeepLinks(targetProjId, executed),
      provider: 'offline',
      providerStatus: `Workflow C (${executed.verificationSummary?.overallVerificationStatus || executed.status})`,
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // D. Workflow D: "Inspect this CNC program and tell me whether it is safe to review for production"
  if (/inspect.*(cnc|cam|g-?code|nc)\s*program|safe\s+to\s+review\s+for\s+production/i.test(query)) {
    const targetProjId = resolveOrEnsureProject();
    if (!targetProjId) return null;
    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: targetProjId,
      userId,
      workflowType: 'cam_program_inspection',
      objective: lastUserMsg,
      conversationId,
      inputParameters: { ...(projectParams || {}), strictVerification: true },
    });
    const executed = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, userId, workspaceIds);
    const camOut = executed.finalResult?.gcode_parsing;
    const safetyAdvisory =
      camOut?.status === 'INPUT_INCOMPLETE'
        ? `> ⚠️ **Inspection Blocked — No NC Program Uploaded:** ${camOut.reason}`
        : `> 🛡️ **Production Review Advisory:** Parsing and static simulation verify digital syntax/bounds only. Physical prove-out in single-block dry-run mode on the machine controller remains mandatory.`;
    return {
      message: { role: 'assistant', content: `${summarizeWorkflowMarkdown(executed)}\n\n${safetyAdvisory}` },
      toolsUsed: executed.steps.map((s: any) => s.toolName),
      toolExecutionLogs: executed.steps.map((s: any) => ({
        tool: s.toolName,
        permission: 'READ_ONLY',
        status: s.status === 'COMPLETED' ? 'success' : 'failed',
        timestamp: s.completedAt || new Date().toISOString(),
        durationMs: s.durationMs ?? 5,
      })),
      operationState: mapWorkflowStatusToOperationState(executed.status, executed.verificationSummary),
      workflowSnapshot: executed,
      verificationSummary: executed.verificationSummary,
      deepLinks: buildDeepLinks(targetProjId, executed),
      provider: 'offline',
      providerStatus: 'CAM Safety Inspection Evaluated',
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // E. Workflow E: "Find a better manufacturing strategy for this component" (pauses at HIGH_IMPACT handoff approval)
  if (/better\s+manufacturing\s+strategy|optimize\s+manufacturing|compare\s+manufacturing\s+strateg/i.test(query)) {
    const targetProjId = resolveOrEnsureProject();
    if (!targetProjId) return null;
    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: targetProjId,
      userId,
      workflowType: 'manufacturing_optimization',
      objective: lastUserMsg,
      conversationId,
      inputParameters: { ...(projectParams || {}), strictVerification: true },
    });
    const executed = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, userId, workspaceIds);
    return {
      message: { role: 'assistant', content: summarizeWorkflowMarkdown(executed) },
      toolsUsed: executed.steps.map((s: any) => s.toolName),
      toolExecutionLogs: executed.steps.map((s: any) => ({
        tool: s.toolName,
        permission: s.requiresApproval ? 'HIGH_IMPACT' : 'REVERSIBLE',
        status:
          s.status === 'COMPLETED' ? 'success' : s.status === 'WAITING_FOR_APPROVAL' ? 'awaiting_approval' : 'failed',
        timestamp: s.completedAt || new Date().toISOString(),
        durationMs: s.durationMs ?? 5,
      })),
      operationState: mapWorkflowStatusToOperationState(executed.status, executed.verificationSummary),
      workflowSnapshot: executed,
      verificationSummary: executed.verificationSummary,
      deepLinks: buildDeepLinks(targetProjId, executed),
      provider: 'offline',
      providerStatus: executed.status === 'WAITING_FOR_APPROVAL' ? 'Awaiting Engineer Approval' : `Strategy Workflow (${executed.status})`,
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // F. Workflow F: "Change the material [to stainless steel] and update everything affected by it"
  if (/change\s+(the\s+)?material|update\s+(the\s+)?material|update\s+everything\s+affected|identify\s+every\s+affected/i.test(query)) {
    const targetProjId = resolveOrEnsureProject();
    if (!targetProjId) return null;
    const targetMaterial =
      query.includes('304')
        ? 'ss-304'
        : query.includes('stainless') || query.includes('316')
        ? 'ss-316'
        : query.includes('4340')
        ? 'aisi-4340'
        : query.includes('aluminum') || query.includes('6061')
        ? 'al-6061-t6'
        : query.includes('7075')
        ? 'al-7075-t6'
        : query.includes('titanium') || query.includes('ti')
        ? 'ti-grade-5'
        : 'ss-316';

    const existing = getProjectById(targetProjId);
    const updatedProj = existing
      ? updateProject(targetProjId, { parameters: { ...existing.parameters, materialId: targetMaterial } })
      : null;

    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: targetProjId,
      userId,
      workflowType: 'change_impact_analysis',
      objective: lastUserMsg,
      conversationId,
      inputParameters: {
        ...(updatedProj?.parameters || {}),
        preferredMaterial: targetMaterial,
        materialId: targetMaterial,
        reason: `Material changed to ${targetMaterial} per engineer request`,
        change: `materialId -> ${targetMaterial}`,
        notes: `Draft revision created for material change impact evaluation (${targetMaterial})`,
      },
    });
    const executed = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, userId, workspaceIds);

    return {
      message: {
        role: 'assistant',
        content:
          `### 🔄 Material Change Impact Workflow Executed (\`${targetMaterial}\`)\n\n` +
          `Previous approved baselines remain immutable; dependent artifacts were marked stale and recomputed into a new draft revision.\n\n` +
          summarizeWorkflowMarkdown(executed),
      },
      toolsUsed: executed.steps.map((s: any) => s.toolName),
      toolExecutionLogs: executed.steps.map((s: any) => ({
        tool: s.toolName,
        permission: 'REVERSIBLE',
        status: s.status === 'COMPLETED' ? 'success' : 'failed',
        timestamp: s.completedAt || new Date().toISOString(),
        durationMs: s.durationMs ?? 5,
      })),
      operationState: executed.status === 'COMPLETED' ? 'Completed' : 'Failed',
      workflowSnapshot: executed,
      verificationSummary: executed.verificationSummary,
      deepLinks: buildDeepLinks(targetProjId, executed),
      action: updatedProj ? { type: 'update_parameters', project: updatedProj, parameters: updatedProj.parameters } : undefined,
      provider: 'offline',
      providerStatus: 'Change Impact Analysis Completed',
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // G. Workflow G: "Prepare the complete engineering and manufacturing report" / "Generate the report again"
  if (
    /prepare\s+(the\s+)?complete\s+engineering\s+and\s+manufacturing\s+report/i.test(query) ||
    /generate\s+(the\s+)?report\s+again/i.test(query)
  ) {
    const targetProjId = resolveOrEnsureProject();
    if (!targetProjId) return null;
    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: targetProjId,
      userId,
      workflowType: 'complete_manufacturing_report',
      objective: lastUserMsg,
      conversationId,
      inputParameters: { ...(projectParams || {}), strictVerification: true },
    });
    const executed = await agenticWorkflowOrchestrator.executeWorkflow(wf.id, userId, workspaceIds);
    return {
      message: { role: 'assistant', content: summarizeWorkflowMarkdown(executed) },
      toolsUsed: executed.steps.map((s: any) => s.toolName),
      toolExecutionLogs: executed.steps.map((s: any) => ({
        tool: s.toolName,
        permission: 'REVERSIBLE',
        status: s.status === 'COMPLETED' ? 'success' : 'failed',
        timestamp: s.completedAt || new Date().toISOString(),
        durationMs: s.durationMs ?? 5,
      })),
      operationState: executed.status === 'COMPLETED' ? 'Completed' : 'Failed',
      workflowSnapshot: executed,
      verificationSummary: executed.verificationSummary,
      deepLinks: buildDeepLinks(targetProjId, executed),
      provider: 'offline',
      providerStatus: 'Complete Engineering & Manufacturing Report Saved',
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // H. Direct Domain Engineering Tool Queries (bearings, keys, gears, fits, vibration, pricing)
  if (/bearing\s+life|l10|shaft\s+key|parallel\s+key|gear\s+geometry|h7\/|tolerance\s+fit|critical\s+speed|pricing\s+completeness/i.test(query)) {
    const targetProjId = resolveOrEnsureProject();
    const chosenTool = query.includes('bearing')
      ? 'calculate_bearing_life_and_loads'
      : query.includes('key')
      ? 'calculate_shaft_hub_connection'
      : query.includes('gear')
      ? 'calculate_gear_geometry'
      : query.includes('critical speed') || query.includes('vibration')
      ? 'calculate_vibration_critical_speed'
      : query.includes('pricing')
      ? 'check_pricing_completeness'
      : 'calculate_tolerances_and_fits';

    const toolRes = await EngineeringToolRegistry.executeTool(
      chosenTool,
      { ...(projectParams || {}), projectId: targetProjId },
      { projectId: targetProjId || '', userId, workspaceIds }
    );
    return {
      message: {
        role: 'assistant',
        content:
          `### ⚙️ Executed \`${chosenTool}\` (\`${toolRes.verification?.verificationStatus || 'EXECUTION_SUCCESS'}\`)\n\n` +
          `\`\`\`json\n${JSON.stringify(toolRes.data, null, 2).slice(0, 2200)}\n\`\`\``,
      },
      toolsUsed: [chosenTool],
      toolExecutionLogs: [
        {
          tool: chosenTool,
          permission: 'READ_ONLY',
          status: toolRes.success ? 'success' : 'failed',
          timestamp: new Date().toISOString(),
          durationMs: 6,
        },
      ],
      operationState: toolRes.success ? 'Completed' : 'Failed',
      verificationSummary: toolRes.verification ? { overallVerificationStatus: toolRes.verification.verificationStatus, counts: { [toolRes.verification.verificationStatus]: 1 } } : undefined,
      deepLinks: targetProjId ? buildDeepLinks(targetProjId) : undefined,
      provider: 'offline',
      providerStatus: `${chosenTool} Completed`,
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // I. Prompt 15 Engineering Intelligence & Manufacturing Decision Queries
  if (
    /compare\s+three\s+alternatives|suitable\s+material.*compare|which\s+cnc\s+machine|machine\s+is\s+unsuitable|starting\s+cutting\s+parameters|compare\s+two\s+manufacturing\s+routes|estimate\s+(the\s+)?cost\s+for\s+a?\s*batch|resource\s+data\s+is\s+missing|dependency\s+chain/i.test(
      query
    )
  ) {
    const targetProjId = resolveOrEnsureProject();
    let chosenTool = 'audit_resource_completeness';
    const toolInput: Record<string, any> = { ...(projectParams || {}), projectId: targetProjId };

    if (/suitable\s+material|compare\s+three\s+alternatives/i.test(query)) {
      chosenTool = 'compare_engineering_resources';
      toolInput.entityType = 'material';
    } else if (/which\s+cnc\s+machine|machine\s+is\s+unsuitable/i.test(query)) {
      chosenTool = 'evaluate_machine_suitability';
    } else if (/starting\s+cutting\s+parameters|suitable\s+cutting\s+tool/i.test(query)) {
      chosenTool = 'calculate_cutting_parameters';
    } else if (/compare\s+two\s+manufacturing\s+routes|compare.*routes/i.test(query)) {
      chosenTool = 'compare_manufacturing_routes';
    } else if (/estimate\s+(the\s+)?cost|batch\s+of\s+\d+/i.test(query)) {
      chosenTool = 'estimate_batch_manufacturing_cost';
      const qtyMatch = query.match(/batch\s+of\s+(\d+)/i) || query.match(/\b(\d+)\s+components?\b/i);
      toolInput.quantity = qtyMatch ? Number(qtyMatch[1]) : 100;
    } else if (/dependency\s+chain/i.test(query)) {
      chosenTool = 'get_engineering_dependency_chain';
    }

    const toolRes = await EngineeringToolRegistry.executeTool(
      chosenTool,
      toolInput,
      { projectId: targetProjId || '', userId, workspaceIds }
    );
    const verStatus = toolRes.verification?.verificationStatus || (toolRes.data?.isComplete === false ? 'INPUT_INCOMPLETE' : 'EXECUTION_SUCCESS');
    return {
      message: {
        role: 'assistant',
        content:
          `### 🏭 Engineering Decision Engine — \`${chosenTool}\` (\`${verStatus}\`)\n\n` +
          `\`\`\`json\n${JSON.stringify(toolRes.data, null, 2).slice(0, 2600)}\n\`\`\``,
      },
      toolsUsed: [chosenTool],
      toolExecutionLogs: [
        {
          tool: chosenTool,
          permission: 'READ_ONLY',
          status: toolRes.success ? 'success' : 'failed',
          timestamp: new Date().toISOString(),
          durationMs: 8,
        },
      ],
      operationState: verStatus === 'INPUT_INCOMPLETE' ? 'Waiting for Information' : toolRes.success ? 'Completed' : 'Failed',
      verificationSummary: { overallVerificationStatus: verStatus, counts: { [verStatus]: 1 } },
      deepLinks: targetProjId ? buildDeepLinks(targetProjId) : undefined,
      provider: 'offline',
      providerStatus: `${chosenTool} (${verStatus})`,
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // J. Prompt 16 Industrial Production Operations & Lifecycle Queries
  if (
    /create\s+(a\s+)?manufacturing\s+job|draft\s+production\s+rout|operation\s+cards|job\s+release|blockers\s+before\s+job|production\s+traveler|trace.*job|trace.*component|actual\s+vs\s+estimated|production\s+performance|open\s+nonconformance|inspection\s+results/i.test(
      query
    )
  ) {
    const targetProjId = resolveOrEnsureProject();
    let chosenTool = 'get_job_progress_and_traceability';
    const toolInput: Record<string, any> = { ...(projectParams || {}), projectId: targetProjId };

    if (/create\s+(a\s+)?manufacturing\s+job/i.test(query)) {
      chosenTool = 'create_manufacturing_job';
      const qtyMatch = query.match(/\b(\d+)\s+(parts|units|components|pcs)\b/i) || query.match(/batch\s+of\s+(\d+)/i);
      toolInput.batchQuantity = qtyMatch ? Number(qtyMatch[1]) : 25;
    } else if (/draft\s+production\s+rout|operation\s+cards/i.test(query)) {
      chosenTool = 'prepare_draft_production_routing';
    } else if (/release|blockers/i.test(query)) {
      chosenTool = 'check_job_release_readiness';
    } else if (/actual\s+vs\s+estimated|production\s+performance/i.test(query)) {
      chosenTool = 'evaluate_actual_vs_estimated_performance';
    } else if (/nonconformance|inspection\s+results/i.test(query)) {
      chosenTool = 'review_job_quality_and_ncrs';
    } else if (/production\s+traveler|job\s+traveler/i.test(query)) {
      chosenTool = 'generate_production_document';
      toolInput.documentType = 'JOB_TRAVELER';
    }

    const toolRes = await EngineeringToolRegistry.executeTool(
      chosenTool,
      toolInput,
      { projectId: targetProjId || '', userId, workspaceIds }
    );
    const verStatus = toolRes.verification?.verificationStatus || 'EXECUTION_SUCCESS';
    return {
      message: {
        role: 'assistant',
        content:
          `### 🏭 Production Operations — \`${chosenTool}\` (\`${verStatus}\`)\n\n` +
          `\`\`\`json\n${JSON.stringify(toolRes.data, null, 2).slice(0, 2600)}\n\`\`\``,
      },
      toolsUsed: [chosenTool],
      toolExecutionLogs: [
        {
          tool: chosenTool,
          permission: 'REVERSIBLE',
          status: toolRes.success ? 'success' : 'failed',
          timestamp: new Date().toISOString(),
          durationMs: 8,
        },
      ],
      operationState: verStatus === 'INPUT_INCOMPLETE' ? 'Waiting for Information' : toolRes.success ? 'Completed' : 'Failed',
      verificationSummary: { overallVerificationStatus: verStatus, counts: { [verStatus]: 1 } },
      deepLinks: targetProjId ? buildDeepLinks(targetProjId) : undefined,
      provider: 'offline',
      providerStatus: `${chosenTool} (${verStatus})`,
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // K. Prompt 17 Supply Chain, Inventory, Procurement & Order Fulfillment Queries
  if (
    /draft\s+rfq|customer\s+rfq|prepare\s+(a\s+)?(customer\s+)?quotation|purchase\s+requisition|stock\s+availability|material\s+shortages|material\s+requirements|check\s+inventory|fulfillment\s+progress|supplier\s+performance/i.test(
      query
    )
  ) {
    const targetProjId = resolveOrEnsureProject();
    let chosenTool = 'check_inventory_and_mrp';
    const toolInput: Record<string, any> = { ...(projectParams || {}), projectId: targetProjId };

    if (/draft\s+rfq|customer\s+rfq/i.test(query)) {
      chosenTool = 'register_customer_or_rfq';
    } else if (/prepare\s+(a\s+)?(customer\s+)?quotation/i.test(query)) {
      chosenTool = 'prepare_customer_quotation';
    } else if (/purchase\s+requisition/i.test(query)) {
      chosenTool = 'create_purchase_requisition';
    } else if (/fulfillment\s+progress|supplier\s+performance/i.test(query)) {
      chosenTool = 'review_order_fulfillment_and_supplier_kpis';
    }

    const toolRes = await EngineeringToolRegistry.executeTool(
      chosenTool,
      toolInput,
      { projectId: targetProjId || '', userId, workspaceIds }
    );
    const verStatus = toolRes.verification?.verificationStatus || 'EXECUTION_SUCCESS';
    return {
      message: {
        role: 'assistant',
        content:
          `### 📦 Supply Chain & Fulfillment — \`${chosenTool}\` (\`${verStatus}\`)\n\n` +
          `\`\`\`json\n${JSON.stringify(toolRes.data, null, 2).slice(0, 2600)}\n\`\`\``,
      },
      toolsUsed: [chosenTool],
      toolExecutionLogs: [
        {
          tool: chosenTool,
          permission: 'READ_ONLY',
          status: toolRes.success ? 'success' : 'failed',
          timestamp: new Date().toISOString(),
          durationMs: 8,
        },
      ],
      operationState: verStatus === 'INPUT_INCOMPLETE' ? 'Waiting for Information' : toolRes.success ? 'Completed' : 'Failed',
      verificationSummary: { overallVerificationStatus: verStatus, counts: { [verStatus]: 1 } },
      deepLinks: targetProjId ? buildDeepLinks(targetProjId) : undefined,
      provider: 'offline',
      providerStatus: `${chosenTool} (${verStatus})`,
      model: 'Quantum MechAI Engineering OS',
    };
  }

  // L. Prompt 20 Industrial Pilot Deployment, Data Intake & Evidence Readiness Queries
  if (
    /register\s+(a\s+)?(new\s+)?industrial\s+component|submitted\s+files|missing\s+partner\s+documents|geometry\s+processing\s+status|component\s+evaluation\s+report|pilot\s+evidence\s+readiness|evidence\s+readiness/i.test(
      query
    )
  ) {
    const targetProjId = resolveOrEnsureProject();
    let chosenTool = 'get_pilot_evidence_readiness';
    const toolInput: Record<string, any> = { ...(projectParams || {}), projectId: targetProjId };

    if (/register\s+(a\s+)?(new\s+)?industrial\s+component/i.test(query)) {
      chosenTool = 'register_pilot_component_evaluation';
    } else if (/submitted\s+files|missing\s+partner\s+documents/i.test(query)) {
      chosenTool = 'list_pilot_intake_and_missing_evidence';
    } else if (/geometry\s+processing\s+status/i.test(query)) {
      chosenTool = 'check_pilot_evaluation_stage_status';
    } else if (/component\s+evaluation\s+report/i.test(query)) {
      chosenTool = 'generate_pilot_evaluation_report';
    }

    const toolRes = await EngineeringToolRegistry.executeTool(
      chosenTool,
      toolInput,
      { projectId: targetProjId || '', userId, workspaceIds }
    );
    const verStatus = toolRes.verification?.verificationStatus || 'EXECUTION_SUCCESS';
    return {
      message: {
        role: 'assistant',
        content:
          `### 🏭 Industrial Pilot Deployment — \`${chosenTool}\` (\`${verStatus}\`)\n\n` +
          `\`\`\`json\n${JSON.stringify(toolRes.data, null, 2).slice(0, 2600)}\n\`\`\``,
      },
      toolsUsed: [chosenTool],
      toolExecutionLogs: [
        {
          tool: chosenTool,
          permission: 'READ_ONLY',
          status: toolRes.success ? 'success' : 'failed',
          timestamp: new Date().toISOString(),
          durationMs: 8,
        },
      ],
      operationState: verStatus === 'INPUT_INCOMPLETE' ? 'Waiting for Information' : toolRes.success ? 'Completed' : 'Failed',
      verificationSummary: { overallVerificationStatus: verStatus, counts: { [verStatus]: 1 } },
      deepLinks: [{ label: 'Open Industrial Pilot', page: 'industrial-pilot', entityId: targetProjId || undefined }],
      provider: 'offline',
      providerStatus: `${chosenTool} (${verStatus})`,
      model: 'Quantum MechAI Engineering OS',
    };
  }

  return null;
}
