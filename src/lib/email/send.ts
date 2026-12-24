import nodemailer, { type SendMailOptions } from 'nodemailer';
import { randomBytes } from 'node:crypto';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { getIncomingMailSettings, getSecret, supportAddress, type IncomingMailSettings } from '@/lib/email/settings';

const MAIL_SETTINGS_TTL_MS = 60_000;
let _mailSettingsCache: { value: IncomingMailSettings; expiresAt: number } | null = null;

/** Incoming-mail settings, cached briefly so notification batches do not re-query app_settings. */
async function cachedMailSettings(): Promise<IncomingMailSettings> {
  if (_mailSettingsCache && _mailSettingsCache.expiresAt > Date.now()) return _mailSettingsCache.value;
  const value = await getIncomingMailSettings();
  _mailSettingsCache = { value, expiresAt: Date.now() + MAIL_SETTINGS_TTL_MS };
  return value;
}

export function __resetMailSettingsCacheForTests(): void {
  _mailSettingsCache = null;
}

export const TICKET_MESSAGE_ID_RE = /^<?ticket-(\d+)\.[0-9a-f]{16}@([^>\s]+)>?$/i;

export function ticketMessageId(ticketId: number, senderEmail: string): string {
  const domain = senderEmail.slice(senderEmail.lastIndexOf('@') + 1);
  return `<ticket-${ticketId}.${randomBytes(8).toString('hex')}@${domain}>`;
}

/** SMTP password: the Vault secret, falling back to the legacy column (also if Vault is unreachable). */
export async function resolveSmtpPassword(columnValue: string | null | undefined): Promise<string> {
  try {
    return (await getSecret('smtp_password')) || columnValue || '';
  } catch (err) {
    console.error('[email] Vault read of smtp_password failed, using column:', err);
    return columnValue || '';
  }
}

/**
 * Send an email using the SMTP configuration stored in the email_config table.
 * If SMTP is not configured or not verified, logs a warning and returns false.
 *
 * When inbound email is on, sets the Reply-To header (the support address)
 * so recipients can reply directly.
 * If a ticketId is provided, includes [Ticket #ID] in the subject for thread matching.
 */
export async function sendEmail(
  to: string,
  subject: string,
  htmlBody: string,
  options?: { ticketId?: number },
): Promise<boolean> {
  try {
    const supabase = createServiceRoleClient();

    const { data: config, error } = await supabase
      .from('email_config')
      .select('*')
      .limit(1)
      .single();

    if (error || !config) {
      console.warn('[email] No email config found, skipping email send.');
      return false;
    }

    if (!config.smtp_host || !config.sender_email) {
      console.warn('[email] SMTP not configured, skipping email send.');
      return false;
    }

    if (!config.is_verified) {
      console.warn('[email] SMTP not verified, skipping email send.');
      return false;
    }

    const smtpPassword = await resolveSmtpPassword(config.smtp_password);
    const transporter = nodemailer.createTransport({
      host: config.smtp_host,
      port: config.smtp_port,
      secure: config.smtp_port === 465,
      auth:
        config.smtp_username
          ? { user: config.smtp_username, pass: smtpPassword }
          : undefined,
    });

    // Strip CR/LF to prevent email header injection
    const safeSubject = subject.replace(/[\r\n]/g, ' ');

    // Build mail options
    const mailOptions: SendMailOptions = {
      from: `"${config.sender_name}" <${config.sender_email}>`,
      to,
      subject: safeSubject,
      html: htmlBody,
    };

    // Reply-To and [Ticket #ID] prefix whenever the helpdesk reads a mailbox
    try {
      const inbound = await cachedMailSettings();
      if (inbound.mode !== 'off') {
        mailOptions.replyTo = supportAddress(inbound, config.sender_email);
        if (options?.ticketId && !safeSubject.includes(`[Ticket #${options.ticketId}]`)) {
          mailOptions.subject = `[Ticket #${options.ticketId}] ${safeSubject}`;
        }
      }
    } catch {
      // Non-critical: continue sending without Reply-To
    }

    // Our own Message-ID lets replies be matched to the ticket, whatever the mode
    if (options?.ticketId) {
      mailOptions.messageId = ticketMessageId(options.ticketId, config.sender_email);
    }

    await transporter.sendMail(mailOptions);

    return true;
  } catch (err) {
    console.error('[email] Failed to send email:', err);
    return false;
  }
}

/**
 * Send a test email to verify SMTP settings.
 * Uses provided config (not from DB) so admin can test before saving.
 */
export async function sendTestEmailRaw(config: {
  smtp_host: string;
  smtp_port: number;
  smtp_username: string;
  smtp_password: string;
  sender_email: string;
  sender_name: string;
}, to: string): Promise<{ success: boolean; error?: string }> {
  try {
    const transporter = nodemailer.createTransport({
      host: config.smtp_host,
      port: config.smtp_port,
      secure: config.smtp_port === 465,
      auth:
        config.smtp_username
          ? { user: config.smtp_username, pass: config.smtp_password }
          : undefined,
    });

    await transporter.sendMail({
      from: `"${config.sender_name}" <${config.sender_email}>`,
      to,
      subject: 'HelpDesk Test Email',
      html: '<p>This is a test email from HelpDesk. If you received this, your SMTP configuration is working correctly.</p>',
    });

    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[email] Test email failed:', message);
    return { success: false, error: message };
  }
}
