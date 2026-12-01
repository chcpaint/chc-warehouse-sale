/**
 * tests/split-invoices.test.js
 *
 * Separate PPG and Sundries invoices (migration 074). With the customer's
 * setting on, staff say which half an invoice is for; an order holding both
 * halves takes two invoices and shows as needing one until both are in. With
 * the setting off nothing changes: one invoice per order, as before.
 *
 *   node --test tests/split-invoices.test.js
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


const split = require('../utils/invoice-split');

const PPG_PRODUCT = '55555555-5555-4555-8555-555555555557';
const PPG_LINE = { product_id: PPG_PRODUCT, name: 'EHP Vivid Red L', sku: 'T5470', brand: 'PPG', quantity: 1, unit_price: 618.24, subtotal: 618.24, price_on_request: false };
const SUNDRY_LINE = { product_id: PRODUCT, name: 'Widget', sku: 'W-1', brand: 'Norton', quantity: 5, unit_price: 25, subtotal: 125, price_on_request: false };

function setup({ on = true, items = [PPG_LINE, SUNDRY_LINE], orderOverrides = {} } = {}) {
    reset({ orderOverrides: { items, ...orderOverrides } });
    fake.db.companies.find(c => c.id === CO).email_config = on ? { split_invoices: true } : {};
}
const base = () => `/api/admin/companies/${CO}/orders/${ORDER}`;
const upload = (name, group) => {
    const r = request(adminApp()).post(`${base()}/invoice`).set('x-test-file', name);
    return group === undefined ? r : r.set('x-test-group', group);
};
const row = () => fake.db.orders.find(o => o.id === ORDER);
const listed = async () => {
    const r = await request(adminApp()).get(`/api/admin/orders`).query({ company_id: CO });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.orders.find(o => o.id === ORDER);
};

// ---------- the rules, on their own ----------

test('orderGroups sorts lines the same way as the PPG vs sundries report', () => {
    assert.deepEqual(split.orderGroups({ items: [PPG_LINE, SUNDRY_LINE] }, null, new Map()), ['ppg', 'sundries']);
    assert.deepEqual(split.orderGroups({ items: [SUNDRY_LINE] }, null, new Map()), ['sundries']);
    // A PPG paint suit is a general item: sundries.
    assert.deepEqual(split.orderGroups({ items: [{ name: 'PPG Paint Suit XL', brand: 'PPG', sku: 'X1', quantity: 1 }] }, null, new Map()), ['sundries']);
    // CHC's per-part correction wins.
    assert.deepEqual(split.orderGroups({ items: [SUNDRY_LINE] }, null, new Map([['W1', 'ppg']])), ['ppg']);
});

test('slotFor: the first upload takes the first slot, the other half the second, the same half replaces itself', () => {
    assert.equal(split.slotFor({}, 'ppg'), 'main');
    assert.equal(split.slotFor({ invoice_path: 'a', invoice_group: 'ppg' }, 'ppg'), 'main');
    assert.equal(split.slotFor({ invoice_path: 'a', invoice_group: 'ppg' }, 'sundries'), 'split');
    assert.equal(split.slotFor({ invoice_path: 'a', invoice_group: 'ppg', split_invoice_path: 'b', split_invoice_group: 'sundries' }, 'sundries'), 'split');
    assert.equal(split.slotFor({ invoice_path: 'a', invoice_group: 'ppg', split_invoice_path: 'b', split_invoice_group: 'sundries' }, 'ppg'), 'main');
});

test('splitState: an invoice uploaded with no half named still covers the whole order', () => {
    const st = split.splitState({ invoice_filename: 'old.pdf', invoice_group: null }, true, ['ppg', 'sundries']);
    assert.deepEqual(st.missing, []);
    const off = split.splitState({ invoice_filename: 'a.pdf', invoice_group: 'ppg' }, false, ['ppg', 'sundries']);
    assert.deepEqual(off.missing, [], 'setting off: nothing owed');
});

// ---------- the setting off: unchanged ----------

test('with the setting off, a half sent with the upload is ignored and the order works as before', async () => {
    setup({ on: false });
    const r = await upload('inv.pdf', 'ppg');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(row().invoice_filename, 'inv.pdf');
    assert.equal(row().invoice_group ?? null, null);
    assert.equal(row().split_invoice_filename ?? null, null);
    const o = await listed();
    assert.equal(o.invoice_split, undefined, 'no split state for a customer without the setting');
    assert.equal(sentEmails.invoice.at(-1).invoiceLabel, undefined);
});

// ---------- the setting on ----------

test('an order with both halves: PPG first, then it is owed the Sundries invoice', async () => {
    setup();
    let o = await listed();
    assert.deepEqual(o.invoice_split.groups, ['ppg', 'sundries']);
    assert.deepEqual(o.invoice_split.missing, [], 'nothing is "missing" before the first invoice: it is just un-invoiced');

    const r = await upload('ppg.pdf', 'ppg');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.message, /^PPG invoice uploaded/);
    assert.equal(row().invoice_filename, 'ppg.pdf');
    assert.equal(row().invoice_group, 'ppg');
    assert.equal(sentEmails.invoice.at(-1).invoiceLabel, 'PPG');

    o = await listed();
    assert.deepEqual(o.invoice_split.uploaded, ['ppg']);
    assert.deepEqual(o.invoice_split.missing, ['sundries']);
});

test('the Sundries invoice goes in the second slot and never replaces the PPG one', async () => {
    setup();
    await upload('ppg.pdf', 'ppg');
    const r = await upload('sun.pdf', 'sundries');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(row().invoice_filename, 'ppg.pdf', 'the PPG invoice is untouched');
    assert.equal(row().split_invoice_filename, 'sun.pdf');
    assert.equal(row().split_invoice_group, 'sundries');
    assert.ok(row().split_invoice_path.includes('sundries-invoice'));
    assert.equal(sentEmails.invoice.at(-1).invoiceLabel, 'Sundries');
    const o = await listed();
    assert.deepEqual(o.invoice_split.missing, []);
});

test('uploading the same half again replaces that half only', async () => {
    setup();
    await upload('ppg.pdf', 'ppg');
    await upload('sun.pdf', 'sundries');
    await upload('ppg-v2.pdf', 'ppg');
    assert.equal(row().invoice_filename, 'ppg-v2.pdf');
    assert.equal(row().split_invoice_filename, 'sun.pdf');
    await upload('sun-v2.pdf', 'sundries');
    assert.equal(row().invoice_filename, 'ppg-v2.pdf');
    assert.equal(row().split_invoice_filename, 'sun-v2.pdf');
});

test('Sundries can be uploaded first; PPG then goes beside it', async () => {
    setup();
    await upload('sun.pdf', 'sundries');
    assert.equal(row().invoice_group, 'sundries');
    assert.deepEqual((await listed()).invoice_split.missing, ['ppg']);
    await upload('ppg.pdf', 'ppg');
    assert.equal(row().split_invoice_group, 'ppg');
    assert.deepEqual((await listed()).invoice_split.missing, []);
});

test('an order holding only sundries needs only the Sundries invoice', async () => {
    setup({ items: [SUNDRY_LINE] });
    await upload('sun.pdf', 'sundries');
    const o = await listed();
    assert.deepEqual(o.invoice_split.groups, ['sundries']);
    assert.deepEqual(o.invoice_split.missing, []);
});

test('a half that is neither PPG nor Sundries is refused, and nothing is stored', async () => {
    setup();
    const r = await upload('x.pdf', 'paint');
    assert.equal(r.status, 400);
    assert.equal(row().invoice_filename ?? null, null);
});

test('the follow-up invoice ignores the half and keeps its own slot', async () => {
    setup();
    await upload('ppg.pdf', 'ppg');
    const r = await request(adminApp()).post(`${base()}/followup-invoice`).set('x-test-file', 'fu.pdf').set('x-test-group', 'sundries');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(row().followup_invoice_filename, 'fu.pdf');
    assert.equal(row().split_invoice_filename ?? null, null);
});

test('staff and the shop can open each half', async () => {
    setup();
    await upload('ppg.pdf', 'ppg');
    await upload('sun.pdf', 'sundries');
    const a1 = await request(adminApp()).get(`${base()}/invoice`);
    const a2 = await request(adminApp()).get(`${base()}/invoice`).query({ which: 'split' });
    assert.equal(a1.body.filename, 'ppg.pdf');
    assert.equal(a2.body.filename, 'sun.pdf');

    const s2 = await request(storeApp()).get(`/api/store/assured/orders/${ORDER}/invoice`).query({ which: 'split' });
    assert.equal(s2.status, 200, JSON.stringify(s2.body));
    assert.equal(s2.body.filename, 'sun.pdf');

    const h = await request(storeApp()).get('/api/store/assured/orders');
    assert.equal(h.status, 200, JSON.stringify(h.body));
    const o = h.body.orders.find(x => x.id === ORDER);
    assert.equal(o.invoice_group, 'ppg');
    assert.equal(o.split_invoice_group, 'sundries');
    assert.equal(o.split_invoice_filename, 'sun.pdf');
});

test('the second slot is not reachable for another company', async () => {
    setup();
    await upload('ppg.pdf', 'ppg');
    await upload('sun.pdf', 'sundries');
    authCompany = { id: CO_OTHER, name: 'Bayview Auto Body', slug: 'bayview' };
    const r = await request(storeApp()).get(`/api/store/bayview/orders/${ORDER}/invoice`).query({ which: 'split' });
    assert.equal(r.status, 404);
});

test('Order emails reports the setting, and saving it keeps the other email settings', async () => {
    setup({ on: false });
    fake.db.companies.find(c => c.id === CO).email_config = { manager_emails: ['m@example.invalid'], attach_invoice: true };
    const put = await request(adminApp()).put(`/api/admin/companies/${CO}`).send({ email_config: { split_invoices: true } });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const cfg = fake.db.companies.find(c => c.id === CO).email_config;
    assert.equal(cfg.split_invoices, true);
    assert.equal(cfg.attach_invoice, true);
    assert.deepEqual(cfg.manager_emails, ['m@example.invalid']);
    const g = await request(adminApp()).get(`/api/admin/companies/${CO}/email-setup`);
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.equal(g.body.split_invoices, true);
});
