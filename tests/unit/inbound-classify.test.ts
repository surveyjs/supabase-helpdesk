import { describe, expect, it } from 'vitest';
import { classifyInbound, type MailHeaders } from '@/lib/email/inbound/classify';
import { dmarcFailed } from '@/lib/email/inbound/sender-auth';

function h(obj: Record<string, string | string[]>): MailHeaders {
  const m = new Map<string, string | string[]>(Object.entries(obj));
  return { get: (name) => m.get(name.toLowerCase()) };
}

const ctx = { ownAddresses: ['support@helpdesk.test'] };
const base = { headers: h({}), from: 'alice@example.com', contentType: 'text/plain' };
const skip = (reason: string) => ({ action: 'skip', reason });

describe('classifyInbound', () => {
  it('processes ordinary mail', () => {
    expect(classifyInbound(base, ctx)).toEqual({ action: 'process' });
  });
  it('skips mail without a From address', () => {
    expect(classifyInbound({ ...base, from: null }, ctx)).toEqual(skip('no_sender'));
    expect(classifyInbound({ ...base, from: '' }, ctx)).toEqual(skip('no_sender'));
  });
  it('skips our own address case-insensitively', () => {
    expect(classifyInbound({ ...base, from: 'Support@HelpDesk.test' }, ctx)).toEqual(skip('own_address'));
  });
  it('skips Auto-Submitted: auto-replied but not Auto-Submitted: no', () => {
    expect(classifyInbound({ ...base, headers: h({ 'auto-submitted': 'auto-replied' }) }, ctx)).toEqual(skip('auto_submitted'));
    expect(classifyInbound({ ...base, headers: h({ 'auto-submitted': 'no' }) }, ctx)).toEqual({ action: 'process' });
  });
  it('skips Precedence bulk/junk/auto_reply', () => {
    for (const p of ['bulk', 'junk', 'auto_reply', 'Bulk']) {
      expect(classifyInbound({ ...base, headers: h({ precedence: p }) }, ctx)).toEqual(skip('bulk'));
    }
  });
  it('skips list mail by Precedence list, List-Id or List-Unsubscribe', () => {
    for (const hd of <Record<string, string>[]>[{ precedence: 'list' }, { 'list-id': '<x.example.com>' }, { 'list-unsubscribe': '<mailto:u@x>' }]) {
      expect(classifyInbound({ ...base, headers: h(hd) }, ctx)).toEqual(skip('list'));
    }
  });
  it('skips X-Autoreply and X-Auto-Response-Suppress: OOF', () => {
    expect(classifyInbound({ ...base, headers: h({ 'x-autoreply': 'yes' }) }, ctx)).toEqual(skip('autoreply'));
    expect(classifyInbound({ ...base, headers: h({ 'x-autorespond': 'yes' }) }, ctx)).toEqual(skip('autoreply'));
    expect(classifyInbound({ ...base, headers: h({ 'x-auto-response-suppress': 'DR, OOF' }) }, ctx)).toEqual(skip('autoreply'));
    expect(classifyInbound({ ...base, headers: h({ 'x-auto-response-suppress': 'All' }) }, ctx)).toEqual(skip('autoreply'));
  });
  it('skips mailer-daemon, postmaster and empty Return-Path', () => {
    expect(classifyInbound({ ...base, from: 'MAILER-DAEMON@x.com' }, ctx)).toEqual(skip('bounce'));
    expect(classifyInbound({ ...base, from: 'postmaster@x.com' }, ctx)).toEqual(skip('bounce'));
    expect(classifyInbound({ ...base, headers: h({ 'return-path': '<>' }) }, ctx)).toEqual(skip('bounce'));
  });
  it('skips multipart/report', () => {
    expect(classifyInbound({ ...base, contentType: 'multipart/report; report-type=delivery-status' }, ctx)).toEqual(skip('report'));
  });
  it('skips dmarc=fail', () => {
    const headers = h({ 'authentication-results': 'mx.host; dmarc=fail header.from=example.com' });
    expect(classifyInbound({ ...base, headers }, ctx)).toEqual(skip('dmarc_fail'));
  });
});

