/** Ends every ticket notification email: an absolute link to the ticket. */
export const TICKET_LINK = '[View ticket #{{ticketId}}]({{ticketUrl}})';

/**
 * Default notification templates.
 * Used at seed time and for "Reset to Default" functionality.
 */
export const DEFAULT_TEMPLATES: Record<string, { subject: string; body: string }> = {
  new_post: {
    subject: 'New reply on your ticket',
    body: 'There is a new reply on your ticket "{{ticketTitle}}".\n\n' + TICKET_LINK,
  },
  status_changed: {
    subject: 'Ticket status updated',
    body: 'The status of your ticket "{{ticketTitle}}" has been changed to {{newStatus}}.\n\n' + TICKET_LINK,
  },
  agent_assigned: {
    subject: 'Agent assigned to your ticket',
    body: 'An agent has been assigned to your ticket "{{ticketTitle}}".\n\n' + TICKET_LINK,
  },
  agent_assigned_to_agent: {
    subject: "You've been assigned a ticket",
    body: 'You have been assigned to ticket "{{ticketTitle}}".\n\n' + TICKET_LINK,
  },
  user_reply_to_agent: {
    subject: 'New reply on your assigned ticket',
    body: 'There is a new reply on your assigned ticket "{{ticketTitle}}" from {{authorName}}.\n\n' + TICKET_LINK,
  },
  auto_reopen: {
    subject: 'Ticket re-opened by user reply',
    body: 'Ticket "{{ticketTitle}}" has been re-opened by a new reply from {{authorName}}.\n\n' + TICKET_LINK,
  },
  duplicate_post: {
    subject: 'Ticket marked as duplicate',
    body: 'This ticket has been closed as a duplicate of [#{{ticketId}}](/tickets/{{ticketId}}/redirect).',
  },
  merge_post: {
    subject: 'Ticket merged',
    body: 'This ticket has been merged into [#{{ticketId}}](/tickets/{{ticketId}}/redirect).',
  },
  merge_banner: {
    subject: 'Merge stub banner',
    body: 'This ticket has been merged into [#{{ticketId}}](/tickets/{{ticketId}}/redirect). All posts have been moved.',
  },
  urgency_changed: {
    subject: 'Ticket urgency updated',
    body: 'The urgency of your ticket "{{ticketTitle}}" has been changed to {{newUrgency}}.\n\n' + TICKET_LINK,
  },
  severity_changed: {
    subject: 'Ticket severity updated',
    body: 'The severity of your ticket "{{ticketTitle}}" has been changed to {{newSeverity}}.\n\n' + TICKET_LINK,
  },
  privacy_changed: {
    subject: 'Ticket privacy updated',
    body: 'The privacy setting of your ticket "{{ticketTitle}}" has been updated.\n\n' + TICKET_LINK,
  },
  consolidated_update: {
    subject: 'Updates on your ticket',
    body: 'There have been updates to your ticket "{{ticketTitle}}":\n\n{{changeList}}\n\n' + TICKET_LINK,
  },
  bulk_action_summary: {
    subject: '{{actionType}} applied to {{ticketCount}} tickets',
    body: 'Agent {{actorName}} performed a bulk action: {{actionType}} on {{ticketCount}} ticket(s).\n\nAffected tickets:\n{{ticketList}}',
  },
  clone_origin_note: {
    subject: 'Cloned ticket origin note',
    body: 'This ticket is a copy of a post from [#{{ticketId}}](/tickets/{{ticketId}}/redirect).',
  },
  clone_comment_reply: {
    subject: 'Comment cloned to a new ticket',
    body: 'Hello {{userName}}, I created a separate ticket on your behalf: [{{ticketTitle}}](/tickets/{{ticketId}}/redirect).',
  },
};

/** Available placeholders per event type */
export const TEMPLATE_PLACEHOLDERS: Record<string, string[]> = {
  new_post: ['ticketTitle', 'ticketId', 'authorName', 'ticketUrl'],
  status_changed: ['ticketTitle', 'ticketId', 'newStatus', 'oldStatus', 'ticketUrl'],
  agent_assigned: ['ticketTitle', 'ticketId', 'agentName', 'ticketUrl'],
  agent_assigned_to_agent: ['ticketTitle', 'ticketId', 'agentName', 'ticketUrl'],
  user_reply_to_agent: ['ticketTitle', 'ticketId', 'authorName', 'ticketUrl'],
  auto_reopen: ['ticketTitle', 'ticketId', 'authorName', 'ticketUrl'],
  duplicate_post: ['ticketId'],
  merge_post: ['ticketId'],
  merge_banner: ['ticketId'],
  urgency_changed: ['ticketTitle', 'ticketId', 'oldUrgency', 'newUrgency', 'ticketUrl'],
  severity_changed: ['ticketTitle', 'ticketId', 'oldSeverity', 'newSeverity', 'ticketUrl'],
  privacy_changed: ['ticketTitle', 'ticketId', 'ticketUrl'],
  consolidated_update: ['ticketTitle', 'ticketId', 'ticketUrl', 'changeList', 'agentName', 'ownerName'],
  bulk_action_summary: ['actionType', 'ticketCount', 'actorName', 'ticketList'],
  clone_origin_note: ['ticketId'],
  clone_comment_reply: ['userName', 'ticketTitle', 'ticketId'],
};

/** Human-readable label for event types */
export const TEMPLATE_LABELS: Record<string, string> = {
  new_post: 'New Reply',
  status_changed: 'Status Changed',
  agent_assigned: 'Agent Assigned (to user)',
  agent_assigned_to_agent: 'Agent Assigned (to agent)',
  user_reply_to_agent: 'User Reply (to agent)',
  auto_reopen: 'Auto Re-open',
  duplicate_post: 'Duplicate Post',
  merge_post: 'Merge Post',
  merge_banner: 'Merge Banner',
  urgency_changed: 'Urgency Changed',
  severity_changed: 'Severity Changed',
  privacy_changed: 'Privacy Changed',
  consolidated_update: 'Consolidated Update',
  bulk_action_summary: 'Bulk Action Summary',
  clone_origin_note: 'Clone Origin Note',
  clone_comment_reply: 'Clone Comment Reply',
};
