/**
 * routes/invoice-amounts-admin.js -- what each CHC invoice actually charged.
 *
 * Mounted from routes/admin.js at
 *   /api/admin/companies/:companyId/orders/:orderId/invoice-amounts
 * behind requireOrderAccess, so whoever can upload the order's invoice can
 * record its amounts (order desk included, for their own branch's orders).
 *
 *   GET  /        the saved amounts for each invoice on the order
 *   POST /read    { slot }  read that invoice file and OFFER the amounts
 *                 (one AI call, logged). Writes nothing.
 *   PUT  /        { slot, invoice_number, invoice_date, ppg_amount,
 *                 sundries_amount, subtotal, tax, total, read }  a person
 *                 saves the amounts after checking them against the invoice.
 *
 * These amounts are what spend targets and the "invoiced" figures use, so a
 * shop sees true, after-discount dollars. See utils/spend-targets.js.
 */

const express = require('express');
const { supabaseAdmin } = require('../utils/supabase');
const { stripHtml } = require('../utils/sanitize');
const { readInvoice, proposeAmounts, money, isoDate, InvoiceReadError } = require('../utils/invoice-read');
const { loadOverrides } = require('../utils/report-groups');
const { logAiUse } = require('../utils/ai-usage');
const { NEEDS_075, missing075 } = require('../utils/spend-targets');
const { moduleEnabled } = require('../utils/modules');

const router = express.Router({ mergeParams: true });

// Off for every customer until CHC switches "Invoice amounts" on for them
// (Companies > Modules). While off, nothing here can be read or written.
router.use(async (req, res, next) => {
    try {
        const { data } = await supabaseAdmin.from('companies').select('settings').eq('id', req.params.companyId).maybeSingle();
        if (!data) return res.status(404).json({ error: 'Company not found.' });
        if (!moduleEnabled(data.settings, 'invoice_amounts')) {
            return res.status(403).json({ error: 'Invoice amounts are switched off for this customer. A CHC admin can switch them on under Companies > Modules.', code: 'invoice_amounts_off' });
        }
        next();
    } catch (err) {
        console.error('Invoice amounts gate error:', err);
        res.status(500).json({ error: 'Failed to check the invoice amounts setting.' });
    }
});

const SLOTS = {
    main:     { path: 'invoice_path', file: 'invoice_filename', group: 'invoice_group', label: 'Invoice' },
    split:    { path: 'split_invoice_path', file: 'split_invoice_filename', group: 'split_invoice_group', label: 'Second invoice' },
    followup: { path: 'followup_invoice_path', file: 'followup_invoice_filename', group: null, label: 'Follow-up invoice' }
};
const GROUP_LABEL = { ppg: 'PPG', sundries: 'Sundries' };

// Cost control: each read is a paid call. 120 an hour per staff account covers
// a busy desk and stops a stuck loop or a leaked token running up a bill.
const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_WINDOW = 120;
const hits = new Map();
function allowed(adminId, now = Date.now()) {
    const list = (hits.get(adminId) || []).filter(t => now - t < WINDOW_MS);
    if (list.length >= MAX_PER_WINDOW) { hits.set(adminId, list); return false; }
    list.push(now);
    hits.set(adminId, list);
    return true;
}

async function loadOrder(req) {
    const { companyId, orderId } = req.params;
    const { data, error } = await supabaseAdmin.from('orders')
        .select('id, order_number, company_id, location_id, invoice_path, invoice_filename, invoice_group, split_invoice_path, split_invoice_filename, split_invoice_group, followup_invoice_path, followup_invoice_filename')
        .eq('id', orderId).eq('company_id', companyId).maybeSingle();
    if (error) throw error;
    return data;
}

function slotsOf(order) {
    return Object.entries(SLOTS).filter(([, s]) => order[s.file]).map(([key, s]) => ({
        slot: key, filename: order[s.file],
        group: s.group && (order[s.group] === 'ppg' || order[s.group] === 'sundries') ? order[s.group] : null,
        label: s.group && GROUP_LABEL[order[s.group]] ? `${GROUP_LABEL[order[s.group]]} invoice` : s.label
    }));
}

