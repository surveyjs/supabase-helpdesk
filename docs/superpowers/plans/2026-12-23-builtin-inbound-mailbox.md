# Built-in Inbound Mailbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- The helpdesk reads its support mailbox over IMAP itself, either polling every N seconds or by instant IDLE push, and all helpdesk email settings live on Admin › Email.
- Replies to old AnswerDesk emails join their imported tickets.

**Architecture:**
- **The app does the work.** An app endpoint (`POST /api/cron/inbound-email`) does all mailbox work through a testable core (`runMailboxCheck`) that hands each message to the existing `processInboundEmail`.
- **The scheduler only triggers it.** The scheduler container calls that endpoint every 10 s tick, and the app decides whether a check is due. In instant mode, a small IDLE watcher in the scheduler process pokes the endpoint on new mail.
- **State lives in Postgres.** The read position, the lease and retry counts are in Postgres tables; passwords are in Vault.

**Tech Stack:** Next.js 16 (App Router, read `node_modules/next/dist/docs/` before writing route handlers or server actions), Supabase (Postgres, RLS, Vault), `imapflow`, `mailparser`, `nodemailer`, vitest, Playwright, SurveyJS admin forms (`AdminSurveyForm`).

**Spec:** `docs/superpowers/specs/2026-12-23-builtin-inbound-mailbox-design.md`

## Global Constraints

- **Migration:** next free number is **020** (`supabase/migrations/020_inbound_mailbox.sql`). It must be re-runnable.
- **Production must not change behaviour on deploy:** `inbound_email_mode` = `webhook` where `inbound_email_enabled = 'true'`, else `off`. No migration turns anything on.
- **`inbound_email_mode`** (`off` | `imap` | `webhook`) is the **only** on/off switch. The `inbound_email_enabled` row is deleted by 020, and every reader moves to the mode.
- **Secrets:** Vault secrets `imap_password` and `smtp_password` are read and written via the existing RPCs `store_oauth_secret(secret_name, secret_value, secret_description)` and `get_oauth_secret(secret_name)` (service role only). Passwords are never sent to the browser. A blank password field on save keeps the stored one.
- **Values from the spec:**
  - poll interval 30–3600 s, default 60;
  - instant-mode safety poll 300 s;
  - lease 120 s;
  - at most 50 messages per run;
  - a run stops taking new messages after 40 s (the scheduler aborts requests at 55 s);
  - 3 failed attempts → Skipped;
  - IDLE debounce 2 s;
  - watcher config refresh 60 s;
  - reconnect backoff 5 s doubling to 300 s.
- **Defaults:** port 993, TLS on, folder `INBOX`, Processed `HelpDesk/Processed`, Skipped `HelpDesk/Skipped`, fetch mode `poll`.
- **Our ticket Message-ID format:** `<ticket-{id}.{random}@{sender-domain}>`, where `random` is 16 hex chars.
- **Fallback Message-ID** when a message has none: `<imap-{uidvalidity}-{uid}@helpdesk.local>`.
- **Message-ID normalization** for lookups: trim, strip one pair of `<>`, lowercase.
- **Unit tests** run on Windows from an uppercase cwd: `powershell -NoProfile -Command "Set-Location C:\Work\supabase-helpdesk; npx vitest run --config vitest.config.ts <files>"`.
- **DB tests** need the local Supabase (54321) with 020 applied. Apply it with `(echo BEGIN; cat supabase/migrations/020_inbound_mailbox.sql; echo "INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('020','inbound_mailbox') ON CONFLICT DO NOTHING;"; echo COMMIT) | docker exec -i supabase_db_helpdesk psql -U postgres -v ON_ERROR_STOP=1`.
- **The AnswerDesk package holds real customer data.** Scripts may read it, but tests use synthetic fixtures only and scripts print counts only.
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push without asking.

## Review Focus

1. **Mailbox unreachable or the password wrong mid-run** (login fails, socket timeout, connection drops between messages).
   - Expected: the lease is released, `last_error` is set, `last_success_at` is untouched, and no message is moved or counted as failed.
   - Test in Task 7: `connection error releases the lease and records the error without failing any message`.
2. **A message with no usable From address, or a huge or undecodable body** (attachments over the upload limit, unknown charset).
   - Expected: no From → skipped (`no_sender`); oversize attachments are dropped and the message is still processed. One bad message never aborts the run.
   - Tests in Tasks 4 and 5: `skips mail without a From address`, and `drops attachments over the size limit and keeps the message`.
3. **Admin edits the mailbox (host, user or folder) while a run or the watcher is active.**
   - Expected: the run that holds the lease stops before filing when the fingerprint changed; the watcher reconnects to the new mailbox within 60 s.
   - Tests in Tasks 7 and 9: `stops without filing when settings change after the lease`, and `reconnects when the fingerprint changes`.
4. **The Processed or Skipped folder already exists, or the server uses `.` as its hierarchy delimiter.**
   - Expected: no error. `HelpDesk/Processed` becomes `HelpDesk.Processed`.
   - Test in Task 6: `maps folder paths to the server delimiter and tolerates existing folders`.
5. **Saving the settings form with the password field blank, or switching to Webhook and back to the same mailbox.**
   - Expected: the stored password is kept; the read position is kept (no new start choice) because the fingerprint is unchanged.
   - Test in Task 10: `blank password keeps the stored one`, and `same mailbox keeps the read position`.

---

## Part 1 — Mailbox and Admin › Email

### Task 1: Migration 020

**Files:**
- Create: `supabase/migrations/020_inbound_mailbox.sql`
- Create: `tests/db/041-inbound-mailbox.test.ts`
- Modify: `tests/db/017-inbound-email.test.ts` (the `inbound_email_enabled` tests move to `inbound_email_mode`)
- Modify: `supabase/upgrade-expectations.json`

**Interfaces:**
- Produces (SQL):
  - **`app_settings` keys**, inserted `ON CONFLICT (key) DO NOTHING`. `inbound_email_mode` is backfilled from `inbound_email_enabled` before that row is deleted. Keys: `inbound_email_mode`, `imap_host` (''), `imap_port` ('993'), `imap_tls` ('true'), `imap_username` (''), `imap_folder` ('INBOX'), `imap_processed_folder` ('HelpDesk/Processed'), `imap_skipped_folder` ('HelpDesk/Skipped'), `imap_fetch_mode` ('poll'), `imap_poll_seconds` ('60').
  - **Vault `smtp_password`:** the non-empty `email_config.smtp_password` is copied into Vault `smtp_password`, then the column is set to `''`.
  - **`inbound_mailbox_state`:**
    ```
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1)
    config_fingerprint TEXT
    uidvalidity BIGINT
    next_uid BIGINT
    start_mode TEXT NOT NULL DEFAULT 'now' CHECK (start_mode IN ('now','since'))
    start_since DATE
    last_check_at TIMESTAMPTZ
    last_success_at TIMESTAMPTZ
    last_error TEXT
    last_new_count INT
    lease_owner TEXT
    lease_until TIMESTAMPTZ
    ```
    The single row is inserted.
  - **`inbound_mailbox_failures`:** `(uidvalidity BIGINT, uid BIGINT, attempts INT NOT NULL DEFAULT 0, last_error TEXT, updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (uidvalidity, uid))`.
  - **`ticket_email_references`:** `(message_id TEXT PRIMARY KEY, ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, source TEXT NOT NULL DEFAULT 'answerdesk')`.
  - **`inbound_mailbox_try_lease(p_owner TEXT, p_seconds INT) RETURNS BOOLEAN`:** a single `UPDATE … SET lease_owner=p_owner, lease_until=now()+make_interval(secs=>p_seconds) WHERE id=1 AND (lease_until IS NULL OR lease_until < now() OR lease_owner = p_owner) RETURNING true`. Returns `false` when no row is updated.
  - **`inbound_mailbox_release_lease(p_owner TEXT) RETURNS void`:** clears the lease only if `lease_owner = p_owner`.
  - **Access:** both functions `SECURITY DEFINER SET search_path = public`, `REVOKE … FROM PUBLIC`, `GRANT EXECUTE … TO service_role`. All three tables have RLS enabled and no policies.

