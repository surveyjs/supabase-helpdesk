import type { MailHeaders } from './classify';

export type SenderAuth = { verified: boolean; dmarcFail: boolean };
export type SenderAuthOptions = {
  /** Only Authentication-Results headers stamped by this server count; empty = the topmost header. */
  authservId?: string;
};

type MethodResult = { method: 'dmarc' | 'dkim' | 'spf'; result: string; props: Map<string, string[]> };
type ParsedResults = { authservId: string; results: MethodResult[] };

function allValues(v: string | string[] | undefined): string[] {
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.filter((s) => typeof s === 'string' && s.trim() !== '');
}

/**
 * Drops RFC 5322 comments (balanced, nested parentheses) and quoted strings, honouring
 * backslash escapes. Both carry text the sender controls (an envelope sender echoed by
 * the receiving host, a quoted local part), so none of it may create a clause or a result.
 * A comment becomes a space (it separates tokens); a quoted string disappears.
 */
function stripCommentsAndQuotes(s: string): string {
  let out = '';
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuote) {
      if (c === '\\') i++;
      else if (c === '"') inQuote = false;
      continue;
    }
    if (depth > 0) {
      if (c === '\\') i++;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) out += ' ';
      continue;
    }
    if (c === '"') inQuote = true;
    else if (c === '(') depth = 1;
    else out += c;
  }
  return out;
}

/** Splits one Authentication-Results value into its authserv-id and method results (lower-cased). */
function parseResults(raw: string): ParsedResults {
  const text = stripCommentsAndQuotes(raw).toLowerCase().replace(/\s*=\s*/g, '=');
  const [head, ...rest] = text.split(';');
  const first = head.trim().split(/\s+/)[0] ?? '';
  // RFC 8601 requires the authserv-id, but some hosts (Exchange Online) start with a result:
  // then there is no id (it can never match a trusted server) and the first part is a clause.
  const noId = first.includes('=');
  const authservId = noId ? '' : first;
  const clauses = noId ? [head, ...rest] : rest;
  const results: MethodResult[] = [];
  for (const clause of clauses) {
    // The method must start the clause; a "dmarc=pass" later in it is just a property value.
    const m = /^\s*(dmarc|dkim|spf)=([\w-]+)/.exec(clause);
    if (!m) continue;
    const props = new Map<string, string[]>();
    for (const token of clause.slice(m[0].length).trim().split(/\s+/)) {
      const eq = token.indexOf('=');
      if (eq <= 0) continue;
      const key = token.slice(0, eq);
      props.set(key, [...(props.get(key) ?? []), token.slice(eq + 1)]);
    }
    results.push({ method: m[1] as MethodResult['method'], result: m[2], props });
  }
  return { authservId, results };
}

function domainOf(value: string): string {
  return value.trim().replace(/^.*@/, '').replace(/[>;,)"'.]+$/, '');
}

// True when `host` equals `domain` or is a subdomain of it (not a bare string suffix).
function aligns(host: string, domain: string): boolean {
  const h = domainOf(host);
  return h !== '' && (h === domain || h.endsWith('.' + domain));
}

// DMARC's header.from is the From domain itself; accept it, a subdomain, or a parent (never a bare TLD).
function dmarcAligns(headerFrom: string, domain: string): boolean {
  const h = domainOf(headerFrom);
  return aligns(h, domain) || (h.includes('.') && domain.endsWith('.' + h));
}

/** The header the check relies on: the topmost one, or the topmost one stamped by the trusted server. */
function trustedResults(headers: MailHeaders, opts: SenderAuthOptions): ParsedResults | null {
  const all = allValues(headers.get('authentication-results'));
  const trusted = (opts.authservId ?? '').trim().toLowerCase();
  if (!trusted) return all.length > 0 ? parseResults(all[0]) : null;
  for (const raw of all) {
    const parsed = parseResults(raw);
    if (parsed.authservId === trusted) return parsed;
  }
  return null;
}

/**
 * authserv-id of the topmost Authentication-Results header, for "Test connection" to show:
 * null when there is no such header, '' when the header names no server.
 */
export function authservIdOf(headers: MailHeaders): string | null {
  const [top] = allValues(headers.get('authentication-results'));
  if (!top) return null;
  return parseResults(top).authservId;
}

/**
 * Sender check from Authentication-Results. Only one header counts: the topmost one (added by
 * the receiving host; lower ones can be forged), or, when `authservId` is set, the topmost
 * one that server stamped, so a forged header above it is ignored.
 */
export function senderAuth(headers: MailHeaders, fromAddress: string, opts: SenderAuthOptions = {}): SenderAuth {
  const parsed = trustedResults(headers, opts);
  if (!parsed) return { verified: false, dmarcFail: false };
  const domain = fromAddress.toLowerCase().split('@').pop()?.trim() ?? '';

  const dmarcFail = parsed.results.some((r) => r.method === 'dmarc' && r.result === 'fail');
  // Each method result is judged within its own clause so a pass cannot borrow another clause's domain.
  const verified =
    !dmarcFail &&
    !!domain &&
    parsed.results.some(({ method, result, props }) => {
      if (result !== 'pass') return false;
      const values = (...keys: string[]) => keys.flatMap((k) => props.get(k) ?? []);
      if (method === 'dmarc') return values('header.from').some((v) => dmarcAligns(v, domain));
      if (method === 'dkim') return values('header.d', 'header.i').some((v) => aligns(v, domain));
      return values('smtp.mailfrom').some((v) => aligns(v, domain));
    });
  return { verified, dmarcFail };
}