router.get('/', async (req, res) => {
    try {
        const order = await loadOrder(req);
        if (!order) return res.status(404).json({ error: 'Order not found for this company.' });
        const { data, error } = await supabaseAdmin.from('invoice_amounts').select('*').eq('order_id', order.id);
        if (error) {
            if (missing075(error)) return res.status(409).json({ error: NEEDS_075 });
            throw error;
        }
        res.json({
            order_number: order.order_number,
            invoices: slotsOf(order).map(s => ({ ...s, saved: (data || []).find(a => a.slot === s.slot) || null })),
            reading_available: !!process.env.ANTHROPIC_API_KEY
        });
    } catch (err) {
        console.error('Invoice amounts load error:', err);
        res.status(500).json({ error: 'Failed to load the invoice amounts.' });
    }
});

router.post('/read', async (req, res) => {
    const started = Date.now();
    try {
        const slot = String((req.body && req.body.slot) || '');
        if (!SLOTS[slot]) return res.status(400).json({ error: 'Choose which invoice to read.' });
        const order = await loadOrder(req);
        if (!order) return res.status(404).json({ error: 'Order not found for this company.' });
        const s = SLOTS[slot];
        if (!order[s.path]) return res.status(404).json({ error: 'That invoice has not been uploaded yet.' });
        if (!allowed(req.admin.id)) return res.status(429).json({ error: 'That is a lot of invoices for one hour. Type the amounts, or try again a little later.' });

        const { data: blob, error: dErr } = await supabaseAdmin.storage.from('invoices').download(order[s.path]);
        if (dErr || !blob) return res.status(404).json({ error: 'Could not open the stored invoice file.' });
        const buffer = Buffer.from(await blob.arrayBuffer());

        let read;
        try {
            read = await readInvoice(buffer, { apiKey: process.env.ANTHROPIC_API_KEY, model: process.env.ANTHROPIC_VISION_MODEL });
        } catch (err) {
            if (err instanceof InvoiceReadError) {
                await logAiUse(supabaseAdmin, {
                    feature: 'invoice_reading', company_id: order.company_id, location_id: order.location_id,
                    distributor_id: req.distributor ? req.distributor.id : null, actor_type: 'admin', actor_id: req.admin.id,
                    status: 'error', error_code: err.code, latency_ms: Date.now() - started, request_id: req.id,
                    input_summary: { slot, file_bytes: buffer.length }
                });
                const status = { not_configured: 503, bad_file: 400, too_large: 413, upstream: 502, unreadable: 422 }[err.code] || 500;
                return res.status(status).json({ error: err.message, code: err.code });
            }
            throw err;
        }

        // The customer's own list, so a line's brand and category sort it the
        // same way the PPG vs sundries report does.
        const group = s.group && (order[s.group] === 'ppg' || order[s.group] === 'sundries') ? order[s.group] : null;
        let itemInfo = new Map();
        if (!group) {
            const keys = [...new Set(read.lines.map(l => l.sku).filter(Boolean))];
            for (let i = 0; i < keys.length; i += 150) {
                const { data } = await supabaseAdmin.from('products').select('sku, name, brand, category').eq('company_id', order.company_id).in('sku', keys.slice(i, i + 150));
                for (const p of data || []) itemInfo.set(String(p.sku).replace(/[^A-Za-z0-9]/g, '').toUpperCase(), p);
            }
        }
        const proposal = proposeAmounts(read, { group, itemInfo, overrides: await loadOverrides(supabaseAdmin) });

        await logAiUse(supabaseAdmin, {
            feature: 'invoice_reading', company_id: order.company_id, location_id: order.location_id,
            distributor_id: req.distributor ? req.distributor.id : null, actor_type: 'admin', actor_id: req.admin.id,
            model: read.model, status: 'ok', request_id: req.id,
            input_tokens: read.usage.input_tokens, output_tokens: read.usage.output_tokens, latency_ms: read.usage.latency_ms,
            input_summary: { slot, file_type: read.file_type, file_bytes: buffer.length },
            output: { lines: read.lines.length, dropped: read.dropped, checks: proposal.check.length }
        });

        res.json({
            slot, group,
            invoice_number: read.invoice_number, invoice_date: read.invoice_date,
            subtotal: proposal.subtotal, tax: read.tax, total: read.total,
            ppg_amount: proposal.ppg_amount, sundries_amount: proposal.sundries_amount,
            lines_total: proposal.lines_total, lines: read.lines.slice(0, 100), check: proposal.check
        });
    } catch (err) {
        console.error('Invoice read error:', err);
        res.status(500).json({ error: 'Could not read that invoice. Type the amounts instead.' });
    }
});

