/**
 * utils/modules.js
 *
 * The optional parts of the platform, and the rules for switching them on and
 * off per customer.
 *
 * The console started as one product. Inventory was the first thing a customer
 * could have without the rest, and it was wired as a one-off:
 * `settings.inventory.enabled`, a bespoke admin button, a bespoke gate. Kits and
 * insurance would each have added another one-off, and by the fourth the shape
 * of "what does this customer actually have" would have been spread across four
 * files with four slightly different answers.
 *
 * So this is the registry. A module is declared once here and everything else —
 * the gate, the admin toggle, the shape of the settings blob, what depends on
 * what — reads from it.
 *
 * The settings shape is unchanged and deliberately so: `settings.<name>` is
 * still `{ enabled, ...options }`, exactly what `settings.inventory` already
 * holds in the live database. Nothing had to be migrated to adopt this.
 *
 * Ordering is not a module. It is the product every customer has, and there is
 * no state in which a customer has none of it — a company with ordering off is
 * a company that should be deactivated instead.
 */

/**
 * @typedef {Object} ModuleSpec
 * @property {string}   name         key under `companies.settings`
 * @property {string}   label        what CHC calls it in the admin console
 * @property {string}   blurb        one line, shown next to the toggle
 * @property {string[]} requires     modules that must be on before this one can be
 * @property {boolean}  released     false = built but not offered; the toggle is
 *                                   visible to CHC and refuses to turn on
 * @property {Object}   defaults     the options block created when it is enabled
 */

