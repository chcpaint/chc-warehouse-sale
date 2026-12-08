const sgMail = require('@sendgrid/mail');
const { feeLinesOf } = require('./fee-rules');

/**
 * Initialize SendGrid with API key.
 * Uses SENDGRID_API_KEY env var, or falls back to SMTP_PASS (which is the API key for SendGrid SMTP).
 */
function initSendGrid() {
    const apiKey = process.env.SENDGRID_API_KEY || process.env.SMTP_PASS;
    if (!apiKey) {
        console.warn('Email: No SendGrid API key. Set SENDGRID_API_KEY or SMTP_PASS.');
        return false;
    }
    sgMail.setApiKey(apiKey);
    return true;
}

let initialized = false;

function ensureInit() {
    if (!initialized) {
        initialized = initSendGrid();
    }
    return initialized;
}

/**
 * Send an order notification email via SendGrid Web API.
 * @param {Object} options
 * @param {string} options.to - Recipient email address
 * @param {Object} options.order - Order object (id, order_number, total, items, etc.)
 * @param {string} options.companyName - Company name
 * @param {string} options.contactName - Person who placed the order
 * @param {string} options.contactEmail - Their email
 * @param {string} options.contactPhone - Their phone (optional)
 * @param {string} options.location - Delivery location (optional)
 * @param {string} options.notes - Order notes (optional)
 */
async function sendOrderNotification(options) {
    if (!ensureInit()) {
        console.warn('Email: Skipping order notification — SendGrid not configured.');
        return { sent: false, reason: 'not_configured' };
    }

    const { to, order, companyName, contactName, contactEmail, contactPhone, poNumber, location, notes, replyTo, hidePricing } = options;

    // `to` may be a single address or an array of manager addresses
    const recipients = (Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!recipients.length) {
        console.warn('Email: No notification email configured for this company.');
        return { sent: false, reason: 'no_recipient' };
    }

    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';

    // Items the branch has to price at pick. Counted from the line items rather
    // than trusting a field on the order, so the email can never disagree with
    // the list printed beneath it.
    const quotedCount = (order.items || []).filter(i => i.price_on_request).length;

    // Build line items HTML. In packing-slip mode (hidePricing) no price or
    // subtotal column is shown at all -- this is what a driver or a receiving
    // shop that isn't meant to see dollar amounts gets.
    const itemsHtml = (order.items || []).map(item => `
        <tr>
            <td style="padding: 8px; border-bottom: 1px solid #eee;">${escHtml(item.name)}</td>
            <td style="padding: 8px; border-bottom: 1px solid #eee;">${escHtml(item.sku || '-')}</td>
            <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: center;">${item.quantity}</td>
            ${hidePricing ? '' : `<td style="padding: 8px; border-bottom: 1px solid #eee; text-align: right;">${item.price_on_request
                ? '<span style="color:#1d4ed8;font-weight:600;">Price on request</span>'
                : '$' + Number(item.unit_price).toFixed(2)}</td>
            <td style="padding: 8px; border-bottom: 1px solid #eee; text-align: right;">${item.price_on_request
                ? '<span style="color:#1d4ed8;font-weight:600;">TO PRICE</span>'
                : '$' + Number(item.subtotal).toFixed(2)}</td>`}
        </tr>
    `).join('');

    // The order note, rendered as its own line within the items table rather
    // than a separate block below it -- so it travels with the list of what
    // was ordered, not as an afterthought under the totals.
    const noteRowHtml = notes ? `
        <tr>
            <td colspan="${hidePricing ? 3 : 5}" style="padding: 8px; background: #f9fafb; border-bottom: 1px solid #eee; font-size: 13px;">
                <strong>Note:</strong> ${escHtml(notes)}
            </td>
        </tr>` : '';

    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #1e40af; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">${hidePricing ? 'Packing Slip — Order Received' : 'Order Received'}</h2>
            <p style="margin: 5px 0 0; opacity: 0.9;">Order #${escHtml(order.order_number || order.id)}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px;">
            <h3 style="color: #374151; margin-top: 0;">Company: ${escHtml(companyName)}</h3>
            <p style="color:#374151; margin:0 0 15px;">${hidePricing
                ? 'Thank you — we\'ve received your order. Here is what will be shipped, for your records.'
                : 'Thank you — we\'ve received your order. Our team will follow up with your invoice for payment. A copy is below for your records.'}</p>

            ${poNumber ? `<div style="margin-bottom: 15px; padding: 12px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px;">
                <strong style="font-size: 16px; color: #1e40af;">PO #: ${escHtml(poNumber)}</strong>
            </div>` : ''}

            ${(!hidePricing && quotedCount) ? `<div style="margin-bottom: 15px; padding: 12px; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 6px;">
                <strong style="font-size: 15px; color: #92400e;">${quotedCount} item${quotedCount === 1 ? '' : 's'} on this order need${quotedCount === 1 ? 's' : ''} pricing</strong>
                <p style="margin: 6px 0 0; color: #92400e; font-size: 13px;">
                    Marked <strong>TO PRICE</strong> below. The total shown excludes them — add the price at pick,
                    once you have a true cost.
                </p>
            </div>` : ''}

            <table style="width: 100%; margin-bottom: 15px;">
                <tr><td style="padding: 4px 0; color: #6b7280;">Ordered by:</td><td style="padding: 4px 0;">${escHtml(contactName)}</td></tr>
                <tr><td style="padding: 4px 0; color: #6b7280;">Email:</td><td style="padding: 4px 0;">${escHtml(contactEmail)}</td></tr>
                ${contactPhone ? `<tr><td style="padding: 4px 0; color: #6b7280;">Phone:</td><td style="padding: 4px 0;">${escHtml(contactPhone)}</td></tr>` : ''}
                ${location ? `<tr><td style="padding: 4px 0; color: #6b7280;">Location:</td><td style="padding: 4px 0;">${escHtml(location)}</td></tr>` : ''}
            </table>

            <h4 style="color: #374151; border-bottom: 2px solid #e5e7eb; padding-bottom: 8px;">Order Items</h4>
            <table style="width: 100%; border-collapse: collapse;">
                <thead>
                    <tr style="background: #f9fafb;">
                        <th style="padding: 8px; text-align: left; font-size: 12px; color: #6b7280;">Product</th>
                        <th style="padding: 8px; text-align: left; font-size: 12px; color: #6b7280;">SKU</th>
                        <th style="padding: 8px; text-align: center; font-size: 12px; color: #6b7280;">Qty</th>
                        ${hidePricing ? '' : `<th style="padding: 8px; text-align: right; font-size: 12px; color: #6b7280;">Price</th>
                        <th style="padding: 8px; text-align: right; font-size: 12px; color: #6b7280;">Subtotal</th>`}
                    </tr>
                </thead>
                <tbody>${itemsHtml}${noteRowHtml}</tbody>
                ${hidePricing ? '' : `<tfoot>
                    <tr>
                        <td colspan="4" style="padding: 6px 8px; text-align: right; color: #6b7280;">Subtotal:</td>
                        <td style="padding: 6px 8px; text-align: right; color: #6b7280;">$${Number(order.subtotal).toFixed(2)}</td>
                    </tr>
                    ${order.tax ? `<tr>
                        <td colspan="4" style="padding: 6px 8px; text-align: right; color: #6b7280;">Tax${order.tax_rate ? ` (${(Number(order.tax_rate) * 100).toFixed(0)}%)` : ''}:</td>
                        <td style="padding: 6px 8px; text-align: right; color: #6b7280;">$${Number(order.tax).toFixed(2)}</td>
                    </tr>` : ''}
                    ${feeLinesOf(order).map(l => `<tr>
                        <td colspan="4" style="padding: 6px 8px; text-align: right; color: #6b7280;">${escHtml(l.label)}:</td>
                        <td style="padding: 6px 8px; text-align: right; color: #6b7280;">$${Number(l.amount).toFixed(2)}</td>
                    </tr>`).join('')}
                    <tr>
                        <td colspan="4" style="padding: 10px 8px; text-align: right; font-weight: bold;">Total:</td>
                        <td style="padding: 10px 8px; text-align: right; font-weight: bold; font-size: 16px; color: #1e40af;">$${Number(order.total).toFixed(2)}</td>
                    </tr>
                </tfoot>`}
            </table>

            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">This is an automated notification from CHC Paint & Auto Body Supplies ordering platform.</p>
        </div>
    </div>`;

    const textItems = (order.items || []).map(i => hidePricing
        ? `  - ${i.name} (${i.sku || 'N/A'}) x${i.quantity}`
        : (i.price_on_request
            ? `  - ${i.name} (${i.sku || 'N/A'}) x${i.quantity} = ** TO PRICE **`
            : `  - ${i.name} (${i.sku || 'N/A'}) x${i.quantity} = $${Number(i.subtotal).toFixed(2)}`)).join('\n');
    const totalsText = hidePricing ? '' : `Subtotal: $${Number(order.subtotal).toFixed(2)}${order.tax ? `\nTax${order.tax_rate ? ` (${(Number(order.tax_rate) * 100).toFixed(0)}%)` : ''}: $${Number(order.tax).toFixed(2)}` : ''}${feeLinesOf(order).map(l => `\n${l.label}: $${Number(l.amount).toFixed(2)}`).join('')}\nTotal: $${Number(order.total).toFixed(2)}`;
    const text = `${hidePricing ? 'Packing Slip — ' : 'New '}Order #${order.order_number || order.id}${(!hidePricing && quotedCount) ? `\n\n*** ${quotedCount} ITEM(S) NEED PRICING — see "TO PRICE" below. The total excludes them. ***` : ''}\nCompany: ${companyName}${poNumber ? `\nPO #: ${poNumber}` : ''}\nOrdered by: ${contactName} (${contactEmail})${location ? `\nLocation: ${location}` : ''}\n\nItems:\n${textItems}${totalsText ? `\n\n${totalsText}` : ''}${notes ? `\n\nNote: ${notes}` : ''}`;

    try {
        await sgMail.send({
            to: recipients,
            from: fromAddress,
            subject: `Order received — ${companyName} order ${order.order_number || order.id}${location ? ', ' + location : ''}`,
            replyTo: replyTo || undefined,
            text,
            html
        });
        console.log(`Email: Order notification sent to ${recipients.join(', ')} for order ${order.order_number || order.id}`);
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Email: Failed to send order notification:', errMsg);
        return { sent: false, reason: 'send_failed', error: errMsg };
    }
}

