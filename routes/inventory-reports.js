/**
 * routes/inventory-reports.js -- the prebuilt inventory reports on the shop's
 * Reports screen (valuation, reorder status, usage, turnover, ABC, dead stock,
 * count accuracy...). Mounted from routes/inventory-store.js at
 *   /api/store/:slug/inventory/reports
 * behind the same company sign-in and "Inventory is on" guard as the rest of
 * Inventory. Read-only: nothing here writes.
 *
 *   GET /catalog            the reports, for the picker
 *   GET /:key               one report as JSON (?format=csv for a CSV file)
 *
 * Query: location_id, from, to (ISO), group (item|category|brand|location),
 * days (dead stock), type (movement history), lead_days, safety_days,
 * review_days (suggested min/max).
 *
 * Access follows the Reports screen exactly: with "Reports for signed-in
 * people only" the shared access code gets nothing, and a person tied to a
 * shop only ever sees that shop, whatever the query says. Companies that hide
 * pricing from the shop side get every report with the dollar columns removed.
 *
 * The calculations live in utils/inventory-reports.js.
 */

const express = require('express');
const { supabaseAdmin } = require('../utils/supabase');
const { isValidUUID } = require('../utils/sanitize');
const { moduleEnabled } = require('../utils/modules');
const { hidePricingEnabled } = require('../utils/pricing-visibility');
const IRP = require('../utils/inventory-reports');

const router = express.Router({ mergeParams: true });

const PAGE = 1000;
const MAX_ROWS = 50000;   // per table per request; a shop this size is years of scanning

/** Every row of a query, a page at a time (PostgREST caps one reply at 1,000). */
async function all(build) {
    const out = [];
    for (let from = 0; from < MAX_ROWS; from += PAGE) {
        const { data, error } = await build().range(from, from + PAGE - 1);
        if (error) throw error;
        out.push(...(data || []));
        if (!data || data.length < PAGE) break;
    }
    return out;
}

