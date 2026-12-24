import { createServiceRoleClient } from '@/lib/supabase/server';
import { renderMarkdown } from '@/lib/utils/markdown';
import { DEFAULT_TEMPLATES } from '@/lib/constants/notification-templates';
import { runtimeConfig } from '@/lib/runtime-config';

/**
 * Absolute URL of a path in this app, for links that leave the browser
 * (emails). `path` starts with "/".
 */
export function appUrl(path: string): string {
  return `${runtimeConfig().appUrl.replace(/\/+$/, '')}${path}`;
}

/**
 * An email client has no page origin to resolve a root-relative link against,
 * so `href="/tickets/1/x"` leads nowhere. Point root-relative href/src
 * attributes (but not protocol-relative "//host") at `origin`.
 */
export function absolutizeRootRelativeUrls(html: string, origin: string): string {
  const base = origin.replace(/\/+$/, '');
  return html.replace(/\b(href|src)="\/(?![\/\\])/g, `$1="${base}/`);
}

/**
 * Render a notification template for a given event type.
 * Fetches the template from the database, falls back to defaults.
 * Replaces {{placeholder}} tokens with provided values.
 * Renders the Markdown body to sanitized HTML whose links are absolute.
 */
export async function renderTemplate(
  eventType: string,
  placeholders: Record<string, string>,
): Promise<{ subject: string; html: string }> {
  const supabase = createServiceRoleClient();

  // Try to get template from DB
  const { data: template } = await supabase
    .from('notification_templates')
    .select('subject, body, is_customized')
    .eq('event_type', eventType)
    .single();

  let subject: string;
  let body: string;

  if (template) {
    subject = template.subject;
    body = template.body;
  } else if (DEFAULT_TEMPLATES[eventType]) {
    subject = DEFAULT_TEMPLATES[eventType].subject;
    body = DEFAULT_TEMPLATES[eventType].body;
  } else {
    subject = 'Notification';
    body = 'You have a new notification.';
  }

  // Replace placeholders in subject and body
  for (const [key, value] of Object.entries(placeholders)) {
    const token = `{{${key}}}`;
    subject = subject.replaceAll(token, value);
    body = body.replaceAll(token, value);
  }

  // Render markdown body to HTML
  const html = absolutizeRootRelativeUrls(await renderMarkdown(body), runtimeConfig().appUrl);

  return { subject, html };
}
