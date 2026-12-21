-- ============================================================
-- 015 — Authors delete their own replies and comments (#141)
-- ============================================================
-- Until now only agents could delete posts, so a customer could not remove a
-- comment they had just written. An author may now delete their own reply or
-- comment, but not the original post, notes or drafts, and only while nobody
-- else has replied to it: deleting a post deletes its replies (ON DELETE
-- CASCADE), and an author must not remove other people's words.
--
-- can_author_delete_post() runs with definer rights so it also counts replies
-- the author cannot see (for example an agent's private comment). It answers
-- only for the caller's own posts, so it reveals nothing about anyone else's.
--
-- Schema-only (a function and a policy): no data changes. Re-runnable.

CREATE OR REPLACE FUNCTION public.can_author_delete_post(p_post_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM posts p
    WHERE p.id = p_post_id
      AND p.author_id = auth.uid()
      AND NOT p.is_original
      AND NOT p.is_draft
      AND p.post_type <> 'note'
  )
  AND NOT EXISTS (
    WITH RECURSIVE replies AS (
      SELECT r.id, r.author_id FROM posts r
      WHERE r.parent_post_id = p_post_id OR r.parent_comment_id = p_post_id
      UNION
      SELECT r.id, r.author_id FROM posts r
      JOIN replies ON r.parent_post_id = replies.id OR r.parent_comment_id = replies.id
    )
    SELECT 1 FROM replies WHERE replies.author_id IS DISTINCT FROM auth.uid()
  );
$$;

REVOKE EXECUTE ON FUNCTION public.can_author_delete_post(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_author_delete_post(UUID) TO authenticated, service_role;

COMMENT ON FUNCTION public.can_author_delete_post(UUID) IS
  'True when the caller wrote this reply or comment and nobody else has replied to it (#141).';

DROP POLICY IF EXISTS posts_delete ON posts;
CREATE POLICY posts_delete ON posts
  FOR DELETE TO authenticated
  USING (
    -- Cannot delete original post
    NOT is_original
    AND (
      -- Agents can delete posts/comments (not their notes by other agents)
      (is_agent() AND post_type != 'note')
      -- Agents can delete own notes
      OR (is_agent() AND post_type = 'note' AND author_id = auth.uid())
      -- Admins can delete any note
      OR (is_admin() AND post_type = 'note')
      -- Authors can delete their own reply or comment nobody else replied to (#141)
      OR (author_id = auth.uid() AND can_author_delete_post(id))
    )
  );
