/**
 * tests/shop-admin.test.js -- the Manage screen for a customer's managers.
 *
 * What CHC asked for: a screen in the store that CHC switches on per customer
 * (super admins), for the people CHC ticks (at Supreme, Michael and Jenn only).
 * They invite staff and switch off people who leave, add shops and storage
 * areas, add items from the master list or ask for them, add kiosks and switch
 * scanning out or ordering per tablet, and set min / max, adjust stock and
 * print labels.
 *
 * What these protect:
 *   - nobody gets in by being an owner, by the shared code, or with the module off;
 *   - a manager tied to one shop sees and changes that shop only;
 *   - managers cannot remove owners, other managers or themselves, and never
 *     make anyone an owner or a manager;
 *   - items come on at CHC's list price; a closed catalogue or an unpriced item
 *     goes to an item request instead;
 *   - a tablet with scanning out switched off refuses a scan-out, and one with
 *     ordering off offers no ordering;
 *   - only a super admin switches the module on or ticks a manager.
 *
 *   node --test tests/shop-admin.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const { createFakeSupabase } = require('./helpers/fake-supabase');

const ROOT = path.resolve(__dirname, '..');
let fake = createFakeSupabase();
const supabaseProxy = new Proxy({}, { get: (_t, prop) => { const v = fake[prop]; return typeof v === 'function' ? v.bind(fake) : v; } });

const CO = '11111111-1111-4111-8111-111111111111';
const LOC_A = '33333333-3333-4333-8333-333333333331';
const LOC_B = '33333333-3333-4333-8333-333333333332';

const stubs = {
    [path.join(ROOT, 'utils/supabase.js')]: { supabaseAdmin: supabaseProxy },
    [path.join(ROOT, 'middleware/auth.js')]: {
        // The test says who is signed in; the real guard reads the JWT.
        requireCompanyAuth: (req, res, next) => {
            req.company = { id: CO, slug: 'supreme', name: 'Supreme' };
            req.companyUser = req.headers['x-test-user'] ? JSON.parse(req.headers['x-test-user']) : null;
            next();
        },
        requireCompanyAccess: (req, res, next) => next(),
        requireFullAdmin: (req, res, next) => next(),
        requireSuperAdmin: (req, res, next) => (req.admin && req.admin.role === 'super_admin' ? next() : res.status(403).json({ error: 'Super admin access required.' })),
        requireCompanyOwner: (req, res, next) => next()
    },
    [path.join(ROOT, 'utils/email.js')]: { sendInvite: async () => ({ sent: true }) }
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
const so = require('../utils/scan-out');

const app = express();
app.use(express.json());
app.use((req, res, next) => { if (req.headers['x-test-admin']) req.admin = JSON.parse(req.headers['x-test-admin']); next(); });
app.use('/api/store/:slug/manage', require('../routes/shop-admin-store'));
app.use('/api/store/:slug/settings', stubs[path.join(ROOT, 'middleware/auth.js')].requireCompanyAuth, require('../routes/self-serve-store'));
app.use('/api/kiosk', require('../routes/kiosk'));
app.use('/api/admin/companies/:companyId/modules', require('../routes/modules-admin'));
app.use('/api/admin/companies/:companyId/users', require('../routes/company-users-admin'));

// People
const JENN = 'cccccccc-cccc-4ccc-8ccc-cccccccccc01';     // owner, ticked, whole company
const MICHAEL = 'cccccccc-cccc-4ccc-8ccc-cccccccccc02';  // owner, ticked, whole company
const OWNER_NO = 'cccccccc-cccc-4ccc-8ccc-cccccccccc03'; // owner, NOT ticked
const SHOPMGR = 'cccccccc-cccc-4ccc-8ccc-cccccccccc04';  // member, ticked, shop A only
const STAFF_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccc05';
const STAFF_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccc06';
const LIB_PRICED = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01';
const LIB_NOPRICE = 'dddddddd-dddd-4ddd-8ddd-dddddddddd02';
const LIB_HIDDEN = 'dddddddd-dddd-4ddd-8ddd-dddddddddd03';
const P_HIDDEN = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01';
const DEV_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const DEV_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const TOKEN_A = so.newKioskToken();

const as = id => {
    const u = (fake.db.company_users || []).find(x => x.id === id);
    return JSON.stringify({ id: u.id, name: u.name, email: u.email, role: u.role, location_id: u.location_id || null });
};
const SUPER = JSON.stringify({ id: 'f0000000-0000-4000-8000-000000000001', role: 'super_admin' });
const STAFF_ADMIN = JSON.stringify({ id: 'f0000000-0000-4000-8000-000000000002', role: 'admin' });

function seed({ moduleOn = true, policy = null } = {}) {
    fake = createFakeSupabase({
        companies: [{ id: CO, name: 'Supreme', slug: 'supreme', is_active: true, settings: {
            users: { enabled: true }, shop_admin: { enabled: moduleOn },
            inventory: { enabled: true }, scan_out: { enabled: true, require_badge: false, order_enabled: true }
        } }],
        company_locations: [
            { id: LOC_A, company_id: CO, name: 'Supreme - Newmarket', is_active: true },
            { id: LOC_B, company_id: CO, name: 'Supreme - Aurora', is_active: true }
        ],
        company_users: [
            { id: JENN, company_id: CO, name: 'Jenn', email: 'jenn@example.test', role: 'owner', location_id: null, is_active: true, can_manage: true, password_hash: 'x' },
            { id: MICHAEL, company_id: CO, name: 'Michael', email: 'michael@example.test', role: 'owner', location_id: null, is_active: true, can_manage: true, password_hash: 'x' },
            { id: OWNER_NO, company_id: CO, name: 'Not ticked', email: 'nt@example.test', role: 'owner', location_id: null, is_active: true, can_manage: false, password_hash: 'x' },
            { id: SHOPMGR, company_id: CO, name: 'Shop Lead', email: 'lead@example.test', role: 'member', location_id: LOC_A, is_active: true, can_manage: true, password_hash: 'x' },
            { id: STAFF_A, company_id: CO, name: 'Painter A', email: 'a@example.test', role: 'member', location_id: LOC_A, is_active: true, can_manage: false, password_hash: 'x' },
            { id: STAFF_B, company_id: CO, name: 'Painter B', email: 'b@example.test', role: 'member', location_id: LOC_B, is_active: true, can_manage: false, password_hash: 'x' }
        ],
        item_library: [
            { id: LIB_PRICED, sku: 'MMM06654', sku_key: 'MMM06654', name: '3M Masking Tape 18mm', brand: '3M', category: 'Masking - Tape', list_price: 12.5, barcode: '051131066540', unit: 'EACH', case_qty: 1, is_active: true },
            { id: LIB_NOPRICE, sku: 'NEW-1', sku_key: 'NEW1', name: 'New thing', brand: 'X', category: 'Shop Supplies & Misc', list_price: null, is_active: true },
            { id: LIB_HIDDEN, sku: 'OLD-9', sku_key: 'OLD9', name: 'Old favourite', brand: 'Y', category: 'Tools & Welding', list_price: 20, is_active: true }
        ],
        products: [{ id: P_HIDDEN, company_id: CO, sku: 'OLD-9', name: 'Old favourite', brand: 'Y', price: 17.5, is_active: false }],
        company_catalogue_policy: policy ? [{ company_id: CO, push_mode: policy }] : [],
        kiosk_devices: [
            { id: DEV_A, company_id: CO, location_id: LOC_A, name: 'Newmarket tablet', token_hash: so.hashKioskToken(TOKEN_A), token_hint: TOKEN_A.slice(-4), is_active: true },
            { id: DEV_B, company_id: CO, location_id: LOC_B, name: 'Aurora tablet', token_hash: 'x', token_hint: 'zzzz', is_active: true }
        ],
        kiosk_order_access: [{ company_id: CO, passcode_hash: 'x' }]
    });
}

// ------------------------------------------------------------------ who
test('only the people CHC ticked get in: not the shared code, not an untick owner, not with the module off', async () => {
    seed();
    assert.deepEqual((await request(app).get('/api/store/supreme/manage/access')).body, { allowed: false });
    assert.equal((await request(app).get('/api/store/supreme/manage').set('x-test-user', as(OWNER_NO))).status, 403);
    assert.equal((await request(app).get('/api/store/supreme/manage')).status, 403);
    const ok = await request(app).get('/api/store/supreme/manage/access').set('x-test-user', as(JENN));
    assert.deepEqual(ok.body, { allowed: true, company_wide: true, location_id: null });

    seed({ moduleOn: false });
    assert.equal((await request(app).get('/api/store/supreme/manage').set('x-test-user', as(JENN))).status, 403);
    assert.equal((await request(app).get('/api/store/supreme/manage/access').set('x-test-user', as(JENN))).body.allowed, false);
});

test('unticking someone takes effect on their next click', async () => {
    seed();
    assert.equal((await request(app).get('/api/store/supreme/manage').set('x-test-user', as(MICHAEL))).status, 200);
    fake.db.company_users.find(u => u.id === MICHAEL).can_manage = false;
    assert.equal((await request(app).get('/api/store/supreme/manage').set('x-test-user', as(MICHAEL))).status, 403);
});

test('a manager tied to one shop sees that shop only', async () => {
    seed();
    const r = await request(app).get('/api/store/supreme/manage').set('x-test-user', as(SHOPMGR));
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.locations.map(l => l.id), [LOC_A]);
    assert.equal(r.body.settings_on, false);
    const all = await request(app).get('/api/store/supreme/manage').set('x-test-user', as(JENN));
    assert.equal(all.body.locations.length, 2);
    assert.equal(all.body.settings_on, true);
});

// ------------------------------------------------------------------ people
test('people: a shop manager invites into their own shop and sees only it', async () => {
    seed();
    const list = await request(app).get('/api/store/supreme/manage/people').set('x-test-user', as(SHOPMGR));
    assert.equal(list.status, 200);
    assert.ok(list.body.people.every(p => p.location_id === LOC_A));
    assert.ok(!list.body.people.some(p => p.id === STAFF_B));

    const add = await request(app).post('/api/store/supreme/manage/people').set('x-test-user', as(SHOPMGR))
        .send({ name: 'New Prepper', email: 'prep@example.test', location_id: LOC_B });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    const made = fake.db.company_users.find(u => u.email === 'prep@example.test');
    assert.equal(made.location_id, LOC_A, 'forced to the manager’s shop');
    assert.equal(made.role, 'member');
    assert.ok(fake.db.audit_log.some(a => a.action === 'manage_person_added' && a.details.by === 'Shop Lead'));
});

test('people: switch off someone who left; never an owner, a manager, yourself, or another shop’s person', async () => {
    seed();
    const off = await request(app).delete(`/api/store/supreme/manage/people/${STAFF_A}`).set('x-test-user', as(SHOPMGR));
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal(fake.db.company_users.find(u => u.id === STAFF_A).is_active, false);

    assert.equal((await request(app).delete(`/api/store/supreme/manage/people/${STAFF_B}`).set('x-test-user', as(SHOPMGR))).status, 404);
    assert.equal((await request(app).delete(`/api/store/supreme/manage/people/${MICHAEL}`).set('x-test-user', as(JENN))).status, 403);
    assert.equal((await request(app).delete(`/api/store/supreme/manage/people/${OWNER_NO}`).set('x-test-user', as(JENN))).status, 403);
    assert.equal((await request(app).delete(`/api/store/supreme/manage/people/${JENN}`).set('x-test-user', as(JENN))).status, 400);
    assert.equal(fake.db.company_users.find(u => u.id === MICHAEL).is_active, true);
});

// ------------------------------------------------------------------ shops
test('shops: whole-company managers add and rename; storage areas are tidied and kept per shop', async () => {
    seed();
    assert.equal((await request(app).post('/api/store/supreme/manage/locations').set('x-test-user', as(SHOPMGR)).send({ name: 'Supreme - Barrie' })).status, 403);
    const add = await request(app).post('/api/store/supreme/manage/locations').set('x-test-user', as(JENN)).send({ name: 'Supreme - Barrie', city: 'Barrie' });
    assert.equal(add.status, 201);
    assert.ok(fake.db.company_locations.some(l => l.name === 'Supreme - Barrie' && l.company_id === CO));

    const areas = await request(app).put(`/api/store/supreme/manage/locations/${LOC_A}`).set('x-test-user', as(SHOPMGR))
        .send({ storage_areas: ['Paint room', ' paint room ', 'Cage A', '', 'x'.repeat(60)] });
    assert.equal(areas.status, 200, JSON.stringify(areas.body));
    assert.deepEqual(areas.body.storage_areas, ['Paint room', 'Cage A', 'x'.repeat(40)]);
    const s = fake.db.companies[0].settings;
    assert.equal(s.shop_admin.enabled, true, 'the module stays on');
    assert.deepEqual(s.shop_admin.storage_areas[LOC_A], ['Paint room', 'Cage A', 'x'.repeat(40)]);

    assert.equal((await request(app).put(`/api/store/supreme/manage/locations/${LOC_B}`).set('x-test-user', as(SHOPMGR)).send({ storage_areas: ['A'] })).status, 404);
    assert.equal((await request(app).put(`/api/store/supreme/manage/locations/${LOC_A}`).set('x-test-user', as(SHOPMGR)).send({ name: 'Renamed' })).status, 403);
});

// ------------------------------------------------------------------ items
test('items: added at CHC list price with the master barcode; a hidden one comes back at its own price', async () => {
    seed();
    const add = await request(app).post('/api/store/supreme/manage/products').set('x-test-user', as(JENN)).send({ library_id: LIB_PRICED });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    const p = fake.db.products.find(x => x.sku === 'MMM06654');
    assert.equal(p.price, 12.5);
    assert.equal(p.category, 'Masking - Tape');
    assert.equal(p.metadata.added_from, 'manage');
    assert.ok(fake.db.product_barcodes.some(b => b.product_id === p.id && b.barcode === '051131066540' && b.symbology === 'upc_a'));

    assert.equal((await request(app).post('/api/store/supreme/manage/products').set('x-test-user', as(JENN)).send({ library_id: LIB_PRICED })).status, 409);

    const back = await request(app).post('/api/store/supreme/manage/products').set('x-test-user', as(JENN)).send({ library_id: LIB_HIDDEN });
    assert.equal(back.status, 200);
    const h = fake.db.products.find(x => x.id === P_HIDDEN);
    assert.equal(h.is_active, true);
    assert.equal(h.price, 17.5, 'their own price, not list');

    const none = await request(app).post('/api/store/supreme/manage/products').set('x-test-user', as(JENN)).send({ library_id: LIB_NOPRICE });
    assert.equal(none.status, 400);
    assert.equal(none.body.code, 'needs_request');
});

test('items: a catalogue CHC keeps closed takes requests, not adds', async () => {
    seed({ policy: 'closed' });
    const r = await request(app).post('/api/store/supreme/manage/products').set('x-test-user', as(JENN)).send({ library_id: LIB_PRICED });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'catalogue_closed');
    assert.ok(!fake.db.products.some(x => x.sku === 'MMM06654'));
});

test('items: master search marks what is already on the list', async () => {
    seed();
    const r = await request(app).get('/api/store/supreme/manage/master?q=old').set('x-test-user', as(JENN));
    assert.equal(r.status, 200);
    const it = r.body.items.find(i => i.id === LIB_HIDDEN);
    assert.equal(it.on_list, false);
    assert.equal(it.hidden_on_list, true);
});

// ------------------------------------------------------------------ kiosks
test('kiosks: a shop manager sees and adds tablets for their shop only, and switches scanning / ordering', async () => {
    seed();
    const list = await request(app).get('/api/store/supreme/manage/kiosks').set('x-test-user', as(SHOPMGR));
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.deepEqual(list.body.devices.map(d => d.id), [DEV_A]);
    assert.equal(list.body.devices[0].allow_scan, true);
    assert.ok(!JSON.stringify(list.body).includes('token_hash'));

    const add = await request(app).post('/api/store/supreme/manage/kiosks/devices').set('x-test-user', as(SHOPMGR))
        .send({ name: 'Second tablet', location_id: LOC_B });
    assert.equal(add.status, 201);
    assert.equal(fake.db.kiosk_devices.find(d => d.name === 'Second tablet').location_id, LOC_A);
    assert.ok(add.body.link.includes('/kiosk/'));
    const logged = fake.db.audit_log.find(a => a.action === 'kiosk_device_created');
    assert.equal(logged.admin_id, null);
    assert.equal(logged.details.by, 'Shop Lead');

    assert.equal((await request(app).put(`/api/store/supreme/manage/kiosks/devices/${DEV_B}`).set('x-test-user', as(SHOPMGR)).send({ allow_scan: false })).status, 404);
    const off = await request(app).put(`/api/store/supreme/manage/kiosks/devices/${DEV_A}`).set('x-test-user', as(SHOPMGR)).send({ allow_scan: false });
    assert.equal(off.status, 200);
    assert.equal(fake.db.kiosk_devices.find(d => d.id === DEV_A).allow_scan, false);
});

test('kiosks: company-wide kiosk options stay CHC’s from the store', async () => {
    seed();
    assert.equal((await request(app).put('/api/store/supreme/manage/kiosks/settings').set('x-test-user', as(JENN)).send({ require_badge: false })).status, 403);
    assert.equal((await request(app).put('/api/store/supreme/manage/kiosks/ordering').set('x-test-user', as(JENN)).send({ enabled: false })).status, 403);
});

test('a tablet with scanning out off refuses a scan-out and says so; with ordering off it offers none', async () => {
    seed();
    const before = await request(app).get('/api/kiosk/session').set('X-Kiosk-Token', TOKEN_A);
    assert.equal(before.body.scan_out, true);
    assert.equal(before.body.ordering, true);

    fake.db.kiosk_devices.find(d => d.id === DEV_A).allow_scan = false;
    fake.db.kiosk_devices.find(d => d.id === DEV_A).allow_order = false;
    const s = await request(app).get('/api/kiosk/session').set('X-Kiosk-Token', TOKEN_A);
    assert.equal(s.body.scan_out, false);
    assert.equal(s.body.ordering, false);
    const r = await request(app).post('/api/kiosk/scan-out').set('X-Kiosk-Token', TOKEN_A)
        .send({ session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01', items: [] });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'scan_off');
    const u = await request(app).post('/api/kiosk/order/unlock').set('X-Kiosk-Token', TOKEN_A).send({ passcode: '1234' });
    assert.equal(u.status, 403);
    assert.equal(u.body.code, 'device_off');
});

// ------------------------------------------------------------------ Settings
test('Settings: a whole-company manager gets in; a one-shop manager does not', async () => {
    seed();
    const lead = await request(app).get('/api/store/supreme/settings').set('x-test-user', as(SHOPMGR));
    assert.equal(lead.status, 403);
    fake.db.company_users.find(u => u.id === SHOPMGR).location_id = null;
    const wide = await request(app).get('/api/store/supreme/settings').set('x-test-user', JSON.stringify({ id: SHOPMGR, name: 'Shop Lead', role: 'member', location_id: null }));
    assert.equal(wide.status, 200, JSON.stringify(wide.body));
});

// ------------------------------------------------------------------ CHC's switches
test('only a super admin switches the Manage screen on or ticks a manager', async () => {
    seed({ moduleOn: false });
    const no = await request(app).put(`/api/admin/companies/${CO}/modules/shop_admin`).set('x-test-admin', STAFF_ADMIN).send({ enabled: true });
    assert.equal(no.status, 403);
    const yes = await request(app).put(`/api/admin/companies/${CO}/modules/shop_admin`).set('x-test-admin', SUPER).send({ enabled: true });
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
    assert.equal(fake.db.companies[0].settings.shop_admin.enabled, true);

    assert.equal((await request(app).put(`/api/admin/companies/${CO}/users/${STAFF_A}/manage`).set('x-test-admin', STAFF_ADMIN).send({ can_manage: true })).status, 403);
    const tick = await request(app).put(`/api/admin/companies/${CO}/users/${STAFF_A}/manage`).set('x-test-admin', SUPER).send({ can_manage: true });
    assert.equal(tick.status, 200, JSON.stringify(tick.body));
    assert.equal(fake.db.company_users.find(u => u.id === STAFF_A).can_manage, true);
    const users = await request(app).get(`/api/admin/companies/${CO}/users`).set('x-test-admin', SUPER);
    assert.equal(users.body.users.find(u => u.id === STAFF_A).can_manage, true);
});

test('the store screen and the kiosk page carry the Manage pieces', () => {
    const fs = require('node:fs');
    const store = fs.readFileSync(path.join(ROOT, 'public/store.html'), 'utf8');
    assert.ok(store.includes('id="manage-btn"'));
    assert.ok(store.includes('<script src="/shop-admin.js"></script>'));
    const kiosk = fs.readFileSync(path.join(ROOT, 'public/kiosk.html'), 'utf8');
    assert.ok(kiosk.includes("cfg.scan_out === false"));
    const mig = fs.readFileSync(path.join(ROOT, 'migrations/078_shop_admin.sql'), 'utf8');
    for (const col of ['can_manage', 'allow_scan', 'allow_order']) assert.ok(mig.includes(col));
});

test('both ways in: when individual logins are on but not required, the store opens on the shared code with a link for owners and managers', () => {
    const fs = require('node:fs');
    const store = fs.readFileSync(path.join(ROOT, 'public/store.html'), 'utf8');
    const fn = store.slice(store.indexOf('function configureLoginMode'), store.indexOf('function showUserLogin'));
    const both = fn.slice(fn.indexOf("cfg.require_individual_login === false"), fn.indexOf('} else if (cfg && cfg.enabled)'));
    assert.ok(both.includes("codeForm.classList.remove('hidden')"), 'shared code form shown first');
    assert.ok(both.includes("userForm.classList.add('hidden')"));
    assert.ok(both.includes("'switch-to-user'"));
    assert.ok(store.includes('Owner or manager? Sign in with your own account'));
    // A company that tracks who orders still signs in as individuals only.
    assert.ok(store.includes('loginCfg.enabled = true; loginCfg.require_individual_login = true;'));
});
