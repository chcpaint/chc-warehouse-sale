const jwt = require('jsonwebtoken');
const { supabaseAdmin } = require('../utils/supabase');
const { orderInScope, companyInScope, isHeadOffice } = require('../utils/order-scope');
const { codeStillCurrent, userStillActive } = require('../utils/session-check');
const { rememberSoon } = require('../utils/sign-in-guard');

/**
 * Verify a storefront session token.
 *
 * Accepts BOTH kinds of storefront token so the two login modes coexist:
 *   - type 'company'      : the shared company access-code session (default).
 *   - type 'company_user' : an individual customer user (when the company has
 *                           the Customer-users module on). req.companyUser is
 *                           set so an order can be attributed to the person.
 */
/**
 * Narrow session tokens.
 *
 * A normal company token (the shared access code, or an individual login) opens
 * the whole storefront. A token with a `scope` is deliberately smaller: it is
 * minted by one purpose-built route and may call only the handful of store
 * endpoints that purpose needs. Default-deny: a scope this file does not know,
 * or a route not on its list (including anything mounted with router.use, which
 * has no req.route), is refused.
 *
 * `kiosk_order` is the scan-out kiosk's stock-order session (routes/kiosk.js):
 * it can look up an item, read the three order-form settings, and place an
 * order for ITS OWN tablet's location. It cannot read orders, reports, prices
 * lists, inventory, users or anything else.
 */
const SCOPED_ROUTES = {
    kiosk_order: [
        ['GET',  '/:slug/products/lookup'],
        ['GET',  '/:slug/po/config'],
        ['GET',  '/:slug/tax/config'],
        ['GET',  '/:slug/delivery-fee/config'],
        ['POST', '/:slug/orders']
    ]
};

function scopedTokenAllows(decoded, req) {
    const allowed = SCOPED_ROUTES[decoded.scope];
    if (!allowed) return false;
    const routePath = req.route && req.route.path;
    if (!routePath || !allowed.some(([m, p]) => m === req.method && p === routePath)) return false;
    // The token belongs to one company's store.
    if (req.params && req.params.slug !== undefined && req.params.slug !== decoded.slug) return false;

    if (decoded.scope === 'kiosk_order') {
        // The tablet's location is fixed by its token, whatever the request says.
        if (!decoded.location_id) return false;
        if (req.method === 'GET') {
            req.query = { ...(req.query || {}), location_id: decoded.location_id };
        } else if (req.body && typeof req.body === 'object') {
            req.body.location_id = decoded.location_id;
        }
    }
    return true;
}

