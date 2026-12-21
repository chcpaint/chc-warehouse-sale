/**
 * routes/kiosk.js
 *
 * The scan-out kiosk API, mounted at /api/kiosk.
 *
 * A tablet at the stock room or cage runs /kiosk/<secret> (public/kiosk.html).
 * People scan an ID badge, then scan out what they take. There is no login and
 * no session: the tablet's secret link IS its credential, and that credential
 * can do exactly four things —
 *
 *     GET  /session    what this tablet is (company, location, options)
 *     GET  /resolve    what did that scan hit: a badge, a product, or nothing
 *     POST /scan-out   post a confirmed basket as `consume` movements
 *
 * and, only where a company has switched on stock ordering, two more behind the
 * company's order passcode:
 *
 *     POST /order/unlock    passcode -> a 30-minute order session (scoped token)
 *     POST /order/passcode  change the passcode (needs the current one)
 *
 * and, only on a tablet a manager has switched receiving on for (it is off
 * until someone does), three for taking a delivery into stock at this tablet's
 * location, recorded against the person's ID badge:
 *
 *     GET  /receive/orders       CHC orders on their way to this shop
 *     GET  /receive/orders/:id   one order's lines: ordered, received, still owed
 *     POST /receive              post a confirmed basket as `receive` movements,
 *                                against an order or (another supplier) not
 *
 * Receiving goes through the store's own receiving code (routes/inventory-
 * receiving.js and postOneMovement), so order matching, category locks and
 * reorder drafting are exactly the store's. A leaked link on a tablet with
 * receiving on is worth "someone can add stock at one location", recorded
 * against that tablet, and switching receiving off or revoking the link ends it.
 *
 * The order session is a narrow token (see SCOPED_ROUTES in middleware/auth.js):
 * it can look up an item, read the order-form settings and place an order for
 * this tablet's location, and nothing else. The order itself goes through the
 * store's own order route, so PO rules, tax, fees and branch emails are exactly
 * the store's.
 *
 * It cannot place an order, read prices, list stock levels, see other people,
 * or reach the storefront or admin APIs: those require a company or admin JWT,
 * which a kiosk never holds. A leaked kiosk link is therefore worth "someone can
 * scan out items at one location", and revoking it in the console ends that.
 *
 * This file touches nothing about how any company signs in to its store.
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { supabaseAdmin } = require('../utils/supabase');
const { stripHtml, isValidUUID } = require('../utils/sanitize');
const { moduleEnabled } = require('../utils/modules');
const {
    inventorySettings,
    movementDelta,
    barcodeVariants,
    canonicalBarcode
} = require('../utils/inventory');
const {
    hashKioskToken,
    validKioskToken,
    normalizeBadgeCode,
    looksLikeBadge,
    scanOutOptions,
    passcodeProblem,
    hashPasscode,
    verifyPasscode,
    ORDER_MAX_FAILS,
    ORDER_LOCK_MS,
    ORDER_TOKEN_SECONDS
} = require('../utils/scan-out');
const { recordScanException, recordStockShortfall } = require('../utils/scan-exceptions');

const router = express.Router();

const MAX_LINES = 100;
const MAX_QTY = 1000;

// ============================================================
// RATE LIMITS
//
// The site-wide limiter would put a whole shop floor on one anonymous per-IP
// bucket (see server.js, which skips /api/kiosk). These replace it:
//   * a generous per-tablet limit, so real scanning never trips it;
//   * a strict per-IP limit that counts ONLY rejected links (401), which is
//     what stops someone guessing secrets without ever slowing a real tablet.
// ============================================================
const badLinkLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 30,
    keyGenerator: req => `ip:${ipKeyGenerator(req.ip)}`,
    requestWasSuccessful: (_req, res) => res.statusCode !== 401,
    skipSuccessfulRequests: true,
    message: { error: 'Too many unrecognised kiosk links. Please wait a few minutes.' },
    standardHeaders: true,
    legacyHeaders: false
});

const tabletLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: parseInt(process.env.RATE_LIMIT_KIOSK_MAX) || 3000,
    keyGenerator: req => `kiosk:${hashKioskToken(tokenFrom(req)).slice(0, 24)}`,
    message: { error: 'This tablet is sending too many requests. Please wait a moment.' },
    standardHeaders: true,
    legacyHeaders: false
});

router.use(badLinkLimiter);
router.use(tabletLimiter);

// ============================================================
// HELPERS
// ============================================================

function text(v, max = 200) {
    return stripHtml(String(v === undefined || v === null ? '' : v)).trim().slice(0, max);
}

function tokenFrom(req) {
    return String(req.headers['x-kiosk-token'] || '').trim();
}

function round4(n) {
    return Math.round(Number(n) * 10000) / 10000;
}

function dedupe(list) {
    const seen = new Map();
    for (const p of list) if (p && p.id && !seen.has(p.id)) seen.set(p.id, p);
    return [...seen.values()];
}

// The reorder drafting and on-hand lookup live in the store inventory router;
// reusing them keeps a kiosk scan-out raising reorders exactly as a phone scan
// does. Required lazily so this file stays loadable on its own in tests.
function inventoryHelpers() {
    return require('./inventory-store').helpers;
}

// ============================================================
// GUARD: the secret link
// ============================================================

/**
 * Resolve the tablet from its secret, and confirm the company still has the
 * kiosk switched on. Every failure past this point is a 401/403 with no detail
 * about which part failed, so the response never helps a guesser.
 */
