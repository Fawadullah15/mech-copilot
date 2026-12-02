import { API_BASE_URL, authorizedFetch } from './authApi';
import type { IsoMaterialGroup, Material, ResourceSourceSummaryDTO } from '../types';

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) {
    throw new Error('Backend API endpoint unreachable (received HTML)');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((body as any).error || `${fallbackMsg} (HTTP ${res.status})`);
  }
  return body as T;
}

// ── DTO Interfaces ───────────────────────────────────────────────────────────

export type SourceType =
  | 'manufacturer_spec'
  | 'standard_derived'
  | 'supplier_quotation'
  | 'engineer_entered'
  | 'demonstration'
  | 'unverified_estimate';

export type MachineCategory =
  | '2_AXIS_LATHE'
  | 'TURNING_CENTER'
  | '3_AXIS_VMC'
  | '3_AXIS_HMC'
  | '4_AXIS_MC'
  | '5_AXIS_MC';

export interface MachineAxisLimitDTO {
  id?: string;
  axisName: string;
  axisType: 'linear' | 'rotary';
  minLimit: number;
  maxLimit: number;
  unit: string;
  maxFeedRate?: number | null;
  rapidRate?: number | null;
  positioningAccuracy?: string | null;
  repeatability?: string | null;
}

export interface SpindleCurvePointDTO {
  id?: string;
  rpm: number;
  powerKw: number;
  torqueNm: number;
  dutyRating: 'continuous' | 'intermittent_s6' | 'peak';
  gearRange?: string | null;
  sourceId?: string | null;
  notes?: string | null;
}

export interface CncMachineDTO {
  id: string;
  workspaceId: string | null;
  manufacturer: string;
  model: string;
  machineCategory: MachineCategory;
  controlledAxes: number;
  description: string;
  controlSystem: string | null;
  maxWorkpieceLengthMm: number | null;
  maxWorkpieceWidthMm: number | null;
  maxWorkpieceHeightMm: number | null;
  xTravelMm: number | null;
  yTravelMm: number | null;
  zTravelMm: number | null;
  maxTurningDiameterMm: number | null;
  maxTurningLengthMm: number | null;
  tableLengthMm: number | null;
  tableWidthMm: number | null;
  maxWorkpieceWeightKg: number | null;
  spindleSpeedMinRpm: number;
  spindleSpeedMaxRpm: number;
  maxSpindlePowerKw: number;
  continuousSpindlePowerKw: number | null;
  maxSpindleTorqueNm: number;
  toolChangerCapacity: number;
  maxFeedRateMmMin: number | null;
  rapidTraverseXMmMin: number | null;
  rapidTraverseYMmMin: number | null;
  rapidTraverseZMmMin: number | null;
  workholdingCompatibility: string[];
  coolantSystems: string[];
  countryCode: string | null;
  machineHourRateAmount: number | null;
  machineHourRateCurrency: string | null;
  machineStatus: 'active' | 'maintenance' | 'inactive' | 'archived';
  isArchived: boolean;
  sourceId: string | null;
  sourceType: string;
  verificationStatus: string;
  resourceOrigin: 'system' | 'user';
  source: ResourceSourceSummaryDTO | null;
  axesLimits?: MachineAxisLimitDTO[];
  spindleCurve?: SpindleCurvePointDTO[];
}

export interface ToolHolderDTO {
  id: string;
  manufacturer: string;
  model: string;
  holderType: string;
  spindleInterface: string;
  clampingDiameterMinMm: number | null;
  clampingDiameterMaxMm: number | null;
  gaugeLengthMm: number | null;
  maxRpm: number | null;
  coolantThrough: boolean;
  verificationStatus: string;
  resourceOrigin: 'system' | 'user';
}

