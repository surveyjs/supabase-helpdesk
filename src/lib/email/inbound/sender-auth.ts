import type { MailHeaders } from './classify';

export type SenderAuth = { verified: boolean; dmarcFail: boolean };

function firstValue(v: string | string[] | undefined): string | null {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' && s.trim() ? s : null;
}

// True when `host` equals `domain` or is a subdomain of it (not a bare string suffix).
function aligns(host: string, domain: string): boolean {
  const h = host.trim().toLowerCase().replace(/^.*@/, '').replace(/[>;,)"']+$/, '');
  return h === domain || h.endsWith('.' + domain);
}

function tagValues(text: string, tag: string): string[] {
  const re = new RegExp(`${tag.replace('.', '\\.')}=("?)([^\\s;"]+)\\1`, 'gi');
  return [...text.matchAll(re)].map((m) => m[2]);
}

/** Reads only the topmost Authentication-Results header (added by our own receiving server). */
export function senderAuth(headers: MailHeaders, fromAddress: string): SenderAuth {
  const raw = firstValue(headers.get('authentication-results'));
  if (!raw) return { verified: false, dmarcFail: false };
  const text = raw.toLowerCase();
  const domain = fromAddress.toLowerCase().split('@').pop() ?? '';

  const clauses = text.split(';');
  const dmarcFail = /\bdmarc=fail\b/.test(text);
  // Each method result is judged within its own clause so a pass cannot borrow another clause's domain.
  const verified =
    !dmarcFail &&
    clauses.some((c) => {
      if (/\bdmarc=pass\b/.test(c)) return true;
      if (!domain) return false;
      if (/\bdkim=pass\b/.test(c)) {
        return [...tagValues(c, 'header.d'), ...tagValues(c, 'header.i')].some((v) => aligns(v, domain));
      }
      if (/\bspf=pass\b/.test(c)) return tagValues(c, 'smtp.mailfrom').some((v) => aligns(v, domain));
      return false;
    });
  return { verified, dmarcFail };
}
