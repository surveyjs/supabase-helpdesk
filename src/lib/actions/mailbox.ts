'use server';

import { revalidatePath } from 'next/cache';
import { requireAdminRole, logAudit } from './_admin-helpers';
import {
  clampPollSeconds, getSecret, mailboxFingerprint, setSecret,
  type ImapSettings, type InboundMode,
} from '@/lib/email/settings';
import { supabaseMailboxStore } from '@/lib/email/inbound/mailbox-state';
import { testImap, type NewestMessageAuth } from '@/lib/email/inbound/imap-client';
import { runMailboxCheck } from '@/lib/email/inbound/imap-fetch';

export type MailboxStatus = {
  lastCheckAt: string | null; lastSuccessAt: string | null; lastError: string | null;
  lastNewCount: number | null; hasPassword: boolean; storedFingerprint: string | null;
};
type ActionResult = { message?: string; error?: string };

const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** An authserv-id is one token (usually a host name): no spaces, separators, comments or quotes. */
const AUTHSERV_ID = /^[^\s;()"\\]*$/;
const NOT_STARTED = 'Choose where to start reading: save the incoming mail settings again.';

function text(formData: FormData, name: string): string {
  const v = formData.get(name);
  return typeof v === 'string' ? v.trim() : '';
}

function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Reads the IMAP fields of the form, applying defaults; returns an error message on bad input. */
function parseImapForm(formData: FormData): { imap: ImapSettings } | { error: string } {
  const portText = text(formData, 'imap_port');
  const port = portText === '' ? 993 : Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: 'Port must be a number from 1 to 65535.' };
  const fetchMode = text(formData, 'imap_fetch_mode') || 'poll';
  if (fetchMode !== 'poll' && fetchMode !== 'idle') return { error: 'Fetch mode must be poll or idle.' };
  const pollText = text(formData, 'imap_poll_seconds');
  const authservId = text(formData, 'imap_authserv_id').toLowerCase();
  if (!AUTHSERV_ID.test(authservId)) {
    return { error: 'Trusted Authentication-Results server must be a single name, such as mx.example.com.' };
  }
  return {
    imap: {
      host: text(formData, 'imap_host'),
      port,
      tls: formData.get('imap_tls') === 'on',
      username: text(formData, 'imap_username'),
      folder: text(formData, 'imap_folder') || 'INBOX',
      processedFolder: text(formData, 'imap_processed_folder') || 'HelpDesk/Processed',
      skippedFolder: text(formData, 'imap_skipped_folder') || 'HelpDesk/Skipped',
      fetchMode,
      pollSeconds: clampPollSeconds(pollText === '' ? NaN : Number(pollText)),
      authservId,
    },
  };
}

export async function saveIncomingMailSettings(formData: FormData): Promise<ActionResult> {
  const { supabase, profile } = await requireAdminRole();

  const mode = text(formData, 'inbound_mode');
  if (mode !== 'off' && mode !== 'imap' && mode !== 'webhook') return { error: 'Choose how incoming mail is received.' };
  const replyTo = text(formData, 'reply_to_address');
  const parsed = parseImapForm(formData);
  if ('error' in parsed) return parsed;
  const { imap } = parsed;

  if (mode === 'webhook') {
    if (!replyTo) return { error: 'Reply-to address is required for the webhook.' };
    if (!EMAIL_LIKE.test(replyTo)) return { error: 'Reply-to address must be a valid email.' };
  } else if (replyTo && !EMAIL_LIKE.test(replyTo)) {
    return { error: 'Reply-to address must be a valid email.' };
  }

  const startMode = text(formData, 'start_mode') === 'since' ? 'since' : 'now';
  const startSince = text(formData, 'start_since');
  if (startSince && !isValidDate(startSince)) return { error: 'Start date must be a valid date (YYYY-MM-DD).' };

  const newPassword = formData.get('imap_password');
  const passwordChanged = typeof newPassword === 'string' && newPassword.trim() !== '';

  const store = supabaseMailboxStore();
  let newFingerprint: string | null = null;
  if (mode === 'imap') {
    if (!imap.host) return { error: 'IMAP host is required.' };
    if (!imap.username) return { error: 'IMAP username is required.' };
    if (!passwordChanged && !(await getSecret('imap_password'))) return { error: 'Enter the mailbox password.' };
    const fp = mailboxFingerprint(imap);
    if ((await store.read()).fingerprint !== fp) {
      if (startMode === 'since' && !startSince) return { error: 'Choose the date to start reading from.' };
      newFingerprint = fp;
    }
  }

  const settings: Record<string, string> = {
    inbound_email_mode: mode satisfies InboundMode,
    inbound_email_reply_to_address: replyTo,
    imap_host: imap.host,
    imap_port: String(imap.port),
    imap_tls: imap.tls ? 'true' : 'false',
    imap_username: imap.username,
    imap_folder: imap.folder,
    imap_processed_folder: imap.processedFolder,
    imap_skipped_folder: imap.skippedFolder,
    imap_fetch_mode: imap.fetchMode,
    imap_poll_seconds: String(imap.pollSeconds),
    imap_authserv_id: imap.authservId,
  };

  // Order matters: settings first, then the start point, then the password, so a failure
  // leaves the mailbox visibly unconfigured or stale instead of half-switched.
  const failedKeys: string[] = [];
  for (const [key, value] of Object.entries(settings)) {
    try {
      const { data, error } = await supabase.from('app_settings').update({ value }).eq('key', key).select('key');
      if (error || !data || data.length !== 1) failedKeys.push(key);
    } catch {
      failedKeys.push(key);
    }
  }
  if (failedKeys.length > 0) return { error: `Failed to save settings (${failedKeys.join(', ')}). The start point and password were not changed.` };

  const details: Record<string, unknown> = { ...settings, password_changed: passwordChanged };
  if (newFingerprint) {
    try {
      await store.setStart(newFingerprint, startMode, startMode === 'since' ? startSince : null);
    } catch (e) {
      return { error: `Settings were saved but the start point could not be stored: ${e instanceof Error ? e.message : 'unknown error'}. Save again to retry.` };
    }
    details.start_mode = startMode;
    details.start_since = startMode === 'since' ? startSince : null;
  }

  if (passwordChanged) {
    try {
      await setSecret('imap_password', (newPassword as string).trim());
    } catch (e) {
      return { error: `Settings were saved but the password could not be stored: ${e instanceof Error ? e.message : 'unknown error'}. Enter it again and save.` };
    }
  }

  await logAudit(supabase, profile.id, 'update_incoming_mail_settings', 'app_settings', null, details);
  revalidatePath('/admin/email');
  return { message: 'Incoming mail settings saved.' };
}