/**
 * Notify recipients of a shipping-status change on an order: "Out for
 * Delivery" (optionally flagged as a partial shipment with a backorder), or
 * "Closed". This is separate from sendOrderClosed (payment-received /
 * invoice-closed) -- that one is about billing; this one is about the
 * shipment itself, and is what powers CHC's simplified status-step emails.
 * Supports the same packing-slip (hidePricing) mode as sendOrderNotification.
 *
 * @param {Object} options
 * @param {string[]|string} options.to
 * @param {Object} options.order
 * @param {string} options.companyName
 * @param {string} options.statusLabel   already-resolved label (see utils/order-status.js)
 * @param {boolean} [options.isPartialShipment]
 * @param {boolean} [options.hidePricing]
 * @param {string} [options.note]
 * @param {string} [options.replyTo]
 */
async function sendOrderStatusUpdate(options) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const { to, order, companyName, statusLabel, isPartialShipment, backorderItems, hidePricing, note, replyTo } = options;
    const recipients = (Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!recipients.length) return { sent: false, reason: 'no_recipient' };

    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const orderNo = order.order_number || order.id;
    const banner = isPartialShipment ? '#b45309' : '#1e40af';
    const backorderLines = Array.isArray(backorderItems) ? backorderItems : [];

    // Listed by name/qty, never a dollar amount — this notice goes out
    // whether or not the company has pricing hidden (see hide_pricing).
    const backorderListHtml = backorderLines.length
        ? `<ul style="margin:8px 0 0; padding-left:18px;">${backorderLines.map(i =>
            `<li>${escHtml(i.name)}${i.sku ? ` (${escHtml(i.sku)})` : ''} &mdash; ${escHtml(String(i.quantity))} backordered</li>`).join('')}</ul>`
        : '';
    const backorderListText = backorderLines.length
        ? '\n' + backorderLines.map(i => `  - ${i.name}${i.sku ? ` (${i.sku})` : ''} — ${i.quantity} backordered`).join('\n')
        : '';

    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: ${banner}; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">${escHtml(statusLabel)}</h2>
            <p style="margin: 5px 0 0; opacity: 0.9;">Order #${escHtml(orderNo)}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px;">
            <p style="color:#374151;">${escHtml(companyName)} order <strong>#${escHtml(orderNo)}</strong> is now <strong>${escHtml(statusLabel)}</strong>.</p>
            ${isPartialShipment ? `<p style="color:#92400e;background:#fffbeb;border:1px solid #fcd34d;border-radius:6px;padding:12px;">
                Not everything on this order shipped in this delivery — the item(s) below are on backorder and will follow separately.
                ${backorderListHtml}
            </p>` : ''}
            ${note ? `<div style="margin-top:12px;padding:12px;background:#f9fafb;border-radius:6px;"><strong>Note:</strong> ${escHtml(note)}</div>` : ''}
            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">Automated notification from CHC Paint & Auto Body Supplies ordering platform.</p>
        </div>
    </div>`;
    const text = `${statusLabel} — ${companyName} order #${orderNo}.${isPartialShipment ? `\nNot everything on this order shipped in this delivery — the item(s) below are on backorder and will follow separately.${backorderListText}` : ''}${note ? `\n\nNote: ${note}` : ''}`;

    try {
        await sgMail.send({
            to: recipients,
            from: fromAddress,
            subject: `${statusLabel} — ${companyName} order ${orderNo}`,
            replyTo: replyTo || undefined,
            text,
            html
        });
        console.log(`Email: Order status update (${statusLabel}) sent to ${recipients.join(', ')} for order ${orderNo}`);
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Email: Failed to send order status update:', errMsg);
        return { sent: false, reason: 'send_failed', error: errMsg };
    }
}

