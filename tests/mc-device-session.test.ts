import { describe, expect, it } from "vitest";
import { MC_ORIGIN } from "../lib/command-task-client";
import { readMcDeviceSession, MC_DEVICE_SESSION_HEADER } from "../lib/mc-device-session";

// Opaque non-JWT fixture, only used with a fully isolated transport.
const fixture = { origin: MC_ORIGIN, ownerId: "fixture-owner-a", deviceId: "fixture-device", accessToken: "opaque-noncredential-fixture", accessExpiresAt: 10_000 };
describe("actual MC device-session header contract", () => {
  it("requires a separate issued device record and never derives it from app user metadata", () => {
    expect(() => readMcDeviceSession(null, "fixture-owner-a", 1)).toThrow("auth");
    expect(() => readMcDeviceSession(JSON.stringify({ ownerId: "fixture-owner-a" }), "fixture-owner-a", 1)).toThrow("auth");
  });
  it("emits the exact existing device header, not Authorization/userName/owner privileges", () => {
    expect(MC_DEVICE_SESSION_HEADER).toBe("x-higgins-device-session");
    expect(readMcDeviceSession(JSON.stringify(fixture), fixture.ownerId, 1)).toEqual({
      owner: fixture.ownerId, headers: { "x-higgins-device-session": fixture.accessToken },
    });
  });
  it("rejects expiry, owner mismatch, another origin and corrupt storage", () => {
    expect(() => readMcDeviceSession(JSON.stringify(fixture), fixture.ownerId, 10_000)).toThrow("auth");
    expect(() => readMcDeviceSession(JSON.stringify(fixture), "fixture-owner-b", 1)).toThrow("forbidden");
    expect(() => readMcDeviceSession(JSON.stringify({ ...fixture, origin: "https://fixture.invalid" }), fixture.ownerId, 1)).toThrow("auth");
    expect(() => readMcDeviceSession("broken", fixture.ownerId, 1)).toThrow("auth");
  });
});