export interface CuttingToolDTO {
  id: string;
  workspaceId: string | null;
  manufacturer: string;
  model: string;
  toolType: string;
  toolFamily: 'turning' | 'milling' | 'drilling_holemaking';
  isIndexableInsert: boolean;
  holderId: string | null;
  holder: ToolHolderDTO | null;
  insertIsoDesignation: string | null;
  cuttingMaterial: string;
  substrate: string | null;
  coating: string | null;
  diameterMm: number;
  fluteCount: number | null;
  cuttingLengthMm: number | null;
  overallLengthMm: number | null;
  shankDiameterMm: number | null;
  noseRadiusMm: number | null;
  maxRpm: number | null;
  recommendedApplication: string | null;
  compatibleIsoGroups: IsoMaterialGroup[];
  recCuttingSpeedMinMMin: number | null;
  recCuttingSpeedMaxMMin: number | null;
  recFeedMin: number | null;
  recFeedMax: number | null;
  feedUnit: 'mm/rev' | 'mm/tooth';
  expectedToolLifeMin: number | null;
  toolLifeConditions: string | null;
  sourceId: string | null;
  sourceType: string;
  verificationStatus: string;
  revisionDate: string | null;
  resourceOrigin: 'system' | 'user';
  isArchived: boolean;
  source: ResourceSourceSummaryDTO | null;
  materialCompatibility?: Array<{
    id: string;
    materialId: string;
    materialName: string;
    isoGroup: IsoMaterialGroup | null;
    suitabilityRating: 'primary' | 'secondary' | 'not_recommended';
    notes: string | null;
  }>;
}

export interface ManufacturingOperationDTO {
  id: string;
  code: string;
  name: string;
  operationFamily: string;
  description: string;
  feedUnit: 'mm/rev' | 'mm/tooth';
  defaultAxesRequired: number;
}

export interface CuttingParameterDTO {
  id: string;
  materialId: string;
  materialName: string;
  isoGroup: IsoMaterialGroup | null;
  toolId: string;
  toolLabel: string;
  toolType: string;
  toolFamily: string;
  toolDiameterMm: number;
  operationId: string;
  operationCode: string;
  operationName: string;
  operationFamily: string;
  feedUnit: 'mm/rev' | 'mm/tooth';
  machiningCondition: 'roughing' | 'semi_finishing' | 'finishing';
  cuttingSpeedMMin: number;
  cuttingSpeedMinMMin: number | null;
  cuttingSpeedMaxMMin: number | null;
  feedPerRevMm: number | null;
  feedPerToothMm: number | null;
  depthOfCutMm: number;
  widthOfCutMm: number | null;
  recommendedCoolant: string | null;
  expectedToolLifeMin: number | null;
  applicableHardnessMinHb: number | null;
  applicableHardnessMaxHb: number | null;
  machineLimitations: string | null;
  isReferenceOnly: boolean;
  sourceId: string | null;
  sourceType: string;
  verificationStatus: string;
  confidenceLevel: 'high' | 'medium' | 'low' | 'unverified';
  notes: string | null;
  source: ResourceSourceSummaryDTO | null;
}

export type CountryCode = 'PK' | 'US' | 'DE' | 'CN' | 'AE';

export type RateCategory =
  | 'material'
  | 'labor_operator'
  | 'labor_engineering'
  | 'labor_setup'
  | 'machine_turning'
  | 'machine_milling'
  | 'machine_specific'
  | 'electricity'
  | 'tooling'
  | 'workholding_fixture'
  | 'heat_treatment'
  | 'surface_finishing'
  | 'transport'
  | 'scrap_recovery';

export interface CountryPricingProfileDTO {
  id: string;
  countryCode: CountryCode;
  countryName: string;
  currencyCode: string;
  currencySymbol: string;
  profileScope: string;
  isDefault: boolean;
  notes: string;
  summary: {
    totalRates: number;
    configuredCount: number;
    unconfiguredCount: number;
    verifiedCount: number;
    demonstrationCount: number;
    expiredCount: number;
    hasUnconfiguredDefaults: boolean;
    hasDemonstrationRates: boolean;
  };
}