async function requireCompanyAuth(req, res, next) {
    const token = req.headers.authorization?.replace('Bearer ', '');
    if (!token) {
        return res.status(401).json({ error: 'Access denied. No token provided.' });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });

        if (decoded.type !== 'company' && decoded.type !== 'company_user') {
            return res.status(403).json({ error: 'Invalid token type.' });
        }

        // A scoped token only ever works on the routes its scope lists.
        if (decoded.scope !== undefined && (decoded.type !== 'company' || !scopedTokenAllows(decoded, req))) {
            return res.status(403).json({ error: 'This session cannot do that.' });
        }

        // Defense in depth: a company (or its user) belongs to exactly one
        // distributor. If the request resolved to a distributor (it always
        // does in production -- see utils/tenant.js) and the token was
        // issued under a different one, refuse it rather than letting a
        // token minted on one distributor's domain reach another's data.
        // decoded.distributor_id is absent on tokens issued before this
        // feature shipped, which is treated as "not yet known" rather than
        // a mismatch, so already-issued sessions keep working until they
        // expire naturally (company tokens last 24h).
        if (req.distributor && decoded.distributor_id && decoded.distributor_id !== req.distributor.id) {
            return res.status(401).json({ error: 'Invalid or expired token.' });
        }

        // Sessions last 30 days, so check they should still be open: the access
        // code has not been changed since, and a personal login is still on
        // (utils/session-check.js). Unreachable database = allowed.
        if (decoded.type === 'company' && decoded.cv && decoded.scope === undefined) {
            if (await codeStillCurrent(decoded.company_id, decoded.cv) === false) {
                return res.status(401).json({ error: 'The access code for this account was changed. Sign in again with the new code.', code: 'code_changed' });
            }
        }
        if (decoded.type === 'company_user' && decoded.user_id) {
            if (await userStillActive(decoded.company_id, decoded.user_id) === false) {
                return res.status(401).json({ error: 'This login has been switched off. Ask your account owner or CHC.', code: 'login_off' });
            }
        }
        // A signed-in device is remembered, so it is never caught by a lock on
        // the shared code (utils/sign-in-guard.js). At most once an hour.
        if (req.headers['x-device-id'] && decoded.scope === undefined) rememberSoon(decoded.company_id, req.headers['x-device-id'], req);

        if (decoded.type === 'company') {
            req.company = { id: decoded.company_id, slug: decoded.slug, name: decoded.company_name };
            req.companyUser = null;
            // A kiosk order session says which tablet, and whose ID badge, it
            // was opened with. Signed by us, so the order can name that person.
            req.kioskOrder = decoded.scope === 'kiosk_order' ? {
                device_id: decoded.device_id || null,
                device_name: decoded.device_name || null,
                badge_id: decoded.badge_id || null,
                badge_name: decoded.badge_name || null
            } : null;
            return next();
        }

        req.company = { id: decoded.company_id, slug: decoded.slug, name: decoded.company_name };
        req.companyUser = {
            id: decoded.user_id,
            name: decoded.user_name,
            email: decoded.user_email,
            role: decoded.user_role,
            location_id: decoded.location_id || null
        };
        return next();
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired token.' });
    }
}

/** Require an individual customer user (not the shared company session). */
function requireCompanyUser(req, res, next) {
    if (!req.companyUser) {
        return res.status(403).json({ error: 'Please sign in with your own account.' });
    }
    next();
}

/** Require the company owner role (manages their company's users). */
function requireCompanyOwner(req, res, next) {
    if (!req.companyUser || req.companyUser.role !== 'owner') {
        return res.status(403).json({ error: 'Owner access required.' });
    }
    next();
}

/**
 * Verify admin JWT token.
 */
async function requireAdminAuth(req, res, next) {
    const token = req.headers.authorization?.replace('Bearer ', '');
    if (!token) {
        return res.status(401).json({ error: 'Admin access denied. No token provided.' });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        if (decoded.type !== 'admin') {
            return res.status(403).json({ error: 'Invalid token type.' });
        }

        // Reload the admin so a disabled account or a role/branch change takes
        // effect immediately, not only at next login.
        const { data: admin, error } = await supabaseAdmin
            .from('admin_users')
            .select('id, email, name, role, company_id, branch_id, distributor_id, is_active, must_change_password, is_branch_manager')
            .eq('id', decoded.admin_id)
            .single();

        if (error || !admin || !admin.is_active) {
            return res.status(401).json({ error: 'Admin account not found or disabled.' });
        }

        // platform_admin has no home distributor and can reach any of them.
        // Everyone else is fenced to the distributor whose domain the request
        // resolved to -- the same "not found or disabled" message either way,
        // so a mismatch reveals nothing about what does exist elsewhere.
        if (req.distributor && admin.role !== 'platform_admin'
            && admin.distributor_id && admin.distributor_id !== req.distributor.id) {
            return res.status(401).json({ error: 'Admin account not found or disabled.' });
        }

        req.admin = admin;
        next();
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired admin token.' });
    }
}

/**
 * Require super_admin role -- unchanged: this is still "sees everything
 * within my own distributor", exactly as before there was more than one.
 * platform_admin is a deliberately separate, narrower role (see
 * requirePlatformAdmin) rather than a superset of this one: granting it a
 * pass here would let it reach the dozens of existing `role === 'super_admin'`
 * checks deeper in route bodies that assume a company_id/branch_id to scope
 * by, which platform_admin does not have. Its own console is
 * routes/distributors-admin.js.
 */