async function requireKiosk(req, res, next) {
    try {
        const token = tokenFrom(req);
        if (!validKioskToken(token)) return res.status(401).json({ error: 'This kiosk link is not valid.' });

        const { data: device } = await supabaseAdmin
            .from('kiosk_devices')
            // '*' so this tablet's own switches (allow_scan / allow_order, migration
            // 078) are read where they exist; a tablet without them does everything.
            .select('*')
            .eq('token_hash', hashKioskToken(token))
            .maybeSingle();

        if (!device || device.is_active === false) {
            return res.status(401).json({ error: 'This kiosk link is not valid.' });
        }

        const { data: company } = await supabaseAdmin
            .from('companies')
            .select('id, name, slug, is_active, settings, distributor_id')
            .eq('id', device.company_id)
            .maybeSingle();

        if (!company || company.is_active === false) {
            return res.status(401).json({ error: 'This kiosk link is not valid.' });
        }

        if (!moduleEnabled(company.settings, 'inventory') || !moduleEnabled(company.settings, 'scan_out')) {
            return res.status(403).json({ error: 'The scan-out kiosk is switched off for this account.' });
        }

        const { data: location } = await supabaseAdmin
            .from('company_locations')
            .select('id, name, is_active')
            .eq('id', device.location_id)
            .eq('company_id', device.company_id)
            .maybeSingle();

        if (!location || location.is_active === false) {
            return res.status(403).json({ error: 'This kiosk’s location is no longer active.' });
        }

        req.kiosk = {
            device,
            company: { id: company.id, name: company.name, slug: company.slug, distributor_id: company.distributor_id, settings: company.settings },
            location: { id: location.id, name: location.name },
            options: scanOutOptions(company.settings),
            inventory: inventorySettings(company.settings)
        };

        // Best-effort heartbeat so the console can show a tablet that has gone
        // quiet. Never allowed to fail a scan.
        supabaseAdmin
            .from('kiosk_devices')
            .update({ last_seen_at: new Date().toISOString() })
            .eq('id', device.id)
            .then(() => {}, () => {});

        next();
    } catch (err) {
        console.error('Kiosk guard error:', err);
        res.status(500).json({ error: 'The kiosk could not check its link. Try again.' });
    }
}

router.use(requireKiosk);

/** Receiving is off on every tablet until a manager switches it on for that one (migration 081). */
function receivingOn(k) {
    return k.device.allow_receive === true;
}

/** Receiving against CHC orders follows the store's own Receiving switch. */
function receiveOrdersOn(k) {
    return !(k.inventory && k.inventory.features && k.inventory.features.receiving === false);
}

// The store's receiving code, shared rather than copied. Lazy for the same
// reason as inventoryHelpers.
function receivingHelpers() {
    return require('./inventory-receiving').helpers;
}

async function findBadge(companyId, code) {
    const normalized = normalizeBadgeCode(code);
    if (!normalized) return null;
    const { data } = await supabaseAdmin
        .from('kiosk_badges')
        .select('id, name, trade, is_active')
        .eq('company_id', companyId)
        .eq('badge_code', normalized)
        .maybeSingle();
    if (!data || data.is_active === false) return null;
    return { id: data.id, name: data.name, trade: data.trade || null };
}

/**
 * Who is at the tablet: the badge sent, or nobody where badges are optional.
 * Sends the refusal itself and returns { ok: false } when it refuses.
 */
