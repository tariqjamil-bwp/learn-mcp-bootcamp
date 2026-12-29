// Stands in for "cloudflare:workers" when test/matrix.test.ts runs in Node.
// A tiny in-memory stand-in for a KV namespace (get, put, delete), enough for the settings cache.
const kvData = new Map<string, string>();
const SETTINGS_KV = {
  async get(key: string, type?: string) {
    const raw = kvData.get(key);
    return raw === undefined ? null : type === "json" ? JSON.parse(raw) : raw;
  },
  async put(key: string, value: string) { kvData.set(key, value); },
  async delete(key: string) { kvData.delete(key); },
  _keys: () => [...kvData.keys()],
};
export const env = {
  HYPERDRIVE: { connectionString: "postgres://shared (not real: the tests replace pg with PGlite)" },
  // A fake dedicated database for tests/tenancy: its own binding, its own connection string.
  HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise (not real: the tests replace pg with PGlite)" },
  HYPERDRIVE_BIG: { connectionString: "postgres://dedicated-big (not real: the tests replace pg with PGlite)" },
  SETTINGS_KV,
  // Search tests use the deterministic embedder, never the real model.
  EMBEDDER: "test",
};
export class DurableObject {}
export class RpcTarget {}
export class WorkerEntrypoint {}
export class WorkflowEntrypoint {}
