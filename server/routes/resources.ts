import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { resourceService } from '../services/resourceService.js';
import {
  manufacturingResourceService,
  ResourceError,
  type ResourceActor,
} from '../services/manufacturingResourceService.js';
import { resourceGovernanceService } from '../services/resourceGovernanceService.js';
import { manufacturingDecisionService } from '../services/manufacturingDecisionService.js';
import { costIntelligenceService } from '../services/costIntelligenceService.js';
import { industrialOnboardingService } from '../services/industrialOnboardingService.js';
import { requireRole } from '../middleware/auth.js';
import { isPostgresEnabled } from '../db/pgClient.js';
import { getMaterialPg, listMaterialsPg } from '../services/projectPgService.js';
import { compareMaterials } from '../../src/engineering/materials/materialComparison.ts';
import { selectShaftMaterials } from '../../src/engineering/materials/materialSelection.ts';
import {
  addMaterialPricePg,
  addMaterialPropertyPg,
  createMaterialSourcePg,
  getMaterialPricesPg,
  getMaterialPropertiesPg,
  listIncompleteMaterialsPg,
  materialIntelligence,
} from '../services/materialIntelligence.js';

export const resourcesRouter = Router();

// ── Error wrapper ────────────────────────────────────────────────────────────

function handleResourceError(res: Response, err: unknown): void {
  if (err instanceof ResourceError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Internal server error';
  console.error('[Resources Route Error]', msg);
  res.status(500).json({ error: msg });
}

function wrapAsync(handler: (req: Request, res: Response) => Promise<void> | void) {
  return (req: Request, res: Response): void => {
    try {
      const result = handler(req, res);
      if (result && typeof result.catch === 'function') {
        result.catch((err) => handleResourceError(res, err));
      }
    } catch (err) {
      handleResourceError(res, err);
    }
  };
}

function qs(val: unknown): string | undefined {
  if (typeof val === 'string') return val;
  if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
  return undefined;
}

function routeParam(val: unknown): string {
  return qs(val) || '';
}

function getActor(req: Request): ResourceActor {
  const user = req.authUser!;
  return {
    userId: user.id,
    role: user.role,
    workspaceId: user.workspaceIds?.[0] || 'ws-default',
    workspaceIds: user.workspaceIds || ['ws-default'],
  };
}

// RBAC middleware aliases
const requireEngineerPlus = requireRole(['owner', 'administrator', 'engineer']);
const requireAdminPlus = requireRole(['owner', 'administrator']);

// ── Shared Zod schemas ───────────────────────────────────────────────────────

const preferencesPatchSchema = z.object({
  theme: z.enum(['light', 'dark']).optional(),
  unitSystem: z.enum(['SI']).optional(),
  numericalPrecision: z.number().int().min(0).max(6).optional(),
  showDatumGrid: z.boolean().optional(),
  show3dDimensions: z.boolean().optional(),
  defaultFit: z.string().trim().min(1).max(40).optional(),
  profileName: z.string().trim().min(2).max(100).optional(),
  profileTitle: z.string().trim().min(1).max(120).optional(),
});

const isoGroupEnum = z.enum(['P', 'M', 'K', 'N', 'S', 'H']);

const sourceTypeEnum = z.enum([
  'manufacturer_spec', 'standard_derived', 'supplier_quotation',
  'engineer_entered', 'demonstration', 'unverified_estimate',
]);

const verificationStatusEnum = z.enum([
  'verified', 'unverified', 'unconfigured', 'superseded', 'archived',
]);

const machineCategoryEnum = z.enum([
  '2_AXIS_LATHE', 'TURNING_CENTER', '3_AXIS_VMC', '3_AXIS_HMC', '4_AXIS_MC', '5_AXIS_MC',
]);

const toolTypeEnum = z.enum([
  'external_turning_insert', 'internal_turning_tool', 'grooving_tool', 'threading_tool',
  'parting_tool', 'boring_bar',
  'flat_end_mill', 'ball_nose_end_mill', 'bull_nose_end_mill', 'face_mill',
  'roughing_cutter', 'finishing_cutter',
  'twist_drill', 'carbide_drill', 'reamer', 'tap', 'boring_tool', 'countersink',
]);

const toolFamilyEnum = z.enum(['turning', 'milling', 'drilling_holemaking']);
const feedUnitEnum = z.enum(['mm/rev', 'mm/tooth']);
const machiningConditionEnum = z.enum(['roughing', 'semi_finishing', 'finishing']);
const rateCategoryEnum = z.enum([
  'material', 'labor_operator', 'labor_engineering', 'labor_setup',
  'machine_turning', 'machine_milling', 'machine_specific',
  'electricity', 'tooling', 'workholding_fixture',
  'heat_treatment', 'surface_finishing', 'transport', 'scrap_recovery',
]);
const countryCodeEnum = z.enum(['PK', 'US', 'DE', 'CN', 'AE']);

const spindleCurvePointSchema = z.object({
  rpm: z.number().int().min(0),
  powerKw: z.number().min(0),
  torqueNm: z.number().min(0),
  dutyRating: z.enum(['continuous', 'intermittent_s6', 'peak']).optional(),
  gearRange: z.string().nullish(),
  sourceId: z.string().nullish(),
  notes: z.string().nullish(),
});

const machineAxisLimitSchema = z.object({
  axisName: z.string().trim().min(1).max(10),
  axisType: z.enum(['linear', 'rotary']),
  minLimit: z.number(),
  maxLimit: z.number(),
  unit: z.string().trim().min(1).max(20),
  maxFeedRate: z.number().nullish(),
  rapidRate: z.number().nullish(),
  positioningAccuracy: z.string().nullish(),
  repeatability: z.string().nullish(),
});

const machineCreateSchema = z.object({
  workspaceId: z.string().optional(),
  manufacturer: z.string().trim().min(1).max(200),
  model: z.string().trim().min(1).max(200),
  machineCategory: machineCategoryEnum,
  controlledAxes: z.number().int().min(2).max(9),
  description: z.string().nullish(),
  controlSystem: z.string().nullish(),
  maxWorkpieceLengthMm: z.number().positive().nullish(),
  maxWorkpieceWidthMm: z.number().positive().nullish(),
  maxWorkpieceHeightMm: z.number().positive().nullish(),
  xTravelMm: z.number().positive().nullish(),
  yTravelMm: z.number().positive().nullish(),
  zTravelMm: z.number().positive().nullish(),
  maxTurningDiameterMm: z.number().positive().nullish(),
  maxTurningLengthMm: z.number().positive().nullish(),
  tableLengthMm: z.number().positive().nullish(),
  tableWidthMm: z.number().positive().nullish(),
  maxWorkpieceWeightKg: z.number().positive().nullish(),
  spindleSpeedMinRpm: z.number().int().min(0),
  spindleSpeedMaxRpm: z.number().int().min(1),
  maxSpindlePowerKw: z.number().positive(),
  continuousSpindlePowerKw: z.number().positive().nullish(),
  maxSpindleTorqueNm: z.number().positive(),
  toolChangerCapacity: z.number().int().min(1).optional(),
  maxFeedRateMmMin: z.number().positive().nullish(),
  rapidTraverseXMmMin: z.number().positive().nullish(),
  rapidTraverseYMmMin: z.number().positive().nullish(),
  rapidTraverseZMmMin: z.number().positive().nullish(),
  workholdingCompatibility: z.array(z.string().trim()).optional(),
  coolantSystems: z.array(z.string().trim()).optional(),
  countryCode: z.string().nullish(),
  machineHourRateAmount: z.number().min(0).nullish(),
  machineHourRateCurrency: z.string().nullish(),
  machineStatus: z.enum(['active', 'maintenance', 'inactive', 'archived']).optional(),
  sourceId: z.string().nullish(),
  sourceType: sourceTypeEnum.optional(),
  verificationStatus: verificationStatusEnum.optional(),
  axesLimits: z.array(machineAxisLimitSchema).optional(),
  spindleCurve: z.array(spindleCurvePointSchema).optional(),
});

const toolHolderCreateSchema = z.object({
  workspaceId: z.string().optional(),
  manufacturer: z.string().trim().min(1).max(200),
  model: z.string().trim().min(1).max(200),
  holderType: z.string().trim().min(1).max(100),
  spindleInterface: z.string().trim().min(1).max(60),
  clampingDiameterMinMm: z.number().positive().nullish(),
  clampingDiameterMaxMm: z.number().positive().nullish(),
  gaugeLengthMm: z.number().positive().nullish(),
  maxRpm: z.number().int().positive().nullish(),
  coolantThrough: z.boolean().optional(),
  sourceId: z.string().nullish(),
  sourceType: sourceTypeEnum.optional(),
  verificationStatus: verificationStatusEnum.optional(),
});

const cuttingToolCompatSchema = z.object({
  materialId: z.string().trim().min(1),
  isoGroup: isoGroupEnum.nullish(),
  suitabilityRating: z.enum(['primary', 'secondary', 'not_recommended']).optional(),
  notes: z.string().nullish(),
});

const cuttingToolCreateSchema = z.object({
  workspaceId: z.string().optional(),
  manufacturer: z.string().trim().min(1).max(200),
  model: z.string().trim().min(1).max(200),
  toolType: toolTypeEnum,
  toolFamily: toolFamilyEnum,
  isIndexableInsert: z.boolean().optional(),
  holderId: z.string().nullish(),
  insertIsoDesignation: z.string().nullish(),
  cuttingMaterial: z.string().trim().min(1).max(100),
  substrate: z.string().nullish(),
  coating: z.string().nullish(),
  diameterMm: z.number().positive(),
  fluteCount: z.number().int().min(0).nullish(),
  cuttingLengthMm: z.number().positive().nullish(),
  overallLengthMm: z.number().positive().nullish(),
  shankDiameterMm: z.number().positive().nullish(),
  noseRadiusMm: z.number().min(0).nullish(),
  maxRpm: z.number().int().positive().nullish(),
  recommendedApplication: z.string().nullish(),
  compatibleIsoGroups: z.array(isoGroupEnum).optional(),
  recCuttingSpeedMinMMin: z.number().positive().nullish(),
  recCuttingSpeedMaxMMin: z.number().positive().nullish(),
  recFeedMin: z.number().positive().nullish(),
  recFeedMax: z.number().positive().nullish(),
  feedUnit: feedUnitEnum,
  expectedToolLifeMin: z.number().positive().nullish(),
  toolLifeConditions: z.string().nullish(),
  sourceId: z.string().nullish(),
  sourceType: sourceTypeEnum.optional(),
  verificationStatus: verificationStatusEnum.optional(),
  revisionDate: z.string().nullish(),
  materialCompatibility: z.array(cuttingToolCompatSchema).optional(),
});

const cuttingParameterCreateSchema = z.object({
  workspaceId: z.string().optional(),
  materialId: z.string().trim().min(1),
  toolId: z.string().trim().min(1),
  operationId: z.string().trim().min(1),
  machiningCondition: machiningConditionEnum,
  cuttingSpeedMMin: z.number().positive(),
  cuttingSpeedMinMMin: z.number().positive().nullish(),
  cuttingSpeedMaxMMin: z.number().positive().nullish(),
  feedPerRevMm: z.number().positive().nullish(),
  feedPerToothMm: z.number().positive().nullish(),
  depthOfCutMm: z.number().positive(),
  widthOfCutMm: z.number().positive().nullish(),
  recommendedCoolant: z.string().nullish(),
  expectedToolLifeMin: z.number().positive().nullish(),
  applicableHardnessMinHb: z.number().positive().nullish(),
  applicableHardnessMaxHb: z.number().positive().nullish(),
  machineLimitations: z.string().nullish(),
  isReferenceOnly: z.boolean().optional(),
  sourceId: z.string().nullish(),
  sourceType: sourceTypeEnum.optional(),
  verificationStatus: verificationStatusEnum.optional(),
  confidenceLevel: z.enum(['high', 'medium', 'low', 'unverified']).optional(),
  notes: z.string().nullish(),
});

const pricingRateUpsertSchema = z.object({
  id: z.string().optional(),
  profileId: z.string().optional(),
  countryCode: countryCodeEnum.optional(),
  workspaceId: z.string().optional(),
  rateCategory: rateCategoryEnum,
  itemKey: z.string().trim().min(1).max(200),
  itemLabel: z.string().trim().min(1).max(200),
  materialId: z.string().nullish(),
  machineId: z.string().nullish(),
  amount: z.number().min(0).nullable(),
  currency: z.string().optional(),
  unit: z.string().trim().min(1).max(60),
  supplier: z.string().nullish(),
  effectiveDate: z.string().nullish(),
  expiryDate: z.string().nullish(),
  sourceId: z.string().nullish(),
  sourceType: sourceTypeEnum.optional(),
  verificationStatus: z.enum(['verified', 'unconfigured', 'demonstration', 'unverified', 'expired']).optional(),
  isDemonstration: z.boolean().optional(),
  notes: z.string().nullish(),
  changeReason: z.string().nullish(),
});

const pricingImportSchema = z.object({
  countryCode: countryCodeEnum,
  profileId: z.string().optional(),
  sourceId: z.string().nullish(),
  sourceType: sourceTypeEnum.optional(),
  supplier: z.string().nullish(),
  effectiveDate: z.string().nullish(),
  expiryDate: z.string().nullish(),
  isDemonstration: z.boolean().optional(),
  changeReason: z.string().nullish(),
  items: z.array(z.object({
    rateCategory: rateCategoryEnum,
    itemKey: z.string().trim().min(1),
    itemLabel: z.string().optional(),
    amount: z.number().min(0).nullable(),
    unit: z.string().trim().min(1),
    currency: z.string().optional(),
    materialId: z.string().nullish(),
    machineId: z.string().nullish(),
    notes: z.string().nullish(),
  })).min(1),
});

const exchangeRateUpsertSchema = z.object({
  workspaceId: z.string().optional(),
  fromCurrency: z.string().trim().min(3).max(3),
  toCurrency: z.string().trim().min(3).max(3),
  rate: z.number().positive().nullable(),
  effectiveDate: z.string().trim().min(10),
  expiryDate: z.string().nullish(),
  sourceId: z.string().nullish(),
  sourceType: sourceTypeEnum.optional(),
  verificationStatus: z.enum(['verified', 'unconfigured', 'unverified', 'stale']).optional(),
  notes: z.string().nullish(),
});

const sourceCreateSchema = z.object({
  sourceName: z.string().trim().min(1).max(400),
  sourceType: sourceTypeEnum,
  referenceUrl: z.string().nullish(),
  documentId: z.string().nullish(),
  publicationDate: z.string().nullish(),
  retrievalDate: z.string().nullish(),
  conditions: z.string().nullish(),
  verificationStatus: verificationStatusEnum.optional(),
  notes: z.string().nullish(),
  workspaceId: z.string().optional(),
});

const materialMachiningProfileSchema = z.object({
  isoGroup: isoGroupEnum.nullish(),
  conditionLabel: z.string().trim().min(1).max(120).optional(),
  hardnessMinHb: z.number().positive().nullish(),
  hardnessMaxHb: z.number().positive().nullish(),
  machinabilityIndex: z.number().positive().nullish(),
  machinabilityReferenceMethod: z.string().nullish(),
  specificCuttingForceKc11Nmm2: z.number().positive().nullish(),
  kcMcExponent: z.number().min(0).max(1).nullish(),
  specificCuttingForceConditions: z.string().nullish(),
  recCuttingSpeedMinMMin: z.number().positive().nullish(),
  recCuttingSpeedMaxMMin: z.number().positive().nullish(),
  recFeedMinMmRev: z.number().positive().nullish(),
  recFeedMaxMmRev: z.number().positive().nullish(),
  recDocMinMm: z.number().positive().nullish(),
  recDocMaxMm: z.number().positive().nullish(),
  recommendedCoolant: z.string().nullish(),
  notes: z.string().nullish(),
});

const materialCreateSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  workspaceId: z.string().optional(),
  name: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(120),
  grade: z.string().nullish(),
  designation: z.string().nullish(),
  standardDesignation: z.string().nullish(),
  specification: z.string().nullish(),
  manufacturerOrSupplier: z.string().nullish(),
  condition: z.string().nullish(),
  heatTreatmentConditions: z.string().nullish(),
  suitableProcesses: z.array(z.string().trim()).optional(),
  costCategory: z.enum(['Low', 'Medium', 'High', 'Very High']).optional(),
  family: z.string().nullish(),
  productForm: z.string().nullish(),
  temper: z.string().nullish(),
  // Null/omitted = property missing (incomplete record); never an invented default.
  yieldStrength: z.number().positive().nullish(),
  tensileStrength: z.number().positive().nullish(),
  elasticModulus: z.number().positive().nullish(),
  density: z.number().positive().nullish(),
  poissonsRatio: z.number().min(0).max(0.5).nullish(),
  thermalExpansion: z.number().positive().nullish(),
  shearModulus: z.number().positive().nullish(),
  hardnessHB: z.number().positive().nullish(),
  hardnessHRC: z.number().positive().nullish(),
  hardnessHV: z.number().positive().nullish(),
  thermalConductivityWmK: z.number().positive().nullish(),
  specificHeatJKgK: z.number().positive().nullish(),
  maxOperatingTempC: z.number().nullish(),
  isoMaterialGroup: isoGroupEnum.nullish(),
  machinabilityRating: z.number().positive().nullish(),
  machinabilityMethod: z.string().nullish(),
  description: z.string().nullish(),
  sourceId: z.string().nullish(),
  sourceType: sourceTypeEnum.optional(),
  verificationStatus: verificationStatusEnum.optional(),
  machiningProfile: materialMachiningProfileSchema.nullish(),
});