async function badgeFrom(req, res) {
    const k = req.kiosk;
    const code = req.body && req.body.badge_code;
    if (code) {
        const badge = await findBadge(k.company.id, code);
        if (!badge) {
            res.status(400).json({ error: 'That ID badge is not recognised. See your manager.', code: 'bad_badge' });
            return { ok: false };
        }
        return { ok: true, badge };
    }
    if (k.options.require_badge) {
        res.status(400).json({ error: 'Scan your ID badge first.', code: 'badge_required' });
        return { ok: false };
    }
    return { ok: true, badge: null };
}

/**
 * A confirmed basket: repeat scans of one product merged, and every line's
 * shape checked before anything is written. Returns { lines: Map } or { error }.
 */
function readBasket(rawItems) {
    const list = Array.isArray(rawItems) ? rawItems : [];
    if (list.length === 0) return { error: 'Scan at least one item first.' };
    if (list.length > MAX_LINES) return { error: `A session can hold up to ${MAX_LINES} items.` };

    const lines = new Map();
    for (const it of list) {
        const productId = it && it.product_id;
        if (!isValidUUID(productId)) return { error: 'One of the scanned items is not valid. Start again.' };
        const qty = Number(it.quantity);
        if (!Number.isFinite(qty) || qty <= 0 || qty > MAX_QTY) return { error: `Quantity must be between 0 and ${MAX_QTY}.` };
        const cur = lines.get(productId) || { product_id: productId, quantity: 0, scanned_barcode: null };
        cur.quantity = round4(cur.quantity + qty);
        if (!cur.scanned_barcode && it.scanned_barcode) cur.scanned_barcode = canonicalBarcode(text(it.scanned_barcode, 128)) || null;
        lines.set(productId, cur);
    }
    return { lines };
}

// ============================================================
// GET /session
// ============================================================
router.get('/session', async (req, res) => {
    const k = req.kiosk;
    const order = await orderingState(k);
    res.json({
        company: k.company.name,
        location: k.location.name,
        device: k.device.name,
        require_badge: k.options.require_badge,
        idle_seconds: k.options.idle_seconds,
        // A manager can switch scanning out off on one tablet (an order-only tablet).
        scan_out: k.device.allow_scan !== false,
        // Whether to show the green "Place Stock Order" bar at all.
        ordering: order.available,
        // A company that tracks who orders needs an ID badge before the passcode.
        order_needs_badge: !!(order.available && order.needs_badge),
        // Whether to show the blue "Receive Stock" bar. Off unless switched on for this tablet.
        receiving: receivingOn(k),
        // Whether the tablet can receive against CHC orders, or only plain receipts.
        receive_orders: receivingOn(k) && receiveOrdersOn(k)
    });
});

// ============================================================
// STOCK ORDERING (behind the company's order passcode)
// ============================================================

/**
 * Can this tablet offer ordering right now, and if not, why not?
 *
 * Ordering is the store's own order flow. A company that tracks who orders
 * (People & activity) has every order placed by a named person; at the tablet
 * that person is named by their ID badge, scanned before the passcode, and the
 * order carries their name (needs_badge). Everything is read defensively:
 * before migration 054 is applied the table is simply missing, and the tablet
 * must carry on scanning out.
 */
async function orderingState(k) {
    try {
        if (!k.options.order_enabled) return { available: false, reason: 'off' };
        if (k.device.allow_order === false) return { available: false, reason: 'device_off' };
        const { data, error } = await supabaseAdmin
            .from('kiosk_order_access').select('company_id').eq('company_id', k.company.id).maybeSingle();
        if (error || !data) return { available: false, reason: 'no_passcode' };
        return { available: true, needs_badge: moduleEnabled(k.company.settings, 'activity') };
    } catch (_) {
        return { available: false, reason: 'error' };
    }
}

/** This tablet's lockout state. A missing column (054 not applied) reads as "not locked, no counter". */
async function lockState(deviceId) {
    const { data } = await supabaseAdmin
        .from('kiosk_devices').select('order_fail_count, order_locked_until').eq('id', deviceId).maybeSingle();
    const until = data && data.order_locked_until ? new Date(data.order_locked_until).getTime() : 0;
    return { fails: Number(data?.order_fail_count || 0), lockedMs: Math.max(0, until - Date.now()) };
}

function lockedReply(res, lockedMs) {
    const mins = Math.max(1, Math.ceil(lockedMs / 60000));
    return res.status(429).json({
        error: `Too many wrong passcodes. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`,
        locked_seconds: Math.ceil(lockedMs / 1000)
    });
}

