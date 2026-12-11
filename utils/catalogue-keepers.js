/**
 * utils/catalogue-keepers.js -- which customers' item lists a staff account keeps.
 *
 * A super admin ticks them per account (admin_user_catalogues, migration 079).
 * For an order-desk account that otherwise has no Customer Pricing, those
 * customers -- and only those -- open in Customer Pricing. Read fresh on every
 * call, so unticking takes effect at once. A database without the table yet
 * reads as "none", so nothing opens up before the migration is run.
 */
const { supabaseAdmin } = require('./supabase');

async function catalogueCompanyIds(adminUserId) {
    if (!adminUserId) return [];
    try {
        const { data, error } = await supabaseAdmin
            .from('admin_user_catalogues').select('company_id').eq('admin_user_id', adminUserId);
        if (error) return [];
        return [...new Set((data || []).map(r => r.company_id))];
    } catch (_) {
        return [];
    }
}

/** Replace an account's list with exactly these companies (that exist). */
async function setCatalogues(adminUserId, companyIds) {
    const ids = [...new Set((Array.isArray(companyIds) ? companyIds : []).map(String))];
    let keep = [];
    if (ids.length) {
        const { data } = await supabaseAdmin.from('companies').select('id').in('id', ids);
        keep = (data || []).map(r => r.id);
    }
    const { error: delErr } = await supabaseAdmin.from('admin_user_catalogues').delete().eq('admin_user_id', adminUserId);
    if (delErr) throw delErr;
    if (keep.length) {
        const { error } = await supabaseAdmin.from('admin_user_catalogues')
            .insert(keep.map(company_id => ({ admin_user_id: adminUserId, company_id })));
        if (error) throw error;
    }
    return keep;
}

module.exports = { catalogueCompanyIds, setCatalogues };
