import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("..", import.meta.url)) } },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: [
      "tests/resilient-fetch.test.ts",
      "tests/mc-proxy-auth.test.ts",
      "tests/trpc-session-headers.test.ts",
      "tests/mc-proxy-superjson.test.ts",
      "tests/command-task-client.test.ts",
      "tests/command-task-status.test.tsx",
      "tests/mc-device-session.test.ts",
    ],
    pool: "forks",
    minWorkers: 1,
    maxWorkers: 1,
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
