/**
 * routes/spend-targets.js -- spend targets by shop (PPG, Sundries, Total).
 *
 * One router, two doors:
 *   shop store     /api/store/:slug/targets            (makeStoreRouter)
 *   CHC console    /api/admin/companies/:companyId/targets  (makeAdminRouter)
 *
 *   GET  /?period_type=month|quarter|year&period=YYYY-MM-01
 *        settings, the periods to pick from, and each shop's progress
 *   PUT  /settings  { enabled, periods: ['month','quarter','year'] }
 *        which kinds of target this customer uses (off by default)
 *   PUT  /          { period_type, period_start, targets: [{ location_id|null,
 *                     ppg_target, sundries_target, total_target }] }
 *
 * Who can change things: in the store, owner accounts only (an owner tied to
 * one shop sets that shop's targets only); in the console, CHC staff who can
 * manage the company. Everyone who can see Reports can see progress, under the
 * same rules as the other reports. Every change is audited.
 */

const express = require('express');
const { supabaseAdmin } = require('../utils/supabase');
const { isValidUUID } = require('../utils/sanitize');
const T = require('../utils/spend-targets');

function readPeriod(q) {
    const type = T.PERIOD_TYPES.includes(q.period_type) ? q.period_type : null;
    return { type, start: q.period ? String(q.period) : null };
}

async function companySettings(companyId) {
    const { data } = await supabaseAdmin.from('companies').select('settings').eq('id', companyId).maybeSingle();
    return (data && data.settings) || {};
}

/**
 * The shared GET. `ctx`: { companyId, locationId (limit), canEdit, hidePricing }.
 */
async function getProgress(req, res, ctx) {
    const settings = await companySettings(ctx.companyId);
    const ts = T.targetSettings(settings);
    const base = { settings: ts, can_edit: ctx.canEdit };
    if (!ts.enabled) return res.json({ ...base, off: true });
    if (ctx.hidePricing) return res.json({ ...base, off: true, message: 'Prices are hidden for this account, so dollar targets are not shown.' });

    let { type, start } = readPeriod(req.query);
    if (!type || !ts.periods.includes(type)) type = ts.periods[0];
    const periods = T.recentPeriods(type);
    if (!start || !T.isPeriodStart(type, start)) start = periods[0].start;
    try {
        const progress = await T.progressFor(supabaseAdmin, { companyId: ctx.companyId, locationId: ctx.locationId || null, periodType: type, periodStart: start });
        res.json({ ...base, period_types: ts.periods, periods, ...progress });
    } catch (err) {
        if (T.missing075(err)) return res.status(409).json({ ...base, error: T.NEEDS_075 });
        throw err;
    }
}

async function putSettings(req, res, ctx) {
    const next = T.cleanSettings(req.body);
    const settings = await companySettings(ctx.companyId);
    const merged = { ...settings, spend_targets: next };
    const { error } = await supabaseAdmin.from('companies').update({ settings: merged }).eq('id', ctx.companyId);
    if (error) throw error;
    await ctx.audit('spend_targets_settings', { ...next });
    res.json({ settings: next, message: next.enabled ? 'Targets switched on.' : 'Targets switched off.' });
}

async function putTargets(req, res, ctx) {
    const b = req.body || {};
    const settings = T.targetSettings(await companySettings(ctx.companyId));
    if (!settings.enabled || !settings.periods.includes(b.period_type)) {
        return res.status(400).json({ error: 'Switch on that kind of target first.' });
    }
    try {
        const out = await T.saveTargets(supabaseAdmin, {
            companyId: ctx.companyId, periodType: b.period_type, periodStart: String(b.period_start || ''),
            rows: b.targets, allowedLocationIds: ctx.locationId ? [ctx.locationId] : null, actor: ctx.actor
        });
        await ctx.audit('spend_targets_saved', { period_type: b.period_type, period_start: b.period_start, ...out });
        res.json({ ...out, message: 'Targets saved.' });
    } catch (err) {
        if (err && err.status) return res.status(err.status).json({ error: err.message });
        if (T.missing075(err)) return res.status(409).json({ error: T.NEEDS_075 });
        throw err;
    }
}

const wrap = fn => (req, res) => fn(req, res).catch(err => {
    console.error('Spend targets error:', err);
    res.status(500).json({ error: 'Something went wrong with the targets. Please try again.' });
});

/** The store door. Mounted after requireCompanyAuth. */
function makeStoreRouter({ moduleEnabled, hidePricingEnabled }) {
    const router = express.Router({ mergeParams: true });

    async function ctxFor(req, res) {
        const settings = await companySettings(req.company.id);
        if (moduleEnabled(settings, 'restricted_reports') && !req.companyUser) {
            res.status(403).json({ error: 'Reports are available to people with their own account. Please sign in with your account.', code: 'reports_need_account' });
            return null;
        }
        const u = req.companyUser;
        return {
            companyId: req.company.id,
            locationId: u && u.location_id ? u.location_id : null,
            canEdit: !!(u && u.role === 'owner'),
            hidePricing: hidePricingEnabled(settings),
            actor: { type: 'company_user', id: u ? u.id : null, name: u ? (u.name || u.email) : null },
            audit: async (action, details) => {
                try {
                    await supabaseAdmin.from('audit_log').insert({ admin_id: null, action, entity_type: 'company', entity_id: req.company.id,
                        details: { ...details, by: u ? (u.name || u.email) : null, by_user_id: u ? u.id : null, via: 'store' }, ip_address: req.ip });
                } catch (e) { console.error('Audit log write failed:', e); }
            }
        };
    }
    const owner = (ctx, res) => {
        if (!ctx.canEdit) { res.status(403).json({ error: 'Only an owner account can change targets.' }); return false; }
        return true;
    };

    router.get('/', wrap(async (req, res) => { const ctx = await ctxFor(req, res); if (ctx) await getProgress(req, res, ctx); }));
    router.put('/settings', wrap(async (req, res) => {
        const ctx = await ctxFor(req, res); if (!ctx || !owner(ctx, res)) return;
        if (ctx.locationId) return res.status(403).json({ error: 'Switching targets on or off is for an owner of the whole company.' });
        await putSettings(req, res, ctx);
    }));
    router.put('/', wrap(async (req, res) => { const ctx = await ctxFor(req, res); if (ctx && owner(ctx, res)) await putTargets(req, res, ctx); }));
    return router;
}

/** The console door. Mounted behind requireCompanyAccess. */
function makeAdminRouter() {
    const router = express.Router({ mergeParams: true });
    function ctxFor(req) {
        return {
            companyId: req.params.companyId, locationId: null, canEdit: true, hidePricing: false,
            actor: { type: 'admin', id: req.admin.id, name: req.admin.name || req.admin.email },
            audit: async (action, details) => {
                try {
                    await supabaseAdmin.from('audit_log').insert({ admin_id: req.admin.id, action, entity_type: 'company', entity_id: req.params.companyId, details, ip_address: req.ip });
                } catch (e) { console.error('Audit log write failed:', e); }
            }
        };
    }
    router.use((req, res, next) => isValidUUID(req.params.companyId) ? next() : res.status(400).json({ error: 'Invalid company.' }));
    router.get('/', wrap((req, res) => getProgress(req, res, ctxFor(req))));
    router.put('/settings', wrap((req, res) => putSettings(req, res, ctxFor(req))));
    router.put('/', wrap((req, res) => putTargets(req, res, ctxFor(req))));
    return router;
}

module.exports = { makeStoreRouter, makeAdminRouter };
