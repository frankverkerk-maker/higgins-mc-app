import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const exec = promisify(execFile);

describe("Command home: real ReactDOM Dashboard + tRPC React Query + real createTRPCClient", () => {
  it("isolates public daily reads from private session failures in NL/DE/EN at 320/390/430px", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "command-home-browser-"));
    const adapter = path.resolve("tests/helpers/command-home-browser-boundaries.tsx");
    const boundaries = new Set([
      "react-native", "@react-native-async-storage/async-storage", "expo-secure-store",
      "expo-router", "expo-linking", "expo-haptics", "expo-image", "react-native-reanimated",
      "react-native-safe-area-context", "nativewind",
    ]);
    try {
      const bundle = path.join(directory, "fixture.js");
      await build({
        entryPoints: ["tests/helpers/command-home-browser-entry.tsx"], outfile: bundle,
        bundle: true, platform: "browser", format: "iife", jsx: "automatic", logLevel: "silent",
        loader: { ".png": "dataurl" },
        define: { "process.env": "{}", "process.env.NODE_ENV": '"test"',
          "process.env.EXPO_PUBLIC_API_BASE_URL": '"https://command-home.invalid"',
          "__DEV__": "false" },
        plugins: [{ name: "command-home-external-boundaries-only", setup(api) {
          api.onResolve({ filter: /.*/ }, args => boundaries.has(args.path) ? { path: adapter } : undefined);
          // default Reanimated export is only an external animation primitive.
          api.onResolve({ filter: /^react-native-reanimated$/ }, () => ({ path: adapter }));
        } }],
      });
      const result = await exec("python3", ["tests/helpers/command-home-browser-checks.py", bundle], {
        timeout: 110_000, maxBuffer: 1024 * 1024,
      });
      const summary = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
      expect(summary.count).toBe(188);
      expect(summary.scenarios).toBe(47);
      expect(summary.languages).toEqual(["nl", "de", "en"]);
      expect(summary.widths).toEqual([320, 390, 430]);
      expect(summary.network).toEqual({ documents: 47, health: 47, public_operations: 56,
        private_operations: 18, rpc_requests: 65, blocked: 0, external: 0, mutations: 0 });
      expect(summary.page_errors).toEqual([]);
      expect(summary.overflows).toEqual([]);
      expect(summary.effects).toEqual([]);
      expect(summary.authless_private_http).toBe(0);
      expect(summary.physical_safari_iphone).toBe("NOT_PASS");
      console.log(`Command-home isolated Chromium: ${summary.count} checks / ${summary.scenarios} scenarios; real hooks/transport; private authless HTTP: 0; effects: 0`);
      console.log(`COMMAND_HOME_BROWSER_SUMMARY ${JSON.stringify(summary)}`);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 120_000);
});
