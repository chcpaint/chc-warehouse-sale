/**
 * utils/spend-targets.js -- spend targets by shop: PPG, Sundries and Total.
 *
 * A customer can set, per shop (or for the whole company), a dollar target for
 * PPG paint lines, for sundries and/or for the total, per month, quarter or
 * year. This works out how far along each shop is.
 *
 * WHERE THE DOLLARS COME FROM (most accurate first)
 *   invoiced  the amounts CHC staff saved from the actual invoice
 *             (invoice_amounts, migration 075): after discounts, before tax.
 *   on order  for anything not invoiced yet (or invoiced but its amounts not
 *             saved yet): the order's own line prices, sorted PPG / sundries
 *             by the same rule as the PPG vs sundries report.
 * Each shop shows both, so it is always clear how much of a number is final.
 *
 * Orders count in the period they were placed (Toronto time), the same as the
 * other reports. Cancelled orders are not counted.
 *
 * Pure functions, plus loaders that read a company's data.
 */

const { classify, lineDollars, loadOverrides } = require('./report-groups');
const { torontoParts } = require('./brand-sales-report');

const PERIOD_TYPES = ['month', 'quarter', 'year'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CANCELLED = new Set(['cancelled', 'canceled']);
const cents = n => Math.round((Number(n) || 0) * 100) / 100;
const pad2 = n => String(n).padStart(2, '0');
const isUuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));

/** The customer's choice: { enabled, periods: [...] }. Off unless switched on. */
function targetSettings(companySettings) {
    const t = (companySettings && companySettings.spend_targets) || {};
    const periods = Array.isArray(t.periods) ? PERIOD_TYPES.filter(p => t.periods.includes(p)) : [];
    return { enabled: t.enabled === true && periods.length > 0, periods };
}

/** Clean a settings change from a request. */
function cleanSettings(body) {
    const periods = Array.isArray(body && body.periods) ? PERIOD_TYPES.filter(p => body.periods.includes(p)) : [];
    return { enabled: !!(body && body.enabled === true) && periods.length > 0, periods };
}

/** The first day of the period holding a Toronto date 'YYYY-MM-DD'. */
function periodStartFor(type, date) {
    const [y, m] = String(date).split('-').map(Number);
    if (type === 'year') return `${y}-01-01`;
    if (type === 'quarter') return `${y}-${pad2(Math.floor((m - 1) / 3) * 3 + 1)}-01`;
    return `${y}-${pad2(m)}-01`;
}

/** Is `start` a valid first day for this kind of period? */
function isPeriodStart(type, start) {
    if (!PERIOD_TYPES.includes(type) || !/^\d{4}-\d{2}-01$/.test(String(start || ''))) return false;
    const m = Number(start.slice(5, 7));
    if (m < 1 || m > 12) return false;
    if (type === 'year') return m === 1;
    if (type === 'quarter') return [1, 4, 7, 10].includes(m);
    return true;
}

/** The day after the period ends (exclusive), 'YYYY-MM-DD'. */
function periodEnd(type, start) {
    let y = Number(start.slice(0, 4)), m = Number(start.slice(5, 7));
    m += type === 'year' ? 12 : type === 'quarter' ? 3 : 1;
    while (m > 12) { m -= 12; y += 1; }
    return `${y}-${pad2(m)}-01`;
}

function periodLabel(type, start) {
    const y = start.slice(0, 4), m = Number(start.slice(5, 7));
    if (type === 'year') return y;
    if (type === 'quarter') return `Q${Math.floor((m - 1) / 3) + 1} ${y}`;
    return `${MONTHS[m - 1]} ${y}`;
}

/** The current period and the ones before it, newest first, for a picker. */
function recentPeriods(type, now = new Date(), count) {
    const n = count || (type === 'month' ? 13 : type === 'quarter' ? 8 : 4);
    const today = torontoParts(now).date;
    let start = periodStartFor(type, today);
    const out = [];
    for (let i = 0; i < n; i++) {
        out.push({ start, label: periodLabel(type, start), current: i === 0 });
        let y = Number(start.slice(0, 4)), m = Number(start.slice(5, 7));
        m -= type === 'year' ? 12 : type === 'quarter' ? 3 : 1;
        while (m < 1) { m += 12; y -= 1; }
        start = `${y}-${pad2(m)}-01`;
    }
    return out;
}

