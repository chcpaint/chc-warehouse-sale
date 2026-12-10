/**
 * routes/self-serve-store.js -- a customer's owner manages their own options.
 *
 * Mounted from routes/storefront.js at /api/store/:slug/settings, behind
 * requireCompanyAuth.
 *
 *   GET  /                    what the owner can switch, and where each stands
 *   PUT  /modules/:name       { enabled, confirm_dependents? }
 *   PUT  /inventory-features  { features: { receiving, counts, transfers, labels, analytics } }
 *   PUT  /invoices            { split_invoices }
 *   POST /sign-in/unlock      unlock the access code after too many wrong tries
 *
 * So CHC does not have to manage these unless a customer asks. The same rules
 * as CHC's own Modules switch apply (utils/modules.js): a module that needs
 * another one, or that the customer is billed for and has not subscribed to,
 * will not turn on; turning one off never deletes anything.
 *
 * WHAT IS NOT HERE, ON PURPOSE
 *   - Anything about how people sign in: individual logins (users) and People &
 *     activity stay CHC's. Assured's three-step sign-in can never be changed
 *     from a store.
 *   - Hide pricing, ShopSafe and anything unreleased.
 *
 * Who: an owner account for the whole company (not one tied to a single shop),
 * or a manager CHC has ticked for the Manage screen who covers every shop.
 * The shared access code can read nothing here. CHC can lock a customer's
 * settings from the console (settings.self_serve.locked); then this is
 * read-only and says to ask CHC. Every change is in the audit log.
 */

const express = require('express');
const { supabaseAdmin } = require('../utils/supabase');
const { MODULES, moduleStatus, canSetModule, withModule, dependentsOf, moduleEnabled } = require('../utils/modules');
const { inventorySettings, INVENTORY_FEATURES } = require('../utils/inventory');
const guard = require('../utils/sign-in-guard');
const shopAdmin = require('../utils/shop-admin');

const router = express.Router({ mergeParams: true });

/** The modules an owner may switch, in the order the store shows them. */
const SELF_SERVE = ['inventory', 'scan_out', 'kits', 'kit_submissions', 'insights', 'new_look', 'restricted_reports'];

const FEATURE_LABEL = {
    receiving: ['Deliveries', 'Receive CHC orders into stock, with damaged and short handling.'],
    counts: ['Cycle counts', 'Count the shelf and post the differences.'],
    transfers: ['Transfers', 'Move stock between your shops.'],
    labels: ['Shelf labels', 'Print your own barcode labels.'],
    analytics: ['Usage reports', 'What was used, by day, item and job.']
};

// Plain words for a shop, where the console's label is written for CHC.
const STORE_TEXT = {
    inventory: { group: 'Inventory and kiosk', label: 'Inventory', blurb: 'Scan stock in and out, count the shelf, and have reorders drafted from your minimums.' },
    scan_out: { group: 'Inventory and kiosk', label: 'Scan-out kiosk', blurb: 'A tablet at the paint cage: people scan their badge, then what they take. Set it up from Inventory once it is on.' },
    kits: { group: 'Inventory and kiosk', label: 'Repair kits', blurb: 'Take a job’s materials out of stock in one go, against a repair order.' },
    kit_submissions: { group: 'Inventory and kiosk', label: 'Insurance kit submissions', blurb: 'A numbered PDF of a kit’s materials for Mitchell, CCC ONE or Audatex. Works without inventory.' },
    insights: { group: 'Reports', label: 'Insights (AI)', blurb: 'A button on Reports: one AI call reads your own numbers and suggests what is going well and what to look at. No names or contact details are sent; every use is logged.' },
    new_look: { group: 'Reports', label: 'New look and Today screen', blurb: 'A menu down the side and a Today screen that opens on what needs doing. Off changes nothing.' },
    restricted_reports: { group: 'Reports', label: 'Reports for signed-in people only', blurb: 'Hide Reports from anyone using the shared access code. People with their own login see their own shop; owners see every shop.' }
};

async function loadCompany(id) {
    const { data } = await supabaseAdmin.from('companies').select('id, name, settings, email_config').eq('id', id).maybeSingle();
    return data || null;
}