const materialPropertySchema = z.object({
  propertyKey: z.string().trim().min(1).max(60),
  value: z.number().nullish(),
  valueMin: z.number().nullish(),
  valueMax: z.number().nullish(),
  unit: z.string().trim().min(1).max(30),
  basis: z.enum(['minimum_specified', 'typical', 'range', 'maximum_specified', 'user_provided', 'estimated', 'not_applicable']),
  provenanceTier: z.enum(['verified', 'manufacturer', 'user', 'estimated']),
  sourceId: z.string().nullish(),
  conditionLabel: z.string().nullish(),
  productForm: z.string().nullish(),
  sizeRange: z.string().nullish(),
  temperatureC: z.number().nullish(),
  isDesignBasis: z.boolean().optional(),
  notes: z.string().max(2000).nullish(),
});

const materialSourceSchema = z.object({
  sourceName: z.string().trim().min(1).max(300),
  sourceType: z.enum(['manufacturer_spec', 'standard_derived', 'supplier_quotation', 'engineer_entered', 'demonstration', 'unverified_estimate']),
  organization: z.string().nullish(),
  title: z.string().nullish(),
  referenceUrl: z.string().nullish(),
  documentId: z.string().nullish(),
  standardDesignation: z.string().nullish(),
  tableSection: z.string().nullish(),
  grade: z.string().nullish(),
  conditionLabel: z.string().nullish(),
  productForm: z.string().nullish(),
  publicationDate: z.string().nullish(),
  accessDate: z.string().nullish(),
  applicabilityNotes: z.string().max(2000).nullish(),
  verificationStatus: z.enum(['verified', 'unverified']).optional(),
  notes: z.string().max(2000).nullish(),
});

