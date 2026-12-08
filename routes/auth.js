const express = require('express');
const { clientSettings } = require('../utils/billing');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { supabaseAdmin } = require('../utils/supabase');
const { stripHtml, validateEmail } = require('../utils/sanitize');
const { recordLogin } = require('../utils/people-activity');
const { moduleEnabled } = require('../utils/modules');
const guard = require('../utils/sign-in-guard');
const { codeVersion, SESSION_DAYS } = require('../utils/session-check');
const { sendSignInLocked } = require('../utils/email');

// Store sign-ins last this long on a device (they used to end after a day).
const STORE_SESSION = `${SESSION_DAYS}d`;

/**
 * Tell the distributor (CHC: info@chcpaint.com) that a customer's code locked.
 * Never blocks or changes the answer to the person signing in.
 */
async function alertLocked(company, req, { warningOnly = false } = {}) {
    try {
        let q = supabaseAdmin.from('distributors').select('id, support_email, is_default');
        q = company.distributor_id ? q.eq('id', company.distributor_id) : q.eq('is_default', true);
        const { data: d } = await q.maybeSingle();
        const to = [(d && d.support_email) || 'info@chcpaint.com'];
        const failures = await guard.recentFailures(company.id, 10);
        const base = (process.env.APP_URL || process.env.PUBLIC_URL || 'https://chcsale.com').replace(/\/$/, '');
        await sendSignInLocked({ to, companyName: company.name, lockedAt: new Date().toISOString(), failures, consoleUrl: `${base}/admin`, maxFails: guard.MAX_FAILS, warningOnly });
        await supabaseAdmin.from('audit_log').insert({ admin_id: null, action: warningOnly ? 'sign_in_lock_warning' : 'sign_in_locked', entity_type: 'company', entity_id: company.id,
            details: { attempts: guard.MAX_FAILS, alerted: to, ip: guard.clientIp(req) }, ip_address: req.ip });
    } catch (e) { console.error('Sign-in locked alert failed (non-blocking):', e.message); }
}

const router = express.Router();

/**
 * A company's slug is only unique within its distributor, so every lookup by
 * slug must be scoped to the distributor the request arrived on. req.distributor
 * is always set in production (see utils/tenant.js); the guard just keeps this
 * route working unchanged in tests that build a bare app without that middleware.
 */
function scopedBySlug(query, req) {
    return req.distributor ? query.eq('distributor_id', req.distributor.id) : query;
}

/**
 * POST /api/auth/company-login
 * Company users log in with slug + access code
 */
