/**
 * utils/session-check.js -- store sessions last 30 days, so they must still end
 * when they should:
 *
 *   - a shared access-code session carries `cv`, a fingerprint of the code it
 *     was made with. When CHC changes the code, the fingerprint no longer
 *     matches and every device signed in with the old code is signed out.
 *   - a personal login ends when that login is switched off.
 *
 * Each answer is cached for a minute per server so a busy store page does not
 * hit the database on every call. If the database cannot be reached the
 * session is allowed (fail open): a blip must never sign every shop out.
 * Sessions made before this existed carry no `cv` and simply run out.
 */
const crypto = require('crypto');
const { supabaseAdmin } = require('./supabase');

const SESSION_DAYS = 30;
const CACHE_MS = 60 * 1000;
const cache = new Map();

/** A short fingerprint of a stored (hashed) access code. Never reveals the code. */
function codeVersion(storedHash) {
    if (!storedHash) return null;
    return crypto.createHash('sha256').update(String(storedHash)).digest('hex').slice(0, 16);
}

async function cached(key, load) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const value = await load();
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 5000) cache.clear();
    return value;
}

/** true / false, or null when it could not be checked (treated as allowed). */
async function codeStillCurrent(companyId, cv) {
    try {
        const load = async () => {
            const { data, error } = await supabaseAdmin.from('companies').select('access_code').eq('id', companyId).maybeSingle();
            if (error) throw error;
            return data ? codeVersion(data.access_code) : '';
        };
        if (await cached('cv:' + companyId, load) === cv) return true;
        // The cached fingerprint may be older than the session (someone just
        // signed in with a newly changed code): look again before ending it.
        cache.delete('cv:' + companyId);
        return await cached('cv:' + companyId, load) === cv;
    } catch (_) { return null; }
}

async function userStillActive(companyId, userId) {
    try {
        return await cached('u:' + userId, async () => {
            const { data, error } = await supabaseAdmin.from('company_users').select('is_active, company_id').eq('id', userId).maybeSingle();
            if (error) throw error;
            return !!(data && data.is_active !== false && data.company_id === companyId);
        }) || await (async () => {
            // Switched back on a moment ago? Look again before ending the session.
            cache.delete('u:' + userId);
            return cached('u:' + userId, async () => {
                const { data, error } = await supabaseAdmin.from('company_users').select('is_active, company_id').eq('id', userId).maybeSingle();
                if (error) throw error;
                return !!(data && data.is_active !== false && data.company_id === companyId);
            });
        })();
    } catch (_) { return null; }
}

function forget(key) { if (key) cache.delete(key); else cache.clear(); }

module.exports = { SESSION_DAYS, codeVersion, codeStillCurrent, userStillActive, forget };