const materialPriceSchema = z.object({
  amount: z.number().min(0),
  currency: z.string().trim().min(3).max(3),
  priceUnit: z.enum(['per_kg', 'per_m', 'per_piece', 'per_tonne']),
  supplier: z.string().nullish(),
  location: z.string().nullish(),
  sourceId: z.string().nullish(),
  quotationDate: z.string().trim().min(1),
  productForm: z.string().nullish(),
  availabilityStatus: z.enum(['available', 'unavailable', 'unknown']).optional(),
  notes: z.string().max(2000).nullish(),
});

// ── Zod validation helper ────────────────────────────────────────────────────

function validateBody<T>(schema: z.ZodSchema<T>, body: unknown, res: Response): T | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation error', details: parsed.error.format() });
    return null;
  }
  return parsed.data;
}

// ═══════════════════════════════════════════════════════════════════════════════
// EXISTING ROUTES (preserving API contract)
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/preferences', (req: Request, res: Response) => {
  const prefs = resourceService.getUserPreferences(req.authUser!.id);
  res.json(prefs);
});

resourcesRouter.put('/preferences', (req: Request, res: Response) => {
  const parsed = preferencesPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid preference settings', details: parsed.error.format() });
  }
  const updated = resourceService.updateUserPreferences(req.authUser!.id, parsed.data);
  res.json(updated);
});

