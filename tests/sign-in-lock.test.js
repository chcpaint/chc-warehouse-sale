/**
 * tests/sign-in-lock.test.js -- 5 wrong access codes lock a customer's code for
 * new devices; remembered devices always get in; CHC is emailed; admins,
 * branch managers and the customer's owner unlock; sessions last 30 days but
 * end when the code is changed or a login is switched off; nothing is indexed.
 *
 *   node --test tests/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');
const jwt = require('jsonwebtoken');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.invalid';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'service-key';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { createFakeSupabase } = require('./helpers/fake-supabase');
const ROOT = path.resolve(__dirname, '..');
let fake = createFakeSupabase();
const supabaseProxy = new Proxy({}, { get: (_t, p) => { const v = fake[p]; return typeof v === 'function' ? v.bind(fake) : v; } });
const alerts = [];
let admin = null;

const stubs = {
    [path.join(ROOT, 'utils/supabase.js')]: { supabase: supabaseProxy, supabaseAdmin: supabaseProxy },
    [path.join(ROOT, 'utils/email.js')]: {
        sendSignInLocked: async o => { alerts.push(o); return { sent: true }; },
        sendInvite: async () => ({ sent: true }), sendOrderNotification: async () => ({ sent: true }),
        sendOrderStatusUpdate: async () => ({ sent: true }), sendOrderNoteAdded: async () => ({ sent: true }),
        sendContactNote: async () => ({ sent: true }), sendInvoiceReady: async () => ({ sent: true }),
        sendOrderClosed: async () => ({ sent: true }), sendLowStockAlert: async () => ({ sent: true }), sendReorderRaised: async () => ({ sent: true })
    },
    [path.join(ROOT, 'utils/order-scope.js')]: {
        ...require('../utils/order-scope'),
        companyInScope: async (req, companyId) => req.admin.role === 'super_admin' || (req.admin.company_ids || []).includes(companyId),
        staffDistributorId: () => null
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
const bcrypt = require('bcrypt');
const guard = require('../utils/sign-in-guard');
const sessions = require('../utils/session-check');
const { requireCompanyAuth } = require('../middleware/auth');
const authRoutes = require('../routes/auth');
const locksRoutes = require('../routes/sign-in-locks-admin');
const selfServe = require('../routes/self-serve-store');

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use('/api/auth', authRoutes);
app.use('/api/admin/sign-in-locks', (req, res, next) => { req.admin = admin; next(); }, locksRoutes);
app.use('/api/store/:slug/settings', requireCompanyAuth, selfServe);
app.get('/api/store/:slug/ping', requireCompanyAuth, (req, res) => res.json({ ok: true, user: req.companyUser ? req.companyUser.email : null }));

const CO = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';
const PW = 'Sturdy-Pass-9';
const DEV_A = 'device-aaaaaaaaaaaaaaaaaaaaaaaa';
const DEV_B = 'device-bbbbbbbbbbbbbbbbbbbbbbbb';
const DAY = 24 * 60 * 60 * 1000;

function seed({ live = true } = {}) {
    fake = createFakeSupabase({
        distributors: [{ id: 'd1', name: 'CHC Paint', is_default: true, support_email: 'info@chcpaint.com', settings: {} }],
        companies: [
            { id: CO, name: 'Assured', slug: 'assured', is_active: true, access_code: bcrypt.hashSync('12345', 4), settings: { users: { enabled: true } }, distributor_id: null, email_config: {} },
            { id: OTHER, name: 'Other', slug: 'other', is_active: true, access_code: bcrypt.hashSync('99999', 4), settings: {}, distributor_id: null, email_config: {} }
        ],
        company_users: [{ id: OWNER, company_id: CO, email: 'owner@assured.test', name: 'Olive Owner', role: 'owner', is_active: true, password_hash: bcrypt.hashSync(PW, 4), location_id: null }],
        company_user_logins: [], audit_log: [],
        // `live`: the protection has been running for over a week (an old remembered device exists).
        company_known_devices: live ? [{ id: 'k0', company_id: OTHER, device_hash: 'x'.repeat(64), first_seen_at: new Date(Date.now() - 8 * DAY).toISOString(), last_seen_at: new Date().toISOString() }] : []
    });
    alerts.length = 0;
    guard._reset();
    sessions.forget();
    admin = { id: 'a1', role: 'super_admin', name: 'Adam B' };
}
const tryCode = (code, device) => request(app).post('/api/auth/company-login').send({ slug: 'assured', access_code: code, device_id: device });
const tick = () => new Promise(r => setTimeout(r, 30));

test('wrong codes from a new device: a warning near the end, then the 5th locks it and CHC is emailed', async () => {
    seed();
    for (let i = 1; i <= 4; i++) {
        const r = await tryCode('00000', DEV_A);
        assert.equal(r.status, 401);
        if (i >= 2) assert.match(r.body.error, new RegExp(`${5 - i} tr`));
    }
    const fifth = await tryCode('00000', DEV_A);
    assert.equal(fifth.status, 423);
    assert.equal(fifth.body.locked, true);
    await tick();
    assert.equal(alerts.length, 1);
    assert.deepEqual(alerts[0].to, ['info@chcpaint.com']);
    assert.equal(alerts[0].companyName, 'Assured');
    assert.equal(alerts[0].warningOnly, false);
    assert.equal(alerts[0].failures.length, 5);
    assert.ok(fake.db.audit_log.some(a => a.action === 'sign_in_locked'));
});

test('while locked, a new device is refused even with the right code; a remembered device signs in as normal', async () => {
    seed();
    const ok = await tryCode('12345', DEV_B);          // DEV_B signed in before the trouble
    assert.equal(ok.status, 200);
    for (let i = 0; i < 5; i++) await tryCode('00000', DEV_A);
    const blocked = await tryCode('12345', DEV_A);
    assert.equal(blocked.status, 423, 'guessing cannot continue, right or wrong');
    const noDevice = await tryCode('12345', undefined);
    assert.equal(noDevice.status, 423);
    const shop = await tryCode('12345', DEV_B);
    assert.equal(shop.status, 200, 'the shop already using the portal is not affected');
});

test('wrong codes from a remembered device do not count, and a right code clears the count', async () => {
    seed();
    await tryCode('12345', DEV_B);
    for (let i = 0; i < 7; i++) assert.equal((await tryCode('00000', DEV_B)).status, 401);
    assert.equal((await guard.guardOf(CO)).locked, false);
    for (let i = 0; i < 4; i++) await tryCode('00000', DEV_A);
    assert.equal((await tryCode('12345', DEV_A)).status, 200);
    assert.equal((await guard.guardOf(CO)).failed_count, 0);
    for (let i = 0; i < 4; i++) await tryCode('00000', 'device-cccccccccccccccccccccccc');
    assert.equal((await guard.guardOf(CO)).locked, false, 'the count started again');
});

test('first week live: 5 wrong codes email a warning but lock nothing, so every shop has time to be remembered', async () => {
    seed({ live: false });
    for (let i = 0; i < 5; i++) assert.equal((await tryCode('00000', DEV_A)).status, 401);
    await tick();
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].warningOnly, true);
    assert.equal((await guard.guardOf(CO)).locked, false);
    assert.equal((await tryCode('12345', DEV_A)).status, 200);
});

test('a device is remembered when it signs in, and when it uses the store with a session', async () => {
    seed();
    const r = await tryCode('12345', DEV_A);
    assert.equal(fake.db.company_known_devices.filter(d => d.company_id === CO).length, 1);
    assert.equal(fake.db.company_known_devices.find(d => d.company_id === CO).device_hash, guard.deviceHash(DEV_A));
    assert.ok(!JSON.stringify(fake.db.company_known_devices).includes(DEV_A), 'only a hash is stored');
    await request(app).get('/api/store/assured/ping').set('Authorization', `Bearer ${r.body.token}`).set('X-Device-Id', DEV_B);
    await tick();
    assert.equal(await guard.isKnown(CO, guard.deviceHash(DEV_B)), true);
});

test('a personal login remembers the device and is never stopped by a lock on the shared code', async () => {
    seed();
    for (let i = 0; i < 5; i++) await tryCode('00000', DEV_A);
    const r = await request(app).post('/api/auth/company-user-login').send({ slug: 'assured', email: 'owner@assured.test', password: PW, device_id: DEV_A });
    assert.equal(r.status, 200);
    assert.equal(await guard.isKnown(CO, guard.deviceHash(DEV_A)), true);
});

test('unlock from the console: admins and branch managers can; other desk staff see it but cannot', async () => {
    seed();
    for (let i = 0; i < 5; i++) await tryCode('00000', DEV_A);
    admin = { id: 'd1', role: 'order_desk', name: 'Desk', company_ids: [CO] };
    const list = await request(app).get('/api/admin/sign-in-locks');
    assert.equal(list.status, 200);
    assert.equal(list.body.locks[0].company_name, 'Assured');
    assert.equal(list.body.can_unlock, false);
    assert.equal((await request(app).post(`/api/admin/sign-in-locks/${CO}/unlock`)).status, 403);
    admin = { id: 'd2', role: 'order_desk', name: 'Eric', is_branch_manager: true, company_ids: [OTHER] };
    assert.equal((await request(app).post(`/api/admin/sign-in-locks/${CO}/unlock`)).status, 404, 'not a customer they serve');
    admin = { id: 'd3', role: 'order_desk', name: 'Lucas', is_branch_manager: true, company_ids: [CO] };
    const u = await request(app).post(`/api/admin/sign-in-locks/${CO}/unlock`);
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.equal((await guard.guardOf(CO)).locked, false);
    assert.equal((await tryCode('12345', DEV_A)).status, 200);
    assert.ok(fake.db.audit_log.some(a => a.action === 'sign_in_unlocked' && a.details.by === 'Lucas'));
});

test('the customer’s owner sees the lock in Settings and unlocks it there', async () => {
    seed();
    for (let i = 0; i < 5; i++) await tryCode('00000', DEV_A);
    const login = await request(app).post('/api/auth/company-user-login').send({ slug: 'assured', email: 'owner@assured.test', password: PW, device_id: DEV_B });
    const tok = login.body.token;
    const s = await request(app).get('/api/store/assured/settings').set('Authorization', `Bearer ${tok}`);
    assert.equal(s.status, 200);
    assert.equal(s.body.sign_in_lock.locked, true);
    const u = await request(app).post('/api/store/assured/settings/sign-in/unlock').set('Authorization', `Bearer ${tok}`);
    assert.equal(u.status, 200);
    assert.equal((await guard.guardOf(CO)).locked, false);
    const shared = await tryCode('12345', DEV_B);
    const codeUnlock = await request(app).post('/api/store/assured/settings/sign-in/unlock').set('Authorization', `Bearer ${shared.body.token}`);
    assert.equal(codeUnlock.status, 403, 'the shared code cannot unlock itself');
});

test('sessions last 30 days, end when the code is changed, and a personal login ends when it is switched off', async () => {
    seed();
    const r = await tryCode('12345', DEV_A);
    const d = jwt.decode(r.body.token);
    assert.ok(d.exp - d.iat >= 29 * 24 * 3600, '30-day session');
    assert.ok(d.cv && d.cv.length === 16);
    const ping = tok => request(app).get('/api/store/assured/ping').set('Authorization', `Bearer ${tok}`);
    assert.equal((await ping(r.body.token)).status, 200);
    fake.db.companies[0].access_code = bcrypt.hashSync('54321', 4);           // CHC changes the code
    sessions.forget();                                                         // ...and up to a minute passes (each answer is cached a minute)
    const ended = await ping(r.body.token);
    assert.equal(ended.status, 401);
    assert.equal(ended.body.code, 'code_changed');
    const fresh = await tryCode('54321', DEV_A);
    assert.equal((await ping(fresh.body.token)).status, 200, 'the new code works straight away');

    const login = await request(app).post('/api/auth/company-user-login').send({ slug: 'assured', email: 'owner@assured.test', password: PW, device_id: DEV_A });
    assert.equal((await ping(login.body.token)).status, 200);
    fake.db.company_users[0].is_active = false;
    sessions.forget();
    const off = await ping(login.body.token);
    assert.equal(off.status, 401);
    assert.equal(off.body.code, 'login_off');
});

test('sessions made before this change (no code fingerprint) keep working until they run out', async () => {
    seed();
    const old = jwt.sign({ type: 'company', company_id: CO, slug: 'assured', company_name: 'Assured' }, process.env.JWT_SECRET, { expiresIn: '24h' });
    assert.equal((await request(app).get('/api/store/assured/ping').set('Authorization', `Bearer ${old}`)).status, 200);
});

test('before migration 077 is run, sign-in works exactly as before', async () => {
    seed();
    delete fake.db.company_sign_in_guard; delete fake.db.company_known_devices; delete fake.db.company_sign_in_failures;
    for (let i = 0; i < 8; i++) assert.equal((await tryCode('00000', DEV_A)).status, 401);
    assert.equal((await tryCode('12345', DEV_A)).status, 200);
});

test('hidden from search engines: robots.txt, a header on every response, and a tag on every page', () => {
    assert.match(fs.readFileSync(path.join(ROOT, 'public/robots.txt'), 'utf8'), /User-agent: \*\s+Disallow: \//);
    assert.match(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'), /X-Robots-Tag', 'noindex, nofollow/);
    for (const f of ['public/index.html', 'public/store.html', 'public/help.html', 'public/kiosk.html', 'public/set-password.html', 'admin/index.html']) {
        assert.match(fs.readFileSync(path.join(ROOT, f), 'utf8'), /<meta name="robots" content="noindex, nofollow/, f);
    }
});
