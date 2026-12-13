import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Dashboard from "../../app/(tabs)/index";
import { trpc, createTRPCClient } from "../../lib/trpc";
import { LanguageProvider } from "../../lib/language-provider";
import { ThemeProvider } from "../../lib/theme-provider";
import { commandHomeCopy, isCommandAuthError } from "../../lib/command-home-state";
import * as Auth from "../../lib/_core/auth";
import { MC_ORIGIN } from "../../lib/command-task-client";
import { MC_DEVICE_SESSION_KEY } from "../../lib/mc-device-session";
import { fixture } from "./command-home-browser-boundaries";

// No tRPC/useQuery/Dashboard/parser/transportclassifier mock and no fetch stub.
// Chromium fetch reaches only Playwright-fulfilled HTTPS .invalid routes.
const root = createRoot(document.getElementById("root")!);
const queryClient = new QueryClient({ defaultOptions: {
  queries: { retry: false, refetchOnWindowFocus: false, gcTime: 0 },
  mutations: { retry: false },
} });
const client = createTRPCClient();
const g = globalThis as any;
const syntheticToken = "synthetic_browser_session_DO_NOT_LOG";
g.__commandHomeFixture = {
  boundary: fixture,
  copy: commandHomeCopy,
  configure(language: string, session: boolean, localName = false, savedLocation = false) {
    window.localStorage.clear(); window.sessionStorage.clear();
    fixture.values.clear(); fixture.routes.length = 0; fixture.effects.length = 0;
    fixture.storageReads.length = 0; fixture.storageWrites.length = 0;
    fixture.holdWeatherRead = savedLocation;
    if (savedLocation) fixture.values.set("@higgins_weather_coords", JSON.stringify({ lat: 47.66, lon: 9.19, name: "Synthetic location" }));
    fixture.values.set("higgins_language", language);
    if (localName) fixture.values.set("higgins_user_name", "Synthetic local display only");
    // Synthetic previously issued MC boundary record, not real personal login.
    // The real product manager parses this complete browser sessionStorage value.
    if (session) {
      const now = Date.now();
      window.sessionStorage.setItem(MC_DEVICE_SESSION_KEY, JSON.stringify({
        origin: MC_ORIGIN, ownerId: "synthetic-browser-owner", deviceId: "synthetic-browser-device",
        paired: true, authenticatedAt: now,
        accessToken: syntheticToken, refreshToken: "synthetic_browser_refresh_DO_NOT_LOG",
        accessExpiresAt: now + 300000, refreshExpiresAt: now + 3600000,
        scopes: ["cc:command:delegate", "cc:contact:create", "cc:approval:read", "cc:agent:command", "cc:document:upload"],
      }));
    }
  },
  releaseLocation() { fixture.holdWeatherRead = false; fixture.releaseWeatherRead(); },
  snapshot() {
    return {
      effects: [...fixture.effects], routes: [...fixture.routes], storageWrites: [...fixture.storageWrites],
      fetching: queryClient.isFetching(), mutations: queryClient.getMutationCache().getAll().length,
      queries: queryClient.getQueryCache().getAll().map(query => ({
        key: query.queryKey, status: query.state.status,
        authError: isCommandAuthError(query.state.error),
        hasData: query.state.data !== undefined,
      })),
      realBrowserSessionStorage: Object.getPrototypeOf(sessionStorage) === Storage.prototype,
      hasDeviceSession: sessionStorage.getItem(MC_DEVICE_SESSION_KEY) !== null,
      authGeneration: Auth.getAuthGeneration(),
    };
  },
};
g.__mountCommandHome = () => root.render(
  <QueryClientProvider client={queryClient}>
    <trpc.Provider client={client} queryClient={queryClient}>
      <LanguageProvider><ThemeProvider><Dashboard /></ThemeProvider></LanguageProvider>
    </trpc.Provider>
  </QueryClientProvider>
);
g.__unmountCommandHome = () => root.render(<span>Unmounted</span>);
g.__commandHomeReady = true;
