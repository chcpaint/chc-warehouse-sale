/**
 * public/refinishai-inventory.js
 *
 * refinishAI Inventory — the optional inventory half of the CHC sales console.
 *
 * This file is fetched only for companies that have the module switched on, so
 * a customer using the ordering portal alone never downloads a byte of it. It
 * owns its own markup and state; the console hands it a context object and
 * calls three methods. Nothing else in the console depends on anything here,
 * and deleting this file degrades the console to the ordering portal it was.
 *
 * Contract with store.html:
 *   RAI.init(ctx) -> boolean   ctx = { apiBase, slug, settings, mount,
 *                                      getToken(), getLocation(), getCompany(),
 *                                      onOrderPlaced() }
 *   RAI.show()                 the console switched to the Inventory tab
 *   RAI.teardown()             the console left the tab, or logged out
 */
(function () {
    'use strict';

    const RAI = window.RAI = window.RAI || {};
    RAI.ready = false;
    RAI.ctx = null;

    /** Authenticated fetch, using whatever token the console currently holds. */
    RAI.api = function (path, options) {
        options = options || {};
        return fetch(`${RAI.ctx.apiBase}${path}`, Object.assign({}, options, {
            headers: Object.assign({
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${RAI.ctx.getToken()}`
            }, options.headers || {})
        }));
    };

    /** Escape before interpolating into innerHTML. */
    /** The shop's distributor ("CHC" for CHC's shops). The software itself is refinishAI. */
    RAI.dist = function () {
        try { if (typeof distShort === 'function') return distShort(); } catch (e) { /* fall through */ }
        return 'your distributor';
    };

    RAI.esc = function (text) {
        if (text === null || text === undefined) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    };

    // The Inventory tab's markup. It lives here, not in store.html, so the
    // console ships nothing for a company that has the module switched off.
    RAI.markup = [
        "            <!-- ============ INVENTORY TAB ============ -->",
        "            <section id=\"tab-inventory\" class=\"hidden fade-in\">",
        "",
        "                <button onclick=\"showTab('products')\" type=\"button\" class=\"mb-3 text-blue-600 hover:underline text-sm\">",
        "                    <i class=\"fas fa-arrow-left mr-1\"></i>Back to Products",
        "                </button>",
        "",
        "                <!-- Who is scanning. Storefront sessions carry no user identity,",
        "                     so this name is what attributes every movement in the ledger. -->",
        "                <div class=\"bg-white rounded-xl shadow-sm p-4 mb-4 flex flex-wrap items-center gap-3\">",
        "                    <!-- The software is refinishAI for every distributor's shops: no",
        "                         distributor name here. The mark is drawn for a light ground. -->",
        "                    <div class=\"flex items-center gap-2 pr-3 border-r\">",
        "                        <img src=\"/assets/refinishai-mark.png\" alt=\"RefinishAI\"",
        "                            class=\"h-8 w-8 object-contain\" onerror=\"this.style.display='none'\">",
        "                        <div class=\"leading-tight\">",
        "                            <div class=\"font-semibold text-gray-800 text-sm\">",
        "                                refinish<span class=\"text-blue-500\">AI</span> Inventory",
        "                            </div>",
        "                        </div>",
        "                    </div>",
        "                    <div class=\"flex items-center gap-2\">",
        "                        <i class=\"fas fa-user-tag text-gray-400\"></i>",
        "                        <label for=\"inv-actor\" class=\"text-sm text-gray-600\">Working as</label>",
        "                        <input id=\"inv-actor\" type=\"text\" maxlength=\"80\" placeholder=\"Your name\"",
        "                            class=\"border rounded-lg px-3 py-1.5 text-sm w-44 focus:ring-2 focus:ring-blue-500 focus:outline-none\"",
        "                            oninput=\"RAI.saveActor()\">",
        "                    </div>",
        "                    <div class=\"text-sm text-gray-500 border-l pl-3\">",
        "                        <i class=\"fas fa-location-dot mr-1\"></i><span id=\"inv-location-name\">\u2014</span>",
        "                    </div>",
        "                    <div class=\"w-full lg:w-auto lg:ml-auto flex flex-wrap gap-1 text-sm\">",
        "                        <button onclick=\"RAI.showInvView('scan')\" data-invview=\"scan\"",
        "                            class=\"px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn\">",
        "                            <i class=\"fas fa-barcode mr-1\"></i> Scan",
        "                        </button>",
        "                        <button onclick=\"RAI.showInvView('stock')\" data-invview=\"stock\"",
        "                            class=\"px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn\">",
        "                            <i class=\"fas fa-warehouse mr-1\"></i> Stock",
        "                        </button>",
        "                        <button onclick=\"RAI.showInvView('replen')\" data-invview=\"replen\"",
        "                            class=\"px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn relative\">",
        "                            <i class=\"fas fa-cart-arrow-down mr-1\"></i> Reorder",
        "                            <span id=\"inv-replen-badge\"",
        "                                class=\"hidden absolute -top-1 -right-1 bg-amber-500 text-white text-xs rounded-full w-5 h-5 items-center justify-center\">0</span>",
        "                        </button>",
        "                        <button onclick=\"RAI.showInvView('kits')\" data-invview=\"kits\"",
        "                            class=\"px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn\">",
        "                            <i class=\"fas fa-boxes-packing mr-1\"></i> Kits",
        "                        </button>",
        "                        <button onclick=\"RAI.showInvView('count')\" data-invview=\"count\"",
        "                            class=\"px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn\">",
        "                            <i class=\"fas fa-clipboard-check mr-1\"></i> Count",
        "                        </button>",
        "                        <button onclick=\"RAI.showInvView('transfer')\" data-invview=\"transfer\"",
        "                            class=\"px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn\">",
        "                            <i class=\"fas fa-right-left mr-1\"></i> Transfer",
        "                        </button>",
        "                        <button onclick=\"RAI.showInvView('analytics')\" data-invview=\"analytics\"",
        "                            class=\"px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn\">",
        "                            <i class=\"fas fa-chart-simple mr-1\"></i> Usage",
        "                        </button>",
        "                        <button onclick=\"RAI.showInvView('history')\" data-invview=\"history\"",
        "                            class=\"px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn\">",
        "                            <i class=\"fas fa-clock-rotate-left mr-1\"></i> History",
        "                        </button>",
        "                    </div>",
        "                </div>",
        "",
        "                <!-- Summary strip -->",
        "                <div class=\"grid grid-cols-2 md:grid-cols-4 gap-3 mb-4\">",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4\">",
        "                        <div class=\"text-xs uppercase tracking-wide text-gray-400\">Tracked items</div>",
        "                        <div id=\"inv-stat-tracked\" class=\"text-2xl font-bold text-gray-800\">\u2014</div>",
        "                    </div>",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4\">",
        "                        <div class=\"text-xs uppercase tracking-wide text-gray-400\">Low stock</div>",
        "                        <div id=\"inv-stat-low\" class=\"text-2xl font-bold text-amber-600\">\u2014</div>",
        "                    </div>",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4\">",
        "                        <div class=\"text-xs uppercase tracking-wide text-gray-400\">Out of stock</div>",
        "                        <div id=\"inv-stat-out\" class=\"text-2xl font-bold text-red-600\">\u2014</div>",
        "                    </div>",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4\">",
        "                        <div class=\"text-xs uppercase tracking-wide text-gray-400\">Stock value</div>",
        "                        <div id=\"inv-stat-value\" class=\"text-2xl font-bold text-gray-800\">\u2014</div>",
        "                    </div>",
        "                </div>",
        "",
        "                <!-- ---------- SCAN VIEW ---------- -->",
        "                <div id=\"inv-view-scan\">",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-5 mb-4\">",
        "                        <div class=\"flex flex-wrap items-center gap-3 mb-4\">",
        "                            <div class=\"flex bg-gray-100 rounded-lg p-1\">",
        "                                <button onclick=\"RAI.setScanMode('consume')\" data-scanmode=\"consume\"",
        "                                    class=\"px-4 py-2 rounded-md text-sm font-medium scan-mode-btn\">",
        "                                    <i class=\"fas fa-minus-circle mr-1\"></i> Use",
        "                                </button>",
        "                                <button onclick=\"RAI.setScanMode('receive')\" data-scanmode=\"receive\"",
        "                                    class=\"px-4 py-2 rounded-md text-sm font-medium scan-mode-btn\">",
        "                                    <i class=\"fas fa-truck-ramp-box mr-1\"></i> Receive",
        "                                </button>",
        "                                <button onclick=\"RAI.setScanMode('count')\" data-scanmode=\"count\"",
        "                                    class=\"px-4 py-2 rounded-md text-sm font-medium scan-mode-btn\">",
        "                                    <i class=\"fas fa-clipboard-check mr-1\"></i> Count",
        "                                </button>",
        "                            </div>",
        "                            <span id=\"inv-scan-hint\" class=\"text-sm text-gray-500\">",
        "                                Each scan adds one. Scan it again to add another, or type the quantity on the line.",
        "                            </span>",
        "                            <input id=\"inv-job-ref\" type=\"text\" maxlength=\"60\" placeholder=\"Job / RO number (optional)\"",
        "                                class=\"border rounded-lg px-3 py-1.5 text-sm flex-1 min-w-[12rem] focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                        </div>",
        "",
        "                        <div class=\"flex flex-wrap gap-2\">",
        "                            <div class=\"relative flex-1 min-w-[16rem]\">",
        "                                <i class=\"fas fa-barcode absolute left-3 top-1/2 -translate-y-1/2 text-gray-400\"></i>",
        "                                <input id=\"inv-scan-input\" type=\"text\" autocomplete=\"off\"",
        "                                    placeholder=\"Scan a barcode or type a part number, then press Enter\"",
        "                                    class=\"w-full border-2 border-blue-200 rounded-lg pl-10 pr-3 py-3 text-lg focus:border-blue-500 focus:outline-none\"",
        "                                    onkeydown=\"if(event.key==='Enter'){event.preventDefault();RAI.submitScan(this.value);}\">",
        "                            </div>",
        "                            <button onclick=\"RAI.toggleCamera()\" id=\"inv-camera-btn\" type=\"button\"",
        "                                class=\"px-4 py-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white\">",
        "                                <i class=\"fas fa-camera mr-1\"></i> <span id=\"inv-camera-label\">Camera</span>",
        "                            </button>",
        "                        </div>",
        "                        <p class=\"text-xs text-gray-400 mt-2\">",
        "                            A USB or Bluetooth scanner works anywhere on this page \u2014 no need to click the box first.",
        "                        </p>",
        "",
        "                        <!-- Camera viewport -->",
        "                        <div id=\"inv-camera-wrap\" class=\"hidden mt-4\">",
        "                            <div class=\"relative bg-black rounded-lg overflow-hidden max-w-md mx-auto aspect-square sm:aspect-[4/3]\">",
        "                                <video id=\"inv-video\" playsinline muted autoplay class=\"absolute inset-0 w-full h-full object-cover\"></video>",
        "                                <div id=\"inv-camera-box\" class=\"absolute left-[10%] right-[10%] top-[15%] bottom-[15%] border-[3px] border-green-400 rounded-xl pointer-events-none shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]\"></div>",
        "                                <div id=\"inv-camera-flash\" class=\"absolute inset-0 bg-white opacity-0 pointer-events-none\"></div>",
        "                            </div>",
        "                            <p id=\"inv-camera-hint\" class=\"text-center text-xs text-gray-500 mt-2\">",
        "                                Fill the green box with the barcode. Sideways is fine.",
        "                            </p>",
        "                        </div>",
        "                    </div>",
        "",
        "                    <!-- Scan result / disambiguation -->",
        "                    <div id=\"inv-scan-result\" class=\"mb-4\"></div>",
        "",
        "                    <!-- Staged. Scanned but not yet in the ledger, so a mis-scan is",
        "                         corrected here instead of needing a correcting entry. -->",
        "                    <div class=\"bg-white rounded-xl shadow-sm overflow-hidden mb-4\">",
        "                        <div class=\"px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2\">",
        "                            <div>",
        "                                <h3 class=\"font-semibold text-gray-700\">Ready to post <span id=\"inv-basket-count\" class=\"text-gray-400 font-normal\"></span></h3>",
        "                                <p class=\"text-xs text-gray-400\">Nothing is written until you post it.</p>",
        "                            </div>",
        "                            <div class=\"flex items-center gap-2\">",
        "                                <button onclick=\"RAI.clearBasket()\" class=\"text-sm text-gray-400 hover:text-gray-600 px-3 py-2\">Clear</button>",
        "                                <button onclick=\"RAI.commitBasket()\" id=\"inv-basket-post\" disabled",
        "                                    class=\"bg-green-600 hover:bg-green-700 text-white px-5 py-2 rounded-lg text-sm font-semibold disabled:opacity-40\">",
        "                                    <i class=\"fas fa-check mr-1\"></i> Post",
        "                                </button>",
        "                            </div>",
        "                        </div>",
        "                        <div id=\"inv-basket-list\" class=\"divide-y max-h-96 overflow-y-auto\">",
        "                            <div class=\"px-5 py-8 text-center text-gray-400 text-sm\">Nothing scanned yet.</div>",
        "                        </div>",
        "                    </div>",
        "",
        "                    <!-- Already in the ledger. -->",
        "                    <div class=\"bg-white rounded-xl shadow-sm overflow-hidden\">",
        "                        <div class=\"px-5 py-3 border-b flex items-center justify-between\">",
        "                            <h3 class=\"font-semibold text-gray-700\">Posted</h3>",
        "                            <button onclick=\"RAI.clearScanSession()\" class=\"text-sm text-gray-400 hover:text-gray-600\">Clear</button>",
        "                        </div>",
        "                        <div id=\"inv-session-list\" class=\"divide-y max-h-64 overflow-y-auto\">",
        "                            <div class=\"px-5 py-8 text-center text-gray-400 text-sm\">Nothing posted yet.</div>",
        "                        </div>",
        "                    </div>",
        "                </div>",
        "",
        "                <!-- ---------- STOCK VIEW ---------- -->",
        "                <div id=\"inv-view-stock\" class=\"hidden\">",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4 mb-4 flex flex-wrap gap-3\">",
        "                        <div class=\"relative flex-1 min-w-[14rem]\">",
        "                            <i class=\"fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-gray-400\"></i>",
        "                            <input id=\"inv-stock-search\" type=\"text\" placeholder=\"Search item or part number\"",
        "                                class=\"w-full border rounded-lg pl-10 pr-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\"",
        "                                oninput=\"RAI.invStockDebounce()\">",
        "                        </div>",
        "                        <select id=\"inv-stock-status\" onchange=\"RAI.loadInvStock()\"",
        "                            class=\"border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                            <option value=\"\">All items</option>",
        "                            <option value=\"low\">Low stock</option>",
        "                            <option value=\"out\">Out of stock</option>",
        "                            <option value=\"ok\">In stock</option>",
        "                        </select>",
        "                        <button onclick=\"RAI.loadInvStock()\" class=\"px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700\">",
        "                            <i class=\"fas fa-rotate mr-1\"></i> Refresh",
        "                        </button>",
        "                        <button onclick=\"RAI.printLabels('shelf')\" id=\"inv-labels-btn\" type=\"button\" class=\"px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white\">",
        "                            <i class=\"fas fa-print mr-1\"></i> Print shelf labels",
        "                        </button>",
        "                    </div>",
        "                    <div class=\"bg-white rounded-xl shadow-sm overflow-hidden\">",
        "                        <div class=\"overflow-x-auto\">",
        "                            <table class=\"w-full text-sm\">",
        "                                <thead class=\"bg-gray-50 text-gray-500 text-xs uppercase tracking-wide\">",
        "                                    <tr>",
        "                                        <th class=\"text-left px-4 py-3\">Item</th>",
        "                                        <th class=\"text-left px-4 py-3\">Part #</th>",
        "                                        <th class=\"text-right px-4 py-3\">On hand</th>",
        "                                        <th class=\"text-right px-4 py-3\">Min</th>",
        "                                        <th class=\"text-right px-4 py-3\">Max</th>",
        "                                        <th class=\"text-left px-4 py-3\">Bin</th>",
        "                                        <th class=\"text-left px-4 py-3\">Status</th>",
        "                                        <th class=\"px-4 py-3\"></th>",
        "                                    </tr>",
        "                                </thead>",
        "                                <tbody id=\"inv-stock-body\" class=\"divide-y\"></tbody>",
        "                            </table>",
        "                        </div>",
        "                    </div>",
        "                </div>",
        "",
        "                <!-- ---------- REORDER QUEUE VIEW ---------- -->",
        "                <div id=\"inv-view-replen\" class=\"hidden\">",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4 mb-4 flex flex-wrap items-center gap-3\">",
        "                        <p class=\"text-sm text-gray-600 flex-1\">",
        "                            Items that have reached their shelf minimum are queued here. Review the quantities,",
        "                            then approve to send the order to <span class=\"dist-short\">your distributor</span>.",
        "                        </p>",
        "                        <button onclick=\"RAI.refreshReplenishment()\" class=\"px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700\">",
        "                            <i class=\"fas fa-rotate mr-1\"></i> Rebuild from stock levels",
        "                        </button>",
        "                    </div>",
        "                    <div id=\"inv-replen-list\"></div>",
        "                </div>",
        "",
        "                <!-- ---------- KITS VIEW ---------- -->",
        "                <div id=\"inv-view-kits\" class=\"hidden\">",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4 mb-4\">",
        "                        <p class=\"text-sm text-gray-600\">",
        "                            Pick the job you are doing and the materials it uses come off the shelf together,",
        "                            booked against the repair order. Nothing moves until you review the list.",
        "                        </p>",
        "                    </div>",
        "                    <div id=\"inv-kit-list\" class=\"grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3\"></div>",
        "",
        "                    <!-- The preview panel: what a kit would take, before it takes it -->",
        "                    <div id=\"inv-kit-panel\" class=\"hidden mt-4 bg-white rounded-xl shadow-sm p-4\">",
        "                        <div class=\"flex flex-wrap items-start justify-between gap-3 mb-4\">",
        "                            <div>",
        "                                <h3 id=\"inv-kit-title\" class=\"text-lg font-semibold text-gray-800\"></h3>",
        "                                <p id=\"inv-kit-sub\" class=\"text-sm text-gray-500\"></p>",
        "                            </div>",
        "                            <button onclick=\"RAI.closeKit()\" class=\"text-gray-400 hover:text-gray-600\">",
        "                                <i class=\"fas fa-xmark text-xl\"></i>",
        "                            </button>",
        "                        </div>",
        "",
        "                        <div class=\"flex flex-wrap gap-3 mb-4\">",
        "                            <div>",
        "                                <label class=\"block text-xs font-medium text-gray-500 mb-1\">Repair order</label>",
        "                                <input id=\"inv-kit-job\" type=\"text\" placeholder=\"RO-1234\"",
        "                                    class=\"border rounded-lg px-3 py-2 w-40 focus:ring-2 focus:ring-blue-500 focus:outline-none\"",
        "                                    oninput=\"RAI.updateKitButton()\">",
        "                            </div>",
        "                            <div>",
        "                                <label class=\"block text-xs font-medium text-gray-500 mb-1\">How many</label>",
        "                                <div class=\"flex items-center gap-1\">",
        "                                    <button onclick=\"RAI.bumpKitMultiplier(-1)\" type=\"button\"",
        "                                        class=\"w-9 h-9 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700\">&minus;</button>",
        "                                    <input id=\"inv-kit-mult\" type=\"number\" min=\"0.25\" max=\"100\" step=\"0.25\" value=\"1\"",
        "                                        class=\"border rounded-lg px-3 py-2 w-20 text-center focus:ring-2 focus:ring-blue-500 focus:outline-none\"",
        "                                        onchange=\"RAI.loadKitPreview()\">",
        "                                    <button onclick=\"RAI.bumpKitMultiplier(1)\" type=\"button\"",
        "                                        class=\"w-9 h-9 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700\">+</button>",
        "                                </div>",
        "                            </div>",
        "                            <div class=\"flex-1 min-w-[180px]\">",
        "                                <label class=\"block text-xs font-medium text-gray-500 mb-1\">Note (optional)</label>",
        "                                <input id=\"inv-kit-note\" type=\"text\" placeholder=\"Anything unusual about this job\"",
        "                                    class=\"border rounded-lg px-3 py-2 w-full focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                            </div>",
        "                        </div>",
        "",
        "                        <div id=\"inv-kit-warning\" class=\"hidden mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-800\"></div>",
        "                        <div id=\"inv-kit-result\" class=\"hidden mb-4 p-3 rounded-lg text-sm\" role=\"status\" aria-live=\"polite\"></div>",
        "",
        "                        <div class=\"overflow-x-auto\">",
        "                            <table class=\"w-full text-sm\">",
        "                                <thead class=\"text-left text-gray-500 border-b\">",
        "                                    <tr>",
        "                                        <th class=\"py-2 pr-3\">Item</th>",
        "                                        <th class=\"py-2 pr-3 text-right\">Qty</th>",
        "                                        <th class=\"py-2 pr-3 text-right\">On hand</th>",
        "                                        <th class=\"py-2 pr-3 text-right\">Cost</th>",
        "                                        <th class=\"py-2 pr-3 text-center\">Use</th>",
        "                                    </tr>",
        "                                </thead>",
        "                                <tbody id=\"inv-kit-lines\"></tbody>",
        "                            </table>",
        "                        </div>",
        "",
        "                        <div class=\"flex flex-wrap items-center justify-between gap-3 mt-4 pt-4 border-t\">",
        "                            <p class=\"text-sm text-gray-600\">",
        "                                Total <span id=\"inv-kit-total\" class=\"font-semibold text-gray-900\">$0.00</span>",
        "                            </p>",
        "                            <button id=\"inv-kit-commit\" onclick=\"RAI.consumeKit()\" disabled",
        "                                class=\"px-5 py-2.5 rounded-lg bg-blue-600 text-white font-medium hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed\">",
        "                                <i class=\"fas fa-check mr-1\"></i> Expense to job",
        "                            </button>",
        "                        </div>",
        "                    </div>",
        "",
        "                    <div id=\"inv-kit-recent\" class=\"mt-4\"></div>",
        "                </div>",
        "",
        "                <!-- ---------- HISTORY VIEW ---------- -->",
        "                <div id=\"inv-view-history\" class=\"hidden\">",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4 mb-4 flex flex-wrap gap-3\">",
        "                        <select id=\"inv-hist-type\" onchange=\"RAI.loadInvHistory()\"",
        "                            class=\"border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                            <option value=\"\">All movements</option>",
        "                            <option value=\"consume\">Used</option>",
        "                            <option value=\"receive\">Received</option>",
        "                            <option value=\"count\">Counted</option>",
        "                            <option value=\"adjust\">Adjusted</option>",
        "                        </select>",
        "                        <button onclick=\"RAI.loadInvHistory()\" class=\"px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700\">",
        "                            <i class=\"fas fa-rotate mr-1\"></i> Refresh",
        "                        </button>",
        "                        <button onclick=\"RAI.exportInvHistory()\" class=\"px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700\">",
        "                            <i class=\"fas fa-file-csv mr-1\"></i> Export CSV",
        "                        </button>",
        "                    </div>",
        "                    <div class=\"bg-white rounded-xl shadow-sm overflow-hidden\">",
        "                        <div class=\"overflow-x-auto\">",
        "                            <table class=\"w-full text-sm\">",
        "                                <thead class=\"bg-gray-50 text-gray-500 text-xs uppercase tracking-wide\">",
        "                                    <tr>",
        "                                        <th class=\"text-left px-4 py-3\">When</th>",
        "                                        <th class=\"text-left px-4 py-3\">Item</th>",
        "                                        <th class=\"text-left px-4 py-3\">Movement</th>",
        "                                        <th class=\"text-right px-4 py-3\">Change</th>",
        "                                        <th class=\"text-right px-4 py-3\">On hand after</th>",
        "                                        <th class=\"text-left px-4 py-3\">By</th>",
        "                                        <th class=\"text-left px-4 py-3\">Job / reason</th>",
        "                                    </tr>",
        "                                </thead>",
        "                                <tbody id=\"inv-hist-body\" class=\"divide-y\"></tbody>",
        "                            </table>",
        "                        </div>",
        "                    </div>",
        "                </div>",
        "                <!-- ---------- COUNT VIEW (phase 4) ---------- -->",
        "                <div id=\"inv-view-count\" class=\"hidden\">",
        "                    <div id=\"inv-count-empty\" class=\"bg-white rounded-xl shadow-sm p-8 text-center\">",
        "                        <i class=\"fas fa-clipboard-check text-4xl text-gray-300 mb-3\"></i>",
        "                        <div class=\"text-gray-700 font-medium mb-1\">No count in progress</div>",
        "                        <p class=\"text-sm text-gray-500 max-w-md mx-auto mb-5\">",
        "                            Counting is a session: scan the shelf at your own pace, then review the",
        "                            differences before anything changes. Nothing moves until you commit.",
        "                        </p>",
        "                        <div class=\"flex flex-wrap gap-2 justify-center items-center\">",
        "                            <select id=\"inv-count-scope\" onchange=\"RAI.onCountScopeChange()\"",
        "                                class=\"border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                                <option value=\"all\">Everything at this location</option>",
        "                                <option value=\"brand\">One manufacturer</option>",
        "                                <option value=\"line\">One PPG paint line (e.g. Envirobase)</option>",
        "                                <option value=\"category\">One category</option>",
        "                                <option value=\"bin\">One bin / shelf</option>",
        "                            </select>",
        "                            <select id=\"inv-count-scope-pick\" aria-label=\"Which one to count\"",
        "                                class=\"hidden border rounded-lg px-3 py-2 max-w-full focus:ring-2 focus:ring-blue-500 focus:outline-none\"></select>",
        "                            <input id=\"inv-count-scope-value\" type=\"text\" maxlength=\"80\" placeholder=\"Bin / shelf\"",
        "                                class=\"hidden border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                            <button onclick=\"RAI.startCount()\"",
        "                                class=\"px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium\">",
        "                                <i class=\"fas fa-play mr-1\"></i> Start count",
        "                            </button>",
        "                        </div>",
        "                    </div>",
        "",
        "                    <div id=\"inv-count-active\" class=\"hidden\">",
        "                        <div class=\"bg-white rounded-xl shadow-sm p-4 mb-4\">",
        "                            <div class=\"flex flex-wrap items-center gap-3 mb-3\">",
        "                                <div>",
        "                                    <div class=\"font-semibold text-gray-800\" id=\"inv-count-name\">Count</div>",
        "                                    <div class=\"text-xs text-gray-500\" id=\"inv-count-meta\"></div>",
        "                                </div>",
        "                                <div class=\"ml-auto flex gap-4 text-sm\">",
        "                                    <div class=\"text-center\">",
        "                                        <div class=\"text-xs uppercase tracking-wide text-gray-400\">Counted</div>",
        "                                        <div class=\"text-xl font-bold text-gray-800\" id=\"inv-count-lines\">0</div>",
        "                                    </div>",
        "                                    <div class=\"text-center\">",
        "                                        <div class=\"text-xs uppercase tracking-wide text-gray-400\">Differences</div>",
        "                                        <div class=\"text-xl font-bold text-amber-600\" id=\"inv-count-variances\">0</div>",
        "                                    </div>",
        "                                </div>",
        "                            </div>",
        "                            <div class=\"flex flex-wrap gap-2\">",
        "                                <div class=\"relative flex-1 min-w-[14rem]\">",
        "                                    <i class=\"fas fa-barcode absolute left-3 top-1/2 -translate-y-1/2 text-gray-400\"></i>",
        "                                    <input id=\"inv-count-scan\" type=\"text\" autocomplete=\"off\"",
        "                                        placeholder=\"Scan the item you are counting\"",
        "                                        class=\"w-full border-2 border-blue-200 rounded-lg pl-10 pr-3 py-2.5 focus:border-blue-500 focus:outline-none\"",
        "                                        onkeydown=\"if(event.key==='Enter'){event.preventDefault();RAI.countScan(this.value);}\">",
        "                                </div>",
        "                                <input id=\"inv-count-qty\" type=\"number\" step=\"any\" min=\"0\" inputmode=\"decimal\" placeholder=\"Qty\" aria-label=\"Quantity (optional)\" title=\"Leave empty: each scan adds 1. Or type the whole count, then scan.\"",
        "                                    class=\"w-28 border rounded-lg px-3 py-2.5 text-center focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                                <button onclick=\"RAI.toggleCamera('count')\" type=\"button\"",
        "                                    class=\"px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white\">",
        "                                    <i class=\"fas fa-camera\"></i>",
        "                                </button>",
        "                            </div>",
        "",
        "                            <!-- Camera viewport -- this view's own; the Scan tab's camera lives in a",
        "                                 different, hidden section while Count is open, so it cannot be reused here. -->",
        "                            <div id=\"inv-count-camera-wrap\" class=\"hidden mt-4\">",
        "                                <div class=\"relative bg-black rounded-lg overflow-hidden max-w-md mx-auto aspect-square sm:aspect-[4/3]\">",
        "                                    <video id=\"inv-count-video\" playsinline muted autoplay class=\"absolute inset-0 w-full h-full object-cover\"></video>",
        "                                    <div id=\"inv-count-camera-box\" class=\"absolute left-[10%] right-[10%] top-[15%] bottom-[15%] border-[3px] border-green-400 rounded-xl pointer-events-none shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]\"></div>",
        "                                    <div id=\"inv-count-camera-flash\" class=\"absolute inset-0 bg-white opacity-0 pointer-events-none\"></div>",
        "                                </div>",
        "                                <p id=\"inv-count-camera-hint\" class=\"text-center text-xs text-gray-500 mt-2\">",
        "                                    Fill the green box with the barcode (sideways is fine). Each scan adds 1.",
        "                                </p>",
        "                            </div>",
        "                            <div id=\"inv-count-feedback\" class=\"mt-3\"></div>",
        "                        </div>",
        "",
        "                        <div class=\"bg-white rounded-xl shadow-sm overflow-hidden mb-4\">",
        "                            <div class=\"overflow-x-auto\">",
        "                                <table class=\"w-full text-sm\">",
        "                                    <thead class=\"bg-gray-50 text-gray-500 text-xs uppercase tracking-wide\">",
        "                                        <tr>",
        "                                            <th class=\"text-left px-3 sm:px-4 py-3\">Item</th>",
        "                                            <th class=\"text-right px-4 py-3 hidden sm:table-cell\">System</th>",
        "                                            <th class=\"text-right px-2 sm:px-4 py-3\">Counted</th>",
        "                                            <th class=\"text-right px-4 py-3 hidden sm:table-cell\">Difference</th>",
        "                                            <th class=\"text-left px-4 py-3 hidden sm:table-cell\">By</th>",
        "                                            <th class=\"px-4 py-3 hidden sm:table-cell\"><span class=\"sr-only\">Remove</span></th>",
        "                                        </tr>",
        "                                    </thead>",
        "                                    <tbody id=\"inv-count-body\" class=\"divide-y\"></tbody>",
        "                                </table>",
        "                            </div>",
        "                        </div>",
        "",
        "                        <div class=\"bg-white rounded-xl shadow-sm p-4 flex flex-wrap gap-2 justify-end\">",
        "                            <button onclick=\"RAI.cancelCount()\"",
        "                                class=\"px-4 py-2 rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-100\">",
        "                                Cancel count",
        "                            </button>",
        "                            <button onclick=\"RAI.commitCount()\"",
        "                                class=\"px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium\">",
        "                                <i class=\"fas fa-check mr-1\"></i> Commit and adjust stock",
        "                            </button>",
        "                        </div>",
        "                    </div>",
        "                </div>",
        "",
        "                <!-- ---------- TRANSFER VIEW (phase 4, ship/receive) ---------- -->",
        "                <div id=\"inv-view-transfer\" class=\"hidden\">",
        "                    <div class=\"flex items-center gap-1 mb-4 border-b\">",
        "                        <button onclick=\"RAI.showTransferMode('ship')\" data-trmode=\"ship\"",
        "                            class=\"tr-mode-btn px-4 py-2 -mb-px border-b-2 font-medium text-sm\">",
        "                            <i class=\"fas fa-truck-loading mr-1\"></i> Ship",
        "                        </button>",
        "                        <button onclick=\"RAI.showTransferMode('receive')\" data-trmode=\"receive\"",
        "                            class=\"tr-mode-btn px-4 py-2 -mb-px border-b-2 font-medium text-sm\">",
        "                            <i class=\"fas fa-dolly mr-1\"></i> Receive",
        "                            <span id=\"inv-rcv-badge\" class=\"hidden ml-1 bg-amber-100 text-amber-800 text-xs font-semibold rounded-full px-2 py-0.5\"></span>",
        "                        </button>",
        "                    </div>",
        "",
        "                    <!-- ---- SHIP: leaves the source, parks the shipment in transit ---- -->",
        "                    <div id=\"inv-tr-ship-panel\">",
        "                        <div class=\"bg-white rounded-xl shadow-sm p-5 mb-4\">",
        "                            <h3 class=\"font-semibold text-gray-800 mb-1\">Ship stock to another shop</h3>",
        "                            <p class=\"text-sm text-gray-500 mb-4\">",
        "                                Shipping only removes it from the source. It stays <strong>in transit</strong> — with",
        "                                the driver below — until someone at the destination receives it, so everyone can see",
        "                                where it actually is.",
        "                            </p>",
        "                            <div class=\"grid md:grid-cols-3 gap-3 mb-4\">",
        "                                <div>",
        "                                    <label class=\"block text-xs uppercase tracking-wide text-gray-400 mb-1\">From</label>",
        "                                    <select id=\"inv-tr-from\" onchange=\"RAI.onTransferLocationChange()\"",
        "                                        class=\"w-full border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\"></select>",
        "                                </div>",
        "                                <div>",
        "                                    <label class=\"block text-xs uppercase tracking-wide text-gray-400 mb-1\">To</label>",
        "                                    <select id=\"inv-tr-to\" onchange=\"RAI.onTransferLocationChange()\"",
        "                                        class=\"w-full border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\"></select>",
        "                                </div>",
        "                                <div>",
        "                                    <label class=\"block text-xs uppercase tracking-wide text-gray-400 mb-1\">Driver — who's responsible in transit</label>",
        "                                    <div class=\"flex gap-1\">",
        "                                        <select id=\"inv-tr-driver\"",
        "                                            class=\"w-full border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\"></select>",
        "                                        <button onclick=\"RAI.addDriverPrompt()\" type=\"button\" title=\"Add a new driver\"",
        "                                            class=\"shrink-0 w-10 h-10 rounded-lg border border-gray-300 text-gray-500 hover:bg-gray-100\">+</button>",
        "                                    </div>",
        "                                </div>",
        "                            </div>",
        "                            <div class=\"flex flex-wrap items-center gap-3 mb-3\">",
        "                                <span id=\"inv-tr-hint\" class=\"text-sm text-gray-500\">",
        "                                    Each scan adds one. Scan it again to add another, or type the quantity on the line.",
        "                                </span>",
        "                                <input id=\"inv-tr-reason\" type=\"text\" maxlength=\"200\" placeholder=\"Reason (optional)\"",
        "                                    class=\"border rounded-lg px-3 py-1.5 text-sm flex-1 min-w-[12rem] focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                            </div>",
        "                            <div class=\"relative\">",
        "                                <i class=\"fas fa-barcode absolute left-3 top-1/2 -translate-y-1/2 text-gray-400\"></i>",
        "                                <input id=\"inv-tr-scan\" type=\"text\" autocomplete=\"off\"",
        "                                    placeholder=\"Scan a barcode or type a part number, then press Enter\"",
        "                                    class=\"w-full border-2 border-blue-200 rounded-lg pl-10 pr-3 py-3 text-lg focus:border-blue-500 focus:outline-none\"",
        "                                    onkeydown=\"if(event.key==='Enter'){event.preventDefault();RAI.transferScan(this.value);}\">",
        "                            </div>",
        "                            <p class=\"text-xs text-gray-400 mt-2\">",
        "                                A USB or Bluetooth scanner works anywhere on this page — no need to click the box first.",
        "                            </p>",
        "                            <div id=\"inv-tr-result\" class=\"mt-3\"></div>",
        "                        </div>",
        "",
        "                        <!-- Staged. Nothing moves until Ship. -->",
        "                        <div class=\"bg-white rounded-xl shadow-sm overflow-hidden mb-4\">",
        "                            <div class=\"px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2\">",
        "                                <div>",
        "                                    <h3 class=\"font-semibold text-gray-700\">Ready to ship <span id=\"inv-tr-basket-count\" class=\"text-gray-400 font-normal\"></span></h3>",
        "                                    <p class=\"text-xs text-gray-400\">Nothing is written until you ship it.</p>",
        "                                </div>",
        "                                <div class=\"flex items-center gap-2\">",
        "                                    <button onclick=\"RAI.clearTransferBasket()\" class=\"text-sm text-gray-400 hover:text-gray-600 px-3 py-2\">Clear</button>",
        "                                    <button onclick=\"RAI.commitTransferBasket()\" id=\"inv-tr-basket-post\" disabled",
        "                                        class=\"bg-green-600 hover:bg-green-700 text-white px-5 py-2 rounded-lg text-sm font-semibold disabled:opacity-40\">",
        "                                        <i class=\"fas fa-truck mr-1\"></i> Ship",
        "                                    </button>",
        "                                </div>",
        "                            </div>",
        "                            <div id=\"inv-tr-basket-list\" class=\"divide-y max-h-96 overflow-y-auto\">",
        "                                <div class=\"px-5 py-8 text-center text-gray-400 text-sm\">Nothing scanned yet.</div>",
        "                            </div>",
        "                        </div>",
        "                    </div>",
        "",
        "                    <!-- ---- RECEIVE: closes out a shipment headed to this shop ---- -->",
        "                    <div id=\"inv-tr-receive-panel\" class=\"hidden\">",
        "                        <div class=\"bg-white rounded-xl shadow-sm p-5 mb-4\">",
        "                            <h3 class=\"font-semibold text-gray-800 mb-1\">Receive stock arriving here</h3>",
        "                            <p class=\"text-sm text-gray-500 mb-4\">",
        "                                Scan a box as it comes off the truck. If what actually arrives doesn't match what",
        "                                was shipped, it's still received — just flagged as a discrepancy for someone to review.",
        "                            </p>",
        "                            <div class=\"relative\">",
        "                                <i class=\"fas fa-barcode absolute left-3 top-1/2 -translate-y-1/2 text-gray-400\"></i>",
        "                                <input id=\"inv-rcv-scan\" type=\"text\" autocomplete=\"off\"",
        "                                    placeholder=\"Scan a barcode or type a part number, then press Enter\"",
        "                                    class=\"w-full border-2 border-blue-200 rounded-lg pl-10 pr-3 py-3 text-lg focus:border-blue-500 focus:outline-none\"",
        "                                    onkeydown=\"if(event.key==='Enter'){event.preventDefault();RAI.receiveScan(this.value);}\">",
        "                            </div>",
        "                            <div id=\"inv-rcv-result\" class=\"mt-3\"></div>",
        "                        </div>",
        "",
        "                        <div class=\"bg-white rounded-xl shadow-sm overflow-hidden mb-4\">",
        "                            <div class=\"px-5 py-3 border-b font-semibold text-gray-700\">Pending — in transit to here</div>",
        "                            <div id=\"inv-rcv-pending-list\" class=\"divide-y\">",
        "                                <div class=\"px-5 py-8 text-center text-gray-400 text-sm\">Nothing incoming.</div>",
        "                            </div>",
        "                        </div>",
        "",
        "                        <!-- Staged. Nothing lands here until Receive. -->",
        "                        <div class=\"bg-white rounded-xl shadow-sm overflow-hidden mb-4\">",
        "                            <div class=\"px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2\">",
        "                                <div>",
        "                                    <h3 class=\"font-semibold text-gray-700\">Ready to receive <span id=\"inv-rcv-basket-count\" class=\"text-gray-400 font-normal\"></span></h3>",
        "                                    <p class=\"text-xs text-gray-400\">Nothing is credited until you receive it.</p>",
        "                                </div>",
        "                                <div class=\"flex items-center gap-2\">",
        "                                    <button onclick=\"RAI.clearReceiveBasket()\" class=\"text-sm text-gray-400 hover:text-gray-600 px-3 py-2\">Clear</button>",
        "                                    <button onclick=\"RAI.commitReceiveBasket()\" id=\"inv-rcv-basket-post\" disabled",
        "                                        class=\"bg-green-600 hover:bg-green-700 text-white px-5 py-2 rounded-lg text-sm font-semibold disabled:opacity-40\">",
        "                                        <i class=\"fas fa-check mr-1\"></i> Receive",
        "                                    </button>",
        "                                </div>",
        "                            </div>",
        "                            <div id=\"inv-rcv-basket-list\" class=\"divide-y max-h-96 overflow-y-auto\">",
        "                                <div class=\"px-5 py-8 text-center text-gray-400 text-sm\">Nothing scanned yet.</div>",
        "                            </div>",
        "                        </div>",
        "                    </div>",
        "",
        "                    <div class=\"bg-white rounded-xl shadow-sm overflow-hidden\">",
        "                        <div class=\"px-5 py-3 border-b flex items-center justify-between gap-2\">",
        "                            <span class=\"font-semibold text-gray-700\">Recent transfers</span>",
        "                            <select id=\"inv-tr-history-filter\" onchange=\"RAI.loadTransfers()\"",
        "                                class=\"border rounded-lg px-2 py-1 text-xs focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                                <option value=\"\">All statuses</option>",
        "                                <option value=\"in_transit\">In transit</option>",
        "                                <option value=\"received\">Received</option>",
        "                                <option value=\"cancelled\">Cancelled</option>",
        "                            </select>",
        "                        </div>",
        "                        <div class=\"overflow-x-auto\">",
        "                            <table class=\"w-full text-sm\">",
        "                                <thead class=\"bg-gray-50 text-gray-500 text-xs uppercase tracking-wide\">",
        "                                    <tr>",
        "                                        <th class=\"text-left px-4 py-3\">When</th>",
        "                                        <th class=\"text-left px-4 py-3\">Item</th>",
        "                                        <th class=\"text-right px-4 py-3\">Qty</th>",
        "                                        <th class=\"text-left px-4 py-3\">From</th>",
        "                                        <th class=\"text-left px-4 py-3\">To</th>",
        "                                        <th class=\"text-left px-4 py-3\">Driver</th>",
        "                                        <th class=\"text-left px-4 py-3\">Status</th>",
        "                                        <th class=\"text-left px-4 py-3\">By</th>",
        "                                    </tr>",
        "                                </thead>",
        "                                <tbody id=\"inv-tr-body\" class=\"divide-y\"></tbody>",
        "                            </table>",
        "                        </div>",
        "                    </div>",
        "                </div>",
        "",
        "                <!-- ---------- ANALYTICS VIEW (phase 5) ---------- -->",
        "                <div id=\"inv-view-analytics\" class=\"hidden\">",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-4 mb-4 flex flex-wrap gap-3 items-center\">",
        "                        <select id=\"inv-an-period\" onchange=\"RAI.loadAnalytics()\"",
        "                            class=\"border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none\">",
        "                            <option value=\"last_30\">Last 30 days</option>",
        "                            <option value=\"this_month\">This month</option>",
        "                            <option value=\"last_month\">Last month</option>",
        "                            <option value=\"this_quarter\">This quarter</option>",
        "                            <option value=\"this_year\">This year</option>",
        "                            <option value=\"last_year\">Last year</option>",
        "                            <option value=\"all\">All time</option>",
        "                        </select>",
        "                        <label class=\"flex items-center gap-2 text-sm text-gray-600\">",
        "                            <input id=\"inv-an-allshops\" type=\"checkbox\" onchange=\"RAI.loadAnalytics()\"",
        "                                class=\"rounded border-gray-300\">",
        "                            All shops",
        "                        </label>",
        "                        <span id=\"inv-an-label\" class=\"text-sm text-gray-400\"></span>",
        "                        <div class=\"ml-auto flex gap-2\">",
        "                            <button onclick=\"RAI.exportAnalytics('product')\"",
        "                                class=\"px-3 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm\">",
        "                                <i class=\"fas fa-file-csv mr-1\"></i> By item",
        "                            </button>",
        "                            <button onclick=\"RAI.exportAnalytics('job')\"",
        "                                class=\"px-3 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm\">",
        "                                <i class=\"fas fa-file-csv mr-1\"></i> By job",
        "                            </button>",
        "                        </div>",
        "                    </div>",
        "",
        "                    <div class=\"grid grid-cols-2 md:grid-cols-4 gap-3 mb-4\">",
        "                        <div class=\"bg-white rounded-xl shadow-sm p-4\">",
        "                            <div class=\"text-xs uppercase tracking-wide text-gray-400\">Materials used</div>",
        "                            <div id=\"inv-an-value\" class=\"text-2xl font-bold text-gray-800\">\u2014</div>",
        "                        </div>",
        "                        <div class=\"bg-white rounded-xl shadow-sm p-4\">",
        "                            <div class=\"text-xs uppercase tracking-wide text-gray-400\">Units</div>",
        "                            <div id=\"inv-an-units\" class=\"text-2xl font-bold text-gray-800\">\u2014</div>",
        "                        </div>",
        "                        <div class=\"bg-white rounded-xl shadow-sm p-4\">",
        "                            <div class=\"text-xs uppercase tracking-wide text-gray-400\">Jobs</div>",
        "                            <div id=\"inv-an-jobs\" class=\"text-2xl font-bold text-gray-800\">\u2014</div>",
        "                        </div>",
        "                        <div class=\"bg-white rounded-xl shadow-sm p-4\">",
        "                            <div class=\"text-xs uppercase tracking-wide text-gray-400\">Avg per job</div>",
        "                            <div id=\"inv-an-perjob\" class=\"text-2xl font-bold text-gray-800\">\u2014</div>",
        "                        </div>",
        "                    </div>",
        "",
        "                    <div class=\"bg-white rounded-xl shadow-sm p-5 mb-4\">",
        "                        <h3 class=\"font-semibold text-gray-700 mb-3\">Daily consumption</h3>",
        "                        <div id=\"inv-an-chart\" class=\"w-full overflow-x-auto\"></div>",
        "                    </div>",
        "",
        "                    <div class=\"grid lg:grid-cols-2 gap-4\">",
        "                        <div class=\"bg-white rounded-xl shadow-sm overflow-hidden\">",
        "                            <div class=\"px-5 py-3 border-b font-semibold text-gray-700\">Top items by value used</div>",
        "                            <div class=\"overflow-x-auto\">",
        "                                <table class=\"w-full text-sm\">",
        "                                    <thead class=\"bg-gray-50 text-gray-500 text-xs uppercase tracking-wide\">",
        "                                        <tr>",
        "                                            <th class=\"text-left px-4 py-2\">Item</th>",
        "                                            <th class=\"text-right px-4 py-2\">Units</th>",
        "                                            <th class=\"text-right px-4 py-2\">Value</th>",
        "                                        </tr>",
        "                                    </thead>",
        "                                    <tbody id=\"inv-an-products\" class=\"divide-y\"></tbody>",
        "                                </table>",
        "                            </div>",
        "                        </div>",
        "                        <div class=\"bg-white rounded-xl shadow-sm overflow-hidden\">",
        "                            <div class=\"px-5 py-3 border-b font-semibold text-gray-700\">Materials by job / RO</div>",
        "                            <div class=\"overflow-x-auto\">",
        "                                <table class=\"w-full text-sm\">",
        "                                    <thead class=\"bg-gray-50 text-gray-500 text-xs uppercase tracking-wide\">",
        "                                        <tr>",
        "                                            <th class=\"text-left px-4 py-2\">Job</th>",
        "                                            <th class=\"text-right px-4 py-2\">Items</th>",
        "                                            <th class=\"text-right px-4 py-2\">Value</th>",
        "                                            <th class=\"text-left px-4 py-2\">Last used</th>",
        "                                        </tr>",
        "                                    </thead>",
        "                                    <tbody id=\"inv-an-jobs-body\" class=\"divide-y\"></tbody>",
        "                                </table>",
        "                            </div>",
        "                        </div>",
        "                    </div>",
        "                </div>",
        "            </section>"
    ].join('\n');('\n');

    // ============================================================
    // INVENTORY MODULE
    //
    // Optional per company. Everything below is inert until
    // RAI.initInventory() finds settings.inventory.enabled on the company.
    //
    // Two scan inputs sit behind one RAI.submitScan():
    //   1. keyboard-wedge scanners (USB / Bluetooth) — detected by typing speed
    //   2. the phone camera — native BarcodeDetector, with the ZXing reader as the
    //      fallback iOS requires
    // ============================================================

    const inv = RAI.state = {
        enabled: false,
        settings: null,
        view: 'scan',
        mode: 'consume',
        session: [],
        basket: [],
        trBasket: [],
        trActiveProductId: null,
        trMode: 'ship',
        drivers: [],
        rcvPending: [],
        rcvBasket: [],
        stock: [],
        replenishment: [],
        camera: { on: false, target: 'scan', stream: null, detector: null, raf: null, timer: null, zxing: null, lastCode: '', lastAt: 0 },
        busy: false
    };

    /**
     * Called by store.html once it has confirmed the company has the module
     * switched on. Injects the tab markup, wires the scanners, reports back.
     */
    RAI.init = function (ctx) {
        if (RAI.ready) return true;
        RAI.ctx = ctx;
        inv.settings = ctx.settings || {};
        inv.enabled = true;

        const host = ctx.mount || document.querySelector('main');
        if (!host) return false;
        const holder = document.createElement('div');
        holder.innerHTML = RAI.markup;
        while (holder.firstChild) host.appendChild(holder.firstChild);
        // After the markup is in the page, so the distributor's name reaches it.
        if (typeof applyDistLabels === 'function') applyDistLabels();

        const actorEl = document.getElementById('inv-actor');
        if (actorEl) {
            try { actorEl.value = localStorage.getItem('chc_inv_actor') || ''; } catch (e) { /* private mode */ }
        }
        const locEl = document.getElementById('inv-location-name');
        const loc = ctx.getLocation();
        if (locEl && loc) locEl.textContent = loc.name;

        RAI.mountDeliveries();
        RAI.mountScanIssues();
        RAI.applyFeatureSwitches();
        RAI.setScanMode('consume');
        RAI.restoreBasket();
        RAI.showInvView('scan');
        RAI.installWedgeListener();
        RAI.installPwa();
        RAI.loadInvSummary();

        RAI.ready = true;
        return true;
    };


    // ============================================================
    // DELIVERIES -- receive what is on the truck against a CHC order
    //
    // Count what arrives line by line. Anything damaged is recorded but never
    // added to stock. If the rest is not coming today, close the delivery short
    // and exactly what was outstanding is kept on file. Server side:
    // routes/inventory-receiving.js.
    // ============================================================
    RAI.DELIVERIES_MARKUP = [
        '<div id="inv-view-receive" class="hidden">',
        '  <div class="bg-white rounded-xl shadow-sm p-4 mb-4 flex flex-wrap items-center gap-3">',
        '    <p class="text-sm text-gray-600 flex-1 min-w-[14rem]">Count what arrives against your <span class="dist-short">distributor</span> order. Damaged units are recorded but never added to stock, and anything missing stays on file when you close the delivery.</p>',
        '    <button type="button" onclick="RAI.loadDeliveries()" class="px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700"><i class="fas fa-rotate mr-1"></i> Refresh</button>',
        '  </div>',
        '  <div id="inv-dlv-list"></div>',
        '  <div id="inv-dlv-detail" class="hidden"></div>',
        '  <div id="inv-dlv-exceptions" class="mt-4"></div>',
        '</div>'
    ].join('\n');

    RAI.mountDeliveries = function () {
        if (document.getElementById('inv-view-receive')) return;
        const anchor = document.getElementById('inv-view-replen');
        if (!anchor) return;
        const holder = document.createElement('div');
        holder.innerHTML = RAI.DELIVERIES_MARKUP;
        anchor.parentNode.insertBefore(holder.firstElementChild, anchor);
        if (typeof applyDistLabels === 'function') applyDistLabels();

        // The tab button sits between Reorder and Kits.
        const kitsBtn = document.querySelector('.inv-view-btn[data-invview="kits"]');
        if (kitsBtn && !document.querySelector('.inv-view-btn[data-invview="receive"]')) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn';
            b.dataset.invview = 'receive';
            b.setAttribute('onclick', "RAI.showInvView('receive')");
            b.innerHTML = '<i class="fas fa-truck-ramp-box mr-1"></i> Deliveries';
            kitsBtn.parentNode.insertBefore(b, kitsBtn);
        }
    };

    // ============================================================
    // SCAN ISSUES
    //
    // A scan that finds no item is kept on the server with a reason (missing
    // barcode, not in the catalogue, ...), so nothing that was on the shelf is
    // lost and it can be put right straight afterwards. Every screen shows the
    // latest ones in a tray at the top, where the person can say how many there
    // were and what the item is; the Scan issues tab lists them all.
    // Server side: utils/scan-exceptions.js, routes/scan-exceptions-store.js.
    // ============================================================
    inv.issueTray = [];

    /** The lookup URL every scanning screen uses, tagged with where the scan came from. */
    RAI.lookupUrl = function (code, context, opts) {
        opts = opts || {};
        const q = new URLSearchParams({
            code: String(code || ''),
            location_id: opts.location || RAI.invLocationId(),
            context: context || 'scan'
        });
        const actor = RAI.invActor();
        if (actor) q.set('actor', actor);
        if (opts.ref) q.set('context_ref', String(opts.ref));
        if (opts.intended) q.set('intended', opts.intended);
        if (opts.qty !== undefined && opts.qty !== null && opts.qty !== '') q.set('qty', String(opts.qty));
        return `/store/${RAI.ctx.slug}/inventory/lookup?${q.toString()}`;
    };

    /**
     * Put a failed scan's issue in the tray. Returns a short sentence the
     * calling screen can add to its own message ('' when nothing was kept).
     */
    RAI.noteScanIssue = function (found, plain) {
        const ex = found && found.exception;
        if (!ex || !ex.id) return '';
        // On CHC's master but not this shop's list: the tray offers "Add to my list".
        if (found.master_offer) ex.master_offer = found.master_offer;
        inv.issueTray = [ex, ...inv.issueTray.filter(i => i.id !== ex.id)].slice(0, 5);
        RAI.renderIssueTray();
        RAI.refreshIssueBadge();
        const msg = ex.master_offer
            ? ` It is on the master list as ${ex.master_offer.sku}: add it to your list below.`
            : ` Saved to Scan issues (${ex.reason_label}).`;
        return plain ? msg : RAI.esc(msg);
    };

    RAI.mountScanIssues = function () {
        if (document.getElementById('inv-view-issues')) return;
        const anchor = document.getElementById('inv-view-scan');
        if (!anchor) return;
        const tray = document.createElement('div');
        tray.id = 'inv-issue-tray';
        tray.className = 'hidden mb-4 space-y-2';
        tray.setAttribute('aria-live', 'polite');
        anchor.parentNode.insertBefore(tray, anchor);

        const view = document.createElement('div');
        view.id = 'inv-view-issues';
        view.className = 'hidden';
        view.innerHTML = `
          <div class="bg-white rounded-xl shadow-sm p-4 mb-4 flex flex-wrap items-center gap-3">
            <p class="text-sm text-gray-600 flex-1 min-w-[14rem]">Scans that did not find an item, kept so nothing on the shelf is lost.
              Say how many there were and what each one is; <span class="dist-short">your distributor</span> attaches the barcode or adds the item,
              and the quantity is posted to stock when they do. Dismiss anything that was just a mis-scan.</p>
            <select id="inv-issues-status" class="border rounded-lg px-3 py-2 text-sm" onchange="RAI.loadScanIssues()">
              <option value="open">Open</option><option value="resolved">Put right</option><option value="dismissed">Dismissed</option><option value="all">All</option>
            </select>
            <button type="button" onclick="RAI.loadScanIssues()" class="px-4 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm"><i class="fas fa-rotate mr-1"></i> Refresh</button>
          </div>
          <details id="inv-issues-terms" class="bg-white rounded-xl shadow-sm px-4 py-3 mb-4 text-sm">
            <summary class="cursor-pointer font-semibold text-gray-700">What the reasons mean</summary>
            <dl id="inv-issues-terms-list" class="mt-3 space-y-2 text-gray-600"></dl>
          </details>
          <div id="inv-issues-list"></div>`;
        anchor.parentNode.appendChild(view);

        const histBtn = document.querySelector('.inv-view-btn[data-invview="history"]');
        if (histBtn && !document.querySelector('.inv-view-btn[data-invview="issues"]')) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'px-3 py-1.5 rounded-lg hover:bg-gray-100 inv-view-btn relative';
            b.dataset.invview = 'issues';
            b.setAttribute('onclick', "RAI.showInvView('issues')");
            b.innerHTML = '<i class="fas fa-triangle-exclamation mr-1"></i> Scan issues'
                + '<span id="inv-issues-badge" class="hidden absolute -top-1 -right-1 bg-red-600 text-white text-xs rounded-full min-w-[1.25rem] h-5 px-1 items-center justify-center">0</span>';
            histBtn.parentNode.insertBefore(b, histBtn.nextSibling);
        }
        if (typeof applyDistLabels === 'function') applyDistLabels();
        RAI.refreshIssueBadge();
    };

    RAI.refreshIssueBadge = async function () {
        const badge = document.getElementById('inv-issues-badge');
        if (!badge) return;
        try {
            const r = await RAI.api(`/store/${RAI.ctx.slug}/inventory/scan-exceptions?status=open&location_id=${RAI.invLocationId()}`);
            if (!r.ok) return;
            const d = await r.json();
            const n = (d.counts && d.counts.open) || 0;
            badge.textContent = n > 99 ? '99+' : String(n);
            badge.classList.toggle('hidden', n === 0);
            badge.classList.toggle('flex', n > 0);
        } catch (e) { /* the badge is a convenience */ }
    };

    RAI.issueEditor = function (ex, where) {
        const id = RAI.esc(ex.id);
        return `
          <div class="flex flex-wrap items-end gap-2 mt-2">
            <label class="text-xs text-gray-600">How many
              <input id="inv-iq-${where}-${id}" type="number" min="0.001" step="any" value="${RAI.esc(ex.qty)}" class="block border rounded-lg px-2 py-1.5 text-sm w-24">
            </label>
            <label class="text-xs text-gray-600 flex-1 min-w-[12rem]">What is it? (name on the package)
              <input id="inv-in-${where}-${id}" type="text" maxlength="300" value="${RAI.esc(ex.note || '')}" placeholder="e.g. Norton P400 discs, box of 50" class="block w-full border rounded-lg px-2 py-1.5 text-sm">
            </label>
            <button type="button" onclick="RAI.saveScanIssue('${id}', '${where}')" class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">Save</button>
            <span id="inv-is-${where}-${id}" class="text-xs text-gray-500"></span>
          </div>`;
    };

    RAI.renderIssueTray = function () {
        const tray = document.getElementById('inv-issue-tray');
        if (!tray) return;
        if (!inv.issueTray.length) { tray.classList.add('hidden'); tray.innerHTML = ''; return; }
        tray.classList.remove('hidden');
        tray.innerHTML = inv.issueTray.map(ex => `
          <div class="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3">
            <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span class="text-amber-800 font-semibold"><i class="fas fa-triangle-exclamation mr-1"></i>${RAI.esc(ex.reason_label)}</span>
              <code class="text-sm text-gray-800">${RAI.esc(ex.code)}</code>
              ${ex.attempts > 1 ? `<span class="text-xs text-gray-500">scanned ${ex.attempts} times</span>` : ''}
              <span class="text-xs text-gray-500">Saved to <button type="button" class="underline" onclick="RAI.showInvView('issues')">Scan issues</button></span>
              <button type="button" onclick="RAI.dropFromTray('${RAI.esc(ex.id)}')" class="ml-auto text-gray-400 hover:text-gray-600 text-sm" aria-label="Hide">✕</button>
            </div>
            ${ex.master_offer ? '' : `<p class="text-xs text-gray-600 mt-1">${RAI.esc(ex.reason_help)}${ex.suggested_label ? ` Looks like <b>${RAI.esc(ex.suggested_label)}</b>.` : ''}</p>`}
            ${RAI.masterOfferHtml(ex, 't')}
            ${ex.master_offer ? `<span id="inv-is-t-${RAI.esc(ex.id)}" class="block text-xs text-red-700 mt-1"></span>` : RAI.issueEditor(ex, 't')}
          </div>`).join('');
    };

    /** A short note that fades on its own (never blocks scanning the way an alert would). */
    RAI.toast = function (text) {
        let el = document.getElementById('rai-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'rai-toast';
            el.setAttribute('role', 'status');
            el.className = 'fixed left-1/2 -translate-x-1/2 bottom-6 z-[80] max-w-[90vw] rounded-xl bg-green-700 text-white text-sm font-semibold px-4 py-3 shadow-lg';
            document.body.appendChild(el);
        }
        el.textContent = text;
        el.style.display = 'block';
        clearTimeout(RAI._toastT);
        RAI._toastT = setTimeout(() => { el.style.display = 'none'; }, 4500);
    };

    /** "On the master list: <item> — $price. [Add to my list]" for a scan that is not on this shop's list. */
    RAI.masterOfferHtml = function (ex, where) {
        const o = ex && ex.status !== 'resolved' && ex.master_offer;
        if (!o) return '';
        const id = RAI.esc(ex.id);
        const price = o.price != null ? '$' + Number(o.price).toFixed(2) : 'price on request';
        return `
          <div class="mt-2 flex flex-wrap items-center gap-3 rounded-lg bg-white border border-blue-200 px-3 py-2">
            <span class="text-sm text-gray-800 flex-1 min-w-[12rem]"><i class="fas fa-book-open text-blue-600 mr-1"></i>On ${RAI.esc(RAI.dist())}’s master list:
              <b>${RAI.esc(o.sku)}</b> ${RAI.esc(o.name)}${o.brand ? ' · ' + RAI.esc(o.brand) : ''} · <b>${RAI.esc(price)}</b></span>
            <button type="button" id="inv-add-${where}-${id}" onclick="RAI.addFromMaster('${id}', '${where}')"
              class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"><i class="fas fa-plus mr-1"></i>Add to my list</button>
          </div>`;
    };

    RAI.addFromMaster = async function (id, where) {
        const btn = document.getElementById(`inv-add-${where}-${id}`);
        const msg = document.getElementById(`inv-is-${where}-${id}`);
        if (btn) { btn.disabled = true; btn.textContent = 'Adding…'; }
        try {
            const r = await RAI.api(`/store/${RAI.ctx.slug}/inventory/scan-exceptions/${encodeURIComponent(id)}/add`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ actor_label: RAI.invActor() })
            });
            const d = await r.json();
            if (!r.ok) {
                if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-plus mr-1"></i>Add to my list'; }
                if (msg) msg.textContent = d.error || 'Could not add it.'; else alert(d.error || 'Could not add it.');
                return;
            }
            inv.issueTray = inv.issueTray.filter(i => i.id !== id);
            RAI.renderIssueTray();
            RAI.refreshIssueBadge();
            if (document.getElementById('inv-view-issues') && !document.getElementById('inv-view-issues').classList.contains('hidden')) RAI.loadScanIssues();
            RAI.toast(d.message);
        } catch (e) {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-plus mr-1"></i>Add to my list'; }
            if (msg) msg.textContent = 'Could not reach the server.';
        }
    };

    RAI.dropFromTray = function (id) {
        inv.issueTray = inv.issueTray.filter(i => i.id !== id);
        RAI.renderIssueTray();
    };

    RAI.saveScanIssue = async function (id, where) {
        const q = document.getElementById(`inv-iq-${where}-${id}`);
        const n = document.getElementById(`inv-in-${where}-${id}`);
        const msg = document.getElementById(`inv-is-${where}-${id}`);
        const qty = Number(q && q.value);
        if (!Number.isFinite(qty) || qty <= 0) { if (msg) msg.textContent = 'Enter a quantity above zero.'; return; }
        try {
            const r = await RAI.api(`/store/${RAI.ctx.slug}/inventory/scan-exceptions/${encodeURIComponent(id)}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ qty, note: n ? n.value : '' })
            });
            const d = await r.json();
            if (!r.ok) { if (msg) msg.textContent = d.error || 'Could not save.'; return; }
            inv.issueTray = inv.issueTray.map(i => i.id === id ? d.issue : i);
            if (msg) msg.textContent = 'Saved.';
        } catch (e) { if (msg) msg.textContent = 'Could not reach the server.'; }
    };

    RAI.dismissScanIssue = async function (id) {
        if (!confirm('Dismiss this scan? Use this for a mis-scan or something that is not stock.')) return;
        try {
            const r = await RAI.api(`/store/${RAI.ctx.slug}/inventory/scan-exceptions/${encodeURIComponent(id)}/dismiss`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ actor_label: RAI.invActor() })
            });
            const d = await r.json();
            if (!r.ok) { alert(d.error || 'Could not dismiss that.'); return; }
            RAI.dropFromTray(id);
            RAI.loadScanIssues();
            RAI.refreshIssueBadge();
        } catch (e) { alert('Could not reach the server.'); }
    };

    RAI.loadScanIssues = async function () {
        const list = document.getElementById('inv-issues-list');
        if (!list) return;
        const status = (document.getElementById('inv-issues-status') || {}).value || 'open';
        list.innerHTML = '<div class="bg-white rounded-xl shadow-sm p-8 text-center text-gray-400">Loading…</div>';
        try {
            const r = await RAI.api(`/store/${RAI.ctx.slug}/inventory/scan-exceptions?status=${encodeURIComponent(status)}&location_id=${RAI.invLocationId()}`);
            const d = await r.json();
            if (!r.ok) throw new Error(d.error);
            if (d.installed === false) {
                list.innerHTML = '<div class="bg-white rounded-xl shadow-sm p-8 text-center text-gray-500">Scan issues are not switched on yet.</div>';
                return;
            }
            const terms = document.getElementById('inv-issues-terms-list');
            if (terms && d.reasons && !terms.childElementCount) {
                terms.innerHTML = Object.values(d.reasons).map(r =>
                    `<div><dt class="font-semibold text-gray-800">${RAI.esc(r.label)}</dt><dd>${RAI.esc(r.help)} ${RAI.esc(r.shop || '')}</dd></div>`).join('')
                    + '<div><dt class="font-semibold text-gray-800">Open, Put right, Dismissed</dt><dd>Open is waiting to be put right. Put right means the item was fixed and the quantity posted to stock. Dismissed means a mis-scan; nothing changed.</dd></div>';
            }
            const rows = d.issues || [];
            if (!rows.length) {
                list.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-10 text-center">
                    <i class="fas fa-circle-check text-4xl text-green-500 mb-3"></i>
                    <div class="text-gray-600">${status === 'open' ? 'No open scan issues at this location.' : 'Nothing here.'}</div></div>`;
                return;
            }
            const when = t => t ? new Date(t).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
            const stateChip = ex => ex.status === 'open'
                ? '<span class="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">Open</span>'
                : ex.status === 'resolved'
                    ? '<span class="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-800">Put right</span>'
                    : '<span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">Dismissed</span>';
            list.innerHTML = '<div class="bg-white rounded-xl shadow-sm divide-y">' + rows.map(ex => `
              <div class="p-4">
                <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  ${stateChip(ex)}
                  <span class="font-semibold text-gray-800">${RAI.esc(ex.reason_label)}</span>
                  <code class="text-sm">${RAI.esc(ex.code)}</code>
                  <span class="text-xs text-gray-500">${RAI.esc(ex.context_label)} · ${RAI.esc(when(ex.last_seen_at))}${ex.actor_label ? ' · ' + RAI.esc(ex.actor_label) : ''}${ex.attempts > 1 ? ` · scanned ${ex.attempts} times` : ''}</span>
                  ${ex.status === 'open' ? `<button type="button" onclick="RAI.dismissScanIssue('${RAI.esc(ex.id)}')" class="ml-auto text-sm text-gray-500 hover:text-red-600">Dismiss</button>` : ''}
                </div>
                ${ex.suggested_label && !ex.master_offer ? `<p class="text-xs text-gray-600 mt-1">Looks like <b>${RAI.esc(ex.suggested_label)}</b>.</p>` : ''}
                ${ex.status === 'open' ? RAI.masterOfferHtml(ex, 'l') : ''}
                ${ex.status === 'open' ? RAI.issueEditor(ex, 'l')
                  : `<p class="text-sm text-gray-600 mt-1">${RAI.esc(Number(ex.qty))} × ${RAI.esc(ex.note || 'no description')}${ex.resolved_by_label ? ' · ' + RAI.esc(ex.resolved_by_label) : ''}${ex.resolved_at ? ' · ' + RAI.esc(when(ex.resolved_at)) : ''}</p>`}
              </div>`).join('') + '</div>';
        } catch (e) {
            list.innerHTML = '<div class="bg-white rounded-xl shadow-sm p-8 text-center text-red-600">Could not load scan issues.</div>';
        }
    };

    /** Parts of Inventory the account has switched off are hidden; absent = on. */
    RAI.featureOn = function (name) {
        const f = inv.settings && inv.settings.features;
        return !(f && f[name] === false);
    };

    RAI.applyFeatureSwitches = function () {
        const hide = (view, feature) => {
            if (RAI.featureOn(feature)) return;
            document.querySelectorAll(`.inv-view-btn[data-invview="${view}"]`).forEach(b => b.classList.add('hidden'));
            RAI.VIEWS = RAI.VIEWS.filter(v => v !== view);
            const el = document.getElementById(`inv-view-${view}`);
            if (el) el.remove();
        };
        hide('receive', 'receiving');
        hide('count', 'counts');
        hide('transfer', 'transfers');
        hide('analytics', 'analytics');
        const lbl = document.getElementById('inv-labels-btn');
        if (lbl && !RAI.featureOn('labels')) lbl.classList.add('hidden');
    };

    RAI.loadDeliveries = async function () {
        const list = document.getElementById('inv-dlv-list');
        if (!list) return;
        list.innerHTML = '<div class="bg-white rounded-xl shadow-sm p-8 text-center text-gray-400">Loading…</div>';
        document.getElementById('inv-dlv-detail').classList.add('hidden');
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/receiving/orders?location_id=${RAI.invLocationId()}`);
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error);
            inv.deliveries = data.orders || [];
            if (!inv.deliveries.length) {
                list.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-10 text-center">
                    <i class="fas fa-truck text-4xl text-gray-300 mb-3"></i>
                    <div class="text-gray-600">No deliveries are expected right now.</div>
                    <div class="text-sm text-gray-400 mt-1">Orders appear here once ${RAI.esc(RAI.dist())} is processing them.</div></div>`;
            } else {
                list.innerHTML = '<div class="bg-white rounded-xl shadow-sm divide-y">' + inv.deliveries.map(o => {
                    const done = o.fully_received || o.closed_short;
                    const chip = o.closed_short
                        ? '<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">Closed short</span>'
                        : o.fully_received
                            ? '<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-green-100 text-green-700">All received</span>'
                            : `<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-700">${o.received_total} of ${o.ordered_total}</span>`;
                    return `<div class="px-5 py-3 flex flex-wrap items-center gap-3">
                        <div class="flex-1 min-w-[10rem]">
                            <div class="font-semibold text-gray-800">${RAI.esc(o.order_number || 'Order')}</div>
                            <div class="text-xs text-gray-500">${o.po_number ? 'PO ' + RAI.esc(o.po_number) + ' · ' : ''}${new Date(o.created_at).toLocaleDateString()} · ${o.line_count} line(s)</div>
                        </div>
                        ${chip}
                        <button type="button" onclick="RAI.openDelivery('${RAI.esc(o.id)}')"
                            class="px-4 py-2 rounded-lg text-sm font-semibold ${done ? 'bg-gray-100 text-gray-700 hover:bg-gray-200' : 'bg-blue-600 text-white hover:bg-blue-700'}">
                            ${done ? 'View' : 'Receive'}</button></div>`;
                }).join('') + '</div>';
            }
        } catch (err) {
            list.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-8 text-center text-red-500">${RAI.esc(err.message || 'Failed to load deliveries.')}</div>`;
        }
        RAI.loadDeliveryExceptions();
    };

    RAI.openDelivery = async function (orderId) {
        const box = document.getElementById('inv-dlv-detail');
        box.classList.remove('hidden');
        box.innerHTML = '<div class="bg-white rounded-xl shadow-sm p-8 text-center text-gray-400 mt-4">Loading…</div>';
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/receiving/orders/${encodeURIComponent(orderId)}`);
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error);
            inv.delivery = data;
            inv.deliveryExtras = [];
            RAI.renderDelivery();
        } catch (err) {
            box.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-6 text-center text-red-500 mt-4">${RAI.esc(err.message || 'Failed to open that delivery.')}</div>`;
        }
    };

    RAI.renderDelivery = function () {
        const box = document.getElementById('inv-dlv-detail');
        const d = inv.delivery;
        if (!d) return;
        const open = d.receivable;
        const rows = d.lines.map((l, i) => `<tr>
            <td class="px-4 py-3"><div class="font-medium text-gray-800">${RAI.esc(l.name || '')}</div><div class="text-xs text-gray-500">${RAI.esc(l.sku || '')}</div></td>
            <td class="px-4 py-3 text-right">${RAI.formatQty(l.quantity_ordered)}</td>
            <td class="px-4 py-3 text-right">${RAI.formatQty(l.quantity_received)}${l.damaged ? `<div class="text-xs text-red-600">${RAI.formatQty(l.damaged)} damaged</div>` : ''}</td>
            <td class="px-4 py-3 text-right font-semibold ${l.remaining ? 'text-amber-700' : 'text-green-700'}">${RAI.formatQty(l.remaining)}</td>
            ${open ? `<td class="px-4 py-3 text-right"><input type="number" min="0" step="1" id="inv-dlv-q-${i}" placeholder="0" class="w-20 border rounded px-2 py-1 text-right"></td>
            <td class="px-4 py-3 text-right"><input type="number" min="0" step="1" id="inv-dlv-d-${i}" placeholder="0" class="w-20 border border-red-200 rounded px-2 py-1 text-right"></td>` : ''}
        </tr>`).join('');
        const extras = (inv.deliveryExtras || []).map((x, i) => `<tr class="bg-amber-50">
            <td class="px-4 py-3"><div class="font-medium text-gray-800">${RAI.esc(x.name || '')}</div><div class="text-xs text-amber-700">Not on this order · ${RAI.esc(x.sku || '')}</div></td>
            <td class="px-4 py-3 text-right" colspan="3"></td>
            <td class="px-4 py-3 text-right"><input type="number" min="0" step="1" id="inv-dlv-xq-${i}" value="${x.qty}" class="w-20 border rounded px-2 py-1 text-right"></td>
            <td class="px-4 py-3 text-right"><input type="number" min="0" step="1" id="inv-dlv-xd-${i}" placeholder="0" class="w-20 border border-red-200 rounded px-2 py-1 text-right"></td></tr>`).join('');
        const closure = d.closure ? `<div class="mb-3 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-3 text-sm">
            Closed short by ${RAI.esc(d.closure.closed_by || '')} on ${new Date(d.closure.created_at).toLocaleDateString()}.
            ${d.closure.note ? '“' + RAI.esc(d.closure.note) + '”' : ''}</div>` : '';
        box.innerHTML = `<div class="bg-white rounded-xl shadow-sm mt-4 overflow-hidden">
            <div class="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2">
                <div class="font-semibold text-gray-800">${RAI.esc(d.order.order_number || 'Order')} ${d.order.po_number ? '· PO ' + RAI.esc(d.order.po_number) : ''}</div>
                <button type="button" onclick="document.getElementById('inv-dlv-detail').classList.add('hidden')" class="text-sm text-gray-400 hover:text-gray-600">Close</button>
            </div>
            <div class="p-5">
                ${closure}
                ${open ? `<div class="relative mb-3"><i class="fas fa-barcode absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"></i>
                    <input id="inv-dlv-scan" type="text" autocomplete="off" placeholder="Scan an item to add one to this delivery, then press Enter"
                        class="w-full border-2 border-blue-200 rounded-lg pl-10 pr-3 py-3 focus:border-blue-500 focus:outline-none"
                        onkeydown="if(event.key==='Enter'){event.preventDefault();RAI.deliveryScan(this.value);this.value='';}"></div>` : ''}
                <div class="overflow-x-auto"><table class="w-full text-sm">
                    <thead class="bg-gray-50 text-gray-500 text-xs uppercase tracking-wide"><tr>
                        <th class="text-left px-4 py-3">Item</th><th class="text-right px-4 py-3">Ordered</th><th class="text-right px-4 py-3">Received</th><th class="text-right px-4 py-3">Still owed</th>
                        ${open ? '<th class="text-right px-4 py-3">Arrived OK</th><th class="text-right px-4 py-3 text-red-600">Damaged</th>' : ''}
                    </tr></thead><tbody class="divide-y">${rows}${extras}</tbody></table></div>
                <div id="inv-dlv-msg" class="mt-3"></div>
                ${open ? `<div class="mt-4 flex flex-wrap items-center gap-3">
                    <input id="inv-dlv-note" type="text" maxlength="300" placeholder="Note (optional) — e.g. box crushed, driver left early" class="flex-1 min-w-[14rem] border rounded-lg px-3 py-2 text-sm">
                    <button type="button" onclick="RAI.postDelivery()" class="bg-green-600 hover:bg-green-700 text-white px-5 py-2 rounded-lg text-sm font-semibold"><i class="fas fa-check mr-1"></i> Post what arrived</button>
                    <button type="button" onclick="RAI.closeDelivery()" class="bg-white border border-amber-400 text-amber-800 hover:bg-amber-50 px-4 py-2 rounded-lg text-sm font-semibold">Rest isn’t coming — close delivery</button>
                </div>` : ''}
            </div></div>`;
        const sc = document.getElementById('inv-dlv-scan');
        if (sc && !RAI.isTouchDevice()) sc.focus();
    };

    RAI.deliveryMsg = function (html, tone) {
        const el = document.getElementById('inv-dlv-msg');
        if (!el) return;
        const c = tone === 'bad' ? 'bg-red-50 border-red-200 text-red-700' : tone === 'good' ? 'bg-green-50 border-green-200 text-green-700' : 'bg-blue-50 border-blue-200 text-blue-800';
        el.innerHTML = `<div class="border rounded-lg p-3 text-sm ${c}">${html}</div>`;
    };

    /** A scan adds one to the matching line, or lists the item as "not on this order". */
    RAI.deliveryScan = async function (code) {
        code = String(code || '').trim();
        const d = inv.delivery;
        if (!code || !d || !d.receivable) return;
        try {
            const resp = await RAI.api(RAI.lookupUrl(code, 'delivery', { ref: d.order_id || d.id }));
            const data = await resp.json();
            if (resp.status === 300) { RAI.deliveryMsg('That barcode matches more than one item. Type the part number instead.', 'bad'); RAI.beep(true); return; }
            if (!resp.ok) { RAI.deliveryMsg(RAI.esc(data.error || 'No item matches that code.') + RAI.noteScanIssue(data), 'bad'); RAI.beep(true); return; }
            const p = data.product;
            const idx = d.lines.findIndex(l => l.product_id === p.id);
            if (idx >= 0) {
                const el = document.getElementById(`inv-dlv-q-${idx}`);
                if (el) el.value = (Number(el.value) || 0) + 1;
                RAI.deliveryMsg(`+1 ${RAI.esc(p.name)}`, 'good');
            } else {
                const keep = RAI.snapshotDeliveryInputs();
                const ex = inv.deliveryExtras.find(x => x.product_id === p.id);
                if (ex) { ex.qty += 1; } else { inv.deliveryExtras.push({ product_id: p.id, name: p.name, sku: p.sku, qty: 1 }); }
                RAI.renderDelivery();
                RAI.restoreDeliveryInputs(keep);
                RAI.deliveryMsg(`${RAI.esc(p.name)} is not on this order. It will be recorded as an extra item.`, 'info');
            }
            RAI.beep(false);
        } catch (err) {
            RAI.deliveryMsg('Could not reach the server. Check the connection and scan again.', 'bad');
        }
    };

    /** Typed quantities, so a redraw for an extra item does not wipe what was entered. */
    RAI.snapshotDeliveryInputs = function () {
        const d = inv.delivery; if (!d) return null;
        const keep = { q: [], d: [], xd: [] };
        d.lines.forEach((l, i) => {
            keep.q[i] = (document.getElementById(`inv-dlv-q-${i}`) || {}).value || '';
            keep.d[i] = (document.getElementById(`inv-dlv-d-${i}`) || {}).value || '';
        });
        (inv.deliveryExtras || []).forEach((x, i) => {
            const q = document.getElementById(`inv-dlv-xq-${i}`); if (q) x.qty = Number(q.value) || 0;
            keep.xd[i] = (document.getElementById(`inv-dlv-xd-${i}`) || {}).value || '';
        });
        keep.note = (document.getElementById('inv-dlv-note') || {}).value || '';
        return keep;
    };

    RAI.restoreDeliveryInputs = function (keep) {
        if (!keep || !inv.delivery) return;
        inv.delivery.lines.forEach((l, i) => {
            const q = document.getElementById(`inv-dlv-q-${i}`); if (q) q.value = keep.q[i];
            const dm = document.getElementById(`inv-dlv-d-${i}`); if (dm) dm.value = keep.d[i];
        });
        (inv.deliveryExtras || []).forEach((x, i) => {
            const dm = document.getElementById(`inv-dlv-xd-${i}`); if (dm && keep.xd[i]) dm.value = keep.xd[i];
        });
        const n = document.getElementById('inv-dlv-note'); if (n) n.value = keep.note || '';
    };

    RAI.postDelivery = async function () {
        const d = inv.delivery;
        if (!d) return;
        const actor = RAI.invActor();
        if (!actor) { RAI.deliveryMsg('Enter your name at the top first, so the receipt shows who received it.', 'bad'); return; }
        const note = (document.getElementById('inv-dlv-note') || {}).value || '';
        const receipts = [];
        d.lines.forEach((l, i) => {
            const ok = Number((document.getElementById(`inv-dlv-q-${i}`) || {}).value) || 0;
            const bad = Number((document.getElementById(`inv-dlv-d-${i}`) || {}).value) || 0;
            if (ok > 0) receipts.push({ product_id: l.product_id, quantity: ok });
            if (bad > 0) receipts.push({ product_id: l.product_id, quantity: bad, damaged: true, note });
        });
        (inv.deliveryExtras || []).forEach((x, i) => {
            const ok = Number((document.getElementById(`inv-dlv-xq-${i}`) || {}).value) || 0;
            const bad = Number((document.getElementById(`inv-dlv-xd-${i}`) || {}).value) || 0;
            if (ok > 0) receipts.push({ product_id: x.product_id, quantity: ok });
            if (bad > 0) receipts.push({ product_id: x.product_id, quantity: bad, damaged: true, note });
        });
        if (!receipts.length) { RAI.deliveryMsg('Enter how many arrived (or arrived damaged) on at least one line.', 'bad'); return; }
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/receiving/orders/${encodeURIComponent(d.order.id)}/lines`, {
                method: 'POST',
                body: JSON.stringify({ location_id: RAI.invLocationId(), actor_label: actor, receipts })
            });
            const data = await resp.json();
            if (!resp.ok && !data.results) throw new Error(data.error);
            const failed = (data.results || []).filter(r => !r.ok);
            const over = (data.results || []).filter(r => r.over_received);
            await RAI.openDelivery(d.order.id);
            RAI.loadInvSummary();
            RAI.loadDeliveryExceptions();
            let html = `${data.applied} line(s) recorded.`;
            if (over.length) html += ` ${over.length} line(s) are now over what was ordered — worth a second look.`;
            if (failed.length) html += ` ${failed.length} line(s) failed: ${failed.map(f => RAI.esc(f.error || 'error')).join('; ')}.`;
            RAI.deliveryMsg(html, failed.length ? 'bad' : 'good');
        } catch (err) {
            RAI.deliveryMsg(RAI.esc(err.message || 'Could not record that delivery.'), 'bad');
        }
    };

    RAI.closeDelivery = async function () {
        const d = inv.delivery;
        if (!d) return;
        const actor = RAI.invActor();
        if (!actor) { RAI.deliveryMsg('Enter your name at the top first.', 'bad'); return; }
        const outstanding = d.lines.filter(l => l.remaining > 0).length;
        if (!confirm(outstanding
            ? `Close this delivery with ${outstanding} line(s) still outstanding? What is owed will be kept on file and nothing more can be received against it.`
            : 'Close this delivery? Everything arrived.')) return;
        const note = (document.getElementById('inv-dlv-note') || {}).value || '';
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/receiving/orders/${encodeURIComponent(d.order.id)}/close`, {
                method: 'POST',
                body: JSON.stringify({ location_id: RAI.invLocationId(), actor_label: actor, note })
            });
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error);
            await RAI.openDelivery(d.order.id);
            RAI.loadDeliveries();
            RAI.deliveryMsg(RAI.esc(data.message), 'good');
        } catch (err) {
            RAI.deliveryMsg(RAI.esc(err.message || 'Could not close that delivery.'), 'bad');
        }
    };

    RAI.loadDeliveryExceptions = async function () {
        const el = document.getElementById('inv-dlv-exceptions');
        if (!el) return;
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/receiving/exceptions?location_id=${RAI.invLocationId()}&days=90`);
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error);
            if (!data.exceptions.length) { el.innerHTML = ''; return; }
            const label = { damaged: ['Damaged', 'bg-red-100 text-red-700'], short: ['Short', 'bg-amber-100 text-amber-800'], not_ordered: ['Not ordered', 'bg-blue-100 text-blue-700'] };
            el.innerHTML = `<div class="bg-white rounded-xl shadow-sm overflow-hidden">
                <div class="px-5 py-3 border-b font-semibold text-gray-700">Delivery problems — last 90 days</div>
                <div class="divide-y max-h-96 overflow-y-auto">${data.exceptions.slice(0, 100).map(x => {
                    const [t, c] = label[x.type] || [x.type, 'bg-gray-100 text-gray-700'];
                    return `<div class="px-5 py-3 flex flex-wrap items-center gap-3 text-sm">
                        <span class="px-2 py-0.5 rounded-full text-xs font-semibold ${c}">${t}</span>
                        <span class="flex-1 min-w-[10rem]"><span class="font-medium text-gray-800">${RAI.esc(x.name || x.sku || '')}</span> <span class="text-gray-400">× ${RAI.formatQty(x.quantity)}</span>
                        ${x.note ? `<div class="text-xs text-gray-500">${RAI.esc(x.note)}</div>` : ''}</span>
                        <span class="text-xs text-gray-400">${RAI.esc(x.by || '')} · ${new Date(x.at).toLocaleDateString()}</span></div>`;
                }).join('')}</div></div>`;
        } catch (err) { el.innerHTML = ''; }
    };

    // ------------------------------------------------------------
    // PRINT SHELF LABELS (the shop prints its own barcode cards)
    // ------------------------------------------------------------
    RAI.printLabels = async function (format) {
        const q = new URLSearchParams({ location_id: RAI.invLocationId(), format: format || 'shelf', limit: '500' });
        const status = (document.getElementById('inv-stock-status') || {}).value;
        if (status) q.set('status', status);
        // The sheet is a page, but the session token travels in a header rather
        // than a cookie, so fetch it here and open the result.
        const win = window.open('', '_blank');
        try {
            // An item with no barcode would print a provisional code that nothing
            // recognises. Give every stocked item without one a code first, so
            // whatever is stuck to the shelf scans.
            await RAI.api(`/store/${RAI.ctx.slug}/inventory/labels/generate`, {
                method: 'POST',
                body: JSON.stringify({ all_uncoded: true, location_id: RAI.invLocationId(), actor_label: RAI.invActor() })
            });
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/labels/sheet?${q.toString()}`);
            const html = await resp.text();
            if (!win) { alert('Allow pop-ups for this site, then press Print labels again.'); return; }
            win.document.open(); win.document.write(html); win.document.close();
        } catch (err) {
            if (win) win.close();
            alert('Could not build the label sheet. Check the connection and try again.');
        }
    };

    /** The console switched to the Inventory tab. */
    RAI.show = function () {
        RAI.loadInvSummary();
        RAI.showInvView(inv.view || 'scan');
    };

    /** The console left the tab, or logged out. */
    RAI.teardown = function () {
        if (inv.camera.on) RAI.stopCamera();
    };

    RAI.saveActor = function () {
        const el = document.getElementById('inv-actor');
        if (!el) return;
        try { localStorage.setItem('chc_inv_actor', el.value.trim()); } catch (e) { /* private mode */ }
    }

    RAI.invActor = function () {
        const el = document.getElementById('inv-actor');
        return el ? el.value.trim() : '';
    }

    RAI.invLocationId = function () {
        return RAI.ctx.getLocation() ? RAI.ctx.getLocation().id : '';
    }

    // ------------------------------------------------------------
    // VIEW SWITCHING
    // ------------------------------------------------------------
    RAI.VIEWS = ['scan', 'stock', 'replen', 'receive', 'kits', 'count', 'transfer', 'analytics', 'history', 'issues'];

    RAI.showInvView = function (view) {
        inv.view = view;
        RAI.VIEWS.forEach(v => {
            const el = document.getElementById(`inv-view-${v}`);
            if (el) el.classList.toggle('hidden', v !== view);
        });
        document.querySelectorAll('.inv-view-btn').forEach(b => {
            const on = b.dataset.invview === view;
            b.classList.toggle('bg-blue-50', on);
            b.classList.toggle('text-blue-700', on);
            b.classList.toggle('font-semibold', on);
        });

        // Each of Scan and Count has its own camera viewport (see the CAMERA
        // SCANNING section below) -- leaving the tab that actually opened the
        // camera has to stop it, even when moving to the *other* one of the
        // two, or the stream keeps running against a now-hidden video.
        if (inv.camera.on && view !== inv.camera.target) RAI.stopCamera();
        if (view === 'stock') RAI.loadInvStock();
        if (view === 'replen') RAI.loadReplenishment();
        if (view === 'receive') RAI.loadDeliveries();
        if (view === 'history') RAI.loadInvHistory();
        if (view === 'kits') RAI.loadKits();
        if (view === 'count') RAI.loadCount();
        if (view === 'transfer') RAI.showTransferMode(inv.trMode || 'ship');
        if (view === 'analytics') RAI.loadAnalytics();
        if (view === 'issues') RAI.loadScanIssues();
        if (view === 'scan') RAI.focusScanInput();
    }

    RAI.focusScanInput = function () {
        const el = document.getElementById('inv-scan-input');
        // Focusing on a phone pops the on-screen keyboard, which is unwelcome
        // when the operator is about to use the camera instead.
        if (el && !RAI.isTouchDevice()) el.focus();
    }

    RAI.isTouchDevice = function () {
        return window.matchMedia('(pointer: coarse)').matches;
    }

    RAI.setScanMode = function (mode) {
        // Switching mode with lines staged would silently change what they
        // mean — five scanned to use becoming five received is a stock error
        // nobody would spot. Post or clear first.
        if (inv.basket.length && mode !== inv.mode) {
            RAI.renderScanResult(`<div class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-4">
                Post or clear the ${inv.basket.length} item(s) on the list before switching.
                They were scanned to <b>${RAI.esc({ consume: 'use', receive: 'receive', count: 'count' }[inv.mode] || inv.mode)}</b>,
                and changing that now would record the wrong movement.</div>`);
            return;
        }
        inv.mode = mode;
        document.querySelectorAll('.scan-mode-btn').forEach(b => {
            const on = b.dataset.scanmode === mode;
            b.classList.toggle('bg-white', on);
            b.classList.toggle('shadow', on);
            b.classList.toggle('text-blue-700', on);
            b.classList.toggle('text-gray-500', !on);
        });
        const hint = document.getElementById('inv-scan-hint');
        if (hint) hint.textContent = mode === 'count'
            ? 'Each scan counts one. Scan again to count another, or type the number you counted on the line.'
            : 'Each scan adds one. Scan it again to add another, or type the quantity on the line.';
        RAI.renderBasket();
        const jobRef = document.getElementById('inv-job-ref');
        if (jobRef) jobRef.classList.toggle('hidden', mode !== 'consume');
    }

    // ------------------------------------------------------------
    // KEYBOARD-WEDGE SCANNERS
    //
    // Commodity USB / Bluetooth scanners present as a keyboard: they type the
    // digits fast and press Enter. Human typing is far slower, so the gap
    // between keystrokes tells the two apart without any driver or SDK.
    // ------------------------------------------------------------
    const WEDGE_MAX_GAP_MS = 45;      // scanners fire well under this
    const WEDGE_MIN_LENGTH = 4;
    let wedgeBuffer = '';
    let wedgeLastKeyAt = 0;
    let wedgeInstalled = false;

    RAI.installWedgeListener = function () {
        if (wedgeInstalled) return;
        wedgeInstalled = true;

        document.addEventListener('keydown', (e) => {
            if (!inv.enabled) return;
            // Only while the Inventory tab is the visible one.
            const section = document.getElementById('tab-inventory');
            if (!section || section.classList.contains('hidden')) return;

            // A wedge scanner just types into whatever has focus. On the Transfer
            // screen that target is inv-tr-scan, not inv-scan-input, and the
            // result belongs in the transfer basket, not the use/receive/count
            // one — same buffering, different destination.
            const inTransfer = inv.view === 'transfer';
            const scanInputId = inTransfer ? 'inv-tr-scan' : 'inv-scan-input';

            const target = e.target;
            const typingElsewhere = target && (target.tagName === 'TEXTAREA' ||
                (target.tagName === 'INPUT' && target.id !== scanInputId));
            if (typingElsewhere) return;

            const now = Date.now();
            const gap = now - wedgeLastKeyAt;
            wedgeLastKeyAt = now;

            if (e.key === 'Enter' || e.key === 'Tab') {
                if (wedgeBuffer.length >= WEDGE_MIN_LENGTH) {
                    e.preventDefault();
                    const code = wedgeBuffer;
                    wedgeBuffer = '';
                    if (inTransfer) RAI.transferScan(code); else RAI.submitScan(code);
                } else {
                    wedgeBuffer = '';
                }
                return;
            }

            if (e.key.length !== 1) return;          // modifiers, arrows, F-keys
            if (gap > WEDGE_MAX_GAP_MS) wedgeBuffer = '';
            wedgeBuffer += e.key;
        });
    }

    // ------------------------------------------------------------
    // CAMERA SCANNING
    //
    // Two buttons share this engine -- the Scan tab's own camera, and the
    // Count tab's -- and each has its OWN viewport (inv-camera-wrap / video /
    // hint / flash vs. inv-count-camera-wrap / ...): the two tabs are never
    // both visible at once, and a decode means something different in each
    // (a use/receive movement vs. a count line), so the elements and the
    // destination function both have to track which button was actually
    // pressed. inv.camera.target holds that for the lifetime of one camera
    // session; RAI.cameraIds() is the one place that turns it into element
    // ids, so every other function below stays target-agnostic.
    // ------------------------------------------------------------
    const CAMERA_FORMATS = ['upc_a', 'upc_e', 'ean_13', 'ean_8', 'code_128', 'code_39', 'qr_code', 'itf'];

    RAI.cameraIds = function (target) {
        return target === 'count'
            ? { wrap: 'inv-count-camera-wrap', hint: 'inv-count-camera-hint', video: 'inv-count-video',
                flash: 'inv-count-camera-flash', label: 'inv-count-camera-label', host: 'inv-count-html5-host', box: 'inv-count-camera-box' }
            : { wrap: 'inv-camera-wrap', hint: 'inv-camera-hint', video: 'inv-video',
                flash: 'inv-camera-flash', label: 'inv-camera-label', host: 'inv-html5-host', box: 'inv-camera-box' };
    }

    RAI.toggleCamera = async function (target) {
        // This is a direct tap, so it's the only moment iOS Safari will
        // cooperate on two things that only ever bite on a phone: a text
        // input's on-screen keyboard eating the whole camera view, and
        // WebAudio staying silent because it was never unlocked inside a
        // real user gesture. Both need handling here, before the camera
        // itself starts (which happens after an await, too late for iOS).
        if (document.activeElement && document.activeElement !== document.body
            && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }
        RAI.unlockAudio();
        if (inv.camera.on) { RAI.stopCamera(); return; }
        inv.camera.target = target === 'count' ? 'count' : 'scan';
        await RAI.startCamera();
    }

    RAI.startCamera = async function () {
        const ids = RAI.cameraIds(inv.camera.target);
        const wrap = document.getElementById(ids.wrap);
        const hint = document.getElementById(ids.hint);
        const video = document.getElementById(ids.video);
        if (!wrap || !video) return;

        if (!window.isSecureContext) {
            hint.textContent = 'Camera scanning needs a secure (https) connection.';
            wrap.classList.remove('hidden');
            return;
        }
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            hint.textContent = 'This browser cannot use the camera. Use a USB scanner or type the part number.';
            wrap.classList.remove('hidden');
            return;
        }

        wrap.classList.remove('hidden');
        hint.textContent = 'Starting camera…';
        RAI.setCameraLabel('Stop');
        // The keyboard (if it was still animating shut) and the address bar
        // both shrink the visible viewport on a phone; once the frame is in
        // the DOM, make sure it's actually the thing on screen.
        if (typeof wrap.scrollIntoView === 'function') {
            wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }

        try {
            // Rear camera at a real resolution: barcode bars are thin, and a
            // browser's default (often 640x480) cannot resolve them. 'ideal'
            // never fails; a laptop with only a front camera falls back.
            const highRes = { width: { ideal: 1920 }, height: { ideal: 1080 } };
            try {
                inv.camera.stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: { ideal: 'environment' }, ...highRes }, audio: false });
            } catch (first) {
                if (first && first.name === 'NotAllowedError') throw first;
                inv.camera.stream = await navigator.mediaDevices.getUserMedia({ video: highRes, audio: false });
            }
            video.srcObject = inv.camera.stream;
            await video.play();
            inv.camera.on = true;
            RAI.tryContinuousFocus(inv.camera.stream);

            // Chrome and Android have a built-in barcode reader; use it.
            if ('BarcodeDetector' in window) {
                try {
                    const supported = await window.BarcodeDetector.getSupportedFormats();
                    const formats = CAMERA_FORMATS.filter(f => supported.includes(f));
                    if (formats.length) {
                        inv.camera.detector = new window.BarcodeDetector({ formats });
                        hint.textContent = RAI.cameraHint();
                        RAI.detectLoop();
                        return;
                    }
                } catch (e) { /* fall through to the reader below */ }
            }

            // iPhone and iPad Safari have none: read frames ourselves with the
            // ZXing reader, served from this site (public/vendor). The video
            // and the box on screen stay ours, so turning the phone never
            // throws the picture or the box out of line.
            hint.textContent = 'Loading scanner…';
            try {
                const v = window.RAI_ASSET_VERSION && window.RAI_ASSET_VERSION.indexOf('__') !== 0 ? '?v=' + encodeURIComponent(window.RAI_ASSET_VERSION) : '';
                await RAI.loadScriptOnce('/vendor/zxing-library.min.js' + v);
            } catch (e) { /* handled just below */ }
            if (!inv.camera.on) return;   // Stop was tapped while it loaded
            if (!window.ZXing || !window.ZXing.MultiFormatReader) {
                hint.textContent = 'The scanner could not load. Use a USB scanner or type the part number.';
                RAI.stopCamera();
                return;
            }
            RAI.startZxing();
            hint.textContent = RAI.cameraHint();
        } catch (err) {
            console.error('[Inventory] camera error:', err);
            hint.textContent = err && err.name === 'NotAllowedError'
                ? 'Camera permission was declined. Allow camera access, or use a USB scanner.'
                : 'Could not start the camera. Use a USB scanner or type the part number.';
            RAI.stopCamera();
        }
    }

    RAI.cameraHint = function () {
        return inv.camera.target === 'count'
            ? 'Fill the green box with the barcode (sideways is fine). Each scan adds 1.'
            : 'Fill the green box with the barcode. Sideways is fine.';
    };

    /** Ask for continuous autofocus where the camera allows it (Android); iPhones focus on their own. */
    RAI.tryContinuousFocus = function (stream) {
        try {
            const track = stream && stream.getVideoTracks()[0];
            const caps = track && track.getCapabilities ? track.getCapabilities() : null;
            if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
                track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
            }
        } catch (e) { /* optional */ }
    };

    RAI.detectLoop = async function () {
        const video = document.getElementById(RAI.cameraIds(inv.camera.target).video);
        if (!inv.camera.on || !inv.camera.detector || !video) return;
        try {
            const found = await inv.camera.detector.detect(video);
            // Re-check after the await: a frame decoded just as Stop was
            // tapped must not be submitted, and must not schedule another.
            if (!inv.camera.on) return;
            if (found && found.length) RAI.onCameraCode(found[0].rawValue);
        } catch (e) { /* a dropped frame is not an error worth surfacing */ }
        if (inv.camera.on) inv.camera.raf = requestAnimationFrame(RAI.detectLoop);
    }

    /**
     * The part of the camera picture that is inside the green box on screen.
     * The video fills its frame with object-fit: cover, so the picture is
     * scaled up and its edges trimmed; this undoes that, whatever way the
     * phone is held. Returns { sx, sy, sw, sh } in camera pixels.
     */
    RAI.cameraCrop = function (video, box) {
        const vw = video.videoWidth, vh = video.videoHeight;
        const vr = video.getBoundingClientRect();
        if (!vw || !vh || !vr.width || !vr.height) return null;
        const scale = Math.max(vr.width / vw, vr.height / vh);   // object-fit: cover
        const shownW = vw * scale, shownH = vh * scale;
        const offX = (shownW - vr.width) / 2, offY = (shownH - vr.height) / 2;
        let bx = 0, by = 0, bw = vr.width, bh = vr.height;
        if (box) {
            const br = box.getBoundingClientRect();
            bx = br.left - vr.left; by = br.top - vr.top; bw = br.width; bh = br.height;
        }
        // A little margin around the box: a barcode held slightly outside it still reads.
        const pad = 0.08;
        bx -= bw * pad; by -= bh * pad; bw *= 1 + 2 * pad; bh *= 1 + 2 * pad;
        let sx = (bx + offX) / scale, sy = (by + offY) / scale, sw = bw / scale, sh = bh / scale;
        sx = Math.max(0, sx); sy = Math.max(0, sy);
        sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
        return sw > 20 && sh > 20 ? { sx: Math.round(sx), sy: Math.round(sy), sw: Math.round(sw), sh: Math.round(sh) } : null;
    };

    RAI.startZxing = function () {
        const Z = window.ZXing;
        const hints = new Map();
        const F = Z.BarcodeFormat;
        hints.set(Z.DecodeHintType.POSSIBLE_FORMATS,
            [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE].filter(x => x !== undefined));
        // Try harder: also reads a barcode printed sideways (as on paint tins)
        // by turning the picture a quarter turn when the first look finds nothing.
        hints.set(Z.DecodeHintType.TRY_HARDER, true);
        const reader = new Z.MultiFormatReader();
        reader.setHints(hints);
        inv.camera.zxing = { reader, canvas: document.createElement('canvas') };
        RAI.zxingTick();
    };

    RAI.zxingTick = function () {
        if (!inv.camera.on || !inv.camera.zxing) return;
        const ids = RAI.cameraIds(inv.camera.target);
        const video = document.getElementById(ids.video);
        const box = document.getElementById(ids.box);
        const started = performance.now();
        try {
            const crop = video && video.readyState >= 2 ? RAI.cameraCrop(video, box) : null;
            if (crop) {
                // Enough pixels for the bars, few enough to decode quickly on a phone.
                const k = Math.min(1, 1100 / Math.max(crop.sw, crop.sh));
                const c = inv.camera.zxing.canvas;
                c.width = Math.max(1, Math.round(crop.sw * k));
                c.height = Math.max(1, Math.round(crop.sh * k));
                const g = c.getContext('2d', { willReadFrequently: true });
                g.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, c.width, c.height);
                const Z = window.ZXing;
                const bitmap = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(c)));
                let result = null;
                try { result = inv.camera.zxing.reader.decodeWithState(bitmap); } catch (e) { result = null; }   // nothing in this frame
                if (result && inv.camera.on) RAI.onCameraCode(result.getText());
            }
        } catch (e) { /* a dropped frame is not an error worth surfacing */ }
        // Pace to the phone: a slow decode waits a little longer before the next.
        const spent = performance.now() - started;
        if (inv.camera.on) inv.camera.timer = setTimeout(RAI.zxingTick, Math.max(60, Math.min(250, spent)));
    };

    RAI.loadScriptOnce = function (src) {
        return new Promise((resolve, reject) => {
            if (document.querySelector(`script[src="${src}"]`)) return resolve();
            const s = document.createElement('script');
            s.src = src;
            s.onload = resolve;
            s.onerror = () => reject(new Error('script failed'));
            document.head.appendChild(s);
        });
    }

    /** Debounce repeated frames of the same barcode into one scan, then hand
     *  it to whichever screen's own scan handler opened this camera --
     *  countScan (each scan adds one; 2.5 s apart so one held barcode is not counted twice) for the Count tab,
     *  submitScan's use/receive basket otherwise. */
    RAI.onCameraCode = function (code) {
        const now = Date.now();
        if (code === inv.camera.lastCode && now - inv.camera.lastAt < 2500) return;
        inv.camera.lastCode = code;
        inv.camera.lastAt = now;
        RAI.beep();
        RAI.flashCameraBox();
        // iOS Safari has never implemented the Vibration API (it's a
        // WebKit/Apple limitation, not something a web page can work
        // around), so an iPhone gets no haptic buzz here whatever this
        // does — the beep and the flash are what carry "got it" there.
        if (navigator.vibrate) navigator.vibrate(40);
        if (inv.camera.target === 'count') RAI.countScan(code); else RAI.submitScan(code);
    }

    /** A quick white flash over the video, so a capture is obvious even with the sound off. */
    RAI.flashCameraBox = function () {
        const flash = document.getElementById(RAI.cameraIds(inv.camera.target).flash);
        if (!flash) return;
        flash.classList.remove('inv-capture-flash');
        void flash.offsetWidth; // restart the animation on back-to-back scans
        flash.classList.add('inv-capture-flash');
    }

    RAI.stopStreamOnly = function () {
        if (inv.camera.raf) { cancelAnimationFrame(inv.camera.raf); inv.camera.raf = null; }
        if (inv.camera.timer) { clearTimeout(inv.camera.timer); inv.camera.timer = null; }
        if (inv.camera.stream) {
            inv.camera.stream.getTracks().forEach(t => t.stop());
            inv.camera.stream = null;
        }
        const video = document.getElementById(RAI.cameraIds(inv.camera.target).video);
        if (video) video.srcObject = null;
    }

    RAI.stopCamera = function () {
        RAI.stopStreamOnly();
        inv.camera.detector = null;
        inv.camera.zxing = null;
        const ids = RAI.cameraIds(inv.camera.target);
        const host = document.getElementById(ids.host);
        if (host) host.classList.add('hidden');
        const video = document.getElementById(ids.video);
        if (video) video.classList.remove('hidden');
        const wrap = document.getElementById(ids.wrap);
        if (wrap) wrap.classList.add('hidden');
        inv.camera.on = false;
        RAI.setCameraLabel('Camera');
    }

    RAI.setCameraLabel = function (text) {
        const el = document.getElementById(RAI.cameraIds(inv.camera.target).label);
        if (el) el.textContent = text;
    }

    let audioCtx = null;

    /**
     * iOS Safari mutes any sound that wasn't started inside the JS call
     * stack of a real tap — by the time a barcode is decoded (async, off a
     * video frame callback) it's too late to ask. Call this from the tap
     * that opens the camera instead, so the beep on an actual capture,
     * moments later, is allowed to play.
     */
    RAI.unlockAudio = function () {
        if (inv.settings && inv.settings.scan_sound === false) return;
        try {
            audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
            if (audioCtx.state === 'suspended') audioCtx.resume();
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            gain.gain.value = 0; // silent — this tick just unlocks the context
            osc.connect(gain); gain.connect(audioCtx.destination);
            osc.start(); osc.stop(audioCtx.currentTime + 0.01);
        } catch (e) { /* audio is a nicety, never a blocker */ }
    }

    RAI.beep = function (bad) {
        if (inv.settings && inv.settings.scan_sound === false) return;
        try {
            audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
            if (audioCtx.state === 'suspended') audioCtx.resume();
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.connect(gain); gain.connect(audioCtx.destination);
            osc.frequency.value = bad ? 220 : 880;
            gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.16);
            osc.start(); osc.stop(audioCtx.currentTime + 0.16);
        } catch (e) { /* audio is a nicety, never a blocker */ }
    }

    // ------------------------------------------------------------
    // SCAN -> LOOKUP -> MOVEMENT
    // ------------------------------------------------------------
    RAI.submitScan = async function (rawCode) {
        const code = String(rawCode || '').trim();
        const input = document.getElementById('inv-scan-input');
        if (input) input.value = '';
        if (!code) return;

        if (!RAI.invActor()) {
            RAI.renderScanResult(`<div class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-4">
                Enter your name at the top before scanning — it is what records who moved the stock.</div>`);
            const actorEl = document.getElementById('inv-actor');
            if (actorEl) actorEl.focus();
            return;
        }
        if (inv.busy) return;
        inv.busy = true;

        try {
            const resp = await RAI.api(RAI.lookupUrl(code, 'scan', { intended: inv.mode }));
            const data = await resp.json();

            if (resp.status === 300 && data.ambiguous) {
                RAI.renderAmbiguous(data);
                return;
            }
            if (!resp.ok && data.master_offer) {
                // On the master list: not an error, just one tap away (the tray above has the button).
                RAI.beep(true);
                const o = data.master_offer;
                RAI.renderScanResult(`<div class="bg-blue-50 border border-blue-200 text-blue-900 rounded-lg p-4">
                    <div class="font-semibold">${RAI.esc(o.sku)} isn’t on your list yet, but it is on ${RAI.esc(RAI.dist())}’s master list.</div>
                    <div class="text-sm mt-1">Press <b>Add to my list</b> above (${o.price != null ? '$' + Number(o.price).toFixed(2) : 'price on request'}), then scan it again.</div>
                </div>`);
                RAI.noteScanIssue(data);
                return;
            }
            if (!resp.ok) {
                RAI.beep(true);
                RAI.renderScanResult(`<div class="bg-red-50 border border-red-200 text-red-700 rounded-lg p-4">
                    <div class="font-semibold">${RAI.esc(data.error || 'Not found')}</div>
                    <div class="text-sm mt-1">Scanned: <code>${RAI.esc(code)}</code></div>
                    <div class="text-sm mt-2">${data.exception
                        ? `Saved to <button type="button" class="underline font-semibold" onclick="RAI.showInvView('issues')">Scan issues</button> as <b>${RAI.esc(data.exception.reason_label)}</b>, so it is not lost. ${RAI.esc(RAI.dist())} puts it right; enter what it is in the box below.`
                        : `Ask ${RAI.esc(RAI.dist())} to add this barcode to the item, or search for it under Stock.`}</div>
                </div>`);
                RAI.noteScanIssue(data);
                return;
            }
            RAI.addToBasket(data.product, code);
        } catch (err) {
            console.error('[Inventory] scan failed:', err);
            RAI.renderScanResult(`<div class="bg-red-50 border border-red-200 text-red-700 rounded-lg p-4">
                Could not reach the server. Check the connection and scan again.</div>`);
        } finally {
            inv.busy = false;
            RAI.focusScanInput();
        }
    }

    RAI.renderAmbiguous = function (data) {
        RAI.beep(true);
        const rows = data.candidates.map(c => `
            <button onclick="RAI.pickCandidate('${c.id}', '${RAI.esc(data.code).replace(/'/g, "\\'")}')"
                class="w-full text-left px-4 py-3 hover:bg-blue-50 border-b last:border-b-0">
                <div class="font-medium text-gray-800">${RAI.esc(c.name)}</div>
                <div class="text-sm text-gray-500">${RAI.esc(c.sku || '')} · ${RAI.esc(c.brand || '')}
                    · on hand ${c.level ? c.level.on_hand : 0}</div>
            </button>`).join('');
        RAI.renderScanResult(`
            <div class="bg-white border-2 border-amber-300 rounded-xl overflow-hidden">
                <div class="px-4 py-3 bg-amber-50 text-amber-800 text-sm font-medium">
                    <i class="fas fa-triangle-exclamation mr-1"></i> ${RAI.esc(data.message)}
                </div>
                ${rows}
            </div>`);
    }

    RAI.pickCandidate = async function (productId, code) {
        const resp = await RAI.api(
            `/store/${RAI.ctx.slug}/inventory/lookup?code=${encodeURIComponent(code)}&location_id=${RAI.invLocationId()}`
        );
        const data = await resp.json();
        const list = data.candidates || (data.product ? [data.product] : []);
        const product = list.find(p => p.id === productId);
        if (product) RAI.addToBasket(product, code);
    }

    // ------------------------------------------------------------
    // THE BASKET
    //
    // A scan stages a line; it does not write to the ledger. One scan is one
    // unit, scanning the same thing again makes it two, and the quantity can
    // be typed straight onto the line for the times somebody is putting away
    // fifty of something.
    //
    // Staging rather than posting per scan is what makes a mis-scan a
    // correction on screen instead of a correcting entry in an append-only
    // ledger that everybody can see forever.
    // ------------------------------------------------------------

    RAI.addToBasket = function (product, code) {
        const existing = inv.basket.find(l => l.product_id === product.id);
        if (existing) {
            existing.quantity = round4(existing.quantity + 1);
            existing.error = null;
        } else {
            inv.basket.unshift({
                product_id: product.id,
                name: product.name,
                sku: product.sku,
                code: code,
                on_hand: product.level ? Number(product.level.on_hand) : null,
                quantity: 1,
                error: null
            });
        }
        // The line just scanned goes to the top and is highlighted, so on a
        // long list the thing in your hand is the thing you are looking at.
        inv.basket.sort((a, b) => (a.product_id === product.id ? -1 : b.product_id === product.id ? 1 : 0));
        inv.activeProductId = product.id;
        RAI.beep();
        RAI.renderScanResult('');
        RAI.renderBasket();
    }

    function round4(n) { return Math.round(Number(n) * 10000) / 10000; }

    RAI.setLineQty = function (productId, value) {
        const line = inv.basket.find(l => l.product_id === productId);
        if (!line) return;
        const n = parseFloat(value);
        // Zero is a legitimate count ("this shelf is empty"), so it is only
        // rejected outside count mode, where it would mean nothing at all.
        if (!Number.isFinite(n) || n < 0) return;
        if (n === 0 && inv.mode !== 'count') { RAI.removeLine(productId); return; }
        line.quantity = round4(n);
        line.error = null;
        RAI.renderBasket();
    }

    RAI.bumpLine = function (productId, delta) {
        const line = inv.basket.find(l => l.product_id === productId);
        if (!line) return;
        const next = round4(line.quantity + delta);
        if (next <= 0 && inv.mode !== 'count') { RAI.removeLine(productId); return; }
        line.quantity = Math.max(0, next);
        line.error = null;
        RAI.renderBasket();
    }

    RAI.removeLine = function (productId) {
        inv.basket = inv.basket.filter(l => l.product_id !== productId);
        if (inv.activeProductId === productId) inv.activeProductId = null;
        RAI.renderBasket();
    }

    RAI.clearBasket = function () {
        if (inv.basket.length > 1 && !confirm('Clear everything scanned but not yet posted?')) return;
        inv.basket = [];
        inv.activeProductId = null;
        RAI.renderBasket();
        RAI.focusScanInput();
    }

    // ------------------------------------------------------------
    // UNPOSTED SCANS SURVIVE A CLOSED TAB
    //
    // Scans sit on the "Ready to post" list until Post is pressed. On Dec 9
    // 2026 a whole count at Concord was scanned and never posted -- the tab
    // was closed and only the failed scans (kept server-side in Scan issues)
    // survived. Now the list is kept on this device until it is posted or
    // cleared, comes back when the page is opened again, and leaving the page
    // with unposted scans asks first.
    // ------------------------------------------------------------
    RAI.basketKey = function () {
        return 'rai_basket:' + (RAI.ctx && RAI.ctx.slug || '') + ':' + RAI.invLocationId();
    };
    RAI.saveBasket = function () {
        if (!inv.basketRestored) return;      // never wipe a saved list before it has been read back
        try {
            if (inv.basket.length) {
                localStorage.setItem(RAI.basketKey(), JSON.stringify({ mode: inv.mode, at: Date.now(),
                    lines: inv.basket.map(l => ({ product_id: l.product_id, name: l.name, sku: l.sku, quantity: l.quantity, code: l.code, on_hand: l.on_hand })) }));
            } else {
                localStorage.removeItem(RAI.basketKey());
            }
        } catch (e) { /* private mode or storage full: the list still works for this visit */ }
    };
    RAI.restoreBasket = function () {
        inv.basketRestored = true;
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(RAI.basketKey()) || 'null'); } catch (e) { saved = null; }
        if (!saved || !Array.isArray(saved.lines) || !saved.lines.length) return;
        if (Date.now() - Number(saved.at || 0) > 30 * 864e5) { try { localStorage.removeItem(RAI.basketKey()); } catch (e) { /* ignore */ } return; }
        if (['consume', 'receive', 'count'].includes(saved.mode)) RAI.setScanMode(saved.mode);
        inv.basket = saved.lines.filter(l => l && l.product_id);
        RAI.renderBasket();
        const when = new Date(Number(saved.at)).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' });
        const verb = { consume: 'use', receive: 'receive', count: 'count' }[saved.mode] || saved.mode;
        RAI.renderScanResult(`<div class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-4">
            <b>${inv.basket.length} item(s) scanned to ${RAI.esc(verb)} on ${RAI.esc(when)} were never posted.</b>
            They are back on the list below. Check them and press <b>Post</b>, or clear the list if they are not needed.</div>`);
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('beforeunload', function (e) {
            if (inv.basket && inv.basket.length) { e.preventDefault(); e.returnValue = ''; }
        });
    }

    RAI.renderBasket = function () {
        RAI.saveBasket();
        const el = document.getElementById('inv-basket-list');
        const count = document.getElementById('inv-basket-count');
        const post = document.getElementById('inv-basket-post');
        if (!el) return;

        const units = inv.basket.reduce((s, l) => s + Number(l.quantity || 0), 0);
        if (count) count.textContent = inv.basket.length
            ? `— ${inv.basket.length} item(s), ${RAI.formatQty(units)} unit(s)` : '';
        if (post) post.disabled = inv.basket.length === 0;

        if (!inv.basket.length) {
            el.innerHTML = '<div class="px-5 py-8 text-center text-gray-400 text-sm">Nothing scanned yet.</div>';
            return;
        }

        const verb = { consume: 'Use', receive: 'Receive', count: 'Count' }[inv.mode] || inv.mode;
        el.innerHTML = inv.basket.map(l => `
            <div class="px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-2 ${l.product_id === inv.activeProductId ? 'bg-blue-50' : ''}">
                <div class="basis-full sm:basis-0 sm:flex-1 min-w-0">
                    <div class="font-medium text-gray-800 sm:truncate">${RAI.esc(l.name)}</div>
                    <div class="text-xs text-gray-500">
                        ${RAI.esc(l.sku || '')}
                        ${l.on_hand !== null && l.on_hand !== undefined ? ` · on hand ${RAI.formatQty(l.on_hand)}` : ''}
                    </div>
                    ${l.error ? `<div class="text-xs text-red-600 mt-1">${RAI.esc(l.error)}</div>` : ''}
                </div>
                <div class="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                    <button onclick="RAI.bumpLine('${l.product_id}', -1)" type="button"
                        class="w-11 h-11 rounded-lg bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-800 text-xl font-semibold">&minus;</button>
                    <input type="number" step="0.5" min="0" value="${l.quantity}"
                        onchange="RAI.setLineQty('${l.product_id}', this.value)"
                        onfocus="this.select()"
                        aria-label="${RAI.esc(verb)} how many of ${RAI.esc(l.name)}"
                        class="w-20 h-11 border rounded-lg px-2 py-1.5 text-center text-lg focus:ring-2 focus:ring-blue-500 focus:outline-none">
                    <button onclick="RAI.bumpLine('${l.product_id}', 1)" type="button"
                        class="w-11 h-11 rounded-lg bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-800 text-xl font-semibold">+</button>
                    <button onclick="RAI.removeLine('${l.product_id}')" type="button" title="Take this off the list"
                        class="w-11 h-11 ml-auto sm:ml-5 rounded-lg border border-gray-200 text-gray-400 hover:text-red-600 hover:border-red-300" aria-label="Take ${RAI.esc(l.name)} off the list"><i class="fas fa-trash-can" aria-hidden="true"></i></button>
                </div>
            </div>`).join('');
    }

    /**
     * Write the whole basket to the ledger in one call.
     *
     * Lines that fail STAY in the basket carrying their reason. Clearing them
     * would lose work somebody physically did, and the usual failure — not
     * enough on hand — is one they can fix and post again.
     */
    RAI.commitBasket = async function () {
        if (!inv.basket.length || inv.busy) return;
        if (!RAI.invActor()) {
            RAI.renderScanResult(`<div class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-4">
                Enter your name at the top before posting — it is what records who moved the stock.</div>`);
            return;
        }
        inv.busy = true;
        const post = document.getElementById('inv-basket-post');
        if (post) { post.disabled = true; post.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Posting'; }

        const jobRefEl = document.getElementById('inv-job-ref');
        const jobRef = inv.mode === 'consume' && jobRefEl ? jobRefEl.value.trim() : '';
        const sending = inv.basket.slice();

        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/movements/bulk`, {
                method: 'POST',
                body: JSON.stringify({
                    location_id: RAI.invLocationId(),
                    actor_label: RAI.invActor(),
                    movements: sending.map(l => ({
                        product_id: l.product_id,
                        movement_type: inv.mode,
                        quantity: l.quantity,
                        scanned_barcode: l.code,
                        job_ref: jobRef
                    }))
                })
            });
            const data = await resp.json();
            const results = data.results || [];

            const failed = [];
            results.forEach((r, i) => {
                const line = sending[i];
                if (!line) return;
                if (r.ok) {
                    inv.session.unshift({ name: line.name, sku: line.sku, mode: inv.mode,
                                          quantity: line.quantity, on_hand: r.on_hand, at: new Date() });
                } else {
                    line.error = r.error || 'Could not be posted.';
                    failed.push(line);
                }
            });
            // A response that carried no per-line results at all is a failure of
            // the whole batch, not a silent success.
            if (!results.length && !resp.ok) {
                sending.forEach(l => { l.error = data.error || 'Could not be posted.'; });
                inv.basket = sending;
            } else {
                inv.basket = failed;
            }

            const posted = results.filter(r => r.ok).length;
            RAI.beep(failed.length > 0);
            RAI.renderScanResult(failed.length
                ? `<div class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-4">
                     <div class="font-semibold">${posted} posted, ${failed.length} still to sort out.</div>
                     <div class="text-sm mt-1">The ones that failed are still on the list with the reason. Fix the quantity and post again.</div>
                   </div>`
                : `<div class="bg-green-50 border border-green-200 rounded-xl p-4">
                     <div class="font-semibold text-green-900">${posted} item(s) posted.</div>
                   </div>`);

            RAI.renderBasket();
            RAI.renderScanSession();
            RAI.loadInvSummary();
        } catch (err) {
            console.error('[Inventory] post failed:', err);
            RAI.renderScanResult(`<div class="bg-red-50 border border-red-200 text-red-700 rounded-lg p-4">
                Could not reach the server. Nothing was posted — everything is still on the list.</div>`);
        } finally {
            inv.busy = false;
            if (post) { post.disabled = inv.basket.length === 0; post.innerHTML = '<i class="fas fa-check mr-1"></i> Post'; }
            RAI.focusScanInput();
        }
    }

    RAI.renderScanResult = function (html) {
        const el = document.getElementById('inv-scan-result');
        if (el) el.innerHTML = html;
    }

    RAI.renderScanSession = function () {
        const el = document.getElementById('inv-session-list');
        if (!el) return;
        if (!inv.session.length) {
            el.innerHTML = '<div class="px-5 py-8 text-center text-gray-400 text-sm">Nothing posted yet.</div>';
            return;
        }
        const labels = { consume: 'Used', receive: 'Received', count: 'Counted', adjust: 'Adjusted' };
        el.innerHTML = inv.session.map(s => `
            <div class="px-5 py-3 flex items-center justify-between">
                <div>
                    <div class="font-medium text-gray-800">${RAI.esc(s.name)}</div>
                    <div class="text-xs text-gray-500">${RAI.esc(s.sku || '')} ·
                        ${labels[s.mode] || s.mode} ${RAI.formatQty(s.quantity)} ·
                        ${s.at.toLocaleTimeString()}</div>
                </div>
                <div class="text-sm text-gray-600">on hand <span class="font-semibold">${RAI.formatQty(s.on_hand)}</span></div>
            </div>`).join('');
    }

    RAI.clearScanSession = function () {
        inv.session = [];
        RAI.renderScanSession();
        RAI.renderScanResult('');
    }

    // ------------------------------------------------------------
    // SUMMARY + STOCK
    // ------------------------------------------------------------
    RAI.loadInvSummary = async function () {
        if (!inv.enabled || !RAI.invLocationId()) return;
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/summary?location_id=${RAI.invLocationId()}`);
            if (!resp.ok) return;
            const { summary, pending_replenishment } = await resp.json();

            RAI.setText('inv-stat-tracked', summary.tracked);
            RAI.setText('inv-stat-low', summary.low);
            RAI.setText('inv-stat-out', summary.out);
            RAI.setText('inv-stat-value', '$' + Number(summary.stock_value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

            // Some items are priced by the branch at purchase and cannot be
            // valued. Saying so turns a number that would quietly be too low
            // into one the reader can trust.
            const valueEl = document.getElementById('inv-stat-value');
            if (valueEl && valueEl.parentElement) {
                let hint = document.getElementById('inv-stat-value-note');
                if (!hint) {
                    hint = document.createElement('div');
                    hint.id = 'inv-stat-value-note';
                    hint.className = 'text-xs text-blue-700 mt-0.5';
                    valueEl.parentElement.appendChild(hint);
                }
                const n = Number(summary.unvalued_lines || 0);
                hint.textContent = n ? `+ ${n} item${n === 1 ? '' : 's'} priced by your branch` : '';
                hint.classList.toggle('hidden', !n);
            }

            const badge = document.getElementById('inv-replen-badge');
            if (badge) {
                badge.textContent = pending_replenishment;
                badge.classList.toggle('hidden', !pending_replenishment);
                badge.classList.toggle('flex', !!pending_replenishment);
            }
            const navBadge = document.getElementById('inv-low-badge');
            if (navBadge) {
                const alerts = (summary.low || 0) + (summary.out || 0);
                navBadge.textContent = alerts;
                navBadge.classList.toggle('hidden', !alerts);
                navBadge.classList.toggle('flex', !!alerts);
            }
        } catch (err) {
            console.error('[Inventory] summary failed:', err);
        }
    }

    let invStockTimer;
    RAI.invStockDebounce = function () {
        clearTimeout(invStockTimer);
        invStockTimer = setTimeout(loadInvStock, 300);
    }

    RAI.loadInvStock = async function () {
        const body = document.getElementById('inv-stock-body');
        if (!body) return;
        body.innerHTML = '<tr><td colspan="8" class="px-4 py-8 text-center text-gray-400">Loading…</td></tr>';

        const search = (document.getElementById('inv-stock-search') || {}).value || '';
        const status = (document.getElementById('inv-stock-status') || {}).value || '';

        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/levels?location_id=${RAI.invLocationId()}`
                + `&search=${encodeURIComponent(search)}&status=${encodeURIComponent(status)}&limit=200`);
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error);

            inv.stock = data.levels || [];
            if (!inv.stock.length) {
                body.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-gray-400">
                    No items yet. ${RAI.esc(RAI.dist())} seeds your stock list from the master product file.</td></tr>`;
                return;
            }

            body.innerHTML = inv.stock.map(l => `
                <tr class="hover:bg-gray-50">
                    <td class="px-4 py-3">
                        <div class="font-medium text-gray-800">${RAI.esc(l.product_name)}</div>
                        <div class="text-xs text-gray-400">${RAI.esc(l.brand || '')}</div>
                    </td>
                    <td class="px-4 py-3 text-gray-500 font-mono text-xs">${RAI.esc(l.sku || '')}</td>
                    <td class="px-4 py-3 text-right font-semibold">${RAI.formatQty(l.on_hand)}</td>
                    <td class="px-4 py-3 text-right text-gray-500">${l.min_point ?? '—'}</td>
                    <td class="px-4 py-3 text-right text-gray-500">${l.max_point ?? '—'}</td>
                    <td class="px-4 py-3 text-gray-500">${RAI.esc(l.bin_location || '')}</td>
                    <td class="px-4 py-3">${RAI.statusPill(l.stock_status)}</td>
                    <td class="px-4 py-3 text-right">
                        <button onclick="RAI.editLevel('${l.product_id}')" class="text-blue-600 hover:text-blue-800 text-sm">
                            <i class="fas fa-sliders"></i> Points
                        </button>
                    </td>
                </tr>`).join('');
        } catch (err) {
            body.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-red-500">
                ${RAI.esc(err.message || 'Failed to load stock levels.')}</td></tr>`;
        }
    }

    RAI.statusPill = function (status) {
        const map = {
            ok:        ['bg-green-100 text-green-700', 'In stock'],
            low:       ['bg-amber-100 text-amber-700', 'Low'],
            out:       ['bg-red-100 text-red-700', 'Out'],
            untracked: ['bg-gray-100 text-gray-500', 'Not tracked']
        };
        const [cls, label] = map[status] || map.untracked;
        return `<span class="px-2 py-1 rounded-full text-xs font-medium ${cls}">${label}</span>`;
    }

    RAI.editLevel = async function (productId) {
        const level = inv.stock.find(l => l.product_id === productId);
        if (!level) return;

        const min = await RAI.askNumber(`Minimum for ${level.product_name}`,
            'Reorder when on-hand falls to this number. Leave blank for no automatic reorder.', level.min_point ?? '');
        if (min === null) return;
        const max = await RAI.askNumber(`Maximum for ${level.product_name}`,
            'When it reorders, it orders back up to this number.', level.max_point ?? '');
        if (max === null) return;
        const bin = prompt(`Shelf / bin for ${level.product_name}`, level.bin_location ?? '');
        if (bin === null) return;

        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/levels/${productId}`, {
            method: 'PUT',
            body: JSON.stringify({
                location_id: RAI.invLocationId(),
                min_point: min === '' ? null : Number(min),
                max_point: max === '' ? null : Number(max),
                bin_location: bin
            })
        });
        const data = await resp.json();
        if (!resp.ok) { alert(data.error || 'Could not save those reorder points.'); return; }
        RAI.loadInvStock();
        RAI.loadInvSummary();
    }

    // ------------------------------------------------------------
    // REPLENISHMENT QUEUE
    // ------------------------------------------------------------
    RAI.loadReplenishment = async function () {
        const el = document.getElementById('inv-replen-list');
        if (!el) return;
        el.innerHTML = '<div class="bg-white rounded-xl shadow-sm p-8 text-center text-gray-400">Loading…</div>';

        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/replenishment?location_id=${RAI.invLocationId()}`);
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error);

            inv.replenishment = data.orders || [];
            if (!inv.replenishment.length) {
                el.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-10 text-center">
                    <i class="fas fa-check-circle text-4xl text-green-400 mb-3"></i>
                    <div class="text-gray-600">Nothing needs reordering right now.</div>
                    <div class="text-sm text-gray-400 mt-1">Items appear here as soon as they hit their shelf minimum.</div>
                </div>`;
                return;
            }

            el.innerHTML = inv.replenishment.map(o => RAI.renderReplenOrder(o)).join('');
        } catch (err) {
            el.innerHTML = `<div class="bg-white rounded-xl shadow-sm p-8 text-center text-red-500">
                ${RAI.esc(err.message || 'Failed to load the reorder queue.')}</div>`;
        }
    }

    RAI.renderReplenOrder = function (o) {
        const lines = (o.replenishment_order_lines || []).map(l => `
            <tr class="hover:bg-gray-50">
                <td class="px-4 py-3">
                    <div class="font-medium text-gray-800">${RAI.esc(l.name || '')}</div>
                    <div class="text-xs text-gray-400 font-mono">${RAI.esc(l.sku || '')}</div>
                </td>
                <td class="px-4 py-3 text-right text-gray-500">${RAI.formatQty(l.on_hand_at_draft)}</td>
                <td class="px-4 py-3 text-right text-gray-500">${l.min_point ?? '—'} / ${l.max_point ?? '—'}</td>
                <td class="px-4 py-3 text-right">
                    <input type="number" min="0" step="1" value="${l.quantity}"
                        onchange="RAI.updateReplenLine('${o.id}', '${l.id}', this.value)"
                        class="w-20 border rounded-lg px-2 py-1 text-right focus:ring-2 focus:ring-blue-500 focus:outline-none">
                </td>
                <td class="px-4 py-3 text-right text-gray-600">$${Number((l.unit_price || 0) * l.quantity).toFixed(2)}</td>
            </tr>`).join('');

        return `
        <div class="bg-white rounded-xl shadow-sm overflow-hidden mb-4">
            <div class="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-3">
                <div>
                    <div class="font-semibold text-gray-800">${o.line_count} item${o.line_count === 1 ? '' : 's'} to reorder</div>
                    <div class="text-sm text-gray-500">
                        Queued ${new Date(o.created_at).toLocaleDateString()} · ${RAI.esc(o.notes || '')}
                    </div>
                </div>
                <div class="text-right">
                    <div class="text-xs uppercase tracking-wide text-gray-400">Estimated</div>
                    <div class="text-xl font-bold text-gray-800">$${Number(o.estimated_total || 0).toFixed(2)}</div>
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm">
                    <thead class="bg-gray-50 text-gray-500 text-xs uppercase tracking-wide">
                        <tr>
                            <th class="text-left px-4 py-2">Item</th>
                            <th class="text-right px-4 py-2">On hand</th>
                            <th class="text-right px-4 py-2">Min / Max</th>
                            <th class="text-right px-4 py-2">Order</th>
                            <th class="text-right px-4 py-2">Line total</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y">${lines}</tbody>
                </table>
            </div>
            <div class="px-5 py-4 bg-gray-50 border-t">
                <div class="grid md:grid-cols-3 gap-3 mb-3">
                    <input id="replen-po-${o.id}" type="text" maxlength="60" placeholder="PO number (required)"
                        class="border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none">
                    <input id="replen-name-${o.id}" type="text" maxlength="100" placeholder="Your name (required)"
                        value="${RAI.esc(RAI.invActor())}"
                        class="border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none">
                    <input id="replen-email-${o.id}" type="email" maxlength="160" placeholder="Your email (required)"
                        class="border rounded-lg px-3 py-2 focus:ring-2 focus:ring-blue-500 focus:outline-none">
                </div>
                <div class="flex flex-wrap gap-2 justify-end">
                    <button onclick="RAI.rejectReplenishment('${o.id}')"
                        class="px-4 py-2 rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-100">
                        Reject
                    </button>
                    <button onclick="RAI.approveReplenishment('${o.id}')"
                        class="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium">
                        <i class="fas fa-paper-plane mr-1"></i> Approve &amp; send to ${RAI.esc(RAI.dist())}
                    </button>
                </div>
            </div>
        </div>`;
    }

    RAI.updateReplenLine = async function (orderId, lineId, value) {
        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/replenishment/${orderId}/lines/${lineId}`, {
            method: 'PUT',
            body: JSON.stringify({ quantity: Number(value) })
        });
        const data = await resp.json();
        if (!resp.ok) { alert(data.error || 'Could not update that line.'); }
        RAI.loadReplenishment();
    }

    RAI.approveReplenishment = async function (orderId) {
        const po = (document.getElementById(`replen-po-${orderId}`) || {}).value || '';
        const name = (document.getElementById(`replen-name-${orderId}`) || {}).value || '';
        const email = (document.getElementById(`replen-email-${orderId}`) || {}).value || '';

        if (!po.trim()) { alert('A PO number is required.'); return; }
        if (!name.trim()) { alert('Enter your name.'); return; }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { alert('Enter a valid email address.'); return; }
        if (!confirm(`Approve this reorder and send it to ${RAI.dist()}?`)) return;

        // Ordering rules (order limit, stock limit, on hold, items that need a
        // manager) apply to a reorder too: the server says when a manager's
        // approval passcode is needed, and this asks for it (see /ordering-rules.js).
        let extra = {}, resp, data;
        for (;;) {
            resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/replenishment/${orderId}/approve`, {
                method: 'POST',
                body: JSON.stringify({
                    po_number: po, contact_name: name, contact_email: email, actor_label: RAI.invActor() || name, ...extra
                })
            });
            data = await resp.json().catch(() => ({}));
            if (!resp.ok && data.approval_required && window.ORules && ORules.askPasscode && resp.status !== 429) {
                const code = await ORules.askPasscode(data);
                if (!code) return;
                extra = { approval_passcode: code };
                continue;
            }
            break;
        }
        if (!resp.ok) { alert(data.error || 'Could not approve that reorder.'); return; }

        alert(`Order ${data.order.order_number || ''} sent to ${RAI.dist()}.`);
        RAI.loadReplenishment();
        RAI.loadInvSummary();
        RAI.ctx.onOrderPlaced();
    }

    RAI.rejectReplenishment = async function (orderId) {
        const reason = await RAI.askReason('Why is this reorder being rejected?',
            ['Not needed right now', 'Already ordered another way', 'Wrong quantity', 'Wrong item']);
        if (reason === null) return;
        if (!reason.trim()) { alert('A reason is required.'); return; }

        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/replenishment/${orderId}/reject`, {
            method: 'POST',
            body: JSON.stringify({ reason, actor_label: RAI.invActor() })
        });
        const data = await resp.json();
        if (!resp.ok) { alert(data.error || 'Could not reject that reorder.'); return; }
        RAI.loadReplenishment();
        RAI.loadInvSummary();
    }

    RAI.refreshReplenishment = async function () {
        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/replenishment/refresh`, {
            method: 'POST',
            body: JSON.stringify({ location_id: RAI.invLocationId(), actor_label: RAI.invActor() })
        });
        const data = await resp.json();
        if (!resp.ok) { alert(data.error || 'Could not rebuild the queue.'); return; }
        RAI.loadReplenishment();
        RAI.loadInvSummary();
    }

    // ------------------------------------------------------------
    // HISTORY
    // ------------------------------------------------------------
    let invHistory = [];

    RAI.loadInvHistory = async function () {
        const body = document.getElementById('inv-hist-body');
        if (!body) return;
        body.innerHTML = '<tr><td colspan="7" class="px-4 py-8 text-center text-gray-400">Loading…</td></tr>';

        const type = (document.getElementById('inv-hist-type') || {}).value || '';
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/movements?location_id=${RAI.invLocationId()}`
                + `&movement_type=${encodeURIComponent(type)}&limit=200`);
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error);

            invHistory = data.movements || [];
            if (!invHistory.length) {
                body.innerHTML = '<tr><td colspan="7" class="px-4 py-8 text-center text-gray-400">No movements recorded yet.</td></tr>';
                return;
            }

            const labels = { consume: 'Used', receive: 'Received', count: 'Counted', adjust: 'Adjusted', seed: 'Opening balance', transfer_in: 'Transferred in', transfer_out: 'Transferred out' };
            body.innerHTML = invHistory.map(m => `
                <tr class="hover:bg-gray-50">
                    <td class="px-4 py-3 text-gray-500 whitespace-nowrap">${new Date(m.created_at).toLocaleString()}</td>
                    <td class="px-4 py-3">
                        <div class="font-medium text-gray-800">${RAI.esc((m.products && m.products.name) || '')}</div>
                        <div class="text-xs text-gray-400 font-mono">${RAI.esc((m.products && m.products.sku) || '')}</div>
                    </td>
                    <td class="px-4 py-3 text-gray-600">${labels[m.movement_type] || m.movement_type}</td>
                    <td class="px-4 py-3 text-right font-semibold ${Number(m.qty_change) < 0 ? 'text-red-600' : 'text-green-600'}">
                        ${Number(m.qty_change) > 0 ? '+' : ''}${RAI.formatQty(m.qty_change)}
                    </td>
                    <td class="px-4 py-3 text-right text-gray-600">${RAI.formatQty(m.on_hand_after)}</td>
                    <td class="px-4 py-3 text-gray-600">${RAI.esc(m.actor_label || '')}</td>
                    <td class="px-4 py-3 text-gray-500">${RAI.esc(m.job_ref ? m.job_ref + ' — ' : '')}${RAI.esc(m.reason || '')}</td>
                </tr>`).join('');
        } catch (err) {
            body.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-red-500">
                ${RAI.esc(err.message || 'Failed to load history.')}</td></tr>`;
        }
    }

    RAI.exportInvHistory = function () {
        if (!invHistory.length) { alert('Nothing to export yet.'); return; }
        const header = ['When', 'Item', 'Part #', 'Movement', 'Change', 'On hand after', 'By', 'Job', 'Reason'];
        const rows = invHistory.map(m => [
            new Date(m.created_at).toLocaleString(),
            (m.products && m.products.name) || '',
            (m.products && m.products.sku) || '',
            m.movement_type,
            m.qty_change,
            m.on_hand_after,
            m.actor_label || '',
            m.job_ref || '',
            m.reason || ''
        ]);
        const csv = [header, ...rows].map(r => r.map(RAI.csvCell).join(',')).join('\n');
        const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `inventory-history-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }

    RAI.csvCell = function (v) {
        const s = String(v === null || v === undefined ? '' : v);
        // Neutralise spreadsheet formula injection on export. Real numbers (a
        // -3 quantity change) are data, not formulas, so they are left alone.
        const safe = (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) ? `'${s}` : s;
        return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    }

    // ------------------------------------------------------------
    // HOME-SCREEN INSTALL
    //
    // The manifest is generated at runtime because start_url has to point at
    // this company's store (/store/<slug>), which is not known at build time.
    // Everything here fails soft: if the browser will not install, or the
    // service worker is not being served, the console carries on unchanged.
    // ------------------------------------------------------------
    RAI.installPwa = function () {
        try {
            // The manifest is served per company at /store/<slug>/manifest.webmanifest.
            // It used to be built here as a data: URL, which the site's CSP
            // (manifest-src 'self') refuses outright — the page looked fine and
            // the install prompt simply never appeared.
            let link = document.getElementById('inv-manifest');
            if (!link) {
                link = document.createElement('link');
                link.id = 'inv-manifest';
                link.rel = 'manifest';
                document.head.appendChild(link);
            }
            link.href = `/store/${encodeURIComponent(RAI.ctx.slug)}/manifest.webmanifest`;
        } catch (e) { /* installability is a nicety, never a blocker */ }

        if ('serviceWorker' in navigator && window.isSecureContext) {
            navigator.serviceWorker.register('/refinishai-inventory-sw.js')
                .catch(() => { /* not served as a static file; the console still works */ });
        }
    };

    // ------------------------------------------------------------
    // SMALL HELPERS
    // ------------------------------------------------------------
    /**
     * A reason picked from big buttons (RAINumpad.choose, public/numpad.js), so
     * it can be answered on a phone whose keyboard is hidden by a plugged-in
     * scanner. Falls back to prompt() if the pad script is not on the page.
     */
    RAI.askReason = function (title, options) {
        if (window.RAINumpad && window.RAINumpad.choose) {
            return window.RAINumpad.choose({ title, options, other: 'Or type another reason' });
        }
        return Promise.resolve(prompt(title));
    };

    /** A number from the on-screen pad on a phone, or prompt() on a computer. Resolves '' for blank, null for cancel. */
    RAI.askNumber = function (title, help, current) {
        if (window.RAINumpad && window.RAINumpad.isTouch && window.RAINumpad.isTouch()) {
            return window.RAINumpad.askNumber(`${title}: ${help}`, current, {});
        }
        return Promise.resolve(prompt(`${title}\n\n${help}`, current));
    };

    RAI.formatQty = function (n) {
        const v = Number(n || 0);
        return Number.isInteger(v) ? String(v) : String(Math.round(v * 10000) / 10000);
    }

    RAI.setText = function (id, value) {
        const el = document.getElementById(id);
        if (el) el.textContent = value;
    }

    // ============================================================
    // PHASE 4 — CYCLE COUNTS
    //
    // Counting is a session. Nothing touches stock until the supervisor
    // commits, and the commit measures against on-hand at that moment, so
    // material that legitimately moved mid-count is not silently reversed.
    // ============================================================

    RAI.count = { session: null, lines: [], pendingProduct: null };

    /** Manufacturers, PPG paint lines and categories this shop carries (GET /counts/scopes). */
    RAI.countScopes = null;

    RAI.onCountScopeChange = async function () {
        const scope = document.getElementById('inv-count-scope').value;
        const text = document.getElementById('inv-count-scope-value');
        const pick = document.getElementById('inv-count-scope-pick');
        text.classList.toggle('hidden', scope !== 'bin');
        const listed = ['brand', 'line', 'category'].includes(scope);
        pick.classList.toggle('hidden', !listed);
        if (!listed) return;

        if (!RAI.countScopes) {
            pick.innerHTML = '<option value="">Loading…</option>';
            try {
                const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/counts/scopes`);
                const data = await resp.json();
                if (!resp.ok) throw new Error(data.error);
                RAI.countScopes = data;
            } catch (e) {
                pick.innerHTML = '<option value="">Could not load the list</option>';
                return;
            }
        }
        const key = { brand: 'brands', line: 'lines', category: 'categories' }[scope];
        const items = RAI.countScopes[key] || [];
        const prompt = { brand: 'Pick a manufacturer', line: 'Pick a paint line', category: 'Pick a category' }[scope];
        pick.innerHTML = items.length
            ? `<option value="">${prompt}</option>` + items.map(o =>
                `<option value="${RAI.esc(o.value)}">${RAI.esc(o.value)} (${o.items} item${o.items === 1 ? '' : 's'})</option>`).join('')
            : '<option value="">None in your catalogue</option>';
    };

    RAI.countScopeText = function (s) {
        if (!s || !s.scope_type || s.scope_type === 'all') return 'Everything at this location';
        const kind = { brand: 'Manufacturer', line: 'Paint line', category: 'Category', bin: 'Bin', selection: 'Selected items' }[s.scope_type] || '';
        return `${kind}: ${s.scope_value || ''}`;
    };

    RAI.startCount = async function () {
        if (!RAI.requireActor()) return;
        const scope = document.getElementById('inv-count-scope').value;
        const scopeValue = ['brand', 'line', 'category'].includes(scope)
            ? (document.getElementById('inv-count-scope-pick') || {}).value || ''
            : (document.getElementById('inv-count-scope-value') || {}).value || '';
        if (scope !== 'all' && !scopeValue.trim()) {
            alert({ brand: 'Pick a manufacturer to count.', line: 'Pick a paint line to count.', category: 'Pick a category to count.', bin: 'Enter the bin or shelf to count.' }[scope] || 'Pick what to count.');
            return;
        }

        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/counts`, {
            method: 'POST',
            body: JSON.stringify({
                location_id: RAI.invLocationId(),
                scope_type: scope,
                scope_value: scopeValue,
                actor_label: RAI.invActor()
            })
        });
        const data = await resp.json();
        if (!resp.ok) { alert(data.error || 'Could not start that count.'); return; }

        RAI.count.session = data.session;
        RAI.renderCountShell();
        RAI.loadCount();
    };

    RAI.loadCount = async function () {
        // Resume whatever is open at this location, so a count survives a
        // refresh, a dropped connection, or a shift change.
        if (!RAI.count.session) {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/counts?location_id=${RAI.invLocationId()}&status=open`);
            const data = await resp.json();
            if (!resp.ok) return;
            RAI.count.session = (data.sessions || [])[0] || null;
        }

        if (!RAI.count.session) {
            document.getElementById('inv-count-empty').classList.remove('hidden');
            document.getElementById('inv-count-active').classList.add('hidden');
            return;
        }

        RAI.renderCountShell();

        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/counts/${RAI.count.session.id}`);
        const data = await resp.json();
        if (!resp.ok) return;

        RAI.count.session = data.session;
        RAI.count.lines = data.lines || [];
        RAI.setText('inv-count-lines', data.summary.counted);
        RAI.setText('inv-count-variances', data.summary.variances);
        RAI.renderCountLines();
    };

    RAI.renderCountShell = function () {
        document.getElementById('inv-count-empty').classList.add('hidden');
        document.getElementById('inv-count-active').classList.remove('hidden');
        const s = RAI.count.session;
        RAI.setText('inv-count-name', s.name || 'Count');
        RAI.setText('inv-count-meta',
            `${RAI.countScopeText(s)} · Started by ${s.opened_by || '—'} · ${new Date(s.created_at).toLocaleString()}`);
    };

    RAI.renderCountLines = function () {
        const body = document.getElementById('inv-count-body');
        if (!body) return;
        if (!RAI.count.lines.length) {
            body.innerHTML = '<tr><td colspan="6" class="px-4 py-8 text-center text-gray-400">Scan an item to start counting.</td></tr>';
            return;
        }
        body.innerHTML = RAI.count.lines.map(l => {
            const v = Number(l.live_variance);
            const cls = v === 0 ? 'text-gray-400' : (v < 0 ? 'text-red-600' : 'text-green-600');
            return `
            <tr class="hover:bg-gray-50">
                <td class="px-3 sm:px-4 py-3">
                    <div class="font-medium text-gray-800">${RAI.esc(l.name || '')}</div>
                    <div class="text-xs text-gray-400 font-mono">${RAI.esc(l.sku || '')}</div>
                    <div class="text-xs text-gray-500 sm:hidden">System ${RAI.formatQty(l.current_on_hand)} · <span class="font-semibold ${cls}">${v > 0 ? '+' : ''}${RAI.formatQty(v)}</span>${l.counted_by ? ' · ' + RAI.esc(l.counted_by) : ''}</div>
                    <button type="button" onclick="RAI.removeCountLine('${l.id}')" class="sm:hidden mt-1 text-xs text-gray-500 underline py-1" aria-label="Remove ${RAI.esc(l.sku || '')} from this count">Remove</button>
                </td>
                <td class="px-4 py-3 text-right text-gray-500 hidden sm:table-cell">${RAI.formatQty(l.current_on_hand)}</td>
                <td class="px-2 py-2 text-right">
                    <div class="flex items-center justify-end gap-1">
                        <button type="button" onclick="RAI.bumpCountLine('${l.product_id}', -1)" aria-label="One less ${RAI.esc(l.sku || '')}"
                            class="w-10 h-10 rounded-lg bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-800 text-xl font-semibold">&minus;</button>
                        <input type="number" min="0" step="any" inputmode="decimal" value="${RAI.esc(String(Number(l.counted_qty)))}"
                            aria-label="Counted for ${RAI.esc(l.sku || l.name || '')}"
                            class="w-14 sm:w-20 h-10 border rounded-lg px-1 sm:px-2 text-center font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                            onchange="RAI.setCountLine('${l.product_id}', this.value)">
                        <button type="button" onclick="RAI.bumpCountLine('${l.product_id}', 1)" aria-label="One more ${RAI.esc(l.sku || '')}"
                            class="w-10 h-10 rounded-lg bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-800 text-xl font-semibold">+</button>
                    </div>
                </td>
                <td class="px-4 py-3 text-right font-semibold hidden sm:table-cell ${cls}">${v > 0 ? '+' : ''}${RAI.formatQty(v)}</td>
                <td class="px-4 py-3 text-gray-500 hidden sm:table-cell">${RAI.esc(l.counted_by || '')}</td>
                <td class="px-4 py-3 text-right hidden sm:table-cell">
                    <button onclick="RAI.removeCountLine('${l.id}')" class="text-gray-400 hover:text-red-600 p-1" title="Remove" aria-label="Remove ${RAI.esc(l.sku || '')} from this count">
                        <i class="fas fa-xmark"></i>
                    </button>
                </td>
            </tr>`;
        }).join('');
    };

    RAI.countScan = async function (rawCode) {
        const code = String(rawCode || '').trim();
        const input = document.getElementById('inv-count-scan');
        if (input) input.value = '';
        if (!code || !RAI.count.session) return;
        if (!RAI.requireActor()) return;

        // Each scan adds 1 to that item. A number typed in the Qty box first is
        // taken as the whole count for the item instead (for a shelf of 40).
        const qtyEl = document.getElementById('inv-count-qty');
        const typed = qtyEl && qtyEl.value !== '' ? parseFloat(qtyEl.value) : null;
        if (typed !== null && (!Number.isFinite(typed) || typed < 0)) {
            RAI.countFeedback('The quantity must be 0 or more.', 'amber');
            return;
        }

        const lookup = await RAI.api(RAI.lookupUrl(code, 'count', { ref: RAI.count.session.id, qty: typed }));
        const found = await lookup.json();

        if (lookup.status === 300 && found.ambiguous) {
            RAI.countFeedback('That barcode is on more than one item — use the Scan tab to pick one.', 'amber');
            return;
        }
        if (!lookup.ok) {
            RAI.beep(true);
            RAI.countFeedback((found.error || 'No product matches that code.') + RAI.noteScanIssue(found, true), 'red');
            return;
        }

        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/counts/${RAI.count.session.id}/lines`, {
            method: 'POST',
            body: JSON.stringify({
                product_id: found.product.id,
                ...(typed === null ? { add: 1 } : { counted_qty: typed }),
                scanned_barcode: code,
                actor_label: RAI.invActor()
            })
        });
        const data = await resp.json();
        if (!resp.ok) { RAI.beep(true); RAI.countFeedback(data.error || 'Could not record that count.', 'red'); return; }

        RAI.beep();
        const counted = Number(data.counted_qty);
        const v = Number(data.variance);
        RAI.countFeedback(
            `${found.product.name}: ${RAI.formatQty(counted)} counted${typed === null ? ' (scan again to add 1, or change the number below)' : ''}. ` +
            (v === 0 ? 'Matches the system.' : `System has ${RAI.formatQty(data.expected_qty)} (${v > 0 ? '+' : ''}${RAI.formatQty(v)}).`),
            v === 0 ? 'green' : 'amber');

        if (qtyEl) qtyEl.value = '';
        RAI.loadCount();
    };

    /** One more / one less on a counted line, without typing. */
    RAI.bumpCountLine = function (productId, delta) {
        const line = RAI.count.lines.find(l => l.product_id === productId);
        if (!line) return;
        const next = Math.max(0, Math.round((Number(line.counted_qty) + delta) * 10000) / 10000);
        if (next === Number(line.counted_qty)) return;
        line.counted_qty = next;   // show it at once
        RAI.renderCountLines();
        // Quick taps are saved once, as the final number, so they cannot arrive out of order.
        RAI.count.bumpTimers = RAI.count.bumpTimers || {};
        clearTimeout(RAI.count.bumpTimers[productId]);
        RAI.count.bumpTimers[productId] = setTimeout(() => {
            delete RAI.count.bumpTimers[productId];
            RAI.setCountLine(productId, line.counted_qty);
        }, 500);
    };

    /** Change a counted number on the line (a miscount, or a shelf counted by hand). */
    RAI.setCountLine = async function (productId, value) {
        if (!RAI.count.session || !RAI.requireActor()) return;
        const n = parseFloat(value);
        if (!Number.isFinite(n) || n < 0) { RAI.countFeedback('The quantity must be 0 or more.', 'amber'); RAI.loadCount(); return; }
        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/counts/${RAI.count.session.id}/lines`, {
            method: 'POST', body: JSON.stringify({ product_id: productId, counted_qty: n, actor_label: RAI.invActor() })
        });
        const data = await resp.json();
        if (!resp.ok) { RAI.countFeedback(data.error || 'Could not change that count.', 'red'); }
        RAI.loadCount();
    };

    RAI.countFeedback = function (message, tone) {
        const el = document.getElementById('inv-count-feedback');
        if (!el) return;
        const map = {
            green: 'bg-green-50 border-green-200 text-green-800',
            amber: 'bg-amber-50 border-amber-200 text-amber-800',
            red:   'bg-red-50 border-red-200 text-red-700'
        };
        el.innerHTML = `<div class="border rounded-lg px-4 py-3 text-sm ${map[tone] || map.amber}">${RAI.esc(message)}</div>`;
    };

    RAI.removeCountLine = async function (lineId) {
        if (!RAI.count.session) return;
        const resp = await RAI.api(
            `/store/${RAI.ctx.slug}/inventory/counts/${RAI.count.session.id}/lines/${lineId}`, { method: 'DELETE' });
        if (!resp.ok) { const d = await resp.json(); alert(d.error || 'Could not remove that line.'); return; }
        RAI.loadCount();
    };

    RAI.commitCount = async function () {
        if (!RAI.count.session || !RAI.requireActor()) return;
        const variances = RAI.count.lines.filter(l => Number(l.live_variance) !== 0).length;
        const msg = variances
            ? `Commit this count? ${variances} item${variances === 1 ? '' : 's'} will be adjusted.`
            : 'Commit this count? Everything matches, so no stock will change.';
        if (!confirm(msg)) return;

        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/counts/${RAI.count.session.id}/commit`, {
            method: 'POST',
            body: JSON.stringify({ actor_label: RAI.invActor() })
        });
        const data = await resp.json();
        if (!resp.ok) { alert(data.error || 'Could not commit that count.'); return; }

        alert(data.message);
        RAI.count.session = null;
        RAI.count.lines = [];
        RAI.loadCount();
        RAI.loadInvSummary();
    };

    RAI.cancelCount = async function () {
        if (!RAI.count.session || !RAI.requireActor()) return;
        const reason = await RAI.askReason('Why is this count being cancelled?',
            ['Started by mistake', 'Picked the wrong manufacturer or category', 'Will count again later', 'Count was interrupted']);
        if (reason === null) return;
        if (!reason.trim()) { alert('A reason is required.'); return; }

        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/counts/${RAI.count.session.id}/cancel`, {
            method: 'POST',
            body: JSON.stringify({ actor_label: RAI.invActor(), reason })
        });
        const data = await resp.json();
        if (!resp.ok) { alert(data.error || 'Could not cancel that count.'); return; }

        RAI.count.session = null;
        RAI.count.lines = [];
        RAI.loadCount();
    };

    // ============================================================
    // PHASE 4 — TRANSFERS: ship (leaves the source, in transit) and
    // receive (lands at the destination, closes the transfer out).
    // ============================================================

    RAI.transfer = { locations: [] };

    /**
     * Switches between the Ship and Receive halves of the Transfer tab, and
     * loads whatever that half needs. Kept as one entry point (rather than
     * two separate view-switch cases) because both halves share the location
     * pickers and the same "in transit" concept, and a driver shipped from
     * here can just as easily be the person standing at Receive a minute
     * later.
     */
    RAI.showTransferMode = function (mode) {
        inv.trMode = mode;
        document.getElementById('inv-tr-ship-panel').classList.toggle('hidden', mode !== 'ship');
        document.getElementById('inv-tr-receive-panel').classList.toggle('hidden', mode !== 'receive');
        document.querySelectorAll('.tr-mode-btn').forEach(b => {
            const on = b.dataset.trmode === mode;
            b.classList.toggle('border-blue-600', on);
            b.classList.toggle('text-blue-700', on);
            b.classList.toggle('border-transparent', !on);
            b.classList.toggle('text-gray-500', !on);
        });

        RAI.loadTransfers();
        if (mode === 'ship') {
            RAI.loadDrivers();
            RAI.renderTransferBasket();
        } else {
            RAI.loadIncomingTransfers();
            RAI.renderReceiveBasket();
        }
    };

    RAI.loadTransfers = async function () {
        if (!RAI.transfer.locations.length) {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/locations`);
            if (resp.ok) {
                const data = await resp.json();
                RAI.transfer.locations = data.locations || [];
            }
            const here = RAI.invLocationId();
            for (const id of ['inv-tr-from', 'inv-tr-to']) {
                const sel = document.getElementById(id);
                if (!sel) continue;
                sel.innerHTML = RAI.transfer.locations.map(l =>
                    `<option value="${l.id}"${id === 'inv-tr-from' && l.id === here ? ' selected' : ''}>${RAI.esc(l.name)}</option>`
                ).join('');
            }
        }

        const status = (document.getElementById('inv-tr-history-filter') || {}).value || '';
        const q = status ? `&status=${encodeURIComponent(status)}` : '';
        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/transfers?location_id=${RAI.invLocationId()}&limit=50${q}`);
        const body = document.getElementById('inv-tr-body');
        if (!body) return;
        if (!resp.ok) { body.innerHTML = '<tr><td colspan="8" class="px-4 py-8 text-center text-red-500">Failed to load transfers.</td></tr>'; return; }

        const { transfers } = await resp.json();
        if (!transfers.length) {
            body.innerHTML = '<tr><td colspan="8" class="px-4 py-8 text-center text-gray-400">No transfers yet.</td></tr>';
            return;
        }
        const statusPill = t => {
            if (t.status === 'in_transit') return '<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-700">In transit</span>';
            if (t.status === 'cancelled') return '<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-gray-100 text-gray-500">Cancelled</span>';
            return t.discrepancy
                ? '<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800" title="Received quantity did not match what was shipped">Received — discrepancy</span>'
                : '<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-green-100 text-green-700">Received</span>';
        };
        body.innerHTML = transfers.map(t => `
            <tr class="hover:bg-gray-50">
                <td class="px-4 py-3 text-gray-500 whitespace-nowrap">${new Date(t.created_at).toLocaleString()}</td>
                <td class="px-4 py-3">
                    <div class="font-medium text-gray-800">${RAI.esc((t.products && t.products.name) || '')}</div>
                    <div class="text-xs text-gray-400 font-mono">${RAI.esc((t.products && t.products.sku) || '')}</div>
                </td>
                <td class="px-4 py-3 text-right font-semibold">
                    ${RAI.formatQty(t.quantity)}${t.quantity_received !== null && t.quantity_received !== undefined && Number(t.quantity_received) !== Number(t.quantity)
                        ? `<div class="text-xs font-normal text-amber-600">recv'd ${RAI.formatQty(t.quantity_received)}</div>` : ''}
                </td>
                <td class="px-4 py-3 text-gray-600">${RAI.esc(t.from_location_name || '')}</td>
                <td class="px-4 py-3 text-gray-600">${RAI.esc(t.to_location_name || '')}</td>
                <td class="px-4 py-3 text-gray-600">${RAI.esc(t.driver_name || '')}</td>
                <td class="px-4 py-3">${statusPill(t)}</td>
                <td class="px-4 py-3 text-gray-500">${RAI.esc(t.received_by || t.actor_label || '')}</td>
            </tr>`).join('');
    };

    // ------------------------------------------------------------
    // DRIVERS — a per-company named roster, no login, same idea as typing
    // your own name into actor_label everywhere else in this app.
    // ------------------------------------------------------------

    RAI.loadDrivers = async function () {
        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/transfers/drivers`);
        const sel = document.getElementById('inv-tr-driver');
        if (!sel) return;
        if (!resp.ok) return;
        const { drivers } = await resp.json();
        inv.drivers = drivers || [];
        const current = sel.value;
        sel.innerHTML = inv.drivers.length
            ? inv.drivers.map(d => `<option value="${d.id}">${RAI.esc(d.name)}</option>`).join('')
            : '<option value="">No drivers yet — add one</option>';
        if (inv.drivers.some(d => d.id === current)) sel.value = current;
    };

    RAI.addDriverPrompt = async function () {
        const name = (prompt('Driver name') || '').trim();
        if (!name) return;
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/transfers/drivers`, {
                method: 'POST', body: JSON.stringify({ name })
            });
            const data = await resp.json();
            if (!resp.ok) { alert(data.error || 'Could not add that driver.'); return; }
            await RAI.loadDrivers();
            const sel = document.getElementById('inv-tr-driver');
            if (sel) sel.value = data.driver.id;
        } catch (err) {
            console.error('[Inventory] add driver failed:', err);
            alert('Could not reach the server.');
        }
    };

    // ------------------------------------------------------------
    // SHIP — leaves the source only. The same scan-basket shape used
    // throughout this file: a scan stages a line, the same barcode again
    // adds to it, one Ship writes the whole list. Kept as its own basket
    // rather than folded into inv.basket because a transfer carries two
    // locations and a driver, not one, and switching any of them mid-basket
    // invalidates every on-hand number already staged.
    // ------------------------------------------------------------

    RAI.transferLocations = function () {
        return {
            from: (document.getElementById('inv-tr-from') || {}).value || '',
            to: (document.getElementById('inv-tr-to') || {}).value || ''
        };
    };

    /** From or To changed. Staged on-hand figures were read at the old From, so they cannot follow. */
    RAI.onTransferLocationChange = function () {
        if (inv.trBasket.length && !confirm('Changing the location clears the list you have scanned so far. Continue?')) {
            RAI.loadTransfers();
            return;
        }
        inv.trBasket = [];
        inv.trActiveProductId = null;
        RAI.renderTransferBasket();
        RAI.transferResult('');
        RAI.loadTransfers();
    };

    RAI.transferScan = async function (rawCode) {
        const code = String(rawCode || '').trim();
        const input = document.getElementById('inv-tr-scan');
        if (input) input.value = '';
        if (!code) return;
        if (!RAI.requireActor('inv-tr-result')) return;

        const { from, to } = RAI.transferLocations();
        if (!from || !to) { RAI.transferResult('Choose both a source and a destination first.', 'amber'); return; }
        if (from === to) { RAI.transferResult('Source and destination must be different.', 'amber'); return; }

        if (inv.busy) return;
        inv.busy = true;
        try {
            const lookup = await RAI.api(RAI.lookupUrl(code, 'transfer', { location: from }));
            const found = await lookup.json();
            if (lookup.status === 300) { RAI.beep(true); RAI.transferResult('That barcode is on more than one item — use the Scan tab to identify it, then search here by part number.', 'amber'); return; }
            if (!lookup.ok) { RAI.beep(true); RAI.transferResult((found.error || 'No product matches that code.') + RAI.noteScanIssue(found, true), 'red'); return; }

            RAI.addToTransferBasket(found.product, code);
        } catch (err) {
            console.error('[Inventory] transfer scan failed:', err);
            RAI.transferResult('Could not reach the server. Scan again.', 'red');
        } finally {
            inv.busy = false;
            if (input) input.focus();
        }
    };

    RAI.addToTransferBasket = function (product, code) {
        const existing = inv.trBasket.find(l => l.product_id === product.id);
        if (existing) {
            existing.quantity = round4(existing.quantity + 1);
            existing.error = null;
        } else {
            inv.trBasket.unshift({
                product_id: product.id,
                name: product.name,
                sku: product.sku,
                code: code,
                on_hand: product.level ? Number(product.level.on_hand) : null,
                quantity: 1,
                error: null
            });
        }
        inv.trBasket.sort((a, b) => (a.product_id === product.id ? -1 : b.product_id === product.id ? 1 : 0));
        inv.trActiveProductId = product.id;
        RAI.beep();
        RAI.transferResult('');
        RAI.renderTransferBasket();
    };

    RAI.setTransferLineQty = function (productId, value) {
        const line = inv.trBasket.find(l => l.product_id === productId);
        if (!line) return;
        const n = parseFloat(value);
        if (!Number.isFinite(n) || n < 0) return;
        if (n === 0) { RAI.removeTransferLine(productId); return; }
        line.quantity = round4(n);
        line.error = null;
        RAI.renderTransferBasket();
    };

    RAI.bumpTransferLine = function (productId, delta) {
        const line = inv.trBasket.find(l => l.product_id === productId);
        if (!line) return;
        const next = round4(line.quantity + delta);
        if (next <= 0) { RAI.removeTransferLine(productId); return; }
        line.quantity = next;
        line.error = null;
        RAI.renderTransferBasket();
    };

    RAI.removeTransferLine = function (productId) {
        inv.trBasket = inv.trBasket.filter(l => l.product_id !== productId);
        if (inv.trActiveProductId === productId) inv.trActiveProductId = null;
        RAI.renderTransferBasket();
    };

    RAI.clearTransferBasket = function () {
        if (inv.trBasket.length > 1 && !confirm('Clear everything scanned but not yet shipped?')) return;
        inv.trBasket = [];
        inv.trActiveProductId = null;
        RAI.renderTransferBasket();
        const input = document.getElementById('inv-tr-scan');
        if (input) input.focus();
    };

    RAI.renderTransferBasket = function () {
        const el = document.getElementById('inv-tr-basket-list');
        const count = document.getElementById('inv-tr-basket-count');
        const post = document.getElementById('inv-tr-basket-post');
        if (!el) return;

        const units = inv.trBasket.reduce((s, l) => s + Number(l.quantity || 0), 0);
        if (count) count.textContent = inv.trBasket.length
            ? `— ${inv.trBasket.length} item(s), ${RAI.formatQty(units)} unit(s)` : '';
        if (post) post.disabled = inv.trBasket.length === 0;

        if (!inv.trBasket.length) {
            el.innerHTML = '<div class="px-5 py-8 text-center text-gray-400 text-sm">Nothing scanned yet.</div>';
            return;
        }

        el.innerHTML = inv.trBasket.map(l => `
            <div class="px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-2 ${l.product_id === inv.trActiveProductId ? 'bg-blue-50' : ''}">
                <div class="basis-full sm:basis-0 sm:flex-1 min-w-0">
                    <div class="font-medium text-gray-800 sm:truncate">${RAI.esc(l.name)}</div>
                    <div class="text-xs text-gray-500">
                        ${RAI.esc(l.sku || '')}
                        ${l.on_hand !== null && l.on_hand !== undefined ? ` · on hand ${RAI.formatQty(l.on_hand)} at source` : ''}
                    </div>
                    ${l.error ? `<div class="text-xs text-red-600 mt-1">${RAI.esc(l.error)}</div>` : ''}
                </div>
                <div class="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                    <button onclick="RAI.bumpTransferLine('${l.product_id}', -1)" type="button"
                        class="w-11 h-11 rounded-lg bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-800 text-xl font-semibold">&minus;</button>
                    <input type="number" step="0.5" min="0" value="${l.quantity}"
                        onchange="RAI.setTransferLineQty('${l.product_id}', this.value)"
                        onfocus="this.select()"
                        aria-label="Move how many of ${RAI.esc(l.name)}"
                        class="w-20 h-11 border rounded-lg px-2 py-1.5 text-center text-lg focus:ring-2 focus:ring-blue-500 focus:outline-none">
                    <button onclick="RAI.bumpTransferLine('${l.product_id}', 1)" type="button"
                        class="w-11 h-11 rounded-lg bg-gray-100 hover:bg-gray-200 active:bg-gray-300 text-gray-800 text-xl font-semibold">+</button>
                    <button onclick="RAI.removeTransferLine('${l.product_id}')" type="button" title="Take this off the list"
                        class="w-11 h-11 ml-auto sm:ml-5 rounded-lg border border-gray-200 text-gray-400 hover:text-red-600 hover:border-red-300" aria-label="Take ${RAI.esc(l.name)} off the list"><i class="fas fa-trash-can" aria-hidden="true"></i></button>
                </div>
            </div>`).join('');
    };

    /**
     * Write the whole staged list as one batch. Lines that fail (almost
     * always a shortfall at the source) stay on the list carrying their
     * reason, same discipline as commitBasket. Every line ends up
     * 'in_transit' with the chosen driver -- nothing reaches the destination
     * until someone there receives it.
     */
    RAI.commitTransferBasket = async function () {
        if (!inv.trBasket.length || inv.busy) return;
        if (!RAI.requireActor('inv-tr-result')) return;

        const { from, to } = RAI.transferLocations();
        if (!from || !to) { RAI.transferResult('Choose both a source and a destination first.', 'amber'); return; }
        if (from === to) { RAI.transferResult('Source and destination must be different.', 'amber'); return; }

        const driverId = (document.getElementById('inv-tr-driver') || {}).value || '';
        if (!driverId) { RAI.transferResult('Select a driver for this shipment first.', 'amber'); return; }

        inv.busy = true;
        const post = document.getElementById('inv-tr-basket-post');
        if (post) { post.disabled = true; post.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Shipping'; }

        const reason = (document.getElementById('inv-tr-reason') || {}).value || '';
        const sending = inv.trBasket.slice();

        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/transfers/bulk`, {
                method: 'POST',
                body: JSON.stringify({
                    from_location_id: from,
                    to_location_id: to,
                    driver_id: driverId,
                    actor_label: RAI.invActor(),
                    reason,
                    transfers: sending.map(l => ({
                        product_id: l.product_id,
                        quantity: l.quantity,
                        scanned_barcode: l.code
                    }))
                })
            });
            const data = await resp.json();
            const results = data.results || [];

            const failed = [];
            results.forEach((r, i) => {
                const line = sending[i];
                if (!line) return;
                if (!r.ok) { line.error = r.error || 'Could not be shipped.'; failed.push(line); }
            });
            if (!results.length && !resp.ok) {
                sending.forEach(l => { l.error = data.error || 'Could not be shipped.'; });
                inv.trBasket = sending;
            } else {
                inv.trBasket = failed;
            }

            const posted = results.filter(r => r.ok).length;
            RAI.beep(failed.length > 0);
            RAI.transferResult(
                failed.length
                    ? `${posted} shipped, ${failed.length} still to sort out — fix the quantity and ship again.`
                    : `${posted} item(s) shipped — in transit.`,
                failed.length ? 'amber' : 'green');

            RAI.renderTransferBasket();
            RAI.loadTransfers();
            RAI.loadInvSummary();
        } catch (err) {
            console.error('[Inventory] transfer post failed:', err);
            RAI.transferResult('Could not reach the server. Nothing was shipped — everything is still on the list.', 'red');
        } finally {
            inv.busy = false;
            if (post) { post.disabled = inv.trBasket.length === 0; post.innerHTML = '<i class="fas fa-truck mr-1"></i> Ship'; }
            const input = document.getElementById('inv-tr-scan');
            if (input) input.focus();
        }
    };

    RAI.transferResult = function (message, tone) {
        const el = document.getElementById('inv-tr-result');
        if (!el) return;
        if (!message) { el.innerHTML = ''; return; }
        const map = {
            green: 'bg-green-50 border-green-200 text-green-800',
            amber: 'bg-amber-50 border-amber-200 text-amber-800',
            red:   'bg-red-50 border-red-200 text-red-700'
        };
        el.innerHTML = `<div class="border rounded-lg px-4 py-3 text-sm ${map[tone] || map.amber}">${RAI.esc(message)}</div>`;
    };

    // ------------------------------------------------------------
    // RECEIVE — the second half of the trip. Stock only lands here; nothing
    // above this ever touched the destination. Pending shipments are listed
    // oldest-first; scanning a barcode claims the oldest matching one into the
    // receive basket (the same "scan claims the next unstaged line" idea as
    // order-receiving), and a Post credits the destination for whatever was
    // actually staged -- which can differ from what was shipped.
    // ------------------------------------------------------------

    RAI.loadIncomingTransfers = async function () {
        const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/transfers/incoming?location_id=${RAI.invLocationId()}`);
        const badge = document.getElementById('inv-rcv-badge');
        if (!resp.ok) return;
        const { incoming } = await resp.json();
        inv.rcvPending = incoming || [];
        // Anything already staged in the receive basket is claimed -- don't
        // also show it as still pending, or a scan could claim it twice.
        const stagedIds = new Set(inv.rcvBasket.map(l => l.transfer_id));
        const visible = inv.rcvPending.filter(p => !stagedIds.has(p.id));

        if (badge) {
            if (inv.rcvPending.length) { badge.textContent = inv.rcvPending.length; badge.classList.remove('hidden'); }
            else badge.classList.add('hidden');
        }

        const el = document.getElementById('inv-rcv-pending-list');
        if (!el) return;
        if (!visible.length) {
            el.innerHTML = `<div class="px-5 py-8 text-center text-gray-400 text-sm">${inv.rcvPending.length ? 'Everything incoming is already staged below.' : 'Nothing incoming.'}</div>`;
            return;
        }
        el.innerHTML = visible.map(p => `
            <div class="px-4 py-3 flex items-center gap-3">
                <div class="flex-1 min-w-0">
                    <div class="font-medium text-gray-800 truncate">${RAI.esc(p.name || '')}</div>
                    <div class="text-xs text-gray-500">
                        ${RAI.esc(p.sku || '')} · ${RAI.formatQty(p.quantity)} from ${RAI.esc(p.from_location_name || '')}
                        · driver ${RAI.esc(p.driver_name || 'unassigned')} · shipped ${RAI.timeAgo ? RAI.timeAgo(p.shipped_at) : new Date(p.shipped_at).toLocaleString()}
                    </div>
                </div>
                <button onclick="RAI.stagePendingTransfer('${p.id}')" type="button"
                    class="shrink-0 px-3 py-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-sm font-semibold">
                    Receive
                </button>
            </div>`).join('');
    };

    /** Claims one pending line straight from the list, without needing a scan -- for a driver handing over a slip instead of a barcode. */
    RAI.stagePendingTransfer = function (transferId) {
        const pending = inv.rcvPending.find(p => p.id === transferId);
        if (!pending) return;
        RAI.addToReceiveBasket(pending);
    };

    RAI.receiveScan = async function (rawCode) {
        const code = String(rawCode || '').trim();
        const input = document.getElementById('inv-rcv-scan');
        if (input) input.value = '';
        if (!code) return;
        if (!RAI.requireActor('inv-rcv-result')) return;

        if (inv.busy) return;
        inv.busy = true;
        try {
            const lookup = await RAI.api(RAI.lookupUrl(code, 'receive'));
            const found = await lookup.json();
            if (lookup.status === 300) { RAI.beep(true); RAI.receiveResult('That barcode is on more than one item — use the Scan tab to identify it, then receive it from the list below.', 'amber'); return; }
            if (!lookup.ok) { RAI.beep(true); RAI.receiveResult((found.error || 'No product matches that code.') + RAI.noteScanIssue(found, true), 'red'); return; }

            const stagedIds = new Set(inv.rcvBasket.map(l => l.transfer_id));
            const match = inv.rcvPending
                .filter(p => p.product_id === found.product.id && !stagedIds.has(p.id))
                .sort((a, b) => new Date(a.shipped_at) - new Date(b.shipped_at))[0];
            if (!match) { RAI.beep(true); RAI.receiveResult(`No pending incoming transfer for ${found.product.sku || found.product.name} at this location.`, 'amber'); return; }

            RAI.addToReceiveBasket(match);
        } catch (err) {
            console.error('[Inventory] receive scan failed:', err);
            RAI.receiveResult('Could not reach the server. Scan again.', 'red');
        } finally {
            inv.busy = false;
            if (input) input.focus();
        }
    };

    RAI.addToReceiveBasket = function (pending) {
        if (inv.rcvBasket.some(l => l.transfer_id === pending.id)) return;
        inv.rcvBasket.unshift({
            transfer_id: pending.id,
            name: pending.name,
            sku: pending.sku,
            from_location_name: pending.from_location_name,
            driver_name: pending.driver_name,
            quantity_shipped: Number(pending.quantity),
            quantity: Number(pending.quantity),
            error: null
        });
        RAI.beep();
        RAI.receiveResult('');
        RAI.renderReceiveBasket();
        RAI.loadIncomingTransfers();
    };

    RAI.setReceiveLineQty = function (transferId, value) {
        const line = inv.rcvBasket.find(l => l.transfer_id === transferId);
        if (!line) return;
        const n = parseFloat(value);
        if (!Number.isFinite(n) || n <= 0) return;
        line.quantity = round4(n);
        line.error = null;
        RAI.renderReceiveBasket();
    };

    RAI.removeReceiveLine = function (transferId) {
        inv.rcvBasket = inv.rcvBasket.filter(l => l.transfer_id !== transferId);
        RAI.renderReceiveBasket();
        RAI.loadIncomingTransfers();
    };

    RAI.clearReceiveBasket = function () {
        if (inv.rcvBasket.length > 1 && !confirm('Clear everything staged but not yet received?')) return;
        inv.rcvBasket = [];
        RAI.renderReceiveBasket();
        RAI.loadIncomingTransfers();
        const input = document.getElementById('inv-rcv-scan');
        if (input) input.focus();
    };

    RAI.renderReceiveBasket = function () {
        const el = document.getElementById('inv-rcv-basket-list');
        const count = document.getElementById('inv-rcv-basket-count');
        const post = document.getElementById('inv-rcv-basket-post');
        if (!el) return;

        if (count) count.textContent = inv.rcvBasket.length ? `— ${inv.rcvBasket.length} item(s)` : '';
        if (post) post.disabled = inv.rcvBasket.length === 0;

        if (!inv.rcvBasket.length) {
            el.innerHTML = '<div class="px-5 py-8 text-center text-gray-400 text-sm">Nothing scanned yet.</div>';
            return;
        }

        el.innerHTML = inv.rcvBasket.map(l => {
            const mismatch = Number(l.quantity) !== Number(l.quantity_shipped);
            return `
            <div class="px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                <div class="basis-full sm:basis-0 sm:flex-1 min-w-0">
                    <div class="font-medium text-gray-800 sm:truncate">${RAI.esc(l.name)}</div>
                    <div class="text-xs text-gray-500">
                        ${RAI.esc(l.sku || '')} · from ${RAI.esc(l.from_location_name || '')} · driver ${RAI.esc(l.driver_name || 'unassigned')}
                        · shipped ${RAI.formatQty(l.quantity_shipped)}
                    </div>
                    ${mismatch ? `<div class="text-xs text-amber-600 mt-1"><i class="fas fa-triangle-exclamation mr-1"></i>Will be flagged as a discrepancy</div>` : ''}
                </div>
                <div class="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                    <input type="number" step="0.5" min="0.01" value="${l.quantity}"
                        onchange="RAI.setReceiveLineQty('${l.transfer_id}', this.value)"
                        onfocus="this.select()"
                        aria-label="Quantity actually received for ${RAI.esc(l.name)}"
                        class="w-20 h-11 border rounded-lg px-2 py-1.5 text-center text-lg focus:ring-2 focus:ring-blue-500 focus:outline-none ${mismatch ? 'border-amber-400' : ''}">
                    <button onclick="RAI.removeReceiveLine('${l.transfer_id}')" type="button" title="Take this off the list"
                        class="w-11 h-11 ml-auto sm:ml-5 rounded-lg border border-gray-200 text-gray-400 hover:text-red-600 hover:border-red-300" aria-label="Take ${RAI.esc(l.name)} off the list"><i class="fas fa-trash-can" aria-hidden="true"></i></button>
                </div>
            </div>`;
        }).join('');
    };

    RAI.commitReceiveBasket = async function () {
        if (!inv.rcvBasket.length || inv.busy) return;
        if (!RAI.requireActor('inv-rcv-result')) return;

        inv.busy = true;
        const post = document.getElementById('inv-rcv-basket-post');
        if (post) { post.disabled = true; post.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Receiving'; }

        const sending = inv.rcvBasket.slice();

        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/transfers/receive/bulk`, {
                method: 'POST',
                body: JSON.stringify({
                    location_id: RAI.invLocationId(),
                    actor_label: RAI.invActor(),
                    receipts: sending.map(l => ({ transfer_id: l.transfer_id, quantity: l.quantity }))
                })
            });
            const data = await resp.json();
            const results = data.results || [];

            const failed = [];
            results.forEach((r, i) => {
                const line = sending[i];
                if (!line) return;
                if (!r.ok) { line.error = r.error || 'Could not be received.'; failed.push(line); }
            });
            if (!results.length && !resp.ok) {
                sending.forEach(l => { l.error = data.error || 'Could not be received.'; });
                inv.rcvBasket = sending;
            } else {
                inv.rcvBasket = failed;
            }

            const posted = results.filter(r => r.ok).length;
            const discrepancies = data.discrepancies || 0;
            RAI.beep(failed.length > 0);
            RAI.receiveResult(
                failed.length
                    ? `${posted} received, ${failed.length} still to sort out.`
                    : `${posted} item(s) received${discrepancies ? `, ${discrepancies} flagged as a discrepancy` : ''}.`,
                failed.length ? 'amber' : (discrepancies ? 'amber' : 'green'));

            RAI.renderReceiveBasket();
            RAI.loadIncomingTransfers();
            RAI.loadTransfers();
            RAI.loadInvSummary();
        } catch (err) {
            console.error('[Inventory] receive post failed:', err);
            RAI.receiveResult('Could not reach the server. Nothing was received — everything is still on the list.', 'red');
        } finally {
            inv.busy = false;
            if (post) { post.disabled = inv.rcvBasket.length === 0; post.innerHTML = '<i class="fas fa-check mr-1"></i> Receive'; }
            const input = document.getElementById('inv-rcv-scan');
            if (input) input.focus();
        }
    };

    RAI.receiveResult = function (message, tone) {
        const el = document.getElementById('inv-rcv-result');
        if (!el) return;
        if (!message) { el.innerHTML = ''; return; }
        const map = {
            green: 'bg-green-50 border-green-200 text-green-800',
            amber: 'bg-amber-50 border-amber-200 text-amber-800',
            red:   'bg-red-50 border-red-200 text-red-700'
        };
        el.innerHTML = `<div class="border rounded-lg px-4 py-3 text-sm ${map[tone] || map.amber}">${RAI.esc(message)}</div>`;
    };

    // ============================================================
    // PHASE 5 — CONSUMPTION ANALYTICS
    // ============================================================

    RAI.analyticsQuery = function () {
        const period = (document.getElementById('inv-an-period') || {}).value || 'last_30';
        const allShops = (document.getElementById('inv-an-allshops') || {}).checked;
        const loc = allShops ? '' : `&location_id=${RAI.invLocationId()}`;
        return `period=${encodeURIComponent(period)}${loc}`;
    };

    RAI.loadAnalytics = async function () {
        const q = RAI.analyticsQuery();
        try {
            const [summaryResp, productResp, jobResp] = await Promise.all([
                RAI.api(`/store/${RAI.ctx.slug}/inventory/analytics/summary?${q}`),
                RAI.api(`/store/${RAI.ctx.slug}/inventory/analytics/by-product?${q}&limit=15`),
                RAI.api(`/store/${RAI.ctx.slug}/inventory/analytics/by-job?${q}&limit=15`)
            ]);

            if (summaryResp.ok) {
                const s = await summaryResp.json();
                RAI.setText('inv-an-label', s.period.label);
                RAI.setText('inv-an-value', RAI.money(s.totals.value_used));
                RAI.setText('inv-an-units', RAI.formatQty(s.totals.units_used));
                RAI.renderSparkChart(s.series);
            }

            if (productResp.ok) {
                const p = await productResp.json();
                const body = document.getElementById('inv-an-products');
                body.innerHTML = p.items.length
                    ? p.items.map(i => `
                        <tr class="hover:bg-gray-50">
                            <td class="px-4 py-2">
                                <div class="font-medium text-gray-800">${RAI.esc(i.product_name)}</div>
                                <div class="text-xs text-gray-400 font-mono">${RAI.esc(i.sku || '')}</div>
                            </td>
                            <td class="px-4 py-2 text-right text-gray-600">${RAI.formatQty(i.units_used)}</td>
                            <td class="px-4 py-2 text-right font-semibold">${RAI.money(i.value_used)}</td>
                        </tr>`).join('')
                    : '<tr><td colspan="3" class="px-4 py-8 text-center text-gray-400">Nothing consumed in this period.</td></tr>';
            }

            if (jobResp.ok) {
                const j = await jobResp.json();
                RAI.setText('inv-an-jobs', j.totals.jobs);
                RAI.setText('inv-an-perjob', RAI.money(j.totals.avg_value_per_job));

                const perJobEl = document.getElementById('inv-an-perjob');
                if (perJobEl && perJobEl.parentElement) {
                    let hint = document.getElementById('inv-an-perjob-note');
                    if (!hint) {
                        hint = document.createElement('div');
                        hint.id = 'inv-an-perjob-note';
                        hint.className = 'text-xs text-blue-700 mt-0.5';
                        perJobEl.parentElement.appendChild(hint);
                    }
                    const n = Number(j.totals.jobs_with_unpriced_items || 0);
                    hint.textContent = n ? `${n} job${n === 1 ? '' : 's'} include items your branch prices` : '';
                    hint.classList.toggle('hidden', !n);
                }
                const body = document.getElementById('inv-an-jobs-body');
                body.innerHTML = j.jobs.length
                    ? j.jobs.map(job => `
                        <tr class="hover:bg-gray-50">
                            <td class="px-4 py-2 font-medium text-gray-800">${RAI.esc(job.job_ref)}</td>
                            <td class="px-4 py-2 text-right text-gray-600">${job.distinct_items}</td>
                            <td class="px-4 py-2 text-right font-semibold">${RAI.money(job.value_used)}</td>
                            <td class="px-4 py-2 text-gray-500">${new Date(job.last_used_at).toLocaleDateString()}</td>
                        </tr>`).join('')
                    : `<tr><td colspan="4" class="px-4 py-8 text-center text-gray-400">
                         No job references recorded yet — enter a job or RO number when using stock and it will appear here.
                       </td></tr>`;
            }
        } catch (err) {
            console.error('[refinishAI Inventory] analytics failed:', err);
        }
    };

    /**
     * A small inline bar chart, drawn as SVG. No charting library: this is one
     * series of one number, and a dependency would cost more than it earns.
     */
    RAI.renderSparkChart = function (series) {
        const host = document.getElementById('inv-an-chart');
        if (!host) return;
        if (!series || !series.length) {
            host.innerHTML = '<div class="text-center text-gray-400 py-10 text-sm">No consumption recorded in this period.</div>';
            return;
        }

        const w = Math.max(600, series.length * 18);
        const h = 160, pad = { t: 10, r: 8, b: 26, l: 52 };
        const max = Math.max(...series.map(d => d.value_used), 1);
        const innerW = w - pad.l - pad.r;
        const innerH = h - pad.t - pad.b;
        const barW = Math.max(3, Math.min(28, innerW / series.length - 3));

        const bars = series.map((d, i) => {
            const x = pad.l + (i + 0.5) * (innerW / series.length) - barW / 2;
            const barH = Math.max(1, (d.value_used / max) * innerH);
            const y = pad.t + innerH - barH;
            return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}"
                        rx="2" fill="#1e40af" opacity="0.85">
                        <title>${d.day}: ${RAI.money(d.value_used)} (${RAI.formatQty(d.units_used)} units)</title>
                    </rect>`;
        }).join('');

        const ticks = [0, 0.5, 1].map(f => {
            const y = pad.t + innerH - f * innerH;
            return `<line x1="${pad.l}" y1="${y}" x2="${w - pad.r}" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>
                    <text x="${pad.l - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#9ca3af">${RAI.money(max * f)}</text>`;
        }).join('');

        const first = series[0].day, last = series[series.length - 1].day;
        const labels = `<text x="${pad.l}" y="${h - 8}" font-size="10" fill="#9ca3af">${first}</text>
                        <text x="${w - pad.r}" y="${h - 8}" text-anchor="end" font-size="10" fill="#9ca3af">${last}</text>`;

        host.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img"
                               aria-label="Daily materials consumption">${ticks}${bars}${labels}</svg>`;
    };

    RAI.exportAnalytics = function (group) {
        const url = `${RAI.ctx.apiBase}/store/${RAI.ctx.slug}/inventory/analytics/export?${RAI.analyticsQuery()}&group=${group}`;
        // The endpoint is behind the bearer token, so fetch it and hand the
        // browser a blob rather than navigating to a URL it cannot authorise.
        RAI.api(url.replace(RAI.ctx.apiBase, ''))
            .then(r => r.ok ? r.blob() : Promise.reject(new Error('export failed')))
            .then(blob => {
                const href = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = href;
                a.download = `refinishai-consumption-${group}-${new Date().toISOString().slice(0, 10)}.csv`;
                a.click();
                URL.revokeObjectURL(href);
            })
            .catch(() => alert('Could not export that data.'));
    };

    // ============================================================
    // KITS — a job's materials, expensed together
    //
    // The shape of this view is deliberate: a kit is never applied from the
    // picker. Choosing one opens a priced list of exactly what would leave the
    // shelf, and the commit button stays disabled until there is a repair order
    // to book it against and nothing is blocking. The technician sees the whole
    // consequence before any of it happens.
    // ============================================================

    RAI.kits = { list: [], current: null, preview: null, skipped: new Set(), overrides: {} };

    RAI.loadKits = async function () {
        const host = document.getElementById('inv-kit-list');
        if (!host) return;
        host.innerHTML = '<p class="text-sm text-gray-400 col-span-full">Loading kits…</p>';

        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/kits`);
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error || 'Failed to load kits.');

            RAI.kits.list = data.kits || [];

            if (RAI.kits.list.length === 0) {
                host.innerHTML =
                    '<div class="col-span-full bg-white rounded-xl shadow-sm p-6 text-center">' +
                    '<p class="text-gray-600">No kits are set up for your shop yet.</p>' +
                    '<p class="text-sm text-gray-400 mt-1">' + RAI.esc(RAI.dist()) + ' can build these from the jobs you do most.</p>' +
                    '</div>';
                RAI.loadKitHistory();
                return;
            }

            host.innerHTML = RAI.kits.list.map(kit => {
                // A kit that is not ready is shown, not hidden. Hiding it would
                // make the shop think CHC never set it up; saying so plainly
                // tells them what to ask for.
                const ready = kit.ready;
                return `
                <button onclick="RAI.openKit('${kit.id}')" ${ready ? '' : 'disabled'}
                    class="text-left bg-white rounded-xl shadow-sm p-4 border-2 transition
                           ${ready ? 'border-transparent hover:border-blue-400 cursor-pointer'
                                   : 'border-transparent opacity-60 cursor-not-allowed'}">
                    <div class="flex items-start justify-between gap-2">
                        <h4 class="font-semibold text-gray-800">${RAI.esc(kit.name)}</h4>
                        ${ready
                            ? `<span class="text-xs text-gray-400 whitespace-nowrap">${kit.line_count} item${kit.line_count === 1 ? '' : 's'}</span>`
                            : '<span class="text-xs bg-amber-100 text-amber-800 rounded-full px-2 py-0.5 whitespace-nowrap">Not set up</span>'}
                    </div>
                    ${kit.description ? `<p class="text-sm text-gray-500 mt-1">${RAI.esc(kit.description)}</p>` : ''}
                    <p class="text-sm mt-2 ${ready ? 'text-gray-600' : 'text-amber-700'}">
                        ${ready
                            ? `About ${RAI.money(kit.estimated_cost)} of materials`
                            : `${kit.unresolved_count} item${kit.unresolved_count === 1 ? '' : 's'} not matched to your catalogue — ask ${RAI.esc(RAI.dist())} to finish this one`}
                    </p>
                </button>`;
            }).join('');

            RAI.loadKitHistory();
        } catch (err) {
            host.innerHTML = `<p class="text-sm text-red-600 col-span-full">${RAI.esc(err.message)}</p>`;
        }
    };

    RAI.openKit = function (kitId) {
        const kit = RAI.kits.list.find(k => k.id === kitId);
        if (!kit || !kit.ready) return;

        RAI.kits.current = kit;
        RAI.kits.skipped = new Set();
        RAI.kits.overrides = {};

        RAI.setText('inv-kit-title', kit.name);
        RAI.setText('inv-kit-sub', kit.description || '');
        const panel = document.getElementById('inv-kit-panel');
        if (panel) panel.classList.remove('hidden');

        const mult = document.getElementById('inv-kit-mult');
        if (mult) mult.value = '1';
        RAI.clearKitResult();

        RAI.loadKitPreview();
        panel?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };

    RAI.closeKit = function () {
        RAI.kits.current = null;
        RAI.kits.preview = null;
        document.getElementById('inv-kit-panel')?.classList.add('hidden');
    };

    RAI.bumpKitMultiplier = function (step) {
        const el = document.getElementById('inv-kit-mult');
        if (!el) return;
        const next = Math.round(Math.min(100, Math.max(0.25, (Number(el.value) || 1) + step * 0.25)) * 100) / 100;
        el.value = String(next);
        RAI.loadKitPreview();
    };

    RAI.loadKitPreview = async function () {
        const kit = RAI.kits.current;
        if (!kit) return;

        const body = document.getElementById('inv-kit-lines');
        if (body) body.innerHTML = '<tr><td colspan="5" class="py-3 text-sm text-gray-400">Checking the shelf…</td></tr>';

        const multiplier = Number(document.getElementById('inv-kit-mult')?.value) || 1;

        try {
            const resp = await RAI.api(
                `/store/${RAI.ctx.slug}/inventory/kits/${kit.id}/preview` +
                `?location_id=${RAI.invLocationId()}&multiplier=${encodeURIComponent(multiplier)}`
            );
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error || 'Failed to preview that kit.');

            RAI.kits.preview = data;
            RAI.renderKitPreview();
        } catch (err) {
            if (body) body.innerHTML = `<tr><td colspan="5" class="py-3 text-sm text-red-600">${RAI.esc(err.message)}</td></tr>`;
            RAI.updateKitButton();
        }
    };

    RAI.renderKitPreview = function () {
        const data = RAI.kits.preview;
        const body = document.getElementById('inv-kit-lines');
        if (!data || !body) return;

        body.innerHTML = (data.lines || []).map(line => {
            const skipped = RAI.kits.skipped.has(line.kit_item_id);
            const override = RAI.kits.overrides[line.kit_item_id];
            const qty = override !== undefined ? override : line.quantity;

            // Short and skipped are different colours because they are different
            // problems: one blocks, the other is a choice the operator made.
            const rowClass = skipped ? 'opacity-40'
                : line.blocking ? 'bg-red-50'
                : '';

            return `
            <tr class="border-b last:border-0 ${rowClass}">
                <td class="py-2 pr-3">
                    <span class="font-medium text-gray-800">${RAI.esc(line.name)}</span>
                    <span class="block text-xs text-gray-400">${RAI.esc(line.sku || '')}</span>
                    ${line.category_blocked
                        ? '<span class="block text-xs text-red-600">This location does not stock that category</span>' : ''}
                </td>
                <td class="py-2 pr-3 text-right">
                    <input type="number" min="0" step="0.01" value="${qty}"
                        ${skipped ? 'disabled' : ''}
                        onchange="RAI.setKitQty('${line.kit_item_id}', this.value)"
                        class="border rounded px-2 py-1 w-24 text-right focus:ring-2 focus:ring-blue-500 focus:outline-none">
                    <span class="block text-xs text-gray-400">${RAI.esc(line.unit || 'each')}</span>
                </td>
                <td class="py-2 pr-3 text-right ${line.would_go_negative && !skipped ? 'text-red-600 font-semibold' : 'text-gray-600'}">
                    ${RAI.formatQty(line.on_hand)}
                </td>
                <td class="inv-kit-cost py-2 pr-3 text-right text-gray-700">${RAI.money(qty * line.unit_price)}</td>
                <td class="py-2 pr-3 text-center">
                    <input type="checkbox" data-line="${line.kit_item_id}" ${skipped ? '' : 'checked'}
                        onchange="RAI.toggleKitLine('${line.kit_item_id}')"
                        class="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500">
                </td>
            </tr>`;
        }).join('');

        // Excluded lines are shown, quietly. A technician who knows the job
        // should be able to see that a step was deliberately left out rather
        // than wonder whether the kit is wrong.
        if ((data.excluded || []).length) {
            body.innerHTML += `
            <tr>
                <td colspan="5" class="py-2 text-xs text-gray-400">
                    Not used by your shop: ${data.excluded.map(e => RAI.esc(e.sku)).join(', ')}
                </td>
            </tr>`;
        }

        const warning = document.getElementById('inv-kit-warning');
        if (warning) {
            if (data.blocked_reason) {
                warning.textContent = data.blocked_reason;
                warning.classList.remove('hidden');
            } else {
                warning.classList.add('hidden');
            }
        }

        RAI.updateKitTotal();
        RAI.updateKitButton();
    };

    RAI.setKitQty = function (kitItemId, value) {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0) return;
        RAI.kits.overrides[kitItemId] = n;
        // Keep the row's own cost in step with the quantity just typed, so the
        // lines always add up to the total shown beneath them.
        const line = (RAI.kits.preview?.lines || []).find(l => l.kit_item_id === kitItemId);
        const box = document.querySelector(`#inv-kit-lines input[type="checkbox"][data-line="${kitItemId}"]`);
        const cost = box && box.closest('tr') ? box.closest('tr').querySelector('.inv-kit-cost') : null;
        if (cost && line) cost.textContent = RAI.money(n * line.unit_price);
        RAI.updateKitTotal();
        RAI.updateKitButton();
    };

    /**
     * Ticking a line in or out updates that row in place rather than rebuilding
     * the table. Rebuilding would destroy the checkbox the operator just
     * touched — taking the focus with it, which on a phone closes the keyboard
     * mid-edit and on a desktop loses the tab position.
     */
    RAI.toggleKitLine = function (kitItemId) {
        const skipped = RAI.kits.skipped.has(kitItemId);
        if (skipped) RAI.kits.skipped.delete(kitItemId);
        else RAI.kits.skipped.add(kitItemId);

        const nowSkipped = !skipped;
        const line = (RAI.kits.preview?.lines || []).find(l => l.kit_item_id === kitItemId);
        const box = document.querySelector(`#inv-kit-lines input[type="checkbox"][data-line="${kitItemId}"]`);
        const row = box ? box.closest('tr') : null;

        if (row) {
            row.classList.toggle('opacity-40', nowSkipped);
            row.classList.toggle('bg-red-50', !nowSkipped && !!line?.blocking);
            const qtyInput = row.querySelector('input[type="number"]');
            if (qtyInput) qtyInput.disabled = nowSkipped;
        }

        RAI.updateKitTotal();
        RAI.updateKitButton();
    };

    /** Lines as they will actually be posted, after skips and edits. */
    RAI.kitPlannedLines = function () {
        const data = RAI.kits.preview;
        if (!data) return [];
        return (data.lines || [])
            .filter(l => !RAI.kits.skipped.has(l.kit_item_id))
            .map(l => ({
                ...l,
                quantity: RAI.kits.overrides[l.kit_item_id] !== undefined
                    ? RAI.kits.overrides[l.kit_item_id]
                    : l.quantity
            }));
    };

    RAI.updateKitTotal = function () {
        const total = RAI.kitPlannedLines().reduce((s, l) => s + l.quantity * l.unit_price, 0);
        RAI.setText('inv-kit-total', RAI.money(total));
    };

    RAI.updateKitButton = function () {
        const btn = document.getElementById('inv-kit-commit');
        if (!btn) return;

        const job = (document.getElementById('inv-kit-job')?.value || '').trim();
        const planned = RAI.kitPlannedLines();

        // A line the operator skipped cannot block: they have already decided
        // not to take it. Only the lines actually being posted matter.
        const blocked = planned.some(l => l.blocking) || planned.some(l => !(l.quantity > 0));

        btn.disabled = !RAI.kits.preview || !job || planned.length === 0 || blocked;
    };

    RAI.consumeKit = async function () {
        const kit = RAI.kits.current;
        if (!kit || inv.busy) return;
        if (!RAI.requireActor()) return;

        const job = (document.getElementById('inv-kit-job')?.value || '').trim();
        if (!job) return;

        const planned = RAI.kitPlannedLines();
        if (planned.length === 0) return;

        const btn = document.getElementById('inv-kit-commit');
        inv.busy = true;
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Expensing…'; }

        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/kits/${kit.id}/consume`, {
                method: 'POST',
                body: JSON.stringify({
                    location_id: RAI.invLocationId(),
                    job_ref: job,
                    actor_label: RAI.invActor(),
                    multiplier: Number(document.getElementById('inv-kit-mult')?.value) || 1,
                    note: (document.getElementById('inv-kit-note')?.value || '').trim() || undefined,
                    // Send every line explicitly, so a skip or an edit made on
                    // screen is exactly what the server posts. Relying on the
                    // multiplier alone would silently discard both.
                    lines: (RAI.kits.preview.lines || []).map(l => ({
                        kit_item_id: l.kit_item_id,
                        skip: RAI.kits.skipped.has(l.kit_item_id),
                        quantity: RAI.kits.overrides[l.kit_item_id] !== undefined
                            ? RAI.kits.overrides[l.kit_item_id]
                            : l.quantity
                    }))
                })
            });
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error || 'Failed to expense that kit.');

            RAI.showKitResult('ok', data.message +
                (data.replenishments_drafted ? ` ${data.replenishments_drafted} item(s) added to the reorder list.` : ''));

            const jobEl = document.getElementById('inv-kit-job');
            const noteEl = document.getElementById('inv-kit-note');
            if (jobEl) jobEl.value = '';
            if (noteEl) noteEl.value = '';

            RAI.kits.skipped = new Set();
            RAI.kits.overrides = {};

            await RAI.loadKitPreview();          // on-hand has moved
            await RAI.loadKitHistory();
            RAI.loadInvSummary();
        } catch (err) {
            RAI.showKitResult('error', err.message);
        } finally {
            inv.busy = false;
            if (btn) btn.innerHTML = '<i class="fas fa-check mr-1"></i> Expense to job';
            RAI.updateKitButton();
        }
    };

    /**
     * The outcome of a commit, in its own banner.
     *
     * It cannot share the warning banner: the commit reloads the preview to
     * pick up the new on-hand, and the renderer clears that banner every time.
     * A confirmation the operator never sees is worse than none, because they
     * cannot tell whether the job was booked.
     */
    RAI.showKitResult = function (kind, message) {
        const el = document.getElementById('inv-kit-result');
        if (!el) return;
        el.className = kind === 'ok'
            ? 'mb-4 p-3 rounded-lg text-sm bg-green-50 border border-green-200 text-green-800'
            : 'mb-4 p-3 rounded-lg text-sm bg-red-50 border border-red-200 text-red-800';
        el.textContent = message;
    };

    RAI.clearKitResult = function () {
        const el = document.getElementById('inv-kit-result');
        if (el) { el.textContent = ''; el.className = 'hidden mb-4 p-3 rounded-lg text-sm'; }
    };

    RAI.loadKitHistory = async function () {
        const host = document.getElementById('inv-kit-recent');
        if (!host) return;

        try {
            const resp = await RAI.api(
                `/store/${RAI.ctx.slug}/inventory/kits/consumptions?location_id=${RAI.invLocationId()}&limit=10`
            );
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error || '');

            const rows = data.consumptions || [];
            if (rows.length === 0) { host.innerHTML = ''; return; }

            host.innerHTML = `
            <div class="bg-white rounded-xl shadow-sm p-4">
                <h4 class="font-semibold text-gray-800 mb-3">Recently expensed</h4>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm">
                        <thead class="text-left text-gray-500 border-b">
                            <tr>
                                <th class="py-2 pr-3">Job</th>
                                <th class="py-2 pr-3">Kit</th>
                                <th class="py-2 pr-3 text-right">Items</th>
                                <th class="py-2 pr-3 text-right">Cost</th>
                                <th class="py-2 pr-3">By</th>
                                <th class="py-2 pr-3">When</th>
                                <th class="py-2 pr-3"></th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rows.map(r => `
                            <tr class="border-b last:border-0">
                                <td class="py-2 pr-3 font-medium text-gray-800">${RAI.esc(r.job_ref)}</td>
                                <td class="py-2 pr-3 text-gray-600">${RAI.esc(r.kit_name)}${Number(r.multiplier) !== 1 ? ` &times;${r.multiplier}` : ''}</td>
                                <td class="py-2 pr-3 text-right text-gray-600">${r.line_count}</td>
                                <td class="py-2 pr-3 text-right text-gray-700">${RAI.money(r.total_cost)}</td>
                                <td class="py-2 pr-3 text-gray-500">${RAI.esc(r.actor_label || '')}</td>
                                <td class="py-2 pr-3 text-gray-400">${new Date(r.created_at).toLocaleString()}</td>
                                <td class="py-2 pr-3 text-right">
                                    <button onclick="RAI.openKitBillingDoc('${r.id}')" class="text-xs text-blue-600 hover:text-blue-800 font-semibold whitespace-nowrap">
                                        <i class="fas fa-file-invoice mr-1"></i>Billing backup
                                    </button>
                                </td>
                            </tr>`).join('')}
                        </tbody>
                    </table>
                </div>
            </div>`;
        } catch (err) {
            host.innerHTML = '';
        }
    };

    /**
     * The itemized materials backup for one kit job — a document formatted to
     * attach alongside the shop's own quote or invoice when submitting to an
     * insurance company, so the materials line on that estimate has something
     * to point to. Opened in a new tab; printing it or using the browser's
     * "Save as PDF" is the shop's own next step.
     *
     * Fetched with the console's own auth (RAI.api adds the bearer token,
     * which a plain link could not) and handed to the browser as a blob URL
     * rather than document.write, so the new tab gets a real, printable page.
     */
    RAI.openKitBillingDoc = async function (consumptionId) {
        try {
            const resp = await RAI.api(`/store/${RAI.ctx.slug}/inventory/kits/consumptions/${consumptionId}/billing-doc`);
            if (!resp.ok) {
                const data = await resp.json().catch(() => ({}));
                alert(data.error || 'Failed to build that document.');
                return;
            }
            const html = await resp.text();
            const blob = new Blob([html], { type: 'text/html' });
            const url = URL.createObjectURL(blob);
            window.open(url, '_blank');
        } catch (err) {
            alert('Failed to build that document.');
        }
    };

    // ============================================================
    // SHARED
    // ============================================================

    /** Every write is attributed; refuse politely rather than posting anonymously. */
    RAI.requireActor = function (targetId) {
        if (RAI.invActor()) return true;
        const message = 'Enter your name at the top first — it is what records who did this.';
        if (targetId && document.getElementById(targetId)) {
            document.getElementById(targetId).innerHTML =
                `<div class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-4 py-3 text-sm">${message}</div>`;
        } else {
            alert(message);
        }
        const el = document.getElementById('inv-actor');
        if (el) el.focus();
        return false;
    };

    RAI.money = function (n) {
        return '$' + Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    };

})();
