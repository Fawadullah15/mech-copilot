import React, { useState } from 'react';
import { ShoppingCart, CheckCircle2, Truck } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { supplyChainApi } from '../services/supplyChainApi';
import { PageHeader } from '../components/ui/PageHeader';
import { StatusPill } from '../components/ui/StatusPill';

export default function ProcurementPage() {
  const { authUser } = useApp();
  const canEdit = ['owner', 'administrator', 'engineer'].includes(String(authUser?.role || '').toLowerCase());

  const [supplierName, setSupplierName] = useState('ThyssenKrupp Materials');
  const [supplier, setSupplier] = useState<any | null>(null);
  const [matId, setMatId] = useState('aisi-4140');
  const [reqQty, setReqQty] = useState(60);
  const [unitPrice, setUnitPrice] = useState(6.2);
  const [requisition, setRequisition] = useState<any | null>(null);
  const [po, setPo] = useState<any | null>(null);
  const [grn, setGrn] = useState<any | null>(null);
  const [heatNumber, setHeatNumber] = useState('HT-2026-001');
  const [certRef, setCertRef] = useState('EN10204-3.1');
  const [supPerf, setSupPerf] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleRegisterSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const s = await supplyChainApi.createSupplier({
        companyName: supplierName,
        materialCategories: ['Alloy Steel'],
        status: 'APPROVED',
      });
      setSupplier(s);
      setFeedback(`Supplier "${s.company_name}" registered (${s.supplier_code}).`);
    } catch (err: any) {
      setError(err?.message || 'Failed to register supplier');
    }
  };

  const handleCreateRequisition = async () => {
    setError(null);
    try {
      const pr = await supplyChainApi.createRequisition({
        materialId: matId,
        itemDescription: `${matId} Bar Stock`,
        quantity: reqQty,
        unit: 'kg',
      });
      const approved = await supplyChainApi.approveRequisition(pr.id);
      setRequisition(approved);
      setFeedback(`Purchase requisition ${approved.pr_number} created & approved.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to create requisition');
    }
  };

  const handleCreatePo = async () => {
    if (!supplier) {
      setError('Register or select a supplier first.');
      return;
    }
    setError(null);
    try {
      const created = await supplyChainApi.createPurchaseOrder({
        supplierId: supplier.id,
        requisitionId: requisition?.id || null,
        items: [{ materialId: matId, description: `${matId} Bar Stock`, quantity: reqQty, unit: 'kg', unitPrice }],
      });
      const issued = await supplyChainApi.approvePurchaseOrder(created.id);
      setPo(issued);
      setFeedback(`Purchase Order ${issued.po_number} approved & issued (${issued.currency} ${issued.total_amount}).`);
    } catch (err: any) {
      setError(err?.message || 'Failed to create PO');
    }
  };

  const handleReceiveAndInspect = async () => {
    if (!po) return;
    setError(null);
    try {
      const receipt = await supplyChainApi.receiveGoods({
        purchaseOrderId: po.id,
        receivedQty: reqQty,
        materialId: matId,
        gradeSpecification: matId.toUpperCase(),
        heatNumber,
        certificateRef: certRef,
      });
      const inspected = await supplyChainApi.inspectGoodsReceipt(receipt.id, {
        acceptedQty: reqQty,
        rejectedQty: 0,
        inspectionStatus: 'ACCEPTED',
      });
      setGrn(inspected.goodsReceipt);
      setSupPerf(await supplyChainApi.getSupplierPerformance(supplier.id));
      setFeedback(`GRN ${receipt.grn_number} inspected & accepted into material batch + inventory ledger.`);
    } catch (err: any) {
      setError(err?.message || 'Goods receiving failed');
    }
  };

  return (
    <div className="p-4 lg:p-6 max-w-[1600px] mx-auto space-y-4">
      <PageHeader
        eyebrow="Supplier Purchasing & Goods Receiving"
        title="Procurement & Incoming QC"
        subtitle="Manage suppliers, purchase requisitions, approved purchase orders, goods receipts, and incoming quality inspection."
      />

      {error && <div className="px-3 py-2 rounded border border-rose-200 bg-rose-50 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="px-3 py-2 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">{feedback}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Step 1: Supplier & Requisition */}
        <div className="bg-white border border-slate-200 rounded-md p-4 space-y-3">
          <div className="flex items-center gap-2">
            <ShoppingCart size={15} className="text-blue-600" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-800">1. Supplier & Purchase Requisition</h2>
          </div>
          {canEdit && (
            <form onSubmit={handleRegisterSupplier} className="flex flex-wrap items-end gap-2">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[10px] font-mono text-slate-500">Supplier Company</label>
                <input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} className="w-full h-8 px-2 border border-slate-200 rounded text-xs" required />
              </div>
              <button type="submit" className="h-8 px-3 rounded bg-slate-900 text-white text-xs font-medium hover:bg-slate-800">
                Register Supplier
              </button>
            </form>
          )}
          {supplier && (
            <div className="p-2.5 rounded border border-slate-200 bg-slate-50 text-xs flex items-center justify-between">
              <span className="font-mono font-semibold">{supplier.supplier_code} — {supplier.company_name}</span>
              <StatusPill status={supplier.status} />
            </div>
          )}
          {canEdit && (
            <div className="grid grid-cols-3 gap-2 items-end pt-2 border-t border-slate-100">
              <div>
                <label className="block text-[10px] font-mono text-slate-500">Material ID</label>
                <input value={matId} onChange={(e) => setMatId(e.target.value)} className="w-full h-8 px-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
              <div>
                <label className="block text-[10px] font-mono text-slate-500">Qty (kg)</label>
                <input type="number" min={1} value={reqQty} onChange={(e) => setReqQty(Number(e.target.value))} className="w-full h-8 px-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
              <button onClick={handleCreateRequisition} className="h-8 px-3 rounded border border-slate-200 text-xs font-medium hover:bg-slate-50">
                Create & Approve PR
              </button>
            </div>
          )}
          {requisition && (
            <div className="p-2.5 rounded border border-slate-200 bg-slate-50 text-xs flex items-center justify-between">
              <span className="font-mono">{requisition.pr_number} · {requisition.quantity} {requisition.unit}</span>
              <StatusPill status={requisition.status} />
            </div>
          )}
        </div>

        {/* Step 2: Purchase Order & Goods Receiving */}
        <div className="bg-white border border-slate-200 rounded-md p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Truck size={15} className="text-blue-600" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-800">2. Purchase Order & Incoming QC</h2>
          </div>
          {canEdit && (
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label className="block text-[10px] font-mono text-slate-500">Agreed Unit Price (USD)</label>
                <input type="number" step="0.1" value={unitPrice} onChange={(e) => setUnitPrice(Number(e.target.value))} className="h-8 w-36 px-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
              <button onClick={handleCreatePo} className="h-8 px-3 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 inline-flex items-center gap-1">
                <CheckCircle2 size={13} /> Issue Purchase Order
              </button>
            </div>
          )}
          {po && (
            <div className="p-2.5 rounded border border-slate-200 bg-slate-50 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold">{po.po_number} · {po.currency} {po.total_amount}</span>
                <StatusPill status={po.status} />
              </div>
              {canEdit && po.status !== 'RECEIVED' && (
                <div className="grid grid-cols-3 gap-2 items-end pt-2 border-t border-slate-200">
                  <div>
                    <label className="block text-[10px] font-mono text-slate-500">Heat #</label>
                    <input value={heatNumber} onChange={(e) => setHeatNumber(e.target.value)} className="w-full h-7 px-2 border border-slate-200 rounded text-xs font-mono bg-white" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-mono text-slate-500">Cert Ref</label>
                    <input value={certRef} onChange={(e) => setCertRef(e.target.value)} className="w-full h-7 px-2 border border-slate-200 rounded text-xs font-mono bg-white" />
                  </div>
                  <button onClick={handleReceiveAndInspect} className="h-7 px-2.5 rounded bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-700">
                    Receive & Accept QC
                  </button>
                </div>
              )}
            </div>
          )}
          {grn && (
            <div className="p-2.5 rounded border border-emerald-200 bg-emerald-50 text-xs flex items-center justify-between">
              <span className="font-mono">{grn.grn_number} · Accepted: {grn.accepted_qty}</span>
              <StatusPill status={grn.inspection_status} />
            </div>
          )}
          {supPerf && (
            <div className="p-2.5 rounded border border-slate-200 text-xs font-mono">
              Supplier KPI ({supPerf.sampleSizeReceipts} receipts): Acceptance {supPerf.acceptanceRatePct}% · Certs {supPerf.certificateCompletenessPct}%
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
