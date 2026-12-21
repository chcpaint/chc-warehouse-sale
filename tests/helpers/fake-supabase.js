/**
 * tests/helpers/fake-supabase.js
 *
 * A small in-memory stand-in for the supabase-js query builder, covering the
 * operations the inventory routes actually use. It exists so the HTTP layer —
 * routing, auth guards, validation, status codes — can be tested without a
 * database or network.
 *
 * It deliberately reproduces two behaviours the real client has that the routes
 * depend on:
 *   - the inventory_levels / stock_movements relationship (a movement updates
 *     on_hand and stamps on_hand_after, exactly as the DB trigger does)
 *   - the unique constraints that make upserts idempotent
 */

function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

/**
 * Columns the real tables actually have, for the tables whose inserts are built
 * by hand in route code.
 *
 * This exists because of a bug that reached a commit: an insert added
 * `orders.needs_pricing`, a column that does not exist. Every test passed —
 * the fake happily stored the unknown key — and it would have 500'd every
 * order in production. A stub that accepts more than the database does is worse
 * than no stub, because it converts a certain failure into a confident pass.
 *
 * Only tables worth guarding are listed; an unlisted table is not checked.
 * Kept in sync by hand with migrations/.
 */
const KNOWN_COLUMNS = {
    // Migration 067.
    scan_exceptions: new Set([
        'id', 'company_id', 'location_id', 'code', 'code_canonical', 'reason', 'context', 'context_ref',
        'intended_movement', 'suggested_product_id', 'suggested_library_id', 'suggested_label',
        'attempts', 'qty', 'note', 'actor_label', 'first_seen_at', 'last_seen_at', 'status', 'resolution',
        'resolved_product_id', 'stock_movement_id', 'resolved_by', 'resolved_by_label', 'resolved_at',
        'created_at', 'updated_at'
    ]),
    // Kept in step with the live orders table. This list is what caught
    // `needs_pricing` before it shipped, and it is what caught
    // `placed_by_user_id` arriving without the fake being updated — so when a
    // migration adds a column, add it here in the same change.
    orders: new Set([
        'id', 'company_id', 'order_number', 'contact_name', 'contact_email', 'contact_phone',
        'company_name', 'location', 'items', 'subtotal', 'tax', 'tax_rate', 'total',
        'notes', 'status', 'status_history', 'created_at', 'updated_at',
        'po_number', 'location_id',
        'payment_status', 'payment_provider', 'payment_intent_id', 'amount_paid', 'paid_at',
        'invoice_path', 'invoice_filename', 'invoice_uploaded_at', 'invoice_uploaded_by',
        // Migration 055: the follow-up invoice for a partial shipment's backorder.
        'followup_invoice_due', 'followup_invoice_items', 'followup_invoice_path', 'followup_invoice_filename',
        'followup_invoice_uploaded_at', 'followup_invoice_uploaded_by',
        'followup_invoice_waived_at', 'followup_invoice_waived_by', 'followup_invoice_waived_note',
        // Migration 074: separate PPG and Sundries invoices.
        'invoice_group', 'split_invoice_group', 'split_invoice_path', 'split_invoice_filename',
        'split_invoice_uploaded_at', 'split_invoice_uploaded_by',
        'closed_at', 'closed_by',
        'po_source', 'po_normalized', 'placed_by_user_id',
        // Migration 066: set by trigger from the company.
        'distributor_id',
        // Added by migration 025 for order attribution. They were missing here
        // until a demo run hit PUT /orders/:id/status and the guard refused the
        // write — which is the guard doing its job, but it should have been
        // caught by a test instead of by a demo.
        'handled_by', 'handled_by_name', 'handled_at',
        // The flat delivery fee on an order under $300 — see utils/delivery-fee.js.
        'delivery_fee',
        // Added by migration 047: itemised fee rules + fuel surcharge.
        'fuel_surcharge', 'fee_lines',
        // Added by migration 038: CHC's simplified-status "Partial Shipment
        // with Backorder" flag on out_on_delivery, a running notes/messages
        // log distinct from the original checkout `notes`, and who adjusted
        // pricing on an order after it was placed, when, and why.
        'is_partial_shipment', 'notes_log', 'price_edited_at', 'price_edited_by', 'price_edit_reason',
        // Added by migration 040: which line(s) are short on a partial
        // shipment, and by how much, so it can match AccountEdge.
        'backorder_items',
        // Added by migration 045: who placed the order, frozen at the time, so
        // the history survives the person's account being deleted.
        'placed_by_name', 'placed_by_email', 'placed_by_group',
        // Migration 071: how a rule-tripping order was approved.
        'approval'
    ]),
    company_po_sequences: new Set([
        'company_id', 'prefix', 'next_number', 'pad_width', 'use_check_digit',
        'created_at', 'updated_at', 'updated_by'
    ]),
    // Added by migration 039: a company-wide message thread not tied to any
    // one order (product-not-in-catalogue requests, a shop closing early).
    company_notes: new Set([
        'id', 'company_id', 'location_id', 'author_type', 'author_name', 'author_email',
        'admin_id', 'text', 'read_at', 'read_by', 'created_at'
    ]),
    stock_movements: new Set([
        'id', 'company_id', 'location_id', 'product_id', 'qty_change', 'movement_type',
        'reason', 'source_doc_type', 'source_doc_id', 'scanned_barcode', 'created_by',
        'created_at', 'actor_type', 'actor_label', 'job_ref', 'on_hand_after',
        // Migration 053: scan-out kiosk.
        'badge_id', 'kiosk_device_id'
    ]),
    kiosk_devices: new Set([
        'id', 'company_id', 'location_id', 'name', 'token_hash', 'token_hint',
        'is_active', 'last_seen_at', 'created_at', 'revoked_at',
        // Migration 054: order-passcode lockout.
        'order_fail_count', 'order_locked_until',
        // Migration 078: per-tablet switches.
        'allow_scan', 'allow_order',
        // Migration 081: receiving at the tablet.
        'allow_receive'
    ]),
    kiosk_order_access: new Set(['company_id', 'passcode_hash', 'changed_at', 'changed_by']),
    kiosk_badges: new Set([
        'id', 'company_id', 'name', 'trade', 'badge_code', 'is_active', 'created_at', 'updated_at'
    ]),
    kit_consumptions: new Set([
        'id', 'company_id', 'location_id', 'kit_id', 'kit_name', 'job_ref', 'multiplier',
        'line_count', 'total_cost', 'actor_label', 'actor_type', 'created_by', 'created_at',
        // Added by migration 044: the itemized lines as actually billed, frozen
        // at consume time, for the billing-backup document.
        'lines_snapshot'
    ]),
    // Migration 051: Insurance Kit Submissions.
    kit_submissions: new Set([
        'id', 'company_id', 'location_id', 'submission_no', 'kit_id', 'kit_name', 'multiplier',
        'ro_number', 'claim_no', 'insurer', 'vehicle', 'vin', 'notes', 'line_count',
        'total_amount', 'subtotal_amount', 'tax_rate', 'tax_amount', 'tax_label', 'lines_snapshot', 'status', 'paid_at', 'voided_at', 'void_reason',
        'created_by_name', 'created_by_user_id', 'created_at', 'updated_at'
    ]),
    order_receipts: new Set([
        'id', 'company_id', 'order_id', 'location_id', 'product_id', 'sku', 'name',
        'quantity_received', 'quantity_ordered', 'unexpected_item', 'scanned_barcode',
        'movement_id', 'actor_label', 'actor_type', 'created_at',
        'exception_type', 'exception_note',
        // Migration 081: the kiosk basket a receipt came from.
        'session_id'
    ]),
    // Migration 069: a manager or admin correcting a count or a delivery.
    inventory_corrections: new Set([
        'id', 'company_id', 'location_id', 'kind', 'count_session_id', 'count_line_id', 'order_id',
        'product_id', 'sku', 'name', 'old_qty', 'new_qty', 'qty_change', 'movement_id', 'reason',
        'actor_type', 'actor_label', 'admin_id', 'created_at'
    ]),
    order_receiving_closures: new Set([
        'id', 'company_id', 'order_id', 'location_id', 'short_lines', 'note', 'closed_by', 'created_at'
    ]),
    scheduler_runs: new Set(['id', 'job', 'run_key', 'detail', 'result', 'started_at', 'finished_at']),
    // Migration 056: monthly brand sales reports.
    brand_report_subscriptions: new Set(['id', 'company_id', 'brand', 'is_enabled', 'created_at']),
    monthly_brand_reports: new Set([
        'id', 'company_id', 'brand', 'period', 'basis', 'source', 'generated_at', 'generated_by',
        'order_count', 'total_qty', 'total_amount', 'data', 'created_at'
    ]),
    products: new Set([
        'id', 'company_id', 'brand', 'name', 'sku', 'description', 'category', 'price',
        'previous_price', 'case_qty', 'unit', 'image_url', 'metadata', 'sort_order',
        'is_active', 'created_at', 'updated_at', 'price_on_request',
        // Migration 071: needs a manager when the staff-items rule is on.
        'requires_approval'
    ]),
    // Migration 072: item requests.
    item_requests: new Set([
        'id', 'request_no', 'company_id', 'location_id', 'status', 'item_name', 'part_number', 'brand', 'quantity',
        'notes', 'photos', 'requested_by_name', 'requested_by_email', 'requested_by_user_id', 'source', 'received_via',
        'entered_by_admin_id', 'entered_by_name', 'product_id', 'staff_note', 'closed_at', 'closed_by_admin_id',
        'closed_by_name', 'customer_notified_at', 'created_at', 'updated_at'
    ]),
    // Migration 071: ordering rules and manager approvals.
    ordering_rules: new Set([
        'id', 'company_id', 'location_id', 'order_limit_on', 'order_limit', 'stock_ceiling_on', 'stock_ceiling',
        'hold_on', 'hold_message', 'staff_items_on', 'updated_at', 'updated_by'
    ]),
    approval_passcodes: new Set([
        'id', 'company_id', 'location_id', 'name', 'passcode_hash', 'is_active', 'created_at', 'created_by',
        'changed_at', 'last_used_at', 'use_count'
    ]),
    approval_lockouts: new Set(['company_id', 'scope_key', 'fail_count', 'locked_until', 'updated_at']),
    order_approvals: new Set([
        'id', 'company_id', 'location_id', 'status', 'request', 'requested_by', 'contact_name', 'contact_email',
        'items', 'subtotal', 'total', 'reasons', 'created_at', 'decided_at', 'decided_by_name',
        'decided_by_passcode', 'decision_reason', 'order_id'
    ]),
    product_barcodes: new Set([
        'id', 'product_id', 'barcode', 'symbology', 'is_primary', 'created_at',
        'label_printed_at', 'source', 'is_internal'
    ]),
    item_library: new Set([
        'id', 'sku', 'sku_key', 'name', 'brand', 'vendor_code', 'barcode', 'unit',
        'case_qty', 'list_price', 'source', 'source_ref', 'imported_at', 'notes',
        // Added by migration 029 so the master file can actually be loaded:
        // the category columns it carries, and barcode_level, which records
        // whether a code identifies one item or a case.
        'category', 'sub_category', 'barcode_level', 'is_active', 'updated_at',
        // Every distributor has its own library (migration 037 column, enforced by utils/library-scope.js).
        'distributor_id'
    ]),
    item_library_imports: new Set([
        'distributor_id',   // migration 066
        'id', 'filename', 'sheet_name', 'source_label', 'rows_in_file', 'created_count',
        'updated_count', 'unchanged_count', 'skipped_count', 'field_changes', 'applied',
        'imported_by', 'created_at', 'notes'
    ]),
    item_library_changes: new Set([
        'distributor_id',   // migration 066
        'id', 'import_id', 'item_id', 'sku_key', 'sku', 'action', 'field',
        'old_value', 'new_value', 'reason', 'created_at'
    ]),
    catalogue_sync_runs: new Set([
        'id', 'scope', 'fields', 'companies_touched', 'products_examined', 'products_changed',
        'field_changes', 'skipped_frozen', 'applied', 'run_by', 'created_at', 'notes'
    ]),
    catalogue_sync_changes: new Set([
        'id', 'run_id', 'company_id', 'product_id', 'sku_key', 'field',
        'old_value', 'new_value', 'reason', 'created_at'
    ]),
    company_catalogue_policy: new Set([
        'company_id', 'push_mode', 'reason', 'updated_at', 'updated_by'
    ]),
    company_catalogue_exclusions: new Set([
        'id', 'company_id', 'brand', 'category', 'sku_key', 'reason', 'created_at', 'created_by'
    ]),
    company_item_aliases: new Set([
        'id', 'company_id', 'alias_sku', 'alias_sku_key', 'alias_name', 'library_sku_key',
        'product_id', 'approved', 'approved_at', 'approved_by', 'source', 'confidence',
        'created_at', 'created_by', 'notes'
    ]),
    item_library_conflicts: new Set([
        'id', 'company_id', 'product_id', 'sku', 'barcode', 'reason',
        'resolved_at', 'resolved_by', 'created_at'
    ]),
    repair_kits: new Set([
        'id', 'company_id', 'name', 'description', 'source', 'sort_order', 'is_active', 'updated_at',
        // Added by migration 044: which master kit this one was cloned from as
        // a brand variant (provenance/display only).
        'parent_kit_id'
    ]),
    kit_items: new Set([
        'id', 'kit_id', 'sku', 'product_id', 'quantity', 'unit', 'sort_order', 'needs_review',
        'ref_unit_price', 'ref_line_total', 'ref_source'
    ]),
    company_kit_access: new Set(['company_id', 'kit_id', 'enabled']),
    kit_product_map: new Set([
        'id', 'company_id', 'kit_item_id', 'product_id', 'quantity', 'is_excluded', 'note',
        'updated_at', 'updated_by',
        // Added by migration 033 for brand-crossover alternatives and per-company pricing.
        'alternative_id', 'unit_price_override'
    ]),
    kit_item_alternatives: new Set([
        'id', 'kit_item_id', 'brand', 'brand_part_number', 'brand_name', 'speed', 'size', 'notes',
        'crossover_reference_id', 'is_active', 'sort_order', 'created_at', 'created_by', 'updated_at'
    ]),
    product_crossover_reference: new Set([
        'id', 'base_brand', 'base_category', 'base_name', 'base_part_number', 'base_speed', 'base_size',
        'alt_brand', 'alt_product_line', 'alt_name', 'alt_part_number', 'alt_speed', 'alt_size',
        'sheet_name', 'source_file', 'imported_at', 'imported_by'
    ]),
    // Added by migration 036 for the ship/receive transfer lifecycle. Kept
    // guarded from here on — the columns above this comment predate that
    // migration and were never checked, which is exactly the kind of gap the
    // comment at the top of this list warns about.
    inventory_transfers: new Set([
        'id', 'company_id', 'from_location_id', 'to_location_id', 'product_id', 'quantity',
        'reason', 'actor_label', 'out_movement_id', 'in_movement_id', 'created_at',
        'status', 'driver_id', 'driver_name', 'received_at', 'received_by',
        'quantity_received', 'cancelled_at', 'cancelled_by'
    ]),
    inventory_drivers: new Set([
        'id', 'company_id', 'name', 'phone', 'is_active', 'created_at'
    ]),
    // Added by migration 037 for the distributor tenancy layer.
    distributors: new Set([
        'id', 'name', 'slug', 'custom_domain', 'logo_url', 'contact_email', 'contact_phone',
        'settings', 'stripe_account_id', 'stripe_connect_status', 'is_active', 'is_default',
        'created_at', 'updated_at',
        // Migration 066: licensing.
        'short_name', 'support_email', 'country', 'licence_plan', 'licence_status', 'licence_term',
        'licence_fee', 'licence_currency', 'licence_started_on', 'licence_renews_on', 'trial_ends_on',
        'max_companies', 'billing_contact_email', 'licence_notes'
    ]),
    admin_users: new Set([
        'id', 'email', 'password_hash', 'name', 'role', 'company_id', 'is_active', 'last_login',
        'created_at', 'updated_at', 'branch_id', 'invite_token', 'invite_expires_at', 'created_by',
        'must_change_password', 'is_branch_manager', 'distributor_id'
    ]),
    // Added by migration 041: multi-branch / multi-company staff assignment,
    // generalizing the single admin_users.branch_id column above.
    admin_user_branches: new Set(['admin_user_id', 'branch_id', 'created_at']),
    admin_user_companies: new Set(['admin_user_id', 'company_id', 'created_at']),
    supplier_branches: new Set(['id', 'name', 'emails', 'city', 'is_active', 'created_at', 'updated_at', 'distributor_id']),   // distributor_id: migration 037
    // Added by migration 020 (customer users) and 045 (groups).
    company_users: new Set([
        'id', 'company_id', 'location_id', 'email', 'name', 'password_hash', 'role', 'is_active',
        'invite_token', 'invite_expires_at', 'invited_by', 'invited_by_type', 'last_login',
        'created_at', 'updated_at', 'group_id',
        // Migration 078: ticked by CHC for the Manage screen.
        'can_manage'
    ]),
    company_user_groups: new Set(['id', 'company_id', 'name', 'created_at', 'updated_at']),
    company_user_logins: new Set([
        'id', 'company_id', 'user_id', 'email', 'name', 'event', 'ip', 'user_agent', 'created_at'
    ]),
    audit_log: new Set(['id', 'admin_id', 'action', 'entity_type', 'entity_id', 'details', 'ip_address', 'created_at']),
    // migration 062: one row per AI call (utils/ai-usage.js)
    ai_usage_log: new Set(['id', 'created_at', 'feature', 'company_id', 'distributor_id', 'location_id', 'actor_type', 'actor_id', 'provider', 'model', 'status', 'error_code', 'input_tokens', 'output_tokens', 'latency_ms', 'request_id', 'input_summary', 'output']),
    // Added by migration 043: the shared storefront cart, one row per
    // (company_id, product_id) -- see that migration for why price is
    // deliberately not a column here.
    cart_items: new Set([
        'id', 'company_id', 'product_id', 'quantity', 'added_by_user_id', 'added_by_name',
        'created_at', 'updated_at',
        // Migration 076: one cart per shop.
        'location_id'
    ]),
    // Migration 077: sign-in lock and remembered devices.
    company_sign_in_guard: new Set([
        'company_id', 'failed_count', 'first_failed_at', 'last_failed_at', 'locked_at', 'unlocked_at', 'unlocked_by', 'updated_at'
    ]),
    company_known_devices: new Set(['id', 'company_id', 'device_hash', 'first_seen_at', 'last_seen_at', 'user_agent', 'ip']),
    company_sign_in_failures: new Set(['id', 'company_id', 'ip', 'user_agent', 'known_device', 'created_at'])
};