/**
 * Notify the other side of an order that a note/message was added to it —
 * a request for pricing on something outside the catalog, a return that
 * needs picking up, or anything else that doesn't fit a line item. Carries
 * no dollar amounts, so this is sent the same way whether or not the
 * company has pricing hidden.
 *
 * @param {Object} options
 * @param {string[]|string} options.to
 * @param {Object} options.order
 * @param {string} options.companyName
 * @param {string} options.author    who wrote the note (name or email)
 * @param {string} options.text
 * @param {string} [options.replyTo]
 */
async function sendOrderNoteAdded(options) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const { to, order, companyName, author, authorEmail, shopName, text, replyTo } = options;
    const recipients = (Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!recipients.length) return { sent: false, reason: 'no_recipient' };
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const orderNo = order.order_number || order.id;
    const who = [author, authorEmail ? `<${authorEmail}>` : '', shopName ? `at ${shopName}` : ''].filter(Boolean).join(' ');
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #1e40af; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">New note on your order</h2>
            <p style="margin: 5px 0 0; opacity: 0.9;">Order #${escHtml(orderNo)}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px;">
            <p style="color:#374151;">${escHtml(companyName)} order <strong>#${escHtml(orderNo)}</strong> has a new note${who ? ` from <strong>${escHtml(who)}</strong>` : ''}:</p>
            <div style="margin-top:10px;padding:12px;background:#f9fafb;border-radius:6px;white-space:pre-wrap;">${escHtml(text)}</div>
            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">Automated notification from CHC Paint & Auto Body Supplies ordering platform.</p>
        </div>
    </div>`;
    const textBody = `New note on ${companyName} order #${orderNo}${who ? ` from ${who}` : ''}:\n\n${text}`;
    try {
        await sgMail.send({
            to: recipients,
            from: fromAddress,
            subject: `New note — ${companyName} order ${orderNo}${author && author !== companyName ? ` (${author})` : ''}`,
            replyTo: replyTo || undefined,
            text: textBody,
            html
        });
        console.log(`Email: Order note notification sent to ${recipients.join(', ')} for order ${orderNo}`);
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Email: Failed to send order note notification:', errMsg);
        return { sent: false, reason: 'send_failed', error: errMsg };
    }
}

/**
 * A company-wide contact note (see routes/storefront.js and
 * routes/contact-notes-admin.js) -- not about any one order, so this is
 * sendOrderNoteAdded's sibling rather than a variant of it: no order number,
 * and the subject/body read as a general message either direction (customer
 * to CHC, or CHC to a customer) can be sent in.
 */
