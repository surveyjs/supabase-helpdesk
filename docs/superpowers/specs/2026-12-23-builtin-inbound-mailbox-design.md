# Built-in mailbox and one place for all email settings — design

Date: 2026-12-23 · Status: draft, awaiting approval · Branch base: `design-filters`

## Intent

Today the helpdesk only *receives* email through `POST /api/inbound-email`, a
webhook that some external service (Mailgun, SendGrid, Postmark, a custom
script…) must call with the parsed message. Most ordinary email hosts offer no
such hook, so an admin has to find or write an extra relay, and the inbound
settings end up split between that service and the helpdesk.

The owner wants the helpdesk to read its support mailbox itself, so that **all
email settings — outgoing and incoming — live in one place, Admin › Email**,
and a plain mailbox at an ordinary host is enough.

The mailbox is at an **ordinary email host** (IMAP + password). Gmail /
Microsoft 365 OAuth is not needed.

**It is the mailbox AnswerDesk reads today** (owner). The helpdesk takes it
over from AnswerDesk, whose ~21k tickets are already imported into production.

**"All email settings" includes the mail Supabase Auth sends** — sign-up
confirmation, password reset, invite, magic link, email change (owner: "user
should be able to set up email credentials in admin UI"). Today those use
separate `SMTP_*` values in `.env`.

## Goals

1. The helpdesk connects to an IMAP mailbox and turns new mail into tickets and
   replies, using the existing `processInboundEmail` logic.
2. Two ways to notice new mail, chosen by the admin (owner's decision):
   - **Check every N seconds** (polling), N configurable (owner's decision).
   - **Instantly** (IMAP IDLE push).
3. One settings page, Admin › Email, for outgoing SMTP and incoming mail.
4. Mail that can't be processed is never silently lost, and one broken message
   can't block the rest.
5. **Taking the mailbox over from AnswerDesk:**
   - The admin chooses where reading starts the first time: only mail arriving from now on, or the unprocessed mail received since a chosen date. That covers mail that arrived between the AnswerDesk export and switch-on.
   - When incoming mail is switched off and on again, all mail that arrived in between and is still unprocessed is read (owner).
6. **Replies to old AnswerDesk notification emails** join the imported ticket instead of opening a new one.
7. **Auth mail:** Supabase Auth emails go out through the SMTP account set in Admin › Email, so `.env` no longer needs SMTP settings.
8. **Forged staff mail:** a forged From address can't let an outsider act with an agent's or admin's rights.

## Non-goals

- Gmail / Microsoft 365 OAuth, POP3, several mailboxes.
- Changing what happens with **unknown senders**: they still get the
  "please register" auto-reply (AnswerDesk used to auto-create users; that is
  out of scope here).
- Removing the webhook: it stays as an option.
- Changing *which* auth emails exist or when Supabase Auth sends them — only
  *how* they are delivered and where their text is edited.

## Anti-goals (would make this a failure even if it "works")

- Old inbox content (already handled by AnswerDesk) becoming tickets on first
  switch-on.
- Sign-up / password-reset mail silently not delivered after the switch to the
  app (users locked out).
- Auto-replies sent to bounces, out-of-office replies, mailing lists, or our own
  notifications — mail loops.
- A message processed twice (two tickets / two posts) because a timed check and
  an instant trigger ran at once, or a crash hit between processing and filing.
- Mail disappearing: a message that failed must stay findable in the mailbox.
- Passwords readable in the database in plain text or shown back in the UI.

## Constraints (from the project)

- Next.js App Router app, a version with breaking changes. Read
  `node_modules/next/dist/docs/` before writing route handlers or server actions
  (AGENTS.md).
- Deployment: one Docker image with two roles. `serve` is the Next standalone
  server. `scheduler` is `docker/scheduler.mjs`, a plain Node loop that POSTs the
  app's cron endpoints with `Bearer CRON_SECRET` every 10 s tick.
  - The scheduler cannot import the app's TypeScript.
  - Its environment holds only `CRON_SECRET` and `APP_INTERNAL_URL`.
  - Its job list is `src/lib/deploy/scheduler.mjs`, copied to `docker/lib/`.
- Supabase: service-role client for server work; RLS on every table; secrets in
  Vault through `SECURITY DEFINER` store/get/delete functions granted to
  `service_role` only (pattern: `store_ai_api_key` / `get_ai_api_key` in 001,
  generic `store_oauth_secret(name, value)` / `get_oauth_secret(name)`).
- Migrations: `supabase/migrations/NNN_*.sql`, next free number **020**, written
  to be re-runnable.
- Existing pieces this builds on:
  - **`processInboundEmail(payload)`** (`src/lib/actions/inbound-email.ts`) does all ticket logic.
    - It checks that inbound mail is enabled, then claims the Message-ID in `inbound_email_messages` (migration 019).
    - If the Message-ID is already claimed, it returns success without doing anything.
    - If processing fails, it releases the claim and returns `success:false` or throws.
  - **Replies are matched** today by the `[Ticket #N]` subject prefix (`extractTicketIdFromSubject`).
  - **`sendEmail`** (`src/lib/email/send.ts`) adds that prefix and the `Reply-To` header when inbound mail is enabled.
    - Both settings come from `app_settings` keys `inbound_email_enabled` and `inbound_email_reply_to_address`.
  - **Outgoing SMTP settings** are in the `email_config` table. `smtp_password` is stored in plain text, and `is_verified` must be true before mail is sent.
- Only dependency today is `nodemailer`. New: `imapflow` (IMAP client with IDLE)
  and `mailparser` (MIME → text/html/attachments), both from the same author.
- Production currently holds real migrated data and must keep sending no mail;
  the feature must default to **off** and a migration must not turn it on.
- **Supabase Auth:**
  - **Version and settings.** Self-hosted deploys run `supabase/gotrue:v2.197.0` (`deploy/supabase/docker-compose.yml`), which gets its mail settings from `GOTRUE_SMTP_*` set from `.env` `SMTP_*` and read only at start-up. The app can't change them while it runs.
  - **The send-email hook.** This GoTrue version has a *Send Email Hook* (`GOTRUE_HOOK_SEND_EMAIL_ENABLED`, `_URI`, `_SECRETS`, signed per Standard Webhooks). When it's on, GoTrue sends nothing itself and POSTs every auth email to that URI instead. The compose file already has these lines, commented out.
  - **Local dev and Supabase Cloud.** Local dev (Supabase CLI) configures the same hook in `supabase/config.toml` `[auth.hook.send_email]`, and Supabase Cloud in its dashboard (Auth Hooks).
  - **Production use.** Production signs users in with SurveyJS SSO only, and email autoconfirm is on, so auth mail is rare there. But the bootstrap password account and any built-in-auth deploys rely on recovery and invite mail.
- **AnswerDesk import:**
  - **Ticket numbers.** AnswerDesk ticket numbers (`FriendlyId`, `T123`) were *dropped*, so imported tickets have new numbers. Matching AnswerDesk subjects by number is therefore impossible.
  - **Message-IDs.** The source export has `EmailReferences` (22,176 rows, `(MimeMessageId, Ticket_Id)`: Message-IDs of the mail on each ticket) and `EmailPosts` (80,882 rows of per-post email metadata, including MIME Message-IDs). Neither was imported. The importer's side schema `adimport` on the server keeps the source-ticket-UUID → new-id map (`scripts/answerdesk/`).
  - **Handling rule.** The package holds real customer data: scripts may process it, but humans and agents read only docs, schema and counts.

## Approaches considered

**Where the mailbox connection lives.** The owner picked **A**.

- **A. The app reads the mail; the scheduler only says when. (Chosen.)**
  - A CRON_SECRET-protected endpoint in the app connects with IMAP, fetches new messages, parses them, runs `processInboundEmail`, and files each message.
  - **Polling:** the scheduler calls the endpoint every tick, and the app decides whether the interval has passed.
  - **Instant:** a small IDLE listener inside the scheduler process keeps one IMAP connection open. It only *signals*, calling the endpoint when new mail arrives, and never reads mail itself.
  - **Trade-offs:**
    - All mail logic stays in app code, with app tests and one settings source.
    - Cost: the scheduler gains a little IMAP code and needs to fetch the connection settings from the app.
- **B. The web server runs a background mail loop** (Next start-up hook).
  - No scheduler change.
  - But the connection lives inside the web process: it restarts on every deploy, duplicates when there are several workers or under dev hot-reload, and depends on Next start-up hooks that changed in this version.
- **C. A separate mail-worker container.**
  - Clean isolation.
  - But it's a third service to deploy and monitor, and it would need its own copy of, or a separate build of, the ticket logic.

**How auth mail gets the admin's SMTP settings** (the owner asked for the
settings in the admin UI; this design picks the way):

- **Send Email Hook → the app sends. (Chosen.)**
  - GoTrue POSTs each auth email to an app endpoint, and the app sends it through the Admin › Email SMTP account with editable templates.
  - Works the same self-hosted, local and on Supabase Cloud. GoTrue needs no restart when SMTP settings change.
- **The app rewrites `.env` and restarts the auth container.** Rejected: it needs Docker-socket access from the web app, doesn't work on Supabase Cloud, and restarts sign-in for everyone.
- **Show the `.env` values read-only.** Rejected by the owner.

## What the admin sees (agreed with the owner)

One page, **Admin › Email** (`/admin/email`):

```
Outgoing mail (SMTP)
  Server [smtp.yourhost.com]  Port [587]  User [support@…]  Password [••••]
  Sender [support@example.com]  Name [Example Support]   [Send test email]
  Used for ticket notifications and for sign-up / password-reset mail.
  Auth mail: ✓ delivered by the helpdesk   (or ⚠ not connected — how to fix)

Incoming mail
  Receive mail:  ( ) Off   (•) From a mailbox (IMAP)   ( ) Webhook
  Server [imap.yourhost.com]  Port [993]  User [support@…]  Password [••••]
  Read from folder           [INBOX]
  Move processed mail to     [HelpDesk/Processed]
  Move skipped mail to       [HelpDesk/Skipped]
  New mail:  (•) Check every [60] seconds
             ( ) Instantly (keep the connection open)
  [Test connection]  [Check now]     Last check 12:01 · 2 new · OK
```

The first time a mailbox is switched on, before anything is read:

```
  Start reading:  (•) Only mail that arrives from now on
                  ( ) Unprocessed mail received since [2026-12-20]
```

- **Check interval:** 30–3600 seconds, default 60.
- **"Instantly" mode** also does a normal check every 5 minutes, as a safety net in case a push signal is lost.
- **Reply-To:** outgoing mail automatically carries `Reply-To` set to the support mailbox address. The separate reply-to setting goes away; see *Builder decisions* for how the address is derived.
- **Auto-reply templates** stay in Admin › Templates.
  - The separate **Inbound Email** page (`/admin/inbound-email`) is removed and its URL redirects to `/admin/email`.
  - The incoming section links to the four auto-reply templates.
- **Webhook option:** stays available, for anyone who uses a provider's inbound service. Choosing it shows the webhook URL and how to authenticate (Bearer `INBOUND_EMAIL_WEBHOOK_SECRET`). No IMAP fields are shown.
- **Passwords** (SMTP and IMAP) are kept encrypted.
  - The page shows `••••` when one is set.
  - Saving with the field empty keeps the stored password.
- **Test connection** checks the settings as currently typed in the form, saved or not, and reports on:
  - login;
  - whether the read folder exists;
  - whether the Processed and Skipped folders exist or can be created;
  - how many messages are in the read folder.
- **Check now** runs one check immediately and shows the result.
- **Status line:** last check time, the number of new messages, OK or the error text, and when the last successful check was if the latest one failed.

## What happens to mail (agreed with the owner)

- **First switch-on of a mailbox:** the admin picks the start point.
  - "From now on" (the default) leaves everything already in the read folder alone.
  - "Since a date" reads the messages still in the read folder whose arrival date is on or after that date.
  - For the AnswerDesk takeover, the date is the AnswerDesk export or cut-off day.
- **Switching off and on again** (same mailbox) reads everything that arrived while it was off and is still in the read folder (owner).
  - An outage, when the mailbox is unreachable, simply catches up as well.
  - Only a *different* mailbox (another host, user or folder) asks for a start point again.
- **Replies to AnswerDesk emails** are matched to the imported ticket by their `In-Reply-To` / `References` headers (see *Threading*).
- **Mail from an agent's or admin's address** is acted on with staff rights only when the host's `Authentication-Results` shows it passed (`dmarc=pass`, or `dkim=pass` / `spf=pass` aligned with the From domain).
  - Otherwise it is handled as a customer would be (owner agreed): no posting on tickets the sender didn't create, no staff-only actions.
  - Mail from customers is processed as today, whether the header is present or not.
- **Processed mail** (new ticket, reply, or an auto-reply sent to an unknown, blocked, or rate-limited sender) is moved to the Processed folder.
- **Skipped mail** is moved to the Skipped folder, and no auto-reply is sent. This covers:
  - bounces;
  - out-of-office and other automatic replies;
  - mailing-list and bulk mail;
  - our own notifications coming back;
  - mail the host marked as a forged sender.
- **Failures:** if the app fails to process a message, it stays in the read folder and is retried on the next check. After **3** failed attempts it is moved to Skipped, so one broken message can't block the rest.
- **Mailbox unreachable:** the page shows the error and the time of the last successful check.

## How it works inside

### Settings and storage (migration `020_email_settings.sql`)

- **`app_settings` keys:**
  - `inbound_email_mode`: one of `off` | `imap` | `webhook`.
    - The migration sets it to `webhook` where `inbound_email_enabled = 'true'`, and to `off` otherwise.
    - There must be a single source of truth. The builder chooses between keeping `inbound_email_enabled` in sync (true when mode ≠ off) and switching its readers to the mode.
  - `imap_host`, `imap_port` (default 993), `imap_tls` (default true; implicit TLS on 993, STARTTLS otherwise), `imap_username`.
  - `imap_folder` (default `INBOX`), `imap_processed_folder` (default `HelpDesk/Processed`), `imap_skipped_folder` (default `HelpDesk/Skipped`).
  - `imap_fetch_mode`: `poll` | `idle` (default `poll`).
  - `imap_poll_seconds`: default 60, clamped to 30–3600 on save and on read.
  - `inbound_email_reply_to_address`: kept as the support address; see Builder decisions.
- **Vault secrets:**
  - `imap_password`.
  - `smtp_password`:
    - The migration copies any existing value out of `email_config.smtp_password` into Vault and then clears the column.
    - The send path reads it from Vault. It falls back to the column only while the column is not empty, so a half-applied deploy still sends.
  - Store and get go through the existing generic secret functions, or new ones with the same grants.
- **New single-row table `inbound_mailbox_state`.** RLS is on with no policies; access is service-role only, and admins read it through a server action. Columns:
  - `config_fingerprint TEXT`: a hash of host, user and folder. It identifies *which* mailbox the state belongs to.
  - `uidvalidity BIGINT` and `next_uid BIGINT`: the read position.
  - `start_mode TEXT` (`now` | `since`) and `start_since DATE`: the admin's start choice for the current mailbox.
  - `last_check_at`, `last_success_at`, `last_error TEXT`, `last_new_count INT`.
  - `lease_owner TEXT` and `lease_until TIMESTAMPTZ`: the fetch lock.
- **New table `inbound_mailbox_failures`** (`uidvalidity`, `uid`, `attempts`, `last_error`, `updated_at`, PK `(uidvalidity, uid)`), with RLS on and no policies.
- **New table `ticket_email_references`** (`message_id TEXT PRIMARY KEY`, `ticket_id BIGINT REFERENCES tickets ON DELETE CASCADE`, `source TEXT`), with RLS on and no policies. It holds the AnswerDesk Message-IDs; see *Threading*.

### Start point and read position

- **Start choice.** When the admin saves IMAP mode for a mailbox whose fingerprint differs from the stored one (including the very first time), the page asks for the start choice. Saving stores the new fingerprint and the choice, and clears the read position.
- **First run for a new fingerprint**, which has no read position yet:
  - **`now`:** record the folder's `UIDVALIDITY` and `UIDNEXT` as the read position, then stop. Nothing older is read.
  - **`since`:** search the folder `SINCE start_since` (IMAP INTERNALDATE). The lowest matching UID becomes `next_uid`, or `UIDNEXT` if nothing matches. Processing then starts at once.
- **Switching off and on again** with the same fingerprint keeps the read position. The next run reads every UID ≥ `next_uid`, which is all the mail that arrived meanwhile and is still in the folder (owner). An outage behaves the same way.
- **UIDVALIDITY change** on the same mailbox (rare; the server renumbered the folder):
  - Treat it like a "since" start dated at `last_success_at` minus one day.
  - Message-ID dedupe stops anything already processed from being processed twice.
  - Log a warning and show it in the status line.

### The fetch run (`POST /api/cron/inbound-email`, Bearer CRON_SECRET)

1. **Mode check.** If the mode isn't `imap`, return 200 `{skipped:'off'}`.
2. **Interval check.** Unless the request says `trigger=push` or `trigger=manual`, return 200 `{skipped:'not due'}` when `now - last_check_at` is under the interval.
   - In `idle` mode the interval is the 5-minute safety poll.
3. **Take the lease.**
   - Use a single conditional `UPDATE … WHERE lease_until IS NULL OR lease_until < now() RETURNING`, with a lease of about 2 minutes.
   - If the lease isn't granted, return 200 `{skipped:'busy'}`.
   - After taking the lease, re-read the mode and fingerprint, and stop if they changed.
4. **Connect and position.** Connect with `imapflow`, open the read folder, and set the read position if needed, as described in *Start point*.
5. **Process the batch.**
   - The candidates are the UIDs ≥ `next_uid`, plus the UIDs listed in `inbound_mailbox_failures` for the current UIDVALIDITY that still exist in the folder. Stale failure rows are deleted.
   - At most **50 per run**, so the run ends well inside the scheduler's 55 s request timeout.
   - For each message, in UID order:
   1. Fetch the raw source and parse it with `mailparser`.
   2. **Classify it** with `classifyInbound(parsed, ctx)`, a pure function that returns `process` | `skip(reason)`. It skips when:
      - `Auto-Submitted` is anything other than `no`;
      - `Precedence` is `bulk`, `junk`, `list` or `auto_reply`;
      - there is a `List-Id` or `List-Unsubscribe`;
      - `X-Autoreply` or `X-Autorespond` is present, or `X-Auto-Response-Suppress` is set to OOF/All;
      - the sender's local part is `mailer-daemon` or `postmaster`, or the `Return-Path` is empty (`<>`);
      - the content type is `multipart/report`;
      - the From address equals our SMTP sender or support address;
      - the host's `Authentication-Results` shows `dmarc=fail`.
   3. **Work out the sender check.** `senderVerified` is true when the host's `Authentication-Results` shows `dmarc=pass`, or `dkim=pass` / `spf=pass` for the From domain.
      - Only the topmost `Authentication-Results` header counts, because the receiving host adds it and lower ones can be forged.
      - A missing header means not verified.
   4. **Map it to `InboundEmailPayload`:**
      - from, subject, text, html and attachments, with sizes checked against the existing upload limits;
      - `messageId`, falling back to `<imap-{uidvalidity}-{uid}@helpdesk.local>` when the header is missing;
      - the new optional fields `inReplyTo`, `references` and `senderVerified`.
   5. **Process it:** call `processInboundEmail(payload)`.
   6. **File it.**
      - **Success, or a skip** → move the message to Processed or Skipped. Folders are created when missing, using the server's hierarchy delimiter from `LIST`.
      - **`success:false` or an exception** → increment its row in `inbound_mailbox_failures`. Below 3 attempts, leave the message in place; at 3, move it to Skipped and log.
   7. **Advance the position.** After each message, filed or left for retry, advance `next_uid` past it.
6. **Record the result.** Write `last_check_at`, `last_success_at`, `last_error` and `last_new_count`, release the lease, log out, and return a summary.

**Crash safety.** If the process dies after `processInboundEmail` but before the move, the next run processes the same message again. The Message-ID claim (migration 019) returns success without side effects, and the message is then moved. That is why the order is process first, then file.

### Staff rights need a verified sender

Change `processInboundEmail`:

- **Unverified staff mail.** When the sender's profile is an agent or admin and `payload.senderVerified === false`, the mail is handled with **customer rights** (owner agreed):
  - It may reply only to a ticket that profile created, under the same checks a customer reply gets.
  - Otherwise it opens a new ticket.
  - The agent-only paths (posting on others' tickets, private posts) are not used.
- **Unchanged cases.** When `senderVerified` is `undefined` (the webhook, whose provider does its own checks), behaviour is as today.

### Threading

The `[Ticket #N]` subject prefix stays the first match. If there is none:

1. **Our own Message-IDs.**
   - `sendEmail` sets the Message-ID on ticket mail to `<ticket-{id}.{random}@{sender-domain}>`.
   - Inbound mail whose `In-Reply-To`, then `References`, contains that pattern with our sender domain belongs to ticket `{id}`.
2. **Known Message-IDs.** If any `In-Reply-To` / `References` id is in `ticket_email_references`, the mail belongs to that ticket. This is how replies to AnswerDesk notification emails join the imported ticket.

A header match is ignored when the ticket no longer exists. The normal reply rules (sender rights, closed-ticket handling) apply as for a subject match.

### AnswerDesk Message-IDs (one-off import step)

- **New importer step** in `scripts/answerdesk/`, say `email-refs`:
  - It reads `EmailReferences` (`MimeMessageId`, `Ticket_Id`) and the Message-IDs in `EmailPosts`.
  - It maps the source ticket UUIDs to new ticket ids through `adimport`.
  - It loads the result into `ticket_email_references` with `source = 'answerdesk'`, normalized (angle brackets stripped, lower-cased), `ON CONFLICT DO NOTHING`.
- **Run it** on the server once, after migration 020. The server has no Node, so use the docker shim the other steps use.
- **Unmatched rows.** Rows whose ticket wasn't imported, e.g. automated reports the importer skipped, are counted and dropped.
- **Data handling.** The step runs over real data. Write and test it against the schema and a synthetic fixture, and report counts only.
- **AnswerDesk's own outgoing Message-ID format** isn't known from the docs. If its notifications' Message-IDs weren't recorded in these tables, those replies fall back to opening a new ticket. The import step reports how many notification-type ids exist, so this can be judged.

### Auth mail through the app (Send Email Hook)

- **New endpoint `POST /api/auth/send-email`.**
  - It verifies the Standard Webhooks signature with the hook secret (`SEND_EMAIL_HOOK_SECRET`, format `v1,whsec_…`), using the `standardwebhooks` package or an equivalent small HMAC check.
  - Unsigned or bad requests get 401.
- **Payload.** GoTrue sends `{ user, email_data: { token, token_hash, redirect_to, email_action_type, site_url, token_new, token_hash_new } }`.
- **Emails covered.** The app renders and sends one email per `email_action_type`: `signup`, `recovery`, `invite`, `magiclink`, `email_change` (current and new address when both hashes are present), `reauthentication`, and `email` / OTP if present.
- **Confirmation links** are built the way GoTrue's defaults build them: `{API_EXTERNAL_URL}/auth/v1/verify?token={token_hash}&type={type}&redirect_to={redirect_to}`. Check this against the GoTrue v2.197 hook docs and the current auth flows in `src/lib/actions/auth.ts` (password reset, sign-up). The links must land exactly where they do today.
- **Templates.**
  - New `notification_templates` rows `auth_signup`, `auth_recovery`, `auth_invite`, `auth_magiclink`, `auth_email_change`, `auth_reauthentication`, seeded in 020 with plain wording and placeholders `{{confirmationUrl}}`, `{{token}}`, `{{email}}`, `{{siteUrl}}`.
  - They are editable in Admin › Templates like the others, and are never batched or subject to user preferences.
- **Sending.** These go through `sendEmail` without the ticket prefix or Reply-To.
- **When it can't send.** If SMTP isn't configured or verified, the endpoint answers with an error status. GoTrue then shows the user that the email couldn't be sent, rather than pretending it went (anti-goal).
- **Turning it on.** The hook is switched on per environment by configuration, not by the admin UI:
  - **self-hosted:** `GOTRUE_HOOK_SEND_EMAIL_ENABLED=true`, `_URI=http://app:3001/api/auth/send-email` (internal address) and `_SECRETS=${SEND_EMAIL_HOOK_SECRET}` in `deploy/supabase/docker-compose.yml`;
  - **local CLI:** `supabase/config.toml` `[auth.hook.send_email]`;
  - **Supabase Cloud:** documented dashboard steps.
- **Secret and `.env`.**
  - `docker/init-env.mjs` generates `SEND_EMAIL_HOOK_SECRET` for new installs. Existing installs get it through the upgrade path (`.env.example`, MIGRATION.md, Ansible template).
  - `SMTP_*` drops out of `.env.example`. If GoTrue v2.197 still needs any `GOTRUE_SMTP_*` value to start with the hook on, set a harmless placeholder and say why in a comment.
- **Admin page status.** Admin › Email shows whether auth mail is connected. The app records the time of the last successful hook call; before any call, "not yet used". Missing secret or env is reported as "not connected" with a link to the docs.
- **Production.** Production keeps sending no mail until the owner configures SMTP. With SMTP unconfigured, auth mail fails loudly, which is no worse than today's empty `SMTP_*`.

### The scheduler

- **Polling job.** Add `{ path: '/api/cron/inbound-email', everySeconds: 10 }` to `JOBS`. The app decides whether a check is due, so changing the interval needs no scheduler restart.
- **IDLE watcher** (`src/lib/deploy/inbound-watcher.mjs`, plain ESM, started from `docker/scheduler.mjs` alongside the loop):
  - Every 60 s it fetches `GET /api/cron/inbound-email/watch-config` (Bearer CRON_SECRET), which returns `{mode, fetchMode, host, port, tls, username, password, folder, fingerprint}`.
  - It keeps one IDLE connection only while `mode = imap` and `fetchMode = idle`, and reconnects when the fingerprint or password changes.
  - On an `exists` event it POSTs `/api/cron/inbound-email?trigger=push`, debounced by 2 s.
  - It reconnects with backoff (5 s doubling to 5 min) and logs state changes, never the password.
  - The password travels over the internal network to a process that already holds CRON_SECRET, which is the same trust boundary.
- **`imapflow` must be resolvable from `docker/`** in the image. Check that the standalone output traces it into `node_modules`. If it doesn't, add it explicitly (Next file-tracing includes, or a Dockerfile copy step). Verify in the built image.
- **Connections.** In idle mode the host sees two connections at most: the watcher plus a fetch run.

### Admin page and actions

- **`/admin/email`:** both sections as sketched, plus the auth-mail status line. It follows the existing form conventions of `EmailConfigForm` and `InboundEmailForm`.
- **Server actions (admin-only):**
  - `saveIncomingMailSettings`, which takes the start choice when the fingerprint changes;
  - `testImapConnection(formValues)`, where a blank password means the stored one;
  - `checkMailboxNow()`, which runs the same fetch function with `trigger=manual`;
  - `getMailboxStatus()`.
- **SMTP save** writes the password to Vault.
- **Old Inbound Email page:** `/admin/inbound-email` redirects to `/admin/email`, and its navigation entry is removed.

### Code layout (suggested)

- **`src/lib/email/inbound/`:**
  - `imap-fetch.ts`: the run, with an injectable IMAP client interface;
  - `classify.ts` and `sender-auth.ts`: pure;
  - `to-payload.ts`: pure;
  - `mailbox-state.ts`;
  - `settings.ts`.
- **`src/lib/email/auth-hook.ts`** and `src/app/api/auth/send-email/route.ts`.
- **`src/app/api/cron/inbound-email/route.ts`** and `…/watch-config/route.ts`.
- **`src/lib/deploy/inbound-watcher.mjs`**, plus the `docker/scheduler.mjs` wiring.
- **`scripts/answerdesk/`:** the `email-refs` step.

## Testing

- **Unit tests:**
  - `classifyInbound`: one case per rule, plus normal mail and a real out-of-office.
  - `senderVerified`: pass, fail, missing, forged lower header, a different domain.
  - `toPayload`: text-only, HTML-only, attachments, missing Message-ID, encoded subjects.
  - **The fetch run against a fake IMAP client:**
    - start `now` and `since`;
    - off and on again reads the gap;
    - a fingerprint change asks for a new start;
    - a UIDVALIDITY change;
    - processed / skipped / failed filing and the 3-attempt rule;
    - the lease when busy;
    - crash between process and move;
    - the batch limit;
    - not due, and off.
  - **`processInboundEmail`:**
    - unverified agent mail gets customer rights;
    - verified agent mail gets agent rights;
    - `undefined` keeps today's behaviour;
    - header threading by our Message-ID and by `ticket_email_references`.
  - **Auth hook:** bad or missing signature returns 401; each action type renders the right link; an SMTP failure returns an error status.
  - **Watcher with a fake client:** reconnect, debounce, backoff, stop on mode change.
  - **Routes:** auth and triggers.
  - **Scheduler** `JOBS`.
- **DB tests:**
  - Migration 020: the mode backfill, the SMTP password moved to Vault, the auth templates seeded, re-runnable.
  - The lease is exclusive.
  - RLS on the new tables.
- **Importer step:** tested on a synthetic fixture, never on real rows.
- **Integration** (builder's call, recommended):
  - GreenMail or similar in Docker for IDLE, MOVE, folder creation and the delimiter.
  - A GoTrue hook round trip on the local Supabase CLI: request a password reset, check that the app sent it via Mailpit (54324) and that the link works.
- **E2E:** an Admin › Email smoke test for the mode switch, the start choice on first switch-on, and the password placeholder.

## Rollout

1. **Deploy** with migration 020. Production behaviour is unchanged: the inbound mode is `webhook` if inbound was on, `off` otherwise, and SMTP stays unconfigured.
2. **Turn on the hook config** (the env and compose changes above). Until SMTP is set, auth mail fails loudly instead of going nowhere. Production is SSO-only with autoconfirm, so this affects only the bootstrap account's password recovery.
3. **AnswerDesk takeover**, when the owner decides. Document it in MIGRATION.md:
   1. Run the `email-refs` import step.
   2. Configure and verify SMTP in Admin › Email. This lifts the "keep production SMTP unconfigured" rule, so it's the owner's call.
   3. Stop AnswerDesk from reading the mailbox, then note the date of the last mail AnswerDesk handled.
   4. Switch incoming to IMAP with "Unprocessed mail received since" that date, and run Test connection, then Check now.
4. **Release notes:** the Inbound Email page moved; IMAP mode; auth mail goes through Admin › Email; new `.env` value `SEND_EMAIL_HOOK_SECRET`; `SMTP_*` no longer used.

## Builder decisions (calls made in this design, not by the owner)

- The 3-attempt limit, the 50-per-run batch, the 2-minute lease, the 5-minute safety poll in instant mode, and the 30–3600 s interval range.
- **Support/Reply-To address:**
  - In IMAP mode it defaults to `imap_username` when that looks like an email address, otherwise to the SMTP sender address.
  - The field is shown with that default filled in, so it can be overridden.
  - In webhook mode it is required, as today.
- Folder names and their defaults.
- Threading by our own Message-IDs and a `ticket_email_references` table.
- **Matching AnswerDesk replies** by imported Message-IDs. Their subjects can't be used, because AnswerDesk numbers weren't kept.
- **What counts as a verified staff sender:** the topmost `Authentication-Results` with DMARC, DKIM or SPF passing for the From domain. "Customer rights" is defined as in *Staff rights*.
- Mail with `dmarc=fail` is skipped for everyone.
- **UIDVALIDITY change** → a "since" start at the last success minus one day.
- **Mode changes during a run:** the run stops without filing. A message that `processInboundEmail` accepted only because inbound was off must not be moved to Processed.
- **The webhook route** accepts mail only in `webhook` mode. In `imap` mode it answers 503, so mail can't arrive through two channels.
- **CSAT survey mail** carries no ticket Message-ID; replies to it aren't meant to thread.
- Moving the SMTP password to Vault, in the same change.
- The Send Email Hook as the way auth mail uses the admin's SMTP, with auth templates editable in Admin › Templates.
- The hook switched on by deploy config, not from the admin page. GoTrue can't be reconfigured from the app.

## Open questions for the owner

None left from the review. Answered by the owner: the mailbox is AnswerDesk's; the staff sender check as proposed; switching off and on reads all unprocessed mail; auth mail credentials come from the admin UI.
