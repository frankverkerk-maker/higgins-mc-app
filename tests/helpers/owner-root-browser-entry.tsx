import React from "react";
import { createRoot } from "react-dom/client";
import RootLayout from "../../app/_layout";
import { OwnerQueryBoundary } from "../../components/owner-query-boundary";
import Dashboard from "../../app/(tabs)/index";
import { LanguageProvider } from "../../lib/language-provider";
import { ThemeProvider } from "../../lib/theme-provider";
import { mcDeviceSessions } from "../../lib/mc-device-session-runtime";
import * as Auth from "../../lib/_core/auth";
import { getOwnerSessionEpoch } from "../../lib/owner-session-epoch";
import { fixture } from "./command-home-browser-boundaries";

const root = createRoot(document.getElementById("root")!);
const g = globalThis as any;
const scopes = ["cc:command:delegate", "cc:contact:create", "cc:approval:read", "cc:agent:command", "cc:document:upload"];
g.__ownerRoot = {
  configure(rejectName = false) {
    fixture.values.clear(); fixture.rejectName = rejectName;
    fixture.values.set("higgins_language", "nl");
  },
  mountRoot() { root.render(<RootLayout />); },
  mountHome() { root.render(<OwnerQueryBoundary><LanguageProvider><ThemeProvider><Dashboard /></ThemeProvider></LanguageProvider></OwnerQueryBoundary>); },
  async install(label: string) {
    const now = Date.now();
    const ticket = mcDeviceSessions.startLogin();
    await mcDeviceSessions.installVerified({ accessToken: `synthetic-access-${label}`, refreshToken: `synthetic-refresh-${label}`,
      accessExpiresAt: now + 5 * 60_000, refreshExpiresAt: now + 60 * 60_000,
      deviceId: `synthetic-device-${label}`, scopes }, ticket);
    return getOwnerSessionEpoch();
  },
  invalidate() { Auth.invalidateAuthState(); },
  async unlink() { await mcDeviceSessions.logout(); },
  unmount() { root.render(<div>Unmounted</div>); },
  snapshot() { return { epoch: getOwnerSessionEpoch(), writes: [...fixture.storageWrites], effects: [...fixture.effects] }; },
};
g.__ownerRootReady = true;