/** How far into the period today is (0..1), for "on pace" — 1 for a period already over. */
function periodElapsed(type, start, now = new Date()) {
    const end = periodEnd(type, start);
    const today = torontoParts(now).date;
    if (today >= end) return 1;
    if (today < start) return 0;
    const t = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
    return Math.min(1, Math.max(0, (t(today) - t(start) + 86400000) / (t(end) - t(start))));
}

/** A target value from a request: a non-negative amount, or null for "not tracked". */
function targetValue(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0 || n > 100000000) return undefined;   // undefined = invalid
    return cents(n);
}

const zero = () => ({ invoiced: 0, on_order: 0 });
const emptyBucket = () => ({ ppg: zero(), sundries: zero(), orders: 0 });

function addEstimate(bucket, items, itemInfo, overrides, groups) {
    for (const l of Array.isArray(items) ? items : []) {
        if (!l) continue;
        const qty = Number(l.quantity != null ? l.quantity : l.qty);
        if (!(qty > 0)) continue;
        const known = (itemInfo && itemInfo.get(l.product_id)) || {};
        const g = classify({ brand: l.brand || known.brand, category: l.category || known.category, name: l.name, sku: l.sku }, overrides).group;
        if (groups && !groups.has(g)) continue;
        const d = lineDollars(l, qty);
        if (d != null) bucket[g].on_order += d;
    }
}

/**
 * Dollars for one order, into `bucket`.
 *   amounts  Map(slot -> invoice_amounts row) for this order
 */
function addOrder(bucket, o, amounts, itemInfo, overrides) {
    bucket.orders += 1;
    const covered = new Set();
    const main = amounts.get('main');
    if (main) {
        bucket.ppg.invoiced += Number(main.ppg_amount) || 0;
        bucket.sundries.invoiced += Number(main.sundries_amount) || 0;
        if (o.invoice_group === 'ppg' || o.invoice_group === 'sundries') covered.add(o.invoice_group);
        else { covered.add('ppg'); covered.add('sundries'); }
    }
    const split = amounts.get('split');
    if (split) {
        bucket.ppg.invoiced += Number(split.ppg_amount) || 0;
        bucket.sundries.invoiced += Number(split.sundries_amount) || 0;
        if (o.split_invoice_group === 'ppg' || o.split_invoice_group === 'sundries') covered.add(o.split_invoice_group);
    }
    // What the invoices saved so far do not cover is counted at order prices.
    const open = new Set(['ppg', 'sundries'].filter(g => !covered.has(g)));
    if (open.size) addEstimate(bucket, o.items, itemInfo, overrides, open);

    const fu = amounts.get('followup');
    if (fu) {
        bucket.ppg.invoiced += Number(fu.ppg_amount) || 0;
        bucket.sundries.invoiced += Number(fu.sundries_amount) || 0;
    } else if (main && o.followup_invoice_due && !o.followup_invoice_waived_at) {
        // The first invoice covered what shipped; the backorder is still to be
        // invoiced. Count it at order prices until its invoice amounts are in.
        const byKey = new Map((o.items || []).map(l => [l.product_id || l.sku || l.name, l]));
        const short = (o.followup_invoice_items || []).map(b => {
            const l = byKey.get(b.product_id || b.sku || b.name) || {};
            const unit = Number(l.unit_price != null ? l.unit_price : l.price);
            return { ...l, quantity: b.quantity, subtotal: Number.isFinite(unit) ? unit * Number(b.quantity) : null };
        });
        addEstimate(bucket, short, itemInfo, overrides, null);
    }
}

function finish(bucket, target) {
    const g = k => ({ invoiced: cents(bucket[k].invoiced), on_order: cents(bucket[k].on_order), total: cents(bucket[k].invoiced + bucket[k].on_order) });
    const ppg = g('ppg'), sundries = g('sundries');
    const total = { invoiced: cents(ppg.invoiced + sundries.invoiced), on_order: cents(ppg.on_order + sundries.on_order), total: cents(ppg.total + sundries.total) };
    const t = target || {};
    const pct = (a, tv) => (tv == null || !(Number(tv) > 0)) ? null : Math.round((a / Number(tv)) * 1000) / 10;
    return {
        orders: bucket.orders,
        ppg: { ...ppg, target: t.ppg_target == null ? null : Number(t.ppg_target), pct: pct(ppg.total, t.ppg_target) },
        sundries: { ...sundries, target: t.sundries_target == null ? null : Number(t.sundries_target), pct: pct(sundries.total, t.sundries_target) },
        total: { ...total, target: t.total_target == null ? null : Number(t.total_target), pct: pct(total.total, t.total_target) }
    };
}

