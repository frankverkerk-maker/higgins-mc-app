import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import * as Auth from "./_core/auth";
import { apiCall, exchangeOAuthCode, getMe } from "./_core/api";

const KEY = "cc.oauth.transaction.v1";
const NATIVE_CALLBACK = "manushigginsmcapp://oauth/callback";
type Transaction = { state: string; verifier: string; expiresAt: number; redirectUri: string; generation: number };
type CallbackParams = { code?: unknown; state?: unknown; error?: unknown; sessionToken?: unknown; user?: unknown };
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work, work);
  queue = result.catch(() => {});
  return result;
}
function valid(value: unknown): value is Transaction {
  if (!value || typeof value !== "object") return false;
  const tx = value as Transaction;
  return typeof tx.state === "string" && tx.state.length <= 2048 && typeof tx.verifier === "string" && /^[A-Za-z0-9_-]{43}$/.test(tx.verifier) && tx.redirectUri === NATIVE_CALLBACK && Number.isFinite(tx.expiresAt) && tx.expiresAt > Date.now() && tx.expiresAt <= Date.now() + 10 * 60_000 && Number.isInteger(tx.generation);
}
// Once this module has started a login, every existing logout/invalidation also
// cancels its saved transaction. A killed/restarted process cannot invent one.
Auth.subscribeAuthChanges(() => {
  if (Platform.OS !== "web") void serialized(() => SecureStore.deleteItemAsync(KEY)).catch(() => {});
});
export async function beginNativeOAuth(redirectUri: string): Promise<string> {
  if (Platform.OS === "web" || redirectUri !== NATIVE_CALLBACK) throw new Error("APP_OAUTH_CALLBACK_NOT_ALLOWED");
  const generation = Auth.getAuthGeneration();
  const result = await apiCall<Omit<Transaction, "generation"> & { loginUrl: string }>("/api/oauth/start", {
    method: "POST", body: JSON.stringify({ platform: "native", redirectUri }),
  });
  const tx = { ...result, generation };
  if (!valid(tx) || generation !== Auth.getAuthGeneration()) throw new Error("APP_OAUTH_START_CANCELLED");
  const url = new URL(result.loginUrl);
  const state = url.searchParams.get("state");
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/app-auth" || state !== tx.state || url.searchParams.get("redirectUri") !== NATIVE_CALLBACK || result.loginUrl.includes(tx.verifier)) throw new Error("APP_OAUTH_INVALID_START");
  await serialized(async () => {
    if (generation !== Auth.getAuthGeneration()) throw new Error("APP_OAUTH_START_CANCELLED");
    await SecureStore.setItemAsync(KEY, JSON.stringify({ state: tx.state, verifier: tx.verifier, expiresAt: tx.expiresAt, redirectUri: tx.redirectUri, generation }));
    if (generation !== Auth.getAuthGeneration()) {
      await SecureStore.deleteItemAsync(KEY);
      throw new Error("APP_OAUTH_START_CANCELLED");
    }
  });
  return result.loginUrl;
}
export async function completeNativeOAuth(params: CallbackParams, signal?: AbortSignal): Promise<Auth.User> {
  if (Platform.OS === "web" || params.error !== undefined || typeof params.code !== "string" || !params.code || typeof params.state !== "string" || !params.state || params.sessionToken !== undefined || params.user !== undefined) throw new Error("APP_OAUTH_UNBOUND");
  const generation = Auth.getAuthGeneration();
  const current = () => !signal?.aborted && generation === Auth.getAuthGeneration();
  const transaction = await serialized(async () => {
    if (!current()) throw new Error("APP_OAUTH_CANCELLED");
    const raw = await SecureStore.getItemAsync(KEY);
    const tx: unknown = raw ? JSON.parse(raw) : null;
    if (!current()) throw new Error("APP_OAUTH_CANCELLED");
    if (!valid(tx) || tx.state !== params.state || tx.generation !== generation) throw new Error("APP_OAUTH_UNBOUND");
    // Remove before exchanging; concurrent/replayed callbacks cannot share it.
    await SecureStore.deleteItemAsync(KEY);
    if (!current()) throw new Error("APP_OAUTH_CANCELLED");
    return tx;
  });
  const result = await exchangeOAuthCode(params.code, params.state, transaction.verifier, signal);
  if (!current()) throw new Error("APP_OAUTH_CANCELLED");
  // Query user data and even exchange-response identity are never auth evidence.
  // Verify the issued app session using the existing authenticated /me endpoint.
  await Auth.setSessionToken(result.sessionToken);
  if (!current()) { await Auth.removeSessionToken(); throw new Error("APP_OAUTH_CANCELLED"); }
  try {
    const user = await getMe();
    if (!user || !current()) throw new Error("APP_OAUTH_NOT_VERIFIED");
    await Auth.setUserInfo(user);
    if (!current()) throw new Error("APP_OAUTH_CANCELLED");
    return user;
  } catch {
    await Promise.allSettled([Auth.removeSessionToken(), Auth.clearUserInfo()]);
    throw new Error("APP_OAUTH_NOT_VERIFIED");
  }
}