async function audit(req, action, details) {
    try {
        const u = req.companyUser || {};
        await supabaseAdmin.from('audit_log').insert({
            admin_id: null, action, entity_type: 'company', entity_id: req.company.id,
            details: { ...details, by: u.name || u.email || null, by_user_id: u.id || null, via: 'store' }, ip_address: req.ip
        });
    } catch (e) { console.error('Audit log write failed:', e); }
}

/** An owner of the whole company, and not locked by CHC. Returns the company, or null after replying. */
async function ownerGate(req, res, { write }) {
    const u = req.companyUser;
    // A manager CHC ticked for the Manage screen, covering every shop, counts
    // as an owner here (utils/shop-admin.js).
    const manager = u && u.role !== 'owner' ? await shopAdmin.managerOf(req.company.id, u).catch(() => ({ ok: false })) : null;
    if (manager && manager.ok && manager.companyWide) {
        // fall through to the company checks below
    } else if (!u || u.role !== 'owner') {
        res.status(403).json({ error: 'Settings are for an owner account. Ask your owner, or CHC.' });
        return null;
    }
    if (u.location_id && !(manager && manager.ok && manager.companyWide)) {
        res.status(403).json({ error: 'These settings cover every shop, so they are for an owner of the whole company. Ask your owner, or CHC.' });
        return null;
    }
    const company = await loadCompany(req.company.id);
    if (!company) { res.status(404).json({ error: 'Company not found.' }); return null; }
    if (write && company.settings && company.settings.self_serve && company.settings.self_serve.locked === true) {
        res.status(403).json({ error: 'CHC manages these settings for your account. Ask your CHC rep to change them.' });
        return null;
    }
    return company;
}

function view(company) {
    const status = new Map(moduleStatus(company.settings).map(m => [m.name, m]));
    const inv = inventorySettings(company.settings);
    return {
        locked: !!(company.settings && company.settings.self_serve && company.settings.self_serve.locked === true),
        modules: SELF_SERVE.map(name => {
            const s = status.get(name);
            const t = STORE_TEXT[name];
            return {
                name, group: t.group, label: t.label, blurb: t.blurb,
                enabled: s.enabled,
                requires: s.requires.map(r => (STORE_TEXT[r] || MODULES[r] || {}).label || r),
                blocked_by: s.blocked_by.map(r => (STORE_TEXT[r] || MODULES[r] || {}).label || r),
                needs_subscription: s.billing_locked,
                available: s.available
            };
        }),
        inventory_features: moduleEnabled(company.settings, 'inventory')
            ? INVENTORY_FEATURES.map(f => ({ name: f, label: FEATURE_LABEL[f][0], blurb: FEATURE_LABEL[f][1], enabled: inv.features[f] !== false }))
            : [],
        split_invoices: !!(company.email_config && company.email_config.split_invoices === true),
        targets: !!(company.settings && company.settings.spend_targets && company.settings.spend_targets.enabled === true)
    };
}

router.get('/', async (req, res) => {
    try {
        const company = await ownerGate(req, res, { write: false });
        if (!company) return;
        const g = await guard.guardOf(company.id);
        res.json({ ...view(company), sign_in_lock: g.locked ? { locked: true, locked_at: g.locked_at } : { locked: false } });
    } catch (err) {
        console.error('Self-serve settings load error:', err);
        res.status(500).json({ error: 'Could not load your settings.' });
    }
});

