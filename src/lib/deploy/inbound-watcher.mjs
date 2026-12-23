// IDLE watcher for the built-in mailbox, run by the image's `scheduler` command
// (docker/scheduler.mjs). Holds one IMAP connection open while the admin chose
// "idle" fetch mode, and nudges /api/cron/inbound-email?trigger=push when mail
// arrives, and once after every (re)connect so mail that arrived meanwhile is read at
// once. The 10 s scheduler job stays the safety net, so this only has to be
// best-effort: it never throws, and logs state changes only (never the password).

export const WATCH = {
  configEveryMs: 60_000, debounceMs: 2_000, backoffStartMs: 5_000, backoffMaxMs: 300_000,
  // A connection must stay up this long before the backoff starts again at backoffStartMs.
  stableMs: 60_000,
  // A push answered { status: 'skipped', reason: 'busy' } (a check was already running) is repeated.
  busyRetryMs: 5_000, busyRetries: 2,
};

/** '/'-separated folder path → the server's hierarchy delimiter. Same as toServerPath in src/lib/email/inbound/imap-client.ts. */
export function toServerPath(path, delimiter) {
  return delimiter === '/' ? path : path.split('/').join(delimiter);
}

/** TLS options as in tlsOptions() of src/lib/email/inbound/imap-client.ts: STARTTLS is required off 993. */
function tlsOptions(config) {
  if (!config.tls) return { secure: false, doSTARTTLS: false };
  if (config.port === 993) return { secure: true };
  return { secure: false, doSTARTTLS: true };
}

/** Default connect: imapflow, the read folder opened; it IDLEs by itself while nothing else is running. */
export async function imapConnect(config) {
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    ...tlsOptions(config),
    auth: { user: config.username, pass: config.password },
    logger: false,
    // imapflow waits 15 s of quiet before IDLE by default; mail arriving in that gap would not be pushed.
    autoIdleDelay: 1000,
  });
  // imapflow emits 'error' on socket problems; without a listener that would crash the process.
  client.on('error', () => {});
  await client.connect();
  try {
    const boxes = await client.list();
    const delimiter = boxes.find((b) => b.delimiter)?.delimiter ?? '/';
    await client.mailboxOpen(toServerPath(config.folder, delimiter));
  } catch (err) {
    try { await client.logout(); } catch { /* already gone */ }
    throw err;
  }
  return {
    on: (event, cb) => { client.on(event, cb); },
    close: async () => {
      try { await client.logout(); } catch { try { client.close(); } catch { /* already gone */ } }
    },
  };
}

const errText = (err, secret) => {
  const text = err instanceof Error ? err.message : String(err);
  return secret ? text.split(secret).join('***') : text;
};

