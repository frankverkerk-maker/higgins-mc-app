import { mergeConfig, type UserConfig } from "vitest/config";
import defaultConfig from "./vitest.config";

const config = mergeConfig(defaultConfig as UserConfig, {}) as UserConfig;
// mergeConfig concatenates arrays: assign selection explicitly, never run the full suite here.
config.test!.include = ["tests/command-task-client.test.ts", "tests/command-task-status.test.tsx", "tests/mc-device-session.test.ts"];
export default config;
