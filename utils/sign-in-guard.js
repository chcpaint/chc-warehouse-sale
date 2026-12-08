/**
 * utils/sign-in-guard.js -- 5 wrong access codes lock a customer's code for new
 * devices; devices that have signed in before are remembered and never locked.
 *
 * Tables: migration 077_sign_in_lock.sql. Until that has run, every function
 * here quietly does nothing and sign-in works exactly as before: a missing
 * table must never stop a shop signing in (Assured above all).
 *
 * The browser keeps a random device id (localStorage) and sends it with the
 * sign-in and every store call. Only its SHA-256 is stored.
 *
 * What counts towards the lock: a wrong code from a device that is not
 * remembered for that customer. 5 of those within 24 hours lock it. A right
 * code clears the count. While locked, new devices are refused before the code
 * is even checked (so guessing cannot continue); remembered devices sign in as
 * normal. Locks stay until someone unlocks them.
 *
 * FIRST WEEK: when this goes live no device is remembered yet; each one is the
 * first time it signs in or uses the store. So for LEARNING_DAYS after the
 * first device is remembered, 5 wrong codes email CHC but do not lock, giving
 * every shop (Assured's ~90 above all) time to be remembered first.
 */
const crypto = require('crypto');
const { supabaseAdmin } = require('./supabase');

const MAX_FAILS = 5;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const LEARNING_DAYS = 7;

// When locking starts: LEARNING_DAYS after the first device was remembered.
let enforceCache = null;
async function enforcing(now = Date.now()) {
    if (enforceCache && now - enforceCache.at < 10 * 60 * 1000) return enforceCache.value;
    let value = false;
    try {
        const { data, error } = await supabaseAdmin.from('company_known_devices').select('first_seen_at')
            .order('first_seen_at', { ascending: true }).limit(1);
        if (!error && data && data[0]) value = now - new Date(data[0].first_seen_at).getTime() >= LEARNING_DAYS * 24 * 60 * 60 * 1000;
    } catch (_) { value = false; }
    enforceCache = { at: now, value };
    return value;
}

const missing = e => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /company_(sign_in|known_devices)|schema cache|does not exist/i.test(e.message || ''));

/** The stored form of a browser's device id, or null when it is not a usable id. */
function deviceHash(raw) {
    const id = String(raw || '');
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(id)) return null;
    return crypto.createHash('sha256').update(id).digest('hex');
}

const clientIp = req => String((req && (req.ip || (req.headers && req.headers['x-forwarded-for']))) || '').split(',')[0].trim().slice(0, 64) || null;
const agent = req => String((req && req.headers && req.headers['user-agent']) || '').slice(0, 300) || null;

async function isKnown(companyId, hash) {
    if (!companyId || !hash) return false;
    try {
        const { data, error } = await supabaseAdmin.from('company_known_devices').select('id')
            .eq('company_id', companyId).eq('device_hash', hash).maybeSingle();
        if (error) return false;
        return !!data;
    } catch (_) { return false; }
}

/** Remember this device for this customer (or bump when it was last seen). */
async function remember(companyId, hash, req) {
    if (!companyId || !hash) return;
    try {
        const now = new Date().toISOString();
        const { data, error } = await supabaseAdmin.from('company_known_devices').select('id')
            .eq('company_id', companyId).eq('device_hash', hash).maybeSingle();
        if (error) return;
        if (data) await supabaseAdmin.from('company_known_devices').update({ last_seen_at: now, ip: clientIp(req), user_agent: agent(req) }).eq('id', data.id);
        else await supabaseAdmin.from('company_known_devices').insert({ company_id: companyId, device_hash: hash, first_seen_at: now, last_seen_at: now, ip: clientIp(req), user_agent: agent(req) });
    } catch (e) { console.error('Remember device failed (non-blocking):', e.message); }
}

// A signed-in store page calls the API a lot; remember each device at most
// once an hour per server instead of on every request.
const seen = new Map();
function rememberSoon(companyId, rawDeviceId, req) {
    const hash = deviceHash(rawDeviceId);
    if (!companyId || !hash) return;
    const key = companyId + ':' + hash;
    const at = seen.get(key);
    if (at && Date.now() - at < 60 * 60 * 1000) return;
    seen.set(key, Date.now());
    if (seen.size > 5000) seen.clear();
    remember(companyId, hash, req).catch(() => {});
}

