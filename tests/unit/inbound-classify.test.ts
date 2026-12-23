import { describe, expect, it } from 'vitest';
import { classifyInbound, type MailHeaders } from '@/lib/email/inbound/classify';
import { authservIdOf, senderAuth } from '@/lib/email/inbound/sender-auth';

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

describe('senderAuth', () => {
  const ar = (v: string | string[]) => h({ 'authentication-results': v });
  it('senderAuth: dmarc=pass verifies', () => {
    expect(senderAuth(ar('mx; dmarc=pass header.from=example.com'), 'a@example.com')).toEqual({ verified: true, dmarcFail: false });
  });
  it('senderAuth: dkim=pass for the From domain verifies, for another domain does not', () => {
    expect(senderAuth(ar('mx; dkim=pass header.d=example.com'), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar('mx; dkim=pass header.i=@mail.example.com'), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar('mx; dkim=pass header.d=other.com'), 'a@example.com').verified).toBe(false);
    expect(senderAuth(ar('mx; dkim=pass header.d=badexample.com'), 'a@example.com').verified).toBe(false);
  });
  it('senderAuth: spf=pass for the From domain verifies', () => {
    expect(senderAuth(ar('mx; spf=pass smtp.mailfrom=a@example.com'), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar('mx; spf=pass smtp.mailfrom=bounce.example.com'), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar('mx; spf=pass smtp.mailfrom=a@badexample.com'), 'a@example.com').verified).toBe(false);
    expect(senderAuth(ar('mx; spf=pass smtp.mailfrom=a@other.com'), 'a@example.com').verified).toBe(false);
  });
  it('senderAuth: a pass cannot borrow the domain of another clause', () => {
    expect(senderAuth(ar('mx.host; dkim=pass header.d=attacker.com; dkim=fail header.d=example.com'), 'admin@example.com').verified).toBe(false);
    expect(senderAuth(ar('mx.host; spf=pass smtp.mailfrom=a@attacker.com; spf=fail smtp.mailfrom=a@example.com'), 'admin@example.com').verified).toBe(false);
  });
  it('senderAuth: a single clause that passes and aligns verifies, among several methods', () => {
    expect(senderAuth(ar('mx.host; spf=fail smtp.mailfrom=a@other.com; dkim=pass header.d=example.com; arc=none'), 'a@example.com').verified).toBe(true);
  });
  it('senderAuth: dmarc=fail overrides other passes', () => {
    expect(senderAuth(ar('mx; dmarc=fail; dkim=pass header.d=example.com'), 'a@example.com')).toEqual({ verified: false, dmarcFail: true });
  });
  it('senderAuth: values are case-insensitive', () => {
    expect(senderAuth(ar('MX; DMARC=PASS header.from=EXAMPLE.com'), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar('MX; DKIM=Pass header.d=Example.COM'), 'a@Example.com').verified).toBe(true);
    expect(senderAuth(ar('MX; DMARC=FAIL'), 'a@example.com').dmarcFail).toBe(true);
  });
  it('senderAuth: only the topmost header counts', () => {
    expect(senderAuth(ar(['mx.host; dmarc=fail', 'forged; dmarc=pass']), 'a@example.com')).toEqual({ verified: false, dmarcFail: true });
  });
  it('senderAuth: missing header is unverified', () => {
    expect(senderAuth(h({}), 'a@example.com')).toEqual({ verified: false, dmarcFail: false });
  });

  // C1: text the sender controls (envelope sender, comments, quoted strings) must not create a result.
  it('senderAuth: dmarc=pass inside a comment does not verify', () => {
    const v = 'mx.host; spf=pass (mx: domain of dmarc=pass@evil.com designates 1.2.3.4 as permitted sender) smtp.mailfrom=a@evil.com';
    expect(senderAuth(ar(v), 'admin@example.com').verified).toBe(false);
  });
  it('senderAuth: a quoted local part cannot open its own clause', () => {
    const v = 'mx.host; spf=pass smtp.mailfrom="x;dmarc=pass"@evil.com';
    expect(senderAuth(ar(v), 'admin@example.com').verified).toBe(false);
    const v2 = 'mx.host; spf=pass smtp.mailfrom="x;dkim=pass header.d=example.com"@evil.com';
    expect(senderAuth(ar(v2), 'admin@example.com').verified).toBe(false);
  });
  it('senderAuth: an unquoted smtp.mailfrom=dmarc=pass@evil.com does not verify', () => {
    const v = 'mx.host; spf=pass smtp.mailfrom=dmarc=pass@evil.com';
    expect(senderAuth(ar(v), 'admin@example.com').verified).toBe(false);
  });
  it('senderAuth: nested comments are removed as a whole', () => {
    const v = 'mx.host; spf=pass (outer (inner) ; dmarc=pass header.from=example.com) smtp.mailfrom=a@evil.com';
    expect(senderAuth(ar(v), 'admin@example.com').verified).toBe(false);
    const ok = 'mx.host (a (b) c); dkim=pass (good (nested) sig) header.d=example.com';
    expect(senderAuth(ar(ok), 'admin@example.com').verified).toBe(true);
  });
  it('senderAuth: dmarc=pass needs header.from aligned with the From domain', () => {
    expect(senderAuth(ar('mx.host; dmarc=pass'), 'a@example.com').verified).toBe(false);
    expect(senderAuth(ar('mx.host; dmarc=pass header.from=evil.com'), 'a@example.com').verified).toBe(false);
    expect(senderAuth(ar('mx.host; dmarc=pass (p=NONE) header.from=example.com'), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar('mx.host; dmarc=pass header.from=mail.example.com'), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar('mx.host; dmarc=pass header.from=example.com'), 'a@mail.example.com').verified).toBe(true);
  });
  it('senderAuth: the method must start the clause', () => {
    expect(senderAuth(ar('mx.host; arc=none dmarc=pass header.from=example.com'), 'a@example.com').verified).toBe(false);
    expect(senderAuth(ar('mx.host; x-note=1 dmarc=fail'), 'a@example.com').dmarcFail).toBe(false);
  });
  it('senderAuth: dmarc=fail in a comment or quoted string does not mark the mail as failing', () => {
    expect(senderAuth(ar('mx.host; spf=pass (dmarc=fail) smtp.mailfrom=a@example.com'), 'a@example.com'))
      .toEqual({ verified: true, dmarcFail: false });
  });
});

