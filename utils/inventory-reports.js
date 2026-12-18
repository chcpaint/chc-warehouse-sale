/**
 * utils/inventory-reports.js -- the prebuilt inventory reports on the Reports
 * screen. Pure functions: the route (routes/inventory-reports.js) loads the
 * rows, this file turns them into reports, the tests feed it fixtures.
 *
 * HOW USAGE IS MEASURED
 * ---------------------
 * Many shops never scan items out; they count. Concord Collision (Dec 2026)
 * had an opening load, two full counts and $141K of CHC orders that were
 * never received into stock. For a shop like that "usage" can only be
 * measured the way any periodic-inventory business measures it:
 *
 *     used = opening on hand + everything that came in - closing on hand
 *
 * where "came in" is stock received into inventory PLUS what was bought from
 * CHC on orders that were never received (a receive against an order is
 * linked to it, so nothing is counted twice), plus transfers in, less
 * transfers out. On-hand at any moment comes from the ledger
 * (stock_movements.on_hand_after).
 *
 * For a shop that does not scan its usage, on-hand between counts is stale:
 * stock bought after the last count would look "used". So for such a shop
 * the window ends at its last count, and every usage report says which
 * dates it really measured. The first day of the ledger is treated as the
 * opening balance (the shop loading what was already on its shelves), not
 * as a purchase.
 *
 * Money uses the item's current price on the customer's list (what the shop
 * pays CHC), except purchases, which use the price on the order.
 */

const DAY = 864e5;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const r1 = n => Math.round((Number(n) || 0) * 10) / 10;
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const t = v => (v instanceof Date ? v.getTime() : new Date(v).getTime());
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
const keyOf = (loc, prod) => `${loc}|${prod}`;

const INFLOW_TYPES = new Set(['receive', 'transfer_in']);
const OPENING_TYPES = new Set(['seed']);

// ---------------------------------------------------------------------------
// The catalogue shown in the picker. `money` marks columns that are dropped
// for companies that hide pricing from the shop side.
// ---------------------------------------------------------------------------
const REPORTS = [
    { key: 'valuation', group: 'Stock on hand', title: 'Inventory valuation',
      blurb: 'What is on the shelf right now and what it is worth, by item, category, brand or shop.', groupable: true, period: false },
    { key: 'reorder', group: 'Stock on hand', title: 'Reorder and stock status',
      blurb: 'Items out of stock, below their minimum or over their maximum, with what to order. Items with no min/max are listed so they can be set.', period: false },
    { key: 'dead_stock', group: 'Stock on hand', title: 'Dead and slow-moving stock',
      blurb: 'Stock on the shelf with no use, purchase or change for a set number of days, and the money tied up in it.', period: false, days: true },
    { key: 'value_trend', group: 'Stock on hand', title: 'Inventory value over time',
      blurb: 'The value on the shelf week by week and at each count.', period: true },
    { key: 'usage', group: 'Usage', title: 'Usage (consumption)',
      blurb: 'What was used: opening stock plus what came in, less what is left. Works whether the shop scans items out or only counts.', groupable: true, period: true },
    { key: 'purchases_vs_usage', group: 'Usage', title: 'Purchases vs usage',
      blurb: 'What was bought next to what was used, item by item, to spot over-buying and stock building up.', period: true },
    { key: 'turnover', group: 'Usage', title: 'Turnover and days of supply',
      blurb: 'How many times stock turns over in a year and how many days the shelf will last at the current rate of use.', groupable: true, period: true },
    { key: 'abc', group: 'Usage', title: 'ABC analysis',
      blurb: 'Items ranked by the money spent on them: A items make up 80% of the dollars and deserve the closest watch.', period: true },
    { key: 'minmax', group: 'Usage', title: 'Suggested min / max',
      blurb: 'Reorder points and maximums worked out from actual usage, next to what is set today.', period: true, leadtime: true },
    { key: 'count_variance', group: 'Counts and accuracy', title: 'Count variance and accuracy',
      blurb: 'Every count: items counted, how many were off, units and dollars gained or lost, and record accuracy.', period: true },
    { key: 'unreceived', group: 'Counts and accuracy', title: 'Purchases not received into stock',
      blurb: 'Items bought from CHC for tracked stock that were never received into inventory. These show up as count gains.', period: true },
    { key: 'movements', group: 'Counts and accuracy', title: 'Stock movement history',
      blurb: 'Every receive, use, count, adjustment and transfer, with who did it and the on-hand after.', period: true }
];
const REPORT_KEYS = new Set(REPORTS.map(r => r.key));

const col = (key, label, opts = {}) => ({ key, label, ...opts });

// ---------------------------------------------------------------------------
// Ledger helpers
// ---------------------------------------------------------------------------

/** Movements grouped by location|product, sorted oldest first. */
function indexMovements(movements) {
    const by = new Map();
    for (const m of movements || []) {
        if (!m || !m.product_id || !m.location_id) continue;
        const k = keyOf(m.location_id, m.product_id);
        if (!by.has(k)) by.set(k, []);
        by.get(k).push({ ...m, _t: t(m.created_at), qty_change: num(m.qty_change), on_hand_after: m.on_hand_after == null ? null : num(m.on_hand_after) });
    }
    for (const list of by.values()) list.sort((a, b) => a._t - b._t);
    return by;
}

/** On hand just after time ms (0 before the item's first movement). */
function onHandAt(list, ms) {
    let oh = 0;
    for (const m of list || []) {
        if (m._t > ms) break;
        if (m.on_hand_after != null) oh = m.on_hand_after;
        else oh += m.qty_change;
    }
    return oh;
}

/**
 * Per shop: when its ledger starts (the opening load is the first day), when it
 * was last counted, and whether it records usage by scanning.
 */
function shopFacts(byKey) {
    const shops = new Map();
    for (const list of byKey.values()) {
        for (const m of list) {
            let s = shops.get(m.location_id);
            if (!s) { s = { first: Infinity, lastCount: -Infinity, consumes: 0 }; shops.set(m.location_id, s); }
            if (m._t < s.first) s.first = m._t;
            if (m.movement_type === 'count' && m._t > s.lastCount) s.lastCount = m._t;
            if (m.movement_type === 'consume') s.consumes++;
        }
    }
    for (const s of shops.values()) {
        // The opening load: everything on the ledger's first calendar day (UTC).
        const d = new Date(s.first); d.setUTCHours(0, 0, 0, 0);
        s.openingEnd = d.getTime() + DAY - 1;
    }
    return shops;
}