export interface PricingRateDTO {
  id: string;
  profileId: string;
  rateCategory: RateCategory;
  itemKey: string;
  itemLabel: string;
  materialId: string | null;
  machineId: string | null;
  amount: number | null;
  currency: string;
  unit: string;
  countryCode: CountryCode;
  supplier: string | null;
  effectiveDate: string | null;
  expiryDate: string | null;
  sourceId: string | null;
  sourceType: string;
  verificationStatus: 'verified' | 'unconfigured' | 'demonstration' | 'unverified' | 'expired';
  isExpired: boolean;
  isConfigured: boolean;
  isDemonstration: boolean;
  notes: string | null;
  updatedAt: string;
  source: ResourceSourceSummaryDTO | null;
}

export interface PricingRateHistoryDTO {
  id: string;
  rateId: string;
  previousAmount: number | null;
  newAmount: number | null;
  previousCurrency: string | null;
  newCurrency: string | null;
  previousStatus: string | null;
  newStatus: string | null;
  effectiveDate: string | null;
  changedBy: string;
  changeReason: string | null;
  changedAt: string;
}

export interface ExchangeRateDTO {
  id: string;
  fromCurrency: string;
  toCurrency: string;
  rate: number | null;
  effectiveDate: string;
  expiryDate: string | null;
  sourceType: string;
  verificationStatus: string;
  isExpired: boolean;
  notes: string | null;
  source: ResourceSourceSummaryDTO | null;
}

export interface CurrencyConversionResultDTO {
  converted: boolean;
  amount: number;
  fromCurrency: string;
  toCurrency: string;
  convertedAmount: number | null;
  rate: number | null;
  effectiveDate: string | null;
  verificationStatus: string;
  reason?: string;
}

export interface ResourceSourceDTO extends ResourceSourceSummaryDTO {
  notes: string | null;
  createdBy: string;
  createdAt: string;
}

export interface ResourceRevisionDTO {
  id: string;
  entityType: string;
  entityId: string;
  versionNumber: number;
  changeType: string;
  snapshot: Record<string, any>;
  sourceId: string | null;
  sourceName: string | null;
  changedBy: string;
  changedAt: string;
  notes: string | null;
}

// ── Query String Helper ──────────────────────────────────────────────────────

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '' && v !== 'All') {
      qs.set(k, String(v));
    }
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

// ── Pure Formatting, Filtering & CSV Import Helpers ──────────────────────────

export function formatMissingMetric(
  value: number | null | undefined,
  unit: string,
  decimals = 1
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'Not specified';
  }
  const formatted = Number.isInteger(value) ? String(value) : value.toFixed(decimals);
  return unit ? `${formatted} ${unit}` : formatted;
}

