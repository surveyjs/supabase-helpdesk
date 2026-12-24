-- ============================================================
-- 021 — Built-in inbound mailbox (IMAP), SMTP password in Vault
-- ============================================================
-- * inbound_email_mode ('off' | 'imap' | 'webhook') replaces the
--   inbound_email_enabled flag; the old value is carried over.
-- * IMAP connection settings live in app_settings (the password goes to Vault
--   from the app, like the other secrets).
-- * The SMTP password moves from email_config into Vault ('smtp_password') and
--   the column is blanked.
-- * inbound_mailbox_state is a single row: sync position, status and a lease so
--   only one worker polls the mailbox at a time. inbound_mailbox_failures counts
--   retries per message; ticket_email_references maps Message-IDs to tickets for
--   threading.
-- RLS on, no policies: only the service role uses these tables. Re-runnable.

-- 1-3. Settings
INSERT INTO public.app_settings (key, value)
SELECT 'inbound_email_mode',
       CASE WHEN (SELECT value FROM public.app_settings WHERE key = 'inbound_email_enabled') = 'true'
            THEN 'webhook' ELSE 'off' END
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.app_settings (key, value) VALUES
  ('imap_host', ''),
  ('imap_port', '993'),
  ('imap_tls', 'true'),
  ('imap_username', ''),
  ('imap_folder', 'INBOX'),
  ('imap_processed_folder', 'HelpDesk/Processed'),
  ('imap_skipped_folder', 'HelpDesk/Skipped'),
  ('imap_fetch_mode', 'poll'),
  ('imap_poll_seconds', '60')
ON CONFLICT (key) DO NOTHING;

DELETE FROM public.app_settings WHERE key = 'inbound_email_enabled';
-- An earlier draft of this migration seeded a trusted Authentication-Results server; incoming
-- mail never gives staff rights, so the setting is gone.
DELETE FROM public.app_settings WHERE key = 'imap_authserv_id';

-- 4. SMTP password -> Vault
DO $$
DECLARE
  pw TEXT;
BEGIN
  SELECT smtp_password INTO pw FROM public.email_config WHERE smtp_password <> '' LIMIT 1;
  IF pw IS NOT NULL THEN
    PERFORM public.store_oauth_secret('smtp_password', pw, 'App SMTP password');
    UPDATE public.email_config SET smtp_password = '';
  END IF;
END $$;

-- 5. Tables
CREATE TABLE IF NOT EXISTS public.inbound_mailbox_state (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  config_fingerprint TEXT,
  uidvalidity BIGINT,
  next_uid BIGINT,
  start_mode TEXT NOT NULL DEFAULT 'now' CHECK (start_mode IN ('now', 'since')),
  start_since DATE,
  last_check_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_error TEXT,
  last_new_count INT,
  lease_owner TEXT,
  lease_until TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.inbound_mailbox_failures (
  uidvalidity BIGINT,
  uid BIGINT,
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (uidvalidity, uid)
);

CREATE TABLE IF NOT EXISTS public.ticket_email_references (
  message_id TEXT PRIMARY KEY,
  ticket_id BIGINT NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'answerdesk'
);

-- ON DELETE CASCADE from tickets scans this table by ticket_id.
CREATE INDEX IF NOT EXISTS ticket_email_references_ticket_id_idx
  ON public.ticket_email_references(ticket_id);

ALTER TABLE public.inbound_mailbox_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inbound_mailbox_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticket_email_references ENABLE ROW LEVEL SECURITY;

-- Lease: true when the caller now holds (or already held) it, false otherwise.
CREATE OR REPLACE FUNCTION public.inbound_mailbox_try_lease(p_owner TEXT, p_seconds INT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  got BOOLEAN;
BEGIN
  UPDATE public.inbound_mailbox_state
  SET lease_owner = p_owner, lease_until = now() + make_interval(secs => p_seconds)
  WHERE id = 1 AND (lease_until IS NULL OR lease_until < now() OR lease_owner = p_owner)
  RETURNING true INTO got;
  RETURN COALESCE(got, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.inbound_mailbox_release_lease(p_owner TEXT)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.inbound_mailbox_state
  SET lease_owner = NULL, lease_until = NULL
  WHERE id = 1 AND lease_owner = p_owner;
$$;

REVOKE EXECUTE ON FUNCTION public.inbound_mailbox_try_lease(TEXT, INT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.inbound_mailbox_release_lease(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.inbound_mailbox_try_lease(TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.inbound_mailbox_release_lease(TEXT) TO service_role;

-- 6. The single state row
INSERT INTO public.inbound_mailbox_state (id) VALUES (1) ON CONFLICT DO NOTHING;