- [ ] **Step 1: Write the failing DB test** `tests/db/041-inbound-mailbox.test.ts`. Use a unique user id `00000000-0000-0000-0000-00000000e141`, and an admin and a regular user created the way `040-email-pipeline.test.ts` does. Assertions:
  - `inbound_email_mode exists and is off, imap or webhook`;
  - `inbound_email_enabled row is gone`;
  - `imap defaults are seeded` (port '993', folder 'INBOX', processed 'HelpDesk/Processed', skipped 'HelpDesk/Skipped', fetch 'poll', poll '60');
  - `email_config.smtp_password column is empty`;
  - `lease is exclusive`:
    - `Promise.all` of `rpc('inbound_mailbox_try_lease',{p_owner:'a',p_seconds:120})` and the same with owner 'b' gives exactly one `true`;
    - after `inbound_mailbox_release_lease` by the holder, the other owner gets `true`;
    - clean up by releasing.
  - `regular users and anon cannot read the mailbox tables`: select on `inbound_mailbox_state`, `inbound_mailbox_failures`, `ticket_email_references` returns zero rows or an error, and `rpc('inbound_mailbox_try_lease')` fails for the user client.
  - `ticket_email_references rows cascade with their ticket`: insert a ticket as service role, insert a reference, delete the ticket, and the reference is gone.

- [ ] **Step 2: Run it to verify it fails**

  Run: `powershell -NoProfile -Command "Set-Location C:\Work\supabase-helpdesk; npx vitest run --config vitest.config.ts tests/db/041-inbound-mailbox.test.ts"`
  Expected: FAIL (`inbound_email_mode` missing, relation does not exist).

- [ ] **Step 3: Write `020_inbound_mailbox.sql`** as in Interfaces.
  - **Order:**
    1. Insert the mode, computed from `inbound_email_enabled`.
    2. Insert the other keys.
    3. Delete the `inbound_email_enabled` row.
    4. Move the SMTP password into Vault.
    5. Create the tables, functions and grants.
    6. Insert the state row with `ON CONFLICT DO NOTHING`.
  - **Vault move:** `PERFORM store_oauth_secret('smtp_password', smtp_password, 'App SMTP password')` for the `email_config` row with a non-empty password, then `UPDATE email_config SET smtp_password=''`. Wrap it in `DO $$ … $$`.
  - **Re-runnable:** a second run finds an empty column and does nothing.

- [ ] **Step 4: Update `tests/db/017-inbound-email.test.ts`.** The "inbound_email_enabled exists" and "admin can update inbound email settings" tests use `inbound_email_mode` (update to `'webhook'` and restore the original value).

- [ ] **Step 5: Apply 020 to the dev DB** (command in Global Constraints) **twice**. Expected: both runs exit 0, and the second changes nothing (`SELECT count(*) FROM vault.secrets WHERE name='smtp_password'` is the same after both).

- [ ] **Step 6: Run the DB tests**

  Run: `… npx vitest run --config vitest.config.ts tests/db/041-inbound-mailbox.test.ts tests/db/017-inbound-email.test.ts tests/db/040-email-pipeline.test.ts`
  Expected: PASS.

- [ ] **Step 7: Declare the data changes in `supabase/upgrade-expectations.json`:**
  ```json
  "020_inbound_mailbox.sql": {
    "app_settings": {"changed": true, "reason": "replaces inbound_email_enabled with inbound_email_mode and adds IMAP settings"},
    "email_config": {"changed": true, "reason": "moves the SMTP password into Vault"}
  }
  ```
  Also run `npx vitest run --config vitest.config.ts tests/unit/migrations.test.ts`. Expected: PASS.

- [ ] **Step 8: Commit** `feat(db): inbound mailbox state, IMAP settings, SMTP password in Vault (020)`

---

### Task 2: Mail settings module and the mode switch

**Files:**
- Create: `src/lib/email/settings.ts`
- Modify: `src/lib/actions/inbound-email.ts` (the enabled check)
- Modify: `src/app/api/inbound-email/route.ts` (accept only in `webhook` mode)
- Test: `tests/unit/mail-settings.test.ts`, `tests/unit/inbound-email-route.test.ts`, `tests/unit/inbound-email-retry.test.ts`

**Interfaces:**
- Produces (`src/lib/email/settings.ts`, server-only, uses `createServiceRoleClient`):
  ```ts
  export type InboundMode = 'off' | 'imap' | 'webhook';
  export type FetchMode = 'poll' | 'idle';
  export type ImapSettings = {
    host: string; port: number; tls: boolean; username: string;
    folder: string; processedFolder: string; skippedFolder: string;
    fetchMode: FetchMode; pollSeconds: number;
  };
  export type IncomingMailSettings = { mode: InboundMode; replyToAddress: string; imap: ImapSettings };
  export const POLL_SECONDS = { min: 30, max: 3600, default: 60 } as const;
  export const IDLE_SAFETY_POLL_SECONDS = 300;
  export function clampPollSeconds(n: number): number;            // NaN → default
  export function parseIncomingMailSettings(rows: { key: string; value: string }[]): IncomingMailSettings;
  export async function getIncomingMailSettings(): Promise<IncomingMailSettings>;
  export async function getInboundMode(): Promise<InboundMode>;   // unknown value → 'off'
  export function mailboxFingerprint(imap: Pick<ImapSettings, 'host' | 'port' | 'username' | 'folder'>): string;
  export function supportAddress(s: IncomingMailSettings, senderEmail: string): string;
  export async function getSecret(name: 'imap_password' | 'smtp_password'): Promise<string | null>;
  export async function setSecret(name: 'imap_password' | 'smtp_password', value: string): Promise<void>;
  ```
- `mailboxFingerprint` is sha256 hex (`node:crypto`) of `host|port|username|folder`, with host and username lowercased and trimmed.
- `supportAddress`:
  - `replyToAddress` if non-empty;
  - else, in `imap` mode, `imap.username` when it matches `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`;
  - else `senderEmail`.

- [ ] **Step 1: Write failing tests** in `tests/unit/mail-settings.test.ts`:
  - `clampPollSeconds clamps to 30..3600 and defaults NaN to 60`: `clampPollSeconds(5)` is 30, `(99999)` is 3600, `(NaN)` is 60, `(120)` is 120.
  - `parseIncomingMailSettings applies defaults for missing keys`: `[]` gives mode 'off', port 993, tls true, folder 'INBOX', processed 'HelpDesk/Processed', skipped 'HelpDesk/Skipped', fetchMode 'poll', pollSeconds 60.
  - `parseIncomingMailSettings treats an unknown mode as off`.
  - `mailboxFingerprint ignores case of host and user but not folder`: equal for `IMAP.X.com`/`imap.x.com`, different for `INBOX`/`Support`.
  - `supportAddress prefers the explicit address, then an email-like IMAP user, then the sender`.

