-- ============================================================
-- 016 — Private categories (#142)
-- ============================================================
-- Some categories (for example Account and Billing) hold personal or payment
-- details, so their tickets must never be public. An admin marks such a
-- category Private in Admin › Categories; the database then keeps every
-- ticket in it private, whatever path writes the ticket (the New Ticket
-- form, inbound email, clones, agent edits, imports):
--
-- * A new ticket in a private category is private.
-- * A ticket moved into a private category becomes private.
-- * A ticket in a private category cannot be made public (error).
-- * Marking a category Private makes its public tickets private, once. Their
--   "Updated" time is kept: nothing happened in those conversations.
--
-- A ticket that becomes private this way gets a privacy_changed entry in its
-- activity log (reason private_category), by whoever made the change. Writes
-- with no signed-in user (service role, migrations) are not logged, because
-- activity_log.actor_id is required.
--
-- No category is marked here: category names differ between installations.
-- Re-runnable.

ALTER TABLE categories
  ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN categories.is_private IS
  'Tickets in this category are always private (#142).';

-- ---------- tickets: keep tickets in a private category private ----------

CREATE OR REPLACE FUNCTION public.enforce_private_category()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.is_private OR NEW.category_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM categories WHERE id = NEW.category_id AND is_private) THEN
    RETURN NEW;
  END IF;
  -- Making a ticket that stays in a private category public is refused, so
  -- the caller learns it did not happen.
  IF TG_OP = 'UPDATE'
     AND OLD.category_id IS NOT DISTINCT FROM NEW.category_id
     AND OLD.is_private THEN
    RAISE EXCEPTION 'Tickets in a private category cannot be public.'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.is_private := true;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tickets_enforce_private_category ON tickets;
CREATE TRIGGER tickets_enforce_private_category
  BEFORE INSERT OR UPDATE OF category_id, is_private ON tickets
  FOR EACH ROW EXECUTE FUNCTION public.enforce_private_category();

-- Logs a ticket that became private because of its category.
CREATE OR REPLACE FUNCTION public.log_private_category_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM categories WHERE id = NEW.category_id AND is_private) THEN
    RETURN NULL;
  END IF;
  INSERT INTO activity_log (ticket_id, actor_id, action, details)
  VALUES (
    NEW.id,
    auth.uid(),
    'privacy_changed',
    jsonb_build_object('from', false, 'to', true, 'reason', 'private_category')
  );
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tickets_log_private_category ON tickets;
CREATE TRIGGER tickets_log_private_category
  AFTER UPDATE OF category_id, is_private ON tickets
  FOR EACH ROW
  WHEN (NOT OLD.is_private AND NEW.is_private AND NEW.category_id IS NOT NULL)
  EXECUTE FUNCTION public.log_private_category_change();

-- ---------- tickets.updated_at: let the backfill below keep it ----------

CREATE OR REPLACE FUNCTION public.tickets_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('helpdesk.keep_updated_at', true) = 'on' THEN
    RETURN NEW;
  END IF;
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tickets_updated_at ON tickets;
CREATE TRIGGER tickets_updated_at BEFORE UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION public.tickets_touch_updated_at();

-- ---------- categories: marking one Private makes its tickets private ----------

CREATE OR REPLACE FUNCTION public.privatize_category_tickets()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM set_config('helpdesk.keep_updated_at', 'on', true);
  UPDATE tickets SET is_private = true
  WHERE category_id = NEW.id AND NOT is_private;
  PERFORM set_config('helpdesk.keep_updated_at', 'off', true);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS categories_privatize_tickets ON categories;
CREATE TRIGGER categories_privatize_tickets
  AFTER UPDATE OF is_private ON categories
  FOR EACH ROW
  WHEN (NEW.is_private AND NOT OLD.is_private)
  EXECUTE FUNCTION public.privatize_category_tickets();

-- Trigger functions are not meant to be called directly.
REVOKE EXECUTE ON FUNCTION public.enforce_private_category() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.log_private_category_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.privatize_category_tickets() FROM PUBLIC, anon, authenticated;
