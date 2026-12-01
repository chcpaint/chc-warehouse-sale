/**
 * public/help-content.js -- every how-to answer in one place.
 *
 * Used by the Help page (/help) and by the help assistant (the round button,
 * bottom right). Edit an answer here and both change. Plain text only.
 */
window.RAI_HELP = {
    updated: '2026-11-23',
    support: { name: 'Adam Berube', email: 'adam@chcpaint.com' },
    areas: [
        {
            id: 'start', title: 'Getting started', audience: 'shop',
            items: [
                { q: 'How do I sign in to my shop\'s console?', k: 'login sign in access code password location start',
                  a: 'Go to your shop\'s address (for example chcsale.com/store/your-shop). Enter your access code, or your email and password if your shop uses individual logins, then pick your location and press Enter.' },
                { q: 'I forgot my password. How do I reset it?', k: 'forgot password reset locked out',
                  a: 'On the sign-in screen choose "Forgot password", enter your email and follow the link we send. The link expires, so use it soon. If your shop uses one shared access code, ask your manager or your distributor for it.' },
                { q: 'How do I switch to another location?', k: 'switch location shop change branch',
                  a: 'Sign out from the menu and sign back in, then pick the other location. If your account is tied to one location, you will only ever see that one.' },
                { q: 'Where is the menu?', k: 'menu navigation sidebar hamburger find',
                  a: 'On a computer the menu is down the left side (or the tabs across the top in the classic look). On a phone or tablet, press the three-line button at the top left.' },
                { q: 'What is the Today screen?', k: 'today home dashboard what needs',
                  a: 'Today opens first in the new look. It shows what needs a person: items below their minimum, reorders waiting for approval, orders out for delivery or in progress, and your recent orders. It only reads your data; it never changes anything.' }
            ]
        },
        {
            id: 'ordering', title: 'Ordering', audience: 'shop',
            items: [
                { q: 'How do I place an order?', k: 'order place buy checkout submit products cart',
                  a: 'Open Products, add items to the Cart (search, filter by brand or category, or scan a barcode into the scan box), then open the Cart, check quantities, fill in the order details and press Place Order.' },
                { q: 'Can I scan a barcode to add an item to my cart?', k: 'scan barcode add cart scanner camera',
                  a: 'Yes. On Products, click into the scan box and scan the item\'s barcode or shelf label with a USB or Bluetooth scanner, or type the part number and press Enter. Scanning the same item again adds another.' },
                { q: 'When do I need a PO number?', k: 'po purchase order number required',
                  a: 'Your shop\'s PO rule is set by your distributor. If the cart asks for a PO number, the order cannot be sent without one; some accounts only need it above a dollar amount.' },
                { q: 'Who else sees my cart?', k: 'cart shared team others',
                  a: 'The cart is shared by everyone signed in to your shop\'s account, so a teammate can add to it and one person can send it.' },
                { q: 'How do I see my past orders and invoices?', k: 'order history past invoices status track',
                  a: 'Open Order History. Each order shows its status (for example Processing, Out for delivery, Closed) and, once your distributor uploads it, the invoice to download.' },
                { q: 'Why does my order say a manager needs to approve it?', k: 'approval manager approve passcode limit hold rule needs manager lock',
                  a: 'Your shop has ordering rules turned on: an order limit, a stock limit, orders on hold, or items that need a manager (shown with a lock). The screen shows the order, its total and which rule it hit. A manager can type their approval passcode to send it now, or you can press Send for manager approval. Nothing goes to your distributor until a manager approves it.' },
                { q: 'How do I approve or decline an order that is waiting?', k: 'waiting approval release decline approve manager passcode orders',
                  a: 'Open Order History. Orders waiting for a manager are listed at the top. Press Review to see the order and its total as it stands now, then enter your approval passcode and press Approve and send, or Decline with a reason the person who asked will see.' },
                { q: 'How do I change my shop\'s ordering rules or passcodes?', k: 'ordering rules limit hold passcode change settings manager staff items equipment',
                  a: 'Open Order History and press Ordering rules, then enter an approval passcode (an owner with their own login goes straight in). You can turn each rule on or off for the whole company or one shop, set the dollar amounts, add or switch off passcodes, and choose which items need a manager. A passcode for one shop only changes that shop. Your distributor can set these up for you too.' },
                { q: 'What does it mean when an order is partial or on backorder?', k: 'partial backorder missing short follow up invoice',
                  a: 'Your distributor shipped part of the order and the rest is on backorder. The order shows which items are still to come, and a follow-up invoice is added when they ship.' },
                { q: 'Where are promotions?', k: 'promotions deals sale specials discount',
                  a: 'Open Promotions to see current deals from your distributor. Promotional prices apply in the cart automatically.' },
                { q: 'How do I ask for an item that isn\'t on my list?', k: 'request item catalog missing product not on list ask part',
                  a: 'Open Request an Item. Say what you need, add the part number or brand if you have them and up to three photos (the label or the old can), and press Send request. Your distributor adds it to your list and you get an email when it is ready to order, with an Add to cart button on the request. This is only for adding items; for prices or orders, contact your distributor as usual.' },
                { q: 'How do I contact my distributor about an order?', k: 'contact chc distributor supplier message question order help branch',
                  a: 'Open Contact (shown with your distributor\'s name, for example Contact CHC) to see your branch\'s contacts and send a note. For problems with the software itself, use the support email at the bottom of every page.' }
            ]
        },
        {
            id: 'inventory', title: 'Stock (refinishAI Inventory)', audience: 'shop',
            items: [
                { q: 'How do I see what is in stock?', k: 'stock on hand inventory levels see what we have',
                  a: 'Open Stock on Hand, then the Stock tab. Every item shows its on-hand quantity, its minimum and maximum, and whether it is OK, low or out.' },
                { q: 'How do I record that we used something?', k: 'use consume scan out took used take',
                  a: 'Open Stock on Hand, Scan tab, choose Use, put your name in "Working as", and scan each item (scan again to add another). Add a job or RO number if you like, then press Post. Nothing changes until you post.' },
                { q: 'How do I receive a delivery?', k: 'receive delivery arrived deliveries incoming shipment',
                  a: 'Open Stock on Hand, Deliveries. Pick the delivery, scan or tick each item as it comes off the truck, mark anything damaged, short or extra, then close it. Exceptions go to your distributor automatically.' },
                { q: 'How do I count stock?', k: 'count cycle count stocktake physical inventory',
                  a: 'Open Stock on Hand, Count. Choose what to count: everything, one manufacturer (for example PPG or 3M), one PPG paint line such as Envirobase, one category, or one bin. Then scan every item: each scan adds one. For a big shelf, type the number in Qty first, then scan the item once. Fix any number by changing it in the list. Differences are shown before stock is changed, and nothing changes until you commit.' },
                { q: 'Why does tapping a quantity box not bring up the keyboard on my phone?', k: 'keyboard not showing phone quantity box number pad scanner plugged in usb bluetooth',
                  a: 'A barcode scanner plugged into or paired with a phone counts as a keyboard, so the phone hides its own. On the inventory screens, tapping a quantity box opens a number pad instead: tap the number, then Done.' },
                { q: 'Someone made a mistake on a finished count or delivery. Can it be fixed?', k: 'fix count wrong miscount correct delivery received wrong quantity mistake undo',
                  a: 'Yes. Before a count is committed, anyone can change a number in the list. After it is committed, or once a delivery is posted, ask your distributor\'s manager or admin: they correct it from their console, stock moves by the difference, and the change is kept with their name and the reason.' },
                { q: 'A barcode did not scan. Is the item lost?', k: 'barcode did not scan not found no product matches scan issue missing barcode not in catalogue unknown code failed scan',
                  a: 'No. Every scan that finds no item is saved to Scan issues (in Stock on Hand) with the reason: missing barcode, not in your catalogue, switched off, misread or unknown. In the yellow box that appears, enter how many there are and what the item is (the name on the package). Your distributor attaches the barcode or adds the item, and the quantity you entered is posted to stock when they do. Dismiss anything that was just a mis-scan.' },
                { q: 'How do reorders work?', k: 'reorder minimum maximum min max automatic draft approve',
                  a: 'When an item drops below its minimum, a draft reorder is built to bring it back to its maximum. A manager opens Reorder, checks or changes the lines, and presses Approve & send (to your distributor).' },
                { q: 'How do I set an item\'s minimum and maximum?', k: 'set minimum maximum min max level reorder point',
                  a: 'Open Stock on Hand, Stock, find the item and edit its minimum and maximum. Base them on how many you use in the time it takes your distributor to deliver, plus a little extra.' },
                { q: 'How do I move stock to another location?', k: 'transfer move stock another location shop',
                  a: 'Open Stock on Hand, Transfer. Pick the item, the quantity and the location it is going to. The other location receives it when it arrives.' },
                { q: 'How do I print shelf labels?', k: 'print labels shelf barcode label sticker',
                  a: 'Open Stock on Hand, Stock, choose the items and press Print shelf labels. Each label has a barcode your scanners and the kiosk can read.' },
                { q: 'How do I see what we used and when?', k: 'usage history report consumption who used',
                  a: 'Usage shows what was used over time; History shows every stock movement, who made it and why, and can be exported.' },
                { q: 'Can I use my phone to scan?', k: 'phone camera scan iphone android',
                  a: 'Yes. On the Scan screen press Camera and point it at the barcode. A USB or Bluetooth scanner is faster for a lot of items.' }
            ]
        },
        {
            id: 'scanissues', title: 'Scan issues: what the terms mean', audience: 'shop',
            items: [
                { q: 'What is a scan issue?', k: 'scan issue scan issues what is meaning failed scan not found barcode did not scan',
                  a: 'A scan that did not find an item. It is saved automatically, wherever it happened (Stock, Receiving, Deliveries, Counts, Transfers or the kiosk), with who scanned it, where, when, and a reason. A scan-out refused because the count showed too few on hand is saved too. Your distributor puts it right and the quantity you entered is posted to stock, so nothing on the shelf is lost. You see them under Stock on Hand, Scan issues.' },
                { q: 'What does "Missing barcode" mean?', k: 'missing barcode meaning not attached new package box code case code',
                  a: 'The item is in your catalogue, but this barcode is not attached to it yet. It is often a new package design or the barcode on a box or case instead of the single item. Enter how many there are; your distributor attaches the barcode and the next scan finds the item.' },
                { q: 'What does "Not in catalogue" mean?', k: 'not in catalogue catalog meaning not carried item library add item',
                  a: 'The item is on your distributor\'s master list (found by its barcode or part number), but not on your shop\'s list yet. Press Add to my list right there: it goes on your list at the master list price with its barcode, and scanning it again carries on as normal. At the scan-out kiosk the scan is saved instead, and a manager adds it in one tap from Inventory, Scan issues. Your distributor can adjust the price afterwards.' },
                { q: 'What does "Item switched off" mean?', k: 'item switched off inactive removed turned off meaning',
                  a: 'The barcode belongs to an item that has been switched off for your shop, for example one removed from your catalogue. Your distributor decides whether to switch it back on. Enter how many you have so it is not lost meanwhile.' },
                { q: 'What does "Misread barcode" mean?', k: 'misread barcode check digit wrong bad scan dirty label glare meaning',
                  a: 'The code that came through cannot be a real barcode (its check digit is wrong), so the scanner almost certainly misread it, usually because of a creased, dirty or shiny label. Scan it again, or type the part number. Dismiss the misread one.' },
                { q: 'What does "Not enough on hand" mean?', k: 'not enough on hand stock refused scan out kiosk see your manager count zero negative',
                  a: 'The item scanned fine, but your stock count said fewer were on hand than were taken, so the scan-out was refused and nothing came off stock. The goods were there, so the count is out, often because the item was never counted in. Count the item (or enter how many there really are); your manager or distributor sets the right count. If your shop would rather let scan-outs go through and fix counts afterwards, your distributor can allow stock below zero.' },
                { q: 'What does "Unknown code" mean?', k: 'unknown code meaning nothing matches not recognised qr shipping label',
                  a: 'Nothing anywhere matches this code. It may be a product your distributor does not carry yet, a shipping or internal label, or a QR code. Write the name on the package in "What is it?" so it can be identified, or dismiss it if it was not stock.' },
                { q: 'What do Open, Put right and Dismissed mean?', k: 'open put right resolved dismissed status meaning scanned times attempts',
                  a: 'Open: waiting to be put right. Put right: your distributor attached the barcode or added or switched on the item, and posted the quantity to stock. Dismissed: a mis-scan or something that was not stock, so nothing changed. "Scanned 3 times" means the same code failed three times; it is still one issue.' },
                { q: 'How do I dismiss a scan issue?', k: 'dismiss scan issue mis scan mistake remove clear',
                  a: 'Open Stock on Hand, Scan issues and press Dismiss on that line. Use it for a mis-scan or something that is not stock. Nothing in your stock changes.' }
            ]
        },
        {
            id: 'kiosk', title: 'Scan-out kiosk (tablet)', audience: 'shop',
            items: [
                { q: 'How do painters and techs scan out at the kiosk?', k: 'kiosk tablet scan out badge painter tech',
                  a: 'Scan your ID badge (if your shop uses badges), scan each item you take, adjust the quantity if needed, then press Confirm & Done. The screen clears by itself when left idle.' },
                { q: 'How do managers order from the kiosk?', k: 'kiosk place stock order passcode manager',
                  a: 'Press Place Stock Order at the bottom of the kiosk, enter the manager passcode, scan the items to order, and send. The tablet returns to scan-out mode afterwards.' },
                { q: 'A badge or item will not scan at the kiosk. What do I do?', k: 'kiosk badge not working wont scan unknown',
                  a: 'Type the code on the badge or item into the box instead. An item that still does not scan is saved to Scan issues for your manager automatically, so it is not lost; a lost badge can be replaced from the console.' }
            ]
        },
        {
            id: 'kits', title: 'Repair kits and insurance kits', audience: 'shop',
            items: [
                { q: 'What is a repair kit?', k: 'repair kit kits materials job',
                  a: 'A set list of materials for a type of job. Applying a kit to a repair order takes all its materials out of stock in one step.' },
                { q: 'How do I make an insurance kit PDF?', k: 'insurance kit pdf mitchell ccc audatex claim submission',
                  a: 'Open Insurance Kits, choose Add Kit, pick the kit, enter the repair order, claim and vehicle details, and save. You get a numbered PDF itemising the materials to load into your estimating system, and it is kept in your console.' },
                { q: 'Can I change a kit?', k: 'edit kit change kit lines',
                  a: 'If your distributor has turned on Edit Kits for your shop, you can adjust kits there. Otherwise ask your distributor.' }
            ]
        },
        {
            id: 'reports', title: 'Reports and Insights', audience: 'shop',
            items: [
                { q: 'Where are my reports?', k: 'reports spending report by location month',
                  a: 'Open Reports. Choose the shop and the period to see spending, orders and items, and export them.' },
                { q: 'What is Insights?', k: 'insights ai advice suggestions analysis claude',
                  a: 'Insights (on the Reports screen, where your distributor has switched it on) reads a summary of your own numbers and suggests what is going well, what may be worth acting on, and what may be worth a closer look. It is advice only and changes nothing. You can see exactly what was sent.' },
                { q: 'How do I get a purchase report as a PDF?', k: 'pdf purchase report download print by location order item export',
                  a: 'Open Reports, choose the shop (or All shops) and the period, then press Purchase report PDF. It has a summary, then your purchases by location, by order, by item, and each shop\'s own items. Print opens the same report to print. The CSV buttons are unchanged.' },
                { q: 'How do I get my purchases into QuickBooks or Xero?', k: 'quickbooks qbo xero sage accounting export bills import bookkeeping accountant',
                  a: 'Open Reports, choose the shop and period, then press Accounting export. Pick QuickBooks Online, Xero or CSV, enter your account names for PPG paint, sundries and delivery fees and your tax code, and press Download. Each shipped order becomes a bill from your distributor that adds up to the order total. Then import it: in QuickBooks, Expenses, Bills, Import; in Xero, Bills to pay, Import.' },
                { q: 'How do I see PPG paint versus sundries?', k: 'ppg sundries split paint envirobase enviro ehp shopline onechoice deltron delfleet omni by shop compare',
                  a: 'Open Reports. The PPG paint lines vs sundries card splits your item dollars in two: PPG paint lines (Envirobase / EHP, Shopline, OneChoice, Deltron, Delfleet, Omni and other PPG paint) and sundries (everything else). Pick a shop or All shops and a period at the top, then view it by shop, by month, by item or PPG by line, and download any view as a CSV.' },
                { q: 'Are paint suits and other PPG general items counted as PPG?', k: 'paint suit masking paper cups cans general items ppg sundries excluded rebate',
                  a: 'No. PPG-branded general items that are not paint, such as paint suits, masking paper, mixing cups and sticks, cans and lids, spray-out cards and shop equipment, count as sundries, in reports and in PPG rebates. If an item looks to be in the wrong group, tell your distributor and they can correct it.' },
                { q: 'How do I switch parts of my console on or off?', k: 'settings switch on off inventory kiosk kits insights new look reports options owner self serve',
                  a: 'Owners: press Settings at the top of the store. Switch Inventory, the scan-out kiosk, repair kits, insurance kit submissions, Insights, the new look, signed-in-only reports and separate PPG/Sundries invoices on or off, and open Ordering rules and Targets from there. Turning something off never deletes anything. Managers and staff do not see Settings; ask your owner or CHC.' },
                { q: 'How do I set spend targets?', k: 'targets goal budget monthly quarterly yearly ppg sundries total by shop progress',
                  a: 'In Reports, the Targets card. An owner presses Settings, ticks Monthly, Quarterly and/or Yearly, and saves; then Set targets lets you enter a PPG, a Sundries and a Total target for each shop (and for all shops together). Leave any box blank to skip it. Everyone who can see Reports sees how each shop is tracking. "Invoiced" dollars come from CHC\'s actual invoices, after discounts; "on order" is what has not been invoiced yet, at your order prices.' },
                { q: 'Which dates and dollars do the reports use?', k: 'dates dollars before tax order date cancelled basis',
                  a: 'Reports use the order date and item dollars before tax, delivery fee and fuel surcharge. Cancelled orders are not counted. Items still to be priced count as units until they are priced.' },
                { q: 'How is our rebate worked out?', k: 'rebate earned percent monthly quarterly eligible spend',
                  a: 'Where your distributor has set up a rebate, Reports shows it: the rate, what it covers (everything, PPG paint lines, sundries, or chosen brands and categories), and what you have earned each period on item dollars before tax. It is paid separately; nothing is taken off your orders.' },
                { q: 'Why can\'t I see Reports?', k: 'reports missing hidden cannot see',
                  a: 'Some shops limit Reports to people with their own login. Sign in with your own account, or ask your owner to invite you.' }
            ]
        },
        {
            id: 'account', title: 'Your team and account', audience: 'shop',
            items: [
                { q: 'How do I add people to my shop\'s account?', k: 'team invite user add person staff login',
                  a: 'If your shop uses individual logins, the owner opens Team and invites people by email. Each person sets their own password.' },
                { q: 'What is People & activity?', k: 'people activity who ordered signed in spend',
                  a: 'An owner view, where switched on, of who ordered, how much each person spent and who signed in.' },
                { q: 'Where do I manage our subscription?', k: 'billing plans subscription pay',
                  a: 'If your shop is on a paid plan, open Plans & billing. Many shops use the console at no charge.' }
            ]
        },
        {
            id: 'security', title: 'Security, privacy and AI', audience: 'shop',
            items: [
                { q: 'Is our data encrypted?', k: 'encrypted encryption secure https at rest transit data safe',
                  a: 'Yes. Every page and request uses HTTPS, browsers are told to use HTTPS only, and the database and stored files are encrypted on disk by our database host, Supabase.' },
                { q: 'Can another shop see our orders or prices?', k: 'other shop see our data separate isolation privacy customer',
                  a: 'No. Our server checks every request against the signed-in company and location, so one shop cannot read another shop\'s orders, stock or prices.' },
                { q: 'How are passwords protected?', k: 'password stored hashed bcrypt safe',
                  a: 'Passwords are never stored. Only a one-way hash (bcrypt) is kept, so nobody, your distributor included, can read one. Reset links expire, sign-ins end after 12 to 24 hours, and repeated failed sign-ins are slowed down and then blocked.' },
                { q: 'Where is our data kept and is it backed up?', k: 'data location where stored backup backups country canada us',
                  a: 'In the United States (US West), with Supabase for the database and Railway for the app. The database is backed up automatically by Supabase. Scheduled restore drills are being put in place.' },
                { q: 'Is there a record of changes?', k: 'audit trail record changes history who changed',
                  a: 'Yes. Changes your distributor\'s staff make to customers, prices, users and settings are recorded with who, what and when, and every stock movement records who made it.' },
                { q: 'Where does the software use AI?', k: 'ai artificial intelligence where used llm claude anthropic',
                  a: 'In three places only: Insights on the Reports screen (where your distributor has switched it on); price-screenshot reading in the refinishAI Admin Console; and reading the amounts off an uploaded invoice, also in the Admin Console. The last two are used only by distributor staff (invoice reading only where it has been switched on for that customer), and a person checks and saves what they read. Each use is one call, is logged, and cannot change any data by itself. The Help page lists exactly what each one sends.' },
                { q: 'What does Insights send to the AI?', k: 'insights send data privacy what is sent personal',
                  a: 'A summary of your own numbers: order counts and spend, top items and categories, stock levels and kit totals. No names, emails, phone numbers, addresses, PO, repair-order or claim numbers, VINs or notes, and no dollar figures if your shop has pricing hidden.' },
                { q: 'Is this help assistant AI?', k: 'assistant chatbot bot ai help button how does it work',
                  a: 'No. It searches this written guide on your own device and sends nothing anywhere. If it cannot find an answer it gives you the support email.' },
                { q: 'Where is the full help guide?', k: 'help page guide security documentation link menu',
                  a: 'Press "Help, security & AI" at the foot of the left menu. It opens the full guide: how-to answers, security and data protection, and where AI is used.' },
                { q: 'Who do I contact for help?', k: 'contact support email help person phone',
                  a: 'For how-to questions, email info@chcpaint.com. For problems with the software itself, or security questions from your IT team, email Adam Berube at adam@chcpaint.com. The support link is at the bottom of every page.' }
            ]
        },
        {
            id: 'chc', title: 'refinishAI Admin Console', audience: 'chc',
            items: [
                { q: 'How do I add a new customer?', k: 'add company customer new shop create',
                  a: 'Open Companies and press Add Company. Set its name, contact and access code, then add its locations.' },
                { q: 'How do I switch features on or off for a customer?', k: 'modules switch on off features inventory kits new look insights',
                  a: 'In Companies, click the boxes icon on the customer\'s row ("Modules this customer has") and switch each module on or off. A customer who only orders keeps everything off and sees the plain ordering screens.' },
                { q: 'How do I move an order through its stages?', k: 'orders status processing out for delivery closed desk',
                  a: 'Open Orders, pick the order, and set its status as it moves (for example Processing, Out for delivery, Closed). The customer is emailed at the stages your settings call for.' },
                { q: 'How do I record a partial shipment or backorder?', k: 'partial backorder shipment follow up invoice',
                  a: 'On the order, tick Partial / backorder and choose the items still to come. The order then asks for a follow-up invoice when they ship.' },
                { q: 'How do I attach an invoice to an order?', k: 'upload invoice pdf attach',
                  a: 'Open the order and press Upload invoice. The customer can download it from Order History.' },
                { q: 'How do I record what an invoice charged?', k: 'invoice amounts ppg sundries before tax discount read targets true dollars',
                  a: 'Only for customers where an admin has switched Invoice amounts on (Companies, then Modules; off by default). For them, after you upload an invoice, the Invoice amounts box opens. Press Read from invoice to fill in the number, date, PPG and Sundries dollars before tax, subtotal, tax and total; check them against the invoice and press Save. You can also type them. PPG and Sundries must add up to the subtotal. Orders show "Enter invoice amounts" until it is done. These are the after-discount dollars the customer\'s spend targets use.' },
                { q: 'Can customers switch their own options on and off?', k: 'self serve owner settings lock customer manages own modules',
                  a: 'Yes. A customer\'s owner login (for the whole company) has a Settings button in their store for Inventory, the kiosk, kits, insurance kit submissions, Insights, the new look, signed-in-only reports and separate PPG/Sundries invoices. Managers, staff and the shared access code cannot. Sign-in settings stay with CHC. To manage a customer\'s options yourself, open their Modules and untick Owner manages their own options. Paid options still need a subscription.' },
                { q: 'How do I invoice PPG and sundries separately?', k: 'separate ppg sundries two invoices split invoice rebate discount',
                  a: 'For a customer with different discounts or rebates on PPG paint and sundries, open Companies, press Order emails, press Edit on Company recipients and tick Separate PPG and Sundries invoices. Their orders then show an Upload PPG Invoice and an Upload Sundries Invoice button; an order with both shows as needing an invoice until both are in. Uploading the same half again replaces it. Which lines are PPG follows the PPG vs sundries report.' },
                { q: 'How do I handle a customer asking for an item to be added?', k: 'item requests add catalog request complete cant supply phone email text',
                  a: 'Open Item requests. Shops ask from their store; when a customer calls, emails or texts, press the amber Item request button on the Orders screen (or inside an order, where the customer and shop are filled in) so it is on the list too. Please use it instead of messaging Adam. Add the item to their list (Products or Customer Pricing), then press Complete and link it: the customer is emailed that it is ready to order. Can\'t supply asks for a reason, which the customer is told. Who is emailed about new requests lets an admin add someone to cover while you are away.' },
                { q: 'How do I change who gets a customer\'s order emails?', k: 'order emails recipients notify who gets email list shop branch staff left remove edit',
                  a: 'Open Companies and press Order emails on the customer\'s row. Each shop lists everyone who gets its order emails and where each address comes from. Press Edit on a shop to change its people (one per line), its CHC branch or that branch\'s email list, then Save. For CHC staff, Remove from branch stops one branch\'s emails; Left CHC switches off their login so they get no emails at all. Company recipients have their own Edit, with a switch to attach invoices to the customer\'s email (off: they get a link to download it from their store).' },
                { q: 'How do I set a customer\'s prices?', k: 'pricing customer price list discount',
                  a: 'Open Customer Pricing, choose the customer, and edit prices or apply a rule to a brand or category.' },
                { q: 'What are the Item Library and the Master Table?', k: 'item library master table catalogue barcodes',
                  a: 'The Item Library is the distributor\'s reference catalogue that customer lists draw from. The Master Table is where the library is maintained and pushed to customers, barcodes included.' },
                { q: 'How do I put a scan issue right?', k: 'scan issues put right resolve attach barcode add item library missing barcode not in catalogue',
                  a: 'Open Scan issues. Each line says why the scan failed, what the shop said it was and how many. Press Put right and choose: attach the barcode to the item (Missing barcode), add the Item Library item to the shop\'s catalogue at list price (Not in catalogue), switch the item back on (Item switched off), attach it to another item you search for, or dismiss it. In the same step, post the quantity to stock: added, taken out, or set as a count. A shop\'s own admin can only dismiss.' },
                { q: 'How do I fix a count or delivery a shop got wrong?', k: 'correct count miscount delivery received wrong quantity fix stock counts manager',
                  a: 'Counts: on Orders, pick the customer and press Stock counts. Open the count, type the right number next to the item and say why. Deliveries: open the order (its items link) and use Received at the shop. Stock at the shop moves by the difference and the change is kept with your name and reason. Super admins, company admins, the order manager and branch managers can correct; other order-desk accounts can look.' },
                { q: 'How do I give a customer a feature for free?', k: 'comp free billing entitlement',
                  a: 'Open Billing and comp the module for that customer, with a reason and, ideally, a review date.' },
                { q: 'How do I make a customer\'s purchase report PDF?', k: 'purchase report pdf customer by location order item export',
                  a: 'Open Reports, Orders & dollars. Choose the company, a shop or All shops and the period, then press Purchase report PDF: summary, by location, by order, by item and each shop\'s items.' },
                { q: 'How do I see a customer\'s PPG paint versus sundries by shop?', k: 'ppg sundries split report shop customer owner',
                  a: 'Open Reports, then the PPG vs sundries tab. Choose the company, a shop or All shops, and the period. View it by shop, month, item or PPG line and download a CSV. The customer\'s owner sees the same split on their own Reports screen.' },
                { q: 'An item is in the wrong group. How do I fix it?', k: 'ppg sundries wrong group correction override move item',
                  a: 'A super admin can fix it on Reports, PPG vs sundries: press "Move to sundries" or "Move to PPG" on the item, or enter the part number under Corrections. A correction applies to every customer and to PPG or sundries rebates, and is written to the audit log. "Back to the rule" undoes it.' },
                { q: 'How do I pay a rebate on PPG paint only?', k: 'rebate ppg paint only sundries scope set up',
                  a: 'Open Companies, press the % button on the customer, and add a rebate. Under Applies to choose PPG paint lines only (PPG general items such as paint suits are left out) or Sundries only.' },
                { q: 'Is the system up, and are backups working?', k: 'uptime monitor outage down backup restore drill status',
                  a: 'Open Reports, Uptime: every page checked each minute, uptime for 24 hours, 7 and 30 days, incidents, and who gets alerts. Backups run every night and are test-restored automatically; the latest result shows there and on the Help page.' },
                { q: 'How is refinishAI licensed to another distributor?', k: 'license licence distributor onboard platform new distributor usa',
                  a: 'The refinishAI platform team onboards a distributor from the platform console (Distributors): licence terms, its web address, and an invitation for its first super admin. Its customers, staff, branches and catalogue are kept completely separate from every other distributor\'s.' },
                { q: 'How do I see what staff changed?', k: 'audit log changes who did',
                  a: 'Open Audit Log. Every staff change to customers, prices, users and settings is recorded.' },
                { q: 'How do I report on AI use?', k: 'ai usage report export log',
                  a: 'The AI usage log records every AI call. A super admin can download it as a spreadsheet from /api/admin/ai/usage?format=csv while signed in.' },
                { q: 'Can I go back to the classic look?', k: 'classic look old design switch',
                  a: 'Yes, for your own browser: press "Use classic look" at the foot of the menu. "Use new look" switches it back.' }
            ]
        }
    ]
};
