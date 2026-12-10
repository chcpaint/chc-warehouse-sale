-- ============================================================================
-- 078: The Manage screen for a customer's owners and managers
--
-- CHC switches the Manage screen on for a customer (the "shop_admin" module,
-- super admins only) and ticks which of that customer's people may use it.
-- Those people can then, from their own store:
--   - invite staff and switch off someone who has left
--   - add shops and the storage areas (homes) items live in
--   - add items from CHC's master list at list price, or ask for new ones
--   - add a second kiosk tablet, and switch scanning out or ordering on or off
--     for each tablet
--   - set min / max and the home for each item, adjust stock and print labels
--
-- company_users.can_manage   ticked by a CHC super admin, per person
-- kiosk_devices.allow_scan   this tablet scans stock out (on unless switched off)
-- kiosk_devices.allow_order  this tablet offers stock ordering when the company
--                            has kiosk ordering set up (on unless switched off)
--
-- Also: new items whose name says they are a reducer, thinner or cleaner are
-- filed under "Solvents & Cleaners", the category name used since December
-- 2026 (it was "Solvents/Chemicals").
--
-- Every existing person starts without the Manage screen and every existing
-- tablet carries on exactly as before. Safe to run twice.
-- ============================================================================

ALTER TABLE public.company_users
    ADD COLUMN IF NOT EXISTS can_manage boolean NOT NULL DEFAULT false;

ALTER TABLE public.kiosk_devices
    ADD COLUMN IF NOT EXISTS allow_scan boolean NOT NULL DEFAULT true;

ALTER TABLE public.kiosk_devices
    ADD COLUMN IF NOT EXISTS allow_order boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.suggest_product_category(p_name text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog'
AS $function$
    select case
        when p_name ~* '(filter|holder|applicator|hose|spigot|faucet|crimper|tipper|spout|gauge|pad)'
            then null
        when p_name ~* '(gun ?wash|final wash|solvent wash|wax ?(and|&) ?grease|degreas)'
          or p_name ~* '(reducer|thinner|acetone|isopropyl|iso alcohol|alcohol 99|solvent cleaner|tool ?& ?equipment cleaner|adhesive remover)'
            then 'Solvents & Cleaners'
        else null
    end;
$function$;
