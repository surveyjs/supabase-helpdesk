# Mail preview: test email end to end on your machine

This is a local test stack plus a Playwright suite. Together they check the whole email path: incoming mail (IMAP polling and instant mode, and the webhook setting), outgoing notifications, and auto-replies. Everything runs against a real mail server ([GreenMail](https://greenmail-mail-test.github.io/greenmail/)), a real helpdesk container and your local dev Supabase. GreenMail keeps all mail in memory and never delivers it anywhere else, so no real address ever receives anything.

It is **not part of CI**. Use it before a release, or after changing anything in `src/lib/email` or `src/lib/actions/inbound-email.ts`.

## What's here

| Path | What it is |
|------|------------|
| `stack/compose.yaml` | The test stack: helpdesk `app`, `scheduler`, `proxy` (Caddy), `greenmail` (SMTP + IMAP) and `webmail` (Roundcube) |
| `.env.example` | Settings for the stack and the suite. Copy it to `.env.local`, which is git-ignored |
| `mail-preview.spec.ts` | The suite: one test per case, A–M (see below) |
| `env.ts`, `helpers.ts`, `ui.ts` | Settings, DB snapshot and restore, mail helpers, and Admin › Email page helpers |
| `../../playwright.mail-preview.config.ts` | Playwright config: one worker, no web server |

## 1. Prerequisites

- **Docker**, and the **local dev Supabase** running (`npx supabase start`, API on 54321).
  - It needs every migration applied (up to `021_inbound_mailbox`) and the seed data.
  - The suite uses these seeded users:
    - `admin@example.com` (password `Password123`)
    - `alice@example.com`
    - `agent.smith@example.com`
    - `blocked@test.com`
- **Dependencies installed:** `npm install` and `npx playwright install chromium`.

## 2. Build the image and start the stack

From the repo root:

```bash
docker build --build-arg HELPDESK_VERSION=mail-preview -t helpdesk:mail-preview .

cp tests/mail-preview/.env.example tests/mail-preview/.env.local
# Fill in SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY (from `npx supabase status`)
# and any long random CRON_SECRET.

docker compose -f tests/mail-preview/stack/compose.yaml --env-file tests/mail-preview/.env.local up -d
```

The app logs a schema check when it starts. If the database is missing a migration, the app does not start (`docker compose … logs app`).

Then open:

- **Helpdesk:** <http://localhost:22452>. Log in as `admin@example.com` / `Password123`.
- **Webmail:** <http://localhost:22480>. Log in as **any** address with **any** password to read and send mail as that address.

### Already running a preview from another compose project?

The suite works with any stack shaped like this one. In `.env.local`, set the ports you publish, plus `MAIL_PREVIEW_SCHEDULER_CONTAINER` (the scheduler's container name, which the instant-mode test reads logs from).

## 3. Run the suite

```bash
npx playwright test -c playwright.mail-preview.config.ts
```

It takes about 2 minutes. The tests run one at a time, because they all share the mailbox settings. To run a single case, use `-g "B:"`.

**Before the run**, the suite saves:

- the email settings, the `email_config` row and the mailbox state and failures;
- the Vault secrets `imap_password` and `smtp_password`;
- the notification queue.

It then configures Admin › Email through the UI:

- **Outgoing mail:** `greenmail:3025`, no login, sender `support@helpdesk.test`.
- **Incoming mail:** IMAP `greenmail:3143`, TLS off, user `support@helpdesk.test`.

**After the run**, it restores everything it saved and deletes every ticket it created. Every ticket title it creates contains `MAILPREV`, so a crashed run is cleaned up by the next one. It fails if anything differs from the saved state. Don't change Admin › Email by hand while it runs.

**Speed:** the suite doesn't wait for the poll interval. It triggers mail checks and notification sends through the cron endpoints, using `CRON_SECRET`. The instant-mode test (K) is the exception: it uses no trigger.

| Test | Checks |
|------|--------|
| A | Admin › Email: Test connection succeeds; a wrong host shows an error; the password is never shown; the status line updates |
| B | A customer's email opens a ticket, and the mail moves to `HelpDesk/Processed` |
| C | An attachment ends up on the ticket |
| D | An agent's reply reaches the customer (subject `[Ticket #id]`, Reply-To = support). The customer's email reply lands on the same ticket, with the quoted text removed |
| E | A reply without `[Ticket #id]` in the subject still threads, by In-Reply-To/References |
| F | An email reply reopens a closed ticket |
| G | An unknown sender gets the "please register" auto-reply and no ticket |
| H | A blocked user gets the blocked auto-reply and no ticket |
| I | Mail from an agent's address does not post on a customer's ticket and opens the agent's own ticket instead; the agent's reply to that ticket is posted |
| J | Mail sent while incoming mail is Off is read after switching back on, with no start question |
| K | Instant mode creates the ticket within about 20 s, with no trigger |
| L | A new mailbox asks where to start; "since" reads earlier mail |
| M | Webhook mode shows the URL and Bearer text, requires Reply-To, and stops mailbox checks |

## 4. Test by hand

With the stack running, configure Admin › Email with the values above, using any IMAP password. Then use the webmail as a customer:

1. Log in as `alice@example.com` and write to `support@helpdesk.test`.
2. Answer the ticket in the helpdesk.
3. Reply to the notification from Alice's webmail.

Log in to webmail as `support@helpdesk.test` to see the `HelpDesk/Processed` and `HelpDesk/Skipped` folders.

## Troubleshooting

- **Logs:** `docker compose -f tests/mail-preview/stack/compose.yaml logs -f app scheduler`. Lines tagged `[inbound-email]` and `[scheduler]` show each check.
- **Empty all mailboxes:** `docker compose -f tests/mail-preview/stack/compose.yaml restart greenmail`. After that, choose "from now on" again in Admin › Email.
- **Instant mode looks slow right after you switch it on:** the scheduler re-reads the settings once a minute.
- **Auto-reply tests fail on repeated manual runs:** auto-replies are limited to 3 per address per hour. The suite clears its own auto-reply log rows, but hand-made ones count too.
- **Stop the stack:** `docker compose -f tests/mail-preview/stack/compose.yaml down`.
