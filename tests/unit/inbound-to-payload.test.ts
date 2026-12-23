import { describe, it, expect } from 'vitest';
import { simpleParser } from 'mailparser';
import { toPayload, headerView, fallbackMessageId } from '@/lib/email/inbound/to-payload';

const parse = (raw: string) => simpleParser(raw.replace(/\n/g, '\r\n'));
const FB = fallbackMessageId(5, 42);

describe('toPayload', () => {
  it('maps a plain text message', async () => {
    const p = await parse('From: Ann <ann@example.com>\nTo: help@x.com\nSubject: Hello\nMessage-ID: <a@b>\nContent-Type: text/plain\n\nBody text\n');
    const r = toPayload(p, { fallbackMessageId: FB })!;
    expect(r.from).toBe('ann@example.com');
    expect(r.subject).toBe('Hello');
    expect(r.text.trim()).toBe('Body text');
    expect(r.messageId).toBe('<a@b>');
    expect(r.references).toEqual([]);
  });

  it('maps HTML-only mail', async () => {
    const p = await parse('From: ann@example.com\nSubject: H\nContent-Type: text/html\n\n<p>Hi</p>\n');
    const r = toPayload(p, { fallbackMessageId: FB })!;
    expect(r.html).toContain('<p>Hi</p>');
    expect(typeof r.text).toBe('string');
  });

  it('uses the fallback Message-ID when the header is missing', async () => {
    const p = await parse('From: ann@example.com\nSubject: H\n\nx\n');
    expect(fallbackMessageId(5, 42)).toBe('<imap-5-42@helpdesk.local>');
    expect(toPayload(p, { fallbackMessageId: FB })!.messageId).toBe('<imap-5-42@helpdesk.local>');
  });

  it('decodes encoded subjects', async () => {
    const enc = Buffer.from('Привет мир', 'utf8').toString('base64');
    const p = await parse(`From: ann@example.com\nSubject: =?UTF-8?B?${enc}?=\n\nx\n`);
    expect(toPayload(p, { fallbackMessageId: FB })!.subject).toBe('Привет мир');
  });

  it('carries In-Reply-To and References as an array', async () => {
    const p = await parse('From: ann@example.com\nSubject: Re: H\nIn-Reply-To: <r1@b>\nReferences: <r1@b>\n\nx\n');
    const r = toPayload(p, { fallbackMessageId: FB })!;
    expect(r.inReplyTo).toBe('<r1@b>');
    expect(r.references).toEqual(['<r1@b>']);
    const p2 = await parse('From: ann@example.com\nSubject: Re: H\nReferences: <r1@b> <r2@b>\n\nx\n');
    expect(toPayload(p2, { fallbackMessageId: FB })!.references).toEqual(['<r1@b>', '<r2@b>']);
  });

  it('drops attachments over the size limit and keeps the message', async () => {
    const big = Buffer.alloc(2000, 1).toString('base64');
    const small = Buffer.from('hello').toString('base64');
    const raw = [
      'From: ann@example.com', 'Subject: A', 'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="bb"', '',
      '--bb', 'Content-Type: text/plain', '', 'body', '',
      '--bb', 'Content-Type: application/pdf; name="big.pdf"', 'Content-Disposition: attachment; filename="big.pdf"', 'Content-Transfer-Encoding: base64', '', big, '',
      '--bb', 'Content-Type: text/plain; name="s.txt"', 'Content-Disposition: attachment; filename="s.txt"', 'Content-Transfer-Encoding: base64', '', small, '',
      '--bb--', '',
    ].join('\n');
    const r = toPayload(await parse(raw), { fallbackMessageId: FB, maxAttachmentBytes: 1000 })!;
    expect(r.text.trim()).toBe('body');
    expect(r.attachments).toHaveLength(1);
    expect(r.attachments![0]).toMatchObject({ filename: 's.txt', size: 5, content: small });
  });

  it('sets senderVerified from Authentication-Results', async () => {
    const mk = (ar: string) => parse(`${ar}From: ann@example.com\nSubject: S\n\nx\n`);
    const ok = toPayload(await mk('Authentication-Results: mx.h.com; dmarc=pass header.from=example.com\n'), { fallbackMessageId: FB })!;
    expect(ok.senderVerified).toBe(true);
    const no = toPayload(await mk(''), { fallbackMessageId: FB })!;
    expect(no.senderVerified).toBe(false);
  });

  it('returns null without a From address', async () => {
    const p = await parse('Subject: S\n\nx\n');
    expect(toPayload(p, { fallbackMessageId: FB })).toBeNull();
  });
});

describe('headerView', () => {
  it('keeps order, unfolds, and returns arrays for repeats', async () => {
    const p = await parse('Authentication-Results: first;\n dmarc=pass\nAuthentication-Results: second\nFrom: a@b.com\nContent-Type: text/plain; charset=utf-8\n\nx\n');
    const h = headerView(p);
    expect(h.get('authentication-results')).toEqual(['first; dmarc=pass', 'second']);
    expect(h.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(h.get('missing')).toBeUndefined();
  });
});
