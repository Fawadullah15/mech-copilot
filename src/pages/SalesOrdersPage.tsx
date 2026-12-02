import React, { useEffect, useState } from 'react';
import { Briefcase, Plus, CheckCircle2, RefreshCw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { supplyChainApi } from '../services/supplyChainApi';
import { PageHeader } from '../components/ui/PageHeader';
import { DataTable, DataTableColumn } from '../components/ui/DataTable';
import { StatusPill } from '../components/ui/StatusPill';

export default function SalesOrdersPage() {
  const { authUser, activeProject } = useApp();
  const canEdit = ['owner', 'administrator', 'engineer'].includes(String(authUser?.role || '').toLowerCase());

  const [customers, setCustomers] = useState<any[]>([]);
  const [selectedCustId, setSelectedCustId] = useState('');
  const [companyName, setCompanyName] = useState('Apex Drivetrain Corp');
  const [rfqQty, setRfqQty] = useState(10);
  const [rfq, setRfq] = useState<any | null>(null);
  const [quote, setQuote] = useState<any | null>(null);
  const [salesOrder, setSalesOrder] = useState<any | null>(null);
  const [orderPerf, setOrderPerf] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadCustomers = async () => {
    setError(null);
    try {
      const res = await supplyChainApi.listCustomers();
      setCustomers(res.customers || []);
      if (!selectedCustId && res.customers?.length > 0) {
        setSelectedCustId(res.customers[0].id);
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load customers');
    }
  };

  useEffect(() => {
    loadCustomers();
  }, []);

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const c = await supplyChainApi.createCustomer({ companyName, paymentTerms: 'Net 30' });
      setFeedback(`Customer ${c.company_name} (${c.customer_code}) added.`);
      setSelectedCustId(c.id);
      await loadCustomers();
    } catch (err: any) {
      setError(err?.message || 'Failed to create customer');
    }
  };

  const handleCreateRfqAndQuote = async () => {
    if (!selectedCustId) {
      setError('Select or create a customer first.');
      return;
    }
    setError(null);
    try {
      const r = await supplyChainApi.createRfq({
        customerId: selectedCustId,
        projectId: activeProject?.id || null,
        materialId: activeProject?.parameters?.materialId || 'aisi-4140',
        quantity: rfqQty,
      });
      setRfq(r);
      const q = await supplyChainApi.createQuotation({
        rfqId: r.id,
        customerId: selectedCustId,
        projectId: activeProject?.id || null,
        countryCode: 'US',
        markupPct: 25,
      });
      setQuote(q);
      setFeedback(`Created ${r.rfq_number} and draft quotation ${q.quote_number}.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to create RFQ/quotation');
    }
  };

  const handleApproveAndCreateOrder = async () => {
    if (!quote) return;
    setError(null);
    try {
      const acc = await supplyChainApi.approveQuotation(quote.id, 'ACCEPTED');
      setQuote(acc);
      const so = await supplyChainApi.createSalesOrder({
        customerId: acc.customer_id,
        quotationId: acc.id,
        projectId: acc.project_id,
        quantity: rfq?.quantity || rfqQty,
      });
      const confirmed = await supplyChainApi.transitionSalesOrder(so.id, 'CONFIRMED');
      setSalesOrder(confirmed);
      setOrderPerf(await supplyChainApi.getOrderPerformance(confirmed.id));
      setFeedback(`Sales Order ${confirmed.order_number} confirmed.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to confirm sales order');
    }
  };

  const custCols: DataTableColumn<any>[] = [
    { key: 'customer_code', header: 'Code', render: (r) => <span className="font-mono font-semibold text-slate-900">{r.customer_code}</span> },
    { key: 'company_name', header: 'Company', render: (r) => <span className="font-medium text-slate-800">{r.company_name}</span> },
    { key: 'payment_terms', header: 'Terms', render: (r) => <span className="text-xs text-slate-600">{r.payment_terms || '—'}</span> },
    { key: 'status', header: 'Status', render: (r) => <StatusPill status={r.status} /> },
  ];

  return (
    <div className="p-4 lg:p-6 max-w-[1600px] mx-auto space-y-4">
      <PageHeader
        eyebrow="Commercial Demand & Fulfillment"
        title="Sales, RFQs & Customer Orders"
        subtitle="Manage customer directory, RFQs linked to engineering revisions, cost-backed quotations, sales orders, and fulfillment progress."
        actions={
          <button onClick={loadCustomers} className="h-8 px-3 rounded border border-slate-200 bg-white text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1">
            <RefreshCw size={13} /> Refresh
          </button>
        }
      />

      {error && <div className="px-3 py-2 rounded border border-rose-200 bg-rose-50 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="px-3 py-2 rounded border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">{feedback}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-6 space-y-3">
          {canEdit && (
            <form onSubmit={handleCreateCustomer} className="bg-white border border-slate-200 rounded-md p-3 flex items-end gap-2">
              <div className="flex-1">
                <label className="block text-[10px] font-mono text-slate-500">Customer Company Name</label>
                <input value={companyName} onChange={(e) => setCompanyName(e.target.value)} className="w-full h-8 px-2 border border-slate-200 rounded text-xs" required />
              </div>
              <button type="submit" className="h-8 px-3 rounded bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 inline-flex items-center gap-1">
                <Plus size={12} /> Add Customer
              </button>
            </form>
          )}
          <DataTable
            rows={customers}
            columns={custCols}
            rowKey={(r) => r.id}
            selectedKey={selectedCustId}
            onRowClick={(r) => setSelectedCustId(r.id)}
            searchPlaceholder="Search customer code or name..."
            emptyTitle="No customers registered"
            emptyDescription="Add a customer record to initiate RFQs and sales orders."
          />
        </div>

        <div className="xl:col-span-6 bg-white border border-slate-200 rounded-md p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Briefcase size={15} className="text-blue-600" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-800">RFQ → Quotation → Confirmed Sales Order</h2>
          </div>

          {canEdit && (
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label className="block text-[10px] font-mono text-slate-500">Requested Quantity</label>
                <input type="number" min={1} value={rfqQty} onChange={(e) => setRfqQty(Number(e.target.value))} className="h-8 w-28 px-2 border border-slate-200 rounded text-xs font-mono" />
              </div>
              <button onClick={handleCreateRfqAndQuote} className="h-8 px-3 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700">
                Create RFQ & Draft Quote
              </button>
            </div>
          )}

          {quote && (
            <div className="p-3 rounded border border-slate-200 bg-slate-50 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold">{quote.quote_number} (Rev {quote.revision})</span>
                <StatusPill status={quote.status} />
              </div>
              <div className="font-mono text-[11px] text-slate-600">
                Unit Price: {quote.unit_price != null ? `${quote.currency} ${quote.unit_price}` : 'INCOMPLETE RATES'} · Total: {quote.total_price != null ? `${quote.currency} ${quote.total_price}` : 'INCOMPLETE'}
              </div>
              {canEdit && quote.status === 'DRAFT' && quote.unit_price != null && (
                <button onClick={handleApproveAndCreateOrder} className="h-7 px-3 rounded bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-700 inline-flex items-center gap-1">
                  <CheckCircle2 size={12} /> Accept Quote & Confirm Sales Order
                </button>
              )}
            </div>
          )}

          {salesOrder && (
            <div className="p-3 rounded border border-emerald-200 bg-emerald-50/70 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-slate-900">{salesOrder.order_number}</span>
                <StatusPill status={salesOrder.status} />
              </div>
              <div className="font-mono text-[11px] text-slate-700">
                Fulfilled: {salesOrder.fulfilled_quantity} / {salesOrder.quantity} ({orderPerf?.fulfillmentRatePct ?? 0}%)
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
