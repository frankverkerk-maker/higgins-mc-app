import { mergeConfig, type UserConfig } from "vitest/config";
import defaultConfig from "../vitest.config";

const config = mergeConfig(defaultConfig as UserConfig, {
  test: {
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
}) as UserConfig;
// mergeConfig concatenates arrays, so retain exactly this supported slice.
config.test!.include = [
  "tests/resilient-fetch.test.ts",
  "tests/mc-proxy-auth.test.ts",
  "tests/trpc-session-headers.test.ts",
  "tests/mc-proxy-superjson.test.ts",
  "tests/command-task-client.test.ts",
  "tests/command-task-status.test.tsx",
  "tests/mc-device-session.test.ts",
];
export default config;
