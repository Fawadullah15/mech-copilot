import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { registerUser, loginWithPassword } from '../services/authService.js';
import { manufacturingResourceService } from '../services/manufacturingResourceService.js';
import { commercialOrderService } from '../services/supplyChain/commercialOrderService.js';
import { procurementAndMrpService } from '../services/supplyChain/procurementAndMrpService.js';
import { fulfillmentAndPerformanceService } from '../services/supplyChain/fulfillmentAndPerformanceService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Prompt 17: Supply Chain, Inventory, Procurement & Order Fulfillment System', () => {
  let server: Server;
  const PORT = 3034;
  const BASE_URL = `http://localhost:${PORT}`;
  let ownerToken = '';
  let viewerToken = '';

  async function api(method: string, route: string, token: string, body?: any) {
    const res = await fetch(`${BASE_URL}${route}`, {
      method,
      headers: {
        ...authHeaders(token),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // plain text
    }
    return { status: res.status, body: parsed };
  }

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetDatabase();
    const owner = ensureTestOwnerSession();
    ownerToken = owner.token;

    const viewerReg = registerUser({
      email: 'p17-viewer@mech.test',
      name: 'P17 Viewer',
      password: 'ViewerPassword!123',
      role: 'viewer',
    });
    if (viewerReg) {
      viewerToken = loginWithPassword('p17-viewer@mech.test', 'ViewerPassword!123').token;
    }
  });

  it('executes complete Customer RFQ -> Quotation -> Sales Order -> MRP -> PO -> GRN -> Inventory -> Production -> Dispatch -> KPIs', async () => {
    const nowIso = new Date().toISOString();
    const projectId = `proj-p17-${Date.now()}`;
    const createProj = await api('POST', '/api/projects', ownerToken, {
      id: projectId,
      name: 'P17 Commercial Shaft Order',
      description: 'End-to-end commercial & fulfillment verification',
      type: 'Power Transmission Shaft',
      status: 'Active',
      progress: 60,
      lastModified: nowIso,
      created: nowIso,
      tags: ['prompt17', 'supply-chain'],
      parameters: {
        diameter: 45,
        length: 320,
        torque: 500,
        force: 2500,
        rpm: 1500,
        materialId: 'aisi-4140',
        safetyFactor: 2.0,
        temperature: 25,
        criterion: 'Von Mises',
      },
    });
    assert.equal(createProj.status, 201);

    // Seed verified US pricing rates
    for (const r of [
      { countryCode: 'US', rateCategory: 'material', itemKey: 'MAT-4140', itemLabel: 'AISI 4140 Bar', currency: 'USD', unit: 'kg', amount: 6.5, verificationStatus: 'verified' },
      { countryCode: 'US', rateCategory: 'machine_turning', itemKey: 'MCH-TURN', itemLabel: 'CNC Lathe Rate', currency: 'USD', unit: 'hour', amount: 85, verificationStatus: 'verified' },
      { countryCode: 'US', rateCategory: 'labor_operator', itemKey: 'LAB-OP', itemLabel: 'CNC Operator', currency: 'USD', unit: 'hour', amount: 32, verificationStatus: 'verified' },
    ]) {
      assert.equal((await api('POST', '/api/resources/pricing/rates', ownerToken, r)).status, 201);
    }

    // 1. Customer, RFQ, Quotation & Sales Order
    const custRes = await api('POST', '/api/supply-chain/customers', ownerToken, {
      companyName: 'Apex Drivetrain Corp',
      industry: 'Industrial Power Transmission',
      paymentTerms: 'Net 30',
    });
    assert.equal(custRes.status, 201);
    const customerId = custRes.body.id;

    // Viewer blocked from customer creation
    assert.equal((await api('POST', '/api/supply-chain/customers', viewerToken, { companyName: 'Blocked' })).status, 403);

    const rfqRes = await api('POST', '/api/supply-chain/rfqs', ownerToken, {
      customerId,
      projectId,
      materialId: 'aisi-4140',
      quantity: 10,
      requiredDeliveryDate: '2026-12-30',
    });
    assert.equal(rfqRes.status, 201);

    const quoteRes = await api('POST', '/api/supply-chain/quotations', ownerToken, {
      rfqId: rfqRes.body.id,
      customerId,
      projectId,
      countryCode: 'US',
      markupPct: 25,
    });
    assert.equal(quoteRes.status, 201);
    assert.ok(quoteRes.body.unit_price > 0);
    assert.ok(quoteRes.body.total_price > 0);

    // Copilot cannot approve quotation or confirm sales order
    assert.throws(() => commercialOrderService.approveQuotation(quoteRes.body.id, 'ACCEPTED', { userId: 'copilot-agent', role: 'engineer' }), /cannot approve/i);
    assert.equal((await api('POST', `/api/supply-chain/quotations/${quoteRes.body.id}/approve`, ownerToken, { status: 'ACCEPTED' })).status, 200);

    const soRes = await api('POST', '/api/supply-chain/sales-orders', ownerToken, {
      customerId,
      quotationId: quoteRes.body.id,
      projectId,
      quantity: 10,
      requiredDeliveryDate: '2026-12-30',
    });
    assert.equal(soRes.status, 201);
    const salesOrderId = soRes.body.id;

    assert.throws(() => commercialOrderService.transitionSalesOrderStatus(salesOrderId, { newStatus: 'CONFIRMED' }, { userId: 'copilot-agent', role: 'engineer' }), /cannot confirm/i);
    assert.equal((await api('POST', `/api/supply-chain/sales-orders/${salesOrderId}/transition`, ownerToken, { newStatus: 'CONFIRMED' })).status, 200);

    // 2. MRP Shortage Detection -> Requisition -> Supplier -> PO -> Goods Receipt & Incoming QC
    const mrpBefore = await api('POST', '/api/supply-chain/mrp/calculate', ownerToken, {
      materialId: 'aisi-4140',
      requiredQty: 50,
      unit: 'kg',
    });
    assert.equal(mrpBefore.status, 200);
    assert.equal(mrpBefore.body.shortageQty, 50);

    const prRes = await api('POST', '/api/supply-chain/requisitions', ownerToken, {
      materialId: 'aisi-4140',
      itemDescription: 'AISI 4140 Cold Drawn Bar 50mm',
      quantity: 60,
      unit: 'kg',
      salesOrderId,
    });
    assert.equal(prRes.status, 201);
    assert.equal((await api('POST', `/api/supply-chain/requisitions/${prRes.body.id}/approve`, ownerToken, {})).status, 200);

    const supRes = await api('POST', '/api/supply-chain/suppliers', ownerToken, {
      companyName: 'ThyssenKrupp Steel Supply',
      materialCategories: ['Alloy Steel'],
      status: 'APPROVED',
      defaultLeadTimeDays: 5,
    });
    assert.equal(supRes.status, 201);
    const supplierId = supRes.body.id;

    const sqRes = await api('POST', '/api/supply-chain/supplier-quotations', ownerToken, {
      supplierId,
      materialId: 'aisi-4140',
      itemDescription: 'AISI 4140 Bar',
      unitPrice: 6.2,
      unit: 'kg',
    });
    assert.equal(sqRes.status, 201);
    assert.throws(() => procurementAndMrpService.acceptSupplierQuotation(sqRes.body.id, { userId: 'copilot-agent', role: 'engineer' }), /cannot accept/i);
    assert.equal((await api('POST', `/api/supply-chain/supplier-quotations/${sqRes.body.id}/accept`, ownerToken, {})).status, 200);

    const poRes = await api('POST', '/api/supply-chain/purchase-orders', ownerToken, {
      supplierId,
      requisitionId: prRes.body.id,
      supplierQuotationId: sqRes.body.id,
      items: [{ materialId: 'aisi-4140', description: 'AISI 4140 Bar', quantity: 60, unit: 'kg', unitPrice: 6.2 }],
      freightAmount: 45,
    });
    assert.equal(poRes.status, 201);
    assert.throws(() => procurementAndMrpService.approvePurchaseOrder(poRes.body.id, undefined, { userId: 'copilot-agent', role: 'engineer' }), /cannot approve/i);
    assert.equal((await api('POST', `/api/supply-chain/purchase-orders/${poRes.body.id}/approve`, ownerToken, {})).status, 200);

    const whRes = await api('POST', '/api/supply-chain/warehouses', ownerToken, {
      warehouseCode: 'WH-MAIN',
      name: 'Main Factory Warehouse',
    });
    assert.equal(whRes.status, 201);
    const locRes = await api('POST', '/api/supply-chain/storage-locations', ownerToken, {
      warehouseId: whRes.body.id,
      locationCode: 'A-01-BIN1',
      locationType: 'STORAGE',
    });
    assert.equal(locRes.status, 201);

    // Goods Receipt & Incoming Inspection (55 accepted, 5 rejected/quarantined)
    const grnRes = await api('POST', '/api/supply-chain/goods-receipts', ownerToken, {
      purchaseOrderId: poRes.body.id,
      supplierDeliveryNote: 'SDN-9910',
      receivedQty: 60,
      materialId: 'aisi-4140',
      gradeSpecification: 'AISI 4140 QT',
      heatNumber: 'HT-P17-4401',
      certificateRef: 'EN10204-3.1-4401',
      storageLocationId: locRes.body.id,
    });
    assert.equal(grnRes.status, 201);

    const inspRes = await api('POST', `/api/supply-chain/goods-receipts/${grnRes.body.id}/inspect`, ownerToken, {
      acceptedQty: 55,
      rejectedQty: 5,
      inspectionStatus: 'PARTIALLY_ACCEPTED',
      warehouseId: whRes.body.id,
    });
    assert.equal(inspRes.status, 200);
    const rawInvId = inspRes.body.inventoryItemId;

    // MRP now sees 55 kg available -> zero shortage for 50 kg requirement!
    const mrpAfter = await api('POST', '/api/supply-chain/mrp/calculate', ownerToken, {
      materialId: 'aisi-4140',
      requiredQty: 50,
      unit: 'kg',
    });
    assert.equal(mrpAfter.body.shortageQty, 0);
    assert.equal(mrpAfter.body.materialReadyForIssue, true);

    // Reserve 50 kg, issue 50 kg to production, prevent negative stock
    assert.equal((await api('POST', '/api/supply-chain/inventory/reservations', ownerToken, { inventoryItemId: rawInvId, salesOrderId, quantity: 50 })).status, 201);
    assert.equal((await api('POST', '/api/supply-chain/inventory/movements', ownerToken, { inventoryItemId: rawInvId, movementType: 'ISSUE_TO_PRODUCTION', quantity: 50, reason: 'Issued to shop floor' })).status, 201);
    assert.equal((await api('POST', '/api/supply-chain/inventory/movements', ownerToken, { inventoryItemId: rawInvId, movementType: 'ISSUE_TO_PRODUCTION', quantity: 20, reason: 'Attempt over-issue' })).status, 400);

    // Cycle count reconciliation
    const ccRes = await api('POST', '/api/supply-chain/inventory/cycle-counts', ownerToken, {
      inventoryItemId: rawInvId,
      countedQty: 5,
      reason: 'Cycle count verification',
      autoReconcile: true,
    });
    assert.equal(ccRes.status, 201);
    assert.equal(ccRes.body.variance_qty, 0);

    // 3. Manufacturing Job -> Quality Pass -> Finished Goods -> Dispatch -> Delivery Acceptance -> KPIs
    const machines = manufacturingResourceService.listMachines({ workspaceIds: ['ws-default'] });
    const jobRes = await api('POST', '/api/production/jobs', ownerToken, {
      projectId,
      machineId: machines[0].id,
      materialId: 'aisi-4140',
      batchQuantity: 10,
    });
    assert.equal(jobRes.status, 201);
    const jobId = jobRes.body.id;

    // Uninspected finished goods must NOT be dispatchable
    const uninspectedFg = await api('POST', '/api/supply-chain/finished-goods', ownerToken, {
      jobId,
      salesOrderId,
      quantity: 10,
      warehouseId: whRes.body.id,
    });
    assert.equal(uninspectedFg.status, 201);
    assert.equal(uninspectedFg.body.quality_status, 'PENDING_INSPECTION');

    const blockedDisp = await api('POST', '/api/supply-chain/dispatches', ownerToken, {
      salesOrderId,
      finishedGoodsReceiptId: uninspectedFg.body.id,
      dispatchedQty: 10,
    });
    assert.equal(blockedDisp.status, 400);

    // Record passing final inspection -> receive cleared FG -> dispatch -> confirm delivery
    assert.equal((await api('POST', '/api/production/quality/inspections', ownerToken, {
      jobId,
      inspectionType: 'FINAL',
      characteristicName: 'OD Ø45',
      nominalValue: 45.0,
      tolerancePlus: 0.02,
      toleranceMinus: 0.02,
      measuredValue: 45.005,
      instrumentCalibrationStatus: 'VALID',
    })).status, 201);

    const clearedFg = await api('POST', '/api/supply-chain/finished-goods', ownerToken, {
      jobId,
      salesOrderId,
      quantity: 10,
      warehouseId: whRes.body.id,
    });
    assert.equal(clearedFg.status, 201);
    assert.equal(clearedFg.body.quality_status, 'CLEARED');

    // Copilot cannot dispatch customer orders
    assert.throws(() => fulfillmentAndPerformanceService.dispatchSalesOrder({ salesOrderId, finishedGoodsReceiptId: clearedFg.body.id, dispatchedQty: 10 }, { userId: 'copilot-agent', role: 'engineer' }), /cannot authorize/i);

    const dispRes = await api('POST', '/api/supply-chain/dispatches', ownerToken, {
      salesOrderId,
      finishedGoodsReceiptId: clearedFg.body.id,
      dispatchedQty: 10,
      carrier: 'DHL Freight',
    });
    assert.equal(dispRes.status, 201);

    const delivRes = await api('POST', `/api/supply-chain/dispatches/${dispRes.body.id}/confirm-delivery`, ownerToken, {
      accepted: true,
      notes: 'Received in full by customer QC',
    });
    assert.equal(delivRes.status, 200);
    assert.equal(delivRes.body.status, 'ACCEPTED');

    const soFinal = await api('GET', `/api/supply-chain/sales-orders/${salesOrderId}`, ownerToken);
    assert.equal(soFinal.body.status, 'COMPLETED');
    assert.equal(soFinal.body.fulfilled_quantity, 10);

    // Supplier & Fulfillment KPIs
    const supPerf = await api('GET', `/api/supply-chain/suppliers/${supplierId}/performance`, ownerToken);
    assert.equal(supPerf.status, 200);
    assert.equal(supPerf.body.status, 'MEASURED');
    assert.equal(supPerf.body.certificateCompletenessPct, 100);

    const ordPerf = await api('GET', `/api/supply-chain/sales-orders/${salesOrderId}/performance`, ownerToken);
    assert.equal(ordPerf.status, 200);
    assert.equal(ordPerf.body.fulfillmentRatePct, 100);

    // 4. Copilot NL Supply Chain Queries
    for (const content of [
      'Check stock availability and material shortages for this shaft',
      'Prepare a customer quotation',
      'Create a purchase requisition for 30 kg steel',
    ]) {
      const chatRes = await api('POST', '/api/chat', ownerToken, {
        projectId,
        provider: 'offline',
        messages: [{ role: 'user', content }],
      });
      assert.equal(chatRes.status, 200);
      assert.ok(Array.isArray(chatRes.body.toolsUsed) && chatRes.body.toolsUsed.length >= 1, `Expected tool for: ${content}`);
    }
  });
});
