// CLI-only config: used by `npx auth@latest generate` to produce the D1 schema.
// It is NOT imported by src/. The real per-request auth setup comes later.
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { D1Dialect } from "kysely-d1";
import { DatabaseSync } from "node:sqlite";

// The CLI introspects the database to work out which tables are missing, so a
// bare `{}` is not enough. This throwaway in-memory SQLite mimics the small part
// of the D1 API that kysely-d1 uses (prepare, bind, all).
const mem = new DatabaseSync(":memory:");
const fakeD1 = {
  prepare(sql: string) {
    let params: never[] = [];
    const stmt = {
      bind(...p: never[]) {
        params = p;
        return stmt;
      },
      async all() {
        const q = mem.prepare(sql);
        const results = q.columns().length > 0 ? q.all(...params) : [];
        const info = q.columns().length > 0 ? { changes: 0 } : q.run(...params);
        return {
          results,
          meta: { changes: Number(info.changes), last_row_id: null },
        };
      },
    };
    return stmt;
  },
};

export const auth = betterAuth({
  database: {
    dialect: new D1Dialect({ database: fakeD1 as never }),
    type: "sqlite",
  },
  baseURL: "https://example.com",
  secret: "schema-generation-only-not-a-real-secret-0000000000",
  plugins: [
    organization(),
    jwt({ disableSettingJwtHeader: true }),
    mcp({ loginPage: "/sign-in", resource: "https://example.com/mcp" }),
    cimd({
      // Stub: schema generation never fetches client metadata documents.
      fetchClientMetadataResource: async () => {
        throw new Error("not used for schema generation");
      },
      metadataProfile: "mcp-2026-07-28",
    }),
  ],
});
