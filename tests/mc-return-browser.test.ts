import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const exec = promisify(execFile);

describe("MC return: real CC component/controller/runtime/Auth in isolated Chromium", () => {
  it("proves secure-origin PKCE, exact popup/source, atomic session install and late-result fences without external effects", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "mc-return-browser-"));
    const adapter = path.resolve("tests/helpers/auth-ui-browser-adapters.tsx");
    // Only external UI/platform/storage boundaries. Product components, Auth,
    // constants, controller, manager, runtime and owner-storage queue stay real.
    const boundaries = new Set([
      "react-native", "expo-secure-store", "@tanstack/react-query",
    ]);
    try {
      const bundle = path.join(directory, "fixture.js");
      await build({
        entryPoints: ["tests/helpers/mc-return-browser-entry.tsx"],
        outfile: bundle, bundle: true, platform: "browser", format: "iife",
        jsx: "automatic", logLevel: "silent",
        define: { "process.env": "{}", "process.env.NODE_ENV": '"test"' },
        plugins: [{
          name: "mc-return-external-boundaries-only",
          setup(api) {
            api.onResolve({ filter: /.*/ }, args => boundaries.has(args.path) ? { path: adapter } : undefined);
            api.onResolve({ filter: /^expo-linking$/ }, () => ({ path: "expo-linking", namespace: "mc-return-external" }));
            api.onLoad({ filter: /.*/, namespace: "mc-return-external" }, () => ({
              contents: 'export const canOpenURL = async () => false; export const openURL = async () => { throw new Error("EXTERNAL_LINKING_DENIED"); };',
              loader: "js",
            }));
          },
        }],
      });
      const result = await exec("python3", ["tests/helpers/mc-return-browser-checks.py", bundle], {
        timeout: 55_000, maxBuffer: 512 * 1024,
      });
      const summary = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
      expect(summary.count).toBeGreaterThanOrEqual(12);
      expect(summary.widths).toEqual([375, 320]);
      expect(summary.external_requests).toBe(0);
      expect(summary.blocked_requests).toBe(0);
      expect(summary.unexpected_fetches).toBe(0);
      expect(summary.page_errors).toEqual([]);
      expect(summary.native_face_id).toBe("NOT_PASS");
      expect(summary.personal_webauthn).toBe("NOT_PASS");
      expect(summary.success_counts).toEqual([
        { begin: 1, exchange: 1, status: 1, session_writes: 1 },
        { begin: 1, exchange: 1, status: 1, session_writes: 1 },
      ]);
      console.log(`MC return isolated browser checks: ${summary.count}; external requests: 0; native/biometric: NOT_PASS`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
