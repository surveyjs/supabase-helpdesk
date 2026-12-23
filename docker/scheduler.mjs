// `scheduler` command: calls the app's cron endpoints (src/lib/deploy/scheduler.mjs).
import { JOBS, dueJobs, runJob } from './lib/scheduler.mjs';
import { imapConnect, startInboundWatcher } from './lib/inbound-watcher.mjs';

const baseUrl = (process.env.APP_INTERNAL_URL ?? 'http://app:3001').replace(/\/+$/, '');
const secret = process.env.CRON_SECRET;
if (!secret) {
  console.error('[scheduler] CRON_SECRET is required');
  process.exit(1);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

console.log(`[scheduler] ${baseUrl}: ${JOBS.map((j) => `${j.path} every ${j.everySeconds}s`).join(', ')}`);
startInboundWatcher({ baseUrl, secret, connect: imapConnect });
const lastRun = new Map();
for (;;) {
  const now = Date.now();
  // Jobs run one after another (each awaited, up to its 55 s timeout), never in parallel.
  for (const job of dueJobs(now, lastRun)) {
    lastRun.set(job.path, now);
    const line = await runJob(job, { baseUrl, secret });
    if (line) console.log(`[scheduler] ${line}`); // skipped ticks (not due, off, busy) stay quiet
  }
  await sleep(10_000);
}
