-- ============================================================================
-- 081: Receiving stock at the scan-out kiosk
--
-- A tablet can now take a delivery into stock: someone scans their ID badge,
-- taps Receive Stock, picks the CHC order that arrived (or "not on a CHC
-- order"), scans what came in and confirms. Receiving is switched on per
-- tablet, from the console or the customer's Manage screen, and is OFF on every
-- tablet until someone switches it on.
--
-- kiosk_devices.allow_receive   this tablet offers Receive Stock (off by default)
-- order_receipts.session_id     the tablet's basket id, so a resend after a
--                               dropped connection is not received twice
-- uq_stock_movements_kiosk_receive
--                               one plain kiosk receipt per basket and product,
--                               the same guard migration 060 gave scan-outs
--
-- Nothing changes for any existing tablet, order or receipt. Safe to run twice.
-- ============================================================================

ALTER TABLE public.kiosk_devices
    ADD COLUMN IF NOT EXISTS allow_receive boolean NOT NULL DEFAULT false;

ALTER TABLE public.order_receipts
    ADD COLUMN IF NOT EXISTS session_id uuid;

CREATE INDEX IF NOT EXISTS idx_order_receipts_session
    ON public.order_receipts (order_id, session_id)
    WHERE session_id IS NOT NULL;

-- New source_doc_type, so no existing row can clash.
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_kiosk_receive
    ON public.stock_movements (company_id, source_doc_id, product_id)
    WHERE source_doc_type = 'kiosk_receive';