async function sendContactNote(options) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const { to, companyName, author, authorEmail, shopName, text, replyTo, fromStaff } = options;
    const recipients = (Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!recipients.length) return { sent: false, reason: 'no_recipient' };
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const heading = fromStaff ? 'New message from CHC' : 'New message from a customer';
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #1e40af; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">${escHtml(heading)}</h2>
            <p style="margin: 5px 0 0; opacity: 0.9;">${escHtml(companyName)}${shopName ? ` \u00b7 ${escHtml(shopName)}` : ''}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px;">
            ${!fromStaff ? `<table style="font-size:14px;color:#374151;margin-bottom:8px;">
                <tr><td style="padding:2px 10px 2px 0;color:#6b7280;">From</td><td><strong>${escHtml(author && author !== companyName ? author : 'Name not given')}</strong>${authorEmail ? ` &lt;${escHtml(authorEmail)}&gt;` : ''}</td></tr>
                ${shopName ? `<tr><td style="padding:2px 10px 2px 0;color:#6b7280;">Shop</td><td>${escHtml(shopName)}</td></tr>` : ''}
            </table>
            <p style="color:#374151;">sent:</p>` : `<p style="color:#374151;">${escHtml(companyName)}${author ? ` (${escHtml(author)})` : ''} sent:</p>`}
            <div style="margin-top:10px;padding:12px;background:#f9fafb;border-radius:6px;white-space:pre-wrap;">${escHtml(text)}</div>
            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">Automated notification from CHC Paint & Auto Body Supplies ordering platform.</p>
        </div>
    </div>`;
    const textBody = `${heading} — ${companyName}${shopName ? `, ${shopName}` : ''}${author ? ` (${author}${authorEmail ? ` <${authorEmail}>` : ''})` : ''}:\n\n${text}`;
    try {
        await sgMail.send({
            to: recipients,
            from: fromAddress,
            subject: `${heading} — ${fromStaff ? companyName : [shopName || companyName, author && author !== companyName ? author : ''].filter(Boolean).join(' — ')}`,
            replyTo: replyTo || undefined,
            text: textBody,
            html
        });
        console.log(`Email: Contact note sent to ${recipients.join(', ')} for ${companyName}`);
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Email: Failed to send contact note:', errMsg);
        return { sent: false, reason: 'send_failed', error: errMsg };
    }
}

/**
 * Notify recipients that an invoice is ready to retrieve for an order.
 * With options.attachment ({ buffer, filename, mime }) the invoice file itself
 * comes with the email -- for customers who have that switched on (see
 * email_config.attach_invoice, routes/admin.js handleInvoiceUpload).
 */
async function sendInvoiceReady(options) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const { to, order, companyName, retrieveUrl, replyTo, followUp, backorderItems, attachment, invoiceLabel } = options;
    const recipients = (Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!recipients.length) return { sent: false, reason: 'no_recipient' };
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const orderNo = order.order_number || order.id;
    // The second invoice for a partial shipment: say so, and say what it is for.
    const shortItems = Array.isArray(backorderItems) ? backorderItems.filter(i => i && i.name) : [];
    // Separate PPG and Sundries invoices: name the half ("PPG" / "Sundries").
    const half = !followUp && invoiceLabel ? String(invoiceLabel) : '';
    const kind = followUp ? 'follow-up invoice' : half ? `${half} invoice` : 'invoice';     // in a sentence
    const Kind = kind.charAt(0).toUpperCase() + kind.slice(1);                                  // at the start
    const title = followUp ? 'Follow-up Invoice Ready' : half ? `${half} Invoice Ready` : 'Invoice Ready';
    const itemsHtml = followUp && shortItems.length
        ? `<p>This invoice covers the items that were on backorder:</p><ul>${shortItems.map(i => `<li>${escHtml(i.quantity)} &times; ${escHtml(i.name)}${i.sku ? ' (' + escHtml(i.sku) + ')' : ''}</li>`).join('')}</ul>`
        : half ? `<p>This invoice covers the ${escHtml(half === 'PPG' ? 'PPG paint' : half.toLowerCase())} items on the order. ${escHtml(half === 'PPG' ? 'Sundries are' : 'PPG paint lines are')} invoiced separately.</p>`
        : '';
    const itemsText = followUp && shortItems.length
        ? '\nCovers the backordered items: ' + shortItems.map(i => `${i.quantity} x ${i.name}`).join(', ')
        : half ? `\nCovers the ${half === 'PPG' ? 'PPG paint' : half.toLowerCase()} items on the order; ${half === 'PPG' ? 'sundries are' : 'PPG paint lines are'} invoiced separately.`
        : '';
    const article = /^[aeiou]/i.test(kind) ? 'An' : 'A';
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #1e40af; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">${escHtml(title)}</h2>
            <p style="margin: 5px 0 0; opacity: 0.9;">Order #${escHtml(orderNo)}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px;">
            <p>${article} ${escHtml(kind)} is now available for <strong>${escHtml(companyName)}</strong> order <strong>#${escHtml(orderNo)}</strong>.</p>
            ${itemsHtml}
            <p>${attachment
                ? `The ${escHtml(kind)} is attached to this email. It is also in your store: open the order in your order history.`
                : `Sign in to your store, open the order in your order history, and download the ${escHtml(kind)} to print and make payment.`}</p>
            ${retrieveUrl ? `<p style="margin-top:20px;"><a href="${escHtml(retrieveUrl)}" style="background:#1e40af;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;">Go to your store</a></p>` : ''}
            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">Automated notification from CHC Paint & Auto Body Supplies ordering platform.</p>
        </div>
    </div>`;
    const text = `${Kind} ready for ${companyName} order #${orderNo}.${itemsText}\n` +
        (attachment ? `The ${kind} is attached. It is also in your store under the order.`
                    : `Sign in to your store and open the order to download the ${kind}.`) +
        `${retrieveUrl ? '\n' + retrieveUrl : ''}`;
    const msg = { to: recipients, from: fromAddress, subject: `${Kind} ${attachment ? 'attached' : 'ready'} — ${companyName} order ${orderNo}`, text, html };
    if (attachment && attachment.buffer) {
        msg.attachments = [{ content: attachment.buffer.toString('base64'), filename: attachment.filename || `invoice-${orderNo}.pdf`,
            type: attachment.mime || 'application/pdf', disposition: 'attachment' }];
    }
    try {
        await sgMail.send(msg);
        console.log(`Email: ${Kind}-ready sent to ${recipients.join(', ')} for order ${orderNo}`);
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Email: Failed to send invoice-ready:', errMsg);
        return { sent: false, reason: 'send_failed', error: errMsg };
    }
}


/**
 * Notify recipients that payment was received and the order is closed (step 3 of 3).
 */
