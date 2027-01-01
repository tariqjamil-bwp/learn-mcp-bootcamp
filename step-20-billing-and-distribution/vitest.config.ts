import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        // Most tests run inside the Workers runtime (workerd), using this step's wrangler config.
        plugins: [cloudflareTest({
          wrangler: { configPath: "./wrangler.jsonc" },
          // The AI binding only exists remotely. Without this, every test run would try to open a
          // session with Cloudflare (needs a login and the network). Tests use the test embedder instead.
          remoteBindings: false,
          // A throwaway secret just for tests, so they run on a fresh clone with no .dev.vars.
          miniflare: {
            bindings: {
              BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0000",
              // Never a real database: the tests replace src/db.ts with a fake.
              DATABASE_URL: "postgresql://test:test@localhost/test",
              // Search tests use the deterministic embedder, never the real model (src/embed-core.ts).
              EMBEDDER: "test",
              // Step 16: a throwaway confirmation key (32 bytes or more), and scopes off for the old tests (tests/security-16 turn them on).
              CONFIRM_SECRET: "test-only-confirm-secret-0123456789abcdef",
              SCOPES_ENFORCED: "false",
              // Step 20: the plan check is off for the old tests (test/billing*.test.ts turn it on), and Stripe gets throwaway TEST keys.
              BILLING_ENFORCED: "false",
              STRIPE_SECRET_KEY: "sk_test_0000000000000000",
              STRIPE_WEBHOOK_SECRET: "whsec_test_secret_for_tests_only",
            },
          },
        })],
        test: { name: "worker", include: ["test/**/*.test.ts", "tests/tenancy/access.test.ts", "tests/integration/*.test.ts"], exclude: ["test/spans.test.ts", "test/matrix.test.ts", "test/search.test.ts", "test/policy-admin.test.ts", "test/vector-index.test.ts", "test/imports.test.ts", "test/reports.test.ts", "test/tasks.test.ts", "test/events.test.ts", "test/release.test.ts", "test/billing-cancel.test.ts"] },
      },
      {
        // The data matrix needs a real Postgres (PGlite), which can't start inside workerd,
        // so this one file runs in Node. The Workers-only module is replaced by a small stub.
        resolve: { alias: { "cloudflare:workers": new URL("./test/workers-stub.ts", import.meta.url).pathname } },
        test: {
          name: "matrix",
          environment: "node",
          include: ["test/spans.test.ts", "test/matrix.test.ts", "test/search.test.ts", "test/policy-admin.test.ts", "test/vector-index.test.ts", "test/imports.test.ts", "test/reports.test.ts", "test/tasks.test.ts", "test/events.test.ts", "test/release.test.ts", "test/billing-cancel.test.ts", "tests/tenancy/data.test.ts"],
          server: { deps: { inline: ["agents"] } },
        },
      },
    ],
  },
});