/**
 * Check a passcode against the company's, counting wrong tries against THIS
 * tablet. Returns { ok: true } or sends the response itself and returns { ok: false }.
 */
async function checkPasscode(req, res, passcode) {
    const k = req.kiosk;

    const state = await orderingState(k);
    if (!state.available) {
        res.status(403).json({
            error: state.reason === 'device_off' ? 'Ordering is switched off on this tablet. Ask your manager.'
                : 'Ordering from this tablet is not set up. Ask your manager.',
            code: state.reason
        });
        return { ok: false };
    }

    const lock = await lockState(k.device.id);
    if (lock.lockedMs > 0) { lockedReply(res, lock.lockedMs); return { ok: false }; }

    const code = String(passcode === undefined || passcode === null ? '' : passcode).trim();
    if (!/^\d{1,12}$/.test(code)) {
        res.status(400).json({ error: 'Enter the passcode using numbers.' });
        return { ok: false };
    }

    const { data: access } = await supabaseAdmin
        .from('kiosk_order_access').select('passcode_hash').eq('company_id', k.company.id).maybeSingle();
    const good = access && await verifyPasscode(code, access.passcode_hash);

    if (!good) {
        const fails = lock.fails + 1;
        const locking = fails >= ORDER_MAX_FAILS;
        await supabaseAdmin.from('kiosk_devices').update({
            order_fail_count: locking ? 0 : fails,
            order_locked_until: locking ? new Date(Date.now() + ORDER_LOCK_MS).toISOString() : null
        }).eq('id', k.device.id);
        if (locking) { lockedReply(res, ORDER_LOCK_MS); return { ok: false }; }
        res.status(401).json({
            error: 'That passcode is not right.',
            attempts_left: ORDER_MAX_FAILS - fails
        });
        return { ok: false };
    }

    if (lock.fails) {
        await supabaseAdmin.from('kiosk_devices')
            .update({ order_fail_count: 0, order_locked_until: null }).eq('id', k.device.id);
    }
    return { ok: true };
}

/**
 * POST /order/unlock   Body: { passcode }
 *
 * A right passcode returns an order session: a short-lived token that is valid
 * for the store's lookup / order-form / order endpoints for THIS tablet's
 * location only, plus what the order screen needs to draw itself.
 */
router.post('/order/unlock', async (req, res) => {
    try {
        const k = req.kiosk;

        // Who is ordering. Required where the company tracks who orders, and
        // checked before the passcode so a missing badge never costs a try.
        let badge = null;
        if (req.body && req.body.badge_code) {
            badge = await findBadge(k.company.id, req.body.badge_code);
            if (!badge) return res.status(400).json({ error: 'That ID badge is not recognised. See your manager.', code: 'bad_badge' });
        }
        const state = await orderingState(k);
        if (state.available && state.needs_badge && !badge) {
            return res.status(400).json({ error: 'Scan your ID badge first, then tap Place Stock Order. This shop records who places each order.', code: 'badge_required' });
        }

        const check = await checkPasscode(req, res, req.body && req.body.passcode);
        if (!check.ok) return;

        // Who can be named on an order from this location.
        let orderers = [];
        try {
            const { data: loc } = await supabaseAdmin
                .from('company_locations').select('orderer_names')
                .eq('id', k.location.id).eq('company_id', k.company.id).maybeSingle();
            orderers = Array.isArray(loc && loc.orderer_names)
                ? loc.orderer_names.map(n => text(n, 80)).filter(Boolean) : [];
        } catch (_) { /* column not present: no fixed list */ }

        const claims = {
            type: 'company',
            scope: 'kiosk_order',
            company_id: k.company.id,
            slug: k.company.slug,
            company_name: k.company.name,
            location_id: k.location.id,
            device_id: k.device.id,
            device_name: k.device.name
        };
        if (badge) { claims.badge_id = badge.id; claims.badge_name = badge.name; }
        if (k.company.distributor_id) claims.distributor_id = k.company.distributor_id;

        const token = jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: ORDER_TOKEN_SECONDS });

        res.json({
            token,
            expires_in: ORDER_TOKEN_SECONDS,
            slug: k.company.slug,
            location: { id: k.location.id, name: k.location.name },
            device: k.device.name,
            orderer_names: orderers,
            orderer: badge ? badge.name : null,
            contact: { name: k.options.order_contact_name, email: k.options.order_contact_email },
            hide_pricing: moduleEnabled(k.company.settings, 'hide_pricing')
        });
    } catch (err) {
        console.error('Kiosk unlock error:', err);
        res.status(500).json({ error: 'Could not check the passcode. Try again.' });
    }
});

