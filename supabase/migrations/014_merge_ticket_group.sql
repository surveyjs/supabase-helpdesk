-- Apply an entire merge in one transaction. Only the server action may call it.
CREATE OR REPLACE FUNCTION public.merge_ticket_group(
  primary_id bigint, secondary_ids bigint[], actor_id uuid,
  merge_note text, public_note boolean, include_recipients boolean
)
RETURNS TABLE (id bigint, slug text, severity_changed boolean, severity text)
LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE
  primary_ticket tickets%ROWTYPE;
  secondary tickets%ROWTYPE;
  highest_priority priority_level;
  source_links text;
BEGIN
  IF coalesce(cardinality(secondary_ids), 0) NOT BETWEEN 1 AND 10
    OR primary_id = ANY(secondary_ids)
    OR (SELECT count(DISTINCT value) FROM unnest(secondary_ids) AS value) <> cardinality(secondary_ids)
    OR coalesce(char_length(merge_note), 0) > 4000 THEN
    RAISE EXCEPTION 'Invalid merge selection' USING ERRCODE = '22023';
  END IF;

  -- Lock in ID order so overlapping merges cannot move the same conversation twice.
  PERFORM t.id FROM tickets t
    WHERE t.id = primary_id OR t.id = ANY(secondary_ids)
    ORDER BY t.id FOR UPDATE;
  SELECT * INTO primary_ticket FROM tickets t WHERE t.id = primary_id;
  IF NOT FOUND OR primary_ticket.merged_into_id IS NOT NULL OR primary_ticket.duplicate_of_id IS NOT NULL
    OR (SELECT count(*) FROM tickets t WHERE t.id = ANY(secondary_ids)
        AND t.merged_into_id IS NULL AND t.duplicate_of_id IS NULL) <> cardinality(secondary_ids) THEN
    RAISE EXCEPTION 'A selected ticket is unavailable' USING ERRCODE = '22023';
  END IF;

  -- Preserve the audience of private conversations and attachments.
  IF EXISTS (
    SELECT 1 FROM tickets t WHERE t.id = ANY(secondary_ids) AND t.is_private
      AND (NOT primary_ticket.is_private OR t.creator_id <> primary_ticket.creator_id)
  ) THEN
    RAISE EXCEPTION 'Private tickets can only be moved into a private ticket with the same owner'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM tickets t JOIN posts p ON p.ticket_id = t.id
    WHERE t.id = ANY(secondary_ids) AND t.creator_id <> primary_ticket.creator_id
      AND p.is_private AND p.post_type <> 'note' AND NOT p.is_draft
  ) THEN
    RAISE EXCEPTION 'A secondary ticket has private messages and a different owner' USING ERRCODE = '22023';
  END IF;

  SELECT t.severity INTO highest_priority FROM tickets t
    WHERE t.id = primary_id OR t.id = ANY(secondary_ids)
    ORDER BY t.severity DESC LIMIT 1;

  UPDATE posts p SET ticket_id = primary_id, is_original = false WHERE p.ticket_id = ANY(secondary_ids);
  UPDATE activity_log a SET ticket_id = primary_id WHERE a.ticket_id = ANY(secondary_ids);

  IF include_recipients THEN
    INSERT INTO ticket_followers (ticket_id, user_id)
      SELECT primary_id, p.id
      FROM (
        SELECT f.user_id FROM ticket_followers f WHERE f.ticket_id = ANY(secondary_ids)
        UNION
        SELECT t.creator_id FROM tickets t WHERE t.id = ANY(secondary_ids)
      ) recipients
      JOIN profiles p ON p.id = recipients.user_id
      JOIN profiles owner_profile ON owner_profile.id = primary_ticket.creator_id
      WHERE NOT primary_ticket.is_private OR p.id = primary_ticket.creator_id
        OR p.role IN ('agent', 'admin') OR p.team_id = owner_profile.team_id
      ON CONFLICT (ticket_id, user_id) DO NOTHING;
  END IF;
  DELETE FROM ticket_followers f WHERE f.ticket_id = ANY(secondary_ids);

  INSERT INTO ticket_tags (ticket_id, tag_id)
    SELECT DISTINCT primary_id, t.tag_id FROM ticket_tags t WHERE t.ticket_id = ANY(secondary_ids)
    ON CONFLICT (ticket_id, tag_id) DO NOTHING;
  DELETE FROM ticket_tags t WHERE t.ticket_id = ANY(secondary_ids);

  UPDATE tickets t SET merged_into_id = primary_id, status = 'closed',
    search_vector = to_tsvector('english', t.title) WHERE t.id = ANY(secondary_ids);
  IF highest_priority <> primary_ticket.severity THEN
    UPDATE tickets t SET severity = highest_priority WHERE t.id = primary_id;
    INSERT INTO activity_log (ticket_id, actor_id, action, details) VALUES
      (primary_id, actor_id, 'severity_changed',
       jsonb_build_object('from', primary_ticket.severity, 'to', highest_priority, 'reason', 'merge_inheritance'));
  END IF;

  FOR secondary IN SELECT * FROM tickets t WHERE t.id = ANY(secondary_ids) LOOP
    INSERT INTO posts (ticket_id, author_id, body, post_type)
      VALUES (secondary.id, actor_id,
        format('This ticket was merged into [#%s](/tickets/%s/redirect).', primary_id, primary_id),
        CASE WHEN public_note THEN 'post'::post_type ELSE 'note'::post_type END);
    INSERT INTO activity_log (ticket_id, actor_id, action, details) VALUES
      (primary_id, actor_id, 'merged_from', jsonb_build_object('source_ticket_id', secondary.id)),
      (secondary.id, actor_id, 'merged_into', jsonb_build_object('target_ticket_id', primary_id));
  END LOOP;

  SELECT string_agg(format('[#%s](/tickets/%s/redirect)', value, value), ', ' ORDER BY value)
    INTO source_links FROM unnest(secondary_ids) AS value;
  INSERT INTO posts (ticket_id, author_id, body, post_type)
    VALUES (primary_id, actor_id,
      format('Merged tickets: %s.%s%s', source_links, E'\n\n', coalesce(merge_note, '')),
      CASE WHEN public_note THEN 'post'::post_type ELSE 'note'::post_type END);

  RETURN QUERY SELECT t.id, t.slug, t.id = primary_id AND highest_priority <> primary_ticket.severity,
      t.severity::text FROM tickets t WHERE t.id = primary_id OR t.id = ANY(secondary_ids);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.merge_ticket_group(bigint, bigint[], uuid, text, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_ticket_group(bigint, bigint[], uuid, text, boolean, boolean)
  TO service_role;
NOTIFY pgrst, 'reload schema';
