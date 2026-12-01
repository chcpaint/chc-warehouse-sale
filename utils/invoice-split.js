/**
 * utils/invoice-split.js -- separate PPG and Sundries invoices (migration 074).
 *
 * Some customers get different discounts and rebates on PPG paint lines and on
 * sundries, so CHC invoices the two halves of a mixed order separately. With
 * the customer's setting on (companies.email_config.split_invoices), staff say
 * "PPG" or "Sundries" when they upload, and an order holding both halves takes
 * two invoices:
 *
 *   invoice_*        the first one uploaded; invoice_group = its half
 *   split_invoice_*  the other half's
 *
 * Which half a line is in follows the PPG vs sundries report exactly
 * (utils/report-groups.js classify, with CHC's per-part corrections), so the
 * invoices, the report and the rebates all agree.
 *
 * Pure functions, plus one loader that annotates a page of orders.
 */

const { classify, loadOverrides, GROUP_LABEL } = require('./report-groups');

const GROUPS = ['ppg', 'sundries'];
const LABEL = { ppg: 'PPG', sundries: 'Sundries' };
const isGroup = g => g === 'ppg' || g === 'sundries';

/** The customer's setting. */
function splitEnabled(company) {
    return !!(company && company.email_config && company.email_config.split_invoices === true);
}

/**
 * Which halves an order holds: ['ppg'], ['sundries'], or both, in that order.
 * itemInfo: Map(product_id -> { brand, category }) for lines saved without them.
 */
function orderGroups(order, itemInfo, overrides) {
    const seen = new Set();
    for (const l of Array.isArray(order && order.items) ? order.items : []) {
        if (!l) continue;
        const q = Number(l.quantity != null ? l.quantity : l.qty);
        if (!(q > 0)) continue;
        const known = (itemInfo && itemInfo.get && itemInfo.get(l.product_id)) || {};
        seen.add(classify({ brand: l.brand || known.brand, category: l.category || known.category, name: l.name, sku: l.sku }, overrides).group);
    }
    return GROUPS.filter(g => seen.has(g));
}

/** Which halves already have an invoice on file. */
function uploadedGroups(order) {
    const o = order || {};
    const out = new Set();
    if (o.invoice_filename && isGroup(o.invoice_group)) out.add(o.invoice_group);
    if (o.split_invoice_filename && isGroup(o.split_invoice_group)) out.add(o.split_invoice_group);
    return GROUPS.filter(g => out.has(g));
}

/**
 * The state the console and the store show for one order.
 *   on        the customer's setting
 *   groups    halves the order holds
 *   uploaded  halves with an invoice on file
 *   missing   halves still owed an invoice, once the first invoice is in
 *
 * An invoice uploaded with no half named (before the setting was on, or for an
 * order whose lines could not be sorted) covers the whole order, as it always
 * did: nothing is reported missing for it.
 */
function splitState(order, enabled, groups) {
    const o = order || {};
    const uploaded = uploadedGroups(o);
    const wholeOrder = !!o.invoice_filename && !isGroup(o.invoice_group);
    const missing = (!enabled || !o.invoice_filename || wholeOrder) ? [] : (groups || []).filter(g => !uploaded.includes(g));
    return { on: !!enabled, groups: groups || [], uploaded, missing };
}

/**
 * Where an upload for `group` goes.
 *   'main'  the first invoice slot (also when it replaces that half's invoice)
 *   'split' the second slot, for the other half
 * Uploading the same half twice replaces it; it never takes the other half's place.
 */
function slotFor(order, group) {
    const o = order || {};
    if (!o.invoice_path) return 'main';
    if (o.invoice_group === group) return 'main';
    if (o.split_invoice_path && o.split_invoice_group === group) return 'split';
    if (isGroup(o.invoice_group)) return 'split';
    // A first invoice with no half named: the new one goes beside it unless the
    // second slot already holds the other half, in which case it is replaced.
    return o.split_invoice_path ? 'main' : 'split';
}

/**
 * Add `invoice_split` to every order whose customer has the setting on.
 * orders must carry company_id, items, and the invoice columns; companies is a
 * Map(company_id -> { email_config }). Returns the same array.
 */
async function annotateOrders(supabase, orders, companies) {
    const list = Array.isArray(orders) ? orders : [];
    const onFor = id => splitEnabled(companies && companies.get ? companies.get(id) : null);
    const targets = list.filter(o => o && onFor(o.company_id));
    if (!targets.length) return list;

    const overrides = await loadOverrides(supabase);
    const ids = new Set();
    for (const o of targets) for (const l of Array.isArray(o.items) ? o.items : []) {
        if (l && l.product_id && !l.brand) ids.add(l.product_id);
    }
    const itemInfo = new Map();
    const idList = [...ids];
    for (let i = 0; i < idList.length; i += 200) {
        const { data } = await supabase.from('products').select('id, brand, category').in('id', idList.slice(i, i + 200));
        for (const p of data || []) itemInfo.set(p.id, { brand: p.brand, category: p.category });
    }
    for (const o of targets) o.invoice_split = splitState(o, true, orderGroups(o, itemInfo, overrides));
    return list;
}

module.exports = { GROUPS, LABEL, GROUP_LABEL, isGroup, splitEnabled, orderGroups, uploadedGroups, splitState, slotFor, annotateOrders };