async function sendOrderClosed(options) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const { to, order, companyName, replyTo } = options;
    const recipients = (Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!recipients.length) return { sent: false, reason: 'no_recipient' };
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const orderNo = order.order_number || order.id;
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #047857; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">Payment Received — Order Closed</h2>
            <p style="margin: 5px 0 0; opacity: 0.9;">Order #${escHtml(orderNo)}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px;">
            <p>Payment has been received for <strong>${escHtml(companyName)}</strong> order <strong>#${escHtml(orderNo)}</strong> and the order is now closed.</p>
            <p>Thank you for your business.</p>
            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">Automated notification from CHC Paint & Auto Body Supplies ordering platform.</p>
        </div>
    </div>`;
    const text = `Payment received for ${companyName} order #${orderNo}. The order is now closed. Thank you for your business.`;
    try {
        await sgMail.send({ to: recipients, from: fromAddress, subject: `Payment received — ${companyName} order ${orderNo}`, text, html });
        console.log(`Email: Order-closed sent to ${recipients.join(', ')} for order ${orderNo}`);
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Email: Failed to send order-closed:', errMsg);
        return { sent: false, reason: 'send_failed', error: errMsg };
    }
}

/**
 * refinishAI Inventory — low-stock digest.
 *
 * One email per company covering every location, rather than one per shop: a
 * three-site group otherwise gets three emails every morning and starts
 * ignoring all of them.
 *
 * @param {Object} options
 * @param {string[]} options.to
 * @param {string} options.companyName
 * @param {Object} options.byLocation  { [locationName]: item[] }
 * @param {number} options.count       total low/out items
 * @param {string} [options.storeUrl]  deep link back into the console
 * @param {string} [options.replyTo]
 */
