import { useSyncExternalStore } from "react";
import * as Auth from "./_core/auth";
import { mcDeviceSessions } from "./mc-device-session-runtime";

/** Local lifecycle only; never sent to MC as identity, scope or authority. */
export function getOwnerSessionEpoch(): string {
  return `${Auth.getAuthGeneration()}:${mcDeviceSessions.getSessionEpoch()}`;
}
export function subscribeOwnerSessionChanges(listener: () => void) {
  const stopAuth = Auth.subscribeAuthChanges(listener);
  const stopMC = mcDeviceSessions.subscribeSessionChanges(listener);
  return () => { stopAuth(); stopMC(); };
}
export function useOwnerSessionEpoch() {
  return useSyncExternalStore(subscribeOwnerSessionChanges, getOwnerSessionEpoch, () => "0:0");
}
