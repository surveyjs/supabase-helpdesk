'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Model } from 'survey-core';
import { saveIncomingMailSettings, testImapConnection, checkMailboxNow, type MailboxStatus } from '@/lib/actions/mailbox';
import { AdminSurveyForm, defaultToFormData } from '@/components/features/survey/AdminSurveyForm';
import incomingSchema from '@/components/features/survey/form-json/admin/email-incoming.json';
import { mailboxStatusLines, type StatusLine } from './mailbox-status';

type AutoReplyTemplate = { event_type: string; subject: string };

const TEMPLATE_LABELS: Record<string, string> = {
  auto_reply_unknown_sender: 'Unknown Sender',
  auto_reply_blocked_user: 'Blocked User',
  auto_reply_duplicate_ticket: 'Duplicate Ticket',
  auto_reply_rate_limit: 'Rate Limit',
};

const TONE_CLASS: Record<StatusLine['tone'], string> = {
  neutral: 'text-gray-500',
  ok: 'text-green-700',
  warning: 'text-amber-700',
  error: 'text-red-600',
};

type ActionResult = { message?: string; error?: string };

/** Values the page derives from the saved settings; the start choice compares the form with them. */
const HIDDEN_KEYS = [
  'stored_mailbox_started', 'stored_imap_host', 'stored_imap_port', 'stored_imap_username', 'stored_imap_folder', 'app_url',
];

export function IncomingMailForm({
  data,
  status,
  autoReplyTemplates,
}: {
  /** Saved settings as form values, plus the hidden stored_* values and app_url the schema reads. */
  data: Record<string, unknown>;
  status: MailboxStatus;
  autoReplyTemplates: AutoReplyTemplate[];
}) {
  const router = useRouter();
  const [current, setCurrent] = useState<Record<string, unknown>>(data);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pendingAction, setPendingAction] = useState<'test' | 'check' | null>(null);
  const [isPending, startTransition] = useTransition();
  const modelRef = useRef<Model | null>(null);

  // The form model is built once and keeps its values when the page refreshes after a save, so
  // the hidden values would go stale (a saved mailbox change would still look unsaved). Push the
  // fresh ones in; setValue also reports them to onDataChange, keeping `current` in step.
  useEffect(() => {
    const model = modelRef.current;
    if (!model) return;
    for (const key of HIDDEN_KEYS) {
      if (model.getValue(key) !== data[key]) model.setValue(key, data[key]);
    }
  }, [data]);

  // The stored password is never sent to the page; the placeholder says whether one is set.
  const schema = useMemo(() => {
    const s = JSON.parse(JSON.stringify(incomingSchema)) as {
      pages: { elements: { name: string; placeholder?: string }[] }[];
    };
    const password = s.pages[0].elements.find((e) => e.name === 'imap_password');
    if (password && status.hasPassword) password.placeholder = '•••• (unchanged)';
    return s as Record<string, unknown>;
  }, [status.hasPassword]);

  const run = (kind: 'test' | 'check', action: () => Promise<ActionResult>) => {
    setResult(null);
    setPendingAction(kind);
    startTransition(async () => {
      try {
        setResult(await action());
      } catch (e) {
        setResult({ error: e instanceof Error ? e.message : 'The request failed.' });
      } finally {
        setPendingAction(null);
        if (kind === 'check') router.refresh();
      }
    });
  };

  // Hints follow the saved settings (the status is about the saved mailbox, not the form as typed).
  const savedImap = data.inbound_mode === 'imap';
  const statusLines = mailboxStatusLines(status, (iso) => new Date(iso).toLocaleString(), {
    needsStart: savedImap && data.stored_mailbox_started !== true,
    trustsTopmost: savedImap && !String(data.imap_authserv_id ?? '').trim(),
  });
  const imapMode = current.inbound_mode === 'imap';

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-lg border border-gray-200 p-6 space-y-4" data-testid="incoming-mail-survey-form">
        <p className="text-sm text-gray-500">
          Read a support mailbox, or receive mail from your provider&apos;s webhook, to let users create
          tickets and reply to them by email.
        </p>

        <AdminSurveyForm
          schema={schema}
          data={data}
          mode="complete"
          keepOpen
          saveAction={saveIncomingMailSettings}
          successMessage="Incoming mail settings saved."
          clearOnSave={['imap_password']}
          onDataChange={setCurrent}
          modelRef={modelRef}
        />

        {imapMode && (
          <div className="border-t border-gray-100 pt-4 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => run('test', () => testImapConnection(defaultToFormData(modelRef.current?.data ?? current)))}
                disabled={isPending}
                className="px-4 py-2 text-sm bg-white border border-gray-300 text-gray-700 rounded hover:bg-gray-50 font-medium disabled:opacity-50"
              >
                {pendingAction === 'test' ? 'Testing...' : 'Test connection'}
              </button>
              <button
                type="button"
                onClick={() => run('check', checkMailboxNow)}
                disabled={isPending}
                className="px-4 py-2 text-sm bg-white border border-gray-300 text-gray-700 rounded hover:bg-gray-50 font-medium disabled:opacity-50"
              >
                {pendingAction === 'check' ? 'Checking...' : 'Check now'}
              </button>
              <p className="text-sm" data-testid="mailbox-status" suppressHydrationWarning>
                {statusLines.map((line, i) => (
                  <span key={i} className={`${TONE_CLASS[line.tone]} ${i > 0 ? 'block' : ''}`} suppressHydrationWarning>
                    {line.text}
                  </span>
                ))}
              </p>
            </div>
            {result && (
              <p
                className={`text-sm ${result.error ? 'text-red-600' : 'text-green-700'}`}
                role={result.error ? 'alert' : 'status'}
                data-testid="mailbox-action-result"
              >
                {result.error ?? result.message}
              </p>
            )}
            <p className="text-xs text-gray-500">
              Test connection checks the settings as typed, saved or not. Check now reads the saved mailbox once.
            </p>
          </div>
        )}
      </div>

      <div className="bg-white rounded-lg border border-gray-200 p-6" data-testid="auto-reply-templates">
        <h3 className="text-lg font-medium text-gray-900 mb-2">Auto-reply templates</h3>
        <p className="text-sm text-gray-500 mb-4">
          Auto-replies are sent when incoming mail cannot be turned into a ticket or a reply. Edit them in{' '}
          <Link href="/admin/templates" className="text-blue-600 hover:text-blue-800 underline">
            Templates
          </Link>
          .
        </p>
        <div className="divide-y divide-gray-100">
          {autoReplyTemplates.map((tpl) => (
            <div key={tpl.event_type} className="flex items-center justify-between py-2">
              <div>
                <span className="text-sm font-medium text-gray-700">{TEMPLATE_LABELS[tpl.event_type] ?? tpl.event_type}</span>
                <span className="ml-2 text-xs text-gray-500">{tpl.subject}</span>
              </div>
              <Link href="/admin/templates" className="text-xs text-blue-600 hover:text-blue-800">
                Edit
              </Link>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
