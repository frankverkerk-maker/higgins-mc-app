import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { SESSION_TOKEN_KEY, USER_INFO_KEY } from "@/constants/oauth";

export type User = {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  loginMethod: string | null;
  lastSignedIn: Date;
};

// Lifecycle counter, not a credential or owner claim.
let generation = 0;
const listeners = new Set<() => void>();
export const getAuthGeneration = () => generation;
export function invalidateAuthState() {
  generation += 1;
  listeners.forEach(listener => listener());
}
export function subscribeAuthChanges(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function parseAuthenticatedUser(value: unknown): User | null {
  if (!value || typeof value !== "object") return null;
  const user = value as Record<string, unknown>;
  if (!Number.isSafeInteger(user.id) || (user.id as number) <= 0 || typeof user.openId !== "string" || !user.openId.trim()) return null;
  for (const key of ["name", "email", "loginMethod"]) {
    if (user[key] !== null && typeof user[key] !== "string") return null;
  }
  const signedIn = user.lastSignedIn;
  if (!(signedIn instanceof Date) && typeof signedIn !== "string") return null;
  const date = new Date(signedIn);
  if (!Number.isFinite(date.getTime())) return null;
  return { id: user.id as number, openId: user.openId, name: user.name as string | null, email: user.email as string | null, loginMethod: user.loginMethod as string | null, lastSignedIn: date };
}

export async function getSessionToken(): Promise<string | null> {
  if (Platform.OS === "web") return null;
  try { return await SecureStore.getItemAsync(SESSION_TOKEN_KEY); }
  catch { return null; }
}

export async function setSessionToken(token: string): Promise<void> {
  if (Platform.OS !== "web") await SecureStore.setItemAsync(SESSION_TOKEN_KEY, token);
}

export async function removeSessionToken(): Promise<void> {
  // HttpOnly web cookie is ended by the existing API logout.
  if (Platform.OS !== "web") await SecureStore.deleteItemAsync(SESSION_TOKEN_KEY);
}

/** Display cache only; never proof of account authentication or MC ownership. */
export async function getUserInfo(): Promise<User | null> {
  try {
    const raw = Platform.OS === "web"
      ? (typeof window !== "undefined" ? window.localStorage.getItem(USER_INFO_KEY) : null)
      : await SecureStore.getItemAsync(USER_INFO_KEY);
    return raw ? parseAuthenticatedUser(JSON.parse(raw)) : null;
  } catch { return null; }
}

export async function setUserInfo(user: User): Promise<void> {
  if (Platform.OS === "web") window.localStorage.setItem(USER_INFO_KEY, JSON.stringify(user));
  else await SecureStore.setItemAsync(USER_INFO_KEY, JSON.stringify(user));
}

export async function clearUserInfo(): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof window !== "undefined") window.localStorage.removeItem(USER_INFO_KEY);
  } else await SecureStore.deleteItemAsync(USER_INFO_KEY);
}
