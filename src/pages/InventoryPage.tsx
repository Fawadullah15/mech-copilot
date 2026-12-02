import React, { useEffect, useState } from 'react';
import { Package, Plus, RefreshCw, Calculator } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { supplyChainApi } from '../services/supplyChainApi';
import { PageHeader } from '../components/ui/PageHeader';
import { DataTable, DataTableColumn } from '../components/ui/DataTable';
import { StatusPill } from '../components/ui/StatusPill';

export default function InventoryPage() {
  const { authUser, activeProject } = useApp();
  const canEdit = ['owner', 'administrator', 'engineer'].includes(String(authUser?.role || '').toLowerCase());

  const [items, setItems] = useState<any[]>([]);
  const [selectedItem, setSelectedItem] = useState<any | null>(null);
  const [mrpMatId, setMrpMatId] = useState(activeProject?.parameters?.materialId || 'aisi-4140');
  const [mrpQty, setMrpQty] = useState(50);
  const [mrpResult, setMrpResult] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [newSku, setNewSku] = useState('MAT-4140-BAR');
  const [newDesc, setNewDesc] = useState('AISI 4140 Round Bar 50mm');
  const [newCat, setNewCat] = useState('RAW_MATERIAL');
  const [receiptQty, setReceiptQty] = useState(25);
  const [cycleQty, setCycleQty] = useState(25);

  const loadInventory = async () => {
    setError(null);
    try {
      const res = await supplyChainApi.listInventory();
      setItems(res.items || []);
      if (res.items?.length > 0 && !selectedItem) setSelectedItem(res.items[0]);
    } catch (e: any) {
      setError(e?.message || 'Failed to load inventory ledger');
    }
  };

  useEffect(() => {
    loadInventory();
  }, []);

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await supplyChainApi.createInventoryItem({
        sku: newSku,
        category: newCat,
        description: newDesc,
        unit: 'kg',
        catalogEntityId: mrpMatId,
      });
      setFeedback(`Created inventory item ${created.sku}.`);
      await loadInventory();
      setSelectedItem(created);
    } catch (err: any) {
      setError(err?.message || 'Failed to create inventory item');
    }
  };

  const handleMovement = async (type: 'GOODS_RECEIPT' | 'ISSUE_TO_PRODUCTION') => {
    if (!selectedItem) return;
    setError(null);
    try {
      await supplyChainApi.recordMovement({
        inventoryItemId: selectedItem.id,
        movementType: type,
        quantity: receiptQty,
        reason: `${type} recorded via Inventory Workstation`,
      });
      setFeedback(`Recorded ${type} (${receiptQty} ${selectedItem.unit}) on ${selectedItem.sku}.`);
      await loadInventory();
    } catch (err: any) {
      setError(err?.message || 'Movement rejected');
    }
  };

  const handleCycleCount = async () => {
    if (!selectedItem) return;
    setError(null);
    try {
      const cc = await supplyChainApi.recordCycleCount({
        inventoryItemId: selectedItem.id,
        countedQty: cycleQty,
        reason: 'Workstation cycle count verification',
        autoReconcile: true,
      });
      setFeedback(`Cycle count recorded: variance ${cc.variance_qty} ${selectedItem.unit}.`);
      await loadInventory();
    } catch (err: any) {
      setError(err?.message || 'Cycle count failed');
    }
  };

  const handleRunMrp = async () => {
    setError(null);
    try {
      const res = await supplyChainApi.calculateMrp({ materialId: mrpMatId, requiredQty: mrpQty, unit: 'kg' });
      setMrpResult(res);
    } catch (err: any) {
      setError(err?.message || 'MRP calculation failed');
    }
  };

  const cols: DataTableColumn<any>[] = [
    { key: 'sku', header: 'SKU', sortValue: (r) => r.sku, render: (r) => <span className="font-mono font-semibold text-slate-900">{r.sku}</span> },
    { key: 'category', header: 'Category', render: (r) => <StatusPill status={r.category} /> },
    { key: 'description', header: 'Description', render: (r) => <span className="text-slate-700">{r.description}</span> },
    { key: 'available_qty', header: 'Available', align: 'right', sortValue: (r) => r.available_qty, render: (r) => <span className="font-mono font-semibold text-emerald-700">{r.available_qty} {r.unit}</span> },
    { key: 'reserved_qty', header: 'Reserved', align: 'right', render: (r) => <span className="font-mono text-amber-700">{r.reserved_qty}</span> },
    { key: 'quarantined_qty', header: 'Quarantine', align: 'right', render: (r) => <span className="font-mono text-rose-700">{r.quarantined_qty}</span> },
  ];

  return (
    <div className="p-4 lg:p-6 max-w-[1600px] mx-auto space-y-4">
      <PageHeader
        eyebrow="Warehouse, Stock Ledger & MRP"
        title="Materials & Inventory"
        subtitle="Immutable movement-backed inventory ledger, reservations, cycle counts, quarantine isolation, and material requirements planning."
        actions={
          <button onClick={loadInventory} className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1">
            <RefreshCw size={13} /> Refresh
          </button>
        }
      />

      {error && <div className="px-3 py-2 rounded border border-rose-200 bg-rose-50 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="px-3 py-2 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">{feedback}</div>}

      {/* MRP Quick Calculator */}
      <div className="bg-white border border-slate-200 rounded-md p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Calculator size={15} className="text-blue-600" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-800">Material Requirements Planning (MRP)</h2>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="block text-[10px] font-mono text-slate-500">Material ID</label>
            <input value={mrpMatId} onChange={(e) => setMrpMatId(e.target.value)} className="h-8 px-2.5 border border-slate-200 rounded text-xs font-mono" />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-slate-500">Required Qty (kg)</label>
            <input type="number" min={1} value={mrpQty} onChange={(e) => setMrpQty(Number(e.target.value))} className="h-8 w-28 px-2.5 border border-slate-200 rounded text-xs font-mono" />
          </div>
          <button onClick={handleRunMrp} className="h-8 px-3 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700">
            Calculate Shortage
          </button>
        </div>
        {mrpResult && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 p-2.5 rounded border border-slate-200 bg-slate-50 text-xs font-mono">
            <div>Available: {mrpResult.availableStockQty} kg</div>
            <div>Reserved: {mrpResult.reservedStockQty} kg</div>
            <div>On Open POs: {mrpResult.incomingOpenPurchaseOrderQty} kg</div>
            <div className={mrpResult.shortageQty > 0 ? 'text-rose-700 font-semibold' : 'text-emerald-700 font-semibold'}>
              Shortage: {mrpResult.shortageQty} kg
            </div>
            <div>Ready: {mrpResult.materialReadyForIssue ? 'YES' : 'NO'}</div>
          </div>
        )}
      </div>

      {canEdit && (
        <form onSubmit={handleCreateItem} className="bg-white border border-slate-200 rounded-md p-3 flex flex-wrap items-end gap-2">
          <div>
            <label className="block text-[10px] font-mono text-slate-500">SKU</label>
            <input value={newSku} onChange={(e) => setNewSku(e.target.value)} className="h-8 px-2 border border-slate-200 rounded text-xs font-mono" required />
          </div>
          <div>
            <label className="block text-[10px] font-mono text-slate-500">Category</label>
            <select value={newCat} onChange={(e) => setNewCat(e.target.value)} className="h-8 px-2 border border-slate-200 rounded text-xs bg-white">
              <option value="RAW_MATERIAL">RAW_MATERIAL</option>
              <option value="PURCHASED_COMPONENT">PURCHASED_COMPONENT</option>
              <option value="CUTTING_TOOL">CUTTING_TOOL</option>
              <option value="WIP">WIP</option>
              <option value="FINISHED_GOODS">FINISHED_GOODS</option>
            </select>
          </div>
          <div className="flex-1 min-w-[200px]">
            <label className="block text-[10px] font-mono text-slate-500">Description</label>
            <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} className="w-full h-8 px-2 border border-slate-200 rounded text-xs" required />
          </div>
          <button type="submit" className="h-8 px-3 rounded bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 inline-flex items-center gap-1">
            <Plus size={12} /> Register SKU
          </button>
        </form>
      )}

      <DataTable
        rows={items}
        columns={cols}
        rowKey={(r) => r.id}
        selectedKey={selectedItem?.id}
        onRowClick={setSelectedItem}
        searchPlaceholder="Search SKU, category, description..."
        emptyTitle="No inventory items registered"
        emptyDescription="Register SKUs or complete incoming PO goods receipts to populate inventory."
      />

      {selectedItem && canEdit && (
        <div className="bg-white border border-slate-200 rounded-md p-4 flex flex-wrap items-end gap-3">
          <div className="flex items-center gap-2 mr-auto">
            <Package size={16} className="text-blue-600" />
            <span className="font-mono font-semibold text-xs text-slate-900">{selectedItem.sku}</span>
            <span className="text-xs text-slate-500">({selectedItem.available_qty} {selectedItem.unit} available)</span>
          </div>
          <div>
            <label className="block text-[10px] font-mono text-slate-500">Movement Qty</label>
            <input type="number" min={1} value={receiptQty} onChange={(e) => setReceiptQty(Number(e.target.value))} className="h-8 w-24 px-2 border border-slate-200 rounded text-xs font-mono" />
          </div>
          <button onClick={() => handleMovement('GOODS_RECEIPT')} className="h-8 px-3 rounded bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700">
            + Receive Stock
          </button>
          <button onClick={() => handleMovement('ISSUE_TO_PRODUCTION')} className="h-8 px-3 rounded border border-slate-200 text-xs font-medium hover:bg-slate-50">
            Issue to Production
          </button>
          <div>
            <label className="block text-[10px] font-mono text-slate-500">Cycle Count</label>
            <input type="number" min={0} value={cycleQty} onChange={(e) => setCycleQty(Number(e.target.value))} className="h-8 w-24 px-2 border border-slate-200 rounded text-xs font-mono" />
          </div>
          <button onClick={handleCycleCount} className="h-8 px-3 rounded border border-slate-200 text-xs font-medium hover:bg-slate-50">
            Record Count
          </button>
        </div>
      )}
    </div>
  );
}