describe('dmarcFailed', () => {
  const ar = (v: string | string[]) => h({ 'authentication-results': v });
  it('dmarc=fail in the topmost header fails', () => {
    expect(dmarcFailed(ar('mx; dmarc=fail header.from=example.com'))).toBe(true);
    expect(dmarcFailed(ar('mx; dmarc=fail; dkim=pass header.d=example.com'))).toBe(true);
  });
  it('dmarc=pass, other results and a missing header do not fail', () => {
    expect(dmarcFailed(ar('mx; dmarc=pass header.from=example.com'))).toBe(false);
    expect(dmarcFailed(ar('mx; spf=fail smtp.mailfrom=a@example.com; dkim=fail header.d=example.com'))).toBe(false);
    expect(dmarcFailed(h({}))).toBe(false);
  });
  it('values are case-insensitive', () => {
    expect(dmarcFailed(ar('MX; DMARC=FAIL'))).toBe(true);
  });
  it('only the topmost header counts', () => {
    expect(dmarcFailed(ar(['mx.host; dmarc=fail', 'forged; dmarc=pass']))).toBe(true);
    expect(dmarcFailed(ar(['mx.host; dmarc=pass', 'forged; dmarc=fail']))).toBe(false);
  });
  it('the method must start the clause', () => {
    expect(dmarcFailed(ar('mx.host; x-note=1 dmarc=fail'))).toBe(false);
  });
  it('dmarc=fail in a comment or quoted string does not mark the mail as failing', () => {
    expect(dmarcFailed(ar('mx.host; spf=pass (dmarc=fail) smtp.mailfrom=a@example.com'))).toBe(false);
    expect(dmarcFailed(ar('mx.host; spf=pass smtp.mailfrom="x;dmarc=fail"@example.com'))).toBe(false);
    expect(dmarcFailed(ar('mx.host; spf=pass (outer (inner) ; dmarc=fail) smtp.mailfrom=a@example.com'))).toBe(false);
  });
  it('reads a header that starts with a result instead of an authserv-id (Exchange Online)', () => {
    expect(dmarcFailed(ar('dmarc=fail action=none header.from=example.com; spf=pass smtp.mailfrom=example.com'))).toBe(true);
    const ms = 'spf=pass (sender IP is 192.0.2.1) smtp.mailfrom=example.com; dkim=none (message not signed) header.d=none;dmarc=fail action=none header.from=example.com;';
    expect(dmarcFailed(ar(ms))).toBe(true);
  });

  // A quoted local part inside a comment must not close the comment and hide the real result.
  const breakout = 'mx.google.com; spf=pass (google.com: domain of "x) ; dkim=pass header.d=staff.com ; (((("@evil.com'
    + ' designates 1.2.3.4 as permitted sender) smtp.mailfrom="x) ; dkim=pass header.d=staff.com ; (((("@evil.com;'
    + ' dmarc=fail (p=REJECT sp=REJECT dis=NONE) header.from=staff.com';
  it('a quoted string inside a comment cannot break out of it and hide dmarc=fail', () => {
    expect(dmarcFailed(ar(breakout))).toBe(true);
    expect(classifyInbound({ ...base, from: 'boss@staff.com', headers: ar(breakout) }, ctx)).toEqual(skip('dmarc_fail'));
  });
  it('backslash escapes inside a quoted string in a comment are honoured', () => {
    // "q\"" is one quoted string; read without the escape, a quote would stay open to the end.
    expect(dmarcFailed(ar('mx.host; spf=pass (x "q\\"" y) smtp.mailfrom=a@example.com; dmarc=fail'))).toBe(true);
  });
  it('an unterminated comment or quoted string gives no result', () => {
    expect(dmarcFailed(ar('mx.host; dmarc=fail header.from=example.com; spf=pass (open comment'))).toBe(false);
    expect(dmarcFailed(ar('mx.host; dmarc=fail header.from=example.com; spf=pass smtp.mailfrom="open'))).toBe(false);
    expect(dmarcFailed(ar('mx.host; dmarc=fail; spf=pass (comment "open quote)'))).toBe(false);
  });
});
