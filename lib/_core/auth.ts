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

// Local lifecycle/version metadata only; never a credential or MC owner claim.
let generation = 0;
let queue: Promise<unknown> = Promise.resolve();
let installing = false;
let storageBlocked = false;
let verifiedAccount: User | null = null;
const versions = new Map<string, number>();
const epochs = new Map<string, number>();
const logoutVersions = new Map<string, number>();
const listeners = new Set<() => void>();
const version = (key: string) => versions.get(key) ?? 0;
export const getAuthGeneration = () => generation;
export function invalidateAuthState() {
  for (const key of [SESSION_TOKEN_KEY, USER_INFO_KEY]) {
    logoutVersions.set(key, version(key));
    if (!epochs.has(key)) epochs.set(key, generation);
  }
  generation += 1;
  verifiedAccount = null;
  listeners.forEach(listener => listener());
}
export function subscribeAuthChanges(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work, work);
  queue = result.catch(() => {});
  return result;
}
function assertCurrent(epoch: number, current: () => boolean = () => true) {
  if (epoch !== generation || !current()) throw new Error("APP_AUTH_CANCELLED");
}
async function readValue(key: string): Promise<string | null> {
  if (Platform.OS === "web") return typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
  return SecureStore.getItemAsync(key);
}
async function storeValue(key: string, value: string | null): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof window !== "undefined") {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    }
  } else if (value === null) await SecureStore.deleteItemAsync(key);
  else await SecureStore.setItemAsync(key, value);
}
/** Must run inside the account queue; rollback cannot race a newer write. */
async function writeValue(key: string, value: string, epoch: number, current: () => boolean = () => true) {
  assertCurrent(epoch, current);
  const previous = await readValue(key);
  const previousEpoch = epochs.get(key);
  assertCurrent(epoch, current);
  const ownVersion = version(key) + 1;
  versions.set(key, ownVersion); epochs.set(key, epoch);
  try {
    await storeValue(key, value);
    assertCurrent(epoch, current);
  } catch (error) {
    if (version(key) === ownVersion) {
      try {
        const restorable = epoch === generation && (previousEpoch === epoch || (previousEpoch === undefined && epoch === 0));
        await storeValue(key, restorable ? previous : null);
        if (previousEpoch !== undefined && epoch === generation) epochs.set(key, previousEpoch);
      } catch { storageBlocked = true; }
    }
    throw error;
  }
}
function removeValue(key: string, expectedGeneration?: number): Promise<void> {
  // Existing logout callers may arrive AFTER their HTTP await and a newer login.
  // Their default purge still targets the version captured synchronously at logout.
  const target = expectedGeneration === undefined ? (logoutVersions.get(key) ?? version(key)) : version(key);
  return serialized(async () => {
    if (version(key) !== target || (expectedGeneration !== undefined && expectedGeneration !== generation)) return;
    await storeValue(key, null);
    versions.set(key, target + 1);
  });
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
  if (Platform.OS === "web" || installing || storageBlocked) return null;
  const epoch = generation, revision = version(SESSION_TOKEN_KEY);
  if (epochs.has(SESSION_TOKEN_KEY) && epochs.get(SESSION_TOKEN_KEY) !== epoch) return null;
  try {
    const token = await readValue(SESSION_TOKEN_KEY);
    return epoch === generation && revision === version(SESSION_TOKEN_KEY) && !installing && !storageBlocked ? token : null;
  } catch { return null; }
}

export function setSessionToken(token: string, expectedGeneration = generation): Promise<void> {
  if (Platform.OS === "web") return Promise.resolve();
  return serialized(async () => {
    installing = true;
    try {
      await writeValue(SESSION_TOKEN_KEY, token, expectedGeneration);
      verifiedAccount = null;
      assertCurrent(expectedGeneration);
      // A replacement credential must not expose an older display account.
      versions.set(USER_INFO_KEY, version(USER_INFO_KEY) + 1); epochs.set(USER_INFO_KEY, expectedGeneration);
      await storeValue(USER_INFO_KEY, null);
      assertCurrent(expectedGeneration);
    } catch (error) {
      // A failed cache purge cannot expose a new token with an old account name.
      storageBlocked = true;
      throw error;
    } finally { installing = false; }
  });
}

export function removeSessionToken(expectedGeneration?: number): Promise<void> {
  // HttpOnly web cookie is ended by the existing API logout.
  return Platform.OS === "web" ? Promise.resolve() : removeValue(SESSION_TOKEN_KEY, expectedGeneration);
}

/** Display cache only; never proof of account authentication or MC ownership. */
export async function getUserInfo(): Promise<User | null> {
  if (installing || storageBlocked) return null;
  const epoch = generation, revision = version(USER_INFO_KEY);
  if (epochs.has(USER_INFO_KEY) && epochs.get(USER_INFO_KEY) !== epoch) return null;
  try {
    const raw = await readValue(USER_INFO_KEY);
    if (epoch !== generation || revision !== version(USER_INFO_KEY) || installing || storageBlocked) return null;
    return raw ? parseAuthenticatedUser(JSON.parse(raw)) : null;
  } catch { return null; }
}

export function setUserInfo(user: User, expectedGeneration = generation): Promise<void> {
  return serialized(async () => {
    if (Platform.OS !== "web" && verifiedAccount && (verifiedAccount.id !== user.id || verifiedAccount.openId !== user.openId)) throw new Error("APP_AUTH_CANCELLED");
    await writeValue(USER_INFO_KEY, JSON.stringify(user), expectedGeneration);
  });
}
export function clearUserInfo(expectedGeneration?: number): Promise<void> {
  return removeValue(USER_INFO_KEY, expectedGeneration);
}

/** Native login commit and its own cleanup share the same queue as logout. */
export function installNativeAccountSession(token: string, epoch: number, current: () => boolean, verify: () => Promise<User | null>): Promise<User> {
  return serialized(async () => {
    assertCurrent(epoch, current);
    installing = true;
    const previous = new Map<string, string | null>();
    const owned = new Map<string, number>();
    try {
      for (const key of [SESSION_TOKEN_KEY, USER_INFO_KEY]) {
        const raw = await readValue(key); assertCurrent(epoch, current);
        const previousEpoch = epochs.get(key);
        previous.set(key, previousEpoch === epoch || (previousEpoch === undefined && epoch === 0) ? raw : null);
      }
      owned.set(SESSION_TOKEN_KEY, version(SESSION_TOKEN_KEY) + 1);
      await writeValue(SESSION_TOKEN_KEY, token, epoch, current);
      const cacheVersion = version(USER_INFO_KEY) + 1;
      owned.set(USER_INFO_KEY, cacheVersion); versions.set(USER_INFO_KEY, cacheVersion); epochs.set(USER_INFO_KEY, epoch);
      await storeValue(USER_INFO_KEY, null); assertCurrent(epoch, current);
      const user = await verify(); assertCurrent(epoch, current);
      if (!user) throw new Error("APP_OAUTH_NOT_VERIFIED");
      owned.set(USER_INFO_KEY, version(USER_INFO_KEY) + 1);
      await writeValue(USER_INFO_KEY, JSON.stringify(user), epoch, current);
      assertCurrent(epoch, current);
      verifiedAccount = user;
      storageBlocked = false;
      return user;
    } catch (error) {
      // Only our versions, while STILL inside the queue; never global late cleanup.
      for (const [key, ownVersion] of owned) {
        if (version(key) !== ownVersion) continue;
        try { await storeValue(key, epoch === generation ? (previous.get(key) ?? null) : null); }
        catch { storageBlocked = true; }
      }
      throw error;
    } finally { installing = false; }
  });
}