router.post('/company-login', async (req, res) => {
    try {
        const slug = stripHtml(req.body.slug);
        const accessCode = req.body.access_code;

        if (!slug || !accessCode) {
            return res.status(400).json({ error: 'Company identifier and access code are required.' });
        }

        // Look up company by slug, scoped to this request's distributor
        const { data: company, error } = await scopedBySlug(supabaseAdmin
            .from('companies')
            .select('id, name, slug, access_code, logo_url, is_active, settings, distributor_id')
            .eq('slug', slug), req)
            .single();

        if (error || !company) {
            return res.status(401).json({ error: 'Invalid company or access code.' });
        }

        if (!company.is_active) {
            return res.status(403).json({ error: 'This company account is currently inactive.' });
        }

        // 5 wrong codes from new devices lock the code for new devices
        // (utils/sign-in-guard.js). A device that has signed in before is
        // remembered and always gets through, so a lock never stops a shop
        // that already uses the portal. While locked, a new device is refused
        // before the code is checked, so guessing cannot carry on.
        const device = guard.deviceHash(req.body.device_id);
        const known = await guard.isKnown(company.id, device);
        if (!known) {
            const g = await guard.guardOf(company.id);
            if (g.locked) {
                return res.status(423).json({ locked: true,
                    error: 'Sign-in is locked for new devices after too many wrong codes. Ask CHC or your account owner to unlock it.' });
            }
        }

        // Verify access code
        const validCode = await bcrypt.compare(accessCode, company.access_code);
        if (!validCode) {
            const f = await guard.recordFailure(company.id, req, known);
            if (f.warned) alertLocked(company, req, { warningOnly: true });
            if (f.just_locked) {
                alertLocked(company, req);
                return res.status(423).json({ locked: true,
                    error: 'Too many wrong codes. Sign-in is now locked for new devices. CHC has been told; ask CHC or your account owner to unlock it.' });
            }
            const left = f.counted ? Math.max(0, guard.MAX_FAILS - f.failed_count) : null;
            return res.status(401).json({ error: 'Invalid company or access code.' + (left !== null && left <= 3 ? ` ${left} ${left === 1 ? 'try' : 'tries'} left before sign-in locks.` : '') });
        }

        // A company that tracks who orders (People & activity) signs in as
        // individuals only. Checked after the code so the shared code is still
        // what proves who is asking, and the answer tells a legitimate caller
        // exactly what to do instead.
        if (moduleEnabled(company.settings, 'activity')) {
            await recordLogin({ companyId: company.id, email: null, event: 'shared_refused', req });
            return res.status(403).json({
                error: 'This account signs in with your own email and password. Use your personal login, or ask your account owner for an invite.',
                individual_login_required: true
            });
        }

        await guard.recordSuccess(company.id);
        if (device) await guard.remember(company.id, device, req);

        // Generate JWT. `cv` ties the session to this access code: when CHC
        // changes the code, every device signed in with the old one is signed
        // out (middleware/auth.js), even though sessions now last 30 days.
        const token = jwt.sign({
            type: 'company',
            company_id: company.id,
            slug: company.slug,
            company_name: company.name,
            distributor_id: company.distributor_id,
            cv: codeVersion(company.access_code)
        }, process.env.JWT_SECRET, { expiresIn: STORE_SESSION });

        res.json({
            token,
            company: {
                id: company.id,
                name: company.name,
                slug: company.slug,
                logo_url: company.logo_url,
                settings: company.settings
            }
        });

    } catch (err) {
        console.error('Company login error:', err);
        res.status(500).json({ error: 'Login failed. Please try again.' });
    }
});

/**
 * POST /api/auth/admin-login
 * Admin users log in with email + password
 */
router.post('/admin-login', async (req, res) => {
    try {
        const email = stripHtml(req.body.email)?.toLowerCase();
        const password = req.body.password;

        if (!email || !password) {
            return res.status(400).json({ error: 'Email and password are required.' });
        }

        if (!validateEmail(email)) {
            return res.status(400).json({ error: 'Invalid email format.' });
        }

        // Look up admin
        const { data: admin, error } = await supabaseAdmin
            .from('admin_users')
            .select('id, email, name, role, company_id, branch_id, distributor_id, password_hash, is_active, must_change_password, is_branch_manager')
            .eq('email', email)
            .single();

        if (error || !admin) {
            return res.status(401).json({ error: 'Invalid email or password.' });
        }

        // platform_admin isn't tied to a distributor and can sign in from any
        // of them; everyone else only from the distributor they belong to.
        // Same message as a wrong password -- this shouldn't reveal that the
        // email exists under a different distributor.
        if (req.distributor && admin.role !== 'platform_admin'
            && admin.distributor_id && admin.distributor_id !== req.distributor.id) {
            return res.status(401).json({ error: 'Invalid email or password.' });
        }

        if (!admin.is_active) {
            return res.status(403).json({ error: 'This admin account is disabled.' });
        }

        // An invited account that has not set a password yet cannot log in.
        if (!admin.password_hash) {
            return res.status(403).json({ error: 'This invite has not been accepted yet. Check your email for the set-password link.' });
        }

        // Verify password
        const validPassword = await bcrypt.compare(password, admin.password_hash);
        if (!validPassword) {
            return res.status(401).json({ error: 'Invalid email or password.' });
        }

        // Update last login
        await supabaseAdmin
            .from('admin_users')
            .update({ last_login: new Date().toISOString() })
            .eq('id', admin.id);

        // Generate JWT
        const token = jwt.sign({
            type: 'admin',
            admin_id: admin.id,
            role: admin.role,
            company_id: admin.company_id,
            branch_id: admin.branch_id,
            distributor_id: admin.distributor_id
        }, process.env.JWT_SECRET, { expiresIn: '12h' });

        res.json({
            token,
            // Surfaced so the console can put the change-password screen up
            // immediately. It is a convenience, not the control: the API
            // refuses everything else regardless of what the browser does.
            must_change_password: admin.must_change_password === true,
            admin: {
                id: admin.id,
                email: admin.email,
                name: admin.name,
                role: admin.role,
                company_id: admin.company_id,
                branch_id: admin.branch_id,
                distributor_id: admin.distributor_id,
                must_change_password: admin.must_change_password === true,
                is_branch_manager: admin.is_branch_manager === true
            }
        });

    } catch (err) {
        console.error('Admin login error:', err);
        res.status(500).json({ error: 'Login failed. Please try again.' });
    }
});