export function filterMachinesList(
  machines: CncMachineDTO[],
  filters: { search?: string; category?: string; minPowerKw?: number; showArchived?: boolean }
): CncMachineDTO[] {
  const q = (filters.search || '').trim().toLowerCase();
  return machines.filter((m) => {
    if (!filters.showArchived && m.isArchived) return false;
    if (filters.category && filters.category !== 'All' && m.machineCategory !== filters.category) return false;
    if (filters.minPowerKw && m.maxSpindlePowerKw < filters.minPowerKw) return false;
    if (q) {
      const hay = `${m.manufacturer} ${m.model} ${m.controlSystem || ''} ${m.description || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function filterCuttingToolsList(
  tools: CuttingToolDTO[],
  filters: { search?: string; toolFamily?: string; isoGroup?: string; showArchived?: boolean }
): CuttingToolDTO[] {
  const q = (filters.search || '').trim().toLowerCase();
  return tools.filter((t) => {
    if (!filters.showArchived && t.isArchived) return false;
    if (filters.toolFamily && filters.toolFamily !== 'All' && t.toolFamily !== filters.toolFamily) return false;
    if (filters.isoGroup && filters.isoGroup !== 'All' && !t.compatibleIsoGroups.includes(filters.isoGroup as IsoMaterialGroup)) {
      return false;
    }
    if (q) {
      const hay = `${t.manufacturer} ${t.model} ${t.insertIsoDesignation || ''} ${t.cuttingMaterial} ${t.coating || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

const VALID_RATE_CATEGORIES: ReadonlySet<string> = new Set([
  'material',
  'labor_operator',
  'labor_engineering',
  'labor_setup',
  'machine_turning',
  'machine_milling',
  'machine_specific',
  'electricity',
  'tooling',
  'workholding_fixture',
  'heat_treatment',
  'surface_finishing',
  'transport',
  'scrap_recovery',
]);

export function parsePricingCsvImport(csvText: string): {
  items: Array<{
    rateCategory: RateCategory;
    itemKey: string;
    itemLabel: string;
    amount: number | null;
    unit: string;
    notes?: string;
  }>;
  errors: string[];
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  if (lines.length === 0) {
    return { items: [], errors: ['CSV input is empty'] };
  }

  const items: Array<{
    rateCategory: RateCategory;
    itemKey: string;
    itemLabel: string;
    amount: number | null;
    unit: string;
    notes?: string;
  }> = [];
  const errors: string[] = [];

  lines.forEach((line, idx) => {
    const parts = line.split(',').map((p) => p.trim());
    // Skip optional header row
    if (idx === 0 && (parts[0].toLowerCase() === 'ratecategory' || parts[0].toLowerCase() === 'rate_category' || parts[0].toLowerCase() === 'category')) {
      return;
    }
    if (parts.length < 5) {
      errors.push(`Line ${idx + 1}: expected "rateCategory,itemKey,itemLabel,amount,unit[,notes]"`);
      return;
    }
    const [rateCategory, itemKey, itemLabel, rawAmount, unit, notes] = parts;
    if (!VALID_RATE_CATEGORIES.has(rateCategory)) {
      errors.push(`Line ${idx + 1}: unknown rateCategory "${rateCategory}"`);
      return;
    }
    if (!itemKey || !unit) {
      errors.push(`Line ${idx + 1}: itemKey and unit are required`);
      return;
    }
    let amount: number | null = null;
    if (rawAmount !== '' && rawAmount.toLowerCase() !== 'null' && rawAmount.toLowerCase() !== 'unconfigured') {
      const parsed = Number(rawAmount);
      if (!Number.isFinite(parsed) || parsed < 0) {
        errors.push(`Line ${idx + 1}: invalid non-negative numeric amount "${rawAmount}"`);
        return;
      }
      amount = parsed;
    }
    items.push({
      rateCategory: rateCategory as RateCategory,
      itemKey,
      itemLabel: itemLabel || itemKey,
      amount,
      unit,
      notes: notes || undefined,
    });
  });

  return { items, errors };
}

// ── API Client Calls ─────────────────────────────────────────────────────────

export async function fetchMaterialsApi(filters?: {
  search?: string;
  category?: string;
  isoGroup?: string;
  includeArchived?: boolean;
}): Promise<Material[]> {
  const q = buildQuery({
    search: filters?.search,
    category: filters?.category,
    isoGroup: filters?.isoGroup,
    includeArchived: filters?.includeArchived ? 'true' : undefined,
  });
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/materials${q}`);
  const data = await parseJsonOrThrow<{ materials: Material[] }>(res, 'Failed to fetch materials');
  return data.materials || [];
}

export async function createMaterialApi(payload: Record<string, any>): Promise<Material> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/materials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<Material>(res, 'Failed to create material');
}

export async function updateMaterialApi(id: string, patch: Record<string, any>): Promise<Material> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/materials/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow<Material>(res, 'Failed to update material');
}

export async function archiveMaterialApi(id: string, archived = true): Promise<Material> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/materials/${encodeURIComponent(id)}/archive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived }),
  });
  return parseJsonOrThrow<Material>(res, 'Failed to archive material');
}

export async function fetchMachinesApi(filters?: {
  category?: string;
  search?: string;
  minPowerKw?: number;
  includeArchived?: boolean;
}): Promise<CncMachineDTO[]> {
  const q = buildQuery({
    category: filters?.category,
    search: filters?.search,
    minPowerKw: filters?.minPowerKw,
    includeArchived: filters?.includeArchived ? 'true' : undefined,
  });
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/machines${q}`);
  const data = await parseJsonOrThrow<{ machines: CncMachineDTO[] }>(res, 'Failed to fetch CNC machines');
  return data.machines || [];
}

export async function fetchMachineByIdApi(id: string, includeArchived = false): Promise<CncMachineDTO> {
  const q = includeArchived ? '?includeArchived=true' : '';
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/machines/${encodeURIComponent(id)}${q}`);
  return parseJsonOrThrow<CncMachineDTO>(res, 'Failed to fetch CNC machine details');
}

export async function createMachineApi(payload: Record<string, any>): Promise<CncMachineDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/machines`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<CncMachineDTO>(res, 'Failed to create CNC machine');
}

export async function archiveMachineApi(id: string, archived = true): Promise<CncMachineDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/machines/${encodeURIComponent(id)}/archive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived }),
  });
  return parseJsonOrThrow<CncMachineDTO>(res, 'Failed to archive CNC machine');
}

