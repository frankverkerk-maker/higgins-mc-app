import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as Auth from "./_core/auth";
import { McDeviceSessionManager, type McDeviceSessionStorage } from "./mc-device-session-manager";

/** Stable adapter identity is shared by all device-session reads, writes and queued purges.
 * Browser storage is accessed lazily, not during SSR/import. Native never uses AsyncStorage
 * for access/refresh credentials, and web never falls back to localStorage or cookies. */
export const mcDeviceSessionStorage: McDeviceSessionStorage = {
  async getItem(key) {
    if (Platform.OS !== "web") return SecureStore.getItemAsync(key);
    if (typeof window === "undefined") return null;
    return window.sessionStorage.getItem(key);
  },
  async setItem(key, value) {
    if (Platform.OS !== "web") return SecureStore.setItemAsync(key, value);
    if (typeof window === "undefined") throw new Error("DEVICE_SESSION_STORAGE_UNAVAILABLE");
    window.sessionStorage.setItem(key, value);
  },
  async removeItem(key) {
    if (Platform.OS !== "web") return SecureStore.deleteItemAsync(key);
    if (typeof window === "undefined") return;
    window.sessionStorage.removeItem(key);
  },
};

export const mcDeviceSessions = new McDeviceSessionManager({
  storage: mcDeviceSessionStorage,
  // Resolve fetch on invocation (also keeps hermetic external-boundary substitution possible).
  fetch: (input, init) => globalThis.fetch(input, init),
  getAuthGeneration: Auth.getAuthGeneration,
});

export { McDeviceSessionManager } from "./mc-device-session-manager";
export type { McDeviceLoginTicket, McDeviceSessionBundle, VerifiedMcDeviceSession } from "./mc-device-session-manager";
