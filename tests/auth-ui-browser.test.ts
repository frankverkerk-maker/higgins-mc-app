import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
const exec = promisify(execFile);

describe("auth/UI real React + isolated Chromium interactions", () => {
  it("runs logout, account, callback, onboarding, language and voice regressions without HTTP or providers", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "auth-ui-browser-"));
    const adapter = path.resolve("tests/helpers/auth-ui-browser-adapters.tsx");
    const boundaries = new Set([
      "react-native", "@react-native-async-storage/async-storage", "expo-secure-store", "expo-router", "expo-linking", "expo-haptics", "expo-document-picker", "expo-file-system/legacy", "expo-audio", "expo-image", "react-native-reanimated", "react-native-safe-area-context", "@tanstack/react-query",
      "@/components/screen-container", "@/components/app-background", "@/components/voice-waveform", "@/components/siri-shortcuts-settings", "@/components/themed-view", "@/lib/command-task-runtime", "@/lib/trpc", "@/constants/oauth", "@/lib/team-feed",
    ]);
    try {
      const bundle = path.join(directory, "fixture.js");
      await build({
        entryPoints: ["tests/helpers/auth-ui-browser-entry.tsx"], outfile: bundle, bundle: true, platform: "browser", format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"test"' }, loader: { ".png": "dataurl" },
        plugins: [{ name: "auth-ui-effect-boundaries", setup(api) { api.onResolve({ filter: /.*/ }, args => boundaries.has(args.path) ? { path: adapter } : undefined); } }],
      });
      const result = await exec("python3", ["tests/helpers/auth-ui-browser-checks.py", bundle], { timeout: 45_000, maxBuffer: 512 * 1024 });
      const summary = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
      expect(summary.count).toBeGreaterThanOrEqual(12);
      expect(summary.network_attempts).toBe(0);
      expect(summary.page_errors).toEqual([]);
      console.log(`Auth/UI isolated browser checks: ${summary.count}; HTTP/provider/device effects: 0`);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 55_000);
});