function requireSuperAdmin(req, res, next) {
    if (!req.admin || req.admin.role !== 'super_admin') {
        return res.status(403).json({ error: 'Super admin access required.' });
    }
    next();
}

/**
 * Shared refinishAI reference content (master repair kits, the crossover
 * sheet, PPG / sundries corrections) is read by every distributor but kept by
 * one editor: the platform admin, or a super admin of the default distributor
 * (CHC, which built it). Another licensed distributor's staff can read it and
 * cannot change it for everyone. Reads pass straight through.
 */
function requireSharedContentEditor(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const role = req.admin && req.admin.role;
    if (role === 'platform_admin') return next();
    if (role === 'super_admin' && req.distributor && req.distributor.is_default) return next();
    return res.status(403).json({ error: 'This is shared refinishAI reference content. Only the platform team can change it.' });
}

/** Require platform_admin -- the only role that reaches across distributors. */
function requirePlatformAdmin(req, res, next) {
    if (!req.admin || req.admin.role !== 'platform_admin') {
        return res.status(403).json({ error: 'Platform admin access required.' });
    }
    next();
}

/**
 * Full-console roles (everything except order-desk). Use to fence off any
 * endpoint that changes account configuration from an order-desk user.
 */
function requireFullAdmin(req, res, next) {
    if (!req.admin || !['super_admin', 'admin'].includes(req.admin.role)) {
        return res.status(403).json({ error: 'This area is not available to order-desk accounts.' });
    }
    next();
}

/**
 * A super admin sees everything inside THEIR OWN distributor, never another
 * one's. A company id from a different distributor is treated as not found
 * (same answer as a company that does not exist, so nothing is revealed).
 * Admins with no distributor on file are unaffected.
 */
async function fenceToDistributor(req, res, next) {
    try {
        const companyId = req.params.companyId || req.body?.company_id;
        if (!req.admin.distributor_id || !companyId) return next();
        const { data: company } = await supabaseAdmin
            .from('companies').select('distributor_id').eq('id', companyId).maybeSingle();
        if (company && company.distributor_id && company.distributor_id !== req.admin.distributor_id) {
            return res.status(404).json({ error: 'Company not found.' });
        }
        next();
    } catch (err) {
        console.error('Distributor fence check failed:', err);
        res.status(500).json({ error: 'Could not verify access.' });
    }
}

/**
 * Check admin has access to a specific company (via :companyId / body).
 * Super admins pass; company admins must match; order-desk is handled by the
 * order-scoped guard instead and is refused here.
 */
function requireCompanyAccess(req, res, next) {
    if (!req.admin) {
        return res.status(403).json({ error: 'Admin authentication required.' });
    }
    if (req.admin.role === 'super_admin') return fenceToDistributor(req, res, next);
    if (req.admin.role === 'order_desk') {
        return res.status(403).json({ error: 'This area is not available to order-desk accounts.' });
    }
    // Sales director: any customer of their own distributor. Which endpoints
    // they can reach at all is decided earlier, by restrictOrderDesk.
    if (req.admin.role === 'sales_director') return fenceToDistributor(req, res, next);
    const companyId = req.params.companyId || req.body.company_id;
    if (req.admin.company_id !== companyId) {
        return res.status(403).json({ error: 'Access denied for this company.' });
    }
    next();
}

/**
 * The ONLY endpoints an order-desk account may reach. Anything outside this
 * allow-list is refused, so isolation does not depend on the UI hiding buttons —
 * a desk user who calls another endpoint directly is still stopped. Full admins
 * pass straight through.
 *
 * Paths are relative to the /api/admin mount.
 */
