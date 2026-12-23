// Calls the app's cron endpoints on a fixed schedule — the image's `scheduler`
// command (docker/scheduler.mjs). The same in both Supabase modes, unlike the
// pg_cron job in 001, which needed database-side settings nobody sets (004).

export const JOBS = [
  { path: '/api/cron/notifications', everySeconds: 60 },
  { path: '/api/cron/sla', everySeconds: 300 },
  // The check decides itself whether it is due (poll interval, safety poll); this is just the tick.
  { path: '/api/cron/inbound-email', everySeconds: 10 },
];

/**
 * @param {number} now ms
 * @param {Map<string, number>} lastRun ms of the last run, keyed by path
 */
export function dueJobs(now, lastRun, jobs = JOBS) {
  return jobs.filter((job) => now - (lastRun.get(job.path) ?? -Infinity) >= job.everySeconds * 1000);
}

/**
 * POST one job. Resolves to a log line, or null when there is nothing worth logging (a 200 whose
 * body says the job was skipped, e.g. the inbound mailbox check every 10 s when it is not due);
 * never throws. Errors and real runs are logged with the response body (cut to 300 characters).
 * @param {{ path: string }} job
 * @param {{ baseUrl: string, secret: string, fetchImpl?: typeof fetch }} options
 * @returns {Promise<string | null>}
 */
export async function runJob(job, { baseUrl, secret, fetchImpl = fetch }) {
  try {
    const res = await fetchImpl(`${baseUrl}${job.path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(55_000),
    });
    const text = (await res.text().catch(() => '')).trim();
    if (res.status === 200 && text) {
      try {
        if (JSON.parse(text)?.status === 'skipped') return null;
      } catch { /* not JSON: log it */ }
    }
    return `${job.path} -> HTTP ${res.status}${text ? ` ${text.slice(0, 300)}` : ''}`;
  } catch (err) {
    return `${job.path} failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}