/** The window a usage figure for one shop really covers. */
function measuredWindow(shop, fromMs, toMs, countSessions, locationId) {
    if (!shop) return null;
    let s = Math.max(fromMs == null ? -Infinity : fromMs, shop.openingEnd);
    let e = toMs == null ? Date.now() : toMs;
    let basis = 'scans';
    if (!shop.consumes) {
        // No scanned usage: measure only up to the last committed count.
        const counts = (countSessions || [])
            .filter(c => c.location_id === locationId && c.status === 'committed' && c.committed_at)
            .map(c => t(c.committed_at)).filter(x => x <= e).sort((a, b) => a - b);
        const lastCount = counts.length ? counts[counts.length - 1] : (shop.lastCount > -Infinity ? shop.lastCount : null);
        if (lastCount == null) return { start: s, end: s, days: 0, basis: 'counts', empty: true };
        e = Math.min(e, lastCount);
        basis = 'counts';
    }
    if (e <= s) return { start: s, end: s, days: 0, basis, empty: true };
    return { start: s, end: e, days: (e - s) / DAY, basis, empty: false };
}

/** Order lines bought on orders never received against, keyed location|product. */
function unreceivedPurchases(orderLines, byKey, trackedKeys) {
    const receivedAgainst = new Set();
    for (const list of byKey.values()) {
        for (const m of list) {
            if (m.movement_type === 'receive' && m.source_doc_type === 'order_receive' && m.source_doc_id) {
                receivedAgainst.add(`${m.source_doc_id}|${m.product_id}`);
            }
        }
    }
    const out = [];
    for (const l of orderLines || []) {
        if (!l || !l.product_id || !l.location_id) continue;
        if (!trackedKeys.has(keyOf(l.location_id, l.product_id))) continue;
        if (receivedAgainst.has(`${l.order_id}|${l.product_id}`)) continue;
        out.push({ ...l, _t: t(l.created_at), quantity: num(l.quantity) });
    }
    return out;
}

/**
 * The core calculation: for every tracked item, over the window each shop can
 * really measure, opening, came in (received / bought not received / net
 * transfers), closing, used, scanned use and count adjustments.
 */
function computeFlows(ctx) {
    const { items, movements, orderLines, countSessions, from, to } = ctx;
    const byKey = indexMovements(movements);
    const shops = shopFacts(byKey);
    const tracked = new Map();
    for (const it of items || []) tracked.set(keyOf(it.location_id, it.product_id), it);
    const unrec = unreceivedPurchases(orderLines, byKey, new Set(tracked.keys()));
    const unrecBy = new Map();
    for (const l of unrec) {
        const k = keyOf(l.location_id, l.product_id);
        if (!unrecBy.has(k)) unrecBy.set(k, []);
        unrecBy.get(k).push(l);
    }
    const fromMs = from ? t(from) : null;
    const toMs = to ? t(to) : null;
    const windows = new Map();
    const rows = [];
    for (const [k, it] of tracked) {
        const shop = shops.get(it.location_id);
        if (!windows.has(it.location_id)) windows.set(it.location_id, measuredWindow(shop, fromMs, toMs, countSessions, it.location_id));
        const w = windows.get(it.location_id);
        const list = byKey.get(k) || [];
        const row = {
            location_id: it.location_id, location_name: it.location_name || '', product_id: it.product_id,
            sku: it.sku || '', name: it.product_name || it.name || '', brand: it.brand || '', category: it.category || '',
            price: num(it.price), price_on_request: !!it.price_on_request, on_hand_now: num(it.on_hand),
            opening: 0, received: 0, bought_not_received: 0, bought_value: 0, transfers_net: 0,
            closing: 0, used: 0, scanned_used: 0, count_adjust: 0, measured: !!(w && !w.empty)
        };
        if (w && !w.empty) {
            // An item first seen by a count (missed when the shelves were
            // loaded) starts at that count: it was there all along, it did
            // not "arrive". Its count is its opening balance.
            let start = w.start;
            const firstMove = list[0];
            if (firstMove && firstMove.movement_type === 'count' && firstMove._t > w.start && firstMove._t <= w.end) start = firstMove._t;
            row.opening = onHandAt(list, start);
            row.closing = onHandAt(list, w.end);
            row.baseline_from_count = start !== w.start;
            for (const m of list) {
                if (m._t <= start || m._t > w.end) continue;
                if (m.movement_type === 'receive' || OPENING_TYPES.has(m.movement_type)) row.received += m.qty_change;
                else if (m.movement_type === 'transfer_in' || m.movement_type === 'transfer_out') row.transfers_net += m.qty_change;
                else if (m.movement_type === 'consume') row.scanned_used += -m.qty_change;
                else if (m.movement_type === 'count' || m.movement_type === 'adjust') row.count_adjust += m.qty_change;
            }
            for (const l of unrecBy.get(k) || []) {
                if (l._t <= start || l._t > w.end) continue;
                row.bought_not_received += l.quantity;
                row.bought_value += num(l.subtotal != null ? l.subtotal : l.quantity * num(l.unit_price));
            }
            row.used = row.opening + row.received + row.bought_not_received + row.transfers_net - row.closing;
        }
        row.used_value = row.used * row.price;
        row.opening_value = row.opening * row.price;
        row.closing_value = row.closing * row.price;
        rows.push(row);
    }
    return { rows, windows, byKey, shops, unrec };
}

function windowNote(windows, locNames) {
    const parts = [];
    for (const [loc, w] of windows) {
        const name = locNames[loc] || 'Shop';
        if (!w || w.empty) { parts.push(`${name}: not enough counts in this period to measure usage yet.`); continue; }
        parts.push(`${name}: measured ${isoDay(w.start)} to ${isoDay(w.end)} (${r1(w.days)} days, ${w.basis === 'counts' ? 'between counts — this shop counts rather than scanning items out' : 'from scans'}).`);
    }
    return parts;
}

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------
const GROUPS = { item: 'Item', category: 'Category', brand: 'Brand', location: 'Shop' };

