import React, { createContext } from "react";
import storage, { fixture } from "./command-home-browser-boundaries";
export * from "./command-home-browser-boundaries";
export default {
  async getItem(key: string) {
    if (key === "higgins_user_name" && fixture.rejectName) throw new Error("SYNTHETIC_BOOT_STORAGE_REJECTION");
    return storage.getItem(key);
  },
  setItem: storage.setItem, removeItem: storage.removeItem,
};
export const USER_NAME_KEY = "higgins_user_name";
export const GestureHandlerRootView = ({ children }: any) => <div>{children}</div>;
export const SafeAreaProvider = ({ children }: any) => <>{children}</>;
export const SafeAreaFrameContext = createContext({ x: 0, y: 0, width: 320, height: 900 });
export const SafeAreaInsetsContext = createContext({ top: 0, right: 0, bottom: 0, left: 0 });
export const initialWindowMetrics = null;
export const StatusBar = () => null;
export const Stack: any = ({ initialRouteName }: any) => <div data-root-route={initialRouteName}>{initialRouteName}</div>;
Stack.Screen = () => null;
export const remapProps = () => {};
export const initManusRuntime = () => {};
export const subscribeSafeAreaInsets = () => () => {};
export const isDevice = false;
export const setNotificationHandler = () => {};
export const getPermissionsAsync = async () => ({ status: "denied" });
export const getExpoPushTokenAsync = async () => { throw new Error("NATIVE_PUSH_BOUNDARY_DENIED"); };
export const addNotificationReceivedListener = () => ({ remove() {} });
export const addNotificationResponseReceivedListener = addNotificationReceivedListener;
export const useReducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const FadeIn = { duration: () => ({}) };
export const FadeOut = FadeIn;
export const withRepeat = (value: any) => value;
export const withSequence = (...values: any[]) => values[0];
export const Easing = { inOut: (value: any) => value, ease: (value: any) => value, out: (value: any) => value, cubic: (value: any) => value };
export const LinearGradient = ({ children }: any) => <div>{children}</div>;
