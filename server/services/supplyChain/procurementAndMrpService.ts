import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import { manufacturingJobService } from '../production/manufacturingJobService.js';
import { inventoryLedgerService } from './inventoryLedgerService.js';
import {
  ResourceConflictError,
  ResourceForbiddenError,
  ResourceNotFoundError,
  ResourceValidationError,
  type ResourceActor,
} from '../manufacturingResourceService.js';

function assertProcWriter(actor: ResourceActor): void {
  const role = String(actor.role || 'engineer').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError('Viewer role cannot create or modify procurement records.');
  }
}

function assertWorkspace(wsId: string, actor: ResourceActor): void {
  if (actor.workspaceIds && !actor.workspaceIds.includes(wsId) && wsId !== 'ws-default') {
    throw new ResourceForbiddenError(`Cross-workspace access denied for "${wsId}".`);
  }
}

export class ProcurementAndMrpService {
  // ── 1. Suppliers & Quotations ────────────────────────────────────────────────

  public createSupplier(
    input: {
      workspaceId?: string;
      companyName: string;
      supplierCode?: string;
      materialCategories?: string[];
      certifications?: string[];
      contacts?: Array<{ name: string; email?: string; phone?: string }>;
      paymentTerms?: string | null;
      currency?: string;
      defaultLeadTimeDays?: number | null;
      status?: 'PENDING_REVIEW' | 'APPROVED';
    },
    actor: ResourceActor
  ): any {
    assertProcWriter(actor);
    if (!input.companyName?.trim()) throw new ResourceValidationError('Supplier companyName is required.');
    const wsId = input.workspaceId || actor.workspaceId || 'ws-default';
    assertWorkspace(wsId, actor);

    const db = getDb();
    const id = `sup-${randomUUID().slice(0, 12)}`;
    const code = input.supplierCode || `SUP-${randomUUID().slice(0, 5).toUpperCase()}`;
    const now = new Date().toISOString();
    const status = input.status === 'APPROVED' && actor.userId !== 'copilot-agent' ? 'APPROVED' : 'PENDING_REVIEW';

    db.prepare(
      `INSERT INTO suppliers (
        id, workspace_id, supplier_code, company_name, material_categories_json,
        certifications_json, contacts_json, payment_terms, currency, default_lead_time_days,
        status, reviewed_by, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    ).run(
      id,
      wsId,
      code,
      input.companyName.trim(),
      JSON.stringify(input.materialCategories || []),
      JSON.stringify(input.certifications || []),
      JSON.stringify(input.contacts || []),
      input.paymentTerms ?? null,
      (input.currency || 'USD').toUpperCase(),
      input.defaultLeadTimeDays ?? null,
      status,
      status === 'APPROVED' ? actor.userId : null,
      actor.userId,
      now,
      now
    );

    return db.prepare('SELECT * FROM suppliers WHERE id = ?;').get(id);
  }

  public recordSupplierQuotation(
    input: {
      supplierId: string;
      materialId?: string | null;
      itemDescription: string;
      unitPrice: number;
      currency?: string;
      unit?: string;
      leadTimeDays?: number | null;
      validUntil?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertProcWriter(actor);
    if (input.unitPrice < 0) throw new ResourceValidationError('unitPrice cannot be negative.');
    const db = getDb();
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?;').get(input.supplierId) as any;
    if (!sup) throw new ResourceNotFoundError(`Supplier "${input.supplierId}" not found.`);
    assertWorkspace(sup.workspace_id, actor);

    const id = `sq-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO supplier_quotations (
        id, workspace_id, supplier_id, material_id, item_description, unit_price,
        currency, unit, lead_time_days, valid_until, status, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUOTED', ?, ?);`
    ).run(
      id,
      sup.workspace_id,
      sup.id,
      input.materialId ?? null,
      input.itemDescription,
      input.unitPrice,
      (input.currency || sup.currency || 'USD').toUpperCase(),
      input.unit || 'kg',
      input.leadTimeDays ?? sup.default_lead_time_days ?? null,
      input.validUntil ?? null,
      actor.userId,
      now
    );
    return db.prepare('SELECT * FROM supplier_quotations WHERE id = ?;').get(id);
  }

  public acceptSupplierQuotation(quoteId: string, actor: ResourceActor): any {
    assertProcWriter(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot accept supplier quotations without human authorization.');
    }
    const db = getDb();
    const sq = db.prepare('SELECT * FROM supplier_quotations WHERE id = ?;').get(quoteId) as any;
    if (!sq) throw new ResourceNotFoundError(`Supplier quotation "${quoteId}" not found.`);
    assertWorkspace(sq.workspace_id, actor);
    const now = new Date().toISOString();
    db.prepare("UPDATE supplier_quotations SET status = 'ACCEPTED', accepted_by = ?, accepted_at = ? WHERE id = ?;").run(
      actor.userId,
      now,
      quoteId
    );
    return db.prepare('SELECT * FROM supplier_quotations WHERE id = ?;').get(quoteId);
  }

  // ── 2. Requisitions & Purchase Orders ────────────────────────────────────────

  public createRequisition(
    input: {
      workspaceId?: string;
      itemType?: 'material' | 'tooling' | 'component' | 'service';
      materialId?: string | null;
      itemDescription: string;
      quantity: number;
      unit?: string;
      requiredDate?: string | null;
      jobId?: string | null;
      salesOrderId?: string | null;
      priority?: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
      reason?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertProcWriter(actor);
    if (input.quantity <= 0) throw new ResourceValidationError('Requisition quantity must be positive.');
    const wsId = input.workspaceId || actor.workspaceId || 'ws-default';
    assertWorkspace(wsId, actor);

    const db = getDb();
    const id = `pr-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const prNumber = `PR-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    db.prepare(
      `INSERT INTO purchase_requisitions (
        id, workspace_id, pr_number, item_type, material_id, item_description, quantity,
        unit, required_date, job_id, sales_order_id, priority, reason, status, requested_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?);`
    ).run(
      id,
      wsId,
      prNumber,
      input.itemType || 'material',
      input.materialId ?? null,
      input.itemDescription,
      input.quantity,
      input.unit || 'kg',
      input.requiredDate ?? null,
      input.jobId ?? null,
      input.salesOrderId ?? null,
      input.priority || 'NORMAL',
      input.reason ?? null,
      actor.userId,
      now
    );

    return db.prepare('SELECT * FROM purchase_requisitions WHERE id = ?;').get(id);
  }

  public approveRequisition(prId: string, actor: ResourceActor): any {
    assertProcWriter(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot approve purchase requisitions.');
    }
    const db = getDb();
    const pr = db.prepare('SELECT * FROM purchase_requisitions WHERE id = ?;').get(prId) as any;
    if (!pr) throw new ResourceNotFoundError(`Purchase requisition "${prId}" not found.`);
    assertWorkspace(pr.workspace_id, actor);
    const now = new Date().toISOString();
    db.prepare("UPDATE purchase_requisitions SET status = 'APPROVED', approved_by = ?, approved_at = ? WHERE id = ?;").run(
      actor.userId,
      now,
      prId
    );
    return db.prepare('SELECT * FROM purchase_requisitions WHERE id = ?;').get(prId);
  }

  public createPurchaseOrder(
    input: {
      supplierId: string;
      requisitionId?: string | null;
      supplierQuotationId?: string | null;
      currency?: string;
      paymentTerms?: string | null;
      expectedDeliveryDate?: string | null;
      items: Array<{ materialId?: string | null; description: string; quantity: number; unit: string; unitPrice: number }>;
      taxAmount?: number;
      freightAmount?: number;
      notes?: string | null;
      idempotencyKey?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertProcWriter(actor);
    if (!input.items || input.items.length === 0) {
      throw new ResourceValidationError('Purchase order must contain at least one line item.');
    }
    const db = getDb();
    if (input.idempotencyKey) {
      const dup = db.prepare('SELECT * FROM purchase_orders WHERE idempotency_key = ?;').get(input.idempotencyKey);
      if (dup) return dup;
    }

    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?;').get(input.supplierId) as any;
    if (!sup) throw new ResourceNotFoundError(`Supplier "${input.supplierId}" not found.`);
    assertWorkspace(sup.workspace_id, actor);

    const subtotal = Math.round(input.items.reduce((s, i) => s + i.quantity * i.unitPrice, 0) * 100) / 100;
    const tax = input.taxAmount ?? 0;
    const freight = input.freightAmount ?? 0;
    const total = Math.round((subtotal + tax + freight) * 100) / 100;
    const id = `po-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const poNumber = `PO-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO purchase_orders (
          id, workspace_id, po_number, revision, supplier_id, requisition_id, supplier_quotation_id,
          currency, payment_terms, expected_delivery_date, items_json, subtotal, tax_amount,
          freight_amount, total_amount, status, optimistic_version, idempotency_key, notes,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', 1, ?, ?, ?, ?, ?);`
      ).run(
        id,
        sup.workspace_id,
        poNumber,
        sup.id,
        input.requisitionId ?? null,
        input.supplierQuotationId ?? null,
        (input.currency || sup.currency || 'USD').toUpperCase(),
        input.paymentTerms ?? sup.payment_terms ?? null,
        input.expectedDeliveryDate ?? null,
        JSON.stringify(input.items),
        subtotal,
        tax,
        freight,
        total,
        input.idempotencyKey ?? null,
        input.notes ?? null,
        actor.userId,
        now,
        now
      );

      if (input.requisitionId) {
        db.prepare("UPDATE purchase_requisitions SET status = 'ORDERED' WHERE id = ?;").run(input.requisitionId);
      }
    });

    return db.prepare('SELECT * FROM purchase_orders WHERE id = ?;').get(id);
  }

  public approvePurchaseOrder(poId: string, expectedVersion: number | undefined, actor: ResourceActor): any {
    assertProcWriter(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot approve or issue purchase orders.');
    }
    const db = getDb();
    const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?;').get(poId) as any;
    if (!po) throw new ResourceNotFoundError(`Purchase order "${poId}" not found.`);
    assertWorkspace(po.workspace_id, actor);
    if (expectedVersion != null && Number(po.optimistic_version) !== expectedVersion) {
      throw new ResourceConflictError(`PO concurrency conflict: expected v${expectedVersion}, actual v${po.optimistic_version}.`);
    }

    const now = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare(
        `UPDATE purchase_orders
         SET status = 'ISSUED', approved_by = ?, approved_at = ?, optimistic_version = optimistic_version + 1, updated_at = ?
         WHERE id = ?;`
      ).run(actor.userId, now, now, poId);
      recordAuditEvent({
        userId: actor.userId,
        actionType: 'PURCHASE_ORDER_ISSUED',
        entityType: 'purchase_order',
        entityId: poId,
        actionSummary: `Approved & issued PO ${po.po_number} (${po.currency} ${po.total_amount})`,
        metadata: { workspaceId: po.workspace_id },
      });
    });
    return db.prepare('SELECT * FROM purchase_orders WHERE id = ?;').get(poId);
  }

  // ── 3. Goods Receiving & Incoming Quality Control ────────────────────────────

  public receiveGoods(
    input: {
      purchaseOrderId: string;
      supplierDeliveryNote?: string | null;
      receivedQty: number;
      damagedQty?: number;
      shortQty?: number;
      materialId: string;
      gradeSpecification: string;
      heatNumber: string;
      certificateRef?: string | null;
      storageLocationId?: string | null;
      notes?: string | null;
      idempotencyKey?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertProcWriter(actor);
    if (input.receivedQty <= 0) throw new ResourceValidationError('receivedQty must be positive.');
    const db = getDb();
    if (input.idempotencyKey) {
      const dup = db.prepare('SELECT * FROM goods_receipts WHERE idempotency_key = ?;').get(input.idempotencyKey);
      if (dup) return dup;
    }

    const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?;').get(input.purchaseOrderId) as any;
    if (!po) throw new ResourceNotFoundError(`Purchase order "${input.purchaseOrderId}" not found.`);
    assertWorkspace(po.workspace_id, actor);
    if (!['ISSUED', 'PARTIALLY_RECEIVED', 'APPROVED'].includes(po.status)) {
      throw new ResourceValidationError(`Cannot receive goods against PO in status "${po.status}".`);
    }

    const grnId = `grn-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const grnNumber = `GRN-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    db.prepare(
      `INSERT INTO goods_receipts (
        id, workspace_id, grn_number, purchase_order_id, supplier_delivery_note,
        received_qty, damaged_qty, short_qty, material_id, grade_specification,
        heat_number, certificate_ref, storage_location_id, inspection_status,
        received_by, received_at, idempotency_key, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_INSPECTION', ?, ?, ?, ?);`
    ).run(
      grnId,
      po.workspace_id,
      grnNumber,
      po.id,
      input.supplierDeliveryNote ?? null,
      input.receivedQty,
      input.damagedQty ?? 0,
      input.shortQty ?? 0,
      input.materialId,
      input.gradeSpecification,
      input.heatNumber,
      input.certificateRef ?? null,
      input.storageLocationId ?? null,
      actor.userId,
      now,
      input.idempotencyKey ?? null,
      input.notes ?? null
    );

    return db.prepare('SELECT * FROM goods_receipts WHERE id = ?;').get(grnId);
  }

  public completeIncomingInspection(
    grnId: string,
    input: {
      acceptedQty: number;
      rejectedQty?: number;
      inspectionStatus: 'ACCEPTED' | 'PARTIALLY_ACCEPTED' | 'REJECTED' | 'QUARANTINED';
      warehouseId?: string | null;
      sku?: string;
    },
    actor: ResourceActor
  ): any {
    assertProcWriter(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot pass or accept incoming quality inspection.');
    }
    const db = getDb();
    const grn = db.prepare('SELECT * FROM goods_receipts WHERE id = ?;').get(grnId) as any;
    if (!grn) throw new ResourceNotFoundError(`Goods receipt "${grnId}" not found.`);
    assertWorkspace(grn.workspace_id, actor);

    const rejected = input.rejectedQty ?? 0;
    if (input.acceptedQty + rejected > grn.received_qty) {
      throw new ResourceValidationError('Accepted + rejected exceeds received quantity.');
    }

    const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?;').get(grn.purchase_order_id) as any;
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?;').get(po.supplier_id) as any;
    const items = JSON.parse(po.items_json || '[]');
    const unitCost = items[0]?.unitPrice ?? null;
    const unit = items[0]?.unit || 'kg';

    let batchId: string | null = null;
    let inventoryItemId: string | null = null;

    runInTransaction(db, () => {
      if (input.acceptedQty > 0) {
        const batch = manufacturingJobService.receiveMaterialBatch(
          {
            workspaceId: grn.workspace_id,
            materialId: grn.material_id,
            supplierName: sup?.company_name || 'Verified Supplier',
            gradeSpecification: grn.grade_specification,
            heatNumber: grn.heat_number,
            certificateRef: grn.certificate_ref,
            receivedQty: input.acceptedQty,
            unit,
            inspectionStatus: 'ACCEPTED',
            provenanceStatus: grn.certificate_ref ? 'VERIFIED' : 'USER_PROVIDED',
          },
          actor
        );
        batchId = batch.id;

        const inv = inventoryLedgerService.createInventoryItem(
          {
            workspaceId: grn.workspace_id,
            sku: input.sku || `MAT-${grn.material_id}-${grn.heat_number}`,
            category: 'RAW_MATERIAL',
            description: `${grn.grade_specification} (Heat ${grn.heat_number})`,
            unit,
            catalogEntityId: grn.material_id,
            materialBatchId: batchId,
            warehouseId: input.warehouseId ?? null,
            storageLocationId: grn.storage_location_id ?? null,
            unitCost,
          },
          actor
        );
        inventoryItemId = inv.id;

        inventoryLedgerService.recordMovement(
          {
            inventoryItemId: inv.id,
            movementType: 'GOODS_RECEIPT',
            quantity: input.acceptedQty,
            destinationLocation: grn.storage_location_id || input.warehouseId || 'RECEIVING',
            referenceType: 'goods_receipt',
            referenceId: grnId,
            reason: `Accepted incoming receipt ${grn.grn_number}`,
            idempotencyKey: `grn-acc-${grnId}`,
          },
          actor
        );
      }

      if (rejected > 0) {
        const qInv = inventoryLedgerService.createInventoryItem(
          {
            workspaceId: grn.workspace_id,
            sku: `QUAR-${grn.material_id}-${grn.heat_number}`,
            category: 'QUARANTINE',
            description: `Quarantined ${grn.grade_specification} (${grn.grn_number})`,
            unit,
            catalogEntityId: grn.material_id,
          },
          actor
        );
        inventoryLedgerService.recordMovement(
          {
            inventoryItemId: qInv.id,
            movementType: 'GOODS_RECEIPT',
            quantity: rejected,
            destinationLocation: 'QUARANTINE',
            referenceType: 'goods_receipt',
            referenceId: grnId,
            reason: `Incoming rejected/quarantined stock from ${grn.grn_number}`,
            idempotencyKey: `grn-rej-in-${grnId}`,
          },
          actor
        );
        inventoryLedgerService.recordMovement(
          {
            inventoryItemId: qInv.id,
            movementType: 'QUALITY_HOLD',
            quantity: rejected,
            sourceLocation: 'RECEIVING',
            destinationLocation: 'QUARANTINE',
            referenceType: 'goods_receipt',
            referenceId: grnId,
            reason: `Incoming inspection failed (${input.inspectionStatus})`,
            idempotencyKey: `grn-hold-${grnId}`,
          },
          actor
        );
      }

      db.prepare(
        `UPDATE goods_receipts
         SET accepted_qty = ?, rejected_qty = ?, material_batch_id = ?, inspection_status = ?, inspected_by = ?
         WHERE id = ?;`
      ).run(input.acceptedQty, rejected, batchId, input.inspectionStatus, actor.userId, grnId);

      // Update PO status cleanly
      const totalOrdered = items.reduce((s: number, i: any) => s + Number(i.quantity || 0), 0);
      const totalReceivedRow = db
        .prepare('SELECT SUM(accepted_qty) as sumAcc FROM goods_receipts WHERE purchase_order_id = ?;')
        .get(po.id) as { sumAcc: number | null };
      const sumAcc = Number(totalReceivedRow?.sumAcc || 0);
      const nextPoStatus = sumAcc >= totalOrdered ? 'RECEIVED' : sumAcc > 0 ? 'PARTIALLY_RECEIVED' : po.status;
      db.prepare('UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?;').run(
        nextPoStatus,
        new Date().toISOString(),
        po.id
      );
    });

    return {
      goodsReceipt: db.prepare('SELECT * FROM goods_receipts WHERE id = ?;').get(grnId),
      materialBatchId: batchId,
      inventoryItemId,
    };
  }

  // ── 4. Material Requirements Planning (MRP) ──────────────────────────────────

  public calculateMaterialRequirements(input: {
    workspaceIds?: string[];
    materialId: string;
    requiredQty: number;
    unit?: string;
    safetyStockQty?: number;
    requiredByDate?: string | null;
  }): any {
    const db = getDb();
    const wsClause =
      input.workspaceIds && input.workspaceIds.length > 0
        ? `workspace_id IN (${input.workspaceIds.map(() => '?').join(', ')})`
        : '1=1';
    const wsParams = input.workspaceIds || [];

    const invItems = db
      .prepare(
        `SELECT * FROM inventory_items WHERE ${wsClause} AND catalog_entity_id = ? AND category = 'RAW_MATERIAL';`
      )
      .all(...wsParams, input.materialId) as any[];

    const availableQty = invItems.reduce((s, i) => s + Number(i.available_qty || 0), 0);
    const reservedQty = invItems.reduce((s, i) => s + Number(i.reserved_qty || 0), 0);
    const quarantinedQty = invItems.reduce((s, i) => s + Number(i.quarantined_qty || 0), 0);
    const netUsableStock = Math.max(0, availableQty - reservedQty);

    const openPos = db
      .prepare(
        `SELECT * FROM purchase_orders WHERE ${wsClause} AND status IN ('ISSUED', 'PARTIALLY_RECEIVED');`
      )
      .all(...wsParams) as any[];
    let onOrderQty = 0;
    for (const po of openPos) {
      const lines = JSON.parse(po.items_json || '[]');
      for (const l of lines) {
        if (l.materialId === input.materialId) onOrderQty += Number(l.quantity || 0);
      }
    }

    const safety = input.safetyStockQty ?? 0;
    const totalNeeded = input.requiredQty + safety;
    const netProjected = netUsableStock + onOrderQty;
    const shortageQty = Math.max(0, Math.round((totalNeeded - netProjected) * 1000) / 1000);

    return {
      materialId: input.materialId,
      unit: input.unit || 'kg',
      grossRequirementQty: input.requiredQty,
      safetyStockQty: safety,
      availableStockQty: availableQty,
      reservedStockQty: reservedQty,
      quarantinedStockExcludedQty: quarantinedQty,
      netUsableStockQty: netUsableStock,
      incomingOpenPurchaseOrderQty: onOrderQty,
      shortageQty,
      suggestedProcurementQty: shortageQty,
      requiredByDate: input.requiredByDate ?? null,
      materialReadyForIssue: netUsableStock >= input.requiredQty,
      sources: [
        `Evaluated ${invItems.length} raw material inventory items.`,
        `Evaluated ${openPos.length} open issued purchase orders.`,
      ],
    };
  }
}

export const procurementAndMrpService = new ProcurementAndMrpService();
