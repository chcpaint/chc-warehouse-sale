/**
 * tests/date-filter.test.js -- the date drop-down on order lists (console
 * Orders and the store's Order History).
 *
 * What CHC asked for: a drop-down to filter orders by date. These protect the
 * ranges (whole local days, months that roll over a year), that "All dates"
 * sends nothing (the latest orders, as before), and that both screens and both
 * APIs carry it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const DF = require('../public/date-filter');
const ROOT = path.resolve(__dirname, '..');

const NOW = new Date(2026, 11, 11, 15, 30);   // 11 Dec 2026, 3:30 pm local
const local = iso => new Date(iso);

test('"All dates" sends no range', () => {
    assert.deepEqual(DF.range('', null, null, NOW), { from: null, to: null });
    assert.deepEqual(DF.range('nonsense', null, null, NOW), { from: null, to: null });
});

test('today and yesterday cover whole local days', () => {
    const t = DF.range('today', null, null, NOW);
    assert.equal(local(t.from).getDate(), 11); assert.equal(local(t.from).getHours(), 0);
    assert.equal(local(t.to).getDate(), 11); assert.equal(local(t.to).getHours(), 23);
    const y = DF.range('yesterday', null, null, NOW);
    assert.equal(local(y.from).getDate(), 10); assert.equal(local(y.to).getDate(), 10);
});

test('last 7 days includes today; last month is the whole previous month, across a new year', () => {
    const w = DF.range('7d', null, null, NOW);
    assert.equal(local(w.from).getDate(), 5);
    const lm = DF.range('last_month', null, null, new Date(2027, 0, 15));
    assert.equal(local(lm.from).getFullYear(), 2026); assert.equal(local(lm.from).getMonth(), 11); assert.equal(local(lm.from).getDate(), 1);
    assert.equal(local(lm.to).getMonth(), 11); assert.equal(local(lm.to).getDate(), 31);
    const tm = DF.range('this_month', null, null, NOW);
    assert.equal(local(tm.from).getDate(), 1);
    const ty = DF.range('this_year', null, null, NOW);
    assert.equal(local(ty.from).getMonth(), 0);
});

test('custom dates: both ends inclusive, swapped if entered backwards, ignored when blank', () => {
    const c = DF.range('custom', '2026-12-09', '2026-11-01', NOW);
    assert.equal(local(c.from).getMonth(), 10); assert.equal(local(c.from).getDate(), 1);
    assert.equal(local(c.to).getDate(), 9); assert.equal(local(c.to).getHours(), 23);
    assert.deepEqual(DF.range('custom', '', '', NOW), { from: null, to: null });
    const open = DF.range('custom', '2026-12-01', '', NOW);
    assert.ok(open.from); assert.equal(open.to, null);
});

test('the drop-down lists every choice, with All dates first', () => {
    const html = DF.optionsHtml('7d');
    assert.ok(html.startsWith('<option value="" '));
    assert.ok(html.includes('<option value="7d" selected>Last 7 days</option>'));
    assert.ok(html.includes('Custom dates'));
});

test('both screens and both APIs carry the date filter', () => {
    const store = fs.readFileSync(path.join(ROOT, 'public/store.html'), 'utf8');
    assert.ok(store.includes('id="orders-date"') && store.includes('<script src="/date-filter.js"></script>'));
    const admin = fs.readFileSync(path.join(ROOT, 'admin/index.html'), 'utf8');
    assert.ok(admin.includes('id="admin-order-date"') && admin.includes('/date-filter.js'));
    const sf = fs.readFileSync(path.join(ROOT, 'routes/storefront.js'), 'utf8');
    assert.ok(sf.includes("q.gte('created_at', from)") && sf.includes("q.lte('created_at', to)"));
    const ad = fs.readFileSync(path.join(ROOT, 'routes/admin.js'), 'utf8');
    assert.ok(ad.includes('Math.min(1000'));
});

test('console Orders opens on Needs Invoice, by date then customer, and never hides an open order', () => {
    const admin = fs.readFileSync(path.join(ROOT, 'admin/index.html'), 'utf8');
    assert.ok(admin.includes("let orderStageFilter = 'need_invoice';"));
    assert.ok(admin.includes('<button class="stage-tab stage-tab-active" onclick="setOrderStage(\'need_invoice\', this)">'));
    assert.ok(admin.includes("let orderGroupMode = 'date';"));
    assert.ok(admin.includes("coName(x).localeCompare(coName(y)) || when(y) - when(x)"));
    assert.ok(admin.includes("openParams.set('open_only', '1')"));
    const ad = fs.readFileSync(path.join(ROOT, 'routes/admin.js'), 'utf8');
    assert.ok(ad.includes(".not('status', 'in', '(closed,cancelled)')"));
    assert.ok(admin.includes('id="grp-date"') && admin.includes('id="grp-customer"'));
    assert.ok(admin.includes("rows = rows.slice().sort((x, y) => when(y) - when(x));"));
    assert.ok(admin.includes('id="grp-customer"') && admin.includes('id="grp-branch"') && admin.includes('id="grp-all"'));
});

test('the console dashboard retries once on a dropped connection or a 5xx, and says what failed', () => {
    const admin = fs.readFileSync(path.join(ROOT, 'admin/index.html'), 'utf8');
    assert.ok(admin.includes('if (r.status < 500) return r;'));
    assert.ok(admin.includes("once(`/dashboard${q}`)"));
    assert.ok(admin.includes("'The dashboard could not be loaded' + why"));
});

test('the staff Access screen can tick which customers an order desk keeps the item list for', () => {
    const admin = fs.readFileSync(path.join(ROOT, 'admin/index.html'), 'utf8');
    assert.ok(admin.includes('id="access-catalogue-list"'));
    assert.ok(admin.includes("catalogue_company_ids: checkedValues('access-catalogue-list')"));
    const mig = fs.readFileSync(path.join(ROOT, 'migrations/079_catalogue_keepers.sql'), 'utf8');
    assert.ok(mig.includes('admin_user_catalogues') && mig.includes('ENABLE ROW LEVEL SECURITY'));
});

test('the console menu scrolls in either look, so the look switch at its foot is always on screen', () => {
    const admin = fs.readFileSync(path.join(ROOT, 'admin/index.html'), 'utf8');
    assert.ok(admin.includes('<nav class="flex-1 py-4 overflow-y-auto min-h-0">'));
    const look = fs.readFileSync(path.join(ROOT, 'public/admin-look.js'), 'utf8');
    assert.ok(look.includes('Use new look') && look.includes('Use classic look'));
});
