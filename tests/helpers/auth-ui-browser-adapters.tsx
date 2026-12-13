import React from "react";

export const fixture: any = {
  values: new Map<string, string>(), secure: new Map<string, string>(), events: [],
  user: null, owner: "owner-fixture-A", failRead: false, failWrite: false,
  picker: null, picked: 0, plays: 0, removes: 0, nativeReads: 0,
  speech: null, clone: null, routes: [],
};
(globalThis as any).__authFixture = fixture;
export const Platform = { OS: "web" };
export const StyleSheet = { create: (value: any) => value, flatten: (value: any) => value };
function flat(value: any): any {
  if (Array.isArray(value)) return Object.assign({}, ...value.map(flat));
  if (!value || typeof value === "function") return {};
  const copy = { ...value };
  for (const k of ["transform", "shadowOffset", "shadowColor", "shadowOpacity", "shadowRadius", "fontFamily"]) delete copy[k];
  return copy;
}
export function View({ children, style, accessibilityRole }: any) { return <div role={accessibilityRole} style={flat(style)}>{children}</div>; }
export function Text({ children, style, accessibilityRole }: any) { return <span role={accessibilityRole} style={flat(style)}>{children}</span>; }
export function Pressable({ children, onPress, disabled, style, accessibilityRole }: any) { return <button role={accessibilityRole} disabled={disabled} onClick={onPress} style={flat(typeof style === "function" ? style({ pressed: false }) : style)}>{children}</button>; }
export function TextInput({ value, onChangeText, onSubmitEditing, placeholder, style }: any) { return <input value={value} placeholder={placeholder} style={flat(style)} onChange={event => onChangeText?.(event.target.value)} onKeyDown={event => { if (event.key === "Enter") onSubmitEditing?.(); }} />; }
export function Switch({ value, onValueChange }: any) { return <input type="checkbox" checked={value} onChange={() => onValueChange?.(!value)} />; }
export const ScrollView = View;
export const KeyboardAvoidingView = View;
export const SafeAreaView = View;
export const ThemedView = View;
export const ScreenContainer = View;
export const AppBackground = View;
export const ActivityIndicator = () => <span>loading</span>;
export const Image = () => <span>logo</span>;
export const VoiceWaveform = () => <span>waveform</span>;
export const SiriShortcutsSettings = () => <span>Siri fixture</span>;
export const Alert = { alert: () => { throw new Error("WEB_ALERT_MUST_NOT_BE_USED"); } };

export const storage = {
  async getItem(key: string) { if (fixture.failRead) throw new Error("fixture read rejected"); return fixture.values.get(key) ?? null; },
  async setItem(key: string, value: string) { fixture.events.push(["set", key]); if (fixture.failWrite) throw new Error("fixture write rejected"); fixture.values.set(key, value); },
  async removeItem(key: string) { fixture.events.push(["remove", key]); fixture.values.delete(key); },
  async multiRemove(keys: string[]) { for (const key of keys) await storage.removeItem(key); },
};
export const getItemAsync = async (key: string) => fixture.secure.get(key) ?? null;
export const setItemAsync = async (key: string, value: string) => { fixture.secure.set(key, value); };
export const deleteItemAsync = async (key: string) => { fixture.events.push(["secure-delete", key]); fixture.secure.delete(key); };
export const ImpactFeedbackStyle = { Light: "light", Medium: "medium" };
export const NotificationFeedbackType = { Warning: "warning", Success: "success", Error: "error" };
export const impactAsync = async () => { fixture.events.push(["haptic"]); };
export const notificationAsync = impactAsync;
export const router = { replace: (path: string) => { fixture.routes.push(path); } };
export const useRouter = () => router;
export const useLocalSearchParams = () => fixture.params ?? {};
export const getInitialURL = async () => null;
export const getDocumentAsync = async () => { fixture.picked += 1; return fixture.picker ?? { canceled: true }; };
export const EncodingType = { Base64: "base64" };
export const cacheDirectory = "fixture://cache/";
export const readAsStringAsync = async () => { fixture.nativeReads += 1; throw new Error("NATIVE_READER_ON_WEB"); };
export const writeAsStringAsync = async () => {};
export const setAudioModeAsync = async () => {};
export const createAudioPlayer = () => ({
  play() { fixture.plays += 1; }, remove() { fixture.removes += 1; }, addListener() {},
});
export const useSharedValue = (value: any) => ({ value });
export const useAnimatedStyle = (callback: any) => callback();
export const withTiming = (value: any) => value;
export const withSpring = withTiming;
export const withDelay = (_: any, value: any) => value;
export const runOnJS = (value: any) => value;
export const queryClient = { async cancelQueries() { fixture.events.push(["cancelQueries"]); }, clear() { fixture.events.push(["clearQueries"]); } };
export const useQueryClient = () => queryClient;
export const Linking = { async openURL(url: string) { fixture.events.push(["openURL", url]); } };
export async function commandSession() { if (!fixture.owner) throw new Error("auth"); return { owner: fixture.owner, headers: { "x-higgins-device-session": "opaque-fixture-only" } }; }
export const commandTasks = { async clearOwner(owner: string) { fixture.events.push(["clearOwner", owner]); } };
export const trpc = { higgins: {
  speak: { useMutation: () => ({ mutateAsync: async (input: any) => { fixture.events.push(["speak", input]); return fixture.speech ? fixture.speech(input) : { success: true, audioBase64: "AA==" }; } }) },
  voiceClone: { useMutation: () => ({ mutateAsync: async (input: any) => { fixture.events.push(["clone", input]); return fixture.clone ? fixture.clone(input) : { success: true, voiceId: "voice-fixture-only" }; } }) },
} };
export const SESSION_TOKEN_KEY = "fixture-app-session";
export const USER_INFO_KEY = "fixture-user-cache";
export const getApiBaseUrl = () => "https://app.invalid";
export const MC_TEAM_FEED_URL_KEY = "fixture-feed";

export default Object.assign(storage, { View });
