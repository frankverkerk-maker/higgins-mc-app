/** Required Metro guards for the existing react-native-css-interop@0.2.1.
 * Missing inputs, unrecognized source and unsuccessful writes fail the build.
 * Import is effect-free; the CLI retains existing postinstall/build behavior.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "../node_modules/react-native-css-interop");
const guards = [
  ["if (aspectRatio.ratio[0] === aspectRatio.ratio[1])", "if (aspectRatio.ratio && aspectRatio.ratio[0] === aspectRatio.ratio[1])"],
  ['return aspectRatio.ratio.join(" / ");', 'return aspectRatio.ratio ? aspectRatio.ratio.join(" / ") : "1";'],
];

export function patchCssInterop(directory = packageDir) {
  const metadata = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8"));
  if (metadata.version !== "0.2.1") throw new Error("CSS_INTEROP_UNSUPPORTED_VERSION");
  const target = resolve(directory, "dist/css-to-rn/parseDeclaration.js");
  const original = readFileSync(target, "utf8");
  let content = original;
  for (const [before, after] of guards) {
    if (content.includes(before)) content = content.split(before).join(after);
    if (!content.includes(after) || content.includes(before)) throw new Error("CSS_INTEROP_REQUIRED_GUARD_MISSING");
  }
  if (content !== original) writeFileSync(target, content, "utf8");
  const installed = readFileSync(target, "utf8");
  for (const [before, after] of guards) {
    if (!installed.includes(after) || installed.includes(before)) throw new Error("CSS_INTEROP_FINAL_ASSERTION_FAILED");
  }
  // Keep all currently needed placeholders. Never overwrite real generated CSS.
  // Metro hashes web.css before its own plugin creates it on a clean build.
  const cache = resolve(directory, ".cache"); mkdirSync(cache, { recursive: true });
  const placeholders = {
    "web.css": "/* placeholder created by patch-css-interop; overwritten during build */\n",
    "ios.js": "", "android.js": "", "native.js": "", "macos.js": "", "windows.js": "", "ios.map": "",
  };
  for (const [name, value] of Object.entries(placeholders)) {
    const path = resolve(cache, name);
    if (!existsSync(path)) writeFileSync(path, value, { encoding: "utf8", flag: "wx" });
    if (!statSync(path).isFile()) throw new Error("CSS_INTEROP_CACHE_ASSERTION_FAILED");
  }
  return { version: metadata.version, guards: guards.length, placeholders: Object.keys(placeholders).length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = patchCssInterop();
    console.log(`patch-css-interop: verified version=${result.version} guards=${result.guards} placeholders=${result.placeholders}`);
  } catch {
    console.error("patch-css-interop: required version, guards or cache could not be verified; build stopped");
    process.exitCode = 1;
  }
}