/**
 * POST /api/auth/admin-setup
 * Create first super admin (only works when no admins exist)
 */
router.post('/admin-setup', async (req, res) => {
    try {
        // Check if any admins exist
        const { count } = await supabaseAdmin
            .from('admin_users')
            .select('id', { count: 'exact', head: true });

        if (count > 0) {
            return res.status(403).json({ error: 'Admin setup already completed.' });
        }

        const { email, password, name } = req.body;

        if (!email || !password || !name) {
            return res.status(400).json({ error: 'Email, password, and name are required.' });
        }

        if (!validateEmail(email)) {
            return res.status(400).json({ error: 'Invalid email format.' });
        }

        // Password strength check
        if (password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
            return res.status(400).json({
                error: 'Password must be at least 8 characters with uppercase, lowercase, and a number.'
            });
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const { data: admin, error } = await supabaseAdmin
            .from('admin_users')
            .insert({
                email: email.toLowerCase(),
                password_hash: passwordHash,
                name: stripHtml(name),
                role: 'super_admin',
                is_active: true
            })
            .select('id, email, name, role')
            .single();

        if (error) {
            console.error('Admin setup error:', error);
            return res.status(500).json({ error: 'Failed to create admin account.' });
        }

        const token = jwt.sign({
            type: 'admin',
            admin_id: admin.id,
            role: 'super_admin',
            company_id: null
        }, process.env.JWT_SECRET, { expiresIn: '12h' });

        res.status(201).json({ token, admin });

    } catch (err) {
        console.error('Admin setup error:', err);
        res.status(500).json({ error: 'Setup failed.' });
    }
});

/** Shared password policy. */
function weakPassword(pw) {
    return !pw || pw.length < 8 || !/[A-Z]/.test(pw) || !/[a-z]/.test(pw) || !/[0-9]/.test(pw);
}
const PW_RULE = 'Password must be at least 8 characters with uppercase, lowercase, and a number.';

/**
 * POST /api/auth/admin-forgot   Body: { email }
 * "Forgot password?" on the CHC console sign-in. Always answers the same way,
 * so it cannot be used to discover which addresses have accounts.
 */
router.post('/admin-forgot', async (req, res) => {
    const generic = { message: 'If that email belongs to a CHC console account, a password-reset link is on its way. It can take a few minutes to arrive -- check your junk folder too.' };
    try {
        const email = stripHtml(req.body.email || '').trim();
        if (!email) return res.status(400).json({ error: 'Enter your email address.' });
        const result = await require('../utils/admin-reset').requestAdminPasswordReset({ email, distributor: req.distributor });
        if (result.reason === 'email_failed') console.error('Admin password reset email FAILED for', email, '-', result.error);
        res.json(generic);
    } catch (err) {
        console.error('Admin forgot error:', err);
        res.json(generic);   // an error must not reveal anything either
    }
});

/**
 * POST /api/auth/admin-accept-invite   Body: { token, password }
 * A CHC staff member sets their password from an invite link and is logged in.
 */
router.post('/admin-accept-invite', async (req, res) => {
    try {
        const token = String(req.body.token || '');
        const password = req.body.password;
        if (!token) return res.status(400).json({ error: 'Missing invite token.' });
        if (weakPassword(password)) return res.status(400).json({ error: PW_RULE });

        const { data: admin } = await supabaseAdmin
            .from('admin_users')
            .select('id, email, name, role, company_id, branch_id, distributor_id, invite_expires_at, is_active')
            .eq('invite_token', token)
            .maybeSingle();

        if (!admin) return res.status(400).json({ error: 'This invite link is invalid or has already been used.' });
        if (!admin.is_active) return res.status(403).json({ error: 'This account is disabled.' });
        if (admin.invite_expires_at && new Date(admin.invite_expires_at) < new Date()) {
            return res.status(400).json({ error: 'This invite has expired. Ask an administrator to resend it.' });
        }

        const passwordHash = await bcrypt.hash(password, 12);
        await supabaseAdmin.from('admin_users')
            .update({ password_hash: passwordHash, must_change_password: false, invite_token: null, invite_expires_at: null, last_login: new Date().toISOString(), updated_at: new Date().toISOString() })
            .eq('id', admin.id);

        const jwtToken = jwt.sign({
            type: 'admin', admin_id: admin.id, role: admin.role, company_id: admin.company_id, branch_id: admin.branch_id,
            distributor_id: admin.distributor_id
        }, process.env.JWT_SECRET, { expiresIn: '12h' });

        res.json({
            token: jwtToken,
            admin: { id: admin.id, email: admin.email, name: admin.name, role: admin.role, company_id: admin.company_id, branch_id: admin.branch_id, distributor_id: admin.distributor_id }
        });
    } catch (err) {
        console.error('Admin accept-invite error:', err);
        res.status(500).json({ error: 'Could not activate the account.' });
    }
});

/**
 * POST /api/auth/company-user-login   Body: { slug, email, password }
 * Individual customer login, available when the company has the Customer-users
 * module on. The order placed in this session is attributed to this person.
 */
router.post('/company-user-login', async (req, res) => {
    try {
        const slug = stripHtml(req.body.slug);
        const email = stripHtml(req.body.email)?.toLowerCase();
        const password = req.body.password;
        if (!slug || !email || !password) return res.status(400).json({ error: 'Company, email and password are required.' });

        const { data: company } = await scopedBySlug(supabaseAdmin
            .from('companies')
            .select('id, name, slug, logo_url, is_active, settings, distributor_id')
            .eq('slug', slug), req)
            .maybeSingle();
        if (!company || !company.is_active) return res.status(401).json({ error: 'Invalid company or credentials.' });

        const usersOn = company.settings?.users?.enabled === true;
        if (!usersOn) return res.status(403).json({ error: 'Individual logins are not enabled for this company.' });

        const { data: user } = await supabaseAdmin
            .from('company_users')
            .select('id, email, name, role, location_id, password_hash, is_active')
            .eq('company_id', company.id)
            .eq('email', email)
            .maybeSingle();

        // Every attempt that reaches a real company is logged (who, when, from
        // where) for the customer's People & activity view. The caller is told
        // nothing different for any of them.
        if (!user || !user.is_active || !user.password_hash) {
            await recordLogin({ companyId: company.id, user: user || null, email, event: user && !user.is_active ? 'disabled' : 'failed', req });
            return res.status(401).json({ error: 'Invalid company or credentials.' });
        }
        const ok = await bcrypt.compare(password, user.password_hash);
        if (!ok) {
            await recordLogin({ companyId: company.id, user, event: 'failed', req });
            return res.status(401).json({ error: 'Invalid company or credentials.' });
        }

        await supabaseAdmin.from('company_users').update({ last_login: new Date().toISOString() }).eq('id', user.id);
        await recordLogin({ companyId: company.id, user, event: 'login', req });
        // A personal login remembers the device too, so it is never caught by
        // a lock on the shared code (and an owner can always sign in to unlock).
        const device = guard.deviceHash(req.body.device_id);
        if (device) await guard.remember(company.id, device, req);

        const token = jwt.sign({
            type: 'company_user',
            company_id: company.id, slug: company.slug, company_name: company.name,
            user_id: user.id, user_name: user.name, user_email: user.email, user_role: user.role,
            location_id: user.location_id, distributor_id: company.distributor_id
        }, process.env.JWT_SECRET, { expiresIn: STORE_SESSION });

        res.json({
            token,
            company: { id: company.id, name: company.name, slug: company.slug, logo_url: company.logo_url, settings: clientSettings(company.settings) },
            user: { id: user.id, name: user.name, email: user.email, role: user.role, location_id: user.location_id }
        });
    } catch (err) {
        console.error('Company user login error:', err);
        res.status(500).json({ error: 'Login failed. Please try again.' });
    }
});

/**
 * POST /api/auth/company-user-forgot   Body: { slug, email }
 * "Forgot password?" on the customer sign-in. Always answers the same way, so
 * it cannot be used to discover which emails have accounts; /api/auth/ is
 * already rate-limited per IP in server.js.
 */
router.post('/company-user-forgot', async (req, res) => {
    const generic = { message: 'If that email belongs to an account, a password-reset link is on its way. It can take a few minutes to arrive.' };
    try {
        const slug = stripHtml(req.body.slug || '');
        const email = req.body.email;
        if (!slug || !email) return res.status(400).json({ error: 'Enter your email address.' });

        const { data: company } = await scopedBySlug(supabaseAdmin
            .from('companies')
            .select('id, name, slug, is_active, settings, distributor_id')
            .eq('slug', slug), req)
            .maybeSingle();

        const result = await require('../utils/company-users').requestPasswordReset({ company, email });
        if (result.reason === 'email_failed') console.error('Password reset email failed for', stripHtml(email));
        res.json(generic);
    } catch (err) {
        console.error('Company user forgot error:', err);
        res.json(generic);   // do not let an error reveal anything either
    }
});

/**
 * POST /api/auth/company-accept-invite   Body: { token, password }
 * A customer user sets their password from an invite and is logged in.
 */
router.post('/company-accept-invite', async (req, res) => {
    try {
        const token = String(req.body.token || '');
        const password = req.body.password;
        if (!token) return res.status(400).json({ error: 'Missing invite token.' });
        if (weakPassword(password)) return res.status(400).json({ error: PW_RULE });

        const { data: user } = await supabaseAdmin
            .from('company_users')
            .select('id, email, name, role, location_id, company_id, invite_expires_at, is_active, password_hash')
            .eq('invite_token', token)
            .maybeSingle();
        if (!user) return res.status(400).json({ error: 'This invite link is invalid or has already been used.' });
        if (!user.is_active) return res.status(403).json({ error: 'This account is disabled.' });
        if (user.invite_expires_at && new Date(user.invite_expires_at) < new Date()) {
            return res.status(400).json({ error: 'This invite has expired. Ask your administrator to resend it.' });
        }

        const { data: company } = await supabaseAdmin
            .from('companies').select('id, name, slug, logo_url, settings, distributor_id').eq('id', user.company_id).maybeSingle();

        const passwordHash = await bcrypt.hash(password, 12);
        await supabaseAdmin.from('company_users')
            .update({ password_hash: passwordHash, invite_token: null, invite_expires_at: null, last_login: new Date().toISOString(), updated_at: new Date().toISOString() })
            .eq('id', user.id);
        await recordLogin({ companyId: company.id, user, event: user.password_hash ? 'password_reset' : 'password_set', req });

        const jwtToken = jwt.sign({
            type: 'company_user',
            company_id: company.id, slug: company.slug, company_name: company.name,
            user_id: user.id, user_name: user.name, user_email: user.email, user_role: user.role,
            location_id: user.location_id, distributor_id: company.distributor_id
        }, process.env.JWT_SECRET, { expiresIn: STORE_SESSION });

        res.json({
            token: jwtToken,
            company: { id: company.id, name: company.name, slug: company.slug, logo_url: company.logo_url, settings: clientSettings(company.settings) },
            user: { id: user.id, name: user.name, email: user.email, role: user.role, location_id: user.location_id }
        });
    } catch (err) {
        console.error('Company accept-invite error:', err);
        res.status(500).json({ error: 'Could not activate the account.' });
    }
});

module.exports = router;
