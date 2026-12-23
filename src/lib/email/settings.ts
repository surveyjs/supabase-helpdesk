import { createHash } from 'node:crypto';
import { createServiceRoleClient } from '@/lib/supabase/server';

export type InboundMode = 'off' | 'imap' | 'webhook';
export type FetchMode = 'poll' | 'idle';
export type ImapSettings = {
  host: string; port: number; tls: boolean; username: string;
  folder: string; processedFolder: string; skippedFolder: string;
  fetchMode: FetchMode; pollSeconds: number;
  /** Trusted Authentication-Results server (authserv-id); empty = trust the topmost header. */
  authservId: string;
};
export type IncomingMailSettings = { mode: InboundMode; replyToAddress: string; imap: ImapSettings };

export const POLL_SECONDS = { min: 30, max: 3600, default: 60 } as const;
export const IDLE_SAFETY_POLL_SECONDS = 300;

const SETTING_KEYS = [
  'inbound_email_mode', 'inbound_email_reply_to_address',
  'imap_host', 'imap_port', 'imap_tls', 'imap_username', 'imap_folder',
  'imap_processed_folder', 'imap_skipped_folder', 'imap_fetch_mode', 'imap_poll_seconds',
  'imap_authserv_id',
];

export function clampPollSeconds(n: number): number {
  if (!Number.isFinite(n)) return POLL_SECONDS.default;
  return Math.min(POLL_SECONDS.max, Math.max(POLL_SECONDS.min, Math.round(n)));
}

function toMode(v: string | undefined): InboundMode {
  return v === 'imap' || v === 'webhook' ? v : 'off';
}

export function parseIncomingMailSettings(rows: { key: string; value: string }[]): IncomingMailSettings {
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const str = (k: string, d: string) => {
    const v = m.get(k);
    return v === undefined || v === '' ? d : v;
  };
  const port = Number(m.get('imap_port'));
  return {
    mode: toMode(m.get('inbound_email_mode')),
    replyToAddress: (m.get('inbound_email_reply_to_address') ?? '').trim(),
    imap: {
      host: str('imap_host', ''),
      port: Number.isInteger(port) && port > 0 ? port : 993,
      tls: m.get('imap_tls') !== 'false',
      username: str('imap_username', ''),
      folder: str('imap_folder', 'INBOX'),
      processedFolder: str('imap_processed_folder', 'HelpDesk/Processed'),
      skippedFolder: str('imap_skipped_folder', 'HelpDesk/Skipped'),
      fetchMode: m.get('imap_fetch_mode') === 'idle' ? 'idle' : 'poll',
      pollSeconds: m.has('imap_poll_seconds') ? clampPollSeconds(Number(m.get('imap_poll_seconds'))) : POLL_SECONDS.default,
      authservId: (m.get('imap_authserv_id') ?? '').trim(),
    },
  };
}

export async function getIncomingMailSettings(): Promise<IncomingMailSettings> {
  const supabase = createServiceRoleClient();
  const { data, error } = await supabase.from('app_settings').select('key, value').in('key', SETTING_KEYS);
  if (error) throw new Error(`Failed to read mail settings: ${error.message}`);
  return parseIncomingMailSettings((data ?? []) as { key: string; value: string }[]);
}

export async function getInboundMode(): Promise<InboundMode> {
  const supabase = createServiceRoleClient();
  const { data } = await supabase.from('app_settings').select('value').eq('key', 'inbound_email_mode').single();
  return toMode(data?.value);
}

export function mailboxFingerprint(imap: Pick<ImapSettings, 'host' | 'port' | 'username' | 'folder'>): string {
  const parts = [imap.host.trim().toLowerCase(), String(imap.port), imap.username.trim().toLowerCase(), imap.folder];
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function supportAddress(s: IncomingMailSettings, senderEmail: string): string {
  if (s.replyToAddress) return s.replyToAddress;
  if (s.mode === 'imap' && EMAIL_LIKE.test(s.imap.username)) return s.imap.username;
  return senderEmail;
}

type SecretName = 'imap_password' | 'smtp_password';

export async function getSecret(name: SecretName): Promise<string | null> {
  const { data, error } = await createServiceRoleClient().rpc('get_oauth_secret', { secret_name: name });
  if (error) throw new Error(`Vault read of ${name} failed: ${error.message}`);
  return typeof data === 'string' && data !== '' ? data : null;
}

export async function setSecret(name: SecretName, value: string): Promise<void> {
  const { error } = await createServiceRoleClient().rpc('store_oauth_secret', {
    secret_name: name,
    secret_value: value,
    secret_description: name === 'imap_password' ? 'IMAP mailbox password' : 'SMTP password',
  });
  if (error) throw new Error(`Vault write of ${name} failed: ${error.message}`);
}
