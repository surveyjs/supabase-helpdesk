/**
 * A stand-in for a supabase-js client in unit tests. `from(table)` returns a
 * query chain that accepts any method (select, eq, insert, delete, single, …)
 * and records it; awaiting the chain asks `respond` for the result.
 */
export type FakeQuery = { table: string; ops: { name: string; args: unknown[] }[] };
export type FakeResult = { data?: unknown; error?: unknown; count?: number | null };

export function fakeSupabase(respond: (query: FakeQuery) => FakeResult = () => ({})) {
  const queries: FakeQuery[] = [];
  const client = {
    from(table: string) {
      const query: FakeQuery = { table, ops: [] };
      queries.push(query);
      const chain: object = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === 'then') {
              return (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
                Promise.resolve()
                  .then(() => ({ data: null, error: null, count: null, ...respond(query) }))
                  .then(onFulfilled, onRejected);
            }
            return (...args: unknown[]) => {
              query.ops.push({ name: String(prop), args });
              return chain;
            };
          },
        },
      );
      return chain;
    },
  };
  return { client, queries };
}

/** The arguments of the first `name` call in a query, if any. */
export function opArgs(query: FakeQuery, name: string): unknown[] | undefined {
  return query.ops.find((op) => op.name === name)?.args;
}

/** Whether the query filtered `column` with `eq` to `value`. */
export function hasEq(query: FakeQuery, column: string, value?: unknown): boolean {
  return query.ops.some(
    (op) => op.name === 'eq' && op.args[0] === column && (value === undefined || op.args[1] === value),
  );
}