resourcesRouter.get('/materials', wrapAsync(async (req: Request, res: Response) => {
  if (isPostgresEnabled()) {
    const materials = await listMaterialsPg({
      search: qs(req.query.search),
      category: qs(req.query.category),
      family: qs(req.query.family),
      isoGroup: qs(req.query.isoGroup),
      hasProperty: qs(req.query.hasProperty),
      passEligibleOnly: qs(req.query.passEligible) === 'true',
    });
    res.json({ count: materials.length, materials });
    return;
  }
  const actor = getActor(req);
  const materials = resourceService.getAllMaterials({
    workspaceIds: actor.workspaceIds,
    includeArchived: qs(req.query.includeArchived) === 'true',
    search: qs(req.query.search),
    category: qs(req.query.category),
    family: qs(req.query.family),
    isoGroup: qs(req.query.isoGroup),
    hasProperty: qs(req.query.hasProperty),
    passEligibleOnly: qs(req.query.passEligible) === 'true',
  });
  res.json({ count: materials.length, materials });
}));

resourcesRouter.get('/standards', (_req: Request, res: Response) => {
  const standards = resourceService.getAllStandards();
  res.json({ count: standards.length, standards });
});

// ═══════════════════════════════════════════════════════════════════════════════
// MATERIAL EXTENSIONS
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/materials/incomplete', requireEngineerPlus, wrapAsync(async (_req: Request, res: Response) => {
  const incomplete = isPostgresEnabled()
    ? await listIncompleteMaterialsPg()
    : materialIntelligence.listIncomplete();
  res.json({ count: incomplete.length, materials: incomplete });
}));

resourcesRouter.get('/materials/:id/properties', wrapAsync(async (req: Request, res: Response) => {
  const includeHistory = qs(req.query.history) === 'true';
  const properties = isPostgresEnabled()
    ? await getMaterialPropertiesPg(routeParam(req.params.id), includeHistory)
    : materialIntelligence.getProperties(routeParam(req.params.id), includeHistory);
  res.json({ count: properties.length, properties });
}));

resourcesRouter.post('/materials/:id/properties', requireEngineerPlus, wrapAsync(async (req: Request, res: Response) => {
  const data = validateBody(materialPropertySchema, req.body, res);
  if (!data) return;
  const property = isPostgresEnabled()
    ? await addMaterialPropertyPg(routeParam(req.params.id), data, getActor(req))
    : materialIntelligence.addProperty(routeParam(req.params.id), data, getActor(req));
  res.status(201).json(property);
}));

