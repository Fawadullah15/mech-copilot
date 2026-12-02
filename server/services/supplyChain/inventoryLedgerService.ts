import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import {
  ResourceForbiddenError,
  ResourceNotFoundError,
  ResourceValidationError,
  type ResourceActor,
} from '../manufacturingResourceService.js';

export type InventoryCategory =
  | 'RAW_MATERIAL'
  | 'PURCHASED_COMPONENT'
  | 'CUTTING_TOOL'
  | 'FIXTURE_CONSUMABLE'
  | 'WIP'
  | 'FINISHED_GOODS'
  | 'QUARANTINE';

export type MovementType =
  | 'GOODS_RECEIPT'
  | 'ISSUE_TO_PRODUCTION'
  | 'PRODUCTION_RETURN'
  | 'PRODUCTION_OUTPUT'
  | 'STOCK_TRANSFER'
  | 'STOCK_ADJUSTMENT'
  | 'QUALITY_HOLD'
  | 'QUALITY_RELEASE'
  | 'SCRAP'
  | 'CUSTOMER_DISPATCH';

function assertInventoryOperator(actor: ResourceActor): void {
  const role = String(actor.role || 'engineer').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError('Viewer role cannot mutate inventory or warehouse records.');
  }
}

function assertWorkspace(wsId: string, actor: ResourceActor): void {
  if (actor.workspaceIds && !actor.workspaceIds.includes(wsId) && wsId !== 'ws-default') {
    throw new ResourceForbiddenError(`Cross-workspace inventory access denied for "${wsId}".`);
  }
}

export class InventoryLedgerService {
  // ── 1. Warehouses & Storage Locations ────────────────────────────────────────

  public createWarehouse(
    input: {
      workspaceId?: string;
      warehouseCode: string;
      name: string;
      warehouseType?: 'MAIN' | 'RAW_MATERIAL' | 'WIP' | 'FINISHED_GOODS' | 'QUARANTINE';
      address?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertInventoryOperator(actor);
    const wsId = input.workspaceId || actor.workspaceId || 'ws-default';
    assertWorkspace(wsId, actor);
    const db = getDb();
    const id = `wh-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO warehouses (id, workspace_id, warehouse_code, name, warehouse_type, address, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?);`
    ).run(id, wsId, input.warehouseCode, input.name, input.warehouseType || 'MAIN', input.address ?? null, now);
    return db.prepare('SELECT * FROM warehouses WHERE id = ?;').get(id);
  }

  public createStorageLocation(
    input: {
      warehouseId: string;
      locationCode: string;
      locationType?: 'RECEIVING' | 'STORAGE' | 'PRODUCTION_ISSUE' | 'FINISHED_GOODS' | 'QUARANTINE';
      binLabel?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertInventoryOperator(actor);
    const db = getDb();
    const wh = db.prepare('SELECT * FROM warehouses WHERE id = ?;').get(input.warehouseId) as any;
    if (!wh) throw new ResourceNotFoundError(`Warehouse "${input.warehouseId}" not found.`);
    assertWorkspace(wh.workspace_id, actor);
    const id = `loc-${randomUUID().slice(0, 12)}`;
    db.prepare(
      `INSERT INTO storage_locations (id, workspace_id, warehouse_id, location_code, location_type, bin_label, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?);`
    ).run(id, wh.workspace_id, wh.id, input.locationCode, input.locationType || 'STORAGE', input.binLabel ?? null, new Date().toISOString());
    return db.prepare('SELECT * FROM storage_locations WHERE id = ?;').get(id);
  }

  // ── 2. Inventory Items & Immutable Movement Ledger ───────────────────────────

  public createInventoryItem(
    input: {
      workspaceId?: string;
      sku: string;
      category: InventoryCategory;
      description: string;
      unit?: string;
      catalogEntityId?: string | null;
      materialBatchId?: string | null;
      warehouseId?: string | null;
      storageLocationId?: string | null;
      minStockLevel?: number;
      reorderThreshold?: number;
      unitCost?: number | null;
    },
    actor: ResourceActor
  ): any {
    assertInventoryOperator(actor);
    const wsId = input.workspaceId || actor.workspaceId || 'ws-default';
    assertWorkspace(wsId, actor);
    const db = getDb();
    const id = `inv-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO inventory_items (
        id, workspace_id, sku, category, description, unit, catalog_entity_id, material_batch_id,
        warehouse_id, storage_location_id, available_qty, reserved_qty, allocated_qty, quarantined_qty,
        min_stock_level, reorder_threshold, valuation_method, unit_cost, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?, 'WEIGHTED_AVERAGE', ?, ?, ?);`
    ).run(
      id,
      wsId,
      input.sku,
      input.category,
      input.description,
      input.unit || 'kg',
      input.catalogEntityId ?? null,
      input.materialBatchId ?? null,
      input.warehouseId ?? null,
      input.storageLocationId ?? null,
      input.minStockLevel ?? 0,
      input.reorderThreshold ?? 0,
      input.unitCost ?? null,
      now,
      now
    );
    return db.prepare('SELECT * FROM inventory_items WHERE id = ?;').get(id);
  }

