import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 021: Supply Chain, Inventory, Procurement & Order Fulfillment System (Prompt 17)
 */
export function migration021_supply_chain_and_fulfillment(database: DatabaseSync): void {
  database.exec(`
    -- 1. Customers, RFQs, Quotations & Sales Orders
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      company_name TEXT NOT NULL,
      customer_code TEXT NOT NULL,
      industry TEXT,
      classification TEXT,
      billing_address TEXT,
      delivery_address TEXT,
      payment_terms TEXT,
      contacts_json TEXT NOT NULL DEFAULT '[]',
      requirements_notes TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cust_ws ON customers(workspace_id, status);

    CREATE TABLE IF NOT EXISTS customer_rfqs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      rfq_number TEXT NOT NULL UNIQUE,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      project_id TEXT,
      component_id TEXT,
      component_revision TEXT,
      contact_name TEXT,
      quantity INTEGER NOT NULL,
      batch_size INTEGER,
      material_id TEXT,
      tolerances_notes TEXT,
      quality_requirements_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      required_delivery_date TEXT,
      technical_notes TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customer_quotations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      quote_number TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      rfq_id TEXT REFERENCES customer_rfqs(id) ON DELETE SET NULL,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      project_id TEXT,
      component_id TEXT,
      component_revision TEXT,
      cost_estimate_id TEXT,
      unit_price REAL,
      total_price REAL,
      currency TEXT NOT NULL DEFAULT 'USD',
      validity_date TEXT,
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      exclusions_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'DRAFT',
      approved_by TEXT,
      approved_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sales_orders (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      order_number TEXT NOT NULL UNIQUE,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      quotation_id TEXT REFERENCES customer_quotations(id) ON DELETE SET NULL,
      project_id TEXT,
      component_id TEXT,
      component_revision TEXT,
      quantity INTEGER NOT NULL,
      fulfilled_quantity INTEGER NOT NULL DEFAULT 0,
      unit_price REAL,
      total_price REAL,
      currency TEXT NOT NULL DEFAULT 'USD',
      required_delivery_date TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      confirmed_by TEXT,
      confirmed_at TEXT,
      optimistic_version INTEGER NOT NULL DEFAULT 1,
      idempotency_key TEXT,
      notes TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_so_idemp ON sales_orders(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_so_ws_status ON sales_orders(workspace_id, status);

    -- 2. Suppliers, Quotations, Requisitions, Purchase Orders & Receiving
    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      supplier_code TEXT NOT NULL,
      company_name TEXT NOT NULL,
      material_categories_json TEXT NOT NULL DEFAULT '[]',
      certifications_json TEXT NOT NULL DEFAULT '[]',
      contacts_json TEXT NOT NULL DEFAULT '[]',
      payment_terms TEXT,
      currency TEXT NOT NULL DEFAULT 'USD',
      default_lead_time_days INTEGER,
      status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
      reviewed_by TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sup_ws ON suppliers(workspace_id, status);

    CREATE TABLE IF NOT EXISTS supplier_quotations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      material_id TEXT,
      item_description TEXT NOT NULL,
      unit_price REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      unit TEXT NOT NULL DEFAULT 'kg',
      lead_time_days INTEGER,
      valid_until TEXT,
      status TEXT NOT NULL DEFAULT 'QUOTED',
      accepted_by TEXT,
      accepted_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_requisitions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      pr_number TEXT NOT NULL UNIQUE,
      item_type TEXT NOT NULL DEFAULT 'material',
      material_id TEXT,
      item_description TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit TEXT NOT NULL DEFAULT 'kg',
      required_date TEXT,
      job_id TEXT,
      sales_order_id TEXT,
      priority TEXT NOT NULL DEFAULT 'NORMAL',
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      approved_by TEXT,
      approved_at TEXT,
      requested_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      po_number TEXT NOT NULL UNIQUE,
      revision INTEGER NOT NULL DEFAULT 1,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      requisition_id TEXT REFERENCES purchase_requisitions(id) ON DELETE SET NULL,
      supplier_quotation_id TEXT REFERENCES supplier_quotations(id) ON DELETE SET NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      payment_terms TEXT,
      expected_delivery_date TEXT,
      items_json TEXT NOT NULL DEFAULT '[]',
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      freight_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      approved_by TEXT,
      approved_at TEXT,
      optimistic_version INTEGER NOT NULL DEFAULT 1,
      idempotency_key TEXT,
      notes TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_po_idemp ON purchase_orders(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_po_ws_status ON purchase_orders(workspace_id, status);

    -- 3. Warehouses, Locations, Inventory Items, Immutable Movement Ledger, Reservations & Cycle Counts
    CREATE TABLE IF NOT EXISTS warehouses (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      warehouse_code TEXT NOT NULL,
      name TEXT NOT NULL,
      warehouse_type TEXT NOT NULL DEFAULT 'MAIN',
      address TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS storage_locations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      warehouse_id TEXT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
      location_code TEXT NOT NULL,
      location_type TEXT NOT NULL DEFAULT 'STORAGE',
      bin_label TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      sku TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'kg',
      catalog_entity_id TEXT,
      material_batch_id TEXT,
      warehouse_id TEXT REFERENCES warehouses(id) ON DELETE SET NULL,
      storage_location_id TEXT REFERENCES storage_locations(id) ON DELETE SET NULL,
      available_qty REAL NOT NULL DEFAULT 0,
      reserved_qty REAL NOT NULL DEFAULT 0,
      allocated_qty REAL NOT NULL DEFAULT 0,
      quarantined_qty REAL NOT NULL DEFAULT 0,
      min_stock_level REAL NOT NULL DEFAULT 0,
      reorder_threshold REAL NOT NULL DEFAULT 0,
      valuation_method TEXT NOT NULL DEFAULT 'WEIGHTED_AVERAGE',
      unit_cost REAL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_inv_ws_cat ON inventory_items(workspace_id, category, sku);

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit TEXT NOT NULL,
      source_location TEXT,
      destination_location TEXT,
      reference_type TEXT,
      reference_id TEXT,
      reason TEXT NOT NULL,
      performed_by TEXT NOT NULL,
      idempotency_key TEXT,
      created_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_im_idemp ON inventory_movements(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_im_item ON inventory_movements(inventory_item_id, created_at);

    CREATE TABLE IF NOT EXISTS stock_reservations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      sales_order_id TEXT,
      job_id TEXT,
      quantity REAL NOT NULL,
      unit TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cycle_counts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      expected_qty REAL NOT NULL,
      counted_qty REAL NOT NULL,
      variance_qty REAL NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'RECORDED',
      counted_by TEXT NOT NULL,
      approved_by TEXT,
      created_at TEXT NOT NULL
    );

    -- 4. Goods Receipts (linked to PO, Material Batch & Storage Location)
    CREATE TABLE IF NOT EXISTS goods_receipts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      grn_number TEXT NOT NULL UNIQUE,
      purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      supplier_delivery_note TEXT,
      received_qty REAL NOT NULL,
      damaged_qty REAL NOT NULL DEFAULT 0,
      short_qty REAL NOT NULL DEFAULT 0,
      accepted_qty REAL NOT NULL DEFAULT 0,
      rejected_qty REAL NOT NULL DEFAULT 0,
      material_id TEXT,
      grade_specification TEXT,
      heat_number TEXT,
      certificate_ref TEXT,
      material_batch_id TEXT,
      storage_location_id TEXT,
      inspection_status TEXT NOT NULL DEFAULT 'PENDING_INSPECTION',
      inspected_by TEXT,
      received_by TEXT NOT NULL,
      received_at TEXT NOT NULL,
      idempotency_key TEXT,
      notes TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_grn_idemp ON goods_receipts(idempotency_key) WHERE idempotency_key IS NOT NULL;

    -- 5. Finished Goods & Customer Fulfillment Dispatches
    CREATE TABLE IF NOT EXISTS finished_goods_receipts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      job_id TEXT NOT NULL,
      sales_order_id TEXT,
      component_id TEXT,
      component_revision TEXT,
      inventory_item_id TEXT REFERENCES inventory_items(id) ON DELETE SET NULL,
      quantity INTEGER NOT NULL,
      quality_status TEXT NOT NULL DEFAULT 'PENDING_INSPECTION',
      batch_or_serial TEXT,
      warehouse_id TEXT,
      received_by TEXT NOT NULL,
      received_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS order_dispatches (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      dispatch_number TEXT NOT NULL UNIQUE,
      sales_order_id TEXT NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      finished_goods_receipt_id TEXT REFERENCES finished_goods_receipts(id) ON DELETE SET NULL,
      dispatched_qty INTEGER NOT NULL,
      picking_list_ref TEXT,
      packing_note TEXT,
      delivery_note TEXT,
      carrier TEXT,
      status TEXT NOT NULL DEFAULT 'DISPATCHED',
      dispatched_by TEXT NOT NULL,
      dispatched_at TEXT NOT NULL,
      delivered_at TEXT,
      customer_acceptance_notes TEXT,
      idempotency_key TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_od_idemp ON order_dispatches(idempotency_key) WHERE idempotency_key IS NOT NULL;
  `);
}