resourcesRouter.patch('/materials/:id/properties/:propertyId', requireEngineerPlus, wrapAsync(async (req: Request, res: Response) => {
  const data = validateBody(materialPropertySchema.partial(), req.body, res);
  if (!data) return;
  if (isPostgresEnabled()) {
    const existing = (await getMaterialPropertiesPg(routeParam(req.params.id))).find((p) => p.id === routeParam(req.params.propertyId));
    if (!existing) {
      res.status(404).json({ error: 'Property not found' });
      return;
    }
    if (existing.provenanceTier === 'estimated' && (data.provenanceTier === 'verified' || data.provenanceTier === 'manufacturer')) {
      res.status(400).json({ error: 'An estimated property cannot be relabelled as verified. Add a new sourced property revision instead.' });
      return;
    }
    const property = await addMaterialPropertyPg(routeParam(req.params.id), {
      propertyKey: existing.propertyKey,
      value: data.value !== undefined ? data.value : existing.value,
      valueMin: data.valueMin !== undefined ? data.valueMin : existing.valueMin,
      valueMax: data.valueMax !== undefined ? data.valueMax : existing.valueMax,
      unit: data.unit ?? existing.unit,
      basis: data.basis ?? existing.basis,
      provenanceTier: data.provenanceTier ?? existing.provenanceTier,
      sourceId: data.sourceId !== undefined ? data.sourceId : existing.sourceId,
      conditionLabel: data.conditionLabel !== undefined ? data.conditionLabel : existing.conditionLabel,
      productForm: data.productForm !== undefined ? data.productForm : existing.productForm,
      sizeRange: data.sizeRange !== undefined ? data.sizeRange : existing.sizeRange,
      temperatureC: data.temperatureC !== undefined ? data.temperatureC : existing.temperatureC,
      isDesignBasis: data.isDesignBasis !== undefined ? data.isDesignBasis : existing.isDesignBasis,
      notes: data.notes !== undefined ? data.notes : existing.notes,
    }, getActor(req));
    res.json(property);
    return;
  }
  const property = materialIntelligence.updateProperty(
    routeParam(req.params.id), routeParam(req.params.propertyId), data, getActor(req)
  );
  res.json(property);
}));

resourcesRouter.get('/materials/:id/sources', wrapAsync(async (req: Request, res: Response) => {
  const materialId = routeParam(req.params.id);
  if (isPostgresEnabled()) {
    const properties = await getMaterialPropertiesPg(materialId);
    const seen = new Map<string, any>();
    for (const p of properties) if (p.source) seen.set(p.source.id, p.source);
    const material = await getMaterialPg(materialId);
    if (material?.source) seen.set(material.source.id, material.source);
    const sources = [...seen.values()];
    res.json({ count: sources.length, sources });
    return;
  }
  const sources = materialIntelligence.getSources(materialId);
  res.json({ count: sources.length, sources });
}));

resourcesRouter.post('/materials/sources', requireEngineerPlus, wrapAsync(async (req: Request, res: Response) => {
  const data = validateBody(materialSourceSchema, req.body, res);
  if (!data) return;
  const source = isPostgresEnabled()
    ? await createMaterialSourcePg(data, getActor(req))
    : materialIntelligence.createSource(data, getActor(req));
  res.status(201).json(source);
}));

resourcesRouter.get('/materials/:id/prices', wrapAsync(async (req: Request, res: Response) => {
  const prices = isPostgresEnabled()
    ? await getMaterialPricesPg(routeParam(req.params.id))
    : materialIntelligence.getPrices(routeParam(req.params.id));
  res.json({
    count: prices.length,
    prices,
    pricingStatus: prices.length > 0 ? 'quoted' : 'unavailable',
    note: prices.length > 0
      ? 'Supplier quotations with dates; not current market prices unless freshly quoted.'
      : 'No verified supplier pricing on record. Material mass estimates remain available from density and geometry.',
  });
}));

resourcesRouter.post('/materials/:id/prices', requireEngineerPlus, wrapAsync(async (req: Request, res: Response) => {
  const data = validateBody(materialPriceSchema, req.body, res);
  if (!data) return;
  const price = isPostgresEnabled()
    ? await addMaterialPricePg(routeParam(req.params.id), data, getActor(req))
    : materialIntelligence.addPrice(routeParam(req.params.id), data, getActor(req));
  res.status(201).json(price);
}));

const materialCompareSchema = z.object({
  materialIds: z.array(z.string().trim().min(1).max(120)).min(2).max(6),
  propertyKeys: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
});

resourcesRouter.post('/materials/compare', wrapAsync(async (req: Request, res: Response) => {
  const data = validateBody(materialCompareSchema, req.body, res);
  if (!data) return;
  const actor = getActor(req);
  const candidates: any[] = [];
  for (const id of data.materialIds) {
    if (isPostgresEnabled()) {
      const material = await getMaterialPg(id);
      if (!material) {
        res.status(404).json({ error: `Material "${id}" not found` });
        return;
      }
      candidates.push({ material, properties: material.properties || [] });
    } else {
      const material = resourceService.getMaterialById(id, { workspaceIds: actor.workspaceIds, includeArchived: true });
      if (!material) {
        res.status(404).json({ error: `Material "${id}" not found` });
        return;
      }
      candidates.push({ material, properties: material.properties || [] });
    }
  }
  res.json(compareMaterials(candidates, data.propertyKeys));
}));

const materialSelectSchema = z.object({
  powerKw: z.number().positive().optional(),
  speedRpm: z.number().positive().optional(),
  torqueNm: z.number().nonnegative().optional(),
  bendingMomentNm: z.number().nonnegative().optional(),
  transverseForceN: z.number().nonnegative().optional(),
  spanMm: z.number().positive().optional(),
  axialForceN: z.number().optional(),
  diameterMm: z.number().positive().optional(),
  lengthMm: z.number().positive(),
  targetSafetyFactor: z.number().positive(),
  criterion: z.enum(['von_mises', 'tresca']).optional(),
  maxMassKg: z.number().positive().optional(),
  candidateMaterialIds: z.array(z.string().trim().min(1).max(120)).max(40).optional(),
  userConfirmedYields: z.record(z.string(), z.number().positive()).optional(),
});