/**
 * The whole picture for one period.
 *   orders     the company's orders placed in the period (any shops)
 *   amounts    invoice_amounts rows for those orders
 *   targets    spend_targets rows for the period
 *   locations  [{ id, name }] the shops to show (already limited for the viewer)
 *   wholeCompany  include the "All shops" row
 */
function buildProgress({ orders, amounts, targets, locations, itemInfo, overrides, wholeCompany = true }) {
    const byOrder = new Map();
    for (const a of amounts || []) {
        if (!byOrder.has(a.order_id)) byOrder.set(a.order_id, new Map());
        byOrder.get(a.order_id).set(a.slot, a);
    }
    const tFor = loc => (targets || []).find(t => (t.location_id || null) === (loc || null)) || null;
    const shopIds = new Set((locations || []).map(l => l.id));
    const buckets = new Map((locations || []).map(l => [l.id, emptyBucket()]));
    const all = emptyBucket();
    let unassigned = null;

    for (const o of orders || []) {
        if (!o || CANCELLED.has(String(o.status || '').toLowerCase())) continue;
        const am = byOrder.get(o.id) || new Map();
        if (o.location_id && shopIds.has(o.location_id)) addOrder(buckets.get(o.location_id), o, am, itemInfo, overrides);
        else if (wholeCompany) { unassigned = unassigned || emptyBucket(); addOrder(unassigned, o, am, itemInfo, overrides); }
        else continue;
        if (wholeCompany) addOrder(all, o, am, itemInfo, overrides);
    }

    const rows = (locations || []).map(l => ({ location_id: l.id, location: l.name, ...finish(buckets.get(l.id), tFor(l.id)) }));
    if (unassigned) rows.push({ location_id: null, location: 'No shop recorded', unassigned: true, ...finish(unassigned, null) });
    return { rows, all: wholeCompany ? { location_id: null, location: 'All shops', ...finish(all, tFor(null)) } : null };
}

const BASIS_TEXT = 'Dollars before tax. "Invoiced" is what CHC\'s invoices charged, after discounts, as saved by CHC from each invoice. ' +
    '"On order" is orders not invoiced yet (or whose invoice amounts are not saved yet), at the order\'s prices. ' +
    'PPG paint lines vs sundries follows the PPG vs sundries report. Orders count in the period they were placed; cancelled orders are not counted.';

/**
 * Load and build one period for a company.
 *   locationId  limit to one shop (a person tied to a shop); null = every shop
 */
async function progressFor(supabase, { companyId, locationId = null, periodType, periodStart }) {
    const end = periodEnd(periodType, periodStart);
    // A day either side of the Toronto range, then filtered exactly by Toronto date.
    const fromTs = new Date(Date.parse(periodStart + 'T00:00:00Z') - 86400000).toISOString();
    const toTs = new Date(Date.parse(end + 'T00:00:00Z') + 86400000).toISOString();

    let locQ = supabase.from('company_locations').select('id, name, is_active').eq('company_id', companyId);
    if (locationId) locQ = locQ.eq('id', locationId);
    const { data: locs } = await locQ;
    const locations = (locs || []).filter(l => l.is_active !== false || locationId).map(l => ({ id: l.id, name: l.name }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));

    const cols = 'id, status, created_at, location_id, items, invoice_group, split_invoice_group, followup_invoice_due, followup_invoice_items, followup_invoice_waived_at';
    const orders = [];
    for (let start = 0; start < 50000; start += 1000) {
        let q = supabase.from('orders').select(cols).eq('company_id', companyId).gte('created_at', fromTs).lte('created_at', toTs)
            .order('created_at', { ascending: true }).range(start, start + 999);
        if (locationId) q = q.eq('location_id', locationId);
        const { data, error } = await q;
        if (error) throw error;
        for (const o of data || []) {
            const t = torontoParts(o.created_at);
            if (t && t.date >= periodStart && t.date < end) orders.push(o);
        }
        if (!data || data.length < 1000) break;
    }

    const ids = orders.map(o => o.id);
    const amounts = [];
    for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabase.from('invoice_amounts').select('order_id, slot, ppg_amount, sundries_amount').in('order_id', ids.slice(i, i + 200));
        if (error) throw error;
        amounts.push(...(data || []));
    }

    let tq = supabase.from('spend_targets').select('location_id, ppg_target, sundries_target, total_target, updated_by_name, updated_at')
        .eq('company_id', companyId).eq('period_type', periodType).eq('period_start', periodStart);
    const { data: targets, error: tErr } = await tq;
    if (tErr) throw tErr;

    const pids = new Set();
    for (const o of orders) for (const l of o.items || []) if (l && l.product_id && !l.brand) pids.add(l.product_id);
    const itemInfo = new Map();
    const pidList = [...pids];
    for (let i = 0; i < pidList.length; i += 200) {
        const { data } = await supabase.from('products').select('id, brand, category').in('id', pidList.slice(i, i + 200));
        for (const p of data || []) itemInfo.set(p.id, { brand: p.brand, category: p.category });
    }
    const overrides = await loadOverrides(supabase);

    const built = buildProgress({ orders, amounts, targets: targets || [], locations, itemInfo, overrides, wholeCompany: !locationId });
    return {
        period_type: periodType, period_start: periodStart, period_end: end, period_label: periodLabel(periodType, periodStart),
        elapsed: periodElapsed(periodType, periodStart),
        ...built, basis: BASIS_TEXT
    };
}

