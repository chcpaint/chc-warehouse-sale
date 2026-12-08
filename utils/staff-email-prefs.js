/**
 * utils/staff-email-prefs.js -- which steps of an order email the distributor's
 * own staff.
 *
 * Staff were copied on every step of every order (placed, out for delivery,
 * invoice, paid and closed, notes, stock alerts), and their inboxes filled up.
 * Each distributor now switches each step on or off for its staff, in the
 * console (Staff > Email notifications). Customers' own emails never change.
 *
 * WHO COUNTS AS STAFF
 * Not just the branch lists. CHC people also sit on customers' own lists (a
 * VP on a customer's manager list, a branch person on a shop's notify list),
 * and they were copied on everything through those too. An address is staff
 * when it is:
 *   - on any of the distributor's branch email lists,
 *   - a staff login (admin_users) of the distributor, or
 *   - on one of the distributor's own email domains (CHC: chcpaint.com).
 * The domains come from settings.staff_emails.domains, or else from the
 * distributor's support address (never a public mail service).
 *
 * Settings live in distributors.settings.staff_emails:
 *   { steps: { order_placed: true, order_status: false, ... }, domains: [...] }
 * A step not set uses its default below.
 */
const { supabaseAdmin } = require('./supabase');

const STEPS = [
    { key: 'order_placed', label: 'New order placed', default: true,
      blurb: 'The new-order email, with prices, to the branch that serves the shop.' },
    { key: 'customer_message', label: 'Messages from customers', default: true,
      blurb: 'A shop adds a note to an order or sends a message.' },
    { key: 'item_request', label: 'New item requests', default: true,
      blurb: 'A shop asks for an item that is not on their list (to the item-request inbox).' },
    { key: 'order_status', label: 'Out for delivery / partial shipment', default: false,
      blurb: 'Copy of the status email the shop gets.' },
    { key: 'invoice_ready', label: 'Invoice uploaded', default: false,
      blurb: 'Copy of the "your invoice is ready" email.' },
    { key: 'order_closed', label: 'Paid and closed', default: false,
      blurb: 'Copy of the payment-received email.' },
    { key: 'staff_note', label: 'Notes and messages sent to a shop', default: false,
      blurb: 'Copy of a note staff add to an order or a message staff send a shop.' },
    { key: 'item_request_done', label: 'Item request completed or declined', default: false,
      blurb: 'Copy of the "ready to order" or "can’t supply" email.' },
    { key: 'stock_alerts', label: 'Low-stock and reorder alerts', default: false,
      blurb: 'For shops using inventory: low-stock digests and drafted reorders.' }
];
const KEYS = STEPS.map(s => s.key);

// Public mail services are never treated as a distributor's own domain.
const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'yahoo.ca',
    'icloud.com', 'me.com', 'mac.com', 'aol.com', 'msn.com', 'rogers.com', 'bell.net', 'sympatico.ca', 'shaw.ca', 'telus.net', 'proton.me', 'protonmail.com']);

const norm = e => String(e || '').trim().toLowerCase();
const domainOf = e => { const m = norm(e).match(/@([^@\s]+)$/); return m ? m[1] : ''; };
const cleanDomain = d => norm(d).replace(/^@/, '').replace(/[^a-z0-9.-]/g, '');

/** The on/off for every step, with defaults filled in. */
function stepsOf(distributorSettings) {
    const set = (distributorSettings && distributorSettings.staff_emails && distributorSettings.staff_emails.steps) || {};
    const out = {};
    for (const s of STEPS) out[s.key] = typeof set[s.key] === 'boolean' ? set[s.key] : s.default;
    return out;
}

/** The distributor's own email domains. */
function domainsOf(distributor) {
    const set = distributor && distributor.settings && distributor.settings.staff_emails && distributor.settings.staff_emails.domains;
    if (Array.isArray(set)) return [...new Set(set.map(cleanDomain).filter(d => d && d.includes('.') && !FREE_MAIL.has(d)))];
    const d = domainOf(distributor && distributor.support_email);
    return d && !FREE_MAIL.has(d) ? [d] : [];
}

// One look-up per distributor a minute: who its staff are.
const CACHE_MS = 60 * 1000;
const cache = new Map();

async function loadDistributor(companyId) {
    let distributorId = null;
    if (companyId) {
        const { data: co } = await supabaseAdmin.from('companies').select('distributor_id').eq('id', companyId).maybeSingle();
        distributorId = (co && co.distributor_id) || null;
    }
    let q = supabaseAdmin.from('distributors').select('id, settings, support_email, is_default');
    q = distributorId ? q.eq('id', distributorId) : q.eq('is_default', true);
    const { data } = await q.maybeSingle();
    return data || null;
}

async function staffAddresses(distributor) {
    const key = distributor ? distributor.id : 'none';
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.emails;
    const emails = new Set();
    try {
        let a = supabaseAdmin.from('admin_users').select('email, distributor_id');
        const { data: admins } = await a;
        for (const r of admins || []) {
            if (!distributor || !r.distributor_id || r.distributor_id === distributor.id) emails.add(norm(r.email));
        }
        const { data: branches } = await supabaseAdmin.from('supplier_branches').select('emails, distributor_id');
        for (const b of branches || []) {
            if (distributor && b.distributor_id && b.distributor_id !== distributor.id) continue;
            for (const e of Array.isArray(b.emails) ? b.emails : []) emails.add(norm(e));
        }
    } catch (e) { console.error('Staff email list load failed (non-blocking):', e.message); }
    emails.delete('');
    cache.set(key, { at: Date.now(), emails });
    return emails;
}

/**
 * The rule for one step of one customer's emails:
 *   { on, isStaff(email) }
 * When `on` is false, staff addresses are taken off that email.
 */
async function staffRule(companyId, step) {
    if (!KEYS.includes(step)) throw new Error(`staff-email-prefs: unknown step ${step}`);
    const distributor = await loadDistributor(companyId);
    const on = stepsOf(distributor && distributor.settings)[step];
    if (on) return { on: true, isStaff: () => false, distributor };
    const emails = await staffAddresses(distributor);
    const domains = domainsOf(distributor);
    const isStaff = e => { const n = norm(e); return emails.has(n) || domains.includes(domainOf(n)); };
    return { on: false, isStaff, distributor };
}

/** `list` without staff addresses when this step is off for this customer's distributor. */
async function forStep(companyId, step, list) {
    const arr = Array.isArray(list) ? list : [];
    if (!arr.length) return arr;
    const rule = await staffRule(companyId, step);
    return rule.on ? arr : arr.filter(e => !rule.isStaff(e));
}

/** Save the switches (and optionally the domains) into a distributor's settings. */
function withStaffEmails(settings, { steps, domains } = {}) {
    const current = (settings && settings.staff_emails) || {};
    const next = { ...current };
    if (steps && typeof steps === 'object') {
        const merged = { ...stepsOf(settings) };
        for (const k of KEYS) if (typeof steps[k] === 'boolean') merged[k] = steps[k];
        next.steps = merged;
    }
    if (Array.isArray(domains)) next.domains = [...new Set(domains.map(cleanDomain).filter(d => d && d.includes('.') && !FREE_MAIL.has(d)))].slice(0, 10);
    return { ...(settings || {}), staff_emails: next };
}

function _resetCache() { cache.clear(); }

module.exports = { STEPS, KEYS, stepsOf, domainsOf, staffRule, forStep, withStaffEmails, loadDistributor, FREE_MAIL, _resetCache };
