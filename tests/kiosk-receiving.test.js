/**
 * tests/kiosk-receiving.test.js
 *
 * Receiving at the scan-out kiosk (migration 081): a manager switches
 * receiving on for one tablet; someone scans their ID badge, taps Receive
 * Stock, picks the CHC order that arrived (or "not on a CHC order"), scans
 * what came in and confirms.
 *
 * What these protect:
 *   - receiving is off on every tablet until switched on, per tablet;
 *   - a tablet sees and receives only its own shop's orders, and no prices;
 *   - a receipt against an order goes through the store's receiving code, so
 *     the order shows what arrived and usage reports do not count it twice;
 *   - every movement names the badge and the tablet;
 *   - a resent basket is never received twice.
 *
 *   node --test tests/kiosk-receiving.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');
const crypto = require('node:crypto');

const { createFakeSupabase } = require('./helpers/fake-supabase');

// ------------------------------------------------------------------
// Stubs, installed before the routes are required.
// ------------------------------------------------------------------
const ROOT = path.resolve(__dirname, '..');
let fake = createFakeSupabase();

const supabaseProxy = new Proxy({}, {
    get: (_t, prop) => {
        const v = fake[prop];
        return typeof v === 'function' ? v.bind(fake) : v;
    }
});

const stubs = {
    [path.join(ROOT, 'utils/supabase.js')]: { supabaseAdmin: supabaseProxy },
    [path.join(ROOT, 'middleware/auth.js')]: {
        requireCompanyAuth: (req, res) => res.status(401).json({ error: 'Not authenticated.' }),
        requireAdminAuth: (req, res, next) => next(),
        requireSuperAdmin: (req, res, next) => next(),
        requireCompanyAccess: (req, res, next) => next()
    },
    [path.join(ROOT, 'utils/email.js')]: {
        sendOrderNotification: async () => {},
        sendInvoiceReady: async () => {},
        sendOrderClosed: async () => {},
        sendLowStockAlert: async () => {}
    },
    [path.join(ROOT, 'middleware/upload.js')]: {
        catalogUpload: { single: () => (req, res, next) => next() },
        logoUpload: { single: () => (req, res, next) => next() },
        invoiceUpload: { single: () => (req, res, next) => next() }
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

const express = require('express');
const request = require('supertest');
const kioskRouter = require('../routes/kiosk');
const adminRouter = require('../routes/scan-out-admin');
const so = require('../utils/scan-out');
const modules = require('../utils/modules');

// ------------------------------------------------------------------
// Fixtures
// ------------------------------------------------------------------
const CO        = '11111111-1111-4111-8111-111111111111';
const LOC       = '33333333-3333-4333-8333-333333333333';
const LOC2      = '33333333-3333-4333-8333-333333333334';
const P_MASK    = '55555555-5555-4555-8555-555555555555';
const P_TAPE    = '66666666-6666-4666-8666-666666666666';
const P_EXTRA   = '77777777-7777-4777-8777-777777777777';
const P_OFF     = '77777777-7777-4777-8777-777777777778';
const BADGE_ID  = '99999999-9999-4999-8999-999999999991';
const DEVICE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ORDER_HERE  = 'cccccccc-cccc-4ccc-8ccc-cccccccccc01';
const ORDER_OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccc02';
const ORDER_NEW   = 'cccccccc-cccc-4ccc-8ccc-cccccccccc03';
const ORDER_NOLOC = 'cccccccc-cccc-4ccc-8ccc-cccccccccc04';
const SESSION   = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01';
const SESSION2  = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02';

const TOKEN = so.newKioskToken();
const BADGE_CODE = 'ID-NICK2345';

function seed({ allowReceive = true, scanOut = {}, inv = {} } = {}) {
    const line = (pid, sku, name, quantity) => ({ product_id: pid, sku, name, quantity, unit_price: 9.99 });
    return createFakeSupabase({
        companies: [
            { id: CO, name: 'CHC Test', slug: 'chc-test', is_active: true,
              settings: {
                  inventory: { enabled: true, auto_draft: false, allow_negative: false, ...inv },
                  scan_out: { enabled: true, require_badge: true, ...scanOut }
              } }
        ],
        company_locations: [
            { id: LOC, company_id: CO, name: 'Oakville', is_active: true, restrict_to_category: null },
            { id: LOC2, company_id: CO, name: 'Burlington', is_active: true, restrict_to_category: null }
        ],
        products: [
            { id: P_MASK, company_id: CO, sku: 'MASK-1', name: 'Respirator mask', brand: '3M', price: 49.5, unit: 'ea', is_active: true },
            { id: P_TAPE, company_id: CO, sku: 'TAPE-18', name: 'Masking tape 18mm', brand: '3M', price: 3.2, unit: 'roll', is_active: true },
            { id: P_EXTRA, company_id: CO, sku: 'EXTRA-1', name: 'Tack cloth', brand: 'Norton', price: 2, unit: 'ea', is_active: true },
            { id: P_OFF, company_id: CO, sku: 'OFF-1', name: 'Discontinued item', price: 2, is_active: false }
        ],
        product_barcodes: [
            { id: 'b1', product_id: P_MASK, barcode: '0051131020474', symbology: 'ean_13', is_primary: true },
            { id: 'b2', product_id: P_EXTRA, barcode: '0636425061182', symbology: 'ean_13', is_primary: true }
        ],
        inventory_levels: [
            { id: 'l1', company_id: CO, location_id: LOC, product_id: P_MASK, on_hand: 10, is_tracked: true },
            { id: 'l2', company_id: CO, location_id: LOC, product_id: P_TAPE, on_hand: 0, is_tracked: true }
        ],
        orders: [
            { id: ORDER_HERE, company_id: CO, order_number: 'CHC-1001', po_number: 'PO-7', status: 'processing', location_id: LOC, location: 'Oakville',
              items: [line(P_MASK, 'MASK-1', 'Respirator mask', 4), line(P_TAPE, 'TAPE-18', 'Masking tape 18mm', 10)], total: 140, created_at: '2026-12-18T15:00:00Z' },
            { id: ORDER_OTHER, company_id: CO, order_number: 'CHC-1002', status: 'processing', location_id: LOC2, location: 'Burlington',
              items: [line(P_MASK, 'MASK-1', 'Respirator mask', 2)], total: 99, created_at: '2026-12-18T16:00:00Z' },
            { id: ORDER_NEW, company_id: CO, order_number: 'CHC-1003', status: 'pending', location_id: LOC, location: 'Oakville',
              items: [line(P_MASK, 'MASK-1', 'Respirator mask', 1)], total: 49.5, created_at: '2026-12-19T16:00:00Z' },
            { id: ORDER_NOLOC, company_id: CO, order_number: 'CHC-1004', status: 'out_on_delivery', location_id: null, location: '',
              items: [line(P_TAPE, 'TAPE-18', 'Masking tape 18mm', 5)], total: 16, created_at: '2026-12-17T16:00:00Z' }
        ],
        kiosk_devices: [
            { id: DEVICE_ID, company_id: CO, location_id: LOC, name: 'Nick Test',
              token_hash: so.hashKioskToken(TOKEN), token_hint: TOKEN.slice(-4), is_active: true,
              allow_scan: true, allow_order: true, ...(allowReceive === null ? {} : { allow_receive: allowReceive }) }
        ],
        kiosk_badges: [
            { id: BADGE_ID, company_id: CO, name: 'Nick Vo', trade: 'painter', badge_code: BADGE_CODE, is_active: true }
        ]
    });
}

function kioskApp() {
    const a = express();
    a.use(express.json());
    a.use('/api/kiosk', kioskRouter);
    return a;
}
function adminApp() {
    const a = express();
    a.use(express.json());
    a.use((req, res, next) => { req.admin = { id: 'admin-1' }; next(); });
    a.use('/api/admin/companies/:companyId/inventory/scan-out', adminRouter);
    return a;
}
const get = (url, token = TOKEN) => request(kioskApp()).get(url).set('X-Kiosk-Token', token);
const post = (url, body, token = TOKEN) => request(kioskApp()).post(url).set('X-Kiosk-Token', token).send(body);
const A = `/api/admin/companies/${CO}/inventory/scan-out`;
const onHand = (pid, loc = LOC) => Number((fake.db.inventory_levels.find(l => l.product_id === pid && l.location_id === loc) || {}).on_hand || 0);
const receives = () => fake.db.stock_movements.filter(m => m.movement_type === 'receive');

// ==================================================================
// The switch
// ==================================================================
test('receiving is off on a tablet until a manager switches it on', async () => {
    fake = seed({ allowReceive: null });                    // a tablet as migration 081 leaves it: no value set
    assert.equal((await get('/api/kiosk/session')).body.receiving, false);
    let r = await get('/api/kiosk/receive/orders');
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'receive_off');
    r = await post('/api/kiosk/receive', { session_id: SESSION, badge_code: BADGE_CODE, items: [{ product_id: P_MASK, quantity: 1 }] });
    assert.equal(r.status, 403);
    assert.equal(receives().length, 0);

    // The console (and the Manage screen, same route) switches it on for one tablet.
    const on = await request(adminApp()).put(`${A}/devices/${DEVICE_ID}`).send({ allow_receive: true });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.match(on.body.message, /receiving is on/);
    assert.equal((await request(adminApp()).get(A)).body.devices[0].allow_receive, true);
    const s = (await get('/api/kiosk/session')).body;
    assert.equal(s.receiving, true);
    assert.equal(s.receive_orders, true);

    assert.equal((await request(adminApp()).put(`${A}/devices/${DEVICE_ID}`).send({ allow_receive: 'yes' })).status, 400);
    const off = await request(adminApp()).put(`${A}/devices/${DEVICE_ID}`).send({ allow_receive: false });
    assert.match(off.body.message, /receiving is off/);
    assert.equal((await get('/api/kiosk/session')).body.receiving, false);
});

// ==================================================================
// Orders on their way
// ==================================================================
test('the tablet lists only orders on their way to its own shop, with no prices', async () => {
    fake = seed();
    const r = await get('/api/kiosk/receive/orders');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.orders.map(o => o.order_number).sort(), ['CHC-1001', 'CHC-1004'],
        'this shop’s processing order and the one with no shop; not Burlington’s, not the one CHC has not started');
    const json = JSON.stringify(r.body);
    assert.ok(!/price|total"|subtotal|9\.99|140/.test(json.replace(/ordered_total|received_total/g, '')), 'no money reaches the tablet');

    const d = await get(`/api/kiosk/receive/orders/${ORDER_HERE}`);
    assert.equal(d.status, 200);
    assert.deepEqual(d.body.lines.map(l => [l.sku, l.quantity_ordered, l.remaining]), [['MASK-1', 4, 4], ['TAPE-18', 10, 10]]);
    assert.ok(!JSON.stringify(d.body).includes('9.99'));

    assert.equal((await get(`/api/kiosk/receive/orders/${ORDER_OTHER}`)).status, 404, 'another shop’s order');
    assert.equal((await get('/api/kiosk/receive/orders/not-a-uuid')).status, 400);
});

// ==================================================================
// Receiving against an order
// ==================================================================
test('a delivery is received against its order, under the badge, and a resend is not received twice', async () => {
    fake = seed();
    const body = { session_id: SESSION, order_id: ORDER_HERE, items: [
        { product_id: P_MASK, quantity: 4, scanned_barcode: '0051131020474' },
        { product_id: P_TAPE, quantity: 6 },
        { product_id: P_EXTRA, quantity: 1 }
    ] };

    let r = await post('/api/kiosk/receive', body);
    assert.equal(r.status, 400, 'the badge comes first');
    assert.equal(r.body.code, 'badge_required');

    r = await post('/api/kiosk/receive', { ...body, badge_code: BADGE_CODE });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.person, 'Nick Vo');
    assert.equal(r.body.order_number, 'CHC-1001');
    assert.equal(r.body.results.find(x => x.product_id === P_EXTRA).not_on_order, true);

    assert.equal(onHand(P_MASK), 14);
    assert.equal(onHand(P_TAPE), 6);
    assert.equal(onHand(P_EXTRA), 1);
    const mv = receives();
    assert.equal(mv.length, 3);
    for (const m of mv) {
        assert.equal(m.source_doc_type, 'order_receive', 'counted as the order arriving, so usage reports do not count it twice');
        assert.equal(m.source_doc_id, ORDER_HERE);
        assert.equal(m.actor_type, 'kiosk');
        assert.equal(m.actor_label, 'Nick Vo');
        assert.equal(m.badge_id, BADGE_ID);
        assert.equal(m.kiosk_device_id, DEVICE_ID);
        assert.equal(m.location_id, LOC);
    }
    const receipts = fake.db.order_receipts;
    assert.equal(receipts.length, 3);
    assert.ok(receipts.every(x => x.session_id === SESSION && x.order_id === ORDER_HERE));
    assert.equal(receipts.find(x => x.product_id === P_EXTRA).unexpected_item, true);

    // The connection dropped and the tablet sends the same basket again.
    r = await post('/api/kiosk/receive', { ...body, badge_code: BADGE_CODE });
    assert.equal(r.status, 201);
    assert.ok(r.body.results.every(x => x.ok && x.duplicate));
    assert.equal(receives().length, 3, 'nothing received twice');
    assert.equal(onHand(P_MASK), 14);

    // The order now shows what is still owed.
    const d = await get(`/api/kiosk/receive/orders/${ORDER_HERE}`);
    assert.deepEqual(d.body.lines.map(l => [l.sku, l.remaining]), [['MASK-1', 0], ['TAPE-18', 4]]);
});

test('an order for another shop, or one CHC has not started, cannot be received from the tablet', async () => {
    fake = seed();
    const base = { session_id: SESSION, badge_code: BADGE_CODE, items: [{ product_id: P_MASK, quantity: 1 }] };
    assert.equal((await post('/api/kiosk/receive', { ...base, order_id: ORDER_OTHER })).status, 404);
    const r = await post('/api/kiosk/receive', { ...base, order_id: ORDER_NEW });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /not been processed/);
    assert.equal(receives().length, 0);
});

// ==================================================================
// Receiving that is not on a CHC order
// ==================================================================
test('stock not on a CHC order is a plain receipt, once per basket', async () => {
    fake = seed({ scanOut: { require_badge: false } });
    const body = { session_id: SESSION2, items: [{ product_id: P_EXTRA, quantity: 3 }, { product_id: P_EXTRA, quantity: 2 }, { product_id: P_OFF, quantity: 1 }] };
    let r = await post('/api/kiosk/receive', body);
    assert.equal(r.status, 207, JSON.stringify(r.body));
    assert.equal(r.body.results.find(x => x.product_id === P_OFF).ok, false, 'an inactive item is refused, the rest go in');
    assert.equal(onHand(P_EXTRA), 5, 'repeat scans of one item are merged');
    const m = receives()[0];
    assert.equal(m.source_doc_type, 'kiosk_receive');
    assert.equal(m.source_doc_id, SESSION2);
    assert.equal(m.actor_label, 'Kiosk — Nick Test', 'no badge needed here, so the tablet is named');
    assert.equal(m.actor_type, 'kiosk');

    r = await post('/api/kiosk/receive', { ...body, items: body.items.slice(0, 2) });
    assert.equal(r.status, 201);
    assert.ok(r.body.results.every(x => x.duplicate));
    assert.equal(onHand(P_EXTRA), 5);
});

test('with the store’s Receiving switched off, the tablet still takes plain receipts but not against orders', async () => {
    fake = seed({ inv: { features: { receiving: false } } });
    const s = (await get('/api/kiosk/session')).body;
    assert.equal(s.receiving, true);
    assert.equal(s.receive_orders, false);
    const list = await get('/api/kiosk/receive/orders');
    assert.deepEqual(list.body, { orders: [], orders_available: false });
    const r = await post('/api/kiosk/receive', { session_id: SESSION, badge_code: BADGE_CODE, order_id: ORDER_HERE, items: [{ product_id: P_MASK, quantity: 1 }] });
    assert.equal(r.status, 403);
    const ok = await post('/api/kiosk/receive', { session_id: SESSION, badge_code: BADGE_CODE, items: [{ product_id: P_MASK, quantity: 1 }] });
    assert.equal(ok.status, 201);
});

test('a scan that finds nothing while receiving is noted as a receiving scan', async () => {
    fake = seed();
    const r = await get(`/api/kiosk/resolve?mode=receive&code=068060606006&badge=${BADGE_CODE}`);
    assert.equal(r.status, 404);
    const ex = fake.db.scan_exceptions[0];
    assert.equal(ex.intended_movement, 'receive');
    assert.equal(ex.context, 'kiosk');
    assert.equal(ex.actor_label, 'Nick Vo');
});

test('the tablet page has a Receive Stock bar and talks only to its own receiving endpoints', () => {
    const html = fs.readFileSync(path.join(ROOT, 'public/kiosk.html'), 'utf8');
    assert.ok(html.includes('id="btn-recv"'));
    assert.ok(html.includes("'/receive'") && html.includes("'/receive/orders'"));
    assert.ok(html.includes('mode=receive'));
    assert.ok(!/localStorage|sessionStorage/.test(html), 'nothing about a delivery is kept on the tablet');
});
