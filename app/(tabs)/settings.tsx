import { useState, useEffect, useRef, useCallback } from "react";
import { View, Text, ScrollView, StyleSheet, Platform, Pressable, Switch, TextInput, ActivityIndicator, Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { ScreenContainer } from "@/components/screen-container";
import { AppBackground } from "@/components/app-background";
import { useLanguage } from "@/lib/language-provider";
import { type Language, LANGUAGE_NAMES, LANGUAGE_FLAGS } from "@/lib/i18n";
import { MC_TEAM_FEED_URL_KEY } from "@/lib/team-feed";
import { SiriShortcutsSettings } from "@/components/siri-shortcuts-settings";
import { USER_NAME_KEY } from "@/app/onboarding";
import { trpc } from "@/lib/trpc";
import { createAudioPlayer, setAudioModeAsync } from "expo-audio";
import type { AudioPlayer } from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import { VoiceWaveform } from "@/components/voice-waveform";
import * as DocumentPicker from "expo-document-picker";
import * as SecureStore from "expo-secure-store";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import * as Auth from "@/lib/_core/auth";
import { commandSession, commandTasks } from "@/lib/command-task-runtime";
import { mcDeviceSessions } from "@/lib/mc-device-session-runtime";
import { McDeviceSettings } from "@/components/mc-device-settings";
import { cleanupLocalSession, ownerVoiceCloneKey } from "@/lib/local-session-cleanup";
import { runOwnerStorageOperation } from "@/lib/owner-storage-queue";
import { readPickedFileBase64 } from "@/lib/picked-file";

// ─── Design tokens ────────────────────────────────────────────────────────────
const C = {
  bg:         "#0A0C0E",
  surface:    "#111418",
  surface2:   "#161B21",
  border:     "#1E2530",
  cyan:       "#00D4D4",
  cyanDim:    "rgba(0,212,212,0.12)",
  cyanBorder: "rgba(0,212,212,0.25)",
  text:       "#E8EDF2",
  muted:      "#8B96A5",
  green:      "#00D4A0",
  greenDim:   "rgba(0,212,160,0.15)",
  red:        "#F87171",
  redDim:     "rgba(248,113,113,0.12)",
  redBorder:  "rgba(248,113,113,0.25)",
};
const FONT      = Platform.OS === "ios" ? "Avenir" : undefined;
const FONT_BOLD = Platform.OS === "ios" ? "Avenir-Heavy" : undefined;

function haptic(style: Haptics.ImpactFeedbackStyle = Haptics.ImpactFeedbackStyle.Light) {
  if (Platform.OS !== "web") {
    void AsyncStorage.getItem(SETTINGS_HAPTIC_KEY).then(value => value === "false" ? undefined : Haptics.impactAsync(style)).catch(() => {});
  }
}

function hapticNotification(type: Haptics.NotificationFeedbackType) {
  if (Platform.OS !== "web") {
    void AsyncStorage.getItem(SETTINGS_HAPTIC_KEY).then(value => value === "false" ? undefined : Haptics.notificationAsync(type)).catch(() => {});
  }
}

function SettingsToggle({ value, label, onChange }: { value: boolean; label: string; onChange: () => void }) {
  if (Platform.OS !== "web") return <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: C.cyan, false: C.border }} thumbColor={value ? "#0A0C0E" : "#E8EDF2"} />;
  return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value }} onPress={onChange} style={{ minWidth: 48, minHeight: 44, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
    <View style={{ width: 40, height: 20, borderRadius: 10, backgroundColor: value ? C.cyan : C.border, justifyContent: "center", paddingHorizontal: 2 }}>
      <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: value ? "#0A0C0E" : "#E8EDF2", alignSelf: value ? "flex-end" : "flex-start" }} />
    </View>
  </Pressable>;
}

const LOCATION_KEY = "@higgins_weather_location";

// AsyncStorage keys for persisted settings
const SETTINGS_NOTIFICATIONS_KEY = "@higgins_settings_notifications";
const SETTINGS_BRIEFING_KEY = "@higgins_settings_briefing";
const SETTINGS_HAPTIC_KEY = "@higgins_settings_haptic";
const SETTINGS_VOICE_AUTOPLAY_KEY = "@higgins_settings_voice_autoplay";

// Voice preview agents
const VOICE_PREVIEW_AGENTS = [
  { name: "Higgins", emoji: "🎩", desc: "Clyde — deep, authoritative" },
  { name: "Nathalie", emoji: "👩‍💼", desc: "Rachel — warm, professional" },
  { name: "Warren", emoji: "📊", desc: "Josh — calm, analytical" },
  { name: "Gary", emoji: "🎨", desc: "Antoni — energetic, creative" },
  { name: "Elon", emoji: "⚙️", desc: "Arnold — direct, technical" },
  { name: "Victoria", emoji: "📈", desc: "Bella — confident, strategic" },
  { name: "Morgan", emoji: "💰", desc: "Sam — steady, precise" },
] as const;