export async function fetchToolHoldersApi(): Promise<ToolHolderDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/tool-holders`);
  const data = await parseJsonOrThrow<{ holders: ToolHolderDTO[] }>(res, 'Failed to fetch tool holders');
  return data.holders || [];
}

export async function fetchCuttingToolsApi(filters?: {
  toolFamily?: string;
  isoGroup?: string;
  search?: string;
  includeArchived?: boolean;
}): Promise<CuttingToolDTO[]> {
  const q = buildQuery({
    toolFamily: filters?.toolFamily,
    isoGroup: filters?.isoGroup,
    search: filters?.search,
    includeArchived: filters?.includeArchived ? 'true' : undefined,
  });
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/tools${q}`);
  const data = await parseJsonOrThrow<{ tools: CuttingToolDTO[] }>(res, 'Failed to fetch cutting tools');
  return data.tools || [];
}

export async function fetchCuttingToolByIdApi(id: string): Promise<CuttingToolDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/tools/${encodeURIComponent(id)}`);
  return parseJsonOrThrow<CuttingToolDTO>(res, 'Failed to fetch cutting tool details');
}

export async function createCuttingToolApi(payload: Record<string, any>): Promise<CuttingToolDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/tools`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<CuttingToolDTO>(res, 'Failed to create cutting tool');
}

export async function archiveCuttingToolApi(id: string, archived = true): Promise<CuttingToolDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/tools/${encodeURIComponent(id)}/archive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived }),
  });
  return parseJsonOrThrow<CuttingToolDTO>(res, 'Failed to archive cutting tool');
}

export async function fetchManufacturingOperationsApi(): Promise<ManufacturingOperationDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/operations`);
  const data = await parseJsonOrThrow<{ operations: ManufacturingOperationDTO[] }>(
    res,
    'Failed to fetch manufacturing operations'
  );
  return data.operations || [];
}

export async function fetchCuttingParametersApi(filters?: {
  materialId?: string;
  toolId?: string;
  operationCode?: string;
  machiningCondition?: string;
  isoGroup?: string;
}): Promise<CuttingParameterDTO[]> {
  const q = buildQuery({
    materialId: filters?.materialId,
    toolId: filters?.toolId,
    operationCode: filters?.operationCode,
    machiningCondition: filters?.machiningCondition,
    isoGroup: filters?.isoGroup,
  });
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/cutting-parameters${q}`);
  const data = await parseJsonOrThrow<{ parameters: CuttingParameterDTO[] }>(
    res,
    'Failed to fetch cutting parameters'
  );
  return data.parameters || [];
}

export async function createCuttingParameterApi(payload: Record<string, any>): Promise<CuttingParameterDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/cutting-parameters`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<CuttingParameterDTO>(res, 'Failed to save cutting parameter recommendation');
}

export async function fetchCountryPricingProfilesApi(): Promise<CountryPricingProfileDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/pricing/profiles`);
  const data = await parseJsonOrThrow<{ profiles: CountryPricingProfileDTO[] }>(
    res,
    'Failed to fetch country pricing profiles'
  );
  return data.profiles || [];
}

