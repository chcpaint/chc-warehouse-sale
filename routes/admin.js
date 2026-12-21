const express = require('express');
const bcrypt = require('bcrypt');
const csv = require('csv-parser');
const XLSX = require('xlsx');
const { applyBrandFilter, brandOptions: lineBrandOptions, lineDefinitions } = require('../utils/product-lines');
const { parseCSV, parseExcel, normalizeProductRow } = require('../utils/price-sheet');
const { ROLES: SHEET_ROLES } = require('../utils/sheet-detect');
const { buildIndex: buildCatalogIndex, classify: classifyCatalogRow } = require('../utils/catalog-review');
const { Readable } = require('stream');
const { supabaseAdmin } = require('../utils/supabase');
const { libraryTable } = require('../utils/library-scope');
const { detectSymbology } = require('../utils/inventory');   // lower-case values the product_barcodes check constraint allows
const { requireAdminAuth, requireSuperAdmin, requireCompanyAccess, requireFullAdmin, restrictOrderDesk, requirePasswordCurrent, requireOrderAccess } = require('../middleware/auth');
const { catalogUpload, logoUpload, invoiceUpload } = require('../middleware/upload');
const { splitEnabled, slotFor, isGroup: isSplitGroup, LABEL: SPLIT_LABEL, annotateOrders: annotateSplit } = require('../utils/invoice-split');
const { stripHtml, sanitizeObject, generateSlug, validateEmail, isValidUUID } = require('../utils/sanitize');
const { searchTerm } = require('../utils/search-term');
const { resolveOrderRecipients, branchStaff, validEmails } = require('../utils/recipients');
const { sendInvoiceReady, sendOrderClosed, sendOrderStatusUpdate, sendOrderNoteAdded } = require('../utils/email');
const { orderScopeIds, applyOrderScope, orderInScope, staffLocationIds, isHeadOffice, staffDistributorId } = require('../utils/order-scope');
const { redactSecrets } = require('../utils/audit');
const { ALL_STATUSES, statusOptionsFor, labelFor, isSimplified } = require('../utils/order-status');
const { hidePricingEnabled } = require('../utils/pricing-visibility');
const { computeTax } = require('../utils/tax');
const { resolveFees, loadFeeRules, groupIdForUser } = require('../utils/fee-rules');
const { rebateReportFor } = require('../utils/rebates');
const { optionalImage, checkImageUpload } = require('../utils/image-upload');
const { PromotionImageError, storePromotionImage, removePromotionImage, missingImageColumns } = require('../utils/promotion-images');
const crypto = require('crypto');

const router = express.Router();

// All admin routes require admin authentication
router.use(requireAdminAuth);

// Order-desk accounts are fenced to order-management endpoints only. This runs
// before every route below, so isolation holds even if a request bypasses the
// UI. Full admins pass straight through.
router.use(restrictOrderDesk);

// An account still on a password somebody else chose reaches nothing but
// whoami and the password change itself, whatever its role.
router.use(requirePasswordCurrent);

// Password change / reset. Mounted before the order-desk fence's other routes
// because it must stay reachable during a forced change.
router.use('/', require('./admin-password'));

// CHC staff accounts (super-admin only) and per-company customer users.
router.use('/users', require('./admin-users'));
router.use('/companies/:companyId/users', require('./company-users-admin'));
// Screenshot of an item / price update -> item rows (writes nothing; see the file).
router.use('/companies/:companyId/catalog-image', requireCompanyAccess, require('./admin-catalog-image'));

// People & activity: named groups, who ordered / how much, who signed in
// (the `activity` module). Reading is open to super_admin, the company's own
// admin and order_manager; group changes are full-admin only.
const { makePeopleRouter } = require('./people-activity');
function requirePeopleRead(req, res, next) {
    const role = req.admin && req.admin.role;
    if (role === 'super_admin' || isHeadOffice(role)) return next();
    if (role === 'admin' && req.admin.company_id === req.params.companyId) return next();
    return res.status(403).json({ error: 'Your account cannot view this customer\'s people and activity.' });
}
router.use('/companies/:companyId/people', makePeopleRouter({
    side: 'staff',
    companyIdOf: req => req.params.companyId,
    readGuards: [requirePeopleRead],
    manageGuards: [requireFullAdmin, requireCompanyAccess],
    onChange: (req, company, action, detail) => supabaseAdmin.from('audit_log').insert({
        admin_id: req.admin.id, action, entity_type: 'company', entity_id: company.id,
        details: detail, ip_address: req.ip
    })
}));

// Platform-level distributor onboarding (platform_admin only -- see
// routes/distributors-admin.js for why this is separate from super_admin).
router.use('/platform/distributors', require('./distributors-admin'));

// Identity bootstrap — lets the console (including an order-desk account) render
// the right view without exposing anything the account cannot already see.
router.get('/whoami', async (req, res) => {
    const distributorSettings = req.distributor ? req.distributor.settings : null;
    // Customers whose item list this order-desk account keeps (migration 079):
    // the console opens Customer Pricing for these.
    const catalogueIds = req.admin.role === 'order_desk'
        ? await require('../utils/catalogue-keepers').catalogueCompanyIds(req.admin.id) : [];
    res.json({
        catalogue_company_ids: catalogueIds,
        id: req.admin.id, name: req.admin.name, email: req.admin.email,
        role: req.admin.role, company_id: req.admin.company_id, branch_id: req.admin.branch_id,
        distributor_id: req.admin.distributor_id,
        distributor: req.distributor ? { id: req.distributor.id, name: req.distributor.name, slug: req.distributor.slug } : null,
        is_branch_manager: req.admin.is_branch_manager === true,
        // Drives the Orders screen's status dropdown and labels — see
        // utils/order-status.js. A distributor not in simplified mode (or no
        // distributor at all, e.g. a legacy token) gets the full status set,
        // unchanged from before this existed.
        order_status_options: statusOptionsFor(distributorSettings)
    });
});

/**
 * GET /api/admin/notes/inbox
 *
 * Every company's contact notes (see company_notes / routes/contact-notes-admin.js)
 * in one list, newest first — so a message doesn't only exist if a staff
 * member happens to open that one company's record. Scoped the same way as
 * everything else: super_admin and order_manager (head office) see every
 * company; order_desk sees only companies with a location one of its
 * assigned branches serves (narrowed further if it also has a customer
 * assignment — see utils/order-scope.js); a company-scoped admin sees only
 * its own company.
 */
router.get('/notes/inbox', async (req, res) => {
    try {
        let query = supabaseAdmin
            .from('company_notes')
            .select('id, company_id, location_id, author_type, author_name, author_email, text, read_at, created_at, companies(name)')
            .order('created_at', { ascending: false })
            .limit(100);

        const role = req.admin.role;
        if (role === 'order_desk') {
            const locIds = await staffLocationIds(req.admin);
            if (!locIds.length) return res.json({ notes: [], unread_count: 0 });
            const { data: locs } = await supabaseAdmin
                .from('company_locations').select('company_id').in('id', locIds);
            const companyIds = [...new Set((locs || []).map(l => l.company_id))];
            if (!companyIds.length) return res.json({ notes: [], unread_count: 0 });
            query = query.in('company_id', companyIds);
        } else if (role !== 'super_admin' && !isHeadOffice(role)) {
            query = query.eq('company_id', req.admin.company_id);
        }

        const { data: notes, error } = await query;
        if (error) throw error;

        // Which shop each message came from (the shop picked at sign-in).
        const locIdsOfNotes = [...new Set((notes || []).map(n => n.location_id).filter(Boolean))];
        const shopName = {};
        if (locIdsOfNotes.length) {
            const { data: shops } = await supabaseAdmin.from('company_locations').select('id, name').in('id', locIdsOfNotes);
            for (const l of shops || []) shopName[l.id] = l.name;
        }
        const shaped = (notes || []).map(n => ({
            id: n.id, company_id: n.company_id, company_name: n.companies?.name || '',
            author_type: n.author_type, author_name: n.author_name, author_email: n.author_email || null,
            location_name: (n.location_id && shopName[n.location_id]) || null, text: n.text,
            read_at: n.read_at, created_at: n.created_at
        }));
        res.json({ notes: shaped, unread_count: shaped.filter(n => n.author_type === 'customer' && !n.read_at).length });
    } catch (err) {
        console.error('Notes inbox error:', err);
        res.status(500).json({ error: 'Failed to load messages.' });
    }
});

// ============================================================
// refinishAI INVENTORY (optional module, per company)
//
// Mounted here rather than in server.js so the whole module can be added or
// removed without touching application bootstrap. The sub-router re-applies
// requireCompanyAccess itself.
// ============================================================
router.use('/companies/:companyId/inventory', require('./inventory-admin'));
router.use('/companies/:companyId/modules', require('./modules-admin'));
router.use('/companies/:companyId/po', require('./po-admin'));
router.use('/companies/:companyId/notes', require('./contact-notes-admin'));
router.use('/companies/:companyId/tax', require('./tax-admin'));
// PPG paint lines vs sundries: the report per company, and CHC's item corrections.
router.use('/', require('./report-groups-admin'));
// Uptime monitor results and alert list (super admin); see migrations/064.
router.use('/uptime', require('./uptime-admin'));
// Scans that found nothing, kept with a reason, and putting them right (migration 067).
router.use('/scan-exceptions', require('./scan-exceptions-admin'));
// A manager or admin correcting a finished count or a delivery (migration 069).
router.use('/companies/:companyId/stock-corrections', require('./stock-corrections-admin'));
router.use('/distributor-tax', require('./distributor-tax-admin'));
router.use('/billing', require('./billing-admin'));
router.use('/companies/:companyId/delivery-fee', require('./delivery-fee-admin'));
// What each CHC invoice actually charged (PPG / Sundries before tax), read from
// the invoice and saved by a person; and the customer's spend targets (migration 075).
router.use('/companies/:companyId/orders/:orderId/invoice-amounts', requireOrderAccess, require('./invoice-amounts-admin'));
router.use('/companies/:companyId/targets', requireCompanyAccess, require('./spend-targets').makeAdminRouter());
// Delivery-fee / fuel-surcharge rules and rebate rules, per company.
router.use('/companies/:companyId/fees-rebates', require('./fee-rules-admin'));
// Item requests across customers (migration 072); every staff role, scoped like Orders.
router.use('/item-requests', require('./item-requests-admin'));
// Which order steps email staff (Staff > Email notifications). Full admins change it.
router.use('/staff-email-settings', require('./staff-email-settings-admin'));
// Customers locked after too many wrong access codes, and the Unlock button.
router.use('/sign-in-locks', require('./sign-in-locks-admin'));
// Ordering rules and approval passcodes (migration 071).
router.use('/companies/:companyId/ordering-rules', require('./ordering-rules-admin'));
// Per-customer, per-item price editor. Its own role gate (super_admin, company
// admin, order_manager) and the matching ORDER_DESK_ALLOW entries in
// middleware/auth.js -- see the header of the route file.
router.use('/pricing', require('./price-editor-admin'));
router.use('/companies/:companyId/library', require('./item-library'));

// ============================================================
// DASHBOARD STATS
// ============================================================

// The full dashboard — sales, stock and repair work in one payload. Kept in
// its own file because it is read-only aggregation and shares nothing with the
// CRUD below. Order-desk accounts never reach it: restrictOrderDesk above is
// an allow-list and /dashboard is not on it.
router.use('/dashboard', require('./admin-dashboard'));

// Weekly adoption: which shops entered the console each week, what they ordered
// and who ordered it. Read-only; not on the order-desk allow-list.
router.use('/adoption', require('./admin-adoption'));

// Monthly brand sales reports (Assured's 3M report, to start): built on the 1st
// of each month, downloadable as Excel or PDF with the year to date. Read-only
// against orders; see routes/brand-reports-admin.js.
router.use('/brand-reports', require('./brand-reports-admin'));

// The master table — maintaining item_library rather than only reading it.
// Super-admin only, enforced inside that router. Mounted before the
// company-scoped routes so /master is never read as a company id.
router.use('/master', require('./master-table'));

// CHC master kits — the kit and its lines themselves, and switching a kit on
// or off for many customers at once. Super-admin only, enforced inside that
// router. Mounted before the company-scoped routes so /kits is never read as
// a company id.
router.use('/kits', require('./inventory-kits-master'));

// The Fusor-to-Norton/3M/SEM/Kent/Wurth crossover reference sheet: searched
// while curating a kit line's alternatives, and re-importable when CHC gets
// a new one. Super-admin only, enforced inside that router.
router.use('/crossover', require('./crossover-reference-admin'));

// Where AI is used, and every time it was (utils/ai-usage.js). Not on the
// order-desk allow-list; the usage log is super-admin only inside the router.
router.use('/ai', require('./ai-admin'));

/**
 * GET /api/admin/stats
 */
router.get('/stats', async (req, res) => {
    try {
        const isSuper = req.admin.role === 'super_admin';
        const companyFilter = isSuper ? {} : { company_id: req.admin.company_id };

        let companiesQuery = supabaseAdmin.from('companies').select('id', { count: 'exact', head: true });
        if (req.distributor) companiesQuery = companiesQuery.eq('distributor_id', req.distributor.id);
        if (!isSuper) companiesQuery = companiesQuery.eq('id', req.admin.company_id);
        const { count: totalCompanies } = await companiesQuery;

        let productsQuery = supabaseAdmin.from('products').select('id', { count: 'exact', head: true });
        if (!isSuper) productsQuery = productsQuery.eq('company_id', req.admin.company_id);
        const { count: totalProducts } = await productsQuery;

        const now = new Date().toISOString();
        let activePromos = 0;
        if (isSuper) {
            const { count } = await supabaseAdmin.from('promotions').select('id', { count: 'exact', head: true })
                .eq('is_active', true).lte('starts_at', now).gte('ends_at', now);
            activePromos = count;
        } else {
            // Separate queries to avoid .or() interpolation
            const { count: companyCount } = await supabaseAdmin.from('promotions').select('id', { count: 'exact', head: true })
                .eq('is_active', true).lte('starts_at', now).gte('ends_at', now).eq('company_id', req.admin.company_id);
            const { count: globalCount } = await supabaseAdmin.from('promotions').select('id', { count: 'exact', head: true })
                .eq('is_active', true).lte('starts_at', now).gte('ends_at', now).is('company_id', null);
            activePromos = (companyCount || 0) + (globalCount || 0);
        }

        // Orders this month
        const monthStart = new Date();
        monthStart.setDate(1);
        monthStart.setHours(0, 0, 0, 0);
        let ordersQuery = supabaseAdmin.from('orders').select('id, total', { count: 'exact' })
            .gte('created_at', monthStart.toISOString());
        if (!isSuper) ordersQuery = ordersQuery.eq('company_id', req.admin.company_id);
        const { data: monthOrders, count: ordersThisMonth } = await ordersQuery;

        const monthRevenue = (monthOrders || []).reduce((sum, o) => sum + parseFloat(o.total || 0), 0);

        res.json({
            total_companies: totalCompanies || 0,
            total_products: totalProducts || 0,
            active_promotions: activePromos || 0,
            orders_this_month: ordersThisMonth || 0,
            revenue_this_month: monthRevenue.toFixed(2)
        });

    } catch (err) {
        console.error('Stats error:', err);
        res.status(500).json({ error: 'Failed to load stats.' });
    }
});

