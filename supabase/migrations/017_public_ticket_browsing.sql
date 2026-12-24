-- ============================================================
-- 017 — Public ticket browsing follows its setting (req 1.5, 16.10)
-- ============================================================
-- Admin › Privacy has "Allow public access for unauthenticated visitors"
-- (app_settings.allow_public_ticket_browsing, off by default). Before this
-- migration the anon role could read every public ticket and its public posts
-- through the REST API whatever the setting said, while the app sent
-- visitors to the login page even when it was on.
--
-- Now the database follows the setting. While it is on, the anon role reads:
--   * public tickets (tickets in a private category are always private, 016);
--   * the public, published posts and comments of those tickets (no notes,
--     drafts or private posts, as before);
--   * the files of those posts (not deleted ones), and their Storage objects,
--     so a visitor sees the same pictures and downloads as a signed-in user;
--   * the names of non-private categories, for the Product filter and labels.
-- While it is off, the anon role reads none of these. Signed-in users are not
-- affected. Profiles stay closed to anon: the app looks up author names on
-- the server.
--
-- public_ticket_browsing_enabled() lets the app (and the policies) read the
-- setting with the anon key, without opening app_settings to anon.
--
-- Schema-only (function, policies, indexes): no row changes. Re-runnable.

CREATE OR REPLACE FUNCTION public.public_ticket_browsing_enabled()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app_settings
    WHERE key = 'allow_public_ticket_browsing' AND value = 'true'
  );
$$;

REVOKE EXECUTE ON FUNCTION public.public_ticket_browsing_enabled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_ticket_browsing_enabled() TO anon, authenticated, service_role;

-- ---------- tickets ----------
-- (SELECT ...) runs the setting check once per query, not once per row.
DROP POLICY IF EXISTS tickets_select_anon ON tickets;
CREATE POLICY tickets_select_anon ON tickets
  FOR SELECT TO anon
  USING (NOT is_private AND (SELECT public.public_ticket_browsing_enabled()));

-- ---------- posts ----------
DROP POLICY IF EXISTS posts_select_anon ON posts;
CREATE POLICY posts_select_anon ON posts
  FOR SELECT TO anon
  USING (
    (SELECT public.public_ticket_browsing_enabled())
    AND post_type != 'note'
    AND NOT is_draft
    AND NOT is_private
    AND (parent_post_id IS NULL OR NOT get_root_post_is_private(id))
    AND EXISTS (
      SELECT 1 FROM tickets t WHERE t.id = posts.ticket_id AND NOT t.is_private
    )
  );

-- ---------- attachments ----------
-- The posts subquery runs under the anon policy above, so a file is readable
-- exactly when its post is.
DROP POLICY IF EXISTS attachments_select_anon ON attachments;
CREATE POLICY attachments_select_anon ON attachments
  FOR SELECT TO anon
  USING (
    deleted_at IS NULL
    AND post_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM posts p WHERE p.id = attachments.post_id)
  );

-- ---------- Storage objects of those attachments ----------
-- Lets the anon key sign a URL for an object only when an attachment row it
-- can read points at it: storage_path, or migrated/<legacy_blob_id> for files
-- imported from AnswerDesk.
CREATE INDEX IF NOT EXISTS idx_attachments_storage_path
  ON attachments (storage_path) WHERE storage_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_attachments_legacy_blob_id
  ON attachments (legacy_blob_id) WHERE legacy_blob_id IS NOT NULL;

DROP POLICY IF EXISTS storage_attachments_select_anon ON storage.objects;
CREATE POLICY storage_attachments_select_anon ON storage.objects
  FOR SELECT TO anon
  USING (
    bucket_id = 'attachments'
    AND (
      EXISTS (SELECT 1 FROM public.attachments a WHERE a.storage_path = objects.name)
      OR EXISTS (
        SELECT 1 FROM public.attachments a
        WHERE a.legacy_blob_id = CASE
          WHEN objects.name ~ '^migrated/[0-9a-fA-F-]{36}$' THEN substr(objects.name, 10)::uuid
        END
      )
    )
  );

-- ---------- categories ----------
DROP POLICY IF EXISTS categories_select_anon ON categories;
CREATE POLICY categories_select_anon ON categories
  FOR SELECT TO anon
  USING (NOT is_private AND (SELECT public.public_ticket_browsing_enabled()));