function assertKnownColumns(table, payload) {
    const known = KNOWN_COLUMNS[table];
    if (!known) return;
    for (const key of Object.keys(payload || {})) {
        if (!known.has(key)) {
            const e = new Error(
                `column "${key}" of relation "${table}" does not exist ` +
                `(fake-supabase: add it to KNOWN_COLUMNS if a migration added it)`);
            e.code = '42703';
            throw e;
        }
    }
}

/**
 * Deterministic UUID-shaped ids. The routes guard on isValidUUID(), so ids that
 * merely look unique are not enough — they have to be shaped like real ones.
 */
let uuidSeq = 0;
function fakeUuid() {
    const n = (++uuidSeq).toString(16).padStart(12, '0');
    return `aaaaaaaa-bbbb-4ccc-8ddd-${n}`;
}

function matches(row, filters) {
    return filters.every(f => {
        const val = row[f.col];
        switch (f.op) {
            case 'eq':   return String(val) === String(f.val);
            case 'neq':  return String(val) !== String(f.val);
            case 'in':   return f.val.map(String).includes(String(val));
            case 'is':   return f.val === null ? (val === null || val === undefined) : val === f.val;
            case 'gte':  return val >= f.val;
            case 'lte':  return val <= f.val;
            case 'ilike': {
                const rx = new RegExp('^' + String(f.val).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i');
                return rx.test(String(val ?? ''));
            }
            // .or('col.op.val,col.op.val') — PostgREST's compound filter string.
            // Was a no-op ("the routes only use .or() for search narrowing") until
            // a crossover-lookup search relied on it to match either side of a
            // brand-alternative row, and the fake happily returned every row
            // regardless of the query — the same shape of gap .not() was fixed
            // for below. `f.row` carries the full row (not the single-column
            // stand-in the other cases get) so each sub-condition can read its
            // own column.
            case 'or': {
                const conds = String(f.raw || '').split(',').map(s => s.trim()).filter(Boolean);
                return conds.some(c => {
                    const [col, op, ...rest] = c.split('.');
                    return matches({ [col]: (f.row || {})[col] }, [{ col, op, val: rest.join('.') }]);
                });
            }
            // .not(col, op, val) — the negation of the same comparison.
            // Was a no-op until a stats endpoint counted "rows with a barcode"
            // through .not('barcode','is',null) and the fake happily returned
            // every row, so the number could not be verified at all. A filter
            // the fake ignores is a filter no test can check.
            case 'not': return !matches({ [f.col]: val }, [{ col: f.col, op: f.inner, val: f.val }]);
            default: return true;
        }
    });
}

class Query {
    constructor(db, table, mode, payload, opts = {}) {
        this.db = db; this.table = table; this.mode = mode;
        this.payload = payload; this.opts = opts;
        this.filters = []; this._limit = null; this._range = null; this._count = false;
        this._embeds = [];
    }

    select(cols = '*', options = {}) {
        this._count = !!options.count;
        this._head = !!options.head;
        // Record any embedded relation names so the result can carry them.
        for (const m of String(cols).matchAll(/([a-z_]+)!?(?:inner)?\s*\(/g)) this._embeds.push(m[1]);
        // Aliased embeds, `alias:fk_column (cols)`: the alias is the relation's name.
        for (const m of String(cols).matchAll(/([a-z_]+)\s*:\s*[a-z_]+\s*\(/g)) this._embeds.push(m[1]);
        return this;
    }
    eq(col, val)   { this.filters.push({ col, op: 'eq', val }); return this; }
    neq(col, val)  { this.filters.push({ col, op: 'neq', val }); return this; }
    in(col, val)   { this.filters.push({ col, op: 'in', val }); return this; }
    is(col, val)   { this.filters.push({ col, op: 'is', val }); return this; }
    gte(col, val)  { this.filters.push({ col, op: 'gte', val }); return this; }
    lte(col, val)  { this.filters.push({ col, op: 'lte', val }); return this; }
    ilike(col, val){ this.filters.push({ col, op: 'ilike', val }); return this; }
    or(condStr)    { this.filters.push({ col: null, op: 'or', raw: condStr }); return this; }
    /**
     * .not('col', 'is', null) / .not('status', 'in', '(cancelled)')
     *
     * PostgREST takes the `in` value as a parenthesised string; supabase-js
     * passes it straight through. Parse it the same way so a test exercises
     * what production actually sends.
     */
    not(col, op, val) {
        if (col === undefined) return this;
        let parsed = val;
        if (op === 'in' && typeof val === 'string') {
            parsed = val.replace(/^\(|\)$/g, '').split(',').map(v => v.trim().replace(/^"|"$/g, ''));
        }
        this.filters.push({ col, op: 'not', inner: op, val: parsed });
        return this;
    }
    order()        { return this; }
    limit(n)       { this._limit = n; return this; }
    range(a, b)    { this._range = [a, b]; return this; }

    /**
     * Resolve a filter column, following one level of embed:
     * .eq('products.company_id', x) reads through product_id into products.
     */
    _value(row, col) {
        if (!col.includes('.')) return row[col];
        const [rel, field] = col.split('.');
        const map = { products: ['product_id', 'products'], company_locations: ['location_id', 'company_locations'] };
        const spec = map[rel];
        if (!spec) return undefined;
        const target = (this.db[spec[1]] || []).find(x => x.id === row[spec[0]]);
        return target ? target[field] : undefined;
    }

    rows() {
        const list = this.db[this.table] || [];
        return list.filter(r => this.filters.every(f =>
            f.op === 'or' ? matches({}, [{ ...f, row: r }]) : matches({ [f.col]: this._value(r, f.col) }, [f])
        ));
    }

    _withEmbeds(rows) {
        return rows.map(r => {
            const out = clone(r);
            for (const rel of this._embeds) {
                if (rel === 'products' && r.product_id) {
                    out.products = clone((this.db.products || []).find(p => p.id === r.product_id)) || null;
                } else if (rel === 'company_locations' && r.location_id) {
                    out.company_locations = clone((this.db.company_locations || []).find(l => l.id === r.location_id)) || null;
                } else if (rel === 'replenishment_order_lines') {
                    out.replenishment_order_lines = clone((this.db.replenishment_order_lines || []).filter(l => l.order_id === r.id));
                } else if (rel === 'repair_kits' && (r.kit_id || r.id)) {
                    // company_kit_access embeds by kit_id; kit_items by kit_id too.
                    out.repair_kits = clone((this.db.repair_kits || []).find(k => k.id === (r.kit_id || r.id))) || null;
                } else if (rel === 'companies' && r.company_id) {
                    out.companies = clone((this.db.companies || []).find(c => c.id === r.company_id)) || null;
                } else if (rel === 'company_user_groups' && r.group_id) {
                    out.company_user_groups = clone((this.db.company_user_groups || []).find(g => g.id === r.group_id)) || null;
                } else if (rel === 'supplier_branches' && r.branch_id) {
                    out.supplier_branches = clone((this.db.supplier_branches || []).find(b => b.id === r.branch_id)) || null;
                }
            }
            return out;
        });
    }

    async _run() {
        const { db, table } = this;
        db[table] = db[table] || [];

        if (this.mode === 'insert') {
            try {
                const list = Array.isArray(this.payload) ? this.payload : [this.payload];
                const created = list.map(p => db.__insert(table, p));
                return { data: created.length === 1 ? clone(created[0]) : clone(created), error: null };
            } catch (e) {
                return { data: null, error: { message: e.message, code: e.code } };
            }
        }

        if (this.mode === 'upsert') {
            try {
                const list = Array.isArray(this.payload) ? this.payload : [this.payload];
                const keys = String(this.opts.onConflict || 'id').split(',').map(s => s.trim());
                const out = list.map(p => {
                    const found = db[table].find(r => keys.every(k => String(r[k]) === String(p[k])));
                    if (found) { Object.assign(found, p); return found; }
                    return db.__insert(table, p);
                });
                return { data: out.length === 1 ? clone(out[0]) : clone(out), error: null };
            } catch (e) {
                return { data: null, error: { message: e.message, code: e.code } };
            }
        }

        if (this.mode === 'update') {
            try {
                assertKnownColumns(table, this.payload);
            } catch (e) {
                return { data: null, error: { message: e.message, code: e.code } };
            }
            const hit = this.rows();
            hit.forEach(r => Object.assign(r, this.payload));
            // .single() errors on zero rows; .maybeSingle() just returns null --
            // same distinction the select path already makes below. Both were
            // collapsed into one `_single` check until a driver-deactivate update
            // chained with .maybeSingle() got an array back instead of an object.
            if (this._single && hit.length === 0) {
                return { data: null, error: { message: 'no rows updated' } };
            }
            if (this._maybe) return { data: hit[0] ? clone(hit[0]) : null, error: null };
            return { data: this._single ? clone(hit[0]) : clone(hit), error: null };
        }

        if (this.mode === 'delete') {
            const hit = this.rows();
            db[table] = db[table].filter(r => !hit.includes(r));
            return { data: clone(hit), error: null, count: this.opts && this.opts.count ? hit.length : undefined };
        }

        // select
        let rows = this.rows();
        const count = rows.length;
        if (this._range) rows = rows.slice(this._range[0], this._range[1] + 1);
        if (this._limit !== null) rows = rows.slice(0, this._limit);
        // Opt-in: the real database returns at most `max_rows` (1,000) rows per request.
        if (db.__maxRows) rows = rows.slice(0, db.__maxRows);
        rows = this._withEmbeds(rows);

        if (this._single) {
            if (rows.length !== 1) return { data: null, error: { message: 'expected exactly one row' }, count };
            return { data: rows[0], error: null, count };
        }
        if (this._maybe) return { data: rows[0] || null, error: null, count };
        return { data: this._head ? null : rows, error: null, count: this._count ? count : undefined };
    }

    single()      { this._single = true; return this; }
    maybeSingle() { this._maybe = true; return this; }
    then(res, rej) { return this._run().then(res, rej); }
}

function createFakeSupabase(seed = {}) {
    let counter = 0;
    const db = {
        distributors: [], products: [], companies: [], company_locations: [], supplier_branches: [],
        product_barcodes: [], inventory_levels: [], stock_movements: [],
        replenishment_orders: [], replenishment_order_lines: [], inventory_uploads: [],
        inventory_count_sessions: [], inventory_count_lines: [], inventory_transfers: [],
        inventory_drivers: [], kiosk_devices: [], kiosk_badges: [], kiosk_order_access: [],
        inventory_alert_log: [], orders: [], promotions: [], audit_log: [], ai_usage_log: [],
        // Migration 075: invoice amounts and spend targets.
        invoice_amounts: [], spend_targets: [],
        repair_kits: [], kit_items: [], company_kit_access: [],
        kit_product_map: [], kit_consumptions: [], kit_submissions: [], kit_submission_counters: [], order_receipts: [], order_receiving_closures: [],
        kit_item_alternatives: [], product_crossover_reference: [],
        scheduler_runs: [], inventory_status: [], company_po_sequences: [],
        brand_report_subscriptions: [], monthly_brand_reports: [],
        // Added by migration 041: multi-branch / multi-company staff assignment.
        admin_users: [], admin_user_branches: [], admin_user_companies: [],
        // Added by migration 043: the shared storefront cart.
        cart_items: [],
        company_sign_in_guard: [], company_known_devices: [], company_sign_in_failures: [],
        // Added by migration 067: scans that found no item.
        scan_exceptions: [], item_library: [], v_product_master: [],
        // Added by migration 069.
        inventory_corrections: [],
        company_catalogue_exclusions: [], company_catalogue_policy: [],
        ...clone(seed)
    };

    db.__insert = (table, payload) => {
        counter++;
        assertKnownColumns(table, payload);
        const row = { id: payload.id || fakeUuid(), created_at: new Date().toISOString(), ...payload };

        // Column defaults the routes rely on reading back. Without these a
        // suppression check that filters on the timestamp finds nothing and
        // every alert looks like the first one.
        if (table === 'inventory_alert_log' && row.sent_at === undefined) {
            row.sent_at = new Date().toISOString();
        }
        if (table === 'scheduler_runs' && row.started_at === undefined) {
            row.started_at = new Date().toISOString();
        }
        // migration 033: kit_item_alternatives.is_active defaults true in the
        // real schema. routes/inventory-kits-master.js relies on reading that
        // default back (it never sets is_active on create), so without this
        // every alternative would look inactive to any query that filters on it.
        if (table === 'kit_item_alternatives' && row.is_active === undefined) {
            row.is_active = true;
        }
        // migration 067: scan_exceptions defaults.
        if (table === 'scan_exceptions') {
            const now = new Date().toISOString();
            if (row.status === undefined) row.status = 'open';
            if (row.attempts === undefined) row.attempts = 1;
            if (row.qty === undefined) row.qty = 1;
            if (row.first_seen_at === undefined) row.first_seen_at = now;
            if (row.last_seen_at === undefined) row.last_seen_at = now;
            // Reproduce scan_exceptions_open_uniq: one open row per company, location and code.
            const clash = (db.scan_exceptions || []).find(r => r.status === 'open' && row.status === 'open' &&
                r.company_id === row.company_id && (r.location_id || null) === (row.location_id || null) && r.code_canonical === row.code_canonical);
            if (clash) throw new Error('duplicate key value violates unique constraint "scan_exceptions_open_uniq"');
        }
        // migration 053: is_active defaults true on both kiosk tables.
        if ((table === 'kiosk_devices' || table === 'kiosk_badges') && row.is_active === undefined) {
            row.is_active = true;
        }

        // Reproduce uq_stock_movements_kiosk_session (migration 060): one kiosk
        // basket can post a given product only once, even if the same request
        // arrives twice at the same instant. Checked before the trigger below,
        // because a unique violation rolls the whole insert back.
        // ...and uq_stock_movements_kiosk_receive (migration 081), the same for kiosk receipts.
        if (table === 'stock_movements' && (row.source_doc_type === 'kiosk_scan' || row.source_doc_type === 'kiosk_receive')) {
            const clash = (db.stock_movements || []).find(m =>
                m.source_doc_type === row.source_doc_type && m.company_id === row.company_id &&
                m.source_doc_id === row.source_doc_id && m.product_id === row.product_id);
            if (clash) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; throw e; }
        }

        // Reproduce the apply_stock_movement trigger: on-hand is the running sum
        // of the ledger, and the resulting balance is stamped on the movement.
        if (table === 'stock_movements') {
            if (Number(row.qty_change) === 0) throw new Error('stock_movements_qty_nonzero_chk');
            let level = db.inventory_levels.find(l =>
                l.location_id === row.location_id && l.product_id === row.product_id);
            if (!level) {
                level = {
                    id: fakeUuid(), company_id: row.company_id, location_id: row.location_id,
                    product_id: row.product_id, on_hand: 0, min_point: null, max_point: null,
                    reorder_qty: null, bin_location: null, is_tracked: true
                };
                db.inventory_levels.push(level);
            }
            level.on_hand = Math.round((Number(level.on_hand) + Number(row.qty_change)) * 10000) / 10000;
            row.on_hand_after = level.on_hand;
        }

        // Reproduce kit_submissions_no_key (submission_no is unique platform-wide).
        if (table === 'kit_submissions') {
            const clash = (db.kit_submissions || []).find(r => r.submission_no === row.submission_no);
            if (clash) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; throw e; }
        }

        // Reproduce uq_replenishment_open_per_location.
        if (table === 'replenishment_orders' && ['draft', 'pending_approval'].includes(row.status)) {
            const clash = db.replenishment_orders.find(o =>
                o.location_id === row.location_id && ['draft', 'pending_approval'].includes(o.status));
            if (clash) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; throw e; }
        }

        // Reproduce uq_open_count_per_location: two people counting the same
        // shelf into different sessions would each commit against a moving target.
        if (table === 'inventory_count_sessions' && row.status === 'open') {
            const clash = db.inventory_count_sessions.find(c =>
                c.location_id === row.location_id && c.status === 'open');
            if (clash) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; throw e; }
        }

        // Reproduce scheduler_runs_unique. This one is load-bearing rather than
        // defensive: the scheduler's whole multi-instance safety IS this
        // constraint, so a fake that let both inserts through would test the
        // opposite of the real behaviour.
        if (table === 'scheduler_runs') {
            const clash = (db.scheduler_runs || []).find(r =>
                r.job === row.job && r.run_key === row.run_key);
            if (clash) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; throw e; }
        }

        // Reproduce company_item_aliases_unique (company_id, alias_sku_key,
        // library_sku_key). Load-bearing rather than defensive: without it a
        // customer's part number could be mapped twice and reporting would
        // double-count the same product under one master item.
        if (table === 'company_item_aliases') {
            const clash = (db.company_item_aliases || []).find(a =>
                a.company_id === row.company_id
                && String(a.alias_sku_key) === String(row.alias_sku_key)
                && a.library_sku_key === row.library_sku_key);
            if (clash) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; throw e; }
        }

        // Reproduce kit_product_map_unique (company_id, kit_item_id).
        if (table === 'kit_product_map') {
            const clash = (db.kit_product_map || []).find(m =>
                m.company_id === row.company_id && m.kit_item_id === row.kit_item_id);
            if (clash) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; throw e; }
        }

        db[table] = db[table] || [];
        db[table].push(row);
        return row;
    };

    // The inventory_status view, computed the same way as the SQL CASE.
    Object.defineProperty(db, 'inventory_status', {
        enumerable: true,
        // A no-op setter: the query builder defensively assigns db[table] = [],
        // which would throw on a getter-only property.
        set() { /* the view is computed, never stored */ },
        get() {
            return db.inventory_levels.map(l => {
                const p = db.products.find(x => x.id === l.product_id) || {};
                const loc = db.company_locations.find(x => x.id === l.location_id) || {};
                const onHand = Number(l.on_hand || 0);
                let status = 'ok';
                if (l.is_tracked === false) status = 'untracked';
                else if (onHand <= 0) status = 'out';
                else if (l.min_point !== null && l.min_point !== undefined && onHand <= Number(l.min_point)) status = 'low';
                return {
                    ...l,
                    location_name: loc.name, sku: p.sku, product_name: p.name, brand: p.brand,
                    category: p.category, price: p.price, case_qty: p.case_qty, unit: p.unit,
                    stock_status: status,
                    suggested_order_qty: Math.max((l.max_point ?? l.min_point ?? 0) - onHand, 0),
                    // Mirrors migration 018: a price-on-request line has no
                    // value, which is NULL rather than 0 so a sum skips it.
                    price_on_request: p.price_on_request === true,
                    line_value: p.price_on_request === true ? null : onHand * Number(p.price || 0)
                };
            });
        }
    });

    const client = {
        db,
        from(table) {
            return {
                select: (...a) => new Query(db, table, 'select').select(...a),
                insert: (payload) => new Query(db, table, 'insert', payload),
                update: (payload) => new Query(db, table, 'update', payload),
                upsert: (payload, opts) => new Query(db, table, 'upsert', payload, opts),
                delete: (opts) => new Query(db, table, 'delete', undefined, opts)
            };
        },
        async rpc(name, args) {
            if (name === 'recompute_inventory_on_hand') {
                let fixed = 0;
                for (const level of db.inventory_levels) {
                    if (level.company_id !== args.p_company_id) continue;
                    if (args.p_location_id && level.location_id !== args.p_location_id) continue;
                    const total = db.stock_movements
                        .filter(m => m.location_id === level.location_id && m.product_id === level.product_id)
                        .reduce((s, m) => s + Number(m.qty_change), 0);
                    if (Number(level.on_hand) !== total) { level.on_hand = total; fixed++; }
                }
                return { data: fixed, error: null };
            }
            if (name === 'allocate_po_number') {
                // Mirrors allocate_po_number(): consume the current number and
                // advance the counter. The REAL guarantee is the row lock that
                // makes this atomic under concurrency, and no stub can
                // reproduce that — a single-threaded fake would "prove" safety
                // it has not got. That property is tested for real in
                // qa/e2e-po.js against the live database. What this covers is
                // the shape of the call and the arithmetic.
                const seq = (db.company_po_sequences || [])
                    .find(r => r.company_id === args.p_company_id);
                if (!seq) return { data: [], error: null };

                const issued = Number(seq.next_number);
                seq.next_number = issued + 1;
                return {
                    data: [{
                        prefix: seq.prefix,
                        seq: issued,
                        pad_width: seq.pad_width,
                        use_check_digit: seq.use_check_digit
                    }],
                    error: null
                };
            }
            if (name === 'next_kit_submission_no') {
                // Mirrors next_kit_submission_no(): a per-company counter whose
                // prefix is chosen once and made unique across companies. The
                // row lock that makes the real one safe under concurrency is
                // not reproducible here; this covers the arithmetic and format.
                db.kit_submission_counters = db.kit_submission_counters || [];
                let c = db.kit_submission_counters.find(x => x.company_id === args.p_company);
                if (!c) {
                    let base = String(args.p_prefix || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                    if (base.length < 2) base = 'SHOP';
                    base = base.slice(0, 6);
                    let prefix = base, n = 0;
                    while (db.kit_submission_counters.some(x => x.prefix === prefix)) { n += 1; prefix = base + n; }
                    c = { company_id: args.p_company, prefix, last_no: 0 };
                    db.kit_submission_counters.push(c);
                }
                c.last_no += 1;
                return { data: `${c.prefix}-${String(c.last_no).padStart(5, '0')}`, error: null };
            }
            if (name === 'search_item_library') {
                // Mirrors search_item_library(): match on SKU, barcode or every
                // typed word, and say whether the asking company already sells
                // it. The ranking in the real function is Postgres trigram
                // similarity and is not reproduced here — what this covers is
                // the contract the route depends on: which rows come back, and
                // the already_in_catalogue flag, which is the flag that stops
                // the console offering a duplicate SKU.
                const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                const raw = String(args.p_query || '').trim();
                const key = norm(raw);
                const words = raw.toLowerCase().split(/\s+/).filter(Boolean);

                const mine = new Map();
                for (const p of db.products || []) {
                    if (p.company_id !== args.p_company_id) continue;
                    const k = norm(p.sku);
                    if (k) mine.set(k, p.id);
                }

                let rows = (db.item_library || []).filter(l => {
                    if (args.p_vendors && !args.p_vendors.includes(l.vendor_code)) return false;
                    // Product lines: the term anywhere in brand, category, name or part number.
                    const hay = [l.brand, l.category, l.name, l.sku].map(v => String(v || '')).join(' ').toLowerCase();
                    if (args.p_lines && args.p_lines.length &&
                        !args.p_lines.some(t => t && hay.includes(String(t).toLowerCase()))) return false;
                    if (raw === '') return true;
                    if (key && norm(l.sku).includes(key)) return true;
                    if (l.barcode === raw) return true;
                    return words.length > 0 && words.every(w => hay.includes(w));
                });

                rows = rows.map(l => ({
                    ...l,
                    existing_product_id: mine.get(norm(l.sku)) || null,
                    already_in_catalogue: mine.has(norm(l.sku))
                }));

                if (args.p_only_new) rows = rows.filter(r => !r.already_in_catalogue);

                const total = rows.length;
                const offset = Number(args.p_offset) || 0;
                const limit = Number(args.p_limit) || 50;
                return {
                    data: rows.slice(offset, offset + limit)
                        .map(r => ({ ...r, rank: 1, total_count: total })),
                    error: null
                };
            }
            return { data: null, error: { message: `unknown rpc ${name}` } };
        }
    };

    // In-memory Storage, enough for upload / remove / public URL. Set
    // client.__storageFail to a message to make the next uploads fail.
    client.__storage = {};
    client.__storageFail = null;
    client.storage = {
        from(bucket) {
            const files = () => (client.__storage[bucket] = client.__storage[bucket] || {});
            return {
                async upload(path, body, opts = {}) {
                    if (client.__storageFail) return { data: null, error: { message: client.__storageFail } };
                    files()[path] = { body, contentType: opts.contentType || null };
                    return { data: { path }, error: null };
                },
                async remove(paths) {
                    for (const p of paths || []) delete files()[p];
                    return { data: paths, error: null };
                },
                getPublicUrl(path) {
                    return { data: { publicUrl: `https://storage.example.invalid/${bucket}/${path}` } };
                },
                async createSignedUrl(path) {
                    return { data: { signedUrl: `https://storage.example.invalid/signed/${bucket}/${path}` }, error: null };
                },
                async download(path) {
                    client.__storageDownloads = (client.__storageDownloads || 0) + 1;
                    const f = files()[path];
                    if (!f) return { data: null, error: { message: 'Object not found' } };
                    return { data: new Blob([f.body]), error: null };
                },
                async list() { return { data: Object.keys(files()).map(name => ({ name })), error: null }; }
            };
        }
    };

    return client;
}

module.exports = { createFakeSupabase, KNOWN_COLUMNS };