// ============================================================
// COMPANY MANAGEMENT (Super Admin)
// ============================================================

/**
 * GET /api/admin/companies
 */
router.get('/companies', async (req, res) => {
    try {
        // A sales director picks a customer to add items to; they get the list
        // but not the settings / email configuration behind it.
        const salesDirector = req.admin.role === 'sales_director';
        let query = supabaseAdmin
            .from('companies')
            .select(salesDirector
                ? 'id, name, slug, logo_url, is_active, created_at, updated_at'
                : 'id, name, slug, logo_url, contact_email, email_config, settings, is_active, created_at, updated_at')
            .order('name');

        if (req.distributor) query = query.eq('distributor_id', req.distributor.id);

        if (req.admin.role !== 'super_admin' && !salesDirector) {
            query = query.eq('id', req.admin.company_id);
        }

        const { data, error } = await query;
        if (error) throw error;

        res.json({ companies: data || [] });
    } catch (err) {
        console.error('Companies list error:', err);
        res.status(500).json({ error: 'Failed to load companies.' });
    }
});

/**
 * POST /api/admin/companies
 */
router.post('/companies', requireSuperAdmin, async (req, res) => {
    try {
        const { name, contact_email, contact_phone, address, access_code, email_config, settings } = sanitizeObject(req.body);

        if (!name || !access_code) {
            return res.status(400).json({ error: 'Company name and access code are required.' });
        }

        const slug = generateSlug(name);

        // Check slug uniqueness (slugs are unique per distributor, not globally)
        let slugCheck = supabaseAdmin.from('companies').select('id').eq('slug', slug);
        if (req.distributor) slugCheck = slugCheck.eq('distributor_id', req.distributor.id);
        const { data: existing } = await slugCheck.single();

        if (existing) {
            return res.status(409).json({ error: 'A company with a similar name already exists.' });
        }

        // A licence can cap the number of customers (distributors.max_companies, migration 066).
        if (req.distributor && req.distributor.max_companies != null) {
            const { count } = await supabaseAdmin.from('companies').select('id', { count: 'exact', head: true }).eq('distributor_id', req.distributor.id);
            if ((count || 0) >= req.distributor.max_companies) {
                return res.status(409).json({ error: `Your refinishAI licence covers ${req.distributor.max_companies} customers. Contact refinishAI to add more.`, code: 'licence_limit' });
            }
        }

        const hashedCode = await bcrypt.hash(access_code, 12);

        const { data: company, error } = await supabaseAdmin
            .from('companies')
            .insert({
                name,
                slug,
                access_code: hashedCode,
                contact_email: contact_email || null,
                contact_phone: contact_phone || null,
                address: address || null,
                email_config: email_config || {},
                settings: settings || {},
                is_active: true,
                ...(req.distributor ? { distributor_id: req.distributor.id } : {})
            })
            .select()
            .single();

        if (error) throw error;

        // Log action
        await logAction(req.admin.id, 'company_created', 'company', company.id, { name }, req.ip);

        res.status(201).json({
            company: { ...company, access_code: undefined },
            access_code_set: true,
            store_url: `/store/${slug}`
        });

    } catch (err) {
        console.error('Create company error:', err);
        res.status(500).json({ error: 'Failed to create company.' });
    }
});

/**
 * PUT /api/admin/companies/:companyId
 */
router.put('/companies/:companyId', requireCompanyAccess, async (req, res) => {
    try {
        const { companyId } = req.params;
        const updates = sanitizeObject(req.body);
        const allowedFields = ['name', 'contact_email', 'contact_phone', 'address', 'email_config', 'settings', 'is_active'];

        const filtered = {};
        for (const key of allowedFields) {
            if (updates[key] !== undefined) filtered[key] = updates[key];
        }

        // If updating access code, hash it
        if (updates.access_code) {
            filtered.access_code = await bcrypt.hash(updates.access_code, 12);
        }

        // If updating name, update slug too
        if (filtered.name) {
            filtered.slug = generateSlug(filtered.name);
        }

        // Merge email_config with existing values instead of overwriting
        if (filtered.email_config) {
            const { data: existing } = await supabaseAdmin
                .from('companies')
                .select('email_config')
                .eq('id', companyId)
                .single();
            filtered.email_config = { ...(existing?.email_config || {}), ...filtered.email_config };
        }

        const { data, error } = await supabaseAdmin
            .from('companies')
            .update(filtered)
            .eq('id', companyId)
            .select('id, name, slug, logo_url, contact_email, email_config, is_active')
            .single();

        if (error) throw error;

        // The audit trail should show THAT the code changed, never the hash
        // itself -- a bcrypt hash isn't the plaintext code, but it still has
        // no business sitting in a JSONB column read by anyone with audit-log
        // access.
        await logAction(req.admin.id, 'company_updated', 'company', companyId,
            redactSecrets(filtered, ['access_code'], '(reset)'), req.ip);

        res.json({ company: data });

    } catch (err) {
        console.error('Update company error:', err);
        res.status(500).json({ error: 'Failed to update company.' });
    }
});

/**
 * POST /api/admin/companies/:companyId/logo
 */
router.post('/companies/:companyId/logo', requireCompanyAccess, logoUpload.single('logo'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No logo file provided.' });
        }

        const { companyId } = req.params;
        const ext = req.file.originalname.split('.').pop().toLowerCase();
        const filePath = `company-logos/${companyId}/logo.${ext}`;

        // Upload to Supabase Storage
        const { error: uploadError } = await supabaseAdmin.storage
            .from('company-logos')
            .upload(filePath, req.file.buffer, {
                contentType: req.file.mimetype,
                upsert: true
            });

        if (uploadError) throw uploadError;

        // Get public URL
        const { data: urlData } = supabaseAdmin.storage
            .from('company-logos')
            .getPublicUrl(filePath);

        // Update company record
        await supabaseAdmin
            .from('companies')
            .update({ logo_url: urlData.publicUrl })
            .eq('id', companyId);

        await logAction(req.admin.id, 'logo_uploaded', 'company', companyId, { filePath }, req.ip);

        res.json({ logo_url: urlData.publicUrl });

    } catch (err) {
        console.error('Logo upload error:', err);
        res.status(500).json({ error: 'Failed to upload logo.' });
    }
});

// ============================================================
// BRANDING (CHC Master Logo)
// ============================================================

/**
 * GET /api/admin/branding/logo
 * Get current master logo info from Supabase Storage
 */
router.get('/branding/logo', async (req, res) => {
    try {
        const { data: urlData } = supabaseAdmin.storage
            .from('company-logos')
            .getPublicUrl('platform/master-logo.png');

        // Check if the file actually exists by listing
        const { data: files } = await supabaseAdmin.storage
            .from('company-logos')
            .list('platform', { limit: 1, search: 'master-logo' });

        const exists = files && files.length > 0;
        res.json({
            exists,
            url: exists ? urlData.publicUrl + '?t=' + Date.now() : null,
            size: exists && files[0].metadata ? files[0].metadata.size : 0,
            updated: exists ? files[0].updated_at : null
        });
    } catch (err) {
        console.error('Branding logo info error:', err);
        res.status(500).json({ error: 'Failed to get logo info.' });
    }
});

/**
 * POST /api/admin/branding/logo
 * Upload/replace the CHC master logo to Supabase Storage (super_admin only)
 */
router.post('/branding/logo', requireSuperAdmin, logoUpload.single('logo'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No logo file provided.' });
        }

        const filePath = 'platform/master-logo.png';

        // Upload to Supabase Storage (upsert to overwrite)
        const { error: uploadError } = await supabaseAdmin.storage
            .from('company-logos')
            .upload(filePath, req.file.buffer, {
                contentType: req.file.mimetype,
                upsert: true
            });

        if (uploadError) throw uploadError;

        // Get public URL
        const { data: urlData } = supabaseAdmin.storage
            .from('company-logos')
            .getPublicUrl(filePath);

        await logAction(req.admin.id, 'master_logo_uploaded', 'branding', null, {
            originalName: req.file.originalname,
            size: req.file.size,
            mimetype: req.file.mimetype,
            url: urlData.publicUrl
        }, req.ip);

        res.json({
            message: 'Master logo updated successfully.',
            url: urlData.publicUrl,
            size: req.file.size
        });

    } catch (err) {
        console.error('Master logo upload error:', err);
        res.status(500).json({ error: 'Failed to upload master logo.' });
    }
});

// ============================================================
// COMPANY LOCATIONS MANAGEMENT
// ============================================================

/**
 * GET /api/admin/companies/:companyId/locations
 */
router.get('/companies/:companyId/locations', requireCompanyAccess, async (req, res) => {
    try {
        const { data, error } = await supabaseAdmin
            .from('company_locations')
            .select('*')
            .eq('company_id', req.params.companyId)
            .order('sort_order')
            .order('city')
            .order('name');

        if (error) throw error;
        res.json({ locations: data || [] });
    } catch (err) {
        console.error('Locations list error:', err);
        res.status(500).json({ error: 'Failed to load locations.' });
    }
});

/**
 * POST /api/admin/companies/:companyId/locations
 * Create a single location
 */
router.post('/companies/:companyId/locations', requireCompanyAccess, async (req, res) => {
    try {
        const location = sanitizeObject(req.body);
        location.company_id = req.params.companyId;

        if (!location.name) {
            return res.status(400).json({ error: 'Location name is required.' });
        }

        const { data, error } = await supabaseAdmin
            .from('company_locations')
            .insert(location)
            .select()
            .single();

        if (error) throw error;

        await logAction(req.admin.id, 'location_created', 'location', data.id, { name: data.name, city: data.city }, req.ip);
        res.status(201).json({ location: data });
    } catch (err) {
        console.error('Create location error:', err);
        res.status(500).json({ error: 'Failed to create location.' });
    }
});

/**
 * POST /api/admin/companies/:companyId/locations/bulk
 * Create multiple locations at once
 */
router.post('/companies/:companyId/locations/bulk', requireCompanyAccess, async (req, res) => {
    try {
        const { locations } = req.body;
        if (!locations || !Array.isArray(locations) || locations.length === 0) {
            return res.status(400).json({ error: 'No locations provided.' });
        }

        const companyId = req.params.companyId;
        const records = locations
            .map(l => typeof l === 'string' ? { name: l.trim() } : sanitizeObject(l))
            .filter(l => l.name)
            .map(l => ({ ...l, company_id: companyId }));

        if (records.length === 0) {
            return res.status(400).json({ error: 'No valid locations found.' });
        }

        const { data, error } = await supabaseAdmin
            .from('company_locations')
            .insert(records)
            .select();

        if (error) throw error;

        await logAction(req.admin.id, 'locations_bulk_created', 'location', null, {
            company_id: companyId, count: data.length
        }, req.ip);

        res.status(201).json({ locations: data, count: data.length });
    } catch (err) {
        console.error('Bulk create locations error:', err);
        res.status(500).json({ error: 'Failed to create locations.' });
    }
});

/**
 * PUT /api/admin/companies/:companyId/locations/:locationId
 */
router.put('/companies/:companyId/locations/:locationId', requireCompanyAccess, async (req, res) => {
    try {
        const updates = sanitizeObject(req.body);
        delete updates.id;
        delete updates.company_id;
        if (updates.supplier_branch_id === '') updates.supplier_branch_id = null;
        if (updates.orderer_names !== undefined) {
            // One name per entry: trimmed, no blanks, no repeats (case-insensitive), sensible size.
            const seen = new Set();
            updates.orderer_names = (Array.isArray(updates.orderer_names) ? updates.orderer_names : [])
                .map(n => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 80))
                .filter(n => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()))
                .slice(0, 60);
        }

        const { data, error } = await supabaseAdmin
            .from('company_locations')
            .update(updates)
            .eq('id', req.params.locationId)
            .eq('company_id', req.params.companyId)
            .select()
            .single();

        if (error) throw error;

        await logAction(req.admin.id, 'location_updated', 'location', data.id, updates, req.ip);
        res.json({ location: data });
    } catch (err) {
        console.error('Update location error:', err);
        res.status(500).json({ error: 'Failed to update location.' });
    }
});

/**
 * DELETE /api/admin/companies/:companyId/locations/:locationId
 */
router.delete('/companies/:companyId/locations/:locationId', requireCompanyAccess, async (req, res) => {
    try {
        const { error } = await supabaseAdmin
            .from('company_locations')
            .delete()
            .eq('id', req.params.locationId)
            .eq('company_id', req.params.companyId);

        if (error) throw error;

        await logAction(req.admin.id, 'location_deleted', 'location', req.params.locationId, {}, req.ip);
        res.json({ message: 'Location deleted.' });
    } catch (err) {
        console.error('Delete location error:', err);
        res.status(500).json({ error: 'Failed to delete location.' });
    }
});

// ============================================================
// CHC SUPPLIER BRANCHES (servicing branches + their notification emails)
// ============================================================
function parseBranchEmails(raw) {
    const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;]+/);
    return [...new Set(arr.map(e => String(e || '').trim().toLowerCase())
        .filter(e => e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))];
}

/** GET /api/admin/branches — list all CHC branches */
router.get('/branches', async (req, res) => {
    try {
        let bq = supabaseAdmin
            .from('supplier_branches')
            .select('id, name, emails, city, is_active')
            .order('name');
        if (staffDistributorId(req)) bq = bq.eq('distributor_id', staffDistributorId(req));
        const { data, error } = await bq;
        if (error) throw error;
        res.json({ branches: data || [] });
    } catch (err) {
        console.error('Branches list error:', err);
        res.status(500).json({ error: 'Failed to load branches.' });
    }
});

/** POST /api/admin/branches — create a branch */
router.post('/branches', requireSuperAdmin, async (req, res) => {
    try {
        const name = stripHtml(req.body.name);
        if (!name) return res.status(400).json({ error: 'Branch name is required.' });
        const { data, error } = await supabaseAdmin
            .from('supplier_branches')
            .insert({ name, city: stripHtml(req.body.city || '') || null, emails: parseBranchEmails(req.body.emails), ...(staffDistributorId(req) ? { distributor_id: staffDistributorId(req) } : {}) })
            .select()
            .single();
        if (error) throw error;
        await logAction(req.admin.id, 'branch_created', 'branch', data.id, { name }, req.ip);
        res.status(201).json({ branch: data });
    } catch (err) {
        console.error('Create branch error:', err);
        res.status(500).json({ error: 'Failed to create branch.' });
    }
});

/** PUT /api/admin/branches/:id — update a branch (name/city/emails/is_active) */
router.put('/branches/:id', requireSuperAdmin, async (req, res) => {
    try {
        const updates = { updated_at: new Date().toISOString() };
        if (req.body.name !== undefined) updates.name = stripHtml(req.body.name);
        if (req.body.city !== undefined) updates.city = stripHtml(req.body.city || '') || null;
        if (req.body.emails !== undefined) updates.emails = parseBranchEmails(req.body.emails);
        if (req.body.is_active !== undefined) updates.is_active = !!req.body.is_active;
        const { data, error } = await supabaseAdmin
            .from('supplier_branches')
            .update(updates)
            .eq('id', req.params.id)
            .eq('distributor_id', staffDistributorId(req) || '00000000-0000-0000-0000-000000000000')
            .select()
            .maybeSingle();
        if (!error && !data) return res.status(404).json({ error: 'Branch not found.' });
        if (error) throw error;
        await logAction(req.admin.id, 'branch_updated', 'branch', data.id, updates, req.ip);
        res.json({ branch: data });
    } catch (err) {
        console.error('Update branch error:', err);
        res.status(500).json({ error: 'Failed to update branch.' });
    }
});

