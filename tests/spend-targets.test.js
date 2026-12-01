/**
 * tests/spend-targets.test.js
 *
 * Invoice amounts (what each CHC invoice charged, PPG / Sundries before tax,
 * read from the invoice and saved by a person) and spend targets by shop
 * (migration 075).
 *
 *   node --test tests/spend-targets.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'service-key';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { createFakeSupabase } = require('./helpers/fake-supabase');

const ROOT = path.resolve(__dirname, '..');
let fake = createFakeSupabase();

const supabaseProxy = new Proxy({}, {
    get: (_t, prop) => {
        const v = fake[prop];
        return typeof v === 'function' ? v.bind(fake) : v;
    }
});

let authAdmin = null;
let authCompany = null;
let authCompanyUser = null;

const sentEmails = { status: [], notes: [], notifications: [], contact: [], invoice: [] };

// utils/order-scope.js is deliberately NOT stubbed (companyInScope and
// orderInScope are what's under test here too), so it must resolve
// utils/supabase to the fake before middleware/auth.js is ever required.
const stubs = {
    [path.join(ROOT, 'utils/supabase.js')]: { supabaseAdmin: supabaseProxy },
    [path.join(ROOT, 'utils/sanitize.js')]: {
        stripHtml: s => String(s === undefined || s === null ? '' : s).replace(/<[^>]*>/g, ''),
        sanitizeObject: o => o,
        isValidUUID: v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || '')),
        generateSlug: s => s,
        validateEmail: () => true
    },
    [path.join(ROOT, 'utils/email.js')]: {
        sendOrderNotification: async (o) => { sentEmails.notifications.push(o); return { sent: true }; },
        sendOrderStatusUpdate: async (o) => { sentEmails.status.push(o); return { sent: true }; },
        sendOrderNoteAdded: async (o) => { sentEmails.notes.push(o); return { sent: true }; },
        sendContactNote: async (o) => { sentEmails.contact.push(o); return { sent: true }; },
        sendInvoiceReady: async (o) => { sentEmails.invoice.push(o); return { sent: true }; },
        sendOrderClosed: async () => ({ sent: true }),
        sendLowStockAlert: async () => ({ sent: true }),
        sendReorderRaised: async () => ({ sent: true }),
        sendInvite: async () => ({ sent: true })
    },
    [path.join(ROOT, 'middleware/upload.js')]: {
        catalogUpload: { single: () => (req, res, next) => next() },
        logoUpload: { single: () => (req, res, next) => next() },
        invoiceUpload: { single: () => (req, res, next) => {
            const name = req.get('x-test-file');
            if (name) req.file = { originalname: name, buffer: Buffer.from('%PDF-1.4 test'), mimetype: 'application/pdf' };
            // Multer puts multipart text fields on req.body; the test sends the half as a header.
            const g = req.get('x-test-group');
            if (g !== undefined) req.body = { ...(req.body || {}), group: g };
            next();
        } }
    },
    [path.join(ROOT, 'utils/payments.js')]: {
        paymentsEnabled: () => false,
        publicPaymentConfig: () => ({ enabled: false }),
        getStripe: () => null
    }
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (parent && request.startsWith('.')) {
        const resolved = path.resolve(path.dirname(parent.filename), request);
        for (const key of Object.keys(stubs)) {
            if (key === resolved || key === resolved + '.js') return stubs[key];
        }
    }
    return originalLoad.call(this, request, parent, isMain);
};

const realAuth = require('../middleware/auth');
stubs[path.join(ROOT, 'middleware/auth.js')] = {
    ...realAuth,
    requireAdminAuth: (req, res, next) => {
        if (!authAdmin) return res.status(401).json({ error: 'Admin access denied.' });
        req.admin = authAdmin;
        next();
    },
    requireCompanyAuth: (req, res, next) => {
        if (!authCompany) return res.status(401).json({ error: 'Not authenticated.' });
        req.company = authCompany;
        req.companyUser = authCompanyUser;
        next();
    }
};

const express = require('express');
const request = require('supertest');
const adminRoutes = require('../routes/admin');
const storefrontRoutes = require('../routes/storefront');

const CHC_ID = 'c0000000-0000-4000-8000-000000000001';
const CO = '11111111-1111-4111-8111-111111111111';
const CO_OTHER = '11111111-1111-4111-8111-111111111199';
const BRANCH_MARKHAM = 'd0000000-0000-4000-8000-000000000001';
const BRANCH_OTHER = 'd0000000-0000-4000-8000-000000000002';
const LOC = '33333333-3333-4333-8333-333333333333';
const PRODUCT = '55555555-5555-4555-8555-555555555555';
const PRODUCT2 = '55555555-5555-4555-8555-555555555556';
const ORDER = 'e0000000-0000-4000-8000-000000000001';

const SUPER_ADMIN = { id: 'a1111111-1111-4111-8111-111111111111', role: 'super_admin', name: 'Sam Super', email: 'sam@chc.example', company_id: null, branch_id: null };
const ORDER_DESK_MARKHAM = { id: 'a2222222-2222-4222-8222-222222222222', role: 'order_desk', name: 'Dana Desk', email: 'dana@chc.example', company_id: null, branch_id: BRANCH_MARKHAM };
const ORDER_DESK_OTHER = { id: 'a3333333-3333-4333-8333-333333333333', role: 'order_desk', name: 'Otto Other', email: 'otto@chc.example', company_id: null, branch_id: BRANCH_OTHER };
const ORDER_MANAGER = { id: 'a4444444-4444-4444-8444-444444444444', role: 'order_manager', name: 'Mo Manager', email: 'mo@chc.example', company_id: null, branch_id: null };
const COMPANY_ADMIN = { id: 'a5555555-5555-4555-8555-555555555555', role: 'company_admin', name: 'Cara Company', email: 'cara@chc.example', company_id: CO, branch_id: null };

function baseOrder(overrides = {}) {
    return {
        id: ORDER, company_id: CO, order_number: 'CHC-1001',
        contact_name: 'Pat Painter', contact_email: 'pat@example.invalid', contact_phone: '555-0100',
        company_name: 'Assured Collision', location: 'Main', location_id: LOC,
        items: [
            { product_id: PRODUCT, name: 'Widget', sku: 'W-1', quantity: 5, unit_price: 25, subtotal: 125, price_on_request: false },
            { product_id: PRODUCT2, name: 'Sprocket', sku: 'S-2', quantity: 3, unit_price: 10, subtotal: 30, price_on_request: false }
        ],
        subtotal: 155, tax: 20.15, tax_rate: 0.13, delivery_fee: 10, total: 185.15,
        notes: '', status: 'pending', status_history: [], is_partial_shipment: false, notes_log: [],
        backorder_items: [],
        ...overrides
    };
}

function reset(opts = {}) {
    fake = createFakeSupabase({
        distributors: [
            { id: CHC_ID, name: 'CHC Paint & Auto Body Supplies', slug: 'chc', custom_domain: null, is_active: true, is_default: true, settings: opts.distributorSettings ?? { order_status_mode: 'simplified' } }
        ],
        companies: [
            { id: CO, distributor_id: CHC_ID, name: 'Assured Collision', slug: 'assured', is_active: true, contact_email: 'shop@example.invalid', email_config: {}, settings: opts.companySettings || {} },
            { id: CO_OTHER, distributor_id: CHC_ID, name: 'Bayview Auto Body', slug: 'bayview', is_active: true, contact_email: 'bayview@example.invalid', email_config: {}, settings: {} }
        ],
        company_locations: [
            { id: LOC, company_id: CO, name: 'Main', is_active: true, supplier_branch_id: BRANCH_MARKHAM, notify_emails: [], restrict_to_category: null }
        ],
        supplier_branches: [
            { id: BRANCH_MARKHAM, name: 'Markham', emails: ['markham@chc.example'], is_active: true },
            { id: BRANCH_OTHER, name: 'Other Branch', emails: ['other@chc.example'], is_active: true }
        ],
        products: [
            { id: PRODUCT, company_id: CO, sku: 'W-1', name: 'Widget', price: 25, is_active: true, price_on_request: false },
            { id: PRODUCT2, company_id: CO, sku: 'S-2', name: 'Sprocket', price: 10, is_active: true, price_on_request: false }
        ],
        orders: [baseOrder(opts.orderOverrides)],
        company_notes: opts.companyNotes || [],
        audit_log: []
    });
    authAdmin = SUPER_ADMIN;
    authCompany = { id: CO, name: 'Assured Collision', slug: 'assured' };
    authCompanyUser = null;
    sentEmails.status = []; sentEmails.notes = []; sentEmails.notifications = []; sentEmails.contact = []; sentEmails.invoice = [];
}

function adminApp() {
    const a = express();
    a.use(express.json());
    a.use((req, res, next) => {
        const d = fake.db.distributors[0];
        req.distributor = d ? { id: d.id, name: d.name, slug: d.slug, settings: d.settings } : null;
        next();
    });
    a.use('/api/admin', adminRoutes);
    return a;
}

function storeApp() {
    const a = express();
    a.use(express.json());
    a.use((req, res, next) => {
        const d = fake.db.distributors[0];
        req.distributor = d ? { id: d.id, name: d.name, slug: d.slug, settings: d.settings } : null;
        next();
    });
    a.use('/api/store', storefrontRoutes);
    return a;
}



const T = require('../utils/spend-targets');
const IR = require('../utils/invoice-read');
const iaRouter = require('../routes/invoice-amounts-admin');

const PPG_PRODUCT = '55555555-5555-4555-8555-555555555557';
const PPG_LINE = { product_id: PPG_PRODUCT, name: 'EHP Vivid Red L', sku: 'T5470', brand: 'PPG', quantity: 1, unit_price: 600, subtotal: 600, price_on_request: false };
const SUNDRY_LINE = { product_id: PRODUCT, name: 'Widget', sku: 'W-1', brand: 'Norton', quantity: 4, unit_price: 25, subtotal: 100, price_on_request: false };
const LOC2 = '33333333-3333-4333-8333-333333333334';
const OWNER = { id: 'f1111111-1111-4111-8111-111111111111', name: 'Olivia Owner', email: 'o@example.invalid', role: 'owner', location_id: null };
const STAFF_USER = { id: 'f2222222-2222-4222-8222-222222222222', name: 'Sid Staff', email: 's@example.invalid', role: 'staff', location_id: null };

const thisMonth = T.recentPeriods('month')[0].start;

function setup({ targetsOn = true, orderOverrides = {}, items = [PPG_LINE, SUNDRY_LINE] } = {}) {
    reset({ orderOverrides: { items, created_at: new Date().toISOString(), ...orderOverrides } });
    const co = fake.db.companies.find(c => c.id === CO);
    co.settings = { invoice_amounts: { enabled: true }, ...(targetsOn ? { spend_targets: { enabled: true, periods: ['month', 'quarter', 'year'] } } : {}) };
    fake.db.company_locations.push({ id: LOC2, company_id: CO, name: 'East', is_active: true, supplier_branch_id: BRANCH_MARKHAM, notify_emails: [] });
    fake.db.invoice_amounts = [];
    fake.db.spend_targets = [];
    fake.db.ai_usage_log = fake.db.ai_usage_log || [];
    iaRouter._reset();
}
const ia = () => `/api/admin/companies/${CO}/orders/${ORDER}/invoice-amounts`;
const row = () => fake.db.orders.find(o => o.id === ORDER);
const asOwner = (u = OWNER) => { authCompany = { id: CO, name: 'Assured Collision', slug: 'assured' }; authCompanyUser = u; };

// ---------------- periods ----------------

test('period starts, ends and labels', () => {
    assert.equal(T.isPeriodStart('month', '2026-11-01'), true);
    assert.equal(T.isPeriodStart('quarter', '2026-11-01'), false);
    assert.equal(T.isPeriodStart('quarter', '2026-10-01'), true);
    assert.equal(T.isPeriodStart('year', '2026-01-01'), true);
    assert.equal(T.isPeriodStart('year', '2026-02-01'), false);
    assert.equal(T.isPeriodStart('week', '2026-01-01'), false);
    assert.equal(T.periodEnd('month', '2026-12-01'), '2027-01-01');
    assert.equal(T.periodEnd('quarter', '2026-10-01'), '2027-01-01');
    assert.equal(T.periodEnd('year', '2026-01-01'), '2027-01-01');
    assert.equal(T.periodLabel('quarter', '2026-04-01'), 'Q2 2026');
    assert.equal(T.periodStartFor('quarter', '2026-08-15'), '2026-07-01');
    const ps = T.recentPeriods('month', new Date('2026-03-10T15:00:00Z'), 3).map(p => p.start);
    assert.deepEqual(ps, ['2026-03-01', '2026-02-01', '2026-01-01']);
    assert.equal(T.periodElapsed('month', '2020-01-01'), 1);
});

test('target values: blank is "not tracked", negatives and words are refused', () => {
    assert.equal(T.targetValue(''), null);
    assert.equal(T.targetValue('$12,500'), 12500);
    assert.equal(T.targetValue('-1'), undefined);
    assert.equal(T.targetValue('lots'), undefined);
});

test('settings: off unless switched on with at least one period', () => {
    assert.deepEqual(T.targetSettings({}), { enabled: false, periods: [] });
    assert.deepEqual(T.cleanSettings({ enabled: true, periods: ['year', 'bogus', 'month'] }), { enabled: true, periods: ['month', 'year'] });
    assert.equal(T.cleanSettings({ enabled: true, periods: [] }).enabled, false);
});

// ---------------- the arithmetic ----------------

const L1 = { id: LOC, name: 'Main' };
const ord = (over = {}) => ({ id: 'o1', status: 'pending', location_id: LOC, items: [PPG_LINE, SUNDRY_LINE], ...over });
const build = (orders, amounts = [], targets = []) => T.buildProgress({ orders, amounts, targets, locations: [L1], itemInfo: new Map(), overrides: new Map() });

test('an order with no invoice amounts counts at order prices, as "on order"', () => {
    const p = build([ord()]);
    const r = p.rows[0];
    assert.equal(r.ppg.on_order, 600); assert.equal(r.ppg.invoiced, 0);
    assert.equal(r.sundries.on_order, 100);
    assert.equal(r.total.total, 700);
});

test('saved invoice amounts replace the order prices: true after-discount dollars', () => {
    const p = build([ord()], [{ order_id: 'o1', slot: 'main', ppg_amount: 540, sundries_amount: 90 }]);
    const r = p.rows[0];
    assert.deepEqual([r.ppg.invoiced, r.ppg.on_order, r.sundries.invoiced, r.sundries.on_order], [540, 0, 90, 0]);
    assert.equal(r.total.total, 630);
});

test('split invoices: one half saved, the other half still counts at order prices', () => {
    const p = build([ord({ invoice_group: 'ppg' })], [{ order_id: 'o1', slot: 'main', ppg_amount: 540, sundries_amount: 0 }]);
    const r = p.rows[0];
    assert.equal(r.ppg.invoiced, 540); assert.equal(r.ppg.on_order, 0);
    assert.equal(r.sundries.invoiced, 0); assert.equal(r.sundries.on_order, 100);
    const both = build([ord({ invoice_group: 'ppg', split_invoice_group: 'sundries' })],
        [{ order_id: 'o1', slot: 'main', ppg_amount: 540, sundries_amount: 0 }, { order_id: 'o1', slot: 'split', ppg_amount: 0, sundries_amount: 88 }]).rows[0];
    assert.deepEqual([both.ppg.total, both.sundries.total, both.sundries.on_order], [540, 88, 0]);
});

test('a backorder not invoiced yet counts at order prices until its follow-up amounts are saved', () => {
    const o = ord({ followup_invoice_due: true, followup_invoice_items: [{ product_id: PRODUCT, sku: 'W-1', name: 'Widget', quantity: 2 }] });
    const r = build([o], [{ order_id: 'o1', slot: 'main', ppg_amount: 540, sundries_amount: 45 }]).rows[0];
    assert.equal(r.sundries.invoiced, 45);
    assert.equal(r.sundries.on_order, 50, '2 widgets at $25 still to be invoiced');
    const r2 = build([o], [{ order_id: 'o1', slot: 'main', ppg_amount: 540, sundries_amount: 45 }, { order_id: 'o1', slot: 'followup', ppg_amount: 0, sundries_amount: 48 }]).rows[0];
    assert.deepEqual([r2.sundries.invoiced, r2.sundries.on_order], [93, 0]);
});

test('cancelled orders do not count; targets give a percentage', () => {
    const p = build([ord(), ord({ id: 'o2', status: 'cancelled' })], [], [{ location_id: LOC, ppg_target: 1200, sundries_target: null, total_target: 1400 }]);
    const r = p.rows[0];
    assert.equal(r.orders, 1);
    assert.equal(r.ppg.pct, 50);
    assert.equal(r.sundries.pct, null, 'no sundries target');
    assert.equal(r.total.pct, 50);
    assert.equal(p.all.total.total, 700);
});

// ---------------- reading an invoice ----------------

test('money() reads the ways invoices print amounts', () => {
    assert.equal(IR.money('$1,234.50'), 1234.5);
    assert.equal(IR.money('(25.00)'), -25);
    assert.equal(IR.money('25.00-'), -25);
    assert.equal(IR.money('-7.5'), -7.5);
    assert.equal(IR.money('N/A'), null);
});

test('proposeAmounts: lines are sorted PPG / sundries and always add up to the subtotal', () => {
    const read = IR.cleanInvoice({ lines: [
        { sku: 'T5470', description: 'EHP VIVID RED L', amount: '556.42' },
        { sku: 'NOR07784', description: 'NORTON MULTI-AIR P400', amount: '74.69' },
        { sku: '', description: 'FREIGHT', amount: '10.00' }
    ], subtotal: '641.11', tax: '83.34', total: '724.45' });
    const p = IR.proposeAmounts(read, { itemInfo: new Map([['T5470', { brand: 'PPG', name: 'EHP Vivid Red L' }]]), overrides: new Map() });
    assert.equal(p.ppg_amount, 556.42);
    assert.equal(p.sundries_amount, 84.69);
    assert.deepEqual(p.check, []);
});

test('proposeAmounts: a mismatch is flagged for the person; one half of a split pair takes its whole subtotal', () => {
    const read = IR.cleanInvoice({ lines: [{ description: 'X', amount: '100' }], subtotal: '90', total: '101.70' });
    const p = IR.proposeAmounts(read, {});
    assert.match(p.check.join(' '), /add to \$100\.00 but the subtotal reads \$90\.00/);
    const half = IR.proposeAmounts(read, { group: 'sundries' });
    assert.deepEqual([half.ppg_amount, half.sundries_amount], [0, 90]);
});

test('readInvoice sends a PDF as a document, through the one tool, and never without a key', async () => {
    await assert.rejects(IR.readInvoice(Buffer.from('%PDF-1.4'), {}), e => e.code === 'not_configured');
    await assert.rejects(IR.readInvoice(Buffer.from('hello world!'), { apiKey: 'k' }), e => e.code === 'bad_file');
    let sent;
    const out = await IR.readInvoice(Buffer.from('%PDF-1.4 test'), { apiKey: 'k', fetchFn: async (url, opts) => {
        sent = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ content: [{ type: 'tool_use', name: 'report_invoice', input: { invoice_number: 'INV-77', invoice_date: '2026-11-20', lines: [{ sku: 'A', description: 'Thing', amount: '10' }], subtotal: '10', tax: '1.30', total: '11.30' } }], usage: { input_tokens: 5, output_tokens: 6 } }) };
    } });
    assert.equal(sent.messages[0].content[0].type, 'document');
    assert.equal(sent.tool_choice.name, 'report_invoice');
    assert.equal(out.invoice_number, 'INV-77');
    assert.equal(out.subtotal, 10);
    await assert.rejects(IR.readInvoice(Buffer.from('%PDF-1.4'), { apiKey: 'k', fetchFn: async () => ({ ok: false, status: 500 }) }), e => e.code === 'upstream');
});

// ---------------- saving invoice amounts (console) ----------------

async function withInvoice() {
    const r = await request(adminApp()).post(`/api/admin/companies/${CO}/orders/${ORDER}/invoice`).set('x-test-file', 'inv.pdf');
    assert.equal(r.status, 200, JSON.stringify(r.body));
}

test('amounts are saved by a person, must add up to the subtotal, and are audited', async () => {
    setup();
    await withInvoice();
    let r = await request(adminApp()).put(ia()).send({ slot: 'main', ppg_amount: '540', sundries_amount: '90', subtotal: '640' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /must add up/);
    r = await request(adminApp()).put(ia()).send({ slot: 'main', invoice_number: 'INV-1', invoice_date: '2026-11-20', ppg_amount: '540', sundries_amount: '90', subtotal: '630', tax: '81.90', total: '711.90', read: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(fake.db.invoice_amounts.length, 1);
    assert.equal(fake.db.invoice_amounts[0].source, 'read_checked');
    assert.equal(fake.db.invoice_amounts[0].location_id, LOC);
    assert.ok(fake.db.audit_log.some(a => a.action === 'invoice_amounts_saved'));
    // Saving again replaces, never duplicates.
    r = await request(adminApp()).put(ia()).send({ slot: 'main', ppg_amount: '541', sundries_amount: '90' });
    assert.equal(r.status, 200);
    assert.equal(fake.db.invoice_amounts.length, 1);
    assert.equal(Number(fake.db.invoice_amounts[0].ppg_amount), 541);
    const g = await request(adminApp()).get(ia());
    assert.equal(g.body.invoices[0].saved.ppg_amount, 541);
});

test('invoice amounts are off for every customer until a CHC admin switches them on', async () => {
    setup();
    co_settings_off();
    await withInvoice();
    let r = await request(adminApp()).get(ia());
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'invoice_amounts_off');
    r = await request(adminApp()).put(ia()).send({ slot: 'main', ppg_amount: '1', sundries_amount: '0' });
    assert.equal(r.status, 403);
    r = await request(adminApp()).post(`${ia()}/read`).send({ slot: 'main' });
    assert.equal(r.status, 403);
    assert.equal(fake.db.invoice_amounts.length, 0);
    // The order list does not ask staff for amounts either.
    const list = await request(adminApp()).get('/api/admin/orders').query({ company_id: CO });
    assert.equal(list.body.orders.find(o => o.id === ORDER).invoice_amount_slots, undefined);
    // An admin switches it on for this customer.
    r = await request(adminApp()).put(`/api/admin/companies/${CO}/modules/invoice_amounts`).send({ enabled: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await request(adminApp()).get(ia());
    assert.equal(r.status, 200);
    const list2 = await request(adminApp()).get('/api/admin/orders').query({ company_id: CO });
    assert.deepEqual(list2.body.orders.find(o => o.id === ORDER).invoice_amount_slots, []);
});

test('a customer owner cannot switch invoice amounts on from their store', async () => {
    setup();
    co_settings_off();
    asOwner();
    const r = await request(storeApp()).put('/api/store/assured/settings/modules/invoice_amounts').send({ enabled: true });
    assert.equal(r.status, 403);
});

function co_settings_off() { delete fake.db.companies.find(c => c.id === CO).settings.invoice_amounts; }

test('no amounts for an invoice that is not there', async () => {
    setup();
    const r = await request(adminApp()).put(ia()).send({ slot: 'main', ppg_amount: '1', sundries_amount: '0' });
    assert.equal(r.status, 400);
    assert.equal(fake.db.invoice_amounts.length, 0);
});

test('reading the invoice offers amounts, saves nothing, and logs one AI use', async () => {
    setup();
    await withInvoice();
    const realFetch = global.fetch;
    process.env.ANTHROPIC_API_KEY = 'test-key';
    global.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'tool_use', name: 'report_invoice', input: {
        invoice_number: 'INV-9', invoice_date: '2026-11-21',
        lines: [{ sku: 'T5470', description: 'EHP Vivid Red L', amount: '540.00' }, { sku: 'W-1', description: 'Widget', amount: '90.00' }],
        subtotal: '630.00', tax: '81.90', total: '711.90' } }], usage: { input_tokens: 10, output_tokens: 20 } }) });
    try {
        const r = await request(adminApp()).post(`${ia()}/read`).send({ slot: 'main' });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.ppg_amount, 540);
        assert.equal(r.body.sundries_amount, 90);
        assert.equal(fake.db.invoice_amounts.length, 0, 'reading saves nothing');
        const log = fake.db.ai_usage_log.filter(l => l.feature === 'invoice_reading');
        assert.equal(log.length, 1);
        assert.equal(log[0].company_id, CO);
    } finally { global.fetch = realFetch; delete process.env.ANTHROPIC_API_KEY; }
});

test('order desk can record amounts for its own branch\'s orders, not another branch\'s', async () => {
    setup();
    await withInvoice();
    authAdmin = ORDER_DESK_MARKHAM;
    let r = await request(adminApp()).put(ia()).send({ slot: 'main', ppg_amount: '540', sundries_amount: '90' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    authAdmin = ORDER_DESK_OTHER;
    r = await request(adminApp()).put(ia()).send({ slot: 'main', ppg_amount: '1', sundries_amount: '1' });
    assert.equal(r.status, 403);
});

// ---------------- targets: the shop ----------------

const tgt = () => '/api/store/assured/targets';

test('targets are off until switched on; only an owner can switch them on', async () => {
    setup({ targetsOn: false });
    asOwner(STAFF_USER);
    let r = await request(storeApp()).get(tgt());
    assert.equal(r.status, 200);
    assert.equal(r.body.off, true);
    r = await request(storeApp()).put(`${tgt()}/settings`).send({ enabled: true, periods: ['month'] });
    assert.equal(r.status, 403);
    asOwner();
    r = await request(storeApp()).put(`${tgt()}/settings`).send({ enabled: true, periods: ['month', 'year'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(fake.db.companies.find(c => c.id === CO).settings.spend_targets, { enabled: true, periods: ['month', 'year'] });
});

test('an owner sets targets by shop; everyone with Reports sees progress from invoices and orders', async () => {
    setup();
    asOwner();
    let r = await request(storeApp()).put(tgt()).send({ period_type: 'month', period_start: thisMonth, targets: [
        { location_id: LOC, ppg_target: '1200', sundries_target: '', total_target: '1400' },
        { location_id: null, total_target: '5000' }
    ] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(fake.db.spend_targets.length, 2);

    // The invoice amounts saved by CHC replace the order prices.
    await withInvoice();
    await request(adminApp()).put(ia()).send({ slot: 'main', ppg_amount: '540', sundries_amount: '90' });

    asOwner(STAFF_USER);
    r = await request(storeApp()).get(tgt()).query({ period_type: 'month', period: thisMonth });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.can_edit, false);
    const main = r.body.rows.find(x => x.location_id === LOC);
    assert.equal(main.ppg.invoiced, 540);
    assert.equal(main.ppg.target, 1200);
    assert.equal(main.ppg.pct, 45);
    assert.equal(main.total.pct, 45);
    assert.equal(r.body.all.total.target, 5000);
    assert.ok(r.body.rows.find(x => x.location_id === LOC2), 'every shop is listed');

    // Blanking every target for a shop removes its row.
    asOwner();
    r = await request(storeApp()).put(tgt()).send({ period_type: 'month', period_start: thisMonth, targets: [{ location_id: LOC, ppg_target: '', sundries_target: '', total_target: '' }] });
    assert.equal(r.status, 200);
    assert.equal(fake.db.spend_targets.length, 1);
});

test('a person tied to one shop sees and sets that shop only', async () => {
    setup();
    asOwner({ ...OWNER, location_id: LOC2 });
    let r = await request(storeApp()).get(tgt()).query({ period_type: 'month' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.rows.map(x => x.location_id), [LOC2]);
    assert.equal(r.body.all, null);
    r = await request(storeApp()).put(tgt()).send({ period_type: 'month', period_start: thisMonth, targets: [{ location_id: LOC, total_target: '10' }] });
    assert.equal(r.status, 403);
    r = await request(storeApp()).put(tgt()).send({ period_type: 'month', period_start: thisMonth, targets: [{ location_id: LOC2, total_target: '10' }] });
    assert.equal(r.status, 200);
});

test('targets refuse a period that is not switched on, a bad period start, or another company\'s shop', async () => {
    setup();
    fake.db.companies.find(c => c.id === CO).settings = { spend_targets: { enabled: true, periods: ['month'] } };
    asOwner();
    let r = await request(storeApp()).put(tgt()).send({ period_type: 'year', period_start: '2026-01-01', targets: [{ location_id: LOC, total_target: '1' }] });
    assert.equal(r.status, 400);
    r = await request(storeApp()).put(tgt()).send({ period_type: 'month', period_start: '2026-11-15', targets: [{ location_id: LOC, total_target: '1' }] });
    assert.equal(r.status, 400);
    r = await request(storeApp()).put(tgt()).send({ period_type: 'month', period_start: thisMonth, targets: [{ location_id: '33333333-3333-4333-8333-999999999999', total_target: '1' }] });
    assert.equal(r.status, 400);
    assert.equal(fake.db.spend_targets.length, 0);
});

// ---------------- targets: the console ----------------

test('CHC staff can switch targets on and set them from the console', async () => {
    setup({ targetsOn: false });
    let r = await request(adminApp()).put(`/api/admin/companies/${CO}/targets/settings`).send({ enabled: true, periods: ['quarter'] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const q = T.recentPeriods('quarter')[0].start;
    r = await request(adminApp()).put(`/api/admin/companies/${CO}/targets`).send({ period_type: 'quarter', period_start: q, targets: [{ location_id: LOC, ppg_target: '9000' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await request(adminApp()).get(`/api/admin/companies/${CO}/targets`);
    assert.equal(r.status, 200);
    assert.equal(r.body.period_type, 'quarter');
    assert.equal(r.body.can_edit, true);
    assert.equal(r.body.rows.find(x => x.location_id === LOC).ppg.target, 9000);
    assert.equal(fake.db.spend_targets[0].updated_by_type, 'admin');
});

test('order desk cannot reach targets', async () => {
    setup();
    authAdmin = ORDER_DESK_MARKHAM;
    const r = await request(adminApp()).get(`/api/admin/companies/${CO}/targets`);
    assert.equal(r.status, 403);
});