router.put('/', async (req, res) => {
    try {
        const b = req.body || {};
        const slot = String(b.slot || '');
        if (!SLOTS[slot]) return res.status(400).json({ error: 'Choose which invoice these amounts are for.' });
        const order = await loadOrder(req);
        if (!order) return res.status(404).json({ error: 'Order not found for this company.' });
        if (!order[SLOTS[slot].file]) return res.status(400).json({ error: 'That invoice has not been uploaded yet.' });

        const ppg = money(b.ppg_amount), sundries = money(b.sundries_amount);
        if (ppg === null || sundries === null) return res.status(400).json({ error: 'Enter the PPG and Sundries dollars before tax (0 if none).' });
        const opt = v => (v === null || v === undefined || v === '') ? null : money(v);
        const subtotal = opt(b.subtotal), tax = opt(b.tax), total = opt(b.total);
        if ([b.subtotal, b.tax, b.total].some((v, i) => v !== null && v !== undefined && v !== '' && [subtotal, tax, total][i] === null)) {
            return res.status(400).json({ error: 'Subtotal, tax and total must be dollar amounts.' });
        }
        // The two halves are the invoice's pre-tax total, split. If a subtotal
        // is given they must add up to it, so nothing is counted twice or lost.
        if (subtotal !== null && Math.abs(ppg + sundries - subtotal) > 0.02) {
            return res.status(400).json({ error: `PPG ($${ppg.toFixed(2)}) and Sundries ($${sundries.toFixed(2)}) must add up to the subtotal before tax ($${subtotal.toFixed(2)}).` });
        }
        const date = b.invoice_date ? isoDate(b.invoice_date) : null;
        if (b.invoice_date && !date) return res.status(400).json({ error: 'The invoice date is not a valid date.' });

        const row = {
            order_id: order.id, company_id: order.company_id, location_id: order.location_id || null, slot,
            invoice_number: stripHtml(String(b.invoice_number || '')).trim().slice(0, 40) || null,
            invoice_date: date, ppg_amount: ppg, sundries_amount: sundries, subtotal, tax, total,
            source: b.read === true ? 'read_checked' : 'typed',
            note: stripHtml(String(b.note || '')).trim().slice(0, 300) || null,
            saved_by: req.admin.id, saved_by_name: req.admin.name || req.admin.email || null, saved_at: new Date().toISOString()
        };
        const { data: existing, error: eErr } = await supabaseAdmin.from('invoice_amounts').select('id').eq('order_id', order.id).eq('slot', slot);
        if (eErr) {
            if (missing075(eErr)) return res.status(409).json({ error: NEEDS_075 });
            throw eErr;
        }
        const id = existing && existing[0] && existing[0].id;
        const { error } = id
            ? await supabaseAdmin.from('invoice_amounts').update(row).eq('id', id)
            : await supabaseAdmin.from('invoice_amounts').insert(row);
        if (error) throw error;

        try {
            await supabaseAdmin.from('audit_log').insert({
                admin_id: req.admin.id, action: 'invoice_amounts_saved', entity_type: 'order', entity_id: order.id,
                details: { slot, ppg_amount: ppg, sundries_amount: sundries, subtotal, source: row.source }, ip_address: req.ip
            });
        } catch (e) { console.error('Audit log write failed:', e); }

        res.json({ message: `Amounts saved for order ${order.order_number}.`, saved: row });
    } catch (err) {
        console.error('Invoice amounts save error:', err);
        res.status(500).json({ error: 'Failed to save the invoice amounts.' });
    }
});

module.exports = router;
module.exports._reset = () => hits.clear();