/** DELETE /api/admin/branches/:id — delete a branch (locations are unassigned via FK) */
router.delete('/branches/:id', requireSuperAdmin, async (req, res) => {
    try {
        const { error } = await supabaseAdmin.from('supplier_branches').delete().eq('id', req.params.id)
            .eq('distributor_id', staffDistributorId(req) || '00000000-0000-0000-0000-000000000000');
        if (error) throw error;
        await logAction(req.admin.id, 'branch_deleted', 'branch', req.params.id, {}, req.ip);
        res.json({ message: 'Branch deleted.' });
    } catch (err) {
        console.error('Delete branch error:', err);
        res.status(500).json({ error: 'Failed to delete branch.' });
    }
});

/**
 * Upload an invoice file for an order. One implementation for both slots:
 *   - the first invoice            -> invoice_* columns
 *   - the follow-up invoice        -> followup_invoice_* columns, for the
 *     backordered items of a partial shipment
 * Stores the file privately and emails the same recipients as the order
 * confirmation.
 */
async function handleInvoiceUpload(req, res, { followup }) {
    try {
        if (!req.file) return res.status(400).json({ error: 'No invoice file provided.' });
        const { companyId, orderId } = req.params;

        // Separate PPG and Sundries invoices (migration 074): with the customer's
        // setting on, staff say which half this invoice is for. Without the
        // setting, or for a follow-up invoice, `group` is ignored and the upload
        // works exactly as it always has.
        const rawGroup = String((req.body && req.body.group) || '').trim().toLowerCase();
        if (rawGroup && !isSplitGroup(rawGroup)) return res.status(400).json({ error: 'Choose PPG or Sundries for this invoice.' });
        let group = null;
        if (rawGroup && !followup) {
            const { data: co } = await supabaseAdmin.from('companies').select('email_config').eq('id', companyId).single();
            if (splitEnabled(co)) group = rawGroup;
        }

        const orderCols = 'id, order_number, company_id, location_id, contact_email, followup_invoice_items';
        const splitCols = ', invoice_path, invoice_group, split_invoice_path, split_invoice_group';
        const { data: order, error: oErr } = await supabaseAdmin
            .from('orders').select(group ? orderCols + splitCols : orderCols)
            .eq('id', orderId).eq('company_id', companyId).single();
        if (group && oErr && /invoice_group|split_invoice/i.test(oErr.message || '')) {
            return res.status(409).json({ error: 'Separate PPG and Sundries invoices need migration 074_split_invoices.sql. Run it in Supabase first.' });
        }
        if (oErr || !order) return res.status(404).json({ error: 'Order not found for this company.' });
        const slot = group ? slotFor(order, group) : 'main';

        const ext = (req.file.originalname.split('.').pop() || 'pdf').toLowerCase();
        const fileKind = followup ? 'followup-invoice' : (group ? `${group}-invoice` : 'invoice');
        const storagePath = `${companyId}/${orderId}/${fileKind}-${Date.now()}.${ext}`;
        const { error: upErr } = await supabaseAdmin.storage.from('invoices')
            .upload(storagePath, req.file.buffer, { contentType: req.file.mimetype || 'application/octet-stream', upsert: true });
        if (upErr) { console.error('Invoice storage error:', upErr); return res.status(500).json({ error: 'Failed to store invoice file.' }); }

        const now = new Date().toISOString();
        const handled = {
            handled_by: req.admin.id,
            handled_by_name: req.admin.name || req.admin.email,
            handled_at: now
        };
        const patch = followup ? {
            followup_invoice_path: storagePath,
            followup_invoice_filename: stripHtml(req.file.originalname),
            followup_invoice_uploaded_at: now,
            followup_invoice_uploaded_by: req.admin.id,
            // Uploading one is the answer to "is it owed?": keep the order
            // consistent whether or not it was flagged as a backorder first.
            followup_invoice_due: true,
            followup_invoice_waived_at: null,
            followup_invoice_waived_by: null,
            followup_invoice_waived_note: null,
            ...handled
        } : slot === 'split' ? {
            split_invoice_path: storagePath,
            split_invoice_filename: stripHtml(req.file.originalname),
            split_invoice_uploaded_at: now,
            split_invoice_uploaded_by: req.admin.id,
            split_invoice_group: group,
            ...handled
        } : {
            invoice_path: storagePath,
            invoice_filename: stripHtml(req.file.originalname),
            invoice_uploaded_at: now,
            invoice_uploaded_by: req.admin.id,
            ...(group ? { invoice_group: group } : {}),
            ...handled
        };
        const selectCols = followup
            ? 'id, order_number, followup_invoice_filename, followup_invoice_uploaded_at'
            : slot === 'split'
                ? 'id, order_number, split_invoice_filename, split_invoice_uploaded_at, split_invoice_group'
                : 'id, order_number, invoice_filename, invoice_uploaded_at' + (group ? ', invoice_group' : '');
        const { data: updated, error: updErr } = await supabaseAdmin.from('orders')
            .update(patch).eq('id', orderId).select(selectCols).single();
        if (updErr) throw updErr;

        await logAction(req.admin.id, followup ? 'followup_invoice_uploaded' : 'invoice_uploaded', 'order', orderId,
            { filename: req.file.originalname, ...(group ? { group, slot } : {}) }, req.ip);
        const groupLabel = group ? SPLIT_LABEL[group] : null;

        // Notify the same recipients as the order confirmation (company + managers + branch).
        // A customer with "attach invoices" switched on (email_config.attach_invoice)
        // gets the file itself on their side; CHC branch staff still get the notice.
        let attached = false;
        try {
            const { to: recipients, replyTo, customerTo, staffTo } = await resolveOrderRecipients(order, { step: 'invoice_ready' });
            if (recipients.length) {
                const { data: company } = await supabaseAdmin.from('companies').select('name, slug, email_config').eq('id', companyId).single();
                // Always a full web address: with APP_URL unset this used to be just
                // "/store/<slug>", which Outlook tries to open as a file on the PC
                // ("The system cannot find the file specified", Leons, Dec 2026).
                const siteBase = (process.env.APP_URL || process.env.PUBLIC_URL || 'https://chcsale.com').replace(/\/$/, '');
                const retrieveUrl = `${siteBase}/store/${company?.slug || ''}`;
                const base = {
                    replyTo,
                    order: { order_number: order.order_number, id: order.id },
                    companyName: company?.name || '', retrieveUrl,
                    followUp: followup, backorderItems: followup ? (order.followup_invoice_items || []) : undefined,
                    invoiceLabel: groupLabel || undefined
                };
                const fail = e => console.error('Invoice email failed (non-blocking):', e.message);
                const custList = Array.isArray(customerTo) ? customerTo : [];
                if (company?.email_config?.attach_invoice === true && custList.length) {
                    attached = true;
                    const safeName = (stripHtml(req.file.originalname || '').replace(/[^\w.\- ]+/g, '_').slice(0, 120)) || `invoice.${ext}`;
                    sendInvoiceReady({ ...base, to: custList,
                        attachment: { buffer: req.file.buffer, filename: safeName, mime: req.file.mimetype || 'application/pdf' } }).catch(fail);
                    // Staff who are also on the customer's list already have it; don't email them twice.
                    const staffOnly = (Array.isArray(staffTo) ? staffTo : []).filter(e => !custList.includes(e));
                    if (staffOnly.length) sendInvoiceReady({ ...base, to: staffOnly }).catch(fail);
                } else {
                    sendInvoiceReady({ ...base, to: recipients }).catch(fail);
                }
            }
        } catch (e) { console.error('Invoice recipients error:', e.message); }

        res.json({
            message: (followup ? 'Follow-up invoice uploaded and recipients notified.'
                : groupLabel ? `${groupLabel} invoice uploaded and recipients notified.` : 'Invoice uploaded and recipients notified.') +
                (attached ? ' The customer\'s email has the invoice attached.' : ''),
            order: updated
        });
    } catch (err) {
        console.error('Invoice upload error:', err);
        res.status(500).json({ error: followup ? 'Failed to upload the follow-up invoice.' : 'Failed to upload invoice.' });
    }
}

/**
 * POST /api/admin/companies/:companyId/orders/:orderId/invoice
 * A CHC employee uploads the order's invoice.
 */
router.post('/companies/:companyId/orders/:orderId/invoice', requireOrderAccess, invoiceUpload.single('invoice'),
    (req, res) => handleInvoiceUpload(req, res, { followup: false }));

/**
 * POST /api/admin/companies/:companyId/orders/:orderId/followup-invoice
 * The second invoice, for the backordered items of a partial shipment. Works
 * exactly like the first, and replaces only the follow-up (never the first).
 */
router.post('/companies/:companyId/orders/:orderId/followup-invoice', requireOrderAccess, invoiceUpload.single('invoice'),
    (req, res) => handleInvoiceUpload(req, res, { followup: true }));

/**
 * GET /api/admin/companies/:companyId/orders/:orderId/invoice
 * Short-lived signed URL so branch staff can view/verify the uploaded invoice.
 */
router.get('/companies/:companyId/orders/:orderId/invoice', requireOrderAccess, async (req, res) => {
    try {
        const { companyId, orderId } = req.params;
        // ?which=split is the second half's invoice (separate PPG and Sundries invoices).
        const split = req.query.which === 'split';
        const { data: order, error } = await supabaseAdmin
            .from('orders').select(split ? 'split_invoice_path, split_invoice_filename' : 'invoice_path, invoice_filename')
            .eq('id', orderId).eq('company_id', companyId).single();
        const path = order && (split ? order.split_invoice_path : order.invoice_path);
        if (error || !order || !path) return res.status(404).json({ error: 'No invoice on file for this order.' });
        const { data: signed, error: sErr } = await supabaseAdmin.storage.from('invoices')
            .createSignedUrl(path, 300);  // inline: opens the PDF in the browser instead of forcing a desktop download
        if (sErr || !signed) return res.status(500).json({ error: 'Failed to prepare invoice download.' });
        res.json({ url: signed.signedUrl, filename: split ? order.split_invoice_filename : order.invoice_filename });
    } catch (err) {
        console.error('Admin invoice fetch error:', err);
        res.status(500).json({ error: 'Failed to get invoice.' });
    }
});

/**
 * GET /api/admin/companies/:companyId/orders/:orderId/followup-invoice
 * Short-lived signed URL for the follow-up invoice.
 */
router.get('/companies/:companyId/orders/:orderId/followup-invoice', requireOrderAccess, async (req, res) => {
    try {
        const { companyId, orderId } = req.params;
        const { data: order, error } = await supabaseAdmin
            .from('orders').select('followup_invoice_path, followup_invoice_filename')
            .eq('id', orderId).eq('company_id', companyId).single();
        if (error || !order || !order.followup_invoice_path) return res.status(404).json({ error: 'No follow-up invoice on file for this order.' });
        const { data: signed, error: sErr } = await supabaseAdmin.storage.from('invoices')
            .createSignedUrl(order.followup_invoice_path, 300);
        if (sErr || !signed) return res.status(500).json({ error: 'Failed to prepare invoice download.' });
        res.json({ url: signed.signedUrl, filename: order.followup_invoice_filename });
    } catch (err) {
        console.error('Admin follow-up invoice fetch error:', err);
        res.status(500).json({ error: 'Failed to get the follow-up invoice.' });
    }
});

/**
 * True while an order owes a follow-up invoice: a partial shipment with
 * backorder was recorded, and neither an invoice nor a "not needed" decision
 * has been recorded since.
 */
function followupOwed(order) {
    return !!(order && order.followup_invoice_due && !order.followup_invoice_filename);
}

const FOLLOWUP_REQUIRED = {
    error: 'This order shipped partially and still needs its follow-up invoice. Upload it first, or choose "Follow-up invoice not needed".',
    code: 'followup_invoice_required'
};

/**
 * PUT /api/admin/companies/:companyId/orders/:orderId/followup-invoice/waive
 * "No follow-up invoice is needed" (e.g. the backorder was cancelled). Clears
 * the reminder and records who said so, and why, in the order history.
 */
router.put('/companies/:companyId/orders/:orderId/followup-invoice/waive', requireOrderAccess, async (req, res) => {
    try {
        const { companyId, orderId } = req.params;
        const note = stripHtml(req.body?.note || '').slice(0, 300);
        const { data: order, error: oErr } = await supabaseAdmin
            .from('orders').select('id, order_number, followup_invoice_due, followup_invoice_filename, status, status_history')
            .eq('id', orderId).eq('company_id', companyId).single();
        if (oErr || !order) return res.status(404).json({ error: 'Order not found for this company.' });
        if (!followupOwed(order)) return res.status(409).json({ error: 'This order is not waiting on a follow-up invoice.' });

        const now = new Date().toISOString();
        const history = order.status_history || [];
        history.push({
            status: order.status, timestamp: now, updated_by: req.admin.email,
            note: 'Follow-up invoice not needed' + (note ? ': ' + note : '')
        });
        const { error } = await supabaseAdmin.from('orders').update({
            followup_invoice_due: false,
            followup_invoice_waived_at: now,
            followup_invoice_waived_by: req.admin.id,
            followup_invoice_waived_note: note || null,
            status_history: history
        }).eq('id', orderId);
        if (error) throw error;
        await logAction(req.admin.id, 'followup_invoice_waived', 'order', orderId, { note }, req.ip);
        res.json({ message: 'Updated \u2014 no follow-up invoice is needed for this order.' });
    } catch (err) {
        console.error('Follow-up invoice waive error:', err);
        res.status(500).json({ error: 'Failed to update the order.' });
    }
});

// ============================================================
// CATALOG / PRODUCT MANAGEMENT
// ============================================================

// The database hands back at most 1,000 rows per select, whatever limit is
// asked for. The Products screen asks for a whole catalogue at once, so a
// single select silently stopped at row 1,000 (sorted by brand): for every
// customer with more than 1,000 items, PPG / EHP and every brand after it
// were simply missing. Read in pages of 1,000 instead, up to this many.
const ADMIN_PRODUCTS_MAX = 20000;
const DB_PAGE = 1000;
const BARCODE_BATCH = 200;   // ids per .in() so the request URL stays short

/**
 * GET /api/admin/companies/:companyId/products
 */