/** @type {Record<string, ModuleSpec>} */
const MODULES = {
    inventory: {
        name: 'inventory',
        label: 'refinishAI Inventory',
        blurb: 'Scanner-driven stock control, cycle counts, transfers and automatic reordering.',
        requires: [],
        released: true,
        defaults: {
            enabled: false,
            auto_draft: true,
            require_approval: true,
            allow_negative: false,
            scan_sound: true,
            alert_emails: [],
            // The hour, in the company's local time, that the low-stock digest
            // is sent. Null means the platform default.
            digest_hour: null,
            // Tell a manager when the shelf raises a reorder, rather than
            // waiting for someone to open the tab and find it.
            notify_on_draft: true
        }
    },

    users: {
        name: 'users',
        label: 'Customer users',
        blurb: 'Individual logins for this customer’s staff, so every order shows who placed it.',
        requires: [],
        released: true,
        defaults: {
            enabled: false,
            // The company owner can invite their own people (CHC can also seed).
            owner_can_invite: true,
            // When on, reaching this company's store requires an individual
            // login; when off, the shared company access code still works and
            // nothing changes for the customer.
            require_individual_login: true
        }
    },

    activity: {
        name: 'activity',
        label: 'People & activity',
        blurb: 'Named groups of people, plus who ordered, how much each person spends and who signed in. For the owner and for CHC.',
        requires: ['users'],
        released: true,
        defaults: {
            enabled: false
        }
    },

    restricted_reports: {
        name: 'restricted_reports',
        label: 'Reports for signed-in accounts only',
        blurb: 'The store\u2019s Reports tab is hidden from people using the shared access code. People with their own account see reports for their own location only; an owner with no location sees every location.',
        requires: ['users'],
        released: true,
        defaults: {
            enabled: false
        }
    },

    kits: {
        name: 'kits',
        label: 'Repair kits',
        blurb: 'Expense a job\'s materials in one action, against a repair order number.',
        requires: ['inventory'],
        released: true,
        defaults: {
            enabled: false,
            // Whether a shop may adjust quantities on a kit as they apply it.
            allow_line_overrides: true
        }
    },

    scan_out: {
        name: 'scan_out',
        label: 'Scan-out kiosk',
        blurb: 'A tablet at the stock room or cage where painters and bodymen scan their ID badge, then scan out what they take. No login, and no access to the rest of the console.',
        requires: ['inventory'],
        released: true,
        defaults: {
            enabled: false,
            // Ask people to scan an ID badge first. Off = items are scanned out
            // against the tablet only, with no name recorded.
            require_badge: true,
            // Seconds of inactivity before an unconfirmed session is cleared.
            idle_seconds: 60,
            // Stock ordering from the tablet behind a passcode (migration 054).
            order_enabled: false,
            order_contact_name: '',
            order_contact_email: ''
        }
    },

    kit_submissions: {
        name: 'kit_submissions',
        label: 'Insurance kit submissions',
        blurb: 'Pick a repair kit, enter the repair order and claim, and get a numbered PDF itemizing its materials to load into Mitchell, CCC ONE or Audatex. Every PDF is saved in the shop\u2019s console. Works on its own \u2014 no inventory needed.',
        requires: [],
        released: true,
        defaults: {
            enabled: false,
            // Whether a shop may change a quantity or drop a line as it generates.
            allow_line_overrides: true
        }
    },

    shop_admin: {
        name: 'shop_admin',
        label: 'Manage screen (owners and managers)',
        blurb: 'A Manage screen in the store for the people CHC ticks on the customer\u2019s Users list: invite staff and switch off people who have left, add shops and storage areas, add items from the master list or ask for new ones, kiosks, min / max, stock adjustments and labels. Super admins only.',
        requires: ['users'],
        released: true,
        defaults: {
            enabled: false
        }
    },

    insights: {
        name: 'insights',
        label: 'Insights (AI)',
        blurb: 'An Insights button on the shop\u2019s Reports screen: one call to Claude reads the shop\u2019s own numbers and suggests what is going well, what may be worth acting on and what may be worth a closer look. No names or contact details are sent. Every use is logged.',
        requires: [],
        released: true,
        defaults: {
            enabled: false
        }
    },

    new_look: {
        name: 'new_look',
        label: 'New look (preview)',
        blurb: 'The redesigned refinishAI screens: a permanent menu with the refinishAI logo and a Today screen that opens on what needs doing. Turn on for one customer at a time; off changes nothing.',
        requires: [],
        released: true,
        defaults: {
            enabled: false
        }
    },

    invoice_amounts: {
        name: 'invoice_amounts',
        label: 'Invoice amounts (true dollars)',
        blurb: 'After an invoice is uploaded, CHC staff record what it charged, PPG and Sundries before tax, read from the invoice (AI, checked by a person) or typed. Spend targets and reports then use true, after-discount dollars. Off: nothing is asked of staff, and targets use order prices.',
        requires: [],
        released: true,
        defaults: {
            enabled: false
        }
    },

    hide_pricing: {
        name: 'hide_pricing',
        label: 'Hide pricing (packing slip mode)',
        blurb: 'Customers and their delivery contacts see quantities only, never prices or totals. CHC staff keep full pricing in the console either way.',
        requires: [],
        released: true,
        defaults: {
            enabled: false
        }
    },

    shopsafe: {
        name: 'shopsafe',
        label: 'RefinishAI ShopSafe',
        blurb: 'Health, safety and environmental compliance records, with an SDS library filled from this customer\'s orders. Opens the separate ShopSafe app.',
        requires: [],
        released: true,
        defaults: {
            enabled: false
        }
    },

    insurance: {
        name: 'insurance',
        label: 'Insurance billing',
        blurb: 'Materials invoicing to third-party carriers, priced from what the job actually consumed.',
        requires: ['inventory', 'kits'],
        // Not built. The toggle exists so the shape is settled and a customer
        // asking for it is a configuration change rather than a rebuild — but
        // turning it on would enable nothing, so it refuses until there is
        // something behind it. See REFINISHAI_INSURANCE_PLAN.md.
        released: false,
        defaults: {
            enabled: false,
            carrier_profile: null,
            markup_pct: null,
            export_format: null
        }
    }
};

const MODULE_NAMES = Object.keys(MODULES);

// Billing gate (utils/billing.js). A company in 'free' mode -- every existing
// one -- is never affected. In 'paid' mode a module that belongs to a sold item
// only works while the company is entitled to that item.
const { billingAllows, itemForModule, ITEMS: BILLING_ITEMS } = require('./billing');

/**
 * The options block for one module, with defaults filled in.
 *
 * Reading a module that was never configured returns its defaults with
 * `enabled: false`, so a caller never has to distinguish "off" from "absent" —
 * they are the same thing and always have been.
 *
 * @param {Object|null} companySettings the raw `companies.settings` jsonb
 * @param {string} name
 * @returns {Object}
 */
