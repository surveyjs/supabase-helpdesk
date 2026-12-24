import type { MailHeaders } from './classify';

function allValues(v: string | string[] | undefined): string[] {
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.filter((s) => typeof s === 'string' && s.trim() !== '');
}

/**
 * Drops RFC 5322 comments (balanced, nested parentheses) and quoted strings, honouring
 * backslash escapes. Both carry text the sender controls (an envelope sender echoed by
 * the receiving host, a quoted local part), so none of it may create a clause or a result.
 * A quoted string is recognised inside a comment too, so a quoted local part cannot close
 * the comment. A comment becomes a space (it separates tokens); a quoted string disappears.
 * Returns null when the value ends inside a comment or a quoted string.
 */
function stripCommentsAndQuotes(s: string): string | null {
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
      else if (c === '"') inQuote = true;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) out += ' ';
      continue;
    }
    if (c === '"') inQuote = true;
    else if (c === '(') depth = 1;
    else out += c;
  }
  return depth > 0 || inQuote ? null : out;
}

/** The method results of one Authentication-Results value, lower-cased: `dmarc=fail` → ['dmarc', 'fail']. */
function methodResults(raw: string): [string, string][] {
  const stripped = stripCommentsAndQuotes(raw);
  if (stripped === null) return [];
  const text = stripped.toLowerCase().replace(/\s*=\s*/g, '=');
  const [head, ...rest] = text.split(';');
  // RFC 8601 requires the authserv-id, but some hosts (Exchange Online) start with a result:
  // then the first part is a clause too.
  const clauses = (head.trim().split(/\s+/)[0] ?? '').includes('=') ? [head, ...rest] : rest;
  const results: [string, string][] = [];
  for (const clause of clauses) {
    // The method must start the clause; a "dmarc=fail" later in it is just a property value.
    const m = /^\s*([\w-]+)=([\w-]+)/.exec(clause);
    if (m) results.push([m[1], m[2]]);
  }
  return results;
}

/**
 * True when the topmost Authentication-Results header (added by the receiving host; lower ones
 * can be forged) reports `dmarc=fail`. Such mail is skipped. Nothing else is read from the
 * header: incoming mail never gets staff rights, so no sender is "verified" here.
 */
export function dmarcFailed(headers: MailHeaders): boolean {
  const [top] = allValues(headers.get('authentication-results'));
  if (!top) return false;
  return methodResults(top).some(([method, result]) => method === 'dmarc' && result === 'fail');
}