/**
 * POST /order/passcode   Body: { current, next }
 *
 * Whoever holds the passcode can change it, with no individual login involved.
 * Changing it needs the current one, so a person at an unlocked screen who has
 * never been told the passcode cannot lock the managers out.
 */
router.post('/order/passcode', async (req, res) => {
    try {
        const k = req.kiosk;
        const next = String(req.body && req.body.next !== undefined ? req.body.next : '').trim();

        const problem = passcodeProblem(next);
        if (problem) return res.status(400).json({ error: problem });

        const check = await checkPasscode(req, res, req.body && req.body.current);
        if (!check.ok) return;

        if (String(req.body.current).trim() === next) {
            return res.status(400).json({ error: 'The new passcode must be different from the current one.' });
        }

        const { error } = await supabaseAdmin.from('kiosk_order_access').upsert({
            company_id: k.company.id,
            passcode_hash: await hashPasscode(next),
            changed_at: new Date().toISOString(),
            changed_by: `Tablet: ${k.device.name}`
        }, { onConflict: 'company_id' });
        if (error) throw error;

        res.json({ message: 'The passcode was changed. Give the new one to the people who place orders.' });
    } catch (err) {
        console.error('Kiosk passcode change error:', err);
        res.status(500).json({ error: 'Could not change the passcode. Try again.' });
    }
});

// ============================================================
// GET /resolve?code=
//
// One endpoint for every scan, so the tablet never has to guess whether it was
// handed a badge or a product.
// ============================================================
router.get('/resolve', async (req, res) => {
    try {
        const k = req.kiosk;
        const raw = text(req.query.code, 128);
        if (!raw) return res.status(400).json({ error: 'Nothing was scanned.' });
        // What the scan was for: taking stock out (the default) or receiving it in.
        const receiving = req.query.mode === 'receive';

        if (looksLikeBadge(raw)) {
            const badge = await findBadge(k.company.id, raw);
            if (!badge) return res.status(404).json({ kind: 'none', error: 'That ID badge is not recognised. See your manager.' });
            return res.json({ kind: 'badge', badge });
        }

        const variants = barcodeVariants(raw);
        let products = [];

        if (variants.length) {
            const { data, error } = await supabaseAdmin
                .from('product_barcodes')
                .select('barcode, products!inner(id, name, sku, brand, unit, is_active, company_id)')
                .in('barcode', variants)
                .eq('products.company_id', k.company.id)
                .eq('products.is_active', true)
                .limit(20);
            if (error) throw error;
            products = dedupe((data || []).map(r => r.products));
        }

        // A shelf label or typed part number works the same as a UPC scan.
        if (products.length === 0) {
            const { data } = await supabaseAdmin
                .from('products')
                .select('id, name, sku, brand, unit, is_active')
                .eq('company_id', k.company.id)
                .eq('is_active', true)
                .ilike('sku', raw.replace(/[%_,()]/g, ''))
                .limit(20);
            products = dedupe(data || []);
        }

        if (products.length === 0) {
            // Kept for the manager to put right. Who scanned it comes from the
            // badge the tablet is working under, looked up here, never trusted as text.
            let actor = null;
            if (req.query.badge) {
                const badge = await findBadge(k.company.id, text(req.query.badge, 40)).catch(() => null);
                if (badge) actor = badge.name;
            }
            const noted = await recordScanException({
                companyId: k.company.id, locationId: k.location.id, raw,
                context: 'kiosk', contextRef: k.device && k.device.id, intended: receiving ? 'receive' : 'consume', actor
            });
            const onMaster = noted && noted.reason === 'not_in_catalog';
            return res.status(404).json({ kind: 'none', code: raw, noted: true,
                error: onMaster
                    ? `${raw} isn’t on this shop’s list yet. It has been noted — your manager can add it from Scan issues in one tap.`
                    : `Nothing matches ${raw}. It has been noted for your manager.` });
        }

        // No prices, no stock levels: the kiosk only needs to know what it is.
        const shape = p => ({ id: p.id, name: p.name, sku: p.sku, brand: p.brand || null, unit: p.unit || null });

        if (products.length > 1) {
            return res.json({ kind: 'choose', code: canonicalBarcode(raw) || raw, products: products.map(shape) });
        }
        res.json({ kind: 'product', code: canonicalBarcode(raw) || raw, product: shape(products[0]) });
    } catch (err) {
        console.error('Kiosk resolve error:', err);
        res.status(500).json({ error: 'Could not look that up. Try again.' });
    }
});

