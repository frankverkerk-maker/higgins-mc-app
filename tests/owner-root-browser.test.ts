import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { describe, it, expect } from "vitest";
const exec = promisify(execFile);
describe("actual root boot and owner query-observer replacement", () => {
  it("survives failed name storage and replaces A observers on B and A again", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "higgins-owner-root-"));
    const adapter = path.resolve("tests/helpers/owner-root-browser-boundaries.tsx");
    const boundaries = new Set(["react-native", "@react-native-async-storage/async-storage", "expo-secure-store", "expo-router", "expo-linking", "expo-haptics", "expo-image", "expo-constants", "expo-linear-gradient", "react-native-reanimated", "react-native-safe-area-context", "nativewind", "react-native-gesture-handler", "expo-status-bar", "expo-notifications", "expo-device", "react-native-siri-shortcut", "@/app/onboarding", "@/lib/_core/manus-runtime"]);
    try {
      const bundle = path.join(directory, "fixture.js");
      // Optional red-proof loads the actual baseline root only into esbuild memory.
      // It never restores or writes older product files into the working tree.
      const oldRoot = process.env.HIGGINS_FIXTURE_OLD_ROOT === "1"
        ? (await exec("git", ["show", "5e16156fc37214edb10cc57ba3b6100db80cee44:app/_layout.tsx"])).stdout : null;
      await build({ entryPoints: ["tests/helpers/owner-root-browser-entry.tsx"], outfile: bundle, bundle: true,
        platform: "browser", format: "iife", jsx: "automatic", logLevel: "silent", loader: { ".png": "dataurl", ".css": "empty" },
        define: { "process.env": "{}", "process.env.NODE_ENV": '"test"', "process.env.EXPO_PUBLIC_API_BASE_URL": '"https://owner-root.invalid"', "__DEV__": "false" },
        plugins: [{ name: "only-external-root-boundaries", setup(api) {
          api.onResolve({ filter: /.*/ }, args => boundaries.has(args.path) ? { path: adapter } : undefined);
          if (oldRoot) api.onLoad({ filter: /\/app\/_layout\.tsx$/ }, args => ({ contents: oldRoot, loader: "tsx", resolveDir: path.dirname(args.path) }));
        } }],
      });
      const result = await exec("python3", ["tests/helpers/owner-root-browser-checks.py", bundle], { timeout: 90_000, maxBuffer: 1024 * 1024 });
      const summary = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
      expect(summary.failures).toEqual([]); expect(summary.page_errors).toEqual([]);
      expect(summary.external).toBe(0); expect(summary.mutations).toBe(0);
      expect(summary.boot_rejection).toBe(true); expect(summary.owner_changes).toBe(4);
      expect(summary.overflow).toBe(0);
      console.log(`OWNER_ROOT_BROWSER_SUMMARY ${JSON.stringify(summary)}`);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 100_000);
});
