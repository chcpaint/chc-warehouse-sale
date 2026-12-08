/**
 * tests/staff-email-prefs.test.js -- which order steps email staff.
 *
 * Staff inboxes were filling with a copy of every step of every order. Each
 * distributor now switches each step on or off for its staff; by default only
 * new orders, customer messages and new item requests reach staff. Customers'
 * own emails never change.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { createFakeSupabase } = require('./helpers/fake-supabase');

const ROOT = path.resolve(__dirname, '..');
let fake = createFakeSupabase();
let admin = null;
const supabaseProxy = new Proxy({}, { get: (_t, p) => { const v = fake[p]; return typeof v === 'function' ? v.bind(fake) : v; } });
const stubs = {
    [path.join(ROOT, 'utils/supabase.js')]: { supabaseAdmin: supabaseProxy },
    [path.join(ROOT, 'middleware/auth.js')]: {
        requireFullAdmin: (req, res, next) => (['super_admin', 'admin'].includes(req.admin.role) ? next() : res.status(403).json({ error: 'Full admin only.' }))
    },
    [path.join(ROOT, 'utils/order-scope.js')]: { staffDistributorId: req => req.admin.distributor_id || null }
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
const P = require('../utils/staff-email-prefs');
const { resolveOrderRecipients } = require('../utils/recipients');
const settingsRouter = require('../routes/staff-email-settings-admin');

const DIST = '44444444-4444-4444-8444-444444444444';
const CO = '11111111-1111-4111-8111-111111111111';
const LOC = '33333333-3333-4333-8333-333333333333';
const BR = '55555555-5555-4555-8555-555555555555';

function reset(staffEmails) {
    fake = createFakeSupabase({
        distributors: [{ id: DIST, name: 'CHC Paint', is_default: true, support_email: 'info@chcpaint.com',
            settings: staffEmails ? { staff_emails: staffEmails } : {} }],
        companies: [{ id: CO, name: 'Concord', slug: 'concord', distributor_id: DIST, contact_email: 'ramzy@concord.example',
            email_config: { manager_emails: ['ehsan@concord.example', 'manny@chcpaint.com', 'vp@other-staff.example'] } }],
        company_locations: [{ id: LOC, company_id: CO, name: 'Concord', is_active: true, supplier_branch_id: BR,
            notify_emails: ['shop@concord.example', 'fran@chcpaint.com'] }],
        supplier_branches: [{ id: BR, name: 'Woodbridge', emails: ['gabe@chcpaint.com', 'lucas@chcpaint.com'], is_active: true, distributor_id: DIST }],
        admin_users: [{ id: 'a1', email: 'vp@other-staff.example', role: 'super_admin', is_active: true, distributor_id: DIST }],
        admin_user_branches: [], audit_log: []
    });
    P._resetCache();
    admin = { id: 'a1', role: 'super_admin', distributor_id: DIST };
}
const order = { company_id: CO, location_id: LOC, contact_email: 'pat@concord.example' };
const sorted = a => [...a].sort();

test('by default staff get new orders, customer messages and new item requests, and nothing else', () => {
    const s = P.stepsOf({});
    assert.deepEqual(P.KEYS.filter(k => s[k]), ['order_placed', 'customer_message', 'item_request']);
});

test('a new order still reaches the branch and every staff member on the customer’s lists', async () => {
    reset();
    const r = await resolveOrderRecipients(order, { step: 'order_placed' });
    assert.deepEqual(sorted(r.staffTo), ['gabe@chcpaint.com', 'lucas@chcpaint.com']);
    assert.ok(r.customerTo.includes('manny@chcpaint.com'));
    assert.ok(r.to.includes('gabe@chcpaint.com'));
});

test('a step that is off: the customer still gets it, but no staff address does -- branch, own domain, or staff login', async () => {
    reset();
    const r = await resolveOrderRecipients(order, { step: 'order_status' });
    assert.deepEqual(r.staffTo, []);
    assert.deepEqual(sorted(r.to), ['ehsan@concord.example', 'pat@concord.example', 'ramzy@concord.example', 'shop@concord.example']);
    assert.deepEqual(sorted(r.customerTo), sorted(r.to));
});

test('switching a step on puts staff back on that email', async () => {
    reset({ steps: { invoice_ready: true } });
    const r = await resolveOrderRecipients(order, { step: 'invoice_ready' });
    assert.ok(r.to.includes('lucas@chcpaint.com'));
    assert.ok(r.to.includes('manny@chcpaint.com'));
    const closed = await resolveOrderRecipients(order, { step: 'order_closed' });
    assert.ok(!closed.to.includes('lucas@chcpaint.com'), 'other steps keep their own setting');
});

test('switching new orders off for staff leaves the customer’s copy alone', async () => {
    reset({ steps: { order_placed: false } });
    const r = await resolveOrderRecipients(order, { step: 'order_placed' });
    assert.deepEqual(r.staffTo, []);
    assert.ok(r.to.includes('pat@concord.example'));
    assert.ok(!r.to.includes('manny@chcpaint.com'));
});

test('with no step named, nothing changes (every existing caller keeps its old behaviour)', async () => {
    reset();
    const r = await resolveOrderRecipients(order);
    assert.ok(r.to.includes('gabe@chcpaint.com'));
    assert.ok(r.to.includes('manny@chcpaint.com'));
});

test('staff domains: from the support address by default, never a public mail service, and can be set', () => {
    assert.deepEqual(P.domainsOf({ support_email: 'info@chcpaint.com', settings: {} }), ['chcpaint.com']);
    assert.deepEqual(P.domainsOf({ support_email: 'someone@gmail.com', settings: {} }), []);
    assert.deepEqual(P.domainsOf({ settings: { staff_emails: { domains: ['@ChcPaint.com', 'gmail.com', 'x'] } } }), ['chcpaint.com']);
});

test('forStep: an item-request inbox or stock-alert list loses its staff only when that step is off', async () => {
    reset({ steps: { item_request: false } });
    assert.deepEqual(await P.forStep(CO, 'item_request', ['adam@chcpaint.com']), []);
    assert.deepEqual(await P.forStep(CO, 'stock_alerts', ['ramzy@concord.example', 'manny@chcpaint.com']), ['ramzy@concord.example']);
    reset({ steps: { stock_alerts: true } });
    assert.deepEqual(await P.forStep(CO, 'stock_alerts', ['ramzy@concord.example', 'manny@chcpaint.com']), ['ramzy@concord.example', 'manny@chcpaint.com']);
    await assert.rejects(() => P.forStep(CO, 'no_such_step', ['a@b.example']));
});

function app() {
    const a = express(); a.use(express.json());
    a.use('/api/admin/staff-email-settings', (req, res, next) => { req.admin = admin; next(); }, settingsRouter);
    return a;
}

test('the console: a full admin sees and switches each step; the change is saved and audited', async () => {
    reset();
    const g = await request(app()).get('/api/admin/staff-email-settings');
    assert.equal(g.status, 200);
    assert.equal(g.body.can_edit, true);
    assert.deepEqual(g.body.domains, ['chcpaint.com']);
    assert.equal(g.body.steps.find(s => s.key === 'order_status').enabled, false);
    const p = await request(app()).put('/api/admin/staff-email-settings').send({ steps: { order_status: true, order_placed: false, bogus: true } });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.match(p.body.message, /order_placed: off/);
    assert.match(p.body.message, /order_status: on/);
    const saved = fake.db.distributors[0].settings.staff_emails.steps;
    assert.equal(saved.order_status, true);
    assert.equal(saved.order_placed, false);
    assert.equal(saved.bogus, undefined);
    assert.equal(fake.db.audit_log[0].action, 'staff_email_settings_changed');
    const r = await resolveOrderRecipients(order, { step: 'order_status' });
    assert.ok(r.to.includes('gabe@chcpaint.com'), 'takes effect on the next email');
});

test('the console: domains can be changed; an order-desk account can look but not change anything', async () => {
    reset();
    const p = await request(app()).put('/api/admin/staff-email-settings').send({ domains: ['chcpaint.com', 'chc-ottawa.example'] });
    assert.deepEqual(p.body.domains, ['chcpaint.com', 'chc-ottawa.example']);
    admin = { id: 'd1', role: 'order_desk', distributor_id: DIST };
    const g = await request(app()).get('/api/admin/staff-email-settings');
    assert.equal(g.body.can_edit, false);
    assert.equal((await request(app()).put('/api/admin/staff-email-settings').send({ steps: { order_status: true } })).status, 403);
});
