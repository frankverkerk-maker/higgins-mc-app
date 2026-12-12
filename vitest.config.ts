import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// The default suite is fixture-only: no env files, providers, DB or app server.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url).href) } },
  // Vite 5's type/runtime only knows a directory; newer Vite accepts false.
  // The pre-hook below maps false to a non-directory on this Linux runner so
  // Vite 5 cannot silently fall back to loading the project-root .env files.
  // @ts-expect-error Vite 5 compatibility for the explicit disable-env policy
  envDir: false,
  plugins: [{
    name: "hermetic-no-env-files-vite5",
    enforce: "pre",
    config(config) {
      if ((config.envDir as unknown) === false) config.envDir = "/dev/null";
    },
  }],
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    setupFiles: ["./tests/deny-external.setup.ts"],
    pool: "forks",
    poolOptions: { forks: { minForks: 1, maxForks: 1 } },
    minWorkers: 1,
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 5_000,
    hookTimeout: 5_000,
    teardownTimeout: 5_000,
  },
});
