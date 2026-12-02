import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import { costIntelligenceService } from '../costIntelligenceService.js';
import {
  ResourceConflictError,
  ResourceForbiddenError,
  ResourceNotFoundError,
  ResourceValidationError,
  type ResourceActor,
} from '../manufacturingResourceService.js';

export type SalesOrderStatus =
  | 'DRAFT'
  | 'REVIEW'
  | 'QUOTED'
  | 'ACCEPTED'
  | 'CONFIRMED'
  | 'IN_PRODUCTION'
  | 'PARTIALLY_FULFILLED'
  | 'READY_FOR_DISPATCH'
  | 'DISPATCHED'
  | 'COMPLETED'
  | 'CANCELLED';

const VALID_SO_TRANSITIONS: Record<SalesOrderStatus, SalesOrderStatus[]> = {
  DRAFT: ['REVIEW', 'QUOTED', 'CONFIRMED', 'CANCELLED'],
  REVIEW: ['QUOTED', 'ACCEPTED', 'CONFIRMED', 'CANCELLED'],
  QUOTED: ['ACCEPTED', 'CONFIRMED', 'CANCELLED'],
  ACCEPTED: ['CONFIRMED', 'IN_PRODUCTION', 'CANCELLED'],
  CONFIRMED: ['IN_PRODUCTION', 'READY_FOR_DISPATCH', 'CANCELLED'],
  IN_PRODUCTION: ['PARTIALLY_FULFILLED', 'READY_FOR_DISPATCH', 'DISPATCHED', 'CANCELLED'],
  PARTIALLY_FULFILLED: ['IN_PRODUCTION', 'READY_FOR_DISPATCH', 'DISPATCHED', 'COMPLETED', 'CANCELLED'],
  READY_FOR_DISPATCH: ['PARTIALLY_FULFILLED', 'DISPATCHED', 'COMPLETED', 'CANCELLED'],
  DISPATCHED: ['PARTIALLY_FULFILLED', 'COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
};

function assertCommercialWriter(actor: ResourceActor): void {
  const role = String(actor.role || 'engineer').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError('Viewer role cannot create or modify commercial records.');
  }
}

function assertWorkspace(wsId: string, actor: ResourceActor): void {
  if (actor.workspaceIds && !actor.workspaceIds.includes(wsId) && wsId !== 'ws-default') {
    throw new ResourceForbiddenError(`Cross-workspace access denied for "${wsId}".`);
  }
}

export class CommercialOrderService {
  // ── 1. Customers ─────────────────────────────────────────────────────────────

  public createCustomer(
    input: {
      workspaceId?: string;
      companyName: string;
      customerCode?: string;
      industry?: string | null;
      classification?: string | null;
      billingAddress?: string | null;
      deliveryAddress?: string | null;
      paymentTerms?: string | null;
      contacts?: Array<{ name: string; email?: string; phone?: string; role?: string }>;
      requirementsNotes?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertCommercialWriter(actor);
    if (!input.companyName?.trim()) throw new ResourceValidationError('companyName is required.');
    const wsId = input.workspaceId || actor.workspaceId || 'ws-default';
    assertWorkspace(wsId, actor);

    const db = getDb();
    const id = `cust-${randomUUID().slice(0, 12)}`;
    const code = input.customerCode || `CUST-${randomUUID().slice(0, 5).toUpperCase()}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO customers (
        id, workspace_id, company_name, customer_code, industry, classification,
        billing_address, delivery_address, payment_terms, contacts_json, requirements_notes,
        status, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?);`
    ).run(
      id,
      wsId,
      input.companyName.trim(),
      code,
      input.industry ?? null,
      input.classification ?? null,
      input.billingAddress ?? null,
      input.deliveryAddress ?? null,
      input.paymentTerms ?? null,
      JSON.stringify(input.contacts || []),
      input.requirementsNotes ?? null,
      actor.userId,
      now,
      now
    );

    return db.prepare('SELECT * FROM customers WHERE id = ?;').get(id);
  }

