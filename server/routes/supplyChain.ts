import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/auth.js';
import { ResourceError, type ResourceActor } from '../services/manufacturingResourceService.js';
import { commercialOrderService } from '../services/supplyChain/commercialOrderService.js';
import { inventoryLedgerService } from '../services/supplyChain/inventoryLedgerService.js';
import { procurementAndMrpService } from '../services/supplyChain/procurementAndMrpService.js';
import { fulfillmentAndPerformanceService } from '../services/supplyChain/fulfillmentAndPerformanceService.js';

export const supplyChainRouter = Router();

function getActor(req: Request): ResourceActor {
  const user = req.authUser!;
  return {
    userId: user.id,
    role: user.role,
    workspaceId: user.workspaceIds?.[0] || 'ws-default',
    workspaceIds: user.workspaceIds || ['ws-default'],
  };
}

function handleErr(res: Response, err: unknown): void {
  if (err instanceof ResourceError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error' });
}

function wrap(fn: (req: Request, res: Response) => void | Promise<void>) {
  return (req: Request, res: Response): void => {
    try {
      const r = fn(req, res);
      if (r && typeof r.catch === 'function') r.catch((e) => handleErr(res, e));
    } catch (e) {
      handleErr(res, e);
    }
  };
}

const requireWriter = requireRole(['owner', 'administrator', 'engineer']);

// ── Customers, RFQs, Quotations & Sales Orders ───────────────────────────────
supplyChainRouter.get('/customers', wrap((req, res) => {
  const rows = commercialOrderService.listCustomers(getActor(req).workspaceIds);
  res.json({ count: rows.length, customers: rows });
}));

supplyChainRouter.post('/customers', requireWriter, wrap((req, res) => {
  res.status(201).json(commercialOrderService.createCustomer(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/rfqs', requireWriter, wrap((req, res) => {
  res.status(201).json(commercialOrderService.createRfq(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/quotations', requireWriter, wrap((req, res) => {
  res.status(201).json(commercialOrderService.createQuotation(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/quotations/:id/approve', requireWriter, wrap((req, res) => {
  const status = req.body?.status === 'ACCEPTED' ? 'ACCEPTED' : 'QUOTED';
  res.json(commercialOrderService.approveQuotation(String(req.params.id), status, getActor(req)));
}));

supplyChainRouter.post('/sales-orders', requireWriter, wrap((req, res) => {
  res.status(201).json(commercialOrderService.createSalesOrder(req.body || {}, getActor(req)));
}));

supplyChainRouter.get('/sales-orders/:id', wrap((req, res) => {
  res.json(commercialOrderService.getSalesOrderById(String(req.params.id), getActor(req).workspaceIds));
}));

supplyChainRouter.post('/sales-orders/:id/transition', requireWriter, wrap((req, res) => {
  res.json(commercialOrderService.transitionSalesOrderStatus(String(req.params.id), req.body || {}, getActor(req)));
}));

// ── Suppliers, Requisitions, Purchase Orders & Goods Receiving ───────────────
supplyChainRouter.post('/suppliers', requireWriter, wrap((req, res) => {
  res.status(201).json(procurementAndMrpService.createSupplier(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/supplier-quotations', requireWriter, wrap((req, res) => {
  res.status(201).json(procurementAndMrpService.recordSupplierQuotation(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/supplier-quotations/:id/accept', requireWriter, wrap((req, res) => {
  res.json(procurementAndMrpService.acceptSupplierQuotation(String(req.params.id), getActor(req)));
}));

supplyChainRouter.post('/requisitions', requireWriter, wrap((req, res) => {
  res.status(201).json(procurementAndMrpService.createRequisition(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/requisitions/:id/approve', requireWriter, wrap((req, res) => {
  res.json(procurementAndMrpService.approveRequisition(String(req.params.id), getActor(req)));
}));

supplyChainRouter.post('/purchase-orders', requireWriter, wrap((req, res) => {
  res.status(201).json(procurementAndMrpService.createPurchaseOrder(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/purchase-orders/:id/approve', requireWriter, wrap((req, res) => {
  res.json(procurementAndMrpService.approvePurchaseOrder(String(req.params.id), req.body?.expectedVersion, getActor(req)));
}));

supplyChainRouter.post('/goods-receipts', requireWriter, wrap((req, res) => {
  res.status(201).json(procurementAndMrpService.receiveGoods(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/goods-receipts/:id/inspect', requireWriter, wrap((req, res) => {
  res.json(procurementAndMrpService.completeIncomingInspection(String(req.params.id), req.body || {}, getActor(req)));
}));

// ── Warehouses, Inventory Ledger, Reservations, Cycle Counts & MRP ───────────
supplyChainRouter.post('/warehouses', requireWriter, wrap((req, res) => {
  res.status(201).json(inventoryLedgerService.createWarehouse(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/storage-locations', requireWriter, wrap((req, res) => {
  res.status(201).json(inventoryLedgerService.createStorageLocation(req.body || {}, getActor(req)));
}));

supplyChainRouter.get('/inventory', wrap((req, res) => {
  const items = inventoryLedgerService.listInventoryItems({
    workspaceIds: getActor(req).workspaceIds,
    category: typeof req.query.category === 'string' ? req.query.category : undefined,
    sku: typeof req.query.sku === 'string' ? req.query.sku : undefined,
  });
  res.json({ count: items.length, items });
}));

supplyChainRouter.post('/inventory', requireWriter, wrap((req, res) => {
  res.status(201).json(inventoryLedgerService.createInventoryItem(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/inventory/movements', requireWriter, wrap((req, res) => {
  res.status(201).json(inventoryLedgerService.recordMovement(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/inventory/reservations', requireWriter, wrap((req, res) => {
  res.status(201).json(inventoryLedgerService.reserveStock(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/inventory/cycle-counts', requireWriter, wrap((req, res) => {
  res.status(201).json(inventoryLedgerService.recordCycleCount(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/mrp/calculate', wrap((req, res) => {
  res.json(
    procurementAndMrpService.calculateMaterialRequirements({
      ...(req.body || {}),
      workspaceIds: getActor(req).workspaceIds,
    })
  );
}));

// ── Finished Goods, Dispatch, Delivery & Performance KPIs ────────────────────
supplyChainRouter.post('/finished-goods', requireWriter, wrap((req, res) => {
  res.status(201).json(fulfillmentAndPerformanceService.receiveFinishedGoodsFromJob(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/dispatches', requireWriter, wrap((req, res) => {
  res.status(201).json(fulfillmentAndPerformanceService.dispatchSalesOrder(req.body || {}, getActor(req)));
}));

supplyChainRouter.post('/dispatches/:id/confirm-delivery', requireWriter, wrap((req, res) => {
  res.json(fulfillmentAndPerformanceService.confirmDelivery(String(req.params.id), req.body || {}, getActor(req)));
}));

supplyChainRouter.get('/suppliers/:id/performance', wrap((req, res) => {
  res.json(fulfillmentAndPerformanceService.getSupplierPerformance(String(req.params.id), getActor(req).workspaceIds));
}));

supplyChainRouter.get('/sales-orders/:id/performance', wrap((req, res) => {
  const cc = typeof req.query.countryCode === 'string' ? req.query.countryCode : 'US';
  res.json(fulfillmentAndPerformanceService.evaluateOrderFulfillmentAndCost(String(req.params.id), cc, getActor(req).workspaceIds));
}));
