/**
 * public/spend-targets.js -- the "Targets" card: PPG, Sundries and Total
 * spend against targets, by shop, for a month, quarter or year.
 *
 * One renderer for both consoles:
 *   shop Reports screen   SPT.loadStore()                   -> /api/store/:slug/targets
 *   CHC admin Reports     SPT.mount(el, { request })        (admin passes its own fetch)
 *
 * `request(method, query, body)` returns { ok, status, data }. Everything the
 * page shows comes from the server; this file only draws it and sends edits.
 */
(function () {
    'use strict';
    const esc = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const money = n => '$' + (Number(n) || 0).toLocaleString('en-CA', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    const money2 = n => '$' + (Number(n) || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const TYPE_LABEL = { month: 'Monthly', quarter: 'Quarterly', year: 'Yearly' };
    const MEASURES = [['ppg', 'PPG paint lines'], ['sundries', 'Sundries'], ['total', 'Total']];
    const boxes = new WeakMap();   // container -> { request, data, type, period, editing, settingsOpen }

    function css() {
        if (document.getElementById('spt-css')) return;
        const s = document.createElement('style');
        s.id = 'spt-css';
        s.textContent = `
        .spt{background:#fff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden}
        .spt-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #e5e7eb;background:#f9fafb}
        .spt-head h3{margin:0;font-size:15px;font-weight:700;color:#1f2937}
        .spt-head small{color:#6b7280;font-size:12px}
        .spt-ctl{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
        .spt-ctl button,.spt-btn{border:1px solid #d1d5db;background:#fff;border-radius:999px;padding:5px 12px;font-size:13px;cursor:pointer;color:#374151}
        .spt-ctl button[aria-pressed="true"]{background:#1747D6;border-color:#1747D6;color:#fff}
        .spt-ctl select{border:1px solid #d1d5db;border-radius:8px;padding:5px 8px;font-size:13px;background:#fff}
        .spt-btn.primary{background:#1747D6;border-color:#1747D6;color:#fff;font-weight:600}
        .spt-table{overflow-x:auto}
        .spt-table table{width:100%;border-collapse:collapse;font-size:13.5px;min-width:720px}
        .spt-table th{font-size:11px;text-transform:uppercase;color:#6b7280;text-align:left;padding:8px 14px;background:#f9fafb;white-space:nowrap}
        .spt-table td{padding:10px 14px;border-top:1px solid #f1f5f9;vertical-align:top;font-variant-numeric:tabular-nums}
        .spt-table tr.all td{background:#f9fafb;font-weight:600}
        .spt-cell .fig{font-weight:700;color:#111827}
        .spt-cell .of{color:#6b7280;font-weight:400}
        .spt-bar{position:relative;height:8px;border-radius:999px;background:#f3f4f6;margin:6px 0 4px;overflow:hidden;min-width:120px}
        .spt-bar i{position:absolute;left:0;top:0;bottom:0;border-radius:999px;background:#1747D6}
        .spt-bar i.over{background:#15803d}
        .spt-bar b{position:absolute;top:-2px;bottom:-2px;width:2px;background:#9ca3af}
        .spt-sub{font-size:11.5px;color:#6b7280}
        .spt-sub .oo{color:#b45309}
        .spt-none{color:#9ca3af;font-size:12.5px}
        .spt-in{width:110px;border:1px solid #d1d5db;border-radius:8px;padding:5px 8px;font-size:13px;text-align:right}
        .spt-note{font-size:12px;color:#6b7280;padding:8px 16px 14px;margin:0}
        .spt-empty{padding:18px 16px;color:#6b7280}
        .spt-set{padding:14px 16px;border-bottom:1px solid #e5e7eb;background:#fffdf5}
        .spt-set label{margin-right:14px;font-size:13.5px;color:#374151;cursor:pointer}
        .spt-err{color:#b91c1c;font-size:13px;padding:8px 16px}`;
        document.head.appendChild(s);
    }

    function message(el, text) { css(); el.innerHTML = `<div class="spt"><div class="spt-empty">${esc(text)}</div></div>`; }

    function cell(m, pace) {
        const has = m.target != null && m.target > 0;
        const pct = has ? Math.min(100, (m.total / m.target) * 100) : 0;
        const sub = `<div class="spt-sub">${money2(m.invoiced)} invoiced${m.on_order ? ` · <span class="oo">${money2(m.on_order)} on order</span>` : ''}</div>`;
        if (!has) return `<div class="spt-cell"><span class="fig">${money(m.total)}</span> <span class="spt-none">no target</span>${sub}</div>`;
        return `<div class="spt-cell"><span class="fig">${money(m.total)}</span> <span class="of">of ${money(m.target)} · ${m.pct}%</span>
            <div class="spt-bar" title="${m.pct}% of target${pace != null ? `; the line marks how far through the period we are` : ''}"><i class="${m.total >= m.target ? 'over' : ''}" style="width:${pct}%"></i>${pace != null && pace < 1 ? `<b style="left:${Math.round(pace * 100)}%"></b>` : ''}</div>${sub}</div>`;
    }

    function inputCell(row, key) {
        const v = row[key] && row[key].target != null ? row[key].target : '';
        return `<input class="spt-in" inputmode="decimal" data-loc="${esc(row.location_id || '')}" data-k="${key}" value="${esc(v)}" placeholder="—" aria-label="${esc(row.location)} ${key} target">`;
    }

    function draw(el) {
        css();
        const st = boxes.get(el); const d = st.data || {};
        const can = !!d.can_edit;
        const settings = d.settings || { enabled: false, periods: [] };
        const settingsBox = (st.settingsOpen || (can && !settings.enabled)) ? `
            <div class="spt-set">
                <p style="margin:0 0 8px;font-size:13.5px;color:#374151"><b>Use targets for:</b> pick any or none. Each shop can have a PPG, a Sundries and a Total target; leave any blank to skip it.</p>
                ${['month', 'quarter', 'year'].map(t => `<label><input type="checkbox" data-period="${t}" ${settings.periods.includes(t) && settings.enabled ? 'checked' : ''}> ${TYPE_LABEL[t]}</label>`).join('')}
                <span style="display:inline-flex;gap:6px;margin-left:8px">
                    <button class="spt-btn primary" data-act="save-settings">Save</button>
                    ${settings.enabled ? '<button class="spt-btn" data-act="close-settings">Cancel</button>' : ''}
                </span>
            </div>` : '';

        if (!settings.enabled || d.off) {
            el.innerHTML = `<div class="spt"><div class="spt-head"><h3>Targets <small>PPG, Sundries and Total, by shop</small></h3></div>
                ${settingsBox || `<div class="spt-empty">${esc(d.message || 'Targets are not switched on for this account.' + (can ? '' : ' An owner account can switch them on.'))}</div>`}</div>`;
            return wire(el);
        }
        const rows = [...(d.all ? [{ ...d.all, all: true }] : []), ...(d.rows || [])].filter(r => !r.unassigned || r.orders);
        const pace = typeof d.elapsed === 'number' ? d.elapsed : null;
        const body = rows.map(r => `<tr class="${r.all ? 'all' : ''}">
            <td>${esc(r.location)}${r.unassigned ? ' <span class="spt-none">(no targets)</span>' : ''}<div class="spt-sub">${r.orders} order${r.orders === 1 ? '' : 's'}</div></td>
            ${MEASURES.map(([k]) => `<td>${st.editing && !r.unassigned ? inputCell(r, k) : cell(r[k], pace)}</td>`).join('')}
        </tr>`).join('');
        const updated = (d.rows || []).length ? '' : '';
        el.innerHTML = `<div class="spt">
            <div class="spt-head">
                <h3>Targets <small>${esc(d.period_label || '')} · PPG, Sundries and Total, by shop</small></h3>
                <div class="spt-ctl">
                    ${(d.period_types || []).map(t => `<button data-type="${t}" aria-pressed="${t === d.period_type}">${TYPE_LABEL[t]}</button>`).join('')}
                    <select data-act="period" aria-label="Period">${(d.periods || []).map(p => `<option value="${esc(p.start)}" ${p.start === d.period_start ? 'selected' : ''}>${esc(p.label)}${p.current ? ' (current)' : ''}</option>`).join('')}</select>
                    ${can ? (st.editing
                        ? '<button class="spt-btn primary" data-act="save">Save targets</button><button class="spt-btn" data-act="cancel">Cancel</button>'
                        : '<button class="spt-btn" data-act="edit">Set targets</button><button class="spt-btn" data-act="open-settings" title="Choose monthly, quarterly and/or yearly targets">Settings</button>') : ''}
                </div>
            </div>
            ${settingsBox}
            <div class="spt-err" hidden></div>
            <div class="spt-table"><table>
                <thead><tr><th>Shop</th>${MEASURES.map(([, l]) => `<th>${l}${st.editing ? ' target ($)' : ''}</th>`).join('')}</tr></thead>
                <tbody>${body || '<tr><td colspan="4" class="spt-none">No shops.</td></tr>'}</tbody>
            </table></div>
            <p class="spt-note">${esc(d.basis || '')}${pace != null && pace < 1 ? ' The grey line on each bar marks how far through the period we are.' : ''}${updated}</p>
        </div>`;
        wire(el);
    }

    function showErr(el, text) {
        const e = el.querySelector('.spt-err');
        if (e) { e.textContent = text; e.hidden = !text; } else alert(text);
    }

    function wire(el) {
        const st = boxes.get(el);
        el.querySelectorAll('[data-type]').forEach(b => b.onclick = () => { st.type = b.dataset.type; st.period = null; st.editing = false; load(el); });
        const sel = el.querySelector('[data-act="period"]');
        if (sel) sel.onchange = () => { st.period = sel.value; st.editing = false; load(el); };
        const on = (act, fn) => { const b = el.querySelector(`[data-act="${act}"]`); if (b) b.onclick = fn; };
        on('edit', () => { st.editing = true; draw(el); });
        on('cancel', () => { st.editing = false; draw(el); });
        on('open-settings', () => { st.settingsOpen = true; draw(el); });
        on('close-settings', () => { st.settingsOpen = false; draw(el); });
        on('save-settings', async () => {
            const periods = [...el.querySelectorAll('[data-period]')].filter(c => c.checked).map(c => c.dataset.period);
            const r = await st.request('PUT', '/settings', { enabled: periods.length > 0, periods });
            if (!r.ok) return showErr(el, (r.data && r.data.error) || 'Could not save.');
            st.settingsOpen = false; st.type = null; st.period = null;
            load(el);
        });
        on('save', async () => {
            const d = st.data;
            const byLoc = new Map();
            el.querySelectorAll('.spt-in').forEach(i => {
                const loc = i.dataset.loc || null;
                if (!byLoc.has(loc)) byLoc.set(loc, { location_id: loc });
                byLoc.get(loc)[i.dataset.k + '_target'] = i.value.trim();
            });
            const r = await st.request('PUT', '', { period_type: d.period_type, period_start: d.period_start, targets: [...byLoc.values()] });
            if (!r.ok) return showErr(el, (r.data && r.data.error) || 'Could not save the targets.');
            st.editing = false;
            load(el);
        });
    }

    async function load(el) {
        const st = boxes.get(el);
        const q = new URLSearchParams();
        if (st.type) q.set('period_type', st.type);
        if (st.period) q.set('period', st.period);
        const r = await st.request('GET', q.toString() ? '?' + q : '', null);
        if (!r.ok && !(r.data && r.data.settings)) { message(el, (r.data && r.data.error) || 'The targets could not be loaded.'); return; }
        st.data = r.data;
        if (r.data && r.data.period_type) st.type = r.data.period_type;
        draw(el);
        if (!r.ok && r.data && r.data.error) showErr(el, r.data.error);
    }

    /** Mount on a container with a request function. */
    function mount(el, { request }) {
        if (!el) return;
        boxes.set(el, { request, data: null, type: (boxes.get(el) || {}).type || null, period: null, editing: false, settingsOpen: false });
        message(el, 'Loading targets…');
        load(el);
    }

    /** The shop's Reports screen. */
    function loadStore() {
        const el = document.getElementById('spend-targets');
        // The store's own globals (see insights.js): lexical, so not on window.
        if (!el || typeof state === 'undefined' || typeof apiFetch !== 'function') return;
        // eslint-disable-next-line no-undef
        const slug = state.slug;
        if (!slug) return;
        mount(el, {
            request: async (method, path, body) => {
                try {
                    const resp = await apiFetch(`/store/${slug}/targets${path}`, method === 'GET' ? {} : { method, body: JSON.stringify(body) });
                    return { ok: resp.ok, status: resp.status, data: await resp.json().catch(() => ({})) };
                } catch (_) { return { ok: false, status: 0, data: { error: 'Could not reach the server.' } }; }
            }
        });
    }

    window.SPT = { mount, loadStore, message };
})();