resourcesRouter.post('/materials/select-for-shaft', wrapAsync(async (req: Request, res: Response) => {
  const data = validateBody(materialSelectSchema, req.body, res);
  if (!data) return;
  const actor = getActor(req);
  let candidates: any[] = [];
  if (isPostgresEnabled()) {
    const all = data.candidateMaterialIds && data.candidateMaterialIds.length > 0
      ? await Promise.all(data.candidateMaterialIds.map((id) => getMaterialPg(id)))
      : await listMaterialsPg();
    for (const material of all) {
      if (!material) continue;
      const properties = material.properties || (await getMaterialPropertiesPg(material.id));
      candidates.push({ material, properties });
    }
  } else {
    const all = data.candidateMaterialIds && data.candidateMaterialIds.length > 0
      ? data.candidateMaterialIds.map((id) => resourceService.getMaterialById(id, { workspaceIds: actor.workspaceIds, includeArchived: true })).filter(Boolean)
      : resourceService.getAllMaterials({ workspaceIds: actor.workspaceIds });
    candidates = all.map((material: any) => ({
      material,
      properties: material.properties || materialIntelligence.getProperties(material.id),
    }));
  }
  const selection = selectShaftMaterials(candidates, {
    powerKw: data.powerKw,
    speedRpm: data.speedRpm,
    torqueNm: data.torqueNm,
    bendingMomentNm: data.bendingMomentNm,
    transverseForceN: data.transverseForceN,
    spanMm: data.spanMm,
    axialForceN: data.axialForceN,
    diameterMm: data.diameterMm,
    lengthMm: data.lengthMm,
    targetSafetyFactor: data.targetSafetyFactor,
    criterion: data.criterion,
    maxMassKg: data.maxMassKg,
    userConfirmedYields: data.userConfirmedYields,
  });
  // Strip full engine results from the list payload; keep the decision data.
  const strip = (e: any) => ({ ...e, result: e.result ? { status: e.result.status, diameters: e.result.diameters, factorOfSafety: e.result.factorOfSafety, stresses: e.result.stresses, warnings: e.result.warnings, limitations: e.result.limitations } : null });
  res.json({
    orderingCriterion: selection.orderingCriterion,
    eligible: selection.eligible.map(strip),
    ineligible: selection.ineligible.map(strip),
    scopeNote: selection.scopeNote,
  });
}));

resourcesRouter.get('/materials/:id', wrapAsync(async (req: Request, res: Response) => {
  if (isPostgresEnabled()) {
    const material = await getMaterialPg(routeParam(req.params.id));
    if (!material) {
      res.status(404).json({ error: 'Material not found' });
      return;
    }
    res.json(material);
    return;
  }
  const actor = getActor(req);
  const material = resourceService.getMaterialById(routeParam(req.params.id), {
    workspaceIds: actor.workspaceIds,
    includeArchived: qs(req.query.includeArchived) === 'true',
  });
  if (!material) {
    res.status(404).json({ error: 'Material not found' });
    return;
  }
  res.json(material);
}));

resourcesRouter.get('/materials/:id/revisions', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const revisions = resourceService.getMaterialRevisions(
    routeParam(req.params.id),
    actor.workspaceIds
  );
  res.json({ count: revisions.length, revisions });
}));

resourcesRouter.post('/materials', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(materialCreateSchema, req.body, res);
  if (!data) return;
  const material = resourceService.createMaterial(data, getActor(req));
  res.status(201).json(material);
}));

resourcesRouter.patch('/materials/:id', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(materialCreateSchema.partial(), req.body, res);
  if (!data) return;
  const material = resourceService.updateMaterial(routeParam(req.params.id), data, getActor(req));
  res.json(material);
}));

resourcesRouter.post('/materials/:id/archive', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const archived = req.body?.archived !== false;
  const material = resourceService.archiveMaterial(routeParam(req.params.id), archived, getActor(req));
  res.json(material);
}));

resourcesRouter.delete('/materials/:id', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const matId = routeParam(req.params.id);
  resourceService.deleteCustomMaterial(matId, getActor(req));
  res.json({ deleted: true, id: matId });
}));

// ═══════════════════════════════════════════════════════════════════════════════
// CNC MACHINES
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/machines', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const machines = manufacturingResourceService.listMachines({
    workspaceIds: actor.workspaceIds,
    category: qs(req.query.category),
    status: qs(req.query.status),
    search: qs(req.query.search),
    minPowerKw: req.query.minPowerKw ? Number(qs(req.query.minPowerKw)) : undefined,
    minSpindleRpm: req.query.minSpindleRpm ? Number(qs(req.query.minSpindleRpm)) : undefined,
    includeArchived: qs(req.query.includeArchived) === 'true',
  });
  res.json({ count: machines.length, machines });
}));

resourcesRouter.get('/machines/:id', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const machine = manufacturingResourceService.getMachineById(routeParam(req.params.id), {
    workspaceIds: actor.workspaceIds,
    includeArchived: qs(req.query.includeArchived) === 'true',
  });
  if (!machine) {
    res.status(404).json({ error: 'CNC machine not found' });
    return;
  }
  res.json(machine);
}));

resourcesRouter.get('/machines/:id/envelope', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const envelope = manufacturingResourceService.getMachineCapabilityEnvelope(routeParam(req.params.id), {
    workspaceIds: actor.workspaceIds,
  });
  res.json(envelope);
}));

resourcesRouter.post('/machines', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(machineCreateSchema, req.body, res);
  if (!data) return;
  const machine = manufacturingResourceService.createMachine(data, getActor(req));
  res.status(201).json(machine);
}));

resourcesRouter.patch('/machines/:id', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(machineCreateSchema.partial(), req.body, res);
  if (!data) return;
  const machine = manufacturingResourceService.updateMachine(routeParam(req.params.id), data, getActor(req));
  res.json(machine);
}));

resourcesRouter.post('/machines/:id/archive', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const archived = req.body?.archived !== false;
  const machine = manufacturingResourceService.archiveMachine(routeParam(req.params.id), archived, getActor(req));
  res.json(machine);
}));

// ═══════════════════════════════════════════════════════════════════════════════
// TOOL HOLDERS
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/tool-holders', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const holders = manufacturingResourceService.listToolHolders({
    workspaceIds: actor.workspaceIds,
    spindleInterface: qs(req.query.spindleInterface),
    search: qs(req.query.search),
    includeArchived: req.query.includeArchived === 'true',
  });
  res.json({ count: holders.length, holders });
}));

resourcesRouter.post('/tool-holders', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(toolHolderCreateSchema, req.body, res);
  if (!data) return;
  const holder = manufacturingResourceService.createToolHolder(data, getActor(req));
  res.status(201).json(holder);
}));