async function sendLowStockAlert(options) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };

    const { to, companyName, byLocation, count, storeUrl, replyTo } = options;
    const recipients = (Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!recipients.length) return { sent: false, reason: 'no_recipient' };
    if (!count) return { sent: false, reason: 'nothing_to_report' };

    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';

    const sections = Object.entries(byLocation || {}).map(([location, items]) => {
        const rows = items.slice(0, 40).map(i => `
            <tr>
                <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;">
                    <strong>${escHtml(i.product_name)}</strong><br>
                    <span style="color:#6b7280;font-size:12px;">${escHtml(i.sku || '')}${i.brand ? ' &middot; ' + escHtml(i.brand) : ''}</span>
                </td>
                <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;
                           color:${Number(i.on_hand) <= 0 ? '#b91c1c' : '#b45309'};font-weight:600;">
                    ${escHtml(String(i.on_hand))}
                </td>
                <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;color:#6b7280;">
                    ${escHtml(String(i.min_point ?? '—'))}
                </td>
                <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">
                    ${escHtml(String(i.suggested_order_qty ?? ''))}
                </td>
            </tr>`).join('');

        const more = items.length > 40
            ? `<p style="color:#6b7280;font-size:12px;margin:6px 0 0;">…and ${items.length - 40} more at this location.</p>`
            : '';

        return `
        <h3 style="margin:22px 0 8px;font-size:15px;color:#111827;">${escHtml(location)}
            <span style="color:#6b7280;font-weight:400;font-size:13px;">— ${items.length} item${items.length === 1 ? '' : 's'}</span>
        </h3>
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead>
                <tr style="text-align:left;color:#6b7280;font-size:11px;text-transform:uppercase;letter-spacing:.04em;">
                    <th style="padding:4px 8px;">Item</th>
                    <th style="padding:4px 8px;text-align:right;">On hand</th>
                    <th style="padding:4px 8px;text-align:right;">Min</th>
                    <th style="padding:4px 8px;text-align:right;">Suggested</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>${more}`;
    }).join('');

    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto;">
        <div style="background:#1e40af;color:#fff;padding:20px;border-radius:8px 8px 0 0;">
            <h2 style="margin:0;">Low stock &mdash; ${escHtml(companyName)}</h2>
            <p style="margin:5px 0 0;opacity:.9;">${count} item${count === 1 ? '' : 's'} at or below the shelf minimum</p>
        </div>
        <div style="padding:20px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px;">
            ${sections}
            ${storeUrl ? `<p style="margin-top:24px;">
                <a href="${escHtml(storeUrl)}" style="background:#1e40af;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;">
                    Review the reorder queue</a></p>` : ''}
            <p style="margin-top:24px;color:#9ca3af;font-size:12px;">
                Automated digest from refinishAI Inventory, part of the CHC Paint &amp; Auto Body Supplies ordering platform.
                Reorder suggestions are drafts only &mdash; nothing is ordered until someone approves it.
            </p>
        </div>
    </div>`;

    const textLines = [`Low stock for ${companyName} — ${count} item(s) at or below minimum.`, ''];
    for (const [location, items] of Object.entries(byLocation || {})) {
        textLines.push(`${location} (${items.length}):`);
        for (const i of items.slice(0, 40)) {
            textLines.push(`  - ${i.sku || ''} ${i.product_name}: ${i.on_hand} on hand (min ${i.min_point ?? '-'})`);
        }
        textLines.push('');
    }
    if (storeUrl) textLines.push(storeUrl);

    try {
        const msg = {
            to: recipients,
            from: fromAddress,
            subject: `Low stock — ${companyName} (${count} item${count === 1 ? '' : 's'})`,
            text: textLines.join('\n'),
            html
        };
        if (replyTo) msg.replyTo = replyTo;
        await sgMail.send(msg);
        console.log(`Email: Low-stock digest sent to ${recipients.join(', ')} (${count} items)`);
        return { sent: true, recipients, count };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Email: Failed to send low-stock digest:', errMsg);
        return { sent: false, reason: 'send_failed', error: errMsg };
    }
}

/**
 * refinishAI Inventory — a reorder the shelf raised, waiting for approval.
 *
 * Sent once per order rather than once per line: a busy morning adds many lines
 * to the same open order, and an email for each would train the recipient to
 * ignore all of them.
 */
async function sendReorderRaised(options) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };

    const { to, companyName, locationName, lines, storeUrl, replyTo } = options;
    const recipients = (Array.isArray(to) ? to : [to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!recipients.length) return { sent: false, reason: 'no_recipient' };

    const items = Array.isArray(lines) ? lines : [];
    if (!items.length) return { sent: false, reason: 'nothing_to_report' };

    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';

    const rows = items.slice(0, 40).map(l => `
        <tr>
            <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;">
                <strong>${escHtml(l.name)}</strong><br>
                <span style="color:#6b7280;font-size:12px;">${escHtml(l.sku || '')}</span>
            </td>
            <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;color:#b45309;font-weight:600;">
                ${escHtml(String(l.on_hand_at_draft ?? ''))}
            </td>
            <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;color:#6b7280;">
                ${escHtml(String(l.min_point ?? '\u2014'))}
            </td>
            <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:600;">
                ${escHtml(String(l.quantity ?? ''))}
            </td>
        </tr>`).join('');

    const more = items.length > 40
        ? `<p style="color:#6b7280;font-size:12px;margin:6px 0 0;">\u2026and ${items.length - 40} more on this order.</p>`
        : '';

    const html = `
    <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:640px;margin:0 auto;">
        <h2 style="color:#0F2F6B;margin:0 0 4px;">Reorder ready for approval</h2>
        <p style="color:#6b7280;margin:0 0 16px;">
            ${escHtml(companyName)} &middot; ${escHtml(locationName)}
        </p>
        <p style="color:#374151;margin:0 0 16px;">
            ${items.length} item${items.length === 1 ? ' has' : 's have'} reached the shelf minimum and
            ${items.length === 1 ? 'is' : 'are'} queued. <strong>Nothing has been ordered.</strong>
            Review the quantities and approve when you are ready.
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
            <thead>
                <tr style="text-align:left;color:#6b7280;font-size:12px;">
                    <th style="padding:6px 8px;">Item</th>
                    <th style="padding:6px 8px;text-align:right;">On hand</th>
                    <th style="padding:6px 8px;text-align:right;">Min</th>
                    <th style="padding:6px 8px;text-align:right;">Suggested</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
        ${more}
        ${storeUrl ? `<p style="margin:20px 0 0;">
            <a href="${escHtml(storeUrl)}" style="background:#2B9BE8;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600;">
                Review the reorder
            </a></p>` : ''}
        <p style="color:#9ca3af;font-size:12px;margin-top:24px;">
            refinishAI Inventory &middot; a CHC Paint and Auto Body Supplies company
        </p>
    </div>`;

    const textLines = [
        `Reorder ready for approval - ${companyName} / ${locationName}`,
        `${items.length} item(s) reached their shelf minimum. Nothing has been ordered yet.`,
        '',
        ...items.slice(0, 40).map(l => `  ${l.sku || ''} ${l.name} - on hand ${l.on_hand_at_draft ?? ''}, suggested ${l.quantity ?? ''}`)
    ];
    if (storeUrl) textLines.push('', storeUrl);

    try {
        const msg = {
            to: recipients,
            from: fromAddress,
            subject: `Reorder ready for approval - ${locationName} (${items.length} item${items.length === 1 ? '' : 's'})`,
            text: textLines.join('\n'),
            html
        };
        if (replyTo) msg.replyTo = replyTo;
        await sgMail.send(msg);
        console.log(`Email: Reorder-raised notice sent to ${recipients.join(', ')} (${items.length} items)`);
        return { sent: true, recipients, count: items.length };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Email: Failed to send reorder notice:', errMsg);
        return { sent: false, reason: 'send_failed', error: errMsg };
    }
}

/**
 * Send a test email to verify configuration.
 */
async function sendTestEmail(toAddress) {
    if (!ensureInit()) {
        return { sent: false, reason: 'not_configured' };
    }
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    try {
        await sgMail.send({
            to: toAddress,
            from: fromAddress,
            subject: 'CHC Platform - Email Test ' + new Date().toISOString(),
            text: 'If you receive this, SendGrid Web API email is working!',
            html: '<h2>CHC Email Test</h2><p>SendGrid Web API delivery is working correctly.</p>'
        });
        return { sent: true, from: fromAddress, to: toAddress };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        return { sent: false, error: errMsg, code: err.code };
    }
}

/** Escape HTML for email templates */
function escHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Send an invitation to set a password and activate an account.
 * @param {Object} o
 * @param {string} o.to           recipient email
 * @param {string} o.name         recipient name
 * @param {string} o.inviteUrl    set-password link (carries the token)
 * @param {string} o.context      short label, e.g. 'CHC order desk' or a company name
 * @param {string} [o.invitedBy]  who invited them (name)
 * @param {string} [o.expiresText] e.g. '7 days'
 * @param {boolean} [o.reset]    true when the person already has a password (reset, not first invite)
 */
async function sendInvite(o) {
    if (!ensureInit()) {
        console.warn('Email: Skipping invite — SendGrid not configured.');
        return { sent: false, reason: 'not_configured' };
    }
    const to = String(o.to || '').trim();
    if (!to) return { sent: false, reason: 'no_recipient' };

    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const name = escHtml(o.name || 'there');
    const context = escHtml(o.context || 'the CHC portal');
    const invitedBy = o.invitedBy ? `by ${escHtml(o.invitedBy)}` : '';
    const expires = escHtml(o.expiresText || '7 days');
    const url = o.inviteUrl;

    // A reset goes to someone who already has a working password, so it must not
    // read like a first invitation ("you've been invited... activate").
    const isReset = o.reset === true;
    const heading = isReset ? `Reset your ${context} password` : `You've been invited to ${context}`;
    const intro = isReset
        ? `Hi ${name}, a password reset was requested for your ${context} account. Click below to choose a new password. Your current password keeps working until you do. If you didn't expect this, you can ignore this email.`
        : `Hi ${name}, you've been invited ${invitedBy} to access ${context}. Click below to set your password and activate your account.`;
    const button = isReset ? 'Choose a new password' : 'Set your password';

    const html = `
        <div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;color:#1f2937">
          <h2 style="color:#111827">${heading}</h2>
          <p>${intro}</p>
          <p style="margin:28px 0">
            <a href="${url}" style="background:#2563eb;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">${button}</a>
          </p>
          <p style="color:#6b7280;font-size:13px">This link expires in ${expires}. If the button doesn't work, paste this into your browser:<br>${escHtml(url)}</p>
        </div>`;

    try {
        await sgMail.send({
            to,
            from: fromAddress,
            subject: isReset ? `Reset your ${o.context || 'CHC'} password` : `Set up your ${o.context || 'CHC'} account`,
            text: isReset
                ? `Hi ${o.name || 'there'}, choose a new password for your account: ${url} (expires in ${expires}). If you didn't expect this, ignore this email.`
                : `Hi ${o.name || 'there'}, set your password to activate your account: ${url} (expires in ${expires}).`,
            html
        });
        return { sent: true, to };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Invite email failed:', errMsg);
        return { sent: false, error: errMsg };
    }
}

