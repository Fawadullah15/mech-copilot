import { API_BASE_URL, authorizedFetch } from './authApi';

export interface WorkflowStepDTO {
  id: string;
  stepOrder: number;
  stepKey: string;
  name: string;
  description: string;
  toolName: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED' | 'WAITING_FOR_APPROVAL';
  dependencies?: string[];
  parallelGroup?: string | null;
  requiresApproval?: boolean;
  verificationStatus?: string | null;
  verificationNotes?: any;
  inputData: any;
  outputData: any;
  errorMessage: string | null;
  durationMs: number | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface AgenticWorkflowDTO {
  id: string;
  projectId: string;
  userId: string;
  workflowType: string;
  title: string;
  status:
    | 'QUEUED'
    | 'PLANNING'
    | 'WAITING_FOR_INPUT'
    | 'RUNNING'
    | 'WAITING_FOR_APPROVAL'
    | 'COMPLETED'
    | 'PARTIALLY_COMPLETED'
    | 'FAILED'
    | 'CANCELLED';
  currentStepIndex: number;
  totalSteps: number;
  inputParameters: Record<string, any>;
  planGraph?: any;
  verificationSummary?: any;
  finalResult: any;
  reportMarkdown: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  steps: WorkflowStepDTO[];
  approvals: any[];
}

export interface RegisteredToolDTO {
  name: string;
  category: string;
  description: string;
  governanceTier: string;
  requiresApproval: boolean;
}

async function handleResponse<T>(res: Response, fallbackMessage: string): Promise<T> {
  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({}));
    throw new Error(errorBody.error || errorBody.message || fallbackMessage);
  }
  return res.json();
}

export const agentWorkflowApi = {
  listTools: async (): Promise<RegisteredToolDTO[]> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/tools`);
    const data = await handleResponse<{ success: boolean; tools: RegisteredToolDTO[] }>(res, 'Failed to fetch registered tools');
    return data.tools;
  },

  createWorkflow: async (payload: {
    projectId: string;
    workflowType: string;
    title?: string;
    inputParameters?: Record<string, any>;
  }): Promise<AgenticWorkflowDTO> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await handleResponse<{ success: boolean; workflow: AgenticWorkflowDTO }>(res, 'Failed to create workflow');
    return data.workflow;
  },

  listProjectWorkflows: async (projectId: string): Promise<AgenticWorkflowDTO[]> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows/project/${projectId}`);
    const data = await handleResponse<{ success: boolean; workflows: AgenticWorkflowDTO[] }>(res, 'Failed to list project workflows');
    return data.workflows;
  },

  getWorkflow: async (workflowId: string): Promise<AgenticWorkflowDTO> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows/${workflowId}`);
    const data = await handleResponse<{ success: boolean; workflow: AgenticWorkflowDTO }>(res, 'Failed to get workflow');
    return data.workflow;
  },

  executeWorkflow: async (workflowId: string): Promise<AgenticWorkflowDTO> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows/${workflowId}/execute`, {
      method: 'POST',
    });
    const data = await handleResponse<{ success: boolean; workflow: AgenticWorkflowDTO }>(res, 'Failed to execute workflow');
    return data.workflow;
  },

  planWorkflow: async (payload: {
    projectId: string;
    workflowType?: string;
    objective?: string;
    componentId?: string;
    inputParameters?: Record<string, any>;
  }): Promise<any> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await handleResponse<{ success: boolean; plan: any }>(res, 'Failed to build workflow plan');
    return data.plan;
  },

  resumeWorkflow: async (workflowId: string): Promise<AgenticWorkflowDTO> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows/${workflowId}/resume`, {
      method: 'POST',
    });
    const data = await handleResponse<{ success: boolean; workflow: AgenticWorkflowDTO }>(res, 'Failed to resume workflow');
    return data.workflow;
  },

  decideApproval: async (
    workflowId: string,
    approvalId: string,
    decision: 'APPROVED' | 'REJECTED',
    notes?: string
  ): Promise<AgenticWorkflowDTO> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows/${workflowId}/approvals/${approvalId}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, notes }),
    });
    const data = await handleResponse<{ success: boolean; workflow: AgenticWorkflowDTO }>(
      res,
      'Failed to record approval decision'
    );
    return data.workflow;
  },

  cancelWorkflow: async (workflowId: string, reason?: string): Promise<AgenticWorkflowDTO> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows/${workflowId}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
    const data = await handleResponse<{ success: boolean; workflow: AgenticWorkflowDTO }>(res, 'Failed to cancel workflow');
    return data.workflow;
  },

  getReport: async (workflowId: string): Promise<string> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/agent/workflows/${workflowId}/report`);
    const data = await handleResponse<{ success: boolean; reportMarkdown: string }>(res, 'Failed to fetch workflow report');
    return data.reportMarkdown;
  },
};