  public listCustomers(workspaceIds?: string[]): any[] {
    const db = getDb();
    if (!workspaceIds || workspaceIds.length === 0) {
      return db.prepare('SELECT * FROM customers ORDER BY company_name ASC;').all();
    }
    return db
      .prepare(`SELECT * FROM customers WHERE workspace_id IN (${workspaceIds.map(() => '?').join(', ')}) ORDER BY company_name ASC;`)
      .all(...workspaceIds);
  }

  // ── 2. RFQs & Quotations ─────────────────────────────────────────────────────

  public createRfq(
    input: {
      customerId: string;
      projectId?: string | null;
      componentId?: string | null;
      componentRevision?: string | null;
      contactName?: string | null;
      quantity: number;
      batchSize?: number | null;
      materialId?: string | null;
      tolerancesNotes?: string | null;
      qualityRequirements?: string[];
      requiredDeliveryDate?: string | null;
      technicalNotes?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertCommercialWriter(actor);
    if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
      throw new ResourceValidationError('RFQ quantity must be positive.');
    }
    const db = getDb();
    const cust = db.prepare('SELECT * FROM customers WHERE id = ?;').get(input.customerId) as any;
    if (!cust) throw new ResourceNotFoundError(`Customer "${input.customerId}" not found.`);
    assertWorkspace(cust.workspace_id, actor);

    const id = `rfq-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const rfqNumber = `RFQ-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    db.prepare(
      `INSERT INTO customer_rfqs (
        id, workspace_id, rfq_number, customer_id, project_id, component_id, component_revision,
        contact_name, quantity, batch_size, material_id, tolerances_notes, quality_requirements_json,
        attachments_json, required_delivery_date, technical_notes, status, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 'DRAFT', ?, ?, ?);`
    ).run(
      id,
      cust.workspace_id,
      rfqNumber,
      cust.id,
      input.projectId ?? null,
      input.componentId ?? null,
      input.componentRevision ?? null,
      input.contactName ?? null,
      Math.round(input.quantity),
      input.batchSize ?? Math.round(input.quantity),
      input.materialId ?? null,
      input.tolerancesNotes ?? null,
      JSON.stringify(input.qualityRequirements || []),
      input.requiredDeliveryDate ?? null,
      input.technicalNotes ?? null,
      actor.userId,
      now,
      now
    );

    return db.prepare('SELECT * FROM customer_rfqs WHERE id = ?;').get(id);
  }

