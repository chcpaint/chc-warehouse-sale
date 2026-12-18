/**
 * tests/inventory-reports.test.js
 *
 * The prebuilt inventory reports (utils/inventory-reports.js, routes/inventory-reports.js).
 * The calculations are checked against hand-worked ledgers -- a shop that only
 * counts (Concord, Dec 2026) and a shop that scans -- and the route against the
 * Reports screen's access rules.
 *
 *   node --test tests/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const R = require('../utils/inventory-reports');

const LOC = '33333333-3333-4333-8333-333333333333';
const LOC2 = '33333333-3333-4333-8333-333333333334';
const P1 = '55555555-5555-4555-8555-555555555501';
const P2 = '55555555-5555-4555-8555-555555555502';
const P3 = '55555555-5555-4555-8555-555555555503';
const O1 = '66666666-6666-4666-8666-666666666601';
const O2 = '66666666-6666-4666-8666-666666666602';

const item = (product_id, extra = {}) => ({ location_id: LOC, location_name: 'Concord', product_id, sku: 'SKU-' + product_id.slice(-2), product_name: 'Item ' + product_id.slice(-2),
    brand: 'PPG', category: 'Toners', price: 100, price_on_request: false, on_hand: 1, min_point: null, max_point: null, ...extra });
const mv = (product_id, at, type, qty, after, extra = {}) => ({ location_id: LOC, product_id, created_at: at, movement_type: type, qty_change: qty, on_hand_after: after, ...extra });
const line = (order_id, product_id, at, qty, price = 100) => ({ order_id, order_number: 'CHC-' + order_id.slice(-2), location_id: LOC, product_id, created_at: at, quantity: qty, unit_price: price, subtotal: qty * price });

// A shop that only counts (like Concord): shelves loaded on Nov 12, full counts on Nov 19 and 26,
// orders from CHC never received into stock.
function countingShop() {
    return {
        items: [item(P1, { on_hand: 1 }), item(P2, { on_hand: 1, price: 255 }), item(P3, { on_hand: 2 })],
        movements: [
            mv(P1, '2026-11-12T15:46:00Z', 'receive', 1, 1, { source_doc_type: 'store_scan_batch' }),   // opening load
            mv(P3, '2026-11-12T15:50:00Z', 'receive', 2, 2, { source_doc_type: 'store_scan_batch' }),
            mv(P1, '2026-11-19T17:26:00Z', 'count', 1, 2),
            mv(P2, '2026-11-19T17:26:00Z', 'count', 1, 1),                                              // missed on Nov 12, first seen by a count
            mv(P1, '2026-11-26T16:33:00Z', 'count', -1, 1)
        ],
        orderLines: [
            line(O1, P1, '2026-10-01T12:00:00Z', 5),          // before inventory began: ignored
            line(O1, P1, '2026-11-16T20:39:00Z', 2),
            line(O2, P1, '2026-11-25T13:36:00Z', 1),
            line(O2, P2, '2026-11-12T19:21:00Z', 3, 255),     // before P2's first count: already in it
            line(O2, P2, '2026-11-19T20:22:00Z', 3, 255),
            line(O2, P2, '2026-11-25T13:36:00Z', 1, 255),
            line(O2, P2, '2026-12-03T18:26:00Z', 3, 255)      // after the last count: not measurable yet
        ],
        countSessions: [
            { id: 'c1', location_id: LOC, scope_type: 'all', status: 'committed', created_at: '2026-11-19T15:00:00Z', committed_at: '2026-11-19T17:26:00Z' },
            { id: 'c2', location_id: LOC, scope_type: 'all', status: 'committed', created_at: '2026-11-26T15:00:00Z', committed_at: '2026-11-26T16:33:00Z' },
            { id: 'c3', location_id: LOC, scope_type: 'all', status: 'open', created_at: '2026-12-17T15:35:00Z', committed_at: null }
        ]
    };
}

test('a shop that only counts: usage = opening + bought - closing, measured up to its last count', () => {
    const f = R.computeFlows(countingShop());
    const w = f.windows.get(LOC);
    assert.equal(w.basis, 'counts');
    assert.equal(new Date(w.end).toISOString(), '2026-11-26T16:33:00.000Z');
    const p1 = f.rows.find(r => r.product_id === P1);
    // opened at 1 (end of the load day), bought 2 + 1, counted 1 at the end: 3 used
    assert.equal(p1.opening, 1); assert.equal(p1.bought_not_received, 3); assert.equal(p1.closing, 1); assert.equal(p1.used, 3);
    assert.equal(p1.used_value, 300);
});

test('an item first seen by a count starts at that count: it was on the shelf, it did not arrive', () => {
    const p2 = R.computeFlows(countingShop()).rows.find(r => r.product_id === P2);
    assert.equal(p2.baseline_from_count, true);
    assert.equal(p2.opening, 1);
    assert.equal(p2.bought_not_received, 4, 'only orders after its first count and before the last count');
    assert.equal(p2.used, 4);
});

test('the opening load is not a purchase and stock nobody touched shows no usage', () => {
    const p3 = R.computeFlows(countingShop()).rows.find(r => r.product_id === P3);
    assert.equal(p3.opening, 2); assert.equal(p3.received, 0); assert.equal(p3.used, 0);
});

test('an order received into stock is not counted twice', () => {
    const d = countingShop();
    d.movements.push(mv(P1, '2026-11-17T10:00:00Z', 'receive', 2, 3, { source_doc_type: 'order_receive', source_doc_id: O1 }));
    // keep the later on-hand consistent
    d.movements.find(m => m.created_at === '2026-11-19T17:26:00Z' && m.product_id === P1).on_hand_after = 2;
    const p1 = R.computeFlows(d).rows.find(r => r.product_id === P1);
    assert.equal(p1.received, 2);
    assert.equal(p1.bought_not_received, 1, 'O1 was received; only O2 is still unreceived');
    assert.equal(p1.used, 1 + 2 + 1 - 1);
});

test('a shop that scans usage is measured to the end of the period, from the ledger', () => {
    const d = {
        items: [item(P1, { on_hand: 3 })],
        movements: [mv(P1, '2026-11-01T10:00:00Z', 'seed', 10, 10), mv(P1, '2026-11-05T10:00:00Z', 'consume', -4, 6),
            mv(P1, '2026-11-08T10:00:00Z', 'receive', 2, 8), mv(P1, '2026-11-20T10:00:00Z', 'consume', -5, 3)],
        orderLines: [], countSessions: [], from: '2026-11-03T00:00:00Z', to: '2026-11-30T23:59:59Z'
    };
    const f = R.computeFlows(d);
    assert.equal(f.windows.get(LOC).basis, 'scans');
    const r = f.rows[0];
    assert.equal(r.opening, 10); assert.equal(r.received, 2); assert.equal(r.closing, 3);
    assert.equal(r.used, 9); assert.equal(r.scanned_used, 9);
});

test('usage report: unexplained gains are flagged and left out of the total', () => {
    const d = countingShop();
    d.items.push(item('55555555-5555-4555-8555-555555555504', { on_hand: 2 }));
    d.movements.push(mv('55555555-5555-4555-8555-555555555504', '2026-11-12T16:00:00Z', 'receive', 1, 1),
        mv('55555555-5555-4555-8555-555555555504', '2026-11-26T16:33:00Z', 'count', 1, 2));
    const rep = R.buildReport('usage', d);
    const gain = rep.rows.find(r => r.sku === 'SKU-04');
    assert.equal(gain.flag, 'More on hand than bought');
    assert.equal(rep.tiles[0].value, 300 + 4 * 255, 'value used counts only real use');
    assert.ok(rep.notes.some(n => /between counts/.test(n)));
});

test('usage grouped by category adds up to the item total', () => {
    const d = countingShop();
    const byItem = R.buildReport('usage', d);
    const byCat = R.buildReport('usage', { ...d, group: 'category' });
    assert.equal(byCat.rows.reduce((s, r) => s + r.used_value, 0), byItem.rows.reduce((s, r) => s + r.used_value, 0));
});

test('valuation: value = on hand x price, shares add to 100, grouping works', () => {
    const rep = R.buildReport('valuation', countingShop());
    assert.equal(rep.tiles[0].value, 100 + 255 + 200);
    assert.equal(Math.round(rep.rows.reduce((s, r) => s + r.share, 0)), 100);
    const g = R.buildReport('valuation', { ...countingShop(), group: 'brand' });
    assert.equal(g.rows.length, 1); assert.equal(g.rows[0].value, 555);
});

test('reorder: statuses, and a note when no min/max is set anywhere', () => {
    const none = R.buildReport('reorder', countingShop());
    assert.ok(none.rows.every(r => r.status === 'No min/max set'));
    assert.ok(none.notes[0].includes('Suggested min / max'));
    const d = countingShop();
    d.items[0].min_point = 2; d.items[0].max_point = 5;          // on hand 1 -> below min, order 4
    d.items[1].on_hand = 0;
    d.items[2].max_point = 1;                                     // on hand 2 -> over max
    const rep = R.buildReport('reorder', d);
    const by = sku => rep.rows.find(r => r.sku === sku);
    assert.equal(by('SKU-01').status, 'Below minimum'); assert.equal(by('SKU-01').suggested, 4);
    assert.equal(by('SKU-02').status, 'Out of stock');
    assert.equal(by('SKU-03').status, 'Over maximum');
    assert.equal(rep.rows[0].status, 'Out of stock', 'worst first');
});

test('ABC: classes by cumulative dollars; falls back to purchases when nothing is measurable', () => {
    const rep = R.buildReport('abc', countingShop());
    assert.equal(rep.rows[0].class, 'A');
    assert.equal(rep.rows[rep.rows.length - 1].cumulative, 100);
    const d = countingShop(); d.movements = [];
    const fb = R.buildReport('abc', d);
    assert.ok(fb.notes[0].includes('ranked by what was bought'));
    assert.ok(fb.rows.length > 0);
});

test('dead stock: idle items and money tied up, with a warning when the ledger is too young', () => {
    const rep = R.buildReport('dead_stock', { ...countingShop(), days: 30, now: '2026-12-31T00:00:00Z', ledgerStart: '2026-11-12' });
    assert.ok(rep.rows.some(r => r.sku === 'SKU-03'), 'untouched since the opening load');
    const young = R.buildReport('dead_stock', { ...countingShop(), days: 90, now: '2026-12-31T00:00:00Z', ledgerStart: '2026-11-12' });
    assert.ok(young.notes[0].includes('only go back'));
});

test('suggested min/max follows the usage rate and the assumptions', () => {
    const rep = R.buildReport('minmax', { ...countingShop(), lead_days: 3, safety_days: 3, review_days: 7 });
    const p1 = rep.rows.find(r => r.sku === 'SKU-01');
    const perDay = 3 / ((Date.parse('2026-11-26T16:33:00Z') - Date.parse('2026-11-12T23:59:59.999Z')) / 864e5);
    assert.equal(p1.suggested_min, Math.ceil(perDay * 6));
    assert.ok(p1.suggested_max > p1.suggested_min);
});

test('count variance: accuracy, gains and losses, open counts kept out of totals, skipped items reported', () => {
    const d = countingShop();
    d.countLines = [
        { session_id: 'c2', product_id: P1, sku: 'SKU-01', name: 'Item 01', expected_qty: 2, counted_qty: 1, variance: -1 },
        { session_id: 'c2', product_id: P2, sku: 'SKU-02', name: 'Item 02', expected_qty: 1, counted_qty: 1, variance: 0 },
        { session_id: 'c3', product_id: P1, sku: 'SKU-01', name: 'Item 01', expected_qty: 1, counted_qty: 4, variance: 3 }
    ];
    const rep = R.buildReport('count_variance', d);
    const c2 = rep.rows.find(r => r.date === '2026-11-26');
    assert.equal(c2.off, 1); assert.equal(c2.accuracy, 50); assert.equal(c2.value_lost, 100);
    assert.equal(c2.not_counted, 1, 'P3 was not scanned in that full count');
    assert.equal(rep.tiles[2].value, 0, 'the open count is not in the totals');
    assert.equal(rep.detail.rows.length, 2);
});

test('count reporting: the first stock-take, unfinished counts and Scan-issue fixes all show (Concord, Dec 2026)', () => {
    const d = countingShop();
    d.movements.push(mv(P3, '2026-11-24T15:00:00Z', 'count', 1, 3, { source_doc_type: 'scan_exception', actor_label: 'Nicolas' }));
    const rep = R.buildReport('count_variance', d);
    assert.equal(rep.tiles[0].label, 'Counts');
    assert.equal(rep.tiles[0].value, 4, 'first stock-take + two committed + one not finished');
    assert.match(rep.tiles[0].hint, /1 first stock-take · 2 committed · 1 not finished/);
    const first = rep.rows.find(r => r.status === 'Opening count');
    assert.equal(first.date, '2026-11-12'); assert.equal(first.lines, 2); assert.equal(first.units_gained, 3);
    const fix = rep.rows.find(r => r.status === 'Count fix');
    assert.equal(fix.lines, 1); assert.match(fix.name, /Nicolas/);
    assert.ok(rep.notes[0].includes('not finished') && rep.notes[0].includes('Commit'));
    assert.deepEqual(rep.rows.map(r => r.date), [...rep.rows.map(r => r.date)].sort().reverse(), 'newest first');
    const trend = R.buildReport('value_trend', d);
    assert.equal(trend.rows[0].point, 'Count', 'the first stock-take is a count point');
});

test('purchases not received: tracked items only, after inventory began, not received against', () => {
    const rep = R.buildReport('unreceived', countingShop());
    assert.ok(!rep.rows.some(r => r.date === '2026-10-01'), 'before inventory began');
    assert.ok(rep.rows.some(r => r.date === '2026-12-03'));
});

test('value over time ends at today\'s value', () => {
    const rep = R.buildReport('value_trend', { ...countingShop(), to: '2026-12-01T00:00:00Z' });
    const last = rep.rows[rep.rows.length - 1];
    assert.equal(last.value, 100 + 255 + 200);
    assert.ok(rep.rows.some(r => r.point === 'Count'));
});

test('hidden pricing removes every dollar column, tile and total', () => {
    const rep = R.stripMoney(R.buildReport('valuation', countingShop()));
    assert.ok(!rep.columns.some(c => c.money));
    assert.ok(!rep.rows.some(r => 'value' in r || 'unit_cost' in r));
    assert.ok(!rep.tiles.some(t => t.money));
    assert.ok(!('value' in rep.totals));
});

test('CSV: quoted properly and formula-looking text neutralised', () => {
    const csv = R.toCsv({ columns: [{ key: 'a', label: 'Name' }, { key: 'b', label: 'Qty' }], rows: [{ a: '=HYPERLINK("x")', b: -2 }, { a: 'Tape, 2"', b: 3 }] });
    const lines = csv.split('\r\n');
    assert.equal(lines[1], '"\'=HYPERLINK(""x"")",-2');
    assert.equal(lines[2], '"Tape, 2""",3');
});

// ---------------------------------------------------------------------------
// The route: the Reports screen's access rules
// ---------------------------------------------------------------------------
const { createFakeSupabase } = require('./helpers/fake-supabase');
const ROOT = path.resolve(__dirname, '..');
let fake = createFakeSupabase();
let authCompany = null;
let authUser = null;
const proxy = new Proxy({}, { get: (_t, p) => { const v = fake[p]; return typeof v === 'function' ? v.bind(fake) : v; } });
const stubs = {
    [path.join(ROOT, 'utils/supabase.js')]: { supabaseAdmin: proxy },
    [path.join(ROOT, 'utils/sanitize.js')]: { isValidUUID: v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || '')) }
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
const reportsRouter = require('../routes/inventory-reports');
Module._load = originalLoad;

const CO = '11111111-1111-4111-8111-111111111111';
function reset(settings = {}) {
    const d = countingShop();
    const products = d.items.map(i => ({ id: i.product_id, company_id: CO, sku: i.sku, name: i.product_name, brand: i.brand, category: i.category, price: i.price, is_active: true }));
    fake = createFakeSupabase({
        companies: [{ id: CO, name: 'Concord', settings: { inventory: { enabled: true }, ...settings } }],
        company_locations: [{ id: LOC, company_id: CO, name: 'Concord', is_active: true }, { id: LOC2, company_id: CO, name: 'Second', is_active: true }],
        products,
        inventory_levels: [...d.items.map((i, n) => ({ id: 'l' + n, company_id: CO, location_id: LOC, product_id: i.product_id, on_hand: i.on_hand, min_point: null, max_point: null, is_tracked: true })),
            { id: 'lx', company_id: CO, location_id: LOC2, product_id: P1, on_hand: 7, min_point: null, max_point: null, is_tracked: true }],
        stock_movements: d.movements.map((m, n) => ({ id: 'm' + n, ...m, company_id: CO })),
        orders: [], inventory_count_sessions: d.countSessions.map(s => ({ ...s, company_id: CO })), inventory_count_lines: []
    });
    authCompany = { id: CO, name: 'Concord', slug: 'concord' };
    authUser = null;
}
function app() {
    const a = express();
    a.use((req, res, next) => { req.company = authCompany; req.companyUser = authUser; next(); });
    a.use('/r', reportsRouter);
    return a;
}

test('route: catalog lists every report; unknown report is a 404', async () => {
    reset();
    const c = await request(app()).get('/r/catalog');
    assert.equal(c.status, 200);
    assert.equal(c.body.reports.length, R.REPORTS.length);
    assert.equal((await request(app()).get('/r/nope')).status, 404);
});

test('route: valuation for all shops, and for one shop', async () => {
    reset();
    const all = await request(app()).get('/r/valuation');
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal(all.body.report.tiles[0].value, 555 + 700);
    const one = await request(app()).get(`/r/valuation?location_id=${LOC2}`);
    assert.equal(one.body.report.tiles[0].value, 700);
    assert.equal(one.body.report.shop, 'Second');
});

test('route: reports for signed-in people only -- the shared code is refused', async () => {
    reset({ users: { enabled: true }, restricted_reports: { enabled: true } });
    const r = await request(app()).get('/r/valuation');
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'reports_need_account');
});

test('route: a person tied to a shop only ever sees that shop', async () => {
    reset();
    authUser = { id: 'u1', location_id: LOC2 };
    const r = await request(app()).get(`/r/valuation?location_id=${LOC}`);
    assert.equal(r.body.report.shop, 'Second');
    assert.equal(r.body.report.tiles[0].value, 700);
});

test('route: a shop on another account is refused', async () => {
    reset();
    const r = await request(app()).get('/r/valuation?location_id=33333333-3333-4333-8333-399999999999');
    assert.equal(r.status, 400);
});

test('route: hidden pricing strips dollars; CSV downloads', async () => {
    reset({ hide_pricing: { enabled: true } });
    const r = await request(app()).get('/r/valuation');
    assert.equal(r.body.report.prices_hidden, true);
    assert.ok(!r.body.report.columns.some(c => c.money));
    reset();
    const csv = await request(app()).get('/r/valuation?format=csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-type'], /text\/csv/);
    assert.match(csv.text, /SKU,Item,Category/);
});

test('route: usage over the real ledger shape', async () => {
    reset();
    const r = await request(app()).get(`/r/usage?location_id=${LOC}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.report.notes.some(n => /between counts/.test(n)));
});