const ORDER_DESK_ALLOW = [
    ['GET', /^\/orders$/],
    ['GET', /^\/orders\/export$/],
    ['GET', /^\/reports\/orders$/],
    ['GET', /^\/reports\/by-location$/],
    ['PUT', /^\/orders\/[^/]+\/status$/],
    ['POST', /^\/companies\/[^/]+\/orders\/[^/]+\/invoice$/],
    ['GET', /^\/companies\/[^/]+\/orders\/[^/]+\/invoice$/],
    // The second invoice, for a partial shipment's backordered items: whoever
    // can upload and view the first can handle this one.
    ['POST', /^\/companies\/[^/]+\/orders\/[^/]+\/followup-invoice$/],
    ['GET', /^\/companies\/[^/]+\/orders\/[^/]+\/followup-invoice$/],
    ['PUT', /^\/companies\/[^/]+\/orders\/[^/]+\/followup-invoice\/waive$/],
    ['PUT', /^\/companies\/[^/]+\/orders\/[^/]+\/close$/],
    // Whoever uploads an invoice records what it charged (PPG / Sundries
    // before tax), read from the invoice or typed. requireOrderAccess scopes
    // it to orders this account can already reach.
    ['GET', /^\/companies\/[^/]+\/orders\/[^/]+\/invoice-amounts$/],
    ['POST', /^\/companies\/[^/]+\/orders\/[^/]+\/invoice-amounts\/read$/],
    ['PUT', /^\/companies\/[^/]+\/orders\/[^/]+\/invoice-amounts$/],
    // Any CHC staff account may adjust pricing on an order (discounts, price
    // matches) and add a note to it -- per Adam, deliberately not fenced
    // beyond ordinary order access. See requireOrderAccess below.
    ['PUT', /^\/companies\/[^/]+\/orders\/[^/]+\/items$/],
    ['POST', /^\/companies\/[^/]+\/orders\/[^/]+\/notes$/],
    // The company-wide contact-note inbox (not tied to one order) is the
    // same "any staff who can already see this company's orders" access as
    // the order notes just above -- see requireCompanyNotesAccess below.
    ['GET', /^\/companies\/[^/]+\/notes$/],
    ['POST', /^\/companies\/[^/]+\/notes$/],
    ['GET', /^\/notes\/inbox$/],
    // The Orders screen shows this account's own delivery-fee toggle
    // (read-only unless canManageDeliveryFee() says otherwise) for whichever
    // company is selected in the filter. Reachability here is not the
    // permission check — routes/delivery-fee-admin.js still refuses the PUT
    // to any order_desk account that isn't flagged is_branch_manager.
    ['GET', /^\/companies\/[^/]+\/delivery-fee$/],
    ['PUT', /^\/companies\/[^/]+\/delivery-fee$/],
    // Customer Pricing: the per-item price editor. Reachability only -- the
    // route itself refuses order_desk and decides who may unlock a PPG item
    // (routes/price-editor-admin.js). Widening order_manager to this is a
    // deliberate decision, made visible here.
    ['GET', /^\/pricing\/companies$/],
    ['GET', /^\/pricing\/companies\/[^/]+\/products$/],
    ['PUT', /^\/pricing\/companies\/[^/]+\/products\/[^/]+\/price$/],
    ['GET', /^\/pricing\/companies\/[^/]+\/filters$/],
    ['POST', /^\/pricing\/companies\/[^/]+\/bulk$/],
    // People & activity (who ordered, who signed in): READ only for an
    // order_manager. Reachability only -- routes/people-activity.js's guard
    // still refuses order_desk, and group changes need a full admin.
    ['GET', /^\/companies\/[^/]+\/people\/(activity|groups|logins)$/],
    ['GET', /^\/companies\/[^/]+\/people\/users\/[^/]+$/],
    // Correcting a finished count or a delivery, from the Orders screen.
    // Reachability only -- routes/stock-corrections-admin.js scopes every
    // request like the Orders screen and lets only managers change anything.
    ['GET', /^\/companies\/[^/]+\/stock-corrections\/(counts|orders)(\/[^/]+)?$/],
    ['POST', /^\/companies\/[^/]+\/stock-corrections\/counts\/[^/]+\/lines\/[^/]+$/],
    ['POST', /^\/companies\/[^/]+\/stock-corrections\/orders\/[^/]+$/],
    // Item requests: any staff account may work the list and enter a request
    // for a customer who called -- per Adam. Reachability only: the route
    // scopes every request to customers this account can already see, and
    // changing who is emailed needs a full admin (routes/item-requests-admin.js).
    ['GET', /^\/item-requests(\/(settings|products|count|customers))?$/],
    ['POST', /^\/item-requests$/],
    ['PUT', /^\/item-requests\/[^/]+$/],
    // Adding a requested item to the customer's list from the master list, so
    // the desk can complete the request itself (routes/item-requests-admin.js
    // scopes it to their own customers and fixes the price for non-managers).
    ['GET', /^\/item-requests\/[^/]+\/master$/],
    // Sign-in locks (too many wrong access codes): every staff account sees
    // the customers it serves that are locked; routes/sign-in-locks-admin.js
    // lets only managers and admins press Unlock.
    ['GET', /^\/sign-in-locks$/],
    ['POST', /^\/sign-in-locks\/[^/]+\/unlock$/],
    ['POST', /^\/item-requests\/[^/]+\/add-from-master$/],
    ['GET', /^\/whoami$/],
    ['PUT', /^\/me\/password$/]
];

