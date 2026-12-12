import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import * as Auth from "./_core/auth";
import { CommandTaskClient, createCommandTransport } from "./command-task-client";
import { MC_DEVICE_SESSION_KEY, readMcDeviceSession } from "./mc-device-session";

export async function commandSession() {
  const user = await Auth.getUserInfo();
  // Never substitute the Command Center user JWT for an MC device session.
  // Native persistence uses SecureStore; web keeps this short-lived session only
  // in sessionStorage. No credential is read from env, logged or auto-issued.
  const raw = Platform.OS === "web"
    ? (typeof window !== "undefined" ? window.sessionStorage.getItem(MC_DEVICE_SESSION_KEY) : null)
    : await SecureStore.getItemAsync(MC_DEVICE_SESSION_KEY);
  return readMcDeviceSession(raw, user?.openId);
}
export const commandTransport = createCommandTransport({ session: commandSession });
export const commandTasks = new CommandTaskClient(AsyncStorage, commandTransport);
