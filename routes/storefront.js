const express = require('express');
const { supabaseAdmin } = require('../utils/supabase');
const { requireCompanyAuth } = require('../middleware/auth');
const { stripHtml, sanitizeObject, isValidUUID } = require('../utils/sanitize');
const { searchTerm } = require('../utils/search-term');
const { sendOrderNotification, sendOrderNoteAdded, sendContactNote } = require('../utils/email');
const { resolveOrderPo, poSettings, formatPo } = require('../utils/po');
const { taxSettings, computeTax } = require('../utils/tax');
const { clientSettings } = require('../utils/billing');
const { resolveFees, loadFeeRules, groupIdForUser, publicRulesFor, feeLinesOf } = require('../utils/fee-rules');
const { rebateReportFor } = require('../utils/rebates');
const { splitReportFor, stripDollars } = require('../utils/report-groups');
const { normalizeOptions: acctOptions, accountingExportFor } = require('../utils/accounting-export');
const { paymentsEnabled, publicPaymentConfig, getStripe } = require('../utils/payments');
const { barcodeVariants, canonicalBarcode } = require('../utils/inventory');
const { resolveOrderRecipients, validEmails } = require('../utils/recipients');
const { forStep } = require('../utils/staff-email-prefs');

// Where every "Contact CHC" message is emailed (comma-separated list allowed).
const CONTACT_NOTES_INBOX = validEmails(String(process.env.CONTACT_NOTES_TO || 'info@chcpaint.com').split(','));
const { hidePricingEnabled, stripOrderPricing } = require('../utils/pricing-visibility');
const { labelFor } = require('../utils/order-status');
const { resolveOrderingUser } = require('../utils/people-activity');
const { moduleEnabled } = require('../utils/modules');
const orderingRules = require('../utils/ordering-rules');
const { lineFor, orFilterFor, brandOptions } = require('../utils/product-lines');

const router = express.Router();

const FILTER_PAGE = 1000;
const FILTER_MAX_PAGES = 50;

/**
 * brand / category / name / sku of every active item of a company, read a page at a
 * time (the database returns at most 1,000 rows per request).
 */
async function allProductFilterRows(companyId) {
    const rows = [];
    for (let page = 0; page < FILTER_MAX_PAGES; page++) {
        const { data, error } = await supabaseAdmin
            .from('products')
            .select('brand, category, name, sku')
            .eq('company_id', companyId)
            .eq('is_active', true)
            .order('id')
            .range(page * FILTER_PAGE, page * FILTER_PAGE + FILTER_PAGE - 1);
        if (error) throw error;
        const batch = data || [];
        rows.push(...batch);
        if (batch.length < FILTER_PAGE) break;
    }
    return rows;
}

/** Postgres "undefined_column" -- a column from a migration that has not been run yet. */
function isMissingColumn(err) {
    return Boolean(err) && (err.code === '42703' || /column .* does not exist|could not find the .* column/i.test(String(err.message || '')));
}

/**
 * Apply this company's pricing-visibility setting and the distributor's
 * status labels to a list of orders headed to the customer-facing storefront.
 * One settings read for the whole list rather than per order.
 */
async function withCustomerVisibility(req, orders) {
    const list = orders || [];
    if (!list.length) return list;
    const { data: company } = await supabaseAdmin
        .from('companies').select('settings').eq('id', req.company.id).maybeSingle();
    const hide = hidePricingEnabled(company?.settings);
    const distributorSettings = req.distributor ? req.distributor.settings : null;
    return list.map(o => {
        const withLabel = { ...o, status_label: labelFor(o.status, o.is_partial_shipment, distributorSettings) };
        return hide ? stripOrderPricing(withLabel) : withLabel;
    });
}

/**
 * GET /api/store/platform-logo
 * Public - get the CHC master logo URL from Supabase Storage
 */
router.get('/platform-logo', async (req, res) => {
    try {
        const { data: files } = await supabaseAdmin.storage
            .from('company-logos')
            .list('platform', { limit: 1, search: 'master-logo' });

        if (files && files.length > 0) {
            const { data: urlData } = supabaseAdmin.storage
                .from('company-logos')
                .getPublicUrl('platform/master-logo.png');
            return res.json({ url: urlData.publicUrl });
        }

        // Fallback to local asset
        res.json({ url: '/assets/chc-logo.png' });
    } catch (err) {
        console.error('Platform logo error:', err);
        res.json({ url: '/assets/chc-logo.png' });
    }
});

/**
 * GET /api/store/:slug/info
 * Public - get company info for login page (name, logo)
 */
router.get('/:slug/info', async (req, res) => {
    try {
        let query = supabaseAdmin
            .from('companies')
            .select('id, name, slug, logo_url, settings')
            .eq('slug', req.params.slug)
            .eq('is_active', true);
        if (req.distributor) query = query.eq('distributor_id', req.distributor.id);
        const { data: company, error } = await query.single();

        if (error || !company) {
            return res.status(404).json({ error: 'Company not found.' });
        }

        // Who supplies this shop: shown in labels such as "Contact CHC", so a
        // licensed distributor's shops see their own distributor's name.
        const d = req.distributor || null;
        res.json({
            company: { ...company, settings: clientSettings(company.settings) },
            distributor: d ? { name: d.name, short_name: d.short_name || null, support_email: d.support_email || null } : null
        });
    } catch (err) {
        console.error('Company info error:', err);
        res.status(500).json({ error: 'Failed to load company info.' });
    }
});


/**
 * GET /api/store/:slug/products
 * Get product catalog for authenticated company
 */
