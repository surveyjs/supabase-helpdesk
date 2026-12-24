import { NextResponse } from 'next/server';
import { processInboundEmail } from '@/lib/actions/inbound-email';
import { getInboundMode } from '@/lib/email/settings';
import type { InboundEmailPayload } from '@/lib/actions/inbound-email';

/**
 * POST handler for receiving inbound emails from the email provider (webhook).
 *
 * Supports a generic payload format. Provider-specific adapters can be added
 * by extending the parsePayload function.
 *
 * Responses tell the provider whether to deliver the message again:
 * - 401 when the bearer token is missing/invalid, and 503 when no webhook
 *   secret is configured at all (so a misconfiguration is noticed rather than
 *   silently accepting forged mail);
 * - 400 when the body cannot be parsed (a retry would fail the same way);
 * - 500 when processing failed, so the provider retries: the Message-ID claim
 *   was released, so the retry is processed rather than skipped as a duplicate;
 * - 200 for everything else, including expected rejections (missing sender,
 *   unknown sender, no access), which must not be retried.
 */
export async function POST(request: Request) {
  try {
    // -----------------------------------------------------------
    // Authenticate webhook request
    // -----------------------------------------------------------
    const authHeader = request.headers.get('Authorization');
    const webhookSecret = process.env.INBOUND_EMAIL_WEBHOOK_SECRET ?? process.env.CRON_SECRET;

    // Fail closed: if no secret is configured the endpoint would otherwise
    // accept unauthenticated, forgeable inbound mail (spoofed senders creating
    // tickets/posts as arbitrary users). Require a secret to be set.
    if (!webhookSecret) {
      console.error(
        '[inbound-email-webhook] Rejected: no INBOUND_EMAIL_WEBHOOK_SECRET or CRON_SECRET configured.',
      );
      return NextResponse.json({ error: 'Webhook not configured' }, { status: 503 });
    }

    if (authHeader !== `Bearer ${webhookSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // In imap mode the mailbox is the source of truth; refuse webhook delivery.
    if ((await getInboundMode()) === 'imap') {
      return NextResponse.json({ error: 'Inbound mail is read from the mailbox' }, { status: 503 });
    }

    // -----------------------------------------------------------
    // Parse the inbound email payload
    // -----------------------------------------------------------
    const contentType = request.headers.get('Content-Type') ?? '';
    let payload: InboundEmailPayload;

    try {
      if (contentType.includes('multipart/form-data')) {
        payload = await parseMultipartPayload(request);
      } else {
        // application/json, and the default
        payload = await parseJsonPayload(request);
      }
    } catch (err) {
      console.error('[inbound-email-webhook] Unreadable payload:', err);
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    if (!payload.from) {
      return NextResponse.json({ received: true, error: 'Missing sender' }, { status: 200 });
    }

    // -----------------------------------------------------------
    // Process the email
    // -----------------------------------------------------------
    const result = await processInboundEmail(payload);
    if (!result.success) {
      return NextResponse.json({ error: result.error ?? 'Processing failed' }, { status: 500 });
    }

    return NextResponse.json({ received: true }, { status: 200 });
  } catch (err) {
    console.error('[inbound-email-webhook] Error processing request:', err);
    return NextResponse.json({ error: 'Processing failed' }, { status: 500 });
  }
}

// ============================================================
// Payload Parsers (Provider-specific adapters)
// ============================================================

/**
 * Parse a JSON payload (generic format or SendGrid-like).
 */
async function parseJsonPayload(request: Request): Promise<InboundEmailPayload> {
  const json = await request.json();

  // Support both flat format and nested envelope formats
  const from = extractEmail(json.from ?? json.sender ?? json.envelope?.from ?? '');
  const subject = json.subject ?? '';
  const text = json.text ?? json.plain ?? json.body ?? '';
  const html = json.html ?? '';
  const messageId = json.messageId ?? json.message_id ?? json['Message-ID'] ?? '';

  // Parse attachments
  const attachments = parseAttachments(json.attachments ?? []);

  return { from, subject, text, html, messageId, attachments };
}

/**
 * Parse a multipart/form-data payload (SendGrid Inbound Parse format).
 */
async function parseMultipartPayload(request: Request): Promise<InboundEmailPayload> {
  const formData = await request.formData();

  const from = extractEmail((formData.get('from') as string) ?? '');
  const subject = (formData.get('subject') as string) ?? '';
  const text = (formData.get('text') as string) ?? '';
  const html = (formData.get('html') as string) ?? '';
  const messageId = (formData.get('message_id') as string) ?? '';

  // Parse attachment info
  const attachmentInfoRaw = formData.get('attachment-info') as string;
  const attachments: InboundEmailPayload['attachments'] = [];

  if (attachmentInfoRaw) {
    try {
      const attachmentInfo = JSON.parse(attachmentInfoRaw);
      for (const key of Object.keys(attachmentInfo)) {
        const file = formData.get(key) as File | null;
        if (file) {
          const buffer = await file.arrayBuffer();
          const base64 = Buffer.from(buffer).toString('base64');
          attachments.push({
            filename: attachmentInfo[key].filename ?? file.name,
            content: base64,
            contentType: attachmentInfo[key].type ?? file.type,
            size: file.size,
          });
        }
      }
    } catch {
      // Ignore attachment parsing errors
    }
  }

  return { from, subject, text, html, messageId, attachments };
}

/**
 * Extract plain email address from a From header value.
 * e.g., "John Doe <john@example.com>" → "john@example.com"
 */
function extractEmail(from: string): string {
  if (!from) return '';
  const match = from.match(/<([^>]+)>/);
  return match ? match[1].trim().toLowerCase() : from.trim().toLowerCase();
}

/**
 * Parse attachment array from various provider formats.
 */
function parseAttachments(
  raw: Array<Record<string, unknown>>,
): InboundEmailPayload['attachments'] {
  if (!Array.isArray(raw)) return [];

  return raw
    .filter((att) => att && typeof att === 'object')
    .map((att) => ({
      filename: String(att.filename ?? att.name ?? 'attachment'),
      content: String(att.content ?? att.data ?? ''),
      contentType: String(att.contentType ?? att.content_type ?? att.type ?? 'application/octet-stream'),
      size: Number(att.size ?? 0),
    }));
}
