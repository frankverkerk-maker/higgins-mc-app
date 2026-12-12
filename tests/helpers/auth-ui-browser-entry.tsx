import React from "react";
import { createRoot } from "react-dom/client";
import Settings from "../../app/(tabs)/settings";
import Onboarding from "../../app/onboarding";
import Callback from "../../app/oauth/callback";
import { LanguageProvider } from "../../lib/language-provider";
import { fixture } from "./auth-ui-browser-adapters";
import * as Auth from "../../lib/_core/auth";

for (const name of ["localStorage", "sessionStorage"]) {
  const values = new Map<string, string>();
  Object.defineProperty(window, name, { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { fixture.events.push([name + "-remove", key]); values.delete(key); },
  } });
}
const root = createRoot(document.getElementById("root")!);
let count = 0;
const g = globalThis as any;
g.fetch = async (url: string, options?: RequestInit) => {
  const path = new URL(url, "https://app.invalid").pathname;
  if (!new URL(url, "https://app.invalid").href.startsWith("https://app.invalid/")) throw new Error("BROWSER_FETCH_DENIED");
  fixture.events.push(["api", path, options?.method ?? "GET"]);
  if (path === "/api/auth/me") {
    if (fixture.mePending) return fixture.mePending();
    return new Response(JSON.stringify({ user: fixture.user }), { headers: { "Content-Type": "application/json" } });
  }
  if (path === "/api/auth/logout") {
    if (fixture.logoutFail) return new Response("fixture denied", { status: 503 });
    fixture.user = null;
    return new Response(JSON.stringify({ success: true }));
  }
  throw new Error("UNEXPECTED_FIXTURE_ENDPOINT");
};
g.__auth = Auth;
g.__mount = (screen: string) => {
  root.render(<LanguageProvider key={++count}>{screen === "settings" ? <Settings /> : screen === "onboarding" ? <Onboarding /> : <Callback />}</LanguageProvider>);
};
g.__unmountScreen = () => root.render(<span>Unmounted</span>);
g.__ready = true;