// ═══════════════════════════════════════════════════════════════════════════════
// CUTTING TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/tools', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const tools = manufacturingResourceService.listCuttingTools({
    workspaceIds: actor.workspaceIds,
    toolFamily: qs(req.query.toolFamily),
    toolType: qs(req.query.toolType),
    isoGroup: qs(req.query.isoGroup),
    coating: qs(req.query.coating),
    search: qs(req.query.search),
    includeArchived: req.query.includeArchived === 'true',
  });
  res.json({ count: tools.length, tools });
}));

resourcesRouter.get('/tools/compatible', wrapAsync((req: Request, res: Response) => {
  const materialId = qs(req.query.materialId);
  if (!materialId) {
    res.status(400).json({ error: 'materialId query parameter is required' });
    return;
  }
  const actor = getActor(req);
  const result = manufacturingResourceService.getCompatibleToolsForMaterial(materialId, {
    workspaceIds: actor.workspaceIds,
    toolFamily: qs(req.query.toolFamily),
  });
  res.json(result);
}));

resourcesRouter.get('/tools/:id', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const tool = manufacturingResourceService.getCuttingToolById(routeParam(req.params.id), {
    workspaceIds: actor.workspaceIds,
    includeArchived: qs(req.query.includeArchived) === 'true',
  });
  if (!tool) {
    res.status(404).json({ error: 'Cutting tool not found' });
    return;
  }
  res.json(tool);
}));

resourcesRouter.post('/tools', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(cuttingToolCreateSchema, req.body, res);
  if (!data) return;
  const tool = manufacturingResourceService.createCuttingTool(data, getActor(req));
  res.status(201).json(tool);
}));

resourcesRouter.patch('/tools/:id', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(cuttingToolCreateSchema.partial(), req.body, res);
  if (!data) return;
  const tool = manufacturingResourceService.updateCuttingTool(routeParam(req.params.id), data, getActor(req));
  res.json(tool);
}));

resourcesRouter.post('/tools/:id/archive', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const archived = req.body?.archived !== false;
  const tool = manufacturingResourceService.archiveCuttingTool(routeParam(req.params.id), archived, getActor(req));
  res.json(tool);
}));

// ═══════════════════════════════════════════════════════════════════════════════
// MANUFACTURING OPERATIONS & CUTTING PARAMETERS
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/operations', wrapAsync((req: Request, res: Response) => {
  const family = qs(req.query.family);
  const operations = manufacturingResourceService.listManufacturingOperations(family);
  res.json({ count: operations.length, operations });
}));

resourcesRouter.get('/cutting-parameters', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const params = manufacturingResourceService.listCuttingParameters({
    workspaceIds: actor.workspaceIds,
    materialId: qs(req.query.materialId),
    toolId: qs(req.query.toolId),
    operationId: qs(req.query.operationId),
    operationCode: qs(req.query.operationCode),
    machiningCondition: qs(req.query.machiningCondition),
    isoGroup: qs(req.query.isoGroup),
  });
  res.json({ count: params.length, parameters: params });
}));

resourcesRouter.post('/cutting-parameters', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(cuttingParameterCreateSchema, req.body, res);
  if (!data) return;
  const param = manufacturingResourceService.createCuttingParameter(data, getActor(req));
  res.status(201).json(param);
}));

// ═══════════════════════════════════════════════════════════════════════════════
// PRICING & CURRENCY EXCHANGE
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/pricing/profiles', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const profiles = manufacturingResourceService.listCountryPricingProfiles({
    workspaceIds: actor.workspaceIds,
    countryCode: qs(req.query.countryCode),
  });
  res.json({ count: profiles.length, profiles });
}));

resourcesRouter.get('/pricing/rates', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const rates = manufacturingResourceService.listPricingRates({
    workspaceIds: actor.workspaceIds,
    countryCode: qs(req.query.countryCode),
    profileId: qs(req.query.profileId),
    rateCategory: qs(req.query.rateCategory),
    verificationStatus: qs(req.query.verificationStatus),
    includeInactive: req.query.includeInactive === 'true',
  });
  res.json({ count: rates.length, rates });
}));

resourcesRouter.put('/pricing/rates/:id', requireAdminPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(pricingRateUpsertSchema, { ...req.body, id: routeParam(req.params.id) }, res);
  if (!data) return;
  const rate = manufacturingResourceService.upsertPricingRate(data, getActor(req));
  res.json(rate);
}));

resourcesRouter.post('/pricing/rates', requireAdminPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(pricingRateUpsertSchema, req.body, res);
  if (!data) return;
  const rate = manufacturingResourceService.upsertPricingRate(data, getActor(req));
  res.status(201).json(rate);
}));

resourcesRouter.post('/pricing/import', requireAdminPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(pricingImportSchema, req.body, res);
  if (!data) return;
  const result = manufacturingResourceService.importPricingRates(data, getActor(req));
  res.json(result);
}));

resourcesRouter.get('/pricing/rates/:id/history', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const history = manufacturingResourceService.getPricingRateHistory(routeParam(req.params.id), actor);
  res.json({ count: history.length, history });
}));

resourcesRouter.get('/exchange-rates', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const rates = manufacturingResourceService.listExchangeRates({
    workspaceIds: actor.workspaceIds,
    fromCurrency: qs(req.query.fromCurrency),
    toCurrency: qs(req.query.toCurrency),
  });
  res.json({ count: rates.length, rates });
}));

resourcesRouter.post('/exchange-rates', requireAdminPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(exchangeRateUpsertSchema, req.body, res);
  if (!data) return;
  const rate = manufacturingResourceService.upsertExchangeRate(data, getActor(req));
  res.status(201).json(rate);
}));

resourcesRouter.get('/exchange-rates/convert', wrapAsync((req: Request, res: Response) => {
  const amount = Number(qs(req.query.amount));
  const fromCurrency = (qs(req.query.fromCurrency) || qs(req.query.from));
  const toCurrency = (qs(req.query.toCurrency) || qs(req.query.to));
  if (!Number.isFinite(amount) || !fromCurrency || !toCurrency) {
    res.status(400).json({ error: 'amount, fromCurrency, and toCurrency query parameters are required' });
    return;
  }
  const actor = getActor(req);
  const result = manufacturingResourceService.convertCurrency({
    amount,
    fromCurrency,
    toCurrency,
    asOfDate: qs(req.query.asOfDate),
    workspaceIds: actor.workspaceIds,
  });
  res.json(result);
}));

