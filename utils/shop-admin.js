/**
 * utils/shop-admin.js -- who may use a customer's Manage screen.
 *
 * Two switches, both CHC's:
 *   - the company has the Manage screen (module `shop_admin`, super admins only)
 *   - the person is ticked on the company's Users list (company_users.can_manage,
 *     super admins only)
 *
 * Owners do not get it by being owners: CHC ticks exactly who manages (at
 * Supreme, Michael and Jenn). A person tied to one shop manages that shop; a
 * person with no shop manages them all.
 *
 * The shared access code never reaches it: there is no person to check.
 * Everything is read fresh from the database on each call, so unticking someone
 * or switching the module off takes effect on their next click.
 */

const { supabaseAdmin } = require('./supabase');
const { moduleEnabled } = require('./modules');

/**
 * @returns {Promise<{ok:true, company:object, user:object, locationId:string|null, companyWide:boolean}
 *                  |{ok:false, status:number, error:string}>}
 */
async function managerOf(companyId, companyUser) {
    if (!companyUser || !companyUser.id) {
        return { ok: false, status: 403, error: 'Sign in with your own login to use Manage.' };
    }
    const { data: company } = await supabaseAdmin
        .from('companies').select('id, name, slug, settings, distributor_id').eq('id', companyId).maybeSingle();
    if (!company) return { ok: false, status: 404, error: 'Company not found.' };
    if (!moduleEnabled(company.settings, 'shop_admin')) {
        return { ok: false, status: 403, error: 'The Manage screen is not switched on for your account. Ask your CHC rep.' };
    }
    // select('*') so this keeps answering "no" (rather than erroring) on a
    // database where migration 078 has not been run yet.
    const { data: user } = await supabaseAdmin
        .from('company_users').select('*').eq('id', companyUser.id).eq('company_id', companyId).maybeSingle();
    if (!user || user.is_active === false || user.can_manage !== true) {
        return { ok: false, status: 403, error: 'Manage is for the people CHC has set up as managers. Ask your owner or CHC.' };
    }
    return {
        ok: true, company,
        user: { id: user.id, name: user.name, email: user.email, role: user.role, location_id: user.location_id || null },
        locationId: user.location_id || null,
        companyWide: !user.location_id
    };
}

/** True when this signed-in person may manage (no reply sent). */
async function isManager(companyId, companyUser) {
    try { return (await managerOf(companyId, companyUser)).ok; } catch (_) { return false; }
}

module.exports = { managerOf, isManager };
