import { API_BASE_URL, authorizedFetch } from './authApi';

async function parseJson<T>(res: Response, label: string): Promise<T> {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) throw new Error('Backend API unreachable');
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as any).error || `${label} (HTTP ${res.status})`);
  return body as T;
}

export const supplyChainApi = {
  listCustomers: async () => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/customers`);
    return parseJson<{ count: number; customers: any[] }>(res, 'Failed to list customers');
  },
  createCustomer: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create customer');
  },
  createRfq: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/rfqs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create RFQ');
  },
  createQuotation: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/quotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create quotation');
  },
  approveQuotation: async (id: string, status: 'QUOTED' | 'ACCEPTED') => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/quotations/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    return parseJson<any>(res, 'Failed to approve quotation');
  },
  createSalesOrder: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/sales-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create sales order');
  },
  getSalesOrder: async (id: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/sales-orders/${encodeURIComponent(id)}`);
    return parseJson<any>(res, 'Failed to load sales order');
  },
  transitionSalesOrder: async (id: string, newStatus: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/sales-orders/${encodeURIComponent(id)}/transition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newStatus }),
    });
    return parseJson<any>(res, 'Failed to update sales order status');
  },
  createSupplier: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/suppliers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create supplier');
  },
  createRequisition: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/requisitions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create purchase requisition');
  },
  approveRequisition: async (id: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/requisitions/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    return parseJson<any>(res, 'Failed to approve requisition');
  },
  createPurchaseOrder: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/purchase-orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create purchase order');
  },
  approvePurchaseOrder: async (id: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/purchase-orders/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    return parseJson<any>(res, 'Failed to approve purchase order');
  },
  receiveGoods: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/goods-receipts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to receive goods');
  },
  inspectGoodsReceipt: async (grnId: string, payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/goods-receipts/${encodeURIComponent(grnId)}/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to inspect goods receipt');
  },
  listInventory: async (category?: string) => {
    const qs = category ? `?category=${encodeURIComponent(category)}` : '';
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/inventory${qs}`);
    return parseJson<{ count: number; items: any[] }>(res, 'Failed to load inventory');
  },
  createWarehouse: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/warehouses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create warehouse');
  },
  createInventoryItem: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/inventory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to create inventory item');
  },
  recordMovement: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/inventory/movements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to record inventory movement');
  },
  reserveStock: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/inventory/reservations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to reserve stock');
  },
  recordCycleCount: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/inventory/cycle-counts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to record cycle count');
  },
  calculateMrp: async (payload: { materialId: string; requiredQty: number; unit?: string; safetyStockQty?: number }) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/mrp/calculate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to calculate MRP');
  },
  receiveFinishedGoods: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/finished-goods`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to receive finished goods');
  },
  dispatchOrder: async (payload: Record<string, any>) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/dispatches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseJson<any>(res, 'Failed to dispatch sales order');
  },
  confirmDelivery: async (dispatchId: string, accepted: boolean, notes?: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/dispatches/${encodeURIComponent(dispatchId)}/confirm-delivery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accepted, notes }),
    });
    return parseJson<any>(res, 'Failed to confirm delivery');
  },
  getSupplierPerformance: async (supplierId: string) => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/suppliers/${encodeURIComponent(supplierId)}/performance`);
    return parseJson<any>(res, 'Failed to load supplier performance');
  },
  getOrderPerformance: async (orderId: string, countryCode = 'US') => {
    const res = await authorizedFetch(`${API_BASE_URL}/api/supply-chain/sales-orders/${encodeURIComponent(orderId)}/performance?countryCode=${encodeURIComponent(countryCode)}`);
    return parseJson<any>(res, 'Failed to load order performance');
  },
};