/** { locked, locked_at, failed_count, ... } for a customer, or an unlocked default. */
async function guardOf(companyId) {
    try {
        const { data, error } = await supabaseAdmin.from('company_sign_in_guard').select('*').eq('company_id', companyId).maybeSingle();
        if (error || !data) return { company_id: companyId, locked: false, failed_count: 0, available: !missing(error) };
        return { ...data, locked: !!data.locked_at, available: true };
    } catch (_) { return { company_id: companyId, locked: false, failed_count: 0, available: false }; }
}

async function saveGuard(companyId, fields) {
    const row = { ...fields, updated_at: new Date().toISOString() };
    const { data } = await supabaseAdmin.from('company_sign_in_guard').select('company_id').eq('company_id', companyId).maybeSingle();
    const { error } = data
        ? await supabaseAdmin.from('company_sign_in_guard').update(row).eq('company_id', companyId)
        : await supabaseAdmin.from('company_sign_in_guard').insert({ company_id: companyId, ...row });
    if (error) throw error;
}

/**
 * A wrong code. Returns { counted, failed_count, locked, just_locked, warned }.
 * Wrong codes from a remembered device are logged but not counted. In the first
 * week, reaching the limit returns warned (email CHC) instead of locking.
 */
async function recordFailure(companyId, req, known) {
    try {
        const { error: logErr } = await supabaseAdmin.from('company_sign_in_failures')
            .insert({ company_id: companyId, ip: clientIp(req), user_agent: agent(req), known_device: !!known });
        if (missing(logErr)) return { counted: false, failed_count: 0, locked: false, just_locked: false };
        const g = await guardOf(companyId);
        if (known) return { counted: false, failed_count: g.failed_count || 0, locked: g.locked, just_locked: false };
        const now = Date.now();
        const fresh = !g.first_failed_at || now - new Date(g.first_failed_at).getTime() > WINDOW_MS;
        const count = fresh ? 1 : (g.failed_count || 0) + 1;
        const reached = !g.locked && count >= MAX_FAILS;
        const lockNow = reached && await enforcing();
        await saveGuard(companyId, {
            failed_count: count,
            first_failed_at: fresh ? new Date(now).toISOString() : g.first_failed_at,
            last_failed_at: new Date(now).toISOString(),
            ...(lockNow ? { locked_at: new Date(now).toISOString() } : {}),
            // First week: warn once, then count again from zero.
            ...(reached && !lockNow ? { failed_count: 0, first_failed_at: null } : {})
        });
        return { counted: true, failed_count: count, locked: g.locked || lockNow, just_locked: lockNow, warned: reached && !lockNow };
    } catch (e) {
        console.error('Sign-in guard failure record error (non-blocking):', e.message);
        return { counted: false, failed_count: 0, locked: false, just_locked: false };
    }
}

/** A right code: the count starts again (a lock stays until someone unlocks it). */
async function recordSuccess(companyId) {
    try {
        const g = await guardOf(companyId);
        if (!g.available || (!g.failed_count && !g.first_failed_at)) return;
        await saveGuard(companyId, { failed_count: 0, first_failed_at: null });
    } catch (e) { console.error('Sign-in guard reset error (non-blocking):', e.message); }
}

async function unlock(companyId, byLabel) {
    await saveGuard(companyId, { locked_at: null, failed_count: 0, first_failed_at: null, unlocked_at: new Date().toISOString(), unlocked_by: String(byLabel || '').slice(0, 200) || null });
}

/** The latest wrong codes for a customer, newest first (for the email and the console). */
async function recentFailures(companyId, limit = 10) {
    try {
        const { data } = await supabaseAdmin.from('company_sign_in_failures').select('ip, user_agent, known_device, created_at')
            .eq('company_id', companyId).order('created_at', { ascending: false }).limit(limit);
        return data || [];
    } catch (_) { return []; }
}

/** Customers that are locked right now, among `companyIds` (all when null). */
async function lockedCompanies(companyIds) {
    try {
        let q = supabaseAdmin.from('company_sign_in_guard').select('company_id, locked_at, failed_count, last_failed_at').not('locked_at', 'is', null);
        if (Array.isArray(companyIds)) {
            if (!companyIds.length) return [];
            q = q.in('company_id', companyIds);
        }
        const { data, error } = await q;
        if (error) return [];
        return data || [];
    } catch (_) { return []; }
}

function _reset() { seen.clear(); enforceCache = null; }

module.exports = { MAX_FAILS, WINDOW_MS, LEARNING_DAYS, enforcing, deviceHash, isKnown, remember, rememberSoon, guardOf, recordFailure, recordSuccess, unlock, recentFailures, lockedCompanies, clientIp, _reset };
