/**
 * tests/item-requests.test.js
 *
 * Item requests (migration 072): a customer asks for an item from its store, or
 * CHC staff enter one for a customer who called; the request inbox is emailed;
 * staff close it as Complete (customer told it is ready to order) or Can't
 * supply (customer told why). Through the real store and console routes.
 *
 *   node --test tests/
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { createFakeSupabase } = require('./helpers/fake-supabase');

const ROOT = path.resolve(__dirname, '..');
let fake = createFakeSupabase();
let authCompany = null;
let authUser = null;
let admin = null;
let branchLookupFails = false;
const mail = { created: [], closed: [] };

const supabaseProxy = new Proxy({}, {
    get: (_t, prop) => { const v = fake[prop]; return typeof v === 'function' ? v.bind(fake) : v; }
});

const stubs = {
    [path.join(ROOT, 'utils/supabase.js')]: { supabaseAdmin: supabaseProxy },
    [path.join(ROOT, 'middleware/auth.js')]: {
        requireCompanyAuth: (req, res, next) => {
            if (!authCompany) return res.status(401).json({ error: 'Not authenticated.' });
            req.company = authCompany; req.companyUser = authUser; next();
        },
        requireFullAdmin: (req, res, next) => (['super_admin', 'admin'].includes(req.admin.role)
            ? next() : res.status(403).json({ error: 'Full admin only.' })),
        requireAdminAuth: (req, res, next) => next(), requireSuperAdmin: (req, res, next) => next(),
        requireCompanyAccess: (req, res, next) => next(), requireCompanyUser: (req, res, next) => next(),
        requireCompanyOwner: (req, res, next) => next(), restrictOrderDesk: (req, res, next) => next(),
        requireOrderAccess: (req, res, next) => next()
    },
    [path.join(ROOT, 'utils/sanitize.js')]: {
        stripHtml: (s) => String(s === undefined || s === null ? '' : s).replace(/<[^>]*>/g, ''),
        sanitizeObject: (o) => o,
        isValidUUID: (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || '')),
        generateSlug: (s) => s, validateEmail: () => true
    },
    [path.join(ROOT, 'utils/recipients.js')]: {
        resolveOrderRecipients: async () => ({ to: ['shop@example.invalid'], staffTo: [], customerTo: ['shop@example.invalid'], replyTo: null }),
        validEmails: (l) => l,
        // The real one is covered in tests/email-setup.test.js; here, the shop's
        // branch list straight from the fake tables.
        servingBranchEmails: async (locId) => {
            if (branchLookupFails) throw new Error('network');
            const loc = fake.db.company_locations.find(l => l.id === locId);
            const b = loc && (fake.db.supplier_branches || []).find(x => x.id === loc.supplier_branch_id);
            return b && b.is_active !== false ? b.emails : [];
        }
    },
    [path.join(ROOT, 'utils/email.js')]: {
        sendItemRequestNew: async (o) => { mail.created.push(o); return { sent: true }; },
        sendItemRequestClosed: async (o) => { mail.closed.push(o); return { sent: true }; },
        sendOrderNotification: async () => ({ sent: true }), sendInvoiceReady: async () => {}, sendOrderClosed: async () => {},
        sendLowStockAlert: async () => ({ sent: true }), sendReorderRaised: async () => ({ sent: true }),
        sendOrderNoteAdded: async () => {}, sendContactNote: async () => {}
    },
    [path.join(ROOT, 'utils/order-scope.js')]: {
        isHeadOffice: (r) => ['order_manager', 'sales_director'].includes(r),
        staffDistributorId: () => null,
        staffLocationIds: async (a) => a.loc_ids || [],
        companyInScope: async (req, companyId) => {
            const r = req.admin.role;
            if (r === 'super_admin') return true;
            if (r === 'order_desk') return (req.admin.company_ids || []).includes(companyId);
            return req.admin.company_id === companyId;
        }
    }
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (parent && request.startsWith('.')) {
        const resolved = path.resolve(path.dirname(parent.filename), request);
        for (const key of Object.keys(stubs)) if (key === resolved || key === resolved + '.js') return stubs[key];
    }
    return originalLoad.call(this, request, parent, isMain);
};

const express = require('express');
const request = require('supertest');
const storeRouter = require('../routes/item-requests-store');
const adminRouter = require('../routes/item-requests-admin');

const CO = '11111111-1111-4111-8111-111111111111';
const CO2 = '22222222-2222-4222-8222-222222222222';
const LOC = '33333333-3333-4333-8333-333333333333';
const LOC2 = '33333333-3333-4333-8333-333333333334';
const LOC3 = '33333333-3333-4333-8333-333333333335';
const BR_WOOD = '66666666-6666-4666-8666-666666666601';
const BR_OAK = '66666666-6666-4666-8666-666666666602';
const PROD = '55555555-5555-4555-8555-555555555501';
const DIST = '44444444-4444-4444-8444-444444444444';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);

function reset({ inbox = ['adam@chcpaint.com'] } = {}) {
    fake = createFakeSupabase({
        distributors: [{ id: DIST, name: 'CHC Paint', is_default: true, support_email: 'info@chcpaint.com',
            settings: inbox ? { item_requests: { notify_emails: inbox } } : {} }],
        companies: [
            { id: CO, name: 'Concord Collision', slug: 'concord', distributor_id: DIST },
            { id: CO2, name: 'Weins', slug: 'weins', distributor_id: DIST }],
        company_locations: [
            { id: LOC, company_id: CO, name: 'Concord', is_active: true, supplier_branch_id: BR_WOOD },
            { id: LOC2, company_id: CO2, name: 'Weins 1', is_active: true },
            { id: LOC3, company_id: CO, name: 'Milton', is_active: true, supplier_branch_id: BR_OAK }],
        supplier_branches: [
            { id: BR_WOOD, name: 'Woodbridge', emails: ['gabe@chcpaint.com', 'Fran@chcpaint.com'], is_active: true },
            { id: BR_OAK, name: 'Oakville', emails: ['amarbir@chcpaint.com', 'adam@chcpaint.com'], is_active: true }],
        products: [{ id: PROD, company_id: CO, sku: 'MMM05887', name: '3M EZ Sand', price: 109.99, is_active: true, price_on_request: false }],
        item_requests: [], audit_log: []
    });
    authCompany = { id: CO, name: 'Concord Collision', slug: 'concord' };
    authUser = null;
    admin = { id: 'a1', role: 'super_admin', name: 'Adam B', email: 'adam@chcpaint.com' };
    mail.created = []; mail.closed = [];
    branchLookupFails = false;
}

function app() {
    const a = express(); a.use(express.json());
    a.use('/api/store/:slug/item-requests', storeRouter);
    a.use('/api/admin/item-requests', (req, res, next) => { req.admin = admin; next(); }, adminRouter);
    return a;
}
const rows = () => fake.db.item_requests;
const tick = () => new Promise(r => setTimeout(r, 20));

// ---------------------------------------------------------------------------
// From the store
// ---------------------------------------------------------------------------

test('a shop asks for an item; it is saved under that customer and its branch and the inbox are emailed', async () => {
    reset();
    const r = await request(app()).post('/api/store/concord/item-requests').send({
        item_name: 'Norton SpeedGrip 1 min', part_number: '04615', quantity: '2', notes: 'For bumper repairs',
        location_id: LOC, requested_by_name: 'Pat', requested_by_email: 'Pat@Example.invalid'
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const saved = rows()[0];
    assert.equal(saved.company_id, CO);
    assert.equal(saved.location_id, LOC);
    assert.equal(saved.status, 'open');
    assert.equal(saved.source, 'store');
    assert.equal(saved.requested_by_email, 'pat@example.invalid');
    await tick();
    assert.equal(mail.created.length, 1);
    assert.deepEqual(mail.created[0].to, ['gabe@chcpaint.com', 'fran@chcpaint.com', 'adam@chcpaint.com']);
    assert.equal(mail.created[0].companyName, 'Concord Collision');
    assert.equal(mail.created[0].locationName, 'Concord');
});

test('a request needs an item, and a shop cannot file one under another customer’s location', async () => {
    reset();
    assert.equal((await request(app()).post('/api/store/concord/item-requests').send({ item_name: '  ' })).status, 400);
    assert.equal((await request(app()).post('/api/store/concord/item-requests').send({ item_name: 'Tape', location_id: LOC2 })).status, 400);
    assert.equal((await request(app()).post('/api/store/concord/item-requests').send({ item_name: 'Tape', requested_by_email: 'not-an-email' })).status, 400);
    assert.equal(rows().length, 0);
});

test('photos: up to three real pictures are stored privately and attached to the email; anything else is refused', async () => {
    reset();
    const ok = await request(app()).post('/api/store/concord/item-requests')
        .field('item_name', 'Grey seam sealer').field('location_id', LOC)
        .attach('photos', PNG, 'label.png').attach('photos', PNG, 'can.png');
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.request.photos_saved, 2);
    const stored = Object.keys(fake.__storage['item-request-photos'] || {});
    assert.equal(stored.length, 2);
    assert.ok(stored.every(p => p.startsWith(CO + '/')));
    await tick();
    assert.equal(mail.created[0].photos.length, 2);

    const fakePic = await request(app()).post('/api/store/concord/item-requests')
        .field('item_name', 'Bad').attach('photos', Buffer.from('<svg onload=alert(1)>'), 'x.png');
    assert.equal(fakePic.status, 400);

    const four = await request(app()).post('/api/store/concord/item-requests').field('item_name', 'Many')
        .attach('photos', PNG, 'a.png').attach('photos', PNG, 'b.png').attach('photos', PNG, 'c.png').attach('photos', PNG, 'd.png');
    assert.equal(four.status, 400);
});

test('a shop sees only its own company’s requests, with signed photo links and the linked item once complete', async () => {
    reset();
    fake.db.item_requests.push(
        { id: 'r1', request_no: 7, company_id: CO, location_id: LOC, status: 'complete', item_name: 'EZ Sand', photos: [{ path: `${CO}/r1/1.png`, mime: 'image/png' }],
          product_id: PROD, staff_note: 'Added at $109.99', created_at: '2026-11-20T10:00:00Z' },
        { id: 'r2', request_no: 8, company_id: CO2, location_id: LOC2, status: 'open', item_name: 'Not yours', photos: [], created_at: '2026-11-21T10:00:00Z' });
    const r = await request(app()).get('/api/store/concord/item-requests');
    assert.equal(r.status, 200);
    assert.equal(r.body.requests.length, 1);
    const one = r.body.requests[0];
    assert.equal(one.ref, 'IR-7');
    assert.equal(one.product.sku, 'MMM05887');
    assert.equal(one.staff_note, 'Added at $109.99');
    assert.match(one.photos[0].url, /signed/);
});

test('with no inbox set, requests still reach someone (the distributor’s support address)', async () => {
    reset({ inbox: null });
    await request(app()).post('/api/store/concord/item-requests').send({ item_name: 'Masking tape 2in' });
    await tick();
    assert.deepEqual(mail.created[0].to, ['info@chcpaint.com']);
});

test('each request goes to the branch serving that shop, not another branch (Milton -> Oakville)', async () => {
    reset();
    await request(app()).post('/api/store/concord/item-requests').send({ item_name: 'Uni-wire 1L', location_id: LOC3 });
    await tick();
    // Oakville plus the inbox, with the inbox address only once; Woodbridge is not on it.
    assert.deepEqual(mail.created[0].to, ['amarbir@chcpaint.com', 'adam@chcpaint.com']);
    assert.equal(mail.created[0].locationName, 'Milton');
});

test('a shop logged in to its own location: the request follows that location’s branch', async () => {
    reset();
    authUser = { id: 'u1', location_id: LOC3 };
    await request(app()).post('/api/store/concord/item-requests').send({ item_name: 'Tape', location_id: LOC });
    await tick();
    assert.ok(mail.created[0].to.includes('amarbir@chcpaint.com'));
    assert.ok(!mail.created[0].to.includes('gabe@chcpaint.com'));
});

test('no shop, a shop with no branch, a switched-off branch, or a failed branch lookup: the inbox still gets it', async () => {
    const cases = [
        ['No shop', () => {}, undefined],
        ['No branch', () => { fake.db.company_locations[0].supplier_branch_id = null; }, LOC],
        ['Branch off', () => { fake.db.supplier_branches[0].is_active = false; }, LOC],
        ['Lookup fails', () => { branchLookupFails = true; }, LOC]
    ];
    for (const [item_name, arrange, location_id] of cases) {
        reset(); arrange();
        const r = await request(app()).post('/api/store/concord/item-requests').send({ item_name, location_id });
        assert.equal(r.status, 201, item_name);
        await tick();
        assert.deepEqual(mail.created[0].to, ['adam@chcpaint.com'], item_name);
    }
});

test('staff must pick the shop for a customer with several, so a branch is emailed (IR-19)', async () => {
    reset();
    const no = await request(app()).post('/api/admin/item-requests').send({ company_id: CO, item_name: 'Wave Wire Thin', received_via: 'phone' });
    assert.equal(no.status, 400);
    assert.equal(no.body.code, 'shop_required');
    assert.equal(rows().length, 0);
    const ok = await request(app()).post('/api/admin/item-requests').send({ company_id: CO, location_id: LOC3, item_name: 'Wave Wire Thin', received_via: 'phone' });
    assert.equal(ok.status, 201);
    await tick();
    assert.ok(mail.created[0].to.includes('amarbir@chcpaint.com'));
});

test('a customer with one shop: the request is filed under it without asking, from the console or the store', async () => {
    reset();
    fake.db.company_locations = fake.db.company_locations.filter(l => l.id !== LOC3);
    const staff = await request(app()).post('/api/admin/item-requests').send({ company_id: CO, item_name: 'Tape', received_via: 'phone' });
    assert.equal(staff.status, 201);
    assert.equal(rows()[0].location_id, LOC);
    const store = await request(app()).post('/api/store/concord/item-requests').send({ item_name: 'Gloves' });
    assert.equal(store.status, 201);
    assert.equal(rows().find(r => r.item_name === 'Gloves').location_id, LOC);
    await tick();
    assert.ok(mail.created.every(m => m.to.includes('gabe@chcpaint.com')));
});

test('a switched-off shop does not count: one open shop left means that one is used', async () => {
    reset();
    fake.db.company_locations.find(l => l.id === LOC3).is_active = false;
    const r = await request(app()).post('/api/admin/item-requests').send({ company_id: CO, item_name: 'Tape', received_via: 'phone' });
    assert.equal(r.status, 201);
    assert.equal(rows()[0].location_id, LOC);
});

test('with "New item requests" switched off for staff, the branch is not emailed either', async () => {
    reset();
    fake.db.distributors[0].settings.staff_emails = { steps: { item_request: false }, domains: ['chcpaint.com'] };
    await request(app()).post('/api/store/concord/item-requests').send({ item_name: 'Tape', location_id: LOC });
    await tick();
    assert.ok(!(mail.created[0] ? mail.created[0].to : []).some(e => e.endsWith('@chcpaint.com')));
});

// ---------------------------------------------------------------------------
// In the console
// ---------------------------------------------------------------------------

test('staff enter a request for a customer who called; it is marked as entered by them and the inbox is emailed', async () => {
    reset();
    admin = { id: 'd1', role: 'order_desk', name: 'Desk Dana', email: 'dana@chcpaint.com', company_ids: [CO], loc_ids: [LOC] };
    const r = await request(app()).post('/api/admin/item-requests').send({
        company_id: CO, location_id: LOC, item_name: 'PPG T4034', received_via: 'phone', requested_by_name: 'Louie'
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const saved = rows()[0];
    assert.equal(saved.source, 'staff');
    assert.equal(saved.received_via, 'phone');
    assert.equal(saved.entered_by_name, 'Desk Dana');
    await tick();
    assert.equal(mail.created.length, 1);
    assert.deepEqual(mail.created[0].to, ['gabe@chcpaint.com', 'fran@chcpaint.com', 'adam@chcpaint.com']);

    // ...but not for a customer outside their branch.
    const no = await request(app()).post('/api/admin/item-requests').send({ company_id: CO2, item_name: 'X', received_via: 'phone' });
    assert.equal(no.status, 403);
});

test('the console list is scoped to customers the account can see, and counts what is open', async () => {
    reset();
    fake.db.item_requests.push(
        { id: 'r1', request_no: 1, company_id: CO, status: 'open', item_name: 'A', photos: [], created_at: '2026-11-20T10:00:00Z' },
        { id: 'r2', request_no: 2, company_id: CO2, status: 'open', item_name: 'B', photos: [], created_at: '2026-11-21T10:00:00Z' },
        { id: 'r3', request_no: 3, company_id: CO, status: 'complete', item_name: 'C', photos: [], created_at: '2026-11-19T10:00:00Z' });
    const all = await request(app()).get('/api/admin/item-requests?status=open');
    assert.equal(all.body.requests.length, 2);
    assert.equal(all.body.counts.open, 2);
    admin = { id: 'd1', role: 'order_desk', name: 'Desk', company_ids: [CO], loc_ids: [LOC] };
    fake.db.company_locations[0].company_id = CO;
    const desk = await request(app()).get('/api/admin/item-requests?status=all');
    assert.deepEqual(desk.body.requests.map(r => r.item_name).sort(), ['A', 'C']);
});

test('Complete links the item and emails the requester that it is ready to order', async () => {
    reset();
    fake.db.item_requests.push({ id: '66666666-6666-4666-8666-666666666601', request_no: 12, company_id: CO, location_id: LOC,
        status: 'open', item_name: 'EZ Sand', requested_by_email: 'pat@example.invalid', photos: [], created_at: '2026-11-20T10:00:00Z' });
    const r = await request(app()).put('/api/admin/item-requests/66666666-6666-4666-8666-666666666601')
        .send({ status: 'complete', product_id: PROD, staff_note: 'Added at $109.99' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.notified, true);
    const row = rows()[0];
    assert.equal(row.status, 'complete');
    assert.equal(row.product_id, PROD);
    assert.equal(row.closed_by_name, 'Adam B');
    assert.ok(row.customer_notified_at);
    assert.equal(mail.closed.length, 1);
    assert.deepEqual(mail.closed[0].to, ['pat@example.invalid']);
    assert.equal(mail.closed[0].outcome, 'complete');
    assert.equal(mail.closed[0].product.sku, 'MMM05887');
    assert.match(mail.closed[0].storeUrl, /\/store\/concord$/);
});

test('Can’t supply needs a reason; with no requester email the shop’s contacts are told; an item from another customer cannot be linked', async () => {
    reset();
    fake.db.item_requests.push({ id: '66666666-6666-4666-8666-666666666602', request_no: 13, company_id: CO, status: 'open',
        item_name: 'Discontinued thing', photos: [], created_at: '2026-11-20T10:00:00Z' });
    const url = '/api/admin/item-requests/66666666-6666-4666-8666-666666666602';
    assert.equal((await request(app()).put(url).send({ status: 'cannot_supply' })).status, 400);
    fake.db.products.push({ id: '55555555-5555-4555-8555-555555555599', company_id: CO2, sku: 'X', name: 'Other customer item', is_active: true });
    assert.equal((await request(app()).put(url).send({ status: 'complete', product_id: '55555555-5555-4555-8555-555555555599' })).status, 400);
    const r = await request(app()).put(url).send({ status: 'cannot_supply', staff_note: 'Discontinued by the maker.' });
    assert.equal(r.status, 200);
    assert.deepEqual(mail.closed[0].to, ['shop@example.invalid']);
    assert.equal(mail.closed[0].staffNote, 'Discontinued by the maker.');
});

test('the inbox list: anyone sees it, only a full admin changes it, and it must hold real addresses', async () => {
    reset();
    const g = await request(app()).get('/api/admin/item-requests/settings');
    assert.deepEqual(g.body.notify_emails, ['adam@chcpaint.com']);
    assert.equal((await request(app()).put('/api/admin/item-requests/settings').send({ notify_emails: 'adam@chcpaint.com, nope' })).status, 400);
    assert.equal((await request(app()).put('/api/admin/item-requests/settings').send({ notify_emails: '' })).status, 400);
    const ok = await request(app()).put('/api/admin/item-requests/settings').send({ notify_emails: 'adam@chcpaint.com, Daniel@chcpaint.com' });
    assert.equal(ok.status, 200);
    assert.deepEqual(fake.db.distributors[0].settings.item_requests.notify_emails, ['adam@chcpaint.com', 'daniel@chcpaint.com']);
    admin = { id: 'd1', role: 'order_desk', name: 'Desk' };
    assert.equal((await request(app()).put('/api/admin/item-requests/settings').send({ notify_emails: 'x@y.com' })).status, 403);
});

test('the sidebar badge counts waiting requests for the customers this account can see', async () => {
    reset();
    fake.db.item_requests.push(
        { id: '66666666-6666-4666-8666-666666666611', request_no: 21, company_id: CO, status: 'open', item_name: 'A', photos: [], created_at: '2026-11-20T10:00:00Z' },
        { id: '66666666-6666-4666-8666-666666666612', request_no: 22, company_id: CO, status: 'complete', item_name: 'B', photos: [], created_at: '2026-11-20T10:00:00Z' },
        { id: '66666666-6666-4666-8666-666666666613', request_no: 23, company_id: CO2, status: 'open', item_name: 'C', photos: [], created_at: '2026-11-20T10:00:00Z' });
    const all = await request(app()).get('/api/admin/item-requests/count');
    assert.equal(all.status, 200);
    assert.equal(all.body.open, 2);
    admin = { id: 'a2', role: 'admin', name: 'Shop admin', company_id: CO2 };
    assert.equal((await request(app()).get('/api/admin/item-requests/count')).body.open, 1);
});

test('the request form’s customer picker: everyone for head office, only their own shops’ customers for the order desk', async () => {
    reset();
    const all = await request(app()).get('/api/admin/item-requests/customers');
    assert.equal(all.status, 200);
    assert.deepEqual(all.body.companies.map(c => c.name).sort(), ['Concord Collision', 'Weins']);
    assert.deepEqual(all.body.companies.find(c => c.id === CO).locations.map(l => l.name).sort(), ['Concord', 'Milton']);
    admin = { id: 'd1', role: 'order_desk', name: 'Desk', loc_ids: [LOC2] };
    const desk = await request(app()).get('/api/admin/item-requests/customers');
    assert.deepEqual(desk.body.companies.map(c => c.name), ['Weins']);
});

// ---------------------------------------------------------------------------
// Complete only once it is really on their list (IR-7, Dec 2026), and adding
// it from the master list in one step.
// ---------------------------------------------------------------------------
const LIB = '77777777-7777-4777-8777-777777777701';
const LIB_DUP = '77777777-7777-4777-8777-777777777702';
const REQ = '66666666-6666-4666-8666-666666666611';
function withRequest(extra = {}) {
    fake.db.item_requests.push({ id: REQ, request_no: 7, company_id: CO, location_id: LOC, status: 'open',
        item_name: 'Tool & Equipment Cleaner 5Gal', part_number: 'CHC157-19', requested_by_email: 'bill@example.invalid',
        photos: [], created_at: '2026-12-02T15:09:43Z', ...extra });
    fake.db.item_library.push(
        { id: LIB, distributor_id: DIST, sku: 'CHC157-19', sku_key: 'CHC15719', name: '* Tool & Equipment Cleaner 5Gal', brand: null,
          vendor_code: 'CHC', barcode: '621301550430', unit: 'EACH', case_qty: 1, list_price: 79.99, is_active: true },
        { id: LIB_DUP, distributor_id: DIST, sku: 'MMM-05887', sku_key: 'MMM05887', name: '3M EZ Sand', brand: '3M',
          vendor_code: 'MMM', barcode: null, unit: 'each', case_qty: 1, list_price: 99, is_active: true });
}
const URL7 = `/api/admin/item-requests/${REQ}`;

test('THE IR-7 BUG: Complete with nothing linked is refused, and the customer is not told it is ready', async () => {
    reset(); withRequest();
    const r = await request(app()).put(URL7).send({ status: 'complete', staff_note: '79.99' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'needs_product');
    assert.equal(rows()[0].status, 'open');
    assert.equal(rows()[0].customer_notified_at, undefined);
    assert.equal(mail.closed.length, 0);
});

test('an item that is switched off on their list cannot be used to complete a request', async () => {
    reset(); withRequest();
    fake.db.products[0].is_active = false;
    const r = await request(app()).put(URL7).send({ status: 'complete', product_id: PROD });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'product_off');
    assert.equal(mail.closed.length, 0);
});

test('a request already linked to an item on their list can be completed without picking it again', async () => {
    reset(); withRequest({ product_id: PROD });
    const r = await request(app()).put(URL7).send({ status: 'complete' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(mail.closed.length, 1);
    assert.equal(mail.closed[0].product.sku, 'MMM05887');
});

test('one step: a full admin adds the master item at their price, with its barcode, and links it; nobody is emailed until Complete', async () => {
    reset(); withRequest();
    const s = await request(app()).get(`${URL7}/master?q=CHC157`);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const hit = s.body.items.find(i => i.id === LIB);
    assert.ok(hit, 'found in the master list');
    assert.equal(hit.name, 'Tool & Equipment Cleaner 5Gal', 'the leading "* " is not shown');
    assert.equal(hit.already_in_catalogue, false);

    assert.equal((await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB })).status, 400, 'a price is needed');
    const a = await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB, price: 79.99, category: 'Solvents/Chemicals' });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    const p = fake.db.products.find(x => x.sku === 'CHC157-19');
    assert.equal(p.company_id, CO);
    assert.equal(p.price, 79.99);
    assert.equal(p.category, 'Solvents/Chemicals');
    assert.equal(p.name, 'Tool & Equipment Cleaner 5Gal');
    assert.equal(p.is_active, true);
    assert.equal(fake.db.product_barcodes.find(b => b.product_id === p.id).barcode, '621301550430');
    assert.equal(rows()[0].product_id, p.id);
    assert.equal(rows()[0].status, 'open', 'adding does not close the request');
    assert.equal(mail.closed.length, 0, 'and does not email anyone');

    const c = await request(app()).put(URL7).send({ status: 'complete' });
    assert.equal(c.status, 200);
    assert.equal(mail.closed.length, 1);
    assert.equal(mail.closed[0].product.sku, 'CHC157-19');
});

test('adding a part number they already have links that item (switching it back on) instead of making a duplicate', async () => {
    reset(); withRequest();
    fake.db.products[0].is_active = false;
    const a = await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB_DUP, price: 1 });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.existing, true);
    assert.equal(fake.db.products.filter(x => x.company_id === CO).length, 1);
    assert.equal(fake.db.products[0].is_active, true);
    assert.equal(fake.db.products[0].price, 109.99, 'their price is left alone');
    assert.equal(rows()[0].product_id, PROD);
});

test('the order desk adds a requested item itself, at the master list price, and then completes the request', async () => {
    reset(); withRequest();
    admin = { id: 'd1', role: 'order_desk', name: 'Eric', company_ids: [CO], loc_ids: [LOC] };
    const list = await request(app()).get('/api/admin/item-requests');
    assert.equal(list.body.can_add_products, true);
    assert.equal(list.body.can_set_price, false);
    assert.equal((await request(app()).put(URL7).send({ status: 'complete' })).status, 400, 'still nothing on their list');
    const s = await request(app()).get(`${URL7}/master?q=CHC157`);
    assert.equal(s.status, 200);
    const a = await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB, price: 1.00 });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    const p = fake.db.products.find(x => x.sku === 'CHC157-19');
    assert.equal(p.price, 79.99, 'a desk account always adds at the list price, whatever it sends');
    assert.match(a.body.message, /\$79\.99/);
    const audit = fake.db.audit_log.find(x => x.action === 'item_request_product_added');
    assert.equal(audit.details.by_role, 'order_desk');
    const c = await request(app()).put(URL7).send({ status: 'complete' });
    assert.equal(c.status, 200);
    assert.equal(mail.closed.length, 1);
});

test('a branch manager on the desk may set the customer’s own price when adding', async () => {
    reset(); withRequest();
    admin = { id: 'd2', role: 'order_desk', name: 'Carlos', is_branch_manager: true, company_ids: [CO], loc_ids: [LOC] };
    assert.equal((await request(app()).get('/api/admin/item-requests')).body.can_set_price, true);
    const a = await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB, price: 72.5 });
    assert.equal(a.status, 201);
    assert.equal(fake.db.products.find(x => x.sku === 'CHC157-19').price, 72.5);
});

test('with no list price on the master, a desk account is told to ask a manager and nothing is added', async () => {
    reset(); withRequest();
    fake.db.item_library.find(i => i.id === LIB).list_price = null;
    admin = { id: 'd1', role: 'order_desk', name: 'Eric', company_ids: [CO], loc_ids: [LOC] };
    const a = await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB, price: 50 });
    assert.equal(a.status, 400);
    assert.equal(a.body.code, 'needs_manager_price');
    assert.equal(fake.db.products.length, 1);
});

test('a desk account cannot add items for a customer its branch does not serve', async () => {
    reset(); withRequest({ company_id: CO2, location_id: LOC2 });
    admin = { id: 'd1', role: 'order_desk', name: 'Eric', company_ids: [CO], loc_ids: [LOC] };
    assert.equal((await request(app()).get(`${URL7}/master?q=CHC157`)).status, 404);
    assert.equal((await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB })).status, 404);
    assert.equal(fake.db.products.length, 1);
});

test('a master item can only be added for a customer this account can see', async () => {
    reset(); withRequest({ company_id: CO2, location_id: LOC2 });
    admin = { id: 'a2', role: 'admin', name: 'Other admin', company_id: CO };
    assert.equal((await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB, price: 79.99 })).status, 404);
    assert.equal(fake.db.products.length, 1);
});

// ---------------------------------------------------------------------------
// Forgiving search (IR-17, Dec 2026): the shop asked for "TOP 72.368, AIR HOSE
// 3/8 X 50 X 1/4 MNPT YELLOW"; it is listed as TRG72-368 "Easyflex Hose Yellow
// 50'", so neither search found it and the request could not be completed.
// ---------------------------------------------------------------------------
const HOSE = '55555555-5555-4555-8555-555555555599';
const LIB_HOSE = '77777777-7777-4777-8777-777777777799';
function withHose() {
    reset(); withRequest({ item_name: 'AIR HOSE 3/8 X 50 X 1/4 MNPT YELLOW', part_number: 'TOP 72.368' });
    fake.db.products.push({ id: HOSE, company_id: CO, sku: 'TRG72-368', name: "Easyflex Hose Yellow 50'", price: 105.99, is_active: true, price_on_request: false },
        { id: '55555555-5555-4555-8555-555555555598', company_id: CO, sku: 'TRG72-366', name: 'Easyflow Air Hose 3/8in x 35ft', price: 50, is_active: true, price_on_request: false });
    fake.db.item_library.push({ id: LIB_HOSE, distributor_id: DIST, sku: 'TRG72-368', sku_key: 'TRG72368', name: "Easyflex Hose Yellow 50'",
        brand: 'Topring', vendor_code: 'TRG', unit: 'EACH', case_qty: 1, list_price: 69.99, is_active: true });
}
const onList = (q) => request(app()).get('/api/admin/item-requests/products?' + new URLSearchParams({ company_id: CO, q }).toString());

test('their list: the part number as the shop wrote it finds the item under our part number', async () => {
    withHose();
    const r = await onList('TOP 72.368');
    assert.equal(r.status, 200);
    assert.equal(r.body.products[0].sku, 'TRG72-368');
    assert.equal(r.body.products.length, 1, 'only the part-number match, not every hose');
});

test('their list: the description as the shop wrote it ranks the closest name first', async () => {
    withHose();
    const r = await onList('AIR HOSE 3/8 X 50 X 1/4 MNPT YELLOW');
    assert.ok(r.body.products.length >= 1);
    assert.ok(r.body.products.some(p => p.sku === 'TRG72-368'));
    assert.ok(!r.body.products.some(p => p.sku === 'MMM05887'), 'nothing that shares no word');
});

test('their list: an exact search still works the plain way', async () => {
    withHose();
    const r = await onList('Easyflex');
    assert.deepEqual(r.body.products.map(p => p.sku), ['TRG72-368']);
});

test('the master list: the shop’s part number finds it and says it is already on their list, so it can be linked', async () => {
    withHose();
    const r = await request(app()).get(`${URL7}/master?q=${encodeURIComponent('TOP 72.368')}`);
    assert.equal(r.status, 200);
    const hit = r.body.items.find(i => i.id === LIB_HOSE);
    assert.ok(hit, 'found');
    assert.equal(hit.already_in_catalogue, true);
    assert.equal(hit.existing_product_id, HOSE);
    // ...and linking it lets the request be completed.
    const a = await request(app()).post(`${URL7}/add-from-master`).send({ library_id: LIB_HOSE });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const c = await request(app()).put(URL7).send({ status: 'complete' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
});

test('the master list: the description alone still finds it by its words', async () => {
    withHose();
    const r = await request(app()).get(`${URL7}/master?q=${encodeURIComponent('AIR HOSE 3/8 X 50 X 1/4 MNPT YELLOW')}`);
    assert.ok(r.body.items.some(i => i.id === LIB_HOSE));
});

test('searchTerms: part numbers in several spellings, plain words without the noise', () => {
    const IRu = require('../utils/item-requests');
    const t = IRu.searchTerms('TOP 72.368 AIR HOSE 3/8 X 50 MNPT');
    assert.ok(t.parts.includes('72-368') && t.parts.includes('72368'));
    assert.deepEqual(t.words, ['top', 'air', 'hose']);
    assert.ok(!t.parts.includes('3/8') && !t.parts.includes('50'));
});