router.put('/modules/:name', async (req, res) => {
    try {
        const name = String(req.params.name || '');
        if (!SELF_SERVE.includes(name)) return res.status(403).json({ error: 'That setting is managed by CHC. Ask your CHC rep.' });
        const company = await ownerGate(req, res, { write: true });
        if (!company) return;

        const enabled = req.body && req.body.enabled === true;
        const check = canSetModule(company.settings, name, enabled);
        if (!check.ok) {
            const st = moduleStatus(company.settings).find(m => m.name === name);
            if (st && st.billing_locked) return res.status(402).json({ error: `${STORE_TEXT[name].label} is a paid option on your account. Ask your CHC rep to add it.` });
            const missing = st ? st.blocked_by.map(r => (STORE_TEXT[r] || MODULES[r] || {}).label || r) : [];
            return res.status(400).json({ error: missing.length ? `Turn ${missing.join(' and ')} on first.` : check.error });
        }
        const collateral = enabled ? [] : dependentsOf(name).filter(dep => moduleEnabled(company.settings, dep));
        if (collateral.length && !(req.body && req.body.confirm_dependents === true)) {
            return res.status(409).json({
                error: `Turning ${STORE_TEXT[name].label} off also stops ${collateral.map(d => (STORE_TEXT[d] || MODULES[d]).label).join(' and ')}. Nothing is deleted; switching back on restores everything.`,
                dependents: collateral
            });
        }

        const settings = withModule(company.settings, name, { enabled });
        const { error } = await supabaseAdmin.from('companies').update({ settings, updated_at: new Date().toISOString() }).eq('id', company.id);
        if (error) throw error;
        await audit(req, enabled ? 'module_enabled' : 'module_disabled', { module: name, dependents_stopped: collateral });
        res.json({ message: `${STORE_TEXT[name].label} is ${enabled ? 'on' : 'off'}.${enabled ? '' : ' Nothing was deleted.'}`, ...view({ ...company, settings }) });
    } catch (err) {
        console.error('Self-serve module error:', err);
        res.status(500).json({ error: 'Could not change that setting.' });
    }
});

router.put('/inventory-features', async (req, res) => {
    try {
        const company = await ownerGate(req, res, { write: true });
        if (!company) return;
        if (!moduleEnabled(company.settings, 'inventory')) return res.status(400).json({ error: 'Turn Inventory on first.' });
        const current = inventorySettings(company.settings);
        const body = (req.body && req.body.features) || {};
        const features = INVENTORY_FEATURES.reduce((acc, f) => {
            acc[f] = typeof body[f] === 'boolean' ? body[f] : current.features[f];
            return acc;
        }, {});
        const raw = (company.settings && company.settings.inventory) || {};
        const settings = { ...(company.settings || {}), inventory: { ...raw, features } };
        const { error } = await supabaseAdmin.from('companies').update({ settings, updated_at: new Date().toISOString() }).eq('id', company.id);
        if (error) throw error;
        await audit(req, 'inventory_settings_updated', { features });
        res.json({ message: 'Saved.', ...view({ ...company, settings }) });
    } catch (err) {
        console.error('Self-serve inventory features error:', err);
        res.status(500).json({ error: 'Could not change that setting.' });
    }
});

router.put('/invoices', async (req, res) => {
    try {
        const company = await ownerGate(req, res, { write: true });
        if (!company) return;
        const split = !!(req.body && req.body.split_invoices === true);
        const email_config = { ...(company.email_config || {}), split_invoices: split };
        const { error } = await supabaseAdmin.from('companies').update({ email_config, updated_at: new Date().toISOString() }).eq('id', company.id);
        if (error) throw error;
        await audit(req, 'split_invoices_' + (split ? 'on' : 'off'), {});
        res.json({ message: split ? 'PPG and Sundries will be invoiced separately from your next invoice.' : 'One invoice per order from your next invoice.', ...view({ ...company, email_config }) });
    } catch (err) {
        console.error('Self-serve invoices error:', err);
        res.status(500).json({ error: 'Could not change that setting.' });
    }
});

/**
 * POST /sign-in/unlock -- the access code locked after too many wrong tries;
 * the owner unlocks it. Allowed even when CHC manages the other settings
 * (a lock is about getting in, not about options). Audited.
 */
router.post('/sign-in/unlock', async (req, res) => {
    try {
        const company = await ownerGate(req, res, { write: false });
        if (!company) return;
        const g = await guard.guardOf(company.id);
        if (!g.locked) return res.json({ message: 'Sign-in is not locked.', sign_in_lock: { locked: false } });
        const u = req.companyUser || {};
        await guard.unlock(company.id, (u.name || u.email || 'Owner') + ' (owner)');
        await audit(req, 'sign_in_unlocked', { locked_at: g.locked_at });
        res.json({ message: 'Unlocked. New devices can sign in with your code again.', sign_in_lock: { locked: false } });
    } catch (err) {
        console.error('Self-serve unlock error:', err);
        res.status(500).json({ error: 'Could not unlock.' });
    }
});

module.exports = router;
module.exports.SELF_SERVE = SELF_SERVE;
