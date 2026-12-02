import { randomUUID } from 'node:crypto';
import { getDb } from '../../db/client.js';
import { manufacturingResourceService, ResourceForbiddenError, ResourceValidationError, type ResourceActor } from '../manufacturingResourceService.js';

function assertEngineerOrOperator(actor: ResourceActor): void {
  const role = String(actor.role || 'engineer').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError('Viewer role cannot log maintenance or tooling usage records.');
  }
}

export class MaintenanceAndToolingService {
  public recordMachineMaintenance(
    input: {
      workspaceId?: string;
      machineId: string;
      recordType: 'SCHEDULE' | 'PREVENTIVE' | 'WORK_ORDER' | 'DOWNTIME' | 'CALIBRATION';
      title: string;
      description?: string | null;
      scheduledDate?: string | null;
      completedAt?: string | null;
      downtimeMin?: number;
      reportedCondition?: string | null;
      calibrationStatus?: string | null;
      status?: 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETED' | 'OVERDUE';
      performedBy?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    if (!input.machineId || !input.title?.trim()) {
      throw new ResourceValidationError('machineId and title are required.');
    }
    const machine = manufacturingResourceService.getMachineById(input.machineId, { workspaceIds: actor.workspaceIds });
    if (!machine) throw new ResourceValidationError(`Machine "${input.machineId}" not found or inaccessible.`);
    const wsId = input.workspaceId || machine.workspaceId || actor.workspaceId || 'ws-default';

    const db = getDb();
    const id = `mmr-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO machine_maintenance_records (
        id, workspace_id, machine_id, record_type, title, description, scheduled_date,
        completed_at, downtime_min, reported_condition, calibration_status, status,
        performed_by, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    ).run(
      id,
      wsId,
      input.machineId,
      input.recordType,
      input.title.trim(),
      input.description ?? null,
      input.scheduledDate ?? null,
      input.completedAt ?? null,
      input.downtimeMin ?? 0,
      input.reportedCondition ?? null,
      input.calibrationStatus ?? null,
      input.status || (input.completedAt ? 'COMPLETED' : 'SCHEDULED'),
      input.performedBy ?? null,
      actor.userId,
      now
    );

    return db.prepare('SELECT * FROM machine_maintenance_records WHERE id = ?;').get(id);
  }

  public getMachineMaintenanceHistory(machineId: string, workspaceIds?: string[]): any {
    const db = getDb();
    const machine = manufacturingResourceService.getMachineById(machineId, { workspaceIds });
    if (!machine) throw new ResourceValidationError(`Machine "${machineId}" not found.`);
    const records = db
      .prepare('SELECT * FROM machine_maintenance_records WHERE machine_id = ? ORDER BY created_at DESC;')
      .all(machineId) as any[];
    const totalDowntimeMin = records.reduce((s, r) => s + Number(r.downtime_min || 0), 0);
    return {
      machineId,
      machineName: `${machine.manufacturer} ${machine.model}`,
      recordCount: records.length,
      totalDowntimeMin,
      predictiveTelemetryAvailable: false,
      note: 'Maintenance history reflects operator/technician logs only; live machine telemetry is not connected.',
      records,
    };
  }

  public recordToolUsage(
    input: {
      workspaceId?: string;
      toolId: string;
      holderId?: string | null;
      machineId?: string | null;
      jobId?: string | null;
      operationCardId?: string | null;
      eventType: 'INSTALLED' | 'USAGE' | 'WEAR_REPORT' | 'FAILURE' | 'REMOVED' | 'REPLACED';
      usageMinutes?: number;
      estimatedToolLifeMin?: number | null;
      wearFlankMm?: number | null;
      failureMode?: string | null;
      notes?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    const tool = manufacturingResourceService.getCuttingToolById(input.toolId, { workspaceIds: actor.workspaceIds });
    if (!tool) throw new ResourceValidationError(`Cutting tool "${input.toolId}" not found.`);
    const wsId = input.workspaceId || tool.workspaceId || actor.workspaceId || 'ws-default';
    if ((input.usageMinutes ?? 0) < 0) {
      throw new ResourceValidationError('usageMinutes cannot be negative.');
    }

    const db = getDb();
    const id = `tur-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO tool_usage_records (
        id, workspace_id, tool_id, holder_id, machine_id, job_id, operation_card_id,
        event_type, usage_minutes, estimated_tool_life_min, wear_flank_mm, failure_mode,
        notes, recorded_by, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    ).run(
      id,
      wsId,
      input.toolId,
      input.holderId ?? null,
      input.machineId ?? null,
      input.jobId ?? null,
      input.operationCardId ?? null,
      input.eventType,
      input.usageMinutes ?? 0,
      input.estimatedToolLifeMin ?? null,
      input.wearFlankMm ?? null,
      input.failureMode ?? null,
      input.notes ?? null,
      actor.userId,
      now
    );

    return db.prepare('SELECT * FROM tool_usage_records WHERE id = ?;').get(id);
  }

  public getToolLifeSummary(toolId: string, workspaceIds?: string[]): any {
    const tool = manufacturingResourceService.getCuttingToolById(toolId, { workspaceIds });
    if (!tool) throw new ResourceValidationError(`Cutting tool "${toolId}" not found.`);
    const db = getDb();
    const rows = db
      .prepare('SELECT * FROM tool_usage_records WHERE tool_id = ? ORDER BY recorded_at DESC;')
      .all(toolId) as any[];
    const totalRecordedUsageMin = rows.reduce((s, r) => s + Number(r.usage_minutes || 0), 0);
    const estRows = rows.filter((r) => r.estimated_tool_life_min != null);
    const estimatedLifeMin = estRows.length > 0 ? Number(estRows[0].estimated_tool_life_min) : null;
    const failures = rows.filter((r) => r.event_type === 'FAILURE').length;
    const replacements = rows.filter((r) => r.event_type === 'REPLACED').length;
    return {
      toolId,
      toolName: `${tool.manufacturer} ${tool.toolCode}`,
      totalRecordedUsageMin,
      estimatedToolLifeMin: estimatedLifeMin,
      remainingEstimatedLifeMin:
        estimatedLifeMin != null ? Math.round((estimatedLifeMin - totalRecordedUsageMin) * 100) / 100 : null,
      failures,
      replacements,
      missingData: estimatedLifeMin == null ? ['estimatedToolLifeMin'] : [],
      records: rows,
    };
  }
}

export const maintenanceAndToolingService = new MaintenanceAndToolingService();
