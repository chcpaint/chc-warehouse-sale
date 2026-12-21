/**
 * public/kiosk-setup.js -- Kiosk setup: one screen for every tablet.
 *
 * Used in two places with the same layout and the same API
 * (routes/scan-out-admin.js):
 *   - CHC's console (admin/index.html, the Scan-out kiosk panel), scope 'chc'
 *   - a customer manager's Manage screen (public/shop-admin.js), scope 'store'
 *
 * Laid out the way the big point-of-sale and stock-room systems manage their
 * devices: settings that apply to every tablet at the top, then each location
 * with its tablets underneath, and on each tablet a plain On / Off switch per
 * job (Scan out, Place stock order, Receive stock), a one-tap "quick set" for
 * the usual combinations, and a preview of exactly what the tablet shows. A
 * switch that is on but cannot work yet says why, with the fix next to it.
 *
 *   const ks = KioskSetup.mount({ el, api, reload });
 *   ks.render(data);        // data = GET /scan-out (or /manage/kiosks)
 *
 *   api(path, method, body) -> Promise<{ ok, data }>   path is relative ('' , '/devices', ...)
 *   reload()                -> fetch again and call render(data)
 */
(function () {
    'use strict';

    var CSS = [
        '.ks{font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#0f172a;display:flex;flex-direction:column;gap:16px}',
        '.ks *{box-sizing:border-box}',
        '.ks h3{margin:0;font-size:1.05rem;font-weight:700;text-wrap:balance}',
        '.ks h4{margin:0;font-size:.95rem;font-weight:700}',
        '.ks p{margin:0}',
        '.ks .mut{color:#5b6576}',
        '.ks .sm{font-size:12.5px}',
        '.ks-card{background:#fff;border:1px solid #d8dee8;border-radius:12px;padding:16px}',
        '.ks-flash{border-radius:10px;padding:10px 14px;font-weight:600}',
        '.ks-flash.ok{background:#e7f6ec;color:#14532d;border:1px solid #9bd3ad}',
        '.ks-flash.err{background:#fdecec;color:#8a1c1c;border:1px solid #f1a9a9}',
        '.ks-summary{display:flex;flex-wrap:wrap;gap:8px}',
        '.ks-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:#eef2f7;color:#334155;font-size:12.5px;font-weight:600;white-space:nowrap}',
        '.ks-chip.on{background:#e7f6ec;color:#166534}',
        '.ks-chip.warn{background:#fff4e0;color:#92400e}',
        '.ks-row{display:flex;align-items:center;gap:14px;padding:12px 0;border-top:1px solid #edf0f5}',
        '.ks-row:first-of-type{border-top:0}',
        '.ks-row .txt{flex:1 1 auto;min-width:0}',
        '.ks-row .ctl{flex:0 0 auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}',
        '.ks-sw{display:inline-flex;align-items:center;gap:8px;border:0;background:none;padding:0;cursor:pointer;font:inherit;color:inherit}',
        '.ks-sw:disabled{cursor:not-allowed;opacity:.55}',
        '.ks-sw .trk{width:46px;height:26px;border-radius:999px;background:#c5cdd8;position:relative;transition:background .15s}',
        '.ks-sw .trk:after{content:"";position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:left .15s}',
        '.ks-sw[aria-checked="true"] .trk{background:#16a34a}',
        '.ks-sw[aria-checked="true"] .trk:after{left:23px}',
        '.ks-sw .lbl{min-width:26px;font-weight:700;font-size:13px;color:#5b6576}',
        '.ks-sw[aria-checked="true"] .lbl{color:#166534}',
        '.ks-sw:focus-visible{outline:2px solid #2563eb;outline-offset:3px;border-radius:999px}',
        '.ks-in{height:36px;padding:0 10px;border:1px solid #c5cdd8;border-radius:8px;font:inherit;background:#fff;color:inherit;min-width:0}',
        '.ks-in:focus{outline:2px solid #93c5fd;border-color:#2563eb}',
        '.ks-btn{height:36px;padding:0 14px;border-radius:8px;border:1px solid #c5cdd8;background:#fff;font:inherit;font-weight:600;cursor:pointer;color:#0f172a;white-space:nowrap}',
        '.ks-btn:hover{background:#f3f6fa}',
        '.ks-btn.pri{background:#1d4ed8;border-color:#1d4ed8;color:#fff}',
        '.ks-btn.pri:hover{background:#1e40af}',
        '.ks-btn.dan{color:#b91c1c}',
        '.ks-btn.sm{height:30px;padding:0 10px;font-size:12.5px}',
        '.ks-btn.link{border:0;background:none;color:#1d4ed8;padding:0;height:auto}',
        '.ks-lock{font-size:12px;color:#5b6576;font-weight:600;white-space:nowrap}',
        '.ks-loc{display:flex;flex-direction:column;gap:12px;border:1px solid #cfd8e6;border-radius:14px;background:#f1f5fb;padding:0 12px 12px;scroll-margin-top:12px}',
        '.ks-loc-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 -12px;padding:12px 16px;background:#0f2f6b;color:#fff;border-radius:13px 13px 0 0}',
        '.ks-loc-head h3{font-size:1.15rem;color:#fff}',
        '.ks-loc-head .cnt{color:#c7d4ee;font-size:12.5px;font-weight:600}',
        '.ks-loc-head .ks-chip{background:rgba(255,255,255,.14);color:#fff}',
        '.ks-jump{display:flex;flex-wrap:wrap;gap:6px;align-items:center}',
        '.ks-jump a{text-decoration:none}',
        '.ks-jump a.ks-chip:hover{background:#dde6f3}',
        '.ks-adddet{border:1px dashed #b8c2d1;border-radius:12px;background:#fff}',
        '.ks-adddet>summary{list-style:none;padding:10px 16px;color:#1d4ed8;font-weight:700;font-size:13px}',
        '.ks-adddet>summary::-webkit-details-marker{display:none}',
        '.ks-adddet .ks-add{border:0;border-top:1px dashed #d4dbe6;border-radius:0 0 12px 12px}',
        '.ks-tab{background:#fff;border:1px solid #d8dee8;border-radius:12px;overflow:hidden}',
        '.ks-tab.off{background:#f6f8fb}',
        '.ks-tab-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:14px 16px;border-bottom:1px solid #edf0f5}',
        '.ks-tab-head .nm{font-size:1.05rem;font-weight:700}',
        '.ks-dot{width:9px;height:9px;border-radius:50%;background:#94a3b8;display:inline-block}',
        '.ks-dot.live{background:#16a34a;box-shadow:0 0 0 3px #dcfce7}',
        '.ks-tab-body{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(220px,1fr);gap:0}',
        '.ks-fns{padding:4px 16px 8px}',
        '.ks-fn .why{margin-top:4px;font-size:12.5px;color:#92400e;font-weight:600}',
        '.ks-side{border-left:1px solid #edf0f5;padding:14px 16px;background:#fafbfd;display:flex;flex-direction:column;gap:12px}',
        '.ks-presets{display:flex;flex-wrap:wrap;gap:6px}',
        '.ks-pre{height:30px;padding:0 10px;border-radius:999px !important;border:1px solid #c5cdd8;background:#fff;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;color:#334155}',
        '.ks-pre[aria-pressed="true"]{background:#1d4ed8;border-color:#1d4ed8;color:#fff}',
        '.ks-prev{border:1px solid #d8dee8;border-radius:10px;background:#e8eef6;padding:8px;display:flex;flex-direction:column;gap:6px}',
        '.ks-prev .scr{background:#fff;border-radius:6px;padding:10px;text-align:center;font-weight:700;font-size:12.5px;color:#0f2f6b}',
        '.ks-prev .bars{display:flex;gap:6px}',
        '.ks-prev .bar{flex:1 1 0;border-radius:6px;padding:7px 4px;text-align:center;color:#fff;font-weight:700;font-size:11.5px}',
        '.ks-prev .bar.g{background:#15803d}.ks-prev .bar.b{background:#1d4ed8}',
        '.ks-prev .none{background:#fff;border-radius:6px;padding:10px;text-align:center;font-size:12.5px;color:#92400e;font-weight:600}',
        '.ks-acts{display:flex;flex-wrap:wrap;gap:6px;padding:10px 16px;border-top:1px solid #edf0f5;background:#fff}',
        '.ks-linkbox{margin:12px 16px 0;border:2px solid #16a34a;background:#f0fbf3;border-radius:10px;padding:12px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}',
        '.ks-linkbox .qr{width:132px;height:132px;background:#fff;border-radius:6px;padding:6px;flex:0 0 auto}',
        '.ks-linkbox .qr svg{width:100%;height:100%;display:block}',
        '.ks-linkbox .lk{flex:1 1 260px;min-width:0}',
        '.ks-linkbox input{width:100%;font-family:ui-monospace,Menlo,monospace;font-size:12px}',
        '.ks-add{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:12px 16px;border:1px dashed #b8c2d1;border-radius:12px;background:#fbfcfe}',
        '.ks-empty{padding:14px 16px;border:1px dashed #b8c2d1;border-radius:12px;color:#5b6576;background:#fbfcfe}',
        '.ks details summary{cursor:pointer;color:#5b6576;font-weight:600;font-size:13px}',
        '@media (max-width:760px){.ks-tab-body{grid-template-columns:1fr}.ks-side{border-left:0;border-top:1px solid #edf0f5}.ks-row{flex-wrap:wrap}.ks-row .ctl{justify-content:flex-start}.ks-row.ks-fn{flex-wrap:nowrap}.ks-row.ks-sw-row{flex-wrap:nowrap}}',
        '@media (prefers-reduced-motion:reduce){.ks-sw .trk,.ks-sw .trk:after{transition:none}}'
    ].join('\n');

    // The usual combinations, one tap each (the "modes" of the big POS systems).
    var PRESETS = [
        { key: 'scan', label: 'Scan out only', v: { allow_scan: true, allow_order: false, allow_receive: false } },
        { key: 'scan_order', label: 'Scan out + Order', v: { allow_scan: true, allow_order: true, allow_receive: false } },
        { key: 'scan_receive', label: 'Scan out + Receive', v: { allow_scan: true, allow_order: false, allow_receive: true } },
        { key: 'all', label: 'All three', v: { allow_scan: true, allow_order: true, allow_receive: true } },
        { key: 'office', label: 'Order + Receive', v: { allow_scan: false, allow_order: true, allow_receive: true } }
    ];

    var LIVE_MS = 10 * 60 * 1000;   // a tablet heard from in the last 10 minutes is "online"

    function esc(s) {
        return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function injectCss() {
        if (document.getElementById('ks-css')) return;
        var st = document.createElement('style');
        st.id = 'ks-css';
        st.textContent = CSS;
        document.head.appendChild(st);
    }

    function when(iso) {
        if (!iso) return '';
        var d = new Date(iso);
        if (isNaN(d)) return '';
        return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }

    function sw(on, attrs, label, disabled) {
        return '<button type="button" class="ks-sw" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="' + esc(label) + '" ' +
            (disabled ? 'disabled ' : '') + attrs + '><span class="trk"></span><span class="lbl">' + (on ? 'On' : 'Off') + '</span></button>';
    }

    /** What a tablet will really show, and why a switched-on job is not showing. */
    function effective(dev, data) {
        var o = data.ordering || {};
        var orderWhy = null;
        if (dev.allow_order) {
            if (!o.enabled) orderWhy = 'Stock ordering is off for the whole company (see the top of this screen).';
            else if (!o.passcode_set) orderWhy = 'No order passcode yet. Set one at the top of this screen.';
        }
        return {
            scan: !!dev.allow_scan,
            order: !!dev.allow_order && !!o.ready,
            receive: !!dev.allow_receive,
            orderWhy: orderWhy
        };
    }

    function presetOf(dev) {
        for (var i = 0; i < PRESETS.length; i++) {
            var v = PRESETS[i].v;
            if (!!dev.allow_scan === v.allow_scan && !!dev.allow_order === v.allow_order && !!dev.allow_receive === v.allow_receive) return PRESETS[i].key;
        }
        return null;
    }

    function mount(opts) {
        injectCss();
        var el = opts.el;
        var api = opts.api;
        var reload = opts.reload;
        var state = { data: null, flash: null, link: null, busy: false };

        function setFlash(kind, text) {
            state.flash = text ? { kind: kind, text: text, at: Date.now() } : null;
        }

        function call(path, method, body, after) {
            if (state.busy) return Promise.resolve(null);
            state.busy = true;
            return api(path, method, body).then(function (r) {
                state.busy = false;
                setFlash(r.ok ? 'ok' : 'err', (r.data && (r.data.message || r.data.error)) || (r.ok ? 'Saved.' : 'That did not save.'));
                if (r.ok && after) after(r.data);
                return Promise.resolve(reload()).then(function () { return r; });
            }, function () {
                state.busy = false;
                setFlash('err', 'Could not reach the server. Check the connection and try again.');
                render(state.data);
                return null;
            });
        }

        function companyCard(d) {
            var chc = d.scope !== 'store';
            var o = d.ordering || {};
            var opt = d.options || {};
            var lock = chc ? '' : '<span class="ks-lock">Set by CHC</span>';
            var rows = [];

            rows.push('<div class="ks-row ks-sw-row"><div class="txt"><h4>Ask for an ID badge first</h4><p class="mut sm">' +
                (opt.require_badge ? 'On: people scan their badge, and everything they scan out or receive is recorded against their name.'
                    : 'Off: items are scanned out without recording who took them. Only the tablet is recorded.') +
                '</p></div><div class="ctl">' + sw(!!opt.require_badge, 'data-set="require_badge"', 'Ask for an ID badge first', !chc) + lock + '</div></div>');

            rows.push('<div class="ks-row"><div class="txt"><h4>Clear an unfinished session after</h4><p class="mut sm">If nobody confirms, the basket is cleared so the next person never inherits it.</p></div>' +
                '<div class="ctl"><input class="ks-in" id="ks-idle" type="number" min="20" max="600" step="5" style="width:90px" value="' + esc(opt.idle_seconds) + '" ' + (chc ? '' : 'disabled') + ' aria-label="Seconds"> <span class="mut">seconds</span>' +
                (chc ? '<button type="button" class="ks-btn sm" data-act="idle">Save</button>' : lock) + '</div></div>');

            rows.push('<div class="ks-row ks-sw-row"><div class="txt"><h4>Stock ordering from tablets</h4><p class="mut sm">' +
                (o.enabled ? 'On: tablets with Place stock order switched on show the green button. A manager enters the order passcode to order.'
                    : 'Off: no tablet shows Place Stock Order, whatever its own switch says.') +
                (o.badge_note ? ' ' + esc(o.badge_note) : '') + '</p></div><div class="ctl">' +
                sw(!!o.enabled, 'data-set="order_enabled"', 'Stock ordering from tablets', !chc) + lock + '</div></div>');

            rows.push('<div class="ks-row" id="ks-pass-row"><div class="txt"><h4>Order passcode</h4><p class="mut sm">' +
                (o.passcode_set ? 'Set' + (o.passcode_changed_at ? ' ' + esc(when(o.passcode_changed_at)) : '') + (o.passcode_changed_by ? ' by ' + esc(o.passcode_changed_by) : '') +
                    '. It is never shown; type a new one to replace it.'
                    : '<b style="color:#92400e">Not set.</b> Tablets cannot order until one is set.') +
                ' 6 to 12 digits. Give it only to the people who place orders.</p></div><div class="ctl">' +
                '<input class="ks-in" id="ks-pass" type="password" inputmode="numeric" autocomplete="new-password" maxlength="12" placeholder="New passcode" style="width:150px" aria-label="New order passcode">' +
                '<button type="button" class="ks-btn sm pri" data-act="pass">' + (o.passcode_set ? 'Replace' : 'Set passcode') + '</button>' +
                (o.passcode_set && chc ? '<button type="button" class="ks-btn sm dan" data-act="pass-off">Remove</button>' : '') + '</div></div>');

            if (chc) {
                rows.push('<div class="ks-row"><div class="txt"><h4>Order confirmation goes to</h4><p class="mut sm">Filled in on the tablet\u2019s order screen; the person ordering can change the name.</p></div>' +
                    '<div class="ctl"><input class="ks-in" id="ks-oname" maxlength="80" placeholder="Stock room" style="width:150px" value="' + esc(o.contact_name) + '" aria-label="Order contact name">' +
                    '<input class="ks-in" id="ks-oemail" type="email" maxlength="120" placeholder="stock@shop.com" style="width:210px" value="' + esc(o.contact_email) + '" aria-label="Order contact email">' +
                    '<button type="button" class="ks-btn sm" data-act="contact">Save</button></div></div>');
            }

            rows.push('<div class="ks-row"><div class="txt"><h4>Receiving against CHC orders</h4><p class="mut sm">' +
                (d.receiving && d.receiving.against_orders
                    ? 'On: a tablet receiving a delivery picks the CHC order it came on, so the order shows what arrived.'
                    : 'Off for this account: tablets take plain receipts only. It follows the store\u2019s Receiving switch.') +
                '</p></div><div class="ctl"><span class="ks-chip ' + (d.receiving && d.receiving.against_orders ? 'on' : '') + '">' +
                (d.receiving && d.receiving.against_orders ? 'On' : 'Off') + '</span></div></div>');

            return '<section class="ks-card"><h3>Every tablet at ' + esc((d.company && d.company.name) || 'this company') + '</h3>' +
                '<p class="mut sm" style="margin:2px 0 4px">These apply to all tablets. Each tablet\u2019s own switches are below, by location.</p>' + rows.join('') + '</section>';
        }

        function preview(eff) {
            if (!eff.scan && !eff.order && !eff.receive) return '<div class="ks-prev"><div class="none">Paused: nothing is switched on. The tablet shows \u201cThis tablet is paused\u201d.</div></div>';
            var top = eff.scan ? 'Scan your ID badge \u2192 scan items out'
                : 'This tablet is for ' + (eff.order && eff.receive ? 'ordering and receiving' : eff.order ? 'ordering' : 'receiving');
            var bars = (eff.order ? '<div class="bar g">Place Stock Order</div>' : '') + (eff.receive ? '<div class="bar b">Receive Stock</div>' : '');
            return '<div class="ks-prev" aria-label="What the tablet shows"><div class="scr">' + esc(top) + '</div>' + (bars ? '<div class="bars">' + bars + '</div>' : '') + '</div>';
        }

        function linkBox(dev) {
            if (!state.link || state.link.deviceId !== dev.id) return '';
            return '<div class="ks-linkbox"><div class="qr" id="ks-qr" aria-label="QR code of the tablet link"></div><div class="lk">' +
                '<p style="font-weight:700;color:#166534">Open this link on the tablet now</p>' +
                '<p class="mut sm" style="margin:2px 0 8px">Point the tablet\u2019s camera at the code, or copy the link. For safety it is not shown again; if it is lost, make a new link.</p>' +
                '<input class="ks-in" readonly value="' + esc(state.link.url) + '" aria-label="Tablet link" id="ks-link-in">' +
                '<div style="display:flex;gap:6px;margin-top:8px"><button type="button" class="ks-btn sm pri" data-act="copy">Copy link</button><button type="button" class="ks-btn sm" data-act="link-done">Done</button></div></div></div>';
        }

        function tabletCard(dev, d, locs) {
            if (!dev.is_active) {
                return '<article class="ks-tab off"><div class="ks-tab-head"><span class="ks-dot"></span><span class="nm">' + esc(dev.name) + '</span>' +
                    '<span class="ks-chip">Switched off</span><span class="mut sm">Its old link no longer works.</span>' +
                    '<span style="margin-left:auto"><button type="button" class="ks-btn sm" data-act="relink" data-id="' + esc(dev.id) + '" data-name="' + esc(dev.name) + '">Switch back on with a new link</button></span></div>' + linkBox(dev) + '</article>';
            }
            var eff = effective(dev, d);
            var seen = dev.last_seen_at ? new Date(dev.last_seen_at).getTime() : 0;
            var live = seen && Date.now() - seen < LIVE_MS;
            var status = live ? 'Online now' : seen ? 'Last used ' + when(dev.last_seen_at) : 'Not opened yet';
            var pre = presetOf(dev);
            var fn = function (key, title, desc, why) {
                return '<div class="ks-row ks-fn"><div class="txt"><h4>' + title + '</h4><p class="mut sm">' + desc + '</p>' +
                    (why ? '<p class="why">On, but not showing yet: ' + esc(why) + '</p>' : '') + '</div><div class="ctl">' +
                    sw(!!dev[key], 'data-dev="' + esc(dev.id) + '" data-f="' + key + '"', title + ' on ' + dev.name) + '</div></div>';
            };
            var moveOpts = locs.filter(function (l) { return l.id !== dev.location_id; });
            return '<article class="ks-tab" id="ks-dev-' + esc(dev.id) + '">' +
                '<div class="ks-tab-head"><span class="ks-dot' + (live ? ' live' : '') + '" aria-hidden="true"></span><span class="nm">' + esc(dev.name) + '</span>' +
                '<span class="mut sm">' + esc(status) + ' \u00b7 link ends \u2026' + esc(dev.token_hint || '') + '</span>' +
                '<span style="margin-left:auto" class="ks-summary">' +
                (eff.scan ? '<span class="ks-chip on">Scan out</span>' : '') + (eff.order ? '<span class="ks-chip on">Order</span>' : '') + (eff.receive ? '<span class="ks-chip on">Receive</span>' : '') +
                (eff.orderWhy ? '<span class="ks-chip warn">Order needs setup</span>' : '') + '</span></div>' +
                linkBox(dev) +
                '<div class="ks-tab-body"><div class="ks-fns">' +
                fn('allow_scan', 'Scan out', 'People scan their badge, then each item they take; stock comes off this shop.') +
                fn('allow_order', 'Place stock order', 'Green button. A manager enters the order passcode, scans what to order and sends it to CHC.', eff.orderWhy) +
                fn('allow_receive', 'Receive stock', 'Blue button. Someone scans their badge, picks the CHC order that arrived (or none) and scans the delivery into stock.') +
                '</div><div class="ks-side"><div><p class="sm" style="font-weight:700;margin-bottom:6px">Quick set</p><div class="ks-presets">' +
                PRESETS.map(function (p) {
                    return '<button type="button" class="ks-pre" aria-pressed="' + (pre === p.key) + '" data-preset="' + p.key + '" data-dev="' + esc(dev.id) + '">' + esc(p.label) + '</button>';
                }).join('') + '</div></div><div><p class="sm" style="font-weight:700;margin-bottom:6px">What the tablet shows</p>' + preview(eff) +
                '<p class="mut sm" style="margin-top:6px">Changes reach the tablet within a minute.</p></div></div></div>' +
                '<div class="ks-acts"><button type="button" class="ks-btn sm" data-act="rename" data-id="' + esc(dev.id) + '" data-name="' + esc(dev.name) + '">Rename</button>' +
                (moveOpts.length && !d.locked_location ? '<select class="ks-in" style="height:30px;font-size:12.5px" data-act="move" data-id="' + esc(dev.id) + '" aria-label="Move ' + esc(dev.name) + ' to another location"><option value="">Move to\u2026</option>' +
                    moveOpts.map(function (l) { return '<option value="' + esc(l.id) + '">' + esc(l.name) + '</option>'; }).join('') + '</select>' : '') +
                '<button type="button" class="ks-btn sm" data-act="relink" data-id="' + esc(dev.id) + '" data-name="' + esc(dev.name) + '">New link</button>' +
                '<button type="button" class="ks-btn sm dan" data-act="revoke" data-id="' + esc(dev.id) + '" data-name="' + esc(dev.name) + '" style="margin-left:auto">Switch off this tablet</button></div>' +
                '</article>';
        }

        function render(d) {
            if (!d) return;
            state.data = d;
            var locs = (d.locations || []).slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
            var devs = d.devices || [];
            var active = devs.filter(function (x) { return x.is_active; });
            var live = active.filter(function (x) { return x.last_seen_at && Date.now() - new Date(x.last_seen_at).getTime() < LIVE_MS; });
            var needs = active.filter(function (x) { return effective(x, d).orderWhy; });

            var parts = [];
            if (state.flash && Date.now() - state.flash.at < 15000) parts.push('<div class="ks-flash ' + state.flash.kind + '" role="status">' + esc(state.flash.text) + '</div>');
            parts.push('<div class="ks-summary"><span class="ks-chip">' + active.length + ' tablet' + (active.length === 1 ? '' : 's') + '</span>' +
                '<span class="ks-chip' + (live.length ? ' on' : '') + '">' + live.length + ' online now</span>' +
                '<span class="ks-chip">' + locs.length + ' location' + (locs.length === 1 ? '' : 's') + '</span>' +
                (needs.length ? '<span class="ks-chip warn">' + needs.length + ' need ordering set up</span>' : '') + '</div>');
            if (locs.length > 1) {
                parts.push('<nav class="ks-jump" aria-label="Locations"><span class="sm mut" style="font-weight:600">Jump to</span>' + locs.map(function (l) {
                    var n = devs.filter(function (x) { return x.location_id === l.id && x.is_active; }).length;
                    return '<a class="ks-chip" href="#ks-loc-' + esc(l.id) + '" data-jump="' + esc(l.id) + '">' + esc(l.name) + ' \u00b7 ' + (n ? n + ' tablet' + (n === 1 ? '' : 's') : 'none') + '</a>';
                }).join('') + '</nav>');
            }
            parts.push(companyCard(d));

            locs.forEach(function (l) {
                var here = devs.filter(function (x) { return x.location_id === l.id; });
                var on = here.filter(function (x) { return x.is_active; });
                var off = here.filter(function (x) { return !x.is_active; });
                var shows = { scan: 0, order: 0, receive: 0 };
                on.forEach(function (x) { var e = effective(x, d); if (e.scan) shows.scan++; if (e.order) shows.order++; if (e.receive) shows.receive++; });
                parts.push('<section class="ks-loc" id="ks-loc-' + esc(l.id) + '" aria-label="' + esc(l.name) + '"><div class="ks-loc-head"><h3>' + esc(l.name) + '</h3><span class="cnt">' +
                    (on.length ? on.length + ' tablet' + (on.length === 1 ? '' : 's') : 'No tablet yet') + '</span>' +
                    (on.length ? '<span style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap">' +
                        '<span class="ks-chip">Scan out ' + shows.scan + '/' + on.length + '</span><span class="ks-chip">Order ' + shows.order + '/' + on.length + '</span><span class="ks-chip">Receive ' + shows.receive + '/' + on.length + '</span></span>' : '') +
                    '</div>' +
                    on.map(function (x) { return tabletCard(x, d, locs); }).join('') +
                    (off.length ? '<details><summary>' + off.length + ' switched-off tablet' + (off.length === 1 ? '' : 's') + '</summary><div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">' +
                        off.map(function (x) { return tabletCard(x, d, locs); }).join('') + '</div></details>' : '') +
                    '<details class="ks-adddet"' + (on.length ? '' : ' open') + '><summary>+ Add a tablet at ' + esc(l.name) + '</summary>' +
                    '<form class="ks-add" data-loc="' + esc(l.id) + '">' +
                    '<input class="ks-in" name="name" maxlength="60" required placeholder="Tablet name, e.g. Paint room tablet" style="flex:1 1 200px" aria-label="New tablet name for ' + esc(l.name) + '">' +
                    '<button class="ks-btn sm pri" type="submit">Add tablet and make its link</button></form></details></section>');
            });
            if (!locs.length) parts.push('<div class="ks-empty">This company has no active locations yet. Add a location first, then its tablets.</div>');

            el.innerHTML = '<div class="ks">' + parts.join('') + '</div>';
            drawQr();
        }

        function drawQr() {
            var host = el.querySelector('#ks-qr');
            if (!host || !state.link) return;
            var paint = function () {
                try {
                    var W = window.ZXing && window.ZXing.BrowserQRCodeSvgWriter;
                    if (!W) return;
                    var svg = new W().write(state.link.url, 240, 240);
                    host.innerHTML = '';
                    host.appendChild(svg);
                } catch (e) { /* the link is still there to copy */ }
            };
            if (window.ZXing) return paint();
            var s = document.createElement('script');
            s.src = '/vendor/zxing-library.min.js';
            s.onload = paint;
            document.head.appendChild(s);
        }

        function devById(id) {
            return ((state.data && state.data.devices) || []).filter(function (x) { return x.id === id; })[0] || null;
        }

        // ---- events (delegated, so a re-render keeps working) ----
        el.addEventListener('click', function (e) {
            var t = e.target.closest('button');
            if (!t || !el.contains(t)) return;
            var d = state.data || {};

            if (t.classList.contains('ks-sw') && t.dataset.dev) {
                var body = {}; body[t.dataset.f] = t.getAttribute('aria-checked') !== 'true';
                return call('/devices/' + encodeURIComponent(t.dataset.dev), 'PUT', body);
            }
            if (t.dataset.preset) {
                var p = PRESETS.filter(function (x) { return x.key === t.dataset.preset; })[0];
                if (p) return call('/devices/' + encodeURIComponent(t.dataset.dev), 'PUT', p.v);
            }
            if (t.dataset.set === 'require_badge') {
                var nextOn = t.getAttribute('aria-checked') !== 'true';
                if (!nextOn && !confirm('Turn the ID badge scan OFF?\n\nItems will be scanned out without recording who took them.')) return;
                return call('/settings', 'PUT', { require_badge: nextOn });
            }
            if (t.dataset.set === 'order_enabled') {
                var on = t.getAttribute('aria-checked') !== 'true';
                if (!on && !confirm('Turn stock ordering OFF for every tablet at this company?')) return;
                return call('/ordering', 'PUT', { enabled: on });
            }
            var act = t.dataset.act;
            if (act === 'idle') return call('/settings', 'PUT', { idle_seconds: Number(el.querySelector('#ks-idle').value) });
            if (act === 'contact') return call('/ordering', 'PUT', { contact_name: el.querySelector('#ks-oname').value.trim(), contact_email: el.querySelector('#ks-oemail').value.trim() });
            if (act === 'pass') {
                var pc = el.querySelector('#ks-pass').value.trim();
                if (!pc) { setFlash('err', 'Type the new passcode first (6 to 12 digits).'); return render(d); }
                return call('/order-passcode', 'PUT', { passcode: pc });
            }
            if (act === 'pass-off') {
                if (!confirm('Remove the order passcode? No tablet can order until a new one is set.')) return;
                return call('/order-passcode', 'DELETE');
            }
            if (act === 'rename') {
                var nm = prompt('New name for this tablet', t.dataset.name || '');
                if (nm === null || !nm.trim() || nm.trim() === t.dataset.name) return;
                return call('/devices/' + encodeURIComponent(t.dataset.id), 'PUT', { name: nm.trim() });
            }
            if (act === 'relink') {
                var dv = devById(t.dataset.id);
                var msg = dv && dv.is_active ? 'Make a new link for ' + t.dataset.name + '? The old link stops working at once.' : 'Switch ' + t.dataset.name + ' back on with a new link?';
                if (!confirm(msg)) return;
                var id = t.dataset.id;
                return call('/devices/' + encodeURIComponent(id) + '/regenerate', 'POST', {}, function (r) { if (r.link) state.link = { deviceId: id, url: r.link }; });
            }
            if (act === 'revoke') {
                if (!confirm('Switch off ' + t.dataset.name + '? Its link stops working at once. Its history is kept.')) return;
                return call('/devices/' + encodeURIComponent(t.dataset.id), 'DELETE');
            }
            if (act === 'copy') {
                var inp = el.querySelector('#ks-link-in');
                if (inp) { inp.select(); if (navigator.clipboard) navigator.clipboard.writeText(inp.value); t.textContent = 'Copied'; }
                return;
            }
            if (act === 'link-done') { state.link = null; return render(d); }
        });

        el.addEventListener('click', function (e) {
            var a = e.target.closest('a[data-jump]');
            if (!a) return;
            e.preventDefault();
            var sec = el.querySelector('#ks-loc-' + CSS_ESCAPE(a.dataset.jump));
            if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
        });

        el.addEventListener('change', function (e) {
            var s = e.target;
            if (s.dataset && s.dataset.act === 'move' && s.value) {
                var loc = (state.data.locations || []).filter(function (l) { return l.id === s.value; })[0];
                if (!confirm('Move this tablet to ' + (loc ? loc.name : 'that location') + '? Its link keeps working; it will scan out, order and receive for that location.')) { s.value = ''; return; }
                call('/devices/' + encodeURIComponent(s.dataset.id), 'PUT', { location_id: s.value });
            }
        });

        el.addEventListener('submit', function (e) {
            var f = e.target.closest('form.ks-add');
            if (!f) return;
            e.preventDefault();
            var name = f.querySelector('input[name=name]').value.trim();
            if (!name) return;
            call('/devices', 'POST', { name: name, location_id: f.dataset.loc }, function (r) {
                if (r.link && r.device) state.link = { deviceId: r.device.id, url: r.link };
            }).then(function () {
                if (state.link) {
                    var card = el.querySelector('#ks-dev-' + CSS_ESCAPE(state.link.deviceId));
                    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
                }
            });
        });

        function CSS_ESCAPE(s) { return window.CSS && window.CSS.escape ? window.CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&'); }

        return { render: render, state: state };
    }

    window.KioskSetup = { mount: mount, PRESETS: PRESETS, effective: effective };
})();
