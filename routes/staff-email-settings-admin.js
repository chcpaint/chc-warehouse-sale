/**
 * routes/staff-email-settings-admin.js -- which order steps email staff.
 *
 * Mounted from routes/admin.js at /api/admin/staff-email-settings.
 *
 *   GET /   the switches for this distributor, its staff email domains, and
 *           whether this account may change them
 *   PUT /   { steps: { order_placed: true, ... }, domains?: ['chcpaint.com'] }
 *           full admins only
 *
 * Customers' own emails never change here: these switches only decide whether
 * staff are copied (see utils/staff-email-prefs.js).
 */
const express = require('express');
const { supabaseAdmin } = require('../utils/supabase');
const { requireFullAdmin } = require('../middleware/auth');
const { staffDistributorId } = require('../utils/order-scope');
const P = require('../utils/staff-email-prefs');

const router = express.Router();
const canEdit = req => !!req.admin && ['super_admin', 'admin', 'platform_admin'].includes(req.admin.role);

async function distributorOf(req) {
    const id = staffDistributorId(req);
    let q = supabaseAdmin.from('distributors').select('id, name, settings, support_email, is_default');
    q = id ? q.eq('id', id) : q.eq('is_default', true);
    const { data } = await q.maybeSingle();
    return data || null;
}

function view(d) {
    const steps = P.stepsOf(d.settings);
    return {
        distributor: d.name,
        steps: P.STEPS.map(s => ({ key: s.key, label: s.label, blurb: s.blurb, enabled: steps[s.key], default: s.default })),
        domains: P.domainsOf(d),
        domains_set: !!(d.settings && d.settings.staff_emails && Array.isArray(d.settings.staff_emails.domains))
    };
}

router.get('/', async (req, res) => {
    try {
        const d = await distributorOf(req);
        if (!d) return res.status(404).json({ error: 'Distributor not found.' });
        res.json({ ...view(d), can_edit: canEdit(req) });
    } catch (err) {
        console.error('Staff email settings load error:', err);
        res.status(500).json({ error: 'Could not load the email settings.' });
    }
});

router.put('/', requireFullAdmin, async (req, res) => {
    try {
        const d = await distributorOf(req);
        if (!d) return res.status(404).json({ error: 'Distributor not found.' });
        const b = req.body || {};
        if (b.steps && typeof b.steps !== 'object') return res.status(400).json({ error: 'Send the switches as { steps: { name: true/false } }.' });
        if (b.domains !== undefined && !Array.isArray(b.domains)) return res.status(400).json({ error: 'Domains must be a list.' });
        const before = P.stepsOf(d.settings);
        const settings = P.withStaffEmails(d.settings, { steps: b.steps, domains: b.domains });
        const { error } = await supabaseAdmin.from('distributors').update({ settings }).eq('id', d.id);
        if (error) throw error;
        P._resetCache();
        const after = P.stepsOf(settings);
        const changed = P.KEYS.filter(k => before[k] !== after[k]).map(k => `${k}: ${after[k] ? 'on' : 'off'}`);
        try {
            await supabaseAdmin.from('audit_log').insert({
                admin_id: req.admin.id, action: 'staff_email_settings_changed', entity_type: 'distributor', entity_id: d.id,
                details: { changed, domains: P.domainsOf({ ...d, settings }) }, ip_address: req.ip
            });
        } catch (e) { console.error('Audit log write failed:', e.message); }
        res.json({ message: changed.length ? 'Saved. Staff emails changed: ' + changed.join(', ') + '.' : 'Saved.', ...view({ ...d, settings }), can_edit: true });
    } catch (err) {
        console.error('Staff email settings save error:', err);
        res.status(500).json({ error: 'Could not save the email settings.' });
    }
});

module.exports = router;