/**
 * Save targets for one period. `rows`: [{ location_id|null, ppg_target, sundries_target, total_target }].
 * A row with all three blank removes that shop's targets for the period.
 * Returns { saved, removed } or throws { status, message }.
 */
async function saveTargets(supabase, { companyId, periodType, periodStart, rows, allowedLocationIds = null, actor }) {
    if (!isPeriodStart(periodType, periodStart)) throw { status: 400, message: 'Choose a month, quarter or year to set targets for.' };
    if (!Array.isArray(rows) || !rows.length || rows.length > 200) throw { status: 400, message: 'Nothing to save.' };
    const { data: locs } = await supabase.from('company_locations').select('id').eq('company_id', companyId);
    const own = new Set((locs || []).map(l => l.id));
    let saved = 0, removed = 0;
    for (const r of rows) {
        const loc = r && r.location_id ? String(r.location_id) : null;
        if (loc && (!isUuid(loc) || !own.has(loc))) throw { status: 400, message: 'One of the shops is not on this account.' };
        if (allowedLocationIds && (!loc || !allowedLocationIds.includes(loc))) throw { status: 403, message: 'You can set targets for your own shop only.' };
        const vals = { ppg_target: targetValue(r.ppg_target), sundries_target: targetValue(r.sundries_target), total_target: targetValue(r.total_target) };
        if (Object.values(vals).some(v => v === undefined)) throw { status: 400, message: 'Targets are dollar amounts of 0 or more.' };

        let q = supabase.from('spend_targets').select('id').eq('company_id', companyId).eq('period_type', periodType).eq('period_start', periodStart);
        q = loc ? q.eq('location_id', loc) : q.is('location_id', null);
        const { data: existing } = await q;
        const id = existing && existing[0] && existing[0].id;
        const blank = vals.ppg_target == null && vals.sundries_target == null && vals.total_target == null;
        if (blank) {
            if (id) { await supabase.from('spend_targets').delete().eq('id', id); removed++; }
            continue;
        }
        const row = { ...vals, updated_by_type: actor.type, updated_by_id: actor.id || null, updated_by_name: actor.name || null, updated_at: new Date().toISOString() };
        const { error } = id
            ? await supabase.from('spend_targets').update(row).eq('id', id)
            : await supabase.from('spend_targets').insert({ company_id: companyId, location_id: loc, period_type: periodType, period_start: periodStart, ...row });
        if (error) throw error;
        saved++;
    }
    return { saved, removed };
}

const NEEDS_075 = 'Spend targets need migration 075_invoice_amounts_and_targets.sql. Run it in Supabase first.';
const missing075 = err => /invoice_amounts|spend_targets|relation .* does not exist|schema cache/i.test((err && err.message) || '');

module.exports = {
    PERIOD_TYPES, BASIS_TEXT, NEEDS_075, missing075,
    targetSettings, cleanSettings, periodStartFor, isPeriodStart, periodEnd, periodLabel, recentPeriods, periodElapsed,
    targetValue, buildProgress, progressFor, saveTargets
};