// ============================================================
// POST /scan-out
//
// Body: { session_id (uuid), badge_code?, items: [{ product_id, quantity, scanned_barcode? }] }
//
// session_id makes a retry safe. A tablet that loses Wi-Fi mid-confirm cannot
// know whether its request landed, so it resends with the same session_id; any
// line already posted under it is reported as done and not posted twice.
// ============================================================
router.post('/scan-out', async (req, res) => {
    try {
        const k = req.kiosk;
        const body = req.body || {};

        if (k.device.allow_scan === false) {
            return res.status(403).json({ error: 'Scanning out is switched off on this tablet. Ask your manager.', code: 'scan_off' });
        }

        const sessionId = String(body.session_id || '');
        if (!isValidUUID(sessionId)) return res.status(400).json({ error: 'This scan session is not valid. Start again.' });

        // Who is taking the stock.
        const who = await badgeFrom(req, res);
        if (!who.ok) return;
        const badge = who.badge;

        const basket = readBasket(body.items);
        if (basket.error) return res.status(400).json({ error: basket.error });
        const lines = basket.lines;

        // Anything already posted under this session is a retry.
        const { data: already } = await supabaseAdmin
            .from('stock_movements')
            .select('product_id')
            .eq('company_id', k.company.id)
            .eq('source_doc_id', sessionId);
        const done = new Set((already || []).map(r => r.product_id));

        const { levelsFor, maybeDraftReplenishment } = inventoryHelpers();
        const actor = badge ? badge.name : `Kiosk — ${k.device.name}`;
        const results = [];

        for (const line of lines.values()) {
            if (done.has(line.product_id)) {
                results.push({ product_id: line.product_id, ok: true, duplicate: true });
                continue;
            }

            const { data: product } = await supabaseAdmin
                .from('products')
                .select('id, name, sku, price, is_active')
                .eq('id', line.product_id)
                .eq('company_id', k.company.id)
                .maybeSingle();

            if (!product || product.is_active === false) {
                results.push({ product_id: line.product_id, ok: false, error: 'That item is not available to scan out.' });
                continue;
            }

            const level = (await levelsFor(k.company.id, k.location.id, [product.id]))[product.id] || null;
            const onHand = Number(level?.on_hand ?? 0);

            const delta = movementDelta('consume', line.quantity, onHand);
            if (!delta.ok) {
                results.push({ product_id: product.id, name: product.name, sku: product.sku, ok: false, error: delta.error });
                continue;
            }

            if (!k.inventory.allow_negative && onHand + delta.delta < 0) {
                // The item was in hand and scanned, so the count is out. Keep it
                // in Scan issues for the manager, like any other scan that failed.
                const noted = await recordStockShortfall({
                    companyId: k.company.id, locationId: k.location.id, product,
                    scannedBarcode: line.scanned_barcode, qty: Math.abs(delta.delta), onHand,
                    context: 'kiosk', contextRef: k.device && k.device.id, actor: badge ? badge.name : null
                });
                results.push({
                    product_id: product.id, name: product.name, sku: product.sku, ok: false, noted: !!noted,
                    error: noted
                        ? `Only ${onHand} on hand — it has been noted for your manager to check the count.`
                        : `Only ${onHand} on hand — see your manager.`
                });
                continue;
            }

            const { data: movement, error } = await supabaseAdmin
                .from('stock_movements')
                .insert({
                    company_id: k.company.id,
                    location_id: k.location.id,
                    product_id: product.id,
                    qty_change: delta.delta,
                    movement_type: 'consume',
                    reason: 'Scanned out at kiosk',
                    scanned_barcode: line.scanned_barcode,
                    actor_type: 'kiosk',
                    actor_label: actor,
                    source_doc_type: 'kiosk_scan',
                    source_doc_id: sessionId,
                    badge_id: badge ? badge.id : null,
                    kiosk_device_id: k.device.id
                })
                .select('id, qty_change, on_hand_after')
                .single();

            // The same basket arrived twice at once (a double tap, a retry that
            // overlapped the first try). The database allows one posting per
            // basket and product (migration 060), so the second is told it is
            // already done, exactly like a sequential retry.
            if (error && error.code === '23505') {
                results.push({ product_id: product.id, name: product.name, sku: product.sku, ok: true, duplicate: true });
                continue;
            }

            if (error) {
                console.error('Kiosk movement insert failed:', error);
                results.push({ product_id: product.id, name: product.name, sku: product.sku, ok: false, error: 'Could not record this item. Try again.' });
                continue;
            }

            if (k.inventory.auto_draft) {
                await maybeDraftReplenishment({
                    companyId: k.company.id,
                    location: k.location,
                    product,
                    actor,
                    onHand: Number(movement.on_hand_after),
                    level
                });
            }

            results.push({
                product_id: product.id, name: product.name, sku: product.sku,
                ok: true, quantity: line.quantity
            });
        }

        const failed = results.filter(r => !r.ok);
        const posted = results.filter(r => r.ok && !r.duplicate);
        const status = failed.length === 0 ? 201 : (posted.length || results.some(r => r.duplicate)) ? 207 : 409;

        res.status(status).json({
            ok: failed.length === 0,
            message: failed.length === 0
                ? 'Scanned out. Thank you.'
                : `${results.length - failed.length} of ${results.length} items were scanned out.`,
            person: badge ? badge.name : null,
            results
        });
    } catch (err) {
        console.error('Kiosk scan-out error:', err);
        res.status(500).json({ error: 'Could not record that. Nothing was lost on screen — try Confirm again.' });
    }
});