router.get('/:slug/products', requireCompanyAuth, async (req, res) => {
    try {
        const companyId = req.company.id;
        const { brand, category, search, location_id, page = 1, limit = 100 } = req.query;

        // Location-based category lockdown (e.g., Nova Scotia shops -> Equipment/Booth only)
        let effectiveCategory = category;
        let lockedCategory = null;
        if (location_id && isValidUUID(location_id)) {
            const { data: loc } = await supabaseAdmin
                .from('company_locations')
                .select('restrict_to_category')
                .eq('id', location_id).eq('company_id', companyId).single();
            if (loc && loc.restrict_to_category) { lockedCategory = loc.restrict_to_category; effectiveCategory = loc.restrict_to_category; }
        }

        let query = supabaseAdmin
            .from('products')
            .select('*', { count: 'exact' })
            .eq('company_id', companyId)
            .eq('is_active', true)
            .order('brand')
            .order('sort_order')
            .order('name');

        // EHP / OneChoice / Shopline are product lines, not always brands: choosing one
        // shows every item in the line whatever brand it is filed under.
        const line = brand ? lineFor(brand) : null;
        if (line) query = query.or(orFilterFor(line));
        else if (brand) query = query.eq('brand', brand);
        if (effectiveCategory) query = query.eq('category', effectiveCategory);
        const term = searchTerm(search);
        if (term) query = query.or(`name.ilike.%${term}%,sku.ilike.%${term}%,brand.ilike.%${term}%`);

        // Pagination
        const offset = (parseInt(page) - 1) * parseInt(limit);
        query = query.range(offset, offset + parseInt(limit) - 1);

        const { data: products, error, count } = await query;

        if (error) {
            console.error('Products fetch error:', error);
            return res.status(500).json({ error: 'Failed to load products.' });
        }

        // Brands and categories for the filters. A single select stops at the database's
        // row cap (1,000), which silently dropped every brand late in the alphabet once a
        // catalogue grew, so read the whole catalogue a page at a time.
        const filterRows = await allProductFilterRows(companyId);
        const uniqueBrands = brandOptions(filterRows);
        const uniqueCategories = [...new Set(filterRows.map(r => r.category).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

        res.json({
            products,
            total: count,
            page: parseInt(page),
            limit: parseInt(limit),
            locked_category: lockedCategory,
            filters: {
                brands: uniqueBrands,
                categories: lockedCategory ? [lockedCategory] : uniqueCategories
            }
        });

    } catch (err) {
        console.error('Products error:', err);
        res.status(500).json({ error: 'Failed to load products.' });
    }
});

/**
 * GET /api/store/:slug/products/lookup?code=&location_id=
 *
 * Scan a barcode (or type a part number) straight into the cart, the same way
 * refinishAI Inventory looks a code up against a shelf — but this is ordering,
 * not stock, so it exists whether or not that module is on. A UPC/EAN checks
 * against product_barcodes first; failing that, the code is tried as a SKU, so
 * a keyboard-wedge scan of a shelf label works the same as scanning the item
 * itself. The same location category-lock that narrows browsing narrows a scan
 * too — a Nova Scotia branch cannot order paint by scanning it any more than it
 * can order it by clicking it.
 */
router.get('/:slug/products/lookup', requireCompanyAuth, async (req, res) => {
    try {
        const companyId = req.company.id;

        let restrictCategory = null;
        if (req.query.location_id && isValidUUID(req.query.location_id)) {
            const { data: loc } = await supabaseAdmin
                .from('company_locations')
                .select('restrict_to_category')
                .eq('id', req.query.location_id).eq('company_id', companyId).maybeSingle();
            if (loc && loc.restrict_to_category) restrictCategory = loc.restrict_to_category;
        }

        const raw = String(req.query.code || '').trim().slice(0, 128);
        if (!raw) return res.status(400).json({ error: 'No code supplied.' });

        const variants = barcodeVariants(raw);
        let products = [];
        let matchedBy = 'barcode';

        if (variants.length) {
            const { data, error } = await supabaseAdmin
                .from('product_barcodes')
                .select('barcode, symbology, products!inner(*)')
                .in('barcode', variants)
                .eq('products.company_id', companyId)
                .eq('products.is_active', true)
                .limit(20);
            if (error) throw error;
            products = dedupeStoreProducts((data || []).map(r => r.products));
        }

        if (products.length === 0) {
            matchedBy = 'sku';
            const { data } = await supabaseAdmin
                .from('products')
                .select('*')
                .eq('company_id', companyId)
                .eq('is_active', true)
                .ilike('sku', raw)
                .limit(20);
            products = dedupeStoreProducts(data || []);
        }

        if (restrictCategory) {
            products = products.filter(p => (p.category || '') === restrictCategory);
        }

        if (products.length === 0) {
            return res.status(404).json({
                error: restrictCategory
                    ? `No product matches that code in ${restrictCategory}.`
                    : 'No product matches that code.',
                code: raw,
                canonical: canonicalBarcode(raw)
            });
        }

        if (products.length > 1) {
            return res.status(300).json({
                ambiguous: true,
                message: 'More than one item shares this code — choose the one you are holding.',
                code: raw,
                matched_by: matchedBy,
                candidates: products
            });
        }

        res.json({ code: raw, matched_by: matchedBy, product: products[0] });
    } catch (err) {
        console.error('Storefront lookup error:', err);
        res.status(500).json({ error: 'Failed to look up that code.' });
    }
});

function dedupeStoreProducts(list) {
    const seen = new Map();
    for (const p of list) {
        if (p && p.id && !seen.has(p.id)) seen.set(p.id, p);
    }
    return [...seen.values()];
}

/**
 * GET /api/store/:slug/promotions
 * Get active promotions (global + company-specific)
 */
router.get('/:slug/promotions', requireCompanyAuth, async (req, res) => {
    try {
        const companyId = req.company.id;
        if (!isValidUUID(companyId)) {
            return res.status(400).json({ error: 'Invalid company identifier.' });
        }
        const now = new Date().toISOString();

        // image_url arrives with migration 048. Until it has been run the column does
        // not exist, and asking for it would blank the whole Promotions tab, so
        // fall back to the same query without it.
        const promoSelect = (withImage) => `
                id, promo_price, promo_label, description, starts_at, ends_at, company_id${withImage ? ', image_url' : ''},
                products (id, brand, name, sku, description, price, previous_price, case_qty, unit, image_url, category)
            `;
        const fetchPromos = async (scope) => {
            for (const withImage of [true, false]) {
                let q = supabaseAdmin.from('promotions').select(promoSelect(withImage))
                    .eq('is_active', true).lte('starts_at', now).gte('ends_at', now);
                q = scope === 'company' ? q.eq('company_id', companyId) : q.is('company_id', null);
                const { data, error: qErr } = await q;
                if (!qErr) return data || [];
                if (!withImage || !/image_url/i.test(qErr.message || '')) { console.error('Promotions fetch error:', qErr); return []; }
            }
            return [];
        };
        const companyPromos = await fetchPromos('company');
        // Global promotions are fetched separately (avoids .or() interpolation)
        const globalPromos = await fetchPromos('global');

        const promotions = [...(companyPromos || []), ...(globalPromos || [])];
        const error = null;

        if (error) {
            console.error('Promotions fetch error:', error);
            return res.status(500).json({ error: 'Failed to load promotions.' });
        }

        // Tag each promotion as global or company-specific
        const tagged = (promotions || []).map(p => ({
            ...p,
            is_global: p.company_id === null,
            savings: p.products ? (p.products.price - p.promo_price).toFixed(2) : '0.00',
            savings_pct: p.products ? Math.round((1 - p.promo_price / p.products.price) * 100) : 0
        }));

        res.json({ promotions: tagged });

    } catch (err) {
        console.error('Promotions error:', err);
        res.status(500).json({ error: 'Failed to load promotions.' });
    }
});

/**
 * GET /api/store/:slug/locations
 * Get company locations for order form dropdown
 */
router.get('/:slug/locations', requireCompanyAuth, async (req, res) => {
    try {
        // orderer_names arrives with migration 046. Until that has been run, the
        // column does not exist and asking for it would break sign-in for every
        // shop, so fall back to the list without it.
        const listLocations = (cols) => supabaseAdmin
            .from('company_locations')
            .select(cols)
            .eq('company_id', req.company.id)
            .eq('is_active', true)
            .order('sort_order')
            .order('city')
            .order('name');
        let { data, error } = await listLocations('id, name, city, address, province, restrict_to_category, orderer_names');
        if (error && isMissingColumn(error)) {
            ({ data, error } = await listLocations('id, name, city, address, province, restrict_to_category'));
        }

        if (error) throw error;
        res.json({ locations: data || [] });
    } catch (err) {
        console.error('[Locations API] Error:', err);
        res.status(500).json({ error: 'Failed to load locations.' });
    }
});

// ------------------------------------------------------------
// Cart
//
// One cart per SHOP (company_id + location_id) -- see
// migrations/076_cart_per_shop.sql. It used to be one per company (043),
// which for a customer with many shops on one shared access code meant every
// shop read and checked out the same cart. People at the same shop still
// share one cart. Only product_id and quantity are stored; the client
// re-prices each line, and checkout re-prices everything on the server.
// ------------------------------------------------------------

/**
 * Which shop's cart this request is about.
 *   - a login tied to one shop: always that shop, whatever the request says
 *   - otherwise: the shop chosen at sign-in, sent as X-Location-Id (or
 *     ?location_id), which must be an active shop of this company
 * Returns the id, or null after replying 400.
 */
async function cartShop(req, res) {
    const own = req.companyUser && req.companyUser.location_id;
    const asked = own || req.get('x-location-id') || (req.query && req.query.location_id) || null;
    if (!asked || !isValidUUID(String(asked))) {
        res.status(400).json({ error: 'Choose your shop first: sign out and sign back in, then pick your location.', code: 'cart_needs_location' });
        return null;
    }
    const { data: loc } = await supabaseAdmin.from('company_locations')
        .select('id, is_active').eq('id', String(asked)).eq('company_id', req.company.id).maybeSingle();
    if (!loc || loc.is_active === false) {
        res.status(400).json({ error: 'That shop is not on this account. Sign out and sign back in, then pick your location.', code: 'cart_needs_location' });
        return null;
    }
    return loc.id;
}

/**
 * GET /api/store/:slug/cart
 */
router.get('/:slug/cart', requireCompanyAuth, async (req, res) => {
    try {
        const shop = await cartShop(req, res);
        if (!shop) return;
        // Product fields come back joined, not just product_id -- the
        // storefront's product list is paginated/filtered, so a cart line
        // for a product that is not on the currently loaded page would
        // otherwise have nothing to display itself with.
        const { data, error } = await supabaseAdmin
            .from('cart_items')
            .select('product_id, quantity, added_by_name, updated_at, products(name, brand, sku, price, price_on_request)')
            .eq('company_id', req.company.id)
            .eq('location_id', shop)
            .order('created_at', { ascending: true });
        if (error) throw error;

        const items = (data || [])
            // A product deleted after being carted leaves an orphaned line --
            // drop it rather than show a blank row the customer can't act on.
            .filter(i => i.products)
            .map(i => ({
                product_id: i.product_id,
                quantity: i.quantity,
                added_by_name: i.added_by_name,
                updated_at: i.updated_at,
                name: i.products.name,
                brand: i.products.brand,
                sku: i.products.sku,
                price: i.products.price,
                price_on_request: i.products.price_on_request === true
            }));
        res.json({ items, location_id: shop });
    } catch (err) {
        console.error('[Storefront] GET cart failed:', err);
        res.status(500).json({ error: 'Could not load your cart.' });
    }
});

/**
 * POST /api/store/:slug/cart/items
 * "Add to cart" (a product click) and "scan to cart" both land here: bump
 * an existing line's quantity by one, or start a new line at one.
 */
router.post('/:slug/cart/items', requireCompanyAuth, async (req, res) => {
    try {
        const { product_id } = sanitizeObject(req.body);
        if (!product_id || !isValidUUID(product_id)) {
            return res.status(400).json({ error: 'Invalid product.' });
        }
        const shop = await cartShop(req, res);
        if (!shop) return;

        const { data: product } = await supabaseAdmin
            .from('products').select('id').eq('id', product_id).eq('company_id', req.company.id).maybeSingle();
        if (!product) return res.status(404).json({ error: 'Product not found for this account.' });

        const addedByName = req.companyUser ? req.companyUser.name : null;
        const addedByUserId = req.companyUser ? req.companyUser.id : null;

        const { data: existing } = await supabaseAdmin
            .from('cart_items').select('id, quantity')
            .eq('company_id', req.company.id).eq('location_id', shop).eq('product_id', product_id).maybeSingle();

        let row, error;
        if (existing) {
            ({ data: row, error } = await supabaseAdmin
                .from('cart_items')
                .update({
                    quantity: Math.min(existing.quantity + 1, 9999),
                    added_by_user_id: addedByUserId, added_by_name: addedByName,
                    updated_at: new Date().toISOString()
                })
                .eq('id', existing.id)
                .select('product_id, quantity, added_by_name, updated_at')
                .single());
        } else {
            ({ data: row, error } = await supabaseAdmin
                .from('cart_items')
                .insert({
                    company_id: req.company.id, location_id: shop, product_id, quantity: 1,
                    added_by_user_id: addedByUserId, added_by_name: addedByName
                })
                .select('product_id, quantity, added_by_name, updated_at')
                .single());
        }
        if (error) throw error;
        res.json({ item: row });
    } catch (err) {
        console.error('[Storefront] POST cart item failed:', err);
        res.status(500).json({ error: 'Could not add item to cart.' });
    }
});

/**
 * PUT /api/store/:slug/cart/items/:productId
 * Set a line to an exact quantity -- the +/- stepper. Zero or less removes
 * the line, same as it always meant when the cart lived in the browser.
 */
router.put('/:slug/cart/items/:productId', requireCompanyAuth, async (req, res) => {
    try {
        const { productId } = req.params;
        if (!isValidUUID(productId)) return res.status(400).json({ error: 'Invalid product.' });
        const quantity = parseInt(sanitizeObject(req.body).quantity, 10);
        const shop = await cartShop(req, res);
        if (!shop) return;

        if (!Number.isFinite(quantity) || quantity <= 0) {
            const { error } = await supabaseAdmin
                .from('cart_items').delete().eq('company_id', req.company.id).eq('location_id', shop).eq('product_id', productId);
            if (error) throw error;
            return res.json({ removed: true });
        }
        if (quantity > 9999) return res.status(400).json({ error: 'Quantities must be 9999 or fewer.' });

        const { data: product } = await supabaseAdmin
            .from('products').select('id').eq('id', productId).eq('company_id', req.company.id).maybeSingle();
        if (!product) return res.status(404).json({ error: 'Product not found for this account.' });

        const addedByName = req.companyUser ? req.companyUser.name : null;
        const addedByUserId = req.companyUser ? req.companyUser.id : null;

        const { data: existing } = await supabaseAdmin
            .from('cart_items').select('id')
            .eq('company_id', req.company.id).eq('location_id', shop).eq('product_id', productId).maybeSingle();
        const patch = { quantity, added_by_user_id: addedByUserId, added_by_name: addedByName, updated_at: new Date().toISOString() };
        const { data: row, error } = existing
            ? await supabaseAdmin.from('cart_items').update(patch).eq('id', existing.id)
                .select('product_id, quantity, added_by_name, updated_at').single()
            : await supabaseAdmin.from('cart_items').insert({ company_id: req.company.id, location_id: shop, product_id: productId, ...patch })
                .select('product_id, quantity, added_by_name, updated_at').single();
        if (error) throw error;
        res.json({ item: row });
    } catch (err) {
        console.error('[Storefront] PUT cart item failed:', err);
        res.status(500).json({ error: 'Could not update your cart.' });
    }
});

/**
 * DELETE /api/store/:slug/cart/items/:productId
 * One-click removal -- the trash icon.
 */
router.delete('/:slug/cart/items/:productId', requireCompanyAuth, async (req, res) => {
    try {
        const { productId } = req.params;
        if (!isValidUUID(productId)) return res.status(400).json({ error: 'Invalid product.' });
        const shop = await cartShop(req, res);
        if (!shop) return;
        const { error } = await supabaseAdmin
            .from('cart_items').delete().eq('company_id', req.company.id).eq('location_id', shop).eq('product_id', productId);
        if (error) throw error;
        res.json({ removed: true });
    } catch (err) {
        console.error('[Storefront] DELETE cart item failed:', err);
        res.status(500).json({ error: 'Could not remove that item.' });
    }
});

/**
 * DELETE /api/store/:slug/cart
 * Clears this shop's cart (after a successful order) or, with a
 * `product_ids` array, just the selected lines (the bulk "Delete
 * Selected" action). Never touches another shop's cart.
 */
router.delete('/:slug/cart', requireCompanyAuth, async (req, res) => {
    try {
        const { product_ids } = sanitizeObject(req.body || {});
        const shop = await cartShop(req, res);
        if (!shop) return;
        let query = supabaseAdmin.from('cart_items').delete().eq('company_id', req.company.id).eq('location_id', shop);
        if (Array.isArray(product_ids) && product_ids.length) {
            const validIds = product_ids.filter(isValidUUID);
            if (!validIds.length) return res.status(400).json({ error: 'No valid product ids given.' });
            query = query.in('product_id', validIds);
        }
        const { error } = await query;
        if (error) throw error;
        res.json({ cleared: true });
    } catch (err) {
        console.error('[Storefront] DELETE cart failed:', err);
        res.status(500).json({ error: 'Could not clear your cart.' });
    }
});

/**
 * POST /api/store/:slug/orders
 * Submit a new order
 */
/**
 * POST /api/store/:slug/track
 * Lightweight, anonymous usage logging (visit / login / enter-store). Never blocks the store.
 */
router.post('/:slug/track', async (req, res) => {
    try {
        const { event, location_id, session_id } = req.body || {};
        const ev = ['visit', 'login', 'enter'].includes(event) ? event : 'visit';
        let trackQuery = supabaseAdmin.from('companies').select('id').eq('slug', req.params.slug);
        if (req.distributor) trackQuery = trackQuery.eq('distributor_id', req.distributor.id);
        const { data: company } = await trackQuery.single();
        if (!company) return res.json({ ok: true });
        await supabaseAdmin.from('console_visits').insert({
            company_id: company.id,
            slug: req.params.slug,
            event: ev,
            location_id: (location_id && isValidUUID(location_id)) ? location_id : null,
            session_id: (session_id || '').toString().slice(0, 64),
            ip: (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim().slice(0, 64),
            user_agent: (req.headers['user-agent'] || '').toString().slice(0, 300)
        });
        res.json({ ok: true });
    } catch (e) { res.json({ ok: true }); }
});

/**
 * Place one order. The body of POST /:slug/orders, as a function so the same
 * rules, prices, PO, tax and fees apply when a manager later releases an order
 * that was waiting for approval (routes/ordering-rules-store.js).
 *
 *   opts.approval  the order is already approved (release): skip the rule check
 *   opts.preview   price and check it, but place nothing (the release screen)
 *
 * Returns { status, body } for the caller to send.
 */
async function placeOrder(req, body, opts = {}) {
    const reply = (status, payload) => ({ status, body: payload });
    try {
        const companyId = req.company.id;
        let {
            contact_name, contact_email, contact_phone,
            po_number, location, location_id, items, notes
        } = sanitizeObject(body);

        // An individual login owns its order. Who placed it comes from the
        // database, not the form: a person cannot order as someone else, a
        // deactivated person is stopped immediately (their 24-hour token would
        // otherwise keep working), and the order freezes the name, email and
        // group they have right now so the history survives later changes.
        let orderer = null;
        if (req.companyUser) {
            const who = await resolveOrderingUser(companyId, req.companyUser);
            if (!who.ok) return reply(who.status, { error: who.error });
            orderer = who.user;
            contact_name = orderer.name;
            contact_email = orderer.email;
            // A person locked to one shop orders for that shop only. The shared
            // access code carries no location, so it is untouched by this.
            if (req.companyUser.location_id) {
                if (location_id && location_id !== req.companyUser.location_id) {
                    return reply(403, { error: 'You can only place orders for your own location.' });
                }
                location_id = req.companyUser.location_id;
            }
        }

        // Validate required fields
        if (!contact_name || !contact_email || !items || !Array.isArray(items) || items.length === 0) {
            return reply(400, { error: 'Contact name, email, and at least one item are required.' });
        }

        // How the PO is handled is a per-company choice. Until this existed the
        // field was mandatory for everybody, which is why a shop with no
        // purchase-order system ended up typing the same number every time.
        const { data: poCompany } = await supabaseAdmin
            .from('companies').select('settings').eq('id', companyId).maybeSingle();

        // A company that tracks who orders (People & activity) orders as
        // individuals only. A session opened with the shared access code before
        // that was switched on must not keep placing unattributed orders. The
        // stock-room tablet names its person by their ID badge, carried in its
        // signed order session (routes/kiosk.js), so its orders are attributed.
        const kioskPerson = req.kioskOrder && req.kioskOrder.badge_name ? req.kioskOrder : null;
        if (!orderer && !kioskPerson && moduleEnabled(poCompany?.settings, 'activity')) {
            return reply(403, {
                error: 'Orders for this account are placed by signed-in people. Please sign out and sign in with your own email and password.',
                individual_login_required: true
            });
        }

        // With a "no PO under $X" threshold the answer depends on the order's value,
        // which is only known once the lines are priced below, so the decision waits for
        // that. Without one it is made here, exactly as it always was.
        const poThreshold = poSettings(poCompany?.settings).optional_below;
        let poDecision = null;
        if (poThreshold === null) {
            poDecision = resolveOrderPo(poCompany?.settings, po_number);
            if (!poDecision.ok) {
                return reply(400, { error: poDecision.error });
            }
        }

        if (!isValidUUID(companyId)) {
            return reply(400, { error: 'Invalid company identifier.' });
        }

        // Location is required and must be a real, active location belonging to this company.
        // We resolve the authoritative name from the DB and never trust client-supplied text.
        if (!location_id || !isValidUUID(location_id)) {
            return reply(400, { error: 'Please select your location before submitting your order.' });
        }
        const lookupLocation = (cols) => supabaseAdmin
            .from('company_locations')
            .select(cols)
            .eq('id', location_id)
            .eq('company_id', companyId)
            .eq('is_active', true)
            .single();
        let { data: locationRow, error: locationLookupError } =
            await lookupLocation('id, name, supplier_branch_id, restrict_to_category, notify_emails, orderer_names');
        if (locationLookupError && isMissingColumn(locationLookupError)) {
            // Migration 046 not applied yet: carry on without the orderer list.
            ({ data: locationRow, error: locationLookupError } =
                await lookupLocation('id, name, supplier_branch_id, restrict_to_category, notify_emails'));
        }
        if (locationLookupError || !locationRow) {
            return reply(400, { error: 'Selected location is not valid for this account.' });
        }
        const resolvedLocationName = locationRow.name;

        // A shop with a fixed list of orderers (company_locations.orderer_names)
        // must order as one of them. The drop-down is a convenience; THIS is the
        // rule, so a hand-built request cannot put any other name on the order.
        // Individual logins are exempt: their name comes from their account.
        if (!orderer) {
            const allowed = Array.isArray(locationRow.orderer_names)
                ? locationRow.orderer_names.map(n => String(n || '').trim()).filter(Boolean) : [];
            if (allowed.length) {
                const wanted = String(contact_name || '').trim().toLowerCase();
                const match = allowed.find(n => n.toLowerCase() === wanted);
                if (!match) {
                    return reply(400, { error: 'Please choose who is ordering from the list.' });
                }
                contact_name = match;
            }
        }

        // Validate item quantities
        for (const item of items) {
            const qty = parseInt(item.quantity);
            if (!item.product_id || !isValidUUID(item.product_id) || !qty || qty < 1 || qty > 9999) {
                return reply(400, { error: 'Invalid product or quantity. Quantities must be between 1 and 9999.' });
            }
        }

        // Validate and calculate totals from server-side prices
        const productIds = items.map(i => i.product_id);
        const { data: products } = await supabaseAdmin
            .from('products')
            .select('id, name, sku, price, case_qty, category, brand, price_on_request')
            .eq('company_id', companyId)
            .in('id', productIds);

        if (!products || products.length !== productIds.length) {
            return reply(400, { error: 'One or more products not found.' });
        }

        // Enforce location category lockdown at order time (defense in depth)
        if (locationRow.restrict_to_category) {
            const offItem = products.find(p => (p.category || '') !== locationRow.restrict_to_category);
            if (offItem) {
                return reply(400, { error: `This location can only order ${locationRow.restrict_to_category} items. Please remove other items from your cart.` });
            }
        }

        // Check for active promotions on these products (separate queries to avoid .or() injection)
        const now = new Date().toISOString();
        const { data: companyOrderPromos } = await supabaseAdmin
            .from('promotions')
            .select('product_id, promo_price')
            .eq('company_id', companyId)
            .eq('is_active', true)
            .lte('starts_at', now)
            .gte('ends_at', now)
            .in('product_id', productIds);

        const { data: globalOrderPromos } = await supabaseAdmin
            .from('promotions')
            .select('product_id, promo_price')
            .is('company_id', null)
            .eq('is_active', true)
            .lte('starts_at', now)
            .gte('ends_at', now)
            .in('product_id', productIds);

        const promoMap = {};
        // Global promos first, then company-specific (company overrides global)
        (globalOrderPromos || []).forEach(p => { promoMap[p.product_id] = p.promo_price; });
        (companyOrderPromos || []).forEach(p => { promoMap[p.product_id] = p.promo_price; });

        const productMap = {};
        products.forEach(p => { productMap[p.id] = p; });

        // Build verified line items with server-side pricing
        let subtotal = 0;
        const verifiedItems = items.map(item => {
            const product = productMap[item.product_id];
            const qty = parseInt(item.quantity) || 1;

            // A price-on-request item is quoted by the branch when the order is
            // picked. It must not be totalled at zero: that would tell the
            // customer the order costs less than it does, and give the branch
            // nothing to notice. It is carried at null with an explicit flag,
            // and the order records that it is not fully priced.
            //
            // A promotion on a quoted item still applies — a real promo price
            // is a real price, and overrides the quote.
            const promoPrice = promoMap[item.product_id];
            const quoted = product.price_on_request === true && promoPrice === undefined;

            const effectivePrice = quoted ? null : (promoPrice || product.price);
            const lineTotal = quoted ? null : effectivePrice * qty;
            if (!quoted) subtotal += lineTotal;

            return {
                product_id: product.id,
                name: product.name,
                sku: product.sku,
                // Frozen so a rebate on a category or brand still counts this line
                // the way it was filed when it was bought, if the product is edited later.
                brand: product.brand || null,
                category: product.category || null,
                quantity: qty,
                unit_price: effectivePrice,
                was_promo: !!promoPrice,
                price_on_request: quoted,
                subtotal: lineTotal
            };
        });

        // Not stored as its own column: every line already carries the flag, so
        // a separate count would be a second source of truth able to disagree
        // with the lines beneath it. Derived where it is needed instead.
        const quotedItems = verifiedItems.filter(i => i.price_on_request);

        // The PO rule for a company with a "no PO under $X" threshold. Server side, so it
        // cannot be skipped from the browser: the value is the priced subtotal before tax
        // and fees, worked out from the database's prices, never the cart's figures.
        if (!poDecision) {
            poDecision = resolveOrderPo(poCompany?.settings, po_number, {
                subtotal, hasUnpricedLines: quotedItems.length > 0
            });
            if (!poDecision.ok) {
                return reply(400, { error: poDecision.error, ...(poDecision.po_required ? { po_required: true } : {}) });
            }
        }

        // Tax is computed on the priced subtotal only — a price-on-request line
        // has no price yet, so it cannot be taxed yet either. poCompany.settings
        // was already fetched above for the PO decision; reusing it here avoids
        // a second read of the same row for the same request.
        const resolvedTax = taxSettings(poCompany?.settings, req.distributor?.settings);
        const tax = computeTax(subtotal, resolvedTax.rate);

        // Same priced subtotal, same reasoning as tax: a price-on-request
        // line can't push an order over the $300 threshold any more than it
        // can be taxed, because nobody knows its price yet.
        //
        // The company's fee rules (delivery fee, fuel surcharge) decide what is charged. A company
        // with no rules keeps the old $10-under-$300 setting. A rule can be limited to user groups;
        // the shared access code has no group, so group rules never match it.
        const fees = resolveFees({
            subtotal,
            rules: await loadFeeRules(supabaseAdmin, companyId),
            settings: poCompany?.settings,
            groupId: orderer ? orderer.group_id || null : null
        });
        const deliveryFee = fees.delivery_fee;
        const total = Math.round((subtotal + tax + fees.total) * 100) / 100;

        // ------------------------------------------------------------------
        // Ordering rules (migration 071): order limit, stock limit, orders on
        // hold, items that need a manager. Checked here, after the order is
        // priced from the database and before anything is allocated or sent,
        // so no screen, kiosk or hand-built request can skip it.
        //
        // An order that trips a rule goes ahead only with a manager's approval:
        // an approval passcode typed now, an owner's own login, or a manager
        // releasing it later (opts.approval). Otherwise it is either saved as
        // "waiting for approval" (hold_for_approval) or handed back so the
        // screen can show the order, its total and why, and ask.
        // ------------------------------------------------------------------
        let approval = null;
        const ruleCheck = await orderingRules.checkOrder(companyId, locationRow.id, { subtotal, lines: verifiedItems });
        const summary = () => ({
            location: { id: locationRow.id, name: resolvedLocationName },
            items: verifiedItems.map(i => ({ product_id: i.product_id, name: i.name, sku: i.sku, quantity: i.quantity,
                unit_price: i.unit_price, subtotal: i.subtotal, price_on_request: i.price_on_request })),
            subtotal: Math.round(subtotal * 100) / 100, tax, fee_lines: fees.lines, total,
            unpriced_items: quotedItems.length
        });

        if (opts.preview) {
            return reply(200, { preview: { ...summary(), reasons: ruleCheck.reasons, stock: ruleCheck.stock } });
        }

        if (ruleCheck.reasons.length) {
            const reasons = ruleCheck.reasons;
            const at = new Date().toISOString();
            if (opts.approval) {
                approval = { ...opts.approval, reasons, approved_at: at };
            } else if (req.companyUser && req.companyUser.role === 'owner') {
                approval = { via: 'owner', approved_by: orderer ? orderer.name : (req.companyUser.name || 'Owner'), reasons, approved_at: at };
            } else if (body && body.approval_passcode !== undefined && body.approval_passcode !== null && body.approval_passcode !== '') {
                const check = await orderingRules.verifyApprovalPasscode(companyId, locationRow.id, body.approval_passcode);
                if (!check.ok) {
                    return reply(check.status, { error: check.error, approval_required: true, passcode_rejected: true,
                        attempts_left: check.attempts_left, locked_seconds: check.locked_seconds,
                        reasons, order: summary() });
                }
                approval = { via: 'passcode', approved_by: check.passcode.name, passcode_id: check.passcode.id, reasons, approved_at: at };
            } else if (body && body.hold_for_approval === true) {
                // Saved for a manager. Not an order: nothing goes to the
                // distributor, no PO number is used, nothing is reported.
                const { data: held, error: holdError } = await supabaseAdmin.from('order_approvals').insert({
                    company_id: companyId,
                    location_id: locationRow.id,
                    status: 'waiting',
                    request: {
                        contact_name, contact_email, contact_phone: contact_phone || '',
                        po_number: po_number || null, location_id: locationRow.id,
                        notes: notes || '',
                        items: verifiedItems.map(i => ({ product_id: i.product_id, quantity: i.quantity }))
                    },
                    requested_by: req.companyUser ? {
                        id: req.companyUser.id, name: req.companyUser.name || null, email: req.companyUser.email || null,
                        role: req.companyUser.role || null, location_id: req.companyUser.location_id || null
                    } : null,
                    contact_name: stripHtml(contact_name),
                    contact_email: stripHtml(contact_email),
                    items: summary().items,
                    subtotal: Math.round(subtotal * 100) / 100,
                    total,
                    reasons
                }).select('id, status, created_at, subtotal, total').single();
                if (holdError) {
                    console.error('Hold-for-approval insert failed:', holdError.message);
                    return reply(500, { error: 'Could not save the order for approval. Please try again.' });
                }
                return reply(202, {
                    held: true,
                    message: 'Saved for a manager. It goes to CHC once a manager approves it.',
                    approval: { id: held.id, ref: orderingRules.shortRef(held.id), created_at: held.created_at, subtotal: held.subtotal, total: held.total, reasons }
                });
            } else {
                const passcodes = await orderingRules.activePasscodes(companyId, locationRow.id).catch(() => []);
                return reply(409, {
                    approval_required: true,
                    error: 'This order needs a manager’s approval.',
                    reasons,
                    order: summary(),
                    can_hold: true,
                    has_passcodes: passcodes.length > 0
                });
            }
        }

        // ------------------------------------------------------------------
        // Allocate the PO number LAST, immediately before the insert.
        //
        // Deliberately not earlier: every validation above can still reject the
        // order, and a number consumed by an order that was then refused is a
        // gap in the shop's sequence with nothing to explain it. Allocating
        // here means the only way to burn a number is to actually place an
        // order — which is the behaviour a shop expects and can reconcile.
        // ------------------------------------------------------------------
        let finalPo = null;
        let poSource = 'none';

        if (poDecision.action === 'manual') {
            finalPo = poDecision.po_number;
            poSource = 'manual';
        } else if (poDecision.action === 'allocate') {
            const { data: allocated, error: allocError } = await supabaseAdmin
                .rpc('allocate_po_number', { p_company_id: companyId });

            const row = Array.isArray(allocated) ? allocated[0] : allocated;
            if (allocError || !row) {
                // No sequence configured. Refusing is right: silently falling
                // back to a typed PO, or to none, would produce an order whose
                // numbering nobody can account for later.
                console.error('PO allocation failed:', allocError?.message || 'no sequence for company');
                return reply(409, {
                    error: 'Purchase order numbering is not set up for this account yet. Please contact CHC.'
                });
            }

            finalPo = formatPo(row.prefix, row.seq, {
                padWidth: row.pad_width,
                checkDigit: row.use_check_digit
            });
            poSource = 'generated';
        }

        const orderRow = {
                company_id: companyId,
                contact_name: stripHtml(contact_name),
                contact_email: stripHtml(contact_email),
                contact_phone: stripHtml(contact_phone || ''),
                company_name: req.company.name,
                po_number: finalPo,
                po_source: poSource,
                location: resolvedLocationName,
                location_id: locationRow.id,
                // When the customer signed in as an individual, attribute the
                // order to them so the owner can see who placed it.
                placed_by_user_id: req.companyUser ? req.companyUser.id : null,
                items: verifiedItems,
                subtotal,
                tax,
                tax_rate: resolvedTax.rate,
                delivery_fee: deliveryFee,
                fuel_surcharge: fees.fuel_surcharge,
                fee_lines: fees.lines,
                total,
                notes: stripHtml(notes || ''),
                status: 'pending',
                status_history: [{
                    status: 'pending', timestamp: now,
                    note: quotedItems.length
                        ? `Order placed — ${quotedItems.length} item(s) to be priced by the branch`
                        : 'Order placed'
                }]
        };

        // Who placed it, frozen at this moment (see the comment where `orderer`
        // is resolved). Added only for an individual login.
        if (orderer) {
            orderRow.placed_by_name = orderer.name;
            orderRow.placed_by_email = orderer.email;
            orderRow.placed_by_group = orderer.group_name;
        } else if (kioskPerson) {
            // Ordered at the stock-room tablet by the person whose badge opened it.
            orderRow.placed_by_name = kioskPerson.badge_name;
            orderRow.placed_by_group = kioskPerson.device_name ? `Kiosk: ${kioskPerson.device_name}` : 'Kiosk';
        }

        // How a rule-tripping order was approved, kept on the order itself.
        if (approval) {
            orderRow.approval = approval;
            orderRow.status_history[0].note += ` — approved by ${approval.approved_by}`;
        }

        let { data: order, error } = await supabaseAdmin.from('orders').insert(orderRow).select().single();

        // Migration 071 adds orders.approval. Without it, place the order and
        // keep the approval in the status history line above.
        if (error && /approval/i.test(error.message || '') && orderRow.approval) {
            console.error('Order placed without its approval record -- apply migration 071:', error.message);
            delete orderRow.approval;
            ({ data: order, error } = await supabaseAdmin.from('orders').insert(orderRow).select().single());
        }

        // Migration 047 adds fuel_surcharge and fee_lines. Until it has been applied, place the
        // order without them (the delivery fee column still carries any delivery fee) rather than refuse it.
        if (error && /fuel_surcharge|fee_lines/i.test(error.message || '')) {
            console.error('Order placed without itemised fees -- apply migration 047:', error.message);
            delete orderRow.fuel_surcharge; delete orderRow.fee_lines;
            ({ data: order, error } = await supabaseAdmin.from('orders').insert(orderRow).select().single());
        }

        // Migration 045 adds those three columns. If it has not been applied to
        // this database yet, place the order without them rather than refuse it
        // -- the person is still recorded in placed_by_user_id.
        if (error && orderer && /placed_by_(name|email|group)/i.test(error.message || '')) {
            console.error('Order placed without the frozen orderer fields -- apply migration 045:', error.message);
            delete orderRow.placed_by_name; delete orderRow.placed_by_email; delete orderRow.placed_by_group;
            ({ data: order, error } = await supabaseAdmin.from('orders').insert(orderRow).select().single());
        }

        if (error) {
            // 23505 on the PO index means this number has been used before by
            // this company. That is the constraint doing its job — the whole
            // point of the feature — so it deserves a message the shop can act
            // on rather than a generic failure.
            if (error.code === '23505' && /po/i.test(error.message || '')) {
                return reply(409, {
                    error: poSource === 'generated'
                        ? 'That purchase order number has already been used. Please try again.'
                        : `Purchase order ${finalPo} has already been used on another order. Please use a different number.`,
                    po_number: finalPo,
                    field: 'po_number'
                });
            }
            console.error('Order insert error:', error);
            return reply(500, { error: 'Failed to submit order.' });
        }

        // Send email notification (non-blocking — don't fail the order if email fails).
        // This is the "Received" step of CHC's simplified order workflow — the
        // one that already fires today regardless of distributor.
        try {
            const { staffTo, customerTo, to: recipients, replyTo } = await resolveOrderRecipients({
                company_id: companyId, location_id: locationRow.id, contact_email
            }, { step: 'order_placed' });

            // poCompany.settings was already fetched above for tax/delivery-fee
            // — reused here rather than a second read of the same row.
            const hidePricing = hidePricingEnabled(poCompany?.settings);

            const baseEmail = {
                order: { ...order, items: verifiedItems },
                companyName: req.company.name,
                contactName: stripHtml(contact_name),
                contactEmail: stripHtml(contact_email),
                contactPhone: stripHtml(contact_phone || ''),
                poNumber: finalPo,
                location: resolvedLocationName,
                notes: stripHtml(notes || '')
            };

            if (hidePricing) {
                // Staff (the servicing branch) always keep full pricing; only
                // the customer/delivery side gets the packing-slip version.
                if (staffTo.length) {
                    sendOrderNotification({ ...baseEmail, to: staffTo, replyTo, hidePricing: false })
                        .catch(err => console.error('Order email (staff) failed (non-blocking):', err.message));
                }
                if (customerTo.length) {
                    sendOrderNotification({ ...baseEmail, to: customerTo, replyTo, hidePricing: true })
                        .catch(err => console.error('Order email (customer) failed (non-blocking):', err.message));
                }
            } else if (recipients.length) {
                sendOrderNotification({ ...baseEmail, to: recipients, replyTo })
                    .catch(err => console.error('Order email failed (non-blocking):', err.message));
            }
        } catch (emailErr) {
            console.error('Email lookup error (non-blocking):', emailErr.message);
        }

        return reply(201, {
            message: 'Order submitted successfully!',
            order: {
                id: order.id,
                order_number: order.order_number,
                // Returned so the confirmation can show it. When CHC issued the
                // number this is the only moment the shop sees it, and their
                // accounts department will be asked for it later.
                po_number: order.po_number,
                po_source: order.po_source,
                subtotal: order.subtotal,
                tax: order.tax,
                tax_rate: order.tax_rate,
                delivery_fee: order.delivery_fee,
                fuel_surcharge: order.fuel_surcharge || 0,
                fee_lines: feeLinesOf(order),
                total: order.total,
                status: order.status,
                created_at: order.created_at,
                // Who approved it, when a rule needed a manager.
                approved_by: approval ? approval.approved_by : null
            }
        });

    } catch (err) {
        console.error('Order submission error:', err);
        return reply(500, { error: 'Failed to submit order.' });
    }
}

router.post('/:slug/orders', requireCompanyAuth, async (req, res) => {
    const out = await placeOrder(req, req.body);
    res.status(out.status).json(out.body);
});

/**
 * GET /api/store/:slug/orders
 * Get order history for the authenticated company session
 */
router.get('/:slug/orders', requireCompanyAuth, async (req, res) => {
    try {
        const historyCols = 'id, order_number, contact_name, contact_email, subtotal, tax, tax_rate, delivery_fee, total, status, is_partial_shipment, backorder_items, notes, notes_log, location, location_id, created_at, items, invoice_filename, invoice_uploaded_at, followup_invoice_due, followup_invoice_items, followup_invoice_filename, followup_invoice_uploaded_at';
        // A person whose own account is tied to one shop sees only that shop's
        // orders, so two shops under one company (North Seven / York Mills) keep
        // their history apart. Shared-access-code sessions and accounts with no
        // shop are untouched: they still see the whole company, as before.
        const ownLocation = req.companyUser && req.companyUser.location_id;
        // Optional date filter (?from=&to=, ISO timestamps from the Order History
        // drop-down). With a range the whole range is shown, up to 500 orders;
        // without one, the latest 50 as before.
        const when = v => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
        const from = when(req.query.from), to = when(req.query.to);
        const readHistory = (cols) => {
            let q = supabaseAdmin.from('orders').select(cols).eq('company_id', req.company.id);
            if (ownLocation) q = q.eq('location_id', ownLocation);
            if (from) q = q.gte('created_at', from);
            if (to) q = q.lte('created_at', to);
            return q.order('created_at', { ascending: false }).limit(from || to ? 500 : 50);
        };
        // fuel_surcharge / fee_lines arrive with migration 047, and the separate
        // PPG / Sundries invoice columns with 074; until then history reads without them.
        const splitCols = ', invoice_group, split_invoice_group, split_invoice_filename, split_invoice_uploaded_at';
        let { data: orders, error } = await readHistory(historyCols + ', fuel_surcharge, fee_lines' + splitCols);
        if (error && /invoice_group|split_invoice/i.test(error.message || '')) {
            ({ data: orders, error } = await readHistory(historyCols + ', fuel_surcharge, fee_lines'));
        }
        if (error && /fuel_surcharge|fee_lines/i.test(error.message || '')) {
            ({ data: orders, error } = await readHistory(historyCols));
        }
        if (orders) orders = orders.map(o => ({ ...o, fee_lines: feeLinesOf(o) }));

        if (error) {
            console.error('Orders fetch error:', error);
            return res.status(500).json({ error: 'Failed to load orders.' });
        }

        res.json({ orders: await withCustomerVisibility(req, orders) });

    } catch (err) {
        console.error('Orders error:', err);
        res.status(500).json({ error: 'Failed to load orders.' });
    }
});

/**
 * GET /api/store/:slug/reports/orders
 * Filtered orders for reporting: by location, date range. Returns line items too.
 * Branches may view all and filter; scoping/aggregation happens client-side.
 */
router.get('/:slug/reports/orders', requireCompanyAuth, async (req, res) => {
    try {
        let { location_id, from, to } = req.query;

        // Opt-in per company (the "Reports for signed-in accounts only" module).
        // Without it reports are open to anyone signed in, exactly as before.
        // With it: the shared access code gets no reports at all, and a person
        // tied to a location sees that location and nothing else, whatever
        // they put in the query string. Enforced here, not by hiding a tab.
        const { data: gate } = await supabaseAdmin.from('companies').select('settings').eq('id', req.company.id).maybeSingle();
        if (moduleEnabled(gate && gate.settings, 'restricted_reports')) {
            if (!req.companyUser) {
                return res.status(403).json({ error: 'Reports are available to people with their own account. Please sign in with your account.', code: 'reports_need_account' });
            }
        }
        // A person tied to a shop sees that shop and nothing else, whatever they
        // put in the query string -- with or without the restricted-reports module.
        if (req.companyUser && req.companyUser.location_id) location_id = req.companyUser.location_id;

        let q = supabaseAdmin
            .from('orders')
            .select('id, order_number, contact_name, po_number, status, is_partial_shipment, subtotal, tax, tax_rate, total, location, location_id, created_at, items')
            .eq('company_id', req.company.id)
            .order('created_at', { ascending: false })
            .limit(5000);
        if (location_id) q = q.eq('location_id', location_id);
        if (from) q = q.gte('created_at', from);
        if (to) q = q.lte('created_at', to);
        const { data, error } = await q;
        if (error) { console.error('Reports fetch error:', error); return res.status(500).json({ error: 'Failed to load report data.' }); }
        res.json({ orders: await withCustomerVisibility(req, data) });
    } catch (err) {
        console.error('Reports error:', err);
        res.status(500).json({ error: 'Failed to load report data.' });
    }
});

/**
 * GET /api/store/:slug/payments/config
 * Tells the storefront whether online card payment is available for this tenant.
 * Returns { enabled:false } unless Stripe keys are configured AND the company opted in.
 */
router.get('/:slug/payments/config', requireCompanyAuth, async (req, res) => {
    try {
        const { data: company } = await supabaseAdmin
            .from('companies')
            .select('settings')
            .eq('id', req.company.id)
            .single();
        res.json(publicPaymentConfig(company));
    } catch (err) {
        console.error('Payment config error:', err);
        res.json({ enabled: false, provider: 'stripe', publishable_key: null });
    }
});

/**
 * POST /api/store/:slug/payments/create-intent
 * Pre-wired Stripe PaymentIntent creation for an existing order.
 * INERT until Stripe keys + the company payments flag are enabled — returns 503 otherwise.
 * Body: { order_id }
 */
router.post('/:slug/payments/create-intent', requireCompanyAuth, async (req, res) => {
    try {
        const companyId = req.company.id;
        const { order_id } = req.body || {};

        const { data: company } = await supabaseAdmin
            .from('companies')
            .select('settings')
            .eq('id', companyId)
            .single();

        if (!paymentsEnabled(company)) {
            return res.status(503).json({ error: 'Online payments are not enabled for this account.' });
        }
        if (!order_id || !isValidUUID(order_id)) {
            return res.status(400).json({ error: 'A valid order_id is required.' });
        }

        // Always price from the server-side order, never the client.
        const { data: order, error: orderErr } = await supabaseAdmin
            .from('orders')
            .select('id, total, order_number, payment_status')
            .eq('id', order_id)
            .eq('company_id', companyId)
            .single();
        if (orderErr || !order) {
            return res.status(404).json({ error: 'Order not found.' });
        }
        if (order.payment_status === 'paid') {
            return res.status(409).json({ error: 'This order has already been paid.' });
        }

        const stripe = getStripe();
        const intent = await stripe.paymentIntents.create({
            amount: Math.round(parseFloat(order.total) * 100), // cents
            currency: 'cad',
            metadata: { order_id: order.id, order_number: order.order_number, company_id: companyId },
            automatic_payment_methods: { enabled: true }
        });

        await supabaseAdmin
            .from('orders')
            .update({ payment_provider: 'stripe', payment_intent_id: intent.id, payment_status: 'pending' })
            .eq('id', order.id);

        // TODO (activation): confirm payment client-side with Stripe.js using this client_secret,
        // then rely on the /api/webhooks/stripe handler to mark the order 'paid'.
        res.json({ client_secret: intent.client_secret });
    } catch (err) {
        console.error('Create payment intent error:', err);
        res.status(500).json({ error: 'Failed to start payment.' });
    }
});

/**
 * GET /api/store/:slug/orders/:orderId/invoice
 * Returns a short-lived signed download URL for the order's invoice (company-scoped).
 */
router.get('/:slug/orders/:orderId/invoice', requireCompanyAuth, async (req, res) => {
    try {
        // ?which=followup is the second invoice for a partial shipment's backordered items;
        // ?which=split is the other half's invoice when PPG and Sundries are invoiced separately.
        const followup = req.query.which === 'followup';
        const split = req.query.which === 'split';
        const cols = split ? 'id, split_invoice_path, split_invoice_filename'
            : 'id, invoice_path, invoice_filename, followup_invoice_path, followup_invoice_filename';
        const { data: order } = await supabaseAdmin
            .from('orders').select(cols)
            .eq('id', req.params.orderId).eq('company_id', req.company.id).single();
        const invoicePath = order && (split ? order.split_invoice_path : followup ? order.followup_invoice_path : order.invoice_path);
        if (!order || !invoicePath) {
            return res.status(404).json({ error: 'No invoice available for this order.' });
        }
        const { data: signed, error } = await supabaseAdmin.storage
            .from('invoices')
            .createSignedUrl(invoicePath, 300);  // inline: opens the PDF in the browser instead of forcing a desktop download
        if (error || !signed) {
            console.error('Invoice signed URL error:', error);
            return res.status(500).json({ error: 'Failed to prepare invoice download.' });
        }
        res.json({ url: signed.signedUrl, filename: split ? order.split_invoice_filename : followup ? order.followup_invoice_filename : order.invoice_filename });
    } catch (err) {
        console.error('Invoice download error:', err);
        res.status(500).json({ error: 'Failed to get invoice.' });
    }
});

/**
 * POST /api/store/:slug/orders/:orderId/notes
 *
 * A customer message on an already-placed order — a request for pricing on
 * something not in the catalog, a return that needs to be picked up, etc.
 * Appended to the running log (not the original checkout `notes`, which
 * stays as the order was placed) and emailed to the servicing CHC branch.
 */
router.post('/:slug/orders/:orderId/notes', requireCompanyAuth, async (req, res) => {
    try {
        const text = stripHtml(req.body?.text || '').trim();
        if (!text) return res.status(400).json({ error: 'Note text is required.' });

        const { data: order, error: oErr } = await supabaseAdmin
            .from('orders')
            .select('id, order_number, company_id, location_id, contact_email, notes_log')
            .eq('id', req.params.orderId).eq('company_id', req.company.id).single();
        if (oErr || !order) return res.status(404).json({ error: 'Order not found.' });

        const sender = senderOf(req);
        if (sender.error) return res.status(400).json({ error: sender.error });
        const author = sender.name || req.company.name;
        const shopName = await shopNameOf(req.company.id, order.location_id);
        const entry = { from: 'customer', author, ...(sender.email ? { author_email: sender.email } : {}), ...(shopName ? { shop: shopName } : {}), text, created_at: new Date().toISOString() };
        const notesLog = [...(order.notes_log || []), entry];

        const { data: updated, error: updErr } = await supabaseAdmin
            .from('orders')
            .update({ notes_log: notesLog })
            .eq('id', order.id)
            .select('id, order_number, notes_log')
            .single();
        if (updErr) throw updErr;

        try {
            const { staffTo, replyTo } = await resolveOrderRecipients(order, { step: 'customer_message' });
            if (staffTo.length) {
                sendOrderNoteAdded({
                    to: staffTo, replyTo: sender.email || replyTo,
                    order: { id: order.id, order_number: order.order_number },
                    companyName: req.company.name,
                    author, authorEmail: sender.email, shopName, text
                }).catch(e => console.error('Customer note email failed (non-blocking):', e.message));
            }
        } catch (e) { console.error('Customer note recipients error (non-blocking):', e.message); }

        res.status(201).json({ order: updated });
    } catch (err) {
        console.error('Order note add error:', err);
        res.status(500).json({ error: 'Failed to add note.' });
    }
});

// ------------------------------------------------------------
// Contact notes -- a message to CHC that isn't about any one order: a
// product to quote that isn't in the catalogue yet, a shop closing early, a
// general question. See routes/contact-notes-admin.js for the staff side of
// the same thread. Separate from the per-order notes_log above on purpose --
// this has nowhere else to live once there's no order to attach it to.
// ------------------------------------------------------------

/**
 * GET /api/store/:slug/contact-notes
 *
 * This company's own thread, newest first, so "Contact CHC" can show what's
 * already been sent alongside the form to send more.
 */
router.get('/:slug/contact-notes', requireCompanyAuth, async (req, res) => {
    try {
        const { data: notes, error } = await supabaseAdmin
            .from('company_notes')
            .select('id, author_type, author_name, text, created_at')
            .eq('company_id', req.company.id)
            .order('created_at', { ascending: false })
            .limit(50);
        if (error) throw error;
        res.json({ notes: notes || [] });
    } catch (err) {
        console.error('Contact notes read error:', err);
        res.status(500).json({ error: 'Failed to load messages.' });
    }
});

/**
 * Who is sending a message, order note or item request. A personal login is
 * that person. On the shared access code there is no person, so the store asks
 * once per device for a name (and an email for replies) and sends them here as
 * sender_name / sender_email. Returns { name, email } or { error }.
 */
function senderOf(req) {
    if (req.companyUser) return { name: req.companyUser.name || req.companyUser.email || null, email: req.companyUser.email || null };
    const name = stripHtml(String((req.body && req.body.sender_name) || '')).replace(/\s+/g, ' ').trim().slice(0, 80) || null;
    const raw = String((req.body && req.body.sender_email) || '').trim().toLowerCase().slice(0, 160);
    if (raw && !/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/.test(raw)) return { error: 'That email address does not look right.' };
    return { name, email: raw || null };
}

async function shopNameOf(companyId, locationId) {
    if (!locationId || !isValidUUID(locationId)) return null;
    const { data } = await supabaseAdmin.from('company_locations').select('name').eq('id', locationId).eq('company_id', companyId).maybeSingle();
    return data ? data.name : null;
}

/**
 * POST /api/store/:slug/contact-notes   Body: { text, location_id?, sender_name?, sender_email? }
 *
 * location_id is whatever the customer is already signed in under (the
 * store binds one at login) -- sent explicitly rather than looked up
 * server-side, the same way order submission already does, so this works
 * identically for a shared company login and an individual company_user.
 * It's what lets the message route to the right servicing branch; without
 * one the message still saves and still reaches CHC's general contacts.
 */
router.post('/:slug/contact-notes', requireCompanyAuth, async (req, res) => {
    try {
        const text = stripHtml(req.body?.text || '').trim();
        if (!text) return res.status(400).json({ error: 'Message text is required.' });
        if (text.length > 4000) return res.status(400).json({ error: 'That message is too long.' });

        const locationId = req.body?.location_id;
        if (locationId && !isValidUUID(locationId)) {
            return res.status(400).json({ error: 'Invalid location.' });
        }
        if (locationId) {
            const { data: loc } = await supabaseAdmin
                .from('company_locations').select('id').eq('id', locationId).eq('company_id', req.company.id).maybeSingle();
            if (!loc) return res.status(400).json({ error: 'That location is not on this account.' });
        }

        const sender = senderOf(req);
        if (sender.error) return res.status(400).json({ error: sender.error });
        const author = sender.name || req.company.name;
        const authorEmail = sender.email;
        const shopName = await shopNameOf(req.company.id, locationId);

        const { data: note, error } = await supabaseAdmin
            .from('company_notes')
            .insert({
                company_id: req.company.id,
                location_id: locationId || null,
                author_type: 'customer',
                author_name: author,
                author_email: authorEmail,
                text
            })
            .select('id, author_type, author_name, text, created_at')
            .single();
        if (error) throw error;

        // Every contact message goes to the CHC general inbox (info@chcpaint.com
        // unless CONTACT_NOTES_TO says otherwise), so it lands somewhere a person
        // is watching even when the shop's location has no servicing branch
        // set up. The servicing branch, when there is one, is copied as before.
        // Email trouble never blocks the save above.
        let staffTo = [];
        let replyTo;
        try {
            ({ staffTo, replyTo } = await resolveOrderRecipients({
                company_id: req.company.id, location_id: locationId, contact_email: authorEmail
            }, { step: 'customer_message' }));
        } catch (e) { console.error('Contact note recipients error (non-blocking):', e.message); }
        let inbox = CONTACT_NOTES_INBOX;
        try { inbox = await forStep(req.company.id, 'customer_message', CONTACT_NOTES_INBOX); } catch (_) { /* keep the inbox */ }
        const recipients = validEmails([...inbox, ...staffTo]);
        if (recipients.length) {
            sendContactNote({
                to: recipients, replyTo: authorEmail || replyTo,
                companyName: req.company.name,
                author, authorEmail, shopName, text
            }).catch(e => console.error('Contact note email failed (non-blocking):', e.message));
        }

        res.status(201).json({ note });
    } catch (err) {
        console.error('Contact note add error:', err);
        res.status(500).json({ error: 'Failed to send message.' });
    }
});

// ============================================================
// refinishAI INVENTORY (optional module, per company)
//
// Mounted here rather than in server.js so the whole module can be added or
// removed without touching application bootstrap. The sub-router applies its
// own requireCompanyAuth and refuses companies that have not enabled it, so a
// customer on the ordering portal alone is unaffected by its presence.
// ============================================================
/**
 * GET /api/store/:slug/po/config
 *
 * What the checkout should do about purchase orders. Returned rather than
 * inferred client-side, so the form and the server can never disagree about
 * whether a PO is required.
 */
router.get('/:slug/po/config', requireCompanyAuth, async (req, res) => {
    try {
        const { data: company } = await supabaseAdmin
            .from('companies').select('settings').eq('id', req.company.id).maybeSingle();

        const settings = poSettings(company?.settings);

        let example = null;
        if (settings.issued_by_chc) {
            const { data: seq } = await supabaseAdmin
                .from('company_po_sequences')
                .select('prefix, next_number, pad_width, use_check_digit')
                .eq('company_id', req.company.id)
                .maybeSingle();
            // The NEXT number, shown so the shop knows what to expect — not
            // allocated, because looking at a checkout page must never consume
            // a number from the sequence.
            if (seq) {
                example = formatPo(seq.prefix, seq.next_number, {
                    padWidth: seq.pad_width, checkDigit: seq.use_check_digit
                });
            }
        }

        res.json({
            mode: settings.mode,
            required: settings.required,
            issued_by_chc: settings.issued_by_chc,
            optional_below: settings.optional_below,
            configured: settings.issued_by_chc ? Boolean(example) : true,
            next_example: example
        });
    } catch (err) {
        console.error('PO config error:', err);
        res.status(500).json({ error: 'Failed to load purchase order settings.' });
    }
});

/**
 * GET /api/store/:slug/tax/config
 *
 * The rate the cart should preview before checkout. The order route always
 * recomputes this itself at submit time from the same company settings — this
 * endpoint exists only so the cart total on screen doesn't disagree with what
 * the order will actually be charged.
 */
router.get('/:slug/tax/config', requireCompanyAuth, async (req, res) => {
    try {
        const { data: company } = await supabaseAdmin
            .from('companies').select('settings').eq('id', req.company.id).maybeSingle();

        const settings = taxSettings(company?.settings, req.distributor?.settings);
        res.json(settings);
    } catch (err) {
        console.error('Tax config error:', err);
        res.status(500).json({ error: 'Failed to load tax settings.' });
    }
});

/**
 * GET /api/store/:slug/delivery-fee/config
 *
 * What the cart should preview before checkout. The order route always
 * recomputes this itself at submit time from the same company settings and
 * the actual priced subtotal — this endpoint exists only so the cart total
 * on screen doesn't disagree with what the order will actually be charged.
 */
router.get('/:slug/delivery-fee/config', requireCompanyAuth, async (req, res) => {
    try {
        const { data: company } = await supabaseAdmin
            .from('companies').select('settings').eq('id', req.company.id).maybeSingle();
        const rules = await loadFeeRules(supabaseAdmin, req.company.id);
        const groupId = req.companyUser ? await groupIdForUser(supabaseAdmin, req.companyUser.id) : null;
        const publicRules = publicRulesFor({ rules, settings: company?.settings, groupId });
        // `enabled/threshold/fee` are kept for any older page still open; `rules` is what the cart uses.
        const legacy = publicRules.find(r => r.kind === 'delivery' && r.calc === 'flat' && r.condition === 'below');
        res.json({
            rules: publicRules,
            enabled: !!legacy, threshold: legacy ? legacy.threshold : 0, fee: legacy ? legacy.amount : 0
        });
    } catch (err) {
        console.error('Delivery fee config error:', err);
        res.status(500).json({ error: 'Failed to load delivery fee settings.' });
    }
});

/**
 * GET /api/store/:slug/reports/rebate?from=ISO&to=ISO&location_id=
 * What this company has earned in rebates, by rule and period. Nothing at all
 * (has_rebate: false) when the company has no rebate rules, so a company without
 * a rebate never sees the section. Follows the same rules as the other reports:
 * hidden when pricing is hidden, closed to the shared code when reports are
 * restricted, and narrowed to a person's own location when they have one.
 */
router.get('/:slug/reports/rebate', requireCompanyAuth, async (req, res) => {
    try {
        let { location_id, from, to } = req.query;
        const { data: company } = await supabaseAdmin.from('companies').select('settings').eq('id', req.company.id).maybeSingle();
        const settings = company && company.settings;
        if (moduleEnabled(settings, 'restricted_reports')) {
            if (!req.companyUser) {
                return res.status(403).json({ error: 'Reports are available to people with their own account. Please sign in with your account.', code: 'reports_need_account' });
            }
        }
        if (req.companyUser && req.companyUser.location_id) location_id = req.companyUser.location_id;
        if (hidePricingEnabled(settings)) return res.json({ has_rebate: false, rows: [], totals: { eligible_spend: 0, rebate: 0 } });

        const report = await rebateReportFor(supabaseAdmin, {
            companyId: req.company.id, from, to, locationId: location_id || null
        });
        if (!report.rules.length) return res.json({ has_rebate: false, rows: [], totals: { eligible_spend: 0, rebate: 0 } });
        res.json({
            has_rebate: true,
            rules: report.rules.filter(r => r.is_active !== false).map(r => ({
                label: r.label, percent: Number(r.percent), applies_to: r.applies_to, categories: r.categories || [], brands: r.brands || [],
                frequency: r.frequency, starts_on: r.starts_on, ends_on: r.ends_on
            })),
            rows: report.rows,
            totals: report.totals
        });
    } catch (err) {
        console.error('Rebate report error:', err);
        res.status(500).json({ error: 'Failed to load the rebate report.' });
    }
});

/**
 * GET /api/store/:slug/reports/ppg-split?location_id&from&to
 * PPG paint lines vs sundries: totals, by shop, by month, by item, and PPG by
 * line. Same access rules as the other reports: with "Reports for signed-in
 * accounts only" the shared code gets nothing, and a person tied to a shop
 * sees that shop only, whatever is in the query string. Shops that hide
 * pricing get units only.
 */
const ISO_TS = /^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
router.get('/:slug/reports/ppg-split', requireCompanyAuth, async (req, res) => {
    try {
        let { location_id, from, to } = req.query;
        if (from && !ISO_TS.test(String(from))) return res.status(400).json({ error: 'Invalid start date.' });
        if (to && !ISO_TS.test(String(to))) return res.status(400).json({ error: 'Invalid end date.' });
        const { data: company } = await supabaseAdmin.from('companies').select('settings').eq('id', req.company.id).maybeSingle();
        const settings = company && company.settings;
        if (moduleEnabled(settings, 'restricted_reports') && !req.companyUser) {
            return res.status(403).json({ error: 'Reports are available to people with their own account. Please sign in with your account.', code: 'reports_need_account' });
        }
        if (req.companyUser && req.companyUser.location_id) location_id = req.companyUser.location_id;
        if (location_id && !isValidUUID(String(location_id))) return res.status(400).json({ error: 'Invalid shop.' });

        const report = await splitReportFor(supabaseAdmin, {
            companyId: req.company.id, locationId: location_id || null, from: from || null, to: to || null
        });
        res.json(hidePricingEnabled(settings) ? stripDollars(report) : report);
    } catch (err) {
        console.error('PPG split report error:', err);
        res.status(500).json({ error: 'Failed to load the PPG and sundries report.' });
    }
});

/**
 * GET /api/store/:slug/reports/accounting-export?format=qbo|xero|csv&from&to&location_id&...
 * The shop's shipped orders as supplier bills for QuickBooks Online, Xero or
 * any accounting package (utils/accounting-export.js). Same access rules as the
 * other reports; not available where pricing is hidden (there would be no
 * amounts to export).
 */
router.get('/:slug/reports/accounting-export', requireCompanyAuth, async (req, res) => {
    try {
        let { location_id, from, to } = req.query;
        if (from && !ISO_TS.test(String(from))) return res.status(400).json({ error: 'Invalid start date.' });
        if (to && !ISO_TS.test(String(to))) return res.status(400).json({ error: 'Invalid end date.' });
        const { data: company } = await supabaseAdmin.from('companies').select('name, settings').eq('id', req.company.id).maybeSingle();
        const settings = company && company.settings;
        if (moduleEnabled(settings, 'restricted_reports') && !req.companyUser) {
            return res.status(403).json({ error: 'Reports are available to people with their own account. Please sign in with your account.', code: 'reports_need_account' });
        }
        if (hidePricingEnabled(settings)) return res.status(403).json({ error: 'Prices are hidden for this account, so there are no amounts to export.' });
        if (req.companyUser && req.companyUser.location_id) location_id = req.companyUser.location_id;
        if (location_id && !isValidUUID(String(location_id))) return res.status(400).json({ error: 'Invalid shop.' });
        const opts = acctOptions(req.query, { supplier: req.distributor && req.distributor.name });
        if (opts.error) return res.status(400).json({ error: opts.error });
        const out = await accountingExportFor(supabaseAdmin, {
            companyId: req.company.id, locationId: location_id || null, from: from || null, to: to || null,
            options: opts.value, label: `${(company && company.name) || 'shop'} ${String(from || '').slice(0, 10)} ${String(to || '').slice(0, 10)}`
        });
        res.set('Content-Type', 'text/csv; charset=utf-8');
        res.set('Content-Disposition', `attachment; filename="${out.filename}"`);
        res.set('X-Bill-Count', String(out.bills));
        res.set('X-Skipped', JSON.stringify(out.skipped));
        res.set('Access-Control-Expose-Headers', 'X-Bill-Count, X-Skipped, Content-Disposition');
        res.send(out.csv);
    } catch (err) {
        console.error('Accounting export error:', err);
        res.status(500).json({ error: 'Failed to build the accounting export.' });
    }
});

router.use('/:slug/inventory', require('./inventory-store'));

// An owner switches their own options on and off (modules, inventory parts,
// separate PPG/Sundries invoices); see routes/self-serve-store.js.
router.use('/:slug/settings', requireCompanyAuth, require('./self-serve-store'));

// The Manage screen for the people CHC ticks as a customer's managers (routes/shop-admin-store.js).
router.use('/:slug/manage', require('./shop-admin-store'));

// Spend targets by shop: PPG, Sundries, Total (migration 075); see routes/spend-targets.js.
router.use('/:slug/targets', requireCompanyAuth, require('./spend-targets').makeStoreRouter({ moduleEnabled, hidePricingEnabled }));

// Insurance Kit Submissions (the `kit_submissions` module): standalone, no inventory needed.
router.use('/:slug/kit-submissions', require('./kit-submissions-store'));

// Company-owner management of their own customer users (Customer-users module).
router.use('/:slug/users', require('./company-users-store'));
router.use('/:slug/billing', require('./billing-store'));
// Insights (AI) on the Reports screen. Off unless CHC switches the module on; see routes/insights-store.js.
router.use('/:slug/insights', require('./insights-store'));
// Item requests: every customer can ask for an item it can't find (migration 072).
router.use('/:slug/item-requests', require('./item-requests-store'));
// Ordering rules and manager approvals (migration 071); see routes/ordering-rules-store.js.
// Release replays a waiting order through placeOrder, so it is priced and checked like any other.
router.use('/:slug/ordering-rules', require('./ordering-rules-store').makeOrderingRulesRouter({ placeOrder }));

// People & activity for the company's own owner (the `activity` module): who
// ordered, how much each person spends, who signed in, and named groups.
// Owner only, re-checked against the database on every call so a person who
// was deactivated or demoted loses it at once rather than when their 24-hour
// token lapses. The one place that decides who an order belongs to is here and
// in POST /orders (utils/people-activity.js resolveOrderingUser).
const { requireCompanyOwner } = require('../middleware/auth');
const { makePeopleRouter } = require('./people-activity');
const peopleActivity = require('../utils/people-activity');
async function requireCurrentOwner(req, res, next) {
    try {
        const r = await peopleActivity.resolveOrderingUser(req.company.id, req.companyUser);
        if (!r.ok) return res.status(r.status).json({ error: r.error });
        if (r.user.role !== 'owner') return res.status(403).json({ error: 'Owner access required.' });
        next();
    } catch (err) {
        console.error('Owner check failed:', err);
        res.status(500).json({ error: 'Could not verify your access.' });
    }
}
router.use('/:slug/people', makePeopleRouter({
    side: 'customer',
    companyIdOf: req => req.company.id,
    readGuards: [requireCompanyAuth, requireCompanyOwner, requireCurrentOwner]
}));

module.exports = router;