export async function testImapConnection(formData: FormData): Promise<ActionResult> {
  await requireAdminRole();
  const parsed = parseImapForm(formData);
  if ('error' in parsed) return parsed;
  const { imap } = parsed;
  if (!imap.host || !imap.username) return { error: 'Enter the IMAP host and username.' };

  const typed = formData.get('imap_password');
  const password = typeof typed === 'string' && typed.trim() !== '' ? typed.trim() : await getSecret('imap_password');
  if (!password) return { error: 'Enter the mailbox password.' };

  const result = await testImap(
    { host: imap.host, port: imap.port, tls: imap.tls, username: imap.username, password },
    { folder: imap.folder, processed: imap.processedFolder, skipped: imap.skippedFolder },
  );
  if (!result.ok) return { error: result.error };
  const missing = result.missingFolders.length > 0 ? ` Will create: ${result.missingFolders.join(', ')}.` : '';
  return {
    message: `Connected. ${result.messages} messages in ${imap.folder}.${missing}${authNote(result.newest, imap)}`,
  };
}

/** What Test connection says about the Authentication-Results header staff verification relies on. */
function authNote(newest: NewestMessageAuth, imap: Pick<ImapSettings, 'folder' | 'authservId'>): string {
  let found = '';
  if ('empty' in newest) found = ` ${imap.folder} is empty, so no Authentication-Results header could be read.`;
  else if ('error' in newest) found = ` Could not read the newest message: ${newest.error}.`;
  else if (newest.authservId === null) found = ' No Authentication-Results header found on the newest message.';
  else if (newest.authservId === '') {
    found = ' The newest message\'s Authentication-Results header names no server, so it cannot match a trusted server.';
  }
  else found = ` Newest message: Authentication-Results added by ${newest.authservId}.`;

  if (!imap.authservId) {
    return `${found} No trusted server is set, so staff senders are verified by the topmost Authentication-Results header.`;
  }
  if ('authservId' in newest && newest.authservId && newest.authservId !== imap.authservId) {
    return `${found} That is not the trusted server you entered (${imap.authservId}).`;
  }
  return found;
}

export async function checkMailboxNow(): Promise<ActionResult> {
  await requireAdminRole();
  const r = await runMailboxCheck('manual');
  if (r.status === 'error') return { error: r.error };
  if (r.status === 'skipped') {
    if (r.reason === 'busy') return { message: 'A check is already running.' };
    if (r.reason === 'off') return { error: 'Incoming mail is not set to IMAP.' };
    if (r.reason === 'not_started') return { error: NOT_STARTED };
    return { error: 'The mailbox settings changed during the check. Try again.' };
  }
  if (r.baselined) return { message: 'Connected. Mail that arrives from now on will be read.' };
  return { message: `Checked: ${r.processed} new, ${r.skipped} skipped, ${r.failed} failed` };
}

export async function getMailboxStatus(): Promise<MailboxStatus> {
  await requireAdminRole();
  const state = await supabaseMailboxStore().read();
  return {
    lastCheckAt: state.lastCheckAt?.toISOString() ?? null,
    lastSuccessAt: state.lastSuccessAt?.toISOString() ?? null,
    lastError: state.lastError,
    lastNewCount: state.lastNewCount,
    hasPassword: !!(await getSecret('imap_password')),
    storedFingerprint: state.fingerprint,
  };
}