// ═══════════════════════════════════════════════════════════════════════════════
// RESOURCE SOURCES & REVISION HISTORY
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/sources', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const sources = manufacturingResourceService.listSources({
    workspaceIds: actor.workspaceIds,
    sourceType: qs(req.query.sourceType),
    verificationStatus: qs(req.query.verificationStatus),
  });
  res.json({ count: sources.length, sources });
}));

resourcesRouter.post('/sources', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const data = validateBody(sourceCreateSchema, req.body, res);
  if (!data) return;
  const source = manufacturingResourceService.createSource(data, getActor(req));
  res.status(201).json(source);
}));

resourcesRouter.get('/revisions/:entityType/:entityId', wrapAsync((req: Request, res: Response) => {
  const revisions = manufacturingResourceService.getRevisionHistory(
    routeParam(req.params.entityType),
    routeParam(req.params.entityId)
  );
  res.json({ count: revisions.length, revisions });
}));

// ═══════════════════════════════════════════════════════════════════════════════
// PROMPT 15: PROVENANCE, DATA QUALITY, IMPORTS, DECISIONS, COST & ONBOARDING
// ═══════════════════════════════════════════════════════════════════════════════

resourcesRouter.get('/quality', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  res.json(resourceGovernanceService.auditWorkspaceResourceQuality(actor.workspaceIds));
}));

resourcesRouter.get('/provenance/:entityType/:entityId', wrapAsync((req: Request, res: Response) => {
  const entityType = routeParam(req.params.entityType) as any;
  const entityId = routeParam(req.params.entityId);
  const provenance = resourceGovernanceService.getEntityProvenance(entityType, entityId);
  const completeness = resourceGovernanceService.assessResourceCompleteness(entityType, entityId, getActor(req).workspaceIds);
  res.json({ entityType, entityId, completeness, count: provenance.length, provenance });
}));

resourcesRouter.post('/provenance', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const created = resourceGovernanceService.recordPropertyProvenance(req.body || {}, actor);
  res.status(201).json(created);
}));

resourcesRouter.post('/provenance/:id/review', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const decision = String(req.body?.decision || 'VERIFIED') as 'VERIFIED' | 'UNVERIFIED' | 'EXPIRED';
  const updated = resourceGovernanceService.reviewPropertyProvenance(
    routeParam(req.params.id),
    decision,
    req.body?.notes,
    actor
  );
  res.json(updated);
}));

resourcesRouter.post('/compare', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const entityType = req.body?.entityType as 'material' | 'machine' | 'tool';
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  res.json(resourceGovernanceService.compareResources(entityType, ids, actor.workspaceIds));
}));

resourcesRouter.get('/export/:entityType', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const entityType = routeParam(req.params.entityType) as 'material' | 'machine' | 'tool' | 'pricing_rate';
  const format = (qs(req.query.format) || 'json') as 'json' | 'csv';
  const exported = resourceGovernanceService.exportResources(entityType, format, actor.workspaceIds);
  res.setHeader('Content-Type', exported.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
  res.send(exported.data);
}));

resourcesRouter.post('/import/preview', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const preview = resourceGovernanceService.previewResourceImport(req.body || {}, actor);
  res.status(201).json(preview);
}));

resourcesRouter.post('/import/:batchId/approve', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const result = resourceGovernanceService.approveImportBatch(routeParam(req.params.batchId), req.body || {}, actor);
  res.json(result);
}));

resourcesRouter.post('/tools/holder-compatibility', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const result = resourceGovernanceService.checkToolHolderCompatibility({
    ...(req.body || {}),
    workspaceIds: actor.workspaceIds,
  });
  res.json(result);
}));

resourcesRouter.post('/decision/machines', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  res.json(
    manufacturingDecisionService.evaluateMachineSuitability({
      ...(req.body || {}),
      workspaceIds: actor.workspaceIds,
    })
  );
}));

resourcesRouter.post('/decision/cutting-params', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  res.json(
    manufacturingDecisionService.selectToolAndCalculateCuttingParameters({
      ...(req.body || {}),
      workspaceIds: actor.workspaceIds,
    })
  );
}));

resourcesRouter.post('/decision/routes', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  res.json(
    manufacturingDecisionService.compareManufacturingRoutes({
      ...(req.body || {}),
      workspaceIds: actor.workspaceIds,
    })
  );
}));

resourcesRouter.post('/cost/estimate', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const result = costIntelligenceService.estimateComponentCost({
    ...(req.body || {}),
    workspaceId: actor.workspaceId,
    workspaceIds: actor.workspaceIds,
    actorUserId: actor.userId,
  });
  res.json(result);
}));

resourcesRouter.post('/cost/compare', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const { base, quantities, materialIds, countryCodes } = req.body || {};
  res.json(
    costIntelligenceService.compareCostAlternatives({
      base: {
        ...(base || {}),
        workspaceId: actor.workspaceId,
        workspaceIds: actor.workspaceIds,
        actorUserId: actor.userId,
      },
      quantities,
      materialIds,
      countryCodes,
    })
  );
}));

resourcesRouter.get('/onboarding/:workspaceId', wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  const wsId = routeParam(req.params.workspaceId);
  if (actor.workspaceIds && !actor.workspaceIds.includes(wsId) && wsId !== 'ws-default') {
    res.status(403).json({ error: 'Workspace access denied' });
    return;
  }
  res.json(industrialOnboardingService.getWorkspaceReadinessSummary(wsId));
}));

resourcesRouter.post('/onboarding', requireEngineerPlus, wrapAsync((req: Request, res: Response) => {
  const actor = getActor(req);
  res.status(201).json(industrialOnboardingService.onboardCompanyWorkspace(req.body || {}, actor));
}));
