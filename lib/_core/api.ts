import { Platform } from "react-native";
import { getApiBaseUrl } from "@/constants/oauth";
import * as Auth from "./auth";

export async function apiCall<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (Platform.OS !== "web") {
    const token = await Auth.getSessionToken();
    if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
  }
  const base = getApiBaseUrl().replace(/\/$/, "");
  const path = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  const timer = setTimeout(abort, 15_000);
  try {
    // Do not log URLs, headers, bodies or upstream errors from auth endpoints.
    const response = await fetch(base ? `${base}${path}` : path, {
      ...options, headers, credentials: "include", signal: controller.signal,
    });
    if (!response.ok) throw new Error(`APP_API_HTTP_${response.status}`);
    const text = await response.text();
    return (text ? JSON.parse(text) : {}) as T;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
}

// Existing exchange endpoint; UI must first have a bound login transaction.
export async function exchangeOAuthCode(code: string, state: string, verifier?: string, signal?: AbortSignal): Promise<{ sessionToken: string; user: unknown }> {
  const result = await apiCall<{ app_session_id: string; user: unknown }>("/api/oauth/mobile", {
    method: "POST", body: JSON.stringify({ code, state, verifier }), signal,
  });
  if (typeof result.app_session_id !== "string" || !result.app_session_id) throw new Error("APP_AUTH_INVALID_RESULT");
  return { sessionToken: result.app_session_id, user: result.user };
}

export async function logout(): Promise<void> {
  await apiCall<void>("/api/auth/logout", { method: "POST" });
}

export async function getMe(): Promise<Auth.User | null> {
  try {
    const result = await apiCall<{ user: unknown }>("/api/auth/me");
    return Auth.parseAuthenticatedUser(result.user);
  } catch { return null; }
}

// Existing cookie endpoint. A following getMe must verify browser cookie use.
export async function establishSession(token: string): Promise<boolean> {
  try {
    await apiCall("/api/auth/session", { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    return true;
  } catch { return false; }
}
