import type { ParsedMail } from 'mailparser';
import type { InboundAttachment, InboundEmailPayload } from '@/lib/actions/inbound-email';
import type { MailHeaders } from './classify';
import { senderAuth } from './sender-auth';

// Default cap; the real per-install limit (app_settings.max_file_size_mb) is enforced again
// when the payload is processed, and callers may pass it in via opts.maxAttachmentBytes.
export const MAX_INBOUND_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Headers in original top-to-bottom order as plain strings (repeated keys become string[]). */
export function headerView(parsed: ParsedMail): MailHeaders {
  const map = new Map<string, string[]>();
  for (const { key, line } of parsed.headerLines ?? []) {
    const k = key.toLowerCase();
    const value = line.slice(line.indexOf(':') + 1).replace(/\r?\n[ \t]+/g, ' ').trim();
    const list = map.get(k);
    if (list) list.push(value);
    else map.set(k, [value]);
  }
  return {
    get(name: string) {
      const list = map.get(name.toLowerCase());
      if (!list) return undefined;
      return list.length === 1 ? list[0] : list;
    },
  };
}

export function fallbackMessageId(uidValidity: number, uid: number): string {
  return `<imap-${uidValidity}-${uid}@helpdesk.local>`;
}

export function toPayload(
  parsed: ParsedMail,
  opts: { fallbackMessageId: string; maxAttachmentBytes?: number; authservId?: string },
): InboundEmailPayload | null {
  const from = parsed.from?.value?.[0]?.address?.trim();
  if (!from) return null;
  const limit = opts.maxAttachmentBytes ?? MAX_INBOUND_ATTACHMENT_BYTES;

  const attachments: InboundAttachment[] = [];
  for (const a of parsed.attachments ?? []) {
    const size = a.size ?? a.content.length;
    if (size > limit) continue;
    attachments.push({
      filename: a.filename || 'attachment',
      content: a.content.toString('base64'),
      contentType: a.contentType || 'application/octet-stream',
      size,
    });
  }

  const refs = parsed.references;
  return {
    from,
    subject: parsed.subject ?? '',
    text: parsed.text ?? '',
    html: typeof parsed.html === 'string' ? parsed.html : undefined,
    messageId: parsed.messageId || opts.fallbackMessageId,
    inReplyTo: parsed.inReplyTo || undefined,
    references: Array.isArray(refs) ? refs : refs ? [refs] : [],
    senderVerified: senderAuth(headerView(parsed), from, { authservId: opts.authservId }).verified,
    attachments,
  };
}
