/**
 * public/date-filter.js -- the date drop-down on order lists.
 *
 * Shared by the console's Orders screen and the store's Order History. Turns a
 * choice ("Last 7 days", "This month", a custom range...) into an ISO from / to
 * pair for the API, using the viewer's own clock so "Today" means their today.
 *
 *   DateFilter.optionsHtml(selected)         the <option>s
 *   DateFilter.range(preset, fromDay, toDay) -> { from, to } (ISO strings or null)
 */
(function () {
    'use strict';

    const PRESETS = [
        ['', 'All dates'],
        ['today', 'Today'],
        ['yesterday', 'Yesterday'],
        ['7d', 'Last 7 days'],
        ['30d', 'Last 30 days'],
        ['this_month', 'This month'],
        ['last_month', 'Last month'],
        ['90d', 'Last 90 days'],
        ['this_year', 'This year'],
        ['custom', 'Custom dates…']
    ];

    const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    const endOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
    const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    /** "2026-12-11" from a date input, read as a local day. */
    const day = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };

    function range(preset, fromDay, toDay, now) {
        const today = startOfDay(now || new Date());
        let a = null, b = null;
        switch (preset) {
            case 'today': a = today; b = today; break;
            case 'yesterday': a = addDays(today, -1); b = a; break;
            case '7d': a = addDays(today, -6); b = today; break;
            case '30d': a = addDays(today, -29); b = today; break;
            case '90d': a = addDays(today, -89); b = today; break;
            case 'this_month': a = new Date(today.getFullYear(), today.getMonth(), 1); b = today; break;
            case 'last_month': a = new Date(today.getFullYear(), today.getMonth() - 1, 1); b = new Date(today.getFullYear(), today.getMonth(), 0); break;
            case 'this_year': a = new Date(today.getFullYear(), 0, 1); b = today; break;
            case 'custom': a = day(fromDay); b = day(toDay); if (a && b && b < a) { const t = a; a = b; b = t; } break;
            default: return { from: null, to: null };
        }
        return { from: a ? startOfDay(a).toISOString() : null, to: b ? endOfDay(b).toISOString() : null };
    }

    function optionsHtml(selected) {
        return PRESETS.map(([v, label]) => `<option value="${v}" ${v === (selected || '') ? 'selected' : ''}>${label}</option>`).join('');
    }

    const api = { PRESETS, range, optionsHtml };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.DateFilter = api;
})();
