import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { manufacturingJobService } from '../production/manufacturingJobService.js';
import { qualityAndNcrService } from '../production/qualityAndNcrService.js';
import { actualPerformanceCostService } from '../production/actualPerformanceCostService.js';
import { commercialOrderService } from './commercialOrderService.js';
import { inventoryLedgerService } from './inventoryLedgerService.js';
import {
  ResourceForbiddenError,
  ResourceNotFoundError,
  ResourceValidationError,
  type ResourceActor,
} from '../manufacturingResourceService.js';

function assertFulfillmentWriter(actor: ResourceActor): void {
  const role = String(actor.role || 'engineer').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError('Viewer role cannot receive finished goods or dispatch customer orders.');
  }
}

export class FulfillmentAndPerformanceService {
  // ── 1. Finished Goods Receipt & Quality Clearance ────────────────────────────

  public receiveFinishedGoodsFromJob(
    input: {
      jobId: string;
      salesOrderId?: string | null;
      quantity: number;
      warehouseId?: string | null;
      batchOrSerial?: string | null;
      unitCost?: number | null;
    },
    actor: ResourceActor
  ): any {
    assertFulfillmentWriter(actor);
    if (input.quantity <= 0) throw new ResourceValidationError('Finished goods quantity must be positive.');
    const job = manufacturingJobService.getJobById(input.jobId, actor.workspaceIds);
    const quality = qualityAndNcrService.getJobQualitySummary(job.id, actor.workspaceIds);

    const qualityStatus: 'PENDING_INSPECTION' | 'CLEARED' | 'REJECTED' | 'QUARANTINED' =
      quality.overallStatus === 'PASS'
        ? 'CLEARED'
        : quality.overallStatus === 'FAIL_OR_OPEN_NCR'
        ? 'QUARANTINED'
        : 'PENDING_INSPECTION';

    const db = getDb();
    const fgId = `fgr-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    let invItemId: string | null = null;
    runInTransaction(db, () => {
      const inv = inventoryLedgerService.createInventoryItem(
        {
          workspaceId: job.workspace_id,
          sku: `FG-${job.job_number}`,
          category: qualityStatus === 'QUARANTINED' ? 'QUARANTINE' : 'FINISHED_GOODS',
          description: `Finished Goods from ${job.job_number} (${job.component_revision || 'Rev A'})`,
          unit: 'pcs',
          catalogEntityId: job.component_id || job.project_id,
          warehouseId: input.warehouseId ?? null,
          unitCost: input.unitCost ?? null,
        },
        actor
      );
      invItemId = inv.id;

      inventoryLedgerService.recordMovement(
        {
          inventoryItemId: inv.id,
          movementType: 'PRODUCTION_OUTPUT',
          quantity: Math.round(input.quantity),
          sourceLocation: 'PRODUCTION_FLOOR',
          destinationLocation: input.warehouseId || 'FINISHED_GOODS',
          referenceType: 'manufacturing_job',
          referenceId: job.id,
          reason: `Finished goods output from ${job.job_number} (Quality: ${qualityStatus})`,
          idempotencyKey: `fgr-out-${job.id}-${fgId}`,
        },
        actor
      );

      if (qualityStatus === 'QUARANTINED') {
        inventoryLedgerService.recordMovement(
          {
            inventoryItemId: inv.id,
            movementType: 'QUALITY_HOLD',
            quantity: Math.round(input.quantity),
            sourceLocation: 'FINISHED_GOODS',
            destinationLocation: 'QUARANTINE',
            referenceType: 'manufacturing_job',
            referenceId: job.id,
            reason: 'Quality failures or open NCRs on job',
            idempotencyKey: `fgr-hold-${job.id}-${fgId}`,
          },
          actor
        );
      }

      db.prepare(
        `INSERT INTO finished_goods_receipts (
          id, workspace_id, job_id, sales_order_id, component_id, component_revision,
          inventory_item_id, quantity, quality_status, batch_or_serial, warehouse_id,
          received_by, received_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      ).run(
        fgId,
        job.workspace_id,
        job.id,
        input.salesOrderId ?? null,
        job.component_id ?? null,
        job.component_revision ?? null,
        invItemId,
        Math.round(input.quantity),
        qualityStatus,
        input.batchOrSerial ?? job.job_number,
        input.warehouseId ?? null,
        actor.userId,
        now
      );
    });

    return db.prepare('SELECT * FROM finished_goods_receipts WHERE id = ?;').get(fgId);
  }

  // ── 2. Order Picking, Packing, Dispatch & Delivery ───────────────────────────

  public dispatchSalesOrder(
    input: {
      salesOrderId: string;
      finishedGoodsReceiptId: string;
      dispatchedQty: number;
      pickingListRef?: string | null;
      packingNote?: string | null;
      carrier?: string | null;
      idempotencyKey?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertFulfillmentWriter(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot authorize or execute customer order dispatch.');
    }
    if (input.dispatchedQty <= 0) throw new ResourceValidationError('dispatchedQty must be positive.');
    const db = getDb();
    if (input.idempotencyKey) {
      const dup = db.prepare('SELECT * FROM order_dispatches WHERE idempotency_key = ?;').get(input.idempotencyKey);
      if (dup) return dup;
    }

    const so = commercialOrderService.getSalesOrderById(input.salesOrderId, actor.workspaceIds);
    const fg = db
      .prepare('SELECT * FROM finished_goods_receipts WHERE id = ?;')
      .get(input.finishedGoodsReceiptId) as any;
    if (!fg) throw new ResourceNotFoundError(`Finished goods receipt "${input.finishedGoodsReceiptId}" not found.`);
    if (fg.quality_status !== 'CLEARED') {
      throw new ResourceValidationError(
        `Cannot dispatch finished goods with quality_status "${fg.quality_status}" (must be CLEARED).`
      );
    }

    const quality = qualityAndNcrService.getJobQualitySummary(fg.job_id, actor.workspaceIds);
    if (quality.counts.openNcrs > 0 || quality.counts.failed > 0) {
      throw new ResourceValidationError('Cannot dispatch order with failed inspections or open NCRs on production job.');
    }

    const qty = Math.round(input.dispatchedQty);
    if (so.fulfilled_quantity + qty > so.quantity) {
      throw new ResourceValidationError(
        `Dispatch qty (${qty}) + already fulfilled (${so.fulfilled_quantity}) exceeds sales order qty (${so.quantity}).`
      );
    }

    const dispId = `disp-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const dispNum = `DN-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    runInTransaction(db, () => {
      if (fg.inventory_item_id) {
        inventoryLedgerService.recordMovement(
          {
            inventoryItemId: fg.inventory_item_id,
            movementType: 'CUSTOMER_DISPATCH',
            quantity: qty,
            sourceLocation: fg.warehouse_id || 'FINISHED_GOODS',
            destinationLocation: `CUSTOMER:${so.customer_id}`,
            referenceType: 'sales_order',
            referenceId: so.id,
            reason: `Dispatched against ${so.order_number} (${dispNum})`,
            idempotencyKey: `disp-mov-${dispId}`,
          },
          actor
        );
      }

      db.prepare(
        `INSERT INTO order_dispatches (
          id, workspace_id, dispatch_number, sales_order_id, customer_id, finished_goods_receipt_id,
          dispatched_qty, picking_list_ref, packing_note, delivery_note, carrier, status,
          dispatched_by, dispatched_at, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DISPATCHED', ?, ?, ?);`
      ).run(
        dispId,
        so.workspace_id,
        dispNum,
        so.id,
        so.customer_id,
        fg.id,
        qty,
        input.pickingListRef ?? `PICK-${dispNum}`,
        input.packingNote ?? null,
        dispNum,
        input.carrier ?? null,
        actor.userId,
        now,
        input.idempotencyKey ?? null
      );

      const nextFulfilled = Number(so.fulfilled_quantity) + qty;
      const nextSoStatus = nextFulfilled >= Number(so.quantity) ? 'DISPATCHED' : 'PARTIALLY_FULFILLED';
      db.prepare(
        'UPDATE sales_orders SET fulfilled_quantity = ?, status = ?, updated_at = ? WHERE id = ?;'
      ).run(nextFulfilled, nextSoStatus, now, so.id);
    });

    return db.prepare('SELECT * FROM order_dispatches WHERE id = ?;').get(dispId);
  }

  public confirmDelivery(
    dispatchId: string,
    input: { accepted: boolean; notes?: string | null },
    actor: ResourceActor
  ): any {
    assertFulfillmentWriter(actor);
    const db = getDb();
    const disp = db.prepare('SELECT * FROM order_dispatches WHERE id = ?;').get(dispatchId) as any;
    if (!disp) throw new ResourceNotFoundError(`Dispatch "${dispatchId}" not found.`);
    const now = new Date().toISOString();
    const status = input.accepted ? 'ACCEPTED' : 'ISSUE_REPORTED';

    runInTransaction(db, () => {
      db.prepare(
        'UPDATE order_dispatches SET status = ?, delivered_at = ?, customer_acceptance_notes = ? WHERE id = ?;'
      ).run(status, now, input.notes ?? null, dispatchId);

      if (input.accepted) {
        const so = db.prepare('SELECT * FROM sales_orders WHERE id = ?;').get(disp.sales_order_id) as any;
        if (so && so.fulfilled_quantity >= so.quantity) {
          db.prepare("UPDATE sales_orders SET status = 'COMPLETED', updated_at = ? WHERE id = ?;").run(now, so.id);
        }
      }
    });

    return db.prepare('SELECT * FROM order_dispatches WHERE id = ?;').get(dispatchId);
  }

  // ── 3. Supplier, Procurement Cost & Fulfillment Performance KPIs ─────────────

  public getSupplierPerformance(supplierId: string, workspaceIds?: string[]): any {
    const db = getDb();
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?;').get(supplierId) as any;
    if (!sup) throw new ResourceNotFoundError(`Supplier "${supplierId}" not found.`);
    if (workspaceIds && !workspaceIds.includes(sup.workspace_id) && sup.workspace_id !== 'ws-default') {
      throw new ResourceForbiddenError('Cross-workspace supplier access denied.');
    }

    const pos = db.prepare('SELECT * FROM purchase_orders WHERE supplier_id = ?;').all(supplierId) as any[];
    const grns = db
      .prepare(
        `SELECT g.* FROM goods_receipts g
         JOIN purchase_orders p ON p.id = g.purchase_order_id
         WHERE p.supplier_id = ?;`
      )
      .all(supplierId) as any[];

    if (grns.length === 0) {
      return {
        supplierId,
        companyName: sup.company_name,
        sampleSizePurchaseOrders: pos.length,
        sampleSizeReceipts: 0,
        status: 'INSUFFICIENT_DATA',
        note: 'No recorded goods receipts exist yet to compute supplier performance metrics.',
      };
    }

    const totalReceived = grns.reduce((s, g) => s + Number(g.received_qty || 0), 0);
    const totalAccepted = grns.reduce((s, g) => s + Number(g.accepted_qty || 0), 0);
    const totalRejected = grns.reduce((s, g) => s + Number(g.rejected_qty || 0), 0);
    const withCerts = grns.filter((g) => Boolean(g.certificate_ref)).length;

    return {
      supplierId,
      companyName: sup.company_name,
      sampleSizePurchaseOrders: pos.length,
      sampleSizeReceipts: grns.length,
      status: 'MEASURED',
      acceptanceRatePct: totalReceived > 0 ? Math.round((totalAccepted / totalReceived) * 10000) / 100 : null,
      rejectionRatePct: totalReceived > 0 ? Math.round((totalRejected / totalReceived) * 10000) / 100 : null,
      certificateCompletenessPct: Math.round((withCerts / grns.length) * 10000) / 100,
    };
  }

  public evaluateOrderFulfillmentAndCost(salesOrderId: string, countryCode = 'US', workspaceIds?: string[]): any {
    const so = commercialOrderService.getSalesOrderById(salesOrderId, workspaceIds);
    const db = getDb();
    const dispatches = db.prepare('SELECT * FROM order_dispatches WHERE sales_order_id = ?;').all(salesOrderId) as any[];
    const jobs = so.project_id
      ? (db.prepare('SELECT * FROM manufacturing_jobs WHERE project_id = ?;').all(so.project_id) as any[])
      : [];
    const jobPerf = jobs[0]
      ? actualPerformanceCostService.evaluateJobPerformanceAndActualCost(jobs[0].id, countryCode, workspaceIds)
      : null;

    return {
      salesOrderId: so.id,
      orderNumber: so.order_number,
      status: so.status,
      orderedQty: so.quantity,
      fulfilledQty: so.fulfilled_quantity,
      fulfillmentRatePct: so.quantity > 0 ? Math.round((so.fulfilled_quantity / so.quantity) * 10000) / 100 : 0,
      orderValue: so.total_price,
      currency: so.currency,
      dispatchCount: dispatches.length,
      jobPerformance: jobPerf,
    };
  }
}

export const fulfillmentAndPerformanceService = new FulfillmentAndPerformanceService();