- [ ] **Step 2: Update the route and retry tests, which will fail.**
  - In `tests/unit/inbound-email-route.test.ts`, add `answers 503 in imap mode without processing`. Mock `getInboundMode` to return `'imap'`, then expect status 503 and `processInboundEmail` not called.
  - In `tests/unit/inbound-email-retry.test.ts`, change `useDb` to answer `app_settings` `inbound_email_mode` with `{ value: 'webhook' }`. Add `discards silently when the mode is off`: expect `{success:true}` and no `inbound_email_messages` insert.

- [ ] **Step 3: Run them to verify they fail**

  Run: `… npx vitest run --config vitest.config.ts tests/unit/mail-settings.test.ts tests/unit/inbound-email-route.test.ts tests/unit/inbound-email-retry.test.ts`
  Expected: FAIL (module not found, and route 200 instead of 503).

- [ ] **Step 4: Implement `settings.ts`.** Then:
  - `processInboundEmail` reads `inbound_email_mode` and discards when it is `'off'`.
  - The webhook route returns 503 `{ error: 'Inbound mail is read from the mailbox' }` when `getInboundMode()` is `'imap'`. This check comes after the auth check.

- [ ] **Step 5: Run the tests.** Expected: PASS.

- [ ] **Step 6: Commit** `feat(email): incoming mail settings module; inbound_email_mode replaces inbound_email_enabled`

---

### Task 3: Outgoing mail: Vault password, Reply-To, ticket Message-ID

**Files:**
- Modify: `src/lib/email/send.ts`
- Modify: `src/lib/actions/admin.ts` (`updateEmailConfig`, `sendTestEmail`)
- Modify: `src/app/(main)/admin/email/page.tsx` (stop passing `smtp_password` to the client)
- Test: `tests/unit/send-email.test.ts`

**Interfaces:**
- Consumes: `getIncomingMailSettings`, `supportAddress`, `getSecret`, `setSecret` (Task 2).
- Produces:
  - `export function ticketMessageId(ticketId: number, senderEmail: string): string` in `src/lib/email/send.ts`. The domain is the part after `@` of `senderEmail`. The random part is `crypto.randomBytes(8).toString('hex')`.
  - `export const TICKET_MESSAGE_ID_RE = /^<?ticket-(\d+)\.[0-9a-f]{16}@([^>\s]+)>?$/i;`
  - `sendEmail`'s signature is unchanged.

- [ ] **Step 1: Write failing tests** in `tests/unit/send-email.test.ts`. Mock `nodemailer.createTransport` to capture `sendMail` options, mock `@/lib/supabase/server` with `fakeSupabase`, and mock `@/lib/email/settings`.
  - `uses the Vault SMTP password`: `getSecret('smtp_password')` returns 'v-pass', and the email_config row has `smtp_password: ''`. Expect `createTransport` called with `auth.pass === 'v-pass'`.
  - `falls back to the column while Vault is empty`: getSecret returns null and the column is 'old'. Expect pass 'old'.
  - `sets Reply-To and the ticket prefix whenever inbound mode is not off`: mode 'imap', `imap.username` 'help@x.test', replyToAddress ''. Expect `replyTo === 'help@x.test'` and the subject starting `[Ticket #7] `.
  - `no Reply-To, prefix or Message-ID when mode is off`.
  - `ticket mail carries our Message-ID`: `messageId` matches `TICKET_MESSAGE_ID_RE`, capture 1 is `'7'` and capture 2 is the sender domain.
  - `mail without a ticketId keeps the default Message-ID`: `messageId` undefined.

- [ ] **Step 2: Run them to verify they fail.** Expected: FAIL.

- [ ] **Step 3: Implement.**
  - **`sendEmail`:**
    - password = `(await getSecret('smtp_password')) || config.smtp_password`;
    - drop the local inbound cache in favour of a 60 s cache around `getIncomingMailSettings()`;
    - when mode ≠ 'off', set `replyTo = supportAddress(settings, config.sender_email)` and the prefix;
    - when there is a `ticketId`, set `messageId = ticketMessageId(ticketId, config.sender_email)`, whatever the mode.
  - **`updateEmailConfig`:** a non-blank password goes to `setSecret('smtp_password', pw)`, and the column is always written `''`.
  - **`sendTestEmail`:** passes the Vault password, falling back to the column.
  - **`page.tsx`:** stops selecting and passing `smtp_password`; remove it from the `EmailConfig` type in `EmailConfigForm.tsx`.

- [ ] **Step 4: Run** `tests/unit/send-email.test.ts tests/unit/email-notifications.test.ts`. Expected: PASS. Also run `npx tsc --noEmit`; expected exit 0.

- [ ] **Step 5: Commit** `feat(email): SMTP password in Vault; Reply-To from the support address; ticket Message-IDs`

---

### Task 4: Classifying inbound mail and the sender check (pure)

**Files:**
- Create: `src/lib/email/inbound/classify.ts`
- Create: `src/lib/email/inbound/sender-auth.ts`
- Test: `tests/unit/inbound-classify.test.ts`

**Interfaces:**
- Consumes: nothing app-specific. The input is a header view so that tests don't need mailparser:
  ```ts
  export type MailHeaders = { get(name: string): string | string[] | undefined }; // lower-case names
  export type ClassifyInput = { headers: MailHeaders; from: string | null; contentType: string | null };
  export type ClassifyContext = { ownAddresses: string[] };  // lower-cased
  export type Classification = { action: 'process' } | { action: 'skip'; reason: SkipReason };
  export type SkipReason = 'no_sender' | 'auto_submitted' | 'bulk' | 'list' | 'autoreply' | 'bounce' | 'report' | 'own_address' | 'dmarc_fail';
  export function classifyInbound(input: ClassifyInput, ctx: ClassifyContext): Classification;
  // sender-auth.ts
  export type SenderAuth = { verified: boolean; dmarcFail: boolean };
  export function senderAuth(headers: MailHeaders, fromAddress: string): SenderAuth;
  ```
- **The rules, in this order:**
  1. `no_sender`: `from` is null or empty.
  2. `own_address`: the From address is in `ownAddresses`.
  3. `auto_submitted`: an `auto-submitted` header that is present and not `no`.
  4. `bulk`: `precedence` is `bulk`, `junk` or `auto_reply`.
  5. `list`: `precedence: list`, or a `list-id` or `list-unsubscribe` header.
  6. `autoreply`: an `x-autoreply` or `x-autorespond` header is present, or `x-auto-response-suppress` contains `OOF` or `All`.
  7. `bounce`: the local part is `mailer-daemon` or `postmaster`, or `return-path` is `<>`.
  8. `report`: the content type starts with `multipart/report`.
  9. `dmarc_fail`: `senderAuth(...).dmarcFail`.
- **`senderAuth` reads only the first (topmost) `authentication-results` value.**
  - `verified` when it contains `dmarc=pass`, or contains `dkim=pass` with `header.d=` / `header.i=` ending in the From domain, or contains `spf=pass` with `smtp.mailfrom=` ending in the From domain.
  - `dmarcFail` when it contains `dmarc=fail`.
  - A missing header means `{verified:false, dmarcFail:false}`.

- [ ] **Step 1: Write failing tests.** Build headers with a `Map`-backed helper `h({...})`. Each `it` name below asserts the stated result.
  - `processes ordinary mail`
  - `skips mail without a From address` (`no_sender`)
  - `skips our own address case-insensitively`
  - `skips Auto-Submitted: auto-replied but not Auto-Submitted: no`
  - `skips Precedence bulk/junk/auto_reply`
  - `skips list mail by Precedence list, List-Id or List-Unsubscribe`
  - `skips X-Autoreply and X-Auto-Response-Suppress: OOF`
  - `skips mailer-daemon, postmaster and empty Return-Path`
  - `skips multipart/report`
  - `skips dmarc=fail`
  - `senderAuth: dmarc=pass verifies`
  - `senderAuth: dkim=pass for the From domain verifies, for another domain does not`
  - `senderAuth: spf=pass for the From domain verifies`
  - `senderAuth: only the topmost header counts`: headers `['mx.host; dmarc=fail', 'forged; dmarc=pass']` give verified false and dmarcFail true.
  - `senderAuth: missing header is unverified`