function groupRows(rows, group, sums) {
    if (!group || group === 'item') return null;
    const field = group === 'location' ? 'location_name' : group;
    const m = new Map();
    for (const r of rows) {
        const g = r[field] || '(none)';
        if (!m.has(g)) m.set(g, { group: g, items: 0, ...Object.fromEntries(sums.map(s => [s, 0])) });
        const a = m.get(g); a.items++;
        for (const s of sums) a[s] += num(r[s]);
    }
    return [...m.values()];
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

function valuation(ctx) {
    const items = (ctx.items || []).filter(i => num(i.on_hand) !== 0);
    const rows = items.map(i => ({
        location_name: i.location_name || '', sku: i.sku || '', name: i.product_name || '', brand: i.brand || '', category: i.category || '',
        on_hand: num(i.on_hand), unit_cost: num(i.price), value: r2(num(i.on_hand) * num(i.price)), price_on_request: !!i.price_on_request
    }));
    const total = rows.reduce((s, r) => s + r.value, 0);
    const units = rows.reduce((s, r) => s + r.on_hand, 0);
    const grouped = groupRows(rows, ctx.group, ['on_hand', 'value']);
    const tiles = [
        { label: 'Value on hand', value: r2(total), money: true },
        { label: 'Units on hand', value: r1(units) },
        { label: 'Items in stock', value: rows.length },
        { label: 'Priced on request', value: rows.filter(r => r.price_on_request).length, hint: 'not valued' }
    ];
    if (grouped) {
        const out = grouped.map(g => ({ ...g, value: r2(g.value), share: total ? r1(g.value / total * 100) : 0 }))
            .sort((a, b) => b.value - a.value);
        return { tiles, columns: [col('group', GROUPS[ctx.group]), col('items', 'Items', { num: true }), col('on_hand', 'Units', { num: true }),
            col('value', 'Value', { money: true }), col('share', '% of value', { num: true, pct: true })], rows: out,
            totals: { group: 'Total', items: rows.length, on_hand: r1(units), value: r2(total), share: 100 } };
    }
    const out = rows.map(r => ({ ...r, share: total ? r1(r.value / total * 100) : 0 })).sort((a, b) => b.value - a.value);
    return { tiles, columns: [col('sku', 'SKU'), col('name', 'Item'), col('category', 'Category'), col('brand', 'Brand'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []),
        col('on_hand', 'On hand', { num: true }), col('unit_cost', 'Unit cost', { money: true }), col('value', 'Value', { money: true }), col('share', '% of value', { num: true, pct: true })],
        rows: out, totals: { name: 'Total', on_hand: r1(units), value: r2(total), share: 100 } };
}

function reorder(ctx) {
    const rows = (ctx.items || []).map(i => {
        const oh = num(i.on_hand); const min = i.min_point == null ? null : num(i.min_point); const max = i.max_point == null ? null : num(i.max_point);
        let status;
        if (oh <= 0) status = 'Out of stock';
        else if (min != null && min > 0 && oh <= min) status = 'Below minimum';
        else if (max != null && max > 0 && oh > max) status = 'Over maximum';
        else if (!(min > 0) && !(max > 0)) status = 'No min/max set';
        else status = 'OK';
        let suggest = num(i.suggested_order_qty);
        if (!suggest && (status === 'Below minimum' || status === 'Out of stock') && max > 0) suggest = Math.max(0, max - oh);
        return { location_name: i.location_name || '', sku: i.sku || '', name: i.product_name || '', category: i.category || '', on_hand: oh,
            min_point: min, max_point: max, status, suggested: suggest, order_value: r2(suggest * num(i.price)), last_counted: i.last_counted_at ? isoDay(t(i.last_counted_at)) : '' };
    });
    const rank = { 'Out of stock': 0, 'Below minimum': 1, 'Over maximum': 2, 'No min/max set': 3, OK: 4 };
    rows.sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
    const n = s => rows.filter(r => r.status === s).length;
    const notes = [];
    if (rows.length && n('No min/max set') === rows.length) notes.push('No item has a minimum or maximum set yet, so nothing can be flagged as low. The "Suggested min / max" report works them out from actual usage.');
    return { tiles: [
        { label: 'Out of stock', value: n('Out of stock'), tone: 'bad' }, { label: 'Below minimum', value: n('Below minimum'), tone: 'warn' },
        { label: 'Over maximum', value: n('Over maximum'), tone: 'warn' }, { label: 'No min/max set', value: n('No min/max set') },
        { label: 'Suggested order', value: r2(rows.reduce((s, r) => s + r.order_value, 0)), money: true }],
        columns: [col('status', 'Status', { pill: true }), col('sku', 'SKU'), col('name', 'Item'), col('category', 'Category'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []),
            col('on_hand', 'On hand', { num: true }), col('min_point', 'Min', { num: true }), col('max_point', 'Max', { num: true }),
            col('suggested', 'Order qty', { num: true }), col('order_value', 'Order value', { money: true }), col('last_counted', 'Last counted')],
        rows, notes };
}

/** Last date anything happened to an item: use, receipt, purchase or a count that changed it. */
function lastActivity(list, orderLinesFor) {
    let last = null;
    for (const m of list || []) {
        if (m.movement_type === 'count' && !m.qty_change) continue;
        if (m.movement_type === 'seed') continue;
        if (last == null || m._t > last) last = m._t;
    }
    for (const l of orderLinesFor || []) { const x = t(l.created_at); if (last == null || x > last) last = x; }
    return last;
}

function deadStock(ctx) {
    const days = Math.max(7, Math.min(3650, Math.round(num(ctx.days) || 90)));
    const byKey = indexMovements(ctx.movements);
    const linesBy = new Map();
    for (const l of ctx.orderLines || []) {
        const k = keyOf(l.location_id, l.product_id); if (!linesBy.has(k)) linesBy.set(k, []); linesBy.get(k).push(l);
    }
    const now = ctx.now ? t(ctx.now) : Date.now();
    const rows = [];
    let inStock = 0; let inStockValue = 0;
    for (const i of ctx.items || []) {
        const oh = num(i.on_hand); if (oh <= 0) continue;
        inStock++; inStockValue += oh * num(i.price);
        const k = keyOf(i.location_id, i.product_id);
        const last = lastActivity(byKey.get(k), linesBy.get(k));
        const idle = last == null ? null : Math.floor((now - last) / DAY);
        if (idle != null && idle < days) continue;
        rows.push({ location_name: i.location_name || '', sku: i.sku || '', name: i.product_name || '', category: i.category || '',
            on_hand: oh, value: r2(oh * num(i.price)), last_activity: last == null ? '' : isoDay(last), days_idle: idle == null ? null : idle });
    }
    rows.sort((a, b) => b.value - a.value);
    const tied = rows.reduce((s, r) => s + r.value, 0);
    const notes = [`Counts that found no change, and the opening load, do not count as activity. Usage, receiving, purchases and counts that changed the quantity do.`];
    const span = ctx.ledgerStart ? Math.floor((now - t(ctx.ledgerStart)) / DAY) : null;
    if (span != null && span < days) notes.unshift(`The inventory records only go back ${span} days, so nothing can have been idle for ${days} days yet. Try a shorter window.`);
    return { tiles: [
        { label: `Idle ${days}+ days`, value: rows.length }, { label: 'Money tied up', value: r2(tied), money: true },
        { label: 'Share of stock value', value: inStockValue ? r1(tied / inStockValue * 100) : 0, pct: true }, { label: 'Items in stock', value: inStock }],
        columns: [col('sku', 'SKU'), col('name', 'Item'), col('category', 'Category'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []),
            col('on_hand', 'On hand', { num: true }), col('value', 'Value', { money: true }), col('last_activity', 'Last activity'), col('days_idle', 'Days idle', { num: true })],
        rows, notes };
}

function valueTrend(ctx) {
    const byKey = indexMovements(ctx.movements);
    const price = new Map((ctx.items || []).map(i => [keyOf(i.location_id, i.product_id), num(i.price)]));
    let first = Infinity;
    for (const list of byKey.values()) if (list.length && list[0]._t < first) first = list[0]._t;
    if (first === Infinity) return { tiles: [], columns: [], rows: [], notes: ['No stock has been recorded yet.'] };
    const end = ctx.to ? Math.min(t(ctx.to), Date.now()) : Date.now();
    let start = ctx.from ? Math.max(t(ctx.from), first) : first;
    const points = new Set();
    // Week ends (Sundays, UTC) through the window, plus every committed count.
    const d = new Date(start); d.setUTCHours(23, 59, 59, 999);
    while (d.getUTCDay() !== 0) d.setUTCDate(d.getUTCDate() + 1);
    for (let x = d.getTime(); x < end; x += 7 * DAY) points.add(x);
    for (const c of ctx.countSessions || []) if (c.status === 'committed' && c.committed_at) { const x = t(c.committed_at); if (x >= start && x <= end) points.add(x); }
    points.add(end);
    const counts = new Set((ctx.countSessions || []).filter(c => c.status === 'committed' && c.committed_at).map(c => t(c.committed_at)));
    // The first stock-take (the day the shelves were scanned in) is a count too.
    for (const [loc, sf] of shopFacts(byKey)) {
        let last = -Infinity;
        for (const list of byKey.values()) for (const m of list) if (m.location_id === loc && m._t <= sf.openingEnd && m._t > last) last = m._t;
        if (last > -Infinity && last >= start && last <= end) { points.add(last); counts.add(last); }
    }
    const rows = [...points].sort((a, b) => a - b).map(x => {
        let value = 0; let units = 0;
        for (const [k, list] of byKey) { const oh = onHandAt(list, x); units += oh; value += oh * (price.get(k) || 0); }
        return { date: isoDay(x), point: counts.has(x) ? 'Count' : (x === end ? 'Today / period end' : 'Week end'), units: r1(units), value: r2(value) };
    });
    const v0 = rows.length ? rows[0].value : 0; const v1 = rows.length ? rows[rows.length - 1].value : 0;
    const notes = [];
    const scans = [...byKey.values()].some(list => list.some(m => m.movement_type === 'consume'));
    const lastCount = Math.max(-Infinity, ...[...counts]);
    if (!scans && lastCount > -Infinity && end - lastCount > 2 * DAY) {
        notes.push(`This shop counts rather than scanning items out, so the value after the last count (${isoDay(lastCount)}) stays flat until the next count or until orders are received into stock.`);
    }
    return { notes, tiles: [{ label: 'Start of period', value: v0, money: true }, { label: 'End of period', value: v1, money: true },
        { label: 'Change', value: r2(v1 - v0), money: true, signed: true }],
        columns: [col('date', 'Date'), col('point', 'Point'), col('units', 'Units', { num: true }), col('value', 'Value', { money: true })],
        rows, chart: { x: 'date', y: 'value' } };
}

function usageReport(ctx) {
    const f = computeFlows(ctx);
    const locNames = Object.fromEntries((ctx.items || []).map(i => [i.location_id, i.location_name]));
    const rows = f.rows.filter(r => r.measured && (r.used || r.opening || r.closing || r.received || r.bought_not_received)).map(r => ({
        location_name: r.location_name, sku: r.sku, name: r.name, category: r.category, brand: r.brand,
        opening: r1(r.opening), came_in: r1(r.received + r.bought_not_received + r.transfers_net), closing: r1(r.closing),
        used: r1(r.used), used_value: r2(r.used_value), scanned_used: r1(r.scanned_used),
        flag: r.used < -0.0001 ? 'More on hand than bought' : ''
    }));
    const totalUsed = rows.reduce((s, r) => s + (r.used > 0 ? r.used_value : 0), 0);
    const gains = rows.filter(r => r.flag);
    const grouped = groupRows(rows, ctx.group, ['opening', 'came_in', 'closing', 'used', 'used_value']);
    const notes = windowNote(f.windows, locNames);
    if (gains.length) notes.push(`${gains.length} item(s) have more on the shelf than was bought, which means stock came in some other way (another supplier, a transfer not recorded) or a count was off. They are marked, and left out of the usage total.`);
    const tiles = [{ label: 'Value used', value: r2(totalUsed), money: true }, { label: 'Items used', value: rows.filter(r => r.used > 0).length },
        { label: 'Unexplained gains', value: gains.length, tone: gains.length ? 'warn' : '' }];
    if (grouped) {
        const out = grouped.map(g => ({ ...g, opening: r1(g.opening), came_in: r1(g.came_in), closing: r1(g.closing), used: r1(g.used), used_value: r2(g.used_value),
            share: totalUsed ? r1(Math.max(0, g.used_value) / totalUsed * 100) : 0 })).sort((a, b) => b.used_value - a.used_value);
        return { tiles, notes, columns: [col('group', GROUPS[ctx.group]), col('items', 'Items', { num: true }), col('opening', 'Opening', { num: true }), col('came_in', 'Came in', { num: true }),
            col('closing', 'Closing', { num: true }), col('used', 'Used', { num: true }), col('used_value', 'Value used', { money: true }), col('share', '% of use', { num: true, pct: true })], rows: out };
    }
    rows.sort((a, b) => b.used_value - a.used_value);
    return { tiles, notes, columns: [col('sku', 'SKU'), col('name', 'Item'), col('category', 'Category'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []),
        col('opening', 'Opening', { num: true }), col('came_in', 'Came in', { num: true }), col('closing', 'Closing', { num: true }),
        col('used', 'Used', { num: true }), col('used_value', 'Value used', { money: true }), col('flag', 'Check')], rows,
        totals: { name: 'Total', used_value: r2(totalUsed) } };
}

function purchasesVsUsage(ctx) {
    const f = computeFlows(ctx);
    const locNames = Object.fromEntries((ctx.items || []).map(i => [i.location_id, i.location_name]));
    const rows = f.rows.filter(r => r.measured && (r.received || r.bought_not_received || r.used)).map(r => {
        const bought = r.received + r.bought_not_received;
        const net = bought - Math.max(0, r.used);
        return { location_name: r.location_name, sku: r.sku, name: r.name, category: r.category, bought: r1(bought),
            bought_value: r2(r.bought_value + r.received * r.price), used: r1(Math.max(0, r.used)), used_value: r2(Math.max(0, r.used_value)),
            net: r1(net), net_value: r2(net * r.price),
            verdict: bought === 0 && r.used > 0 ? 'Used from stock' : net > 0.0001 ? 'Stock building up' : net < -0.0001 ? 'Drawing down stock' : 'Balanced' };
    }).sort((a, b) => b.net_value - a.net_value);
    const b = rows.reduce((s, r) => s + r.bought_value, 0); const u = rows.reduce((s, r) => s + r.used_value, 0);
    return { tiles: [{ label: 'Bought', value: r2(b), money: true }, { label: 'Used', value: r2(u), money: true },
        { label: 'Difference', value: r2(b - u), money: true, signed: true, hint: 'positive means stock is building up' }],
        notes: windowNote(f.windows, locNames),
        columns: [col('verdict', 'Trend', { pill: true }), col('sku', 'SKU'), col('name', 'Item'), col('category', 'Category'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []),
            col('bought', 'Bought', { num: true }), col('bought_value', 'Bought $', { money: true }), col('used', 'Used', { num: true }), col('used_value', 'Used $', { money: true }),
            col('net', 'Net change', { num: true }), col('net_value', 'Net $', { money: true })], rows };
}

function turnover(ctx) {
    const f = computeFlows(ctx);
    const locNames = Object.fromEntries((ctx.items || []).map(i => [i.location_id, i.location_name]));
    const days = Math.max(0, ...[...f.windows.values()].filter(w => w && !w.empty).map(w => w.days));
    const base = f.rows.filter(r => r.measured);
    const calc = (usedValue, openV, closeV, onHandValue, d) => {
        const avg = (openV + closeV) / 2;
        const turns = avg > 0 ? usedValue / avg : 0;
        const perDay = d > 0 ? usedValue / d : 0;
        return { avg_value: r2(avg), turns_year: d > 0 ? r1(turns * 365 / d) : 0, days_supply: perDay > 0 ? Math.round(onHandValue / perDay) : null };
    };
    const field = ctx.group === 'location' ? 'location_name' : (ctx.group && ctx.group !== 'item' ? ctx.group : null);
    let rows;
    if (field) {
        const m = new Map();
        for (const r of base) {
            const g = r[field] || '(none)';
            if (!m.has(g)) m.set(g, { group: g, items: 0, used_value: 0, o: 0, c: 0, now: 0 });
            const a = m.get(g); a.items++; a.used_value += Math.max(0, r.used_value); a.o += r.opening_value; a.c += r.closing_value; a.now += r.on_hand_now * r.price;
        }
        rows = [...m.values()].map(a => ({ group: a.group, items: a.items, used_value: r2(a.used_value), value_now: r2(a.now), ...calc(a.used_value, a.o, a.c, a.now, days) }));
    } else {
        rows = base.filter(r => r.on_hand_now || r.used).map(r => ({ location_name: r.location_name, sku: r.sku, name: r.name, category: r.category,
            used_value: r2(Math.max(0, r.used_value)), value_now: r2(r.on_hand_now * r.price), ...calc(Math.max(0, r.used_value), r.opening_value, r.closing_value, r.on_hand_now * r.price, days) }));
    }
    rows.sort((a, b) => (b.days_supply == null ? 1e9 : b.days_supply) - (a.days_supply == null ? 1e9 : a.days_supply));
    const tu = base.reduce((s, r) => s + Math.max(0, r.used_value), 0);
    const to = base.reduce((s, r) => s + r.opening_value, 0); const tc = base.reduce((s, r) => s + r.closing_value, 0);
    const tn = base.reduce((s, r) => s + r.on_hand_now * r.price, 0);
    const all = calc(tu, to, tc, tn, days);
    const notes = windowNote(f.windows, locNames);
    notes.push('Turns per year = value used ÷ average value on hand, scaled to a year. Days of supply = value on hand now ÷ average value used per day. Items with no use show no days of supply (blank) and sort first: that is stock not moving.');
    return { tiles: [{ label: 'Turns per year', value: all.turns_year }, { label: 'Days of supply', value: all.days_supply == null ? '—' : all.days_supply },
        { label: 'Average value on hand', value: all.avg_value, money: true }, { label: 'Value used', value: r2(tu), money: true }],
        notes, columns: [...(field ? [col('group', GROUPS[ctx.group]), col('items', 'Items', { num: true })] : [col('sku', 'SKU'), col('name', 'Item'), col('category', 'Category'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : [])]),
            col('value_now', 'Value now', { money: true }), col('used_value', 'Value used', { money: true }), col('avg_value', 'Avg value', { money: true }),
            col('turns_year', 'Turns / year', { num: true }), col('days_supply', 'Days of supply', { num: true })], rows };
}

function abc(ctx) {
    const f = computeFlows(ctx);
    const locNames = Object.fromEntries((ctx.items || []).map(i => [i.location_id, i.location_name]));
    const agg = new Map();
    for (const r of f.rows) {
        if (!r.measured) continue;
        const k = r.product_id;
        if (!agg.has(k)) agg.set(k, { sku: r.sku, name: r.name, category: r.category, used: 0, used_value: 0, on_hand: 0, value_now: 0 });
        const a = agg.get(k); a.used += Math.max(0, r.used); a.used_value += Math.max(0, r.used_value); a.on_hand += r.on_hand_now; a.value_now += r.on_hand_now * r.price;
    }
    let basis = 'usage';
    let list = [...agg.values()].filter(a => a.used_value > 0);
    if (!list.length) {
        // Nothing measurable used yet: rank by what was bought instead.
        basis = 'purchases';
        const pm = new Map();
        for (const l of ctx.orderLines || []) {
            if (ctx.from && t(l.created_at) < t(ctx.from)) continue;
            if (ctx.to && t(l.created_at) > t(ctx.to)) continue;
            const k = l.product_id || l.sku; if (!k) continue;
            if (!pm.has(k)) pm.set(k, { sku: l.sku || '', name: l.name || '', category: l.category || '', used: 0, used_value: 0, on_hand: 0, value_now: 0 });
            const a = pm.get(k); a.used += num(l.quantity); a.used_value += num(l.subtotal != null ? l.subtotal : num(l.quantity) * num(l.unit_price));
        }
        list = [...pm.values()].filter(a => a.used_value > 0);
    }
    list.sort((a, b) => b.used_value - a.used_value);
    const total = list.reduce((s, a) => s + a.used_value, 0);
    let cum = 0;
    const rows = list.map((a, i) => {
        cum += a.used_value;
        const pct = total ? cum / total * 100 : 0;
        const prev = total ? (cum - a.used_value) / total * 100 : 0;
        const cls = prev < 80 ? 'A' : prev < 95 ? 'B' : 'C';
        return { rank: i + 1, class: cls, sku: a.sku, name: a.name, category: a.category, qty: r1(a.used), value: r2(a.used_value),
            share: total ? r1(a.used_value / total * 100) : 0, cumulative: r1(pct), value_now: r2(a.value_now) };
    });
    const by = c => rows.filter(r => r.class === c);
    const tile = c => ({ label: `${c} items`, value: by(c).length, hint: `${total ? r1(by(c).reduce((s, r) => s + r.value, 0) / total * 100) : 0}% of dollars` });
    const notes = basis === 'usage' ? windowNote(f.windows, locNames)
        : ['There is no measured usage in this period yet, so items are ranked by what was bought from CHC instead.'];
    notes.push('A = the items making up the first 80% of the dollars, B = the next 15%, C = the last 5%. Count A items most often and never let them run out.');
    return { tiles: [tile('A'), tile('B'), tile('C'), { label: basis === 'usage' ? 'Value used' : 'Value bought', value: r2(total), money: true }],
        notes, columns: [col('rank', '#', { num: true }), col('class', 'Class', { pill: true }), col('sku', 'SKU'), col('name', 'Item'), col('category', 'Category'),
            col('qty', basis === 'usage' ? 'Used' : 'Bought', { num: true }), col('value', basis === 'usage' ? 'Value used' : 'Value bought', { money: true }),
            col('share', '% of $', { num: true, pct: true }), col('cumulative', 'Cumulative %', { num: true, pct: true })], rows };
}

function minmax(ctx) {
    const lead = Math.max(0, Math.min(90, num(ctx.lead_days) || 3));
    const safety = Math.max(0, Math.min(90, ctx.safety_days == null ? 3 : num(ctx.safety_days)));
    const review = Math.max(1, Math.min(90, num(ctx.review_days) || 7));
    const f = computeFlows(ctx);
    const locNames = Object.fromEntries((ctx.items || []).map(i => [i.location_id, i.location_name]));
    const items = new Map((ctx.items || []).map(i => [keyOf(i.location_id, i.product_id), i]));
    const rows = [];
    for (const r of f.rows) {
        const w = f.windows.get(r.location_id);
        if (!r.measured || !w || w.days < 1 || r.used <= 0) continue;
        const perDay = r.used / w.days;
        const min = Math.ceil(perDay * (lead + safety));
        const max = Math.max(min + 1, Math.ceil(min + perDay * review));
        const it = items.get(keyOf(r.location_id, r.product_id)) || {};
        rows.push({ location_name: r.location_name, sku: r.sku, name: r.name, category: r.category, per_week: r1(perDay * 7),
            on_hand: r.on_hand_now, current_min: it.min_point > 0 ? num(it.min_point) : null, current_max: it.max_point > 0 ? num(it.max_point) : null,
            suggested_min: min, suggested_max: max, change: !(num(it.min_point) === min && num(it.max_point) === max) ? 'Update' : 'Same' });
    }
    rows.sort((a, b) => b.per_week - a.per_week);
    const notes = windowNote(f.windows, locNames);
    notes.push(`Min (reorder point) = daily use × (${lead} days to get stock + ${safety} safety days). Max = min + ${review} days of use (how often you order). Change these assumptions above. Items with no measured use are not listed.`);
    return { tiles: [{ label: 'Items with a suggestion', value: rows.length }, { label: 'Differ from today', value: rows.filter(r => r.change === 'Update').length }],
        notes, columns: [col('sku', 'SKU'), col('name', 'Item'), col('category', 'Category'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []),
            col('per_week', 'Used / week', { num: true }), col('on_hand', 'On hand', { num: true }), col('current_min', 'Min now', { num: true }), col('current_max', 'Max now', { num: true }),
            col('suggested_min', 'Suggested min', { num: true }), col('suggested_max', 'Suggested max', { num: true }), col('change', 'Change', { pill: true })], rows };
}

function countVariance(ctx) {
    const price = new Map((ctx.items || []).map(i => [keyOf(i.location_id, i.product_id), num(i.price)]));
    const inRange = x => (!ctx.from || x >= t(ctx.from)) && (!ctx.to || x <= t(ctx.to));
    const sessions = (ctx.countSessions || []).filter(s => s.status === 'committed' || s.status === 'open')
        .filter(s => inRange(t(s.committed_at || s.created_at)));
    const linesBy = new Map();
    for (const l of ctx.countLines || []) { if (!linesBy.has(l.session_id)) linesBy.set(l.session_id, []); linesBy.get(l.session_id).push(l); }
    let tl = 0, tv = 0, tg = 0, tlost = 0;
    const rows = sessions.map(s => {
        const lines = linesBy.get(s.id) || [];
        let gainU = 0, lossU = 0, gain = 0, loss = 0, off = 0;
        for (const l of lines) {
            const v = l.variance != null ? num(l.variance) : num(l.counted_qty) - num(l.expected_qty);
            if (!v) continue; off++;
            const p = price.get(keyOf(s.location_id, l.product_id)) || 0;
            if (v > 0) { gainU += v; gain += v * p; } else { lossU += -v; loss += -v * p; }
        }
        if (s.status === 'committed') { tl += lines.length; tv += off; tg += gain; tlost += loss; }
        // A full count that skipped tracked items leaves them at their old
        // on-hand: nothing is zeroed. Say how many, so a gap is not mistaken
        // for a match.
        const counted = new Set(lines.map(l => l.product_id));
        const skipped = s.scope_type === 'all'
            ? (ctx.items || []).filter(i => i.location_id === s.location_id && !counted.has(i.product_id)).length : null;
        return { _t: t(s.committed_at || s.created_at), date: isoDay(t(s.committed_at || s.created_at)), name: s.name || 'Count', location_name: s.location_name || '', status: s.status === 'open' ? 'Not finished' : 'Committed',
            lines: lines.length, not_counted: skipped, off, accuracy: lines.length ? r1((lines.length - off) / lines.length * 100) : null,
            units_gained: r1(gainU), units_lost: r1(lossU), value_gained: r2(gain), value_lost: r2(loss), net_value: r2(gain - loss) };
    });

    // Counts that are not count sessions. (1) The first stock-take: a shop's
    // first day of scanning everything in, which the ledger records as
    // receiving. (2) Count fixes made from Scan issues, a few items at a time.
    const byKey = indexMovements(ctx.movements);
    const shops = shopFacts(byKey);
    const locName = new Map((ctx.items || []).map(i => [i.location_id, i.location_name || '']));
    const opening = new Map(); const fixes = new Map();
    for (const list of byKey.values()) for (const m of list) {
        const shop = shops.get(m.location_id);
        if (shop && m._t <= shop.openingEnd && ['receive', 'seed', 'count'].includes(m.movement_type)) {
            const k = m.location_id;
            if (!opening.has(k)) opening.set(k, { _t: m._t, location_id: k, products: new Set(), units: 0, value: 0, who: m.actor_label || '' });
            const o = opening.get(k); o.products.add(m.product_id); o.units += m.qty_change; o.value += m.qty_change * (price.get(keyOf(k, m.product_id)) || 0);
            if (m._t > o._t) o._t = m._t;
        } else if (m.movement_type === 'count' && m.source_doc_type === 'scan_exception') {
            const k = m.location_id + '|' + isoDay(m._t);
            if (!fixes.has(k)) fixes.set(k, { _t: m._t, location_id: m.location_id, n: 0, gainU: 0, lossU: 0, gain: 0, loss: 0, who: new Set() });
            const f = fixes.get(k); f.n++; if (m._t > f._t) f._t = m._t;
            const p = price.get(keyOf(m.location_id, m.product_id)) || 0;
            if (m.qty_change > 0) { f.gainU += m.qty_change; f.gain += m.qty_change * p; } else { f.lossU += -m.qty_change; f.loss += -m.qty_change * p; }
            if (m.actor_label) f.who.add(m.actor_label);
        }
    }
    for (const o of opening.values()) {
        if (!inRange(o._t)) continue;
        rows.push({ _t: o._t, date: isoDay(o._t), name: 'First stock-take (scanned in)', location_name: locName.get(o.location_id) || '', status: 'Opening count',
            lines: o.products.size, not_counted: null, off: null, accuracy: null, units_gained: r1(o.units), units_lost: 0, value_gained: r2(o.value), value_lost: 0, net_value: r2(o.value) });
    }
    for (const f of fixes.values()) {
        if (!inRange(f._t)) continue;
        tg += f.gain; tlost += f.loss;
        rows.push({ _t: f._t, date: isoDay(f._t), name: 'Count fixes from Scan issues' + (f.who.size ? ' (' + [...f.who].join(', ') + ')' : ''), location_name: locName.get(f.location_id) || '', status: 'Count fix',
            lines: f.n, not_counted: null, off: f.n, accuracy: null, units_gained: r1(f.gainU), units_lost: r1(f.lossU), value_gained: r2(f.gain), value_lost: r2(f.loss), net_value: r2(f.gain - f.loss) });
    }
    rows.sort((a, b) => b._t - a._t);
    for (const r of rows) delete r._t;

    const detail = [];
    for (const s of sessions) for (const l of linesBy.get(s.id) || []) {
        const v = l.variance != null ? num(l.variance) : num(l.counted_qty) - num(l.expected_qty);
        if (!v) continue;
        const p = price.get(keyOf(s.location_id, l.product_id)) || 0;
        detail.push({ date: isoDay(t(s.committed_at || s.created_at)), count: s.name + (s.status === 'open' ? ' (not finished)' : ''), sku: l.sku || '', name: l.name || '', expected: num(l.expected_qty), counted: num(l.counted_qty), variance: v, value: r2(v * p), counted_by: l.counted_by || '' });
    }
    const committed = sessions.filter(s => s.status === 'committed').length;
    const openOnes = sessions.filter(s => s.status === 'open');
    const stockTakes = rows.filter(r => r.status === 'Opening count').length;
    const notes = [];
    for (const s of openOnes) {
        notes.push(`The ${isoDay(t(s.created_at))} count ("${s.name || 'Count'}", ${(linesBy.get(s.id) || []).length} items) is not finished: it has not changed any stock and is not in the usage, turnover or value reports yet. Open Inventory → Count and press Commit to bring it in. Until then it is shown here for reference only and left out of the totals.`);
    }
    notes.push('Record accuracy = share of items counted that matched the system exactly (the standard "inventory record accuracy"). Gains usually mean stock arrived without being received; losses mean usage or shrink that was not recorded.');
    if (stockTakes) notes.push('The first stock-take is the day the shelves were first scanned in. It sets the starting stock, so it has no accuracy figure.');
    notes.push('"Not counted" (full counts only) = tracked items nobody scanned in that count. Their on-hand is left exactly as it was; nothing is zeroed. Add them to the count by typing the SKU if they are on the shelf.');
    return { tiles: [
        { label: 'Counts', value: committed + stockTakes + openOnes.length, hint: [stockTakes ? `${stockTakes} first stock-take` : '', `${committed} committed`, openOnes.length ? `${openOnes.length} not finished` : ''].filter(Boolean).join(' · ') },
        { label: 'Record accuracy', value: tl ? r1((tl - tv) / tl * 100) : '—', pct: !!tl, hint: 'committed counts' },
        { label: 'Value gained', value: r2(tg), money: true }, { label: 'Value lost', value: r2(tlost), money: true }],
        notes, columns: [col('date', 'Date'), col('name', 'Count'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []), col('status', 'Status', { pill: true }),
            col('lines', 'Items', { num: true }), col('not_counted', 'Not counted', { num: true }), col('off', 'Off', { num: true }), col('accuracy', 'Accuracy %', { num: true, pct: true }),
            col('units_gained', 'Units +', { num: true }), col('units_lost', 'Units −', { num: true }), col('value_gained', '$ gained', { money: true }), col('value_lost', '$ lost', { money: true }), col('net_value', 'Net $', { money: true })],
        rows,
        detail: { title: 'Items that were off', columns: [col('date', 'Date'), col('count', 'Count'), col('sku', 'SKU'), col('name', 'Item'), col('expected', 'Expected', { num: true }),
            col('counted', 'Counted', { num: true }), col('variance', 'Variance', { num: true }), col('value', 'Value', { money: true }), col('counted_by', 'Counted by')],
            rows: detail.sort((a, b) => Math.abs(b.value) - Math.abs(a.value)) } };
}

function unreceived(ctx) {
    const byKey = indexMovements(ctx.movements);
    const shops = shopFacts(byKey);
    const tracked = new Set((ctx.items || []).map(i => keyOf(i.location_id, i.product_id)));
    const lines = unreceivedPurchases(ctx.orderLines, byKey, tracked).filter(l => {
        const s = shops.get(l.location_id);
        if (s && l._t <= s.openingEnd) return false;              // before inventory began
        return (!ctx.from || l._t >= t(ctx.from)) && (!ctx.to || l._t <= t(ctx.to));
    });
    const rows = lines.map(l => ({ date: isoDay(l._t), order: l.order_number || '', location_name: l.location_name || '', sku: l.sku || '', name: l.name || '',
        qty: num(l.quantity), value: r2(l.subtotal != null ? l.subtotal : num(l.quantity) * num(l.unit_price)) }))
        .sort((a, b) => b.date.localeCompare(a.date));
    const total = rows.reduce((s, r) => s + r.value, 0);
    return { tiles: [{ label: 'Lines not received', value: rows.length }, { label: 'Orders', value: new Set(rows.map(r => r.order)).size },
        { label: 'Value', value: r2(total), money: true }],
        notes: ['Only items the shop tracks in inventory are listed. Receiving an order (Inventory → Receive) adds it to stock straight away; until then the next count picks it up as a gain.'],
        columns: [col('date', 'Ordered'), col('order', 'Order'), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []), col('sku', 'SKU'), col('name', 'Item'),
            col('qty', 'Qty', { num: true }), col('value', 'Value', { money: true })], rows };
}

