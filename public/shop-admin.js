/**
 * public/shop-admin.js -- the Manage screen in the store.
 *
 * For the people CHC ticks as a customer's managers (routes/shop-admin-store.js
 * decides everything; this only draws). Sections:
 *   People   invite staff, resend an invite, switch off someone who has left
 *   Shops    add a shop, rename it, and the storage areas (homes) items live in
 *   Items    add from CHC's master list at list price, or ask for a new item
 *   Kiosks   add a tablet, switch scanning out / ordering per tablet, ID badges
 *   Stock    min / max, home, add stock, count, adjust, print a label
 * plus links to Settings and Ordering rules for managers of the whole company.
 *
 * Uses the store's own globals (state, apiFetch, showTab): lexical, not on window.
 */
(function () {
    'use strict';
    /* global state, apiFetch, showTab */
    const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const money = n => '$' + Number(n || 0).toFixed(2);
    const num = v => (v === null || v === undefined || v === '' ? '' : String(Number(v)));
    let info = null;            // GET /manage
    let tab = 'people';
    let stockLoc = null;
    let lastLink = null;        // a new tablet link, shown once

    const TABS = [
        ['people', 'fa-users', 'People'],
        ['shops', 'fa-store', 'Shops & storage'],
        ['items', 'fa-box-open', 'Items'],
        ['kiosks', 'fa-tablet-screen-button', 'Kiosks'],
        ['stock', 'fa-boxes-stacked', 'Stock & labels']
    ];

    function css() {
        if (document.getElementById('sa-css')) return;
        const s = document.createElement('style');
        s.id = 'sa-css';
        s.textContent = `
        #sa-modal{position:fixed;inset:0;background:rgba(17,24,39,.5);z-index:60;display:flex;align-items:center;justify-content:center;padding:12px}
        #sa-modal[hidden]{display:none}
        .sa-box{background:#fff;border-radius:16px;box-shadow:0 25px 50px rgba(0,0,0,.25);width:100%;max-width:1040px;height:min(92vh,860px);display:flex;flex-direction:column;overflow:hidden}
        .sa-top{display:flex;align-items:center;gap:12px;padding:16px 20px;border-bottom:1px solid #e5e7eb}
        .sa-top h3{margin:0;font-size:19px;font-weight:700;color:#111827;flex:1}
        .sa-top small{display:block;font-weight:400;font-size:13px;color:#6b7280}
        .sa-x{background:none;border:0;font-size:20px;color:#9ca3af;cursor:pointer}
        .sa-body{display:flex;flex:1;min-height:0}
        .sa-nav{width:200px;border-right:1px solid #e5e7eb;padding:10px;display:flex;flex-direction:column;gap:2px;overflow-y:auto}
        .sa-nav button{display:flex;align-items:center;gap:10px;text-align:left;border:0;background:none;padding:9px 10px;border-radius:8px;font-size:14px;color:#374151;cursor:pointer}
        .sa-nav button:hover{background:#f3f4f6}.sa-nav button.on{background:#eff6ff;color:#1d4ed8;font-weight:600}
        .sa-nav button[disabled]{opacity:.45;cursor:not-allowed}
        .sa-nav hr{border:0;border-top:1px solid #e5e7eb;margin:8px 0}
        .sa-main{flex:1;overflow-y:auto;padding:18px 22px}
        .sa-main h4{margin:0 0 4px;font-size:16px;color:#111827}
        .sa-lead{font-size:13.5px;color:#6b7280;margin:0 0 14px;max-width:70ch}
        .sa-card{border:1px solid #e5e7eb;border-radius:12px;padding:14px;margin-bottom:14px}
        .sa-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
        .sa-in{border:1px solid #d1d5db;border-radius:8px;padding:7px 10px;font-size:14px;min-width:0}
        .sa-in:focus{outline:2px solid #93c5fd;border-color:#3b82f6}
        .sa-btn{border:1px solid #d1d5db;background:#fff;border-radius:8px;padding:7px 12px;font-size:13.5px;cursor:pointer;color:#1f2937;white-space:nowrap}
        .sa-btn:hover{background:#f9fafb}.sa-btn.pri{background:#1d4ed8;border-color:#1d4ed8;color:#fff}.sa-btn.pri:hover{background:#1e40af}
        .sa-btn.dan{color:#b91c1c;border-color:#fecaca}.sa-btn.sm{padding:4px 9px;font-size:12.5px}
        .sa-btn:focus-visible,.sa-nav button:focus-visible,.sa-tg:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
        table.sa-t{width:100%;border-collapse:collapse;font-size:13.5px}
        .sa-t th{text-align:left;font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;padding:6px 8px;border-bottom:1px solid #e5e7eb;font-weight:700}
        .sa-t td{padding:8px;border-bottom:1px solid #f1f5f9;vertical-align:middle}
        .sa-t td.n{text-align:right;font-variant-numeric:tabular-nums}
        .sa-t input.sa-in{width:64px;padding:5px 7px}
        .sa-t td.item{min-width:200px}.sa-t td.acts{text-align:right;min-width:250px}.sa-t td.acts .sa-btn{margin:2px 0}
        .sa-t input.sa-in.home{width:120px}
        .sa-scroll{overflow-x:auto}
        .sa-pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600}
        .sa-pill.g{background:#dcfce7;color:#166534}.sa-pill.y{background:#fef3c7;color:#92400e}.sa-pill.r{background:#fee2e2;color:#991b1b}.sa-pill.b{background:#dbeafe;color:#1e40af}.sa-pill.s{background:#f3f4f6;color:#4b5563}
        .sa-chip{display:inline-flex;align-items:center;gap:6px;background:#f3f4f6;border-radius:999px;padding:4px 10px;font-size:13px;margin:0 6px 6px 0}
        .sa-chip button{border:0;background:none;color:#9ca3af;cursor:pointer;padding:0}
        .sa-tg{border:0;background:none;cursor:pointer;font-size:24px;line-height:1;padding:0 2px}
        .sa-tg.on{color:#16a34a}.sa-tg.off{color:#d1d5db}.sa-tg[disabled]{opacity:.45;cursor:not-allowed}
        .sa-note{font-size:13px;padding:10px 12px;border-radius:10px;margin:0 0 12px}
        .sa-note.ok{background:#f0fdf4;color:#166534}.sa-note.err{background:#fef2f2;color:#b91c1c}.sa-note.info{background:#eff6ff;color:#1e3a8a}.sa-note.warn{background:#fff7ed;color:#9a3412}
        .sa-link{font-family:ui-monospace,monospace;font-size:12.5px;background:#f9fafb;border:1px dashed #cbd5e1;border-radius:8px;padding:8px;word-break:break-all;margin:8px 0}
        .sa-muted{color:#6b7280;font-size:12.5px}
        @media (max-width:760px){.sa-body{flex-direction:column}.sa-nav{width:auto;flex-direction:row;overflow-x:auto;border-right:0;border-bottom:1px solid #e5e7eb}.sa-nav hr{display:none}.sa-nav button span{white-space:nowrap}.sa-box{height:96vh}}
        @media (prefers-reduced-motion:reduce){#sa-modal *{transition:none!important}}`;
        document.head.appendChild(s);
    }

    async function api(path, opts) {
        const o = opts || {};
        const resp = await apiFetch(`/store/${state.slug}${path}`, {
            method: o.method || 'GET',
            ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {})
        });
        const data = resp.headers.get('content-type') && resp.headers.get('content-type').includes('json') ? await resp.json().catch(() => ({})) : null;
        return { ok: resp.ok, status: resp.status, data: data || {}, resp };
    }
    const m = (path, opts) => api('/manage' + path, opts);

    function modal() {
        let el = document.getElementById('sa-modal');
        if (!el) {
            el = document.createElement('div');
            el.id = 'sa-modal'; el.hidden = true;
            el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Manage');
            el.innerHTML = '<div class="sa-box"><div class="sa-top"><h3 id="sa-title">Manage</h3><button class="sa-x" id="sa-close" aria-label="Close"><i class="fas fa-times"></i></button></div><div class="sa-body"><nav class="sa-nav" id="sa-nav" aria-label="Manage sections"></nav><div class="sa-main" id="sa-main"></div></div></div>';
            el.addEventListener('click', e => { if (e.target === el) close(); });
            document.body.appendChild(el);
            document.getElementById('sa-close').onclick = close;
        }
        return el;
    }
    function close() { const el = document.getElementById('sa-modal'); if (el) el.hidden = true; }
    const main = () => document.getElementById('sa-main');
    function note(kind, text) { return text ? `<div class="sa-note ${kind}" role="status">${esc(text)}</div>` : ''; }
    function flash(kind, text) {
        const host = document.getElementById('sa-flash');
        if (host) host.innerHTML = note(kind, text);
    }
    const locOptions = (sel, withAny) => (withAny ? `<option value="">Any of your shops</option>` : '') +
        (info.locations || []).map(l => `<option value="${l.id}" ${sel === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('');

    function drawNav() {
        const enabled = {
            people: info.people_on, shops: true, items: true, kiosks: info.kiosk_on, stock: info.inventory_on
        };
        const nav = document.getElementById('sa-nav');
        nav.innerHTML = TABS.map(([k, icon, label]) =>
            `<button data-tab="${k}" class="${tab === k ? 'on' : ''}" ${enabled[k] ? '' : 'disabled title="Not switched on for your account"'}><i class="fas ${icon}" style="width:18px"></i><span>${label}</span></button>`).join('') +
            (info.settings_on ? `<hr><button data-go="settings"><i class="fas fa-sliders" style="width:18px"></i><span>Settings</span></button>` : '') +
            `<button data-go="rules"><i class="fas fa-scale-balanced" style="width:18px"></i><span>Ordering rules</span></button>`;
        nav.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { if (b.disabled) return; tab = b.dataset.tab; drawNav(); draw(); });
        const st = nav.querySelector('[data-go="settings"]');
        if (st) st.onclick = () => { close(); if (window.SelfServe) window.SelfServe.open(); };
        nav.querySelector('[data-go="rules"]').onclick = () => { close(); showTab('orders'); setTimeout(() => { if (window.ORules) window.ORules.openRules(); }, 300); };
    }

    function draw() {
        const f = { people: drawPeople, shops: drawShops, items: drawItems, kiosks: drawKiosks, stock: drawStock }[tab];
        f();
    }

    // ------------------------------------------------------------ People
    async function drawPeople() {
        main().innerHTML = '<p class="sa-lead">Loading…</p>';
        const r = await m('/people');
        if (!r.ok) { main().innerHTML = note('err', r.data.error || 'Could not load your people.'); return; }
        const rows = r.data.people || [];
        const pill = u => u.status === 'active' ? '<span class="sa-pill g">Active</span>' : u.status === 'invited' ? '<span class="sa-pill y">Invited</span>' : '<span class="sa-pill s">Switched off</span>';
        main().innerHTML = `
            <h4>People</h4>
            <p class="sa-lead">Invite the people who order or count stock. Each gets an email to set a password, and their orders carry their name. When someone leaves, switch them off: they can no longer sign in, and their past orders keep their name.</p>
            <div id="sa-flash"></div>
            <form class="sa-card" id="sa-add-person"><div class="sa-row">
                <input class="sa-in" id="sa-p-name" placeholder="Name" autocomplete="off" required style="flex:1 1 160px" aria-label="Name">
                <input class="sa-in" id="sa-p-email" type="email" placeholder="Email" autocomplete="off" required style="flex:1 1 220px" aria-label="Email">
                ${info.me.company_wide ? `<select class="sa-in" id="sa-p-loc" aria-label="Shop">${locOptions(null, true)}</select>` : ''}
                <button class="sa-btn pri" type="submit"><i class="fas fa-paper-plane"></i> Send invite</button>
            </div></form>
            <div class="sa-scroll"><table class="sa-t"><thead><tr><th>Name</th><th>Email</th><th>Shop</th><th>Status</th><th></th></tr></thead><tbody>
            ${rows.map(u => `<tr>
                <td><b>${esc(u.name)}</b>${u.is_me ? ' <span class="sa-muted">(you)</span>' : ''}${u.role === 'owner' ? ' <span class="sa-pill b">Owner</span>' : ''}${u.can_manage ? ' <span class="sa-pill b">Manager</span>' : ''}</td>
                <td>${esc(u.email)}</td><td>${esc(u.location_name || 'Any shop')}</td><td>${pill(u)}</td>
                <td style="text-align:right;white-space:nowrap">${u.changeable && u.status !== 'disabled' ? `
                    <button class="sa-btn sm" data-resend="${u.id}">${u.status === 'invited' ? 'Resend invite' : 'Send password reset'}</button>
                    <button class="sa-btn sm dan" data-off="${u.id}" data-name="${esc(u.name)}">Has left</button>` : ''}</td>
            </tr>`).join('') || '<tr><td colspan="5" class="sa-muted">Nobody yet.</td></tr>'}
            </tbody></table></div>
            <p class="sa-muted">Owners and managers are set by CHC. Ask your CHC rep to change one.</p>`;
        document.getElementById('sa-add-person').onsubmit = async e => {
            e.preventDefault();
            const body = { name: document.getElementById('sa-p-name').value, email: document.getElementById('sa-p-email').value };
            const ls = document.getElementById('sa-p-loc'); if (ls) body.location_id = ls.value || null;
            const x = await m('/people', { method: 'POST', body });
            if (x.ok) { await drawPeople(); flash('ok', x.data.email_sent === false ? 'Added, but the invite email did not send. Use Resend invite.' : x.data.message); }
            else flash('err', x.data.error || 'Could not add that person.');
        };
        main().querySelectorAll('[data-resend]').forEach(b => b.onclick = async () => {
            const x = await m(`/people/${b.dataset.resend}/resend`, { method: 'POST' });
            flash(x.ok ? 'ok' : 'err', x.data.message || x.data.error);
        });
        main().querySelectorAll('[data-off]').forEach(b => b.onclick = async () => {
            if (!confirm(`Switch off ${b.dataset.name}? They will no longer be able to sign in. Their past orders keep their name.`)) return;
            const x = await m(`/people/${b.dataset.off}`, { method: 'DELETE' });
            if (x.ok) { await drawPeople(); flash('ok', x.data.message); } else flash('err', x.data.error);
        });
    }

    // ------------------------------------------------------------ Shops
    function drawShops(msg) {
        const locs = info.locations || [];
        main().innerHTML = `
            <h4>Shops & storage areas</h4>
            <p class="sa-lead">A storage area is an item’s home in the shop: the paint room, the cage, shelf A. Add them here, then pick one for each item on Stock & labels. It prints on the shelf label.</p>
            <div id="sa-flash">${msg ? note(msg[0], msg[1]) : ''}</div>
            ${locs.map(l => `<div class="sa-card" data-loc="${l.id}">
                <div class="sa-row" style="justify-content:space-between">
                    <div><b style="font-size:15px">${esc(l.name)}</b> <span class="sa-muted">${esc([l.address, l.city, l.province].filter(Boolean).join(', '))}</span>
                    ${l.branch_set ? '' : '<div class="sa-muted"><i class="fas fa-circle-info"></i> CHC sets which branch supplies this shop.</div>'}</div>
                    ${info.me.company_wide ? `<button class="sa-btn sm" data-rename="${l.id}" data-name="${esc(l.name)}">Rename</button>` : ''}
                </div>
                <div style="margin-top:10px">${(l.storage_areas || []).map((a, i) => `<span class="sa-chip">${esc(a)}<button aria-label="Remove ${esc(a)}" data-rm="${i}"><i class="fas fa-times"></i></button></span>`).join('') || '<span class="sa-muted">No storage areas yet.</span>'}</div>
                <form class="sa-row" data-addarea style="margin-top:6px"><input class="sa-in" maxlength="40" placeholder="Add a storage area, e.g. Paint room" style="flex:1 1 220px" aria-label="New storage area"><button class="sa-btn" type="submit">Add</button></form>
            </div>`).join('')}
            ${info.me.company_wide ? `<form class="sa-card" id="sa-add-loc"><b>Add a shop</b><div class="sa-row" style="margin-top:8px">
                <input class="sa-in" id="sa-l-name" placeholder="Shop name" required style="flex:1 1 180px" aria-label="Shop name">
                <input class="sa-in" id="sa-l-addr" placeholder="Street address" style="flex:2 1 220px" aria-label="Street address">
                <input class="sa-in" id="sa-l-city" placeholder="City" style="flex:1 1 120px" aria-label="City">
                <input class="sa-in" id="sa-l-prov" placeholder="Province" style="flex:1 1 110px" aria-label="Province">
                <button class="sa-btn pri" type="submit">Add shop</button></div></form>` : ''}`;
        const saveAreas = async (loc, list) => {
            const x = await m(`/locations/${loc.id}`, { method: 'PUT', body: { storage_areas: list } });
            if (x.ok) { loc.storage_areas = x.data.storage_areas; drawShops(['ok', x.data.message]); } else flash('err', x.data.error);
        };
        main().querySelectorAll('[data-loc]').forEach(card => {
            const loc = locs.find(l => l.id === card.dataset.loc);
            card.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => saveAreas(loc, loc.storage_areas.filter((_, i) => i !== Number(b.dataset.rm))));
            card.querySelector('[data-addarea]').onsubmit = e => {
                e.preventDefault();
                const v = e.target.querySelector('input').value.trim();
                if (v) saveAreas(loc, (loc.storage_areas || []).concat([v]));
            };
        });
        main().querySelectorAll('[data-rename]').forEach(b => b.onclick = async () => {
            const name = prompt('New name for this shop', b.dataset.name);
            if (!name || name === b.dataset.name) return;
            const x = await m(`/locations/${b.dataset.rename}`, { method: 'PUT', body: { name } });
            if (x.ok) { await reload(); tab = 'shops'; drawShops(['ok', x.data.message]); } else flash('err', x.data.error);
        });
        const add = document.getElementById('sa-add-loc');
        if (add) add.onsubmit = async e => {
            e.preventDefault();
            const x = await m('/locations', { method: 'POST', body: {
                name: document.getElementById('sa-l-name').value, address: document.getElementById('sa-l-addr').value,
                city: document.getElementById('sa-l-city').value, province: document.getElementById('sa-l-prov').value } });
            if (x.ok) { await reload(); tab = 'shops'; drawShops(['ok', x.data.message]); } else flash('err', x.data.error);
        };
    }

    // ------------------------------------------------------------ Items
    function drawItems() {
        main().innerHTML = `
            <h4>Items</h4>
            <p class="sa-lead">Find an item on CHC’s master list and add it to your list at CHC’s list price. Can’t find it, or it has no price yet? Send an item request with the details and a photo, and CHC adds it.</p>
            ${info.catalogue_closed ? note('warn', 'CHC keeps your item list, so new items go through an item request.') : ''}
            <div id="sa-flash"></div>
            <div class="sa-row" style="margin-bottom:12px">
                <input class="sa-in" id="sa-q" type="search" placeholder="Search the master list by name, part number or brand" style="flex:1 1 300px" aria-label="Search the master list">
                <button class="sa-btn" id="sa-req"><i class="fas fa-plus"></i> Request a new item</button>
            </div>
            <div id="sa-res" class="sa-scroll"><p class="sa-muted">Type at least two letters.</p></div>`;
        document.getElementById('sa-req').onclick = () => { close(); showTab('requests'); };
        let t = null;
        const run = async () => {
            const q = document.getElementById('sa-q').value.trim();
            const res = document.getElementById('sa-res');
            if (q.length < 2) { res.innerHTML = '<p class="sa-muted">Type at least two letters.</p>'; return; }
            const x = await m('/master?q=' + encodeURIComponent(q));
            if (!x.ok) { res.innerHTML = note('err', x.data.error); return; }
            const items = x.data.items || [];
            res.innerHTML = items.length ? `<table class="sa-t"><thead><tr><th>Item</th><th>Part #</th><th>Category</th><th class="n">List price</th><th></th></tr></thead><tbody>
                ${items.map(i => `<tr><td><b>${esc(i.name)}</b><div class="sa-muted">${esc(i.brand || '')}</div></td><td>${esc(i.sku)}</td><td>${esc(i.category || '')}</td>
                <td class="n">${i.list_price ? money(i.list_price) : '<span class="sa-muted">No price</span>'}</td>
                <td style="text-align:right">${i.on_list ? '<span class="sa-pill g">On your list</span>'
                    : info.catalogue_closed || !(i.list_price > 0) && !i.hidden_on_list ? '<button class="sa-btn sm" data-request>Request it</button>'
                    : `<button class="sa-btn sm pri" data-add="${i.id}">${i.hidden_on_list ? 'Put back' : 'Add'}</button>`}</td></tr>`).join('')}
                </tbody></table>` : '<p class="sa-muted">Nothing on the master list matches. Send an item request instead.</p>';
            res.querySelectorAll('[data-request]').forEach(b => b.onclick = () => { close(); showTab('requests'); });
            res.querySelectorAll('[data-add]').forEach(b => b.onclick = async () => {
                b.disabled = true;
                const y = await m('/products', { method: 'POST', body: { library_id: b.dataset.add } });
                flash(y.ok ? 'ok' : 'err', y.data.message || y.data.error);
                if (y.ok) run(); else b.disabled = false;
            });
        };
        document.getElementById('sa-q').oninput = () => { clearTimeout(t); t = setTimeout(run, 300); };
    }

    // ------------------------------------------------------------ Kiosks
    const toggle = (on, attrs, disabled, label) => `<button class="sa-tg ${on ? 'on' : 'off'}" ${attrs} ${disabled ? 'disabled' : ''} aria-pressed="${on}" aria-label="${esc(label)}" title="${on ? 'On, click to turn off' : 'Off, click to turn on'}"><i class="fas fa-toggle-${on ? 'on' : 'off'}"></i></button>`;

    async function drawKiosks(msg) {
        main().innerHTML = '<p class="sa-lead">Loading…</p>';
        const r = await m('/kiosks');
        if (!r.ok) { main().innerHTML = note('err', r.data.error || 'Could not load your kiosks.'); return; }
        const d = r.data;
        const orderReady = d.ordering && d.ordering.enabled && d.ordering.available;
        const devices = (d.devices || []).filter(x => x.is_active);
        const link = lastLink; lastLink = null;
        main().innerHTML = `
            <h4>Kiosks</h4>
            <p class="sa-lead">A kiosk is a tablet at the paint cage or stock room. People scan their ID badge, then what they take, and stock comes off. Switch scanning out, ordering or receiving on or off for each tablet. ${orderReady ? '' : 'Ordering from tablets is set up by CHC; ask your rep to switch it on.'}${d.ordering && d.ordering.needs_badge && orderReady ? ' The tablet asks for an ID badge before ordering, so every order names who placed it.' : ''}</p>
            <div id="sa-flash">${msg ? note(msg[0], msg[1]) : ''}</div>
            ${link ? `<div class="sa-note info"><b>Open this link on the tablet now.</b> For safety it is not shown again; if it is lost, make a new link.<div class="sa-link">${esc(link)}</div><button class="sa-btn sm" id="sa-copy">Copy link</button></div>` : ''}
            <div class="sa-scroll"><table class="sa-t"><thead><tr><th>Tablet</th><th>Shop</th><th>Last used</th><th>Scan out</th><th>Order</th><th>Receive</th><th></th></tr></thead><tbody>
            ${devices.map(x => `<tr>
                <td><b>${esc(x.name)}</b></td><td>${esc(x.location_name || '')}</td>
                <td class="sa-muted">${x.last_seen_at ? esc(new Date(x.last_seen_at).toLocaleString()) : 'Not yet'}</td>
                <td>${toggle(x.allow_scan, `data-dev="${x.id}" data-f="allow_scan"`, false, 'Scan out on ' + x.name)}</td>
                <td>${toggle(x.allow_order && orderReady, `data-dev="${x.id}" data-f="allow_order"`, !orderReady, 'Ordering on ' + x.name)}</td>
                <td>${toggle(!!x.allow_receive, `data-dev="${x.id}" data-f="allow_receive"`, false, 'Receiving on ' + x.name)}</td>
                <td style="text-align:right;white-space:nowrap"><button class="sa-btn sm" data-relink="${x.id}" data-name="${esc(x.name)}">New link</button>
                    <button class="sa-btn sm dan" data-revoke="${x.id}" data-name="${esc(x.name)}">Switch off</button></td>
            </tr>`).join('') || '<tr><td colspan="7" class="sa-muted">No tablets yet.</td></tr>'}
            </tbody></table></div>
            <form class="sa-card" id="sa-add-dev" style="margin-top:12px"><b>Add a tablet</b><div class="sa-row" style="margin-top:8px">
                <input class="sa-in" id="sa-d-name" placeholder='Tablet name, e.g. "Paint room tablet"' required maxlength="60" style="flex:1 1 220px" aria-label="Tablet name">
                ${(d.locations || []).length > 1 ? `<select class="sa-in" id="sa-d-loc" aria-label="Shop">${(d.locations || []).map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select>` : ''}
                <button class="sa-btn pri" type="submit">Make a link</button></div></form>
            ${orderReady ? `<form class="sa-card" id="sa-pass"><b>Order passcode</b> <span class="sa-muted">${d.ordering.passcode_set ? 'Set' + (d.ordering.passcode_changed_by ? ' by ' + esc(d.ordering.passcode_changed_by) : '') + '.' : 'Not set: tablets cannot order until it is.'}</span>
                <div class="sa-row" style="margin-top:8px"><input class="sa-in" id="sa-pc" inputmode="numeric" autocomplete="off" placeholder="New passcode (numbers)" aria-label="New order passcode"><button class="sa-btn" type="submit">Save passcode</button></div></form>` : ''}
            <div class="sa-card"><div class="sa-row" style="justify-content:space-between"><b>ID badges</b><button class="sa-btn sm" id="sa-print-badges"><i class="fas fa-print"></i> Print badges</button></div>
                <form class="sa-row" id="sa-add-badge" style="margin:8px 0"><input class="sa-in" id="sa-b-name" placeholder="Person’s name" required maxlength="80" style="flex:1 1 200px" aria-label="Person’s name">
                    <select class="sa-in" id="sa-b-trade" aria-label="Trade"><option value="">Trade</option>${(d.trades || []).map(t => `<option>${esc(t)}</option>`).join('')}</select>
                    <button class="sa-btn" type="submit">Add badge</button></form>
                <table class="sa-t"><tbody>${(d.badges || []).filter(b => b.is_active).map(b => `<tr><td>${esc(b.name)}</td><td class="sa-muted">${esc(b.trade || '')}</td><td class="sa-muted">${esc(b.badge_code)}</td>
                    <td style="text-align:right"><button class="sa-btn sm dan" data-badge-off="${b.id}" data-name="${esc(b.name)}">Remove</button></td></tr>`).join('') || '<tr><td class="sa-muted">No badges yet.</td></tr>'}</tbody></table></div>`;
        const cp = document.getElementById('sa-copy');
        if (cp) cp.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(link); cp.textContent = 'Copied'; };
        main().querySelectorAll('[data-dev]').forEach(b => b.onclick = async () => {
            const on = b.getAttribute('aria-pressed') === 'true';
            const x = await m(`/kiosks/devices/${b.dataset.dev}`, { method: 'PUT', body: { [b.dataset.f]: !on } });
            drawKiosks([x.ok ? 'ok' : 'err', x.data.message || x.data.error]);
        });
        main().querySelectorAll('[data-relink]').forEach(b => b.onclick = async () => {
            if (!confirm(`Make a new link for ${b.dataset.name}? The old link stops working at once.`)) return;
            const x = await m(`/kiosks/devices/${b.dataset.relink}/regenerate`, { method: 'POST' });
            if (x.ok) lastLink = x.data.link;
            drawKiosks([x.ok ? 'ok' : 'err', x.data.message || x.data.error]);
        });
        main().querySelectorAll('[data-revoke]').forEach(b => b.onclick = async () => {
            if (!confirm(`Switch off ${b.dataset.name}? Its link stops working at once. Its history is kept.`)) return;
            const x = await m(`/kiosks/devices/${b.dataset.revoke}`, { method: 'DELETE' });
            drawKiosks([x.ok ? 'ok' : 'err', x.data.message || x.data.error]);
        });
        document.getElementById('sa-add-dev').onsubmit = async e => {
            e.preventDefault();
            const ls = document.getElementById('sa-d-loc');
            const x = await m('/kiosks/devices', { method: 'POST', body: { name: document.getElementById('sa-d-name').value, location_id: ls ? ls.value : (d.locations[0] && d.locations[0].id) } });
            if (x.ok) lastLink = x.data.link;
            drawKiosks([x.ok ? 'ok' : 'err', x.data.message || x.data.error]);
        };
        const pf = document.getElementById('sa-pass');
        if (pf) pf.onsubmit = async e => {
            e.preventDefault();
            const x = await m('/kiosks/order-passcode', { method: 'PUT', body: { passcode: document.getElementById('sa-pc').value } });
            drawKiosks([x.ok ? 'ok' : 'err', x.data.message || x.data.error]);
        };
        document.getElementById('sa-add-badge').onsubmit = async e => {
            e.preventDefault();
            const x = await m('/kiosks/badges', { method: 'POST', body: { name: document.getElementById('sa-b-name').value, trade: document.getElementById('sa-b-trade').value || null } });
            drawKiosks([x.ok ? 'ok' : 'err', x.data.message || x.data.error]);
        };
        main().querySelectorAll('[data-badge-off]').forEach(b => b.onclick = async () => {
            if (!confirm(`Remove ${b.dataset.name}'s badge? It stops working at the kiosk.`)) return;
            const x = await m(`/kiosks/badges/${b.dataset.badgeOff}`, { method: 'DELETE' });
            drawKiosks([x.ok ? 'ok' : 'err', x.data.message || x.data.error]);
        });
        document.getElementById('sa-print-badges').onclick = () => openHtml('/manage/kiosks/badges/sheet');
    }

    /** Open an HTML sheet (labels, badges) the API returns, in a new tab, with the sign-in header. */
    async function openHtml(path) {
        const w = window.open('', '_blank');
        const x = await api(path);
        const html = await x.resp.text().catch(() => '');
        if (!x.ok) { if (w) w.close(); flash('err', (x.data && x.data.error) || 'Nothing to print for that.'); return; }
        const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
        if (w) w.location = url; else window.location.href = url;
    }

    // ------------------------------------------------------------ Stock
    async function drawStock(msg) {
        const locs = info.locations || [];
        if (!stockLoc || !locs.find(l => l.id === stockLoc)) stockLoc = (state.location && locs.find(l => l.id === state.location.id) ? state.location.id : (locs[0] && locs[0].id)) || null;
        const loc = locs.find(l => l.id === stockLoc);
        const prevQ = (document.getElementById('sa-sq') || {}).value || '';
        main().innerHTML = `
            <h4>Stock & labels</h4>
            <p class="sa-lead">Min is your reorder point: when on hand falls to it, a reorder is drafted back up to Max. Home is where the item lives, and prints on its label. Use Add stock when a delivery comes in, Count to set what is on the shelf, and Adjust to correct by a number.</p>
            <div id="sa-flash">${msg ? note(msg[0], msg[1]) : ''}</div>
            <div class="sa-row" style="margin-bottom:12px">
                ${locs.length > 1 ? `<select class="sa-in" id="sa-sl" aria-label="Shop">${locOptions(stockLoc)}</select>` : `<b>${esc(loc ? loc.name : '')}</b>`}
                <input class="sa-in" id="sa-sq" type="search" value="${esc(prevQ)}" placeholder="Find an item to set up, by name or part number" style="flex:1 1 280px" aria-label="Find an item">
            </div>
            <datalist id="sa-homes">${(loc && loc.storage_areas || []).map(a => `<option value="${esc(a)}">`).join('')}</datalist>
            <div id="sa-stock" class="sa-scroll"><p class="sa-muted">Loading…</p></div>`;
        const sl = document.getElementById('sa-sl');
        if (sl) sl.onchange = () => { stockLoc = sl.value; drawStock(); };
        let t = null;
        document.getElementById('sa-sq').oninput = () => { clearTimeout(t); t = setTimeout(loadStock, 300); };
        loadStock();
    }

    async function loadStock() {
        const host = document.getElementById('sa-stock');
        if (!host || !stockLoc) return;
        const q = document.getElementById('sa-sq').value.trim();
        const x = await m(`/stock?location_id=${encodeURIComponent(stockLoc)}${q ? '&q=' + encodeURIComponent(q) : ''}`);
        if (!x.ok) { host.innerHTML = note('err', x.data.error); return; }
        const rows = x.data.rows || [];
        host.innerHTML = rows.length ? `<table class="sa-t"><thead><tr><th>Item</th><th class="n">On hand</th><th>Min</th><th>Max</th><th>Home</th><th></th></tr></thead><tbody>
            ${rows.map(r => `<tr data-p="${r.product_id}">
                <td class="item"><b>${esc(r.name)}</b><div class="sa-muted">${esc(r.sku || '')}${r.tracked ? '' : ' · not set up here yet'}</div></td>
                <td class="n">${num(r.on_hand) || '0'}</td>
                <td><input class="sa-in" data-k="min" inputmode="decimal" value="${num(r.min_point)}" aria-label="Min for ${esc(r.name)}"></td>
                <td><input class="sa-in" data-k="max" inputmode="decimal" value="${num(r.max_point)}" aria-label="Max for ${esc(r.name)}"></td>
                <td><input data-k="home" list="sa-homes" maxlength="40" value="${esc(r.bin_location || '')}" class="sa-in home" aria-label="Home for ${esc(r.name)}"></td>
                <td class="acts">
                    <button class="sa-btn sm pri" data-save>Save</button>
                    <button class="sa-btn sm" data-mv="receive" title="A delivery came in">Add stock</button>
                    <button class="sa-btn sm" data-mv="count" title="Set on hand to what is on the shelf">Count</button>
                    <button class="sa-btn sm" data-mv="adjust" title="Correct on hand up or down">Adjust</button>
                    ${info.labels_on ? '<button class="sa-btn sm" data-label title="Print a shelf label"><i class="fas fa-print"></i> Label</button>' : ''}
                </td></tr>`).join('')}</tbody></table>`
            : `<p class="sa-muted">${q ? 'No items on your list match.' : 'Nothing is set up at this shop yet. Find an item above to set its min, max and home.'}</p>`;
        host.querySelectorAll('tr[data-p]').forEach(tr => {
            const pid = tr.dataset.p;
            const val = k => tr.querySelector(`[data-k="${k}"]`).value.trim();
            tr.querySelector('[data-save]').onclick = async () => {
                const x2 = await api(`/inventory/levels/${pid}`, { method: 'PUT', body: {
                    location_id: stockLoc, min_point: val('min') === '' ? null : Number(val('min')),
                    max_point: val('max') === '' ? null : Number(val('max')), bin_location: val('home') || null } });
                flash(x2.ok ? 'ok' : 'err', x2.ok ? 'Saved.' : x2.data.error);
                if (x2.ok) loadStock();
            };
            tr.querySelectorAll('[data-mv]').forEach(b => b.onclick = async () => {
                const type = b.dataset.mv;
                const ask = type === 'receive' ? 'How many came in?' : type === 'count' ? 'How many are on the shelf now?' : 'Correct by how many? Use a minus sign to take stock off, e.g. -2';
                const qty = prompt(ask);
                if (qty === null || qty.trim() === '') return;
                const reason = type === 'adjust' ? (prompt('Why? (damaged, found, wrong count…)') || '') : '';
                const x2 = await api('/inventory/movements', { method: 'POST', body: {
                    location_id: stockLoc, product_id: pid, movement_type: type, quantity: Number(qty),
                    reason: reason || undefined, actor_label: info.me.name || 'Manager' } });
                flash(x2.ok ? 'ok' : 'err', x2.ok ? 'Stock updated.' : x2.data.error);
                if (x2.ok) loadStock();
            });
            const lb = tr.querySelector('[data-label]');
            if (lb) lb.onclick = () => openHtml(`/inventory/labels/sheet?location_id=${encodeURIComponent(stockLoc)}&product_ids=${pid}`);
        });
    }

    // ------------------------------------------------------------ open / check
    async function reload() {
        const r = await m('');
        if (r.ok) info = r.data;
        return r;
    }

    async function open() {
        css();
        const el = modal(); el.hidden = false;
        main().innerHTML = '<p class="sa-lead">Loading…</p>';
        document.getElementById('sa-nav').innerHTML = '';
        const r = await reload();
        if (!r.ok) { main().innerHTML = note('err', r.data.error || 'Could not load the Manage screen.'); return; }
        document.getElementById('sa-title').innerHTML = `Manage <small>${esc(info.company.name)}${info.me.company_wide ? ' · every shop' : ' · ' + esc((info.locations[0] || {}).name || 'your shop')}</small>`;
        const order = ['people', 'shops', 'items', 'kiosks', 'stock'];
        const on = { people: info.people_on, shops: true, items: true, kiosks: info.kiosk_on, stock: info.inventory_on };
        if (!on[tab]) tab = order.find(k => on[k]);
        drawNav(); draw();
    }

    /** Show the header button only to people the server says may manage. */
    async function check() {
        const btn = document.getElementById('manage-btn');
        if (!btn) return;
        btn.classList.add('hidden');
        if (!state.companyUser) return;
        try {
            const r = await m('/access');
            if (r.ok && r.data.allowed) btn.classList.remove('hidden');
        } catch (_) { /* no button */ }
    }

    document.addEventListener('keydown', e => { if (e.key === 'Escape') { const el = document.getElementById('sa-modal'); if (el && !el.hidden) close(); } });
    window.ShopAdmin = { open, close, check };
})();
