import { senderAuth } from './sender-auth';

export type MailHeaders = { get(name: string): string | string[] | undefined }; // lower-case names
export type ClassifyInput = { headers: MailHeaders; from: string | null; contentType: string | null };
/** ownAddresses lower-cased; authservId = trusted Authentication-Results server (empty: topmost header). */
export type ClassifyContext = { ownAddresses: string[]; authservId?: string };
export type SkipReason =
  | 'no_sender' | 'auto_submitted' | 'bulk' | 'list' | 'autoreply'
  | 'bounce' | 'report' | 'own_address' | 'dmarc_fail';
export type Classification = { action: 'process' } | { action: 'skip'; reason: SkipReason };

function str(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' ? s : undefined;
}

export function classifyInbound(input: ClassifyInput, ctx: ClassifyContext): Classification {
  const { headers } = input;
  const skip = (reason: SkipReason): Classification => ({ action: 'skip', reason });
  const from = input.from?.trim().toLowerCase();
  if (!from) return skip('no_sender');
  if (ctx.ownAddresses.includes(from)) return skip('own_address');

  const autoSubmitted = str(headers.get('auto-submitted'))?.trim().toLowerCase();
  if (autoSubmitted !== undefined && autoSubmitted !== 'no') return skip('auto_submitted');

  const precedence = str(headers.get('precedence'))?.trim().toLowerCase();
  if (precedence === 'bulk' || precedence === 'junk' || precedence === 'auto_reply') return skip('bulk');
  if (precedence === 'list' || headers.get('list-id') !== undefined || headers.get('list-unsubscribe') !== undefined) {
    return skip('list');
  }

  const suppress = str(headers.get('x-auto-response-suppress'))?.toLowerCase() ?? '';
  if (
    headers.get('x-autoreply') !== undefined ||
    headers.get('x-autorespond') !== undefined ||
    /\b(oof|all)\b/.test(suppress)
  ) {
    return skip('autoreply');
  }

  const local = from.split('@')[0];
  if (local === 'mailer-daemon' || local === 'postmaster' || str(headers.get('return-path'))?.trim() === '<>') {
    return skip('bounce');
  }

  if (input.contentType?.trim().toLowerCase().startsWith('multipart/report')) return skip('report');

  if (senderAuth(headers, from, { authservId: ctx.authservId }).dmarcFail) return skip('dmarc_fail');
  return { action: 'process' };
}
