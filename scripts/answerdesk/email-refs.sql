-- Loads AnswerDesk Message-IDs into ticket_email_references (migration 020) so
-- replies to old AnswerDesk mail thread onto the imported ticket. Run as superuser
-- by `import.sh email-refs` (and `test-email-refs`), which supply the transaction
-- and copy email_refs.tsv to /tmp/adimport first. Needs adimport.ticket_map.
-- The TSV values come from the package: they are loaded with \copy, never
-- spliced into SQL. Idempotent (ON CONFLICT DO NOTHING). Prints counts only.

CREATE TEMP TABLE email_refs_in (message_id TEXT NOT NULL, ticket_legacy UUID NOT NULL) ON COMMIT DROP;
\copy email_refs_in FROM '/tmp/adimport/email_refs.tsv'

CREATE TEMP TABLE email_refs_added ON COMMIT DROP AS
WITH ins AS (
  INSERT INTO public.ticket_email_references (message_id, ticket_id, source)
  SELECT r.message_id, m.ticket_id, 'answerdesk'
  FROM email_refs_in r JOIN adimport.ticket_map m ON m.legacy_id = r.ticket_legacy
  ON CONFLICT DO NOTHING
  RETURNING 1
)
SELECT count(*) AS n FROM ins;

SELECT 'Message-IDs in file: ' || (SELECT count(*) FROM email_refs_in)
  || ', inserted: ' || (SELECT n FROM email_refs_added)
  || ', without an imported ticket: ' || (SELECT count(*) FROM email_refs_in r
       WHERE NOT EXISTS (SELECT 1 FROM adimport.ticket_map m WHERE m.legacy_id = r.ticket_legacy));
