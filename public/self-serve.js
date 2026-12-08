/**
 * public/self-serve.js -- the owner's Settings dialog in the store.
 *
 * Owners (a login with the owner role, for the whole company) switch their own
 * options: Inventory and the kiosk and their parts, Reports options, separate
 * PPG/Sundries invoices. Ordering rules and spend targets have their own
 * screens; this links to them. The server decides everything
 * (routes/self-serve-store.js); this only draws the switches.
 *
 * Uses the store's own globals (state, apiFetch, showTab): lexical, not on window.
 */
(function () {
    'use strict';
    const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    let data = null;
    let changed = false;   // reload on close, so tabs, Reports and Inventory match the new settings

    function css() {
        if (document.getElementById('ss-css')) return;
        const s = document.createElement('style');
        s.id = 'ss-css';
        s.textContent = `
        #ss-modal{position:fixed;inset:0;background:rgba(17,24,39,.5);z-index:60;display:flex;align-items:center;justify-content:center;padding:16px}
        #ss-modal[hidden]{display:none}
        .ss-box{background:#fff;border-radius:16px;box-shadow:0 25px 50px rgba(0,0,0,.25);width:100%;max-width:640px;max-height:90vh;overflow-y:auto;padding:24px}
        .ss-h{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
        .ss-h h3{font-size:20px;font-weight:700;margin:0;color:#111827}
        .ss-x{background:none;border:0;font-size:20px;color:#9ca3af;cursor:pointer}
        .ss-lead{font-size:14px;color:#6b7280;margin:0 0 14px}
        .ss-g{margin-top:16px}.ss-g h4{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#6b7280;margin:0 0 6px;font-weight:700}
        .ss-row{display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-top:1px solid #f1f5f9}
        .ss-row:first-of-type{border-top:0}
        .ss-row .t{flex:1}.ss-row .t b{display:block;font-size:14.5px;color:#111827}.ss-row .t span{font-size:13px;color:#6b7280}
        .ss-row .why{display:block;font-size:12px;color:#b45309;margin-top:2px}
        .ss-sub{margin-left:18px}
        .ss-tg{border:0;background:none;cursor:pointer;font-size:28px;line-height:1;padding:0 2px}
        .ss-tg.on{color:#16a34a}.ss-tg.off{color:#d1d5db}.ss-tg[disabled]{cursor:not-allowed;opacity:.5}
        .ss-link{background:none;border:1px solid #d1d5db;border-radius:8px;padding:6px 12px;font-size:13px;cursor:pointer;color:#1f2937;white-space:nowrap}
        .ss-note{font-size:13px;padding:10px 12px;border-radius:10px;margin-top:10px}
        .ss-note.lock{background:#fff7ed;color:#9a3412}.ss-note.err{background:#fef2f2;color:#b91c1c}.ss-note.ok{background:#f0fdf4;color:#166534}`;
        document.head.appendChild(s);
    }

    function modal() {
        let m = document.getElementById('ss-modal');
        if (!m) {
            m = document.createElement('div');
            m.id = 'ss-modal'; m.hidden = true;
            m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Settings');
            m.innerHTML = '<div class="ss-box" id="ss-box"></div>';
            m.addEventListener('click', e => { if (e.target === m) close(); });
            document.body.appendChild(m);
        }
        return m;
    }
    function close() {
        const m = document.getElementById('ss-modal'); if (m) m.hidden = true;
        if (changed) { changed = false; refreshAndReload(); }
    }

    function toggle(on, attrs, disabled) {
        return `<button class="ss-tg ${on ? 'on' : 'off'}" ${attrs} ${disabled ? 'disabled' : ''} aria-pressed="${on}" title="${on ? 'On, click to turn off' : 'Off, click to turn on'}"><i class="fas fa-toggle-${on ? 'on' : 'off'}"></i></button>`;
    }

    function draw(note) {
        const box = document.getElementById('ss-box');
        const d = data || {};
        const locked = !!d.locked;
        const groups = {};
        for (const m of d.modules || []) (groups[m.group] = groups[m.group] || []).push(m);
        const modRow = m => {
            const why = m.needs_subscription ? 'A paid option on your account. Ask your CHC rep to add it.'
                : (!m.enabled && m.blocked_by.length ? `Turn ${m.blocked_by.join(' and ')} on first.` : '');
            const sub = m.name === 'inventory' && m.enabled && (d.inventory_features || []).length
                ? `<div class="ss-sub">${d.inventory_features.map(f => `<div class="ss-row"><div class="t"><b>${esc(f.label)}</b><span>${esc(f.blurb)}</span></div>${toggle(f.enabled, `data-feature="${f.name}"`, locked)}</div>`).join('')}</div>` : '';
            return `<div class="ss-row"><div class="t"><b>${esc(m.label)}</b><span>${esc(m.blurb)}</span>${why ? `<span class="why">${esc(why)}</span>` : ''}</div>
                ${toggle(m.enabled, `data-module="${m.name}"`, locked || (!m.enabled && !m.available))}</div>${sub}`;
        };
        box.innerHTML = `
            <div class="ss-h"><h3><i class="fas fa-sliders" style="color:#1d4ed8;margin-right:8px"></i>Settings</h3><button class="ss-x" data-act="close" aria-label="Close"><i class="fas fa-times"></i></button></div>
            <p class="ss-lead">Switch parts of your console on or off. Turning something off never deletes anything; switching it back on restores it. Changes apply to every shop.</p>
            ${locked ? '<div class="ss-note lock"><i class="fas fa-lock" style="margin-right:6px"></i>CHC manages these settings for your account. Ask your CHC rep to change them.</div>' : ''}
            ${note ? `<div class="ss-note ${note.kind}">${esc(note.text)}</div>` : ''}
            ${d.sign_in_lock && d.sign_in_lock.locked ? `<div class="ss-note err" style="display:flex;gap:10px;align-items:center"><span style="flex:1"><i class="fas fa-lock" style="margin-right:6px"></i>Sign-in is locked for new devices after too many wrong access codes${d.sign_in_lock.locked_at ? ' (' + esc(new Date(d.sign_in_lock.locked_at).toLocaleString()) + ')' : ''}. Devices already signed in still work. If nobody here was trying, ask CHC to change your code first.</span><button class="ss-link" data-act="unlock">Unlock</button></div>` : ''}
            <div class="ss-g"><h4>Ordering</h4>
                <div class="ss-row"><div class="t"><b>Ordering rules</b><span>Order limits, stock limits, orders on hold and items that need a manager, with your approval passcodes.</span></div>
                    <button class="ss-link" data-act="rules">Open</button></div>
            </div>
            <div class="ss-g"><h4>Invoices</h4>
                <div class="ss-row"><div class="t"><b>Separate PPG and Sundries invoices</b><span>When an order has both, CHC sends one invoice for PPG paint lines and one for sundries. Handy when they get different discounts or rebates.</span></div>
                    ${toggle(!!d.split_invoices, 'data-act="split"', locked)}</div>
            </div>
            ${Object.keys(groups).map(g => `<div class="ss-g"><h4>${esc(g)}</h4>${groups[g].map(modRow).join('')}
                ${g === 'Reports' ? `<div class="ss-row"><div class="t"><b>Spend targets</b><span>PPG, Sundries and Total targets by shop, monthly, quarterly or yearly. ${d.targets ? 'On.' : 'Off.'}</span></div><button class="ss-link" data-act="targets">Open</button></div>` : ''}
            </div>`).join('')}`;
        wire();
    }

    // The store keeps the company's settings from sign-in; refresh them so the
    // reloaded page shows the new options, then reload.
    async function refreshAndReload() {
        try {
            // eslint-disable-next-line no-undef
            const resp = await apiFetch(`/store/${state.slug}/info`);
            const d = await resp.json();
            const saved = JSON.parse(sessionStorage.getItem('chc_company') || 'null');
            if (resp.ok && d.company && saved) sessionStorage.setItem('chc_company', JSON.stringify({ ...saved, settings: d.company.settings }));
        } catch (_) { /* reload anyway */ }
        location.reload();
    }

    async function call(path, body) {
        // eslint-disable-next-line no-undef
        const resp = await apiFetch(`/store/${state.slug}/settings${path}`, { method: 'PUT', body: JSON.stringify(body) });
        const out = await resp.json().catch(() => ({}));
        return { ok: resp.ok, status: resp.status, data: out };
    }

    async function apply(r) {
        if (r.ok) {
            const { message, ...rest } = r.data; data = rest; changed = true;
            draw({ kind: 'ok', text: (message || 'Saved.') + ' Your screens update when you close Settings.' });
        } else draw({ kind: 'err', text: (r.data && r.data.error) || 'That did not save.' });
    }

    function wire() {
        const box = document.getElementById('ss-box');
        box.querySelector('[data-act="close"]').onclick = close;
        box.querySelectorAll('[data-module]').forEach(b => b.onclick = async () => {
            const name = b.dataset.module; const m = data.modules.find(x => x.name === name); const enabled = !m.enabled;
            let r = await call(`/modules/${name}`, { enabled });
            if (r.status === 409 && r.data.dependents) {
                if (!confirm(r.data.error + '\n\nTurn it off anyway?')) return draw();
                r = await call(`/modules/${name}`, { enabled, confirm_dependents: true });
            }
            apply(r);
        });
        box.querySelectorAll('[data-feature]').forEach(b => b.onclick = async () => {
            const f = data.inventory_features.find(x => x.name === b.dataset.feature);
            apply(await call('/inventory-features', { features: { [f.name]: !f.enabled } }));
        });
        const ul = box.querySelector('[data-act="unlock"]');
        // eslint-disable-next-line no-undef
        if (ul) ul.onclick = async () => {
            // eslint-disable-next-line no-undef
            const resp = await apiFetch(`/store/${state.slug}/settings/sign-in/unlock`, { method: 'POST' });
            const out = await resp.json().catch(() => ({}));
            if (resp.ok) { data = { ...data, sign_in_lock: { locked: false } }; draw({ kind: 'ok', text: out.message || 'Unlocked.' }); }
            else draw({ kind: 'err', text: out.error || 'Could not unlock.' });
        };
        const sp = box.querySelector('[data-act="split"]');
        if (sp) sp.onclick = async () => apply(await call('/invoices', { split_invoices: !data.split_invoices }));
        const rules = box.querySelector('[data-act="rules"]');
        // eslint-disable-next-line no-undef
        if (rules) rules.onclick = () => { if (changed) return close(); close(); showTab('orders'); setTimeout(() => { if (window.ORules) window.ORules.openRules(); }, 300); };
        const tg = box.querySelector('[data-act="targets"]');
        // eslint-disable-next-line no-undef
        if (tg) tg.onclick = () => { if (changed) return close(); close(); showTab('reports'); setTimeout(() => { const el = document.getElementById('spend-targets'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 400); };
    }

    async function open() {
        css();
        const m = modal(); m.hidden = false;
        document.getElementById('ss-box').innerHTML = '<p class="ss-lead">Loading…</p>';
        try {
            // eslint-disable-next-line no-undef
            const resp = await apiFetch(`/store/${state.slug}/settings`);
            const d = await resp.json().catch(() => ({}));
            if (!resp.ok) { document.getElementById('ss-box').innerHTML = `<div class="ss-h"><h3>Settings</h3><button class="ss-x" onclick="document.getElementById('ss-modal').hidden=true" aria-label="Close"><i class="fas fa-times"></i></button></div><div class="ss-note err">${esc(d.error || 'Could not load your settings.')}</div>`; return; }
            data = d; draw();
        } catch (_) { document.getElementById('ss-box').innerHTML = '<div class="ss-note err">Could not load your settings.</div>'; }
    }

    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    window.SelfServe = { open, close };
})();
