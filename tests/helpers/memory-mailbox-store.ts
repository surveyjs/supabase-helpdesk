import type { MailboxState, MailboxStateStore } from '@/lib/email/inbound/mailbox-state';

export type MemoryMailboxStore = MailboxStateStore & {
  state: MailboxState;
  /** `${uidValidity}:${uid}` → attempts */
  failureRows: Map<string, number>;
  leaseOwner: string | null;
};

/** In-memory MailboxStateStore for tests; same semantics as supabaseMailboxStore. */
export function memoryMailboxStore(init: Partial<MailboxState> = {}): MemoryMailboxStore {
  const store: MemoryMailboxStore = {
    state: {
      fingerprint: null, uidValidity: null, nextUid: null,
      startMode: 'now', startSince: null,
      lastCheckAt: null, lastSuccessAt: null, lastError: null, lastNewCount: null,
      ...init,
    },
    failureRows: new Map(),
    leaseOwner: null,

    async read() {
      return { ...store.state };
    },
    async tryLease(owner) {
      if (store.leaseOwner !== null && store.leaseOwner !== owner) return false;
      store.leaseOwner = owner;
      return true;
    },
    async releaseLease(owner) {
      if (store.leaseOwner === owner) store.leaseOwner = null;
    },
    async setStart(fingerprint, startMode, startSince) {
      store.state = { ...store.state, fingerprint, startMode, startSince, uidValidity: null, nextUid: null };
      store.failureRows.clear();
    },
    async setPosition(fingerprint, uidValidity, nextUid) {
      if (store.state.fingerprint !== fingerprint) return false;
      store.state = { ...store.state, uidValidity, nextUid };
      return true;
    },
    async recordCheck(r) {
      store.state = {
        ...store.state,
        lastCheckAt: r.at,
        lastError: r.error,
        lastNewCount: r.newCount,
        ...(r.ok ? { lastSuccessAt: r.at } : {}),
      };
    },
    async failures(uidValidity) {
      const out = new Map<number, number>();
      for (const [key, attempts] of store.failureRows) {
        const [v, uid] = key.split(':').map(Number);
        if (v === uidValidity) out.set(uid, attempts);
      }
      return out;
    },
    async recordFailure(fingerprint, uidValidity, uid) {
      if (store.state.fingerprint !== fingerprint) return null;
      const key = `${uidValidity}:${uid}`;
      const attempts = (store.failureRows.get(key) ?? 0) + 1;
      store.failureRows.set(key, attempts);
      return attempts;
    },
    async clearFailure(uidValidity, uid) {
      store.failureRows.delete(`${uidValidity}:${uid}`);
    },
    async dropFailuresExcept(uidValidity) {
      for (const key of [...store.failureRows.keys()]) {
        if (Number(key.split(':')[0]) !== uidValidity) store.failureRows.delete(key);
      }
    },
  };
  return store;
}