function isoOrNull(v) {
    if (!v) return null;
    const d = new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Same rules as GET /reports/orders: enforced here, not by hiding a tab. */
async function gate(req, res, next) {
    try {
        const { data: company } = await supabaseAdmin.from('companies').select('settings').eq('id', req.company.id).maybeSingle();
        const settings = (company && company.settings) || {};
        if (moduleEnabled(settings, 'restricted_reports') && !req.companyUser) {
            return res.status(403).json({ error: 'Reports are available to people with their own account. Please sign in with your account.', code: 'reports_need_account' });
        }
        req.reportHidePricing = hidePricingEnabled(settings);
        next();
    } catch (err) {
        console.error('Inventory reports gate error:', err);
        res.status(500).json({ error: 'Could not open the reports.' });
    }
}

router.use(gate);

router.get('/catalog', (req, res) => {
    res.json({ reports: IRP.REPORTS, groups: IRP.GROUPS, prices_hidden: !!req.reportHidePricing });
});

// What each report needs loaded; anything not listed is skipped.
const NEEDS = {
    valuation: [],
    reorder: [],
    dead_stock: ['movements', 'orders'],
    value_trend: ['movements', 'counts'],
    usage: ['movements', 'orders', 'counts'],
    purchases_vs_usage: ['movements', 'orders', 'counts'],
    turnover: ['movements', 'orders', 'counts'],
    abc: ['movements', 'orders', 'counts'],
    minmax: ['movements', 'orders', 'counts'],
    count_variance: ['movements', 'counts', 'count_lines'],
    unreceived: ['movements', 'orders'],
    movements: ['movements']
};

router.get('/:key', async (req, res) => {
    try {
        const key = String(req.params.key || '');
        if (!IRP.REPORT_KEYS.has(key)) return res.status(404).json({ error: 'No such report.' });
        const companyId = req.company.id;
        const q = req.query || {};

        // A person tied to a shop sees that shop and nothing else.
        let locationId = (req.companyUser && req.companyUser.location_id) || (q.location_id ? String(q.location_id) : null);
        if (locationId && !isValidUUID(locationId)) return res.status(400).json({ error: 'Invalid shop.' });

        const { data: locs } = await supabaseAdmin.from('company_locations').select('id, name').eq('company_id', companyId);
        const locName = Object.fromEntries((locs || []).map(l => [l.id, l.name]));
        if (locationId && !locName[locationId]) return res.status(400).json({ error: 'That shop is not on this account.' });

        const from = isoOrNull(q.from);
        const to = isoOrNull(q.to);
        const need = new Set(NEEDS[key]);
        const scope = query => (locationId ? query.eq('location_id', locationId) : query);

        // Tracked items with their on-hand, min/max and price (the inventory_status view).
        const items = (await all(() => scope(supabaseAdmin.from('inventory_status')
            .select('location_id, location_name, product_id, sku, product_name, brand, category, price, price_on_request, on_hand, min_point, max_point, reorder_qty, suggested_order_qty, stock_status, is_tracked, last_counted_at, last_movement_at')
            .eq('company_id', companyId)).order('location_id').order('product_id')))
            .filter(i => i.is_tracked !== false);

        let movements = [];
        if (need.has('movements')) {
            // The whole ledger up to the end of the period: on-hand at the start
            // of a period comes from what happened before it.
            movements = await all(() => {
                let m = scope(supabaseAdmin.from('stock_movements')
                    .select('location_id, product_id, qty_change, movement_type, source_doc_type, source_doc_id, created_at, on_hand_after, actor_label, reason, job_ref')
                    .eq('company_id', companyId));
                if (to) m = m.lte('created_at', to);
                if (key === 'movements' && from) m = m.gte('created_at', from);
                return m.order('created_at').order('id');
            });
        }

        let orderLines = [];
        if (need.has('orders')) {
            const orders = await all(() => {
                let o = scope(supabaseAdmin.from('orders').select('id, order_number, location_id, status, created_at, items')
                    .eq('company_id', companyId)).neq('status', 'cancelled');
                if (to) o = o.lte('created_at', to);
                return o.order('created_at').order('id');
            });
            for (const o of orders) {
                for (const it of Array.isArray(o.items) ? o.items : []) {
                    if (!it || !it.product_id) continue;
                    orderLines.push({ order_id: o.id, order_number: o.order_number, location_id: o.location_id, location_name: locName[o.location_id] || '',
                        created_at: o.created_at, product_id: it.product_id, sku: it.sku, name: it.name, brand: it.brand, category: it.category,
                        quantity: it.quantity, unit_price: it.unit_price, subtotal: it.subtotal });
                }
            }
        }

        let countSessions = [];
        let countLines = [];
        if (need.has('counts')) {
            countSessions = await all(() => scope(supabaseAdmin.from('inventory_count_sessions')
                .select('id, location_id, name, scope_type, scope_value, status, created_at, committed_at')
                .eq('company_id', companyId)).in('status', ['open', 'committed']).order('created_at').order('id'));
            countSessions = countSessions.map(s => ({ ...s, location_name: locName[s.location_id] || '' }));
            if (need.has('count_lines') && countSessions.length) {
                const ids = countSessions.map(s => s.id);
                for (let i = 0; i < ids.length; i += 100) {
                    const chunk = ids.slice(i, i + 100);
                    countLines.push(...await all(() => supabaseAdmin.from('inventory_count_lines')
                        .select('session_id, product_id, sku, name, counted_qty, expected_qty, variance, counted_by')
                        .in('session_id', chunk).order('id')));
                }
            }
        }

        let ledgerStart = null;
        if (key === 'dead_stock') {
            const first = movements.reduce((m, x) => (!m || x.created_at < m ? x.created_at : m), null);
            ledgerStart = first;
        }

        const ctx = {
            items, movements, orderLines, countSessions, countLines, from, to,
            group: IRP.GROUPS[q.group] ? String(q.group) : 'item',
            days: q.days, type: q.type ? String(q.type) : null,
            lead_days: q.lead_days, safety_days: q.safety_days == null || q.safety_days === '' ? null : q.safety_days, review_days: q.review_days,
            multiShop: !locationId && (locs || []).length > 1,
            ledgerStart
        };
        let report = IRP.buildReport(key, ctx);
        if (req.reportHidePricing) report = IRP.stripMoney(report);
        report.shop = locationId ? locName[locationId] : 'All shops';
        report.generated_at = new Date().toISOString();

        if (String(q.format || '') === 'csv') {
            const name = `${key}-${(report.shop || 'all').replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}-${report.generated_at.slice(0, 10)}.csv`;
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
            return res.send('\uFEFF' + IRP.toCsv(report));
        }
        res.json({ report });
    } catch (err) {
        console.error('Inventory report error:', err);
        res.status(500).json({ error: 'Could not build that report.' });
    }
});

module.exports = router;
