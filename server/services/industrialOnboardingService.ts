import { randomUUID } from 'node:crypto';
import { getDb } from '../db/client.js';
import { recordAuditEvent } from './auditService.js';
import {
  ResourceForbiddenError,
  ResourceValidationError,
  type ResourceActor,
} from './manufacturingResourceService.js';

export interface IndustrialWorkspaceOnboardingInput {
  workspaceId: string;
  companyName: string;
  factoryLocation: string;
  countryCode: string;
  currencyCode: string;
  calibrationStandard?: string | null;
  inspectionEquipment?: string[];
  supportedProcesses?: string[];
  isProductionWorkspace?: boolean;
  notes?: string | null;
}

export class IndustrialOnboardingService {
  public onboardCompanyWorkspace(
    input: IndustrialWorkspaceOnboardingInput,
    actor: ResourceActor
  ): Record<string, any> {
    const role = String(actor.role || 'engineer').toLowerCase();
    if (!['owner', 'administrator', 'engineer'].includes(role)) {
      throw new ResourceForbiddenError('Viewer role cannot onboard company workspace data.');
    }
    if (!input.workspaceId?.trim() || !input.companyName?.trim() || !input.factoryLocation?.trim()) {
      throw new ResourceValidationError('workspaceId, companyName, and factoryLocation are required.');
    }

    const db = getDb();
    const now = new Date().toISOString();
    const existing = db
      .prepare('SELECT id FROM industrial_workspace_profiles WHERE workspace_id = ?;')
      .get(input.workspaceId.trim()) as { id: string } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE industrial_workspace_profiles
         SET company_name = ?, factory_location = ?, country_code = ?, currency_code = ?,
             calibration_standard = ?, inspection_equipment_json = ?, supported_processes_json = ?,
             is_production_workspace = ?, notes = ?, updated_at = ?
         WHERE id = ?;`
      ).run(
        input.companyName.trim(),
        input.factoryLocation.trim(),
        (input.countryCode || 'US').toUpperCase(),
        (input.currencyCode || 'USD').toUpperCase(),
        input.calibrationStandard ?? null,
        JSON.stringify(input.inspectionEquipment || []),
        JSON.stringify(input.supportedProcesses || []),
        input.isProductionWorkspace ? 1 : 0,
        input.notes ?? null,
        now,
        existing.id
      );
    } else {
      const id = `iwp-${randomUUID().slice(0, 12)}`;
      db.prepare(
        `INSERT INTO industrial_workspace_profiles (
          id, workspace_id, company_name, factory_location, country_code, currency_code,
          calibration_standard, inspection_equipment_json, supported_processes_json,
          is_production_workspace, onboarded_by, status, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?);`
      ).run(
        id,
        input.workspaceId.trim(),
        input.companyName.trim(),
        input.factoryLocation.trim(),
        (input.countryCode || 'US').toUpperCase(),
        (input.currencyCode || 'USD').toUpperCase(),
        input.calibrationStandard ?? null,
        JSON.stringify(input.inspectionEquipment || []),
        JSON.stringify(input.supportedProcesses || []),
        input.isProductionWorkspace ? 1 : 0,
        actor.userId,
        input.notes ?? null,
        now,
        now
      );
    }

    recordAuditEvent({
      userId: actor.userId,
      actionType: 'INDUSTRIAL_WORKSPACE_ONBOARDED',
      entityType: 'industrial_workspace_profile',
      entityId: input.workspaceId,
      actionSummary: `Onboarded industrial workspace "${input.companyName}" (${input.workspaceId})`,
      metadata: {
        workspaceId: input.workspaceId,
        companyName: input.companyName,
        isProductionWorkspace: Boolean(input.isProductionWorkspace),
      },
    });

    return this.getWorkspaceReadinessSummary(input.workspaceId);
  }

  public getWorkspaceReadinessSummary(workspaceId: string): Record<string, any> {
    const db = getDb();
    const profile = db
      .prepare('SELECT * FROM industrial_workspace_profiles WHERE workspace_id = ?;')
      .get(workspaceId) as any;

    const machineCount = (
      db
        .prepare("SELECT COUNT(*) as c FROM cnc_machines WHERE workspace_id = ? AND is_archived = 0;")
        .get(workspaceId) as { c: number }
    ).c;
    const verifiedMachineCount = (
      db
        .prepare("SELECT COUNT(*) as c FROM cnc_machines WHERE workspace_id = ? AND is_archived = 0 AND verification_status = 'verified';")
        .get(workspaceId) as { c: number }
    ).c;
    const toolCount = (
      db
        .prepare('SELECT COUNT(*) as c FROM cutting_tools WHERE workspace_id = ? AND is_archived = 0;')
        .get(workspaceId) as { c: number }
    ).c;
    const configuredRatesCount = (
      db
        .prepare("SELECT COUNT(*) as c FROM pricing_rates WHERE workspace_id = ? AND amount IS NOT NULL AND verification_status != 'unconfigured';")
        .get(workspaceId) as { c: number }
    ).c;
    const pendingImports = (
      db
        .prepare("SELECT COUNT(*) as c FROM resource_import_batches WHERE workspace_id = ? AND status = 'PENDING_REVIEW';")
        .get(workspaceId) as { c: number }
    ).c;

    const missingChecklist: string[] = [];
    if (!profile) missingChecklist.push('industrial_workspace_profile');
    if (machineCount === 0) missingChecklist.push('workspace_cnc_machines');
    if (toolCount === 0) missingChecklist.push('workspace_cutting_tools');
    if (configuredRatesCount === 0) missingChecklist.push('workspace_pricing_rates');

    return {
      workspaceId,
      profile: profile
        ? {
            id: profile.id,
            companyName: profile.company_name,
            factoryLocation: profile.factory_location,
            countryCode: profile.country_code,
            currencyCode: profile.currency_code,
            calibrationStandard: profile.calibration_standard,
            inspectionEquipment: JSON.parse(profile.inspection_equipment_json || '[]'),
            supportedProcesses: JSON.parse(profile.supported_processes_json || '[]'),
            isProductionWorkspace: Boolean(profile.is_production_workspace),
            status: profile.status,
          }
        : null,
      inventoryCounts: {
        machines: machineCount,
        verifiedMachines: verifiedMachineCount,
        cuttingTools: toolCount,
        configuredPricingRates: configuredRatesCount,
        pendingImportBatches: pendingImports,
      },
      isReadyForProduction: missingChecklist.length === 0 && Boolean(profile?.is_production_workspace),
      missingChecklist,
    };
  }
}

export const industrialOnboardingService = new IndustrialOnboardingService();
