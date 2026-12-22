-- ============================================================
-- 018 — Ticket notification emails link to the ticket
-- ============================================================
-- No seeded notification email linked to its ticket, so a recipient had to
-- find the ticket on their own. The app now passes {{ticketUrl}} (absolute,
-- built from APP_URL) to every ticket notification, and this migration ends
-- those templates with "[View ticket #{{ticketId}}]({{ticketUrl}})".
--
-- Only templates whose body is still the text 001 seeded are changed: an
-- admin's own wording is kept (add {{ticketUrl}} by hand in Admin ›
-- Templates). is_customized cannot tell them apart, because saving the
-- Templates page marks every template customized.
--
-- It also repairs two seeds that 001 wrote with a literal backslash-n
-- ('...\n\n...' in a standard SQL string), which emails showed as "\n\n".
--
-- Row changes only. Re-runnable: a changed body no longer matches.

UPDATE public.notification_templates
SET body = replace(body, '\n', E'\n'),
    updated_at = now()
WHERE event_type IN ('consolidated_update', 'bulk_action_summary')
  AND strpos(body, '\n') > 0;

UPDATE public.notification_templates AS t
SET body = shipped.body || E'\n\n[View ticket #{{ticketId}}]({{ticketUrl}})',
    updated_at = now()
FROM (VALUES
  ('new_post', 'There is a new reply on your ticket "{{ticketTitle}}".'),
  ('status_changed', 'The status of your ticket "{{ticketTitle}}" has been changed to {{newStatus}}.'),
  ('urgency_changed', 'The urgency of your ticket "{{ticketTitle}}" has been changed to {{newUrgency}}.'),
  ('severity_changed', 'The severity of your ticket "{{ticketTitle}}" has been changed to {{newSeverity}}.'),
  ('privacy_changed', 'The privacy setting of your ticket "{{ticketTitle}}" has been updated.'),
  ('consolidated_update', E'There have been updates to your ticket "{{ticketTitle}}":\n\n{{changeList}}'),
  ('agent_assigned', 'An agent has been assigned to your ticket "{{ticketTitle}}".'),
  ('agent_assigned_to_agent', 'You have been assigned to ticket "{{ticketTitle}}".'),
  ('user_reply_to_agent', 'There is a new reply on your assigned ticket "{{ticketTitle}}" from {{authorName}}.'),
  ('auto_reopen', 'Ticket "{{ticketTitle}}" has been re-opened by a new reply from {{authorName}}.'),
  ('csat_submitted', E'A {{rating}}-star rating was submitted on ticket "{{ticketTitle}}" by {{userName}}.\n\n{{comment}}'),
  ('sla_approaching_first_response', 'The first response SLA target for ticket "{{ticketTitle}}" is approaching. {{elapsedTime}} of {{targetTime}} business hours elapsed ({{percentage}}%).'),
  ('sla_approaching_resolution', 'The resolution SLA target for ticket "{{ticketTitle}}" is approaching. {{elapsedTime}} of {{targetTime}} business hours elapsed ({{percentage}}%).'),
  ('sla_breached_first_response', 'The first response SLA target for ticket "{{ticketTitle}}" has been breached. Target was {{targetTime}} business hours; {{elapsedTime}} has elapsed.'),
  ('sla_breached_resolution', 'The resolution SLA target for ticket "{{ticketTitle}}" has been breached. Target was {{targetTime}} business hours; {{elapsedTime}} has elapsed.')
) AS shipped (event_type, body)
WHERE t.event_type = shipped.event_type
  AND replace(t.body, E'\r\n', E'\n') = shipped.body;
