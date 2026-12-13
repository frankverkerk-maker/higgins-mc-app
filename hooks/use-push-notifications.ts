/** Native push registration uses the existing personal tRPC transport.
 * A durable claim precedes every POST: an uncertain receipt is never replayed,
 * including after resume/reload. MC alone supplies the owner; local names do not.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation } from "@tanstack/react-query";
import { Platform, AppState } from "react-native";
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import Constants from "expo-constants";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useRouter } from "expo-router";
import { useLanguage } from "@/lib/language-provider";
import { getApiBaseUrl } from "@/constants/oauth";
import { createTRPCClient } from "@/lib/trpc";
import { mcDeviceSessions } from "@/lib/mc-device-session-runtime";
import * as Auth from "@/lib/_core/auth";
import { runOwnerStorageOperation } from "@/lib/owner-storage-queue";

const CLAIM_PREFIX = "higgins_push_registration_v2:";
const REGISTRATION_TIMEOUT_MS = 15_000;
type Registration = { token: string; platform: string; language: string };
type Claim = Registration & { version: 2; owner: string; endpoint: string; attemptedAt: number; state: "pending" | "acknowledged" };
const registrationEndpoint = () => `${getApiBaseUrl().replace(/\/$/, "")}/api/trpc`;
// Shared across concurrent root mounts; persistence is still the reload barrier.
const flights = new Map<string, Promise<void>>();

if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowAlert: true, shouldPlaySound: true,
      shouldSetBadge: true, shouldShowBanner: true, shouldShowList: true }),
  });
}

export function usePushNotifications() {
  const [pushState, setPushState] = useState<{ token: string | null; permission: string; context: string }>({ token: null, permission: "unknown", context: "" });
  const router = useRouter();
  const { language } = useLanguage();
  const epoch = useSyncExternalStore(mcDeviceSessions.subscribeSessionChanges, mcDeviceSessions.getSessionEpoch, mcDeviceSessions.getSessionEpoch);
  const endpoint = registrationEndpoint();
  const generation = Auth.getAuthGeneration();
  const displayContext = JSON.stringify([language, epoch, generation, endpoint]);
  const context = useRef({ language, epoch, generation, endpoint });
  context.current = { language, epoch, generation, endpoint };
  const { mutateAsync } = useMutation({
    retry: false,
    // Never enqueue a paused offline mutation for later automatic delivery.
    networkMode: "always",
    mutationFn: ({ input, signal, current }: { input: Registration; signal: AbortSignal; current: () => boolean }) => {
      if (!current() || signal.aborted) throw new Error("PUSH_CONTEXT_CHANGED");
      // Same canonical personal splitLink, with invocation fences at header and fetch time.
      return createTRPCClient({ isCurrent: current }).higgins.registerPushToken.mutate(input, { signal });
    },
  });
  const mutateRef = useRef(mutateAsync); mutateRef.current = mutateAsync;
  const routerRef = useRef(router); routerRef.current = router;

  useEffect(() => {
    if (Platform.OS === "web") return;
    const captured = { ...context.current };
    const capturedDisplay = JSON.stringify([captured.language, captured.epoch, captured.generation, captured.endpoint]);
    const setPushToken = (token: string | null) => setPushState(previous => ({ token, permission: previous.context === capturedDisplay ? previous.permission : "unknown", context: capturedDisplay }));
    const setPermissionStatus = (permission: string) => setPushState(previous => ({ token: previous.context === capturedDisplay ? previous.token : null, permission, context: capturedDisplay }));
    let active = true, busy = false, navigationReady = false;
    let coldStartTimer: ReturnType<typeof setTimeout> | undefined;
    const controllers = new Set<AbortController>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const current = () => active && context.current.language === captured.language &&
      Auth.getAuthGeneration() === captured.generation && mcDeviceSessions.getSessionEpoch() === captured.epoch && registrationEndpoint() === captured.endpoint;
    const stop = () => {
      active = false; navigationReady = false;
      if (coldStartTimer !== undefined) clearTimeout(coldStartTimer);
      for (const timer of timers) clearTimeout(timer);
      for (const controller of controllers) controller.abort();
    };
    const invalidate = () => { stop(); setPushToken(null); setPermissionStatus("unknown"); };
    const unsubscribeAuth = Auth.subscribeAuthChanges(invalidate);
    const unsubscribeMC = mcDeviceSessions.subscribeSessionChanges(invalidate);

    async function reconcile() {
      if (!current() || busy || !Device.isDevice) return;
      busy = true;
      try {
        const session = await mcDeviceSessions.session();
        if (!current() || !session.owner || !session.headers["x-higgins-device-session"]) return;
        navigationReady = true;
        if (Platform.OS === "android") {
          await Notifications.setNotificationChannelAsync("higgins-default", { name: "Higgins Notificaties", importance: Notifications.AndroidImportance.MAX,
            vibrationPattern: [0, 150, 100, 150], lightColor: "#00D4D4", sound: "default" });
          if (!current()) return;
          await Notifications.setNotificationChannelAsync("higgins-approvals", { name: "Goedkeuringen", importance: Notifications.AndroidImportance.HIGH,
            vibrationPattern: [0, 250, 150, 250], lightColor: "#00D4D4" });
          if (!current()) return;
        }
        let { status } = await Notifications.getPermissionsAsync();
        if (!current()) return;
        setPermissionStatus(status);
        if (status !== "granted") {
          ({ status } = await Notifications.requestPermissionsAsync());
          if (!current()) return;
          setPermissionStatus(status);
        }
        if (status !== "granted") { setPushToken(null); return; }
        const projectId = Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;
        const tokenData = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
        if (!current() || typeof tokenData.data !== "string" || !tokenData.data.trim()) return;
        const input: Registration = { token: tokenData.data, language: captured.language, platform: Platform.OS };
        const endpoint = captured.endpoint;
        // An unusable native endpoint must not consume a claim or fabricate a route.
        if (!/^https?:\/\//.test(endpoint)) return;
        const key = CLAIM_PREFIX + encodeURIComponent(JSON.stringify([session.owner, input.language, endpoint, input.platform, input.token]));
        setPushToken(input.token);
        if (flights.has(key)) { await flights.get(key); return; }
        const work = async () => {
          const claim: Claim = { ...input, version: 2, owner: session.owner, endpoint, attemptedAt: Date.now(), state: "pending" };
          const claimed = await runOwnerStorageOperation(AsyncStorage, async () => {
            if (!current()) return false;
            // Any existing bytes fail closed. Invalid/old pending bytes are NOT retry permission.
            if (await AsyncStorage.getItem(key) !== null || !current()) return false;
            await AsyncStorage.setItem(key, JSON.stringify(claim));
            return current();
          });
          if (!claimed || !current()) return;
          const latest = await mcDeviceSessions.session();
          if (!current() || latest.owner !== session.owner) return;
          const controller = new AbortController(); controllers.add(controller);
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new Error("PUSH_REGISTRATION_TIMEOUT")); }, REGISTRATION_TIMEOUT_MS);
            timers.add(timer);
          });
          let onAbort: (() => void) | undefined;
          const cancelled = new Promise<never>((_, reject) => {
            onAbort = () => reject(new Error("PUSH_CONTEXT_CHANGED"));
            controller.signal.addEventListener("abort", onAbort, { once: true });
          });
          try {
            const result = await Promise.race([mutateRef.current({ input, signal: controller.signal, current }), timeout, cancelled]);
            if (!current() || result?.success !== true) return;
            await runOwnerStorageOperation(AsyncStorage, async () => {
              if (current()) await AsyncStorage.setItem(key, JSON.stringify({ ...claim, state: "acknowledged" }));
            });
          } finally {
            if (timer !== undefined) { clearTimeout(timer); timers.delete(timer); }
            if (onAbort) controller.signal.removeEventListener("abort", onAbort);
            controllers.delete(controller);
          }
        };
        const flight = work(); flights.set(key, flight);
        try { await flight; } finally { if (flights.get(key) === flight) flights.delete(key); }
      } catch {
        // No raw errors, tokens, titles, headers or provider bodies in diagnostics.
        // A pending claim intentionally survives rejection; receipt remains unknown.
      } finally { busy = false; }
    }
    function handleTap(data: unknown) {
      if (!current() || !navigationReady || !data || typeof data !== "object") return;
      const type = (data as { type?: unknown }).type;
      const route = type === "chat" ? "/(tabs)/chat" : type === "agent_update" ? "/(tabs)/agents" : "/(tabs)";
      routerRef.current.push(route as never);
    }
    const received = Notifications.addNotificationReceivedListener(() => { /* foreground handler owns display */ });
    const responses = Notifications.addNotificationResponseReceivedListener(response => handleTap(response.notification.request.content.data));
    const lastResponse = Notifications.getLastNotificationResponse();
    if (lastResponse) coldStartTimer = setTimeout(() => handleTap(lastResponse.notification.request.content.data), 500);
    const appState = AppState.addEventListener("change", next => {
      if (next === "active" && current()) void reconcile();
    });
    void reconcile();
    return () => { stop(); unsubscribeAuth(); unsubscribeMC(); received.remove(); responses.remove(); appState.remove(); };
  }, [language, epoch, endpoint]);

  return { pushToken: pushState.context === displayContext ? pushState.token : null,
    permissionStatus: pushState.context === displayContext ? pushState.permission : "unknown" };
}