- [ ] **Step 2: Run it to verify it fails.** `… tests/unit/inbound-classify.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement both modules.**

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(inbound): classify automated mail and verify staff senders`

---

### Task 5: Parsed mail → payload

**Files:**
- Modify: `package.json`: add the dependencies `imapflow`, `mailparser` and the dev dependency `@types/mailparser`, with `npm install imapflow mailparser && npm install -D @types/mailparser`.
- Create: `src/lib/email/inbound/to-payload.ts`
- Modify: `src/lib/actions/inbound-email.ts`: extend `InboundEmailPayload` with three optional fields:
  ```ts
  inReplyTo?: string;
  references?: string[];
  senderVerified?: boolean;
  ```
- Test: `tests/unit/inbound-to-payload.test.ts`

**Interfaces:**
- Consumes: `InboundEmailPayload` and `InboundAttachment` (existing), `senderAuth` (Task 4).
- Produces:
  ```ts
  export const MAX_INBOUND_ATTACHMENT_BYTES = 10 * 1024 * 1024; // see step 3
  export function headerView(parsed: ParsedMail): MailHeaders;
  export function toPayload(parsed: ParsedMail, opts: { fallbackMessageId: string }): InboundEmailPayload | null; // null = no From
  export function fallbackMessageId(uidValidity: number, uid: number): string; // '<imap-{v}-{u}@helpdesk.local>'
  ```
- **Mapping:**
  - `from` is the first address of `parsed.from`.
  - `subject` falls back to `''`.
  - `text`, and `html` when it is a string.
  - `messageId` is `parsed.messageId`, or the fallback.
  - `inReplyTo`.
  - `references`, which is always an array.
  - `senderVerified` from `senderAuth(headerView(parsed), from).verified`.
  - `attachments` are base64-encoded, and those larger than the limit are dropped.

- [ ] **Step 1: Write failing tests.** They parse real RFC 822 strings with `simpleParser` from `mailparser`, written inline in the test.
  - `maps a plain text message`: from, subject, text, `messageId` `'<a@b>'`.
  - `maps HTML-only mail` (`text` may be empty, `html` set).
  - `uses the fallback Message-ID when the header is missing`: `fallbackMessageId(5, 42)` is `'<imap-5-42@helpdesk.local>'`.
  - `decodes encoded subjects`: `=?UTF-8?B?…?=` gives the Unicode string.
  - `carries In-Reply-To and References as an array` (a single reference becomes `[x]`).
  - `drops attachments over the size limit and keeps the message`.
  - `sets senderVerified from Authentication-Results`.
  - `returns null without a From address`.

- [ ] **Step 2: Run it to verify it fails.** Expected: FAIL.

- [ ] **Step 3: Implement.**
  - Check whether an attachment size limit is already configured: `grep -rn "max_file_size\|maxFileSize" src/lib`. If there is a file-size setting, use the same limit (passing it in through `opts` is fine) and remove the constant default.

- [ ] **Step 4: Run** the test, plus `npx tsc --noEmit`. Expected: PASS and exit 0.

- [ ] **Step 5: Commit** `feat(inbound): map parsed mail to the inbound payload`

---

### Task 6: IMAP client adapter

**Files:**
- Create: `src/lib/email/inbound/imap-client.ts`
- Test: `tests/unit/imap-client.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface MailboxClient {
    open(folder: string): Promise<{ uidValidity: number; uidNext: number }>;
    searchUids(q: { fromUid: number } | { since: Date }): Promise<number[]>;   // ascending
    existingUids(uids: number[]): Promise<number[]>;
    fetchSource(uid: number): Promise<Buffer>;
    moveTo(uid: number, folderPath: string): Promise<void>; // '/'-separated path; creates missing folders
    close(): Promise<void>;
  }
  export type ImapLogin = { host: string; port: number; tls: boolean; username: string; password: string };
  export function toServerPath(path: string, delimiter: string): string;
  export async function connectImap(login: ImapLogin): Promise<MailboxClient>;
  export async function testImap(login: ImapLogin, folders: { folder: string; processed: string; skipped: string }):
    Promise<{ ok: true; messages: number; missingFolders: string[] } | { ok: false; error: string }>;
  ```
- **Connection behaviour:**
  - `connectImap` uses `new ImapFlow({ host, port, secure: tls && port === 993, auth, logger: false, socketTimeout: 30_000 })`. With `tls` on but a port other than 993 it upgrades with STARTTLS (imapflow's default behaviour when `secure` is false; don't set `doSTARTTLS: false`).
  - The delimiter is read once from `client.list()`.
- **`moveTo`** calls `mailboxCreate` and ignores an "already exists" error (`ALREADYEXISTS`, or a `serverResponseCode` of that name), then `messageMove(uid, path, { uid: true })`.

- [ ] **Step 1: Write a failing test** `maps folder paths to the server delimiter and tolerates existing folders`:
  - `toServerPath('HelpDesk/Processed', '.')` is `'HelpDesk.Processed'`, and with `'/'` it is unchanged.
  - With a fake `ImapFlow` injected through `vi.mock('imapflow')`, `moveTo` succeeds when `mailboxCreate` rejects with `{ serverResponseCode: 'ALREADYEXISTS' }`, and then calls `messageMove`.

- [ ] **Step 2: Run it to verify it fails.** Expected: FAIL.

- [ ] **Step 3: Implement.** Keep the adapter thin. All logic beyond imapflow calls belongs in Task 7.

