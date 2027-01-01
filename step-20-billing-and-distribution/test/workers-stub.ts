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
// In-memory stand-in for a Durable Object's storage (get, put, delete, alarm).
class FakeStorage {
  private data = new Map<string, unknown>();
  alarmAt: number | null = null;
  async get(key: string) { return structuredClone(this.data.get(key)); }
  async put(key: string, value: unknown) { this.data.set(key, structuredClone(value)); }
  async delete(key: string) { return this.data.delete(key); }
  async setAlarm(at: number) { this.alarmAt = at; }
  async deleteAlarm() { this.alarmAt = null; }
}
// A tiny stand-in for the USER_STATE namespace: one real UserState per name, kept in memory.
// The class is imported when first used, because src/user-state.ts itself imports this file.
const userStates = new Map<string, { storage: FakeStorage; instance: Promise<Record<string, (...a: unknown[]) => unknown>> }>();
function userState(name: string) {
  let entry = userStates.get(name);
  if (!entry) {
    const storage = new FakeStorage();
    const instance = import("../src/user-state").then(({ UserState }) => new UserState({ storage } as never, {} as never) as never);
    entry = { storage, instance };
    userStates.set(name, entry);
  }
  return entry;
}
const USER_STATE = {
  idFromName: (name: string) => name,
  get: (name: string) => new Proxy({}, { get: (_t, method: string) => async (...args: unknown[]) => { const inst = await userState(name).instance; return inst[method]!(...args); } }),
  // Test helpers (not part of Cloudflare's API).
  _names: () => [...userStates.keys()],
  _storage: (name: string) => userState(name).storage,
  _reset: () => userStates.clear(),
};
// A stand-in for the ORDER_IMPORTS queue (step 12): remembers what was sent, and can be told to fail.
const sentToQueue: unknown[] = [];
const ORDER_IMPORTS = {
  failNext: false,
  async sendBatch(messages: unknown[]) {
    if (ORDER_IMPORTS.failNext) { ORDER_IMPORTS.failNext = false; throw new Error("queue is down"); }
    sentToQueue.push(...messages);
  },
  // Test helpers (not part of Cloudflare's API).
  _sent: () => sentToQueue as { body: any; contentType: string }[],
  _reset: () => { sentToQueue.length = 0; ORDER_IMPORTS.failNext = false; },
};
// A stand-in for the ORDER_EVENTS queue (step 15): remembers each "events are waiting" message.
const sentEvents: unknown[] = [];
const ORDER_EVENTS = {
  failNext: false,
  async send(message: unknown) {
    if (ORDER_EVENTS.failNext) { ORDER_EVENTS.failNext = false; throw new Error("queue is down"); }
    sentEvents.push(message);
  },
  // Test helpers (not part of Cloudflare's API).
  _sent: () => sentEvents as { envelope: { orgId: string; userId: string; requestId: string } }[],
  _reset: () => { sentEvents.length = 0; ORDER_EVENTS.failNext = false; },
};
// A stand-in for the REPORT_WORKFLOW binding (step 13): remembers each run's params and the events sent to it.
type FakeRun = { params: unknown; events: { type: string; payload: unknown }[]; status: string };
const reportRuns = new Map<string, FakeRun>();
const REPORT_WORKFLOW = {
  failNext: false,
  async create(options: { id: string; params: unknown }) {
    if (REPORT_WORKFLOW.failNext) { REPORT_WORKFLOW.failNext = false; throw new Error("workflows are down"); }
    if (reportRuns.has(options.id)) throw new Error("instance.already_exists");
    reportRuns.set(options.id, { params: options.params, events: [], status: "queued" });
    return { id: options.id };
  },
  async get(id: string) {
    const run = reportRuns.get(id);
    if (!run) throw new Error("instance.not_found");
    return {
      id,
      status: async () => ({ status: run.status }),
      sendEvent: async (event: { type: string; payload: unknown }) => {
        if (run.status === "complete" || run.status === "terminated") throw new Error("instance.not_running");
        run.events.push(event);
      },
      // Step 14: a cancelled task ends its run. Cloudflare refuses to end a run that is already over.
      terminate: async () => {
        if (run.status === "complete" || run.status === "terminated") throw new Error("instance.not_running");
        run.status = "terminated";
      },
    };
  },
  // Test helpers (not part of Cloudflare's API).
  _runs: () => reportRuns,
  _reset: () => { reportRuns.clear(); REPORT_WORKFLOW.failNext = false; },
};
// Step 17: a stand-in for tracing. It runs the callback and remembers the span's name and labels, so a test can check
// that no customer data ends up in a trace.
export type FakeSpan = { name: string; labels: Record<string, unknown> };
const recorded: FakeSpan[] = [];
export const tracing = {
  enterSpan<T>(name: string, fn: (span: { setAttribute(key: string, value: unknown): void }) => T): T {
    const span: FakeSpan = { name, labels: {} };
    recorded.push(span);
    return fn({ setAttribute: (key, value) => { span.labels[key] = value; } });
  },
  // Test helpers (not part of Cloudflare's API).
  _spans: () => recorded,
  _reset: () => { recorded.length = 0; },
};
export const env = {
  // Step 16: a throwaway confirmation key, and scopes off (the scope tests call scopeProblem directly).
  CONFIRM_SECRET: "test-only-confirm-secret-0123456789abcdef",
  SCOPES_ENFORCED: "false",
  BILLING_ENFORCED: "false", // step 20: the plan check is off unless a test turns it on (test/billing-gate.test.ts)
  USER_STATE,
  ORDER_IMPORTS,
  ORDER_EVENTS,
  REPORT_WORKFLOW,
  HYPERDRIVE: { connectionString: "postgres://shared (not real: the tests replace pg with PGlite)" },
  // A fake dedicated database for tests/tenancy: its own binding, its own connection string.
  HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise (not real: the tests replace pg with PGlite)" },
  HYPERDRIVE_BIG: { connectionString: "postgres://dedicated-big (not real: the tests replace pg with PGlite)" },
  SETTINGS_KV,
  // Search tests use the deterministic embedder, never the real model.
  EMBEDDER: "test",
};
// A Durable Object base class that keeps what Cloudflare would give it: its ctx (storage, alarm) and env.
export class DurableObject {
  constructor(public ctx: unknown, public env: unknown) {}
}
export class RpcTarget {}
export class WorkerEntrypoint {}
export class WorkflowEntrypoint {}