export default function SettingsScreen() {
  const { t, language, setLanguage } = useLanguage();
  const router = useRouter();
  const account = useAuth();
  const queryClient = useQueryClient();
  const [localName, setLocalName] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const logoutPending = useRef(false);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const mounted = useRef(true);
  const previewGeneration = useRef(0);
  const previewPending = useRef(false);
  const localText = (nl: string, de: string, en: string) => language === "de" ? de : language === "en" ? en : nl;
  const [notifications, setNotifications] = useState(true);
  const [briefingEnabled, setBriefingEnabled] = useState(true);
  const [hapticEnabled, setHapticEnabled] = useState(true);
  const [voiceAutoPlay, setVoiceAutoPlay] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState<string | null>(null);
  const previewPlayerRef = useRef<AudioPlayer | null>(null);
  const speakMutation = trpc.higgins.speak.useMutation();
  const [locationInput, setLocationInput] = useState("Bottighofen, CH");
  const [locationSaving, setLocationSaving] = useState(false);
  const [locationSaved, setLocationSaved] = useState(false);

  // MC Team-feed URL (operator-instelling)
  const [feedInput, setFeedInput] = useState("");
  const [feedSaving, setFeedSaving] = useState(false);
  const [feedStatus, setFeedStatus] = useState<"unknown" | "connected" | "fallback" | "empty">("empty");

  useEffect(() => {
    mounted.current = true;
    const read = (key: string, apply: (value: string) => void) => {
      void AsyncStorage.getItem(key).then(value => {
        if (mounted.current && value !== null) apply(value);
      }).catch(() => {
        if (mounted.current) setNotice(localText("Lokale instellingen konden niet worden geladen.", "Lokale Einstellungen konnten nicht geladen werden.", "Local settings could not be loaded."));
      });
    };
    read(USER_NAME_KEY, setLocalName);
    read(LOCATION_KEY, setLocationInput);
    read(MC_TEAM_FEED_URL_KEY, value => { setFeedInput(value); setFeedStatus("unknown"); });
    read(SETTINGS_NOTIFICATIONS_KEY, value => setNotifications(value === "true"));
    read(SETTINGS_BRIEFING_KEY, value => setBriefingEnabled(value === "true"));
    read(SETTINGS_HAPTIC_KEY, value => setHapticEnabled(value === "true"));
    read(SETTINGS_VOICE_AUTOPLAY_KEY, value => setVoiceAutoPlay(value === "true"));
    const stop = () => {
      ++previewGeneration.current;
      previewPending.current = false;
      const player = previewPlayerRef.current;
      previewPlayerRef.current = null;
      if (player) { try { player.remove(); } catch { /* device cleanup only */ } }
    };
    const unsubscribe = Auth.subscribeAuthChanges(() => {
      stop();
      if (mounted.current) { setPreviewLoading(null); setPreviewPlaying(null); setSessionEpoch(value => value + 1); }
    });
    return () => { mounted.current = false; unsubscribe(); stop(); };
  }, []);

  const playVoicePreview = useCallback(async (agentName: string) => {
    if (logoutPending.current) return;
    if (previewPlaying === agentName || previewLoading === agentName) {
      ++previewGeneration.current;
      previewPending.current = false;
      const player = previewPlayerRef.current;
      previewPlayerRef.current = null;
      if (player) { try { player.remove(); } catch {} }
      setPreviewPlaying(null);
      setPreviewLoading(null);
      return;
    }
    if (previewPending.current) return;
    previewPending.current = true;
    const id = ++previewGeneration.current;
    const authGeneration = Auth.getAuthGeneration();
    const current = () => mounted.current && id === previewGeneration.current && authGeneration === Auth.getAuthGeneration() && !logoutPending.current;
    const old = previewPlayerRef.current;
    previewPlayerRef.current = null;
    if (old) { try { old.remove(); } catch {} }
    setPreviewPlaying(null);
    setPreviewLoading(agentName);
    try {
      // Local record is only used to require the existing device-session path;
      // authoritative personal authorization stays with the existing MC server.
      await commandSession();
      if (!current()) return;
      await setAudioModeAsync({ playsInSilentMode: true });
      if (!current()) return;
      const sampleTexts: Record<string, string> = {
        Higgins: "Good afternoon, sir. I am Higgins, your Chief of Staff. How may I be of service today?",
        Nathalie: "Goedemiddag. Ik ben Nathalie, uw persoonlijke manager. Wat kan ik voor u betekenen?",
        Warren: "The markets are showing interesting patterns today. Let me analyze the data for you.",
        Gary: "I have three creative campaign ideas ready for your review. Shall we dive in?",
        Elon: "System diagnostics complete. All infrastructure components are operating at optimal capacity.",
        Victoria: "The quarterly sales figures are in. Revenue is up twelve percent year over year.",
        Morgan: "Your portfolio allocation has been rebalanced according to the latest risk parameters.",
      };
      const result = await speakMutation.mutateAsync({ text: sampleTexts[agentName] || `Hello, I am ${agentName}. This is my voice.`, agentName });
      if (!current()) return;
      if (!result.success || !result.audioBase64) throw new Error("PREVIEW_NOT_CONFIRMED");
      let source: string;
      if (Platform.OS !== "web" && FileSystem.cacheDirectory) {
        source = `${FileSystem.cacheDirectory}preview_${agentName}.mp3`;
        await FileSystem.writeAsStringAsync(source, result.audioBase64, { encoding: FileSystem.EncodingType.Base64 });
      } else source = `data:audio/mpeg;base64,${result.audioBase64}`;
      if (!current()) return;
      const player = createAudioPlayer(source);
      previewPlayerRef.current = player;
      setPreviewPlaying(agentName);
      player.addListener("playbackStatusUpdate", status => {
        if (status.didJustFinish) {
          try { player.remove(); } catch {}
          if (previewPlayerRef.current === player) {
            previewPlayerRef.current = null;
            if (current()) setPreviewPlaying(null);
          }
        }
      });
      player.play();
    } catch {
      if (current()) {
        setPreviewPlaying(null);
        setNotice(localText("Stemvoorbeeld niet bevestigd. MC-aanmelding of providercontrole nodig; ontvangst kan onbekend zijn. Niet automatisch herhaald.", "Stimmprobe nicht bestätigt. MC-Anmeldung oder Anbieterprüfung erforderlich; Empfang möglicherweise unbekannt. Nicht automatisch wiederholt.", "Voice preview not confirmed. MC sign-in or provider check required; receipt may be unknown. Not automatically retried."));
      }
    } finally {
      if (current()) { previewPending.current = false; setPreviewLoading(null); }
    }
  }, [previewPlaying, previewLoading, speakMutation, language]);

  const feedPending = useRef(false);
  const locationPending = useRef(false);
  const locationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (locationTimer.current) clearTimeout(locationTimer.current); }, []);
  const saveFeedUrl = async () => {
    if (feedPending.current || logoutPending.current) return;
    const generation = Auth.getAuthGeneration();
    const url = feedInput.trim();
    feedPending.current = true;
    setFeedSaving(true);
    try {
      if (url) {
        const parsed = new URL(url);
        const nativePrivateHttp = Platform.OS !== "web" && parsed.protocol === "http:" && /^(localhost|127\.|10\.|192\.168\.|100\.)/.test(parsed.hostname);
        if ((parsed.protocol !== "https:" && !nativePrivateHttp) || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/api/app/team-feed") throw new Error("FEED_URL_INVALID");
      }
      await AsyncStorage.setItem(MC_TEAM_FEED_URL_KEY, url);
      if (mounted.current && generation === Auth.getAuthGeneration()) {
        // Saving a URL is not a health check. Do not issue arbitrary GETs whose
        // side effects/contract have not been established. The feed consumer
        // validates the real response with its existing shared schema.
        setFeedStatus(url ? "unknown" : "empty");
        setNotice(localText("Feedvoorkeur opgeslagen; bereikbaarheid niet getest.", "Feed-Einstellung gespeichert; Erreichbarkeit nicht geprüft.", "Feed preference saved; reachability not checked."));
      }
    } catch {
      if (mounted.current && generation === Auth.getAuthGeneration()) setNotice(localText("Feed-URL niet opgeslagen. Gebruik het bestaande /api/app/team-feed-adres; op web is HTTPS vereist.", "Feed-URL nicht gespeichert. Bestehende /api/app/team-feed-Adresse verwenden; Web erfordert HTTPS.", "Feed URL not saved. Use the existing /api/app/team-feed address; HTTPS is required on web."));
    } finally { feedPending.current = false; if (mounted.current) setFeedSaving(false); }
  };

  const saveLocation = async () => {
    if (!locationInput.trim() || locationPending.current || logoutPending.current) return;
    locationPending.current = true;
    setLocationSaving(true);
    const generation = Auth.getAuthGeneration();
    const current = () => mounted.current && generation === Auth.getAuthGeneration() && !logoutPending.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const query = encodeURIComponent(locationInput.trim());
      const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${query}&count=1&language=${language}&format=json`, { signal: controller.signal });
      if (!res.ok) throw new Error("GEOCODER_UNAVAILABLE");
      const data = await res.json();
      const r = data?.results?.[0];
      if (!r || typeof r.name !== "string" || !Number.isFinite(r.latitude) || !Number.isFinite(r.longitude) || Math.abs(r.latitude) > 90 || Math.abs(r.longitude) > 180) throw new Error("GEOCODER_INVALID_RESULT");
      if (!current()) return;
      const country = typeof r.country_code === "string" ? r.country_code.toUpperCase() : typeof r.country === "string" ? r.country : "";
      const locName = `${r.name}, ${country}`;
      const coords = { lat: r.latitude, lon: r.longitude, name: locName };
      await AsyncStorage.multiSet([[LOCATION_KEY, locName], ["@higgins_weather_coords", JSON.stringify(coords)]]);
      if (!current()) return;
      setLocationInput(locName);
      setLocationSaved(true);
      if (locationTimer.current) clearTimeout(locationTimer.current);
      locationTimer.current = setTimeout(() => { if (current()) setLocationSaved(false); }, 2500);
      haptic(Haptics.ImpactFeedbackStyle.Medium);
    } catch {
      if (current()) setNotice(localText("Locatie niet bevestigd of niet opgeslagen.", "Ort nicht bestätigt oder nicht gespeichert.", "Location not confirmed or not saved."));
    } finally { clearTimeout(timer); locationPending.current = false; if (mounted.current) setLocationSaving(false); }
  };

  const togglePending = useRef(new Set<string>());
  const handleToggle = async (setter: (value: boolean) => void, value: boolean, storageKey: string) => {
    if (togglePending.current.has(storageKey) || logoutPending.current) return;
    togglePending.current.add(storageKey);
    try {
      await AsyncStorage.setItem(storageKey, String(!value));
      if (!logoutPending.current && mounted.current) setter(!value);
    } catch {
      setNotice(localText("Voorkeur niet opgeslagen.", "Einstellung nicht gespeichert.", "Preference not saved."));
    } finally { togglePending.current.delete(storageKey); }
  };

  const confirmLogout = async () => {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setLoggingOut(true);
    setLogoutConfirm(false);
    // Fence immediately; capture the old stored owner before queueing its purge.
    const deviceLogout = mcDeviceSessions.logout().then(
      owner => ({ owner, failed: false }),
      () => ({ owner: null, failed: true }),
    );
    Auth.invalidateAuthState();
    try {
      const captured = await deviceLogout;
      const owner = captured.owner;
      await queryClient.cancelQueries();
      queryClient.clear();
      const results = await Promise.allSettled([
        account.logout(),
        cleanupLocalSession({
          owner,
          storage: AsyncStorage,
          removeDeviceSession: async () => {
            if (captured.failed) throw new Error("MC_SESSION_PURGE_UNCONFIRMED");
          },
          clearOwnerRequests: async activeOwner => {
            // The command owner implements this on the existing client so late
            // persist operations cannot resurrect a removed owner's outbox.
            const client = commandTasks as typeof commandTasks & { clearOwner?: (owner: string) => Promise<void> };
            if (!client.clearOwner) throw new Error("OWNER_OUTBOX_CLEANUP_UNAVAILABLE");
            await client.clearOwner(activeOwner);
          },
        }),
      ]);
      if (results.some(result => result.status === "rejected")) throw new Error("LOCAL_LOGOUT_INCOMPLETE");
      const authResult = results[0];
      if (authResult.status === "fulfilled" && authResult.value && !authResult.value.serverEnded && Platform.OS === "web") {
        setNotice(localText("Lokale toegang verwijderd. De servercookie kon niet worden beëindigd; afmelding is nog niet volledig bevestigd.", "Lokaler Zugriff entfernt. Server-Cookie konnte nicht beendet werden; Abmeldung noch nicht vollständig bestätigt.", "Local access removed. The server cookie could not be ended; logout is not fully confirmed."));
        return;
      }
      router.replace("/onboarding");
    } catch {
      setNotice(localText("Lokale afmelding niet volledig bevestigd. Sommige gegevens konden niet worden verwijderd. Cloudtaken kunnen doorlopen.", "Lokale Abmeldung nicht vollständig bestätigt. Einige Daten konnten nicht entfernt werden. Cloud-Aufgaben können weiterlaufen.", "Local logout not fully confirmed. Some data could not be removed. Cloud tasks may continue."));
    } finally {
      logoutPending.current = false;
      if (mounted.current) setLoggingOut(false);
    }
  };

  const handleLogout = () => { if (!logoutPending.current) setLogoutConfirm(true); };

  return (
    <ScreenContainer containerClassName="bg-background">
      <AppBackground>
      <ScrollView
        style={{ flex: 1, backgroundColor: "transparent" }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
      >
        {/* ── Header ── */}
        <View style={s.header}>
          <View style={{ flex: 1 }}>
            <Text style={s.headerLabel}>{t.settings.preferences.toUpperCase()}</Text>
            <Text style={s.headerTitle}>{t.settings.title}</Text>
          </View>
        </View>

        {/* ── Profiel kaart ── */}
        <Pressable
          style={({ pressed }) => [s.profileCard, pressed && { opacity: 0.85 }]}
          onPress={() => haptic(Haptics.ImpactFeedbackStyle.Light)}
        >
          <View style={s.profileAvatar}>
            <Text style={s.profileAvatarText}>{(account.user?.name || localName || "?").slice(0, 2).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.profileName}>{account.user?.name || localName || localText("Niet aangemeld", "Nicht angemeldet", "Not signed in")}</Text>
            <Text style={s.profileEmail}>{account.user?.email || localText("Lokale naam is geen account- of MC-aanmelding", "Lokaler Name ist keine Konto- oder MC-Anmeldung", "A local name is not account or MC sign-in")}</Text>
          </View>
          <View style={s.profileBadge}>
            <Text style={s.profileBadgeText}>{account.user ? localText("Appaccount", "App-Konto", "App account") : localText("Lokaal", "Lokal", "Local")}</Text>
          </View>
        </Pressable>

        <McDeviceSettings language={language} />
        <View style={s.section}>
          {notice && <Text accessibilityRole="alert" style={[s.rowSub, { color: C.red, marginTop: 10 }]}>{notice}</Text>}
        </View>
        {/* ── Taal ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{t.settings.language.toUpperCase()}</Text>
          <View style={s.card}>
            {(["nl", "de", "en"] as Language[]).map((lang, i) => (
              <Pressable
                key={lang}
                accessibilityRole="button"
                accessibilityLabel={LANGUAGE_NAMES[lang]}
                accessibilityState={{ selected: language === lang }}
                style={({ pressed }) => [s.row, i > 0 && s.rowBorder, pressed && { opacity: 0.75 }]}
                onPress={() => { haptic(Haptics.ImpactFeedbackStyle.Medium); setLanguage(lang); }}
              >
                <View style={s.rowLeft}>
                  <Text style={{ fontSize: 22 }}>{LANGUAGE_FLAGS[lang]}</Text>
                  <Text style={[s.rowLabel, language === lang && { color: C.cyan }]}>{LANGUAGE_NAMES[lang]}</Text>
                </View>
                {language === lang && (
                  <View style={[s.connectedBadge, { backgroundColor: C.cyanDim }]}>
                    <View style={[s.statusDot, { backgroundColor: C.cyan }]} />
                    <Text style={[s.statusText, { color: C.cyan }]}>✓</Text>
                  </View>
                )}
              </Pressable>
            ))}
          </View>
        </View>

        {/* ── Locatie (weer) ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{localText("WEERLOCATIE", "WETTERSTANDORT", "WEATHER LOCATION")}</Text>
          <View style={s.card}>
            <View style={[s.row, { flexDirection: "column", alignItems: "flex-start", gap: 12 }]}>
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: "rgba(0,212,212,0.12)" }]}>
                  <Text style={{ fontSize: 14 }}>📍</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.rowLabel}>{localText("Voorkeursstad (lokaal)", "Bevorzugte Stadt (lokal)", "Preferred city (local)")}</Text>
                  <Text style={s.rowSub}>{localText("De huidige MC-weerbron gebruikt Bottighofen. Uw voorkeur verandert die bron niet.", "Die aktuelle MC-Wetterquelle nutzt Bottighofen. Ihre Präferenz ändert diese Quelle nicht.", "The current MC weather source uses Bottighofen. Your preference does not change that source.")}</Text>
                </View>
              </View>
              <View style={{ flexDirection: "row", gap: 10, width: "100%" }}>
                <TextInput
                  accessibilityLabel={localText("Voorkeursstad", "Bevorzugte Stadt", "Preferred city")}
                  style={[s.locationInput, { flex: 1, minWidth: 0, flexShrink: 1 }]}
                  value={locationInput}
                  onChangeText={setLocationInput}
                  placeholder={localText("Bijv. Baden-Baden, DE", "Zum Beispiel Baden-Baden, DE", "For example Baden-Baden, DE")}
                  placeholderTextColor={C.muted}
                  returnKeyType="done"
                  onSubmitEditing={saveLocation}
                  autoCorrect={false}
                  autoCapitalize="words"
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={localText("Voorkeursstad opslaan", "Bevorzugte Stadt speichern", "Save preferred city")}
                  accessibilityState={{ disabled: locationSaving, busy: locationSaving }}
                  style={({ pressed }) => [
                    s.locationSaveBtn,
                    locationSaved && { backgroundColor: C.green },
                    pressed && { opacity: 0.8 },
                  ]}
                  onPress={saveLocation}
                  disabled={locationSaving}
                >
                  {locationSaving ? (
                    <ActivityIndicator size="small" color={C.bg} />
                  ) : (
                    <Text style={s.locationSaveBtnText}>
                      {locationSaved ? "✓" : localText("Opslaan", "Speichern", "Save")}
                    </Text>
                  )}
                </Pressable>
              </View>
            </View>
          </View>
        </View>

        {/* ── Verbinding ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{t.settings.connection.toUpperCase()}</Text>
          <View style={s.card}>
            {/* MC Team-feed URL (operator) */}
            <View style={[s.row, { flexDirection: "column", alignItems: "flex-start", gap: 10 }]}>
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: C.cyanDim }]}>
                  <Text style={{ fontSize: 14 }}>🛰️</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.rowLabel}>{t.settings.mcFeedUrl}</Text>
                  <Text style={s.rowSub}>{localText("Bestaand /api/app/team-feed-adres. Opslaan is geen verbindingstest; HTTPS op web.", "Bestehende /api/app/team-feed-Adresse. Speichern ist kein Verbindungstest; HTTPS im Web.", "Existing /api/app/team-feed address. Saving is not a connection test; HTTPS on web.")}</Text>
                </View>
              </View>
              <View style={{ flexDirection: "row", gap: 10, width: "100%" }}>
                <TextInput
                  style={[s.locationInput, { flex: 1, minWidth: 0, flexShrink: 1 }]}
                  value={feedInput}
                  onChangeText={value => { setFeedInput(value); setFeedStatus("unknown"); }}
                  placeholder={t.settings.mcFeedUrlPlaceholder}
                  placeholderTextColor={C.muted}
                  returnKeyType="done"
                  onSubmitEditing={saveFeedUrl}
                  autoCorrect={false}
                  autoCapitalize="none"
                  keyboardType="url"
                />
                <Pressable
                  style={({ pressed }) => [s.locationSaveBtn, pressed && { opacity: 0.8 }]}
                  onPress={saveFeedUrl}
                  disabled={feedSaving}
                >
                  {feedSaving ? (
                    <ActivityIndicator size="small" color={C.bg} />
                  ) : (
                    <Text style={s.locationSaveBtnText}>{t.common.save}</Text>
                  )}
                </Pressable>
              </View>
              <View style={s.connectedBadge}>
                <View style={[s.statusDot, { backgroundColor: feedStatus === "connected" ? C.green : C.muted }]} />
                <Text style={[s.statusText, { color: feedStatus === "connected" ? C.green : C.muted }]}>
                  {feedStatus === "connected"
                    ? t.settings.mcFeedConnected
                    : feedStatus === "fallback"
                      ? t.settings.mcFeedFallback
                      : localText("Bereikbaarheid niet getest", "Erreichbarkeit nicht geprüft", "Reachability not checked")}
                </Text>
              </View>
            </View>

            {/* Mission Control */}
            <Pressable
              style={({ pressed }) => [s.row, s.rowBorder, pressed && { opacity: 0.75 }]}
              onPress={() => haptic(Haptics.ImpactFeedbackStyle.Light)}
            >
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: C.cyanDim }]}>
                  <Text style={{ fontSize: 14 }}>☁️</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.rowLabel}>Mission Control</Text>
                  <Text style={s.rowSub}>Manus API · Cloud</Text>
                </View>
              </View>
              <View style={s.connectedBadge}>
                <View style={[s.statusDot, { backgroundColor: C.muted }]} />
                <Text style={[s.statusText, { color: C.muted }]}>{localText("Niet getest", "Nicht geprüft", "Not checked")}</Text>
              </View>
            </Pressable>

            {/* Hermes Agent */}
            <Pressable
              style={({ pressed }) => [s.row, s.rowBorder, pressed && { opacity: 0.75 }]}
              onPress={() => haptic(Haptics.ImpactFeedbackStyle.Light)}
            >
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: "rgba(167,139,250,0.12)" }]}>
                  <Text style={{ fontSize: 14 }}>🖥️</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.rowLabel}>Hermes Agent</Text>
                  <Text style={s.rowSub}>Mac Mini · Tailscale</Text>
                </View>
              </View>
              <View style={s.connectedBadge}>
                <View style={[s.statusDot, { backgroundColor: C.muted }]} />
                <Text style={[s.statusText, { color: C.muted }]}>{localText("Niet getest", "Nicht geprüft", "Not checked")}</Text>
              </View>
            </Pressable>

            {/* Slack */}
            <Pressable
              style={({ pressed }) => [s.row, s.rowBorder, pressed && { opacity: 0.75 }]}
              onPress={() => haptic(Haptics.ImpactFeedbackStyle.Light)}
            >
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: "rgba(245,166,35,0.12)" }]}>
                  <Text style={{ fontSize: 14 }}>💬</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.rowLabel}>Slack</Text>
                  <Text style={s.rowSub}>Workspace integratie</Text>
                </View>
              </View>
              <View style={[s.connectedBadge, { backgroundColor: "rgba(90,100,114,0.15)" }]}>
                <View style={[s.statusDot, { backgroundColor: C.muted }]} />
                <Text style={[s.statusText, { color: C.muted }]}>Binnenkort</Text>
              </View>
            </Pressable>
          </View>
        </View>

        {/* ── Voorkeuren ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{t.settings.preferences.toUpperCase()}</Text>
          <View style={s.card}>
            {/* Notificaties */}
            <View style={s.row}>
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: C.cyanDim }]}>
                  <Text style={{ fontSize: 14 }}>🔔</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.rowLabel}>{t.settings.notifications}</Text>
                  <Text style={s.rowSub}>{localText("Lokale voorkeur; geen bevestigde serveruitschrijving.", "Lokale Einstellung; keine bestätigte Server-Abmeldung.", "Local preference; no confirmed server unregistration.")}</Text>
                </View>
              </View>
              <SettingsToggle value={notifications} label={t.settings.notifications} onChange={() => handleToggle(setNotifications, notifications, SETTINGS_NOTIFICATIONS_KEY)} />
            </View>

            {/* Ochtend Briefing */}
            <View style={[s.row, s.rowBorder]}>
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: "rgba(0,212,160,0.12)" }]}>
                  <Text style={{ fontSize: 14 }}>🌅</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.rowLabel}>{t.settings.morningBriefing}</Text>
                  <Text style={s.rowSub}>{localText("Lokale voorkeur; wijzigt geen cloudschedule.", "Lokale Einstellung; ändert keinen Cloud-Zeitplan.", "Local preference; does not change a cloud schedule.")}</Text>
                </View>
              </View>
              <SettingsToggle value={briefingEnabled} label={t.settings.morningBriefing} onChange={() => handleToggle(setBriefingEnabled, briefingEnabled, SETTINGS_BRIEFING_KEY)} />
            </View>

            {/* Haptische feedback */}
            <View style={[s.row, s.rowBorder]}>
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: "rgba(167,139,250,0.12)" }]}>
                  <Text style={{ fontSize: 14 }}>📳</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.rowLabel}>{t.settings.hapticFeedback}</Text>
                  <Text style={s.rowSub}>{localText("Haptiek binnen dit instellingenscherm.", "Haptik in diesem Einstellungsbildschirm.", "Haptics within this settings screen.")}</Text>
                </View>
              </View>
              <SettingsToggle value={hapticEnabled} label={t.settings.hapticFeedback} onChange={() => handleToggle(setHapticEnabled, hapticEnabled, SETTINGS_HAPTIC_KEY)} />
            </View>

            {/* Voice Auto-Play */}
            <View style={[s.row, s.rowBorder]}>
              <View style={s.rowLeft}>
                <View style={[s.rowIcon, { backgroundColor: "rgba(0,212,212,0.12)" }]}>
                  <Text style={{ fontSize: 14 }}>🔊</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.rowLabel}>{t.settings.voiceAutoPlay}</Text>
                  <Text style={s.rowSub}>{t.settings.voiceAutoPlayDesc}</Text>
                </View>
              </View>
              <SettingsToggle value={voiceAutoPlay} label={t.settings.voiceAutoPlay} onChange={() => handleToggle(setVoiceAutoPlay, voiceAutoPlay, SETTINGS_VOICE_AUTOPLAY_KEY)} />
            </View>
          </View>
        </View>

        {/* ── Stem Preview ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{language === "de" ? "STIMMEN TESTEN" : language === "en" ? "TEST VOICES" : "STEMMEN TESTEN"}</Text>
          <View style={s.card}>
            {VOICE_PREVIEW_AGENTS.map((agent, i) => (
              <Pressable
                key={agent.name}
                style={({ pressed }) => [s.row, i > 0 && s.rowBorder, pressed && { opacity: 0.75 }]}
                onPress={() => playVoicePreview(agent.name)}
              >
                <View style={s.rowLeft}>
                  <View style={[s.rowIcon, { backgroundColor: C.cyanDim }]}>
                    <Text style={{ fontSize: 14 }}>{agent.emoji}</Text>
                  </View>
                  <View>
                    <Text style={s.rowLabel}>{agent.name}</Text>
                    <Text style={s.rowSub}>{agent.desc}</Text>
                  </View>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {previewPlaying === agent.name && (
                    <VoiceWaveform isPlaying={true} color={C.cyan} height={12} barCount={3} barWidth={2} />
                  )}
                  {previewLoading === agent.name ? (
                    <ActivityIndicator size="small" color={C.cyan} />
                  ) : (
                    <View style={[s.connectedBadge, {
                      backgroundColor: previewPlaying === agent.name ? C.cyanDim : "rgba(90,100,114,0.15)",
                    }]}>
                      <Text style={[s.statusText, {
                        color: previewPlaying === agent.name ? C.cyan : C.muted,
                      }]}>
                        {previewPlaying === agent.name ? "⏸️" : "▶️"}
                      </Text>
                    </View>
                  )}
                </View>
              </Pressable>
            ))}
          </View>
        </View>

        {/* ── Stem Klonen ── */}
        <VoiceCloneSection key={sessionEpoch} t={t} language={language} />

        {/* ── Over ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{t.settings.about.toUpperCase()}</Text>
          <View style={s.card}>
            <View style={s.row}>
              <Text style={s.rowLabel}>{t.settings.appVersion}</Text>
              <Text style={s.rowValue}>1.0.0 (Beta)</Text>
            </View>
            <View style={[s.row, s.rowBorder]}>
              <Text style={s.rowLabel}>Product</Text>
              <Text style={[s.rowValue, { color: C.cyan }]}>Higgins MC</Text>
            </View>
            <View style={[s.row, s.rowBorder]}>
              <Text style={s.rowLabel}>Aangedreven door</Text>
              <Text style={s.rowValue}>Manus AI</Text>
            </View>
            <View style={[s.row, s.rowBorder]}>
              <Text style={s.rowLabel}>MDM</Text>
              <View style={[s.connectedBadge, { backgroundColor: "rgba(245,166,35,0.12)" }]}>
                <View style={[s.statusDot, { backgroundColor: "#F5A623" }]} />
                <Text style={[s.statusText, { color: "#F5A623" }]}>Nog in te stellen</Text>
              </View>
            </View>
          </View>
        </View>

        {/* ── Siri Shortcuts ── */}
        <SiriShortcutsSettings />

        {/* ── Uitloggen ── */}
        <View style={[s.section, { marginBottom: 8 }]}>
          <Pressable
            style={({ pressed }) => [s.logoutButton, pressed && { opacity: 0.75, transform: [{ scale: 0.98 }] }]}
            onPress={handleLogout}
            disabled={loggingOut}
          >
            <Text style={s.logoutText}>{t.settings.logout}</Text>
          </Pressable>
          {logoutConfirm && <View accessibilityRole="alert" style={[s.card, { padding: 16, marginTop: 12, gap: 12 }]}>
            <Text style={s.rowLabel}>{localText("Lokaal uitloggen?", "Lokal abmelden?", "Log out locally?")}</Text>
            <Text style={s.rowSub}>{localText("Beëindigt de appaanmelding en verwijdert de lokale MC-sessie en alleen de bekende actieve eigenaarshistorie, outbox en documentkoppelingen. Andere eigenaren en ongemigreerde oude gegevens blijven staan. Dit trekt geen MC-serversessie in en stopt geen cloudtaken.", "Beendet die App-Anmeldung und entfernt die lokale MC-Sitzung sowie nur Verlauf, Outbox und Dokumentverknüpfungen des bekannten aktiven Eigentümers. Andere Eigentümer und nicht migrierte Altdaten bleiben erhalten. Keine MC-Serversperrung oder Beendigung von Cloud-Aufgaben.", "Ends app sign-in and removes the local MC session and only the known active owner's history, outbox and document links. Other owners and unmigrated legacy data remain. This does not revoke MC server access or stop cloud tasks.")}</Text>
            <View style={{ flexDirection: "row", gap: 20 }}>
              <Pressable accessibilityRole="button" onPress={() => setLogoutConfirm(false)} style={{ padding: 12 }}><Text style={s.rowLabel}>{localText("Annuleren", "Abbrechen", "Cancel")}</Text></Pressable>
              <Pressable accessibilityRole="button" onPress={confirmLogout} style={{ padding: 12 }}><Text style={s.logoutText}>{t.settings.logout}</Text></Pressable>
            </View>
          </View>}
        </View>

      </ScrollView>
      </AppBackground>
    </ScreenContainer>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s = StyleSheet.create({
  header: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 20, flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  headerLabel: { fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 2, textTransform: "uppercase" },
  headerTitle: { fontSize: 28, fontWeight: "800", color: C.text, fontFamily: FONT_BOLD, letterSpacing: -0.5, marginTop: 4 },

  profileCard: {
    flexDirection: "row", alignItems: "center", gap: 14,
    marginHorizontal: 16, marginBottom: 24, padding: 16,
    backgroundColor: "rgba(0,212,212,0.06)", borderRadius: 20,
    borderWidth: 1, borderColor: "rgba(0,212,212,0.35)",
    shadowColor: "#00D4D4", shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.2, shadowRadius: 16,
  },
  profileAvatar: {
    width: 52, height: 52, borderRadius: 26,
    backgroundColor: C.cyanDim, borderWidth: 1.5, borderColor: C.cyanBorder,
    alignItems: "center", justifyContent: "center",
  },
  profileAvatarText: { fontSize: 18, fontWeight: "800", color: C.cyan, fontFamily: FONT_BOLD },
  profileName: { fontSize: 15, fontWeight: "800", color: C.text, fontFamily: FONT_BOLD },
  profileEmail: { fontSize: 12, color: C.muted, marginTop: 2, fontFamily: FONT },
  profileBadge: {
    backgroundColor: C.cyanDim, paddingHorizontal: 10, paddingVertical: 4,
    borderRadius: 10, borderWidth: 1, borderColor: C.cyanBorder,
  },
  profileBadgeText: { fontSize: 10, color: C.cyan, fontWeight: "700", fontFamily: FONT_BOLD, letterSpacing: 0.5 },

  section: { paddingHorizontal: 16, marginBottom: 20 },
  sectionTitle: {
    fontSize: 10, fontWeight: "700", color: C.muted, fontFamily: FONT_BOLD,
    textTransform: "uppercase", letterSpacing: 2, marginBottom: 10, marginLeft: 4,
  },
  card: {
    backgroundColor: "rgba(255,255,255,0.04)",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.18)",
    overflow: "hidden",
    shadowColor: "#00D4D4",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
  },
  row: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 16, paddingVertical: 14,
  },
  rowBorder: { borderTopWidth: 1, borderTopColor: C.border },
  rowLeft: { flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 0, flexShrink: 1 },
  rowIcon: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  rowLabel: { fontSize: 15, color: C.text, fontWeight: "500", fontFamily: FONT },
  rowSub: { flexShrink: 1, fontSize: 11, color: C.muted, marginTop: 2, fontFamily: FONT },
  rowValue: { fontSize: 13, color: C.muted, fontFamily: FONT },

  connectedBadge: {
    flexDirection: "row", alignItems: "center", gap: 5,
    backgroundColor: C.greenDim, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10,
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 11, fontWeight: "700", fontFamily: FONT_BOLD },

  logoutButton: {
    backgroundColor: C.redDim, borderWidth: 1, borderColor: C.redBorder,
    borderRadius: 16, paddingVertical: 14, alignItems: "center",
  },
  logoutText: { fontSize: 15, color: C.red, fontWeight: "700", fontFamily: FONT_BOLD },

  locationInput: {
    minWidth: 0, flexShrink: 1,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1, borderColor: "rgba(0,212,212,0.25)",
    borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, minHeight: 44,
    fontSize: 14, color: C.text, fontFamily: FONT,
  },
  locationSaveBtn: {
    backgroundColor: C.cyan, borderRadius: 12,
    paddingHorizontal: 16, paddingVertical: 10,
    alignItems: "center", justifyContent: "center", minWidth: 80, minHeight: 44,
  },
  locationSaveBtnText: { fontSize: 13, fontWeight: "700", color: C.bg, fontFamily: FONT_BOLD },
});

// ─── Voice Clone Section Component ─────────────────────────────────────────
export function VoiceCloneSection({ t, language }: { t: any; language: string }) {
  const [cloneName, setCloneName] = useState("");
  const [isCloning, setIsCloning] = useState(false);
  const [cloneResult, setCloneResult] = useState<"success" | "sample" | "error" | null>(null);
  const [savedVoiceId, setSavedVoiceId] = useState<string | null>(null);
  const cloneMutation = trpc.higgins.voiceClone.useMutation();
  const active = useRef(true);
  const pending = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    active.current = true;
    const id = ++generation.current;
    const authGeneration = Auth.getAuthGeneration();
    void commandSession().then(session => AsyncStorage.getItem(ownerVoiceCloneKey(session.owner)))
      .then(value => { if (active.current && id === generation.current && authGeneration === Auth.getAuthGeneration()) setSavedVoiceId(value); })
      .catch(() => {});
    const unsubscribe = Auth.subscribeAuthChanges(() => {
      ++generation.current;
      if (active.current) { setSavedVoiceId(null); setCloneResult(null); }
    });
    return () => { active.current = false; ++generation.current; unsubscribe(); };
  }, []);

  const handlePickAndClone = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    const id = ++generation.current;
    const authGeneration = Auth.getAuthGeneration();
    const current = () => active.current && id === generation.current && authGeneration === Auth.getAuthGeneration();
    setIsCloning(true);
    setCloneResult(null);
    let writtenKey: string | null = null;
    try {
      const session = await commandSession();
      if (!current()) return;
      const result = await DocumentPicker.getDocumentAsync({ type: ["audio/*"], copyToCacheDirectory: true });
      if (!current() || result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      const name = cloneName.trim() || (t.settings.voiceCloneNamePlaceholder ?? "My Voice");
      if (name.length > 100 || (asset.mimeType && !asset.mimeType.startsWith("audio/"))) throw new Error("CLONE_INPUT_INVALID");
      const base64 = await readPickedFileBase64(asset, {
        platform: Platform.OS,
        readNative: uri => FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 }),
      });
      if (!current() || (await commandSession()).owner !== session.owner) return;
      const resultValue = await cloneMutation.mutateAsync({ name, audioBase64: base64, mimeType: asset.mimeType || "audio/m4a", removeBackgroundNoise: true });
      if (!current()) return;
      const res = resultValue as { success?: boolean; voiceId?: string; status?: string };
      // Cloud sample-storage acknowledgements are not active voice clones.
      if (res.status === "sample_stored") { setCloneResult("sample"); return; }
      if (!res.success || typeof res.voiceId !== "string" || !res.voiceId.trim()) throw new Error("CLONE_NOT_CONFIRMED");
      if ((await commandSession()).owner !== session.owner || !current()) return;
      writtenKey = ownerVoiceCloneKey(session.owner);
      const voiceId = res.voiceId;
      const key = writtenKey;
      await runOwnerStorageOperation(AsyncStorage, async () => {
        if (!current()) return;
        await AsyncStorage.setItem(key, voiceId);
        if (!current()) await AsyncStorage.removeItem(key);
      });
      if (!current()) return;
      setSavedVoiceId(res.voiceId);
      setCloneResult("success");
    } catch {
      if (current()) setCloneResult("error");
    } finally {
      pending.current = false;
      if (current()) setIsCloning(false);
    }
  }, [cloneName, cloneMutation, t]);

  const sectionTitle = language === "de" ? "STIMME KLONEN" : language === "en" ? "VOICE CLONING" : "STEM KLONEN";

  return (
    <View style={s.section}>
      <Text style={s.sectionTitle}>{sectionTitle}</Text>
      <View style={s.card}>
        {/* Description */}
        <View style={[s.row, { flexDirection: "column", alignItems: "flex-start", gap: 8 }]}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={[s.rowIcon, { backgroundColor: "rgba(168,85,247,0.12)" }]}>
              <Text style={{ fontSize: 14 }}>🎙️</Text>
            </View>
            <View>
              <Text style={s.rowLabel}>{t.settings.voiceClone ?? "Clone My Voice"}</Text>
              <Text style={s.rowSub}>{t.settings.voiceCloneDesc ?? "Upload a voice sample"}</Text>
            </View>
          </View>

          {/* Hint */}
          <Text style={{ fontSize: 11, color: C.muted, fontFamily: FONT, paddingLeft: 4 }}>
            💡 {t.settings.voiceCloneHint ?? "Record 30+ seconds of clear speech for best results"}
          </Text>

          {/* Name input */}
          <TextInput
            style={[s.locationInput, { width: "100%" }]}
            placeholder={t.settings.voiceCloneNamePlaceholder ?? "My Voice"}
            placeholderTextColor={C.muted}
            value={cloneName}
            onChangeText={setCloneName}
          />

          {/* Upload button */}
          <Pressable
            onPress={handlePickAndClone}
            disabled={isCloning}
            style={({ pressed }) => [{
              backgroundColor: isCloning ? C.surface2 : "rgba(168,85,247,0.15)",
              borderWidth: 1,
              borderColor: "rgba(168,85,247,0.4)",
              borderRadius: 14,
              paddingHorizontal: 16,
              paddingVertical: 12,
              alignItems: "center",
              width: "100%",
              opacity: pressed ? 0.7 : 1,
            }]}
          >
            {isCloning ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <ActivityIndicator size="small" color="#A855F7" />
                <Text style={{ fontSize: 14, fontWeight: "700", color: "#A855F7", fontFamily: FONT_BOLD }}>
                  {t.settings.voiceCloneUploading ?? "Cloning voice..."}
                </Text>
              </View>
            ) : (
              <Text style={{ fontSize: 14, fontWeight: "700", color: "#A855F7", fontFamily: FONT_BOLD }}>
                🎤 {t.settings.voiceCloneUpload ?? "Upload Audio Sample"}
              </Text>
            )}
          </Pressable>

          {/* Result feedback */}
          {cloneResult === "success" && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 4 }}>
              <Text style={{ fontSize: 12, color: C.green, fontFamily: FONT }}>✓ {language === "de" ? "Stimme gespeichert; nicht als aktive Wiedergabestimme verbunden." : language === "en" ? "Voice saved; not connected as the active playback voice." : "Stem opgeslagen; niet als actieve afspeelstem gekoppeld."}</Text>
            </View>
          )}
          {cloneResult === "sample" && <Text style={s.rowSub}>{language === "de" ? "Probe gespeichert; kein aktiver Stimmklon bestätigt." : language === "en" ? "Sample stored; no active voice clone confirmed." : "Sample opgeslagen; geen actieve stemkloon bevestigd."}</Text>}
          {cloneResult === "error" && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 4 }}>
              <Text style={{ fontSize: 12, color: C.red, fontFamily: FONT }}>✗ {language === "de" ? "Klon nicht bestätigt. MC-Anmeldung oder Anbieterprüfung nötig; nicht automatisch wiederholt." : language === "en" ? "Clone not confirmed. MC sign-in or provider check required; not automatically retried." : "Kloon niet bevestigd. MC-aanmelding of providercontrole nodig; niet automatisch herhaald."}</Text>
            </View>
          )}

          {/* Saved voice ID */}
          {savedVoiceId && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 4 }}>
              <View style={[s.connectedBadge, { backgroundColor: C.greenDim }]}>
                <View style={[s.statusDot, { backgroundColor: C.green }]} />
                <Text style={[s.statusText, { color: C.green }]}>{language === "de" ? "Gespeichert" : language === "en" ? "Saved" : "Opgeslagen"}</Text>
              </View>
              <Text style={{ fontSize: 10, color: C.muted, fontFamily: FONT }}>
                ID: {savedVoiceId.slice(0, 8)}...
              </Text>
            </View>
          )}
        </View>
      </View>
    </View>
  );
}