describe('senderAuth with a trusted authserv-id (R11)', () => {
  const ar = (v: string | string[]) => h({ 'authentication-results': v });
  const trusted = { authservId: 'MX.Example.com' };
  it('uses the header stamped by the trusted server', () => {
    expect(senderAuth(ar('mx.example.com; dmarc=pass header.from=example.com'), 'a@example.com', trusted).verified).toBe(true);
    expect(senderAuth(ar('mx.example.com 1; dkim=pass header.d=example.com'), 'a@example.com', trusted).verified).toBe(true);
  });
  it('ignores headers from any other server', () => {
    expect(senderAuth(ar('evil.host; dmarc=pass header.from=example.com'), 'a@example.com', trusted))
      .toEqual({ verified: false, dmarcFail: false });
  });
  it('a forged header above the trusted one is skipped', () => {
    const headers = ar(['forged.host; dmarc=pass header.from=example.com', 'mx.example.com; dmarc=fail header.from=example.com']);
    expect(senderAuth(headers, 'a@example.com', trusted)).toEqual({ verified: false, dmarcFail: true });
    const headers2 = ar(['forged.host; dmarc=pass header.from=example.com', 'mx.example.com; spf=none']);
    expect(senderAuth(headers2, 'a@example.com', trusted).verified).toBe(false);
  });
  it('a forged header naming the trusted server in a comment does not match', () => {
    expect(senderAuth(ar('(mx.example.com) evil.host; dmarc=pass header.from=example.com'), 'a@example.com', trusted).verified)
      .toBe(false);
  });
  it('uses the topmost of several trusted headers', () => {
    const headers = ar(['mx.example.com; dmarc=fail header.from=example.com', 'mx.example.com; dmarc=pass header.from=example.com']);
    expect(senderAuth(headers, 'a@example.com', trusted).dmarcFail).toBe(true);
  });
  it('an empty trusted id keeps the topmost-header behaviour', () => {
    expect(senderAuth(ar('any.host; dmarc=pass header.from=example.com'), 'a@example.com', { authservId: '' }).verified).toBe(true);
  });
  it('a header without an authserv-id (Exchange Online style) is read in full but never trusted', () => {
    const ms = 'spf=pass (sender IP is 192.0.2.1) smtp.mailfrom=example.com; dkim=none (message not signed) header.d=none;dmarc=none action=none header.from=example.com;';
    expect(senderAuth(ar(ms), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar(ms), 'a@example.com', trusted).verified).toBe(false);
    expect(authservIdOf(ar(ms))).toBe('');
  });
  it('authservIdOf reads the topmost authserv-id without comments', () => {
    expect(authservIdOf(ar(['(c) MX.Example.com 1; dmarc=pass', 'other; none']))).toBe('mx.example.com');
    expect(authservIdOf(h({}))).toBeNull();
  });
});

describe('classifyInbound with a trusted authserv-id', () => {
  it('skips dmarc=fail only from the trusted server', () => {
    const forged = h({ 'authentication-results': ['evil; dmarc=fail header.from=example.com', 'mx.example.com; dmarc=pass header.from=example.com'] });
    expect(classifyInbound({ ...base, headers: forged }, { ...ctx, authservId: 'mx.example.com' })).toEqual({ action: 'process' });
    const real = h({ 'authentication-results': ['evil; dmarc=pass header.from=example.com', 'mx.example.com; dmarc=fail header.from=example.com'] });
    expect(classifyInbound({ ...base, headers: real }, { ...ctx, authservId: 'mx.example.com' })).toEqual(skip('dmarc_fail'));
  });
});
