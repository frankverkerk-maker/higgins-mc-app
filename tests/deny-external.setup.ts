import http from "node:http";
import https from "node:https";
import http2 from "node:http2";
import net from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";
import { afterAll, afterEach, beforeEach, vi } from "vitest";

// Deliberately record only the capability, never URLs, headers, keys or payloads.
const safety = vi.hoisted(() => ({ violations: [] as string[] }));
function deny(capability: string): never {
  safety.violations.push(capability);
  throw new Error(`UNEXPECTED_EXTERNAL_REQUEST: ${capability} is forbidden in the default fixture suite`);
}

// Do not evaluate a real MySQL driver, even when a future test imports a DB path.
vi.mock("mysql2", () => {
  safety.violations.push("mysql2 import");
  throw new Error("UNEXPECTED_EXTERNAL_REQUEST: mysql2 import is forbidden");
});
vi.mock("mysql2/promise", () => {
  safety.violations.push("mysql2/promise import");
  throw new Error("UNEXPECTED_EXTERNAL_REQUEST: mysql2/promise import is forbidden");
});

const denyFetch: typeof fetch = async () => deny("fetch");
function installFetchDeny() {
  // Not a vi spy: restoreAllMocks/unstubAllGlobals cannot restore real fetch.
  // Individual tests may replace this with an explicitly asserted fixture fetch.
  globalThis.fetch = denyFetch;
}
installFetchDeny();

// Patch destination-client operations, NOT Socket construction/write or inherited
// worker IPC handles. No app server is started. These are JS guards, not netns.
http.request = (() => deny("http.request")) as typeof http.request;
http.get = (() => deny("http.get")) as typeof http.get;
https.request = (() => deny("https.request")) as typeof https.request;
https.get = (() => deny("https.get")) as typeof https.get;
http2.connect = (() => deny("http2.connect")) as typeof http2.connect;
net.connect = (() => deny("net.connect")) as typeof net.connect;
net.createConnection = (() => deny("net.createConnection")) as typeof net.createConnection;
net.Socket.prototype.connect = function () { return deny("Socket.connect"); } as typeof net.Socket.prototype.connect;
tls.connect = (() => deny("tls.connect")) as typeof tls.connect;
syncBuiltinESMExports();

function assertNoEscapes() {
  const attempts = safety.violations.splice(0);
  if (attempts.length) {
    throw new Error(`UNEXPECTED_EXTERNAL_REQUEST (including caught failures): ${attempts.join(", ")}`);
  }
}

beforeEach(installFetchDeny);
afterEach(() => {
  installFetchDeny();
  assertNoEscapes();
});
// Also catch forbidden operations during test-module evaluation or teardown.
afterAll(assertNoEscapes);