/**
 * Roles fenced to order management. order_manager sees every branch's orders,
 * but reaches exactly the same endpoints as a single-branch desk — the extra
 * privilege is breadth of ORDERS, never breadth of the CONSOLE. Keeping both
 * roles on one allow-list is what guarantees that stays true: widening access
 * for a manager would mean editing this list, which is a visible decision.
 */
const ORDER_ONLY_ROLES = ['order_desk', 'order_manager', 'sales_director'];

/**
 * What a sales director may do ON TOP of the order-manager list above: see the
 * customer list, browse a customer's catalog, add, edit and remove items in it,
 * and run promotions for any customer. Nothing else is added -- no creating or
 * editing companies, locations, users, tax, modules, billing or fees. Prices on
 * existing items go through the Customer Pricing endpoints already in the base list.
 */
const SALES_DIRECTOR_EXTRA = [
    ['GET', /^\/companies$/],
    ['GET', /^\/companies\/[^/]+\/products$/],
    ['GET', /^\/companies\/[^/]+\/products\/filters$/],
    ['POST', /^\/companies\/[^/]+\/products$/],
    ['PUT', /^\/companies\/[^/]+\/products\/[^/]+$/],
    ['POST', /^\/companies\/[^/]+\/catalog-upload$/],
    ['POST', /^\/companies\/[^/]+\/catalog-image$/],
    ['GET', /^\/companies\/[^/]+\/locations$/],
    // Removing items from a customer's list (per Adam, Dec 2026: Frank keeps
    // every customer's list) -- the same routes a full admin uses.
    ['DELETE', /^\/companies\/[^/]+\/products\/[^/]+$/],
    ['POST', /^\/companies\/[^/]+\/products\/bulk-delete$/],
    // Promotions for any customer of their own distributor. routes/admin.js
    // fences them to that distributor and keeps "global" promotions read-only.
    ['GET', /^\/promotions$/],
    ['POST', /^\/promotions$/],
    ['PUT', /^\/promotions\/[^/]+$/],
    ['DELETE', /^\/promotions\/[^/]+$/]
];

function restrictOrderDesk(req, res, next) {
    if (!req.admin || !ORDER_ONLY_ROLES.includes(req.admin.role)) return next();
    const matches = list => list.some(([m, re]) => m === req.method && re.test(req.path));
    const allowed = matches(ORDER_DESK_ALLOW) ||
        (req.admin.role === 'sales_director' && matches(SALES_DIRECTOR_EXTRA));
    if (!allowed) {
        return res.status(403).json({ error: 'Your account has access to order management only.' });
    }
    next();
}