  public createQuotation(
    input: {
      rfqId?: string | null;
      customerId: string;
      projectId?: string | null;
      componentId?: string | null;
      componentRevision?: string | null;
      countryCode?: string;
      currency?: string;
      markupPct?: number;
      unitPrice?: number | null;
      validityDate?: string | null;
      assumptions?: string[];
      exclusions?: string[];
    },
    actor: ResourceActor
  ): any {
    assertCommercialWriter(actor);
    const db = getDb();
    const cust = db.prepare('SELECT * FROM customers WHERE id = ?;').get(input.customerId) as any;
    if (!cust) throw new ResourceNotFoundError(`Customer "${input.customerId}" not found.`);
    assertWorkspace(cust.workspace_id, actor);

    const rfq = input.rfqId ? (db.prepare('SELECT * FROM customer_rfqs WHERE id = ?;').get(input.rfqId) as any) : null;
    const qty = rfq?.quantity || 1;
    const projectId = input.projectId || rfq?.project_id || null;
    const materialId = rfq?.material_id || null;

    let costEstimateId: string | null = null;
    let derivedUnitPrice = input.unitPrice ?? null;
    const assumptions = [...(input.assumptions || [])];

    if (projectId && derivedUnitPrice == null) {
      const est = costIntelligenceService.estimateComponentCost({
        workspaceId: cust.workspace_id,
        workspaceIds: actor.workspaceIds,
        projectId,
        componentId: input.componentId || rfq?.component_id || null,
        materialId,
        countryCode: input.countryCode || 'US',
        targetCurrency: input.currency || 'USD',
        quantity: qty,
        partMassKg: 4.0,
        stockMassKg: 5.0,
        cycleTimeMinPerPart: 12,
        setupTimeMin: 45,
        actorUserId: actor.userId,
      });
      costEstimateId = est.estimateId;
      if (est.isComplete && est.totals.perUnitCost != null) {
        const margin = 1 + Math.max(0, input.markupPct ?? 20) / 100;
        derivedUnitPrice = Math.round(est.totals.perUnitCost * margin * 100) / 100;
        assumptions.push(`Derived from cost estimate ${est.estimateId} with ${input.markupPct ?? 20}% margin.`);
      } else {
        assumptions.push(`Cost estimate incomplete (${est.missingRates.join(', ')}); unit price awaits commercial entry.`);
      }
    }

    const totalPrice = derivedUnitPrice != null ? Math.round(derivedUnitPrice * qty * 100) / 100 : null;
    const id = `qt-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const revCount = input.rfqId
      ? (db.prepare('SELECT COUNT(*) as c FROM customer_quotations WHERE rfq_id = ?;').get(input.rfqId) as { c: number }).c
      : 0;
    const quoteNumber = `QT-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    db.prepare(
      `INSERT INTO customer_quotations (
        id, workspace_id, quote_number, revision, rfq_id, customer_id, project_id,
        component_id, component_revision, cost_estimate_id, unit_price, total_price,
        currency, validity_date, assumptions_json, exclusions_json, status, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?);`
    ).run(
      id,
      cust.workspace_id,
      quoteNumber,
      revCount + 1,
      input.rfqId ?? null,
      cust.id,
      projectId,
      input.componentId || rfq?.component_id || null,
      input.componentRevision || rfq?.component_revision || null,
      costEstimateId,
      derivedUnitPrice,
      totalPrice,
      (input.currency || 'USD').toUpperCase(),
      input.validityDate ?? null,
      JSON.stringify(assumptions),
      JSON.stringify(input.exclusions || []),
      actor.userId,
      now
    );

    return db.prepare('SELECT * FROM customer_quotations WHERE id = ?;').get(id);
  }

