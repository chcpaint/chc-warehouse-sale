-- ============================================================================
-- 076: One cart per shop, not one per company
--
-- THE BUG: migration 043 made the cart one shared cart per customer account.
-- For a customer with many shops on one shared access code (Assured), every
-- shop was reading and checking out the SAME cart: one shop's lines appeared in
-- another shop's checkout, and checking out cleared every other shop's cart.
-- On 1 Dec 2026 Armstrong Collision tried to order washer fluid and sent
-- Toronto Downtown's clearcoat kit and PPS cups instead.
--
-- The cart is now per shop: (company_id, location_id). People at the same shop
-- still share one cart (the reason 043 existed); different shops never see
-- each other's. The server takes the shop from the person's own login when it
-- is tied to one, otherwise from the shop chosen at sign-in, checked against
-- the company.
--
-- Lines saved before this change have no shop and are not shown to anyone
-- (production carts were empty when this was written). Safe to run twice.
-- ============================================================================
ALTER TABLE public.cart_items ADD COLUMN IF NOT EXISTS location_id uuid REFERENCES public.company_locations(id) ON DELETE CASCADE;

-- One line per product per SHOP (was per company).
DROP INDEX IF EXISTS public.uq_cart_items_company_product;
CREATE UNIQUE INDEX IF NOT EXISTS uq_cart_items_company_location_product
    ON public.cart_items (company_id, location_id, product_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_company_location
    ON public.cart_items (company_id, location_id);

NOTIFY pgrst, 'reload schema';