- [ ] **Step 4: Run the test.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(inbound): imapflow adapter`

---

### Task 7: Mailbox state store and the check run

**Files:**
- Create: `src/lib/email/inbound/mailbox-state.ts`
- Create: `src/lib/email/inbound/imap-fetch.ts`
- Create: `tests/helpers/memory-mailbox-store.ts` (`export function memoryMailboxStore(init?: Partial<MailboxState>): MailboxStateStore & { state: MailboxState; failureRows: Map<string, number>; leaseOwner: string | null }`, also used by Task 12)
- Test: `tests/unit/mailbox-check.test.ts`

**Interfaces:**
- Consumes:
  - from Task 2: `getIncomingMailSettings`, `getSecret`, `mailboxFingerprint`, `clampPollSeconds`, `IDLE_SAFETY_POLL_SECONDS`, `supportAddress`;
  - from Task 4: `classifyInbound`;
  - from Task 5: `toPayload`, `fallbackMessageId`, `headerView`;
  - from Task 6: `connectImap`, `MailboxClient`;
  - `processInboundEmail`.
- Produces (`mailbox-state.ts`):
  ```ts
  export type MailboxState = {
    fingerprint: string | null; uidValidity: number | null; nextUid: number | null;
    startMode: 'now' | 'since'; startSince: string | null;           // 'YYYY-MM-DD'
    lastCheckAt: Date | null; lastSuccessAt: Date | null; lastError: string | null; lastNewCount: number | null;
  };
  export interface MailboxStateStore {
    read(): Promise<MailboxState>;
    tryLease(owner: string, seconds: number): Promise<boolean>;
    releaseLease(owner: string): Promise<void>;
    setStart(fingerprint: string, startMode: 'now' | 'since', startSince: string | null): Promise<void>; // clears uidValidity/nextUid
    setPosition(uidValidity: number, nextUid: number): Promise<void>;
    recordCheck(r: { at: Date; ok: boolean; error: string | null; newCount: number }): Promise<void>; // ok → also lastSuccessAt
    failures(uidValidity: number): Promise<Map<number, number>>;   // uid → attempts
    recordFailure(uidValidity: number, uid: number, error: string): Promise<number>; // returns new attempts
    clearFailure(uidValidity: number, uid: number): Promise<void>;
  }
  export function supabaseMailboxStore(): MailboxStateStore;   // service role; lease via the 020 RPCs
  ```
- Produces (`imap-fetch.ts`):
  ```ts
  export type CheckTrigger = 'schedule' | 'push' | 'manual';
  export type CheckResult =
    | { status: 'skipped'; reason: 'off' | 'not_due' | 'busy' | 'changed' }
    | { status: 'ok'; baselined: boolean; processed: number; skipped: number; failed: number }
    | { status: 'error'; error: string };
  export const MAX_PER_RUN = 50, LEASE_SECONDS = 120, RUN_BUDGET_MS = 40_000, MAX_ATTEMPTS = 3;
  export type MailboxDeps = {
    settings(): Promise<IncomingMailSettings>; password(): Promise<string | null>;
    store: MailboxStateStore; connect(login: ImapLogin): Promise<MailboxClient>;
    parse(src: Buffer): Promise<ParsedMail>; process(p: InboundEmailPayload): Promise<{ success: boolean; error?: string }>;
    ownAddresses(): Promise<string[]>; now(): Date; leaseOwner: string;
  };
  export async function runMailboxCheck(trigger: CheckTrigger, deps?: Partial<MailboxDeps>): Promise<CheckResult>;
  ```
- **Algorithm.** The spec, *The fetch run* and *Start point*, is authoritative; this is the order:
  1. If the mode is not `imap` → `skipped:off`.
  2. If the trigger is `schedule` and `now - lastCheckAt` is less than the interval → `not_due`. The interval is `IDLE_SAFETY_POLL_SECONDS` in idle mode, else `clampPollSeconds`.
  3. If `!tryLease` → `busy`.
  4. In a `try/finally` that always calls `releaseLease`:
     1. Re-read the settings. If the mode is not `imap` → `changed`.
     2. If `state.fingerprint !== fp` → `setStart(fp, 'now', null)` and re-read the state.
     3. Connect and open the folder.
  5. **Set the read position:**
     - **No position:** with start `now`, `setPosition(uidValidity, uidNext)`, record the check, and return `baselined:true`. With start `since`, `searchUids({since})`; `next` = the minimum result, or `uidNext` if nothing matched; `setPosition` and continue.
     - **UIDVALIDITY changed:** `since` = `lastSuccessAt` minus one day (or now minus one day), as above.
  6. **Candidates:** `searchUids({fromUid: nextUid})` ∪ `existingUids(failing uids)`, sorted and capped at 50. Clear failure rows for failing uids that no longer exist.
  7. **For each candidate,** until the budget is spent:
     1. Fetch the source, parse it, and run `toPayload`; null is treated as a skip with `no_sender`.
     2. Run `classifyInbound`. A skip → move to Skipped, then `clearFailure`.
     3. Otherwise `process`. Success → move to Processed, then `clearFailure`. Failure or exception → `recordFailure`; when attempts ≥ 3, move to Skipped.
     4. `setPosition(uidValidity, max(nextUid, uid + 1))`.
  8. **Before each `process`,** re-read the settings; if the mode or fingerprint changed → stop with `changed` (nothing further is filed).
  9. `recordCheck({ok:true, newCount: processed})`.
  10. **A connection or IMAP error** anywhere → `recordCheck({ok:false, error: message})` → `{status:'error'}`. No failure rows are written for messages that were never handed to `process`.

- [ ] **Step 1: Write failing tests.**
  - **Fakes:** an in-memory `MailboxStateStore`, and a fake `MailboxClient` backed by `{ uidValidity, uidNext, messages: Map<uid, {raw: string, date: Date}>, folders: Record<string, number[]> }`.
  - **`process` mock:** records payloads and returns `{success:true}` by default.
  - **Each test** calls `runMailboxCheck(trigger, deps)`:
  - `returns off when the mode is not imap`
  - `returns not_due inside the poll interval, runs on push and manual`
  - `uses the 300 s safety interval in idle mode`
  - `returns busy when the lease is held`
  - `start now: first run records UIDNEXT and processes nothing` (`baselined:true`; existing messages stay in INBOX)
  - `start since: processes only mail from that date on`
  - `processes new mail and moves it to Processed`
  - `skips automated mail to Skipped without calling process`
  - `failed message stays in INBOX, is retried, and goes to Skipped after 3 attempts`
  - `a retrying message does not block later ones` (uid 10 fails, and uid 11 is processed in the same run)
  - `switching off and on keeps the position and reads the gap` (same fingerprint: messages that arrived while off are processed)
  - `a new mailbox fingerprint asks for a fresh start` (`setStart` called with `'now'`)
  - `UIDVALIDITY change re-reads mail since the last success minus one day`
  - `crash between process and move does not double-process`: the first run's `moveTo` throws after `process`; the second run calls `process` again, and the real `processInboundEmail` dedupe is simulated by the `process` mock returning success; the message ends in Processed. Assert that `process` was called twice with the same `messageId`.
  - `stops after 50 messages`
  - `stops without filing when settings change after the lease`
  - `connection error releases the lease and records the error without failing any message`
  - `uses the fallback Message-ID for mail without one`
  - `always releases the lease` (also when `process` throws)

- [ ] **Step 2: Run it to verify it fails.** `… tests/unit/mailbox-check.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `mailbox-state.ts`** (thin service-role queries) **and `imap-fetch.ts`.**
  - **Default deps:** `getIncomingMailSettings`, `getSecret('imap_password')`, `supabaseMailboxStore()`, `connectImap`, `simpleParser`, `processInboundEmail`, own addresses = `[email_config.sender_email, supportAddress(...)]` lower-cased, `() => new Date()`, `randomUUID()`.
  - **Messages are handled in UID order.**

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(inbound): mailbox check run with lease, start point, retries`

---

### Task 8: Staff rights and threading in `processInboundEmail`

**Files:**
- Modify: `src/lib/actions/inbound-email.ts`
- Test: `tests/unit/inbound-threading.test.ts`

**Interfaces:**
- Consumes: `TICKET_MESSAGE_ID_RE` (Task 3), `InboundEmailPayload.inReplyTo/references/senderVerified` (Task 5), and the `ticket_email_references` table (Task 1).
- Produces: `export function normalizeMessageId(id: string): string` in `src/lib/utils/email-parser.ts`. It trims, strips one pair of `<>`, and lower-cases.
- **Matching order:**
  1. The subject `[Ticket #N]`.
  2. Our Message-ID pattern in `inReplyTo`, then in `references` (last to first), with the domain equal to the `email_config.sender_email` domain.
  3. A lookup of all normalized `inReplyTo` and `references` ids in `ticket_email_references` (`.in('message_id', ids)`); the first hit in the same order wins.
- A ticket id from step 2 or 3 that doesn't exist is ignored, and the mail becomes a new ticket.
- **Staff rights:** `isAgent` is `role ∈ {agent, admin} && payload.senderVerified !== false`. `undefined` (the webhook) keeps staff rights, as today.

- [ ] **Step 1: Write failing tests,** using `fakeSupabase` like `inbound-email-retry.test.ts`:
  - `unverified agent mail cannot reply to someone else's private ticket`: `processAsReply` path, the ticket's `creator_id` is another user and `is_private` is true. Expect no `posts` insert and `{success:true}`.
  - `verified agent mail replies as an agent`
  - `webhook mail (senderVerified undefined) keeps agent rights`
  - `matches a reply by our Message-ID in In-Reply-To when the subject has no prefix`
  - `ignores our Message-ID pattern from a foreign domain`
  - `matches a reply by an imported AnswerDesk Message-ID in References`: `ticket_email_references` answers `{ data: [{ message_id: 'abc@ad', ticket_id: 77 }] }`. Expect the reply posted on 77.
  - `subject prefix wins over headers`
  - `header match to a deleted ticket opens a new ticket`
  - `normalizeMessageId strips brackets and lower-cases`

- [ ] **Step 2: Run them to verify they fail.** Expected: FAIL.

- [ ] **Step 3: Implement** the matching and staff-rights changes, without changing the auto-reply or new-ticket paths.

- [ ] **Step 4: Run** `tests/unit/inbound-threading.test.ts tests/unit/inbound-email-retry.test.ts tests/unit/inbound-email-route.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(inbound): header threading and verified staff senders`

---

### Task 9: Cron endpoints, scheduler job and IDLE watcher

**Files:**
- Create: `src/app/api/cron/inbound-email/route.ts`
- Create: `src/app/api/cron/inbound-email/watch-config/route.ts`
- Create: `src/lib/deploy/inbound-watcher.mjs`
- Create: `src/lib/deploy/inbound-watcher.test.ts`
- Modify: `src/lib/deploy/scheduler.mjs` (JOBS), `src/lib/deploy/scheduler.test.ts`, `docker/scheduler.mjs`
- Test: `tests/unit/inbound-mailbox-route.test.ts`

**Interfaces:**
- Consumes: `runMailboxCheck` (Task 7); `getIncomingMailSettings`, `getSecret`, `mailboxFingerprint` (Task 2).
- **Produces, HTTP:**
  - `POST /api/cron/inbound-email[?trigger=push|manual]`:
    - Auth: `Bearer` equal to `process.env.CRON_SECRET ?? process.env.SUPABASE_SERVICE_ROLE_KEY`, the same rule as `/api/cron/notifications`; otherwise 401.
    - Calls `runMailboxCheck(trigger ?? 'schedule')`.
    - Responds 200 with the `CheckResult` JSON for every status, so the scheduler logs it.
  - `GET /api/cron/inbound-email/watch-config`, same auth. It returns:
    ```
    { active: boolean, host, port, tls, username, password, folder, fingerprint }
    ```
    - `active` = mode `imap` and fetchMode `idle` and a host set.
    - `fingerprint` = `mailboxFingerprint(imap) + ':' + sha256(password).slice(0, 8)`.
    - When not active, only `{ active: false }`.
- **Produces, `inbound-watcher.mjs`:**
  ```js
  export const WATCH = { configEveryMs: 60_000, debounceMs: 2_000, backoffStartMs: 5_000, backoffMaxMs: 300_000 };
  export function startInboundWatcher({ baseUrl, secret, fetchImpl = fetch, connect, log = console.log, timers = globalThis }): { stop(): Promise<void> };
  // connect(config) → Promise<{ on(event: 'exists' | 'close' | 'error', cb): void; close(): Promise<void> }>
  ```
  - **Default `connect`** (exported as `imapConnect`): `new ImapFlow({...})`, then `connect()` and `mailboxOpen(folder)`. imapflow IDLEs automatically while it is idle.
  - **On `exists`:** debounced `POST {baseUrl}/api/cron/inbound-email?trigger=push`.
  - **On `close`/`error`:** reconnect with backoff.
  - **Config changes:** every 60 s, re-fetch the config. A different fingerprint → close and reconnect; `active:false` → close and stay idle.
  - **Logging:** state changes only, never the password.
- **JOBS:** add `{ path: '/api/cron/inbound-email', everySeconds: 10 }`.
- **`docker/scheduler.mjs`:** `startInboundWatcher({ baseUrl, secret, connect: imapConnect })` before the loop.

- [ ] **Step 1: Write failing tests.**
  - **Route** (`tests/unit/inbound-mailbox-route.test.ts`, mock `runMailboxCheck` and settings):
    - `401 without the cron secret`;
    - `passes trigger=push and manual through, defaults to schedule`;
    - `watch-config returns only active:false when not in idle mode`;
    - `watch-config fingerprint changes when the password changes`.
  - **Watcher** (`inbound-watcher.test.ts`, fake timers, fake `connect` returning an `EventEmitter`, fake `fetchImpl`):
    - `connects when config is active and stays idle otherwise`;
    - `debounces exists events into one push POST`;
    - `reconnects when the fingerprint changes`;
    - `closes when config becomes inactive`;
    - `backs off 5 s, 10 s, … up to 300 s on connect failures`;
    - `never logs the password`.
  - **Scheduler:** update `scheduler.test.ts` so the first tick runs all three jobs, and the inbound job runs every 10 s.

- [ ] **Step 2: Run them to verify they fail.** `… tests/unit/inbound-mailbox-route.test.ts src/lib/deploy/inbound-watcher.test.ts src/lib/deploy/scheduler.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/` on route handlers first, and follow `src/app/api/cron/notifications/route.ts`'s structure.

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Verify that `imapflow` resolves from `docker/` in the built image:**

  Run: `docker build -t helpdesk-mailbox-check . && docker run --rm -w /app/docker --entrypoint node helpdesk-mailbox-check -e "import('imapflow').then(()=>console.log('imapflow ok'))"`
  Expected: `imapflow ok`.
  - **If it isn't traced** into `.next/standalone/node_modules`, add `outputFileTracingIncludes` for the cron route in `next.config.*`, or a `COPY --from=builder /app/node_modules/imapflow …` line (and its dependencies) in `Dockerfile`, then re-run.

- [ ] **Step 6: Commit** `feat(inbound): cron endpoint, scheduler job and IDLE watcher`

---

### Task 10: Admin actions for incoming mail

**Files:**
- Create: `src/lib/actions/mailbox.ts` (`'use server'`)
- Test: `tests/unit/mailbox-actions.test.ts`

**Interfaces:**
- Consumes: `requireAdminRole` and `logAudit` (`./_admin-helpers`); `parseIncomingMailSettings`, `clampPollSeconds`, `mailboxFingerprint`, `getSecret`, `setSecret` (Task 2); `supabaseMailboxStore` (Task 7); `testImap` (Task 6); `runMailboxCheck` (Task 7).
- Produces:
  ```ts
  export type MailboxStatus = { lastCheckAt: string | null; lastSuccessAt: string | null; lastError: string | null; lastNewCount: number | null; hasPassword: boolean; storedFingerprint: string | null };
  export async function saveIncomingMailSettings(formData: FormData): Promise<{ message?: string; error?: string }>;
  export async function testImapConnection(formData: FormData): Promise<{ message?: string; error?: string }>;
  export async function checkMailboxNow(): Promise<{ message?: string; error?: string }>;
  export async function getMailboxStatus(): Promise<MailboxStatus>;
  ```
- **FormData fields:** `inbound_mode`, `reply_to_address`, `imap_host`, `imap_port`, `imap_tls` ('on' when true), `imap_username`, `imap_password`, `imap_folder`, `imap_processed_folder`, `imap_skipped_folder`, `imap_fetch_mode`, `imap_poll_seconds`, `start_mode` ('now' | 'since'), `start_since` ('YYYY-MM-DD').
- **`saveIncomingMailSettings` rules:**
  - **Webhook:** `reply_to_address` is required and must be valid.
  - **IMAP:** host and username are required, and a password must be given or already stored.
  - `imap_poll_seconds` goes through `clampPollSeconds`.
  - **Password:** a non-blank value → `setSecret('imap_password')`.
  - **Mailbox change:** when the mode is `imap` and `mailboxFingerprint(new)` differs from the stored fingerprint → `store.setStart(fp, start_mode, start_since)`, with `start_since` required for `since`.
  - **Audit:** log the action without the password, with `password_changed: boolean`.
  - **Revalidate** `/admin/email`.
- **`checkMailboxNow`:** calls `runMailboxCheck('manual')` and turns the result into a message:
  - `ok` → `Checked: N new, M skipped, K failed`;
  - `baselined` → `Connected. Mail that arrives from now on will be read.`;
  - `busy` → `A check is already running.`;
  - `error` → `error: <text>`.
- **`testImapConnection`:** uses the form values, with a blank password meaning the stored one. Messages:
  - success → `Connected. {n} messages in {folder}.`, plus ` Will create: {missingFolders}.` when folders are missing;
  - failure → `{ error }`.

- [ ] **Step 1: Write failing tests.** Mock `requireAdminRole`, `setSecret`, `getSecret`, the store, `testImap` and `runMailboxCheck`.
  - `blank password keeps the stored one`: `setSecret` not called; save succeeds when `getSecret` has a value.
  - `imap requires a password when none is stored`
  - `webhook requires a valid reply-to address`
  - `poll seconds are clamped`
  - `new mailbox stores the start choice`: `setStart` is called with `('fp', 'since', '2026-12-20')`.
  - `same mailbox keeps the read position`: `setStart` is not called.
  - `since without a date is rejected`
  - `audit log never contains the password`
  - `checkMailboxNow maps results to messages` (all four result kinds)
  - `testImapConnection uses the stored password when the field is blank`

- [ ] **Step 2: Run them to verify they fail.** Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(admin): incoming mail actions`

---

### Task 11: Admin › Email page, remove the Inbound Email page, docs

**Files:**
- Create: `src/components/features/survey/form-json/admin/email-incoming.json`
- Create: `src/app/(main)/admin/email/IncomingMailForm.tsx`
- Modify: `src/app/(main)/admin/email/page.tsx`
- Modify: `src/app/(main)/admin/AdminSidebar.tsx` (remove the Inbound Email link)
- Replace: `src/app/(main)/admin/inbound-email/page.tsx` → `redirect('/admin/email')`
- Delete: `src/app/(main)/admin/inbound-email/InboundEmailForm.tsx`, `src/components/features/survey/form-json/admin/inbound-email.json`, and `updateInboundEmailSettings` in `src/lib/actions/admin.ts` (its only caller is that form)
- Modify: `tests/e2e/inbound-email.spec.ts`
  - Admin tests move to `/admin/email`.
  - Service-role setup writes `inbound_email_mode='webhook'` instead of `inbound_email_enabled`.
- Check: `grep -rn "inbound-email\|Inbound Email" tests/bundle`, and update any hits.
- Modify: `README.md` (the inbound email section), `deploy/README.md` (where inbound/webhook is described), and release notes per `docs/RELEASING.md`.

**Interfaces:**
- Consumes: Task 10 actions; `getIncomingMailSettings` (Task 2).
- **Survey JSON questions,** with names matching the Task 10 FormData:
  - `inbound_mode`: radiogroup with choices `off` "Off", `imap` "From a mailbox (IMAP)", `webhook` "Webhook".
  - **IMAP fields**, all `visibleIf: "{inbound_mode} = 'imap'"`:
    - `imap_host`, `imap_port` (number), `imap_tls` (boolean, "Use TLS");
    - `imap_username`, `imap_password` (`inputType: password`, placeholder "•••• (unchanged)" when one is stored);
    - `imap_folder` "Read from folder", `imap_processed_folder` "Move processed mail to", `imap_skipped_folder` "Move skipped mail to";
    - `imap_fetch_mode`: radiogroup, `poll` "Check every N seconds" / `idle` "Instantly (keep the connection open)";
    - `imap_poll_seconds`: `visibleIf "{inbound_mode} = 'imap' and {imap_fetch_mode} = 'poll'"`, min 30, max 3600.
  - **Start choice:**
    - `start_mode`: radiogroup, `now` "Only mail that arrives from now on" / `since` "Unprocessed mail received since". Visible when the mode is imap and any of host, port, username or folder differs from the hidden `stored_*` values the page passes in.
    - `start_since`: date, visible when `start_mode = 'since'`.
  - `reply_to_address`: "Reply-To address". Required when `{inbound_mode} = 'webhook'`. Description: "Leave empty to use the mailbox address."
  - **Webhook info:** an `html` element visible in webhook mode, holding the webhook URL `{appUrl}/api/inbound-email` and "Authenticate with `Authorization: Bearer <INBOUND_EMAIL_WEBHOOK_SECRET>`".
- **`IncomingMailForm`:**
  - `AdminSurveyForm` in `mode="complete"` with `keepOpen`, and `clearOnSave={['imap_password']}`. Not autosave: one save applies a mailbox change as a whole.
  - Below it:
    - a **Test connection** button, which posts the current form values;
    - a **Check now** button;
    - the status line `Last check {time} · {n} new · OK` or `· {error}`, with `Last successful check {time}` when the last check failed;
    - links to the four auto-reply templates in `/admin/templates`, as the old page had.
- **Headings:** the page title is "Email". Sections are "Outgoing mail (SMTP)", the existing form, and "Incoming mail", the new one.

- [ ] **Step 1: Update the e2e spec first** (`tests/e2e/inbound-email.spec.ts`, admin describe):
  - `admin email page shows incoming mail section`;
  - `/admin/inbound-email redirects to /admin/email`;
  - `IMAP fields show only in mailbox mode`;
  - `start choice appears when the mailbox changes`;
  - `webhook mode requires a reply-to address`;
  - `password field never shows the stored password`.
  - The webhook-driven describes set `inbound_email_mode` to `'webhook'` in setup and restore it afterwards.

- [ ] **Step 2: Build the form JSON, the component and the page changes.** Delete the old page files and replace the old route with the redirect.

- [ ] **Step 3: Run lint, typecheck and unit tests**

  Run: `npx eslint src/app/(main)/admin src/lib/actions src/lib/email && npx tsc --noEmit`, then `… npx vitest run --config vitest.config.ts src tests/unit`
  Expected: exit 0, and all tests pass.

- [ ] **Step 4: Run the e2e spec** against the local stack, per the project's e2e setup (`npm run test:e2e -- tests/e2e/inbound-email.spec.ts`). Never run it against the 8080 deploy instance. Expected: PASS.

- [ ] **Step 5: Docs.**
  - **README / deploy README:** incoming mail is set on Admin › Email (Off / IMAP / Webhook), the webhook stays optional, and the scheduler container must run.
  - **Release notes:**
    - the Inbound Email page moved;
    - IMAP mode;
    - the SMTP password moved to Vault (re-enter only if sending fails after upgrade);
    - `inbound_email_enabled` replaced by `inbound_email_mode`.

- [ ] **Step 6: Commit** `feat(admin): incoming mail on Admin › Email; remove the Inbound Email page`

---

### Task 12: End-to-end check against a real IMAP server

**Files:**
- Create: `tests/integration/imap/docker-compose.yml` (GreenMail standalone, `greenmail/standalone:2.1.x`, ports 3143/3993, plus SMTP 3025 for delivering test mail)
- Create: `tests/integration/imap/mailbox.test.ts` (skipped unless `IMAP_IT=1`)

**Interfaces:**
- Consumes: `connectImap` (Task 6), `runMailboxCheck` (Task 7), with `process` stubbed to record payloads so no app DB is needed, and the in-memory store from the Task 7 tests. `memoryMailboxStore` from `tests/helpers/memory-mailbox-store.ts` (Task 7).

- [ ] **Step 1: Write the test** `real server: baseline, deliver, process, move, IDLE push`. It:
  1. Starts with an empty INBOX, then runs a check: `baselined`.
  2. Delivers 2 mails with nodemailer to GreenMail SMTP, one of them with `Auto-Submitted: auto-replied`. Runs `manual`: 1 processed, 1 skipped. INBOX is empty, `HelpDesk/Processed` has 1 and `HelpDesk/Skipped` has 1.
  3. Starts `startInboundWatcher` with `fetchImpl` recording calls, delivers a mail, and within 5 s sees one POST with `trigger=push`.

- [ ] **Step 2: Run it**

  Run: `docker compose -f tests/integration/imap/docker-compose.yml up -d`, then `powershell -NoProfile -Command "Set-Location C:\Work\supabase-helpdesk; $env:IMAP_IT='1'; npx vitest run --config vitest.config.ts tests/integration/imap"`, then `docker compose -f tests/integration/imap/docker-compose.yml down`
  Expected: PASS. Fix the adapter (Task 6) if folder creation, MOVE or IDLE behave differently from the fake.

- [ ] **Step 3: Commit** `test(inbound): real IMAP server check (GreenMail, opt-in)`

---

## Part 2 — AnswerDesk reply matching

### Task 13: Import AnswerDesk Message-IDs

**Files:**
- Create: `scripts/answerdesk/lib/email-refs.mjs` (pure)
- Create: `scripts/answerdesk/email-refs.mjs` (reads the package and writes `$WORK/email_refs.tsv`)
- Create: `scripts/answerdesk/email-refs.sql` (loads the TSV into `ticket_email_references` via `adimport.ticket_map`)
- Modify: `scripts/answerdesk/import.sh` (new `email-refs` command), `scripts/answerdesk/README.md`
- Test: `tests/unit/answerdesk-email-refs.test.ts`

**Interfaces:**
- Consumes: `loadSchema`, `readTable` (`scripts/answerdesk/lib/source.mjs`); the 020 table `ticket_email_references`; `adimport.ticket_map(legacy_id UUID, ticket_id BIGINT)`.
- **Source columns** (from `source-schema.sql`):
  - `EmailReferences(Id int, MimeMessageId nvarchar, Ticket_Id uniqueidentifier)`;
  - `EmailPosts(Id, Post_Id uniqueidentifier, MimeMessageId nvarchar, …)`;
  - `Posts(Id uniqueidentifier, Ticket_Id uniqueidentifier, …)`.
- Produces (`lib/email-refs.mjs`):
  ```js
  export function normalizeMessageId(id)            // same rule as src/lib/utils/email-parser.ts: trim, strip one <>, lower-case; '' → null
  export function collectEmailRefs({ references, emailPosts, postTicket }) // iterables of rows; postTicket: Map<postId, ticketId>
    // → { rows: Array<[messageId, ticketLegacyId]>, counts: { references, posts, unmappedPosts, duplicates, empty } }
  ```
  - `references` rows map directly to `Ticket_Id`.
  - `emailPosts` rows map through `postTicket.get(Post_Id)`.
  - The first occurrence of a Message-ID wins, and later ones are counted as `duplicates`.
- **`email-refs.mjs`** builds `postTicket` by streaming `Posts` (only `Id` and `Ticket_Id`), writes `email_refs.tsv` (two columns), and prints `counts` only.
- **`email-refs.sql`** (superuser, one transaction):
  - creates a temp table, `\copy` from `/tmp/adimport/email_refs.tsv`;
  - `INSERT INTO ticket_email_references (message_id, ticket_id, source) SELECT r.message_id, m.ticket_id, 'answerdesk' FROM tmp r JOIN adimport.ticket_map m ON m.legacy_id = r.ticket_legacy ON CONFLICT DO NOTHING`;
  - prints the inserted count and the count of rows without a mapped ticket.
- **`import.sh email-refs`:** copies the TSV and the SQL into `$DB_CONTAINER:/tmp/adimport`, runs it with `psql_c`, then removes the copies. This is the same pattern as `relink`.

- [ ] **Step 1: Write failing tests** on synthetic rows only:
  - `normalizeMessageId matches the app rule`: `' <AbC@x> '` gives `'abc@x'`, and `''` gives null.
  - `maps EmailReferences rows directly`
  - `maps EmailPosts through the post's ticket and counts unmapped posts`
  - `keeps the first ticket for a duplicate Message-ID and counts duplicates`
  - `skips empty Message-IDs`
  - `app and script normalize the same way`: import both `normalizeMessageId`s and compare on 5 sample strings.

- [ ] **Step 2: Run it to verify it fails.** `… tests/unit/answerdesk-email-refs.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the lib, the script, the SQL, the `import.sh` command and the README section ("email-refs: run once after migration 020; prints counts only").
  - The README also lists the **takeover steps** from the spec's *Rollout* item 3:
    1. Run `email-refs`.
    2. Configure and verify SMTP. This is the owner's call: it lifts the "production SMTP stays unconfigured" rule.
    3. Stop AnswerDesk reading the mailbox, and note the date of its last handled mail.
    4. Switch Admin › Email to IMAP with "Unprocessed mail received since" that date.
    5. Run Test connection, then Check now.

- [ ] **Step 4: Run the tests.** Expected: PASS.

- [ ] **Step 5: Dry-run on the local stack against a synthetic `adimport` fixture,** never the real package. In a rolled-back transaction on `supabase_db_helpdesk`:
  1. Create `adimport.ticket_map` with 2 rows pointing at 2 seeded tickets.
  2. Copy in a 3-row synthetic `email_refs.tsv`, one of whose rows has no mapped ticket.
  3. Run `email-refs.sql`.

  Expected: 2 inserted, 1 unmapped. Refuse to run if a real `adimport` schema exists, the same guard as `test-relink`.

- [ ] **Step 6: Commit** `feat(answerdesk): import email Message-IDs for reply threading`

---

### Task 14: Final verification

- [ ] **Step 1: Full unit suite.** `… npx vitest run --config vitest.config.ts src tests/unit`. Expected: all pass.
- [ ] **Step 2: DB suites.** `… npx vitest run --config vitest.config.ts tests/db/007-admin.test.ts tests/db/017-inbound-email.test.ts tests/db/040-email-pipeline.test.ts tests/db/041-inbound-mailbox.test.ts`. Expected: pass.
- [ ] **Step 3: Static checks.** `npx tsc --noEmit` and `npm run lint`. Expected: exit 0.
- [ ] **Step 4: Manual smoke** with the GreenMail compose from Task 12 and `npm run dev:local`, plus the scheduler run locally (`CRON_SECRET=… APP_INTERNAL_URL=http://localhost:3001 node docker/scheduler.mjs`).
  1. Set IMAP to GreenMail and save with "from now on".
  2. Send a mail from a known user's address. Within the interval a ticket appears and the mail sits in `HelpDesk/Processed`.
  3. Switch to "Instantly", send another, and it appears within a few seconds.
  4. Switch Off, send one, switch back On. It is processed.
- [ ] **Step 5: Report** the results to the owner. Pushing and opening a PR need the owner's go-ahead.