// ============================================================
// RECEIVING (per tablet, off until a manager switches it on)
// ============================================================

function receiveOff(res) {
    return res.status(403).json({ error: 'Receiving is switched off on this tablet. Ask your manager.', code: 'receive_off' });
}

/** An order this tablet may receive: this company's, and for this shop or for no shop in particular. */
function orderIsForThisShop(order, k) {
    return !!order && (!order.location_id || order.location_id === k.location.id);
}

/**
 * GET /receive/orders
 * CHC orders on their way to this tablet's shop that still have something to
 * arrive. No prices: the tablet only needs what is coming and how much.
 */
router.get('/receive/orders', async (req, res) => {
    try {
        const k = req.kiosk;
        if (!receivingOn(k)) return receiveOff(res);
        if (!receiveOrdersOn(k)) return res.json({ orders: [], orders_available: false });

        const all = await receivingHelpers().listReceivable(k.company.id, { locationId: k.location.id, withUnassigned: true });
        const orders = all
            .filter(o => !o.fully_received && !o.closed_short)
            .map(o => ({
                id: o.id, order_number: o.order_number, po_number: o.po_number, status: o.status,
                created_at: o.created_at, line_count: o.line_count,
                ordered_total: o.ordered_total, received_total: o.received_total
            }));
        res.json({ orders, orders_available: true });
    } catch (err) {
        console.error('Kiosk receivable orders error:', err);
        res.status(500).json({ error: 'Could not load the orders. Try again.' });
    }
});

/**
 * GET /receive/orders/:orderId
 * One order's lines: what was ordered, what has arrived, what is still owed.
 */
router.get('/receive/orders/:orderId', async (req, res) => {
    try {
        const k = req.kiosk;
        if (!receivingOn(k)) return receiveOff(res);
        if (!receiveOrdersOn(k)) return res.status(403).json({ error: 'Receiving against orders is not switched on for this shop.' });

        const out = await receivingHelpers().orderDetail(k.company.id, req.params.orderId);
        if (out.status !== 200) return res.status(out.status).json(out.body);
        // Another shop's order is not this tablet's to see.
        if (!orderIsForThisShop(out.order, k)) return res.status(404).json({ error: 'Order not found.' });

        const b = out.body;
        res.json({
            order: { id: b.order.id, order_number: b.order.order_number, po_number: b.order.po_number, status: b.order.status, created_at: b.order.created_at },
            receivable: b.receivable,
            lines: b.lines.map(l => ({
                product_id: l.product_id, sku: l.sku, name: l.name,
                quantity_ordered: l.quantity_ordered, quantity_received: l.quantity_received, remaining: l.remaining
            }))
        });
    } catch (err) {
        console.error('Kiosk order detail error:', err);
        res.status(500).json({ error: 'Could not load that order. Try again.' });
    }
});

/**
 * POST /receive
 * Body: { session_id (uuid), badge_code?, order_id?, items: [{ product_id, quantity, scanned_barcode? }] }
 *
 * With order_id, the basket is received against that CHC order through the
 * store's receiving code, so the order shows what arrived and usage reports do
 * not count the delivery twice. Without one (another supplier, a return from
 * a job), each line is a plain `receive`. Either way every movement names the
 * badge and the tablet. session_id makes a resend after a dropped connection
 * safe: lines already received under it are reported as done, not repeated.
 */
