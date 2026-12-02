import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { industrialPilotService } from '../services/industrialPilotService.js';
import { validationScorecardEngine, ValidationDiscipline, ScorecardStatus } from '../services/validationScorecardEngine.js';
import { productionComparisonEngine } from '../services/productionComparisonEngine.js';
import { pilotReportGenerator } from '../services/pilotReportGenerator.js';
import { pilotDeploymentService, PilotDeploymentError } from '../services/pilotDeploymentService.js';

export const industrialPilotRouter = Router();

industrialPilotRouter.use(requireAuth);

// Global company/workspace & viewer RBAC guard for organization-scoped requests
industrialPilotRouter.use((req: Request, res: Response, next) => {
  const actor = req.authUser!;
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (isWrite && actor.role === 'viewer') {
    return res.status(403).json({ error: 'Viewers have read-only access and cannot modify pilot data' });
  }
  const queryOrgId = req.query.orgId ? String(req.query.orgId) : '';
  if (queryOrgId) {
    if (!assertOrgWorkspaceAccess(req, res, queryOrgId, false)) return;
  }
  const bodyOrgId = req.body?.organizationId ? String(req.body.organizationId) : '';
  if (bodyOrgId) {
    if (!assertOrgWorkspaceAccess(req, res, bodyOrgId, true)) return;
  }
  next();
});

function assertOrgWorkspaceAccess(req: Request, res: Response, orgId: string, requireWrite = false): boolean {
  const actor = req.authUser!;
  if (requireWrite && actor.role === 'viewer') {
    res.status(403).json({ error: 'Viewers have read-only access and cannot modify pilot or benchmark data' });
    return false;
  }
  const org = industrialPilotService.getOrganizationById(orgId);
  if (!org) {
    res.status(404).json({ error: 'Organization not found' });
    return false;
  }
  if (!actor.workspaceIds.includes(org.workspaceId)) {
    res.status(403).json({ error: 'Forbidden: organization belongs to another company workspace' });
    return false;
  }
  return true;
}

function assertDatasetWorkspaceAccess(req: Request, res: Response, datasetId: string, requireWrite = false): boolean {
  const dataset = industrialPilotService.getValidationDatasetById(datasetId);
  if (!dataset) {
    res.status(404).json({ error: 'Validation dataset not found' });
    return false;
  }
  return assertOrgWorkspaceAccess(req, res, dataset.organizationId, requireWrite);
}

// ----------------------------------------------------
// 1. Organizations & Sites
// ----------------------------------------------------

