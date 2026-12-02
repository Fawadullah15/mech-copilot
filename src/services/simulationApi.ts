import { API_BASE_URL, authorizedFetch } from './authApi';

export interface FixturePreset {
  id: string;
  name: string;
  fixtureType: string;
  dimensions: { lengthX: number; widthY: number; heightZ: number };
  clampingRegions: any[];
  position: { x: number; y: number; z: number };
  clearanceZoneMm: number;
  verificationStatus: string;
}

export interface SimulationConfig {
  id: string;
  projectId: string;
  name: string;
  cadFileId: string | null;
  gcodeFileId: string | null;
  processPlanId: string | null;
  machineId: string;
  wcsName: string;
  wcsOrigin: { x: number; y: number; z: number };
  stockType: string;
  stockDimensions: { lengthX: number; widthY: number; heightZ: number; diameter?: number };
  stockOrigin: { x: number; y: number; z: number };
  cadRegistrationOffset: { x: number; y: number; z: number };
  fixtures: any[];
  safetyClearanceMm: number;
  resolutionMode: string;
  createdAt: string;
}

export interface SimulationJobResult {
  jobId: string;
  configId: string;
  status: 'completed' | 'failed' | 'cancelled';
  overallVerdict: string;
  durationMs: number;
  collisions: Array<{
    id: string;
    category: string;
    severity: string;
    status: string;
    gcodeLineNumber: number | null;
    sourceBlock: string | null;
    toolId: string | null;
    affectedComponent: string;
    collisionPoint: { x: number; y: number; z: number };
    penetrationDepthMm: number | null;
    explanation: string;
  }>;
  materialRemoval: {
    method: string;
    resolutionMm: number;
    initialStockVolumeMm3: number;
    finalStockVolumeMm3: number;
    removedVolumeMm3: number;
    volumeRemovalPct: number;
    perOperationMetrics: any[];
    unmachinedRegionsCount: number;
    excessVolumeMm3: number;
    accuracyMetadata: any;
  };
  cadDeviation: {
    comparisonMethod: string;
    samplePointsCount: number;
    tolerancePlusMm: number;
    toleranceMinusMm: number;
    maxOvercutMm: number;
    maxUndercutMm: number;
    meanDeviationMm: number;
    inTolerancePct: number;
    deviationDistribution: Array<{ range: string; count: number; percentage: number }>;
    regionsOfConcern: any[];
  };
  stabilityAnalysis: {
    status: string;
    naturalFrequencyHz: number | null;
    modalStiffnessNm: number | null;
    dampingRatio: number | null;
    spindleSpeedRpm: number;
    axialDepthCutMm: number;
    limitingDepthOfCutMm: number | null;
    chatterPredicted: boolean;
    provenance: string;
    stabilityLobes: Array<{ spindleRpm: number; limitingDepthMm: number }>;
    missingInputs: string[];
    explanation: string;
  } | null;
  reportMarkdown: string;
  requiresEngineeringAction: boolean;
}

async function handleResponse<T>(res: Response, fallbackMessage: string): Promise<T> {
  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({}));
    throw new Error(errorBody.error || errorBody.message || fallbackMessage);
  }
  return res.json();
}

export const simulationApi = {
  getFixturePresets: async (): Promise<FixturePreset[]> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/simulations/fixtures/presets`);
    const data = await handleResponse<{ success: boolean; presets: FixturePreset[] }>(res, 'Failed to fetch fixture presets');
    return data.presets;
  },

  createConfiguration: async (payload: {
    projectId: string;
    name: string;
    cadFileId?: string | null;
    gcodeFileId?: string | null;
    machineId: string;
    stockDimensions: { lengthX: number; widthY: number; heightZ: number };
    fixtures?: any[];
    resolutionMode?: string;
  }): Promise<SimulationConfig> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/simulations/configurations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await handleResponse<{ success: boolean; configuration: SimulationConfig }>(res, 'Failed to create simulation configuration');
    return data.configuration;
  },

  listConfigurations: async (projectId: string): Promise<SimulationConfig[]> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/simulations/configurations/project/${projectId}`);
    const data = await handleResponse<{ success: boolean; configurations: SimulationConfig[] }>(res, 'Failed to list simulation configurations');
    return data.configurations;
  },

  runSimulation: async (configId: string): Promise<SimulationJobResult> => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/simulations/configurations/${configId}/run`, {
      method: 'POST',
    });
    const data = await handleResponse<{ success: boolean; result: SimulationJobResult }>(res, 'Failed to run simulation');
    return data.result;
  },

  evaluateStability: async (payload: {
    toolId: string;
    materialId: string;
    spindleSpeedRpm: number;
    axialDepthCutMm: number;
    naturalFrequencyHz?: number;
    modalStiffnessNm?: number;
    dampingRatio?: number;
  }) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/simulations/stability/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await handleResponse<{ success: boolean; result: any }>(res, 'Failed to evaluate cutting stability');
    return data.result;
  },
};