  public listInventoryItems(filters?: { workspaceIds?: string[]; category?: string; sku?: string }): any[] {
    const db = getDb();
    const clauses: string[] = ['1=1'];
    const params: any[] = [];
    if (filters?.workspaceIds && filters.workspaceIds.length > 0) {
      clauses.push(`workspace_id IN (${filters.workspaceIds.map(() => '?').join(', ')})`);
      params.push(...filters.workspaceIds);
    }
    if (filters?.category) {
      clauses.push('category = ?');
      params.push(filters.category);
    }
    if (filters?.sku) {
      clauses.push('sku = ?');
      params.push(filters.sku);
    }
    return db.prepare(`SELECT * FROM inventory_items WHERE ${clauses.join(' AND ')} ORDER BY sku ASC;`).all(...params);
  }

  public recordMovement(
    input: {
      inventoryItemId: string;
      movementType: MovementType;
      quantity: number;
      sourceLocation?: string | null;
      destinationLocation?: string | null;
      referenceType?: string | null;
      referenceId?: string | null;
      reason: string;
      allowNegativeAuthorized?: boolean;
      idempotencyKey?: string | null;
    },
    actor: ResourceActor
  ): { movement: any; item: any } {
    assertInventoryOperator(actor);
    if (!Number.isFinite(input.quantity) || input.quantity === 0) {
      throw new ResourceValidationError('Movement quantity must be non-zero.');
    }
    if (!input.reason?.trim()) {
      throw new ResourceValidationError('Movement reason is required.');
    }

    const db = getDb();
    if (input.idempotencyKey) {
      const dup = db
        .prepare('SELECT * FROM inventory_movements WHERE idempotency_key = ?;')
        .get(input.idempotencyKey) as any;
      if (dup) {
        return {
          movement: dup,
          item: db.prepare('SELECT * FROM inventory_items WHERE id = ?;').get(dup.inventory_item_id),
        };
      }
    }

    const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?;').get(input.inventoryItemId) as any;
    if (!item) throw new ResourceNotFoundError(`Inventory item "${input.inventoryItemId}" not found.`);
    assertWorkspace(item.workspace_id, actor);

    const qty = Math.abs(input.quantity);
    let dAvail = 0;
    let dAlloc = 0;
    let dQuar = 0;

    switch (input.movementType) {
      case 'GOODS_RECEIPT':
      case 'PRODUCTION_RETURN':
      case 'PRODUCTION_OUTPUT':
        dAvail = qty;
        break;
      case 'ISSUE_TO_PRODUCTION':
        dAvail = -qty;
        dAlloc = qty;
        break;
      case 'CUSTOMER_DISPATCH':
      case 'SCRAP':
        dAvail = -qty;
        break;
      case 'QUALITY_HOLD':
        dAvail = -qty;
        dQuar = qty;
        break;
      case 'QUALITY_RELEASE':
        dQuar = -qty;
        dAvail = qty;
        break;
      case 'STOCK_TRANSFER':
        break;
      case 'STOCK_ADJUSTMENT':
        dAvail = input.quantity;
        break;
    }

    if (item.available_qty + dAvail < 0 && !input.allowNegativeAuthorized) {
      throw new ResourceValidationError(
        `Insufficient available stock for ${item.sku}: available ${item.available_qty}, attempted delta ${dAvail}.`
      );
    }
    if (item.quarantined_qty + dQuar < 0) {
      throw new ResourceValidationError(`Insufficient quarantined stock for ${item.sku}.`);
    }

    const movId = `mov-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO inventory_movements (
          id, workspace_id, inventory_item_id, movement_type, quantity, unit,
          source_location, destination_location, reference_type, reference_id,
          reason, performed_by, idempotency_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      ).run(
        movId,
        item.workspace_id,
        item.id,
        input.movementType,
        input.quantity,
        item.unit,
        input.sourceLocation ?? null,
        input.destinationLocation ?? null,
        input.referenceType ?? null,
        input.referenceId ?? null,
        input.reason.trim(),
        actor.userId,
        input.idempotencyKey ?? null,
        now
      );

      db.prepare(
        `UPDATE inventory_items
         SET available_qty = available_qty + ?,
             allocated_qty = allocated_qty + ?,
             quarantined_qty = quarantined_qty + ?,
             updated_at = ?
         WHERE id = ?;`
      ).run(dAvail, dAlloc, dQuar, now, item.id);

      recordAuditEvent({
        userId: actor.userId,
        actionType: `INVENTORY_${input.movementType}`,
        entityType: 'inventory_item',
        entityId: item.id,
        actionSummary: `${input.movementType} ${input.quantity} ${item.unit} on ${item.sku}`,
        metadata: { workspaceId: item.workspace_id, movementId: movId, reason: input.reason },
      });
    });

    return {
      movement: db.prepare('SELECT * FROM inventory_movements WHERE id = ?;').get(movId),
      item: db.prepare('SELECT * FROM inventory_items WHERE id = ?;').get(item.id),
    };
  }

  public reserveStock(
    input: { inventoryItemId: string; salesOrderId?: string | null; jobId?: string | null; quantity: number },
    actor: ResourceActor
  ): any {
    assertInventoryOperator(actor);
    if (input.quantity <= 0) throw new ResourceValidationError('Reservation quantity must be positive.');
    const db = getDb();
    const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?;').get(input.inventoryItemId) as any;
    if (!item) throw new ResourceNotFoundError(`Inventory item "${input.inventoryItemId}" not found.`);
    assertWorkspace(item.workspace_id, actor);

    const netFree = item.available_qty - item.reserved_qty;
    if (input.quantity > netFree) {
      throw new ResourceValidationError(`Cannot reserve ${input.quantity} ${item.unit}; only ${netFree} unreserved available.`);
    }

    const resId = `res-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO stock_reservations (id, workspace_id, inventory_item_id, sales_order_id, job_id, quantity, unit, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?);`
      ).run(resId, item.workspace_id, item.id, input.salesOrderId ?? null, input.jobId ?? null, input.quantity, item.unit, actor.userId, now);
      db.prepare('UPDATE inventory_items SET reserved_qty = reserved_qty + ?, updated_at = ? WHERE id = ?;').run(
        input.quantity,
        now,
        item.id
      );
    });
    return db.prepare('SELECT * FROM stock_reservations WHERE id = ?;').get(resId);
  }

  public recordCycleCount(
    input: { inventoryItemId: string; countedQty: number; reason?: string | null; autoReconcile?: boolean },
    actor: ResourceActor
  ): any {
    assertInventoryOperator(actor);
    const db = getDb();
    const item = db.prepare('SELECT * FROM inventory_items WHERE id = ?;').get(input.inventoryItemId) as any;
    if (!item) throw new ResourceNotFoundError(`Inventory item "${input.inventoryItemId}" not found.`);
    assertWorkspace(item.workspace_id, actor);

    const expected = Number(item.available_qty);
    const variance = Math.round((input.countedQty - expected) * 1000) / 1000;
    const ccId = `cc-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO cycle_counts (id, workspace_id, inventory_item_id, expected_qty, counted_qty, variance_qty, reason, status, counted_by, approved_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    ).run(
      ccId,
      item.workspace_id,
      item.id,
      expected,
      input.countedQty,
      variance,
      input.reason ?? 'Scheduled cycle count',
      input.autoReconcile && actor.userId !== 'copilot-agent' ? 'APPROVED' : 'RECORDED',
      actor.userId,
      input.autoReconcile && actor.userId !== 'copilot-agent' ? actor.userId : null,
      now
    );

    if (input.autoReconcile && variance !== 0 && actor.userId !== 'copilot-agent') {
      this.recordMovement(
        {
          inventoryItemId: item.id,
          movementType: 'STOCK_ADJUSTMENT',
          quantity: variance,
          referenceType: 'cycle_count',
          referenceId: ccId,
          reason: input.reason || 'Cycle count reconciliation adjustment',
          allowNegativeAuthorized: true,
        },
        actor
      );
    }

    return db.prepare('SELECT * FROM cycle_counts WHERE id = ?;').get(ccId);
  }
}

export const inventoryLedgerService = new InventoryLedgerService();