router.post('/receive', async (req, res) => {
    try {
        const k = req.kiosk;
        const body = req.body || {};
        if (!receivingOn(k)) return receiveOff(res);

        const sessionId = String(body.session_id || '');
        if (!isValidUUID(sessionId)) return res.status(400).json({ error: 'This receiving session is not valid. Start again.' });

        const who = await badgeFrom(req, res);
        if (!who.ok) return;
        const badge = who.badge;

        const basket = readBasket(body.items);
        if (basket.error) return res.status(400).json({ error: basket.error });
        const lines = [...basket.lines.values()];

        const { resolveLocation, postOneMovement } = inventoryHelpers();
        // The full row: a shop that only stocks one category keeps that lock here too.
        const location = await resolveLocation(k.company.id, k.location.id);
        if (!location) return res.status(403).json({ error: 'This kiosk’s location is no longer active.' });

        const actor = badge ? badge.name : `Kiosk — ${k.device.name}`;
        const extra = { actor_type: 'kiosk', badge_id: badge ? badge.id : null, kiosk_device_id: k.device.id };
        let results = [];
        let orderNumber = null;

        if (body.order_id) {
            if (!receiveOrdersOn(k)) return res.status(403).json({ error: 'Receiving against orders is not switched on for this shop.' });
            if (!isValidUUID(body.order_id)) return res.status(400).json({ error: 'That order is not valid. Pick it again.' });
            const detail = await receivingHelpers().orderDetail(k.company.id, body.order_id);
            if (detail.status !== 200 || !orderIsForThisShop(detail.order, k)) return res.status(404).json({ error: 'Order not found.' });

            const out = await receivingHelpers().receiveLines({
                companyId: k.company.id, orderId: body.order_id, location, actor,
                settings: k.inventory, lines, postOneMovement, text,
                movementExtra: extra, sessionId
            });
            if (out.status >= 400 && !Array.isArray(out.body.results)) return res.status(out.status).json(out.body);
            orderNumber = out.body.order_number || null;
            results = out.body.results.map(r => ({
                product_id: r.product_id, ok: !!r.ok, duplicate: !!r.duplicate, error: r.ok ? undefined : r.error,
                quantity: r.quantity, not_on_order: !!r.unexpected_item, over_received: !!r.over_received
            }));
        } else {
            // A resend: what this basket already received is done.
            const { data: already } = await supabaseAdmin
                .from('stock_movements').select('product_id')
                .eq('company_id', k.company.id).eq('source_doc_type', 'kiosk_receive').eq('source_doc_id', sessionId);
            const done = new Set((already || []).map(r => r.product_id));

            for (const line of lines) {
                if (done.has(line.product_id)) { results.push({ product_id: line.product_id, ok: true, duplicate: true }); continue; }
                const outcome = await postOneMovement({
                    companyId: k.company.id, location, actor, settings: k.inventory,
                    line: { product_id: line.product_id, movement_type: 'receive', quantity: line.quantity,
                            scanned_barcode: line.scanned_barcode, reason: 'Received at kiosk (not on a CHC order)' },
                    sourceDocType: 'kiosk_receive', sourceDocId: sessionId, extra
                });
                // The same basket arriving twice at once (migration 081's unique index).
                if (!outcome.ok && outcome.code === '23505') { results.push({ product_id: line.product_id, ok: true, duplicate: true }); continue; }
                results.push(outcome.ok
                    ? { product_id: line.product_id, ok: true, quantity: line.quantity }
                    : { product_id: line.product_id, ok: false, error: outcome.error || 'Could not receive this item. Try again.' });
            }
        }

        const failed = results.filter(r => !r.ok);
        const status = failed.length === 0 ? 201 : results.some(r => r.ok) ? 207 : 409;
        const received = results.filter(r => r.ok).length;
        res.status(status).json({
            ok: failed.length === 0,
            message: failed.length === 0
                ? 'Received into stock. Thank you.'
                : `${received} of ${results.length} items were received.`,
            person: badge ? badge.name : null,
            order_number: orderNumber,
            results
        });
    } catch (err) {
        console.error('Kiosk receive error:', err);
        res.status(500).json({ error: 'Could not record that. Nothing was lost on screen — try Receive again.' });
    }
});

module.exports = router;
