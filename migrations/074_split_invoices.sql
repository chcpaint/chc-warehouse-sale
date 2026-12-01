-- ============================================================================
-- 074: Separate PPG and Sundries invoices
--
-- Some customers get different discounts and rebates on PPG paint lines and on
-- sundries, so CHC invoices the two separately even when they were ordered
-- together. With the per-customer setting on (companies.email_config
-- ->> 'split_invoices', set from Order emails in the console), staff pick
-- "PPG" or "Sundries" when they upload, and an order holding both can carry
-- two invoices:
--
--   invoice_*        the first invoice, as before; invoice_group says which
--                    half it is (null = one invoice for the whole order, the
--                    way every order worked until now)
--   split_invoice_*  the other half's invoice
--
-- Which lines are PPG and which are sundries is decided by the same rule as
-- the PPG vs sundries report (utils/report-groups.js), so the invoices line up
-- with the report and the rebates.
--
-- Adds columns only; no existing order, price or company changes, and nothing
-- about how any company signs in. Safe to run twice.
-- ============================================================================
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS invoice_group             text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS split_invoice_group       text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS split_invoice_path        text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS split_invoice_filename    text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS split_invoice_uploaded_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS split_invoice_uploaded_by uuid REFERENCES public.admin_users(id) ON DELETE SET NULL;

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_invoice_group_chk;
ALTER TABLE public.orders ADD CONSTRAINT orders_invoice_group_chk
    CHECK (invoice_group IS NULL OR invoice_group IN ('ppg', 'sundries'));
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_split_invoice_group_chk;
ALTER TABLE public.orders ADD CONSTRAINT orders_split_invoice_group_chk
    CHECK (split_invoice_group IS NULL OR split_invoice_group IN ('ppg', 'sundries'));
-- The two halves are never the same half.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_split_invoice_distinct_chk;
ALTER TABLE public.orders ADD CONSTRAINT orders_split_invoice_distinct_chk
    CHECK (split_invoice_group IS NULL OR invoice_group IS NULL OR split_invoice_group <> invoice_group);

NOTIFY pgrst, 'reload schema';

-- Check:
--   select column_name from information_schema.columns
--    where table_name = 'orders' and (column_name like '%invoice_group' or column_name like 'split_invoice%');
