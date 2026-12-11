-- ============================================================================
-- 079: Catalogue keepers -- a staff member who looks after one customer's
--      item list and prices
--
-- Eric (order desk, Markham) now maintains NorthSeven / York Mills' item list.
-- An order-desk account normally has no Customer Pricing at all; a super admin
-- can now tick, per account, which customers' lists it keeps. For those
-- customers only, it opens Customer Pricing: the whole list with prices, price
-- changes and percentage changes, under the same rules as head office (PPG
-- prices stay locked to the master; out-of-range prices are refused or need a
-- confirm). Every change is in the audit log.
--
-- Nothing changes for anyone who is not ticked. Server-only table: RLS on with
-- no policies, so only the service role reads or writes it. Safe to run twice.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.admin_user_catalogues (
    admin_user_id uuid NOT NULL REFERENCES public.admin_users(id) ON DELETE CASCADE,
    company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (admin_user_id, company_id)
);

CREATE INDEX IF NOT EXISTS idx_admin_user_catalogues_company ON public.admin_user_catalogues(company_id);

ALTER TABLE public.admin_user_catalogues ENABLE ROW LEVEL SECURITY;
