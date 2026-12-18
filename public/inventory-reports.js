/**
 * public/inventory-reports.js -- "Inventory reports" on the shop's Reports screen.
 *
 * A library of prebuilt reports (valuation, reorder status, dead stock, value
 * over time, usage, purchases vs usage, turnover, ABC, suggested min/max, count
 * accuracy, purchases not received, movement history). Uses the Reports
 * screen's own Shop and Period filters; each report adds its own options.
 * Every report downloads as CSV and prints.
 *
 *   INVR.loadStore({ el, slug, apiFetch, shop, from, to, label })
 *
 * Server: routes/inventory-reports.js. Shown only where Inventory is on.
 */
(function () {
    'use strict';
    const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const money = n => (Number(n) < 0 ? '−$' : '$') + Math.abs(Number(n) || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const numf = n => (n == null || n === '' ? '' : (Number(n) || 0).toLocaleString('en-CA', { maximumFractionDigits: 1 }));
    const store = {
        get(k) { try { return window.localStorage.getItem('invr.' + k); } catch (e) { return null; } },
        set(k, v) { try { window.localStorage.setItem('invr.' + k, v); } catch (e) { /* private window */ } }
    };

    const S = { opts: null, catalog: null, key: store.get('report') || 'valuation', group: 'item', days: '90', type: '', lead: '3', safety: '3', review: '7', report: null, sort: null, seq: 0 };

    function css() {
        if (document.getElementById('invr-css')) return;
        const s = document.createElement('style');
        s.id = 'invr-css';
        s.textContent = `
        .invr{background:#fff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden}
        .invr-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #e5e7eb;background:#f9fafb}
        .invr-head h3{margin:0;font-size:15px;font-weight:700;color:#1f2937}
        .invr-head small{color:#6b7280;font-size:12px}
        .invr-pick{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;padding:12px 16px 4px}
        .invr-pick h4{margin:0 0 6px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#6b7280;font-weight:700}
        .invr-pick .chips{display:flex;flex-wrap:wrap;gap:6px}
        .invr-pick button{border:1px solid #d1d5db;background:#fff;border-radius:999px;padding:5px 11px;font-size:13px;cursor:pointer;color:#374151;text-align:left}
        .invr-pick button:hover{border-color:#1747D6;color:#1747D6}
        .invr-pick button[aria-pressed="true"]{background:#1747D6;border-color:#1747D6;color:#fff}
        .invr-pick button:focus-visible,.invr-bar button:focus-visible,.invr th button:focus-visible{outline:2px solid #1747D6;outline-offset:2px}
        .invr-title{padding:14px 16px 0}.invr-title h4{margin:0;font-size:17px;font-weight:800;color:#111827}
        .invr-title p{margin:3px 0 0;font-size:13px;color:#4b5563;max-width:75ch}
        .invr-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;padding:10px 16px}
        .invr-bar label{display:flex;flex-direction:column;font-size:11px;font-weight:600;color:#6b7280;gap:3px}
        .invr-bar select,.invr-bar input{border:1px solid #d1d5db;border-radius:8px;padding:6px 8px;font-size:13px;background:#fff;min-width:90px}
        .invr-bar input{width:80px;min-width:0}
        .invr-bar .sp{flex:1}
        .invr-btn{border:1px solid #d1d5db;background:#fff;border-radius:8px;padding:7px 12px;font-size:13px;cursor:pointer;color:#374151;white-space:nowrap}
        .invr-btn.pri{background:#16a34a;border-color:#16a34a;color:#fff}
        .invr-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;padding:4px 16px 8px}
        .invr-tile{border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px}
        .invr-tile p{margin:0}.invr-tile .k{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;font-weight:600}
        .invr-tile .v{font-size:20px;font-weight:800;color:#111827;margin-top:2px;font-variant-numeric:tabular-nums}
        .invr-tile .s{font-size:12px;color:#6b7280}
        .invr-tile.bad{border-left:4px solid #dc2626}.invr-tile.warn{border-left:4px solid #d97706}
        .invr-notes{margin:0;padding:2px 16px 8px 32px;font-size:12.5px;color:#4b5563}
        .invr-notes li{margin:2px 0;max-width:110ch}
        .invr-table{overflow-x:auto;border-top:1px solid #e5e7eb}
        .invr-table table{width:100%;border-collapse:collapse;font-size:13px;min-width:640px}
        .invr-table th{font-size:11px;text-transform:uppercase;color:#6b7280;text-align:left;padding:0;background:#f9fafb;white-space:nowrap;position:sticky;top:0}
        .invr-table th button{all:unset;cursor:pointer;display:block;padding:8px 12px;width:100%;box-sizing:border-box}
        .invr-table th.r button{text-align:right}
        .invr-table td{padding:7px 12px;border-top:1px solid #f1f5f9;font-variant-numeric:tabular-nums;vertical-align:top}
        .invr-table .r{text-align:right}.invr-table tr.tot td{font-weight:700;background:#f9fafb}
        .invr-table td.neg{color:#b91c1c}
        .invr-pill{display:inline-block;border-radius:999px;padding:1px 8px;font-size:11.5px;font-weight:600;white-space:nowrap;background:#f3f4f6;color:#374151}
        .invr-pill.bad{background:#fee2e2;color:#991b1b}.invr-pill.warn{background:#fef3c7;color:#92400e}.invr-pill.good{background:#dcfce7;color:#166534}.invr-pill.info{background:#e8eefd;color:#0f35a8}
        .invr-sub{padding:12px 16px 4px;font-weight:700;font-size:14px;color:#1f2937;border-top:1px solid #e5e7eb}
        .invr-empty,.invr-load{padding:22px 16px;color:#6b7280;text-align:center;font-size:13.5px}
        .invr-chart{padding:4px 16px 10px}.invr-chart svg{width:100%;height:auto;display:block}
        .invr-foot{font-size:12px;color:#9ca3af;padding:8px 16px 12px;margin:0}`;
        document.head.appendChild(s);
    }

    const PILL = {
        'Out of stock': 'bad', 'Below minimum': 'warn', 'Over maximum': 'warn', 'No min/max set': '', OK: 'good',
        'Stock building up': 'warn', 'Drawing down stock': 'info', Balanced: 'good', 'Used from stock': 'info',
        A: 'bad', B: 'warn', C: '', Update: 'info', Same: 'good', Committed: 'good', 'Not finished': 'warn',
        Received: 'good', Used: 'info', Count: '', Adjustment: 'warn', 'Transfer in': 'info', 'Transfer out': 'info', 'Opening balance': ''
    };

    function cellHtml(c, v) {
        if (v == null || v === '') return '';
        if (c.pill) return `<span class="invr-pill ${PILL[v] || ''}">${esc(v)}</span>`;
        if (c.money) return money(v);
        if (c.pct) return numf(v) + '%';
        if (c.num) return (c.signed && Number(v) > 0 ? '+' : '') + numf(v);
        return esc(v);
    }

    function query(extra) {
        const o = S.opts; const p = new URLSearchParams();
        if (o.shop) p.set('location_id', o.shop);
        if (o.from) p.set('from', o.from);
        if (o.to) p.set('to', o.to);
        const meta = (S.catalog || []).find(r => r.key === S.key) || {};
        if (meta.groupable) p.set('group', S.group);
        if (meta.days) p.set('days', S.days);
        if (meta.leadtime) { p.set('lead_days', S.lead); p.set('safety_days', S.safety); p.set('review_days', S.review); }
        if (S.key === 'movements' && S.type) p.set('type', S.type);
        for (const k in extra || {}) p.set(k, extra[k]);
        return p.toString();
    }

    function picker() {
        const groups = [];
        for (const r of S.catalog) { let g = groups.find(x => x.name === r.group); if (!g) { g = { name: r.group, items: [] }; groups.push(g); } g.items.push(r); }
        return `<div class="invr-pick" role="group" aria-label="Choose a report">${groups.map(g => `<div><h4>${esc(g.name)}</h4><div class="chips">${
            g.items.map(r => `<button type="button" data-key="${esc(r.key)}" aria-pressed="${r.key === S.key}" title="${esc(r.blurb)}">${esc(r.title)}</button>`).join('')}</div></div>`).join('')}</div>`;
    }

    function optionsBar(meta) {
        const parts = [];
        if (meta.groupable) parts.push(`<label for="invr-group">Group by<select id="invr-group">${[['item', 'Item'], ['category', 'Category'], ['brand', 'Brand'], ['location', 'Shop']]
            .map(([v, l]) => `<option value="${v}" ${S.group === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`);
        if (meta.days) parts.push(`<label for="invr-days">Idle for at least<select id="invr-days">${['14', '30', '60', '90', '180', '365']
            .map(v => `<option value="${v}" ${S.days === v ? 'selected' : ''}>${v} days</option>`).join('')}</select></label>`);
        if (meta.leadtime) parts.push(
            `<label for="invr-lead">Days to get stock<input id="invr-lead" type="number" min="0" max="90" value="${esc(S.lead)}"></label>`,
            `<label for="invr-safety">Safety days<input id="invr-safety" type="number" min="0" max="90" value="${esc(S.safety)}"></label>`,
            `<label for="invr-review">Order every (days)<input id="invr-review" type="number" min="1" max="90" value="${esc(S.review)}"></label>`);
        if (S.key === 'movements') parts.push(`<label for="invr-type">Type<select id="invr-type">${[['', 'All'], ['receive', 'Received'], ['consume', 'Used'], ['count', 'Count'], ['adjust', 'Adjustment'], ['transfer_in', 'Transfer in'], ['transfer_out', 'Transfer out']]
            .map(([v, l]) => `<option value="${v}" ${S.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`);
        return `<div class="invr-bar">${parts.join('')}<span class="sp"></span>
            <button type="button" class="invr-btn pri" data-act="csv"><i class="fas fa-file-csv" aria-hidden="true"></i> CSV</button>
            <button type="button" class="invr-btn" data-act="print"><i class="fas fa-print" aria-hidden="true"></i> Print</button></div>`;
    }

    function tilesHtml(tiles) {
        if (!tiles || !tiles.length) return '';
        return `<div class="invr-tiles">${tiles.map(x => `<div class="invr-tile ${esc(x.tone || '')}"><p class="k">${esc(x.label)}</p><p class="v">${
            x.money ? money(x.value) : (typeof x.value === 'number' ? numf(x.value) + (x.pct ? '%' : '') : esc(x.value))}</p>${x.hint ? `<p class="s">${esc(x.hint)}</p>` : ''}</div>`).join('')}</div>`;
    }

    function sorted(cols, rows) {
        if (!S.sort) return rows;
        const { key, dir } = S.sort; const c = cols.find(x => x.key === key) || {};
        const numeric = c.num || c.money || c.pct;
        return rows.slice().sort((a, b) => {
            const x = a[key]; const y = b[key];
            if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
            return (numeric ? Number(x) - Number(y) : String(x).localeCompare(String(y))) * dir;
        });
    }

    function tableHtml(cols, rows, totals, sortable) {
        if (!rows || !rows.length) return '<div class="invr-empty">Nothing to show for this shop and period.</div>';
        const head = cols.map(c => {
            const right = c.num || c.money || c.pct;
            const on = S.sort && S.sort.key === c.key;
            const aria = on ? (S.sort.dir > 0 ? 'ascending' : 'descending') : 'none';
            return `<th class="${right ? 'r' : ''}" aria-sort="${aria}">${sortable ? `<button type="button" data-sort="${esc(c.key)}">${esc(c.label)}${on ? (S.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</button>` : `<span style="display:block;padding:8px 12px">${esc(c.label)}</span>`}</th>`;
        }).join('');
        const list = sortable ? sorted(cols, rows) : rows;
        const shown = list.slice(0, 1000);
        const body = shown.map(r => `<tr>${cols.map(c => {
            const v = r[c.key]; const right = c.num || c.money || c.pct;
            return `<td class="${right ? 'r' : ''}${(c.money || c.signed) && Number(v) < 0 ? ' neg' : ''}">${cellHtml(c, v)}</td>`;
        }).join('')}</tr>`).join('');
        const tot = totals ? `<tr class="tot">${cols.map(c => `<td class="${c.num || c.money || c.pct ? 'r' : ''}">${totals[c.key] != null ? cellHtml(c, totals[c.key]) : ''}</td>`).join('')}</tr>` : '';
        const more = list.length > shown.length ? `<p class="invr-foot">Showing ${shown.length} of ${list.length} rows on screen. The CSV has them all.</p>` : '';
        return `<div class="invr-table"><table><thead><tr>${head}</tr></thead><tbody>${body}${tot}</tbody></table></div>${more}`;
    }

    function chartHtml(rep) {
        if (!rep.chart || !rep.rows || rep.rows.length < 2) return '';
        const ys = rep.rows.map(r => Number(r[rep.chart.y]) || 0);
        const max = Math.max(...ys) || 1;
        const W = 720, H = 160, L = 64, B = 22, T = 10, R = 10;
        const bw = (W - L - R) / ys.length;
        const bars = ys.map((y, i) => {
            const h = (H - T - B) * y / max; const x = L + i * bw + bw * 0.15;
            return `<rect x="${x.toFixed(1)}" y="${(H - B - h).toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${rep.rows[i].point === 'Count' ? '#1747D6' : '#93a8e8'}"><title>${esc(rep.rows[i][rep.chart.x])}: ${money(y)}</title></rect>`;
        }).join('');
        const ticks = [0, 0.5, 1].map(f => { const y = H - B - (H - T - B) * f; return `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="#e5e7eb"/><text x="${L - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#6b7280">${money(max * f).replace(/\.\d\d$/, '')}</text>`; }).join('');
        const labels = rep.rows.map((r, i) => (ys.length <= 12 || i % Math.ceil(ys.length / 12) === 0) ? `<text x="${(L + i * bw + bw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#6b7280">${esc(String(r[rep.chart.x]).slice(5))}</text>` : '').join('');
        return `<div class="invr-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Inventory value over time">${ticks}${bars}${labels}</svg>
            <p class="invr-foot" style="padding:2px 0 0">Dark bars are count dates; light bars are week ends.</p></div>`;
    }

    function render() {
        const el = S.opts.el;
        const meta = S.catalog.find(r => r.key === S.key) || S.catalog[0];
        const rep = S.report;
        const periodNote = meta.period === false ? 'As of today' : (S.opts.label || 'All time');
        let main = '<div class="invr-load"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Building the report…</div>';
        if (rep && rep.error) main = `<div class="invr-empty" role="alert">${esc(rep.error)}</div>`;
        else if (rep) {
            main = tilesHtml(rep.tiles) +
                (rep.notes && rep.notes.length ? `<ul class="invr-notes">${rep.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '') +
                (rep.prices_hidden ? '<p class="invr-foot">Dollar amounts are hidden for this account.</p>' : '') +
                chartHtml(rep) +
                tableHtml(rep.columns || [], rep.rows || [], rep.totals, true) +
                (rep.detail && rep.detail.rows && rep.detail.rows.length ? `<div class="invr-sub">${esc(rep.detail.title)}</div>` + tableHtml(rep.detail.columns, rep.detail.rows, null, false) : '');
        }
        el.innerHTML = `<div class="invr">
            <div class="invr-head"><h3><i class="fas fa-boxes-stacked" aria-hidden="true"></i> Inventory reports</h3><small>${esc(S.opts.shopName || 'All shops')} · ${esc(periodNote)}</small></div>
            ${picker()}
            <div class="invr-title"><h4>${esc(meta.title)}</h4><p>${esc(meta.blurb)}</p></div>
            ${optionsBar(meta)}
            <div aria-live="polite">${main}</div></div>`;
        wire();
    }

    function wire() {
        const el = S.opts.el;
        el.querySelectorAll('[data-key]').forEach(b => b.addEventListener('click', () => { S.key = b.dataset.key; store.set('report', S.key); S.sort = null; load(); }));
        el.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => {
            const k = b.dataset.sort; S.sort = S.sort && S.sort.key === k ? { key: k, dir: -S.sort.dir } : { key: k, dir: -1 }; render();
        }));
        const on = (id, fn) => { const x = el.querySelector('#' + id); if (x) x.addEventListener('change', () => { fn(x.value); load(); }); };
        on('invr-group', v => { S.group = v; S.sort = null; });
        on('invr-days', v => { S.days = v; });
        on('invr-type', v => { S.type = v; });
        on('invr-lead', v => { S.lead = v; });
        on('invr-safety', v => { S.safety = v; });
        on('invr-review', v => { S.review = v; });
        const csv = el.querySelector('[data-act="csv"]'); if (csv) csv.addEventListener('click', downloadCsv);
        const pr = el.querySelector('[data-act="print"]'); if (pr) pr.addEventListener('click', printReport);
    }

    async function load() {
        const mySeq = ++S.seq;
        S.report = null; render();
        try {
            const r = await S.opts.apiFetch(`/store/${S.opts.slug}/inventory/reports/${encodeURIComponent(S.key)}?${query()}`);
            const d = await r.json().catch(() => ({}));
            if (mySeq !== S.seq) return;   // a newer request won
            S.report = r.ok ? d.report : { error: d.error || 'Could not build that report.' };
        } catch (e) {
            if (mySeq !== S.seq) return;
            S.report = { error: 'Could not reach the server. Check the connection and try again.' };
        }
        render();
    }

    async function downloadCsv() {
        try {
            const r = await S.opts.apiFetch(`/store/${S.opts.slug}/inventory/reports/${encodeURIComponent(S.key)}?${query({ format: 'csv' })}`);
            if (!r.ok) throw new Error('csv');
            const blob = await r.blob();
            const cd = r.headers.get('Content-Disposition') || '';
            const m = cd.match(/filename="([^"]+)"/);
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob); a.download = m ? m[1] : `${S.key}.csv`;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        } catch (e) { alert('The CSV could not be downloaded. Please try again.'); }
    }

    function printReport() {
        const rep = S.report; if (!rep || rep.error) return;
        const meta = S.catalog.find(r => r.key === S.key) || {};
        const w = window.open('', '_blank');
        if (!w) { alert('Allow pop-ups for this site to print.'); return; }
        const tbl = (cols, rows, totals) => `<table><thead><tr>${cols.map(c => `<th class="${c.num || c.money || c.pct ? 'r' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${
            sorted(cols, rows).map(r => `<tr>${cols.map(c => `<td class="${c.num || c.money || c.pct ? 'r' : ''}">${cellHtml({ ...c, pill: false }, r[c.key])}</td>`).join('')}</tr>`).join('')}${
            totals ? `<tr class="tot">${cols.map(c => `<td class="${c.num || c.money || c.pct ? 'r' : ''}">${totals[c.key] != null ? cellHtml({ ...c, pill: false }, totals[c.key]) : ''}</td>`).join('')}</tr>` : ''}</tbody></table>`;
        w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(meta.title)}</title><style>
            body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:24px;font-size:12px}
            h1{font-size:18px;margin:0}.m{color:#555;margin:4px 0 12px}ul{margin:0 0 12px 18px;color:#333}
            .t{display:flex;flex-wrap:wrap;gap:16px;margin:8px 0 12px}.t div{border:1px solid #ddd;border-radius:6px;padding:6px 10px}
            .t b{display:block;font-size:15px}table{width:100%;border-collapse:collapse;margin-bottom:16px}
            th,td{border-bottom:1px solid #e5e5e5;padding:4px 6px;text-align:left}th{font-size:10px;text-transform:uppercase;color:#555}
            .r{text-align:right}tr.tot td{font-weight:700}@media print{body{margin:10mm}}</style></head><body>
            <h1>${esc(meta.title)}</h1><p class="m">${esc(rep.shop || '')} · ${esc(meta.period === false ? 'As of ' + new Date().toLocaleDateString('en-CA') : (S.opts.label || 'All time'))}</p>
            <div class="t">${(rep.tiles || []).map(x => `<div>${esc(x.label)}<b>${x.money ? money(x.value) : esc(typeof x.value === 'number' ? numf(x.value) + (x.pct ? '%' : '') : x.value)}</b></div>`).join('')}</div>
            ${rep.notes && rep.notes.length ? `<ul>${rep.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
            ${tbl(rep.columns || [], rep.rows || [], rep.totals)}
            ${rep.detail && rep.detail.rows.length ? `<h1 style="font-size:14px">${esc(rep.detail.title)}</h1>` + tbl(rep.detail.columns, rep.detail.rows, null) : ''}
            <script>window.onload=function(){window.print()}<\/script></body></html>`);
        w.document.close();
    }

    async function loadStore(opts) {
        css();
        S.opts = opts;
        if (!opts.el) return;
        if (!S.catalog) {
            try {
                const r = await opts.apiFetch(`/store/${opts.slug}/inventory/reports/catalog`);
                if (!r.ok) { opts.el.innerHTML = ''; opts.el.classList.add('hidden'); return; }
                const d = await r.json();
                S.catalog = d.reports || [];
            } catch (e) { opts.el.innerHTML = ''; return; }
        }
        if (!S.catalog.length) return;
        if (!S.catalog.some(r => r.key === S.key)) S.key = S.catalog[0].key;
        opts.el.classList.remove('hidden');
        load();
    }

    window.INVR = { loadStore };
})();