/**
 * Send the weekly adoption report. One copy per recipient (isMultiple), so the
 * people on the list do not see each other's addresses.
 * @param {Object} o  {to: string[], subject, html, text}
 */
async function sendAdoptionReport(o) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const to = (Array.isArray(o.to) ? o.to : [o.to]).filter(Boolean);
    if (!to.length) return { sent: false, reason: 'no_recipient' };
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    try {
        await sgMail.send({ to, from: fromAddress, subject: o.subject, text: o.text, html: o.html }, true);
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Adoption report email failed:', errMsg);
        return { sent: false, error: errMsg };
    }
}

/**
 * A new item request, to the distributor's request inbox (see utils/item-requests.js).
 * Photos the shop attached come along as attachments, so the item can be
 * identified from the email alone.
 *
 * @param {Object} o {to[], ref, companyName, locationName, request, photos:[{buffer, mime, ext}], consoleUrl, replyTo}
 */
async function sendItemRequestNew(o) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const to = (Array.isArray(o.to) ? o.to : [o.to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!to.length) return { sent: false, reason: 'no_recipient' };
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const r = o.request || {};
    const via = { phone: 'a phone call', email: 'an email', text: 'a text message', in_person: 'in person', other: 'another way' };
    const how = r.source === 'staff'
        ? `Entered by ${r.entered_by_name || 'staff'} from ${via[r.received_via] || 'another way'}`
        : 'Sent from the store';
    const rows = [
        ['Item', r.item_name], ['Part number', r.part_number], ['Brand', r.brand], ['Quantity', r.quantity],
        ['Customer', o.companyName + (o.locationName ? ` \u2014 ${o.locationName}` : '')],
        ['Requested by', [r.requested_by_name, r.requested_by_email].filter(Boolean).join(' \u00b7 ')],
        ['How', how], ['Notes', r.notes]
    ].filter(([, v]) => v);
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #b45309; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">Item request ${escHtml(o.ref)}</h2>
            <p style="margin: 5px 0 0; opacity: 0.95;">${escHtml(o.companyName)} would like an item added to their catalog</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px;">
            <table style="width:100%;border-collapse:collapse;font-size:14px;">
                ${rows.map(([k, v]) => `<tr><td style="padding:6px 8px;color:#6b7280;vertical-align:top;width:120px;">${escHtml(k)}</td><td style="padding:6px 8px;color:#111827;white-space:pre-wrap;">${escHtml(v)}</td></tr>`).join('')}
            </table>
            ${(o.photos || []).length ? `<p style="color:#374151;font-size:13px;">${o.photos.length} photo(s) attached.</p>` : ''}
            <p style="margin-top:16px;color:#374151;">Add the item to their list, then mark it Complete (or Can't supply) in the console under <strong>Item requests</strong>${o.consoleUrl ? `: <a href="${escHtml(o.consoleUrl)}">${escHtml(o.consoleUrl)}</a>` : ''}. The customer is emailed when you do.</p>
            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">Automated notification from the refinishAI ordering platform.</p>
        </div>
    </div>`;
    const text = `Item request ${o.ref} \u2014 ${o.companyName}\n\n` + rows.map(([k, v]) => `${k}: ${v}`).join('\n') +
        `\n\nAdd the item to their list, then mark it Complete (or Can't supply) in the console under Item requests.`;
    const attachments = (o.photos || []).slice(0, 3).map((p, i) => ({
        content: p.buffer.toString('base64'), filename: `${o.ref || 'request'}-photo-${i + 1}.${p.ext || 'jpg'}`,
        type: p.mime || 'image/jpeg', disposition: 'attachment'
    }));
    try {
        await sgMail.send({
            to, from: fromAddress, replyTo: o.replyTo || undefined,
            subject: `Add to catalog ${o.ref} \u2014 ${o.companyName}${o.locationName ? ` (${o.locationName})` : ''}: ${r.item_name}`,
            text, html, attachments: attachments.length ? attachments : undefined
        });
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Item request email failed:', errMsg);
        return { sent: false, error: errMsg };
    }
}

/**
 * Tell the customer their item request is closed: ready to order, or why not.
 * @param {Object} o {to[], ref, companyName, request, outcome:'complete'|'cannot_supply', product, staffNote, storeUrl, distName, replyTo}
 */
async function sendItemRequestClosed(o) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const to = (Array.isArray(o.to) ? o.to : [o.to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!to.length) return { sent: false, reason: 'no_recipient' };
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const r = o.request || {};
    const ready = o.outcome === 'complete';
    const dist = o.distName || 'CHC';
    const heading = ready ? 'Ready to order' : 'About your item request';
    const product = o.product ? `${o.product.name}${o.product.sku ? ` (${o.product.sku})` : ''}` : '';
    const lead = ready
        ? `Good news: the item you asked for is now on your ${escHtml(dist)} ordering list and ready to order.`
        : `We looked into the item you asked for and are not able to supply it.`;
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: ${ready ? '#15803d' : '#475569'}; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">${escHtml(heading)}</h2>
            <p style="margin: 5px 0 0; opacity: 0.95;">${escHtml(o.companyName)} \u00b7 request ${escHtml(o.ref)}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px; color:#111827;">
            <p>${lead}</p>
            <p style="margin:12px 0;padding:12px;background:#f9fafb;border-radius:6px;">
                <strong>You asked for:</strong> ${escHtml(r.item_name)}${r.part_number ? ` (${escHtml(r.part_number)})` : ''}
                ${product ? `<br><strong>On your list as:</strong> ${escHtml(product)}` : ''}
            </p>
            ${o.staffNote ? `<p style="white-space:pre-wrap;"><strong>${ready ? 'Note' : 'Why'}:</strong> ${escHtml(o.staffNote)}</p>` : ''}
            ${ready && o.storeUrl ? `<p style="margin:24px 0;"><a href="${escHtml(o.storeUrl)}" style="background:#15803d;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">Open your store to order</a></p>` : ''}
            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">Reply to this email if you have a question.</p>
        </div>
    </div>`;
    const text = `${heading} \u2014 ${o.companyName}, request ${o.ref}\n\n` +
        (ready ? `The item you asked for is now on your ${dist} ordering list and ready to order.\n` : `We are not able to supply the item you asked for.\n`) +
        `You asked for: ${r.item_name}${r.part_number ? ` (${r.part_number})` : ''}\n` +
        (product ? `On your list as: ${product}\n` : '') + (o.staffNote ? `${ready ? 'Note' : 'Why'}: ${o.staffNote}\n` : '') +
        (ready && o.storeUrl ? `\nOrder here: ${o.storeUrl}\n` : '');
    try {
        await sgMail.send({
            to, from: fromAddress, replyTo: o.replyTo || undefined,
            subject: ready ? `Ready to order: ${r.item_name}` : `Your item request: ${r.item_name}`,
            text, html
        });
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Item request closed email failed:', errMsg);
        return { sent: false, error: errMsg };
    }
}

/**
 * Security alert: a customer's access code was locked after too many wrong tries.
 * Always sent (it is not one of the order steps staff can switch off).
 * @param {Object} o {to[], companyName, lockedAt, failures:[{ip,user_agent,created_at}], consoleUrl, maxFails}
 */
async function sendSignInLocked(o) {
    if (!ensureInit()) return { sent: false, reason: 'not_configured' };
    const to = (Array.isArray(o.to) ? o.to : [o.to]).map(x => String(x || '').trim()).filter(Boolean);
    if (!to.length) return { sent: false, reason: 'no_recipient' };
    const fromAddress = process.env.SMTP_FROM || process.env.EMAIL_FROM || 'promo@chcpaint.com';
    const when = d => { try { return new Date(d).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' }); } catch (_) { return String(d || ''); } };
    const rows = (o.failures || []).slice(0, 10);
    const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #b91c1c; color: white; padding: 20px; border-radius: 8px 8px 0 0;">
            <h2 style="margin: 0;">${o.warningOnly ? 'Wrong access codes' : 'Sign-in locked'}: ${escHtml(o.companyName)}</h2>
            <p style="margin: 5px 0 0; opacity: 0.95;">${escHtml(String(o.maxFails || 5))} wrong access codes \u00b7 locked ${escHtml(when(o.lockedAt))}</p>
        </div>
        <div style="padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px; color:#111827;">
            <p>Someone entered the wrong access code for <strong>${escHtml(o.companyName)}</strong> ${escHtml(String(o.maxFails || 5))} times from devices that have never signed in to it. ${o.warningOnly ? 'Nothing was locked: for the first week after this protection went live, wrong codes only send this warning while every shop\u2019s devices are being remembered.' : 'The code is now locked for new devices.'}</p>
            <p><strong>Shops already using the portal are not affected:</strong> devices that have signed in before keep working.</p>
            <p>If this was a shop that forgot its code, unlock it and give them the code. If nobody at the shop was trying, consider changing the code before you unlock it.</p>
            ${rows.length ? `<table style="width:100%;border-collapse:collapse;font-size:13px;margin:12px 0;">
                <tr style="background:#f9fafb;text-align:left;"><th style="padding:6px;">When</th><th style="padding:6px;">From</th><th style="padding:6px;">Device</th></tr>
                ${rows.map(f => `<tr style="border-top:1px solid #e5e7eb;"><td style="padding:6px;white-space:nowrap;">${escHtml(when(f.created_at))}</td><td style="padding:6px;">${escHtml(f.ip || 'unknown')}</td><td style="padding:6px;color:#6b7280;">${escHtml(String(f.user_agent || '').slice(0, 80))}</td></tr>`).join('')}
            </table>` : ''}
            ${o.consoleUrl ? `<p style="margin:24px 0;"><a href="${escHtml(o.consoleUrl)}" style="background:#1d4ed8;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">Open the console to unlock</a></p>` : ''}
            <p style="color:#6b7280;font-size:13px;">A CHC admin or branch manager can unlock it from Orders in the console. The customer's owner can unlock it from Settings in their store.</p>
            <p style="margin-top: 20px; color: #9ca3af; font-size: 12px;">Automated security alert from the refinishAI ordering platform.</p>
        </div>
    </div>`;
    const text = `Sign-in locked: ${o.companyName}\n\n${o.maxFails || 5} wrong access codes from devices that have never signed in. Locked ${when(o.lockedAt)}.\n` +
        `Shops already using the portal are not affected.\n\n` +
        rows.map(f => `${when(f.created_at)}  ${f.ip || 'unknown'}  ${String(f.user_agent || '').slice(0, 60)}`).join('\n') +
        (o.consoleUrl ? `\n\nUnlock: ${o.consoleUrl}\n` : '\n');
    try {
        await sgMail.send({ to, from: fromAddress, subject: o.warningOnly ? `Warning: ${o.maxFails || 5} wrong access codes for ${o.companyName}` : `Sign-in locked: ${o.companyName} (too many wrong codes)`, text, html });
        return { sent: true };
    } catch (err) {
        const errMsg = err.response?.body?.errors?.[0]?.message || err.message;
        console.error('Sign-in locked email failed:', errMsg);
        return { sent: false, error: errMsg };
    }
}

module.exports = { sendOrderNotification, sendOrderStatusUpdate, sendOrderNoteAdded, sendContactNote, sendInvoiceReady, sendOrderClosed, sendTestEmail, sendLowStockAlert, sendReorderRaised, sendInvite, sendAdoptionReport, sendItemRequestNew, sendItemRequestClosed, sendSignInLocked };
