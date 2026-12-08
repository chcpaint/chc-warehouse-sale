/**
 * routes/sign-in-locks-admin.js -- customers whose access code locked after too
 * many wrong tries, and the Unlock button.
 *
 * Mounted from routes/admin.js at /api/admin/sign-in-locks.
 *
 *   GET  /                    locked customers this account can see, with the
 *                             latest wrong tries (when, from where)
 *   POST /:companyId/unlock   unlock it
 *
 * Who may unlock: full admins, head office (order manager, sales director),
 * and branch managers on the order desk, for customers they serve. Every
 * unlock is in the audit log. The customer's own owner can also unlock from
 * the store's Settings (routes/self-serve-store.js).
 */
const express = require('express');
const { supabaseAdmin } = require('../utils/supabase');
const { isValidUUID } = require('../utils/sanitize');
const { companyInScope, isHeadOffice, staffDistributorId } = require('../utils/order-scope');
const guard = require('../utils/sign-in-guard');

const router = express.Router();

function canUnlock(admin) {
    if (!admin) return false;
    if (['super_admin', 'admin', 'platform_admin'].includes(admin.role) || isHeadOffice(admin.role)) return true;
    return admin.role === 'order_desk' && admin.is_branch_manager === true;
}

async function inScope(req, companyId) {
    if (!isValidUUID(companyId)) return false;
    if (req.admin.role === 'platform_admin') return true;
    return companyInScope(req, companyId);
}

router.get('/', async (req, res) => {
    try {
        const locks = await guard.lockedCompanies(null);
        if (!locks.length) return res.json({ locks: [], can_unlock: canUnlock(req.admin) });
        const ids = locks.map(l => l.company_id);
        let q = supabaseAdmin.from('companies').select('id, name, distributor_id').in('id', ids);
        const dist = staffDistributorId(req);
        const { data: cos } = await q;
        const out = [];
        for (const l of locks) {
            const co = (cos || []).find(c => c.id === l.company_id);
            if (!co || (dist && co.distributor_id && co.distributor_id !== dist)) continue;
            if (!(await inScope(req, co.id))) continue;
            out.push({ company_id: co.id, company_name: co.name, locked_at: l.locked_at, failures: await guard.recentFailures(co.id, 5) });
        }
        res.json({ locks: out, can_unlock: canUnlock(req.admin) });
    } catch (err) {
        console.error('Sign-in locks load error:', err);
        res.status(500).json({ error: 'Could not load sign-in locks.' });
    }
});

router.post('/:companyId/unlock', async (req, res) => {
    try {
        const { companyId } = req.params;
        if (!canUnlock(req.admin)) return res.status(403).json({ error: 'Only an admin or a branch manager can unlock sign-in.' });
        if (!(await inScope(req, companyId))) return res.status(404).json({ error: 'Customer not found.' });
        const { data: co } = await supabaseAdmin.from('companies').select('id, name').eq('id', companyId).maybeSingle();
        if (!co) return res.status(404).json({ error: 'Customer not found.' });
        const g = await guard.guardOf(companyId);
        if (!g.locked) return res.json({ message: `${co.name} is not locked.` });
        const who = req.admin.name || req.admin.email || 'CHC';
        await guard.unlock(companyId, who);
        try {
            await supabaseAdmin.from('audit_log').insert({ admin_id: req.admin.id, action: 'sign_in_unlocked', entity_type: 'company', entity_id: companyId,
                details: { locked_at: g.locked_at, by: who, via: 'console' }, ip_address: req.ip });
        } catch (e) { console.error('Audit log write failed:', e.message); }
        res.json({ message: `${co.name} is unlocked. New devices can sign in with the code again.` });
    } catch (err) {
        console.error('Sign-in unlock error:', err);
        res.status(500).json({ error: 'Could not unlock.' });
    }
});

module.exports = router;
