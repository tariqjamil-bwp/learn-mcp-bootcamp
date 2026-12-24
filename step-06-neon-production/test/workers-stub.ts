// Stands in for "cloudflare:workers" when test/matrix.test.ts runs in Node.
export const env = { HYPERDRIVE: { connectionString: "not used: the matrix replaces pg with PGlite" } };
export class DurableObject {}
export class RpcTarget {}
export class WorkerEntrypoint {}
export class WorkflowEntrypoint {}
