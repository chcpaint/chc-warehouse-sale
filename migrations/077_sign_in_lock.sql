-- ============================================================================
-- 077: Lock a customer's access code after 5 wrong tries; remember devices
--
-- A customer's shared access code (Assured's 5 digits) was protected only by a
-- per-connection limit (10 tries / 5 minutes), so someone could keep guessing
-- from many connections and nobody would know. Now:
--
--   - 5 wrong codes for one customer, from devices that have never signed in to
--     it, LOCK the code for new devices. CHC is emailed (info@chcpaint.com, the
--     distributor's support address). A CHC admin or manager, or the customer's
--     owner, unlocks it from the console / the store's Settings.
--   - A device that has signed in before is REMEMBERED and is never locked out,
--     so a lock (or an attack) never stops the shops already using the portal.
--
-- company_sign_in_guard   one row per customer: the running count and the lock
-- company_known_devices   devices that have signed in (a hash of a random id the
--                         browser keeps; the id itself is never stored)
-- company_sign_in_failures every wrong code, for the alert email and the console
--
-- Server-only tables: RLS on with no policies, so only the service role reads
-- or writes them. Safe to run twice.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.company_sign_in_guard (
    company_id       uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
    failed_count     integer NOT NULL DEFAULT 0,
    first_failed_at  timestamptz,
    last_failed_at   timestamptz,
    locked_at        timestamptz,
    unlocked_at      timestamptz,
    unlocked_by      text,
    updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.company_known_devices (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    device_hash   text NOT NULL CHECK (char_length(device_hash) = 64),
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),
    user_agent    text,
    ip            text
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_company_known_devices
    ON public.company_known_devices (company_id, device_hash);

CREATE TABLE IF NOT EXISTS public.company_sign_in_failures (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    ip           text,
    user_agent   text,
    known_device boolean NOT NULL DEFAULT false,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_company_sign_in_failures_company
    ON public.company_sign_in_failures (company_id, created_at DESC);

ALTER TABLE public.company_sign_in_guard ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_known_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_sign_in_failures ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';
