import { describe, expect, it } from 'vitest';
import { classifyInbound, type MailHeaders } from '@/lib/email/inbound/classify';
import { senderAuth } from '@/lib/email/inbound/sender-auth';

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
    expect(senderAuth(ar('MX; DMARC=PASS'), 'a@example.com').verified).toBe(true);
    expect(senderAuth(ar('MX; DKIM=Pass header.d=Example.COM'), 'a@Example.com').verified).toBe(true);
    expect(senderAuth(ar('MX; DMARC=FAIL'), 'a@example.com').dmarcFail).toBe(true);
  });
  it('senderAuth: only the topmost header counts', () => {
    expect(senderAuth(ar(['mx.host; dmarc=fail', 'forged; dmarc=pass']), 'a@example.com')).toEqual({ verified: false, dmarcFail: true });
  });
  it('senderAuth: missing header is unverified', () => {
    expect(senderAuth(h({}), 'a@example.com')).toEqual({ verified: false, dmarcFail: false });
  });
});