industrialPilotRouter.post('/organizations', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    if (actor.role === 'viewer') {
      return res.status(403).json({ error: 'Viewers cannot create pilot organizations' });
    }
    const { name, companyCode, siteLocation, headquarters, contactEmail, confidentialityLevel, workspaceId } = req.body;
    if (!name || !companyCode || !siteLocation || !contactEmail) {
      return res.status(400).json({ error: 'Missing required organization fields: name, companyCode, siteLocation, contactEmail' });
    }

    const targetWs = workspaceId || actor.workspaceIds[0] || 'ws-default';
    if (!actor.workspaceIds.includes(targetWs)) {
      return res.status(403).json({ error: 'Forbidden: cannot create organization in another company workspace' });
    }

    const org = industrialPilotService.createOrganization({
      workspaceId: targetWs,
      name,
      companyCode,
      siteLocation,
      headquarters,
      contactEmail,
      confidentialityLevel: confidentialityLevel || 'confidential',
      createdBy: actor.id,
    });

    res.status(201).json({ success: true, organization: org });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/organizations', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const orgs = industrialPilotService.listOrganizations(actor.workspaceIds);
    res.json({ success: true, organizations: orgs });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/organizations/:id', (req: Request, res: Response) => {
  try {
    const orgId = String(req.params.id);
    if (!assertOrgWorkspaceAccess(req, res, orgId, false)) return;
    const org = industrialPilotService.getOrganizationById(orgId);
    res.json({ success: true, organization: org });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.post('/sites', (req: Request, res: Response) => {
  try {
    const { organizationId, name, facilityCode, address, facilityLead } = req.body;
    if (!organizationId || !name || !facilityCode || !address || !facilityLead) {
      return res.status(400).json({ error: 'Missing required site fields: organizationId, name, facilityCode, address, facilityLead' });
    }

    const site = industrialPilotService.createSite({
      organizationId,
      name,
      facilityCode,
      address,
      facilityLead,
    });

    res.status(201).json({ success: true, site });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/sites', (req: Request, res: Response) => {
  try {
    const orgId = String(req.query.orgId || '');
    if (!orgId) {
      return res.status(400).json({ error: 'Query param orgId is required' });
    }
    const sites = industrialPilotService.listSitesByOrg(orgId);
    res.json({ success: true, sites });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 2. Participating Engineers
// ----------------------------------------------------

industrialPilotRouter.post('/engineers', (req: Request, res: Response) => {
  try {
    const { organizationId, siteId, userId, name, email, role, credentials } = req.body;
    if (!organizationId || !name || !email || !role) {
      return res.status(400).json({ error: 'Missing required engineer fields: organizationId, name, email, role' });
    }

    const engineer = industrialPilotService.registerEngineer({
      organizationId,
      siteId,
      userId,
      name,
      email,
      role,
      credentials,
    });

    res.status(201).json({ success: true, engineer });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/engineers', (req: Request, res: Response) => {
  try {
    const orgId = String(req.query.orgId || '');
    if (!orgId) {
      return res.status(400).json({ error: 'Query param orgId is required' });
    }
    const engineers = industrialPilotService.listEngineersByOrg(orgId);
    res.json({ success: true, engineers });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 3. Factory & Machine Profiles
// ----------------------------------------------------

industrialPilotRouter.post('/machines', (req: Request, res: Response) => {
  try {
    const {
      organizationId,
      siteId,
      machineResourceId,
      manufacturer,
      model,
      serialNumber,
      cncController,
      axisCount,
      travelXMm,
      travelYMm,
      travelZMm,
      maxSpindleRpm,
      ratedPowerKw,
      ratedTorqueNm,
      toolMagazineCapacity,
      kinematicsType,
      machineLocation,
      specificationSource,
      sourceDocument,
      verificationStatus,
      measuredTravels,
      measuredPowerCurve,
      calibrationDate,
      calibratedBy,
      notes,
    } = req.body;

    if (!organizationId || !manufacturer || !model || !cncController || travelXMm === undefined || travelYMm === undefined || travelZMm === undefined || !maxSpindleRpm || !ratedPowerKw || !ratedTorqueNm || !specificationSource) {
      return res.status(400).json({
        error: 'Missing required machine fields: organizationId, manufacturer, model, cncController, travels (X, Y, Z), maxSpindleRpm, ratedPowerKw, ratedTorqueNm, specificationSource',
      });
    }

    const machine = industrialPilotService.registerPilotMachine({
      organizationId,
      siteId,
      machineResourceId,
      manufacturer,
      model,
      serialNumber,
      cncController,
      axisCount: axisCount !== undefined ? Number(axisCount) : 3,
      travelXMm: Number(travelXMm),
      travelYMm: Number(travelYMm),
      travelZMm: Number(travelZMm),
      maxSpindleRpm: Number(maxSpindleRpm),
      ratedPowerKw: Number(ratedPowerKw),
      ratedTorqueNm: Number(ratedTorqueNm),
      toolMagazineCapacity: toolMagazineCapacity !== undefined ? Number(toolMagazineCapacity) : 24,
      kinematicsType,
      machineLocation,
      specificationSource,
      sourceDocument,
      verificationStatus,
      measuredTravels,
      measuredPowerCurve,
      calibrationDate,
      calibratedBy,
      notes,
    });

    res.status(201).json({ success: true, machine });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/machines', (req: Request, res: Response) => {
  try {
    const orgId = String(req.query.orgId || '');
    if (!orgId) {
      return res.status(400).json({ error: 'Query param orgId is required' });
    }
    const machines = industrialPilotService.listPilotMachines(orgId);
    res.json({ success: true, machines });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/machines/:id', (req: Request, res: Response) => {
  try {
    const machineId = String(req.params.id);
    const machine = industrialPilotService.getPilotMachineById(machineId);
    if (!machine) {
      return res.status(404).json({ error: 'Pilot machine not found' });
    }
    if (!assertOrgWorkspaceAccess(req, res, machine.organizationId, false)) return;
    res.json({ success: true, machine });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 4. Tooling Profiles
// ----------------------------------------------------

industrialPilotRouter.post('/tooling', (req: Request, res: Response) => {
  try {
    const {
      organizationId,
      toolResourceId,
      manufacturer,
      model,
      toolType,
      nominalDiameterMm,
      fluteCount,
      cuttingLengthMm,
      overallLengthMm,
      toolMaterial,
      coating,
      holderModel,
      holderGaugeLengthMm,
      clampingType,
      physicalMeasuredRunoutUm,
      physicalMeasuredDiameterMm,
      physicalMeasuredGaugeLengthMm,
      measurementInstrument,
      measurementDate,
      inspectorId,
      verificationStatus,
    } = req.body;

    if (!organizationId || !manufacturer || !model || !toolType || !nominalDiameterMm || !fluteCount || !cuttingLengthMm || !overallLengthMm || !toolMaterial || !holderModel || !holderGaugeLengthMm || !clampingType) {
      return res.status(400).json({
        error: 'Missing required tooling fields: organizationId, manufacturer, model, toolType, nominalDiameterMm, fluteCount, cuttingLengthMm, overallLengthMm, toolMaterial, holderModel, holderGaugeLengthMm, clampingType',
      });
    }

    const tool = industrialPilotService.registerPilotTooling({
      organizationId,
      toolResourceId,
      manufacturer,
      model,
      toolType,
      nominalDiameterMm: Number(nominalDiameterMm),
      fluteCount: Number(fluteCount),
      cuttingLengthMm: Number(cuttingLengthMm),
      overallLengthMm: Number(overallLengthMm),
      toolMaterial,
      coating,
      holderModel,
      holderGaugeLengthMm: Number(holderGaugeLengthMm),
      clampingType,
      physicalMeasuredRunoutUm: physicalMeasuredRunoutUm !== undefined ? Number(physicalMeasuredRunoutUm) : undefined,
      physicalMeasuredDiameterMm: physicalMeasuredDiameterMm !== undefined ? Number(physicalMeasuredDiameterMm) : undefined,
      physicalMeasuredGaugeLengthMm: physicalMeasuredGaugeLengthMm !== undefined ? Number(physicalMeasuredGaugeLengthMm) : undefined,
      measurementInstrument,
      measurementDate,
      inspectorId,
      verificationStatus,
    });

    res.status(201).json({ success: true, tooling: tool });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/tooling', (req: Request, res: Response) => {
  try {
    const orgId = String(req.query.orgId || '');
    if (!orgId) {
      return res.status(400).json({ error: 'Query param orgId is required' });
    }
    const tools = industrialPilotService.listPilotTooling(orgId);
    res.json({ success: true, tooling: tools });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 5. Workholding Profiles
// ----------------------------------------------------

industrialPilotRouter.post('/workholding', (req: Request, res: Response) => {
  try {
    const {
      organizationId,
      manufacturer,
      model,
      fixtureType,
      jawWidthMm,
      jawOpeningMm,
      jawHeightMm,
      clampingForceKn,
      datumXOffsetMm,
      datumYOffsetMm,
      datumZOffsetMm,
      verifiedDimensions,
      inspectionCertificate,
      verificationStatus,
    } = req.body;

    if (!organizationId || !manufacturer || !model || !jawWidthMm || !jawOpeningMm || !jawHeightMm || !clampingForceKn) {
      return res.status(400).json({
        error: 'Missing required workholding fields: organizationId, manufacturer, model, jawWidthMm, jawOpeningMm, jawHeightMm, clampingForceKn',
      });
    }

    const wh = industrialPilotService.registerPilotWorkholding({
      organizationId,
      manufacturer,
      model,
      fixtureType,
      jawWidthMm: Number(jawWidthMm),
      jawOpeningMm: Number(jawOpeningMm),
      jawHeightMm: Number(jawHeightMm),
      clampingForceKn: Number(clampingForceKn),
      datumXOffsetMm: datumXOffsetMm !== undefined ? Number(datumXOffsetMm) : undefined,
      datumYOffsetMm: datumYOffsetMm !== undefined ? Number(datumYOffsetMm) : undefined,
      datumZOffsetMm: datumZOffsetMm !== undefined ? Number(datumZOffsetMm) : undefined,
      verifiedDimensions,
      inspectionCertificate,
      verificationStatus,
    });

    res.status(201).json({ success: true, workholding: wh });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/workholding', (req: Request, res: Response) => {
  try {
    const orgId = String(req.query.orgId || '');
    if (!orgId) {
      return res.status(400).json({ error: 'Query param orgId is required' });
    }
    const whList = industrialPilotService.listPilotWorkholding(orgId);
    res.json({ success: true, workholding: whList });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 6. Material Quotations
// ----------------------------------------------------

industrialPilotRouter.post('/quotations', (req: Request, res: Response) => {
  try {
    const {
      organizationId,
      materialId,
      materialStandard,
      materialGrade,
      materialCondition,
      millCertificateType,
      heatLotNumber,
      supplierName,
      supplierCountry,
      currency,
      unitPrice,
      unitMeasure,
      minOrderQty,
      quotationReference,
      quotationDate,
      validityEndDate,
      sourceDocumentPath,
      verificationStatus,
    } = req.body;

    if (!organizationId || !materialStandard || !materialGrade || !supplierName || !supplierCountry || unitPrice === undefined || !quotationReference || !quotationDate || !validityEndDate) {
      return res.status(400).json({
        error: 'Missing required quotation fields: organizationId, materialStandard, materialGrade, supplierName, supplierCountry, unitPrice, quotationReference, quotationDate, validityEndDate',
      });
    }

    const quotation = industrialPilotService.createMaterialQuotation({
      organizationId,
      materialId,
      materialStandard,
      materialGrade,
      materialCondition,
      millCertificateType,
      heatLotNumber,
      supplierName,
      supplierCountry,
      currency,
      unitPrice: Number(unitPrice),
      unitMeasure,
      minOrderQty: minOrderQty !== undefined ? Number(minOrderQty) : undefined,
      quotationReference,
      quotationDate,
      validityEndDate,
      sourceDocumentPath,
      verificationStatus,
    });

    res.status(201).json({ success: true, quotation });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/quotations', (req: Request, res: Response) => {
  try {
    const orgId = String(req.query.orgId || '');
    if (!orgId) {
      return res.status(400).json({ error: 'Query param orgId is required' });
    }
    const quotations = industrialPilotService.listMaterialQuotations(orgId);
    res.json({ success: true, quotations });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 7. Validation Datasets
// ----------------------------------------------------

// Enforce company/workspace isolation on all /datasets/:id routes
industrialPilotRouter.use('/datasets/:id', (req: Request, res: Response, next) => {
  const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (!assertDatasetWorkspaceAccess(req, res, String(req.params.id), isWrite)) return;
  next();
});

industrialPilotRouter.post('/datasets', (req: Request, res: Response) => {
  try {
    const actor = (req as any).authUser || (req as any).user;
    const {
      organizationId,
      projectId,
      datasetCode,
      partName,
      partNumber,
      revision,
      cadFileId,
      camFileId,
      pilotMachineId,
      pilotToolingIds,
      pilotWorkholdingId,
      pilotQuotationId,
      stockDimensions,
    } = req.body;

    if (!organizationId || !projectId || !datasetCode || !partName || !partNumber) {
      return res.status(400).json({
        error: 'Missing required dataset fields: organizationId, projectId, datasetCode, partName, partNumber',
      });
    }

    const dataset = industrialPilotService.createValidationDataset({
      organizationId,
      projectId,
      datasetCode,
      partName,
      partNumber,
      revision,
      cadFileId,
      camFileId,
      pilotMachineId,
      pilotToolingIds,
      pilotWorkholdingId,
      pilotQuotationId,
      stockDimensions,
      createdBy: actor?.id || 'system',
    });

    res.status(201).json({ success: true, dataset });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/datasets', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const orgId = req.query.orgId ? String(req.query.orgId) : undefined;
    const allowedOrgs = new Set(industrialPilotService.listOrganizations(actor.workspaceIds).map((o) => o.id));
    const datasets = industrialPilotService.listValidationDatasets(orgId).filter((d) => allowedOrgs.has(d.organizationId));
    res.json({ success: true, datasets });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/datasets/:id', (req: Request, res: Response) => {
  try {
    const datasetId = String(req.params.id);
    if (!assertDatasetWorkspaceAccess(req, res, datasetId, false)) return;
    const dataset = industrialPilotService.getValidationDatasetById(datasetId);
    res.json({ success: true, dataset });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 8. Validation Scorecard & Evaluation
// ----------------------------------------------------

industrialPilotRouter.post('/datasets/:id/evaluate', (req: Request, res: Response) => {
  try {
    const actor = (req as any).authUser || (req as any).user;
    const datasetId = String(req.params.id);
    const dataset = industrialPilotService.getValidationDatasetById(datasetId);
    if (!dataset) {
      return res.status(404).json({ error: 'Validation dataset not found' });
    }

    const {
      discipline,
      parameterKey,
      parameterName,
      unit,
      predictedValue,
      predictedText,
      referenceValue,
      referenceText,
      referenceSource,
      referenceDocument,
      measurementProcedure,
      measurementUncertainty,
      toleranceLimitMin,
      toleranceLimitMax,
      acceptanceTolerancePct,
      engineerAssessment,
      observedOrCmmValue,
      notes,
    } = req.body;

    if (!discipline || !parameterName) {
      return res.status(400).json({
        error: 'Missing required evaluation fields: discipline, parameterName',
      });
    }

    const refVal = referenceValue !== undefined && referenceValue !== null
      ? Number(referenceValue)
      : (observedOrCmmValue !== undefined && observedOrCmmValue !== null && !isNaN(Number(observedOrCmmValue)) ? Number(observedOrCmmValue) : null);

    const refTxt = referenceText || (typeof observedOrCmmValue === 'string' ? observedOrCmmValue : null);

    const evaluated = validationScorecardEngine.evaluateRecord({
      datasetId,
      discipline: discipline as ValidationDiscipline,
      parameterKey: parameterKey || parameterName.toLowerCase().replace(/\s+/g, '_'),
      parameterName,
      unit: unit || 'mm',
      predictedValue: predictedValue !== undefined && predictedValue !== null ? Number(predictedValue) : null,
      predictedText: predictedText || null,
      referenceValue: refVal,
      referenceText: refTxt,
      referenceSource: referenceSource || 'physical_cmm_measurement',
      referenceDocument,
      measurementProcedure,
      measurementUncertainty: measurementUncertainty !== undefined ? Number(measurementUncertainty) : null,
      toleranceLimitMin: toleranceLimitMin !== undefined ? Number(toleranceLimitMin) : null,
      toleranceLimitMax: toleranceLimitMax !== undefined ? Number(toleranceLimitMax) : null,
      acceptanceTolerancePct: acceptanceTolerancePct !== undefined ? Number(acceptanceTolerancePct) : null,
      engineerAssessment: engineerAssessment || notes || null,
      evaluatedBy: actor?.id || 'system',
    });

    res.status(201).json({ success: true, evaluation: evaluated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/datasets/:id/scorecard', (req: Request, res: Response) => {
  try {
    const datasetId = String(req.params.id);
    const records = validationScorecardEngine.listRecordsByDataset(datasetId);
    const summaries = validationScorecardEngine.getDisciplineSummaries(datasetId);
    res.json({ success: true, records, summaries });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 9. Production Observations & Comparisons
// ----------------------------------------------------

industrialPilotRouter.post('/datasets/:id/observations', (req: Request, res: Response) => {
  try {
    const actor = (req as any).authUser || (req as any).user;
    const datasetId = String(req.params.id);
    const {
      pilotMachineId,
      observationDate,
      batchQuantity,
      actualSetupTimeMin,
      actualMachiningTimeMin,
      actualCycleTimeMin,
      actualToolChangeTimeMin,
      actualMaterialConsumedKg,
      actualSetupsCount,
      actualScrapQuantity,
      actualToolingWearNotes,
      cmmInspectionResults,
      machineUtilizationPct,
      observationSource,
    } = req.body;

    if (!observationDate || !batchQuantity || actualSetupTimeMin === undefined || actualMachiningTimeMin === undefined || actualCycleTimeMin === undefined) {
      return res.status(400).json({
        error: 'Missing required observation fields: observationDate, batchQuantity, actualSetupTimeMin, actualMachiningTimeMin, actualCycleTimeMin',
      });
    }

    const obs = industrialPilotService.recordProductionObservation({
      datasetId,
      pilotMachineId,
      observationDate,
      batchQuantity: Number(batchQuantity),
      actualSetupTimeMin: Number(actualSetupTimeMin),
      actualMachiningTimeMin: Number(actualMachiningTimeMin),
      actualCycleTimeMin: Number(actualCycleTimeMin),
      actualToolChangeTimeMin: actualToolChangeTimeMin !== undefined ? Number(actualToolChangeTimeMin) : undefined,
      actualMaterialConsumedKg: actualMaterialConsumedKg !== undefined ? Number(actualMaterialConsumedKg) : undefined,
      actualSetupsCount: actualSetupsCount !== undefined ? Number(actualSetupsCount) : 1,
      actualScrapQuantity: actualScrapQuantity !== undefined ? Number(actualScrapQuantity) : 0,
      actualToolingWearNotes,
      cmmInspectionResults,
      machineUtilizationPct: machineUtilizationPct !== undefined ? Number(machineUtilizationPct) : undefined,
      recordedBy: actor?.id || 'system',
      observationSource: observationSource || 'physical_shop_floor',
    });

    res.status(201).json({ success: true, observation: obs });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/datasets/:id/observations', (req: Request, res: Response) => {
  try {
    const datasetId = String(req.params.id);
    const observations = industrialPilotService.listObservationsByDataset(datasetId);
    res.json({ success: true, observations });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.post('/datasets/:id/compare', (req: Request, res: Response) => {
  try {
    const datasetId = String(req.params.id);
    const est = req.body?.predictedEstimates || req.body || {};
    const setupTimeMin = Number(est.setupTimeMin ?? 45.0);
    const machiningTimeMin = Number(est.machiningTimeMin ?? 18.5);
    const cycleTimeMin = Number(est.cycleTimeMin ?? 23.0);
    const toolChangeTimeMin = est.toolChangeTimeMin !== undefined ? Number(est.toolChangeTimeMin) : undefined;
    const materialConsumedKg = (est.materialConsumedKg !== undefined || est.materialWeightKg !== undefined)
      ? Number(est.materialConsumedKg ?? est.materialWeightKg)
      : undefined;
    const setupsCount = est.setupsCount !== undefined ? Number(est.setupsCount) : 1;

    const comparison = productionComparisonEngine.compareObservations(datasetId, {
      setupTimeMin: isNaN(setupTimeMin) ? 45.0 : setupTimeMin,
      machiningTimeMin: isNaN(machiningTimeMin) ? 18.5 : machiningTimeMin,
      cycleTimeMin: isNaN(cycleTimeMin) ? 23.0 : cycleTimeMin,
      toolChangeTimeMin: toolChangeTimeMin !== undefined && !isNaN(toolChangeTimeMin) ? toolChangeTimeMin : undefined,
      materialConsumedKg: materialConsumedKg !== undefined && !isNaN(materialConsumedKg) ? materialConsumedKg : undefined,
      setupsCount: isNaN(setupsCount) ? 1 : setupsCount,
    });
    res.json({ success: true, comparison });
  } catch (err: any) {
    console.error('Error in compare endpoint:', err);
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 10. Engineer Reviews & Immutability
// ----------------------------------------------------

industrialPilotRouter.post('/datasets/:id/reviews', (req: Request, res: Response) => {
  try {
    const actor = (req as any).authUser || (req as any).user;
    const datasetId = String(req.params.id);
    const {
      reviewerId,
      reviewerName,
      reviewRole,
      decision,
      comments,
      technicalFindings,
      evidenceReferences,
      analysisVersion,
    } = req.body;

    if (!reviewerName || !reviewRole || !decision || !comments) {
      return res.status(400).json({
        error: 'Missing required review fields: reviewerName, reviewRole, decision, comments',
      });
    }

    const review = industrialPilotService.submitEngineerReview({
      datasetId,
      reviewerId: reviewerId || actor?.id || 'system',
      reviewerName,
      reviewRole,
      decision,
      comments,
      technicalFindings,
      evidenceReferences,
      analysisVersion: analysisVersion !== undefined ? Number(analysisVersion) : 1,
    });

    res.status(201).json({ success: true, review });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/datasets/:id/reviews', (req: Request, res: Response) => {
  try {
    const datasetId = String(req.params.id);
    const reviews = industrialPilotService.listReviewsByDataset(datasetId);
    res.json({ success: true, reviews });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 11. Safety Release Gates
// ----------------------------------------------------

industrialPilotRouter.post('/datasets/:id/safety-releases', (req: Request, res: Response) => {
  try {
    const actor = (req as any).authUser || (req as any).user;
    const datasetId = String(req.params.id);
    const {
      releaseStage,
      status,
      safetyWarnings,
      riskMitigations,
      decisionNotes,
    } = req.body;

    if (!releaseStage || !status) {
      return res.status(400).json({ error: 'Missing required safety gate fields: releaseStage, status' });
    }

    const release = industrialPilotService.submitSafetyRelease({
      datasetId,
      releaseStage,
      status,
      safetyWarnings: safetyWarnings || [],
      riskMitigations: riskMitigations || [],
      reviewerId: actor?.id || 'system',
      decisionNotes,
    });

    res.status(201).json({ success: true, safetyRelease: release });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/datasets/:id/safety-releases', (req: Request, res: Response) => {
  try {
    const datasetId = String(req.params.id);
    const releases = industrialPilotService.listSafetyReleases(datasetId);
    res.json({ success: true, safetyReleases: releases });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 12. Pilot Reports (22-Section with SHA-256)
// ----------------------------------------------------

industrialPilotRouter.post('/datasets/:id/generate-report', (req: Request, res: Response) => {
  try {
    const actor = (req as any).authUser || (req as any).user;
    const datasetId = String(req.params.id);
    const report = pilotReportGenerator.generateReport(datasetId, actor?.id || 'system');
    res.status(201).json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

industrialPilotRouter.get('/datasets/:id/report', (req: Request, res: Response) => {
  try {
    const datasetId = String(req.params.id);
    const report = pilotReportGenerator.getReportByDatasetId(datasetId);
    if (!report) {
      return res.status(404).json({ error: 'No report found for this dataset' });
    }
    res.json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ----------------------------------------------------
// 13. Prompt 20: Partner Onboarding, Data Intake, Guided Evaluation & Readiness
// ----------------------------------------------------

function handlePilotError(res: Response, err: unknown): void {
  if (err instanceof PilotDeploymentError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  res.status(500).json({ error: msg });
}

industrialPilotRouter.post('/onboarding', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const { companyName } = req.body || {};
    if (!companyName) {
      return res.status(400).json({ error: 'companyName is required' });
    }
    const workflow = pilotDeploymentService.createOnboardingWorkflow({
      ...req.body,
      workspaceId: actor.workspaceIds?.[0] || 'ws-default',
      createdBy: actor.id,
      actorRole: actor.role,
    });
    res.status(201).json({ success: true, onboarding: workflow });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.get('/onboarding', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const workflows = pilotDeploymentService.listOnboardingWorkflows(actor.workspaceIds?.[0] || 'ws-default');
    res.json({ success: true, onboardings: workflows });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.post('/onboarding/:id/authorize', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const workflow = pilotDeploymentService.authorizePartnerOnboarding({
      id: String(req.params.id),
      workspaceId: actor.workspaceIds?.[0] || 'ws-default',
      authorized: Boolean(req.body?.authorized),
      dataSharingTerms: req.body?.dataSharingTerms,
      actorUserId: actor.id,
      actorRole: actor.role,
    });
    res.json({ success: true, onboarding: workflow });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.post('/onboarding/:id/transition', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const { targetStatus, notes, capabilityChecklistPatch } = req.body || {};
    if (!targetStatus) {
      return res.status(400).json({ error: 'targetStatus is required' });
    }
    const workflow = pilotDeploymentService.transitionOnboardingStatus({
      id: String(req.params.id),
      workspaceId: actor.workspaceIds?.[0] || 'ws-default',
      targetStatus,
      notes,
      capabilityChecklistPatch,
      actorUserId: actor.id,
      actorRole: actor.role,
    });
    res.json({ success: true, onboarding: workflow });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.post('/intake', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const { organizationId, originalFilename, evidenceCategory } = req.body || {};
    if (!organizationId || !originalFilename || !evidenceCategory) {
      return res.status(400).json({ error: 'organizationId, originalFilename, and evidenceCategory are required' });
    }
    const submission = pilotDeploymentService.submitPartnerIntakeFile({
      ...req.body,
      workspaceId: actor.workspaceIds?.[0] || 'ws-default',
      submittedBy: actor.id,
      actorRole: actor.role,
    });
    res.status(201).json({ success: true, submission });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.get('/intake', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const submissions = pilotDeploymentService.listIntakeSubmissions(actor.workspaceIds?.[0] || 'ws-default', {
      organizationId: req.query.orgId ? String(req.query.orgId) : undefined,
      componentId: req.query.componentId ? String(req.query.componentId) : undefined,
      sourceOrigin: req.query.sourceOrigin ? (String(req.query.sourceOrigin) as any) : undefined,
    });
    res.json({ success: true, submissions });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.post('/intake/:id/review', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const { reviewStatus, reviewerNotes } = req.body || {};
    if (!reviewStatus) {
      return res.status(400).json({ error: 'reviewStatus is required' });
    }
    const submission = pilotDeploymentService.reviewIntakeSubmission({
      id: String(req.params.id),
      workspaceId: actor.workspaceIds?.[0] || 'ws-default',
      reviewStatus,
      reviewerNotes,
      reviewerUserId: actor.id,
      actorRole: actor.role,
    });
    res.json({ success: true, submission });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.post('/evaluations', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const { organizationId, componentName } = req.body || {};
    if (!organizationId || !componentName) {
      return res.status(400).json({ error: 'organizationId and componentName are required' });
    }
    const evaluation = pilotDeploymentService.createComponentEvaluation({
      ...req.body,
      workspaceId: actor.workspaceIds?.[0] || 'ws-default',
      createdBy: actor.id,
      actorRole: actor.role,
    });
    res.status(201).json({ success: true, evaluation });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.get('/evaluations', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const evaluations = pilotDeploymentService.listComponentEvaluations(actor.workspaceIds?.[0] || 'ws-default', {
      organizationId: req.query.orgId ? String(req.query.orgId) : undefined,
      sourceOrigin: req.query.sourceOrigin ? (String(req.query.sourceOrigin) as any) : undefined,
    });
    res.json({ success: true, evaluations });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.get('/evaluations/:id', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const evaluation = pilotDeploymentService.getComponentEvaluation(String(req.params.id), actor.workspaceIds?.[0] || 'ws-default');
    if (!evaluation) {
      return res.status(404).json({ error: 'Component evaluation not found' });
    }
    res.json({ success: true, evaluation });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.post('/evaluations/:id/stages/:stageKey', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const { status, notes, evidenceIds } = req.body || {};
    if (!status) {
      return res.status(400).json({ error: 'status is required' });
    }
    const evaluation = pilotDeploymentService.updateEvaluationStage({
      evaluationId: String(req.params.id),
      workspaceId: actor.workspaceIds?.[0] || 'ws-default',
      stageKey: String(req.params.stageKey),
      status,
      notes,
      evidenceIds,
      actorUserId: actor.id,
      actorRole: actor.role,
    });
    res.json({ success: true, evaluation });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.post('/evaluations/:id/approve', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const evaluation = pilotDeploymentService.approveComponentEvaluation({
      evaluationId: String(req.params.id),
      workspaceId: actor.workspaceIds?.[0] || 'ws-default',
      approvedBy: actor.id,
      actorRole: actor.role,
      approvalNotes: req.body?.approvalNotes,
      allowWithLimitations: Boolean(req.body?.allowWithLimitations),
    });
    res.json({ success: true, evaluation });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.post('/evaluations/:id/report', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const result = pilotDeploymentService.generateComponentEvaluationReport(String(req.params.id), actor.workspaceIds?.[0] || 'ws-default');
    res.json({ success: true, ...result });
  } catch (err) {
    handlePilotError(res, err);
  }
});

industrialPilotRouter.get('/evidence-readiness', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const summary = pilotDeploymentService.getEvidenceReadinessSummary(
      actor.workspaceIds?.[0] || 'ws-default',
      req.query.orgId ? String(req.query.orgId) : undefined
    );
    res.json({ success: true, summary });
  } catch (err) {
    handlePilotError(res, err);
  }
});