/**
 * An account still holding a password somebody else chose can do exactly two
 * things: find out who it is, and replace the password.
 *
 * This is in the API, not the browser, on purpose. A forced change that lives
 * only in the console is a suggestion — anyone who can open developer tools, or
 * call the API with the token they were just issued, walks straight past it.
 * Until the flag clears, there is nothing else to reach.
 */
const PASSWORD_RESET_ALLOW = [
    ['GET', /^\/whoami$/],
    ['PUT', /^\/me\/password$/]
];

function requirePasswordCurrent(req, res, next) {
    if (!req.admin || !req.admin.must_change_password) return next();
    const allowed = PASSWORD_RESET_ALLOW.some(([m, re]) => m === req.method && re.test(req.path));
    if (!allowed) {
        return res.status(403).json({
            error: 'You must choose your own password before using the console.',
            must_change_password: true
        });
    }
    next();
}

/**
 * Guard a single-order workflow action (invoice upload/view, close, status,
 * price edit, notes) so it works for super admins, the owning company admin,
 * an order-desk user whose branch the order belongs to, AND an order-manager
 * (every branch's orders, same as orderInScope already grants them) — but no
 * one else.
 *
 * order_manager is handled here the same way as order_desk (both go through
 * orderInScope, which already has a branch for order_manager: "every order").
 * It previously fell through to the company-scoped check below, which
 * compares req.admin.company_id (null for an order_manager, same as a super
 * admin) against req.params.companyId and would always refuse — so an
 * order_manager account could never actually reach an order-scoped route
 * gated by this function. Folding it in here, rather than leaving it to be
 * discovered against a real order_manager account, is what "any staff of
 * CHC" requires for the new price-edit and notes endpoints.
 */
async function requireOrderAccess(req, res, next) {
    if (!req.admin) return res.status(403).json({ error: 'Admin authentication required.' });
    if (req.admin.role === 'super_admin') return next();

    if (req.admin.role === 'order_desk' || isHeadOffice(req.admin.role)) {
        const chk = await orderInScope(req, req.params.orderId);
        if (!chk.ok) return res.status(chk.code).json({ error: 'Access denied for this order.' });
        return next();
    }

    // Company-scoped admin.
    if (req.admin.company_id !== req.params.companyId) {
        return res.status(403).json({ error: 'Access denied for this company.' });
    }
    next();
}

/**
 * Guard the company-wide contact-note inbox (GET/POST /companies/:companyId/notes)
 * -- not about any one order, so requireOrderAccess doesn't fit, and not
 * account configuration, so requireCompanyAccess's flat refusal of order_desk
 * doesn't fit either. Same "any staff of CHC who can already reach this
 * company's orders" shape as requireOrderAccess, one level up: super_admin
 * always; order_desk/order_manager via companyInScope (their branch has to
 * actually serve one of the company's locations); a company-scoped admin
 * only for their own company.
 */
async function requireCompanyNotesAccess(req, res, next) {
    if (!req.admin) return res.status(403).json({ error: 'Admin authentication required.' });
    if (req.admin.role === 'super_admin') return next();

    if (req.admin.role === 'order_desk' || isHeadOffice(req.admin.role)) {
        const ok = await companyInScope(req, req.params.companyId);
        if (!ok) return res.status(403).json({ error: 'Access denied for this company.' });
        return next();
    }

    if (req.admin.company_id !== req.params.companyId) {
        return res.status(403).json({ error: 'Access denied for this company.' });
    }
    next();
}

module.exports = {
    requireCompanyAuth,
    requireCompanyUser,
    requireCompanyOwner,
    requireAdminAuth,
    requireSuperAdmin,
    requirePlatformAdmin,
    requireSharedContentEditor,
    requireFullAdmin,
    requireCompanyAccess,
    restrictOrderDesk,
    requirePasswordCurrent,
    requireOrderAccess,
    requireCompanyNotesAccess,
    ORDER_ONLY_ROLES
};