function moduleSettings(companySettings, name) {
    const spec = MODULES[name];
    if (!spec) return { enabled: false };

    const raw = (companySettings && typeof companySettings === 'object' && companySettings[name]) || {};
    const out = { ...spec.defaults, ...raw };

    // A module is only on if its own flag is set AND everything it needs is on.
    // Enforced on read rather than only on write, because a dependency can be
    // turned off after the fact and the dependent must not keep working.
    out.enabled = raw.enabled === true && spec.requires.every(
        dep => moduleSettings(companySettings, dep).enabled
    ) && billingAllows(companySettings, name);

    return out;
}

/**
 * Is this module usable for this company right now?
 * @returns {boolean}
 */
function moduleEnabled(companySettings, name) {
    return moduleSettings(companySettings, name).enabled === true;
}

/**
 * Everything CHC can see about one company's modules — used by the admin UI.
 * `blocked_by` is what to tell the operator when a toggle will not turn on.
 */
function moduleStatus(companySettings) {
    return MODULE_NAMES.map(name => {
        const spec = MODULES[name];
        const raw = (companySettings && companySettings[name]) || {};
        const missing = spec.requires.filter(dep => !moduleEnabled(companySettings, dep));

        return {
            name,
            label: spec.label,
            blurb: spec.blurb,
            released: spec.released,
            requires: spec.requires,
            // What the flag says, before dependencies are considered.
            requested: raw.enabled === true,
            // What is actually true.
            enabled: moduleEnabled(companySettings, name),
            blocked_by: missing,
            // True when this company is billed and has not got this item.
            billing_locked: !billingAllows(companySettings, name),
            available: spec.released && missing.length === 0 && billingAllows(companySettings, name)
        };
    });
}

/**
 * Validate a request to switch a module on or off.
 *
 * Turning something OFF is always allowed — a customer must never be stuck with
 * a module because of a rule of ours. Turning something ON has to be earned.
 *
 * @returns {{ok: true} | {ok: false, error: string}}
 */
function canSetModule(companySettings, name, enabled) {
    const spec = MODULES[name];
    if (!spec) return { ok: false, error: `Unknown module "${name}".` };

    if (!enabled) return { ok: true };

    if (!spec.released) {
        return { ok: false, error: `${spec.label} is not available yet. The switch is here so it can be turned on the day it ships.` };
    }

    if (!billingAllows(companySettings, name)) {
        const item = BILLING_ITEMS[itemForModule(name)];
        return { ok: false, error: `${spec.label} is part of ${item.label}, which this customer has not subscribed to. Give it to them free or have them subscribe under Billing.` };
    }

    const missing = spec.requires.filter(dep => !moduleEnabled(companySettings, dep));
    if (missing.length) {
        const labels = missing.map(m => MODULES[m]?.label || m).join(' and ');
        return { ok: false, error: `Turn ${labels} on first — ${spec.label} builds on it.` };
    }

    return { ok: true };
}

/**
 * Produce the new `settings` object with one module changed.
 *
 * Never destroys the module's other options: turning inventory off and on again
 * must not lose a customer's alert addresses or their digest hour. That is the
 * whole reason this returns a merged object rather than replacing the block.
 */
function withModule(companySettings, name, patch) {
    const spec = MODULES[name];
    if (!spec) return companySettings || {};

    const base = (companySettings && typeof companySettings === 'object') ? companySettings : {};
    const existing = (base[name] && typeof base[name] === 'object') ? base[name] : {};

    return {
        ...base,
        [name]: { ...spec.defaults, ...existing, ...patch }
    };
}

/**
 * Modules that stop working if `name` is switched off — what to warn about
 * before doing it.
 */
function dependentsOf(name) {
    return MODULE_NAMES.filter(other => MODULES[other].requires.includes(name));
}

module.exports = {
    MODULES,
    MODULE_NAMES,
    moduleSettings,
    moduleEnabled,
    moduleStatus,
    canSetModule,
    withModule,
    dependentsOf
};
