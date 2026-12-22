-- ============================================================
-- 019 — Inbound email: one row per processed Message-ID
-- ============================================================
-- The inbound-email webhook skipped a message it had seen before by counting
-- 'msgid:<Message-ID>' rows in auto_reply_log, inserted before processing and
-- never removed. A message whose processing failed (say, the database was
-- briefly unavailable) was therefore lost: the webhook answered 200, so the
-- provider did not retry, and a later delivery was dropped as a duplicate.
--
-- Now the app claims a Message-ID by inserting it here (the primary key makes
-- two concurrent deliveries of one message process it once), releases the
-- claim when processing fails, and answers 500 so the provider retries.
--
-- RLS on, no policies: only the service role (the webhook) uses the table.
-- Existing 'msgid:' rows move here. Re-runnable.

CREATE TABLE IF NOT EXISTS public.inbound_email_messages (
  message_id TEXT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.inbound_email_messages ENABLE ROW LEVEL SECURITY;

INSERT INTO public.inbound_email_messages (message_id, received_at)
SELECT substr(recipient_email, length('msgid:') + 1), min(sent_at)
FROM public.auto_reply_log
WHERE recipient_email LIKE 'msgid:%'
GROUP BY 1
ON CONFLICT (message_id) DO NOTHING;

DELETE FROM public.auto_reply_log WHERE recipient_email LIKE 'msgid:%';
