// Settings of the mail-preview suite. Each value comes from the environment, then from
// tests/mail-preview/.env.local (git-ignored; MAIL_PREVIEW_ENV names another file), then from
// the default, which matches tests/mail-preview/stack/compose.yaml. See README.md.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import dotenv from 'dotenv';

const ENV_FILE = resolve(process.env.MAIL_PREVIEW_ENV ?? 'tests/mail-preview/.env.local');
const fileEnv: Record<string, string> = existsSync(ENV_FILE) ? dotenv.parse(readFileSync(ENV_FILE)) : {};

function value(name: string, fallback?: string): string {
  const v = process.env[name] ?? fileEnv[name] ?? fallback;
  if (!v) throw new Error(`${name} is not set: put it in ${ENV_FILE} or the environment (see tests/mail-preview/README.md)`);
  return v;
}

/** A secret, read only when needed, so loading the config never fails on a missing key. */
export const secret = (name: 'SUPABASE_SERVICE_ROLE_KEY' | 'CRON_SECRET'): string => value(name);

export const APP_URL = value('MAIL_PREVIEW_URL', `http://localhost:${value('PREVIEW_PORT', '22452')}`);
export const SUPABASE_URL = value('MAIL_PREVIEW_SUPABASE_URL', 'http://127.0.0.1:54321');
export const SCHEDULER_CONTAINER = value('MAIL_PREVIEW_SCHEDULER_CONTAINER', 'helpdesk-mail-preview-scheduler-1');
export const SMTP_PORT = Number(value('GREENMAIL_SMTP_PORT', '23025'));
export const IMAP_PORT = Number(value('GREENMAIL_IMAP_PORT', '23143'));
