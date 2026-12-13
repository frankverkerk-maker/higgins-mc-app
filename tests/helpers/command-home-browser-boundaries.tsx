import React from "react";
// @ts-expect-error Installed RN-web ships JS without declarations; tests use its real browser layout.
import { View as WebView } from "react-native-web";
// @ts-expect-error Same installed external platform boundary.
export * from "react-native-web";

// Only platform/storage/image/navigation boundaries. Dashboard, language/theme,
// tRPC, React Query, Auth, device-session manager and transport remain real.
export const fixture: any = {
  values: new Map<string, string>(), routes: [], effects: [], storageReads: [], storageWrites: [],
};
(globalThis as any).__commandHomeBoundary = fixture;
const storage = {
  async getItem(key: string) {
    fixture.storageReads.push(key);
    if (key === "@higgins_weather_coords" && fixture.holdWeatherRead) {
      await new Promise<void>(resolve => { fixture.releaseWeatherRead = resolve; });
    }
    return fixture.values.get(key) ?? null;
  },
  async setItem(key: string, value: string) { fixture.storageWrites.push(key); fixture.values.set(key, value); },
  async removeItem(key: string) { fixture.storageWrites.push(key); fixture.values.delete(key); },
};
export default storage;
export const router = {
  push(route: unknown) { fixture.routes.push(route); },
  replace(route: unknown) { fixture.routes.push(route); },
};
export const useRouter = () => router;
export const useLocalSearchParams = () => ({});
export const SafeAreaView = WebView;
export function ImageBackground({ children, style }: any) {
  // CDN/native image decoding is an external boundary, never requested.
  return <WebView style={style}>{children}</WebView>;
}
export function Image({ style }: any) { return <WebView accessibilityLabel="Synthetic image boundary" style={style} />; }
export const getItemAsync = async (_key: string) => { fixture.effects.push("native-secure-read"); return null; };
export const setItemAsync = async () => { fixture.effects.push("native-secure-write"); };
export const deleteItemAsync = async () => { fixture.effects.push("native-secure-delete"); };
export const ImpactFeedbackStyle = { Light: "light" };
export const NotificationFeedbackType = { Success: "success" };
export const impactAsync = async () => { fixture.effects.push("haptic"); };
export const notificationAsync = impactAsync;
export const canOpenURL = async () => false;
export const openURL = async () => { fixture.effects.push("external-open-url"); throw new Error("EXTERNAL_LINKING_DENIED"); };
export const vars = (value: any) => value;
export const colorScheme = { set() {} };
export const useSharedValue = (value: any) => ({ value });
export const useAnimatedStyle = (callback: any) => callback();
export const withTiming = (value: any) => value;
export const withSpring = withTiming;
export const withDelay = (_delay: any, value: any) => value;
export const runOnJS = (value: any) => value;