router.get('/companies/:companyId/products', requireCompanyAccess, async (req, res) => {
    try {
        const { page = 1, limit = 100, brand, category, search, includeInactive } = req.query;
        const want = Math.min(ADMIN_PRODUCTS_MAX, Math.max(1, parseInt(limit) || 100));
        const offset = (Math.max(1, parseInt(page) || 1) - 1) * want;

        const build = () => {
            let query = supabaseAdmin
                .from('products')
                .select('*', { count: 'exact' })
                .eq('company_id', req.params.companyId)
                .order('brand')
                .order('name')
                // A tie-breaker, so paging through equal brand+name never skips or repeats a row.
                .order('id');
            if (!includeInactive) query = query.eq('is_active', true);
            // EHP / OneChoice / Shopline are product lines filed under another brand (PPG):
            // choosing one shows every item in the line, as it does on the storefront.
            if (brand) query = applyBrandFilter(query, brand);
            if (category) query = query.eq('category', category);
            const term = searchTerm(search);
            if (term) query = query.or(`name.ilike.%${term}%,sku.ilike.%${term}%`);
            return query;
        };

        const products = [];
        let count = null;
        for (let from = offset; from < offset + want; from += DB_PAGE) {
            const to = Math.min(from + DB_PAGE, offset + want) - 1;
            const { data, error, count: c } = await build().range(from, to);
            if (error) throw error;
            if (count === null) count = c;
            products.push(...(data || []));
            if (!data || data.length < to - from + 1) break;
        }

        // Barcodes live in their own table because one product can carry
        // several (a manufacturer code and an inner-pack code, or one we
        // generated). Fetched separately rather than embedded so a failure
        // to read them degrades to "no barcode shown" instead of failing the
        // whole catalogue.
        if (products.length) {
            const byProduct = new Map();
            for (let i = 0; i < products.length; i += BARCODE_BATCH) {
                const { data: codes } = await supabaseAdmin
                    .from('product_barcodes')
                    .select('product_id, barcode, symbology, is_primary, is_internal')
                    .in('product_id', products.slice(i, i + BARCODE_BATCH).map(p => p.id));
                for (const c of codes || []) {
                    if (!byProduct.has(c.product_id)) byProduct.set(c.product_id, []);
                    byProduct.get(c.product_id).push(c);
                }
            }
            for (const p of products) {
                const list = byProduct.get(p.id) || [];
                p.barcodes = list;
                const primary = list.find(c => c.is_primary) || list[0] || null;
                p.barcode = primary ? primary.barcode : null;
                p.barcode_is_internal = primary ? !!primary.is_internal : false;
            }
        }

        res.json({ products, total: count, page: parseInt(page) || 1, limit: want });

    } catch (err) {
        console.error('Admin products error:', err);
        res.status(500).json({ error: 'Failed to load products.' });
    }
});

/**
 * PUT /api/admin/companies/:companyId/products/:productId/barcode
 *
 * Set or replace the barcode a scanner will find for this product.
 *
 * Scoped to the company on purpose: two customers may legitimately hold the
 * same manufacturer barcode on their own copy of the same part, but within one
 * customer a code must identify exactly one product or scanning is a coin
 * toss. That is the only uniqueness this enforces.
 */
router.put('/companies/:companyId/products/:productId/barcode', requireCompanyAccess, async (req, res) => {
    try {
        const { companyId, productId } = req.params;
        if (!isValidUUID(productId)) return res.status(400).json({ error: 'Invalid product id.' });

        const { data: product } = await supabaseAdmin.from('products')
            .select('id, company_id, sku, name').eq('id', productId).maybeSingle();
        if (!product || product.company_id !== companyId) {
            return res.status(404).json({ error: 'That product is not in this company\'s catalogue.' });
        }

        const raw = stripHtml(String(req.body.barcode || '')).trim();

        // An empty value removes the barcode. Deliberate and explicit — the
        // caller has to send an empty string, so it cannot happen by omission.
        if (!raw) {
            await supabaseAdmin.from('product_barcodes').delete().eq('product_id', productId);
            await logAction(req.admin.id, 'product_barcode_cleared', 'product', productId,
                            { sku: product.sku }, req.ip);
            return res.json({ message: `Barcode removed from ${product.sku}.`, barcode: null });
        }

        if (!/^[0-9A-Za-z\-]{4,48}$/.test(raw)) {
            return res.status(400).json({ error: 'A barcode should be 4–48 characters, digits and letters only.' });
        }

        // Refuse a code already on a different product in this catalogue.
        //
        // Deliberately two plain queries rather than one embedded select. An
        // embed here silently returns nothing when the relation cannot be
        // resolved, and a uniqueness check that silently finds nothing is a
        // uniqueness check that always passes — which is exactly how the first
        // version of this shipped and let a duplicate through.
        const { data: holders } = await supabaseAdmin.from('product_barcodes')
            .select('product_id').eq('barcode', raw);
        const otherIds = [...new Set((holders || [])
            .map(h => h.product_id).filter(id => id && id !== productId))];
        if (otherIds.length) {
            const { data: owners } = await supabaseAdmin.from('products')
                .select('id, sku, name, company_id').in('id', otherIds);
            const inThisCompany = (owners || []).find(o => o.company_id === companyId);
            if (inThisCompany) {
                return res.status(409).json({
                    error: `${raw} is already on ${inThisCompany.sku} — ${inThisCompany.name}. ` +
                           'One code cannot mean two products, or a scan cannot tell them apart.'
                });
            }
        }

        await supabaseAdmin.from('product_barcodes').delete().eq('product_id', productId).eq('is_primary', true);
        const { data, error } = await supabaseAdmin.from('product_barcodes')
            .insert({
                product_id: productId, barcode: raw,
                // Length is the only honest signal we have about the symbology.
                symbology: detectSymbology(raw),
                is_primary: true, source: 'manual',
                // An internal code is one we invented for an item with no
                // manufacturer barcode. A typed one is assumed real.
                is_internal: false
            })
            .select().single();
        if (error) throw error;

        await logAction(req.admin.id, 'product_barcode_set', 'product', productId,
                        { sku: product.sku, barcode: raw }, req.ip);
        res.json({ message: `${raw} set on ${product.sku}.`, barcode: data });

    } catch (err) {
        console.error('Set barcode error:', err);
        res.status(500).json({ error: 'Failed to set that barcode.' });
    }
});

/**
 * POST /api/admin/companies/:companyId/products
 * Create a single product
 */
router.post('/companies/:companyId/products', requireCompanyAccess, async (req, res) => {
    try {
        const product = sanitizeObject(req.body);
        product.company_id = req.params.companyId;

        const { data, error } = await supabaseAdmin
            .from('products')
            .insert(product)
            .select()
            .single();

        if (error) throw error;

        await logAction(req.admin.id, 'product_created', 'product', data.id, { name: data.name }, req.ip);
        res.status(201).json({ product: data });

    } catch (err) {
        console.error('Create product error:', err);
        res.status(500).json({ error: 'Failed to create product.' });
    }
});

/**
 * PUT /api/admin/companies/:companyId/products/:productId
 */
router.put('/companies/:companyId/products/:productId', requireCompanyAccess, async (req, res) => {
    try {
        const updates = sanitizeObject(req.body);
        delete updates.id;
        delete updates.company_id;

        // Prices go through PUT /pricing/companies/:id/products/:id/price, which
        // enforces the PPG list-price lock, the price-sanity rule and the audit
        // trail. This generic update used to be a way round all three.
        const PRICE_FIELDS = ['price', 'previous_price', 'price_on_request'];
        if (PRICE_FIELDS.some(f => Object.prototype.hasOwnProperty.call(updates, f))) {
            return res.status(400).json({ error: 'Prices are edited from Customer Pricing, not here.' });
        }

        const { data, error } = await supabaseAdmin
            .from('products')
            .update(updates)
            .eq('id', req.params.productId)
            .eq('company_id', req.params.companyId)
            .select()
            .single();

        if (error) throw error;

        await logAction(req.admin.id, 'product_updated', 'product', data.id, updates, req.ip);
        res.json({ product: data });

    } catch (err) {
        console.error('Update product error:', err);
        res.status(500).json({ error: 'Failed to update product.' });
    }
});

/**
 * GET /api/admin/companies/:companyId/products/filters
 * Get distinct brands and categories for filter UI
 */
