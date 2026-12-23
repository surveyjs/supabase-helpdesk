import { createServerClient } from '@/lib/supabase/server';
import { getMailboxStatus } from '@/lib/actions/mailbox';
import { getIncomingMailSettings, mailboxFingerprint } from '@/lib/email/settings';
import { runtimeConfig } from '@/lib/runtime-config';
import { EmailConfigForm } from './EmailConfigForm';
import { IncomingMailForm } from './IncomingMailForm';

export default async function AdminEmailPage() {
  const supabase = await createServerClient();

  const { data: config } = await supabase
    .from('email_config')
    .select('*')
    .limit(1)
    .single();

  const { data: coalescingSetting } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'notification_coalescing_delay_minutes')
    .single();

  const coalescingDelay = coalescingSetting ? parseInt(coalescingSetting.value, 10) : 2;

  const [incoming, mailboxStatus, { data: templates }] = await Promise.all([
    getIncomingMailSettings(),
    getMailboxStatus(),
    supabase
      .from('notification_templates')
      .select('event_type, subject')
      .in('event_type', [
        'auto_reply_unknown_sender',
        'auto_reply_blocked_user',
        'auto_reply_duplicate_ticket',
        'auto_reply_rate_limit',
      ]),
  ]);

  const { imap } = incoming;
  const incomingData = {
    inbound_mode: incoming.mode,
    reply_to_address: incoming.replyToAddress,
    imap_host: imap.host,
    imap_port: imap.port,
    imap_tls: imap.tls,
    imap_username: imap.username,
    imap_password: '',
    imap_folder: imap.folder,
    imap_processed_folder: imap.processedFolder,
    imap_skipped_folder: imap.skippedFolder,
    imap_fetch_mode: imap.fetchMode,
    imap_poll_seconds: imap.pollSeconds,
    imap_authserv_id: imap.authservId,
    start_mode: 'now',
    start_since: '',
    // Hidden values for the start choice: it shows while the typed mailbox differs from the one
    // the helpdesk has a start point for (none yet, or a saved change whose start was not stored).
    stored_mailbox_started: mailboxStatus.storedFingerprint === mailboxFingerprint(imap),
    stored_imap_host: imap.host,
    stored_imap_port: imap.port,
    stored_imap_username: imap.username,
    stored_imap_folder: imap.folder,
    app_url: runtimeConfig().appUrl,
  };

  return (
    <div className="space-y-10">
      <h1 className="text-2xl font-semibold text-gray-900">Email</h1>

      <section aria-labelledby="outgoing-mail-heading" className="space-y-4">
        <h2 id="outgoing-mail-heading" className="text-xl font-semibold text-gray-900">Outgoing mail (SMTP)</h2>
        <EmailConfigForm
          config={config ? {
            smtp_host: config.smtp_host,
            smtp_port: config.smtp_port,
            smtp_username: config.smtp_username,
            sender_email: config.sender_email,
            sender_name: config.sender_name,
            is_verified: config.is_verified,
          } : null}
          coalescingDelay={coalescingDelay}
        />
      </section>

      <section aria-labelledby="incoming-mail-heading" className="space-y-4">
        <h2 id="incoming-mail-heading" className="text-xl font-semibold text-gray-900">Incoming mail</h2>
        <IncomingMailForm data={incomingData} status={mailboxStatus} autoReplyTemplates={templates ?? []} />
      </section>
    </div>
  );
}
