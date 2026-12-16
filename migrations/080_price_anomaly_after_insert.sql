-- ============================================================================
-- 080: Adding an item at an unusual price no longer fails
--
-- The price check on products (migration 024) runs BEFORE the row is written.
-- When a price is far from the supplier list price (under 30% or over 4x) it
-- records the price in price_anomalies, which points at the product. On a NEW
-- item that product does not exist yet, so the record is refused and the whole
-- insert fails with "violates foreign key constraint
-- price_anomalies_product_id_fkey". Changing the price of an existing item
-- worked; adding a new one at such a price never did (found copying Assured's
-- list to CK Collision Centres, Dec 2026: MMM07745 at $47.99).
--
-- Now the check is split in two:
--   * BEFORE insert/price change: still refuses a price under 15% of list (a
--     decimal error) unless chc.allow_price_outliers is on -- unchanged.
--   * AFTER insert/price change: records anything outside 30%..4x in
--     price_anomalies, once the product exists.
-- Which prices are refused or recorded does not change. Safe to run twice.
-- ============================================================================

-- Present in production since 024; here so this file also runs on its own.
CREATE TABLE IF NOT EXISTS public.price_anomalies (
    id              uuid primary key default gen_random_uuid(),
    company_id      uuid references public.companies(id) on delete cascade,
    product_id      uuid references public.products(id) on delete cascade,
    sku             text not null,
    name            text,
    attempted_price numeric not null,
    list_price      numeric not null,
    ratio           numeric not null,
    severity        text not null,
    detected_at     timestamptz not null default now(),
    resolved_at     timestamptz,
    note            text
);
ALTER TABLE public.price_anomalies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.price_anomalies FROM anon, authenticated;

-- The list price a product is compared with (NULL when there is none to compare).
CREATE OR REPLACE FUNCTION public.products_price_ratio(p_sku text, p_price numeric, p_on_request boolean)
RETURNS TABLE (list_price numeric, ratio numeric)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $fn$
DECLARE
    lp numeric;
BEGIN
    IF p_price IS NULL OR p_price = 0 OR coalesce(p_on_request, false) THEN
        RETURN;
    END IF;
    SELECT l.list_price INTO lp
    FROM item_library l
    WHERE l.sku_key = upper(regexp_replace(coalesce(p_sku, ''), '[^A-Za-z0-9]', '', 'g'))
    LIMIT 1;
    IF lp IS NULL OR lp = 0 THEN
        RETURN;
    END IF;
    list_price := lp;
    ratio := p_price / lp;
    RETURN NEXT;
END;
$fn$;

-- BEFORE: refuse a decimal error. Writes nothing.
CREATE OR REPLACE FUNCTION public.products_price_sanity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $fn$
DECLARE
    lp    numeric;
    r     numeric;
    allow text := current_setting('chc.allow_price_outliers', true);
BEGIN
    IF tg_op = 'UPDATE' AND old.price IS NOT DISTINCT FROM new.price THEN
        RETURN new;                       -- never fire on an edit that leaves the price alone
    END IF;
    SELECT x.list_price, x.ratio INTO lp, r FROM products_price_ratio(new.sku, new.price, new.price_on_request) x;
    IF r IS NULL THEN
        RETURN new;                       -- no price, an "ask us" line, or not in the reference catalogue
    END IF;
    IF r < 0.15 AND allow IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION USING
            errcode = 'check_violation',
            message = format(
                'Price %s for %s is %s%% of the %s list price — that is a decimal error, not a discount.',
                to_char(new.price,'FM999990.00'), new.sku,
                to_char(r*100,'FM990.0'), to_char(lp,'FM999990.00')),
            hint = 'If this price really is intended, run: '
                || 'select set_config(''chc.allow_price_outliers'', ''on'', true); '
                || 'in the same transaction, and the write will be recorded rather than refused.';
    END IF;
    RETURN new;
END;
$fn$;

-- AFTER: record an unusual price, now that the product row exists.
CREATE OR REPLACE FUNCTION public.products_price_anomaly_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $fn$
DECLARE
    lp numeric;
    r  numeric;
BEGIN
    IF tg_op = 'UPDATE' AND old.price IS NOT DISTINCT FROM new.price THEN
        RETURN NULL;
    END IF;
    SELECT x.list_price, x.ratio INTO lp, r FROM products_price_ratio(new.sku, new.price, new.price_on_request) x;
    IF r IS NOT NULL AND (r < 0.30 OR r > 4.0) THEN
        INSERT INTO price_anomalies
            (company_id, product_id, sku, name, attempted_price, list_price, ratio, severity, note)
        VALUES
            (new.company_id, new.id, coalesce(new.sku, ''), new.name, new.price, lp, round(r, 4),
             CASE WHEN r < 0.15 THEN 'blocked-override' ELSE 'flagged' END,
             CASE WHEN r < 0.15 THEN 'Written with chc.allow_price_outliers set.'
                  ELSE 'Outside the normal band against supplier list price.' END);
    END IF;
    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_products_price_sanity ON public.products;
CREATE TRIGGER trg_products_price_sanity
    BEFORE INSERT OR UPDATE OF price ON public.products
    FOR EACH ROW EXECUTE FUNCTION public.products_price_sanity();

DROP TRIGGER IF EXISTS trg_products_price_anomaly_log ON public.products;
CREATE TRIGGER trg_products_price_anomaly_log
    AFTER INSERT OR UPDATE OF price ON public.products
    FOR EACH ROW EXECUTE FUNCTION public.products_price_anomaly_log();

-- Triggers only; nobody calls these over the API (same as 034).
REVOKE EXECUTE ON FUNCTION public.products_price_sanity() FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.products_price_anomaly_log() FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.products_price_ratio(text, numeric, boolean) FROM public, anon, authenticated;
