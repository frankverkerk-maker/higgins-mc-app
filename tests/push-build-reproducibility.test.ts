import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import defaultConfig from "../vitest.config";
import clientConfig from "../vitest.client.config";
import coreConfig from "./core-safety.vitest.config";
const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture(version = "0.2.1", source = 'if (aspectRatio.ratio[0] === aspectRatio.ratio[1]) {}\nreturn aspectRatio.ratio.join(" / ");\n') {
  const dir = mkdtempSync(path.join(tmpdir(), "interop-offline-")); temporary.push(dir);
  mkdirSync(path.join(dir, "dist/css-to-rn"), { recursive: true }); writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version }));
  const target = path.join(dir, "dist/css-to-rn/parseDeclaration.js"); writeFileSync(target, source); return { dir, target };
}
async function patch(dir: string) {
  const sandbox = mkdtempSync(path.join(tmpdir(), "interop-cli-")); temporary.push(sandbox);
  mkdirSync(path.join(sandbox, "scripts")); mkdirSync(path.join(sandbox, "node_modules"));
  const { symlinkSync } = await import("node:fs");
  symlinkSync(dir, path.join(sandbox, "node_modules/react-native-css-interop"), "dir");
  const script = path.join(sandbox, "scripts/patch-css-interop.mjs");
  writeFileSync(script, readFileSync("scripts/patch-css-interop.mjs", "utf8"));
  // Execute the unchanged real production CLI; isolate only its package filesystem.
  return execFileSync(process.execPath, [script], { encoding: "utf8", stdio: "pipe" });
}
describe("build reproducibility: real scripts, isolated filesystem boundaries", () => {
  it.each([clientConfig, coreConfig])("inherits disabled env-loading, DENY setup and bounded default workers", config => {
    expect(config.envDir).toBe(false); expect(config.plugins).toEqual(defaultConfig.plugins);
    expect(config.test?.setupFiles).toEqual(["./tests/deny-external.setup.ts"]);
    expect(config.test?.maxWorkers).toBe(1); expect(config.test?.fileParallelism).toBe(false);
    expect(config.test?.include).not.toContain("tests/**/*.test.ts");
  });
  it("keeps one canonical pinned pnpm installer without a drifting second npm lock", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(pkg.packageManager).toBe("pnpm@9.12.0");
    expect(existsSync("pnpm-lock.yaml")).toBe(true);
    expect(existsSync("package-lock.json")).toBe(false);
    expect(readFileSync("README.md", "utf8")).toContain("pnpm install --frozen-lockfile --prefer-offline");
  });
  it("pins only the two native modules to the installed Expo SDK54 compatibility matrix", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")), matrix = JSON.parse(readFileSync("node_modules/expo/bundledNativeModules.json", "utf8"));
    expect(pkg.dependencies.expo).toBe("~54.0.29");
    for (const name of ["expo-device", "expo-document-picker"]) expect(pkg.dependencies[name]).toBe(matrix[name]);
    const lock = readFileSync("pnpm-lock.yaml", "utf8"); expect(lock).not.toMatch(/expo-(?:device|document-picker)@56\.0\.4/);
  });
  it("patches both needed guards, preserves existing web cache, and is idempotent", async () => {
    const { dir, target } = fixture(); mkdirSync(path.join(dir, ".cache")); writeFileSync(path.join(dir, ".cache/web.css"), "existing-real-css");
    await patch(dir); const once = readFileSync(target, "utf8"); await patch(dir);
    expect(readFileSync(target, "utf8")).toBe(once); expect(once).toContain("if (aspectRatio.ratio && aspectRatio.ratio[0] === aspectRatio.ratio[1])");
    expect(once).toContain('return aspectRatio.ratio ? aspectRatio.ratio.join(" / ") : "1";');
    expect(readFileSync(path.join(dir, ".cache/web.css"), "utf8")).toBe("existing-real-css"); expect(existsSync(path.join(dir, ".cache/ios.js"))).toBe(true);
  });
  it.each(["99.0.0", "0.2.2"])("fails closed for an unsupported interop version %s", async version => { await expect(patch(fixture(version).dir)).rejects.toThrow(); });
  it("fails closed when either needed source pattern is missing", async () => { await expect(patch(fixture("0.2.1", "unrecognized upstream code").dir)).rejects.toThrow(); });
  it("fails closed on missing target or cache preparation failure", async () => {
    const a = fixture(); rmSync(a.target); await expect(patch(a.dir)).rejects.toThrow();
    const b = fixture(); writeFileSync(path.join(b.dir, ".cache"), "not-a-directory"); await expect(patch(b.dir)).rejects.toThrow();
  });
  it("source-hash-only is effect-free and fingerprints explicit nonsecret build root inputs", () => {
    const text = readFileSync("scripts/verify-integration-release.sh", "utf8");
    for (const name of ["babel.config.js", "metro.config.js", "tailwind.config.js", "theme.config.js", "global.css", "eas.json", "vitest.client.config.ts", "tests/core-safety.vitest.config.ts"]) expect(text).toContain(name);
    const hash = execFileSync("bash", ["scripts/verify-integration-release.sh", "--source-hash"], { encoding: "utf8", timeout: 10_000 }).trim();
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });
  it("detects each formerly omitted build input, without reading env files or starting release commands", () => {
    const root = mkdtempSync(path.join(tmpdir(), "release-hash-only-")); temporary.push(root); mkdirSync(path.join(root, "scripts")); mkdirSync(path.join(root, "tests"));
    const script = path.join(root, "scripts/verify-integration-release.sh"); writeFileSync(script, readFileSync("scripts/verify-integration-release.sh", "utf8"));
    const hash = () => execFileSync("bash", [script, "--source-hash"], { encoding: "utf8", timeout: 10_000 }).trim();
    const before = hash();
    for (const name of ["babel.config.js", "metro.config.js", "tailwind.config.js", "theme.config.js", "global.css", "eas.json", "vitest.client.config.ts", "tests/core-safety.vitest.config.ts"]) {
      const target = path.join(root, name); writeFileSync(target, "synthetic-build-input"); expect(hash()).not.toBe(before); rmSync(target);
    }
    // Deliberately unreadable nonsecret sentinel: source hashing must not include env paths.
    const { chmodSync } = require("node:fs"); writeFileSync(path.join(root, ".env"), "NONSECRET-SENTINEL"); chmodSync(path.join(root, ".env"), 0);
    expect(hash()).toBe(before); expect(existsSync(path.join(root, "--source-hash"))).toBe(false);
  });
  it("checks exact installed browser prerequisites without launching or downloading, and never silently skips", () => {
    const output = execFileSync("python3", ["tests/helpers/browser-runner-prerequisites.py"], { encoding: "utf8", timeout: 10_000 });
    expect(JSON.parse(output)).toMatchObject({ status: "PASS", browser_launches: 0, downloads: 0, external_requests: 0 });
    const dir = mkdtempSync(path.join(tmpdir(), "browser-prerequisite-failure-")); temporary.push(dir);
    const script = path.join(dir, "browser-runner-prerequisites.py"); writeFileSync(script, readFileSync("tests/helpers/browser-runner-prerequisites.py", "utf8"));
    const versions = JSON.parse(readFileSync("tests/helpers/browser-runner-versions.json", "utf8")); versions.chromium_executable = path.join(dir, "missing-chromium");
    writeFileSync(path.join(dir, "browser-runner-versions.json"), JSON.stringify(versions));
    expect(() => execFileSync("python3", [script], { encoding: "utf8", timeout: 10_000, stdio: "pipe" })).toThrow(/BROWSER_RUNNER_PREREQUISITES_FAILED/);
  });
});