  public approveQuotation(quotationId: string, status: 'QUOTED' | 'ACCEPTED', actor: ResourceActor): any {
    assertCommercialWriter(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot approve or accept customer quotations.');
    }
    const db = getDb();
    const q = db.prepare('SELECT * FROM customer_quotations WHERE id = ?;').get(quotationId) as any;
    if (!q) throw new ResourceNotFoundError(`Quotation "${quotationId}" not found.`);
    assertWorkspace(q.workspace_id, actor);
    if (q.unit_price == null || q.total_price == null) {
      throw new ResourceValidationError('Cannot approve quotation with missing unitPrice / totalPrice.');
    }
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE customer_quotations SET status = ?, approved_by = ?, approved_at = ? WHERE id = ?;'
    ).run(status, actor.userId, now, quotationId);
    return db.prepare('SELECT * FROM customer_quotations WHERE id = ?;').get(quotationId);
  }

  // ── 3. Sales Orders ──────────────────────────────────────────────────────────

  public createSalesOrder(
    input: {
      customerId: string;
      quotationId?: string | null;
      projectId?: string | null;
      componentId?: string | null;
      componentRevision?: string | null;
      quantity: number;
      unitPrice?: number | null;
      currency?: string;
      requiredDeliveryDate?: string | null;
      notes?: string | null;
      idempotencyKey?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertCommercialWriter(actor);
    if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
      throw new ResourceValidationError('Sales order quantity must be positive.');
    }
    const db = getDb();
    if (input.idempotencyKey) {
      const dup = db.prepare('SELECT * FROM sales_orders WHERE idempotency_key = ?;').get(input.idempotencyKey);
      if (dup) return dup;
    }

    const cust = db.prepare('SELECT * FROM customers WHERE id = ?;').get(input.customerId) as any;
    if (!cust) throw new ResourceNotFoundError(`Customer "${input.customerId}" not found.`);
    assertWorkspace(cust.workspace_id, actor);

    const quote = input.quotationId
      ? (db.prepare('SELECT * FROM customer_quotations WHERE id = ?;').get(input.quotationId) as any)
      : null;

    const unitPrice = input.unitPrice ?? quote?.unit_price ?? null;
    const qty = Math.round(input.quantity);
    const totalPrice = unitPrice != null ? Math.round(unitPrice * qty * 100) / 100 : null;
    const id = `so-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const orderNumber = `SO-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    db.prepare(
      `INSERT INTO sales_orders (
        id, workspace_id, order_number, customer_id, quotation_id, project_id,
        component_id, component_revision, quantity, fulfilled_quantity, unit_price, total_price,
        currency, required_delivery_date, status, optimistic_version, idempotency_key, notes,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'DRAFT', 1, ?, ?, ?, ?, ?);`
    ).run(
      id,
      cust.workspace_id,
      orderNumber,
      cust.id,
      input.quotationId ?? null,
      input.projectId || quote?.project_id || null,
      input.componentId || quote?.component_id || null,
      input.componentRevision || quote?.component_revision || null,
      qty,
      unitPrice,
      totalPrice,
      (input.currency || quote?.currency || 'USD').toUpperCase(),
      input.requiredDeliveryDate ?? null,
      input.idempotencyKey ?? null,
      input.notes ?? null,
      actor.userId,
      now,
      now
    );

    return db.prepare('SELECT * FROM sales_orders WHERE id = ?;').get(id);
  }

  public transitionSalesOrderStatus(
    orderId: string,
    input: { newStatus: SalesOrderStatus; expectedVersion?: number },
    actor: ResourceActor
  ): any {
    assertCommercialWriter(actor);
    const db = getDb();
    const order = db.prepare('SELECT * FROM sales_orders WHERE id = ?;').get(orderId) as any;
    if (!order) throw new ResourceNotFoundError(`Sales order "${orderId}" not found.`);
    assertWorkspace(order.workspace_id, actor);

    if (input.expectedVersion != null && Number(order.optimistic_version) !== input.expectedVersion) {
      throw new ResourceConflictError(`Sales order concurrency conflict: expected v${input.expectedVersion}, actual v${order.optimistic_version}.`);
    }

    const current = order.status as SalesOrderStatus;
    const allowed = VALID_SO_TRANSITIONS[current] || [];
    if (!allowed.includes(input.newStatus)) {
      throw new ResourceValidationError(`Invalid sales order transition: ${current} -> ${input.newStatus}.`);
    }

    if (input.newStatus === 'CONFIRMED' && actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot confirm a sales order without human approval.');
    }

    const now = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare(
        `UPDATE sales_orders
         SET status = ?,
             confirmed_by = CASE WHEN ? = 'CONFIRMED' THEN ? ELSE confirmed_by END,
             confirmed_at = CASE WHEN ? = 'CONFIRMED' THEN ? ELSE confirmed_at END,
             optimistic_version = optimistic_version + 1,
             updated_at = ?
         WHERE id = ?;`
      ).run(input.newStatus, input.newStatus, actor.userId, input.newStatus, now, now, orderId);

      recordAuditEvent({
        userId: actor.userId,
        projectId: order.project_id ?? undefined,
        actionType: `SALES_ORDER_${input.newStatus}`,
        entityType: 'sales_order',
        entityId: orderId,
        actionSummary: `Sales Order ${order.order_number}: ${current} -> ${input.newStatus}`,
        metadata: { workspaceId: order.workspace_id },
      });
    });

    return db.prepare('SELECT * FROM sales_orders WHERE id = ?;').get(orderId);
  }

  public getSalesOrderById(orderId: string, workspaceIds?: string[]): any {
    const db = getDb();
    const so = db.prepare('SELECT * FROM sales_orders WHERE id = ?;').get(orderId) as any;
    if (!so) throw new ResourceNotFoundError(`Sales order "${orderId}" not found.`);
    if (workspaceIds && !workspaceIds.includes(so.workspace_id) && so.workspace_id !== 'ws-default') {
      throw new ResourceForbiddenError('Cross-workspace sales order access denied.');
    }
    return so;
  }
}

export const commercialOrderService = new CommercialOrderService();
