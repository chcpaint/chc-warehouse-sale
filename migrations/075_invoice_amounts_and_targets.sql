-- ============================================================================
-- 075: Invoice amounts and spend targets
--
-- 1. invoice_amounts -- what each uploaded CHC invoice actually charged, after
--    discounts and before tax, split PPG paint lines / sundries. One row per
--    invoice slot on an order:
--      slot 'main'      the first invoice (invoice_*)
--      slot 'split'     the other half's invoice (split_invoice_*, migration 074)
--      slot 'followup'  the backorder's follow-up invoice (followup_invoice_*)
--    The amounts are read from the invoice file (one AI read, offered to staff)
--    and SAVED BY A PERSON, who checks them against the invoice first. Nothing
--    is written by the AI itself. Reports and targets use these amounts where
--    they exist, and the order's own line prices where they do not yet.
--
-- 2. spend_targets -- a customer's targets per shop (or the whole company):
--    PPG, Sundries and/or Total dollars, per month, quarter or year. Each is
--    optional; a blank target is not tracked. Which periods a customer uses is
--    their choice (companies.settings.spend_targets, set from the store or the
--    console); off by default.
--
-- Adds two tables only; no existing order, price or company changes, and
-- nothing about how any company signs in. Safe to run twice.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.invoice_amounts (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id         uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    location_id      uuid REFERENCES public.company_locations(id) ON DELETE SET NULL,
    slot             text NOT NULL CHECK (slot IN ('main', 'split', 'followup')),
    invoice_number   text,
    invoice_date     date,
    ppg_amount       numeric(12,2) NOT NULL DEFAULT 0 CHECK (ppg_amount >= -1000000 AND ppg_amount <= 10000000),
    sundries_amount  numeric(12,2) NOT NULL DEFAULT 0 CHECK (sundries_amount >= -1000000 AND sundries_amount <= 10000000),
    subtotal         numeric(12,2),            -- pre-tax total printed on the invoice
    tax              numeric(12,2),
    total            numeric(12,2),
    source           text NOT NULL DEFAULT 'typed' CHECK (source IN ('typed', 'read_checked')),
    note             text,
    saved_by         uuid REFERENCES public.admin_users(id) ON DELETE SET NULL,
    saved_by_name    text,
    saved_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT invoice_amounts_one_per_slot UNIQUE (order_id, slot)
);
CREATE INDEX IF NOT EXISTS invoice_amounts_company_idx ON public.invoice_amounts (company_id, location_id);

-- Server-only (the service role bypasses RLS). No policies: nobody reaches it
-- through the public API.
ALTER TABLE public.invoice_amounts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.spend_targets (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    location_id      uuid REFERENCES public.company_locations(id) ON DELETE CASCADE,   -- null = the whole company
    period_type      text NOT NULL CHECK (period_type IN ('month', 'quarter', 'year')),
    period_start     date NOT NULL,
    ppg_target       numeric(12,2) CHECK (ppg_target IS NULL OR (ppg_target >= 0 AND ppg_target <= 100000000)),
    sundries_target  numeric(12,2) CHECK (sundries_target IS NULL OR (sundries_target >= 0 AND sundries_target <= 100000000)),
    total_target     numeric(12,2) CHECK (total_target IS NULL OR (total_target >= 0 AND total_target <= 100000000)),
    updated_by_type  text CHECK (updated_by_type IN ('admin', 'company_user')),
    updated_by_id    uuid,
    updated_by_name  text,
    updated_at       timestamptz NOT NULL DEFAULT now(),
    -- A month starts on the 1st; a quarter in Jan/Apr/Jul/Oct; a year on Jan 1.
    CONSTRAINT spend_targets_period_start_chk CHECK (
        extract(day FROM period_start) = 1 AND (
            period_type = 'month'
            OR (period_type = 'quarter' AND extract(month FROM period_start) IN (1, 4, 7, 10))
            OR (period_type = 'year' AND extract(month FROM period_start) = 1)))
);
-- One target row per shop (or whole company) per period.
CREATE UNIQUE INDEX IF NOT EXISTS spend_targets_one_per_period
    ON public.spend_targets (company_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid), period_type, period_start);
ALTER TABLE public.spend_targets ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';

-- Check:
--   select count(*) from public.invoice_amounts;
--   select count(*) from public.spend_targets;
