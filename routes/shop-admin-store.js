/**
 * routes/shop-admin-store.js -- the Manage screen, for a customer's managers.
 *
 * Mounted from routes/storefront.js at /api/store/:slug/manage.
 *
 *   GET    /access                 may this person see Manage? (never a 403; draws the button)
 *   GET    /                       what the screen needs: who, which shops, what is switched on
 *
 *   GET    /people                 the people they look after
 *   POST   /people                 { name, email, location_id }  invite a member of staff
 *   POST   /people/:id/resend      email the invite (or a password reset) again
 *   DELETE /people/:id             switch off someone who has left (their orders stay theirs)
 *
 *   POST   /locations              { name, address, city, province }   add a shop (whole-company managers)
 *   PUT    /locations/:id          { name?, storage_areas? }           rename a shop, set its storage areas
 *
 *   GET    /master?q=              search CHC's master list, marking what is already on theirs
 *   POST   /products               { library_id }   add it at list price
 *
 *   GET    /stock?location_id&q    on hand, min / max and home per item at one shop
 *
 *   /kiosks/...                    tablets and ID badges: routes/scan-out-admin.js through
 *                                  its store door (req.kioskCompanyId), this shop only for a
 *                                  manager tied to one shop
 *
 * Min / max, homes, stock adjustments and labels use the store's own Inventory
 * API (routes/inventory-store.js); Settings and ordering rules use theirs, which
 * accept these managers too. Asking for a new item is the ordinary item request.
 *
 * WHO (utils/shop-admin.js): CHC switches the Manage screen on for the customer
 * (super admins only) and ticks each person who may use it. A person tied to one
 * shop manages that shop; a person with no shop manages them all. Checked fresh
 * on every call. The shared access code never gets in.
 *
 * WHAT IS NOT HERE, ON PURPOSE
 *   - Making someone an owner or a manager: CHC's.
 *   - How anyone signs in. Assured's sign-in can never be changed from a store.
 *   - Prices: items come on at CHC's list price; anything else is CHC's.
 *   - A catalogue CHC keeps closed: those customers ask for items instead.
 *
 * Every change is in the audit log with the person's name.
 */

const express = require('express');
const { supabaseAdmin } = require('../utils/supabase');
const { requireCompanyAuth } = require('../middleware/auth');
const { isValidUUID, stripHtml } = require('../utils/sanitize');
const { moduleEnabled, withModule } = require('../utils/modules');
const { inventorySettings } = require('../utils/inventory');
const { libraryTableForCompany } = require('../utils/library-scope');
const cu = require('../utils/company-users');
const shopAdmin = require('../utils/shop-admin');

const router = express.Router({ mergeParams: true });
router.use(requireCompanyAuth);

const MAX_AREAS = 100;
const AREA_LEN = 40;          // inventory_levels.bin_location is capped at 40 in the store API