router.get('/companies/:companyId/products/filters', requireCompanyAccess, async (req, res) => {
    try {
        const companyId = req.params.companyId;

        // Read the whole catalogue a page at a time: one select stops at the database's
        // 1,000-row cap, which silently dropped brands once a catalogue grew. The name
        // and part number come too, because a product line (EHP, OneChoice, Shopline)
        // is recognised from them, not only from the brand.
        const rows = [];
        for (let from = 0; ; from += 1000) {
            const { data, error } = await supabaseAdmin
                .from('products')
                .select('brand, category, name, sku')
                .eq('company_id', companyId)
                .order('id')
                .range(from, from + 999);
            if (error) throw error;
            rows.push(...(data || []));
            if (!data || data.length < 1000) break;
        }

        const brands = lineBrandOptions(rows);
        const categories = [...new Set(rows.map(r => r.category).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

        res.json({ brands, categories, lines: lineDefinitions() });
    } catch (err) {
        console.error('Product filters error:', err);
        res.status(500).json({ error: 'Failed to load filters.' });
    }
});

/**
 * POST /api/admin/companies/:companyId/products/bulk-delete
 * Delete multiple products by IDs
 */
router.post('/companies/:companyId/products/bulk-delete', requireCompanyAccess, async (req, res) => {
    try {
        const { product_ids, delete_all, filters } = req.body;
        const companyId = req.params.companyId;

        if (delete_all) {
            // Delete all products matching current filters
            let query = supabaseAdmin
                .from('products')
                .delete()
                .eq('company_id', companyId);

            if (filters) {
                if (filters.brand) query = applyBrandFilter(query, filters.brand);
                if (filters.category) query = query.eq('category', filters.category);
                const term = searchTerm(filters.search);
                if (term) query = query.or(`name.ilike.%${term}%,sku.ilike.%${term}%`);
            }

            const { data, error } = await query.select('id');
            if (error) throw error;

            const count = data ? data.length : 0;
            await logAction(req.admin.id, 'products_bulk_deleted', 'product', null, {
                company_id: companyId, count, filters: filters || 'all'
            }, req.ip);

            return res.json({ message: `${count} products deleted.`, count });
        }

        if (!product_ids || !Array.isArray(product_ids) || product_ids.length === 0) {
            return res.status(400).json({ error: 'No product IDs provided.' });
        }

        if (product_ids.length > 500) {
            return res.status(400).json({ error: 'Maximum 500 products per bulk delete.' });
        }

        const { data, error } = await supabaseAdmin
            .from('products')
            .delete()
            .eq('company_id', companyId)
            .in('id', product_ids)
            .select('id');

        if (error) throw error;

        const count = data ? data.length : 0;
        await logAction(req.admin.id, 'products_bulk_deleted', 'product', null, {
            company_id: companyId, count, product_ids: product_ids.slice(0, 10)
        }, req.ip);

        res.json({ message: `${count} products deleted.`, count });

    } catch (err) {
        console.error('Bulk delete error:', err);
        res.status(500).json({ error: 'Failed to delete products.' });
    }
});

/**
 * DELETE /api/admin/companies/:companyId/products/:productId
 * Delete a single product
 */
router.delete('/companies/:companyId/products/:productId', requireCompanyAccess, async (req, res) => {
    try {
        const { error } = await supabaseAdmin
            .from('products')
            .delete()
            .eq('id', req.params.productId)
            .eq('company_id', req.params.companyId);

        if (error) throw error;

        await logAction(req.admin.id, 'product_deleted', 'product', req.params.productId, {}, req.ip);
        res.json({ message: 'Product deleted.' });

    } catch (err) {
        console.error('Delete product error:', err);
        res.status(500).json({ error: 'Failed to delete product.' });
    }
});

/**
 * POST /api/admin/companies/:companyId/catalog-upload
 * Bulk upload products via CSV or XLSX
 */
router.post('/companies/:companyId/catalog-upload', requireCompanyAccess, catalogUpload.single('catalog'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No catalog file provided.' });
        }

        const { companyId } = req.params;
        const ext = req.file.originalname.split('.').pop().toLowerCase();
        // Preview mode (dry run): analyze and report, write nothing.
        const dryRun = ['1', 'true', 'yes'].includes(String(req.body.dry_run || req.query.preview || '').toLowerCase());
        // A sales director adds and updates items; replacing a customer's whole
        // catalog is a full-admin action.
        const salesDirector = req.admin.role === 'sales_director';
        const mode = !salesDirector && String(req.body.mode || 'merge').toLowerCase() === 'replace' ? 'replace' : 'merge';
        // PPG LIST-PRICE RULE
        //
        // PPG prices are not per customer: one list price applies everywhere.
        // That rule used to be sourced from ONE customer's catalogue by
        // hard-coded id — so a price was only correct for as long as that
        // customer's own list was, and nobody else could see where the number
        // came from. The master table is the source now: it is the thing
        // everyone already agrees is authoritative, it is editable on its own
        // screen, and every change to it is logged.
        //
        // Matched on sku_key, not on the raw SKU, so MMM-06652 and MMM06652
        // are the same part here as they are everywhere else.
        //
        // unlock_ppg still lets an admin upload a deliberate exception.
        const unlockPPG = !salesDirector && ['1','true','yes'].includes(String(req.body.unlock_ppg || '').toLowerCase());
        const masterPPG = {};
        {
            for (let from = 0; ; from += 1000) {
                const { data: mp } = await libraryTable(req)
                    .select('sku_key, list_price')
                    .ilike('brand', 'ppg')
                    .range(from, from + 999);
                const batch = mp || [];
                batch.forEach(r => {
                    if (r.sku_key && Number(r.list_price) > 0) masterPPG[r.sku_key] = Number(r.list_price);
                });
                if (batch.length < 1000) break;
            }
        }
        const skuKeyOf = v => String(v || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();

        let rows = [];
        const errors = [];

        // Parse file
        // Which column is which is worked out from the headings and the data
        // itself (utils/sheet-detect.js). A person can override it from the
        // preview: column_map = {"sku":0,"name":1,"price":4,"previous_price":null}
        // (0-based column positions) and header_row = the line the headings
        // are on (0 = none).
        const readOpts = {};
        if (req.body.column_map) {
            try {
                const cm = typeof req.body.column_map === 'object' ? req.body.column_map : JSON.parse(String(req.body.column_map));
                if (!cm || typeof cm !== 'object' || Array.isArray(cm)) throw new Error('shape');
                readOpts.columnMap = {};
                for (const [role, idx] of Object.entries(cm)) {
                    if (!SHEET_ROLES.includes(role)) continue;
                    if (idx === null) { readOpts.columnMap[role] = null; continue; }
                    if (!Number.isInteger(idx) || idx < 0 || idx > 200) throw new Error('index');
                    readOpts.columnMap[role] = idx;
                }
            } catch (_) {
                return res.status(400).json({ error: 'The column choices could not be read. Re-preview and try again.' });
            }
        }
        if (req.body.header_row !== undefined && req.body.header_row !== '') {
            const hr = Number(req.body.header_row);
            if (!Number.isInteger(hr) || hr < 0 || hr > 500) return res.status(400).json({ error: 'The heading line must be a whole number (0 if there are no headings).' });
            readOpts.headerRow = hr;
        }
        if (ext === 'csv') {
            rows = await parseCSV(req.file.buffer, readOpts);
        } else if (ext === 'xlsx' || ext === 'xls') {
            rows = parseExcel(req.file.buffer, readOpts);
        } else {
            return res.status(400).json({ error: 'Unsupported file type for catalog import. Use CSV or XLSX.' });
        }
        const sheetMeta = rows.meta || {};
        // How the file was read, in a form the preview screen can show and edit.
        const mappingInfo = {
            header_row: sheetMeta.header_row || 0,
            mapping: sheetMeta.mapping || {},
            sources: sheetMeta.sources || {},
            columns: sheetMeta.columns || [],
            preview: sheetMeta.preview || [],
            warnings: sheetMeta.warnings || [],
            repaired: sheetMeta.repaired || 0,
            skipped_no_name: sheetMeta.skipped_no_name || 0,
            no_price: !!sheetMeta.no_price,
            sheet: sheetMeta.sheet || null,
            delimiter: sheetMeta.delimiter || null
        };

        if (rows.length === 0) {
            const need = (sheetMeta.missing || []).map(m => m === 'name' ? 'product name' : 'price');
            return res.status(422).json({
                error: need.length
                    ? `Couldn't tell which column holds the ${need.join(' and the ')}. Choose the columns below and preview again.`
                    : 'No data rows found in the file.',
                needs_mapping: need.length > 0,
                mapping_info: mappingInfo
            });
        }
        if (rows.length > 10000) {
            return res.status(400).json({ error: 'Maximum 10,000 rows per upload.' });
        }

        // Normalize column headers
        const vendor = String(req.body.vendor || '').replace(/[<>]/g, '').trim().slice(0, 80);
        const normalizedRows = rows.map((row, idx) => {
            try {
                return normalizeProductRow(row, { vendor, allowNoPrice: !!sheetMeta.no_price });
            } catch (e) {
                errors.push({ row: row.__row || idx + 2, sku: String((row.__v && row.__v.sku) || row['Item #'] || row['SKU'] || row['sku'] || '').slice(0, 40), error: e.message });
                return null;
            }
        }).filter(Boolean);

        // Upsert products. Identity is the part number (formatting ignored), never the name:
        // a part the manufacturer has re-worded is the SAME part, and an item whose wording
        // matches something already here under another part number is held for a decision
        // instead of being added twice.
        let inserted = 0, updated = 0, priceChanges = 0, skipped = 0;
        const sampleChanges = [];

        // Replace mode: wipe the company's existing catalog first (product_barcodes cascade on delete).
        let deleted = 0;
        if (mode === 'replace') {
            const { count } = await supabaseAdmin.from('products')
                .select('id', { count: 'exact', head: true }).eq('company_id', companyId);
            deleted = count || 0;
            if (!dryRun) await supabaseAdmin.from('products').delete().eq('company_id', companyId);
        }

        // The person's calls on flagged items: { "<part number>": "add" | "update" | "replace_sku" | "skip" }
        const DECISIONS = ['add', 'update', 'replace_sku', 'skip'];
        const decisions = {};
        if (req.body.decisions) {
            try {
                const dj = typeof req.body.decisions === 'object' ? req.body.decisions : JSON.parse(String(req.body.decisions));
                if (!dj || typeof dj !== 'object' || Array.isArray(dj)) throw new Error('shape');
                for (const [k, v] of Object.entries(dj)) {
                    if (!DECISIONS.includes(v)) throw new Error('action');
                    decisions[skuKeyOf(k)] = v;
                }
            } catch (_) {
                return res.status(400).json({ error: 'The choices for flagged items could not be read. Preview again and retry.' });
            }
        }

        // What the company already has (nothing, when the whole catalog is being replaced).
        const existingProducts = [];
        if (mode === 'merge') {
            for (let from = 0; ; from += 1000) {
                const { data: batch } = await supabaseAdmin.from('products')
                    .select('id, sku, name, price, price_on_request')
                    .eq('company_id', companyId)
                    .range(from, from + 999);
                (batch || []).forEach(b => existingProducts.push(b));
                if (!batch || batch.length < 1000) break;
            }
        }
        const catalogIndex = buildCatalogIndex(existingProducts);

        // Optional: price NEW parts that the file carries no price for from the master list.
        const priceFromMaster = ['1', 'true', 'yes'].includes(String(req.body.price_from_master || '').toLowerCase());
        const masterAny = {};
        let pricedFromMaster = 0, addedUnpriced = 0, renamedCount = 0, held = 0, fileDuplicates = 0, replacedSku = 0;
        const unpricedSamples = [];
        const review = [];
        const renameLog = [];
        if (priceFromMaster) {
            const needKeys = [...new Set(normalizedRows.filter(r => !(Number(r.price) > 0)).map(r => skuKeyOf(r.sku)).filter(Boolean))];
            for (let i = 0; i < needKeys.length; i += 200) {
                const { data: mp } = await libraryTable(req).select('sku_key, list_price').in('sku_key', needKeys.slice(i, i + 200));
                (mp || []).forEach(r => { if (r.sku_key && Number(r.list_price) > 0 && masterAny[r.sku_key] === undefined) masterAny[r.sku_key] = Number(r.list_price); });
            }
        }

        const seenInFile = new Set();
        for (const row of normalizedRows) {
            row.company_id = companyId;

            const skuK = skuKeyOf(row.sku);
            // The same part number twice in one file: the first line counts.
            if (skuK) {
                if (seenInFile.has(skuK)) { fileDuplicates++; continue; }
                seenInFile.add(skuK);
            }

            // Every company gets the master's PPG list price — including the
            // one that used to be the source of it. One rule, one place, no
            // customer who is quietly special.
            if (!unlockPPG && skuK && masterPPG[skuK] !== undefined) {
                row.price = masterPPG[skuK];
                if (!row.brand || row.brand === 'Uncategorized') row.brand = 'PPG';
            }

            const choice = skuK ? decisions[skuK] : undefined;
            const cls = classifyCatalogRow(row, catalogIndex);
            let existing = null;
            let nameApproved = true;
            let skuReplaced = false;

            if (cls.type === 'match') {
                existing = cls.existing;
                row.sku = existing.sku;                                  // keep the part number as the company stores it
                if (cls.renamed) {
                    const action = choice === 'skip' ? 'skip' : 'update';  // same part number: rename is the default
                    review.push({ type: 'renamed', sku: existing.sku, old_name: existing.name, new_name: row.name, action });
                    if (action === 'update') { renamedCount++; if (renameLog.length < 100) renameLog.push({ sku: existing.sku, from: existing.name, to: row.name }); }
                    else nameApproved = false;
                }
            } else if (cls.type === 'possible_duplicate') {
                const action = choice || 'hold';
                review.push({
                    type: 'possible_duplicate', sku: row.sku || '', name: row.name, action,
                    matches: cls.matches.map(m => ({ sku: m.sku, name: m.name }))
                });
                if (action === 'hold') { held++; continue; }
                if (action === 'skip') continue;
                if (action === 'replace_sku') { existing = cls.matches[0]; skuReplaced = true; replacedSku++; }
                // 'add' falls through and is added as a new item
            }

            const hasPrice = Number(row.price) > 0;

            if (!hasPrice) {
                // No price in the file. A part the company already has keeps its price. A NEW part
                // is added "price on request" -- the catalog is complete and an employee prices it
                // in Customer Pricing -- or priced from the master list if that was asked for.
                const nameOnly = existing && ((cls.type === 'match' && cls.renamed && nameApproved) || skuReplaced);
                if (existing) {
                    if (nameOnly) {
                        updated++;
                        if (!dryRun) await supabaseAdmin.from('products').update({ name: row.name, ...(skuReplaced ? { sku: row.sku } : {}) }).eq('id', existing.id);
                    } else skipped++;
                    continue;
                }
                const mp = priceFromMaster && skuK ? masterAny[skuK] : undefined;
                if (mp) { row.price = mp; row.price_on_request = false; pricedFromMaster++; }
                else {
                    row.price = 0; row.price_on_request = true;
                    addedUnpriced++;
                    if (unpricedSamples.length < 15) unpricedSamples.push({ sku: row.sku || '', name: row.name });
                }
            } else {
                row.price_on_request = false;
            }

            if (existing) {
                if (!nameApproved || (cls.type === 'match' && !cls.renamed)) row.name = existing.name;
                const changed = Math.round(Number(existing.price) * 100) !== Math.round(Number(row.price) * 100) || existing.price_on_request === true && row.price_on_request === false;
                if (changed && hasPrice) {
                    priceChanges++;
                    if (sampleChanges.length < 15) {
                        sampleChanges.push({ sku: row.sku, name: row.name, old_price: Number(existing.price), new_price: Number(row.price) });
                    }
                }
                updated++;
                if (!dryRun) await supabaseAdmin.from('products').update(row).eq('id', existing.id);
            } else {
                inserted++;
                if (!dryRun) await supabaseAdmin.from('products').insert(row);
            }
        }

        // Propagation used to happen here as a side effect of one customer's
        // upload — a price change across every catalogue, triggered by a file
        // somebody dropped on one screen, with no preview and no record.
        //
        // It is now its own action: edit the price in the master, then run
        // "Apply master prices" from the Master Table screen, where it is
        // previewed per customer and every change is logged. Same outcome,
        // visible before it happens.
        let ppgPropagated = 0;

        // Only record the upload + audit entry when actually importing
        if (!dryRun) {
            const { data: upload } = await supabaseAdmin
                .from('catalog_uploads')
                .insert({
                    company_id: companyId,
                    admin_id: req.admin.id,
                    filename: req.file.originalname,
                    file_type: ext,
                    row_count: normalizedRows.length,
                    status: errors.length > 0 ? 'completed_with_errors' : 'completed',
                    error_details: errors
                })
                .select()
                .single();

            await logAction(req.admin.id, 'catalog_uploaded', 'company', companyId, {
                filename: req.file.originalname, mode, deleted, inserted, updated, price_changes: priceChanges, skipped, errors: errors.length,
                columns_used: Object.fromEntries(Object.entries(mappingInfo.mapping).map(([role, i]) => [role, { column: i, heading: (mappingInfo.columns[i] || {}).header || '', source: mappingInfo.sources[role] }])),
                lines_realigned: mappingInfo.repaired, priced_from_master: pricedFromMaster, added_unpriced: addedUnpriced, renamed: renamedCount, renames: renameLog, held, sku_replaced: replacedSku
            }, req.ip);
        }

        res.json({
            preview: dryRun,
            message: dryRun ? 'Preview only — no changes were written.' : 'Catalog upload processed.',
            inserted,
            updated,
            price_changes: priceChanges,
            skipped,
            errors: errors.length,
            error_details: errors.slice(0, 20),
            sample_changes: sampleChanges,
            mode,
            deleted,
            ppg_propagated: (typeof ppgPropagated !== 'undefined' ? ppgPropagated : 0),
            ppg_unlocked: unlockPPG,
            vendor: vendor || null,
            priced_from_master: pricedFromMaster,
            added_unpriced: addedUnpriced,
            added_unpriced_samples: unpricedSamples,
            renamed: renamedCount,
            held,
            file_duplicates: fileDuplicates,
            sku_replaced: replacedSku,
            review: review.slice(0, 300),
            review_total: review.length,
            rows_read: rows.length,
            mapping_info: mappingInfo
        });

    } catch (err) {
        console.error('Catalog upload error:', err);
        res.status(500).json({ error: 'Failed to process catalog upload.' });
    }
});

// ============================================================
// EMAIL RECIPIENTS (consolidated per-customer email setup)
// ============================================================
router.get('/companies/:companyId/email-setup', requireCompanyAccess, async (req, res) => {
    try {
        const { companyId } = req.params;
        const { data: company } = await supabaseAdmin.from('companies').select('name, contact_email, email_config').eq('id', companyId).single();
        const { data: branches } = await supabaseAdmin.from('supplier_branches').select('id, name, emails, is_active').order('name');
        const branchMap = {};
        (branches || []).forEach(b => { branchMap[b.id] = b; });
        const { data: locations } = await supabaseAdmin
            .from('company_locations').select('id, name, city, notify_emails, supplier_branch_id')
            .eq('company_id', companyId).order('name');
        // CHC staff assigned to a branch in Admin Users get that branch's order
        // emails too (utils/recipients.js). Shown here so the screen lists
        // everyone who is actually emailed, not only the typed-in lists.
        const staffByBranch = {};
        const shopsOnBranch = {};
        const branchIds = [...new Set((locations || []).map(l => l.supplier_branch_id).filter(Boolean))];
        for (const bid of branchIds) staffByBranch[bid] = await branchStaff(bid);
        if (branchIds.length) {
            // How many shops (any customer) share each branch: its list is edited for all of them at once.
            const { data: shared } = await supabaseAdmin.from('company_locations').select('supplier_branch_id, is_active').in('supplier_branch_id', branchIds);
            (shared || []).filter(r => r.is_active !== false).forEach(r => { shopsOnBranch[r.supplier_branch_id] = (shopsOnBranch[r.supplier_branch_id] || 0) + 1; });
        }
        const contactEmail = company?.contact_email || '';
        const managerEmails = Array.isArray(company?.email_config?.manager_emails) ? company.email_config.manager_emails : [];
        const locs = (locations || []).map(l => {
            const branch = l.supplier_branch_id ? branchMap[l.supplier_branch_id] : null;
            const branchOn = branch && branch.is_active !== false;
            const notify = Array.isArray(l.notify_emails) ? l.notify_emails : [];
            const branchEmails = branch ? (branch.emails || []) : [];
            const staffPeople = branchOn ? (staffByBranch[l.supplier_branch_id] || []) : [];
            const staffEmails = validEmails(staffPeople.map(p => p.email));
            // Everyone this shop's orders go to (besides whoever placed the
            // order), each with where the address comes from. Same rules as
            // resolveOrderRecipients, which does the sending.
            const everyone = [];
            const seen = new Set();
            const add = (list, from) => validEmails(list).forEach(e => { if (!seen.has(e)) { seen.add(e); everyone.push({ email: e, from }); } });
            add(notify, 'shop');
            add(contactEmail ? [contactEmail] : [], 'company_contact');
            add(managerEmails, 'company_group');
            if (branchOn) { add(branchEmails, 'branch'); add(staffEmails, 'branch_staff'); }
            return {
                id: l.id, name: l.name, city: l.city,
                notify_emails: notify,
                supplier_branch_id: l.supplier_branch_id,
                branch_name: branch ? branch.name : null,
                branch_active: !!branchOn,
                branch_emails: branchEmails,
                branch_staff: staffEmails,
                branch_staff_people: staffPeople,
                branch_shop_count: l.supplier_branch_id ? (shopsOnBranch[l.supplier_branch_id] || 0) : 0,
                everyone
            };
        });
        res.json({
            company_name: company?.name || '',
            contact_email: contactEmail,
            manager_emails: managerEmails,
            attach_invoice: company?.email_config?.attach_invoice === true,
            split_invoices: company?.email_config?.split_invoices === true,
            // CHC-side lists (branch emails, staff assignments) are super-admin edits,
            // the same rule as the CHC Branches and Admin Users screens.
            can_edit_chc: req.admin.role === 'super_admin',
            branches: (branches || []).filter(b => b.is_active !== false).map(b => ({ id: b.id, name: b.name })),
            locations: locs
        });
    } catch (err) { console.error('Email-setup load error:', err); res.status(500).json({ error: 'Failed to load email setup.' }); }
});

/**
 * Take one CHC staff account off one branch, so it stops getting that branch's
 * order emails (and, for order-desk accounts, stops seeing that branch's
 * orders). Only for a branch that serves one of this customer's shops. The
 * account itself is left alone; switch it off in Admin Users if they left.
 */
router.post('/companies/:companyId/email-setup/branch-staff/remove', requireCompanyAccess, requireSuperAdmin, async (req, res) => {
    try {
        const { companyId } = req.params;
        const adminUserId = String(req.body.admin_user_id || '');
        const branchId = String(req.body.branch_id || '');
        if (!isValidUUID(adminUserId) || !isValidUUID(branchId)) return res.status(400).json({ error: 'Choose a staff member and a branch.' });
        const { data: serves } = await supabaseAdmin.from('company_locations').select('id')
            .eq('company_id', companyId).eq('supplier_branch_id', branchId).limit(1);
        if (!serves || !serves.length) return res.status(404).json({ error: 'That branch does not serve this customer.' });
        const mine = staffDistributorId(req);
        const { data: branch } = await supabaseAdmin.from('supplier_branches').select('id, name, distributor_id').eq('id', branchId).maybeSingle();
        if (!branch || (mine && branch.distributor_id && branch.distributor_id !== mine)) return res.status(404).json({ error: 'Branch not found.' });
        const { data: user } = await supabaseAdmin.from('admin_users').select('id, name, email, branch_id, distributor_id').eq('id', adminUserId).maybeSingle();
        if (!user || (mine && user.distributor_id && user.distributor_id !== mine)) return res.status(404).json({ error: 'Staff account not found.' });

        await supabaseAdmin.from('admin_user_branches').delete().eq('admin_user_id', adminUserId).eq('branch_id', branchId);
        if (user.branch_id === branchId) {
            // The legacy single-branch column follows the first branch still assigned (or none).
            const { data: left } = await supabaseAdmin.from('admin_user_branches').select('branch_id').eq('admin_user_id', adminUserId).limit(1);
            await supabaseAdmin.from('admin_users').update({ branch_id: (left && left[0] && left[0].branch_id) || null, updated_at: new Date().toISOString() }).eq('id', adminUserId);
        }
        await logAction(req.admin.id, 'admin_user_removed_from_branch', 'admin_user', adminUserId, { branch_id: branchId, branch: branch.name, email: user.email, via: 'order_emails' }, req.ip);
        res.json({ message: `${user.name || user.email} no longer gets ${branch.name}'s order emails.` });
    } catch (err) {
        console.error('Remove branch staff error:', err);
        res.status(500).json({ error: 'Could not take them off that branch.' });
    }
});

// ============================================================
// COMPANY MODULES + PURCHASE ORDERS
// ------------------------------------------------------------
// The module on/off switch (GET/PUT .../modules[/:name]) and the PO settings
// (GET/PUT .../po) are served by the mounted sub-routers near the top of this
// file:  require('./modules-admin')  and  require('./po-admin'), which are
// driven by the registries in utils/modules.js and utils/po.js. The earlier
// inline copies of those routes were removed to keep a single source of truth
// (they were shadowed by the mounts and never executed).
// ============================================================

// ============================================================
// PROMOTIONS MANAGEMENT
// ============================================================

/**
 * A sales director works promotions for every customer of their own
 * distributor (not distributor-wide "global" ones, which stay a super admin's).
 * Returns the company ids they may touch.
 */
async function promoCompanyIds(req) {
    let q = supabaseAdmin.from('companies').select('id');
    if (req.admin.distributor_id) q = q.eq('distributor_id', req.admin.distributor_id);
    const { data } = await q;
    return (data || []).map(c => c.id);
}
const isSalesDirector = req => req.admin && req.admin.role === 'sales_director';

/**
 * GET /api/admin/promotions
 */
router.get('/promotions', async (req, res) => {
    try {
        if (isSalesDirector(req)) {
            const ids = await promoCompanyIds(req);
            const baseSelect = `*, products (id, name, sku, brand, price), companies (id, name)`;
            const { data: mine } = ids.length ? await supabaseAdmin.from('promotions').select(baseSelect)
                .in('company_id', ids).order('created_at', { ascending: false }) : { data: [] };
            const { data: glob } = await supabaseAdmin.from('promotions').select(baseSelect)
                .is('company_id', null).order('created_at', { ascending: false });
            return res.json({ promotions: [...(mine || []), ...(glob || [])] });
        }
        let query = supabaseAdmin
            .from('promotions')
            .select(`
                *,
                products (id, name, sku, brand, price),
                companies (id, name)
            `)
            .order('created_at', { ascending: false });

        if (req.admin.role !== 'super_admin') {
            // Separate queries to avoid .or() interpolation
            const baseSelect = `*, products (id, name, sku, brand, price), companies (id, name)`;
            const { data: compPromos } = await supabaseAdmin.from('promotions').select(baseSelect)
                .eq('company_id', req.admin.company_id).order('created_at', { ascending: false });
            const { data: globPromos } = await supabaseAdmin.from('promotions').select(baseSelect)
                .is('company_id', null).order('created_at', { ascending: false });
            return res.json({ promotions: [...(compPromos || []), ...(globPromos || [])] });
        }

        const { data, error } = await query;
        if (error) throw error;

        res.json({ promotions: data || [] });

    } catch (err) {
        console.error('Promotions list error:', err);
        res.status(500).json({ error: 'Failed to load promotions.' });
    }
});

/**
 * POST /api/admin/promotions
 *
 * JSON, or multipart/form-data with the same fields plus an optional picture in
 * the field "image" (PNG, JPEG, GIF or WEBP, up to 3 MB) shown on the store's
 * Promotions tab next to the item and its price.
 */
router.post('/promotions', optionalImage('image'), async (req, res) => {
    let uploaded = null;
    try {
        const promo = sanitizeObject(req.body || {});

        if (!promo.product_id || !promo.promo_price || !promo.starts_at || !promo.ends_at) {
            return res.status(400).json({ error: 'Product, promotional price, start date, and end date are required.' });
        }

        // Non-super admins can only create promotions for their own company;
        // a sales director for any customer of their distributor (not global).
        if (isSalesDirector(req)) {
            if (!promo.company_id) return res.status(400).json({ error: 'Choose the customer this promotion is for.' });
            if (!(await promoCompanyIds(req)).includes(promo.company_id)) return res.status(403).json({ error: 'Access denied for this company.' });
        } else if (req.admin.role !== 'super_admin') {
            promo.company_id = req.admin.company_id;
        }
        // The item must be on that customer's own list.
        if (promo.company_id) {
            const { data: prod } = await supabaseAdmin.from('products').select('id')
                .eq('id', promo.product_id).eq('company_id', promo.company_id).maybeSingle();
            if (!prod) return res.status(400).json({ error: 'That item is not on this customer\u2019s list.' });
        }

        const promoId = crypto.randomUUID();
        const row = {
            id: promoId,
            company_id: promo.company_id || null, // null = global
            product_id: promo.product_id,
            promo_price: parseFloat(promo.promo_price),
            promo_label: promo.promo_label || null,
            description: promo.description || null,
            starts_at: promo.starts_at,
            ends_at: promo.ends_at,
            is_active: true
        };

        // Check and store the picture first, so a bad file stops the whole create
        // rather than leaving a promotion that silently has no picture.
        if (req.file) {
            const check = checkImageUpload(req.file);
            if (!check.ok) return res.status(400).json({ error: check.error });
            uploaded = await storePromotionImage(supabaseAdmin, promoId, req.file, check);
            row.image_url = uploaded.url;
            row.image_path = uploaded.path;
        }

        const { data, error } = await supabaseAdmin
            .from('promotions')
            .insert(row)
            .select(`*, products (id, name, sku, brand, price)`)
            .single();

        if (error) {
            await removePromotionImage(supabaseAdmin, uploaded && uploaded.path);
            if (uploaded && missingImageColumns(error)) {
                return res.status(409).json({ error: 'Promotion pictures are not set up yet. Run migration 048_promotion_images.sql in Supabase, then try again.' });
            }
            throw error;
        }

        await logAction(req.admin.id, 'promotion_created', 'promotion', data.id, {
            product: promo.product_id, promo_price: promo.promo_price, image: !!uploaded
        }, req.ip);

        res.status(201).json({ promotion: data });

    } catch (err) {
        if (err instanceof PromotionImageError) return res.status(err.status).json({ error: err.message });
        console.error('Create promotion error:', err);
        res.status(500).json({ error: 'Failed to create promotion.' });
    }
});

/**
 * PUT /api/admin/promotions/:promotionId
 *
 * JSON or multipart. A picture in the field "image" replaces the current one;
 * remove_image=true takes it off.
 */
router.put('/promotions/:promotionId', optionalImage('image'), async (req, res) => {
    let uploaded = null;
    try {
        // Authorization: verify admin has access to this promotion
        let { data: existing, error: exErr } = await supabaseAdmin
            .from('promotions').select('id, company_id, image_path').eq('id', req.params.promotionId).maybeSingle();
        if (exErr && missingImageColumns(exErr)) {
            ({ data: existing } = await supabaseAdmin
                .from('promotions').select('id, company_id').eq('id', req.params.promotionId).maybeSingle());
        }
        if (!existing) return res.status(404).json({ error: 'Promotion not found.' });
        if (isSalesDirector(req)) {
            if (!existing.company_id || !(await promoCompanyIds(req)).includes(existing.company_id)) {
                return res.status(403).json({ error: 'Access denied for this promotion.' });
            }
        } else if (req.admin.role !== 'super_admin' && existing.company_id !== req.admin.company_id) {
            return res.status(403).json({ error: 'Access denied for this promotion.' });
        }

        const updates = sanitizeObject(req.body || {});
        const allowedFields = ['promo_price', 'promo_label', 'description', 'starts_at', 'ends_at', 'is_active'];
        const filtered = {};
        for (const key of allowedFields) {
            if (updates[key] !== undefined) filtered[key] = updates[key];
        }
        // multipart sends everything as text
        if (typeof filtered.is_active === 'string') filtered.is_active = filtered.is_active === 'true';

        if (filtered.promo_price) filtered.promo_price = parseFloat(filtered.promo_price);

        if (req.file) {
            const check = checkImageUpload(req.file);
            if (!check.ok) return res.status(400).json({ error: check.error });
            uploaded = await storePromotionImage(supabaseAdmin, existing.id, req.file, check);
            filtered.image_url = uploaded.url;
            filtered.image_path = uploaded.path;
        } else if (updates.remove_image === true || updates.remove_image === 'true') {
            filtered.image_url = null;
            filtered.image_path = null;
        }

        if (!Object.keys(filtered).length) return res.status(400).json({ error: 'Nothing to change.' });

        const { data, error } = await supabaseAdmin
            .from('promotions')
            .update(filtered)
            .eq('id', req.params.promotionId)
            .select()
            .single();

        if (error) {
            await removePromotionImage(supabaseAdmin, uploaded && uploaded.path);
            if (missingImageColumns(error)) {
                return res.status(409).json({ error: 'Promotion pictures are not set up yet. Run migration 048_promotion_images.sql in Supabase, then try again.' });
            }
            throw error;
        }

        // The old picture is only deleted once the row no longer points at it.
        if ((uploaded || filtered.image_path === null) && existing.image_path && existing.image_path !== filtered.image_path) {
            await removePromotionImage(supabaseAdmin, existing.image_path);
        }

        await logAction(req.admin.id, 'promotion_updated', 'promotion', data.id,
            { ...filtered, image_url: undefined, image_path: undefined, image: uploaded ? 'replaced' : (filtered.image_path === null ? 'removed' : undefined) }, req.ip);
        res.json({ promotion: data });

    } catch (err) {
        if (err instanceof PromotionImageError) return res.status(err.status).json({ error: err.message });
        console.error('Update promotion error:', err);
        res.status(500).json({ error: 'Failed to update promotion.' });
    }
});

/**
 * DELETE /api/admin/promotions/:promotionId
 */
router.delete('/promotions/:promotionId', async (req, res) => {
    try {
        // Authorization: verify admin has access to this promotion
        let { data: existing, error: exErr } = await supabaseAdmin
            .from('promotions').select('id, company_id, image_path').eq('id', req.params.promotionId).maybeSingle();
        if (exErr && missingImageColumns(exErr)) {
            ({ data: existing } = await supabaseAdmin
                .from('promotions').select('id, company_id').eq('id', req.params.promotionId).maybeSingle());
        }
        if (!existing) return res.status(404).json({ error: 'Promotion not found.' });
        if (isSalesDirector(req)) {
            if (!existing.company_id || !(await promoCompanyIds(req)).includes(existing.company_id)) {
                return res.status(403).json({ error: 'Access denied for this promotion.' });
            }
        } else if (req.admin.role !== 'super_admin' && existing.company_id !== req.admin.company_id) {
            return res.status(403).json({ error: 'Access denied for this promotion.' });
        }

        const { error } = await supabaseAdmin
            .from('promotions')
            .delete()
            .eq('id', req.params.promotionId);

        if (error) throw error;

        await removePromotionImage(supabaseAdmin, existing.image_path);
        await logAction(req.admin.id, 'promotion_deleted', 'promotion', req.params.promotionId, {}, req.ip);
        res.json({ message: 'Promotion deleted.' });

    } catch (err) {
        console.error('Delete promotion error:', err);
        res.status(500).json({ error: 'Failed to delete promotion.' });
    }
});

// ============================================================
// ORDER MANAGEMENT
// ============================================================

/**
 * GET /api/admin/orders
 */
router.get('/orders', async (req, res) => {
    try {
        const { company_id, status, from_date, to_date, location_id, page = 1, limit = 50, open_only } = req.query;

        let query = supabaseAdmin
            .from('orders')
            .select(`*, companies (id, name), company_locations (id, name, supplier_branches (id, name))`, { count: 'exact' })
            .order('created_at', { ascending: false });

        const _scopeIds = await orderScopeIds(req);
        query = applyOrderScope(query, req, _scopeIds, company_id);

        if (status) query = query.eq('status', status);
        if (location_id) query = query.eq('location_id', location_id);
        // Orders still open (not closed, cancelled or paid), however old: the
        // console loads these too, so an order still needing an invoice is never
        // hidden behind the latest 50.
        if (open_only === '1') {
            query = query.not('status', 'in', '(closed,cancelled)').or('payment_status.is.null,payment_status.neq.paid');
        }
        // The date filter sends ISO timestamps; anything that is not a date is ignored.
        const when = v => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
        if (when(from_date)) query = query.gte('created_at', when(from_date));
        if (when(to_date)) query = query.lte('created_at', when(to_date));

        // Up to 1,000 at a time (a date range asks for more than the latest 50).
        const pageSize = Math.min(1000, Math.max(1, parseInt(limit) || 50));
        const offset = (Math.max(1, parseInt(page) || 1) - 1) * pageSize;
        query = query.range(offset, offset + pageSize - 1);

        const { data, error, count } = await query;
        if (error) throw error;

        // Separate PPG and Sundries invoices: which halves each order holds and
        // which still need an invoice, for customers with the setting on.
        try {
            const coIds = [...new Set((data || []).map(o => o.company_id).filter(Boolean))];
            if (coIds.length) {
                const { data: cos } = await supabaseAdmin.from('companies').select('id, email_config').in('id', coIds);
                await annotateSplit(supabaseAdmin, data || [], new Map((cos || []).map(c => [c.id, c])));
            }
        } catch (e) { console.error('Invoice split annotate (non-blocking):', e.message); }

        // Which invoices on each order have their amounts saved (migration 075),
        // so the console can ask for the ones still missing.
        try {
            const { moduleEnabled: modOn } = require('../utils/modules');
            const coIds2 = [...new Set((data || []).map(o => o.company_id).filter(Boolean))];
            const { data: cos2 } = coIds2.length ? await supabaseAdmin.from('companies').select('id, settings').in('id', coIds2) : { data: [] };
            const amountsOn = new Set((cos2 || []).filter(c => modOn(c.settings, 'invoice_amounts')).map(c => c.id));
            const ids = (data || []).filter(o => amountsOn.has(o.company_id) && (o.invoice_filename || o.split_invoice_filename || o.followup_invoice_filename)).map(o => o.id);
            if (ids.length) {
                const { data: am, error: amErr } = await supabaseAdmin.from('invoice_amounts').select('order_id, slot').in('order_id', ids);
                if (!amErr) {
                    const by = new Map();
                    for (const a of am || []) { if (!by.has(a.order_id)) by.set(a.order_id, []); by.get(a.order_id).push(a.slot); }
                    for (const o of data || []) if (amountsOn.has(o.company_id)) o.invoice_amount_slots = by.get(o.id) || [];
                }
            }
        } catch (e) { console.error('Invoice amounts annotate (non-blocking):', e.message); }

        // Staff console always sees full pricing (per the hide-pricing
        // decision — only the customer/delivery side is ever blanked), so
        // this just attaches the distributor-aware status label rather than
        // touching any dollar figures.
        const distributorSettings = req.distributor ? req.distributor.settings : null;
        const orders = (data || []).map(o => ({
            ...o,
            status_label: labelFor(o.status, o.is_partial_shipment, distributorSettings)
        }));

        res.json({ orders, total: count, page: Math.max(1, parseInt(page) || 1), limit: pageSize });

    } catch (err) {
        console.error('Admin orders error:', err);
        res.status(500).json({ error: 'Failed to load orders.' });
    }
});

/**
 * GET /api/admin/orders/export
 * CSV export of orders. Respects role scoping and the same filters as GET /orders.
 */
router.get('/orders/export', async (req, res) => {
    try {
        const { company_id, status, from_date, to_date, location_id } = req.query;
        const _scopeIds = await orderScopeIds(req);
        const baseCols = 'order_number, created_at, company_name, location, po_number, contact_name, contact_email, contact_phone, status, subtotal, tax, tax_rate, delivery_fee, total, items, companies(name), company_locations(name)';
        const build = (cols) => {
            let q = supabaseAdmin.from('orders').select(cols).order('created_at', { ascending: false });
            q = applyOrderScope(q, req, _scopeIds, company_id);
            if (status) q = q.eq('status', status);
            if (location_id) q = q.eq('location_id', location_id);
            if (from_date) q = q.gte('created_at', from_date);
            if (to_date) q = q.lte('created_at', to_date);
            return q.limit(10000);
        };
        // fuel_surcharge arrives with migration 047; until it is applied the export simply has no such column.
        let { data, error } = await build(baseCols + ', fuel_surcharge');
        let hasFuel = true;
        if (error && /fuel_surcharge/i.test(error.message || '')) {
            hasFuel = false;
            ({ data, error } = await build(baseCols));
        }
        if (error) throw error;

        const esc = (v) => {
            if (v === null || v === undefined) v = '';
            v = String(v);
            return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
        };
        const headers = ['Order #', 'Date', 'Company', 'Location', 'PO Number', 'Contact', 'Email', 'Phone', 'Status', 'Item Count', 'Subtotal', 'Tax', 'Tax Rate', 'Delivery Fee', ...(hasFuel ? ['Fuel Surcharge'] : []), 'Total'];
        const rows = (data || []).map(o => {
            const itemCount = Array.isArray(o.items) ? o.items.reduce((n, i) => n + (parseInt(i.quantity) || 0), 0) : '';
            const locName = (o.company_locations && o.company_locations.name) || o.location || '';
            const compName = (o.companies && o.companies.name) || o.company_name || '';
            const taxRatePct = (o.tax_rate === null || o.tax_rate === undefined) ? '' : `${(Number(o.tax_rate) * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
            return [o.order_number, o.created_at, compName, locName, o.po_number, o.contact_name, o.contact_email, o.contact_phone, o.status, itemCount, o.subtotal, o.tax, taxRatePct, o.delivery_fee, ...(hasFuel ? [o.fuel_surcharge] : []), o.total].map(esc).join(',');
        });
        const csvText = [headers.map(esc).join(','), ...rows].join('\n');

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="orders-export-${new Date().toISOString().slice(0, 10)}.csv"`);
        res.send(csvText);
    } catch (err) {
        console.error('Orders export error:', err);
        res.status(500).json({ error: 'Failed to export orders.' });
    }
});

/**
 * GET /api/admin/reports/rebates?from=ISO&to=ISO
 * Every company that has rebate rules, with what it has earned by rule and period.
 * Account-wide commercial terms, so super admin only (order-desk is refused by the
 * allow-list in middleware/auth.js).
 */
router.get('/reports/rebates', requireSuperAdmin, async (req, res) => {
    try {
        const { from, to } = req.query;
        const { data: ruleRows, error } = await supabaseAdmin
            .from('company_rebate_rules').select('company_id').eq('is_active', true);
        if (error) {
            if (/company_rebate_rules|relation .* does not exist|schema cache/i.test(error.message || '')) {
                return res.json({ companies: [], totals: { eligible_spend: 0, rebate: 0 } });
            }
            throw error;
        }
        const ids = [...new Set((ruleRows || []).map(r => r.company_id))];
        const { data: companies } = ids.length
            ? await (staffDistributorId(req)
                ? supabaseAdmin.from('companies').select('id, name').in('id', ids).eq('distributor_id', staffDistributorId(req))
                : supabaseAdmin.from('companies').select('id, name').in('id', ids)).order('name')
            : { data: [] };
        const out = [];
        for (const c of companies || []) {
            const r = await rebateReportFor(supabaseAdmin, { companyId: c.id, from, to });
            out.push({ company_id: c.id, name: c.name, rows: r.rows, totals: r.totals });
        }
        const round = n => Math.round(n * 100) / 100;
        res.json({
            companies: out,
            totals: {
                eligible_spend: round(out.reduce((s, c) => s + c.totals.eligible_spend, 0)),
                rebate: round(out.reduce((s, c) => s + c.totals.rebate, 0))
            }
        });
    } catch (err) {
        console.error('Rebates report error:', err);
        res.status(500).json({ error: 'Failed to build the rebate report.' });
    }
});

/**
 * GET /api/admin/reports/by-location
 * Per-location order count + revenue. Respects role scoping and date/company/status filters.
 */
router.get('/reports/by-location', async (req, res) => {
    try {
        const { company_id, from_date, to_date, status } = req.query;
        let query = supabaseAdmin
            .from('orders')
            .select('total, location, location_id, company_locations(name)');

        const _scopeIds = await orderScopeIds(req);
        query = applyOrderScope(query, req, _scopeIds, company_id);
        if (status) query = query.eq('status', status);
        if (from_date) query = query.gte('created_at', from_date);
        if (to_date) query = query.lte('created_at', to_date);

        const { data, error } = await query.limit(10000);
        if (error) throw error;

        const map = new Map();
        for (const o of (data || [])) {
            const key = o.location_id || 'unassigned';
            const name = (o.company_locations && o.company_locations.name) || o.location || 'Unassigned';
            const cur = map.get(key) || { location_id: o.location_id || null, location: name, order_count: 0, revenue: 0 };
            cur.order_count += 1;
            cur.revenue += parseFloat(o.total || 0);
            map.set(key, cur);
        }
        const report = Array.from(map.values())
            .map(r => ({ ...r, revenue: Math.round(r.revenue * 100) / 100 }))
            .sort((a, b) => b.revenue - a.revenue);

        res.json({ report, total_locations: report.length });
    } catch (err) {
        console.error('By-location report error:', err);
        res.status(500).json({ error: 'Failed to build location report.' });
    }
});

/**
 * GET /api/admin/reports/orders
 * Filtered orders (with line items) for the console Reports view. Respects role scoping.
 */
router.get('/reports/orders', async (req, res) => {
    try {
        const { company_id, location_id, from, to } = req.query;
        let q = supabaseAdmin
            .from('orders')
            .select('id, order_number, contact_name, po_number, status, total, location, location_id, company_id, created_at, items, companies (id, name)')
            .order('created_at', { ascending: false })
            .limit(5000);
        const _scopeIds = await orderScopeIds(req);
        q = applyOrderScope(q, req, _scopeIds, company_id);
        if (location_id) q = q.eq('location_id', location_id);
        if (from) q = q.gte('created_at', from);
        if (to) q = q.lte('created_at', to);
        const { data, error } = await q;
        if (error) throw error;
        const distributorSettings = req.distributor ? req.distributor.settings : null;
        const orders = (data || []).map(o => ({
            ...o,
            status_label: labelFor(o.status, o.is_partial_shipment, distributorSettings)
        }));
        res.json({ orders });
    } catch (err) {
        console.error('Admin reports/orders error:', err);
        res.status(500).json({ error: 'Failed to load report data.' });
    }
});

/**
 * PUT /api/admin/orders/:orderId/status
 *
 * `is_partial_shipment` is accepted alongside status rather than as its own
 * endpoint: it only ever means something in combination with a status (today,
 * out_on_delivery — see utils/order-status.js), so setting them together
 * keeps that pairing atomic instead of two requests that could race or
 * disagree. Sending it with any other status silently has no visible effect
 * yet clears the flag going forward, since a shipment can't be "partial" once
 * it isn't the delivery step.
 *
 * `backorder_items` — which line(s) are actually short, and by how much —
 * [{ product_id?, sku?, name, quantity }]. Required, and required non-empty,
 * whenever is_partial_shipment is true: a shipment can't be "partial" with
 * nothing on backorder, and the point of this field is that the portal
 * matches the branch's AccountEdge invoice exactly, which a blank list
 * can't do. Sent any other time (is_partial_shipment not true) it is
 * silently dropped, the same way is_partial_shipment itself is. Each line
 * is checked against the order's own items so the console can never save a
 * backorder against something that wasn't ordered, or for more than was
 * ordered.
 */
router.put('/orders/:orderId/status', async (req, res) => {
    try {
        const { status, note, is_partial_shipment } = req.body;

        if (!ALL_STATUSES.includes(status)) {
            return res.status(400).json({ error: `Invalid status. Must be one of: ${ALL_STATUSES.join(', ')}` });
        }

        // Scope: super admins pass; company admins are held to their company;
        // order-desk users to orders in their branch.
        const scope = await orderInScope(req, req.params.orderId);
        if (!scope.ok) {
            return res.status(scope.code).json({ error: scope.code === 404 ? 'Order not found.' : 'Access denied for this order.' });
        }

        // Get current order — enough to build the status-history entry, and
        // (for the simplified-status email) to resolve recipients and pricing
        // visibility without a second round trip later.
        const { data: order } = await supabaseAdmin
            .from('orders')
            .select('status_history, company_id, location_id, contact_email, order_number, company_name, items, followup_invoice_due, followup_invoice_filename')
            .eq('id', req.params.orderId)
            .single();

        const partial = is_partial_shipment === true && status === 'out_on_delivery';

        // A partially shipped order owes a follow-up invoice for the backordered
        // items, so it cannot be closed from here until that is uploaded (or
        // staff say none is needed -- the console asks, then resends with
        // waive_followup).
        const waiveFollowup = req.body?.waive_followup === true;
        if (status === 'closed' && followupOwed(order) && !waiveFollowup) {
            return res.status(409).json(FOLLOWUP_REQUIRED);
        }

        // A partial shipment with nothing recorded as short is exactly the
        // gap that let one order's status email go out with an empty
        // backorder box -- require at least one item, every time.
        if (partial && (!Array.isArray(req.body?.backorder_items) || req.body.backorder_items.length === 0)) {
            return res.status(400).json({ error: 'Select at least one backordered item and quantity before saving a partial shipment.' });
        }

        let backorderItems = [];
        if (partial && Array.isArray(req.body?.backorder_items)) {
            const orderItems = order?.items || [];
            for (const raw of req.body.backorder_items) {
                const qty = Number(raw?.quantity);
                if (!Number.isInteger(qty) || qty <= 0) {
                    return res.status(400).json({ error: 'Each backordered item needs a whole, positive quantity.' });
                }
                const match = orderItems.find(oi =>
                    (raw.product_id && oi.product_id === raw.product_id) ||
                    (!raw.product_id && raw.sku && oi.sku === raw.sku) ||
                    (!raw.product_id && !raw.sku && raw.name && oi.name === raw.name)
                );
                if (!match) {
                    return res.status(400).json({ error: `"${raw?.name || raw?.sku || 'that item'}" is not on this order.` });
                }
                if (qty > Number(match.quantity)) {
                    return res.status(400).json({ error: `${match.name}: backordered quantity can't exceed the ${match.quantity} ordered.` });
                }
                backorderItems.push({
                    product_id: match.product_id || null,
                    sku: match.sku || '',
                    name: match.name,
                    quantity: qty
                });
            }
        }

        const statusHistory = order?.status_history || [];
        statusHistory.push({
            status,
            timestamp: new Date().toISOString(),
            note: stripHtml(note || '') + (status === 'closed' && followupOwed(order) ? ' (closed without a follow-up invoice)' : ''),
            updated_by: req.admin.email,
            ...(partial ? { is_partial_shipment: true } : {}),
            ...(backorderItems.length ? { backorder_items: backorderItems } : {})
        });

        const { data, error } = await supabaseAdmin
            .from('orders')
            .update({
                status, status_history: statusHistory,
                is_partial_shipment: partial,
                backorder_items: backorderItems,
                // A partial shipment with backorder means a follow-up invoice
                // is owed. It stays owed after the backorder ships (and the
                // partial flag clears) until it is uploaded or waived, so keep
                // a copy of what was short for the reminder to point at.
                ...(partial ? {
                    followup_invoice_due: true,
                    ...(order?.followup_invoice_filename ? {} : { followup_invoice_items: backorderItems }),
                    followup_invoice_waived_at: null, followup_invoice_waived_by: null, followup_invoice_waived_note: null
                } : {}),
                ...(status === 'closed' && followupOwed(order) && waiveFollowup ? {
                    followup_invoice_due: false,
                    followup_invoice_waived_at: new Date().toISOString(),
                    followup_invoice_waived_by: req.admin.id,
                    followup_invoice_waived_note: 'Closed without a follow-up invoice'
                } : {}),
                // Who dealt with this. status_history is the full trail; these
                // columns answer the question without parsing JSON per row.
                handled_by: req.admin.id,
                handled_by_name: req.admin.name || req.admin.email,
                handled_at: new Date().toISOString()
            })
            .eq('id', req.params.orderId)
            .select()
            .single();

        if (error) throw error;

        await logAction(req.admin.id, 'order_status_updated', 'order', data.id, { status, note, is_partial_shipment: partial, backorder_items: backorderItems }, req.ip);

        // The simplified-status email is the point of the "Received / Out for
        // Delivery / Partial Shipment with Backorder / Closed" workflow CHC
        // asked for — order submission already emails "Received" from
        // routes/storefront.js, so this covers the remaining two steps.
        // Deliberately scoped to distributors in simplified mode: nothing
        // changes for anyone else until they ask for the same thing.
        const distributorSettings = req.distributor ? req.distributor.settings : null;
        if (isSimplified(distributorSettings) && (status === 'out_on_delivery' || status === 'closed') && order) {
            try {
                const { data: company } = await supabaseAdmin
                    .from('companies').select('name, settings').eq('id', order.company_id).single();
                const { to, replyTo } = await resolveOrderRecipients({ ...order, company_id: order.company_id, location_id: order.location_id }, { step: 'order_status' });
                if (to.length) {
                    sendOrderStatusUpdate({
                        to, replyTo,
                        order: { id: data.id, order_number: order.order_number },
                        companyName: company?.name || order.company_name,
                        statusLabel: labelFor(status, partial, distributorSettings),
                        isPartialShipment: partial,
                        backorderItems,
                        note: note ? stripHtml(note) : undefined
                    }).catch(e => console.error('Order status-update email failed (non-blocking):', e.message));
                }
            } catch (e) { console.error('Order status-update recipients error (non-blocking):', e.message); }
        }

        res.json({ order: { ...data, status_label: labelFor(data.status, data.is_partial_shipment, distributorSettings) } });

    } catch (err) {
        console.error('Order status update error:', err);
        res.status(500).json({ error: 'Failed to update order status.' });
    }
});

/**
 * PUT /api/admin/companies/:companyId/orders/:orderId/close
 * Step 3 of the branch workflow: payment received -> mark paid + close the order.
 * Records timestamps, appends status history, notifies recipients, and audit-logs.
 */
router.put('/companies/:companyId/orders/:orderId/close', requireOrderAccess, async (req, res) => {
    try {
        const { companyId, orderId } = req.params;
        const note = stripHtml(req.body?.note || '');

        const { data: order, error: oErr } = await supabaseAdmin
            .from('orders')
            .select('id, order_number, company_id, location_id, contact_email, status, payment_status, invoice_filename, followup_invoice_due, followup_invoice_filename, status_history')
            .eq('id', orderId).eq('company_id', companyId).single();
        if (oErr || !order) return res.status(404).json({ error: 'Order not found for this company.' });

        if (order.status === 'closed' || order.payment_status === 'paid') {
            return res.status(409).json({ error: 'This order is already closed / marked paid.' });
        }

        // A backorder owes its own follow-up invoice. Closing without one is
        // allowed only when staff say so explicitly (same spirit as closing an
        // order that never got a first invoice), and that is written down.
        const waiveFollowup = req.body?.waive_followup === true;
        const owed = followupOwed(order);
        if (owed && !waiveFollowup) return res.status(409).json(FOLLOWUP_REQUIRED);

        const now = new Date().toISOString();
        const statusHistory = order.status_history || [];
        statusHistory.push({
            status: 'closed',
            timestamp: now,
            note: (note || 'Payment received — order closed') + (owed ? ' (closed without a follow-up invoice)' : ''),
            updated_by: req.admin.email
        });

        const { data: updated, error: updErr } = await supabaseAdmin
            .from('orders')
            .update({
                status: 'closed',
                payment_status: 'paid',
                paid_at: now,
                closed_at: now,
                closed_by: req.admin.id,
                status_history: statusHistory,
                ...(owed ? {
                    followup_invoice_due: false,
                    followup_invoice_waived_at: now,
                    followup_invoice_waived_by: req.admin.id,
                    followup_invoice_waived_note: 'Closed without a follow-up invoice'
                } : {}),
                handled_by: req.admin.id,
                handled_by_name: req.admin.name || req.admin.email,
                handled_at: now
            })
            .eq('id', orderId)
            .select('id, order_number, status, payment_status, paid_at, closed_at')
            .single();
        if (updErr) throw updErr;

        await logAction(req.admin.id, 'order_closed', 'order', orderId, { note }, req.ip);

        // Non-blocking payment-received confirmation to the same recipients as the order.
        try {
            const { to: recipients, replyTo } = await resolveOrderRecipients(order, { step: 'order_closed' });
            if (recipients.length) {
                const { data: company } = await supabaseAdmin.from('companies').select('name').eq('id', companyId).single();
                sendOrderClosed({ to: recipients, replyTo, order: { order_number: order.order_number, id: order.id }, companyName: company?.name || '' })
                    .catch(e => console.error('Order-closed email failed (non-blocking):', e.message));
            }
        } catch (e) { console.error('Order-closed recipients error:', e.message); }

        res.json({ message: 'Order marked paid and closed. Recipients notified.', order: updated });
    } catch (err) {
        console.error('Order close error:', err);
        res.status(500).json({ error: 'Failed to close order.' });
    }
});

/**
 * PUT /api/admin/companies/:companyId/orders/:orderId/items
 *
 * Staff price/line edit on an already-placed order — a discount, a price
 * match, a correction. Deliberately reachable by ANY staff account with
 * access to the order (any role — see requireOrderAccess and the matching
 * entry in ORDER_DESK_ALLOW), not fenced to admins only: per Adam, "any
 * staff of CHC" should be able to do this.
 *
 * Body: { items: [{ index?, product_id?, name, sku?, quantity, unit_price, remove? }], reason? }
 * A line with remove: true (or quantity 0), or one left out, comes off the
 * order: the item is not shipping. Staff do this when the order comes in or
 * after it ships, so the order matches what actually went out. At least one
 * line must stay (nothing shipping = cancel the order). Each change (removed,
 * quantity, price) is written to the order history and the audit log.
 * Every line is treated as fully priced by this edit — a price-on-request
 * line that gets a real number here IS priced now, so `price_on_request` is
 * cleared on write rather than left to disagree with the number next to it.
 * Subtotal, tax (at the order's already-resolved tax_rate — never re-resolved
 * against the company's CURRENT settings, which may have changed since the
 * order was placed) and delivery fee (re-evaluated against the new subtotal,
 * the same way it was at checkout) are recomputed from these lines, never
 * taken from the request, so the totals can never disagree with what's on
 * the order.
 */
router.put('/companies/:companyId/orders/:orderId/items', requireOrderAccess, async (req, res) => {
    try {
        const { companyId, orderId } = req.params;
        const items = Array.isArray(req.body?.items) ? req.body.items : null;
        const reason = stripHtml(req.body?.reason || '').trim().slice(0, 300);

        if (!items || !items.length) {
            return res.status(400).json({ error: 'At least one item is required.' });
        }
        // A line sent with remove: true (or quantity 0) comes off the order:
        // the item is not shipping. Everything else needs a real quantity/price.
        const removing = it => it.remove === true || Number(it.quantity) === 0;
        for (const it of items) {
            if (removing(it)) continue;
            const qty = Number(it.quantity);
            const price = Number(it.unit_price);
            if (!it.name || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) {
                return res.status(400).json({ error: 'Each item needs a name, a positive quantity, and a non-negative price.' });
            }
        }
        if (!items.some(it => !removing(it))) {
            return res.status(400).json({ error: 'An order needs at least one item. If nothing is shipping, cancel the order instead.' });
        }

        const { data: order, error: oErr } = await supabaseAdmin
            .from('orders')
            .select('id, order_number, company_id, location_id, contact_email, status, tax_rate, status_history, placed_by_user_id, items')
            .eq('id', orderId).eq('company_id', companyId).single();
        if (oErr || !order) return res.status(404).json({ error: 'Order not found for this company.' });

        const { data: company } = await supabaseAdmin
            .from('companies').select('name, settings').eq('id', companyId).single();

        // Each edited line is matched to the line it was on the order (by its
        // position, else product, else part number), so what the order already
        // knew about it -- brand, category, promotion -- is kept. Brand and
        // category are what put a line on the PPG or the Sundries invoice.
        const before = Array.isArray(order.items) ? order.items : [];
        const used = new Set();
        const originalOf = (it) => {
            const i = Number.isInteger(it.index) && before[it.index] && !used.has(it.index) ? it.index
                : before.findIndex((b, n) => !used.has(n) && ((it.product_id && b.product_id === it.product_id) || (!it.product_id && it.sku && b.sku === it.sku)));
            if (i < 0) return null;
            used.add(i);
            return before[i];
        };
        const money = n => `$${Number(n || 0).toFixed(2)}`;
        const label = l => l.sku || l.name || 'item';
        const changes = [];
        const verifiedItems = [];
        for (const it of items) {
            const was = originalOf(it);
            if (removing(it)) {
                if (was) changes.push({ type: 'removed', sku: was.sku || null, name: was.name, quantity: Number(was.quantity) || 0, unit_price: was.unit_price ?? null });
                continue;
            }
            const qty = Number(it.quantity);
            const price = Number(it.unit_price);
            const line = {
                ...(was || {}),
                product_id: it.product_id || (was && was.product_id) || null,
                name: stripHtml(it.name),
                sku: stripHtml(it.sku || (was && was.sku) || ''),
                quantity: qty,
                unit_price: price,
                subtotal: Math.round(price * qty * 100) / 100,
                price_on_request: false
            };
            verifiedItems.push(line);
            if (was && Number(was.quantity) !== qty) changes.push({ type: 'quantity', sku: line.sku || null, name: line.name, from: Number(was.quantity), to: qty });
            if (was && (was.unit_price === null || was.unit_price === undefined || Math.abs(Number(was.unit_price) - price) > 0.0001)) {
                changes.push({ type: 'price', sku: line.sku || null, name: line.name, from: was.unit_price ?? null, to: price });
            }
        }
        // A line that was on the order but not sent at all is also coming off.
        before.forEach((b, n) => {
            if (!used.has(n)) changes.push({ type: 'removed', sku: b.sku || null, name: b.name, quantity: Number(b.quantity) || 0, unit_price: b.unit_price ?? null });
        });
        const subtotal = Math.round(verifiedItems.reduce((s, i) => s + i.subtotal, 0) * 100) / 100;

        // Same tax rate the order already carries — pricing edits correct a
        // dollar amount, not the tax jurisdiction the order was placed under.
        const tax = computeTax(subtotal, Number(order.tax_rate) || 0);
        // Fees are re-evaluated on the new subtotal with the company's rules (or the old
        // delivery-fee setting when it has none), for the group the order was placed under.
        const fees = resolveFees({
            subtotal,
            rules: await loadFeeRules(supabaseAdmin, companyId),
            settings: company?.settings,
            groupId: await groupIdForUser(supabaseAdmin, order.placed_by_user_id)
        });
        const deliveryFee = fees.delivery_fee;
        const total = Math.round((subtotal + tax + fees.total) * 100) / 100;

        // What changed, in words, for the order history the customer and staff read.
        const summary = changes.map(c => c.type === 'removed' ? `removed ${label(c)} (qty ${c.quantity})`
            : c.type === 'quantity' ? `${label(c)} qty ${c.from} → ${c.to}`
            : `${label(c)} ${c.from === null ? 'priced' : money(c.from) + ' →'} ${money(c.to)}`).join('; ');
        const now = new Date().toISOString();
        const statusHistory = order.status_history || [];
        statusHistory.push({
            status: order.status,
            timestamp: now,
            note: `Items adjusted by ${req.admin.name || req.admin.email}${summary ? `: ${summary}` : ''}${reason ? `. Reason: ${reason}` : ''}`,
            updated_by: req.admin.email,
            changes
        });

        const { data: updated, error: updErr } = await supabaseAdmin
            .from('orders')
            .update({
                items: verifiedItems,
                subtotal, tax, delivery_fee: deliveryFee, fuel_surcharge: fees.fuel_surcharge, fee_lines: fees.lines, total,
                price_edited_at: now,
                price_edited_by: req.admin.id,
                price_edit_reason: reason || null,
                status_history: statusHistory
            })
            .eq('id', orderId)
            .select()
            .single();
        if (updErr) throw updErr;

        await logAction(req.admin.id, 'order_items_edited', 'order', orderId, { reason, changes, subtotal, tax, delivery_fee: deliveryFee, fuel_surcharge: fees.fuel_surcharge, total }, req.ip);

        const removed = changes.filter(c => c.type === 'removed').length;
        res.json({ message: removed ? `Order updated: ${removed} item${removed === 1 ? '' : 's'} removed. Totals recalculated.` : 'Order updated. Totals recalculated.', order: updated, changes });
    } catch (err) {
        console.error('Order items edit error:', err);
        res.status(500).json({ error: 'Failed to update the order.' });
    }
});

/**
 * POST /api/admin/companies/:companyId/orders/:orderId/notes
 *
 * A staff note/message on an order, appended to the running log rather than
 * overwriting the original checkout `notes` — a reply about a return pickup,
 * a note that a non-catalog item has been priced, etc. Emails the customer
 * side (never the branch that just wrote it).
 */
router.post('/companies/:companyId/orders/:orderId/notes', requireOrderAccess, async (req, res) => {
    try {
        const { companyId, orderId } = req.params;
        const text = stripHtml(req.body?.text || '').trim();
        if (!text) return res.status(400).json({ error: 'Note text is required.' });

        const { data: order, error: oErr } = await supabaseAdmin
            .from('orders')
            .select('id, order_number, company_id, location_id, contact_email, notes_log')
            .eq('id', orderId).eq('company_id', companyId).single();
        if (oErr || !order) return res.status(404).json({ error: 'Order not found for this company.' });

        const author = req.admin.name || req.admin.email;
        const entry = { from: 'staff', author, text, created_at: new Date().toISOString() };
        const notesLog = [...(order.notes_log || []), entry];

        const { data: updated, error: updErr } = await supabaseAdmin
            .from('orders')
            .update({ notes_log: notesLog })
            .eq('id', orderId)
            .select('id, order_number, notes_log')
            .single();
        if (updErr) throw updErr;

        await logAction(req.admin.id, 'order_note_added', 'order', orderId, { text }, req.ip);

        try {
            const { data: company } = await supabaseAdmin.from('companies').select('name').eq('id', companyId).single();
            const { customerTo, replyTo } = await resolveOrderRecipients(order, { step: 'staff_note' });
            if (customerTo.length) {
                sendOrderNoteAdded({
                    to: customerTo, replyTo,
                    order: { id: order.id, order_number: order.order_number },
                    companyName: company?.name || '',
                    author, text
                }).catch(e => console.error('Order note email failed (non-blocking):', e.message));
            }
        } catch (e) { console.error('Order note recipients error (non-blocking):', e.message); }

        res.status(201).json({ order: updated });
    } catch (err) {
        console.error('Order note add error:', err);
        res.status(500).json({ error: 'Failed to add note.' });
    }
});

// NOTE: CHC staff management (list/create/invite/role/branch) now lives in
// routes/admin-users.js, mounted at /users near the top of this file. The old
// inline GET/POST /users were removed to keep a single source of truth.

// ============================================================
// AUDIT LOG
// ============================================================

/**
 * GET /api/admin/audit-log
 */
router.get('/audit-log', requireSuperAdmin, async (req, res) => {
    try {
        const { page = 1, limit = 50 } = req.query;
        const offset = (parseInt(page) - 1) * parseInt(limit);

        const { data, error, count } = await supabaseAdmin
            .from('audit_log')
            .select(`*, admin_users (name, email)`, { count: 'exact' })
            .order('created_at', { ascending: false })
            .range(offset, offset + parseInt(limit) - 1);

        if (error) throw error;
        res.json({ logs: data || [], total: count, page: parseInt(page) });

    } catch (err) {
        console.error('Audit log error:', err);
        res.status(500).json({ error: 'Failed to load audit log.' });
    }
});

// ============================================================
// HELPER FUNCTIONS
// ============================================================

async function logAction(adminId, action, entityType, entityId, details, ip) {
    try {
        await supabaseAdmin.from('audit_log').insert({
            admin_id: adminId,
            action,
            entity_type: entityType,
            entity_id: entityId,
            details,
            ip_address: ip
        });
    } catch (err) {
        console.error('Audit log write failed:', err);
    }
}


module.exports = router;