const TYPE_LABEL = { receive: 'Received', consume: 'Used', adjust: 'Adjustment', count: 'Count', transfer_in: 'Transfer in', transfer_out: 'Transfer out', seed: 'Opening balance' };

function movementsReport(ctx) {
    const names = new Map((ctx.items || []).map(i => [keyOf(i.location_id, i.product_id), i]));
    const list = (ctx.movements || []).filter(m => (!ctx.from || t(m.created_at) >= t(ctx.from)) && (!ctx.to || t(m.created_at) <= t(ctx.to)))
        .filter(m => !ctx.type || m.movement_type === ctx.type)
        .sort((a, b) => t(b.created_at) - t(a.created_at));
    const rows = list.slice(0, 5000).map(m => {
        const it = names.get(keyOf(m.location_id, m.product_id)) || {};
        return { when: new Date(t(m.created_at)).toISOString().replace('T', ' ').slice(0, 16), type: TYPE_LABEL[m.movement_type] || m.movement_type,
            location_name: it.location_name || '', sku: it.sku || '', name: it.product_name || '', qty: num(m.qty_change),
            on_hand_after: m.on_hand_after == null ? null : num(m.on_hand_after), value: r2(num(m.qty_change) * num(it.price)),
            who: m.actor_label || '', ref: m.job_ref || m.reason || '' };
    });
    const by = {};
    for (const m of list) by[m.movement_type] = (by[m.movement_type] || 0) + 1;
    return { tiles: Object.entries(by).map(([k, v]) => ({ label: TYPE_LABEL[k] || k, value: v })),
        notes: list.length > 5000 ? [`Showing the newest 5,000 of ${list.length} movements. Narrow the period or download the CSV for the rest.`] : [],
        columns: [col('when', 'When (UTC)'), col('type', 'Type', { pill: true }), ...(ctx.multiShop ? [col('location_name', 'Shop')] : []), col('sku', 'SKU'), col('name', 'Item'),
            col('qty', 'Qty', { num: true, signed: true }), col('on_hand_after', 'On hand after', { num: true }), col('value', 'Value', { money: true, signed: true }), col('who', 'Who'), col('ref', 'Reference')],
        rows, all_rows: list.length };
}

