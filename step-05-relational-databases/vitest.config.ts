import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime (workerd), using this step's wrangler config.
export default defineConfig({
  plugins: [cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // A throwaway secret just for tests, so they run on a fresh clone with no .dev.vars.
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0000",
          // Never a real database: the tests replace src/db.ts with a fake.
          DATABASE_URL: "postgresql://test:test@localhost/test",
        },
      },
    })],
});
