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

  const dmarcFail = /\bdmarc=fail\b/.test(text);
  let verified = /\bdmarc=pass\b/.test(text);
  if (!verified && domain && /\bdkim=pass\b/.test(text)) {
    verified = [...tagValues(text, 'header.d'), ...tagValues(text, 'header.i')].some((v) => aligns(v, domain));
  }
  if (!verified && domain && /\bspf=pass\b/.test(text)) {
    verified = tagValues(text, 'smtp.mailfrom').some((v) => aligns(v, domain));
  }
  return { verified, dmarcFail };
}