const BUILDERS = {
    valuation, reorder, dead_stock: deadStock, value_trend: valueTrend, usage: usageReport, purchases_vs_usage: purchasesVsUsage,
    turnover, abc, minmax, count_variance: countVariance, unreceived, movements: movementsReport
};

/** Build one report. Unknown key -> null. */
function buildReport(key, ctx) {
    const fn = BUILDERS[key];
    if (!fn) return null;
    const meta = REPORTS.find(r => r.key === key);
    const out = fn(ctx);
    return { key, title: meta.title, blurb: meta.blurb, notes: [], tiles: [], ...out };
}

/** Remove every dollar figure, for companies that hide pricing from the shop side. */
function stripMoney(report) {
    const keep = c => !c.money;
    const moneyKeys = new Set((report.columns || []).filter(c => c.money).map(c => c.key));
    const strip = rows => (rows || []).map(r => { const o = { ...r }; for (const k of moneyKeys) delete o[k]; return o; });
    const out = { ...report, columns: (report.columns || []).filter(keep), rows: strip(report.rows), tiles: (report.tiles || []).filter(x => !x.money), chart: null, prices_hidden: true };
    if (report.totals) { out.totals = { ...report.totals }; for (const k of moneyKeys) delete out.totals[k]; }
    if (report.detail) {
        const dk = new Set(report.detail.columns.filter(c => c.money).map(c => c.key));
        out.detail = { ...report.detail, columns: report.detail.columns.filter(keep), rows: report.detail.rows.map(r => { const o = { ...r }; for (const k of dk) delete o[k]; return o; }) };
    }
    return out;
}

/** CSV of a report's main table (and its detail table, after a blank line). */
function toCsv(report) {
    const cell = v => {
        if (v == null) return '';
        let s = String(v);
        if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;   // spreadsheet formula injection
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const table = (cols, rows) => [cols.map(c => cell(c.label)).join(','), ...rows.map(r => cols.map(c => cell(r[c.key])).join(','))].join('\r\n');
    let out = table(report.columns || [], report.rows || []);
    if (report.detail && report.detail.rows && report.detail.rows.length) out += '\r\n\r\n' + cell(report.detail.title) + '\r\n' + table(report.detail.columns, report.detail.rows);
    return out;
}

module.exports = {
    REPORTS, REPORT_KEYS, GROUPS, buildReport, stripMoney, toCsv,
    // for tests
    computeFlows, onHandAt, indexMovements, measuredWindow, shopFacts
};
