/**
 * tests/self-serve.test.js
 *
 * An owner of the whole company switches their own options from the store
 * (routes/self-serve-store.js); managers, staff, an owner tied to one shop and
 * the shared access code cannot; CHC can lock it; sign-in settings are never
 * reachable from a store.
 *
 *   node --test tests/self-serve.test.js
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



const OWNER = { id: 'f1111111-1111-4111-8111-111111111111', name: 'Olivia Owner', email: 'o@example.invalid', role: 'owner', location_id: null };
const MEMBER = { id: 'f2222222-2222-4222-8222-222222222222', name: 'Mo Member', email: 'm@example.invalid', role: 'member', location_id: null };
const SHOP_OWNER = { ...OWNER, id: 'f3333333-3333-4333-8333-333333333333', location_id: LOC };
const S = '/api/store/assured/settings';
const as = u => { authCompany = { id: CO, name: 'Assured Collision', slug: 'assured' }; authCompanyUser = u; };
const co = () => fake.db.companies.find(c => c.id === CO);

test('only an owner of the whole company can see or change settings', async () => {
    reset();
    for (const u of [null, MEMBER, SHOP_OWNER]) {
        as(u);
        const g = await request(storeApp()).get(S);
        assert.equal(g.status, 403, `${u ? u.role + (u.location_id ? ' (one shop)' : '') : 'shared code'} can read`);
        const p = await request(storeApp()).put(`${S}/modules/inventory`).send({ enabled: true });
        assert.equal(p.status, 403);
    }
    assert.ok(!(co().settings.inventory && co().settings.inventory.enabled), 'nothing changed');
    as(OWNER);
    const g = await request(storeApp()).get(S);
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.deepEqual(g.body.modules.map(m => m.name), ['inventory', 'scan_out', 'kits', 'kit_submissions', 'insights', 'new_look', 'restricted_reports']);
});

test('an owner turns inventory on, then the kiosk; dependencies are enforced', async () => {
    reset();
    as(OWNER);
    let r = await request(storeApp()).put(`${S}/modules/scan_out`).send({ enabled: true });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Inventory on first/);
    r = await request(storeApp()).put(`${S}/modules/inventory`).send({ enabled: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(co().settings.inventory.enabled, true);
    r = await request(storeApp()).put(`${S}/modules/scan_out`).send({ enabled: true });
    assert.equal(r.status, 200);
    assert.ok(fake.db.audit_log.some(a => a.action === 'module_enabled' && a.details.via === 'store' && a.details.by === 'Olivia Owner'));
    // Turning inventory off asks first, because the kiosk builds on it; nothing is deleted.
    r = await request(storeApp()).put(`${S}/modules/inventory`).send({ enabled: false });
    assert.equal(r.status, 409);
    r = await request(storeApp()).put(`${S}/modules/inventory`).send({ enabled: false, confirm_dependents: true });
    assert.equal(r.status, 200);
    assert.equal(co().settings.inventory.enabled, false);
    assert.equal(co().settings.scan_out.enabled, true, 'the kiosk keeps its own setting; it just stops while inventory is off');
});

test('inventory parts can be switched once inventory is on', async () => {
    reset();
    as(OWNER);
    let r = await request(storeApp()).put(`${S}/inventory-features`).send({ features: { transfers: false } });
    assert.equal(r.status, 400);
    await request(storeApp()).put(`${S}/modules/inventory`).send({ enabled: true });
    r = await request(storeApp()).put(`${S}/inventory-features`).send({ features: { transfers: false, nonsense: true } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(co().settings.inventory.features.transfers, false);
    assert.equal(co().settings.inventory.features.counts, true);
    assert.equal(co().settings.inventory.features.nonsense, undefined);
    assert.equal(co().settings.inventory.enabled, true, 'the rest of inventory is untouched');
});

test('an owner switches separate PPG/Sundries invoices, keeping the other email settings', async () => {
    reset();
    co().email_config = { manager_emails: ['m@example.invalid'], attach_invoice: true };
    as(OWNER);
    const r = await request(storeApp()).put(`${S}/invoices`).send({ split_invoices: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(co().email_config, { manager_emails: ['m@example.invalid'], attach_invoice: true, split_invoices: true });
    assert.equal(r.body.split_invoices, true);
});

test('sign-in settings and anything not on the list are never reachable from a store', async () => {
    reset();
    as(OWNER);
    for (const name of ['users', 'activity', 'hide_pricing', 'shopsafe', 'insurance', 'nope']) {
        const r = await request(storeApp()).put(`${S}/modules/${name}`).send({ enabled: true });
        assert.equal(r.status, 403, name);
    }
    assert.ok(!co().settings.users, 'individual logins untouched');
});

test('CHC can lock a customer\'s settings; the owner can then read but not change them', async () => {
    reset();
    let r = await request(adminApp()).put(`/api/admin/companies/${CO}/modules/self-serve`).send({ locked: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(co().settings.self_serve.locked, true);
    as(OWNER);
    r = await request(storeApp()).get(S);
    assert.equal(r.status, 200);
    assert.equal(r.body.locked, true);
    r = await request(storeApp()).put(`${S}/modules/insights`).send({ enabled: true });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /CHC manages these settings/);
    r = await request(storeApp()).put(`${S}/invoices`).send({ split_invoices: true });
    assert.equal(r.status, 403);
    const m = await request(adminApp()).get(`/api/admin/companies/${CO}/modules`);
    assert.equal(m.body.self_serve_locked, true);
    await request(adminApp()).put(`/api/admin/companies/${CO}/modules/self-serve`).send({ locked: false });
    r = await request(storeApp()).put(`${S}/modules/insights`).send({ enabled: true });
    assert.equal(r.status, 200);
});

test('order desk cannot lock or unlock a customer\'s settings', async () => {
    reset();
    authAdmin = ORDER_DESK_MARKHAM;
    const r = await request(adminApp()).put(`/api/admin/companies/${CO}/modules/self-serve`).send({ locked: true });
    assert.equal(r.status, 403);
});

test('a paid option the customer has not subscribed to does not turn on', async () => {
    reset({ companySettings: { billing: { mode: 'paid', entitlements: [] } } });
    as(OWNER);
    const r = await request(storeApp()).put(`${S}/modules/inventory`).send({ enabled: true });
    assert.equal(r.status, 402, JSON.stringify(r.body));
    assert.ok(!(co().settings.inventory && co().settings.inventory.enabled));
});