const text = (v, max = 120) => stripHtml(String(v === undefined || v === null ? '' : v)).replace(/\s+/g, ' ').trim().slice(0, max);
const skuKey = s => String(s || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();

async function audit(req, action, entityType, entityId, details) {
    try {
        await supabaseAdmin.from('audit_log').insert({
            admin_id: null, action, entity_type: entityType, entity_id: entityId,
            details: { ...(details || {}), company_id: req.company.id, by: req.mgr.user.name || req.mgr.user.email, by_user_id: req.mgr.user.id, via: 'manage' },
            ip_address: req.ip
        });
    } catch (e) { console.error('Audit log write failed:', e); }
}

/** The storage areas (homes) of each shop: settings.shop_admin.storage_areas[locationId]. */
function areasOf(settings) {
    const raw = settings && settings.shop_admin && settings.shop_admin.storage_areas;
    return raw && typeof raw === 'object' ? raw : {};
}

function cleanAreas(list) {
    if (!Array.isArray(list)) return null;
    const seen = new Set();
    const out = [];
    for (const v of list) {
        const a = text(v, AREA_LEN);
        if (!a || seen.has(a.toLowerCase())) continue;
        seen.add(a.toLowerCase());
        out.push(a);
        if (out.length >= MAX_AREAS) break;
    }
    return out;
}

// ------------------------------------------------------------------
// Who may see the button. Never refuses: the answer is the point.
// ------------------------------------------------------------------
router.get('/access', async (req, res) => {
    try {
        const m = await shopAdmin.managerOf(req.company.id, req.companyUser);
        res.json(m.ok ? { allowed: true, company_wide: m.companyWide, location_id: m.locationId } : { allowed: false });
    } catch (err) {
        console.error('Manage access error:', err);
        res.json({ allowed: false });
    }
});

// Everything below: a ticked manager of a company with the screen on.
router.use(async (req, res, next) => {
    try {
        const m = await shopAdmin.managerOf(req.company.id, req.companyUser);
        if (!m.ok) return res.status(m.status).json({ error: m.error });
        req.mgr = m;
        next();
    } catch (err) {
        console.error('Manage gate error:', err);
        res.status(500).json({ error: 'Could not check your access. Try again.' });
    }
});

/** A shop of this company that this manager looks after, or null. */
async function myLocation(req, locationId) {
    if (!isValidUUID(locationId)) return null;
    if (req.mgr.locationId && locationId !== req.mgr.locationId) return null;
    const { data } = await supabaseAdmin.from('company_locations')
        .select('id, name, city, address, province, is_active').eq('id', locationId).eq('company_id', req.company.id).maybeSingle();
    return data && data.is_active !== false ? data : null;
}

async function myLocations(req) {
    let q = supabaseAdmin.from('company_locations').select('id, name, city, address, province, is_active, supplier_branch_id')
        .eq('company_id', req.company.id).eq('is_active', true).order('name');
    if (req.mgr.locationId) q = q.eq('id', req.mgr.locationId);
    const { data } = await q;
    return data || [];
}

// ------------------------------------------------------------------
// The screen
// ------------------------------------------------------------------
router.get('/', async (req, res) => {
    try {
        const c = req.mgr.company;
        const s = c.settings || {};
        const inv = inventorySettings(s);
        const areas = areasOf(s);
        const { data: policy } = await supabaseAdmin.from('company_catalogue_policy')
            .select('push_mode').eq('company_id', c.id).maybeSingle();
        const locations = (await myLocations(req)).map(l => ({
            id: l.id, name: l.name, city: l.city || null, address: l.address || null, province: l.province || null,
            branch_set: !!l.supplier_branch_id,
            storage_areas: Array.isArray(areas[l.id]) ? areas[l.id] : []
        }));
        res.json({
            me: { name: req.mgr.user.name, email: req.mgr.user.email, company_wide: req.mgr.companyWide, location_id: req.mgr.locationId },
            company: { name: c.name },
            locations,
            people_on: moduleEnabled(s, 'users'),
            inventory_on: moduleEnabled(s, 'inventory'),
            labels_on: moduleEnabled(s, 'inventory') && inv.features.labels !== false,
            kiosk_on: moduleEnabled(s, 'inventory') && moduleEnabled(s, 'scan_out'),
            catalogue_closed: !!(policy && ['closed', 'frozen'].includes(policy.push_mode)),
            settings_on: req.mgr.companyWide
        });
    } catch (err) {
        console.error('Manage load error:', err);
        res.status(500).json({ error: 'Could not load the Manage screen.' });
    }
});

// ------------------------------------------------------------------
// People
// ------------------------------------------------------------------
function peopleOn(req, res) {
    if (moduleEnabled(req.mgr.company.settings, 'users')) return true;
    res.status(403).json({ error: 'Individual logins are not switched on for your account. Ask your CHC rep.' });
    return false;
}

/** A person this manager looks after: same company, their shop when they manage one, not an owner or a manager. */
async function myPerson(req, res, userId) {
    if (!isValidUUID(userId)) { res.status(400).json({ error: 'Invalid person.' }); return null; }
    const { data: u } = await supabaseAdmin.from('company_users').select('*')
        .eq('id', userId).eq('company_id', req.company.id).maybeSingle();
    if (!u || (req.mgr.locationId && u.location_id !== req.mgr.locationId)) { res.status(404).json({ error: 'Person not found.' }); return null; }
    if (u.id === req.mgr.user.id) { res.status(400).json({ error: 'That is you. Ask CHC to change your own login.' }); return null; }
    if (u.role === 'owner' || u.can_manage === true) { res.status(403).json({ error: 'Owners and managers are changed by CHC. Ask your CHC rep.' }); return null; }
    return u;
}

router.get('/people', async (req, res) => {
    try {
        if (!peopleOn(req, res)) return;
        const all = await cu.listUsers(req.company.id);
        const mine = all.filter(u => !req.mgr.locationId || u.location_id === req.mgr.locationId);
        res.json({
            people: mine.map(u => ({
                id: u.id, name: u.name, email: u.email, role: u.role, can_manage: !!u.can_manage,
                location_id: u.location_id, location_name: u.location_name, status: u.status, last_login: u.last_login,
                is_me: u.id === req.mgr.user.id,
                changeable: u.id !== req.mgr.user.id && u.role !== 'owner' && !u.can_manage
            }))
        });
    } catch (err) {
        console.error('Manage people error:', err);
        res.status(500).json({ error: 'Could not load your people.' });
    }
});

router.post('/people', async (req, res) => {
    try {
        if (!peopleOn(req, res)) return;
        let locationId = req.body && req.body.location_id ? String(req.body.location_id) : null;
        if (req.mgr.locationId) locationId = req.mgr.locationId;
        if (locationId && !(await myLocation(req, locationId))) return res.status(400).json({ error: 'Choose one of your shops.' });
        const result = await cu.createUser({
            company: req.mgr.company, name: req.body && req.body.name, email: req.body && req.body.email,
            locationId, role: 'member', invitedBy: req.mgr.user.id, invitedByType: 'company_user'
        });
        if (result.status < 300) await audit(req, 'manage_person_added', 'company_user', result.body.user ? result.body.user.id : null, { name: text(req.body && req.body.name), email: text(req.body && req.body.email) });
        res.status(result.status).json(result.body);
    } catch (err) {
        console.error('Manage add person error:', err);
        res.status(500).json({ error: 'Could not add that person.' });
    }
});

router.post('/people/:id/resend', async (req, res) => {
    try {
        if (!peopleOn(req, res)) return;
        const u = await myPerson(req, res, req.params.id);
        if (!u) return;
        const result = await cu.resendInvite({ company: req.mgr.company, userId: u.id });
        res.status(result.status).json(result.body);
    } catch (err) {
        console.error('Manage resend error:', err);
        res.status(500).json({ error: 'Could not send that.' });
    }
});

router.delete('/people/:id', async (req, res) => {
    try {
        if (!peopleOn(req, res)) return;
        const u = await myPerson(req, res, req.params.id);
        if (!u) return;
        const result = await cu.deactivateUser({ company: req.mgr.company, userId: u.id, actorUserId: req.mgr.user.id });
        if (result.status === 200) {
            await audit(req, 'manage_person_removed', 'company_user', u.id, { name: u.name, email: u.email });
            result.body.message = `${u.name} is switched off and can no longer sign in. Their orders still show their name.`;
        }
        res.status(result.status).json(result.body);
    } catch (err) {
        console.error('Manage remove person error:', err);
        res.status(500).json({ error: 'Could not switch that person off.' });
    }
});

// ------------------------------------------------------------------
// Shops and storage areas
// ------------------------------------------------------------------
router.post('/locations', async (req, res) => {
    try {
        if (!req.mgr.companyWide) return res.status(403).json({ error: 'Adding a shop is for a manager of the whole company.' });
        const name = text(req.body && req.body.name, 80);
        if (!name) return res.status(400).json({ error: 'Give the shop a name.' });
        const { data: same } = await supabaseAdmin.from('company_locations').select('id')
            .eq('company_id', req.company.id).ilike('name', name.replace(/[%_]/g, '')).maybeSingle();
        if (same) return res.status(409).json({ error: 'You already have a shop with that name.' });
        const { data, error } = await supabaseAdmin.from('company_locations').insert({
            company_id: req.company.id, name,
            address: text(req.body && req.body.address, 200) || null,
            city: text(req.body && req.body.city, 80) || null,
            province: text(req.body && req.body.province, 60) || null,
            is_active: true
        }).select('id, name').single();
        if (error) throw error;
        await audit(req, 'manage_location_added', 'company_location', data.id, { name });
        res.status(201).json({ message: `${name} is added. CHC will set which CHC branch supplies it; until then orders go to your usual branch.`, location: data });
    } catch (err) {
        console.error('Manage add location error:', err);
        res.status(500).json({ error: 'Could not add that shop.' });
    }
});

router.put('/locations/:id', async (req, res) => {
    try {
        const loc = await myLocation(req, req.params.id);
        if (!loc) return res.status(404).json({ error: 'Shop not found.' });
        const body = req.body || {};
        const saved = [];

        if (body.name !== undefined) {
            if (!req.mgr.companyWide) return res.status(403).json({ error: 'Renaming a shop is for a manager of the whole company.' });
            const name = text(body.name, 80);
            if (!name) return res.status(400).json({ error: 'The shop needs a name.' });
            const { error } = await supabaseAdmin.from('company_locations').update({ name, updated_at: new Date().toISOString() })
                .eq('id', loc.id).eq('company_id', req.company.id);
            if (error) throw error;
            saved.push('name');
        }

        let areas;
        if (body.storage_areas !== undefined) {
            areas = cleanAreas(body.storage_areas);
            if (!areas) return res.status(400).json({ error: 'Storage areas must be a list.' });
            // Read the settings fresh: another manager may have just saved theirs.
            const { data: fresh } = await supabaseAdmin.from('companies').select('settings').eq('id', req.company.id).maybeSingle();
            const all = { ...areasOf(fresh && fresh.settings), [loc.id]: areas };
            const settings = withModule(fresh && fresh.settings, 'shop_admin', { storage_areas: all });
            const { error } = await supabaseAdmin.from('companies').update({ settings, updated_at: new Date().toISOString() }).eq('id', req.company.id);
            if (error) throw error;
            saved.push('storage areas');
        }
        if (!saved.length) return res.status(400).json({ error: 'Nothing to change.' });
        await audit(req, 'manage_location_updated', 'company_location', loc.id, { name: loc.name, changed: saved, storage_areas: areas });
        res.json({ message: `Saved ${saved.join(' and ')} for ${body.name !== undefined ? text(body.name, 80) : loc.name}.`, storage_areas: areas });
    } catch (err) {
        console.error('Manage update location error:', err);
        res.status(500).json({ error: 'Could not save that shop.' });
    }
});

// ------------------------------------------------------------------
// Items from CHC's master list
// ------------------------------------------------------------------
async function catalogueClosed(companyId) {
    const { data } = await supabaseAdmin.from('company_catalogue_policy').select('push_mode').eq('company_id', companyId).maybeSingle();
    return !!(data && ['closed', 'frozen'].includes(data.push_mode));
}

router.get('/master', async (req, res) => {
    try {
        const term = String(req.query.q || '').replace(/[%,()*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (term.length < 2) return res.json({ items: [] });
        const lib = await libraryTableForCompany(req.company.id);
        const { data, error } = await lib
            .select('id, sku, sku_key, name, brand, category, list_price, unit')
            .eq('is_active', true)
            .or(`name.ilike.%${term}%,sku.ilike.%${term}%,brand.ilike.%${term}%`)
            .order('name').limit(30);
        if (error) throw error;
        const keys = (data || []).map(i => i.sku_key);
        const mine = new Map();
        if (keys.length) {
            const skus = [...new Set((data || []).flatMap(i => [i.sku, i.sku_key]))];
            const { data: prods } = await supabaseAdmin.from('products').select('id, sku, is_active')
                .eq('company_id', req.company.id).in('sku', skus);
            for (const p of prods || []) {
                const k = skuKey(p.sku);
                if (keys.includes(k) && (!mine.has(k) || p.is_active)) mine.set(k, p);
            }
        }
        res.json({
            items: (data || []).map(i => {
                const p = mine.get(i.sku_key);
                return {
                    id: i.id, sku: i.sku, name: i.name, brand: i.brand, category: i.category,
                    list_price: i.list_price === null || i.list_price === undefined ? null : Number(i.list_price),
                    on_list: !!(p && p.is_active), hidden_on_list: !!(p && !p.is_active)
                };
            })
        });
    } catch (err) {
        console.error('Manage master search error:', err);
        res.status(500).json({ error: 'Could not search the master list.' });
    }
});

router.post('/products', async (req, res) => {
    try {
        const libId = req.body && req.body.library_id;
        if (!isValidUUID(libId)) return res.status(400).json({ error: 'Choose an item from the master list.' });
        if (await catalogueClosed(req.company.id)) {
            return res.status(403).json({ error: 'CHC keeps your item list. Send it as an item request and CHC will add it.', code: 'catalogue_closed' });
        }
        const lib = await libraryTableForCompany(req.company.id);
        const { data: item } = await lib
            .select('id, sku, sku_key, name, brand, vendor_code, category, barcode, unit, case_qty, list_price, is_active')
            .eq('id', libId).maybeSingle();
        if (!item || item.is_active === false) return res.status(404).json({ error: 'That item is not on the master list.' });

        // Already theirs? An item that was hidden comes back as it was, price and all.
        const { data: prods } = await supabaseAdmin.from('products').select('id, sku, name, is_active')
            .eq('company_id', req.company.id).in('sku', [...new Set([item.sku, item.sku_key])]);
        const existing = (prods || []).filter(p => skuKey(p.sku) === item.sku_key);
        const active = existing.find(p => p.is_active);
        if (active) return res.status(409).json({ error: `${active.name} is already on your list.` });
        if (existing.length) {
            const back = existing[0];
            const { error } = await supabaseAdmin.from('products').update({ is_active: true, updated_at: new Date().toISOString() })
                .eq('id', back.id).eq('company_id', req.company.id);
            if (error) throw error;
            await audit(req, 'manage_product_restored', 'product', back.id, { sku: item.sku, name: back.name });
            return res.json({ message: `${back.name} is back on your list at your usual price.`, product_id: back.id });
        }

        const listPrice = item.list_price === null || item.list_price === undefined ? null : Number(item.list_price);
        if (!(listPrice > 0)) {
            return res.status(400).json({ error: 'This item has no price on the master list yet. Send it as an item request and CHC will price it for you.', code: 'needs_request' });
        }

        const { data: created, error: insErr } = await supabaseAdmin.from('products').insert({
            company_id: req.company.id, sku: item.sku, name: item.name,
            brand: String(item.brand || item.vendor_code || 'Other').slice(0, 100),
            category: item.category || null,
            price: Math.round(listPrice * 100) / 100, price_on_request: false,
            unit: String(item.unit || 'EACH').slice(0, 40),
            case_qty: Number.isFinite(Number(item.case_qty)) ? Math.max(1, Math.round(Number(item.case_qty))) : 1,
            is_active: true,
            metadata: { added_from: 'manage', item_library_id: item.id, added_by: req.mgr.user.name || null }
        }).select('id, name, price').single();
        if (insErr) throw insErr;

        const code = String(item.barcode || '').trim();
        if (code) {
            const symbology = /^\d{12}$/.test(code) ? 'upc_a' : /^\d{13}$/.test(code) ? 'ean_13' : /^\d{8}$/.test(code) ? 'ean_8' : /^\d{14}$/.test(code) ? 'itf' : 'code_39';
            const { error: bcErr } = await supabaseAdmin.from('product_barcodes')
                .insert({ product_id: created.id, barcode: code, symbology, is_primary: true, source: 'master' });
            if (bcErr) console.error('Manage add barcode (item still added):', bcErr.message);
        }

        await audit(req, 'manage_product_added', 'product', created.id, { sku: item.sku, name: item.name, price: created.price });
        res.status(201).json({ message: `${item.name} is on your list at $${Number(created.price).toFixed(2)}.`, product_id: created.id });
    } catch (err) {
        console.error('Manage add product error:', err);
        res.status(500).json({ error: 'Could not add that item.' });
    }
});

// ------------------------------------------------------------------
// Stock: min / max, home, on hand for one shop. Saving and adjusting go
// through the store's Inventory API, the same as the Inventory tab.
// ------------------------------------------------------------------
router.get('/stock', async (req, res) => {
    try {
        if (!moduleEnabled(req.mgr.company.settings, 'inventory')) return res.status(403).json({ error: 'Inventory is not switched on for your account.' });
        const loc = await myLocation(req, req.query.location_id);
        if (!loc) return res.status(400).json({ error: 'Choose one of your shops.' });
        const term = String(req.query.q || '').replace(/[%,()*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
        const out = r => ({
            product_id: r.product_id, sku: r.sku, name: r.name, brand: r.brand, category: r.category || null,
            tracked: !!r.level, on_hand: r.level ? Number(r.level.on_hand || 0) : 0,
            min_point: r.level ? r.level.min_point : null, max_point: r.level ? r.level.max_point : null,
            bin_location: r.level ? r.level.bin_location : null
        });

        if (!term) {
            // No search: what this shop already tracks, lowest first.
            const { data, error } = await supabaseAdmin.from('inventory_status')
                .select('product_id, sku, product_name, brand, category, on_hand, min_point, max_point, bin_location, stock_status')
                .eq('company_id', req.company.id).eq('location_id', loc.id)
                .order('stock_status').order('product_name').limit(200);
            if (error) throw error;
            return res.json({ location: { id: loc.id, name: loc.name }, rows: (data || []).map(l => out({
                product_id: l.product_id, sku: l.sku, name: l.product_name, brand: l.brand, category: l.category, level: l })) });
        }

        const { data: prods, error } = await supabaseAdmin.from('products')
            .select('id, sku, name, brand, category')
            .eq('company_id', req.company.id).eq('is_active', true)
            .or(`name.ilike.%${term}%,sku.ilike.%${term}%,brand.ilike.%${term}%`)
            .order('name').limit(50);
        if (error) throw error;
        const ids = (prods || []).map(p => p.id);
        const levels = {};
        if (ids.length) {
            const { data: lv } = await supabaseAdmin.from('inventory_levels')
                .select('product_id, on_hand, min_point, max_point, bin_location')
                .eq('company_id', req.company.id).eq('location_id', loc.id).in('product_id', ids);
            for (const l of lv || []) levels[l.product_id] = l;
        }
        res.json({ location: { id: loc.id, name: loc.name }, rows: (prods || []).map(p => out({
            product_id: p.id, sku: p.sku, name: p.name, brand: p.brand, category: p.category, level: levels[p.id] || null })) });
    } catch (err) {
        console.error('Manage stock error:', err);
        res.status(500).json({ error: 'Could not load stock.' });
    }
});

// ------------------------------------------------------------------
// Kiosks: the console's kiosk API through its store door
// ------------------------------------------------------------------
router.use('/kiosks', (req, res, next) => {
    const s = req.mgr.company.settings;
    if (!moduleEnabled(s, 'inventory') || !moduleEnabled(s, 'scan_out')) {
        return res.status(403).json({ error: 'The scan-out kiosk is not switched on for your account. An owner can switch it on in Settings, or ask CHC.' });
    }
    req.kioskCompanyId = req.company.id;
    req.kioskLocationId = req.mgr.locationId || null;
    req.kioskActor = req.mgr.user.name || req.mgr.user.email;
    req.kioskActorId = req.mgr.user.id;
    next();
}, require('./scan-out-admin'));

module.exports = router;
