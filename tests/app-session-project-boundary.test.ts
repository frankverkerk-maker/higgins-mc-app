import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";

const boundary = vi.hoisted(() => ({
  appId: "fixture-command-center-app",
  cookieSecret: "fixture-only-test-key-not-a-real-credential-32bytes",
  oAuthServerUrl: "https://oauth.example.invalid",
  getUserByOpenId: vi.fn(),
  upsertUser: vi.fn(),
}));
vi.mock("../server/_core/env", () => ({ ENV: boundary }));
vi.mock("../server/db", () => ({
  getUserByOpenId: boundary.getUserByOpenId,
  upsertUser: boundary.upsertUser,
}));
import { sdk } from "../server/_core/sdk";

async function token(overrides: Record<string, unknown> = {}, options: { noExpiry?: boolean; key?: string; algorithm?: string } = {}) {
  let jwt = new SignJWT({ openId: "fixture-owner", appId: boundary.appId, name: "Fixture User", ...overrides })
    .setProtectedHeader({ alg: options.algorithm ?? "HS256" });
  if (!options.noExpiry) jwt = jwt.setExpirationTime("5m");
  return jwt.sign(new TextEncoder().encode(options.key ?? boundary.cookieSecret));
}

beforeEach(() => { vi.clearAllMocks(); });
describe("actual CC SDK project and lifetime boundary", () => {
  it("accepts a signed, expiring session for this exact project", async () => {
    expect(await sdk.verifySession(await token())).toEqual({ openId: "fixture-owner", appId: boundary.appId, name: "Fixture User" });
  });
  it("rejects a validly signed session from another project", async () => {
    expect(await sdk.verifySession(await token({ appId: "fixture-other-mc-project" }))).toBeNull();
  });
  it("requires expiry even when the signature and identity match", async () => {
    expect(await sdk.verifySession(await token({}, { noExpiry: true }))).toBeNull();
  });
  it.each([null, undefined, ""])("rejects absent sessions: %s", async (value) => {
    expect(await sdk.verifySession(value)).toBeNull();
  });
  it.each([{ appId: "" }, { appId: null }, { openId: "" }, { name: "" }])("retains required identity validation: %j", async (fields) => {
    expect(await sdk.verifySession(await token(fields))).toBeNull();
  });
  it("rejects expired sessions", async () => {
    const jwt = await new SignJWT({ openId: "fixture-owner", appId: boundary.appId, name: "Fixture User" })
      .setProtectedHeader({ alg: "HS256" }).setExpirationTime(1).sign(new TextEncoder().encode(boundary.cookieSecret));
    expect(await sdk.verifySession(jwt)).toBeNull();
  });
  it("rejects a wrong signing key", async () => {
    expect(await sdk.verifySession(await token({}, { key: "other-fixture-only-test-key-32bytes" }))).toBeNull();
  });
  it("retains the HS256-only rule", async () => {
    expect(await sdk.verifySession(await token({}, { algorithm: "HS512" }))).toBeNull();
  });
  it("rejects cross-project Bearer before accessing any user DB", async () => {
    const jwt = await token({ appId: "fixture-other-mc-project" });
    await expect(sdk.authenticateRequest({ headers: { authorization: `Bearer ${jwt}` } } as never)).rejects.toThrow("Invalid session cookie");
    expect(boundary.getUserByOpenId).not.toHaveBeenCalled();
    expect(boundary.upsertUser).not.toHaveBeenCalled();
  });
});