export function startInboundWatcher({
  baseUrl, secret, fetchImpl = fetch, connect = imapConnect, log = console.log, timers = globalThis,
}) {
  const auth = { Authorization: `Bearer ${secret}` };
  let stopped = false;
  let conn = null;
  let connGen = 0;            // identifies the current connection so stale events are ignored
  let fingerprint = null;     // fingerprint of the connection we hold (or are connecting)
  let password = '';
  let backoff = WATCH.backoffStartMs;
  let retryTimer = null, debounceTimer = null, configTimer = null, busyTimer = null, stableTimer = null;
  let chain = Promise.resolve();

  const clear = (t) => { if (t) timers.clearTimeout(t); };

  async function closeConn() {
    const c = conn;
    conn = null; connGen++; fingerprint = null;
    clear(debounceTimer); debounceTimer = null;
    clear(busyTimer); busyTimer = null;
    clear(stableTimer); stableTimer = null;
    if (c) { try { await c.close(); } catch { /* ignore */ } }
  }

  /** Asks the app for a check; repeats it (busyRetries times) while another check holds the lease. */
  async function push(attempt = 0) {
    try {
      const res = await fetchImpl(`${baseUrl}/api/cron/inbound-email?trigger=push`, { method: 'POST', headers: auth });
      if (!res.ok) { log(`[inbound-watcher] push -> HTTP ${res.status}`); return; }
      let body = null;
      try { body = await res.json(); } catch { /* not JSON: nothing to read */ }
      if (body?.status === 'skipped' && body?.reason === 'busy' && attempt < WATCH.busyRetries && !stopped) {
        clear(busyTimer);
        busyTimer = timers.setTimeout(() => { busyTimer = null; void push(attempt + 1); }, WATCH.busyRetryMs);
      }
    } catch (err) {
      log(`[inbound-watcher] push failed: ${errText(err, password)}`);
    }
  }

  /** Trailing debounce: every call restarts the window; a newer push replaces a pending busy retry. */
  function schedulePush(delay) {
    clear(debounceTimer);
    debounceTimer = timers.setTimeout(() => {
      debounceTimer = null;
      clear(busyTimer); busyTimer = null;
      void push();
    }, delay);
  }

  function scheduleRetry() {
    if (stopped || retryTimer) return;
    const wait = backoff;
    backoff = Math.min(backoff * 2, WATCH.backoffMaxMs);
    log(`[inbound-watcher] reconnecting in ${wait / 1000}s`);
    retryTimer = timers.setTimeout(() => { retryTimer = null; enqueue(); }, wait);
  }

  async function fetchConfig() {
    const res = await fetchImpl(`${baseUrl}/api/cron/inbound-email/watch-config`, { headers: auth });
    if (!res.ok) throw new Error(`watch-config HTTP ${res.status}`);
    return res.json();
  }

  async function reconcile() {
    if (stopped) return;
    let config;
    try {
      config = await fetchConfig();
    } catch (err) {
      log(`[inbound-watcher] config fetch failed: ${errText(err)}`);
      return;
    }
    if (stopped) return;
    if (!config?.active) {
      if (conn || fingerprint) log('[inbound-watcher] idle mode off, disconnecting');
      clear(retryTimer); retryTimer = null; backoff = WATCH.backoffStartMs;
      await closeConn();
      return;
    }
    if (conn && fingerprint === config.fingerprint) return;       // healthy and unchanged
    if (!conn && retryTimer && fingerprint === config.fingerprint) return; // waiting out a backoff
    if (conn) { log('[inbound-watcher] mailbox settings changed, reconnecting'); await closeConn(); }
    clear(retryTimer); retryTimer = null;

    password = config.password ?? '';
    const gen = ++connGen;
    fingerprint = config.fingerprint;
    try {
      const c = await connect(config);
      if (stopped || gen !== connGen) { try { await c.close(); } catch { /* ignore */ } return; }
      conn = c;
      const lost = (what) => (err) => {
        if (gen !== connGen) return;
        log(`[inbound-watcher] connection ${what}${err ? `: ${errText(err, password)}` : ''}`);
        const old = conn;
        conn = null; connGen++;
        clear(debounceTimer); debounceTimer = null;
        clear(stableTimer); stableTimer = null;
        if (old) old.close().catch(() => {});
        scheduleRetry();
      };
      c.on('exists', () => {
        if (gen !== connGen) return;
        schedulePush(WATCH.debounceMs);
      });
      c.on('close', lost('closed'));
      c.on('error', lost('error'));
      // Only a connection that stays up resets the backoff (a server that drops every
      // connection at once must not be hammered every 5 s).
      clear(stableTimer);
      stableTimer = timers.setTimeout(() => {
        stableTimer = null;
        if (gen === connGen) backoff = WATCH.backoffStartMs;
      }, WATCH.stableMs);
      log('[inbound-watcher] connected, waiting for mail');
      // Mail that arrived while switched off or reconnecting raised no event: check once now.
      schedulePush(0);
    } catch (err) {
      if (gen !== connGen) return;
      log(`[inbound-watcher] connect failed: ${errText(err, password)}`);
      scheduleRetry();
    }
  }

  // Serialize reconcile runs so timers and config polls never overlap.
  function enqueue() {
    chain = chain.then(reconcile).catch((err) => log(`[inbound-watcher] error: ${errText(err, password)}`));
    return chain;
  }

  enqueue();
  configTimer = timers.setInterval(enqueue, WATCH.configEveryMs);

  return {
    async stop() {
      stopped = true;
      clear(retryTimer); retryTimer = null;
      timers.clearInterval(configTimer);
      await chain.catch(() => {});
      await closeConn();
    },
  };
}