export async function fetchPricingRatesApi(filters?: {
  countryCode?: CountryCode;
  rateCategory?: string;
}): Promise<PricingRateDTO[]> {
  const q = buildQuery({ countryCode: filters?.countryCode, rateCategory: filters?.rateCategory });
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/pricing/rates${q}`);
  const data = await parseJsonOrThrow<{ rates: PricingRateDTO[] }>(res, 'Failed to fetch pricing rates');
  return data.rates || [];
}

export async function upsertPricingRateApi(payload: {
  id?: string;
  profileId?: string;
  countryCode?: CountryCode;
  rateCategory: RateCategory;
  itemKey: string;
  itemLabel: string;
  amount: number | null;
  currency?: string;
  unit: string;
  supplier?: string | null;
  effectiveDate?: string | null;
  expiryDate?: string | null;
  isDemonstration?: boolean;
  sourceType?: SourceType;
  notes?: string | null;
  changeReason?: string | null;
}): Promise<PricingRateDTO> {
  const url = payload.id
    ? `${API_BASE_URL}/api/resources/pricing/rates/${encodeURIComponent(payload.id)}`
    : `${API_BASE_URL}/api/resources/pricing/rates`;
  const res = await authorizedFetch(url, {
    method: payload.id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<PricingRateDTO>(res, 'Failed to save pricing rate');
}

export async function importPricingRatesApi(payload: {
  countryCode: CountryCode;
  supplier?: string;
  effectiveDate?: string;
  expiryDate?: string;
  isDemonstration?: boolean;
  sourceType?: SourceType;
  changeReason?: string;
  items: Array<{
    rateCategory: RateCategory;
    itemKey: string;
    itemLabel?: string;
    amount: number | null;
    unit: string;
    notes?: string;
  }>;
}): Promise<{ importedCount: number; countryCode: string; rates: PricingRateDTO[] }> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/pricing/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow(res, 'Failed to import pricing rates');
}

export async function fetchPricingRateHistoryApi(rateId: string): Promise<PricingRateHistoryDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/pricing/rates/${encodeURIComponent(rateId)}/history`);
  const data = await parseJsonOrThrow<{ history: PricingRateHistoryDTO[] }>(res, 'Failed to fetch rate history');
  return data.history || [];
}

export async function fetchExchangeRatesApi(): Promise<ExchangeRateDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/exchange-rates`);
  const data = await parseJsonOrThrow<{ rates: ExchangeRateDTO[] }>(res, 'Failed to fetch exchange rates');
  return data.rates || [];
}

export async function upsertExchangeRateApi(payload: {
  fromCurrency: string;
  toCurrency: string;
  rate: number | null;
  effectiveDate: string;
  expiryDate?: string | null;
  verificationStatus?: 'verified' | 'unconfigured' | 'unverified' | 'stale';
  notes?: string | null;
}): Promise<ExchangeRateDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/exchange-rates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<ExchangeRateDTO>(res, 'Failed to save exchange rate');
}

export async function convertCurrencyApi(
  amount: number,
  fromCurrency: string,
  toCurrency: string
): Promise<CurrencyConversionResultDTO> {
  const q = buildQuery({ amount, fromCurrency, toCurrency });
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/exchange-rates/convert${q}`);
  return parseJsonOrThrow<CurrencyConversionResultDTO>(res, 'Currency conversion failed');
}

export async function fetchResourceSourcesApi(): Promise<ResourceSourceDTO[]> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/sources`);
  const data = await parseJsonOrThrow<{ sources: ResourceSourceDTO[] }>(res, 'Failed to fetch resource sources');
  return data.sources || [];
}

export async function createResourceSourceApi(payload: {
  sourceName: string;
  sourceType: SourceType;
  referenceUrl?: string;
  documentId?: string;
  publicationDate?: string;
  conditions?: string;
  notes?: string;
}): Promise<ResourceSourceDTO> {
  const res = await authorizedFetch(`${API_BASE_URL}/api/resources/sources`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<ResourceSourceDTO>(res, 'Failed to create resource source');
}

export async function fetchResourceRevisionsApi(entityType: string, entityId: string): Promise<ResourceRevisionDTO[]> {
  const res = await authorizedFetch(
    `${API_BASE_URL}/api/resources/revisions/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`
  );
  const data = await parseJsonOrThrow<{ revisions: ResourceRevisionDTO[] }>(
    res,
    'Failed to fetch revision history'
  );
  return data.revisions || [];
}
